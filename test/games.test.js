// Game logic, tested directly with a fake room (no server, no timers firing).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Keep Jeopardy's "already played" file out of the real data folder.
process.env.PG_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-games-'));
// (Jeopardy saves in the background, so clean up only as the process exits.)
process.on('exit', () => fs.rmSync(process.env.PG_DATA_DIR, { recursive: true, force: true }));

const { startGame } = require('./helpers');
const Jeopardy = require('../games/jeopardy');
const Bluff = require('../games/bluff');
const Telephone = require('../games/telephone');
const Imposter = require('../games/imposter');
const DeepCut = require('../games/deepcut');
const Drawing = require('../games/drawing');
const WordGrid = require('../games/wordgrid');
const WordBuilder = require('../games/wordbuilder');

// Run a test body with a game, always clearing its timers afterwards.
function withGame(G, names, settings, fn) {
  const { room, game } = startGame(G, names, settings);
  try { fn(game, room); } finally { game.destroy(); }
}

test('settings fall back to defaults', () => {
  withGame(WordGrid, ['Ann'], {}, (g) => {
    assert.strictEqual(g.setting('rounds'), 2);
    assert.strictEqual(g.setting('seconds'), 90);
  });
  withGame(WordGrid, ['Ann'], { rounds: 3 }, (g) => assert.strictEqual(g.setting('rounds'), 3));
});

test('game over screen offers Play again to the VIP only', () => {
  withGame(WordGrid, ['Ann', 'Ben'], {}, (g) => {
    g.finish();
    const vip = g.playerView('Ann');
    assert.strictEqual(vip.action, 'afterGame');
    assert.deepStrictEqual(vip.options.map(o => o.value), ['again', 'lobby']);
    assert.strictEqual(g.playerView('Ben').screen, 'msg');
  });
});

test.describe('Jeopardy', () => {
  test('VIP picks up to 5 categories; others cannot', () => {
    withGame(Jeopardy, ['Ann', 'Ben'], {}, (g) => {
      assert.strictEqual(g.phase, 'setup');
      for (const id of ['science', 'movies', 'history', 'sports', 'music', 'space']) g.onAction('Ann', { type: 'toggleCat', value: id });
      assert.strictEqual(g.selected.length, 5);
      g.onAction('Ben', { type: 'toggleCat', value: 'music' });
      assert.ok(g.selected.includes('music'), 'non-VIP toggles are ignored');
      g.onAction('Ann', { type: 'startBoard' });
      assert.strictEqual(g.phase, 'board');
      assert.strictEqual(g.board.length, 5);
      assert.deepStrictEqual(g.board[0].clues.map(c => c.value), [200, 400, 600, 800, 1000]);
    });
  });

  test('starting with nothing picked uses 5 random categories', () => {
    withGame(Jeopardy, ['Ann'], {}, (g) => {
      g.onHostAction({ type: 'startBoard' });
      assert.strictEqual(g.board.length, 5);
    });
  });

  test('back-to-back games draw different clues', () => {
    const qs = (g) => g.board.flatMap(c => c.clues.map(x => x.q));
    let first;
    withGame(Jeopardy, ['Ann'], {}, (g) => {
      ['science', 'movies'].forEach(id => g.onAction('Ann', { type: 'toggleCat', value: id }));
      g.onAction('Ann', { type: 'startBoard' });
      first = new Set(qs(g));
    });
    withGame(Jeopardy, ['Ann'], {}, (g) => {
      ['science', 'movies'].forEach(id => g.onAction('Ann', { type: 'toggleCat', value: id }));
      g.onAction('Ann', { type: 'startBoard' });
      assert.strictEqual(qs(g).filter(q => first.has(q)).length, 0);
    });
  });

  // Pick the first open clue for whoever's turn it is; returns that clue's value.
  const pickFirst = (g, dd = false) => {
    let pos;
    g.board.forEach((c, ci) => c.clues.forEach((x, ri) => { if (!pos && !x.used && x.dd === dd) pos = `${ci}-${ri}`; }));
    const [ci, ri] = pos.split('-').map(Number);
    const value = g.board[ci].clues[ri].value;
    g.onAction(g.player, { type: 'pick', value: pos });
    return value;
  };

  test('betting is off by default: no Daily Doubles, no Final Jeopardy', () => {
    withGame(Jeopardy, ['Ann', 'Ben'], {}, (g) => {
      g.onAction('Ann', { type: 'startBoard' });
      assert.strictEqual(g.board.flatMap(c => c.clues).filter(x => x.dd).length, 0);
      g.board.forEach(c => c.clues.forEach(x => { x.used = true; }));
      g.startTurn();
      assert.strictEqual(g.phase, 'over');
    });
  });

  test('turns: only the player whose turn it is picks and answers; right scores, then the turn passes', () => {
    withGame(Jeopardy, ['Ann', 'Ben', 'Cat'], {}, (g, room) => {
      g.onAction('Ann', { type: 'startBoard' });
      assert.strictEqual(g.phase, 'board');
      const first = g.player;
      const other = ['Ann', 'Ben', 'Cat'].find(x => x !== first);
      g.onAction(other, { type: 'pick', value: '0-0' });
      assert.strictEqual(g.phase, 'board', 'not their turn');
      assert.strictEqual(g.playerView(first).screen, 'board');
      const value = pickFirst(g);
      assert.strictEqual(g.phase, 'answer');
      g.onAction(other, { type: 'answer', value: g.current.a });
      assert.strictEqual(g.phase, 'answer', 'only the player whose turn it is answers');
      g.onAction(first, { type: 'answer', value: g.current.a });
      assert.strictEqual(g.phase, 'reveal', 'a clear match needs no judge');
      assert.strictEqual(room.player(first).score, value);
      g.nextTurn();
      assert.notStrictEqual(g.player, first, 'the turn moves on');
    });
  });

  test('wrong answer: the next player gets one chance to steal, and nobody loses points', () => {
    withGame(Jeopardy, ['Ann', 'Ben', 'Cat'], {}, (g, room) => {
      g.onAction('Ann', { type: 'startBoard' });
      const first = g.player;
      const value = pickFirst(g);
      g.wrong('');                                   // out of time
      assert.strictEqual(g.phase, 'answer');
      assert.strictEqual(g.asking.kind, 'steal');
      const thief = g.asking.playerId;
      assert.notStrictEqual(thief, first);
      assert.strictEqual(g.sideOf(thief), g.sides[(g.sides.indexOf(g.turnSide) + 1) % 3], 'the next side steals');
      g.onAction(thief, { type: 'answer', value: g.current.a });
      assert.strictEqual(g.phase, 'reveal');
      assert.strictEqual(room.player(thief).score, value);
      assert.strictEqual(room.player(first).score, 0);
      assert.strictEqual(g.result.kind, 'steal');
    });
  });

  test('unclear answers go to a judge on another side, who then cannot steal', () => {
    withGame(Jeopardy, ['Ann', 'Ben', 'Cat'], {}, (g) => {
      g.onAction('Ann', { type: 'startBoard' });
      while (g.player === 'Ann') { g.nextTurn(); }  // make sure the VIP (Ann) isn't answering
      const first = g.player;
      pickFirst(g);
      g.onAction(first, { type: 'answer', value: 'pancakes' });
      assert.strictEqual(g.phase, 'judge');
      assert.strictEqual(g.judging.judge, 'Ann', 'the VIP judges');
      assert.ok(g.playerView('Ann').text.includes(g.current.a), 'the judge sees the correct answer');
      assert.ok(!JSON.stringify(g.hostView()).includes(JSON.stringify(g.current.a)), 'the TV does not');
      g.onAction(first, { type: 'judge', value: 'right' });
      assert.strictEqual(g.phase, 'judge', 'only the judge decides');
      g.onAction('Ann', { type: 'judge', value: 'wrong' });
      assert.strictEqual(g.asking.kind, 'steal');
      assert.notStrictEqual(g.asking.playerId, 'Ann', 'the judge has seen the answer, so someone else steals');
      assert.notStrictEqual(g.asking.playerId, first);
    });
  });

  test('teams: everyone is on a team, teammates take turns, and the team shares one score', () => {
    withGame(Jeopardy, ['Ann', 'Ben', 'Cat', 'Dan'], { teams: 2 }, (g, room) => {
      g.onAction('Ann', { type: 'startBoard' });
      assert.strictEqual(g.phase, 'teams');
      assert.deepStrictEqual(g.sides.map(s => s.members.length), [2, 2]);
      g.onAction('Ann', { type: 'teamsGo' });
      assert.strictEqual(g.phase, 'board');
      const team = g.turnSide;
      const firstPicker = g.player;
      const value = pickFirst(g);
      g.onAction(firstPicker, { type: 'answer', value: g.current.a });
      for (const id of team.members) assert.strictEqual(room.player(id).score, value, 'both teammates get the points');
      g.nextTurn();
      assert.notStrictEqual(g.turnSide, team, 'the other team goes next');
      g.nextTurn();
      assert.strictEqual(g.turnSide, team);
      assert.notStrictEqual(g.player, firstPicker, 'a different teammate picks this time');
    });
  });

  test('two teams: a wrong answer can be stolen even though the VIP judges', () => {
    withGame(Jeopardy, ['Ann', 'Ben', 'Cat', 'Dan'], { teams: 2 }, (g) => {
      g.onAction('Ann', { type: 'startBoard' });
      g.onAction('Ann', { type: 'teamsGo' });
      while (g.sideOf('Ann') === g.turnSide) g.nextTurn(); // Ann's team steals
      pickFirst(g);
      g.onAction(g.player, { type: 'answer', value: 'pancakes' });
      assert.strictEqual(g.judging.judge, 'Ann');
      g.onAction('Ann', { type: 'judge', value: 'wrong' });
      assert.strictEqual(g.asking.kind, 'steal');
      assert.strictEqual(g.sideOf(g.asking.playerId), g.sideOf('Ann'));
      assert.notStrictEqual(g.asking.playerId, 'Ann', "Ann's teammate types the steal");
    });
  });

  test('Daily Double: bet is capped and explained, right answer wins the bet, no steal', () => {
    withGame(Jeopardy, ['Ann', 'Ben'], { dailyDoubles: 2 }, (g) => {
      g.onAction('Ann', { type: 'startBoard' });
      const dds = g.board.flatMap(c => c.clues.filter(x => x.dd));
      assert.strictEqual(dds.length, 2);
      assert.ok(dds.every(x => x.level >= 3), 'Daily Doubles hide behind $600+ clues');
      const p = g.player;
      pickFirst(g, true);
      assert.strictEqual(g.phase, 'ddWager');
      assert.strictEqual(g.hostView().clue.q, null, 'question hidden until the bet is in');
      assert.match(g.playerView(p).text, /right answer wins the bet/);
      g.onAction(p, { type: 'wager', value: 99999 });
      assert.strictEqual(g.wager, 1000, 'capped at $1000 when your score is lower');
      g.onAction(p, { type: 'answer', value: 'pancakes' });
      assert.strictEqual(g.phase, 'judge');
      g.onAction(g.judging.judge, { type: 'judge', value: 'wrong' });
      assert.strictEqual(g.phase, 'reveal', 'nobody steals a Daily Double');
      assert.strictEqual(g.room.player(p).score, -1000);
    });
  });

  test('Final Jeopardy in teams: one bet and one answer per team', () => {
    withGame(Jeopardy, ['Ann', 'Ben', 'Cat', 'Dan'], { teams: 2, final: true }, (g, room) => {
      g.onAction('Ann', { type: 'startBoard' });
      g.onAction('Ann', { type: 'teamsGo' });
      const [t0, t1] = g.sides;
      g.addSide(t0, 1000);
      g.board.forEach(c => c.clues.forEach(x => { x.used = true; }));
      g.startTurn();
      assert.strictEqual(g.phase, 'finalWager');
      assert.strictEqual(g.final.players.size, 2);
      const [[p0], [p1]] = [...g.final.players].sort((a, b) => g.sides.indexOf(a[1]) - g.sides.indexOf(b[1]));
      const mate = t0.members.find(id => id !== p0);
      assert.strictEqual(g.playerView(mate).screen, 'msg', 'teammates help, the typer bets');
      g.onAction(p0, { type: 'wager', value: 800 });
      g.onAction(p1, { type: 'wager', value: 500 });
      assert.strictEqual(g.final.wagers.get(p1), 0, 'a team with no points bets $0');
      assert.strictEqual(g.phase, 'finalAnswer');
      g.onAction(p0, { type: 'answer', value: g.finalClue.a });
      g.onAction(p1, { type: 'answer', value: 'no idea' });
      assert.strictEqual(g.phase, 'finalJudge');
      g.onAction(g.final.judge, { type: 'finalJudged' });
      assert.strictEqual(g.phase, 'finalReveal');
      for (const id of t0.members) assert.strictEqual(room.player(id).score, 1800);
      for (const id of t1.members) assert.strictEqual(room.player(id).score, 0);
    });
  });

  test('the spelling match forgives small differences', () => {
    const ok = Jeopardy.looksRight;
    assert.ok(ok('What is the Sun?', 'The Sun'));
    assert.ok(ok('sun', 'The Sun'));
    assert.ok(ok('Leonardo da vinci', 'Leonardo da Vinci'));
    assert.ok(ok('Leonardo da Vinchi', 'Leonardo da Vinci'));
    assert.ok(!ok('Mars', 'Venus'));
    assert.ok(!ok('', 'Venus'));
  });
});

test.describe('Bluff', () => {
  test('rejects the real answer, hides your own fake, scores fooling and finding', () => {
    withGame(Bluff, ['A', 'B', 'C'], {}, (g, room) => {
      g.onAction('A', { type: 'lie', value: `The ${g.prompt.a.toUpperCase()}!` });
      assert.match(g.feedback.get('A'), /real answer/);
      g.onAction('A', { type: 'lie', value: 'Wombat' });
      g.onAction('B', { type: 'lie', value: 'the wombat' }); // same fake: shared credit
      g.onAction('C', { type: 'lie', value: 'Moose' });
      assert.strictEqual(g.phase, 'vote');
      assert.strictEqual(g.options.length, 3);
      const idx = (t) => g.options.findIndex(o => (t === true ? o.truth : o.text === t));
      assert.ok(g.playerView('A').options.every(o => o.label !== 'Wombat'), 'own fake not offered');
      g.onAction('A', { type: 'vote', value: idx(true) });
      g.onAction('B', { type: 'vote', value: idx('Moose') });
      g.onAction('C', { type: 'vote', value: idx('Wombat') });
      assert.strictEqual(g.phase, 'reveal');
      assert.deepStrictEqual(room.players.map(p => p.score), [150, 50, 50]);
    });
  });
});

test.describe('Drawing Telephone', () => {
  test('chains pass around and nobody works on the same chain twice', () => {
    withGame(Telephone, ['A', 'B', 'C', 'D'], { steps: 8 }, (g) => {
      assert.strictEqual(g.steps, 4, 'capped at the number of players');
      const img = 'data:image/jpeg;base64,AAAA';
      while (g.phase === 'draw' || g.phase === 'write') {
        const ids = g.order.map(id => g.chains.indexOf(g.chainFor(id)));
        assert.strictEqual(new Set(ids).size, 4, 'each player has a different chain');
        const kind = g.phase;
        g.order.forEach(id => g.onAction(id, { type: 'submit', value: kind === 'draw' ? img : `guess ${id}` }));
      }
      assert.strictEqual(g.phase, 'reveal');
      for (const c of g.chains) {
        const authors = c.entries.slice(1).map(e => e.author);
        assert.strictEqual(new Set(authors).size, authors.length);
        assert.deepStrictEqual(c.entries.map(e => e.kind), ['prompt', 'draw', 'write', 'draw', 'write']);
      }
    });
  });

  test('rejects anything that is not an image', () => {
    withGame(Telephone, ['A', 'B', 'C'], {}, (g) => {
      g.onAction('A', { type: 'submit', value: 'javascript:alert(1)' });
      assert.ok(!g.submitted.has('A'));
    });
  });
});

test.describe('ending rounds when players leave', () => {
  test('Imposter starts the vote when the last unready player leaves', () => {
    withGame(Imposter, ['A', 'B', 'C', 'D'], {}, (g, room) => {
      ['A', 'B', 'C'].forEach(id => g.onAction(id, { type: 'ready' }));
      assert.strictEqual(g.phase, 'clues');
      room.player('D').connected = false;
      g.onPlayerLeave('D');
      assert.strictEqual(g.phase, 'vote');
    });
  });

  test('Deep Cut scores when the last player who has not answered leaves', () => {
    withGame(DeepCut, ['A', 'B'], {}, (g, room) => {
      g.onAction('A', { type: 'answer', value: 'Egypt' });
      room.player('B').connected = false;
      g.onPlayerLeave('B');
      assert.strictEqual(g.phase, 'results');
    });
  });

  test('Draw & Guess skips a drawer who leaves while choosing', () => {
    withGame(Drawing, ['A', 'B', 'C'], {}, (g, room) => {
      const drawer = g.drawer;
      room.player(drawer).connected = false;
      g.onPlayerLeave(drawer);
      assert.strictEqual(g.phase, 'choose');
      assert.notStrictEqual(g.drawer, drawer);
    });
  });
});

test.describe('Word Grid', () => {
  test('swiped words must use touching squares, each once', () => {
    const cells = 'catsdogsabcdefgh'.split('');
    assert.strictEqual(WordGrid.spell(cells, [0, 1, 2]), 'cat');
    assert.strictEqual(WordGrid.spell(cells, [0, 5, 10]), 'coc', 'diagonals touch');
    assert.strictEqual(WordGrid.spell(cells, [0, 2]), null, 'a gap');
    assert.strictEqual(WordGrid.spell(cells, [0, 1, 0]), null, 'the same square twice');
    assert.strictEqual(WordGrid.spell(cells, [3, 4]), null, 'the end of one row does not touch the next');
    assert.strictEqual(WordGrid.spell(cells, ['x']), null);
  });

  test('a swiped path that spells a word counts', () => {
    withGame(WordGrid, ['Ann'], {}, (g) => {
      const word = [...g.solutions].find(w => w.length === 3 && !w.includes('qu'));
      // find a path for it
      let path = null;
      const walk = (p) => {
        if (path) return;
        if (p.length === word.length) { if (WordGrid.spell(g.cells, p) === word) path = p; return; }
        for (let i = 0; i < 16; i++) if (g.cells[i] === word[p.length] && WordGrid.spell(g.cells, [...p, i])) walk([...p, i]);
      };
      walk([]);
      assert.ok(path, 'found a path for ' + word);
      assert.strictEqual(g.playerView('Ann').screen, 'trace');
      g.onAction('Ann', { type: 'path', value: path });
      assert.deepStrictEqual(g.found.get('Ann'), [word]);
      g.onAction('Ann', { type: 'path', value: [0, 15] });
      assert.match(g.feedback.get('Ann'), /must touch/);
    });
  });
});

test.describe('Word Builder', () => {
  const S = WordBuilder.SIZE, M = Math.floor(S / 2);
  const empty = () => Array.from({ length: S }, () => Array(S).fill(null));

  test('the first word covers the middle; later words join on; every word formed counts', () => {
    const E = WordBuilder.evaluate;
    const b = empty();
    assert.match(E(b, [{ r: 0, c: 0, l: 'a' }, { r: 0, c: 1, l: 't' }]).error, /middle/);
    assert.match(E(b, [{ r: M, c: M - 1, l: 'c' }, { r: M, c: M + 1, l: 't' }]).error, /gaps/);
    assert.match(E(b, [{ r: M, c: M, l: 'c' }, { r: M + 1, c: M + 1, l: 't' }]).error, /one line/);
    const first = E(b, [{ r: M, c: M - 1, l: 'c' }, { r: M, c: M, l: 'a' }, { r: M, c: M + 1, l: 't' }]);
    assert.strictEqual(first.score, 10, 'CAT = 3+1+1, doubled by the middle square');
    b[M][M - 1] = 'c'; b[M][M] = 'a'; b[M][M + 1] = 't';
    assert.match(E(b, [{ r: 0, c: 0, l: 'a' }, { r: 0, c: 1, l: 't' }]).error, /join/);
    const plural = E(b, [{ r: M, c: M + 2, l: 's' }]);
    assert.deepStrictEqual(plural.words.map(w => w.word), ['cats']);
    assert.strictEqual(plural.score, 6, 'bonus squares only count the first time');
    assert.match(E(b, [{ r: M + 1, c: M - 1, l: 'q' }]).error, /isn't a word/);
    const cross = E(b, [{ r: M - 1, c: M + 1, l: 'a' }, { r: M + 1, c: M + 1, l: 'o' }]);
    assert.match(cross.error, /ATO/);
  });

  test('turns: only the player whose turn it is plays; a good word scores and refills the rack', () => {
    withGame(WordBuilder, ['Ann', 'Ben'], {}, (g, room) => {
      const p = g.player;
      const other = p === 'Ann' ? 'Ben' : 'Ann';
      assert.strictEqual(g.racks.get(p).length, 7);
      g.racks.set(p, ['c', 'a', 't', 'e', 'e', 'e', 'e']);
      const word = [{ i: 0, r: M, c: M - 1 }, { i: 1, r: M, c: M }, { i: 2, r: M, c: M + 1 }];
      g.onAction(other, { type: 'play', value: word });
      assert.strictEqual(g.board[M][M], null, 'not their turn');
      g.onAction(p, { type: 'play', value: [{ i: 0, r: 0, c: 0 }, { i: 1, r: 0, c: 1 }] });
      assert.match(g.feedback.get(p), /middle/);
      assert.strictEqual(g.player, p, 'a bad word keeps the turn');
      g.onAction(p, { type: 'play', value: word });
      assert.strictEqual(room.player(p).score, 10);
      assert.strictEqual(g.racks.get(p).length, 7);
      assert.strictEqual(g.player, other);
      assert.strictEqual(g.playerView(other).myTurn, true);
      g.onAction(other, { type: 'pass' });
      assert.strictEqual(g.player, p);
    });
  });

  test('the game ends after the chosen number of turns each', () => {
    withGame(WordBuilder, ['Ann', 'Ben'], { turns: 4 }, (g) => {
      for (let k = 0; k < 8; k++) g.onAction(g.player, { type: k % 2 ? 'swap' : 'pass' });
      assert.strictEqual(g.phase, 'over');
    });
  });
});

test.describe('fresh prompts on Play again', () => {
  test('Bluff and Deep Cut do not repeat prompts in back-to-back games', () => {
    for (const [G, key] of [[Bluff, (g) => g.prompts.map(p => p.q)], [DeepCut, (g) => g.prompts.map(p => p.prompt)]]) {
      let first;
      withGame(G, ['Ann', 'Ben'], {}, (g) => { first = new Set(key(g)); });
      withGame(G, ['Ann', 'Ben'], {}, (g) => {
        assert.strictEqual(key(g).filter(q => first.has(q)).length, 0, G.title);
      });
    }
  });

  test('Bluff shows every answer the same way, so typing style gives nothing away', () => {
    withGame(Bluff, ['Ann', 'Ben', 'Cat'], {}, (g) => {
      g.onAction('Ann', { type: 'lie', value: 'a pink  pony.' });
      g.onAction('Ben', { type: 'lie', value: 'Blue Moose' });
      g.onAction('Cat', { type: 'lie', value: 'grey goose' });
      assert.strictEqual(g.phase, 'vote');
      const shown = g.hostView().options;
      assert.ok(shown.includes('A PINK PONY'));
      assert.ok(shown.every(o => o === o.toUpperCase()));
    });
  });
});
