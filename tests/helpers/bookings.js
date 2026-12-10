const { sequelize } = require('../../src/models');

/**
 * Inserts a one-hour slot and a booking of it.
 * @param {{facilityId: number, minutesFromNow: number, captainId: number,
 *     status: (string|undefined), players: (Object<number, string>|undefined)}}
 *     options `players`: participant status by user id, besides the captain
 * @return {Promise<{id: number, slotId: number}>} the booking and its slot
 */
async function insertBooking({
  facilityId,
  minutesFromNow,
  captainId,
  status = 'confirmed',
  players = {},
}) {
  const [[booking]] = await sequelize.query(
    `WITH slot AS (
       INSERT INTO time_slots (facility_id, starts_at, ends_at)
       VALUES (:facilityId, now() + make_interval(mins => :minutesFromNow),
               now() + make_interval(mins => :minutesFromNow + 60))
       RETURNING id)
     INSERT INTO bookings (slot_id, captain_id, status, total_places)
     SELECT id, :captainId, :status, 10 FROM slot
     RETURNING id, slot_id AS "slotId"`,
    { replacements: { facilityId, minutesFromNow, captainId, status } },
  );
  const participants = { [captainId]: 'joined', ...players };
  for (const [userId, playerStatus] of Object.entries(participants)) {
    await sequelize.query(
      `INSERT INTO booking_participants (booking_id, user_id, status)
       VALUES (:bookingId, :userId, :playerStatus)`,
      { replacements: { bookingId: booking.id, userId, playerStatus } },
    );
  }
  return booking;
}

/** Inserts an accepted payment of a booking. */
async function insertPayment(bookingId, userId, amount) {
  await sequelize.query(
    `INSERT INTO payments (user_id, booking_id, amount, method, status)
     VALUES (:userId, :bookingId, :amount, 'card', 'accepted')`,
    { replacements: { bookingId, userId, amount } },
  );
}

/** The columns a cancellation writes. */
async function cancellationOf(bookingId) {
  const [[row]] = await sequelize.query(
    `SELECT status, cancelled_by AS "cancelledBy",
            cancel_reason AS "cancelReason"
     FROM bookings WHERE id = :bookingId`,
    { replacements: { bookingId } },
  );
  return row;
}

/**
 * The cancellation emails recorded for a booking. They are sent after the
 * response, so this waits until there are `count`.
 * @return {Promise<Array<{userId: number, type: string, subject: string}>>}
 */
async function notificationsOf(bookingId, count) {
  let rows = [];
  for (let i = 0; i < 100; i += 1) {
    [rows] = await sequelize.query(
      `SELECT user_id AS "userId", type, subject FROM notifications
       WHERE booking_id = :bookingId AND type = 'booking_cancelled'
       ORDER BY user_id`,
      { replacements: { bookingId } },
    );
    if (rows.length >= count) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return rows;
}

module.exports = {
  insertBooking,
  insertPayment,
  cancellationOf,
  notificationsOf,
};
