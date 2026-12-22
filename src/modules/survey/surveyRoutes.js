import express from 'express';
import { createRateLimiter } from '../../middlewares/security.js';
import { submitAswanRiderSurvey } from './surveyController.js';

const router = express.Router();

const surveySubmitRateLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 12,
    keyPrefix: 'aswan-rider-survey',
    message: 'تم استلام إجابتك بالفعل، شكراً لمشاركتك يا بطل!'
});

router.post('/aswan-riders', surveySubmitRateLimiter, submitAswanRiderSurvey);

export default router;
