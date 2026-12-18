const express = require("express");
const router = express.Router();
const ctrl = require("../controllers/FrontSite/appNotifyController");
const { verifyCrmInternal } = require("../helper/crmSignature");

// Server-to-server endpoints (CRM → app backend), NOT user tokens. All are
// HMAC-signed by the CRM (helper/crmSignature.js). The two below also accept
// the old x-internal-secret header until ALLOW_LEGACY_INTERNAL_SECRET=false.

// POST /internal/app-notify — push a message to a user's device (e.g. issue resolved)
router.post("/app-notify", verifyCrmInternal, ctrl.appNotify);

// POST /internal/support-ticket-update — CRM replies to / resolves a support ticket
const supportCrm = require("../controllers/FrontSite/supportCrmController");
router.post("/support-ticket-update", verifyCrmInternal, supportCrm.supportTicketUpdate);

// Support tickets for the CRM's sales reps (Nov 2026). HMAC-signed by the
// CRM (helper/crmSignature.js); acts as a sales rep: list, view, reply.
// GET  /internal/crm/support-tickets?status=open|overdue|resolved
// GET  /internal/crm/support-tickets/:id
// POST /internal/crm/support-tickets/:id/reply   { message, agent_name }
const { verifyCrmSigned } = require("../helper/crmSignature");
const tickets = require("../controllers/Admin/supportTicketAdminController");
const asyncMiddleware = require("../middlewares/async");
router.get("/crm/support-tickets", verifyCrmSigned, asyncMiddleware(tickets.listTickets));
router.get("/crm/support-tickets/:id", verifyCrmSigned, asyncMiddleware(tickets.getTicket));
router.post("/crm/support-tickets/:id/reply", verifyCrmSigned, asyncMiddleware(tickets.replyTicket));

// Payment links from the CRM (Nov 2026): plans list + create a magic link,
// signed by the CRM, acting as the rep (works whichever way she logged in).
// GET  /internal/crm/plans
// POST /internal/crm/magic-links   { PlanId, PriceDurationId, phone, crmLeadId, ..., partner_user_id? }
router.get("/crm/plans", verifyCrmSigned, asyncMiddleware(require("../controllers/Admin/AdminController").get_plans_admin));

// Class schedule for Fiza (Dec 2026): the live class slots, so the CRM never
// keeps its own copy of the times. Same signed pattern as /crm/plans.
// GET /internal/crm/class-slots → [{ start, end, type, level, trainer, days }]
// start/end in Pakistan time ("08:00 AM"); days = weekday names. Deleted
// slots (paranoid) and slots without a trainer are left out. No links.
// trainer = her first name only (admin portal); no phone, email or link.
router.get("/crm/class-slots", verifyCrmSigned, asyncMiddleware(async (req, res) => {
  const moment = require("moment-timezone");
  const { Slot, Time, User } = require("../models");
  const trainerName = (u) => {
    if (!u || String(u.userType || "").toLowerCase() !== "trainer") return null;
    const n = String(u.firstName || "").trim().split(/\s+/)[0];
    if (!/^\p{L}{2,20}$/u.test(n) || /^(test|demo|trainer|admin|user)/i.test(n)) return null;
    return n.charAt(0).toUpperCase() + n.slice(1).toLowerCase();
  };
  const rows = await Slot.findAll({
    where: { trainerId: { [require("sequelize").Op.ne]: null } },
    attributes: ["id", "start", "end", "type", "level"],
    include: [{ model: Time, attributes: ["day"] }, { model: User, attributes: ["firstName", "userType"] }],
  });
  const toPkt = (s) => {
    const t = String(s || "").trim();
    let m = t.match(/^(\d{1,2}):(\d{2})$/);            // canonical UTC HH:mm
    if (m) return moment.utc().startOf("day").hour(+m[1]).minute(+m[2]).tz("Asia/Karachi");
    m = t.match(/^(\d{1,2}):(\d{2})\s*([AaPp][Mm])$/); // legacy, already PKT
    if (m) return moment.tz(`2000-01-01 ${t.toUpperCase()}`, "YYYY-MM-DD hh:mm A", "Asia/Karachi");
    return null;
  };
  const groups = new Map();
  for (const r of rows) {
    const st = toPkt(r.start), en = toPkt(r.end);
    if (!st) continue;
    const trainer = trainerName(r.User);
    const key = [st.format("HH:mm"), r.type || "", r.level || "", trainer || ""].join("|");
    if (!groups.has(key)) groups.set(key, {
      sort: st.format("HH:mm"), start: st.format("hh:mm A"), end: en ? en.format("hh:mm A") : null,
      type: r.type || null, level: r.level || null, trainer, days: new Set(),
    });
    const day = r.Time && r.Time.day;
    if (day) groups.get(key).days.add(String(day).trim());
  }
  const out = [...groups.values()].sort((a, b) => a.sort.localeCompare(b.sort))
    .map(({ sort, days, ...g }) => ({ ...g, days: [...days] }));
  res.json({ status: "1", data: out });
}));
router.post("/crm/magic-links", verifyCrmSigned, asyncMiddleware(require("../controllers/FrontSite/magicLinkController").createLink));
// POST /internal/crm/payment-slips  { token, image_base64, mime?, app_user_id? }
// She sent the slip on WhatsApp: check it against the rep's payment request.
router.post("/crm/payment-slips", verifyCrmSigned, asyncMiddleware(require("../controllers/FrontSite/magicLinkController").redeemFromCrm));
// POST /internal/crm/payment-email  { token, email } — her email, sent after the slip.
router.post("/crm/payment-email", verifyCrmSigned, asyncMiddleware(require("../controllers/FrontSite/magicLinkController").emailFromCrm));
// GET /internal/crm/payment-accounts — Fit Her's active payment accounts (Dec 2026).
// The ONE list: the CRM, Fiza, rep messages and the offer page all read this,
// and the AI slip check matches slips against the same rows.
// Campaign offers (Dec 2026): made ONLY in the CRM; this backend stores them,
// shows them on /offer/<key> and checks every discounted payment link.
{
  const co = require("../controllers/FrontSite/campaignOfferController");
  router.post("/crm/offers/preview", verifyCrmSigned, asyncMiddleware(co.preview));
  router.post("/crm/offers/price", verifyCrmSigned, asyncMiddleware(co.price));
  router.get("/crm/offers", verifyCrmSigned, asyncMiddleware(co.list));
  router.get("/crm/offers/:key/config", verifyCrmSigned, asyncMiddleware(co.getConfig));
  router.put("/crm/offers/:key", verifyCrmSigned, asyncMiddleware(co.save));
  router.get("/crm/offers/:key", verifyCrmSigned, asyncMiddleware(co.getOne));
  router.post("/crm/offers/:key/end", verifyCrmSigned, asyncMiddleware(co.end));
}
// Trial gift (Dec 2026): percent + on/off, set in the CRM. helper/trialGift.js
router.get("/crm/trial-gift", verifyCrmSigned, asyncMiddleware(async (req, res) => {
  res.json(require("../helper/ApiResponse")("1", "Trial gift", await require("../helper/trialGift").setting()));
}));
router.put("/crm/trial-gift", verifyCrmSigned, asyncMiddleware(async (req, res) => {
  const R = require("../helper/ApiResponse");
  try {
    res.json(R("1", "Trial gift saved", await require("../helper/trialGift").saveSetting(req.body || {})));
  } catch (e) { res.json(R("0", e.message, {})); }
}));

router.get("/crm/payment-accounts", verifyCrmSigned, asyncMiddleware(require("../controllers/Admin/paymentAccountController").listActive));

// GET /internal/crm/customers — every customer account (id, phone, email,
// signed-up date), for the CRM's duplicate / missing-lead report (signed).
//
// Optional ?limit=&offset= (Nov 2026). Both default to "everything", so every
// existing caller is unaffected. The CRM's one-time backfill walks the list in
// pages rather than asking for the whole table in a single response.
// GET  /internal/crm/payment-claims?app_user_id=&phone=&email=  — WhatsApp
//      payments for her: link + slip state (why didn't her plan start?).
// POST /internal/crm/payment-claims/run { app_user_id } — attach her waiting
//      slips and start the plan now (same code as signup); returns the result.
router.get("/crm/payment-claims", verifyCrmSigned, asyncMiddleware(async (req, res) => {
  const { MagicPaymentLink, PlanImage } = require("../models");
  const { Op } = require("sequelize");
  const tail = String(req.query.phone || "").replace(/\D/g, "").slice(-10);
  const email = String(req.query.email || "").trim().toLowerCase();
  const uid = parseInt(req.query.app_user_id, 10) || null;
  const or = [];
  if (uid) or.push({ UserId: uid });
  if (tail.length === 10) or.push({ phone: { [Op.like]: `%${tail}` } });
  if (email.includes("@")) or.push({ email });
  if (!or.length) return res.json(require("../helper/ApiResponse")("0", "app_user_id, phone or email required", {}));
  const links = await MagicPaymentLink.findAll({ where: { [Op.or]: or }, order: [["id", "DESC"]], limit: 20 });
  const out = [];
  for (const l of links) {
    const img = l.redeemedPlanImageId ? await PlanImage.findByPk(l.redeemedPlanImageId) : null;
    const d = img && img.ocrData && typeof img.ocrData === "object" ? img.ocrData : {};
    out.push({
      link_id: l.id, status: l.status, phone: l.phone, email: l.email || null, link_user: l.UserId, paid: l.paidAmount,
      slip: img ? {
        id: img.id, user: img.UserId, status: img.status, waitingForSignup: d.waitingForSignup ?? null,
        planStartedAt: d.planStartedAt || null, autoApproved: d.autoApproved ?? null, reason: d.approvalReason || null,
        ocrDataType: typeof img.getDataValue("ocrData"),
      } : null,
    });
  }
  res.json(require("../helper/ApiResponse")("1", "Payment claims", { links: out }));
}));
// GET /internal/crm/pending-slips?app_user_id=&phone=&email= — Dec 2026 (Hannan):
//     her slips still waiting in Money > Slips to approve, so the CRM chat can
//     show "slip waiting in app". Read-only.
router.get("/crm/pending-slips", verifyCrmSigned, asyncMiddleware(async (req, res) => {
  const { PlanImage, User, Plan, PriceDurations, MagicPaymentLink } = require("../models");
  const { Op } = require("sequelize");
  const tail = String(req.query.phone || "").replace(/\D/g, "").slice(-10);
  const email = String(req.query.email || "").trim().toLowerCase();
  const uid = parseInt(req.query.app_user_id, 10) || null;
  const users = new Set(uid ? [uid] : []);
  const uOr = [];
  if (tail.length === 10) uOr.push({ phone: { [Op.like]: `%${tail}` } });
  if (email.includes("@")) uOr.push({ email });
  if (uOr.length) for (const u of await User.findAll({ where: { [Op.or]: uOr }, attributes: ["id"], limit: 5 })) users.add(u.id);
  const lOr = [];
  if (tail.length === 10) lOr.push({ phone: { [Op.like]: `%${tail}` } });
  if (email.includes("@")) lOr.push({ email });
  const links = lOr.length ? await MagicPaymentLink.findAll({ where: { [Op.or]: lOr }, attributes: ["id"], limit: 20 }) : [];
  const or = [];
  if (users.size) or.push({ UserId: { [Op.in]: [...users] } });
  if (links.length) or.push({ magicPaymentLinkId: { [Op.in]: links.map((l) => l.id) } });
  if (!or.length) return res.json(require("../helper/ApiResponse")("1", "Pending slips", { slips: [] }));
  const rows = await PlanImage.findAll({
    where: { status: true, [Op.or]: or },
    attributes: ["id", "price", "createdAt", "UserId", "PlanId"],
    include: [{ model: Plan, attributes: ["title"] }, { model: PriceDurations, attributes: ["duration"] }],
    order: [["createdAt", "DESC"]],
    limit: 10,
  });
  const slips = rows.map((r) => ({ id: r.id, price: r.price, createdAt: r.createdAt, user: r.UserId, plan: r.Plan ? r.Plan.title : null, duration: r.PriceDuration ? r.PriceDuration.duration : (r.PriceDurations ? r.PriceDurations.duration : null) }));
  res.json(require("../helper/ApiResponse")("1", "Pending slips", { slips }));
}));

// GET /internal/crm/member-details?app_user_id= — Dec 2026 (Hannan): her
//     classes, consultations (on time?), reviews and diet plan, for the
//     "Her details" button in the CRM chat. Read-only; each part on its own.
router.get("/crm/member-details", verifyCrmSigned, asyncMiddleware(async (req, res) => {
  const M = require("../models");
  const { Op } = require("sequelize");
  const uid = parseInt(req.query.app_user_id, 10) || 0;
  if (!uid) return res.json(require("../helper/ApiResponse")("0", "app_user_id required", {}));
  const safe = (p) => p.catch((e) => ({ error: e.message }));
  const since30 = new Date(Date.now() - 30 * 86400000);
  const nameOf = async (id) => {
    if (!id) return null;
    const u = await M.User.findByPk(id, { attributes: ["firstName", "lastName"], raw: true }).catch(() => null);
    return u ? `${u.firstName || ""} ${u.lastName || ""}`.trim() || null : null;
  };

  const classes = safe((async () => {
    const total = await M.ClassAttendance.count({ where: { user_id: uid } });
    const last30 = await M.ClassAttendance.count({ where: { user_id: uid, attended_at: { [Op.gte]: since30 } } });
    const last = await M.ClassAttendance.findOne({ where: { user_id: uid }, order: [["attended_at", "DESC"]], attributes: ["attended_at"], raw: true });
    const fb = await M.ClassFeedback.findAll({ where: { userId: uid }, order: [["classDate", "DESC"]], limit: 8, raw: true,
      attributes: ["classDate", "className", "rating", "comment", "tags", "skipped", "minutesAttended", "earlyReason"] });
    const rated = fb.filter((f) => f.rating && !f.skipped);
    return {
      total, last30, last_at: last ? last.attended_at : null,
      avg_rating: rated.length ? Math.round((rated.reduce((s, f) => s + Number(f.rating), 0) / rated.length) * 10) / 10 : null,
      recent: fb.map((f) => ({ date: f.classDate, name: f.className, rating: f.skipped ? null : f.rating, comment: f.comment || null, tags: f.tags || null, minutes: f.minutesAttended, left_early: f.earlyReason || null })),
    };
  })());

  const consultations = safe((async () => {
    const rows = await M.Appointment.findAll({ where: { userId: uid }, order: [["date", "DESC"]], limit: 6, raw: true,
      attributes: ["id", "date", "status", "kind", "dietitionId", "dietitianStartedAt", "dietitianLateAlertAt", "clientNoShowAt", "meetDietitianAttended", "meetClientAttended", "attendanceFlag", "dietitianEndedAt", "reschedule"] });
    const out = [];
    for (const a of rows) {
      const rv = await M.AppointmentReview.findOne({ where: { appointmentId: a.id }, attributes: ["rating", "comment"], raw: true }).catch(() => null);
      out.push({
        date: a.date, status: a.status, kind: a.kind || null, dietitian: await nameOf(a.dietitionId),
        dietitian_late: !!a.dietitianLateAlertAt, she_no_show: !!a.clientNoShowAt,
        started_at: a.dietitianStartedAt || null, ended_at: a.dietitianEndedAt || null,
        dietitian_joined: a.meetDietitianAttended, she_joined: a.meetClientAttended, flag: a.attendanceFlag || null,
        rescheduled: !!a.reschedule, review: rv ? { rating: rv.rating, comment: rv.comment || null } : null,
      });
    }
    return out;
  })());

  const diet = safe((async () => {
    const plan = M.DietPlan ? await M.DietPlan.findOne({ where: { userId: uid }, order: [["createdAt", "DESC"]], raw: true,
      attributes: ["status", "activatedAt", "completedAt", "createdAt", "dietitianId", "planDays"] }) : null;
    const pdf = M.PdfDietsForUserNew ? await M.PdfDietsForUserNew.findOne({ where: { userId: uid }, order: [["date", "DESC"]], raw: true, attributes: ["date", "dietStatus", "createdAt"] }).catch(() => null) : null;
    return {
      plan: plan ? { status: plan.status, made_at: plan.createdAt, active_from: plan.activatedAt, done_at: plan.completedAt, days: plan.planDays, dietitian: await nameOf(plan.dietitianId) } : null,
      pdf: pdf ? { date: pdf.date, status: pdf.dietStatus, sent_at: pdf.createdAt } : null,
    };
  })());

  const reviews = safe((async () => {
    const app = await M.Review.findAll({ where: { userId: uid }, order: [["createdAt", "DESC"]], limit: 3, raw: true, attributes: ["value", "comment", "classReview", "createdAt"] }).catch(() => []);
    const d7 = M.Day7Review ? await M.Day7Review.findOne({ where: { userId: uid }, order: [["createdAt", "DESC"]], raw: true,
      attributes: ["satisfaction", "adherencePct", "difficultyLevel", "painReported", "flagged", "flagReasons", "createdAt"] }).catch(() => null) : null;
    return {
      app: app.map((r) => ({ stars: r.value, comment: r.comment || null, class_comment: r.classReview || null, at: r.createdAt })),
      week: d7 ? { satisfaction: d7.satisfaction, adherence: d7.adherencePct, difficulty: d7.difficultyLevel, pain: !!d7.painReported, flagged: !!d7.flagged, flags: d7.flagReasons || null, at: d7.createdAt } : null,
    };
  })());

  const [c, a, d, r] = await Promise.all([classes, consultations, diet, reviews]);
  res.json(require("../helper/ApiResponse")("1", "Member details", { classes: c, consultations: a, diet: d, reviews: r }));
}));

router.post("/crm/payment-claims/run", verifyCrmSigned, asyncMiddleware(async (req, res) => {
  const { User } = require("../models");
  const u = await User.findOne({ where: { id: parseInt(req.body?.app_user_id, 10) || 0 }, attributes: ["id", "phone", "email", "userType"], raw: true });
  if (!u) return res.json(require("../helper/ApiResponse")("0", "App user not found", {}));
  const r = await require("../helper/paymentClaims").claimFor(u);
  res.json(require("../helper/ApiResponse")("1", r.started ? "Plan started" : r.claimed ? "Slip attached" : "Nothing to start", r));
}));

// POST /internal/crm/test-reset { phone, email? } — TEST ONLY (Nov 2026).
// Wipes one test customer so the WhatsApp → payment → signup flow can be
// run again: her app account(s) + plans, every payment link for the phone /
// email and the slips on them. Refused unless the phone is listed in
// TEST_RESET_PHONES (comma list) in this backend's .env.
router.post("/crm/test-reset", verifyCrmSigned, asyncMiddleware(async (req, res) => {
  const R = require("../helper/ApiResponse");
  const { Op } = require("sequelize");
  const { User, UserPlan, MagicPaymentLink, PlanImage } = require("../models");
  const tail = String(req.body?.phone || "").replace(/\D/g, "").slice(-10);
  const email = String(req.body?.email || "").trim().toLowerCase();
  const allowed = String(process.env.TEST_RESET_PHONES || "").split(",").map((p) => p.replace(/\D/g, "").slice(-10)).filter(Boolean);
  if (tail.length !== 10 || !allowed.includes(tail)) {
    return res.json(R("0", "Not a test number (add it to TEST_RESET_PHONES in the app backend .env)", {}));
  }
  const userOr = [{ phone: { [Op.like]: `%${tail}` } }];
  if (email.includes("@")) userOr.push({ email });
  const users = (await User.findAll({ where: { [Op.or]: userOr, userType: { [Op.in]: ["User", "user"] } }, attributes: ["id", "phone", "email"] }))
    .filter((u) => String(u.phone || "").replace(/\D/g, "").endsWith(tail) || (email && String(u.email || "").toLowerCase() === email));
  const userIds = users.map((u) => u.id);
  const linkOr = [{ phone: { [Op.like]: `%${tail}` } }];
  if (email.includes("@")) linkOr.push({ email });
  if (userIds.length) linkOr.push({ UserId: { [Op.in]: userIds } });
  const links = await MagicPaymentLink.findAll({ where: { [Op.or]: linkOr } });
  const linkIds = links.map((l) => l.id);
  const imgOr = [];
  if (linkIds.length) imgOr.push({ magicPaymentLinkId: { [Op.in]: linkIds } });
  const redeemed = links.map((l) => l.redeemedPlanImageId).filter(Boolean);
  if (redeemed.length) imgOr.push({ id: { [Op.in]: redeemed } });
  if (userIds.length) imgOr.push({ UserId: { [Op.in]: userIds } });
  const out = { users: userIds, payment_links: linkIds.length, slips: 0, plans: 0, errors: [] };
  if (imgOr.length) out.slips = await PlanImage.destroy({ where: { [Op.or]: imgOr } }).catch((e) => { out.errors.push(`slips: ${e.message}`); return 0; });
  if (linkIds.length) await MagicPaymentLink.destroy({ where: { id: { [Op.in]: linkIds } } }).catch((e) => out.errors.push(`links: ${e.message}`));
  if (userIds.length) out.plans = await UserPlan.destroy({ where: { userId: { [Op.in]: userIds } } }).catch((e) => { out.errors.push(`plans: ${e.message}`); return 0; });
  // Everything else that points at her account (cycle data, check-ins,
  // screening, chat…) goes first, or the account row can't be deleted.
  if (userIds.length) {
    const seq = User.sequelize;
    const [refs] = await seq.query(
      `SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.KEY_COLUMN_USAGE
        WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME = 'Users' AND TABLE_NAME <> 'Users'`
    );
    out.child_rows = {};
    for (let pass = 0; pass < 3; pass++) { // a few passes: children of children
      for (const { t, c } of refs) {
        try {
          const [r] = await seq.query(`DELETE FROM \`${t}\` WHERE \`${c}\` IN (:ids)`, { replacements: { ids: userIds } });
          const n = r?.affectedRows ?? 0;
          if (n) out.child_rows[`${t}.${c}`] = (out.child_rows[`${t}.${c}`] || 0) + n;
        } catch (_) { /* a grandchild still points here — next pass */ }
      }
    }
  }
  for (const u of users) {
    await u.destroy().catch((e) => out.errors.push(`user ${u.id}: ${e.message}`));
  }
  console.log("🧪 [test-reset]", tail, out);
  res.json(R(out.errors.length ? "0" : "1", out.errors.length ? `Partly reset: ${out.errors.join("; ").slice(0, 400)}` : "Reset", out));
}));

router.get("/crm/customers", verifyCrmSigned, asyncMiddleware(async (req, res) => {
  const { User } = require("../models");
  const { Op } = require("sequelize");

  const rawLimit = parseInt(req.query.limit, 10);
  const rawOffset = parseInt(req.query.offset, 10);
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 2000) : null;
  const offset = Number.isInteger(rawOffset) && rawOffset > 0 ? rawOffset : 0;

  // Optional lookup (Nov 2026): ?phone= matches the last 10 digits, ?email=
  // matches case-insensitively; both given → either one matches.
  const where = { userType: { [Op.in]: ["User", "user"] } };
  const phone10 = String(req.query.phone || "").replace(/\D/g, "").slice(-10);
  const email = String(req.query.email || "").trim().toLowerCase();
  const either = [];
  if (phone10.length === 10) either.push({ phone: { [Op.like]: `%${phone10}` } });
  if (email.includes("@")) either.push(require("sequelize").where(require("sequelize").fn("LOWER", require("sequelize").col("email")), email));
  if (either.length) where[Op.or] = either;

  const query = {
    where,
    attributes: ["id", "phone", "email", "firstName", "lastName", "createdAt"],
    order: [["id", "ASC"]],
    raw: true,
  };
  if (limit !== null) {
    query.limit = limit;
    query.offset = offset;
  }

  const rows = await User.findAll(query);
  res.json(require("../helper/ApiResponse")("1", "Customers", {
    count: rows.length,
    offset,
    limit: limit,
    customers: rows,
  }));
}));

// GET /internal/crm/subscriptions?limit=&offset= — every customer's current
// plan state (signed), for the CRM's nightly sync. helper/subscriptionState.js
router.get("/crm/subscriptions", verifyCrmSigned, asyncMiddleware(async (req, res) => {
  const data = await require("../helper/subscriptionState").page({ limit: req.query.limit, offset: req.query.offset });
  res.json(require("../helper/ApiResponse")("1", "Subscriptions", data));
}));

// POST /internal/crm/subscription-lookup (signed, Nov 2026)
//   { contacts: [{ key, phone?, email? }] }  (max 200)
// For campaign imports: is this woman an app customer, and is her plan live
// right now? Phone matches on the last 10 digits, email case-insensitively.
// Several accounts for one woman: the one with a live paid plan wins, then
// the newest. Same plan rules as the nightly sync (helper/subscriptionState).
//   → { results: { <key>: null | { app_user_id, phone, email, name,
//         status, plan_title, expires_at, matched_by } } }
router.post("/crm/subscription-lookup", verifyCrmSigned, asyncMiddleware(async (req, res) => {
  const R = require("../helper/ApiResponse");
  const { Op, fn, col, where: sqWhere } = require("sequelize");
  const { User, UserPlan, Plan } = require("../models");
  const { stateFor, extrasFor, realTrials } = require("../helper/subscriptionState");

  const contacts = Array.isArray(req.body?.contacts) ? req.body.contacts.slice(0, 200) : [];
  if (!contacts.length) return res.json(R("0", "contacts required", {}));
  const tailOf = (p) => { const d = String(p || "").replace(/\D/g, ""); return d.length >= 10 ? d.slice(-10) : null; };
  const emailOf = (e) => { const v = String(e || "").trim().toLowerCase(); return v.includes("@") ? v : null; };

  const tails = [...new Set(contacts.map((c) => tailOf(c.phone)).filter(Boolean))];
  const emails = [...new Set(contacts.map((c) => emailOf(c.email)).filter(Boolean))];
  const or = [];
  for (const t of tails) or.push({ phone: { [Op.like]: `%${t}` } });
  if (emails.length) or.push(sqWhere(fn("LOWER", col("email")), { [Op.in]: emails }));
  if (!or.length) return res.json(R("1", "Subscription lookup", { results: {} }));

  const users = await User.findAll({
    where: { userType: { [Op.in]: ["User", "user"] }, [Op.or]: or },
    attributes: ["id", "phone", "email", "firstName", "lastName"],
    raw: true,
  });
  const ids = users.map((u) => u.id);
  let plans = ids.length
    ? await UserPlan.findAll({
        where: { userId: { [Op.in]: ids } },
        attributes: ["id", "userId", "PlanId", "isTrial", "status", "planStatus", "expireDate", "frozenAt", "cancelledAt", "buyingDate"],
        raw: true,
      })
    : [];
  const planIds = [...new Set(plans.map((p) => p.PlanId).filter(Boolean))];
  const titles = new Map(
    (planIds.length ? await Plan.findAll({ where: { id: { [Op.in]: planIds } }, attributes: ["id", "title"], raw: true }) : [])
      .map((p) => [p.id, p.title])
  );
  const now = new Date();
  plans = await realTrials(ids, plans);
  const extras = await extrasFor(ids, plans, now);
  const enriched = users.map((u) => {
    const st = stateFor(plans.filter((p) => p.userId === u.id), titles, now);
    return {
      app_user_id: String(u.id), phone: u.phone || null, email: u.email || null,
      name: [u.firstName, u.lastName].filter(Boolean).join(" ") || null,
      ...st, ...(extras.get(u.id) || {}), _tail: tailOf(u.phone), _email: emailOf(u.email),
    };
  });
  const rank = (u) => (u.status === "active" || u.status === "frozen" ? 3 : u.status === "trial" ? 2 : u.status === "none" ? 0 : 1);
  const best = (list) => list.sort((a, b) => rank(b) - rank(a) || Number(b.app_user_id) - Number(a.app_user_id))[0] || null;

  const results = {};
  for (const c of contacts) {
    const key = String(c.key ?? "");
    if (!key) continue;
    const t = tailOf(c.phone), e = emailOf(c.email);
    let hit = t ? best(enriched.filter((u) => u._tail === t)) : null;
    let by = hit ? "phone" : null;
    if (!hit && e) { hit = best(enriched.filter((u) => u._email === e)); by = hit ? "email" : null; }
    if (!hit) { results[key] = null; continue; }
    const { _tail, _email, ...out } = hit;
    results[key] = { ...out, matched_by: by };
  }
  res.json(R("1", "Subscription lookup", { results }));
}));

// GET /internal/crm/outbox?limit=20 — CRM event queue status (signed).
router.get("/crm/outbox", verifyCrmSigned, asyncMiddleware(async (req, res) => {
  const data = await require("../helper/crmEvents").recent(parseInt(req.query.limit, 10) || 20);
  res.json(require("../helper/ApiResponse")("1", "CRM outbox", data));
}));

// Old (no-expiry) app logins, for the CRM admin page (signed).
//   GET  /internal/crm/legacy-tokens         who still uses them, cutoff, days left
//   POST /internal/crm/legacy-tokens/notify  push "please update the app" to them
router.get("/crm/legacy-tokens", verifyCrmSigned, asyncMiddleware(async (req, res) => {
  res.json(require("../helper/ApiResponse")("1", "Legacy token users", await require("../helper/legacyTokens").list()));
}));
router.post("/crm/legacy-tokens/notify", verifyCrmSigned, asyncMiddleware(async (req, res) => {
  const data = await require("../helper/legacyTokens").notify();
  res.json(require("../helper/ApiResponse")("1", `Update reminder sent to ${data.sent} user(s)`, data));
}));

module.exports = router;
