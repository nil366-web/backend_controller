// viii/backend/models/MeetingRoom.js - UPDATED

const mongoose = require('mongoose');

const meetingRoomSchema = new mongoose.Schema({
  roomName: {
    type: String,
    required: true,
    unique: true
  },
  maxCapacity: {
    type: Number,
    required: true,
    min: 3
  },
  location: {
    type: String,
    required: true
  },
  status: {
    type: String,
    enum: ['active', 'inactive'],
    default: 'inactive'
  },
  occupancy: {
    type: [{
      employee_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Person',
        required: true
      },
      startTime: {
        type: Date,
        required: true
      },
      endTime: {
        type: Date,
        required: true
      }
    }],
    default: undefined // This makes the field not show when empty
  }
}, {
  timestamps: true
});

module.exports = mongoose.model('MeetingRoom', meetingRoomSchema);



















// // backend\models\MeetingRoom.js

// const mongoose = require('mongoose');

// const meetingRoomSchema = new mongoose.Schema({
//   roomName: {
//     type: String,
//     required: true,
//     unique: true
//   },
//   maxCapacity: {
//     type: Number,
//     required: true,
//     min: 3
//   },
//   amenities: [{
//     type: String
//   }],
//   status: {
//     type: String,
//     enum: ['active', 'inactive'],
//     default: 'inactive'
//   },
//   occupancy: [{
//     meetingId: {
//       type: mongoose.Schema.Types.ObjectId,
//       ref: 'Meeting',
//       required: true
//     },
//     startTime: {
//       type: Date,
//       required: true
//     },
//     endTime: {
//       type: Date,
//       required: true
//     }
//   }]
// }, {
//   timestamps: true
// });

// module.exports = mongoose.model('MeetingRoom', meetingRoomSchema);



















// // backend\models\MeetingRoom.js

// const mongoose = require('mongoose');

// const meetingRoomSchema = new mongoose.Schema({
//   roomName: {
//     type: String,
//     required: true,
//     unique: true
//   },
//   maxCapacity: {
//     type: Number,
//     required: true,
//     min: 3
//   },
//   amenities: [{
//     type: String
//   }],
//   status: {
//     type: String,
//     enum: ['active','inactive', 'maintenance'],
//     default: 'inactive'
//   }
// }, {
//   timestamps: true
// });

// module.exports = mongoose.model('MeetingRoom', meetingRoomSchema);