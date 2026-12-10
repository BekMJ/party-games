// Jeopardy: the picker chooses a clue on their phone, everyone races to BUZZ,
// the buzzer picks the answer from 4 choices. Right = +value, wrong = -value.
// Questions live in content/jeopardy.json.
const { BaseGame, shuffle, pick } = require('./base');
const data = require('../content/jeopardy.json');

class Jeopardy extends BaseGame {
  static title = 'Jeopardy';
  static icon = '❓';
  static description = 'Pick a clue, buzz in first, answer on your phone.';
  static minPlayers = 1;

  start() {
    this.board = data.categories.map(c => ({
      name: c.name,
      clues: c.clues.map((cl, i) => ({ ...cl, value: cl.value || (i + 1) * 200, used: false })),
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

  onAction(id, { type, value }) {
    if (type === 'pick' && this.phase === 'board' && id === this.picker) {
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
    return this.board.map(c => ({ name: c.name, clues: c.clues.map(cl => ({ value: cl.value, used: cl.used })) }));
  }

  hostView() {
    const c = this.current;
    return {
      type: 'jeopardy',
      phase: this.phase,
      timeLeft: this.timeLeft(),
      picker: this.name(this.picker),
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
