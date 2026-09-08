// src/middlewares/tenantResolver.js
import Tenant from '../models/Tenant.js';
import { getTenantConnection } from '../tenant_db/connectionManager.js';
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
                // يُترك لميدلوير المصادقة اللاحق
            }
        }

        // السوبر أدمن معفى من قيود عزل المستأجرين
        if (req.user && req.user.role === 'SUPER_ADMIN') {
            return next();
        }

        // 3. استخراج الـ Subdomain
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

        // استثناء مسارات الدفع والاشتراك لتسمح للتاجر بالسداد دائماً
        if (req.path.startsWith('/api/v1/subscriptions')) {
            if (tenant.subdomain) {
                req.tenantDb = await getTenantConnection(tenant.subdomain);
            }
            return next();
        }

        // 4. الحظر الفوري إذا كانت المنشأة مجمدة إدارياً (تحقق صريح وآمن بدون Optional Chaining)
        const generalStatus = (tenant.subscription && tenant.subscription.status) ? tenant.subscription.status : 'trial';
        if (!tenant.isActive || generalStatus === 'expired' || generalStatus === 'suspended') {
            return res.status(403).json({
                code: 'SUBSCRIPTION_EXPIRED',
                error: 'حساب المنشأة منتهي أو موقوف إدارياً. يرجى سداد الاشتراك لاستئناف العمل.',
                requiresPayment: true,
                tenant: { name: tenant.name, subdomain: tenant.subdomain }
            });
        }

        const now = new Date();

        // 5. فحص صلاحية موديول الكاشير POS تحديداً
        if (req.path.startsWith('/api/v1/pos')) {
            const posSub = (tenant.subscriptions && tenant.subscriptions.pos) ? tenant.subscriptions.pos : null;
            const isPosValid = posSub && (
                (posSub.status === 'active' && (!posSub.expiresAt || new Date(posSub.expiresAt) >= now)) ||
                (posSub.status === 'trial' && (!posSub.trialEndsAt || new Date(posSub.trialEndsAt) >= now)) ||
                (posSub.status === 'pending_approval' && (!posSub.graceEndsAt || new Date(posSub.graceEndsAt) >= now))
            );

            if (!isPosValid) {
                return res.status(403).json({
                    code: 'POS_MODULE_LOCKED',
                    error: 'اشتراك كاشير المطاعم غير مفعل أو انتهت فترته التجريبية. يرجى التفعيل للبدء.',
                    requiresPayment: true
                });
            }
        }

        // 6. فحص صلاحية موديول التجزئة Retail
        if (req.path.startsWith('/api/v1/retail')) {
            const retailSub = (tenant.subscriptions && tenant.subscriptions.retail) ? tenant.subscriptions.retail : null;
            const isRetailValid = retailSub && (
                (retailSub.status === 'active' && (!retailSub.expiresAt || new Date(retailSub.expiresAt) >= now)) ||
                (retailSub.status === 'trial' && (!retailSub.trialEndsAt || new Date(retailSub.trialEndsAt) >= now)) ||
                (retailSub.status === 'pending_approval' && (!retailSub.graceEndsAt || new Date(retailSub.graceEndsAt) >= now))
            );

            if (!isRetailValid) {
                return res.status(403).json({
                    code: 'RETAIL_MODULE_LOCKED',
                    error: 'اشتراك نظام التجزئة والملابس غير مفعل. يرجى تفعيل الباقة.',
                    requiresPayment: true
                });
            }
        }

        req.tenantDb = await getTenantConnection(tenant.subdomain);
        next();
    } catch (error) {
        return res.status(500).json({ error: 'خطأ داخلي في فحص المنشأة', details: error.message });
    }
};