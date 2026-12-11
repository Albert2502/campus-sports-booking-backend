const z = require('zod');

/**
 * A whole number from `min` up to the PostgreSQL integer limit.
 * @param {number} min
 * @param {string} message
 * @return {import('zod').ZodNumber}
 */
const count = (min, message) =>
  z
    .number({ error: message })
    .int({ error: message })
    .min(min, { error: message })
    .max(2147483647, { error: message });

/** PUT /rules (admin): the whole `Rules` object, as in openapi.yaml. */
const updateRulesBody = z.object({
  monthlyBookingLimit: count(
    0,
    'Limita lunară este un număr întreg, cel puțin 0.',
  ),
  limitAppliesToTeachers: z.boolean({
    error: 'Spune dacă limita se aplică și profesorilor.',
  }),
  freeCancelHours: count(
    0,
    'Orele de anulare gratuită sunt un număr întreg, cel puțin 0.',
  ),
  checkinMinutesBefore: count(
    0,
    'Minutele de check-in sunt un număr întreg, cel puțin 0.',
  ),
  sanctionAfterIncidents: count(
    1,
    'Numărul de incidente este un număr întreg, cel puțin 1.',
  ),
  banMonths: count(1, 'Lunile de blocare sunt un număr întreg, cel puțin 1.'),
  unbanFineAmount: z
    .number({ error: 'Amenda este un număr.' })
    .min(0, { error: 'Amenda nu poate fi negativă.' })
    // NUMERIC(8,2) in the database.
    .max(999999.99, { error: 'Amenda este prea mare.' })
    .multipleOf(0.01, { error: 'Amenda are cel mult două zecimale.' }),
});

module.exports = {
  updateRulesBody,
};
