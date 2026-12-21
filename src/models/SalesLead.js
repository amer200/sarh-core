// src/models/SalesLead.js
import mongoose from 'mongoose';

const salesLeadSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            trim: true
        },
        phone: {
            type: String,
            required: true,
            unique: true,
            index: true,
            trim: true
        },
        city: {
            type: String,
            default: '',
            trim: true
        },
        category: {
            type: String,
            default: 'صالة ألعاب / كافيه',
            trim: true
        },
        source: {
            type: String,
            default: 'CRM',
            trim: true
        },
        assignedTo: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Affiliate',
            default: null,
            index: true
        },
        assignedAt: {
            type: Date,
            default: null
        },
        status: {
            type: String,
            enum: ['new', 'no_answer', 'callback', 'interested', 'demo_started', 'converted', 'not_interested'],
            default: 'new',
            index: true
        },
        notes: {
            type: String,
            default: '',
            trim: true
        },
        nextFollowUpAt: {
            type: Date,
            default: null
        },
        callCount: {
            type: Number,
            default: 0
        },
        lastCallAt: {
            type: Date,
            default: null
        }
    },
    { timestamps: true }
);

export default mongoose.model('SalesLead', salesLeadSchema);
