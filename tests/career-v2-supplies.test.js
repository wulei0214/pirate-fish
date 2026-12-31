import test from 'node:test';
import assert from 'node:assert/strict';
import * as voyage from '../src/career-v2/voyage.js';
import { createSession } from '../src/career-v2/session.js';

const { act, createVoyage, standardQuote } = voyage;

test('七种物资沿用配置报价，燃油买三份只生成一笔扣款和收据', () => {
  const s = createVoyage(7);
  assert.deepEqual(['fuel','food','water','ice','bait','medicine','parts'].map(key => voyage.quoteSupplyPurchase(s, key, 1).cost), [140,110,30,90,220,700,300]);
  const order = act(s, { type: 'buy', key: 'fuel', quantity: 3 });
  assert.equal(order.ok, true);
  assert.equal(order.save, true);
  assert.equal(order.state.stocks.fuel, 3);
  assert.equal(order.state.wallet, 295.8);
  assert.equal(order.state.event, s.event + 1);
  assert.equal(order.state.lastReceipt.cents, 420);
  assert.equal(s.stocks.fuel, 0);
});

test('最后一格可补小数、不改上限；旧单件调用等同数量一，错误数量拒绝', () => {
  const s = createVoyage(7); s.stocks.fuel = 39.25;
  assert.deepEqual(voyage.quoteSupplyPurchase(s, 'fuel', 1), { key: 'fuel', units: .75, cost: 105 });
  assert.deepEqual(act(s, { type: 'buy', key: 'fuel' }), act(s, { type: 'buy', key: 'fuel', quantity: 1 }));
  assert.equal(act(s, { type: 'buy', key: 'fuel', quantity: 3 }).state.stocks.fuel, 40);
  for (const quantity of [null, 0, -1, 1.25, Infinity, '3']) {
    assert.equal(act(s, { type: 'buy', key: 'fuel', quantity }).ok, false);
  }
  assert.equal(voyage.quoteSupplyPurchase(s, 'toString', 1), null);
});

test('标准补货按当前差额报价，不减少已超标准的物资；环礁仍只卖食物与淡水', () => {
  const s = createVoyage(7);
  s.stocks.fuel = 33; s.stocks.food = 6; s.stocks.water = 16;
  assert.equal(standardQuote(s), 7460);
  const stocked = act(s, { type: 'stock-standard' });
  assert.deepEqual(stocked.state.stocks, { fuel: 33, food: 10, water: 16, ice: 10, bait: 16, medicine: 2, parts: 4 });
  assert.equal(stocked.state.wallet, 225.4);
  const outport = { ...s, docked: 'coral', friends: ['coral'] };
  assert.equal(voyage.quoteSupplyPurchase(outport, 'medicine', 1), null);
  assert.equal(voyage.quoteSupplyPurchase({ ...outport, friends: [] }, 'water', 1), null);
  assert.equal(standardQuote(outport), 440);
  assert.equal(act(outport, { type: 'buy', key: 'food', quantity: 2 }).state.stocks.food, 8);
});

test('数量购买一笔落盘：余额或写入失败均不改变物资和收据', async () => {
  const start = createVoyage(7);
  const poor = { ...start, wallet: 2 };
  assert.equal(act(poor, { type: 'buy', key: 'fuel', quantity: 3 }).state, poor);
  let fail = true;
  const requests = [];
  const session = createSession({ initial: start, revision: 0, write: async request => {
    requests.push(request);
    return fail ? { ok: false, code: 'write-failed' } : { ok: true, revision: 1, state: request.state };
  } });
  assert.equal((await session.perform({ type: 'buy', key: 'fuel', quantity: 3 })).ok, false);
  assert.equal(session.state, start);
  assert.equal(session.revision, 0);
  assert.equal(requests.length, 1);
  fail = false;
  assert.equal((await session.perform({ type: 'buy', key: 'fuel', quantity: 3 })).ok, true);
  assert.equal(requests.length, 2);
  assert.equal(session.state.wallet, 295.8);
  assert.equal(session.state.stocks.fuel, 3);
  assert.equal(session.state.event, 1);
});
