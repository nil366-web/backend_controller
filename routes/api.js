// GatekeeperX/backend/routes/api.js

const express = require('express');
const Person = require('../models/Person');
const Appointment = require('../models/Appointment');
const Notification = require('../models/Notification');
const Invite = require('../models/Invite');
const Courier = require('../models/Courier');
const axios = require('axios');

const router = express.Router();

// TEMPORARY TEST ROUTE
router.get('/test-external', (req, res) => {
  console.log('✅ TEST ROUTE HIT!');
  res.json({ message: 'Test route working!' });
});

// ========== EXTERNAL NOTIFICATION API ==========
// For Visitor forms to send notifications to Controller
router.post('/external/notifications', async (req, res) => {
  try {
    console.log('🔔 EXTERNAL NOTIFICATION RECEIVED:', {
      type: req.body.type,
      data: req.body.data
    });

    const { type, data } = req.body;

    if (!type || !data) {
      return res.status(400).json({ error: 'Type and data are required' });
    }

    let notification;

    if (type === 'visitor_registration') {
      const employee = await Person.findOne({ name: data.personToMeet });
      
      if (!employee) {
        console.warn('⚠️ Employee not found for visitor notification:', data.personToMeet);
        return res.status(404).json({ error: 'Employee not found' });
      }

      // ✅ ONLY create notification - NO appointment creation
      notification = new Notification({
        employee_id: employee._id,
        visit_request_id: data.appointmentId, // Use the ID from Visitor backend
        title: 'New Visitor Registration',
        message: `${data.visitorName} has registered at the kiosk to meet ${data.personToMeet}`,
        type: 'visit_request',
        is_read: false
      });
    } else if (type === 'courier_delivery') {
      console.log('🔍 Courier delivery - looking up employee:', {
        recipientId: data.recipient,
        recipientName: data.recipientName,
        allData: data
      });
      
      const employee = await Person.findById(data.recipient);
      
      if (!employee) {
        console.warn('⚠️ Employee not found for courier notification ID:', data.recipient);
        return res.status(404).json({ error: 'Employee not found' });
      }

      notification = new Notification({
        employee_id: employee._id,
        courier_id: data.courierId,
        title: 'New Courier Delivery',
        message: `Courier from ${data.senderCompany} has arrived for ${employee.name}. Tracking: ${data.trackingNumber}`,
        type: 'courier_delivery',
        is_read: false
      });
    } else {
      return res.status(400).json({ error: 'Invalid notification type' });
    }

    await notification.save();
    console.log('✅ External notification created:', notification._id);

    res.status(201).json({
      success: true,
      message: 'Notification created successfully',
      notificationId: notification._id
    });

  } catch (error) {
    console.error('Error creating external notification:', error);
    res.status(500).json({ error: error.message });
  }
});

// ========== COMBINED ROUTES FROM BOTH PROJECTS ==========

// API to get all employees for dropdown
router.get('/people', async (req, res) => {
  try {
    const people = await Person.find({});
    
    // Create a clean version without photos for logging
    const peopleWithoutPhotos = people.map(person => ({
      _id: person._id,
      employee_id: person.employee_id,
      name: person.name,
      email: person.email,
      phone: person.phone,
      department: person.department,
      role: person.role,
      isController: person.isController,
      createdAt: person.createdAt,
      updatedAt: person.updatedAt
    }));
    
    console.log('📋 Employee data (without photos):', JSON.stringify(peopleWithoutPhotos, null, 2));
    res.json(people);
  } catch (error) {
    console.error('Error fetching people:', error);
    res.status(500).json({ error: error.message });
  }
});

// API to create new appointment in visitrequests collection (FROM VISITOR)
router.post('/appointments', async (req, res) => {
  try {
    console.log('🔍 BACKEND DEBUG - req.body received:', {
      hasSignature: !!req.body.signature,
      signatureLength: req.body.signature ? req.body.signature.length : 0,
      allFields: Object.keys(req.body)
    });
    
    // Find employee first to get their ObjectId
    const employee = await Person.findOne({ name: req.body.personToMeet });
    
    if (!employee) {
      console.warn('⚠️ Employee not found for name:', req.body.personToMeet);
    }

    // Map frontend data to visitrequests collection schema
    const appointmentData = {
      name: req.body.visitorName,
      phone: req.body.visitorPhone,
      email: req.body.visitorEmail,
      personToMeet: req.body.personToMeet,
      employee_id: employee ? employee._id : null,
      datetime: req.body.datetime,
      type: req.body.type,
      purpose: req.body.purpose || 'Meeting',
      company: req.body.company || 'Not specified',
      signature: req.body.signature,
      photo: req.body.photo
    };

    console.log('📝 Creating appointment with employee ObjectId and signature');
    
    const appointment = new Appointment(appointmentData);
    await appointment.save();
    
    console.log('✅ Appointment saved to visitrequests with signature:', appointment._id);

    // ========== SEND NOTIFICATION ==========
    try {
      const notificationData = {
        type: 'visitor_registration',
        data: {
          visitorName: req.body.visitorName,
          visitorPhone: req.body.visitorPhone,
          visitorEmail: req.body.visitorEmail,
          personToMeet: req.body.personToMeet,
          appointmentTime: req.body.datetime,
          purpose: req.body.purpose || 'Meeting',
          company: req.body.company || 'Not specified',
          photo: req.body.photo,
          appointmentId: appointment._id // ✅ Send the created appointment ID
        } 
      };

      console.log('📡 Sending notification...');
      
      // Since we're in the same server now, we can call our own endpoint
      await axios.post(`http://localhost:5050/api/external/notifications`, notificationData, {
        timeout: 5000
      });

      console.log('✅ Notification sent successfully');
    } catch (notificationError) {
      console.warn('⚠️ Failed to send notification:', {
        error: notificationError.message,
        code: notificationError.code
      });
    }
    // ========== END NOTIFICATION CALL ==========

    res.status(201).json(appointment);
  } catch (error) {
    console.error('Error creating appointment:', error);
    res.status(400).json({ error: error.message });
  }
});

// API to get appointment data for QR code prefill (FROM VISITOR)
router.get('/appointments/:id/qr-data', async (req, res) => {
  try {
    const { id } = req.params;
    
    if (!id) {
      return res.status(400).json({ error: 'Appointment ID is required' });
    }

    console.log(`🔍 Fetching QR data for appointment: ${id}`);
    
    const appointment = await Appointment.findById(id);
    
    if (!appointment) {
      return res.status(404).json({ error: 'Appointment not found' });
    }

    const qrData = {
      visitorName: appointment.name,
      visitorPhone: appointment.phone,
      visitorEmail: appointment.email,
      company: appointment.company,
      purpose: appointment.purpose,
      personToMeet: appointment.personToMeet,
      appointmentId: appointment._id
    };

    console.log('✅ QR data fetched:', qrData);
    res.json(qrData);
  } catch (error) {
    console.error('Error fetching QR data:', error);
    res.status(500).json({ error: error.message });
  }
});

// API to get invite data by ID for QR scanning (FROM BOTH - SAME)
router.get('/invites/:id', async (req, res) => {
  try {
    const { id } = req.params;
    
    console.log(`🔍 Fetching invite data for ID: ${id}`);
    
    const invite = await Invite.findById(id);
    
    if (!invite) {
      return res.status(404).json({ error: 'Invite not found' });
    }

    // UPDATED: Allow both pending and approved invites
    if (!['pending', 'approved'].includes(invite.status)) {
      return res.status(400).json({ 
        error: `Invite has been ${invite.status}` 
      });
    }

    const responseData = {
      success: true,
      data: {
        visitorName: invite.visitor_name,
        visitorEmail: invite.visitor_email,
        visitorPhone: invite.visitor_phone,
        purpose: invite.purpose,
        hostName: invite.host_name,
        hostId: invite.host_id,
        inviteDate: invite.invite_date,
        inviteTime: invite.invite_time
      }
    };

    console.log('✅ Invite data fetched:', responseData.data);
    res.json(responseData);
  } catch (error) {
    console.error('Error fetching invite:', error);
    res.status(500).json({ error: 'Failed to fetch invite data' });
  }
});

// ========== COURIER ROUTES ALIASES (for compatibility) ==========
// These routes are moved to couriers.js but kept here for compatibility
router.get('/courier/employees', async (req, res) => {
  // Redirect to the actual route in couriers.js
  res.redirect(307, '/api/couriers/courier/employees');
});

router.post('/courier', async (req, res) => {
  // Redirect to the actual route in couriers.js
  res.redirect(307, '/api/couriers/courier');
});

module.exports = router;



















// // GatekeeperX/backend/routes/api.js
// const express = require('express');
// const Person = require('../models/Person');
// const Appointment = require('../models/Appointment');
// const Notification = require('../models/Notification');
// const Invite = require('../models/Invite');
// const Courier = require('../models/Courier');
// const axios = require('axios');

// const router = express.Router();

// // TEMPORARY TEST ROUTE
// router.get('/test-external', (req, res) => {
//   console.log('✅ TEST ROUTE HIT!');
//   res.json({ message: 'Test route working!' });
// });

// // ========== EXTERNAL NOTIFICATION API ==========
// // For Visitor forms to send notifications to Controller
// router.post('/external/notifications', async (req, res) => {
//   try {
//     console.log('🔔 EXTERNAL NOTIFICATION RECEIVED:', {
//       type: req.body.type,
//       data: req.body.data
//     });

//     const { type, data } = req.body;

//     if (!type || !data) {
//       return res.status(400).json({ error: 'Type and data are required' });
//     }

//     let notification;

//     if (type === 'visitor_registration') {
//       const employee = await Person.findOne({ name: data.personToMeet });
      
//       if (!employee) {
//         console.warn('⚠️ Employee not found for visitor notification:', data.personToMeet);
//         return res.status(404).json({ error: 'Employee not found' });
//       }

//       // ✅ ONLY create notification - NO appointment creation
//       notification = new Notification({
//         employee_id: employee._id,
//         visit_request_id: data.appointmentId, // Use the ID from Visitor backend
//         title: 'New Visitor Registration',
//         message: `${data.visitorName} has registered at the kiosk to meet ${data.personToMeet}`,
//         type: 'visit_request',
//         is_read: false
//       });
//     } else if (type === 'courier_delivery') {
//       console.log('🔍 Courier delivery - looking up employee:', {
//         recipientId: data.recipient,
//         recipientName: data.recipientName,
//         allData: data
//       });
      
//       const employee = await Person.findById(data.recipient);
      
//       if (!employee) {
//         console.warn('⚠️ Employee not found for courier notification ID:', data.recipient);
//         return res.status(404).json({ error: 'Employee not found' });
//       }

//       notification = new Notification({
//         employee_id: employee._id,
//         courier_id: data.courierId,
//         title: 'New Courier Delivery',
//         message: `Courier from ${data.senderCompany} has arrived for ${employee.name}. Tracking: ${data.trackingNumber}`,
//         type: 'courier_delivery',
//         is_read: false
//       });
//     } else {
//       return res.status(400).json({ error: 'Invalid notification type' });
//     }

//     await notification.save();
//     console.log('✅ External notification created:', notification._id);

//     res.status(201).json({
//       success: true,
//       message: 'Notification created successfully',
//       notificationId: notification._id
//     });

//   } catch (error) {
//     console.error('Error creating external notification:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // ========== COMBINED ROUTES FROM BOTH PROJECTS ==========

// // API to get all employees for dropdown
// router.get('/people', async (req, res) => {
//   try {
//     const people = await Person.find({});
    
//     // Create a clean version without photos for logging
//     const peopleWithoutPhotos = people.map(person => ({
//       _id: person._id,
//       employee_id: person.employee_id,
//       name: person.name,
//       email: person.email,
//       phone: person.phone,
//       department: person.department,
//       role: person.role,
//       isController: person.isController,
//       createdAt: person.createdAt,
//       updatedAt: person.updatedAt
//     }));
    
//     console.log('📋 Employee data (without photos):', JSON.stringify(peopleWithoutPhotos, null, 2));
//     res.json(people);
//   } catch (error) {
//     console.error('Error fetching people:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // API to create new appointment in visitrequests collection (FROM VISITOR)
// router.post('/appointments', async (req, res) => {
//   try {
//     console.log('🔍 BACKEND DEBUG - req.body received:', {
//       hasSignature: !!req.body.signature,
//       signatureLength: req.body.signature ? req.body.signature.length : 0,
//       allFields: Object.keys(req.body)
//     });
    
//     // Find employee first to get their ObjectId
//     const employee = await Person.findOne({ name: req.body.personToMeet });
    
//     if (!employee) {
//       console.warn('⚠️ Employee not found for name:', req.body.personToMeet);
//     }

//     // Map frontend data to visitrequests collection schema
//     const appointmentData = {
//       name: req.body.visitorName,
//       phone: req.body.visitorPhone,
//       email: req.body.visitorEmail,
//       personToMeet: req.body.personToMeet,
//       employee_id: employee ? employee._id : null,
//       datetime: req.body.datetime,
//       type: req.body.type,
//       purpose: req.body.purpose || 'Meeting',
//       company: req.body.company || 'Not specified',
//       signature: req.body.signature,
//       photo: req.body.photo
//     };

//     console.log('📝 Creating appointment with employee ObjectId and signature');
    
//     const appointment = new Appointment(appointmentData);
//     await appointment.save();
    
//     console.log('✅ Appointment saved to visitrequests with signature:', appointment._id);

//     // ========== SEND NOTIFICATION ==========
//     try {
//       const notificationData = {
//         type: 'visitor_registration',
//         data: {
//           visitorName: req.body.visitorName,
//           visitorPhone: req.body.visitorPhone,
//           visitorEmail: req.body.visitorEmail,
//           personToMeet: req.body.personToMeet,
//           appointmentTime: req.body.datetime,
//           purpose: req.body.purpose || 'Meeting',
//           company: req.body.company || 'Not specified',
//           photo: req.body.photo,
//           appointmentId: appointment._id // ✅ Send the created appointment ID
//         } 
//       };

//       console.log('📡 Sending notification...');
      
//       // Since we're in the same server now, we can call our own endpoint
//       await axios.post(`http://localhost:5050/api/external/notifications`, notificationData, {
//         timeout: 5000
//       });

//       console.log('✅ Notification sent successfully');
//     } catch (notificationError) {
//       console.warn('⚠️ Failed to send notification:', {
//         error: notificationError.message,
//         code: notificationError.code
//       });
//     }
//     // ========== END NOTIFICATION CALL ==========

//     res.status(201).json(appointment);
//   } catch (error) {
//     console.error('Error creating appointment:', error);
//     res.status(400).json({ error: error.message });
//   }
// });

// // API to get appointment data for QR code prefill (FROM VISITOR)
// router.get('/appointments/:id/qr-data', async (req, res) => {
//   try {
//     const { id } = req.params;
    
//     if (!id) {
//       return res.status(400).json({ error: 'Appointment ID is required' });
//     }

//     console.log(`🔍 Fetching QR data for appointment: ${id}`);
    
//     const appointment = await Appointment.findById(id);
    
//     if (!appointment) {
//       return res.status(404).json({ error: 'Appointment not found' });
//     }

//     const qrData = {
//       visitorName: appointment.name,
//       visitorPhone: appointment.phone,
//       visitorEmail: appointment.email,
//       company: appointment.company,
//       purpose: appointment.purpose,
//       personToMeet: appointment.personToMeet,
//       appointmentId: appointment._id
//     };

//     console.log('✅ QR data fetched:', qrData);
//     res.json(qrData);
//   } catch (error) {
//     console.error('Error fetching QR data:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// // API to get invite data by ID for QR scanning (FROM BOTH - SAME)
// router.get('/invites/:id', async (req, res) => {
//   try {
//     const { id } = req.params;
    
//     console.log(`🔍 Fetching invite data for ID: ${id}`);
    
//     const invite = await Invite.findById(id);
    
//     if (!invite) {
//       return res.status(404).json({ error: 'Invite not found' });
//     }

//     // UPDATED: Allow both pending and approved invites
//     if (!['pending', 'approved'].includes(invite.status)) {
//       return res.status(400).json({ 
//         error: `Invite has been ${invite.status}` 
//       });
//     }

//     const responseData = {
//       success: true,
//       data: {
//         visitorName: invite.visitor_name,
//         visitorEmail: invite.visitor_email,
//         visitorPhone: invite.visitor_phone,
//         purpose: invite.purpose,
//         hostName: invite.host_name,
//         hostId: invite.host_id,
//         inviteDate: invite.invite_date,
//         inviteTime: invite.invite_time
//       }
//     };

//     console.log('✅ Invite data fetched:', responseData.data);
//     res.json(responseData);
//   } catch (error) {
//     console.error('Error fetching invite:', error);
//     res.status(500).json({ error: 'Failed to fetch invite data' });
//   }
// });

// module.exports = router;