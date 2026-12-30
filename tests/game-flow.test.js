import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  auditFishWater,
  createFishSystem,
  FISH_SEABED_CLEARANCE,
} from '../src/game/fish-school.js';
import { ISLANDS } from '../src/game/scene.js';
import { createIslandOutline, getIslandCollisionRadius } from '../src/game/scene-art.js';
import { HERD_STAY_DURATION, HERD_TARGET_SCHOOL } from '../src/game/gameplay.js';
import { createSplashSystem } from '../src/game/splash-particles.js';
import { createWakeFoamSystem } from '../src/game/wake-foam.js';
import { createWakeTrail, updateWakeTrail } from '../src/game/boat-feedback.js';
import { createBoatState, stepBoat, START_POSITION } from '../src/game/boat.js';

const obstacles = ISLANDS.map((island, index) => ({
  x: island.x,
  z: island.z,
  radius: getIslandCollisionRadius(island.radius),
  outline: createIslandOutline(island.radius * 0.96, index + 3, 48, island.type === 'port' ? 'port' : island.type),
}));

function mulberry32(seed) {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6D2B79F5) >>> 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function makeFish(seed = 7) {
  return createFishSystem({
    world: new THREE.Scene(),
    quality: { name: 'high', fishPerSchool: 15 },
    obstacles,
    islands: ISLANDS,
    rng: mulberry32(seed),
  });
}

const snapshotOf = (fish) => {
  const { x, y, z, vx, vy, vz, homeX, homeZ, state, panic, age, recoverTime, alertTime, fleeHold, regroupTime, seed, schoolId, instanceIndex } = fish;
  return { x, y, z, vx, vy, vz, homeX, homeZ, state, panic, age, recoverTime, alertTime, fleeHold, regroupTime, seed, schoolId, instanceIndex };
};

function matrixOf(system, fish) {
  const matrix = new THREE.Matrix4();
  fish.instance.mesh.getMatrixAt(fish.instanceIndex, matrix);
  return matrix.elements.map(value => +value.toFixed(9));
}

test('the fish system restores all 90 fish, anchors, states and instance matrices', async () => {
  const system = await makeFish(7);
  assert.equal(system.units.length, 90, 'six schools × 15 fish must stay at 90');
  const initial = system.units.map(snapshotOf);
  const initialMatrices = system.units.map(fish => matrixOf(system, fish));
  const initialAnchors = system.getAnchors().map(anchor => ({ x: anchor.x, z: anchor.z }));

  system.setHerdSchool(HERD_TARGET_SCHOOL);
  const boat = createBoatState({ x: -39, z: 32, heading: Math.PI });
  for (let i = 0; i < 240; i += 1) {
    boat.x = -39 + Math.sin(i * 0.01) * 6;
    boat.z = 32 + Math.cos(i * 0.017) * 5;
    boat.speed = 4;
    stepBoat(boat, { moveX: 1, moveZ: 0, dt: 1 / 60 }, { obstacles });
    system.update(1 / 60, boat, i / 60);
  }
  system.holdAnchor(HERD_TARGET_SCHOOL, HERD_STAY_DURATION);
  system.update(1 / 60, { x: 90, z: 90, heading: 0, speed: 0 }, 300);
  const busyAnchor = system.getAnchors()[0];
  assert.ok(Math.hypot(busyAnchor.x - initialAnchors[0].x, busyAnchor.z - initialAnchors[0].z) > 0.3, 'the test must really move the herd anchor');

  system.reset();

  system.units.forEach((fish, index) => {
    const restored = snapshotOf(fish);
    for (const key of Object.keys(initial[index])) {
      const same = restored[key] === initial[index][key] || Math.abs(restored[key] - initial[index][key]) < 1e-9;
      assert.ok(same, `fish ${index} ${key}: ${restored[key]} vs ${initial[index][key]}`);
    }
    assert.deepEqual(matrixOf(system, fish), initialMatrices[index], `fish ${index} instance matrix restored`);
  });
  assert.deepEqual(system.getAnchors().map(anchor => ({ x: anchor.x, z: anchor.z })), initialAnchors, 'anchors return to FISH_SCHOOL_CENTERS');
  assert.equal(system.getHerdSchool(), null);
  assert.equal(system.uTime.value, 0);

  const audit = auditFishWater(system.units, ISLANDS);
  assert.equal(audit.violations, 0, 'restored fish stay in legal water');
  assert.ok(audit.minClearance >= FISH_SEABED_CLEARANCE - 1e-6);
  assert.equal(system.getStats().fleeing, 0);

  system.setHerdSchool(HERD_TARGET_SCHOOL);
  const again = createBoatState({ x: -39, z: 32, heading: Math.PI });
  for (let i = 0; i < 120; i += 1) system.update(1 / 60, again, i / 60);
  assert.ok(system.getStats().fleeing > 0, 'fish must scatter again after reset');
  system.reset();
  assert.equal(system.getStats().fleeing, 0);
  assert.equal(system.getAnchors()[0].hold, 0);
});

test('ten resets never add meshes and keep the same materials', async () => {
  const system = await makeFish(11);
  const world = system.instancers[0].mesh.parent;
  const meshesBefore = world.children.filter(child => child.isMesh || child.isInstancedMesh).length;
  const materials = system.instancers.map(instancer => instancer.mesh.material);
  for (let i = 0; i < 10; i += 1) {
    system.update(1 / 60, { x: -39, z: 32, heading: 0, speed: 0 }, i * 0.5);
    system.reset();
  }
  assert.equal(world.children.filter(child => child.isMesh || child.isInstancedMesh).length, meshesBefore, 'reset must not add meshes');
  system.instancers.forEach((instancer, index) => assert.equal(instancer.mesh.material, materials[index], 'reset reuses materials'));
});

test('splash particles and wake foam expose deterministic reset', () => {
  const splash = createSplashSystem({ world: new THREE.Scene(), quality: { name: 'high' }, seed: 3 });
  splash.emitSplash({ x: 0, z: 0, count: 12 });
  assert.ok(splash.getStats().active > 0);
  splash.reset();
  assert.equal(splash.getStats().active, 0);
  assert.equal(splash.getStats().visible, false);
  assert.equal(splash.getParticles().length, 0);
  splash.emitSplash({ x: 4, z: 4, count: 6 });
  assert.ok(splash.getStats().active > 0, 'splash works again after reset');

  const foam = createWakeFoamSystem({ world: new THREE.Scene(), seed: 5 });
  const trail = createWakeTrail();
  const boat = createBoatState({ x: 0, z: 0, heading: 0 });
  for (let i = 0; i < 90; i += 1) {
    stepBoat(boat, { moveX: 0, moveZ: 1, dt: 1 / 60 }, { obstacles });
    updateWakeTrail(trail, boat, i / 60);
    foam.update(trail.points, i / 60, boat);
  }
  assert.ok(foam.getStats().active > 0);
  foam.reset();
  assert.equal(foam.getStats().active, 0);
  assert.equal(foam.getStats().visible, false);
});

test('the boat start state can be rebuilt from START_POSITION', () => {
  const boat = createBoatState(START_POSITION);
  const fresh = createBoatState(START_POSITION);
  assert.equal(boat.x, START_POSITION.x);
  assert.equal(boat.z, START_POSITION.z);
  stepBoat(boat, { moveX: 1, moveZ: 0, dt: 1 / 60 }, { obstacles });
  assert.notEqual(boat.x, fresh.x);
  Object.assign(boat, fresh);
  assert.deepEqual(boat, fresh);
});
