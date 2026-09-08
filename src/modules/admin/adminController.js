// src/modules/admin/adminController.js
import Tenant from '../../models/Tenant.js';
import User from '../../models/User.js';
import PaymentProof from '../../models/PaymentProof.js';
import AppModule from '../../models/AppModule.js';
import jwt from 'jsonwebtoken';

const signToken = (id, role, tenantId = null) => {
    return jwt.sign({ id, role, tenantId }, process.env.JWT_SECRET, { expiresIn: '7d' });
};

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
            Tenant.countDocuments({ $or: [{ 'subscription.status': 'expired' }, { isActive: false }] }),
            PaymentProof.countDocuments({ status: 'pending' }),
            PaymentProof.find({ status: 'approved' }),
            User.countDocuments({ role: 'AFFILIATE' }),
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

export const getAllTenants = async(req, res) => {
    try {
        const { search, status, page = 1, limit = 50 } = req.query;
        let filter = {};

        if (status && status !== 'all') {
            filter['subscription.status'] = status;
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

export const getExpiringTenants = async(req, res) => {
    try {
        const thresholdDate = new Date(Date.now() + 4 * 24 * 60 * 60 * 1000);
        const expiringTenants = await Tenant.find({
            $or: [
                { 'subscription.status': 'trial', 'subscription.trialEndsAt': { $lte: thresholdDate } },
                { 'subscription.status': 'active', 'subscription.expiresAt': { $lte: thresholdDate } },
                { 'subscription.status': 'expired' },
                { isActive: false }
            ]
        }).sort({ 'subscription.expiresAt': 1, 'subscription.trialEndsAt': 1 }).limit(100);

        res.status(200).json({ status: 'success', data: expiringTenants });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب المتاجر المهددة بالإيقاف', details: error.message });
    }
};

export const updateTenantSubscription = async(req, res) => {
    try {
        const { tenantId } = req.params;
        const { action, days = 7, plan = 'monthly' } = req.body;

        const tenant = await Tenant.findById(tenantId);
        if (!tenant) return res.status(404).json({ error: 'المنشأة غير موجودة' });

        if (!tenant.subscription) tenant.subscription = { status: 'trial', plan: 'trial' };
        if (!tenant.subscriptions) tenant.subscriptions = {};

        if (action === 'extend_trial') {
            const currentExpiry = tenant.subscription.trialEndsAt ? new Date(tenant.subscription.trialEndsAt) : new Date();
            const baseDate = currentExpiry > new Date() ? currentExpiry : new Date();
            baseDate.setDate(baseDate.getDate() + Number(days));

            tenant.subscription.trialEndsAt = baseDate;
            tenant.subscription.status = 'trial';
            tenant.isActive = true;

            // تمديد الموديولات النشطة معها
            ['pos', 'retail'].forEach(mod => {
                if (tenant.subscriptions[mod] && tenant.subscriptions[mod].status !== 'inactive') {
                    tenant.subscriptions[mod].status = 'trial';
                    tenant.subscriptions[mod].trialEndsAt = baseDate;
                }
            });
        } else if (action === 'activate_manual') {
            const expiresAt = new Date();
            expiresAt.setMonth(expiresAt.getMonth() + (plan === 'yearly' ? 12 : 1));

            tenant.subscription.status = 'active';
            tenant.subscription.expiresAt = expiresAt;
            tenant.subscription.plan = plan;
            tenant.isActive = true;

            // تفعيل الموديولات المصرح بها للمتجر
            ['pos', 'retail'].forEach(mod => {
                if (!tenant.subscriptions[mod]) tenant.subscriptions[mod] = {};
                tenant.subscriptions[mod].status = 'active';
                tenant.subscriptions[mod].plan = plan;
                tenant.subscriptions[mod].expiresAt = expiresAt;
            });
        } else if (action === 'freeze') {
            tenant.subscription.status = 'expired';
            tenant.isActive = false;

            // تجميد كافة موديولات الكاشير فورياً
            ['pos', 'retail', 'fleet'].forEach(mod => {
                if (tenant.subscriptions[mod]) {
                    tenant.subscriptions[mod].status = 'expired';
                }
            });
        }

        tenant.markModified('subscriptions');
        tenant.markModified('subscription');
        await tenant.save();

        res.status(200).json({ status: 'success', message: 'تم تحديث حالة المنشأة بنجاح', data: tenant });
    } catch (error) {
        res.status(500).json({ error: 'فشل تحديث المنشأة', details: error.message });
    }
};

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

        res.status(200).json({ status: 'success', message: 'تم تحديث الحصص بنجاح', data: tenant });
    } catch (error) {
        res.status(500).json({ error: 'فشل تحديث الحصص', details: error.message });
    }
};

export const impersonateTenant = async(req, res) => {
    try {
        const { tenantId } = req.params;
        const tenant = await Tenant.findById(tenantId);
        if (!tenant) return res.status(404).json({ error: 'المنشأة غير موجودة' });

        // البحث عن مالك المنشأة سواء كان TENANT_OWNER أو ADMIN
        let owner = await User.findOne({
            tenantId: tenant._id,
            role: { $in: ['TENANT_OWNER', 'ADMIN', 'TENANT_STAFF'] }
        });

        if (!owner) {
            return res.status(404).json({ error: 'لم يتم العثور على حساب مستخدم مرتبط بهذه المنشأة' });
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

        res.status(200).json({ status: 'success', message: 'تم تسجيل رفض الإشعار بنجاح' });
    } catch (error) {
        res.status(500).json({ error: 'فشل رفض الإشعار', details: error.message });
    }
};

export const getAllAffiliates = async(req, res) => {
    try {
        const affiliates = await User.find({ role: 'AFFILIATE' }).select('-password').sort({ createdAt: -1 });
        res.status(200).json({ status: 'success', data: affiliates });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب المسوقين', details: error.message });
    }
};