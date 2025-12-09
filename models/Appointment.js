// viii/backend/models/Appointment.js

const mongoose = require('mongoose');

const appointmentSchema = new mongoose.Schema({
  name: String,
  phone: String,
  email: String,
  personToMeet: String,
  employee_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Person',
    required: false
  },
  datetime: Date,
  type: { type: String, enum: ['walkin', 'scheduled'] },
  purpose: { type: String, default: 'Meeting' },
  company: { type: String, default: 'Not specified' },
  signature: {
    type: String,
    required: true
  },
  photo: { // ADD THIS FIELD
    type: String,
    required: false
  },
  // NEW STATUS FIELD
  status: {
    type: String,
    enum: ['pending', 'accepted', 'rejected', 'rescheduled'],
    default: 'pending'
  },
  // For rescheduling
  rescheduledTo: Date,
  rejection_reason: String
}, { 
  collection: 'visitrequests',
  timestamps: { createdAt: 'created_at', updatedAt: 'updatedAt' }
});

module.exports = mongoose.model('Appointment', appointmentSchema);