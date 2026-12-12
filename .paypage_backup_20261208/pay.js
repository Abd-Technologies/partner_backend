/**
 * Personal payment page (Dec 2026). See controllers/FrontSite/payPageController.js.
 *   GET  /pay/:token
 *   POST /pay/:token/package
 *   POST /pay/:token/online
 *   GET  /pay/:token/online-return
 */
const express = require('express');
const router = express.Router();
const asyncMiddleware = require('../../middlewares/async');
const ctrl = require('../../controllers/FrontSite/payPageController');

router.get('/:token', asyncMiddleware(ctrl.payPage));
router.post('/:token/package', asyncMiddleware(ctrl.changePackage));
router.post('/:token/online', asyncMiddleware(ctrl.startOnline));
router.get('/:token/online-return', asyncMiddleware(ctrl.onlineReturn));

module.exports = router;
