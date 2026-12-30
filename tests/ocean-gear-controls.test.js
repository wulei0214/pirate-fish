import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CONFIG } from '../src/career/config.js';
import { createGearControls } from '../src/career/gear-controls.js';
import { moveHelm } from '../src/career/helm.js';
import { createCareer, dispatch } from '../src/career/simulation.js';

const boat = { x: 0, z: 0, heading: 0, speed: 0, pull: false };
const hooked = { type: 'rod', stage: 'hooked', index: 0, hours: 1 };

test('竿线等待不涨进度，实际按住 Space 并松手才可以收线', () => {
  const controls = createGearControls();
  const waiting = { ...hooked, stage: 'waiting', hours: 0 };
  assert.equal(controls.update(waiting, { ...boat, pull: true }, 2).progress, 0);
  assert.equal(controls.action(waiting).ok, false);
  assert.equal(controls.update(hooked, boat, 4).progress, 0);
  assert.equal(controls.action(hooked).ok, false);

  for (let i = 0; i < 90; i++) {
    controls.update({ ...hooked }, { ...boat, pull: true }, 1 / 60);
  }
  assert.equal(controls.action(hooked).ok, false);
  assert.equal(controls.update(hooked, boat, 1 / 60).progress, 1);
  assert.deepEqual(controls.action(hooked), { ok: true, action: 'reel', quality: 1 });
});

test('持续拉住会脱钩，松手后仍按空钩结算', () => {
  const controls = createGearControls();
  for (let i = 0; i < 80; i++) {
    controls.update(hooked, { ...boat, pull: true }, 0.05);
  }
  assert.match(controls.update(hooked, boat, 0.05).hint, /脱钩/);
  assert.deepEqual(controls.action(hooked), { ok: true, action: 'reel', quality: 0 });
});

const preview = { type: 'seine', stage: 'preview', index: 1, hours: 0 };
const setting = { ...preview, stage: 'setting' };

test('围网必须实际驶过大半圈并回到下网点才能封圈和收网', () => {
  const controls = createGearControls();
  controls.update(preview, boat, 0);
  assert.deepEqual(controls.action(preview), { ok: true, action: 'circle', quality: 1 });
  controls.update(setting, boat, 0);
  assert.equal(controls.action(setting).ok, false);

  let status;
  for (let i = 1; i <= 240; i++) {
    const angle = i * Math.PI / 120;
    status = controls.update({ ...setting, hours: 1 }, {
      x: 15 * (1 - Math.cos(angle)), z: 15 * Math.sin(angle), heading: angle, speed: 12,
    }, 0.033);
    if (i === 120) assert.equal(controls.action(setting).ok, false);
  }
  assert.equal(status.progress, 1);
  assert.deepEqual(controls.action(setting), { ok: true, action: 'close', quality: 1 });
  const closed = { ...setting, stage: 'closed' };
  assert.deepEqual(controls.action(closed), { ok: true, action: 'haul', quality: 1 });
});

test('围网拒绝原地转向、小圈和沿原路折返', () => {
  for (const route of [
    i => ({ ...boat, heading: i * Math.PI / 30 }),
    i => ({ x: 3 * (1 - Math.cos(i * Math.PI / 30)), z: 3 * Math.sin(i * Math.PI / 30), speed: 6, heading: i * Math.PI / 30 }),
    i => ({ ...boat, z: i <= 60 ? i / 2 : (120 - i) / 2, speed: 12, heading: i * Math.PI / 60 }),
  ]) {
    const controls = createGearControls();
    controls.update(setting, boat, 0);
    for (let i = 1; i <= 120; i++) controls.update(setting, route(i), 0.05);
    assert.equal(controls.action(setting).ok, false);
  }
});

test('显示进度可调到满值，仍需返回下网点才能封圈', () => {
  const controls = createGearControls({ ...CONFIG, netProgressScale: 1 });
  controls.update(setting, boat, 0);
  for (let i = 1; i <= 203; i++) {
    const angle = i * Math.PI / 120;
    controls.update(setting, { x: 14 * (1 - Math.cos(angle)), z: 14 * Math.sin(angle) }, 0.033);
  }
  assert.match(controls.action(setting).reason ?? '', /驶回下网点/);
});

test('蟹笼固定在首次投放点，回到附近且双向低速后才可起笼分拣', () => {
  const controls = createGearControls();
  const soaking = { type: 'pot', stage: 'soaking', index: 2, hours: 0 };
  const ready = { ...soaking, stage: 'ready', hours: 10 };
  const anchor = { ...boat, x: -36, z: 42 };
  const far = { ...anchor, x: -16 };

  controls.update(soaking, anchor, 0);
  assert.equal(controls.action(soaking).ok, false);
  controls.update({ ...soaking, hours: 9 }, far, 1 / 60);
  assert.equal(controls.update(ready, far, 0).progress, 0);
  assert.equal(controls.action(ready).ok, false);

  for (const speed of [10, -6]) {
    controls.update(ready, { ...anchor, speed }, 1 / 60);
    assert.match(controls.action(ready).reason, /减速/);
  }
  assert.equal(controls.update(ready, { ...anchor, x: -30, speed: 2 }, 1 / 60).progress, 1);
  assert.deepEqual(controls.action(ready), { ok: true, action: 'haul', quality: 1 });
  assert.deepEqual(controls.action({ ...ready, stage: 'sorting' }), { ok: true, action: 'sort', quality: 1 });
});

test('清空后不能沿用旧笼坐标，也不能把首次出现的 ready 船位当成投放点', () => {
  const controls = createGearControls();
  const soaking = { type: 'pot', stage: 'soaking', index: 0, hours: 0 };
  const ready = { ...soaking, stage: 'ready', hours: 10 };
  controls.update(soaking, boat, 0);
  controls.update(ready, boat, 0);
  assert.equal(controls.action(ready).ok, true);
  controls.reset();
  controls.update(ready, boat, 0);
  assert.equal(controls.action(ready).ok, false);

  const nextAnchor = { ...boat, x: 23 };
  controls.update(null, boat, 0);
  controls.update(soaking, nextAnchor, 0);
  controls.update(ready, boat, 0);
  assert.equal(controls.action(ready).ok, false);
  controls.update(ready, nextAnchor, 0);
  assert.equal(controls.action(ready).ok, true);
});

test('刷新后从核心蟹笼状态恢复锚点，离船太远仍不能起笼', () => {
  const controls = createGearControls();
  const ready = { type: 'pot', stage: 'ready', index: 0, hours: 10, anchor: { x: 18, z: 70 } };
  const hud = controls.update(ready, boat, 0);
  assert.deepEqual(hud.anchor, { x: 18, z: 70 });
  assert.equal(controls.action(ready).ok, false);
  controls.update(ready, { ...boat, x: 18, z: 71 }, 0);
  assert.deepEqual(controls.action(ready), { ok: true, action: 'haul', quality: 1 });
});

test('围网可视航迹保留起点和船位，抽样有上限，离开作业后清除', () => {
  const controls = createGearControls();
  controls.update(setting, boat, 0);
  let status;
  let end;
  for (let i = 1; i <= 1691; i++) {
    const angle = i * Math.PI / 120;
    end = { x: 15 * (1 - Math.cos(angle)), z: 15 * Math.sin(angle) };
    status = controls.update(setting, { ...end, heading: angle, speed: 12 }, 0.033);
  }
  assert.deepEqual(status.anchor, { x: 0, z: 0 });
  assert.ok(status.points.length >= 8 && status.points.length <= 64);
  assert.deepEqual(status.points[0], status.anchor);
  assert.deepEqual(status.points.at(-1), end);
  const closed = controls.update({ ...setting, stage: 'closed' }, boat, 0);
  assert.deepEqual(closed.points, status.points);
  assert.equal(controls.update(null, boat, 0).points, undefined);
});

test('真实舵机驶入封圈窗口后可以刹停，等核心作业小时满后再收网', () => {
  const controls = createGearControls();
  const state = createCareer({ seed: 456, config: { ...CONFIG, noWorkWave: 5 } });
  const run = command => {
    const result = dispatch(state, command);
    assert.equal(result.ok, true, `${command.type}: ${result.reason ?? ''}`);
    return result;
  };
  run({ type: 'depart', stocks: { fuel: 120 } });
  run({ type: 'sail', to: 'ocean', mode: 'engine' });
  while (state.trip.transit) run({ type: 'tick', duty: 'watch' });
  run({ type: 'begin', gear: 'seine', ground: 'shoal' });

  const ship = { ...boat, x: -36, z: 42 };
  const gear = () => state.trip.gear;
  const update = dt => controls.update(gear(), ship, dt);
  const act = () => {
    const { ok, action, quality } = controls.action(gear());
    assert.equal(ok, true);
    return { type: 'work', action, quality };
  };
  update(0);
  run(act());
  update(0);
  const frame = input => {
    moveHelm(ship, input, 1 / 60, 'engine', 'fair');
    return update(1 / 60);
  };
  let canClose = false;
  for (let i = 0; i < 300 && !canClose; i++) {
    canClose = frame({ steer: 1, throttle: 1, brake: false }).progress === 1;
  }
  assert.equal(canClose, true);
  assert.equal(dispatch(state, act()).reason, 'wrong-gear-stage');
  for (let i = 0; i < 60; i++) frame({ steer: 0, throttle: 0, brake: true });
  for (let i = 0; i < CONFIG.seineHours; i++) run({ type: 'tick', duty: 'work' });
  run(act());
  update(0);
  assert.ok(run(act()).caught > 0);
  assert.equal(state.trip.gear, null);
});
