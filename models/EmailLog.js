// Every email we tried to send (helper/mailer.js), for the portal's
// "Email & notifications" screen. No message text is kept. Dec 2026.
module.exports = (sequelize, DataTypes) =>
  sequelize.define("EmailLog", {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    toEmail: { type: DataTypes.STRING(160), allowNull: false },
    kind: { type: DataTypes.STRING(40), allowNull: false },
    ok: { type: DataTypes.BOOLEAN, allowNull: false },
    error: { type: DataTypes.STRING(255), allowNull: true },
  }, { updatedAt: false, indexes: [{ name: "email_logs_created", fields: ["createdAt"] }] });
