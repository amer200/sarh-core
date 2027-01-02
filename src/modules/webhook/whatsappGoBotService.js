// src/modules/webhook/whatsappGoBotService.js
import crypto from 'crypto';
import WhatsAppBotSession from '../riders/models/WhatsAppBotSession.js';
import RiderMerchant from '../riders/models/RiderMerchant.js';
import DeliveryOrder from '../riders/models/DeliveryOrder.js';
import RidersConfig from '../riders/models/RidersConfig.js';
import { notifyAvailableRiders } from '../riders/fcmService.js';
import {
    toWhatsAppEgyptNumber,
    sendWhatsAppReply,
    sendWhatsAppInteractiveButtons,
    sendWhatsAppInteractiveList,
    sendMerchantNewOrderWhatsApp
} from './whatsappWebhookController.js';

const SESSION_TTL_MS = 2 * 60 * 60 * 1000; // ساعتين
const FRONTEND_URL = (process.env.FRONTEND_URL || 'https://sarh-eg.vercel.app').replace(/\/$/, '');

const RESET_WORDS = new Set([
    'جو', 'go', 'ابدأ', 'ابدا', 'البداية', 'القائمة', 'قائمة', 'منيو',
    'الغاء', 'إلغاء', 'cancel', 'menu', 'start', 'hi', 'hello',
    'السلام عليكم', 'اهلا', 'أهلا', 'مساء الخير', 'صباح الخير'
]);

const haversineKm = (a, b) => {
    if (!a?.lat || !a?.lng || !b?.lat || !b?.lng) return 3;
    const toRad = (v) => (v * Math.PI) / 180;
    const R = 6371;
    const dLat = toRad(b.lat - a.lat);
    const dLng = toRad(b.lng - a.lng);
    const h =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return Math.max(0.5, Number((2 * R * Math.asin(Math.sqrt(h))).toFixed(2)));
};

const estimateFee = async (pickupCoords, dropoffCoords) => {
    const cfg = await RidersConfig.findOne({ city: 'aswan' }).lean().catch(() => null);
    const distanceKm = haversineKm(pickupCoords, dropoffCoords);
    const pricePerKm = Number(cfg?.pricePerKm ?? 10);
    const minFee = Number(cfg?.minDeliveryFee ?? 30);
    const raw = Math.max(minFee, distanceKm * pricePerKm);
    const rounded = Math.ceil(raw / 5) * 5;
    return {
        distanceKm,
        deliveryFee: Math.max(minFee, rounded),
        platformFee: Math.max(0, Number(cfg?.defaultPlatformFee || 0))
    };
};

const extractWhatsAppPin = (msg) => {
    if (msg?.type === 'location' && msg.location) {
        const lat = Number(msg.location.latitude);
        const lng = Number(msg.location.longitude);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
            const label = [msg.location.name, msg.location.address].filter(Boolean).join(' — ') || 'موقع واتساب (GPS)';
            return {
                address: label,
                coords: { lat, lng },
                mapsUrl: `https://www.google.com/maps?q=${lat},${lng}`
            };
        }
    }
    return null;
};

const extractInteractiveId = (msg) => {
    if (msg?.type === 'interactive') {
        return msg.interactive?.button_reply?.id || msg.interactive?.list_reply?.id || '';
    }
    return '';
};

const saveSession = async (phone, senderRaw, customerName, step, data = {}, newLocationToken = false) => {
    const update = {
        senderRaw,
        customerName: customerName || 'عميل واتساب',
        step,
        data,
        expiresAt: new Date(Date.now() + SESSION_TTL_MS)
    };
    if (newLocationToken) {
        update.locationToken = crypto.randomBytes(12).toString('hex');
    }
    return WhatsAppBotSession.findOneAndUpdate(
        { phone },
        { $set: update },
        { upsert: true, new: true }
    );
};

const sendMainMenu = async (senderRaw, customerName) => {
    const firstName = customerName ? ` يا ${customerName.split(' ')[0]}` : '';
    await sendWhatsAppInteractiveButtons(
        senderRaw,
        `أهلاً بيك${firstName} مع *جو — SARH Go* في أسوان 🛵🔥\nنفس سعر المطعم 0% عمولة، وطيّارك مسافة السكة!\n\nاختار عايز تطلب إيه دلوقتي:`,
        [
            { id: 'go_food', title: '🍔 اطلب من مطعم' },
            { id: 'go_ride', title: '🏍️ مشوار' },
            { id: 'go_free', title: '🛍️ طلب حر' }
        ]
    );
};

const ORDER_STATUS_AR = {
    pending: '⏳ في انتظار الكابتن / المطعم',
    accepted: '🛵 كابتن قبل طلبك وفي طريقه للاستلام',
    picked_up: '🚀 الكابتن استلم الطلب وفي الطريق إليك',
    delivered: '✅ تم التسليم بنجاح',
    cancelled: '❌ تم إلغاء الطلب'
};

export async function notifyCustomerOrderWhatsApp(order, eventType, extra = {}) {
    try {
        const waPhone = toWhatsAppEgyptNumber(order?.customerPhone);
        if (!waPhone || !order?._id) return;
        const oid = String(order._id);
        const code = order.orderCode || oid.slice(-4).toUpperCase();
        const riderName = extra?.rider?.name || order?.riderId?.name || 'كابتن صَرْح';
        const riderPhone = extra?.rider?.phone || order?.riderId?.phone || '';

        if (eventType === 'preparing') {
            await sendWhatsAppInteractiveButtons(
                waPhone,
                `🔥 *المطعم وافق على طلبك #${code}!*\nمطعم *${order.merchantName || 'المطعم'}* بدأ يجهّز طلبك دلوقتي وهيتسلّم لأقرب كابتن فوراً.`,
                [
                    { id: `go_track_${oid}`, title: '📦 متابعة طلبي' }
                ]
            );
            return;
        }

        if (eventType === 'rejected') {
            const reason = extra?.reason || order.merchantRejectionReason || 'المطعم مشغول حالياً';
            await sendWhatsAppInteractiveButtons(
                waPhone,
                `عذراً يا فندم — اعتذر *${order.merchantName || 'المطعم'}* عن طلبك #${code}.\nالسبب: _${reason}_\n\nتقدر تختار مطعم تاني مفتوح دلوقتي بضغطة واحدة 👇`,
                [
                    { id: 'go_food', title: '🍔 مطعم تاني' },
                    { id: 'go_menu', title: '🏠 القائمة الرئيسية' }
                ]
            );
            return;
        }

        if (eventType === 'accepted') {
            await sendWhatsAppInteractiveButtons(
                waPhone,
                `🛵 *كابتن قبل طلبك #${code}!*\n👤 الكابتن: *${riderName}*${riderPhone ? `\n📱 الموبايل: ${riderPhone}` : ''}\nجاري التوجه للاستلام دلوقتي.`,
                [
                    { id: `go_track_${oid}`, title: '📦 متابعة طلبي' },
                    { id: 'go_menu', title: '🏠 القائمة الرئيسية' }
                ]
            );
            return;
        }

        if (eventType === 'picked_up') {
            await sendWhatsAppInteractiveButtons(
                waPhone,
                `🚀 *طلبك #${code} في الطريق ليك دلوقتي!*\n👤 الكابتن: *${riderName}*${riderPhone ? `\n📱 الموبايل: ${riderPhone}` : ''}\nخليك جاهز للاستلام 🛵💨`,
                [
                    { id: `go_track_${oid}`, title: '📦 متابعة طلبي' }
                ]
            );
            return;
        }

        if (eventType === 'propose_change') {
            const note = order.merchantProposalNote || 'يوجد تعديل على الطلب';
            const newAmt = order.proposedOrderAmount != null ? Number(order.proposedOrderAmount) : Number(order.orderAmount || 0);
            const total = newAmt + Number(order.deliveryFee || 0);
            await sendWhatsAppInteractiveButtons(
                waPhone,
                `📩 *ملاحظة من ${order.merchantName || 'المطعم'} على طلبك #${code}:*\n\n📝 ${note}\n💵 سعر الأكل بعد التعديل: *${newAmt} ج.م*\n💰 الإجمالي بالتوصيل: *${total} ج.م*\n\nموافق نبدأ التجهيز؟`,
                [
                    { id: `go_acc_prop_${oid}`, title: '✅ موافق على التعديل' },
                    { id: `go_cancel_ord_${oid}`, title: '❌ إلغاء الطلب' }
                ]
            );
            return;
        }

        if (eventType === 'delivered') {
            await sendWhatsAppInteractiveButtons(
                waPhone,
                `🎉 *تم تسليم طلبك #${code} بنجاح — بالهنا والشفا!*\nإيه رأيك في تجربتك مع *جو — SARH Go* النهاردة؟`,
                [
                    { id: `go_rate_good_${oid}`, title: '⭐ ممتاز' },
                    { id: `go_rate_issue_${oid}`, title: '⚠️ فيه ملاحظة' },
                    { id: 'go_food', title: '🍔 طلب جديد' }
                ]
            );
        }
    } catch (err) {
        console.error('notifyCustomerOrderWhatsApp error:', err.message);
    }
}

const sendLocationPrompt = async (senderRaw, label, locationToken, mode = 'dropoff') => {
    const mapUrl = `${FRONTEND_URL}/riders/pick-location?t=${locationToken}&mode=${mode}`;
    await sendWhatsAppReply(
        senderRaw,
        `📍 *تحديد ${label}:*\n\nاختار أي طريقة من الاتنين دول (بدون كتابة):\n1️⃣ ابعت *لوكيشن واتساب* من علامة الدبوس 📎 ← الموقع.\n2️⃣ أو افتح *خريطة صَرْح* وحدد الدبوس وهنكمّل هنا أوتوماتيك:\n${mapUrl}`
    );
};

const sendMerchantMenuPicker = async (senderRaw, merchant, categoryFilter = null, page = 0) => {
    const avail = (merchant.menu || []).filter((it) => it.isAvailable !== false);
    const categories = Array.from(new Set(avail.map((it) => it.category || 'عام')));

    // لو فيه أكتر من قسم وأكتر من 9 أصناف ولم يختر قسم بعد → اعرض الأقسام
    if (!categoryFilter && categories.length > 1 && avail.length > 9) {
        const rows = categories.slice(0, 10).map((cat, idx) => {
            const count = avail.filter((it) => (it.category || 'عام') === cat).length;
            return {
                id: `go_cat_${idx}`,
                title: String(cat).slice(0, 24),
                description: `${count} صنف متاح`
            };
        });
        await sendWhatsAppInteractiveList(
            senderRaw,
            `🍽️ *${merchant.name}*\nاختار القسم اللي تحب تطلب منه:`,
            'عرض الأقسام',
            [{ title: 'أقسام المنيو', rows }]
        );
        return { mode: 'category', categories };
    }

    const listItems = categoryFilter
        ? avail.filter((it) => (it.category || 'عام') === categoryFilter)
        : avail;

    const pageSize = 9;
    const start = page * pageSize;
    const slice = listItems.slice(start, start + pageSize);
    const rows = slice.map((it, i) => ({
        id: `go_it_${start + i}`,
        title: String(it.name).slice(0, 24),
        description: `${it.price} ج.م${it.description ? ` — ${String(it.description)}` : ''}`.slice(0, 72)
    }));

    if (start + pageSize < listItems.length) {
        rows.push({
            id: `go_pg_${page + 1}`,
            title: '➡️ أصناف أكثر...',
            description: `عرض باقي الأصناف (${listItems.length - (start + pageSize)} صنف)`
        });
    }

    await sendWhatsAppInteractiveList(
        senderRaw,
        `🍽️ *${merchant.name}*${categoryFilter ? ` — قسم ${categoryFilter}` : ''}\nاختار الصنف اللي عايز تضيفه للسلة:`,
        'اختيار صنف',
        [{ title: categoryFilter ? String(categoryFilter).slice(0, 24) : 'المنيو', rows }]
    );
    return { mode: 'item', listItems };
};

const advanceAfterLocation = async (session, loc) => {
    const phoneKey = session.phone;
    const senderRaw = session.senderRaw || phoneKey;
    const senderName = session.customerName || 'عميل واتساب';

    if (session.step === 'merchant_location') {
        const d = session.data || {};
        const est = await estimateFee(d.merchantCoords, loc.coords, 'delivery');
        const items = Array.isArray(d.items) ? d.items : [];
        const itemsTotal = items.reduce((s, it) => s + (Number(it.price) || 0) * (Number(it.qty) || 1), 0);
        const itemsText = items.map((it) => `• ${it.qty}× ${it.name} (${it.price * it.qty} ج)`).join('\n');
        const nextData = {
            ...d,
            dropoffAddress: loc.address,
            dropoffCoords: loc.coords,
            dropoffMapsUrl: loc.mapsUrl,
            orderAmount: itemsTotal,
            deliveryFee: est.deliveryFee,
            distanceKm: est.distanceKm,
            platformFee: est.platformFee
        };
        await saveSession(phoneKey, senderRaw, senderName, 'merchant_confirm', nextData);
        await sendWhatsAppInteractiveButtons(
            senderRaw,
            `📋 *ملخص طلبك من ${nextData.merchantName}:*\n\n${itemsText}\n\n💵 الأكل: *${itemsTotal} ج.م*\n🛵 التوصيل: *${nextData.deliveryFee} ج.م*\n💰 الإجمالي: *${itemsTotal + nextData.deliveryFee} ج.م*\n📍 التوصيل إلى: ${nextData.dropoffAddress}\n\nتأكيد وإرسال للمطعم الآن؟`,
            [
                { id: 'go_confirm_merchant', title: '✅ تأكيد الطلب' },
                { id: 'go_cancel', title: '❌ إلغاء' }
            ]
        );
        return;
    }

    if (session.step === 'ride_pickup') {
        const updated = await saveSession(
            phoneKey,
            senderRaw,
            senderName,
            'ride_dropoff',
            {
                pickupAddress: loc.address,
                pickupCoords: loc.coords,
                pickupMapsUrl: loc.mapsUrl
            },
            true
        );
        await sendLocationPrompt(senderRaw, 'نقطة الوصول (المكان اللي رايحله)', updated.locationToken, 'dropoff');
        return;
    }

    if (session.step === 'ride_dropoff') {
        const d = session.data || {};
        const est = await estimateFee(d.pickupCoords, loc.coords, 'ride');
        const nextData = {
            ...d,
            dropoffAddress: loc.address,
            dropoffCoords: loc.coords,
            dropoffMapsUrl: loc.mapsUrl,
            deliveryFee: est.deliveryFee,
            distanceKm: est.distanceKm,
            platformFee: est.platformFee
        };
        await saveSession(phoneKey, senderRaw, senderName, 'ride_confirm', nextData);
        await sendWhatsAppInteractiveButtons(
            senderRaw,
            `🏍️ *ملخص المشوار:*\n\n🟢 من: ${nextData.pickupAddress}\n🔴 إلى: ${nextData.dropoffAddress}\n💰 الأجرة التقديرية: *${nextData.deliveryFee} ج.م*\n\nتأكيد وطلب أقرب كابتن الآن؟`,
            [
                { id: 'go_confirm_ride', title: '✅ تأكيد المشوار' },
                { id: 'go_cancel', title: '❌ إلغاء' }
            ]
        );
        return;
    }

    if (session.step === 'free_location') {
        const d = session.data || {};
        const est = await estimateFee({ lat: 24.0889, lng: 32.8998 }, loc.coords, 'delivery');
        const nextData = {
            ...d,
            dropoffAddress: loc.address,
            dropoffCoords: loc.coords,
            dropoffMapsUrl: loc.mapsUrl,
            deliveryFee: est.deliveryFee,
            distanceKm: est.distanceKm,
            platformFee: est.platformFee
        };
        await saveSession(phoneKey, senderRaw, senderName, 'free_confirm', nextData);
        await sendWhatsAppInteractiveButtons(
            senderRaw,
            `🛍️ *ملخص الطلب الحر (${nextData.freeCategory || 'طلب'}):*\n\n📝 المطلوب: ${nextData.freeTextOrder}\n📍 التسليم إلى: ${nextData.dropoffAddress}\n🛵 رسوم التوصيل: *${nextData.deliveryFee} ج.م*\n💵 الدفع: كاش عند الاستلام مع الفاتورة\n\nتأكيد وإرسال للكباتن الآن؟`,
            [
                { id: 'go_confirm_free', title: '✅ تأكيد الطلب' },
                { id: 'go_cancel', title: '❌ إلغاء' }
            ]
        );
    }
};

export async function submitWhatsAppMapLocation(req, res) {
    try {
        const token = String(req.body?.token || '').trim();
        const lat = Number(req.body?.lat);
        const lng = Number(req.body?.lng);
        const address = String(req.body?.address || '').trim() || 'موقع محدد على خريطة صَرْح';

        if (!token || !Number.isFinite(lat) || !Number.isFinite(lng)) {
            return res.status(400).json({ error: 'بيانات الموقع غير مكتملة' });
        }

        const session = await WhatsAppBotSession.findOneAndUpdate(
            { locationToken: token },
            { $set: { locationToken: '' } },
            { new: false }
        );
        if (!session) {
            return res.status(404).json({ error: 'انتهت صلاحية رابط الخريطة أو تم استخدامه بالفعل — ارجع للواتساب واكتب «جو».' });
        }

        const loc = {
            address,
            coords: { lat, lng },
            mapsUrl: `https://www.google.com/maps?q=${lat},${lng}`
        };

        await advanceAfterLocation(session, loc);
        return res.status(200).json({ ok: true, message: 'تم حفظ الموقع وإرسال الخطوة التالية على الواتساب ✅' });
    } catch (error) {
        console.error('submitWhatsAppMapLocation Error:', error);
        return res.status(500).json({ error: 'تعذر حفظ الموقع' });
    }
}

export async function handleGoWhatsAppBot({ msg, senderRaw, senderPhone, senderName, bodyText }) {
    const phoneKey = senderPhone || String(senderRaw || '').replace(/\D/g, '');
    if (!phoneKey) return;

    const interactiveId = extractInteractiveId(msg);
    const normalizedText = String(bodyText || '').trim().toLowerCase();

    let session = await WhatsAppBotSession.findOne({ phone: phoneKey });

    // أزرار متابعة الطلب والإلغاء والتقييم (تعمل في أي وقت حتى بدون جلسة نشطة)
    if (interactiveId.startsWith('go_track_')) {
        const oid = interactiveId.replace('go_track_', '').trim();
        const ord = await DeliveryOrder.findById(oid).populate('riderId', 'name phone').lean().catch(() => null);
        if (!ord) {
            await sendWhatsAppReply(senderRaw, 'تعذر العثور على هذا الطلب. اكتب *جو* لبدء طلب جديد.');
            return;
        }
        const statusLabel = ORDER_STATUS_AR[ord.status] || ord.status;
        const total = (Number(ord.orderAmount) || 0) + (Number(ord.deliveryFee) || 0);
        const riderLine = ord.riderId?.name
            ? `\n🛵 الكابتن: *${ord.riderId.name}*${ord.riderId.phone ? ` (${ord.riderId.phone})` : ''}`
            : '';
        const buttons = [{ id: `go_track_${oid}`, title: '🔄 تحديث الحالة' }];
        const canCancel = ord.status === 'pending' && !['preparing', 'ready'].includes(ord.merchantStatus);
        if (canCancel) {
            buttons.push({ id: `go_cancel_ord_${oid}`, title: '❌ إلغاء الطلب' });
        } else {
            buttons.push({ id: 'go_menu', title: '🏠 القائمة الرئيسية' });
        }
        await sendWhatsAppInteractiveButtons(
            senderRaw,
            `📦 *حالة طلبك #${ord.orderCode}:*\n${statusLabel}${riderLine}\n💰 الإجمالي: *${total} ج.م*`,
            buttons
        );
        return;
    }

    if (interactiveId.startsWith('go_acc_prop_')) {
        const oid = interactiveId.replace('go_acc_prop_', '').trim();
        const ord = await DeliveryOrder.findById(oid);
        if (!ord || ord.merchantStatus !== 'awaiting_customer_approval') {
            await sendWhatsAppReply(senderRaw, 'تم تحديث حالة هذا الطلب بالفعل.');
            return;
        }
        if (ord.proposedOrderAmount != null) ord.orderAmount = Number(ord.proposedOrderAmount);
        ord.merchantStatus = 'preparing';
        await ord.save();
        if (ord.merchantId) {
            RiderMerchant.findById(ord.merchantId).select('name phone').lean().then((m) => {
                if (m?.phone) {
                    sendWhatsAppReply(
                        toWhatsAppEgyptNumber(m.phone),
                        `✅ وافق العميل على التعديل للطلب #${ord.orderCode} (${ord.orderAmount} ج.م) — يمكنك البدء في التجهيز الآن!`
                    ).catch(() => {});
                }
            }).catch(() => {});
        }
        await sendWhatsAppInteractiveButtons(
            senderRaw,
            `✅ *تم تأكيد موافقتك على التعديل للطلب #${ord.orderCode}!*\nالمطعم بدأ التجهيز دلوقتي وهنبلغك أول ما الكابتن يتحرك 🛵`,
            [{ id: `go_track_${oid}`, title: '📦 متابعة طلبي' }]
        );
        return;
    }

    if (interactiveId.startsWith('go_cancel_ord_')) {
        const oid = interactiveId.replace('go_cancel_ord_', '').trim();
        const ord = await DeliveryOrder.findById(oid);
        if (!ord) {
            await sendWhatsAppReply(senderRaw, 'الطلب غير موجود.');
            return;
        }
        if (ord.status !== 'pending' || ['preparing', 'ready'].includes(ord.merchantStatus)) {
            await sendWhatsAppReply(senderRaw, 'عذراً، المطعم بدأ بالفعل في تجهيز طلبك ولا يمكن إلغاؤه الآن.');
            return;
        }
        ord.status = 'cancelled';
        ord.cancelledAt = new Date();
        ord.cancelReason = 'إلغاء من العميل عبر واتساب';
        await ord.save();
        await sendWhatsAppInteractiveButtons(
            senderRaw,
            `تم إلغاء طلبك #${ord.orderCode} بنجاح ✅\nلو تحب تطلب حاجة تانية إحنا جاهزين في أي وقت 👇`,
            [
                { id: 'go_food', title: '🍔 طلب جديد' },
                { id: 'go_menu', title: '🏠 القائمة الرئيسية' }
            ]
        );
        return;
    }

    if (interactiveId.startsWith('go_rate_good_')) {
        await sendWhatsAppInteractiveButtons(
            senderRaw,
            'شكراً لذوقك وتقييمك الجميل ⭐❤️\nمبسوطين إن الخدمة عجبتك — مستنيينك في طلبك الجاي مع *جو*!',
            [
                { id: 'go_food', title: '🍔 طلب جديد' },
                { id: 'go_menu', title: '🏠 القائمة الرئيسية' }
            ]
        );
        return;
    }

    if (interactiveId.startsWith('go_rate_issue_')) {
        const oid = interactiveId.replace('go_rate_issue_', '').trim();
        const botToken = process.env.TELEGRAM_ALERT_BOT_TOKEN;
        const chatId = process.env.TELEGRAM_ALERT_CHAT_ID;
        if (botToken && chatId) {
            fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    chat_id: chatId,
                    text: `⚠️ ملاحظة عميل واتساب بعد التسليم\n• الطلب: ${oid}\n• العميل: ${senderName || 'عميل'} (${phoneKey})`
                })
            }).catch(() => {});
        }
        await sendWhatsAppReply(
            senderRaw,
            'آسفين جداً لو في أي حاجة ما عجبتكش 🙏\nتم إبلاغ إدارة *صَرْح جو* فوراً وهنتواصل معاك نحلّها حالاً.'
        );
        return;
    }

    if (!session || RESET_WORDS.has(normalizedText) || interactiveId === 'go_cancel' || interactiveId === 'go_menu') {
        await saveSession(phoneKey, senderRaw, senderName, 'main_menu', {});
        await sendMainMenu(senderRaw, senderName);
        return;
    }

    // 1) اختيارات القائمة الرئيسية
    if (interactiveId === 'go_food') {
        const nowMs = Date.now();
        const merchants = await RiderMerchant.find({ city: 'aswan', isActive: true, isOpen: true })
            .select('_id name address coords menu shiftEndsAt')
            .lean();
        const openMerchants = merchants.filter(
            (m) => !m.shiftEndsAt || new Date(m.shiftEndsAt).getTime() > nowMs
        );

        if (openMerchants.length === 0) {
            await sendWhatsAppInteractiveButtons(
                senderRaw,
                'المطاعم الشريكة مقفولة حالياً — تقدر تطلب من أي مكان في أسوان عن طريق *الطلب الحر* 👇',
                [
                    { id: 'go_free', title: '🛍️ طلب حر' },
                    { id: 'go_menu', title: '🏠 القائمة الرئيسية' }
                ]
            );
            return;
        }

        await saveSession(phoneKey, senderRaw, senderName, 'choose_merchant', {});
        const rows = openMerchants.slice(0, 10).map((m) => ({
            id: `go_m_${m._id}`,
            title: String(m.name).slice(0, 24),
            description: `${(m.menu || []).length} صنف — ${String(m.address || 'أسوان').slice(0, 40)}`
        }));

        await sendWhatsAppInteractiveList(
            senderRaw,
            `دي المطاعم المفتوحة دلوقتي على *صَرْح جو* في أسوان 🍽️\nاختار المطعم:`,
            'عرض المطاعم',
            [{ title: 'مطاعم أسوان المفتوحة', rows }]
        );
        return;
    }

    if (interactiveId === 'go_ride') {
        const updated = await saveSession(phoneKey, senderRaw, senderName, 'ride_pickup', {}, true);
        await sendLocationPrompt(senderRaw, 'نقطة الانطلاق (مكانك الحالي)', updated.locationToken, 'pickup');
        return;
    }

    if (interactiveId === 'go_free') {
        await saveSession(phoneKey, senderRaw, senderName, 'free_type', {});
        await sendWhatsAppInteractiveButtons(
            senderRaw,
            '🛍️ *طلب حر في أسوان* — اختار نوع الطلب:',
            [
                { id: 'go_ft_pharmacy', title: '💊 صيدلية' },
                { id: 'go_ft_market', title: '🛒 سوبرماركت' },
                { id: 'go_ft_parcel', title: '📦 توصيل طرد' }
            ]
        );
        return;
    }

    // 2) مسار المطاعم بالاختيارات والسلة الحقيقية
    if (interactiveId.startsWith('go_m_')) {
        const merchantId = interactiveId.replace('go_m_', '').trim();
        const merchant = await RiderMerchant.findById(merchantId).lean();
        if (!merchant || !merchant.isActive) {
            await sendMainMenu(senderRaw, senderName);
            return;
        }
        const resPicker = await sendMerchantMenuPicker(senderRaw, merchant, null, 0);
        await saveSession(phoneKey, senderRaw, senderName, resPicker.mode === 'category' ? 'choose_category' : 'choose_item', {
            merchantId: String(merchant._id),
            merchantName: merchant.name,
            merchantAddress: merchant.address,
            merchantCoords: merchant.coords || { lat: 24.0889, lng: 32.8998 },
            categories: resPicker.categories || [],
            currentCategory: null,
            items: []
        });
        return;
    }

    if (interactiveId.startsWith('go_cat_') && session.data?.merchantId) {
        const idx = Number(interactiveId.replace('go_cat_', ''));
        const cat = (session.data.categories || [])[idx] || null;
        const merchant = await RiderMerchant.findById(session.data.merchantId).lean();
        if (!merchant) return;
        await sendMerchantMenuPicker(senderRaw, merchant, cat, 0);
        await saveSession(phoneKey, senderRaw, senderName, 'choose_item', {
            ...session.data,
            currentCategory: cat
        });
        return;
    }

    if (interactiveId.startsWith('go_pg_') && session.data?.merchantId) {
        const page = Number(interactiveId.replace('go_pg_', '')) || 0;
        const merchant = await RiderMerchant.findById(session.data.merchantId).lean();
        if (!merchant) return;
        await sendMerchantMenuPicker(senderRaw, merchant, session.data.currentCategory || null, page);
        return;
    }

    if (interactiveId.startsWith('go_it_') && session.data?.merchantId) {
        const idx = Number(interactiveId.replace('go_it_', ''));
        const merchant = await RiderMerchant.findById(session.data.merchantId).lean();
        if (!merchant) return;
        const avail = (merchant.menu || []).filter((it) => it.isAvailable !== false);
        const listItems = session.data.currentCategory
            ? avail.filter((it) => (it.category || 'عام') === session.data.currentCategory)
            : avail;
        const picked = listItems[idx];
        if (!picked) return;

        await saveSession(phoneKey, senderRaw, senderName, 'choose_qty', {
            ...session.data,
            pendingItem: { name: picked.name, price: picked.price }
        });
        await sendWhatsAppInteractiveButtons(
            senderRaw,
            `🍽️ *${picked.name}* (${picked.price} ج.م)\nاختار الكمية المطلوبة:`,
            [
                { id: 'go_qty_1', title: '1' },
                { id: 'go_qty_2', title: '2' },
                { id: 'go_qty_3', title: '3' }
            ]
        );
        return;
    }

    if (interactiveId.startsWith('go_qty_') && session.step === 'choose_qty' && session.data?.pendingItem) {
        const qty = Math.max(1, Math.min(10, Number(interactiveId.replace('go_qty_', '')) || 1));
        const prevItems = Array.isArray(session.data.items) ? [...session.data.items] : [];
        const p = session.data.pendingItem;
        const existing = prevItems.find((x) => x.name === p.name);
        if (existing) existing.qty += qty;
        else prevItems.push({ name: p.name, price: p.price, qty });

        const total = prevItems.reduce((s, it) => s + it.price * it.qty, 0);
        const summary = prevItems.map((it) => `• ${it.qty}× ${it.name} (${it.price * it.qty} ج)`).join('\n');

        await saveSession(phoneKey, senderRaw, senderName, 'cart_action', {
            ...session.data,
            pendingItem: null,
            items: prevItems
        });
        await sendWhatsAppInteractiveButtons(
            senderRaw,
            `🛒 *سلتك من ${session.data.merchantName}:*\n${summary}\n\n💵 إجمالي الأصناف: *${total} ج.م*\nتحب تضيف صنف تاني ولا نكمّل الطلب؟`,
            [
                { id: 'go_add_more', title: '➕ صنف آخر' },
                { id: 'go_checkout', title: '✅ إتمام الطلب' },
                { id: 'go_cancel', title: '❌ إلغاء' }
            ]
        );
        return;
    }

    if (interactiveId === 'go_add_more' && session.data?.merchantId) {
        const merchant = await RiderMerchant.findById(session.data.merchantId).lean();
        if (!merchant) return;
        const resPicker = await sendMerchantMenuPicker(senderRaw, merchant, null, 0);
        await saveSession(phoneKey, senderRaw, senderName, resPicker.mode === 'category' ? 'choose_category' : 'choose_item', {
            ...session.data,
            categories: resPicker.categories || session.data.categories || [],
            currentCategory: null
        });
        return;
    }

    if (interactiveId === 'go_checkout' && session.data?.items?.length > 0) {
        const updated = await saveSession(phoneKey, senderRaw, senderName, 'merchant_location', session.data, true);
        await sendLocationPrompt(senderRaw, 'موقع التوصيل', updated.locationToken, 'dropoff');
        return;
    }

    // 3) استقبال Location Pin في أي خطوة موقع
    if (['merchant_location', 'ride_pickup', 'ride_dropoff', 'free_location'].includes(session.step)) {
        const pin = extractWhatsAppPin(msg);
        if (!pin) {
            const mode = session.step === 'ride_pickup' ? 'pickup' : 'dropoff';
            const label = session.step === 'ride_pickup' ? 'نقطة الانطلاق' : 'نقطة التوصيل';
            await sendLocationPrompt(senderRaw, label, session.locationToken, mode);
            return;
        }
        await advanceAfterLocation(session, pin);
        return;
    }

    // 4) تأكيد طلب المطعم
    if (session.step === 'merchant_confirm' && interactiveId === 'go_confirm_merchant') {
        const d = session.data || {};
        const merchant = await RiderMerchant.findById(d.merchantId);
        if (!merchant) {
            await sendMainMenu(senderRaw, senderName);
            return;
        }
        const order = await DeliveryOrder.create({
            city: 'aswan',
            zone: 'مركز أسوان (من صحاري لحد دراو)',
            requesterType: 'customer',
            serviceType: 'delivery',
            merchantId: merchant._id,
            merchantName: merchant.name,
            items: Array.isArray(d.items) ? d.items : [],
            freeTextOrder: '',
            merchantStatus: 'pending_merchant',
            pickupAddress: `${merchant.name} — ${merchant.address}`,
            pickupCoords: merchant.coords || { lat: 24.0889, lng: 32.8998 },
            pickupMapsUrl: merchant.coords?.lat ? `https://www.google.com/maps?q=${merchant.coords.lat},${merchant.coords.lng}` : '',
            dropoffAddress: d.dropoffAddress,
            dropoffCoords: d.dropoffCoords || { lat: null, lng: null },
            dropoffMapsUrl: d.dropoffMapsUrl || '',
            customerName: senderName || 'عميل واتساب',
            customerPhone: phoneKey,
            notes: 'طلب عبر بوت جو واتساب',
            distanceKm: d.distanceKm || 3,
            minDeliveryFee: d.deliveryFee || 20,
            orderAmount: d.orderAmount || 0,
            deliveryFee: d.deliveryFee || 20,
            platformFee: d.platformFee || 0
        });

        await sendMerchantNewOrderWhatsApp(merchant, order).catch(() => {});
        await WhatsAppBotSession.deleteOne({ phone: phoneKey });
        await sendWhatsAppReply(
            senderRaw,
            `🎉 *تم إرسال طلبك بنجاح!*\nرقم الطلب: *#${order.orderCode}*\nالمطعم: *${merchant.name}*\nالإجمالي: *${order.orderAmount + order.deliveryFee} ج.م*\n\nتابع طلبك لحظة بلحظة من هنا:\n${FRONTEND_URL}/riders/order?track=${order.trackingToken}`
        );
        return;
    }

    // 5) تأكيد المشوار
    if (session.step === 'ride_confirm' && interactiveId === 'go_confirm_ride') {
        const d = session.data || {};
        const order = await DeliveryOrder.create({
            city: 'aswan',
            zone: 'مركز أسوان (من صحاري لحد دراو)',
            requesterType: 'customer',
            serviceType: 'ride',
            merchantStatus: 'none',
            pickupAddress: d.pickupAddress,
            pickupCoords: d.pickupCoords || { lat: null, lng: null },
            pickupMapsUrl: d.pickupMapsUrl || '',
            dropoffAddress: d.dropoffAddress,
            dropoffCoords: d.dropoffCoords || { lat: null, lng: null },
            dropoffMapsUrl: d.dropoffMapsUrl || '',
            customerName: senderName || 'عميل واتساب',
            customerPhone: phoneKey,
            notes: 'مشوار عبر بوت جو واتساب',
            distanceKm: d.distanceKm || 3,
            minDeliveryFee: d.deliveryFee || 20,
            orderAmount: 0,
            deliveryFee: d.deliveryFee || 20,
            platformFee: d.platformFee || 0
        });

        notifyAvailableRiders({
            city: 'aswan',
            title: `🏍️ مشوار جديد #${order.orderCode} (${order.deliveryFee} ج.م)`,
            body: `من ${d.pickupAddress} إلى ${d.dropoffAddress}`,
            data: { orderId: String(order._id), type: 'new_order' }
        }).catch(() => {});

        await WhatsAppBotSession.deleteOne({ phone: phoneKey });
        await sendWhatsAppReply(
            senderRaw,
            `🎉 *تم إرسال طلب المشوار للكباتن!*\nرقم الطلب: *#${order.orderCode}*\nالأجرة: *${order.deliveryFee} ج.م*\n\nتابع طلبك لحظة بلحظة من هنا:\n${FRONTEND_URL}/riders/order?track=${order.trackingToken}`
        );
        return;
    }

    // 6) مسار الطلب الحر (اختيار النوع ثم سطر واحد ثم الموقع)
    if (interactiveId.startsWith('go_ft_')) {
        const map = { go_ft_pharmacy: '💊 صيدلية', go_ft_market: '🛒 سوبرماركت', go_ft_parcel: '📦 توصيل طرد' };
        const freeCategory = map[interactiveId] || 'طلب حر';
        await saveSession(phoneKey, senderRaw, senderName, 'free_details', { freeCategory });
        await sendWhatsAppReply(senderRaw, `تمام (${freeCategory}) ✅\nاكتبلي في سطر واحد إيه المطلوب بالظبط:`);
        return;
    }

    if (session.step === 'free_details') {
        const details = String(bodyText || '').trim();
        if (!details || details.startsWith('[')) {
            await sendWhatsAppReply(senderRaw, 'اكتب المطلوب في سطر واحد من فضلك (أو اكتب *إلغاء*).');
            return;
        }
        const updated = await saveSession(
            phoneKey,
            senderRaw,
            senderName,
            'free_location',
            { ...session.data, freeTextOrder: details },
            true
        );
        await sendLocationPrompt(senderRaw, 'موقع التسليم', updated.locationToken, 'dropoff');
        return;
    }

    if (session.step === 'free_confirm' && interactiveId === 'go_confirm_free') {
        const d = session.data || {};
        const order = await DeliveryOrder.create({
            city: 'aswan',
            zone: 'مركز أسوان (من صحاري لحد دراو)',
            requesterType: 'customer',
            serviceType: 'delivery',
            merchantStatus: 'none',
            pickupAddress: `${d.freeCategory || 'طلب حر'} — أسوان`,
            dropoffAddress: d.dropoffAddress,
            dropoffCoords: d.dropoffCoords || { lat: null, lng: null },
            dropoffMapsUrl: d.dropoffMapsUrl || '',
            freeTextOrder: d.freeTextOrder,
            customerName: senderName || 'عميل واتساب',
            customerPhone: phoneKey,
            notes: `${d.freeCategory || 'طلب حر'} عبر بوت جو واتساب: ${d.freeTextOrder}`,
            distanceKm: d.distanceKm || 3,
            minDeliveryFee: d.deliveryFee || 20,
            orderAmount: 0,
            deliveryFee: d.deliveryFee || 20,
            platformFee: d.platformFee || 0
        });

        notifyAvailableRiders({
            city: 'aswan',
            title: `🛍️ طلب حر جديد #${order.orderCode} (${order.deliveryFee} ج.م)`,
            body: `${d.freeTextOrder.slice(0, 60)} — ${d.dropoffAddress}`,
            data: { orderId: String(order._id), type: 'new_order' }
        }).catch(() => {});

        await WhatsAppBotSession.deleteOne({ phone: phoneKey });
        await sendWhatsAppReply(
            senderRaw,
            `🎉 *تم إرسال طلبك الحر للكباتن!*\nرقم الطلب: *#${order.orderCode}*\nرسوم التوصيل: *${order.deliveryFee} ج.م*\n\nتابع طلبك لحظة بلحظة من هنا:\n${FRONTEND_URL}/riders/order?track=${order.trackingToken}`
        );
        return;
    }

    // أي نص عشوائي في خطوات الاختيارات يرجّع للقائمة الرئيسية بأدب
    await saveSession(phoneKey, senderRaw, senderName, 'main_menu', {});
    await sendMainMenu(senderRaw, senderName);
}
