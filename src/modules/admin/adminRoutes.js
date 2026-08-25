import express from 'express';
import {
    getPlatformStats,
    getAllTenants,
    updateTenantSubscription,
    getAllAffiliates
} from './adminController.js';
import { protect } from '../../middlewares/auth.js';
import { requireSuperAdmin } from '../../middlewares/auth.js';

const router = express.Router();

// حماية كل المسارات بـ JWT + Super Admin Role
router.use(protect, requireSuperAdmin);

router.get('/stats', getPlatformStats);
router.get('/tenants', getAllTenants);
router.patch('/tenants/:tenantId/subscription', updateTenantSubscription);
router.get('/affiliates', getAllAffiliates);

export default router;