// src/middlewares/tenantResolver.js
import Tenant from '../models/Tenant.js';
import { getTenantConnection } from '../tenant_db/connectionManager.js';

export const resolveTenant = async(req, res, next) => {
    try {
        const host = req.headers.host || '';
        const hostname = host.split(':')[0]; // إزالة المنفذ مثل :5000
        const parts = hostname.split('.');

        // إذا كان الطلب على السيرفر المركزي أو محلياً (Localhost / IP / Central APIs)
        const isLocal = hostname === 'localhost' || hostname === '127.0.0.1';
        const isCentralPath = req.path.startsWith('/api/v1/auth') ||
            req.path.startsWith('/api/v1/tenants') ||
            req.path.startsWith('/api/v1/affiliates') ||
            req.path === '/health';

        if (isLocal || isCentralPath || parts.length < 3) {
            // تجاهل محاولة جلب منشأة إذا كنا في الـ Core API
            return next();
        }

        const subdomain = parts[0].toLowerCase();
        if (['api', 'admin', 'www', 'sarh'].includes(subdomain)) {
            return next();
        }

        const tenant = await Tenant.findOne({
            subdomain,
            'subscription.status': { $in: ['trial', 'active'] }
        });

        if (!tenant) {
            return res.status(404).json({ error: 'المنشأة غير موجودة أو الاشتراك غير مفعل.' });
        }

        req.tenant = tenant;
        req.tenantDb = await getTenantConnection(tenant.subdomain);
        next();
    } catch (error) {
        res.status(500).json({ error: 'خطأ في جلب بيانات المنشأة السحابية' });
    }
};