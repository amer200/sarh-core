// src/modules/tenant/tenantController.js
import Tenant from '../../models/Tenant.js';
import User from '../../models/User.js';
import Affiliate from '../../models/Affiliate.js';
import { getTenantConnection } from '../../tenant_db/connectionManager.js';
import Order from '../../models/Order.js';
import Shift from '../../models/Shift.js';
import Product from '../../models/Product.js';
import PaymentProof from '../../models/PaymentProof.js';
import RetailSale from '../retail/models/RetailSale.js';
import RetailBranch from '../retail/models/RetailBranch.js';
import LoungeSession from '../lounge/models/LoungeSession.js'; // ✅ استيراد موديل جلسات الصالة

export const registerTenant = async(req, res) => {
    try {
        const {
            tenantName,
            subdomain,
            name,
            email,
            password,
            phone,
            country,
            activityType,
            referralCode
        } = req.body;

        const cleanSubdomain = subdomain.toLowerCase().trim();
        const existingTenant = await Tenant.findOne({ subdomain: cleanSubdomain });
        if (existingTenant) {
            return res.status(400).json({ error: 'اسم النطاق محجوز بالفعل، يرجى اختيار اسم آخر' });
        }

        const existingUser = await User.findOne({ email: email.toLowerCase().trim() });
        if (existingUser) {
            return res.status(400).json({ error: 'البريد الإلكتروني مسجل مسبقاً' });
        }

        let matchedAffiliate = null;
        if (referralCode) {
            matchedAffiliate = await Affiliate.findOne({
                referralCode: referralCode.toUpperCase().trim(),
                status: 'active'
            });
        }

        const trialDays = 7;
        const expiresAt = new Date();
        expiresAt.setDate(expiresAt.getDate() + trialDays);

        // ✅ شمول lounge لضمان تفعيل التجربة المجانية للنشاط الصحيح
        const targetModule = activityType && ['pos', 'retail', 'fleet', 'lounge'].includes(activityType) ?
            activityType :
            'pos';

        const newTenant = await Tenant.create({
            name: tenantName || name,
            subdomain: cleanSubdomain,
            email: email.toLowerCase().trim(),
            phone,
            country: country || 'EG',
            affiliateId: matchedAffiliate ? matchedAffiliate._id : null,
            allowedModules: [targetModule], // ✅ ترخيص النظام المختار
            subscriptions: {
                [targetModule]: {
                    status: 'trial',
                    plan: 'trial',
                    trialEndsAt: expiresAt,
                    expiresAt: expiresAt
                }
            }
        });

        await User.create({
            name: name,
            email: email.toLowerCase().trim(),
            password,
            role: 'TENANT_OWNER',
            tenantId: newTenant._id
        });

        // تهيئة الاتصال بقاعدة بيانات المنشأة السحابية
        await getTenantConnection(cleanSubdomain);

        res.status(201).json({
            status: 'success',
            message: 'تم إنشاء المنشأة وتفعيل الفترة التجريبية بنجاح',
            data: {
                tenantId: newTenant._id,
                subdomain: newTenant.subdomain,
                workspaceUrl: `https://${newTenant.subdomain}.sarh.cloud`,
                activeModule: targetModule,
                expiresAt: expiresAt,
                referredBy: matchedAffiliate ? matchedAffiliate.fullName : null
            }
        });

    } catch (error) {
        console.error('Register Tenant Error:', error);
        res.status(500).json({ error: 'فشل في إتمام عملية التسجيل، يرجى المحاولة لاحقاً', details: error.message });
    }
};

export const checkSubdomainAvailability = async(req, res) => {
    try {
        const { subdomain } = req.query;

        if (!subdomain) {
            return res.status(400).json({ error: 'يرجى إدخال اسم النطاق للفحص' });
        }

        const cleanSubdomain = subdomain.toLowerCase().trim();
        const reservedWords = ['api', 'admin', 'www', 'sarh', 'mail', 'dashboard', 'auth', 'app'];

        if (reservedWords.includes(cleanSubdomain)) {
            return res.status(200).json({ available: false, message: 'هذا النطاق محجوز للنظام' });
        }

        const existingTenant = await Tenant.findOne({ subdomain: cleanSubdomain });

        if (existingTenant) {
            return res.status(200).json({ available: false, message: 'اسم النطاق غير متاح' });
        }

        res.status(200).json({ available: true, message: 'اسم النطاق متاح للاستخدام' });
    } catch (error) {
        res.status(500).json({ error: 'فشل في فحص النطاق', details: error.message });
    }
};

export const getDashboardOverview = async(req, res) => {
    try {
        let tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        let tenant = null;

        if (tenantId) {
            tenant = await Tenant.findById(tenantId);
        }

        // دعم السوبر أدمن إذا دخل المعاينة بالنطاق أو المعرّف
        if (!tenant && req.user && req.user.role === 'SUPER_ADMIN') {
            const querySubdomain = req.query.subdomain || req.headers['x-tenant-subdomain'];
            const queryTenantId = req.query.tenantId;

            if (queryTenantId) {
                tenant = await Tenant.findById(queryTenantId);
            } else if (querySubdomain) {
                tenant = await Tenant.findOne({ subdomain: querySubdomain.toLowerCase().trim() });
            }
            if (tenant) tenantId = tenant._id;
        }

        if (!tenant) {
            return res.status(404).json({ error: 'المنشأة غير موجودة في النظام' });
        }

        const startOfDay = new Date();
        startOfDay.setHours(0, 0, 0, 0);

        // 1. مبيعات وفواتير وجلسات اليوم المجمعة من كافة الأنظمة (POS + Retail + Lounge)
        const [posTodayOrders, retailTodaySales, loungeTodaySessions] = await Promise.all([
            Order.find({ tenantId, createdAt: { $gte: startOfDay } }),
            RetailSale.find({ tenantId, createdAt: { $gte: startOfDay } }).catch(() => []),
            LoungeSession.find({ tenantId, status: 'closed', endTime: { $gte: startOfDay } }).catch(() => [])
        ]);

        const posRevenue = posTodayOrders.reduce((acc, order) => {
            const amt = (order.financials && order.financials.totalAmount) ? order.financials.totalAmount : 0;
            return acc + amt;
        }, 0);

        const retailRevenue = retailTodaySales.reduce((acc, sale) => {
            return acc + (sale.grandTotal || 0);
        }, 0);

        const loungeRevenue = loungeTodaySessions.reduce((sum, s) => {
            return sum + (s.totalPrice || 0);
        }, 0);

        const totalRevenueToday = Number((posRevenue + retailRevenue + loungeRevenue).toFixed(2));
        const totalOrdersToday = posTodayOrders.length + retailTodaySales.length + loungeTodaySessions.length;

        // 2. حالة الشيفت المفتوح (POS)
        const activeShift = await Shift.findOne({ tenantId, status: 'open' });
        let shiftAlert = null;
        if (activeShift) {
            const shiftHours = (Date.now() - new Date(activeShift.openedAt).getTime()) / (1000 * 60 * 60);
            shiftAlert = {
                shiftNumber: activeShift.shiftNumber,
                cashierName: activeShift.cashierName,
                openedAt: activeShift.openedAt,
                expectedCash: activeShift.expectedCash || 0,
                hoursOpen: Number(shiftHours.toFixed(1)),
                isOverdue: shiftHours >= 12
            };
        }

        // 3. نواقص المخزن
        const lowStockCount = await Product.countDocuments({
            tenantId,
            isActive: true,
            $expr: { $lte: ['$stockQuantity', '$minStockAlert'] }
        });

        // 4. الحصص المصرح بها
        const branchCount = await RetailBranch.countDocuments({ tenantId, isActive: true }).catch(() => 1);
        const quotas = {
            maxBranches: tenant.maxBranches || 1,
            currentBranches: Math.max(1, branchCount),
            maxCashiers: tenant.maxCashiers || 1,
            allowedModules: tenant.allowedModules || ['pos']
        };

        // 5. سجل آخر إيصالات سداد خاصة بهذه المنشأة
        const paymentProofs = await PaymentProof.find({ tenantId })
            .sort({ createdAt: -1 })
            .limit(10);

        // 6. الحساب الزمني الدقيق للاشتراكات المنفصلة
        const now = new Date();
        const apps = ['pos', 'retail', 'fleet', 'lounge'];
        const subscriptionsData = {};

        apps.forEach(app => {
            const sub = (tenant.subscriptions && tenant.subscriptions[app]) ? tenant.subscriptions[app] : { status: 'inactive' };
            const expiryDate = sub.expiresAt ? new Date(sub.expiresAt) : sub.trialEndsAt ? new Date(sub.trialEndsAt) : null;
            let daysLeft = 0;
            if (expiryDate) {
                daysLeft = Math.max(0, Math.ceil((expiryDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)));
            }

            const isValid = (sub.status === 'active' && expiryDate && expiryDate > now) ||
                (sub.status === 'trial' && expiryDate && expiryDate > now) ||
                (sub.status === 'pending_approval' && sub.graceEndsAt && new Date(sub.graceEndsAt) > now);

            subscriptionsData[app] = {
                status: sub.status || 'inactive',
                plan: sub.plan || 'none',
                daysLeft,
                expiryDate: expiryDate ? expiryDate.toISOString() : null,
                isBlocked: !isValid
            };
        });

        res.status(200).json({
            status: 'success',
            data: {
                tenant: {
                    name: tenant.name,
                    subdomain: tenant.subdomain,
                    currency: tenant.currency || 'ج.م',
                    phone: tenant.phone || ''
                },
                metrics: {
                    totalRevenueToday,
                    totalOrdersToday,
                    lowStockCount,
                    activeShift: shiftAlert
                },
                quotas,
                subscriptions: subscriptionsData,
                paymentProofs
            }
        });
    } catch (error) {
        console.error('getDashboardOverview Error:', error);
        res.status(500).json({ error: 'فشل استخراج مؤشرات لوحة التحكم', details: error.message });
    }
};