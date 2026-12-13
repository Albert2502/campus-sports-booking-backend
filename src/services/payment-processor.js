// Simulated payment processor. TODO(CB-29): replace it with the real payment
// provider (e.g. Stripe in test mode); `charge` keeps the same contract.
const crypto = require('node:crypto');

const DECLINED_TOKEN = 'tok_test_decline';

/**
 * "Charges" the card behind a provider token. Only the token
 * `tok_test_decline` is declined; any other token is accepted.
 * @param {{amount: number, method: string, providerToken: string}} charge
 * @return {Promise<{accepted: boolean, providerRef: string}>}
 */
async function charge({ providerToken }) {
  const random = crypto.randomBytes(4).toString('hex');
  return {
    accepted: providerToken !== DECLINED_TOKEN,
    providerRef: `SIM-${Date.now()}-${random}`,
  };
}

module.exports = {
  charge,
};
