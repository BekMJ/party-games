// Remembers which prompts/clues have been played, so the next game picks new ones.
// Shared by every room and saved to disk (data/<name>-seen.json), so games stay
// fresh across server restarts too. When every item in a pool has been played,
// that pool starts over.
const fs = require('fs');
const path = require('path');
const { shuffle } = require('./base');

const dataDir = () => process.env.PG_DATA_DIR || path.join(__dirname, '..', 'data');
const stores = new Map(); // name -> Set of keys already played

function store(name) {
  if (!stores.has(name)) {
    const seen = new Set();
    try { JSON.parse(fs.readFileSync(path.join(dataDir(), `${name}-seen.json`), 'utf8')).forEach(k => seen.add(k)); } catch { /* first run */ }
    stores.set(name, seen);
  }
  return stores.get(name);
}

// Saves once per tick, however many draws happened, so writes never overlap.
const pending = new Set();
function save(name) {
  if (pending.has(name)) return;
  pending.add(name);
  setImmediate(() => {
    pending.delete(name);
    const dir = dataDir();
    const seen = JSON.stringify([...store(name)]);
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${name}-seen.json`), seen);
    } catch (err) {
      console.error(`Could not save played ${name} items:`, err.message);
    }
  });
}

// `count` random items from `pool` that haven't been played yet, marked as played.
// If there aren't enough unplayed ones, the pool starts over (avoiding the ones just picked).
// key(item) gives the text that identifies an item.
function drawFresh(name, pool, count, key) {
  const seen = store(name);
  let fresh = shuffle(pool.filter(x => !seen.has(key(x))));
  if (fresh.length < count) {
    pool.forEach(x => seen.delete(key(x)));
    const picked = new Set(fresh.map(key));
    fresh = [...fresh, ...shuffle(pool.filter(x => !picked.has(key(x))))];
  }
  const out = fresh.slice(0, count);
  out.forEach(x => seen.add(key(x)));
  save(name);
  return out;
}

module.exports = { drawFresh, store, save };
