// src/app.js
import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import mongoose from 'mongoose';
import authRoutes from './modules/auth/authRoutes.js';
import tenantRoutes from './modules/tenant/tenantRoutes.js';
import affiliateRoutes from './modules/affiliate/affiliateRoutes.js';
import { resolveTenant } from './middlewares/tenantResolver.js';
import { securityHeaders, globalRateLimiter, authRateLimiter } from './middlewares/security.js';
import billingRoutes from './modules/billing/billingRoutes.js';
import appModuleRoutes from './modules/app_module/appModuleRoutes.js';
import posRoutes from './modules/pos/posRoutes.js';
import subscriptionRoutes from './modules/subscription/subscriptionRoutes.js';
import adminRoutes from './modules/admin/adminRoutes.js';
import retailRoutes from './modules/retail/retailRoutes.js';
import loungeRoutes from './modules/lounge/loungeRoutes.js';
import surveyRoutes from './modules/survey/surveyRoutes.js';
import ridersRoutes from './modules/riders/ridersRoutes.js';
import whatsappWebhookRoutes from './modules/webhook/whatsappWebhookRoutes.js';

const app = express();
app.set('trust proxy', 1);

// Security headers
app.use(securityHeaders);

// CORS configuration (supports env override + localhost + sarh.cloud subdomains + Vercel/Render previews)
const configuredOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

const isAllowedOrigin = (origin) => {
    if (!origin) return true; // server-to-server / curl / mobile webviews
    if (configuredOrigins.includes(origin)) return true;
    try {
        const { hostname } = new URL(origin);
        if (hostname === 'localhost' || hostname === '127.0.0.1') return true;
        if (hostname === 'sarh.cloud' || hostname.endsWith('.sarh.cloud')) return true;
        if (hostname.endsWith('.vercel.app') || hostname.endsWith('.onrender.com')) return true;
    } catch {
        return false;
    }
    return false;
};

app.use(cors({
    origin: (origin, callback) => {
        if (isAllowedOrigin(origin)) {
            return callback(null, true);
        }
        return callback(new Error('Origin not allowed by CORS'));
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Tenant-Id'],
    credentials: true
}));

// مسارات سريعة وخفيفة للـ Keep-Alive وإيقاظ السيرفر (قبل Rate Limiter وعزل المنشآت)
const sendPing = (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    if (req.method === 'HEAD') {
        return res.status(200).end();
    }
    return res.status(200).json({
        ok: true,
        ts: Date.now()
    });
};

app.get('/ping', sendPing);
app.head('/ping', sendPing);
app.get('/api/v1/ping', sendPing);
app.head('/api/v1/ping', sendPing);

// مسار الفحص السريع لحالة السيرفر (Health Check)
app.get('/health', (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    const dbConnected = mongoose.connection.readyState === 1;
    res.status(dbConnected ? 200 : 503).json({
        status: dbConnected ? 'healthy' : 'degraded',
        dbConnected,
        uptimeSec: Math.round(process.uptime()),
        platform: 'SARH Lounge Cloud Core',
        v1Mode: 'lounge_only'
    });
});

app.use(express.json({ limit: '6mb' }));
app.use(express.urlencoded({ extended: true, limit: '6mb' }));
app.use('/api/v1/webhooks/whatsapp', whatsappWebhookRoutes);
app.use('/api/', globalRateLimiter);

// كشف النطاق الفرعي وتحديد المستأجر تلقائياً
app.use(resolveTenant);

// المسارات الأساسية لنسخة SARH Lounge v1
app.use('/api/v1/auth', authRateLimiter, authRoutes);
app.use('/api/v1/tenants', tenantRoutes);
app.use('/api/v1/modules', appModuleRoutes);
app.use('/api/v1/subscriptions', subscriptionRoutes);
app.use('/api/v1/admin', adminRoutes);
app.use('/api/v1/lounge', loungeRoutes);
app.use('/api/v1/surveys', surveyRoutes);
app.use('/api/v1/riders', ridersRoutes);
app.use('/api/v1/affiliates', affiliateRoutes);

// المسارات المؤجلة لما بعد v1 (تُفعّل فقط بمتغيرات البيئة عند الحاجة)
if (process.env.ENABLE_AFFILIATES === 'true') {
    app.use('/api/v1/affiliates', affiliateRoutes);
}
if (process.env.ENABLE_LEGACY_MODULES === 'true') {
    app.use('/api/v1/billing', billingRoutes);
    app.use('/api/v1/pos', posRoutes);
    app.use('/api/v1/retail', retailRoutes);
}

// معالجة الروابط غير الموجودة
app.use((req, res) => {
    res.status(404).json({ error: `المسار المطلوب غير موجود: ${req.originalUrl}` });
});

// معالجة الأخطاء العامة دون تسريب تفاصيل داخلية في الإنتاج
app.use((err, req, res, next) => {
    console.error('Unhandled API Error:', err);
    const status = err.status || 500;
    const isProd = process.env.NODE_ENV === 'production';
    res.status(status).json({
        error: status === 500 ? 'حدث خطأ داخلي في الخادم' : err.message,
        ...(!isProd && err.message ? { details: err.message } : {})
    });
});

export default app;
