// src/modules/tenant/tenantRoutes.js
import express from 'express';
import { registerTenant, checkSubdomainAvailability, getDashboardOverview } from './tenantController.js';
import { protect } from '../../middlewares/auth.js';

const router = express.Router();

router.get('/check-subdomain', checkSubdomainAvailability);
router.post('/register', registerTenant);
router.get('/dashboard-overview', protect, getDashboardOverview); // ✅ مسار برج المراقبة

export default router;