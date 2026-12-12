'use strict';
/**
 * Personal payment page (Dec 2026, public, no login).
 *
 *   GET  /pay/:token                    her offer page in "ticket" mode: her
 *                                       package + price, accounts, pay sheet
 *   GET  /pay/:token/data               the same as JSON, for the separate page
 *                                       (fither-offer-page, OFFER_PAGE_BASE_URL)
 *   POST /pay/:token/email              { email } the email she'll use in the app
 *   POST /pay/:token/package            { planId, priceDurationId } → re-price the ticket
 *   POST /pay/:token/online             { msisdn, email, name } → DirectPay URL
 *   GET  /pay/:token/online-return?ref= DirectPay sends her back here after paying
 *
 * The token is a payment ticket (MagicPaymentLink) made by the CRM. Every
 * price comes from the server (helper/campaignOffers.priceFor): the list
 * price, or the ticket's campaign offer price. Slip upload uses the existing
 * POST /magic-links/:token/redeem.
 *
 * Online payments: DirectPay does not confirm to us server-to-server yet, so
 * by default an online payment waits for the admin to confirm it in the
 * DirectPay merchant portal (same "Confirm payments" list as slips).
 * DIRECTPAY_WEB_AUTOSTART=true starts the plan at once instead (the in-app
 * DirectPay behaviour), still with the admin check afterwards.
 *
 * Web only: never linked from inside the Play app (Google Play payments policy).
 */
const { Op } = require('sequelize');
const ApiResponse = require('../../helper/ApiResponse');
const { loadOffer } = require('../../helper/offerData');
const offers = require('../../helper/campaignOffers');

const PUBLIC_BASE = (process.env.PUBLIC_BASE_URL || 'https://backend.thefither.com').replace(/\/+$/, '');
const TOKEN_RE = /^[A-Za-z0-9_-]{6,64}$/;
const ONLINE_WINDOW_MS = 3 * 3600 * 1000;
const M = () => require('../../models');

// Where fither-offer-page is hosted. Set: /pay/<token> opens that page.
const PAGE_BASE = (process.env.OFFER_PAGE_BASE_URL || '').replace(/\/+$/, '');
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Online payment is set up AND the admin has it switched on (Payment accounts). */
const onlineOn = async () => directPayReady() && (await require('../../helper/paymentLinkSetting').get()).payOnline !== false;
const directPayReady = () => !!(process.env.DIRECTPAY_CLIENT_ID && process.env.DIRECTPAY_CLIENT_SECRET);

/** Calling code → ISO country, for her accounts. Pakistan when unsure. */
function countryOfPhone(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (!d || /^0/.test(d) || /^92/.test(d)) return 'PK';
  const map = [['971', 'AE'], ['966', 'SA'], ['974', 'QA'], ['965', 'KW'], ['968', 'OM'], ['973', 'BH'], ['44', 'GB'], ['61', 'AU'], ['1', 'US']];
  const hit = map.find(([code]) => d.startsWith(code));
  return hit ? hit[1] : 'PK';
}

const monthsOf = (dur) => {
  const days = parseInt(String((dur && dur.duration) || '').match(/\d+/)?.[0] || '0', 10);
  return Math.round(days / 30) || null;
};

async function findLink(token) {
  if (!TOKEN_RE.test(String(token || ''))) return null;
  const { MagicPaymentLink, Plan, PriceDurations } = M();
  return MagicPaymentLink.findOne({
    where: { token },
    include: [
      { model: Plan, attributes: ['id', 'title'], required: false },
      { model: PriceDurations, attributes: ['id', 'duration'], required: false },
    ],
  });
}

/** open | active | signup | review | online_review | expired | cancelled */
async function ticketState(link) {
  if (link.status === 'cancelled') return 'cancelled';
  if (link.status !== 'redeemed') {
    return new Date(link.expiresAt) < new Date() ? 'expired' : 'open';
  }
  const { PlanImage, UserPlan } = M();
  const img = link.redeemedPlanImageId ? await PlanImage.findByPk(link.redeemedPlanImageId) : null;
  if (!img) return 'review';
  let d = img.ocrData;
  if (typeof d === 'string') { try { d = JSON.parse(d); } catch (_) { d = {}; } }
  d = d || {};
  if (d.waitingForSignup === true) return 'signup';
  if (img.UserId && (d.planStartedAt || d.autoApproved || img.verifyStatus === 'received')) {
    const live = await UserPlan.findOne({
      where: { UserId: img.UserId, PlanId: img.PlanId, status: true, expireDate: { [Op.gt]: new Date() } },
      attributes: ['id'],
    }).catch(() => null);
    if (live) return 'active';
  }
  return d.method === 'directpay' ? 'online_review' : 'review';
}

/** Page extras (features, timetable, numbers…) for offers made in the CRM. */
async function withExtras(offer) {
  const baseKey = process.env.OFFER_PAGE_BASE || 'reactivation';
  if (!offer || offer.key === baseKey) return offer;
  const base = await loadOffer(baseKey).catch(() => null);
  if (!base) return offer;
  const out = { ...offer };
  for (const k of ['subtitle', 'features', 'goals', 'heroImage', 'whatsapp', 'holdHours', 'showResults', 'appShots']) {
    if (out[k] == null && base[k] != null) out[k] = base[k];
  }
  if (!out.static && base.static) {
    const { plans: _p, ...rest } = base.static; // never another offer's typed prices
    out.static = rest;
  }
  return out;
}

async function payPage(req, res) {
  const { offerPage, notFoundPage } = require('./offerPageController');
  const link = await findLink(req.params.token);
  if (!link) return notFoundPage(res);
  res.set('X-Robots-Tag', 'noindex'); // her own link: never in Google
  if (PAGE_BASE && PAGE_BASE !== PUBLIC_BASE) {
    const q = String(req.originalUrl || '').split('?')[1];
    return res.redirect(302, `${PAGE_BASE}/pay/${encodeURIComponent(link.token)}${q ? `?${q}` : ''}`);
  }
  return offerPage(req, res, await ticketFor(link));
}

async function payData(req, res) {
  const { sendData } = require('./offerPageController');
  const link = await findLink(req.params.token);
  if (!link) return res.status(404).json(ApiResponse('0', 'Link not found', {}));
  const { offer, ...rest } = await ticketFor(link);
  if (offer.key === 'pay') delete offer.subtitle; // another offer's words ("lowest price"); the page has its own
  return sendData(req, res, offer, rest);
}

/** The email she'll use in the app: her plan goes to that account. */
async function setEmail(req, res) {
  const link = await findLink(req.params.token);
  if (!link) return res.status(404).json(ApiResponse('0', 'Link not found', {}));
  if ((await ticketState(link)) !== 'open') return res.json(ApiResponse('0', 'This payment link can no longer be changed.', {}));
  const email = String((req.body || {}).email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 160) return res.json(ApiResponse('0', 'Enter a valid email.', {}));
  if (!link.UserId) { link.email = email; await link.save(); }
  return res.json(ApiResponse('1', 'Saved', { signupWith: signupWith(link) }));
}

const signupWith = (link) => {
  const last10 = String(link.phone || '').replace(/\D/g, '').slice(-10);
  return link.email || (last10 ? `the number ending ${last10.slice(-4)}` : 'this number');
};

/** Everything the page needs for her ticket: { offer, ticket, accounts, online, store }. */
async function ticketFor(link) {

  // The offer this ticket was priced under, or plain prices (every length).
  const { currency, country } = await require('../../helper/rupees').linkPrice(link);
  let offer = link.offerKey ? await loadOffer(link.offerKey) : null;
  if (!offer || offer.ended) {
    offer = {
      key: 'pay', title: 'Your Fit Her plan', allLengths: true, offers: {}, country, // her own country's prices
      endsAt: null, ended: false,
    };
  }
  // Made with her trial gift: the page shows her gift prices.
  const T = require('../../helper/trialGift');
  const gift = T.isGiftLink(link) ? await T.live(link.UserId).catch(() => null) : null;
  if (gift) offer = { ...offer, title: 'A gift for you', allLengths: true, discountPct: gift.percent, gift: true, endsAt: gift.expiresAt, ended: false };
  offer = await withExtras(offer);

  const state = await ticketState(link);
  const { listActive } = require('../../helper/paymentAccounts');
  const accounts = (await listActive(countryOfPhone(link.phone)).catch(() => [])).map((a) => ({
    kind: a.kind, provider: a.provider, title: a.title, number: a.number, iban: a.iban || null,
  }));
  // No app account with her phone or email yet, and no email to wait for: ask her.
  const known = !!(link.UserId || (await require('../../helper/paymentClaims').findAccountFor(link)));
  const ticket = {
    token: link.token,
    state,
    planId: link.PlanId,
    priceDurationId: link.PriceDurationId,
    months: monthsOf(link.PriceDuration || link.PriceDurations),
    planTitle: link.Plan ? link.Plan.title : null,
    label: null,
    listPrice: link.listPrice,
    paidAmount: link.paidAmount,
    currency,
    expiresAt: link.expiresAt,
    signupWith: signupWith(link),
    known,
    needEmail: !known && !link.email,
  };
  if (ticket.months) ticket.label = ticket.months === 1 ? '1 Month' : `${ticket.months} Months`;
  // Mark opened (first view).
  if (link.status === 'pending' && !link.openedAt) {
    link.openedAt = new Date();
    link.status = 'opened';
    link.save().catch(() => {});
  }
  const store = {
    android: process.env.PLAY_STORE_URL || 'https://play.google.com/store/apps/details?id=com.abtechnologies.fitHer',
    ios: process.env.APP_STORE_URL || 'https://apps.apple.com/app/id6558546529',
  };
  return { offer, ticket, accounts, online: currency === 'PKR' && (await onlineOn()), store };
}

async function changePackage(req, res) {
  const link = await findLink(req.params.token);
  if (!link) return res.status(404).json(ApiResponse('0', 'Link not found', {}));
  if ((await ticketState(link)) !== 'open') return res.json(ApiResponse('0', 'This payment link can no longer be changed.', {}));
  const planId = parseInt((req.body || {}).planId, 10);
  const priceDurationId = parseInt((req.body || {}).priceDurationId, 10);
  if (!planId || !priceDurationId) return res.json(ApiResponse('0', 'Choose a package.', {}));
  const offer = link.offerKey ? await offers.get(link.offerKey) : null;
  const pr = await offers.priceFor({ planId, priceDurationId, offerKey: link.offerKey,
    appUserId: require('../../helper/trialGift').isGiftLink(link) ? link.UserId : null,
    country: (offer && offer.country) || (await require('../../helper/rupees').linkPrice(link)).country });
  if (pr.listPrice == null) return res.json(ApiResponse('0', 'This package is not available right now.', {}));
  const paid = pr.offerPrice != null ? pr.offerPrice : pr.listPrice;
  link.PlanId = planId;
  link.PriceDurationId = priceDurationId;
  link.listPrice = pr.listPrice;
  link.paidAmount = paid;
  link.discountAmount = Math.max(0, pr.listPrice - paid);
  link.discountReason = pr.gift ? pr.gift.reason : pr.offerPrice != null ? `campaign:${link.offerKey}` : null;
  await link.save();
  return res.json(ApiResponse('1', 'Package changed', { planId, priceDurationId, listPrice: pr.listPrice, paidAmount: paid }));
}

async function startOnline(req, res) {
  if (!(await onlineOn())) return res.json(ApiResponse('0', 'Online payment is not available right now. Please use bank transfer.', {}));
  const link = await findLink(req.params.token);
  if (!link) return res.status(404).json(ApiResponse('0', 'Link not found', {}));
  if ((await ticketState(link)) !== 'open') return res.json(ApiResponse('0', 'This payment link can no longer be used.', {}));
  const b = req.body || {};
  let msisdn = String(b.msisdn || '').replace(/\D/g, '');
  if (/^92\d{10}$/.test(msisdn)) msisdn = '0' + msisdn.slice(2);
  const email = String(b.email || '').trim().toLowerCase();
  if (!/^03\d{9}$/.test(msisdn)) return res.json(ApiResponse('0', 'Enter your mobile number like 03XX XXXXXXX.', {}));
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.json(ApiResponse('0', 'Enter a valid email.', {}));
  const { linkCurrency, RUPEES_ONLY } = require('../../helper/rupees');
  if ((await linkCurrency(link)) !== 'PKR') return res.json(ApiResponse('0', RUPEES_ONLY, {}));
  const amount = Number(link.paidAmount);
  if (!(amount >= 10 && amount <= 50000)) return res.json(ApiResponse('0', 'This amount can\'t be paid online. Please use bank transfer.', {}));

  const util = require('../../helper/directPayUtil');
  const txId = `FHL-${link.id}-${Date.now()}`;
  const description = `Fit Her Plan ${link.PlanId}`;
  const paisas = util.toPaisas(amount);
  await M().PaymentAttempt.create({
    userId: link.UserId || null, planId: link.PlanId, durationId: link.PriceDurationId,
    amount, method: 'directpay', status: 'initiated', ref: txId,
  });
  if (!link.email) { link.email = email.slice(0, 160); await link.save().catch(() => {}); }
  const url = util.buildPayinUrl({
    clientTransactionId: txId,
    amountPaisas: paisas,
    description,
    payerName: String(b.name || 'Fit Her client').slice(0, 60) || 'Fit Her client',
    email,
    msisdn,
    checksum: util.generateChecksum(txId, description, paisas),
    // Back to the page's own address: the app opens links to backend.thefither.com itself.
    successRedirectUrl: `${PAGE_BASE || PUBLIC_BASE}/pay/${encodeURIComponent(link.token)}/online-return?ref=${encodeURIComponent(txId)}`,
    failedRedirectUrl: `${PAGE_BASE || PUBLIC_BASE}/pay/${encodeURIComponent(link.token)}?online=failed`,
  });
  return res.json(ApiResponse('1', 'OK', { url }));
}

async function onlineReturn(req, res) {
  const back = `/pay/${encodeURIComponent(req.params.token)}`;
  const link = await findLink(req.params.token);
  if (!link) return res.redirect(302, back);
  const ref = String(req.query.ref || '');
  if (!ref.startsWith(`FHL-${link.id}-`) || link.status === 'redeemed' || link.status === 'cancelled') return res.redirect(302, back);
  const { PaymentAttempt, PlanImage } = M();
  const attempt = await PaymentAttempt.findOne({
    where: { ref, method: 'directpay', status: 'initiated', createdAt: { [Op.gte]: new Date(Date.now() - ONLINE_WINDOW_MS) } },
  });
  if (!attempt) return res.redirect(302, back);
  // Claim it once: a refresh of this URL finds nothing the second time.
  const [n] = await PaymentAttempt.update({ status: 'pending' }, { where: { id: attempt.id, status: 'initiated' } });
  if (!n) return res.redirect(302, back);

  const autoStart = process.env.DIRECTPAY_WEB_AUTOSTART === 'true';
  const ownerId = link.UserId || (await require('../../helper/paymentClaims').findAccountFor(link)) || null;
  const amount = Number(link.paidAmount);
  const img = await PlanImage.create({
    PlanId: link.PlanId,
    UserId: ownerId,
    PriceDurationId: link.PriceDurationId,
    image: null,
    status: true,
    price: String(amount),
    listPrice: link.listPrice,
    paidAmount: amount,
    discountAmount: link.discountAmount,
    discountReason: link.discountReason,
    uploadedByRepId: link.createdByRepId,
    uploadSource: 'magic_link',
    magicPaymentLinkId: link.id,
    ocrAmount: amount,
    ocrBank: 'DirectPay',
    ocrTransactionId: ref,
    ocrData: {
      method: 'directpay',
      refNumber: ref,
      amount,
      autoApproved: autoStart,
      waitingForSignup: autoStart && !ownerId,
      approvalReason: autoStart
        ? 'DirectPay (web) — started at once; confirm in the DirectPay merchant portal'
        : 'DirectPay (web) — confirm it in the DirectPay merchant portal, then approve',
      payerPhone: link.phone || null,
      crmLeadId: link.crmLeadId || null,
    },
  });
  attempt.planImageId = img.id;
  await require('../../helper/trialGift').markUsed(link, img.id);
  await attempt.save().catch(() => {});

  if (autoStart && ownerId) {
    try {
      const r = await require('../../helper/applyPlanApproval').applyPlanApproval(img, { approvalSource: 'auto' });
      if (r.needsAdmin) {
        require('../../helper/paymentVerify').notifySlipForReview(img, r.error).catch(() => {});
      } else if (!r.ok) console.error('[pay] online auto-start failed:', r.error);
    } catch (e) {
      console.error('[pay] online auto-start error:', e.message);
    }
  } else if (!autoStart) {
    require('../../helper/paymentVerify').notifySlipForReview(img, 'Online payment (DirectPay, web) — confirm it in the merchant portal').catch(() => {});
  }
  link.status = 'redeemed';
  link.redeemedAt = new Date();
  link.redeemedPlanImageId = img.id;
  if (ownerId && !link.UserId) link.UserId = ownerId;
  await link.save();
  // Tell the CRM now: she has paid (or it's waiting for her signup / the admin).
  const status = autoStart ? (ownerId ? 'verified' : 'verified_waiting_signup') : 'pending_review';
  require('../../helper/crmHooks').paymentLinkUpdate(link, img, { status, method: 'directpay' }).catch(() => {});
  return res.redirect(302, back);
}

module.exports = { onlineOn, payPage, payData, setEmail, changePackage, startOnline, onlineReturn, ticketState, countryOfPhone };
