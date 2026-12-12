// Renewal reminders and grace-period pushes (Dec 2026). Daily 10:05 PKT.
//
// Before the end of a paid package:
//   planEndsTomorrow  her package ends in 24 to 48 hours
//   planEndsToday     her package ends within the next 24 hours
// After it ends (10 day grace, helper/packageChange.js):
//   graceDay1         day 0 or 1 after: "your progress is saved for 10 days"
//   graceDay8         day 7 or 8 after: "2 days left to keep your meal plan"
//
// Each fires once per package (per end date for grace). Skipped when she
// already renewed (another live paid package ends later), when the package
// is paused or cancelled, while a payment of hers is waiting for approval,
// and for free-trial / system plans. The one-a-day marketing limit lives in
// helper/notification.js (NUDGE_TYPES).

const { Op } = require("sequelize");
const sendNotification = require("./notification");

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const PAID_PLAN_WHERE = {
  [Op.and]: [
    { title: { [Op.ne]: "Free Trial" } },
    { title: { [Op.notLike]: "system%" } },
    { title: { [Op.notLike]: "%trial%" } },
  ],
};

const COPY = {
  planEndsTomorrow: {
    title: "Your plan ends tomorrow",
    body: "Renew today to keep your dietitian, your classes and your progress going without a break.",
  },
  planEndsToday: {
    title: "Last day of your plan",
    body: "Your plan ends tonight. Renew now so your routine and your progress stay with you.",
  },
  graceDay1: {
    title: "Your plan has ended",
    body: "Your meal plan and progress are saved for 10 days. Renew any time before then to pick up where you left off.",
  },
  graceDay8: {
    title: "2 days left to keep your progress",
    body: "Renew in the next 2 days to keep your meal plan, check-ins and dietitian. After that you'll start fresh.",
  },
};

async function sentSince(userId, type, since) {
  const { UserNotification } = require("../models");
  const row = await UserNotification.findOne({
    where: { userId, type, createdAt: { [Op.gte]: since } },
    attributes: ["id"],
  });
  return !!row;
}

/** True while a payment slip of hers is waiting for approval. */
async function hasPendingPayment(userId) {
  const { PlanImage } = require("../models");
  const row = await PlanImage.findOne({
    where: { UserId: userId, status: true },
    attributes: ["id"],
  });
  return !!row;
}

async function pushTo(userId, type, extra = {}) {
  const { User } = require("../models");
  const user = await User.findByPk(userId, { attributes: ["id", "deviceToken", "userType"] });
  if (!user || !user.deviceToken || (user.userType && user.userType !== "User")) return false;
  await sendNotification([user.deviceToken], COPY[type], { type, ...extra });
  return true;
}

async function paidPlans(where) {
  const { UserPlan, Plan } = require("../models");
  return UserPlan.findAll({
    where: { isTrial: { [Op.not]: true }, ...where },
    include: [{ model: Plan, required: true, where: PAID_PLAN_WHERE, attributes: ["id"] }],
    attributes: ["id", "userId", "expireDate", "buyingDate", "frozenAt", "cancelledAt", "status"],
  });
}

async function sendRenewalReminders(now = new Date()) {
  let sent = 0;

  // ── Before the end ────────────────────────────────────────────────────
  const live = await paidPlans({ status: true, cancelledAt: null, expireDate: { [Op.gt]: now } });
  const lastByUser = new Map();
  for (const p of live) {
    const cur = lastByUser.get(p.userId);
    if (!cur || new Date(p.expireDate) > new Date(cur.expireDate)) lastByUser.set(p.userId, p);
  }
  for (const plan of lastByUser.values()) {
    try {
      if (plan.frozenAt) continue;
      const hoursLeft = (new Date(plan.expireDate).getTime() - now.getTime()) / HOUR;
      const type = hoursLeft <= 24 ? "planEndsToday" : hoursLeft <= 48 ? "planEndsTomorrow" : null;
      if (!type) continue;
      const since = plan.buyingDate || new Date(now.getTime() - 400 * DAY);
      if (await sentSince(plan.userId, type, since)) continue;
      if (await hasPendingPayment(plan.userId)) continue;
      if (await pushTo(plan.userId, type, { userPlanId: String(plan.id) })) sent++;
    } catch (e) {
      console.error("[renewal-reminders] before end:", e.message);
    }
  }

  // ── Grace period ──────────────────────────────────────────────────────
  const from = new Date(now.getTime() - 9 * DAY);
  const ended = await paidPlans({
    [Op.or]: [
      { expireDate: { [Op.gte]: from, [Op.lte]: now } },
      { cancelledAt: { [Op.gte]: from, [Op.lte]: now } },
    ],
  });
  const endOf = (p) => new Date(p.cancelledAt || p.expireDate);
  const endedByUser = new Map();
  for (const p of ended) {
    const cur = endedByUser.get(p.userId);
    if (!cur || endOf(p) > endOf(cur)) endedByUser.set(p.userId, p);
  }
  for (const plan of endedByUser.values()) {
    try {
      if (lastByUser.has(plan.userId)) continue; // renewed: a live package runs
      const end = endOf(plan);
      const daysSince = Math.floor((now.getTime() - end.getTime()) / DAY);
      const type = daysSince <= 1 ? "graceDay1" : daysSince >= 7 && daysSince <= 8 ? "graceDay8" : null;
      if (!type) continue;
      if (await sentSince(plan.userId, type, end)) continue;
      if (await hasPendingPayment(plan.userId)) continue;
      if (await pushTo(plan.userId, type, { userPlanId: String(plan.id) })) sent++;
    } catch (e) {
      console.error("[renewal-reminders] grace:", e.message);
    }
  }
  return sent;
}

module.exports = { sendRenewalReminders, hasPendingPayment };
