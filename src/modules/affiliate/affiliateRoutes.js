// src/modules/affiliate/affiliateRoutes.js
import express from 'express';
import {
    registerAffiliate,
    getAffiliateDashboard,
    requestPayout,
    getMySalesLeads,
    updateMySalesLead
} from './affiliateController.js';
import { protect, restrictTo } from '../../middlewares/auth.js';

const router = express.Router();

// تسجيل مسوق جديد (عام)
router.post('/register', registerAffiliate);

// لوحة تحكم المسوق (محمية - للمسوقين فقط)
router.get('/dashboard', protect, restrictTo('AFFILIATE', 'SUPER_ADMIN'), getAffiliateDashboard);

router.post('/payout', protect, restrictTo('AFFILIATE', 'SUPER_ADMIN'), requestPayout);

// مسارات التيليسيلز (دفعة الأرقام المخصصة للمسوّقة فقط)
router.get('/my-leads', protect, restrictTo('AFFILIATE', 'SUPER_ADMIN'), getMySalesLeads);
router.patch('/my-leads/:id', protect, restrictTo('AFFILIATE', 'SUPER_ADMIN'), updateMySalesLead);
export default router;