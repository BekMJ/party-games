// Jeopardy: first the VIP (or the TV) picks up to 5 categories. Then the picker
// chooses a clue on their phone, everyone races to BUZZ, and the buzzer TYPES
// their answer. A judge (the VIP, or the next player if the VIP is the one
// answering) sees what they typed next to the correct answer and taps
// Correct or Wrong. Right = +value, wrong = -value, and the clue opens up again
// for everyone else. The judge has seen the answer, so they can't buzz in on it.
//
// Daily Doubles hide behind some of the harder clues: only the picker plays them,
// after betting part of their score. Final Jeopardy ends the game: everyone bets
// secretly on one last clue and types an answer; the judge ticks the right ones.
//
// If the judge doesn't decide in time, the game decides with a forgiving
// spelling match (the judge's phone shows that suggestion too).
//
// Questions live in content/jeopardy/, one file per category. Each clue has a
// difficulty "level" from 1 ($200) to 5 ($1000). Every game draws one random clue
// per level from each chosen category, preferring clues that haven't been played
// yet. Played clues are remembered in data/jeopardy-seen.json, so games stay fresh
// across server restarts. Final Jeopardy clues are in content/final-jeopardy.json.
const fs = require('fs');
const path = require('path');
const { BaseGame, shuffle, pick } = require('./base');

const MAX_CATEGORIES = 5;
const LEVELS = [1, 2, 3, 4, 5];
const ANSWER_SECONDS = 25;       // to type an answer after buzzing in
const JUDGE_SECONDS = 20;        // for the judge to decide (then the spelling match decides)
const FINAL_JUDGE_SECONDS = 60;
const CONTENT_DIR = path.join(__dirname, '..', 'content', 'jeopardy');
const DATA_DIR = process.env.PG_DATA_DIR || path.join(__dirname, '..', 'data');
const SEEN_FILE = path.join(DATA_DIR, 'jeopardy-seen.json');

// Load every category file once at startup: id (file name) -> {id, name, clues}
const CATEGORIES = fs.readdirSync(CONTENT_DIR)
  .filter(f => f.endsWith('.json'))
  .map(f => {
    const data = JSON.parse(fs.readFileSync(path.join(CONTENT_DIR, f), 'utf8'));
    return { id: f.replace(/\.json$/, ''), name: data.name, clues: data.clues || [] };
  })
  .filter(c => c.clues.length)
  .sort((a, b) => a.name.localeCompare(b.name));

const FINALS = (() => {
  try { return require('../content/final-jeopardy.json').clues || []; } catch { return []; }
})();

// ---- clues already played (shared by every room, saved to disk) ----
const SEEN = new Set();
try { JSON.parse(fs.readFileSync(SEEN_FILE, 'utf8')).forEach(q => SEEN.add(q)); } catch { /* first run */ }
function saveSeen() {
  fs.mkdir(DATA_DIR, { recursive: true }, () => {
    fs.writeFile(SEEN_FILE, JSON.stringify([...SEEN]), (err) => { if (err) console.error('Could not save played clues:', err.message); });
  });
}
// A random unplayed clue from the pool (if every one was played, start that pool over).
function drawFresh(pool) {
  let fresh = pool.filter(cl => !SEEN.has(cl.q));
  if (!fresh.length) {
    pool.forEach(cl => SEEN.delete(cl.q));
    fresh = pool;
  }
  const cl = pick(fresh);
  SEEN.add(cl.q);
  return cl;
}

// ---- "does this typed answer look right?" (only a suggestion for the judge) ----
// "What is the Sun?", "sun" and "The Sun" all match "The Sun"; small typos are OK.
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
  .replace(/^(what|who|where|when)\s+(is|are|was|were)\s+/, '')
  .replace(/^(the|a|an)\s+/, '')
  .replace(/[^a-z0-9]/g, '');
function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}
function looksRight(typed, answer) {
  const t = norm(typed);
  const a = norm(answer);
  if (!t || !a) return false;
  if (t === a) return true;
  if (a.length >= 4 && t.includes(a)) return true;                          // "planet venus"
  if (a.length >= 5) return editDistance(t, a) <= (a.length >= 9 ? 2 : 1);  // small typos
  return false;
}

class Jeopardy extends BaseGame {
  static title = 'Jeopardy';
  static icon = '❓';
  static description = 'Pick your categories, buzz in first, type your answer. A judge decides!';
  static minPlayers = 1;
  // Shown before the first game for anyone who hasn't played it yet
  static howTo = [
    "The VIP picks the categories. Then one player picks a clue on their phone.",
    "Everyone races to hit BUZZ. The first one in types their answer.",
    "A judge (the VIP) sees the answer and taps Correct or Wrong. Right wins the money; wrong loses it and the others can buzz.",
    "Watch out for Daily Doubles, and bet big in Final Jeopardy!",
  ];
  static settings = [
    { key: 'buzzTime', label: 'Time to buzz in', default: 15, options: [{ label: '10s', value: 10 }, { label: '15s', value: 15 }, { label: '20s', value: 20 }] },
    { key: 'dailyDoubles', label: 'Daily Doubles', default: 1, options: [{ label: 'None', value: 0 }, { label: '1', value: 1 }, { label: '2', value: 2 }] },
    { key: 'final', label: 'Final Jeopardy', default: true, options: [{ label: 'On', value: true }, { label: 'Off', value: false }] },
  ];

  start() {
    this.selected = []; // category ids, in the order they were picked
    this.phase = 'setup';
    this.setTimer(60, () => this.buildBoard()); // VIP wandered off: fill up and go
  }

  // ---- category setup ----
  toggleCategory(id) {
    if (this.selected.includes(id)) this.selected = this.selected.filter(x => x !== id);
    else if (this.selected.length < MAX_CATEGORIES && CATEGORIES.some(c => c.id === id)) this.selected.push(id);
  }

  randomCategories() {
    this.selected = shuffle(CATEGORIES.map(c => c.id)).slice(0, MAX_CATEGORIES);
  }

  buildBoard() {
    // Nothing picked: random. Fewer than 5 picked is fine (a narrower board).
    if (!this.selected.length) this.randomCategories();
    this.board = this.selected.map(id => CATEGORIES.find(c => c.id === id)).map(cat => ({
      name: cat.name,
      clues: LEVELS.map(level => {
        const pool = cat.clues.filter(cl => cl.level === level);
        if (!pool.length) return null;
        const cl = drawFresh(pool);
        return { ...cl, level, value: cl.value || level * 200, used: false, dd: false };
      }).filter(Boolean),
    }));
    // Hide Daily Doubles behind the harder clues ($600 and up).
    const hard = this.board.flatMap(c => c.clues.filter(cl => cl.level >= 3));
    shuffle(hard).slice(0, this.setting('dailyDoubles')).forEach(cl => { cl.dd = true; });
    // Pick the Final Jeopardy clue now, so it's saved as played along with the board.
    this.finalClue = this.setting('final') && FINALS.length ? drawFresh(FINALS) : null;
    saveSeen();
    this.picker = pick(this.connectedIds);
    this.toBoard();
  }

  toBoard() {
    if (this.board.every(c => c.clues.every(cl => cl.used))) return this.startFinal();
    const p = this.room.player(this.picker);
    if (!p || !p.connected) this.picker = pick(this.connectedIds);
    this.phase = 'board';
    this.current = null;
    this.result = null;
    this.lastWrong = null;
    this.judging = null;
    this.wager = 0;
    this.setTimer(30, () => this.autoPick()); // if the picker is slow, pick for them
  }

  autoPick() {
    const open = [];
    this.board.forEach((c, ci) => c.clues.forEach((cl, ri) => { if (!cl.used) open.push([ci, ri]); }));
    if (open.length) this.choose(...pick(open));
  }

  choose(ci, ri) {
    const cat = this.board[ci];
    const clue = cat && cat.clues[ri];
    if (!clue || clue.used) return;
    clue.used = true;
    this.current = { category: cat.name, value: clue.value, q: clue.q, a: clue.a, dd: clue.dd };
    this.locked = new Set();
    if (clue.dd && this.room.player(this.picker)) return this.startDailyDouble();
    this.openBuzz();
  }

  openBuzz() {
    this.phase = 'clue';
    this.buzzer = null;
    this.judging = null;
    const canBuzz = this.connectedIds.filter(id => !this.locked.has(id));
    if (canBuzz.length === 0) return this.reveal(null);
    this.setTimer(this.locked.size ? 10 : this.setting('buzzTime'), () => this.reveal(null));
  }

  // ---- judging ----
  // Who decides whether `answererId` is right: the VIP, unless the VIP is the one
  // answering, then the next player. Playing alone, you judge yourself.
  judgeFor(answererId) {
    const vip = this.room.vip;
    if (vip && vip.id !== answererId) return vip.id;
    return this.connectedIds.find(id => id !== answererId) || answererId;
  }

  // Someone typed an answer: hand it to the judge (an empty answer is simply wrong).
  startJudging(kind, playerId, typed) {
    typed = String(typed || '').trim().slice(0, 60);
    if (!typed) return kind === 'dd' ? this.answerDd(false, '') : this.wrong(playerId, '');
    const suggest = looksRight(typed, this.current.a);
    this.judging = { kind, playerId, typed, suggest, judge: this.judgeFor(playerId) };
    this.phase = kind === 'dd' ? 'ddJudge' : 'judge';
    this.setTimer(JUDGE_SECONDS, () => this.judged(suggest));
  }

  judged(right) {
    const j = this.judging;
    if (!j) return;
    if (j.kind === 'dd') return this.answerDd(right, j.typed);
    if (right) {
      this.addScore(j.playerId, this.current.value);
      return this.reveal(j.playerId, j.typed);
    }
    // The judge has seen the correct answer now, so they sit this clue out.
    if (j.judge !== j.playerId) this.locked.add(j.judge);
    this.wrong(j.playerId, j.typed);
  }

  wrong(id, typed) {
    this.addScore(id, -this.current.value);
    this.locked.add(id);
    this.lastWrong = { name: this.name(id), typed };
    this.openBuzz();
  }

  reveal(winnerId, typed = null) {
    this.phase = 'reveal';
    this.buzzer = null;
    this.judging = null;
    this.result = { winner: winnerId ? this.name(winnerId) : null, answer: this.current.a, value: this.current.value, typed };
    if (winnerId) this.picker = winnerId;
    this.setTimer(6, () => this.toBoard());
  }

  // ---- Daily Double: the picker bets, then answers alone ----
  // Like the TV show: bet up to your score, or up to $1000 if your score is lower.
  ddMax() {
    const p = this.room.player(this.picker);
    return Math.max(p ? p.score : 0, 1000);
  }

  startDailyDouble() {
    this.phase = 'ddWager';
    this.setTimer(20, () => this.placeDdWager(Math.min(this.current.value, this.ddMax())));
  }

  placeDdWager(amount) {
    this.wager = Math.max(0, Math.min(this.ddMax(), Math.round(Number(amount) || 0)));
    this.phase = 'ddAnswer';
    this.setTimer(ANSWER_SECONDS, () => this.answerDd(false, ''));
  }

  answerDd(right, typed) {
    this.addScore(this.picker, right ? this.wager : -this.wager);
    this.phase = 'reveal';
    this.judging = null;
    this.result = {
      winner: right ? this.name(this.picker) : null,
      answer: this.current.a,
      value: this.wager,
      dd: true,
      loser: right ? null : this.name(this.picker),
      typed,
    };
    this.setTimer(7, () => this.toBoard());
  }

  // ---- Final Jeopardy: everyone bets secretly, types an answer, the judge ticks ----
  startFinal() {
    const players = this.connectedIds;
    if (!this.finalClue || !players.length) return this.finish();
    this.final = {
      players,            // who's playing it
      wagers: new Map(),  // id -> bet
      answers: new Map(), // id -> typed answer
      marks: new Map(),   // id -> judged right?
      judge: null,
      results: null,
    };
    this.phase = 'finalWager';
    this.setTimer(30, () => this.startFinalAnswer());
  }

  finalMax(id) {
    const p = this.room.player(id);
    return Math.max(0, p ? p.score : 0); // you can't bet what you don't have
  }

  finalActive() {
    return this.final.players.filter(id => this.room.player(id) && this.room.player(id).connected);
  }

  startFinalAnswer() {
    this.phase = 'finalAnswer';
    this.setTimer(40, () => this.startFinalJudge());
  }

  startFinalJudge() {
    const f = this.final;
    if (!f.answers.size) return this.revealFinal();
    for (const [id, typed] of f.answers) f.marks.set(id, looksRight(typed, this.finalClue.a)); // pre-ticked suggestions
    f.judge = this.judgeFor(null);
    this.phase = 'finalJudge';
    this.setTimer(FINAL_JUDGE_SECONDS, () => this.revealFinal());
  }

  revealFinal() {
    const f = this.final;
    f.results = f.players.map(id => {
      const wager = f.wagers.get(id) || 0;
      const typed = f.answers.get(id);
      const right = typed !== undefined && f.marks.get(id) === true;
      this.addScore(id, right ? wager : -wager);
      return { name: this.name(id), answer: typed === undefined ? '(no answer)' : typed, right, wager };
    });
    this.phase = 'finalReveal';
    this.setTimer(15, () => this.finish());
  }

  // ---- input ----
  // Category picking, shared by the VIP's phone and the TV. Returns true if handled.
  setupAction(type, value) {
    if (this.phase !== 'setup') return false;
    if (type === 'toggleCat') this.toggleCategory(String(value));
    else if (type === 'randomCats') this.randomCategories();
    else if (type === 'startBoard') this.buildBoard();
    else return false;
    return true;
  }

  onHostAction({ type, value }) {
    if (this.setupAction(type, value)) return; // server.js broadcasts after host actions
    if (type === 'next' && this.phase === 'finalReveal') this.finish();
  }

  hostControls() { return this.phase === 'finalReveal' ? [{ label: 'See final scores ▶', type: 'next' }] : []; }

  onAction(id, { type, value }) {
    const isVip = this.room.vip && this.room.vip.id === id;
    const f = this.final;
    if (isVip && this.setupAction(type, value)) {
      // handled
    } else if (type === 'pick' && this.phase === 'board' && id === this.picker) {
      const [ci, ri] = String(value).split('-').map(Number);
      this.choose(ci, ri);
    } else if (type === 'buzz' && this.phase === 'clue' && !this.locked.has(id)) {
      this.buzzer = id;
      this.phase = 'answer';
      this.setTimer(ANSWER_SECONDS, () => this.wrong(id, ''));
    } else if (type === 'answer' && this.phase === 'answer' && id === this.buzzer) {
      this.startJudging('clue', id, value);
    } else if (type === 'judge' && (this.phase === 'judge' || this.phase === 'ddJudge') && id === this.judging.judge) {
      if (value !== 'right' && value !== 'wrong') return;
      this.judged(value === 'right');
    } else if (type === 'wager' && this.phase === 'ddWager' && id === this.picker) {
      this.placeDdWager(value);
    } else if (type === 'answer' && this.phase === 'ddAnswer' && id === this.picker) {
      this.startJudging('dd', id, value);
    } else if (type === 'wager' && this.phase === 'finalWager' && f.players.includes(id) && !f.wagers.has(id)) {
      f.wagers.set(id, Math.max(0, Math.min(this.finalMax(id), Math.round(Number(value) || 0))));
      if (this.finalActive().every(p => f.wagers.has(p))) this.startFinalAnswer();
    } else if (type === 'answer' && this.phase === 'finalAnswer' && f.players.includes(id) && !f.answers.has(id)) {
      const typed = String(value || '').trim().slice(0, 60);
      if (!typed) return;
      f.answers.set(id, typed);
      if (this.finalActive().every(p => f.answers.has(p))) this.startFinalJudge();
    } else if (type === 'toggleFinal' && this.phase === 'finalJudge' && id === f.judge && f.answers.has(value)) {
      f.marks.set(value, !f.marks.get(value));
    } else if (type === 'finalJudged' && this.phase === 'finalJudge' && id === f.judge) {
      this.revealFinal();
    } else {
      return;
    }
    this.update();
  }

  onPlayerLeave() {
    // The judge left: someone else takes over.
    if (this.judging) {
      const j = this.room.player(this.judging.judge);
      if (!j || !j.connected) this.judging.judge = this.judgeFor(this.judging.playerId);
    }
    if (!this.final) return;
    const f = this.final;
    if (this.phase === 'finalJudge') {
      const j = this.room.player(f.judge);
      if (!j || !j.connected) f.judge = this.judgeFor(null);
    }
    // Don't make everyone wait for someone who left during Final Jeopardy.
    const active = this.finalActive();
    if (this.phase === 'finalWager' && active.every(p => f.wagers.has(p))) this.startFinalAnswer();
    else if (this.phase === 'finalAnswer' && active.every(p => f.answers.has(p))) this.startFinalJudge();
  }

  // ---- views ----
  publicBoard() {
    if (!this.board) return [];
    // Daily Doubles stay secret until picked.
    return this.board.map(c => ({ name: c.name, clues: c.clues.map(cl => ({ value: cl.value, used: cl.used })) }));
  }

  // Every category with whether it's picked, for the setup screens.
  categoryList() {
    return CATEGORIES.map(c => ({ id: c.id, name: c.name, on: this.selected.includes(c.id) }));
  }

  hostView() {
    const c = this.current;
    const f = this.final;
    const j = this.judging;
    return {
      type: 'jeopardy',
      phase: this.phase,
      timeLeft: this.timeLeft(),
      picker: this.picker ? this.name(this.picker) : null,
      vip: this.room.vip ? this.room.vip.name : null,
      categories: this.phase === 'setup' ? this.categoryList() : null,
      selectedCount: this.selected.length,
      maxCategories: MAX_CATEGORIES,
      board: this.publicBoard(),
      clue: c && {
        category: c.category,
        value: c.value,
        q: this.phase === 'ddWager' ? null : c.q, // hidden until the bet is in
      },
      wager: this.wager,
      buzzer: this.buzzer && this.name(this.buzzer),
      // What they typed and who's judging. The correct answer stays off the TV
      // until the clue is over: after a wrong answer, others can still buzz in.
      judging: j && { player: this.name(j.playerId), typed: j.typed, judge: this.name(j.judge) },
      lastWrong: this.lastWrong,
      result: this.result,
      final: f && {
        category: this.finalClue.category,
        q: this.phase === 'finalWager' ? null : this.finalClue.q,
        answer: this.phase === 'finalReveal' ? this.finalClue.a : null,
        judge: f.judge ? this.name(f.judge) : null,
        wagered: f.wagers.size,
        answered: f.answers.size,
        total: this.finalActive().length,
        results: f.results,
      },
    };
  }

  playerView(id) {
    const c = this.current;
    const f = this.final;
    const j = this.judging;
    const isPicker = id === this.picker;
    switch (this.phase) {
      case 'over':
        return this.overPlayerView(id);
      case 'setup': {
        const isVip = this.room.vip && this.room.vip.id === id;
        if (!isVip) {
          return { screen: 'msg', title: 'Picking categories', text: `${this.room.vip ? this.room.vip.name : 'The VIP'} is choosing the categories...` };
        }
        const n = this.selected.length;
        const full = n >= MAX_CATEGORIES;
        return {
          screen: 'multi',
          title: `Pick up to ${MAX_CATEGORIES} categories`,
          text: n ? `${n} of ${MAX_CATEGORIES} picked` : 'Pick none and tap Start for a random mix.',
          action: 'toggleCat',
          options: this.categoryList().map(c => ({ label: c.name, value: c.id, on: c.on, disabled: full && !c.on })),
          buttons: [
            { label: '🎲 Random', action: 'randomCats' },
            { label: 'Start ▶', action: 'startBoard', primary: true }, // nothing picked = random
          ],
        };
      }
      case 'board':
        if (isPicker) return { screen: 'board', title: 'Your pick!', action: 'pick', board: this.publicBoard() };
        return { screen: 'msg', title: 'Look at the TV', text: `${this.name(this.picker)} is picking a clue...` };
      case 'clue':
        if (this.locked.has(id)) return { screen: 'msg', title: 'Sitting this one out', text: 'You already answered or judged this clue.' };
        return { screen: 'buzz', title: `${c.category} – $${c.value}`, text: c.q, action: 'buzz' };
      case 'answer':
        if (id === this.buzzer) {
          return {
            screen: 'text', key: 'ans' + c.q, title: 'Quick! Type your answer', text: c.q,
            action: 'answer', placeholder: 'Your answer...',
          };
        }
        return { screen: 'msg', title: `${this.name(this.buzzer)} buzzed in!`, text: 'They\'re typing their answer...' };
      case 'judge':
      case 'ddJudge':
        if (id === j.judge) return this.judgeView(j);
        if (id === j.playerId) return { screen: 'msg', title: 'Answer sent', text: `"${j.typed}" — waiting for ${this.name(j.judge)} to judge...` };
        return { screen: 'msg', title: `${this.name(j.playerId)} said "${j.typed}"`, text: `${this.name(j.judge)} is judging...` };
      case 'ddWager':
        if (isPicker) {
          return {
            screen: 'wager', key: 'dd' + c.q, title: '🎯 Daily Double!',
            text: `Category: ${c.category}. Only you can answer. How much do you bet?`,
            action: 'wager', max: this.ddMax(), start: c.value,
          };
        }
        return { screen: 'msg', title: '🎯 Daily Double!', text: `${this.name(this.picker)} is placing a bet...` };
      case 'ddAnswer':
        if (isPicker) {
          return {
            screen: 'text', key: 'dda' + c.q, title: `For $${this.wager}: type your answer`, text: c.q,
            action: 'answer', placeholder: 'Your answer...',
          };
        }
        return { screen: 'msg', title: '🎯 Daily Double', text: `${this.name(this.picker)} bet $${this.wager}. Watch the TV!` };
      case 'reveal': {
        const r = this.result;
        if (r.dd) {
          return { screen: 'msg', title: r.winner ? `${r.winner} won $${r.value}!` : `${r.loser} lost $${r.value}`, text: `Answer: ${r.answer}` };
        }
        return { screen: 'msg', title: r.winner ? `${r.winner} got it!` : 'Nobody got it', text: `Answer: ${r.answer}` };
      }
      case 'finalWager':
        if (!f.players.includes(id)) return { screen: 'msg', title: 'Final Jeopardy', text: 'Watch the TV!' };
        if (f.wagers.has(id)) return { screen: 'msg', title: `Bet locked: $${f.wagers.get(id)}`, text: 'Waiting for the others...' };
        return {
          screen: 'wager', key: 'final', title: '🏁 Final Jeopardy',
          text: `Category: ${this.finalClue.category}. Bet any part of your score. Nobody else sees it.`,
          action: 'wager', max: this.finalMax(id), start: 0,
        };
      case 'finalAnswer':
        if (!f.players.includes(id)) return { screen: 'msg', title: 'Final Jeopardy', text: 'Watch the TV!' };
        if (f.answers.has(id)) return { screen: 'msg', title: 'Answer locked in', text: `"${f.answers.get(id)}" — waiting for the others...` };
        return {
          screen: 'text', key: 'finalAns', title: '🏁 Final Jeopardy', text: this.finalClue.q,
          action: 'answer', placeholder: 'Your answer...',
        };
      case 'finalJudge':
        if (id === f.judge) {
          return {
            screen: 'multi', title: 'You\'re the judge ⚖️',
            text: `Correct answer: ${this.finalClue.a}. Tap everyone who got it right (✓ = right), then Done.`,
            action: 'toggleFinal',
            options: [...f.answers].map(([pid, typed]) => ({ label: `${this.name(pid)}: ${typed}`, value: pid, on: f.marks.get(pid) })),
            buttons: [{ label: 'Done ✔', action: 'finalJudged', primary: true }],
          };
        }
        return { screen: 'msg', title: 'Final Jeopardy', text: `${this.name(f.judge)} is checking the answers...` };
      case 'finalReveal': {
        const mine = f.results && f.results.find(r => r.name === this.name(id));
        return {
          screen: 'msg',
          title: mine ? (mine.right ? `Right! +$${mine.wager}` : `Wrong: -$${mine.wager}`) : 'Final Jeopardy',
          text: `Answer: ${this.finalClue.a}`,
        };
      }
    }
    return { screen: 'msg', title: 'Jeopardy', text: '' };
  }

  // The judge's phone: their answer next to the right one, and two big buttons.
  judgeView(j) {
    const self = j.judge === j.playerId;
    return {
      screen: 'choice', key: 'judge' + this.current.q + j.typed,
      title: self ? 'Judge your own answer ⚖️' : `You're the judge ⚖️`,
      text: `${self ? 'You' : this.name(j.playerId)} answered: "${j.typed}"  •  Correct answer: ${this.current.a}`
        + (j.suggest ? '  •  Looks like a match.' : ''),
      action: 'judge',
      options: [
        { label: '✅ Correct', value: 'right' },
        { label: '❌ Wrong', value: 'wrong' },
      ],
    };
  }
}

Jeopardy.looksRight = looksRight; // for the tests
module.exports = Jeopardy;
