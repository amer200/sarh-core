// src/modules/webhook/whatsappWebhookRoutes.js
import express from 'express';
import { verifyWhatsAppWebhook, handleWhatsAppWebhook } from './whatsappWebhookController.js';

const router = express.Router();

router.get('/', verifyWhatsAppWebhook);
router.post('/', handleWhatsAppWebhook);

export default router;
