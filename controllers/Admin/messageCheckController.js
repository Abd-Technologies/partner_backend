/**
 * Are emails and phone notifications going out? (portal, Dec 2026)
 *   GET  /admin/messages/status             { email, push }   working | problem | idle
 *   GET  /admin/messages?channel=&failed=1&q=   latest 100 of the last 7 days
 *   POST /admin/messages/test  { channel: "email" | "push", email }
 *
 * "Sent" = the mail server / Google accepted it. Admin only.
 */
const { Op } = require("sequelize");
const ApiResponse = require("../../helper/ApiResponse");
const M = () => require("../../models");
const DAY = 86400000;

const KIND = {
  otp: "Verification code", paymentConfirmed: "Payment is confirmed", planActive: "Plan is active", paymentNotApproved: "Payment not approved",
  planEndingSoon: "Plan ends in 3 days", planEndsToday: "Plan ends today", test: "Test email",
};

// The app was removed or reinstalled: normal, not a fault of ours.
const GONE = ["messaging/registration-token-not-registered", "messaging/invalid-registration-token"];

function pushReason(code, message) {
  if (GONE.includes(code)) return "The app was removed from her phone, or she logged out";
  if (/auth|credential|mismatch/i.test(`${code}`)) return "Google refused our notification key (Firebase)";
  return message || code || "Not delivered";
}

function emailReason(raw) {
  const e = String(raw || "");
  if (/EAUTH|535|Invalid login/i.test(e)) return "The mailbox email or password in .env is wrong";
  if (/CERT|certificate/i.test(e)) return "The mail server's security certificate has a problem";
  if (/ETIMEDOUT|ECONN|ESOCKET|ENOTFOUND|EDNS|timeout/i.test(e)) return "The mail server can't be reached";
  if (/not set/i.test(e)) return "The email settings (EMAIL_) are missing in .env";
  if (/EENVELOPE|550|553|recipient/i.test(e)) return "Her email address doesn't work";
  return e || "Not sent";
}
const herFault = (raw) => /EENVELOPE|550|553|recipient/i.test(String(raw || ""));

async function emailStatus() {
  const { EmailLog } = M();
  const since = new Date(Date.now() - DAY);
  const [sent, failed, last, lastOk] = await Promise.all([
    EmailLog.count({ where: { ok: true, createdAt: { [Op.gte]: since } } }),
    EmailLog.count({ where: { ok: false, createdAt: { [Op.gte]: since } } }),
    EmailLog.findAll({ order: [["id", "DESC"]], limit: 5 }),
    EmailLog.findOne({ where: { ok: true }, order: [["id", "DESC"]] }),
  ]);
  const ours = last.filter((r) => r.ok || !herFault(r.error)); // her wrong address isn't a fault of ours
  let state = !ours.length ? "idle" : ours[0].ok ? "working" : "problem";
  let reason = state === "problem" ? emailReason(ours[0].error) : null;
  if (!process.env.EMAIL_USERNAME || !process.env.EMAIL_PASSWORD) { state = "problem"; reason = emailReason("not set"); }
  return { state, reason, sent24h: sent, failed24h: failed, lastSentAt: lastOk ? lastOk.createdAt : null, from: process.env.EMAIL_USERNAME || null };
}

async function pushStatus() {
  const { UserNotification: N } = M();
  const since = new Date(Date.now() - DAY);
  const notGone = { [Op.or]: [{ errorCode: null }, { errorCode: { [Op.notIn]: GONE } }] };
  const [sent, failed, last, lastOk] = await Promise.all([
    N.count({ where: { deliveryStatus: "sent", sentAt: { [Op.gte]: since } } }),
    N.count({ where: { deliveryStatus: "failed", sentAt: { [Op.gte]: since } } }),
    N.findAll({ where: notGone, attributes: ["deliveryStatus", "errorCode", "errorMessage"], order: [["id", "DESC"]], limit: 5 }),
    N.findOne({ where: { deliveryStatus: "sent" }, attributes: ["sentAt"], order: [["id", "DESC"]] }),
  ]);
  const state = !last.length ? "idle" : last.some((r) => r.deliveryStatus === "sent") ? "working" : "problem";
  return {
    state, reason: state === "problem" ? pushReason(last[0].errorCode, last[0].errorMessage) : null,
    sent24h: sent, failed24h: failed, lastSentAt: lastOk ? lastOk.sentAt : null,
  };
}

const safe = (p) => p.catch((e) => ({ state: "problem", reason: e.message, sent24h: 0, failed24h: 0, lastSentAt: null }));

exports.status = async (req, res) => {
  const [email, push] = await Promise.all([safe(emailStatus()), safe(pushStatus())]);
  return res.json(ApiResponse("1", "ok", { email, push }));
};

exports.list = async (req, res) => {
  const { EmailLog, UserNotification, User } = M();
  const channel = String(req.query.channel || "");
  const failed = String(req.query.failed || "") === "1";
  const q = String(req.query.q || "").trim().slice(0, 60);
  const since = new Date(Date.now() - 7 * DAY);
  const rows = [];

  let ids = null;
  if (q) {
    const like = { [Op.like]: `%${q}%` };
    ids = (await User.findAll({
      where: { [Op.or]: [{ email: like }, { firstName: like }, { lastName: like }, { phone: like }] }, attributes: ["id", "email"], limit: 50,
    }));
  }
  if (channel !== "push") {
    const where = { createdAt: { [Op.gte]: since } };
    if (failed) where.ok = false;
    if (q) where[Op.or] = [{ toEmail: { [Op.like]: `%${q}%` } }, { toEmail: { [Op.in]: ids.map((u) => u.email).filter(Boolean) } }];
    for (const r of await EmailLog.findAll({ where, order: [["id", "DESC"]], limit: 100 })) {
      rows.push({ channel: "email", to: r.toEmail, what: KIND[r.kind] || r.kind, ok: r.ok, reason: r.ok ? null : emailReason(r.error), at: r.createdAt });
    }
  }
  if (channel !== "email") {
    const where = { sentAt: { [Op.gte]: since } };
    if (failed) where.deliveryStatus = "failed";
    if (q) where.userId = { [Op.in]: ids.map((u) => u.id) };
    const list = await UserNotification.findAll({
      where, attributes: ["userId", "title", "deliveryStatus", "errorCode", "errorMessage", "sentAt"], order: [["id", "DESC"]], limit: 100,
    });
    const users = await User.findAll({ where: { id: { [Op.in]: [...new Set(list.map((r) => r.userId).filter(Boolean))] } }, attributes: ["id", "firstName", "lastName", "email"] });
    const by = new Map(users.map((u) => [u.id, u]));
    for (const r of list) {
      const u = by.get(r.userId);
      const name = u ? `${u.firstName || ""} ${u.lastName || ""}`.trim() || u.email : null;
      const ok = r.deliveryStatus === "sent";
      rows.push({ channel: "push", to: name || "Unknown phone", what: r.title, ok, reason: ok ? null : pushReason(r.errorCode, r.errorMessage), at: r.sentAt });
    }
  }
  rows.sort((a, b) => new Date(b.at) - new Date(a.at));
  return res.json(ApiResponse("1", "ok", { items: rows.slice(0, 100) }));
};

exports.test = async (req, res) => {
  const { channel } = req.body || {};
  const email = String((req.body || {}).email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.json(ApiResponse("0", "Enter a valid email.", {}));
  if (channel === "email") {
    const r = await require("../../helper/mailer").deliver(email, "test", {});
    return res.json(r.ok ? ApiResponse("1", `Test email sent to ${email}. Please check the inbox and spam.`, {}) : ApiResponse("0", emailReason(r.error), {}));
  }
  if (channel === "push") {
    const u = await M().User.findOne({ where: { email }, attributes: ["id", "deviceToken"] });
    if (!u) return res.json(ApiResponse("0", "There is no app account with this email.", {}));
    if (!u.deviceToken) return res.json(ApiResponse("0", "No phone is connected to this account. Log in to the app on the phone, allow notifications, then try again.", {}));
    const r = await require("../../helper/notification")([u.deviceToken], { title: "Fit Her test", body: "Notifications are working." }, { type: "testPush" });
    if (r && r.successCount > 0) return res.json(ApiResponse("1", "Test notification sent. Please check the phone.", {}));
    const last = await M().UserNotification.findOne({ where: { deviceToken: u.deviceToken, type: "testPush" }, order: [["id", "DESC"]] });
    return res.json(ApiResponse("0", last && last.deliveryStatus === "failed" ? pushReason(last.errorCode, last.errorMessage) : "The notification could not be sent. Please try again.", {}));
  }
  return res.json(ApiResponse("0", "Choose email or push.", {}));
};

exports._reasons = { emailReason, pushReason };
