// src/seeders/moduleSeeder.js
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import AppModule from '../models/AppModule.js';

dotenv.config();

const posModule = {
    moduleKey: 'pos',
    name: 'نقاط البيع السحابية وإدارة المخازن والشيفتات',
    description: 'نظام كاشير ومخازن متكامل للمطاعم، الكافيهات، والأنشطة التجارية، مع إدارة عهدة الكاشير والشيفتات والفواتير المتوافقة مع متطلبات الزكاة والضريبة.',
    iconName: 'Store',
    isPopular: true,
    category: 'retail_and_food',
    features: [
        'كاشير سريع متوافق مع شاشات اللمس والباركود',
        'إدارة جرد المخزون وتنبيهات نواقص الأصناف',
        'إدارة شيفتات الكاشير وعجز وفائض الدرج والمصروفات النثرية',
        'فواتير إلكترونية مبسطة بـ QR Code',
        'تقارير أرباح ومبيعات لحظية حسب الكاشير والفرع'
    ],
    pricing: {
        monthly: { SAR: 249, EGP: 2000 },
        yearly: { SAR: 2490, EGP: 20000 }
    },
    affiliateCommissionRate: 0.25
};

const seed = async() => {
    try {
        await mongoose.connect(process.env.CENTRAL_DB_URI);
        await AppModule.findOneAndUpdate({ moduleKey: 'pos' }, posModule, { upsert: true, new: true });
        console.log('✅ تم تسجيل وتحديث نظام POS والمخازن بنجاح!');
        process.exit(0);
    } catch (err) {
        console.error('❌ خطأ:', err);
        process.exit(1);
    }
};

seed();