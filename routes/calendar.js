// backend/routes/calendar.js

const express = require('express');
const Appointment = require('../models/Appointment');
const Courier = require('../models/Courier');
const Meeting = require('../models/Meeting');

const router = express.Router();

// GET mixed calendar events (appointments + couriers + meetings) for a specific date
router.get('/events', async (req, res) => {
  try {
    const { date, filter, sort = 'datetime', order = 'desc' } = req.query;
    
    if (!date) {
      return res.status(400).json({ error: 'Date parameter is required' });
    }

    console.log('📅 Backend: Fetching calendar events with filters:', { date, filter, sort, order });

    const startDate = new Date(date);
    startDate.setHours(0, 0, 0, 0);
    
    const endDate = new Date(date);
    endDate.setHours(23, 59, 59, 999);

    // Build base queries for each type
    const appointmentQuery = {
      datetime: { $gte: startDate, $lte: endDate }
    };

    const courierQuery = {
      createdAt: { $gte: startDate, $lte: endDate }
    };

    const meetingQuery = {
      startTime: { $gte: startDate, $lte: endDate }
    };

    // Apply type filter if specified
    let typesToFetch = ['appointments', 'couriers', 'meetings'];
    if (filter && filter !== 'all') {
      typesToFetch = [filter];
    }

    // Fetch data in parallel based on filter
    const fetchPromises = [];

    if (typesToFetch.includes('appointments')) {
      fetchPromises.push(
        Appointment.find(appointmentQuery).sort({ datetime: 1 }).exec()
      );
    } else {
      fetchPromises.push(Promise.resolve([]));
    }

    if (typesToFetch.includes('couriers')) {
      fetchPromises.push(
        Courier.find(courierQuery)
          .populate('recipient', 'name email phone company')
          .sort({ createdAt: 1 })
          .exec()
      );
    } else {
      fetchPromises.push(Promise.resolve([]));
    }

    if (typesToFetch.includes('meetings')) {
      fetchPromises.push(
        Meeting.find(meetingQuery)
          .populate('employee_id', 'name email department')
          .populate('room_id', 'roomName maxCapacity amenities')
          .sort({ startTime: 1 })
          .exec()
      );
    } else {
      fetchPromises.push(Promise.resolve([]));
    }

    const [appointments, couriers, meetings] = await Promise.all(fetchPromises);

    // Transform data into unified calendar events
    const calendarEvents = [];

    // Transform appointments
    appointments.forEach(apt => {
      calendarEvents.push({
        id: apt._id,
        type: 'appointment',
        title: `${apt.name} - ${apt.purpose}`,
        description: `Meeting with ${apt.personToMeet}`,
        datetime: apt.datetime,
        status: apt.status,
        data: apt,
        icon: 'person',
        color: '#8b5cf6' // Purple for appointments
      });
    });

    // Transform couriers
    couriers.forEach(courier => {
      calendarEvents.push({
        id: courier._id,
        type: 'courier',
        title: `Courier: ${courier.senderCompany}`,
        description: `For: ${courier.recipient?.name || 'Unknown'}`,
        datetime: courier.createdAt,
        status: courier.status,
        data: courier,
        icon: 'archive',
        color: '#10b981' // Green for couriers
      });
    });

    // Transform meetings
    meetings.forEach(meeting => {
      calendarEvents.push({
        id: meeting._id,
        type: 'meeting',
        title: `${meeting.title} (${meeting.room_id?.roomName})`,
        description: `${meeting.attendeeCount} attendees - ${meeting.purpose}`,
        datetime: meeting.startTime,
        status: meeting.status,
        data: meeting,
        icon: 'business',
        color: '#f59e0b' // Amber for meetings
      });
    });

    // Apply sorting
    const sortedEvents = calendarEvents.sort((a, b) => {
      const fieldA = a.datetime;
      const fieldB = b.datetime;
      
      if (order === 'asc') {
        return fieldA - fieldB;
      } else {
        return fieldB - fieldA;
      }
    });

    console.log(`📅 Calendar found ${sortedEvents.length} events for ${date} with filter: ${filter || 'all'}`);
    
    res.json({
      date,
      filter: filter || 'all',
      totalEvents: sortedEvents.length,
      events: sortedEvents
    });

  } catch (error) {
    console.error('Error fetching calendar events:', error);
    res.status(500).json({ error: error.message });
  }
});

// GET calendar events with time-based sorting (for upcoming meetings priority)
router.get('/events/priority', async (req, res) => {
  try {
    const { date, filter } = req.query;
    
    if (!date) {
      return res.status(400).json({ error: 'Date parameter is required' });
    }

    console.log('📅 Backend: Fetching priority calendar events:', { date, filter });

    const startDate = new Date(date);
    startDate.setHours(0, 0, 0, 0);
    
    const endDate = new Date(date);
    endDate.setHours(23, 59, 59, 999);

    const now = new Date();

    // Build queries
    const appointmentQuery = {
      datetime: { $gte: startDate, $lte: endDate }
    };

    const courierQuery = {
      createdAt: { $gte: startDate, $lte: endDate }
    };

    const meetingQuery = {
      startTime: { $gte: startDate, $lte: endDate }
    };

    // Apply type filter if specified
    let typesToFetch = ['appointments', 'couriers', 'meetings'];
    if (filter && filter !== 'all') {
      typesToFetch = [filter];
    }

    // Fetch data
    const fetchPromises = [];

    if (typesToFetch.includes('appointments')) {
      fetchPromises.push(
        Appointment.find(appointmentQuery).sort({ datetime: 1 }).exec()
      );
    } else {
      fetchPromises.push(Promise.resolve([]));
    }

    if (typesToFetch.includes('couriers')) {
      fetchPromises.push(
        Courier.find(courierQuery)
          .populate('recipient', 'name email phone company')
          .sort({ createdAt: 1 })
          .exec()
      );
    } else {
      fetchPromises.push(Promise.resolve([]));
    }

    if (typesToFetch.includes('meetings')) {
      fetchPromises.push(
        Meeting.find(meetingQuery)
          .populate('employee_id', 'name email department')
          .populate('room_id', 'roomName maxCapacity amenities')
          .sort({ startTime: 1 })
          .exec()
      );
    } else {
      fetchPromises.push(Promise.resolve([]));
    }

    const [appointments, couriers, meetings] = await Promise.all(fetchPromises);

    // Transform and prioritize events
    const calendarEvents = [];

    // Transform appointments
    appointments.forEach(apt => {
      const eventTime = new Date(apt.datetime);
      const timeDiff = eventTime - now;
      const isUpcoming = timeDiff > 0 && timeDiff < 2 * 60 * 60 * 1000; // Within 2 hours

      calendarEvents.push({
        id: apt._id,
        type: 'appointment',
        title: `${apt.name} - ${apt.purpose}`,
        description: `Meeting with ${apt.personToMeet}`,
        datetime: apt.datetime,
        status: apt.status,
        data: apt,
        icon: 'person',
        color: '#8b5cf6',
        priority: isUpcoming ? 'high' : 'normal',
        timeToEvent: timeDiff
      });
    });

    // Transform couriers
    couriers.forEach(courier => {
      calendarEvents.push({
        id: courier._id,
        type: 'courier',
        title: `Courier: ${courier.senderCompany}`,
        description: `For: ${courier.recipient?.name || 'Unknown'}`,
        datetime: courier.createdAt,
        status: courier.status,
        data: courier,
        icon: 'archive',
        color: '#10b981',
        priority: 'normal',
        timeToEvent: courier.createdAt - now
      });
    });

    // Transform meetings - prioritize upcoming meetings
    meetings.forEach(meeting => {
      const eventTime = new Date(meeting.startTime);
      const timeDiff = eventTime - now;
      const isUpcoming = timeDiff > 0 && timeDiff < 2 * 60 * 60 * 1000; // Within 2 hours
      const isActive = meeting.status === 'active';

      calendarEvents.push({
        id: meeting._id,
        type: 'meeting',
        title: `${meeting.title} (${meeting.room_id?.roomName})`,
        description: `${meeting.attendeeCount} attendees - ${meeting.purpose}`,
        datetime: meeting.startTime,
        status: meeting.status,
        data: meeting,
        icon: 'business',
        color: '#f59e0b',
        priority: isActive ? 'highest' : (isUpcoming ? 'high' : 'normal'),
        timeToEvent: timeDiff
      });
    });

    // Sort by priority and time
    const sortedEvents = calendarEvents.sort((a, b) => {
      // Priority order: highest > high > normal
      const priorityOrder = { highest: 0, high: 1, normal: 2 };
      
      if (priorityOrder[a.priority] !== priorityOrder[b.priority]) {
        return priorityOrder[a.priority] - priorityOrder[b.priority];
      }
      
      // If same priority, sort by time (soonest first)
      return a.timeToEvent - b.timeToEvent;
    });

    console.log(`📅 Calendar found ${sortedEvents.length} priority events for ${date} with filter: ${filter || 'all'}`);
    
    res.json({
      date,
      filter: filter || 'all',
      totalEvents: sortedEvents.length,
      events: sortedEvents
    });

  } catch (error) {
    console.error('Error fetching priority calendar events:', error);
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;