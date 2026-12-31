import assert from 'node:assert/strict';
import test from 'node:test';
import { createVoyage } from '../src/career-v2/voyage.js';

async function modules() {
  let client;
  try { client = await import('../src/career-v2/session.js'); }
  catch (error) { if (!error.url?.endsWith('/src/career-v2/session.js')) throw error; }
  assert.ok(client, '缺少 V2 客户端存取事务');
  return client;
}

test('只有持久化成功才应用补给，未知写入结果以同一操作重试', async () => {
  const { createSession } = await modules();
  const attempts = [];
  const session = createSession({ initial: createVoyage(42), revision: 0, write: async request => {
    attempts.push(request);
    if (attempts.length === 1) return { ok: false, code: 'connection' };
    return { ok: true, state: request.state, revision: 1 };
  } });
  assert.equal((await session.perform({ type: 'stock-standard' })).ok, false);
  assert.equal(session.state.wallet, 300);
  assert.equal(session.pending, true);
  assert.equal((await session.perform({ type: 'depart' })).code, 'retry-pending');
  assert.equal((await session.retry()).ok, true);
  assert.equal(session.state.wallet, 172);
  assert.equal(session.revision, 1);
  assert.equal(attempts[0], attempts[1]);
});

test('定时保存撤竿只作用于落盘，不打断正在进行的收线', async () => {
  const { createSession } = await modules();
  const initial = { ...createVoyage(42), rod: { stage: 'hooked' } };
  const session = createSession({ initial, revision: 0, write: async req => {
    assert.equal(req.state.rod, null);
    return { ok: true, state: req.state, revision: 1 };
  } });
  assert.equal((await session.autosave()).ok, true);
  assert.equal(session.state.rod.stage, 'hooked');
});

test('自动救援写失败不先扣费或回港，重算成功后才换状态', async () => {
  const { createSession } = await modules();
  const initial = { ...createVoyage(42), docked: null, clock: 126 - .001, trips: 1, trip: { start: 6, id: 1 } };
  let fail = true;
  const session = createSession({ initial, revision: 2, write: async req => fail
    ? { ok: false, code: 'write-failed' } : { ok: true, state: req.state, revision: 3 } });
  assert.equal((await session.advance({}, .03)).ok, false);
  assert.equal(session.state, initial);
  fail = false;
  assert.equal((await session.advance({}, .03)).ok, true);
  assert.equal(session.state.docked, 'home');
  assert.equal(session.state.wallet, 175);
});

test('恢复后修订号跳号，最新操作重放仍保留本地正在等鱼的竿', async () => {
  const { createSession } = await modules();
  const initial = { ...createVoyage(42), clock: 6, docked: null, trips: 1, trip: { start: 6, id: 1 },
    boat: { ...createVoyage(42).boat, x: 58, z: 56 }, stocks: { ...createVoyage(42).stocks, bait: 2 } };
  let responding = false;
  const session = createSession({ initial, revision: 5, write: async req => responding
    ? { ok: true, state: req.state, revision: 7, replayed: true, latest: true } : { ok: false, code: 'connection' } });
  await session.perform({ type: 'cast', site: 'coral-fish-1' });
  responding = true;
  await session.retry();
  assert.equal(session.revision, 7);
  assert.equal(session.state.stocks.bait, 1);
  assert.equal(session.state.rod?.stage, 'waiting');
});

test('明确的陈旧写拒绝后冻结旧页面，不重试旧修订', async () => {
  const { createSession } = await modules();
  let attempts = 0;
  const session = createSession({ initial: createVoyage(1), revision: 3, write: async () => { attempts++; return { ok: false, code: 'stale' }; } });
  assert.equal((await session.perform({ type: 'stock-standard' })).code, 'stale');
  assert.equal(session.pending, false);
  assert.equal(session.blocked, 'stale');
  assert.equal((await session.retry()).code, 'stale');
  assert.equal(session.state.wallet, 300);
  assert.equal(attempts, 1);
});
