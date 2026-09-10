import express from 'express';
import {
    getBranches,
    createBranch,
    createMatrixProduct,
    getRetailProducts,
    getTransfers,
    dispatchTransfer,
    receiveTransfer,
    checkoutRetailSale,
    getRetailSalesHistory,
    openRetailShift,
    getCurrentRetailShift,
    closeRetailShift,
} from './retailController.js';
import { protect } from '../../middlewares/auth.js';

const router = express.Router();

router.use(protect);

// 1. الفروع
router.get('/branches', getBranches);
router.post('/branches', createBranch);

// 2. مصفوفة الملابس والأصناف
router.get('/products', getRetailProducts);
router.post('/products/matrix', createMatrixProduct);

// 3. مناقلات الفروع
router.get('/transfers', getTransfers);
router.post('/transfers/dispatch', dispatchTransfer);
router.post('/transfers/receive', receiveTransfer);

// 4. مبيعات كاشير التجزئة والملابس
router.post('/sales/checkout', checkoutRetailSale);
router.get('/sales/history', getRetailSalesHistory);

router.post('/shifts/open', openRetailShift);
router.get('/shifts/current', getCurrentRetailShift);
router.post('/shifts/close', closeRetailShift);

export default router;