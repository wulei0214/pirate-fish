import test from 'node:test';
import assert from 'node:assert/strict';
import { BOAT_COLLISION_MARGIN, createBoatState, getSailingInput, stepBoat, START_POSITION } from '../src/game/boat.js';
import { createFish, stepFish } from '../src/game/boids.js';
import { FISH_SCHOOL_CENTERS } from '../src/game/fish-school.js';
import { createIslandOutline, getIslandCollisionRadius } from '../src/game/scene-art.js';

test('boat accelerates with throttle and eases toward a target heading', () => {
  const state = createBoatState({ x: 0, z: 0, heading: 0 });
  stepBoat(state, { throttle: 1, steer: 0.5, dt: 0.25, obstacles: [] });
  assert.ok(state.speed > 0);
  assert.ok(state.heading > 0);
  const firstSpeed = state.speed;
  stepBoat(state, { throttle: 0, steer: 0, dt: 0.25, obstacles: [] });
  assert.ok(state.speed < firstSpeed);
});

test('world movement intent becomes throttle and bounded rudder input', () => {
  const input = getSailingInput(0, -1, 0);
  assert.ok(input.throttle > 0 && input.throttle <= 1);
  assert.ok(input.steer > 0.9);
  assert.deepEqual(getSailingInput(0, 0, 0), { throttle: 0, steer: 0 });
});

test('WASD world directions produce inertial movement and steer the boat nose toward travel', () => {
  const state = createBoatState({ x: 0, z: 0, heading: Math.PI });
  for (let i = 0; i < 30; i += 1) {
    stepBoat(state, { moveX: 0, moveZ: -1, dt: 1 / 60 }, { obstacles: [] });
  }
  assert.ok(state.z < -0.1, 'W should move toward the top/world negative-Z direction');
  assert.ok(state.speed > 0, 'movement should accelerate rather than teleport');
  const before = state.heading;
  for (let i = 0; i < 30; i += 1) {
    stepBoat(state, { moveX: 1, moveZ: 0, dt: 1 / 60 }, { obstacles: [] });
  }
  assert.ok(state.x > 0, 'D should move toward positive-X');
  assert.notEqual(state.heading, before, 'the hull should turn toward its travel direction');
  assert.ok(Math.abs(state.headingVelocity) <= 1.5, 'turn rate should remain bounded');
});

test('boat turns more responsively under thrust than at idle', () => {
  const idle = createBoatState({ x: 0, z: 0, heading: 0 });
  const moving = createBoatState({ x: 0, z: 0, heading: 0 });
  for (let i = 0; i < 30; i += 1) {
    stepBoat(idle, { throttle: 0.15, steer: 1, dt: 1 / 60 }, { obstacles: [] });
    stepBoat(moving, { throttle: 0.95, steer: 1, dt: 1 / 60 }, { obstacles: [] });
  }
  assert.ok(Math.abs(moving.heading) > Math.abs(idle.heading) + 0.08, 'turn authority should grow with forward speed');
});

test('boat slides along an island edge instead of stopping when its bow meets the shoreline', () => {
  const state = createBoatState({ x: 10, z: 0, heading: 0 });
  for (let i = 0; i < 90; i += 1) {
    stepBoat(state, { moveX: 0, moveZ: 1, dt: 1 / 60 }, { obstacles: [{ x: 0, z: 0, radius: 8.4 }] });
  }
  assert.ok(state.z > 0.4, 'tangent movement should carry the boat around the shoreline');
  assert.ok(Math.hypot(state.x, state.z) >= 10.3 - 0.05, 'boat should stay outside the collision margin');
});

test('boat spawn is outside the main port collision radius', () => {
  const distanceToPort = Math.hypot(START_POSITION.x + 22, START_POSITION.z - 17);
  assert.ok(distanceToPort > getIslandCollisionRadius(16) + BOAT_COLLISION_MARGIN);
});

test('boat hull stops outside the shoreline when driven straight at an island', () => {
  const state = createBoatState({ x: 0, z: 24, heading: Math.PI });
  for (let i = 0; i < 600; i += 1) {
    stepBoat(state, { throttle: 1, steer: 0, dt: 0.05 }, { obstacles: [{ x: 0, z: 0, radius: 9.5 }] });
  }
  assert.ok(Math.hypot(state.x, state.z) >= 9.5 + BOAT_COLLISION_MARGIN - 0.01);
});

test('boat collision follows the asymmetric island shoreline instead of a larger enclosing circle', () => {
  const shoreline = createIslandOutline(8, 3, 48, 'port');
  const state = createBoatState({ x: 8.8, z: 0, heading: -Math.PI / 2 });
  state.vx = -4.5;
  state.speed = 4.5;
  for (let i = 0; i < 80; i += 1) stepBoat(state, { moveX: -1, moveZ: 0, dt: 0.05 }, { obstacles: [{ x: 0, z: 0, radius: 8, outline: shoreline }] });
  const radial = shoreline[0].x + 2;
  assert.ok(Math.abs(state.x - radial) < 0.1, 'boat should stop at the visible bay boundary plus its hull margin');
});

test('boat collision resolves against the island it actually hits in a narrow channel', () => {
  const state = createBoatState({ x: 10.1, z: 0, heading: -Math.PI / 2 });
  state.vx = -4.5;
  state.speed = 4.5;
  const obstacles = [
    { x: 0, z: 0, radius: 8 },
    { x: 12.4, z: 0, radius: 0.1 },
  ];
  stepBoat(state, { moveX: -1, moveZ: 0, dt: 0.05 }, { obstacles });
  assert.ok(Math.hypot(state.x, state.z) >= 10 - 0.01, 'boat must stay outside the island intersecting its path');
});

test('fish flee from a nearby boat and return toward its home after the threat leaves', () => {
  const fish = createFish({ x: 0, y: -1.2, z: 0, homeX: 0, homeZ: 0, seed: 3 });
  stepFish(fish, { dt: 0.2, boat: { x: 0.7, y: 0, z: 0 }, threatRadius: 2.4, schoolCenter: { x: 0, y: -1.2, z: 0 }, bounds: { x: 20, z: 20 } });
  assert.equal(fish.state, 'flee');
  const fleeDistance = Math.hypot(fish.x, fish.z);
  for (let i = 0; i < 80; i += 1) {
    stepFish(fish, { dt: 0.2, boat: { x: 20, y: 0, z: 20 }, threatRadius: 2.4, schoolCenter: { x: 0, y: -1.2, z: 0 }, bounds: { x: 20, z: 20 } });
  }
  assert.equal(fish.state, 'school');
  assert.ok(Math.hypot(fish.x, fish.z) < fleeDistance + 3);
});

test('fish spread away from nearby schoolmates when startled', () => {
  const fish = createFish({ x: 0, y: -1.2, z: 0, homeX: 0, homeZ: 0, seed: 31 });
  const neighbor = createFish({ x: 0.65, y: -1.2, z: 0, homeX: 0.65, homeZ: 0, seed: 32 });
  fish.vx = 0;
  fish.vz = 0;
  const startDistance = Math.hypot(fish.x - neighbor.x, fish.z - neighbor.z);
  stepFish(fish, {
    dt: 0.05,
    boat: { x: 0, y: 0, z: 0 },
    threatRadius: 2,
    schoolCenter: { x: 0.3, y: -1.2, z: 0 },
    bounds: { x: 20, z: 20 },
    neighbors: [fish, neighbor],
  });
  assert.ok(Math.hypot(fish.x - neighbor.x, fish.z - neighbor.z) > startDistance, 'separation force should widen the pair after a scare');
});

test('a fish remains recovering between fleeing and schooling', () => {
  const fish = createFish({ x: 0, y: -1.2, z: 0, homeX: 0, homeZ: 0, seed: 44 });
  stepFish(fish, { dt: 0.05, boat: { x: 0, y: 0, z: 0 }, threatRadius: 2, schoolCenter: { x: 0, y: -1.2, z: 0 }, bounds: { x: 20, z: 20 } });
  assert.equal(fish.state, 'flee');
  for (let i = 0; i < 20; i += 1) {
    stepFish(fish, { dt: 0.05, boat: { x: 20, y: 0, z: 20 }, threatRadius: 2, schoolCenter: { x: 0, y: -1.2, z: 0 }, bounds: { x: 20, z: 20 } });
  }
  assert.equal(fish.state, 'recover', 'fish should settle and reorient before school state resumes');
});

test('fish schools spawn in visible water outside every island', () => {
  assert.equal(FISH_SCHOOL_CENTERS.length, 6);
  for (const [x, z] of FISH_SCHOOL_CENTERS) {
    for (const island of [{ x: -22, z: 17, radius: 16 }, { x: 18, z: 17, radius: 12 }, { x: 21, z: -19, radius: 14 }, { x: -56, z: 14, radius: 12 }]) {
      assert.ok(Math.hypot(x - island.x, z - island.z) > island.radius * 0.96 + 2, 'a school center must not be hidden under visible island geometry');
    }
  }
  const nearHarbor = FISH_SCHOOL_CENTERS.some(([x, z]) => Math.hypot(x - 1, z - 11) < 9);
  assert.ok(nearHarbor, 'at least one visible school should live near the harbor exit lane');
});

test('a fish school is close enough to the opening boat to read in the harbor view', () => {
  const openingBoat = START_POSITION;
  const nearestSchool = Math.min(...FISH_SCHOOL_CENTERS.map(([x, z]) => Math.hypot(x - openingBoat.x, z - openingBoat.z)));
  assert.ok(nearestSchool <= 12, 'the opening view should include a nearby fish school');
});
