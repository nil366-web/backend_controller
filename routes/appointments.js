// viii/backend/routes/appointments.js

const express = require('express');
const Appointment = require('../models/Appointment');
const Notification = require('../models/Notification');
const Person = require('../models/Person');

const router = express.Router();

// GET all appointments for controller (with status filtering, sorting, and pagination)
router.get('/', async (req, res) => {
  try {
    const { 
      filter, 
      sort = 'datetime', 
      order = 'desc',
      page = 1,
      limit = 5
    } = req.query;
    
    console.log('🔍 Backend: Fetching appointments with filters:', { 
      filter, 
      sort, 
      order,
      page,
      limit,
      query: req.query,
      fullUrl: req.originalUrl 
    });

    // Parse pagination parameters
    const pageNum = parseInt(page);
    const limitNum = parseInt(limit);
    const skip = (pageNum - 1) * limitNum;

    // Build query object
    const query = {};
    if (filter && filter !== 'all') {
      query.status = filter;
      console.log(`✅ Applying filter: ${filter}`);
    } else {
      console.log('✅ No filter applied (showing all)');
    }

    // Build sort object
    const sortOptions = {};
    const sortField = sort === 'name' ? 'name' : 
                     sort === 'company' ? 'company' : 
                     'datetime';
    
    sortOptions[sortField] = order === 'asc' ? 1 : -1;
    console.log(`✅ Applying sort: ${sortField} ${order}`);

    // Get total count for pagination info
    const total = await Appointment.countDocuments(query);
    
    // Get paginated appointments
    const appointments = await Appointment.find(query)
      .sort(sortOptions)
      .skip(skip)
      .limit(limitNum);

    const totalPages = Math.ceil(total / limitNum);
    const hasMore = pageNum < totalPages;

    console.log(`📋 Controller fetched ${appointments.length} appointments (page ${pageNum}/${totalPages}) with filter: ${filter || 'all'}`);
    console.log(`📊 Pagination: ${total} total, ${limitNum} per page, ${hasMore ? 'has more' : 'last page'}`);
    
    // Debug: Show first few appointments and their status
    if (appointments.length > 0) {
      console.log('📊 Sample appointments:');
      appointments.slice(0, 3).forEach(apt => {
        console.log(`   - ${apt.name} (${apt.status}) - ${new Date(apt.datetime).toLocaleString()}`);
      });
      if (appointments.length > 3) {
        console.log(`   ... and ${appointments.length - 3} more`);
      }
    } else {
      console.log('📊 No appointments found with current filters');
    }
    
    res.json({
      data: appointments,
      total,
      page: pageNum,
      limit: limitNum,
      totalPages,
      hasMore
    });
  } catch (error) {
    console.error('Error fetching appointments for controller:', error);
    res.status(500).json({ error: error.message });
  }
});

// GET appointments by date (for controller calendar) with filtering and pagination
router.get('/by-date', async (req, res) => {
  try {
    const { 
      date, 
      filter, 
      sort = 'datetime', 
      order = 'asc',
      page = 1,
      limit = 5
    } = req.query;
    
    console.log('🔍 Backend: Fetching appointments by date with filters:', { 
      date, 
      filter, 
      sort, 
      order,
      page,
      limit,
      query: req.query,
      fullUrl: req.originalUrl 
    });
    
    if (!date) {
      return res.status(400).json({ error: 'Date parameter is required' });
    }

    // Parse pagination parameters
    const pageNum = parseInt(page);
    const limitNum = parseInt(limit);
    const skip = (pageNum - 1) * limitNum;

    const startDate = new Date(date);
    startDate.setHours(0, 0, 0, 0);
    
    const endDate = new Date(date);
    endDate.setHours(23, 59, 59, 999);

    // Build query object
    const query = {
      datetime: {
        $gte: startDate,
        $lte: endDate
      }
    };

    if (filter && filter !== 'all') {
      query.status = filter;
      console.log(`✅ Applying date filter: ${filter}`);
    } else {
      console.log('✅ No date filter applied (showing all)');
    }

    // Build sort object
    const sortOptions = {};
    const sortField = sort === 'name' ? 'name' : 'datetime';
    sortOptions[sortField] = order === 'asc' ? 1 : -1;
    console.log(`✅ Applying date sort: ${sortField} ${order}`);

    // Get total count for pagination info
    const total = await Appointment.countDocuments(query);
    
    // Get paginated appointments
    const appointments = await Appointment.find(query)
      .sort(sortOptions)
      .skip(skip)
      .limit(limitNum);

    const totalPages = Math.ceil(total / limitNum);
    const hasMore = pageNum < totalPages;

    console.log(`📅 Controller found ${appointments.length} appointments for ${date} (page ${pageNum}/${totalPages}) with filter: ${filter || 'all'}`);
    console.log(`📊 Date Pagination: ${total} total, ${limitNum} per page, ${hasMore ? 'has more' : 'last page'}`);
    
    // Debug: Show appointments found
    if (appointments.length > 0) {
      console.log('📊 Date appointments:');
      appointments.slice(0, 3).forEach(apt => {
        console.log(`   - ${apt.name} (${apt.status}) - ${new Date(apt.datetime).toLocaleTimeString()}`);
      });
      if (appointments.length > 3) {
        console.log(`   ... and ${appointments.length - 3} more`);
      }
    }
    
    res.json({
      data: appointments,
      total,
      page: pageNum,
      limit: limitNum,
      totalPages,
      hasMore
    });
  } catch (error) {
    console.error('Error fetching appointments by date for controller:', error);
    res.status(500).json({ error: error.message });
  }
});

// PUT accept an appointment
router.put('/:id/accept', async (req, res) => {
  try {
    const appointment = await Appointment.findByIdAndUpdate(
      req.params.id,
      { 
        status: 'accepted',
        updatedAt: new Date()
      },
      { new: true }
    );
    
    if (!appointment) {
      return res.status(404).json({ error: 'Appointment not found' });
    }

    console.log(`✅ Appointment accepted: ${appointment._id}`);
    
    res.json({ 
      success: true, 
      message: 'Appointment accepted',
      appointment 
    });
  } catch (error) {
    console.error('Error accepting appointment:', error);
    res.status(500).json({ error: error.message });
  }
});

// PUT reject an appointment with reason
router.put('/:id/reject', async (req, res) => {
  try {
    const { reason } = req.body;
    
    if (!reason || !reason.trim()) {
      return res.status(400).json({ error: 'Rejection reason is required' });
    }

    const appointment = await Appointment.findByIdAndUpdate(
      req.params.id,
      { 
        status: 'rejected',
        rejection_reason: reason.trim(),
        updatedAt: new Date()
      },
      { new: true }
    );
    
    if (!appointment) {
      return res.status(404).json({ error: 'Appointment not found' });
    }

    console.log(`❌ Appointment rejected: ${appointment._id}, Reason: ${reason}`);
    
    res.json({ 
      success: true, 
      message: 'Appointment rejected',
      appointment 
    });
  } catch (error) {
    console.error('Error rejecting appointment:', error);
    res.status(500).json({ error: error.message });
  }
});

// PUT reschedule an appointment
router.put('/:id/reschedule', async (req, res) => {
  try {
    const { newDateTime } = req.body;
    
    if (!newDateTime) {
      return res.status(400).json({ error: 'New date and time is required' });
    }

    // First, find the original appointment
    const originalAppointment = await Appointment.findById(req.params.id);
    
    if (!originalAppointment) {
      return res.status(404).json({ error: 'Appointment not found' });
    }

    // Create a new appointment at the rescheduled datetime
    const newAppointment = new Appointment({
      name: originalAppointment.name,
      phone: originalAppointment.phone,
      email: originalAppointment.email,
      personToMeet: originalAppointment.personToMeet,
      employee_id: originalAppointment.employee_id,
      datetime: new Date(newDateTime), // Use the new datetime
      type: originalAppointment.type,
      purpose: originalAppointment.purpose,
      company: originalAppointment.company,
      signature: originalAppointment.signature,
      photo: originalAppointment.photo,
      status: 'pending', // New appointment starts as pending
      // Don't copy rescheduledTo or rejection_reason for the new appointment
    });

    await newAppointment.save();

    // Update the original appointment to mark it as rescheduled
    const updatedOriginalAppointment = await Appointment.findByIdAndUpdate(
      req.params.id,
      { 
        status: 'rescheduled',
        rescheduledTo: new Date(newDateTime),
        updatedAt: new Date()
      },
      { new: true }
    );

    console.log(`📅 Appointment rescheduled: ${originalAppointment._id} -> ${newAppointment._id}, New time: ${newDateTime}`);
    
    res.json({ 
      success: true, 
      message: 'Appointment rescheduled',
      originalAppointment: updatedOriginalAppointment,
      newAppointment: newAppointment
    });
  } catch (error) {
    console.error('Error rescheduling appointment:', error);
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;