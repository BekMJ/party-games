// Word Grid: a 4x4 grid of letters. Find words by swiping across letters that
// touch (including diagonally) on your phone, without reusing a square.
// Words need 3+ letters. Only words that NOBODY else found score points, so go
// for the unusual ones.
const { BaseGame } = require('./base');
const dict = require('./dictionary');

const SIZE = 4;
// Letter weights (roughly English frequency). "q" always comes as "qu".
const WEIGHTS = { e: 12, a: 9, i: 8, o: 8, t: 9, n: 7, s: 7, r: 7, h: 4, l: 5, d: 4, u: 4, c: 3, m: 3, p: 3,
  g: 3, b: 2, f: 2, y: 2, w: 2, k: 1, v: 1, x: 0.5, z: 0.5, j: 0.5, q: 0.5 };
const BAG = Object.entries(WEIGHTS).flatMap(([l, w]) => Array(Math.round(w * 2)).fill(l));
const VOWELS = new Set(['a', 'e', 'i', 'o', 'u']);

function points(word) {
  const n = word.length;
  if (n <= 4) return 10;
  if (n === 5) return 20;
  if (n === 6) return 30;
  if (n === 7) return 50;
  return 110;
}

function randomGrid() {
  let cells;
  do {
    cells = Array.from({ length: SIZE * SIZE }, () => {
      const l = BAG[Math.floor(Math.random() * BAG.length)];
      return l === 'q' ? 'qu' : l;
    });
  } while (cells.filter(c => VOWELS.has(c[0])).length < 5);
  return cells;
}

// Do squares a and b touch (side by side or diagonally)?
function touching(a, b) {
  const dr = Math.abs(Math.floor(a / SIZE) - Math.floor(b / SIZE));
  const dc = Math.abs((a % SIZE) - (b % SIZE));
  return a !== b && dr <= 1 && dc <= 1;
}
const NEIGHBORS = Array.from({ length: SIZE * SIZE }, (_, i) =>
  Array.from({ length: SIZE * SIZE }, (_, j) => j).filter(j => touching(i, j)));

// The word a swiped path spells, or null if the path breaks the rules
// (squares must touch each other, and no square twice).
function spell(cells, path) {
  if (!Array.isArray(path) || path.length < 1 || path.length > cells.length) return null;
  const idx = path.map(Number);
  if (idx.some(i => !Number.isInteger(i) || i < 0 || i >= cells.length)) return null;
  if (new Set(idx).size !== idx.length) return null;
  for (let k = 1; k < idx.length; k++) if (!touching(idx[k - 1], idx[k])) return null;
  return idx.map(i => cells[i]).join('');
}

// Find every dictionary word hidden in the grid.
function solve(cells) {
  const found = new Set();
  const used = new Array(cells.length).fill(false);
  const neighbors = NEIGHBORS;
  function dfs(i, prefix) {
    const word = prefix + cells[i];
    if (!dict.hasPrefix(word)) return;
    if (word.length >= 3 && dict.isWord(word)) found.add(word);
    used[i] = true;
    for (const n of neighbors[i]) if (!used[n]) dfs(n, word);
    used[i] = false;
  }
  cells.forEach((_, i) => dfs(i, ''));
  return found;
}

class WordGrid extends BaseGame {
  static title = 'Word Grid';
  static icon = '🔠';
  static description = 'Find words in a grid of letters. Only words nobody else found score!';
  static minPlayers = 1;
  // Shown before the first game for anyone who hasn't played it yet
  static howTo = [
    "Swipe across letters that touch on your phone to spell a word: up, down, sideways or diagonally.",
    "Words need 3 or more letters, and each square can only be used once per word.",
    "Only words nobody else found score, and longer words score more.",
  ];
  static settings = [
    { key: 'rounds', label: 'Rounds', default: 2, options: [{ label: '1', value: 1 }, { label: '2', value: 2 }, { label: '3', value: 3 }] },
    { key: 'seconds', label: 'Round time', default: 90, options: [{ label: '60s', value: 60 }, { label: '90s', value: 90 }, { label: '120s', value: 120 }] },
  ];

  start() {
    this.round = 0;
    this.nextRound();
  }

  nextRound() {
    this.round++;
    if (this.round > this.setting('rounds')) return this.finish();
    // try a few grids and keep the one with the most words
    let best = null;
    for (let i = 0; i < 25; i++) {
      const cells = randomGrid();
      const sol = solve(cells);
      if (!best || sol.size > best.sol.size) best = { cells, sol };
      if (sol.size >= 80) break;
    }
    this.cells = best.cells;
    this.solutions = best.sol;
    this.found = new Map(this.connectedIds.map(id => [id, []])); // id -> [words]
    this.feedback = new Map();
    this.results = null;
    this.phase = 'play';
    this.setTimer(this.setting('seconds'), () => this.score());
  }

  rows() {
    const rows = [];
    for (let r = 0; r < SIZE; r++) rows.push(this.cells.slice(r * SIZE, r * SIZE + SIZE).map(c => c.toUpperCase().replace('QU', 'Qu')));
    return rows;
  }

  onAction(id, { type, value }) {
    if ((type !== 'path' && type !== 'word') || this.phase !== 'play') return;
    if (!this.found.has(id)) this.found.set(id, []);
    const list = this.found.get(id);
    // 'path': the squares the player swiped across, in order. 'word': typed (older phones).
    const w = type === 'path' ? spell(this.cells, value) : String(value || '').toLowerCase().replace(/[^a-z]/g, '');
    let msg;
    if (w === null) msg = 'Letters must touch, and each square only once';
    else if (w.length < 3) msg = 'Words need at least 3 letters';
    else if (list.includes(w)) msg = `You already have "${w}"`;
    else if (this.solutions.has(w)) { list.unshift(w); msg = `+ ${w}`; }
    else if (dict.isWord(w)) msg = `"${w}" isn't in the grid`;
    else msg = `"${w}" isn't a word`;
    this.feedback.set(id, msg);
    this.update();
  }

  score() {
    const count = new Map();
    for (const list of this.found.values()) for (const w of list) count.set(w, (count.get(w) || 0) + 1);
    this.results = [...this.found].map(([id, list]) => {
      const unique = list.filter(w => count.get(w) === 1);
      const pts = unique.reduce((s, w) => s + points(w), 0);
      this.addScore(id, pts);
      return {
        name: this.name(id),
        pts,
        words: list.map(w => ({ w, unique: count.get(w) === 1 })).sort((a, b) => b.w.length - a.w.length),
      };
    }).sort((a, b) => b.pts - a.pts);
    const longest = [...this.solutions].sort((a, b) => b.length - a.length).slice(0, 3);
    this.missed = { total: this.solutions.size, longest };
    this.phase = 'results';
    this.setTimer(15, () => this.nextRound());
  }

  onHostAction({ type }) {
    if (type === 'next' && this.phase === 'results') this.nextRound();
  }

  hostControls() { return this.phase === 'results' ? [{ label: 'Next ▶', type: 'next' }] : []; }

  hostView() {
    return {
      type: 'wordgrid',
      phase: this.phase,
      timeLeft: this.timeLeft(),
      round: this.round,
      rounds: this.setting('rounds'),
      grid: this.cells ? this.rows() : [],
      counts: this.found ? [...this.found].map(([id, l]) => ({ name: this.name(id), n: l.length })) : [],
      results: this.results,
      missed: this.phase === 'results' ? this.missed : null,
    };
  }

  playerView(id) {
    if (this.phase === 'over') return this.overPlayerView(id);
    if (this.phase === 'results') {
      const mine = this.results.find(r => r.name === this.name(id));
      return { screen: 'msg', title: `Round ${this.round} done!`, text: mine ? `You scored ${mine.pts} points. Check the TV!` : 'Check the TV!' };
    }
    return {
      screen: 'trace',
      key: 'grid' + this.round,
      title: 'Swipe to spell words!',
      grid: this.rows(),
      action: 'path',
      feedback: this.feedback.get(id) || 'Swipe across touching letters, then let go',
      list: this.found.get(id) || [],
    };
  }
}

WordGrid.spell = spell; // for the tests
module.exports = WordGrid;
