// src/modules/riders/fcmService.js
import admin from 'firebase-admin';
import Rider from './models/Rider.js';
import DeliveryOrder from './models/DeliveryOrder.js';

const LOUD_CHANNEL_ID = 'sarh_go_orders_loud';
const LOUD_SOUND_NAME = 'sarh_order_ring';

let messagingInstance = null;
let initAttempted = false;
let warnedMissing = false;

const parseServiceAccount = (rawValue) => {
    const trimmed = String(rawValue || '').trim();
    if (!trimmed) return null;

    let parsed = null;
    try {
        parsed = JSON.parse(trimmed);
    } catch {
        try {
            const decoded = Buffer.from(trimmed, 'base64').toString('utf8').trim();
            parsed = JSON.parse(decoded);
        } catch {
            return null;
        }
    }

    if (!parsed || typeof parsed !== 'object' || !parsed.project_id || !parsed.private_key || !parsed.client_email) {
        return null;
    }

    if (typeof parsed.private_key === 'string') {
        parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
    }

    return parsed;
};

const getMessaging = () => {
    if (messagingInstance) return messagingInstance;
    if (initAttempted) return null;
    initAttempted = true;

    const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (!raw || !String(raw).trim()) {
        if (!warnedMissing) {
            warnedMissing = true;
            console.warn('[FCM] FIREBASE_SERVICE_ACCOUNT_JSON is not set — push notifications running in safe no-op mode.');
        }
        return null;
    }

    const serviceAccount = parseServiceAccount(raw);
    if (!serviceAccount) {
        console.error('[FCM] FIREBASE_SERVICE_ACCOUNT_JSON is invalid JSON/Base64 — push notifications disabled safely.');
        return null;
    }

    try {
        const app = admin.apps.length > 0
            ? admin.apps[0]
            : admin.initializeApp({
                credential: admin.credential.cert(serviceAccount)
            });
        messagingInstance = admin.messaging(app);
        return messagingInstance;
    } catch (error) {
        console.error('[FCM] Failed to initialize Firebase Admin SDK:', error?.message || error);
        return null;
    }
};

export const isFcmConfigured = () => Boolean(getMessaging());

const stringifyDataPayload = (data = {}) => {
    const out = {};
    if (!data || typeof data !== 'object') return out;
    for (const [key, value] of Object.entries(data)) {
        if (value === undefined || value === null) continue;
        out[String(key)] = typeof value === 'string' ? value : String(value);
    }
    return out;
};

const buildAndroidMessage = ({ fcmToken, title, body, data = {} }) => ({
    token: fcmToken,
    notification: {
        title: String(title || 'أوردر جديد على صَرْح Go'),
        body: String(body || '')
    },
    data: stringifyDataPayload({
        ...data,
        channelId: LOUD_CHANNEL_ID,
        sound: LOUD_SOUND_NAME
    }),
    android: {
        priority: 'high',
        notification: {
            channelId: LOUD_CHANNEL_ID,
            sound: LOUD_SOUND_NAME,
            defaultVibrateTimings: true,
            visibility: 'public'
        }
    }
});

const isInvalidTokenError = (error) => {
    const code = error?.code || error?.errorInfo?.code || '';
    return (
        code === 'messaging/registration-token-not-registered' ||
        code === 'messaging/invalid-registration-token'
    );
};

export const sendPushToRiderToken = async ({ riderId, fcmToken, title, body, data = {} }) => {
    const messaging = getMessaging();
    if (!messaging) {
        return { configured: false, sent: false, skipped: true };
    }

    const cleanToken = String(fcmToken || '').trim();
    if (!cleanToken) {
        return { configured: true, sent: false, reason: 'missing_token' };
    }

    try {
        const messageId = await messaging.send(
            buildAndroidMessage({ fcmToken: cleanToken, title, body, data })
        );
        return { configured: true, sent: true, messageId };
    } catch (error) {
        if (isInvalidTokenError(error) && riderId) {
            await Rider.updateOne(
                { _id: riderId, fcmToken: cleanToken },
                { $set: { fcmToken: null } }
            ).catch(() => {});
        }
        return {
            configured: true,
            sent: false,
            errorCode: error?.code || 'unknown',
            error: error?.message || 'FCM send failed'
        };
    }
};

export const notifyAvailableRiders = async ({ city = 'aswan', title, body, data = {} }) => {
    try {
        const messaging = getMessaging();
        if (!messaging) {
            return { configured: false, attempted: 0, sent: 0, failed: 0, pruned: 0 };
        }

        const busyRiderIds = await DeliveryOrder.distinct('riderId', {
            status: { $in: ['accepted', 'picked_up'] },
            riderId: { $ne: null }
        });

        const riderFilter = {
            status: 'active',
            isOnline: true,
            fcmToken: { $type: 'string', $ne: '' }
        };

        if (city) {
            riderFilter.city = String(city).toLowerCase().trim();
        }
        if (busyRiderIds.length > 0) {
            riderFilter._id = { $nin: busyRiderIds };
        }

        const riders = await Rider.find(riderFilter).select('_id fcmToken').lean();
        if (!riders.length) {
            return { configured: true, attempted: 0, sent: 0, failed: 0, pruned: 0 };
        }

        const results = await Promise.allSettled(
            riders.map(async (rider) => {
                try {
                    await messaging.send(
                        buildAndroidMessage({
                            fcmToken: rider.fcmToken,
                            title,
                            body,
                            data
                        })
                    );
                    return { ok: true };
                } catch (error) {
                    let pruned = false;
                    if (isInvalidTokenError(error)) {
                        pruned = true;
                        await Rider.updateOne(
                            { _id: rider._id, fcmToken: rider.fcmToken },
                            { $set: { fcmToken: null } }
                        ).catch(() => {});
                    }
                    return { ok: false, pruned, code: error?.code || 'unknown' };
                }
            })
        );

        let sent = 0;
        let failed = 0;
        let pruned = 0;
        for (const item of results) {
            if (item.status === 'fulfilled' && item.value?.ok) {
                sent += 1;
            } else {
                failed += 1;
                if (item.status === 'fulfilled' && item.value?.pruned) {
                    pruned += 1;
                }
            }
        }

        return { configured: true, attempted: riders.length, sent, failed, pruned };
    } catch (error) {
        console.error('[FCM] notifyAvailableRiders error:', error?.message || error);
        return { configured: true, attempted: 0, sent: 0, failed: 0, pruned: 0, error: error?.message };
    }
};
