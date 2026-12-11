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

// Seed: booking 1 is Ana's, football, tomorrow at 16:00; Ana, Bogdan (3) and
// Prof. Radu (6) joined, Carmen (4) invited; accepted payments from Ana (60)
// and Radu (4.29). Booking 4 is Dan's no-show, 5 the admin's own, 6 is
// already cancelled.
const HOUR = 60;
const DAY = 24 * HOUR;
const ADMIN = 1;
const CARMEN = 4;

const tokens = {};
const auth = (who) => ({ Authorization: `Bearer ${tokens[who]}` });
const cancel = (bookingId, body, who = 'admin') =>
  request(app)
    .post(`/api/v1/bookings/${bookingId}/cancel`)
    .set(auth(who))
    .send(body);

beforeAll(async () => {
  resetDatabase();
  tokens.admin = await tokenFor('admin@campus.test');
  tokens.ana = await tokenFor('ana@campus.test');
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => sequelize.close());

describe('POST /api/v1/bookings/{bookingId}/cancel: by the admin', () => {
  test('needs a reason (400), also for the admin’s own booking', async () => {
    for (const [id, body] of [
      [1, undefined],
      [1, {}],
      [1, { reason: '   ' }],
      [5, {}],
    ]) {
      const res = await cancel(id, body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_ERROR');
      expect(res.body.details.fields).toEqual({
        reason: 'Scrie motivul anulării.',
      });
    }
    expect((await cancellationOf(1)).status).toBe('confirmed');
    expect((await cancellationOf(5)).status).toBe('confirmed');
  });

  test('cancels a paid booking, refunds it and tells everybody', async () => {
    const sendMail = jest.spyOn(mailService.getTransport(), 'sendMail');
    const res = await cancel(1, { reason: 'Lucrări la teren.' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: 1,
      status: 'cancelled',
      cancelReason: 'Lucrări la teren.',
    });
    expect(await cancellationOf(1)).toMatchObject({ cancelledBy: ADMIN });

    expect(
      res.body.payments.map(({ userId, amount, status, refundedAt }) => ({
        userId,
        amount,
        status,
        refunded: refundedAt !== null,
      })),
    ).toEqual([
      { userId: 2, amount: 60, status: 'refunded', refunded: true },
      { userId: 6, amount: 4.29, status: 'refunded', refunded: true },
    ]);

    const sent = await notificationsOf(1, 4);
    expect(sent.map((notification) => notification.userId)).toEqual([
      2, 3, 4, 6,
    ]);
    const [message] = sendMail.mock.calls
      .map(([mail]) => mail)
      .filter((mail) => mail.to === 'ana@campus.test');
    expect(message.subject).toBe('Rezervare anulată – Campus Sports Booking');
    expect(message.text).toContain('Teren fotbal sintetic');
    expect(message.text).toContain('a fost anulată de administrator');
    expect(message.text).toContain('Motiv: Lucrări la teren.');
  });

  test('the captain sees the refund and the slot is free', async () => {
    const booking = await request(app)
      .get('/api/v1/bookings/1')
      .set(auth('ana'));
    expect(booking.body.payments.map(({ status }) => status)).toEqual([
      'refunded',
      'refunded',
    ]);
    const slot = await request(app).get('/api/v1/slots/1');
    expect(slot.body.availability).toBe('free');
  });

  test('works less than 4 hours before, and after the start', async () => {
    for (const minutesFromNow of [HOUR, -2 * DAY]) {
      const { id } = await insertBooking({
        facilityId: 2,
        minutesFromNow,
        captainId: CARMEN,
      });
      expect((await cancel(id, { reason: 'Motiv' })).status).toBe(200);
      expect(await cancellationOf(id)).toEqual({
        status: 'cancelled',
        cancelledBy: ADMIN,
        cancelReason: 'Motiv',
      });
    }
  });

  test('works for pending, checked-in and no-show bookings', async () => {
    const pending = await insertBooking({
      facilityId: 2,
      minutesFromNow: 40 * DAY,
      captainId: CARMEN,
      status: 'pending',
    });
    const checkedIn = await insertBooking({
      facilityId: 2,
      minutesFromNow: 41 * DAY,
      captainId: CARMEN,
      status: 'checked_in',
    });
    for (const id of [pending.id, checkedIn.id, 4]) {
      expect((await cancel(id, { reason: 'Motiv' })).status).toBe(200);
    }
  });

  test('leaves declined payments as they are', async () => {
    const { id } = await insertBooking({
      facilityId: 2,
      minutesFromNow: 42 * DAY,
      captainId: CARMEN,
    });
    await insertPayment(id, CARMEN, 10);
    await sequelize.query(
      `INSERT INTO payments (user_id, booking_id, amount, status)
       VALUES (4, :id, 10, 'declined')`,
      { replacements: { id } },
    );
    const res = await cancel(id, { reason: 'Motiv' });
    expect(res.body.payments.map(({ status }) => status).sort()).toEqual([
      'declined',
      'refunded',
    ]);
  });

  test('answers 404 for an unknown booking, 409 for a cancelled one', async () => {
    const unknown = await cancel(999999, { reason: 'Motiv' });
    expect(unknown.status).toBe(404);
    for (const id of [1, 6]) {
      const res = await cancel(id, { reason: 'Motiv' });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('ALREADY_CANCELLED');
    }
  });

  test('sends the admin no email for their own booking', async () => {
    const sendMail = jest.spyOn(mailService.getTransport(), 'sendMail');
    expect((await cancel(5, { reason: 'Motiv' })).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(sendMail).not.toHaveBeenCalled();
  });
});
