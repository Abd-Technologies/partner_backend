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
  try {
    const info = await t.sendMail({
      from: `"FitHer" <${process.env.EMAIL_USERNAME}>`,
      to, subject: "FitHer test email", text: "If you see this, OTP emails work.",
    });
    console.log("SENT:", info.response);
  } catch (e) {
    console.log("SEND FAILED:", e.code, e.responseCode || "", e.message);
  }
})();
