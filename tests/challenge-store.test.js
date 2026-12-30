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

// R6-A 终审整改：bestScore / bestStars（最高分及其星级）与 bestTime（最快整局完成时间）独立更新。
test('the best score and the fastest time update independently', () => {
  const first = bestOf(emptyChallengeBest(), { score: 700, stars: 2, elapsed: 90 });
  assert.deepEqual(first, { version: 1, bestScore: 700, bestStars: 2, bestTime: 90 });
  // 700 分 / 90 秒后 600 分 / 60 秒：分数更低但更快 → 只更新最快时间，星级随最高分保留。
  const lowerFaster = bestOf(first, { score: 600, stars: 2, elapsed: 60 });
  assert.deepEqual(lowerFaster, { version: 1, bestScore: 700, bestStars: 2, bestTime: 60 });
  // 700 分 / 90 秒后 700 分 / 70 秒：同分更快 → 只更新最快时间。
  const equalFaster = bestOf(first, { score: 700, stars: 2, elapsed: 70 });
  assert.deepEqual(equalFaster, { version: 1, bestScore: 700, bestStars: 2, bestTime: 70 });
  // 700 分 / 90 秒后 900 分 / 110 秒：分数更高但更慢 → 更新最高分与星级，保留历史更快时间。
  const higherSlower = bestOf(first, { score: 900, stars: 3, elapsed: 110 });
  assert.deepEqual(higherSlower, { version: 1, bestScore: 900, bestStars: 3, bestTime: 90 });
  // 分数更高且更快 → 两项一起刷新。
  assert.deepEqual(bestOf(higherSlower, { score: 950, stars: 3, elapsed: 45 }), { version: 1, bestScore: 950, bestStars: 3, bestTime: 45 });
  // 分数更低且更慢 → 完全不变。
  assert.deepEqual(bestOf(lowerFaster, { score: 600, stars: 2, elapsed: 100 }), lowerFaster);
  // 同分且不更快（整秒相同）→ 不变。
  assert.deepEqual(bestOf(first, { score: 700, stars: 2, elapsed: 90.9 }), first);
  // 最高分从未记录过时间时，任何有效完成时间都会成为最快时间。
  assert.deepEqual(
    bestOf({ version: 1, bestScore: 700, bestStars: 2, bestTime: null }, { score: 600, stars: 2, elapsed: 60 }),
    { version: 1, bestScore: 700, bestStars: 2, bestTime: 60 },
  );
});

test('a failed challenge never updates the best score or the fastest time', () => {
  const best = { version: 1, bestScore: 700, bestStars: 2, bestTime: 90 };
  // 更高分、更快、但失败：最高分与最快时间都不动。
  assert.deepEqual(bestOf(best, { score: 900, stars: 3, elapsed: 30, success: false }), best);
  // 还没有最快时间时，失败局也不能写入。
  const noTime = { version: 1, bestScore: 700, bestStars: 2, bestTime: null };
  assert.deepEqual(bestOf(noTime, { score: 900, stars: 3, elapsed: 30, success: false }), noTime);
  // 经真实存档往返：失败局不改变落盘内容。
  const storage = memoryStorage({ [CHALLENGE_STORAGE_KEY]: JSON.stringify(best) });
  const storedBefore = storage._map.get(CHALLENGE_STORAGE_KEY);
  assert.deepEqual(bestOf(loadChallengeBest(storage), { score: 900, stars: 3, elapsed: 30, success: false }), best);
  assert.equal(storage._map.get(CHALLENGE_STORAGE_KEY), storedBefore, 'a failed run must not be written');
});

test('invalid completion times never become the fastest time', () => {
  const first = bestOf(emptyChallengeBest(), { score: 700, stars: 2, elapsed: 90 });
  for (const elapsed of [null, undefined, Number.NaN, Infinity, -Infinity, -5, 0, 0.4, '60', {}]) {
    // 无效时间 + 更高分：只刷新最高分与星级，最快时间保持原值。
    assert.deepEqual(bestOf(first, { score: 800, stars: 3, elapsed }), { version: 1, bestScore: 800, bestStars: 3, bestTime: 90 }, `elapsed ${String(elapsed)}`);
    // 无效时间 + 分数不高：完全不变。
    assert.deepEqual(bestOf(first, { score: 600, stars: 2, elapsed }), first, `elapsed ${String(elapsed)}`);
  }
  // 没有最快时间时，无效时间不会写成 0 或负值。
  assert.deepEqual(bestOf(emptyChallengeBest(), { score: 700, stars: 2, elapsed: -1 }), { version: 1, bestScore: 700, bestStars: 2, bestTime: null });
  // 负值 / 0 在保存时同样归为“无最快时间”，不会落成 0。
  const storage = memoryStorage();
  saveChallengeBest({ version: 1, bestScore: 700, bestStars: 2, bestTime: -4 }, storage);
  assert.deepEqual(loadChallengeBest(storage), { version: 1, bestScore: 700, bestStars: 2, bestTime: null });
});

test('a record recovered from a corrupt save still updates both records correctly', () => {
  // 最快时间字段损坏 / 为负：最高分与星级保留，最快时间回到“无”。
  assert.deepEqual(parseChallengeBest('{"bestScore":700,"bestStars":2,"bestTime":"fast"}'), { version: 1, bestScore: 700, bestStars: 2, bestTime: null });
  const storage = memoryStorage({ [CHALLENGE_STORAGE_KEY]: '{"bestScore":700,"bestStars":2,"bestTime":-4}' });
  const recovered = loadChallengeBest(storage);
  assert.deepEqual(recovered, { version: 1, bestScore: 700, bestStars: 2, bestTime: null });
  // 恢复后的记录照常参与比较：低分快局只补最快时间。
  const updated = bestOf(recovered, { score: 600, stars: 2, elapsed: 60 });
  assert.deepEqual(updated, { version: 1, bestScore: 700, bestStars: 2, bestTime: 60 });
  assert.equal(saveChallengeBest(updated, storage), true);
  assert.deepEqual(loadChallengeBest(storage), updated);
  // 整个存档损坏时回到空记录，随后第一局成功照常写入。
  const broken = memoryStorage({ [CHALLENGE_STORAGE_KEY]: '{"bestScore":700,' });
  const fresh = bestOf(loadChallengeBest(broken), { score: 700, stars: 2, elapsed: 90 });
  assert.deepEqual(fresh, { version: 1, bestScore: 700, bestStars: 2, bestTime: 90 });
});
