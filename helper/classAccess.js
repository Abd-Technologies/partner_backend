// Who may join live classes, in one place (Dec 2026).
//   • a live plan (turned on, not expired / cancelled / paused), or
//   • a free trial that is still running.
//
// The trial's own placeholder plan ("System — Trial Auto Diet Plan", isTrial)
// lives 90 days for the meal plan, so it must NOT open classes: women could
// keep joining for up to 90 days after their trial ended.
const { Op } = require("sequelize");
const { activeUserPlanWhere } = require("./activePackage");
const { getTrialDays } = require("./trialState");

const M = () => require("../models");

/** Her running free trial, or null. */
async function runningTrial(userId) {
  const { TrialJourney } = M();
  if (!TrialJourney) return null;
  return TrialJourney.findOne({
    where: {
      userId,
      convertedAt: null,
      startedAt: { [Op.gt]: new Date(Date.now() - getTrialDays() * 86400000) },
    },
    attributes: ["id"],
  });
}

async function hasClassAccess(userId) {
  const { UserPlan } = M();
  const live = await UserPlan.findOne({
    where: { userId, ...activeUserPlanWhere(), isTrial: { [Op.not]: true } },
    attributes: ["id"],
  });
  if (live) return true;
  return !!(await runningTrial(userId));
}

/** No access because her free trial is over (and she never had a plan)? */
async function trialIsOver(userId) {
  const { TrialJourney, UserPlan } = M();
  if (!TrialJourney) return false;
  const j = await TrialJourney.findOne({ where: { userId }, attributes: ["id", "startedAt"] });
  if (!j || !j.startedAt) return false;
  const bought = await UserPlan.findOne({ where: { userId, isTrial: { [Op.not]: true } }, attributes: ["id"] });
  return !bought;
}

// What a woman without access gets in place of the Zoom room. Not empty: the
// app needs something there to show its kind "your free trial has ended, see
// my offer" sheet when she taps Join.
const LOCKED = "locked";

/** True when the Zoom room must be hidden from this account. Staff: never. */
async function linkLocked(userId) {
  try {
    if (!userId) return false;
    const { User } = M();
    const u = await User.findByPk(userId, { attributes: ["id", "userType"] });
    if (!u || require("./roles").isStaff(u)) return false;
    return !(await hasClassAccess(userId));
  } catch (e) {
    console.error("[classAccess]", userId, e.message);
    return false; // never lock out a paying woman because of an error
  }
}

module.exports = { hasClassAccess, runningTrial, trialIsOver, linkLocked, LOCKED };
