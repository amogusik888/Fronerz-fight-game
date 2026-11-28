
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
    cors: {
        origin: "*",
        methods: ["GET", "POST"]
    }
});

const PORT = process.env.PORT || 3000;

// Все активные комнаты
const rooms = new Map();

// Создание уникального кода комнаты
function makeRoomCode() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

    let code;

    do {
        code = "";

        for (let i = 0; i < 6; i++) {
            code += chars[
                crypto.randomInt(0, chars.length)
            ];
        }
    } while (rooms.has(code));

    return code;
}

// Получить публичный список игроков
function getPlayers(room) {
    return Array.from(room.players.values()).map(player => ({
        id: player.id,
        x: player.x,
        y: player.y,
        hp: player.hp,
        color: player.color,
        ready: player.ready
    }));
}

// Отправить обновлённый список комнаты
function sendRoomUpdate(code) {
    const room = rooms.get(code);

    if (!room) return;

    io.to(code).emit("roomUpdate", {
        code,
        players: getPlayers(room),
        count: room.players.size
    });
}

// Проверка координат и значений
function safeNumber(value, fallback, min, max) {
    const number = Number(value);

    if (!Number.isFinite(number)) {
        return fallback;
    }

    return Math.max(min, Math.min(max, number));
}

// Главная страница сервера
app.get("/", (req, res) => {
    res.send("ARENA BATTLE SERVER ONLINE");
});

// Проверка состояния сервера
app.get("/status", (req, res) => {
    res.json({
        online: true,
        rooms: rooms.size
    });
});

// Подключение игроков
io.on("connection", (socket) => {
    console.log("Игрок подключился:", socket.id);

    // Создать комнату
    socket.on("createRoom", (callback) => {
        if (typeof callback !== "function") return;

        // Игрок не должен занимать несколько комнат
        leaveCurrentRoom(socket);

        const code = makeRoomCode();

        const room = {
            code,
            players: new Map(),
            started: false
        };

        room.players.set(socket.id, {
            id: socket.id,
            x: 100,
            y: 270,
            hp: 100,
            color: "#38a8ff",
            ready: false
        });

        rooms.set(code, room);

        socket.join(code);
        socket.data.roomCode = code;

        callback({
            success: true,
            code,
            playerId: socket.id
        });

        sendRoomUpdate(code);

        console.log("Создана комната:", code);
    });

    // Присоединиться к комнате
    socket.on("joinRoom", (rawCode, callback) => {
        if (typeof callback !== "function") return;

        const code = String(rawCode || "")
            .trim()
            .toUpperCase();

        const room = rooms.get(code);

        if (!room) {
            callback({
                success: false,
                message: "Комната не найдена"
            });
            return;
        }

        if (room.players.size >= 2) {
            callback({
                success: false,
                message: "Комната уже заполнена"
            });
            return;
        }

        leaveCurrentRoom(socket);

        room.players.set(socket.id, {
            id: socket.id,
            x: 130,
            y: 350,
            hp: 100,
            color: "#ffbd45",
            ready: false
        });

        socket.join(code);
        socket.data.roomCode = code;

        callback({
            success: true,
            code,
            playerId: socket.id
        });

        sendRoomUpdate(code);

        io.to(code).emit("playerJoined", {
            playerId: socket.id
        });

        console.log("Игрок вошёл в комнату:", code);
    });

    // Обновление позиции и состояния игрока
    socket.on("playerUpdate", (data) => {
        const code = socket.data.roomCode;
        if (!code || !data || typeof data !== "object") return;

        const room = rooms.get(code);
        if (!room) return;

        const player = room.players.get(socket.id);
        if (!player) return;

        player.x = safeNumber(data.x, player.x, 0, 2000);
        player.y = safeNumber(data.y, player.y, 0, 2000);
        player.hp = safeNumber(data.hp, player.hp, 0, 100);

        if (typeof data.color === "string" &&
            /^#[0-9a-fA-F]{6}$/.test(data.color)) {
            player.color = data.color;
        }

        // Не отправляем обновление обратно отправителю
        socket.to(code).emit("remotePlayerUpdate", {
            id: socket.id,
            x: player.x,
            y: player.y,
            hp: player.hp,
            color: player.color
        });
    });

    // Игрок готов к матчу
    socket.on("playerReady", (callback) => {
        const code = socket.data.roomCode;
        const room = rooms.get(code);

        if (!room) return;

        const player = room.players.get(socket.id);
        if (!player) return;

        player.ready = true;

        if (typeof callback === "function") {
            callback({ success: true });
        }

        sendRoomUpdate(code);

        if (
            room.players.size === 2 &&
            Array.from(room.players.values()).every(p => p.ready)
        ) {
            room.started = true;

            io.to(code).emit("gameStart");
        }
    });

    // Покинуть комнату
    socket.on("leaveRoom", () => {
        leaveCurrentRoom(socket);
    });

    // Отключение игрока
    socket.on("disconnect", () => {
        console.log("Игрок отключился:", socket.id);
        leaveCurrentRoom(socket);
    });
});

// Удаление игрока из комнаты
function leaveCurrentRoom(socket) {
    const code = socket.data.roomCode;

    if (!code) return;

    const room = rooms.get(code);

    socket.leave(code);
    delete socket.data.roomCode;

    if (!room) return;

    room.players.delete(socket.id);

    io.to(code).emit("playerLeft", {
        playerId: socket.id
    });

    if (room.players.size === 0) {
        rooms.delete(code);
        console.log("Комната удалена:", code);
    } else {
        room.started = false;

        for (const player of room.players.values()) {
            player.ready = false;
        }

        sendRoomUpdate(code);
    }
}

// Запуск сервера
server.listen(PORT, "0.0.0.0", () => {
    console.log("ARENA BATTLE SERVER запущен");
    console.log("Порт:", PORT);
});
