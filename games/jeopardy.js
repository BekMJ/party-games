// Jeopardy: first the VIP (or the TV) picks up to 5 categories. Then the picker
// chooses a clue on their phone, everyone races to BUZZ, and the buzzer picks the
// answer from 4 choices. Right = +value, wrong = -value.
//
// Daily Doubles hide behind some of the harder clues: only the picker plays them,
// after betting part of their score. Final Jeopardy ends the game: everyone bets
// secretly on one last clue, then answers at the same time.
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

class Jeopardy extends BaseGame {
  static title = 'Jeopardy';
  static icon = '❓';
  static description = 'Pick your categories, buzz in first, answer on your phone.';
  static minPlayers = 1;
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
    this.current = { category: cat.name, value: clue.value, q: clue.q, a: clue.a, choices: shuffle([clue.a, ...clue.wrong]), dd: clue.dd };
    this.locked = new Set();
    if (clue.dd && this.room.player(this.picker)) return this.startDailyDouble();
    this.openBuzz();
  }

  openBuzz() {
    this.phase = 'clue';
    this.buzzer = null;
    const canBuzz = this.connectedIds.filter(id => !this.locked.has(id));
    if (canBuzz.length === 0) return this.reveal(null);
    this.setTimer(this.locked.size ? 10 : this.setting('buzzTime'), () => this.reveal(null));
  }

  wrong(id) {
    this.addScore(id, -this.current.value);
    this.locked.add(id);
    this.lastWrong = this.name(id);
    this.openBuzz();
  }

  reveal(winnerId, value = this.current.value) {
    this.phase = 'reveal';
    this.buzzer = null;
    this.result = { winner: winnerId ? this.name(winnerId) : null, answer: this.current.a, value };
    if (winnerId) this.picker = winnerId;
    this.setTimer(5, () => this.toBoard());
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
    this.setTimer(15, () => this.answerDd(null));
  }

  answerDd(choice) {
    const right = choice !== null && this.current.choices[choice] === this.current.a;
    this.addScore(this.picker, right ? this.wager : -this.wager);
    this.phase = 'reveal';
    this.result = {
      winner: right ? this.name(this.picker) : null,
      answer: this.current.a,
      value: this.wager,
      dd: true,
      loser: right ? null : this.name(this.picker),
    };
    this.setTimer(6, () => this.toBoard());
  }

  // ---- Final Jeopardy: everyone bets secretly, then answers at once ----
  startFinal() {
    const players = this.connectedIds;
    if (!this.finalClue || !players.length) return this.finish();
    this.final = {
      players,            // who's playing it
      wagers: new Map(),  // id -> bet
      answers: new Map(), // id -> choice index
      choices: shuffle([this.finalClue.a, ...this.finalClue.wrong]),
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
    this.setTimer(30, () => this.revealFinal());
  }

  revealFinal() {
    const f = this.final;
    f.results = f.players.map(id => {
      const wager = f.wagers.get(id) || 0;
      const choice = f.answers.get(id);
      const right = choice !== undefined && f.choices[choice] === this.finalClue.a;
      this.addScore(id, right ? wager : -wager);
      return { name: this.name(id), answer: choice === undefined ? '(no answer)' : f.choices[choice], right, wager };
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

  onAction(id, { type, value }) {
    const isVip = this.room.vip && this.room.vip.id === id;
    if (isVip && this.setupAction(type, value)) {
      // handled
    } else if (type === 'pick' && this.phase === 'board' && id === this.picker) {
      const [ci, ri] = String(value).split('-').map(Number);
      this.choose(ci, ri);
    } else if (type === 'buzz' && this.phase === 'clue' && !this.locked.has(id)) {
      this.buzzer = id;
      this.phase = 'answer';
      this.setTimer(10, () => this.wrong(id));
    } else if (type === 'answer' && this.phase === 'answer' && id === this.buzzer) {
      if (this.current.choices[value] === this.current.a) {
        this.addScore(id, this.current.value);
        this.reveal(id);
      } else {
        this.wrong(id);
      }
    } else if (type === 'wager' && this.phase === 'ddWager' && id === this.picker) {
      this.placeDdWager(value);
    } else if (type === 'answer' && this.phase === 'ddAnswer' && id === this.picker) {
      this.answerDd(Number(value));
    } else if (type === 'wager' && this.phase === 'finalWager' && this.final.players.includes(id) && !this.final.wagers.has(id)) {
      this.final.wagers.set(id, Math.max(0, Math.min(this.finalMax(id), Math.round(Number(value) || 0))));
      if (this.finalActive().every(p => this.final.wagers.has(p))) this.startFinalAnswer();
    } else if (type === 'answer' && this.phase === 'finalAnswer' && this.final.players.includes(id) && !this.final.answers.has(id)) {
      const i = Number(value);
      if (!(i >= 0 && i < this.final.choices.length)) return;
      this.final.answers.set(id, i);
      if (this.finalActive().every(p => this.final.answers.has(p))) this.revealFinal();
    } else {
      return;
    }
    this.update();
  }

  onPlayerLeave() {
    // Don't make everyone wait for someone who left during Final Jeopardy.
    if (!this.final) return;
    const active = this.finalActive();
    if (this.phase === 'finalWager' && active.every(p => this.final.wagers.has(p))) this.startFinalAnswer();
    else if (this.phase === 'finalAnswer' && active.every(p => this.final.answers.has(p))) this.revealFinal();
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
    const showChoices = this.phase === 'answer' || this.phase === 'ddAnswer';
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
        choices: showChoices ? c.choices : null,
      },
      wager: this.wager,
      buzzer: this.buzzer && this.name(this.buzzer),
      lastWrong: this.lastWrong,
      result: this.result,
      final: f && {
        category: this.finalClue.category,
        q: this.phase === 'finalWager' ? null : this.finalClue.q,
        choices: this.phase === 'finalAnswer' ? f.choices : null,
        answer: this.phase === 'finalReveal' ? this.finalClue.a : null,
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
        if (this.locked.has(id)) return { screen: 'msg', title: 'Locked out', text: 'You already tried this one.' };
        return { screen: 'buzz', title: `${c.category} – $${c.value}`, text: c.q, action: 'buzz' };
      case 'answer':
        if (id === this.buzzer) {
          return {
            screen: 'choice', title: 'Quick! Your answer:', text: c.q, action: 'answer',
            options: c.choices.map((label, i) => ({ label, value: i })),
          };
        }
        return { screen: 'msg', title: `${this.name(this.buzzer)} buzzed in!`, text: 'Waiting for their answer...' };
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
            screen: 'choice', title: `For $${this.wager}:`, text: c.q, action: 'answer',
            options: c.choices.map((label, i) => ({ label, value: i })),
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
        if (f.answers.has(id)) return { screen: 'msg', title: 'Answer locked in', text: 'Waiting for the others...' };
        return {
          screen: 'choice', title: '🏁 Final Jeopardy', text: this.finalClue.q, action: 'answer',
          options: f.choices.map((label, i) => ({ label, value: i })),
        };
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
}

module.exports = Jeopardy;
