// src/modules/auth/authController.js
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import User from '../../models/User.js';
import Tenant from '../../models/Tenant.js';
import PasswordReset from '../../models/PasswordReset.js';
import DemoLead from '../../models/DemoLead.js';
import RestaurantTable from '../../models/RestaurantTable.js';
import Product from '../../models/Product.js';
import LoungeRoom from '../lounge/models/LoungeRoom.js';
import LoungeProduct from '../lounge/models/LoungeProduct.js';
import { normalizePhone, buildPhoneLookupVariants } from '../../utils/phone.js';

const WHATSAPP_BOT_NUMBER = process.env.WHATSAPP_BOT_NUMBER || '201202448635';

export const signToken = (id, role, tenantId = null, extraClaims = {}) => {
    return jwt.sign({ id, role, tenantId, ...extraClaims }, process.env.JWT_SECRET, {
        expiresIn: process.env.JWT_EXPIRES_IN || '7d'
    });
};

export const login = async (req, res) => {
    try {
        const { email, identifier, password } = req.body || {};
        const rawLogin = typeof identifier === 'string' && identifier.trim() ? identifier.trim() : (typeof email === 'string' ? email.trim() : '');

        if (!rawLogin || typeof password !== 'string' || !password) {
            return res.status(400).json({ error: 'يرجى إدخال البريد الإلكتروني أو رقم الموبايل وكلمة المرور' });
        }

        let user = null;
        if (rawLogin.includes('@')) {
            user = await User.findOne({ email: rawLogin.toLowerCase() })
                .select('+password')
                .populate('tenantId', 'name subdomain currency country phone isActive subscription subscriptions allowedModules');
        } else {
            const normalized = normalizePhone(rawLogin, 'EG');
            const variants = buildPhoneLookupVariants(normalized);
            if (variants.length > 0) {
                user = await User.findOne({ phone: { $in: variants } })
                    .select('+password')
                    .populate('tenantId', 'name subdomain currency country phone isActive subscription subscriptions allowedModules');
            }
            // fallback للمالكين القدامى المسجل رقمهم في جدول Tenant فقط
            if (!user && variants.length > 0) {
                const tenant = await Tenant.findOne({ phone: { $in: variants } }).select('_id').lean();
                if (tenant) {
                    user = await User.findOne({ tenantId: tenant._id, role: 'TENANT_OWNER' })
                        .select('+password')
                        .populate('tenantId', 'name subdomain currency country phone isActive subscription subscriptions allowedModules');
                }
            }
        }

        if (!user || !(await user.comparePassword(password))) {
            return res.status(401).json({ error: 'بيانات الدخول غير صحيحة' });
        }

        if (!user.isActive) {
            return res.status(403).json({ error: 'هذا الحساب موقوف حالياً. يرجى التواصل مع الإدارة.' });
        }

        const tenantId = user.tenantId ? user.tenantId._id : null;
        const token = signToken(user._id, user.role, tenantId);

        res.status(200).json({
            status: 'success',
            token,
            data: {
                id: user._id,
                name: user.name,
                email: user.email,
                phone: user.phone || '',
                role: user.role,
                tenantId: user.tenantId,
                affiliateId: user.affiliateId
            }
        });
    } catch (error) {
        console.error('Login Error:', error);
        res.status(500).json({ error: 'فشل تسجيل الدخول' });
    }
};

const DEMO_SUBDOMAIN = 'demo-sandbox';
const DEMO_EMAIL = 'demo-sandbox@sarh.cloud';
const DEMO_RATE_WINDOW_MS = 15 * 60 * 1000;
const DEMO_RATE_MAX = 10;
const demoRateMap = new Map();

function isDemoRateLimited(ip) {
    const key = ip || 'unknown';
    const now = Date.now();
    const entry = demoRateMap.get(key);
    if (!entry || now - entry.windowStart > DEMO_RATE_WINDOW_MS) {
        demoRateMap.set(key, { count: 1, windowStart: now });
        return false;
    }
    entry.count += 1;
    if (entry.count > DEMO_RATE_MAX) {
        return true;
    }
    return false;
}

async function ensureDemoSandbox() {
    let tenant = await Tenant.findOne({ subdomain: DEMO_SUBDOMAIN });
    if (!tenant) {
        const farFuture = new Date(Date.now() + 365 * 5 * 24 * 60 * 60 * 1000);
        tenant = await Tenant.create({
            name: 'صالة صَرْح التجريبية (Demo)',
            subdomain: DEMO_SUBDOMAIN,
            email: DEMO_EMAIL,
            country: 'EG',
            currency: 'ج.م',
            isActive: true,
            allowedModules: ['lounge'],
            subscription: {
                status: 'active',
                plan: 'yearly',
                expiresAt: farFuture
            },
            subscriptions: {
                lounge: {
                    status: 'active',
                    plan: 'yearly',
                    expiresAt: farFuture
                }
            }
        });
    }

    let user = await User.findOne({ email: DEMO_EMAIL }).populate(
        'tenantId',
        'name subdomain currency country phone isActive subscription subscriptions allowedModules'
    );
    if (!user) {
        await User.create({
            name: 'زائر الديمو',
            email: DEMO_EMAIL,
            password: crypto.randomBytes(16).toString('hex'),
            role: 'TENANT_OWNER',
            tenantId: tenant._id,
            isActive: true
        });
        user = await User.findOne({ email: DEMO_EMAIL }).populate(
            'tenantId',
            'name subdomain currency country phone isActive subscription subscriptions allowedModules'
        );
    }

    const existingRooms = await RestaurantTable.countDocuments({ tenantId: tenant._id });
    if (existingRooms === 0) {
        await RestaurantTable.insertMany([
            { tenantId: tenant._id, name: 'PS5 - VIP 1', type: 'PS5', singleRate: 50, multiRate: 70, status: 'AVAILABLE' },
            { tenantId: tenant._id, name: 'PS5 - Room 2', type: 'PS5', singleRate: 45, multiRate: 65, status: 'AVAILABLE' },
            { tenantId: tenant._id, name: 'PS4 - Room 3', type: 'PS4', singleRate: 30, multiRate: 45, status: 'AVAILABLE' },
            { tenantId: tenant._id, name: 'بلياردو 1', type: 'BILLIARDS', singleRate: 40, multiRate: 40, status: 'AVAILABLE' },
            { tenantId: tenant._id, name: 'ترابيزة كافيه 1', type: 'CAFE', singleRate: 0, multiRate: 0, status: 'AVAILABLE' }
        ]).catch(() => {});
    }

    const existingProducts = await Product.countDocuments({ tenantId: tenant._id });
    if (existingProducts === 0) {
        await Product.insertMany([
            { tenantId: tenant._id, name: 'بيبسي كانز', price: 20, costPrice: 12, category: 'مشروبات باردة', stock: 48, trackStock: true },
            { tenantId: tenant._id, name: 'قهوة تركي', price: 25, costPrice: 6, category: 'مشروبات ساخنة', stock: 0, trackStock: false },
            { tenantId: tenant._id, name: 'شاي', price: 15, costPrice: 3, category: 'مشروبات ساخنة', stock: 0, trackStock: false },
            { tenantId: tenant._id, name: 'إندومي', price: 30, costPrice: 14, category: 'سناكس', stock: 24, trackStock: true }
        ]).catch(() => {});
    }

    const existingLoungeRooms = await LoungeRoom.countDocuments({ tenantId: tenant._id, isActive: true });
    if (existingLoungeRooms === 0) {
        await LoungeRoom.insertMany([
            {
                tenantId: tenant._id,
                name: 'PS5 - VIP 1',
                category: 'بلايستيشن',
                icon: '👑',
                billingMode: 'ps',
                deviceType: 'PS',
                supportsPS4: false,
                supportsPS5: true,
                rates: { ps4Single: 30, ps4Multi: 45, ps5Single: 50, ps5Multi: 70, simPrice: 60 },
                qrToken: crypto.randomBytes(8).toString('hex')
            },
            {
                tenantId: tenant._id,
                name: 'PS5 - غرفة 2',
                category: 'بلايستيشن',
                icon: '🎮',
                billingMode: 'ps',
                deviceType: 'PS',
                supportsPS4: true,
                supportsPS5: true,
                rates: { ps4Single: 30, ps4Multi: 45, ps5Single: 45, ps5Multi: 65, simPrice: 60 },
                qrToken: crypto.randomBytes(8).toString('hex')
            },
            {
                tenantId: tenant._id,
                name: 'PS4 - غرفة 3',
                category: 'بلايستيشن',
                icon: '🎮',
                billingMode: 'ps',
                deviceType: 'PS',
                supportsPS4: true,
                supportsPS5: false,
                rates: { ps4Single: 25, ps4Multi: 35, ps5Single: 45, ps5Multi: 60, simPrice: 60 },
                qrToken: crypto.randomBytes(8).toString('hex')
            },
            {
                tenantId: tenant._id,
                name: 'بلياردو 1',
                category: 'بلياردو',
                icon: '🎱',
                billingMode: 'hourly',
                minBillableMinutes: 30,
                deviceType: 'PS',
                supportsPS4: false,
                supportsPS5: false,
                rates: { ps4Single: 40, ps4Multi: 40, ps5Single: 40, ps5Multi: 40, simPrice: 40 },
                qrToken: crypto.randomBytes(8).toString('hex')
            },
            {
                tenantId: tenant._id,
                name: 'ترابيزة كافيه 1',
                category: 'كافيه',
                icon: '☕',
                billingMode: 'orders_only',
                deviceType: 'PS',
                supportsPS4: false,
                supportsPS5: false,
                rates: { ps4Single: 0, ps4Multi: 0, ps5Single: 0, ps5Multi: 0, simPrice: 0 },
                qrToken: crypto.randomBytes(8).toString('hex')
            }
        ]).catch(() => {});
    }

    const existingLoungeProducts = await LoungeProduct.countDocuments({ tenantId: tenant._id, isActive: true });
    if (existingLoungeProducts === 0) {
        await LoungeProduct.insertMany([
            { tenantId: tenant._id, name: 'بيبسي كانز', price: 20, type: 'order', isCountable: true, stock: 48 },
            { tenantId: tenant._id, name: 'قهوة تركي', price: 25, type: 'order', isCountable: false, stock: 0 },
            { tenantId: tenant._id, name: 'شاي', price: 15, type: 'order', isCountable: false, stock: 0 },
            { tenantId: tenant._id, name: 'إندومي', price: 30, type: 'order', isCountable: true, stock: 24 }
        ]).catch(() => {});
    }

    return user;
}

export const demoLogin = async (req, res) => {
    try {
        const rawPhone = String(req.body?.phone || '').trim();
        const digits = rawPhone.replace(/[^\d]/g, '').replace(/^20/, '0');

        if (!/^01[0125]\d{8}$/.test(digits)) {
            return res.status(400).json({ error: 'يرجى إدخال رقم موبايل مصري صحيح (11 رقم يبدأ بـ 01)' });
        }

        const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim().slice(0, 100);
        if (isDemoRateLimited(ip)) {
            return res.status(429).json({ error: 'تم تجاوز الحد المسموح لمحاولات فتح الديمو، يرجى المحاولة بعد 15 دقيقة' });
        }
        const userAgent = String(req.headers['user-agent'] || '').slice(0, 250);

        await DemoLead.findOneAndUpdate(
            { phone: digits },
            {
                $inc: { visits: 1 },
                $set: { rawPhone, lastVisitAt: new Date(), ip, userAgent }
            },
            { upsert: true, returnDocument: 'after' }
        );

        const user = await ensureDemoSandbox();
        const tenantId = user.tenantId ? user.tenantId._id : null;
        const token = signToken(user._id, user.role, tenantId, { isDemo: true });

        return res.status(200).json({
            status: 'success',
            isDemo: true,
            token,
            data: {
                id: user._id,
                name: user.name,
                email: user.email,
                phone: user.phone || '',
                role: user.role,
                tenantId: user.tenantId,
                isDemo: true
            }
        });
    } catch (error) {
        console.error('Demo Login Error:', error);
        return res.status(500).json({ error: 'تعذر فتح الديمو التجريبي حالياً' });
    }
};

export const requestPasswordReset = async (req, res) => {
    try {
        const { identifier } = req.body || {};
        const raw = typeof identifier === 'string' ? identifier.trim() : '';
        if (!raw) {
            return res.status(400).json({ error: 'يرجى إدخال البريد الإلكتروني أو رقم الموبايل المسجّل' });
        }

        let user = null;
        if (raw.includes('@')) {
            user = await User.findOne({ email: raw.toLowerCase() }).populate('tenantId', 'phone name');
        } else {
            const normalized = normalizePhone(raw, 'EG');
            const variants = buildPhoneLookupVariants(normalized);
            if (variants.length > 0) {
                user = await User.findOne({ phone: { $in: variants } }).populate('tenantId', 'phone name');
                if (!user) {
                    const tenant = await Tenant.findOne({ phone: { $in: variants } }).select('_id').lean();
                    if (tenant) {
                        user = await User.findOne({ tenantId: tenant._id, role: 'TENANT_OWNER' }).populate('tenantId', 'phone name');
                    }
                }
            }
        }

        if (!user) {
            return res.status(404).json({ error: 'لم نجد حساباً مسجلاً بهذه البيانات' });
        }

        if (user.email === DEMO_EMAIL) {
            return res.status(403).json({ error: 'لا يمكن تغيير كلمة مرور الحساب التجريبي (Demo).' });
        }

        if (user.role === 'TENANT_STAFF') {
            return res.status(400).json({ error: 'حسابات الكاشيرية يتم تغيير كلمة مرورها من خلال مدير الصالة داخل لوحة التحكم.' });
        }

        const rawPhone = user.phone || user.tenantId?.phone || '';
        const normalizedPhone = normalizePhone(rawPhone, 'EG');
        if (!normalizedPhone) {
            return res.status(400).json({ error: 'لا يوجد رقم موبايل مرتبط بهذا الحساب — تواصل مع الدعم على واتساب 01152306375' });
        }

        const resetCode = `RESET-${crypto.randomInt(10000, 99999)}`;
        const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

        const resetDoc = await PasswordReset.create({
            userId: user._id,
            phone: normalizedPhone,
            resetCode,
            status: 'pending',
            expiresAt
        });

        const botDigits = String(WHATSAPP_BOT_NUMBER).replace(/\D/g, '');
        const whatsappUrl = `https://wa.me/${botDigits}?text=${encodeURIComponent(resetCode)}`;
        const maskedPhone = normalizedPhone.length >= 6
            ? `${normalizedPhone.slice(0, 4)}****${normalizedPhone.slice(-3)}`
            : normalizedPhone;

        res.status(200).json({
            status: 'success',
            data: {
                resetId: resetDoc._id,
                resetCode,
                botNumber: botDigits,
                whatsappUrl,
                maskedPhone
            }
        });
    } catch (error) {
        console.error('requestPasswordReset error:', error);
        res.status(500).json({ error: 'تعذر إنشاء طلب استعادة كلمة المرور حالياً' });
    }
};

export const getPasswordResetStatus = async (req, res) => {
    try {
        const { resetId } = req.params;
        const resetDoc = await PasswordReset.findById(resetId).lean();
        if (!resetDoc || resetDoc.expiresAt < new Date()) {
            return res.status(410).json({ error: 'انتهت صلاحية كود الاستعادة، يرجى المحاولة مرة أخرى.' });
        }
        res.status(200).json({
            status: resetDoc.status,
            resetToken: resetDoc.status === 'verified' ? resetDoc.resetToken : null
        });
    } catch (error) {
        res.status(404).json({ error: 'طلب الاستعادة غير موجود' });
    }
};

export const confirmPasswordReset = async (req, res) => {
    try {
        const { resetId, resetToken, newPassword } = req.body || {};
        if (!resetId || !resetToken || typeof newPassword !== 'string' || newPassword.trim().length < 6) {
            return res.status(400).json({ error: 'كلمة المرور الجديدة يجب أن تكون 6 أحرف على الأقل' });
        }

        const resetDoc = await PasswordReset.findOne({
            _id: resetId,
            resetToken,
            status: 'verified',
            expiresAt: { $gt: new Date() }
        });

        if (!resetDoc) {
            return res.status(400).json({ error: 'انتهت صلاحية جلسة الاستعادة أو لم يتم التحقق بعد' });
        }

        const user = await User.findById(resetDoc.userId).select('+password');
        if (!user) {
            return res.status(404).json({ error: 'الحساب غير موجود' });
        }

        user.password = newPassword.trim();
        await user.save();

        resetDoc.status = 'completed';
        await resetDoc.save();

        res.status(200).json({
            status: 'success',
            message: 'تم تغيير كلمة المرور بنجاح — يمكنك تسجيل الدخول الآن'
        });
    } catch (error) {
        console.error('confirmPasswordReset error:', error);
        res.status(500).json({ error: 'تعذر تحديث كلمة المرور حالياً' });
    }
};
