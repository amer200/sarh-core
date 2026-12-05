// src/middlewares/security.js
// Lightweight security headers and in-memory sliding-window rate limiters (zero external dependencies)

export const securityHeaders = (req, res, next) => {
    res.removeHeader('X-Powered-By');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
};

export const createRateLimiter = ({
    windowMs = 60 * 1000,
    max = 120,
    keyPrefix = 'rl',
    message = 'تم تجاوز الحد المسموح من الطلبات، يرجى المحاولة بعد قليل'
} = {}) => {
    const hits = new Map();

    const cleanupInterval = setInterval(() => {
        const now = Date.now();
        for (const [key, entry] of hits.entries()) {
            if (now > entry.resetAt) {
                hits.delete(key);
            }
        }
    }, Math.max(windowMs, 60 * 1000));

    if (typeof cleanupInterval.unref === 'function') {
        cleanupInterval.unref();
    }

    return (req, res, next) => {
        const ip = req.ip || req.socket?.remoteAddress || 'unknown';
        const key = `${keyPrefix}:${ip}`;
        const now = Date.now();
        const existing = hits.get(key);

        if (!existing || now > existing.resetAt) {
            hits.set(key, { count: 1, resetAt: now + windowMs });
            return next();
        }

        existing.count += 1;
        if (existing.count > max) {
            const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
            res.setHeader('Retry-After', String(retryAfterSec));
            return res.status(429).json({ error: message, retryAfterSec });
        }

        return next();
    };
};

export const globalRateLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 300,
    keyPrefix: 'global'
});

export const authRateLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 25,
    keyPrefix: 'auth',
    message: 'تم تجاوز عدد محاولات تسجيل الدخول المسموحة. يرجى الانتظار 15 دقيقة.'
});

export const pinRateLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 10,
    keyPrefix: 'pin',
    message: 'تم تجاوز محاولات إدخال الرقم السري للمدير. يرجى الانتظار 15 دقيقة.'
});
