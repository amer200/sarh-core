// src/models/DemoLead.js
import mongoose from 'mongoose';

const demoLeadSchema = new mongoose.Schema(
    {
        phone: {
            type: String,
            required: true,
            unique: true,
            index: true,
            trim: true
        },
        rawPhone: {
            type: String,
            default: ''
        },
        visits: {
            type: Number,
            default: 1
        },
        lastVisitAt: {
            type: Date,
            default: Date.now
        },
        ip: {
            type: String,
            default: ''
        },
        userAgent: {
            type: String,
            default: ''
        }
    },
    { timestamps: true }
);

export default mongoose.model('DemoLead', demoLeadSchema);
