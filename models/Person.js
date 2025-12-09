// GatekeeperX/backend/models/Person.js

const mongoose = require('mongoose');

const personSchema = new mongoose.Schema({
  employee_id: String,
  name: String,
  email: String,
  phone: String,
  department: String,
  password: String,
  role: String,
  isController: {
    type: Boolean,
    default: false
  }
}, { 
  collection: 'employees',
  timestamps: true 
});

module.exports = mongoose.model('Person', personSchema);