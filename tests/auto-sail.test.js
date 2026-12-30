import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  BOAT_NAV_LIMIT,
  START_POSITION,
  createBoatState,
  getSailingInput,
  isWithinBoatBoundary,
  resolveBoatBarriers,
  stepBoat,
} from '../src/game/boat.js';
import { createAutoSail, getAutoSailInput } from '../src/game/auto-sail.js';
import { bindControls, isNavigableWaterAt } from '../src/game/controls.js';
import { createSceneWorld } from '../src/game/scene.js';
import { getDockBarrier, HARBOR_ROUTE, PORT_LAYOUT } from '../src/game/scene-art.js';
import { groundHeightAt } from '../src/game/island-terrain.js';
import { getCameraFrame, CAMERA_LOOK_OFFSET_X, MAX_CAMERA_DISTANCE } from '../src/game/view.js';

function sailTo(target, options = {}) {
  const boat = createBoatState(options.start ?? { x: 0, z: 0, heading: 0 });
  const auto = createAutoSail();
  const dt = 1 / 60;
  let result = null;
  let steps = 0;
  for (; steps < 60 * (options.seconds ?? 30); steps += 1) {
    result = getAutoSailInput(auto, boat, target, dt);
    stepBoat(boat, result.input, options.physics ?? {});
    if (result.done) break;
  }
  return { boat, result, steps, auto };
}

test('auto sail brakes before a nearby target and settles inside the arrival radius', () => {
  const { boat, result, steps } = sailTo({ x: 0, z: 16 });
  assert.ok(result?.done, `auto sail did not finish after ${steps} frames`);
  assert.ok(Math.hypot(boat.x, boat.z - 16) <= 0.9, `arrival distance ${Math.hypot(boat.x, boat.z - 16)}`);
  assert.ok(boat.speed < 0.4, `arrival speed ${boat.speed}`);
});

test('auto sail abandons a target when a real obstacle prevents progress', () => {
  const obstacle = { x: 0, z: 8, radius: 4 };
  const { result, steps, boat } = sailTo({ x: 0, z: 16 }, {
    seconds: 10,
    physics: { obstacles: [obstacle] },
  });
  assert.ok(result?.stuck, `auto sail did not abandon after ${steps} frames`);
  assert.ok(boat.z < 8, `boat crossed the obstacle at z=${boat.z}`);
});

test('auto sail abandons a fast orbit when historical best distance stops improving', () => {
  const state = createAutoSail();
  let result;
  for (let i = 0; i < 180; i += 1) {
    const angle = i * 0.08;
    const boat = {
      x: Math.cos(angle) * 5,
      z: Math.sin(angle) * 5,
      heading: -Math.PI / 2 - angle,
      vx: -Math.sin(angle),
      vz: Math.cos(angle),
      speed: 1,
      boostProgress: 0,
    };
    result = getAutoSailInput(state, boat, { x: 0, z: 0 }, 1 / 60);
    if (result.done) break;
  }
  assert.ok(result?.stuck, 'fast orbit must not be treated as normal progress');
});

test('auto sail gives a backward-facing boat time to turn before no-progress timeout', () => {
  const boat = createBoatState({ x: 0, z: 0, heading: Math.PI });
  const auto = createAutoSail();
  let result;
  for (let i = 0; i < 60 * 20; i += 1) {
    result = getAutoSailInput(auto, boat, { x: 0, z: 20 }, 1 / 60);
    stepBoat(boat, { ...result.input, dt: 1 / 60 });
    if (result.done) break;
  }
  assert.equal(result?.stuck, false, 'backward-facing start should turn instead of abandoning');
  assert.ok(Math.hypot(boat.x, boat.z - 20) <= 0.9, 'backward-facing start reaches target');
});

test('auto sail stops against the real scene island obstacle instead of circling forever', () => {
  const { islands, obstacles } = createSceneWorld(new THREE.Scene(), { shadows: false, shadowMapSize: 512, name: 'high' });
  const boat = createBoatState({ x: -30, z: 35, heading: Math.PI });
  const auto = createAutoSail();
  const target = { x: -8.5, z: 17 };
  const physics = { obstacles, getWaterDepth: (x, z) => -groundHeightAt(x, z, islands) };
  let result;
  let frames = 0;
  for (; frames < 60 * 20; frames += 1) {
    result = getAutoSailInput(auto, boat, target, 1 / 60);
    stepBoat(boat, result.input, physics);
    if (result.done) break;
  }
  assert.ok(result?.stuck, `real obstacle should stop navigation, frames=${frames}`);
  assert.ok(Math.hypot(target.x - boat.x, target.z - boat.z) > 10, 'stuck exit must not pretend to arrive');
});

test('auto sail abandons a shallow target after three seconds of Shift+W drift', () => {
  const { islands, obstacles } = createSceneWorld(new THREE.Scene(), { shadows: false, shadowMapSize: 512, name: 'high' });
  const barriers = islands.filter(island => island.type === 'port')
    .map(island => getDockBarrier(island, PORT_LAYOUT.dock));
  const buoys = HARBOR_ROUTE.buoys.map(buoy => ({ x: buoy.x, z: buoy.z, radius: buoy.radius }));
  const physics = { obstacles, buoys, getWaterDepth: (x, z) => -groundHeightAt(x, z, islands) };
  const boat = createBoatState(START_POSITION);
  for (let frame = 0; frame < 60 * 3; frame += 1) {
    const input = getSailingInput(0, -1, boat.heading);
    stepBoat(boat, { ...input, dt: 1 / 60, boost: true }, physics);
    resolveBoatBarriers(boat, barriers);
  }
  const target = { x: -30, z: 35 };
  const auto = createAutoSail();
  let result;
  let frames = 0;
  for (; frames < 60 * 10; frames += 1) {
    result = getAutoSailInput(auto, boat, target, 1 / 60);
    stepBoat(boat, { ...result.input, dt: 1 / 60, boost: false }, physics);
    resolveBoatBarriers(boat, barriers);
    if (result.done) break;
  }
  const remaining = Math.hypot(target.x - boat.x, target.z - boat.z);
  assert.ok(result?.stuck, `shallow target should exit as stuck after ${frames} frames`);
  assert.ok(remaining > 0.9, 'stuck exit must not pretend to arrive');
});

test('legacy click targets arrive with real obstacles, buoys, water depth and Shift dt', () => {
  const { islands, obstacles } = createSceneWorld(new THREE.Scene(), { shadows: false, shadowMapSize: 512, name: 'high' });
  const barriers = islands.filter(island => island.type === 'port')
    .map(island => getDockBarrier(island, PORT_LAYOUT.dock));
  const buoys = HARBOR_ROUTE.buoys.map(buoy => ({ x: buoy.x, z: buoy.z, radius: buoy.radius }));
  const physics = {
    obstacles,
    buoys,
    getWaterDepth: (x, z) => -groundHeightAt(x, z, islands),
  };
  for (const scenario of [
    { target: { x: -36, z: 35 }, boost: false },
    { target: { x: -36, z: 35 }, boost: true },
    { target: { x: -39, z: 32 }, boost: true },
    { target: { x: -39, z: 32 }, boost: false },
    { target: { x: -55, z: 35 }, boost: true },
  ]) {
    const boat = createBoatState(START_POSITION);
    const auto = createAutoSail();
    let result;
    let frames = 0;
    for (; frames < 60 * 180; frames += 1) {
      result = getAutoSailInput(auto, boat, scenario.target, 1 / 60);
      stepBoat(boat, { ...result.input, dt: 1 / 60, boost: scenario.boost }, physics);
      resolveBoatBarriers(boat, barriers);
      if (result.done) break;
    }
    const remaining = Math.hypot(scenario.target.x - boat.x, scenario.target.z - boat.z);
    assert.equal(result?.stuck, false, `${JSON.stringify(scenario.target)} must not abandon`);
    assert.ok(result?.done, `${JSON.stringify(scenario.target)} did not finish in ${frames} frames`);
    assert.ok(remaining <= 0.9, `${JSON.stringify(scenario.target)} remaining distance ${remaining}`);
    assert.ok(boat.speed < 0.4, `${JSON.stringify(scenario.target)} arrival speed ${boat.speed}`);
    for (let i = 0; i < 180; i += 1) stepBoat(boat, { throttle: 0, steer: 0, dt: 1 / 60, boost: scenario.boost }, physics);
    assert.ok(Math.hypot(boat.x - scenario.target.x, boat.z - scenario.target.z) <= 0.9, 'sliding after release must not overshoot');
  }
});

test('auto sail allows a boosted sideways approach to turn before abandoning a valid open-water target', () => {
  const { islands, obstacles } = createSceneWorld(new THREE.Scene(), { shadows: false, shadowMapSize: 512, name: 'high' });
  const barriers = islands.filter(island => island.type === 'port')
    .map(island => getDockBarrier(island, PORT_LAYOUT.dock));
  const buoys = HARBOR_ROUTE.buoys.map(buoy => ({ x: buoy.x, z: buoy.z, radius: buoy.radius }));
  const physics = { obstacles, buoys, getWaterDepth: (x, z) => -groundHeightAt(x, z, islands) };
  const boat = createBoatState(START_POSITION);
  for (let frame = 0; frame < 600; frame += 1) {
    const input = getSailingInput(-1, 0, boat.heading);
    stepBoat(boat, { ...input, dt: 1 / 60, boost: true }, physics);
    resolveBoatBarriers(boat, barriers);
  }
  const target = { x: -66, z: 28 };
  const auto = createAutoSail();
  let result;
  for (let frame = 0; frame < 60 * 20; frame += 1) {
    result = getAutoSailInput(auto, boat, target, 1 / 60);
    stepBoat(boat, { ...result.input, dt: 1 / 60, boost: false }, physics);
    resolveBoatBarriers(boat, barriers);
    if (result.done) break;
  }
  assert.equal(result?.stuck, false, `valid target abandoned at ${Math.hypot(target.x - boat.x, target.z - boat.z)}u`);
  assert.ok(result?.done, 'valid target should eventually settle');
  assert.ok(Math.hypot(target.x - boat.x, target.z - boat.z) <= 0.9);
  assert.ok(boat.speed < 0.4);
});

test('auto sail abandons a fluctuating orbit after one re-approach reset', () => {
  const state = createAutoSail();
  const target = { x: 0, z: 0 };
  let result;
  for (let frame = 0; frame < 60 * 10; frame += 1) {
    const distance = frame === 0 ? 5 : frame === 1 ? 5.5 : frame % 2 === 0 ? 5.45 : 5.5;
    const boat = {
      x: distance,
      z: 0,
      heading: 0,
      headingVelocity: 0,
      speed: 1,
      boostProgress: 0,
    };
    result = getAutoSailInput(state, boat, target, 1 / 60);
    if (result.done) break;
  }
  assert.ok(result?.stuck, 'a fluctuating orbit that never improves must eventually exit');
});

test('manual physics and click navigation share a camera-safe water boundary', () => {
  const { halfWidth } = getCameraFrame(MAX_CAMERA_DISTANCE, 32 / 9);
  assert.ok(BOAT_NAV_LIMIT + CAMERA_LOOK_OFFSET_X + halfWidth < 450, 'ultrawide right edge stays over water');
  assert.equal(isWithinBoatBoundary(BOAT_NAV_LIMIT, 0), true);
  assert.equal(isWithinBoatBoundary(BOAT_NAV_LIMIT + 0.01, 0), false);
  assert.equal(isNavigableWaterAt(BOAT_NAV_LIMIT + 1, 0, []), false);
  const boat = createBoatState({ x: 0, z: 0, heading: Math.PI / 2 });
  for (let i = 0; i < 6000; i += 1) stepBoat(boat, { throttle: 1, steer: 0, dt: 1 / 60 });
  assert.ok(boat.x <= BOAT_NAV_LIMIT + 1e-6, `manual boat escaped x=${boat.x}`);
  assert.ok(boat.speed < 0.4, `boundary did not stop boat speed=${boat.speed}`);
});

function controlsHarness() {
  const globalListeners = new Map();
  const canvasListeners = new Map();
  const touchListeners = new Map();
  const previous = { add: globalThis.addEventListener, remove: globalThis.removeEventListener, document: globalThis.document };
  const track = (map, type, fn) => {
    if (!map.has(type)) map.set(type, new Set());
    map.get(type).add(fn);
  };
  const fire = (map, type, event) => [...(map.get(type) ?? [])].forEach(fn => fn(event));
  globalThis.addEventListener = (type, fn) => track(globalListeners, type, fn);
  globalThis.removeEventListener = () => {};
  const touchButton = {
    dataset: { key: 'up' },
    addEventListener: (type, fn) => track(touchListeners, type, fn),
    removeEventListener: () => {},
  };
  globalThis.document = { querySelector: () => null, querySelectorAll: () => [touchButton] };
  const canvas = {
    addEventListener: (type, fn) => track(canvasListeners, type, fn),
    removeEventListener: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
  };
  return {
    canvas,
    touchButton,
    fireGlobal: (type, event) => fire(globalListeners, type, event),
    fireCanvas: (type, event) => fire(canvasListeners, type, event),
    fireTouch: (type, event) => fire(touchListeners, type, event),
    restore() {
      if (previous.add === undefined) delete globalThis.addEventListener; else globalThis.addEventListener = previous.add;
      if (previous.remove === undefined) delete globalThis.removeEventListener; else globalThis.removeEventListener = previous.remove;
      if (previous.document === undefined) delete globalThis.document; else globalThis.document = previous.document;
    },
  };
}

test('controls gate touch input, preserve Ctrl+wheel, and leave focused button Space native', () => {
  const harness = controlsHarness();
  const keys = new Set();
  let clears = 0;
  const zooms = [];
  const controls = bindControls({
    canvas: harness.canvas,
    camera: {},
    keys,
    getOcean: () => null,
    onTarget: () => {},
    onClearTarget: () => { clears += 1; },
    onZoom: delta => zooms.push(delta),
    onReset: () => {},
  });
  try {
    controls.setEnabled(false);
    harness.fireTouch('pointerdown', { preventDefault() {} });
    assert.equal(keys.size, 0, 'disabled touch controls must not drive');
    controls.setEnabled(true);
    clears = 0;
    harness.fireTouch('pointerdown', { preventDefault() {} });
    assert.deepEqual([...keys], ['ArrowUp']);
    harness.fireTouch('pointerup', { preventDefault() {} });
    const ctrlWheel = { deltaY: 4, ctrlKey: true, preventDefault() { throw new Error('Ctrl+wheel must remain browser-native'); } };
    harness.fireCanvas('wheel', ctrlWheel);
    assert.deepEqual(zooms, []);
    let prevented = false;
    harness.fireGlobal('keydown', { code: 'Space', target: { tagName: 'BUTTON' }, preventDefault() { prevented = true; } });
    assert.equal(prevented, false);
    assert.equal(clears, 0);
    harness.fireGlobal('keydown', { code: 'Space', target: { tagName: 'BODY' }, preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(clears, 1);
  } finally {
    controls.dispose();
    harness.restore();
  }
});
