'use strict';
/**
 * Campaign offers API for the CRM (Dec 2026). Signed (helper/crmSignature.js);
 * the CRM is the only caller and the only place offers are made.
 *
 *   POST /internal/crm/offers/preview      { config }            → packages (list + offer price)
 *   PUT  /internal/crm/offers/:key         { config, campaignRef, active? } → saved offer + packages + url
 *   GET  /internal/crm/offers/:key                               → offer + packages + url
 *   POST /internal/crm/offers/:key/end                           → switched off
 *   POST /internal/crm/offers/price        { offerKey, planId, priceDurationId, country? } → price check
 */
const ApiResponse = require('../../helper/ApiResponse');
const offers = require('../../helper/campaignOffers');

const PUBLIC_BASE = (process.env.PUBLIC_BASE_URL || 'https://backend.thefither.com').replace(/\/+$/, '');
// OFFER_PAGE_BASE_URL (optional): where the separate offer page (fither-offer-page)
// is hosted. Set it and the CRM's offer links open that page; unset = this backend's /offer page.
const OFFER_PAGE_BASE = (process.env.OFFER_PAGE_BASE_URL || PUBLIC_BASE).replace(/\/+$/, '');
const urlFor = (key) => `${OFFER_PAGE_BASE}/offer/${key}`;

const fail = (res, e) => res.json(ApiResponse('0', e && e.message ? e.message : String(e), {}));

/** Packages without the Sequelize noise. */
const plain = (plans) => (plans || []).map((p) => ({
  planId: p.planId, title: p.title, currency: p.currency,
  packages: (p.packages || []).map((x) => ({
    months: x.months, label: x.label, priceDurationId: x.priceDurationId,
    listPrice: x.listPrice, offerPrice: x.offerPrice, pay: x.pay, save: x.save, savePct: x.savePct,
  })),
}));

exports.preview = async (req, res) => {
  try {
    const plans = await offers.preview((req.body || {}).config);
    return res.json(ApiResponse('1', 'Preview', { plans: plain(plans) }));
  } catch (e) { return fail(res, e); }
};

exports.save = async (req, res) => {
  try {
    const b = req.body || {};
    const saved = await offers.upsert(req.params.key, { config: b.config, campaignRef: b.campaignRef, active: b.active !== false });
    const plans = await offers.preview(b.config);
    return res.json(ApiResponse('1', 'Offer saved', { offer: saved, plans: plain(plans), url: urlFor(saved.key) }));
  } catch (e) { return fail(res, e); }
};

// GET /internal/crm/offers — every offer (CRM "Offers" screen).
exports.list = async (req, res) => {
  try {
    const all = await offers.list();
    return res.json(ApiResponse('1', 'Offers', { offers: all.map((o) => ({ ...o, url: urlFor(o.key) })) }));
  } catch (e) { return fail(res, e); }
};

// Full saved config even when the offer is switched off (for editing in the CRM).
exports.getConfig = async (req, res) => {
  try {
    const o = (await offers.list()).find((x) => x.key === offers.cleanKey(req.params.key));
    if (!o) return res.json(ApiResponse('0', 'Offer not found', {}));
    const { key, ended, notStarted, campaignRef, source, active, updatedAt, ...cfg } = o;
    let plans = [];
    try { plans = plain(await offers.preview(cfg)); } catch (_) { plans = []; }
    return res.json(ApiResponse('1', 'Offer', { offer: o, plans, url: urlFor(o.key) }));
  } catch (e) { return fail(res, e); }
};

exports.getOne = async (req, res) => {
  try {
    const o = await offers.get(req.params.key);
    if (!o) return res.json(ApiResponse('0', 'Offer not found', {}));
    let plans = [];
    if (!o.inactive) {
      const { key, inDb, ended, notStarted, campaignRef, source, ...cfg } = o;
      try { plans = plain(await offers.preview(cfg)); } catch (_) { plans = []; }
    }
    return res.json(ApiResponse('1', 'Offer', { offer: o, plans, url: urlFor(o.key) }));
  } catch (e) { return fail(res, e); }
};

exports.end = async (req, res) => {
  try {
    const ok = await offers.deactivate(req.params.key);
    return res.json(ApiResponse(ok ? '1' : '0', ok ? 'Offer ended' : 'Offer not found', {}));
  } catch (e) { return fail(res, e); }
};

exports.price = async (req, res) => {
  try {
    const b = req.body || {};
    const r = await offers.priceFor({ planId: b.planId, priceDurationId: b.priceDurationId, offerKey: b.offerKey, country: b.country, appUserId: b.appUserId });
    const { offer, ...out } = r;
    return res.json(ApiResponse('1', 'Price', out));
  } catch (e) { return fail(res, e); }
};
