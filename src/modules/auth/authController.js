// src/modules/auth/authController.js
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import User from '../../models/User.js';
import Tenant from '../../models/Tenant.js';
import PasswordReset from '../../models/PasswordReset.js';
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
