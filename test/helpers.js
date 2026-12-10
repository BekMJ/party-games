// Shared test helpers: a fake room for testing games directly, and a tiny
// socket.io client (raw WebSocket) for testing the real server.
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

// Just enough of server.js's Room for a game to run.
function fakeRoom(names = ['Ann', 'Ben', 'Cat']) {
  return {
    players: names.map(n => ({ id: n, name: n, connected: true, score: 0 })),
    get connectedPlayers() { return this.players.filter(p => p.connected); },
    get vip() { return this.connectedPlayers[0] || null; },
    player(id) { return this.players.find(p => p.id === id); },
    broadcast() {},
    toHost() {},
    endGame() {},
  };
}

// Start a game class in a fake room. Remember to call game.destroy() (clears timers).
function startGame(G, names, settings = {}) {
  const room = fakeRoom(names);
  const game = new G(room, settings);
  game.start();
  return { room, game };
}

// ---- real server ----
async function startServer() {
  const port = 4100 + Math.floor(Math.random() * 800);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-test-'));
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), PG_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let errors = '';
  proc.stderr.on('data', d => { errors += d; });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start: ' + errors)), 10000);
    proc.stdout.on('data', d => { if (String(d).includes('running')) { clearTimeout(t); resolve(); } });
    proc.on('exit', code => reject(new Error(`server exited (${code}): ${errors}`)));
  });
  return {
    port,
    url: `http://localhost:${port}`,
    alive: async () => { try { await fetch(`http://localhost:${port}/`); return true; } catch { return false; } },
    stop: () => { proc.kill(); fs.rmSync(dataDir, { recursive: true, force: true }); },
    errors: () => errors,
  };
}

// socket.io v4 over a raw WebSocket: emit(), call() with an ack, latest 'state', other events.
function connect(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${port}/socket.io/?EIO=4&transport=websocket`);
    const c = { state: null, events: {}, acks: new Map(), nextAck: 0, ws };
    c.emit = (...args) => ws.send('42' + JSON.stringify(args));
    c.raw = (text) => ws.send(text);
    c.call = (...args) => new Promise(res => {
      const id = c.nextAck++;
      c.acks.set(id, res);
      ws.send('42' + id + JSON.stringify(args));
    });
    c.close = () => ws.close();
    // Wait until the latest state matches a condition.
    c.until = (fn, ms = 3000) => new Promise((res, rej) => {
      const start = Date.now();
      const check = () => {
        if (c.state && fn(c.state)) return res(c.state);
        if (Date.now() - start > ms) return rej(new Error('timed out waiting for state: ' + JSON.stringify(c.state && c.state.game)));
        setTimeout(check, 20);
      };
      check();
    });
    ws.onerror = reject;
    ws.onmessage = (e) => {
      const m = String(e.data);
      if (m === '2') return ws.send('3');
      if (m[0] === '0') return ws.send('40');
      if (m.startsWith('40')) return resolve(c);
      const ack = m.match(/^43(\d+)(.*)$/);
      if (ack) { const cb = c.acks.get(+ack[1]); if (cb) cb(JSON.parse(ack[2])[0]); return; }
      if (m.startsWith('42')) {
        const [ev, data] = JSON.parse(m.slice(2));
        if (ev === 'state') c.state = data; else c.events[ev] = data;
      }
    };
  });
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

module.exports = { fakeRoom, startGame, startServer, connect, sleep };
