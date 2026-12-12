/**
 * slipReuse.js — may this payment (transaction / reference number) be sent
 * again? (Dec 2026)
 *
 * Normally never: one payment, one plan. One exception: the admin rejected it
 * as "Photo not clear". Then the SAME woman may send the same payment again,
 * and a person always checks it.
 *
 *   check({ ref, userId, link }) → { ok: true, recheck }            recheck = admin only
 *                                | { ok: false, message, data }
 */
const AGAIN = "photo not clear"; // values/slip_reject_reasons.dart in the app
const last10 = (p) => String(p || "").replace(/\D/g, "").slice(-10);
const dataOf = (img) => {
  let d = img.ocrData;
  if (typeof d === "string") { try { d = JSON.parse(d); } catch (_) { d = null; } }
  return d && typeof d === "object" ? d : {};
};

async function check({ ref, userId = null, link = null }) {
  if (!ref) return { ok: true, recheck: false };
  const { PlanImage } = require("../models");
  const before = await PlanImage.findAll({
    where: { ocrTransactionId: ref },
    attributes: ["id", "UserId", "verifyStatus", "ocrData", "magicPaymentLinkId"],
    order: [["id", "DESC"]],
  });
  if (!before.length) return { ok: true, recheck: false };

  const used = before.find((x) => x.verifyStatus !== "rejected");
  if (used) {
    console.warn(`⚠️ Duplicate transaction ID: ${ref} already used by PlanImage id=${used.id}`);
    return {
      ok: false,
      message: "This payment slip has already been used. Each transaction can only be redeemed once. Contact support if you believe this is an error.",
      data: { duplicateOf: used.id },
    };
  }
  const hers = (x) =>
    (userId && Number(x.UserId) === Number(userId)) ||
    (link && Number(x.magicPaymentLinkId) === Number(link.id)) ||
    (link && last10(link.phone).length === 10 && last10(dataOf(x).payerPhone) === last10(link.phone));
  const unclear = (x) => String(dataOf(x).rejectReason || "").trim().toLowerCase() === AGAIN;
  const bad = before.find((x) => !unclear(x) || !hers(x));
  if (bad) {
    return {
      ok: false,
      message: "This payment slip was not approved before, so it can't be used again. Please contact support.",
      data: { duplicateOf: bad.id, rejected: true },
    };
  }
  return { ok: true, recheck: true };
}

const RECHECK_REASON = "Sent again after \"Photo not clear\" — please check it by hand";
module.exports = { check, RECHECK_REASON };
