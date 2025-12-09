// viii/backend/routes/notifications.js
const express = require('express');
const Notification = require('../models/Notification');
const Meeting = require('../models/Meeting');

const router = express.Router();

// backend/routes/notifications.js

// UPDATE the main GET endpoint to support meeting filtering:
router.get('/', async (req, res) => {
  try {
    const { page = 1, limit = 10, filter } = req.query; // ADD filter parameter
    const pageNum = parseInt(page);
    const limitNum = parseInt(limit);
    const skip = (pageNum - 1) * limitNum;

    // BUILD QUERY BASED ON FILTER
    let query = {};
    
    if (filter === 'unread') {
      query.is_read = false;
    } else if (filter === 'visitors') {
      query.visit_request_id = { $exists: true, $ne: null };
    } else if (filter === 'couriers') {
      query.courier_id = { $exists: true, $ne: null };
    } else if (filter === 'meetings') {
      query.meeting_id = { $exists: true, $ne: null };
    }
    // For 'all' filter, no additional query conditions

    // Get total count for pagination info
    const total = await Notification.countDocuments(query);
    
    const notifications = await Notification.find(query) // USE THE QUERY
      .populate('employee_id', 'name email')
      .populate('visit_request_id')
      .populate('meeting_id')
      .populate({
        path: 'courier_id',
        populate: {
          path: 'recipient',
          select: 'name email department'
        }
      })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum);

    console.log(`📢 Fetched ${notifications.length} notifications (page ${pageNum}, filter: ${filter || 'all'})`);
    
    // Calculate pagination info
    const totalPages = Math.ceil(total / limitNum);
    const hasMore = pageNum < totalPages;

    res.json({
      data: notifications,
      total,
      page: pageNum,
      limit: limitNum,
      totalPages,
      hasMore
    });
  } catch (error) {
    console.error('Error fetching notifications:', error);
    res.status(500).json({ error: error.message });
  }
});

// GET all notifications for controller with pagination
// router.get('/', async (req, res) => {
//   try {
//     const { page = 1, limit = 10 } = req.query;
//     const pageNum = parseInt(page);
//     const limitNum = parseInt(limit);
//     const skip = (pageNum - 1) * limitNum;

//     // Get total count for pagination info
//     const total = await Notification.countDocuments();
    
//     const notifications = await Notification.find()
//       .populate('employee_id', 'name email')
//       .populate('visit_request_id')
//       .populate('meeting_id')
//       .populate({
//         path: 'courier_id',
//         populate: {
//           path: 'recipient',
//           select: 'name email department'
//         }
//       })
//       .sort({ createdAt: -1 })
//       .skip(skip)
//       .limit(limitNum);

//     console.log(`📢 Fetched ${notifications.length} notifications (page ${pageNum})`);
    
//     // Calculate pagination info
//     const totalPages = Math.ceil(total / limitNum);
//     const hasMore = pageNum < totalPages;

//     res.json({
//       data: notifications,
//       total,
//       page: pageNum,
//       limit: limitNum,
//       totalPages,
//       hasMore
//     });
//   } catch (error) {
//     console.error('Error fetching notifications:', error);
//     res.status(500).json({ error: error.message });
//   }
// });

// PUT mark notification as read
router.put('/:id/read', async (req, res) => {
  try {
    const notification = await Notification.findByIdAndUpdate(
      req.params.id,
      { is_read: true },
      { new: true }
    );
    
    if (!notification) {
      return res.status(404).json({ error: 'Notification not found' });
    }

    console.log(`✅ Notification marked as read: ${notification._id}`);
    res.json({ success: true, notification });
  } catch (error) {
    console.error('Error marking notification as read:', error);
    res.status(500).json({ error: error.message });
  }
});

// PUT mark all notifications as read
router.put('/mark-all-read', async (req, res) => {
  try {
    const result = await Notification.updateMany(
      { is_read: false },
      { is_read: true }
    );

    console.log(`✅ Marked ${result.modifiedCount} notifications as read`);
    res.json({ 
      success: true, 
      message: `Marked ${result.modifiedCount} notifications as read` 
    });
  } catch (error) {
    console.error('Error marking all notifications as read:', error);
    res.status(500).json({ error: error.message });
  }
});

// GET unread notification count
router.get('/unread-count', async (req, res) => {
  try {
    const count = await Notification.countDocuments({ is_read: false });
    res.json({ count });
  } catch (error) {
    console.error('Error fetching unread notification count:', error);
    res.status(500).json({ error: error.message });
  }
});

// DELETE a notification
router.delete('/:id', async (req, res) => {
  try {
    const notification = await Notification.findByIdAndDelete(req.params.id);
    
    if (!notification) {
      return res.status(404).json({ error: 'Notification not found' });
    }

    console.log(`🗑️ Notification deleted: ${notification._id}`);
    res.json({ 
      success: true, 
      message: 'Notification deleted successfully' 
    });
  } catch (error) {
    console.error('Error deleting notification:', error);
    res.status(500).json({ error: error.message });
  }
});

// GET notifications by type
router.get('/by-type', async (req, res) => {
  try {
    const { type } = req.query;
    
    if (!type) {
      return res.status(400).json({ error: 'Type parameter is required' });
    }

    const notifications = await Notification.find({ type })
      .populate('employee_id', 'name')
      .populate('visit_request_id')
      .populate('meeting_id')
      .sort({ createdAt: -1 });

    console.log(`📢 Fetched ${notifications.length} notifications of type: ${type}`);
    res.json(notifications);
  } catch (error) {
    console.error('Error fetching notifications by type:', error);
    res.status(500).json({ error: error.message });
  }
});

// ========== NEW MEETING NOTIFICATION ENDPOINTS ==========

// POST create or update meeting notification (single notification per meeting)
router.post('/meeting', async (req, res) => {
  try {
    const { meeting_id, employee_id, meeting_status, title, message } = req.body;

    console.log(`📢 Meeting notification update: ${meeting_id} -> ${meeting_status}`);

    // Check if notification already exists for this meeting
    let notification = await Notification.findOne({ 
      meeting_id, 
      employee_id 
    });

    if (notification) {
      // UPDATE EXISTING NOTIFICATION (single notification updates)
      notification.title = title;
      notification.message = message;
      notification.meeting_status = meeting_status;
      notification.type = 'meeting_update';
      notification.is_read = false; // Mark as unread when updated
      notification.priority = meeting_status === 'active' ? 'high' : 'medium';
      
      await notification.save();
      
      console.log(`✅ Updated existing meeting notification: ${notification._id}`);
    } else {
      // CREATE NEW NOTIFICATION (first time)
      notification = new Notification({
        employee_id,
        title,
        message,
        type: 'meeting_update',
        meeting_id,
        meeting_status,
        priority: meeting_status === 'active' ? 'high' : 'medium',
        is_read: false
      });

      await notification.save();
      console.log(`✅ Created new meeting notification: ${notification._id}`);
    }

    // Populate meeting data before sending response
    await notification.populate('meeting_id');

    res.status(201).json({
      success: true,
      notification
    });
  } catch (error) {
    console.error('Error creating/updating meeting notification:', error);
    res.status(400).json({ error: error.message });
  }
});

// GET meeting notifications specifically
router.get('/meetings', async (req, res) => {
  try {
    const { page = 1, limit = 10 } = req.query;
    const pageNum = parseInt(page);
    const limitNum = parseInt(limit);
    const skip = (pageNum - 1) * limitNum;

    // Get only meeting notifications
    const query = { 
      type: 'meeting_update' 
    };

    const total = await Notification.countDocuments(query);
    
    const notifications = await Notification.find(query)
      .populate('employee_id', 'name email')
      .populate('meeting_id')
      .sort({ updatedAt: -1 }) // Sort by update time to show recent updates first
      .skip(skip)
      .limit(limitNum);

    console.log(`📢 Fetched ${notifications.length} meeting notifications`);
    
    const totalPages = Math.ceil(total / limitNum);
    const hasMore = pageNum < totalPages;

    res.json({
      data: notifications,
      total,
      page: pageNum,
      limit: limitNum,
      totalPages,
      hasMore
    });
  } catch (error) {
    console.error('Error fetching meeting notifications:', error);
    res.status(500).json({ error: error.message });
  }
});

// GET specific meeting notification by meeting ID
router.get('/meeting/:meetingId', async (req, res) => {
  try {
    const { meetingId } = req.params;

    const notification = await Notification.findOne({ 
      meeting_id: meetingId 
    })
    .populate('employee_id', 'name email')
    .populate('meeting_id');

    if (!notification) {
      return res.status(404).json({ error: 'Meeting notification not found' });
    }

    res.json(notification);
  } catch (error) {
    console.error('Error fetching meeting notification:', error);
    res.status(500).json({ error: error.message });
  }
});

// DELETE meeting notification by meeting ID
router.delete('/meeting/:meetingId', async (req, res) => {
  try {
    const { meetingId } = req.params;

    const notification = await Notification.findOneAndDelete({ 
      meeting_id: meetingId 
    });

    if (!notification) {
      return res.status(404).json({ error: 'Meeting notification not found' });
    }

    console.log(`🗑️ Meeting notification deleted for meeting: ${meetingId}`);
    res.json({ 
      success: true, 
      message: 'Meeting notification deleted successfully' 
    });
  } catch (error) {
    console.error('Error deleting meeting notification:', error);
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;