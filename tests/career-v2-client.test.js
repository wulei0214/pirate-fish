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

test('定时保存等待回执时仍能打舵和收线，回执不回滚其间钓获的鱼', async () => {
  const { createSession } = await modules();
  const initial = createVoyage(42);
  const cast = {
    ...initial, docked: null, trips: 1, trip: { id: 1, start: 6 },
    boat: { ...initial.boat, x: 58, z: 56, actualSpeed: 0 }, stocks: { ...initial.stocks, fuel: 12 },
    rod: { stage: 'hooked', site: 'coral-fish-1', species: 'silver', time: 1, tension: .3, danger: 0, reel: 3.98 },
  };
  const requests = [];
  let acknowledge;
  const session = createSession({ initial: cast, revision: 0, write: req => {
    requests.push(req);
    return new Promise(resolve => { acknowledge = () => resolve({ ok: true, state: req.state, revision: req.revision + 1 }); });
  } });
  const save = session.autosave();
  assert.equal(requests[0].state.rod, null);
  assert.equal(session.canAdvance, true);
  assert.equal((await session.perform({ type: 'gear', direction: 1 })).ok, true);
  session.advance({ pull: true, rudder: 1 }, .05);
  assert.equal(session.state.rod, null);
  assert.equal(session.state.catch.length, 1);
  assert.ok(session.state.boat.heading !== cast.boat.heading);
  acknowledge();
  assert.equal((await save).ok, true);
  assert.equal(session.state.catch.length, 1);
  assert.equal(session.state.boat.gear, 1);
  const laterSave = session.autosave();
  assert.equal(requests[1].revision, 1);
  assert.equal(requests[1].state.catch.length, 1);
  acknowledge();
  await laterSave;
});

test('靠泊写入等定时快照完成，使用刚确认的新修订号', async () => {
  const { createSession } = await modules();
  const initial = { ...createVoyage(7), docked: null, trips: 1, trip: { id: 1, start: 6 } };
  let confirm;
  const requests = [];
  const session = createSession({ initial, revision: 0, write: req => {
    requests.push(req);
    if (requests.length === 1) {
      return new Promise(resolve => { confirm = () => resolve({ ok: true, revision: 1, state: req.state }); });
    }
    return Promise.resolve({ ok: true, revision: 2, state: req.state });
  } });
  const autosave = session.autosave();
  const docking = session.perform({ type: 'dock', island: 'home' });
  assert.equal(requests.length, 1);
  assert.equal(session.state.docked, null);
  confirm();
  await autosave;
  assert.equal((await docking).ok, true);
  assert.equal(requests[1].revision, 1);
  assert.equal(session.state.docked, 'home');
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
