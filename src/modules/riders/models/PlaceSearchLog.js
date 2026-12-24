// src/modules/riders/models/PlaceSearchLog.js
import mongoose from 'mongoose';

const placeSearchLogSchema = new mongoose.Schema({
    city: {
        type: String,
        default: 'aswan',
        lowercase: true,
        trim: true,
        index: true
    },
    query: {
        type: String,
        required: true,
        trim: true
    },
    normalizedQuery: {
        type: String,
        required: true,
        index: true
    },
    hitsCount: {
        type: Number,
        default: 1
    },
    foundInLocal: {
        type: Boolean,
        default: false
    },
    lastSearchedAt: {
        type: Date,
        default: Date.now
    }
}, { timestamps: true });

placeSearchLogSchema.index({ city: 1, normalizedQuery: 1 }, { unique: true });

const PlaceSearchLog = mongoose.model('PlaceSearchLog', placeSearchLogSchema);
export default PlaceSearchLog;
