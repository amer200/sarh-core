// src/middlewares/tenantResolver.js
import Tenant from '../models/Tenant.js';
import jwt from 'jsonwebtoken';

export const resolveTenant = async(req, res, next) => {
    try {
        const host = req.headers.host || '';
        const hostname = host.split(':')[0];
        const parts = hostname.split('.');

        // 1. المسارات المركزية العامة المعفاة من العزل
        const isCentralPath =
            req.path.startsWith('/api/v1/auth') ||
            req.path.startsWith('/api/v1/admin') ||
            req.path.startsWith('/api/v1/tenants') ||
            req.path.startsWith('/api/v1/affiliates') ||
            req.path.startsWith('/api/v1/subscriptions/admin') ||
            req.path === '/health';

        if (isCentralPath) return next();

        // 2. فك التوكن مبكراً
        if (!req.user && req.headers.authorization && typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')) {
            try {
                const token = req.headers.authorization.split(' ')[1];
                req.user = jwt.verify(token, process.env.JWT_SECRET);
            } catch {
                // يُترك للميدلوير اللاحق
            }
        }

        // السوبر أدمن معفى من قيود عزل المستأجرين
        if (req.user && req.user.role === 'SUPER_ADMIN') {
            return next();
        }

        // 3. استخراج النطاق الفرعي (Subdomain)
        let subdomain = req.headers['x-tenant-subdomain'];
        const isCloudHost = hostname.includes('onrender.com') || hostname.includes('vercel.app');
        if (!subdomain && parts.length >= 3 && !isCloudHost) {
            const extracted = parts[0].toLowerCase();
            if (!['api', 'admin', 'www', 'sarh', 'programs'].includes(extracted)) {
                subdomain = extracted;
            }
        }

        let tenant = null;
        if (subdomain && subdomain !== 'programs') {
            tenant = await Tenant.findOne({ subdomain: subdomain.toLowerCase() });
        } else if (req.user && req.user.tenantId) {
            tenant = await Tenant.findById(req.user.tenantId);
        } else if (process.env.NODE_ENV !== 'production' || hostname === 'localhost' || hostname === '127.0.0.1') {
            tenant = await Tenant.findOne({ isActive: true });
        }

        if (!tenant) {
            return res.status(404).json({ error: 'المنشأة غير موجودة في النظام السحابي.' });
        }

        req.tenant = tenant;
        req.tenantId = tenant._id;

        // استثناء مسارات الاشتراكات والدفع دائماً
        if (req.path.startsWith('/api/v1/subscriptions')) {
            return next();
        }
        // 4. الحظر الفوري إذا كانت المنشأة مجمدة إدارياً
        const generalStatus = (tenant.subscription && tenant.subscription.status) ? tenant.subscription.status : 'trial';
        if (!tenant.isActive || generalStatus === 'suspended') {
            return res.status(403).json({
                code: 'TENANT_SUSPENDED',
                error: 'حساب المنشأة موقوف إدارياً. يرجى سداد الاشتراك لاستئناف العمل.',
                requiresPayment: true,
                tenant: { name: tenant.name, subdomain: tenant.subdomain }
            });
        }

        const now = new Date();

        // 5. فحص اشتراك كاشير المطاعم (POS) بشكل مستقل تماماً
        if (req.path.startsWith('/api/v1/pos')) {
            const posSub = tenant.subscriptions && tenant.subscriptions.pos;
            const isPosValid = posSub && (
                (posSub.status === 'active' && (!posSub.expiresAt || new Date(posSub.expiresAt) >= now)) ||
                (posSub.status === 'trial' && (!posSub.trialEndsAt || new Date(posSub.trialEndsAt) >= now)) ||
                (posSub.status === 'pending_approval' && (!posSub.graceEndsAt || new Date(posSub.graceEndsAt) >= now))
            );

            if (!isPosValid) {
                return res.status(403).json({
                    code: 'POS_MODULE_LOCKED',
                    appModule: 'pos',
                    error: 'اشتراك نظام كاشير المطاعم غير مفعل أو انتهت صلاحيته.',
                    requiresPayment: true
                });
            }
        }

        // 6. فحص اشتراك كاشير الملابس والتجزئة (Retail) بشكل مستقل تماماً
        if (req.path.startsWith('/api/v1/retail')) {
            const retailSub = tenant.subscriptions && tenant.subscriptions.retail;
            const isRetailValid = retailSub && (
                (retailSub.status === 'active' && (!retailSub.expiresAt || new Date(retailSub.expiresAt) >= now)) ||
                (retailSub.status === 'trial' && (!retailSub.trialEndsAt || new Date(retailSub.trialEndsAt) >= now)) ||
                (retailSub.status === 'pending_approval' && (!retailSub.graceEndsAt || new Date(retailSub.graceEndsAt) >= now))
            );

            if (!isRetailValid) {
                return res.status(403).json({
                    code: 'RETAIL_MODULE_LOCKED',
                    appModule: 'retail',
                    error: 'اشتراك نظام التجزئة والملابس غير مفعل أو انتهت صلاحيته.',
                    requiresPayment: true
                });
            }
        }
        if (req.path.startsWith('/api/v1/lounge')) {
            const loungeSub = tenant.subscriptions && tenant.subscriptions.lounge;
            const isLoungeValid = loungeSub && (
                (loungeSub.status === 'active' && (!loungeSub.expiresAt || new Date(loungeSub.expiresAt) >= now)) ||
                (loungeSub.status === 'trial' && (!loungeSub.trialEndsAt || new Date(loungeSub.trialEndsAt) >= now)) ||
                (loungeSub.status === 'pending_approval' && (!loungeSub.graceEndsAt || new Date(loungeSub.graceEndsAt) >= now))
            );

            if (!isLoungeValid) {
                return res.status(403).json({
                    code: 'LOUNGE_MODULE_LOCKED',
                    appModule: 'lounge',
                    error: 'اشتراك نظام إدارة صالات الألعاب غير مفعل أو انتهت صلاحيته.',
                    requiresPayment: true
                });
            }
        }
        next();
    } catch (error) {
        return res.status(500).json({ error: 'خطأ داخلي في فحص المنشأة', details: error.message });
    }
};