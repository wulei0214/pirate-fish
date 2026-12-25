import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHALLENGE_STORAGE_KEY,
  bestOf,
  emptyChallengeBest,
  loadChallengeBest,
  parseChallengeBest,
  saveChallengeBest,
} from '../src/game/challenge-store.js';

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    _map: map,
  };
}

test('a fresh profile starts from the documented empty best record', () => {
  assert.equal(CHALLENGE_STORAGE_KEY, 'haidao.challenge.v1');
  assert.deepEqual(emptyChallengeBest(), { version: 1, bestScore: 0, bestStars: 0, bestTime: null });
  assert.deepEqual(loadChallengeBest(memoryStorage()), emptyChallengeBest());
});

test('a successful run replaces the best only when it is strictly better', () => {
  const first = bestOf(emptyChallengeBest(), { score: 640, stars: 2, elapsed: 90 });
  assert.deepEqual(first, { version: 1, bestScore: 640, bestStars: 2, bestTime: 90 });
  const lower = bestOf(first, { score: 500, stars: 1, elapsed: 60 });
  assert.equal(lower.bestScore, 640);
  assert.equal(lower.bestStars, 2);
  const equal = bestOf(first, { score: 640, stars: 2, elapsed: 12 });
  assert.equal(equal.bestScore, 640);
  const better = bestOf(first, { score: 980, stars: 3, elapsed: 61 });
  assert.deepEqual(better, { version: 1, bestScore: 980, bestStars: 3, bestTime: 61 });
});

test('a failed challenge never overwrites the best score', () => {
  const best = { version: 1, bestScore: 700, bestStars: 2, bestTime: 80 };
  assert.deepEqual(bestOf(best, { score: 900, stars: 3, elapsed: 5, success: false }), best);
  assert.deepEqual(bestOf(emptyChallengeBest(), { score: 300, stars: 0, elapsed: 180, success: false }), emptyChallengeBest());
});

test('corrupt, partial, hostile or oversized saves fall back safely', () => {
  for (const raw of ['{', 'null', '[]', '"text"', '{"bestScore":"abc"}', '{"bestScore":-500}', '{"bestScore":1e309}', '{"version":999}']) {
    assert.deepEqual(parseChallengeBest(raw), emptyChallengeBest(), `raw ${raw}`);
  }
  const partial = parseChallengeBest('{"bestScore":420}');
  assert.equal(partial.bestScore, 420);
  assert.equal(partial.bestStars, 0);
  assert.equal(partial.bestTime, null);
  const starsClamped = parseChallengeBest('{"bestScore":1200,"bestStars":42,"bestTime":-4}');
  assert.deepEqual(starsClamped, { version: 1, bestScore: 1200, bestStars: 3, bestTime: null });
  assert.deepEqual(parseChallengeBest('{"bestScore":600.7,"bestStars":2.6,"bestTime":88.4}'), { version: 1, bestScore: 600, bestStars: 2, bestTime: 88 });
});

test('saving is tolerant of missing storage and writes the exact schema', () => {
  assert.equal(saveChallengeBest({ version: 1, bestScore: 800, bestStars: 3, bestTime: 44 }, null), false);
  const storage = memoryStorage();
  assert.equal(saveChallengeBest({ version: 1, bestScore: 800, bestStars: 3, bestTime: 44 }, storage), true);
  assert.deepEqual(JSON.parse(storage._map.get(CHALLENGE_STORAGE_KEY)), { version: 1, bestScore: 800, bestStars: 3, bestTime: 44 });
  assert.deepEqual(loadChallengeBest(storage), { version: 1, bestScore: 800, bestStars: 3, bestTime: 44 });
});

test('a broken localStorage implementation degrades to in-memory defaults without throwing', () => {
  const throwing = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); },
  };
  assert.deepEqual(loadChallengeBest(throwing), emptyChallengeBest());
  assert.equal(saveChallengeBest(emptyChallengeBest(), throwing), false);
});
