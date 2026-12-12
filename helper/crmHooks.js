// CRM hooks (Nov 2026): turn model changes into CRM events, from ONE place,
// so every path is covered (app sign-up, admin "add user", web sign-up,
// user / admin / cron freeze, hourly expiry, cancel...). Wired in
// models/User.js and models/UserPlan.js. Sends only after the database
// transaction commits, so a rolled-back change never reaches the CRM.
// Never throws. helper/crmEvents.js does the queueing + sending.
const { Op } = require("sequelize");
const crm = () => require("./crmEvents");
const models = () => require("../models");

function afterCommit(options, fn) {
  const run = () => Promise.resolve().then(fn).catch((e) => console.error("[crmHooks]", e.message));
  let t = options && options.transaction;
  // findOrCreate inside a transaction makes an inner one that never "commits";
  // wait for the real one (trial starts never reached the CRM, Dec 2026).
  while (t && t.parent) t = t.parent;
  if (t && typeof t.afterCommit === "function") t.afterCommit(run);
  else setImmediate(run);
}

const isCustomer = (u) => String((u && u.userType) || "").trim().toLowerCase() === "user";
const fullName = (u) => [u.firstName, u.lastName].filter(Boolean).join(" ").trim() || null;
const ms = (d) => (d ? new Date(d).getTime() : 0);

function who(u) {
  return {
    app_user_id: u.id,
    name: fullName(u),
    email: u.email || null,
    phone: u.phone || null,
  };
}

// ── User ──────────────────────────────────────────────────────
function userCreated(user, options) {
  if (!isCustomer(user)) return;
  afterCommit(options, () =>
    crm().emit("user_signup", {
      ...who(user),
      firstName: user.firstName || null,
      lastName: user.lastName || null,
      timezone: user.timeZone || null,
      mainGoal: user.mainGoal || null,
      onboarding_done: !!user.onboardingDoneAt,
      signup_source: user.signupSource || null,
      // Signed ref from the rep's signup link (CRM checks it): links her to
      // her WhatsApp lead whatever phone she typed.
      crm_ref: user._crmRef || null,
    }, `user-${user.id}-signup`)
  );
}

function userUpdated(user, options) {
  if (!isCustomer(user)) return;
  // Finished the sign-up questions.
  if (user.changed("onboardingDoneAt") && !user.previous("onboardingDoneAt") && user.onboardingDoneAt) {
    afterCommit(options, () =>
      crm().emit("onboarding_completed", {
        ...who(user),
        main_goal: user.mainGoal || null,
        health_conditions: user.healthConditions || null,
        age: user.age || null,
        weight: user.weight || null,
        height: user.height || null,
      }, `user-${user.id}-onboarded`)
    );
  }
  // Name / email / phone changed: a phone added later lets the CRM match
  // her to her WhatsApp conversation.
  // mainGoal too (Nov 2026): the goal she picks in the app is her goal in the
  // CRM, so a change made after sign-up (e.g. the home screen's "Set goal")
  // must reach it.
  const keys = ["firstName", "lastName", "email", "phone", "timeZone", "mainGoal"].filter((k) => user.changed(k));
  if (keys.length) {
    const p = { app_user_id: user.id };
    if (keys.includes("firstName") || keys.includes("lastName")) p.name = fullName(user);
    if (keys.includes("email") && user.email) p.email = user.email;
    if (keys.includes("phone") && user.phone) p.phone = user.phone;
    if (keys.includes("timeZone") && user.timeZone) p.timezone = user.timeZone;
    // Sent only after sign-up; during it, onboarding_completed carries the goal.
    if (keys.includes("mainGoal") && user.mainGoal && user.onboardingDoneAt) p.mainGoal = user.mainGoal;
    if (Object.keys(p).length > 1) {
      afterCommit(options, () => crm().emit("profile_updated", p, `user-${user.id}-profile-${Date.now()}`));
    }
  }
}

// ── UserPlan ──────────────────────────────────────────────────
async function planInfo(plan) {
  const { Plan, User } = models();
  const [p, u] = await Promise.all([
    plan.PlanId ? Plan.findByPk(plan.PlanId, { attributes: ["id", "title"] }) : null,
    User.findByPk(plan.userId, { attributes: ["id", "firstName", "lastName", "email", "phone", "userType"] }),
  ]);
  return { plan: p, user: u };
}

/** Does she still have another live paid plan? Then nothing "ended". */
async function hasOtherPaidPlan(plan) {
  const { UserPlan } = models();
  const other = await UserPlan.findOne({
    where: {
      userId: plan.userId,
      id: { [Op.ne]: plan.id },
      status: true,
      isTrial: { [Op.not]: true },
      cancelledAt: null,
      expireDate: { [Op.gt]: new Date() },
      [Op.or]: [{ planStatus: null }, { planStatus: { [Op.notIn]: ["expired", "cancelled", "completed"] } }],
    },
    attributes: ["id"],
  });
  return !!other;
}

function planCreated(plan, options) {
  if (!plan.isTrial) return; // paid plans are sent by helper/purchaseLedger.js
  afterCommit(options, async () => {
    const { plan: p, user } = await planInfo(plan);
    if (!user || !isCustomer(user)) return;
    await crm().emit("trial_started", {
      ...who(user),
      plan_id: plan.PlanId || null,
      plan_title: p ? p.title : null,
      started_at: plan.buyingDate || new Date(),
      // The real trial length (her placeholder plan itself lives 90 days).
      expires_at: new Date(ms(plan.buyingDate || Date.now()) + require("./trialState").getTrialDays() * 86400000),
    }, `plan-${plan.id}-trial-started`);
  });
}

function planUpdated(plan, options) {
  const events = [];
  if (plan.changed("frozenAt") && !plan.isTrial) {
    const before = plan.previous("frozenAt");
    if (!before && plan.frozenAt) {
      const until = plan.freezeDays ? new Date(ms(plan.frozenAt) + plan.freezeDays * 86400000) : null;
      events.push(["subscription_frozen", { frozen_at: plan.frozenAt, frozen_until: until, freeze_days: plan.freezeDays || null }, `plan-${plan.id}-frozen-${ms(plan.frozenAt)}`]);
    } else if (before && !plan.frozenAt) {
      events.push(["subscription_unfrozen", { new_expires_at: plan.expireDate || null }, `plan-${plan.id}-unfrozen-${ms(before)}`]);
    }
  }
  if (plan.changed("planStatus") && ["expired", "cancelled"].includes(plan.planStatus)) {
    // A trial's plan row is a 90 day placeholder, so its end means nothing;
    // the CRM ends the trial itself, hourly (planSync endTrials).
    // Cancelled, then its date passes: she was already told, not a second ending.
    if (!plan.isTrial && plan.previous("planStatus") !== "cancelled") {
      events.push(["subscription_expired", { reason: plan.planStatus, expired_at: plan.expireDate || null, _checkOther: true },
        `plan-${plan.id}-${plan.planStatus}-${ms(plan.expireDate)}`]);
    }
  }
  if (!events.length) return;

  afterCommit(options, async () => {
    const { plan: p, user } = await planInfo(plan);
    if (!user || !isCustomer(user)) return;
    for (const [type, extra, id] of events) {
      const { _checkOther, ...rest } = extra;
      // Old plan ran out but she renewed onto another one: not an ending.
      if (_checkOther && (await hasOtherPaidPlan(plan))) continue;
      // The old "Free Trial" package ending is not a paid plan ending.
      if (_checkOther && /^free trial$/i.test(String((p && p.title) || "").trim())) continue;
      await crm().emit(type, { ...who(user), plan_id: plan.PlanId || null, plan_title: p ? p.title : null, ...rest }, id);
    }
  });
}

// ── Purchases (called from helper/purchaseLedger.js purchased()) ──
async function purchased(row, img) {
  try {
    const { UserPlan, User } = models();
    const [user, up] = await Promise.all([
      User.findByPk(row.userId, { attributes: ["id", "firstName", "lastName", "email", "phone", "userType"] }),
      row.userPlanId ? UserPlan.findByPk(row.userPlanId, { attributes: ["id", "buyingDate", "expireDate"] }) : null,
    ]);
    if (!user) return;
    // The currency she paid in ("AED"), not always rupees.
    const { currency } = await require("./rupees")
      .linkPrice({ PlanId: row.planId, PriceDurationId: img && img.PriceDurationId, listPrice: row.listPrice || row.amount })
      .catch(() => ({ currency: "PKR" }));
    await crm().emit("subscription_started", {
      ...who(user),
      plan_id: row.planId || null,
      plan_title: row.planTitle || null,
      plan_type: row.planType || null,
      kind: row.kind, // new / renewal / upgrade / switch
      amount: row.amount || 0,
      currency,
      days: row.days || null,
      plan_duration_months: row.days ? Math.max(1, Math.round(row.days / 30)) : null,
      method: row.method || null,
      // Why the price was lower: "Trial offer 20%", "campaign:<key>" or null.
      discount_reason: (img && img.discountReason) || null,
      list_price: row.listPrice || null,
      started_at: (up && up.buyingDate) || row.purchasedAt,
      expires_at: (up && up.expireDate) || null,
      sales_rep_partner_id: row.salesRepId || null,
    }, `purchase-${row.id}`);
  } catch (e) {
    console.error("[crmHooks] purchased:", e.message);
  }
}

/**
 * Dec 2026: she paid on her payment link (slip uploaded or online) — tell the
 * CRM at once, before any plan starts, so it stops asking her to pay.
 *   status: verified | verified_waiting_signup | pending_review
 *   method: slip | directpay
 */
async function paymentLinkUpdate(link, img, { status, method = "slip" } = {}) {
  try {
    if (!link || !img) return;
    await crm().emit("payment_link_update", {
      app_user_id: img.UserId || link.UserId || null,
      crm_lead_id: link.crmLeadId || null,
      token: link.token,
      phone: link.phone || null,
      email: link.email || null,
      status,
      method,
      amount: Number(link.paidAmount) || null,
      currency: "PKR",
      plan_id: link.PlanId || null,
      price_duration_id: link.PriceDurationId || null,
      offer_key: link.offerKey || null,
      plan_image_id: img.id,
    }, `paylink-${link.id}-${img.id}${method === "admin" ? "-approved" : ""}`);
  } catch (e) {
    console.error("[crmHooks] paymentLinkUpdate:", e.message);
  }
}

/** Slip / payment rejected by the team. */
async function paymentRejected(img, adminId, rejectReason = null) {
  try {
    if (!img) return;
    if (!img.UserId) {
      // No app account yet (payment page / WhatsApp): the CRM knows her by her link.
      const link = img.magicPaymentLinkId ? await models().MagicPaymentLink.findByPk(img.magicPaymentLinkId) : null;
      if (link) {
        await crm().emit("payment_link_update", {
          app_user_id: null, crm_lead_id: link.crmLeadId || null, token: link.token,
          phone: link.phone || null, email: link.email || null, status: "rejected", reject_reason: rejectReason, method: "slip", plan_image_id: img.id,
        }, `paylink-${link.id}-${img.id}-rejected`);
      }
      return;
    }
    const { User, Plan } = models();
    const [user, p] = await Promise.all([
      User.findByPk(img.UserId, { attributes: ["id", "firstName", "lastName", "email", "phone", "userType"] }),
      img.PlanId ? Plan.findByPk(img.PlanId, { attributes: ["id", "title"] }) : null,
    ]);
    if (!user || !isCustomer(user)) return;
    await crm().emit("payment_failed", {
      ...who(user),
      plan_id: img.PlanId || null,
      plan_title: p ? p.title : null,
      amount: img.paidAmount || Number(img.price) || null,
      currency: "PKR",
      reason: "slip_rejected",
      reject_reason: rejectReason,
    }, `slip-${img.id}-rejected`);
  } catch (e) {
    console.error("[crmHooks] paymentRejected:", e.message);
  }
}

// ── She attended a class (Nov 2026) ───────────────────────────
// Called when she leaves a class (classPresenceController). Counts once per
// woman, per class, per Pakistan day, and only past the attendance rule
// (TRIAL_ATTENDANCE_MIN_SECONDS, 5 min by default), the same rule the app
// uses for trial attendance. The CRM keeps her class count, last class and,
// during a trial, how many trial classes she has done.
function classAttended({ userId, slotId = null, attendedAt = new Date(), seconds = 0, trialDay = null, journey = null }) {
  setImmediate(async () => {
    try {
      const { User } = models();
      const u = await User.findOne({ where: { id: userId }, attributes: ["id", "email", "phone", "firstName", "lastName", "userType"], raw: true });
      if (!u || !isCustomer(u)) return;
      // Her real trial classes (the old day 1/2/3 fields are never filled now).
      const { TrialJourney } = models();
      const j = journey || (TrialJourney ? await TrialJourney.findOne({ where: { userId, convertedAt: null } }) : null);
      const trialDone = j && j.startedAt ? await require("./trialClasses").countTrialClassesAttended(userId, j).catch(() => null) : null;
      const day = new Date(ms(attendedAt) + 5 * 3600 * 1000).toISOString().slice(0, 10);
      await crm().emit("class_attended", {
        ...who(u),
        attended_at: attendedAt,
        minutes: Math.ceil((Number(seconds) || 0) / 60),
        slot_id: slotId,
        trial_day: trialDay,
        trial_classes_attended: trialDone,
      }, `class-${u.id}-${slotId || 0}-${day}`);
    } catch (e) {
      console.warn("[crmHooks] classAttended:", e.message);
    }
  });
}

// ── She used the app today (once a day per woman) ─────────────
// Called on every signed-in app request (helper/authToken.js verifyAccess),
// so it must be cheap and never throw. Sends "user_login" to the CRM at most
// once per woman per Pakistan day: an in-memory note stops repeats in this
// process, and the outbox key user-<id>-active-<day> stops repeats across
// processes. The CRM records her as active and, if it has never heard of her
// (an app user from before the CRM), creates her lead.
const seenToday = new Map(); // userId -> "YYYY-MM-DD" (PKT)
const pktDay = () => new Date(Date.now() + 5 * 3600 * 1000).toISOString().slice(0, 10);

function dailyActive(user) {
  try {
    if (!user || !isCustomer(user)) return;
    const day = pktDay();
    const key = String(user.id);
    if (seenToday.get(key) === day) return;
    seenToday.set(key, day);
    if (seenToday.size > 50000) for (const [k, d] of seenToday) if (d !== day) seenToday.delete(k);
    setImmediate(async () => {
      try {
        const { User } = require("../models");
        const u = await User.findOne({
          where: { id: user.id },
          attributes: ["id", "email", "phone", "firstName", "lastName", "timeZone", "userType"],
          raw: true,
        });
        if (!u) return;
        // An existing app user who paid on WhatsApp: attach + start her plan.
        await require("./paymentClaims").claimFor(u).catch((e) => console.warn("[crmHooks] claim:", e.message));
        await crm().emit("user_login", { ...who(u), timezone: u.timeZone || null, active_day: day }, `user-${u.id}-active-${day}`);
      } catch (e) {
        console.warn("[crmHooks] dailyActive:", e.message);
      }
    });
  } catch (_) { /* never break a request over this */ }
}

/** Her trial gift started: Fiza and her rep may now talk about it. */
function trialGift(user, offer, text) {
  crm().emit("trial_gift", {
    ...who(user), percent: offer.percent, ends_at: offer.expiresAt, text,
  }, `trial-gift-${offer.id}`).catch((e) => console.error("[crmHooks] trialGift:", e.message));
}

module.exports = { trialGift, userCreated, userUpdated, planCreated, planUpdated, purchased, paymentRejected, paymentLinkUpdate, dailyActive, classAttended };
