const request = require('supertest');

const app = require('../src/app');
const releaseExpiredHolds = require('../src/jobs/release-expired-holds');
const { sequelize } = require('../src/models');
const { tokenFor } = require('./helpers/auth');
const { resetDatabase } = require('./helpers/db');

// Facility 1 (football) is paid, so its bookings start pending. The teacher
// and the admin have no monthly limit.
let teacher;
let admin;

const auth = (token) => ({ Authorization: `Bearer ${token}` });
const book = (token, slotId) =>
  request(app).post('/api/v1/bookings').set(auth(token)).send({ slotId });

/** A one-hour slot of the football field, `daysAhead` days from now. */
async function insertSlot(daysAhead) {
  const [[{ id }]] = await sequelize.query(
    `INSERT INTO time_slots (facility_id, starts_at, ends_at)
     VALUES (1, date_trunc('hour', now()) + make_interval(days => :daysAhead),
             date_trunc('hour', now())
               + make_interval(days => :daysAhead, hours => 1))
     RETURNING id`,
    { replacements: { daysAhead } },
  );
  return id;
}

/** Moves the booking's creation `minutes` minutes into the past. */
const createdMinutesAgo = (bookingId, minutes) =>
  sequelize.query(
    `UPDATE bookings SET created_at = now() - make_interval(mins => :minutes)
     WHERE id = :bookingId`,
    { replacements: { bookingId, minutes } },
  );

const statusOf = async (bookingId) => {
  const [[{ status }]] = await sequelize.query(
    'SELECT status FROM bookings WHERE id = :bookingId',
    { replacements: { bookingId } },
  );
  return status;
};

const availabilityOf = async (slotId) =>
  (await request(app).get(`/api/v1/slots/${slotId}`).set(auth(teacher))).body
    .availability;

beforeAll(async () => {
  resetDatabase();
  [teacher, admin] = await Promise.all([
    tokenFor('prof.radu@campus.test'),
    tokenFor('admin@campus.test'),
  ]);
});
afterAll(() => sequelize.close());

describe('the release of expired holds (CB-22)', () => {
  test('a pending booking past 10 minutes is released and its slot is free again', async () => {
    const slotId = await insertSlot(20);
    const booking = (await book(teacher, slotId)).body;
    expect(booking.status).toBe('pending');
    expect(await availabilityOf(slotId)).toBe('occupied');

    await createdMinutesAgo(booking.id, 11);
    await releaseExpiredHolds.run();
    expect(await statusOf(booking.id)).toBe('released');
    expect(await availabilityOf(slotId)).toBe('free');
  });

  test('keeps a hold that has not expired yet', async () => {
    const slotId = await insertSlot(21);
    const booking = (await book(teacher, slotId)).body;
    await createdMinutesAgo(booking.id, 9);
    await releaseExpiredHolds.run();
    expect(await statusOf(booking.id)).toBe('pending');
    expect(await availabilityOf(slotId)).toBe('occupied');
  });

  test('never touches confirmed bookings, however old', async () => {
    // Bookings 1 and 2 of the seed are confirmed.
    await createdMinutesAgo(1, 60 * 24);
    await createdMinutesAgo(2, 60 * 24);
    await releaseExpiredHolds.run();
    expect(await statusOf(1)).toBe('confirmed');
    expect(await statusOf(2)).toBe('confirmed');
  });

  test('a slot with an expired hold can be booked before the job runs', async () => {
    const slotId = await insertSlot(22);
    const first = (await book(teacher, slotId)).body;
    await createdMinutesAgo(first.id, 10);
    const second = await book(admin, slotId);
    expect(second.status).toBe(201);
    expect(await statusOf(first.id)).toBe('released');
  });

  test('is scheduled every minute', () => {
    const task = releaseExpiredHolds.schedule();
    try {
      const next = task.getNextRun();
      expect(next.getSeconds()).toBe(0);
      expect(next.getTime() - Date.now()).toBeLessThanOrEqual(60 * 1000);
    } finally {
      task.destroy();
    }
  });
});
