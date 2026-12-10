// Party Games server
// - The TV / laptop opens  http://<this-computer>:3000/host
// - Phones open            http://<this-computer>:3000   and type the room code
const express = require('express');
const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const QRCode = require('qrcode');

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 12;
const COLORS = ['#ff595e', '#ffca3a', '#8ac926', '#1982c4', '#6a4c93', '#ff924c',
  '#52a675', '#4267ac', '#c5ca30', '#f15bb5', '#00bbf9', '#9b5de5'];

// ---- Register games here. To add a new game, create games/mygame.js and add it below. ----
const GAMES = {
  jeopardy: require('./games/jeopardy'),
  drawing: require('./games/drawing'),
  imposter: require('./games/imposter'),
  wordgrid: require('./games/wordgrid'),
  wordbuilder: require('./games/wordbuilder'),
  deepcut: require('./games/deepcut'),
};

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/host', (req, res) => res.sendFile(path.join(__dirname, 'public', 'host.html')));
const server = http.createServer(app);
const io = new Server(server);

// Find this computer's Wi-Fi/LAN address so phones know where to connect.
// Prefers normal home-network addresses (192.168.x.x) over virtual adapters.
function lanAddress() {
  const all = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal && !/vEthernet|VirtualBox|VMware|WSL|Docker/i.test(name)) all.push(a.address);
    }
  }
  return all.find(a => a.startsWith('192.168.')) || all.find(a => a.startsWith('10.')) || all[0] || 'localhost';
}
const JOIN_URL = `http://${lanAddress()}:${PORT}`;

const rooms = new Map();

function makeCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O (look like 1 and 0)
  let code;
  do {
    code = Array.from({ length: 4 }, () => letters[Math.floor(Math.random() * letters.length)]).join('');
  } while (rooms.has(code));
  return code;
}

class Room {
  constructor(code) {
    this.code = code;
    this.hostSocket = null;
    this.players = []; // {id, name, color, score, socketId, connected}
    this.game = null;
    this.gameId = null;
    this.lastActive = Date.now();
    // QR code that opens the join page with this room's code already filled in
    this.qr = '';
    QRCode.toString(`${JOIN_URL}/?code=${code}`, { type: 'svg', margin: 1, color: { dark: '#1b1035', light: '#ffffff' } })
      .then(svg => { this.qr = svg; this.broadcast(); })
      .catch(err => console.error('QR code failed:', err));
  }

  get connectedPlayers() { return this.players.filter(p => p.connected); }
  get vip() { return this.connectedPlayers[0] || null; }
  player(id) { return this.players.find(p => p.id === id); }

  publicPlayers() {
    return this.players.map(p => ({ id: p.id, name: p.name, color: p.color, score: p.score, connected: p.connected }));
  }

  hostView() {
    const view = {
      code: this.code,
      joinUrl: JOIN_URL,
      qr: this.qr,
      players: this.publicPlayers(),
      vipId: this.vip && this.vip.id,
      games: Object.entries(GAMES).map(([id, g]) => ({ id, name: g.title, icon: g.icon, desc: g.description, minPlayers: g.minPlayers })),
      gameId: this.gameId,
    };
    if (this.game) view.game = this.game.hostView();
    return view;
  }

  playerView(p) {
    const isVip = this.vip && this.vip.id === p.id;
    const view = {
      code: this.code,
      me: { id: p.id, name: p.name, color: p.color, score: p.score },
      isVip,
      gameId: this.gameId,
      timeLeft: this.game ? this.game.timeLeft() : 0,
    };
    if (this.game) {
      view.game = this.game.playerView(p.id);
    } else if (isVip) {
      view.game = {
        screen: 'choice',
        title: 'You\'re the VIP! Pick a game:',
        action: 'startGame',
        options: Object.entries(GAMES).map(([id, g]) => ({
          label: `${g.icon || ''}  ${g.title}`,
          sub: g.minPlayers > 1 ? `${g.minPlayers}+ players` : '',
          value: id,
          disabled: this.connectedPlayers.length < g.minPlayers,
        })),
      };
    } else {
      view.game = { screen: 'msg', title: 'You\'re in!', text: `Waiting for ${this.vip ? this.vip.name : 'the VIP'} to pick a game...` };
    }
    return view;
  }

  broadcast() {
    this.lastActive = Date.now();
    if (this.hostSocket) io.to(this.hostSocket).emit('state', this.hostView());
    for (const p of this.players) {
      if (p.socketId) io.to(p.socketId).emit('state', this.playerView(p));
    }
  }

  // Send a one-off event to the host screen (used for live drawing strokes)
  toHost(event, data) {
    if (this.hostSocket) io.to(this.hostSocket).emit(event, data);
  }

  startGame(id) {
    const G = Object.hasOwn(GAMES, id) && GAMES[id]; // hasOwn: ignore "toString" etc.
    if (!G || this.game) return;
    if (this.connectedPlayers.length < G.minPlayers) return;
    for (const p of this.players) p.score = 0;
    this.gameId = id;
    this.game = new G(this);
    this.game.start();
    this.broadcast();
  }

  endGame() {
    if (this.game) this.game.destroy();
    this.game = null;
    this.gameId = null;
    this.broadcast();
  }
}

io.on('connection', (socket) => {
  let room = null;
  let player = null;
  let isHost = false;

  // Every handler goes through this: a malformed message or a bug inside a game
  // is logged instead of crashing the server for everyone. Clients may omit the
  // ack callback (or send junk in its place), so `cb` is always safe to call.
  function on(event, fn) {
    socket.on(event, (...args) => {
      const last = args[args.length - 1];
      const cb = typeof last === 'function' ? args.pop() : () => {};
      try {
        fn(args[0] ?? {}, cb);
      } catch (err) {
        console.error(`Error handling "${event}":`, err);
      }
    });
  }

  // ---------- Host screen ----------
  on('host:create', (reclaimCode, cb) => {
    let r = typeof reclaimCode === 'string' && rooms.get(reclaimCode);
    if (!r) {
      r = new Room(makeCode());
      rooms.set(r.code, r);
    }
    r.hostSocket = socket.id;
    room = r;
    isHost = true;
    cb({ code: r.code });
    r.broadcast();
  });

  on('host:action', (data) => {
    if (!isHost || !room) return;
    if (data.type === 'startGame') room.startGame(data.value);
    else if (data.type === 'endGame') room.endGame();
    else if (data.type === 'kick') {
      room.players = room.players.filter(p => p.id !== data.value || p.connected);
      room.broadcast();
    } else if (room.game) {
      room.game.onHostAction(data);
      room.broadcast();
    }
  });

  // ---------- Phones ----------
  function attach(r, p) {
    // This socket was already someone else: release that player so they don't
    // linger as a "connected" ghost nobody controls.
    if (player && player !== p && player.socketId === socket.id) {
      player.connected = false;
      player.socketId = null;
      player.leftAt = Date.now();
      if (room.game && room.game.onPlayerLeave) room.game.onPlayerLeave(player.id);
      if (room !== r) room.broadcast();
    }
    room = r;
    player = p;
    p.socketId = socket.id;
    p.connected = true;
    socket.join(r.code);
  }

  on('join', ({ code, name }, cb) => {
    code = String(code || '').trim().toUpperCase();
    name = String(name || '').trim().slice(0, 14);
    const r = rooms.get(code);
    if (!r) return cb({ error: 'No room with that code.' });
    if (!name) return cb({ error: 'Please enter a name.' });
    // Rejoining under your old name must work even when the room is full.
    const taken = r.players.find(p => p.name.toLowerCase() === name.toLowerCase());
    if (taken) {
      if (taken.connected) return cb({ error: 'That name is taken.' });
      // same name, disconnected: treat as rejoin
      attach(r, taken);
      cb({ ok: true, playerId: taken.id, code: r.code });
      return r.broadcast();
    }
    if (r.players.length >= MAX_PLAYERS) {
      // Make room by dropping whoever has been disconnected the longest, if anyone.
      const gone = r.players.filter(p => !p.connected).sort((a, b) => a.leftAt - b.leftAt)[0];
      if (!gone) return cb({ error: 'Room is full.' });
      r.players = r.players.filter(p => p !== gone);
      if (r.game && r.game.onPlayerLeave) r.game.onPlayerLeave(gone.id);
    }
    const used = new Set(r.players.map(p => p.color));
    const p = {
      id: crypto.randomUUID(),
      name,
      color: COLORS.find(c => !used.has(c)) || COLORS[r.players.length % COLORS.length],
      score: 0,
      socketId: null,
      connected: true,
    };
    r.players.push(p);
    attach(r, p);
    cb({ ok: true, playerId: p.id, code: r.code });
    if (r.game && r.game.onPlayerJoin) r.game.onPlayerJoin(p.id);
    r.broadcast();
  });

  on('rejoin', ({ code, playerId }, cb) => {
    const r = rooms.get(String(code || '').toUpperCase());
    const p = r && r.player(playerId);
    if (!p) return cb({ error: 'gone' });
    attach(r, p);
    cb({ ok: true, playerId: p.id, code: r.code });
    r.broadcast();
  });

  on('leave', () => {
    if (!room || !player) return;
    room.players = room.players.filter(p => p.id !== player.id);
    if (room.game && room.game.onPlayerLeave) room.game.onPlayerLeave(player.id);
    room.broadcast();
    room = null;
    player = null;
  });

  on('action', (data) => {
    if (!room || !player) return;
    if (!room.game) {
      if (data.type === 'startGame' && room.vip && room.vip.id === player.id) room.startGame(data.value);
      return;
    }
    if (data.type === 'backToLobby' && room.vip && room.vip.id === player.id) return room.endGame();
    room.game.onAction(player.id, data);
  });

  on('disconnect', () => {
    if (!room) return;
    if (isHost && room.hostSocket === socket.id) room.hostSocket = null;
    if (player && player.socketId === socket.id) {
      player.connected = false;
      player.socketId = null;
      player.leftAt = Date.now();
      if (room.game && room.game.onPlayerLeave) room.game.onPlayerLeave(player.id);
      room.broadcast();
    }
  });
});

// Clean up rooms nobody has used for 2 hours
setInterval(() => {
  for (const [code, r] of rooms) {
    const empty = !r.hostSocket && r.connectedPlayers.length === 0;
    if (empty && Date.now() - r.lastActive > 2 * 60 * 60 * 1000) {
      if (r.game) r.game.destroy();
      rooms.delete(code);
    }
  }
}, 10 * 60 * 1000);

server.listen(PORT, () => {
  console.log('\n  Party Games is running!\n');
  console.log(`  TV / host screen:  http://localhost:${PORT}/host`);
  console.log(`  Phones join at:    ${JOIN_URL}\n`);
  console.log('  (Phones must be on the same Wi-Fi as this computer.)\n');
});
