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
      // A compressor lets everything play loud without distorting on TV speakers.
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -18;
      comp.ratio.value = 6;
      comp.connect(ctx.destination);
      master = ctx.createGain();
      master.gain.value = 1.0;
      master.connect(comp);
    }
    if (ctx.state === 'suspended') ctx.resume().then(updateButton);
    updateButton();
  }
  ['pointerdown', 'keydown'].forEach(ev => window.addEventListener(ev, unlock));
  // Try once right away: in play.cmd's kiosk mode the browser allows sound with no click.
  // Elsewhere the audio just stays paused until the first click, as before.
  setTimeout(unlock, 0);

  const ready = () => ctx && ctx.state === 'running' && !muted;

  // One note: frequency in Hz, start offset and length in seconds. Each note is
  // two slightly detuned oscillators (fuller) plus a quieter one an octave down
  // (so small TV speakers still carry it).
  function tone(freq, at, dur, { type = 'triangle', vol = 0.4, slideTo = null, sub = true } = {}) {
    const t = ctx.currentTime + at;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(vol, t + 0.012); // quick attack, no click
    gain.gain.setValueAtTime(vol, t + Math.min(dur * 0.4, 0.15)); // hold a moment, then fade
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    gain.connect(master);
    const voices = [[freq, 1, 0], [freq, 0.7, 8]];
    if (sub) voices.push([freq / 2, 0.5, 0]);
    for (const [f, level, cents] of voices) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.detune.value = cents;
      osc.frequency.setValueAtTime(f, t);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo * (f / freq), t + dur);
      g.gain.value = level;
      osc.connect(g).connect(gain);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    }
  }

  const chord = (notes, at, dur, opts) => notes.forEach(f => tone(f, at, dur, opts));
  const SOUNDS = {
    join: () => { tone(660, 0, 0.15); tone(990, 0.1, 0.3); },
    start: () => {
      [523, 659, 784].forEach((f, i) => tone(f, i * 0.12, 0.16, { type: 'square', vol: 0.22 }));
      chord([523, 659, 784, 1047], 0.38, 0.9, { type: 'square', vol: 0.16 });
    },
    clue: () => { tone(784, 0, 0.16, { type: 'square', vol: 0.25 }); tone(1047, 0.14, 0.45, { type: 'square', vol: 0.25 }); },
    buzz: () => tone(330, 0, 0.55, { type: 'square', vol: 0.35 }),
    correct: () => {
      [1047, 1319, 1568].forEach((f, i) => tone(f, i * 0.08, 0.14, { vol: 0.4, sub: false }));
      chord([1047, 1319, 1568, 2093], 0.26, 0.7, { vol: 0.25, sub: false });
    },
    wrong: () => { tone(196, 0, 0.7, { type: 'sawtooth', vol: 0.3, slideTo: 140 }); tone(185, 0, 0.7, { type: 'sawtooth', vol: 0.2, slideTo: 130, sub: false }); },
    blip: () => tone(1100, 0, 0.09, { vol: 0.3, sub: false }),
    tick: () => tone(880, 0, 0.07, { type: 'square', vol: 0.22, sub: false }),
    lastTick: () => tone(1320, 0, 0.16, { type: 'square', vol: 0.32, sub: false }),
    reveal: () => {
      tone(300, 0, 0.35, { type: 'sawtooth', slideTo: 900, vol: 0.18 });
      chord([523, 659, 784], 0.35, 0.8, { type: 'square', vol: 0.2 });
    },
    sting: () => [440, 415, 392, 370].forEach((f, i) => tone(f, i * 0.16, i === 3 ? 0.6 : 0.24, { type: 'square', vol: 0.28 })),
    over: () => {
      [523, 659, 784].forEach((f, i) => tone(f, i * 0.14, 0.16, { type: 'square', vol: 0.25 }));
      chord([523, 659, 784, 1047], 0.45, 1.4, { type: 'square', vol: 0.16 });
      chord([1047, 1319, 1568], 0.45, 1.4, { vol: 0.15, sub: false });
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
    if (!pg || p.gameId !== s.gameId || (pg.phase === 'over' && g.phase !== 'over')) return play('start');
    if (g.phase === 'over') { if (pg.phase !== 'over') play('over'); return; }
    const entered = (phase) => g.phase === phase && pg.phase !== phase;
    const grew = (key) => (g[key] || 0) > (pg[key] || 0);

    switch (g.type) {
      case 'jeopardy':
        if (g.phase === 'setup') { if (g.selectedCount !== pg.selectedCount) play('blip'); }
        else if ((entered('board') || entered('teams')) && pg.phase === 'setup') play('reveal');
        else if (entered('ddWager') || entered('finalWager')) play('sting');
        else if (entered('finalAnswer')) play('clue');
        else if (entered('finalReveal')) play('reveal');
        else if (g.final && pg.final && (g.final.wagered > pg.final.wagered || g.final.answered > pg.final.answered)) play('blip');
        else if (g.phase === 'answer' && g.asking && g.asking.kind === 'steal' && !(pg.asking && pg.asking.kind === 'steal')) play('wrong');
        else if (entered('answer')) play('clue');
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
      case 'bluff':
        if (entered('write') || entered('vote')) play('clue');
        else if (entered('reveal')) play('reveal');
        else if (grew('written') || grew('voted')) play('blip');
        break;
      case 'telephone':
        if (g.step !== pg.step && (g.phase === 'draw' || g.phase === 'write')) play('clue');
        else if (entered('reveal')) play('reveal');
        else if (grew('done')) play('blip');
        break;
      case 'wordbuilder':
        if (g.num !== pg.num) play(g.lastPlay && g.lastPlay.score ? 'correct' : 'clue');
        break;
      case 'wordgrid':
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
    jeopardy: ['answer', 'finalAnswer'], drawing: ['drawing'], imposter: ['vote', 'guess'],
    bluff: ['write', 'vote'], telephone: ['write', 'draw'],
    wordgrid: ['play'], wordbuilder: ['turn'], deepcut: ['answer'],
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
