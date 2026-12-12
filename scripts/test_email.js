// Checks the OTP mailbox settings in .env and sends one test email.
// Run from the backend folder:  node scripts/test_email.js you@example.com
require("dotenv").config();
const nodemailer = require("nodemailer");

const to = process.argv[2];
const port = parseInt(process.env.EMAIL_PORT, 10) || 465;
const host = process.env.EMAIL_HOST || "smtp.gmail.com";
console.log(`Host: ${host}  Port: ${port}  User: ${process.env.EMAIL_USERNAME}`);

const t = nodemailer.createTransport({
  host, port, secure: port === 465,
  auth: { user: process.env.EMAIL_USERNAME, pass: process.env.EMAIL_PASSWORD },
  connectionTimeout: 15000,
});

(async () => {
  try {
    await t.verify();
    console.log("Login OK");
  } catch (e) {
    console.log("LOGIN FAILED:", e.code, e.responseCode || "", e.message);
    process.exit(1);
  }
  if (!to) return console.log("Add an email address to also send a test mail.");
  // Sends a real one: node scripts/test_email.js you@example.com [otp | paymentConfirmed | planActive | planEndingSoon | planEndsToday | paymentNotApproved]
  const kind = process.argv[3] || "planActive";
  const sample = { code: "1234", name: "Ayesha", email: to, plan: "Fit Her Plan", length: "3 months", until: "11 December 2026", days: 3, url: "https://join.thefither.com/", reason: "Photo not clear" };
  console.log((await require("../helper/mailer").send(to, kind, sample)) ? `SENT: ${kind}` : "SEND FAILED (see above)");
  process.exit();
})();
