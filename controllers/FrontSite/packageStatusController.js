// Customer-side renewal info (Dec 2026), read only.
//
// GET /users/package_preview?planId=&durationId=
//   What buying this package now would do, for the checkout screen:
//   { kind, carriedDays, endDate, currentTitle, cancelsCalls, waitsForAdmin }
//
// GET /users/renewal_status
//   For the home cards:
//   { pending: { planTitle } | null, grace: { planTitle, daysLeft } | null }

const { Op } = require("sequelize");
const ApiResponse = require("../../helper/ApiResponse");
const pkg = require("../../helper/packageChange");

const DAY = 24 * 60 * 60 * 1000;

exports.packagePreview = async (req, res) => {
  try {
    const { PriceDurations, Appointment } = require("../../models");
    const userId = req.user && req.user.id;
    const planId = parseInt(req.query.planId, 10);
    const durationId = parseInt(req.query.durationId, 10);
    if (!userId || !planId) return res.json(ApiResponse("0", "planId is required", {}));

    const now = new Date();
    const cls = await pkg.classify({ userId, planId, paidAt: now, now });
    let days = 30;
    if (durationId) {
      const d = await PriceDurations.findByPk(durationId, { attributes: ["duration"] });
      const m = d && String(d.duration || "").match(/\d+/);
      if (m) days = parseInt(m[0], 10);
    }
    const remainingMs = cls.current ? Math.max(0, new Date(cls.current.expireDate).getTime() - now.getTime()) : 0;
    const endDate = pkg.endOfDayPkt(new Date(now.getTime() + remainingMs + days * DAY));

    let cancelsCalls = false;
    if (cls.source && (cls.kind === "downgrade" || cls.kind === "switch")) {
      const newGroupHasSameDietitian =
        cls.kind === "switch" && cls.newPlan.dietitianId && cls.newPlan.dietitianId === cls.source.get("dietitianId");
      if (!newGroupHasSameDietitian) {
        const n = await Appointment.count({
          where: { planId: cls.source.id, date: { [Op.gte]: now }, status: { [Op.in]: ["pending", "confirmed"] } },
        });
        cancelsCalls = n > 0;
      }
    }

    return res.json(
      ApiResponse("1", "Preview", {
        kind: cls.kind,
        carriedDays: Math.round(remainingMs / DAY),
        endDate,
        currentTitle: cls.source && cls.source.Plan ? cls.source.Plan.title : null,
        cancelsCalls,
        // Package changes on a live plan are confirmed by an admin first.
        waitsForAdmin: !!cls.current && ["upgrade", "downgrade", "switch"].includes(cls.kind),
      })
    );
  } catch (e) {
    console.error("[package_preview]", e.message);
    return res.json(ApiResponse("0", "Could not load the preview", {}));
  }
};

exports.renewalStatus = async (req, res) => {
  try {
    const { PlanImage, Plan, UserPlan } = require("../../models");
    const userId = req.user && req.user.id;
    if (!userId) return res.json(ApiResponse("0", "User not loggedIn!", {}));
    const now = new Date();

    const slip = await PlanImage.findOne({
      where: { UserId: userId, status: true },
      order: [["createdAt", "DESC"]],
      attributes: ["id", "PlanId"],
    });
    let pending = null;
    if (slip) {
      const p = slip.PlanId ? await Plan.findByPk(slip.PlanId, { attributes: ["title"] }) : null;
      pending = { planTitle: p ? p.title : null };
    }

    let grace = null;
    const live = await UserPlan.count({
      where: { userId, status: true, isTrial: { [Op.not]: true }, cancelledAt: null, expireDate: { [Op.gt]: now } },
    });
    if (!live && !pending) {
      const from = new Date(now.getTime() - pkg.GRACE_DAYS * DAY);
      const rows = await UserPlan.findAll({
        where: {
          userId,
          isTrial: { [Op.not]: true },
          [Op.or]: [
            { expireDate: { [Op.gte]: from, [Op.lte]: now } },
            { cancelledAt: { [Op.gte]: from, [Op.lte]: now } },
          ],
        },
        include: [{ model: Plan, attributes: ["title"] }],
      });
      const paid = rows.filter((r) => r.Plan && !/^(free trial|system)|trial/i.test(String(r.Plan.title || "")));
      const endOf = (r) => new Date(r.cancelledAt || r.expireDate);
      paid.sort((a, b) => endOf(b) - endOf(a));
      if (paid[0]) {
        const daysLeft = Math.max(0, pkg.GRACE_DAYS - Math.floor((now - endOf(paid[0])) / DAY));
        if (daysLeft > 0) grace = { planTitle: paid[0].Plan.title, daysLeft };
      }
    }
    return res.json(ApiResponse("1", "Renewal status", { pending, grace }));
  } catch (e) {
    console.error("[renewal_status]", e.message);
    return res.json(ApiResponse("0", "Could not load the status", {}));
  }
};
