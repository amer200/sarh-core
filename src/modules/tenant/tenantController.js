// src/modules/tenant/tenantController.js
import Tenant from '../../models/Tenant.js';
import User from '../../models/User.js';
import Affiliate from '../../models/Affiliate.js';
import { getTenantConnection } from '../../tenant_db/connectionManager.js';

export const registerTenant = async(req, res) => {
    try {
        const {
            companyName,
            subdomain,
            ownerName,
            email,
            password,
            phone,
            country,
            selectedModule,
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

        const newTenant = await Tenant.create({
            name: companyName,
            subdomain: cleanSubdomain,
            ownerEmail: email.toLowerCase().trim(),
            phone,
            country: country || 'SA',
            activeModules: [selectedModule || 'shipping'],
            subscription: {
                status: 'trial',
                expiresAt
            },
            affiliateId: matchedAffiliate ? matchedAffiliate._id : null
        });

        await User.create({
            name: ownerName,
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
                expiresAt: newTenant.subscription.expiresAt,
                referredBy: matchedAffiliate ? matchedAffiliate.fullName : null
            }
        });

    } catch (error) {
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