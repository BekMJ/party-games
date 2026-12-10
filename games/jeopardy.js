// Jeopardy: first the VIP (or the TV) picks up to 5 categories. Then the picker
// chooses a clue on their phone, everyone races to BUZZ, and the buzzer picks the
// answer from 4 choices. Right = +value, wrong = -value.
//
// Questions live in content/jeopardy/, one file per category. Each clue has a
// difficulty "level" from 1 ($200) to 5 ($1000). Every game draws one random clue
// per level from each chosen category, preferring clues this room hasn't seen yet.
const fs = require('fs');
const path = require('path');
const { BaseGame, shuffle, pick } = require('./base');

const MAX_CATEGORIES = 5;
const LEVELS = [1, 2, 3, 4, 5];
const CONTENT_DIR = path.join(__dirname, '..', 'content', 'jeopardy');

// Load every category file once at startup: id (file name) -> {id, name, clues}
const CATEGORIES = fs.readdirSync(CONTENT_DIR)
  .filter(f => f.endsWith('.json'))
  .map(f => {
    const data = JSON.parse(fs.readFileSync(path.join(CONTENT_DIR, f), 'utf8'));
    return { id: f.replace(/\.json$/, ''), name: data.name, clues: data.clues || [] };
  })
  .filter(c => c.clues.length)
  .sort((a, b) => a.name.localeCompare(b.name));

class Jeopardy extends BaseGame {
  static title = 'Jeopardy';
  static icon = '❓';
  static description = 'Pick your categories, buzz in first, answer on your phone.';
  static minPlayers = 1;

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
    // Clues this room has already played, so back-to-back games feel fresh.
    const seen = this.room.jeopardySeen || (this.room.jeopardySeen = new Set());
    this.board = this.selected.map(id => CATEGORIES.find(c => c.id === id)).map(cat => ({
      name: cat.name,
      clues: LEVELS.map(level => {
        const pool = cat.clues.filter(cl => cl.level === level);
        if (!pool.length) return null;
        let fresh = pool.filter(cl => !seen.has(cl.q));
        if (!fresh.length) { // seen them all: start this slot over
          pool.forEach(cl => seen.delete(cl.q));
          fresh = pool;
        }
        const cl = pick(fresh);
        seen.add(cl.q);
        return { ...cl, value: cl.value || level * 200, used: false };
      }).filter(Boolean),
    }));
    this.picker = pick(this.connectedIds);
    this.toBoard();
  }

  toBoard() {
    if (this.board.every(c => c.clues.every(cl => cl.used))) return this.finish();
    const p = this.room.player(this.picker);
    if (!p || !p.connected) this.picker = pick(this.connectedIds);
    this.phase = 'board';
    this.current = null;
    this.result = null;
    this.lastWrong = null;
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
    this.current = { category: cat.name, value: clue.value, q: clue.q, a: clue.a, choices: shuffle([clue.a, ...clue.wrong]) };
    this.locked = new Set();
    this.openBuzz();
  }

  openBuzz() {
    this.phase = 'clue';
    this.buzzer = null;
    const canBuzz = this.connectedIds.filter(id => !this.locked.has(id));
    if (canBuzz.length === 0) return this.reveal(null);
    this.setTimer(this.locked.size ? 10 : 15, () => this.reveal(null));
  }

  wrong(id) {
    this.addScore(id, -this.current.value);
    this.locked.add(id);
    this.lastWrong = this.name(id);
    this.openBuzz();
  }

  reveal(winnerId) {
    this.phase = 'reveal';
    this.buzzer = null;
    this.result = { winner: winnerId ? this.name(winnerId) : null, answer: this.current.a, value: this.current.value };
    if (winnerId) this.picker = winnerId;
    this.setTimer(5, () => this.toBoard());
  }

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
    this.setupAction(type, value); // server.js broadcasts after host actions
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
    } else {
      return;
    }
    this.update();
  }

  publicBoard() {
    if (!this.board) return [];
    return this.board.map(c => ({ name: c.name, clues: c.clues.map(cl => ({ value: cl.value, used: cl.used })) }));
  }

  // Every category with whether it's picked, for the setup screens.
  categoryList() {
    return CATEGORIES.map(c => ({ id: c.id, name: c.name, on: this.selected.includes(c.id) }));
  }

  hostView() {
    const c = this.current;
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
        q: c.q,
        choices: this.phase === 'answer' ? c.choices : null,
      },
      buzzer: this.buzzer && this.name(this.buzzer),
      lastWrong: this.lastWrong,
      result: this.result,
    };
  }

  playerView(id) {
    const c = this.current;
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
        if (id === this.picker) return { screen: 'board', title: 'Your pick!', action: 'pick', board: this.publicBoard() };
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
      case 'reveal': {
        const r = this.result;
        return { screen: 'msg', title: r.winner ? `${r.winner} got it!` : 'Nobody got it', text: `Answer: ${r.answer}` };
      }
    }
    return { screen: 'msg', title: 'Jeopardy', text: '' };
  }
}

module.exports = Jeopardy;
