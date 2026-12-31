import assert from 'node:assert/strict';
import test from 'node:test';
import { WORLD } from '../src/career-v2/world.js';

async function voyage() {
  let module;
  try { module = await import('../src/career-v2/voyage.js'); }
  catch (error) { if (!error.url?.endsWith('/src/career-v2/voyage.js')) throw error; }
  assert.ok(module, '缺少 V2 航次规则');
  return module;
}

test('首购 128、沿三条线分配鱼种、建交取贝后回家只奖一次', async () => {
  const { createVoyage, act, stepVoyage, settlementQuote } = await voyage();
  let s = createVoyage(42);
  const perform = (type, extra = {}) => {
    const result = act(s, { type, ...extra });
    assert.equal(result.ok, true, `${type}: ${result.code}`);
    s = result.state;
  };
  const rejected = type => {
    const r = act(s, { type });
    assert.equal(r.ok, false); assert.equal(r.state, s);
  };
  assert.equal(s.wallet, 300);
  perform('stock-standard'); assert.equal(s.wallet, 172);
  perform('depart');
  const fish = WORLD.sites.find(p => p.kind === 'fish');
  s = { ...s, boat: { ...s.boat, x: fish.x, z: fish.z, speed: 0, actualSpeed: 0 } };
  perform('cast', { site: fish.id }); assert.equal(s.stocks.bait, 15);
  assert.ok(s.rod.wait >= 3 && s.rod.wait <= 8);
  s = stepVoyage(s, {}, s.rod.wait);
  assert.equal(s.rod.stage, 'hooked');
  for (let i = 0; s.rod && i < 140; i++) s = stepVoyage(s, { pull: true }, .05);
  assert.equal(s.catch.length, 1);
  assert.equal(s.catch[0].kg, 8);
  s = { ...s, boat: { ...s.boat, ...WORLD.islands[1].berth, speed: 0, actualSpeed: 0 } };
  perform('dock', { island: 'coral' });
  rejected('gift');
  rejected('take-wish');
  perform('befriend'); assert.equal(s.catch.length, 0);
  assert.deepEqual(s.friends, ['coral']);
  perform('take-wish'); rejected('take-wish');
  perform('depart');
  s = { ...s, boat: { ...s.boat, ...WORLD.islands[0].berth, speed: 0, actualSpeed: 0 } };
  perform('dock', { island: 'home' });
  assert.equal(settlementQuote(s), 0);
  perform('sell'); perform('gift'); assert.equal(s.wallet, 222);
  assert.equal(s.wish.index, 1);
  rejected('gift');
});

test('夜间鱼价锁住，恰满 16 小时折半，单次报价不重复', async () => {
  const { createVoyage, settlementQuote, act } = await voyage();
  const s = { ...createVoyage(1), clock: 30, catch: [
    { kg: 8, price: 4160, age: 16, species: 'silver', at: 20 },
    { kg: 8, price: 3200, age: 15.99, species: 'snapper', at: 6 },
  ] };
  assert.equal(settlementQuote(s), 5280);
  const result = act(s, { type: 'sell' });
  assert.equal(result.state.wallet, 352.8);
  assert.equal(settlementQuote(result.state), 0);
});

test('健康为 69 不能出港；母港保底可补到适航和最低库存', async () => {
  const { createVoyage, act } = await voyage();
  const s = { ...createVoyage(1), wallet: 0, condition: 0, health: [69, 45, 70, 100] };
  assert.equal(act(s, { type: 'depart' }).code, 'unfit');
  const result = act(s, { type: 'relief' });
  assert.equal(result.ok, true);
  assert.equal(result.state.condition, 40);
  assert.deepEqual(result.state.health, [90, 87, 70, 100]);
  assert.equal(result.state.wallet, 0);
  assert.equal(result.state.stocks.fuel, 12);
  assert.equal(act(result.state, { type: 'depart' }).ok, true);
});

test('保存只撤未完成竿，不额外扣饵；V1 和不在连续海图的船位被拒绝', async () => {
  const { createVoyage, validateVoyage, saveSnapshot } = await voyage();
  const s = createVoyage(1);
  assert.equal(validateVoyage(s), true);
  assert.equal(validateVoyage({ ...s, version: 1 }), false);
  assert.equal(validateVoyage({ ...s, boat: { ...s.boat, x: 2001 } }), false);
  const active = { ...s, stocks: { ...s.stocks, bait: 3 }, rod: { stage: 'hooked' } };
  const snapshot = saveSnapshot(active);
  assert.equal(snapshot.rod, null);
  assert.equal(snapshot.stocks.bait, 3);
  assert.equal(active.rod.stage, 'hooked');
});

test('确认收不到自动救援回执前，计算出的救援仍可按原状态落盘', async () => {
  const { createVoyage, act, stepVoyage, saveSnapshot, validateVoyage } = await voyage();
  const departure = act(createVoyage(1), { type: 'depart' }).state;
  const s = { ...departure, clock: departure.trip.start + 120 - .001 };
  const r = stepVoyage(s, {}, .03);
  assert.equal(r.lastReceipt.kind, 'rescue');
  assert.equal(r.docked, 'home');
  assert.equal(r.trip, null);
  assert.equal(validateVoyage(saveSnapshot(r)), true);
  assert.ok(s.trip);
});
