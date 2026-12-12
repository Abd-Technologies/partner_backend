// Package change (Dec 2026): ONE place that starts a package she paid for.
//
// Every purchase route calls startPackage(): AI approval (slip, pay page,
// magic link, WhatsApp, DirectPay via helper/applyPlanApproval.js), the
// admin "approve slip" button and the admin "assign plan" action.
//
// Rules (docs: "Fit Her: Renewal and Package Change Flow"):
//   general    = a package with NO dietitian (Plan.dietitianId null)
//   customised = a package WITH a dietitian
//
//   kind       when
//   new        no live paid package and none ended in the last 10 days
//   renewal    same package (live, or ended within 10 days of paying)
//   upgrade    general to customised
//   downgrade  customised to general
//   switch     another package of the same group
//
// Every kind except "new" opens a FRESH UserPlan row (so per-package
// consultations and Day 7/15/30 check-ins start over) and:
//   • adds her remaining days 1:1 (a paused plan's unused pause days are
//     already inside its end date, so they come along too);
//   • ends at 11:59 pm Pakistan time on the last day;
//   • moves her meal plan (DietPlan rows) to the new package, so the Diet
//     tab keeps showing it (after a downgrade: read only, no dietitian);
//   • moves upcoming booked calls when she keeps the same dietitian,
//     cancels them otherwise (downgrade, or a different dietitian) through
//     the existing "consultation cancelled" pop-up and push;
//   • closes the old live row (status off, ended now, planStatus expired).
// Grace: if her last paid package ended (or was cancelled) at most 10 days
// before she PAID, her meal plan and dietitian carry over. After that
// nothing carries over (her weight log / photos are per customer and stay).
// Nothing is ever deleted.

const { Op } = require("sequelize");

const DAY = 24 * 60 * 60 * 1000;
const GRACE_DAYS = 10;
const PKT_OFFSET = 5 * 60 * 60 * 1000; // Asia/Karachi, no daylight saving

const M = () => require("../models");

/** 11:59:59 pm Pakistan time on the day `d` falls on (in Pakistan). */
function endOfDayPkt(d) {
  const pk = new Date(d.getTime() + PKT_OFFSET);
  pk.setUTCHours(23, 59, 59, 0);
  return new Date(pk.getTime() - PKT_OFFSET);
}

const SYSTEM_TITLE = (t) => {
  const s = String(t || "").toLowerCase();
  return s === "free trial" || s.startsWith("system") || s.includes("trial");
};

/** "customised" when the package has a dietitian, else "general". */
function groupOf(plan) {
  return plan && plan.dietitianId ? "customised" : "general";
}

function kindFor(fromPlan, toPlan) {
  if (!fromPlan) return "new";
  if (fromPlan.id === toPlan.id) return "renewal";
  const a = groupOf(fromPlan);
  const b = groupOf(toPlan);
  if (a === "general" && b === "customised") return "upgrade";
  if (a === "customised" && b === "general") return "downgrade";
  return "switch";
}

/** Her live paid package (the one that ends last), or null. */
async function livePaidPlan(userId, now) {
  const { UserPlan, Plan } = M();
  const rows = await UserPlan.findAll({
    where: {
      userId,
      status: true,
      isTrial: { [Op.not]: true },
      cancelledAt: null,
      expireDate: { [Op.gt]: now },
    },
    include: [{ model: Plan, attributes: ["id", "title", "dietitianId", "planType"] }],
  });
  const paid = rows.filter((r) => r.Plan && !SYSTEM_TITLE(r.Plan.title));
  paid.sort((a, b) => new Date(b.expireDate) - new Date(a.expireDate));
  return paid[0] || null;
}

/** Her last paid package that ended or was cancelled within the grace window before `paidAt`. */
async function graceSource(userId, paidAt, now) {
  const { UserPlan, Plan } = M();
  const from = new Date(paidAt.getTime() - GRACE_DAYS * DAY);
  const rows = await UserPlan.findAll({
    where: {
      userId,
      isTrial: { [Op.not]: true },
      [Op.or]: [
        { expireDate: { [Op.gte]: from, [Op.lte]: now } },
        { cancelledAt: { [Op.gte]: from, [Op.lte]: now } },
      ],
    },
    include: [{ model: Plan, attributes: ["id", "title", "dietitianId", "planType"] }],
  });
  const endOf = (r) => new Date(r.cancelledAt || r.expireDate);
  const paid = rows.filter((r) => r.Plan && !SYSTEM_TITLE(r.Plan.title) && endOf(r) <= paidAt);
  paid.sort((a, b) => endOf(b) - endOf(a));
  return paid[0] || null;
}

/**
 * What kind of purchase this would be, without changing anything.
 * @returns {Promise<{kind, current, source, newPlan}>}
 */
async function classify({ userId, planId, paidAt, now = new Date() }) {
  const { Plan } = M();
  const newPlan = await Plan.findByPk(planId, { attributes: ["id", "title", "dietitianId", "planType"] });
  if (!newPlan) throw new Error("Plan not found");
  const current = await livePaidPlan(userId, now);
  const source = current || (await graceSource(userId, paidAt || now, now));
  return { kind: kindFor(source && source.Plan, newPlan), current, source, newPlan };
}

/** Cancel her upcoming booked calls tied to `planId` (existing cancel pop-up + push). */
async function cancelUpcomingCalls(planId, reasonText) {
  const { Appointment, User } = M();
  const sendNotification = require("./notification");
  const { queueConsultationCancelled } = require("./consultationCancelledPopup");
  const rows = await Appointment.findAll({
    where: { planId, date: { [Op.gte]: new Date() }, status: { [Op.in]: ["pending", "confirmed"] } },
  });
  for (const appt of rows) {
    try {
      appt.status = "canceled";
      appt.status_changed_at = new Date();
      await appt.save();
      await queueConsultationCancelled(appt, "plan_changed");
      const [client, dietitian] = await Promise.all([
        User.findByPk(appt.userId, { attributes: ["deviceToken", "firstName"] }),
        appt.dietitionId ? User.findByPk(appt.dietitionId, { attributes: ["deviceToken"] }) : null,
      ]);
      if (client && client.deviceToken) {
        await sendNotification(
          [client.deviceToken],
          { title: "Your consultation was cancelled", body: reasonText },
          { type: "appointmentCanceled", appointmentId: String(appt.id) }
        );
      }
      if (dietitian && dietitian.deviceToken) {
        await sendNotification(
          [dietitian.deviceToken],
          {
            title: "Consultation cancelled",
            body: `${(client && client.firstName) || "A client"} changed her package, so her booked consultation was cancelled. The slot is free.`,
          },
          { type: "appointmentCanceled", appointmentId: String(appt.id) }
        );
      }
    } catch (e) {
      console.error("[package] cancel call:", e.message);
    }
  }
  return rows.length;
}

/**
 * Start the package she paid for.
 * @param {object} o
 *   userId, planId, newPlanDays, price, durationIdPlan,
 *   paidAt (slip upload / payment time, for the grace check),
 *   trainerId?, dietitianId? (fallbacks from the request),
 *   now?
 * @returns {Promise<{plan, kind, renewedFrom, carriedDays, cancelledCalls}>}
 */
async function startPackage(o) {
  const { UserPlan, DietPlan, Appointment } = M();
  const now = o.now || new Date();
  const { kind, current, source, newPlan } = await classify({
    userId: o.userId,
    planId: o.planId,
    paidAt: o.paidAt || now,
    now,
  });

  const remainingMs = current ? Math.max(0, new Date(current.expireDate).getTime() - now.getTime()) : 0;
  const expireDate = endOfDayPkt(new Date(now.getTime() + remainingMs + o.newPlanDays * DAY));

  // Dietitian: general packages have none. Same package keeps hers.
  let dietitianId = null;
  if (groupOf(newPlan) === "customised") {
    const keep = kind === "renewal" && source ? source.get("dietitianId") : null;
    dietitianId = keep || newPlan.dietitianId || o.dietitianId || null;
  }

  const fresh = await UserPlan.create({
    buyingDate: now,
    expireDate,
    userId: o.userId,
    PlanId: o.planId,
    price: o.price,
    durationIdPlan: o.durationIdPlan || null,
    status: true,
    dietitianId,
    trainerId: o.trainerId || (source ? source.get("trainerId") : null) || null,
    dietitionLink: source && kind === "renewal" ? source.dietitionLink || null : null,
  });

  let cancelledCalls = 0;
  if (source && kind !== "new") {
    // Meal plan comes along (read only after a downgrade: no dietitian).
    try {
      if (DietPlan) await DietPlan.update({ userPlanId: fresh.id }, { where: { userPlanId: source.id } });
    } catch (e) {
      console.error("[package] move meal plan:", e.message);
    }
    // Upcoming calls: keep them with the same dietitian, else cancel.
    const sameDietitian = dietitianId && dietitianId === source.get("dietitianId");
    try {
      if (sameDietitian) {
        await Appointment.update(
          { planId: fresh.id },
          { where: { planId: source.id, date: { [Op.gte]: now }, status: { [Op.in]: ["pending", "confirmed"] } } }
        );
      } else {
        cancelledCalls = await cancelUpcomingCalls(
          source.id,
          kind === "downgrade"
            ? "Your consultation was cancelled because your plan no longer includes a dietitian."
            : "Your consultation was cancelled because your new plan has a different dietitian. Please book again."
        );
      }
    } catch (e) {
      console.error("[package] bookings:", e.message);
    }
  }

  if (current) {
    current.status = false;
    current.expireDate = now;
    current.planStatus = "expired";
    current.frozenAt = null;
    await current.save();
  }

  if (kind !== "new") {
    console.log(`[package] user ${o.userId}: ${kind} ${source ? source.id : "-"} -> ${fresh.id}`);
  }
  // Every way a paid plan starts comes through here, so her email does too.
  require("./mailer").planActive(o.userId, { plan: newPlan ? newPlan.title : null, until: expireDate });
  return {
    plan: fresh,
    kind,
    renewedFrom: source && kind !== "new" ? source.id : null,
    carriedDays: Math.round(remainingMs / DAY),
    cancelledCalls,
  };
}

/** The push she gets once her purchase is approved. */
function approvalMessage(kind, { planTitle, expireDate, carriedDays }) {
  const until = new Date(expireDate).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Asia/Karachi" });
  const added = carriedDays > 0 ? ` ${carriedDays} days from your old plan were added.` : "";
  if (kind === "renewal") return { title: "Renewed!", body: `Your plan now runs until ${until}.${added}` };
  if (kind === "upgrade") return { title: "Welcome to your customised plan", body: `Book your first consultation to get your diet plan. Your plan runs until ${until}.${added}` };
  if (kind === "downgrade") return { title: "Your plan is updated", body: `You're now on ${planTitle || "your new plan"}, until ${until}. Your last diet plan stays in the Diet tab.` };
  if (kind === "switch") return { title: "Your plan is updated", body: `You're now on ${planTitle || "your new plan"}, until ${until}.${added}` };
  return null; // new: the caller's usual welcome
}

/** True when she has a live package with a dietitian (customised). */
async function hasLiveDietitianPackage(userId, now = new Date()) {
  const live = await livePaidPlan(userId, now);
  return !!(live && (live.get("dietitianId") || (live.Plan && live.Plan.dietitianId)));
}

module.exports = {
  hasLiveDietitianPackage,
  startPackage,
  classify,
  approvalMessage,
  groupOf,
  endOfDayPkt,
  GRACE_DAYS,
};
