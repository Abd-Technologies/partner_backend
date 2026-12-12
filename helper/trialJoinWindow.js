// Free trial: how long can she still join a live class? (Dec 2026, founder's
// rule) Her minutes (TRIAL_JOIN_WINDOW_MINUTES, 10) count from when the TRAINER
// STARTS the class, not from the timetable: a trainer who starts 8 minutes late
// must not leave her only 2.
//   • Trainer starts early (Start opens 10 min before): her minutes count
//     from the class time, so an early start never locks her out.
//   • Not started yet: from the class time (the class is cancelled 10 min
//     after it, helper/autoCancelLateClasses.js).
// Missed it: she joins any next class.
const moment = require("moment-timezone");
const { getJoinWindowMinutes } = require("./trialState");

const PKT = "Asia/Karachi";

/** When the trainer first started this class today, or null. */
async function trainerStartedAt(slot) {
  try {
    const { ClassSession } = require("../models");
    const row = await ClassSession.findOne({
      where: { slotId: slot.id, date: moment.tz(PKT).format("YYYY-MM-DD") },
      attributes: ["startedAt"],
    });
    // The first start: stopping and starting again doesn't give more time.
    if (row && row.startedAt) return moment.utc(row.startedAt);
  } catch (e) {
    console.error("[trialJoinWindow] session:", e.message);
  }
  // Class diary not written (yet): the slot's own status change, today only.
  if (slot.status === "In Progress" && slot.status_changed_at) {
    const at = moment.utc(slot.status_changed_at);
    if (at.clone().tz(PKT).isSame(moment.tz(PKT), "day")) return at;
  }
  return null;
}

/** Her minutes count from here. scheduledUtc = the class time (moment). */
async function countsFrom(slot, scheduledUtc) {
  const started = await trainerStartedAt(slot);
  return started && started.isAfter(scheduledUtc) ? started : scheduledUtc.clone();
}

/** Last moment a trial woman can join for the first time. */
async function joinDeadline(slot, scheduledUtc) {
  return (await countsFrom(slot, scheduledUtc)).clone().add(getJoinWindowMinutes(), "minutes");
}

/** For the app: start time of a class that is live now, or null (no query). */
function liveStartIso(slot) {
  if (!slot || slot.status !== "In Progress" || !slot.status_changed_at) return null;
  return new Date(slot.status_changed_at).toISOString();
}

module.exports = { liveStartIso, trainerStartedAt, countsFrom, joinDeadline };
