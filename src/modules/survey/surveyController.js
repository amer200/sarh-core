import crypto from 'node:crypto';
import RiderSurveyResponse from './RiderSurveyResponse.js';

const cleanText = (val, maxLen = 300) => {
    if (typeof val !== 'string') return '';
    return val.trim().slice(0, maxLen);
};

const cleanStringArray = (arr, maxItems = 15, maxLen = 200) => {
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const item of arr) {
        const cleaned = cleanText(item, maxLen);
        if (cleaned && !out.includes(cleaned)) {
            out.push(cleaned);
        }
        if (out.length >= maxItems) break;
    }
    return out;
};

export const submitAswanRiderSurvey = async (req, res) => {
    try {
        const body = req.body || {};

        const workTypes = cleanStringArray(body.workTypes);
        const workTypeOther = cleanText(body.workTypeOther, 300);

        const dailyOrders = cleanText(body.dailyOrders, 150);
        const dailyOrdersOther = cleanText(body.dailyOrdersOther, 300);

        const painPoints = cleanStringArray(body.painPoints);
        const painPointsOther = cleanText(body.painPointsOther, 400);

        const preferredModel = cleanText(body.preferredModel, 200);
        const preferredModelOther = cleanText(body.preferredModelOther, 300);

        const pricingModel = cleanText(body.pricingModel, 200);
        const pricingModelOther = cleanText(body.pricingModelOther, 300);

        const dealBreakers = cleanStringArray(body.dealBreakers);
        const dealBreakersOther = cleanText(body.dealBreakersOther, 400);

        const joinFirstBatch = cleanText(body.joinFirstBatch, 150);
        const joinFirstBatchOther = cleanText(body.joinFirstBatchOther, 300);

        const extraFeature = cleanText(body.extraFeature, 1000);
        const riderName = cleanText(body.riderName, 120);
        const whatsappPhone = cleanText(body.whatsappPhone, 40);

        const hasQ1 = workTypes.length > 0 || Boolean(workTypeOther);
        const hasQ2 = Boolean(dailyOrders) || Boolean(dailyOrdersOther);
        const hasQ3 = painPoints.length > 0 || Boolean(painPointsOther);
        const hasQ4 = Boolean(preferredModel) || Boolean(preferredModelOther);
        const hasQ5 = Boolean(pricingModel) || Boolean(pricingModelOther);
        const hasQ6 = dealBreakers.length > 0 || Boolean(dealBreakersOther);
        const hasQ7 = Boolean(joinFirstBatch) || Boolean(joinFirstBatchOther);

        if (!hasQ1 || !hasQ2 || !hasQ3 || !hasQ4 || !hasQ5 || !hasQ6 || !hasQ7) {
            return res.status(400).json({
                error: 'يرجى الإجابة على الأسئلة الأساسية (من 1 إلى 7) باختيار إجابة أو كتابة اختيارك في خانة "أخرى".'
            });
        }

        const rawIp = req.ip || req.socket?.remoteAddress || 'unknown';
        const ipHash = crypto.createHash('sha256').update(String(rawIp)).digest('hex').slice(0, 16);
        const userAgent = cleanText(req.headers['user-agent'] || '', 300);

        const doc = await RiderSurveyResponse.create({
            surveySlug: 'aswan-riders',
            city: 'أسوان',
            workTypes,
            workTypeOther,
            dailyOrders,
            dailyOrdersOther,
            painPoints,
            painPointsOther,
            preferredModel,
            preferredModelOther,
            pricingModel,
            pricingModelOther,
            dealBreakers,
            dealBreakersOther,
            joinFirstBatch,
            joinFirstBatchOther,
            extraFeature,
            riderName,
            whatsappPhone,
            ipHash,
            userAgent
        });

        return res.status(201).json({
            status: 'success',
            message: 'تسلم يا بطل! رأيك وصل بنجاح وهنبني التطبيق على مقاسكم في أسوان.',
            data: { id: doc._id }
        });
    } catch (error) {
        console.error('submitAswanRiderSurvey Error:', error);
        return res.status(500).json({ error: 'حصل مشكلة مؤقتة أثناء حفظ إجابتك، جرب تبعتها تاني.' });
    }
};

const tallyField = (responses, field, isArray = false, otherField = null) => {
    const counts = {};
    for (const r of responses) {
        if (isArray) {
            for (const v of r[field] || []) {
                if (!v) continue;
                counts[v] = (counts[v] || 0) + 1;
            }
        } else {
            const v = r[field];
            if (v) {
                counts[v] = (counts[v] || 0) + 1;
            }
        }
        if (otherField && r[otherField]) {
            counts['أخرى (إجابة مخصصة)'] = (counts['أخرى (إجابة مخصصة)'] || 0) + 1;
        }
    }
    return Object.entries(counts)
        .map(([label, count]) => ({ label, count }))
        .sort((a, b) => b.count - a.count);
};

export const getAswanRiderSurveys = async (req, res) => {
    try {
        const responses = await RiderSurveyResponse.find({ surveySlug: 'aswan-riders' })
            .sort({ createdAt: -1 })
            .lean();

        const summary = {
            totalResponses: responses.length,
            withPhone: responses.filter((r) => Boolean(r.whatsappPhone)).length,
            workTypes: tallyField(responses, 'workTypes', true, 'workTypeOther'),
            dailyOrders: tallyField(responses, 'dailyOrders', false, 'dailyOrdersOther'),
            painPoints: tallyField(responses, 'painPoints', true, 'painPointsOther'),
            preferredModel: tallyField(responses, 'preferredModel', false, 'preferredModelOther'),
            pricingModel: tallyField(responses, 'pricingModel', false, 'pricingModelOther'),
            dealBreakers: tallyField(responses, 'dealBreakers', true, 'dealBreakersOther'),
            joinFirstBatch: tallyField(responses, 'joinFirstBatch', false, 'joinFirstBatchOther')
        };

        return res.status(200).json({
            status: 'success',
            data: {
                summary,
                responses
            }
        });
    } catch (error) {
        console.error('getAswanRiderSurveys Error:', error);
        return res.status(500).json({ error: 'فشل تحميل نتائج استبيان طياري أسوان' });
    }
};
