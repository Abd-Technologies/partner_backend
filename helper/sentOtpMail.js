// Login / password code by email. The design and sending are in helper/mailer.js.
module.exports = function sentOtpMail(subject, body, email) {
  const code = (String(body).match(/\b\d{4,6}\b/) || [])[0];
  return require("./mailer").otp(email, code || body);
};
