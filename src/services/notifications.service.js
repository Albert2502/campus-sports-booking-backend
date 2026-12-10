const env = require('../config/env');
const notificationsRepository = require('../repositories/notifications.repository');
const mailService = require('./mail.service');

const day = new Intl.DateTimeFormat('ro-RO', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: env.timeZone,
});
const hour = new Intl.DateTimeFormat('ro-RO', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: env.timeZone,
});

/**
 * Sends one email and records it in `notifications`. A failure is logged,
 * never thrown: it must not undo what the email is about.
 * TODO(CB-32): retry the failed emails; HTML templates.
 * @param {{id: number, email: string}} user
 * @param {{bookingId: number, type: string, subject: string,
 *     text: string}} message
 * @return {Promise<void>}
 */
async function notify(user, { bookingId, type, subject, text }) {
  try {
    await mailService.sendMail({
      to: user.email,
      subject: `${subject} – Campus Sports Booking`,
      text,
    });
    await notificationsRepository.create({
      userId: user.id,
      bookingId,
      type,
      subject,
    });
  } catch (error) {
    // Only the code: SMTP errors can contain the recipient's address.
    console.error(
      `Email ${type} to user ${user.id} failed (${error.code ?? 'no code'}).`,
    );
  }
}

/**
 * Tells the captain and the invited or joined players that the booking was
 * cancelled, except the one who cancelled it.
 * @param {Object} booking a `BookingDetail`
 * @param {{id: number}} actor who cancelled it
 * @return {Promise<void>}
 */
async function bookingCancelled(booking, actor) {
  const players = booking.participants
    .filter(({ status }) => ['invited', 'joined'].includes(status))
    .map(({ user }) => user);
  const recipients = new Map(
    [booking.captain, ...players].map((user) => [user.id, user]),
  );
  recipients.delete(actor.id);

  const { facilityName, startsAt, endsAt } = booking.slot;
  const when = `${day.format(startsAt)}, ${hour.format(startsAt)}–${hour.format(endsAt)}`;
  const who = actor.id === booking.captain.id ? 'căpitan' : 'administrator';
  await Promise.all(
    [...recipients.values()].map((user) =>
      notify(user, {
        bookingId: booking.id,
        type: 'booking_cancelled',
        subject: 'Rezervare anulată',
        text: [
          `Bună, ${user.fullName},`,
          '',
          `Rezervarea la ${facilityName} (${when}) a fost anulată de ${who}.`,
          ...(booking.cancelReason ? [`Motiv: ${booking.cancelReason}`] : []),
        ].join('\n'),
      }),
    ),
  );
}

module.exports = {
  bookingCancelled,
};
