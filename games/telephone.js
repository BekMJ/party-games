// Drawing Telephone: everyone starts a chain at the same time. Each chain begins
// with a phrase. The first player draws it, the next player sees only that drawing
// and writes what they think it is, the next draws THAT, and so on, passing the
// chains around the room. At the end the TV replays every chain step by step, and
// players tap ❤️ on their favorite moments (+50 points to whoever made them).
// Starting phrases live in content/telephone-prompts.json.
const { BaseGame, shuffle } = require('./base');
const PROMPTS = require('../content/telephone-prompts.json');

const WRITE_SECONDS = 30;
const REVEAL_SECONDS = 5;   // per step, when nobody presses Next
const LIKE_POINTS = 50;
const MAX_IMAGE = 150000;   // characters in a drawing's data URL

class Telephone extends BaseGame {
  static title = 'Drawing Telephone';
  static icon = '📞';
  static description = 'Draw a phrase, guess the drawing, draw the guess... then watch it all go wrong.';
  static minPlayers = 3;
  // Shown before the first game for anyone who hasn't played it yet
  static howTo = [
    "Everyone gets a phrase to draw on their phone.",
    "Your drawing goes to the next player, who guesses what it is. The next player draws THAT guess, and so on.",
    "At the end the TV replays every chain. Tap ❤️ on your favorite moments to give out points.",
  ];
  static settings = [
    { key: 'steps', label: 'Steps per chain', default: 6, options: [{ label: '4', value: 4 }, { label: '6', value: 6 }, { label: '8', value: 8 }] },
    { key: 'drawSeconds', label: 'Drawing time', default: 60, options: [{ label: '45s', value: 45 }, { label: '60s', value: 60 }, { label: '90s', value: 90 }] },
  ];

  start() {
    this.order = shuffle(this.connectedIds); // seat order; chains pass "to the left"
    const n = this.order.length;
    this.steps = Math.min(this.setting('steps'), n); // nobody works on the same chain twice
    this.chains = shuffle(PROMPTS).slice(0, n).map((phrase, i) => ({
      owner: this.order[i],
      entries: [{ kind: 'prompt', content: phrase, author: null }],
    }));
    this.step = -1;
    this.likes = new Map(); // "chain:entry" -> Set of player ids
    this.nextStep();
  }

  // Which chain does this player work on at the current step?
  chainFor(id) {
    const seat = this.order.indexOf(id);
    if (seat < 0) return null;
    const n = this.order.length;
    return this.chains[(seat - this.step + n * 10) % n];
  }

  get stepKind() { return this.step % 2 === 0 ? 'draw' : 'write'; }

  nextStep() {
    this.step++;
    if (this.step >= this.steps) return this.startReveal();
    this.submitted = new Map(); // playerId -> content
    this.phase = this.stepKind;
    this.setTimer(this.stepKind === 'draw' ? this.setting('drawSeconds') : WRITE_SECONDS, () => this.endStep());
  }

  endStep() {
    for (const id of this.order) {
      const chain = this.chainFor(id);
      const content = this.submitted.get(id);
      chain.entries.push({
        kind: this.stepKind,
        content: content !== undefined ? content : null, // null = ran out of time
        author: id,
      });
    }
    this.nextStep();
  }

  active() {
    return this.order.filter(id => this.room.player(id) && this.room.player(id).connected);
  }

  allIn() {
    const active = this.active();
    return active.length > 0 && active.every(id => this.submitted.has(id));
  }

  // ---- the big reveal ----
  startReveal() {
    this.phase = 'reveal';
    this.show = { chain: 0, entry: 0 };
    this.scheduleReveal();
  }

  scheduleReveal() {
    this.setTimer(REVEAL_SECONDS, () => this.advanceReveal());
  }

  advanceReveal() {
    const chain = this.chains[this.show.chain];
    if (this.show.entry < chain.entries.length - 1) {
      this.show.entry++;
    } else if (this.show.chain < this.chains.length - 1) {
      this.show = { chain: this.show.chain + 1, entry: 0 };
    } else {
      return this.finish();
    }
    this.scheduleReveal();
  }

  currentEntry() {
    return this.chains[this.show.chain].entries[this.show.entry];
  }

  // ---- input ----
  onAction(id, { type, value }) {
    if (type === 'revealAction') type = value; // the reveal screen's ❤️ / Next buttons share one action
    if (type === 'submit' && (this.phase === 'draw' || this.phase === 'write') && this.order.includes(id) && !this.submitted.has(id)) {
      let content;
      if (this.phase === 'draw') {
        if (typeof value !== 'string' || value.length > MAX_IMAGE || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(value)) return;
        content = value;
      } else {
        content = String(value || '').trim().slice(0, 60);
        if (!content) return;
      }
      this.submitted.set(id, content);
      if (this.allIn()) this.endStep();
    } else if (type === 'like' && this.phase === 'reveal') {
      const e = this.currentEntry();
      if (!e.author || e.author === id || e.content === null) return; // not the prompt, not yourself
      const key = `${this.show.chain}:${this.show.entry}`;
      if (!this.likes.has(key)) this.likes.set(key, new Set());
      if (this.likes.get(key).has(id)) return;
      this.likes.get(key).add(id);
      this.addScore(e.author, LIKE_POINTS);
    } else if (type === 'next' && this.phase === 'reveal' && this.room.vip && this.room.vip.id === id) {
      this.advanceReveal();
    } else {
      return;
    }
    this.update();
  }

  onHostAction({ type }) {
    if (type === 'next' && this.phase === 'reveal') this.advanceReveal();
  }

  onPlayerLeave() {
    if ((this.phase === 'draw' || this.phase === 'write') && this.allIn()) this.endStep();
  }

  // ---- views ----
  hostView() {
    const view = {
      type: 'telephone',
      phase: this.phase,
      timeLeft: this.timeLeft(),
      step: this.step,
      steps: this.steps,
      done: this.submitted ? this.submitted.size : 0,
      players: this.order ? this.active().length : 0,
    };
    if (this.phase === 'reveal') {
      const chain = this.chains[this.show.chain];
      const e = this.currentEntry();
      view.reveal = {
        chainNum: this.show.chain + 1,
        chainTotal: this.chains.length,
        owner: this.name(chain.owner),
        prompt: chain.entries[0].content,
        entryNum: this.show.entry,
        entryTotal: chain.entries.length - 1,
        kind: e.kind,
        content: e.content,
        author: e.author ? this.name(e.author) : null,
        // the step before, so the TV can show "X wrote → Y drew"
        prev: this.show.entry > 0 ? { kind: chain.entries[this.show.entry - 1].kind, content: chain.entries[this.show.entry - 1].content } : null,
        likes: (this.likes.get(`${this.show.chain}:${this.show.entry}`) || new Set()).size,
      };
      view.step = `${this.show.chain}:${this.show.entry}`; // changes every reveal step (for animations)
    }
    return view;
  }

  playerView(id) {
    if (this.phase === 'over') return this.overPlayerView(id);
    if (!this.order.includes(id)) return { screen: 'msg', title: 'Hang tight', text: 'Watch the TV! You can join the next game.' };
    if (this.phase === 'draw' || this.phase === 'write') {
      if (this.submitted.has(id)) return { screen: 'msg', title: 'Done! ✅', text: 'Waiting for the others...' };
      const chain = this.chainFor(id);
      const prev = chain.entries[chain.entries.length - 1];
      const stepText = `Step ${this.step + 1} of ${this.steps}`;
      if (this.phase === 'draw') {
        const phrase = prev.content === null ? 'anything you like (they ran out of time!)' : prev.content;
        return {
          screen: 'draw', submit: true, key: `tel${this.step}`, title: `Draw: ${phrase}`,
          text: stepText, action: 'submit', button: 'Done drawing',
        };
      }
      return {
        screen: 'text', key: `tel${this.step}`, title: 'What is this drawing?', text: stepText,
        image: prev.content, // null if they ran out of time
        action: 'submit', placeholder: 'Describe it in a few words...',
      };
    }
    if (this.phase === 'reveal') {
      const e = this.currentEntry();
      const key = `${this.show.chain}:${this.show.entry}`;
      const liked = (this.likes.get(key) || new Set()).has(id);
      const isVip = this.room.vip && this.room.vip.id === id;
      const canLike = e.author && e.author !== id && e.content !== null && !liked;
      const options = [];
      if (canLike) options.push({ label: '❤️ Love this one!', value: 'like' });
      if (isVip) options.push({ label: 'Next ▶', value: 'next' });
      if (!options.length) return { screen: 'msg', title: 'Watch the TV! 📺', text: liked ? '❤️ Liked!' : '' };
      return {
        screen: 'choice', key: 'rv' + key, title: 'Watch the TV! 📺',
        text: e.author ? `By ${this.name(e.author)}` : 'The starting phrase', action: 'revealAction', options,
      };
    }
    return { screen: 'msg', title: 'Drawing Telephone', text: '' };
  }
}

module.exports = Telephone;
