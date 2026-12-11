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
     RETURNING id`,
    {
      replacements: { holdMinutes, slotId: options.slotId },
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
};
