/**
 * Personal payment page (Dec 2026). See controllers/FrontSite/payPageController.js.
 *   GET  /pay/:token
 *   GET  /pay/:token/data
 *   POST /pay/:token/email
 *   POST /pay/:token/package
 *   POST /pay/:token/online
 *   GET  /pay/:token/online-return
 */
const express = require('express');
const router = express.Router();
const asyncMiddleware = require('../../middlewares/async');
const ctrl = require('../../controllers/FrontSite/payPageController');

router.get('/:token', asyncMiddleware(ctrl.payPage));
router.get('/:token/data', asyncMiddleware(ctrl.payData)); // JSON for fither-offer-page
router.post('/:token/email', asyncMiddleware(ctrl.setEmail));
router.post('/:token/package', asyncMiddleware(ctrl.changePackage));
router.post('/:token/online', asyncMiddleware(ctrl.startOnline));
router.get('/:token/online-return', asyncMiddleware(ctrl.onlineReturn));

module.exports = router;
