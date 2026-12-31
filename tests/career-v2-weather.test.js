import assert from 'node:assert/strict';
import test from 'node:test';
import { createVoyage, act, stepVoyage } from '../src/career-v2/voyage.js';
import { weatherFor } from '../src/career-v2/weather.js';
import { WORLD } from '../src/career-v2/world.js';

const start = 30;
const atSea = { x: 240, z: -216, heading: 0, speed: 0, actualSpeed: 0, gear: 0, sail: false, pilot: null };
const second = { ...createVoyage(42), boat: atSea, docked: null, clock: start, trips: 2, trip: { id: 2, start } };
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} ≠ ${b}`);

test('第二趟预报固定在离港八小时后；风暴开始后，不预报会被覆盖的普通天气段', () => {
  const before = weatherFor(second, 37.9999);
  assert.equal(before.kind, 'fair');
  assert.deepEqual(before.forecast, { at: 38, kind: 'storm' });
  const onset = weatherFor(second, 38);
  assert.equal(onset.kind, 'storm');
  close(onset.wave, .6);
  close(weatherFor(second, 38.5).wave, 2.6);
  close(weatherFor(second, 39).wave, 4.6);
  assert.equal(onset.forecast.at, 46);
  const late = weatherFor(second, 45.5);
  assert.equal(late.kind, 'storm');
  assert.equal(late.forecast.at, 46);
  assert.equal(late.forecast.kind, weatherFor(second, 46).kind);
});

test('第二趟提前安全回家后，下一航次不补发固定风暴', () => {
  const [home] = WORLD.islands;
  const s = { ...second, clock: 31, boat: { ...atSea, ...home.berth } };
  const docked = act(s, { type: 'dock', island: 'home' });
  assert.equal(docked.ok, true);
  const sold = act(docked.state, { type: 'sell' });
  const rested = act(sold.state, { type: 'sleep' });
  const departed = act(rested.state, { type: 'depart' });
  const third = departed.state;
  assert.equal(departed.ok, true);
  assert.equal(third.trip.id, 3);
  const ordinary = weatherFor({ ...third, trip: null });
  assert.deepEqual(weatherFor(third), ordinary);
});

test('正下风离岸近时风暴浪高、张帆受损各减半，收帆不扣船况', () => {
  const [home] = WORLD.islands;
  const full = weatherFor(second, 40);
  const point = (signed) => ({ ...atSea, x: home.x + Math.sin(full.windFrom) * signed, z: home.z + Math.cos(full.windFrom) * signed, sail: true });
  const lee = { ...second, clock: 40, boat: point(-42) };
  const windward = { ...lee, boat: point(42) };
  assert.equal(weatherFor(lee).sheltered, true);
  assert.equal(weatherFor(windward).sheltered, false);
  close(weatherFor(lee).wave, 2.3);
  close(weatherFor(windward).wave, 4.6);
  close(100 - stepVoyage(lee, {}, .05).condition, (100 - stepVoyage(windward, {}, .05).condition) / 2);
  close(stepVoyage({ ...windward, boat: { ...windward.boat, sail: false } }, {}, .05).condition, 100);
});

test('浪高跨过 3.5 米时仅退一次饵，不把已咬钩的鱼扣进当天名额', () => {
  const crossing = 38 + (3.5 - .6) / 4;
  const id = WORLD.routes[0].sites.find(site => site.kind === 'fish').id;
  const s = { ...second, clock: crossing - .0005, rod: { stage: 'hooked', site: id, species: 'silver', time: 0, tension: .2, danger: 0, reel: 0 },
    stocks: { ...second.stocks, bait: 2 } };
  assert.ok(weatherFor(s).wave < 3.5);
  const next = stepVoyage(s, { pull: true }, .03);
  assert.equal(next.rod, null);
  assert.equal(next.lastReceipt.kind, 'wave-refund');
  assert.equal(next.stocks.bait, 3);
  assert.deepEqual(next.fishDays, {});
  assert.equal(next.catch.length, 0);
  assert.equal(stepVoyage(next, { pull: true }, .05).stocks.bait, 3);
});
