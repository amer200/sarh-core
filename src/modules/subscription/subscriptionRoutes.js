import express from 'express';
import {
    getSubscriptionStatus,
    startAppTrial,
    submitPaymentProof,
    getAdminPendingProofs,
    approvePaymentProof
} from './subscriptionController.js';
import { protect, requireSuperAdmin } from '../../middlewares/auth.js';

const router = express.Router();

router.use(protect);

router.get('/status', getSubscriptionStatus);
router.post('/start-trial', startAppTrial);
router.post('/proof', submitPaymentProof);

// مسارات إدارة التحويلات محصورة بالسوبر أدمن فقط
router.get('/admin/pending', requireSuperAdmin, getAdminPendingProofs);
router.post('/admin/approve', requireSuperAdmin, approvePaymentProof);

export default router;
