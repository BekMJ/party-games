// TV / host screen.
const socket = io();
const app = document.getElementById('app');
// The room code plus a secret key from the server: only this TV can take the room
// back after a reload (a phone that knows the code can't).
let roomCode = localStorage.getItem('pg-host-code');
let hostKey = localStorage.getItem('pg-host-key');

socket.on('connect', () => {
  socket.emit('host:create', { code: roomCode, key: hostKey }, (res) => {
    roomCode = res.code;
    hostKey = res.key;
    localStorage.setItem('pg-host-code', roomCode);
    localStorage.setItem('pg-host-key', hostKey);
  });
});
socket.on('state', render);

// ---------- full screen: this page is meant for the TV, not a browser window ----------
// Browsers only allow full screen after a click or key press, so the first one
// switches it on (play.cmd opens the page in kiosk mode, already full screen).
// F toggles it. The mouse pointer hides after a few seconds without moving.
// In the desktop app the window itself is full screen (F11 / Esc), so this is skipped.
const DESKTOP_APP = /Electron/.test(navigator.userAgent);
function goFullscreen() {
  if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
    document.documentElement.requestFullscreen().catch(() => {});
  }
}
let fullscreenTried = false;
if (!DESKTOP_APP) ['pointerdown', 'keydown'].forEach(ev => window.addEventListener(ev, (e) => {
  if (e.type === 'keydown' && (e.key === 'f' || e.key === 'F') && !e.target.closest('input, textarea')) {
    if (document.fullscreenElement) document.exitFullscreen(); else goFullscreen();
    fullscreenTried = true;
    return;
  }
  if (!fullscreenTried) { fullscreenTried = true; goFullscreen(); }
}));
let cursorTimer = null;
window.addEventListener('mousemove', () => {
  document.body.classList.remove('nocursor');
  clearTimeout(cursorTimer);
  cursorTimer = setTimeout(() => document.body.classList.add('nocursor'), 3000);
});

function hostSend(type, value) {
  socket.emit('host:action', { type, value });
}

// ---------- live drawing canvas (kept alive between re-renders) ----------
const tvCanvas = document.createElement('canvas');
tvCanvas.width = tvCanvas.height = 800;
tvCanvas.className = 'tv-canvas';
const tvCtx = tvCanvas.getContext('2d');
clearCanvas(tvCtx);
let strokes = [], strokesTurn = null;

socket.on('stroke', (s) => { strokes.push(s); drawStroke(tvCtx, s); });
socket.on('clear', () => { strokes = []; clearCanvas(tvCtx); });
// Whole picture, sent only when this screen (re)connects or asks for it.
socket.on('strokes', ({ turn, strokes: all }) => {
  strokesTurn = turn;
  strokes = all.slice();
  clearCanvas(tvCtx);
  strokes.forEach(s => drawStroke(tvCtx, s));
});

let lastSyncAsk = 0;
function syncStrokes(g) {
  if (g.turn !== strokesTurn) { strokesTurn = g.turn; strokes = []; clearCanvas(tvCtx); }
  // Missed some strokes (e.g. a network hiccup)? Ask for the full picture, at most every 2s.
  if (g.strokeCount !== strokes.length && Date.now() - lastSyncAsk > 2000) {
    lastSyncAsk = Date.now();
    hostSend('syncStrokes');
  }
}

// ---------- avatars (players can draw their own) ----------
let avatars = {}; // playerId -> data URL
socket.on('avatars', (map) => { avatars = map || {}; if (lastState) render(lastState); });

// ---------- rendering ----------
let lastScreenKey = null;
let lastState = null;
const knownPlayers = new Set();

function render(s) {
  const fresh = s !== lastState; // false when re-rendering for new avatars
  lastState = s;
  setTimer(s.tutorial ? s.tutorial.timeLeft : s.game ? s.game.timeLeft : 0);
  if (fresh) Sound.onState(s); // sound.js: plays effects for whatever just changed
  const g = s.game;
  const key = g ? [s.gameId, g.phase, g.round, g.num, g.turn, g.step, g.clue && g.clue.q].join('|')
    : s.tutorial ? 'tutorial' : s.setup ? 'setup' : 'lobby';
  if (s.tutorial) renderTutorial(s);
  else if (g) renderGame(s);
  else if (s.setup) renderSetup(s);
  else renderLobby(s);
  // play the entrance animation only when the screen actually changes
  if (key !== lastScreenKey) {
    const target = document.getElementById('main') || app.querySelector('.lobby');
    if (target) target.classList.add('enter');
    lastScreenKey = key;
  }
  s.players.forEach(p => knownPlayers.add(p.id));
  tick();
}

// The player's drawn face if they made one, otherwise their initial.
function face(p, cls = 'avatar') {
  return avatars[p.id]
    ? `<img class="${cls} drawn" src="${esc(avatars[p.id])}" alt="">`
    : `<div class="${cls}">${esc(([...p.name][0] || '?').toUpperCase())}</div>`;
}

function avatar(p, extra = '') {
  const isNew = !knownPlayers.has(p.id);
  return `<div class="pl ${p.connected ? '' : 'off'} ${isNew ? 'new' : ''}" style="--c:${p.color}">
    ${face(p)}
    <div class="pname">${esc(p.name)}${extra}</div>
  </div>`;
}

const audienceNote = (s) => s.audienceCount ? `<span class="audience">👀 ${s.audienceCount} in the audience</span>` : '';

// "How to play", shown before a game that someone here hasn't played yet.
function renderTutorial(s) {
  const t = s.tutorial;
  app.innerHTML = `
    <div class="lobby">
      <div class="center setup tutorial" id="main">
        <div class="icon big">${t.icon || '🎲'}</div>
        <h1>How to play ${esc(t.name)}</h1>
        <ol class="howto">${t.steps.map(x => `<li>${esc(x)}</li>`).join('')}</ol>
        <p class="status">${t.ready} / ${t.total} ready. Tap <b>Got it</b> on your phone! <span class="timer"></span></p>
        <button class="big" id="tutorialStart">Start now ▶</button>
      </div>
    </div>`;
  document.getElementById('tutorialStart').onclick = () => hostSend('tutorialStart');
}

// Game settings chosen before a game starts (VIP's phone or here).
function renderSetup(s) {
  const st = s.setup;
  const vip = s.players.find(p => p.id === s.vipId);
  app.innerHTML = `
    <div class="lobby">
      <div class="center setup">
        <div class="icon big">${st.icon || '🎲'}</div>
        <h1>${esc(st.name)}</h1>
        <p class="muted">${vip ? `${esc(vip.name)} (VIP) is choosing on their phone, or click here.` : 'Choose the settings.'}</p>
        ${st.rows.map(r => `<div class="setrow"><span>${esc(r.label)}</span>
          <div class="seg">${r.options.map(o => `<button class="catchip ${o.on ? 'on' : ''}"
            data-key="${esc(r.key)}" data-v='${esc(JSON.stringify(o.value))}'>${esc(o.label)}</button>`).join('')}</div></div>`).join('')}
        <div class="setbtns">
          <button class="size" id="cancelSetup">← Back</button>
          <button class="big" id="confirmSetup">Start ▶</button>
        </div>
      </div>
    </div>`;
  app.querySelectorAll('[data-key]').forEach(b => {
    b.onclick = () => hostSend('setSetting', { key: b.dataset.key, value: JSON.parse(b.dataset.v) });
  });
  document.getElementById('cancelSetup').onclick = () => hostSend('cancelSetup');
  document.getElementById('confirmSetup').onclick = () => hostSend('confirmSetup');
}

function renderLobby(s) {
  const vip = s.players.find(p => p.id === s.vipId);
  const connected = s.players.filter(p => p.connected).length;
  app.innerHTML = `
    <div class="lobby">
      <div class="joinrow">
        ${s.qr ? `<div class="qr">${s.qr}<div>Scan to join</div></div>` : ''}
        <div class="joininfo">
          <div>Scan the code, or on your phone go to</div>
          <div class="url">${esc(s.joinUrl)}</div>
          <div>and enter the room code</div>
          <div class="code">${esc(s.code)}</div>
        </div>
      </div>
      <div class="players">
        ${s.players.length ? s.players.map(p => avatar(p, p.id === s.vipId ? ' <span class="vip">VIP</span>' : '')).join('')
          : '<p class="muted">Waiting for players to join...</p>'}
      </div>
      <div class="games">
        ${s.games.map(g => `
          <button class="gamecard" data-id="${g.id}" ${connected < g.minPlayers ? 'disabled' : ''}>
            <div class="icon">${g.icon || '🎲'}</div>
            <h3>${esc(g.name)}</h3>
            <p>${esc(g.desc)}</p>
            <small>${g.minPlayers}+ player${g.minPlayers > 1 ? 's' : ''}</small>
          </button>`).join('')}
      </div>
      <p class="muted">${vip ? `${esc(vip.name)} (VIP) can pick a game on their phone, or click one here.` : ''}
        ${audienceNote(s)}
        <button class="link" id="newRoom">Start a new room</button></p>
    </div>`;
  app.querySelectorAll('.gamecard').forEach(b => { b.onclick = () => hostSend('startGame', b.dataset.id); });
  document.getElementById('newRoom').onclick = () => {
    if (!confirm('Start a brand new room? Everyone will need to re-join.')) return;
    localStorage.removeItem('pg-host-code');
    localStorage.removeItem('pg-host-key');
    location.reload();
  };
}

function renderGame(s) {
  const g = s.game;
  const game = s.games.find(x => x.id === s.gameId) || {};
  const ranked = [...s.players].sort((a, b) => b.score - a.score);
  app.innerHTML = `
    <div class="topbar">
      <span>Join: <b>${esc(s.joinUrl)}</b> &nbsp; Code: <b>${esc(s.code)}</b></span>
      <span class="gtitle">${game.icon || ''} <span class="gt">${esc(game.name || '')}</span></span>
      <span>${audienceNote(s)} <button class="link" id="endGame">End game</button></span>
    </div>
    <div class="gamewrap">
      <section class="main" id="main"></section>
      <aside class="scores">
        ${ranked.map((p, i) => `<div class="srow ${p.connected ? '' : 'off'}" style="--c:${p.color}">
          <span class="rank">${i + 1}</span>${avatars[p.id] ? face(p, 'mini') : '<span class="dot"></span>'}<span class="sname">${esc(p.name)}</span><span class="spts">${p.score}</span></div>`).join('')}
        ${s.qr ? `<div class="qr small">${s.qr}<div>Scan to join</div></div>` : ''}
      </aside>
    </div>`;
  document.getElementById('endGame').onclick = () => { if (confirm('End this game?')) hostSend('endGame'); };
  const main = document.getElementById('main');

  if (g.phase === 'over') return renderOver(main, ranked);
  const fn = HOST_SCREENS[g.type];
  if (fn) fn(main, g, s);
}

function renderOver(main, ranked) {
  main.innerHTML = `
    <div class="center">
      <h1>Game over!</h1>
      <ol class="final">
        ${ranked.map((p, i) => `<li style="--c:${p.color}" class="${i === 0 ? 'winner' : ''}">
          <span>${avatars[p.id] ? face(p, 'mini') : ''}${esc(p.name)}</span><b>${p.score}</b></li>`).join('')}
      </ol>
      <p class="muted">Back to the lobby in <span class="timer"></span>s</p>
      <button class="big" id="againBtn">🔁 Play again</button>
      <button class="size" id="lobbyBtn">Back to lobby</button>
    </div>`;
  document.getElementById('againBtn').onclick = () => hostSend('playAgain');
  document.getElementById('lobbyBtn').onclick = () => hostSend('endGame');
}

function nextButton(main) {
  const b = document.getElementById('nextBtn');
  if (b) b.onclick = () => hostSend('next');
}

// Final Jeopardy: secret bets, one clue, everyone answers at once.
function jeopardyFinal(main, g) {
  const f = g.final;
  const head = `<h1 class="dd">🏁 FINAL JEOPARDY</h1><p class="status">Category: <b>${esc(f.category)}</b></p>`;
  if (g.phase === 'finalWager') {
    main.innerHTML = `<div class="center">${head}
      <p>Bet any part of your score on your phone. Nobody else sees it.</p>
      <p class="muted">${f.wagered} / ${f.total} bets in <span class="timer"></span></p></div>`;
  } else if (g.phase === 'finalAnswer') {
    main.innerHTML = `<div class="center">${head}
      <div class="cluecard"><div class="q">${esc(f.q)}</div></div>
      <p>Type your answer on your phone.</p>
      <p class="muted">${f.answered} / ${f.total} answered <span class="timer"></span></p></div>`;
  } else if (g.phase === 'finalJudge') {
    main.innerHTML = `<div class="center">${head}
      <div class="cluecard"><div class="q">${esc(f.q)}</div></div>
      <p class="status">⚖️ <b>${esc(f.judge)}</b> is checking everyone's answers... <span class="timer"></span></p></div>`;
  } else {
    main.innerHTML = `<div class="center">${head}
      <div class="cluecard"><div class="q">${esc(f.q)}</div></div>
      <p class="answer">${esc(f.answer)}</p>
      <div class="votes">${(f.results || []).map(r => `<div class="vrow ${r.right ? '' : 'wrongans'}">
        <span>${esc(r.name)}: <b>${esc(r.answer)}</b></span><b>${r.right ? '+' : '-'}$${r.wager}</b></div>`).join('')}</div>
      <button class="big" id="nextBtn">See final scores</button> <span class="timer"></span></div>`;
    nextButton(main);
  }
}

// The prompt with its blank drawn as a line.
const blank = (q) => esc(q).replace('____', '<span class="blank">______</span>');

// One telephone entry: a drawing or a line of text.
function telEntry(kind, content) {
  if (content === null) return '<div class="telbox muted">(ran out of time)</div>';
  return kind === 'draw'
    ? `<img class="telimg" src="${esc(content)}" alt="">`
    : `<div class="telbox">“${esc(content)}”</div>`;
}

const HOST_SCREENS = {
  telephone(main, g) {
    if (g.phase === 'draw' || g.phase === 'write') {
      main.innerHTML = `<div class="center">
        <p class="muted">Step ${g.step + 1} of ${g.steps}</p>
        <h1>${g.phase === 'draw' ? '✏️ Everyone is drawing...' : '🤔 What are those drawings?'}</h1>
        <p class="status">${g.phase === 'draw' ? 'Draw the phrase on your phone, then tap Done.' : 'Describe the drawing on your phone in a few words.'}</p>
        <div class="timer bigtimer"></div>
        <p class="muted">${g.done} / ${g.players} done</p></div>`;
      return;
    }
    if (g.phase === 'reveal') {
      const r = g.reveal;
      const verb = r.kind === 'draw' ? 'drew' : r.kind === 'write' ? 'guessed' : '';
      main.innerHTML = `<div class="center">
        <p class="muted">Chain ${r.chainNum} of ${r.chainTotal} · started with <b>“${esc(r.prompt)}”</b></p>
        ${r.entryNum === 0
          ? `<h1>It all started with...</h1><div class="telbox big">“${esc(r.prompt)}”</div>`
          : `<div class="telpair">
              <div class="telprev">${telEntry(r.prev.kind, r.prev.content)}</div>
              <div class="telarrow">→</div>
              <div><p class="status"><b>${esc(r.author)}</b> ${verb}:</p>${telEntry(r.kind, r.content)}</div>
            </div>`}
        <p class="muted">${r.likes ? `❤️ ${r.likes}` : ''} &nbsp; Step ${r.entryNum} of ${r.entryTotal}</p>
        <button class="big" id="nextBtn">Next ▶</button></div>`;
      nextButton(main);
    }
  },

  bluff(main, g, s) {
    const head = `<p class="muted">Round ${g.num} of ${g.total}</p><h1 class="prompt">${blank(g.prompt)}</h1>`;
    if (g.phase === 'write') {
      main.innerHTML = `<div class="center">${head}
        <p class="status">Write a <b>fake</b> answer on your phone that sounds real!</p>
        <div class="timer bigtimer"></div>
        <p class="muted">${g.written} / ${g.players} written</p></div>`;
    } else if (g.phase === 'vote') {
      main.innerHTML = `<div class="center">${head}
        <p class="status">Which one is <b>true</b>? Vote on your phone. <span class="timer"></span></p>
        <div class="choices bluffopts">${g.options.map(o => `<div class="choice">${esc(o)}</div>`).join('')}</div>
        <p class="muted">${g.voted} / ${g.players} voted${s.audienceCount ? ` · 👀 ${g.audienceVoted} audience` : ''}</p></div>`;
    } else if (g.phase === 'reveal') {
      main.innerHTML = `<div class="center">${head}
        <div class="votes">${g.results.map(r => `<div class="vrow ${r.truth ? 'truth' : ''}">
          <span><b>${esc(r.text)}</b> ${r.truth ? '<span class="badge">TRUE</span>' : `<small class="muted">fake by ${esc(r.authors.join(' & '))}</small>`}</span>
          <span>${r.pickers.length ? `${r.truth ? 'found by' : 'fooled'} ${esc(r.pickers.join(', '))}` : '<span class="muted">no votes</span>'}
            ${r.audience ? ` · 👀 ${r.audience}` : ''}</span></div>`).join('')}</div>
        <button class="big" id="nextBtn">Next</button> <span class="timer"></span></div>`;
      nextButton(main);
    }
  },

  wordgrid(main, g) {
    const grid = `<div class="tvgrid">${g.grid.map(r => r.map(c => `<div>${esc(c)}</div>`).join('')).join('')}</div>`;
    if (g.phase === 'play') {
      main.innerHTML = `<div class="split">
        ${grid}
        <div class="center side">
          <p class="muted">Round ${g.round} of ${g.rounds}</p>
          <h2>Find words on your phone!</h2>
          <p>Chain letters that touch (diagonals too), 3+ letters.<br>Only words <b>nobody else</b> finds score.</p>
          <div class="timer bigtimer"></div>
          <div class="counts">${g.counts.map(c => `<div>${esc(c.name)}: <b>${c.n}</b> words</div>`).join('')}</div>
        </div></div>`;
      return;
    }
    main.innerHTML = `<div class="split">
      ${grid}
      <div class="side">
        <h2>Round ${g.round} results</h2>
        ${g.results.map(r => `<div class="result"><div class="rhead"><b>${esc(r.name)}</b><span>+${r.pts}</span></div>
          <div class="words">${r.words.map(w => `<span class="${w.unique ? 'uniq' : 'dup'}">${esc(w.w)}</span>`).join(' ') || '<span class="muted">no words</span>'}</div></div>`).join('')}
        <p class="muted">Crossed-out words were found by more than one player.<br>
          There were ${g.missed.total} words in the grid, the longest were: <b>${g.missed.longest.map(esc).join(', ')}</b></p>
        <button class="big" id="nextBtn">Next</button> <span class="timer"></span>
      </div></div>`;
    nextButton(main);
  },

  wordbuilder(main, g) {
    const tiles = `<div class="track big">${g.tiles.map(t => `<span class="tile">${t.l}<sub>${t.v}</sub></span>`).join('')}</div>`;
    if (g.phase === 'play') {
      main.innerHTML = `<div class="center">
        <p class="muted">Round ${g.round} of ${g.rounds}</p>
        <h1>Build the best word from these tiles!</h1>
        ${tiles}
        <p>Rare letters score more. Use all 7 for a <b>+50</b> bonus.</p>
        <div class="timer bigtimer"></div>
        <p class="muted">${g.submitted} player${g.submitted === 1 ? ' has' : 's have'} a word</p></div>`;
      return;
    }
    main.innerHTML = `<div class="center">
      ${tiles}
      <div class="votes">${g.results.map(r => `<div class="vrow"><span>${esc(r.name)}: <b>${esc(r.word.toUpperCase()) || '—'}</b></span><b>${r.score}</b></div>`).join('')}</div>
      <p class="status">Best possible word: <b>${esc(g.best.word)}</b> (${g.best.score} points)</p>
      <button class="big" id="nextBtn">Next</button> <span class="timer"></span></div>`;
    nextButton(main);
  },

  deepcut(main, g) {
    if (g.phase === 'answer') {
      main.innerHTML = `<div class="center">
        <p class="muted">Question ${g.num} of ${g.total}</p>
        <h1 class="prompt">${esc(g.prompt)}</h1>
        <p class="status">Type the <b>rarest</b> correct answer you can think of!</p>
        <div class="timer bigtimer"></div>
        <p class="muted">${g.answered} / ${g.players} answered</p></div>`;
      return;
    }
    main.innerHTML = `<div class="center">
      <h2>${esc(g.prompt)}</h2>
      <div class="votes">${g.results.length ? g.results.map(r => `<div class="vrow ${r.valid ? '' : 'wrongans'}">
        <span>${esc(r.name)}: <b>${esc(r.text)}</b>${r.unique ? ' <span class="badge">only one!</span>' : ''}</span>
        <b>${r.valid ? '+' + r.pts : 'not on the list'}</b></div>`).join('') : '<p class="muted">Nobody answered.</p>'}</div>
      <p class="muted">Common answers: ${g.examples.common.map(esc).join(', ')}<br>
        Deep cuts: ${g.examples.rare.map(esc).join(', ')}</p>
      <button class="big" id="nextBtn">Next</button> <span class="timer"></span></div>`;
    nextButton(main);
  },

  jeopardy(main, g) {
    if (g.phase === 'setup') {
      const full = g.selectedCount >= g.maxCategories;
      main.innerHTML = `<div class="center">
        <h1>Pick up to ${g.maxCategories} categories</h1>
        <p class="status">${g.vip ? `${esc(g.vip)} (VIP) is choosing on their phone, or click here.` : 'Click to choose.'}
          <span class="timer"></span></p>
        <div class="catgrid">${g.categories.map(c => `<button class="catchip ${c.on ? 'on' : ''}" data-id="${esc(c.id)}"
          ${full && !c.on ? 'disabled' : ''}>${c.on ? '✓ ' : ''}${esc(c.name)}</button>`).join('')}</div>
        <p>${g.selectedCount} of ${g.maxCategories} picked</p>
        <button class="size" id="randomCats">🎲 Random</button>
        <button class="big" id="startBoard">${g.selectedCount ? 'Start game' : 'Start with random categories'}</button>
      </div>`;
      main.querySelectorAll('.catchip').forEach(b => { b.onclick = () => hostSend('toggleCat', b.dataset.id); });
      document.getElementById('randomCats').onclick = () => hostSend('randomCats');
      document.getElementById('startBoard').onclick = () => hostSend('startBoard');
      return;
    }
    if (g.phase === 'board') {
      const rows = Math.max(...g.board.map(c => c.clues.length));
      let cells = g.board.map(c => `<div class="jhead">${esc(c.name)}</div>`).join('');
      for (let r = 0; r < rows; r++) {
        g.board.forEach(c => {
          const cl = c.clues[r];
          cells += `<div class="jcell ${cl && cl.used ? 'used' : ''}">${cl && !cl.used ? '$' + cl.value : ''}</div>`;
        });
      }
      main.innerHTML = `
        <div class="jboard" style="grid-template-columns:repeat(${g.board.length},1fr)">${cells}</div>
        <p class="status">${esc(g.picker)} is picking a clue... <span class="timer"></span></p>`;
      return;
    }
    if (g.phase.startsWith('final')) return jeopardyFinal(main, g);
    const c = g.clue;
    if (g.phase === 'ddWager') {
      main.innerHTML = `<div class="center">
        <h1 class="dd">🎯 DAILY DOUBLE!</h1>
        <p class="status">${esc(c.category)}</p>
        <p>Only <b>${esc(g.picker)}</b> can answer. They're placing a bet... <span class="timer"></span></p></div>`;
      return;
    }
    let status = '';
    if (g.phase === 'clue') {
      const lw = g.lastWrong;
      status = `${lw ? `<p class="bad">${esc(lw.name)} ${lw.typed ? `said "${esc(lw.typed)}" — wrong!` : 'ran out of time!'}</p>` : ''}
        <p class="status">BUZZ IN on your phone! <span class="timer"></span></p>`;
    } else if (g.phase === 'answer') {
      status = `<p class="status"><b>${esc(g.buzzer)}</b> buzzed in and is typing... <span class="timer"></span></p>`;
    } else if (g.phase === 'judge' || g.phase === 'ddJudge') {
      const j = g.judging;
      status = `<p class="typed">${esc(j.player)} said: <b>"${esc(j.typed)}"</b></p>
        <p class="status">⚖️ <b>${esc(j.judge)}</b> is judging on their phone... <span class="timer"></span></p>`;
    } else if (g.phase === 'ddAnswer') {
      status = `<p class="status">🎯 <b>${esc(g.picker)}</b> bet <b>$${g.wager}</b> and is typing... <span class="timer"></span></p>`;
    } else if (g.phase === 'reveal') {
      const r = g.result;
      const line = r.dd
        ? (r.winner ? `🎯 <b>${esc(r.winner)}</b> won the Daily Double! +$${r.value}` : `🎯 <b>${esc(r.loser)}</b> missed the Daily Double. -$${r.value}`)
        : (r.winner ? `<b>${esc(r.winner)}</b> got it! +$${r.value}` : 'Nobody got it.');
      const said = r.typed ? `<p class="muted">They said "${esc(r.typed)}"</p>` : '';
      status = `<p class="answer">${esc(r.answer)}</p><p class="status">${line}</p>${said}`;
    }
    main.innerHTML = `
      <div class="cluecard">
        <div class="cat">${esc(c.category)} – ${g.phase === 'ddAnswer' || g.phase === 'ddJudge' ? 'Daily Double' : '$' + c.value}</div>
        <div class="q">${esc(c.q)}</div>
      </div>
      ${status}`;
  },

  drawing(main, g) {
    if (g.phase === 'choose') {
      main.innerHTML = `<div class="center"><h1>${esc(g.drawer)} is choosing a word...</h1>
        <p class="status">Get ready to guess on your phones! <span class="timer"></span></p></div>`;
      return;
    }
    main.innerHTML = `
      <div class="drawlayout">
        <div id="canvasSlot"></div>
        <div class="drawside">
          <h2>${esc(g.drawer)} is drawing</h2>
          <div class="hint">${g.word ? esc(g.word) : esc(g.hint)}</div>
          ${g.phase === 'reveal' ? '<p class="status">Time\'s up!</p>' : '<div class="timer bigtimer"></div>'}
          <p>${g.guessedCount} / ${g.guesserCount} guessed it</p>
          <ul class="feed">
            ${g.feed.map(f => f.correct
              ? `<li class="good">${esc(f.name)} guessed it!</li>`
              : `<li><b>${esc(f.name)}:</b> ${esc(f.text)}</li>`).join('')}
          </ul>
        </div>
      </div>`;
    syncStrokes(g);
    document.getElementById('canvasSlot').appendChild(tvCanvas);
  },

  imposter(main, g) {
    const head = `<p class="muted">Round ${g.round} of ${g.rounds} &middot; Category: <b>${esc(g.category)}</b></p>`;
    const votes = g.voteCounts ? `<div class="votes">${g.voteCounts.map(v =>
      `<div class="vrow ${v.isImposter ? 'imp' : ''}"><span>${esc(v.name)}</span><b>${v.votes} vote${v.votes === 1 ? '' : 's'}</b></div>`).join('')}</div>`
      + (g.audienceSuspect ? `<p class="muted">👀 The audience suspected <b>${esc(g.audienceSuspect.name)}</b>
        (${g.audienceSuspect.votes} of ${g.audienceSuspect.total}) ${g.audienceSuspect.right ? '✓' : '✗'}</p>` : '') : '';

    if (g.phase === 'clues') {
      main.innerHTML = `<div class="center">${head}
        <h1>Check your phone for the secret word</h1>
        <p class="status">Go around and say ONE word clue each, in this order:</p>
        <ol class="order">${g.order.map(n => `<li>${esc(n)}</li>`).join('')}</ol>
        <p>Ready to vote: ${g.readyCount} / ${g.total} &nbsp; <span class="timer"></span></p>
        <button class="big" id="forceVote">Start voting now</button></div>`;
      document.getElementById('forceVote').onclick = () => hostSend('forceVote');
    } else if (g.phase === 'vote') {
      main.innerHTML = `<div class="center">${head}
        <h1>Who is the imposter?</h1>
        <p class="status">Vote on your phones! ${g.votedCount} / ${g.total} voted &nbsp; <span class="timer"></span></p></div>`;
    } else if (g.phase === 'guess') {
      main.innerHTML = `<div class="center">${head}
        <h1><span class="bad">${esc(g.imposter)}</span> was the imposter!</h1>
        ${votes}
        <p class="status">But they can still steal points by guessing the word... <span class="timer"></span></p></div>`;
    } else if (g.phase === 'reveal') {
      main.innerHTML = `<div class="center">${head}
        <h1>The word was "${esc(g.word)}"</h1>
        <p class="status">${esc(g.outcome)}</p>
        ${votes}
        <button class="big" id="nextRound">Next</button> <span class="timer"></span></div>`;
      document.getElementById('nextRound').onclick = () => hostSend('next');
    }
  },
};
