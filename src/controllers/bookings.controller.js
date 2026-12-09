const bookingsService = require('../services/bookings.service');

async function createBooking(req, res) {
  res
    .status(201)
    .json(await bookingsService.createBooking(req.user, req.valid.body));
}

module.exports = {
  createBooking,
};
