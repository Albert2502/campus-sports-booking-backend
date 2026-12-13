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

/**
 * An id in the URL or the query string, which arrive as text.
 * @param {string} message
 * @return {import('zod').ZodNumber}
 */
const urlId = (message) =>
  z.coerce
    .number({ error: message })
    .int({ error: message })
    .positive({ error: message })
    .max(2147483647, { error: message });

const BOOKING_STATUSES = [
  'pending',
  'confirmed',
  'checked_in',
  'cancelled',
  'released',
  'no_show',
];

/** GET /bookings: filters and the page; `userId` is for the admin only. */
const listBookingsQuery = z.object({
  scope: z
    .enum(['upcoming', 'past', 'all'], {
      error: 'scope este upcoming, past sau all.',
    })
    .default('upcoming'),
  status: z
    .enum(BOOKING_STATUSES, {
      error: `Starea este una dintre: ${BOOKING_STATUSES.join(', ')}.`,
    })
    .optional(),
  userId: urlId('Id-ul utilizatorului este un număr.').optional(),
  facilityId: urlId('Id-ul facilității este un număr.').optional(),
  page: z.coerce
    .number({ error: 'Pagina este un număr.' })
    .int({ error: 'Pagina este un număr întreg.' })
    .min(1, { error: 'Pagina începe de la 1.' })
    .default(1),
  pageSize: z.coerce
    .number({ error: 'Mărimea paginii este un număr.' })
    .int({ error: 'Mărimea paginii este un număr întreg.' })
    .min(1, { error: 'Mărimea paginii este între 1 și 100.' })
    .max(100, { error: 'Mărimea paginii este între 1 și 100.' })
    .default(20),
});

const bookingParams = z.object({
  bookingId: urlId('Id-ul rezervării este un număr.'),
});

/** POST /bookings/{bookingId}/cancel: `CancelRequest`, optional. */
const cancelBookingBody = z.object({
  reason: z
    .string({ error: 'Motivul este un text.' })
    .trim()
    // bookings.cancel_reason is VARCHAR(200).
    .max(200, { error: 'Motivul are cel mult 200 de caractere.' })
    .optional(),
});

/** POST /bookings/{bookingId}/payments: `PaymentRequest`. */
const paymentBody = z.object({
  method: z.literal('card', { error: 'Metoda de plată este card.' }),
  providerToken: z
    .string({ error: 'Tokenul de plată lipsește.' })
    .min(1, { error: 'Tokenul de plată lipsește.' })
    // payments.provider_ref is VARCHAR(100); keep the token within the same.
    .max(100, { error: 'Tokenul de plată are cel mult 100 de caractere.' }),
});

module.exports = {
  paymentBody,
  createBookingBody,
  listBookingsQuery,
  bookingParams,
  cancelBookingBody,
};
