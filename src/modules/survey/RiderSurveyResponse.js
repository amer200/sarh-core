import mongoose from 'mongoose';

const riderSurveyResponseSchema = new mongoose.Schema(
    {
        surveySlug: {
            type: String,
            default: 'aswan-riders',
            index: true
        },
        city: {
            type: String,
            default: 'أسوان',
            trim: true
        },
        workTypes: {
            type: [String],
            default: []
        },
        workTypeOther: {
            type: String,
            default: '',
            trim: true,
            maxlength: 300
        },
        dailyOrders: {
            type: String,
            default: '',
            trim: true,
            maxlength: 150
        },
        dailyOrdersOther: {
            type: String,
            default: '',
            trim: true,
            maxlength: 300
        },
        painPoints: {
            type: [String],
            default: []
        },
        painPointsOther: {
            type: String,
            default: '',
            trim: true,
            maxlength: 400
        },
        preferredModel: {
            type: String,
            default: '',
            trim: true,
            maxlength: 200
        },
        preferredModelOther: {
            type: String,
            default: '',
            trim: true,
            maxlength: 300
        },
        pricingModel: {
            type: String,
            default: '',
            trim: true,
            maxlength: 200
        },
        pricingModelOther: {
            type: String,
            default: '',
            trim: true,
            maxlength: 300
        },
        dealBreakers: {
            type: [String],
            default: []
        },
        dealBreakersOther: {
            type: String,
            default: '',
            trim: true,
            maxlength: 400
        },
        joinFirstBatch: {
            type: String,
            default: '',
            trim: true,
            maxlength: 150
        },
        joinFirstBatchOther: {
            type: String,
            default: '',
            trim: true,
            maxlength: 300
        },
        extraFeature: {
            type: String,
            default: '',
            trim: true,
            maxlength: 1000
        },
        riderName: {
            type: String,
            default: '',
            trim: true,
            maxlength: 120
        },
        whatsappPhone: {
            type: String,
            default: '',
            trim: true,
            maxlength: 40
        },
        ipHash: {
            type: String,
            default: ''
        },
        userAgent: {
            type: String,
            default: '',
            maxlength: 300
        }
    },
    { timestamps: true }
);

const RiderSurveyResponse =
    mongoose.models.RiderSurveyResponse ||
    mongoose.model('RiderSurveyResponse', riderSurveyResponseSchema);

export default RiderSurveyResponse;
