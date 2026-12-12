'use strict';
// "Show in app" per package (Dec 2026). ON for every package, so the app
// shows exactly what it showed before; an admin switches one off in the
// portal to stop new sales. Customers already on a package are not
// affected. Idempotent: safe on every start (app.js runs it after sync()).
module.exports = {
  async up(queryInterface, Sequelize) {
    const desc = await queryInterface.describeTable('Plans');
    const has = Object.keys(desc).some((k) => k.toLowerCase() === 'showinapp');
    if (!has) {
      await queryInterface.addColumn('Plans', 'showInApp', {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: true,
      });
    }
  },
  async down(queryInterface) {
    const desc = await queryInterface.describeTable('Plans');
    if (Object.keys(desc).some((k) => k.toLowerCase() === 'showinapp')) {
      await queryInterface.removeColumn('Plans', 'showInApp');
    }
  },
};
