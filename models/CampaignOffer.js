// Campaign offers (Dec 2026). Created and changed ONLY by the CRM (signed
// /internal/crm/offers API); the admin portal does not edit them. Replaces
// config/offers.json (that file is copied in once at start, then ignored
// for any key that exists here).
//
//   key          page address: /offer/<key> (letters, digits, - and _)
//   campaignRef  the CRM campaign id it belongs to
//   config       the offer, same shape as an offers.json entry:
//                { title, subtitle, startsAt, endsAt, country, planIds,
//                  discountPct, offers: { "<months>": price | "25%" },
//                  roundTo, scope: "recipients" | "everyone", highlight, ... }
//   active       false = switched off (page shows "not found", no offer price)
module.exports = (sequelize, DataTypes) => {
  const CampaignOffer = sequelize.define(
    "CampaignOffer",
    {
      key: { type: DataTypes.STRING(60), allowNull: false, unique: true },
      campaignRef: { type: DataTypes.STRING(64), allowNull: true },
      config: { type: DataTypes.JSON, allowNull: false },
      active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      source: { type: DataTypes.STRING(20), allowNull: false, defaultValue: "crm" },
    },
    { tableName: "CampaignOffers" }
  );
  return CampaignOffer;
};
