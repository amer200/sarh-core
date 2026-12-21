// src/modules/affiliate/affiliateController.js
import Affiliate from '../../models/Affiliate.js';
import User from '../../models/User.js';
import Tenant from '../../models/Tenant.js';
import SalesLead from '../../models/SalesLead.js';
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


export const requestPayout = async(req, res) => {
    try {
        const affiliateId = req.user.affiliateId;
        const { amount, method, payoutDetails } = req.body;

        const numericAmount = Number(amount);
        if (!numericAmount || numericAmount <= 0) {
            return res.status(400).json({ error: 'يرجى إدخال مبلغ سحب صحيح' });
        }

        if (!method || !payoutDetails) {
            return res.status(400).json({ error: 'يرجى تحديد طريقة السحب وتفاصيل الحساب' });
        }

        const affiliate = await Affiliate.findById(affiliateId);
        if (!affiliate) {
            return res.status(404).json({ error: 'بيانات المسوق غير موجودة' });
        }

        // تهيئة كائن المحفظة وقيمها إن لم تكن موجودة
        if (!affiliate.wallet) {
            affiliate.wallet = { totalEarned: 0, currentBalance: 0, payoutHistory: [] };
        }
        affiliate.wallet.currentBalance = Number(affiliate.wallet.currentBalance) || 0;

        // التحقق الصارم من كفاية الرصيد
        if (affiliate.wallet.currentBalance < numericAmount) {
            return res.status(400).json({
                error: 'الرصيد المتاح غير كافٍ لإتمام طلب السحب',
                currentBalance: affiliate.wallet.currentBalance
            });
        }

        // توليد مرجع فريد للعملية
        const reference = `PAY-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

        // خصم المبلغ وإضافته إلى سجل العمليات payoutHistory
        affiliate.wallet.currentBalance -= numericAmount;
        affiliate.wallet.payoutHistory.push({
            amount: numericAmount,
            payoutDate: new Date(),
            method: `${method} (${payoutDetails})`,
            reference
        });

        await affiliate.save();

        res.status(200).json({
            status: 'success',
            message: 'تم تسجيل طلب السحب بنجاح وسيتم التحويل خلال 24 ساعة عمل',
            data: {
                requestedAmount: numericAmount,
                remainingBalance: affiliate.wallet.currentBalance,
                reference,
                method,
                payoutDetails
            }
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل في إرسال طلب السحب', details: error.message });
    }
};

const ALLOWED_LEAD_STATUSES = ['new', 'no_answer', 'callback', 'interested', 'demo_started', 'converted', 'not_interested'];

export const getMySalesLeads = async (req, res) => {
    try {
        const affiliateId = req.user.affiliateId;
        if (!affiliateId) {
            return res.status(403).json({ error: 'الحساب الحالي غير مرتبط بملف مسوق' });
        }

        const leads = await SalesLead.find({ assignedTo: affiliateId })
            .sort({ status: 1, updatedAt: -1 })
            .limit(100)
            .lean();

        res.status(200).json({ status: 'success', count: leads.length, data: leads });
    } catch (error) {
        res.status(500).json({ error: 'فشل في تحميل أرقام المتابعة', details: error.message });
    }
};

export const updateMySalesLead = async (req, res) => {
    try {
        const affiliateId = req.user.affiliateId;
        if (!affiliateId) {
            return res.status(403).json({ error: 'الحساب الحالي غير مرتبط بملف مسوق' });
        }

        const { id } = req.params;
        const { status, notes, nextFollowUpAt } = req.body || {};

        const update = { lastCallAt: new Date() };
        if (status && ALLOWED_LEAD_STATUSES.includes(status)) {
            update.status = status;
        }
        if (typeof notes === 'string') {
            update.notes = notes.trim().slice(0, 500);
        }
        if (nextFollowUpAt !== undefined) {
            update.nextFollowUpAt = nextFollowUpAt ? new Date(nextFollowUpAt) : null;
        }

        const lead = await SalesLead.findOneAndUpdate(
            { _id: id, assignedTo: affiliateId },
            { $set: update, $inc: { callCount: 1 } },
            { returnDocument: 'after' }
        ).lean();

        if (!lead) {
            return res.status(404).json({ error: 'العميل غير موجود ضمن دفعتك الحالية' });
        }

        res.status(200).json({ status: 'success', data: lead });
    } catch (error) {
        res.status(500).json({ error: 'فشل في تحديث حالة العميل', details: error.message });
    }
};