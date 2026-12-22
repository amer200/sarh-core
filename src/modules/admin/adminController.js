// src/modules/admin/adminController.js
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import Tenant from '../../models/Tenant.js';
import User from '../../models/User.js';
import DemoLead from '../../models/DemoLead.js';
import SalesLead from '../../models/SalesLead.js';
import Affiliate from '../../models/Affiliate.js';
import PaymentProof from '../../models/PaymentProof.js';
import AppModule from '../../models/AppModule.js';
import PendingRegistration from '../../models/PendingRegistration.js';
import LoungeRoom from '../lounge/models/LoungeRoom.js';
import LoungeShift from '../lounge/models/LoungeShift.js';
import LoungeProduct from '../lounge/models/LoungeProduct.js';
import LoungeSession from '../lounge/models/LoungeSession.js';
import LoungeDirectOrder from '../lounge/models/LoungeDirectOrder.js';
import LoungeRefund from '../lounge/models/LoungeRefund.js';
import RiderSurveyResponse from '../survey/RiderSurveyResponse.js';
import { finalizeTenantCreation } from '../tenant/tenantController.js';
import jwt from 'jsonwebtoken';

const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const ALL_MODULES = ['lounge', 'pos', 'retail', 'fleet'];
const ACTIVE_V1_MODULES = process.env.ENABLE_LEGACY_MODULES === 'true'
    ? ['lounge', 'pos', 'retail', 'fleet']
    : ['lounge'];

// 1. المؤشرات الكلية للمنصة باستخدام Aggregation بدلاً من تحميل صور الإيصالات في الذاكرة
export const getPlatformStats = async (req, res) => {
    try {
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

        const [
            totalTenants,
            activeTenants,
            trialTenants,
            expiredTenants,
            pendingProofs,
            pendingRegistrations,
            revenueAgg,
            totalAffiliates,
            allModules,
            aswanRiderSurveys,
            aswanRiderSurveysWithPhone
        ] = await Promise.all([
            Tenant.countDocuments(),
            Tenant.countDocuments({
                isActive: true,
                $or: [{ 'subscriptions.lounge.status': 'active' }, { 'subscription.status': 'active' }]
            }),
            Tenant.countDocuments({
                isActive: true,
                $or: [{ 'subscriptions.lounge.status': 'trial' }, { 'subscription.status': 'trial' }]
            }),
            Tenant.countDocuments({
                $or: [
                    { 'subscriptions.lounge.status': 'expired' },
                    { 'subscription.status': 'expired' },
                    { 'subscription.status': 'suspended' },
                    { isActive: false }
                ]
            }),
            PaymentProof.countDocuments({ status: 'pending' }),
            PendingRegistration.countDocuments({ status: 'pending', expiresAt: { $gt: new Date() } }),
            PaymentProof.aggregate([
                { $match: { status: 'approved' } },
                {
                    $group: {
                        _id: null,
                        totalRevenue: { $sum: { $ifNull: ['$amount', 0] } },
                        mrr: {
                            $sum: {
                                $cond: [{ $gte: ['$createdAt', thirtyDaysAgo] }, { $ifNull: ['$amount', 0] }, 0]
                            }
                        }
                    }
                }
            ]),
            Affiliate.countDocuments(),
            AppModule.find({ isActive: true }),
            RiderSurveyResponse.countDocuments({ surveySlug: 'aswan-riders' }),
            RiderSurveyResponse.countDocuments({
                surveySlug: 'aswan-riders',
                whatsappPhone: { $exists: true, $ne: '' }
            })
        ]);

        const totalRevenue = revenueAgg[0]?.totalRevenue || 0;
        const mrr = revenueAgg[0]?.mrr || 0;
        const projectedMrr = activeTenants * 250;
        const conversionRate = totalTenants > 0 ? ((activeTenants / totalTenants) * 100).toFixed(1) : 0;

        res.status(200).json({
            status: 'success',
            data: {
                totalTenants,
                activeTenants,
                trialTenants,
                expiredTenants,
                pendingProofs,
                pendingRegistrations,
                totalRevenue,
                mrr,
                projectedMrr,
                conversionRate,
                totalAffiliates,
                aswanRiderSurveys,
                aswanRiderSurveysWithPhone,
                availableModules: allModules,
                systemHealth: {
                    dbConnected: mongoose.connection.readyState === 1,
                    uptimeSec: Math.floor(process.uptime())
                }
            }
        });
    } catch (error) {
        console.error('getPlatformStats Error:', error);
        res.status(500).json({ error: 'فشل جلب المؤشرات الإدارية' });
    }
};

// 2. قائمة الصالات مع إصلاح دمج الفلاتر والبحث وتأمين Regex والصفحات
export const getAllTenants = async (req, res) => {
    try {
        const { search, status, page = 1, limit = 50 } = req.query;
        const safePage = Math.max(1, parseInt(page, 10) || 1);
        const safeLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 50));

        const conditions = [];

        if (status && status !== 'all') {
            if (status === 'active') {
                conditions.push({
                    isActive: true,
                    $or: [{ 'subscriptions.lounge.status': 'active' }, { 'subscription.status': 'active' }]
                });
            } else if (status === 'trial') {
                conditions.push({
                    isActive: true,
                    $or: [{ 'subscriptions.lounge.status': 'trial' }, { 'subscription.status': 'trial' }]
                });
            } else if (status === 'expired') {
                conditions.push({
                    $or: [
                        { 'subscriptions.lounge.status': 'expired' },
                        { 'subscription.status': 'expired' },
                        { 'subscription.status': 'suspended' },
                        { isActive: false }
                    ]
                });
            }
        }

        if (typeof search === 'string' && search.trim()) {
            const safeRegex = new RegExp(escapeRegex(search.trim().slice(0, 80)), 'i');
            conditions.push({
                $or: [{ name: safeRegex }, { subdomain: safeRegex }, { phone: safeRegex }]
            });
        }

        const filter = conditions.length > 0 ? { $and: conditions } : {};
        const skip = (safePage - 1) * safeLimit;

        const [tenants, total] = await Promise.all([
            Tenant.find(filter).sort({ createdAt: -1 }).skip(skip).limit(safeLimit).lean(),
            Tenant.countDocuments(filter)
        ]);

        const tenantIds = tenants.map((t) => t._id);
        const [roomStats, shiftStats, staffStats] = tenantIds.length > 0
            ? await Promise.all([
                LoungeRoom.aggregate([
                    { $match: { tenantId: { $in: tenantIds } } },
                    { $group: { _id: '$tenantId', count: { $sum: 1 } } }
                ]),
                LoungeShift.aggregate([
                    { $match: { tenantId: { $in: tenantIds } } },
                    { $group: { _id: '$tenantId', count: { $sum: 1 }, lastShiftAt: { $max: '$createdAt' } } }
                ]),
                User.aggregate([
                    { $match: { tenantId: { $in: tenantIds }, role: 'TENANT_STAFF' } },
                    { $group: { _id: '$tenantId', count: { $sum: 1 } } }
                ])
            ])
            : [[], [], []];

        const roomsMap = new Map(roomStats.map((r) => [String(r._id), r.count]));
        const shiftsMap = new Map(shiftStats.map((s) => [String(s._id), { count: s.count, lastShiftAt: s.lastShiftAt }]));
        const staffMap = new Map(staffStats.map((u) => [String(u._id), u.count]));

        const enrichedTenants = tenants.map((t) => {
            const tid = String(t._id);
            const shiftInfo = shiftsMap.get(tid);
            return {
                ...t,
                metrics: {
                    roomsCount: roomsMap.get(tid) || 0,
                    shiftsCount: shiftInfo?.count || 0,
                    staffCount: staffMap.get(tid) || 0,
                    lastShiftAt: shiftInfo?.lastShiftAt || null
                }
            };
        });

        res.status(200).json({
            status: 'success',
            data: enrichedTenants,
            pagination: { total, page: safePage, pages: Math.ceil(total / safeLimit) }
        });
    } catch (error) {
        console.error('getAllTenants Error:', error);
        res.status(500).json({ error: 'فشل جلب المنشآت' });
    }
};

// 3. رادار التجديد الاستباقي (الصالات المنتهية أو القريبة من الانتهاء خلال 4 أيام)
export const getExpiringTenants = async (req, res) => {
    try {
        const thresholdDate = new Date(Date.now() + 4 * 24 * 60 * 60 * 1000);
        const expiringTenants = await Tenant.find({
            $or: [
                { 'subscriptions.lounge.status': 'trial', 'subscriptions.lounge.trialEndsAt': { $lte: thresholdDate } },
                { 'subscriptions.lounge.status': 'active', 'subscriptions.lounge.expiresAt': { $lte: thresholdDate } },
                { 'subscriptions.lounge.status': 'expired' },
                { 'subscription.status': 'trial', 'subscription.trialEndsAt': { $lte: thresholdDate } },
                { 'subscription.status': 'active', 'subscription.expiresAt': { $lte: thresholdDate } },
                { 'subscription.status': 'expired' },
                { 'subscription.status': 'suspended' },
                { isActive: false }
            ]
        }).sort({ 'subscriptions.lounge.expiresAt': 1, 'subscriptions.lounge.trialEndsAt': 1, 'subscription.expiresAt': 1 }).limit(100);

        res.status(200).json({ status: 'success', data: expiringTenants });
    } catch (error) {
        console.error('getExpiringTenants Error:', error);
        res.status(500).json({ error: 'فشل جلب الصالات المهددة بالإيقاف' });
    }
};

// 4. إجراءات تمديد، تفعيل، تجميد، وفك تجميد الصالة (تشمل lounge دائماً)
export const updateTenantSubscription = async (req, res) => {
    try {
        const { tenantId } = req.params;
        const { action, appModule, days = 7, plan = 'monthly', months } = req.body || {};

        const tenant = await Tenant.findById(tenantId);
        if (!tenant) return res.status(404).json({ error: 'المنشأة غير موجودة' });

        if (!tenant.subscriptions) tenant.subscriptions = {};
        if (!tenant.subscription) tenant.subscription = { status: 'trial', plan: 'trial' };

        const now = new Date();

        // 1. التحكم المستقل في تطبيق محدد (بما في ذلك lounge)
        if (appModule && ALL_MODULES.includes(appModule)) {
            if (!tenant.subscriptions[appModule]) {
                tenant.subscriptions[appModule] = { status: 'inactive', plan: 'none' };
            }

            const currentSub = tenant.subscriptions[appModule];

            if (action === 'activate' || action === 'activate_module') {
                const durationMonths = months ? Number(months) : (plan === 'yearly' ? 12 : 1);
                if (!Number.isFinite(durationMonths) || durationMonths < 1 || durationMonths > 36) {
                    return res.status(400).json({ error: 'مدة التفعيل غير صالحة' });
                }

                let currentExpiry = currentSub.expiresAt ? new Date(currentSub.expiresAt) : now;
                if (currentExpiry < now) currentExpiry = new Date(now);

                const newExpiry = new Date(currentExpiry);
                newExpiry.setMonth(newExpiry.getMonth() + durationMonths);

                currentSub.status = 'active';
                currentSub.plan = durationMonths >= 12 ? 'yearly' : 'monthly';
                currentSub.expiresAt = newExpiry;
                currentSub.graceEndsAt = null;
                tenant.isActive = true;

                if (!Array.isArray(tenant.allowedModules)) tenant.allowedModules = [];
                if (!tenant.allowedModules.includes(appModule)) tenant.allowedModules.push(appModule);

                tenant.subscription.status = 'active';
                tenant.subscription.plan = currentSub.plan;
                if (!tenant.subscription.expiresAt || new Date(tenant.subscription.expiresAt) < newExpiry) {
                    tenant.subscription.expiresAt = newExpiry;
                }
            } else if (action === 'extend_trial' || action === 'extend_trial_module') {
                const numericDays = Number(days);
                if (!Number.isFinite(numericDays) || numericDays < 1 || numericDays > 90) {
                    return res.status(400).json({ error: 'عدد أيام المهلة غير صالح' });
                }

                let currentTrial = currentSub.trialEndsAt ? new Date(currentSub.trialEndsAt) : now;
                if (currentTrial < now) currentTrial = new Date(now);

                const newTrial = new Date(currentTrial);
                newTrial.setDate(newTrial.getDate() + numericDays);

                currentSub.status = 'trial';
                currentSub.plan = 'trial';
                currentSub.trialEndsAt = newTrial;
                currentSub.expiresAt = newTrial;
                currentSub.graceEndsAt = null;
                tenant.isActive = true;

                if (!Array.isArray(tenant.allowedModules)) tenant.allowedModules = [];
                if (!tenant.allowedModules.includes(appModule)) tenant.allowedModules.push(appModule);

                if (tenant.subscription.status !== 'active') {
                    tenant.subscription.status = 'trial';
                    tenant.subscription.trialEndsAt = newTrial;
                }
            } else if (action === 'freeze' || action === 'freeze_module') {
                currentSub.status = 'expired';
                currentSub.graceEndsAt = null;
            } else if (action === 'deactivate' || action === 'deactivate_module') {
                currentSub.status = 'inactive';
                currentSub.plan = 'none';
                currentSub.expiresAt = null;
                currentSub.trialEndsAt = null;
                currentSub.graceEndsAt = null;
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

        // 2. التحكم العام الشامل في الصالة ككل (يشمل lounge في v1)
        if (action === 'freeze' || action === 'freeze_tenant') {
            tenant.isActive = false;
            tenant.subscription.status = 'suspended';
            ALL_MODULES.forEach((mod) => {
                if (tenant.subscriptions[mod] && tenant.subscriptions[mod].status !== 'inactive') {
                    tenant.subscriptions[mod].status = 'expired';
                    tenant.subscriptions[mod].graceEndsAt = null;
                }
            });
        } else if (action === 'unfreeze' || action === 'unfreeze_tenant') {
            tenant.isActive = true;
            const fallbackExpiry = new Date(now);
            fallbackExpiry.setMonth(fallbackExpiry.getMonth() + 1);

            tenant.subscription.status = 'active';
            if (!tenant.subscription.expiresAt || new Date(tenant.subscription.expiresAt) < now) {
                tenant.subscription.expiresAt = fallbackExpiry;
            }

            ACTIVE_V1_MODULES.forEach((mod) => {
                if (!tenant.subscriptions[mod]) tenant.subscriptions[mod] = {};
                const modSub = tenant.subscriptions[mod];
                modSub.status = 'active';
                if (!modSub.expiresAt || new Date(modSub.expiresAt) < now) {
                    modSub.expiresAt = tenant.subscription.expiresAt;
                }
                if (!modSub.plan || modSub.plan === 'none') modSub.plan = 'monthly';
            });
        } else if (action === 'extend_trial') {
            const numericDays = Math.min(90, Math.max(1, Number(days) || 3));
            const loungeSub = tenant.subscriptions.lounge || {};
            const currentExpiry = loungeSub.trialEndsAt
                ? new Date(loungeSub.trialEndsAt)
                : (tenant.subscription.trialEndsAt ? new Date(tenant.subscription.trialEndsAt) : now);
            const baseDate = currentExpiry > now ? new Date(currentExpiry) : new Date(now);
            baseDate.setDate(baseDate.getDate() + numericDays);

            tenant.subscription.trialEndsAt = baseDate;
            tenant.subscription.expiresAt = baseDate;
            tenant.subscription.status = 'trial';
            tenant.isActive = true;

            ACTIVE_V1_MODULES.forEach((mod) => {
                if (!tenant.subscriptions[mod]) tenant.subscriptions[mod] = {};
                tenant.subscriptions[mod].status = 'trial';
                tenant.subscriptions[mod].plan = 'trial';
                tenant.subscriptions[mod].trialEndsAt = baseDate;
                tenant.subscriptions[mod].expiresAt = baseDate;
                tenant.subscriptions[mod].graceEndsAt = null;
            });
        } else if (action === 'activate_manual') {
            const expiresAt = new Date(now);
            expiresAt.setMonth(expiresAt.getMonth() + (plan === 'yearly' ? 12 : 1));

            tenant.subscription.status = 'active';
            tenant.subscription.expiresAt = expiresAt;
            tenant.subscription.plan = plan;
            tenant.isActive = true;

            ACTIVE_V1_MODULES.forEach((mod) => {
                if (!tenant.subscriptions[mod]) tenant.subscriptions[mod] = {};
                tenant.subscriptions[mod].status = 'active';
                tenant.subscriptions[mod].plan = plan;
                tenant.subscriptions[mod].expiresAt = expiresAt;
                tenant.subscriptions[mod].graceEndsAt = null;
            });
        } else {
            return res.status(400).json({ error: `إجراء غير معروف: ${action}` });
        }

        tenant.markModified('subscriptions');
        tenant.markModified('subscription');
        await tenant.save();

        res.status(200).json({
            status: 'success',
            message: 'تم تحديث حالة الصالة بنجاح',
            data: {
                isActive: tenant.isActive,
                subscription: tenant.subscription,
                subscriptions: tenant.subscriptions
            },
            tenant
        });
    } catch (error) {
        console.error('updateTenantSubscription Error:', error);
        res.status(500).json({ error: 'فشل تحديث المنشأة' });
    }
};

// 5. تحديث الحصص والموديولات المصرح بها
export const updateTenantQuotas = async (req, res) => {
    try {
        const { tenantId } = req.params;
        const { allowedModules, maxBranches, maxCashiers } = req.body || {};

        const updateData = {};
        if (Array.isArray(allowedModules)) updateData.allowedModules = allowedModules;
        if (maxBranches !== undefined) updateData.maxBranches = Math.max(1, Number(maxBranches) || 1);
        if (maxCashiers !== undefined) updateData.maxCashiers = Math.max(1, Number(maxCashiers) || 1);

        const tenant = await Tenant.findByIdAndUpdate(tenantId, { $set: updateData }, { new: true });
        if (!tenant) return res.status(404).json({ error: 'المنشأة غير موجودة' });

        res.status(200).json({ status: 'success', message: 'تم تحديث الحصص والتراخيص بنجاح', data: tenant });
    } catch (error) {
        console.error('updateTenantQuotas Error:', error);
        res.status(500).json({ error: 'فشل تحديث الحصص' });
    }
};

// 6. الدخول كعميل (Impersonation) بتوكن قصير المدة (2 ساعة) ومعرف المنشأة الصحيح
export const impersonateTenant = async (req, res) => {
    try {
        const { tenantId } = req.params;
        const tenant = await Tenant.findById(tenantId);
        if (!tenant) return res.status(404).json({ error: 'المنشأة غير موجودة' });

        let owner = await User.findOne({ tenantId: tenant._id, role: 'TENANT_OWNER', isActive: true });
        if (!owner) {
            owner = await User.findOne({ tenantId: tenant._id, role: 'TENANT_STAFF', isActive: true });
        }

        if (!owner) {
            return res.status(404).json({ error: 'لم يتم العثور على مستخدم نشط لهذه الصالة' });
        }

        const token = jwt.sign(
            {
                id: owner._id,
                role: owner.role,
                tenantId: tenant._id,
                impersonatedBy: req.user._id
            },
            process.env.JWT_SECRET,
            { expiresIn: '2h' }
        );

        res.status(200).json({
            status: 'success',
            message: `تم فتح جلسة معاينة لـ: ${tenant.name}`,
            data: {
                token,
                subdomain: tenant.subdomain,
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
        console.error('impersonateTenant Error:', error);
        res.status(500).json({ error: 'فشل تبديل الجلسة' });
    }
};

// 7. رفض إشعار التحويل المالي + سحب مهلة السماح فوراً
export const rejectPaymentProof = async (req, res) => {
    try {
        const { proofId, rejectionReason } = req.body || {};

        const proof = await PaymentProof.findOneAndUpdate(
            { _id: proofId, status: 'pending' },
            {
                $set: {
                    status: 'rejected',
                    reviewedAt: new Date(),
                    reviewedBy: req.user._id,
                    notes: (typeof rejectionReason === 'string' && rejectionReason.trim())
                        ? rejectionReason.trim().slice(0, 500)
                        : 'تم رفض الإشعار لعدم مطابقة التحويل'
                }
            },
            { new: true }
        );

        if (!proof) {
            const exists = await PaymentProof.findById(proofId);
            if (!exists) return res.status(404).json({ error: 'إشعار الدفع غير موجود' });
            return res.status(409).json({ error: 'تمت معالجة هذا الإشعار مسبقاً ولا يمكن رفضه الآن' });
        }

        // سحب مهلة الـ 24 ساعة وإرجاع الاشتراك لحالته الحقيقية
        const tenant = await Tenant.findById(proof.tenantId);
        if (tenant && tenant.subscriptions && tenant.subscriptions[proof.appModule]) {
            const sub = tenant.subscriptions[proof.appModule];
            const now = new Date();

            if (sub.status === 'pending_approval') {
                if (sub.expiresAt && new Date(sub.expiresAt) > now && sub.plan && sub.plan !== 'trial' && sub.plan !== 'none') {
                    sub.status = 'active';
                } else if (sub.trialEndsAt && new Date(sub.trialEndsAt) > now) {
                    sub.status = 'trial';
                } else {
                    sub.status = 'expired';
                }
                sub.graceEndsAt = null;
                tenant.markModified('subscriptions');
                await tenant.save();
            }
        }

        res.status(200).json({ status: 'success', message: 'تم رفض إشعار التحويل وإلغاء مهلة السماح بنجاح' });
    } catch (error) {
        console.error('rejectPaymentProof Error:', error);
        res.status(500).json({ error: 'فشل رفض الإشعار' });
    }
};

// 8. جلب المسوقين (مؤجل لمرحلة ما بعد v1)
export const getAllAffiliates = async (req, res) => {
    try {
        const affiliates = await Affiliate.find().sort({ createdAt: -1 });
        const data = affiliates.map((aff) => {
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
        console.error('getAllAffiliates Error:', error);
        res.status(500).json({ error: 'فشل جلب المسوقين' });
    }
};

// 9. جلب التسجيلات المعلّقة (الذين لم يرسلوا كود التفعيل على واتساب بعد)
export const getPendingRegistrations = async (req, res) => {
    try {
        const list = await PendingRegistration.find({ status: 'pending' })
            .select('-passwordHash')
            .sort({ createdAt: -1 })
            .limit(100)
            .lean();
        res.status(200).json({ status: 'success', data: list });
    } catch (error) {
        console.error('getPendingRegistrations Error:', error);
        res.status(500).json({ error: 'فشل جلب التسجيلات المعلّقة' });
    }
};

// 10. تفعيل تسجيل معلّق يدوياً من لوحة السوبر أدمن
export const activatePendingRegistration = async (req, res) => {
    try {
        const { pendingId } = req.params;
        const pending = await PendingRegistration.findById(pendingId);
        if (!pending || pending.status !== 'pending') {
            return res.status(404).json({ error: 'التسجيل المعلّق غير موجود أو تم تفعيله بالفعل' });
        }
        const { tenant } = await finalizeTenantCreation(pending);
        res.status(200).json({
            status: 'success',
            message: `تم تفعيل صالة «${tenant.name}» يدوياً بنجاح`,
            data: tenant
        });
    } catch (error) {
        console.error('activatePendingRegistration Error:', error);
        res.status(500).json({ error: error.message === 'ALREADY_REGISTERED' ? 'الرقم أو البريد مسجّل بالفعل' : 'فشل تفعيل التسجيل المعلّق' });
    }
};

// 11. حذف صالة تست بالكامل (Cascade Delete)
export const deleteTenantCascade = async (req, res) => {
    try {
        const { tenantId } = req.params;
        if (!mongoose.Types.ObjectId.isValid(tenantId)) {
            return res.status(400).json({ error: 'معرّف الصالة غير صالح' });
        }

        const tenant = await Tenant.findById(tenantId);
        if (!tenant) {
            return res.status(404).json({ error: 'الصالة غير موجودة' });
        }

        await Promise.all([
            User.deleteMany({ tenantId }),
            LoungeRoom.deleteMany({ tenantId }),
            LoungeShift.deleteMany({ tenantId }),
            LoungeProduct.deleteMany({ tenantId }),
            LoungeSession.deleteMany({ tenantId }),
            LoungeDirectOrder.deleteMany({ tenantId }),
            LoungeRefund.deleteMany({ tenantId }),
            PaymentProof.deleteMany({ tenantId }),
            Tenant.deleteOne({ _id: tenantId })
        ]);

        res.status(200).json({
            status: 'success',
            message: `تم حذف صالة «${tenant.name}» وكل بياناتها نهائياً`
        });
    } catch (error) {
        console.error('deleteTenantCascade Error:', error);
        res.status(500).json({ error: 'فشل حذف الصالة' });
    }
};

// 12. تصفير باسورد المالك أو PIN المدير للدعم السريع
export const resetTenantCredentials = async (req, res) => {
    try {
        const { tenantId } = req.params;
        const { newPassword, newPin } = req.body || {};

        if (!mongoose.Types.ObjectId.isValid(tenantId)) {
            return res.status(400).json({ error: 'معرّف الصالة غير صالح' });
        }

        const actions = [];

        if (typeof newPassword === 'string' && newPassword.trim().length >= 6) {
            const owner = await User.findOne({ tenantId, role: 'TENANT_OWNER' }).select('+password');
            if (!owner) {
                return res.status(404).json({ error: 'لم يتم العثور على حساب المالك لهذه الصالة' });
            }
            owner.password = newPassword.trim();
            await owner.save();
            actions.push('تم تحديث كلمة مرور المالك');
        }

        if (typeof newPin === 'string' && /^\d{4,8}$/.test(newPin.trim())) {
            const hashedPin = await bcrypt.hash(newPin.trim(), 10);
            await Tenant.updateOne({ _id: tenantId }, { $set: { loungeManagerPin: hashedPin } });
            actions.push('تم تحديث PIN المدير');
        }

        if (actions.length === 0) {
            return res.status(400).json({ error: 'أدخل كلمة مرور جديدة (6+ أحرف) أو PIN مدير (4-8 أرقام)' });
        }

        res.status(200).json({
            status: 'success',
            message: actions.join(' و') + ' بنجاح'
        });
    } catch (error) {
        console.error('resetTenantCredentials Error:', error);
        res.status(500).json({ error: 'فشل تحديث بيانات الدخول' });
    }
};

export const getDemoLeads = async (req, res) => {
    try {
        const leads = await DemoLead.find({})
            .sort({ lastVisitAt: -1 })
            .limit(200)
            .lean();
        res.status(200).json({ status: 'success', count: leads.length, data: leads });
    } catch (error) {
        console.error('getDemoLeads Error:', error);
        res.status(500).json({ error: 'فشل تحميل قائمة زوار الديمو' });
    }
};

export const importSalesLeads = async (req, res) => {
    try {
        const rows = Array.isArray(req.body?.leads) ? req.body.leads : [];
        if (rows.length === 0) {
            return res.status(400).json({ error: 'يرجى إرسال قائمة leads غير فارغة' });
        }

        let inserted = 0;
        let skipped = 0;
        for (const row of rows) {
            const name = String(row?.name || '').trim();
            const phone = String(row?.phone || '').replace(/[^\d]/g, '').replace(/^20/, '0');
            if (!name || !/^01[0125]\d{8}$/.test(phone)) {
                skipped += 1;
                continue;
            }
            const resUpsert = await SalesLead.updateOne(
                { phone },
                {
                    $setOnInsert: {
                        name,
                        phone,
                        city: String(row?.city || '').trim(),
                        category: String(row?.category || 'صالة ألعاب / كافيه').trim(),
                        source: String(row?.source || 'CRM').trim()
                    }
                },
                { upsert: true }
            );
            if (resUpsert.upsertedCount > 0) inserted += 1;
            else skipped += 1;
        }

        const total = await SalesLead.countDocuments();
        res.status(200).json({ status: 'success', data: { inserted, skipped, total } });
    } catch (error) {
        console.error('importSalesLeads Error:', error);
        res.status(500).json({ error: 'فشل استيراد أرقام المبيعات' });
    }
};

export const assignSalesLeadsBatch = async (req, res) => {
    try {
        const { affiliateId, count = 30 } = req.body || {};
        const batchSize = Math.min(Math.max(Number(count) || 30, 1), 100);
        if (!affiliateId || !mongoose.Types.ObjectId.isValid(affiliateId)) {
            return res.status(400).json({ error: 'يرجى اختيار مسوّقة / تيليسيلز صالحة' });
        }

        const affiliate = await Affiliate.findById(affiliateId).lean();
        if (!affiliate) {
            return res.status(404).json({ error: 'حساب المسوّقة غير موجود' });
        }

        const unassigned = await SalesLead.find({ assignedTo: null })
            .sort({ createdAt: 1 })
            .limit(batchSize)
            .select('_id')
            .lean();

        if (unassigned.length === 0) {
            return res.status(200).json({ status: 'success', data: { assignedCount: 0, message: 'لا توجد أرقام غير موزعة حالياً' } });
        }

        const ids = unassigned.map((d) => d._id);
        await SalesLead.updateMany(
            { _id: { $in: ids } },
            { $set: { assignedTo: affiliate._id, assignedAt: new Date() } }
        );

        res.status(200).json({
            status: 'success',
            data: { assignedCount: ids.length, affiliateName: affiliate.fullName }
        });
    } catch (error) {
        console.error('assignSalesLeadsBatch Error:', error);
        res.status(500).json({ error: 'فشل توزيع دفعة الأرقام' });
    }
};

export const getSalesLeadsSummary = async (req, res) => {
    try {
        const [allLeads, affiliates] = await Promise.all([
            SalesLead.find({}).sort({ updatedAt: -1 }).lean(),
            Affiliate.find({}).select('fullName phone email referralCode wallet isActive').lean()
        ]);

        const totals = {
            total: allLeads.length,
            unassigned: allLeads.filter((l) => !l.assignedTo).length,
            assigned: allLeads.filter((l) => Boolean(l.assignedTo)).length,
            contacted: allLeads.filter((l) => l.status !== 'new').length,
            interested: allLeads.filter((l) => l.status === 'interested').length,
            demo_started: allLeads.filter((l) => l.status === 'demo_started').length,
            converted: allLeads.filter((l) => l.status === 'converted').length
        };

        const affiliateStats = affiliates.map((aff) => {
            const mine = allLeads.filter((l) => l.assignedTo && String(l.assignedTo) === String(aff._id));
            return {
                _id: aff._id,
                fullName: aff.fullName,
                phone: aff.phone || '',
                referralCode: aff.referralCode,
                assignedCount: mine.length,
                contactedCount: mine.filter((l) => l.status !== 'new').length,
                interestedCount: mine.filter((l) => l.status === 'interested').length,
                demoStartedCount: mine.filter((l) => l.status === 'demo_started').length,
                convertedCount: mine.filter((l) => l.status === 'converted').length
            };
        });

        res.status(200).json({
            status: 'success',
            data: {
                totals,
                affiliates: affiliateStats,
                recentLeads: allLeads.slice(0, 50)
            }
        });
    } catch (error) {
        console.error('getSalesLeadsSummary Error:', error);
        res.status(500).json({ error: 'فشل تحميل ملخص التيليسيلز' });
    }
};
