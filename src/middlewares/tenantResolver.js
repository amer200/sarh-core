// src/middlewares/tenantResolver.js
import Tenant from '../models/Tenant.js';
import { getTenantConnection } from '../tenant_db/connectionManager.js';

export const resolveTenant = async(req, res, next) => {
    try {
        const host = req.headers.host || '';
        const hostname = host.split(':')[0];
        const parts = hostname.split('.');

        // 1. المسارات المركزية العامة المستثناة دائماً
        const isCentralPath =
            req.path.startsWith('/api/v1/auth') ||
            req.path.startsWith('/api/v1/tenants') ||
            req.path.startsWith('/api/v1/affiliates') ||
            req.path.startsWith('/api/v1/subscriptions/admin') ||
            req.path === '/health';

        if (isCentralPath) {
            return next();
        }

        // 2. استخراج الـ Subdomain بأولوية الهيدر أولاً، ثم الرابط
        let subdomain = req.headers['x-tenant-subdomain'];

        // إذا لم يكن في الهيدر، نحاول استخراجه من الـ Hostname مع استبعاد نطاقات Render و Vercel
        const isCloudHost = hostname.includes('onrender.com') || hostname.includes('vercel.app');
        if (!subdomain && parts.length >= 3 && !isCloudHost) {
            const extracted = parts[0].toLowerCase();
            if (!['api', 'admin', 'www', 'sarh'].includes(extracted)) {
                subdomain = extracted;
            }
        }

        // 3. Fallback إضافي: إذا كان الطلب موثقاً بتوكن، نعتمد على المنشأة التابع لها المستخدم
        let tenant = null;
        if (subdomain && subdomain !== 'programs') {
            tenant = await Tenant.findOne({ subdomain: subdomain.toLowerCase() });
        } else if (req.user && req.user.tenantId) {
            tenant = await Tenant.findById(req.user.tenantId);
        }

        if (!tenant) {
            return res.status(404).json({ error: 'المنشأة غير موجودة في النظام.' });
        }

        // 4. استثناء مسار فحص حالة الاشتراك من شرط الحظر المالي
        const isSubscriptionCheck = req.path === '/api/v1/subscriptions/status';
        if (isSubscriptionCheck) {
            req.tenant = tenant;
            return next();
        }

        // 5. التحقق من تفعيل المنشأة للعمليات التشغيلية (POS / Retail)
        if (!tenant.isActive) {
            return res.status(403).json({ error: 'حساب المنشأة موقوف حالياً.' });
        }

        req.tenant = tenant;
        req.tenantDb = await getTenantConnection(tenant.subdomain);
        next();
    } catch (error) {
        return res.status(500).json({ error: 'خطأ في جلب بيانات المنشأة السحابية', details: error.message });
    }
};