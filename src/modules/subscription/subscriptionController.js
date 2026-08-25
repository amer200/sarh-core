import Tenant from '../../models/Tenant.js';
import PaymentProof from '../../models/PaymentProof.js';

// 1. جلب حالة اشتراك المنشأة الحالية
export const getSubscriptionStatus = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const tenant = await Tenant.findById(tenantId);

        if (!tenant) {
            return res.status(404).json({ error: 'المنشأة غير موجودة' });
        }

        const sub = tenant.subscription || {};
        const now = new Date();
        let status = sub.status || 'trial';

        // فحص انتهاء الفترة التجريبية أو الاشتراك
        if (status === 'trial' && sub.trialEndsAt && now > new Date(sub.trialEndsAt)) {
            status = 'expired';
            tenant.subscription.status = 'expired';
            await tenant.save();
        } else if (status === 'active' && sub.expiresAt && now > new Date(sub.expiresAt)) {
            status = 'expired';
            tenant.subscription.status = 'expired';
            await tenant.save();
        }

        const latestProof = await PaymentProof.findOne({ tenantId: tenant._id }).sort({ createdAt: -1 });

        res.status(200).json({
            status: 'success',
            data: {
                subscription: tenant.subscription || { status: 'trial' },
                isBlocked: status === 'expired',
                latestProof: latestProof || null
            }
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل فحص حالة الاشتراك', details: error.message });
    }
};

// 2. إرسال إثبات التحويل من العميل
export const submitPaymentProof = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const { senderPhoneOrName, amount, paymentMethod, screenshotUrl, notes } = req.body;

        if (!senderPhoneOrName || !amount || !screenshotUrl) {
            return res.status(400).json({ error: 'يرجى إكمال جميع بيانات التحويل وصورة الإشعار' });
        }

        const proof = await PaymentProof.create({
            tenantId,
            senderPhoneOrName,
            amount: Number(amount),
            paymentMethod,
            screenshotUrl,
            notes: notes || ''
        });

        // تحديث حالة المنشأة لانتظار المراجعة
        await Tenant.findByIdAndUpdate(tenantId, {
            'subscription.status': 'pending_approval'
        });

        res.status(201).json({
            status: 'success',
            message: 'تم إرسال إشعار التحويل بنجاح، سيتم تفعيل حسابك خلال 24 ساعة',
            data: proof
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل تسجيل عملية الدفع', details: error.message });
    }
};

// 3. لوحة الأدمن: جلب كل طلبات الدفع المعلقة
export const getAdminPendingProofs = async(req, res) => {
    try {
        const proofs = await PaymentProof.find({ status: 'pending' })
            .populate('tenantId', 'name subdomain phone email')
            .sort({ createdAt: -1 });

        res.status(200).json({ status: 'success', data: proofs });
    } catch (error) {
        res.status(500).json({ error: 'فشل جلب الإشعارات', details: error.message });
    }
};

// 4. لوحة الأدمن: اعتماد الدفع وتفعيل الحساب
export const approvePaymentProof = async(req, res) => {
    try {
        const { proofId, durationMonths = 1 } = req.body;

        const proof = await PaymentProof.findById(proofId);
        if (!proof) {
            return res.status(404).json({ error: 'طلب التحويل غير موجود' });
        }

        proof.status = 'approved';
        proof.reviewedAt = new Date();
        await proof.save();

        // تمديد اشتراك المنشأة من تاريخ اليوم
        const expiresAt = new Date();
        expiresAt.setMonth(expiresAt.getMonth() + Number(durationMonths));

        await Tenant.findByIdAndUpdate(proof.tenantId, {
            'subscription.status': 'active',
            'subscription.expiresAt': expiresAt,
            'subscription.plan': Number(durationMonths) >= 12 ? 'yearly' : 'monthly'
        });

        res.status(200).json({
            status: 'success',
            message: `تم تفعيل حساب المنشأة بنجاح حتى ${expiresAt.toLocaleDateString('ar-EG')}`
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل اعتماد الاشتراك', details: error.message });
    }
};