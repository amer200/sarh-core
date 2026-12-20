import express from 'express';
import {
    getPlatformStats,
    getAllTenants,
    getExpiringTenants,
    updateTenantSubscription,
    updateTenantQuotas,
    impersonateTenant,
    rejectPaymentProof,
    getAllAffiliates,
    getPendingRegistrations,
    activatePendingRegistration,
    deleteTenantCascade,
    resetTenantCredentials,
    getDemoLeads
} from './adminController.js';
import { protect, requireSuperAdmin } from '../../middlewares/auth.js';

const router = express.Router();

router.use(protect, requireSuperAdmin);

router.get('/stats', getPlatformStats);
router.get('/tenants', getAllTenants);
router.get('/tenants/expiring', getExpiringTenants);
router.patch('/tenants/:tenantId/subscription', updateTenantSubscription);
router.patch('/tenants/:tenantId/quotas', updateTenantQuotas);
router.post('/tenants/:tenantId/impersonate', impersonateTenant);
router.delete('/tenants/:tenantId', deleteTenantCascade);
router.post('/tenants/:tenantId/reset-credentials', resetTenantCredentials);
router.get('/pending-registrations', getPendingRegistrations);
router.post('/pending-registrations/:pendingId/activate', activatePendingRegistration);
router.post('/proofs/reject', rejectPaymentProof);
router.get('/affiliates', getAllAffiliates);
router.get('/demo-leads', getDemoLeads);

export default router;