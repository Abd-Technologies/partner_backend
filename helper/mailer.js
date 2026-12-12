/**
 * mailer.js — every email Fit Her sends to a client (Dec 2026). One design,
 * one mailbox (EMAIL_* in .env). Nothing here ever throws: a mail that can't
 * be sent must not stop a payment or a login.
 *
 *   otp(email, code)                 login / password code
 *   paymentConfirmed(planImage)      paid before she has an app account
 *   planActive(userId, {...})        her plan has started
 *   paymentRejected(planImage, reason)  the admin did not approve her slip
 *   planEndingSoon / planEndsToday   renew (helper/renewalReminders.js)
 */
const PLAY = process.env.PLAY_STORE_URL || "https://play.google.com/store/apps/details?id=com.abtechnologies.fitHer";
const IOS = process.env.APP_STORE_URL || "https://apps.apple.com/app/id6558546529";
const SUPPORT = "support@thefither.com";
const FONT = "font-family:Poppins,Segoe UI,Helvetica,Arial,sans-serif;";

const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const day = (d) => new Date(d).toLocaleDateString("en-GB", { timeZone: "Asia/Karachi", day: "numeric", month: "long", year: "numeric" });

// ── The design ──
// Gmail's dark mode repaints background colours, so our greens came out wrong.
// It leaves gradients and pictures alone: the header is a picture, the rest are flat gradients.
const LOCK = (c) => `background:${c};background-image:linear-gradient(${c},${c});`;
const p = (html) => `<p style="${FONT}margin:0 0 16px;font-size:15px;line-height:1.65;color:#3B5244;">${html}</p>`;
const rows = (list) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 22px;border:1px solid #D8EDD4;border-radius:12px;">${list
  .filter(([, v]) => v).map(([k, v], i) => `<tr><td style="${FONT}padding:13px 18px;font-size:14px;color:#6F8B7A;${i ? "border-top:1px solid #E8F4E0;" : ""}">${esc(k)}</td><td align="right" style="${FONT}padding:13px 18px;font-size:14px;font-weight:600;color:#163220;${i ? "border-top:1px solid #E8F4E0;" : ""}">${esc(v)}</td></tr>`).join("")}</table>`;
const button = (text, url) => `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 12px;"><tr><td bgcolor="#6DC55A" style="border-radius:12px;${LOCK("#6DC55A")}"><a href="${esc(url)}" style="${FONT}display:inline-block;padding:14px 26px;font-size:15px;font-weight:700;color:#163220;text-decoration:none;">${esc(text)}</a></td></tr></table>`;

function page({ title, preview, body }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(title)}</title></head>
<body style="margin:0;padding:0;background:#EEF6EA;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(preview || "")}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#EEF6EA"><tr><td align="center" style="padding:28px 14px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:18px;overflow:hidden;">
<tr><td bgcolor="#163220" style="${LOCK("#163220")}"><img src="cid:fitherlogo" width="560" alt="Fit Her" style="display:block;width:100%;height:auto;border:0;${FONT}color:#ffffff;font-size:22px;font-weight:700;"></td></tr>
<tr><td style="padding:34px 32px 22px;">
<h1 style="${FONT}margin:0 0 18px;font-size:22px;line-height:1.3;font-weight:700;color:#163220;">${esc(title)}</h1>
${body}
<p style="${FONT}margin:22px 0 0;font-size:15px;line-height:1.6;color:#3B5244;">Warm regards,<br><b style="color:#163220;">The Fit Her Team</b></p>
</td></tr>
<tr><td style="padding:20px 32px 26px;border-top:1px solid #E8F4E0;"><p style="${FONT}margin:0;font-size:12.5px;line-height:1.7;color:#6F8B7A;">Need help? Reply to this email or write to <a href="mailto:${SUPPORT}" style="color:#2F7A24;">${SUPPORT}</a><br><a href="https://thefither.com" style="color:#2F7A24;">thefither.com</a></p></td></tr>
</table></td></tr></table></body></html>`;
}
const hi = (name) => p(`Dear ${esc(name || "Member")},`);

// ── The emails ──
const emails = {
  otp: ({ code }) => ({
    subject: "Your Fit Her verification code",
    text: `Your Fit Her verification code is ${code}. It expires in 10 minutes. If you did not request it, please ignore this email.`,
    html: page({
      title: "Your verification code", preview: "This code expires in 10 minutes.",
      body: p("Please use the code below to continue.") +
        `<div style="${FONT}margin:4px 0 22px;padding:20px;border-radius:12px;background:#F5FBF2;border:1px solid #D8EDD4;text-align:center;font-size:32px;font-weight:700;letter-spacing:8px;color:#163220;">${esc(code)}</div>` +
        p("This code expires in 10 minutes. Please do not share it with anyone. If you did not request it, you can ignore this email."),
    }),
  }),
  paymentConfirmed: ({ name, plan, length, email }) => ({
    subject: "Your Fit Her payment is confirmed",
    text: `Your payment is confirmed. Plan: ${[plan, length].filter(Boolean).join(", ")}. Download Fit Her (Android: ${PLAY} iPhone: ${IOS}) and log in with ${email}. Your plan starts when you log in.`,
    html: page({
      title: "Your payment is confirmed", preview: "One step left: log in to the Fit Her app.",
      body: hi(name) + p("Thank you for joining Fit Her. We have received your payment and your plan is ready.") +
        rows([["Plan", plan], ["Duration", length], ["Log in with", email]]) +
        p(`<b style="color:#163220;">To start your plan</b><br>1. Download the Fit Her app.<br>2. Tap Continue with Google or Apple and choose <b>${esc(email)}</b>, or sign up with this email.`) +
        button("Download for Android", PLAY) + button("Download for iPhone", IOS),
    }),
  }),
  planActive: ({ name, plan, until }) => ({
    subject: "Your Fit Her plan is active",
    text: `Your ${plan || "Fit Her"} plan is active${until ? ` until ${until}` : ""}. Open the Fit Her app to join your next live class.`,
    html: page({
      title: "Your plan is active", preview: "Open the app to join your next live class.",
      body: hi(name) + p("Your payment has been confirmed and your Fit Her plan is now active.") +
        rows([["Plan", plan], ["Active until", until]]) +
        p("Open the Fit Her app to see your class timings and join your next live class. We look forward to supporting you."),
    }),
  }),
};

const renewSteps = (url) => p(`<b style="color:#163220;">To renew</b><br>Open the Fit Her app and choose your plan${url ? ", or renew online using the button below with this same email" : ""}.`) + (url ? button("Renew my plan", url) : "") +
  p("If you have already renewed, please ignore this email.");
emails.planEndingSoon = ({ name, plan, until, days, url }) => ({
  subject: `Your Fit Her plan ends in ${days} days`,
  text: `Your ${plan || "Fit Her"} plan ends on ${until}. Renew in the Fit Her app${url ? ` or at ${url}` : ""} to continue without a break. If you have already renewed, please ignore this email.`,
  html: page({
    title: `Your plan ends in ${days} days`, preview: "Renew now to continue without a break.",
    body: hi(name) + p("Thank you for being part of Fit Her. Your plan is ending soon. Renewing before it ends keeps your live classes, diet plan and progress going without a break.") +
      rows([["Plan", plan], ["Ends on", until]]) + renewSteps(url),
  }),
});
emails.planEndsToday = ({ name, plan, until, url }) => ({
  subject: "Your Fit Her plan ends today",
  text: `Your ${plan || "Fit Her"} plan ends today, ${until}. Renew in the Fit Her app${url ? ` or at ${url}` : ""}. Your meal plan and progress stay saved for 10 days. If you have already renewed, please ignore this email.`,
  html: page({
    title: "Your plan ends today", preview: "Your progress stays saved for 10 days.",
    body: hi(name) + p("Today is the last day of your Fit Her plan. Renew today to continue your live classes and diet plan.") +
      rows([["Plan", plan], ["Ends on", until]]) + p("Your meal plan and progress stay saved for 10 days, so you can pick up where you left off.") + renewSteps(url),
  }),
});
// "Photo not clear": the same payment can be sent again (helper/slipReuse.js).
const unclear = (r) => /^photo not clear$/i.test(String(r || "").trim());
emails.paymentNotApproved = ({ name, reason, url, inApp }) => ({
  subject: "About your Fit Her payment",
  text: `We could not approve your payment slip.${reason ? ` Reason: ${reason}.` : ""}${unclear(reason) ? " You do not need to pay again, just send a clear photo of the same payment." : ""} ${url ? `Please send a correct slip here: ${url}` : inApp ? "Please send a correct slip in the Fit Her app." : "Please reply to this email and we will help you."} If you have already paid and think this is a mistake, please reply with your payment screenshot.`,
  html: page({
    title: "We could not approve your payment", preview: "Please send a correct payment slip.",
    body: hi(name) + p("Thank you for choosing Fit Her. We checked your payment slip but could not approve it.") +
      (reason ? rows([["Reason", reason]]) : "") +
      (unclear(reason) ? p("<b style=\"color:#163220;\">You do not need to pay again.</b> Just send a clear photo of the same payment.") : "") +
      p(url ? "Please send a correct payment slip using the button below." : inApp ? "Please open the Fit Her app and send a correct payment slip." : "Please reply to this email and we will help you complete your payment.") +
      (url ? button("Send a new slip", url) : "") +
      p("If you have already paid and think this is a mistake, please reply to this email with your payment screenshot. We are happy to help."),
  }),
});
emails.test = () => ({
  subject: "Fit Her test email", text: "Fit Her emails are working.",
  html: page({ title: "Emails are working", preview: "This is a test.", body: p("This is a test email from the Fit Her admin portal. If you can read it, emails are going out correctly.") }),
});

// ── Sending ──
let transport = null;
let logo = null;
function mailer() {
  if (!transport) {
    const port = parseInt(process.env.EMAIL_PORT, 10) || 465;
    transport = require("nodemailer").createTransport({
      host: process.env.EMAIL_HOST || "smtp.gmail.com", port, secure: port === 465,
      auth: { user: process.env.EMAIL_USERNAME, pass: process.env.EMAIL_PASSWORD },
      connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 20000,
    });
  }
  return transport;
}
// Made up addresses bounce, and bounces send our real mail to spam.
const real = (e) => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(e) && !/@(example|test|dummy|fake|abc|xyz)\./i.test(e);

/** For the portal's "Email & notifications" screen. */
function log(toEmail, kind, ok, error) {
  try {
    const { EmailLog } = require("../models");
    if (!EmailLog) return;
    EmailLog.create({ toEmail: toEmail.slice(0, 160), kind, ok, error: error ? String(error).slice(0, 255) : null }).catch(() => {});
    if (Math.random() < 0.01) EmailLog.destroy({ where: { createdAt: { [require("sequelize").Op.lt]: new Date(Date.now() - 60 * 86400000) } } }).catch(() => {});
  } catch (_) { /* a log must never stop a mail */ }
}

/** { ok, error } */
async function deliver(to, kind, data = {}) {
  const email = String(to || "").trim();
  if (!real(email)) return { ok: false, error: "EENVELOPE not a real address" };
  if (!process.env.EMAIL_USERNAME) { log(email, kind, false, "EMAIL_ settings not set"); return { ok: false, error: "EMAIL_ settings not set" }; }
  try {
    const m = emails[kind](data);
    if (!logo) logo = require("fs").readFileSync(require("path").join(__dirname, "..", "public", "email", "header.png"));
    await mailer().sendMail({
      from: `"Fit Her" <${process.env.EMAIL_USERNAME}>`, to: email, subject: m.subject, text: m.text, html: m.html,
      attachments: [{ filename: "fither.png", content: logo, cid: "fitherlogo", contentDisposition: "inline" }],
    });
    log(email, kind, true);
    return { ok: true };
  } catch (e) {
    const error = `${e.code || ""} ${e.message}`.trim();
    console.error(`[mailer] ${kind}:`, error);
    log(email, kind, false, error);
    return { ok: false, error };
  }
}
const send = async (to, kind, data) => (await deliver(to, kind, data)).ok;

const otp = (email, code) => send(email, "otp", { code });

/** Her payment passed but she has no app account yet (slip on a payment link). */
async function paymentConfirmed(planImage) {
  try {
    if (!planImage || !planImage.magicPaymentLinkId) return false;
    const { MagicPaymentLink, Plan, PriceDurations } = require("../models");
    const link = await MagicPaymentLink.findByPk(planImage.magicPaymentLinkId);
    if (!link || !link.email) return false;
    const [plan, dur] = await Promise.all([
      Plan.findByPk(planImage.PlanId || link.PlanId, { attributes: ["title"] }),
      PriceDurations.findByPk(planImage.PriceDurationId || link.PriceDurationId, { attributes: ["duration"] }),
    ]);
    const months = Math.round((parseInt((String(dur && dur.duration).match(/\d+/) || [0])[0], 10) || 0) / 30);
    return send(link.email, "paymentConfirmed", {
      email: link.email, plan: plan && plan.title.replace(/\s*\([^)]*\)/g, ""), length: months ? `${months} month${months > 1 ? "s" : ""}` : null,
    });
  } catch (e) { console.error("[mailer] paymentConfirmed:", e.message); return false; }
}

/** The admin did not approve her slip. Her payment link is open again, if she had one. */
async function paymentRejected(planImage, reason) {
  try {
    const { User, MagicPaymentLink } = require("../models");
    const user = planImage.UserId ? await User.findByPk(planImage.UserId, { attributes: ["email", "firstName"] }) : null;
    const link = planImage.magicPaymentLinkId ? await MagicPaymentLink.findByPk(planImage.magicPaymentLinkId) : null;
    const to = (user && user.email) || (link && link.email);
    if (!to) return false;
    const base = String(process.env.OFFER_PAGE_BASE_URL || "").replace(/\/+$/, "");
    const open = link && ["pending", "opened"].includes(link.status) && new Date(link.expiresAt) > new Date();
    return send(to, "paymentNotApproved", {
      name: user && user.firstName, reason,
      url: open && /^https:/.test(base) ? `${base}/pay/${link.token}` : null,
      inApp: !!user && !link,
    });
  } catch (e) { console.error("[mailer] paymentRejected:", e.message); return false; }
}

async function planActive(userId, { plan, until } = {}) {
  try {
    const u = await require("../models").User.findByPk(userId, { attributes: ["email", "firstName"] });
    if (!u || !u.email) return false;
    return send(u.email, "planActive", { name: u.firstName, plan: plan && String(plan).replace(/\s*\([^)]*\)/g, ""), until: until ? day(until) : null });
  } catch (e) { console.error("[mailer] planActive:", e.message); return false; }
}

module.exports = { deliver, send, day, otp, paymentConfirmed, paymentRejected, planActive, emails };
