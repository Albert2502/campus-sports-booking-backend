const request = require('supertest');

const app = require('../src/app');
const { sequelize } = require('../src/models');
const { tokenFor } = require('./helpers/auth');
const { resetDatabase } = require('./helpers/db');

// Seed: facilities 1 football (60 lei/h, capacity 14), 2 basketball (free,
// 10), 3 tennis (40 lei/h; closed 10–12 days from now), 4 volleyball
// (maintenance); all open 08:00–22:00 (volleyball until 20:00). Users:
// 2 Ana and 3 Bogdan (students with a booking tomorrow), 4 Carmen (student,
// no bookings), 5 Dan (blocked), 6 Prof. Radu (teacher, no limit). Teams:
// 1 Tigrii (football; Ana, Bogdan, Carmen), 2 Vulturii (basketball; Bogdan,
// Ana).
const TZ = 'Europe/Bucharest';
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

const tokens = {};
const auth = (who) => ({ Authorization: `Bearer ${tokens[who]}` });
const book = (who, body) =>
  request(app).post('/api/v1/bookings').set(auth(who)).send(body);

/**
 * Inserts a slot at a local time, `monthsAhead` months from this one.
 * @return {Promise<number>} its id
 */
async function insertSlot({
  facilityId,
  monthsAhead = 2,
  day = 10,
  hour = 10,
  hours = 1,
  auctionClosesAt = null,
}) {
  const [[{ id }]] = await sequelize.query(
    `WITH start AS (
       SELECT (date_trunc('month', now() AT TIME ZONE :tz)
               + make_interval(months => :monthsAhead, days => :day - 1,
                               hours => :hour)) AT TIME ZONE :tz AS at)
     INSERT INTO time_slots (facility_id, starts_at, ends_at,
                             auction_closes_at)
     SELECT :facilityId, at, at + make_interval(mins => :minutes),
            CAST(:auctionClosesAt AS timestamptz)
     FROM start
     RETURNING id`,
    {
      replacements: {
        tz: TZ,
        facilityId,
        monthsAhead,
        day,
        hour,
        minutes: hours * 60,
        auctionClosesAt,
      },
    },
  );
  return id;
}

/** Inserts a one-hour slot of facility 1 starting `minutesFromNow` from now. */
async function insertSlotFromNow(minutesFromNow, facilityId = 1) {
  const [[{ id }]] = await sequelize.query(
    `INSERT INTO time_slots (facility_id, starts_at, ends_at)
     VALUES (:facilityId, now() + make_interval(mins => :minutesFromNow),
             now() + make_interval(mins => :minutesFromNow + 60))
     RETURNING id`,
    { replacements: { facilityId, minutesFromNow } },
  );
  return id;
}

const bookingCount = async () => {
  const [[{ total }]] = await sequelize.query(
    'SELECT count(*)::int AS total FROM bookings',
  );
  return total;
};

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
});
afterAll(() => sequelize.close());

describe('POST /api/v1/bookings: the request', () => {
  test('needs a token (401)', async () => {
    const res = await request(app).post('/api/v1/bookings').send({ slotId: 2 });
    expect(res.status).toBe(401);
  });

  test('answers 400 for invalid data and writes nothing', async () => {
    const before = await bookingCount();
    const fieldsOf = async (body) => {
      const res = await book('radu', body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_ERROR');
      return Object.keys(res.body.details.fields).sort();
    };
    expect(await fieldsOf({})).toEqual(['slotId']);
    expect(await fieldsOf({ slotId: '2' })).toEqual(['slotId']);
    expect(await fieldsOf({ slotId: 2, totalPlaces: 0 })).toEqual([
      'totalPlaces',
    ]);
    expect(await fieldsOf({ slotId: 2, teamId: 'Tigrii' })).toEqual(['teamId']);
    expect(await fieldsOf({ slotId: 2, isOpenMatch: 'da' })).toEqual([
      'isOpenMatch',
    ]);
    expect(await bookingCount()).toBe(before);
  });

  test('answers 404 for an unknown slot', async () => {
    const res = await book('radu', { slotId: 999999 });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
  });
});

describe('POST /api/v1/bookings: a new booking', () => {
  test('a paid slot is pending, holds the slot and makes its user captain', async () => {
    const slotId = await insertSlot({ facilityId: 1, hours: 1.5 });
    const res = await book('carmen', { slotId });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'pending',
      captain: {
        id: 4,
        fullName: 'Carmen Dumitru',
        email: 'carmen@campus.test',
        role: 'student',
      },
      teamId: null,
      teamName: null,
      // The facility's capacity by default.
      totalPlaces: 14,
      joinedPlaces: 1,
      isOpenMatch: false,
      // 1.5 h × 60 lei.
      amountDue: 90,
      confirmedAt: null,
      cancelledAt: null,
      slot: {
        id: slotId,
        facilityId: 1,
        facilityName: 'Teren fotbal sintetic',
        sportName: 'Fotbal',
        availability: 'occupied',
        price: 90,
      },
    });
    const createdAt = new Date(res.body.createdAt).getTime();
    const startsAt = new Date(res.body.slot.startsAt).getTime();
    expect(new Date(res.body.holdExpiresAt).getTime()).toBe(
      createdAt + 10 * MINUTE_MS,
    );
    // free_cancel_hours = 4 in the seed rules.
    expect(new Date(res.body.freeCancelUntil).getTime()).toBe(
      startsAt - 4 * HOUR_MS,
    );

    const slot = await request(app).get(`/api/v1/slots/${slotId}`);
    expect(slot.body.availability).toBe('occupied');
  });

  test('a free slot is confirmed at once, with the chosen places', async () => {
    const slotId = await insertSlot({ facilityId: 2 });
    const res = await book('radu', {
      slotId,
      totalPlaces: 6,
      isOpenMatch: true,
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'confirmed',
      totalPlaces: 6,
      isOpenMatch: true,
      amountDue: 0,
      holdExpiresAt: null,
    });
    expect(res.body.confirmedAt).not.toBeNull();
  });

  test('refuses more places than the facility has (400)', async () => {
    const slotId = await insertSlot({ facilityId: 2, hour: 11 });
    const res = await book('radu', { slotId, totalPlaces: 11 });
    expect(res.status).toBe(400);
    expect(res.body.details.fields.totalPlaces).toBe(
      'Facilitatea are cel mult 10 locuri.',
    );
    const free = await book('radu', { slotId, totalPlaces: 10 });
    expect(free.status).toBe(201);
  });
});

describe('POST /api/v1/bookings: the slot', () => {
  test('a taken slot answers 409 SLOT_TAKEN', async () => {
    // Slot 3: booking 2 of the seed, confirmed.
    const res = await book('radu', { slotId: 3 });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: 'SLOT_TAKEN',
      message: 'Intervalul a fost rezervat între timp. Alege alt interval.',
    });
  });

  test('of simultaneous requests, one wins and the others get 409', async () => {
    const slotId = await insertSlot({ facilityId: 1, hour: 14 });
    // Neither the teacher nor the admin has a monthly limit.
    const answers = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        book(i % 2 ? 'radu' : 'admin', { slotId }),
      ),
    );
    const statuses = answers.map((res) => res.status).sort();
    expect(statuses).toEqual([201, ...Array(7).fill(409)]);
    for (const res of answers.filter((answer) => answer.status === 409)) {
      expect(res.body.code).toBe('SLOT_TAKEN');
    }
    const [[{ total }]] = await sequelize.query(
      'SELECT count(*)::int AS total FROM bookings WHERE slot_id = :slotId',
      { replacements: { slotId } },
    );
    expect(total).toBe(1);
  });

  test('a slot that has started answers 422 SLOT_IN_PAST', async () => {
    const slotId = await insertSlotFromNow(-30);
    const res = await book('radu', { slotId });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('SLOT_IN_PAST');
  });

  test('a facility in maintenance or a closure answers 409 FACILITY_CLOSED', async () => {
    // Slot 5: volleyball, in maintenance.
    const maintenance = await book('radu', { slotId: 5 });
    expect(maintenance.status).toBe(409);
    expect(maintenance.body.code).toBe('FACILITY_CLOSED');

    // The tennis court is closed from 10 to 12 days from today.
    const [[{ id: closedSlot }]] = await sequelize.query(
      `INSERT INTO time_slots (facility_id, starts_at, ends_at)
       VALUES (3, now()::date + interval '11 days 10 hours',
               now()::date + interval '11 days 11 hours')
       RETURNING id`,
    );
    const closure = await book('radu', { slotId: closedSlot });
    expect(closure.status).toBe(409);
    expect(closure.body.code).toBe('FACILITY_CLOSED');
  });

  test('an inactive facility exists only for the admin, who cannot book it', async () => {
    const slotId = await insertSlot({ facilityId: 2, hour: 16 });
    await sequelize.query(
      "UPDATE facilities SET status = 'inactive' WHERE id = 2",
    );
    try {
      const teacher = await book('radu', { slotId });
      expect(teacher.status).toBe(404);
      const admin = await book('admin', { slotId });
      expect(admin.status).toBe(409);
      expect(admin.body.code).toBe('FACILITY_CLOSED');
    } finally {
      await sequelize.query(
        "UPDATE facilities SET status = 'active' WHERE id = 2",
      );
    }
  });

  test('outside the opening hours a student gets 404, a teacher can book', async () => {
    // The football field closes at 22:00.
    const slotId = await insertSlot({ facilityId: 1, day: 12, hour: 22 });
    const student = await book('carmen', { slotId });
    expect(student.status).toBe(404);
    expect(student.body.code).toBe('NOT_FOUND');
    const teacher = await book('radu', { slotId });
    expect(teacher.status).toBe(201);
  });
});

describe('POST /api/v1/bookings: the account and the monthly limit', () => {
  test('a blocked account answers 403 ACCOUNT_BLOCKED with the end and the fine', async () => {
    const slotId = await insertSlot({ facilityId: 2, day: 14 });
    const res = await book('dan', { slotId });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ACCOUNT_BLOCKED');
    expect(res.body.message).toMatch(
      /^Contul este blocat până la \d+ \S+ \d{4}\.$/,
    );
    expect(res.body.details.fineAmount).toBe(100);
    expect(new Date(res.body.details.blockedUntil).getTime()).toBeGreaterThan(
      Date.now(),
    );
  });

  test('a block that has already ended does not stop the booking', async () => {
    await sequelize.query(
      `UPDATE users SET status = 'blocked',
                        blocked_until = now() - interval '1 day'
       WHERE id = 3`,
    );
    const slotId = await insertSlot({ facilityId: 2, monthsAhead: 4 });
    const res = await book('bogdan', { slotId });
    expect(res.status).toBe(201);
    await sequelize.query(
      "UPDATE users SET status = 'active', blocked_until = NULL WHERE id = 3",
    );
  });

  test('a student over the limit of the slot month gets 422', async () => {
    // Carmen already has the pending booking of month +2 from above.
    const slotId = await insertSlot({ facilityId: 1, day: 20 });
    const res = await book('carmen', { slotId });
    expect(res.status).toBe(422);
    expect(res.body).toEqual({
      code: 'MONTHLY_LIMIT_REACHED',
      message: 'Ai atins limita de o rezervare pe lună.',
      details: { auctionAvailable: false, auctionClosesAt: null },
    });
    // Another month has its own limit.
    const nextMonth = await insertSlot({ facilityId: 1, monthsAhead: 3 });
    expect((await book('carmen', { slotId: nextMonth })).status).toBe(201);
  });

  test('offers the auction when the slot has one still open', async () => {
    const auctionClosesAt = new Date(Date.now() + 2 * 24 * HOUR_MS);
    const slotId = await insertSlot({
      facilityId: 1,
      day: 21,
      auctionClosesAt: auctionClosesAt.toISOString(),
    });
    const res = await book('carmen', { slotId });
    expect(res.status).toBe(422);
    expect(res.body.details.auctionAvailable).toBe(true);
    expect(new Date(res.body.details.auctionClosesAt).getTime()).toBe(
      auctionClosesAt.getTime(),
    );
  });

  test('a new limit from PUT /rules applies at once, to teachers too if set', async () => {
    const rules = (await request(app).get('/api/v1/rules')).body;
    const putRules = (body) =>
      request(app).put('/api/v1/rules').set(auth('admin')).send(body);
    try {
      expect(
        (await putRules({ ...rules, monthlyBookingLimit: 2 })).status,
      ).toBe(200);
      const second = await insertSlot({ facilityId: 1, day: 22 });
      expect((await book('carmen', { slotId: second })).status).toBe(201);

      // The teacher already has bookings in month +2.
      await putRules({ ...rules, limitAppliesToTeachers: true });
      const forTeacher = await insertSlot({ facilityId: 1, day: 23 });
      const res = await book('radu', { slotId: forTeacher });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('MONTHLY_LIMIT_REACHED');
    } finally {
      await putRules(rules);
    }
  });

  test('two simultaneous bookings of a student in one month: only one passes', async () => {
    const slots = await Promise.all([
      insertSlot({ facilityId: 2, monthsAhead: 7, hour: 10 }),
      insertSlot({ facilityId: 2, monthsAhead: 7, hour: 12 }),
    ]);
    const answers = await Promise.all(
      slots.map((slotId) => book('carmen', { slotId })),
    );
    expect(answers.map((res) => res.status).sort()).toEqual([201, 422]);
    expect(answers.find((res) => res.status === 422).body.code).toBe(
      'MONTHLY_LIMIT_REACHED',
    );
  });
});

describe('POST /api/v1/bookings: the team', () => {
  test('books with a team of the user that plays the facility sport', async () => {
    const slotId = await insertSlot({ facilityId: 1, monthsAhead: 5 });
    const res = await book('carmen', { slotId, teamId: 1 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ teamId: 1, teamName: 'Tigrii' });
  });

  test('refuses a team the user is not part of (403) or that does not exist (404)', async () => {
    const slotId = await insertSlot({ facilityId: 2, monthsAhead: 5 });
    const notMember = await book('radu', { slotId, teamId: 2 });
    expect(notMember.status).toBe(403);
    expect(notMember.body.code).toBe('FORBIDDEN');
    const missing = await book('radu', { slotId, teamId: 999999 });
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('NOT_FOUND');
  });

  test('refuses a team of another sport (422 SPORT_MISMATCH)', async () => {
    // Vulturii play basketball; slot of the football field.
    const slotId = await insertSlot({ facilityId: 1, monthsAhead: 6 });
    const res = await book('bogdan', { slotId, teamId: 2 });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('SPORT_MISMATCH');
  });
});
