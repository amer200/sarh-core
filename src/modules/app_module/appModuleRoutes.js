// src/modules/app_module/appModuleRoutes.js
import express from 'express';
import { getActiveModules, createModule } from './appModuleController.js';
import { protect, restrictTo } from '../../middlewares/auth.js'; // <-- استيراد حماية المصادقة والأدوار

const router = express.Router();

// متاح للجميع لتصفح الأنظمة والأسعار
router.get('/', getActiveModules);

// متاح فقط لمدير المنصة بصلاحية SUPER_ADMIN
router.post('/admin/create', protect, restrictTo('SUPER_ADMIN'), createModule);

export default router;