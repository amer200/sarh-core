// src/seeders/adminSeeder.js
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import User from '../models/User.js';

dotenv.config();

const seedAdmin = async() => {
    try {
        await mongoose.connect(process.env.CENTRAL_DB_URI);
        console.log('⚡ متصل بـ SARH Central Database...');

        const adminEmail = 'admin@sarh.cloud';
        const rawPassword = 'AdminSecret2026!';

        // تشفير يدوي لمرة واحدة فقط
        const hashedPassword = await bcrypt.hash(rawPassword, 12);

        // تحديث إجباري للوثيقة بدون تشغيل pre-save hooks (تجنباً للـ Double Hashing)
        const updatedAdmin = await User.findOneAndUpdate({ email: adminEmail }, {
            $set: {
                name: 'مدير منصة صرح العام',
                email: adminEmail,
                password: hashedPassword,
                role: 'SUPER_ADMIN',
                phone: '+201000000000'
            }
        }, { upsert: true, returnDocument: 'after' });

        console.log('✅ تم إجبار وتحديث كلمة مرور الـ SUPER_ADMIN بنجاح!');
        console.log('📧 الإيميل:', updatedAdmin.email);
        console.log('🔑 كلمة المرور المعتمدة:', rawPassword);
        process.exit(0);
    } catch (error) {
        console.error('❌ خطأ أثناء تحديث الأدمن:', error);
        process.exit(1);
    }
};

seedAdmin();