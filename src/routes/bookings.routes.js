const express = require('express');

const bookingsController = require('../controllers/bookings.controller');
const { requireAuth } = require('../middleware/auth');
const validate = require('../middleware/validate');
const { createBookingBody } = require('../validation/booking');

const router = express.Router();

router.post(
  '/',
  requireAuth,
  validate(createBookingBody),
  bookingsController.createBooking,
);

module.exports = router;
