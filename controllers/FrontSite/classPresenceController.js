const { Op } = require("sequelize");
const ApiResponse = require("../../helper/ApiResponse");
const moment = require("moment-timezone");
const { ClassPresence, Slot, TrialJourney, UserPlan, Plan } = require("../../models");
const { getTrialDays, getJoinWindowMinutes } = require("../../helper/trialState");
const { activeUserPlanWhere } = require("../../helper/activePackage");
const { parseEndAsUtc } = require("../../helper/timeFormats");

// Free-trial users may only join in the first N minutes of a class
// (TRIAL_JOIN_WINDOW_MINUTES, default 10), counted from when the trainer
// starts it (helper/trialJoinWindow.js). Paid workout clients are never
// limited. Returns the minutes late when she's a trial user past the
// window, otherwise null.
// May she attend live classes? helper/classAccess.js
const { hasClassAccess, trialIsOver } = require("../../helper/classAccess");

async function trialLateMinutes(userId, slot) {
  if (!TrialJourney) return null;
  const journey = await TrialJourney.findOne({
    where: {
      userId,
      convertedAt: null,
      startedAt: { [Op.gte]: moment().subtract(getTrialDays(), "days").toDate() },
    },
    attributes: ["id"],
  });
  if (!journey) return null;
  // Bought a workout / combined package: not a trial user any more.
  const paid = await UserPlan.findOne({
    where: { userId, ...activeUserPlanWhere(), isTrial: { [Op.not]: true } },
    include: [{ model: Plan, attributes: [], where: { CategoryId: { [Op.in]: [2, 3] } } }],
    attributes: ["id"],
  });
  if (paid) return null;
  const todayPkt = moment.tz("Asia/Karachi");
  const startUtc = parseEndAsUtc(slot.start, todayPkt);
  if (!startUtc) return null;
  const { countsFrom, joinDeadline } = require("../../helper/trialJoinWindow");
  const deadline = await joinDeadline(slot, startUtc);
  if (moment.utc().isSameOrBefore(deadline)) return null;
  const late = moment.utc().diff(await countsFrom(slot, startUtc), "minutes", true);

  // Rejoin rule: she joined THIS class today on time (within the window),
  // so she can come back anytime until it ends (dropped internet, app
  // crash, tapped Leave by mistake). The window only applies to the
  // first join.
  const joinedOnTime = await ClassPresence.findOne({
    where: {
      userId,
      slotId: slot.id,
      joinedAt: {
        [Op.gte]: todayPkt.clone().startOf("day").toDate(),
        // + a few minutes: she asked in time, Zoom took a moment to let her in.
        [Op.lte]: deadline.clone().add(3, "minutes").toDate(),
      },
    },
    attributes: ["id"],
  });
  if (joinedOnTime) {
    const endUtc = parseEndAsUtc(slot.end, todayPkt);
    if (!endUtc || moment.utc().isBefore(endUtc)) return null;
  }
  return Math.floor(late);
}

// Total seconds she spent in this class today across all her joins
// (rejoins add up: 8:08-8:15 + 8:20-8:40 = 27 min).
async function secondsInClassToday(userId, slotId, currentId, currentSeconds) {
  const todayStart = moment.tz("Asia/Karachi").startOf("day").toDate();
  const rows = await ClassPresence.findAll({
    where: { userId, slotId, joinedAt: { [Op.gte]: todayStart } },
    attributes: ["id", "durationSeconds"],
  });
  let total = 0;
  for (const r of rows) {
    total += r.id === currentId ? currentSeconds : Number(r.durationSeconds) || 0;
  }
  if (!rows.some((r) => r.id === currentId)) total += currentSeconds;
  return total;
}
const {
  markTrialAttendanceIfEligible,
  minTrialAttendanceSeconds,
} = require("../../helper/trialAttendance");

function serializePresence(row) {
  if (!row) return null;
  const json = row.toJSON ? row.toJSON() : { ...row };
  return {
    id: json.id,
    userId: json.userId,
    slotId: json.slotId,
    meetingNumber: json.meetingNumber,
    source: json.source,
    joinedAt: json.joinedAt,
    lastSeenAt: json.lastSeenAt,
    leftAt: json.leftAt,
    durationSeconds: json.durationSeconds,
    attendanceMarkedAt: json.attendanceMarkedAt,
  };
}

// A join older than this belongs to an earlier class.
const OPEN_JOIN_HOURS = 6;

// Attended, for real (Dec 2026). While she is INSIDE the Zoom class the app
// calls join with source "zoom_live" every 30 seconds. Her row is kept closed
// at the last time we saw her, so only minutes really spent in class count.
// Tapping Join alone saves nothing (the app sends check: true).
// Older apps (source "zoom_native"): as before.
const LIVE = "zoom_live";
const LIVE_DONE = "zoom_live_done"; // she left
const LIVE_GAP_MS = 3 * 60 * 1000; // not seen this long = she was out

async function planEnded(res, userId, slotId) {
  console.log(`[class-analytics] JOIN_BLOCKED_PLAN_ENDED: userId=${userId} slotId=${slotId}`);
  const trial = await trialIsOver(userId).catch(() => false);
  return res.json(
    ApiResponse(
      "0",
      trial
        ? "Your free trial has ended. Choose a plan to keep joining live classes."
        : "Your plan has ended. Renew your plan to join live classes.",
      { code: "PLAN_ENDED", trialEnded: trial }
    )
  );
}

/** She is inside the class right now. */
async function seenInClass(res, userId, slotId, body) {
  const now = new Date();
  let row = await ClassPresence.findOne({
    where: { userId, slotId, source: LIVE, lastSeenAt: { [Op.gte]: new Date(now - LIVE_GAP_MS) } },
    order: [["joinedAt", "DESC"]],
  });
  if (!row) {
    // (No late check: she is already in the room, the app asked before opening it.)
    if (!(await hasClassAccess(userId))) return planEnded(res, userId, slotId);
    row = await ClassPresence.create({
      userId, slotId, source: LIVE,
      meetingNumber: body.meetingNumber ? String(body.meetingNumber) : null,
      joinedAt: now, lastSeenAt: now, leftAt: now, durationSeconds: 0,
    });
    console.log(`[class-analytics] USER_IN_CLASS: userId=${userId} slotId=${slotId}`);
  } else {
    row.lastSeenAt = now;
    row.leftAt = now;
    row.durationSeconds = Math.floor((now - new Date(row.joinedAt)) / 1000);
  }
  // Tell the CRM the moment it counts (not only when she taps Leave).
  if (!row.attendanceMarkedAt) {
    const total = await secondsInClassToday(userId, slotId, row.id, row.durationSeconds);
    if (total >= minTrialAttendanceSeconds()) {
      row.attendanceMarkedAt = now;
      require("../../helper/crmHooks").classAttended({ userId, slotId, attendedAt: now, seconds: total });
    }
  }
  await row.save();
  return res.json(
    ApiResponse("1", "In class", {
      presence: serializePresence(row),
      minTrialAttendanceSeconds: minTrialAttendanceSeconds(),
    })
  );
}

function parseSlotId(body) {
  const slotId = Number(body && body.slotId);
  return Number.isInteger(slotId) && slotId > 0 ? slotId : null;
}

exports.join = async (req, res) => {
  try {
    const userId = req.user && req.user.id;
    if (!userId) return res.json(ApiResponse("0", "Unauthorized", {}));

    const body = req.body || {};
    const slotId = parseSlotId(body);
    if (!slotId) return res.json(ApiResponse("0", "Valid slotId is required", {}));

    const slot = await Slot.findOne({ where: { id: slotId } });
    if (!slot) return res.json(ApiResponse("0", "Slot not found", {}));

    if (body.source === LIVE) return await seenInClass(res, userId, slotId, body);
    const checkOnly = body.check === true || body.check === "true";

    const now = new Date();
    // Today's open join only. A class is the same slot every week: a join
    // whose "leave" never arrived stayed open for ever, so next week's class
    // wasn't counted and her access wasn't checked.
    let presence = await ClassPresence.findOne({
      where: {
        userId,
        slotId,
        leftAt: { [Op.is]: null },
        joinedAt: { [Op.gte]: new Date(Date.now() - OPEN_JOIN_HOURS * 3600000) },
      },
      order: [["joinedAt", "DESC"]],
    });

    if (presence) {
      // Already in the class (e.g. reconnecting): always allowed.
      if (!checkOnly) {
        presence.lastSeenAt = now;
        await presence.save();
      }
    } else {
      if (!(await hasClassAccess(userId))) {
        return await planEnded(res, userId, slotId);
      }
      const lateBy = await trialLateMinutes(userId, slot);
      if (lateBy != null) {
        console.log(
          `[class-analytics] TRIAL_JOIN_BLOCKED_LATE: userId=${userId} slotId=${slotId} lateBy=${lateBy}m`
        );
        return res.json(
          ApiResponse("0", `Trial classes are joined within the first ${getJoinWindowMinutes()} minutes.`, {
            code: "TRIAL_LATE",
            lateMinutes: lateBy,
            joinWindowMinutes: getJoinWindowMinutes(),
          })
        );
      }
      if (checkOnly) return res.json(ApiResponse("1", "You can join", {}));
      presence = await ClassPresence.create({
        userId,
        slotId,
        meetingNumber: body.meetingNumber ? String(body.meetingNumber) : null,
        source: body.source ? String(body.source) : "zoom_native",
        joinedAt: now,
        lastSeenAt: now,
      });
      console.log(
        `[class-analytics] USER_JOINED_CLASS: userId=${userId} slotId=${slotId} joinedAt="${now.toISOString()}" scheduledStart="${slot.start}" source="${body.source || 'zoom_native'}"`
      );
    }

    return res.json(
      ApiResponse("1", "Class presence started", {
        presence: serializePresence(presence),
        minTrialAttendanceSeconds: minTrialAttendanceSeconds(),
      })
    );
  } catch (error) {
    return res.json(ApiResponse("0", error.message || error.toString(), {}));
  }
};

exports.leave = async (req, res) => {
  try {
    const userId = req.user && req.user.id;
    if (!userId) return res.json(ApiResponse("0", "Unauthorized", {}));

    const body = req.body || {};
    const slotId = parseSlotId(body);
    if (!slotId) return res.json(ApiResponse("0", "Valid slotId is required", {}));

    const now = new Date();
    let presence = await ClassPresence.findOne({
      where: {
        userId,
        slotId,
        leftAt: { [Op.is]: null },
        joinedAt: { [Op.gte]: new Date(Date.now() - OPEN_JOIN_HOURS * 3600000) },
      },
      order: [["joinedAt", "DESC"]],
    });

    if (!presence) {
      presence = await ClassPresence.findOne({
        where: { userId, slotId, joinedAt: { [Op.gte]: new Date(Date.now() - OPEN_JOIN_HOURS * 3600000) } },
        order: [["joinedAt", "DESC"]],
      });
    }

    if (!presence) {
      return res.json(ApiResponse("0", "No class presence found", {}));
    }

    const joinedAt = new Date(presence.joinedAt);
    const live = presence.source === LIVE || presence.source === LIVE_DONE;
    // A "leave" long after we last saw her adds nothing.
    const until = live && (presence.source === LIVE_DONE || now - new Date(presence.lastSeenAt) > LIVE_GAP_MS)
      ? new Date(presence.lastSeenAt) : now;
    const durationSeconds = Math.max(
      Number(presence.durationSeconds) || 0,
      Math.floor((until.getTime() - joinedAt.getTime()) / 1000)
    );

    presence.lastSeenAt = until;
    presence.leftAt = live ? until : presence.leftAt || now;
    if (live) presence.source = LIVE_DONE;
    presence.durationSeconds = durationSeconds;

    const totalSeconds = await secondsInClassToday(userId, slotId, presence.id, durationSeconds);
    const trialResult = await markTrialAttendanceIfEligible({
      userId,
      slotId,
      durationSeconds: totalSeconds,
      attendedAt: presence.leftAt,
    });

    if (trialResult.marked && !presence.attendanceMarkedAt) {
      presence.attendanceMarkedAt = now;
    }

    await presence.save();

    // Tell the CRM she attended (once per class per day; it ignores repeats).
    if (totalSeconds >= minTrialAttendanceSeconds()) {
      require("../../helper/crmHooks").classAttended({
        userId, slotId, attendedAt: presence.leftAt, seconds: totalSeconds,
        trialDay: trialResult.marked ? trialResult.day : null,
        journey: trialResult.journey || null,
      });
    }

    console.log(
      `[class-analytics] USER_LEFT_CLASS: userId=${userId} slotId=${slotId} durationMinutes=${Math.round(durationSeconds / 60)} durationSeconds=${durationSeconds} leftAt="${now.toISOString()}" trialAttendanceMarked=${trialResult.marked}`
    );

    return res.json(
      ApiResponse("1", "Class presence ended", {
        presence: serializePresence(presence),
        trialAttendance: {
          marked: trialResult.marked,
          reason: trialResult.reason,
          day: trialResult.day,
          thresholdSeconds: trialResult.thresholdSeconds,
        },
      })
    );
  } catch (error) {
    return res.json(ApiResponse("0", error.message || error.toString(), {}));
  }
};
