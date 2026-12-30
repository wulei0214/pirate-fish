import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../src/career/config.js';
import { createCareerStore } from '../src/career/save.js';

const KEY = 'haidao.ocean-career.v1';

function memoryStorage(entries = []) {
  const data = new Map(entries);
  const operations = [];
  const storage = {
    getItem(key) {
      operations.push(['get', key]);
      if (storage.failRead) throw new Error('Storage unavailable');
      return data.get(key) ?? null;
    },
    setItem(key, value) {
      operations.push(['set', key]);
      if (storage.failWrite) throw new Error('Quota exceeded');
      data.set(key, String(value));
    },
  };
  return { data, operations, storage };
}

function apply(store, state, command) {
  const result = store.apply(state, command);
  assert.equal(result.ok, true, JSON.stringify({ command, reason: result.reason }));
  return result;
}

function arrive(store) {
  let { state } = store.load();
  for (const command of [
    { type: 'depart' }, { type: 'begin', gear: 'rod' },
    { type: 'tick', duty: 'work' }, { type: 'tick', duty: 'work' }, { type: 'tick', duty: 'work' },
    { type: 'work', action: 'reel' }, { type: 'dock' },
  ]) ({ state } = apply(store, state, command));
  return state;
}

test('无档从默认种子开始，成功出航只写入远洋版本键，刷新可恢复', () => {
  const old = [
    ['haidao.challenge.v1', '{"best":30}'],
    ['haidao.codex.v1', '{"entries":["fish"]}'],
    ['haidao.trail.v1.observation', '[42]'],
    ['haidao.ecology.v1', '旧数据原样保留'],
  ];
  const { data, operations, storage } = memoryStorage(old);
  const store = createCareerStore(storage);
  const opened = store.load();
  assert.equal(opened.ok, true);
  assert.equal(opened.state.seed, 101);
  assert.equal(opened.state.phase, 'port');
  assert.equal(data.has(KEY), false);

  const { state } = apply(store, opened.state, { type: 'depart' });
  assert.equal(state.phase, 'sailing');
  assert.equal(opened.state.phase, 'port');
  assert.ok(state.wallet < opened.state.wallet);
  assert.equal(JSON.parse(data.get(KEY)).version, 1);
  assert.deepEqual(createCareerStore(storage, { seed: 8 }).load(), { ok: true, state });
  for (const [key, value] of old) assert.equal(data.get(key), value);
  assert.ok(operations.every(([, key]) => key === KEY));
});

test('结算写失败保留原快照及磁盘内容，安全重试完成同一航次', () => {
  const { data, storage } = memoryStorage();
  const store = createCareerStore(storage, { seed: 456 });
  const arrived = arrive(store);
  const previous = structuredClone(arrived);
  const raw = data.get(KEY);
  const command = { type: 'settle', id: arrived.trip.id, repair: true };

  storage.failWrite = true;
  const failed = store.apply(arrived, command);
  assert.deepEqual(failed, { ok: false, state: arrived, reason: 'storage-write-failed' });
  assert.strictEqual(failed.state, arrived);
  assert.deepEqual(arrived, previous);
  assert.equal(data.get(KEY), raw);

  storage.failWrite = false;
  const done = apply(store, arrived, command);
  assert.equal(done.state.phase, 'port');
  assert.equal(done.state.ledger.length, 1);
  assert.equal(done.receipt.caught, 1);
  assert.equal(done.state.wallet, arrived.wallet + done.receipt.net + done.receipt.expenses.supplies);
  assert.deepEqual(createCareerStore(storage).load().state, done.state);
});

test('升级前的 V1 航次继续可读，旧渔具坐标迁移且读取不写盘', () => {
  const { data, operations, storage } = memoryStorage();
  const original = createCareerStore(storage);
  let { state } = original.load();
  ({ state } = apply(original, state, { type: 'depart' }));
  ({ state } = apply(original, state, { type: 'begin', gear: 'pot', ground: 'coast', anchor: { x: -36, z: 42 } }));
  const legacy = JSON.parse(data.get(KEY));
  const legacyKeys = Object.keys(CONFIG).filter(id => !/^(helm|net|initial)|^(hourSeconds|gateReach|dockReach|dockSpeedLimit|groundReach|reelSeconds|escapeSeconds|potReach|potSpeed|navigationMargin|islandClearance|dockClearance)$/.test(id));
  assert.equal(legacyKeys.length, 133);
  legacy.state.config = Object.fromEntries(legacyKeys.map(id => [id, legacy.state.config[id]]));
  legacy.state.config.fishPrice += 0.1;
  const raw = JSON.stringify(legacy);
  data.set(KEY, raw);
  operations.length = 0;

  const upgraded = createCareerStore(storage);
  const loaded = upgraded.load();
  assert.equal(loaded.ok, true);
  assert.equal(loaded.state.config.helmEngineSpeed, 18);
  assert.equal(loaded.state.config.fishPrice, legacy.state.config.fishPrice);
  assert.equal(loaded.state.wallet, legacy.state.wallet);
  assert.deepEqual(loaded.state.trip.gear.anchor, { x: -48, z: 39 });
  assert.deepEqual(operations, [['get', KEY]]);
  assert.equal(data.get(KEY), raw);

  const { state: saved } = apply(upgraded, loaded.state, { type: 'tick' });
  assert.deepEqual(createCareerStore(storage).load().state, saved);
  delete legacy.state.config.fishPrice;
  const damaged = JSON.stringify(legacy);
  data.set(KEY, damaged);
  assert.equal(upgraded.load().reason, 'invalid-save');
  assert.equal(data.get(KEY), damaged);
});

test('刷新后重复结算返回原收据，重复指令不依赖可写配额', () => {
  const { data, storage } = memoryStorage();
  const store = createCareerStore(storage, { seed: 456 });
  const arrived = arrive(store);
  const command = { type: 'settle', id: arrived.trip.id, repair: true };
  const { state: done, receipt } = apply(store, arrived, command);
  const raw = data.get(KEY);

  const reloaded = createCareerStore(storage);
  const { state } = reloaded.load();
  storage.failWrite = true;
  const repeat = apply(reloaded, state, { ...command, repair: false, upgrade: true });
  assert.deepEqual(repeat.receipt, receipt);
  assert.deepEqual(repeat.state, done);
  assert.equal(data.get(KEY), raw);
});

test('旧结算页与跨标签页的旧快照无法覆盖后续余额和航次', () => {
  const { data, storage } = memoryStorage();
  const firstTab = createCareerStore(storage);
  const secondTab = createCareerStore(storage);
  const arrived = arrive(firstTab);
  const stale = secondTab.load().state;
  const command = { type: 'settle', id: arrived.trip.id };
  const { state: settled, receipt } = apply(firstTab, arrived, command);
  const { state: nextVoyage } = apply(firstTab, settled, { type: 'depart' });
  const raw = data.get(KEY);

  for (const [store, state] of [[firstTab, arrived], [secondTab, stale]]) {
    const failed = store.apply(state, command);
    assert.equal(failed.ok, false);
    assert.equal(failed.reason, 'stale-state');
    assert.strictEqual(failed.state, state);
    assert.equal(data.get(KEY), raw);
  }
  const fresh = secondTab.load().state;
  assert.deepEqual(fresh, nextVoyage);
  const replay = apply(secondTab, fresh, command);
  assert.deepEqual(replay.receipt, receipt);
  assert.deepEqual(replay.state, nextVoyage);
  assert.equal(data.get(KEY), raw);
});

test('两个无档页面同时打开，先保存后另一个必须重新加载', () => {
  const { data, storage } = memoryStorage();
  const firstTab = createCareerStore(storage, { seed: 8 });
  const secondTab = createCareerStore(storage, { seed: 21 });
  const first = firstTab.load().state;
  const second = secondTab.load().state;
  apply(firstTab, first, { type: 'depart' });
  const raw = data.get(KEY);
  const failed = secondTab.apply(second, { type: 'depart' });
  assert.equal(failed.reason, 'stale-state');
  assert.strictEqual(failed.state, second);
  assert.equal(data.get(KEY), raw);
});

test('无法读取存储时不写，恢复后原快照仍可重试', () => {
  const { data, storage } = memoryStorage();
  const store = createCareerStore(storage);
  const { state } = store.load();
  storage.failRead = true;
  assert.deepEqual(store.load(), { ok: false, state: null, reason: 'storage-read-failed' });
  assert.deepEqual(store.apply(state, { type: 'depart' }), { ok: false, state, reason: 'storage-read-failed' });
  assert.equal(data.has(KEY), false);
  storage.failRead = false;
  assert.equal(apply(store, state, { type: 'depart' }).state.phase, 'sailing');
});

test('未知旧版和未来版原样保留，恢复为支持版本后可以重新加载', () => {
  const { data, storage, operations } = memoryStorage();
  const store = createCareerStore(storage);
  const { state: sailing } = apply(store, store.load().state, { type: 'depart' });
  const valid = data.get(KEY);
  operations.length = 0;
  for (const version of [0, 2, 100]) {
    const unknown = JSON.stringify({ version, state: sailing });
    data.set(KEY, unknown);
    assert.deepEqual(store.load(), { ok: false, state: null, reason: 'unsupported-version' });
    assert.deepEqual(store.apply(sailing, { type: 'tick' }), { ok: false, state: sailing, reason: 'stale-state' });
    assert.equal(data.get(KEY), unknown);
  }
  assert.ok(operations.every(([operation]) => operation === 'get'));
  data.set(KEY, valid);
  assert.deepEqual(store.load().state, sailing);
});

test('损坏 JSON、缺字段及坏的嵌套数据均保留原始字节', () => {
  const { data, storage, operations } = memoryStorage();
  const store = createCareerStore(storage);
  const arrived = arrive(store);
  const done = apply(store, arrived, { type: 'settle', id: arrived.trip.id }).state;
  const damagedStates = [
    null,
    { ...arrived, seed: -1 },
    { ...arrived, phase: 'port' },
    { ...done, port: ['home'] },
    { ...arrived, config: { ...arrived.config, startingCash: -1 } },
    { ...arrived, crew: [{ ...arrived.crew[0], health: '100' }, ...arrived.crew.slice(1)] },
    { ...arrived, climate: { ...arrived.climate, forecast: null } },
    { ...arrived, trip: { ...arrived.trip, stocks: { fuel: 10 } } },
    { ...arrived, trip: { ...arrived.trip, catch: [{}] } },
    { ...done, ledger: [{ ...done.ledger[0], id: 2 }] },
    { ...done, ledger: [{ ...done.ledger[0], expenses: {} }] },
  ];
  operations.length = 0;
  for (const raw of ['', 'garbled', 'null', '[]', '{}', '{"version":1}',
    ...damagedStates.map(state => JSON.stringify({ version: 1, state }))]) {
    data.set(KEY, raw);
    assert.deepEqual(store.load(), { ok: false, state: null, reason: 'invalid-save' }, raw.slice(0, 80));
    assert.equal(data.get(KEY), raw);
  }
  assert.ok(operations.every(([operation]) => operation === 'get'));
});

test('无效指令返回原快照和模拟器原因，存档字节不变', () => {
  const { data, storage, operations } = memoryStorage();
  const store = createCareerStore(storage);
  const { state } = apply(store, store.load().state, { type: 'depart' });
  const raw = data.get(KEY);
  operations.length = 0;
  assert.deepEqual(store.apply(state, { type: 'dock' }), { ok: false, state, reason: 'not-ready-to-dock' });
  assert.equal(data.get(KEY), raw);
  assert.ok(operations.every(([operation]) => operation !== 'set'));
});

test('存档兼容已有无锚点渔具，锚点坐标必须是有限数字', () => {
  const { data, storage } = memoryStorage();
  const store = createCareerStore(storage);
  const { state: sailing } = apply(store, store.load().state, { type: 'depart' });
  const { state } = apply(store, sailing, { type: 'begin', gear: 'pot' });
  assert.deepEqual(store.load().state, state);

  const { state: idle } = apply(store, state, { type: 'cancel' });
  const anchor = { x: 12.5, z: -20 };
  apply(store, idle, { type: 'begin', gear: 'pot', anchor });
  assert.deepEqual(createCareerStore(storage).load().state.trip.gear.anchor, anchor);
  const save = JSON.parse(data.get(KEY));
  for (const damaged of [null, { x: 12.5 }, { x: '12.5', z: -20 }, { x: Infinity, z: -20 }, { ...anchor, speed: 500 }]) {
    save.state.trip.gear.anchor = damaged;
    const raw = JSON.stringify(save);
    data.set(KEY, raw);
    assert.deepEqual(store.load(), { ok: false, state: null, reason: 'invalid-save' });
    assert.equal(data.get(KEY), raw);
  }
});

test('刷新可继续浸泡中的蟹笼、跨区航行和救援结算', () => {
  const { storage } = memoryStorage();
  const store = createCareerStore(storage, { seed: 4 });
  let { state } = store.load();
  for (const command of [
    { type: 'depart', stocks: { fuel: 1 } }, { type: 'begin', gear: 'pot' },
    { type: 'sail', to: 'ocean', mode: 'engine' },
  ]) ({ state } = apply(store, state, command));

  const afterReload = createCareerStore(storage);
  const transit = afterReload.load().state;
  assert.deepEqual(transit, state);
  assert.equal(transit.trip.gear.stage, 'soaking');
  assert.equal(transit.trip.transit.to, 'ocean');
  const rescued = apply(afterReload, transit, { type: 'tick' }).state;
  assert.equal(rescued.trip.lossReason, 'fuel');
  const settlement = createCareerStore(storage);
  const arrived = settlement.load().state;
  assert.deepEqual(arrived, rescued);
  const { receipt } = apply(settlement, arrived, { type: 'settle', id: arrived.trip.id });
  assert.equal(receipt.lossReason, 'fuel');
  assert.ok(receipt.expenses.rescue > 0);
  assert.deepEqual(createCareerStore(storage).load().state.ledger, [receipt]);
});
