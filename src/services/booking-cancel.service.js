const env = require('../config/env');
const AppError = require('../errors/app-error');
const fieldError = require('../errors/field-error');
const bookingsRepository = require('../repositories/bookings.repository');
const rulesRepository = require('../repositories/rules.repository');
const bookingsService = require('./bookings.service');
const notificationsService = require('./notifications.service');

const HOUR_MS = 60 * 60 * 1000;

const romanianDateTime = new Intl.DateTimeFormat('ro-RO', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: env.timeZone,
});

/**
 * 409 ALREADY_CANCELLED when the booking no longer holds its slot because it
 * was cancelled, or released unpaid.
 * @param {{status: string}} booking
 */
function checkNotCancelled(booking) {
  if (booking.status === 'cancelled') {
    throw new AppError(
      409,
      'ALREADY_CANCELLED',
      'Rezervarea este deja anulată.',
    );
  }
  if (booking.status === 'released') {
    throw new AppError(
      409,
      'ALREADY_CANCELLED',
      'Rezervarea a expirat fără plată, deci nu mai e nimic de anulat.',
    );
  }
}

/**
 * 422 CANCEL_WINDOW_PASSED unless the captain can still cancel for free: an
 * unpaid booking, at least `freeCancelHours` before its start.
 * @param {{status: string, startsAt: Date, isPaid: boolean}} booking
 * @param {import('sequelize').Model} rules
 */
function checkFreeCancellation(booking, rules) {
  if (booking.isPaid) {
    throw new AppError(
      422,
      'CANCEL_WINDOW_PASSED',
      'O rezervare plătită poate fi anulată doar de administrator.',
    );
  }
  const freeCancelUntil = new Date(
    booking.startsAt.getTime() - rules.freeCancelHours * HOUR_MS,
  );
  // checked_in and no_show: the game has come, whatever the slot's hour.
  const isOpen = ['pending', 'confirmed'].includes(booking.status);
  if (!isOpen || new Date() > freeCancelUntil) {
    throw new AppError(
      422,
      'CANCEL_WINDOW_PASSED',
      `Rezervarea se putea anula gratuit până la ${romanianDateTime.format(freeCancelUntil)}.`,
      { freeCancelUntil },
    );
  }
}

/**
 * POST /bookings/{bookingId}/cancel: the captain's free cancellation
 * (CB-24), or the admin's, of any booking at any time, with a reason and
 * the accepted payments refunded (CB-37). The others are told by email.
 * @param {number} bookingId
 * @param {{id: number, role: string}} user
 * @param {{reason: (string|undefined)}} input
 * @return {Promise<Object>} the cancelled booking, as `BookingDetail`
 */
async function cancelBooking(bookingId, user, input) {
  const isAdmin = user.role === 'admin';
  const reason = input.reason || null;
  if (isAdmin && reason === null) {
    throw fieldError('reason', 'Scrie motivul anulării.');
  }
  const rules = await rulesRepository.getRules();
  await bookingsRepository.inTransaction(async (transaction) => {
    const booking = await bookingsRepository.lockBooking(
      bookingId,
      transaction,
    );
    if (!booking) {
      throw new AppError(404, 'NOT_FOUND', 'Rezervarea nu există.');
    }
    if (!isAdmin && booking.captainId !== user.id) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Doar căpitanul poate anula rezervarea.',
      );
    }
    checkNotCancelled(booking);
    if (!isAdmin) {
      checkFreeCancellation(booking, rules);
    }
    await bookingsRepository.cancel(
      bookingId,
      { cancelledBy: user.id, reason },
      transaction,
    );
    if (isAdmin) {
      // TODO(CB-29): also ask the payment provider for the refund; until
      // then no real money is charged, so there is none to send back.
      await bookingsRepository.refundPayments(bookingId, transaction);
    }
  });
  const booking = await bookingsService.getBooking(bookingId, user);
  // Not awaited: the cancellation does not wait for the mail server.
  notificationsService.bookingCancelled(booking, user);
  return booking;
}

module.exports = {
  cancelBooking,
};
