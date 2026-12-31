import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createVoyage, fishLeft, saveSnapshot, stepVoyage, validateVoyage } from '../src/career-v2/voyage.js';
import { WORLD } from '../src/career-v2/world.js';

function perform(state, type, params = {}) {
  const result = act(state, { type, ...params });
  assert.equal(result.ok, true, `${type}: ${result.code}`);
  assert.equal(validateVoyage(saveSnapshot(result.state)), true, `${type} 的快照不可读回`);
  return result.state;
}

test('两次空舱救援后零现金、重伤和船况归零，保底后可再出海并只用卖鱼收入还债一次', () => {
  let s = { ...createVoyage(42), wallet: 125 };
  for (let i = 0; i < 2; i++) {
    s = perform(s, 'depart');
    s = perform(s, 'rescue');
    assert.equal(s.wallet, 0);
    assert.equal(s.debt, i * 125);
    assert.equal(s.docked, 'home');
    assert.equal(s.trip, null);
    s = perform(s, 'sleep');
    assert.equal(s.debt, i * 125, '过夜不能产生利息');
  }

  // 单独构造任务书要求的最坏返港船况和伤病，其余余额与航次状态来自实际操作。
  s = { ...s, condition: 0, health: [45, 69, 70, 100] };
  assert.equal(act(s, { type: 'depart' }).code, 'unfit');
  s = perform(s, 'relief');
  assert.equal(s.condition, 40);
  assert.deepEqual(s.health, [87, 90, 70, 100]);
  assert.deepEqual(s.stocks, { fuel:12, food:6, water:10, ice:0, bait:6, medicine:0, parts:0 });
  assert.equal(s.debt, 219.6); // 125 余欠 + 39.60 最低补给 + 34 维修 + 21 救治。
  assert.equal(s.wallet, 0);
  assert.equal(act(s, { type: 'relief' }).code, 'unneeded');
  s = perform(s, 'depart');
  const fish = WORLD.routes[0].sites.find(p => p.kind === 'fish');
  s = { ...s, boat: { ...s.boat, x: fish.x, z: fish.z, actualSpeed: 0 } };
  s = perform(s, 'cast', { site: fish.id });
  s = stepVoyage(s, {}, s.rod.wait);
  for (let i = 0; s.rod && i < 300; i++) {
    s = stepVoyage(s, { pull: (s.rod.tension ?? 0) < .63 }, .05);
  }
  assert.equal(s.catch.length, 1);
  assert.equal(s.catch[0].price, 3200);
  assert.equal(fishLeft(s, fish.id), 5);
  s = { ...s, boat: { ...s.boat, ...WORLD.islands[0].berth, actualSpeed: 0 } };
  s = perform(s, 'dock', { island: 'home' });
  s = perform(s, 'sell');
  assert.equal(s.debt, 187.6);
  assert.equal(s.wallet, 0);
  assert.deepEqual(s.catch, []);
  const resumed = JSON.parse(JSON.stringify(saveSnapshot(s)));
  assert.equal(validateVoyage(resumed), true);
  assert.equal(act(resumed, { type: 'sell' }).state, resumed);
  assert.equal(resumed.debt, 187.6);
});

test('满载获救按原锁价、鱼龄及 45% 一次折售，保留心愿物', () => {
  const fresh = createVoyage(42);
  const sea = perform(fresh, 'depart');
  const fish = [
    ...Array.from({ length: 5 }, () => ({ species:'silver', kg:8, at:6, age:0, price:3200 })),
    ...Array.from({ length: 5 }, () => ({ species:'silver', kg:8, at:2, age:16, price:4160 })),
  ];
  const rescued = perform({ ...sea, clock:22, catch:fish, wish: { ...sea.wish, taken:true } }, 'rescue');
  assert.equal(rescued.wallet, 293.8); // 300 - 125 + (5×32 + 5×20.80)×45%。
  assert.equal(rescued.lastReceipt.cents, 11880);
  assert.deepEqual(rescued.catch, []);
  assert.equal(rescued.wish.taken, true);
  const resumed = JSON.parse(JSON.stringify(saveSnapshot(rescued)));
  assert.equal(act(resumed, { type:'sell' }).code, 'nothing-to-sell');
  assert.equal(act(resumed, { type:'rescue' }).code, 'not-at-sea');
  const delivered = perform(resumed, 'gift');
  assert.equal(delivered.wallet, 343.8);
  assert.equal(act(delivered, { type:'gift' }).code, 'gift-not-ready');
});
