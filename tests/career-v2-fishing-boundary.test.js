import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createVoyage, fishLeft, saveSnapshot, stepVoyage, validateVoyage } from '../src/career-v2/voyage.js';
import { WORLD } from '../src/career-v2/world.js';

const site = WORLD.routes[0].sites.find(p => p.kind === 'fish');
function atFish(clock) {
  const s = createVoyage(42);
  return { ...s, clock, docked: null, trips: 1, trip: { id: 1, start: 6 },
    stocks: { ...s.stocks, food: 10, water: 16, bait: 6 }, boat: { ...s.boat, x: site.x, z: site.z } };
}
const hooked = { stage: 'hooked', site: site.id, species: 'silver', time: 1, tension: .3, danger: 0, reel: 3.98 };

test('鱼点第六条可入舱，第七竿不扣饵；午夜只恢复该点的次日额度', () => {
  const start = { ...atFish(23.99), fishDays: { [site.id]: { day: 0, count: 5 } }, rod: hooked };
  const landed = stepVoyage(start, { pull: true }, .05);
  assert.equal(landed.catch.length, 1);
  assert.equal(landed.catch[0].price, 4160);
  assert.equal(fishLeft(landed, site.id), 0);
  const seventh = act(landed, { type: 'cast', site: site.id });
  assert.equal(seventh.code, 'fish-empty');
  assert.equal(seventh.state.stocks.bait, landed.stocks.bait);

  const restored = JSON.parse(JSON.stringify(saveSnapshot(landed)));
  assert.equal(validateVoyage(restored), true);
  assert.equal(act(restored, { type: 'cast', site: site.id }).code, 'fish-empty');
  const tomorrow = stepVoyage(restored, {}, .4);
  assert.ok(tomorrow.clock >= 24);
  assert.equal(fishLeft(tomorrow, site.id), 6);
  assert.equal(tomorrow.catch.length, 1);
  assert.equal(tomorrow.catch[0].price, 4160);
});

test('跨午夜收线以入舱日扣名额，读档不再发放渔获', () => {
  const s = { ...atFish(23.999), rod: hooked, fishDays: { [site.id]: { day: 0, count: 5 } } };
  const n = stepVoyage(s, { pull: true }, .05);
  assert.deepEqual(n.fishDays[site.id], { day: 1, count: 1 });
  assert.equal(n.catch[0].kg, 8);
  assert.equal(n.catch[0].price, 4160);
  const restored = JSON.parse(JSON.stringify(saveSnapshot(n)));
  assert.equal(validateVoyage(restored), true);
  assert.equal(restored.rod, null);
  const later = stepVoyage(restored, { pull: true }, .05);
  assert.equal(later.catch.length, 1);
  assert.equal(fishLeft(later, site.id), 5);
  assert.equal(later.stocks.bait, n.stocks.bait);
});
