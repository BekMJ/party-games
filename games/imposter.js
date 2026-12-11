// Imposter: everyone sees the secret word except the imposter, who only sees
// the category. Players take turns saying one clue out loud, then vote on
// their phones. If the imposter is caught they get one chance to guess the word.
// Words live in content/imposter-words.json.
const { BaseGame, shuffle, pick } = require('./base');
const DATA = require('../content/imposter-words.json');


class Imposter extends BaseGame {
  static title = 'Imposter';
  static icon = '🕵️';
  static description = 'Everyone knows the secret word... except the imposter. Give clues, then vote!';
  static minPlayers = 3;
  // Shown before the first game for anyone who hasn't played it yet
  static howTo = [
    "Everyone gets the same secret word on their phone... except the imposter, who only sees the category.",
    "Take turns saying one clue word out loud. Imposter: blend in!",
    "Then everyone votes for who they think the imposter is.",
    "If the imposter gets caught, they get one guess at the word to steal the win.",
  ];
  static settings = [
    { key: 'rounds', label: 'Rounds', default: 3, options: [{ label: '2', value: 2 }, { label: '3', value: 3 }, { label: '4', value: 4 }, { label: '5', value: 5 }] },
  ];

  start() {
    this.round = 0;
    this.nextRound();
  }

  nextRound() {
    this.round++;
    const ids = this.connectedIds;
    if (this.round > this.setting('rounds') || ids.length < 3) return this.finish();
    this.participants = ids;
    this.imposter = pick(ids);
    const cat = pick(DATA.categories);
    this.category = cat.name;
    this.word = pick(cat.words);
    this.catWords = cat.words;
    this.order = shuffle(ids);
    if (this.order[0] === this.imposter) this.order.push(this.order.shift()); // imposter never goes first
    this.ready = new Set();
    this.votes = new Map();
    this.audienceVotes = new Map(); // audience member id -> suspect (just for fun, no points)
    this.voteCounts = null;
    this.result = null;
    this.phase = 'clues';
    this.setTimer(180, () => this.startVote());
  }

  active() {
    return this.participants.filter(id => this.room.player(id) && this.room.player(id).connected);
  }

  startVote() {
    this.phase = 'vote';
    this.setTimer(45, () => this.tally());
  }

  tally() {
    const counts = new Map(this.participants.map(id => [id, 0]));
    for (const [voter, target] of this.votes) {
      counts.set(target, (counts.get(target) || 0) + 1);
      if (target === this.imposter) this.addScore(voter, 100);
    }
    const max = Math.max(...counts.values());
    const top = [...counts].filter(([, n]) => n === max).map(([id]) => id);
    this.voteCounts = this.participants
      .map(id => ({ name: this.name(id), votes: counts.get(id), isImposter: id === this.imposter }))
      .sort((a, b) => b.votes - a.votes);
    const caught = max > 0 && top.length === 1 && top[0] === this.imposter;
    if (caught) {
      this.phase = 'guess';
      const others = shuffle(this.catWords.filter(w => w !== this.word)).slice(0, 5);
      this.guessOptions = shuffle([this.word, ...others]);
      this.setTimer(20, () => this.resolveGuess(null));
    } else {
      this.addScore(this.imposter, 300);
      this.result = { caught: false };
      this.toReveal();
    }
  }

  resolveGuess(guess) {
    const right = guess === this.word;
    if (right) this.addScore(this.imposter, 200);
    this.result = { caught: true, guess, guessedRight: right };
    this.toReveal();
  }

  toReveal() {
    this.phase = 'reveal';
    this.setTimer(15, () => this.nextRound());
  }

  onAction(id, { type, value }) {
    const isVip = this.room.vip && this.room.vip.id === id;
    if (type === 'ready' && this.phase === 'clues' && this.participants.includes(id)) {
      this.ready.add(id);
      if (this.active().every(a => this.ready.has(a))) this.startVote();
    } else if (type === 'vote' && this.phase === 'vote' && this.participants.includes(id)
      && this.participants.includes(value) && value !== id) {
      this.votes.set(id, value);
      if (this.active().every(a => this.votes.has(a))) this.tally();
    } else if (type === 'guessWord' && this.phase === 'guess' && id === this.imposter) {
      this.resolveGuess(value);
    } else if (type === 'next' && this.phase === 'reveal' && isVip) {
      this.nextRound();
    } else {
      return;
    }
    this.update();
  }

  // Someone disconnected or left: don't make everyone wait out the timer for them.
  onPlayerLeave(id) {
    const active = this.active();
    if (this.phase === 'clues' && active.length && active.every(a => this.ready.has(a))) this.startVote();
    else if (this.phase === 'vote' && active.length && active.every(a => this.votes.has(a))) this.tally();
    else if (this.phase === 'guess' && id === this.imposter) this.resolveGuess(null);
  }

  // ---- audience: they vote along, and the TV shows who they suspected ----
  audienceView() {
    if (this.phase !== 'vote') return null; // default "you're in the audience" screen
    return {
      screen: 'choice', key: 'aud' + this.round, title: 'Audience vote: who is the imposter?',
      text: 'Just for fun: the TV shows what the audience thinks.', action: 'vote',
      options: this.participants.map(p => ({ label: this.name(p), value: p })),
    };
  }

  onAudienceAction(id, { type, value }) {
    if (type === 'vote' && this.phase === 'vote' && this.participants.includes(value)) {
      this.audienceVotes.set(id, value);
      this.update();
    }
  }

  // The audience's favorite suspect: {name, votes, total} or null
  audienceSuspect() {
    if (!this.audienceVotes || !this.audienceVotes.size) return null;
    const counts = new Map();
    for (const v of this.audienceVotes.values()) counts.set(v, (counts.get(v) || 0) + 1);
    const [id, votes] = [...counts].sort((a, b) => b[1] - a[1])[0];
    return { name: this.name(id), votes, total: this.audienceVotes.size, right: id === this.imposter };
  }

  // (in 'reveal' the VIP's phone already has a Next button)
  hostControls() { return this.phase === 'clues' ? [{ label: 'Start the vote now', type: 'forceVote' }] : []; }

  onHostAction({ type }) {
    if (type === 'forceVote' && this.phase === 'clues') this.startVote();
    else if (type === 'next' && this.phase === 'reveal') this.nextRound();
  }

  outcomeText() {
    const imp = this.name(this.imposter);
    if (!this.result) return '';
    if (!this.result.caught) return `${imp} was the imposter and got away with it! (+300)`;
    if (this.result.guessedRight) return `${imp} was caught... but guessed the word "${this.word}"! (+200)`;
    return `${imp} was caught and didn't guess the word. Crew wins!`;
  }

  hostView() {
    const showSecret = this.phase === 'guess' || this.phase === 'reveal';
    return {
      type: 'imposter',
      phase: this.phase,
      timeLeft: this.timeLeft(),
      round: this.round,
      rounds: this.setting('rounds'),
      category: this.category,
      order: (this.order || []).map(id => this.name(id)),
      readyCount: this.ready ? this.ready.size : 0,
      votedCount: this.votes ? this.votes.size : 0,
      total: this.participants ? this.active().length : 0,
      voteCounts: showSecret ? this.voteCounts : null,
      audienceSuspect: showSecret ? this.audienceSuspect() : null,
      audienceVoted: this.audienceVotes ? this.audienceVotes.size : 0,
      imposter: showSecret ? this.name(this.imposter) : null,
      word: this.phase === 'reveal' ? this.word : null,
      outcome: this.phase === 'reveal' ? this.outcomeText() : null,
    };
  }

  playerView(id) {
    if (this.phase === 'over') return this.overPlayerView(id);
    if (!this.participants.includes(id)) return { screen: 'msg', title: 'Hang tight', text: 'You\'ll join next round.' };
    const isImp = id === this.imposter;
    switch (this.phase) {
      case 'clues':
        return {
          screen: 'role',
          key: 'role' + this.round,
          title: `Round ${this.round} of ${this.setting('rounds')}`,
          secret: isImp ? 'You are the IMPOSTER' : this.word,
          secretSub: isImp ? `Category: ${this.category}. Blend in!` : `Category: ${this.category}`,
          imposter: isImp,
          text: 'Take turns saying ONE word clue out loud (order is on the TV).',
          action: 'ready',
          button: 'Ready to vote',
          done: this.ready.has(id) ? 'Waiting for everyone to be ready...' : null,
        };
      case 'vote':
        if (this.votes.has(id)) return { screen: 'msg', title: 'Vote locked in', text: 'Waiting for the others...' };
        return {
          screen: 'choice', title: 'Who is the imposter?', action: 'vote',
          options: this.participants.filter(p => p !== id).map(p => ({ label: this.name(p), value: p })),
        };
      case 'guess':
        if (isImp) {
          return {
            screen: 'choice', title: 'You were caught!', text: 'Guess the secret word to steal points:',
            action: 'guessWord', options: this.guessOptions.map(w => ({ label: w, value: w })),
          };
        }
        return { screen: 'msg', title: `${this.name(this.imposter)} was caught!`, text: 'They\'re trying to guess the word...' };
      case 'reveal': {
        const view = { screen: 'msg', title: `The word was "${this.word}"`, text: this.outcomeText() };
        if (this.room.vip && this.room.vip.id === id) {
          return { ...view, screen: 'choice', action: 'next', options: [{ label: this.round >= this.setting('rounds') ? 'See results' : 'Next round', value: 1 }] };
        }
        return view;
      }
    }
    return { screen: 'msg', title: 'Imposter', text: '' };
  }
}

module.exports = Imposter;
