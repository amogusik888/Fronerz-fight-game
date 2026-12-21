const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const app = express();
const server = http.createServer(app);
app.use(express.static(__dirname));

const io = new Server(server, {
  cors: { origin: "*", methods: ["GET", "POST"] },
  transports: ["polling", "websocket"],
  pingInterval: 25000,
  pingTimeout: 20000
});

app.get("/health", (_req, res) => {
  res.status(200).json({ ok: true, service: "FRONERZ FIGHT GAME" });
});

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

const rooms = new Map();
const RESPAWN_MS = 10000;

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

function cleanMessage(value) {
  return String(value || "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, 180);
}

function roomPlayers(room) {
  return Array.from(room.players.values()).map(p => ({
    id: p.id,
    name: p.name
  }));
}

function combatPlayers(room) {
  return Array.from(room.players.values()).map(p => ({
    id: p.id,
    name: p.name,
    x: p.x,
    y: p.y,
    hp: p.hp,
    down: p.down,
    color: p.color,
    respawnAt: p.respawnAt || 0
  }));
}

function emitCombatState(code) {
  const room = rooms.get(code);
  if (!room) return;

  io.to(code).emit("teamCombatState", {
    players: combatPlayers(room)
  });

  for (const p of room.players.values()) {
    io.to(code).except(p.id).emit("remotePlayerState", {
      id: p.id,
      x: p.x,
      y: p.y,
      hp: p.hp,
      down: p.down,
      color: p.color
    });
  }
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

  io.to(code).emit(
    room.mode === "christmas" ? "christmasRoomUpdate" : "roomUpdate",
    payload
  );
}

function checkTeamDefeated(code) {
  const room = rooms.get(code);

  if (!room || !room.started || room.defeated || room.players.size === 0) {
    return;
  }

  const everyoneDown = Array.from(room.players.values())
    .every(p => p.down);

  if (everyoneDown) {
    room.defeated = true;
    io.to(code).emit("teamDefeated");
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

  if (room.started) {
    emitCombatState(code);
    checkTeamDefeated(code);
  }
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
    defeated: false,
    bossHp: isChristmas ? 500 : 150,
    bossMaxHp: isChristmas ? 500 : 150
  };

  room.players.set(socket.id, {
    id: socket.id,
    name: cleanName(data && data.name),
    x: 150,
    y: 270,
    hp: 100,
    down: false,
    color: "#00eaff",
    respawnAt: 0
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
      callback({ ok: false, error: "Комната не найдена" });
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
    name: cleanName(data && data.name),
    x: 150,
    y: 270,
    hp: 100,
    down: false,
    color: "#ffb52e",
    respawnAt: 0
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
  if (room.mode === "normal" && room.players.size === 2 && !room.started) {
    room.started = true;

    io.to(code).emit("onlineGameStarted", {
      bossHp: room.bossHp,
      maxHp: room.bossMaxHp
    });

    emitCombatState(code);
  }
}

io.on("connection", socket => {
  socket.data.roomCode = null;

  socket.on("createRoom", (data, callback) => {
    createRoomForSocket(socket, data, "normal", callback);
  });

  socket.on("joinRoom", (data, callback) => {
    joinRoomForSocket(socket, data, "normal", callback);
  });

  socket.on("createChristmasRoom", (data, callback) => {
    createRoomForSocket(socket, data, "christmas", callback);
  });

  socket.on("joinChristmasRoom", (data, callback) => {
    joinRoomForSocket(socket, data, "christmas", callback);
  });

  socket.on("startChristmasBoss", callback => {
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

    room.started = true;
    room.defeated = false;

    io.to(code).emit("christmasBossStarted", {
      bossHp: room.bossHp,
      maxHp: room.bossMaxHp,
      players: roomPlayers(room)
    });

    emitRoomUpdate(code);
    emitCombatState(code);

    if (typeof callback === "function") {
      callback({ ok: true });
    }
  });

  // Чат доступен только участникам комнаты до начала боя.
  socket.on("lobbyChat", data => {
    const code = socket.data.roomCode;
    const room = code && rooms.get(code);

    if (!room || room.started || !room.players.has(socket.id)) {
      return;
    }

    const message = cleanMessage(data && data.message);
    if (!message) return;

    const player = room.players.get(socket.id);

    io.to(code).emit("lobbyChatMessage", {
      name: player.name,
      message
    });
  });

  socket.on("playerState", state => {
    const code = socket.data.roomCode;
    const room = code && rooms.get(code);

    if (!room || !room.started || room.defeated || !state) {
      return;
    }

    const player = room.players.get(socket.id);
    if (!player) return;

    player.x = Number.isFinite(Number(state.x))
      ? Math.max(0, Math.min(900, Number(state.x)))
      : player.x;

    player.y = Number.isFinite(Number(state.y))
      ? Math.max(0, Math.min(550, Number(state.y)))
      : player.y;

    player.hp = player.down
      ? 0
      : Math.max(0, Math.min(100, Number(state.hp) || 0));

    player.color = typeof state.color === "string"
      ? state.color.slice(0, 32)
      : player.color;

    socket.to(code).emit("remotePlayerState", {
      id: socket.id,
      x: player.x,
      y: player.y,
      hp: player.hp,
      down: player.down,
      color: player.color
    });
  });

  // Серверный таймер возрождения: 10 секунд.
  socket.on("playerDown", () => {
    const code = socket.data.roomCode;
    const room = code && rooms.get(code);

    if (!room || !room.started || room.defeated) return;

    const player = room.players.get(socket.id);
    if (!player || player.down) return;

    player.down = true;
    player.hp = 0;
    player.respawnAt = Date.now() + RESPAWN_MS;

    emitCombatState(code);
    checkTeamDefeated(code);

    if (room.defeated) return;

    setTimeout(() => {
      const currentRoom = rooms.get(code);

      if (!currentRoom || !currentRoom.started || currentRoom.defeated) {
        return;
      }

      const currentPlayer = currentRoom.players.get(socket.id);

      if (!currentPlayer || !currentPlayer.down) return;

      currentPlayer.down = false;
      currentPlayer.hp = 100;
      currentPlayer.respawnAt = 0;
      currentPlayer.x = 100;
      currentPlayer.y = 270;

      io.to(socket.id).emit("playerRespawn", {
        hp: 100,
        x: 100,
        y: 270
      });

      emitCombatState(code);
    }, RESPAWN_MS);
  });

  socket.on("bossState", state => {
    const code = socket.data.roomCode;
    const room = code && rooms.get(code);

    if (!room || !room.started || room.defeated || !state) {
      return;
    }

    socket.to(code).emit("bossState", {
      x: Number(state.x) || 0,
      y: Number(state.y) || 0
    });
  });

  socket.on("bossDamage", data => {
    const code = socket.data.roomCode;
    const room = code && rooms.get(code);

    if (!room || !room.started || room.defeated) return;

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

    io.to(code).emit(
      room.mode === "christmas" ? "christmasBossHp" : "bossHp",
      payload
    );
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
