const request = require('supertest');

const app = require('../src/app');
const { sequelize } = require('../src/models');
const mailService = require('../src/services/mail.service');
const { tokenFor } = require('./helpers/auth');
const {
  cancellationOf,
  insertBooking,
  insertPayment,
  notificationsOf,
} = require('./helpers/bookings');
const { resetDatabase } = require('./helpers/db');

// Seed: users 2 Ana, 3 Bogdan, 4 Carmen (students), 5 Dan (blocked), 6 Prof.
// Radu; free cancellation at least 4 hours before; facility 2 basketball is
// free of charge. Booking 1 (Ana's) is paid, 3 is Dan's no-show, 6 Bogdan's
// cancelled one.
const HOUR = 60;
const DAY = 24 * HOUR;
const CARMEN = 4;

const tokens = {};
const auth = (who) => ({ Authorization: `Bearer ${tokens[who]}` });
const cancel = (who, bookingId, body) =>
  request(app)
    .post(`/api/v1/bookings/${bookingId}/cancel`)
    .set(auth(who))
    .send(body);

// Far-off slots, each on its own day so they never overlap.
let nextDay = 40;
const bookingOfCarmen = (options = {}) =>
  insertBooking({
    facilityId: 2,
    minutesFromNow: (nextDay += 1) * DAY,
    captainId: CARMEN,
    ...options,
  });

beforeAll(async () => {
  resetDatabase();
  const emails = {
    ana: 'ana@campus.test',
    carmen: 'carmen@campus.test',
    dan: 'dan@campus.test',
    bogdan: 'bogdan@campus.test',
  };
  await Promise.all(
    Object.entries(emails).map(async ([who, email]) => {
      tokens[who] = await tokenFor(email);
    }),
  );
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => sequelize.close());

describe('POST /api/v1/bookings/{bookingId}/cancel: the request', () => {
  test('needs a token (401)', async () => {
    const res = await request(app).post('/api/v1/bookings/2/cancel');
    expect(res.status).toBe(401);
  });

  test('answers 400 for a malformed id or a reason over 200 characters', async () => {
    expect((await cancel('carmen', 'abc')).status).toBe(400);
    const { id } = await bookingOfCarmen();
    const res = await cancel('carmen', id, { reason: 'x'.repeat(201) });
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.details.fields)).toEqual(['reason']);
    expect((await cancellationOf(id)).status).toBe('confirmed');
  });

  test('answers 404 for an unknown booking', async () => {
    const res = await cancel('carmen', 999999);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
  });

  test('answers 403 to anyone but the captain, even to a joined player', async () => {
    const { id } = await bookingOfCarmen({ players: { 2: 'joined' } });
    for (const who of ['ana', 'bogdan']) {
      const res = await cancel(who, id);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FORBIDDEN');
    }
    expect((await cancellationOf(id)).status).toBe('confirmed');
  });
});

describe('POST /api/v1/bookings/{bookingId}/cancel: by the captain', () => {
  test('cancels the booking, with no body', async () => {
    const { id } = await bookingOfCarmen();
    const res = await cancel('carmen', id);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id,
      status: 'cancelled',
      cancelReason: null,
      freeCancelUntil: null,
    });
    expect(res.body.cancelledAt).not.toBeNull();
    expect(await cancellationOf(id)).toEqual({
      status: 'cancelled',
      cancelledBy: CARMEN,
      cancelReason: null,
    });
  });

  test('keeps the reason, trimmed', async () => {
    const { id } = await bookingOfCarmen();
    const res = await cancel('carmen', id, { reason: '  Plouă.  ' });
    expect(res.status).toBe(200);
    expect(res.body.cancelReason).toBe('Plouă.');
  });

  test('cancels a pending booking', async () => {
    const { id } = await bookingOfCarmen({ status: 'pending' });
    expect((await cancel('carmen', id)).status).toBe(200);
  });

  test('a blocked captain can still cancel', async () => {
    const { id } = await bookingOfCarmen({ captainId: 5 });
    expect((await cancel('dan', id)).status).toBe(200);
  });

  test('frees the slot, so it can be booked again', async () => {
    // Inside the opening hours, so that a student can see it: the seed's
    // booking 2 of Bogdan's, tomorrow at 18:00.
    const slot = async () =>
      (await request(app).get('/api/v1/slots/3')).body.availability;
    expect(await slot()).toBe('occupied');
    expect((await cancel('bogdan', 2)).status).toBe(200);
    expect(await slot()).toBe('free');

    const res = await request(app)
      .post('/api/v1/bookings')
      .set(auth('carmen'))
      .send({ slotId: 3 });
    expect(res.status).toBe(201);
  });

  test('gives back the monthly allowance', async () => {
    const used = async () =>
      (await request(app).get('/api/v1/users/me').set(auth('carmen'))).body
        .bookingsThisMonth;
    const [[{ id }]] = await sequelize.query(
      `SELECT id FROM bookings
       WHERE captain_id = 4 AND slot_id = 3 AND status = 'confirmed'`,
    );
    const before = await used();
    // Tomorrow may already be next month; then this month's count is 0.
    expect((await cancel('carmen', id)).status).toBe(200);
    expect(await used()).toBe(Math.max(before - 1, 0));
  });
});

describe('POST /api/v1/bookings/{bookingId}/cancel: refusals', () => {
  test('422 CANCEL_WINDOW_PASSED less than 4 hours before', async () => {
    const { id } = await bookingOfCarmen({ minutesFromNow: 4 * HOUR - 1 });
    const res = await cancel('carmen', id);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('CANCEL_WINDOW_PASSED');
    expect(new Date(res.body.details.freeCancelUntil) < new Date()).toBe(true);
    expect((await cancellationOf(id)).status).toBe('confirmed');
  });

  test('works a little over 4 hours before', async () => {
    const { id } = await bookingOfCarmen({
      facilityId: 1,
      minutesFromNow: 4 * HOUR + 1,
    });
    expect((await cancel('carmen', id)).status).toBe(200);
  });

  test('follows freeCancelHours of the rules', async () => {
    const { id } = await bookingOfCarmen({
      facilityId: 3,
      minutesFromNow: 5 * HOUR,
    });
    await sequelize.query('UPDATE booking_rules SET free_cancel_hours = 6');
    expect((await cancel('carmen', id)).status).toBe(422);
    await sequelize.query('UPDATE booking_rules SET free_cancel_hours = 4');
    expect((await cancel('carmen', id)).status).toBe(200);
  });

  test('422 CANCEL_WINDOW_PASSED for a paid booking', async () => {
    const { id } = await bookingOfCarmen();
    await insertPayment(id, CARMEN, 60);
    const res = await cancel('carmen', id);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('CANCEL_WINDOW_PASSED');
    expect((await cancellationOf(id)).status).toBe('confirmed');
  });

  test('422 CANCEL_WINDOW_PASSED once checked in or recorded as no-show', async () => {
    const { id } = await bookingOfCarmen({ status: 'checked_in' });
    expect((await cancel('carmen', id)).status).toBe(422);
    expect((await cancel('dan', 3)).status).toBe(422);
  });

  test('409 ALREADY_CANCELLED for a cancelled or released booking', async () => {
    const { id } = await bookingOfCarmen({ status: 'released' });
    for (const res of [await cancel('bogdan', 6), await cancel('carmen', id)]) {
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('ALREADY_CANCELLED');
    }
  });

  test('of two simultaneous cancellations, one gets 409', async () => {
    const { id } = await bookingOfCarmen({ players: { 2: 'joined' } });
    const results = await Promise.all([
      cancel('carmen', id),
      cancel('carmen', id),
    ]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
    expect(await notificationsOf(id, 1)).toHaveLength(1);
  });
});

describe('POST /api/v1/bookings/{bookingId}/cancel: notifications', () => {
  test('emails the invited and joined players, not the captain', async () => {
    const sendMail = jest.spyOn(mailService.getTransport(), 'sendMail');
    const { id } = await bookingOfCarmen({
      players: { 2: 'joined', 3: 'invited', 6: 'declined' },
    });
    expect((await cancel('carmen', id, { reason: 'Plouă.' })).status).toBe(200);

    expect(await notificationsOf(id, 2)).toEqual([
      { userId: 2, type: 'booking_cancelled', subject: 'Rezervare anulată' },
      { userId: 3, type: 'booking_cancelled', subject: 'Rezervare anulată' },
    ]);
    const messages = sendMail.mock.calls.map(([message]) => message);
    expect(messages.map((message) => message.to).sort()).toEqual([
      'ana@campus.test',
      'bogdan@campus.test',
    ]);
    expect(messages[0].text).toContain('a fost anulată de căpitan');
    expect(messages[0].text).toContain('Motiv: Plouă.');
  });

  test('a failed email keeps the cancellation and records nothing', async () => {
    jest
      .spyOn(mailService.getTransport(), 'sendMail')
      .mockRejectedValue(
        Object.assign(new Error('down'), { code: 'ECONNREFUSED' }),
      );
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { id } = await bookingOfCarmen({ players: { 2: 'joined' } });
    expect((await cancel('carmen', id)).status).toBe(200);

    for (let i = 0; i < 100 && logged.mock.calls.length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(logged).toHaveBeenCalledWith(
      'Email booking_cancelled to user 2 failed (ECONNREFUSED).',
    );
    expect(await cancellationOf(id)).toMatchObject({ status: 'cancelled' });
    const [rows] = await sequelize.query(
      'SELECT 1 FROM notifications WHERE booking_id = :id',
      { replacements: { id } },
    );
    expect(rows).toEqual([]);
  });
});
