// Draw & Guess: each player takes a turn drawing on their phone. The drawing
// shows up live on the TV, and everyone else types guesses on their phones.
// Faster guesses score more; the drawer earns points for each correct guess.
// Words live in content/drawing-words.json.
const { BaseGame, shuffle } = require('./base');
const WORDS = require('../content/drawing-words.json');

const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');

class Drawing extends BaseGame {
  static title = 'Draw & Guess';
  static icon = '🎨';
  static description = 'One player draws on their phone, everyone else races to guess.';
  static minPlayers = 2;
  // Shown before the first game for anyone who hasn't played it yet
  static howTo = [
    "Each turn, one player picks a word and draws it on their phone.",
    "The drawing shows up live on the TV. Everyone else types guesses.",
    "Faster guesses score more, and the drawer scores for every correct guess.",
  ];
  static settings = [
    { key: 'seconds', label: 'Drawing time', default: 80, options: [{ label: '60s', value: 60 }, { label: '80s', value: 80 }, { label: '100s', value: 100 }] },
    { key: 'turns', label: 'Turns each', default: 1, options: [{ label: '1', value: 1 }, { label: '2', value: 2 }, { label: '3', value: 3 }] },
  ];

  get drawSeconds() { return this.setting('seconds'); }

  start() {
    // Everyone draws once per lap, in a fresh random order each lap.
    const ids = this.connectedIds;
    this.order = Array.from({ length: this.setting('turns') }, () => shuffle(ids)).flat();
    this.turn = -1;
    this.usedWords = new Set();
    this.nextTurn();
  }

  nextTurn() {
    this.turn++;
    while (this.turn < this.order.length && !this.isConnected(this.order[this.turn])) this.turn++;
    if (this.turn >= this.order.length || this.connectedIds.length < 2) return this.finish();
    this.drawer = this.order[this.turn];
    this.word = null;
    this.strokes = [];
    this.feed = [];
    this.guessed = new Map(); // playerId -> points
    if (WORDS.length - this.usedWords.size < 3) this.usedWords.clear(); // long game: allow repeats
    this.options = shuffle(WORDS.filter(w => !this.usedWords.has(w))).slice(0, 3);
    this.phase = 'choose';
    this.room.toHost('clear');
    this.setTimer(15, () => this.beginDrawing(this.options[0]));
  }

  isConnected(id) {
    const p = this.room.player(id);
    return p && p.connected;
  }

  beginDrawing(word) {
    this.word = word;
    this.usedWords.add(word);
    this.phase = 'drawing';
    this.setTimer(this.drawSeconds, () => this.endTurn());
  }

  endTurn() {
    this.phase = 'reveal';
    this.setTimer(6, () => this.nextTurn());
  }

  guessers() {
    return this.connectedIds.filter(id => id !== this.drawer);
  }

  hint() {
    // "hot dog" -> "_ _ _   _ _ _" (non-breaking spaces so a word never wraps in the middle)
    if (!this.word) return '';
    return this.word.split(' ').map(w => w.replace(/./g, '_').split('').join(' ')).join('   ');
  }

  onAction(id, { type, value }) {
    if (type === 'chooseWord' && this.phase === 'choose' && id === this.drawer && this.options.includes(value)) {
      this.beginDrawing(value);
      return this.update();
    }
    if (this.phase !== 'drawing') return;

    if (type === 'stroke' && id === this.drawer) {
      // stroke = [x0, y0, x1, y1, color, width] with coordinates 0..1
      if (!Array.isArray(value) || value.length !== 6 || this.strokes.length > 20000) return;
      const s = value.slice(0, 4).map(Number);
      if (s.some(n => !Number.isFinite(n))) return;
      const stroke = [...s, String(value[4]).slice(0, 9), Math.min(0.1, Math.max(0.001, Number(value[5]) || 0.01))];
      this.strokes.push(stroke);
      this.room.toHost('stroke', stroke); // live, no full re-render
      return;
    }
    if (type === 'clear' && id === this.drawer) {
      this.strokes = [];
      this.room.toHost('clear');
      return;
    }
    if (type === 'guess' && id !== this.drawer && !this.guessed.has(id)) {
      const text = String(value || '').trim().slice(0, 40);
      if (!text) return;
      if (norm(text) === norm(this.word)) {
        const pts = 50 + Math.round(100 * this.timeLeft() / (this.drawSeconds * 1000));
        this.guessed.set(id, pts);
        this.addScore(id, pts);
        this.addScore(this.drawer, 50);
        this.feed.push({ name: this.name(id), correct: true });
        if (this.guessers().every(g => this.guessed.has(g))) this.endTurn();
      } else {
        this.feed.push({ name: this.name(id), text });
      }
      this.feed = this.feed.slice(-8);
      this.update();
    }
  }

  onPlayerLeave(id) {
    if (id === this.drawer) {
      if (this.phase === 'choose') this.nextTurn(); // never picked a word: skip their turn
      else if (this.phase === 'drawing') this.endTurn();
    } else if (this.phase === 'drawing' && this.guessers().every(g => this.guessed.has(g))) {
      this.endTurn(); // everyone still here has already guessed it
    }
  }

  // The TV keeps the picture itself, fed by live 'stroke' events. It only needs the
  // whole thing again after it (re)connects, instead of inside every state update.
  syncHost() {
    this.room.toHost('strokes', { turn: this.turn, strokes: this.strokes || [] });
  }

  onHostAction({ type }) {
    if (type === 'syncStrokes') this.syncHost(); // the TV noticed it's missing strokes
  }

  hostView() {
    return {
      type: 'drawing',
      phase: this.phase,
      timeLeft: this.timeLeft(),
      turn: this.turn,
      drawer: this.name(this.drawer),
      hint: this.hint(),
      word: this.phase === 'reveal' ? this.word : null,
      feed: this.feed,
      strokeCount: this.strokes ? this.strokes.length : 0,
      guessedCount: this.guessed ? this.guessed.size : 0,
      guesserCount: this.guessers().length,
    };
  }

  playerView(id) {
    const drawerName = this.name(this.drawer);
    switch (this.phase) {
      case 'over':
        return this.overPlayerView(id);
      case 'choose':
        if (id === this.drawer) {
          return {
            screen: 'choice', title: 'Your turn to draw! Pick a word:', action: 'chooseWord',
            options: this.options.map(w => ({ label: w, value: w })),
          };
        }
        return { screen: 'msg', title: 'Get ready to guess', text: `${drawerName} is picking a word...` };
      case 'drawing':
        if (id === this.drawer) {
          return {
            screen: 'draw', key: 'draw' + this.turn, title: `Draw: ${this.word}`,
            text: `${this.guessed.size}/${this.guessers().length} guessed`,
          };
        }
        if (this.guessed.has(id)) return { screen: 'msg', title: 'You got it!', text: `+${this.guessed.get(id)} points` };
        return {
          screen: 'text', key: 'guess' + this.turn, title: `Guess ${drawerName}'s drawing!`,
          text: this.hint(), mono: true, action: 'guess', placeholder: 'Type a guess...',
        };
      case 'reveal':
        return { screen: 'msg', title: 'Time\'s up!', text: `The word was: ${this.word}` };
    }
    return { screen: 'msg', title: 'Draw & Guess', text: '' };
  }
}

module.exports = Drawing;
