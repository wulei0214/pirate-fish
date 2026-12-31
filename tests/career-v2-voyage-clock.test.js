import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createVoyage, saveSnapshot, settlementQuote, stepVoyage, validateVoyage } from '../src/career-v2/voyage.js';
import { WORLD } from '../src/career-v2/world.js';

const [home, coral] = WORLD.islands;
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} ≠ ${expected}`);
const stepHours = (s, hours) => stepVoyage(s, {}, hours * 30);
const restored = s => {
  const copy = JSON.parse(JSON.stringify(saveSnapshot(s)));
  assert.equal(validateVoyage(copy), true);
  return copy;
};

test('满舱 80kg 的 10kg 冰在 31.25 小时耗尽，临界一帧按实际有冰比例算鱼龄', () => {
  const fresh = createVoyage(7);
  const held = { ...fresh, catch: Array.from({ length:10 }, () => ({ species:'silver', kg:8, price:3200, at:6, age:0 })),
    stocks: { ...fresh.stocks, ice:10 } };
  // 靠母港但还未卸鱼，避开船位/天气因素，跨过季度小时边界。
  const after31 = stepHours(held, 31);
  close(after31.stocks.ice,.08);
  close(after31.catch[0].age,31 * .27);
  const after32 = stepHours(restored(after31),1);
  assert.equal(after32.stocks.ice,0);
  close(after32.catch[0].age, 31.25 * .27 + .75);
  const later = stepHours(after32,2);
  close(later.catch[0].age, after32.catch[0].age + 2);
  assert.equal(later.catch.length,10);
  assert.equal(settlementQuote(later),32000);
});

test('外岛停泊照常累计，119:59 不救援；读档接着到 120:00 原子触发', () => {
  const start = createVoyage(42);
  const waiting = { ...start, trip: { id:1, start:6 }, trips:1, clock:126 - 1 / 60,
    docked:'coral', visited:['home','coral'], boat:{ ...start.boat,...coral.berth }, wallet:150 };
  const resumed = restored(waiting);
  assert.strictEqual(stepVoyage(resumed, {}, 0), resumed, '暂停不能推进航次时钟');
  const before = stepVoyage(resumed, {}, .49);
  assert.equal(before.docked, 'coral');
  assert.ok(before.trip);
  assert.equal(before.wallet,150);
  const timeout = stepVoyage(restored(before), {}, .01);
  close(timeout.clock,126);
  assert.equal(timeout.lastReceipt.kind,'rescue');
  assert.equal(timeout.lastReceipt.cause,'timeout');
  assert.equal(timeout.wallet,25);
  assert.equal(timeout.trip,null);
  assert.equal(timeout.docked,'home');
  assert.equal(timeout.boat.x,home.berth.x);
  assert.equal(timeout.boat.z,home.berth.z);
  const again = stepHours(restored(timeout), 1);
  assert.equal(again.wallet,25);
  assert.equal(again.event, timeout.event);
  assert.equal(act(again, { type:'rescue' }).code, 'not-at-sea');
});
