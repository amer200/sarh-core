// src/modules/riders/webPushService.js
import { createRequire } from 'module';
import RiderCustomer from './models/RiderCustomer.js';

const require = createRequire(import.meta.url);
const webpush = require('web-push');

const VAPID_PUBLIC_KEY =
    process.env.VAPID_PUBLIC_KEY ||
    'BMDlB3-O_5D1Ez-tMdrtMdK9Ob02i1Nc0cekHDalQ3658fgnOpqysdMwjPEu9MiCLgb5MirJhAjt6foKQNH6d28';
const VAPID_PRIVATE_KEY =
    process.env.VAPID_PRIVATE_KEY ||
    '_LpMKiVr-xaU4yq3du9Q088RzrYCVKqteNHTqERRGVQ';
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:support@sarh.cloud';

let vapidReady = false;
try {
    webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
    vapidReady = true;
} catch (err) {
    console.error('VAPID init warning:', err.message);
}

export const getVapidPublicKey = () => VAPID_PUBLIC_KEY;

export const broadcastWebPushToCustomers = async ({ city = 'aswan', title, body, url = '/riders/order' }) => {
    if (!vapidReady) return { attempted: 0, sent: 0, failed: 0 };

    const customers = await RiderCustomer.find({
        city: String(city || 'aswan').toLowerCase().trim(),
        status: { $ne: 'blocked' },
        'webPushSubscription.endpoint': { $type: 'string', $ne: '' }
    }).select('_id webPushSubscription').lean();

    if (!customers.length) return { attempted: 0, sent: 0, failed: 0 };

    const payload = JSON.stringify({
        title: String(title || 'صَرْح جو — SARH Go'),
        body: String(body || ''),
        url
    });

    let sent = 0;
    let failed = 0;
    const expiredIds = [];

    await Promise.allSettled(
        customers.map(async (c) => {
            try {
                await webpush.sendNotification(c.webPushSubscription, payload);
                sent += 1;
            } catch (err) {
                failed += 1;
                if (err?.statusCode === 404 || err?.statusCode === 410) {
                    expiredIds.push(c._id);
                }
            }
        })
    );

    if (expiredIds.length > 0) {
        await RiderCustomer.updateMany(
            { _id: { $in: expiredIds } },
            { $set: { webPushSubscription: null } }
        ).catch(() => {});
    }

    return { attempted: customers.length, sent, failed };
};
