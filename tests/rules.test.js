const request = require('supertest');

const app = require('../src/app');
const { sequelize } = require('../src/models');
const { tokenFor } = require('./helpers/auth');
const { resetDatabase } = require('./helpers/db');

// The seed row (schema.sql defaults).
const SEED_RULES = {
  monthlyBookingLimit: 1,
  limitAppliesToTeachers: false,
  freeCancelHours: 4,
  checkinMinutesBefore: 10,
  sanctionAfterIncidents: 2,
  banMonths: 6,
  unbanFineAmount: 100,
};

let admin;
let student;
let teacher;

const auth = (token) => ({ Authorization: `Bearer ${token}` });
const putRules = (body, token = admin) =>
  request(app).put('/api/v1/rules').set(auth(token)).send(body);

beforeAll(async () => {
  resetDatabase();
  [admin, student, teacher] = await Promise.all([
    tokenFor('admin@campus.test'),
    tokenFor('ana@campus.test'),
    tokenFor('prof.radu@campus.test'),
  ]);
});
afterAll(() => sequelize.close());

describe('GET /api/v1/rules', () => {
  test('is public and returns the seed rules', async () => {
    const res = await request(app).get('/api/v1/rules');
    expect(res.status).toBe(200);
    expect(res.body).toEqual(SEED_RULES);
  });
});

describe('PUT /api/v1/rules', () => {
  test('needs a token (401) and the admin role (403)', async () => {
    const anonymous = await request(app).put('/api/v1/rules').send(SEED_RULES);
    expect(anonymous.status).toBe(401);
    for (const token of [student, teacher]) {
      const res = await putRules(SEED_RULES, token);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FORBIDDEN');
    }
  });

  test('changes the rules, and the profiles see the new limit at once', async () => {
    const changed = {
      ...SEED_RULES,
      monthlyBookingLimit: 3,
      limitAppliesToTeachers: true,
      freeCancelHours: 6,
      unbanFineAmount: 49.99,
    };
    const res = await putRules(changed);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(changed);
    expect((await request(app).get('/api/v1/rules')).body).toEqual(changed);

    const me = await request(app).get('/api/v1/users/me').set(auth(teacher));
    expect(me.body.monthlyLimit).toBe(3);
  });

  test('answers 400 for missing or invalid fields and changes nothing', async () => {
    const before = (await request(app).get('/api/v1/rules')).body;
    const fieldsOf = async (body) => {
      const res = await putRules(body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_ERROR');
      return Object.keys(res.body.details.fields).sort();
    };
    expect(await fieldsOf({})).toEqual(Object.keys(SEED_RULES).sort());
    expect(await fieldsOf({ ...SEED_RULES, monthlyBookingLimit: -1 })).toEqual([
      'monthlyBookingLimit',
    ]);
    expect(await fieldsOf({ ...SEED_RULES, freeCancelHours: 1.5 })).toEqual([
      'freeCancelHours',
    ]);
    expect(await fieldsOf({ ...SEED_RULES, banMonths: 0 })).toEqual([
      'banMonths',
    ]);
    expect(
      await fieldsOf({ ...SEED_RULES, sanctionAfterIncidents: '2' }),
    ).toEqual(['sanctionAfterIncidents']);
    expect(
      await fieldsOf({ ...SEED_RULES, limitAppliesToTeachers: 'da' }),
    ).toEqual(['limitAppliesToTeachers']);
    expect(await fieldsOf({ ...SEED_RULES, unbanFineAmount: 1.005 })).toEqual([
      'unbanFineAmount',
    ]);
    expect((await request(app).get('/api/v1/rules')).body).toEqual(before);
  });

  test('accepts a limit of 0', async () => {
    const res = await putRules({ ...SEED_RULES, monthlyBookingLimit: 0 });
    expect(res.status).toBe(200);
    expect(res.body.monthlyBookingLimit).toBe(0);
  });
});
