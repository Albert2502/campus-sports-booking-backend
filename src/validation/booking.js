const z = require('zod');

/**
 * An id in a JSON body: a number, not a numeric string.
 * @param {string} message
 * @return {import('zod').ZodNumber}
 */
const bodyId = (message) =>
  z
    .number({ error: message })
    .int({ error: message })
    .positive({ error: message })
    // PostgreSQL integer.
    .max(2147483647, { error: message });

/** POST /bookings: `BookingCreate` from openapi.yaml. */
const createBookingBody = z.object({
  slotId: bodyId('Alege un interval.'),
  teamId: bodyId('Id-ul echipei este un număr.').nullable().optional(),
  // The upper limit is the facility's capacity, checked by the service.
  totalPlaces: bodyId(
    'Numărul de locuri este un număr întreg, cel puțin 1.',
  ).optional(),
  isOpenMatch: z
    .boolean({ error: 'isOpenMatch este true sau false.' })
    .default(false),
});

module.exports = {
  createBookingBody,
};
