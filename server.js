// GatekeeperX/backend/server.js

process.env.TZ = 'Asia/Kolkata'; // Set server timezone to IST
console.log('🕒 Server timezone set to IST (Asia/Kolkata)');

const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const nodemailer = require('nodemailer');
require('dotenv').config();

const app = express();

// Access Code System
let ACCESS_CODE = null;

// Generate random 6-digit access code
function generateAccessCode() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

// Send access code to controller email
async function sendAccessCodeToController() {
  try {
    // Find controller email from database
    const Person = require('./models/Person');
    const controller = await Person.findOne({ role: 'controller' });
    
    if (!controller || !controller.email) {
      console.log('⚠️ No controller email found in database. Access code:', ACCESS_CODE);
      return;
    }

    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: process.env.EMAIL_USER || 'your-email@gmail.com',
        pass: process.env.EMAIL_PASS || 'your-app-password'
      }
    });

    const mailOptions = {
      from: process.env.EMAIL_USER || 'your-email@gmail.com',
      to: controller.email,
      subject: 'GatekeeperX Access Code',
      text: `Your access code is: ${ACCESS_CODE}\n\nUse this code to exit from forms back to dashboard.\n\nThis code regenerates on server restart.`,
      html: `
        <div style="font-family: Arial, sans-serif; padding: 20px;">
          <h2>GatekeeperX Access Code</h2>
          <p style="font-size: 18px; background: #f5f5f5; padding: 15px; border-radius: 5px;">
            <strong>Access Code:</strong> 
            <span style="font-size: 24px; color: #2c3e50; font-weight: bold;">${ACCESS_CODE}</span>
          </p>
          <p>Use this code to exit from visitor/courier forms back to the controller dashboard.</p>
          <p><em>This code will regenerate on server restart.</em></p>
          <hr>
          <p style="color: #7f8c8d; font-size: 12px;">
            Server started at: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}
          </p>
        </div>
      `
    };

    await transporter.sendMail(mailOptions);
    console.log(`✅ Access code sent to controller: ${controller.email}`);
  } catch (error) {
    console.error('❌ Failed to send access code email:', error.message);
    console.log('📋 Manual access code:', ACCESS_CODE);
  }
}

// Middleware
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// MongoDB connection
const MONGODB_URI = 'mongodb+srv://annesha_db_user:yam5VRd5UBrAEoFg@cluster0.iy9hplh.mongodb.net/test?retryWrites=true&w=majority&appName=Cluster0';
mongoose.connect(MONGODB_URI, {
  useNewUrlParser: true,
  useUnifiedTopology: true,
})
.then(() => {
  console.log('✅ MongoDB connected successfully');
  
  // Generate and send access code after DB connection
  ACCESS_CODE = generateAccessCode();
  console.log(`🔐 Access Code Generated: ${ACCESS_CODE}`);
  
  // Send email (async, don't wait)
  sendAccessCodeToController().catch(console.error);
})
.catch(err => console.error('❌ MongoDB connection error:', err));

// Access Code Validation Endpoint
app.post('/api/validate-access-code', (req, res) => {
  const { code } = req.body;
  
  if (!code) {
    return res.status(400).json({ valid: false, message: 'Access code required' });
  }
  
  if (code === ACCESS_CODE) {
    return res.json({ valid: true, message: 'Access granted' });
  } else {
    return res.status(401).json({ valid: false, message: 'Invalid access code' });
  }
});

// Get Access Code Status (for debugging)
app.get('/api/access-code-status', (req, res) => {
  const Person = require('./models/Person');
  
  Person.findOne({ role: 'controller' })
    .then(controller => {
      res.json({
        exists: !!ACCESS_CODE,
        sentTo: controller ? controller.email : 'Not found',
        timestamp: new Date().toISOString()
      });
    })
    .catch(err => {
      res.status(500).json({ error: err.message });
    });
});

// ========== ROUTE REGISTRATION ==========
// IMPORTANT: Register couriers route BEFORE api route to avoid conflicts
app.use('/api/couriers', require('./routes/couriers')); // THIS MUST COME FIRST

// Other routes
app.use('/api/auth', require('./routes/auth'));
app.use('/api/otp', require('./routes/otp'));
app.use('/api/appointments', require('./routes/appointments'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/meetings', require('./routes/meetings'));
app.use('/api/calendar', require('./routes/calendar'));
app.use('/api', require('./routes/api')); // Visitor form routes (includes aliases)

// Health check route
app.get('/health', (req, res) => {
  res.json({ 
    status: 'OK', 
    message: 'GatekeeperX Unified API is running',
    timestamp: new Date().toISOString(),
    version: '1.0.0',
    accessCodeSystem: ACCESS_CODE ? 'Active' : 'Inactive',
    availableRoutes: {
      courierEmployees: 'GET /api/couriers/courier/employees',
      createCourier: 'POST /api/couriers/courier',
      getAllCouriers: 'GET /api/couriers',
      people: 'GET /api/people',
      appointments: 'GET /api/appointments',
      meetings: 'GET /api/meetings',
      validateAccessCode: 'POST /api/validate-access-code'
    }
  });
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error('🚨 Error:', err.stack);
  res.status(500).json({ 
    error: 'Something went wrong!',
    message: err.message 
  });
});

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({ 
    error: 'Route not found',
    message: `The route ${req.originalUrl} does not exist on this server.`,
    suggestion: 'Check /health endpoint for available routes'
  });
});

const PORT = process.env.PORT || 5050;

app.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 GatekeeperX Server running on port ${PORT}`);
  console.log(`📍 Health check: http://localhost:${PORT}/health`);
  console.log(`🔐 Access Code Generated: ${ACCESS_CODE}`);
  console.log('\n📁 Key API Endpoints:');
  console.log('  GET  /api/couriers/courier/employees    - Get employees for courier form');
  console.log('  POST /api/couriers/courier              - Create new courier delivery');
  console.log('  GET  /api/couriers                      - Get all couriers (dashboard)');
  console.log('  GET  /api/people                        - Get all employees');
  console.log('  POST /api/validate-access-code          - Validate access code');
  console.log('\n📧 Note: Make sure EMAIL_USER and EMAIL_PASS are set in .env for access code emails');
});
















// process.env.TZ = 'Asia/Kolkata'; // Set server timezone to IST
// console.log('🕒 Server timezone set to IST (Asia/Kolkata)');

// const express = require('express');
// const mongoose = require('mongoose');
// const cors = require('cors');
// const nodemailer = require('nodemailer');
// require('dotenv').config();

// const app = express();

// // Access Code System
// let ACCESS_CODE = null;

// // Generate random 6-digit access code
// function generateAccessCode() {
//   return Math.floor(100000 + Math.random() * 900000).toString();
// }

// // Send access code to controller email
// async function sendAccessCodeToController() {
//   try {
//     // Find controller email from database
//     const Person = require('./models/Person');
//     const controller = await Person.findOne({ role: 'controller' });
    
//     if (!controller || !controller.email) {
//       console.log('⚠️ No controller email found in database. Access code:', ACCESS_CODE);
//       return;
//     }

//     const transporter = nodemailer.createTransport({
//       service: 'gmail',
//       auth: {
//         user: process.env.EMAIL_USER || 'your-email@gmail.com',
//         pass: process.env.EMAIL_PASS || 'your-app-password'
//       }
//     });

//     const mailOptions = {
//       from: process.env.EMAIL_USER || 'your-email@gmail.com',
//       to: controller.email,
//       subject: 'GatekeeperX Access Code',
//       text: `Your access code is: ${ACCESS_CODE}\n\nUse this code to exit from forms back to dashboard.\n\nThis code regenerates on server restart.`,
//       html: `
//         <div style="font-family: Arial, sans-serif; padding: 20px;">
//           <h2>GatekeeperX Access Code</h2>
//           <p style="font-size: 18px; background: #f5f5f5; padding: 15px; border-radius: 5px;">
//             <strong>Access Code:</strong> 
//             <span style="font-size: 24px; color: #2c3e50; font-weight: bold;">${ACCESS_CODE}</span>
//           </p>
//           <p>Use this code to exit from visitor/courier forms back to the controller dashboard.</p>
//           <p><em>This code will regenerate on server restart.</em></p>
//           <hr>
//           <p style="color: #7f8c8d; font-size: 12px;">
//             Server started at: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}
//           </p>
//         </div>
//       `
//     };

//     await transporter.sendMail(mailOptions);
//     console.log(`✅ Access code sent to controller: ${controller.email}`);
//   } catch (error) {
//     console.error('❌ Failed to send access code email:', error.message);
//     console.log('📋 Manual access code:', ACCESS_CODE);
//   }
// }

// // Middleware
// app.use(cors());
// app.use(express.json({ limit: '10mb' }));
// app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// // MongoDB connection
// const MONGODB_URI = 'mongodb+srv://annesha_db_user:yam5VRd5UBrAEoFg@cluster0.iy9hplh.mongodb.net/test?retryWrites=true&w=majority&appName=Cluster0';
// mongoose.connect(MONGODB_URI, {
//   useNewUrlParser: true,
//   useUnifiedTopology: true,
// })
// .then(() => {
//   console.log('✅ MongoDB connected successfully');
  
//   // Generate and send access code after DB connection
//   ACCESS_CODE = generateAccessCode();
//   console.log(`🔐 Access Code Generated: ${ACCESS_CODE}`);
  
//   // Send email (async, don't wait)
//   sendAccessCodeToController().catch(console.error);
// })
// .catch(err => console.error('❌ MongoDB connection error:', err));

// // Access Code Validation Endpoint
// app.post('/api/validate-access-code', (req, res) => {
//   const { code } = req.body;
  
//   if (!code) {
//     return res.status(400).json({ valid: false, message: 'Access code required' });
//   }
  
//   if (code === ACCESS_CODE) {
//     return res.json({ valid: true, message: 'Access granted' });
//   } else {
//     return res.status(401).json({ valid: false, message: 'Invalid access code' });
//   }
// });

// // Get Access Code Status (for debugging)
// app.get('/api/access-code-status', (req, res) => {
//   const Person = require('./models/Person');
  
//   Person.findOne({ role: 'controller' })
//     .then(controller => {
//       res.json({
//         exists: !!ACCESS_CODE,
//         sentTo: controller ? controller.email : 'Not found',
//         timestamp: new Date().toISOString()
//       });
//     })
//     .catch(err => {
//       res.status(500).json({ error: err.message });
//     });
// });

// // Routes - Combined from both projects
// app.use('/api/auth', require('./routes/auth'));
// app.use('/api/otp', require('./routes/otp'));
// app.use('/api/appointments', require('./routes/appointments'));
// // app.use('/api/couriers', require('./routes/couriers'));
// // app.use('/api/courier', require('./routes/courier')); // Visitor's single courier route
// app.use('/api/couriers', require('./routes/couriers')); // ONLY THIS LINE
// app.use('/api/notifications', require('./routes/notifications'));
// app.use('/api/meetings', require('./routes/meetings'));
// app.use('/api/calendar', require('./routes/calendar'));
// app.use('/api', require('./routes/api'));

// // Health check route
// app.get('/health', (req, res) => {
//   res.json({ 
//     status: 'OK', 
//     message: 'GatekeeperX Unified API is running',
//     timestamp: new Date().toISOString(),
//     version: '1.0.0',
//     accessCodeSystem: ACCESS_CODE ? 'Active' : 'Inactive'
//   });
// });

// // Error handling middleware
// app.use((err, req, res, next) => {
//   console.error('🚨 Error:', err.stack);
//   res.status(500).json({ 
//     error: 'Something went wrong!',
//     message: err.message 
//   });
// });

// // 404 handler
// app.use('*', (req, res) => {
//   res.status(404).json({ 
//     error: 'Route not found',
//     message: `The route ${req.originalUrl} does not exist on this server.` 
//   });
// });

// const PORT = process.env.PORT || 5050;

// app.listen(PORT, '0.0.0.0', () => {
//   console.log(`🚀 GatekeeperX Server running on port ${PORT}`);
//   console.log(`📍 Health check: http://localhost:${PORT}/health`);
//   console.log(`🔐 Access Code Endpoint: POST http://localhost:${PORT}/api/validate-access-code`);
//   console.log(`📧 Make sure EMAIL_USER and EMAIL_PASS are set in .env for access code emails`);
// });