const { sequelize } = require('../models');

/**
 * Records a sent notification.
 * @param {{userId: number, bookingId: ?number, type: string,
 *     subject: string}} fields
 * @return {Promise<void>}
 */
async function create(fields) {
  await sequelize.query(
    `INSERT INTO notifications (user_id, booking_id, type, subject)
     VALUES (:userId, :bookingId, :type, :subject)`,
    { replacements: fields },
  );
}

module.exports = {
  create,
};
