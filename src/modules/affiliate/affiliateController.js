// src/modules/affiliate/affiliateController.js
import Affiliate from '../../models/Affiliate.js';
import User from '../../models/User.js';
import Tenant from '../../models/Tenant.js';
import crypto from 'crypto';

export const registerAffiliate = async(req, res) => {
    try {
        const { fullName, email, password, phone } = req.body;

        const existingAffiliate = await Affiliate.findOne({ email });
        if (existingAffiliate) {
            return res.status(400).json({ error: 'الحساب مسجل مسبقاً كمسوق' });
        }

        // توليد كود إحالة مميز (مثال: SRH-A1B2)
        const randomCode = crypto.randomBytes(3).toString('hex').toUpperCase();
        const referralCode = `SRH-${randomCode}`;

        const newAffiliate = await Affiliate.create({
            fullName,
            email,
            phone,
            referralCode,
            commissionRate: 0.25 // 25% ثابتة
        });

        await User.create({
            name: fullName,
            email,
            password,
            role: 'AFFILIATE',
            affiliateId: newAffiliate._id
        });

        res.status(201).json({
            status: 'success',
            message: 'تم تسجيل حساب المسوق بنجاح',
            data: {
                referralCode: newAffiliate.referralCode,
                referralLink: `https://sarh.cloud/join?ref=${newAffiliate.referralCode}`,
                commissionRate: '25%'
            }
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل في إنشاء حساب المسوق', details: error.message });
    }
};
// src/modules/affiliate/affiliateController.js (إضافة دالة الإحصائيات)

export const getAffiliateDashboard = async(req, res) => {
    try {
        const affiliateId = req.user.affiliateId;

        if (!affiliateId) {
            return res.status(403).json({ error: 'الحساب الحالي غير مرتبط بملف مسوق' });
        }

        const affiliate = await Affiliate.findById(affiliateId);
        if (!affiliate) {
            return res.status(404).json({ error: 'بيانات المسوق غير موجودة' });
        }

        // جلب جميع المنشآت المرتبطة بهذا المسوق
        const referredTenants = await Tenant.find({ affiliateId })
            .select('name subdomain country subscription createdAt')
            .populate('subscription.planId', 'name price currency');

        // حساب الإحصائيات التشغيلية
        const totalTenants = referredTenants.length;
        const activeTenants = referredTenants.filter(t => t.subscription.status === 'active').length;
        const trialTenants = referredTenants.filter(t => t.subscription.status === 'trial').length;

        res.status(200).json({
            status: 'success',
            data: {
                profile: {
                    fullName: affiliate.fullName,
                    referralCode: affiliate.referralCode,
                    commissionRate: `${affiliate.commissionRate * 100}%`,
                    referralLink: `https://sarh.cloud/join?ref=${affiliate.referralCode}`
                },
                wallet: affiliate.wallet,
                stats: {
                    totalReferred: totalTenants,
                    activeSubscriptions: activeTenants,
                    inTrial: trialTenants
                },
                tenantsList: referredTenants
            }
        });

    } catch (error) {
        res.status(500).json({ error: 'فشل في جلب لوحة المسوق', details: error.message });
    }
};