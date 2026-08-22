// src/modules/app_module/appModuleController.js
import AppModule from '../../models/AppModule.js';

// 1. عرض جميع الأنظمة المتاحة للموقع وصفحة التسجيل (Public API)
export const getActiveModules = async(req, res) => {
    try {
        const modules = await AppModule.find({ isActive: true }).sort({ isPopular: -1, createdAt: -1 });
        res.status(200).json({ status: 'success', data: modules });
    } catch (error) {
        res.status(500).json({ error: 'فشل في جلب قائمة الأنظمة السحابية', details: error.message });
    }
};

// 2. إضافة نظام جديد للمنصة فورياً (Super Admin / Seeder)
export const createModule = async(req, res) => {
    try {
        const { moduleKey, name, description, iconName, features, pricing, affiliateCommissionRate, isPopular } = req.body;

        const existing = await AppModule.findOne({ moduleKey: moduleKey.toLowerCase().trim() });
        if (existing) {
            return res.status(400).json({ error: 'مفتاح النظام موجود مسبقاً' });
        }

        const newModule = await AppModule.create({
            moduleKey: moduleKey.toLowerCase().trim(),
            name,
            description,
            iconName: iconName || 'Store',
            features: features || [],
            pricing,
            affiliateCommissionRate: affiliateCommissionRate || 0.25,
            isPopular: isPopular || false
        });

        res.status(201).json({ status: 'success', message: 'تم إضافة النظام السحابي بنجاح', data: newModule });
    } catch (error) {
        res.status(500).json({ error: 'فشل في إضافة النظام', details: error.message });
    }
};