// src/modules/riders/riderAuthMiddleware.js
import jwt from 'jsonwebtoken';
import Rider from './models/Rider.js';
import RiderCustomer from './models/RiderCustomer.js';
import RiderMerchant from './models/RiderMerchant.js';

export const protectRider = async (req, res, next) => {
    try {
        let token = null;
        if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
            token = req.headers.authorization.split(' ')[1];
        }

        if (!token) {
            return res.status(401).json({ error: 'يرجى تسجيل الدخول بحساب الطيّار أولاً' });
        }

        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        if (decoded.type !== 'RIDER' || !decoded.riderId) {
            return res.status(401).json({ error: 'رمز دخول الطيّار غير صالح' });
        }

        const rider = await Rider.findById(decoded.riderId).select('-pinHash');
        if (!rider) {
            return res.status(401).json({ error: 'حساب الطيّار غير موجود' });
        }

        if (rider.status === 'pending_approval') {
            return res.status(403).json({
                code: 'RIDER_PENDING_APPROVAL',
                error: 'حسابك قيد المراجعة من إدارة صَرْح Riders. سيتم تفعيله قريباً.'
            });
        }

        if (rider.status === 'suspended') {
            return res.status(403).json({
                code: 'RIDER_SUSPENDED',
                error: 'تم إيقاف حسابك مؤقتاً. يرجى التواصل مع الإدارة.'
            });
        }

        req.rider = rider;
        next();
    } catch {
        return res.status(401).json({ error: 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول مرة أخرى' });
    }
};

export const protectRiderCustomer = async (req, res, next) => {
    try {
        let token = null;
        if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
            token = req.headers.authorization.split(' ')[1];
        }

        if (!token) {
            return res.status(401).json({ error: 'يرجى تسجيل الدخول بحساب العميل أولاً' });
        }

        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        if (decoded.type !== 'RIDER_CUSTOMER' || !decoded.customerId) {
            return res.status(401).json({ error: 'رمز دخول العميل غير صالح' });
        }

        const customer = await RiderCustomer.findById(decoded.customerId).select('-pinHash');
        if (!customer) {
            return res.status(401).json({ error: 'حساب العميل غير موجود' });
        }

        if (customer.status === 'blocked') {
            return res.status(403).json({
                code: 'CUSTOMER_BLOCKED',
                error: 'تم حظر هذا الحساب من إنشاء طلبات جديدة. يرجى التواصل مع الإدارة.'
            });
        }

        req.riderCustomer = customer;
        next();
    } catch {
        return res.status(401).json({ error: 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول مرة أخرى' });
    }
};

export const optionalRiderCustomer = async (req, res, next) => {
    try {
        if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
            const token = req.headers.authorization.split(' ')[1];
            const decoded = jwt.verify(token, process.env.JWT_SECRET);
            if (decoded.type === 'RIDER_CUSTOMER' && decoded.customerId) {
                const customer = await RiderCustomer.findById(decoded.customerId).select('-pinHash');
                if (customer) req.riderCustomer = customer;
            }
        }
    } catch {
        // Guest fallback
    }
    next();
};

export const protectRiderMerchant = async (req, res, next) => {
    try {
        let token = null;
        if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
            token = req.headers.authorization.split(' ')[1];
        }
        if (!token) {
            return res.status(401).json({ error: 'يرجى تسجيل الدخول بحساب المطعم أو المحل أولاً' });
        }
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        if (decoded.type !== 'RIDER_MERCHANT' || !decoded.merchantId) {
            return res.status(401).json({ error: 'رمز دخول المحل غير صالح' });
        }
        const merchant = await RiderMerchant.findById(decoded.merchantId).select('-pinHash');
        if (!merchant || !merchant.isActive) {
            return res.status(403).json({ error: 'حساب المحل غير موجود أو موقوف' });
        }
        req.riderMerchant = merchant;
        next();
    } catch {
        return res.status(401).json({ error: 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول مرة أخرى' });
    }
};
