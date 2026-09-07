// src/modules/auth/authController.js
import jwt from 'jsonwebtoken';
import User from '../../models/User.js';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
const signToken = (id, role) => {
    return jwt.sign({ id, role }, process.env.JWT_SECRET, {
        expiresIn: process.env.JWT_EXPIRES_IN || '7d'
    });
};

export const login = async(req, res) => {
    try {
        const { email, password } = req.body;

        if (!email || !password) {
            return res.status(400).json({ error: 'يرجى إدخال البريد الإلكتروني وكلمة المرور' });
        }

        const user = await User.findOne({ email }).select('+password');
        if (!user || !(await user.comparePassword(password))) {
            return res.status(401).json({ error: 'بيانات الدخول غير صحيحة' });
        }

        const token = signToken(user._id, user.role);
        const myUser = await user.populate('tenantId');
        // return console.log(myUser);
        res.status(200).json({
            status: 'success',
            token,
            data: {
                id: user._id,
                name: user.name,
                email: user.email,
                role: user.role,
                tenantId: user.tenantId,
                affiliateId: user.affiliateId,
                // tenant: myUser.tenantId
            }
        });
    } catch (error) {
        console.log(error)
        res.status(500).json({ error: 'فشل تسجيل الدخول', details: error.message });
    }
};


export const register = async(req, res) => {
    try {
        const { name, email, password, phone, tenantName, subdomain, activityType = 'pos', referralCode } = req.body;

        // فحص النطاق
        const existingTenant = await Tenant.findOne({ subdomain });
        if (existingTenant) {
            return res.status(400).json({ error: 'اسم النطاق الفرعي محجوز مسبقاً، اختر اسماً آخر' });
        }

        const trialEndsAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

        // تجهيز الاشتراكات المستقلة
        const initialSubscriptions = {
            pos: { status: 'inactive', plan: 'none' },
            retail: { status: 'inactive', plan: 'none' },
            fleet: { status: 'inactive', plan: 'none' }
        };

        // تفعيل التجربة المجانية للتطبيق المختار فقط
        const targetApp = activityType === 'retail' ? 'retail' : 'pos';
        initialSubscriptions[targetApp] = {
            status: 'trial',
            plan: 'trial',
            trialEndsAt
        };

        const tenant = await Tenant.create({
            name: tenantName || name,
            subdomain,
            phone: phone || '',
            email: email || '',
            subscriptions: initialSubscriptions
        });

        const user = await User.create({
            name,
            email,
            password,
            role: 'ADMIN',
            tenantId: tenant._id,
            phone: phone || '',
            referredBy: referralCode || undefined
        });

        const token = generateToken(user._id, tenant._id, user.role);

        res.status(201).json({
            status: 'success',
            message: 'تم تسجيل المنشأة وتفعيل أسبوع التجربة للتطبيق المختار بنجاح',
            token,
            data: { user, tenant }
        });
    } catch (error) {
        res.status(500).json({ error: 'فشل إنشاء الحساب', details: error.message });
    }
};