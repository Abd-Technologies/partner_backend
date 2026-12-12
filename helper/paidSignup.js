/**
 * paidSignup.js — she paid on the payment page before she had an app account
 * (Dec 2026). When she taps "Continue with Google / Apple" with the email she
 * gave there, her account is made on the spot and her plan starts, so she
 * skips the sign-up form and questions.
 *
 * Only for a payment that already passed (waitingForSignup) and isn't anyone's
 * yet. The plan itself is started by helper/paymentClaims.js (User afterCreate).
 */
const bcrypt = require("bcryptjs");
const crypto = require("crypto");

const nameFrom = (email) => {
  const w = (String(email).split("@")[0].match(/[a-z]{3,}/i) || [""])[0].slice(0, 20);
  return w ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : "Member";
};

/** Her payment waiting for this email: the payment link, or null. */
async function waitingLink(email) {
  const { MagicPaymentLink, PlanImage } = require("../models");
  const links = await MagicPaymentLink.findAll({ where: { email, status: "redeemed", UserId: null }, order: [["id", "DESC"]], limit: 5 });
  for (const link of links) {
    const img = link.redeemedPlanImageId ? await PlanImage.findByPk(link.redeemedPlanImageId) : null;
    let d = img && img.ocrData;
    if (typeof d === "string") { try { d = JSON.parse(d); } catch (_) { d = null; } }
    if (img && !img.UserId && img.status && d && d.waitingForSignup === true && !d.planStartedAt) return link;
  }
  return null;
}

/** Her new account with its plan running, or null (nothing paid: normal sign-up). */
async function createFor(rawEmail, { timeZone, name, method } = {}) {
  const email = String(rawEmail || "").trim().toLowerCase();
  if (!email.includes("@")) return null;
  const link = await waitingLink(email);
  if (!link) return null;
  const { User } = require("../models");
  if (await User.findOne({ where: { email } })) return null;
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  const phoneTaken = link.phone && (await User.findOne({ where: { phone: link.phone }, attributes: ["id"] }));
  const user = await User.create({
    firstName: (parts[0] || nameFrom(email)).slice(0, 60),
    lastName: parts.slice(1).join(" ").slice(0, 60),
    email,
    phone: phoneTaken ? null : link.phone || null,
    timeZone: timeZone || null,
    userType: "User",
    status: false,
    // Nobody knows it; "forgot password" sets a real one if she wants.
    password: await bcrypt.hash(crypto.randomBytes(24).toString("hex"), 10),
    onboardingDoneAt: new Date(), // paid: her health form asks, not the sign-up questions
    ...require("./growthTracking").signupInfo({ signupMethod: method, signupSource: "payment_page" }),
  });
  // Her plan starts right after the sign-up is saved: give it a moment.
  for (let i = 0; i < 20; i++) {
    await user.reload();
    if (user.status) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!user.status) console.error(`[paidSignup] plan not started yet for user ${user.id} (link ${link.id})`);
  return user;
}

module.exports = { createFor, waitingLink };
