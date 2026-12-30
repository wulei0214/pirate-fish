import test from 'node:test';
import assert from 'node:assert/strict';
import { createBoatState, stepBoat } from '../src/game/boat.js';
import { createAutoSail, getAutoSailInput } from '../src/game/auto-sail.js';

for (const kind of ['方向', '点击']) {
  test(`作业${kind}航行：积分前限制实际位移和角速度，Shift 无效`, () => {
    const boat = { ...createBoatState(), headingVelocity: 1.25, vx: 0, vz: 4.5, speed: 4.5 };
    const pilot = createAutoSail();
    for (const dt of [0.05, 1/120, 1/60, 1/30, 0.25]) {
      const start = { ...boat };
      const input = kind === '方向' ? { moveX: 1, moveZ: 0 }
        : getAutoSailInput(pilot, boat, { x: 20, z: 14 }, dt).input;
      stepBoat(boat, { ...input, boost: true, dt }, { workSpeed: 4.5 });
      const step = Math.min(dt, 0.05);
      assert.ok(Math.abs(boat.heading - start.heading) <= 0.40 * step + 1e-10);
      assert.ok(Math.hypot(boat.x-start.x, boat.z-start.z) <= 4.5 * step + 1e-10);
      assert.ok(boat.speed <= 4.5 && boat.boostProgress === 0);
    }
  });
}

test('手动靠回限速 1.5；离开作业限制后仍能加速至 6.5', () => {
  const boat = createBoatState();
  const drive = { moveZ: 1, dt: 0.05, boost: true };
  for (let i = 0; i < 60; i++) stepBoat(boat, drive, { workSpeed: 1.5 });
  assert.equal(boat.speed, 1.5);
  assert.equal(boat.boostProgress, 0);
  for (let i = 0; i < 60; i++) stepBoat(boat, drive);
  assert.equal(boat.speed, 6.5);
});

test('作业点击正后方有足够时间掉头，真正受阻时仍释放目标', () => {
  for (const blocked of [false, true]) {
    const boat = createBoatState({ heading: Math.PI });
    const pilot = createAutoSail();
    const target = { x: 0, z: 14 };
    let next;
    for (let i = 0; i < 1200; i++) {
      next = getAutoSailInput(pilot, boat, target, 1/60, { turnLimit: .40 });
      if (next.done) break;
      stepBoat(boat, { ...next.input, dt: 1/60 }, { workSpeed: 4.5, getWaterDepth: () => blocked ? .1 : 3.5 });
    }
    assert.equal(next.done, true);
    assert.equal(next.stuck, blocked);
    if (!blocked) assert.ok(Math.hypot(boat.x, boat.z - 14) <= .9);
  }
});

test('靠网先自然减速，不能靠自动目标离开，也不能把惯性骤降到 1.5', async () => {
  const { workCommand } = await import('../src/game/seine-trial.js');
  const boat = { ...createBoatState(), vz: 4.5, speed: 4.5 };
  const state = { phase: 'pursing', adjusting: true };
  const auto = { autoSail: true, steer: 1, throttle: 1 };
  for (let i = 0; i < 120; i++) {
    const start = boat.speed;
    const { input, workSpeed } = workCommand(state, boat, {moveX: 0, moveZ: 0}, auto);
    stepBoat(boat, { ...input, dt: 1/60 }, { workSpeed });
    assert.ok(boat.speed >= start - 0.041);
    assert.equal(boat.heading, 0);
  }
  assert.equal(boat.speed, 0);
  const near = workCommand(state, boat, {moveX: 1, moveZ: 0}, auto);
  assert.equal(near.workSpeed, 1.5);
  assert.equal(near.input.moveX, 1);
});

test('网裙净空按整段检查，包括连接线中途浅滩、浮标和码头', async () => {
  const { netObstruction } = await import('../src/game/seine-trial.js');
  const a = {x: 0, z: 0}, b = {x: 3, z: 0};
  const clear = { getWaterDepth: () => 3.5, buoys: [], barriers: [] };
  assert.equal(netObstruction(clear)(a, b), false);
  assert.equal(netObstruction({ ...clear, getWaterDepth: x => Math.abs(x-1.55)<.1 ? 2 : 3.5 })(a,b), true);
  assert.equal(netObstruction({ ...clear, buoys: [{x: 1.5,z: .15,radius: .48}] })(a,b), true);
  assert.equal(netObstruction({ ...clear, barriers: [{ax: 1,az: -2,bx: 1,bz: 2,halfWidth: .4}] })(a,b), true);
});

test('同方向操舵在 10、15、30、60、120 Hz 上均完成一网，网长差小于 1%', async () => {
  const { createSeine, actSeine, stepSeine } = await import('../src/game/seine-rules.js');
  const { createSeineFish, stepSeineFish } = await import('../src/game/seine-fish.js');
  const lengths = [], closingTimes = [];
  for (const hz of [10, 15, 30, 60, 120]) {
    const dt = Math.min(1 / hz, .05);
    const boat = createBoatState({ x: -11, z: -110, heading: Math.PI });
    const fish = createSeineFish(), state = createSeine(), events = { contacts: 0, escapes: [] };
    actSeine(state, boat);
    actSeine(state, boat);
    for (let time = dt; time < 35; time += dt) {
      const quadrant = Math.floor((Math.PI - boat.heading + .45) / (Math.PI / 2)) + 1;
      const heading = Math.PI - quadrant * Math.PI / 2;
      const input = ['deploying', 'setting'].includes(state.phase)
        ? { moveX: Math.sin(heading), moveZ: Math.cos(heading) } : { steer: 0, throttle: 0 };
      const phase = state.phase;
      stepBoat(boat, { dt, ...input }, { workSpeed: 4.5 });
      stepSeine(state, { dt, boat, time, fish, advanceFish: () => stepSeineFish(fish, { dt, boat, state, events }) });
      if (phase !== 'pursing' && state.phase === 'pursing') {
        lengths.push(state.length);
        closingTimes.push(time);
      }
      if (state.phase === 'closed') actSeine(state, boat);
      if (state.phase === 'result') break;
    }
    assert.equal(state.result?.kind, 'success', `${hz} Hz`);
    assert.equal(state.total, 15, `${hz} Hz`);
    assert.equal(state.setId, 1, `${hz} Hz`);
  }
  assert.ok(Math.max(...lengths) / Math.min(...lengths) < 1.01);
  assert.ok(Math.max(...closingTimes) - Math.min(...closingTimes) <= .05);
});
