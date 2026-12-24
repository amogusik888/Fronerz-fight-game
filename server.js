
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY;
const SUPABASE_PUBLIC_KEY =
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  process.env.SUPABASE_ANON_KEY;

if (!SUPABASE_URL || !SUPABASE_SECRET_KEY || !SUPABASE_PUBLIC_KEY) {
  throw new Error(
    'Missing Supabase environment variables: SUPABASE_URL, SUPABASE_SECRET_KEY and SUPABASE_PUBLISHABLE_KEY (or SUPABASE_ANON_KEY) are required.'
  );
}

const supabase = createClient(
  SUPABASE_URL,
  SUPABASE_SECRET_KEY
);

const authClient = createClient(
  SUPABASE_URL,
  SUPABASE_PUBLIC_KEY
);

const app = express();

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }

  next();
});

app.use(express.json({ limit: '20kb' }));

const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  },
  pingInterval: 25000,
  pingTimeout: 60000
});

const PORT = process.env.PORT || 3000;
const RESPAWN_MS = 10000;
const EVENT_DURATION_MS = 50000;

const rooms = new Map();

let globalEvent = null;
let globalEventTimer = null;

app.use(express.static(__dirname));

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    rooms: rooms.size,
    globalEvent: globalEvent?.type || null
  });
});

app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// =====================================
// FRONERZ FRIENDS — CLOUD AUTH
// =====================================

function normalizeUsername(value) {
  return String(value || '').trim().toLowerCase();
}

function validUsername(value) {
  return /^[a-zA-Z0-9_]{3,20}$/.test(value);
}

function accountEmail(username) {
  return username + '@accounts.fronerz.invalid';
}

// =====================================
// REGISTER
// =====================================

app.post('/api/register', async (req, res) => {
  try {
    const username = normalizeUsername(req.body.username);
    const password = String(req.body.password || '');

    if (!validUsername(username)) {
      return res.status(400).json({
        ok: false,
        error: 'Ник: 3–20 символов, только буквы, цифры и _.'
      });
    }

    if (password.length < 8 || password.length > 72) {
      return res.status(400).json({
        ok: false,
        error: 'Пароль должен содержать от 8 до 72 символов.'
      });
    }

    const { data: existing, error: existingError } = await supabase
      .from('profiles')
      .select('user_id')
      .eq('username', username)
      .maybeSingle();

    if (existingError) throw existingError;

    if (existing) {
      return res.status(409).json({
        ok: false,
        error: 'Этот ник уже занят.'
      });
    }

    const { data, error } = await supabase.auth.admin.createUser({
      email: accountEmail(username),
      password,
      email_confirm: true,
      user_metadata: { username }
    });

    if (error) throw error;

    const { error: profileError } = await supabase
      .from('profiles')
      .insert({
        user_id: data.user.id,
        username,
        display_name: username
      });

    if (profileError) {
      await supabase.auth.admin.deleteUser(data.user.id);
      throw profileError;
    }

    return res.json({
      ok: true,
      message: 'Аккаунт создан!'
    });

  } catch (error) {
    console.error('FRONERZ register:', error.message);

    return res.status(500).json({
      ok: false,
      error: 'Не удалось создать аккаунт.'
    });
  }
});

// =====================================
// LOGIN
// =====================================

app.post('/api/login', async (req, res) => {
  console.log('FRONERZ LOGIN REQUEST RECEIVED');
  try {
    const username = normalizeUsername(req.body.username);
    const password = String(req.body.password || '');

    if (!validUsername(username) || !password) {
      return res.status(400).json({
        ok: false,
        error: 'Проверь ник и пароль.'
      });
    }

    console.log('LOGIN — SUPABASE REQUEST START');

const { data, error } = await authClient.auth.signInWithPassword({
  email: accountEmail(username),
  password
});

console.log('LOGIN — SUPABASE RESPONSE RECEIVED', {
  hasData: Boolean(data),
  hasError: Boolean(error),
  errorMessage: error?.message || null
});

    if (error) {
      return res.status(401).json({
        ok: false,
        error: 'Неверный ник или пароль.'
      });
    }

    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('*')
      .eq('user_id', data.user.id)
      .single();

    if (profileError) throw profileError;

    return res.json({
      ok: true,
      token: data.session.access_token,
      profile
    });

  } catch (error) {
    console.error('FRONERZ login:', error.message);

    return res.status(500).json({
      ok: false,
      error: 'Ошибка входа.'
    });
  }
});

// =====================================
// AUTH MIDDLEWARE
// =====================================

async function requireAuth(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ')
      ? header.slice(7)
      : '';

    console.log('DM AUTH:', {
      hasToken: Boolean(token),
      tokenLength: token.length
    });

    if (!token) {
      return res.status(401).json({
        ok: false,
        error: 'Токен не получен.'
      });
    }

    const { data, error } = await authClient.auth.getUser(token);

    if (error || !data.user) {
      console.log('DM AUTH ERROR:', error?.message);
      return res.status(401).json({
        ok: false,
        error: 'Недействительный токен.'
      });
    }

    req.user = data.user;
    next();
  } catch (error) {
    console.error('DM AUTH SERVER ERROR:', error.message);
    return res.status(500).json({
      ok: false,
      error: 'Ошибка авторизации.'
    });
  }
}

// =====================================
// PRIVATE MESSAGES
// =====================================

// Загрузка переписки с любым игроком.
// Дружба для этого не требуется.

app.get('/api/messages/:friendId', requireAuth, async (req, res) => {
  try {
    const me = req.user.id;
    const friend = req.params.friendId;

    if (!/^[0-9a-f-]{36}$/i.test(friend) || friend === me) {
      return res.status(400).json({
        ok: false,
        error: 'Неверный ID игрока.'
      });
    }

    const { data, error } = await supabase
      .from('messages')
      .select('*')
      .or(
        `and(sender_id.eq.${me},receiver_id.eq.${friend}),and(sender_id.eq.${friend},receiver_id.eq.${me})`
      )
      .order('created_at', { ascending: true })
      .limit(200);

    if (error) throw error;

    // Отмечаем входящие сообщения как прочитанные.
    const { error: updateError } = await supabase
      .from('messages')
      .update({
        read_at: new Date().toISOString()
      })
      .eq('sender_id', friend)
      .eq('receiver_id', me)
      .is('read_at', null);

    if (updateError) {
      console.error('FRONERZ read messages:', updateError.message);
    }

    return res.json({
      ok: true,
      messages: data
    });

  } catch (error) {
    console.error('FRONERZ messages:', error.message);

    return res.status(500).json({
      ok: false,
      error: 'Не удалось загрузить сообщения.'
    });
  }
});

// Отправка сообщения любому игроку.

app.post('/api/messages', requireAuth, async (req, res) => {
  try {
    const sender = req.user.id;
    const receiver = String(req.body.receiverId || '');
    const message = String(req.body.message || '').trim();

    if (!/^[0-9a-f-]{36}$/i.test(receiver) || receiver === sender) {
      return res.status(400).json({
        ok: false,
        error: 'Неверный получатель.'
      });
    }

    if (!message || message.length > 1000) {
      return res.status(400).json({
        ok: false,
        error: 'Сообщение должно содержать от 1 до 1000 символов.'
      });
    }

    const { data, error } = await supabase
      .from('messages')
      .insert({
        sender_id: sender,
        receiver_id: receiver,
        message
      })
      .select()
      .single();

    if (error) throw error;

    return res.json({
      ok: true,
      message: data
    });

  } catch (error) {
    console.error('FRONERZ send message:', error.message);

    return res.status(500).json({
      ok: false,
      error: 'Не удалось отправить сообщение.'
    });
  }
});

// =====================================
// PLAYER SEARCH
// =====================================

// Поиск игрока по игровому ID или резервному ID.

app.get('/api/player/:playerId', requireAuth, async (req, res) => {
  try {
    const playerId = String(req.params.playerId || '')
      .trim()
      .toUpperCase();

    if (!playerId || playerId.length > 40) {
      return res.status(400).json({
        ok: false,
        error: 'Неверный ID.'
      });
    }

    const { data, error } = await supabase
      .from('profiles')
      .select('user_id, player_id, username, display_name, skin_color, level')
      .limit(1000);

    if (error) throw error;

    const player = (data || []).find(profile => {
      const savedId = String(profile.player_id || '').toUpperCase();

      const fallbackId = profile.user_id
        ? 'FR' + String(profile.user_id).slice(0, 8).toUpperCase()
        : '';

      return savedId === playerId || fallbackId === playerId;
    });

    if (!player) {
      return res.status(404).json({
        ok: false,
        error: 'Игрок не найден.'
      });
    }

    if (player.user_id === req.user.id) {
      return res.status(400).json({
        ok: false,
        error: 'Это твой ID.'
      });
    }

    return res.json({
      ok: true,
      player
    });

  } catch (error) {
    console.error('FRONERZ player search:', error.message);

    return res.status(500).json({
      ok: false,
      error: 'Ошибка поиска игрока.'
    });
  }
});

// =====================================
// SAVE PROGRESS
// =====================================

app.post('/api/progress', requireAuth, async (req, res) => {
  try {
    const {
      coins,
      relics,
      inventory,
      skin,
      unlockedSkins,
      selectedWeapon,
      level
    } = req.body;

    const { data, error } = await supabase
      .from('profiles')
      .update({
        coins: Math.max(0, Number(coins) || 0),
        relics: Math.max(0, Number(relics) || 0),
        inventory: Array.isArray(inventory) ? inventory : ['pistol'],
        skin_color: typeof skin === 'string' ? skin : '#00eaff',
        unlocked_skins: Array.isArray(unlockedSkins)
          ? unlockedSkins
          : ['#00eaff'],
        selected_weapon: typeof selectedWeapon === 'string'
          ? selectedWeapon
          : 'pistol',
        level: Math.max(1, Number(level) || 1)
      })
      .eq('user_id', req.user.id)
      .select()
      .single();

    if (error) throw error;

    return res.json({
      ok: true,
      profile: data
    });

  } catch (error) {
    console.error('FRONERZ progress:', error.message);

    return res.status(500).json({
      ok: false,
      error: 'Не удалось сохранить прогресс.'
    });
  }
});

// =====================================
// GAME HELPERS
// =====================================

function makeCode() {
  return Math.random()
    .toString(36)
    .slice(2, 8)
    .toUpperCase()
    .padEnd(6, '0');
}

function cleanName(value) {
  return String(value || 'Игрок')
    .replace(/[<>"'&]/g, '')
    .trim()
    .slice(0, 20) || 'Игрок';
}

function cleanMessage(value) {
  return String(value || '')
    .replace(/[\u0000-\u001f<>]/g, '')
    .trim()
    .slice(0, 180);
}

function roomPlayers(room) {
  return [...room.players.values()].map(p => ({
    id: p.id,
    name: p.name,
    x: p.x,
    y: p.y,
    hp: p.hp,
    down: p.down,
    color: p.color
  }));
}

function emitRoomUpdate(room) {
  const data = {
    code: room.code,
    hostId: room.hostId,
    started: room.started,
    players: roomPlayers(room)
  };

  io.to(room.code).emit(
    room.mode === 'christmas' ? 'christmasRoomUpdate' : 'roomUpdate',
    data
  );
}

function emitCombatState(room) {
  const players = roomPlayers(room);

  io.to(room.code).emit('teamCombatState', { players });

  for (const p of room.players.values()) {
    const others = players.filter(x => x.id !== p.id);

    io.to(p.id).emit('teamCombatState', {
      players: others
    });
  }
}

function checkTeamDefeated(room) {
  if (!room || !room.started || room.defeated || room.players.size === 0) {
    return;
  }

  const allDown = [...room.players.values()].every(p => p.down);

  if (allDown) {
    room.defeated = true;
    io.to(room.code).emit('teamDefeated');
  }
}

function clearPlayerRespawn(player) {
  if (player.respawnTimer) {
    clearTimeout(player.respawnTimer);
  }

  player.respawnTimer = null;
}

// =====================================
// ROOMS
// =====================================

function leaveRoom(socket) {
  const code = socket.data.roomCode;

  if (!code) return;

  const room = rooms.get(code);

  socket.data.roomCode = null;
  socket.data.isAdmin = false;

  socket.leave(code);

  if (!room) return;

  const player = room.players.get(socket.id);

  if (player) {
    clearPlayerRespawn(player);
  }

  room.players.delete(socket.id);

  if (room.players.size === 0) {
    rooms.delete(code);
    return;
  }

  if (room.hostId === socket.id) {
    room.hostId = room.players.keys().next().value;
  }

  emitRoomUpdate(room);
  emitCombatState(room);
}

function createRoomForSocket(socket, name, mode) {
  leaveRoom(socket);

  let code = makeCode();

  while (rooms.has(code)) {
    code = makeCode();
  }

  const room = {
    code,
    mode,
    hostId: socket.id,
    players: new Map(),
    started: false,
    defeated: false,
    bossHp: mode === 'christmas' ? 500 : 150,
    bossMaxHp: mode === 'christmas' ? 500 : 150
  };

  room.players.set(socket.id, {
    id: socket.id,
    name: cleanName(name),
    x: 150,
    y: 270,
    hp: 100,
    down: false,
    color: '#00eaff',
    respawnTimer: null,
    snowflakes: 0
  });

  rooms.set(code, room);

  socket.join(code);
  socket.data.roomCode = code;

  emitRoomUpdate(room);

  return {
    ok: true,
    code
  };
}

function joinRoomForSocket(socket, code, name, mode) {
  const room = rooms.get(String(code || '').toUpperCase());

  if (!room) {
    return {
      ok: false,
      error: 'Комната не найдена'
    };
  }

  if (room.mode !== mode) {
    return {
      ok: false,
      error: 'Неверный тип комнаты'
    };
  }

  if (room.started) {
    return {
      ok: false,
      error: 'Бой уже начался'
    };
  }

  const limit = mode === 'christmas' ? 5 : 2;

  if (room.players.size >= limit) {
    return {
      ok: false,
      error: 'Комната заполнена'
    };
  }

  leaveRoom(socket);

  room.players.set(socket.id, {
    id: socket.id,
    name: cleanName(name),
    x: 110 + room.players.size * 35,
    y: 270 + room.players.size * 25,
    hp: 100,
    down: false,
    color: [
      '#ffb52e',
      '#a855f7',
      '#00ed80',
      '#ff62d5'
    ][room.players.size - 1] || '#ffb52e',
    respawnTimer: null,
    snowflakes: 0
  });

  socket.join(room.code);
  socket.data.roomCode = room.code;

  if (mode === 'normal' && room.players.size === 2) {
    room.started = true;

    io.to(room.code).emit('onlineGameStarted', {
      bossHp: room.bossHp
    });
  }

  emitRoomUpdate(room);

  return {
    ok: true,
    code: room.code
  };
}

// =====================================
// SOCKET.IO
// =====================================

io.on('connection', socket => {
  socket.data.roomCode = null;
  socket.data.isAdmin = false;
  socket.data.adminAttempts = 0;
  socket.data.eventSnowflakes = 0;

  if (globalEvent && globalEvent.endsAt > Date.now()) {
    socket.emit('globalEventState', globalEvent);
  }

  // Создание обычной комнаты.

  socket.on('createRoom', (data, cb) => {
    const result = createRoomForSocket(
      socket,
      data?.name,
      'normal'
    );

    if (typeof cb === 'function') {
      cb(result);
    }
  });

  // Вход в обычную комнату.

  socket.on('joinRoom', (data, cb) => {
    const result = joinRoomForSocket(
      socket,
      data?.code,
      data?.name,
      'normal'
    );

    if (typeof cb === 'function') {
      cb(result);
    }
  });

  // Создание новогодней комнаты.

  socket.on('createChristmasRoom', (data, cb) => {
    const result = createRoomForSocket(
      socket,
      data?.name,
      'christmas'
    );

    if (typeof cb === 'function') {
      cb(result);
    }
  });

  // Вход в новогоднюю комнату.

  socket.on('joinChristmasRoom', (data, cb) => {
    const result = joinRoomForSocket(
      socket,
      data?.code,
      data?.name,
      'christmas'
    );

    if (typeof cb === 'function') {
      cb(result);
    }
  });

  // Запуск новогоднего босса.

  socket.on('startChristmasBoss', cb => {
    const room = rooms.get(socket.data.roomCode);

    if (!room || room.mode !== 'christmas') {
      if (typeof cb === 'function') {
        cb({
          ok: false,
          error: 'Новогодняя комната не найдена'
        });
      }

      return;
    }

    if (room.hostId !== socket.id) {
      if (typeof cb === 'function') {
        cb({
          ok: false,
          error: 'Запустить бой может только создатель'
        });
      }

      return;
    }

    if (room.started) {
      if (typeof cb === 'function') {
        cb({
          ok: false,
          error: 'Бой уже запущен'
        });
      }

      return;
    }

    room.started = true;
    room.defeated = false;

    io.to(room.code).emit('christmasBossStarted', {
      bossHp: room.bossHp
    });

    emitRoomUpdate(room);

    if (typeof cb === 'function') {
      cb({ ok: true });
    }
  });

  // Чат комнаты.

  socket.on('lobbyChat', data => {
    const room = rooms.get(socket.data.roomCode);

    if (!room || room.started) return;

    const player = room.players.get(socket.id);
    const message = cleanMessage(data?.message);

    if (!player || !message) return;

    io.to(room.code).emit('lobbyChatMessage', {
      name: player.name,
      message
    });
  });

  // Состояние игрока.

  socket.on('playerState', data => {
    const room = rooms.get(socket.data.roomCode);

    if (!room || !room.started) return;

    const player = room.players.get(socket.id);

    if (!player || player.down) return;

    player.x = Math.max(
      0,
      Math.min(900, Number(data?.x) || player.x)
    );

    player.y = Math.max(
      0,
      Math.min(550, Number(data?.y) || player.y)
    );

    player.hp = Math.max(
      0,
      Math.min(100, Number(data?.hp) || player.hp)
    );

    if (
      typeof data?.color === 'string' &&
      /^#[0-9a-f]{6}$/i.test(data.color)
    ) {
      player.color = data.color;
    }

    socket.to(room.code).emit('remotePlayerState', {
      id: socket.id,
      x: player.x,
      y: player.y,
      hp: player.hp,
      down: player.down,
      color: player.color
    });
  });

  // Падение игрока и возрождение.

  socket.on('playerDown', () => {
    const room = rooms.get(socket.data.roomCode);

    if (!room || !room.started || room.defeated) return;

    const player = room.players.get(socket.id);

    if (!player || player.down) return;

    player.down = true;
    player.hp = 0;
    player.respawnAt = Date.now() + RESPAWN_MS;

    emitCombatState(room);
    checkTeamDefeated(room);

    if (room.defeated) return;

    clearPlayerRespawn(player);

    player.respawnTimer = setTimeout(() => {
      const currentRoom = rooms.get(room.code);
      const currentPlayer = currentRoom?.players.get(socket.id);

      if (
        !currentRoom ||
        currentRoom.defeated ||
        !currentPlayer ||
        !currentPlayer.down
      ) {
        return;
      }

      currentPlayer.down = false;
      currentPlayer.hp = 100;
      currentPlayer.x = 100;
      currentPlayer.y = 270;
      currentPlayer.respawnAt = null;
      currentPlayer.respawnTimer = null;

      io.to(socket.id).emit('playerRespawn', {
        hp: 100
      });

      emitCombatState(currentRoom);

    }, RESPAWN_MS);
  });

  // Состояние босса.

  socket.on('bossState', data => {
    const room = rooms.get(socket.data.roomCode);

    if (!room || !room.started || room.hostId !== socket.id) {
      return;
    }

    const x = Math.max(
      0,
      Math.min(900, Number(data?.x) || 0)
    );

    const y = Math.max(
      0,
      Math.min(550, Number(data?.y) || 0)
    );

    socket.to(room.code).emit('bossState', {
      x,
      y
    });
  });

  // Урон боссу.

  socket.on('bossDamage', data => {
    const room = rooms.get(socket.data.roomCode);

    if (!room || !room.started || room.defeated) return;

    const damage = Math.max(
      0,
      Math.min(250, Number(data?.damage) || 0)
    );

    if (!damage) return;

    room.bossHp = Math.max(
      0,
      room.bossHp - damage
    );

    const payload = {
      hp: room.bossHp,
      maxHp: room.bossMaxHp
    };

    io.to(room.code).emit(
      room.mode === 'christmas'
        ? 'christmasBossHp'
        : 'bossHp',
      payload
    );
  });

  // =====================================
  // ADMIN
  // =====================================

  socket.on('adminAuth', (data, cb) => {
    const expected = process.env.ADMIN_SECRET || '';
    const supplied = String(data?.code || '').slice(0, 128);

    let ok = false;

    if (
      expected &&
      supplied &&
      socket.data.adminAttempts < 5
    ) {
      const a = Buffer.from(expected);
      const b = Buffer.from(supplied);

      ok = (
        a.length === b.length &&
        crypto.timingSafeEqual(a, b)
      );
    }

    if (!ok) {
      socket.data.adminAttempts++;
    }

    socket.data.isAdmin = ok;

    const result = { ok };

    if (typeof cb === 'function') {
      cb(result);
    }

    socket.emit('adminAuthResult', result);
  });

  socket.on('adminLogout', () => {
    socket.data.isAdmin = false;
  });

  // =====================================
  // GLOBAL EVENTS
  // =====================================

  socket.on('startGlobalEvent', (data, cb) => {
    if (!socket.data.isAdmin) {
      if (typeof cb === 'function') {
        cb({
          ok: false,
          error: 'Нет доступа администратора'
        });
      }

      return;
    }

    const type = String(data?.type || '');

    if (!['disco', 'snow'].includes(type)) {
      if (typeof cb === 'function') {
        cb({
          ok: false,
          error: 'Неизвестный ивент'
        });
      }

      return;
    }

    if (globalEvent && globalEvent.endsAt > Date.now()) {
      if (typeof cb === 'function') {
        cb({
          ok: false,
          error: 'Сейчас уже идёт другой ивент'
        });
      }

      return;
    }

    if (globalEventTimer) {
      clearTimeout(globalEventTimer);
    }

    globalEvent = {
      type,
      startedAt: Date.now(),
      endsAt: Date.now() + EVENT_DURATION_MS
    };

    io.emit('globalEventUpdate', globalEvent);

    globalEventTimer = setTimeout(() => {
      globalEvent = null;
      globalEventTimer = null;

      io.emit('globalEventEnded');

    }, EVENT_DURATION_MS);

    if (typeof cb === 'function') {
      cb({
        ok: true,
        event: globalEvent
      });
    }
  });

  // Сбор снежинок.

  socket.on('collectEventItem', () => {
    if (
      !globalEvent ||
      globalEvent.type !== 'snow' ||
      globalEvent.endsAt <= Date.now()
    ) {
      return;
    }

    socket.data.eventSnowflakes =
      (socket.data.eventSnowflakes || 0) + 1;

    const count = socket.data.eventSnowflakes % 2;

    socket.emit('snowflakeProgress', {
      count,
      total: socket.data.eventSnowflakes
    });

    if (socket.data.eventSnowflakes % 2 === 0) {
      socket.emit('snowflakeReward', {
        relics: 1
      });
    }
  });

  // =====================================
  // DISCONNECT
  // =====================================

  socket.on('leaveRoom', () => {
    leaveRoom(socket);
  });

  socket.on('disconnect', () => {
    leaveRoom(socket);
  });
});

// =====================================
// START SERVER
// =====================================

server.listen(PORT, () => {
  console.log(`FRONERZ FIGHT GAME server running on port ${PORT}`);
});
