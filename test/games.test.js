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

  test('Daily Double: bet is capped, right answer wins the bet', () => {
    withGame(Jeopardy, ['Ann', 'Ben'], { dailyDoubles: 2 }, (g, room) => {
      g.onAction('Ann', { type: 'startBoard' });
      const dds = g.board.flatMap(c => c.clues.filter(x => x.dd));
      assert.strictEqual(dds.length, 2);
      assert.ok(dds.every(x => x.level >= 3), 'Daily Doubles hide behind $600+ clues');
      let pos;
      g.board.forEach((c, ci) => c.clues.forEach((x, ri) => { if (x.dd && !pos) pos = `${ci}-${ri}`; }));
      g.picker = 'Ann';
      g.onAction('Ann', { type: 'pick', value: pos });
      assert.strictEqual(g.phase, 'ddWager');
      assert.strictEqual(g.hostView().clue.q, null, 'question hidden until the bet is in');
      g.onAction('Ben', { type: 'wager', value: 500 });
      assert.strictEqual(g.phase, 'ddWager', 'only the picker can bet');
      g.onAction('Ann', { type: 'wager', value: 99999 });
      assert.strictEqual(g.wager, 1000, 'capped at $1000 when your score is lower');
      g.onAction('Ann', { type: 'answer', value: 'something' });
      assert.strictEqual(g.phase, 'ddJudge');
      assert.strictEqual(g.judging.judge, 'Ben', 'Ann is the VIP and answering, so Ben judges');
      g.onAction('Ann', { type: 'judge', value: 'right' });
      assert.strictEqual(g.phase, 'ddJudge', 'you cannot judge your own answer when someone else can');
      g.onAction('Ben', { type: 'judge', value: 'right' });
      assert.strictEqual(room.player('Ann').score, 1000);
    });
  });

  test('Final Jeopardy: secret bets, nobody bets more than they have', () => {
    withGame(Jeopardy, ['Ann', 'Ben'], { final: true }, (g, room) => {
      g.onAction('Ann', { type: 'startBoard' });
      g.board.forEach(c => c.clues.forEach(x => { x.used = true; }));
      room.player('Ann').score = 1000;
      room.player('Ben').score = -400;
      g.toBoard();
      assert.strictEqual(g.phase, 'finalWager');
      g.onAction('Ann', { type: 'wager', value: 800 });
      g.onAction('Ben', { type: 'wager', value: 500 });
      assert.strictEqual(g.final.wagers.get('Ben'), 0, 'negative score means a $0 bet');
      assert.strictEqual(g.phase, 'finalAnswer');
      g.onAction('Ann', { type: 'answer', value: g.finalClue.a });   // pre-ticked as right
      g.onAction('Ben', { type: 'answer', value: 'no idea' });
      assert.strictEqual(g.phase, 'finalJudge');
      assert.strictEqual(g.final.judge, 'Ann');
      assert.strictEqual(g.final.marks.get('Ann'), true);
      assert.strictEqual(g.final.marks.get('Ben'), false);
      g.onAction('Ben', { type: 'finalJudged' });
      assert.strictEqual(g.phase, 'finalJudge', 'only the judge finishes judging');
      g.onAction('Ann', { type: 'finalJudged' });
      assert.strictEqual(g.phase, 'finalReveal');
      assert.strictEqual(room.player('Ann').score, 1800);
      assert.strictEqual(room.player('Ben').score, -400);
    });
  });

  test('typed answers: the VIP judges, wrong reopens the clue and locks out the judge', () => {
    withGame(Jeopardy, ['Ann', 'Ben', 'Cat'], { dailyDoubles: 0 }, (g, room) => {
      g.onAction('Ann', { type: 'startBoard' });
      g.choose(0, 1); // $400
      assert.strictEqual(g.phase, 'clue');
      assert.ok(!('choices' in g.hostView().clue), 'no multiple choice any more');
      g.onAction('Ben', { type: 'buzz' });
      assert.strictEqual(g.playerView('Ben').screen, 'text');
      g.onAction('Ben', { type: 'answer', value: 'pancakes' });
      assert.strictEqual(g.phase, 'judge');
      assert.strictEqual(g.judging.judge, 'Ann');
      assert.ok(g.playerView('Ann').text.includes(g.current.a), 'the judge sees the correct answer');
      assert.ok(!JSON.stringify(g.hostView()).includes(JSON.stringify(g.current.a)), 'the TV does not');
      g.onAction('Cat', { type: 'judge', value: 'right' });
      assert.strictEqual(g.phase, 'judge', 'only the judge decides');
      g.onAction('Ann', { type: 'judge', value: 'wrong' });
      assert.strictEqual(room.player('Ben').score, -400);
      assert.strictEqual(g.phase, 'clue', 'others can still buzz');
      assert.ok(g.locked.has('Ann') && g.locked.has('Ben') && !g.locked.has('Cat'));
      g.onAction('Cat', { type: 'buzz' });
      g.onAction('Cat', { type: 'answer', value: g.current.a });
      assert.strictEqual(g.judging.suggest, true);
      g.onAction('Ann', { type: 'judge', value: 'right' });
      assert.strictEqual(room.player('Cat').score, 400);
      assert.strictEqual(g.phase, 'reveal');
      assert.strictEqual(g.picker, 'Cat');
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

  test('Final Jeopardy can be switched off', () => {
    withGame(Jeopardy, ['Ann'], { final: false }, (g) => {
      g.onAction('Ann', { type: 'startBoard' });
      g.board.forEach(c => c.clues.forEach(x => { x.used = true; }));
      g.toBoard();
      assert.strictEqual(g.phase, 'over');
    });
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
