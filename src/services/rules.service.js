const rulesRepository = require('../repositories/rules.repository');

/**
 * The monthly booking limit of a role, or null when it does not apply
 * (admins always; teachers unless `limit_applies_to_teachers`).
 * @param {string} role
 * @param {import('sequelize').Model} rules the booking_rules row
 * @return {?number}
 */
function monthlyLimitFor(role, rules) {
  if (role === 'student') {
    return rules.monthlyBookingLimit;
  }
  if (role === 'teacher' && rules.limitAppliesToTeachers) {
    return rules.monthlyBookingLimit;
  }
  return null;
}

/**
 * The `Rules` shape from openapi.yaml.
 * @param {import('sequelize').Model} rules the booking_rules row
 * @return {Object}
 */
function toRules(rules) {
  return {
    monthlyBookingLimit: rules.monthlyBookingLimit,
    limitAppliesToTeachers: rules.limitAppliesToTeachers,
    freeCancelHours: rules.freeCancelHours,
    checkinMinutesBefore: rules.checkinMinutesBefore,
    sanctionAfterIncidents: rules.sanctionAfterIncidents,
    banMonths: rules.banMonths,
    // NUMERIC comes back from pg as a string.
    unbanFineAmount: Number(rules.unbanFineAmount),
  };
}

/**
 * GET /rules (public).
 * @return {Promise<Object>}
 */
async function getRules() {
  return toRules(await rulesRepository.getRules());
}

/**
 * PUT /rules (admin). The rules are read again on every request, so a new
 * limit applies to the next POST /bookings.
 * @param {Object} input validated updateRulesBody
 * @return {Promise<Object>}
 */
async function updateRules(input) {
  return toRules(await rulesRepository.updateRules(input));
}

module.exports = {
  monthlyLimitFor,
  getRules,
  updateRules,
};
