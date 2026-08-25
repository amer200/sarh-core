import express from 'express';
import {
    getSubscriptionStatus,
    submitPaymentProof,
    getAdminPendingProofs,
    approvePaymentProof
} from './subscriptionController.js';

// استيراد الـ Middleware القديم كما هو معرف عندك:
import { protect } from '../../middlewares/auth.js';

const router = express.Router();

// مسارات العميل
router.get('/status', protect, getSubscriptionStatus);
router.post('/proof', protect, submitPaymentProof);

// مسارات الأدمن
router.get('/admin/pending', protect, getAdminPendingProofs);
router.post('/admin/approve', protect, approvePaymentProof);

export default router;