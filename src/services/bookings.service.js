const env = require('../config/env');
const AppError = require('../errors/app-error');
const fieldError = require('../errors/field-error');
const bookingsRepository = require('../repositories/bookings.repository');
const facilitiesRepository = require('../repositories/facilities.repository');
const rulesRepository = require('../repositories/rules.repository');
const { toFacility } = require('./facilities.service');
const { monthlyLimitFor } = require('./rules.service');

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

// Statuses that still hold the slot and can be cancelled.
const OPEN_STATUSES = ['pending', 'confirmed'];

const romanianDate = new Intl.DateTimeFormat('ro-RO', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: env.timeZone,
});

/**
 * The `Booking` shape from openapi.yaml.
 * @param {Object} row from bookingsRepository (SELECT_BOOKINGS)
 * @param {import('sequelize').Model} rules the booking_rules row
 * @return {Object}
 */
function toBooking(row, rules) {
  const isOpen = OPEN_STATUSES.includes(row.status);
  return {
    id: row.id,
    slot: {
      id: row.slotId,
      facilityId: row.facilityId,
      facilityName: row.facilityName,
      sportName: row.sportName,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      availability: row.availability,
      // NUMERIC comes back from pg as a string.
      price: Number(row.price),
      auctionClosesAt: row.auctionClosesAt,
    },
    captain: {
      id: row.captainId,
      fullName: row.captainName,
      email: row.captainEmail,
      role: row.captainRole,
    },
    teamId: row.teamId,
    teamName: row.teamName,
    status: row.status,
    totalPlaces: row.totalPlaces,
    joinedPlaces: row.joinedPlaces,
    isOpenMatch: row.isOpenMatch,
    amountDue: Number(row.price),
    holdExpiresAt:
      row.status === 'pending'
        ? new Date(row.createdAt.getTime() + env.bookingHoldMinutes * MINUTE_MS)
        : null,
    freeCancelUntil: isOpen
      ? new Date(row.startsAt.getTime() - rules.freeCancelHours * HOUR_MS)
      : null,
    createdAt: row.createdAt,
    confirmedAt: row.confirmedAt,
    cancelledAt: row.cancelledAt,
    cancelReason: row.cancelReason,
    checkedInAt: row.checkedInAt,
  };
}

/**
 * Blocked, unless the block has already ended: no job reopens accounts yet,
 * so a past `blocked_until` must not keep the user from booking.
 * @param {{status: string, blockedUntil: ?Date}} account
 * @return {boolean}
 */
function isBlocked(account) {
  return (
    account.status === 'blocked' &&
    (account.blockedUntil === null || account.blockedUntil > new Date())
  );
}

/**
 * 403 ACCOUNT_BLOCKED with the end of the block and the fine, as in the
 * Forbidden example of openapi.yaml.
 * @param {{blockedUntil: ?Date, fineAmount: ?string}} account
 * @return {AppError}
 */
function blockedError(account) {
  const message =
    account.blockedUntil === null
      ? 'Contul este blocat.'
      : `Contul este blocat până la ${romanianDate.format(account.blockedUntil)}.`;
  return new AppError(403, 'ACCOUNT_BLOCKED', message, {
    blockedUntil: account.blockedUntil,
    fineAmount: account.fineAmount === null ? null : Number(account.fineAmount),
  });
}

/**
 * Checks the slot (DESIGN §3, §5 "Decided during implementation", 11).
 * @param {?Object} slot from bookingsRepository.lockSlot
 * @param {{role: string}} user
 * @return {Object} the slot
 */
function checkSlotExists(slot, user) {
  const hidden =
    !slot ||
    (slot.facilityStatus === 'inactive' && user.role !== 'admin') ||
    (!slot.withinOpeningHours && user.role === 'student');
  if (hidden) {
    throw new AppError(404, 'NOT_FOUND', 'Intervalul nu există.');
  }
  return slot;
}

/**
 * 422 MONTHLY_LIMIT_REACHED when the user already has as many bookings in
 * the slot's month as the limit allows.
 * @param {{id: number, role: string}} user
 * @param {Object} slot
 * @param {import('sequelize').Model} rules
 * @param {import('sequelize').Transaction} transaction
 */
async function checkMonthlyLimit(user, slot, rules, transaction) {
  const limit = monthlyLimitFor(user.role, rules);
  if (limit === null) {
    return;
  }
  const count = await bookingsRepository.countInMonthOf(
    user.id,
    slot.startsAt,
    transaction,
  );
  if (count < limit) {
    return;
  }
  const auctionAvailable =
    slot.auctionClosesAt !== null && slot.auctionClosesAt > new Date();
  throw new AppError(
    422,
    'MONTHLY_LIMIT_REACHED',
    limit === 1
      ? 'Ai atins limita de o rezervare pe lună.'
      : `Ai atins limita de ${limit} rezervări pe lună.`,
    {
      auctionAvailable,
      auctionClosesAt: auctionAvailable ? slot.auctionClosesAt : null,
    },
  );
}

/**
 * 409 FACILITY_CLOSED, 422 SLOT_IN_PAST or 409 SLOT_TAKEN.
 * @param {Object} slot
 */
function checkSlotBookable(slot) {
  if (slot.facilityStatus !== 'active' || slot.availability === 'closed') {
    throw new AppError(
      409,
      'FACILITY_CLOSED',
      'Facilitatea este închisă în acest interval.',
    );
  }
  if (slot.startsAt <= new Date()) {
    throw new AppError(422, 'SLOT_IN_PAST', 'Intervalul a început deja.');
  }
  if (slot.availability === 'occupied') {
    throw new AppError(
      409,
      'SLOT_TAKEN',
      'Intervalul a fost rezervat între timp. Alege alt interval.',
    );
  }
}

/**
 * The team must exist, have the user as captain or member, and play the
 * facility's sport.
 * @param {number} teamId
 * @param {{id: number}} user
 * @param {Object} slot
 * @param {import('sequelize').Transaction} transaction
 */
async function checkTeam(teamId, user, slot, transaction) {
  const team = await bookingsRepository.findTeamFor(
    teamId,
    user.id,
    transaction,
  );
  if (!team) {
    throw new AppError(404, 'NOT_FOUND', 'Echipa nu există.');
  }
  if (!team.isMember) {
    throw new AppError(403, 'FORBIDDEN', 'Nu faci parte din această echipă.');
  }
  if (team.sportId !== slot.sportId) {
    throw new AppError(
      422,
      'SPORT_MISMATCH',
      'Echipa joacă alt sport decât cel al facilității.',
    );
  }
}

/**
 * GET-shaped view of one booking.
 * @param {number} id
 * @return {Promise<Object>} the `Booking`
 */
async function bookingView(id) {
  const [row, rules] = await Promise.all([
    bookingsRepository.findById(id),
    rulesRepository.getRules(),
  ]);
  return toBooking(row, rules);
}

/**
 * POST /bookings (CB-21): all the checks and the insert in one transaction,
 * with the user's and the slot's rows locked.
 * @param {{id: number, role: string}} user
 * @param {{slotId: number, teamId: (?number|undefined),
 *     totalPlaces: (number|undefined), isOpenMatch: boolean}} input
 * @return {Promise<Object>} the new `Booking`
 */
async function createBooking(user, input) {
  const rules = await rulesRepository.getRules();
  const id = await bookingsRepository.inTransaction(async (transaction) => {
    const account = await bookingsRepository.lockUser(user.id, transaction);
    if (!account) {
      throw new AppError(401, 'UNAUTHORIZED', 'Contul nu mai există.');
    }
    if (isBlocked(account)) {
      throw blockedError(account);
    }
    await bookingsRepository.lockSlot(input.slotId, transaction);
    // A hold that expired since the job's last run must not keep the slot.
    await bookingsRepository.releaseExpiredHolds(env.bookingHoldMinutes, {
      slotId: input.slotId,
      transaction,
    });
    const slot = checkSlotExists(
      await bookingsRepository.findSlotForBooking(
        input.slotId,
        env.timeZone,
        transaction,
      ),
      user,
    );
    await checkMonthlyLimit(user, slot, rules, transaction);
    checkSlotBookable(slot);
    const teamId = input.teamId ?? null;
    if (teamId !== null) {
      await checkTeam(teamId, user, slot, transaction);
    }
    const totalPlaces = input.totalPlaces ?? slot.capacity;
    if (totalPlaces > slot.capacity) {
      throw fieldError(
        'totalPlaces',
        `Facilitatea are cel mult ${slot.capacity} locuri.`,
      );
    }
    return bookingsRepository.create(
      {
        slotId: slot.id,
        teamId,
        captainId: user.id,
        // Free slots need no payment (DESIGN §3).
        status: Number(slot.price) > 0 ? 'pending' : 'confirmed',
        totalPlaces,
        isOpenMatch: input.isOpenMatch,
      },
      transaction,
    );
  });
  // TODO(CB-31): a confirmed booking gets its QR code and email there.
  return bookingView(id);
}

/**
 * GET /bookings (CB-23): the user's bookings, as captain or as an invited or
 * joined player; the admin sees all of them, or those of `userId`.
 * @param {{scope: string, status: (string|undefined),
 *     userId: (number|undefined), facilityId: (number|undefined),
 *     page: number, pageSize: number}} query
 * @param {{id: number, role: string}} user
 * @return {Promise<{items: Array<Object>, meta: Object}>} a `BookingPage`
 */
async function listBookings(query, user) {
  const isAdmin = user.role === 'admin';
  if (query.userId !== undefined && !isAdmin) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Doar administratorul poate vedea rezervările altui utilizator.',
    );
  }
  const { page, pageSize } = query;
  const [rules, { rows, total }] = await Promise.all([
    rulesRepository.getRules(),
    bookingsRepository.listPage(
      {
        scope: query.scope,
        involvedUserId: isAdmin ? query.userId : user.id,
        status: query.status,
        facilityId: query.facilityId,
      },
      { page, pageSize },
    ),
  ]);
  return {
    items: rows.map((row) => toBooking(row, rules)),
    meta: { page, pageSize, total },
  };
}

/**
 * The `Payment` shape from openapi.yaml.
 * @param {Object} row from bookingsRepository.findPayments
 * @return {Object}
 */
function toPayment(row) {
  return {
    id: row.id,
    userId: row.userId,
    bookingId: row.bookingId,
    sanctionId: row.sanctionId,
    // The captain pays the booking; anyone else pays a place in it.
    purpose: row.byCaptain ? 'booking' : 'open_match_place',
    // NUMERIC comes back from pg as a string.
    amount: Number(row.amount),
    method: row.method,
    status: row.status,
    providerRef: row.providerRef,
    createdAt: row.createdAt,
    refundedAt: row.refundedAt,
  };
}

/**
 * GET /bookings/{bookingId} (CB-23): for the admin, the captain and the
 * invited or joined players. Only the admin and the captain see every
 * payment; a player sees their own.
 * @param {number} bookingId
 * @param {{id: number, role: string}} user
 * @return {Promise<Object>} the `BookingDetail`
 */
async function getBooking(bookingId, user) {
  const row = await bookingsRepository.findById(bookingId);
  if (!row) {
    throw new AppError(404, 'NOT_FOUND', 'Rezervarea nu există.');
  }
  const participants = await bookingsRepository.findParticipants(bookingId);
  const isAdmin = user.role === 'admin';
  const isCaptain = row.captainId === user.id;
  const isPlayer = participants.some(
    (participant) =>
      participant.id === user.id &&
      ['invited', 'joined'].includes(participant.status),
  );
  if (!isAdmin && !isCaptain && !isPlayer) {
    throw new AppError(403, 'FORBIDDEN', 'Nu ai acces la această rezervare.');
  }
  const [rules, facility, payments] = await Promise.all([
    rulesRepository.getRules(),
    facilitiesRepository.findById(row.facilityId),
    bookingsRepository.findPayments(bookingId),
  ]);
  return {
    ...toBooking(row, rules),
    facility: toFacility(facility),
    participants: participants.map((participant) => ({
      user: {
        id: participant.id,
        fullName: participant.fullName,
        email: participant.email,
        role: participant.role,
      },
      status: participant.status,
      isCaptain: participant.isCaptain,
      invitedAt: participant.invitedAt,
      joinedAt: participant.joinedAt,
    })),
    payments: payments
      .filter((payment) => isAdmin || isCaptain || payment.userId === user.id)
      .map(toPayment),
    displacedBy: row.displacedBy,
  };
}

/**
 * The scheduler's job (CB-22): releases the pending bookings not paid within
 * `env.bookingHoldMinutes`, so their slots are free again.
 * @return {Promise<number>} how many bookings were released
 */
function releaseExpiredHolds() {
  return bookingsRepository.releaseExpiredHolds(env.bookingHoldMinutes);
}

module.exports = {
  createBooking,
  listBookings,
  getBooking,
  releaseExpiredHolds,
};
