// Deep Cut: give the RAREST correct answer you can think of.
// Each prompt's answers are listed from most common to most obscure in
// content/deepcut.json. Points for a correct answer:
//   10 to 80 depending on how obscure it is, +20 if nobody else gave it.
const { BaseGame } = require('./base');
const { drawFresh } = require('./fresh');
const DATA = require('../content/deepcut.json');


const norm = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/^the\s+/, '').replace(/[^a-z0-9+#]/g, ''); // keeps + and # so "C++" and "C#" aren't both "C"

class DeepCut extends BaseGame {
  static title = 'Deep Cut';
  static icon = '🌊';
  static description = 'Give the rarest correct answer you can. Obvious answers score low!';
  static minPlayers = 1;
  // Shown before the first game for anyone who hasn't played it yet
  static howTo = [
    "The TV shows a prompt, like \"Name a country\".",
    "Type the rarest correct answer you can think of.",
    "Obvious answers score low and obscure ones score high. An answer nobody else gave gets a bonus.",
  ];
  static settings = [
    { key: 'questions', label: 'Questions', default: 7, options: [{ label: '5', value: 5 }, { label: '7', value: 7 }, { label: '10', value: 10 }] },
    { key: 'seconds', label: 'Answer time', default: 25, options: [{ label: '20s', value: 20 }, { label: '25s', value: 25 }, { label: '35s', value: 35 }] },
  ];

  start() {
    // Prompts nobody has played recently first, so Play again brings new ones.
    this.prompts = drawFresh('deepcut', DATA.prompts, this.setting('questions'), p => p.prompt);
    this.index = -1;
    this.nextPrompt();
  }

  nextPrompt() {
    this.index++;
    if (this.index >= this.prompts.length) return this.finish();
    const p = this.prompts[this.index];
    // lookup: any accepted spelling -> position in the list
    this.lookup = new Map();
    p.answers.forEach((a, i) => a.split('|').forEach(alt => this.lookup.set(norm(alt), i)));
    this.answers = new Map(); // id -> typed text
    this.results = null;
    this.phase = 'answer';
    this.setTimer(this.setting('seconds'), () => this.score());
  }

  get prompt() { return this.prompts[this.index]; }

  onAction(id, { type, value }) {
    if (type === 'answer' && this.phase === 'answer' && !this.answers.has(id)) {
      const text = String(value || '').trim().slice(0, 40);
      if (!text) return;
      this.answers.set(id, text);
      if (this.connectedIds.every(p => this.answers.has(p))) this.score();
      this.update();
    }
  }

  // The last player we were waiting on left: score now instead of waiting out the timer.
  onPlayerLeave() {
    const ids = this.connectedIds;
    if (this.phase === 'answer' && ids.length && ids.every(p => this.answers.has(p))) this.score();
  }

  score() {
    const list = this.prompt.answers;
    const pos = new Map([...this.answers].map(([id, t]) => [id, this.lookup.get(norm(t))]));
    const seen = new Map();
    for (const i of pos.values()) if (i !== undefined) seen.set(i, (seen.get(i) || 0) + 1);
    this.results = [...this.answers].map(([id, text]) => {
      const i = pos.get(id);
      if (i === undefined) return { name: this.name(id), text, valid: false, pts: 0 };
      const rarity = Math.round(10 + 70 * (list.length > 1 ? i / (list.length - 1) : 0));
      const unique = seen.get(i) === 1;
      const pts = rarity + (unique ? 20 : 0);
      this.addScore(id, pts);
      return { name: this.name(id), text: list[i].split('|')[0], valid: true, unique, pts };
    }).sort((a, b) => b.pts - a.pts);
    this.phase = 'results';
    this.setTimer(12, () => this.nextPrompt());
  }

  onHostAction({ type }) {
    if (type === 'next' && this.phase === 'results') this.nextPrompt();
  }

  hostControls() { return this.phase === 'results' ? [{ label: 'Next ▶', type: 'next' }] : []; }

  hostView() {
    const list = this.prompt ? this.prompt.answers : [];
    return {
      type: 'deepcut',
      phase: this.phase,
      timeLeft: this.timeLeft(),
      num: this.index + 1,
      total: this.prompts.length,
      prompt: this.prompt ? this.prompt.prompt : '',
      answered: this.answers ? this.answers.size : 0,
      players: this.connectedIds.length,
      results: this.phase === 'results' ? this.results : null,
      examples: this.phase === 'results'
        ? { common: list.slice(0, 3).map(a => a.split('|')[0]), rare: list.slice(-3).map(a => a.split('|')[0]) }
        : null,
    };
  }

  playerView(id) {
    if (this.phase === 'over') return this.overPlayerView(id);
    if (this.phase === 'results') {
      const r = this.results.find(x => x.name === this.name(id));
      if (!r) return { screen: 'msg', title: 'Too slow!', text: 'No answer this time.' };
      return {
        screen: 'msg',
        title: r.valid ? `+${r.pts} points` : 'Not on the list',
        text: r.valid ? `${r.text}${r.unique ? ' (nobody else said it! +20)' : ''}` : `"${r.text}" didn't count.`,
      };
    }
    if (this.answers.has(id)) return { screen: 'msg', title: 'Answer locked in', text: `You said: ${this.answers.get(id)}` };
    return {
      screen: 'text',
      key: 'deep' + this.index,
      title: `${this.num()} ${this.prompt.prompt}`,
      text: 'The rarer your answer, the more points!',
      action: 'answer',
      placeholder: 'Your answer...',
    };
  }

  num() { return `Q${this.index + 1}/${this.prompts.length}:`; }
}

DeepCut.norm = norm; // for the tests
module.exports = DeepCut;
