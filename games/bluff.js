// Bluff: the TV shows a true but strange fact with a blank. Everyone secretly
// writes a FAKE answer meant to sound real. Then all the fakes are mixed with the
// real answer, and everyone votes for the one they think is true.
//   Find the truth: +100.   Each player your fake fools: +50.
//   The audience (people who joined a full room) votes too: +25 per audience fool.
// Prompts live in content/bluff.json.
const { BaseGame, shuffle } = require('./base');
const { drawFresh } = require('./fresh');
const DATA = require('../content/bluff.json');

const TRUTH_POINTS = 100;
const FOOL_POINTS = 50;
const AUDIENCE_FOOL_POINTS = 25;

// "The Unicorn!" and "unicorn" count as the same answer.
const norm = (s) => String(s).toLowerCase().trim()
  .replace(/^(the|a|an)\s+/, '').replace(/[^a-z0-9]/g, '');

// Every answer is shown the same way (capitals, single spaces, no full stop at the
// end), so nobody can spot the real one by how it was typed.
const show = (s) => String(s).trim().replace(/\s+/g, ' ').replace(/[.!]+$/, '').toUpperCase();

class Bluff extends BaseGame {
  static title = 'Bluff';
  static icon = '🤥';
  static description = 'Write fake answers to strange facts. Fool your friends, find the truth!';
  static minPlayers = 2;
  // Shown before the first game for anyone who hasn't played it yet
  static howTo = [
    "The TV shows a strange but true fact with a blank.",
    "Write a FAKE answer that sounds real.",
    "Then pick the one you think is true: +100 for finding the truth, +50 for every player your fake fools.",
  ];
  static settings = [
    { key: 'rounds', label: 'Rounds', default: 7, options: [{ label: '5', value: 5 }, { label: '7', value: 7 }, { label: '10', value: 10 }] },
    { key: 'seconds', label: 'Writing time', default: 60, options: [{ label: '45s', value: 45 }, { label: '60s', value: 60 }, { label: '90s', value: 90 }] },
  ];

  start() {
    // Prompts nobody has played recently first, so Play again brings new ones.
    this.prompts = drawFresh('bluff', DATA.prompts, this.setting('rounds'), p => p.q);
    this.index = -1;
    this.nextRound();
  }

  get prompt() { return this.prompts[this.index]; }

  nextRound() {
    this.index++;
    if (this.index >= this.prompts.length || this.connectedIds.length < 2) return this.finish();
    this.participants = this.connectedIds;
    this.lies = new Map();       // playerId -> fake answer (as typed)
    this.feedback = new Map();   // playerId -> message about their last submission
    this.votes = new Map();      // playerId -> option index
    this.audienceVotes = new Map();
    this.options = null;
    this.results = null;
    this.phase = 'write';
    this.setTimer(this.setting('seconds'), () => this.startVote());
  }

  isTruth(text) {
    const n = norm(text);
    return [this.prompt.a, ...(this.prompt.alts || [])].some(t => norm(t) === n);
  }

  active() {
    return this.participants.filter(id => this.room.player(id) && this.room.player(id).connected);
  }

  startVote() {
    // One option per distinct fake (two identical fakes share the credit), plus the truth.
    const byText = new Map();
    for (const [id, text] of this.lies) {
      const key = norm(text);
      if (!byText.has(key)) byText.set(key, { text, authors: [] });
      byText.get(key).authors.push(id);
    }
    this.options = shuffle([{ text: this.prompt.a, authors: [], truth: true }, ...byText.values()]);
    if (this.options.length < 2) return this.reveal(); // nobody wrote anything
    this.phase = 'vote';
    this.setTimer(30, () => this.reveal());
  }

  reveal() {
    const pickers = (i) => [...this.votes].filter(([, v]) => v === i).map(([id]) => id);
    const audience = (i) => [...this.audienceVotes.values()].filter(v => v === i).length;
    const points = new Map();
    const give = (id, n) => { points.set(id, (points.get(id) || 0) + n); this.addScore(id, n); };
    this.results = (this.options || [{ text: this.prompt.a, authors: [], truth: true }]).map((o, i) => {
      const who = pickers(i);
      const aud = audience(i);
      if (o.truth) who.forEach(id => give(id, TRUTH_POINTS));
      else for (const author of o.authors) give(author, who.length * FOOL_POINTS + aud * AUDIENCE_FOOL_POINTS);
      return {
        text: show(o.text),
        truth: !!o.truth,
        authors: o.authors.map(id => this.name(id)),
        pickers: who.map(id => this.name(id)),
        audience: aud,
      };
    }).sort((a, b) => (a.truth - b.truth) || (b.pickers.length - a.pickers.length)); // truth last, for drama
    this.points = points;
    this.phase = 'reveal';
    this.setTimer(14, () => this.nextRound());
  }

  // ---- input ----
  onAction(id, { type, value }) {
    if (type === 'lie' && this.phase === 'write' && this.participants.includes(id)) {
      const text = String(value || '').trim().slice(0, 40);
      if (!text) return;
      if (this.isTruth(text)) {
        this.feedback.set(id, 'That\'s the real answer! Write a fake one instead.');
      } else {
        this.lies.set(id, text);
        this.feedback.delete(id);
        if (this.active().every(p => this.lies.has(p))) this.startVote();
      }
    } else if (type === 'vote' && this.phase === 'vote' && this.participants.includes(id)) {
      const i = Number(value);
      const o = this.options[i];
      if (!o || o.authors.includes(id)) return; // can't vote for your own fake
      this.votes.set(id, i);
      if (this.active().every(p => this.votes.has(p))) this.reveal();
    } else {
      return;
    }
    this.update();
  }

  onAudienceAction(id, { type, value }) {
    const i = Number(value);
    if (type === 'vote' && this.phase === 'vote' && this.options[i]) {
      this.audienceVotes.set(id, i);
      this.update();
    }
  }

  onHostAction({ type }) {
    if (type === 'next' && this.phase === 'reveal') this.nextRound();
  }

  hostControls() { return this.phase === 'reveal' ? [{ label: 'Next ▶', type: 'next' }] : []; }

  onPlayerLeave() {
    const active = this.active();
    if (!active.length) return;
    if (this.phase === 'write' && active.every(p => this.lies.has(p))) this.startVote();
    else if (this.phase === 'vote' && active.every(p => this.votes.has(p))) this.reveal();
  }

  // ---- views ----
  hostView() {
    return {
      type: 'bluff',
      phase: this.phase,
      timeLeft: this.timeLeft(),
      num: this.index + 1,
      total: this.prompts.length,
      prompt: this.prompt ? this.prompt.q : '',
      written: this.lies ? this.lies.size : 0,
      voted: this.votes ? this.votes.size : 0,
      players: this.participants ? this.active().length : 0,
      audienceVoted: this.audienceVotes ? this.audienceVotes.size : 0,
      options: this.phase === 'vote' ? this.options.map(o => show(o.text)) : null,
      results: this.phase === 'reveal' ? this.results : null,
    };
  }

  playerView(id) {
    if (this.phase === 'over') return this.overPlayerView(id);
    if (!this.participants.includes(id)) return { screen: 'msg', title: 'Hang tight', text: 'You\'ll join next round.' };
    const q = this.prompt.q;
    switch (this.phase) {
      case 'write':
        if (this.lies.has(id)) return { screen: 'msg', title: 'Fake locked in 🤫', text: `"${this.lies.get(id)}"` };
        return {
          screen: 'text', key: 'bluff' + this.index, title: q,
          text: 'Write a FAKE answer that sounds real. Every answer is shown in capitals, so nobody can tell which is yours.', action: 'lie',
          placeholder: 'Your fake answer...', feedback: this.feedback.get(id) || '',
        };
      case 'vote': {
        if (this.votes.has(id)) return { screen: 'msg', title: 'Vote locked in', text: 'Waiting for the others...' };
        return {
          screen: 'choice', key: 'bv' + this.index, title: 'Which one is TRUE?', text: q, action: 'vote',
          options: this.options.map((o, i) => ({ label: show(o.text), value: i, disabled: o.authors.includes(id) }))
            .filter(o => !o.disabled), // your own fake isn't shown
        };
      }
      case 'reveal': {
        const pts = (this.points && this.points.get(id)) || 0;
        return { screen: 'msg', title: pts ? `+${pts} points` : 'No points this time', text: `The truth: ${show(this.prompt.a)}` };
      }
    }
    return { screen: 'msg', title: 'Bluff', text: '' };
  }

  audienceView() {
    if (this.phase !== 'vote') return null;
    return {
      screen: 'choice', key: 'abv' + this.index, title: 'Audience: which one is TRUE?', text: this.prompt.q, action: 'vote',
      options: this.options.map((o, i) => ({ label: show(o.text), value: i })),
    };
  }
}

module.exports = Bluff;
