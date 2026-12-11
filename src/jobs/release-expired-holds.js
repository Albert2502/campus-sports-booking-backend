const cron = require('node-cron');

const bookingsService = require('../services/bookings.service');

/**
 * One run of the job. node-cron would only emit a failure as an event, so
 * it is logged here instead of disappearing.
 * @return {Promise<void>}
 */
async function run() {
  try {
    const released = await bookingsService.releaseExpiredHolds();
    if (released > 0) {
      console.log(`Released ${released} expired booking hold(s).`);
    }
  } catch (error) {
    console.error('Releasing expired booking holds failed:', error);
  }
}

/**
 * Runs the job every minute (Planificator, CB-22).
 * @return {import('node-cron').ScheduledTask}
 */
function schedule() {
  return cron.schedule('* * * * *', run, {
    name: 'release-expired-holds',
    noOverlap: true,
  });
}

module.exports = {
  run,
  schedule,
};
