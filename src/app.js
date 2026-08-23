// src/app.js
import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import authRoutes from './modules/auth/authRoutes.js';
import tenantRoutes from './modules/tenant/tenantRoutes.js';
import affiliateRoutes from './modules/affiliate/affiliateRoutes.js';
import { resolveTenant } from './middlewares/tenantResolver.js';
import billingRoutes from './modules/billing/billingRoutes.js';
import appModuleRoutes from './modules/app_module/appModuleRoutes.js';
import posRoutes from './modules/pos/posRoutes.js';

dotenv.config();

const app = express();

// إعدادات الميدل وير العامة
app.use(cors({ origin: true, credentials: true }));
app.use(express.json());

// كشف النطاق الفرعي وتحديد المستأجر تلقائياً
app.use(resolveTenant);

// مسار الفحص السريع لحالة السيرفر (Health Check)
app.get('/health', (req, res) => {
    res.status(200).json({ status: 'healthy', platform: 'SARH Cloud Core' });
});

// المسارات المركزية للمنصة (Core APIs)
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/tenants', tenantRoutes);
app.use('/api/v1/affiliates', affiliateRoutes);
app.use('/api/v1/billing', billingRoutes);
app.use('/api/v1/modules', appModuleRoutes);
app.use('/api/v1/pos', posRoutes);

// معالجة الروابط غير الموجودة
app.use((req, res) => {
    res.status(404).json({ error: `المسار المطلوب غير موجود: ${req.originalUrl}` });
});

export default app;