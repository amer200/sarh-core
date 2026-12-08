// src/seeders/bootstrapSeed.js
import AppModule from '../models/AppModule.js';
import User from '../models/User.js';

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
        monthly: { SAR: 75, EGP: 250 },
        yearly: { SAR: 750, EGP: 2500 }
    },
    affiliateCommissionRate: 0.25
};

const ensureLoungeModule = async () => {
    await AppModule.findOneAndUpdate(
        { moduleKey: 'lounge' },
        loungeModule,
        { upsert: true, returnDocument: 'after' }
    );

    if (process.env.ENABLE_LEGACY_MODULES !== 'true') {
        await AppModule.updateMany(
            { moduleKey: { $ne: 'lounge' } },
            { $set: { isActive: false } }
        );
    }
};

const ensureSuperAdmin = async () => {
    const adminEmail = (process.env.SUPER_ADMIN_EMAIL || 'admin@sarh.cloud').toLowerCase().trim();
    const existingAdmin = await User.findOne({ email: adminEmail }).select('_id');
    if (existingAdmin) return;

    const rawPassword = process.env.SUPER_ADMIN_PASSWORD;
    if (!rawPassword || rawPassword.length < 10) {
        console.warn('⚠️ SUPER_ADMIN_PASSWORD غير مضبوط (10 أحرف على الأقل) — لم يتم إنشاء حساب السوبر أدمن تلقائياً.');
        return;
    }

    await User.create({
        name: 'مدير منصة صرح العام',
        email: adminEmail,
        password: rawPassword,
        role: 'SUPER_ADMIN',
        isActive: true
    });
    console.log('✅ تم إنشاء حساب الـ SUPER_ADMIN لأول مرة بنجاح:', adminEmail);
};

// تهيئة خفيفة على نفس اتصال MongoDB لتسريع الإقلاع (Cold Start)
export const runBootstrapSeed = async () => {
    await Promise.all([
        ensureLoungeModule(),
        ensureSuperAdmin()
    ]);
};
