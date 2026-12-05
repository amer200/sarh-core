// src/seeders/adminSeeder.js
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import User from '../models/User.js';

dotenv.config();

const seedAdmin = async () => {
    try {
        await mongoose.connect(process.env.CENTRAL_DB_URI || 'mongodb://127.0.0.1:27017/sarh_central');
        console.log('⚡ متصل بـ SARH Central Database...');

        const adminEmail = (process.env.SUPER_ADMIN_EMAIL || 'admin@sarh.cloud').toLowerCase().trim();
        const existingAdmin = await User.findOne({ email: adminEmail });

        if (existingAdmin) {
            console.log('✅ حساب الـ SUPER_ADMIN موجود بالفعل — لن يتم تغيير كلمة المرور تلقائياً:', adminEmail);
            await mongoose.disconnect();
            process.exit(0);
        }

        const rawPassword = process.env.SUPER_ADMIN_PASSWORD;
        if (!rawPassword || rawPassword.length < 10) {
            if (process.env.NODE_ENV === 'production') {
                console.error('❌ SUPER_ADMIN_PASSWORD مطلوب (10 أحرف على الأقل) في بيئة الإنتاج لإنشاء الأدمن لأول مرة.');
                await mongoose.disconnect();
                process.exit(1);
            }
            console.warn('⚠️ SUPER_ADMIN_PASSWORD غير مضبوط في .env — يرجى إضافته أو استخدام resetAdminPassword.js.');
            await mongoose.disconnect();
            process.exit(0);
        }

        // pre-save hook في User.js يتولى التشفير بـ bcrypt مرة واحدة فقط
        await User.create({
            name: 'مدير منصة صرح العام',
            email: adminEmail,
            password: rawPassword,
            role: 'SUPER_ADMIN',
            isActive: true
        });

        console.log('✅ تم إنشاء حساب الـ SUPER_ADMIN لأول مرة بنجاح:', adminEmail);
        await mongoose.disconnect();
        process.exit(0);
    } catch (error) {
        console.error('❌ خطأ أثناء تهيئة الأدمن:', error);
        process.exit(1);
    }
};

seedAdmin();

