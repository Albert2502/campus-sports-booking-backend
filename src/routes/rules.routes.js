const express = require('express');

const rulesController = require('../controllers/rules.controller');
const { requireAuth, requireRole } = require('../middleware/auth');
const validate = require('../middleware/validate');
const { updateRulesBody } = require('../validation/rules');

const router = express.Router();

router.get('/', rulesController.getRules);
router.put(
  '/',
  requireAuth,
  requireRole('admin'),
  validate(updateRulesBody),
  rulesController.updateRules,
);

module.exports = router;
