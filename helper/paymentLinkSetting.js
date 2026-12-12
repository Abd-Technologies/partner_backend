// Payment options in the app (Dec 2026).
//
// payOnline: show "Pay online" (JazzCash / EasyPaisa) on Select Payment.
//
// Payment link button:
//
// Admin sets a link (e.g. the offer page) and switches it on in the portal
// (Money → Payment accounts). While on, the app's "Select Payment" screen
// shows one more option that opens the link in the app. Stored in
// AppSettings under one key as JSON.
const KEY = "paymentWebLink";
// showAccounts: our bank accounts inside the app (Select Payment → Bank transfer).
// Off = hidden in the app at once (Google Play / Apple payment rules).
const DEFAULTS = { payOnline: true, showAccounts: true, enabled: false, url: "", title: "Tap to see bank account", subtitle: "Send the payment, then come back and upload your slip." };

const M = () => require("../models");

async function get() {
  try {
    const { AppSetting } = M();
    const row = AppSetting ? await AppSetting.findOne({ where: { key: KEY } }) : null;
    if (!row || !row.value) return { ...DEFAULTS };
    const v = typeof row.value === "string" ? JSON.parse(row.value) : row.value;
    return { ...DEFAULTS, ...(v || {}) };
  } catch (_) {
    return { ...DEFAULTS };
  }
}

function validUrl(u) {
  try {
    const x = new URL(String(u || "").trim());
    return x.protocol === "https:" || (x.protocol === "http:" && /^(localhost|127\.0\.0\.1|10\.0\.2\.2|192\.168\.)/.test(x.hostname));
  } catch (_) { return false; }
}

async function set(patch, adminId) {
  const cur = await get();
  const next = { ...cur };
  if (patch.url !== undefined) next.url = String(patch.url || "").trim().slice(0, 500);
  if (patch.title !== undefined) next.title = String(patch.title || "").trim().slice(0, 60) || DEFAULTS.title;
  if (patch.subtitle !== undefined) next.subtitle = String(patch.subtitle || "").trim().slice(0, 120);
  if (patch.payOnline !== undefined) next.payOnline = patch.payOnline === true || patch.payOnline === "true" || patch.payOnline === 1;
  if (patch.showAccounts !== undefined) next.showAccounts = patch.showAccounts === true || patch.showAccounts === "true" || patch.showAccounts === 1;
  if (patch.enabled !== undefined) next.enabled = patch.enabled === true || patch.enabled === "true" || patch.enabled === 1;
  if (next.url && !validUrl(next.url)) throw new Error("The link must start with https://");
  if (next.enabled && !next.url) throw new Error("Add the link before switching it on");
  const { AppSetting } = M();
  const [row] = await AppSetting.findOrCreate({ where: { key: KEY }, defaults: { value: JSON.stringify(next), updatedBy: adminId } });
  row.value = JSON.stringify(next);
  row.updatedBy = adminId;
  await row.save();
  return next;
}

module.exports = { get, set, KEY };
