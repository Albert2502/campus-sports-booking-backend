const { BookingRule } = require('../models');

/**
 * The single `booking_rules` row.
 * @return {Promise<import('sequelize').Model>}
 */
async function getRules() {
  const rules = await BookingRule.findByPk(1);
  if (!rules) {
    throw new Error('booking_rules has no row; run npm run db:reset');
  }
  return rules;
}

/**
 * Overwrites the single `booking_rules` row.
 * @param {Object} fields every column of the row, camelCase
 * @return {Promise<import('sequelize').Model>} the row after the change
 */
async function updateRules(fields) {
  await BookingRule.update(fields, { where: { id: 1 } });
  return getRules();
}

module.exports = {
  getRules,
  updateRules,
};
