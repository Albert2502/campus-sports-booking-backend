const express = require('express');

const bookingsController = require('../controllers/bookings.controller');
const { requireAuth } = require('../middleware/auth');
const validate = require('../middleware/validate');
const {
  bookingParams,
  cancelBookingBody,
  createBookingBody,
  listBookingsQuery,
} = require('../validation/booking');

const router = express.Router();

router.get(
  '/',
  requireAuth,
  validate(listBookingsQuery, 'query'),
  bookingsController.listBookings,
);
router.post(
  '/',
  requireAuth,
  validate(createBookingBody),
  bookingsController.createBooking,
);
router.get(
  '/:bookingId',
  requireAuth,
  validate(bookingParams, 'params'),
  bookingsController.getBooking,
);
router.post(
  '/:bookingId/cancel',
  requireAuth,
  validate(bookingParams, 'params'),
  validate(cancelBookingBody),
  bookingsController.cancelBooking,
);

module.exports = router;
