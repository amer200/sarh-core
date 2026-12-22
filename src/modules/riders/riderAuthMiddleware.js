// src/modules/riders/riderAuthMiddleware.js
import jwt from 'jsonwebtoken';
import Rider from './models/Rider.js';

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
    } catch (error) {
        return res.status(401).json({ error: 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول مرة أخرى' });
    }
};
