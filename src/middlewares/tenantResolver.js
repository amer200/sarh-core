// src/middlewares/tenantResolver.js
import Tenant from '../models/Tenant.js';
import User from '../models/User.js';
import jwt from 'jsonwebtoken';

const RESERVED_SUBDOMAINS = ['api', 'admin', 'www', 'sarh', 'mail', 'dashboard', 'auth', 'app', 'programs', 'lounge'];

const isModuleSubscriptionValid = (sub, now) => {
    if (!sub) return false;
    if (sub.status === 'active') {
        return Boolean(sub.expiresAt) && new Date(sub.expiresAt) >= now;
    }
    if (sub.status === 'trial') {
        const trialEnd = sub.trialEndsAt || sub.expiresAt;
        return Boolean(trialEnd) && new Date(trialEnd) >= now;
    }
    if (sub.status === 'pending_approval') {
        return Boolean(sub.graceEndsAt) && new Date(sub.graceEndsAt) >= now;
    }
    return false;
};

export const resolveTenant = async (req, res, next) => {
    try {
        const host = req.headers.host || '';
        const hostname = host.split(':')[0];
        const parts = hostname.split('.');

        // 1. المسارات المركزية المعفاة من عزل المنشآت
        const isCentralPath =
            req.path.startsWith('/api/v1/auth') ||
            req.path.startsWith('/api/v1/admin') ||
            req.path.startsWith('/api/v1/tenants') ||
            req.path.startsWith('/api/v1/modules') ||
            req.path.startsWith('/api/v1/affiliates') ||
            req.path.startsWith('/api/v1/surveys') ||
            req.path.startsWith('/api/v1/riders') ||
            req.path.startsWith('/api/v1/lounge/public') ||
            req.path.startsWith('/api/v1/subscriptions/admin') ||
            req.path === '/health';

        if (isCentralPath) return next();

        // 2. قراءة التوكن إن وُجد لربط الطلب بمنشأة المستخدم بأمان
        let decodedToken = null;
        if (req.headers.authorization && typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')) {
            try {
                const token = req.headers.authorization.split(' ')[1];
                decodedToken = jwt.verify(token, process.env.JWT_SECRET);
            } catch {
                // يُترك لميدلوير protect لإرجاع 401
            }
        }

        // التحقق الفعلي من قاعدة البيانات قبل إعفاء السوبر أدمن
        if (decodedToken && decodedToken.role === 'SUPER_ADMIN') {
            const adminUser = await User.findById(decodedToken.id).select('role isActive');
            if (adminUser && adminUser.isActive && adminUser.role === 'SUPER_ADMIN') {
                return next();
            }
        }

        // 3. استخراج النطاق الفرعي (يدعم Nginx X-Subdomain وهيدر X-Tenant-Subdomain)
        let subdomain = req.headers['x-tenant-subdomain'] || req.headers['x-subdomain'];
        if (Array.isArray(subdomain)) subdomain = subdomain[0];
        if (typeof subdomain === 'string') subdomain = subdomain.toLowerCase().trim();

        const isCloudHost = hostname.includes('onrender.com') || hostname.includes('vercel.app');
        const isIpv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname);
        if (!subdomain && parts.length >= 3 && !isCloudHost && !isIpv4) {
            const extracted = parts[0].toLowerCase();
            if (!RESERVED_SUBDOMAINS.includes(extracted)) {
                subdomain = extracted;
            }
        }

        let tenant = null;

        // أولوية الأمان: لو المستخدم مسجّل دخول، لا يُسمح بهيدر يشير لمنشأة أخرى
        if (decodedToken && decodedToken.tenantId) {
            const userTenant = await Tenant.findById(decodedToken.tenantId);
            if (!userTenant) {
                return res.status(404).json({ error: 'المنشأة المرتبطة بالحساب غير موجودة في النظام.' });
            }
            if (subdomain && !RESERVED_SUBDOMAINS.includes(subdomain) && userTenant.subdomain !== subdomain) {
                return res.status(403).json({
                    code: 'TENANT_MISMATCH',
                    error: 'غير مصرح لك بالوصول إلى بيانات منشأة أخرى'
                });
            }
            tenant = userTenant;
        } else if (subdomain && !RESERVED_SUBDOMAINS.includes(subdomain)) {
            tenant = await Tenant.findOne({ subdomain });
        }

        if (!tenant) {
            return res.status(404).json({ error: 'المنشأة غير موجودة في النظام السحابي.' });
        }

        req.tenant = tenant;
        req.tenantId = tenant._id;

        // 4. فحص التجميد الإداري قبل السماح بأي مسار (مع السماح فقط بفحص حالة الاشتراك أو إرسال إيصال الدفع لإعادة التفعيل)
        const generalStatus = (tenant.subscription && tenant.subscription.status) ? tenant.subscription.status : 'trial';
        const isSuspended = !tenant.isActive || generalStatus === 'suspended';

        if (req.path.startsWith('/api/v1/subscriptions')) {
            if (isSuspended && req.path === '/api/v1/subscriptions/start-trial') {
                return res.status(403).json({
                    code: 'TENANT_SUSPENDED',
                    error: 'حساب المنشأة موقوف إدارياً. يرجى التواصل مع الإدارة أو إرسال إيصال السداد.'
                });
            }
            return next();
        }

        if (isSuspended) {
            return res.status(403).json({
                code: 'TENANT_SUSPENDED',
                error: 'حساب المنشأة موقوف إدارياً. يرجى سداد الاشتراك لاستئناف العمل.',
                requiresPayment: true,
                tenant: { name: tenant.name, subdomain: tenant.subdomain }
            });
        }

        const now = new Date();

        // 5. فحص اشتراك نظام إدارة صالات الألعاب (SARH Lounge)
        if (req.path.startsWith('/api/v1/lounge')) {
            const loungeSub = tenant.subscriptions && tenant.subscriptions.lounge;
            if (!isModuleSubscriptionValid(loungeSub, now)) {
                return res.status(403).json({
                    code: 'LOUNGE_MODULE_LOCKED',
                    appModule: 'lounge',
                    error: 'اشتراك نظام صَرْح Lounge غير مفعل أو انتهت صلاحيته.',
                    requiresPayment: true
                });
            }
        }

        // 6. فحص الأنظمة المؤجلة (فقط عند تفعيلها)
        if (req.path.startsWith('/api/v1/pos')) {
            const posSub = tenant.subscriptions && tenant.subscriptions.pos;
            if (!isModuleSubscriptionValid(posSub, now)) {
                return res.status(403).json({
                    code: 'POS_MODULE_LOCKED',
                    appModule: 'pos',
                    error: 'اشتراك نظام كاشير المطاعم غير مفعل أو انتهت صلاحيته.',
                    requiresPayment: true
                });
            }
        }

        if (req.path.startsWith('/api/v1/retail')) {
            const retailSub = tenant.subscriptions && tenant.subscriptions.retail;
            if (!isModuleSubscriptionValid(retailSub, now)) {
                return res.status(403).json({
                    code: 'RETAIL_MODULE_LOCKED',
                    appModule: 'retail',
                    error: 'اشتراك نظام التجزئة والملابس غير مفعل أو انتهت صلاحيته.',
                    requiresPayment: true
                });
            }
        }

        next();
    } catch (error) {
        console.error('resolveTenant Error:', error);
        return res.status(500).json({ error: 'خطأ داخلي في فحص المنشأة' });
    }
};
