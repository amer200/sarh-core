// src/modules/riders/fcmService.js
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging as getAdminMessaging } from 'firebase-admin/messaging';
import Rider from './models/Rider.js';
import DeliveryOrder from './models/DeliveryOrder.js';

const LOUD_CHANNEL_ID = 'sarh_go_orders_loud';
const LOUD_SOUND_NAME = 'sarh_order_ring';

let messagingInstance = null;
let initAttempted = false;
let warnedMissing = false;

const stripOuterQuotes = (value) => {
    const s = String(value || '').trim();
    if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
        return s.slice(1, -1).trim();
    }
    return s;
};

const parseServiceAccount = (rawValue) => {
    const trimmed = stripOuterQuotes(rawValue);
    if (!trimmed) return null;

    let parsed = null;
    try {
        parsed = JSON.parse(trimmed);
    } catch {
        try {
            const compactB64 = trimmed.replace(/\s+/g, '');
            const decoded = Buffer.from(compactB64, 'base64').toString('utf8').trim();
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
        const existingApps = getApps();
        const app = existingApps.length > 0
            ? existingApps[0]
            : initializeApp({
                credential: cert(serviceAccount)
            });
        messagingInstance = getAdminMessaging(app);
        console.log(`[FCM] Firebase Admin SDK initialized successfully for project "${serviceAccount.project_id}".`);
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

const buildAndroidMessage = ({ fcmToken, title, body, data = {}, quiet = false }) => ({
    token: fcmToken,
    notification: {
        title: String(title || 'أوردر جديد على صَرْح Go'),
        body: String(body || '')
    },
    data: stringifyDataPayload({
        ...data,
        channelId: quiet ? 'sarh_general' : LOUD_CHANNEL_ID,
        sound: quiet ? 'default' : LOUD_SOUND_NAME
    }),
    android: {
        priority: quiet ? 'normal' : 'high',
        notification: {
            channelId: quiet ? 'sarh_general' : LOUD_CHANNEL_ID,
            sound: quiet ? 'default' : LOUD_SOUND_NAME,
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

export const sendPushToRiderToken = async ({ riderId, fcmToken, title, body, data = {}, quiet = false }) => {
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
            buildAndroidMessage({ fcmToken: cleanToken, title, body, data, quiet })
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

export const sendPushToMerchantToken = async ({ merchantId, fcmToken, title, body, data = {} }) => {
    const messaging = getMessaging();
    if (!messaging) {
        return { configured: false, sent: false, skipped: true };
    }

    const cleanToken = String(fcmToken || '').trim();
    if (!cleanToken) {
        return { configured: true, sent: false, reason: 'missing_token' };
    }

    const MERCHANT_CALL_CHANNEL = 'sarh_merchant_call';
    const MERCHANT_CALL_SOUND = 'sarh_merchant_call_ring';

    try {
        const messageId = await messaging.send({
            token: cleanToken,
            notification: {
                title: String(title || '📞 طلب جديد على صَرْح Go'),
                body: String(body || 'افتح فوراً للقبول أو الاعتذار')
            },
            data: stringifyDataPayload({
                ...data,
                channelId: MERCHANT_CALL_CHANNEL,
                sound: MERCHANT_CALL_SOUND
            }),
            android: {
                priority: 'high',
                notification: {
                    channelId: MERCHANT_CALL_CHANNEL,
                    sound: MERCHANT_CALL_SOUND,
                    defaultVibrateTimings: true,
                    visibility: 'public'
                }
            }
        });
        return { configured: true, sent: true, messageId };
    } catch (error) {
        if (isInvalidTokenError(error) && merchantId) {
            const RiderMerchant = (await import('./models/RiderMerchant.js')).default;
            await RiderMerchant.updateOne(
                { _id: merchantId, fcmToken: cleanToken },
                { $set: { fcmToken: null } }
            ).catch(() => {});
        }
        return {
            configured: true,
            sent: false,
            errorCode: error?.code || 'unknown',
            error: error?.message || 'FCM merchant send failed'
        };
    }
};

export const broadcastPushToCustomers = async ({ city = 'aswan', title, body, data = {} }) => {
    const messaging = getMessaging();
    if (!messaging) {
        return { configured: false, attempted: 0, sent: 0, failed: 0 };
    }
    const RiderCustomer = (await import('./models/RiderCustomer.js')).default;
    const customers = await RiderCustomer.find({
        city: String(city || 'aswan').toLowerCase().trim(),
        status: { $ne: 'blocked' },
        fcmToken: { $type: 'string', $ne: '' }
    }).select('_id fcmToken').lean();

    if (!customers.length) {
        return { configured: true, attempted: 0, sent: 0, failed: 0 };
    }

    let sent = 0;
    let failed = 0;
    const invalidIds = [];

    for (let i = 0; i < customers.length; i += 400) {
        const chunk = customers.slice(i, i + 400);
        const tokens = chunk.map((c) => c.fcmToken);
        const resp = await messaging.sendEachForMulticast({
            tokens,
            notification: {
                title: String(title || 'صَرْح جو — أسوان'),
                body: String(body || ''),
                imageUrl: 'https://sarh-eg.vercel.app/sarh-go-og.png'
            },
            data: stringifyDataPayload({ ...data, type: 'marketing_broadcast' }),
            android: {
                priority: 'high',
                notification: {
                    color: '#F97316',
                    imageUrl: 'https://sarh-eg.vercel.app/sarh-go-og.png',
                    defaultSound: true,
                    defaultVibrateTimings: true,
                    visibility: 'public'
                }
            }
        });
        sent += resp.successCount;
        failed += resp.failureCount;
        resp.responses.forEach((r, idx) => {
            if (!r.success && isInvalidTokenError(r.error)) {
                invalidIds.push(chunk[idx]._id);
            }
        });
    }

    if (invalidIds.length > 0) {
        await RiderCustomer.updateMany(
            { _id: { $in: invalidIds } },
            { $set: { fcmToken: null } }
        ).catch(() => {});
    }

    return { configured: true, attempted: customers.length, sent, failed };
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
