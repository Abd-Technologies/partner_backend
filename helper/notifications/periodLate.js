/**
 * Channel: Period late (Dec 2026)
 *
 * Fires: daily 10:00 PKT (jobs/scheduler.js).
 * Target: women with a period date (UserCycleData.dataProvided = 1) and a
 *         device token, on the 3rd day past their usual cycle length.
 * Once per cycle: skipped if a periodLate push already went out since her
 *         last period date. Logging a new date restarts her count at day 1,
 *         so the next one can only come next cycle.
 * Pref: morningNudge (the same switch as other gentle reminders).
 */

const { Op } = require('sequelize');
const { User, UserCycleData, UserNotification } = require('../../models');
const sendNotification = require('../notification');
const CyclePhase = require('../CyclePhaseCalculator');

const LATE_DAY = 3;
const ENABLED = false;

async function sendPeriodLateNudges() {
  const results = { sent: 0, skippedAlready: 0 };
  // Dec 2026: switched off for now (Han: next phase). Set ENABLED = true.
  if (!ENABLED) return results;
  try {
    const rows = await UserCycleData.findAll({
      where: { dataProvided: 1, lastPeriodDate: { [Op.ne]: null } },
      attributes: ['userId', 'lastPeriodDate', 'averageCycleLength'],
    });

    for (const row of rows) {
      const length = row.averageCycleLength || 28;
      const info = CyclePhase.calculate({
        lastPeriodDate: row.lastPeriodDate,
        averageCycleLength: length,
      });
      if (!info || info.cycleDay - length !== LATE_DAY) continue;

      const already = await UserNotification.findOne({
        where: {
          userId: row.userId,
          type: 'periodLate',
          sentAt: { [Op.gte]: new Date(row.lastPeriodDate) },
        },
        attributes: ['id'],
      });
      if (already) { results.skippedAlready++; continue; }

      const user = await User.findOne({
        where: { id: row.userId, userType: 'User', deviceToken: { [Op.ne]: null } },
        attributes: ['id', 'deviceToken'],
      });
      if (!user) continue;

      await sendNotification(
        [user.deviceToken],
        {
          title: 'Has your period started? 🌸',
          body: 'Log it so your plan stays in sync.',
        },
        { type: 'periodLate', screen: 'logPeriod' },
      );
      results.sent++;
    }
    console.log(`[period-late] sent: ${results.sent} | already: ${results.skippedAlready}`);
  } catch (err) {
    console.error('[period-late] Failed:', err);
  }
  return results;
}

module.exports = { sendPeriodLateNudges };
