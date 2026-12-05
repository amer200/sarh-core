// src/modules/tenant/tenantRoutes.js
import express from 'express';
import { registerTenant, checkSubdomainAvailability, getDashboardOverview } from './tenantController.js';
import { getTenantSettings, updateTenantSettings } from './settingsController.js';
import { protect, restrictTo } from '../../middlewares/auth.js';
import { authRateLimiter } from '../../middlewares/security.js';

const router = express.Router();

router.get('/check-subdomain', checkSubdomainAvailability);
router.post('/register', authRateLimiter, registerTenant);
router.get('/dashboard-overview', protect, getDashboardOverview);

router.get('/settings', protect, getTenantSettings);
router.patch('/settings', protect, restrictTo('TENANT_OWNER', 'SUPER_ADMIN'), updateTenantSettings);

export default router;
