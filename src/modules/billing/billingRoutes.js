// src/modules/billing/billingRoutes.js
import express from 'express';
import { createCheckoutSession, handlePaymentSuccessWebhook } from './billingController.js';

const router = express.Router();

router.post('/checkout', createCheckoutSession);
router.post('/webhook-success', handlePaymentSuccessWebhook);

export default router;