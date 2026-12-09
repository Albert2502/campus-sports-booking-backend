const app = require('./app');
const env = require('./config/env');
const releaseExpiredHolds = require('./jobs/release-expired-holds');

app.listen(env.port, (error) => {
  if (error) {
    throw error;
  }
  console.log(`API listening on http://localhost:${env.port}/api/v1`);
  console.log(`API docs on http://localhost:${env.port}/api/docs`);
  // Started here, not in app.js, so the tests never schedule it.
  releaseExpiredHolds.schedule();
});
