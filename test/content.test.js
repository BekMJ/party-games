// Every content file is well-formed, so a typo can't break a game mid-party.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const CONTENT = path.join(__dirname, '..', 'content');
const read = (f) => JSON.parse(fs.readFileSync(path.join(CONTENT, f), 'utf8'));

// A multiple-choice clue: a question, the answer, 3 distinct wrong answers.
function checkClue(c, where) {
  assert.ok(c.q && typeof c.q === 'string', `${where}: missing question`);
  assert.ok(c.a && typeof c.a === 'string', `${where}: missing answer`);
  assert.ok(Array.isArray(c.wrong) && c.wrong.length === 3, `${where}: needs exactly 3 wrong answers`);
  const opts = [c.a, ...c.wrong].map(o => o.toLowerCase());
  assert.strictEqual(new Set(opts).size, 4, `${where}: the 4 options must be different`);
}

test('Jeopardy categories: 6 clues at each level 1-5, no repeated questions', () => {
  const files = fs.readdirSync(path.join(CONTENT, 'jeopardy')).filter(f => f.endsWith('.json'));
  assert.ok(files.length >= 20, 'expected at least 20 categories');
  const allQuestions = new Set();
  for (const f of files) {
    const cat = read(path.join('jeopardy', f));
    assert.ok(cat.name, `${f}: missing name`);
    for (const level of [1, 2, 3, 4, 5]) {
      const n = cat.clues.filter(c => c.level === level).length;
      assert.ok(n >= 6, `${f}: level ${level} has ${n} clues, expected at least 6`);
    }
    cat.clues.forEach((c, i) => {
      checkClue(c, `${f} clue ${i + 1}`);
      assert.ok(!allQuestions.has(c.q.toLowerCase()), `${f}: duplicate question "${c.q}"`);
      allQuestions.add(c.q.toLowerCase());
    });
  }
});

test('Final Jeopardy clues have a category', () => {
  const { clues } = read('final-jeopardy.json');
  assert.ok(clues.length >= 20);
  clues.forEach((c, i) => {
    checkClue(c, `final clue ${i + 1}`);
    assert.ok(c.category, `final clue ${i + 1}: missing category`);
  });
});

test('Bluff prompts have exactly one blank and a real answer', () => {
  const { prompts } = read('bluff.json');
  assert.ok(prompts.length >= 30);
  for (const p of prompts) {
    assert.strictEqual(p.q.split('____').length - 1, 1, `"${p.q}" needs exactly one ____`);
    assert.ok(p.a, `"${p.q}" has no answer`);
    assert.ok(Array.isArray(p.alts), `"${p.q}" needs an alts array`);
  }
});

test('Telephone prompts are unique short phrases', () => {
  const prompts = read('telephone-prompts.json');
  assert.ok(prompts.length >= 30);
  assert.strictEqual(new Set(prompts).size, prompts.length, 'duplicate phrase');
  for (const p of prompts) assert.ok(typeof p === 'string' && p.length > 0 && p.length <= 60, `bad phrase "${p}"`);
});

test('Other games\' content loads', () => {
  for (const f of ['drawing-words.json', 'imposter-words.json', 'deepcut.json']) assert.doesNotThrow(() => read(f), f);
  for (const c of read('imposter-words.json').categories) assert.ok(c.words.length >= 6, `imposter category ${c.name} needs 6+ words`);
});

test('Deep Cut: plenty of prompts, and no two answers in a prompt read the same', () => {
  const DeepCut = require('../games/deepcut');
  const prompts = read('deepcut.json').prompts;
  assert.ok(prompts.length >= 40, 'enough prompts that games do not repeat quickly');
  for (const p of prompts) {
    assert.ok(p.answers.length >= 12, `${p.prompt} needs 12+ answers`);
    const seen = new Map();
    p.answers.forEach((a, i) => a.split('|').forEach(alt => {
      const k = DeepCut.norm(alt);
      assert.ok(!seen.has(k) || seen.get(k) === i, `${p.prompt}: "${alt}" clashes with "${p.answers[seen.get(k)]}"`);
      seen.set(k, i);
    }));
  }
});
