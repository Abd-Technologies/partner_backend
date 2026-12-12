'use strict';

// Dec 2026: the campaign offer a payment link was priced under
// (MagicPaymentLinks.offerKey). A link below the app's list price is only
// accepted from the CRM with an active campaign offer (helper/campaignOffers.js).
// Idempotent; run on every start from app.js.
module.exports = {
  async up(queryInterface, Sequelize) {
    const table = 'MagicPaymentLinks';
    let cols;
    try { cols = await queryInterface.describeTable(table); } catch (_) { return; }
    if (!cols.offerKey) {
      await queryInterface.addColumn(table, 'offerKey', { type: Sequelize.STRING(60), allowNull: true });
    }
  },
  async down(queryInterface) {
    try { await queryInterface.removeColumn('MagicPaymentLinks', 'offerKey'); } catch (_) { /* already gone */ }
  },
};
