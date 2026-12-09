const rulesService = require('../services/rules.service');

async function getRules(req, res) {
  res.json(await rulesService.getRules());
}

async function updateRules(req, res) {
  res.json(await rulesService.updateRules(req.valid.body));
}

module.exports = {
  getRules,
  updateRules,
};
