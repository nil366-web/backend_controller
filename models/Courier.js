// viii/backend/models/Courier.js

const mongoose = require('mongoose');

const courierSchema = new mongoose.Schema({
  trackingNumber: {
    type: String
  },
  senderCompany: {
    type: String,
    required: true
  },
  recipient: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Person',
    required: true
  },
  description: {
    type: String
  },
  
  // UPDATED STATUS MANAGEMENT (mirrors appointment pattern)
  status: {
    type: String,
    enum: ['pending', 'accepted', 'rejected'],
    default: 'pending'
  },
  accepted_by: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Person'
  },
  accepted_at: {
    type: Date
  },
  rejected_by: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Person'
  },
  rejected_at: {
    type: Date
  },
  rejection_reason: {
    type: String
  },
  notes: {
    type: String
  }
}, {
  timestamps: true
});

module.exports = mongoose.model('Courier', courierSchema);