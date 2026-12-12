// Renewal reminders (Dec 2026). Daily 10:05 PKT.
//
// Before the end of a paid package:
//   planEndsTomorrow  her package ends in 24 to 48 hours
//   planEndsToday     her package ends within the next 24 hours
// After it ends: the grace-period pushes (graceDay1, graceDay8, graceLastDay)
// moved to helper/notifications/lifecycle.js (Dec 2026), so one file owns
// everything after a plan ends.
//
// Each fires once per package. Skipped when she
// already renewed (another live paid package ends later), when the package
// is paused or cancelled, while a payment of hers is waiting for approval,
// and for free-trial / system plans. The one-a-day marketing limit lives in
// helper/notification.js (NUDGE_TYPES).

const { Op } = require("sequelize");
const sendNotification = require("./notification");

const moment = require("moment-timezone");
const HOUR = 60 * 60 * 1000;
const PKT_TZ = "Asia/Karachi";
const TONIGHT_HOUR = 10;          // "Your plan ends tonight" from 10 AM her time
const TOMORROW_HOUR = 19;         // "Your plan ends tomorrow" from 7 PM her time
const TOMORROW_UNTIL_HOUR = 23;   // not later than 11 PM (her quiet hours start 11:30)
const SEND_UNTIL_HOUR = 20;

async function tzOf(userId) {
  const { User } = require("../models");
  const u = await User.findByPk(userId, { attributes: ["timeZone"] });
  return u && u.timeZone && moment.tz.zone(u.timeZone) ? u.timeZone : PKT_TZ;
}

// Her last calendar day. A plan that runs out in the small hours (before
// 6 AM) really ended the evening before.
function herLastDay(expireDate, tz) {
  return moment(new Date(expireDate).getTime() - 6 * HOUR).tz(tz).startOf("day");
}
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
    body: "Renew today so nothing stops. Everything you built on this plan carries over to the next one.",
  },
  planEndsToday: {
    title: "Your plan ends tonight",
    body: "Renew today and tomorrow starts as normal, with your routine and progress carried over.",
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
      // Dec 2026: her own time zone. "Ends tomorrow" from 7 PM the evening
      // before, "ends tonight" from 10 AM on her last day (hourly job).
      const tz = await tzOf(plan.userId);
      const left = herLastDay(plan.expireDate, tz).diff(moment(now).tz(tz).startOf("day"), "days");
      const hour = moment(now).tz(tz).hour();
      const type = left === 0 && hour >= TONIGHT_HOUR && hour < SEND_UNTIL_HOUR ? "planEndsToday"
        : left === 1 && hour >= TOMORROW_HOUR && hour < TOMORROW_UNTIL_HOUR ? "planEndsTomorrow"
        : null;
      if (!type) continue;
      const since = plan.buyingDate || new Date(now.getTime() - 400 * DAY);
      if (await sentSince(plan.userId, type, since)) continue;
      if (await hasPendingPayment(plan.userId)) continue;
      if (await pushTo(plan.userId, type, { userPlanId: String(plan.id) })) sent++;
    } catch (e) {
      console.error("[renewal-reminders] before end:", e.message);
    }
  }

  // Grace-period pushes: helper/notifications/lifecycle.js (Dec 2026).
  return sent;
}

/**
 * Renewal emails, once a day with the pushes above (Dec 2026):
 *   3 days before the end   planEndingSoon
 *   on the last day         planEndsToday
 * Same rules as the pushes: not if she renewed, paused, cancelled or has a
 * payment waiting. Days are Pakistan days, so each goes out once.
 */
const EMAIL_DAYS = 3;
async function sendRenewalEmails(now = new Date()) {
  const { User, Plan } = require("../models");
  const mail = require("./mailer");
  const PKT = 5 * HOUR;
  const dayNo = (d) => Math.floor((new Date(d).getTime() + PKT) / DAY);
  const today = dayNo(now);
  const live = await paidPlans({ status: true, cancelledAt: null, expireDate: { [Op.gte]: new Date(today * DAY - PKT) } });
  const last = new Map();
  for (const pl of live) {
    const cur = last.get(pl.userId);
    if (!cur || new Date(pl.expireDate) > new Date(cur.expireDate)) last.set(pl.userId, pl);
  }
  const base = String(process.env.OFFER_PAGE_BASE_URL || "").replace(/\/+$/, "");
  let sent = 0;
  for (const pl of last.values()) {
    try {
      const left = dayNo(pl.expireDate) - today;
      const kind = left === 0 ? "planEndsToday" : left === EMAIL_DAYS ? "planEndingSoon" : null;
      if (!kind || pl.frozenAt) continue;
      const user = await User.findByPk(pl.userId, { attributes: ["email", "firstName", "timeZone", "userType"] });
      if (!user || !user.email || (user.userType && user.userType !== "User")) continue;
      if (await hasPendingPayment(pl.userId)) continue;
      const plan = await Plan.findByPk(pl.Plan.id, { attributes: ["title"] });
      // The web page shows Pakistan prices: the button is for women in Pakistan.
      const inPakistan = !user.timeZone || user.timeZone === "Asia/Karachi";
      const ok = await mail.send(user.email, kind, {
        name: user.firstName, plan: plan ? String(plan.title).replace(/\s*\([^)]*\)/g, "") : null,
        until: mail.day(pl.expireDate), days: EMAIL_DAYS, url: inPakistan && /^https:/.test(base) ? `${base}/` : null,
      });
      if (ok) sent++;
    } catch (e) {
      console.error("[renewal-emails]", e.message);
    }
  }
  return sent;
}

module.exports = { sendRenewalEmails, sendRenewalReminders, hasPendingPayment, PAID_PLAN_WHERE, tzOf, herLastDay };
