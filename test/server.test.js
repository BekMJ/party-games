// The real server, driven by scripted "phones" and a scripted TV.
const test = require('node:test');
const assert = require('node:assert');
const { startServer, connect, sleep } = require('./helpers');

let server;
test.before(async () => { server = await startServer(); });
test.after(() => server && server.stop());

async function newRoom() {
  const tv = await connect(server.port);
  const res = await tv.call('host:create', {});
  await tv.until(s => s.code === res.code);
  return { tv, ...res };
}

// Test phones have "seen" every tutorial unless a test says otherwise.
const ALL_GAMES = ['jeopardy', 'drawing', 'imposter', 'bluff', 'telephone', 'wordgrid', 'wordbuilder', 'deepcut'];
async function join(code, name, extra = {}) {
  const c = await connect(server.port);
  c.res = await c.call('join', { code, name, tutorials: ALL_GAMES, ...extra });
  return c;
}

test('malformed messages never crash the server', async () => {
  const c = await connect(server.port);
  c.emit('join', { code: 'ZZZZ', name: 'x' }); // no ack callback
  c.emit('join', null);
  c.emit('rejoin');
  c.emit('host:create', 'junk', 5);
  c.emit('action', null);
  c.emit('action', { type: 'startGame', value: 'toString' });
  c.emit('avatar', { not: 'a string' });
  await sleep(300);
  assert.ok(await server.alive());
  c.close();
});

test('only the TV that created a room can take it back', async () => {
  const { tv, code, key } = await newRoom();
  const phone = await connect(server.port);
  const hijack = await phone.call('host:create', { code }); // knows the code, not the key
  assert.notStrictEqual(hijack.code, code, 'got a fresh room instead');
  tv.close();
  const tv2 = await connect(server.port);
  const back = await tv2.call('host:create', { code, key });
  assert.strictEqual(back.code, code);
  phone.close(); tv2.close();
});

test('a full room: rejoin by name works, extra people join the audience', async () => {
  const { tv, code } = await newRoom();
  const phones = [];
  for (let i = 0; i < 12; i++) phones.push(await join(code, 'P' + i));
  const extra = await join(code, 'Extra');
  assert.strictEqual(extra.res.audience, true);
  await tv.until(s => s.audienceCount === 1);
  phones[3].close();
  await tv.until(s => s.players.some(p => p.name === 'P3' && !p.connected));
  const back = await join(code, 'P3');
  assert.ok(back.res.ok && !back.res.audience, 'rejoined as a player');
  [...phones, extra, back, tv].forEach(c => c.close());
});

test('game settings, then Play again keeps them', async () => {
  const { tv, code } = await newRoom();
  const vip = await join(code, 'Vip');
  await vip.until(s => s.game.screen === 'choice');
  vip.emit('action', { type: 'startGame', value: 'wordbuilder' });
  await vip.until(s => s.game.screen === 'settings');
  vip.emit('action', { type: 'setSetting', value: { key: 'rounds', value: 5 } });
  vip.emit('action', { type: 'setSetting', value: { key: 'rounds', value: 999 } }); // not an option: ignored
  await tv.until(s => s.setup && s.setup.rows[0].options.find(o => o.on).value === 5);
  vip.emit('action', { type: 'confirmSetup' });
  await tv.until(s => s.game && s.game.type === 'wordbuilder' && s.game.rounds === 5);
  tv.emit('host:action', { type: 'endGame' });
  await tv.until(s => !s.game);
  tv.emit('host:action', { type: 'playAgain' });
  await tv.until(s => s.game && s.game.type === 'wordbuilder' && s.game.rounds === 5);
  vip.close(); tv.close();
});

test('first time playing a game: How to play first, then the game', async () => {
  const { tv, code } = await newRoom();
  const a = await join(code, 'New', { tutorials: [] });          // never played anything
  const b = await join(code, 'Old');                             // seen them all
  await a.until(s => s.isVip);
  a.emit('action', { type: 'startGame', value: 'deepcut' });
  await a.until(s => s.game.screen === 'settings');
  a.emit('action', { type: 'confirmSetup' });
  await tv.until(s => s.tutorial && s.tutorial.gameId === 'deepcut' && s.tutorial.steps.length > 0);
  await b.until(s => s.game.screen === 'tutorial');
  a.emit('action', { type: 'tutorialReady' });
  await tv.until(s => s.tutorial && s.tutorial.ready === 1);
  assert.ok(!tv.state.game, 'the game waits for everyone');
  b.emit('action', { type: 'tutorialReady' });
  await tv.until(s => !s.tutorial && s.game && s.game.type === 'deepcut');
  // Seen it now: Play again goes straight in.
  tv.emit('host:action', { type: 'endGame' });
  await tv.until(s => !s.game);
  tv.emit('host:action', { type: 'playAgain' });
  await tv.until(s => s.game && s.game.type === 'deepcut');
  assert.ok(!tv.state.tutorial);
  [a, b, tv].forEach(c => c.close());
});

test('the VIP can skip How to play; a regular player cannot', async () => {
  const { tv, code } = await newRoom();
  const vip = await join(code, 'Vip', { tutorials: [] });
  const p = await join(code, 'P', { tutorials: [] });
  await vip.until(s => s.isVip);
  vip.emit('action', { type: 'startGame', value: 'wordbuilder' });
  await vip.until(s => s.game.screen === 'settings');
  vip.emit('action', { type: 'confirmSetup' });
  await tv.until(s => s.tutorial);
  p.emit('action', { type: 'tutorialStart' });
  await sleep(200);
  assert.ok(tv.state.tutorial, 'not the VIP: ignored');
  vip.emit('action', { type: 'tutorialStart' });
  await tv.until(s => !s.tutorial && s.game && s.game.type === 'wordbuilder');
  [vip, p, tv].forEach(c => c.close());
});

test('the VIP gets the TV buttons on their phone; others do not', async () => {
  const { tv, code } = await newRoom();
  const vip = await join(code, 'Vip');
  const p = await join(code, 'P');
  await vip.until(s => s.isVip);
  vip.emit('action', { type: 'startGame', value: 'deepcut' });
  await vip.until(s => s.game.screen === 'settings');
  vip.emit('action', { type: 'confirmSetup' });
  await vip.until(s => s.vipControls && s.vipControls.some(c => c.type === 'endGame'));
  assert.ok(!p.state.vipControls);
  p.emit('action', { type: 'hostControl', value: 'endGame' });
  await sleep(200);
  assert.ok(tv.state.game, 'not the VIP: ignored');
  vip.emit('action', { type: 'hostControl', value: 'endGame' });
  await tv.until(s => !s.game);
  [vip, p, tv].forEach(c => c.close());
});

test('avatars: valid images reach the TV, anything else is ignored', async () => {
  const { tv, code } = await newRoom();
  const p = await join(code, 'Artist');
  const id = p.res.playerId;
  p.emit('avatar', '<img src=x onerror=alert(1)>');
  await sleep(200);
  assert.ok(!(tv.events.avatars && tv.events.avatars[id]));
  const img = 'data:image/jpeg;base64,' + 'A'.repeat(200);
  p.emit('avatar', img);
  await tv.until(s => s.players.find(x => x.id === id).avatar === true);
  assert.strictEqual(tv.events.avatars[id], img);
  p.close(); tv.close();
});

test('the TV gets the drawing once on reconnect, not in every update', async () => {
  const { tv, code, key } = await newRoom();
  const a = await join(code, 'A');
  const b = await join(code, 'B');
  await a.until(s => s.isVip);
  a.emit('action', { type: 'startGame', value: 'drawing' });
  await a.until(s => s.game.screen === 'settings');
  a.emit('action', { type: 'confirmSetup' });
  const drawer = await Promise.race([
    a.until(s => s.game.action === 'chooseWord').then(() => a),
    b.until(s => s.game.action === 'chooseWord').then(() => b),
  ]);
  drawer.emit('action', { type: 'chooseWord', value: drawer.state.game.options[0].value });
  await tv.until(s => s.game.phase === 'drawing');
  drawer.emit('action', { type: 'stroke', value: [0.1, 0.1, 0.5, 0.5, '#000000', 0.01] });
  await sleep(200);
  assert.ok(!('strokes' in tv.state.game), 'no stroke list inside state updates');
  tv.close();
  const tv2 = await connect(server.port);
  await tv2.call('host:create', { code, key });
  await sleep(300);
  assert.strictEqual(tv2.events.strokes.strokes.length, 1);
  [a, b, tv2].forEach(c => c.close());
});

test('server logged no errors', () => {
  assert.strictEqual(server.errors(), '');
});
