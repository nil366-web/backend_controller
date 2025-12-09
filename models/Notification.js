// viii/backend/models/Notification.js - UPDATED

const mongoose = require('mongoose');

const notificationSchema = new mongoose.Schema({
  employee_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Person',
    required: true
  },
  visit_request_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Appointment'
    // Made optional for courier/meeting notifications
  },
  courier_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Courier'
    // Made optional for appointment/meeting notifications
  },
  meeting_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Meeting'
    // NEW: For meeting notifications
  },
  title: {
    type: String,
    required: true
  },
  message: {
    type: String,
    required: true
  },
  type: {
    type: String,
    enum: ['visit_request', 'approval', 'rejection', 'reminder', 'courier_delivery', 'meeting_update'],
    required: true
  },
  is_read: {
    type: Boolean,
    default: false
  },
  // NEW: Additional fields for meeting notifications
  meeting_status: {
    type: String,
    enum: ['scheduled', 'active', 'completed', 'cancelled', 'extended'],
    default: 'scheduled'
  },
  priority: {
    type: String,
    enum: ['low', 'medium', 'high'],
    default: 'medium'
  }
}, {
  timestamps: true,
  collection: 'notifications'
});

// Index for efficient meeting notification lookups
notificationSchema.index({ meeting_id: 1, meeting_status: 1 });

module.exports = mongoose.model('Notification', notificationSchema);



















// // backend/models/Notification.js

// const mongoose = require('mongoose');

// const notificationSchema = new mongoose.Schema({
//   employee_id: {
//     type: mongoose.Schema.Types.ObjectId,
//     ref: 'Person',
//     required: true
//   },
//   visit_request_id: {
//     type: mongoose.Schema.Types.ObjectId,
//     ref: 'Appointment'
//     // Made optional for courier notifications
//   },
//   courier_id: {
//     type: mongoose.Schema.Types.ObjectId,
//     ref: 'Courier'
//     // Made optional for appointment notifications
//   },
//   title: {
//     type: String,
//     required: true
//   },
//   message: {
//     type: String,
//     required: true
//   },
//   type: {
//     type: String,
//     enum: ['visit_request', 'approval', 'rejection', 'reminder', 'courier_delivery'],
//     required: true
//   },
//   is_read: {
//     type: Boolean,
//     default: false
//   }
// }, {
//   timestamps: true,
//   collection: 'notifications'
// });

// module.exports = mongoose.model('Notification', notificationSchema);