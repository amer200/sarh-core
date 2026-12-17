// src/modules/tenant/tenantController.js
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import Tenant from '../../models/Tenant.js';
import User from '../../models/User.js';
import PendingRegistration from '../../models/PendingRegistration.js';
import PaymentProof from '../../models/PaymentProof.js';
import LoungeSession from '../lounge/models/LoungeSession.js';
import LoungeShift from '../lounge/models/LoungeShift.js';
import LoungeProduct from '../lounge/models/LoungeProduct.js';
import LoungeDirectOrder from '../lounge/models/LoungeDirectOrder.js';
import { signToken } from '../auth/authController.js';
import { normalizePhone, isValidPhone, buildPhoneLookupVariants } from '../../utils/phone.js';

const RESERVED_SUBDOMAINS = ['api', 'admin', 'www', 'sarh', 'mail', 'dashboard', 'auth', 'app', 'programs', 'lounge'];
const SUBDOMAIN_REGEX = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;
const DEFAULT_WHATSAPP_BOT_NUMBER = '201202448635';
const PENDING_TTL_MS = 15 * 60 * 1000;

export const finalizeTenantCreation = async (pendingReg) => {
    let createdTenant = null;
    try {
        const phoneVariants = buildPhoneLookupVariants(pendingReg.phone);
        const [existingSubdomain, existingEmailUser, existingEmailTenant, existingPhoneTenant] = await Promise.all([
            Tenant.findOne({ subdomain: pendingReg.subdomain }),
            User.findOne({ email: pendingReg.email }),
            Tenant.findOne({ email: pendingReg.email }),
            Tenant.findOne({ phone: { $in: phoneVariants } })
        ]);

        if (existingSubdomain || existingEmailUser || existingEmailTenant || existingPhoneTenant) {
            throw new Error('ALREADY_REGISTERED');
        }

        const trialDays = 7;
        const expiresAt = new Date();
        expiresAt.setDate(expiresAt.getDate() + trialDays);

        const targetModule = 'lounge';
        const hashedDefaultPin = await bcrypt.hash('1234', 10);

        createdTenant = await Tenant.create({
            name: pendingReg.tenantName,
            subdomain: pendingReg.subdomain,
            email: pendingReg.email,
            phone: pendingReg.phone,
            country: pendingReg.country || 'EG',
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
            name: pendingReg.name,
            email: pendingReg.email,
            password: pendingReg.passwordHash,
            role: 'TENANT_OWNER',
            tenantId: createdTenant._id
        });

        pendingReg.status = 'verified';
        pendingReg.verifiedTenantId = createdTenant._id;
        pendingReg.verifiedUserId = newUser._id;
        await pendingReg.save();

        return { tenant: createdTenant, user: newUser };
    } catch (err) {
        if (createdTenant && createdTenant._id) {
            await Tenant.findByIdAndDelete(createdTenant._id).catch(() => null);
        }
        throw err;
    }
};

export const registerTenant = async (req, res) => {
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
            typeof phone !== 'string' ||
            !name.trim() ||
            !phone.trim()
        ) {
            return res.status(400).json({ error: 'يرجى إكمال كافة الحقول الأساسية المطلوبة بما فيها رقم الموبايل' });
        }

        const cleanSubdomain = subdomain.toLowerCase().trim();
        const cleanEmail = email.toLowerCase().trim();
        const cleanName = name.trim();
        const cleanCountry = typeof country === 'string' && country.trim() ? country.trim().toUpperCase() : 'EG';
        const cleanTenantName = (typeof tenantName === 'string' && tenantName.trim()) ? tenantName.trim() : cleanName;
        const normalizedPhone = normalizePhone(phone, cleanCountry);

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

        if (!isValidPhone(normalizedPhone, cleanCountry)) {
            return res.status(400).json({ error: 'يرجى إدخال رقم موبايل مصري صحيح (مثال: 01012345678)' });
        }

        if (password.length < 6) {
            return res.status(400).json({ error: 'كلمة المرور يجب أن لا تقل عن 6 أحرف' });
        }

        const phoneVariants = buildPhoneLookupVariants(normalizedPhone);
        const [existingTenant, existingUser, existingEmailTenant, existingPhoneTenant] = await Promise.all([
            Tenant.findOne({ subdomain: cleanSubdomain }),
            User.findOne({ email: cleanEmail }),
            Tenant.findOne({ email: cleanEmail }),
            Tenant.findOne({ phone: { $in: phoneVariants } })
        ]);

        if (existingTenant) {
            return res.status(400).json({ error: 'اسم النطاق محجوز بالفعل، يرجى اختيار اسم آخر' });
        }

        if (existingUser || existingEmailTenant) {
            return res.status(400).json({ error: 'البريد الإلكتروني مسجل مسبقاً' });
        }

        if (existingPhoneTenant) {
            return res.status(400).json({ error: 'رقم الموبايل مسجل مسبقاً بصالة أخرى' });
        }

        const passwordHash = await bcrypt.hash(password, 12);
        const requireWhatsApp = Boolean(process.env.WHATSAPP_ACCESS_TOKEN) && process.env.REQUIRE_WHATSAPP_VERIFICATION !== 'false';

        // في بيئة التطوير/الاختبار (بدون WHATSAPP_ACCESS_TOKEN): إنشاء الحساب مباشرة لتسهيل الـ QA
        if (!requireWhatsApp) {
            const trialDays = 7;
            const trialExpiresAt = new Date();
            trialExpiresAt.setDate(trialExpiresAt.getDate() + trialDays);
            const hashedDefaultPin = await bcrypt.hash('1234', 10);

            const createdTenant = await Tenant.create({
                name: cleanTenantName,
                subdomain: cleanSubdomain,
                email: cleanEmail,
                phone: normalizedPhone,
                country: cleanCountry,
                currency: 'ج.م',
                taxRate: 0,
                loungePin: hashedDefaultPin,
                allowedModules: ['lounge'],
                subscription: { status: 'trial', plan: 'trial', trialEndsAt: trialExpiresAt, expiresAt: trialExpiresAt },
                subscriptions: {
                    lounge: { status: 'trial', plan: 'trial', trialEndsAt: trialExpiresAt, expiresAt: trialExpiresAt }
                }
            });

            let newUser;
            try {
                newUser = await User.create({
                    name: cleanName,
                    email: cleanEmail,
                    password: passwordHash,
                    role: 'TENANT_OWNER',
                    tenantId: createdTenant._id
                });
            } catch (userErr) {
                await Tenant.findByIdAndDelete(createdTenant._id).catch(() => null);
                throw userErr;
            }

            const token = signToken(newUser._id, newUser.role, createdTenant._id);
            return res.status(201).json({
                status: 'success',
                message: 'تم إنشاء الصالة وتفعيل التجربة المجانية بنجاح',
                token,
                data: {
                    token,
                    tenantId: createdTenant._id,
                    subdomain: createdTenant.subdomain,
                    workspaceUrl: `${(process.env.FRONTEND_URL || 'https://sarh-eg.vercel.app').replace(/\/$/, '')}/lounge`,
                    activeModule: 'lounge',
                    expiresAt: trialExpiresAt,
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
        }

        // تنظيف أي طلبات تفعيل سابقة غير مكتملة لنفس الرقم أو الإيميل
        await PendingRegistration.deleteMany({
            status: 'pending',
            $or: [{ phone: normalizedPhone }, { email: cleanEmail }, { subdomain: cleanSubdomain }]
        });

        const codeDigits = crypto.randomInt(10000, 99999);
        const verificationCode = `SARH-${codeDigits}`;
        const expiresAt = new Date(Date.now() + PENDING_TTL_MS);

        const pending = await PendingRegistration.create({
            tenantName: cleanTenantName,
            subdomain: cleanSubdomain,
            name: cleanName,
            email: cleanEmail,
            phone: normalizedPhone,
            passwordHash,
            country: cleanCountry,
            verificationCode,
            status: 'pending',
            expiresAt
        });

        const botNumber = normalizePhone(process.env.WHATSAPP_BOT_NUMBER || DEFAULT_WHATSAPP_BOT_NUMBER, 'EG') || DEFAULT_WHATSAPP_BOT_NUMBER;
        const prefillText = `تفعيل حساب صرح: ${verificationCode}`;
        const whatsappUrl = `https://wa.me/${botNumber}?text=${encodeURIComponent(prefillText)}`;

        return res.status(202).json({
            status: 'pending_verification',
            pendingVerification: true,
            message: 'أرسل رسالة التفعيل عبر واتساب لتفعيل صالتك فوراً',
            data: {
                pendingId: pending._id,
                verificationCode,
                botNumber,
                whatsappUrl,
                phone: normalizedPhone,
                expiresAt,
                expiresInSeconds: Math.round(PENDING_TTL_MS / 1000)
            }
        });
    } catch (error) {
        console.error('Register Tenant Error:', error);
        res.status(500).json({ error: 'فشل في إتمام عملية التسجيل، يرجى المحاولة لاحقاً' });
    }
};

export const getRegistrationStatus = async (req, res) => {
    try {
        const { pendingId } = req.params;
        if (!pendingId || !/^[a-fA-F0-9]{24}$/.test(pendingId)) {
            return res.status(400).json({ error: 'معرّف التفعيل غير صحيح' });
        }

        const pending = await PendingRegistration.findById(pendingId);
        if (!pending) {
            return res.status(404).json({ status: 'expired', error: 'انتهت صلاحية كود التفعيل، يرجى إعادة التسجيل' });
        }

        if (pending.status === 'pending') {
            if (pending.expiresAt < new Date()) {
                return res.status(410).json({ status: 'expired', error: 'انتهت صلاحية كود التفعيل، يرجى إعادة التسجيل' });
            }
            return res.status(200).json({
                status: 'pending',
                expiresAt: pending.expiresAt
            });
        }

        if (pending.status === 'verified' && pending.verifiedTenantId && pending.verifiedUserId) {
            const [tenant, user] = await Promise.all([
                Tenant.findById(pending.verifiedTenantId),
                User.findById(pending.verifiedUserId)
            ]);

            if (!tenant || !user) {
                return res.status(404).json({ status: 'expired', error: 'تعذر العثور على الحساب المفعّل' });
            }

            const token = signToken(user._id, user.role, tenant._id);
            return res.status(200).json({
                status: 'verified',
                token,
                data: {
                    token,
                    tenantId: tenant._id,
                    subdomain: tenant.subdomain,
                    workspaceUrl: `${(process.env.FRONTEND_URL || 'https://sarh-eg.vercel.app').replace(/\/$/, '')}/lounge`,
                    activeModule: 'lounge',
                    expiresAt: tenant.subscription?.expiresAt,
                    user: {
                        id: user._id,
                        name: user.name,
                        email: user.email,
                        role: user.role,
                        tenantId: {
                            _id: tenant._id,
                            name: tenant.name,
                            subdomain: tenant.subdomain,
                            currency: tenant.currency
                        }
                    }
                }
            });
        }

        return res.status(410).json({ status: 'expired', error: 'انتهت صلاحية طلب التسجيل' });
    } catch (error) {
        console.error('getRegistrationStatus Error:', error);
        res.status(500).json({ error: 'فشل في التحقق من حالة التفعيل' });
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
