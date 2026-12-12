// Plan changed (Dec 2026): tell her app to reload home right away.
//
// After a slip is approved (AI or admin), a plan is assigned, renewed or
// switched, the database is right but the app kept showing her old copy
// (user.status / plans) until she pulled to refresh. Call this after every
// successful activation:
//
//   planChanged(userId, { reason })
//     - socket event "planChanged" { userId, reason, at } to room user_<id>
//       (the app joins it with socket "joinUser" { accessToken }, see
//       socket.js). A socket event is not a push, so quiet hours don't
//       hold it.
//     - drops the login cache for her (helper/authToken.js) so the next
//       request reads her fresh account.
//
// Never throws: a failed signal must not undo a purchase. In the worker
// process there is no socket server; the event is skipped there (the app
// still reloads on resume / on the push).

function planChanged(userId, { reason = "plan" } = {}) {
  if (userId == null) return;
  try {
    require("./authToken").invalidate(userId);
  } catch (_) {}
  try {
    const { getIOSafe } = require("../socket");
    const io = getIOSafe();
    if (!io) return;
    io.to(`user_${userId}`).emit("planChanged", {
      userId: Number(userId),
      reason,
      at: new Date().toISOString(),
    });
  } catch (e) {
    console.warn("[planChanged]", e.message);
  }
}

module.exports = { planChanged };
