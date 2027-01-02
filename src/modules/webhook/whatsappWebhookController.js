// src/modules/webhook/whatsappWebhookController.js
import crypto from 'crypto';
import PendingRegistration from '../../models/PendingRegistration.js';
import PasswordReset from '../../models/PasswordReset.js';
import RiderOtpSession from '../riders/models/RiderOtpSession.js';
import RiderCustomer from '../riders/models/RiderCustomer.js';
import RiderMerchant from '../riders/models/RiderMerchant.js';
import DeliveryOrder from '../riders/models/DeliveryOrder.js';
import WhatsAppMessageLog from '../riders/models/WhatsAppMessageLog.js';
import { finalizeTenantCreation } from '../tenant/tenantController.js';
import { handleGoWhatsAppBot, notifyCustomerOrderWhatsApp } from './whatsappGoBotService.js';

function logWhatsAppMessage(entry) {
    WhatsAppMessageLog.create(entry).catch((err) => {
        console.error('WhatsAppMessageLog save error:', err.message);
    });
}
import { normalizePhone } from '../../utils/phone.js';

export function toWhatsAppEgyptNumber(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    if (!digits) return '';
    if (digits.startsWith('20') && digits.length >= 12) return digits;
    if (digits.startsWith('0') && digits.length === 11) return `20${digits.slice(1)}`;
    return digits;
}

const SALES_WHATSAPP_NUMBER = '01152306375';
const SALES_WHATSAPP_LINK = 'https://wa.me/201152306375';
// حفظ حالة انتظار رد نصي من المطعم (سبب اعتذار أو تعديل سعر/ملاحظة) لمدة 10 دقائق
const merchantPendingReply = new Map();

async function notifyTelegramWhatsApp({ senderName, senderRaw, senderPhone, senderUsername, fromUserId, sessionPhone, msgType, bodyText, isActivation }) {
    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = process.env.TELEGRAM_CHAT_ID;
    if (!botToken || !chatId) return;

    const waDigits = String(senderRaw || '').replace(/\D/g, '');
    const waLink = waDigits ? `https://wa.me/${waDigits}` : '';
    const header = isActivation ? '🔑 رسالة تفعيل على واتساب Meta' : '📩 رسالة جديدة على واتساب Meta';
    const phoneDisplay = senderPhone || senderRaw || (senderUsername ? `@${senderUsername} (رقم مخفي بـ Username)` : fromUserId ? `BSUID: ${fromUserId} (رقم مخفي)` : 'مخفي (WhatsApp Username)');
    const lines = [
        header,
        senderName ? `👤 الاسم: ${senderName}` : null,
        `📱 الرقم: ${phoneDisplay}`,
        !senderPhone && sessionPhone ? `📋 رقم التسجيل بالجلسة: ${sessionPhone}` : null,
        msgType && msgType !== 'text' ? `📎 النوع: ${msgType}` : null,
        `💬 الرسالة:\n${bodyText || '(بدون نص)'}`,
        waLink ? `↩️ للرد السريع: ${waLink}` : null
    ].filter(Boolean);

    try {
        const resp = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_id: chatId,
                text: lines.join('\n'),
                disable_web_page_preview: true
            })
        });
        if (!resp.ok) {
            const errText = await resp.text().catch(() => '');
            console.error('Telegram forward failed:', resp.status, errText);
        }
    } catch (err) {
        console.error('Telegram forward error:', err.message);
    }
}

function extractIncomingContent(msg) {
    const type = msg?.type || 'unknown';
    if (type === 'text') return (msg.text?.body || '').trim();
    if (type === 'image') return `[صورة] ${(msg.image?.caption || '').trim()}`.trim();
    if (type === 'audio') return '[رسالة صوتية]';
    if (type === 'video') return `[فيديو] ${(msg.video?.caption || '').trim()}`.trim();
    if (type === 'document') return `[ملف: ${msg.document?.filename || 'مستند'}] ${(msg.document?.caption || '').trim()}`.trim();
    if (type === 'button') return (msg.button?.text || '[زر]').trim();
    if (type === 'interactive') {
        return (msg.interactive?.button_reply?.title || msg.interactive?.list_reply?.title || '[رد تفاعلي]').trim();
    }
    return `[${type}]`;
}

export async function sendWhatsAppReply(target, text) {
    const token = process.env.WHATSAPP_ACCESS_TOKEN;
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    if (!token || !phoneNumberId) return { ok: false, error: 'missing_env' };

    const toPhone = typeof target === 'string' ? target : (target?.to || '');
    const recipientId = typeof target === 'object' ? (target?.recipient || '') : '';
    if (!toPhone && !recipientId) return { ok: false, error: 'missing_target' };

    const payload = {
        messaging_product: 'whatsapp',
        ...(toPhone ? { to: toPhone } : { recipient: recipientId }),
        type: 'text',
        text: { body: text }
    };

    try {
        const resp = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload)
        });
        if (!resp.ok) {
            const errText = await resp.text().catch(() => '');
            console.error('WhatsApp reply failed:', resp.status, errText);
            return { ok: false, error: errText };
        }
        logWhatsAppMessage({
            direction: 'out',
            phone: toPhone || recipientId,
            messageType: 'text',
            body: String(text || '')
        });
        return { ok: true };
    } catch (err) {
        console.error('WhatsApp reply error:', err.message);
        return { ok: false, error: err.message };
    }
}

export async function sendWhatsAppInteractiveButtons(target, bodyText, buttons) {
    const token = process.env.WHATSAPP_ACCESS_TOKEN;
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    if (!token || !phoneNumberId) return { ok: false, error: 'missing_env' };

    const toPhone = typeof target === 'string' ? target : (target?.to || '');
    const recipientId = typeof target === 'object' ? (target?.recipient || '') : '';
    if (!toPhone && !recipientId) return { ok: false, error: 'missing_target' };

    const payload = {
        messaging_product: 'whatsapp',
        ...(toPhone ? { to: toPhone } : { recipient: recipientId }),
        type: 'interactive',
        interactive: {
            type: 'button',
            body: { text: bodyText },
            action: {
                buttons: buttons.slice(0, 3).map((b) => ({
                    type: 'reply',
                    reply: { id: b.id, title: String(b.title).slice(0, 20) }
                }))
            }
        }
    };

    try {
        const resp = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload)
        });
        if (!resp.ok) {
            const errText = await resp.text().catch(() => '');
            console.error('WhatsApp interactive failed:', resp.status, errText);
            return { ok: false, error: errText };
        }
        const btnLabels = buttons.slice(0, 3).map((b) => `[${b.title}]`).join(' ');
        logWhatsAppMessage({
            direction: 'out',
            phone: toPhone || recipientId,
            messageType: 'interactive',
            body: `${String(bodyText || '')}\n${btnLabels}`.trim()
        });
        return { ok: true };
    } catch (err) {
        console.error('WhatsApp interactive error:', err.message);
        return { ok: false, error: err.message };
    }
}

export async function sendWhatsAppInteractiveList(target, bodyText, buttonText, sections) {
    const token = process.env.WHATSAPP_ACCESS_TOKEN;
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    if (!token || !phoneNumberId) return { ok: false, error: 'missing_env' };

    const toPhone = typeof target === 'string' ? target : (target?.to || '');
    const recipientId = typeof target === 'object' ? (target?.recipient || '') : '';
    const payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        type: 'interactive',
        interactive: {
            type: 'list',
            body: { text: String(bodyText || '').slice(0, 1024) },
            action: {
                button: String(buttonText || 'اختر').slice(0, 20),
                sections: (sections || []).slice(0, 10)
            }
        }
    };
    if (toPhone) payload.to = toPhone;
    else if (recipientId) payload.recipient = recipientId;
    else return { ok: false, error: 'missing_recipient' };

    try {
        const resp = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload)
        });
        if (!resp.ok) {
            const errText = await resp.text().catch(() => '');
            console.error('WhatsApp list failed:', resp.status, errText);
            return { ok: false, error: errText };
        }
        logWhatsAppMessage({
            direction: 'out',
            phone: toPhone || recipientId,
            messageType: 'interactive',
            body: String(bodyText || '').trim()
        });
        return { ok: true };
    } catch (err) {
        console.error('WhatsApp list error:', err.message);
        return { ok: false, error: err.message };
    }
}

export async function sendMerchantNewOrderWhatsApp(merchant, order) {
    const waPhone = toWhatsAppEgyptNumber(merchant?.phone);
    if (!waPhone || !order?._id) return;

    const shortId = String(order._id).slice(-4).toUpperCase();
    const itemsLines = Array.isArray(order.items) && order.items.length > 0
        ? order.items.map((it) => `• ${it.qty || 1}× ${it.name}`).join('\n')
        : '';
    const freeText = order.freeTextOrder ? `📝 ${order.freeTextOrder}` : '';
    const details = [itemsLines, freeText].filter(Boolean).join('\n') || 'طلب جديد';
    const cashLine = order.paymentMethod === 'prepaid'
        ? `💳 الدفع: مدفوع مسبقاً (${order.orderAmount || 0} ج.م)`
        : `💵 كاش المطعم: ${order.orderAmount || 0} ج.م`;

    const bodyText = [
        `🔔 طلب جديد #${shortId} من SARH Go`,
        `👤 العميل: ${order.customerName || 'عميل'}`,
        `📍 التوصيل: ${order.dropoffAddress || ''}`,
        details,
        cashLine,
        'اضغط للموافقة أو الاعتذار فوراً:'
    ].join('\n');

    const res = await sendWhatsAppInteractiveButtons(waPhone, bodyText, [
        { id: `MERCHANT_ACCEPT_20:${order._id}`, title: '✅ قبول (20 د)' },
        { id: `MERCHANT_PROPOSE:${order._id}`, title: '✏️ تعديل / ملاحظة' },
        { id: `MERCHANT_REJECT:${order._id}`, title: '❌ اعتذار' }
    ]);

    if (!res.ok) {
        const botToken = process.env.TELEGRAM_ALERT_BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN;
        const chatId = process.env.TELEGRAM_ALERT_CHAT_ID || process.env.TELEGRAM_CHAT_ID;
        if (botToken && chatId) {
            fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    chat_id: chatId,
                    text: `⚠️ تعذر إرسال كارت واتساب للمطعم «${merchant.name}» (${merchant.phone}) للطلب #${shortId} (غالباً خارج نافذة 24 ساعة — خلي الكاشير يبعت كلمة "جاهز" للبوت).\nتفاصيل الطلب:\n${details}`
                })
            }).catch(() => {});
        }
    }
}

export async function sendMerchantCaptainClaimedWhatsApp(merchant, order, rider) {
    const waPhone = toWhatsAppEgyptNumber(merchant?.phone);
    if (!waPhone || !order?._id || !rider) return;
    const shortId = String(order._id).slice(-4).toUpperCase();
    await sendWhatsAppReply(
        waPhone,
        `🏍️ الكابتن ${rider.name || 'صَرْح Go'} قبل الطلب #${shortId} وفي طريقه لاستلامه الآن.\n📞 رقم الكابتن: ${rider.phone || ''}`
    );
}

export async function sendDailyMerchantShiftReminders() {
    const merchants = await RiderMerchant.find({ isActive: true }).select('_id name phone').lean();
    const token = process.env.WHATSAPP_ACCESS_TOKEN;
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    const templateName = String(process.env.WHATSAPP_DAILY_REMINDER_TEMPLATE || '').trim();
    const results = { total: merchants.length, sent: 0, failed: 0 };

    for (const m of merchants) {
        const waPhone = toWhatsAppEgyptNumber(m.phone);
        if (!waPhone) {
            results.failed += 1;
            continue;
        }
        const bodyText = `صباح الخير في «${m.name}» ☀️\nتذكير سريع: اضغط الزر بالأسفل (أو ابعت كلمة «جاهز») عشان مطعمكم يظهر مفتوح لعملاء أسوان ويستقبل طلبات النهاردة على صَرْح جو 🍔🚀`;
        let res = await sendWhatsAppInteractiveButtons(waPhone, bodyText, [
            { id: `MERCHANT_SHIFT_OPEN:${m._id}`, title: '🟢 جاهز لشغل النهاردة' }
        ]);

        if (!res.ok && templateName && token && phoneNumberId) {
            try {
                const tplResp = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
                    method: 'POST',
                    headers: {
                        Authorization: `Bearer ${token}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        messaging_product: 'whatsapp',
                        to: waPhone,
                        type: 'template',
                        template: {
                            name: templateName,
                            language: { code: 'ar' }
                        }
                    })
                });
                res = { ok: tplResp.ok };
            } catch {
                res = { ok: false };
            }
        }

        if (res.ok) results.sent += 1;
        else results.failed += 1;
    }

    return results;
}

export const verifyWhatsAppWebhook = (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    const expectedToken = process.env.WHATSAPP_VERIFY_TOKEN || 'sarh_wa_verify_2026';

    if (mode === 'subscribe' && token === expectedToken) {
        return res.status(200).send(challenge);
    }
    return res.sendStatus(403);
};

export const handleWhatsAppWebhook = async (req, res) => {
    // Meta يتطلب رد 200 سريعاً لتجنب إعادة الإرسال
    res.sendStatus(200);

    try {
        const entries = req.body?.entry;
        if (!Array.isArray(entries)) return;

        for (const entry of entries) {
            const changes = entry?.changes;
            if (!Array.isArray(changes)) continue;

            for (const change of changes) {
                const messages = change?.value?.messages;
                if (!Array.isArray(messages)) continue;

                const contacts = Array.isArray(change?.value?.contacts) ? change.value.contacts : [];

                for (const msg of messages) {
                    const senderRaw = msg.from || '';
                    const fromUserId = msg.from_user_id || msg.from_parent_user_id || '';
                    const senderPhone = senderRaw ? normalizePhone(senderRaw, 'EG') : '';
                    const contact = contacts.find((c) => (senderRaw && c?.wa_id === senderRaw) || (fromUserId && c?.user_id === fromUserId)) || contacts[0];
                    const resolvedUserId = fromUserId || contact?.user_id || '';
                    const senderUsername = contact?.profile?.username || contact?.username || '';
                    const senderName = contact?.profile?.name || '';
                    const replyTarget = { to: senderRaw, recipient: resolvedUserId };
                    const bodyText = extractIncomingContent(msg);
                    const allowedTypes = ['text', 'image', 'interactive', 'audio', 'video', 'document', 'button'];
                    const loggedType = allowedTypes.includes(msg?.type) ? msg.type : 'other';
                    const mediaObj = msg?.image || msg?.audio || msg?.video || msg?.document || null;
                    logWhatsAppMessage({
                        direction: 'in',
                        phone: senderPhone || senderRaw || (senderUsername ? `@${senderUsername}` : resolvedUserId),
                        contactName: senderName,
                        messageType: loggedType,
                        body: bodyText,
                        mediaId: mediaObj?.id || '',
                        mediaMimeType: mediaObj?.mime_type || ''
                    });
                    const codeMatch = msg?.type === 'text' ? bodyText.match(/SARH-\d{5}/i) : null;
                    const resetMatch = msg?.type === 'text' ? bodyText.match(/RESET-\d{5}/i) : null;
                    const goMatch = msg?.type === 'text' ? bodyText.match(/GO-\d{5}/i) : null;

                    let preloadedGoSession = null;
                    if (goMatch) {
                        const goCode = goMatch[0].toUpperCase();
                        preloadedGoSession = await RiderOtpSession.findOne({
                            verificationCode: goCode,
                            status: 'pending',
                            expiresAt: { $gt: new Date() }
                        });
                    }

                    // تحويل كل رسالة واردة لرقم Meta فوراً لتليجرام
                    await notifyTelegramWhatsApp({
                        senderName,
                        senderRaw,
                        senderPhone,
                        senderUsername,
                        fromUserId: resolvedUserId,
                        sessionPhone: preloadedGoSession?.phone || '',
                        msgType: msg?.type || 'unknown',
                        bodyText,
                        isActivation: Boolean(codeMatch || resetMatch || goMatch)
                    });

                    // معالجة ضغطات أزرار كارت موافقة المطاعم (SARH Go Merchant Bot)
                    const buttonReplyId = msg?.type === 'interactive' ? (msg.interactive?.button_reply?.id || '') : '';
                    if (buttonReplyId.startsWith('MERCHANT_SHIFT_OPEN:')) {
                        const targetMerchantId = buttonReplyId.split(':')[1];
                        const merchantDoc = targetMerchantId ? await RiderMerchant.findById(targetMerchantId) : null;
                        if (merchantDoc) {
                            merchantDoc.isOpen = true;
                            merchantDoc.shiftEndsAt = new Date(Date.now() + 14 * 60 * 60 * 1000);
                            merchantDoc.whatsappWindowEndsAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
                            await merchantDoc.save();
                            await sendWhatsAppReply(
                                replyTarget,
                                `أهلاً بك يا «${merchantDoc.name}» ✅\nتم فتح استقبال أوردرات SARH Go لمدة 14 ساعة متواصلة! يوم شغل موفق 🍔🚀`
                            );
                        }
                        continue;
                    }
                    if (buttonReplyId.startsWith('MERCHANT_')) {
                        const [actionKey, targetOrderId] = buttonReplyId.split(':');
                        const orderDoc = targetOrderId ? await DeliveryOrder.findById(targetOrderId) : null;
                        const shortId = targetOrderId ? String(targetOrderId).slice(-4).toUpperCase() : '';

                        if (!orderDoc) {
                            await sendWhatsAppReply(replyTarget, 'عذراً، هذا الطلب غير موجود أو تم حذفه.');
                            continue;
                        }

                        if (actionKey === 'MERCHANT_ACCEPT_15' || actionKey === 'MERCHANT_ACCEPT_20' || actionKey === 'MERCHANT_ACCEPT_30') {
                            if (orderDoc.merchantStatus !== 'pending_merchant') {
                                await sendWhatsAppReply(replyTarget, `تم التعامل مع الطلب #${shortId} مسبقاً.`);
                                continue;
                            }
                            const prepMins = actionKey === 'MERCHANT_ACCEPT_30' ? 30 : actionKey === 'MERCHANT_ACCEPT_20' ? 20 : 15;
                            const now = new Date();
                            orderDoc.merchantStatus = 'preparing';
                            orderDoc.prepMinutes = prepMins;
                            orderDoc.merchantAcceptedAt = now;
                            orderDoc.dispatchAt = new Date(now.getTime() + Math.max(0, prepMins - 5) * 60000);
                            await orderDoc.save();

                            await sendWhatsAppInteractiveButtons(
                                replyTarget,
                                `✅ تم قبول الطلب #${shortId} (وقت التجهيز ~${prepMins} دقيقة).\nسيتم إرسال أقرب كابتن قبل الجاهزية بـ 5 دقائق.\nاضغط الزر بالأسفل فور تجهيز الطلب:`,
                                [{ id: `MERCHANT_READY:${orderDoc._id}`, title: '📦 الطلب جاهز الآن' }]
                            );
                            continue;
                        }

                        if (actionKey === 'MERCHANT_PROPOSE') {
                            if (orderDoc.merchantStatus !== 'pending_merchant') {
                                await sendWhatsAppReply(replyTarget, `تم التعامل مع الطلب #${shortId} مسبقاً.`);
                                continue;
                            }
                            const rKey = senderPhone || resolvedUserId;
                            if (rKey) {
                                merchantPendingReply.set(rKey, {
                                    type: 'propose_change',
                                    orderId: String(orderDoc._id),
                                    expiresAt: Date.now() + 10 * 60 * 1000
                                });
                            }
                            await sendWhatsAppReply(
                                replyTarget,
                                `✏️ لتعديل سعر الطلب #${shortId} أو إرسال ملاحظة للعميل، اكتب رسالة واحدة الآن (مثال: 95 الشاورما خلصت والبديل كريب) وهتوصل للعميل فوراً للموافقة.`
                            );
                            continue;
                        }

                        if (actionKey === 'MERCHANT_REJECT') {
                            if (orderDoc.merchantStatus !== 'pending_merchant') {
                                await sendWhatsAppReply(replyTarget, `تم التعامل مع الطلب #${shortId} مسبقاً.`);
                                continue;
                            }
                            orderDoc.merchantStatus = 'rejected';
                            orderDoc.status = 'cancelled';
                            orderDoc.cancelledAt = new Date();
                            orderDoc.cancelReason = `اعتذر مطعم ${orderDoc.merchantName || ''} عن تنفيذ الطلب`.trim();
                            await orderDoc.save();

                            const rKey = senderPhone || resolvedUserId;
                            if (rKey) {
                                merchantPendingReply.set(rKey, {
                                    type: 'reject_reason',
                                    orderId: String(orderDoc._id),
                                    expiresAt: Date.now() + 10 * 60 * 1000
                                });
                            }

                            await sendWhatsAppReply(
                                replyTarget,
                                `تم الاعتذار عن الطلب #${shortId} وإبلاغ العميل ✅\nلو حابب تضيف سبب الاعتذار للعميل (اختياري) اكتبه الآن في رسالة (مثال: الصنف خلصان).`
                            );
                            continue;
                        }

                        if (actionKey === 'MERCHANT_READY') {
                            const now = new Date();
                            orderDoc.merchantStatus = 'ready';
                            orderDoc.merchantReadyAt = now;
                            orderDoc.dispatchAt = now;
                            await orderDoc.save();

                            await sendWhatsAppReply(replyTarget, `📦 تم تأكيد جاهزية الطلب #${shortId} ✅ وتم توجيهه لأقرب كابتن فوراً.`);
                            continue;
                        }
                    }

                    // معالجة الرد النصي المنتظر من المطعم (سبب اعتذار أو تعديل سعر/ملاحظة)
                    const pendingKey = senderPhone || resolvedUserId;
                    const pendingState = pendingKey ? merchantPendingReply.get(pendingKey) : null;
                    if (
                        pendingState &&
                        pendingState.expiresAt > Date.now() &&
                        msg?.type === 'text' &&
                        bodyText &&
                        !codeMatch &&
                        !resetMatch &&
                        !goMatch &&
                        !/^(جاهز|مفتوح|فتح|مغلق|قفل)$/i.test(bodyText)
                    ) {
                        merchantPendingReply.delete(pendingKey);
                        const targetOrder = await DeliveryOrder.findById(pendingState.orderId);
                        if (targetOrder) {
                            const sId = String(targetOrder._id).slice(-4).toUpperCase();
                            if (pendingState.type === 'reject_reason') {
                                const cleanReason = bodyText.slice(0, 200);
                                targetOrder.merchantRejectionReason = cleanReason;
                                targetOrder.cancelReason = `اعتذر مطعم ${targetOrder.merchantName || ''}: ${cleanReason}`.trim();
                                await targetOrder.save();
                                await sendWhatsAppReply(replyTarget, `تم حفظ سبب الاعتذار للطلب #${sId} وإظهاره للعميل ✅`);
                                continue;
                            }
                            if (pendingState.type === 'propose_change' && targetOrder.merchantStatus === 'pending_merchant') {
                                const priceMatch = bodyText.match(/^(\d+(?:\.\d+)?)\s*(.*)$/);
                                const newAmt = priceMatch ? Math.round(Number(priceMatch[1])) : targetOrder.orderAmount;
                                const noteText = (priceMatch ? priceMatch[2] : bodyText).trim().slice(0, 300);
                                targetOrder.merchantStatus = 'awaiting_customer_approval';
                                targetOrder.proposedOrderAmount = newAmt;
                                targetOrder.merchantProposalNote = noteText || `تم تعديل سعر الطلب إلى ${newAmt} ج.م`;
                                await targetOrder.save();
                                void notifyCustomerOrderWhatsApp(targetOrder, 'propose_change');
                                await sendWhatsAppReply(
                                    replyTarget,
                                    `تم إرسال التعديل للطلب #${sId} (${newAmt} ج.م) للعميل بنجاح ✅ وبانتظار موافقته الآن.`
                                );
                                continue;
                            }
                        }
                    }

                    // أوامر فتح/إغلاق الشيفت للمطاعم المسجّلة في SARH Go (لفتح نافذة الـ 24 ساعة المجانية في Meta)
                    if (msg?.type === 'text' && /^(جاهز|مفتوح|فتح|مغلق|قفل)$/i.test(bodyText)) {
                        const localEg = senderPhone.startsWith('20') && senderPhone.length === 12
                            ? `0${senderPhone.slice(2)}`
                            : senderPhone;
                        const phoneCandidates = Array.from(new Set([senderPhone, localEg, senderPhone ? `+${senderPhone}` : ''].filter(Boolean)));
                        const merchantDoc = phoneCandidates.length > 0
                            ? await RiderMerchant.findOne({ phone: { $in: phoneCandidates } })
                            : null;
                        if (merchantDoc) {
                            const opening = /^(جاهز|مفتوح|فتح)$/i.test(bodyText);
                            merchantDoc.isOpen = opening;
                            if (opening) {
                                merchantDoc.shiftEndsAt = new Date(Date.now() + 14 * 60 * 60 * 1000);
                                merchantDoc.whatsappWindowEndsAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
                            } else {
                                merchantDoc.shiftEndsAt = null;
                            }
                            await merchantDoc.save();
                            await sendWhatsAppReply(
                                replyTarget,
                                opening
                                    ? `أهلاً بك يا «${merchantDoc.name}» ✅\nتم فتح استقبال أوردرات SARH Go لمدة 14 ساعة متواصلة! أي طلب جديد هيوصلك هنا فوراً بكارت موافقة بضغطة واحدة.`
                                    : `تم إغلاق استقبال أوردرات «${merchantDoc.name}» مؤقتاً 🔒\nابعت كلمة «جاهز» في أي وقت لفتحه تاني.`
                            );
                            continue;
                        }
                        await sendWhatsAppReply(
                            replyTarget,
                            'هذا الرقم غير مسجّل كمطعم/محل في SARH Go حالياً. لتفعيل مطعمك أو محلك على SARH Go أسوان، تواصل مع فريقنا.'
                        );
                        continue;
                    }

                    // تفعيل حساب أو استعادة PIN لـ SARH Go (GO-XXXXX)
                    if (goMatch) {
                        const goSession = preloadedGoSession;

                        if (!goSession) {
                            await sendWhatsAppReply(
                                replyTarget,
                                'عذراً، كود التفعيل غير صحيح أو انتهت صلاحيته. يرجى العودة لصفحة SARH Go لطلب كود جديد.'
                            );
                            continue;
                        }

                        if (goSession.purpose === 'reset_pin') {
                            if (!senderPhone || normalizePhone(goSession.phone, 'EG') !== senderPhone) {
                                await sendWhatsAppReply(
                                    replyTarget,
                                    `يرجى إرسال كود الاستعادة من نفس رقم الموبايل المسجّل في SARH Go (${goSession.phone}) لتأكيد هويتك.`
                                );
                                continue;
                            }

                            goSession.status = 'verified';
                            goSession.resetToken = crypto.randomBytes(24).toString('hex');
                            await goSession.save();

                            await sendWhatsAppReply(
                                replyTarget,
                                'تم التحقق من رقمك بنجاح ✅\nارجع الآن لصفحة SARH Go واكتب الرقم السري (PIN) الجديد.'
                            );
                            continue;
                        }

                        // purpose === 'register':
                        // لو الرقم ظاهر في Meta نتحقق من تطابقه؛ ولو مخفي بسبب WhatsApp Username (BSUID) نفعّل بالكود النشط GO-XXXXX مباشرة
                        if (senderPhone && normalizePhone(goSession.phone, 'EG') !== senderPhone) {
                            await sendWhatsAppReply(
                                replyTarget,
                                `يرجى إرسال كود التفعيل من نفس رقم الموبايل المسجّل في SARH Go (${goSession.phone}) لتأكيد هويتك.`
                            );
                            continue;
                        }

                        let customer = await RiderCustomer.findOne({ phone: goSession.phone });
                        const waWindowEndsAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
                        if (!customer) {
                            customer = await RiderCustomer.create({
                                name: goSession.payload?.name || 'عميل صَرْح Go',
                                phone: goSession.phone,
                                pinHash: goSession.payload?.pinHash,
                                accountType: goSession.payload?.accountType === 'merchant' ? 'merchant' : 'customer',
                                city: goSession.payload?.city || 'aswan',
                                lastLoginAt: new Date(),
                                whatsappWindowEndsAt: waWindowEndsAt,
                                whatsappReplyTarget: replyTarget
                            });
                        } else {
                            customer.whatsappWindowEndsAt = waWindowEndsAt;
                            customer.whatsappReplyTarget = replyTarget;
                            await customer.save();
                        }

                        goSession.customerId = customer._id;
                        goSession.status = 'verified';
                        await goSession.save();

                        const sarhGoUrl = 'https://sarh-eg.vercel.app/go';
                        await sendWhatsAppReply(
                            replyTarget,
                            `أهلاً بك في صَرْح Go أسوان! 🏍️🎉\nتم تفعيل حسابك «${customer.name}» بنجاح.\nارجع للصفحة دلوقتي وهتدخلك أوتوماتيك لطلب طيّارك في ثواني.\n\n📲 ولأسرع تجربة وعشان توصلك عروضنا وإشعارات طلباتك لحظياً ببلاش، حمّل تطبيق الأندرويد أو اطلب مباشرة من موقعنا:\n${sarhGoUrl}`
                        );
                        continue;
                    }

                    if (resetMatch) {
                        const resetCode = resetMatch[0].toUpperCase();
                        const resetDoc = await PasswordReset.findOne({
                            resetCode,
                            status: 'pending',
                            expiresAt: { $gt: new Date() }
                        });

                        if (!resetDoc) {
                            await sendWhatsAppReply(
                                senderRaw,
                                'عذراً، كود استعادة كلمة المرور غير صحيح أو انتهت صلاحيته. يرجى طلب كود جديد من صفحة تسجيل الدخول.'
                            );
                            continue;
                        }

                        if (resetDoc.phone !== senderPhone) {
                            await sendWhatsAppReply(
                                senderRaw,
                                `يرجى إرسال كود الاستعادة من نفس رقم الموبايل المسجّل بالحساب (${resetDoc.phone}) لتأكيد هويتك.`
                            );
                            continue;
                        }

                        resetDoc.status = 'verified';
                        resetDoc.resetToken = crypto.randomBytes(24).toString('hex');
                        await resetDoc.save();

                        await sendWhatsAppReply(
                            senderRaw,
                            'تم التحقق من رقمك بنجاح ✅\nارجع الآن لصفحة استعادة كلمة المرور في صَرْح واكتب كلمة المرور الجديدة.'
                        );
                        continue;
                    }

                    if (!codeMatch) {
                        await handleGoWhatsAppBot({
                            msg,
                            senderRaw,
                            senderPhone,
                            senderName,
                            bodyText
                        });
                        continue;
                    }

                    const code = codeMatch[0].toUpperCase();
                    const pending = await PendingRegistration.findOne({
                        verificationCode: code,
                        status: 'pending',
                        expiresAt: { $gt: new Date() }
                    });

                    if (!pending) {
                        await sendWhatsAppReply(
                            senderRaw,
                            'عذراً، كود التفعيل غير صحيح أو انتهت صلاحيته. يرجى العودة لصفحة التسجيل لطلب كود جديد.'
                        );
                        continue;
                    }

                    // التحقق الصارم: يجب أن يكون رقم الراسل في واتساب مطابقاً للرقم المسجل في الفورم
                    if (pending.phone !== senderPhone) {
                        await sendWhatsAppReply(
                            senderRaw,
                            `يرجى إرسال كود التفعيل من نفس رقم الموبايل الذي سجلت به في صَرْح (${pending.phone}) لتأكيد ملكية الرقم.`
                        );
                        continue;
                    }

                    try {
                        const { tenant } = await finalizeTenantCreation(pending);
                        const frontendUrl = (process.env.FRONTEND_URL || 'https://sarh-eg.vercel.app').replace(/\/$/, '');

                        await sendWhatsAppReply(
                            senderRaw,
                            `أهلاً بك في صَرْح Lounge! 🎉\nتم تفعيل صالتك «${tenant.name}» والتجربة المجانية لمدة 7 أيام بنجاح.\n\nتقدر تفتح لوحة التحكم دلوقتي من هنا:\n${frontendUrl}/lounge\n\nلو حابب نجهّزلك الغرف والمنيو مجاناً في 10 دقايق، ابعتلنا على واتساب الدعم والمبيعات: ${SALES_WHATSAPP_NUMBER}`
                        );
                    } catch (err) {
                        if (err.message === 'ALREADY_REGISTERED') {
                            await sendWhatsAppReply(
                                senderRaw,
                                'هذا الرقم أو البريد الإلكتروني مسجّل بالفعل على صَرْح. يمكنك تسجيل الدخول مباشرة.'
                            );
                        } else {
                            console.error('Finalize registration via WhatsApp error:', err);
                        }
                    }
                }
            }
        }
    } catch (error) {
        console.error('WhatsApp Webhook Processing Error:', error);
    }
};
