// src/modules/webhook/whatsappWebhookController.js
import PendingRegistration from '../../models/PendingRegistration.js';
import { finalizeTenantCreation } from '../tenant/tenantController.js';
import { normalizePhone } from '../../utils/phone.js';

const SALES_WHATSAPP_NUMBER = '01152306375';

async function sendWhatsAppReply(toPhone, text) {
    const token = process.env.WHATSAPP_ACCESS_TOKEN;
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    if (!token || !phoneNumberId) return;

    try {
        const resp = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                messaging_product: 'whatsapp',
                to: toPhone,
                type: 'text',
                text: { body: text }
            })
        });
        if (!resp.ok) {
            const errText = await resp.text().catch(() => '');
            console.error('WhatsApp reply failed:', resp.status, errText);
        }
    } catch (err) {
        console.error('WhatsApp reply error:', err.message);
    }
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

                for (const msg of messages) {
                    if (msg?.type !== 'text') continue;

                    const senderRaw = msg.from || '';
                    const senderPhone = normalizePhone(senderRaw, 'EG');
                    const bodyText = (msg.text?.body || '').trim();

                    const codeMatch = bodyText.match(/SARH-\d{5}/i);
                    if (!codeMatch) continue;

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
