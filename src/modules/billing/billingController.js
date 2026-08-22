// src/modules/billing/billingController.js
import AppModule from '../../models/AppModule.js';
import Tenant from '../../models/Tenant.js';
import Affiliate from '../../models/Affiliate.js';
import Invoice from '../../models/Invoice.js';
import crypto from 'crypto';

// 1. إنشاء رابط / جلسة دفع (Checkout Session)
export const createCheckoutSession = async(req, res) => {
    try {
        const { tenantId, moduleKey, plan = 'monthly', currency = 'SAR' } = req.body;

        const tenant = await Tenant.findById(tenantId);
        if (!tenant) {
            return res.status(404).json({ error: 'المنشأة غير موجودة' });
        }

        const targetModuleKey = moduleKey || (tenant.activeModules && tenant.activeModules[0]) || 'shipping';

        const systemModule = await AppModule.findOne({ moduleKey: targetModuleKey, isActive: true });
        if (!systemModule) {
            return res.status(404).json({ error: 'هذا النظام السحابي غير متاح أو متوقف حالياً' });
        }

        const planPricing = (systemModule.pricing && systemModule.pricing[plan]) ? systemModule.pricing[plan] : null;
        const planPrice = planPricing ? planPricing[currency] : null;

        if (!planPrice) {
            return res.status(400).json({ error: `خطة الأسعار غير متوفرة لعملة ${currency}` });
        }

        const commissionRate = systemModule.affiliateCommissionRate || 0.25;
        const invoiceNumber = `INV-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

        let commissionData = { affiliateId: null, commissionAmount: 0, rate: commissionRate, paidStatus: 'none' };
        if (tenant.affiliateId) {
            commissionData = {
                affiliateId: tenant.affiliateId,
                commissionAmount: planPrice * commissionRate,
                rate: commissionRate,
                paidStatus: 'none'
            };
        }

        const invoice = await Invoice.create({
            tenantId: tenant._id,
            invoiceNumber,
            amount: planPrice,
            currency,
            plan,
            status: 'pending',
            affiliateCommission: commissionData
        });

        res.status(200).json({
            status: 'success',
            data: {
                invoiceId: invoice._id,
                invoiceNumber: invoice.invoiceNumber,
                moduleName: systemModule.name,
                amount: planPrice,
                currency,
                plan,
                checkoutUrl: `http://localhost:3000/checkout/mock-pay?invoiceId=${invoice._id}`
            }
        });

    } catch (error) {
        res.status(500).json({ error: 'فشل في إنشاء جلسة الدفع', details: error.message });
    }
};

// 2. معالجة الـ Webhook وتأكيد الدفع وتحديث الاشتراك والمحفظة
export const handlePaymentSuccessWebhook = async(req, res) => {
    try {
        const { invoiceId, paymentMethod = 'credit_card' } = req.body;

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

        // تمديد اشتراك المنشأة
        const tenant = await Tenant.findById(invoice.tenantId);
        if (tenant) {
            const addedDays = invoice.plan === 'yearly' ? 365 : 30;
            let currentExpiry = new Date();

            if (tenant.subscription && tenant.subscription.expiresAt) {
                const existingDate = new Date(tenant.subscription.expiresAt);
                if (existingDate > new Date()) {
                    currentExpiry = existingDate;
                }
            }

            currentExpiry.setDate(currentExpiry.getDate() + addedDays);

            if (!tenant.subscription) {
                tenant.subscription = {};
            }

            tenant.subscription.status = 'active';
            tenant.subscription.plan = invoice.plan;
            tenant.subscription.expiresAt = currentExpiry;
            await tenant.save();
        }

        // احتساب وإيداع عمولة المسوق الفورية
        if (invoice.affiliateCommission && invoice.affiliateCommission.affiliateId) {
            const affiliate = await Affiliate.findById(invoice.affiliateCommission.affiliateId);
            if (affiliate) {
                if (!affiliate.wallet) {
                    affiliate.wallet = { totalEarned: 0, currentBalance: 0, payoutHistory: [] };
                }
                const commission = Number(invoice.affiliateCommission.commissionAmount) || 0;

                affiliate.wallet.currentBalance = (Number(affiliate.wallet.currentBalance) || 0) + commission;
                affiliate.wallet.totalEarned = (Number(affiliate.wallet.totalEarned) || 0) + commission;
                await affiliate.save();

                invoice.affiliateCommission.paidStatus = 'credited';
            }
        }

        await invoice.save();

        res.status(200).json({
            status: 'success',
            message: 'تم تأكيد الدفع وتفعيل اشتراك المنشأة وإيداع عمولة المسوق بنجاح',
            data: {
                invoiceNumber: invoice.invoiceNumber,
                tenantSubdomain: tenant ? tenant.subdomain : null,
                newExpiryDate: tenant && tenant.subscription ? tenant.subscription.expiresAt : null,
                commissionCredited: invoice.affiliateCommission ? invoice.affiliateCommission.commissionAmount : 0
            }
        });

    } catch (error) {
        res.status(500).json({ error: 'فشل في معالجة عملية الدفع', details: error.message });
    }
};