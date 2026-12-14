// Word Builder: a shared crossword board on the TV. Everyone has their own 7
// letter tiles (only you see yours, on your phone). Players take turns:
//   - Place tiles in one line (a row or a column) to make a word. After the first
//     word, new words must join onto tiles already on the board, crossword-style.
//   - Every word your tiles make counts, including the ones formed sideways.
//   - Letters are worth points (rare letters more), and bonus squares multiply a
//     letter (2L, 3L) or a whole word (2W, 3W). Using all 7 tiles in one turn: +40.
//   - Or swap all your tiles for new ones, or pass. Both end your turn.
// You draw back up to 7 tiles after each word. The game ends after the chosen
// number of turns each, when someone uses their last tile and the bag is empty,
// or when everyone passes or swaps a whole round in a row.
const { BaseGame, shuffle } = require('./base');
const dict = require('./dictionary');

const SIZE = 11;
const CENTER = Math.floor(SIZE / 2);
const RACK = 7;
const ALL_TILES_BONUS = 40;
const VALUES = { a: 1, e: 1, i: 1, o: 1, u: 1, l: 1, n: 1, s: 1, t: 1, r: 1, d: 2, g: 2, b: 3, c: 3, m: 3, p: 3,
  f: 4, h: 4, v: 4, w: 4, y: 4, k: 5, j: 8, x: 8, q: 10, z: 10 };
// How many of each letter are in the bag (about 80 tiles: enough for a small board).
const COUNTS = { e: 10, a: 7, i: 7, o: 6, n: 5, r: 5, t: 5, l: 4, s: 4, u: 3, d: 3, g: 2, b: 2, c: 2, m: 2, p: 2,
  f: 2, h: 2, v: 1, w: 2, y: 2, k: 1, j: 1, x: 1, q: 1, z: 1 };

// Bonus squares, the same in all four corners of the board.
const BONUS = (() => {
  const b = Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
  const quarter = { '3W': [[0, 0]], '2W': [[1, 1], [2, 2]], '3L': [[1, 5], [3, 3]], '2L': [[0, 3], [4, 4]] };
  for (const [kind, spots] of Object.entries(quarter)) {
    for (const [r, c] of spots) {
      for (const [rr, cc] of [[r, c], [c, r]]) {
        for (const [y, x] of [[rr, cc], [rr, SIZE - 1 - cc], [SIZE - 1 - rr, cc], [SIZE - 1 - rr, SIZE - 1 - cc]]) b[y][x] = kind;
      }
    }
  }
  b[CENTER][CENTER] = '2W'; // the first word goes through the middle
  return b;
})();

const inside = (r, c) => r >= 0 && r < SIZE && c >= 0 && c < SIZE;

// Check a play and score it. board: SIZE x SIZE of letters or null.
// placed: [{r, c, l}]. Returns {error} or {words: [{word, score}], score}.
function evaluate(board, placed) {
  if (!placed.length) return { error: 'Place some tiles first' };
  const at = (r, c) => {
    if (!inside(r, c)) return null;
    const p = placed.find(x => x.r === r && x.c === c);
    return p ? p.l : board[r][c];
  };
  for (const p of placed) {
    if (!inside(p.r, p.c)) return { error: 'That square is off the board' };
    if (board[p.r][p.c]) return { error: 'That square is taken' };
  }
  if (new Set(placed.map(p => p.r * SIZE + p.c)).size !== placed.length) return { error: 'Two tiles on one square' };
  const sameRow = placed.every(p => p.r === placed[0].r);
  const sameCol = placed.every(p => p.c === placed[0].c);
  if (!sameRow && !sameCol) return { error: 'Tiles must be in one line: a single row or column' };
  // No gaps: between the first and last new tile, every square must be filled.
  const horizontal = placed.length > 1 ? sameRow
    : !!(at(placed[0].r, placed[0].c - 1) || at(placed[0].r, placed[0].c + 1));
  const [dr, dc] = horizontal ? [0, 1] : [1, 0];
  const line = placed.map(p => (horizontal ? p.c : p.r));
  const fixed = horizontal ? placed[0].r : placed[0].c;
  for (let k = Math.min(...line); k <= Math.max(...line); k++) {
    if (!(horizontal ? at(fixed, k) : at(k, fixed))) return { error: 'No gaps: your word has to be one piece' };
  }
  const empty = board.every(row => row.every(x => !x));
  if (empty) {
    if (!placed.some(p => p.r === CENTER && p.c === CENTER)) return { error: 'The first word must cover the ★ in the middle' };
    if (placed.length < 2) return { error: 'The first word needs at least 2 letters' };
  } else if (!placed.some(p => [[0, 1], [0, -1], [1, 0], [-1, 0]].some(([y, x]) => inside(p.r + y, p.c + x) && board[p.r + y][p.c + x]))) {
    return { error: 'Your word must join onto tiles already on the board' };
  }
  // The word through (r, c) going (dr, dc): its squares, or null if it's a single letter.
  const wordAt = (r, c, y, x) => {
    while (at(r - y, c - x)) { r -= y; c -= x; }
    const cells = [];
    while (at(r, c)) { cells.push([r, c]); r += y; c += x; }
    return cells.length >= 2 ? cells : null;
  };
  const words = [];
  const main = wordAt(placed[0].r, placed[0].c, dr, dc);
  if (main) words.push(main);
  for (const p of placed) {
    const cross = wordAt(p.r, p.c, dc, dr);
    if (cross) words.push(cross);
  }
  if (!words.length) return { error: 'Make a word of at least 2 letters' };
  const isNew = (r, c) => placed.some(p => p.r === r && p.c === c);
  const scored = [];
  for (const cells of words) {
    const word = cells.map(([r, c]) => at(r, c)).join('');
    if (!dict.isWord(word)) return { error: `"${word.toUpperCase()}" isn't a word` };
    let sum = 0, mult = 1;
    for (const [r, c] of cells) {
      const bonus = isNew(r, c) ? BONUS[r][c] : null; // bonuses count only when first covered
      let v = VALUES[at(r, c)] || 0;
      if (bonus === '2L') v *= 2;
      if (bonus === '3L') v *= 3;
      if (bonus === '2W') mult *= 2;
      if (bonus === '3W') mult *= 3;
      sum += v;
    }
    scored.push({ word, score: sum * mult });
  }
  const bonus = placed.length === RACK ? ALL_TILES_BONUS : 0;
  return { words: scored, bonus, score: scored.reduce((s, w) => s + w.score, 0) + bonus };
}

class WordBuilder extends BaseGame {
  static title = 'Word Builder';
  static icon = '🧩';
  static description = 'Take turns building words on a shared crossword board. Bonus squares, rare letters, big scores!';
  static minPlayers = 1;
  // Shown before the first game for anyone who hasn't played it yet
  static howTo = [
    "Everyone gets 7 secret letter tiles on their phone. Take turns placing them on the board on the TV.",
    "On your turn, tap a tile and then a square. Your tiles must go in one line and make a word. After the first word, join onto words already there.",
    "Every word you make scores, sideways ones too. Rare letters and bonus squares (2L, 3L, 2W, 3W) score more. Use all 7 tiles for +40!",
    "Stuck? Swap your tiles or pass.",
  ];
  static settings = [
    { key: 'turns', label: 'Turns each', default: 6, options: [{ label: '4', value: 4 }, { label: '6', value: 6 }, { label: '8', value: 8 }, { label: '10', value: 10 }] },
    { key: 'seconds', label: 'Time per turn', default: 90, options: [{ label: '60s', value: 60 }, { label: '90s', value: 90 }, { label: '2 min', value: 120 }] },
  ];

  start() {
    this.board = Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
    this.bag = shuffle(Object.entries(COUNTS).flatMap(([l, n]) => Array(n).fill(l)));
    this.racks = new Map();   // playerId -> [letters]
    this.order = [];          // turn order
    this.turnsTaken = new Map();
    this.passes = 0;          // passes/swaps in a row
    this.lastPlay = null;     // {name, words, score, cells}
    this.feedback = new Map();
    this.turnNum = 0;
    for (const id of shuffle(this.connectedIds)) this.join(id);
    this.current = -1;
    this.nextTurn();
  }

  join(id) {
    if (this.racks.has(id)) return;
    this.racks.set(id, []);
    this.refill(id);
    this.order.push(id);
    this.turnsTaken.set(id, 0);
  }

  refill(id) {
    const rack = this.racks.get(id);
    while (rack.length < RACK && this.bag.length) rack.push(this.bag.pop());
  }

  get player() { return this.order[this.current]; }

  nextTurn() {
    for (const id of this.connectedIds) this.join(id); // latecomers get tiles and a turn
    const limit = this.setting('turns');
    const live = this.order.filter(id => this.room.player(id) && this.room.player(id).connected);
    if (!live.length || live.every(id => this.turnsTaken.get(id) >= limit)) return this.finish();
    if (this.passes >= live.length * 2) return this.finish(); // everyone is stuck
    // The next connected player who still has turns left.
    for (let k = 1; k <= this.order.length; k++) {
      const i = (this.current + k) % this.order.length;
      const id = this.order[i];
      const p = this.room.player(id);
      if (p && p.connected && this.turnsTaken.get(id) < limit) { this.current = i; break; }
    }
    this.turnNum++;
    this.phase = 'turn';
    this.feedback.delete(this.player);
    this.setTimer(this.setting('seconds'), () => this.pass(this.player, 'ran out of time'));
  }

  endTurn(id) {
    this.turnsTaken.set(id, this.turnsTaken.get(id) + 1);
    // Used every tile and the bag is empty: game over.
    if (!this.racks.get(id).length && !this.bag.length) return this.finish();
    this.nextTurn();
  }

  play(id, value) {
    const rack = this.racks.get(id);
    if (!Array.isArray(value) || !value.length || value.length > rack.length) return this.feedback.set(id, 'Place some tiles first');
    const used = new Set();
    const placed = [];
    for (const v of value) {
      const i = Number(v && v.i), r = Number(v && v.r), c = Number(v && v.c);
      if (![i, r, c].every(Number.isInteger) || i < 0 || i >= rack.length || used.has(i)) return this.feedback.set(id, 'Something went wrong. Try again');
      used.add(i);
      placed.push({ r, c, l: rack[i] });
    }
    const res = evaluate(this.board, placed);
    if (res.error) return this.feedback.set(id, res.error);
    for (const p of placed) this.board[p.r][p.c] = p.l;
    this.racks.set(id, rack.filter((_, i) => !used.has(i)));
    this.refill(id);
    this.addScore(id, res.score);
    this.passes = 0;
    this.lastPlay = { name: this.name(id), words: res.words, bonus: res.bonus, score: res.score, cells: placed.map(p => [p.r, p.c]) };
    this.endTurn(id);
  }

  swap(id) {
    const rack = this.racks.get(id);
    if (this.bag.length < rack.length) return this.feedback.set(id, 'Not enough tiles left in the bag to swap');
    this.bag = shuffle([...this.bag, ...rack]);
    this.racks.set(id, []);
    this.refill(id);
    this.passes++;
    this.lastPlay = { name: this.name(id), swapped: true };
    this.endTurn(id);
  }

  pass(id, why = 'passed') {
    this.passes++;
    this.lastPlay = { name: this.name(id), passed: why };
    this.endTurn(id);
  }

  onAction(id, { type, value }) {
    if (this.phase !== 'turn' || id !== this.player) return;
    if (type === 'play') this.play(id, value);
    else if (type === 'swap') this.swap(id);
    else if (type === 'pass') this.pass(id);
    else return;
    this.update();
  }

  onPlayerLeave(id) {
    if (this.phase === 'turn' && id === this.player) this.nextTurn(); // their turn is skipped
  }

  // ---- views ----
  boardView() {
    return this.board.map((row, r) => row.map((l, c) => ({
      l: l ? l.toUpperCase() : '',
      v: l ? VALUES[l] : 0,
      b: l ? null : (r === CENTER && c === CENTER && !this.lastPlay ? '★' : BONUS[r][c]),
    })));
  }

  rackView(id) {
    return (this.racks.get(id) || []).map(l => ({ l: l.toUpperCase(), v: VALUES[l] }));
  }

  hostView() {
    const limit = this.setting('turns');
    return {
      type: 'wordbuilder',
      phase: this.phase,
      timeLeft: this.timeLeft(),
      num: this.turnNum,
      board: this.boardView(),
      player: this.player ? this.name(this.player) : null,
      round: this.player ? Math.min(limit, this.turnsTaken.get(this.player) + 1) : limit,
      rounds: limit,
      bag: this.bag.length,
      lastPlay: this.lastPlay,
    };
  }

  playerView(id) {
    if (this.phase === 'over') return this.overPlayerView(id);
    const mine = id === this.player;
    const limit = this.setting('turns');
    const left = limit - (this.turnsTaken.get(id) || 0);
    return {
      screen: 'wordboard',
      key: 'wb' + this.turnNum,
      title: mine ? 'Your turn!' : `${this.name(this.player)}'s turn`,
      text: mine ? 'Tap a tile, then a square. Tap a placed tile to take it back.'
        : `Plan your next word. You have ${left} turn${left === 1 ? '' : 's'} left.`,
      board: this.boardView(),
      rack: this.rackView(id),
      myTurn: mine,
      canSwap: this.bag.length >= (this.racks.get(id) || []).length,
      feedback: (mine && this.feedback.get(id)) || '',
    };
  }
}

WordBuilder.evaluate = evaluate; // for the tests
WordBuilder.SIZE = SIZE;
module.exports = WordBuilder;
