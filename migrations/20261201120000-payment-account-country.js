'use strict';

// Dec 2026: a country on each payment account (PaymentAccounts.countryCode,
// .currency). The CRM, Fiza and the offer page show a woman the accounts for
// her country (from her phone number), falling back to Pakistan.
// Existing accounts become PK / PKR. Idempotent; run on every start from app.js.
module.exports = {
  async up(queryInterface, Sequelize) {
    const table = 'PaymentAccounts';
    let cols;
    try { cols = await queryInterface.describeTable(table); } catch (_) { return; }
    if (!cols.countryCode) {
      await queryInterface.addColumn(table, 'countryCode', { type: Sequelize.STRING(2), allowNull: false, defaultValue: 'PK' });
    }
    if (!cols.currency) {
      await queryInterface.addColumn(table, 'currency', { type: Sequelize.STRING(3), allowNull: false, defaultValue: 'PKR' });
    }
  },
  async down(queryInterface) {
    for (const c of ['countryCode', 'currency']) {
      try { await queryInterface.removeColumn('PaymentAccounts', c); } catch (_) { /* already gone */ }
    }
  },
};
