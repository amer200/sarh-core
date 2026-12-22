// src/modules/riders/ridersController.js
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import Rider from './models/Rider.js';
import DeliveryOrder from './models/DeliveryOrder.js';
import RidersConfig from './models/RidersConfig.js';

const normalizePhone = (raw) => String(raw || '').replace(/[\s\-()]/g, '').trim();

const getOrCreateCityConfig = async (city = 'aswan') => {
    const normalizedCity = String(city || 'aswan').toLowerCase().trim();
    let cfg = await RidersConfig.findOne({ city: normalizedCity });
    if (!cfg) {
        cfg = await RidersConfig.create({ city: normalizedCity });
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

export const getRiderProfile = async (req, res) => {
    return res.status(200).json({ rider: req.rider });
};

export const toggleRiderOnline = async (req, res) => {
    try {
        const nextOnline = typeof req.body?.isOnline === 'boolean'
            ? req.body.isOnline
            : !req.rider.isOnline;

        const updated = await Rider.findByIdAndUpdate(
            req.rider._id,
            { $set: { isOnline: nextOnline, lastSeenAt: new Date() } },
            { new: true }
        ).select('-pinHash');

        return res.status(200).json({ rider: updated });
    } catch (error) {
        console.error('toggleRiderOnline Error:', error);
        return res.status(500).json({ error: 'تعذر تحديث حالة التواجد' });
    }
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

// ==========================================
// 2. أوردرات الطيّار (المتاحة + القبول الذري + التحديث)
// ==========================================
export const getAvailableOrders = async (req, res) => {
    try {
        const orders = await DeliveryOrder.find({
            city: req.rider.city,
            status: 'pending',
            riderId: null
        })
            .sort({ createdAt: -1 })
            .limit(30)
            .lean();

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

// قبول أوردر ذري (Atomic Claim) — يمنع تضارب طيّارين في نفس الثانية
export const claimOrder = async (req, res) => {
    try {
        const { orderId } = req.params;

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
                error: 'عذراً، الأوردر تم قبوله بالفعل من طيّار آخر أو لم يعد متاحاً.'
            });
        }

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
            picked_up: ['delivered', 'cancelled']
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
        const city = String(req.query.city || 'aswan').toLowerCase().trim();
        const [riders, orders, config] = await Promise.all([
            Rider.find({ city }).select('-pinHash').sort({ createdAt: -1 }).lean(),
            DeliveryOrder.find({ city }).populate('riderId', 'name phone').sort({ createdAt: -1 }).limit(100).lean(),
            getOrCreateCityConfig(city)
        ]);

        const stats = {
            totalRiders: riders.length,
            pendingRiders: riders.filter((r) => r.status === 'pending_approval').length,
            activeRiders: riders.filter((r) => r.status === 'active').length,
            onlineRiders: riders.filter((r) => r.status === 'active' && r.isOnline).length,
            pendingOrders: orders.filter((o) => o.status === 'pending').length,
            activeOrders: orders.filter((o) => ['accepted', 'picked_up'].includes(o.status)).length,
            deliveredOrders: orders.filter((o) => o.status === 'delivered').length
        };

        return res.status(200).json({ city, stats, config, riders, orders });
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

        const update = { status };
        if (status !== 'active') update.isOnline = false;

        const rider = await Rider.findByIdAndUpdate(riderId, { $set: update }, { new: true }).select('-pinHash');
        if (!rider) {
            return res.status(404).json({ error: 'الطيّار غير موجود' });
        }

        return res.status(200).json({ rider });
    } catch (error) {
        console.error('adminUpdateRiderStatus Error:', error);
        return res.status(500).json({ error: 'تعذر تحديث حالة الطيّار' });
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
        const finalDeliveryFee = Number(deliveryFee ?? cfg.defaultDeliveryFee ?? 25);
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
            orderAmount: Math.max(0, Number(orderAmount) || 0),
            deliveryFee: Math.max(0, finalDeliveryFee),
            platformFee: Math.max(0, finalPlatformFee),
            paymentMethod: paymentMethod === 'prepaid' ? 'prepaid' : 'cash_on_delivery'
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
