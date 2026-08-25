import Tenant from '../../models/Tenant.js';
import User from '../../models/User.js';
import PaymentProof from '../../models/PaymentProof.js';

// 1. إحصائيات المنصة الكلية (KPIs)
export const getPlatformStats = async(req, res) => {
    try {
        const totalTenants = await Tenant.countDocuments();
        const activeTenants = await Tenant.countDocuments({ 'subscription.status': 'active' });
        const trialTenants = await Tenant.countDocuments({ 'subscription.status': 'trial' });
        const expiredTenants = await Tenant.countDocuments({ 'subscription.status': 'expired' });
        const pendingProofs = await PaymentProof.countDocuments({ status: 'pending' });

        // إجمالي الإيرادات المعتمدة
        const approvedPayments = await PaymentProof.aggregate([
            { $match: { status: 'approved' } },
            { $group: { _id: null, totalRevenue: { $sum: '$amount' } } }
        ]);

        const totalRevenue = (approvedPayments && approvedPayments[0] && approvedPayments[0].totalRevenue) || 0;

        // إجمالي المسوقين
        const totalAffiliates = await User.countDocuments({ role: 'AFFILIATE' });

        res.status(200).json({
            status: 'success',
            data: {
                totalTenants,
                activeTenants,
                trialTenants,
                expiredTenants,
                pendingProofs,
                totalRevenue,
                totalAffiliates
            }
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب الإحصائيات', details: error.message });
    }
};

// 2. جلب قائمة كل المنشآت مع فلترة وبحث
export const getAllTenants = async(req, res) => {
    try {
        const { search, status } = req.query;
        let filter = {};

        if (status && status !== 'all') {
            filter['subscription.status'] = status;
        }

        if (search) {
            filter.$or = [
                { name: { $regex: search, $options: 'i' } },
                { subdomain: { $regex: search, $options: 'i' } },
                { phone: { $regex: search, $options: 'i' } }
            ];
        }

        const tenants = await Tenant.find(filter).sort({ createdAt: -1 });
        res.status(200).json({ status: 'success', data: tenants });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب المنشآت', details: error.message });
    }
};

// 3. إجراء إداري على منشأة (تمديد تجربة / تجميد / تفعيل يدوي)
export const updateTenantSubscription = async(req, res) => {
    try {
        const { tenantId } = req.params;
        const { action, days = 7, plan = 'monthly' } = req.body;

        const tenant = await Tenant.findById(tenantId);
        if (!tenant) return res.status(404).json({ error: 'المنشأة غير موجودة' });

        if (!tenant.subscription) {
            tenant.subscription = { status: 'trial', plan: 'trial' };
        }

        if (action === 'extend_trial') {
            const currentExpiry = (tenant.subscription && tenant.subscription.trialEndsAt) ?
                new Date(tenant.subscription.trialEndsAt) :
                new Date();
            const baseDate = currentExpiry > new Date() ? currentExpiry : new Date();
            baseDate.setDate(baseDate.getDate() + Number(days));

            tenant.subscription.trialEndsAt = baseDate;
            tenant.subscription.status = 'trial';
        } else if (action === 'activate_manual') {
            const expiresAt = new Date();
            expiresAt.setMonth(expiresAt.getMonth() + (plan === 'yearly' ? 12 : 1));

            tenant.subscription.status = 'active';
            tenant.subscription.expiresAt = expiresAt;
            tenant.subscription.plan = plan;
        } else if (action === 'freeze') {
            tenant.subscription.status = 'expired';
        }

        await tenant.save();
        res.status(200).json({ status: 'success', message: 'تم تحديث حالة المنشأة بنجاح', data: tenant });
    } catch (error) {
        res.status(500).json({ error: 'فشل تحديث المنشأة', details: error.message });
    }
};

// 4. جلب كافة المسوقين ونشاطهم
export const getAllAffiliates = async(req, res) => {
    try {
        const affiliates = await User.find({ role: 'AFFILIATE' }).select('-password').sort({ createdAt: -1 });
        res.status(200).json({ status: 'success', data: affiliates });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب بيانات المسوقين', details: error.message });
    }
};