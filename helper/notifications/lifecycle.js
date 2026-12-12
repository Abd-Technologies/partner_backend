/**
 * Channel: Lifecycle — paid plan churned
 *
 * Two sub-segments, both userType='User', status=false, paid UserPlan history:
 *
 *   Mid-package  — plan expireDate > today (account deactivated while active).
 *                  Three urgency tiers unlock as daysLeft decreases.
 *
 *   Grace        — paid plan ended 0–9 days ago, not renewed (Dec 2026,
 *                  moved here from helper/renewalReminders.js): day 1,
 *                  day 8 ("2 days left"), day 9 ("last day"). Any account status.
 *
 *   Post-package — most recent paid plan expired 11–90 days ago.
 *                  Four time buckets fire in sequence as daysSince grows.
 *
 * Everything after a paid plan ends lives in this one file.
 *
 * Dedup: hasEverSent() per type — each tier/bucket fires exactly ONCE, ever.
 * Phase hooks appended when UserCycleData is set.
 * Runs daily at 10:00 PKT.
 */

const { Op } = require('sequelize');
const moment = require('moment-timezone');
const { User, UserPlan, Plan } = require('../../models');
const sendNotification = require('../notification');
const { buildBody, getPhase, hasEverSent } = require('./_shared');

// ─── Mid-package urgency tiers ────────────────────────────────────────────────
// Dynamic title/body functions receive daysLeft at runtime.

const MID_PACKAGE_TIERS = [
  {
    minDaysLeft: 30,
    maxDaysLeft: Infinity,
    type:  'midPackageComfort',
    title: (d) => 'Your plan is still running',
    body:  (d) => `You have ${d} days of your plan left. Open the app to pick up where you left off.`,
  },
  {
    minDaysLeft: 8,
    maxDaysLeft: 29,
    type:  'midPackageModerate',
    title: (d) => `${d} days left on your plan`,
    body:  ()  => "Your plan is still active. One class or one logged meal today gets your routine going again.",
  },
  {
    minDaysLeft: 1,
    maxDaysLeft: 7,
    type:  'midPackageUrgent',
    title: (d) => `Your plan ends in ${d} day${d === 1 ? '' : 's'}`,
    body:  (d) => "There is still time to use it. Open the app to see today's classes and your meal plan.",
  },
];

// ─── Post-package time buckets ────────────────────────────────────────────────

// Dec 2026: postPackageEarly (day 2-7, "saved for a few more days") was
// removed. It said the same as graceDay1 the day before. Days 0-10 are the
// grace pushes below; the win-back starts on day 11.
const POST_PACKAGE_BUCKETS = [
  {
    minDay: 11,  maxDay: 14,
    type:   'postPackageKeep',
    title:  "Start your next plan",
    body:   'Your next plan starts with a new diet plan made for where you are now. Pick the one that fits your goal.',
  },
  {
    minDay: 15,  maxDay: 30,
    type:   'postPackageMid',
    title:  "Getting back is easier than starting",
    body:   'Your body still remembers the work you put in. A few classes a week is enough to pick the habit back up.',
  },
  {
    minDay: 31,  maxDay: 45,
    type:   'postPackageDrift',
    title:  "Has your goal changed?",
    body:   "Weight, PCOS, energy or after-baby recovery: see which plan fits where you are now.",
  },
  {
    minDay: 46,  maxDay: 90,
    type:   'postPackageLate',
    // Dec 2026: was "We miss you on Fit Her / Your data is safe and your
    // spot is here" (not professional, and progress is only kept 10 days).
    title:  'Start again with a plan made for you',
    body:   'A new diet plan and live classes built around your goal, whenever you are ready. Tap to see the plans.',
  },
  // Day 91+: no bucket — stop permanently.
];

// ─── Paid-plan filter (shared with post-package query) ────────────────────────

// A REAL paid plan (Oct 2026). Free-trial and system plans don't count:
// the trial gives new users a long-running system plan, so "title is not
// 'Free Trial'" matched them and a 1-day-old trial user got "Your plan is
// still running ⏳ · 89 days left on your package". Same rule as
// helper/preConsultRequirements.js planTypeForUser.
const PAID_PLAN_WHERE = {
  [Op.and]: [
    { title: { [Op.ne]: 'Free Trial' } },
    { title: { [Op.notLike]: 'system%' } },
    { title: { [Op.notLike]: '%trial%' } },
  ],
};
// The UserPlan row itself must not be a trial row either.
const NOT_TRIAL_ROW = { isTrial: { [Op.not]: true } };

// True while her free trial is running: started, not converted, and
// within the trial length (helper/trialState getTrialDays).
async function onLiveTrial(userId) {
  try {
    const { TrialJourney } = require('../../models');
    const j = await TrialJourney.findOne({ where: { userId }, order: [['id', 'DESC']] });
    if (!j || !j.startedAt || j.convertedAt) return false;
    let days = 3;
    try { days = require('../trialState').getTrialDays(); } catch (_) {}
    return moment().diff(moment(j.startedAt), 'days', true) < days;
  } catch (_) {
    return false;
  }
}

// ─── Segment: mid-package ─────────────────────────────────────────────────────

async function sendMidPackageChurnNudges() {
  const users = await User.findAll({
    where: { userType: 'User', status: false, deviceToken: { [Op.ne]: null } },
    include: [{
      model:    UserPlan,
      required: true,
      where:    { expireDate: { [Op.gt]: new Date() }, ...NOT_TRIAL_ROW },
      include:  [{ model: Plan, required: true, where: PAID_PLAN_WHERE, attributes: ['id'] }],
      attributes: ['id', 'expireDate'],
    }],
    attributes: ['id', 'deviceToken'],
  });

  let sent = 0;
  for (const user of users) {
    // On a running free trial: she isn't a churned paid client.
    if (await onLiveTrial(user.id)) continue;
    const plan = (user.UserPlans || [])
      .sort((a, b) => new Date(b.expireDate) - new Date(a.expireDate))[0];
    if (!plan) continue;

    const daysLeft = moment(plan.expireDate).diff(moment(), 'days');
    if (daysLeft < 1) continue;

    const tier = MID_PACKAGE_TIERS.find(
      (t) => daysLeft >= t.minDaysLeft && daysLeft <= t.maxDaysLeft
    );
    if (!tier) continue;
    if (await hasEverSent(user.id, tier.type)) continue;

    const phase = await getPhase(user.id);
    await sendNotification(
      [user.deviceToken],
      { title: tier.title(daysLeft), body: buildBody(tier.body(daysLeft), phase) },
      { type: tier.type },
    );
    sent++;
  }
  return sent;
}

async function sentSince(userId, type, since) {
  const { UserNotification } = require('../../models');
  const row = await UserNotification.findOne({
    where: { userId, type, createdAt: { [Op.gte]: since } },
    attributes: ['id'],
  });
  return !!row;
}

// ─── Segment: post-package ────────────────────────────────────────────────────

// Dec 2026: runs every hour; each woman gets her step at 10 AM HER time
// (picked up from 10 AM to before 8 PM, so a missed run still catches her).
async function sendPostPackageChurnNudges(now = new Date()) {
  const ninetyDaysAgo = moment().subtract(90, 'days').toDate();

  const users = await User.findAll({
    where: { userType: 'User', status: false, deviceToken: { [Op.ne]: null } },
    include: [{
      model:    UserPlan,
      required: true,
      where:    { expireDate: { [Op.lt]: new Date(), [Op.gte]: ninetyDaysAgo }, ...NOT_TRIAL_ROW },
      include:  [{ model: Plan, required: true, where: PAID_PLAN_WHERE, attributes: ['id'] }],
      attributes: ['id', 'expireDate'],
    }],
    attributes: ['id', 'deviceToken', 'timeZone'],
  });

  let sent = 0;
  for (const user of users) {
    const tz = user.timeZone && moment.tz.zone(user.timeZone) ? user.timeZone : 'Asia/Karachi';
    const h = moment(now).tz(tz).hour();
    if (h < 10 || h >= 20) continue;
    const latestPlan = (user.UserPlans || [])
      .sort((a, b) => new Date(b.expireDate) - new Date(a.expireDate))[0];
    if (!latestPlan) continue;

    const daysSince = moment().diff(moment(latestPlan.expireDate), 'days');
    const bucket = POST_PACKAGE_BUCKETS.find(
      (b) => daysSince >= b.minDay && daysSince <= b.maxDay
    );
    if (!bucket) continue;
    // Dec 2026: once per expiry, not once ever, so a returning customer
    // hears from us again when her next package ends.
    if (await sentSince(user.id, bucket.type, latestPlan.expireDate)) continue;
    // Dec 2026: she has paid, the slip is waiting for approval.
    if (await require('../renewalReminders').hasPendingPayment(user.id)) continue;

    const phase = await getPhase(user.id);
    await sendNotification(
      [user.deviceToken],
      { title: bucket.title, body: buildBody(bucket.body, phase) },
      { type: bucket.type },
    );
    sent++;
  }
  return sent;
}

// ─── Segment: grace period (Dec 2026, moved from helper/renewalReminders.js) ──
// Her paid package ended (or was cancelled) and she hasn't renewed. For 10
// days her meal plan and dietitian carry over if she pays (GRACE_DAYS in
// helper/packageChange.js). One push per day below, once per package end:
//   day 0-1  graceDay1      "Your plan has ended, saved for 10 days"
//   day 7-8  graceDay8      "2 days left"
//   day 9    graceLastDay   "Last day" (the grace ends within 24 h)
// Days count from the end in whole 24 h blocks. Unlike the post-package
// buckets, this does not need her account to be switched off: every woman
// whose package ended is in her grace period.
// Skipped when she renewed (a live paid package runs), or while a payment of
// hers is waiting for approval. The one-a-day limit lives in
// helper/notification.js (graceDay8 and graceLastDay are deadlines: always sent).

const GRACE_COPY = {
  graceDay1: {
    title: 'Your plan has ended',
    body:  'Your meal plan and progress are saved for 10 days. Renew any time before then to pick up where you left off.',
  },
  graceDay8: {
    title: '2 days left to keep your progress',
    body:  "Renew in the next 2 days to keep your meal plan, check-ins and dietitian. After that you'll start fresh.",
  },
  graceLastDay: {
    title: 'Last day to keep your progress',
    body:  "Renew today to keep your meal plan, check-ins and dietitian. After today you'll start fresh.",
  },
};

function graceTypeFor(daysSince) {
  if (daysSince <= 1) return 'graceDay1';
  if (daysSince >= 7 && daysSince <= 8) return 'graceDay8';
  if (daysSince === 9) return 'graceLastDay';
  return null;
}

async function sendGraceNudges(now = new Date()) {
  const DAY = 24 * 60 * 60 * 1000;
  const paidPlans = (where) => UserPlan.findAll({
    where: { ...NOT_TRIAL_ROW, ...where },
    include: [{ model: Plan, required: true, where: PAID_PLAN_WHERE, attributes: ['id'] }],
    attributes: ['id', 'userId', 'expireDate', 'cancelledAt'],
  });

  // A live paid package = she renewed (or never stopped).
  const live = await paidPlans({ status: true, cancelledAt: null, expireDate: { [Op.gt]: now } });
  const renewed = new Set(live.map((p) => p.userId));

  const from = new Date(now.getTime() - 10 * DAY);
  const ended = await paidPlans({
    [Op.or]: [
      { expireDate: { [Op.gte]: from, [Op.lte]: now } },
      { cancelledAt: { [Op.gte]: from, [Op.lte]: now } },
    ],
  });
  const endOf = (p) => new Date(p.cancelledAt || p.expireDate);
  const lastEnded = new Map();
  for (const p of ended) {
    const cur = lastEnded.get(p.userId);
    if (!cur || endOf(p) > endOf(cur)) lastEnded.set(p.userId, p);
  }

  const { hasPendingPayment } = require('../renewalReminders');
  let sent = 0;
  for (const plan of lastEnded.values()) {
    try {
      if (renewed.has(plan.userId)) continue;
      const end = endOf(plan);
      const type = graceTypeFor(Math.floor((now.getTime() - end.getTime()) / DAY));
      if (!type) continue;
      if (await sentSince(plan.userId, type, end)) continue;
      if (await hasPendingPayment(plan.userId)) continue;
      const user = await User.findByPk(plan.userId, { attributes: ['id', 'deviceToken', 'userType'] });
      if (!user || !user.deviceToken || (user.userType && user.userType !== 'User')) continue;
      await sendNotification([user.deviceToken], GRACE_COPY[type], { type, userPlanId: String(plan.id) });
      sent++;
    } catch (e) {
      console.error('[lifecycle] grace:', e.message);
    }
  }
  return sent;
}

// ─── Main export ──────────────────────────────────────────────────────────────

async function sendLifecycleNudges() {
  try {
    const mid   = await sendMidPackageChurnNudges();
    const grace = await sendGraceNudges();
    // Win-back (post-package) has its own hourly job: 10 AM her time (Dec 2026).
    console.log(`[lifecycle] mid-package: ${mid} | grace: ${grace}`);
  } catch (err) {
    console.error('[lifecycle] Failed:', err);
  }
}

module.exports = { sendLifecycleNudges, sendGraceNudges, sendPostPackageChurnNudges, graceTypeFor };
