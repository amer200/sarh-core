// src/modules/auth/authController.js
import jwt from 'jsonwebtoken';
import User from '../../models/User.js';

export const signToken = (id, role, tenantId = null, extraClaims = {}) => {
    return jwt.sign({ id, role, tenantId, ...extraClaims }, process.env.JWT_SECRET, {
        expiresIn: process.env.JWT_EXPIRES_IN || '7d'
    });
};

export const login = async (req, res) => {
    try {
        const { email, password } = req.body || {};

        if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
            return res.status(400).json({ error: 'يرجى إدخال البريد الإلكتروني وكلمة المرور بشكل صحيح' });
        }

        const cleanEmail = email.toLowerCase().trim();
        const user = await User.findOne({ email: cleanEmail })
            .select('+password')
            .populate('tenantId', 'name subdomain currency country phone isActive subscription subscriptions allowedModules');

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
