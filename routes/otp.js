// C:\Users\Annesha Choudhury\GatekeeperX\backend\routes\otp.js


const express = require('express');
const mongoose = require('mongoose');
const nodemailer = require('nodemailer');
const crypto = require('crypto');

const router = express.Router();

// OTP Schema
const otpSchema = new mongoose.Schema({
  email: String,
  phone: String,
  otp: String,
  expiresAt: { 
    type: Date, 
    default: () => new Date(Date.now() + 10 * 60 * 1000), // 10 minutes
    index: { expires: 0 }
  }
}, { timestamps: true });

const OTP = mongoose.model('OTP', otpSchema);

// Email Config (REPLACE WITH YOUR CREDENTIALS)
const emailConfig = {
  host: 'smtp.gmail.com',
  port: 587,
  secure: false,
  auth: {
    user: 'vfshash@gmail.com',    // ← Your Gmail
    pass: 'bwvhlgwfmvydovfm'   // ← Your App Password
  }
};

// Generate OTP
const generateOTP = () => crypto.randomInt(100000, 999999).toString();

// Send OTP Email
const sendOTPEmail = async (email, otp, phone) => {
  try {
    const transporter = nodemailer.createTransport(emailConfig);
    
    await transporter.sendMail({
      from: emailConfig.auth.user,
      to: email,
      subject: 'Phone Verification OTP - Visitor Registration',
      html: `
        <div style="font-family: Arial, sans-serif; padding: 20px;">
          <h2 style="color: #333;">Phone Verification Required</h2>
          <p>You are registering with phone number: <strong>${phone}</strong></p>
          <div style="background: #f8f9fa; padding: 20px; border-radius: 8px; text-align: center; margin: 20px 0;">
            <h3 style="color: #0f172a;">Your Verification Code</h3>
            <div style="font-size: 32px; font-weight: bold; color: #8b5cf6; letter-spacing: 8px; margin: 15px 0;">
              ${otp}
            </div>
            <p style="color: #666;">This code expires in 10 minutes</p>
          </div>
        </div>
      `
    });
    console.log(`✅ OTP email sent to ${email}`);
    return true;
  } catch (error) {
    console.error('❌ Email error:', error);
    return false;
  }
};

// API to send OTP
router.post('/send-otp', async (req, res) => {
  try {
    const { email, phone } = req.body;

    if (!email || !phone) {
      return res.status(400).json({ error: 'Email and phone are required' });
    }

    const otp = generateOTP();

    // Clear existing OTPs and save new one
    await OTP.deleteMany({ email, phone });
    const otpRecord = new OTP({ email, phone, otp });
    await otpRecord.save();

    // Send email
    const emailSent = await sendOTPEmail(email, otp, phone);
    
    if (emailSent) {
      res.json({ 
        success: true, 
        message: 'OTP sent to your email',
        expiresIn: '10 minutes'
      });
    } else {
      await OTP.deleteOne({ _id: otpRecord._id });
      res.status(500).json({ error: 'Failed to send OTP email' });
    }

  } catch (error) {
    console.error('Error sending OTP:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Verify OTP
router.post('/verify-otp', async (req, res) => {
  try {
    const { email, phone, otp } = req.body;

    if (!email || !phone || !otp) {
      return res.status(400).json({ error: 'Email, phone and OTP are required' });
    }

    const otpRecord = await OTP.findOne({ email, phone, otp });

    if (!otpRecord) {
      return res.status(400).json({ error: 'Invalid OTP' });
    }

    if (otpRecord.expiresAt < new Date()) {
      await OTP.deleteOne({ _id: otpRecord._id });
      return res.status(400).json({ error: 'OTP has expired' });
    }

    // OTP is valid - delete it
    await OTP.deleteOne({ _id: otpRecord._id });

    res.json({ 
      success: true, 
      message: 'Phone number verified successfully',
      verified: true
    });

  } catch (error) {
    console.error('Error verifying OTP:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;