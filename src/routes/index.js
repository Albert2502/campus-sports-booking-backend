const express = require('express');

const { sequelize } = require('../models');
const authRoutes = require('./auth.routes');
const bookingsRoutes = require('./bookings.routes');
const facilitiesRoutes = require('./facilities.routes');
const rulesRoutes = require('./rules.routes');
const sanctionsRoutes = require('./sanctions.routes');
const slotsRoutes = require('./slots.routes');
const sportsRoutes = require('./sports.routes');
const usersRoutes = require('./users.routes');

const router = express.Router();

router.get('/health', async (req, res) => {
  await sequelize.authenticate();
  res.json({ status: 'ok', database: 'ok' });
});

router.use('/auth', authRoutes);
router.use('/users', usersRoutes);
router.use('/bookings', bookingsRoutes);
router.use('/facilities', facilitiesRoutes);
router.use('/rules', rulesRoutes);
router.use('/sanctions', sanctionsRoutes);
router.use('/sports', sportsRoutes);
router.use('/slots', slotsRoutes);

module.exports = router;
