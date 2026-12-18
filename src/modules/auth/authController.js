// src/modules/auth/authController.js
import jwt from 'jsonwebtoken';
import User from '../../models/User.js';
import Tenant from '../../models/Tenant.js';
import { normalizePhone, buildPhoneLookupVariants } from '../../utils/phone.js';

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
