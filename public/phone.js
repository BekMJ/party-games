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
let tracePath = { key: null, path: [] }; // Word Grid: squares swiped so far
let boardState = { key: null }; // Word Builder: tiles placed this turn, before Play
let lastScreenKey = null;
let avatarResent = false;

function send(type, value) {
  socket.emit('action', { type, value });
  if (navigator.vibrate) navigator.vibrate(15);
}

// ---------- connect / join ----------
// Games whose "How to play" this phone has seen, so it isn't shown again.
const TUTORIALS_KEY = 'pg-tutorials';
const seenTutorials = () => { try { return JSON.parse(localStorage.getItem(TUTORIALS_KEY)) || []; } catch { return []; } };
function markTutorialSeen(gameId) {
  const list = seenTutorials();
  if (!list.includes(gameId)) localStorage.setItem(TUTORIALS_KEY, JSON.stringify([...list, gameId]));
}
socket.on('connect', () => {
  if (session) {
    socket.emit('rejoin', { ...session, tutorials: seenTutorials() }, (res) => {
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
  let joining = false;
  const join = () => {
    if (joining) return; // double tap / Enter + tap: only send one join
    joining = true;
    document.getElementById('joinBtn').disabled = true;
    const code = document.getElementById('code').value;
    const name = document.getElementById('name').value;
    localStorage.setItem('pg-name', name);
    // Bring along the avatar this phone drew before, if any.
    socket.emit('join', { code, name, avatar: localStorage.getItem(AVATAR_KEY), tutorials: seenTutorials() }, (res) => {
      if (res.error) return session ? null : showJoin(res.error);
      session = { code: res.code, playerId: res.playerId };
      localStorage.setItem(SESSION_KEY, JSON.stringify(session));
      // First time here: invite them to draw a face (they can skip).
      if (!res.audience && !localStorage.getItem(AVATAR_KEY) && !localStorage.getItem('pg-avatar-skipped')) openAvatarEditor();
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
// Draw & Guess streams every stroke to the TV live. Drawing Telephone doesn't: the
// finished picture is sent once with the Done button.
let padStreams = true;

function padPos(e) {
  const r = pad.getBoundingClientRect();
  return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]
    .map(v => Math.min(1, Math.max(0, Math.round(v * 1000) / 1000)));
}
function segment(a, b) {
  const s = [a[0], a[1], b[0], b[1], penColor, penSize];
  drawStroke(padCtx, s);
  if (padStreams) socket.emit('action', { type: 'stroke', value: s });
}

// A canvas as a compact JPEG data URL (shrunk to `size` pixels square).
function snapshot(canvas, size, quality = 0.75) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(canvas, 0, 0, size, size);
  return c.toDataURL('image/jpeg', quality);
}

// ---------- avatar editor (an overlay outside #app, so state updates don't close it) ----------
const AVATAR_KEY = 'pg-avatar';
function openAvatarEditor() {
  if (document.getElementById('avatarEditor')) return;
  const wrap = document.createElement('div');
  wrap.id = 'avatarEditor';
  wrap.className = 'overlay';
  wrap.innerHTML = `
    <div class="overlaycard">
      <h2>Draw your face!</h2>
      <p class="muted">It shows next to your name on the TV.</p>
      <div id="avSlot"></div>
      <div class="tools">
        ${['#000000', '#e63946', '#1d72e8', '#2a9d3f', '#f4c20d', '#8d5a2b', '#ff8fab', '#ffffff']
          .map(c => `<button class="swatch" data-c="${c}" style="background:${c}"></button>`).join('')}
      </div>
      <div class="tools">
        <button class="size" id="avClear">Clear</button>
        <button class="size" id="avSkip">Skip</button>
        <button class="big" id="avSave">Save</button>
      </div>
    </div>`;
  document.body.appendChild(wrap);
  const cv = document.createElement('canvas');
  cv.width = cv.height = 300;
  cv.className = 'pad avatarpad';
  const ctx = cv.getContext('2d');
  clearCanvas(ctx);
  const old = localStorage.getItem(AVATAR_KEY);
  if (old) { const img = new Image(); img.onload = () => ctx.drawImage(img, 0, 0, 300, 300); img.src = old; }
  wrap.querySelector('#avSlot').appendChild(cv);
  let color = '#000000', down = false, last = null;
  const pos = (e) => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };
  cv.onpointerdown = (e) => { e.preventDefault(); cv.setPointerCapture(e.pointerId); down = true; last = pos(e); drawStroke(ctx, [...last, ...last, color, 0.03]); };
  cv.onpointermove = (e) => { if (!down) return; const p = pos(e); drawStroke(ctx, [...last, ...p, color, 0.03]); last = p; };
  cv.onpointerup = cv.onpointercancel = () => { down = false; };
  wrap.querySelectorAll('.swatch').forEach(b => b.onclick = () => {
    color = b.dataset.c;
    wrap.querySelectorAll('.swatch').forEach(x => x.classList.toggle('on', x === b));
  });
  wrap.querySelector('.swatch').classList.add('on');
  wrap.querySelector('#avClear').onclick = () => clearCanvas(ctx);
  wrap.querySelector('#avSkip').onclick = () => { localStorage.setItem('pg-avatar-skipped', '1'); wrap.remove(); };
  wrap.querySelector('#avSave').onclick = () => {
    const url = snapshot(cv, 160, 0.8);
    localStorage.setItem(AVATAR_KEY, url);
    socket.emit('avatar', url);
    wrap.remove();
    lastRenderKey = null; // redraw the header with the new face
  };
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
  const key = JSON.stringify([s.me, s.isVip, g, s.vipControls]);
  if (key === lastRenderKey) return; // nothing changed (except the timer)
  lastRenderKey = key;
  if (g.screen !== 'draw') padKey = null; // next drawing starts on a blank pad
  if (g.screen !== 'trace') tracePath = { key: null, path: [] };
  if (g.screen !== 'wordboard') boardState = { key: null };

  // keep whatever the player was typing
  const oldInput = document.getElementById('guess');
  const keepText = oldInput && oldInput.dataset.key === g.key ? oldInput.value : '';
  const hadFocus = oldInput && document.activeElement === oldInput;

  const myFace = localStorage.getItem(AVATAR_KEY);
  app.innerHTML = `
    <header style="--c:${s.me.color}">
      ${s.me.audience ? '<span>👀</span>'
        : `<button class="facebtn" id="face" title="Draw your face">${myFace ? `<img src="${esc(myFace)}" alt="">` : '<span class="dot"></span>'}</button>`}
      <b>${esc(s.me.name)}</b>${s.isVip ? ' <span class="vip">VIP</span>' : ''}
      <span class="score">${s.me.audience ? 'Audience' : `${s.me.score} pts`}</span>
      <span class="timer hidden"></span>
      <button id="leave" class="link">Leave</button>
    </header>
    <main class="screen" id="screen"></main>
    ${s.vipControls ? `<nav class="vipbar"><span class="vip">VIP</span>${s.vipControls.map((c, i) =>
      `<button class="${c.type === 'endGame' ? 'link' : 'size primary'}" data-i="${i}">${esc(c.label)}</button>`).join('')}</nav>` : ''}`;
  // VIP controls: the same buttons the TV has, so nobody has to walk over to the PC.
  app.querySelectorAll('.vipbar button').forEach(b => {
    const c = s.vipControls[b.dataset.i];
    b.onclick = () => { if (!c.confirm || confirm(c.confirm)) { b.disabled = true; send('hostControl', c.type); } };
  });
  const faceBtn = document.getElementById('face');
  if (faceBtn) faceBtn.onclick = openAvatarEditor;
  // This room lost our avatar (e.g. the server restarted)? Send the saved one again.
  if (!s.me.audience && myFace && s.me.hasAvatar === false && !avatarResent) { avatarResent = true; socket.emit('avatar', myFace); }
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
  // "How to play": numbered steps, then Got it / Start now.
  tutorial(el, g) {
    markTutorialSeen(g.gameId);
    el.innerHTML = `
      <h2>${esc(g.title)}</h2>
      <ol class="howto">${g.steps.map(x => `<li>${esc(x)}</li>`).join('')}</ol>
      ${g.text ? `<p class="muted">${esc(g.text)}</p>` : ''}
      <div class="multibar">${(g.buttons || []).map((b, i) => `<button class="${b.primary ? 'big' : 'size'}" data-b="${i}">${esc(b.label)}</button>`).join('')}</div>`;
    el.querySelectorAll('[data-b]').forEach(btn => {
      btn.onclick = () => { btn.disabled = true; send(g.buttons[btn.dataset.b].action); };
    });
  },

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
      ${'image' in g ? (g.image ? `<img class="guessimg" src="${esc(g.image)}" alt="">`
        : '<p class="muted">They ran out of time, so there\'s no drawing. Make something up!</p>') : ''}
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

  // Word Grid: swipe across touching letters to spell a word; letting go sends it.
  // Tapping works too: tap letters one by one, then Send.
  trace(el, g) {
    if (tracePath.key !== g.key) tracePath = { key: g.key, path: [] };
    const size = g.grid.length;
    const cells = g.grid.flat();
    const touching = (a, b) => a !== b && Math.abs(Math.floor(a / size) - Math.floor(b / size)) <= 1 && Math.abs(a % size - b % size) <= 1;
    el.innerHTML = `
      <h2>${esc(g.title)}</h2>
      <div class="tword traceword" id="tw"></div>
      <div class="lgrid trace" id="tg" style="grid-template-columns:repeat(${size},1fr)">
        ${cells.map((c, i) => `<div data-i="${i}">${esc(c)}</div>`).join('')}
      </div>
      <div class="tools">
        <button class="size" id="trClear">Clear</button>
        <button class="big" id="trSend">Send</button>
      </div>
      <p class="feedback">${esc(g.feedback)}</p>
      <p class="muted">${g.list.length} word${g.list.length === 1 ? '' : 's'}${g.list.length ? ': ' + esc(g.list.join(', ')) : ''}</p>`;
    const gridEl = document.getElementById('tg');
    const cellEls = [...gridEl.children];
    const path = tracePath.path;
    const show = () => {
      cellEls.forEach((c, i) => {
        c.classList.toggle('on', path.includes(i));
        c.classList.toggle('last', path[path.length - 1] === i);
      });
      document.getElementById('tw').textContent = path.map(i => cells[i]).join('') || ' ';
      document.getElementById('trSend').disabled = path.length < 3;
    };
    const submit = () => {
      if (path.length >= 3) send(g.action, [...path]);
      path.length = 0;
      show();
    };
    // Which square is under the finger? Only counts near a square's middle, so a
    // diagonal swipe doesn't clip the squares beside it.
    const cellAt = (x, y) => {
      for (let i = 0; i < cellEls.length; i++) {
        const r = cellEls[i].getBoundingClientRect();
        const dx = x - (r.left + r.width / 2), dy = y - (r.top + r.height / 2);
        if (Math.hypot(dx, dy) < r.width * 0.42) return i;
      }
      return -1;
    };
    // Add a square to the path; going back onto the previous square undoes the last one.
    const step = (i) => {
      if (i < 0) return false;
      const last = path[path.length - 1];
      if (i === last) return false;
      if (path.length >= 2 && i === path[path.length - 2]) { path.pop(); return true; }
      if (path.includes(i)) return false;
      if (path.length && !touching(last, i)) return false;
      path.push(i);
      if (navigator.vibrate) navigator.vibrate(8);
      return true;
    };
    let down = false, moved = false;
    gridEl.onpointerdown = (e) => {
      e.preventDefault();
      const i = cellAt(e.clientX, e.clientY);
      if (i < 0) return;
      gridEl.setPointerCapture(e.pointerId);
      down = true;
      moved = false;
      const last = path[path.length - 1];
      if (path.length && i === last) { submit(); down = false; return; } // tap the last letter again = send
      if (path.length && !touching(last, i)) path.length = 0;            // a fresh start somewhere else
      step(i);
      show();
    };
    gridEl.onpointermove = (e) => {
      if (!down) return;
      e.preventDefault();
      if (step(cellAt(e.clientX, e.clientY))) { moved = true; show(); }
    };
    gridEl.onpointerup = gridEl.onpointercancel = () => {
      if (!down) return;
      down = false;
      if (moved) submit(); // a swipe: send it straight away
    };
    document.getElementById('trClear').onclick = () => { path.length = 0; show(); };
    document.getElementById('trSend').onclick = submit;
    show();
  },

  // Word Builder: the shared board plus your own tiles. On your turn, tap a tile
  // then a square to place it (tap a placed tile to take it back), then Play.
  wordboard(el, g) {
    if (boardState.key !== g.key || boardState.rackLen !== g.rack.length) {
      boardState = { key: g.key, rackLen: g.rack.length, order: g.rack.map((_, i) => i), placed: [], sel: null };
    }
    const st = boardState;
    let drawn = false;
    const draw = () => {
      if (drawn) el.classList.remove('enter'); // a tap redraws: don't replay the entrance animation
      drawn = true;
      const placedAt = (r, c) => st.placed.find(p => p.r === r && p.c === c);
      const cells = g.board.map((row, r) => row.map((x, c) => {
        const p = placedAt(r, c);
        if (p) return `<button class="wbc tile new" data-r="${r}" data-c="${c}">${g.rack[p.i].l}<sub>${g.rack[p.i].v}</sub></button>`;
        if (x.l) return `<div class="wbc tile">${x.l}<sub>${x.v}</sub></div>`;
        return `<button class="wbc ${x.b ? 'b' + x.b.replace('★', 'S') : ''}" data-r="${r}" data-c="${c}" ${g.myTurn ? '' : 'disabled'}>${x.b || ''}</button>`;
      }).join('')).join('');
      el.innerHTML = `
        <h2>${esc(g.title)}</h2>
        <div class="wboard phoneboard" style="grid-template-columns:repeat(${g.board.length},1fr)">${cells}</div>
        <div class="track rack">${st.order.map(i => {
          const used = st.placed.some(p => p.i === i);
          return `<button class="tile ${st.sel === i ? 'sel' : ''}" data-i="${i}" ${used ? 'disabled' : ''}>${g.rack[i].l}<sub>${g.rack[i].v}</sub></button>`;
        }).join('')}</div>
        <p class="feedback">${esc(g.feedback || '')}</p>
        ${g.myTurn ? `
          <button class="big" id="wbPlay" ${st.placed.length ? '' : 'disabled'}>Play word</button>
          <div class="tools">
            <button class="size" id="wbBack">Take back</button>
            <button class="size" id="wbShuffle">Shuffle</button>
            <button class="size" id="wbSwap" ${g.canSwap ? '' : 'disabled'}>Swap all</button>
            <button class="size" id="wbPass">Pass</button>
          </div>` : `<div class="tools"><button class="size" id="wbShuffle">Shuffle</button></div>`}
        <p class="muted">${esc(g.text)}</p>`;
      el.querySelectorAll('.rack .tile').forEach(b => {
        b.onclick = () => { const i = Number(b.dataset.i); st.sel = st.sel === i ? null : i; draw(); };
      });
      el.querySelectorAll('.wbc[data-r]').forEach(b => {
        b.onclick = () => {
          const r = Number(b.dataset.r), c = Number(b.dataset.c);
          const p = placedAt(r, c);
          if (p) { st.placed = st.placed.filter(x => x !== p); st.sel = null; return draw(); } // take it back
          // No tile chosen? Use the first one that isn't on the board yet.
          const i = st.sel !== null ? st.sel : st.order.find(k => !st.placed.some(x => x.i === k));
          if (i === undefined) return;
          st.placed.push({ r, c, i });
          st.sel = null;
          draw();
        };
      });
      const on = (id, fn) => { const b = document.getElementById(id); if (b) b.onclick = fn; };
      on('wbShuffle', () => { st.order.sort(() => Math.random() - 0.5); draw(); });
      on('wbBack', () => { st.placed = []; st.sel = null; draw(); });
      on('wbPlay', () => send('play', st.placed));
      on('wbSwap', () => { if (confirm('Swap all your tiles for new ones? This ends your turn.')) send('swap'); });
      on('wbPass', () => { if (confirm('Pass this turn?')) send('pass'); });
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
      </div>
      ${g.submit ? `<button class="big" id="padDone">${esc(g.button || 'Done')}</button>` : ''}`;
    padStreams = !g.submit;
    if (g.key !== padKey) { padKey = g.key; clearCanvas(padCtx); }
    document.getElementById('padSlot').appendChild(pad);
    if (g.submit) {
      document.getElementById('padDone').onclick = (e) => {
        e.target.disabled = true;
        send(g.action, snapshot(pad, 400, 0.7)); // ~20-40 KB
      };
    }
    el.querySelectorAll('.swatch').forEach(b => b.onclick = () => {
      penColor = b.dataset.c;
      el.querySelectorAll('.swatch').forEach(x => x.classList.toggle('on', x === b));
    });
    el.querySelectorAll('[data-s]').forEach(b => b.onclick = () => {
      penSize = Number(b.dataset.s);
      el.querySelectorAll('[data-s]').forEach(x => x.classList.toggle('on', x === b));
    });
    document.getElementById('clearPad').onclick = () => { clearCanvas(padCtx); if (padStreams) send('clear'); };
  },

  // Game settings: one row of choices per setting, plus Back / Start.
  settings(el, g) {
    el.innerHTML = `
      <h2>${esc(g.title)}</h2>
      ${g.text ? `<p class="text">${esc(g.text)}</p>` : ''}
      ${g.rows.map((r, ri) => `<div class="setrow"><span>${esc(r.label)}</span>
        <div class="seg">${r.options.map((o, oi) => `<button class="opt ${o.on ? 'on' : ''}" data-r="${ri}" data-o="${oi}">${esc(o.label)}</button>`).join('')}</div></div>`).join('')}
      <div class="multibar">
        ${(g.buttons || []).map((b, i) => `<button class="${b.primary ? 'big' : 'size'}" data-b="${i}">${esc(b.label)}</button>`).join('')}
      </div>`;
    el.querySelectorAll('[data-r]').forEach(btn => {
      btn.onclick = () => {
        const row = g.rows[btn.dataset.r];
        send(g.action, { key: row.key, value: row.options[btn.dataset.o].value });
      };
    });
    el.querySelectorAll('[data-b]').forEach(btn => {
      btn.onclick = () => { btn.disabled = true; send(g.buttons[btn.dataset.b].action); };
    });
  },

  // Pick a bet from 0 to max with a slider and quick buttons.
  wager(el, g) {
    const max = Math.max(0, g.max);
    el.innerHTML = `
      <h2>${esc(g.title)}</h2>
      ${g.text ? `<p class="text">${esc(g.text)}</p>` : ''}
      <div class="wagerval">$<span id="wv">${Math.min(g.start || 0, max)}</span></div>
      <input type="range" id="wr" min="0" max="${max}" step="1" value="${Math.min(g.start || 0, max)}">
      <div class="tools">
        <button class="size" data-f="0">$0</button>
        <button class="size" data-f="0.5">Half</button>
        <button class="size" data-f="1">All in</button>
      </div>
      <button class="big" id="wsend">Lock in bet</button>`;
    const range = document.getElementById('wr');
    const out = document.getElementById('wv');
    range.oninput = () => { out.textContent = range.value; };
    el.querySelectorAll('[data-f]').forEach(b => b.onclick = () => {
      range.value = Math.round(max * Number(b.dataset.f));
      out.textContent = range.value;
    });
    document.getElementById('wsend').onclick = (e) => {
      e.target.disabled = true;
      send(g.action, Number(range.value));
    };
  },
};
