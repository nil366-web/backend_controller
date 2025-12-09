// viii/backend\models\Meeting.js

const mongoose = require('mongoose');

const meetingSchema = new mongoose.Schema({
  employee_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Person',
    required: true
  },
  room_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'MeetingRoom',
    required: true
  },
  title: {
    type: String,
    required: true
  },
  startTime: {
    type: Date,
    required: true
  },
  endTime: {
    type: Date,
    required: true
  },
  duration: {
    type: Number, // in minutes
    required: true,
    min: 30
  },
  attendeeCount: {
    type: Number,
    required: true,
    min: 3
  },
  status: {
    type: String,
    enum: ['scheduled', 'active', 'completed', 'cancelled'],
    default: 'scheduled'
  },
  extended: {
    type: Boolean,
    default: false
  },
  extensionReason: String
}, {
  timestamps: true
});

module.exports = mongoose.model('Meeting', meetingSchema);


















// const mongoose = require('mongoose');

// const meetingSchema = new mongoose.Schema({
//   employee_id: {
//     type: mongoose.Schema.Types.ObjectId,
//     ref: 'Person',
//     required: true
//   },
//   room_id: {
//     type: mongoose.Schema.Types.ObjectId,
//     ref: 'MeetingRoom',
//     required: true
//   },
//   title: {
//     type: String,
//     required: true
//   },
//   purpose: {
//     type: String,
//     required: true
//   },
//   startTime: {
//     type: Date,
//     required: true
//   },
//   endTime: {
//     type: Date,
//     required: true
//   },
//   duration: {
//     type: Number, // in minutes
//     required: true,
//     min: 30
//   },
//   attendeeCount: {
//     type: Number,
//     required: true,
//     min: 3
//   },
//   status: {
//     type: String,
//     enum: ['scheduled', 'active', 'completed', 'cancelled'],
//     default: 'scheduled'
//   },
//   extended: {
//     type: Boolean,
//     default: false
//   },
//   extensionReason: String
// }, {
//   timestamps: true
// });

// module.exports = mongoose.model('Meeting', meetingSchema);