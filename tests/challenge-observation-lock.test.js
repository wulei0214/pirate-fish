import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { START_POSITION } from '../src/game/boat.js';
import { createTrail } from '../src/game/fish-trails.js';
import {
  CHALLENGE_OBSERVE_UNLOCK_DISTANCE,
  createCodexState,
  nextChallengeObservationLock,
  stepObservation,
} from '../src/game/gameplay.js';
import { createObservationMonitor, observationSnapshot } from '../src/game/observation-feedback.js';

// ECO-FIX-01：挑战开局离港 3 格前不累计观察；达到一次即本局解锁；新局重新上锁；其它模式保持原规则。

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

function sliceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  if (start < 0) return '';
  if (!endMarker) return source.slice(start);
  const end = source.indexOf(endMarker, start);
  return end < 0 ? source.slice(start) : source.slice(start, end + endMarker.length);
}

const CALM_SCHOOLS = [
  { id: 0, x: -39, z: 32, count: 15, alert: 0, flee: 0 },
  { id: 1, x: -4, z: 11, count: 15, alert: 0, flee: 0 },
  { id: 2, x: 5, z: 8, count: 15, alert: 0, flee: 0 },
  { id: 3, x: 10, z: -7, count: 15, alert: 0, flee: 0 },
  { id: 4, x: -14, z: -11, count: 15, alert: 0, flee: 0 },
  { id: 5, x: 36, z: 7, count: 15, alert: 0, flee: 0 },
];
const START = { x: START_POSITION.x, z: START_POSITION.z };
const boatAt = (x, z, speed = 0) => ({ x, z, speed, heading: 0 });

function lockedRun() {
  const state = createCodexState();
  state.observationLocked = true;
  return state;
}

// 模拟 main.js 的挑战帧：先按船位刷新锁定字段，再调用 stepObservation。
function stepChallengeFrame(state, boat, dt = 1 / 60, schools = CALM_SCHOOLS) {
  state.observationLocked = nextChallengeObservationLock(state.observationLocked, boat, START);
  return stepObservation(state, dt, { boat, schools });
}

function advanceChallenge(state, seconds, boat, dt = 1 / 60) {
  const events = [];
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i += 1) events.push(...stepChallengeFrame(state, boat, dt));
  return events;
}

function advanceObserve(state, seconds, boat, schools, dt = 1 / 60) {
  const events = [];
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i += 1) events.push(...stepObservation(state, dt, { boat, schools }));
  return events;
}

test('ECO-FIX-01: challenge start stays locked at 3 units, gains no progress and never toasts an interruption', () => {
  assert.equal(CHALLENGE_OBSERVE_UNLOCK_DISTANCE, 3);
  const state = lockedRun();
  const boat = boatAt(START.x, START.z);
  const monitor = createObservationMonitor();
  let interruptions = 0;
  for (let i = 0; i < 30 * 60; i += 1) {
    const before = observationSnapshot(state);
    const events = stepChallengeFrame(state, boat);
    assert.deepEqual(events, [], 'no discovery event while locked');
    const after = observationSnapshot(state);
    const interrupted = monitor.check(before, after, { discovered: events.some(event => event.type === 'discovered') });
    if (interrupted) interruptions += 1;
  }
  assert.equal(interruptions, 0, 'standing still at the start must not raise the observation-interrupted hint');
  assert.equal(monitor.isAnnounced(), false);
  assert.equal(state.observationLocked, true, 'standing at the start keeps the lock');
  assert.deepEqual(state.progress, {}, 'locked observation never accumulates progress');
  assert.equal(state.targetSchoolId, null);
  assert.equal(state.targetSpeciesId, null);
  assert.deepEqual(state.discovered, []);

  // 同一船位若不锁定，2.5 秒就会记入银光鱼——证明是锁而不是场景无效挡住了开局白送。
  const unlocked = createCodexState();
  const events = advanceObserve(unlocked, 2.6, boat, CALM_SCHOOLS);
  assert.deepEqual(events.map(event => event.speciesId), ['silver'], 'the unlocked baseline still discovers at the start');
});

test('ECO-FIX-01: the pure lock predicate releases at 3 units from the start and never re-locks', () => {
  const start = Object.freeze({ ...START });
  const at = (dx, dz) => boatAt(start.x + dx, start.z + dz);
  assert.equal(nextChallengeObservationLock(true, at(0, 0), start), true);
  assert.equal(nextChallengeObservationLock(true, at(2.99, 0), start), true);
  assert.equal(nextChallengeObservationLock(true, at(0, -2.999), start), true);
  assert.equal(nextChallengeObservationLock(true, at(3, 0), start), false, 'reaching 3 units releases the lock');
  assert.equal(nextChallengeObservationLock(true, at(-3, 0), start), false);
  assert.equal(nextChallengeObservationLock(true, at(2.1214, 2.1214), start), false, 'distance is euclidean, not per-axis');
  assert.equal(nextChallengeObservationLock(false, at(0, 0), start), false, 'once unlocked it never re-locks at the start');
  assert.equal(nextChallengeObservationLock(false, at(0.5, 0.5), start), false);
  assert.equal(nextChallengeObservationLock(undefined, at(0, 0), start), false, 'states without the field are unaffected');
  assert.equal(nextChallengeObservationLock(true, null, start), true, 'invalid boat stays locked');
  assert.equal(nextChallengeObservationLock(true, boatAt(NaN, start.z), start), true);
  assert.equal(nextChallengeObservationLock(true, { x: Infinity, z: start.z, speed: 0 }, start), true);
  assert.equal(nextChallengeObservationLock(true, at(3, 0), null), true, 'invalid start stays locked');
  assert.equal(nextChallengeObservationLock(true, at(3, 0), { x: NaN, z: start.z }), true);
  // 纯函数：冻结的输入不被改写，也不依赖状态。
  const frozenBoat = Object.freeze({ x: start.x + 5, z: start.z });
  assert.equal(nextChallengeObservationLock(true, frozenBoat, start), false);
  assert.equal(nextChallengeObservationLock(true, frozenBoat, start), false, 'same input, same output');
  assert.equal(start.x, START.x);
  assert.equal(start.z, START.z);
});

test('ECO-FIX-01: leaving 3 units unlocks observation for the rest of the run, including back at the start', () => {
  // 1) 锁定时在 3 格内挪动仍然无进度；驶出 3 格后靠近鱼群可正常记录。
  const state = lockedRun();
  const events = advanceChallenge(state, 8, boatAt(START.x - 1.5, START.z - 0.5));
  assert.deepEqual(events, []);
  assert.equal(state.observationLocked, true);
  assert.deepEqual(state.progress, {});
  // 到达离出发点恰好 3 格的位置：本帧解锁，但那一刻仍在出发点观察半径边缘，尚未靠近鱼群。
  const departure = boatAt(START.x - 3, START.z);
  stepChallengeFrame(state, departure);
  assert.equal(state.observationLocked, false, 'reaching 3 units unlocks the run');
  const nearSilver = boatAt(-37, 32, 0);
  const before = advanceChallenge(state, 2.4, nearSilver);
  assert.equal(before.length, 0);
  assert.ok(state.progress[0] > 2.3, 'unlocked observation accumulates near the school');
  const discovered = advanceChallenge(state, 0.2, nearSilver);
  assert.deepEqual(discovered.map(event => event.speciesId), ['silver']);

  // 2) 解锁后回到出发点：不重新上锁，在出发点静立也能正常累计并记录银光鱼。
  const back = lockedRun();
  advanceChallenge(back, 1 / 60, departure);
  assert.equal(back.observationLocked, false);
  const atStart = boatAt(START.x, START.z, 0);
  const partial = advanceChallenge(back, 2.4, atStart);
  assert.equal(partial.length, 0);
  assert.equal(back.observationLocked, false, 'returning to the start never re-locks');
  assert.ok(back.progress[0] > 2.3, 'observing from the start resumes once the run was unlocked');
  const done = advanceChallenge(back, 0.2, atStart);
  assert.deepEqual(done.map(event => event.speciesId), ['silver']);
});

test('ECO-FIX-01: every new challenge run re-locks, while trails and free roam keep observing from the start', () => {
  const main = read('src/main.js');
  const resetFn = sliceBetween(main, 'function resetRun() {', '\n}');
  assert.match(resetFn, /runCodex = createRunCodex\(\);/);
  assert.match(resetFn, /runCodex\.observationLocked = session\.state === 'challenge';/, 'a fresh run codex is locked only for challenges');
  const advance = sliceBetween(main, 'function advanceSimulation(dt, wallDt = dt) {', 'return true;');
  const challengeBranch = sliceBetween(advance, "if (session.state === 'challenge') {", '} else {');
  assert.match(challengeBranch, /observationState\.observationLocked = nextChallengeObservationLock\(observationState\.observationLocked, boat, START_POSITION\);/);
  assert.match(challengeBranch, /const discoveries = stepObservation\(observationState, dt, \{ boat, schools \}\);/);
  const lockIndex = challengeBranch.indexOf('nextChallengeObservationLock(');
  const observeIndex = challengeBranch.indexOf('const discoveries = stepObservation(observationState, dt, { boat, schools });');
  assert.ok(lockIndex >= 0 && observeIndex > lockIndex, 'main refreshes the lock before the unchanged stepObservation call');
  const trailBranch = sliceBetween(advance, 'if (trailRun) {', "} else if (session.state === 'challenge') {");
  assert.doesNotMatch(trailBranch, /observationLocked|nextChallengeObservationLock/, 'trails keep their designed start-of-run observation');
  const freeBranch = advance.slice(advance.indexOf("} else {\n    const discoveries = stepObservation"));
  assert.ok(freeBranch.length > 0, 'the free roam branch must be found');
  assert.doesNotMatch(freeBranch, /observationLocked|nextChallengeObservationLock/, 'free roam stays unchanged');
  assert.match(main, /nextChallengeObservationLock/, 'main delegates the lock rule to the pure gameplay function');

  const gameplay = read('src/game/gameplay.js');
  const stepFn = sliceBetween(gameplay, 'export function stepObservation', '\n}');
  const guard = stepFn.indexOf('observationLocked');
  assert.ok(guard >= 0, 'stepObservation checks the lock field');
  assert.ok(guard < stepFn.indexOf('const discovered = new Set(state.discovered)'), 'locked observation returns before touching progress or targets');

  // 港湾晨巡开局即观察：航线观察状态没有锁定字段，开局靠近首站即可累计。
  for (const id of ['coast', 'offshore']) {
    const trail = createTrail(id);
    assert.equal(trail.observation.observationLocked, undefined, `${id} trail observation is not locked`);
    const first = CALM_SCHOOLS[trail.route.stops[0]];
    const events = advanceObserve(trail.observation, 2.6, boatAt(first.x - 1, first.z), [first]);
    assert.equal(events.length, 1, `${id} trail observes its first school from the start`);
  }
  // 自由巡航使用永久图鉴，没有锁定字段，开局照常累计。
  const free = createCodexState();
  assert.equal(free.observationLocked, undefined);
  const freeEvents = advanceObserve(free, 2.6, boatAt(START.x, START.z), CALM_SCHOOLS);
  assert.deepEqual(freeEvents.map(event => event.speciesId), ['silver'], 'free roam keeps observing from the start');

  // 重新开始 / 再来一次都是新一局 runCodex：解锁过的上一局不会把解锁带到下一局。
  const unlockedLastRun = lockedRun();
  stepChallengeFrame(unlockedLastRun, boatAt(START.x - 3, START.z));
  assert.equal(unlockedLastRun.observationLocked, false);
  const restarted = lockedRun();
  const restartedEvents = advanceChallenge(restarted, 2.6, boatAt(START.x, START.z));
  assert.deepEqual(restartedEvents, [], 'a restarted challenge is locked again');
  assert.equal(restarted.observationLocked, true);
  assert.deepEqual(restarted.progress, {});
});
