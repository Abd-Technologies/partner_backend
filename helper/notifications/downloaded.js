/**
 * Channel: Downloaded — never started any trial
 *
 * Segment: userType='User', status=false, usedFreeTrial=false,
 *          no TrialJourney row, no paid UserPlan.
 * Goal: get the user to tap "Start Free Trial" for the first time.
 *
 * Overlap prevention:
 * Users who started the 3-day TrialJourney flow (trialController.js) also have
 * usedFreeTrial=false, so we explicitly exclude them via getTrialJourneyUserIds().
 * They are handled by the trialJourney.js channel instead.
 *
 * Day sequence (from User.createdAt):
 *   Day 0-1   : Skip — too fresh.
 *   Day 2-6   : Curiosity hook.
 *   Day 7-13  : Week callback.
 *   Day 14-20 : Specificity + mild urgency.
 *   Day 21-30 : Final winback, no pressure.
 *   Day 31+   : Stop permanently.
 *
 * Dedup: recentlySent() with 7-day cooldown (type: downloadNudge).
 * At most 4 messages over 30 days — one per week bucket.
 */

const { Op } = require('sequelize');
const moment = require('moment-timezone');
const { User } = require('../../models');
const sendNotification = require('../notification');
const { recentlySent, getPaidPlanUserIds, getTrialJourneyUserIds } = require('./_shared');

// Dec 2026: four different reasons instead of one repeated line ("we build
// your plan in 1 minute" x4). Only true claims; the trial length is read live.
const trialDays = () => {
  try { return require('../trialState').getTrialDays(); } catch (_) { return 7; }
};
const DAY_BUCKETS = [
  {
    minDay: 2,
    maxDay: 6,
    title:  () => 'Your free trial is ready',
    body:   () => `${trialDays()} days of live classes with women trainers and a diet plan built around your goal. Setting it up takes 1 minute.`,
    screen: 'trial',
  },
  {
    minDay: 7,
    maxDay: 13,
    title:  () => 'Work out from home, at your time',
    body:   () => 'Live classes run at several times through the day, so you can join from home when it suits you. Start with the free trial.',
    screen: 'trial',
  },
  {
    minDay: 14,
    maxDay: 20,
    title:  () => 'A diet plan made from your own food',
    body:   () => `Your plan is built around the food you already eat at home, not a list of things to buy. Try it free for ${trialDays()} days.`,
    screen: 'trial',
  },
  {
    minDay: 21,
    maxDay: 30,
    title:  () => 'Your free trial is still open',
    body:   () => `We won't keep reminding you. Whenever you're ready, your ${trialDays()}-day free trial starts in 1 minute.`,
    screen: 'trial',
  },
];

function getBucket(daysSinceSignup) {
  return DAY_BUCKETS.find(
    (b) => daysSinceSignup >= b.minDay && daysSinceSignup <= b.maxDay
  ) || null;
}

async function sendDownloadedUserNudges() {
  try {
    const [paidPlanUserIds, trialJourneyUserIds] = await Promise.all([
      getPaidPlanUserIds(),
      getTrialJourneyUserIds(),
    ]);

    const users = await User.findAll({
      where: {
        userType:      'User',
        status:        false,
        usedFreeTrial: false,
        deviceToken:   { [Op.ne]: null },
      },
      attributes: ['id', 'deviceToken', 'createdAt'],
    });

    const results = { sent: 0, skippedPaid: 0, skippedTrial: 0, skippedWindow: 0, skippedCooldown: 0 };

    for (const user of users) {
      if (paidPlanUserIds.has(user.id))     { results.skippedPaid++;     continue; }
      if (trialJourneyUserIds.has(user.id)) { results.skippedTrial++;    continue; }

      const daysSince = moment().diff(moment(user.createdAt), 'days');
      const bucket    = getBucket(daysSince);
      if (!bucket)                          { results.skippedWindow++;   continue; }

      if (await recentlySent(user.id, 'downloadNudge', 7)) {
        results.skippedCooldown++;
        continue;
      }

      await sendNotification(
        [user.deviceToken],
        { title: bucket.title(), body: bucket.body() },
        { type: 'downloadNudge', screen: bucket.screen },
      );
      results.sent++;
    }

    console.log(
      `[downloaded] sent: ${results.sent} | paid: ${results.skippedPaid} | trial: ${results.skippedTrial} | window: ${results.skippedWindow} | cooldown: ${results.skippedCooldown}`
    );
  } catch (err) {
    console.error('[downloaded] Failed:', err);
  }
}

module.exports = { sendDownloadedUserNudges };
