// Word Builder: everyone gets the same 7 letter tiles. Tap tiles on your phone
// to build the highest-scoring word before time runs out. Rare letters are worth
// more, and using all 7 tiles earns a +50 bonus. Your best word each round counts.
const { BaseGame } = require('./base');
const dict = require('./dictionary');

const TILES = 7;
const VALUES = { a: 1, e: 1, i: 1, o: 1, u: 1, l: 1, n: 1, s: 1, t: 1, r: 1, d: 2, g: 2, b: 3, c: 3, m: 3, p: 3,
  f: 4, h: 4, v: 4, w: 4, y: 4, k: 5, j: 8, x: 8, q: 10, z: 10 };
const COUNTS = { e: 12, a: 9, i: 9, o: 8, n: 6, r: 6, t: 6, l: 4, s: 4, u: 4, d: 4, g: 3, b: 2, c: 2, m: 2, p: 2,
  f: 2, h: 2, v: 2, w: 2, y: 2, k: 1, j: 1, x: 1, q: 1, z: 1 };
const BAG = Object.entries(COUNTS).flatMap(([l, n]) => Array(n).fill(l));
const VOWELS = new Set(['a', 'e', 'i', 'o', 'u']);

function wordScore(w) {
  const base = [...w].reduce((s, l) => s + VALUES[l], 0);
  return base + (w.length >= TILES ? 50 : 0);
}

// Can `word` be spelled with these tiles (each tile used once)?
function fits(word, tiles) {
  const left = [...tiles];
  for (const l of word) {
    const i = left.indexOf(l);
    if (i < 0) return false;
    left.splice(i, 1);
  }
  return true;
}

function bestWord(tiles) {
  let best = null;
  for (const w of dict.allWords()) {
    if (w.length < 2 || w.length > TILES || !fits(w, tiles)) continue;
    const s = wordScore(w);
    if (!best || s > best.score) best = { word: w, score: s };
  }
  return best;
}

class WordBuilder extends BaseGame {
  static title = 'Word Builder';
  static icon = '🧩';
  static description = 'Same 7 letter tiles for everyone. Build the highest-scoring word!';
  static minPlayers = 1;
  // Shown before the first game for anyone who hasn't played it yet
  static howTo = [
    "Everyone gets the same 7 letter tiles.",
    "Tap tiles to spell the highest-scoring word you can. Rare letters are worth more.",
    "Use all 7 tiles for a 50-point bonus!",
  ];
  static settings = [
    { key: 'rounds', label: 'Rounds', default: 3, options: [{ label: '2', value: 2 }, { label: '3', value: 3 }, { label: '4', value: 4 }, { label: '5', value: 5 }] },
    { key: 'seconds', label: 'Round time', default: 60, options: [{ label: '45s', value: 45 }, { label: '60s', value: 60 }, { label: '90s', value: 90 }] },
  ];

  start() {
    this.round = 0;
    this.nextRound();
  }

  nextRound() {
    this.round++;
    if (this.round > this.setting('rounds')) return this.finish();
    let tiles, best;
    do {
      best = null;
      const bag = [...BAG];
      tiles = Array.from({ length: TILES }, () => bag.splice(Math.floor(Math.random() * bag.length), 1)[0]);
      const v = tiles.filter(l => VOWELS.has(l)).length;
      if (v < 2 || v > 4) continue;
      best = bestWord(tiles);
    } while (!best || best.word.length < 5);
    this.tiles = tiles;
    this.best = best;
    this.words = new Map(); // id -> {word, score}
    this.feedback = new Map();
    this.phase = 'play';
    this.setTimer(this.setting('seconds'), () => this.score());
  }

  onAction(id, { type, value }) {
    if (type !== 'word' || this.phase !== 'play') return;
    const w = String(value || '').toLowerCase().replace(/[^a-z]/g, '');
    let msg;
    if (w.length < 2) msg = 'Use at least 2 tiles';
    else if (!fits(w, this.tiles)) msg = 'You can only use your tiles';
    else if (!dict.isWord(w)) msg = `"${w.toUpperCase()}" isn't a word`;
    else {
      const s = wordScore(w);
      const prev = this.words.get(id);
      if (!prev || s > prev.score) {
        this.words.set(id, { word: w, score: s });
        msg = `${w.toUpperCase()} = ${s} points! (new best)`;
      } else {
        msg = `${w.toUpperCase()} = ${s} points (best is still ${prev.word.toUpperCase()})`;
      }
    }
    this.feedback.set(id, msg);
    this.update();
  }

  score() {
    for (const [id, w] of this.words) this.addScore(id, w.score);
    this.results = this.connectedIds
      .map(id => ({ name: this.name(id), ...(this.words.get(id) || { word: '', score: 0 }) }))
      .sort((a, b) => b.score - a.score);
    this.phase = 'results';
    this.setTimer(12, () => this.nextRound());
  }

  onHostAction({ type }) {
    if (type === 'next' && this.phase === 'results') this.nextRound();
  }

  hostControls() { return this.phase === 'results' ? [{ label: 'Next ▶', type: 'next' }] : []; }

  tileList() {
    return this.tiles.map(l => ({ l: l.toUpperCase(), v: VALUES[l] }));
  }

  hostView() {
    return {
      type: 'wordbuilder',
      phase: this.phase,
      timeLeft: this.timeLeft(),
      round: this.round,
      rounds: this.setting('rounds'),
      tiles: this.tiles ? this.tileList() : [],
      submitted: this.words ? this.words.size : 0,
      results: this.phase === 'results' ? this.results : null,
      best: this.phase === 'results' ? { word: this.best.word.toUpperCase(), score: this.best.score } : null,
    };
  }

  playerView(id) {
    if (this.phase === 'over') return this.overPlayerView(id);
    if (this.phase === 'results') {
      const mine = this.words.get(id);
      return { screen: 'msg', title: `Round ${this.round} done!`, text: mine ? `Your best: ${mine.word.toUpperCase()} (${mine.score} points)` : 'No word this round.' };
    }
    const mine = this.words.get(id);
    return {
      screen: 'tiles',
      key: 'tiles' + this.round,
      title: `Round ${this.round} of ${this.setting('rounds')}`,
      tiles: this.tileList(),
      action: 'word',
      feedback: this.feedback.get(id) || 'Tap tiles to spell a word',
      best: mine ? `Your best: ${mine.word.toUpperCase()} (${mine.score})` : '',
    };
  }
}

module.exports = WordBuilder;
