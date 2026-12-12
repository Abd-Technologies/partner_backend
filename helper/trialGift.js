// Trial gift (Dec 2026): on her last trial day every woman gets a surprise
// discount, for 48 hours. Private: no public page, not in the offers list.
// Nobody hears about it before her own last day.
//
//   percent + on/off   set in the CRM (PUT /internal/crm/trial-gift), kept in
//                      AppSettings. Not set yet: TRIAL_OFFER_PERCENT or 20, on.
//   her window         from the start of her last trial day until 11 AM two
//                      days later (the gift push goes at 11 AM: 48 hours).
//                      Fixed: opening it late doesn't restart it.
//   her prices         frozen in TrialOffers, from her own country's prices
//                      (helper/trialOffer.js).
const moment = require("moment-timezone");
const { Op } = require("sequelize");

const KEY = "trialGift";
const PKT = "Asia/Karachi";
const M = () => require("../models");

// ── Setting (read often, so cached; refreshed every minute) ──
let cached = null;
let loadedAt = 0;
function envPercent() {
  const n = parseInt(process.env.TRIAL_OFFER_PERCENT, 10);
  return Number.isInteger(n) ? Math.min(Math.max(n, 1), 90) : 20;
}
async function setting() {
  if (!loadedAt || Date.now() - loadedAt > 60000) {
    try {
      const row = await M().AppSetting.findOne({ where: { key: KEY } });
      cached = row && row.value ? JSON.parse(row.value) : null;
      loadedAt = Date.now();
    } catch (e) {
      console.error("[trialGift] setting:", e.message);
    }
  }
  const p = cached && Number(cached.percent);
  return { on: !(cached && cached.on === false), percent: p >= 1 && p <= 90 ? Math.round(p) : envPercent() };
}
async function saveSetting({ on, percent }) {
  const now = await setting();
  const next = {
    on: on == null ? now.on : on === true || on === "true" || on === 1,
    percent: percent == null || percent === "" ? now.percent : Number(percent),
  };
  if (!Number.isInteger(next.percent) || next.percent < 1 || next.percent > 90) throw new Error("The percent must be 1 to 90");
  const { AppSetting } = M();
  const [row] = await AppSetting.findOrCreate({ where: { key: KEY }, defaults: { value: JSON.stringify(next) } });
  row.value = JSON.stringify(next);
  await row.save();
  cached = next;
  loadedAt = Date.now();
  return next;
}

// ── Her window ──
const zoneOf = (u) => (u && u.timeZone && moment.tz.zone(u.timeZone) ? u.timeZone : PKT);
function windowFor(journey, tz) {
  const days = require("./trialState").getTrialDays();
  const lastDay = moment(journey.startedAt).tz(tz).startOf("day").add(days - 1, "days");
  return { from: lastDay.toDate(), until: lastDay.clone().add(2, "days").hour(11).toDate() };
}

// Same list as the app (lib/helper/permissions.dart): time zone → country.
const COUNTRY_BY_ZONE = {
  "Asia/Karachi": "Pakistan", "Asia/Kolkata": "India", "Asia/Calcutta": "India",
  "Asia/Riyadh": "Saudi Arabia", "Asia/Jeddah": "Saudi Arabia",
  "Asia/Dubai": "United Arab Emirates", "Asia/Abu_Dhabi": "United Arab Emirates",
  "Asia/Muscat": "Oman", "Asia/Kuwait": "Kuwait", "Asia/Bahrain": "Bahrain", "Asia/Qatar": "Qatar",
  "Europe/London": "United Kingdom (UK)", "Europe/Belfast": "United Kingdom (UK)", "Europe/Guernsey": "United Kingdom (UK)",
  "Europe/Isle_of_Man": "United Kingdom (UK)", "Europe/Jersey": "United Kingdom (UK)",
};

const itemsOf = (o) => (typeof o.items === "string" ? JSON.parse(o.items) : o.items) || [];

/** "Fit Her Plan: 1 Month PKR 2,800 (was 3,500), 3 Months …" for Fiza and the reps. */
function describe(offer) {
  const byPlan = new Map();
  for (const i of itemsOf(offer)) {
    const months = Math.round((Number(i.days) || 0) / 30);
    if (!months) continue;
    const list = byPlan.get(i.planTitle) || [];
    list.push(`${months === 1 ? "1 Month" : `${months} Months`} ${offer.currency || "PKR"} ${Number(i.offerPrice).toLocaleString("en-US")} (was ${Number(i.listPrice).toLocaleString("en-US")})`);
    byPlan.set(i.planTitle, list);
  }
  return [...byPlan].map(([t, l]) => `${t}: ${l.join(", ")}`).join(" · ").slice(0, 600);
}

/**
 * Her gift, made now if it is due. Returns the TrialOffers row or null.
 * `country`: the name the app sent with her request, if any.
 */
async function ensure(userId, country = null) {
  const { TrialJourney, TrialOffer, User } = M();
  const existing = await TrialOffer.findOne({ where: { userId } });
  if (existing) return existing;
  const journey = await TrialJourney.findOne({ where: { userId } });
  if (!journey || !journey.startedAt || journey.convertedAt) return null;
  const user = await User.findByPk(userId, { attributes: ["id", "firstName", "lastName", "email", "phone", "timeZone"] });
  if (!user) return null;
  const w = windowFor(journey, zoneOf(user));
  const now = new Date();
  if (now < w.from || now >= w.until) return null;
  const s = await setting();
  if (!s.on) return null;
  const T = require("./trialOffer");
  if (await T.hasRealPaidPlan(userId)) return null;
  const built = await T.buildOfferItems(userId, country || COUNTRY_BY_ZONE[user.timeZone] || (user.timeZone ? null : "Pakistan"), s.percent);
  if (!built || !built.items.length) return null;
  let offer;
  try {
    offer = await TrialOffer.create({
      userId, percent: s.percent, country: built.country, currency: built.currency,
      items: built.items, expiresAt: w.until,
    });
  } catch (e) {
    // Two requests at once: the other one made it.
    return TrialOffer.findOne({ where: { userId } });
  }
  require("./crmHooks").trialGift(user, offer, describe(offer));
  return offer;
}

/** Her running, unused gift, or null. */
async function live(userId) {
  if (!userId) return null;
  const offer = await M().TrialOffer.findOne({ where: { userId, redeemedAt: null, expiresAt: { [Op.gt]: new Date() } } });
  if (!offer || (await require("./trialOffer").hasRealPaidPlan(userId))) return null;
  return offer;
}

/** Her gift price for one plan + length, or null. */
function priceIn(offer, planId, durationId) {
  const i = itemsOf(offer).find((x) => Number(x.planId) === Number(planId) && Number(x.durationId) === Number(durationId));
  return i ? { listPrice: Number(i.listPrice), offerPrice: Number(i.offerPrice) } : null;
}

// ── Payment links made with her gift ──
const reason = (offer) => `Trial offer ${offer.percent}%`;
const isGiftLink = (link) => !!(link && link.UserId && /^Trial offer/.test(String(link.discountReason || "")));

async function markUsed(link, planImageId) {
  if (!isGiftLink(link)) return;
  try {
    await M().TrialOffer.update(
      { redeemedAt: new Date(), redeemedPlanImageId: planImageId || null },
      { where: { userId: link.UserId, redeemedAt: null } }
    );
  } catch (e) { console.error("[trialGift] used:", e.message); }
}
/** Her slip was rejected: the gift is hers again until its time ends. */
async function giveBack(planImageId) {
  if (!planImageId) return;
  try {
    await M().TrialOffer.update({ redeemedAt: null, redeemedPlanImageId: null }, { where: { redeemedPlanImageId: planImageId } });
  } catch (e) { console.error("[trialGift] give back:", e.message); }
}

module.exports = { setting, saveSetting, windowFor, zoneOf, describe, ensure, live, priceIn, reason, isGiftLink, markUsed, giveBack };
