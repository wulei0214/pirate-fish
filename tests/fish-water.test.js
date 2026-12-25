import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  FISH_HARD_BOUNDS,
  FISH_MIN_WATER_GROUND_Y,
  FISH_SCHOOL_CENTERS,
  FISH_SEABED_CLEARANCE,
  auditFishWater,
  constrainFishToWater,
  createFishSystem,
  fishDisplayY,
} from '../src/game/fish-school.js';
import { ISLANDS } from '../src/game/scene.js';
import { groundHeightAt } from '../src/game/island-terrain.js';
import { HERD_BAY } from '../src/game/gameplay.js';
import { getIslandCollisionRadius } from '../src/game/scene-art.js';

const obstacles = ISLANDS.map((island, index) => ({
  x: island.x,
  z: island.z,
  radius: getIslandCollisionRadius(island.radius),
  outline: null,
  seed: index,
}));

function assertFishLegal(fish, context = '') {
  assert.ok(Number.isFinite(fish.x) && Number.isFinite(fish.y) && Number.isFinite(fish.z), `${context} finite coordinates`);
  assert.ok(Math.abs(fish.x) <= FISH_HARD_BOUNDS + 1e-9 && Math.abs(fish.z) <= FISH_HARD_BOUNDS + 1e-9, `${context} world hard bounds`);
  const ground = groundHeightAt(fish.x, fish.z, ISLANDS);
  assert.ok(ground <= FISH_MIN_WATER_GROUND_Y + 1e-6, `${context} fish at (${fish.x.toFixed(2)},${fish.z.toFixed(2)}) entered land/too-shallow ground ${ground}`);
  assert.ok(fish.y >= ground + FISH_SEABED_CLEARANCE - 1e-6, `${context} fish y ${fish.y} entered seabed ${ground}`);
  assert.ok(fish.y <= -0.45 + 1e-6, `${context} fish y ${fish.y} above water`);
  assert.ok(Math.abs(fishDisplayY(fish, ISLANDS) - fish.y) < 1e-9, `${context} rendered height must equal logical y`);
}

function seeded(seed) {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6D2B79F5) >>> 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('all six schools spawn in legal water with logical height above the seabed', async () => {
  for (const seed of [1, 2026, 777, 424242, 9001]) {
    const system = await createFishSystem({
      world: new THREE.Scene(),
      quality: { name: 'high', fishPerSchool: 15 },
      obstacles,
      islands: ISLANDS,
      rng: seeded(seed),
    });
    for (const fish of system.units) assertFishLegal(fish, `spawn seed ${seed} school ${fish.schoolId}`);
    const audit = auditFishWater(system.units, ISLANDS);
    assert.equal(audit.total, 90);
    assert.equal(audit.violations, 0, `spawn audit: ${JSON.stringify(audit.violationSamples)}`);
    assert.ok(audit.minClearance >= FISH_SEABED_CLEARANCE - 1e-6);
    assert.equal(audit.stateCounts.school, 90);
  }
});

test('auditFishWater reports land/seabed/render violations instead of hiding them', () => {
  const bad = { x: ISLANDS[0].x, z: ISLANDS[0].z, y: -2, state: 'flee', schoolId: 0, seed: 99 };
  const audit = auditFishWater([bad], ISLANDS);
  assert.equal(audit.total, 1);
  assert.ok(audit.violations >= 1);
  assert.ok(audit.violationSamples[0].reasons.includes('land-or-too-shallow'));
  assert.equal(audit.stateCounts.flee, 1);
  const nonFinite = auditFishWater([{ x: Number.NaN, z: 0, y: -1, state: 'school' }, { x: 0, z: Infinity, y: -1, state: 'school' }], ISLANDS);
  assert.equal(nonFinite.total, 2);
  assert.equal(nonFinite.violations, 2);
  assert.ok(nonFinite.violationSamples.every(item => item.reasons.includes('non-finite')));
});

test('constrainFishToWater deterministically repairs land, seabed, surface and world-bound violations', () => {
  const cases = [
    { name: 'island interior', x: ISLANDS[0].x, z: ISLANDS[0].z, y: -4.5 },
    { name: 'shallow bay seabed', x: HERD_BAY.x, z: HERD_BAY.z, y: -4.5 },
    { name: 'above surface', x: FISH_SCHOOL_CENTERS[1][0], z: FISH_SCHOOL_CENTERS[1][1], y: 3 },
    { name: 'outside world bounds', x: FISH_HARD_BOUNDS + 50, z: -3, y: -1.2 },
  ];
  for (const item of cases) {
    const a = { x: item.x, y: item.y, z: item.z, vx: 1, vy: -1, vz: 1, state: 'school' };
    const b = { ...a };
    constrainFishToWater(a, ISLANDS);
    constrainFishToWater(b, ISLANDS);
    assert.deepEqual(a, b, `${item.name} correction must be deterministic`);
    assertFishLegal(a, item.name);
    assert.ok(Number.isFinite(a.vx) && Number.isFinite(a.vy) && Number.isFinite(a.vz), `${item.name} velocities remain finite`);
  }
});

test('a simulated candidate inside land or seabed is rejected instead of relying on render lift', () => {
  // previous (-56,32) is legal water; both axis slides ((-22,32) and (-56,17)) land on the port island / palm sandbar,
  // so the only legal repair is falling back to the prior XZ.
  const valid = { x: -56, z: 32 };
  const fish = {
    x: ISLANDS[0].x,
    z: ISLANDS[0].z,
    y: groundHeightAt(ISLANDS[0].x, ISLANDS[0].z, ISLANDS) - 2,
    vx: 0.3,
    vy: -0.5,
    vz: 0.2,
  };
  constrainFishToWater(fish, ISLANDS, valid);
  assert.ok(Math.hypot(fish.x - valid.x, fish.z - valid.z) < 1e-9, 'invalid step falls back to the prior legal XZ');
  assertFishLegal(fish, 'candidate rejection');
  assert.ok(Math.abs(fish.vx - 0.075) < 1e-9 && Math.abs(fish.vz - 0.05) < 1e-9, 'repaired velocity is damped by 0.25');
});

test('an in-bounds invalid candidate slides along the legal axis before falling back', () => {
  const fish = { x: -15, z: 10, y: -1, vx: 0.3, vy: 0, vz: 0.2, state: 'flee' };
  constrainFishToWater(fish, ISLANDS, { x: -8.5, z: 16 });
  assert.ok(Math.abs(fish.x - -8.5) < 1e-9, `x should keep the prior legal column, got ${fish.x}`);
  assert.ok(Math.abs(fish.z - 10) < 1e-9, `z should slide to the candidate legal row, got ${fish.z}`);
  assertFishLegal(fish, 'axis slide');
  assert.ok(Math.abs(fish.vx - 0.075) < 1e-9 && Math.abs(fish.vz - 0.05) < 1e-9);
});

test('continuous scare keeps every fish legal through flee, recover, regroup and school states', async () => {
  const system = await createFishSystem({
    world: new THREE.Scene(),
    quality: { name: 'high', fishPerSchool: 8 },
    obstacles,
    islands: ISLANDS,
    rng: seeded(37),
  });
  const boat = { x: FISH_SCHOOL_CENTERS[1][0], z: FISH_SCHOOL_CENTERS[1][1], heading: 0, speed: 0 };
  let sawFlee = false;
  for (let i = 0; i < 600; i += 1) {
    if (i % 5 === 0) {
      const school = system.getSchoolFish(1);
      boat.x = school.reduce((sum, fish) => sum + fish.x, 0) / school.length;
      boat.z = school.reduce((sum, fish) => sum + fish.z, 0) / school.length;
    }
    system.update(1 / 60, boat, i / 60);
    if (system.getStats().fleeing > 0) sawFlee = true;
    if (i % 15 === 0) for (const fish of system.units) assertFishLegal(fish, `sustained scare step ${i}`);
  }
  assert.ok(sawFlee, 'test must exercise the flee state');
  boat.x = 90;
  boat.z = 90;
  for (let i = 0; i < 900; i += 1) {
    system.update(1 / 60, boat, 10 + i / 60);
    if (i % 30 === 0) for (const fish of system.units) assertFishLegal(fish, `recovery step ${i}`);
  }
  assert.equal(system.getStats().fleeing, 0, 'fish recover after sustained scare ends');
  for (const fish of system.units) assertFishLegal(fish, 'post-recovery');
});
