// Sound effects for the TV screen. Every sound is synthesized with the Web Audio
// API, so there are no audio files to ship. host.js calls Sound.onState(state)
// with each new state; this file works out what just happened and plays a sound.
const Sound = (() => {
  let ctx = null;
  let master = null;
  let muted = localStorage.getItem('pg-sound') === 'off';

  // Browsers only allow audio after the page has been clicked or a key pressed,
  // so the audio context is created (or resumed) on the first gesture.
  function unlock() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.5;
      master.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume().then(updateButton);
    updateButton();
  }
  ['pointerdown', 'keydown'].forEach(ev => window.addEventListener(ev, unlock));

  const ready = () => ctx && ctx.state === 'running' && !muted;

  // One note: frequency in Hz, start offset and length in seconds.
  function tone(freq, at, dur, { type = 'sine', vol = 0.3, slideTo = null } = {}) {
    const t = ctx.currentTime + at;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(vol, t + 0.01); // quick attack, no click
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain).connect(master);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  const SOUNDS = {
    join: () => { tone(660, 0, 0.12); tone(990, 0.08, 0.16); },
    start: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.09, i === 3 ? 0.45 : 0.14, { type: 'triangle' })),
    clue: () => { tone(784, 0, 0.14, { type: 'triangle' }); tone(1047, 0.12, 0.3, { type: 'triangle' }); },
    buzz: () => { tone(220, 0, 0.4, { type: 'square', vol: 0.18 }); tone(223, 0, 0.4, { type: 'square', vol: 0.12 }); },
    correct: () => { tone(880, 0, 0.12, { type: 'triangle' }); tone(1320, 0.1, 0.35, { type: 'triangle' }); },
    wrong: () => tone(220, 0, 0.45, { type: 'sawtooth', vol: 0.15, slideTo: 110 }),
    blip: () => tone(1200, 0, 0.05, { vol: 0.08 }),
    tick: () => tone(1000, 0, 0.05, { vol: 0.12 }),
    lastTick: () => tone(1500, 0, 0.09, { vol: 0.16 }),
    reveal: () => { tone(400, 0, 0.25, { slideTo: 800, vol: 0.15 }); [523, 659, 784].forEach(f => tone(f, 0.25, 0.5, { type: 'triangle', vol: 0.18 })); },
    sting: () => [440, 415, 392, 370].forEach((f, i) => tone(f, i * 0.13, 0.22, { type: 'square', vol: 0.12 })),
    over: () => {
      [523, 659, 784].forEach((f, i) => tone(f, i * 0.12, 0.14, { type: 'triangle' }));
      [523, 659, 784, 1047].forEach(f => tone(f, 0.4, 0.9, { type: 'triangle', vol: 0.15 }));
    },
  };

  function play(name) {
    if (ready() && SOUNDS[name]) SOUNDS[name]();
  }

  // ---------- what happened since the last state? ----------
  let prev = null;
  let current = null; // latest state, read by the countdown ticker below

  function onState(s) {
    const p = prev;
    prev = current = s;
    if (!p) return; // first state after (re)connecting: nothing "happened"

    const before = new Set(p.players.map(x => x.id));
    if (s.players.some(x => !before.has(x.id))) play('join');

    const g = s.game, pg = p.game;
    if (!g) return;
    if (!pg || p.gameId !== s.gameId) return play('start');
    if (g.phase === 'over') { if (pg.phase !== 'over') play('over'); return; }
    const entered = (phase) => g.phase === phase && pg.phase !== phase;
    const grew = (key) => (g[key] || 0) > (pg[key] || 0);

    switch (g.type) {
      case 'jeopardy':
        if (g.phase === 'setup') { if (g.selectedCount !== pg.selectedCount) play('blip'); }
        else if (entered('board') && pg.phase === 'setup') play('reveal');
        else if (entered('ddWager') || entered('finalWager')) play('sting');
        else if (entered('ddAnswer') || entered('finalAnswer')) play('clue');
        else if (entered('finalReveal')) play('reveal');
        else if (entered('reveal') && g.result && g.result.dd) play(g.result.winner ? 'correct' : 'wrong');
        else if (g.final && pg.final && (g.final.wagered > pg.final.wagered || g.final.answered > pg.final.answered)) play('blip');
        else if (entered('clue')) play(pg.phase === 'answer' ? 'wrong' : 'clue');
        else if (entered('answer')) play('buzz');
        else if (entered('reveal')) play(g.result && g.result.winner ? 'correct' : 'wrong');
        break;
      case 'drawing':
        if (entered('drawing')) play('clue');
        else if (entered('reveal')) play('reveal');
        else if (g.phase === 'drawing' && grew('guessedCount')) play('correct');
        break;
      case 'imposter':
        if (g.round !== pg.round && g.phase === 'clues') play('clue');
        else if (entered('vote')) play('clue');
        else if (entered('guess')) play('sting');
        else if (entered('reveal')) play('reveal');
        else if (grew('readyCount') || grew('votedCount')) play('blip');
        break;
      case 'wordgrid':
      case 'wordbuilder':
      case 'deepcut': {
        const playing = g.type === 'deepcut' ? 'answer' : 'play';
        if (g.phase === playing && (g.round !== pg.round || g.num !== pg.num)) play('clue');
        else if (entered('results')) play('reveal');
        else if (g.phase === playing) {
          const total = (x) => (x.counts || []).reduce((n, c) => n + c.n, 0) + (x.submitted || 0) + (x.answered || 0);
          if (total(g) > total(pg)) play('blip');
        }
        break;
      }
    }
  }

  // ---------- countdown ticks in the last 5 seconds ----------
  // Only while players are racing the clock, not on results or game-over screens.
  const TICK_PHASES = {
    jeopardy: ['clue', 'answer', 'ddAnswer', 'finalAnswer'], drawing: ['drawing'], imposter: ['vote', 'guess'],
    bluff: ['write', 'vote'], telephone: ['write', 'draw'],
    wordgrid: ['play'], wordbuilder: ['play'], deepcut: ['answer'],
  };
  let lastSecond = null;
  setInterval(() => {
    const g = current && current.game;
    const ticking = g && (TICK_PHASES[g.type] || []).includes(g.phase) && timerEnd; // timerEnd: common.js
    const secs = ticking ? Math.ceil((timerEnd - Date.now()) / 1000) : null;
    if (secs !== lastSecond && secs >= 1 && secs <= 5) play(secs === 1 ? 'lastTick' : 'tick');
    lastSecond = secs;
  }, 100);

  // ---------- on/off button (lives outside #app so re-renders don't remove it) ----------
  const btn = document.createElement('button');
  btn.className = 'soundbtn';
  function updateButton() {
    if (muted) btn.textContent = '🔇 Sound off';
    else if (!ready()) btn.textContent = '🔈 Click to turn on sound';
    else btn.textContent = '🔊 Sound on';
    btn.classList.toggle('needs-click', !muted && !ready());
  }
  // The first click only turns sound on; after that the button toggles mute.
  // Remember whether audio was already running *before* this press, because the
  // window-level unlock() above starts it during the same press.
  let runningBeforePress = null;
  ['pointerdown', 'keydown'].forEach(ev => btn.addEventListener(ev, () => {
    runningBeforePress = !!ctx && ctx.state === 'running';
  }));
  btn.onclick = () => {
    const wasRunning = runningBeforePress ?? (!!ctx && ctx.state === 'running');
    runningBeforePress = null;
    if (wasRunning) {
      muted = !muted;
      localStorage.setItem('pg-sound', muted ? 'off' : 'on');
    }
    updateButton();
    play('blip');
  };
  document.body.appendChild(btn);
  updateButton();

  return { onState, play };
})();
