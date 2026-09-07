// src/middlewares/tenantResolver.js
import Tenant from '../models/Tenant.js';
import { getTenantConnection } from '../tenant_db/connectionManager.js';
import jwt from 'jsonwebtoken';

export const resolveTenant = async(req, res, next) => {
    try {
        const host = req.headers.host || '';
        const hostname = host.split(':')[0];
        const parts = hostname.split('.');

        // 1. استثناء المسارات المركزية العامة ومسارات لوحة تحكم السوبر أدمن
        const isCentralPath =
            req.path.startsWith('/api/v1/auth') ||
            req.path.startsWith('/api/v1/admin') ||
            req.path.startsWith('/api/v1/tenants') ||
            req.path.startsWith('/api/v1/affiliates') ||
            req.path.startsWith('/api/v1/subscriptions/admin') ||
            req.path === '/health';

        if (isCentralPath) {
            return next();
        }

        // 2. فك التوكن مبكراً إذا وُجد لاستخراج بيانات الـ User قبل مسارات الحماية
        // ✅ الحل 2: تحقق صريح (Old-school & Bulletproof)
        if (!req.user && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
            try {
                const token = req.headers.authorization.split(' ')[1];
                req.user = jwt.verify(token, process.env.JWT_SECRET);
            } catch {
                // نترك معالجة فشل التوكن لميدلوير المصادقة اللاحق
            }
        }

        // 3. تخطي عزل المستأجر بالكامل إذا كان المستخدم الحالي SUPER_ADMIN
        if (req.user && req.user.role === 'SUPER_ADMIN') {
            return next();
        }

        // 4. استخراج الـ Subdomain بأولوية: الهيدر -> الرابط -> معرف المستخدم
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
            // حل جذري لبيئة التطوير المحلي: جلب أول منشأة تجريبية نشطة لاختبار الـ POS تلقائياً
            tenant = await Tenant.findOne({ isActive: true });
        }

        if (!tenant) {
            return res.status(404).json({ error: 'المنشأة غير موجودة في النظام السحابي.' });
        }

        // 5. استثناء مسار فحص الاشتراك من شرط الحظر الإداري
        if (req.path === '/api/v1/subscriptions/status') {
            req.tenant = tenant;
            return next();
        }

        // 6. منع العمليات التشغيلية (POS / Retail) إذا كان الحساب موقوفاً
        if (!tenant.isActive) {
            return res.status(403).json({ error: 'حساب المنشأة موقوف حالياً.' });
        }

        // 7. ربط كائن المنشأة وقاعدة بياناتها المعزولة بالطلب
        req.tenant = tenant;
        req.tenantDb = await getTenantConnection(tenant.subdomain);
        next();
    } catch (error) {
        return res.status(500).json({
            error: 'خطأ داخلي أثناء معالجة بيانات المنشأة',
            details: error.message
        });
    }
};