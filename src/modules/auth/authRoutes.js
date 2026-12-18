// src/modules/auth/authRoutes.js
import express from 'express';
import {
    login,
    requestPasswordReset,
    getPasswordResetStatus,
    confirmPasswordReset
} from './authController.js';

const router = express.Router();

router.post('/login', login);
router.post('/forgot-password/request', requestPasswordReset);
router.get('/forgot-password/status/:resetId', getPasswordResetStatus);
router.post('/forgot-password/confirm', confirmPasswordReset);

export default router;