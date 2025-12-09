const express = require('express');
const router = express.Router();
const Courier = require('../models/Courier');
const Person = require('../models/Person');
const Notification = require('../models/Notification');
const axios = require('axios');

// ========== VISITOR FORM FUNCTIONS ==========

// GET /api/courier/employees - Get all employees for dropdown (for Visitor forms)
// NOTE: This is /courier/employees (singular) to match frontend API call
router.get('/courier/employees', async (req, res) => {
  try {
    console.log('📋 Fetching employees for courier form...');
    const employees = await Person.find({}, 'name email department phone');
    console.log('✅ Courier employees loaded:', employees.length);
    
    // Transform data to ensure consistent structure
    const formattedEmployees = employees.map(emp => ({
      _id: emp._id,
      name: emp.name,
      email: emp.email,
      phone: emp.phone,
      department: emp.department || 'General',
      value: emp._id // For Picker compatibility
    }));
    
    res.json(formattedEmployees);
  } catch (error) {
    console.error('Error loading courier employees:', error);
    res.status(500).json({ error: error.message });
  }
});

// POST /api/courier - Create new courier delivery (for Visitor forms)
// NOTE: This is /courier (singular) to match frontend API call
router.post('/courier', async (req, res) => {
  try {
    console.log('🚚 Creating new courier delivery:', {
      senderCompany: req.body.senderCompany,
      recipient: req.body.recipient,
      trackingNumber: req.body.trackingNumber
    });

    // Validate recipient exists
    const recipient = await Person.findById(req.body.recipient);
    if (!recipient) {
      return res.status(404).json({ error: 'Recipient employee not found' });
    }

    // Create courier with pending status (default)
    const courierData = {
      trackingNumber: req.body.trackingNumber,
      senderCompany: req.body.senderCompany,
      recipient: req.body.recipient,
      description: req.body.description,
      notes: req.body.notes,
      status: 'pending'
    };

    const courier = new Courier(courierData);
    await courier.save();
    
    // Populate recipient details for response
    await courier.populate('recipient', 'name email department');
    
    console.log('✅ Courier created successfully:', {
      id: courier._id,
      recipient: courier.recipient.name,
      tracking: courier.trackingNumber
    });

    // Send notification
    try {
      // Create notification directly
      const notification = new Notification({
        employee_id: recipient._id,
        courier_id: courier._id,
        title: 'New Courier Delivery',
        message: `Courier from ${req.body.senderCompany} has arrived for ${recipient.name}. Tracking: ${req.body.trackingNumber || 'No tracking'}`,
        type: 'courier_delivery',
        is_read: false
      });
      
      await notification.save();
      console.log('✅ Courier notification created:', notification._id);
    } catch (notificationError) {
      console.warn('⚠️ Failed to create courier notification:', notificationError.message);
    }

    res.status(201).json(courier);
  } catch (error) {
    console.error('Error creating courier:', error);
    res.status(400).json({ error: error.message });
  }
});

// ========== CONTROLLER DASHBOARD FUNCTIONS ==========

// GET all couriers with filtering, sorting, and pagination
router.get('/', async (req, res) => {
  try {
    const { 
      filter, 
      sort = 'createdAt', 
      order = 'desc',
      page = 1,
      limit = 5
    } = req.query;
    
    console.log('🔍 Backend: Fetching couriers with filters:', { 
      filter, 
      sort, 
      order,
      page,
      limit 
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
    const sortField = sort === 'senderCompany' ? 'senderCompany' : 
                     sort === 'createdAt' ? 'createdAt' : 
                     'createdAt';
    
    sortOptions[sortField] = order === 'asc' ? 1 : -1;
    console.log(`✅ Applying sort: ${sortField} ${order}`);

    // Get total count for pagination info
    const total = await Courier.countDocuments(query);
    
    // Get paginated couriers
    const couriers = await Courier.find(query)
      .populate('recipient', 'name email phone company')
      .sort(sortOptions)
      .skip(skip)
      .limit(limitNum);

    const totalPages = Math.ceil(total / limitNum);
    const hasMore = pageNum < totalPages;

    console.log(`📦 Controller fetched ${couriers.length} couriers (page ${pageNum}/${totalPages}) with filter: ${filter || 'all'}`);
    
    res.json({
      data: couriers,
      total,
      page: pageNum,
      limit: limitNum,
      totalPages,
      hasMore
    });
  } catch (error) {
    console.error('Error fetching couriers:', error);
    res.status(500).json({ error: error.message });
  }
});

// GET couriers by date with filtering and pagination
router.get('/date/:date', async (req, res) => {
  try {
    const { 
      filter, 
      sort = 'createdAt', 
      order = 'desc',
      page = 1,
      limit = 5
    } = req.query;
    
    const date = new Date(req.params.date);
    const nextDay = new Date(date);
    nextDay.setDate(nextDay.getDate() + 1);

    console.log('🔍 Backend: Fetching couriers by date with filters:', { 
      date: req.params.date, 
      filter, 
      sort, 
      order,
      page,
      limit 
    });

    // Parse pagination parameters
    const pageNum = parseInt(page);
    const limitNum = parseInt(limit);
    const skip = (pageNum - 1) * limitNum;

    // Build query object
    const query = {
      createdAt: {
        $gte: date,
        $lt: nextDay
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
    const sortField = sort === 'senderCompany' ? 'senderCompany' : 'createdAt';
    sortOptions[sortField] = order === 'asc' ? 1 : -1;
    console.log(`✅ Applying date sort: ${sortField} ${order}`);

    // Get total count for pagination info
    const total = await Courier.countDocuments(query);
    
    // Get paginated couriers
    const couriers = await Courier.find(query)
      .populate('recipient', 'name email phone company')
      .sort(sortOptions)
      .skip(skip)
      .limit(limitNum);

    const totalPages = Math.ceil(total / limitNum);
    const hasMore = pageNum < totalPages;

    console.log(`📦 Controller found ${couriers.length} couriers for ${req.params.date} (page ${pageNum}/${totalPages}) with filter: ${filter || 'all'}`);
    
    res.json({
      data: couriers,
      total,
      page: pageNum,
      limit: limitNum,
      totalPages,
      hasMore
    });
  } catch (error) {
    console.error('Error fetching couriers by date:', error);
    res.status(500).json({ error: error.message });
  }
});

// GET courier by ID
router.get('/:id', async (req, res) => {
  try {
    const courier = await Courier.findById(req.params.id)
      .populate('recipient', 'name email phone company')
      .populate('accepted_by', 'name')
      .populate('rejected_by', 'name');

    if (!courier) {
      return res.status(404).json({ error: 'Courier not found' });
    }
    
    res.json(courier);
  } catch (error) {
    console.error('Error fetching courier:', error);
    res.status(500).json({ error: error.message });
  }
});

// UPDATE courier status (accept/reject)
router.patch('/:id', async (req, res) => {
  try {
    const { status, employee_id, rejection_reason } = req.body;
    const updateData = { status };

    console.log('🔍 PATCH /couriers/:id - Request details:', {
      courierId: req.params.id,
      status,
      employee_id,
      rejection_reason,
      body: req.body
    });
    
    // Set acceptance/rejection details
    if (status === 'accepted') {
      updateData.accepted_by = employee_id;
      updateData.accepted_at = new Date();
      updateData.rejected_by = null;
      updateData.rejected_at = null;
      updateData.rejection_reason = null;
    } else if (status === 'rejected') {
      updateData.rejected_by = employee_id;
      updateData.rejected_at = new Date();
      updateData.rejection_reason = rejection_reason;
      updateData.accepted_by = null;
      updateData.accepted_at = null;
    }

    const courier = await Courier.findByIdAndUpdate(
      req.params.id,
      updateData,
      { new: true }
    )
    .populate('recipient', 'name email phone company')
    .populate('accepted_by', 'name')
    .populate('rejected_by', 'name');

    if (!courier) {
      return res.status(404).json({ error: 'Courier not found' });
    }

    // Create notification for courier status update
    const notification = new Notification({
      employee_id: employee_id,
      courier_id: courier._id,
      title: 'Courier Status Updated',
      message: `Courier delivery from ${courier.senderCompany} has been ${status}`,
      type: 'courier_delivery'
    });
    await notification.save();

    console.log(`📦 Courier ${courier._id} status updated to: ${status}`);
    res.json(courier);
  } catch (error) {
    console.error('Error updating courier status:', error);
    res.status(400).json({ error: error.message });
  }
});

module.exports = router;


















// // GatekeeperX/backend/routes/couriers.js
// const express = require('express');
// const router = express.Router();
// const Courier = require('../models/Courier');
// const Person = require('../models/Person');
// const Notification = require('../models/Notification');
// const axios = require('axios');

// // ========== VISITOR FORM FUNCTIONS ==========

// // GET /api/couriers/employees - Get all employees for dropdown (for Visitor forms)
// router.get('/employees', async (req, res) => {
//   try {
//     const employees = await Person.find({}, 'name email department');
//     console.log('📋 Courier employees loaded:', employees.length);
//     res.json(employees);
//   } catch (error) {
//     console.error('Error loading courier employees:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // POST /api/couriers - Create new courier delivery (for Visitor forms)
// router.post('/', async (req, res) => {
//   try {
//     console.log('🚚 Creating new courier delivery:', {
//       senderCompany: req.body.senderCompany,
//       recipient: req.body.recipient,
//       trackingNumber: req.body.trackingNumber
//     });

//     // Create courier with pending status (default)
//     const courierData = {
//       trackingNumber: req.body.trackingNumber,
//       senderCompany: req.body.senderCompany,
//       recipient: req.body.recipient,
//       description: req.body.description,
//       notes: req.body.notes,
//     };

//     const courier = new Courier(courierData);
//     await courier.save();
    
//     // Populate recipient details for response
//     await courier.populate('recipient', 'name email department');
    
//     console.log('✅ Courier created successfully:', courier._id);

//     // Send notification
//     try {
//       const recipientEmployee = await Person.findById(req.body.recipient);
      
//       if (recipientEmployee) {
//         // Create notification directly (no need for external call)
//         const notification = new Notification({
//           employee_id: recipientEmployee._id,
//           courier_id: courier._id,
//           title: 'New Courier Delivery',
//           message: `Courier from ${req.body.senderCompany} has arrived for ${recipientEmployee.name}. Tracking: ${req.body.trackingNumber}`,
//           type: 'courier_delivery',
//           is_read: false
//         });
        
//         await notification.save();
//         console.log('✅ Courier notification created:', notification._id);
//       }
//     } catch (notificationError) {
//       console.warn('⚠️ Failed to create courier notification:', notificationError.message);
//     }

//     res.status(201).json(courier);
//   } catch (error) {
//     console.error('Error creating courier:', error);
//     res.status(400).json({ error: error.message });
//   }
// });

// // ========== CONTROLLER DASHBOARD FUNCTIONS ==========

// // GET all couriers with filtering, sorting, and pagination
// router.get('/', async (req, res) => {
//   try {
//     const { 
//       filter, 
//       sort = 'createdAt', 
//       order = 'desc',
//       page = 1,
//       limit = 5
//     } = req.query;
    
//     console.log('🔍 Backend: Fetching couriers with filters:', { 
//       filter, 
//       sort, 
//       order,
//       page,
//       limit 
//     });

//     // Parse pagination parameters
//     const pageNum = parseInt(page);
//     const limitNum = parseInt(limit);
//     const skip = (pageNum - 1) * limitNum;

//     // Build query object
//     const query = {};
//     if (filter && filter !== 'all') {
//       query.status = filter;
//       console.log(`✅ Applying filter: ${filter}`);
//     } else {
//       console.log('✅ No filter applied (showing all)');
//     }

//     // Build sort object
//     const sortOptions = {};
//     const sortField = sort === 'senderCompany' ? 'senderCompany' : 
//                      sort === 'createdAt' ? 'createdAt' : 
//                      'createdAt';
    
//     sortOptions[sortField] = order === 'asc' ? 1 : -1;
//     console.log(`✅ Applying sort: ${sortField} ${order}`);

//     // Get total count for pagination info
//     const total = await Courier.countDocuments(query);
    
//     // Get paginated couriers
//     const couriers = await Courier.find(query)
//       .populate('recipient', 'name email phone company')
//       .sort(sortOptions)
//       .skip(skip)
//       .limit(limitNum);

//     const totalPages = Math.ceil(total / limitNum);
//     const hasMore = pageNum < totalPages;

//     console.log(`📦 Controller fetched ${couriers.length} couriers (page ${pageNum}/${totalPages}) with filter: ${filter || 'all'}`);
    
//     res.json({
//       data: couriers,
//       total,
//       page: pageNum,
//       limit: limitNum,
//       totalPages,
//       hasMore
//     });
//   } catch (error) {
//     console.error('Error fetching couriers:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // GET couriers by date with filtering and pagination
// router.get('/date/:date', async (req, res) => {
//   try {
//     const { 
//       filter, 
//       sort = 'createdAt', 
//       order = 'desc',
//       page = 1,
//       limit = 5
//     } = req.query;
    
//     const date = new Date(req.params.date);
//     const nextDay = new Date(date);
//     nextDay.setDate(nextDay.getDate() + 1);

//     console.log('🔍 Backend: Fetching couriers by date with filters:', { 
//       date: req.params.date, 
//       filter, 
//       sort, 
//       order,
//       page,
//       limit 
//     });

//     // Parse pagination parameters
//     const pageNum = parseInt(page);
//     const limitNum = parseInt(limit);
//     const skip = (pageNum - 1) * limitNum;

//     // Build query object
//     const query = {
//       createdAt: {
//         $gte: date,
//         $lt: nextDay
//       }
//     };

//     if (filter && filter !== 'all') {
//       query.status = filter;
//       console.log(`✅ Applying date filter: ${filter}`);
//     } else {
//       console.log('✅ No date filter applied (showing all)');
//     }

//     // Build sort object
//     const sortOptions = {};
//     const sortField = sort === 'senderCompany' ? 'senderCompany' : 'createdAt';
//     sortOptions[sortField] = order === 'asc' ? 1 : -1;
//     console.log(`✅ Applying date sort: ${sortField} ${order}`);

//     // Get total count for pagination info
//     const total = await Courier.countDocuments(query);
    
//     // Get paginated couriers
//     const couriers = await Courier.find(query)
//       .populate('recipient', 'name email phone company')
//       .sort(sortOptions)
//       .skip(skip)
//       .limit(limitNum);

//     const totalPages = Math.ceil(total / limitNum);
//     const hasMore = pageNum < totalPages;

//     console.log(`📦 Controller found ${couriers.length} couriers for ${req.params.date} (page ${pageNum}/${totalPages}) with filter: ${filter || 'all'}`);
    
//     res.json({
//       data: couriers,
//       total,
//       page: pageNum,
//       limit: limitNum,
//       totalPages,
//       hasMore
//     });
//   } catch (error) {
//     console.error('Error fetching couriers by date:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // GET courier by ID
// router.get('/:id', async (req, res) => {
//   try {
//     const courier = await Courier.findById(req.params.id)
//       .populate('recipient', 'name email phone company')
//       .populate('accepted_by', 'name')
//       .populate('rejected_by', 'name');

//     if (!courier) {
//       return res.status(404).json({ error: 'Courier not found' });
//     }
    
//     res.json(courier);
//   } catch (error) {
//     console.error('Error fetching courier:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // UPDATE courier status (accept/reject)
// router.patch('/:id', async (req, res) => {
//   try {
//     const { status, employee_id, rejection_reason } = req.body;
//     const updateData = { status };

//     console.log('🔍 PATCH /couriers/:id - Request details:', {
//       courierId: req.params.id,
//       status,
//       employee_id,
//       rejection_reason,
//       body: req.body
//     });
    
//     // Set acceptance/rejection details
//     if (status === 'accepted') {
//       updateData.accepted_by = employee_id;
//       updateData.accepted_at = new Date();
//       updateData.rejected_by = null;
//       updateData.rejected_at = null;
//       updateData.rejection_reason = null;
//     } else if (status === 'rejected') {
//       updateData.rejected_by = employee_id;
//       updateData.rejected_at = new Date();
//       updateData.rejection_reason = rejection_reason;
//       updateData.accepted_by = null;
//       updateData.accepted_at = null;
//     }

//     const courier = await Courier.findByIdAndUpdate(
//       req.params.id,
//       updateData,
//       { new: true }
//     )
//     .populate('recipient', 'name email phone company')
//     .populate('accepted_by', 'name')
//     .populate('rejected_by', 'name');

//     if (!courier) {
//       return res.status(404).json({ error: 'Courier not found' });
//     }

//     // Create notification for courier status update
//     const notification = new Notification({
//       employee_id: employee_id,
//       courier_id: courier._id,
//       title: 'Courier Status Updated',
//       message: `Courier delivery from ${courier.senderCompany} has been ${status}`,
//       type: 'courier_delivery'
//     });
//     await notification.save();

//     console.log(`📦 Courier ${courier._id} status updated to: ${status}`);
//     res.json(courier);
//   } catch (error) {
//     console.error('Error updating courier status:', error);
//     res.status(400).json({ error: error.message });
//   }
// });

// module.exports = router;