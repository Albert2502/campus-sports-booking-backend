const bookingCancelService = require('../services/booking-cancel.service');
const bookingPaymentService = require('../services/booking-payment.service');
const bookingsService = require('../services/bookings.service');

async function createBooking(req, res) {
  res
    .status(201)
    .json(await bookingsService.createBooking(req.user, req.valid.body));
}

async function listBookings(req, res) {
  res.json(await bookingsService.listBookings(req.valid.query, req.user));
}

async function getBooking(req, res) {
  res.json(
    await bookingsService.getBooking(req.valid.params.bookingId, req.user),
  );
}

async function cancelBooking(req, res) {
  res.json(
    await bookingCancelService.cancelBooking(
      req.valid.params.bookingId,
      req.user,
      req.valid.body,
    ),
  );
}

async function payBooking(req, res) {
  res
    .status(201)
    .json(
      await bookingPaymentService.payBooking(
        req.valid.params.bookingId,
        req.user,
        req.valid.body,
      ),
    );
}

module.exports = {
  createBooking,
  listBookings,
  getBooking,
  cancelBooking,
  payBooking,
};
