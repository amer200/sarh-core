// src/modules/tenant/tenantController.js
import bcrypt from 'bcryptjs';
import Tenant from '../../models/Tenant.js';
import User from '../../models/User.js';
import PaymentProof from '../../models/PaymentProof.js';
import LoungeSession from '../lounge/models/LoungeSession.js';
import LoungeShift from '../lounge/models/LoungeShift.js';
import LoungeProduct from '../lounge/models/LoungeProduct.js';
import LoungeDirectOrder from '../lounge/models/LoungeDirectOrder.js';
import { signToken } from '../auth/authController.js';

const RESERVED_SUBDOMAINS = ['api', 'admin', 'www', 'sarh', 'mail', 'dashboard', 'auth', 'app', 'programs', 'lounge'];
const SUBDOMAIN_REGEX = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;

export const registerTenant = async (req, res) => {
    let createdTenant = null;
    try {
        const {
            tenantName,
            subdomain,
            name,
            email,
            password,
            phone,
            country
        } = req.body || {};

        if (
            typeof subdomain !== 'string' ||
            typeof email !== 'string' ||
            typeof password !== 'string' ||
            typeof name !== 'string' ||
            !name.trim()
        ) {
            return res.status(400).json({ error: 'يرجى إكمال كافة الحقول الأساسية المطلوبة' });
        }

        const cleanSubdomain = subdomain.toLowerCase().trim();
        const cleanEmail = email.toLowerCase().trim();
        const cleanName = name.trim();
        const cleanTenantName = (typeof tenantName === 'string' && tenantName.trim()) ? tenantName.trim() : cleanName;

        if (!SUBDOMAIN_REGEX.test(cleanSubdomain)) {
            return res.status(400).json({
                error: 'اسم النطاق يجب أن يكون 3 أحرف على الأقل (أحرف إنجليزية صغيرة وأرقام وشرطة فقط)'
            });
        }

        if (RESERVED_SUBDOMAINS.includes(cleanSubdomain)) {
            return res.status(400).json({ error: 'هذا النطاق محجوز للنظام، يرجى اختيار اسم آخر' });
        }

        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
            return res.status(400).json({ error: 'يرجى إدخال بريد إلكتروني صحيح' });
        }

        if (password.length < 6) {
            return res.status(400).json({ error: 'كلمة المرور يجب أن لا تقل عن 6 أحرف' });
        }

        const [existingTenant, existingUser] = await Promise.all([
            Tenant.findOne({ subdomain: cleanSubdomain }),
            User.findOne({ email: cleanEmail })
        ]);

        if (existingTenant) {
            return res.status(400).json({ error: 'اسم النطاق محجوز بالفعل، يرجى اختيار اسم آخر' });
        }

        if (existingUser) {
            return res.status(400).json({ error: 'البريد الإلكتروني مسجل مسبقاً' });
        }

        const trialDays = 7;
        const expiresAt = new Date();
        expiresAt.setDate(expiresAt.getDate() + trialDays);

        // v1 موجه بالكامل لنظام صَرْح Lounge
        const targetModule = 'lounge';
        const hashedDefaultPin = await bcrypt.hash('1234', 10);

        createdTenant = await Tenant.create({
            name: cleanTenantName,
            subdomain: cleanSubdomain,
            email: cleanEmail,
            phone: typeof phone === 'string' ? phone.trim() : '',
            country: typeof country === 'string' && country.trim() ? country.trim() : 'EG',
            currency: 'ج.م',
            taxRate: 0,
            loungePin: hashedDefaultPin,
            allowedModules: [targetModule],
            subscription: {
                status: 'trial',
                plan: 'trial',
                trialEndsAt: expiresAt,
                expiresAt
            },
            subscriptions: {
                lounge: {
                    status: 'trial',
                    plan: 'trial',
                    trialEndsAt: expiresAt,
                    expiresAt
                }
            }
        });

        const newUser = await User.create({
            name: cleanName,
            email: cleanEmail,
            password,
            role: 'TENANT_OWNER',
            tenantId: createdTenant._id
        });

        const token = signToken(newUser._id, newUser.role, createdTenant._id);

        res.status(201).json({
            status: 'success',
            message: 'تم إنشاء الصالة وتفعيل التجربة المجانية لمدة 7 أيام بنجاح',
            token,
            data: {
                token,
                tenantId: createdTenant._id,
                subdomain: createdTenant.subdomain,
                workspaceUrl: `${(process.env.FRONTEND_URL || 'https://sarh-eg.vercel.app').replace(/\/$/, '')}/lounge`,
                activeModule: targetModule,
                expiresAt,
                user: {
                    id: newUser._id,
                    name: newUser.name,
                    email: newUser.email,
                    role: newUser.role,
                    tenantId: {
                        _id: createdTenant._id,
                        name: createdTenant.name,
                        subdomain: createdTenant.subdomain,
                        currency: createdTenant.currency
                    }
                }
            }
        });
    } catch (error) {
        // تنظيف المنشأة اليتيمة إذا فشل إنشاء المستخدم
        if (createdTenant && createdTenant._id) {
            await Tenant.findByIdAndDelete(createdTenant._id).catch(() => null);
        }
        console.error('Register Tenant Error:', error);
        res.status(500).json({ error: 'فشل في إتمام عملية التسجيل، يرجى المحاولة لاحقاً' });
    }
};

export const checkSubdomainAvailability = async (req, res) => {
    try {
        const { subdomain } = req.query;

        if (typeof subdomain !== 'string' || !subdomain.trim()) {
            return res.status(400).json({ error: 'يرجى إدخال اسم النطاق للفحص' });
        }

        const cleanSubdomain = subdomain.toLowerCase().trim();

        if (!SUBDOMAIN_REGEX.test(cleanSubdomain)) {
            return res.status(200).json({
                available: false,
                message: 'النطاق يجب أن يكون 3 أحرف على الأقل (أحرف إنجليزية وأرقام فقط)'
            });
        }

        if (RESERVED_SUBDOMAINS.includes(cleanSubdomain)) {
            return res.status(200).json({ available: false, message: 'هذا النطاق محجوز للنظام' });
        }

        const existingTenant = await Tenant.findOne({ subdomain: cleanSubdomain });
        if (existingTenant) {
            return res.status(200).json({ available: false, message: 'اسم النطاق غير متاح' });
        }

        res.status(200).json({ available: true, message: 'اسم النطاق متاح للاستخدام' });
    } catch (error) {
        console.error('checkSubdomainAvailability Error:', error);
        res.status(500).json({ error: 'فشل في فحص النطاق' });
    }
};

export const getDashboardOverview = async (req, res) => {
    try {
        let tenantId = req.tenantId || (req.tenant && req.tenant._id) || (req.user && req.user.tenantId);
        let tenant = null;

        if (tenantId) {
            tenant = await Tenant.findById(tenantId);
        }

        if (!tenant && req.user && req.user.role === 'SUPER_ADMIN') {
            const querySubdomain = req.query.subdomain || req.headers['x-tenant-subdomain'];
            const queryTenantId = req.query.tenantId;

            if (queryTenantId) {
                tenant = await Tenant.findById(queryTenantId);
            } else if (typeof querySubdomain === 'string' && querySubdomain.trim()) {
                tenant = await Tenant.findOne({ subdomain: querySubdomain.toLowerCase().trim() });
            }
            if (tenant) tenantId = tenant._id;
        }

        if (!tenant) {
            return res.status(404).json({ error: 'المنشأة غير موجودة في النظام' });
        }

        const startOfDay = new Date();
        startOfDay.setHours(0, 0, 0, 0);

        const [loungeTodaySessions, loungeTodayDirectOrders, activeShift, lowStockCount, paymentProofs] = await Promise.all([
            LoungeSession.find({ tenantId, status: 'closed', endTime: { $gte: startOfDay } }).catch(() => []),
            LoungeDirectOrder.find({ tenantId, createdAt: { $gte: startOfDay } }).catch(() => []),
            LoungeShift.findOne({ tenantId, status: 'open' }).catch(() => null),
            LoungeProduct.countDocuments({ tenantId, isActive: true, isCountable: true, stock: { $lte: 5 } }).catch(() => 0),
            PaymentProof.find({ tenantId }).sort({ createdAt: -1 }).limit(10)
        ]);

        const sessionsRevenue = loungeTodaySessions.reduce((sum, s) => sum + (s.totalPrice || 0), 0);
        const directRevenue = loungeTodayDirectOrders.reduce((sum, o) => sum + (o.totalAmount || 0), 0);
        const totalRevenueToday = Number((sessionsRevenue + directRevenue).toFixed(2));
        const totalOrdersToday = loungeTodaySessions.length + loungeTodayDirectOrders.length;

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

        const now = new Date();
        const sub = (tenant.subscriptions && tenant.subscriptions.lounge) ? tenant.subscriptions.lounge : { status: 'inactive' };
        const expiryDate = sub.expiresAt ? new Date(sub.expiresAt) : sub.trialEndsAt ? new Date(sub.trialEndsAt) : null;
        const daysLeft = expiryDate
            ? Math.max(0, Math.ceil((expiryDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)))
            : 0;

        const isValid =
            (sub.status === 'active' && expiryDate && expiryDate > now) ||
            (sub.status === 'trial' && expiryDate && expiryDate > now) ||
            (sub.status === 'pending_approval' && sub.graceEndsAt && new Date(sub.graceEndsAt) > now);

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
                quotas: {
                    maxBranches: tenant.maxBranches || 1,
                    currentBranches: 1,
                    maxCashiers: tenant.maxCashiers || 1,
                    allowedModules: tenant.allowedModules || ['lounge']
                },
                subscriptions: {
                    lounge: {
                        status: sub.status || 'inactive',
                        plan: sub.plan || 'none',
                        daysLeft,
                        expiryDate: expiryDate ? expiryDate.toISOString() : null,
                        isBlocked: !isValid
                    }
                },
                paymentProofs
            }
        });
    } catch (error) {
        console.error('getDashboardOverview Error:', error);
        res.status(500).json({ error: 'فشل استخراج مؤشرات لوحة التحكم' });
    }
};
