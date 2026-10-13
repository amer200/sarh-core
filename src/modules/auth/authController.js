// src/modules/auth/authController.js
import jwt from 'jsonwebtoken';
import User from '../../models/User.js';
import Tenant from '../../models/Tenant.js'; // تم إضافة الاستيراد المفقود
import bcrypt from 'bcryptjs';

const signToken = (id, role, tenantId = null) => {
    return jwt.sign({ id, role, tenantId }, process.env.JWT_SECRET, {
        expiresIn: process.env.JWT_EXPIRES_IN || '7d'
    });
};

export const login = async(req, res) => {
    try {
        const { email, password } = req.body;

        if (!email || !password) {
            return res.status(400).json({ error: 'يرجى إدخال البريد الإلكتروني وكلمة المرور' });
        }

        const user = await User.findOne({ email }).select('+password').populate('tenantId');
        if (!user || !(await user.comparePassword(password))) {
            return res.status(401).json({ error: 'بيانات الدخول غير صحيحة' });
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
        res.status(500).json({ error: 'فشل تسجيل الدخول', details: error.message });
    }
};

export const register = async(req, res) => {
    try {
        const { name, email, password, phone, tenantName, subdomain, activityType = 'pos', referralCode } = req.body;

        if (!subdomain || !email || !password) {
            return res.status(400).json({ error: 'جميع الحقول الأساسية مطلوبة' });
        }

        const cleanSubdomain = subdomain.toLowerCase().trim();
        const existingTenant = await Tenant.findOne({ subdomain: cleanSubdomain });
        if (existingTenant) {
            return res.status(400).json({ error: 'اسم النطاق الفرعي محجوز مسبقاً، اختر اسماً آخر' });
        }

        const existingUser = await User.findOne({ email: email.toLowerCase().trim() });
        if (existingUser) {
            return res.status(400).json({ error: 'البريد الإلكتروني مسجل مسبقاً' });
        }

        const trialEndsAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

        const initialSubscriptions = {
            pos: { status: 'inactive', plan: 'none' },
            lounge: { status: 'inactive', plan: 'none' },
            retail: { status: 'inactive', plan: 'none' },
            fleet: { status: 'inactive', plan: 'none' }
        };

        // تحديد النظام المستهدف بالتجربة المجانية بدقة
        const validModules = ['pos', 'retail', 'fleet', 'lounge'];
        const targetApp = validModules.includes(activityType) ? activityType : 'pos';

        initialSubscriptions[targetApp] = {
            status: 'trial',
            plan: 'trial',
            trialEndsAt
        };

        const tenant = await Tenant.create({
            name: tenantName || name,
            subdomain: cleanSubdomain,
            phone: phone || '',
            email: email || '',
            allowedModules: [targetApp], // منح ترخيص النظام المختار فوراً
            subscriptions: initialSubscriptions,
            subscription: {
                status: 'trial',
                plan: 'trial',
                trialEndsAt
            }
        });

        const user = await User.create({
            name,
            email: email.toLowerCase().trim(),
            password,
            role: 'TENANT_OWNER',
            tenantId: tenant._id,
            phone: phone || ''
        });

        // استخدام دالة signToken الموحدة وتمرير الـ tenantId
        const token = signToken(user._id, user.role, tenant._id);

        res.status(201).json({
            status: 'success',
            message: 'تم تسجيل المنشأة وتفعيل أسبوع التجربة بنجاح',
            token,
            data: { user, tenant }
        });
    } catch (error) {
        console.error('Register Error:', error);
        res.status(500).json({ error: 'فشل إنشاء الحساب', details: error.message });
    }
};