'use strict';
/**
 * campaignOffers.js — campaign offers, owned by the CRM (Dec 2026).
 *
 * The CRM is the only place an offer is created or changed (signed
 * /internal/crm/offers API). This backend stores it (CampaignOffers table),
 * shows it on /offer/<key>, and is the ONLY judge of a discounted price:
 * a payment link below the app's list price is accepted only when its
 * price is exactly what an active offer gives for that plan + length.
 *
 * Offer price for a plan length:
 *   offers["<months>"] = 8000      fixed price for that length, or
 *   offers["<months>"] = "25%"     percent off that length, else
 *   discountPct = 20               percent off every length
 * rounded to `roundTo` (default 100). Never above the list price.
 */
const fs = require('fs');
const path = require('path');

const KEY_RE = /^[a-z0-9][a-z0-9_-]{0,59}$/;
const CACHE_MS = 30 * 1000;
const _cache = new Map(); // key -> { t, offer|null }

const M = () => require('../models');
const OD = () => require('./offerData');

function cleanKey(k) {
  const s = String(k || '').trim().toLowerCase();
  return KEY_RE.test(s) ? s : null;
}

const toDate = (v) => {
  if (!v) return null;
  const d = new Date(v);
  return isNaN(d) ? null : d;
};

/**
 * Check + normalise an offer config from the CRM. Throws Error(message) on
 * anything invalid. Unknown page fields (goals, features, heroImage,
 * whatsapp, static, …) are kept as they are.
 */
function normalize(input) {
  const c = { ...(input || {}) };
  const errs = [];
  const endsAt = toDate(c.endsAt);
  if (!endsAt) errs.push('endsAt (end date) is required');
  const startsAt = c.startsAt ? toDate(c.startsAt) : null;
  if (c.startsAt && !startsAt) errs.push('startsAt is not a date');
  if (startsAt && endsAt && startsAt >= endsAt) errs.push('startsAt must be before endsAt');

  if (c.discountPct != null && c.discountPct !== '') {
    const p = Number(c.discountPct);
    if (!(p > 0 && p <= 90)) errs.push('discountPct must be between 1 and 90');
    c.discountPct = p;
  } else {
    delete c.discountPct;
  }
  const offers = {};
  for (const [m, v] of Object.entries(c.offers || {})) {
    const months = parseInt(m, 10);
    if (!(months >= 1 && months <= 24)) { errs.push(`offers: "${m}" is not a number of months`); continue; }
    if (typeof v === 'string' && /%\s*$/.test(v)) {
      const p = parseFloat(v);
      if (!(p > 0 && p <= 90)) errs.push(`offers.${months}: percent must be 1 to 90`);
      else offers[String(months)] = `${p}%`;
    } else {
      const n = Math.round(Number(String(v).replace(/[^\d.]/g, '')));
      if (!(n > 0)) errs.push(`offers.${months}: price must be a number`);
      else offers[String(months)] = n;
    }
  }
  c.offers = offers;
  if (!c.discountPct && !Object.keys(offers).length) errs.push('give a discountPct or at least one fixed price in offers');

  c.planIds = Array.isArray(c.planIds) ? c.planIds.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
  c.country = String(c.country || 'Pakistan').trim() || 'Pakistan';
  c.roundTo = [1, 10, 50, 100, 500].includes(Number(c.roundTo)) ? Number(c.roundTo) : 100;
  c.scope = c.scope === 'everyone' ? 'everyone' : 'recipients';
  c.title = String(c.title || 'Our best rate is back').slice(0, 120);
  if (c.subtitle != null) c.subtitle = String(c.subtitle).slice(0, 300);
  c.endsAt = endsAt ? endsAt.toISOString() : null;
  c.startsAt = startsAt ? startsAt.toISOString() : null;
  if (errs.length) throw new Error(errs.join('; '));
  return c;
}

/** Offer as the page and price check use it, or null. */
function shape(key, config, extra = {}) {
  const endsAt = toDate(config.endsAt);
  const startsAt = toDate(config.startsAt);
  const now = Date.now();
  return {
    key,
    ...config,
    ...extra,
    endsAt,
    startsAt,
    ended: !!(endsAt && endsAt.getTime() <= now),
    notStarted: !!(startsAt && startsAt.getTime() > now),
  };
}

/** Offer from the table (active only), or null. Cached 30 s. */
async function get(key) {
  const k = cleanKey(key);
  if (!k) return null;
  const hit = _cache.get(k);
  if (hit && Date.now() - hit.t < CACHE_MS) return hit.offer;
  let offer = null;
  try {
    const row = await M().CampaignOffer.findOne({ where: { key: k } });
    if (row && row.active) {
      const cfg = typeof row.config === 'string' ? JSON.parse(row.config) : row.config;
      offer = shape(k, cfg || {}, { campaignRef: row.campaignRef, source: row.source, inDb: true });
    } else if (row) {
      offer = { key: k, inactive: true, inDb: true };
    }
  } catch (e) {
    console.error('[offers] read failed:', e.message);
    return null; // don't cache a failure
  }
  _cache.set(k, { t: Date.now(), offer });
  return offer;
}

/** Create or replace an offer (CRM only). Returns the stored offer. */
async function upsert(key, { config, campaignRef = null, active = true } = {}) {
  const k = cleanKey(key);
  if (!k) throw new Error('key must be 1-60 letters, digits, - or _');
  const cfg = normalize(config);
  const { CampaignOffer } = M();
  const row = await CampaignOffer.findOne({ where: { key: k } });
  if (row) {
    await row.update({ config: cfg, campaignRef: campaignRef != null ? String(campaignRef) : row.campaignRef, active: !!active, source: 'crm' });
  } else {
    await CampaignOffer.create({ key: k, config: cfg, campaignRef: campaignRef != null ? String(campaignRef) : null, active: !!active, source: 'crm' });
  }
  _cache.delete(k);
  return get(k);
}

/** Every offer in the table, newest first, with its saved config (also ended / switched-off ones). */
async function list() {
  const rows = await M().CampaignOffer.findAll({ order: [['updatedAt', 'DESC']] });
  return rows.map((row) => {
    let cfg = row.config;
    if (typeof cfg === 'string') { try { cfg = JSON.parse(cfg); } catch (_) { cfg = {}; } }
    const o = shape(row.key, cfg || {}, { campaignRef: row.campaignRef, source: row.source });
    return { ...o, active: !!row.active, updatedAt: row.updatedAt };
  });
}

/** Switch an offer off (CRM "end offer now"). */
async function deactivate(key) {
  const k = cleanKey(key);
  if (!k) return false;
  const [n] = await M().CampaignOffer.update({ active: false }, { where: { key: k } });
  _cache.delete(k);
  return n > 0;
}

/** Copy config/offers.json entries that aren't in the table yet. Returns the count. */
async function seedFromJson() {
  let json = {};
  try {
    json = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'offers.json'), 'utf8'));
  } catch (_) { return 0; }
  const { CampaignOffer } = M();
  let n = 0;
  for (const [key, cfg] of Object.entries(json)) {
    const k = cleanKey(key);
    if (!k || !cfg || typeof cfg !== 'object') continue;
    if (await CampaignOffer.findOne({ where: { key: k } })) continue;
    const { active, ...config } = cfg;
    // Old entries keep their own rounding (10) and are open to everyone.
    await CampaignOffer.create({
      key: k, config: { roundTo: 10, scope: 'everyone', ...config }, active: active !== false, source: 'json',
    });
    n++;
  }
  return n;
}

/**
 * Packages (list + offer price per plan length) for a config, from the
 * app's LIVE prices, ignoring any static block. For the CRM preview.
 */
async function preview(config) {
  const cfg = normalize(config);
  const { static: _s, ...live } = cfg;
  return OD().offerPackages(shape('preview', live, { ended: false }));
}

/**
 * The prices for one plan + length, from the live Prices table:
 *   { listPrice, offerPrice|null, months, currency, offer|null, reason }
 * offerPrice is set only when `offerKey` names an active, running offer
 * that covers this plan, length and country.
 */
async function campaignPrice({ planId, priceDurationId, offerKey, country = 'Pakistan' }) {
  const rows = await OD().livePrices();
  const want = String(country || 'Pakistan').toLowerCase();
  const row = rows.find((r) =>
    Number(r.planId) === Number(planId) &&
    Number(r.durationId) === Number(priceDurationId) &&
    require('./sameCountry').isCountry(r.country, want));
  if (!row) return { listPrice: null, offerPrice: null, reason: 'No app price for this plan and length' };
  const listPrice = Math.round(Number(row.priceAmount));
  const days = parseInt(String(row.priceDuration && row.priceDuration.duration || '').match(/\d+/)?.[0] || '0', 10);
  const months = Math.round(days / 30);
  const base = { listPrice, months, currency: (row.country && row.country.currency) || 'PKR' };
  if (!offerKey) return { ...base, offerPrice: null, offer: null, reason: 'No offer' };

  const offer = await get(offerKey);
  if (!offer || offer.inactive) return { ...base, offerPrice: null, offer: null, reason: `Offer "${offerKey}" is not active` };
  if (offer.notStarted) return { ...base, offerPrice: null, offer, reason: 'Offer has not started yet' };
  if (offer.ended) return { ...base, offerPrice: null, offer, reason: 'Offer has ended' };
  const plans = Array.isArray(offer.planIds) ? offer.planIds.map(Number) : [];
  if (plans.length && !plans.includes(Number(planId))) return { ...base, offerPrice: null, offer, reason: 'Plan is not in this offer' };
  if (!require('./sameCountry').isCountry(row.country, offer.country)) {
    return { ...base, offerPrice: null, offer, reason: 'Offer is for another country' };
  }
  let offerPrice = OD().offerPriceFor(offer, months, listPrice);
  if (offerPrice != null && offerPrice >= listPrice) offerPrice = null;
  return { ...base, offerPrice, offer, reason: offerPrice == null ? 'No discount for this length' : 'ok' };
}

/**
 * campaignPrice + her own trial gift (helper/trialGift.js), when `appUserId`
 * has one running. She gets the BETTER of the two, never both. `gift` is set
 * on the result when the gift is the better one.
 */
async function priceFor({ appUserId = null, ...q }) {
  const T = require('./trialGift');
  const gift = appUserId ? await T.live(appUserId).catch(() => null) : null;
  if (!gift) return campaignPrice(q);
  // Her gift is in the prices her app shows: same country here.
  const country = gift.country || q.country;
  const out = await campaignPrice({ ...q, country });
  const g = out.listPrice == null ? null : T.priceIn(gift, q.planId, q.priceDurationId);
  if (g && g.listPrice === out.listPrice && g.offerPrice < out.listPrice && (out.offerPrice == null || g.offerPrice < out.offerPrice)) {
    return { ...out, country, offer: null, offerPrice: g.offerPrice, gift: { percent: gift.percent, endsAt: gift.expiresAt, reason: T.reason(gift) }, reason: 'ok' };
  }
  return { ...out, country };
}

function clearCache() { _cache.clear(); }

module.exports = { get, list, upsert, deactivate, seedFromJson, preview, priceFor, normalize, cleanKey, clearCache };
