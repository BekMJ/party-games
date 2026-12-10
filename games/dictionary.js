// English dictionary shared by the word games (about 275,000 words).
// Loaded the first time a word game starts.
let sorted = null;
let set = null;

function load() {
  if (sorted) return;
  sorted = require('an-array-of-english-words').filter(w => /^[a-z]+$/.test(w)).sort();
  set = new Set(sorted);
}

function isWord(w) {
  load();
  return set.has(w);
}

// Does any word start with this prefix? (binary search; used by the grid solver)
function hasPrefix(p) {
  load();
  let lo = 0, hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < p) lo = mid + 1; else hi = mid;
  }
  return lo < sorted.length && sorted[lo].startsWith(p);
}

function allWords() {
  load();
  return sorted;
}

module.exports = { isWord, hasPrefix, allWords };
