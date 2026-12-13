const express = require('express');

const bookingsController = require('../controllers/bookings.controller');
const { requireAuth } = require('../middleware/auth');
const validate = require('../middleware/validate');
const {
  bookingParams,
  cancelBookingBody,
  createBookingBody,
  listBookingsQuery,
  paymentBody,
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
router.post(
  '/:bookingId/payments',
  requireAuth,
  validate(bookingParams, 'params'),
  validate(paymentBody),
  bookingsController.payBooking,
);

module.exports = router;
