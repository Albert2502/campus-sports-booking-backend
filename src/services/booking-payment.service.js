const env = require('../config/env');
const AppError = require('../errors/app-error');
const bookingsRepository = require('../repositories/bookings.repository');
const bookingsService = require('./bookings.service');
const paymentProcessor = require('./payment-processor');

const MINUTE_MS = 60 * 1000;

const NO_LONGER_ACTIVE = 'Rezervarea nu mai este activă.';

/**
 * What the booking's status allows: nothing to do (null), or the error to
 * answer with.
 * @param {{status: string}} booking
 * @return {?AppError}
 */
function statusError(booking) {
  if (['confirmed', 'checked_in'].includes(booking.status)) {
    return new AppError(409, 'ALREADY_PAID', 'Rezervarea este deja plătită.');
  }
  if (booking.status !== 'pending') {
    return new AppError(409, 'ALREADY_CANCELLED', NO_LONGER_ACTIVE);
  }
  return null;
}

/**
 * POST /bookings/{bookingId}/payments (CB-30): the captain pays the booking
 * through the simulated processor. The booking row stays locked, so two
 * payments cannot both succeed. A declined payment is kept and the booking
 * stays pending until its hold expires, so the captain can retry or cancel.
 * @param {number} bookingId
 * @param {{id: number}} user
 * @param {{method: string, providerToken: string}} input
 * @return {Promise<{payment: Object, booking: Object}>} a `PaymentResult`
 */
async function payBooking(bookingId, user, input) {
  // Errors thrown inside the transaction roll it back, so the ones that must
  // keep what was written (a released hold, a declined payment) are returned
  // from it and thrown after the commit.
  const outcome = await bookingsRepository.inTransaction(
    async (transaction) => {
      const booking = await bookingsRepository.lockBookingForPayment(
        bookingId,
        transaction,
      );
      if (!booking) {
        throw new AppError(404, 'NOT_FOUND', 'Rezervarea nu există.');
      }
      if (booking.captainId !== user.id) {
        throw new AppError(
          403,
          'FORBIDDEN',
          'Doar căpitanul poate plăti rezervarea.',
        );
      }
      const error = statusError(booking);
      if (error) {
        return { error };
      }
      const holdExpiresAt = new Date(
        booking.createdAt.getTime() + env.bookingHoldMinutes * MINUTE_MS,
      );
      if (holdExpiresAt <= new Date()) {
        // The hold job has not run yet; do what it would do.
        await bookingsRepository.releaseExpiredHolds(env.bookingHoldMinutes, {
          bookingId,
          transaction,
        });
        return {
          error: new AppError(409, 'ALREADY_CANCELLED', NO_LONGER_ACTIVE),
        };
      }
      // The amount is the server's, never the client's.
      const amount = Number(booking.price);
      const { accepted, providerRef } = await paymentProcessor.charge({
        amount,
        method: input.method,
        providerToken: input.providerToken,
      });
      await bookingsRepository.insertPayment(
        {
          userId: user.id,
          bookingId,
          amount,
          method: input.method,
          providerRef,
          status: accepted ? 'accepted' : 'declined',
        },
        transaction,
      );
      if (!accepted) {
        return { error: declinedError(holdExpiresAt) };
      }
      await bookingsRepository.confirm(bookingId, transaction);
      return { providerRef };
    },
  );
  if (outcome.error) {
    throw outcome.error;
  }
  // TODO(CB-31): the QR code and the confirmation email.
  const detail = await bookingsService.getBooking(bookingId, user);
  const payment = detail.payments.find(
    (item) => item.providerRef === outcome.providerRef,
  );
  return { payment, booking: detail };
}

/**
 * @param {Date} holdExpiresAt
 * @return {AppError}
 */
function declinedError(holdExpiresAt) {
  return new AppError(
    402,
    'PAYMENT_DECLINED',
    'Plata a fost refuzată. Poți încerca din nou sau poți anula rezervarea.',
    { holdExpiresAt },
  );
}

module.exports = {
  payBooking,
};
