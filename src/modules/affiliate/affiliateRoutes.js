// src/modules/affiliate/affiliateRoutes.js
import express from 'express';
import { registerAffiliate, getAffiliateDashboard, requestPayout } from './affiliateController.js';
import { protect, restrictTo } from '../../middlewares/auth.js';

const router = express.Router();

// تسجيل مسوق جديد (عام)
router.post('/register', registerAffiliate);

// لوحة تحكم المسوق (محمية - للمسوقين فقط)
router.get('/dashboard', protect, restrictTo('AFFILIATE', 'SUPER_ADMIN'), getAffiliateDashboard);

router.post('/payout', protect, restrictTo('AFFILIATE', 'SUPER_ADMIN'), requestPayout);
export default router;