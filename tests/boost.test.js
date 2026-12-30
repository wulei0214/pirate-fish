import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BOOST_MAX_SPEED,
  BOOST_RAMP_DOWN,
  BOOST_RAMP_UP,
  BOAT_COLLISION_MARGIN,
  MAX_SPEED,
  createBoatState,
  getBoostFactor,
  getEffectiveMaxSpeed,
  stepBoat,
} from '../src/game/boat.js';
import {
  BOOST_CAMERA_OFFSET,
  CAMERA_BACK_OFFSET,
  CAMERA_LOOK_OFFSET_X,
  CAMERA_LOOK_OFFSET_Z,
  CAMERA_MIN_HALF_WIDTH,
  DEFAULT_CAMERA_DISTANCE,
  MAX_CAMERA_DISTANCE,
  MIN_CAMERA_DISTANCE,
  PORTRAIT_CAMERA_LOOK_OFFSET_X,
  clampCameraDistance,
  computeBoostCameraOffset,
  getCameraFrame,
  getCameraPose,
  getEffectiveCameraDistance,
  getOrthographicBounds,
} from '../src/game/view.js';
import { BOOST_KEY_CODES, isBoostHeld, isManualDriving, manualMove } from '../src/game/gameplay.js';
import { bindControls } from '../src/game/controls.js';

const EPS = 1e-9;

function close(actual, expected, eps = EPS, message = '') {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${message || 'value'}: expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)})`,
  );
}

// ---------- TASK-01 Shift 输入 ----------

test('Shift boost keys recognize both Shift keys and never count as movement input', () => {
  assert.deepEqual([...BOOST_KEY_CODES], ['ShiftLeft', 'ShiftRight']);
  assert.ok(Object.isFrozen(BOOST_KEY_CODES), 'boost key list is a frozen constant');

  assert.equal(isBoostHeld(new Set(['ShiftLeft'])), true);
  assert.equal(isBoostHeld(new Set(['ShiftRight'])), true);
  assert.equal(isBoostHeld(new Set(['ShiftLeft', 'KeyW'])), true);
  assert.equal(isBoostHeld(new Set(['ShiftRight', 'ArrowUp'])), true);
  assert.equal(isBoostHeld(new Set(['KeyW', 'ArrowUp', 'Space'])), false);
  assert.equal(isBoostHeld(new Set()), false);
  assert.equal(isBoostHeld(null), false);
  assert.equal(isBoostHeld(['ShiftRight']), true, 'array key sources work like the existing drive helpers');

  const shiftOnly = new Set(['ShiftLeft', 'ShiftRight']);
  assert.equal(isManualDriving(shiftOnly), false, 'Shift must not cancel click auto-target sailing');
  assert.deepEqual(manualMove(shiftOnly), { moveX: 0, moveZ: 0 }, 'Shift must never become a movement direction');
  assert.equal(isManualDriving(new Set(['ShiftLeft', 'KeyW'])), true);
  assert.deepEqual(manualMove(new Set(['ShiftLeft', 'KeyW'])), { moveX: 0, moveZ: -1 });
});

function createControlsHarness() {
  const globalListeners = new Map();
  const canvasListeners = new Map();
  const resetListeners = new Map();
  const previous = {
    add: globalThis.addEventListener,
    remove: globalThis.removeEventListener,
    document: globalThis.document,
  };
  const track = (map, type, fn) => {
    if (!map.has(type)) map.set(type, new Set());
    map.get(type).add(fn);
  };
  const untrack = (map, type, fn) => map.get(type)?.delete(fn);
  const fire = (map, type, event) => {
    for (const fn of [...(map.get(type) ?? [])]) fn(event);
  };

  globalThis.addEventListener = (type, fn) => track(globalListeners, type, fn);
  globalThis.removeEventListener = (type, fn) => untrack(globalListeners, type, fn);
  globalThis.document = {
    querySelector: selector => (selector === '#reset-camera' ? resetButton : null),
    querySelectorAll: () => [],
  };
  const resetButton = {
    addEventListener: (type, fn) => track(resetListeners, type, fn),
    removeEventListener: (type, fn) => untrack(resetListeners, type, fn),
  };
  const canvas = {
    addEventListener: (type, fn) => track(canvasListeners, type, fn),
    removeEventListener: (type, fn) => untrack(canvasListeners, type, fn),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1440, height: 900 }),
  };

  return {
    canvas,
    fireGlobal: (type, event) => fire(globalListeners, type, event),
    fireCanvas: (type, event) => fire(canvasListeners, type, event),
    clickReset: () => fire(resetListeners, 'click', {}),
    listenerCount: type => globalListeners.get(type)?.size ?? 0,
    restore() {
      if (previous.add === undefined) delete globalThis.addEventListener;
      else globalThis.addEventListener = previous.add;
      if (previous.remove === undefined) delete globalThis.removeEventListener;
      else globalThis.removeEventListener = previous.remove;
      if (previous.document === undefined) delete globalThis.document;
      else globalThis.document = previous.document;
    },
  };
}

test('controls bind both Shift keys through the shared key set, clear on blur, and keep wheel/Space behavior', () => {
  const harness = createControlsHarness();
  try {
    const keys = new Set();
    const calls = { cleared: 0, zoom: [], resets: 0 };
    const controls = bindControls({
      canvas: harness.canvas,
      camera: {},
      keys,
      getOcean: () => null,
      onTarget: () => {},
      onClearTarget: () => { calls.cleared += 1; },
      onZoom: delta => calls.zoom.push(delta),
      onReset: () => { calls.resets += 1; },
    });
    const press = (type, code) => {
      let prevented = false;
      harness.fireGlobal(type, { code, preventDefault() { prevented = true; } });
      return prevented;
    };

    assert.equal(press('keydown', 'ShiftLeft'), false, 'Shift needs no preventDefault');
    assert.ok(keys.has('ShiftLeft'), 'the existing keydown handler records event.code');
    press('keydown', 'ShiftLeft'); // 长按自动重复
    assert.equal([...keys].filter(code => code === 'ShiftLeft').length, 1, 'holding Shift does not duplicate the key');
    assert.equal(keys.size, 1);
    press('keydown', 'ShiftRight');
    assert.equal(isBoostHeld(keys), true);
    assert.equal(isManualDriving(keys), false);
    assert.equal(calls.cleared, 0, 'Shift must not cancel an autoTarget');

    assert.equal(press('keydown', 'ArrowUp'), true, 'arrow keys still prevent default scrolling');
    assert.equal(press('keydown', 'Space'), true);
    assert.equal(calls.cleared, 1, 'Space still clears the autoTarget');
    assert.deepEqual([...keys].sort(), ['ArrowUp', 'ShiftLeft', 'ShiftRight', 'Space']);
    press('keyup', 'ArrowUp');
    press('keyup', 'Space');
    press('keyup', 'ShiftLeft');
    assert.equal(isBoostHeld(keys), true, 'releasing one Shift keeps the other held');
    press('keyup', 'ShiftRight');
    assert.equal(isBoostHeld(keys), false);

    // Shift+滚轮仍交给 canvas wheel 监听，不产生浏览器快捷键冲突
    press('keydown', 'ShiftLeft');
    let wheelPrevented = false;
    harness.fireCanvas('wheel', { deltaY: 4, preventDefault() { wheelPrevented = true; } });
    assert.equal(wheelPrevented, true);
    assert.deepEqual(calls.zoom, [4 * 0.035], 'Shift+wheel still zooms through the existing canvas wheel handler');

    // 失焦清理：所有按住的键（含 Shift）一起清空
    press('keydown', 'KeyW');
    assert.equal(isBoostHeld(keys), true);
    assert.equal(isManualDriving(keys), true);
    harness.fireGlobal('blur', {});
    assert.equal(keys.size, 0, 'blur clears Shift and movement keys together');
    assert.equal(isBoostHeld(keys), false);
    assert.equal(isManualDriving(keys), false);

    harness.clickReset();
    assert.equal(calls.resets, 1, 'camera reset button still works');

    controls.dispose();
    assert.equal(harness.listenerCount('keydown'), 0);
    assert.equal(harness.listenerCount('keyup'), 0);
    assert.equal(harness.listenerCount('blur'), 0);
    press('keydown', 'ShiftLeft');
    assert.equal(keys.size, 0, 'disposed controls ignore later key events');
  } finally {
    harness.restore();
  }
});

// ---------- TASK-02 渐进加速 ----------

test('boost constants, curve and effective top speed are exported with the documented values', () => {
  assert.equal(MAX_SPEED, 4.5);
  assert.equal(BOOST_MAX_SPEED, 6.5);
  assert.equal(BOOST_RAMP_UP, 1.2);
  assert.equal(BOOST_RAMP_DOWN, 1.0);

  assert.equal(getBoostFactor(0), 0);
  assert.equal(getBoostFactor(0.5), 0.5);
  assert.equal(getBoostFactor(1), 1);
  close(getBoostFactor(0.25), 0.15625);
  assert.equal(getBoostFactor(-1), 0, 'progress below 0 clamps');
  assert.equal(getBoostFactor(2), 1, 'progress above 1 clamps');
  assert.equal(getBoostFactor(Number.NaN), 0);

  assert.equal(getEffectiveMaxSpeed(0), 4.5);
  assert.equal(getEffectiveMaxSpeed(0.5), 5.5);
  assert.equal(getEffectiveMaxSpeed(1), 6.5);
  assert.equal(getEffectiveMaxSpeed(2), 6.5);
  assert.equal(getEffectiveMaxSpeed(-1), 4.5);

  const fresh = createBoatState({ x: 1, z: 2, heading: 3 });
  assert.equal(fresh.boostProgress, 0, 'new boat states start without boost');
  for (const key of ['x', 'z', 'heading', 'headingVelocity', 'vx', 'vz', 'speed', 'roll', 'pitch', 'autoTarget']) {
    assert.ok(key in fresh, `legacy boat state field ${key} is kept`);
  }
});

// 改 boat.js 之前采集的旧代码轨迹（无 Shift）；每个数字都必须逐值保持。
const LEGACY_TRAJECTORIES = [
  {
    name: 'manual forward',
    state: { x: 0, z: 0, heading: Math.PI },
    input: { moveX: 0, moveZ: -1, dt: 1 / 60 },
    steps: 180,
    expected: {
      x: 1.270366946315522e-15, z: -10.373333333333319, heading: 3.141592653589793, headingVelocity: 0,
      vx: 5.51091059616309e-16, vz: -4.5, speed: 4.5, roll: 0, pitch: 0.02499977911447008,
    },
  },
  {
    name: 'manual diagonal',
    state: { x: -30, z: 35, heading: Math.PI },
    input: { moveX: 0.6, moveZ: -0.8, dt: 1 / 60 },
    steps: 240,
    expected: {
      x: -21.62104927476901, z: 22.800021773181644, heading: 2.498058173516211,
      headingVelocity: 0.00007672304132985916, vx: 2.7001201351056325, vz: -3.5999098955386564,
      speed: 4.499999999999999, roll: -0.000006137843306388732, pitch: 0.02499977911447008,
    },
  },
  {
    name: 'auto throttle',
    state: { x: 0, z: 0, heading: 0 },
    input: { throttle: 1, steer: 0.35, dt: 1 / 60 },
    steps: 180,
    expected: {
      x: 6.82679505972516, z: 7.077629734873381, heading: 1.3004444426462105,
      headingVelocity: 0.45499999999999996, vx: 4.33654640160778, vz: 1.2018175014130117,
      speed: 4.5, roll: -0.036399999999999995, pitch: 0.02499977911447008,
    },
  },
  {
    name: 'auto reverse',
    state: { x: 0, z: 0, heading: 0 },
    input: { throttle: -0.8, steer: -0.5, dt: 1 / 60 },
    steps: 120,
    expected: {
      x: 0.05813199432695198, z: -2.281415948935706, heading: -0.04668072655251776,
      headingVelocity: -0.02354333333333334, vx: 0.05879635626528741, vz: -1.2586274224288636,
      speed: 1.2599999999999998, roll: 0.0005273706666666667, pitch: 0.01067110009021782,
    },
  },
  {
    name: 'slide along island',
    state: { x: 10, z: 0, heading: 0 },
    input: { moveX: 0, moveZ: 1, dt: 1 / 60 },
    steps: 90,
    obstacles: [{ x: 0, z: 0, radius: 8.4 }],
    expected: {
      x: 10.4, z: 3.6017866666666647, heading: 0, headingVelocity: 0, vx: 0, vz: 4.5,
      speed: 4.5, roll: 0, pitch: 0.02499977911447008,
    },
  },
  {
    name: 'straight into island',
    state: { x: 0, z: 24, heading: Math.PI },
    input: { throttle: 1, steer: 0, dt: 0.05 },
    steps: 600,
    obstacles: [{ x: 0, z: 0, radius: 9.5 }],
    expected: {
      x: 2.9228259132509385e-15, z: 11.502999999999988, heading: 3.141592653589793, headingVelocity: 0,
      vx: 4.334923785517578e-17, vz: 0, speed: 4.334923785517578e-17, roll: 0, pitch: 3.7930583123278807e-19,
    },
  },
  {
    name: 'hard turn',
    state: { x: 0, z: 0, heading: 0 },
    input: { throttle: 1, steer: 1, dt: 1 / 60 },
    steps: 600,
    expected: {
      x: -0.9099579101127754, z: -1.3018819561217094, heading: 12.714348593185159,
      headingVelocity: 1.299513444142972, vx: 0.5638937045457993, vz: 4.45082050561137,
      speed: 4.486399367332008, roll: -0.10364686744253276, pitch: 0.024999996128175966,
    },
  },
];

test('without Shift the boat keeps legacy trajectories, 4.5 top speed and zero boost progress', () => {
  for (const scenario of LEGACY_TRAJECTORIES) {
    const state = createBoatState(scenario.state);
    for (let i = 0; i < scenario.steps; i += 1) {
      stepBoat(state, scenario.input, { obstacles: scenario.obstacles ?? [] });
    }
    for (const [field, expected] of Object.entries(scenario.expected)) {
      close(state[field], expected, EPS, `${scenario.name} ${field}`);
    }
    assert.equal(state.boostProgress, 0, `${scenario.name}: no Shift means no boost progress`);
  }

  // 显式 boost:false 与完全不传 boost 完全等价（旧调用方兼容）
  const implicit = createBoatState({ x: 0, z: 0, heading: Math.PI });
  const explicit = createBoatState({ x: 0, z: 0, heading: Math.PI });
  for (let i = 0; i < 180; i += 1) {
    stepBoat(implicit, { moveX: 0, moveZ: -1, dt: 1 / 60 });
    stepBoat(explicit, { moveX: 0, moveZ: -1, dt: 1 / 60, boost: false });
  }
  assert.deepEqual(explicit, implicit);
});

test('boost progress ramps smoothly from 0 to 1 over 1.2 seconds and clamps at 1', () => {
  const state = createBoatState();
  stepBoat(state, { throttle: 0, steer: 0, dt: 1 / 60, boost: true });
  close(state.boostProgress, 1 / 60 / BOOST_RAMP_UP, 1e-12, 'first frame adds dt / 1.2');
  let previous = state.boostProgress;
  for (let i = 2; i <= 36; i += 1) {
    stepBoat(state, { throttle: 0, steer: 0, dt: 1 / 60, boost: true });
    assert.ok(state.boostProgress >= previous, 'progress is monotonic while Shift is held');
    previous = state.boostProgress;
  }
  close(state.boostProgress, 0.5, 1e-9, '0.6s of Shift is half progress');
  for (let i = 37; i <= 72; i += 1) stepBoat(state, { throttle: 0, steer: 0, dt: 1 / 60, boost: true });
  close(state.boostProgress, 1, 1e-12, '1.2s of Shift reaches full progress');
  for (let i = 0; i < 60; i += 1) stepBoat(state, { throttle: 0, steer: 0, dt: 1 / 60, boost: true });
  assert.equal(state.boostProgress, 1, 'holding Shift never pushes progress past 1');
  assert.equal(state.speed, 0, 'holding Shift while idle only charges progress, it does not move the boat');
  close(getEffectiveMaxSpeed(state.boostProgress), BOOST_MAX_SPEED);
});

test('boost ramp, speed and distance follow elapsed time rather than frame count', () => {
  const results = [];
  for (const dt of [1 / 30, 1 / 60, 1 / 120]) {
    const state = createBoatState({ x: 0, z: 0, heading: 0 });
    const steps = Math.round(0.6 / dt);
    for (let i = 0; i < steps; i += 1) stepBoat(state, { throttle: 1, steer: 0, dt, boost: true });
    const half = { progress: state.boostProgress, speed: state.speed, z: state.z };
    for (let i = 0; i < steps; i += 1) stepBoat(state, { throttle: 1, steer: 0, dt, boost: true });
    results.push({ dt, half, full: { progress: state.boostProgress, speed: state.speed, z: state.z } });
  }
  for (const { dt, half, full } of results) {
    close(half.progress, 0.5, 1e-9, `progress at 0.6s (dt=${dt})`);
    close(half.speed, 3.2 * 0.6, 1e-9, `speed at 0.6s (dt=${dt})`);
    close(full.progress, 1, 1e-9, `progress at 1.2s (dt=${dt})`);
    close(full.speed, 3.2 * 1.2, 1e-9, `speed at 1.2s (dt=${dt})`);
  }
  // 位移用显式欧拉积分，步长越大略微领先；同一总时长内累计距离差异必须很小。
  const halfZ = results.map(result => result.half.z);
  const fullZ = results.map(result => result.full.z);
  assert.ok(Math.max(...halfZ) - Math.min(...halfZ) < 0.05, `0.6s distances disagree: ${halfZ.join(', ')}`);
  assert.ok(Math.max(...fullZ) - Math.min(...fullZ) < 0.08, `1.2s distances disagree: ${fullZ.join(', ')}`);
  assert.ok(halfZ.every(z => z > 0.55 && z < 0.65), `0.6s distances are in the expected range: ${halfZ.join(', ')}`);
});

test('releasing Shift ramps progress back down over 1.0 second across frame rates', () => {
  for (const dt of [1 / 30, 1 / 60, 1 / 120]) {
    const state = createBoatState();
    state.boostProgress = 1;
    const steps = Math.round(0.5 / dt);
    for (let i = 0; i < steps; i += 1) stepBoat(state, { throttle: 0, steer: 0, dt, boost: false });
    close(state.boostProgress, 0.5, 1e-9, `progress 0.5s after release (dt=${dt})`);
    for (let i = 0; i < steps; i += 1) stepBoat(state, { throttle: 0, steer: 0, dt, boost: false });
    close(state.boostProgress, 0, 1e-9, `progress 1.0s after release (dt=${dt})`);
    assert.equal(state.boostProgress, 0, 'progress clamps at 0');
    stepBoat(state, { throttle: 0, steer: 0, dt, boost: true });
    assert.ok(state.boostProgress > 0 && state.boostProgress <= dt / BOOST_RAMP_UP + 1e-9, 'pressing Shift again starts from 0');
  }
});

test('stepBoat clamps dt to 0.05s, so long frames slow the boost ramp in real time', () => {
  const up = createBoatState();
  stepBoat(up, { throttle: 0, steer: 0, dt: 0.25, boost: true });
  close(up.boostProgress, 0.05 / BOOST_RAMP_UP, 1e-12, 'ramp up uses the clamped 0.05s step');
  assert.ok(up.boostProgress < 0.25 / BOOST_RAMP_UP, 'raw 0.25s must not be used');

  const down = createBoatState();
  down.boostProgress = 1;
  stepBoat(down, { throttle: 0, steer: 0, dt: 0.25, boost: false });
  close(down.boostProgress, 1 - 0.05 / BOOST_RAMP_DOWN, 1e-12, 'ramp down uses the clamped 0.05s step');
});

// ---------- TASK-02 船只运动 ----------

test('held Shift raises cruise speed past 4.5 but never above 6.5 for either input branch', () => {
  const scenarios = [
    {
      name: 'auto throttle',
      create: () => createBoatState({ x: 0, z: 0, heading: 0 }),
      input: dt => ({ throttle: 1, steer: 0, dt }),
    },
    {
      name: 'manual move',
      create: () => createBoatState({ x: 0, z: 0, heading: Math.PI }),
      input: dt => ({ moveX: 0, moveZ: -1, dt }),
    },
  ];
  for (const scenario of scenarios) {
    const state = scenario.create();
    let maxSpeed = 0;
    let midSpeed = 0;
    for (let i = 0; i < 900; i += 1) {
      stepBoat(state, { ...scenario.input(1 / 60), boost: true }, { obstacles: [] });
      maxSpeed = Math.max(maxSpeed, state.speed);
      if (i === 89) midSpeed = state.speed;
    }
    assert.ok(midSpeed > MAX_SPEED, `${scenario.name}: 1.5s of Shift must exceed the old 4.5 cap, got ${midSpeed}`);
    close(state.speed, BOOST_MAX_SPEED, 1e-6, `${scenario.name}: sustained boosted cruise speed`);
    assert.ok(maxSpeed <= BOOST_MAX_SPEED + EPS, `${scenario.name}: speed must stay within 6.5, got ${maxSpeed}`);
    assert.equal(state.boostProgress, 1);
  }

  // 急转时横向分量不能把速度模长推过 6.5
  const turning = createBoatState({ x: 0, z: 0, heading: 0 });
  let maxTurnSpeed = 0;
  for (let i = 0; i < 900; i += 1) {
    stepBoat(turning, { throttle: 1, steer: 1, dt: 1 / 60, boost: true }, { obstacles: [] });
    maxTurnSpeed = Math.max(maxTurnSpeed, turning.speed);
  }
  assert.ok(maxTurnSpeed <= BOOST_MAX_SPEED + EPS, `turning speed must stay within 6.5, got ${maxTurnSpeed}`);
  assert.ok(maxTurnSpeed > MAX_SPEED, 'turning under boost still exceeds the old cap');
});

test('manual and auto-throttle driving share the same boosted target speed', () => {
  const auto = createBoatState({ x: 0, z: 0, heading: 0 });
  const manual = createBoatState({ x: 0, z: 0, heading: Math.PI });
  for (let i = 0; i < 600; i += 1) {
    stepBoat(auto, { throttle: 1, steer: 0, dt: 1 / 60, boost: true });
    stepBoat(manual, { moveX: 0, moveZ: -1, dt: 1 / 60, boost: true });
  }
  close(auto.speed, BOOST_MAX_SPEED, EPS, 'full throttle boosted cruise');
  close(manual.speed, BOOST_MAX_SPEED, EPS, 'full manual boosted cruise');
  close(auto.speed, manual.speed, EPS, 'manual and auto share one cap');

  const autoHalf = createBoatState({ x: 0, z: 0, heading: 0 });
  const manualHalf = createBoatState({ x: 0, z: 0, heading: Math.PI });
  for (let i = 0; i < 600; i += 1) {
    stepBoat(autoHalf, { throttle: 0.5, steer: 0, dt: 1 / 60, boost: true });
    stepBoat(manualHalf, { moveX: 0, moveZ: -0.5, dt: 1 / 60, boost: true });
  }
  close(autoHalf.speed, 0.5 * BOOST_MAX_SPEED, EPS, 'half throttle uses half the boosted cap');
  close(manualHalf.speed, 0.5 * BOOST_MAX_SPEED, EPS, 'half move length uses half the boosted cap');
});

test('boosted driving still collides with islands, slides along shorelines, and slows on impact', () => {
  // 正对撞岛：全程不进入 9.5 + 2 的碰撞边界
  const headOn = createBoatState({ x: 0, z: 30, heading: Math.PI });
  let minRadius = Infinity;
  let maxSpeed = 0;
  for (let i = 0; i < 600; i += 1) {
    stepBoat(headOn, { throttle: 1, steer: 0, dt: 1 / 60, boost: true }, { obstacles: [{ x: 0, z: 0, radius: 9.5 }] });
    minRadius = Math.min(minRadius, Math.hypot(headOn.x, headOn.z));
    maxSpeed = Math.max(maxSpeed, headOn.speed);
  }
  assert.ok(minRadius >= 9.5 + BOAT_COLLISION_MARGIN - 0.01, `boat entered the island: min radius ${minRadius}`);
  assert.ok(maxSpeed > MAX_SPEED && maxSpeed <= BOOST_MAX_SPEED + EPS, `boost was active before impact: ${maxSpeed}`);
  assert.ok(headOn.speed < 0.05, 'a head-on island hit still stops the boat');
  close(headOn.boostProgress, 1, 1e-9, 'progress keeps charging while blocked');

  // 沿岛边滑动：不穿岸线，还能沿切线滑出去重新加速
  const slide = createBoatState({ x: 10, z: 0, heading: 0 });
  let minSlideRadius = Infinity;
  for (let i = 0; i < 150; i += 1) {
    stepBoat(slide, { moveX: 0, moveZ: 1, dt: 1 / 60, boost: true }, { obstacles: [{ x: 0, z: 0, radius: 8.4 }] });
    minSlideRadius = Math.min(minSlideRadius, Math.hypot(slide.x, slide.z));
  }
  assert.ok(minSlideRadius >= 8.4 + BOAT_COLLISION_MARGIN - 0.01, `boat cut through the shoreline: min radius ${minSlideRadius}`);
  assert.ok(slide.z > 8, `boosted boat should slide around the island, z=${slide.z}`);
  assert.ok(slide.speed > MAX_SPEED, 'after clearing the shoreline the boat can accelerate again');
});

test('releasing Shift eases the boat back instead of stopping it instantly', () => {
  // 仍按住油门：1.0s 内从 6.5 平滑回落到 4.5
  const holding = createBoatState({ x: 0, z: 0, heading: 0 });
  for (let i = 0; i < 300; i += 1) stepBoat(holding, { throttle: 1, steer: 0, dt: 1 / 60, boost: true });
  close(holding.speed, 6.5, 1e-9);
  stepBoat(holding, { throttle: 1, steer: 0, dt: 1 / 60, boost: false });
  assert.ok(holding.speed > 6.4, `one frame after releasing Shift must not drop to 4.5: ${holding.speed}`);
  for (let i = 0; i < 29; i += 1) stepBoat(holding, { throttle: 1, steer: 0, dt: 1 / 60, boost: false });
  close(holding.speed, 5.5, 1e-9, 'speed 0.5s after release while holding throttle');
  for (let i = 0; i < 30; i += 1) stepBoat(holding, { throttle: 1, steer: 0, dt: 1 / 60, boost: false });
  close(holding.speed, 4.5, 1e-9, 'speed 1.0s after release while holding throttle');
  close(holding.boostProgress, 0, 1e-9);

  // 完全松开：靠 DRAG 2.4/s 继续减速，绝不瞬间归零
  const coasting = createBoatState({ x: 0, z: 0, heading: 0 });
  for (let i = 0; i < 300; i += 1) stepBoat(coasting, { throttle: 1, steer: 0, dt: 1 / 60, boost: true });
  stepBoat(coasting, { throttle: 0, steer: 0, dt: 1 / 60, boost: false });
  assert.ok(coasting.speed > 6.4, 'coasting must not stop on the release frame');
  for (let i = 0; i < 59; i += 1) stepBoat(coasting, { throttle: 0, steer: 0, dt: 1 / 60, boost: false });
  close(coasting.speed, 6.5 - 2.4, 1e-9, 'DRAG 2.4/s after one second of coasting');
  for (let i = 0; i < 120; i += 1) stepBoat(coasting, { throttle: 0, steer: 0, dt: 1 / 60, boost: false });
  assert.ok(coasting.speed >= 0 && coasting.speed < 0.1, 'drag eventually brings the boat to rest without reversing');
});

test('boost only raises forward speed; reverse keeps the unboosted 35% cap', () => {
  const reverse = createBoatState({ x: 0, z: 0, heading: 0 });
  let maxSpeed = 0;
  for (let i = 0; i < 600; i += 1) {
    stepBoat(reverse, { throttle: -1, steer: 0, dt: 1 / 60, boost: true });
    maxSpeed = Math.max(maxSpeed, reverse.speed);
  }
  close(maxSpeed, MAX_SPEED * 0.35, 1e-9, 'reverse stays at 4.5 * 0.35 while Shift is held');
  assert.equal(reverse.boostProgress, 1, 'Shift still charges progress while reversing');
  assert.ok(reverse.z < 0, 'throttle -1 still drives astern');
});

test('sustained Shift driving stays bounded without reversing or accelerating forever', () => {
  const state = createBoatState({ x: 0, z: 0, heading: 0 });
  let maxSpeed = 0;
  let previousZ = 0;
  for (let i = 0; i < 1800; i += 1) {
    stepBoat(state, { throttle: 1, steer: 0, dt: 1 / 60, boost: true });
    maxSpeed = Math.max(maxSpeed, state.speed);
    assert.ok(state.z >= previousZ, 'forward drive must not reverse');
    previousZ = state.z;
    assert.ok(Number.isFinite(state.x) && Number.isFinite(state.z) && Number.isFinite(state.speed), 'state stays finite');
  }
  assert.ok(maxSpeed <= BOOST_MAX_SPEED + EPS, `30s max speed must stay within 6.5, got ${maxSpeed}`);
  close(state.speed, BOOST_MAX_SPEED, 1e-9, 'cruise speed plateaus at 6.5');
  assert.equal(state.boostProgress, 1);
  assert.ok(state.z > 150 && state.z < 200, `30s at boosted cruise is about 188u, got ${state.z}`);
});

test('turning limits and roll/pitch stay bounded under boost', () => {
  const state = createBoatState({ x: 0, z: 0, heading: 0 });
  let maxHeadingVelocity = 0;
  let maxRoll = 0;
  let maxPitch = 0;
  for (let i = 0; i < 600; i += 1) {
    stepBoat(state, { throttle: 1, steer: 1, dt: 1 / 60, boost: true });
    maxHeadingVelocity = Math.max(maxHeadingVelocity, Math.abs(state.headingVelocity));
    maxRoll = Math.max(maxRoll, Math.abs(state.roll));
    maxPitch = Math.max(maxPitch, Math.abs(state.pitch));
  }
  assert.ok(maxHeadingVelocity <= 1.5 + EPS, `turn rate stays bounded at 1.5, got ${maxHeadingVelocity}`);
  assert.ok(maxRoll <= 1.5 * 0.08 + EPS, `roll stays bounded, got ${maxRoll}`);
  assert.ok(maxPitch <= 0.025 + EPS, `pitch stays bounded, got ${maxPitch}`);
  assert.ok(state.speed > MAX_SPEED && state.speed <= BOOST_MAX_SPEED + EPS, `speed while turning at boost: ${state.speed}`);
  assert.ok(state.heading > 1, 'holding steer 1 still turns the boat');
});

// ---------- TASK-03 摄像机 ----------

test('boost camera offset is zero at rest and reaches 8 at full boosted cruise', () => {
  assert.equal(BOOST_CAMERA_OFFSET, 8);
  assert.equal(computeBoostCameraOffset({ boostProgress: 1, speed: 6.5, effectiveMaxSpeed: 6.5 }), 8);
  assert.equal(computeBoostCameraOffset({ boostProgress: 1, speed: 0, effectiveMaxSpeed: 6.5 }), 0, 'holding Shift while stationary must not pull the camera back');
  assert.equal(computeBoostCameraOffset({ boostProgress: 0, speed: 6.5, effectiveMaxSpeed: 4.5 }), 0);
  close(computeBoostCameraOffset({ boostProgress: 0.5, speed: 5.5, effectiveMaxSpeed: 5.5 }), 4);
  close(computeBoostCameraOffset({ boostProgress: 1, speed: 3.25, effectiveMaxSpeed: 6.5 }), 4);
  close(computeBoostCameraOffset({ boostProgress: 0.25, speed: 6.5, effectiveMaxSpeed: 6.5 }), 1.25);
  close(computeBoostCameraOffset({ boostProgress: 1, speed: 12.5, effectiveMaxSpeed: 8 }), 8, EPS, 'offset uses the speed ratio, not the raw speed');
  close(computeBoostCameraOffset({ boostProgress: 1, speed: 4.5, effectiveMaxSpeed: 6.5 }), 8 * 4.5 / 6.5);
  assert.equal(computeBoostCameraOffset({ boostProgress: 1, speed: 99, effectiveMaxSpeed: 6.5 }), 8, 'speed ratio clamps at 1');
  assert.equal(computeBoostCameraOffset({ boostProgress: 2, speed: 6.5, effectiveMaxSpeed: 6.5 }), 8);
  assert.equal(computeBoostCameraOffset({ boostProgress: -1, speed: 6.5, effectiveMaxSpeed: 6.5 }), 0);
  assert.equal(computeBoostCameraOffset({ boostProgress: 1, speed: 6.5 }), 8, 'missing effectiveMaxSpeed falls back to 4.5 and clamps');
  assert.equal(computeBoostCameraOffset(), 0);
});

test('default camera distance, aspect and portrait minimum width are unchanged without boost', () => {
  assert.equal(DEFAULT_CAMERA_DISTANCE, 30);
  assert.equal(MIN_CAMERA_DISTANCE, 20);
  assert.equal(MAX_CAMERA_DISTANCE, 72);
  assert.equal(CAMERA_MIN_HALF_WIDTH, 32);
  assert.equal(getEffectiveCameraDistance(DEFAULT_CAMERA_DISTANCE, 0), DEFAULT_CAMERA_DISTANCE);
  assert.equal(getEffectiveCameraDistance(45, 0), 45, 'without boost the manual distance is used as-is');

  const desktop = getOrthographicBounds(DEFAULT_CAMERA_DISTANCE, 16 / 9);
  close(desktop.top, 30);
  close(desktop.bottom, -30);
  close((desktop.right - desktop.left) / (desktop.top - desktop.bottom), 16 / 9);
  const portrait = getOrthographicBounds(DEFAULT_CAMERA_DISTANCE, 390 / 844);
  assert.equal(portrait.right, 32, 'portrait default minimum half width is still 32');
  assert.equal(portrait.left, -32);
  assert.ok(portrait.top > DEFAULT_CAMERA_DISTANCE);

  // 第三个参数缺省 = 距离本身，旧两参/三参调用保持完全一致
  assert.deepEqual(getOrthographicBounds(DEFAULT_CAMERA_DISTANCE, 390 / 844, DEFAULT_CAMERA_DISTANCE), portrait);
  assert.deepEqual(getCameraFrame(DEFAULT_CAMERA_DISTANCE, 390 / 844, DEFAULT_CAMERA_DISTANCE), getCameraFrame(DEFAULT_CAMERA_DISTANCE, 390 / 844));
});

test('full boosted cruise pulls the camera from 30 to 38 and keeps look-at math', () => {
  const offset = computeBoostCameraOffset({ boostProgress: 1, speed: BOOST_MAX_SPEED, effectiveMaxSpeed: BOOST_MAX_SPEED });
  const distance = getEffectiveCameraDistance(DEFAULT_CAMERA_DISTANCE, offset);
  close(distance, 38);
  const bounds = getOrthographicBounds(distance, 16 / 9, DEFAULT_CAMERA_DISTANCE);
  close(bounds.top, 38, EPS, 'desktop top follows the effective distance');
  close(bounds.bottom, -38);
  const pose = getCameraPose({ x: -30, z: 35 }, distance, 16 / 9, DEFAULT_CAMERA_DISTANCE);
  close(pose.position.y, 38);
  assert.equal(pose.lookAt.x, -26);
  assert.equal(pose.lookAt.z, 28);
  assert.equal(pose.position.x, pose.lookAt.x);
  close(pose.position.z, pose.lookAt.z + 38 * CAMERA_BACK_OFFSET);
  close(pose.position.y, bounds.top, EPS, 'pose height and orthographic top share the same frame');
});

test('wheel zoom stays authoritative during boost and release returns to the latest manual distance', () => {
  const offset = computeBoostCameraOffset({ boostProgress: 1, speed: BOOST_MAX_SPEED, effectiveMaxSpeed: BOOST_MAX_SPEED });
  close(getEffectiveCameraDistance(40, offset), 48);
  close(getEffectiveCameraDistance(20, offset), 28);
  close(getEffectiveCameraDistance(70, offset), 72, EPS, 'boost + manual is clamped at 72');
  close(getEffectiveCameraDistance(40, 0), 40, EPS, 'after releasing Shift the latest manual distance wins');
  close(getEffectiveCameraDistance(20, 0), 20);
  close(getEffectiveCameraDistance(70, 0), 70);

  // 滚轮在 Shift 期间仍先改手动距离并 clamp，再加加速拉远量
  assert.equal(clampCameraDistance(18 + 4), 22);
  close(getEffectiveCameraDistance(clampCameraDistance(18 + 4), offset), 30);
});

test('effective camera distance is always clamped to 20..72', () => {
  assert.equal(getEffectiveCameraDistance(5, 0), 20);
  assert.equal(getEffectiveCameraDistance(5, 8), 20);
  assert.equal(getEffectiveCameraDistance(20, 8), 28);
  assert.equal(getEffectiveCameraDistance(72, 8), 72);
  assert.equal(getEffectiveCameraDistance(90, 0), 72);
  assert.equal(getEffectiveCameraDistance(30, -100), 20);
  assert.equal(getEffectiveCameraDistance(30, 100), 72);
  assert.equal(clampCameraDistance(5), 20);
  assert.equal(clampCameraDistance(500), 72);
});

test('boosted portrait frame widens the minimum half width while the default portrait frame stays at ±32', () => {
  const aspect = 390 / 844;
  const base = getCameraFrame(DEFAULT_CAMERA_DISTANCE, aspect, DEFAULT_CAMERA_DISTANCE);
  assert.equal(base.halfWidth, 32);
  const boosted = getCameraFrame(38, aspect, 30);
  close(boosted.halfWidth, 32 * 38 / 30, EPS, 'portrait minimum width scales with effective/manual');
  assert.ok(boosted.halfWidth > base.halfWidth, 'boosted portrait frame is horizontally wider');
  assert.ok(boosted.halfHeight > base.halfHeight, 'boosted portrait frame is taller too');

  const baseBounds = getOrthographicBounds(30, aspect, 30);
  const boostedBounds = getOrthographicBounds(38, aspect, 30);
  assert.equal(baseBounds.right, 32);
  assert.equal(baseBounds.left, -32);
  assert.equal(boostedBounds.right, boosted.halfWidth);
  assert.equal(boostedBounds.left, -boosted.halfWidth);
  assert.ok(boostedBounds.right > baseBounds.right);
  assert.ok(boostedBounds.top > baseBounds.top);
});

test('orthographic bounds and camera pose are derived from the same frame', () => {
  const cases = [
    { distance: 30, manual: 30, aspect: 16 / 9 },
    { distance: 38, manual: 30, aspect: 16 / 9 },
    { distance: 30, manual: 30, aspect: 390 / 844 },
    { distance: 38, manual: 30, aspect: 390 / 844 },
    { distance: 48, manual: 40, aspect: 390 / 844 },
    { distance: 28, manual: 20, aspect: 9 / 16 },
  ];
  for (const { distance, manual, aspect } of cases) {
    const frame = getCameraFrame(distance, aspect, manual);
    const bounds = getOrthographicBounds(distance, aspect, manual);
    const pose = getCameraPose({ x: 7, z: -3 }, distance, aspect, manual);
    close(bounds.left, -frame.halfWidth, EPS, `left for ${distance}/${manual}`);
    close(bounds.right, frame.halfWidth, EPS, `right for ${distance}/${manual}`);
    close(bounds.top, frame.halfHeight, EPS, `top for ${distance}/${manual}`);
    close(bounds.bottom, -frame.halfHeight, EPS, `bottom for ${distance}/${manual}`);
    close(pose.position.y, frame.halfHeight, EPS, `pose y for ${distance}/${manual}`);
    close(pose.lookAt.x, 7 + (aspect < 1 ? PORTRAIT_CAMERA_LOOK_OFFSET_X : CAMERA_LOOK_OFFSET_X), EPS);
    close(pose.lookAt.z, -3 + CAMERA_LOOK_OFFSET_Z, EPS);
    assert.equal(pose.position.x, pose.lookAt.x);
    close(pose.position.z, pose.lookAt.z + frame.halfHeight * CAMERA_BACK_OFFSET, EPS);
  }
});

// ---------- TASK-03 main.js 接线（Node 下无法加载 WebGL 主入口，做源码级守护） ----------

test('main.js wires Shift boost, split camera distance and the R3.5 debug fields', () => {
  const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(source, /isBoostHeld\(keys\)/, 'main reads Shift through the shared gameplay helper');
  assert.match(source, /stepBoat\(boat, \{ \.\.\.sailing, dt, boost \}, \{ obstacles, buoys, getWaterDepth: getWaterDepthAt \}\)/, 'boost reaches stepBoat with the R5-P physics options in both manual and auto sailing');
  assert.match(source, /let manualCameraDistance = DEFAULT_CAMERA_DISTANCE;/, 'camera distance is split into manual + boost offset');
  assert.match(source, /computeBoostCameraOffset\(\{ boostProgress: boat\.boostProgress, speed: boat\.speed, effectiveMaxSpeed \}\)/, 'boost camera target derives from boat state');
  assert.match(source, /getEffectiveCameraDistance\(manualCameraDistance, boostCameraOffset\)/, 'effective distance = clamp(manual + boost)');
  assert.match(source, /getCameraPose\(seaFocus \?\? boat, currentCameraDistance\(\), innerWidth \/ innerHeight, manualCameraDistance\)/, 'pose uses effective + manual and falls back to the moving boat when following');
  assert.match(source, /targetOffset = seaFocus \? 0 : computeBoostCameraOffset/, 'looking around is not affected by boat boost');
  assert.match(source, /getOrthographicBounds\(distance, aspect, manualCameraDistance\)/, 'bounds use effective + manual');
  assert.match(source, /boostCameraOffset \+= \(targetOffset - boostCameraOffset\) \* follow/, 'camera offset is smoothed, not snapped');
  assert.match(source, /manualCameraDistance = clampCameraDistance\(manualCameraDistance \+ delta\)/, 'wheel zoom still edits the manual distance');
  assert.match(source, /function resetRun\(\)[\s\S]*?manualCameraDistance = DEFAULT_CAMERA_DISTANCE;/, 'new voyages restore manual distance 30');
  assert.match(source, /distance,\s*\n\s*manualDistance: manualCameraDistance,\s*\n\s*boostOffset: boostCameraOffset,\s*\n\s*effectiveDistance: distance,/, 'getCameraState exposes distance/manualDistance/boostOffset/effectiveDistance');
  assert.match(source, /boostProgress: boat\.boostProgress,/, 'getState().boat exposes boostProgress');
  assert.match(source, /effectiveMaxSpeed: getEffectiveMaxSpeed\(boat\.boostProgress\),/, 'getState().boat exposes effectiveMaxSpeed');
  assert.match(source, /boosting: isBoostHeld\(keys\),/, 'getState().boat exposes boosting');
  assert.match(source, /getPressedKeys: \(\) => \[\.\.\.keys\]/, 'debug API exposes pressed keys');
});
