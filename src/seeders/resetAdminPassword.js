// src/seeders/resetAdminPassword.js
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import User from '../models/User.js';

dotenv.config();

const resetPassword = async() => {
    try {
        await mongoose.connect(process.env.CENTRAL_DB_URI);
        console.log('⚡ متصل بقاعدة البيانات...');

        const admin = await User.findOne({ email: 'admin@sarh.cloud' });
        if (!admin) {
            console.log('❌ حساب الأدمن غير موجود');
            process.exit(1);
        }

        // تشفير مباشر وتحديث الوثيقة بدون تشغيل pre-save hooks
        const hashedPassword = await bcrypt.hash('AdminSecret2026!', 12);
        await User.updateOne({ _id: admin._id }, { $set: { password: hashedPassword } });

        console.log('✅ تم إعادة تعيين كلمة مرور الأدمن بنجاح!');
        console.log('📧 البريد: admin@sarh.cloud');
        console.log('🔑 كلمة المرور: AdminSecret2026!');
        process.exit(0);
    } catch (error) {
        console.error('❌ خطأ:', error);
        process.exit(1);
    }
};

resetPassword();