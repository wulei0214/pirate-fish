import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createFish,
  stepFish,
  fishReactionDelay,
  fishHoldDuration,
  fishRegroupDuration,
} from '../src/game/boids.js';
import { summarizeFishStats } from '../src/game/fish-school.js';

const schoolCenter = { x: 0, y: -1.2, z: 0 };
const bounds = { x: 40, z: 40 };
const threatBoat = { x: 0, y: 0, z: 0, heading: 0 };
const goneBoat = { x: 30, y: 0, z: 30 };
const options = {
  threatRadius: 2.4,
  schoolCenter,
  bounds,
  reactionDelay: 0,
  lateralSpread: 1,
  holdDuration: 1.5,
  regroupDuration: 2.5,
  regroupRadius: 3,
};

test('per-fish reaction delays stay inside the 0.08-0.30 s window', () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    const delay = fishReactionDelay(seed);
    assert.ok(delay >= 0.08 && delay <= 0.30, `seed ${seed} produced delay ${delay}`);
  }
});

test('hold and regroup durations stay inside their configured windows', () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    const hold = fishHoldDuration(seed);
    assert.ok(hold >= 1.2 && hold <= 1.8, `seed ${seed} hold ${hold}`);
    const regroup = fishRegroupDuration(seed);
    assert.ok(regroup >= 2 && regroup <= 3, `seed ${seed} regroup ${regroup}`);
  }
});

test('a startled fish stays alert for its reaction delay before fleeing', () => {
  const fish = createFish({ x: 0.6, y: -1.2, z: 0.6, homeX: 0.6, homeZ: 0.6, seed: 7 });
  const params = { dt: 0.05, boat: threatBoat, ...options, reactionDelay: 0.2 };
  stepFish(fish, params);
  assert.equal(fish.state, 'alert');
  stepFish(fish, params);
  stepFish(fish, params);
  assert.equal(fish.state, 'alert', 'still deciding after 0.15 s');
  stepFish(fish, params);
  assert.equal(fish.state, 'flee', 'flees once the 0.2 s delay is used up');
});

test('a fish whose threat leaves while it is still alerting aborts back to school', () => {
  const fish = createFish({ x: 0.6, y: -1.2, z: 0.6, homeX: 0.6, homeZ: 0.6, seed: 9 });
  const params = { dt: 0.05, threatRadius: 2.4, schoolCenter, bounds, reactionDelay: 0.2, lateralSpread: 1, holdDuration: 1.5, regroupDuration: 2.5 };
  stepFish(fish, { ...params, boat: threatBoat });
  stepFish(fish, { ...params, boat: threatBoat });
  assert.equal(fish.state, 'alert');
  stepFish(fish, { ...params, boat: goneBoat });
  assert.equal(fish.state, 'school', 'threat gone during alert: cancel the alert and do not scatter');
  assert.equal(fish.panic, 0, 'alerting does not build panic');
  assert.equal(fish.alertTime, 0, 'the alert timer is cleared');
  for (let i = 0; i < 10; i += 1) stepFish(fish, { ...params, boat: goneBoat });
  assert.equal(fish.state, 'school', 'stays schooling after the cancelled alert');
  stepFish(fish, { ...params, boat: threatBoat });
  assert.equal(fish.state, 'alert', 'a new threat must start the reaction delay from zero again');
  for (let i = 0; i < 2; i += 1) stepFish(fish, { ...params, boat: threatBoat });
  assert.equal(fish.state, 'alert', 'still alert at 0.15 s');
  stepFish(fish, { ...params, boat: threatBoat });
  assert.equal(fish.state, 'flee', 'flees once the 0.2 s delay is used up');
});

test('with the default reactionDelay a fish flees immediately like before', () => {
  const fish = createFish({ x: 0.6, y: -1.2, z: 0.6, homeX: 0.6, homeZ: 0.6, seed: 7 });
  stepFish(fish, { dt: 0.05, boat: threatBoat, threatRadius: 2.4, schoolCenter, bounds });
  assert.equal(fish.state, 'flee');
});

test('fleeing fish split to both sides of the boat heading while moving away', () => {
  const left = createFish({ x: -1.0, y: -1.2, z: 1.2, homeX: -1.0, homeZ: 1.2, seed: 3 });
  const right = createFish({ x: 1.0, y: -1.2, z: 1.2, homeX: 1.0, homeZ: 1.2, seed: 4 });
  const startDistance = Math.hypot(1.0, 1.2);
  for (let i = 0; i < 10; i += 1) {
    stepFish(left, { dt: 0.05, boat: threatBoat, ...options, reactionDelay: 0.05 });
    stepFish(right, { dt: 0.05, boat: threatBoat, ...options, reactionDelay: 0.05 });
  }
  assert.equal(left.state, 'flee');
  assert.equal(right.state, 'flee');
  assert.ok(left.x < -1.0, `left fish should keep moving left, got x=${left.x}`);
  assert.ok(right.x > 1.0, `right fish should keep moving right, got x=${right.x}`);
  assert.ok(Math.hypot(left.x, left.z) > startDistance, 'left fish moves away from the boat');
  assert.ok(Math.hypot(right.x, right.z) > startDistance, 'right fish moves away from the boat');
});

test('after the threat leaves a fish holds its scatter before returning', () => {
  const fish = createFish({ x: 0.8, y: -1.2, z: 0.8, homeX: 0.8, homeZ: 0.8, seed: 11 });
  stepFish(fish, { dt: 0.05, boat: threatBoat, ...options });
  assert.equal(fish.state, 'flee');
  const params = { dt: 0.05, boat: goneBoat, ...options, holdDuration: 1.5 };
  for (let i = 0; i < 20; i += 1) stepFish(fish, params);
  assert.equal(fish.state, 'flee', 'still holding at 1.0 s with a 1.5 s hold');
  for (let i = 0; i < 12; i += 1) stepFish(fish, params);
  assert.equal(fish.state, 'recover', 'starts returning once the 1.5 s hold has elapsed');
});

test('a returning fish spends the regroup duration restoring formation near home', () => {
  const fish = createFish({ x: 1.2, y: -1.2, z: 1.2, homeX: 1.2, homeZ: 1.2, seed: 21 });
  stepFish(fish, { dt: 0.05, boat: threatBoat, ...options });
  const params = { dt: 0.05, boat: goneBoat, ...options };
  let regroupStart = -1;
  let regroupEnd = -1;
  for (let step = 0; step < 700; step += 1) {
    stepFish(fish, params);
    if (fish.state === 'regroup' && regroupStart < 0) regroupStart = step;
    if (regroupStart >= 0 && fish.state !== 'regroup') { regroupEnd = step; break; }
  }
  assert.ok(regroupStart >= 0, 'fish should enter regroup before schooling again');
  assert.ok(regroupEnd > regroupStart, 'regroup should end');
  assert.ok((regroupEnd - regroupStart) * 0.05 >= 2.45, `regroup lasted ${(regroupEnd - regroupStart) * 0.05} s`);
  assert.equal(fish.state, 'school');
});

test('fish stats keep legacy fields and add pending for delayed reactions', () => {
  const units = [
    { state: 'school' },
    { state: 'alert', instance: {} },
    { state: 'flee', object: {} },
    { state: 'recover' },
    { state: 'regroup' },
  ];
  const stats = summarizeFishStats(units);
  assert.equal(stats.total, 5);
  assert.equal(stats.animated, 1);
  assert.equal(stats.instanced, 1);
  assert.equal(stats.fleeing, 1);
  assert.equal(stats.recovering, 2);
  assert.equal(stats.pending, 1);
  assert.equal(stats.clipCount, 0);
});

test('a holding fish keeps drifting away instead of heading home before holdDuration ends', () => {
  const fish = createFish({ x: 6, z: 0, homeX: 0, homeZ: 0, seed: 5 });
  Object.assign(fish, { state: 'flee', panic: 1, vx: 4, vz: 0 });
  const options = {
    dt: 1 / 30, boat: { x: 100, y: 0, z: 100 }, threatRadius: 5,
    schoolCenter: { x: 0, z: 0 }, bounds: { x: 98, z: 98 }, holdDuration: 1.5,
  };
  let previous = fish.x;
  for (let i = 0; i < 40; i += 1) {
    stepFish(fish, options);
    assert.equal(fish.state, 'flee');
    assert.ok(fish.x >= previous - 1e-9, `turned home during hold at step ${i}: ${fish.x} < ${previous}`);
    previous = fish.x;
  }
});
