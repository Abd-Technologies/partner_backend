// Payment link button in the app (helper/paymentLinkSetting.js).
//   GET  /admin/payment-link        admin: the setting
//   POST /admin/payment-link        admin: { enabled?, url?, title?, subtitle? }
//   GET  /users/payment_link        app: { payOnline, enabled, url, title, subtitle } (url only while on)
const ApiResponse = require("../../helper/ApiResponse");
const { isAdmin, adminsOnlyMessage } = require("../../helper/roles");
const setting = require("../../helper/paymentLinkSetting");

async function admin(req, res) {
  const { User } = require("../../models");
  const me = req.user && req.user.id ? await User.findByPk(req.user.id, { attributes: ["id", "userType"] }) : null;
  if (!isAdmin(me)) { res.json(ApiResponse("0", adminsOnlyMessage(me), {})); return null; }
  return me;
}

exports.get = async (req, res) => {
  if (!(await admin(req, res))) return;
  return res.json(ApiResponse("1", "Payment link", await setting.get()));
};

exports.save = async (req, res) => {
  const me = await admin(req, res);
  if (!me) return;
  try {
    const saved = await setting.set(req.body || {}, me.id);
    const b = req.body || {};
    const msg = b.showAccounts !== undefined && b.enabled === undefined
      ? (saved.showAccounts ? "Bank accounts are shown in the app" : "Bank accounts are hidden in the app")
      : b.payOnline !== undefined && b.enabled === undefined
      ? (saved.payOnline ? "Pay online is shown in the app" : "Pay online is hidden in the app")
      : (saved.enabled ? "Payment link is on in the app" : "Payment link is off in the app");
    return res.json(ApiResponse("1", msg, saved));
  } catch (e) {
    return res.json(ApiResponse("0", e.message, {}));
  }
};

exports.forApp = async (req, res) => {
  const s = await setting.get();
  const on = !!(s.enabled && s.url);
  res.set("Cache-Control", "no-store");
  return res.json(ApiResponse("1", "ok", on
    ? { payOnline: s.payOnline !== false, showAccounts: s.showAccounts !== false, enabled: true, url: s.url, title: s.title, subtitle: s.subtitle }
    : { payOnline: s.payOnline !== false, showAccounts: s.showAccounts !== false, enabled: false }));
};
