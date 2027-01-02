// src/modules/riders/ridersController.js
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import Rider from './models/Rider.js';
import RiderCustomer from './models/RiderCustomer.js';
import DeliveryOrder from './models/DeliveryOrder.js';
import RidersConfig from './models/RidersConfig.js';
import RiderDispute from './models/RiderDispute.js';
import RiderExpense from './models/RiderExpense.js';
import RiderOtpSession from './models/RiderOtpSession.js';
import RiderMerchant from './models/RiderMerchant.js';
import RiderPlace from './models/RiderPlace.js';
import PlaceSearchLog from './models/PlaceSearchLog.js';
import AnalyticsEvent from './models/AnalyticsEvent.js';
import WhatsAppMessageLog from './models/WhatsAppMessageLog.js';
import MerchantSurvey from './models/MerchantSurvey.js';
import {
    sendMerchantNewOrderWhatsApp,
    sendMerchantCaptainClaimedWhatsApp,
    sendWhatsAppReply,
    toWhatsAppEgyptNumber,
    sendDailyMerchantShiftReminders
} from '../webhook/whatsappWebhookController.js';
import { notifyCustomerOrderWhatsApp } from '../webhook/whatsappGoBotService.js';
import { isFcmConfigured, notifyAvailableRiders, sendPushToRiderToken, sendPushToMerchantToken, broadcastPushToCustomers } from './fcmService.js';
import { getVapidPublicKey, broadcastWebPushToCustomers } from './webPushService.js';

const toCairoDayKey = (date = new Date()) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(date));

const normalizePhone = (raw) => String(raw || '').replace(/[\s\-()]/g, '').trim();
const isValidEgyptianMobile = (phone) => /^01[0125]\d{8}$/.test(phone);

// حالة وسجل رحلات المحاكاة (معزولة تماماً في الذاكرة — لا تدخل قاعدة البيانات أو أي تقارير)
let activeSimulatedOrder = null;
const simulatedOrderLogs = [];

const haversineKm = (lat1, lng1, lat2, lng2) => {
    const toRad = (v) => (v * Math.PI) / 180;
    const R = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

const calculateRouteDistanceKm = async (pickupCoords, dropoffCoords) => {
    const hasCoords =
        pickupCoords &&
        dropoffCoords &&
        Number.isFinite(Number(pickupCoords.lat)) &&
        Number.isFinite(Number(pickupCoords.lng)) &&
        Number.isFinite(Number(dropoffCoords.lat)) &&
        Number.isFinite(Number(dropoffCoords.lng));

    if (!hasCoords) return { distanceKm: 0, source: 'none' };

    const pLat = Number(pickupCoords.lat);
    const pLng = Number(pickupCoords.lng);
    const dLat = Number(dropoffCoords.lat);
    const dLng = Number(dropoffCoords.lng);

    // 1) Try OSRM free routing API with short timeout
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 1500);
        const url = `https://router.project-osrm.org/route/v1/driving/${pLng},${pLat};${dLng},${dLat}?overview=false`;
        const res = await fetch(url, { signal: controller.signal });
        clearTimeout(timer);
        if (res.ok) {
            const data = await res.json();
            const meters = data?.routes?.[0]?.distance;
            if (Number.isFinite(meters) && meters >= 0) {
                return { distanceKm: Math.round((meters / 1000) * 10) / 10, source: 'osrm' };
            }
        }
    } catch {
        // Fallback to Haversine below
    }

    // 2) Fallback: Haversine × 1.25 (road factor)
    const straight = haversineKm(pLat, pLng, dLat, dLng);
    return { distanceKm: Math.round(straight * 1.25 * 10) / 10, source: 'fallback' };
};

const roundUpToStep = (val, step = 5) => {
    const s = Math.max(1, Number(step) || 5);
    return Math.ceil(val / s) * s;
};

const computeFareEstimate = async (cfg, pickupCoords, dropoffCoords) => {
    const { distanceKm, source } = await calculateRouteDistanceKm(pickupCoords, dropoffCoords);
    const pricePerKm = Number(cfg.pricePerKm ?? 10);
    const baseMin = Number(cfg.minDeliveryFee ?? 30);
    const roundStep = Number(cfg.roundStep ?? 5);

    let surchargeAmount = 0;
    let surchargeZoneName = '';

    const surcharges = Array.isArray(cfg.zoneSurcharges) ? cfg.zoneSurcharges : [];
    const pointsToCheck = [pickupCoords, dropoffCoords].filter(
        (pt) => pt && Number.isFinite(Number(pt.lat)) && Number.isFinite(Number(pt.lng))
    );

    for (const z of surcharges) {
        for (const pt of pointsToCheck) {
            const dist = haversineKm(Number(pt.lat), Number(pt.lng), Number(z.lat), Number(z.lng));
            if (dist <= Number(z.radiusKm || 3.5) && Number(z.surcharge || 0) > surchargeAmount) {
                surchargeAmount = Number(z.surcharge || 0);
                surchargeZoneName = z.name || '';
            }
        }
    }

    const distanceFare = distanceKm > 0 ? distanceKm * pricePerKm : baseMin;
    const rawMin = Math.max(baseMin, distanceFare) + surchargeAmount;
    const minDeliveryFee = roundUpToStep(rawMin, roundStep);

    return {
        distanceKm,
        distanceSource: source,
        pricePerKm,
        baseMinDeliveryFee: baseMin,
        surchargeAmount,
        surchargeZoneName,
        minDeliveryFee
    };
};

const getOrCreateCityConfig = async (city = 'aswan') => {
    const normalizedCity = String(city || 'aswan').toLowerCase().trim();
    let cfg = await RidersConfig.findOne({ city: normalizedCity });
    if (!cfg) {
        cfg = await RidersConfig.create({ city: normalizedCity });
    } else if (
        normalizedCity === 'aswan' &&
        Array.isArray(cfg.zoneSurcharges) &&
        cfg.zoneSurcharges.some((z) => z.name === 'صحاري' && Number(z.surcharge) === 30)
    ) {
        cfg.zoneSurcharges = cfg.zoneSurcharges.filter((z) => !(z.name === 'صحاري' && Number(z.surcharge) === 30));
        await cfg.save();
    }
    return cfg;
};

const signRiderToken = (rider) => {
    return jwt.sign(
        {
            type: 'RIDER',
            riderId: String(rider._id),
            city: rider.city
        },
        process.env.JWT_SECRET,
        { expiresIn: '30d' }
    );
};

const signRiderCustomerToken = (customer) => {
    return jwt.sign(
        {
            type: 'RIDER_CUSTOMER',
            customerId: String(customer._id),
            city: customer.city
        },
        process.env.JWT_SECRET,
        { expiresIn: '60d' }
    );
};

// ==========================================
// 0-أ. حساب العميل والمحل (RiderCustomer + WhatsApp OTP)
// ==========================================
const getWhatsAppActivationLink = (code) => {
    const waNumber = String(process.env.WHATSAPP_BOT_NUMBER || process.env.WHATSAPP_ACTIVATION_NUMBER || '201152306375').replace(/\D/g, '');
    return {
        whatsappNumber: waNumber,
        whatsappUrl: `https://wa.me/${waNumber}?text=${encodeURIComponent(`تفعيل حسابي في SARH Go: ${code}`)}`
    };
};

export const requestCustomerRegisterOtp = async (req, res) => {
    try {
        const { name, phone, pin, accountType = 'customer', city = 'aswan' } = req.body || {};
        const cleanPhone = normalizePhone(phone);
        const cleanPin = String(pin || '').trim();

        if (!name || !isValidEgyptianMobile(cleanPhone)) {
            return res.status(400).json({ error: 'الاسم ورقم موبايل مصري صحيح (11 رقم) مطلوبان' });
        }
        if (!/^\d{4,6}$/.test(cleanPin)) {
            return res.status(400).json({ error: 'الرقم السري (PIN) يجب أن يتكون من 4 إلى 6 أرقام' });
        }

        const cfg = await getOrCreateCityConfig(city);
        if (Array.isArray(cfg.blockedPhones) && cfg.blockedPhones.includes(cleanPhone)) {
            return res.status(403).json({ error: 'عذراً، هذا الرقم محظور من التسجيل.' });
        }

        const existing = await RiderCustomer.findOne({ phone: cleanPhone });
        if (existing) {
            return res.status(409).json({ error: 'رقم الموبايل مسجّل بالفعل — استخدم تسجيل الدخول' });
        }

        const pinHash = await bcrypt.hash(cleanPin, 10);
        const verificationCode = `GO-${Math.floor(10000 + Math.random() * 90000)}`;
        const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

        const session = await RiderOtpSession.create({
            purpose: 'register',
            phone: cleanPhone,
            verificationCode,
            payload: {
                name: String(name).trim(),
                pinHash,
                accountType: accountType === 'merchant' ? 'merchant' : 'customer',
                city: String(city || 'aswan').toLowerCase().trim()
            },
            expiresAt
        });

        const { whatsappNumber, whatsappUrl } = getWhatsAppActivationLink(verificationCode);
        return res.status(201).json({
            sessionId: session._id,
            verificationCode,
            whatsappNumber,
            whatsappUrl,
            expiresAt
        });
    } catch (error) {
        console.error('requestCustomerRegisterOtp Error:', error);
        return res.status(500).json({ error: 'تعذر تجهيز كود التفعيل حالياً' });
    }
};

export const requestCustomerResetPinOtp = async (req, res) => {
    try {
        const { phone } = req.body || {};
        const cleanPhone = normalizePhone(phone);
        if (!isValidEgyptianMobile(cleanPhone)) {
            return res.status(400).json({ error: 'يرجى إدخال رقم موبايل مصري صحيح' });
        }

        const customer = await RiderCustomer.findOne({ phone: cleanPhone });
        if (!customer) {
            return res.status(404).json({ error: 'لا يوجد حساب مسجّل بهذا الرقم' });
        }
        if (customer.status === 'blocked') {
            return res.status(403).json({ error: 'هذا الحساب محظور. تواصل مع الإدارة.' });
        }

        const verificationCode = `GO-${Math.floor(10000 + Math.random() * 90000)}`;
        const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

        const session = await RiderOtpSession.create({
            purpose: 'reset_pin',
            phone: cleanPhone,
            verificationCode,
            customerId: customer._id,
            expiresAt
        });

        const { whatsappNumber, whatsappUrl } = getWhatsAppActivationLink(verificationCode);
        return res.status(201).json({
            sessionId: session._id,
            verificationCode,
            whatsappNumber,
            whatsappUrl,
            expiresAt
        });
    } catch (error) {
        console.error('requestCustomerResetPinOtp Error:', error);
        return res.status(500).json({ error: 'تعذر تجهيز كود استعادة الـ PIN' });
    }
};

export const getCustomerOtpStatus = async (req, res) => {
    try {
        const { sessionId } = req.params;
        const session = await RiderOtpSession.findById(sessionId);
        if (!session || session.expiresAt < new Date()) {
            return res.status(404).json({ status: 'expired', error: 'انتهت صلاحية كود التفعيل، اطلب كوداً جديداً' });
        }

        if (session.status === 'pending') {
            return res.status(200).json({ status: 'pending' });
        }

        if (session.purpose === 'reset_pin') {
            return res.status(200).json({
                status: 'verified',
                resetToken: session.resetToken
            });
        }

        // purpose === 'register' & verified
        const customer = await RiderCustomer.findById(session.customerId).select('-pinHash');
        if (!customer) {
            return res.status(404).json({ status: 'expired', error: 'تعذر العثور على الحساب' });
        }

        if (session.status !== 'completed') {
            session.status = 'completed';
            await session.save();
        }

        return res.status(200).json({
            status: 'verified',
            token: signRiderCustomerToken(customer),
            customer
        });
    } catch (error) {
        console.error('getCustomerOtpStatus Error:', error);
        return res.status(500).json({ error: 'تعذر فحص حالة التفعيل' });
    }
};

export const confirmCustomerResetPin = async (req, res) => {
    try {
        const { sessionId, resetToken, newPin } = req.body || {};
        const cleanPin = String(newPin || '').trim();
        if (!/^\d{4,6}$/.test(cleanPin)) {
            return res.status(400).json({ error: 'الرقم السري الجديد (PIN) يجب أن يتكون من 4 إلى 6 أرقام' });
        }

        const session = await RiderOtpSession.findOne({
            _id: sessionId,
            purpose: 'reset_pin',
            status: 'verified',
            resetToken
        });
        if (!session || session.expiresAt < new Date()) {
            return res.status(400).json({ error: 'انتهت صلاحية جلسة استعادة الـ PIN' });
        }

        const pinHash = await bcrypt.hash(cleanPin, 10);
        const customer = await RiderCustomer.findByIdAndUpdate(
            session.customerId,
            { $set: { pinHash, lastLoginAt: new Date() } },
            { new: true }
        ).select('-pinHash');

        session.status = 'completed';
        await session.save();

        return res.status(200).json({
            message: 'تم تغيير الرقم السري (PIN) بنجاح!',
            token: signRiderCustomerToken(customer),
            customer
        });
    } catch (error) {
        console.error('confirmCustomerResetPin Error:', error);
        return res.status(500).json({ error: 'تعذر تحديث الرقم السري' });
    }
};

export const registerRiderCustomer = async (req, res) => {
    try {
        const { name, phone, pin, accountType = 'customer', city = 'aswan' } = req.body || {};
        const cleanPhone = normalizePhone(phone);
        const cleanPin = String(pin || '').trim();

        if (!name || !isValidEgyptianMobile(cleanPhone)) {
            return res.status(400).json({ error: 'الاسم ورقم موبايل مصري صحيح (11 رقم) مطلوبان' });
        }
        if (!/^\d{4,6}$/.test(cleanPin)) {
            return res.status(400).json({ error: 'الرقم السري (PIN) يجب أن يتكون من 4 إلى 6 أرقام' });
        }

        const cfg = await getOrCreateCityConfig(city);
        if (Array.isArray(cfg.blockedPhones) && cfg.blockedPhones.includes(cleanPhone)) {
            return res.status(403).json({ error: 'عذراً، هذا الرقم محظور من التسجيل.' });
        }

        const existing = await RiderCustomer.findOne({ phone: cleanPhone });
        if (existing) {
            return res.status(409).json({ error: 'رقم الموبايل مسجّل بالفعل — استخدم تسجيل الدخول' });
        }

        const pinHash = await bcrypt.hash(cleanPin, 10);
        const customer = await RiderCustomer.create({
            name: String(name).trim(),
            phone: cleanPhone,
            pinHash,
            accountType: accountType === 'merchant' ? 'merchant' : 'customer',
            city: String(city || 'aswan').toLowerCase().trim(),
            lastLoginAt: new Date()
        });

        const token = signRiderCustomerToken(customer);
        return res.status(201).json({
            token,
            customer: {
                _id: customer._id,
                name: customer.name,
                phone: customer.phone,
                accountType: customer.accountType,
                savedAddresses: customer.savedAddresses,
                status: customer.status
            }
        });
    } catch (error) {
        console.error('registerRiderCustomer Error:', error);
        return res.status(500).json({ error: 'تعذر إنشاء الحساب حالياً' });
    }
};

export const loginRiderCustomer = async (req, res) => {
    try {
        const { phone, pin } = req.body || {};
        const cleanPhone = normalizePhone(phone);
        const cleanPin = String(pin || '').trim();

        if (!cleanPhone || !cleanPin) {
            return res.status(400).json({ error: 'يرجى إدخال رقم الموبايل والرقم السري (PIN)' });
        }

        const customer = await RiderCustomer.findOne({ phone: cleanPhone });
        if (!customer) {
            return res.status(401).json({ error: 'رقم الموبايل أو الرقم السري غير صحيح' });
        }

        const valid = await bcrypt.compare(cleanPin, customer.pinHash);
        if (!valid) {
            return res.status(401).json({ error: 'رقم الموبايل أو الرقم السري غير صحيح' });
        }

        if (customer.status === 'blocked') {
            return res.status(403).json({ error: 'تم حظر هذا الحساب. يرجى التواصل مع الإدارة.' });
        }

        customer.lastLoginAt = new Date();
        await customer.save();

        const token = signRiderCustomerToken(customer);
        return res.status(200).json({
            token,
            customer: {
                _id: customer._id,
                name: customer.name,
                phone: customer.phone,
                accountType: customer.accountType,
                savedAddresses: customer.savedAddresses,
                status: customer.status
            }
        });
    } catch (error) {
        console.error('loginRiderCustomer Error:', error);
        return res.status(500).json({ error: 'تعذر تسجيل الدخول حالياً' });
    }
};

export const getRiderCustomerProfile = async (req, res) => {
    return res.status(200).json({ customer: req.riderCustomer });
};

export const addCustomerAddress = async (req, res) => {
    try {
        const { label, address, coords } = req.body || {};
        if (!label || !address) {
            return res.status(400).json({ error: 'اسم العنوان والتفاصيل مطلوبان' });
        }

        const customer = await RiderCustomer.findByIdAndUpdate(
            req.riderCustomer._id,
            {
                $push: {
                    savedAddresses: {
                        label: String(label).trim(),
                        address: String(address).trim(),
                        coords: coords?.lat ? { lat: Number(coords.lat), lng: Number(coords.lng) } : { lat: null, lng: null }
                    }
                }
            },
            { new: true }
        ).select('-pinHash');

        return res.status(200).json({ savedAddresses: customer.savedAddresses });
    } catch (error) {
        console.error('addCustomerAddress Error:', error);
        return res.status(500).json({ error: 'تعذر حفظ العنوان' });
    }
};

export const deleteCustomerAddress = async (req, res) => {
    try {
        const idx = Number(req.params.idx);
        const customer = await RiderCustomer.findById(req.riderCustomer._id);
        if (!customer || !Number.isInteger(idx) || idx < 0 || idx >= customer.savedAddresses.length) {
            return res.status(400).json({ error: 'العنوان غير موجود' });
        }
        customer.savedAddresses.splice(idx, 1);
        await customer.save();
        return res.status(200).json({ savedAddresses: customer.savedAddresses });
    } catch (error) {
        console.error('deleteCustomerAddress Error:', error);
        return res.status(500).json({ error: 'تعذر حذف العنوان' });
    }
};

export const getCustomerOrders = async (req, res) => {
    try {
        await expireStaleMerchantOrders();
        const orders = await DeliveryOrder.find({
            $or: [{ customerId: req.riderCustomer._id }, { customerPhone: req.riderCustomer.phone }]
        })
            .populate('riderId', 'name phone vehicleType ratingAvg ratingCount completedOrdersCount')
            .populate('merchantId', 'name instapayHandle walletPhone')
            .sort({ createdAt: -1 })
            .limit(40)
            .lean();

        return res.status(200).json({ orders });
    } catch (error) {
        console.error('getCustomerOrders Error:', error);
        return res.status(500).json({ error: 'تعذر تحميل طلباتك' });
    }
};

export const cancelCustomerOrder = async (req, res) => {
    try {
        const { orderId } = req.params;
        const cancelled = await DeliveryOrder.findOneAndUpdate(
            {
                _id: orderId,
                $or: [{ customerId: req.riderCustomer._id }, { customerPhone: req.riderCustomer.phone }],
                status: 'pending',
                riderId: null,
                merchantStatus: { $nin: ['preparing', 'ready'] }
            },
            {
                $set: {
                    status: 'cancelled',
                    cancelledAt: new Date(),
                    cancelReason: 'تم الإلغاء من العميل قبل بدء التجهيز أو قبول الطيّار'
                }
            },
            { new: true }
        );

        if (!cancelled) {
            return res.status(409).json({ error: 'لا يمكن إلغاء الطلب بعد بدء المطعم في التجهيز أو قبول الطيّار له' });
        }

        return res.status(200).json({ order: cancelled });
    } catch (error) {
        console.error('cancelCustomerOrder Error:', error);
        return res.status(500).json({ error: 'تعذر إلغاء الطلب' });
    }
};

// ==========================================
// 0. مسارات العميل والمحل العامة (/public/*)
// ==========================================
export const publicEstimateFare = async (req, res) => {
    try {
        const { city = 'aswan', pickupCoords, dropoffCoords } = req.body || {};
        const cfg = await getOrCreateCityConfig(city);
        const estimate = await computeFareEstimate(cfg, pickupCoords, dropoffCoords);
        return res.status(200).json({ estimate });
    } catch (error) {
        console.error('publicEstimateFare Error:', error);
        return res.status(500).json({ error: 'تعذر حساب تسعيرة المشوار' });
    }
};

export const publicCreateOrder = async (req, res) => {
    try {
        const {
            city = 'aswan',
            requesterType = 'customer',
            serviceType = 'delivery',
            merchantName = '',
            pickupAddress,
            pickupCoords,
            dropoffAddress,
            dropoffCoords,
            customerName = '',
            customerPhone,
            notes = '',
            orderAmount = 0,
            deliveryFee,
            paymentMethod = 'cash_on_delivery'
        } = req.body || {};

        if (req.riderCustomer && req.riderCustomer.status === 'blocked') {
            return res.status(403).json({ error: 'تم حظر حسابك من إنشاء طلبات جديدة. تواصل مع الإدارة.' });
        }

        const cleanPhone = normalizePhone(req.riderCustomer?.phone || customerPhone);
        if (!isValidEgyptianMobile(cleanPhone)) {
            return res.status(400).json({ error: 'يرجى إدخال رقم موبايل مصري صحيح (11 رقم يبدأ بـ 010/011/012/015)' });
        }
        if (!pickupAddress || !dropoffAddress) {
            return res.status(400).json({ error: 'عنوان الاستلام وعنوان التوصيل مطلوبان' });
        }

        const cfg = await getOrCreateCityConfig(city);

        // 1) فحص قائمة حظر الأرقام الوهمية
        if (Array.isArray(cfg.blockedPhones) && cfg.blockedPhones.includes(cleanPhone)) {
            return res.status(403).json({ error: 'عذراً، هذا الرقم محظور من إنشاء طلبات جديدة. تواصل مع الإدارة.' });
        }

        // 2) تعدد الأوردرات المتزامنة: حتى 5 أوردرات نشطة للعميل العادي ومفتوح للمحلات والمطاعم
        const effectiveRequester = req.riderCustomer?.accountType || requesterType;
        const normalizedRequester = effectiveRequester === 'merchant' ? 'merchant' : 'customer';
        if (normalizedRequester === 'customer') {
            const activeCount = await DeliveryOrder.countDocuments({
                customerPhone: cleanPhone,
                status: { $in: ['pending', 'accepted', 'picked_up'] }
            });
            if (activeCount >= 5) {
                return res.status(429).json({
                    error: 'لديك 5 طلبات نشطة حالياً (الحد الأقصى المتزامن للعميل). يمكنك فتح طلب جديد فور إتمام أحدها.'
                });
            }
        }

        // 3) حساب الحد الأدنى العادل على السيرفر والتحقق منه
        const estimate = await computeFareEstimate(cfg, pickupCoords, dropoffCoords);
        const requestedFee = Number(deliveryFee ?? estimate.minDeliveryFee);
        if (!Number.isFinite(requestedFee) || requestedFee < estimate.minDeliveryFee) {
            return res.status(400).json({
                error: `الحد الأدنى لتوصيل هذا المشوار هو ${estimate.minDeliveryFee} ج.م ولا يمكن النزول عنه.`,
                minDeliveryFee: estimate.minDeliveryFee
            });
        }
        if (requestedFee > 1000) {
            return res.status(400).json({ error: 'الحد الأقصى لأجر التوصيل هو 1000 ج.م' });
        }

        const buildMapsFromCoords = (coords) =>
            coords && Number.isFinite(Number(coords.lat)) && Number.isFinite(Number(coords.lng))
                ? `https://www.google.com/maps?q=${Number(coords.lat)},${Number(coords.lng)}`
                : '';

        const order = await DeliveryOrder.create({
            city: String(city || 'aswan').toLowerCase().trim(),
            zone: 'مركز أسوان (من صحاري لحد دراو)',
            requesterType: normalizedRequester,
            serviceType: serviceType === 'ride' ? 'ride' : 'delivery',
            merchantName: String(merchantName || '').trim(),
            pickupAddress: String(pickupAddress).trim(),
            pickupMapsUrl: buildMapsFromCoords(pickupCoords),
            pickupCoords: pickupCoords?.lat ? { lat: Number(pickupCoords.lat), lng: Number(pickupCoords.lng) } : { lat: null, lng: null },
            dropoffAddress: String(dropoffAddress).trim(),
            dropoffMapsUrl: buildMapsFromCoords(dropoffCoords),
            dropoffCoords: dropoffCoords?.lat ? { lat: Number(dropoffCoords.lat), lng: Number(dropoffCoords.lng) } : { lat: null, lng: null },
            customerId: req.riderCustomer ? req.riderCustomer._id : null,
            customerName: String(customerName || req.riderCustomer?.name || '').trim(),
            customerPhone: cleanPhone,
            notes: String(notes || '').trim(),
            distanceKm: estimate.distanceKm,
            minDeliveryFee: estimate.minDeliveryFee,
            surchargeAmount: estimate.surchargeAmount,
            surchargeZoneName: estimate.surchargeZoneName,
            orderAmount: Math.max(0, Number(orderAmount) || 0),
            deliveryFee: Math.round(requestedFee),
            platformFee: Math.max(0, Number(cfg.defaultPlatformFee || 0)),
            paymentMethod: paymentMethod === 'prepaid' ? 'prepaid' : 'cash_on_delivery'
        });

        const isRideOrder = order.serviceType === 'ride';
        void notifyAvailableRiders({
            city: order.city,
            title: isRideOrder
                ? `🏍️ مشوار راكب جديد — ${order.deliveryFee} ج.م`
                : `📦 أوردر جديد — توصيل ${order.deliveryFee} ج.م`,
            body: `${order.pickupAddress} ← ${order.dropoffAddress}`,
            data: {
                type: 'new_order',
                orderId: String(order._id),
                orderCode: order.orderCode,
                deliveryFee: String(order.deliveryFee),
                serviceType: order.serviceType
            }
        });

        return res.status(201).json({
            orderCode: order.orderCode,
            trackingToken: order.trackingToken,
            status: order.status,
            distanceKm: order.distanceKm,
            minDeliveryFee: order.minDeliveryFee,
            deliveryFee: order.deliveryFee
        });
    } catch (error) {
        console.error('publicCreateOrder Error:', error);
        return res.status(500).json({ error: 'تعذر إرسال الطلب حالياً' });
    }
};

export const publicTrackOrder = async (req, res) => {
    try {
        const { trackingToken } = req.params;
        const order = await DeliveryOrder.findOne({ trackingToken })
            .populate('riderId', 'name phone vehicleType ratingAvg ratingCount completedOrdersCount')
            .lean();

        if (!order) {
            return res.status(404).json({ error: 'رابط المتابعة غير صحيح أو الطلب غير موجود' });
        }

        // حماية الخصوصية: لا نعيد رقم أو عنوان العميل في المسار العام
        return res.status(200).json({
            order: {
                orderCode: order.orderCode,
                trackingToken: order.trackingToken,
                status: order.status,
                serviceType: order.serviceType,
                distanceKm: order.distanceKm,
                minDeliveryFee: order.minDeliveryFee,
                deliveryFee: order.deliveryFee,
                orderAmount: order.orderAmount,
                surchargeAmount: order.surchargeAmount,
                surchargeZoneName: order.surchargeZoneName,
                boostCount: order.boostCount || 0,
                lastBoostAt: order.lastBoostAt,
                rider: order.riderId && ['accepted', 'picked_up', 'delivered'].includes(order.status)
                    ? {
                        name: order.riderId.name,
                        phone: order.riderId.phone,
                        vehicleType: order.riderId.vehicleType,
                        ratingAvg: order.riderId.ratingAvg ?? 5.0,
                        ratingCount: order.riderId.ratingCount ?? 0
                    }
                    : null,
                createdAt: order.createdAt
            }
        });
    } catch (error) {
        console.error('publicTrackOrder Error:', error);
        return res.status(500).json({ error: 'تعذر متابعة الطلب' });
    }
};

export const publicBoostOrder = async (req, res) => {
    try {
        const { trackingToken } = req.params;
        const { newDeliveryFee } = req.body || {};
        const targetFee = Math.round(Number(newDeliveryFee));

        const existing = await DeliveryOrder.findOne({ trackingToken });
        if (!existing) {
            return res.status(404).json({ error: 'الطلب غير موجود' });
        }
        if (existing.status !== 'pending' || existing.riderId) {
            return res.status(409).json({ error: 'لا يمكن تعديل السعر لأن طيّاراً قبل الطلب بالفعل أو تم إغلاقه' });
        }
        if (!Number.isFinite(targetFee) || targetFee < existing.deliveryFee + 5) {
            return res.status(400).json({ error: `أقل زيادة مسموحة هي +5 ج.م (الحد الأدنى للزيادة الآن: ${existing.deliveryFee + 5} ج.م)` });
        }
        if (targetFee > 1000) {
            return res.status(400).json({ error: 'الحد الأقصى لأجر التوصيل هو 1000 ج.م' });
        }

        // Cooldown 30 ثانية لمنع سبام الرنات
        if (existing.lastBoostAt) {
            const elapsedSec = (Date.now() - new Date(existing.lastBoostAt).getTime()) / 1000;
            if (elapsedSec < 30) {
                const waitSec = Math.ceil(30 - elapsedSec);
                return res.status(429).json({ error: `يرجى الانتظار ${waitSec} ثانية قبل رفع السعر مرة أخرى` });
            }
        }

        // تحديث ذري يضمن إن الأوردر لسه pending
        const updated = await DeliveryOrder.findOneAndUpdate(
            { trackingToken, status: 'pending', riderId: null },
            {
                $set: { deliveryFee: targetFee, lastBoostAt: new Date() },
                $inc: { boostCount: 1 }
            },
            { new: true }
        );

        if (!updated) {
            return res.status(409).json({ error: 'تم قبول الطلب من طيّار في نفس اللحظة!' });
        }

        void notifyAvailableRiders({
            city: updated.city,
            title: `🔥 عاجل! رفع السعر إلى ${updated.deliveryFee} ج.م`,
            body: `${updated.pickupAddress} ← ${updated.dropoffAddress} (${updated.orderCode})`,
            data: {
                type: 'order_boost',
                orderId: String(updated._id),
                orderCode: updated.orderCode,
                deliveryFee: String(updated.deliveryFee),
                boostCount: String(updated.boostCount || 1)
            }
        });

        return res.status(200).json({
            message: `تم رفع أجر التوصيل إلى ${updated.deliveryFee} ج.م وإرسال تنبيه فوري للطيّارين!`,
            deliveryFee: updated.deliveryFee,
            boostCount: updated.boostCount,
            lastBoostAt: updated.lastBoostAt
        });
    } catch (error) {
        console.error('publicBoostOrder Error:', error);
        return res.status(500).json({ error: 'تعذر رفع سعر التوصيل' });
    }
};

// ==========================================
// 1. تسجيل ودخول الطيّار (Phone + PIN)
// ==========================================
export const registerRider = async (req, res) => {
    try {
        const { name, phone, pin, city = 'aswan', zone = 'مركز أسوان (من صحاري لحد دراو)', vehicleType = 'motorcycle' } = req.body || {};
        const cleanPhone = normalizePhone(phone);
        const cleanPin = String(pin || '').trim();

        if (!name || !cleanPhone) {
            return res.status(400).json({ error: 'الاسم ورقم الموبايل مطلوبان' });
        }
        if (!/^\d{4,6}$/.test(cleanPin)) {
            return res.status(400).json({ error: 'الرقم السري (PIN) يجب أن يتكون من 4 إلى 6 أرقام' });
        }

        const existing = await Rider.findOne({ phone: cleanPhone });
        if (existing) {
            return res.status(409).json({ error: 'رقم الموبايل مسجّل بالفعل كطيّار' });
        }

        const cfg = await getOrCreateCityConfig(city);
        const pinHash = await bcrypt.hash(cleanPin, 10);
        const initialStatus = cfg.allowAutoApprove ? 'active' : 'pending_approval';

        const rider = await Rider.create({
            name: String(name).trim(),
            phone: cleanPhone,
            pinHash,
            city: String(city || 'aswan').toLowerCase().trim(),
            zone: String(zone || 'مركز أسوان (من صحاري لحد دراو)').trim(),
            vehicleType,
            status: initialStatus
        });

        const safeRider = {
            _id: rider._id,
            name: rider.name,
            phone: rider.phone,
            city: rider.city,
            zone: rider.zone,
            vehicleType: rider.vehicleType,
            status: rider.status,
            isOnline: rider.isOnline
        };

        return res.status(201).json({
            message: initialStatus === 'active'
                ? 'تم تسجيل وتفعيل حسابك بنجاح!'
                : 'تم استلام طلبك بنجاح! حسابك الآن قيد المراجعة وسيتم تفعيله من إدارة صَرْح Riders.',
            rider: safeRider,
            token: initialStatus === 'active' ? signRiderToken(rider) : null
        });
    } catch (error) {
        console.error('registerRider Error:', error);
        return res.status(500).json({ error: 'حدث خطأ أثناء تسجيل الطيّار' });
    }
};

export const loginRider = async (req, res) => {
    try {
        const { phone, pin } = req.body || {};
        const cleanPhone = normalizePhone(phone);
        const cleanPin = String(pin || '').trim();

        if (!cleanPhone || !cleanPin) {
            return res.status(400).json({ error: 'يرجى إدخال رقم الموبايل والرقم السري (PIN)' });
        }

        const rider = await Rider.findOne({ phone: cleanPhone });
        if (!rider) {
            return res.status(401).json({ error: 'رقم الموبايل أو الرقم السري غير صحيح' });
        }

        const valid = await bcrypt.compare(cleanPin, rider.pinHash);
        if (!valid) {
            return res.status(401).json({ error: 'رقم الموبايل أو الرقم السري غير صحيح' });
        }

        if (rider.status === 'pending_approval') {
            return res.status(403).json({
                code: 'RIDER_PENDING_APPROVAL',
                error: 'حسابك قيد المراجعة من الإدارة. سيتم تفعيله وإبلاغك قريباً.'
            });
        }

        if (rider.status === 'suspended') {
            return res.status(403).json({
                code: 'RIDER_SUSPENDED',
                error: 'تم إيقاف حسابك مؤقتاً. يرجى التواصل مع إدارة صَرْح Riders.'
            });
        }

        rider.lastSeenAt = new Date();
        await rider.save();

        const token = signRiderToken(rider);
        return res.status(200).json({
            token,
            rider: {
                _id: rider._id,
                name: rider.name,
                phone: rider.phone,
                city: rider.city,
                zone: rider.zone,
                vehicleType: rider.vehicleType,
                status: rider.status,
                isOnline: rider.isOnline,
                completedOrdersCount: rider.completedOrdersCount
            }
        });
    } catch (error) {
        console.error('loginRider Error:', error);
        return res.status(500).json({ error: 'حدث خطأ أثناء تسجيل الدخول' });
    }
};

const isRiderDocsExpired = (rider) => {
    if (!rider || rider.status !== 'active') return false;
    const status = rider.docsStatus || 'missing';
    if (!['missing', 'rejected'].includes(status)) return false;
    if (!rider.docsDeadlineAt) return false;
    return Date.now() > new Date(rider.docsDeadlineAt).getTime();
};

export const getRiderProfile = async (req, res) => {
    const r = req.rider?.toObject ? req.rider.toObject() : { ...req.rider };
    delete r.idOrLicenseImage;
    delete r.vehicleLicenseImage;
    r.docsExpired = isRiderDocsExpired(req.rider);
    return res.status(200).json({ rider: r });
};

export const uploadRiderDocuments = async (req, res) => {
    try {
        const { idOrLicenseImage = '', vehicleLicenseImage = '' } = req.body || {};
        const img1 = String(idOrLicenseImage || '').trim();
        const img2 = String(vehicleLicenseImage || '').trim();
        const validImg = (s) => /^data:image\/(jpeg|jpg|png|webp);base64,/i.test(s) && s.length <= 350000;
        if (!validImg(img1) || !validImg(img2)) {
            return res.status(400).json({ error: 'يرجى رفع صورتين صالحتين (البطاقة/رخصة القيادة + رخصة الموتوسيكل) بحجم مناسب.' });
        }
        const updated = await Rider.findByIdAndUpdate(
            req.rider._id,
            {
                $set: {
                    idOrLicenseImage: img1,
                    vehicleLicenseImage: img2,
                    docsStatus: 'submitted',
                    docsSubmittedAt: new Date()
                }
            },
            { new: true }
        ).select('-pinHash -idOrLicenseImage -vehicleLicenseImage');
        return res.status(200).json({
            message: 'تم رفع مستنداتك بنجاح ✅ يمكنك استكمال الشغل الآن!',
            rider: updated
        });
    } catch (error) {
        console.error('uploadRiderDocuments Error:', error);
        return res.status(500).json({ error: 'تعذر رفع المستندات حالياً' });
    }
};

const isWithinOperatingWindow = (nowMs = Date.now()) => {
    const cairoHour = new Date(nowMs + 2 * 60 * 60 * 1000).getUTCHours();
    return cairoHour >= 12 || cairoHour < 2;
};

const computeOfflineRemindAt = (fromMs = Date.now()) => {
    const targetMs = fromMs + 8 * 60 * 60 * 1000;
    const cairoTarget = new Date(targetMs + 2 * 60 * 60 * 1000);
    const cairoHour = cairoTarget.getUTCHours();
    if (cairoHour >= 2 && cairoHour < 12) {
        cairoTarget.setUTCHours(12, 0, 0, 0);
        return new Date(cairoTarget.getTime() - 2 * 60 * 60 * 1000);
    }
    return new Date(targetMs);
};

export const toggleRiderOnline = async (req, res) => {
    try {
        if (isRiderDocsExpired(req.rider)) {
            return res.status(403).json({
                code: 'DOCS_REQUIRED',
                error: 'انتهت مهلة الـ 24 ساعة — يرجى رفع صورة البطاقة/رخصة القيادة ورخصة الموتوسيكل لاستكمال الشغل.'
            });
        }
        const nextOnline = typeof req.body?.isOnline === 'boolean'
            ? req.body.isOnline
            : !req.rider.isOnline;

        const now = new Date();
        const updateFields = nextOnline
            ? { isOnline: true, lastSeenAt: now, onlineSince: now, availabilityCheckSentAt: null, offlineRemindAt: null }
            : { isOnline: false, lastSeenAt: now, onlineSince: null, availabilityCheckSentAt: null, offlineRemindAt: computeOfflineRemindAt(now.getTime()) };

        const updated = await Rider.findByIdAndUpdate(
            req.rider._id,
            { $set: updateFields },
            { new: true }
        ).select('-pinHash');

        return res.status(200).json({ rider: updated });
    } catch (error) {
        console.error('toggleRiderOnline Error:', error);
        return res.status(500).json({ error: 'تعذر تحديث حالة التواجد' });
    }
};

export const respondAvailabilityCheck = async (req, res) => {
    try {
        const available = Boolean(req.body?.available);
        const now = new Date();
        const updateFields = available
            ? { isOnline: true, lastSeenAt: now, onlineSince: now, availabilityCheckSentAt: null, offlineRemindAt: null }
            : { isOnline: false, lastSeenAt: now, onlineSince: null, availabilityCheckSentAt: null, offlineRemindAt: computeOfflineRemindAt(now.getTime()) };

        const updated = await Rider.findByIdAndUpdate(
            req.rider._id,
            { $set: updateFields },
            { new: true }
        ).select('-pinHash');

        return res.status(200).json({ rider: updated });
    } catch (error) {
        console.error('respondAvailabilityCheck Error:', error);
        return res.status(500).json({ error: 'تعذر تسجيل رد التوافر' });
    }
};

export const runRiderAvailabilityScheduler = async () => {
    const nowMs = Date.now();
    const now = new Date(nowMs);
    const sixHoursAgo = new Date(nowMs - 6 * 60 * 60 * 1000);
    const thirtyMinAgo = new Date(nowMs - 30 * 60 * 1000);

    // 1. تحويل تلقائي لأوفلاين لو عدّت 30 دقيقة على إشعار السؤال بدون رد
    const unresponded = await Rider.find({
        status: 'active',
        isOnline: true,
        availabilityCheckSentAt: { $ne: null, $lte: thirtyMinAgo }
    }).select('_id').lean();
    if (unresponded.length > 0) {
        await Rider.updateMany(
            { _id: { $in: unresponded.map((r) => r._id) } },
            {
                $set: {
                    isOnline: false,
                    onlineSince: null,
                    availabilityCheckSentAt: null,
                    offlineRemindAt: computeOfflineRemindAt(nowMs)
                }
            }
        );
    }

    // 2. إرسال إشعار هادي بعد 6 ساعات للسؤال عن التوافر
    const dueCheck = await Rider.find({
        status: 'active',
        isOnline: true,
        availabilityCheckSentAt: null,
        $or: [
            { onlineSince: { $ne: null, $lte: sixHoursAgo } },
            { onlineSince: null, lastSeenAt: { $ne: null, $lte: sixHoursAgo } }
        ]
    }).select('_id fcmToken').lean();

    for (const r of dueCheck) {
        await Rider.updateOne({ _id: r._id }, { $set: { availabilityCheckSentAt: now } });
        if (r.fcmToken) {
            await sendPushToRiderToken({
                riderId: r._id,
                fcmToken: r.fcmToken,
                title: 'لسه متاح في الشارع؟ 🛵',
                body: 'بقالك 6 ساعات متاح على صَرْح Go — افتح التطبيق وأكد لو لسه شغال أو اقفل متاح.',
                data: { type: 'availability_check' },
                quiet: true
            }).catch(() => {});
        }
    }

    // 3. تذكير الـ 8 ساعات للكابتن اللي قفل متاح (داخل نافذة التشغيل 12 ظهراً – 2 صباحاً فقط)
    let remindedCount = 0;
    if (isWithinOperatingWindow(nowMs)) {
        const dueRemind = await Rider.find({
            status: 'active',
            isOnline: false,
            offlineRemindAt: { $ne: null, $lte: now },
            fcmToken: { $type: 'string', $ne: '' }
        }).select('_id fcmToken').lean();

        for (const r of dueRemind) {
            await Rider.updateOne({ _id: r._id }, { $set: { offlineRemindAt: null } });
            await sendPushToRiderToken({
                riderId: r._id,
                fcmToken: r.fcmToken,
                title: 'الأوردرات شغالة في أسوان 🛵',
                body: 'لو جاهز تنزل الشارع دلوقتي افتح صَرْح Go وفعّل متاح!',
                data: { type: 'offline_reminder' },
                quiet: true
            }).catch(() => {});
            remindedCount += 1;
        }
    }

    return { autoOfflined: unresponded.length, checksSent: dueCheck.length, remindersSent: remindedCount };
};

export const updateFcmToken = async (req, res) => {
    try {
        const fcmToken = String(req.body?.fcmToken || '').trim();
        await Rider.findByIdAndUpdate(req.rider._id, {
            $set: { fcmToken: fcmToken || null, lastSeenAt: new Date() }
        });
        return res.status(200).json({ ok: true });
    } catch (error) {
        console.error('updateFcmToken Error:', error);
        return res.status(500).json({ error: 'تعذر حفظ رمز الإشعارات' });
    }
};

export const sendTestPush = async (req, res) => {
    try {
        if (!isFcmConfigured()) {
            return res.status(200).json({
                ok: false,
                sent: false,
                configured: false,
                message: 'إشعارات الخلفية غير مفعّلة على السيرفر بعد — تم تشغيل الرنة المحلية.'
            });
        }

        const fcmToken = String(req.rider?.fcmToken || '').trim();
        if (!fcmToken) {
            return res.status(200).json({
                ok: false,
                sent: false,
                configured: true,
                message: 'لم يتم ربط جهازك بالإشعارات بعد (افتح من تطبيق SARH Go Captain) — تم تشغيل الرنة المحلية.'
            });
        }

        const result = await sendPushToRiderToken({
            riderId: req.rider._id,
            fcmToken,
            title: '🔔 اختبار رنة صَرْح Go Captain',
            body: `أهلاً كابتن ${req.rider.name || ''} — إشعارات الخلفية والصوت العالي شغالة 100%!`,
            data: {
                type: 'test_push',
                riderId: String(req.rider._id)
            }
        });

        if (result.sent) {
            return res.status(200).json({
                ok: true,
                sent: true,
                configured: true,
                message: 'تم إرسال إشعار التجربة لجهازك بنجاح! 🔔'
            });
        }

        return res.status(200).json({
            ok: false,
            sent: false,
            configured: true,
            errorCode: result.errorCode || 'send_failed',
            message: 'تعذر توصيل الإشعار السحابي للجهاز — تم تشغيل الرنة المحلية.'
        });
    } catch (error) {
        console.error('sendTestPush Error:', error);
        return res.status(500).json({ error: 'تعذر تنفيذ اختبار الإشعار حالياً' });
    }
};

// ==========================================
// 2. أوردرات الطيّار (المتاحة + القبول الذري + التحديث)
// ==========================================
export const getAvailableOrders = async (req, res) => {
    try {
        if (isRiderDocsExpired(req.rider)) {
            return res.status(403).json({
                code: 'DOCS_REQUIRED',
                error: 'انتهت مهلة الـ 24 ساعة — يرجى رفع المستندات المطلوبة لاستقبال الأوردرات.'
            });
        }
        const now = new Date();
        // تحديث نبض الكابتن (Heartbeat) لاحتسابه أونلاين فعلياً
        Rider.updateOne({ _id: req.rider._id }, { $set: { lastSeenAt: now } }).catch(() => {});
        const orders = await DeliveryOrder.find({
            city: req.rider.city,
            status: 'pending',
            riderId: null,
            $or: [
                { merchantStatus: { $in: ['none', 'ready', null] } },
                { merchantStatus: 'preparing', dispatchAt: { $lte: now } }
            ]
        })
            .select('orderCode serviceType merchantName merchantStatus prepMinutes dispatchAt pickupAddress dropoffAddress pickupCoords dropoffCoords orderAmount deliveryFee distanceKm boostCount paymentMethod customerId createdAt items freeTextOrder')
            .populate('customerId', 'ratingAvg ratingCount')
            .sort({ boostCount: -1, lastBoostAt: -1, createdAt: -1 })
            .limit(30)
            .lean();

        if (activeSimulatedOrder && Date.now() >= activeSimulatedOrder.expiresAt) {
            activeSimulatedOrder = null;
        }
        if (
            activeSimulatedOrder &&
            activeSimulatedOrder.city === req.rider.city &&
            (!activeSimulatedOrder.targetRiderId || activeSimulatedOrder.targetRiderId === String(req.rider._id))
        ) {
            const riderIdStr = String(req.rider._id);
            if (!activeSimulatedOrder.log.viewers.some((v) => v.riderId === riderIdStr)) {
                activeSimulatedOrder.log.viewers.push({
                    riderId: riderIdStr,
                    name: req.rider.name || 'كابتن',
                    phone: req.rider.phone || '',
                    at: new Date().toISOString()
                });
            }
            orders.unshift(activeSimulatedOrder.order);
        }

        return res.status(200).json({ orders });
    } catch (error) {
        console.error('getAvailableOrders Error:', error);
        return res.status(500).json({ error: 'تعذر تحميل الأوردرات المتاحة' });
    }
};

export const getMyOrders = async (req, res) => {
    try {
        const orders = await DeliveryOrder.find({ riderId: req.rider._id })
            .sort({ updatedAt: -1 })
            .limit(40)
            .lean();

        return res.status(200).json({ orders });
    } catch (error) {
        console.error('getMyOrders Error:', error);
        return res.status(500).json({ error: 'تعذر تحميل أوردراتك' });
    }
};

// قبول أوردر ذري (Atomic Claim) — يمنع تضارب طيّارين في نفس الثانية + يمنع الطيّار من قبول أكثر من أوردر نشط
export const claimOrder = async (req, res) => {
    try {
        if (isRiderDocsExpired(req.rider)) {
            return res.status(403).json({
                code: 'DOCS_REQUIRED',
                error: 'انتهت مهلة الـ 24 ساعة — يرجى رفع المستندات المطلوبة قبل قبول أي أوردر.'
            });
        }
        const { orderId } = req.params;

        if (String(orderId || '').startsWith('sim_')) {
            const riderIdStr = String(req.rider._id);
            const targetLog =
                (activeSimulatedOrder && activeSimulatedOrder.id === orderId ? activeSimulatedOrder.log : null) ||
                simulatedOrderLogs.find((l) => l.id === orderId);
            if (targetLog) {
                if (!targetLog.viewers.some((v) => v.riderId === riderIdStr)) {
                    targetLog.viewers.push({
                        riderId: riderIdStr,
                        name: req.rider.name || 'كابتن',
                        phone: req.rider.phone || '',
                        at: new Date().toISOString()
                    });
                }
                if (!targetLog.clickers.some((c) => c.riderId === riderIdStr)) {
                    targetLog.clickers.push({
                        riderId: riderIdStr,
                        name: req.rider.name || 'كابتن',
                        phone: req.rider.phone || '',
                        at: new Date().toISOString()
                    });
                }
            }
            if (activeSimulatedOrder && activeSimulatedOrder.id === orderId) {
                activeSimulatedOrder = null;
            }
            return res.status(409).json({
                code: 'ORDER_ALREADY_CLAIMED',
                error: 'تم القبول من كابتن آخر'
            });
        }

        const hasActiveOrder = await DeliveryOrder.exists({
            riderId: req.rider._id,
            status: { $in: ['accepted', 'picked_up'] }
        });
        if (hasActiveOrder) {
            return res.status(409).json({
                code: 'RIDER_HAS_ACTIVE_ORDER',
                error: 'لديك أوردر نشط بالفعل! أنهِ توصيل الأوردر الحالي أولاً قبل قبول أوردر جديد.'
            });
        }

        const claimed = await DeliveryOrder.findOneAndUpdate(
            {
                _id: orderId,
                city: req.rider.city,
                status: 'pending',
                riderId: null
            },
            {
                $set: {
                    status: 'accepted',
                    riderId: req.rider._id,
                    acceptedAt: new Date()
                }
            },
            { new: true }
        );

        if (!claimed) {
            return res.status(409).json({
                code: 'ORDER_ALREADY_CLAIMED',
                error: 'تم القبول من كابتن آخر'
            });
        }

        if (claimed.merchantId) {
            RiderMerchant.findById(claimed.merchantId)
                .select('name phone')
                .lean()
                .then((m) => (m ? sendMerchantCaptainClaimedWhatsApp(m, claimed, req.rider) : null))
                .catch(() => {});
        }
        void notifyCustomerOrderWhatsApp(claimed, 'accepted', { rider: req.rider });

        return res.status(200).json({
            message: 'تم قبول الأوردر بنجاح! انطلق للاستلام.',
            order: claimed
        });
    } catch (error) {
        console.error('claimOrder Error:', error);
        return res.status(500).json({ error: 'تعذر قبول الأوردر' });
    }
};

export const updateOrderStatus = async (req, res) => {
    try {
        const { orderId } = req.params;
        const { status, cancelReason = '' } = req.body || {};

        const allowedTransitions = {
            accepted: ['picked_up', 'cancelled'],
            picked_up: ['delivered']
        };

        const order = await DeliveryOrder.findOne({ _id: orderId, riderId: req.rider._id });
        if (!order) {
            return res.status(404).json({ error: 'الأوردر غير موجود أو غير مسند إليك' });
        }

        const nextAllowed = allowedTransitions[order.status] || [];
        if (!nextAllowed.includes(status)) {
            return res.status(400).json({ error: 'انتقال الحالة غير مسموح به حالياً' });
        }

        order.status = status;
        if (status === 'picked_up') order.pickedUpAt = new Date();
        if (status === 'delivered') {
            order.deliveredAt = new Date();
            await Rider.findByIdAndUpdate(req.rider._id, { $inc: { completedOrdersCount: 1 } });
        }
        if (status === 'cancelled') {
            order.cancelledAt = new Date();
            order.cancelReason = String(cancelReason || '').trim();
        }

        await order.save();
        if (status === 'picked_up' || status === 'delivered') {
            void notifyCustomerOrderWhatsApp(order, status, { rider: req.rider });
        }
        return res.status(200).json({ order });
    } catch (error) {
        console.error('updateOrderStatus Error:', error);
        return res.status(500).json({ error: 'تعذر تحديث حالة الأوردر' });
    }
};

// ==========================================
// 3. لوحة الإدارة والتوزيع (Super Admin)
// ==========================================
export const adminGetOverview = async (req, res) => {
    try {
        await expireStaleMerchantOrders();
        const city = String(req.query.city || 'aswan').toLowerCase().trim();
        const [riders, orders, config, rawCustomers, disputes, merchants] = await Promise.all([
            Rider.find({ city }).select('-pinHash -idOrLicenseImage -vehicleLicenseImage').sort({ createdAt: -1 }).lean(),
            DeliveryOrder.find({ city }).populate('riderId', 'name phone').sort({ createdAt: -1 }).limit(100).lean(),
            getOrCreateCityConfig(city),
            RiderCustomer.find({ city }).select('-pinHash').sort({ createdAt: -1 }).limit(100).lean(),
            RiderDispute.find({ city }).sort({ status: 1, createdAt: -1 }).limit(100).lean(),
            RiderMerchant.find({ city }).select('-pinHash').sort({ createdAt: -1 }).lean()
        ]);

        const customers = rawCustomers.map((c) => {
            const cOrders = orders.filter(
                (o) => (o.customerId && String(o.customerId) === String(c._id)) || o.customerPhone === c.phone
            );
            return {
                ...c,
                orderStats: {
                    total: cOrders.length,
                    delivered: cOrders.filter((o) => o.status === 'delivered').length,
                    cancelled: cOrders.filter((o) => o.status === 'cancelled').length
                }
            };
        });

        const stats = {
            totalRiders: riders.length,
            pendingRiders: riders.filter((r) => r.status === 'pending_approval').length,
            activeRiders: riders.filter((r) => r.status === 'active').length,
            onlineRiders: riders.filter((r) => r.status === 'active' && r.isOnline).length,
            totalCustomers: customers.length,
            openDisputes: disputes.filter((d) => d.status === 'open').length,
            pendingOrders: orders.filter((o) => o.status === 'pending').length,
            activeOrders: orders.filter((o) => ['accepted', 'picked_up'].includes(o.status)).length,
            deliveredOrders: orders.filter((o) => o.status === 'delivered').length
        };

        return res.status(200).json({ city, stats, config, riders, orders, customers, disputes, merchants });
    } catch (error) {
        console.error('adminGetOverview Error:', error);
        return res.status(500).json({ error: 'تعذر تحميل بيانات لوحة التوزيع' });
    }
};

export const adminUpdateRiderStatus = async (req, res) => {
    try {
        const { riderId } = req.params;
        const { status } = req.body || {};
        if (!['pending_approval', 'active', 'suspended'].includes(status)) {
            return res.status(400).json({ error: 'حالة غير صالحة' });
        }

        const existing = await Rider.findById(riderId);
        if (!existing) {
            return res.status(404).json({ error: 'الطيّار غير موجود' });
        }

        const update = { status };
        if (status !== 'active') update.isOnline = false;
        if (status === 'active' && !existing.activatedAt) {
            const now = new Date();
            update.activatedAt = now;
            update.docsDeadlineAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);
        }

        const rider = await Rider.findByIdAndUpdate(riderId, { $set: update }, { new: true }).select('-pinHash -idOrLicenseImage -vehicleLicenseImage');
        return res.status(200).json({ rider });
    } catch (error) {
        console.error('adminUpdateRiderStatus Error:', error);
        return res.status(500).json({ error: 'تعذر تحديث حالة الطيّار' });
    }
};

export const adminGetRiderDocuments = async (req, res) => {
    try {
        const { riderId } = req.params;
        const rider = await Rider.findById(riderId)
            .select('name phone docsStatus docsDeadlineAt docsSubmittedAt idOrLicenseImage vehicleLicenseImage')
            .lean();
        if (!rider) return res.status(404).json({ error: 'الطيّار غير موجود' });
        return res.status(200).json({ rider });
    } catch (error) {
        console.error('adminGetRiderDocuments Error:', error);
        return res.status(500).json({ error: 'تعذر تحميل مستندات الطيّار' });
    }
};

export const adminCreateOrder = async (req, res) => {
    try {
        const {
            city = 'aswan',
            zone = 'مركز أسوان (من صحاري لحد دراو)',
            merchantName = '',
            pickupAddress,
            pickupMapsUrl = '',
            dropoffAddress,
            dropoffMapsUrl = '',
            customerName = '',
            customerPhone,
            notes = '',
            orderAmount = 0,
            deliveryFee,
            platformFee,
            paymentMethod = 'cash_on_delivery'
        } = req.body || {};

        if (!pickupAddress || !dropoffAddress || !customerPhone) {
            return res.status(400).json({ error: 'عنوان الاستلام وعنوان التوصيل ورقم العميل مطلوبون' });
        }

        const cfg = await getOrCreateCityConfig(city);
        const finalDeliveryFee = Number(deliveryFee ?? cfg.minDeliveryFee ?? 30);
        const finalPlatformFee = Number(platformFee ?? cfg.defaultPlatformFee ?? 0);

        const order = await DeliveryOrder.create({
            city: String(city || 'aswan').toLowerCase().trim(),
            zone: String(zone || 'مركز أسوان (من صحاري لحد دراو)').trim(),
            merchantName: String(merchantName || '').trim(),
            pickupAddress: String(pickupAddress).trim(),
            pickupMapsUrl: String(pickupMapsUrl || '').trim(),
            dropoffAddress: String(dropoffAddress).trim(),
            dropoffMapsUrl: String(dropoffMapsUrl || '').trim(),
            customerName: String(customerName || '').trim(),
            customerPhone: normalizePhone(customerPhone),
            notes: String(notes || '').trim(),
            minDeliveryFee: cfg.minDeliveryFee ?? 30,
            orderAmount: Math.max(0, Number(orderAmount) || 0),
            deliveryFee: Math.max(0, finalDeliveryFee),
            platformFee: Math.max(0, finalPlatformFee),
            paymentMethod: paymentMethod === 'prepaid' ? 'prepaid' : 'cash_on_delivery'
        });

        void notifyAvailableRiders({
            city: order.city,
            title: `📦 أوردر جديد — توصيل ${order.deliveryFee} ج.م`,
            body: `${order.merchantName ? `${order.merchantName}: ` : ''}${order.pickupAddress} ← ${order.dropoffAddress}`,
            data: {
                type: 'new_order',
                orderId: String(order._id),
                orderCode: order.orderCode,
                deliveryFee: String(order.deliveryFee)
            }
        });

        return res.status(201).json({ order });
    } catch (error) {
        console.error('adminCreateOrder Error:', error);
        return res.status(500).json({ error: 'تعذر إنشاء الأوردر' });
    }
};

export const adminCancelOrder = async (req, res) => {
    try {
        const { orderId } = req.params;
        const { cancelReason = 'تم الإلغاء من الإدارة' } = req.body || {};

        const order = await DeliveryOrder.findByIdAndUpdate(
            orderId,
            {
                $set: {
                    status: 'cancelled',
                    cancelledAt: new Date(),
                    cancelReason: String(cancelReason).trim()
                }
            },
            { new: true }
        );

        if (!order) {
            return res.status(404).json({ error: 'الأوردر غير موجود' });
        }

        return res.status(200).json({ order });
    } catch (error) {
        console.error('adminCancelOrder Error:', error);
        return res.status(500).json({ error: 'تعذر إلغاء الأوردر' });
    }
};

export const adminToggleBlockPhone = async (req, res) => {
    try {
        const city = String(req.body?.city || 'aswan').toLowerCase().trim();
        const cleanPhone = normalizePhone(req.body?.phone);
        const block = req.body?.block !== false;

        if (!cleanPhone) {
            return res.status(400).json({ error: 'رقم الموبايل مطلوب' });
        }

        const update = block
            ? { $addToSet: { blockedPhones: cleanPhone } }
            : { $pull: { blockedPhones: cleanPhone } };

        const config = await RidersConfig.findOneAndUpdate(
            { city },
            update,
            { new: true, upsert: true }
        );

        return res.status(200).json({
            message: block ? `تم حظر الرقم ${cleanPhone} من إرسال طلبات جديدة` : `تم فك حظر الرقم ${cleanPhone}`,
            blockedPhones: config.blockedPhones
        });
    } catch (error) {
        console.error('adminToggleBlockPhone Error:', error);
        return res.status(500).json({ error: 'تعذر تحديث قائمة الحظر' });
    }
};

export const adminUpdateCustomerStatus = async (req, res) => {
    try {
        const { customerId } = req.params;
        const { status } = req.body || {};
        if (!['active', 'blocked'].includes(status)) {
            return res.status(400).json({ error: 'حالة غير صالحة' });
        }

        const customer = await RiderCustomer.findByIdAndUpdate(
            customerId,
            { $set: { status } },
            { new: true }
        ).select('-pinHash');

        if (!customer) {
            return res.status(404).json({ error: 'حساب العميل غير موجود' });
        }

        // مزامنة رقم العميل مع قائمة حظر الأرقام
        const blockUpdate = status === 'blocked'
            ? { $addToSet: { blockedPhones: customer.phone } }
            : { $pull: { blockedPhones: customer.phone } };
        await RidersConfig.findOneAndUpdate({ city: customer.city || 'aswan' }, blockUpdate, { upsert: true });

        return res.status(200).json({ customer });
    } catch (error) {
        console.error('adminUpdateCustomerStatus Error:', error);
        return res.status(500).json({ error: 'تعذر تحديث حالة العميل' });
    }
};

// ==========================================
// 4. البلاغات وطلبات الإلغاء بعد القبول (Disputes)
// ==========================================
export const customerCreateDispute = async (req, res) => {
    try {
        const { orderId, type = 'cancel_request', reason } = req.body || {};
        if (!orderId || !String(reason || '').trim()) {
            return res.status(400).json({ error: 'رقم الأوردر وسبب البلاغ مطلوبان' });
        }

        const order = await DeliveryOrder.findOne({
            _id: orderId,
            $or: [{ customerId: req.riderCustomer._id }, { customerPhone: req.riderCustomer.phone }]
        });
        if (!order) {
            return res.status(404).json({ error: 'الأوردر غير موجود' });
        }

        const existingOpen = await RiderDispute.findOne({
            orderId: order._id,
            reportedByRole: 'customer',
            status: 'open'
        });
        if (existingOpen) {
            return res.status(409).json({ error: 'تم إرسال بلاغ مفتوح بالفعل لهذا الأوردر وجاري مراجعته من الإدارة' });
        }

        const dispute = await RiderDispute.create({
            orderId: order._id,
            orderCode: order.orderCode,
            city: order.city || 'aswan',
            reportedByRole: 'customer',
            reporterName: req.riderCustomer.name,
            reporterPhone: req.riderCustomer.phone,
            type: type === 'complaint' ? 'complaint' : 'cancel_request',
            reason: String(reason).trim()
        });

        return res.status(201).json({ message: 'تم إرسال طلبك للإدارة بنجاح وسيتم التواصل معك فوراً', dispute });
    } catch (error) {
        console.error('customerCreateDispute Error:', error);
        return res.status(500).json({ error: 'تعذر إرسال البلاغ' });
    }
};

export const riderCreateDispute = async (req, res) => {
    try {
        const { orderId, type = 'cancel_request', reason } = req.body || {};
        if (!orderId || !String(reason || '').trim()) {
            return res.status(400).json({ error: 'رقم الأوردر وسبب البلاغ مطلوبان' });
        }

        const order = await DeliveryOrder.findOne({ _id: orderId, riderId: req.rider._id });
        if (!order) {
            return res.status(404).json({ error: 'الأوردر غير موجود أو غير مسند إليك' });
        }

        const existingOpen = await RiderDispute.findOne({
            orderId: order._id,
            reportedByRole: 'rider',
            status: 'open'
        });
        if (existingOpen) {
            return res.status(409).json({ error: 'تم إرسال بلاغ مفتوح بالفعل لهذا الأوردر وجاري مراجعته من الإدارة' });
        }

        const dispute = await RiderDispute.create({
            orderId: order._id,
            orderCode: order.orderCode,
            city: order.city || 'aswan',
            reportedByRole: 'rider',
            reporterName: req.rider.name,
            reporterPhone: req.rider.phone,
            type: type === 'complaint' ? 'complaint' : 'cancel_request',
            reason: String(reason).trim()
        });

        return res.status(201).json({ message: 'تم رفع البلاغ للإدارة بنجاح', dispute });
    } catch (error) {
        console.error('riderCreateDispute Error:', error);
        return res.status(500).json({ error: 'تعذر إرسال البلاغ' });
    }
};

export const adminResolveDispute = async (req, res) => {
    try {
        const { disputeId } = req.params;
        const { adminNote = '', cancelOrder = false } = req.body || {};

        const dispute = await RiderDispute.findByIdAndUpdate(
            disputeId,
            {
                $set: {
                    status: 'resolved',
                    adminNote: String(adminNote || '').trim(),
                    resolvedAt: new Date()
                }
            },
            { new: true }
        );
        if (!dispute) {
            return res.status(404).json({ error: 'البلاغ غير موجود' });
        }

        if (cancelOrder && dispute.orderId) {
            await DeliveryOrder.findByIdAndUpdate(dispute.orderId, {
                $set: {
                    status: 'cancelled',
                    cancelledAt: new Date(),
                    cancelReason: `إلغاء إداري بناءً على بلاغ (${dispute.orderCode})`
                }
            });
        }

        return res.status(200).json({ dispute });
    } catch (error) {
        console.error('adminResolveDispute Error:', error);
        return res.status(500).json({ error: 'تعذر تحديث البلاغ' });
    }
};

// ==========================================
// 5. محفظة الطيّار ومصاريف الموتوسيكل (Africa/Cairo)
// ==========================================
export const getRiderWallet = async (req, res) => {
    try {
        const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        const [deliveredOrders, expenses] = await Promise.all([
            DeliveryOrder.find({
                riderId: req.rider._id,
                status: 'delivered',
                deliveredAt: { $gte: since }
            }).select('deliveryFee deliveredAt orderCode').lean(),
            RiderExpense.find({
                riderId: req.rider._id,
                createdAt: { $gte: since }
            }).sort({ createdAt: -1 }).lean()
        ]);

        const todayKey = toCairoDayKey(new Date());
        const dayMap = new Map();

        const ensureDay = (key) => {
            if (!dayMap.has(key)) {
                dayMap.set(key, { dayKey: key, income: 0, expenses: 0, net: 0, ordersCount: 0 });
            }
            return dayMap.get(key);
        };

        ensureDay(todayKey);

        for (const o of deliveredOrders) {
            const key = toCairoDayKey(o.deliveredAt || new Date());
            const d = ensureDay(key);
            d.income += Number(o.deliveryFee || 0);
            d.ordersCount += 1;
        }

        for (const ex of expenses) {
            const key = ex.dayKey || toCairoDayKey(ex.createdAt || new Date());
            const d = ensureDay(key);
            d.expenses += Number(ex.amount || 0);
        }

        const dailyBreakdown = Array.from(dayMap.values())
            .map((d) => ({ ...d, net: d.income - d.expenses }))
            .sort((a, b) => b.dayKey.localeCompare(a.dayKey));

        const today = dailyBreakdown.find((d) => d.dayKey === todayKey) || {
            dayKey: todayKey,
            income: 0,
            expenses: 0,
            net: 0,
            ordersCount: 0
        };

        return res.status(200).json({
            today,
            dailyBreakdown,
            recentExpenses: expenses.slice(0, 30)
        });
    } catch (error) {
        console.error('getRiderWallet Error:', error);
        return res.status(500).json({ error: 'تعذر تحميل بيانات المحفظة' });
    }
};

export const addRiderExpense = async (req, res) => {
    try {
        const { category = 'fuel', amount, note = '' } = req.body || {};
        const numAmount = Number(amount);
        if (!Number.isFinite(numAmount) || numAmount <= 0) {
            return res.status(400).json({ error: 'يرجى إدخال قيمة مصروف صحيحة' });
        }

        const validCat = ['fuel', 'maintenance', 'oil', 'other'].includes(category) ? category : 'other';
        const expense = await RiderExpense.create({
            riderId: req.rider._id,
            category: validCat,
            amount: Math.round(numAmount),
            note: String(note || '').trim(),
            dayKey: toCairoDayKey(new Date())
        });

        return res.status(201).json({ expense });
    } catch (error) {
        console.error('addRiderExpense Error:', error);
        return res.status(500).json({ error: 'تعذر تسجيل المصروف' });
    }
};

export const deleteRiderExpense = async (req, res) => {
    try {
        const { expenseId } = req.params;
        await RiderExpense.findOneAndDelete({ _id: expenseId, riderId: req.rider._id });
        return res.status(200).json({ ok: true });
    } catch (error) {
        console.error('deleteRiderExpense Error:', error);
        return res.status(500).json({ error: 'تعذر حذف المصروف' });
    }
};

// ==========================================
// 6. نظام التقييمات المتبادل (العميل ⇄ الطيّار)
// ==========================================
export const customerRateRider = async (req, res) => {
    try {
        const { orderId } = req.params;
        const { stars, tags = [], comment = '' } = req.body || {};
        const numStars = Number(stars);
        if (!Number.isInteger(numStars) || numStars < 1 || numStars > 5) {
            return res.status(400).json({ error: 'التقييم يجب أن يكون من 1 إلى 5 نجوم' });
        }

        const updatedOrder = await DeliveryOrder.findOneAndUpdate(
            {
                _id: orderId,
                $or: [{ customerId: req.riderCustomer._id }, { customerPhone: req.riderCustomer.phone }],
                status: 'delivered',
                'customerRatingToRider.ratedAt': null
            },
            {
                $set: {
                    customerRatingToRider: {
                        stars: numStars,
                        tags: Array.isArray(tags) ? tags.slice(0, 5).map((t) => String(t).trim()) : [],
                        comment: String(comment || '').trim().slice(0, 250),
                        ratedAt: new Date()
                    }
                }
            },
            { new: true }
        );

        if (!updatedOrder) {
            return res.status(409).json({ error: 'تم تقييم هذا الأوردر بالفعل أو لم يكتمل توصيله بعد' });
        }

        if (updatedOrder.riderId) {
            const rider = await Rider.findByIdAndUpdate(
                updatedOrder.riderId,
                { $inc: { ratingSum: numStars, ratingCount: 1 } },
                { new: true }
            );
            if (rider && rider.ratingCount > 0) {
                rider.ratingAvg = Math.round((rider.ratingSum / rider.ratingCount) * 10) / 10;
                await rider.save();
            }
        }

        return res.status(200).json({ message: 'شكراً لتقييمك!', order: updatedOrder });
    } catch (error) {
        console.error('customerRateRider Error:', error);
        return res.status(500).json({ error: 'تعذر حفظ التقييم' });
    }
};

export const customerRateMerchant = async (req, res) => {
    try {
        const { orderId } = req.params;
        const { stars, comment = '' } = req.body || {};
        const numStars = Number(stars);
        if (!Number.isInteger(numStars) || numStars < 1 || numStars > 5) {
            return res.status(400).json({ error: 'التقييم يجب أن يكون من 1 إلى 5 نجوم' });
        }

        const updatedOrder = await DeliveryOrder.findOneAndUpdate(
            {
                _id: orderId,
                $or: [{ customerId: req.riderCustomer._id }, { customerPhone: req.riderCustomer.phone }],
                status: 'delivered',
                merchantId: { $ne: null },
                'customerRatingToMerchant.ratedAt': null
            },
            {
                $set: {
                    customerRatingToMerchant: {
                        stars: numStars,
                        comment: String(comment || '').trim().slice(0, 250),
                        ratedAt: new Date()
                    }
                }
            },
            { new: true }
        );

        if (!updatedOrder) {
            return res.status(409).json({ error: 'تم تقييم المطعم بالفعل أو لم يكتمل التوصيل بعد' });
        }

        const merchant = await RiderMerchant.findByIdAndUpdate(
            updatedOrder.merchantId,
            { $inc: { ratingSum: numStars, ratingCount: 1 } },
            { new: true }
        );
        if (merchant && merchant.ratingCount > 0) {
            merchant.ratingAvg = Math.round((merchant.ratingSum / merchant.ratingCount) * 10) / 10;
            await merchant.save();
        }

        return res.status(200).json({ message: 'شكراً لتقييمك للمطعم! ⭐', order: updatedOrder });
    } catch (error) {
        console.error('customerRateMerchant Error:', error);
        return res.status(500).json({ error: 'تعذر حفظ تقييم المطعم' });
    }
};

export const riderRateCustomer = async (req, res) => {
    try {
        const { orderId } = req.params;
        const { stars, comment = '' } = req.body || {};
        const numStars = Number(stars);
        if (!Number.isInteger(numStars) || numStars < 1 || numStars > 5) {
            return res.status(400).json({ error: 'التقييم يجب أن يكون من 1 إلى 5 نجوم' });
        }

        const updatedOrder = await DeliveryOrder.findOneAndUpdate(
            {
                _id: orderId,
                riderId: req.rider._id,
                status: 'delivered',
                'riderRatingToCustomer.ratedAt': null
            },
            {
                $set: {
                    riderRatingToCustomer: {
                        stars: numStars,
                        comment: String(comment || '').trim().slice(0, 250),
                        ratedAt: new Date()
                    }
                }
            },
            { new: true }
        );

        if (!updatedOrder) {
            return res.status(409).json({ error: 'تم تقييم العميل بالفعل أو لم يكتمل التوصيل بعد' });
        }

        const customerFilter = updatedOrder.customerId
            ? { _id: updatedOrder.customerId }
            : { phone: updatedOrder.customerPhone };

        const customer = await RiderCustomer.findOneAndUpdate(
            customerFilter,
            { $inc: { ratingSum: numStars, ratingCount: 1 } },
            { new: true }
        );
        if (customer && customer.ratingCount > 0) {
            customer.ratingAvg = Math.round((customer.ratingSum / customer.ratingCount) * 10) / 10;
            await customer.save();
        }

        return res.status(200).json({ message: 'تم حفظ تقييم العميل بنجاح', order: updatedOrder });
    } catch (error) {
        console.error('riderRateCustomer Error:', error);
        return res.status(500).json({ error: 'تعذر حفظ تقييم العميل' });
    }
};

// ==========================================
// 7. دليل المطاعم والمحلات وشاشة المطعم (/riders/merchant)
// ==========================================
const signRiderMerchantToken = (merchant) =>
    jwt.sign(
        { type: 'RIDER_MERCHANT', merchantId: String(merchant._id), city: merchant.city },
        process.env.JWT_SECRET,
        { expiresIn: '60d' }
    );

const countFreeOnlineRiders = async (city = 'aswan') => {
    const normalizedCity = String(city || 'aswan').toLowerCase().trim();
    const busyRiderIds = await DeliveryOrder.distinct('riderId', {
        city: normalizedCity,
        status: { $in: ['accepted', 'picked_up'] },
        riderId: { $ne: null }
    });
    const freeCount = await Rider.countDocuments({
        city: normalizedCity,
        status: 'active',
        isOnline: true,
        _id: { $nin: busyRiderIds },
        $or: [
            { lastSeenAt: { $gte: new Date(Date.now() - 5 * 60 * 1000) } },
            { fcmToken: { $type: 'string', $ne: '' }, lastSeenAt: { $gte: new Date(Date.now() - 6 * 60 * 60 * 1000) } }
        ]
    });
    const pendingPrepCount = await DeliveryOrder.countDocuments({
        city: normalizedCity,
        status: 'pending',
        riderId: null,
        merchantStatus: 'preparing'
    });
    return Math.max(0, freeCount - pendingPrepCount);
};

const sendTelegramAlert = (text) => {
    const botToken = process.env.TELEGRAM_ALERT_BOT_TOKEN;
    const chatId = process.env.TELEGRAM_ALERT_CHAT_ID;
    if (!botToken || !chatId) return;
    fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' })
    }).catch(() => {});
};

const expireStaleMerchantOrders = async () => {
    const cutoff = new Date(Date.now() - 7 * 60 * 1000);
    const stalePending = await DeliveryOrder.find({
        status: 'pending',
        merchantStatus: 'pending_merchant',
        createdAt: { $lte: cutoff }
    }).select('_id merchantId').lean().catch(() => []);

    if (stalePending.length > 0) {
        const staleIds = stalePending.map((o) => o._id);
        await DeliveryOrder.updateMany(
            { _id: { $in: staleIds }, status: 'pending', merchantStatus: 'pending_merchant' },
            {
                $set: {
                    status: 'cancelled',
                    merchantStatus: 'rejected',
                    cancelledAt: new Date(),
                    cancelReason: 'المطعم مشغول حالياً — انتهت مهلة التأكيد (7 دقائق)'
                }
            }
        ).catch(() => {});

        // Auto-Pause: إيقاف استقبال الطلبات مؤقتاً للمطاعم التي لم ترد خلال 7 دقائق
        const merchantIds = Array.from(new Set(stalePending.map((o) => String(o.merchantId || '')).filter(Boolean)));
        if (merchantIds.length > 0) {
            const pausedMerchants = await RiderMerchant.find({ _id: { $in: merchantIds }, isOpen: true })
                .select('_id name phone')
                .lean()
                .catch(() => []);
            if (pausedMerchants.length > 0) {
                await RiderMerchant.updateMany(
                    { _id: { $in: pausedMerchants.map((m) => m._id) } },
                    { $set: { isOpen: false, shiftEndsAt: null } }
                ).catch(() => {});
                for (const m of pausedMerchants) {
                    const waPhone = toWhatsAppEgyptNumber(m.phone);
                    if (waPhone) {
                        sendWhatsAppReply(
                            waPhone,
                            `⚠️ تم إيقاف استقبال طلبات «${m.name}» مؤقتاً لعدم الرد على آخر طلب خلال 7 دقائق.\nابعت كلمة «جاهز» في أي وقت لإعادة الفتح فوراً.`
                        ).catch(() => {});
                    }
                }
            }
        }
    }

    // إلغاء تلقائي لطلبات الدفع المسبق التي لم يُرفع إثباتها خلال 10 دقائق من موافقة المطعم
    const payCutoff = new Date(Date.now() - 10 * 60 * 1000);
    await DeliveryOrder.updateMany(
        {
            status: 'pending',
            merchantStatus: 'awaiting_payment',
            paymentRequestedAt: { $lte: payCutoff }
        },
        {
            $set: {
                status: 'cancelled',
                merchantStatus: 'rejected',
                cancelledAt: new Date(),
                cancelReason: 'انتهت مهلة التحويل المسبق (10 دقائق)'
            }
        }
    ).catch(() => {});

    // إشعار طوارئ على تليجرام لأي أوردر مطعم جاهز ومعلق > 5 دقائق بدون كابتن (مرة واحدة فقط)
    const stuckCutoff = new Date(Date.now() - 5 * 60 * 1000);
    const stuckOrders = await DeliveryOrder.find({
        status: 'pending',
        riderId: null,
        merchantStatus: 'ready',
        stuckAlertSentAt: null,
        dispatchAt: { $lte: stuckCutoff }
    }).limit(5);
    for (const o of stuckOrders) {
        o.stuckAlertSentAt = new Date();
        await o.save().catch(() => {});
        sendTelegramAlert(
            `🚨 <b>تنبيه طوارئ SARH Go</b>\n` +
            `أوردر مطعم جاهز ومعلق > 5 دقائق بدون كابتن!\n` +
            `• الكود: <code>${o.orderCode}</code>\n` +
            `• المطعم: ${o.merchantName || 'مطعم'}\n` +
            `• التوصيل: ${o.deliveryFee} ج.م | العميل: ${o.customerPhone}`
        );
    }
};

export const publicGetMerchants = async (req, res) => {
    try {
        const city = String(req.query.city || 'aswan').toLowerCase().trim();
        const [merchants, freeOnlineRiders] = await Promise.all([
            RiderMerchant.find({ city, isActive: true })
                .select('-pinHash')
                .sort({ isOpen: -1, createdAt: -1 })
                .lean(),
            countFreeOnlineRiders(city)
        ]);
        const nowMs = Date.now();
        const normalizedMerchants = merchants.map((m) => {
            const shiftExpired = Boolean(m.shiftEndsAt && new Date(m.shiftEndsAt).getTime() <= nowMs);
            return { ...m, isOpen: Boolean(m.isOpen && !shiftExpired) };
        });
        const inOperatingWindow = isWithinOperatingWindow();
        return res.status(200).json({ merchants: normalizedMerchants, freeOnlineRiders, inOperatingWindow });
    } catch (error) {
        console.error('publicGetMerchants Error:', error);
        return res.status(500).json({ error: 'تعذر تحميل قائمة المطاعم والمحلات' });
    }
};

export const customerCreateMerchantOrder = async (req, res) => {
    try {
        const {
            merchantId,
            items = [],
            freeTextOrder = '',
            dropoffAddress,
            dropoffCoords,
            notes = '',
            deliveryFee,
            paymentMethod = 'cash_on_delivery',
            paymentReference = '',
            paymentProofImage = ''
        } = req.body || {};

        if (!merchantId || !dropoffAddress) {
            return res.status(400).json({ error: 'المطعم وعنوان التوصيل مطلوبان' });
        }

        const merchant = await RiderMerchant.findById(merchantId);
        if (!merchant || !merchant.isActive || !merchant.isOpen) {
            return res.status(400).json({ error: 'عذراً، هذا المحل مغلق حالياً' });
        }

        const cfg = await getOrCreateCityConfig(merchant.city || 'aswan');
        if (
            req.riderCustomer.status === 'blocked' ||
            (Array.isArray(cfg.blockedPhones) && cfg.blockedPhones.includes(req.riderCustomer.phone))
        ) {
            return res.status(403).json({ error: 'عذراً، هذا الحساب محظور من إرسال الطلبات.' });
        }

        // تسعير الأصناف من الداتابيز فقط + التحقق من التوفر (isAvailable)
        const menuMap = new Map(
            (merchant.menu || []).map((m) => [String(m.name || '').trim().toLowerCase(), m])
        );
        const cleanItems = [];
        if (Array.isArray(items)) {
            for (const raw of items) {
                if (!raw || !raw.name || Number(raw.qty) <= 0) continue;
                const key = String(raw.name).trim().toLowerCase();
                const dbItem = menuMap.get(key);
                if (!dbItem) {
                    return res.status(400).json({ error: `الصنف «${raw.name}» غير موجود في منيو المطعم` });
                }
                if (dbItem.isAvailable === false) {
                    return res.status(400).json({ error: `عذراً، الصنف «${dbItem.name}» غير متاح حالياً (خلصان)` });
                }
                cleanItems.push({
                    name: dbItem.name,
                    price: Math.max(0, Number(dbItem.price) || 0),
                    qty: Math.max(1, Math.min(50, Math.floor(Number(raw.qty) || 1)))
                });
            }
        }

        const cleanFreeText = String(freeTextOrder || '').trim();
        if (cleanItems.length === 0 && !cleanFreeText) {
            return res.status(400).json({ error: 'اختر صنفاً من المنيو أو اكتب طلبك' });
        }

        const itemsTotal = cleanItems.reduce((sum, i) => sum + i.price * i.qty, 0);
        const cleanPayMethod = paymentMethod === 'prepaid' ? 'prepaid' : 'cash_on_delivery';
        const cleanPayRef = String(paymentReference || '').trim();
        const rawProof = String(paymentProofImage || '').trim();
        let cleanProofImage = '';
        if (rawProof) {
            if (!/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(rawProof) || rawProof.length > 350000) {
                return res.status(400).json({ error: 'صورة إثبات التحويل غير صالحة أو حجمها كبير جداً' });
            }
            cleanProofImage = rawProof;
        }
        const hasMerchantOnlinePay = Boolean(merchant.instapayHandle || merchant.walletPhone);
        // في دورة «الموافقة أولاً ثم التحويل»: لا نطلب إثبات التحويل عند إنشاء الطلب — يُرفع بعد موافقة المطعم (awaiting_payment)

        // قاعدة الأمان فوق 300 ج.م: للعميل الجديد (< 2 أوردر مكتمل) أو التقييم المنخفض (< 3.5)
        if (itemsTotal > 300) {
            const completedCount = await DeliveryOrder.countDocuments({
                $or: [{ customerId: req.riderCustomer._id }, { customerPhone: req.riderCustomer.phone }],
                status: 'delivered'
            });
            const isLowRated = (req.riderCustomer.ratingCount || 0) > 0 && (req.riderCustomer.ratingAvg ?? 5) < 3.5;
            const requiresPrepaid = completedCount < 2 || isLowRated;
            if (requiresPrepaid && cleanPayMethod !== 'prepaid') {
                if (hasMerchantOnlinePay) {
                    return res.status(400).json({
                        code: 'PREPAID_REQUIRED',
                        error: 'الطلبات فوق 300 ج.م للعميل الجديد أو التقييم المنخفض تتطلب الدفع المسبق عبر InstaPay أو المحفظة الإلكترونية للمطعم.'
                    });
                }
                return res.status(400).json({
                    error: 'الحد الأقصى للدفع كاش فوق 300 ج.م للعميل الجديد يتطلب وسيلة دفع مسبق للمطعم (اطلب بحد أقصى 300 ج.م أو اختر مطعماً يدعم InstaPay).'
                });
            }
        }

        // خط الدفاع #1 (Zero-Rider Guard): منع الطلب خارج نافذة التشغيل لو مفيش كابتن متاح، والسماح مع تنبيه عاجل داخل نافذة التشغيل (12 ظهراً – 2 صباحاً)
        const freeOnlineRiders = await countFreeOnlineRiders(merchant.city || 'aswan');
        const inOperatingWindow = isWithinOperatingWindow();
        if (freeOnlineRiders <= 0 && !inOperatingWindow) {
            return res.status(503).json({
                code: 'NO_RIDERS_AVAILABLE',
                error: 'كل الكباتن في مشاوير حالياً — جرّب بعد دقائق قليلة.'
            });
        }
        if (freeOnlineRiders <= 0 && inOperatingWindow) {
            sendTelegramAlert(
                `🚨 <b>طلب جديد بدون Heartbeat كابتن نشط (داخل نافذة التشغيل)</b>\n` +
                `• المطعم: ${merchant.name}\n` +
                `• العميل: ${req.riderCustomer.name || 'عميل'} (${req.riderCustomer.phone})\n` +
                `• قيمة الأصناف: ${itemsTotal} ج.م\n` +
                `• يرجى التأكد من توفر كابتن أونلاين فوراً!`
            );
        }

        const estimate = await computeFareEstimate(cfg, merchant.coords, dropoffCoords);
        const finalFee = Math.max(estimate.minDeliveryFee, Number(deliveryFee || estimate.minDeliveryFee));

        const order = await DeliveryOrder.create({
            city: merchant.city || 'aswan',
            zone: 'مركز أسوان (من صحاري لحد دراو)',
            requesterType: 'customer',
            serviceType: 'delivery',
            merchantId: merchant._id,
            merchantName: merchant.name,
            items: cleanItems,
            freeTextOrder: cleanFreeText,
            merchantStatus: 'pending_merchant',
            pickupAddress: `${merchant.name} — ${merchant.address}`,
            pickupCoords: merchant.coords,
            pickupMapsUrl: merchant.coords?.lat ? `https://www.google.com/maps?q=${merchant.coords.lat},${merchant.coords.lng}` : '',
            dropoffAddress: String(dropoffAddress).trim(),
            dropoffCoords: dropoffCoords?.lat ? { lat: Number(dropoffCoords.lat), lng: Number(dropoffCoords.lng) } : { lat: null, lng: null },
            dropoffMapsUrl: dropoffCoords?.lat ? `https://www.google.com/maps?q=${dropoffCoords.lat},${dropoffCoords.lng}` : '',
            customerId: req.riderCustomer._id,
            customerName: req.riderCustomer.name,
            customerPhone: req.riderCustomer.phone,
            notes: String(notes || '').trim(),
            distanceKm: estimate.distanceKm,
            minDeliveryFee: estimate.minDeliveryFee,
            orderAmount: itemsTotal,
            deliveryFee: Math.round(finalFee),
            platformFee: Math.max(0, Number(cfg.defaultPlatformFee || 0)),
            paymentMethod: cleanPayMethod,
            paymentReference: cleanPayMethod === 'prepaid' ? cleanPayRef : '',
            paymentProofImage: cleanPayMethod === 'prepaid' ? cleanProofImage : ''
        });

        sendMerchantNewOrderWhatsApp(merchant, order).catch(() => {});
        if (merchant.fcmToken) {
            const shortId = String(order._id).slice(-4).toUpperCase();
            sendPushToMerchantToken({
                merchantId: merchant._id,
                fcmToken: merchant.fcmToken,
                title: `📞 طلب جديد #${shortId} — ${itemsTotal} ج.م`,
                body: `${req.riderCustomer.name}: ${String(dropoffAddress).trim()}`,
                data: { type: 'merchant_new_order', orderId: String(order._id) }
            }).catch(() => {});
        }

        return res.status(201).json({
            message: `تم إرسال طلبك إلى «${merchant.name}» وبانتظار تأكيده!`,
            order
        });
    } catch (error) {
        console.error('customerCreateMerchantOrder Error:', error);
        return res.status(500).json({ error: 'تعذر إرسال الطلب للمطعم' });
    }
};

export const merchantRequestRider = async (req, res) => {
    try {
        const merchant = req.riderMerchant;
        const { customerName, customerPhone, dropoffAddress, dropoffCoords, orderAmount = 0, deliveryFee = 30, notes = '' } = req.body || {};
        const cleanDropoff = String(dropoffAddress || '').trim();
        const cleanPhone = normalizePhone(customerPhone || '');
        if (!cleanDropoff || !cleanPhone) {
            return res.status(400).json({ error: 'عنوان العميل ورقم موبايله مطلوبان لطلب طيّار' });
        }

        const cfg = await getOrCreateConfig(merchant.city || 'aswan');
        const estimate = await computeFareEstimate(cfg, merchant.coords, dropoffCoords);
        const minFee = Math.max(30, Number(estimate.minDeliveryFee || cfg.minDeliveryFee || 30));
        const finalFee = Math.max(minFee, Math.round(Number(deliveryFee) || minFee));
        const finalOrderAmt = Math.max(0, Math.round(Number(orderAmount) || 0));

        const order = await DeliveryOrder.create({
            city: merchant.city || 'aswan',
            zone: 'مركز أسوان (من صحاري لحد دراو)',
            requesterType: 'merchant',
            serviceType: 'delivery',
            merchantId: merchant._id,
            merchantName: merchant.name,
            merchantStatus: 'ready',
            dispatchAt: new Date(),
            pickupAddress: `${merchant.name} — ${merchant.address}`,
            pickupCoords: merchant.coords,
            pickupMapsUrl: merchant.coords?.lat ? `https://www.google.com/maps?q=${merchant.coords.lat},${merchant.coords.lng}` : '',
            dropoffAddress: cleanDropoff,
            dropoffCoords: dropoffCoords?.lat ? { lat: Number(dropoffCoords.lat), lng: Number(dropoffCoords.lng) } : { lat: null, lng: null },
            dropoffMapsUrl: dropoffCoords?.lat ? `https://www.google.com/maps?q=${dropoffCoords.lat},${dropoffCoords.lng}` : '',
            customerName: String(customerName || 'عميل المطعم').trim(),
            customerPhone: cleanPhone,
            notes: String(notes || '').trim(),
            distanceKm: estimate.distanceKm || 0,
            minDeliveryFee: minFee,
            orderAmount: finalOrderAmt,
            deliveryFee: finalFee,
            platformFee: Math.max(0, Number(cfg.defaultPlatformFee || 0)),
            paymentMethod: 'cash_on_delivery'
        });

        void notifyAvailableRiders({
            city: order.city,
            title: `🏍️ أوردر توصيل جاهز من ${merchant.name} — ${order.deliveryFee} ج.م`,
            body: `${order.pickupAddress} ← ${order.dropoffAddress}`,
            data: {
                type: 'merchant_ready',
                orderId: String(order._id),
                orderCode: order.orderCode,
                deliveryFee: String(order.deliveryFee)
            }
        });

        return res.status(201).json({
            message: 'تم إرسال طلب الطيّار فوراً لكل كباتن أسوان! 🏍️',
            order
        });
    } catch (error) {
        console.error('merchantRequestRider Error:', error);
        return res.status(500).json({ error: 'تعذر إرسال طلب الطيّار' });
    }
};

export const merchantUpdateFcmToken = async (req, res) => {
    try {
        const fcmToken = String(req.body?.fcmToken || '').trim();
        await RiderMerchant.updateOne(
            { _id: req.riderMerchant._id },
            { $set: { fcmToken: fcmToken || null } }
        );
        return res.status(200).json({ ok: true, hasToken: Boolean(fcmToken) });
    } catch (error) {
        console.error('merchantUpdateFcmToken Error:', error);
        return res.status(500).json({ error: 'تعذر حفظ رمز الإشعارات' });
    }
};

export const loginRiderMerchant = async (req, res) => {
    try {
        const { phone, pin } = req.body || {};
        const cleanPhone = normalizePhone(phone);
        const cleanPin = String(pin || '').trim();
        const merchant = await RiderMerchant.findOne({ phone: cleanPhone });
        if (!merchant || !merchant.isActive) {
            return res.status(401).json({ error: 'رقم الموبايل أو الـ PIN غير صحيح' });
        }
        const valid = await bcrypt.compare(cleanPin, merchant.pinHash);
        if (!valid) {
            return res.status(401).json({ error: 'رقم الموبايل أو الـ PIN غير صحيح' });
        }
        return res.status(200).json({
            token: signRiderMerchantToken(merchant),
            merchant: {
                _id: merchant._id,
                name: merchant.name,
                category: merchant.category,
                phone: merchant.phone,
                address: merchant.address,
                isOpen: merchant.isOpen,
                instapayHandle: merchant.instapayHandle || '',
                walletPhone: merchant.walletPhone || '',
                menu: merchant.menu
            }
        });
    } catch (error) {
        console.error('loginRiderMerchant Error:', error);
        return res.status(500).json({ error: 'تعذر تسجيل الدخول' });
    }
};

export const getMerchantOrders = async (req, res) => {
    try {
        await expireStaleMerchantOrders();
        const [orders, freeOnlineRiders] = await Promise.all([
            DeliveryOrder.find({ merchantId: req.riderMerchant._id })
                .populate('riderId', 'name phone')
                .sort({ createdAt: -1 })
                .limit(50)
                .lean(),
            countFreeOnlineRiders(req.riderMerchant.city || 'aswan')
        ]);
        return res.status(200).json({ merchant: req.riderMerchant, orders, freeOnlineRiders });
    } catch (error) {
        console.error('getMerchantOrders Error:', error);
        return res.status(500).json({ error: 'تعذر تحميل طلبات المحل' });
    }
};

export const customerSubmitPaymentProof = async (req, res) => {
    try {
        const { orderId } = req.params;
        const { paymentReference = '', paymentProofImage = '' } = req.body || {};
        const cleanRef = String(paymentReference || '').trim();
        const rawProof = String(paymentProofImage || '').trim();
        let cleanProof = '';
        if (rawProof) {
            if (!/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(rawProof) || rawProof.length > 350000) {
                return res.status(400).json({ error: 'صورة إثبات التحويل غير صالحة أو حجمها كبير جداً' });
            }
            cleanProof = rawProof;
        }
        if (!cleanRef && !cleanProof) {
            return res.status(400).json({ error: 'يرجى رفع سكرين شوت التحويل أو إدخال رقم المرجع' });
        }

        const order = await DeliveryOrder.findOne({
            _id: orderId,
            $or: [{ customerId: req.riderCustomer._id }, { customerPhone: req.riderCustomer.phone }],
            status: 'pending',
            merchantStatus: 'awaiting_payment'
        });
        if (!order) {
            return res.status(404).json({ error: 'الطلب غير موجود أو لم يعد بانتظار التحويل' });
        }

        order.paymentReference = cleanRef;
        order.paymentProofImage = cleanProof;
        order.merchantStatus = 'payment_submitted';
        await order.save();

        return res.status(200).json({
            message: 'تم إرسال إثبات التحويل للمطعم — سيبدأ التجهيز فور المراجعة ✅',
            order
        });
    } catch (error) {
        console.error('customerSubmitPaymentProof Error:', error);
        return res.status(500).json({ error: 'تعذر إرسال إثبات التحويل' });
    }
};

export const merchantOrderAction = async (req, res) => {
    try {
        const { orderId } = req.params;
        const { action, prepMinutes = 15, reason = '', note = '', proposedOrderAmount } = req.body || {};
        const order = await DeliveryOrder.findOne({ _id: orderId, merchantId: req.riderMerchant._id });
        if (!order) return res.status(404).json({ error: 'الطلب غير موجود' });

        if (action === 'accept_prepare') {
            const mins = Math.max(5, Math.min(60, Number(prepMinutes) || 15));
            order.merchantStatus = 'preparing';
            order.prepMinutes = mins;
            // ينزل للطيّارين أوتوماتيك قبل انتهاء التجهيز بـ 5 دقايق
            order.dispatchAt = new Date(Date.now() + Math.max(0, mins - 5) * 60 * 1000);
        } else if (action === 'request_payment') {
            const mins = Math.max(5, Math.min(60, Number(prepMinutes) || 15));
            order.merchantStatus = 'awaiting_payment';
            order.prepMinutes = mins;
            order.paymentRequestedAt = new Date();
        } else if (action === 'confirm_payment_prepare') {
            const mins = Math.max(5, Math.min(60, Number(prepMinutes || order.prepMinutes) || 15));
            order.merchantStatus = 'preparing';
            order.prepMinutes = mins;
            order.dispatchAt = new Date(Date.now() + Math.max(0, mins - 5) * 60 * 1000);
        } else if (action === 'ready_for_rider' || action === 'accept_and_dispatch') {
            order.merchantStatus = 'ready';
            order.dispatchAt = new Date();
        } else if (action === 'self_deliver') {
            if (order.riderId) {
                return res.status(409).json({ error: 'تم قبول الطلب من كابتن بالفعل' });
            }
            const dispatchedTime = order.dispatchAt ? new Date(order.dispatchAt).getTime() : 0;
            const elapsedMins = dispatchedTime ? (Date.now() - dispatchedTime) / 60000 : 0;
            if (!dispatchedTime || elapsedMins < 10) {
                const rem = Math.max(1, Math.ceil(10 - elapsedMins));
                return res.status(400).json({ error: `خيار دليفري المطعم يفتح بعد ${rem} دقيقة من عرض الطلب على كباتن صَرْح بدون قبول` });
            }
            order.merchantStatus = 'ready';
            order.status = 'picked_up';
            order.selfDeliveredByMerchant = true;
            order.pickedUpAt = new Date();
        } else if (action === 'self_delivered') {
            if (!order.selfDeliveredByMerchant) {
                return res.status(400).json({ error: 'هذا الطلب ليس قيد التوصيل بدليفري المطعم' });
            }
            order.status = 'delivered';
            order.deliveredAt = new Date();
        } else if (action === 'propose_change') {
            const cleanNote = String(note || '').trim().slice(0, 300);
            const hasNewAmount = proposedOrderAmount !== undefined && proposedOrderAmount !== null && proposedOrderAmount !== '';
            const numAmount = hasNewAmount ? Number(proposedOrderAmount) : null;
            if (hasNewAmount && (!Number.isFinite(numAmount) || numAmount < 0 || numAmount > 20000)) {
                return res.status(400).json({ error: 'السعر المقترح غير صالح' });
            }
            if (!cleanNote && !hasNewAmount) {
                return res.status(400).json({ error: 'يرجى كتابة السعر الجديد أو ملاحظة للعميل' });
            }
            order.merchantStatus = 'awaiting_customer_approval';
            order.merchantProposalNote = cleanNote;
            order.proposedOrderAmount = hasNewAmount ? Math.round(numAmount) : order.orderAmount;
            order.prepMinutes = Math.max(5, Math.min(60, Number(prepMinutes) || 15));
        } else if (action === 'reject') {
            const cleanReason = String(reason || '').trim().slice(0, 200);
            order.merchantStatus = 'rejected';
            order.status = 'cancelled';
            order.cancelledAt = new Date();
            order.merchantRejectionReason = cleanReason;
            order.cancelReason = cleanReason
                ? `اعتذر مطعم ${req.riderMerchant.name}: ${cleanReason}`
                : `اعتذر مطعم ${req.riderMerchant.name} عن تنفيذ الطلب`;
        } else {
            return res.status(400).json({ error: 'إجراء غير صالح' });
        }

        await order.save();

        if (action === 'accept' || action === 'accept_and_dispatch' || action === 'ready_for_rider') {
            void notifyCustomerOrderWhatsApp(order, 'preparing');
        } else if (action === 'propose_change') {
            void notifyCustomerOrderWhatsApp(order, 'propose_change');
        } else if (action === 'reject') {
            void notifyCustomerOrderWhatsApp(order, 'rejected', { reason: order.merchantRejectionReason });
        } else if (action === 'self_deliver') {
            void notifyCustomerOrderWhatsApp(order, 'picked_up', { rider: { name: `دليفري ${req.riderMerchant?.name || 'المطعم'}` } });
        } else if (action === 'self_delivered') {
            void notifyCustomerOrderWhatsApp(order, 'delivered');
        }

        if ((action === 'ready_for_rider' || action === 'accept_and_dispatch') && order.status === 'pending' && !order.riderId) {
            void notifyAvailableRiders({
                city: order.city,
                title: `✅ أوردر مطعم جاهز للاستلام — ${order.deliveryFee} ج.م`,
                body: `${order.merchantName || req.riderMerchant?.name || 'مطعم'}: ${order.pickupAddress} ← ${order.dropoffAddress}`,
                data: {
                    type: 'merchant_ready',
                    orderId: String(order._id),
                    orderCode: order.orderCode,
                    deliveryFee: String(order.deliveryFee)
                }
            });
        }

        return res.status(200).json({ order });
    } catch (error) {
        console.error('merchantOrderAction Error:', error);
        return res.status(500).json({ error: 'تعذر تحديث حالة الطلب' });
    }
};

export const customerRespondProposal = async (req, res) => {
    try {
        const { orderId } = req.params;
        const { decision, items, freeTextOrder } = req.body || {};
        const order = await DeliveryOrder.findOne({ _id: orderId, customerId: req.riderCustomer._id });
        if (!order) return res.status(404).json({ error: 'الطلب غير موجود' });
        if (order.merchantStatus !== 'awaiting_customer_approval') {
            return res.status(400).json({ error: 'لا يوجد تعديل بانتظار موافقتك حالياً' });
        }

        if (decision === 'cancel') {
            order.status = 'cancelled';
            order.cancelledAt = new Date();
            order.cancelReason = 'إلغاء العميل بعد مراجعة تعديل المطعم';
            await order.save();
            return res.status(200).json({ message: 'تم إلغاء الطلب بناءً على رغبتك', order });
        }

        if (decision === 'edit_items') {
            const merchant = await RiderMerchant.findById(order.merchantId);
            if (!merchant) return res.status(404).json({ error: 'المطعم غير موجود' });

            const menuMap = new Map();
            for (const mItem of merchant.menu || []) {
                menuMap.set(String(mItem.name || '').trim().toLowerCase(), mItem);
            }

            const rawItems = Array.isArray(items) ? items : [];
            const cleanItems = [];
            let newTotal = 0;
            for (const it of rawItems) {
                const key = String(it?.name || '').trim().toLowerCase();
                const qty = Math.max(0, Math.min(50, Math.round(Number(it?.qty) || 0)));
                if (!key || qty <= 0) continue;
                const dbItem = menuMap.get(key);
                if (!dbItem || dbItem.isAvailable === false) {
                    return res.status(400).json({ error: `الصنف «${it.name}» غير متاح حالياً في المنيو` });
                }
                const unitPrice = Math.max(0, Number(dbItem.price) || 0);
                cleanItems.push({ name: dbItem.name, price: unitPrice, qty });
                newTotal += unitPrice * qty;
            }
            const cleanFreeText = String(freeTextOrder ?? order.freeTextOrder ?? '').trim().slice(0, 400);
            if (cleanItems.length === 0 && !cleanFreeText) {
                return res.status(400).json({ error: 'يرجى اختيار صنف واحد على الأقل أو كتابة طلبك' });
            }

            order.items = cleanItems;
            order.freeTextOrder = cleanFreeText;
            order.orderAmount = Math.round(newTotal);
            order.proposedOrderAmount = null;
            order.merchantProposalNote = '';
            order.merchantStatus = 'pending_merchant';
            await order.save();

            sendMerchantNewOrderWhatsApp(merchant, order).catch(() => {});
            if (merchant.fcmToken) {
                const shortId = String(order._id).slice(-4).toUpperCase();
                sendPushToMerchantToken({
                    merchantId: merchant._id,
                    fcmToken: merchant.fcmToken,
                    title: `✏️ العميل عدّل الطلب #${shortId} — ${order.orderAmount} ج.م`,
                    body: `${order.customerName}: تم تعديل الأصناف وبانتظار موافقتك`,
                    data: { type: 'merchant_new_order', orderId: String(order._id) }
                }).catch(() => {});
            }

            return res.status(200).json({ message: 'تم إرسال طلبك المعدّل للمطعم بنجاح ✅', order });
        }

        if (decision === 'approve') {
            if (typeof order.proposedOrderAmount === 'number' && order.proposedOrderAmount >= 0) {
                order.orderAmount = order.proposedOrderAmount;
            }
            order.proposedOrderAmount = null;
            const mins = Math.max(5, Math.min(60, Number(order.prepMinutes) || 15));
            if (order.paymentMethod === 'prepaid') {
                order.merchantStatus = 'awaiting_payment';
                order.paymentRequestedAt = new Date();
            } else {
                order.merchantStatus = 'preparing';
                order.dispatchAt = new Date(Date.now() + Math.max(0, mins - 5) * 60 * 1000);
            }
            await order.save();
            return res.status(200).json({ message: 'تمت موافقتك وجارٍ تجهيز الطلب ✅', order });
        }

        return res.status(400).json({ error: 'قرار غير صالح' });
    } catch (error) {
        console.error('customerRespondProposal Error:', error);
        return res.status(500).json({ error: 'تعذر تنفيذ ردك على التعديل' });
    }
};

export const riderArrivedAtPickup = async (req, res) => {
    try {
        const { orderId } = req.params;
        const order = await DeliveryOrder.findOne({ _id: orderId, riderId: req.rider._id, status: 'accepted' });
        if (!order) return res.status(404).json({ error: 'الأوردر غير موجود أو غير مسند إليك' });

        if (!order.riderArrivedAt) {
            order.riderArrivedAt = new Date();
            await order.save();
        }
        return res.status(200).json({ order });
    } catch (error) {
        console.error('riderArrivedAtPickup Error:', error);
        return res.status(500).json({ error: 'تعذر تسجيل الوصول للمطعم' });
    }
};

export const riderReleaseMerchantDelay = async (req, res) => {
    try {
        const { orderId } = req.params;
        const order = await DeliveryOrder.findOne({ _id: orderId, riderId: req.rider._id, status: 'accepted' });
        if (!order) return res.status(404).json({ error: 'الأوردر غير موجود' });
        if (!order.riderArrivedAt) {
            return res.status(400).json({ error: 'اضغط «وصلت المطعم» أولاً لبدء عدّاد الانتظار' });
        }

        const elapsedMins = (Date.now() - new Date(order.riderArrivedAt).getTime()) / 60000;
        if (elapsedMins < 10) {
            return res.status(400).json({ error: `يتبقى ${Math.ceil(10 - elapsedMins)} دقيقة قبل تفعيل الاعتذار بدون ضرر` });
        }

        const merchantId = order.merchantId;
        order.status = 'pending';
        order.riderId = null;
        order.acceptedAt = null;
        order.riderArrivedAt = null;
        await order.save();

        if (merchantId) {
            await RiderMerchant.findByIdAndUpdate(merchantId, { $inc: { delayStrikes: 1 } });
        }

        return res.status(200).json({ message: 'تم الاعتذار عن الأوردر بدون أي ضرر على تقييمك وتم تسجيل التأخير على المطعم.' });
    } catch (error) {
        console.error('riderReleaseMerchantDelay Error:', error);
        return res.status(500).json({ error: 'تعذر تنفيذ الاعتذار' });
    }
};

export const merchantUpdateMenu = async (req, res) => {
    try {
        const menu = Array.isArray(req.body?.menu) ? req.body.menu : [];
        const cleanMenu = menu
            .filter((m) => m && m.name)
            .map((m) => ({
                name: String(m.name).trim(),
                price: Math.max(0, Number(m.price) || 0),
                category: String(m.category || 'عام').trim(),
                description: String(m.description || '').trim().slice(0, 240),
                imageUrl: String(m.imageUrl || '').trim(),
                isAvailable: m.isAvailable !== false
            }));
        const updated = await RiderMerchant.findByIdAndUpdate(
            req.riderMerchant._id,
            { $set: { menu: cleanMenu } },
            { new: true }
        ).select('-pinHash');
        return res.status(200).json({ merchant: updated });
    } catch (error) {
        console.error('merchantUpdateMenu Error:', error);
        return res.status(500).json({ error: 'تعذر حفظ المنيو' });
    }
};

export const merchantToggleOpen = async (req, res) => {
    try {
        const nextOpen = typeof req.body?.isOpen === 'boolean' ? req.body.isOpen : !req.riderMerchant.isOpen;
        const updated = await RiderMerchant.findByIdAndUpdate(
            req.riderMerchant._id,
            { $set: { isOpen: nextOpen } },
            { new: true }
        ).select('-pinHash');
        return res.status(200).json({ merchant: updated });
    } catch (error) {
        console.error('merchantToggleOpen Error:', error);
        return res.status(500).json({ error: 'تعذر تغيير حالة المحل' });
    }
};

export const merchantUpdatePayment = async (req, res) => {
    try {
        const instapayHandle = String(req.body?.instapayHandle || '').trim();
        const walletPhone = String(req.body?.walletPhone || '').trim();
        const updated = await RiderMerchant.findByIdAndUpdate(
            req.riderMerchant._id,
            { $set: { instapayHandle, walletPhone } },
            { new: true }
        ).select('-pinHash');
        return res.status(200).json({ message: 'تم حفظ بيانات الدفع المسبق بنجاح ✅', merchant: updated });
    } catch (error) {
        console.error('merchantUpdatePayment Error:', error);
        return res.status(500).json({ error: 'تعذر حفظ بيانات الدفع' });
    }
};

export const adminCreateMerchant = async (req, res) => {
    try {
        const { name, category = 'restaurant', phone, pin = '1234', address, coords, menu = [] } = req.body || {};
        const cleanPhone = normalizePhone(phone);
        if (!name || !cleanPhone || !address) {
            return res.status(400).json({ error: 'الاسم ورقم الموبايل والعنوان مطلوبون' });
        }
        const exists = await RiderMerchant.findOne({ phone: cleanPhone });
        if (exists) return res.status(409).json({ error: 'هذا الرقم مسجّل لمحل آخر بالفعل' });

        const pinHash = await bcrypt.hash(String(pin || '1234').trim(), 10);
        const merchant = await RiderMerchant.create({
            name: String(name).trim(),
            category,
            phone: cleanPhone,
            pinHash,
            city: 'aswan',
            address: String(address).trim(),
            coords: coords?.lat ? { lat: Number(coords.lat), lng: Number(coords.lng) } : { lat: 24.0889, lng: 32.8998 },
            menu: Array.isArray(menu) ? menu : []
        });
        return res.status(201).json({ merchant });
    } catch (error) {
        console.error('adminCreateMerchant Error:', error);
        return res.status(500).json({ error: 'تعذر إضافة المحل' });
    }
};

export const adminUpdateMerchant = async (req, res) => {
    try {
        const { merchantId } = req.params;
        const { name, category, phone, address, isActive, isOpen, coords, menu } = req.body || {};
        const merchant = await RiderMerchant.findById(merchantId);
        if (!merchant) return res.status(404).json({ error: 'المحل غير موجود' });

        if (name !== undefined && String(name).trim()) merchant.name = String(name).trim();
        if (category !== undefined && ['restaurant', 'pharmacy', 'supermarket', 'cafe'].includes(category)) {
            merchant.category = category;
        }
        if (phone !== undefined && String(phone).trim()) {
            const cleanPhone = normalizePhone(phone);
            if (cleanPhone && cleanPhone !== merchant.phone) {
                const exists = await RiderMerchant.findOne({ phone: cleanPhone, _id: { $ne: merchant._id } });
                if (exists) return res.status(409).json({ error: 'هذا الرقم مسجّل لمحل آخر بالفعل' });
                merchant.phone = cleanPhone;
            }
        }
        if (address !== undefined && String(address).trim()) merchant.address = String(address).trim();
        if (typeof isActive === 'boolean') merchant.isActive = isActive;
        if (typeof isOpen === 'boolean') merchant.isOpen = isOpen;
        if (coords?.lat && coords?.lng) {
            merchant.coords = { lat: Number(coords.lat), lng: Number(coords.lng) };
        }
        if (Array.isArray(menu)) {
            merchant.menu = menu
                .filter((it) => it && String(it.name || '').trim())
                .map((it) => ({
                    name: String(it.name).trim(),
                    price: Math.max(0, Number(it.price) || 0),
                    category: String(it.category || 'عام').trim(),
                    description: String(it.description || '').trim().slice(0, 240),
                    imageUrl: String(it.imageUrl || '').trim(),
                    isAvailable: it.isAvailable !== false
                }));
        }

        await merchant.save();
        return res.status(200).json({ merchant });
    } catch (error) {
        console.error('adminUpdateMerchant Error:', error);
        return res.status(500).json({ error: 'تعذر تعديل بيانات المحل' });
    }
};

export const customerUpdateFcmToken = async (req, res) => {
    try {
        const fcmToken = String(req.body?.fcmToken || '').trim();
        await RiderCustomer.updateOne(
            { _id: req.riderCustomer._id },
            { $set: { fcmToken: fcmToken || null } }
        );
        return res.status(200).json({ ok: true, hasToken: Boolean(fcmToken) });
    } catch (error) {
        console.error('customerUpdateFcmToken Error:', error);
        return res.status(500).json({ error: 'تعذر حفظ رمز الإشعارات' });
    }
};

export const publicGetVapidKey = (req, res) => {
    return res.status(200).json({ publicKey: getVapidPublicKey() });
};

export const customerUpdateWebPush = async (req, res) => {
    try {
        const sub = req.body?.subscription;
        if (!sub || !sub.endpoint || !sub.keys?.p256dh || !sub.keys?.auth) {
            return res.status(400).json({ error: 'بيانات اشتراك الإشعارات غير صالحة' });
        }
        await RiderCustomer.updateOne(
            { _id: req.riderCustomer._id },
            { $set: { webPushSubscription: sub } }
        );
        return res.status(200).json({ ok: true });
    } catch (error) {
        console.error('customerUpdateWebPush Error:', error);
        return res.status(500).json({ error: 'تعذر حفظ اشتراك الإشعارات' });
    }
};

export const adminBroadcastCustomerPush = async (req, res) => {
    try {
        const { title, body, city = 'aswan', merchantId = '', target = 'customers' } = req.body || {};
        const cleanTitle = String(title || '').trim().slice(0, 100);
        const cleanBody = String(body || '').trim().slice(0, 260);
        if (!cleanTitle || !cleanBody) {
            return res.status(400).json({ error: 'العنوان ونص الإشعار مطلوبان' });
        }

        if (target === 'riders') {
            const riders = await Rider.find({
                status: { $ne: 'blocked' },
                fcmToken: { $exists: true, $nin: [null, ''] }
            }).select('_id fcmToken').lean();

            const results = await Promise.allSettled(
                riders.map((r) =>
                    sendPushToRiderToken({
                        riderId: r._id,
                        fcmToken: r.fcmToken,
                        title: cleanTitle,
                        body: cleanBody,
                        data: { type: 'admin_broadcast' }
                    })
                )
            );
            const sent = results.filter((r) => r.status === 'fulfilled' && Boolean(r.value?.sent || r.value?.ok)).length;
            return res.status(200).json({
                message: `تم إرسال الإشعار إلى ${sent} من ${riders.length} كابتن ✅`,
                sent,
                attempted: riders.length,
                target: 'riders'
            });
        }

        const [fcmRes, webRes] = await Promise.all([
            broadcastPushToCustomers({
                city,
                title: cleanTitle,
                body: cleanBody,
                data: merchantId ? { merchantId: String(merchantId) } : {}
            }),
            broadcastWebPushToCustomers({
                city,
                title: cleanTitle,
                body: cleanBody,
                url: '/riders/order'
            })
        ]);
        const totalSent = (fcmRes.sent || 0) + (webRes.sent || 0);
        const totalAttempted = (fcmRes.attempted || 0) + (webRes.attempted || 0);
        return res.status(200).json({
            message: `تم إرسال الإشعار إلى ${totalSent} من ${totalAttempted} عميل ✅ (متصفح: ${webRes.sent} | تطبيق: ${fcmRes.sent})`,
            sent: totalSent,
            attempted: totalAttempted,
            fcm: fcmRes,
            webPush: webRes
        });
    } catch (error) {
        console.error('adminBroadcastCustomerPush Error:', error);
        return res.status(500).json({ error: 'تعذر إرسال الإشعار التسويقي' });
    }
};

export const adminRemindMerchantsOpen = async (req, res) => {
    try {
        const result = await sendDailyMerchantShiftReminders();
        return res.status(200).json({
            message: `تم إرسال التذكير لـ ${result.sent} من ${result.total} مطعم ✅`,
            ...result
        });
    } catch (error) {
        console.error('adminRemindMerchantsOpen Error:', error);
        return res.status(500).json({ error: 'تعذر إرسال التذكير للمطاعم' });
    }
};

export const adminDeleteMerchant = async (req, res) => {
    try {
        const { merchantId } = req.params;
        const deleted = await RiderMerchant.findByIdAndDelete(merchantId);
        if (!deleted) return res.status(404).json({ error: 'المحل غير موجود' });
        return res.status(200).json({ message: `تم حذف «${deleted.name}» بنجاح`, deletedId: merchantId });
    } catch (error) {
        console.error('adminDeleteMerchant Error:', error);
        return res.status(500).json({ error: 'تعذر حذف المحل' });
    }
};

export const adminUpdateConfig = async (req, res) => {
    try {
        const city = String(req.body?.city || 'aswan').toLowerCase().trim();
        const updates = {};
        if (['fixed_per_order', 'percentage', 'subscription'].includes(req.body?.pricingModel)) {
            updates.pricingModel = req.body.pricingModel;
        }
        if (req.body?.defaultPlatformFee !== undefined) {
            updates.defaultPlatformFee = Math.max(0, Number(req.body.defaultPlatformFee) || 0);
        }
        if (req.body?.defaultDeliveryFee !== undefined) {
            updates.defaultDeliveryFee = Math.max(0, Number(req.body.defaultDeliveryFee) || 0);
        }
        if (req.body?.pricePerKm !== undefined) {
            updates.pricePerKm = Math.max(1, Number(req.body.pricePerKm) || 10);
        }
        if (req.body?.minDeliveryFee !== undefined) {
            updates.minDeliveryFee = Math.max(5, Number(req.body.minDeliveryFee) || 30);
        }
        if (req.body?.roundStep !== undefined) {
            updates.roundStep = Math.max(1, Number(req.body.roundStep) || 5);
        }
        if (Array.isArray(req.body?.zoneSurcharges)) {
            updates.zoneSurcharges = req.body.zoneSurcharges;
        }
        if (typeof req.body?.allowAutoApprove === 'boolean') {
            updates.allowAutoApprove = req.body.allowAutoApprove;
        }

        const config = await RidersConfig.findOneAndUpdate(
            { city },
            { $set: updates },
            { new: true, upsert: true }
        );

        return res.status(200).json({ config });
    } catch (error) {
        console.error('adminUpdateConfig Error:', error);
        return res.status(500).json({ error: 'تعذر تحديث إعدادات المنصة' });
    }
};

export const adminReleaseOrder = async (req, res) => {
    try {
        const { orderId } = req.params;
        const order = await DeliveryOrder.findOne({ _id: orderId, status: 'accepted' });
        if (!order) {
            return res.status(404).json({ error: 'الأوردر غير موجود أو ليس في حالة مقبول (accepted)' });
        }
        order.status = 'pending';
        order.riderId = null;
        order.acceptedAt = null;
        order.riderArrivedAt = null;
        await order.save();
        return res.status(200).json({ message: 'تم فك الأوردر وإعادة طرحه لجميع الكباتن المتاحين ✅', order });
    } catch (error) {
        console.error('adminReleaseOrder Error:', error);
        return res.status(500).json({ error: 'تعذر فك الأوردر' });
    }
};

export const adminAssignOrder = async (req, res) => {
    try {
        const { orderId } = req.params;
        const { riderId } = req.body || {};
        if (!riderId) return res.status(400).json({ error: 'يرجى اختيار الكابتن أولاً' });

        const rider = await Rider.findOne({ _id: riderId, status: 'active' });
        if (!rider) return res.status(404).json({ error: 'الكابتن غير موجود أو غير مفعّل' });

        const order = await DeliveryOrder.findOneAndUpdate(
            { _id: orderId, status: 'pending', riderId: null },
            { $set: { status: 'accepted', riderId: rider._id, acceptedAt: new Date() } },
            { new: true }
        );
        if (!order) {
            return res.status(409).json({ error: 'تعذر التوجيه — الأوردر تم قبوله أو لم يعد متاحاً' });
        }
        return res.status(200).json({ message: `تم توجيه الأوردر مباشرة إلى الكابتن «${rider.name}» ✅`, order });
    } catch (error) {
        console.error('adminAssignOrder Error:', error);
        return res.status(500).json({ error: 'تعذر توجيه الأوردر' });
    }
};

export const adminResetPin = async (req, res) => {
    try {
        const { targetType, targetId, newPin } = req.body || {};
        const cleanPin = String(newPin || '').trim();
        if (!/^\d{4,6}$/.test(cleanPin)) {
            return res.status(400).json({ error: 'الرقم السري (PIN) يجب أن يتكون من 4 إلى 6 أرقام' });
        }
        const pinHash = await bcrypt.hash(cleanPin, 10);
        if (targetType === 'rider') {
            const updated = await Rider.findByIdAndUpdate(targetId, { $set: { pinHash } }, { new: true }).select('-pinHash');
            if (!updated) return res.status(404).json({ error: 'الكابتن غير موجود' });
            return res.status(200).json({ message: `تم تغيير PIN الكابتن «${updated.name}» بنجاح ✅` });
        }
        if (targetType === 'merchant') {
            const updated = await RiderMerchant.findByIdAndUpdate(targetId, { $set: { pinHash } }, { new: true }).select('-pinHash');
            if (!updated) return res.status(404).json({ error: 'المطعم/المحل غير موجود' });
            return res.status(200).json({ message: `تم تغيير PIN المحل «${updated.name}» بنجاح ✅` });
        }
        return res.status(400).json({ error: 'نوع الحساب غير صحيح (rider | merchant)' });
    } catch (error) {
        console.error('adminResetPin Error:', error);
        return res.status(500).json({ error: 'تعذر تغيير الرقم السري' });
    }
};

// ==========================================
// 8. ذكاء خريطة أسوان (تسجيل البحث + اقتراح/تصحيح الأماكن)
// ==========================================
const normalizePlaceKey = (txt) =>
    String(txt || '')
        .trim()
        .toLowerCase()
        .replace(/[\u064B-\u065F\u0670]/g, '')
        .replace(/[أإآ]/g, 'ا')
        .replace(/ة/g, 'ه')
        .replace(/ى/g, 'ي')
        .replace(/\s+/g, ' ');

export const publicGetApprovedPlaces = async (req, res) => {
    try {
        const city = String(req.query.city || 'aswan').toLowerCase().trim();
        const places = await RiderPlace.find({ city, status: 'approved', lat: { $ne: null }, lng: { $ne: null } })
            .select('name category lat lng')
            .sort({ createdAt: -1 })
            .limit(300)
            .lean();
        return res.status(200).json({ places });
    } catch (error) {
        console.error('publicGetApprovedPlaces Error:', error);
        return res.status(500).json({ error: 'تعذر تحميل الأماكن' });
    }
};

export const publicLogPlaceSearch = async (req, res) => {
    try {
        const city = String(req.body?.city || 'aswan').toLowerCase().trim();
        const rawQuery = String(req.body?.query || '').trim().slice(0, 80);
        const normalizedQuery = normalizePlaceKey(rawQuery);
        if (normalizedQuery.length < 2) return res.status(200).json({ ok: true });

        await PlaceSearchLog.findOneAndUpdate(
            { city, normalizedQuery },
            {
                $set: {
                    query: rawQuery,
                    foundInLocal: Boolean(req.body?.foundInLocal),
                    lastSearchedAt: new Date()
                },
                $inc: { hitsCount: 1 }
            },
            { upsert: true }
        );
        return res.status(200).json({ ok: true });
    } catch {
        return res.status(200).json({ ok: true });
    }
};

export const publicSuggestPlace = async (req, res) => {
    try {
        const {
            city = 'aswan',
            name,
            category = 'معلم',
            lat = null,
            lng = null,
            note = '',
            submittedByRole = 'customer',
            submittedByPhone = ''
        } = req.body || {};
        const cleanName = String(name || '').trim().slice(0, 100);
        if (cleanName.length < 2) {
            return res.status(400).json({ error: 'يرجى كتابة اسم المكان أو الشارع' });
        }

        const place = await RiderPlace.create({
            city: String(city || 'aswan').toLowerCase().trim(),
            name: cleanName,
            normalizedName: normalizePlaceKey(cleanName),
            category: String(category || 'معلم').trim().slice(0, 40),
            lat: Number.isFinite(Number(lat)) ? Number(lat) : null,
            lng: Number.isFinite(Number(lng)) ? Number(lng) : null,
            note: String(note || '').trim().slice(0, 250),
            submittedByRole: ['customer', 'rider', 'admin'].includes(submittedByRole) ? submittedByRole : 'customer',
            submittedByPhone: String(submittedByPhone || '').trim().slice(0, 20),
            status: 'pending'
        });

        return res.status(201).json({
            message: 'شكراً لمساهمتك! تم إرسال المكان للإدارة للمراجعة وإضافته لخريطة أسوان ✅',
            place
        });
    } catch (error) {
        console.error('publicSuggestPlace Error:', error);
        return res.status(500).json({ error: 'تعذر إرسال الاقتراح حالياً' });
    }
};

const ALLOWED_ANALYTICS_EVENTS = new Set([
    'page_view',
    'click',
    'tab_switch',
    'otp_request',
    'login',
    'merchant_open',
    'cart_add',
    'order_submit'
]);

export const publicTrackEvent = async (req, res) => {
    try {
        const { sessionId, event, page = '/', label = '', source = 'direct' } = req.body || {};
        const cleanEvent = String(event || '').trim();
        const cleanSid = String(sessionId || '').trim().slice(0, 64);
        if (!cleanSid || !ALLOWED_ANALYTICS_EVENTS.has(cleanEvent)) {
            return res.status(204).end();
        }
        await AnalyticsEvent.create({
            sessionId: cleanSid,
            event: cleanEvent,
            page: String(page || '/').trim().slice(0, 80),
            label: String(label || '').trim().slice(0, 120),
            source: String(source || 'direct').trim().toLowerCase().slice(0, 40)
        });
        return res.status(204).end();
    } catch {
        return res.status(204).end();
    }
};

export const adminGetAnalytics = async (req, res) => {
    try {
        const days = Math.max(1, Math.min(30, Number(req.query.days) || 7));
        const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

        const [
            totalEvents,
            uniqueSessions,
            funnelAgg,
            topPages,
            topSources,
            topLabels,
            recentEvents
        ] = await Promise.all([
            AnalyticsEvent.countDocuments({ createdAt: { $gte: since } }),
            AnalyticsEvent.distinct('sessionId', { createdAt: { $gte: since } }),
            AnalyticsEvent.aggregate([
                { $match: { createdAt: { $gte: since } } },
                { $group: { _id: '$event', sessions: { $addToSet: '$sessionId' }, hits: { $sum: 1 } } },
                { $project: { _id: 0, event: '$_id', uniqueSessions: { $size: '$sessions' }, hits: 1 } }
            ]),
            AnalyticsEvent.aggregate([
                { $match: { createdAt: { $gte: since }, event: 'page_view' } },
                { $group: { _id: '$page', views: { $sum: 1 }, sessions: { $addToSet: '$sessionId' } } },
                { $project: { _id: 0, page: '$_id', views: 1, uniqueVisitors: { $size: '$sessions' } } },
                { $sort: { views: -1 } },
                { $limit: 10 }
            ]),
            AnalyticsEvent.aggregate([
                { $match: { createdAt: { $gte: since }, event: 'page_view' } },
                { $group: { _id: '$source', sessions: { $addToSet: '$sessionId' }, views: { $sum: 1 } } },
                { $project: { _id: 0, source: '$_id', visitors: { $size: '$sessions' }, views: 1 } },
                { $sort: { visitors: -1 } },
                { $limit: 10 }
            ]),
            AnalyticsEvent.aggregate([
                { $match: { createdAt: { $gte: since }, label: { $ne: '' }, event: { $in: ['click', 'merchant_open', 'cart_add', 'tab_switch'] } } },
                { $group: { _id: { event: '$event', label: '$label' }, count: { $sum: 1 } } },
                { $project: { _id: 0, event: '$_id.event', label: '$_id.label', count: 1 } },
                { $sort: { count: -1 } },
                { $limit: 12 }
            ]),
            AnalyticsEvent.find({ createdAt: { $gte: since } })
                .sort({ createdAt: -1 })
                .limit(30)
                .lean()
        ]);

        const funnelMap = {};
        for (const f of funnelAgg) funnelMap[f.event] = { uniqueSessions: f.uniqueSessions, hits: f.hits };

        return res.status(200).json({
            days,
            totalEvents,
            uniqueVisitors: uniqueSessions.length,
            funnel: funnelMap,
            topPages,
            topSources,
            topLabels,
            recentEvents
        });
    } catch (error) {
        console.error('adminGetAnalytics Error:', error);
        return res.status(500).json({ error: 'تعذر تحميل تحليلات العملاء' });
    }
};

export const adminGetWhatsAppLogs = async (req, res) => {
    try {
        const q = String(req.query.q || '').trim();
        const limit = Math.min(200, Math.max(20, Number(req.query.limit) || 120));
        const filter = {};
        if (q) {
            const safeRegex = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
            filter.$or = [
                { phone: safeRegex },
                { contactName: safeRegex },
                { body: safeRegex }
            ];
        }
        const logs = await WhatsAppMessageLog.find(filter)
            .sort({ createdAt: -1 })
            .limit(limit)
            .lean();
        return res.status(200).json({ logs });
    } catch (error) {
        console.error('adminGetWhatsAppLogs Error:', error);
        return res.status(500).json({ error: 'تعذر تحميل سجل رسائل الواتساب' });
    }
};

export const adminGetWhatsAppMedia = async (req, res) => {
    try {
        const mediaId = String(req.params.mediaId || '').trim();
        const token = process.env.WHATSAPP_ACCESS_TOKEN;
        if (!mediaId || !/^[a-zA-Z0-9_-]+$/.test(mediaId)) {
            return res.status(400).json({ error: 'معرّف الميديا غير صالح' });
        }
        if (!token) {
            return res.status(503).json({ error: 'WHATSAPP_ACCESS_TOKEN غير مضبوط' });
        }

        const metaResp = await fetch(`https://graph.facebook.com/v21.0/${mediaId}`, {
            headers: { Authorization: `Bearer ${token}` }
        });
        if (!metaResp.ok) {
            return res.status(404).json({ error: 'تعذر العثور على الميديا في Meta' });
        }
        const metaData = await metaResp.json();
        if (!metaData?.url) {
            return res.status(404).json({ error: 'رابط الميديا غير متاح' });
        }

        const fileResp = await fetch(metaData.url, {
            headers: { Authorization: `Bearer ${token}` }
        });
        if (!fileResp.ok) {
            return res.status(502).json({ error: 'تعذر تحميل الملف من Meta' });
        }
        const contentType = fileResp.headers.get('content-type') || metaData.mime_type || 'application/octet-stream';
        const arrayBuf = await fileResp.arrayBuffer();
        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', 'private, max-age=3600');
        return res.send(Buffer.from(arrayBuf));
    } catch (error) {
        console.error('adminGetWhatsAppMedia Error:', error);
        return res.status(500).json({ error: 'تعذر تحميل الصورة' });
    }
};

export const publicSubmitMerchantSurvey = async (req, res) => {
    try {
        const businessName = String(req.body?.businessName || '').trim().slice(0, 120);
        const phone = String(req.body?.phone || '').trim().slice(0, 30);
        const area = String(req.body?.area || '').trim().slice(0, 80);
        const mainPain = String(req.body?.mainPain || '').trim().slice(0, 120);
        const hasOwnRiders = String(req.body?.hasOwnRiders || '').trim().slice(0, 80);
        const topFeature = String(req.body?.topFeature || '').trim().slice(0, 120);
        const wantFreeMenu = String(req.body?.wantFreeMenu || '').trim().slice(0, 80);
        const notes = String(req.body?.notes || '').trim().slice(0, 500);

        if (!businessName || !phone) {
            return res.status(400).json({ error: 'يرجى إدخال اسم المطعم/المحل ورقم التليفون' });
        }

        const doc = await MerchantSurvey.create({
            businessName,
            phone,
            area,
            mainPain,
            hasOwnRiders,
            topFeature,
            wantFreeMenu,
            notes,
            city: 'aswan'
        });

        const botToken = process.env.TELEGRAM_BOT_TOKEN;
        const chatId = process.env.TELEGRAM_CHAT_ID;
        if (botToken && chatId) {
            const msgLines = [
                '🍔 رد جديد على استبيان مطاعم أسوان (SARH Go)',
                `🏪 المكان: ${businessName}${area ? ` (${area})` : ''}`,
                `📱 التليفون: ${phone}`,
                mainPain ? `💢 أكبر مشكلة: ${mainPain}` : null,
                hasOwnRiders ? `🏍️ الطيّارين: ${hasOwnRiders}` : null,
                topFeature ? `⭐ أهم ميزة: ${topFeature}` : null,
                wantFreeMenu ? `📋 تجهيز المنيو مجاناً: ${wantFreeMenu}` : null,
                notes ? `📝 ملاحظة: ${notes}` : null
            ].filter(Boolean);

            fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    chat_id: chatId,
                    text: msgLines.join('\n'),
                    disable_web_page_preview: true
                })
            }).catch(() => null);
        }

        return res.status(201).json({ ok: true, id: doc._id });
    } catch (error) {
        console.error('publicSubmitMerchantSurvey Error:', error);
        return res.status(500).json({ error: 'تعذر حفظ الاستبيان، حاول مرة أخرى' });
    }
};

export const adminGetMerchantSurveys = async (req, res) => {
    try {
        const surveys = await MerchantSurvey.find({ city: 'aswan' })
            .sort({ createdAt: -1 })
            .limit(100)
            .lean();
        return res.status(200).json({ surveys });
    } catch (error) {
        console.error('adminGetMerchantSurveys Error:', error);
        return res.status(500).json({ error: 'تعذر تحميل ردود استبيان المطاعم' });
    }
};

export const adminGetPlacesIntel = async (req, res) => {
    try {
        const city = String(req.query.city || 'aswan').toLowerCase().trim();
        const [searchLogs, suggestions] = await Promise.all([
            PlaceSearchLog.find({ city })
                .sort({ foundInLocal: 1, hitsCount: -1, lastSearchedAt: -1 })
                .limit(60)
                .lean(),
            RiderPlace.find({ city })
                .sort({ status: 1, createdAt: -1 })
                .limit(80)
                .lean()
        ]);
        return res.status(200).json({ searchLogs, suggestions });
    } catch (error) {
        console.error('adminGetPlacesIntel Error:', error);
        return res.status(500).json({ error: 'تعذر تحميل بيانات ذكاء الخريطة' });
    }
};

export const adminUpdatePlaceStatus = async (req, res) => {
    try {
        const { placeId } = req.params;
        const { status, name, lat, lng } = req.body || {};
        if (!['approved', 'rejected', 'pending'].includes(status)) {
            return res.status(400).json({ error: 'حالة غير صالحة' });
        }
        const updates = { status };
        if (name && String(name).trim().length >= 2) {
            updates.name = String(name).trim();
            updates.normalizedName = normalizePlaceKey(updates.name);
        }
        if (Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))) {
            updates.lat = Number(lat);
            updates.lng = Number(lng);
        }
        const updated = await RiderPlace.findByIdAndUpdate(placeId, { $set: updates }, { new: true });
        if (!updated) return res.status(404).json({ error: 'المكان غير موجود' });
        return res.status(200).json({ message: status === 'approved' ? 'تم اعتماد المكان وإضافته لخريطة أسوان ✅' : 'تم تحديث حالة الاقتراح', place: updated });
    } catch (error) {
        console.error('adminUpdatePlaceStatus Error:', error);
        return res.status(500).json({ error: 'تعذر تحديث المكان' });
    }
};

export const adminPurgeAllOrders = async (req, res) => {
    try {
        if (req.body?.confirmText !== 'DELETE_ALL') {
            return res.status(400).json({ error: 'مطلوب تأكيد المسح أولاً' });
        }
        const [ordersRes, disputesRes] = await Promise.all([
            DeliveryOrder.deleteMany({}),
            RiderDispute.deleteMany({})
        ]);
        return res.status(200).json({
            message: `تم مسح ${ordersRes.deletedCount} أوردر و${disputesRes.deletedCount} بلاغ بنجاح ✅`,
            deletedOrders: ordersRes.deletedCount,
            deletedDisputes: disputesRes.deletedCount
        });
    } catch (error) {
        console.error('adminPurgeAllOrders Error:', error);
        return res.status(500).json({ error: 'تعذر مسح الأوردرات' });
    }
};

export const adminBroadcastCustomerWhatsApp = async (req, res) => {
    try {
        const text = String(req.body?.message || '').trim();
        if (!text) {
            return res.status(400).json({ error: 'يرجى كتابة نص الرسالة أولاً' });
        }

        const now = Date.now();
        const windowCutoff = new Date(now - 24 * 60 * 60 * 1000);
        const customers = await RiderCustomer.find({ status: 'active' })
            .select('name phone createdAt whatsappWindowEndsAt whatsappReplyTarget')
            .lean();

        const inWindow = [];
        let expiredCount = 0;

        for (const c of customers) {
            const hasExplicitWindow = c.whatsappWindowEndsAt && new Date(c.whatsappWindowEndsAt).getTime() > now;
            const withinInitial24h = !c.whatsappWindowEndsAt && c.createdAt && new Date(c.createdAt) > windowCutoff;
            if (hasExplicitWindow || withinInitial24h) {
                inWindow.push(c);
            } else {
                expiredCount += 1;
            }
        }

        let sentCount = 0;
        let failedCount = 0;
        for (const c of inWindow) {
            const target = c.whatsappReplyTarget || toWhatsAppEgyptNumber(c.phone);
            if (!target) {
                failedCount += 1;
                continue;
            }
            const result = await sendWhatsAppReply(target, text);
            if (result?.ok) sentCount += 1;
            else failedCount += 1;
        }

        return res.status(200).json({
            message: `تم إرسال رسالة الواتساب المجانية لـ ${sentCount} عميل ✅ | خارج نافذة الـ 24 ساعة: ${expiredCount}${failedCount ? ` | تعذر: ${failedCount}` : ''}`,
            totalCustomers: customers.length,
            inWindowCount: inWindow.length,
            sentCount,
            failedCount,
            expiredCount
        });
    } catch (error) {
        console.error('adminBroadcastCustomerWhatsApp Error:', error);
        return res.status(500).json({ error: 'تعذر إرسال رسالة الواتساب للعملاء' });
    }
};

export const adminTriggerSimulatedOrder = async (req, res) => {
    try {
        const body = req.body || {};
        const rawDuration = Number(body.durationSeconds || 5);
        const durationSeconds = [5, 10, 15, 30].includes(rawDuration) ? rawDuration : 5;
        const city = String(body.city || 'aswan').toLowerCase().trim();
        const now = Date.now();
        const simId = `sim_${now}`;
        const orderCode = `RD-${String(now).slice(-3)}${Math.floor(1000 + Math.random() * 9000)}`;

        const sampleRoutes = [
            { merchant: 'مطعم أطلس', pickup: 'أطلس — شارع أبطال التحرير، أسوان', dropoff: 'كورنيش النيل — أمام فندق بسمة، أسوان', fee: 30 },
            { merchant: 'صيدلية السادات', pickup: 'شارع السادات — بجوار مستشفى أسوان الجامعي', dropoff: 'العقاد — امتداد العقاد، أسوان', fee: 30 },
            { merchant: 'طلب خاص سريع', pickup: 'شارع السوق السياحي — وسط البلد، أسوان', dropoff: 'المحمودية — أسوان', fee: 30 }
        ];
        const fallback = sampleRoutes[Math.floor(Math.random() * sampleRoutes.length)];

        const merchantName = String(body.merchantName || '').trim() || fallback.merchant;
        const pickupAddress = String(body.pickupAddress || '').trim() || fallback.pickup;
        const dropoffAddress = String(body.dropoffAddress || '').trim() || fallback.dropoff;
        const serviceType = ['errand', 'restaurant', 'ride'].includes(body.serviceType) ? body.serviceType : 'errand';
        const deliveryFee = Number.isFinite(Number(body.deliveryFee)) && Number(body.deliveryFee) > 0 ? Number(body.deliveryFee) : fallback.fee;
        const orderAmount = Number.isFinite(Number(body.orderAmount)) && Number(body.orderAmount) >= 0 ? Number(body.orderAmount) : 0;
        const distanceKm = Number.isFinite(Number(body.distanceKm)) && Number(body.distanceKm) > 0 ? Number(body.distanceKm) : 2.8;
        const freeTextOrder = String(body.notes || '').trim();
        const targetRiderId = String(body.targetRiderId || '').trim() || null;

        const logEntry = {
            id: simId,
            orderCode,
            merchantName,
            startedAt: new Date(now).toISOString(),
            expiresAt: new Date(now + durationSeconds * 1000).toISOString(),
            durationSeconds,
            targetRiderId,
            notifiedCount: 0,
            viewers: [],
            clickers: []
        };

        simulatedOrderLogs.unshift(logEntry);
        if (simulatedOrderLogs.length > 10) simulatedOrderLogs.length = 10;

        activeSimulatedOrder = {
            id: simId,
            city,
            targetRiderId,
            expiresAt: now + durationSeconds * 1000,
            log: logEntry,
            order: {
                _id: simId,
                orderCode,
                serviceType,
                merchantName,
                merchantStatus: 'none',
                pickupAddress,
                dropoffAddress,
                orderAmount,
                deliveryFee,
                distanceKm,
                freeTextOrder,
                boostCount: 0,
                paymentMethod: 'cash_on_delivery',
                createdAt: new Date(now).toISOString()
            }
        };

        if (targetRiderId) {
            const targetRider = await Rider.findById(targetRiderId).select('_id fcmToken').lean();
            if (targetRider?.fcmToken) {
                const oneRes = await sendPushToRiderToken({
                    riderId: targetRider._id,
                    fcmToken: targetRider.fcmToken,
                    title: '🔔 طلب جديد متاح الآن في أسوان!',
                    body: `${merchantName} • أجر التوصيل ${deliveryFee} ج.م`,
                    data: { orderId: simId, type: 'new_order' }
                }).catch(() => ({ sent: false }));
                logEntry.notifiedCount = oneRes?.sent || oneRes?.ok ? 1 : 0;
            }
        } else {
            const fcmRes = await notifyAvailableRiders({
                city,
                title: '🔔 طلب جديد متاح الآن في أسوان!',
                body: `${merchantName} • أجر التوصيل ${deliveryFee} ج.م`,
                data: { orderId: simId, type: 'new_order' }
            }).catch(() => ({ sent: 0 }));
            logEntry.notifiedCount = fcmRes?.sent || 0;
        }

        setTimeout(() => {
            if (activeSimulatedOrder && activeSimulatedOrder.id === simId) {
                activeSimulatedOrder = null;
            }
        }, durationSeconds * 1000);

        return res.status(200).json({
            message: `تم إطلاق الرحلة (${orderCode}) لمدة ${durationSeconds} ثواني ✅ | تم رنّ ${logEntry.notifiedCount} كابتن`,
            log: logEntry
        });
    } catch (error) {
        console.error('adminTriggerSimulatedOrder Error:', error);
        return res.status(500).json({ error: 'تعذر إطلاق رحلة المحاكاة' });
    }
};

export const adminGetSimulatedOrderLogs = async (_req, res) => {
    return res.status(200).json({ logs: simulatedOrderLogs });
};

const ALLOWED_MAP_HOSTS = new Set([
    'maps.app.goo.gl',
    'goo.gl',
    'maps.google.com',
    'www.google.com',
    'google.com'
]);

const extractCoordsFromUrl = (rawUrl) => {
    const str = String(rawUrl || '');
    const patterns = [
        /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/,
        /@(-?\d+\.\d+),(-?\d+\.\d+)/,
        /[?&](?:q|ll|destination|origin)=(-?\d+\.\d+)(?:,|%2C)(-?\d+\.\d+)/i,
        /\/place\/(-?\d+\.\d+),(-?\d+\.\d+)/
    ];
    for (const regex of patterns) {
        const m = str.match(regex);
        if (m) {
            const lat = Number(m[1]);
            const lng = Number(m[2]);
            if (Number.isFinite(lat) && Number.isFinite(lng)) {
                return { lat, lng };
            }
        }
    }
    return null;
};

export const publicResolveMapLink = async (req, res) => {
    try {
        const rawInput = String(req.body?.url || '').trim();
        const urlMatch = rawInput.match(/https?:\/\/[^\s]+/i);
        if (!urlMatch) {
            return res.status(400).json({ error: 'رابط خريطة غير صالح' });
        }

        let parsed;
        try {
            parsed = new URL(urlMatch[0]);
        } catch {
            return res.status(400).json({ error: 'رابط خريطة غير صالح' });
        }

        const host = parsed.hostname.toLowerCase();
        if (parsed.protocol !== 'https:' || !ALLOWED_MAP_HOSTS.has(host)) {
            return res.status(400).json({ error: 'يُسمح فقط بروابط خرائط جوجل الرسمية' });
        }
        if (host === 'goo.gl' && !parsed.pathname.startsWith('/maps')) {
            return res.status(400).json({ error: 'يُسمح فقط بروابط خرائط جوجل الرسمية' });
        }

        let coords = extractCoordsFromUrl(parsed.toString());
        if (!coords) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 4500);
            try {
                const resp = await fetch(parsed.toString(), {
                    method: 'GET',
                    redirect: 'follow',
                    signal: controller.signal,
                    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SARHGo/1.0)' }
                });
                clearTimeout(timer);
                coords = extractCoordsFromUrl(resp.url);
                if (!coords) {
                    const html = (await resp.text().catch(() => '')).slice(0, 25000);
                    coords = extractCoordsFromUrl(html);
                }
            } catch {
                clearTimeout(timer);
            }
        }

        if (!coords) {
            return res.status(422).json({ error: 'تعذر استخراج الإحداثيات من هذا الرابط' });
        }

        const { lat, lng } = coords;
        if (lat < 23.8 || lat > 24.6 || lng < 32.6 || lng > 33.2) {
            return res.status(422).json({ error: 'الموقع المحدد خارج نطاق خدمة أسوان حالياً' });
        }

        return res.status(200).json({
            lat: Math.round(lat * 100000) / 100000,
            lng: Math.round(lng * 100000) / 100000
        });
    } catch (error) {
        console.error('publicResolveMapLink Error:', error);
        return res.status(500).json({ error: 'تعذر فك رابط الخريطة' });
    }
};
