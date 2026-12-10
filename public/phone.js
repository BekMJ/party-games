// Phone controller. The server tells us which "screen" to show; we just draw it
// and send back {type, value} actions.
const socket = io();
const app = document.getElementById('app');
const SESSION_KEY = 'pg-session';
let session = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
// Scanned a QR code for a different room than last time? Forget the old room.
const urlCode = (new URLSearchParams(location.search).get('code') || '').toUpperCase();
if (session && urlCode && session.code !== urlCode) {
  session = null;
  localStorage.removeItem(SESSION_KEY);
}
let lastRenderKey = null;
let lastScreenKey = null;

function send(type, value) {
  socket.emit('action', { type, value });
  if (navigator.vibrate) navigator.vibrate(15);
}

// ---------- connect / join ----------
socket.on('connect', () => {
  if (session) {
    socket.emit('rejoin', session, (res) => {
      if (res.error) { forget(); showJoin(); }
    });
  } else {
    showJoin();
  }
});

function forget() {
  session = null;
  localStorage.removeItem(SESSION_KEY);
}

function showJoin(error) {
  lastRenderKey = null;
  const params = new URLSearchParams(location.search);
  app.innerHTML = `
    <div class="join">
      <img class="logo" src="/icons/icon.svg" alt="">
      <h1>Party Games</h1>
      <input id="code" maxlength="4" placeholder="ROOM CODE" autocomplete="off" autocapitalize="characters"
             value="${esc(params.get('code') || '')}">
      <input id="name" maxlength="14" placeholder="YOUR NAME" autocomplete="off"
             value="${esc(localStorage.getItem('pg-name') || '')}">
      <button id="joinBtn" class="big">Join</button>
      <p class="error">${esc(error || '')}</p>
    </div>`;
  const join = () => {
    const code = document.getElementById('code').value;
    const name = document.getElementById('name').value;
    localStorage.setItem('pg-name', name);
    socket.emit('join', { code, name }, (res) => {
      if (res.error) return showJoin(res.error);
      session = { code: res.code, playerId: res.playerId };
      localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    });
  };
  document.getElementById('joinBtn').onclick = join;
  if (params.get('code')) document.getElementById('name').focus(); // came from QR: just type a name
  document.getElementById('name').onkeydown = (e) => { if (e.key === 'Enter') join(); };
}

socket.on('state', render);

// ---------- drawing pad (kept alive between re-renders so the picture isn't lost) ----------
const pad = document.createElement('canvas');
pad.width = pad.height = 600;
pad.className = 'pad';
const padCtx = pad.getContext('2d');
clearCanvas(padCtx);
let padKey = null, penColor = '#000000', penSize = 0.012, penDown = false, lastPt = null;

function padPos(e) {
  const r = pad.getBoundingClientRect();
  return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]
    .map(v => Math.min(1, Math.max(0, Math.round(v * 1000) / 1000)));
}
function segment(a, b) {
  const s = [a[0], a[1], b[0], b[1], penColor, penSize];
  drawStroke(padCtx, s);
  socket.emit('action', { type: 'stroke', value: s });
}
pad.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  pad.setPointerCapture(e.pointerId);
  penDown = true;
  lastPt = padPos(e);
  segment(lastPt, lastPt);
});
pad.addEventListener('pointermove', (e) => {
  if (!penDown) return;
  e.preventDefault();
  const p = padPos(e);
  if (p[0] === lastPt[0] && p[1] === lastPt[1]) return;
  segment(lastPt, p);
  lastPt = p;
});
['pointerup', 'pointercancel'].forEach(ev => pad.addEventListener(ev, () => { penDown = false; }));

// ---------- rendering ----------
function render(s) {
  setTimer(s.timeLeft);
  const g = s.game;
  const key = JSON.stringify([s.me, s.isVip, g]);
  if (key === lastRenderKey) return; // nothing changed (except the timer)
  lastRenderKey = key;

  // keep whatever the player was typing
  const oldInput = document.getElementById('guess');
  const keepText = oldInput && oldInput.dataset.key === g.key ? oldInput.value : '';
  const hadFocus = oldInput && document.activeElement === oldInput;

  app.innerHTML = `
    <header style="--c:${s.me.color}">
      <span class="dot"></span><b>${esc(s.me.name)}</b>${s.isVip ? ' <span class="vip">VIP</span>' : ''}
      <span class="score">${s.me.score} pts</span>
      <span class="timer hidden"></span>
      <button id="leave" class="link">Leave</button>
    </header>
    <main class="screen" id="screen"></main>`;
  document.getElementById('leave').onclick = () => {
    if (!confirm('Leave this game?')) return;
    socket.emit('leave');
    forget();
    showJoin();
  };

  const el = document.getElementById('screen');
  (SCREENS[g.screen] || SCREENS.msg)(el, g);
  // animate in only when it's a genuinely new screen (not just a score/feedback update)
  const screenKey = [g.screen, g.title, g.key].join('|');
  if (screenKey !== lastScreenKey) {
    el.classList.add('enter');
    lastScreenKey = screenKey;
  }

  const input = document.getElementById('guess');
  if (input) {
    input.value = keepText;
    if (hadFocus) input.focus();
  }
  tick();
}

const SCREENS = {
  msg(el, g) {
    el.innerHTML = `<div class="msgcard"><h2>${esc(g.title)}</h2>${g.text ? `<p class="text">${esc(g.text)}</p>` : ''}</div>`;
  },

  choice(el, g) {
    el.innerHTML = `
      <h2>${esc(g.title)}</h2>
      ${g.text ? `<p class="text">${esc(g.text)}</p>` : ''}
      <div class="options">
        ${g.options.map((o, i) => `
          <button class="opt" data-i="${i}" ${o.disabled ? 'disabled' : ''}>
            ${esc(o.label)}${o.sub ? `<small>${esc(o.sub)}</small>` : ''}
          </button>`).join('')}
      </div>`;
    el.querySelectorAll('.opt').forEach(btn => {
      btn.onclick = () => {
        el.querySelectorAll('.opt').forEach(b => { b.disabled = true; });
        btn.classList.add('picked');
        send(g.action, g.options[btn.dataset.i].value);
      };
    });
  },

  // Several toggles (the server tracks which are on) plus action buttons below.
  // {screen:'multi', title, text, action, options:[{label, value, on, disabled}],
  //  buttons:[{label, action, value, primary}]}
  multi(el, g) {
    el.innerHTML = `
      <h2>${esc(g.title)}</h2>
      ${g.text ? `<p class="text">${esc(g.text)}</p>` : ''}
      <div class="multi">
        ${g.options.map((o, i) => `
          <button class="opt ${o.on ? 'on' : ''}" data-i="${i}" ${o.disabled ? 'disabled' : ''}>${o.on ? '✓ ' : ''}${esc(o.label)}</button>`).join('')}
      </div>
      <div class="multibar">
        ${(g.buttons || []).map((b, i) => `<button class="${b.primary ? 'big' : 'size'}" data-b="${i}">${esc(b.label)}</button>`).join('')}
      </div>`;
    el.querySelectorAll('.multi .opt').forEach(btn => {
      btn.onclick = () => send(g.action, g.options[btn.dataset.i].value);
    });
    el.querySelectorAll('[data-b]').forEach(btn => {
      btn.onclick = () => {
        const b = g.buttons[btn.dataset.b];
        btn.disabled = true;
        send(b.action, b.value);
      };
    });
  },

  buzz(el, g) {
    el.innerHTML = `
      <h2>${esc(g.title)}</h2>
      <p class="text clue">${esc(g.text)}</p>
      <button class="buzz" id="buzz">BUZZ!</button>`;
    const b = document.getElementById('buzz');
    b.onpointerdown = (e) => {
      e.preventDefault();
      if (b.disabled) return;
      b.disabled = true;
      send(g.action);
    };
  },

  text(el, g) {
    el.innerHTML = `
      <h2>${esc(g.title)}</h2>
      ${g.grid ? `<div class="lgrid">${g.grid.map(row => row.map(c => `<div>${esc(c)}</div>`).join('')).join('')}</div>` : ''}
      ${g.text ? `<div class="${g.mono ? 'hint' : 'text'}">${esc(g.text)}</div>` : ''}
      <form id="tf" class="textform">
        <input id="guess" data-key="${esc(g.key)}" placeholder="${esc(g.placeholder || '')}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">
        <button class="big">Send</button>
      </form>
      ${g.feedback ? `<p class="feedback">${esc(g.feedback)}</p>` : ''}
      ${g.list ? `<p class="muted">${g.list.length} word${g.list.length === 1 ? '' : 's'}: ${esc(g.list.join(', '))}</p>` : ''}`;
    document.getElementById('tf').onsubmit = (e) => {
      e.preventDefault();
      const input = document.getElementById('guess');
      const v = input.value.trim();
      if (!v) return;
      send(g.action, v);
      input.value = '';
      input.focus();
    };
  },

  // Letter tiles: tap tiles to spell a word, then submit.
  tiles(el, g) {
    let order = g.tiles.map((_, i) => i); // display order (can be shuffled)
    let picked = [];                      // indexes into g.tiles, in spelling order
    const draw = () => {
      el.innerHTML = `
        <h2>${esc(g.title)}</h2>
        <div class="tword">${picked.length
          ? picked.map(i => `<span class="tile">${g.tiles[i].l}<sub>${g.tiles[i].v}</sub></span>`).join('')
          : '<span class="muted">Tap tiles below</span>'}</div>
        <div class="track">${order.map(i => `<button class="tile" data-i="${i}" ${picked.includes(i) ? 'disabled' : ''}>
          ${g.tiles[i].l}<sub>${g.tiles[i].v}</sub></button>`).join('')}</div>
        <div class="tools">
          <button class="size" id="tBack">&larr; Undo</button>
          <button class="size" id="tClear">Clear</button>
          <button class="size" id="tShuffle">Shuffle</button>
        </div>
        <button class="big" id="tSubmit" ${picked.length < 2 ? 'disabled' : ''}>Submit word</button>
        <p class="feedback">${esc(g.feedback)}</p>
        <p class="muted">${esc(g.best)}</p>`;
      el.querySelectorAll('.track .tile').forEach(b => { b.onclick = () => { picked.push(Number(b.dataset.i)); draw(); }; });
      document.getElementById('tBack').onclick = () => { picked.pop(); draw(); };
      document.getElementById('tClear').onclick = () => { picked = []; draw(); };
      document.getElementById('tShuffle').onclick = () => { order.sort(() => Math.random() - 0.5); draw(); };
      document.getElementById('tSubmit').onclick = () => {
        send(g.action, picked.map(i => g.tiles[i].l).join(''));
        picked = [];
        draw();
      };
    };
    draw();
  },

  board(el, g) {
    const rows = Math.max(...g.board.map(c => c.clues.length));
    let cells = g.board.map(c => `<div class="bhead">${esc(c.name)}</div>`).join('');
    for (let r = 0; r < rows; r++) {
      g.board.forEach((c, ci) => {
        const cl = c.clues[r];
        cells += cl ? `<button class="bcell" data-v="${ci}-${r}" ${cl.used ? 'disabled' : ''}>${cl.used ? '' : '$' + cl.value}</button>` : '<div></div>';
      });
    }
    el.innerHTML = `<h2>${esc(g.title)}</h2>
      <div class="pboard" style="grid-template-columns:repeat(${g.board.length},1fr)">${cells}</div>`;
    el.querySelectorAll('.bcell').forEach(b => {
      b.onclick = () => { el.querySelectorAll('.bcell').forEach(x => { x.disabled = true; }); send(g.action, b.dataset.v); };
    });
  },

  role(el, g) {
    el.innerHTML = `
      <h2>${esc(g.title)}</h2>
      <div class="secret ${g.imposter ? 'imp' : ''}" id="card">
        <div class="cover">Tap to see your word<br><small>(don't let others peek!)</small></div>
        <div class="revealed"><div class="word">${esc(g.secret)}</div><div class="sub">${esc(g.secretSub)}</div></div>
      </div>
      <p class="text">${esc(g.text)}</p>
      ${g.done ? `<p class="muted">${esc(g.done)}</p>` : `<button class="big" id="ready">${esc(g.button)}</button>`}`;
    const card = document.getElementById('card');
    card.onclick = () => card.classList.toggle('shown');
    const ready = document.getElementById('ready');
    if (ready) ready.onclick = () => { ready.disabled = true; send(g.action); };
  },

  draw(el, g) {
    const colors = ['#000000', '#e63946', '#1d72e8', '#2a9d3f', '#f4c20d', '#8d5a2b', '#9b5de5', '#ff8fab'];
    const sizes = [['S', 0.008], ['M', 0.018], ['L', 0.04]];
    el.innerHTML = `
      <h2>${esc(g.title)}</h2>
      <p class="muted">${esc(g.text)}</p>
      <div id="padSlot"></div>
      <div class="tools">
        ${colors.map(c => `<button class="swatch ${c === penColor ? 'on' : ''}" data-c="${c}" style="background:${c}"></button>`).join('')}
        <button class="swatch eraser ${penColor === '#ffffff' ? 'on' : ''}" data-c="#ffffff">Erase</button>
      </div>
      <div class="tools">
        ${sizes.map(([l, v]) => `<button class="size ${v === penSize ? 'on' : ''}" data-s="${v}">${l}</button>`).join('')}
        <button class="size" id="clearPad">Clear</button>
      </div>`;
    if (g.key !== padKey) { padKey = g.key; clearCanvas(padCtx); }
    document.getElementById('padSlot').appendChild(pad);
    el.querySelectorAll('.swatch').forEach(b => b.onclick = () => {
      penColor = b.dataset.c;
      el.querySelectorAll('.swatch').forEach(x => x.classList.toggle('on', x === b));
    });
    el.querySelectorAll('[data-s]').forEach(b => b.onclick = () => {
      penSize = Number(b.dataset.s);
      el.querySelectorAll('[data-s]').forEach(x => x.classList.toggle('on', x === b));
    });
    document.getElementById('clearPad').onclick = () => { clearCanvas(padCtx); send('clear'); };
  },
};
