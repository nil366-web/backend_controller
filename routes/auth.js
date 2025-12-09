// C:\Users\Annesha Choudhury\viii\backend\routes\auth.js

const express = require('express');
const crypto = require('crypto');
const Person = require('../models/Person');

const router = express.Router();

// Generate access code (6-character alphanumeric)
const generateAccessCode = () => {
  return crypto.randomBytes(3).toString('hex').toUpperCase();
};

// Store controller access code (in production, use database)
let controllerAccessCode = generateAccessCode();
console.log(`🔐 Initial Controller Access Code: ${controllerAccessCode}`);

// ========== CONTROLLER AUTHENTICATION ROUTES ==========

// API to get or regenerate controller access code - people collection (controller role)
router.get('/controller/access-code', async (req, res) => {
  try {
    const controller = await Person.findOne({ role: "controller" });
    if (!controller) {
      return res.status(404).json({ error: 'Controller not found' });
    }
    
    res.json({ 
      accessCode: controllerAccessCode,
      employeeId: controller.employee_id,
      name: controller.name
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// API to verify controller access (QR code or manual code) - people collection + in-memory access code
router.post('/controller/verify', async (req, res) => {
  try {
    const { accessCode, employeeId } = req.body;
    
    // Check if access code matches
    if (accessCode !== controllerAccessCode) {
      return res.status(401).json({ error: 'Invalid access code' });
    }
    
    // Verify employee exists and is controller
    const controller = await Person.findOne({ 
      employee_id: employeeId,
      role: "controller"  
    });
    
    if (!controller) {
      return res.status(401).json({ error: 'Unauthorized employee' });
    }
    
    res.json({ 
      success: true, 
      message: 'Controller access granted',
      controller: {
        name: controller.name,
        employeeId: controller.employee_id,
        email: controller.email
      }
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// API to regenerate access code (for security) - In-memory (security refresh)
router.post('/controller/regenerate-code', async (req, res) => {
  try {
    controllerAccessCode = generateAccessCode();
    console.log(`🔄 New Controller Access Code: ${controllerAccessCode}`);
    
    res.json({ 
      success: true, 
      accessCode: controllerAccessCode,
      message: 'Access code regenerated'
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;