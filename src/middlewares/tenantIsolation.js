// src/middlewares/tenantIsolation.js
import Tenant from '../models/Tenant.js';

export const resolveTenant = async(req, res, next) => {
    try {
        let subdomain = req.headers['x-tenant-subdomain'];

        if (!subdomain && req.headers.host) {
            const hostParts = req.headers.host.split('.');
            if (hostParts.length > 1 && hostParts[0] !== 'localhost' && hostParts[0] !== 'api' && hostParts[0] !== 'www') {
                subdomain = hostParts[0];
            }
        }

        if (!subdomain) {
            return res.status(400).json({ error: 'لم يتم تحديد المنشأة السحابية (x-tenant-subdomain مفقود)' });
        }

        const tenant = await Tenant.findOne({ subdomain: subdomain.toLowerCase().trim() });
        if (!tenant) {
            return res.status(404).json({ error: 'المنشأة غير موجودة على منصة صَرْح' });
        }

        if (tenant.subscription && tenant.subscription.status === 'suspended') {
            return res.status(403).json({ error: 'تم تعليق حساب المنشأة، يرجى التواصل مع إدارة النظام' });
        }

        if (tenant.subscription && tenant.subscription.expiresAt && new Date(tenant.subscription.expiresAt) < new Date()) {
            return res.status(402).json({ error: 'انتهت فترة الاشتراك أو التجربة المجانية، يرجى تجديد الاشتراك للمتابعة' });
        }

        req.tenant = tenant;
        next();
    } catch (error) {
        res.status(500).json({ error: 'فشل في التحقق من هوية المنشأة', details: error.message });
    }
};