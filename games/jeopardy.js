// Jeopardy, played in turns, as individuals or in teams.
//
// First the VIP (or the TV) picks up to 5 categories. In team mode the players
// are split into teams at random (the VIP can reshuffle). A random player or
// team goes first, then turns go around in order:
//   1. Whoever's turn it is picks a clue on their phone and types the answer.
//      In a team, teammates take turns being the one who picks and types; the
//      rest of the team can help out loud.
//   2. Right: they win the clue's points. Wrong (or out of time): the NEXT player
//      or team gets one chance to steal it for the same points. Nobody loses points.
//   3. The answer is revealed and the turn passes on.
//
// Answers are checked with a forgiving spelling match. If it isn't a clear match,
// a judge (the VIP, or someone not on the answering side) sees the typed answer
// next to the correct one and taps Correct or Wrong. The judge has seen the
// answer, so they can't be the one who steals it.
//
// Betting is optional (off by default): Daily Doubles hide behind some harder
// clues (only the side whose turn it is plays them, after betting), and Final
// Jeopardy ends the game with a secret bet on one last clue.
//
// In team mode every member's score is the team's score, so the scoreboard and
// the game-over screen work unchanged.
//
// Questions live in content/jeopardy/, one file per category. Each clue has a
// difficulty "level" from 1 ($200) to 5 ($1000). Every game draws one random clue
// per level from each chosen category, preferring clues that haven't been played
// yet (see fresh.js). Final Jeopardy clues are in content/final-jeopardy.json.
const fs = require('fs');
const path = require('path');
const { BaseGame, shuffle, pick } = require('./base');
const { drawFresh } = require('./fresh');

const MAX_CATEGORIES = 5;
const LEVELS = [1, 2, 3, 4, 5];
const JUDGE_SECONDS = 20;        // for the judge to decide (then it counts as wrong)
const FINAL_JUDGE_SECONDS = 60;
const TEAMS = [
  { name: 'Red team', color: '#ff5468' },
  { name: 'Blue team', color: '#3d7bff' },
  { name: 'Green team', color: '#3ddc84' },
];
const BET_HELP = 'Bet some of your points: a right answer wins the bet, a wrong one loses it.';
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

const FINALS = (() => {
  try { return require('../content/final-jeopardy.json').clues || []; } catch { return []; }
})();

// One random clue from the pool that hasn't been played yet (see fresh.js).
const drawOne = (pool) => drawFresh('jeopardy', pool, 1, cl => cl.q)[0];

// ---- "does this typed answer look right?" (only a suggestion for the judge) ----
// "What is the Sun?", "sun" and "The Sun" all match "The Sun"; small typos are OK.
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
  .replace(/^(what|who|where|when)\s+(is|are|was|were)\s+/, '')
  .replace(/^(the|a|an)\s+/, '')
  .replace(/[^a-z0-9]/g, '');
function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}
function looksRight(typed, answer) {
  const t = norm(typed);
  const a = norm(answer);
  if (!t || !a) return false;
  if (t === a) return true;
  if (a.length >= 4 && t.includes(a)) return true;                          // "planet venus"
  if (a.length >= 5) return editDistance(t, a) <= (a.length >= 9 ? 2 : 1);  // small typos
  return false;
}


class Jeopardy extends BaseGame {
  static title = 'Jeopardy';
  static icon = '❓';
  static description = 'Take turns picking clues and typing answers, alone or in teams. Miss it and the next one can steal!';
  static minPlayers = 1;
  // Shown before the first game for anyone who hasn't played it yet
  static howTo = [
    "Play alone or in teams. A random player or team goes first, then turns go around in order.",
    "On your turn, pick a clue on your phone and type the answer. Teammates can help out loud.",
    "Right: you win the clue's points. Wrong: the next player or team gets one chance to steal it. Nobody loses points.",
    "If an answer isn't an exact match, the judge (the VIP) decides whether it counts.",
  ];
  static settings = [
    { key: 'teams', label: 'Play as', default: 0, options: [{ label: 'Individuals', value: 0 }, { label: '2 teams', value: 2 }, { label: '3 teams', value: 3 }] },
    { key: 'answerTime', label: 'Time to answer', default: 30, options: [{ label: '20s', value: 20 }, { label: '30s', value: 30 }, { label: '45s', value: 45 }] },
    { key: 'dailyDoubles', label: 'Daily Doubles (betting)', default: 0, options: [{ label: 'Off', value: 0 }, { label: '1', value: 1 }, { label: '2', value: 2 }] },
    { key: 'final', label: 'Final Jeopardy (betting)', default: false, options: [{ label: 'Off', value: false }, { label: 'On', value: true }] },
  ];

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
    this.board = this.selected.map(id => CATEGORIES.find(c => c.id === id)).map(cat => ({
      name: cat.name,
      clues: LEVELS.map(level => {
        const pool = cat.clues.filter(cl => cl.level === level);
        if (!pool.length) return null;
        const cl = drawOne(pool);
        return { ...cl, level, value: cl.value || level * 200, used: false, dd: false };
      }).filter(Boolean),
    }));
    // Hide Daily Doubles behind the harder clues ($600 and up).
    const hard = this.board.flatMap(c => c.clues.filter(cl => cl.level >= 3));
    shuffle(hard).slice(0, this.setting('dailyDoubles')).forEach(cl => { cl.dd = true; });
    this.finalClue = this.setting('final') && FINALS.length ? drawOne(FINALS) : null;
    this.makeSides();
    if (this.teamMode) {
      this.phase = 'teams'; // show the teams first; the VIP can reshuffle
      this.setTimer(20, () => this.startTurn());
    } else {
      this.startTurn();
    }
  }

  // ---- sides: one per player, or one per team ----
  makeSides() {
    const ids = shuffle(this.connectedIds);
    const n = Math.min(this.setting('teams'), ids.length);
    this.teamMode = n >= 2;
    if (this.teamMode) {
      this.sides = TEAMS.slice(0, n).map((t, i) => ({ id: 't' + i, name: t.name, color: t.color, members: [], next: 0, score: 0 }));
      ids.forEach((id, i) => this.sides[i % n].members.push(id));
    } else {
      this.sides = ids.map(id => ({ id, name: null, color: null, members: [id], next: 0, score: 0 }));
    }
    this.turn = 0; // index into sides: the order is already random
  }

  // Players who joined after the teams were made get a side too.
  addLatecomers() {
    for (const id of this.connectedIds) {
      if (this.sideOf(id)) continue;
      if (this.teamMode) {
        const side = [...this.sides].sort((a, b) => this.live(a).length - this.live(b).length)[0];
        side.members.push(id);
        const p = this.room.player(id);
        if (p) p.score = side.score; // a team shares one score
      } else {
        this.sides.push({ id, name: null, color: null, members: [id], next: 0, score: 0 });
      }
    }
  }

  sideOf(id) { return this.sides.find(s => s.members.includes(id)); }
  sideName(side) { return side.name || this.name(side.members[0]); }
  live(side) { return side.members.filter(id => this.room.player(id) && this.room.player(id).connected); }

  // The next member of a side to play (teammates take turns), skipping `exclude`.
  takeMember(side, exclude = []) {
    const live = this.live(side).filter(id => !exclude.includes(id));
    if (!live.length) return null;
    const id = live[side.next % live.length];
    side.next++;
    return id;
  }

  addSide(side, n) {
    side.score += n;
    side.members.forEach(id => this.addScore(id, n));
  }

  // The first side from `start` (going around) that has someone who can play.
  sideFrom(start, exclude = []) {
    for (let k = 0; k < this.sides.length; k++) {
      const side = this.sides[(start + k) % this.sides.length];
      if (this.live(side).some(id => !exclude.includes(id))) return side;
    }
    return null;
  }

  // ---- turns ----
  startTurn() {
    if (this.board.every(c => c.clues.every(cl => cl.used))) return this.startFinal();
    this.addLatecomers();
    const side = this.sideFrom(this.turn);
    if (!side) return this.finish();
    this.turnSide = side;
    this.turn = this.sides.indexOf(side);
    this.player = this.takeMember(side);
    this.phase = 'board';
    this.current = null;
    this.result = null;
    this.asking = null;
    this.judging = null;
    this.lastWrong = null;
    this.wager = 0;
    this.setTimer(30, () => this.autoPick()); // a slow picker gets a random clue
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
    this.current = { category: cat.name, value: clue.value, q: clue.q, a: clue.a, dd: clue.dd };
    this.seen = new Set(); // judges: they've seen the answer, so they can't steal it
    if (clue.dd) {
      this.phase = 'ddWager';
      return this.setTimer(20, () => this.placeWager(Math.min(this.current.value, this.ddMax())));
    }
    this.ask(this.turnSide, this.player, 'turn');
  }

  // `playerId` (for `side`) types an answer. kind: 'turn', 'steal' or 'dd'.
  ask(side, playerId, kind) {
    this.asking = { side, playerId, kind };
    this.judging = null;
    this.phase = 'answer';
    this.setTimer(this.setting('answerTime'), () => this.wrong(''));
  }

  submit(typed) {
    typed = String(typed || '').trim().slice(0, 60);
    if (!typed) return this.wrong('');
    if (looksRight(typed, this.current.a)) return this.right(typed);
    // Not a clear match: a judge decides.
    const judge = this.judgeFor(this.asking.side);
    this.judging = { typed, judge };
    this.seen.add(judge);
    this.phase = 'judge';
    this.setTimer(JUDGE_SECONDS, () => this.wrong(typed));
  }

  // Who decides whether an answer for `side` counts: the VIP if they're not on
  // that side; otherwise someone else, preferably not on the side that would
  // steal next. Playing alone, you judge yourself.
  judgeFor(side) {
    const others = this.connectedIds.filter(id => !side || !side.members.includes(id));
    if (!others.length) return this.asking ? this.asking.playerId : this.connectedIds[0];
    const vip = this.room.vip;
    if (vip && others.includes(vip.id)) return vip.id;
    const next = side ? this.sideFrom(this.sides.indexOf(side) + 1) : null;
    return others.find(id => !next || !next.members.includes(id)) || others[0];
  }

  right(typed) {
    const { side, playerId, kind } = this.asking;
    const value = kind === 'dd' ? this.wager : this.current.value;
    this.addSide(side, value);
    this.reveal({ winner: this.sideName(side), player: this.name(playerId), typed, value, kind });
  }

  wrong(typed) {
    const { side, playerId, kind } = this.asking;
    if (kind === 'dd') {
      this.addSide(side, -this.wager);
      return this.reveal({ winner: null, loser: this.sideName(side), player: this.name(playerId), typed, value: this.wager, kind });
    }
    this.lastWrong = { name: this.name(playerId), side: this.sideName(side), typed };
    if (kind === 'turn') {
      // One chance to steal, for the next side with someone who hasn't seen the answer.
      const exclude = [...this.seen];
      const stealer = this.sideFrom(this.sides.indexOf(side) + 1, exclude);
      if (stealer && stealer !== side) return this.ask(stealer, this.takeMember(stealer, exclude), 'steal');
    }
    this.reveal({ winner: null, player: this.name(playerId), typed, kind });
  }

  reveal(result) {
    this.phase = 'reveal';
    this.asking = null;
    this.judging = null;
    this.result = { ...result, answer: this.current.a };
    this.setTimer(7, () => this.nextTurn());
  }

  nextTurn() {
    this.turn = this.sides.indexOf(this.turnSide) + 1;
    this.startTurn();
  }

  // ---- Daily Double: the side whose turn it is bets, then answers alone ----
  // Bet up to your score, or up to $1000 if your score is lower.
  ddMax() { return Math.max(this.turnSide.score, 1000); }

  placeWager(amount) {
    this.wager = Math.max(0, Math.min(this.ddMax(), Math.round(Number(amount) || 0)));
    this.ask(this.turnSide, this.player, 'dd');
  }

  // ---- Final Jeopardy: each side bets secretly, then types one answer ----
  // In teams, one member types for the team (the team talks it over).
  startFinal() {
    this.addLatecomers();
    const sides = this.sides.filter(s => this.live(s).length);
    if (!this.finalClue || !sides.length) return this.finish();
    const players = new Map(sides.map(s => [this.takeMember(s), s])); // playerId -> side
    this.final = {
      players,
      wagers: new Map(),  // playerId -> bet
      answers: new Map(), // playerId -> typed answer
      marks: new Map(),   // playerId -> judged right?
      judge: null,
      results: null,
    };
    this.phase = 'finalWager';
    this.setTimer(30, () => this.startFinalAnswer());
  }

  finalActive() {
    return [...this.final.players.keys()].filter(id => this.room.player(id) && this.room.player(id).connected);
  }

  startFinalAnswer() {
    this.phase = 'finalAnswer';
    this.setTimer(40, () => this.startFinalJudge());
  }

  startFinalJudge() {
    const f = this.final;
    if (!f.answers.size) return this.revealFinal();
    for (const [id, typed] of f.answers) f.marks.set(id, looksRight(typed, this.finalClue.a)); // pre-ticked suggestions
    f.judge = this.judgeFor(null);
    this.phase = 'finalJudge';
    this.setTimer(FINAL_JUDGE_SECONDS, () => this.revealFinal());
  }

  revealFinal() {
    const f = this.final;
    f.results = [...f.players].map(([id, side]) => {
      const wager = f.wagers.get(id) || 0;
      const typed = f.answers.get(id);
      const right = typed !== undefined && f.marks.get(id) === true;
      this.addSide(side, right ? wager : -wager);
      return { name: this.sideName(side), player: this.name(id), answer: typed === undefined ? '(no answer)' : typed, right, wager };
    });
    this.phase = 'finalReveal';
    this.setTimer(15, () => this.finish());
  }

  // ---- input ----
  // Category picking and team shuffling, shared by the VIP's phone and the TV.
  // Returns true if handled.
  vipAction(type, value) {
    if (this.phase === 'setup') {
      if (type === 'toggleCat') this.toggleCategory(String(value));
      else if (type === 'randomCats') this.randomCategories();
      else if (type === 'startBoard') this.buildBoard();
      else return false;
      return true;
    }
    if (this.phase === 'teams') {
      if (type === 'shuffleTeams') this.makeSides();
      else if (type === 'teamsGo') this.startTurn();
      else return false;
      return true;
    }
    return false;
  }

  onHostAction({ type, value }) {
    if (this.vipAction(type, value)) return; // server.js broadcasts after host actions
    if (type === 'next' && this.phase === 'finalReveal') this.finish();
  }

  hostControls() {
    if (this.phase === 'teams') return [{ label: '🔀 Shuffle teams', type: 'shuffleTeams' }, { label: 'Start ▶', type: 'teamsGo' }];
    return this.phase === 'finalReveal' ? [{ label: 'See final scores ▶', type: 'next' }] : [];
  }

  onAction(id, { type, value }) {
    const isVip = this.room.vip && this.room.vip.id === id;
    const f = this.final;
    const a = this.asking;
    if (isVip && this.vipAction(type, value)) {
      // handled
    } else if (type === 'pick' && this.phase === 'board' && id === this.player) {
      const [ci, ri] = String(value).split('-').map(Number);
      this.choose(ci, ri);
    } else if (type === 'answer' && this.phase === 'answer' && a && id === a.playerId) {
      this.submit(value);
    } else if (type === 'judge' && this.phase === 'judge' && id === this.judging.judge) {
      if (value !== 'right' && value !== 'wrong') return;
      if (value === 'right') this.right(this.judging.typed); else this.wrong(this.judging.typed);
    } else if (type === 'wager' && this.phase === 'ddWager' && id === this.player) {
      this.placeWager(value);
    } else if (type === 'wager' && this.phase === 'finalWager' && f.players.has(id) && !f.wagers.has(id)) {
      f.wagers.set(id, Math.max(0, Math.min(Math.max(0, f.players.get(id).score), Math.round(Number(value) || 0))));
      if (this.finalActive().every(p => f.wagers.has(p))) this.startFinalAnswer();
    } else if (type === 'answer' && this.phase === 'finalAnswer' && f.players.has(id) && !f.answers.has(id)) {
      const typed = String(value || '').trim().slice(0, 60);
      if (!typed) return;
      f.answers.set(id, typed);
      if (this.finalActive().every(p => f.answers.has(p))) this.startFinalJudge();
    } else if (type === 'toggleFinal' && this.phase === 'finalJudge' && id === f.judge && f.answers.has(value)) {
      f.marks.set(value, !f.marks.get(value));
    } else if (type === 'finalJudged' && this.phase === 'finalJudge' && id === f.judge) {
      this.revealFinal();
    } else {
      return;
    }
    this.update();
  }

  onPlayerLeave(id) {
    const gone = (pid) => { const p = this.room.player(pid); return !p || !p.connected; };
    // The judge left: someone else takes over.
    if (this.judging && gone(this.judging.judge)) {
      this.judging.judge = this.judgeFor(this.asking.side);
      this.seen.add(this.judging.judge);
    }
    // The one picking or answering left: a teammate takes over, or the turn moves on.
    if ((this.phase === 'board' || this.phase === 'ddWager') && gone(this.player)) {
      const next = this.takeMember(this.turnSide);
      if (next) this.player = next;
      else if (this.phase === 'board') { this.nextTurn(); return; }
      else this.placeWager(0);
    }
    if (this.phase === 'answer' && this.asking && gone(this.asking.playerId)) {
      const next = this.takeMember(this.asking.side, [...this.seen]);
      if (next) this.asking.playerId = next; else this.wrong('');
    }
    if (!this.final) return;
    const f = this.final;
    if (this.phase === 'finalJudge' && gone(f.judge)) f.judge = this.judgeFor(null);
    // A team's typer left during Final Jeopardy: a teammate takes over.
    for (const [pid, side] of [...f.players]) {
      if (!gone(pid)) continue;
      const next = this.takeMember(side);
      if (!next || f.players.has(next)) continue;
      f.players.delete(pid);
      f.players.set(next, side);
      if (f.wagers.has(pid)) f.wagers.set(next, f.wagers.get(pid));
    }
    const active = this.finalActive();
    if (this.phase === 'finalWager' && active.every(p => f.wagers.has(p))) this.startFinalAnswer();
    else if (this.phase === 'finalAnswer' && active.every(p => f.answers.has(p))) this.startFinalJudge();
  }

  // ---- views ----
  publicBoard() {
    if (!this.board) return [];
    // Daily Doubles stay secret until picked.
    return this.board.map(c => ({ name: c.name, clues: c.clues.map(cl => ({ value: cl.value, used: cl.used })) }));
  }

  // Every category with whether it's picked, for the setup screens.
  categoryList() {
    return CATEGORIES.map(c => ({ id: c.id, name: c.name, on: this.selected.includes(c.id) }));
  }

  sideList() {
    if (!this.sides) return null;
    return this.sides.map(s => ({
      name: this.sideName(s),
      color: s.color,
      score: s.score,
      members: s.members.map(id => this.name(id)),
      turn: s === this.turnSide,
    }));
  }

  // "Ann" or "Ann (Red team)"
  who(playerId, side) {
    return this.teamMode && side ? `${this.name(playerId)} (${side.name})` : this.name(playerId);
  }

  hostView() {
    const c = this.current;
    const f = this.final;
    const j = this.judging;
    const a = this.asking;
    return {
      type: 'jeopardy',
      phase: this.phase,
      timeLeft: this.timeLeft(),
      teamMode: !!this.teamMode,
      sides: this.sideList(),
      turn: this.turnSide ? this.sideName(this.turnSide) : null,
      player: this.player ? this.name(this.player) : null, // the TV names the team alongside
      vip: this.room.vip ? this.room.vip.name : null,
      categories: this.phase === 'setup' ? this.categoryList() : null,
      selectedCount: this.selected.length,
      maxCategories: MAX_CATEGORIES,
      board: this.publicBoard(),
      clue: c && {
        category: c.category,
        value: c.value,
        q: this.phase === 'ddWager' ? null : c.q, // hidden until the bet is in
      },
      wager: this.wager,
      betHelp: BET_HELP,
      asking: a && { player: this.who(a.playerId, a.side), side: this.sideName(a.side), kind: a.kind },
      // What they typed and who's judging. The correct answer stays off the TV
      // until the clue is over: someone may still steal it.
      judging: j && a && { player: this.who(a.playerId, a.side), typed: j.typed, judge: this.name(j.judge) },
      lastWrong: this.lastWrong,
      result: this.result,
      final: f && {
        category: this.finalClue.category,
        q: this.phase === 'finalWager' ? null : this.finalClue.q,
        answer: this.phase === 'finalReveal' ? this.finalClue.a : null,
        judge: f.judge ? this.name(f.judge) : null,
        wagered: f.wagers.size,
        answered: f.answers.size,
        total: this.finalActive().length,
        results: f.results,
      },
    };
  }

  playerView(id) {
    const c = this.current;
    const f = this.final;
    const j = this.judging;
    const a = this.asking;
    const mySide = this.sides && this.sideOf(id);
    const team = this.teamMode && mySide ? ` (${mySide.name})` : '';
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
      case 'teams': {
        if (!mySide) return { screen: 'msg', title: 'Teams', text: 'You\'ll join a team at the next turn.' };
        const mates = mySide.members.filter(m => m !== id).map(m => this.name(m));
        return {
          screen: 'msg',
          title: `You're on the ${mySide.name}!`,
          text: mates.length ? `With ${mates.join(', ')}. Look at the TV.` : 'Look at the TV.',
        };
      }
      case 'board':
        if (id === this.player) {
          return { screen: 'board', title: this.teamMode ? `Your turn for the ${this.turnSide.name}! Pick a clue` : 'Your turn! Pick a clue', action: 'pick', board: this.publicBoard() };
        }
        return { screen: 'msg', title: `${this.sideName(this.turnSide)}'s turn`, text: `${this.name(this.player)} is picking a clue...` };
      case 'answer': {
        const title = `${c.category} – ${a.kind === 'dd' ? `bet $${this.wager}` : '$' + c.value}`;
        if (id === a.playerId) {
          const head = a.kind === 'steal' ? '🦹 Steal it! Type your answer' : a.kind === 'dd' ? `🎯 For $${this.wager}: type your answer` : 'Your turn! Type your answer';
          return {
            screen: 'text', key: 'ans' + a.kind + c.q, title: head, text: c.q,
            action: 'answer', placeholder: 'Your answer...',
          };
        }
        if (mySide === a.side) return { screen: 'msg', title: `Help ${this.name(a.playerId)}!`, text: `${c.q}  •  Talk it over: they're typing for your team.` };
        const what = a.kind === 'steal' ? 'is trying to steal it' : 'is answering';
        return { screen: 'msg', title, text: `${c.q}  •  ${this.who(a.playerId, a.side)} ${what}...` };
      }
      case 'judge':
        if (id === j.judge) return this.judgeView(a, j);
        if (id === a.playerId) return { screen: 'msg', title: 'Answer sent', text: `"${j.typed}": waiting for ${this.name(j.judge)} to judge...` };
        return { screen: 'msg', title: `${this.name(a.playerId)} said "${j.typed}"`, text: `${this.name(j.judge)} is judging...` };
      case 'ddWager':
        if (id === this.player) {
          return {
            screen: 'wager', key: 'dd' + c.q, title: '🎯 Daily Double!',
            text: `Category: ${c.category}. Only you${this.teamMode ? ' and your team' : ''} can answer, and nobody can steal. ${BET_HELP}`,
            action: 'wager', max: this.ddMax(), start: c.value,
          };
        }
        return { screen: 'msg', title: '🎯 Daily Double!', text: `${this.name(this.player)}${team && mySide === this.turnSide ? ' (your team)' : ''} is placing a bet...` };
      case 'reveal': {
        const r = this.result;
        if (r.kind === 'dd') {
          return { screen: 'msg', title: r.winner ? `${r.winner} won $${r.value}!` : `${r.loser} lost $${r.value}`, text: `Answer: ${r.answer}` };
        }
        const how = r.kind === 'steal' ? ' (stolen!)' : '';
        return { screen: 'msg', title: r.winner ? `${r.winner} got it${how}! +$${r.value}` : 'Nobody got it', text: `Answer: ${r.answer}` };
      }
      case 'finalWager': {
        if (!f.players.has(id)) return this.finalWatch(id, 'is placing your team\'s bet');
        if (f.wagers.has(id)) return { screen: 'msg', title: `Bet locked: $${f.wagers.get(id)}`, text: 'Waiting for the others...' };
        return {
          screen: 'wager', key: 'final', title: '🏁 Final Jeopardy',
          text: `Category: ${this.finalClue.category}. ${BET_HELP} Nobody else sees it.${this.teamMode ? ' You\'re betting for your team.' : ''}`,
          action: 'wager', max: Math.max(0, f.players.get(id).score), start: 0,
        };
      }
      case 'finalAnswer':
        if (!f.players.has(id)) return this.finalWatch(id, 'is typing your team\'s answer');
        if (f.answers.has(id)) return { screen: 'msg', title: 'Answer locked in', text: `"${f.answers.get(id)}": waiting for the others...` };
        return {
          screen: 'text', key: 'finalAns', title: '🏁 Final Jeopardy', text: this.finalClue.q,
          action: 'answer', placeholder: 'Your answer...',
        };
      case 'finalJudge':
        if (id === f.judge) {
          return {
            screen: 'multi', title: 'You\'re the judge ⚖️',
            text: `Correct answer: ${this.finalClue.a}. Tap everyone who got it right (✓ = right), then Done.`,
            action: 'toggleFinal',
            options: [...f.answers].map(([pid, typed]) => ({ label: `${this.sideName(f.players.get(pid))}: ${typed}`, value: pid, on: f.marks.get(pid) })),
            buttons: [{ label: 'Done ✔', action: 'finalJudged', primary: true }],
          };
        }
        return { screen: 'msg', title: 'Final Jeopardy', text: `${this.name(f.judge)} is checking the answers...` };
      case 'finalReveal': {
        const side = mySide && f.results && f.results.find(r => r.name === this.sideName(mySide));
        return {
          screen: 'msg',
          title: side ? (side.right ? `Right! +$${side.wager}` : `Wrong: -$${side.wager}`) : 'Final Jeopardy',
          text: `Answer: ${this.finalClue.a}`,
        };
      }
    }
    return { screen: 'msg', title: 'Jeopardy', text: '' };
  }

  // A teammate's phone in Final Jeopardy while someone else bets or answers for the team.
  finalWatch(id, doing) {
    const side = this.sideOf(id);
    const typer = side && [...this.final.players].find(([, s]) => s === side);
    if (!typer) return { screen: 'msg', title: 'Final Jeopardy', text: 'Watch the TV!' };
    const q = this.phase === 'finalAnswer' ? `${this.finalClue.q}  •  ` : `Category: ${this.finalClue.category}  •  `;
    return { screen: 'msg', title: `Help ${this.name(typer[0])}!`, text: `${q}${this.name(typer[0])} ${doing}. Talk it over!` };
  }

  // The judge's phone: the typed answer next to the right one, and two big buttons.
  judgeView(a, j) {
    const self = j.judge === a.playerId;
    return {
      screen: 'choice', key: 'judge' + this.current.q + j.typed,
      title: self ? 'Judge your own answer ⚖️' : 'You\'re the judge ⚖️',
      text: `${self ? 'You' : this.who(a.playerId, a.side)} answered: "${j.typed}"  •  Correct answer: ${this.current.a}`
        + '  •  Not an exact match. Close enough?',
      action: 'judge',
      options: [
        { label: '✅ Counts', value: 'right' },
        { label: '❌ Wrong', value: 'wrong' },
      ],
    };
  }
}

Jeopardy.looksRight = looksRight; // for the tests
module.exports = Jeopardy;
