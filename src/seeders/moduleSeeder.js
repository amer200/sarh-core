// src/seeders/moduleSeeder.js
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import AppModule from '../models/AppModule.js';

dotenv.config();

const initialModules = [{
        moduleKey: 'shipping',
        name: 'إدارة الشحن والعمليات اللوجستية',
        description: 'نظام سحابي شامل لإدارة بوالص الشحن، تتبع المناديب، وحساب العمولات وإرسال الإشعارات للعملاء فورياً.',
        iconName: 'Truck',
        isPopular: true,
        features: ['إدارة المناديب وتطبيق مخصص', 'بوالص شحن وباركود ذكي', 'حساب عمولات وضرائب دقيقة'],
        pricing: {
            monthly: { SAR: 399, EGP: 3500 },
            yearly: { SAR: 3990, EGP: 35000 }
        },
        affiliateCommissionRate: 0.25
    },
    {
        moduleKey: 'pos',
        name: 'نقاط البيع السحابية (Cloud POS)',
        description: 'حل متكامل لإدارة المبيعات، الفواتير الإلكترونية، وحركة المخزون متعدد الفروع من أي متصفح.',
        iconName: 'Store',
        features: ['طباعة فواتير حرارية وسريعة', 'جرد المخزون وتنبيهات النواقص', 'تقارير الأرباح والمبيعات اليومية'],
        pricing: {
            monthly: { SAR: 249, EGP: 2000 },
            yearly: { SAR: 2490, EGP: 20000 }
        },
        affiliateCommissionRate: 0.25
    },
    {
        moduleKey: 'playstation',
        name: 'إدارة صالات الألعاب والكافيهات',
        description: 'التحكم في حجوزات الغرف، حساب الوقت بالدقيقة (فردي وزوجي)، وإدارة طلبات المشروبات والمأكولات.',
        iconName: 'Gamepad2',
        features: ['توقيت ذكي للطاولات والغرف', 'منيو كافيه ومطبخ مدمج', 'تقارير الشيفتات والإيرادات'],
        pricing: {
            monthly: { SAR: 199, EGP: 1500 },
            yearly: { SAR: 1990, EGP: 15000 }
        },
        affiliateCommissionRate: 0.25
    }
];

const seedModules = async() => {
    try {
        await mongoose.connect(process.env.CENTRAL_DB_URI);
        console.log('⚡ Connected to DB for seeding...');

        for (const mod of initialModules) {
            await AppModule.findOneAndUpdate({ moduleKey: mod.moduleKey }, mod, { upsert: true, new: true });
        }

        console.log('✅ Dynamic Modules Seeded Successfully!');
        process.exit(0);
    } catch (error) {
        console.error('❌ Seeding Error:', error);
        process.exit(1);
    }
};

seedModules();