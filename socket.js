// socket.js

const { sendUpcomingSlotNotificationToUser } = require('./helper/crownjobfunction');


let io;

module.exports = {
  init: (server) => {
    const { Server } = require("socket.io");
    io = new Server(server, {
      cors: {
        origin: "*",
        methods: ["GET", "POST"],
      },
      transports: ['websocket'],
      pingTimeout: 30000,
      pingInterval: 10000,
    });

io.on("connection", (socket) => {
  console.log("🔌 User connected: " + socket.id);

  // Community feed room — clients call joinCommunity once they open the feed
  // so newPost / postApproved / postDeleted reach only interested clients.
  socket.on("joinCommunity", () => {
    socket.join("community");
    console.log(`📡 ${socket.id} joined room community`);
  });
  socket.on("leaveCommunity", () => {
    socket.leave("community");
    console.log(`📡 ${socket.id} left room community`);
  });

  // Per-post room — used while a client has a single post / its replies open.
  // Scopes replyWithUser and toggleLike events to viewers of that post.
  socket.on("joinPost", (postId) => {
    if (postId !== undefined && postId !== null) {
      const room = `post_${postId}`;
      socket.join(room);
      console.log(`📡 ${socket.id} joined room ${room}`);
    }
  });
  socket.on("leavePost", (postId) => {
    if (postId !== undefined && postId !== null) {
      const room = `post_${postId}`;
      socket.leave(room);
      console.log(`📡 ${socket.id} left room ${room}`);
    }
  });

  // Her own room (Dec 2026): the app sends joinUser { accessToken } after
  // login / reconnect, and gets "planChanged" when a slip is approved or a
  // plan is assigned (helper/planChanged.js). The token is checked, so
  // nobody can listen to another woman's room.
  socket.on("joinUser", async (data) => {
    try {
      const token = (data && (data.accessToken || data.token)) ||
        (socket.handshake && socket.handshake.auth && socket.handshake.auth.accessToken);
      const { verifyAccess } = require("./helper/authToken");
      const { payload } = await verifyAccess(token);
      for (const room of socket.rooms) {
        if (room.startsWith("user_") && room !== `user_${payload.id}`) socket.leave(room);
      }
      socket.join(`user_${payload.id}`);
      socket.emit("joinedUser", { ok: true });
    } catch (e) {
      socket.emit("joinedUser", { ok: false });
    }
  });

  socket.on("getSlot", async (data) => {
    console.log(`📥 Received 'getSlot' request from ${socket.id} with data:`, data);

    try {
      const slot = await sendUpcomingSlotNotificationToUser(data.id);
      console.log(`🔎 Slot data fetched for user ${data.id}:`, slot);

      if (slot !== null) {
        console.log(`📤 Sending slot data back to client ${socket.id}`);
        socket.emit("slotUpdate", slot);
      } else {
        console.log(`⚠️ No upcoming slot found for user ${data.id}`);
        socket.emit("slotUpdate", null);
      }
    } catch (error) {
      console.error("❌ Error fetching slot:", error);
      socket.emit("slotError", { message: "Failed to fetch slot." });
    }
  });

  socket.on("disconnect", (reason) => {
    console.log(`🔌 User disconnected: ${socket.id} (${reason})`);
  });
});



    return io;
  },
// Like getIO, but returns null instead of throwing (worker process).
getIOSafe: () => io || null,
getIO: () => {
  if (!io) {
    console.error("❌ Socket.io not initialized!");
    throw new Error("Socket.io not initialized!");
  }
  console.log("✅ Socket.io instance retrieved");
  return io;
},
};
