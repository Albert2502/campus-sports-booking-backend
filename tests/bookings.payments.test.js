const request = require('supertest');

const app = require('../src/app');
const { sequelize } = require('../src/models');
const bookingsRepository = require('../src/repositories/bookings.repository');
const { tokenFor } = require('./helpers/auth');
const { insertBooking } = require('./helpers/bookings');
const { resetDatabase } = require('./helpers/db');

// Seed: users 2 Ana, 3 Bogdan (students); facility 1 football costs 60 lei/h,
// facility 2 basketball is free of charge.
const DAY = 24 * 60;
const ANA = 2;
const BOGDAN = 3;
const PAID_FACILITY = 1;
const FREE_FACILITY = 2;

const tokens = {};
const auth = (who) => ({ Authorization: `Bearer ${tokens[who]}` });
const pay = (who, bookingId, body) =>
  request(app)
    .post(`/api/v1/bookings/${bookingId}/payments`)
    .set(auth(who))
    .send(body);
const good = { method: 'card', providerToken: 'tok_test_visa' };
const declined = { method: 'card', providerToken: 'tok_test_decline' };

// Far-off slots, each on its own day so they never overlap.
let nextDay = 60;
const bookingOfAna = (options = {}) =>
  insertBooking({
    facilityId: PAID_FACILITY,
    minutesFromNow: (nextDay += 1) * DAY,
    captainId: ANA,
    status: 'pending',
    ...options,
  });

async function paymentsOf(bookingId) {
  const [rows] = await sequelize.query(
    `SELECT user_id AS "userId", amount, method, status,
            provider_ref AS "providerRef"
     FROM payments WHERE booking_id = :bookingId ORDER BY id`,
    { replacements: { bookingId } },
  );
  return rows;
}

async function statusOf(bookingId) {
  const [[row]] = await sequelize.query(
    'SELECT status, confirmed_at AS "confirmedAt" FROM bookings WHERE id = :id',
    { replacements: { id: bookingId } },
  );
  return row;
}

beforeAll(async () => {
  resetDatabase();
  tokens.ana = await tokenFor('ana@campus.test');
  tokens.bogdan = await tokenFor('bogdan@campus.test');
});
afterAll(() => sequelize.close());

describe('POST /api/v1/bookings/{bookingId}/payments: the request', () => {
  test('needs a token (401)', async () => {
    const res = await request(app).post('/api/v1/bookings/1/payments');
    expect(res.status).toBe(401);
  });

  test.each([
    ['no body', {}],
    ['another method', { method: 'cash', providerToken: 'tok_test_visa' }],
    ['no token', { method: 'card' }],
    ['an empty token', { method: 'card', providerToken: '' }],
    [
      'a token over 100 characters',
      { method: 'card', providerToken: 'x'.repeat(101) },
    ],
    ['a token that is not text', { method: 'card', providerToken: 5 }],
  ])('rejects %s (400)', async (_name, body) => {
    const booking = await bookingOfAna();
    const res = await pay('ana', booking.id, body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
    expect(await paymentsOf(booking.id)).toEqual([]);
  });

  test('answers 404 for an unknown booking', async () => {
    const res = await pay('ana', 999999, good);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
  });

  test('answers 403 to a user who is not the captain', async () => {
    const booking = await bookingOfAna();
    const res = await pay('bogdan', booking.id, good);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
    expect(await paymentsOf(booking.id)).toEqual([]);
    expect((await statusOf(booking.id)).status).toBe('pending');
  });
});

describe('POST /api/v1/bookings/{bookingId}/payments: the payment', () => {
  test('accepts it: 201, booking confirmed, server amount', async () => {
    const booking = await bookingOfAna();
    const res = await pay('ana', booking.id, {
      ...good,
      amount: 1,
      userId: BOGDAN,
    });

    expect(res.status).toBe(201);
    expect(res.body.payment).toMatchObject({
      userId: ANA,
      bookingId: booking.id,
      sanctionId: null,
      purpose: 'booking',
      amount: 60,
      method: 'card',
      status: 'accepted',
      refundedAt: null,
    });
    expect(res.body.payment.providerRef).toMatch(/^SIM-\d+-[0-9a-f]+$/);
    expect(res.body.booking).toMatchObject({
      id: booking.id,
      status: 'confirmed',
      holdExpiresAt: null,
    });
    expect(res.body.booking.confirmedAt).not.toBeNull();
    expect(await paymentsOf(booking.id)).toEqual([
      expect.objectContaining({
        userId: ANA,
        amount: '60.00',
        method: 'card',
        status: 'accepted',
      }),
    ]);
    expect((await statusOf(booking.id)).status).toBe('confirmed');
  });

  test('shows the payments in GET /bookings/{id}', async () => {
    const booking = await bookingOfAna();
    await pay('ana', booking.id, declined);
    await pay('ana', booking.id, good);

    const res = await request(app)
      .get(`/api/v1/bookings/${booking.id}`)
      .set(auth('ana'));
    expect(res.body.payments.map((payment) => payment.status)).toEqual([
      'declined',
      'accepted',
    ]);
    expect(res.body.payments[0].purpose).toBe('booking');
  });

  test('declines it: 402, the booking stays pending, a retry works', async () => {
    const booking = await bookingOfAna();
    const res = await pay('ana', booking.id, declined);

    expect(res.status).toBe(402);
    expect(res.body).toMatchObject({
      code: 'PAYMENT_DECLINED',
      message:
        'Plata a fost refuzată. Poți încerca din nou sau poți anula rezervarea.',
    });
    expect(new Date(res.body.details.holdExpiresAt).getTime()).toBeGreaterThan(
      Date.now(),
    );
    expect(await paymentsOf(booking.id)).toEqual([
      expect.objectContaining({ amount: '60.00', status: 'declined' }),
    ]);
    expect((await statusOf(booking.id)).status).toBe('pending');

    const retry = await pay('ana', booking.id, good);
    expect(retry.status).toBe(201);
    expect(retry.body.booking.status).toBe('confirmed');
    expect((await paymentsOf(booking.id)).map((p) => p.status)).toEqual([
      'declined',
      'accepted',
    ]);
  });

  test('a declined booking can still be cancelled', async () => {
    const booking = await bookingOfAna();
    await pay('ana', booking.id, declined);
    const res = await request(app)
      .post(`/api/v1/bookings/${booking.id}/cancel`)
      .set(auth('ana'))
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
  });

  test('two payments at once: only one succeeds', async () => {
    const booking = await bookingOfAna();
    const results = await Promise.all([
      pay('ana', booking.id, good),
      pay('ana', booking.id, good),
    ]);
    expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
    expect(results.find((res) => res.status === 409).body.code).toBe(
      'ALREADY_PAID',
    );
    expect(await paymentsOf(booking.id)).toHaveLength(1);
  });

  test('refuses a second payment of a confirmed booking (409)', async () => {
    const booking = await bookingOfAna();
    await pay('ana', booking.id, good);
    const res = await pay('ana', booking.id, good);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ALREADY_PAID');
    expect(await paymentsOf(booking.id)).toHaveLength(1);
  });

  test('refuses a checked-in booking (409 ALREADY_PAID)', async () => {
    const booking = await bookingOfAna({ status: 'checked_in' });
    const res = await pay('ana', booking.id, good);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ALREADY_PAID');
  });

  test('refuses a free booking, confirmed on creation (409)', async () => {
    const booking = await bookingOfAna({
      facilityId: FREE_FACILITY,
      status: 'confirmed',
    });
    const res = await pay('ana', booking.id, good);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ALREADY_PAID');
    expect(await paymentsOf(booking.id)).toEqual([]);
  });

  test.each(['cancelled', 'released', 'no_show'])(
    'refuses a %s booking (409 ALREADY_CANCELLED)',
    async (status) => {
      const booking = await bookingOfAna({ status });
      const res = await pay('ana', booking.id, good);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('ALREADY_CANCELLED');
      expect(res.body.message).toBe('Rezervarea nu mai este activă.');
      expect(await paymentsOf(booking.id)).toEqual([]);
    },
  );

  test('refuses an expired hold, releases it and frees the slot', async () => {
    const booking = await bookingOfAna();
    await sequelize.query(
      `UPDATE bookings SET created_at = now() - interval '11 minutes'
       WHERE id = :id`,
      { replacements: { id: booking.id } },
    );

    const res = await pay('ana', booking.id, good);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ALREADY_CANCELLED');
    expect((await statusOf(booking.id)).status).toBe('released');
    expect(await paymentsOf(booking.id)).toEqual([]);

    const slot = await request(app)
      .get(`/api/v1/slots/${booking.slotId}`)
      .set(auth('bogdan'));
    expect(slot.status).toBe(200);
    expect(slot.body.availability).toBe('free');
    const again = await request(app)
      .post('/api/v1/bookings')
      .set(auth('bogdan'))
      .send({ slotId: booking.slotId });
    expect(again.status).toBe(201);
  });

  test('releaseExpiredHolds can target one booking', async () => {
    const booking = await bookingOfAna();
    const other = await bookingOfAna();
    await sequelize.query(
      `UPDATE bookings SET created_at = now() - interval '11 minutes'
       WHERE id IN (:ids)`,
      { replacements: { ids: [booking.id, other.id] } },
    );
    const released = await bookingsRepository.releaseExpiredHolds(10, {
      bookingId: booking.id,
    });
    expect(released).toBe(1);
    expect((await statusOf(other.id)).status).toBe('pending');
  });
});
