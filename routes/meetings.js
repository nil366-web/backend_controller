// viii/backend/routes/meetings.js

const express = require('express');
const Meeting = require('../models/Meeting');
const MeetingRoom = require('../models/MeetingRoom');
const Person = require('../models/Person');
const cron = require('node-cron');
const Notification = require('../models/Notification');
const axios = require('axios');

const router = express.Router();

// ========== NEW NOTIFICATION HELPER FUNCTION ==========

// Helper function to create/update meeting notifications
async function updateMeetingNotification(meeting, status) {
  try {
    const controllerEmployeeId = meeting.employee_id;
    
    const messageTemplates = {
      scheduled: `Meeting "${meeting.title}" has been scheduled for ${new Date(meeting.startTime).toLocaleString()} in ${meeting.room_id.roomName}`,
      active: `Meeting "${meeting.title}" is starting now in ${meeting.room_id.roomName}`,
      completed: `Meeting "${meeting.title}" has been completed`,
      cancelled: `Meeting "${meeting.title}" has been cancelled`
    };

    const titleTemplates = {
      scheduled: 'Meeting Scheduled',
      active: 'Meeting Started',
      completed: 'Meeting Completed', 
      cancelled: 'Meeting Cancelled'
    };

    console.log(`📢 Attempting to create meeting notification for: ${meeting._id}, status: ${status}`);
    
    // Use axios instead of fetch
    const response = await axios.post(`http://192.168.9.151:6000/api/notifications/meeting`, {
      meeting_id: meeting._id,
      employee_id: controllerEmployeeId,
      meeting_status: status,
      title: titleTemplates[status],
      message: messageTemplates[status]
    });

    console.log(`📢 Notification API Response Status: ${response.status}`);
    console.log(`✅ Meeting notification ${status} created:`, response.data.notification._id);
    
  } catch (error) {
    console.error('❌ Error creating meeting notification:', error.message);
    if (error.response) {
      console.error('❌ Response error:', error.response.status, error.response.data);
    }
    // Don't throw error - notification failure shouldn't break meeting operations
  }
}

// ========== CRON JOB FOR AUTO-UPDATING MEETING STATUS & ROOM OCCUPANCY ==========

// Run every minute to check meeting status and room occupancy
cron.schedule('* * * * *', async () => {
  try {
    const now = new Date();
    console.log(`🕒 Cron job running at: ${now.toLocaleString()}`);

    // Update meetings: scheduled → active when start time reached
    const meetingsToActivate = await Meeting.find({
      status: 'scheduled',
      startTime: { $lte: now }
    }).populate('employee_id').populate('room_id');

    for (const meeting of meetingsToActivate) {
      await Meeting.findByIdAndUpdate(meeting._id, { 
        status: 'active',
        $unset: { extensionReason: "" }
      });
      
      // CREATE ACTIVE NOTIFICATION
      await updateMeetingNotification(meeting, 'active');
    }

    if (meetingsToActivate.length > 0) {
      console.log(`✅ Auto-activated ${meetingsToActivate.length} meetings`);
    }

    // Update meetings: active → completed when end time passed
    const meetingsToComplete = await Meeting.find({
      status: 'active',
      endTime: { $lte: now }
    }).populate('employee_id').populate('room_id');

    for (const meeting of meetingsToComplete) {
      await Meeting.findByIdAndUpdate(meeting._id, { status: 'completed' });
      
      // CREATE COMPLETED NOTIFICATION
      await updateMeetingNotification(meeting, 'completed');
    }

    if (meetingsToComplete.length > 0) {
      console.log(`✅ Auto-completed ${meetingsToComplete.length} meetings`);
    }

    // Update room occupancy based on current active meetings
    await updateRoomOccupancy();

  } catch (error) {
    console.error('❌ Cron job error:', error);
  }
});

// Function to update room occupancy
async function updateRoomOccupancy() {
  try {
    const now = new Date();
    
    // Get all active meetings
    const activeMeetings = await Meeting.find({
      status: 'active'
    }).populate('room_id').populate('employee_id');

    // Reset all room status to inactive first
    await MeetingRoom.updateMany({}, { 
      status: 'inactive',
      $unset: { occupancy: "" } // Remove occupancy field when inactive
    });

    // Update occupancy for rooms with active meetings
    for (const meeting of activeMeetings) {
      await MeetingRoom.findByIdAndUpdate(
        meeting.room_id._id,
        {
          status: 'active',
          occupancy: [{
            employee_id: meeting.employee_id._id,
            startTime: meeting.startTime,
            endTime: meeting.endTime
          }]
        }
      );
    }

    console.log(`🏢 Updated room occupancy for ${activeMeetings.length} active meetings`);
  } catch (error) {
    console.error('Error updating room occupancy:', error);
  }
}

// ========== EXISTING ROUTES WITH UPDATES ==========

// GET all meetings for controller with filtering, sorting, and pagination
router.get('/', async (req, res) => {
  try {
    const { filter, sort = 'startTime', order = 'desc', page = 1, limit = 10, sortBy, sortOrder } = req.query;
    const pageNum = parseInt(page);
    const limitNum = parseInt(limit);
    const skip = (pageNum - 1) * limitNum;
    
    console.log('🔍 Backend: Fetching meetings with filters:', { 
      filter, sort, order, page: pageNum, limit: limitNum, sortBy, sortOrder 
    });

    // Build query object
    const query = {};
    if (filter && filter !== 'all') {
      query.status = filter;
    }

    let meetings;
    let total;

    // Check if custom sorting is requested
    if (sortBy === 'status_priority' && sortOrder === 'custom') {
      console.log('🔄 Applying custom meeting sorting logic');
      
      // Get total count for pagination info
      total = await Meeting.countDocuments(query);
      
      // Custom sorting logic using aggregation pipeline
      meetings = await Meeting.aggregate([
        { $match: query },
        {
          $addFields: {
            statusPriority: {
              $switch: {
                branches: [
                  { case: { $eq: ["$status", "active"] }, then: 1 },
                  { case: { $eq: ["$status", "scheduled"] }, then: 2 },
                  { case: { $eq: ["$status", "completed"] }, then: 3 },
                  { case: { $eq: ["$status", "cancelled"] }, then: 3 }
                ],
                default: 4
              }
            },
            // For active meetings: most recent start time first (descending)
            activeSort: {
              $cond: {
                if: { $eq: ["$status", "active"] },
                then: { $multiply: [-1, { $toLong: "$startTime" }] }, // Negative for descending
                else: 0
              }
            },
            // For scheduled meetings: closest upcoming first (ascending)
            scheduledSort: {
              $cond: {
                if: { $eq: ["$status", "scheduled"] },
                then: { $toLong: "$startTime" }, // Positive for ascending
                else: 0
              }
            },
            // For completed/cancelled: most recent end time first (descending)
            completedSort: {
              $cond: {
                if: { $in: ["$status", ["completed", "cancelled"]] },
                then: { $multiply: [-1, { $toLong: "$endTime" }] }, // Negative for descending
                else: 0
              }
            }
          }
        },
        {
          $sort: {
            statusPriority: 1,        // Priority 1: Status order
            activeSort: 1,            // Priority 2: Active meetings sorting
            scheduledSort: 1,         // Priority 3: Scheduled meetings sorting  
            completedSort: 1,         // Priority 4: Completed/Cancelled sorting
            startTime: -1             // Fallback: Most recent first
          }
        },
        { $skip: skip },
        { $limit: limitNum }
      ]);

      // Populate the aggregated results
      meetings = await Meeting.populate(meetings, [
        { path: 'employee_id', select: 'name email department' },
        { path: 'room_id', select: 'roomName maxCapacity amenities status occupancy' }
      ]);

      console.log(`📅 Custom sorted ${meetings.length} meetings`);

    } else {
      // Default sorting (existing logic)
      const sortOptions = {};
      const sortField = sort === 'title' ? 'title' : 'startTime';
      sortOptions[sortField] = order === 'asc' ? 1 : -1;

      // Get total count for pagination info
      total = await Meeting.countDocuments(query);

      meetings = await Meeting.find(query)
        .populate('employee_id', 'name email department')
        .populate('room_id', 'roomName maxCapacity amenities status occupancy')
        .sort(sortOptions)
        .skip(skip)
        .limit(limitNum);

      console.log(`📅 Default sorted ${meetings.length} meetings`);
    }

    // Calculate pagination info
    const totalPages = Math.ceil(total / limitNum);
    const hasMore = pageNum < totalPages;

    // Send single response
    res.json({
      data: meetings,
      total,
      page: pageNum,
      limit: limitNum,
      totalPages,
      hasMore
    });

  } catch (error) {
    console.error('Error fetching meetings for controller:', error);
    res.status(500).json({ error: error.message });
  }
});

// GET all meeting rooms
router.get('/meeting-rooms', async (req, res) => {
  try {
    // Show ALL rooms for booking (inactive = available, active = occupied)
    const rooms = await MeetingRoom.find({}); // Remove status filter
    console.log(`🏢 Found ${rooms.length} meeting rooms (all statuses)`);
    res.json(rooms);
  } catch (error) {
    console.error('Error fetching meeting rooms:', error);
    res.status(500).json({ error: error.message });
  }
});

// ✅ NEW ENDPOINT: Create meeting room (for testing/seeding)
router.post('/meeting-rooms', async (req, res) => {
  try {
    const { roomName, maxCapacity, amenities, status } = req.body;

    // Validate required fields
    if (!roomName || !maxCapacity) {
      return res.status(400).json({ error: 'Room name and capacity are required' });
    }

    // Check if room already exists
    const existingRoom = await MeetingRoom.findOne({ roomName });
    if (existingRoom) {
      return res.status(400).json({ error: 'Room name already exists' });
    }

    const room = new MeetingRoom({
      roomName,
      maxCapacity,
      amenities: amenities || [],
      status: status || 'active'
    });

    await room.save();

    console.log(`✅ Meeting room created: ${room.roomName}`);
    res.status(201).json({
      success: true,
      message: 'Meeting room created successfully',
      room
    });
  } catch (error) {
    console.error('Error creating meeting room:', error);
    res.status(500).json({ error: error.message });
  }
});

// ✅ NEW ENDPOINT: Seed demo meeting rooms
router.post('/seed-rooms', async (req, res) => {
  try {
    const demoRooms = [
      {
        roomName: "Conference Room A",
        maxCapacity: 10,
        amenities: ["Projector", "Whiteboard", "Video Conferencing", "WiFi"],
        status: "active"
      },
      {
        roomName: "Executive Boardroom",
        maxCapacity: 15,
        amenities: ["Smart TV", "Conference Phone", "Catering Service", "WiFi", "Air Conditioning"],
        status: "active"
      },
      {
        roomName: "Creative Studio",
        maxCapacity: 8,
        amenities: ["Whiteboard Wall", "Brainstorming Tools", "Comfortable Seating", "WiFi"],
        status: "active"
      },
      {
        roomName: "Focus Room 1",
        maxCapacity: 4,
        amenities: ["Monitor", "Phone Charger", "WiFi"],
        status: "active"
      },
      {
        roomName: "Focus Room 2", 
        maxCapacity: 4,
        amenities: ["Monitor", "Phone Charger", "WiFi"],
        status: "active"
      },
      {
        roomName: "Training Room",
        maxCapacity: 20,
        amenities: ["Projector", "Sound System", "Multiple Whiteboards", "WiFi", "Catering Service"],
        status: "inactive"
      },
      {
        roomName: "Client Meeting Room",
        maxCapacity: 6,
        amenities: ["Smart Display", "Video Conferencing", "Refreshments", "WiFi"],
        status: "active"
      }
    ];

    // Clear existing rooms and insert demo data
    await MeetingRoom.deleteMany({});
    const createdRooms = await MeetingRoom.insertMany(demoRooms);

    console.log(`✅ Seeded ${createdRooms.length} meeting rooms`);
    res.json({
      success: true,
      message: `Successfully seeded ${createdRooms.length} meeting rooms`,
      rooms: createdRooms
    });
  } catch (error) {
    console.error('Error seeding meeting rooms:', error);
    res.status(500).json({ error: error.message });
  }
});

// GET available time slots for a room on specific date range - ENHANCED DEBUGGING VERSION
router.get('/availability/:roomId/:date', async (req, res) => {
  try {
    const { roomId, date } = req.params;
    const { currentTime, endDate } = req.query;
    
    console.log('🔍 Backend: Checking availability for:', { roomId, date, currentTime, endDate });
    
    // Determine time range based on extended mode
    const selectedDate = new Date(date);
    let startOfRange, endOfRange;

    if (endDate) {
      // EXTENDED MODE: 9:00 AM Today - 8:30 AM Next Day
      startOfRange = new Date(selectedDate);
      startOfRange.setHours(9, 0, 0, 0); // 9:00 AM today
      
      endOfRange = new Date(selectedDate);  // CORRECT - starts from selected date
      endOfRange.setDate(endOfRange.getDate() + 1); // Then moves to next day
      endOfRange.setHours(8, 30, 0, 0);

      // endOfRange = new Date(endDate);
      // endOfRange.setHours(8, 30, 0, 0); // 8:30 AM next day
      
      console.log(`🌙 EXTENDED MODE: Today ${startOfRange.toLocaleString()} → Tomorrow ${endOfRange.toLocaleString()}`);
    } else {
      // STANDARD MODE: 9:00 AM - 6:00 PM (Same Day)
      startOfRange = new Date(selectedDate);
      startOfRange.setHours(9, 0, 0, 0); // 9:00 AM
      
      endOfRange = new Date(selectedDate);
      endOfRange.setHours(18, 0, 0, 0); // 6:00 PM
      
      console.log(`🌞 STANDARD MODE: ${startOfRange.toLocaleString()} → ${endOfRange.toLocaleString()}`);
    }

    // Check if selected date is today
    const today = new Date();
    const isToday = selectedDate.toDateString() === today.toDateString();
    
    console.log(`📅 Date check: Selected ${selectedDate.toDateString()}, Today ${today.toDateString()}, IsToday: ${isToday}`);
    
    // ENHANCED DEBUGGING: Find ALL existing bookings for this room that overlap with the range
    console.log(`🔍 Querying meetings for room ${roomId} between ${startOfRange.toISOString()} and ${endOfRange.toISOString()}`);
    
    const existingMeetings = await Meeting.find({
      room_id: roomId,
      $and: [
        { startTime: { $lt: endOfRange } },  // Meeting starts before range ends
        { endTime: { $gt: startOfRange } }   // Meeting ends after range starts
      ],
      status: { $in: ['scheduled', 'active'] }
    }).sort({ startTime: 1 });

    console.log(`📅 Found ${existingMeetings.length} existing meetings for room ${roomId}`);
    
    // ENHANCED DEBUGGING: Log all existing meetings with detailed info
    if (existingMeetings.length > 0) {
      console.log('🚨 CONFLICTING MEETINGS FOUND:');
      existingMeetings.forEach((meeting, index) => {
        const meetingStart = new Date(meeting.startTime);
        const meetingEnd = new Date(meeting.endTime);
        console.log(`   ${index + 1}. "${meeting.title}"`);
        console.log(`      Start: ${meetingStart.toLocaleString()}`);
        console.log(`      End:   ${meetingEnd.toLocaleString()}`);
        console.log(`      Duration: ${meeting.duration} mins`);
        console.log(`      Status: ${meeting.status}`);
        
        // Check if this meeting affects overnight slots
        const affectsOvernight = meetingEnd.getHours() < 9 || meetingStart.getHours() >= 18;
        if (affectsOvernight) {
          console.log(`      ⚠️  AFFECTS OVERNIGHT SLOTS`);
        }
      });
    } else {
      console.log('✅ No conflicting meetings found');
    }

    // Generate available time slots (30-minute intervals)
    const availableSlots = [];
    const currentTimeObj = new Date(startOfRange);
    let slotCount = 0;
    let occupiedCount = 0;
    let pastCount = 0;
    
    console.log(`⏰ Generating slots from ${currentTimeObj.toLocaleString()} to ${endOfRange.toLocaleString()}`);

    while (currentTimeObj <= endOfRange) {
      slotCount++;
      const slotEnd = new Date(currentTimeObj.getTime() + 30 * 60000); // 30 minutes
      
      // ENHANCED DEBUGGING: Track specific problematic slots
      const isEightThirtyAM = currentTimeObj.getHours() === 8 && currentTimeObj.getMinutes() === 30;
      const isOvernightSlot = currentTimeObj.getHours() < 9 || currentTimeObj.getDate() !== selectedDate.getDate();
      
      if (isEightThirtyAM || (isOvernightSlot && currentTimeObj.getHours() === 0)) {
        console.log(`🔍 CHECKING CRITICAL SLOT: ${currentTimeObj.toLocaleString()} - ${slotEnd.toLocaleString()}`);
      }
      
      // Check if this slot conflicts with any existing meeting
      let conflictMeeting = null;
      const isOccupied = existingMeetings.some(meeting => {
        const meetingStart = new Date(meeting.startTime);
        const meetingEnd = new Date(meeting.endTime);
        
        // Check for overlap: current slot overlaps with meeting
        const overlap = (currentTimeObj < meetingEnd && slotEnd > meetingStart);
        
        if (overlap) {
          conflictMeeting = meeting;
          if (isEightThirtyAM || isOvernightSlot) {
            console.log(`   🚨 CRITICAL SLOT CONFLICT: ${currentTimeObj.toLocaleTimeString()} conflicts with: "${meeting.title}"`);
            console.log(`       Meeting: ${meetingStart.toLocaleString()} - ${meetingEnd.toLocaleString()}`);
            console.log(`       Slot:    ${currentTimeObj.toLocaleString()} - ${slotEnd.toLocaleString()}`);
          }
        }
        
        return overlap;
      });

      // Check if slot is in the past (for today only)
      let isPast = false;
      if (isToday && currentTime) {
        const [currentHours, currentMinutes] = currentTime.split(':').map(Number);
        const slotHours = currentTimeObj.getHours();
        const slotMinutes = currentTimeObj.getMinutes();
        
        const currentTotalMinutes = currentHours * 60 + currentMinutes;
        const slotTotalMinutes = slotHours * 60 + slotMinutes;
        
        isPast = slotTotalMinutes < currentTotalMinutes;
      }

      if (!isOccupied && !isPast) {
        availableSlots.push({
          startTime: new Date(currentTimeObj),
          endTime: new Date(slotEnd),
          isPast: isPast
        });
        
        if (isEightThirtyAM) {
          console.log(`   ✅ 8:30 AM SLOT IS AVAILABLE`);
        }
      } else {
        if (isOccupied) occupiedCount++;
        if (isPast) pastCount++;
        
        if (isEightThirtyAM) {
          console.log(`   ❌ 8:30 AM SLOT BLOCKED - Occupied: ${isOccupied}, Past: ${isPast}`);
          if (conflictMeeting) {
            console.log(`       Blocked by: "${conflictMeeting.title}"`);
          }
        }
      }
      
      currentTimeObj.setTime(currentTimeObj.getTime() + 30 * 60000); // Move to next slot
    }

    console.log(`⏰ SLOT GENERATION SUMMARY:`);
    console.log(`   - Total slots checked: ${slotCount}`);
    console.log(`   - Available slots: ${availableSlots.length}`);
    console.log(`   - Occupied slots: ${occupiedCount}`);
    console.log(`   - Past slots: ${pastCount}`);
    console.log(`   - Range: ${startOfRange.toLocaleString()} - ${endOfRange.toLocaleString()}`);
    
    // ENHANCED DEBUGGING: Check overnight slots specifically
    const overnightSlots = availableSlots.filter(slot => {
      const slotTime = new Date(slot.startTime);
      return slotTime.getHours() < 9 || slotTime.getDate() !== selectedDate.getDate();
    });
    
    const eightThirtySlots = availableSlots.filter(slot => {
      const slotTime = new Date(slot.startTime);
      return slotTime.getHours() === 8 && slotTime.getMinutes() === 30;
    });
    
    console.log(`🌙 OVERNIGHT SLOTS ANALYSIS:`);
    console.log(`   - Total overnight slots (12AM-8:30AM): ${overnightSlots.length}`);
    console.log(`   - 8:30 AM slots available: ${eightThirtySlots.length}`);
    
    if (overnightSlots.length > 0) {
      console.log(`   - First overnight: ${overnightSlots[0]?.startTime.toLocaleString()}`);
      console.log(`   - Last overnight: ${overnightSlots[overnightSlots.length-1]?.startTime.toLocaleString()}`);
    } else {
      console.log(`   ❌ NO OVERNIGHT SLOTS AVAILABLE - THIS IS THE PROBLEM`);
    }

    res.json({
      date: selectedDate.toISOString().split('T')[0],
      range: {
        start: startOfRange.toISOString(),
        end: endOfRange.toISOString()
      },
      availableSlots,
      existingMeetings: existingMeetings.map(m => ({
        startTime: m.startTime,
        endTime: m.endTime,
        title: m.title
      })),
      isToday: isToday
    });
  } catch (error) {
    console.error('Error checking availability:', error);
    res.status(500).json({ error: error.message });
  }
});

// POST create new meeting with smart suggestions (PURPOSE FIELD REMOVED)
router.post('/', async (req, res) => {
  try {
    const { employee_id, room_id, title, startTime, duration, attendeeCount } = req.body;

    console.log('📥 Received meeting booking request:', req.body);

    // Validate required fields (purpose removed)
    if (!employee_id || !room_id || !title || !startTime || !duration || !attendeeCount) {
      console.log('❌ Missing required fields');
      return res.status(400).json({ error: 'All fields are required' });
    }

    // Validate minimum duration
    if (duration < 30) {
      return res.status(400).json({ error: 'Minimum meeting duration is 30 minutes' });
    }

    // Validate minimum attendees
    if (attendeeCount < 3) {
      return res.status(400).json({ error: 'Minimum 3 attendees required' });
    }

    const startTimeDate = new Date(startTime);
    const endTimeDate = new Date(startTimeDate.getTime() + duration * 60000);

    // Check if this is an extended hours meeting
    // === REPLACE WITH THIS UPDATED IST VALIDATION ===
console.log('🔍 EXTENDED HOURS VALIDATION - IST TIMEZONE');

// Use local IST methods (getHours, getDate) instead of UTC
const startHour = startTimeDate.getHours();
const startMinute = startTimeDate.getMinutes();
const endHour = endTimeDate.getHours();
const endMinute = endTimeDate.getMinutes();

console.log(`IST Times - Start: ${startHour}:${startMinute}, End: ${endHour}:${endMinute}`);

// Check if this qualifies as extended hours using IST
const isExtendedHoursMeeting = startHour >= 18 || endHour < 9 || 
                               (startTimeDate.getDate() !== endTimeDate.getDate());

console.log(`Is Extended Hours Meeting (IST): ${isExtendedHoursMeeting}`);

if (isExtendedHoursMeeting) {
  // FIX: For overnight meetings, use the previous day as reference
  let referenceDate = new Date(startTimeDate);
  
  // If meeting starts before 6 PM (overnight), use previous day
  if (startHour < 18 && startHour >= 0) {
    referenceDate.setDate(referenceDate.getDate() - 1);
  }
  
  referenceDate.setHours(0, 0, 0, 0);
  
  const extendedWindowStart = new Date(referenceDate);
  extendedWindowStart.setHours(18, 0, 0, 0); // 6:00 PM IST
  
  const extendedWindowEnd = new Date(referenceDate);
  extendedWindowEnd.setDate(extendedWindowEnd.getDate() + 1);
  extendedWindowEnd.setHours(8, 30, 0, 0); // 8:30 AM IST next day

  console.log(`Reference Date: ${referenceDate.toString()}`);
  console.log(`IST Valid Window: ${extendedWindowStart.toString()} to ${extendedWindowEnd.toString()}`);
  console.log(`Meeting Start: ${startTimeDate.toString()}`);
  console.log(`Meeting End: ${endTimeDate.toString()}`);
  console.log(`Start in window: ${startTimeDate >= extendedWindowStart}`);
  console.log(`End in window: ${endTimeDate <= extendedWindowEnd}`);

  // Validate the meeting falls within extended hours window
  const isValidExtendedHours = 
    startTimeDate >= extendedWindowStart && 
    endTimeDate <= extendedWindowEnd;

  console.log(`Is Valid Extended Hours: ${isValidExtendedHours}`);

  if (!isValidExtendedHours) {
    console.log('❌ Extended hours validation FAILED');
    return res.status(400).json({
      error: 'Extended hours meetings can only be scheduled between 6 PM today and 8:30 AM next day (IST)'
    });
  }
  
  console.log('✅ Extended hours validation PASSED');
}else {
        // STANDARD HOURS: 9:00 AM - 6:00 PM (Same Day)
        const startHour = startTimeDate.getHours();
        const startMinute = startTimeDate.getMinutes();
        const endHour = endTimeDate.getHours();
        const endMinute = endTimeDate.getMinutes();

        // Convert to total minutes for easier comparison
        const startTotalMinutes = startHour * 60 + startMinute;
        const endTotalMinutes = endHour * 60 + endMinute;

        // Business hours: 9:00 AM (9*60=540) to 6:00 PM (18*60=1080)
        const businessStart = 9 * 60;  // 9:00 AM
        const businessEnd = 18 * 60;   // 6:00 PM

        if (startTotalMinutes < businessStart || endTotalMinutes > businessEnd) {
          return res.status(400).json({ 
            error: 'Standard hours meetings can only be scheduled between 9 AM and 6 PM' 
          });
        }
      }

      // Get selected room details
      const selectedRoom = await MeetingRoom.findById(room_id);
      if (!selectedRoom) {
        return res.status(404).json({ error: 'Meeting room not found' });
      }

    // Check capacity
    if (attendeeCount > selectedRoom.maxCapacity) {
      // Find alternative rooms with sufficient capacity
      const alternativeRooms = await MeetingRoom.find({
        maxCapacity: { $gte: attendeeCount },
        status: 'active',
        _id: { $ne: room_id }
      });

      console.log(`📊 Capacity exceeded. Found ${alternativeRooms.length} alternative rooms`);

      return res.status(400).json({
        error: `Room capacity exceeded. Maximum capacity: ${selectedRoom.maxCapacity}`,
        suggestions: {
          type: 'capacity',
          alternativeRooms: alternativeRooms.map(room => ({
            room_id: room._id,
            roomName: room.roomName,
            maxCapacity: room.maxCapacity
          }))
        }
      });
    }

    // Check availability
    const conflictingMeeting = await Meeting.findOne({
      room_id,
      startTime: { $lt: endTimeDate },
      endTime: { $gt: startTimeDate },
      status: { $in: ['scheduled', 'active'] }
    });

    if (conflictingMeeting) {
      // Find available rooms in the same time slot
      const availableRooms = await MeetingRoom.aggregate([
        {
          $match: {
            status: 'active',
            maxCapacity: { $gte: attendeeCount },
            _id: { $ne: room_id }
          }
        },
        {
          $lookup: {
            from: 'meetings',
            let: { roomId: '$_id' },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: ['$room_id', '$$roomId'] },
                  startTime: { $lt: endTimeDate },
                  endTime: { $gt: startTimeDate },
                  status: { $in: ['scheduled', 'active'] }
                }
              }
            ],
            as: 'conflicts'
          }
        },
        {
          $match: {
            'conflicts': { $size: 0 }
          }
        }
      ]);

      console.log(`📊 Room unavailable. Found ${availableRooms.length} available alternative rooms`);

      return res.status(400).json({
        error: 'Room is already booked for the selected time slot',
        suggestions: {
          type: 'availability',
          alternativeRooms: availableRooms.map(room => ({
            room_id: room._id,
            roomName: room.roomName,
            maxCapacity: room.maxCapacity
          }))
        }
      });
    }

    // Create the meeting (PURPOSE FIELD REMOVED)
    const meeting = new Meeting({
      employee_id,
      room_id,
      title,
      startTime: startTimeDate,
      endTime: endTimeDate,
      duration,
      attendeeCount,
      status: 'scheduled'
    });

    await meeting.save();

    // Populate the meeting for notification
    const populatedMeeting = await Meeting.findById(meeting._id)
      .populate('employee_id', 'name email department')
      .populate('room_id', 'roomName maxCapacity amenities');

    // CREATE SCHEDULED NOTIFICATION
    console.log('🔄 Creating meeting notification...');
    console.log('📊 Meeting data:', {
      id: populatedMeeting._id,
      title: populatedMeeting.title,
      room: populatedMeeting.room_id?.roomName,
      employee: populatedMeeting.employee_id?.name
    });

    try {
      await updateMeetingNotification(populatedMeeting, 'scheduled');
      console.log('✅ Meeting notification process completed');
    } catch (error) {
      console.error('❌ Meeting notification failed:', error);
    }

    console.log(`✅ Meeting created: ${meeting._id} - ${meeting.title}`);
    res.status(201).json({
      success: true,
      message: 'Meeting scheduled successfully',
      meeting: populatedMeeting
    });

  } catch (error) {
    console.error('Error creating meeting:', error);
    res.status(500).json({ error: error.message });
  }
});

// PUT update meeting status with enhanced logic - FIXED EXTENSION ISSUE
router.put('/:id/status', async (req, res) => {
  try {
    const { status, extensionReason } = req.body;
    const meetingId = req.params.id;

    console.log(`🔄 Updating meeting ${meetingId} status to: ${status}`);

    // Get the meeting first to validate
    const meeting = await Meeting.findById(meetingId)
      .populate('employee_id', 'name email department')
      .populate('room_id', 'roomName maxCapacity amenities');
      
    if (!meeting) {
      return res.status(404).json({ error: 'Meeting not found' });
    }

    // Validate status transition
    const now = new Date();
    
    // Cannot cancel meetings that have already started
    if (status === 'cancelled' && meeting.startTime <= now) {
      return res.status(400).json({ 
        error: 'Cannot cancel meeting after its scheduled start time' 
      });
    }

    // Manual completion - can only complete active meetings
    if (status === 'completed' && meeting.status !== 'active') {
      return res.status(400).json({ 
        error: 'Can only complete active meetings' 
      });
    }

    const updateData = { status };

    // Handle extension - FIXED: Allow extension for any active meeting (not just today)
    if (status === 'active' && extensionReason) {
      // Check if room is available for extension
      const extendedEndTime = new Date(meeting.endTime.getTime() + 30 * 60000); // 30 min extension
      
      const conflictingMeeting = await Meeting.findOne({
        room_id: meeting.room_id,
        _id: { $ne: meetingId },
        startTime: { $lt: extendedEndTime },
        endTime: { $gt: meeting.endTime },
        status: { $in: ['scheduled', 'active'] }
      });

      if (conflictingMeeting) {
        return res.status(400).json({ 
          error: 'Room not available for extension. Another meeting is scheduled.' 
        });
      }

      updateData.extended = true;
      updateData.extensionReason = extensionReason;
      updateData.endTime = extendedEndTime;
      updateData.duration = meeting.duration + 30;
      
      console.log(`📝 Meeting extended by 30 minutes: ${extensionReason}`);
      console.log(`   - Original end: ${meeting.endTime.toLocaleString()}`);
      console.log(`   - Extended end: ${extendedEndTime.toLocaleString()}`);
    }

    const updatedMeeting = await Meeting.findByIdAndUpdate(
      meetingId,
      updateData,
      { new: true }
    ).populate('employee_id', 'name email department')
     .populate('room_id', 'roomName maxCapacity amenities');

    // UPDATE NOTIFICATION BASED ON NEW STATUS
    if (['active', 'completed', 'cancelled'].includes(status)) {
      console.log(`🔄 Updating meeting notification to: ${status}`);
      await updateMeetingNotification(updatedMeeting, status);
    }

    // Update room occupancy if status changed to active or completed
    if (status === 'active' || status === 'completed') {
      await updateRoomOccupancy();
    }

    console.log(`✅ Meeting ${updatedMeeting._id} status updated to: ${status}`);
    res.json({
      success: true,
      message: `Meeting ${status} successfully`,
      meeting: updatedMeeting
    });
  } catch (error) {
    console.error('Error updating meeting status:', error);
    res.status(500).json({ error: error.message });
  }
});

// GET meeting details for detailed view
router.get('/:id', async (req, res) => {
  try {
    const meeting = await Meeting.findById(req.params.id)
      .populate('employee_id', 'name email department')
      .populate('room_id', 'roomName maxCapacity amenities status occupancy');

    if (!meeting) {
      return res.status(404).json({ error: 'Meeting not found' });
    }

    res.json(meeting);
  } catch (error) {
    console.error('Error fetching meeting details:', error);
    res.status(500).json({ error: error.message });
  }
});

// POST extend meeting duration - FIXED EXTENSION ISSUE
router.post('/:id/extend', async (req, res) => {
  try {
    const { extensionReason } = req.body;
    const meetingId = req.params.id;

    console.log(`🔄 Extending meeting ${meetingId}`);

    const meeting = await Meeting.findById(meetingId)
      .populate('employee_id', 'name email department')
      .populate('room_id', 'roomName maxCapacity amenities');
      
    if (!meeting) {
      return res.status(404).json({ error: 'Meeting not found' });
    }

    if (meeting.status !== 'active') {
      return res.status(400).json({ 
        error: 'Can only extend active meetings' 
      });
    }

    // FIXED: Remove any date restrictions - allow extension for any active meeting
    // Check if room is available for extension
    const extendedEndTime = new Date(meeting.endTime.getTime() + 30 * 60000);
    
    const conflictingMeeting = await Meeting.findOne({
      room_id: meeting.room_id,
      _id: { $ne: meetingId },
      startTime: { $lt: extendedEndTime },
      endTime: { $gt: meeting.endTime },
      status: { $in: ['scheduled', 'active'] }
    });

    if (conflictingMeeting) {
      return res.status(400).json({ 
        error: 'Room not available for extension. Another meeting is scheduled.' 
        });
    }

    // Update meeting with extension
    const updatedMeeting = await Meeting.findByIdAndUpdate(
      meetingId,
      {
        extended: true,
        extensionReason,
        endTime: extendedEndTime,
        duration: meeting.duration + 30
      },
      { new: true }
    ).populate('employee_id', 'name email department')
     .populate('room_id', 'roomName maxCapacity amenities');

    // Update room occupancy
    await updateRoomOccupancy();

    console.log(`✅ Meeting ${meetingId} extended by 30 minutes`);
    console.log(`   - Original end: ${meeting.endTime.toLocaleString()}`);
    console.log(`   - Extended end: ${extendedEndTime.toLocaleString()}`);
    
    res.json({
      success: true,
      message: 'Meeting extended successfully',
      meeting: updatedMeeting
    });
  } catch (error) {
    console.error('Error extending meeting:', error);
    res.status(500).json({ error: error.message });
  }
});

// PUT manual completion of meeting (for early endings)
router.put('/:id/complete', async (req, res) => {
  try {
    const meetingId = req.params.id;

    console.log(`🔄 Manually completing meeting ${meetingId}`);

    const meeting = await Meeting.findById(meetingId)
      .populate('employee_id', 'name email department')
      .populate('room_id', 'roomName maxCapacity amenities');
      
    if (!meeting) {
      return res.status(404).json({ error: 'Meeting not found' });
    }

    if (meeting.status !== 'active') {
      return res.status(400).json({ 
        error: 'Can only complete active meetings' 
      });
    }

    const updatedMeeting = await Meeting.findByIdAndUpdate(
      meetingId,
      { status: 'completed' },
      { new: true }
    ).populate('employee_id', 'name email department')
     .populate('room_id', 'roomName maxCapacity amenities');

    // UPDATE COMPLETED NOTIFICATION
    console.log('🔄 Creating completed meeting notification...');
    await updateMeetingNotification(updatedMeeting, 'completed');

    // Update room occupancy
    await updateRoomOccupancy();

    console.log(`✅ Meeting ${meetingId} manually completed`);
    res.json({
      success: true,
      message: 'Meeting completed successfully',
      meeting: updatedMeeting
    });
  } catch (error) {
    console.error('Error manually completing meeting:', error);
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;



















// // backend/routes/meetings.js

// const express = require('express');
// const Meeting = require('../models/Meeting');
// const MeetingRoom = require('../models/MeetingRoom');
// const Person = require('../models/Person');
// const cron = require('node-cron');
// const Notification = require('../models/Notification');
// const axios = require('axios');

// const router = express.Router();

// // ========== NEW NOTIFICATION HELPER FUNCTION ==========

// // Helper function to create/update meeting notifications
// async function updateMeetingNotification(meeting, status) {
//   try {
//     const controllerEmployeeId = meeting.employee_id;
    
//     const messageTemplates = {
//       scheduled: `Meeting "${meeting.title}" has been scheduled for ${new Date(meeting.startTime).toLocaleString()} in ${meeting.room_id.roomName}`,
//       active: `Meeting "${meeting.title}" is starting now in ${meeting.room_id.roomName}`,
//       completed: `Meeting "${meeting.title}" has been completed`,
//       cancelled: `Meeting "${meeting.title}" has been cancelled`
//     };

//     const titleTemplates = {
//       scheduled: 'Meeting Scheduled',
//       active: 'Meeting Started',
//       completed: 'Meeting Completed', 
//       cancelled: 'Meeting Cancelled'
//     };

//     console.log(`📢 Attempting to create meeting notification for: ${meeting._id}, status: ${status}`);
    
//     // Use axios instead of fetch
//     const response = await axios.post(`http://192.168.9.151:6000/api/notifications/meeting`, {
//       meeting_id: meeting._id,
//       employee_id: controllerEmployeeId,
//       meeting_status: status,
//       title: titleTemplates[status],
//       message: messageTemplates[status]
//     });

//     console.log(`📢 Notification API Response Status: ${response.status}`);
//     console.log(`✅ Meeting notification ${status} created:`, response.data.notification._id);
    
//   } catch (error) {
//     console.error('❌ Error creating meeting notification:', error.message);
//     if (error.response) {
//       console.error('❌ Response error:', error.response.status, error.response.data);
//     }
//     // Don't throw error - notification failure shouldn't break meeting operations
//   }
// }

// // ========== CRON JOB FOR AUTO-UPDATING MEETING STATUS & ROOM OCCUPANCY ==========

// // Run every minute to check meeting status and room occupancy
// cron.schedule('* * * * *', async () => {
//   try {
//     const now = new Date();
//     console.log(`🕒 Cron job running at: ${now.toLocaleString()}`);

//     // Update meetings: scheduled → active when start time reached
//     const meetingsToActivate = await Meeting.find({
//       status: 'scheduled',
//       startTime: { $lte: now }
//     }).populate('employee_id').populate('room_id');

//     for (const meeting of meetingsToActivate) {
//       await Meeting.findByIdAndUpdate(meeting._id, { 
//         status: 'active',
//         $unset: { extensionReason: "" }
//       });
      
//       // CREATE ACTIVE NOTIFICATION
//       await updateMeetingNotification(meeting, 'active');
//     }

//     if (meetingsToActivate.length > 0) {
//       console.log(`✅ Auto-activated ${meetingsToActivate.length} meetings`);
//     }

//     // Update meetings: active → completed when end time passed
//     const meetingsToComplete = await Meeting.find({
//       status: 'active',
//       endTime: { $lte: now }
//     }).populate('employee_id').populate('room_id');

//     for (const meeting of meetingsToComplete) {
//       await Meeting.findByIdAndUpdate(meeting._id, { status: 'completed' });
      
//       // CREATE COMPLETED NOTIFICATION
//       await updateMeetingNotification(meeting, 'completed');
//     }

//     if (meetingsToComplete.length > 0) {
//       console.log(`✅ Auto-completed ${meetingsToComplete.length} meetings`);
//     }

//     // Update room occupancy based on current active meetings
//     await updateRoomOccupancy();

//   } catch (error) {
//     console.error('❌ Cron job error:', error);
//   }
// });

// // Function to update room occupancy
// async function updateRoomOccupancy() {
//   try {
//     const now = new Date();
    
//     // Get all active meetings
//     const activeMeetings = await Meeting.find({
//       status: 'active'
//     }).populate('room_id').populate('employee_id');

//     // Reset all room status to inactive first
//     await MeetingRoom.updateMany({}, { 
//       status: 'inactive',
//       $unset: { occupancy: "" } // Remove occupancy field when inactive
//     });

//     // Update occupancy for rooms with active meetings
//     for (const meeting of activeMeetings) {
//       await MeetingRoom.findByIdAndUpdate(
//         meeting.room_id._id,
//         {
//           status: 'active',
//           occupancy: [{
//             employee_id: meeting.employee_id._id,
//             startTime: meeting.startTime,
//             endTime: meeting.endTime
//           }]
//         }
//       );
//     }

//     console.log(`🏢 Updated room occupancy for ${activeMeetings.length} active meetings`);
//   } catch (error) {
//     console.error('Error updating room occupancy:', error);
//   }
// }

// // ========== EXISTING ROUTES WITH UPDATES ==========

// // GET all meetings for controller with filtering, sorting, and pagination
// router.get('/', async (req, res) => {
//   try {
//     const { filter, sort = 'startTime', order = 'desc', page = 1, limit = 10, sortBy, sortOrder } = req.query;
//     const pageNum = parseInt(page);
//     const limitNum = parseInt(limit);
//     const skip = (pageNum - 1) * limitNum;
    
//     console.log('🔍 Backend: Fetching meetings with filters:', { 
//       filter, sort, order, page: pageNum, limit: limitNum, sortBy, sortOrder 
//     });

//     // Build query object
//     const query = {};
//     if (filter && filter !== 'all') {
//       query.status = filter;
//     }

//     let meetings;
//     let total;

//     // Check if custom sorting is requested
//     if (sortBy === 'status_priority' && sortOrder === 'custom') {
//       console.log('🔄 Applying custom meeting sorting logic');
      
//       // Get total count for pagination info
//       total = await Meeting.countDocuments(query);
      
//       // Custom sorting logic using aggregation pipeline
//       meetings = await Meeting.aggregate([
//         { $match: query },
//         {
//           $addFields: {
//             statusPriority: {
//               $switch: {
//                 branches: [
//                   { case: { $eq: ["$status", "active"] }, then: 1 },
//                   { case: { $eq: ["$status", "scheduled"] }, then: 2 },
//                   { case: { $eq: ["$status", "completed"] }, then: 3 },
//                   { case: { $eq: ["$status", "cancelled"] }, then: 3 }
//                 ],
//                 default: 4
//               }
//             },
//             // For active meetings: most recent start time first (descending)
//             activeSort: {
//               $cond: {
//                 if: { $eq: ["$status", "active"] },
//                 then: { $multiply: [-1, { $toLong: "$startTime" }] }, // Negative for descending
//                 else: 0
//               }
//             },
//             // For scheduled meetings: closest upcoming first (ascending)
//             scheduledSort: {
//               $cond: {
//                 if: { $eq: ["$status", "scheduled"] },
//                 then: { $toLong: "$startTime" }, // Positive for ascending
//                 else: 0
//               }
//             },
//             // For completed/cancelled: most recent end time first (descending)
//             completedSort: {
//               $cond: {
//                 if: { $in: ["$status", ["completed", "cancelled"]] },
//                 then: { $multiply: [-1, { $toLong: "$endTime" }] }, // Negative for descending
//                 else: 0
//               }
//             }
//           }
//         },
//         {
//           $sort: {
//             statusPriority: 1,        // Priority 1: Status order
//             activeSort: 1,            // Priority 2: Active meetings sorting
//             scheduledSort: 1,         // Priority 3: Scheduled meetings sorting  
//             completedSort: 1,         // Priority 4: Completed/Cancelled sorting
//             startTime: -1             // Fallback: Most recent first
//           }
//         },
//         { $skip: skip },
//         { $limit: limitNum }
//       ]);

//       // Populate the aggregated results
//       meetings = await Meeting.populate(meetings, [
//         { path: 'employee_id', select: 'name email department' },
//         { path: 'room_id', select: 'roomName maxCapacity amenities status occupancy' }
//       ]);

//       console.log(`📅 Custom sorted ${meetings.length} meetings`);

//     } else {
//       // Default sorting (existing logic)
//       const sortOptions = {};
//       const sortField = sort === 'title' ? 'title' : 'startTime';
//       sortOptions[sortField] = order === 'asc' ? 1 : -1;

//       // Get total count for pagination info
//       total = await Meeting.countDocuments(query);

//       meetings = await Meeting.find(query)
//         .populate('employee_id', 'name email department')
//         .populate('room_id', 'roomName maxCapacity amenities status occupancy')
//         .sort(sortOptions)
//         .skip(skip)
//         .limit(limitNum);

//       console.log(`📅 Default sorted ${meetings.length} meetings`);
//     }

//     // Calculate pagination info
//     const totalPages = Math.ceil(total / limitNum);
//     const hasMore = pageNum < totalPages;

//     // Send single response
//     res.json({
//       data: meetings,
//       total,
//       page: pageNum,
//       limit: limitNum,
//       totalPages,
//       hasMore
//     });

//   } catch (error) {
//     console.error('Error fetching meetings for controller:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // GET all meeting rooms
// router.get('/meeting-rooms', async (req, res) => {
//   try {
//     // Show ALL rooms for booking (inactive = available, active = occupied)
//     const rooms = await MeetingRoom.find({}); // Remove status filter
//     console.log(`🏢 Found ${rooms.length} meeting rooms (all statuses)`);
//     res.json(rooms);
//   } catch (error) {
//     console.error('Error fetching meeting rooms:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // ✅ NEW ENDPOINT: Create meeting room (for testing/seeding)
// router.post('/meeting-rooms', async (req, res) => {
//   try {
//     const { roomName, maxCapacity, amenities, status } = req.body;

//     // Validate required fields
//     if (!roomName || !maxCapacity) {
//       return res.status(400).json({ error: 'Room name and capacity are required' });
//     }

//     // Check if room already exists
//     const existingRoom = await MeetingRoom.findOne({ roomName });
//     if (existingRoom) {
//       return res.status(400).json({ error: 'Room name already exists' });
//     }

//     const room = new MeetingRoom({
//       roomName,
//       maxCapacity,
//       amenities: amenities || [],
//       status: status || 'active'
//     });

//     await room.save();

//     console.log(`✅ Meeting room created: ${room.roomName}`);
//     res.status(201).json({
//       success: true,
//       message: 'Meeting room created successfully',
//       room
//     });
//   } catch (error) {
//     console.error('Error creating meeting room:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // ✅ NEW ENDPOINT: Seed demo meeting rooms
// router.post('/seed-rooms', async (req, res) => {
//   try {
//     const demoRooms = [
//       {
//         roomName: "Conference Room A",
//         maxCapacity: 10,
//         amenities: ["Projector", "Whiteboard", "Video Conferencing", "WiFi"],
//         status: "active"
//       },
//       {
//         roomName: "Executive Boardroom",
//         maxCapacity: 15,
//         amenities: ["Smart TV", "Conference Phone", "Catering Service", "WiFi", "Air Conditioning"],
//         status: "active"
//       },
//       {
//         roomName: "Creative Studio",
//         maxCapacity: 8,
//         amenities: ["Whiteboard Wall", "Brainstorming Tools", "Comfortable Seating", "WiFi"],
//         status: "active"
//       },
//       {
//         roomName: "Focus Room 1",
//         maxCapacity: 4,
//         amenities: ["Monitor", "Phone Charger", "WiFi"],
//         status: "active"
//       },
//       {
//         roomName: "Focus Room 2", 
//         maxCapacity: 4,
//         amenities: ["Monitor", "Phone Charger", "WiFi"],
//         status: "active"
//       },
//       {
//         roomName: "Training Room",
//         maxCapacity: 20,
//         amenities: ["Projector", "Sound System", "Multiple Whiteboards", "WiFi", "Catering Service"],
//         status: "inactive"
//       },
//       {
//         roomName: "Client Meeting Room",
//         maxCapacity: 6,
//         amenities: ["Smart Display", "Video Conferencing", "Refreshments", "WiFi"],
//         status: "active"
//       }
//     ];

//     // Clear existing rooms and insert demo data
//     await MeetingRoom.deleteMany({});
//     const createdRooms = await MeetingRoom.insertMany(demoRooms);

//     console.log(`✅ Seeded ${createdRooms.length} meeting rooms`);
//     res.json({
//       success: true,
//       message: `Successfully seeded ${createdRooms.length} meeting rooms`,
//       rooms: createdRooms
//     });
//   } catch (error) {
//     console.error('Error seeding meeting rooms:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // GET available time slots for a room on specific date range - FIXED VERSION
// router.get('/availability/:roomId/:date', async (req, res) => {
//   try {
//     const { roomId, date } = req.params;
//     const { currentTime, endDate } = req.query;
    
//     console.log('🔍 Backend: Checking availability for:', { roomId, date, currentTime, endDate });
    
//     // Determine time range based on extended mode
//     const selectedDate = new Date(date);
//     let startOfRange, endOfRange;

//     if (endDate) {
//       // EXTENDED MODE: 9:00 AM Today - 8:30 AM Next Day
//       startOfRange = new Date(selectedDate);
//       startOfRange.setHours(9, 0, 0, 0); // 9:00 AM today
      
//       endOfRange = new Date(endDate);
//       endOfRange.setHours(8, 30, 0, 0); // 8:30 AM next day
//     } else {
//       // STANDARD MODE: 9:00 AM - 6:00 PM (Same Day)
//       startOfRange = new Date(selectedDate);
//       startOfRange.setHours(9, 0, 0, 0); // 9:00 AM
      
//       endOfRange = new Date(selectedDate);
//       endOfRange.setHours(18, 0, 0, 0); // 6:00 PM
//     }

//     // Check if selected date is today
//     const today = new Date();
//     const isToday = selectedDate.toDateString() === today.toDateString();
    
//     console.log(`📅 Checking range: ${startOfRange.toLocaleString()} to ${endOfRange.toLocaleString()}`);
    
//     // FIXED: Find ALL existing bookings for this room that overlap with the range
//     const existingMeetings = await Meeting.find({
//       room_id: roomId,
//       $and: [
//         { startTime: { $lt: endOfRange } },  // Meeting starts before range ends
//         { endTime: { $gt: startOfRange } }   // Meeting ends after range starts
//       ],
//       status: { $in: ['scheduled', 'active'] }
//     }).sort({ startTime: 1 });

//     console.log(`📅 Found ${existingMeetings.length} existing meetings for room ${roomId}`);
    
//     // Log all existing meetings for debugging
//     existingMeetings.forEach(meeting => {
//       console.log(`   - Meeting: ${meeting.title} | ${new Date(meeting.startTime).toLocaleString()} - ${new Date(meeting.endTime).toLocaleString()}`);
//     });

//     // Generate available time slots (30-minute intervals)
//     const availableSlots = [];
//     const currentTimeObj = new Date(startOfRange);
    
//     while (currentTimeObj < endOfRange) {
//       const slotEnd = new Date(currentTimeObj.getTime() + 30 * 60000); // 30 minutes
      
//       // Check if this slot conflicts with any existing meeting
//       const isOccupied = existingMeetings.some(meeting => {
//         const meetingStart = new Date(meeting.startTime);
//         const meetingEnd = new Date(meeting.endTime);
        
//         // Check for overlap: current slot overlaps with meeting
//         const overlap = (currentTimeObj < meetingEnd && slotEnd > meetingStart);
        
//         if (overlap) {
//           console.log(`   ⚠️ Slot ${currentTimeObj.toLocaleTimeString()} conflicts with: ${meeting.title}`);
//         }
        
//         return overlap;
//       });

//       // Check if slot is in the past (for today only)
//       let isPast = false;
//       if (isToday && currentTime) {
//         const [currentHours, currentMinutes] = currentTime.split(':').map(Number);
//         const slotHours = currentTimeObj.getHours();
//         const slotMinutes = currentTimeObj.getMinutes();
        
//         const currentTotalMinutes = currentHours * 60 + currentMinutes;
//         const slotTotalMinutes = slotHours * 60 + slotMinutes;
        
//         isPast = slotTotalMinutes < currentTotalMinutes;
//       }

//       if (!isOccupied && !isPast) {
//         availableSlots.push({
//           startTime: new Date(currentTimeObj),
//           endTime: new Date(slotEnd),
//           isPast: isPast
//         });
//       } else {
//         console.log(`   ❌ Slot ${currentTimeObj.toLocaleTimeString()} - ${slotEnd.toLocaleTimeString()} not available (occupied: ${isOccupied}, past: ${isPast})`);
//       }
      
//       currentTimeObj.setTime(currentTimeObj.getTime() + 30 * 60000); // Move to next slot
//     }

//     console.log(`⏰ Generated ${availableSlots.length} available slots`);
//     console.log(`   - Range: ${startOfRange.toLocaleString()} - ${endOfRange.toLocaleString()}`);
    
//     // Debug: Check if overnight slots are included
//     const overnightSlots = availableSlots.filter(slot => {
//       const slotTime = new Date(slot.startTime);
//       return slotTime.getHours() < 9 || slotTime.getDate() !== selectedDate.getDate();
//     });
    
//     console.log(`   - Overnight slots (12AM-8:30AM): ${overnightSlots.length}`);
    
//     if (overnightSlots.length > 0) {
//       console.log(`   - First overnight: ${overnightSlots[0]?.startTime.toLocaleString()}`);
//       console.log(`   - Last overnight: ${overnightSlots[overnightSlots.length-1]?.startTime.toLocaleString()}`);
//     }

//     res.json({
//       date: selectedDate.toISOString().split('T')[0],
//       range: {
//         start: startOfRange.toISOString(),
//         end: endOfRange.toISOString()
//       },
//       availableSlots,
//       existingMeetings: existingMeetings.map(m => ({
//         startTime: m.startTime,
//         endTime: m.endTime,
//         title: m.title
//       })),
//       isToday: isToday
//     });
//   } catch (error) {
//     console.error('Error checking availability:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // POST create new meeting with smart suggestions (PURPOSE FIELD REMOVED)
// router.post('/', async (req, res) => {
//   try {
//     const { employee_id, room_id, title, startTime, duration, attendeeCount } = req.body;

//     console.log('📥 Received meeting booking request:', req.body);

//     // Validate required fields (purpose removed)
//     if (!employee_id || !room_id || !title || !startTime || !duration || !attendeeCount) {
//       console.log('❌ Missing required fields');
//       return res.status(400).json({ error: 'All fields are required' });
//     }

//     // Validate minimum duration
//     if (duration < 30) {
//       return res.status(400).json({ error: 'Minimum meeting duration is 30 minutes' });
//     }

//     // Validate minimum attendees
//     if (attendeeCount < 3) {
//       return res.status(400).json({ error: 'Minimum 3 attendees required' });
//     }

//     const startTimeDate = new Date(startTime);
//     const endTimeDate = new Date(startTimeDate.getTime() + duration * 60000);

//     // Check if this is an extended hours meeting
//     const isExtendedHours = startTimeDate.getHours() >= 18 || endTimeDate.getHours() < 9 || 
//                            (startTimeDate.getDate() !== endTimeDate.getDate());

//     if (isExtendedHours) {
//       // EXTENDED HOURS: Allow overnight meetings (6 PM Today - 8:30 AM Next Day)
//       const extendedStart = new Date(startTimeDate);
//       extendedStart.setHours(18, 0, 0, 0); // 6:00 PM today
      
//       const extendedEnd = new Date(startTimeDate);
//       extendedEnd.setDate(extendedEnd.getDate() + 1);
//       extendedEnd.setHours(8, 30, 0, 0); // 8:30 AM next day

//       // Check if meeting falls within extended hours range
//       if (startTimeDate < extendedStart || endTimeDate > extendedEnd) {
//         return res.status(400).json({ 
//           error: 'Extended hours meetings can only be scheduled between 6 PM today and 8:30 AM next day' 
//         });
//       }
//     } else {
//       // STANDARD HOURS: 9:00 AM - 6:00 PM (Same Day)
//       const startHour = startTimeDate.getHours();
//       const startMinute = startTimeDate.getMinutes();
//       const endHour = endTimeDate.getHours();
//       const endMinute = endTimeDate.getMinutes();

//       // Convert to total minutes for easier comparison
//       const startTotalMinutes = startHour * 60 + startMinute;
//       const endTotalMinutes = endHour * 60 + endMinute;

//       // Business hours: 9:00 AM (9*60=540) to 6:00 PM (18*60=1080)
//       const businessStart = 9 * 60;  // 9:00 AM
//       const businessEnd = 18 * 60;   // 6:00 PM

//       if (startTotalMinutes < businessStart || endTotalMinutes > businessEnd) {
//         return res.status(400).json({ 
//           error: 'Standard hours meetings can only be scheduled between 9 AM and 6 PM' 
//         });
//       }
//     }

//     // Get selected room details
//     const selectedRoom = await MeetingRoom.findById(room_id);
//     if (!selectedRoom) {
//       return res.status(404).json({ error: 'Meeting room not found' });
//     }

//     // Check capacity
//     if (attendeeCount > selectedRoom.maxCapacity) {
//       // Find alternative rooms with sufficient capacity
//       const alternativeRooms = await MeetingRoom.find({
//         maxCapacity: { $gte: attendeeCount },
//         status: 'active',
//         _id: { $ne: room_id }
//       });

//       console.log(`📊 Capacity exceeded. Found ${alternativeRooms.length} alternative rooms`);

//       return res.status(400).json({
//         error: `Room capacity exceeded. Maximum capacity: ${selectedRoom.maxCapacity}`,
//         suggestions: {
//           type: 'capacity',
//           alternativeRooms: alternativeRooms.map(room => ({
//             room_id: room._id,
//             roomName: room.roomName,
//             maxCapacity: room.maxCapacity
//           }))
//         }
//       });
//     }

//     // Check availability
//     const conflictingMeeting = await Meeting.findOne({
//       room_id,
//       startTime: { $lt: endTimeDate },
//       endTime: { $gt: startTimeDate },
//       status: { $in: ['scheduled', 'active'] }
//     });

//     if (conflictingMeeting) {
//       // Find available rooms in the same time slot
//       const availableRooms = await MeetingRoom.aggregate([
//         {
//           $match: {
//             status: 'active',
//             maxCapacity: { $gte: attendeeCount },
//             _id: { $ne: room_id }
//           }
//         },
//         {
//           $lookup: {
//             from: 'meetings',
//             let: { roomId: '$_id' },
//             pipeline: [
//               {
//                 $match: {
//                   $expr: { $eq: ['$room_id', '$$roomId'] },
//                   startTime: { $lt: endTimeDate },
//                   endTime: { $gt: startTimeDate },
//                   status: { $in: ['scheduled', 'active'] }
//                 }
//               }
//             ],
//             as: 'conflicts'
//           }
//         },
//         {
//           $match: {
//             'conflicts': { $size: 0 }
//           }
//         }
//       ]);

//       console.log(`📊 Room unavailable. Found ${availableRooms.length} available alternative rooms`);

//       return res.status(400).json({
//         error: 'Room is already booked for the selected time slot',
//         suggestions: {
//           type: 'availability',
//           alternativeRooms: availableRooms.map(room => ({
//             room_id: room._id,
//             roomName: room.roomName,
//             maxCapacity: room.maxCapacity
//           }))
//         }
//       });
//     }

//     // Create the meeting (PURPOSE FIELD REMOVED)
//     const meeting = new Meeting({
//       employee_id,
//       room_id,
//       title,
//       startTime: startTimeDate,
//       endTime: endTimeDate,
//       duration,
//       attendeeCount,
//       status: 'scheduled'
//     });

//     await meeting.save();

//     // Populate the meeting for notification
//     const populatedMeeting = await Meeting.findById(meeting._id)
//       .populate('employee_id', 'name email department')
//       .populate('room_id', 'roomName maxCapacity amenities');

//     // CREATE SCHEDULED NOTIFICATION
//     console.log('🔄 Creating meeting notification...');
//     console.log('📊 Meeting data:', {
//       id: populatedMeeting._id,
//       title: populatedMeeting.title,
//       room: populatedMeeting.room_id?.roomName,
//       employee: populatedMeeting.employee_id?.name
//     });

//     try {
//       await updateMeetingNotification(populatedMeeting, 'scheduled');
//       console.log('✅ Meeting notification process completed');
//     } catch (error) {
//       console.error('❌ Meeting notification failed:', error);
//     }

//     console.log(`✅ Meeting created: ${meeting._id} - ${meeting.title}`);
//     res.status(201).json({
//       success: true,
//       message: 'Meeting scheduled successfully',
//       meeting: populatedMeeting
//     });

//   } catch (error) {
//     console.error('Error creating meeting:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // PUT update meeting status with enhanced logic - FIXED EXTENSION ISSUE
// router.put('/:id/status', async (req, res) => {
//   try {
//     const { status, extensionReason } = req.body;
//     const meetingId = req.params.id;

//     console.log(`🔄 Updating meeting ${meetingId} status to: ${status}`);

//     // Get the meeting first to validate
//     const meeting = await Meeting.findById(meetingId)
//       .populate('employee_id', 'name email department')
//       .populate('room_id', 'roomName maxCapacity amenities');
      
//     if (!meeting) {
//       return res.status(404).json({ error: 'Meeting not found' });
//     }

//     // Validate status transition
//     const now = new Date();
    
//     // Cannot cancel meetings that have already started
//     if (status === 'cancelled' && meeting.startTime <= now) {
//       return res.status(400).json({ 
//         error: 'Cannot cancel meeting after its scheduled start time' 
//       });
//     }

//     // Manual completion - can only complete active meetings
//     if (status === 'completed' && meeting.status !== 'active') {
//       return res.status(400).json({ 
//         error: 'Can only complete active meetings' 
//       });
//     }

//     const updateData = { status };

//     // Handle extension - FIXED: Allow extension for any active meeting (not just today)
//     if (status === 'active' && extensionReason) {
//       // Check if room is available for extension
//       const extendedEndTime = new Date(meeting.endTime.getTime() + 30 * 60000); // 30 min extension
      
//       const conflictingMeeting = await Meeting.findOne({
//         room_id: meeting.room_id,
//         _id: { $ne: meetingId },
//         startTime: { $lt: extendedEndTime },
//         endTime: { $gt: meeting.endTime },
//         status: { $in: ['scheduled', 'active'] }
//       });

//       if (conflictingMeeting) {
//         return res.status(400).json({ 
//           error: 'Room not available for extension. Another meeting is scheduled.' 
//         });
//       }

//       updateData.extended = true;
//       updateData.extensionReason = extensionReason;
//       updateData.endTime = extendedEndTime;
//       updateData.duration = meeting.duration + 30;
      
//       console.log(`📝 Meeting extended by 30 minutes: ${extensionReason}`);
//       console.log(`   - Original end: ${meeting.endTime.toLocaleString()}`);
//       console.log(`   - Extended end: ${extendedEndTime.toLocaleString()}`);
//     }

//     const updatedMeeting = await Meeting.findByIdAndUpdate(
//       meetingId,
//       updateData,
//       { new: true }
//     ).populate('employee_id', 'name email department')
//      .populate('room_id', 'roomName maxCapacity amenities');

//     // UPDATE NOTIFICATION BASED ON NEW STATUS
//     if (['active', 'completed', 'cancelled'].includes(status)) {
//       console.log(`🔄 Updating meeting notification to: ${status}`);
//       await updateMeetingNotification(updatedMeeting, status);
//     }

//     // Update room occupancy if status changed to active or completed
//     if (status === 'active' || status === 'completed') {
//       await updateRoomOccupancy();
//     }

//     console.log(`✅ Meeting ${updatedMeeting._id} status updated to: ${status}`);
//     res.json({
//       success: true,
//       message: `Meeting ${status} successfully`,
//       meeting: updatedMeeting
//     });
//   } catch (error) {
//     console.error('Error updating meeting status:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // GET meeting details for detailed view
// router.get('/:id', async (req, res) => {
//   try {
//     const meeting = await Meeting.findById(req.params.id)
//       .populate('employee_id', 'name email department')
//       .populate('room_id', 'roomName maxCapacity amenities status occupancy');

//     if (!meeting) {
//       return res.status(404).json({ error: 'Meeting not found' });
//     }

//     res.json(meeting);
//   } catch (error) {
//     console.error('Error fetching meeting details:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // POST extend meeting duration - FIXED EXTENSION ISSUE
// router.post('/:id/extend', async (req, res) => {
//   try {
//     const { extensionReason } = req.body;
//     const meetingId = req.params.id;

//     console.log(`🔄 Extending meeting ${meetingId}`);

//     const meeting = await Meeting.findById(meetingId)
//       .populate('employee_id', 'name email department')
//       .populate('room_id', 'roomName maxCapacity amenities');
      
//     if (!meeting) {
//       return res.status(404).json({ error: 'Meeting not found' });
//     }

//     if (meeting.status !== 'active') {
//       return res.status(400).json({ 
//         error: 'Can only extend active meetings' 
//       });
//     }

//     // FIXED: Remove any date restrictions - allow extension for any active meeting
//     // Check if room is available for extension
//     const extendedEndTime = new Date(meeting.endTime.getTime() + 30 * 60000);
    
//     const conflictingMeeting = await Meeting.findOne({
//       room_id: meeting.room_id,
//       _id: { $ne: meetingId },
//       startTime: { $lt: extendedEndTime },
//       endTime: { $gt: meeting.endTime },
//       status: { $in: ['scheduled', 'active'] }
//     });

//     if (conflictingMeeting) {
//       return res.status(400).json({ 
//         error: 'Room not available for extension. Another meeting is scheduled.' 
//         });
//     }

//     // Update meeting with extension
//     const updatedMeeting = await Meeting.findByIdAndUpdate(
//       meetingId,
//       {
//         extended: true,
//         extensionReason,
//         endTime: extendedEndTime,
//         duration: meeting.duration + 30
//       },
//       { new: true }
//     ).populate('employee_id', 'name email department')
//      .populate('room_id', 'roomName maxCapacity amenities');

//     // Update room occupancy
//     await updateRoomOccupancy();

//     console.log(`✅ Meeting ${meetingId} extended by 30 minutes`);
//     console.log(`   - Original end: ${meeting.endTime.toLocaleString()}`);
//     console.log(`   - Extended end: ${extendedEndTime.toLocaleString()}`);
    
//     res.json({
//       success: true,
//       message: 'Meeting extended successfully',
//       meeting: updatedMeeting
//     });
//   } catch (error) {
//     console.error('Error extending meeting:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // PUT manual completion of meeting (for early endings)
// router.put('/:id/complete', async (req, res) => {
//   try {
//     const meetingId = req.params.id;

//     console.log(`🔄 Manually completing meeting ${meetingId}`);

//     const meeting = await Meeting.findById(meetingId)
//       .populate('employee_id', 'name email department')
//       .populate('room_id', 'roomName maxCapacity amenities');
      
//     if (!meeting) {
//       return res.status(404).json({ error: 'Meeting not found' });
//     }

//     if (meeting.status !== 'active') {
//       return res.status(400).json({ 
//         error: 'Can only complete active meetings' 
//       });
//     }

//     const updatedMeeting = await Meeting.findByIdAndUpdate(
//       meetingId,
//       { status: 'completed' },
//       { new: true }
//     ).populate('employee_id', 'name email department')
//      .populate('room_id', 'roomName maxCapacity amenities');

//     // UPDATE COMPLETED NOTIFICATION
//     console.log('🔄 Creating completed meeting notification...');
//     await updateMeetingNotification(updatedMeeting, 'completed');

//     // Update room occupancy
//     await updateRoomOccupancy();

//     console.log(`✅ Meeting ${meetingId} manually completed`);
//     res.json({
//       success: true,
//       message: 'Meeting completed successfully',
//       meeting: updatedMeeting
//     });
//   } catch (error) {
//     console.error('Error manually completing meeting:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// module.exports = router;




















// // backend/routes/meetings.js - COMPLETE UPDATED VERSION WITH CUSTOM SORTING
// const express = require('express');
// const Meeting = require('../models/Meeting');
// const MeetingRoom = require('../models/MeetingRoom');
// const Person = require('../models/Person');
// const cron = require('node-cron');
// const Notification = require('../models/Notification');
// const axios = require('axios');

// const router = express.Router();

// // ========== NEW NOTIFICATION HELPER FUNCTION ==========

// // Helper function to create/update meeting notifications
// async function updateMeetingNotification(meeting, status) {
//   try {
//     const controllerEmployeeId = meeting.employee_id;
    
//     const messageTemplates = {
//       scheduled: `Meeting "${meeting.title}" has been scheduled for ${new Date(meeting.startTime).toLocaleString()} in ${meeting.room_id.roomName}`,
//       active: `Meeting "${meeting.title}" is starting now in ${meeting.room_id.roomName}`,
//       completed: `Meeting "${meeting.title}" has been completed`,
//       cancelled: `Meeting "${meeting.title}" has been cancelled`
//     };

//     const titleTemplates = {
//       scheduled: 'Meeting Scheduled',
//       active: 'Meeting Started',
//       completed: 'Meeting Completed', 
//       cancelled: 'Meeting Cancelled'
//     };

//     console.log(`📢 Attempting to create meeting notification for: ${meeting._id}, status: ${status}`);
    
//     // Use axios instead of fetch
//     const response = await axios.post(`http://192.168.9.151:6000/api/notifications/meeting`, {
//       meeting_id: meeting._id,
//       employee_id: controllerEmployeeId,
//       meeting_status: status,
//       title: titleTemplates[status],
//       message: messageTemplates[status]
//     });

//     console.log(`📢 Notification API Response Status: ${response.status}`);
//     console.log(`✅ Meeting notification ${status} created:`, response.data.notification._id);
    
//   } catch (error) {
//     console.error('❌ Error creating meeting notification:', error.message);
//     if (error.response) {
//       console.error('❌ Response error:', error.response.status, error.response.data);
//     }
//     // Don't throw error - notification failure shouldn't break meeting operations
//   }
// }

// // ========== CRON JOB FOR AUTO-UPDATING MEETING STATUS & ROOM OCCUPANCY ==========

// // Run every minute to check meeting status and room occupancy
// cron.schedule('* * * * *', async () => {
//   try {
//     const now = new Date();
//     console.log(`🕒 Cron job running at: ${now.toLocaleString()}`);

//     // Update meetings: scheduled → active when start time reached
//     const meetingsToActivate = await Meeting.find({
//       status: 'scheduled',
//       startTime: { $lte: now }
//     }).populate('employee_id').populate('room_id');

//     for (const meeting of meetingsToActivate) {
//       await Meeting.findByIdAndUpdate(meeting._id, { 
//         status: 'active',
//         $unset: { extensionReason: "" }
//       });
      
//       // CREATE ACTIVE NOTIFICATION
//       await updateMeetingNotification(meeting, 'active');
//     }

//     if (meetingsToActivate.length > 0) {
//       console.log(`✅ Auto-activated ${meetingsToActivate.length} meetings`);
//     }

//     // Update meetings: active → completed when end time passed
//     const meetingsToComplete = await Meeting.find({
//       status: 'active',
//       endTime: { $lte: now }
//     }).populate('employee_id').populate('room_id');

//     for (const meeting of meetingsToComplete) {
//       await Meeting.findByIdAndUpdate(meeting._id, { status: 'completed' });
      
//       // CREATE COMPLETED NOTIFICATION
//       await updateMeetingNotification(meeting, 'completed');
//     }

//     if (meetingsToComplete.length > 0) {
//       console.log(`✅ Auto-completed ${meetingsToComplete.length} meetings`);
//     }

//     // Update room occupancy based on current active meetings
//     await updateRoomOccupancy();

//   } catch (error) {
//     console.error('❌ Cron job error:', error);
//   }
// });

// // Function to update room occupancy
// async function updateRoomOccupancy() {
//   try {
//     const now = new Date();
    
//     // Get all active meetings
//     const activeMeetings = await Meeting.find({
//       status: 'active'
//     }).populate('room_id').populate('employee_id');

//     // Reset all room status to inactive first
//     await MeetingRoom.updateMany({}, { 
//       status: 'inactive',
//       $unset: { occupancy: "" } // Remove occupancy field when inactive
//     });

//     // Update occupancy for rooms with active meetings
//     for (const meeting of activeMeetings) {
//       await MeetingRoom.findByIdAndUpdate(
//         meeting.room_id._id,
//         {
//           status: 'active',
//           occupancy: [{
//             employee_id: meeting.employee_id._id,
//             startTime: meeting.startTime,
//             endTime: meeting.endTime
//           }]
//         }
//       );
//     }

//     console.log(`🏢 Updated room occupancy for ${activeMeetings.length} active meetings`);
//   } catch (error) {
//     console.error('Error updating room occupancy:', error);
//   }
// }

// // ========== EXISTING ROUTES WITH UPDATES ==========

// // GET all meetings for controller with filtering, sorting, and pagination
// router.get('/', async (req, res) => {
//   try {
//     const { filter, sort = 'startTime', order = 'desc', page = 1, limit = 10, sortBy, sortOrder } = req.query;
//     const pageNum = parseInt(page);
//     const limitNum = parseInt(limit);
//     const skip = (pageNum - 1) * limitNum;
    
//     console.log('🔍 Backend: Fetching meetings with filters:', { 
//       filter, sort, order, page: pageNum, limit: limitNum, sortBy, sortOrder 
//     });

//     // Build query object
//     const query = {};
//     if (filter && filter !== 'all') {
//       query.status = filter;
//     }

//     let meetings;
//     let total;

//     // Check if custom sorting is requested
//     if (sortBy === 'status_priority' && sortOrder === 'custom') {
//       console.log('🔄 Applying custom meeting sorting logic');
      
//       // Get total count for pagination info
//       total = await Meeting.countDocuments(query);
      
//       // Custom sorting logic using aggregation pipeline
//       meetings = await Meeting.aggregate([
//         { $match: query },
//         {
//           $addFields: {
//             statusPriority: {
//               $switch: {
//                 branches: [
//                   { case: { $eq: ["$status", "active"] }, then: 1 },
//                   { case: { $eq: ["$status", "scheduled"] }, then: 2 },
//                   { case: { $eq: ["$status", "completed"] }, then: 3 },
//                   { case: { $eq: ["$status", "cancelled"] }, then: 3 }
//                 ],
//                 default: 4
//               }
//             },
//             // For active meetings: most recent start time first (descending)
//             activeSort: {
//               $cond: {
//                 if: { $eq: ["$status", "active"] },
//                 then: { $multiply: [-1, { $toLong: "$startTime" }] }, // Negative for descending
//                 else: 0
//               }
//             },
//             // For scheduled meetings: closest upcoming first (ascending)
//             scheduledSort: {
//               $cond: {
//                 if: { $eq: ["$status", "scheduled"] },
//                 then: { $toLong: "$startTime" }, // Positive for ascending
//                 else: 0
//               }
//             },
//             // For completed/cancelled: most recent end time first (descending)
//             completedSort: {
//               $cond: {
//                 if: { $in: ["$status", ["completed", "cancelled"]] },
//                 then: { $multiply: [-1, { $toLong: "$endTime" }] }, // Negative for descending
//                 else: 0
//               }
//             }
//           }
//         },
//         {
//           $sort: {
//             statusPriority: 1,        // Priority 1: Status order
//             activeSort: 1,            // Priority 2: Active meetings sorting
//             scheduledSort: 1,         // Priority 3: Scheduled meetings sorting  
//             completedSort: 1,         // Priority 4: Completed/Cancelled sorting
//             startTime: -1             // Fallback: Most recent first
//           }
//         },
//         { $skip: skip },
//         { $limit: limitNum }
//       ]);

//       // Populate the aggregated results
//       meetings = await Meeting.populate(meetings, [
//         { path: 'employee_id', select: 'name email department' },
//         { path: 'room_id', select: 'roomName maxCapacity amenities status occupancy' }
//       ]);

//       console.log(`📅 Custom sorted ${meetings.length} meetings`);

//     } else {
//       // Default sorting (existing logic)
//       const sortOptions = {};
//       const sortField = sort === 'title' ? 'title' : 'startTime';
//       sortOptions[sortField] = order === 'asc' ? 1 : -1;

//       // Get total count for pagination info
//       total = await Meeting.countDocuments(query);

//       meetings = await Meeting.find(query)
//         .populate('employee_id', 'name email department')
//         .populate('room_id', 'roomName maxCapacity amenities status occupancy')
//         .sort(sortOptions)
//         .skip(skip)
//         .limit(limitNum);

//       console.log(`📅 Default sorted ${meetings.length} meetings`);
//     }

//     // Calculate pagination info
//     const totalPages = Math.ceil(total / limitNum);
//     const hasMore = pageNum < totalPages;

//     // Send single response
//     res.json({
//       data: meetings,
//       total,
//       page: pageNum,
//       limit: limitNum,
//       totalPages,
//       hasMore
//     });

//   } catch (error) {
//     console.error('Error fetching meetings for controller:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // GET all meeting rooms
// router.get('/meeting-rooms', async (req, res) => {
//   try {
//     // Show ALL rooms for booking (inactive = available, active = occupied)
//     const rooms = await MeetingRoom.find({}); // Remove status filter
//     console.log(`🏢 Found ${rooms.length} meeting rooms (all statuses)`);
//     res.json(rooms);
//   } catch (error) {
//     console.error('Error fetching meeting rooms:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // ✅ NEW ENDPOINT: Create meeting room (for testing/seeding)
// router.post('/meeting-rooms', async (req, res) => {
//   try {
//     const { roomName, maxCapacity, amenities, status } = req.body;

//     // Validate required fields
//     if (!roomName || !maxCapacity) {
//       return res.status(400).json({ error: 'Room name and capacity are required' });
//     }

//     // Check if room already exists
//     const existingRoom = await MeetingRoom.findOne({ roomName });
//     if (existingRoom) {
//       return res.status(400).json({ error: 'Room name already exists' });
//     }

//     const room = new MeetingRoom({
//       roomName,
//       maxCapacity,
//       amenities: amenities || [],
//       status: status || 'active'
//     });

//     await room.save();

//     console.log(`✅ Meeting room created: ${room.roomName}`);
//     res.status(201).json({
//       success: true,
//       message: 'Meeting room created successfully',
//       room
//     });
//   } catch (error) {
//     console.error('Error creating meeting room:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // ✅ NEW ENDPOINT: Seed demo meeting rooms
// router.post('/seed-rooms', async (req, res) => {
//   try {
//     const demoRooms = [
//       {
//         roomName: "Conference Room A",
//         maxCapacity: 10,
//         amenities: ["Projector", "Whiteboard", "Video Conferencing", "WiFi"],
//         status: "active"
//       },
//       {
//         roomName: "Executive Boardroom",
//         maxCapacity: 15,
//         amenities: ["Smart TV", "Conference Phone", "Catering Service", "WiFi", "Air Conditioning"],
//         status: "active"
//       },
//       {
//         roomName: "Creative Studio",
//         maxCapacity: 8,
//         amenities: ["Whiteboard Wall", "Brainstorming Tools", "Comfortable Seating", "WiFi"],
//         status: "active"
//       },
//       {
//         roomName: "Focus Room 1",
//         maxCapacity: 4,
//         amenities: ["Monitor", "Phone Charger", "WiFi"],
//         status: "active"
//       },
//       {
//         roomName: "Focus Room 2", 
//         maxCapacity: 4,
//         amenities: ["Monitor", "Phone Charger", "WiFi"],
//         status: "active"
//       },
//       {
//         roomName: "Training Room",
//         maxCapacity: 20,
//         amenities: ["Projector", "Sound System", "Multiple Whiteboards", "WiFi", "Catering Service"],
//         status: "inactive"
//       },
//       {
//         roomName: "Client Meeting Room",
//         maxCapacity: 6,
//         amenities: ["Smart Display", "Video Conferencing", "Refreshments", "WiFi"],
//         status: "active"
//       }
//     ];

//     // Clear existing rooms and insert demo data
//     await MeetingRoom.deleteMany({});
//     const createdRooms = await MeetingRoom.insertMany(demoRooms);

//     console.log(`✅ Seeded ${createdRooms.length} meeting rooms`);
//     res.json({
//       success: true,
//       message: `Successfully seeded ${createdRooms.length} meeting rooms`,
//       rooms: createdRooms
//     });
//   } catch (error) {
//     console.error('Error seeding meeting rooms:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // GET available time slots for a room on specific date range
// router.get('/availability/:roomId/:date', async (req, res) => {
//   try {
//     const { roomId, date } = req.params;
//     const { currentTime, endDate } = req.query; // Add endDate for extended range
    
//     console.log('🔍 Backend: Checking availability for:', { roomId, date, currentTime, endDate });
    
//     // Determine time range based on extended mode
//     const selectedDate = new Date(date);
//     let startOfRange, endOfRange;

//     if (endDate) {
//       // EXTENDED MODE: 9:00 AM Today - 8:30 AM Next Day
//       startOfRange = new Date(selectedDate);
//       startOfRange.setHours(9, 0, 0, 0); // 9:00 AM today
      
//       endOfRange = new Date(endDate);
//       endOfRange.setHours(8, 30, 0, 0); // 8:30 AM next day
//     } else {
//       // STANDARD MODE: 9:00 AM - 6:00 PM (Same Day)
//       startOfRange = new Date(selectedDate);
//       startOfRange.setHours(9, 0, 0, 0); // 9:00 AM
      
//       endOfRange = new Date(selectedDate);
//       endOfRange.setHours(18, 0, 0, 0); // 6:00 PM
//     }

//     // Check if selected date is today
//     const today = new Date();
//     const isToday = selectedDate.toDateString() === today.toDateString();
    
//     // Find ALL existing bookings for this room (not just in range) to handle overnight meetings properly
//     const existingMeetings = await Meeting.find({
//       room_id: roomId,
//       $or: [
//         // Meetings that overlap with the range in any way
//         { 
//           $and: [
//             { startTime: { $lt: endOfRange } },
//             { endTime: { $gt: startOfRange } }
//           ]
//         }
//       ],
//       status: { $in: ['scheduled', 'active'] }
//     }).sort({ startTime: 1 });

//     console.log(`📅 Found ${existingMeetings.length} existing meetings for room ${roomId} between ${startOfRange.toLocaleString()} and ${endOfRange.toLocaleString()}`);

//     // Generate available time slots (30-minute intervals)
//     const availableSlots = [];
//     const currentTimeObj = new Date(startOfRange);
    
//     while (currentTimeObj < endOfRange) {
//       const slotEnd = new Date(currentTimeObj.getTime() + 30 * 60000); // 30 minutes
      
//       // Check if this slot is available
//       const isOccupied = existingMeetings.some(meeting => {
//         const meetingStart = new Date(meeting.startTime);
//         const meetingEnd = new Date(meeting.endTime);
        
//         // Check for overlap: current slot overlaps with meeting
//         return (currentTimeObj < meetingEnd && slotEnd > meetingStart);
//       });

//       // Check if slot is in the past (for today only)
//       let isPast = false;
//       if (isToday && currentTime) {
//         const [currentHours, currentMinutes] = currentTime.split(':').map(Number);
//         const slotHours = currentTimeObj.getHours();
//         const slotMinutes = currentTimeObj.getMinutes();
        
//         const currentTotalMinutes = currentHours * 60 + currentMinutes;
//         const slotTotalMinutes = slotHours * 60 + slotMinutes;
        
//         isPast = slotTotalMinutes < currentTotalMinutes;
//       }

//       if (!isOccupied && !isPast) {
//         availableSlots.push({
//           startTime: new Date(currentTimeObj),
//           endTime: new Date(slotEnd),
//           isPast: isPast
//         });
//       }
      
//       currentTimeObj.setTime(currentTimeObj.getTime() + 30 * 60000); // Move to next slot
//     }

//     console.log(`⏰ Generated ${availableSlots.length} available slots (range: ${startOfRange.toLocaleString()} - ${endOfRange.toLocaleString()})`);

//     res.json({
//       date: selectedDate.toISOString().split('T')[0],
//       range: {
//         start: startOfRange.toISOString(),
//         end: endOfRange.toISOString()
//       },
//       availableSlots,
//       existingMeetings: existingMeetings.map(m => ({
//         startTime: m.startTime,
//         endTime: m.endTime,
//         title: m.title
//       })),
//       isToday: isToday
//     });
//   } catch (error) {
//     console.error('Error checking availability:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // POST create new meeting with smart suggestions (PURPOSE FIELD REMOVED)
// router.post('/', async (req, res) => {
//   try {
//     const { employee_id, room_id, title, startTime, duration, attendeeCount } = req.body;

//     console.log('📥 Received meeting booking request:', req.body);

//     // Validate required fields (purpose removed)
//     if (!employee_id || !room_id || !title || !startTime || !duration || !attendeeCount) {
//       console.log('❌ Missing required fields');
//       return res.status(400).json({ error: 'All fields are required' });
//     }

//     // Validate minimum duration
//     if (duration < 30) {
//       return res.status(400).json({ error: 'Minimum meeting duration is 30 minutes' });
//     }

//     // Validate minimum attendees
//     if (attendeeCount < 3) {
//       return res.status(400).json({ error: 'Minimum 3 attendees required' });
//     }

//     const startTimeDate = new Date(startTime);
//     const endTimeDate = new Date(startTimeDate.getTime() + duration * 60000);

//     // Check if this is an extended hours meeting
//     const isExtendedHours = startTimeDate.getHours() >= 18 || endTimeDate.getHours() < 9 || 
//                            (startTimeDate.getDate() !== endTimeDate.getDate());

//     if (isExtendedHours) {
//       // EXTENDED HOURS: Allow overnight meetings (6 PM Today - 8:30 AM Next Day)
//       const extendedStart = new Date(startTimeDate);
//       extendedStart.setHours(18, 0, 0, 0); // 6:00 PM today
      
//       const extendedEnd = new Date(startTimeDate);
//       extendedEnd.setDate(extendedEnd.getDate() + 1);
//       extendedEnd.setHours(8, 30, 0, 0); // 8:30 AM next day

//       // Check if meeting falls within extended hours range
//       if (startTimeDate < extendedStart || endTimeDate > extendedEnd) {
//         return res.status(400).json({ 
//           error: 'Extended hours meetings can only be scheduled between 6 PM today and 8:30 AM next day' 
//         });
//       }
//     } else {
//       // STANDARD HOURS: 9:00 AM - 6:00 PM (Same Day)
//       const startHour = startTimeDate.getHours();
//       const startMinute = startTimeDate.getMinutes();
//       const endHour = endTimeDate.getHours();
//       const endMinute = endTimeDate.getMinutes();

//       // Convert to total minutes for easier comparison
//       const startTotalMinutes = startHour * 60 + startMinute;
//       const endTotalMinutes = endHour * 60 + endMinute;

//       // Business hours: 9:00 AM (9*60=540) to 6:00 PM (18*60=1080)
//       const businessStart = 9 * 60;  // 9:00 AM
//       const businessEnd = 18 * 60;   // 6:00 PM

//       if (startTotalMinutes < businessStart || endTotalMinutes > businessEnd) {
//         return res.status(400).json({ 
//           error: 'Standard hours meetings can only be scheduled between 9 AM and 6 PM' 
//         });
//       }
//     }

//     // Get selected room details
//     const selectedRoom = await MeetingRoom.findById(room_id);
//     if (!selectedRoom) {
//       return res.status(404).json({ error: 'Meeting room not found' });
//     }

//     // Check capacity
//     if (attendeeCount > selectedRoom.maxCapacity) {
//       // Find alternative rooms with sufficient capacity
//       const alternativeRooms = await MeetingRoom.find({
//         maxCapacity: { $gte: attendeeCount },
//         status: 'active',
//         _id: { $ne: room_id }
//       });

//       console.log(`📊 Capacity exceeded. Found ${alternativeRooms.length} alternative rooms`);

//       return res.status(400).json({
//         error: `Room capacity exceeded. Maximum capacity: ${selectedRoom.maxCapacity}`,
//         suggestions: {
//           type: 'capacity',
//           alternativeRooms: alternativeRooms.map(room => ({
//             room_id: room._id,
//             roomName: room.roomName,
//             maxCapacity: room.maxCapacity
//           }))
//         }
//       });
//     }

//     // Check availability
//     const conflictingMeeting = await Meeting.findOne({
//       room_id,
//       startTime: { $lt: endTimeDate },
//       endTime: { $gt: startTimeDate },
//       status: { $in: ['scheduled', 'active'] }
//     });

//     if (conflictingMeeting) {
//       // Find available rooms in the same time slot
//       const availableRooms = await MeetingRoom.aggregate([
//         {
//           $match: {
//             status: 'active',
//             maxCapacity: { $gte: attendeeCount },
//             _id: { $ne: room_id }
//           }
//         },
//         {
//           $lookup: {
//             from: 'meetings',
//             let: { roomId: '$_id' },
//             pipeline: [
//               {
//                 $match: {
//                   $expr: { $eq: ['$room_id', '$$roomId'] },
//                   startTime: { $lt: endTimeDate },
//                   endTime: { $gt: startTimeDate },
//                   status: { $in: ['scheduled', 'active'] }
//                 }
//               }
//             ],
//             as: 'conflicts'
//           }
//         },
//         {
//           $match: {
//             'conflicts': { $size: 0 }
//           }
//         }
//       ]);

//       console.log(`📊 Room unavailable. Found ${availableRooms.length} available alternative rooms`);

//       return res.status(400).json({
//         error: 'Room is already booked for the selected time slot',
//         suggestions: {
//           type: 'availability',
//           alternativeRooms: availableRooms.map(room => ({
//             room_id: room._id,
//             roomName: room.roomName,
//             maxCapacity: room.maxCapacity
//           }))
//         }
//       });
//     }

//     // Create the meeting (PURPOSE FIELD REMOVED)
//     const meeting = new Meeting({
//       employee_id,
//       room_id,
//       title,
//       startTime: startTimeDate,
//       endTime: endTimeDate,
//       duration,
//       attendeeCount,
//       status: 'scheduled'
//     });

//     await meeting.save();

//     // Populate the meeting for notification
//     const populatedMeeting = await Meeting.findById(meeting._id)
//       .populate('employee_id', 'name email department')
//       .populate('room_id', 'roomName maxCapacity amenities');

//     // CREATE SCHEDULED NOTIFICATION
//     console.log('🔄 Creating meeting notification...');
//     console.log('📊 Meeting data:', {
//       id: populatedMeeting._id,
//       title: populatedMeeting.title,
//       room: populatedMeeting.room_id?.roomName,
//       employee: populatedMeeting.employee_id?.name
//     });

//     try {
//       await updateMeetingNotification(populatedMeeting, 'scheduled');
//       console.log('✅ Meeting notification process completed');
//     } catch (error) {
//       console.error('❌ Meeting notification failed:', error);
//     }

//     console.log(`✅ Meeting created: ${meeting._id} - ${meeting.title}`);
//     res.status(201).json({
//       success: true,
//       message: 'Meeting scheduled successfully',
//       meeting: populatedMeeting
//     });

//   } catch (error) {
//     console.error('Error creating meeting:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // PUT update meeting status with enhanced logic
// router.put('/:id/status', async (req, res) => {
//   try {
//     const { status, extensionReason } = req.body;
//     const meetingId = req.params.id;

//     console.log(`🔄 Updating meeting ${meetingId} status to: ${status}`);

//     // Get the meeting first to validate
//     const meeting = await Meeting.findById(meetingId)
//       .populate('employee_id', 'name email department')
//       .populate('room_id', 'roomName maxCapacity amenities');
      
//     if (!meeting) {
//       return res.status(404).json({ error: 'Meeting not found' });
//     }

//     // Validate status transition
//     const now = new Date();
    
//     // Cannot cancel meetings that have already started
//     if (status === 'cancelled' && meeting.startTime <= now) {
//       return res.status(400).json({ 
//         error: 'Cannot cancel meeting after its scheduled start time' 
//       });
//     }

//     // Manual completion - can only complete active meetings
//     if (status === 'completed' && meeting.status !== 'active') {
//       return res.status(400).json({ 
//         error: 'Can only complete active meetings' 
//       });
//     }

//     const updateData = { status };

//     // Handle extension
//     if (status === 'active' && extensionReason) {
//       // Check if room is available for extension
//       const extendedEndTime = new Date(meeting.endTime.getTime() + 30 * 60000); // 30 min extension
      
//       const conflictingMeeting = await Meeting.findOne({
//         room_id: meeting.room_id,
//         _id: { $ne: meetingId },
//         startTime: { $lt: extendedEndTime },
//         endTime: { $gt: meeting.endTime },
//         status: { $in: ['scheduled', 'active'] }
//       });

//       if (conflictingMeeting) {
//         return res.status(400).json({ 
//           error: 'Room not available for extension. Another meeting is scheduled.' 
//         });
//       }

//       updateData.extended = true;
//       updateData.extensionReason = extensionReason;
//       updateData.endTime = extendedEndTime;
//       updateData.duration = meeting.duration + 30;
      
//       console.log(`📝 Meeting extended by 30 minutes: ${extensionReason}`);
//     }

//     const updatedMeeting = await Meeting.findByIdAndUpdate(
//       meetingId,
//       updateData,
//       { new: true }
//     ).populate('employee_id', 'name email department')
//      .populate('room_id', 'roomName maxCapacity amenities');

//     // UPDATE NOTIFICATION BASED ON NEW STATUS
//     if (['active', 'completed', 'cancelled'].includes(status)) {
//       console.log(`🔄 Updating meeting notification to: ${status}`);
//       await updateMeetingNotification(updatedMeeting, status);
//     }

//     // Update room occupancy if status changed to active or completed
//     if (status === 'active' || status === 'completed') {
//       await updateRoomOccupancy();
//     }

//     console.log(`✅ Meeting ${updatedMeeting._id} status updated to: ${status}`);
//     res.json({
//       success: true,
//       message: `Meeting ${status} successfully`,
//       meeting: updatedMeeting
//     });
//   } catch (error) {
//     console.error('Error updating meeting status:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // GET meeting details for detailed view
// router.get('/:id', async (req, res) => {
//   try {
//     const meeting = await Meeting.findById(req.params.id)
//       .populate('employee_id', 'name email department')
//       .populate('room_id', 'roomName maxCapacity amenities status occupancy');

//     if (!meeting) {
//       return res.status(404).json({ error: 'Meeting not found' });
//     }

//     res.json(meeting);
//   } catch (error) {
//     console.error('Error fetching meeting details:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // POST extend meeting duration
// router.post('/:id/extend', async (req, res) => {
//   try {
//     const { extensionReason } = req.body;
//     const meetingId = req.params.id;

//     console.log(`🔄 Extending meeting ${meetingId}`);

//     const meeting = await Meeting.findById(meetingId)
//       .populate('employee_id', 'name email department')
//       .populate('room_id', 'roomName maxCapacity amenities');
      
//     if (!meeting) {
//       return res.status(404).json({ error: 'Meeting not found' });
//     }

//     if (meeting.status !== 'active') {
//       return res.status(400).json({ 
//         error: 'Can only extend active meetings' 
//       });
//     }

//     // Check if room is available for extension
//     const extendedEndTime = new Date(meeting.endTime.getTime() + 30 * 60000);
    
//     const conflictingMeeting = await Meeting.findOne({
//       room_id: meeting.room_id,
//       _id: { $ne: meetingId },
//       startTime: { $lt: extendedEndTime },
//       endTime: { $gt: meeting.endTime },
//       status: { $in: ['scheduled', 'active'] }
//     });

//     if (conflictingMeeting) {
//       return res.status(400).json({ 
//         error: 'Room not available for extension. Another meeting is scheduled.' 
//         });
//     }

//     // Update meeting with extension
//     const updatedMeeting = await Meeting.findByIdAndUpdate(
//       meetingId,
//       {
//         extended: true,
//         extensionReason,
//         endTime: extendedEndTime,
//         duration: meeting.duration + 30
//       },
//       { new: true }
//     ).populate('employee_id', 'name email department')
//      .populate('room_id', 'roomName maxCapacity amenities');

//     // Update room occupancy
//     await updateRoomOccupancy();

//     console.log(`✅ Meeting ${meetingId} extended by 30 minutes`);
//     res.json({
//       success: true,
//       message: 'Meeting extended successfully',
//       meeting: updatedMeeting
//     });
//   } catch (error) {
//     console.error('Error extending meeting:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // PUT manual completion of meeting (for early endings)
// router.put('/:id/complete', async (req, res) => {
//   try {
//     const meetingId = req.params.id;

//     console.log(`🔄 Manually completing meeting ${meetingId}`);

//     const meeting = await Meeting.findById(meetingId)
//       .populate('employee_id', 'name email department')
//       .populate('room_id', 'roomName maxCapacity amenities');
      
//     if (!meeting) {
//       return res.status(404).json({ error: 'Meeting not found' });
//     }

//     if (meeting.status !== 'active') {
//       return res.status(400).json({ 
//         error: 'Can only complete active meetings' 
//       });
//     }

//     const updatedMeeting = await Meeting.findByIdAndUpdate(
//       meetingId,
//       { status: 'completed' },
//       { new: true }
//     ).populate('employee_id', 'name email department')
//      .populate('room_id', 'roomName maxCapacity amenities');

//     // UPDATE COMPLETED NOTIFICATION
//     console.log('🔄 Creating completed meeting notification...');
//     await updateMeetingNotification(updatedMeeting, 'completed');

//     // Update room occupancy
//     await updateRoomOccupancy();

//     console.log(`✅ Meeting ${meetingId} manually completed`);
//     res.json({
//       success: true,
//       message: 'Meeting completed successfully',
//       meeting: updatedMeeting
//     });
//   } catch (error) {
//     console.error('Error manually completing meeting:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// module.exports = router;



















// // backend/routes/meetings.js - COMPLETE UPDATED VERSION WITH CUSTOM SORTING
// const express = require('express');
// const Meeting = require('../models/Meeting');
// const MeetingRoom = require('../models/MeetingRoom');
// const Person = require('../models/Person');
// const cron = require('node-cron');
// const Notification = require('../models/Notification');
// const axios = require('axios');

// const router = express.Router();

// // ========== NEW NOTIFICATION HELPER FUNCTION ==========

// // Helper function to create/update meeting notifications
// async function updateMeetingNotification(meeting, status) {
//   try {
//     const controllerEmployeeId = meeting.employee_id;
    
//     const messageTemplates = {
//       scheduled: `Meeting "${meeting.title}" has been scheduled for ${new Date(meeting.startTime).toLocaleString()} in ${meeting.room_id.roomName}`,
//       active: `Meeting "${meeting.title}" is starting now in ${meeting.room_id.roomName}`,
//       completed: `Meeting "${meeting.title}" has been completed`,
//       cancelled: `Meeting "${meeting.title}" has been cancelled`
//     };

//     const titleTemplates = {
//       scheduled: 'Meeting Scheduled',
//       active: 'Meeting Started',
//       completed: 'Meeting Completed', 
//       cancelled: 'Meeting Cancelled'
//     };

//     console.log(`📢 Attempting to create meeting notification for: ${meeting._id}, status: ${status}`);
    
//     // Use axios instead of fetch
//     const response = await axios.post(`http://192.168.9.151:6000/api/notifications/meeting`, {
//       meeting_id: meeting._id,
//       employee_id: controllerEmployeeId,
//       meeting_status: status,
//       title: titleTemplates[status],
//       message: messageTemplates[status]
//     });

//     console.log(`📢 Notification API Response Status: ${response.status}`);
//     console.log(`✅ Meeting notification ${status} created:`, response.data.notification._id);
    
//   } catch (error) {
//     console.error('❌ Error creating meeting notification:', error.message);
//     if (error.response) {
//       console.error('❌ Response error:', error.response.status, error.response.data);
//     }
//     // Don't throw error - notification failure shouldn't break meeting operations
//   }
// }

// // ========== CRON JOB FOR AUTO-UPDATING MEETING STATUS & ROOM OCCUPANCY ==========

// // Run every minute to check meeting status and room occupancy
// cron.schedule('* * * * *', async () => {
//   try {
//     const now = new Date();
//     console.log(`🕒 Cron job running at: ${now.toLocaleString()}`);

//     // Update meetings: scheduled → active when start time reached
//     const meetingsToActivate = await Meeting.find({
//       status: 'scheduled',
//       startTime: { $lte: now }
//     }).populate('employee_id').populate('room_id');

//     for (const meeting of meetingsToActivate) {
//       await Meeting.findByIdAndUpdate(meeting._id, { 
//         status: 'active',
//         $unset: { extensionReason: "" }
//       });
      
//       // CREATE ACTIVE NOTIFICATION
//       await updateMeetingNotification(meeting, 'active');
//     }

//     if (meetingsToActivate.length > 0) {
//       console.log(`✅ Auto-activated ${meetingsToActivate.length} meetings`);
//     }

//     // Update meetings: active → completed when end time passed
//     const meetingsToComplete = await Meeting.find({
//       status: 'active',
//       endTime: { $lte: now }
//     }).populate('employee_id').populate('room_id');

//     for (const meeting of meetingsToComplete) {
//       await Meeting.findByIdAndUpdate(meeting._id, { status: 'completed' });
      
//       // CREATE COMPLETED NOTIFICATION
//       await updateMeetingNotification(meeting, 'completed');
//     }

//     if (meetingsToComplete.length > 0) {
//       console.log(`✅ Auto-completed ${meetingsToComplete.length} meetings`);
//     }

//     // Update room occupancy based on current active meetings
//     await updateRoomOccupancy();

//   } catch (error) {
//     console.error('❌ Cron job error:', error);
//   }
// });

// // Function to update room occupancy
// async function updateRoomOccupancy() {
//   try {
//     const now = new Date();
    
//     // Get all active meetings
//     const activeMeetings = await Meeting.find({
//       status: 'active'
//     }).populate('room_id').populate('employee_id');

//     // Reset all room status to inactive first
//     await MeetingRoom.updateMany({}, { 
//       status: 'inactive',
//       $unset: { occupancy: "" } // Remove occupancy field when inactive
//     });

//     // Update occupancy for rooms with active meetings
//     for (const meeting of activeMeetings) {
//       await MeetingRoom.findByIdAndUpdate(
//         meeting.room_id._id,
//         {
//           status: 'active',
//           occupancy: [{
//             employee_id: meeting.employee_id._id,
//             startTime: meeting.startTime,
//             endTime: meeting.endTime
//           }]
//         }
//       );
//     }

//     console.log(`🏢 Updated room occupancy for ${activeMeetings.length} active meetings`);
//   } catch (error) {
//     console.error('Error updating room occupancy:', error);
//   }
// }

// // ========== EXISTING ROUTES WITH UPDATES ==========

// // GET all meetings for controller with filtering, sorting, and pagination
// router.get('/', async (req, res) => {
//   try {
//     const { filter, sort = 'startTime', order = 'desc', page = 1, limit = 10, sortBy, sortOrder } = req.query;
//     const pageNum = parseInt(page);
//     const limitNum = parseInt(limit);
//     const skip = (pageNum - 1) * limitNum;
    
//     console.log('🔍 Backend: Fetching meetings with filters:', { 
//       filter, sort, order, page: pageNum, limit: limitNum, sortBy, sortOrder 
//     });

//     // Build query object
//     const query = {};
//     if (filter && filter !== 'all') {
//       query.status = filter;
//     }

//     let meetings;
//     let total;

//     // Check if custom sorting is requested
//     if (sortBy === 'status_priority' && sortOrder === 'custom') {
//       console.log('🔄 Applying custom meeting sorting logic');
      
//       // Get total count for pagination info
//       total = await Meeting.countDocuments(query);
      
//       // Custom sorting logic using aggregation pipeline
//       meetings = await Meeting.aggregate([
//         { $match: query },
//         {
//           $addFields: {
//             statusPriority: {
//               $switch: {
//                 branches: [
//                   { case: { $eq: ["$status", "active"] }, then: 1 },
//                   { case: { $eq: ["$status", "scheduled"] }, then: 2 },
//                   { case: { $eq: ["$status", "completed"] }, then: 3 },
//                   { case: { $eq: ["$status", "cancelled"] }, then: 3 }
//                 ],
//                 default: 4
//               }
//             },
//             // For active meetings: most recent start time first (descending)
//             activeSort: {
//               $cond: {
//                 if: { $eq: ["$status", "active"] },
//                 then: { $multiply: [-1, { $toLong: "$startTime" }] }, // Negative for descending
//                 else: 0
//               }
//             },
//             // For scheduled meetings: closest upcoming first (ascending)
//             scheduledSort: {
//               $cond: {
//                 if: { $eq: ["$status", "scheduled"] },
//                 then: { $toLong: "$startTime" }, // Positive for ascending
//                 else: 0
//               }
//             },
//             // For completed/cancelled: most recent end time first (descending)
//             completedSort: {
//               $cond: {
//                 if: { $in: ["$status", ["completed", "cancelled"]] },
//                 then: { $multiply: [-1, { $toLong: "$endTime" }] }, // Negative for descending
//                 else: 0
//               }
//             }
//           }
//         },
//         {
//           $sort: {
//             statusPriority: 1,        // Priority 1: Status order
//             activeSort: 1,            // Priority 2: Active meetings sorting
//             scheduledSort: 1,         // Priority 3: Scheduled meetings sorting  
//             completedSort: 1,         // Priority 4: Completed/Cancelled sorting
//             startTime: -1             // Fallback: Most recent first
//           }
//         },
//         { $skip: skip },
//         { $limit: limitNum }
//       ]);

//       // Populate the aggregated results
//       meetings = await Meeting.populate(meetings, [
//         { path: 'employee_id', select: 'name email department' },
//         { path: 'room_id', select: 'roomName maxCapacity amenities status occupancy' }
//       ]);

//       console.log(`📅 Custom sorted ${meetings.length} meetings`);

//     } else {
//       // Default sorting (existing logic)
//       const sortOptions = {};
//       const sortField = sort === 'title' ? 'title' : 'startTime';
//       sortOptions[sortField] = order === 'asc' ? 1 : -1;

//       // Get total count for pagination info
//       total = await Meeting.countDocuments(query);

//       meetings = await Meeting.find(query)
//         .populate('employee_id', 'name email department')
//         .populate('room_id', 'roomName maxCapacity amenities status occupancy')
//         .sort(sortOptions)
//         .skip(skip)
//         .limit(limitNum);

//       console.log(`📅 Default sorted ${meetings.length} meetings`);
//     }

//     // Calculate pagination info
//     const totalPages = Math.ceil(total / limitNum);
//     const hasMore = pageNum < totalPages;

//     // Send single response
//     res.json({
//       data: meetings,
//       total,
//       page: pageNum,
//       limit: limitNum,
//       totalPages,
//       hasMore
//     });

//   } catch (error) {
//     console.error('Error fetching meetings for controller:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // GET all meeting rooms
// router.get('/meeting-rooms', async (req, res) => {
//   try {
//     // Show ALL rooms for booking (inactive = available, active = occupied)
//     const rooms = await MeetingRoom.find({}); // Remove status filter
//     console.log(`🏢 Found ${rooms.length} meeting rooms (all statuses)`);
//     res.json(rooms);
//   } catch (error) {
//     console.error('Error fetching meeting rooms:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // ✅ NEW ENDPOINT: Create meeting room (for testing/seeding)
// router.post('/meeting-rooms', async (req, res) => {
//   try {
//     const { roomName, maxCapacity, amenities, status } = req.body;

//     // Validate required fields
//     if (!roomName || !maxCapacity) {
//       return res.status(400).json({ error: 'Room name and capacity are required' });
//     }

//     // Check if room already exists
//     const existingRoom = await MeetingRoom.findOne({ roomName });
//     if (existingRoom) {
//       return res.status(400).json({ error: 'Room name already exists' });
//     }

//     const room = new MeetingRoom({
//       roomName,
//       maxCapacity,
//       amenities: amenities || [],
//       status: status || 'active'
//     });

//     await room.save();

//     console.log(`✅ Meeting room created: ${room.roomName}`);
//     res.status(201).json({
//       success: true,
//       message: 'Meeting room created successfully',
//       room
//     });
//   } catch (error) {
//     console.error('Error creating meeting room:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // ✅ NEW ENDPOINT: Seed demo meeting rooms
// router.post('/seed-rooms', async (req, res) => {
//   try {
//     const demoRooms = [
//       {
//         roomName: "Conference Room A",
//         maxCapacity: 10,
//         amenities: ["Projector", "Whiteboard", "Video Conferencing", "WiFi"],
//         status: "active"
//       },
//       {
//         roomName: "Executive Boardroom",
//         maxCapacity: 15,
//         amenities: ["Smart TV", "Conference Phone", "Catering Service", "WiFi", "Air Conditioning"],
//         status: "active"
//       },
//       {
//         roomName: "Creative Studio",
//         maxCapacity: 8,
//         amenities: ["Whiteboard Wall", "Brainstorming Tools", "Comfortable Seating", "WiFi"],
//         status: "active"
//       },
//       {
//         roomName: "Focus Room 1",
//         maxCapacity: 4,
//         amenities: ["Monitor", "Phone Charger", "WiFi"],
//         status: "active"
//       },
//       {
//         roomName: "Focus Room 2", 
//         maxCapacity: 4,
//         amenities: ["Monitor", "Phone Charger", "WiFi"],
//         status: "active"
//       },
//       {
//         roomName: "Training Room",
//         maxCapacity: 20,
//         amenities: ["Projector", "Sound System", "Multiple Whiteboards", "WiFi", "Catering Service"],
//         status: "inactive"
//       },
//       {
//         roomName: "Client Meeting Room",
//         maxCapacity: 6,
//         amenities: ["Smart Display", "Video Conferencing", "Refreshments", "WiFi"],
//         status: "active"
//       }
//     ];

//     // Clear existing rooms and insert demo data
//     await MeetingRoom.deleteMany({});
//     const createdRooms = await MeetingRoom.insertMany(demoRooms);

//     console.log(`✅ Seeded ${createdRooms.length} meeting rooms`);
//     res.json({
//       success: true,
//       message: `Successfully seeded ${createdRooms.length} meeting rooms`,
//       rooms: createdRooms
//     });
//   } catch (error) {
//     console.error('Error seeding meeting rooms:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // GET available time slots for a room on specific date range
// router.get('/availability/:roomId/:date', async (req, res) => {
//   try {
//     const { roomId, date } = req.params;
//     const { currentTime, endDate } = req.query; // Add endDate for extended range
    
//     console.log('🔍 Backend: Checking availability for:', { roomId, date, currentTime, endDate });
    
//     // Determine time range based on extended mode
//     const selectedDate = new Date(date);
//     let startOfRange, endOfRange;

//     if (endDate) {
//       // EXTENDED MODE: 9:00 AM Today - 8:30 AM Next Day
//       startOfRange = new Date(selectedDate);
//       startOfRange.setHours(9, 0, 0, 0); // 9:00 AM today
      
//       endOfRange = new Date(endDate);
//       endOfRange.setHours(8, 30, 0, 0); // 8:30 AM next day
//     } else {
//       // STANDARD MODE: 9:00 AM - 6:00 PM (Same Day)
//       startOfRange = new Date(selectedDate);
//       startOfRange.setHours(9, 0, 0, 0); // 9:00 AM
      
//       endOfRange = new Date(selectedDate);
//       endOfRange.setHours(18, 0, 0, 0); // 6:00 PM
//     }

//     // Check if selected date is today
//     const today = new Date();
//     const isToday = selectedDate.toDateString() === today.toDateString();
    
//     // Find existing bookings for this room in the date range
//     const existingMeetings = await Meeting.find({
//       room_id: roomId,
//       $or: [
//         // Meetings that start within the range
//         { startTime: { $gte: startOfRange, $lt: endOfRange } },
//         // Meetings that end within the range  
//         { endTime: { $gt: startOfRange, $lte: endOfRange } },
//         // Meetings that span the entire range
//         { startTime: { $lte: startOfRange }, endTime: { $gte: endOfRange } }
//       ],
//       status: { $in: ['scheduled', 'active'] }
//     }).sort({ startTime: 1 });

//     console.log(`📅 Found ${existingMeetings.length} existing meetings for room ${roomId} between ${startOfRange.toLocaleString()} and ${endOfRange.toLocaleString()}`);

//     // Generate available time slots (30-minute intervals)
//     const availableSlots = [];
//     const currentTimeObj = new Date(startOfRange);
    
//     while (currentTimeObj < endOfRange) {
//       const slotEnd = new Date(currentTimeObj.getTime() + 30 * 60000); // 30 minutes
      
//       // Stop if slot end exceeds range end
//       if (slotEnd > endOfRange) {
//         break;
//       }
      
//       // Check if this slot is available
//       const isOccupied = existingMeetings.some(meeting => {
//         return (currentTimeObj >= meeting.startTime && currentTimeObj < meeting.endTime) ||
//                (slotEnd > meeting.startTime && slotEnd <= meeting.endTime) ||
//                (currentTimeObj <= meeting.startTime && slotEnd >= meeting.endTime);
//       });

//       // Check if slot is in the past (for today only)
//       let isPast = false;
//       if (isToday && currentTime) {
//         const [currentHours, currentMinutes] = currentTime.split(':').map(Number);
//         const slotHours = currentTimeObj.getHours();
//         const slotMinutes = currentTimeObj.getMinutes();
        
//         const currentTotalMinutes = currentHours * 60 + currentMinutes;
//         const slotTotalMinutes = slotHours * 60 + slotMinutes;
        
//         isPast = slotTotalMinutes < currentTotalMinutes;
//       }

//       if (!isOccupied && !isPast) {
//         availableSlots.push({
//           startTime: new Date(currentTimeObj),
//           endTime: new Date(slotEnd),
//           isPast: isPast
//         });
//       }
      
//       currentTimeObj.setTime(currentTimeObj.getTime() + 30 * 60000); // Move to next slot
//     }

//     console.log(`⏰ Generated ${availableSlots.length} available slots (range: ${startOfRange.getHours()}:00 - ${endOfRange.getHours()}:${endOfRange.getMinutes()})`);

//     res.json({
//       date: selectedDate.toISOString().split('T')[0],
//       range: {
//         start: startOfRange.toISOString(),
//         end: endOfRange.toISOString()
//       },
//       availableSlots,
//       existingMeetings: existingMeetings.map(m => ({
//         startTime: m.startTime,
//         endTime: m.endTime,
//         title: m.title
//       })),
//       isToday: isToday
//     });
//   } catch (error) {
//     console.error('Error checking availability:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // // GET available time slots for a room on specific date
// // router.get('/availability/:roomId/:date', async (req, res) => {
// //   try {
// //     const { roomId, date } = req.params;
// //     const { currentTime } = req.query; // Add current time parameter
// //     const selectedDate = new Date(date);
    
// //     console.log('🔍 Backend: Checking availability for:', { roomId, date, currentTime });
    
// //     // Set business hours (10 AM to 6 PM)
// //     const startOfDay = new Date(selectedDate);
// //     startOfDay.setHours(10, 0, 0, 0);
    
// //     const endOfDay = new Date(selectedDate);
// //     endOfDay.setHours(18, 0, 0, 0);

// //     // Check if selected date is today
// //     const today = new Date();
// //     const isToday = selectedDate.toDateString() === today.toDateString();
    
// //     // Find existing bookings for this room on selected date
// //     const existingMeetings = await Meeting.find({
// //       room_id: roomId,
// //       startTime: { $gte: startOfDay, $lte: endOfDay },
// //       status: { $in: ['scheduled', 'active'] }
// //     }).sort({ startTime: 1 });

// //     console.log(`📅 Found ${existingMeetings.length} existing meetings for room ${roomId} on ${date}`);

// //     // Generate available time slots (30-minute intervals)
// //     const availableSlots = [];
// //     const currentTimeObj = new Date(startOfDay);
    
// //     while (currentTimeObj < endOfDay) {
// //       const slotEnd = new Date(currentTimeObj.getTime() + 30 * 60000); // 30 minutes
      
// //       // Check if this slot is available
// //       const isOccupied = existingMeetings.some(meeting => {
// //         return (currentTimeObj >= meeting.startTime && currentTimeObj < meeting.endTime) ||
// //                (slotEnd > meeting.startTime && slotEnd <= meeting.endTime) ||
// //                (currentTimeObj <= meeting.startTime && slotEnd >= meeting.endTime);
// //       });

// //       // Check if slot is in the past (for today)
// //       let isPast = false;
// //       if (isToday && currentTime) {
// //         const [currentHours, currentMinutes] = currentTime.split(':').map(Number);
// //         const slotHours = currentTimeObj.getHours();
// //         const slotMinutes = currentTimeObj.getMinutes();
        
// //         const currentTotalMinutes = currentHours * 60 + currentMinutes;
// //         const slotTotalMinutes = slotHours * 60 + slotMinutes;
        
// //         isPast = slotTotalMinutes < currentTotalMinutes;
// //       }

// //       if (!isOccupied && !isPast && slotEnd <= endOfDay) {
// //         availableSlots.push({
// //           startTime: new Date(currentTimeObj),
// //           endTime: new Date(slotEnd),
// //           isPast: isPast
// //         });
// //       }
      
// //       currentTimeObj.setTime(currentTimeObj.getTime() + 30 * 60000); // Move to next slot
// //     }

// //     console.log(`⏰ Generated ${availableSlots.length} available slots (isToday: ${isToday})`);

// //     res.json({
// //       date: selectedDate.toISOString().split('T')[0],
// //       businessHours: { start: '10:00', end: '18:00' },
// //       availableSlots,
// //       existingMeetings: existingMeetings.map(m => ({
// //         startTime: m.startTime,
// //         endTime: m.endTime,
// //         title: m.title
// //       })),
// //       isToday: isToday
// //     });
// //   } catch (error) {
// //     console.error('Error checking availability:', error);
// //     res.status(500).json({ error: error.message });
// //   }
// // });

// // GET available time slots for a room on specific date
// // router.get('/availability/:roomId/:date', async (req, res) => {
// //   try {
// //     const { roomId, date } = req.params;
// //     const selectedDate = new Date(date);
    
// //     console.log('🔍 Backend: Checking availability for:', { roomId, date });
    
// //     // Set business hours (10 AM to 6 PM)
// //     const startOfDay = new Date(selectedDate);
// //     startOfDay.setHours(10, 0, 0, 0);
    
// //     const endOfDay = new Date(selectedDate);
// //     endOfDay.setHours(18, 0, 0, 0);

// //     // Find existing bookings for this room on selected date
// //     const existingMeetings = await Meeting.find({
// //       room_id: roomId,
// //       startTime: { $gte: startOfDay, $lte: endOfDay },
// //       status: { $in: ['scheduled', 'active'] }
// //     }).sort({ startTime: 1 });

// //     console.log(`📅 Found ${existingMeetings.length} existing meetings for room ${roomId} on ${date}`);

// //     // Generate available time slots (30-minute intervals)
// //     const availableSlots = [];
// //     const currentTime = new Date(startOfDay);
    
// //     while (currentTime < endOfDay) {
// //       const slotEnd = new Date(currentTime.getTime() + 30 * 60000); // 30 minutes
      
// //       // Check if this slot is available
// //       const isOccupied = existingMeetings.some(meeting => {
// //         return (currentTime >= meeting.startTime && currentTime < meeting.endTime) ||
// //                (slotEnd > meeting.startTime && slotEnd <= meeting.endTime) ||
// //                (currentTime <= meeting.startTime && slotEnd >= meeting.endTime);
// //       });

// //       if (!isOccupied && slotEnd <= endOfDay) {
// //         availableSlots.push({
// //           startTime: new Date(currentTime),
// //           endTime: new Date(slotEnd)
// //         });
// //       }
      
// //       currentTime.setTime(currentTime.getTime() + 30 * 60000); // Move to next slot
// //     }

// //     console.log(`⏰ Generated ${availableSlots.length} available slots`);

// //     res.json({
// //       date: selectedDate.toISOString().split('T')[0],
// //       businessHours: { start: '10:00', end: '18:00' },
// //       availableSlots,
// //       existingMeetings: existingMeetings.map(m => ({
// //         startTime: m.startTime,
// //         endTime: m.endTime,
// //         title: m.title
// //       }))
// //     });
// //   } catch (error) {
// //     console.error('Error checking availability:', error);
// //     res.status(500).json({ error: error.message });
// //   }
// // });

// // POST create new meeting with smart suggestions (PURPOSE FIELD REMOVED)
// router.post('/', async (req, res) => {
//   try {
//     const { employee_id, room_id, title, startTime, duration, attendeeCount } = req.body;

//     console.log('📥 Received meeting booking request:', req.body);

//     // Validate required fields (purpose removed)
//     if (!employee_id || !room_id || !title || !startTime || !duration || !attendeeCount) {
//       console.log('❌ Missing required fields');
//       return res.status(400).json({ error: 'All fields are required' });
//     }

//     // Validate minimum duration
//     if (duration < 30) {
//       return res.status(400).json({ error: 'Minimum meeting duration is 30 minutes' });
//     }

//     // Validate minimum attendees
//     if (attendeeCount < 3) {
//       return res.status(400).json({ error: 'Minimum 3 attendees required' });
//     }

//     const startTimeDate = new Date(startTime);
//     const endTimeDate = new Date(startTimeDate.getTime() + duration * 60000);

//         // Check if this is an extended hours meeting
//     const isExtendedHours = startTimeDate.getHours() >= 18 || endTimeDate.getHours() < 9 || 
//                            (startTimeDate.getDate() !== endTimeDate.getDate());

//     if (isExtendedHours) {
//       // EXTENDED HOURS: Allow overnight meetings (6 PM Today - 8:30 AM Next Day)
//       const extendedStart = new Date(startTimeDate);
//       extendedStart.setHours(18, 0, 0, 0); // 6:00 PM today
      
//       const extendedEnd = new Date(startTimeDate);
//       extendedEnd.setDate(extendedEnd.getDate() + 1);
//       extendedEnd.setHours(8, 30, 0, 0); // 8:30 AM next day

//       // Check if meeting falls within extended hours range
//       if (startTimeDate < extendedStart || endTimeDate > extendedEnd) {
//         return res.status(400).json({ 
//           error: 'Extended hours meetings can only be scheduled between 6 PM today and 8:30 AM next day' 
//         });
//       }
//     } else {
//       // STANDARD HOURS: 9:00 AM - 6:00 PM (Same Day)
//       const startHour = startTimeDate.getHours();
//       const startMinute = startTimeDate.getMinutes();
//       const endHour = endTimeDate.getHours();
//       const endMinute = endTimeDate.getMinutes();

//       // Convert to total minutes for easier comparison
//       const startTotalMinutes = startHour * 60 + startMinute;
//       const endTotalMinutes = endHour * 60 + endMinute;

//       // Business hours: 9:00 AM (9*60=540) to 6:00 PM (18*60=1080)
//       const businessStart = 9 * 60;  // 9:00 AM
//       const businessEnd = 18 * 60;   // 6:00 PM

//       if (startTotalMinutes < businessStart || endTotalMinutes > businessEnd) {
//         return res.status(400).json({ 
//           error: 'Standard hours meetings can only be scheduled between 9 AM and 6 PM' 
//         });
//       }
//     }
// //     // Check business hours (UPDATED FOR 9 AM - 6 PM)
// // const startHour = startTimeDate.getHours();
// // const startMinute = startTimeDate.getMinutes();
// // const endHour = endTimeDate.getHours();
// // const endMinute = endTimeDate.getMinutes();

// // // Convert to total minutes for easier comparison
// // const startTotalMinutes = startHour * 60 + startMinute;
// // const endTotalMinutes = endHour * 60 + endMinute;

// // // Business hours: 9:00 AM (9*60=540) to 6:00 PM (18*60=1080)
// // const businessStart = 9 * 60;  // 9:00 AM
// // const businessEnd = 18 * 60;   // 6:00 PM

// // if (startTotalMinutes < businessStart || endTotalMinutes > businessEnd) {
// //   return res.status(400).json({ 
// //     error: 'Meetings can only be scheduled between 9 AM and 6 PM in standard mode' 
// //   });
// // }

//     // Check business hours
//     // const startHour = startTimeDate.getHours();
//     // const endHour = endTimeDate.getHours();
//     // if (startHour < 10 || endHour > 18 || (endHour === 18 && endTimeDate.getMinutes() > 0)) {
//     //   return res.status(400).json({ error: 'Meetings can only be scheduled between 10 AM and 6 PM' });
//     // }

//     // Get selected room details
//     const selectedRoom = await MeetingRoom.findById(room_id);
//     if (!selectedRoom) {
//       return res.status(404).json({ error: 'Meeting room not found' });
//     }

//     // Check capacity
//     if (attendeeCount > selectedRoom.maxCapacity) {
//       // Find alternative rooms with sufficient capacity
//       const alternativeRooms = await MeetingRoom.find({
//         maxCapacity: { $gte: attendeeCount },
//         status: 'active',
//         _id: { $ne: room_id }
//       });

//       console.log(`📊 Capacity exceeded. Found ${alternativeRooms.length} alternative rooms`);

//       return res.status(400).json({
//         error: `Room capacity exceeded. Maximum capacity: ${selectedRoom.maxCapacity}`,
//         suggestions: {
//           type: 'capacity',
//           alternativeRooms: alternativeRooms.map(room => ({
//             room_id: room._id,
//             roomName: room.roomName,
//             maxCapacity: room.maxCapacity
//           }))
//         }
//       });
//     }

//     // Check availability
//     const conflictingMeeting = await Meeting.findOne({
//       room_id,
//       startTime: { $lt: endTimeDate },
//       endTime: { $gt: startTimeDate },
//       status: { $in: ['scheduled', 'active'] }
//     });

//     if (conflictingMeeting) {
//       // Find available rooms in the same time slot
//       const availableRooms = await MeetingRoom.aggregate([
//         {
//           $match: {
//             status: 'active',
//             maxCapacity: { $gte: attendeeCount },
//             _id: { $ne: room_id }
//           }
//         },
//         {
//           $lookup: {
//             from: 'meetings',
//             let: { roomId: '$_id' },
//             pipeline: [
//               {
//                 $match: {
//                   $expr: { $eq: ['$room_id', '$$roomId'] },
//                   startTime: { $lt: endTimeDate },
//                   endTime: { $gt: startTimeDate },
//                   status: { $in: ['scheduled', 'active'] }
//                 }
//               }
//             ],
//             as: 'conflicts'
//           }
//         },
//         {
//           $match: {
//             'conflicts': { $size: 0 }
//           }
//         }
//       ]);

//       console.log(`📊 Room unavailable. Found ${availableRooms.length} available alternative rooms`);

//       return res.status(400).json({
//         error: 'Room is already booked for the selected time slot',
//         suggestions: {
//           type: 'availability',
//           alternativeRooms: availableRooms.map(room => ({
//             room_id: room._id,
//             roomName: room.roomName,
//             maxCapacity: room.maxCapacity
//           }))
//         }
//       });
//     }

//     // Create the meeting (PURPOSE FIELD REMOVED)
//     const meeting = new Meeting({
//       employee_id,
//       room_id,
//       title,
//       startTime: startTimeDate,
//       endTime: endTimeDate,
//       duration,
//       attendeeCount,
//       status: 'scheduled'
//     });

//     await meeting.save();

//     // Populate the meeting for notification
//     const populatedMeeting = await Meeting.findById(meeting._id)
//       .populate('employee_id', 'name email department')
//       .populate('room_id', 'roomName maxCapacity amenities');

//     // CREATE SCHEDULED NOTIFICATION
//     console.log('🔄 Creating meeting notification...');
//     console.log('📊 Meeting data:', {
//       id: populatedMeeting._id,
//       title: populatedMeeting.title,
//       room: populatedMeeting.room_id?.roomName,
//       employee: populatedMeeting.employee_id?.name
//     });

//     try {
//       await updateMeetingNotification(populatedMeeting, 'scheduled');
//       console.log('✅ Meeting notification process completed');
//     } catch (error) {
//       console.error('❌ Meeting notification failed:', error);
//     }

//     console.log(`✅ Meeting created: ${meeting._id} - ${meeting.title}`);
//     res.status(201).json({
//       success: true,
//       message: 'Meeting scheduled successfully',
//       meeting: populatedMeeting
//     });

//   } catch (error) {
//     console.error('Error creating meeting:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // PUT update meeting status with enhanced logic
// router.put('/:id/status', async (req, res) => {
//   try {
//     const { status, extensionReason } = req.body;
//     const meetingId = req.params.id;

//     console.log(`🔄 Updating meeting ${meetingId} status to: ${status}`);

//     // Get the meeting first to validate
//     const meeting = await Meeting.findById(meetingId)
//       .populate('employee_id', 'name email department')
//       .populate('room_id', 'roomName maxCapacity amenities');
      
//     if (!meeting) {
//       return res.status(404).json({ error: 'Meeting not found' });
//     }

//     // Validate status transition
//     const now = new Date();
    
//     // Cannot cancel meetings that have already started
//     if (status === 'cancelled' && meeting.startTime <= now) {
//       return res.status(400).json({ 
//         error: 'Cannot cancel meeting after its scheduled start time' 
//       });
//     }

//     // Manual completion - can only complete active meetings
//     if (status === 'completed' && meeting.status !== 'active') {
//       return res.status(400).json({ 
//         error: 'Can only complete active meetings' 
//       });
//     }

//     const updateData = { status };

//     // Handle extension
//     if (status === 'active' && extensionReason) {
//       // Check if room is available for extension
//       const extendedEndTime = new Date(meeting.endTime.getTime() + 30 * 60000); // 30 min extension
      
//       const conflictingMeeting = await Meeting.findOne({
//         room_id: meeting.room_id,
//         _id: { $ne: meetingId },
//         startTime: { $lt: extendedEndTime },
//         endTime: { $gt: meeting.endTime },
//         status: { $in: ['scheduled', 'active'] }
//       });

//       if (conflictingMeeting) {
//         return res.status(400).json({ 
//           error: 'Room not available for extension. Another meeting is scheduled.' 
//         });
//       }

//       updateData.extended = true;
//       updateData.extensionReason = extensionReason;
//       updateData.endTime = extendedEndTime;
//       updateData.duration = meeting.duration + 30;
      
//       console.log(`📝 Meeting extended by 30 minutes: ${extensionReason}`);
//     }

//     const updatedMeeting = await Meeting.findByIdAndUpdate(
//       meetingId,
//       updateData,
//       { new: true }
//     ).populate('employee_id', 'name email department')
//      .populate('room_id', 'roomName maxCapacity amenities');

//     // UPDATE NOTIFICATION BASED ON NEW STATUS
//     if (['active', 'completed', 'cancelled'].includes(status)) {
//       console.log(`🔄 Updating meeting notification to: ${status}`);
//       await updateMeetingNotification(updatedMeeting, status);
//     }

//     // Update room occupancy if status changed to active or completed
//     if (status === 'active' || status === 'completed') {
//       await updateRoomOccupancy();
//     }

//     console.log(`✅ Meeting ${updatedMeeting._id} status updated to: ${status}`);
//     res.json({
//       success: true,
//       message: `Meeting ${status} successfully`,
//       meeting: updatedMeeting
//     });
//   } catch (error) {
//     console.error('Error updating meeting status:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // GET meeting details for detailed view
// router.get('/:id', async (req, res) => {
//   try {
//     const meeting = await Meeting.findById(req.params.id)
//       .populate('employee_id', 'name email department')
//       .populate('room_id', 'roomName maxCapacity amenities status occupancy');

//     if (!meeting) {
//       return res.status(404).json({ error: 'Meeting not found' });
//     }

//     res.json(meeting);
//   } catch (error) {
//     console.error('Error fetching meeting details:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // POST extend meeting duration
// router.post('/:id/extend', async (req, res) => {
//   try {
//     const { extensionReason } = req.body;
//     const meetingId = req.params.id;

//     console.log(`🔄 Extending meeting ${meetingId}`);

//     const meeting = await Meeting.findById(meetingId)
//       .populate('employee_id', 'name email department')
//       .populate('room_id', 'roomName maxCapacity amenities');
      
//     if (!meeting) {
//       return res.status(404).json({ error: 'Meeting not found' });
//     }

//     if (meeting.status !== 'active') {
//       return res.status(400).json({ 
//         error: 'Can only extend active meetings' 
//       });
//     }

//     // Check if room is available for extension
//     const extendedEndTime = new Date(meeting.endTime.getTime() + 30 * 60000);
    
//     const conflictingMeeting = await Meeting.findOne({
//       room_id: meeting.room_id,
//       _id: { $ne: meetingId },
//       startTime: { $lt: extendedEndTime },
//       endTime: { $gt: meeting.endTime },
//       status: { $in: ['scheduled', 'active'] }
//     });

//     if (conflictingMeeting) {
//       return res.status(400).json({ 
//         error: 'Room not available for extension. Another meeting is scheduled.' 
//       });
//     }

//     // Update meeting with extension
//     const updatedMeeting = await Meeting.findByIdAndUpdate(
//       meetingId,
//       {
//         extended: true,
//         extensionReason,
//         endTime: extendedEndTime,
//         duration: meeting.duration + 30
//       },
//       { new: true }
//     ).populate('employee_id', 'name email department')
//      .populate('room_id', 'roomName maxCapacity amenities');

//     // Update room occupancy
//     await updateRoomOccupancy();

//     console.log(`✅ Meeting ${meetingId} extended by 30 minutes`);
//     res.json({
//       success: true,
//       message: 'Meeting extended successfully',
//       meeting: updatedMeeting
//     });
//   } catch (error) {
//     console.error('Error extending meeting:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // PUT manual completion of meeting (for early endings)
// router.put('/:id/complete', async (req, res) => {
//   try {
//     const meetingId = req.params.id;

//     console.log(`🔄 Manually completing meeting ${meetingId}`);

//     const meeting = await Meeting.findById(meetingId)
//       .populate('employee_id', 'name email department')
//       .populate('room_id', 'roomName maxCapacity amenities');
      
//     if (!meeting) {
//       return res.status(404).json({ error: 'Meeting not found' });
//     }

//     if (meeting.status !== 'active') {
//       return res.status(400).json({ 
//         error: 'Can only complete active meetings' 
//       });
//     }

//     const updatedMeeting = await Meeting.findByIdAndUpdate(
//       meetingId,
//       { status: 'completed' },
//       { new: true }
//     ).populate('employee_id', 'name email department')
//      .populate('room_id', 'roomName maxCapacity amenities');

//     // UPDATE COMPLETED NOTIFICATION
//     console.log('🔄 Creating completed meeting notification...');
//     await updateMeetingNotification(updatedMeeting, 'completed');

//     // Update room occupancy
//     await updateRoomOccupancy();

//     console.log(`✅ Meeting ${meetingId} manually completed`);
//     res.json({
//       success: true,
//       message: 'Meeting completed successfully',
//       meeting: updatedMeeting
//     });
//   } catch (error) {
//     console.error('Error manually completing meeting:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// module.exports = router;



















// // backend/routes/meetings.js - COMPLETE UPDATED VERSION WITH BETTER ERROR LOGGING
// const express = require('express');
// const Meeting = require('../models/Meeting');
// const MeetingRoom = require('../models/MeetingRoom');
// const Person = require('../models/Person');
// const cron = require('node-cron');
// const Notification = require('../models/Notification');
// const axios = require('axios');

// const router = express.Router();

// // ========== NEW NOTIFICATION HELPER FUNCTION ==========

// // Helper function to create/update meeting notifications
// async function updateMeetingNotification(meeting, status) {
//   try {
//     const controllerEmployeeId = meeting.employee_id;
    
//     const messageTemplates = {
//       scheduled: `Meeting "${meeting.title}" has been scheduled for ${new Date(meeting.startTime).toLocaleString()} in ${meeting.room_id.roomName}`,
//       active: `Meeting "${meeting.title}" is starting now in ${meeting.room_id.roomName}`,
//       completed: `Meeting "${meeting.title}" has been completed`,
//       cancelled: `Meeting "${meeting.title}" has been cancelled`
//     };

//     const titleTemplates = {
//       scheduled: 'Meeting Scheduled',
//       active: 'Meeting Started',
//       completed: 'Meeting Completed', 
//       cancelled: 'Meeting Cancelled'
//     };

//     console.log(`📢 Attempting to create meeting notification for: ${meeting._id}, status: ${status}`);
    
//     // Use axios instead of fetch
//     const response = await axios.post(`http://192.168.9.151:6000/api/notifications/meeting`, {
//       meeting_id: meeting._id,
//       employee_id: controllerEmployeeId,
//       meeting_status: status,
//       title: titleTemplates[status],
//       message: messageTemplates[status]
//     });

//     console.log(`📢 Notification API Response Status: ${response.status}`);
//     console.log(`✅ Meeting notification ${status} created:`, response.data.notification._id);
    
//   } catch (error) {
//     console.error('❌ Error creating meeting notification:', error.message);
//     if (error.response) {
//       console.error('❌ Response error:', error.response.status, error.response.data);
//     }
//     // Don't throw error - notification failure shouldn't break meeting operations
//   }
// }
// // async function updateMeetingNotification(meeting, status) {
// //   try {
// //     // For now, create notification for controller (hardcoded employee_id)
// //     // Later, this will be for the meeting host/employee_id
// //     const controllerEmployeeId = meeting.employee_id; // Using meeting creator for now
    
// //     // Notification message templates based on status
// //     const messageTemplates = {
// //       scheduled: `Meeting "${meeting.title}" has been scheduled for ${new Date(meeting.startTime).toLocaleString()} in ${meeting.room_id.roomName}`,
// //       active: `Meeting "${meeting.title}" is starting now in ${meeting.room_id.roomName}`,
// //       completed: `Meeting "${meeting.title}" has been completed`,
// //       cancelled: `Meeting "${meeting.title}" has been cancelled`
// //     };

// //     const titleTemplates = {
// //       scheduled: 'Meeting Scheduled',
// //       active: 'Meeting Started',
// //       completed: 'Meeting Completed', 
// //       cancelled: 'Meeting Cancelled'
// //     };

// //     console.log(`📢 Attempting to create meeting notification for: ${meeting._id}, status: ${status}`);
    
// //     // Create/update notification via API call to notifications route
// //     // const response = await fetch(`http://localhost:6000/api/notifications/meeting`, {
// //     const response = await fetch(`http://192.168.9.151:6000/api/notifications/meeting`, {
// //       method: 'POST',
// //       headers: {
// //         'Content-Type': 'application/json',
// //       },
// //       body: JSON.stringify({
// //         meeting_id: meeting._id,
// //         employee_id: controllerEmployeeId,
// //         meeting_status: status,
// //         title: titleTemplates[status],
// //         message: messageTemplates[status]
// //       })
// //     });

// //     console.log(`📢 Notification API Response Status: ${response.status}`);
    
// //     if (!response.ok) {
// //       const errorText = await response.text();
// //       console.error(`❌ Notification API Error: ${response.status} - ${errorText}`);
// //       throw new Error(`Failed to create meeting notification: ${response.status} - ${errorText}`);
// //     }

// //     const result = await response.json();
// //     console.log(`✅ Meeting notification ${status} created:`, result.notification._id);
    
// //   } catch (error) {
// //     console.error('❌ Error creating meeting notification:', error.message);
// //     console.error('❌ Full error:', error);
// //     // Don't throw error - notification failure shouldn't break meeting operations
// //   }
// // }

// // ========== CRON JOB FOR AUTO-UPDATING MEETING STATUS & ROOM OCCUPANCY ==========

// // Run every minute to check meeting status and room occupancy
// cron.schedule('* * * * *', async () => {
//   try {
//     const now = new Date();
//     console.log(`🕒 Cron job running at: ${now.toLocaleString()}`);

//     // Update meetings: scheduled → active when start time reached
//     const meetingsToActivate = await Meeting.find({
//       status: 'scheduled',
//       startTime: { $lte: now }
//     }).populate('employee_id').populate('room_id');

//     for (const meeting of meetingsToActivate) {
//       await Meeting.findByIdAndUpdate(meeting._id, { 
//         status: 'active',
//         $unset: { extensionReason: "" }
//       });
      
//       // CREATE ACTIVE NOTIFICATION
//       await updateMeetingNotification(meeting, 'active');
//     }

//     if (meetingsToActivate.length > 0) {
//       console.log(`✅ Auto-activated ${meetingsToActivate.length} meetings`);
//     }

//     // Update meetings: active → completed when end time passed
//     const meetingsToComplete = await Meeting.find({
//       status: 'active',
//       endTime: { $lte: now }
//     }).populate('employee_id').populate('room_id');

//     for (const meeting of meetingsToComplete) {
//       await Meeting.findByIdAndUpdate(meeting._id, { status: 'completed' });
      
//       // CREATE COMPLETED NOTIFICATION
//       await updateMeetingNotification(meeting, 'completed');
//     }

//     if (meetingsToComplete.length > 0) {
//       console.log(`✅ Auto-completed ${meetingsToComplete.length} meetings`);
//     }

//     // Update room occupancy based on current active meetings
//     await updateRoomOccupancy();

//   } catch (error) {
//     console.error('❌ Cron job error:', error);
//   }
// });

// // Function to update room occupancy
// async function updateRoomOccupancy() {
//   try {
//     const now = new Date();
    
//     // Get all active meetings
//     const activeMeetings = await Meeting.find({
//       status: 'active'
//     }).populate('room_id').populate('employee_id');

//     // Reset all room status to inactive first
//     await MeetingRoom.updateMany({}, { 
//       status: 'inactive',
//       $unset: { occupancy: "" } // Remove occupancy field when inactive
//     });

//     // Update occupancy for rooms with active meetings
//     for (const meeting of activeMeetings) {
//       await MeetingRoom.findByIdAndUpdate(
//         meeting.room_id._id,
//         {
//           status: 'active',
//           occupancy: [{
//             employee_id: meeting.employee_id._id,
//             startTime: meeting.startTime,
//             endTime: meeting.endTime
//           }]
//         }
//       );
//     }

//     console.log(`🏢 Updated room occupancy for ${activeMeetings.length} active meetings`);
//   } catch (error) {
//     console.error('Error updating room occupancy:', error);
//   }
// }

// // ========== EXISTING ROUTES WITH UPDATES ==========

// // GET all meetings for controller with filtering, sorting, and pagination
// router.get('/', async (req, res) => {
//   try {
//     const { filter, sort = 'startTime', order = 'desc', page = 1, limit = 10 } = req.query;
//     const pageNum = parseInt(page);
//     const limitNum = parseInt(limit);
//     const skip = (pageNum - 1) * limitNum;
    
//     console.log('🔍 Backend: Fetching meetings with filters:', { 
//       filter, sort, order, page: pageNum, limit: limitNum 
//     });

//     // Build query object
//     const query = {};
//     if (filter && filter !== 'all') {
//       query.status = filter;
//     }

//     // Build sort object
//     const sortOptions = {};
//     const sortField = sort === 'title' ? 'title' : 'startTime';
//     sortOptions[sortField] = order === 'asc' ? 1 : -1;

//     // Get total count for pagination info
//     const total = await Meeting.countDocuments(query);

//     const meetings = await Meeting.find(query)
//       .populate('employee_id', 'name email department')
//       .populate('room_id', 'roomName maxCapacity amenities status occupancy')
//       .sort(sortOptions)
//       .skip(skip)
//       .limit(limitNum);

//     console.log(`📅 Controller fetched ${meetings.length} meetings`);
    
//     // Calculate pagination info
//     const totalPages = Math.ceil(total / limitNum);
//     const hasMore = pageNum < totalPages;

//     res.json({
//       data: meetings,
//       total,
//       page: pageNum,
//       limit: limitNum,
//       totalPages,
//       hasMore
//     });
//   } catch (error) {
//     console.error('Error fetching meetings for controller:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // GET all meeting rooms
// router.get('/meeting-rooms', async (req, res) => {
//   try {
//     // Show ALL rooms for booking (inactive = available, active = occupied)
//     const rooms = await MeetingRoom.find({}); // Remove status filter
//     console.log(`🏢 Found ${rooms.length} meeting rooms (all statuses)`);
//     res.json(rooms);
//   } catch (error) {
//     console.error('Error fetching meeting rooms:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // ✅ NEW ENDPOINT: Create meeting room (for testing/seeding)
// router.post('/meeting-rooms', async (req, res) => {
//   try {
//     const { roomName, maxCapacity, amenities, status } = req.body;

//     // Validate required fields
//     if (!roomName || !maxCapacity) {
//       return res.status(400).json({ error: 'Room name and capacity are required' });
//     }

//     // Check if room already exists
//     const existingRoom = await MeetingRoom.findOne({ roomName });
//     if (existingRoom) {
//       return res.status(400).json({ error: 'Room name already exists' });
//     }

//     const room = new MeetingRoom({
//       roomName,
//       maxCapacity,
//       amenities: amenities || [],
//       status: status || 'active'
//     });

//     await room.save();

//     console.log(`✅ Meeting room created: ${room.roomName}`);
//     res.status(201).json({
//       success: true,
//       message: 'Meeting room created successfully',
//       room
//     });
//   } catch (error) {
//     console.error('Error creating meeting room:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // ✅ NEW ENDPOINT: Seed demo meeting rooms
// router.post('/seed-rooms', async (req, res) => {
//   try {
//     const demoRooms = [
//       {
//         roomName: "Conference Room A",
//         maxCapacity: 10,
//         amenities: ["Projector", "Whiteboard", "Video Conferencing", "WiFi"],
//         status: "active"
//       },
//       {
//         roomName: "Executive Boardroom",
//         maxCapacity: 15,
//         amenities: ["Smart TV", "Conference Phone", "Catering Service", "WiFi", "Air Conditioning"],
//         status: "active"
//       },
//       {
//         roomName: "Creative Studio",
//         maxCapacity: 8,
//         amenities: ["Whiteboard Wall", "Brainstorming Tools", "Comfortable Seating", "WiFi"],
//         status: "active"
//       },
//       {
//         roomName: "Focus Room 1",
//         maxCapacity: 4,
//         amenities: ["Monitor", "Phone Charger", "WiFi"],
//         status: "active"
//       },
//       {
//         roomName: "Focus Room 2", 
//         maxCapacity: 4,
//         amenities: ["Monitor", "Phone Charger", "WiFi"],
//         status: "active"
//       },
//       {
//         roomName: "Training Room",
//         maxCapacity: 20,
//         amenities: ["Projector", "Sound System", "Multiple Whiteboards", "WiFi", "Catering Service"],
//         status: "inactive"
//       },
//       {
//         roomName: "Client Meeting Room",
//         maxCapacity: 6,
//         amenities: ["Smart Display", "Video Conferencing", "Refreshments", "WiFi"],
//         status: "active"
//       }
//     ];

//     // Clear existing rooms and insert demo data
//     await MeetingRoom.deleteMany({});
//     const createdRooms = await MeetingRoom.insertMany(demoRooms);

//     console.log(`✅ Seeded ${createdRooms.length} meeting rooms`);
//     res.json({
//       success: true,
//       message: `Successfully seeded ${createdRooms.length} meeting rooms`,
//       rooms: createdRooms
//     });
//   } catch (error) {
//     console.error('Error seeding meeting rooms:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // GET available time slots for a room on specific date
// router.get('/availability/:roomId/:date', async (req, res) => {
//   try {
//     const { roomId, date } = req.params;
//     const selectedDate = new Date(date);
    
//     console.log('🔍 Backend: Checking availability for:', { roomId, date });
    
//     // Set business hours (10 AM to 6 PM)
//     const startOfDay = new Date(selectedDate);
//     startOfDay.setHours(10, 0, 0, 0);
    
//     const endOfDay = new Date(selectedDate);
//     endOfDay.setHours(18, 0, 0, 0);

//     // Find existing bookings for this room on selected date
//     const existingMeetings = await Meeting.find({
//       room_id: roomId,
//       startTime: { $gte: startOfDay, $lte: endOfDay },
//       status: { $in: ['scheduled', 'active'] }
//     }).sort({ startTime: 1 });

//     console.log(`📅 Found ${existingMeetings.length} existing meetings for room ${roomId} on ${date}`);

//     // Generate available time slots (30-minute intervals)
//     const availableSlots = [];
//     const currentTime = new Date(startOfDay);
    
//     while (currentTime < endOfDay) {
//       const slotEnd = new Date(currentTime.getTime() + 30 * 60000); // 30 minutes
      
//       // Check if this slot is available
//       const isOccupied = existingMeetings.some(meeting => {
//         return (currentTime >= meeting.startTime && currentTime < meeting.endTime) ||
//                (slotEnd > meeting.startTime && slotEnd <= meeting.endTime) ||
//                (currentTime <= meeting.startTime && slotEnd >= meeting.endTime);
//       });

//       if (!isOccupied && slotEnd <= endOfDay) {
//         availableSlots.push({
//           startTime: new Date(currentTime),
//           endTime: new Date(slotEnd)
//         });
//       }
      
//       currentTime.setTime(currentTime.getTime() + 30 * 60000); // Move to next slot
//     }

//     console.log(`⏰ Generated ${availableSlots.length} available slots`);

//     res.json({
//       date: selectedDate.toISOString().split('T')[0],
//       businessHours: { start: '10:00', end: '18:00' },
//       availableSlots,
//       existingMeetings: existingMeetings.map(m => ({
//         startTime: m.startTime,
//         endTime: m.endTime,
//         title: m.title
//       }))
//     });
//   } catch (error) {
//     console.error('Error checking availability:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // POST create new meeting with smart suggestions (PURPOSE FIELD REMOVED)
// router.post('/', async (req, res) => {
//   try {
//     const { employee_id, room_id, title, startTime, duration, attendeeCount } = req.body;

//     console.log('📥 Received meeting booking request:', req.body);

//     // Validate required fields (purpose removed)
//     if (!employee_id || !room_id || !title || !startTime || !duration || !attendeeCount) {
//       console.log('❌ Missing required fields');
//       return res.status(400).json({ error: 'All fields are required' });
//     }

//     // Validate minimum duration
//     if (duration < 30) {
//       return res.status(400).json({ error: 'Minimum meeting duration is 30 minutes' });
//     }

//     // Validate minimum attendees
//     if (attendeeCount < 3) {
//       return res.status(400).json({ error: 'Minimum 3 attendees required' });
//     }

//     const startTimeDate = new Date(startTime);
//     const endTimeDate = new Date(startTimeDate.getTime() + duration * 60000);

//     // Check business hours
//     const startHour = startTimeDate.getHours();
//     const endHour = endTimeDate.getHours();
//     if (startHour < 10 || endHour > 18 || (endHour === 18 && endTimeDate.getMinutes() > 0)) {
//       return res.status(400).json({ error: 'Meetings can only be scheduled between 10 AM and 6 PM' });
//     }

//     // Get selected room details
//     const selectedRoom = await MeetingRoom.findById(room_id);
//     if (!selectedRoom) {
//       return res.status(404).json({ error: 'Meeting room not found' });
//     }

//     // Check capacity
//     if (attendeeCount > selectedRoom.maxCapacity) {
//       // Find alternative rooms with sufficient capacity
//       const alternativeRooms = await MeetingRoom.find({
//         maxCapacity: { $gte: attendeeCount },
//         status: 'active',
//         _id: { $ne: room_id }
//       });

//       console.log(`📊 Capacity exceeded. Found ${alternativeRooms.length} alternative rooms`);

//       return res.status(400).json({
//         error: `Room capacity exceeded. Maximum capacity: ${selectedRoom.maxCapacity}`,
//         suggestions: {
//           type: 'capacity',
//           alternativeRooms: alternativeRooms.map(room => ({
//             room_id: room._id,
//             roomName: room.roomName,
//             maxCapacity: room.maxCapacity
//           }))
//         }
//       });
//     }

//     // Check availability
//     const conflictingMeeting = await Meeting.findOne({
//       room_id,
//       startTime: { $lt: endTimeDate },
//       endTime: { $gt: startTimeDate },
//       status: { $in: ['scheduled', 'active'] }
//     });

//     if (conflictingMeeting) {
//       // Find available rooms in the same time slot
//       const availableRooms = await MeetingRoom.aggregate([
//         {
//           $match: {
//             status: 'active',
//             maxCapacity: { $gte: attendeeCount },
//             _id: { $ne: room_id }
//           }
//         },
//         {
//           $lookup: {
//             from: 'meetings',
//             let: { roomId: '$_id' },
//             pipeline: [
//               {
//                 $match: {
//                   $expr: { $eq: ['$room_id', '$$roomId'] },
//                   startTime: { $lt: endTimeDate },
//                   endTime: { $gt: startTimeDate },
//                   status: { $in: ['scheduled', 'active'] }
//                 }
//               }
//             ],
//             as: 'conflicts'
//           }
//         },
//         {
//           $match: {
//             'conflicts': { $size: 0 }
//           }
//         }
//       ]);

//       console.log(`📊 Room unavailable. Found ${availableRooms.length} available alternative rooms`);

//       return res.status(400).json({
//         error: 'Room is already booked for the selected time slot',
//         suggestions: {
//           type: 'availability',
//           alternativeRooms: availableRooms.map(room => ({
//             room_id: room._id,
//             roomName: room.roomName,
//             maxCapacity: room.maxCapacity
//           }))
//         }
//       });
//     }

//     // Create the meeting (PURPOSE FIELD REMOVED)
//     const meeting = new Meeting({
//       employee_id,
//       room_id,
//       title,
//       startTime: startTimeDate,
//       endTime: endTimeDate,
//       duration,
//       attendeeCount,
//       status: 'scheduled'
//     });

//     await meeting.save();

//     // Populate the meeting for notification
//     const populatedMeeting = await Meeting.findById(meeting._id)
//       .populate('employee_id', 'name email department')
//       .populate('room_id', 'roomName maxCapacity amenities');

//     // CREATE SCHEDULED NOTIFICATION
//     console.log('🔄 Creating meeting notification...');
// console.log('📊 Meeting data:', {
//   id: populatedMeeting._id,
//   title: populatedMeeting.title,
//   room: populatedMeeting.room_id?.roomName,
//   employee: populatedMeeting.employee_id?.name
// });
// console.log('🔍 populatedMeeting type:', typeof populatedMeeting);
// console.log('🔍 populatedMeeting keys:', Object.keys(populatedMeeting));

// try {
//   await updateMeetingNotification(populatedMeeting, 'scheduled');
//   console.log('✅ Meeting notification process completed');
// } catch (error) {
//   console.error('❌ Meeting notification failed:', error);
// }
//     // console.log('🔄 Creating meeting notification...');
//     // await updateMeetingNotification(populatedMeeting, 'scheduled');
//     // console.log('✅ Meeting notification process completed');

//     console.log(`✅ Meeting created: ${meeting._id} - ${meeting.title}`);
//     res.status(201).json({
//       success: true,
//       message: 'Meeting scheduled successfully',
//       meeting: populatedMeeting
//     });

//   } catch (error) {
//     console.error('Error creating meeting:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // PUT update meeting status with enhanced logic
// router.put('/:id/status', async (req, res) => {
//   try {
//     const { status, extensionReason } = req.body;
//     const meetingId = req.params.id;

//     console.log(`🔄 Updating meeting ${meetingId} status to: ${status}`);

//     // Get the meeting first to validate
//     const meeting = await Meeting.findById(meetingId)
//       .populate('employee_id', 'name email department')
//       .populate('room_id', 'roomName maxCapacity amenities');
      
//     if (!meeting) {
//       return res.status(404).json({ error: 'Meeting not found' });
//     }

//     // Validate status transition
//     const now = new Date();
    
//     // Cannot cancel meetings that have already started
//     if (status === 'cancelled' && meeting.startTime <= now) {
//       return res.status(400).json({ 
//         error: 'Cannot cancel meeting after its scheduled start time' 
//       });
//     }

//     // Manual completion - can only complete active meetings
//     if (status === 'completed' && meeting.status !== 'active') {
//       return res.status(400).json({ 
//         error: 'Can only complete active meetings' 
//       });
//     }

//     const updateData = { status };

//     // Handle extension
//     if (status === 'active' && extensionReason) {
//       // Check if room is available for extension
//       const extendedEndTime = new Date(meeting.endTime.getTime() + 30 * 60000); // 30 min extension
      
//       const conflictingMeeting = await Meeting.findOne({
//         room_id: meeting.room_id,
//         _id: { $ne: meetingId },
//         startTime: { $lt: extendedEndTime },
//         endTime: { $gt: meeting.endTime },
//         status: { $in: ['scheduled', 'active'] }
//       });

//       if (conflictingMeeting) {
//         return res.status(400).json({ 
//           error: 'Room not available for extension. Another meeting is scheduled.' 
//         });
//       }

//       updateData.extended = true;
//       updateData.extensionReason = extensionReason;
//       updateData.endTime = extendedEndTime;
//       updateData.duration = meeting.duration + 30;
      
//       console.log(`📝 Meeting extended by 30 minutes: ${extensionReason}`);
//     }

//     const updatedMeeting = await Meeting.findByIdAndUpdate(
//       meetingId,
//       updateData,
//       { new: true }
//     ).populate('employee_id', 'name email department')
//      .populate('room_id', 'roomName maxCapacity amenities');

//     // UPDATE NOTIFICATION BASED ON NEW STATUS
//     if (['active', 'completed', 'cancelled'].includes(status)) {
//       console.log(`🔄 Updating meeting notification to: ${status}`);
//       await updateMeetingNotification(updatedMeeting, status);
//     }

//     // Update room occupancy if status changed to active or completed
//     if (status === 'active' || status === 'completed') {
//       await updateRoomOccupancy();
//     }

//     console.log(`✅ Meeting ${updatedMeeting._id} status updated to: ${status}`);
//     res.json({
//       success: true,
//       message: `Meeting ${status} successfully`,
//       meeting: updatedMeeting
//     });
//   } catch (error) {
//     console.error('Error updating meeting status:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // GET meeting details for detailed view
// router.get('/:id', async (req, res) => {
//   try {
//     const meeting = await Meeting.findById(req.params.id)
//       .populate('employee_id', 'name email department')
//       .populate('room_id', 'roomName maxCapacity amenities status occupancy');

//     if (!meeting) {
//       return res.status(404).json({ error: 'Meeting not found' });
//     }

//     res.json(meeting);
//   } catch (error) {
//     console.error('Error fetching meeting details:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // POST extend meeting duration
// router.post('/:id/extend', async (req, res) => {
//   try {
//     const { extensionReason } = req.body;
//     const meetingId = req.params.id;

//     console.log(`🔄 Extending meeting ${meetingId}`);

//     const meeting = await Meeting.findById(meetingId)
//       .populate('employee_id', 'name email department')
//       .populate('room_id', 'roomName maxCapacity amenities');
      
//     if (!meeting) {
//       return res.status(404).json({ error: 'Meeting not found' });
//     }

//     if (meeting.status !== 'active') {
//       return res.status(400).json({ 
//         error: 'Can only extend active meetings' 
//       });
//     }

//     // Check if room is available for extension
//     const extendedEndTime = new Date(meeting.endTime.getTime() + 30 * 60000);
    
//     const conflictingMeeting = await Meeting.findOne({
//       room_id: meeting.room_id,
//       _id: { $ne: meetingId },
//       startTime: { $lt: extendedEndTime },
//       endTime: { $gt: meeting.endTime },
//       status: { $in: ['scheduled', 'active'] }
//     });

//     if (conflictingMeeting) {
//       return res.status(400).json({ 
//         error: 'Room not available for extension. Another meeting is scheduled.' 
//       });
//     }

//     // Update meeting with extension
//     const updatedMeeting = await Meeting.findByIdAndUpdate(
//       meetingId,
//       {
//         extended: true,
//         extensionReason,
//         endTime: extendedEndTime,
//         duration: meeting.duration + 30
//       },
//       { new: true }
//     ).populate('employee_id', 'name email department')
//      .populate('room_id', 'roomName maxCapacity amenities');

//     // Update room occupancy
//     await updateRoomOccupancy();

//     console.log(`✅ Meeting ${meetingId} extended by 30 minutes`);
//     res.json({
//       success: true,
//       message: 'Meeting extended successfully',
//       meeting: updatedMeeting
//     });
//   } catch (error) {
//     console.error('Error extending meeting:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // PUT manual completion of meeting (for early endings)
// router.put('/:id/complete', async (req, res) => {
//   try {
//     const meetingId = req.params.id;

//     console.log(`🔄 Manually completing meeting ${meetingId}`);

//     const meeting = await Meeting.findById(meetingId)
//       .populate('employee_id', 'name email department')
//       .populate('room_id', 'roomName maxCapacity amenities');
      
//     if (!meeting) {
//       return res.status(404).json({ error: 'Meeting not found' });
//     }

//     if (meeting.status !== 'active') {
//       return res.status(400).json({ 
//         error: 'Can only complete active meetings' 
//       });
//     }

//     const updatedMeeting = await Meeting.findByIdAndUpdate(
//       meetingId,
//       { status: 'completed' },
//       { new: true }
//     ).populate('employee_id', 'name email department')
//      .populate('room_id', 'roomName maxCapacity amenities');

//     // UPDATE COMPLETED NOTIFICATION
//     console.log('🔄 Creating completed meeting notification...');
//     await updateMeetingNotification(updatedMeeting, 'completed');

//     // Update room occupancy
//     await updateRoomOccupancy();

//     console.log(`✅ Meeting ${meetingId} manually completed`);
//     res.json({
//       success: true,
//       message: 'Meeting completed successfully',
//       meeting: updatedMeeting
//     });
//   } catch (error) {
//     console.error('Error manually completing meeting:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// module.exports = router;