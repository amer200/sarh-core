// src/modules/riders/models/RiderPlace.js
import mongoose from 'mongoose';

const riderPlaceSchema = new mongoose.Schema({
    city: {
        type: String,
        default: 'aswan',
        lowercase: true,
        trim: true,
        index: true
    },
    name: {
        type: String,
        required: [true, 'اسم المكان مطلوب'],
        trim: true
    },
    normalizedName: {
        type: String,
        required: true,
        index: true
    },
    category: {
        type: String,
        default: 'معلم',
        trim: true
    },
    lat: {
        type: Number,
        default: null
    },
    lng: {
        type: Number,
        default: null
    },
    note: {
        type: String,
        default: '',
        trim: true
    },
    submittedByRole: {
        type: String,
        enum: ['customer', 'rider', 'admin'],
        default: 'customer'
    },
    submittedByPhone: {
        type: String,
        default: '',
        trim: true
    },
    status: {
        type: String,
        enum: ['pending', 'approved', 'rejected'],
        default: 'pending',
        index: true
    }
}, { timestamps: true });

const RiderPlace = mongoose.model('RiderPlace', riderPlaceSchema);
export default RiderPlace;
