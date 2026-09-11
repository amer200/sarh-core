import Tenant from '../../models/Tenant.js';
import PaymentProof from '../../models/PaymentProof.js';
import Affiliate from '../../models/Affiliate.js';

// 1. فحص حالة اشتراكات جميع التطبيقات للمنشأة
export const getSubscriptionStatus = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const tenant = await Tenant.findById(tenantId);
        if (!tenant) return res.status(404).json({ error: 'المنشأة غير موجودة' });

        const now = new Date();
        const apps = ['pos', 'retail', 'fleet', 'lounge'];
        const result = {};

        let needsSave = false;
        if (!tenant.subscriptions) tenant.subscriptions = {};

        for (const app of apps) {
            const sub = tenant.subscriptions[app] || { status: 'inactive' };
            let status = sub.status || 'inactive';
            let isBlocked = false;
            let graceHoursLeft = 0;

            if (status === 'pending_approval') {
                const graceEnd = sub.graceEndsAt ? new Date(sub.graceEndsAt) : null;
                if (graceEnd && now <= graceEnd) {
                    isBlocked = false;
                    graceHoursLeft = Math.max(0, Math.ceil((graceEnd.getTime() - now.getTime()) / (1000 * 60 * 60)));
                } else {
                    status = 'expired';
                    isBlocked = true;
                    tenant.subscriptions[app].status = 'expired';
                    needsSave = true;
                }
            } else if (status === 'trial') {
                if (sub.trialEndsAt && now > new Date(sub.trialEndsAt)) {
                    status = 'expired';
                    isBlocked = true;
                    tenant.subscriptions[app].status = 'expired';
                    needsSave = true;
                }
            } else if (status === 'active') {
                if (sub.expiresAt && now > new Date(sub.expiresAt)) {
                    status = 'expired';
                    isBlocked = true;
                    tenant.subscriptions[app].status = 'expired';
                    needsSave = true;
                }
            } else if (status === 'expired' || status === 'inactive') {
                isBlocked = true;
            }

            result[app] = {
                status,
                plan: sub.plan || 'none',
                trialEndsAt: sub.trialEndsAt,
                expiresAt: sub.expiresAt,
                graceHoursLeft,
                isBlocked
            };
        }

        if (needsSave) {
            await tenant.save();
        }

        res.status(200).json({ status: 'success', data: result });
    } catch (error) {
        res.status(500).json({ error: 'فشل فحص الاشتراكات', details: error.message });
    }
};

// 2. بدء تجربة مجانية 7 أيام لتطبيق جديد
export const startAppTrial = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const { appModule } = req.body;

        if (!appModule || !['pos', 'retail', 'lounge'].includes(appModule)) {
            return res.status(400).json({ error: 'تطبيق غير صالح' });
        }
        const tenant = await Tenant.findById(tenantId);
        if (!tenant) return res.status(404).json({ error: 'المنشأة غير موجودة' });

        const currentSub = (tenant.subscriptions && tenant.subscriptions[appModule]) || {};

        if (currentSub.trialEndsAt || currentSub.status === 'active') {
            return res.status(400).json({ error: 'لقد استنفدت الفترة التجريبية لهذا التطبيق مسبقاً' });
        }

        const trialEndsAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

        if (!tenant.subscriptions) tenant.subscriptions = {};
        tenant.subscriptions[appModule] = {
            status: 'trial',
            plan: 'trial',
            trialEndsAt
        };

        await tenant.save();

        res.status(200).json({
            status: 'success',
            message: `تم بدء التجربة المجانية لتطبيق صَرْح ${appModule.toUpperCase()} لمدة 7 أيام بنجاح`,
            data: tenant.subscriptions[appModule]
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل بدء التجربة', details: error.message });
    }
};

// 3. رفع إشعار تحويل لتطبيق محدد مع منح 24 ساعة سماح فورية
export const submitPaymentProof = async(req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const { appModule = 'pos', senderPhoneOrName, amount, paymentMethod, screenshotUrl, notes } = req.body;

        if (!senderPhoneOrName || !amount || !screenshotUrl) {
            return res.status(400).json({ error: 'يرجى إكمال بيانات التحويل وصورة الإشعار' });
        }

        const proof = await PaymentProof.create({
            tenantId,
            appModule,
            senderPhoneOrName,
            amount: Number(amount),
            paymentMethod,
            screenshotUrl,
            notes: notes || ''
        });

        const graceEndsAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

        const updateQuery = {};
        updateQuery[`subscriptions.${appModule}.status`] = 'pending_approval';
        updateQuery[`subscriptions.${appModule}.graceEndsAt`] = graceEndsAt;

        await Tenant.findByIdAndUpdate(tenantId, updateQuery);

        res.status(201).json({
            status: 'success',
            message: `تم استلام إشعار الدفع لتطبيق (${appModule.toUpperCase()}) وتفعيل 24 ساعة سماح للعمل فوراً`,
            data: proof
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل تسجيل عملية الدفع', details: error.message });
    }
};

// 4. لوحة الأدمن: جلب كل طلبات الدفع المعلقة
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

// 5. اعتماد السوبر أدمن وتفعيل التطبيق المحدد وإيداع عمولة المسوق
// src/modules/subscription/subscriptionController.js

// 5. اعتماد السوبر أدمن وتفعيل التطبيق المحدد وإيداع عمولة المسوق
export const approvePaymentProof = async(req, res) => {
    try {
        const { proofId, durationMonths = 1 } = req.body;

        const proof = await PaymentProof.findById(proofId);
        if (!proof) return res.status(404).json({ error: 'طلب التحويل غير موجود' });

        if (proof.status === 'approved') {
            return res.status(400).json({ error: 'تم اعتماد هذا التحويل مسبقاً' });
        }

        // تحديث حالة إشعار الدفع
        proof.status = 'approved';
        proof.reviewedAt = new Date();
        proof.reviewedBy = req.user ? req.user._id : null;
        await proof.save();

        const expiresAt = new Date();
        expiresAt.setMonth(expiresAt.getMonth() + Number(durationMonths));

        const tenant = await Tenant.findById(proof.tenantId);
        let creditedCommission = 0;

        if (tenant) {
            if (!tenant.subscriptions) tenant.subscriptions = {};

            // 1. تفعيل الموديول المستهدف بالدفع وتحديث تاريخ انتهائه
            tenant.subscriptions[proof.appModule] = {
                status: 'active',
                plan: Number(durationMonths) >= 12 ? 'yearly' : 'monthly',
                expiresAt: expiresAt
            };

            // 2. تفعيل المنشأة ككل وإلغاء التجميد العام
            tenant.isActive = true;
            if (!tenant.subscription) {
                tenant.subscription = {};
            }
            tenant.subscription.status = 'active';
            tenant.subscription.plan = Number(durationMonths) >= 12 ? 'yearly' : 'monthly';

            // تمديد التاريخ العام إذا كان منتهياً أو أقل من تاريخ انتهاء هذا الموديول
            const currentGeneralExpiry = tenant.subscription.expiresAt ? new Date(tenant.subscription.expiresAt) : null;
            if (!currentGeneralExpiry || currentGeneralExpiry < expiresAt) {
                tenant.subscription.expiresAt = expiresAt;
            }

            // 3. ربط المسوق إذا لم يكن مسجلاً
            if (!tenant.affiliateId) {
                const latestAffiliate = await Affiliate.findOne({ status: 'active' }).sort({ createdAt: -1 });
                if (latestAffiliate) {
                    tenant.affiliateId = latestAffiliate._id;
                }
            }

            tenant.markModified('subscriptions');
            tenant.markModified('subscription');
            await tenant.save();

            // 4. احتساب وإيداع العمولة (25%) في محفظة المسوق
            if (tenant.affiliateId) {
                const affiliate = await Affiliate.findById(tenant.affiliateId);
                if (affiliate) {
                    if (!affiliate.wallet) {
                        affiliate.wallet = { totalEarned: 0, currentBalance: 0, payoutHistory: [] };
                    }

                    const rate = affiliate.commissionRate || 0.25;
                    creditedCommission = Number(((proof.amount || 250) * rate).toFixed(2));

                    affiliate.wallet.currentBalance = (Number(affiliate.wallet.currentBalance) || 0) + creditedCommission;
                    affiliate.wallet.totalEarned = (Number(affiliate.wallet.totalEarned) || 0) + creditedCommission;
                    await affiliate.save();
                }
            }
        }

        res.status(200).json({
            status: 'success',
            message: `تم اعتماد التحويل وتفعيل اشتراك (${proof.appModule.toUpperCase()}) وإيداع عمولة المسوق (${creditedCommission} ج.م) بنجاح`,
            data: {
                appModule: proof.appModule,
                expiresAt: expiresAt,
                creditedCommission: creditedCommission
            }
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل اعتماد الاشتراك وإيداع العمولة', details: error.message });
    }
};