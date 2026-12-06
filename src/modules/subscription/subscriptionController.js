import Tenant from '../../models/Tenant.js';
import PaymentProof from '../../models/PaymentProof.js';

const ALLOWED_V1_MODULES = process.env.ENABLE_LEGACY_MODULES === 'true'
    ? ['lounge', 'pos', 'retail', 'fleet']
    : ['lounge'];

const isValidScreenshotUrl = (val) => {
    if (typeof val !== 'string') return false;
    const trimmed = val.trim();
    if (!trimmed || trimmed.length > 5 * 1024 * 1024) return false;
    if (/^https?:\/\/\S+$/i.test(trimmed)) return true;
    if (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) return true;
    return false;
};

// 1. فحص حالة اشتراكات التطبيقات للمنشأة
export const getSubscriptionStatus = async (req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const tenant = await Tenant.findById(tenantId);
        if (!tenant) return res.status(404).json({ error: 'المنشأة غير موجودة' });

        const now = new Date();
        const isSuspended = !tenant.isActive || (tenant.subscription && tenant.subscription.status === 'suspended');
        const apps = ['lounge', 'pos', 'retail', 'fleet'];
        const result = {};

        let needsSave = false;
        if (!tenant.subscriptions) tenant.subscriptions = {};

        for (const app of apps) {
            const sub = tenant.subscriptions[app] || { status: 'inactive' };
            let status = sub.status || 'inactive';
            let isBlocked = false;
            let graceHoursLeft = 0;

            if (isSuspended) {
                isBlocked = true;
            } else if (status === 'pending_approval') {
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
                const trialEnd = sub.trialEndsAt || sub.expiresAt;
                if (!trialEnd || now > new Date(trialEnd)) {
                    status = 'expired';
                    isBlocked = true;
                    tenant.subscriptions[app].status = 'expired';
                    needsSave = true;
                }
            } else if (status === 'active') {
                if (!sub.expiresAt || now > new Date(sub.expiresAt)) {
                    status = 'expired';
                    isBlocked = true;
                    tenant.subscriptions[app].status = 'expired';
                    needsSave = true;
                }
            } else {
                isBlocked = true;
            }

            result[app] = {
                status: isSuspended ? 'suspended' : status,
                plan: sub.plan || 'none',
                trialEndsAt: sub.trialEndsAt || null,
                expiresAt: sub.expiresAt || null,
                graceEndsAt: sub.graceEndsAt || null,
                graceHoursLeft,
                isBlocked
            };
        }

        if (needsSave) {
            tenant.markModified('subscriptions');
            await tenant.save();
        }

        res.status(200).json({ status: 'success', data: result });
    } catch (error) {
        console.error('getSubscriptionStatus Error:', error);
        res.status(500).json({ error: 'فشل فحص الاشتراكات' });
    }
};

// 2. بدء تجربة مجانية 7 أيام (محصورة بـ Lounge في v1)
export const startAppTrial = async (req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const { appModule = 'lounge' } = req.body || {};

        if (!ALLOWED_V1_MODULES.includes(appModule)) {
            return res.status(400).json({ error: 'هذا التطبيق غير متاح حالياً في النسخة الحالية' });
        }

        const tenant = await Tenant.findById(tenantId);
        if (!tenant) return res.status(404).json({ error: 'المنشأة غير موجودة' });

        if (!tenant.isActive || (tenant.subscription && tenant.subscription.status === 'suspended')) {
            return res.status(403).json({ error: 'حساب المنشأة موقوف إدارياً' });
        }

        const currentSub = (tenant.subscriptions && tenant.subscriptions[appModule]) || {};

        if (currentSub.trialEndsAt || currentSub.status === 'active') {
            return res.status(400).json({ error: 'لقد استنفدت الفترة التجريبية لهذا التطبيق مسبقاً' });
        }

        const trialEndsAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

        if (!tenant.subscriptions) tenant.subscriptions = {};
        tenant.subscriptions[appModule] = {
            status: 'trial',
            plan: 'trial',
            trialEndsAt,
            expiresAt: trialEndsAt
        };

        if (!Array.isArray(tenant.allowedModules)) tenant.allowedModules = [];
        if (!tenant.allowedModules.includes(appModule)) {
            tenant.allowedModules.push(appModule);
        }

        tenant.markModified('subscriptions');
        await tenant.save();

        res.status(200).json({
            status: 'success',
            message: 'تم بدء التجربة المجانية لنظام صَرْح Lounge لمدة 7 أيام بنجاح',
            data: tenant.subscriptions[appModule]
        });
    } catch (error) {
        console.error('startAppTrial Error:', error);
        res.status(500).json({ error: 'فشل بدء التجربة' });
    }
};

// 3. رفع إشعار تحويل لتطبيق محدد مع حماية ضد تكرار فترات السماح
export const submitPaymentProof = async (req, res) => {
    try {
        const tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        const {
            appModule = 'lounge',
            senderPhoneOrName,
            amount,
            paymentMethod = 'instapay',
            screenshotUrl,
            notes
        } = req.body || {};

        if (!ALLOWED_V1_MODULES.includes(appModule)) {
            return res.status(400).json({ error: 'هذا التطبيق غير متاح في النسخة الحالية' });
        }

        if (typeof senderPhoneOrName !== 'string' || !senderPhoneOrName.trim()) {
            return res.status(400).json({ error: 'يرجى إدخال اسم أو رقم المحوّل' });
        }

        const numericAmount = Number(amount);
        if (!Number.isFinite(numericAmount) || numericAmount <= 0 || numericAmount > 1000000) {
            return res.status(400).json({ error: 'يرجى إدخال مبلغ تحويل صحيح أكبر من صفر' });
        }

        const allowedMethods = ['instapay', 'e_wallet', 'vodafone_cash', 'bank_transfer'];
        const cleanMethod = allowedMethods.includes(paymentMethod) ? paymentMethod : 'instapay';

        if (!isValidScreenshotUrl(screenshotUrl)) {
            return res.status(400).json({ error: 'يرجى إرفاق صورة إيصال صالحة (صورة مرفوعة أو رابط https صحيح)' });
        }

        // منع إرسال طلبات متكررة لاستغلال مهلة الـ 24 ساعة
        const existingPending = await PaymentProof.findOne({
            tenantId,
            appModule,
            status: 'pending'
        });

        if (existingPending) {
            return res.status(409).json({
                error: 'يوجد بالفعل إيصال تحويل قيد المراجعة لهذه الصالة. يرجى انتظار اعتماد الإدارة.'
            });
        }

        const proof = await PaymentProof.create({
            tenantId,
            appModule,
            senderPhoneOrName: senderPhoneOrName.trim().slice(0, 120),
            amount: numericAmount,
            paymentMethod: cleanMethod,
            screenshotUrl: screenshotUrl.trim(),
            notes: typeof notes === 'string' ? notes.trim().slice(0, 500) : ''
        });

        const tenant = await Tenant.findById(tenantId);
        const isSuspended = tenant && (!tenant.isActive || (tenant.subscription && tenant.subscription.status === 'suspended'));

        // إذا كان الحساب مجمداً إدارياً لا تُمنح مهلة سماح تلقائية قبل مراجعة الإدارة
        if (tenant && !isSuspended) {
            const graceEndsAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
            const updateQuery = {};
            updateQuery[`subscriptions.${appModule}.status`] = 'pending_approval';
            updateQuery[`subscriptions.${appModule}.graceEndsAt`] = graceEndsAt;
            await Tenant.findByIdAndUpdate(tenantId, { $set: updateQuery });
        }

        res.status(201).json({
            status: 'success',
            message: isSuspended
                ? 'تم استلام إشعار الدفع بنجاح وسيتم تفعيل الصالة فور مراجعة الإدارة.'
                : 'تم استلام إشعار الدفع لنظام صَرْح Lounge وتفعيل 24 ساعة سماح للعمل لحين الاعتماد.',
            data: proof
        });
    } catch (error) {
        console.error('submitPaymentProof Error:', error);
        res.status(500).json({ error: 'فشل تسجيل عملية الدفع' });
    }
};

// 4. لوحة السوبر أدمن: جلب كل طلبات الدفع المعلقة
export const getAdminPendingProofs = async (req, res) => {
    try {
        const proofs = await PaymentProof.find({ status: 'pending' })
            .populate('tenantId', 'name subdomain phone email')
            .sort({ createdAt: -1 });

        res.status(200).json({ status: 'success', data: proofs });
    } catch (error) {
        console.error('getAdminPendingProofs Error:', error);
        res.status(500).json({ error: 'فشل جلب الإشعارات' });
    }
};

// 5. اعتماد السوبر أدمن الذري وتفعيل اشتراك الصالة (بدون تعيين مسوّق عشوائي)
export const approvePaymentProof = async (req, res) => {
    try {
        const { proofId, durationMonths = 1 } = req.body || {};
        const months = Number(durationMonths);

        if (!proofId || !Number.isFinite(months) || months < 1 || months > 36) {
            return res.status(400).json({ error: 'بيانات الاعتماد أو مدة الاشتراك غير صالحة' });
        }

        // انتقال ذري من pending -> approved لمنع الاعتماد المزدوج
        const proof = await PaymentProof.findOneAndUpdate(
            { _id: proofId, status: 'pending' },
            {
                $set: {
                    status: 'approved',
                    reviewedAt: new Date(),
                    reviewedBy: req.user ? req.user._id : null
                }
            },
            { new: true }
        );

        if (!proof) {
            const exists = await PaymentProof.findById(proofId);
            if (!exists) return res.status(404).json({ error: 'طلب التحويل غير موجود' });
            return res.status(409).json({ error: 'تمت معالجة هذا التحويل مسبقاً' });
        }

        const tenant = await Tenant.findById(proof.tenantId);
        const now = new Date();
        let expiresAt = new Date(now);
        expiresAt.setMonth(expiresAt.getMonth() + months);

        if (tenant) {
            if (!tenant.subscriptions) tenant.subscriptions = {};
            const existingSub = tenant.subscriptions[proof.appModule] || {};

            // التمديد يبدأ من تاريخ الانتهاء الحالي إذا كان لا يزال سارياً في المستقبل
            const baseExpiry = existingSub.expiresAt && new Date(existingSub.expiresAt) > now
                ? new Date(existingSub.expiresAt)
                : new Date(now);
            baseExpiry.setMonth(baseExpiry.getMonth() + months);
            expiresAt = baseExpiry;

            const planType = months >= 12 ? 'yearly' : 'monthly';

            // الاحتفاظ بـ trialEndsAt حتى لا يتمكن المستخدم من استعادة فترة تجريبية جديدة
            tenant.subscriptions[proof.appModule] = {
                status: 'active',
                plan: planType,
                trialEndsAt: existingSub.trialEndsAt || now,
                expiresAt,
                graceEndsAt: null
            };

            if (!Array.isArray(tenant.allowedModules)) tenant.allowedModules = [];
            if (!tenant.allowedModules.includes(proof.appModule)) {
                tenant.allowedModules.push(proof.appModule);
            }

            tenant.isActive = true;
            if (!tenant.subscription) tenant.subscription = {};
            tenant.subscription.status = 'active';
            tenant.subscription.plan = planType;
            const currentGeneralExpiry = tenant.subscription.expiresAt ? new Date(tenant.subscription.expiresAt) : null;
            if (!currentGeneralExpiry || currentGeneralExpiry < expiresAt) {
                tenant.subscription.expiresAt = expiresAt;
            }

            tenant.markModified('subscriptions');
            tenant.markModified('subscription');
            await tenant.save();
        }

        res.status(200).json({
            status: 'success',
            message: `تم اعتماد التحويل وتفعيل اشتراك (${proof.appModule.toUpperCase()}) لمدة ${months} شهر بنجاح`,
            data: {
                appModule: proof.appModule,
                expiresAt
            }
        });
    } catch (error) {
        console.error('approvePaymentProof Error:', error);
        res.status(500).json({ error: 'فشل اعتماد الاشتراك' });
    }
};
