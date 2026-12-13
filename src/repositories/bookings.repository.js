const { QueryTypes } = require('sequelize');

const { sequelize } = require('../models');
const {
  SLOT_AVAILABILITY,
  SLOT_PRICE,
  WITHIN_OPENING_HOURS,
} = require('./slots.repository');

// A booking with its slot, captain and team, in the `Booking` shape's terms.
const SELECT_BOOKINGS = `
  SELECT b.id,
         b.status,
         b.total_places AS "totalPlaces",
         b.is_open_match AS "isOpenMatch",
         b.created_at AS "createdAt",
         b.confirmed_at AS "confirmedAt",
         b.cancelled_at AS "cancelledAt",
         b.cancel_reason AS "cancelReason",
         b.checked_in_at AS "checkedInAt",
         b.displaced_by AS "displacedBy",
         b.team_id AS "teamId",
         t.name AS "teamName",
         u.id AS "captainId",
         u.full_name AS "captainName",
         u.email AS "captainEmail",
         u.role AS "captainRole",
         s.id AS "slotId",
         s.facility_id AS "facilityId",
         f.name AS "facilityName",
         sp.name AS "sportName",
         s.starts_at AS "startsAt",
         s.ends_at AS "endsAt",
         s.auction_closes_at AS "auctionClosesAt",
         ${SLOT_PRICE} AS price,
         ${SLOT_AVAILABILITY} AS availability,
         (SELECT count(*)::int FROM booking_participants bp
          WHERE bp.booking_id = b.id AND bp.status = 'joined')
           AS "joinedPlaces"
  FROM bookings b
  JOIN time_slots s ON s.id = b.slot_id
  JOIN facilities f ON f.id = s.facility_id
  JOIN sports sp ON sp.id = f.sport_id
  JOIN users u ON u.id = b.captain_id
  LEFT JOIN teams t ON t.id = b.team_id`;

// The booking concerns user :involvedUserId: captain, or a player invited
// or joined.
const INVOLVES_USER = `(b.captain_id = :involvedUserId OR EXISTS (
  SELECT 1 FROM booking_participants p
  WHERE p.booking_id = b.id AND p.user_id = :involvedUserId
    AND p.status IN ('invited', 'joined')))`;

// Upcoming: not ended yet, the soonest first. Past: ended, the latest first.
const SCOPES = {
  upcoming: { where: 's.ends_at > now()', order: 's.starts_at ASC, b.id ASC' },
  past: { where: 's.ends_at <= now()', order: 's.starts_at DESC, b.id DESC' },
  all: { where: 'TRUE', order: 's.starts_at DESC, b.id DESC' },
};

/**
 * Runs `work` in one transaction.
 * @param {function(import('sequelize').Transaction): Promise<*>} work
 * @return {Promise<*>} what `work` returns
 */
function inTransaction(work) {
  return sequelize.transaction(work);
}

/**
 * Locks the user's row until the end of the transaction, so two bookings of
 * the same user cannot both pass the monthly limit.
 * @param {number} userId
 * @param {import('sequelize').Transaction} transaction
 * @return {Promise<?Object>} id, role, status, blockedUntil, and the fine of
 *     the latest active sanction
 */
async function lockUser(userId, transaction) {
  const [user] = await sequelize.query(
    `SELECT u.id, u.role, u.status, u.blocked_until AS "blockedUntil",
            (SELECT sa.fine_amount FROM sanctions sa
             WHERE sa.user_id = u.id AND sa.lifted_at IS NULL
               AND (sa.ends_at IS NULL OR sa.ends_at > now())
             ORDER BY sa.starts_at DESC, sa.id DESC
             LIMIT 1) AS "fineAmount"
     FROM users u
     WHERE u.id = :userId
     FOR UPDATE OF u`,
    { replacements: { userId }, type: QueryTypes.SELECT, transaction },
  );
  return user ?? null;
}

/**
 * Locks the slot's row until the end of the transaction, so two bookings of
 * the same slot are checked one after the other. The lock has its own
 * statement: under READ COMMITTED the next statements then see the bookings
 * committed while this one waited, which the subqueries of a single
 * SELECT ... FOR UPDATE would not see.
 * @param {number} slotId
 * @param {import('sequelize').Transaction} transaction
 * @return {Promise<void>}
 */
async function lockSlot(slotId, transaction) {
  await sequelize.query(
    'SELECT 1 FROM time_slots WHERE id = :slotId FOR UPDATE',
    {
      replacements: { slotId },
      transaction,
    },
  );
}

/**
 * Marks `released` the pending bookings whose hold has expired (CB-22);
 * confirmed bookings are never touched.
 * @param {number} holdMinutes
 * @param {{slotId: (number|undefined),
 *     transaction: (import('sequelize').Transaction|undefined)}=} options
 *     `slotId` limits the release to one slot
 * @return {Promise<number>} how many bookings were released
 */
async function releaseExpiredHolds(holdMinutes, options = {}) {
  const [rows] = await sequelize.query(
    `UPDATE bookings SET status = 'released'
     WHERE status = 'pending'
       AND created_at <= now() - make_interval(mins => :holdMinutes)
       ${options.slotId === undefined ? '' : 'AND slot_id = :slotId'}
       ${options.bookingId === undefined ? '' : 'AND id = :bookingId'}
     RETURNING id`,
    {
      replacements: {
        holdMinutes,
        slotId: options.slotId,
        bookingId: options.bookingId,
      },
      transaction: options.transaction,
    },
  );
  return rows.length;
}

/**
 * What a booking needs to know about the slot.
 * @param {number} slotId
 * @param {string} timeZone for the opening hours
 * @param {import('sequelize').Transaction} transaction
 * @return {Promise<?Object>}
 */
async function findSlotForBooking(slotId, timeZone, transaction) {
  const [slot] = await sequelize.query(
    `SELECT s.id,
            s.starts_at AS "startsAt",
            s.auction_closes_at AS "auctionClosesAt",
            f.status AS "facilityStatus",
            f.sport_id AS "sportId",
            f.capacity,
            ${SLOT_PRICE} AS price,
            ${SLOT_AVAILABILITY} AS availability,
            ${WITHIN_OPENING_HOURS} AS "withinOpeningHours"
     FROM time_slots s
     JOIN facilities f ON f.id = s.facility_id
     WHERE s.id = :slotId`,
    {
      replacements: { slotId, tz: timeZone },
      type: QueryTypes.SELECT,
      transaction,
    },
  );
  return slot ?? null;
}

/**
 * The user's bookings that count for the monthly limit (v_monthly_bookings)
 * in the local month of `startsAt`.
 * @param {number} userId
 * @param {Date} startsAt
 * @param {import('sequelize').Transaction} transaction
 * @return {Promise<number>}
 */
async function countInMonthOf(userId, startsAt, transaction) {
  const [row] = await sequelize.query(
    `SELECT coalesce(sum(bookings_count), 0)::int AS total
     FROM v_monthly_bookings
     WHERE user_id = :userId
       AND month = date_trunc('month', CAST(:startsAt AS timestamptz))`,
    {
      replacements: { userId, startsAt },
      type: QueryTypes.SELECT,
      transaction,
    },
  );
  return row.total;
}

/**
 * The team and whether the user captains it or is one of its members.
 * @param {number} teamId
 * @param {number} userId
 * @param {import('sequelize').Transaction} transaction
 * @return {Promise<?{sportId: number, isMember: boolean}>}
 */
async function findTeamFor(teamId, userId, transaction) {
  const [team] = await sequelize.query(
    `SELECT t.sport_id AS "sportId",
            (t.captain_id = :userId OR EXISTS (
              SELECT 1 FROM team_members m
              WHERE m.team_id = t.id AND m.user_id = :userId)) AS "isMember"
     FROM teams t
     WHERE t.id = :teamId`,
    {
      replacements: { teamId, userId },
      type: QueryTypes.SELECT,
      transaction,
    },
  );
  return team ?? null;
}

/**
 * Inserts the booking and its captain as the first joined player.
 * @param {{slotId: number, teamId: ?number, captainId: number,
 *     status: string, totalPlaces: number, isOpenMatch: boolean}} fields
 * @param {import('sequelize').Transaction} transaction
 * @return {Promise<number>} the new booking's id
 */
async function create(fields, transaction) {
  const [[{ id }]] = await sequelize.query(
    `INSERT INTO bookings (slot_id, team_id, captain_id, status, total_places,
                           is_open_match, confirmed_at)
     VALUES (:slotId, :teamId, :captainId, :status, :totalPlaces,
             :isOpenMatch,
             CASE WHEN :status = 'confirmed' THEN now() END)
     RETURNING id`,
    { replacements: fields, transaction },
  );
  await sequelize.query(
    `INSERT INTO booking_participants (booking_id, user_id, status, joined_at)
     VALUES (:id, :captainId, 'joined', now())`,
    { replacements: { id, captainId: fields.captainId }, transaction },
  );
  return id;
}

/**
 * @param {number} id
 * @return {Promise<?Object>} a row of SELECT_BOOKINGS
 */
async function findById(id) {
  const [row] = await sequelize.query(`${SELECT_BOOKINGS} WHERE b.id = :id`, {
    replacements: { id },
    type: QueryTypes.SELECT,
  });
  return row ?? null;
}

/**
 * One page of bookings for GET /bookings.
 * @param {{scope: string, involvedUserId: (number|undefined),
 *     status: (string|undefined), facilityId: (number|undefined)}} filter
 * @param {{page: number, pageSize: number}} page
 * @return {Promise<{rows: Array<Object>, total: number}>}
 */
async function listPage(filter, { page, pageSize }) {
  const scope = SCOPES[filter.scope];
  const conditions = [scope.where];
  const replacements = {};
  if (filter.involvedUserId !== undefined) {
    conditions.push(INVOLVES_USER);
    replacements.involvedUserId = filter.involvedUserId;
  }
  if (filter.status !== undefined) {
    conditions.push('b.status = :status');
    replacements.status = filter.status;
  }
  if (filter.facilityId !== undefined) {
    conditions.push('s.facility_id = :facilityId');
    replacements.facilityId = filter.facilityId;
  }
  const where = conditions.join(' AND ');
  const [{ total }] = await sequelize.query(
    `SELECT count(*)::int AS total
     FROM bookings b JOIN time_slots s ON s.id = b.slot_id
     WHERE ${where}`,
    { replacements, type: QueryTypes.SELECT },
  );
  const rows = await sequelize.query(
    `${SELECT_BOOKINGS}
     WHERE ${where}
     ORDER BY ${scope.order}
     LIMIT :limit OFFSET :offset`,
    {
      replacements: {
        ...replacements,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      },
      type: QueryTypes.SELECT,
    },
  );
  return { rows, total };
}

/**
 * The players of a booking, the captain first, then by name.
 * @param {number} bookingId
 * @return {Promise<Array<Object>>}
 */
function findParticipants(bookingId) {
  return sequelize.query(
    `SELECT u.id, u.full_name AS "fullName", u.email, u.role,
            p.status, p.invited_at AS "invitedAt", p.joined_at AS "joinedAt",
            (u.id = b.captain_id) AS "isCaptain"
     FROM booking_participants p
     JOIN users u ON u.id = p.user_id
     JOIN bookings b ON b.id = p.booking_id
     WHERE p.booking_id = :bookingId
     ORDER BY (u.id = b.captain_id) DESC, u.full_name, u.id`,
    { replacements: { bookingId }, type: QueryTypes.SELECT },
  );
}

/**
 * The payments of a booking, oldest first.
 * @param {number} bookingId
 * @return {Promise<Array<Object>>}
 */
function findPayments(bookingId) {
  return sequelize.query(
    `SELECT pa.id, pa.user_id AS "userId", pa.booking_id AS "bookingId",
            pa.sanction_id AS "sanctionId", pa.amount, pa.method, pa.status,
            pa.provider_ref AS "providerRef", pa.created_at AS "createdAt",
            pa.refunded_at AS "refundedAt",
            (pa.user_id = b.captain_id) AS "byCaptain"
     FROM payments pa
     JOIN bookings b ON b.id = pa.booking_id
     WHERE pa.booking_id = :bookingId
     ORDER BY pa.created_at, pa.id`,
    { replacements: { bookingId }, type: QueryTypes.SELECT },
  );
}

/**
 * Locks the booking's row until the end of the transaction, then reads what
 * a cancellation checks. The lock has its own statement for the same reason
 * as in lockSlot: the payments are read after the wait.
 * @param {number} id
 * @param {import('sequelize').Transaction} transaction
 * @return {Promise<?{captainId: number, status: string, startsAt: Date,
 *     isPaid: boolean}>}
 */
async function lockBooking(id, transaction) {
  await sequelize.query('SELECT 1 FROM bookings WHERE id = :id FOR UPDATE', {
    replacements: { id },
    transaction,
  });
  const [booking] = await sequelize.query(
    `SELECT b.captain_id AS "captainId", b.status,
            s.starts_at AS "startsAt",
            EXISTS (SELECT 1 FROM payments pa
                    WHERE pa.booking_id = b.id AND pa.status = 'accepted')
              AS "isPaid"
     FROM bookings b
     JOIN time_slots s ON s.id = b.slot_id
     WHERE b.id = :id`,
    { replacements: { id }, type: QueryTypes.SELECT, transaction },
  );
  return booking ?? null;
}

/**
 * @param {number} id
 * @param {{cancelledBy: number, reason: ?string}} fields
 * @param {import('sequelize').Transaction} transaction
 * @return {Promise<void>}
 */
async function cancel(id, { cancelledBy, reason }, transaction) {
  await sequelize.query(
    `UPDATE bookings
     SET status = 'cancelled', cancelled_at = now(),
         cancelled_by = :cancelledBy, cancel_reason = :reason
     WHERE id = :id`,
    { replacements: { id, cancelledBy, reason }, transaction },
  );
}

/**
 * Locks the booking's row until the end of the transaction, then reads what
 * a payment checks (the lock has its own statement, as in lockBooking).
 * @param {number} id
 * @param {import('sequelize').Transaction} transaction
 * @return {Promise<?{captainId: number, status: string, createdAt: Date,
 *     price: string}>}
 */
async function lockBookingForPayment(id, transaction) {
  await sequelize.query('SELECT 1 FROM bookings WHERE id = :id FOR UPDATE', {
    replacements: { id },
    transaction,
  });
  const [booking] = await sequelize.query(
    `SELECT b.captain_id AS "captainId", b.status,
            b.created_at AS "createdAt", ${SLOT_PRICE} AS price
     FROM bookings b
     JOIN time_slots s ON s.id = b.slot_id
     JOIN facilities f ON f.id = s.facility_id
     WHERE b.id = :id`,
    { replacements: { id }, type: QueryTypes.SELECT, transaction },
  );
  return booking ?? null;
}

/**
 * @param {{userId: number, bookingId: number, amount: number,
 *     method: string, providerRef: string, status: string}} fields
 * @param {import('sequelize').Transaction} transaction
 * @return {Promise<void>}
 */
async function insertPayment(fields, transaction) {
  await sequelize.query(
    `INSERT INTO payments (user_id, booking_id, amount, method, provider_ref,
                           status)
     VALUES (:userId, :bookingId, :amount, :method, :providerRef, :status)`,
    { replacements: fields, transaction },
  );
}

/**
 * @param {number} id
 * @param {import('sequelize').Transaction} transaction
 * @return {Promise<void>}
 */
async function confirm(id, transaction) {
  await sequelize.query(
    `UPDATE bookings SET status = 'confirmed', confirmed_at = now()
     WHERE id = :id`,
    { replacements: { id }, transaction },
  );
}

/**
 * Marks the booking's accepted payments as refunded.
 * @param {number} bookingId
 * @param {import('sequelize').Transaction} transaction
 * @return {Promise<void>}
 */
async function refundPayments(bookingId, transaction) {
  await sequelize.query(
    `UPDATE payments SET status = 'refunded', refunded_at = now()
     WHERE booking_id = :bookingId AND status = 'accepted'`,
    { replacements: { bookingId }, transaction },
  );
}

module.exports = {
  inTransaction,
  lockUser,
  lockSlot,
  releaseExpiredHolds,
  findSlotForBooking,
  countInMonthOf,
  findTeamFor,
  create,
  findById,
  listPage,
  findParticipants,
  findPayments,
  lockBooking,
  lockBookingForPayment,
  insertPayment,
  confirm,
  cancel,
  refundPayments,
};
