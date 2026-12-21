
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const app = express();
const server = http.createServer(app);

app.use(express.static(__dirname));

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
  res.status(200).json({
    ok: true,
    service: "FRONERZ FIGHT GAME"
  });
});

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

const rooms = new Map();

function makeCode() {
  let code;
  do {
    code = Math.random().toString(36).slice(2, 8).toUpperCase();
  } while (rooms.has(code));
  return code;
}

function cleanName(value) {
  const name = String(value || "Игрок").trim().slice(0, 20);
  return name || "Игрок";
}

function roomPlayers(room) {
  return Array.from(room.players.values()).map(player => ({
    id: player.id,
    name: player.name
  }));
}

function emitRoomUpdate(code) {
  const room = rooms.get(code);
  if (!room) return;

  const payload = {
    players: roomPlayers(room),
    hostId: room.hostId,
    mode: room.mode,
    maxPlayers: room.maxPlayers,
    started: room.started
  };

  if (room.mode === "christmas") {
    io.to(code).emit("christmasRoomUpdate", payload);
  } else {
    io.to(code).emit("roomUpdate", payload);
  }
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

  if (room.hostId === socket.id) {
    room.hostId = room.players.keys().next().value;
  }

  emitRoomUpdate(code);
}

function createRoomForSocket(socket, data, mode, callback) {
  leaveRoom(socket);

  const isChristmas = mode === "christmas";
  const code = makeCode();

  const room = {
    mode,
    players: new Map(),
    hostId: socket.id,
    maxPlayers: isChristmas ? 5 : 2,
    started: false,
    bossHp: isChristmas ? 500 : 150,
    bossMaxHp: isChristmas ? 500 : 150
  };

  room.players.set(socket.id, {
    id: socket.id,
    name: cleanName(data && data.name)
  });

  rooms.set(code, room);

  socket.join(code);
  socket.data.roomCode = code;

  if (typeof callback === "function") {
    callback({
      ok: true,
      code,
      maxPlayers: room.maxPlayers
    });
  }

  emitRoomUpdate(code);
}

function joinRoomForSocket(socket, data, mode, callback) {
  leaveRoom(socket);

  const code = String(data && data.code ? data.code : "")
    .trim()
    .toUpperCase();

  const room = rooms.get(code);

  if (!room || room.mode !== mode) {
    if (typeof callback === "function") {
      callback({
        ok: false,
        error: "Комната не найдена"
      });
    }
    return;
  }

  if (room.started) {
    if (typeof callback === "function") {
      callback({
        ok: false,
        error: "Бой в этой комнате уже начался"
      });
    }
    return;
  }

  if (room.players.size >= room.maxPlayers) {
    if (typeof callback === "function") {
      callback({
        ok: false,
        error: "Комната уже заполнена"
      });
    }
    return;
  }

  room.players.set(socket.id, {
    id: socket.id,
    name: cleanName(data && data.name)
  });

  socket.join(code);
  socket.data.roomCode = code;

  if (typeof callback === "function") {
    callback({
      ok: true,
      code,
      maxPlayers: room.maxPlayers
    });
  }

  emitRoomUpdate(code);

  // Обычный онлайн-режим автоматически стартует на двух игроках.
  if (
    room.mode === "normal" &&
    room.players.size === 2 &&
    !room.started
  ) {
    room.started = true;

    io.to(code).emit("onlineGameStarted", {
      bossHp: room.bossHp,
      maxHp: room.bossMaxHp
    });
  }
}

io.on("connection", (socket) => {
  socket.data.roomCode = null;

  // Обычное онлайн-лобби на двух игроков.
  socket.on("createRoom", (data, callback) => {
    createRoomForSocket(socket, data, "normal", callback);
  });

  socket.on("joinRoom", (data, callback) => {
    joinRoomForSocket(socket, data, "normal", callback);
  });

  // Отдельное новогоднее лобби на пять игроков.
  socket.on("createChristmasRoom", (data, callback) => {
    createRoomForSocket(socket, data, "christmas", callback);
  });

  socket.on("joinChristmasRoom", (data, callback) => {
    joinRoomForSocket(socket, data, "christmas", callback);
  });

  // Начать новогодний бой может только создатель комнаты.
  socket.on("startChristmasBoss", (callback) => {
    const code = socket.data.roomCode;
    const room = code && rooms.get(code);

    if (!room || room.mode !== "christmas") {
      if (typeof callback === "function") {
        callback({
          ok: false,
          error: "Вы не находитесь в новогоднем лобби"
        });
      }
      return;
    }

    if (room.hostId !== socket.id) {
      if (typeof callback === "function") {
        callback({
          ok: false,
          error: "Начать бой может только создатель комнаты"
        });
      }
      return;
    }

    if (room.started) {
      if (typeof callback === "function") {
        callback({
          ok: false,
          error: "Бой уже начался"
        });
      }
      return;
    }

    if (room.players.size < 1) {
      if (typeof callback === "function") {
        callback({
          ok: false,
          error: "В комнате нет игроков"
        });
      }
      return;
    }

    room.started = true;

    io.to(code).emit("christmasBossStarted", {
      bossHp: room.bossHp,
      maxHp: room.bossMaxHp,
      players: roomPlayers(room)
    });

    emitRoomUpdate(code);

    if (typeof callback === "function") {
      callback({ ok: true });
    }
  });

  socket.on("playerState", (state) => {
    const code = socket.data.roomCode;
    const room = code && rooms.get(code);

    if (!room || !room.started || !state) return;

    socket.to(code).emit("remotePlayerState", {
      id: socket.id,
      x: Number(state.x) || 0,
      y: Number(state.y) || 0,
      hp: Number(state.hp) || 0,
      down: Boolean(state.down),
      color: typeof state.color === "string"
        ? state.color
        : "#ffb52e"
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

    room.bossHp = Math.max(
      0,
      room.bossHp - Math.min(damage, 200)
    );

    const payload = {
      hp: room.bossHp,
      maxHp: room.bossMaxHp
    };

    if (room.mode === "christmas") {
      io.to(code).emit("christmasBossHp", payload);
    } else {
      io.to(code).emit("bossHp", payload);
    }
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
