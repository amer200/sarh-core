// src/modules/tenant/tenantRoutes.js
import express from 'express';
import { registerTenant } from './tenantController.js';

const router = express.Router();

// مسار التسجيل العام لإنشاء مساحة سحابية جديدة
router.post('/register', registerTenant);

export default router;