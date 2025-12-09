// C:\Users\Annesha Choudhury\viii\backend\models\Invite.js

const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

const inviteSchema = new mongoose.Schema({
    _id: {
        type: String,
        default: () => uuidv4()
    },
    visitor_name: {
        type: String,
        required: true,
        trim: true
    },
    visitor_email: {
        type: String,
        trim: true,
        lowercase: true
    },
    visitor_phone: {
        type: String,
        trim: true
    },
    host_id: {
        type: String,
        required: true,
        ref: 'User'
    },
    host_name: {
        type: String,
        trim: true
    },
    purpose: {
        type: String,
        trim: true
    },
    invite_date: {
        type: Date,
        required: true
    },
    invite_time: {
        type: String,
        required: true
    },
    expected_duration: {
        type: Number,
        default: 60 // minutes
    },
    status: {
        type: String,
        enum: ['pending', 'approved', 'rejected', 'expired', 'used'],
        default: 'pending'
    },
    qr_code_data: {
        type: String // Storing QR code as base64 data URL
    },
    scanned_at: {
        type: Date
    },
    scanned_by: {
        type: String // Security personnel ID who scanned the QR
    },
    rejection_reason: {
        type: String,
        trim: true
    }
}, {
    timestamps: true,
    toJSON: {
        transform: function(doc, ret) {
            ret.id = ret._id;
            delete ret._id;
            delete ret.__v;
            return ret;
        }
    }
});

// Index for better query performance
inviteSchema.index({ host_id: 1, created_at: -1 });
inviteSchema.index({ status: 1 });
inviteSchema.index({ invite_date: 1 });

// Add virtual for full datetime
inviteSchema.virtual('full_datetime').get(function() {
    if (this.invite_date && this.invite_time) {
        const date = new Date(this.invite_date);
        const [hours, minutes] = this.invite_time.split(':');
        date.setHours(parseInt(hours), parseInt(minutes));
        return date;
    }
    return null;
});

const Invite = mongoose.model('Invite', inviteSchema);

module.exports = Invite;