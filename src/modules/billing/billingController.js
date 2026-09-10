// src/modules/billing/billingController.js
import AppModule from '../../models/AppModule.js';
import Tenant from '../../models/Tenant.js';
import Affiliate from '../../models/Affiliate.js';
import Invoice from '../../models/Invoice.js';
import crypto from 'crypto';

// جدول تسعير احتياطي للأنظمة في حال عدم وجود الموديول في جدول AppModule المركزي
const DEFAULT_MODULE_PRICING = {
    pos: {
        name: 'صَرْح POS للمطاعم والكافيهات',
        monthly: { EGP: 250, SAR: 249, USD: 15 },
        yearly: { EGP: 2500, SAR: 2490, USD: 150 }
    },
    lounge: {
        name: 'صَرْح Lounge للألعاب والبلايستيشن',
        monthly: { EGP: 250, SAR: 249, USD: 15 },
        yearly: { EGP: 2500, SAR: 2490, USD: 150 }
    },
    retail: {
        name: 'صَرْح Retail للملابس والتجزئة',
        monthly: { EGP: 250, SAR: 249, USD: 15 },
        yearly: { EGP: 2500, SAR: 2490, USD: 150 }
    },
    fleet: {
        name: 'صَرْح Fleet للتوصيل والأسطول',
        monthly: { EGP: 350, SAR: 349, USD: 25 },
        yearly: { EGP: 3500, SAR: 3490, USD: 250 }
    }
};

// 1. إنشاء رابط / جلسة دفع إلكتروني لتطبيق محدد (Checkout Session)
export const createCheckoutSession = async(req, res) => {
    try {
        const { tenantId, moduleKey = 'pos', plan = 'monthly', currency = 'EGP' } = req.body;

        const tenant = await Tenant.findById(tenantId);
        if (!tenant) {
            return res.status(404).json({ error: 'المنشأة غير موجودة' });
        }

        const validModuleKey = ['pos', 'retail', 'fleet', 'lounge'].includes(moduleKey) ? moduleKey : 'pos';
        const cleanCurrency = currency === 'ج.م' ? 'EGP' : currency;

        // البحث عن تسعير النظام من قاعدة البيانات مع وجود بديل احتياطي فوري
        let systemModule = await AppModule.findOne({ moduleKey: validModuleKey, isActive: true });
        let moduleName = '';
        let planPrice = 0;
        let commissionRate = 0.25;

        if (systemModule) {
            moduleName = systemModule.name;
            commissionRate = systemModule.affiliateCommissionRate || 0.25;
            const pricingObj = (systemModule.pricing && systemModule.pricing[plan]) ? systemModule.pricing[plan] : null;
            planPrice = pricingObj ? (pricingObj[cleanCurrency] || pricingObj['EGP'] || pricingObj['SAR']) : null;
        }

        // استخدام التسعير الافتراضي في حال عدم تهيئة الموديول في AppModule
        if (!planPrice && DEFAULT_MODULE_PRICING[validModuleKey]) {
            const fallback = DEFAULT_MODULE_PRICING[validModuleKey];
            moduleName = fallback.name;
            const planRates = fallback[plan] || fallback.monthly;
            planPrice = planRates[cleanCurrency] || planRates['EGP'];
        }

        if (!planPrice) {
            return res.status(400).json({ error: `خطة الأسعار غير متوفرة لعملة ${cleanCurrency}` });
        }

        const invoiceNumber = `INV-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

        // فحص ربط المسوق لاحتساب العمولة
        const matchedAffiliateId = tenant.affiliateId || (tenant.referredBy ? tenant.referredBy : null);
        let commissionData = {
            affiliateId: matchedAffiliateId,
            commissionAmount: matchedAffiliateId ? Number((planPrice * commissionRate).toFixed(2)) : 0,
            rate: commissionRate,
            paidStatus: 'none'
        };

        const invoice = await Invoice.create({
            tenantId: tenant._id,
            invoiceNumber,
            moduleKey: validModuleKey,
            amount: planPrice,
            currency: cleanCurrency,
            plan,
            status: 'pending',
            affiliateCommission: commissionData
        });

        res.status(200).json({
            status: 'success',
            data: {
                invoiceId: invoice._id,
                invoiceNumber: invoice.invoiceNumber,
                moduleKey: validModuleKey,
                moduleName,
                amount: planPrice,
                currency: cleanCurrency,
                plan,
                checkoutUrl: `http://localhost:3000/checkout?app=${validModuleKey}&invoiceId=${invoice._id}`
            }
        });

    } catch (error) {
        res.status(500).json({ error: 'فشل في إنشاء جلسة الدفع', details: error.message });
    }
};

// 2. معالجة الـ Webhook وتأكيد الدفع وتحديث اشتراك التطبيق ومحفظة المسوق
export const handlePaymentSuccessWebhook = async(req, res) => {
    try {
        // التحقق الأمني من التوقيع الرقمي للـ Webhook
        const webhookSecretHeader = req.headers['x-webhook-secret'] || req.headers['x-sarh-signature'];
        const validSecret = process.env.PAYMENT_WEBHOOK_SECRET;

        if (validSecret && webhookSecretHeader !== validSecret) {
            return res.status(403).json({ error: 'وصول غير مصرح به: رمز التحقق الرقمي للـ Webhook غير صحيح' });
        }

        const { invoiceId, paymentMethod = 'credit_card' } = req.body;

        if (!invoiceId) {
            return res.status(400).json({ error: 'معرّف الفاتورة مطلوب' });
        }

        const invoice = await Invoice.findById(invoiceId);
        if (!invoice) {
            return res.status(404).json({ error: 'الفاتورة غير موجودة' });
        }

        if (invoice.status === 'paid') {
            return res.status(200).json({ message: 'الفاتورة مدفوعة ومفعلة مسبقاً' });
        }

        // تحديث حالة الفاتورة
        invoice.status = 'paid';
        invoice.paidAt = new Date();
        invoice.paymentMethod = paymentMethod;

        // تحديد التطبيق المستهدف بالاشتراك
        const targetModule = (invoice.moduleKey && ['pos', 'retail', 'fleet'].includes(invoice.moduleKey)) ?
            invoice.moduleKey :
            (req.body.moduleKey || 'pos');

        const tenant = await Tenant.findById(invoice.tenantId);
        let currentExpiry = new Date();

        if (tenant) {
            const addedDays = invoice.plan === 'yearly' ? 365 : 30;

            if (!tenant.subscriptions) {
                tenant.subscriptions = {};
            }

            // فحص تاريخ الانتهاء الحالي للموديول المستهدف وتمديده بدقة
            const existingSub = tenant.subscriptions[targetModule];
            if (existingSub && existingSub.expiresAt) {
                const existingDate = new Date(existingSub.expiresAt);
                if (existingDate > new Date()) {
                    currentExpiry = existingDate;
                }
            }

            currentExpiry.setDate(currentExpiry.getDate() + addedDays);

            // تفعيل اشتراك التطبيق المحدد فقط دون التأثير سلباً على التطبيقات الأخرى
            tenant.subscriptions[targetModule] = {
                status: 'active',
                plan: invoice.plan,
                expiresAt: currentExpiry
            };

            // الحفاظ على حالة المنشأة العامة نشطة
            tenant.isActive = true;
            if (!tenant.subscription) {
                tenant.subscription = {};
            }
            tenant.subscription.status = 'active';
            tenant.subscription.plan = invoice.plan;

            tenant.markModified('subscriptions');
            tenant.markModified('subscription');
            await tenant.save();
        }

        // احتساب وإيداع عمولة المسوق الفورية في المحفظة
        let creditedAmount = 0;
        const targetAffiliateId = (invoice.affiliateCommission && invoice.affiliateCommission.affiliateId) ?
            invoice.affiliateCommission.affiliateId :
            (tenant && tenant.affiliateId ? tenant.affiliateId : null);

        if (targetAffiliateId) {
            const affiliate = await Affiliate.findById(targetAffiliateId);
            if (affiliate) {
                if (!affiliate.wallet) {
                    affiliate.wallet = { totalEarned: 0, currentBalance: 0, payoutHistory: [] };
                }

                const rate = affiliate.commissionRate || 0.25;
                creditedAmount = Number(((invoice.amount || 250) * rate).toFixed(2));

                affiliate.wallet.currentBalance = (Number(affiliate.wallet.currentBalance) || 0) + creditedAmount;
                affiliate.wallet.totalEarned = (Number(affiliate.wallet.totalEarned) || 0) + creditedAmount;
                await affiliate.save();

                if (!invoice.affiliateCommission) {
                    invoice.affiliateCommission = {};
                }
                invoice.affiliateCommission.affiliateId = affiliate._id;
                invoice.affiliateCommission.commissionAmount = creditedAmount;
                invoice.affiliateCommission.paidStatus = 'credited';
            }
        }

        await invoice.save();

        res.status(200).json({
            status: 'success',
            message: `تم تأكيد الدفع وتفعيل اشتراك موديول (${targetModule.toUpperCase()}) وإيداع عمولة المسوق بنجاح`,
            data: {
                invoiceNumber: invoice.invoiceNumber,
                appModule: targetModule,
                tenantSubdomain: tenant ? tenant.subdomain : null,
                newExpiryDate: currentExpiry,
                commissionCredited: creditedAmount
            }
        });

    } catch (error) {
        res.status(500).json({ error: 'فشل في معالجة عملية الدفع', details: error.message });
    }
};