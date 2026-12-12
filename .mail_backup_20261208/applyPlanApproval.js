/**
 * applyPlanApproval.js — apply a payment slip approval and activate the plan.
 *
 * Used by both:
 *   1. Auto-approval flow (magic link redeem with high OCR confidence)
 *   2. Admin manual approval flow (approvedImage endpoint)
 *
 * Mirrors the logic from AdminController.approvedImage so behavior stays
 * consistent — create/extend UserPlan, mark image processed, remove expired
 * and free-trial plans, update user status, notify user.
 *
 * @param {object} planImage  — PlanImage instance (must already exist)
 * @param {object} [opts]
 *   @param {string} [opts.approvalSource] — 'auto' | 'admin' (for audit log)
 *   @param {object} [opts.notify]         — { title, body } override
 * @returns {Promise<{ ok: boolean, userPlanId?: number, extended?: boolean, error?: string }>}
 */

const { Op } = require('sequelize');
const sendNotification = require('./notification');

async function applyPlanApproval(planImage, opts = {}) {
  if (!planImage) return { ok: false, error: 'planImage is required' };

  // Lazy-require to avoid circular dep at module load
  const { UserPlan, User, Plan, PriceDurations } = require('../models');

  try {
    // Load the user + plan + duration if not already attached
    let image = planImage;
    if (!image.User || !image.Plan || !image.PriceDuration) {
      image = await image.constructor.findOne({
        where: { id: planImage.id },
        include: [
          { model: User,           attributes: ['id', 'deviceToken', 'status'] },
          { model: Plan,           attributes: ['id', 'title'] },
          { model: PriceDurations, attributes: ['id', 'duration'] },
        ],
      });
    }

    if (!image) return { ok: false, error: 'PlanImage not found' };
    if (!image.UserId) {
      return { ok: false, error: 'PlanImage has no UserId — cannot activate plan' };
    }
    if (!image.PlanId) {
      return { ok: false, error: 'PlanImage has no PlanId — cannot activate plan' };
    }

    // Parse duration in days
    const durationStr = image.PriceDurations?.duration || image.PriceDuration?.duration || '30 days';
    const dayMatch = durationStr.match(/\d+/);
    const newPlanDays = dayMatch ? parseInt(dayMatch[0], 10) : 30;
    const now = new Date();

    // Dec 2026: every purchase goes through helper/packageChange.js
    // (renewal / upgrade / downgrade / switch / new, grace period, 11:59 pm
    // end, meal plan and bookings carried or cancelled).
    const pkg = require('./packageChange');
    const paidAt = image.createdAt ? new Date(image.createdAt) : now;
    const cls = await pkg.classify({ userId: image.UserId, planId: image.PlanId, paidAt, now });
    // A package CHANGE while a package is live closes that package and can
    // cancel her calls: never on an AI approval. It waits for an admin to
    // confirm the money; until then nothing changes for her.
    if (opts.approvalSource === 'auto' && cls.current && ['upgrade', 'downgrade', 'switch'].includes(cls.kind)) {
      return {
        ok: false,
        needsAdmin: true,
        kind: cls.kind,
        error: `Package ${cls.kind} (${cls.current.Plan ? cls.current.Plan.title : 'current plan'} to ${cls.newPlan.title}): an admin must confirm the payment first`,
      };
    }
    const started = await pkg.startPackage({
      userId:         image.UserId,
      planId:         image.PlanId,
      newPlanDays,
      price:          image.paidAmount || image.price,
      durationIdPlan: image.PriceDurations?.id || image.PriceDurationId || null,
      paidAt,
      now,
    });
    const userPlanId = started.plan.id;
    // Dec 2026: the package has started, so she is active NOW. This used to
    // be set at the very end; if any step in between failed she had a plan
    // but the app still showed the unpaid home (user.status false).
    await User.update({ status: true }, { where: { id: image.UserId } });
    // `extended`: she had days before this slip. If the slip is later put
    // on hold, only the days it added come off (helper/paymentVerify.js).
    const extended = started.kind !== 'new';

    // Mark this slip as processed
    image.status = 0;
    // AI-approved: admin confirms the money arrived (reminders until they do; no auto-pause)
    // (helper/paymentVerify.js), otherwise this plan is paused.
    if (opts.approvalSource === 'auto') {
      image.verifyStatus = 'pending';
      image.verifyUserPlanId = userPlanId;
      image.verifyExtended = extended;
      image.verifyDays = newPlanDays;
      image.verifyStartedAt = now;
    }
    await image.save();
    // Oct 2026: admins hear about an AI approval at once (not after 24 h).
    if (opts.approvalSource === 'auto') {
      require('./paymentVerify').notifyAutoApproved(image).catch(() => {});
    }

    // Dec 2026: the package has started. Everything below is follow-up work;
    // a failure there is logged but no longer turns a started plan into
    // "pending review" (she had a plan but was told it's being checked).
    try {
    // Her ended plans (Oct 2026): switched OFF, no longer deleted. Deleting
    // a plan also deleted (DB cascade) its diet plan, Day 7 review and
    // progress, and an ended trial plan was deleted here before its AI
    // diet plan could be moved to the paid plan. status=false hides it
    // from her plan list; planStatus 'expired' is set by the hourly job.
    await UserPlan.update(
      { status: false },
      {
        where: {
          userId: image.UserId,
          expireDate: { [Op.lt]: now },
          status: true,
          id: { [Op.ne]: userPlanId },
        },
      }
    ).catch((e) => console.warn('[applyPlanApproval] switch off ended plans:', e.message));

    // Remove free trial if user has one
    // Oct 2026: her dietitian comes from the package she bought.
    await require('./planDietitianAssign').assignFromPlan(userPlanId);

    // Oct 2026: keep her trial diet plan / Day 7 review / progress (moved to
    // the paid plan) and mark the trial converted, BEFORE the trial row is
    // deleted below (the DB would cascade-delete them).
    await require('./trialConversion').onPaidPlan(image.UserId, userPlanId);

    const freePlan = await Plan.findOne({ where: { title: 'Free Trial' } });
    if (freePlan) {
      const trialPlan = await UserPlan.findOne({
        where: { userId: image.UserId, PlanId: freePlan.id },
      });
      if (trialPlan) await trialPlan.destroy().catch(() => {});
    }

    } catch (e) {
      console.error('[applyPlanApproval] follow-up after start (plan is active):', e.message);
    }

    // Notify user
    if (image.User?.deviceToken) {
      const changeMsg = require('./packageChange').approvalMessage(started.kind, {
        planTitle: image.Plan ? image.Plan.title : null,
        expireDate: started.plan.expireDate,
        carriedDays: started.carriedDays,
      });
      const notif = changeMsg || opts.notify || {
        title: 'Plan activated!',
        body: opts.approvalSource === 'auto'
              ? 'Payment verified — your FitHer plan is now active. Welcome back!'
              : 'Your payment has been approved. Enjoy the best services.',
      };
      sendNotification([image.User.deviceToken], notif, { type: 'planActivated', refresh: 'plan' }).catch((err) => {
        console.warn('notification send failed:', err.message);
      });
    }

    // Purchase history + server-side Mixpanel "Purchase" (add-on).
    require('./purchaseLedger').purchased({
      planImage: image,
      userPlanId,
      approvedBy: opts.approvalSource === 'auto' ? 'auto' : 'admin',
      approvedById: opts.approvedById || null,
    });

    // Dec 2026: her app reloads home now (socket), no pull-to-refresh.
    require('./planChanged').planChanged(image.UserId, { reason: 'slipApproved' });

    return { ok: true, userPlanId, extended, kind: started.kind };
  } catch (err) {
    console.error('applyPlanApproval error:', err);
    return { ok: false, error: err.message };
  }
}

module.exports = { applyPlanApproval };
