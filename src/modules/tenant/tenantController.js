// src/modules/tenant/tenantController.js
import Tenant from '../../models/Tenant.js';
import User from '../../models/User.js';
import Affiliate from '../../models/Affiliate.js';
import { getTenantConnection } from '../../tenant_db/connectionManager.js';

export const registerTenant = async(req, res) => {
    try {
        const {
            tenantName,
            subdomain,
            name,
            email,
            password,
            phone,
            country,
            activityType,
            referralCode
        } = req.body;

        const cleanSubdomain = subdomain.toLowerCase().trim();
        const existingTenant = await Tenant.findOne({ subdomain: cleanSubdomain });
        if (existingTenant) {
            return res.status(400).json({ error: 'اسم النطاق محجوز بالفعل، يرجى اختيار اسم آخر' });
        }

        const existingUser = await User.findOne({ email: email.toLowerCase().trim() });
        if (existingUser) {
            return res.status(400).json({ error: 'البريد الإلكتروني مسجل مسبقاً' });
        }

        let matchedAffiliate = null;
        if (referralCode) {
            matchedAffiliate = await Affiliate.findOne({
                referralCode: referralCode.toUpperCase().trim(),
                status: 'active'
            });
        }

        const trialDays = 7;
        const expiresAt = new Date();
        expiresAt.setDate(expiresAt.getDate() + trialDays);

        // تحديد التطبيق المختار (الافتراضي pos إن لم يُحدد)
        const targetModule = activityType && ['pos', 'retail', 'fleet'].includes(activityType) ?
            activityType :
            'pos';

        const newTenant = await Tenant.create({
            name: tenantName || name,
            subdomain: cleanSubdomain,
            email: email.toLowerCase().trim(),
            phone,
            country: country || 'EG',
            subscriptions: {
                [targetModule]: {
                    status: 'trial',
                    plan: 'trial',
                    trialEndsAt: expiresAt,
                    expiresAt: expiresAt
                }
            }
        });

        await User.create({
            name: name,
            email: email.toLowerCase().trim(),
            password,
            role: 'TENANT_OWNER',
            tenantId: newTenant._id
        });

        // تهيئة الاتصال بقاعدة بيانات المنشأة السحابية
        await getTenantConnection(cleanSubdomain);

        res.status(201).json({
            status: 'success',
            message: 'تم إنشاء المنشأة وتفعيل الفترة التجريبية بنجاح',
            data: {
                tenantId: newTenant._id,
                subdomain: newTenant.subdomain,
                workspaceUrl: `https://${newTenant.subdomain}.sarh.cloud`,
                activeModule: targetModule,
                expiresAt: expiresAt, // ✅ استخدام المتغير مباشرة لتفادي خطأ undefined
                referredBy: matchedAffiliate ? matchedAffiliate.fullName : null
            }
        });

    } catch (error) {
        console.log(error);
        res.status(500).json({ error: 'فشل في إتمام عملية التسجيل، يرجى المحاولة لاحقاً', details: error.message });
    }
};

export const checkSubdomainAvailability = async(req, res) => {
    try {
        const { subdomain } = req.query;

        if (!subdomain) {
            return res.status(400).json({ error: 'يرجى إدخال اسم النطاق للفحص' });
        }

        const cleanSubdomain = subdomain.toLowerCase().trim();
        const reservedWords = ['api', 'admin', 'www', 'sarh', 'mail', 'dashboard', 'auth', 'app'];

        if (reservedWords.includes(cleanSubdomain)) {
            return res.status(200).json({ available: false, message: 'هذا النطاق محجوز للنظام' });
        }

        const existingTenant = await Tenant.findOne({ subdomain: cleanSubdomain });

        if (existingTenant) {
            return res.status(200).json({ available: false, message: 'اسم النطاق غير متاح' });
        }

        res.status(200).json({ available: true, message: 'اسم النطاق متاح للاستخدام' });
    } catch (error) {
        res.status(500).json({ error: 'فشل في فحص النطاق', details: error.message });
    }
};