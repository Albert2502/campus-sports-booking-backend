const request = require('supertest');

const app = require('../src/app');
const { sequelize } = require('../src/models');
const { tokenFor } = require('./helpers/auth');
const { resetDatabase } = require('./helpers/db');

// Seed bookings, all on future slots:
// 1 Ana's, slot 1 tomorrow 16:00, football, team Tigrii, confirmed; players
//   Ana, Bogdan, Radu joined, Carmen invited; payments by Ana (60) and
//   Radu (4.29).
// 2 Bogdan's, slot 3 tomorrow 18:00, basketball, confirmed.
// 3, 4 Dan's, no-shows (slots 4 and 5, in two days).
// 5 the admin's, slot 6 in three days, basketball, confirmed.
// 6 Bogdan's, slot 6, cancelled, displaced by booking 5.
const HOUR_MS = 60 * 60 * 1000;

const tokens = {};
const auth = (who) => ({ Authorization: `Bearer ${tokens[who]}` });
const list = (who, query) =>
  request(app).get('/api/v1/bookings').query(query).set(auth(who));
const ids = async (who, query) => {
  const res = await list(who, query);
  expect(res.status).toBe(200);
  return res.body.items.map((booking) => booking.id);
};
const detail = (who, bookingId) =>
  request(app).get(`/api/v1/bookings/${bookingId}`).set(auth(who));

let pastBookingId;

beforeAll(async () => {
  resetDatabase();
  const emails = {
    admin: 'admin@campus.test',
    ana: 'ana@campus.test',
    bogdan: 'bogdan@campus.test',
    carmen: 'carmen@campus.test',
    dan: 'dan@campus.test',
    radu: 'prof.radu@campus.test',
  };
  await Promise.all(
    Object.entries(emails).map(async ([who, email]) => {
      tokens[who] = await tokenFor(email);
    }),
  );
  // A booking of Bogdan's that took place yesterday.
  const [[{ id }]] = await sequelize.query(
    `WITH slot AS (
       INSERT INTO time_slots (facility_id, starts_at, ends_at)
       VALUES (2, now() - interval '1 day', now() - interval '23 hours')
       RETURNING id)
     INSERT INTO bookings (slot_id, team_id, captain_id, status, total_places,
                           confirmed_at)
     SELECT id, NULL, 3, 'confirmed', 10, now() - interval '2 days' FROM slot
     RETURNING id`,
  );
  pastBookingId = id;
});
afterAll(() => sequelize.close());

describe('GET /api/v1/bookings', () => {
  test('needs a token (401)', async () => {
    expect((await request(app).get('/api/v1/bookings')).status).toBe(401);
  });

  test('lists the upcoming bookings where the user is captain or player', async () => {
    const res = await list('bogdan');
    expect(res.status).toBe(200);
    expect(res.body.meta).toEqual({ page: 1, pageSize: 20, total: 3 });
    expect(res.body.items.map((booking) => booking.id)).toEqual([1, 2, 6]);

    const first = res.body.items[0];
    expect(first).toMatchObject({
      status: 'confirmed',
      captain: { id: 2, fullName: 'Ana Popescu', role: 'student' },
      teamId: 1,
      teamName: 'Tigrii',
      totalPlaces: 14,
      joinedPlaces: 3,
      isOpenMatch: true,
      amountDue: 60,
      holdExpiresAt: null,
      slot: { id: 1, facilityName: 'Teren fotbal sintetic', price: 60 },
    });
    expect(new Date(first.freeCancelUntil).getTime()).toBe(
      new Date(first.slot.startsAt).getTime() - 4 * HOUR_MS,
    );
    // Not open any more, so no cancellation deadline.
    expect(res.body.items[2]).toMatchObject({
      status: 'cancelled',
      freeCancelUntil: null,
    });

    // Invited only, and a player who joined.
    expect(await ids('carmen')).toEqual([1]);
    expect(await ids('radu')).toEqual([1]);
    expect(await ids('dan')).toEqual([3, 4]);
  });

  test('pages with a correct meta.total', async () => {
    const second = await list('bogdan', { page: 2, pageSize: 2 });
    expect(second.body.items.map((booking) => booking.id)).toEqual([6]);
    expect(second.body.meta).toEqual({ page: 2, pageSize: 2, total: 3 });
    const beyond = await list('bogdan', { page: 5, pageSize: 2 });
    expect(beyond.body.items).toEqual([]);
    expect(beyond.body.meta.total).toBe(3);
  });

  test('filters by status and facility', async () => {
    expect(await ids('bogdan', { status: 'cancelled' })).toEqual([6]);
    expect(await ids('bogdan', { facilityId: 2 })).toEqual([2, 6]);
    expect(await ids('bogdan', { facilityId: 1, status: 'pending' })).toEqual(
      [],
    );
  });

  test('past holds the bookings that have ended, the latest first', async () => {
    expect(await ids('bogdan', { scope: 'past' })).toEqual([pastBookingId]);
    expect(await ids('bogdan', { scope: 'all' })).toEqual([
      6,
      2,
      1,
      pastBookingId,
    ]);
    expect(await ids('ana', { scope: 'past' })).toEqual([]);
  });

  test('the admin sees every booking, or those of one user', async () => {
    const all = await list('admin', { scope: 'all' });
    expect(all.body.meta.total).toBe(7);
    expect(await ids('admin', { userId: 4 })).toEqual([1]);
    expect(await ids('admin', { userId: 3, scope: 'past' })).toEqual([
      pastBookingId,
    ]);
  });

  test('only the admin may ask for another user (403)', async () => {
    const res = await list('ana', { userId: 3 });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });

  test('answers 400 for invalid filters', async () => {
    const fieldsOf = async (query) => {
      const res = await list('ana', query);
      expect(res.status).toBe(400);
      return Object.keys(res.body.details.fields).sort();
    };
    expect(await fieldsOf({ scope: 'tomorrow' })).toEqual(['scope']);
    expect(await fieldsOf({ status: 'paid' })).toEqual(['status']);
    expect(await fieldsOf({ page: 0, pageSize: 101 })).toEqual([
      'page',
      'pageSize',
    ]);
    expect(await fieldsOf({ facilityId: 'teren' })).toEqual(['facilityId']);
  });

  test('a new booking shows up in its captain list', async () => {
    const [[{ id: slotId }]] = await sequelize.query(
      `INSERT INTO time_slots (facility_id, starts_at, ends_at)
       VALUES (2, now()::date + interval '5 days 10 hours',
               now()::date + interval '5 days 11 hours')
       RETURNING id`,
    );
    const created = await request(app)
      .post('/api/v1/bookings')
      .set(auth('carmen'))
      .send({ slotId });
    expect(created.status).toBe(201);
    expect(await ids('carmen')).toEqual([1, created.body.id]);
  });
});

describe('GET /api/v1/bookings/{bookingId}', () => {
  test('shows the captain the facility, the players and every payment', async () => {
    const res = await detail('ana', 1);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: 1,
      status: 'confirmed',
      displacedBy: null,
      facility: {
        id: 1,
        name: 'Teren fotbal sintetic',
        sport: { id: 1, name: 'Fotbal' },
        capacity: 14,
        pricePerHour: 60,
      },
    });
    expect(
      res.body.participants.map((participant) => [
        participant.user.fullName,
        participant.status,
        participant.isCaptain,
      ]),
    ).toEqual([
      ['Ana Popescu', 'joined', true],
      ['Bogdan Ionescu', 'joined', false],
      ['Carmen Dumitru', 'invited', false],
      ['Prof. Radu Stan', 'joined', false],
    ]);
    expect(
      res.body.payments.map((payment) => [
        payment.userId,
        payment.purpose,
        payment.amount,
        payment.status,
      ]),
    ).toEqual([
      [2, 'booking', 60, 'accepted'],
      [6, 'open_match_place', 4.29, 'accepted'],
    ]);
  });

  test('a player sees only their own payments', async () => {
    const teacher = await detail('radu', 1);
    expect(teacher.status).toBe(200);
    expect(teacher.body.payments.map((payment) => payment.userId)).toEqual([6]);
    const invited = await detail('carmen', 1);
    expect(invited.status).toBe(200);
    expect(invited.body.payments).toEqual([]);
  });

  test('someone else gets 403, the admin sees any booking', async () => {
    const res = await detail('dan', 1);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
    const displaced = await detail('admin', 6);
    expect(displaced.status).toBe(200);
    expect(displaced.body).toMatchObject({
      status: 'cancelled',
      cancelReason: 'Preluat de administrator',
      displacedBy: 5,
    });
  });

  test('answers 404 for an unknown booking and 400 for a bad id', async () => {
    const missing = await detail('admin', 999999);
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('NOT_FOUND');
    const bad = await detail('admin', 'unu');
    expect(bad.status).toBe(400);
    expect(bad.body.details.fields).toHaveProperty('bookingId');
  });
});
