// src/seeders/moduleSeeder.js
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import AppModule from '../models/AppModule.js';

dotenv.config();

const loungeModule = {
    moduleKey: 'lounge',
    name: 'صَرْح Lounge — إدارة صالات البلايستيشن والكافيه',
    description: 'نظام سحابي متكامل لإدارة غرف PS4/PS5 ومحاكيات SIM، الكافيتريا والمخزون المزدوج، نظام الـ 3 أوامر لحماية عهدة الكاشير، وتقارير الورديات Z-Report.',
    iconName: 'Gamepad2',
    isPopular: true,
    isActive: true,
    category: 'gaming_lounge',
    features: [
        'إدارة لحظية لغرف PS4/PS5 والغرف المزدوجة ومحاكيات SIM',
        'تسعير متعدد الفترات (فردي / Multi) ومنبه صوتي للوقت المحدد',
        'جرد مزدوج ذكي للكافيتريا (معدود / غير معدود) وبيع مباشر وغرامات',
        'نظام الـ 3 أوامر لحماية عهدة الكاشير والمخزون لحين قرار المدير',
        'لوحة مدير محمية برقم سري PIN مشفر وتقارير ورديات Z-Report وفواتير 80mm'
    ],
    pricing: {
        monthly: { SAR: 150, EGP: 500 },
        yearly: { SAR: 1500, EGP: 5000 }
    },
    affiliateCommissionRate: 0.25
};

const seed = async () => {
    try {
        await mongoose.connect(process.env.CENTRAL_DB_URI || 'mongodb://127.0.0.1:27017/sarh_central');
        await AppModule.findOneAndUpdate(
            { moduleKey: 'lounge' },
            loungeModule,
            { upsert: true, returnDocument: 'after' }
        );
        // تعطيل الموديولات غير المفعلة في v1 عند الحاجة
        if (process.env.ENABLE_LEGACY_MODULES !== 'true') {
            await AppModule.updateMany(
                { moduleKey: { $ne: 'lounge' } },
                { $set: { isActive: false } }
            );
        }
        console.log('✅ تم تسجيل وتحديث نظام صَرْح Lounge بنجاح!');
        await mongoose.disconnect();
        process.exit(0);
    } catch (err) {
        console.error('❌ خطأ:', err);
        process.exit(1);
    }
};

seed();
