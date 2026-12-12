/**
 * Campaign offer page (public, no login).
 *
 *   GET /offer/:key        e.g. /offer/reactivation?n=Ayesha
 *
 * Offers are set in config/offers.json. Read-only page.
 */
const express = require('express');
const router = express.Router();
const asyncMiddleware = require('../../middlewares/async');
const { offerPage, offerData, latestOfferData, startTicket } = require('../../controllers/FrontSite/offerPageController');

router.get('/_latest/data', asyncMiddleware(latestOfferData)); // no key: the offer running now
router.get('/:key/data', asyncMiddleware(offerData)); // JSON for the separate offer page
// She picked a package: make her payment ticket (public, rate limited).
const { limiter, ipOf } = require('../../helper/rateLimit');
const HOUR = 60 * 60 * 1000;
const ticketLimit = limiter('offerTicket', [
  { limit: 200, windowMs: HOUR, key: ipOf },
  { limit: 6, windowMs: HOUR, key: (req) => String((req.body && req.body.email) || '').trim().toLowerCase() },
]);
router.post('/:key/ticket', ticketLimit, asyncMiddleware(startTicket));
router.get('/:key', asyncMiddleware(offerPage));

module.exports = router;
