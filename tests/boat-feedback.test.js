import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createWakeTrail, updateWakeTrail, getBoatMotionPose } from '../src/game/boat-feedback.js';
import { updateBoatWakeTrail } from '../src/game/boat-model.js';

const boat = (extra = {}) => ({ x: 0, z: 0, heading: 0, speed: 4.5, roll: 0, pitch: 0, ...extra });

test('idle boat leaves no foam and does not mutate physics', () => {
  const state = createWakeTrail();
  const source = Object.freeze(boat({ speed: 0 }));
  for (let i = 0; i < 100; i++) updateWakeTrail(state, source, i / 30);
  assert.equal(state.points.length, 0);
  assert.deepEqual(source, boat({ speed: 0 }));
});

test('trail records world-space stern positions and retains the curved route', () => {
  const state = createWakeTrail();
  updateWakeTrail(state, boat(), 0);
  updateWakeTrail(state, boat({ z: 1 }), .25);
  const first = { ...state.points[0] };
  updateWakeTrail(state, boat({ x: 1, z: 2, heading: Math.PI / 2 }), .5);
  assert.ok(state.points.length >= 3);
  assert.deepEqual(state.points[0], first, 'old foam must not follow the boat');
  assert.ok(state.points.some(point => Math.abs(point.x) > .1));
  assert.ok(Math.abs(first.z + 2.6) < .001);
});

test('distance sampling stays bounded and expired foam disappears even at idle', () => {
  const state = createWakeTrail();
  for (let i = 0; i < 600; i++) updateWakeTrail(state, boat({ z: i * .15 }), i / 30);
  assert.ok(state.points.length > 20 && state.points.length <= 48);
  updateWakeTrail(state, boat({ z: 90, speed: 0 }), 24);
  assert.equal(state.points.length, 0);
});

test('sub-spacing motion does not accumulate duplicate foam', () => {
  const state = createWakeTrail();
  for (let i = 0; i < 100; i++) updateWakeTrail(state, boat({ z: i * .001 }), i / 100);
  assert.equal(state.points.length, 1);
});

test('teleporting does not draw a foam bridge across the sea', () => {
  const state = createWakeTrail();
  updateWakeTrail(state, boat(), 0);
  updateWakeTrail(state, boat({ x: 100 }), .1);
  assert.equal(state.points.length, 1);
  assert.ok(state.points[0].x > 99);
});

test('restarting after the old foam expires starts a fresh trail at the current stern', () => {
  const state = createWakeTrail();
  updateWakeTrail(state, boat(), 0);
  updateWakeTrail(state, boat({ z: 1 }), .3);
  updateWakeTrail(state, boat({ z: 1, speed: 0 }), 4);
  assert.equal(state.points.length, 0);
  updateWakeTrail(state, boat({ z: 1.05 }), 4.05);
  assert.equal(state.points.length, 1);
  assert.ok(Math.abs(state.points[0].z + 1.55) < .001);
});

test('a brief pause keeps existing foam until its lifetime expires', () => {
  const state = createWakeTrail();
  updateWakeTrail(state, boat(), 0);
  updateWakeTrail(state, boat({ z: 1 }), .3);
  const retained = state.points.length;
  updateWakeTrail(state, boat({ z: 1, speed: 0 }), .6);
  assert.equal(state.points.length, retained);
  updateWakeTrail(state, boat({ z: 1.02 }), .65);
  assert.equal(state.points.length, retained + 1);
  assert.equal(state.points[0].time, 0);
});

test('foam ribbon draws both triangles for every retained trail segment', () => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(48 * 2 * 3), 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(48 * 2 * 3), 3));
  const mesh = new THREE.Mesh(geometry);
  for (const count of [0, 1, 2, 4]) {
    const points = Array.from({ length: count }, (_, index) => ({ x: index, z: 0, time: 0 }));
    updateBoatWakeTrail(mesh, points, 0);
    assert.equal(geometry.drawRange.count, Math.max(0, count - 1) * 6, `unexpected range for ${count} points`);
  }
});

test('motion is deterministic, bounded, and retains existing physical banking without doubling it', () => {
  const source = Object.freeze(boat({ roll: -.08, pitch: .02 }));
  for (let t = 0; t < 50; t += .1) {
    const pose = getBoatMotionPose(source, t);
    assert.deepEqual(pose, getBoatMotionPose(source, t));
    assert.ok(Math.abs(pose.y - .06) <= .08);
    assert.ok(Math.abs(pose.roll - source.roll) <= .035);
    assert.ok(Math.abs(pose.pitch - source.pitch) <= .02);
  }
  assert.notEqual(getBoatMotionPose(source, 0).y, getBoatMotionPose(source, 1).y);
  assert.ok(getBoatMotionPose(source, 1).roll < getBoatMotionPose(boat({ roll: .08 }), 1).roll);
});
