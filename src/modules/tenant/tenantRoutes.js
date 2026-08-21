// src/modules/tenant/tenantRoutes.js
import express from 'express';
import { registerTenant, checkSubdomainAvailability } from './tenantController.js'; // <-- أضف checkSubdomainAvailability هنا

const router = express.Router();

router.get('/check-subdomain', checkSubdomainAvailability);
router.post('/register', registerTenant);

export default router;