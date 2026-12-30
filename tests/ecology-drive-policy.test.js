import test from 'node:test';
import assert from 'node:assert/strict';
import { canHoldObservation, chooseSafeEscape, shortlistApproachPoints } from '../scripts/ecology-drive-policy.mjs';
import { createBoatState, getSailingInput, stepBoat } from '../src/game/boat.js';

test('观察环刚在10米边界亮起不能绕过停车准入', () => {
  assert.equal(canHoldObservation({ distance: 9.93, speed: 1.18, minFish: 7.78, stopDistance: 9.7, stopFish: 7.5, predictedFish: 7.4 }), false);
  assert.equal(canHoldObservation({ distance: 8.2, speed: 0.6, minFish: 6.8, stopDistance: 8.3, stopFish: 6.7, predictedFish: 6.5 }), true);
});

test('近侧候选不因远侧鱼距略大被整体排除', () => {
  const points = [{ x: -2, z: 20, minFish: 6.1 }, ...Array.from({ length: 12 }, (_, i) => ({ x: i, z: 1, minFish: 6.7 }))];
  assert.ok(shortlistApproachPoints(points, -30, 35).includes(points[0]));
});

test('逃逸目的地向外但当前船头朝鱼时不得直接加油', () => {
  const boat = [-1.8071, 18.5600, 2.0171, 0.5985];
  const fish = [{ x: -4.3, z: 14.1, vx: 0.4, vz: 1.0 }];
  const result = chooseSafeEscape({ boat, velocity: { x: 0.55, z: -0.27 }, units: fish, waterClear: () => true });
  assert.ok(result === null || result.minMargin > 0.65);
  if (result) assert.ok(result.minFish >= 5.5);
});

test('朝外安全航向可以逃逸，独立积分确认全程未进入威胁圈', () => {
  const boat = [0, 7, 0, 0.2];
  const units = [{ x: 0, z: 0, vx: 0, vz: 0 }];
  const escape = chooseSafeEscape({ boat, velocity: { x: 0, z: 0.2 }, headingVelocity: 0.1, units, waterClear: () => true });
  assert.ok(escape, '存在朝外航向时不能一律拒绝');
  const state = { ...createBoatState({ x: 0, z: 7, heading: 0 }), vz: 0.2, speed: 0.2, headingVelocity: 0.1 };
  for (let i = 1; i <= 120; i++) {
    const active = i / 60 <= 0.23;
    const mx = active ? Number(escape.codes.includes('KeyD')) - Number(escape.codes.includes('KeyA')) : 0;
    const mz = active ? Number(escape.codes.includes('KeyS')) - Number(escape.codes.includes('KeyW')) : 0;
    stepBoat(state, { ...getSailingInput(mx, mz, state.heading), dt: 1 / 60 });
    assert.ok(Math.hypot(state.x, state.z) > 4.6 + state.speed * 0.35 + 0.65);
  }
});

test('缺失鱼速度不能以NaN绕过逃逸校验', () => {
  assert.equal(chooseSafeEscape({ boat: [0, 7, 0, 0], velocity: { x: 0, z: 0 }, units: [{ x: 0, z: 0 }], waterClear: () => true }), null);
});
