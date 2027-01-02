// src/modules/webhook/whatsappGoBotService.js
import WhatsAppBotSession from '../riders/models/WhatsAppBotSession.js';
import RiderMerchant from '../riders/models/RiderMerchant.js';
import DeliveryOrder from '../riders/models/DeliveryOrder.js';
import RidersConfig from '../riders/models/RidersConfig.js';
import { notifyAvailableRiders } from '../riders/fcmService.js';
import {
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

const estimateFee = async (pickupCoords, dropoffCoords, serviceType = 'delivery') => {
    const cfg = await RidersConfig.findOne({ city: 'aswan' }).lean().catch(() => null);
    const distanceKm = haversineKm(pickupCoords, dropoffCoords);
    const base = Number(serviceType === 'ride' ? (cfg?.rideBaseFare ?? 15) : (cfg?.baseDeliveryFee ?? 20));
    const perKm = Number(serviceType === 'ride' ? (cfg?.ridePerKm ?? 4) : (cfg?.perKmFee ?? 5));
    const minFee = Number(cfg?.minDeliveryFee ?? 20);
    const raw = Math.round(base + Math.max(0, distanceKm - 2) * perKm);
    return {
        distanceKm,
        deliveryFee: Math.max(minFee, raw),
        platformFee: Math.max(0, Number(cfg?.defaultPlatformFee || 0))
    };
};

const extractLocationOrText = (msg, bodyText) => {
    if (msg?.type === 'location' && msg.location) {
        const lat = Number(msg.location.latitude);
        const lng = Number(msg.location.longitude);
        const label = [msg.location.name, msg.location.address].filter(Boolean).join(' — ') || 'موقع واتساب (GPS)';
        return {
            address: label,
            coords: { lat, lng },
            mapsUrl: `https://www.google.com/maps?q=${lat},${lng}`
        };
    }
    const clean = String(bodyText || '').trim();
    if (!clean || clean.startsWith('[')) return null;
    return {
        address: clean,
        coords: { lat: null, lng: null },
        mapsUrl: ''
    };
};

const extractInteractiveId = (msg) => {
    if (msg?.type === 'interactive') {
        return msg.interactive?.button_reply?.id || msg.interactive?.list_reply?.id || '';
    }
    return '';
};

const saveSession = async (phone, senderRaw, customerName, step, data = {}) => {
    return WhatsAppBotSession.findOneAndUpdate(
        { phone },
        {
            $set: {
                senderRaw,
                customerName: customerName || 'عميل واتساب',
                step,
                data,
                expiresAt: new Date(Date.now() + SESSION_TTL_MS)
            }
        },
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

export async function handleGoWhatsAppBot({ msg, senderRaw, senderPhone, senderName, bodyText }) {
    const phoneKey = senderPhone || String(senderRaw || '').replace(/\D/g, '');
    if (!phoneKey) return;

    const interactiveId = extractInteractiveId(msg);
    const normalizedText = String(bodyText || '').trim().toLowerCase();

    let session = await WhatsAppBotSession.findOne({ phone: phoneKey });

    // أمر إعادة للبداية أو إلغاء في أي وقت
    if (!session || RESET_WORDS.has(normalizedText) || interactiveId === 'go_cancel' || interactiveId === 'go_menu') {
        await saveSession(phoneKey, senderRaw, senderName, 'main_menu', {});
        await sendMainMenu(senderRaw, senderName);
        return;
    }

    // 1) اختيار المسار من القائمة الرئيسية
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
                'المطاعم الشريكة مقفولة حالياً — بس تقدر تطلب من أي مطعم أو صيدلية في أسوان عن طريق *الطلب الحر* 👇',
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
            `دي المطاعم المفتوحة دلوقتي على *صَرْح جو* في أسوان 🍽️\nاختار المطعم اللي تحب تطلب منه:`,
            'عرض المطاعم',
            [{ title: 'مطاعم أسوان المفتوحة', rows }]
        );
        return;
    }

    if (interactiveId === 'go_ride') {
        await saveSession(phoneKey, senderRaw, senderName, 'ride_pickup', {});
        await sendWhatsAppReply(
            senderRaw,
            'تمام 🏍️ *طلب مشوار في أسوان*\n\nابعتلي دلوقتي *لوكيشن الانطلاق* (من علامة الدبوس 📎 ← الموقع) أو اكتب عنوان مكانك بالتفصيل:'
        );
        return;
    }

    if (interactiveId === 'go_free') {
        await saveSession(phoneKey, senderRaw, senderName, 'free_details', {});
        await sendWhatsAppReply(
            senderRaw,
            'تمام 🛍️ *طلب حر (صيدلية / سوبرماركت / توصيل طرد)*\n\nاكتبلي في رسالة واحدة *إيه المطلوب ومنين*؟\n(مثال: علبة بنادول إكسترا من أقرب صيدلية، أو شنطة ورق من أطلس للعقاد)'
        );
        return;
    }

    // 2) اختيار المطعم وعرض المنيو
    if (interactiveId.startsWith('go_m_')) {
        const merchantId = interactiveId.replace('go_m_', '').trim();
        const merchant = await RiderMerchant.findById(merchantId).lean();
        if (!merchant || !merchant.isActive) {
            await sendWhatsAppReply(senderRaw, 'عذراً، هذا المطعم غير متاح حالياً. اكتب *جو* لاختيار مطعم آخر.');
            return;
        }

        const avail = (merchant.menu || []).filter((it) => it.isAvailable !== false);
        let menuText = `🍽️ *${merchant.name}*\n📍 ${merchant.address}\n\n`;
        if (avail.length > 0 && avail.length <= 25) {
            avail.forEach((it, idx) => {
                menuText += `${idx + 1}. *${it.name}* — ${it.price} ج.م`;
                if (it.description) menuText += `\n   _${it.description}_`;
                menuText += '\n';
            });
        } else if (avail.length > 25) {
            const cats = Array.from(new Set(avail.map((it) => it.category || 'عام'))).slice(0, 12);
            menuText += `الأقسام المتاحة (${avail.length} صنف): ${cats.join(' • ')}\n`;
            menuText += `📸 تصفح المنيو كامل بالصور من هنا:\n${FRONTEND_URL}/riders/order\n`;
        }
        menuText += `\n✍️ *اكتب طلبك في رسالة واحدة دلوقتي* (مثال: 2 بيتزا مارجريتا + 1 فرايز):`;

        await saveSession(phoneKey, senderRaw, senderName, 'merchant_order', {
            merchantId: String(merchant._id),
            merchantName: merchant.name,
            merchantAddress: merchant.address,
            merchantCoords: merchant.coords || { lat: 24.0889, lng: 32.8998 }
        });
        await sendWhatsAppReply(senderRaw, menuText);
        return;
    }

    // 3) خطوات مسار المطعم
    if (session.step === 'merchant_order') {
        const orderText = String(bodyText || '').trim();
        if (!orderText || orderText.startsWith('[')) {
            await sendWhatsAppReply(senderRaw, 'من فضلك اكتب طلبك نصياً في رسالة واحدة (أو اكتب *إلغاء* للرجوع للقائمة).');
            return;
        }
        await saveSession(phoneKey, senderRaw, senderName, 'merchant_location', {
            ...session.data,
            freeTextOrder: orderText
        });
        await sendWhatsAppReply(
            senderRaw,
            'تمام سجّلت طلبك ✅\n\nدلوقتي ابعتلي *لوكيشن التوصيل* (من علامة الدبوس 📎 ← الموقع) أو اكتب عنوانك بالتفصيل في أسوان:'
        );
        return;
    }

    if (session.step === 'merchant_location') {
        const loc = extractLocationOrText(msg, bodyText);
        if (!loc) {
            await sendWhatsAppReply(senderRaw, 'ابعت اللوكيشن من الواتساب أو اكتب العنوان نصياً من فضلك.');
            return;
        }
        const est = await estimateFee(session.data.merchantCoords, loc.coords, 'delivery');
        const nextData = {
            ...session.data,
            dropoffAddress: loc.address,
            dropoffCoords: loc.coords,
            dropoffMapsUrl: loc.mapsUrl,
            deliveryFee: est.deliveryFee,
            distanceKm: est.distanceKm,
            platformFee: est.platformFee
        };
        await saveSession(phoneKey, senderRaw, senderName, 'merchant_confirm', nextData);
        await sendWhatsAppInteractiveButtons(
            senderRaw,
            `📋 *ملخص طلبك من ${nextData.merchantName}:*\n\n📝 الطلب: ${nextData.freeTextOrder}\n📍 التوصيل إلى: ${nextData.dropoffAddress}\n🛵 رسوم التوصيل التقديرية: *${nextData.deliveryFee} ج.م*\n💵 الدفع: كاش عند الاستلام\n\nتأكيد وإرسال للمطعم الآن؟`,
            [
                { id: 'go_confirm_merchant', title: '✅ تأكيد الطلب' },
                { id: 'go_cancel', title: '❌ إلغاء' }
            ]
        );
        return;
    }

    if (session.step === 'merchant_confirm' && interactiveId === 'go_confirm_merchant') {
        const d = session.data || {};
        const merchant = await RiderMerchant.findById(d.merchantId);
        if (!merchant) {
            await sendWhatsAppReply(senderRaw, 'عذراً، تعذر العثور على المطعم. اكتب *جو* للمحاولة مرة أخرى.');
            return;
        }
        const order = await DeliveryOrder.create({
            city: 'aswan',
            zone: 'مركز أسوان (من صحاري لحد دراو)',
            requesterType: 'customer',
            serviceType: 'delivery',
            merchantId: merchant._id,
            merchantName: merchant.name,
            items: [],
            freeTextOrder: d.freeTextOrder,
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
            orderAmount: 0,
            deliveryFee: d.deliveryFee || 20,
            platformFee: d.platformFee || 0
        });

        await sendMerchantNewOrderWhatsApp(merchant, order).catch(() => {});
        await WhatsAppBotSession.deleteOne({ phone: phoneKey });
        await sendWhatsAppReply(
            senderRaw,
            `🎉 *تم إرسال طلبك بنجاح!*\nرقم الطلب: *#${order.orderCode}*\nالمطعم: *${merchant.name}*\n\nبمجرد موافقة المطعم الكابتن هيتحركلك فوراً 🛵\nتابع طلبك لحظة بلحظة من هنا:\n${FRONTEND_URL}/riders/order?track=${order.trackingToken}`
        );
        return;
    }

    // 4) خطوات مسار المشوار (ride)
    if (session.step === 'ride_pickup') {
        const loc = extractLocationOrText(msg, bodyText);
        if (!loc) {
            await sendWhatsAppReply(senderRaw, 'ابعت لوكيشن الانطلاق أو اكتب العنوان نصياً من فضلك.');
            return;
        }
        await saveSession(phoneKey, senderRaw, senderName, 'ride_dropoff', {
            pickupAddress: loc.address,
            pickupCoords: loc.coords,
            pickupMapsUrl: loc.mapsUrl
        });
        await sendWhatsAppReply(
            senderRaw,
            'تمام ✅\nدلوقتي ابعتلي *لوكيشن الوصول* (من الدبوس 📎 ← الموقع) أو اكتب المكان اللي رايحله:'
        );
        return;
    }

    if (session.step === 'ride_dropoff') {
        const loc = extractLocationOrText(msg, bodyText);
        if (!loc) {
            await sendWhatsAppReply(senderRaw, 'ابعت لوكيشن الوصول أو اكتب العنوان نصياً من فضلك.');
            return;
        }
        const est = await estimateFee(session.data.pickupCoords, loc.coords, 'ride');
        const nextData = {
            ...session.data,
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
            `🎉 *تم إرسال طلب المشوار للكباتن!*\nرقم الطلب: *#${order.orderCode}*\nالأجرة: *${order.deliveryFee} ج.م*\n\nأول ما كابتن يقبل هيظهرلك فوراً هنا:\n${FRONTEND_URL}/riders/order?track=${order.trackingToken}`
        );
        return;
    }

    // 5) خطوات مسار الطلب الحر (delivery)
    if (session.step === 'free_details') {
        const details = String(bodyText || '').trim();
        if (!details || details.startsWith('[')) {
            await sendWhatsAppReply(senderRaw, 'اكتب تفاصيل الطلب الحر في رسالة واحدة (أو اكتب *إلغاء* للرجوع).');
            return;
        }
        await saveSession(phoneKey, senderRaw, senderName, 'free_location', {
            freeTextOrder: details
        });
        await sendWhatsAppReply(
            senderRaw,
            'تمام سجّلت طلبك ✅\n\nدلوقتي ابعتلي *لوكيشن التسليم* (من الدبوس 📎 ← الموقع) أو اكتب عنوانك في أسوان:'
        );
        return;
    }

    if (session.step === 'free_location') {
        const loc = extractLocationOrText(msg, bodyText);
        if (!loc) {
            await sendWhatsAppReply(senderRaw, 'ابعت لوكيشن التسليم أو اكتب العنوان نصياً من فضلك.');
            return;
        }
        const est = await estimateFee({ lat: 24.0889, lng: 32.8998 }, loc.coords, 'delivery');
        const nextData = {
            ...session.data,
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
            `🛍️ *ملخص الطلب الحر:*\n\n📝 المطلوب: ${nextData.freeTextOrder}\n📍 التسليم إلى: ${nextData.dropoffAddress}\n🛵 رسوم التوصيل: *${nextData.deliveryFee} ج.م*\n💵 الدفع: كاش عند الاستلام مع الفاتورة\n\nتأكيد وإرسال للكباتن الآن؟`,
            [
                { id: 'go_confirm_free', title: '✅ تأكيد الطلب' },
                { id: 'go_cancel', title: '❌ إلغاء' }
            ]
        );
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
            pickupAddress: 'طلب حر — أسوان',
            dropoffAddress: d.dropoffAddress,
            dropoffCoords: d.dropoffCoords || { lat: null, lng: null },
            dropoffMapsUrl: d.dropoffMapsUrl || '',
            freeTextOrder: d.freeTextOrder,
            customerName: senderName || 'عميل واتساب',
            customerPhone: phoneKey,
            notes: `طلب حر عبر بوت جو واتساب: ${d.freeTextOrder}`,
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

    // أي رد غير مفهوم يعرض القائمة الرئيسية
    await saveSession(phoneKey, senderRaw, senderName, 'main_menu', {});
    await sendMainMenu(senderRaw, senderName);
}
