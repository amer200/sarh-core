import express from 'express';
import {
    getSubscriptionStatus,
    startAppTrial,
    submitPaymentProof,
    getAdminPendingProofs,
    approvePaymentProof
} from './subscriptionController.js';
import { protect } from '../../middlewares/auth.js';

const router = express.Router();

router.use(protect);

router.get('/status', getSubscriptionStatus);
router.post('/start-trial', startAppTrial);
router.post('/proof', submitPaymentProof);

// مسارات إدارة التحويلات للسوبر أدمن
router.get('/admin/pending', getAdminPendingProofs);
router.post('/admin/approve', approvePaymentProof);

export default router;