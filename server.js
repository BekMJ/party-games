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
const MAX_AUDIENCE = 100;    // extra people who join a full room watch and vote along
const MAX_AVATAR = 80000;    // characters in a drawn avatar's data URL (~60 KB)
const TUTORIAL_SECONDS = 60; // a "How to play" screen starts the game by itself after this
const COLORS = ['#ff595e', '#ffca3a', '#8ac926', '#1982c4', '#6a4c93', '#ff924c',
  '#52a675', '#4267ac', '#c5ca30', '#f15bb5', '#00bbf9', '#9b5de5'];

// ---- Register games here. To add a new game, create games/mygame.js and add it below. ----
const GAMES = {
  jeopardy: require('./games/jeopardy'),
  drawing: require('./games/drawing'),
  imposter: require('./games/imposter'),
  bluff: require('./games/bluff'),
  telephone: require('./games/telephone'),
  wordgrid: require('./games/wordgrid'),
  wordbuilder: require('./games/wordbuilder'),
  deepcut: require('./games/deepcut'),
};
const gameClass = (id) => Object.hasOwn(GAMES, id) && GAMES[id]; // hasOwn: ignore "toString" etc.

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/host', (req, res) => res.sendFile(path.join(__dirname, 'public', 'host.html')));
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 200 * 1024 }); // room for drawings and avatars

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
// Online (e.g. Render), phones join at the site's public address instead.
// Render sets RENDER_EXTERNAL_URL itself; elsewhere set PUBLIC_URL.
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
const JOIN_URL = PUBLIC_URL || `http://${lanAddress()}:${PORT}`;

const rooms = new Map();

function makeCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O (look like 1 and 0)
  let code;
  do {
    code = Array.from({ length: 4 }, () => letters[Math.floor(Math.random() * letters.length)]).join('');
  } while (rooms.has(code));
  return code;
}

// A game's settings with every value filled in (defaults for anything missing or invalid).
function cleanSettings(G, values = {}) {
  const out = {};
  for (const s of G.settings || []) {
    out[s.key] = s.options.some(o => o.value === values[s.key]) ? values[s.key] : s.default;
  }
  return out;
}

class Room {
  constructor(code) {
    this.code = code;
    // Secret the TV gets when it creates the room. Only a TV that knows it can take the
    // room back after a reload, so a phone that knows the room code can't hijack the screen.
    this.hostKey = crypto.randomUUID();
    this.hostSocket = null;
    this.players = [];  // {id, name, color, score, socketId, connected, avatar}
    this.audience = []; // {id, name, socketId, connected, audience: true}
    this.game = null;
    this.gameId = null;
    this.setup = null;  // {gameId, values} while the game's settings are being chosen
    this.last = null;   // {gameId, values} of the last game started, for "Play again"
    this.tutorial = null; // {gameId, values, ready:Set, deadline, timer} while "How to play" is up
    this.lastActive = Date.now();
    // QR code that opens the join page with this room's code already filled in
    this.qr = '';
    QRCode.toString(`${JOIN_URL}/?code=${code}`, { type: 'svg', margin: 1, color: { dark: '#1b1035', light: '#ffffff' } })
      .then(svg => { this.qr = svg; this.broadcast(); })
      .catch(err => console.error('QR code failed:', err));
  }

  get connectedPlayers() { return this.players.filter(p => p.connected); }
  get vip() { return this.connectedPlayers[0] || null; }
  get connectedAudience() { return this.audience.filter(a => a.connected); }
  player(id) { return this.players.find(p => p.id === id); }
  member(id) { return this.player(id) || this.audience.find(a => a.id === id); }
  isVip(id) { return !!this.vip && this.vip.id === id; }

  publicPlayers() {
    // Avatars are big, so they travel in their own 'avatars' event; this just says who has one.
    return this.players.map(p => ({
      id: p.id, name: p.name, color: p.color, score: p.score, connected: p.connected, avatar: !!p.avatar,
    }));
  }

  gameList() {
    return Object.entries(GAMES).map(([id, g]) => ({ id, name: g.title, icon: g.icon, desc: g.description, minPlayers: g.minPlayers }));
  }

  // Settings rows for the phone and TV: [{key, label, options:[{label, value, on}]}]
  setupRows() {
    const G = gameClass(this.setup.gameId);
    return (G.settings || []).map(s => ({
      key: s.key,
      label: s.label,
      options: s.options.map(o => ({ label: o.label, value: o.value, on: this.setup.values[s.key] === o.value })),
    }));
  }

  hostView() {
    const view = {
      code: this.code,
      joinUrl: JOIN_URL,
      qr: this.qr,
      players: this.publicPlayers(),
      audienceCount: this.connectedAudience.length,
      vipId: this.vip && this.vip.id,
      games: this.gameList(),
      gameId: this.gameId,
      canPlayAgain: !!this.last,
    };
    if (this.setup) {
      const G = gameClass(this.setup.gameId);
      view.setup = { gameId: this.setup.gameId, name: G.title, icon: G.icon, rows: this.setupRows() };
    }
    if (this.tutorial) {
      const t = this.tutorial;
      const G = gameClass(t.gameId);
      view.tutorial = { gameId: t.gameId, name: G.title, icon: G.icon, steps: G.howTo, ready: t.ready.size,
        total: this.connectedPlayers.length, timeLeft: Math.max(0, t.deadline - Date.now()) };
    }
    if (this.game) view.game = this.game.hostView();
    return view;
  }

  playerView(p) {
    const isVip = this.isVip(p.id);
    const view = {
      code: this.code,
      me: { id: p.id, name: p.name, color: p.color, score: p.score, hasAvatar: !!p.avatar },
      isVip,
      gameId: this.gameId,
      timeLeft: this.game ? this.game.timeLeft() : (this.tutorial ? Math.max(0, this.tutorial.deadline - Date.now()) : 0),
    };
    if (this.tutorial) {
      view.game = this.tutorialView(p.id, isVip);
    } else if (this.game) {
      view.game = this.game.playerView(p.id);
      // The VIP runs the show from their phone: the TV's buttons, plus End game.
      if (isVip && this.game.phase !== 'over') {
        view.vipControls = [...this.game.hostControls(), { label: 'End game', type: 'endGame', confirm: 'End this game for everyone?' }];
      }
    } else if (this.setup && isVip) {
      const G = gameClass(this.setup.gameId);
      view.game = {
        screen: 'settings',
        title: `${G.icon || ''} ${G.title}`,
        text: 'Choose the settings, then start.',
        action: 'setSetting',
        rows: this.setupRows(),
        buttons: [
          { label: '← Back', action: 'cancelSetup' },
          { label: 'Start ▶', action: 'confirmSetup', primary: true },
        ],
      };
    } else if (this.setup) {
      view.game = { screen: 'msg', title: 'Get ready!', text: `${this.vip ? this.vip.name : 'The VIP'} is setting up ${gameClass(this.setup.gameId).title}...` };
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

  // "How to play" on a phone: the steps, then Got it (and Start now for the VIP).
  tutorialView(id, isVip) {
    const t = this.tutorial;
    const G = gameClass(t.gameId);
    const ready = t.ready.has(id);
    const buttons = [];
    if (!ready && id) buttons.push({ label: 'Got it 👍', action: 'tutorialReady', primary: !isVip });
    if (isVip) buttons.push({ label: 'Start now ▶', action: 'tutorialStart', primary: true });
    return {
      screen: 'tutorial', gameId: t.gameId, title: `How to play ${G.icon || ''} ${G.title}`,
      steps: G.howTo, buttons,
      text: ready ? `Waiting for the others (${t.ready.size}/${this.connectedPlayers.length} ready)...` : '',
    };
  }

  audienceView(a) {
    const view = {
      code: this.code,
      me: { id: a.id, name: a.name, color: '#888888', score: null, audience: true },
      isVip: false,
      gameId: this.gameId,
      timeLeft: this.game ? this.game.timeLeft() : 0,
    };
    view.game = (this.tutorial && this.tutorialView(null, false))
      || (this.game && this.game.audienceView && this.game.audienceView(a.id))
      || { screen: 'msg', title: 'You\'re in the audience', text: 'The room is full, but you can watch the TV. In some games you get to vote too!' };
    return view;
  }

  broadcast() {
    this.lastActive = Date.now();
    if (this.hostSocket) io.to(this.hostSocket).emit('state', this.hostView());
    for (const p of this.players) {
      if (p.socketId) io.to(p.socketId).emit('state', this.playerView(p));
    }
    for (const a of this.audience) {
      if (a.socketId) io.to(a.socketId).emit('state', this.audienceView(a));
    }
  }

  // Send a one-off event to the host screen (used for live drawing strokes)
  toHost(event, data) {
    if (this.hostSocket) io.to(this.hostSocket).emit(event, data);
  }

  // All avatars at once (the TV caches them; sent on connect and whenever one changes)
  sendAvatars() {
    const map = {};
    for (const p of this.players) if (p.avatar) map[p.id] = p.avatar;
    this.toHost('avatars', map);
  }

  // Picking a game: games with settings go to a setup screen first.
  chooseGame(id) {
    const G = gameClass(id);
    if (!G || this.game || this.tutorial || this.connectedPlayers.length < G.minPlayers) return;
    if (G.settings && G.settings.length) {
      const prev = this.last && this.last.gameId === id ? this.last.values : {};
      this.setup = { gameId: id, values: cleanSettings(G, prev) };
      this.broadcast();
    } else {
      this.startGame(id, {});
    }
  }

  setSetting({ key, value } = {}) {
    if (!this.setup) return;
    const s = (gameClass(this.setup.gameId).settings || []).find(x => x.key === key);
    if (s && s.options.some(o => o.value === value)) this.setup.values[key] = value;
    this.broadcast();
  }

  startGame(id, values, skipTutorial = false) {
    const G = gameClass(id);
    if (!G || this.game || (this.tutorial && !skipTutorial)) return;
    if (this.connectedPlayers.length < G.minPlayers) return;
    const settings = cleanSettings(G, values);
    this.setup = null;
    // Someone here has never played this game: show "How to play" first.
    if (!skipTutorial && G.howTo && this.connectedPlayers.some(p => !p.tutorials.has(id))) {
      this.tutorial = {
        gameId: id, values: settings, ready: new Set(),
        deadline: Date.now() + TUTORIAL_SECONDS * 1000,
        timer: setTimeout(() => this.endTutorial(), TUTORIAL_SECONDS * 1000),
      };
      return this.broadcast();
    }
    this.last = { gameId: id, values: settings };
    for (const p of this.players) p.score = 0;
    this.gameId = id;
    this.game = new G(this, settings);
    this.game.start();
    this.broadcast();
  }

  tutorialReady(id) {
    if (!this.tutorial || !this.player(id)) return;
    this.tutorial.ready.add(id);
    if (this.connectedPlayers.every(p => this.tutorial.ready.has(p.id))) return this.endTutorial();
    this.broadcast();
  }

  endTutorial() {
    const t = this.tutorial;
    if (!t) return;
    clearTimeout(t.timer);
    for (const p of this.connectedPlayers) p.tutorials.add(t.gameId);
    this.tutorial = null;
    this.startGame(t.gameId, t.values, true);
    if (!this.game) this.broadcast(); // players left meanwhile: back to the lobby
  }

  // Whoever is still here is ready (someone who hadn't tapped Got it left): go.
  checkTutorial() {
    const here = this.connectedPlayers;
    if (this.tutorial && here.length && here.every(p => this.tutorial.ready.has(p.id))) this.endTutorial();
  }

  cancelTutorial() {
    if (this.tutorial) clearTimeout(this.tutorial.timer);
    this.tutorial = null;
  }

  endGame() {
    this.cancelTutorial();
    if (this.game) this.game.destroy();
    this.game = null;
    this.gameId = null;
    this.setup = null;
    this.broadcast();
  }

  // Same game, same settings, scores reset.
  playAgain() {
    if (!this.last) return;
    const { gameId, values } = this.last;
    if (this.game) this.game.destroy();
    this.game = null;
    this.gameId = null;
    this.startGame(gameId, values);
    if (!this.game) this.broadcast(); // not enough players any more: show the lobby
  }

  // Lobby/after-game commands shared by the VIP's phone and the TV. Returns true if handled.
  roomAction(type, value) {
    if (type === 'startGame' && !this.game && !this.setup && !this.tutorial) this.chooseGame(value);
    else if (type === 'tutorialStart' && this.tutorial) this.endTutorial();
    else if (type === 'setSetting' && this.setup) this.setSetting(value);
    else if (type === 'confirmSetup' && this.setup) this.startGame(this.setup.gameId, this.setup.values);
    else if (type === 'cancelSetup' && this.setup) { this.setup = null; this.broadcast(); }
    else if (type === 'afterGame' && this.game && this.game.phase === 'over') {
      if (value === 'again') this.playAgain(); else this.endGame();
    } else return false;
    return true;
  }
}

io.on('connection', (socket) => {
  let room = null;
  let player = null; // a player or an audience member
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
  on('host:create', ({ code, key }, cb) => {
    let r = typeof code === 'string' && rooms.get(code);
    if (r && r.hostKey !== key) r = null; // wrong or missing key: make a fresh room instead
    if (!r) {
      r = new Room(makeCode());
      rooms.set(r.code, r);
    }
    r.hostSocket = socket.id;
    room = r;
    isHost = true;
    cb({ code: r.code, key: r.hostKey });
    r.broadcast();
    r.sendAvatars();
    if (r.game && r.game.syncHost) r.game.syncHost(); // e.g. redraw the picture in progress
  });

  on('host:action', (data) => {
    if (!isHost || !room) return;
    if (data.type === 'endGame') room.endGame();
    else if (data.type === 'playAgain') room.playAgain();
    else if (room.roomAction(data.type, data.value)) { /* handled */ }
    else if (room.game) {
      room.game.onHostAction(data);
      room.broadcast();
    }
  });

  // ---------- Phones ----------
  function release() {
    // This socket was already someone: mark them gone so they don't linger as a
    // "connected" ghost nobody controls.
    if (!player || player.socketId !== socket.id) return;
    player.connected = false;
    player.socketId = null;
    player.leftAt = Date.now();
    if (!player.audience && room.game && room.game.onPlayerLeave) room.game.onPlayerLeave(player.id);
    if (!player.audience) room.checkTutorial();
  }

  function attach(r, p) {
    if (player && player !== p) {
      const old = room;
      release();
      if (old !== r) old.broadcast();
    }
    room = r;
    player = p;
    p.socketId = socket.id;
    p.connected = true;
    socket.join(r.code);
  }

  function setAvatar(p, dataUrl) {
    if (typeof dataUrl !== 'string' || dataUrl.length > MAX_AVATAR) return false;
    if (!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(dataUrl)) return false;
    p.avatar = dataUrl;
    return true;
  }

  // Game ids whose "How to play" this phone has already seen (kept on the phone).
  const seenList = (list) => new Set(Array.isArray(list) ? list.filter(x => typeof x === 'string' && gameClass(x)).slice(0, 50) : []);

  on('join', ({ code, name, avatar, tutorials }, cb) => {
    code = String(code || '').trim().toUpperCase();
    name = String(name || '').trim().slice(0, 14);
    const r = rooms.get(code);
    if (!r) return cb({ error: 'No room with that code.' });
    if (!name) return cb({ error: 'Please enter a name.' });
    // Rejoining under your old name must work even when the room is full.
    const taken = [...r.players, ...r.audience].find(p => p.name.toLowerCase() === name.toLowerCase());
    if (taken) {
      if (taken.connected) return cb({ error: 'That name is taken.' });
      // same name, disconnected: treat as rejoin
      if (!taken.audience) for (const g of seenList(tutorials)) taken.tutorials.add(g);
      attach(r, taken);
      cb({ ok: true, playerId: taken.id, code: r.code, audience: !!taken.audience });
      return r.broadcast();
    }
    if (r.players.length >= MAX_PLAYERS) {
      // Make room by dropping whoever has been disconnected the longest, if anyone.
      const gone = r.players.filter(p => !p.connected).sort((a, b) => a.leftAt - b.leftAt)[0];
      if (gone) {
        r.players = r.players.filter(p => p !== gone);
        if (r.game && r.game.onPlayerLeave) r.game.onPlayerLeave(gone.id);
      } else {
        // Still full: join the audience instead.
        if (r.connectedAudience.length >= MAX_AUDIENCE) return cb({ error: 'Room is full.' });
        r.audience = r.audience.filter(a => a.connected); // forget audience members who left
        const a = { id: crypto.randomUUID(), name, socketId: null, connected: true, audience: true };
        r.audience.push(a);
        attach(r, a);
        cb({ ok: true, playerId: a.id, code: r.code, audience: true });
        return r.broadcast();
      }
    }
    const used = new Set(r.players.map(p => p.color));
    const p = {
      id: crypto.randomUUID(),
      name,
      color: COLORS.find(c => !used.has(c)) || COLORS[r.players.length % COLORS.length],
      score: 0,
      socketId: null,
      connected: true,
      avatar: null,
      tutorials: seenList(tutorials),
    };
    // A phone that drew an avatar before brings it along to new rooms.
    const hadAvatar = avatar && setAvatar(p, avatar);
    r.players.push(p);
    attach(r, p);
    cb({ ok: true, playerId: p.id, code: r.code });
    if (r.game && r.game.onPlayerJoin) r.game.onPlayerJoin(p.id);
    r.broadcast();
    if (hadAvatar) r.sendAvatars();
  });

  on('rejoin', ({ code, playerId, tutorials }, cb) => {
    const r = rooms.get(String(code || '').toUpperCase());
    const p = r && r.member(playerId);
    if (!p) return cb({ error: 'gone' });
    if (!p.audience) for (const g of seenList(tutorials)) p.tutorials.add(g);
    attach(r, p);
    cb({ ok: true, playerId: p.id, code: r.code, audience: !!p.audience });
    r.broadcast();
  });

  on('avatar', (dataUrl) => {
    if (!room || !player || player.audience) return;
    if (setAvatar(player, dataUrl)) {
      room.sendAvatars();
      room.broadcast();
    }
  });

  on('leave', () => {
    if (!room || !player) return;
    if (player.audience) {
      room.audience = room.audience.filter(a => a.id !== player.id);
    } else {
      room.players = room.players.filter(p => p.id !== player.id);
      if (room.game && room.game.onPlayerLeave) room.game.onPlayerLeave(player.id);
      room.checkTutorial();
    }
    room.broadcast();
    room = null;
    player = null;
  });

  on('action', (data) => {
    if (!room || !player) return;
    if (player.audience) {
      if (room.game && room.game.onAudienceAction) room.game.onAudienceAction(player.id, data);
      return;
    }
    if (data.type === 'tutorialReady') return room.tutorialReady(player.id);
    if (room.isVip(player.id) && room.roomAction(data.type, data.value)) return;
    if (data.type === 'hostControl') {
      // The VIP pressed one of the TV's buttons on their phone.
      if (!room.isVip(player.id) || !room.game || !data.value) return;
      if (data.value === 'endGame') return room.endGame();
      if (!room.game.hostControls().some(c => c.type === data.value)) return;
      room.game.onHostAction({ type: data.value });
      return room.broadcast();
    }
    if (room.game) room.game.onAction(player.id, data);
  });

  on('disconnect', () => {
    if (!room) return;
    if (isHost && room.hostSocket === socket.id) room.hostSocket = null;
    if (player && player.socketId === socket.id) {
      release();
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
      r.cancelTutorial();
      rooms.delete(code);
    }
  }
}, 10 * 60 * 1000);

server.listen(PORT, () => {
  console.log('\n  Party Games is running!\n');
  if (PUBLIC_URL) {
    console.log(`  TV / host screen:  ${PUBLIC_URL}/host`);
    console.log(`  Phones join at:    ${JOIN_URL}\n`);
  } else {
    console.log(`  TV / host screen:  http://localhost:${PORT}/host`);
    console.log(`  Phones join at:    ${JOIN_URL}\n`);
    console.log('  (Phones must be on the same Wi-Fi as this computer.)\n');
  }
});
