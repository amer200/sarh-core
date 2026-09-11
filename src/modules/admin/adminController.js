// src/modules/admin/adminController.js
import Tenant from '../../models/Tenant.js';
import User from '../../models/User.js';
import Affiliate from '../../models/Affiliate.js';
import PaymentProof from '../../models/PaymentProof.js';
import AppModule from '../../models/AppModule.js';
import jwt from 'jsonwebtoken';

const signToken = (id, role, tenantId = null) => {
    return jwt.sign({ id, role, tenantId }, process.env.JWT_SECRET, { expiresIn: '7d' });
};

// 1. المؤشرات الكلية للمنصة (MRR, Conversion, Tenants Count)
export const getPlatformStats = async(req, res) => {
    try {
        const [
            totalTenants,
            activeTenants,
            trialTenants,
            expiredTenants,
            pendingProofs,
            approvedPayments,
            totalAffiliates,
            allModules
        ] = await Promise.all([
            Tenant.countDocuments(),
            Tenant.countDocuments({ 'subscription.status': 'active', isActive: true }),
            Tenant.countDocuments({ 'subscription.status': 'trial', isActive: true }),
            Tenant.countDocuments({ $or: [{ 'subscription.status': 'expired' }, { 'subscription.status': 'suspended' }, { isActive: false }] }),
            PaymentProof.countDocuments({ status: 'pending' }),
            PaymentProof.find({ status: 'approved' }),
            Affiliate.countDocuments(),
            AppModule.find({ isActive: true })
        ]);

        const totalRevenue = approvedPayments.reduce((acc, p) => acc + (p.amount || 0), 0);
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        const mrr = approvedPayments
            .filter(p => new Date(p.createdAt) >= thirtyDaysAgo)
            .reduce((acc, p) => acc + (p.amount || 0), 0);

        const conversionRate = totalTenants > 0 ? ((activeTenants / totalTenants) * 100).toFixed(1) : 0;

        res.status(200).json({
            status: 'success',
            data: {
                totalTenants,
                activeTenants,
                trialTenants,
                expiredTenants,
                pendingProofs,
                totalRevenue,
                mrr,
                conversionRate,
                totalAffiliates,
                availableModules: allModules
            }
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب المؤشرات الإدارية', details: error.message });
    }
};

// 2. قائمة المتاجر مع بيانات الموديولات المستقلة
export const getAllTenants = async(req, res) => {
    try {
        const { search, status, page = 1, limit = 50 } = req.query;
        let filter = {};

        if (status && status !== 'all') {
            if (status === 'active') {
                filter['subscription.status'] = 'active';
                filter.isActive = true;
            } else if (status === 'trial') {
                filter['subscription.status'] = 'trial';
                filter.isActive = true;
            } else if (status === 'expired') {
                filter.$or = [{ 'subscription.status': 'expired' }, { 'subscription.status': 'suspended' }, { isActive: false }];
            }
        }

        if (search) {
            const regex = new RegExp(search.trim(), 'i');
            filter.$or = [{ name: regex }, { subdomain: regex }, { phone: regex }];
        }

        const skip = (Number(page) - 1) * Number(limit);
        const [tenants, total] = await Promise.all([
            Tenant.find(filter).sort({ createdAt: -1 }).skip(skip).limit(Number(limit)),
            Tenant.countDocuments(filter)
        ]);

        res.status(200).json({
            status: 'success',
            data: tenants,
            pagination: { total, page: Number(page), pages: Math.ceil(total / Number(limit)) }
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب المنشآت', details: error.message });
    }
};

// 3. رادار التجديد الاستباقي (المتاجر المنتهية خلال 4 أيام)
export const getExpiringTenants = async(req, res) => {
    try {
        const thresholdDate = new Date(Date.now() + 4 * 24 * 60 * 60 * 1000);
        const expiringTenants = await Tenant.find({
            $or: [
                { 'subscription.status': 'trial', 'subscription.trialEndsAt': { $lte: thresholdDate } },
                { 'subscription.status': 'active', 'subscription.expiresAt': { $lte: thresholdDate } },
                { 'subscription.status': 'expired' },
                { 'subscription.status': 'suspended' },
                { isActive: false }
            ]
        }).sort({ 'subscription.expiresAt': 1, 'subscription.trialEndsAt': 1 }).limit(100);

        res.status(200).json({ status: 'success', data: expiringTenants });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب المتاجر المهددة بالإيقاف', details: error.message });
    }
};

// 4. إجراءات تمديد، تفعيل، تجميد، وفك تجميد المنشأة
// src/modules/admin/adminController.js

export const updateTenantSubscription = async(req, res) => {
    try {
        const { tenantId } = req.params;
        const { action, appModule, days = 7, plan = 'monthly', months } = req.body;

        const tenant = await Tenant.findById(tenantId);
        if (!tenant) return res.status(404).json({ error: 'المنشأة غير موجودة' });

        if (!tenant.subscriptions) tenant.subscriptions = {};
        if (!tenant.subscription) tenant.subscription = { status: 'trial', plan: 'trial' };

        const now = new Date();

        // 1. التحكم المستقل في تطبيق محدد (POS / Retail / Fleet)
        if (appModule && ['pos', 'retail', 'fleet', 'lounge'].includes(appModule)) {
            if (!tenant.subscriptions[appModule]) {
                tenant.subscriptions[appModule] = { status: 'inactive', plan: 'none' };
            }

            const currentSub = tenant.subscriptions[appModule];

            // أ. تفعيل اشتراك مدفوع للنظام المحدد (شهر أو سنة)
            if (action === 'activate' || action === 'activate_module') {
                const durationMonths = months ? Number(months) : (plan === 'yearly' ? 12 : 1);
                let currentExpiry = currentSub.expiresAt ? new Date(currentSub.expiresAt) : now;
                if (currentExpiry < now) currentExpiry = now;

                const newExpiry = new Date(currentExpiry);
                newExpiry.setMonth(newExpiry.getMonth() + durationMonths);

                currentSub.status = 'active';
                currentSub.plan = durationMonths >= 12 ? 'yearly' : 'monthly';
                currentSub.expiresAt = newExpiry;
                tenant.isActive = true;

                if (tenant.subscription.status === 'suspended') {
                    tenant.subscription.status = 'active';
                }

                // ب. تمديد التجربة المجانية للنظام المحدد
            } else if (action === 'extend_trial' || action === 'extend_trial_module') {
                let currentTrial = currentSub.trialEndsAt ? new Date(currentSub.trialEndsAt) : now;
                if (currentTrial < now) currentTrial = now;

                const newTrial = new Date(currentTrial);
                newTrial.setDate(newTrial.getDate() + Number(days));

                currentSub.status = 'trial';
                currentSub.plan = 'trial';
                currentSub.trialEndsAt = newTrial;
                tenant.isActive = true;

                if (tenant.subscription.status === 'suspended') {
                    tenant.subscription.status = 'trial';
                }

                // ج. إيقاف / تجميد النظام المحدد فقط (مع إبقاء باقي الأنظمة تعمل)
            } else if (action === 'freeze' || action === 'freeze_module') {
                currentSub.status = 'expired';

                // د. تعطيل النظام كلياً (غير مشترك)
            } else if (action === 'deactivate' || action === 'deactivate_module') {
                currentSub.status = 'inactive';
                currentSub.plan = 'none';
                currentSub.expiresAt = null;
                currentSub.trialEndsAt = null;

            } else {
                return res.status(400).json({ error: `إجراء غير معروف للنظام: ${action}` });
            }

            tenant.markModified('subscriptions');
            tenant.markModified('subscription');
            await tenant.save();

            return res.status(200).json({
                status: 'success',
                message: `تم تحديث اشتراك تطبيق (${appModule.toUpperCase()}) بنجاح`,
                data: tenant.subscriptions[appModule],
                tenant
            });
        }

        // 2. التحكم العام الشامل في المنشأة ككل
        if (action === 'freeze' || action === 'freeze_tenant') {
            tenant.isActive = false;
            tenant.subscription.status = 'suspended';
            ['pos', 'retail', 'fleet'].forEach(mod => {
                if (tenant.subscriptions[mod]) {
                    tenant.subscriptions[mod].status = 'expired';
                }
            });

        } else if (action === 'unfreeze' || action === 'unfreeze_tenant') {
            tenant.isActive = true;
            tenant.subscription.status = 'active';
            ['pos', 'retail'].forEach(mod => {
                if (tenant.subscriptions[mod] && tenant.subscriptions[mod].status === 'expired') {
                    tenant.subscriptions[mod].status = 'active';
                }
            });

        } else if (action === 'extend_trial') {
            const currentExpiry = tenant.subscription.trialEndsAt ? new Date(tenant.subscription.trialEndsAt) : now;
            const baseDate = currentExpiry > now ? currentExpiry : now;
            baseDate.setDate(baseDate.getDate() + Number(days));

            tenant.subscription.trialEndsAt = baseDate;
            tenant.subscription.status = 'trial';
            tenant.isActive = true;

            ['pos', 'retail'].forEach(mod => {
                if (!tenant.subscriptions[mod]) tenant.subscriptions[mod] = {};
                tenant.subscriptions[mod].status = 'trial';
                tenant.subscriptions[mod].trialEndsAt = baseDate;
            });

        } else if (action === 'activate_manual') {
            const expiresAt = new Date();
            expiresAt.setMonth(expiresAt.getMonth() + (plan === 'yearly' ? 12 : 1));

            tenant.subscription.status = 'active';
            tenant.subscription.expiresAt = expiresAt;
            tenant.subscription.plan = plan;
            tenant.isActive = true;

            ['pos', 'retail'].forEach(mod => {
                if (!tenant.subscriptions[mod]) tenant.subscriptions[mod] = {};
                tenant.subscriptions[mod].status = 'active';
                tenant.subscriptions[mod].plan = plan;
                tenant.subscriptions[mod].expiresAt = expiresAt;
            });

        } else {
            return res.status(400).json({ error: `إجراء غير معروف: ${action}` });
        }

        tenant.markModified('subscriptions');
        tenant.markModified('subscription');
        await tenant.save();

        res.status(200).json({
            status: 'success',
            message: 'تم تحديث حالة المنشأة بنجاح',
            data: {
                isActive: tenant.isActive,
                subscription: tenant.subscription,
                subscriptions: tenant.subscriptions
            },
            tenant
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل تحديث المنشأة', details: error.message });
    }
};

// 5. تحديث الحصص والموديولات المصرح بها
export const updateTenantQuotas = async(req, res) => {
    try {
        const { tenantId } = req.params;
        const { allowedModules, maxBranches, maxCashiers } = req.body;

        const updateData = {};
        if (Array.isArray(allowedModules)) updateData.allowedModules = allowedModules;
        if (maxBranches !== undefined) updateData.maxBranches = Math.max(1, Number(maxBranches));
        if (maxCashiers !== undefined) updateData.maxCashiers = Math.max(1, Number(maxCashiers));

        const tenant = await Tenant.findByIdAndUpdate(tenantId, { $set: updateData }, { new: true });
        if (!tenant) return res.status(404).json({ error: 'المنشأة غير موجودة' });

        res.status(200).json({ status: 'success', message: 'تم تحديث الحصص والتراخيص بنجاح', data: tenant });
    } catch (error) {
        res.status(500).json({ error: 'فشل تحديث الحصص', details: error.message });
    }
};

// 6. الدخول كعميل (Impersonation)
export const impersonateTenant = async(req, res) => {
    try {
        const { tenantId } = req.params;
        const tenant = await Tenant.findById(tenantId);
        if (!tenant) return res.status(404).json({ error: 'المنشأة غير موجودة' });

        let owner = await User.findOne({
            tenantId: tenant._id,
            role: { $in: ['TENANT_OWNER', 'ADMIN', 'TENANT_STAFF'] }
        });

        if (!owner) {
            return res.status(404).json({ error: 'لم يتم العثور على مستخدم مسؤول لهذه المنشأة' });
        }

        const token = signToken(owner._id, owner.role, tenant._id);

        res.status(200).json({
            status: 'success',
            message: `تم فتح جلسة معاينة لـ: ${tenant.name}`,
            data: {
                token,
                user: {
                    id: owner._id,
                    name: owner.name,
                    email: owner.email,
                    role: owner.role,
                    tenantId: { _id: tenant._id, name: tenant.name, subdomain: tenant.subdomain }
                }
            }
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل تبديل الجلسة', details: error.message });
    }
};

// 7. رفض إشعار التحويل المالي
export const rejectPaymentProof = async(req, res) => {
    try {
        const { proofId, rejectionReason } = req.body;
        const proof = await PaymentProof.findById(proofId);
        if (!proof) return res.status(404).json({ error: 'إشعار الدفع غير موجود' });

        proof.status = 'rejected';
        proof.reviewedAt = new Date();
        proof.reviewedBy = req.user._id;
        proof.notes = rejectionReason || 'تم رفض الإشعار لعدم مطابقة التحويل';
        await proof.save();

        res.status(200).json({ status: 'success', message: 'تم رفض إشعار التحويل وتحديث الحالة' });
    } catch (error) {
        res.status(500).json({ error: 'فشل رفض الإشعار', details: error.message });
    }
};

// 8. جلب المسوقين من جدول Affiliate الفعلي
export const getAllAffiliates = async(req, res) => {
    try {
        const affiliates = await Affiliate.find().sort({ createdAt: -1 });
        const data = affiliates.map(aff => {
            const currentBalance = (aff.wallet && aff.wallet.currentBalance) ? aff.wallet.currentBalance : 0;
            const totalEarned = (aff.wallet && aff.wallet.totalEarned) ? aff.wallet.totalEarned : 0;
            return {
                _id: aff._id,
                name: aff.fullName,
                email: aff.email,
                phone: aff.phone,
                referralCode: aff.referralCode || '-',
                commissionRate: (aff.commissionRate ? aff.commissionRate * 100 : 25) + '%',
                balance: currentBalance,
                totalEarned: totalEarned,
                status: aff.status || 'active'
            };
        });
        res.status(200).json({ status: 'success', data });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب المسوقين', details: error.message });
    }
};