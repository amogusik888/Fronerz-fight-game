const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  },
  transports: ["polling", "websocket"],
  pingInterval: 25000,
  pingTimeout: 20000
});

app.get("/health", (_req, res) => {
  res.status(200).json({ ok: true, service: "FRONERZ FIGHT GAME" });
});

app.get("/", (_req, res) => {
  res.status(200).send("FRONERZ FIGHT GAME server is running.");
});

const rooms = new Map();

function makeCode() {
  let code;
  do {
    code = Math.random().toString(36).slice(2, 8).toUpperCase();
  } while (rooms.has(code));
  return code;
}

function roomPlayers(room) {
  return Array.from(room.players.values()).map((player) => ({
    id: player.id,
    name: player.name
  }));
}

function emitRoomUpdate(code) {
  const room = rooms.get(code);
  if (!room) return;
  io.to(code).emit("roomUpdate", {
    players: roomPlayers(room)
  });
}

function leaveRoom(socket) {
  const code = socket.data.roomCode;
  if (!code) return;

  const room = rooms.get(code);
  socket.leave(code);
  socket.data.roomCode = null;

  if (!room) return;

  room.players.delete(socket.id);

  if (room.players.size === 0) {
    rooms.delete(code);
    return;
  }

  emitRoomUpdate(code);
}

io.on("connection", (socket) => {
  socket.data.roomCode = null;

  socket.on("createRoom", (data, callback) => {
    leaveRoom(socket);

    const code = makeCode();
    const room = {
      players: new Map(),
      started: false,
      bossHp: 150,
      bossMaxHp: 150
    };

    room.players.set(socket.id, {
      id: socket.id,
      name: String(data && data.name ? data.name : "Игрок")
    });

    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;

    if (typeof callback === "function") {
      callback({ ok: true, code });
    }

    emitRoomUpdate(code);
  });

  socket.on("joinRoom", (data, callback) => {
    leaveRoom(socket);

    const code = String(data && data.code ? data.code : "")
      .trim()
      .toUpperCase();

    const room = rooms.get(code);

    if (!room) {
      if (typeof callback === "function") {
        callback({ ok: false, error: "Комната не найдена" });
      }
      return;
    }

    if (room.players.size >= 2) {
      if (typeof callback === "function") {
        callback({ ok: false, error: "Комната уже заполнена" });
      }
      return;
    }

    if (room.started) {
      if (typeof callback === "function") {
        callback({ ok: false, error: "Бой в этой комнате уже начался" });
      }
      return;
    }

    room.players.set(socket.id, {
      id: socket.id,
      name: String(data && data.name ? data.name : "Игрок")
    });

    socket.join(code);
    socket.data.roomCode = code;

    if (typeof callback === "function") {
      callback({ ok: true, code });
    }

    emitRoomUpdate(code);
  });

  socket.on("startOnlineGame", (data) => {
    const code = socket.data.roomCode;
    const room = code && rooms.get(code);
    if (!room || room.players.size !== 2 || room.started) return;

    room.started = true;
    const requestedHp = Number(data && data.bossHp);
    room.bossHp = Number.isFinite(requestedHp) && requestedHp > 0
      ? requestedHp
      : 150;
    room.bossMaxHp = room.bossHp;

    io.to(code).emit("onlineGameStarted", {
      bossHp: room.bossHp
    });
  });

  socket.on("playerState", (state) => {
    const code = socket.data.roomCode;
    const room = code && rooms.get(code);
    if (!room || !room.started || !state) return;

    socket.to(code).emit("remotePlayerState", {
      x: Number(state.x) || 0,
      y: Number(state.y) || 0,
      hp: Number(state.hp) || 0,
      down: Boolean(state.down),
      color: typeof state.color === "string" ? state.color : "#ffb52e"
    });
  });

  socket.on("bossState", (state) => {
    const code = socket.data.roomCode;
    const room = code && rooms.get(code);
    if (!room || !room.started || !state) return;

    socket.to(code).emit("bossState", {
      x: Number(state.x) || 0,
      y: Number(state.y) || 0
    });
  });

  socket.on("bossDamage", (data) => {
    const code = socket.data.roomCode;
    const room = code && rooms.get(code);
    if (!room || !room.started) return;

    const damage = Number(data && data.damage);
    if (!Number.isFinite(damage) || damage <= 0) return;

    room.bossHp = Math.max(0, room.bossHp - Math.min(damage, 200));
    io.to(code).emit("bossHp", {
      hp: room.bossHp,
      maxHp: room.bossMaxHp
    });
  });

  socket.on("leaveRoom", () => {
    leaveRoom(socket);
  });

  socket.on("disconnect", () => {
    leaveRoom(socket);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, "0.0.0.0", () => {
  console.log(`FRONERZ FIGHT GAME server running on port ${PORT}`);
});
