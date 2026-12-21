// src/middlewares/auth.js
import jwt from 'jsonwebtoken';
import User from '../models/User.js';

export const protect = async (req, res, next) => {
    let token;
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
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

        // عزل صارم بين المنشآت: منع استخدام هيدر x-tenant-subdomain للوصول لمنشأة أخرى
        if (currentUser.role !== 'SUPER_ADMIN') {
            if (req.tenantId) {
                if (!currentUser.tenantId || String(currentUser.tenantId) !== String(req.tenantId)) {
                    return res.status(403).json({
                        code: 'TENANT_MISMATCH',
                        error: 'غير مصرح لك بالوصول إلى بيانات منشأة أخرى'
                    });
                }
            } else if (currentUser.tenantId) {
                req.tenantId = currentUser.tenantId;
            }
        }

        req.isDemo = Boolean(decoded.isDemo || currentUser.email === 'demo-sandbox@sarh.cloud');
        if (req.isDemo && req.method !== 'GET') {
            const url = (req.originalUrl || '').toLowerCase();
            const isBlockedDemoMutation =
                url.includes('/settings') ||
                url.includes('/pin') ||
                url.includes('/password') ||
                url.includes('/staff') ||
                url.includes('/users') ||
                url.includes('/profile');
            if (isBlockedDemoMutation) {
                return res.status(403).json({
                    code: 'DEMO_RESTRICTED',
                    error: 'تعديل الإعدادات أو كلمة المرور أو الـ PIN غير متاح في الوضع التجريبي (Demo)'
                });
            }
        }

        req.user = currentUser;
        next();
    } catch (error) {
        return res.status(401).json({ error: 'رمز الدخول غير صالح أو منتهي الصلاحية' });
    }
};

export const restrictTo = (...roles) => {
    return (req, res, next) => {
        if (!req.user || !roles.includes(req.user.role)) {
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

// حماية مسارات مدير الصالة عبر توكن مؤقت يصدره السيرفر بعد التحقق من الـ PIN
export const requireLoungeManager = (req, res, next) => {
    if (req.user && req.user.role === 'SUPER_ADMIN') {
        return next();
    }

    const managerToken = req.headers['x-lounge-manager-token'];
    if (!managerToken || typeof managerToken !== 'string') {
        return res.status(403).json({
            code: 'LOUNGE_MANAGER_AUTH_REQUIRED',
            error: 'هذا الإجراء يتطلب فتح لوحة المدير بالرقم السري (PIN)'
        });
    }

    try {
        const decoded = jwt.verify(managerToken, process.env.JWT_SECRET);
        const expectedTenantId = req.tenantId || (req.user && req.user.tenantId);

        if (
            decoded.type !== 'LOUNGE_MANAGER' ||
            !expectedTenantId ||
            String(decoded.tenantId) !== String(expectedTenantId)
        ) {
            return res.status(403).json({
                code: 'LOUNGE_MANAGER_AUTH_REQUIRED',
                error: 'جلسة المدير غير صالحة لهذه الصالة، يرجى إعادة إدخال الـ PIN'
            });
        }

        req.loungeManager = decoded;
        return next();
    } catch {
        return res.status(403).json({
            code: 'LOUNGE_MANAGER_AUTH_REQUIRED',
            error: 'انتهت جلسة المدير، يرجى إعادة إدخال الرقم السري (PIN)'
        });
    }
};
