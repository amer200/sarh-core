// src/middlewares/auth.js
import jwt from 'jsonwebtoken';
import User from '../models/User.js';

export const protect = async(req, res, next) => {
    let token;
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
        token = req.headers.authorization.split(' ')[1];
    }

    if (!token) {
        return res.status(401).json({ error: 'يرجى تسجيل الدخول للوصول إلى هذه الخدمة' });
    }

    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        const currentUser = await User.findById(decoded.id);

        if (!currentUser || !currentUser.isActive) {
            return res.status(401).json({ error: 'الحساب غير موجود أو تم إيقافه' });
        }

        req.user = currentUser;
        next();
    } catch (error) {
        return res.status(401).json({ error: 'رمز الدخول غير صالح أو منتهي الصلاحية' });
    }
};

export const restrictTo = (...roles) => {
    return (req, res, next) => {
        if (!roles.includes(req.user.role)) {
            return res.status(403).json({ error: 'ليس لديك الصلاحية للقيام بهذا الإجراء' });
        }
        next();
    };
};
export const requireSuperAdmin = (req, res, next) => {
    if (!req.user || req.user.role !== 'SUPER_ADMIN') {
        return res.status(403).json({ error: 'عذراً، هذه اللوحة مخصصة لإدارة المنصة فقط (Super Admin)' });
    }
    next();
};