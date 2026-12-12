// "Your results" recap before renewal (Dec 2026). Daily 10:05 PKT, with
// the renewal reminders (jobs/scheduler.js).
//
// In the last week of a paid package (3 to 6 days left) she gets ONE push
// that adds up what she did on this package, then leads to Plans:
//   "Your month with Fit Her"
//   "You joined 12 live classes, did 4 weekly check-ins and lost 2.1 kg.
//    Renew before 18 Dec to keep going without a break."
//
// Only real numbers from the app: class days (helper/attendanceStats.js),
// weekly check-ins, and the weight change between her first and latest
// check-in on this package, shown only when it moved the way her goal wants
// (0.5 kg or more). Nothing to show (no class and no weight progress): no push; the
// "ends tomorrow / today" reminders still go.
//
// Once per package. Skipped when she renewed (another live paid package
// ends later), the package is paused, or a payment of hers is waiting.
// Counts as her one marketing push of the day (helper/notification.js).

const { Op } = require("sequelize");
const moment = require("moment-timezone");

const DAY = 24 * 60 * 60 * 1000;
const PKT = "Asia/Karachi";
const MIN_DAYS_LEFT = 3;
const MAX_DAYS_LEFT = 6;
const MIN_WEIGHT_KG = 0.5;
const MIN_CLASSES = 3;

/** Which way her weight should move: "down" | "up" | null. */
function goalDirection(user) {
  const d = String((user && user.weightGoalDirection) || "").toLowerCase();
  if (d === "lose") return "down";
  if (d === "gain") return "up";
  const g = String((user && user.mainGoal) || "").toLowerCase();
  if (/lose|loss|slim|fat/.test(g)) return "down";
  if (/gain/.test(g)) return "up";
  return null;
}

/** What she did on this package: { classes, checkins, weightKg (signed, or null) }. */
async function statsFor(user, plan, now = new Date()) {
  const { WeeklyCheckin } = require("../models");
  const start = new Date(plan.buyingDate || plan.createdAt || now.getTime() - 30 * DAY);
  const spanDays = Math.max(1, Math.ceil((now.getTime() - start.getTime()) / DAY) + 1);
  const startKey = moment(start).tz(PKT).format("YYYY-MM-DD");

  const days = await require("./attendanceStats").attendedDays(user.id, spanDays);
  const classes = [...days].filter((d) => d >= startKey).length;

  const rows = await WeeklyCheckin.findAll({
    where: { userId: user.id, weekDate: { [Op.gte]: startKey } },
    attributes: ["weekDate", "weightKg", "userPlanId"],
    order: [["weekDate", "ASC"]],
  });
  // Check-ins she filled in herself on this package (old weight-log rows have no userPlanId).
  const checkins = rows.filter((r) => r.userPlanId != null).length;
  const weights = rows.map((r) => Number(r.weightKg)).filter((w) => w > 25 && w < 300);
  let weightKg = null;
  if (weights.length >= 2) weightKg = Math.round((weights[weights.length - 1] - weights[0]) * 10) / 10;
  return { classes, checkins, weightKg };
}

/** "Your month" / "Your 2 months" / "Your 3 weeks" from the package length in days. */
function periodWords(days) {
  if (days >= 25) {
    const m = Math.max(1, Math.round(days / 30));
    return m === 1 ? "month" : `${m} months`;
  }
  const w = Math.max(1, Math.round(days / 7));
  return w === 1 ? "week" : `${w} weeks`;
}

/**
 * The push text, or null when there is nothing worth calling a result.
 * Shown only when she joined MIN_CLASSES+ classes or her weight moved the way
 * her goal wants (0.5 kg+). Weight that went the wrong way, didn't move, or a
 * goal that isn't about weight: weight is left out, never shown as a loss.
 * Check-ins are added only next to a real result, never on their own.
 */
function copyFor(stats, { days, endsOn, direction }) {
  const said = [];
  const classesOk = stats.classes >= MIN_CLASSES;
  const w = stats.weightKg;
  const weightOk = w != null && direction && Math.abs(w) >= MIN_WEIGHT_KG && (direction === "down" ? w < 0 : w > 0);
  if (!classesOk && !weightOk) return null;
  if (classesOk) said.push(`joined ${stats.classes} live classes`);
  if (stats.checkins >= 2) said.push(`did ${stats.checkins} weekly check-ins`);
  if (weightOk) said.push(`${direction === "down" ? "lost" : "gained"} ${Math.abs(w)} kg`);
  const list = said.length === 1 ? said[0] : `${said.slice(0, -1).join(", ")} and ${said[said.length - 1]}`;
  return {
    title: `Your ${periodWords(days)} with Fit Her`,
    body: `You ${list}. Renew before ${endsOn} to keep going without a break.`,
  };
}

async function sentForPlan(userId, since) {
  const { UserNotification } = require("../models");
  return !!(await UserNotification.findOne({
    where: { userId, type: "renewalRecap", createdAt: { [Op.gte]: since } },
    attributes: ["id"],
  }));
}

/**
 * Sends the recap to everyone due. `dryRun` = work out who and what, send
 * nothing (returns the list).
 */
async function sendRenewalRecaps({ now = new Date(), dryRun = false, anyHour = false } = {}) {
  const { UserPlan, Plan, User } = require("../models");
  const { PAID_PLAN_WHERE, hasPendingPayment } = require("./renewalReminders");
  const sendNotification = require("./notification");

  const live = await UserPlan.findAll({
    where: { isTrial: { [Op.not]: true }, status: true, cancelledAt: null, expireDate: { [Op.gt]: now } },
    include: [{ model: Plan, required: true, where: PAID_PLAN_WHERE, attributes: ["id"] }],
    attributes: ["id", "userId", "expireDate", "buyingDate", "createdAt", "frozenAt"],
  });
  // Her package that ends last: if it isn't in its last week, she renewed.
  const lastByUser = new Map();
  for (const p of live) {
    const cur = lastByUser.get(p.userId);
    if (!cur || new Date(p.expireDate) > new Date(cur.expireDate)) lastByUser.set(p.userId, p);
  }

  const out = [];
  for (const plan of lastByUser.values()) {
    try {
      if (plan.frozenAt) continue;
      const daysLeft = (new Date(plan.expireDate).getTime() - now.getTime()) / DAY;
      if (daysLeft < MIN_DAYS_LEFT || daysLeft > MAX_DAYS_LEFT + 1) continue;
      const since = plan.buyingDate || plan.createdAt || new Date(now.getTime() - 400 * DAY);
      if (await sentForPlan(plan.userId, since)) continue;
      if (await hasPendingPayment(plan.userId)) continue;
      const user = await User.findByPk(plan.userId, {
        attributes: ["id", "deviceToken", "userType", "mainGoal", "weightGoalDirection", "timeZone"],
      });
      if (!user || !user.deviceToken || (user.userType && user.userType !== "User")) continue;
      // Dec 2026: 10 AM to 8 PM her time (hourly job).
      if (!anyHour) {
        const tz = user.timeZone && moment.tz.zone(user.timeZone) ? user.timeZone : "Asia/Karachi";
        const h = moment(now).tz(tz).hour();
        if (h < 10 || h >= 20) continue;
      }

      const stats = await statsFor(user, plan, now);
      const start = new Date(plan.buyingDate || plan.createdAt || now);
      const days = Math.round((new Date(plan.expireDate).getTime() - start.getTime()) / DAY);
      const tz = user.timeZone && moment.tz.zone(user.timeZone) ? user.timeZone : PKT;
      const endsOn = moment(plan.expireDate).tz(tz).format("D MMM");
      const copy = copyFor(stats, { days, endsOn, direction: goalDirection(user) });
      if (!copy) continue;
      out.push({ userId: user.id, userPlanId: plan.id, ...copy });
      if (!dryRun) {
        await sendNotification([user.deviceToken], copy, { type: "renewalRecap", userPlanId: String(plan.id) });
      }
    } catch (e) {
      console.error("[renewal-recap]", plan.userId, e.message);
    }
  }
  return dryRun ? out : out.length;
}

module.exports = { sendRenewalRecaps, statsFor, copyFor, goalDirection };
