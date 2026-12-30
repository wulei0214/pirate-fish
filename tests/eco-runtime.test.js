import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createEcoRuntime } from '../src/game/eco-runtime.js';

const clock = (minuteOfDay, dayIndex = 0) => ({ dayIndex, minuteOfDay });
const target = { schoolId: 1, x: 20, z: 0, alert: 0, flee: 0 };
const context = (minuteOfDay, extra = {}) => ({
  clock: clock(minuteOfDay),
  mode: 'freeRoam',
  herdPhase: 'idle',
  herdTargetSchoolId: 0,
  boat: { x: 0, z: 0, speed: 0 },
  schools: [target],
  observedSchoolId: null,
  ...extra,
});

function fishStub() {
  const state = { anchor: null, reject: false, setCalls: [], clearCalls: [] };
  const system = {
    setEventAnchor(schoolId, point) {
      state.setCalls.push({ schoolId, target: { ...point } });
      if (state.reject) return false;
      if (state.anchor) return false;
      state.anchor = { schoolId, x: point.x, z: point.z };
      return true;
    },
    clearEventAnchor(schoolId) {
      state.clearCalls.push(schoolId);
      if (state.anchor?.schoolId !== schoolId) return false;
      state.anchor = null;
      return true;
    },
    getEventAnchor() {
      return state.anchor ? { ...state.anchor } : null;
    },
  };
  return { state, system };
}

function ambientStub() {
  const state = { active: null, reject: false, setCalls: [], clearCalls: [], resetCalls: [] };
  const life = {
    setGullEventOverride(option) {
      state.setCalls.push({ ...option });
      if (state.reject) return false;
      if (state.active) return false;
      state.active = { ...option };
      return true;
    },
    clearGullEventOverride(schoolId) {
      state.clearCalls.push(schoolId);
      if (state.active?.schoolId !== schoolId) return false;
      state.active = null;
      return true;
    },
    resetGullEventOverride(time) {
      state.resetCalls.push(time);
      state.active = null;
      return true;
    },
  };
  return { state, life };
}

function setup() {
  const fish = fishStub();
  const ambient = ambientStub();
  const records = [];
  const events = [];
  let nextId = 1;
  const runtime = createEcoRuntime({
    fishSystem: fish.system,
    ambientLife: ambient.life,
    allocateRecordId: () => nextId++,
    onRecord: record => records.push(record),
    onEvent: event => events.push(event),
  });
  assert.equal(runtime.arm(clock(570)), true);
  return { runtime, fish, ambient, records, events };
}

test('EC-RUNTIME 自由巡航11:00启动：目标ID/坐标、海鸥startTime与记录ID一致', () => {
  const { runtime, fish, ambient, records, events } = setup();
  const school = { schoolId: 3, x: 22, z: -3, alert: 0, flee: 0 };
  const handled = runtime.step(1 / 60, context(660, { schools: [school] }), 12.5);
  assert.deepEqual(handled.map(event => event.type), ['started']);
  assert.equal(fish.state.setCalls.length, 1);
  assert.deepEqual(fish.state.setCalls[0], { schoolId: 3, target: { x: 22, z: -3 } });
  assert.equal(ambient.state.setCalls.length, 1);
  assert.equal(ambient.state.setCalls[0].schoolId, 3);
  assert.equal(ambient.state.setCalls[0].x, 22);
  assert.equal(ambient.state.setCalls[0].z, -3);
  assert.equal(ambient.state.setCalls[0].startTime, 12.5, 'gull startTime uses simulationTime, not clock minutes');
  assert.equal(records.length, 0, 'record is written only at terminal state');
  const state = runtime.getState();
  assert.equal(state.active.targetSchoolId, 3);
  assert.equal(state.active.phase, 'gathering');
  assert.equal(state.active.recordId, 1);
  assert.equal(state.active.startTime, 12.5);
  assert.deepEqual(events.map(event => event.type), ['started']);
});

test('EC-RUNTIME 挑战与寻鱼航线不启动事件，不调用鱼群/海鸥覆盖', () => {
  for (const mode of ['challenge', 'trail']) {
    const { runtime, fish, ambient, records, events } = setup();
    const handled = runtime.step(1 / 60, context(660, { mode }), 0);
    assert.equal(handled[0].type, 'skipped');
    assert.equal(handled[0].reason, 'mode');
    assert.equal(fish.state.setCalls.length, 0);
    assert.equal(ambient.state.setCalls.length, 0);
    assert.equal(records.length, 0);
    assert.equal(events[0].type, 'skipped');
    assert.equal(runtime.getState().active, null);
  }
});

for (const failure of ['fish', 'ambient']) {
  test(`EC-RUNTIME ${failure}设置失败时安全回滚、取消本场且后续日程可运行`, () => {
    const { runtime, fish, ambient, records, events } = setup();
    if (failure === 'fish') fish.state.reject = true;
    else ambient.state.reject = true;
    const handled = runtime.step(1 / 60, context(660), 0);
    assert.equal(handled.length, 1);
    assert.equal(handled[0].type, 'cancelled');
    assert.equal(handled[0].reason, 'integration-failure');
    assert.equal(fish.state.anchor, null, 'fish anchor must not remain half-set');
    assert.equal(ambient.state.active, null, 'gull override must not remain half-set');
    assert.equal(fish.state.setCalls.length, 1);
    if (failure === 'ambient') assert.ok(fish.state.clearCalls.includes(1), 'successful fish side is rolled back');
    assert.equal(events.some(event => event.type === 'started'), false, 'failed setup is never emitted as started');
    assert.equal(events.at(-1).type, 'cancelled');
    assert.equal(records.length, 1);
    assert.equal(records[0].outcome, 'cancelled');
    assert.equal(records[0].witnessed, false);
    assert.equal(records[0].reason, 'integration-failure');
    const state = runtime.getState();
    assert.equal(state.active, null);
    assert.equal(state.armed, true);
    assert.deepEqual(state.nextAnchor, clock(1050));
    fish.state.reject = false;
    ambient.state.reject = false;
    const next = runtime.step(1 / 60, context(1050), 1);
    assert.equal(next[0].type, 'started');
  });
}

test('EC-RUNTIME 活动目标从当前鱼群列表消失或坐标失效时立即取消，不产生quiet', () => {
  for (const missing of [
    { schools: [] },
    { schools: [{ ...target, x: NaN }] },
    { schools: [{ ...target, alert: NaN }] },
  ]) {
    const { runtime, fish, ambient, records, events } = setup();
    runtime.step(1 / 60, context(660), 0);
    const handled = runtime.step(1 / 60, context(661, missing), 1);
    assert.equal(handled[0].type, 'cancelled');
    assert.equal(handled[0].reason, 'target-missing');
    assert.equal(handled[0].outcome, 'cancelled');
    assert.equal(fish.state.anchor, null);
    assert.equal(ambient.state.active, null);
    assert.equal(records.length, 1);
    assert.equal(records[0].outcome, 'cancelled');
    assert.equal(records[0].witnessed, false);
    assert.equal(records[0].reason, 'target-missing');
    assert.equal(events.some(event => event.type === 'started'), true);
    assert.equal(events.some(event => event.outcome === 'quiet'), false);
  }
});

test('EC-RUNTIME quiet：清理鱼群与海鸥，记录目击成功且终态只处理一次', () => {
  const { runtime, fish, ambient, records, events } = setup();
  runtime.step(1 / 60, context(660), 0);
  const handled = runtime.step(1, context(661, { observedSchoolId: 1 }), 1);
  assert.equal(handled[0].type, 'resolved');
  assert.equal(handled[0].outcome, 'quiet');
  assert.equal(fish.state.anchor, null);
  assert.equal(ambient.state.active, null);
  assert.ok(fish.state.clearCalls.includes(1));
  assert.ok(ambient.state.clearCalls.includes(1));
  assert.equal(records.length, 1);
  assert.equal(records[0].outcome, 'quiet');
  assert.equal(records[0].witnessed, true);
  assert.equal(records[0].targetSchoolId, 1);
  assert.equal(records[0].speciesId, 'yellow');
  assert.equal(records[0].dayIndex, 0);
  assert.equal(records[0].minuteOfDay, 660);
  assert.equal(records[0].reason, null);
  assert.equal(runtime.getState().active, null);
  runtime.cancel('late');
  runtime.step(1, context(700), 2);
  assert.equal(records.length, 1, 'terminal state is idempotent');
  assert.equal(records[0].witnessed, true);
  assert.equal(events.filter(event => event.outcome === 'quiet').length, 1);
});

test('EC-RUNTIME disrupted：鱼群惊散清理并记录非目击', () => {
  const { runtime, fish, ambient, records, events } = setup();
  runtime.step(1 / 60, context(660), 0);
  const handled = runtime.step(1, context(661, { schools: [{ ...target, alert: 1 }] }), 1);
  assert.equal(handled[0].outcome, 'disrupted');
  assert.equal(fish.state.anchor, null);
  assert.equal(ambient.state.active, null);
  assert.equal(records.length, 1);
  assert.equal(records[0].outcome, 'disrupted');
  assert.equal(records[0].witnessed, false);
  assert.equal(records[0].reason, null);
  assert.equal(events.at(-1).outcome, 'disrupted');
});

test('EC-RUNTIME unobserved自然超时不调用提前海鸥清理，仍清鱼群并记录未目击', () => {
  const { runtime, fish, ambient, records } = setup();
  runtime.step(1 / 60, context(660), 0);
  const handled = runtime.step(45, context(700), 45);
  assert.equal(handled[0].outcome, 'unobserved');
  assert.equal(handled[0].elapsed, 45);
  assert.equal(fish.state.anchor, null);
  assert.ok(fish.state.clearCalls.includes(1));
  assert.equal(ambient.state.clearCalls.length, 0, 'natural 45s end must not trigger early gull clear');
  assert.equal(ambient.state.active?.schoolId, 1, 'gull module keeps its natural 45s expiry');
  assert.equal(records.length, 1);
  assert.equal(records[0].outcome, 'unobserved');
  assert.equal(records[0].witnessed, false);
});

test('EC-RUNTIME cancel显式取消记录cancelled原因；disarm取消并停用', () => {
  const { runtime, fish, ambient, records } = setup();
  runtime.step(1 / 60, context(660), 0);
  runtime.cancel('manual-check');
  assert.equal(records[0].outcome, 'cancelled');
  assert.equal(records[0].reason, 'manual-check');
  assert.equal(records[0].witnessed, false);
  assert.equal(fish.state.anchor, null);
  assert.equal(ambient.state.active, null);
  assert.equal(runtime.getState().armed, true, 'cancel keeps future schedule enabled');
  const second = setup();
  second.runtime.step(1 / 60, context(660), 0);
  second.runtime.disarm('menu');
  assert.equal(second.records[0].outcome, 'cancelled');
  assert.equal(second.records[0].reason, 'menu');
  assert.equal(second.runtime.getState().armed, false);
  assert.equal(second.runtime.getState().active, null);
});

test('EC-RUNTIME pause冻结事件/进度/覆盖，恢复后从原进度继续', () => {
  const { runtime, fish, ambient, records } = setup();
  runtime.step(1 / 60, context(660), 0);
  const before = runtime.getState();
  const clearedBefore = ambient.state.clearCalls.length;
  assert.deepEqual(runtime.step(5, context(662, { mode: 'paused' }), 5), []);
  assert.equal(runtime.getState().active.elapsed, before.active.elapsed);
  assert.equal(runtime.getState().active.phase, 'gathering');
  assert.equal(fish.state.anchor.schoolId, 1);
  assert.equal(ambient.state.active.schoolId, 1);
  assert.equal(ambient.state.clearCalls.length, clearedBefore);
  assert.equal(records.length, 0);
  runtime.step(1, context(663), 6);
  assert.equal(runtime.getState().active.elapsed, 1);
  assert.equal(runtime.getState().active.phase, 'gathering');
});

test('EC-RUNTIME reset取消旧活动事件、清临时覆盖、清退出状态并允许重新arm', () => {
  const { runtime, fish, ambient, records, events } = setup();
  runtime.step(1 / 60, context(660), 0);
  const handled = runtime.reset(0);
  assert.equal(handled[0].outcome, 'cancelled');
  assert.equal(handled[0].reason, 'reset');
  assert.equal(records.length, 1);
  assert.equal(records[0].witnessed, false);
  assert.equal(fish.state.anchor, null);
  assert.equal(ambient.state.active, null);
  assert.deepEqual(ambient.state.resetCalls, [0], 'new run rewrites default gulls at simulationTime=0');
  assert.equal(runtime.getState().armed, false);
  assert.equal(runtime.getState().nextAnchor, null);
  assert.equal(runtime.arm(clock(570)), true);
  const next = runtime.step(1 / 60, context(660), 0);
  assert.equal(next[0].type, 'started');
  assert.equal(events.filter(event => event.type === 'cancelled').length, 1);
});

test('EC-RUNTIME 同一 terminated record 不重复写入；getState 返回独立副本', () => {
  const { runtime, records } = setup();
  runtime.step(1 / 60, context(660), 0);
  const state = runtime.getState();
  state.active.anchor.minuteOfDay = 0;
  state.active.targetSchoolId = 5;
  state.lastEvent = null;
  assert.equal(runtime.getState().active.targetSchoolId, 1);
  runtime.step(1, context(661, { observedSchoolId: 1 }), 1);
  runtime.cancel('after-quiet');
  runtime.step(1, context(662), 2);
  assert.equal(records.length, 1);
});

test('EC-RUNTIME main接线顺序、模式生命周期与暂停边界保持', () => {
  const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const slice = (start, end) => {
    const begin = main.indexOf(start);
    const finish = main.indexOf(end, begin);
    assert.ok(begin >= 0 && finish > begin, `main slice missing: ${start}`);
    return main.slice(begin, finish);
  };
  assert.match(main, /from '\.\/game\/eco-clock\.js'/);
  assert.match(main, /from '\.\/game\/eco-runtime\.js'/);
  assert.match(main, /from '\.\/game\/ecology-store\.js'/);
  const advance = slice('function advanceSimulation(dt, wallDt = dt) {', 'return true;');
  const observation = advance.indexOf('const discoveries = stepObservation(observationState, dt, { boat, schools, eventTargetSchoolId });');
  const atmosphereUpdate = advance.indexOf('atmosphere?.update(t, dt);');
  const clockSync = advance.indexOf('syncEcoClock(ecoClock, atmosphere.getTimeOfDay());');
  const ecoStep = advance.indexOf('ecoRuntime?.step(dt, ecoContext, t);');
  const ambientUpdate = advance.indexOf('ambientLife?.update(t, dt);');
  const hudUpdate = advance.indexOf('gameplayUI?.update(dt, { schools, time: t });');
  assert.ok(observation > 0 && observation < atmosphereUpdate);
  assert.ok(atmosphereUpdate < clockSync && clockSync < ecoStep);
  assert.ok(ecoStep < ambientUpdate && ambientUpdate < hudUpdate);
  assert.doesNotMatch(advance, /ecoRuntime\?\.step\([^)]*wallDt/, 'ecology must not use wallDt');
  assert.match(advance, /raw\.id/);
  assert.match(advance, /adapter\.schoolId = raw\.id/);
  assert.match(advance, /observedSchoolId = observed\.schoolId/);
  assert.match(advance, /discovered: discoveredNow \|\| observedNow/);

  const reset = slice('function resetRun() {', '\n}');
  assert.match(reset, /ecoRuntime\?\.reset\(0\);/);
  assert.match(reset, /ecoClock = createEcoClock\(initialHour\);/);
  assert.match(reset, /if \(ecoRuntime && session\.state === 'freeRoam'\) ecoRuntime\.arm\(ecoClock\);/);
  assert.doesNotMatch(reset, /ecoRuntime\?\.arm\([^)]*\)[\s\S]*session\.state === 'challenge'[\s\S]*ecoRuntime\?\.arm/, 'challenge must not arm ecology');

  const menu = slice('function returnToMenu() {', '\n}');
  assert.match(menu, /ecoRuntime\?\.disarm\('menu'\);/);
  const exit = slice('function exitTrail() {', '\n}');
  assert.match(exit, /ecoRuntime\?\.arm\(ecoClock\);/);
  assert.match(exit, /updateEcoHudState\(\);/);

  const pause = slice('function pauseRun() {', '\n}');
  const resume = slice('function resumeRun() {', '\n}');
  for (const body of [pause, resume]) {
    assert.doesNotMatch(body, /ecoRuntime\?\.(?:cancel|disarm|reset)|resetGullEventOverride/, 'pause/resume freezes without cancel/reset');
  }
  assert.match(main, /ecoRuntime\?\.step\(dt, ecoContext, t\);/);
  assert.match(main, /createEcoRuntime\(\{/);
  assert.match(main, /onEvent: handleEcoEvent/);
  const runtimeSource = read('src/game/eco-runtime.js');
  assert.doesNotMatch(runtimeSource, /from 'three'|document\.|window\.|localStorage|Date\.now|performance\.now|setTimeout|setInterval/, 'runtime stays pure');
  const clockSource = read('src/game/eco-clock.js');
  assert.doesNotMatch(clockSource, /from 'three'|document\.|window\.|localStorage|Date\.now|performance\.now|setTimeout|setInterval/, 'clock stays pure');
});
