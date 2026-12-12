// Is this price in Pakistani rupees? (Dec 2026)
//
// Every country has its own prices ("150" can be AED), but online payment
// always charges rupees, and the slip check only compares numbers. So:
//   • online payment: only for a price that is in rupees
//   • a slip for any other currency: always checked by a person
function isRupees(c) {
  if (!c) return true; // old price with no country
  const t = (v) => String(v || "").trim().toLowerCase();
  if (t(c.currency) === "pkr" || t(c.code) === "pk" || t(c.name) === "pakistan") return true;
  // "Rs" alone: not India, Nepal or Sri Lanka, which write it too.
  if ([t(c.code), t(c.name)].some((x) => /^(in|india|np|nepal|lk|sri lanka)$/.test(x))) return false;
  return /^rs\.?$/.test(t(c.currency));
}

const num = (v) => Number(String(v == null ? "" : v).replace(/[^0-9.]/g, "")) || 0;

/** Every price of a plan (and length): [{ amount, durationId, rupees, currency }]. */
async function pricesOf(planId, durationId = null) {
  if (!planId) return [];
  const { Price, Countries } = require("../models");
  const where = { planId };
  if (durationId) where.durationId = durationId;
  const rows = await Price.findAll({
    where,
    attributes: ["id", "priceAmount", "durationId"],
    include: [{ model: Countries, as: "country", attributes: ["name", "code", "currency"], required: false }],
  });
  return rows
    .map((r) => ({
      amount: num(r.priceAmount),
      durationId: r.durationId,
      rupees: isRupees(r.country),
      currency: r.country ? r.country.currency || r.country.name : "PKR",
      country: r.country ? r.country.name : "Pakistan",
    }))
    .filter((r) => r.amount > 0);
}

/** Her running trial-offer prices for a plan (and length), in the same shape. */
async function trialOfferPrices(userId, planId, durationId = null) {
  try {
    const { TrialOffer } = require("../models");
    if (!userId || !TrialOffer) return [];
    const offer = await TrialOffer.findOne({ where: { userId, redeemedAt: null } });
    if (!offer || new Date(offer.expiresAt) <= new Date()) return [];
    const items = typeof offer.items === "string" ? JSON.parse(offer.items) : offer.items;
    const rupees = isRupees({ name: offer.country, currency: offer.currency });
    return (items || [])
      .filter((i) => Number(i.planId) === Number(planId) && (!durationId || Number(i.durationId) === Number(durationId)))
      .map((i) => ({ amount: num(i.offerPrice), durationId: i.durationId, rupees, currency: rupees ? "PKR" : offer.currency || offer.country }))
      .filter((r) => r.amount > 0);
  } catch (e) {
    console.warn("[rupees] trial offer:", e.message);
    return [];
  }
}

/** Which country's price a payment link carries: { currency: "PKR"|"AED"…, country }. */
async function linkPrice(link) {
  const list = await pricesOf(link.PlanId, link.PriceDurationId);
  const same = list.filter((p) => p.amount === Number(link.listPrice));
  if (!same.length || same.some((p) => p.rupees)) return { currency: "PKR", country: "Pakistan" }; // (typed by the admin: rupees)
  return { currency: same[0].currency, country: same[0].country };
}
const linkCurrency = async (link) => (await linkPrice(link)).currency;

const RUPEES_ONLY =
  "Online payment works in Pakistani rupees only. Please pay by bank transfer and send the slip, or message us on WhatsApp.";

module.exports = { isRupees, pricesOf, trialOfferPrices, linkPrice, linkCurrency, RUPEES_ONLY, num };
