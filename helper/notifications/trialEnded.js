/**
 * Channel: Trial ended, not bought (Dec 2026) — ONE ladder.
 *
 * Replaces trialChurned.js (admin trial, day 2-60) and trialJourneyChurned.js
 * (finished the 3 classes, day 15+), which both chased the same women with
 * generic copy and promised things the app doesn't keep ("your data is still
 * safe", "we saved your cycle plan"; progress is kept 10 days only).
 *
 * Who: a client whose free trial is over, with no paid plan and no payment
 * waiting for approval.
 *   - App trial (TrialJourney): ended = startedAt + trial length
 *     (helper/trialState getTrialDays), not converted.
 *   - Old admin trial (usedFreeTrial, account off, no TrialJourney): ended =
 *     User.updatedAt, as the old channel did (no better date is kept).
 *
 * Days count from the end of the trial. The day after it ends she already
 * gets the "Your free trial has ended" moment (helper/trialMoments.js).
 *   day 2-4    trialChurnWhy     asks what stopped her; the tap opens Luna
 *                                chat so she can answer in her own words
 *   day 7-10   trialChurnValue   what she did in the trial + what a plan adds
 *   day 14-17  trialChurnStart   her gift if it's still live, else "start
 *                                with one month"
 *   day 30-35  trialChurnLast    last one: we'll stop here
 * Each once per trial. Daily 09:05 PKT. One marketing push a day and quiet
 * hours: helper/notification.js.
 */

const { Op } = require('sequelize');
const moment = require('moment-timezone');
const sendNotification = require('../notification');

const DAY = 24 * 60 * 60 * 1000;
const PKT = 'Asia/Karachi';

const BUCKETS = [
  { minDay: 2,  maxDay: 4,  type: 'trialChurnWhy' },
  { minDay: 7,  maxDay: 10, type: 'trialChurnValue' },
  { minDay: 14, maxDay: 17, type: 'trialChurnStart' },
  { minDay: 30, maxDay: 35, type: 'trialChurnLast' },
];

function bucketFor(daysSince) {
  return BUCKETS.find((b) => daysSince >= b.minDay && daysSince <= b.maxDay) || null;
}

/**
 * The push for this step. ctx: { name, classes (number or null when unknown),
 * gift: { percent, endsOn } | null }.
 */
function copyFor(type, ctx = {}) {
  const hi = ctx.name ? `${ctx.name}, ` : '';
  switch (type) {
    case 'trialChurnWhy':
      return {
        title: 'What stopped you?',
        body: `${hi}your free trial has ended. Tell Luna in a word: price, timing or something else, and we'll help you find a way that fits.`,
      };
    case 'trialChurnValue':
      return ctx.classes > 0
        ? {
            title: `You joined ${ctx.classes === 1 ? 'a class' : `${ctx.classes} classes`} in your trial`,
            body: 'A full plan keeps your live classes going and adds your own dietitian and a diet plan made for your goal.',
          }
        : {
            title: 'What a full plan gives you',
            body: 'Live classes every day, your own dietitian and a diet plan made for your goal. See the plans.',
          };
    case 'trialChurnStart':
      // Dec 2026: answers what she told Luna on day 2 (ctx.reason).
      if (ctx.gift) {
        return {
          title: `Your ${ctx.gift.percent}% gift ends ${ctx.gift.endsOn}`,
          body: 'Start your plan at your gift price before it ends.',
        };
      }
      if (ctx.reason === 'price') {
        return {
          title: 'Start small: one month',
          body: `${hi}you told us price was the reason. One month is the smallest way to start, with live classes and your own diet plan, and no long commitment.`,
        };
      }
      if (ctx.reason === 'time') {
        return {
          title: 'Classes that fit a busy day',
          body: `${hi}you told us time was the reason. Live classes run at several times through the day, so you can join from home when it suits you. Start with one month.`,
        };
      }
      return {
        title: 'Start with one month',
        body: 'One month of live classes and your own diet plan. No long commitment.',
      };
    case 'trialChurnLast':
      return {
        title: "We'll stop here",
        body: "We won't send more reminders about your trial. Whenever you're ready, the plans are in the app.",
      };
    default:
      return null;
  }
}

// ── Her day-2 answer (Dec 2026) ─────────────────────────────────────────
// The day-2 push asks "What stopped you?" and opens Luna. Her first chat
// message after it is her answer: saved on that push's own row
// (UserNotifications.data.reason / replyText), read on day 14. Staff see
// her exact words in her CRM chat.
const PRICE_RE = /price|expensive|costly|\bcost|afford|money|budget|\bfees?\b|discount|mehe?nga|mehngi|paise|\bpaisa|rupee|\bpkr\b|salary/i;
const TIME_RE = /\btime|busy|schedule|timing|\bjob\b|\bwork\b|office|\bkids\b|children|\bbaby\b|travel|waqt|wakt|fursat|\bexams?\b|study|university|college/i;

function reasonFrom(text) {
  const t = String(text || '').replace(/^i didn'?t join becauses*/i, '');
  if (PRICE_RE.test(t)) return 'price';
  if (TIME_RE.test(t)) return 'time';
  return 'other';
}

async function saveWhyReply(userId, message) {
  const text = String(message || '').trim();
  if (!userId || !text) return null;
  const { UserNotification } = require('../../models');
  const row = await UserNotification.findOne({
    where: { userId, type: 'trialChurnWhy', createdAt: { [Op.gte]: new Date(Date.now() - 14 * DAY) } },
    order: [['id', 'DESC']],
  });
  if (!row) return null;
  const data = (typeof row.data === 'string' ? JSON.parse(row.data || '{}') : row.data) || {};
  if (data.reason) return null; // first answer only
  const reason = reasonFrom(text);
  await row.update({ data: { ...data, reason, replyText: text.slice(0, 300), repliedAt: new Date().toISOString() } });
  console.log(`[trial-ended] user ${userId} said why: ${reason}`);
  return reason;
}

async function whyReason(userId, since) {
  const { UserNotification } = require('../../models');
  const row = await UserNotification.findOne({
    where: { userId, type: 'trialChurnWhy', createdAt: { [Op.gte]: since } },
    order: [['id', 'DESC']],
    attributes: ['data'],
  });
  if (!row) return null;
  try {
    const d = typeof row.data === 'string' ? JSON.parse(row.data || '{}') : row.data;
    return (d && d.reason) || null;
  } catch (_) { return null; }
}

async function sentSince(userId, type, since) {
  const { UserNotification } = require('../../models');
  return !!(await UserNotification.findOne({
    where: { userId, type, createdAt: { [Op.gte]: since } },
    attributes: ['id'],
  }));
}

const firstName = (u) => {
  const n = String((u && u.firstName) || '').trim().split(/\s+/)[0] || '';
  return /^\p{L}{2,20}$/u.test(n) ? n.charAt(0).toUpperCase() + n.slice(1) : '';
};

/** Classes she joined during her app trial (days with 5+ minutes in class). */
async function trialClasses(userId, startedAt, endedAt) {
  const from = moment(startedAt).tz(PKT).format('YYYY-MM-DD');
  const to = moment(endedAt).tz(PKT).format('YYYY-MM-DD');
  const span = Math.ceil((Date.now() - new Date(startedAt).getTime()) / DAY) + 1;
  const days = await require('../attendanceStats').attendedDays(userId, Math.min(span, 120));
  return [...days].filter((d) => d >= from && d <= to).length;
}

/**
 * Women who ever had a REAL paid package. Not _shared.getPaidPlanUserIds():
 * that one counts the trial's long-running system plan as paid, so it
 * matched almost every trial woman.
 */
async function everPaidUserIds() {
  const { UserPlan, Plan } = require('../../models');
  const { PAID_PLAN_WHERE } = require('../renewalReminders');
  const rows = await UserPlan.findAll({
    where: { isTrial: { [Op.not]: true } },
    include: [{ model: Plan, required: true, where: PAID_PLAN_WHERE, attributes: [] }],
    attributes: ['userId'],
    raw: true,
  });
  return new Set(rows.map((r) => r.userId));
}

/** Everyone whose trial ended 2-35 days ago: [{ user, endedAt, startedAt|null }]. */
async function whoEnded(now) {
  const { User, TrialJourney } = require('../../models');
  const days = require('../trialState').getTrialDays();
  const paid = await everPaidUserIds();
  const out = [];

  // App trial
  const journeys = await TrialJourney.findAll({
    where: {
      convertedAt: null,
      startedAt: { [Op.lte]: new Date(now.getTime() - (days + 2) * DAY), [Op.gte]: new Date(now.getTime() - (days + 36) * DAY) },
    },
    attributes: ['userId', 'startedAt'],
    order: [['id', 'DESC']],
  });
  const seen = new Set();
  for (const j of journeys) {
    if (seen.has(j.userId)) continue; // her newest trial only
    seen.add(j.userId);
    if (paid.has(j.userId)) continue;
    out.push({ userId: j.userId, startedAt: j.startedAt, endedAt: new Date(new Date(j.startedAt).getTime() + days * DAY) });
  }

  // Old admin trial (no TrialJourney row at all)
  const allJourneyUsers = new Set((await TrialJourney.findAll({ attributes: ['userId'], raw: true })).map((r) => r.userId));
  const legacy = await User.findAll({
    where: {
      userType: 'User', status: false, usedFreeTrial: true, deviceToken: { [Op.ne]: null },
      updatedAt: { [Op.gte]: new Date(now.getTime() - 36 * DAY) },
    },
    attributes: ['id', 'updatedAt'],
  });
  for (const u of legacy) {
    if (allJourneyUsers.has(u.id) || paid.has(u.id)) continue;
    out.push({ userId: u.id, startedAt: null, endedAt: u.updatedAt, legacy: true });
  }
  return out;
}

/** Daily run. `dryRun` returns who would get what, sends nothing. */
// Dec 2026: sent at 1 PM HER time. The job runs every hour; a woman is
// picked up the first run from 1 PM to before 8 PM her time (so a missed
// run still catches her that day). sentSince keeps it to once per step.
const SEND_FROM_HOUR = 13;
const SEND_UNTIL_HOUR = 20;

async function sendTrialEndedNudges({ now = new Date(), dryRun = false, anyHour = false } = {}) {
  const { User, TrialOffer } = require('../../models');
  const { hasPendingPayment } = require('../renewalReminders');
  const results = { sent: 0, skipped: 0, list: [] };
  try {
    for (const e of await whoEnded(now)) {
      try {
        const daysSince = Math.floor((now.getTime() - new Date(e.endedAt).getTime()) / DAY);
        const bucket = bucketFor(daysSince);
        if (!bucket) continue;
        // Once per trial. Old admin trials: once ever (their date moves with any profile save).
        const since = e.legacy ? new Date(0) : e.startedAt;
        if (await sentSince(e.userId, bucket.type, since)) { results.skipped++; continue; }
        if (await hasPendingPayment(e.userId)) { results.skipped++; continue; }
        const user = await User.findByPk(e.userId, { attributes: ['id', 'deviceToken', 'userType', 'firstName', 'timeZone'] });
        if (!user || !user.deviceToken || (user.userType && user.userType !== 'User')) continue;
        if (!anyHour) {
          const tzH = user.timeZone && moment.tz.zone(user.timeZone) ? user.timeZone : PKT;
          const h = moment(now).tz(tzH).hour();
          if (h < SEND_FROM_HOUR || h >= SEND_UNTIL_HOUR) continue;
        }

        const ctx = { name: firstName(user) };
        if (bucket.type === 'trialChurnValue') {
          ctx.classes = e.startedAt ? await trialClasses(e.userId, e.startedAt, e.endedAt) : null;
        }
        if (bucket.type === 'trialChurnStart') ctx.reason = await whyReason(e.userId, since);
        if (bucket.type === 'trialChurnStart' && TrialOffer) {
          const g = await TrialOffer.findOne({ where: { userId: e.userId, redeemedAt: null, expiresAt: { [Op.gt]: now } } });
          if (g && Number(g.percent)) {
            const tz = user.timeZone && moment.tz.zone(user.timeZone) ? user.timeZone : PKT;
            ctx.gift = { percent: Number(g.percent), endsOn: moment(g.expiresAt).tz(tz).format('D MMM') };
          }
        }
        const copy = copyFor(bucket.type, ctx);
        if (!copy) continue;
        const data = { type: bucket.type };
        if (bucket.type === 'trialChurnWhy') data.prefill = "I didn't join because ";
        results.list.push({ userId: e.userId, daysSince, ...copy });
        if (!dryRun) {
          await sendNotification([user.deviceToken], copy, data);
          results.sent++;
        }
      } catch (err) {
        console.error('[trial-ended]', e.userId, err.message);
      }
    }
    if (!dryRun) console.log(`[trial-ended] sent: ${results.sent} | skipped: ${results.skipped}`);
  } catch (err) {
    console.error('[trial-ended] Failed:', err);
  }
  return dryRun ? results.list : results.sent;
}

module.exports = { sendTrialEndedNudges, copyFor, bucketFor, saveWhyReply, reasonFrom };
