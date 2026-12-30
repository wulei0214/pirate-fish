import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { FISH_SCHOOL_CENTERS, createFishSystem } from '../src/game/fish-school.js';
import { createObservationMonitor, observationSnapshot } from '../src/game/observation-feedback.js';

// R1c-01：把这条测试的鱼群随机出生固定下来。之前偶发失败的原因是随机出生可能把鱼放在
// 威胁半径 4.6 之外（船停在中心 40 步后仍有鱼没被惊动），断言“整群 alert/flee”并非每次成立。
// 种子 5 的 4 条鱼初始离群心 ≤ 2.44，断言保持不变。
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
import {
  CODEX_STORAGE_KEY,
  FISH_SPECIES,
  OBSERVE_DECAY_RATE,
  OBSERVE_DURATION,
  OBSERVE_MAX_SPEED,
  OBSERVE_RADIUS,
  clearCodexState,
  codexRows,
  createCodexState,
  discoveredCount,
  emptyCodex,
  isSpeciesDiscovered,
  loadCodex,
  loadCodexState,
  observationProgress,
  parseCodex,
  persistCodexState,
  progressFor,
  resetCodexObservation,
  saveCodex,
  speciesForSchool,
  stepObservation,
} from '../src/game/gameplay.js';

const calmSchools = [
  { id: 0, x: -39, z: 32, count: 15, alert: 0, flee: 0 },
  { id: 1, x: -4, z: 11, count: 15, alert: 0, flee: 0 },
  { id: 2, x: 5, z: 8, count: 15, alert: 0, flee: 0 },
  { id: 3, x: 10, z: -7, count: 15, alert: 0, flee: 0 },
  { id: 4, x: -14, z: -11, count: 15, alert: 0, flee: 0 },
  { id: 5, x: 36, z: 7, count: 15, alert: 0, flee: 0 },
];
const boatAt = (x, z, speed = 0) => ({ x, z, speed, heading: 0 });

function advance(state, seconds, boat, schools, dt = 1 / 60) {
  const events = [];
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i += 1) events.push(...stepObservation(state, dt, { boat, schools }));
  return events;
}

test('five fish species cover the six existing schools exactly once', () => {
  assert.ok(Array.isArray(FISH_SPECIES));
  assert.equal(FISH_SPECIES.length, 5);
  const byId = Object.fromEntries(FISH_SPECIES.map(species => [species.id, species]));
  assert.deepEqual(Object.keys(byId).sort(), ['indigo', 'orange', 'pink', 'silver', 'yellow']);
  assert.deepEqual(byId.silver.schools, [0, 4]);
  assert.deepEqual(byId.yellow.schools, [1]);
  assert.deepEqual(byId.pink.schools, [2]);
  assert.deepEqual(byId.indigo.schools, [3]);
  assert.deepEqual(byId.orange.schools, [5]);
  assert.equal(byId.silver.name, '银光鱼');
  assert.equal(byId.yellow.name, '阳光黄');
  assert.equal(byId.pink.name, '珊瑚粉');
  assert.equal(byId.indigo.name, '深海靛');
  assert.equal(byId.orange.name, '余烬橙');
  const schools = FISH_SPECIES.flatMap(species => species.schools).sort((a, b) => a - b);
  assert.deepEqual(schools, [0, 1, 2, 3, 4, 5], 'every existing school belongs to exactly one species');
  assert.equal(speciesForSchool(0).id, 'silver');
  assert.equal(speciesForSchool(4).id, 'silver');
  assert.equal(speciesForSchool(5).id, 'orange');
  assert.equal(speciesForSchool(6), null);
  assert.equal(speciesForSchool(-1), null);
});

test('observation needs 2.5 seconds near a calm school at low boat speed', () => {
  assert.equal(OBSERVE_RADIUS, 10);
  assert.equal(OBSERVE_MAX_SPEED, 1.8);
  assert.equal(OBSERVE_DURATION, 2.5);
  assert.equal(OBSERVE_DECAY_RATE, 2);
  const state = createCodexState();
  const boat = boatAt(-39 + 2, 32, 1.5);
  const events = advance(state, 1.25, boat, calmSchools);
  assert.equal(events.length, 0);
  assert.equal(state.targetSchoolId, 0);
  assert.equal(state.targetSpeciesId, 'silver');
  assert.ok(Math.abs(observationProgress(state) - 0.5) < 0.01, 'halfway through 2.5 s the ring is half full');
  assert.ok(Math.abs(progressFor(state, 0) - 1.25) < 0.02);
  const midEvents = advance(state, OBSERVE_DURATION - 1.25 - 0.1, boat, calmSchools);
  assert.equal(midEvents.length, 0);
  assert.equal(state.discovered.length, 0, 'must not finish before 2.5 s');
  const finishing = advance(state, 0.15, boat, calmSchools);
  assert.equal(finishing.length, 1);
  assert.equal(finishing[0].type, 'discovered');
  assert.equal(finishing[0].speciesId, 'silver');
  assert.equal(finishing[0].schoolId, 0);
  assert.deepEqual(state.discovered, ['silver']);
  assert.equal(discoveredCount(state), 1);
  assert.equal(isSpeciesDiscovered(state, 'silver'), true);
  assert.equal(observationProgress(state), 0, 'progress resets once the species is found');
  // 观察半径：10 以内可以，10 以外不行
  const edge = createCodexState();
  advance(edge, 1, boatAt(-39, 32 + 10.05, 0), calmSchools);
  assert.equal(edge.targetSchoolId, null, 'just outside the 10 unit radius must not observe');
  const inside = createCodexState();
  advance(inside, 1, boatAt(-39, 32 + 9.9, 0), calmSchools);
  assert.equal(inside.targetSchoolId, 0);
});

test('interrupting observation decays progress at twice the speed and never grants the discovery', () => {
  const state = createCodexState();
  advance(state, 1.0, boatAt(-39, 32, 0), calmSchools);
  assert.ok(Math.abs(progressFor(state, 0) - 1.0) < 0.02);
  // 船离开 10 单位半径 → 中断，进度以 2 倍速度回落
  const far = boatAt(-39 + 40, 32, 0);
  advance(state, 0.25, far, calmSchools);
  assert.equal(state.targetSchoolId, null);
  assert.ok(Math.abs(progressFor(state, 0) - 0.5) < 0.03, `expected ~0.5 after 0.25 s decay, got ${progressFor(state, 0)}`);
  advance(state, 0.25, far, calmSchools);
  assert.equal(progressFor(state, 0), 0, 'progress floors at zero');
  assert.equal(state.discovered.length, 0);
  // 再回到鱼群旁，需要重新连续 2.5 秒
  const back = boatAt(-39, 32, 0);
  advance(state, 2.4, back, calmSchools);
  assert.equal(state.discovered.length, 0, 'a full interruption must not keep partial credit');
  advance(state, 0.15, back, calmSchools);
  assert.deepEqual(state.discovered, ['silver']);
});

test('overspeed and startled schools interrupt the observation', () => {
  const fast = createCodexState();
  advance(fast, 3, boatAt(-39, 32, OBSERVE_MAX_SPEED + 0.2), calmSchools);
  assert.equal(fast.targetSchoolId, null, 'sailing faster than 1.8 must not accumulate');
  assert.equal(fast.discovered.length, 0);
  assert.equal(observationProgress(fast), 0);
  const edgeSpeed = createCodexState();
  advance(edgeSpeed, 3, boatAt(-39, 32, OBSERVE_MAX_SPEED), calmSchools);
  assert.deepEqual(edgeSpeed.discovered, ['silver'], 'exactly 1.8 is still slow enough');

  // 警觉也会中断
  const alerting = calmSchools.map(school => school.id === 0 ? { ...school, alert: 2 } : school);
  const alertState = createCodexState();
  advance(alertState, 1.0, boatAt(-39, 32, 0), calmSchools);
  assert.ok(progressFor(alertState, 0) > 0.9);
  advance(alertState, 0.3, boatAt(-39, 32, 0), alerting);
  assert.equal(alertState.targetSchoolId, null, 'a school with alert fish must not be observed');
  assert.ok(progressFor(alertState, 0) < 0.5, 'alert interrupts and decays progress');
  // 惊散也中断，并且不会因为“已接近 2.5 秒”直接发现
  const fleeing = calmSchools.map(school => school.id === 0 ? { ...school, flee: 1 } : school);
  const fleeState = createCodexState();
  advance(fleeState, 2.3, boatAt(-39, 32, 0), calmSchools);
  const fleeEvents = advance(fleeState, 0.5, boatAt(-39, 32, 0), fleeing);
  assert.equal(fleeEvents.length, 0);
  assert.equal(fleeState.discovered.length, 0, 'fleeing fish cancel the discovery');
  assert.equal(fleeState.targetSchoolId, null);
});

test('when several schools qualify only the nearest one accumulates progress', () => {
  const schools = [
    { id: 0, x: 0, z: 0, count: 15, alert: 0, flee: 0 },
    { id: 1, x: 3, z: 0, count: 15, alert: 0, flee: 0 },
  ];
  const state = createCodexState();
  advance(state, 1.0, boatAt(1, 0, 0), schools);
  assert.equal(state.targetSchoolId, 0, 'the closer school (distance 1) wins');
  assert.ok(progressFor(state, 0) > 0.9);
  assert.equal(progressFor(state, 1), 0, 'the other qualifying school must not accumulate');
  // 船靠近 1 号群 → 切换目标，原目标进度回落
  const switched = state;
  advance(switched, 0.25, boatAt(3.4, 0, 0), schools);
  assert.equal(switched.targetSchoolId, 1);
  assert.ok(progressFor(switched, 0) < 0.6, 'the abandoned school decays at 2x while the new nearest school observes');
  assert.ok(progressFor(switched, 1) > 0.2);
  // 同为 5 单位时按 id 小者优先，且只有一群增长
  const tie = createCodexState();
  advance(tie, 0.5, boatAt(1.5, 0, 0), schools);
  assert.equal(tie.targetSchoolId, 0);
  assert.equal(progressFor(tie, 1), 0);
});

test('the two silver schools share one codex entry', () => {
  const state = createCodexState();
  advance(state, 2.6, boatAt(-39, 32, 0), calmSchools);
  assert.deepEqual(state.discovered, ['silver']);
  const before = discoveredCount(state);
  // 4 号群（同属银光鱼）再观察 3 秒：不产生新记录、也不重复发发现事件
  const events = advance(state, 3, boatAt(-14, -11, 0), calmSchools);
  assert.deepEqual(events, [], 'already discovered species should not fire another discovery');
  assert.equal(discoveredCount(state), before);
  assert.deepEqual(state.discovered, ['silver']);
  assert.equal(state.targetSchoolId, null, 'already discovered species are not re-observed');
  assert.equal(progressFor(state, 4), 0);
  // 从未发现时也可以在 4 号群发现银光鱼
  const fresh = createCodexState();
  advance(fresh, 2.6, boatAt(-14, -11, 0), calmSchools);
  assert.deepEqual(fresh.discovered, ['silver']);
});

test('codex storage tolerates corrupt, partial and hostile localStorage', () => {
  assert.equal(CODEX_STORAGE_KEY, 'haidao.codex.v1');
  assert.deepEqual(emptyCodex().discovered, []);
  assert.deepEqual(parseCodex('not json at all').discovered, []);
  assert.deepEqual(parseCodex('').discovered, []);
  assert.deepEqual(parseCodex(null).discovered, []);
  assert.deepEqual(parseCodex('[]').discovered, []);
  assert.deepEqual(parseCodex('{"discovered":"silver"}').discovered, []);
  assert.deepEqual(parseCodex('42').discovered, []);
  assert.deepEqual(parseCodex('{"discovered":["silver","bogus","silver",3,null,{"x":1},"pink"]}').discovered, ['silver', 'pink']);
  assert.deepEqual(parseCodex('{"discovered":["pink","yellow"]}').discovered, ['pink', 'yellow']);

  // 读不到（undefined / 抛异常）按空记录处理
  assert.deepEqual(loadCodex(undefined).discovered, []);
  const throwing = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  assert.deepEqual(loadCodex(throwing).discovered, []);
  assert.equal(saveCodex({ discovered: ['silver'] }, throwing), false);
  assert.doesNotThrow(() => loadCodexState(throwing));
  assert.equal(loadCodexState(throwing).discovered.length, 0);
  assert.equal(saveCodex({ discovered: ['silver'] }, null), false);
  assert.equal(typeof loadCodex(), 'object');

  // 正常存取往返；重复、未知 id 被清理
  const store = new Map();
  const storage = {
    getItem: key => store.has(key) ? store.get(key) : null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: key => store.delete(key),
  };
  const state = createCodexState();
  advance(state, 2.6, boatAt(-39, 32, 0), calmSchools);
  assert.equal(persistCodexState(state, storage), true);
  assert.equal(store.has(CODEX_STORAGE_KEY), true);
  const stored = JSON.parse(store.get(CODEX_STORAGE_KEY));
  assert.deepEqual(stored.discovered, ['silver']);
  const reloaded = loadCodexState(storage);
  assert.deepEqual(reloaded.discovered, ['silver']);
  assert.equal(discoveredCount(reloaded), 1);
  // 清空后写回：读取为空记录
  clearCodexState(state);
  assert.equal(discoveredCount(state), 0);
  persistCodexState(state, storage);
  assert.deepEqual(loadCodexState(storage).discovered, []);
  // 面板行：未发现显示“？？？”
  const rows = codexRows(reloaded);
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.map(row => row.label), ['银光鱼', '？？？', '？？？', '？？？', '？？？']);
  assert.equal(rows.find(row => row.id === 'yellow').name, '阳光黄');
});

// R6-A 终审整改：新一局自由巡航复位观察进度，但保留永久图鉴。
test('a new run clears leftover observation progress but never the permanent codex', () => {
  const store = new Map([['haidao.codex.v1', JSON.stringify({ version: 1, discovered: ['pink'] })]]);
  const storage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
  };
  // 上一局：永久图鉴已有珊瑚粉；对 0 号鱼群观察了 1.5 秒（未到 2.5 秒），随后转到 4 号鱼群。
  const state = loadCodexState(storage);
  advance(state, 1.5, boatAt(-39, 32, 0), calmSchools);
  advance(state, 0.2, boatAt(-14, -11, 0), calmSchools);
  assert.ok(progressFor(state, 0) > 0.9 && progressFor(state, 4) > 0, 'the previous run leaves progress on two schools');
  assert.equal(state.targetSchoolId, 4);
  assert.equal(state.targetSpeciesId, 'silver');

  assert.equal(resetCodexObservation(state), state, 'the reset returns the same state object');
  assert.deepEqual(state.progress, {}, 'progress of every school is cleared');
  assert.equal(state.targetSchoolId, null, 'no current target after the reset');
  assert.equal(state.targetSpeciesId, null);
  assert.equal(observationProgress(state), 0);
  assert.deepEqual(state.discovered, ['pink'], 'permanent discoveries survive the reset');
  assert.deepEqual(codexRows(state).filter(row => row.discovered).map(row => row.id), ['pink'], 'the codex panel still shows the permanent find');
  assert.deepEqual(
    JSON.parse(store.get('haidao.codex.v1')),
    { version: 1, discovered: ['pink'] },
    'the reset itself never writes or deletes the saved codex',
  );

  // 新一局必须重新连续观察满 2.5 秒：不足 2.5 秒不得解锁，连续满足后正常发现。
  assert.deepEqual(advance(state, 2.4, boatAt(-39, 32, 0), calmSchools), [], 'less than 2.5 s in the new run must not unlock');
  assert.deepEqual(state.discovered, ['pink']);
  const events = advance(state, 0.15, boatAt(-39, 32, 0), calmSchools);
  assert.deepEqual(events.map(event => event.speciesId), ['silver'], '2.5 s of continuous observation discovers normally');
  assert.deepEqual(state.discovered, ['pink', 'silver']);
  assert.equal(persistCodexState(state, storage), true);
  assert.deepEqual(JSON.parse(store.get('haidao.codex.v1')).discovered, ['pink', 'silver'], 'saving afterwards only adds to the permanent codex');

  // 对照：不复位时，上一局的 1.5 秒会跨局累计 —— 这正是整改前的缺陷。
  const stale = createCodexState({ discovered: ['pink'] });
  advance(stale, 1.5, boatAt(-39, 32, 0), calmSchools);
  const early = advance(stale, 1.05, boatAt(-39, 32, 0), calmSchools);
  assert.deepEqual(early.map(event => event.speciesId), ['silver'], 'leftover progress would unlock after only ~1 s of the next run');
});

function advanceEvent(state, seconds, boat, schools, eventTargetSchoolId, dt = 1 / 60) {
  const events = [];
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i += 1) {
    events.push(...stepObservation(state, dt, { boat, schools, eventTargetSchoolId }));
  }
  return events;
}

test('ECO-GAP 默认不传事件参数时仍跳过已发现鱼种，不产生重复观察事件', () => {
  const state = createCodexState();
  state.discovered = ['silver'];
  const events = advanceEvent(state, 3, boatAt(-14, -11, 0), calmSchools, undefined);
  assert.deepEqual(events, []);
  assert.equal(state.targetSchoolId, null);
  assert.deepEqual(state.progress, {});
  assert.deepEqual(state.discovered, ['silver']);
});

test('ECO-GAP 生态事件允许重复观察已发现鱼种，返回observed且discovered不增加', () => {
  const state = createCodexState();
  state.discovered = ['silver'];
  const events = advanceEvent(state, 2.5, boatAt(-14, -11, 0), calmSchools, 4);
  assert.deepEqual(events, [{ type: 'observed', speciesId: 'silver', schoolId: 4 }]);
  assert.deepEqual(state.discovered, ['silver'], 'repeat event observation never re-adds discovered');
  assert.equal(discoveredCount(state), 1);
  assert.equal(state.targetSchoolId, null);
  assert.deepEqual(state.progress, {});
});

test('ECO-GAP 事件中首次发现鱼种同时返回discovered与observed，二者独立且只发现一次', () => {
  const state = createCodexState();
  const events = advanceEvent(state, 2.5, boatAt(-4, 11, 0), calmSchools, 1);
  assert.deepEqual(events.map(event => event.type).sort(), ['discovered', 'observed']);
  assert.equal(events.filter(event => event.type === 'discovered').length, 1);
  assert.equal(events.filter(event => event.type === 'observed').length, 1);
  assert.deepEqual(state.discovered, ['yellow']);
  const repeat = advanceEvent(state, 2.5, boatAt(-4, 11, 0), calmSchools, 1);
  assert.deepEqual(repeat, [{ type: 'observed', speciesId: 'yellow', schoolId: 1 }]);
  assert.deepEqual(state.discovered, ['yellow']);
});

test('ECO-GAP 事件期间其他鱼群不能累积或结束当前事件观察', () => {
  const state = createCodexState();
  state.discovered = ['yellow'];
  const events = advanceEvent(state, 3, boatAt(36, 7, 0), calmSchools, 1);
  assert.deepEqual(events, []);
  assert.equal(state.targetSchoolId, null);
  assert.deepEqual(state.progress, {});
  // 即使目标群在同一帧附近，非目标群也不会替换事件目标。
  const near = advanceEvent(state, 1, boatAt(-4, 11, 0), calmSchools, 1);
  assert.deepEqual(near, []);
  assert.equal(state.targetSchoolId, 1);
});

test('ECO-GAP 事件观察沿用距离10、速度1.8、alert/flee与2.5秒规则', () => {
  const base = [calmSchools[4]];
  const far = createCodexState();
  far.discovered = ['silver'];
  assert.deepEqual(advanceEvent(far, 1, boatAt(-14, -11 + 10.05, 0), base, 4), []);
  assert.equal(far.targetSchoolId, null);
  const edge = createCodexState();
  edge.discovered = ['silver'];
  advanceEvent(edge, 1, boatAt(-14, -11 + 9.9, 0), base, 4);
  assert.equal(edge.targetSchoolId, 4);
  const fast = createCodexState();
  fast.discovered = ['silver'];
  assert.deepEqual(advanceEvent(fast, 3, boatAt(-14, -11, 1.81), base, 4), []);
  const alert = createCodexState();
  alert.discovered = ['silver'];
  advanceEvent(alert, 1, boatAt(-14, -11, 0), base, 4);
  assert.ok(progressFor(alert, 4) > 0.9);
  assert.deepEqual(advanceEvent(alert, 0.3, boatAt(-14, -11, 0), [{ ...base[0], alert: 1 }], 4), []);
  assert.equal(alert.targetSchoolId, null);
  assert.ok(progressFor(alert, 4) < 0.5, 'alert decays in event context too');
  const duration = createCodexState();
  duration.discovered = ['silver'];
  assert.deepEqual(advanceEvent(duration, 2.49, boatAt(-14, -11, 0), base, 4), []);
  assert.equal(duration.discovered.length, 1);
  assert.equal(duration.targetSchoolId, 4);
  const done = advanceEvent(duration, 0.02, boatAt(-14, -11, 0), base, 4);
  assert.deepEqual(done.map(event => event.type), ['observed']);
  assert.equal(duration.targetSchoolId, null);
});

test('ECO-GAP 挑战/航线/普通调用不传事件参数时观察行为不变', () => {
  const state = createCodexState();
  const events = advance(state, 2.6, boatAt(-39, 32, 0), calmSchools);
  assert.deepEqual(events.map(event => event.type), ['discovered']);
  assert.deepEqual(state.discovered, ['silver']);
  const invalid = createCodexState();
  invalid.discovered = ['silver'];
  assert.deepEqual(advanceEvent(invalid, 3, boatAt(-14, -11, 0), calmSchools, 0), []);
  assert.equal(invalid.targetSchoolId, null);
});

test('ECO-GAP 事件重复观察完成作为正常完成，不产生观察中断提示', () => {
  const state = createCodexState();
  state.discovered = ['silver'];
  const monitor = createObservationMonitor();
  const boat = boatAt(-14, -11, 0);
  const schools = [calmSchools[4]];
  let interruptedCount = 0;
  for (let i = 0; i < 150; i += 1) {
    const before = observationSnapshot(state);
    const events = stepObservation(state, 1 / 60, { boat, schools, eventTargetSchoolId: 4 });
    const interrupted = monitor.check(before, observationSnapshot(state), {
      discovered: events.some(event => event.type === 'discovered' || event.type === 'observed'),
    });
    if (interrupted) interruptedCount += 1;
  }
  assert.equal(interruptedCount, 0);
  assert.equal(monitor.isAnnounced(), false);
  assert.equal(state.targetSchoolId, null);
  assert.deepEqual(state.discovered, ['silver']);
});

test('resetting observation is not the same as clearing the codex', () => {
  const state = createCodexState({ discovered: ['silver', 'yellow', 'pink'] });
  // 对尚未发现的深海靛（3 号群）观察 1 秒。
  advance(state, 1.0, boatAt(10, -7, 0), calmSchools);
  assert.equal(state.targetSchoolId, 3);
  assert.ok(progressFor(state, 3) > 0.9);
  resetCodexObservation(state);
  assert.deepEqual(state.progress, {});
  assert.deepEqual(state.discovered, ['silver', 'yellow', 'pink'], 'observation reset keeps every permanent find');
  // 清空图鉴是另一件事：它才会删掉永久收藏，不能拿来当观察复位用。
  clearCodexState(state);
  assert.deepEqual(state.discovered, []);
});

test('gameplay logic stays free of three.js, DOM and storage globals', () => {
  const source = readFileSync(new URL('../src/game/gameplay.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from 'three'/);
  assert.doesNotMatch(source, /document\./);
  assert.doesNotMatch(source, /window\./);
  assert.doesNotMatch(source, /confirm\(/);
  assert.match(source, /export function speciesForSchool/);
  assert.match(source, /export function stepObservation/);
  assert.match(source, /export function parseCodex/);
});

test('fish schools expose live centres, counts and alert/flee status for the codex', async () => {
  const world = new THREE.Scene();
  const quality = { name: 'high', fishPerSchool: 4 };
  const system = await createFishSystem({ world, quality, obstacles: [], rng: mulberry32(5) });
  assert.equal(typeof system.getSchoolStatus, 'function', 'fish-school.js must expose getSchoolStatus()');
  const status = system.getSchoolStatus();
  assert.equal(status.length, FISH_SCHOOL_CENTERS.length);
  status.forEach((school, index) => {
    assert.deepEqual(Object.keys(school).sort(), ['alert', 'count', 'flee', 'id', 'x', 'z']);
    assert.equal(school.id, index);
    assert.equal(school.count, quality.fishPerSchool);
    assert.equal(school.alert, 0);
    assert.equal(school.flee, 0);
    const [cx, cz] = FISH_SCHOOL_CENTERS[index];
    assert.ok(Math.hypot(school.x - cx, school.z - cz) < 8, 'the reported centre is the mean of the live fish positions');
    assert.ok(Number.isFinite(school.x) && Number.isFinite(school.z));
  });
  // 实时中心 = 该群鱼当前位置的均值
  const fishAtSchool0 = system.units.filter(fish => fish.schoolId === 0);
  const meanX = fishAtSchool0.reduce((sum, fish) => sum + fish.x, 0) / fishAtSchool0.length;
  const meanZ = fishAtSchool0.reduce((sum, fish) => sum + fish.z, 0) / fishAtSchool0.length;
  assert.ok(Math.abs(status[0].x - meanX) < 1e-9);
  assert.ok(Math.abs(status[0].z - meanZ) < 1e-9);
  // 船靠近 0 号群：出现 alert/flee 计数，且不改变其它群的计数
  const boat = { x: FISH_SCHOOL_CENTERS[0][0], z: FISH_SCHOOL_CENTERS[0][1], heading: 0, speed: 0 };
  for (let i = 0; i < 40; i += 1) system.update(1 / 60, boat, i / 60);
  const scared = system.getSchoolStatus();
  assert.ok(scared[0].alert + scared[0].flee === quality.fishPerSchool, 'every fish in the startled school is alert or fleeing');
  assert.ok(scared[0].alert > 0 || scared[0].flee > 0);
  assert.equal(scared[1].alert + scared[1].flee, 0, 'distant schools stay calm');
  assert.equal(scared[1].x, system.getSchoolStatus()[1].x, 'untouched school centres do not jump');
  // 船离开后状态回到巡游，计数归零
  const farBoat = { x: 90, z: 90, heading: 0, speed: 0 };
  for (let i = 0; i < 900; i += 1) system.update(1 / 60, farBoat, i / 60);
  const calm = system.getSchoolStatus();
  assert.ok(calm[0].alert + calm[0].flee <= quality.fishPerSchool);
  assert.equal(calm[0].alert, 0, 'alert fish settle back to school when the threat leaves');
});
