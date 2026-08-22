// src/seeders/adminSeeder.js (الملف المعدل)
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import User from '../models/User.js';

dotenv.config();

const createSuperAdmin = async() => {
    try {
        await mongoose.connect(process.env.CENTRAL_DB_URI);
        console.log('⚡ متصل بقاعدة البيانات المركزية...');

        const adminEmail = 'admin@sarh.cloud';
        const existingAdmin = await User.findOne({ email: adminEmail });

        if (existingAdmin) {
            console.log('⚠️ حساب الـ SUPER_ADMIN موجود بالفعل:', adminEmail);
            process.exit(0);
        }

        const hashedPassword = await bcrypt.hash('AdminSecret2026!', 12);

        // ✅ تم تغيير fullName إلى name هنا:
        const adminUser = await User.create({
            name: 'مدير منصة صرح العام', // <-- هذا هو التعديل
            email: adminEmail,
            password: hashedPassword,
            role: 'SUPER_ADMIN',
            phone: '+201000000000'
        });

        console.log('✅ تم إنشاء حساب SUPER_ADMIN بنجاح!');
        console.log('📧 البريد:', adminUser.email);
        console.log('🔑 كلمة المرور: AdminSecret2026!');
        process.exit(0);
    } catch (error) {
        console.error('❌ خطأ أثناء إنشاء الأدمن:', error);
        process.exit(1);
    }
};

createSuperAdmin();