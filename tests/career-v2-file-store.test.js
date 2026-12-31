import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCareerV2FileStore } from '../scripts/career-v2-file-store.mjs';

const scratchRoot = fileURLToPath(new URL('../.draft/current/v2文件存档测试/', import.meta.url));
const state = { boat: { x: 27, z: -53, heading: 1.2 }, time: { day: 2, seconds: 467 } };
const primaryPath = directory => path.join(directory, 'career-v2.json');
const previousPath = directory => path.join(directory, 'career-v2.previous.json');

async function scratch() {
  await mkdir(scratchRoot, { recursive: true });
  return mkdtemp(path.join(scratchRoot, 'slot-'));
}

test('新槽返回空快照，不会自动写入主档', async () => {
  const directory = await scratch();
  assert.deepEqual(await createCareerV2FileStore(directory).read(), {
    ok: true, revision: 0, state: null,
  });
  assert.deepEqual(await readdir(directory), []);
});

test('首次写入在固定文件中保存完整状态，新实例按原样读回', async () => {
  const directory = path.join(await scratch(), 'new');
  const store = createCareerV2FileStore(directory);
  assert.deepEqual(await store.write({ revision: 0, operationId: 'depart', state }), {
    ok: true, revision: 1, state,
  });
  assert.deepEqual(await readdir(directory), ['career-v2.json']);
  assert.deepEqual(await createCareerV2FileStore(directory).read(), {
    ok: true, revision: 1, state,
  });
});

test('同进程多个实例同时提交时，只有先到者能写入当前修订', async () => {
  const directory = await scratch();
  const first = createCareerV2FileStore(directory);
  const second = createCareerV2FileStore(directory);
  const lateState = { ...state, time: { day: 2, seconds: 120 } };
  const results = await Promise.all([
    first.write({ revision: 0, operationId: 'buy', state }),
    second.write({ revision: 0, operationId: 'autosave', state: lateState }),
  ]);
  assert.deepEqual(results, [{ ok: true, revision: 1, state }, { ok: false, code: 'stale' }]);
  assert.deepEqual(await second.read(), { ok: true, revision: 1, state });
});

test('旧操作丢回执后重试不回滚，持久化的 ID 绑定原修订及内容', async () => {
  const directory = await scratch();
  const store = createCareerV2FileStore(directory);
  const first = { revision: 0, operationId: 'buy', state };
  const nextState = { ...state, cash: 172 };
  assert.equal((await store.write(first)).ok, true);
  assert.equal((await store.write({ revision: 1, operationId: 'depart', state: nextState })).ok, true);
  assert.equal((await store.write({ revision: 2, operationId: 'dock', state: nextState })).ok, true);

  const restarted = createCareerV2FileStore(directory);
  const reordered = { time: state.time, boat: { heading: 1.2, z: -53, x: 27 } };
  assert.deepEqual(await restarted.write({ ...first, state: reordered }), {
    ok: true, revision: 3, state: nextState, replayed: true, latest: false,
  });
  assert.deepEqual(await restarted.write({ ...first, state: nextState }), { ok: false, code: 'id-reused' });
  assert.deepEqual(await restarted.write({ ...first, revision: 3 }), { ok: false, code: 'id-reused' });
  assert.deepEqual(await restarted.read(), { ok: true, revision: 3, state: nextState });
});

test('非法修订、ID 或非 JSON 状态不落盘；领域校验器可以进一步收严', async () => {
  const directory = await scratch();
  const store = createCareerV2FileStore(directory);
  const valid = { revision: 0, operationId: 'depart', state };
  for (const invalid of [undefined, null, [], { ...valid, revision: -1 }, { ...valid, revision: '0' },
    { ...valid, operationId: '   ' }, { ...valid, operationId: 1 },
    { ...valid, state: [] }, { ...valid, state: null }, { ...valid, state: { x: Infinity } }]) {
    assert.deepEqual(await store.write(invalid), { ok: false, code: 'invalid' });
  }
  assert.deepEqual(await readdir(directory), []);

  const domainStore = createCareerV2FileStore(directory, { validateState: value => value.cash === 172 });
  assert.deepEqual(await domainStore.write(valid), { ok: false, code: 'invalid' });
  assert.equal((await store.write(valid)).ok, true);
  assert.deepEqual(await domainStore.read(), { ok: false, code: 'corrupt' });
});

test('主档损坏时读回上一版，后续写入不会拿坏档覆盖有效备份', async () => {
  const directory = await scratch();
  const store = createCareerV2FileStore(directory);
  const old = { revision: 0, operationId: 'depart', state };
  assert.equal((await store.write(old)).ok, true);
  assert.equal((await store.write({ revision: 1, operationId: 'dock', state: { ...state, cash: 332 } })).ok, true);
  const backup = JSON.parse(await readFile(previousPath(directory), 'utf8'));
  assert.equal(backup.revision, 1);
  assert.deepEqual(backup.state, state);

  await writeFile(primaryPath(directory), '{broken');
  const restarted = createCareerV2FileStore(directory);
  assert.deepEqual(await restarted.read(), { ok: true, revision: 1, state, recovered: true });
  assert.equal(await readFile(primaryPath(directory), 'utf8'), '{broken');
  assert.deepEqual(await restarted.write(old), { ok: true, revision: 1, state, replayed: true, latest: true });

  const recoveredState = { ...state, cash: 300 };
  assert.deepEqual(await restarted.write({ revision: 1, operationId: 'resume', state: recoveredState }), {
    ok: true, revision: 3, state: recoveredState,
  });
  assert.deepEqual(await restarted.write({ revision: 2, operationId: 'late', state }), {
    ok: false, code: 'stale',
  });
  assert.deepEqual(await restarted.read(), { ok: true, revision: 3, state: recoveredState });

  await writeFile(primaryPath(directory), '{broken again');
  assert.deepEqual(await restarted.read(), { ok: true, revision: 1, state, recovered: true });
  assert.deepEqual(await restarted.write({ revision: 1, operationId: 'resume-again', state: recoveredState }), {
    ok: true, revision: 4, state: recoveredState,
  });
  assert.deepEqual(await restarted.write({ revision: 3, operationId: 'also-late', state }), {
    ok: false, code: 'stale',
  });
});

test('未知新版主档永远不会被有效的旧版备份替代或覆盖', async () => {
  const directory = await scratch();
  const store = createCareerV2FileStore(directory);
  assert.equal((await store.write({ revision: 0, operationId: 'depart', state })).ok, true);
  assert.equal((await store.write({ revision: 1, operationId: 'dock', state })).ok, true);
  const backupBefore = await readFile(previousPath(directory));
  const future = '{"version":3,"revision":3,"payload":"future"}';
  await writeFile(primaryPath(directory), future);

  assert.deepEqual(await store.read(), { ok: false, code: 'unsupported-version' });
  assert.deepEqual(await store.write({ revision: 1, operationId: 'retry', state }), {
    ok: false, code: 'unsupported-version',
  });
  assert.equal(await readFile(primaryPath(directory), 'utf8'), future);
  assert.deepEqual(await readFile(previousPath(directory)), backupBefore);
});

test('未知新版备份不覆盖，已有的有效 V2 主档仍可读', async () => {
  const directory = await scratch();
  const store = createCareerV2FileStore(directory);
  assert.equal((await store.write({ revision: 0, operationId: 'depart', state })).ok, true);
  const future = '{"version":3,"revision":1}';
  await writeFile(previousPath(directory), future);

  assert.deepEqual(await store.read(), { ok: true, revision: 1, state });
  assert.deepEqual(await store.write({ revision: 1, operationId: 'retry', state }), {
    ok: false, code: 'unsupported-version',
  });
  assert.equal(await readFile(previousPath(directory), 'utf8'), future);
  assert.deepEqual(await store.read(), { ok: true, revision: 1, state });
});

test('主备均无法校验时不默默建新档，原字节不变', async () => {
  const directory = await scratch();
  const store = createCareerV2FileStore(directory);
  const brokenPrimary = '{';
  const brokenPrevious = '{"version":2,"revision":1,"state":{},"operations":[]}';
  await writeFile(primaryPath(directory), brokenPrimary);
  await writeFile(previousPath(directory), brokenPrevious);

  assert.deepEqual(await store.read(), { ok: false, code: 'corrupt' });
  assert.deepEqual(await store.write({ revision: 0, operationId: 'new', state }), { ok: false, code: 'corrupt' });
  assert.equal(await readFile(primaryPath(directory), 'utf8'), brokenPrimary);
  assert.equal(await readFile(previousPath(directory), 'utf8'), brokenPrevious);
});

test('备份目标被目录占用时写入失败，主档原样保留', async () => {
  const directory = await scratch();
  const store = createCareerV2FileStore(directory);
  assert.equal((await store.write({ revision: 0, operationId: 'depart', state })).ok, true);
  const original = await readFile(primaryPath(directory));
  await mkdir(previousPath(directory));

  assert.deepEqual(await store.write({ revision: 1, operationId: 'blocked', state: { ...state, cash: 172 } }), {
    ok: false, code: 'write-failed',
  });
  assert.deepEqual(await readFile(primaryPath(directory)), original);
  assert.deepEqual(await store.read(), { ok: true, revision: 1, state });
});
