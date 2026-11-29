
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(__dirname));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

const rooms = new Map();

function makeCode() {
  let code;

  do {
    code = crypto.randomBytes(3).toString("hex").toUpperCase();
  } while (rooms.has(code));

  return code;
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
  } else {
    io.to(code).emit("room-update", {
      players: room.players.size,
      message: "Игрок покинул комнату"
    });
  }
}

io.on("connection", (socket) => {
  socket.on("create-room", (callback) => {
    leaveRoom(socket);

    const code = makeCode();

    rooms.set(code, {
      players: new Set([socket.id])
    });

    socket.join(code);
    socket.data.roomCode = code;

    if (typeof callback === "function") {
      callback({ ok: true, code });
    }
  });

  socket.on("join-room", (code, callback) => {
    leaveRoom(socket);

    code = String(code || "").trim().toUpperCase();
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

    room.players.add(socket.id);
    socket.join(code);
    socket.data.roomCode = code;

    io.to(code).emit("room-update", {
      players: room.players.size,
      message: "Игрок подключился"
    });

    if (typeof callback === "function") {
      callback({ ok: true, code });
    }
  });

  socket.on("send-room-state", (state) => {
    const code = socket.data.roomCode;
    if (!code || !rooms.has(code)) return;

    socket.to(code).emit("room-state", state);
  });

  socket.on("leave-room", () => {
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
