import mongoose from 'mongoose';

const merchantSurveySchema = new mongoose.Schema(
    {
        businessName: { type: String, required: true, trim: true },
        phone: { type: String, required: true, trim: true },
        area: { type: String, default: '', trim: true },
        mainPain: { type: String, default: '', trim: true },
        hasOwnRiders: { type: String, default: '', trim: true },
        topFeature: { type: String, default: '', trim: true },
        wantFreeMenu: { type: String, default: '', trim: true },
        notes: { type: String, default: '', trim: true },
        city: { type: String, default: 'aswan', index: true }
    },
    { timestamps: true, versionKey: false }
);

merchantSurveySchema.index({ createdAt: -1 });

const MerchantSurvey = mongoose.models.MerchantSurvey || mongoose.model('MerchantSurvey', merchantSurveySchema);

export default MerchantSurvey;
