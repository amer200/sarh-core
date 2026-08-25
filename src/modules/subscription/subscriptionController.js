import Tenant from '../../models/Tenant.js';
import PaymentProof from '../../models/PaymentProof.js';

// 1. جلب حالة الاشتراك مع احتساب فترة السماح 24 ساعة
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
        let isBlocked = false;
        let graceHoursLeft = 0;

        // أ. في حالة انتظار المراجعة (تم رفع إشعار تحويل)
        if (status === 'pending_approval') {
            const graceEnd = sub.graceEndsAt ? new Date(sub.graceEndsAt) : null;
            if (graceEnd && now <= graceEnd) {
                // لا يزال داخل فترة الـ 24 ساعة -> يفتح الكاشير بشكل طبيعي
                isBlocked = false;
                graceHoursLeft = Math.max(0, Math.ceil((graceEnd.getTime() - now.getTime()) / (1000 * 60 * 60)));
            } else {
                // انقضت الـ 24 ساعة ولم يعتمد الأدمن -> يُقفل الحساب
                status = 'expired';
                isBlocked = true;
                tenant.subscription.status = 'expired';
                await tenant.save();
            }
        }
        // ب. في حالة الفترة التجريبية
        else if (status === 'trial') {
            if (sub.trialEndsAt && now > new Date(sub.trialEndsAt)) {
                status = 'expired';
                isBlocked = true;
                tenant.subscription.status = 'expired';
                await tenant.save();
            }
        }
        // ج. في حالة الاشتراك النشط
        else if (status === 'active') {
            if (sub.expiresAt && now > new Date(sub.expiresAt)) {
                status = 'expired';
                isBlocked = true;
                tenant.subscription.status = 'expired';
                await tenant.save();
            }
        }
        // د. منتهي الصلاحية
        else if (status === 'expired') {
            isBlocked = true;
        }

        const latestProof = await PaymentProof.findOne({ tenantId: tenant._id }).sort({ createdAt: -1 });

        res.status(200).json({
            status: 'success',
            data: {
                subscription: tenant.subscription,
                isBlocked,
                status,
                graceHoursLeft,
                latestProof: latestProof || null
            }
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل فحص حالة الاشتراك', details: error.message });
    }
};

// 2. إرسال إثبات التحويل وتفعيل مهلة الـ 24 ساعة فوراً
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

        // منح المنشأة 24 ساعة سماح للعمل فوراً
        const graceEndsAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

        await Tenant.findByIdAndUpdate(tenantId, {
            'subscription.status': 'pending_approval',
            'subscription.graceEndsAt': graceEndsAt
        });

        res.status(201).json({
            status: 'success',
            message: 'تم استلام الإشعار وتفعيل حسابك مؤقتاً لمدة 24 ساعة لحين مراجعة الإدارة',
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

        // تمديد الاشتراك من تاريخ اليوم
        const expiresAt = new Date();
        expiresAt.setMonth(expiresAt.getMonth() + Number(durationMonths));

        await Tenant.findByIdAndUpdate(proof.tenantId, {
            'subscription.status': 'active',
            'subscription.expiresAt': expiresAt,
            'subscription.plan': Number(durationMonths) >= 12 ? 'yearly' : 'monthly',
            $unset: { 'subscription.graceEndsAt': 1 }
        });

        res.status(200).json({
            status: 'success',
            message: `تم تفعيل اشتراك المنشأة بنجاح حتى ${expiresAt.toLocaleDateString('ar-EG')}`
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل اعتماد الاشتراك', details: error.message });
    }
};