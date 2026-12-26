import test from 'node:test';
import assert from 'node:assert/strict';

// R6-B：观察中断检测（纯函数，不改观察规则）。
// 由 main.js 在 stepObservation 前后抓取状态并传给本模块。
import {
  OBSERVATION_INTERRUPTED_MESSAGE,
  OBSERVATION_INTERRUPTED_REASON,
  createObservationMonitor,
  observationSnapshot,
} from '../src/game/observation-feedback.js';

function makeSnapshot(targetSchoolId) {
  return { targetSchoolId, progress: 0 };
}

test('an observation that keeps going never reports an interruption', () => {
  const monitor = createObservationMonitor();
  const before = observationSnapshot({ targetSchoolId: 0, progress: { 0: 0.5 } });
  const after = observationSnapshot({ targetSchoolId: 0, progress: { 0: 0.7 } });
  assert.equal(monitor.check(before, after, { discovered: false }), null);
  assert.equal(monitor.check(after, observationSnapshot({ targetSchoolId: 0, progress: { 0: 0.9 } }), { discovered: false }), null);
  assert.equal(monitor.isAnnounced(), false);
});

test('a fish school scattering mid-observation reports exactly one interruption', () => {
  const monitor = createObservationMonitor();
  const before = observationSnapshot({ targetSchoolId: 0, progress: { 0: 1.2 } });
  // 惊散后 stepObservation 判定该群不合格，targetSchoolId 变空，进度开始按 2 倍回落
  const first = monitor.check(before, observationSnapshot({ targetSchoolId: null, progress: { 0: 1.1 } }), { discovered: false });
  assert.equal(first.reason, OBSERVATION_INTERRUPTED_REASON.SCATTERED_OR_INVALID);
  assert.equal(first.message, OBSERVATION_INTERRUPTED_MESSAGE);
  assert.equal(first.progress, 1.2, 'interrupted progress is the progress at the moment of interruption, not zero');
  // 下一帧仍在回落，但同一次中断不再提示
  assert.equal(monitor.check(before, observationSnapshot({ targetSchoolId: null, progress: { 0: 0.9 } }), { discovered: false }), null);
  assert.equal(monitor.check(before, observationSnapshot({ targetSchoolId: null, progress: { 0: 0.5 } }), { discovered: false }), null);
  assert.equal(monitor.isAnnounced(), true);
});

test('boat speed exceeding 1.8 or leaving the 10u radius also interrupts once', () => {
  const speedMon = createObservationMonitor();
  const before = observationSnapshot({ targetSchoolId: 1, progress: { 1: 0.8 } });
  const speed = speedMon.check(before, observationSnapshot({ targetSchoolId: null, progress: { 1: 0.7 } }), { discovered: false, reason: 'speed' });
  assert.equal(speed.reason, OBSERVATION_INTERRUPTED_REASON.SCATTERED_OR_INVALID);
  assert.equal(speedMon.isAnnounced(), true);

  const rangeMon = createObservationMonitor();
  const range = rangeMon.check(observationSnapshot({ targetSchoolId: 2, progress: { 2: 0.4 } }), observationSnapshot({ targetSchoolId: null, progress: { 2: 0.3 } }), { discovered: false, reason: 'range' });
  assert.equal(range.reason, OBSERVATION_INTERRUPTED_REASON.SCATTERED_OR_INVALID);
  assert.equal(rangeMon.isAnnounced(), true);
});

test('switching which school is being observed interrupts the previous one', () => {
  const monitor = createObservationMonitor();
  const result = monitor.check(
    observationSnapshot({ targetSchoolId: 0, progress: { 0: 1.0 } }),
    observationSnapshot({ targetSchoolId: 1, progress: { 1: 0.05, 0: 0.95 } }),
    { discovered: false },
  );
  assert.equal(result.reason, OBSERVATION_INTERRUPTED_REASON.TARGET_CHANGED);
  assert.equal(monitor.isAnnounced(), true);
});

test('a real discovery is not misreported as an interruption even though the target becomes null', () => {
  const monitor = createObservationMonitor();
  const before = observationSnapshot({ targetSchoolId: 0, progress: { 0: 2.5 } });
  const after = observationSnapshot({ targetSchoolId: null, progress: {} });
  assert.equal(monitor.check(before, after, { discovered: true }), null);
  assert.equal(monitor.isAnnounced(), false);
});

test('a restart clears the announced flag so the next run can give one hint again', () => {
  const monitor = createObservationMonitor();
  monitor.check(
    observationSnapshot({ targetSchoolId: 0, progress: { 0: 1.0 } }),
    observationSnapshot({ targetSchoolId: null, progress: { 0: 0.9 } }),
    { discovered: false },
  );
  assert.equal(monitor.isAnnounced(), true);
  monitor.reset();
  assert.equal(monitor.isAnnounced(), false);
  const again = monitor.check(
    observationSnapshot({ targetSchoolId: 0, progress: { 0: 0.5 } }),
    observationSnapshot({ targetSchoolId: null, progress: { 0: 0.4 } }),
    { discovered: false },
  );
  assert.ok(again && again.reason);
});

test('after an interruption the next stable observation re-arms a second hint', () => {
  const monitor = createObservationMonitor();
  // 1) 从 0 号群切换到 1 号群：报一次中断，目标切换。
  const changed = monitor.check(
    observationSnapshot({ targetSchoolId: 0, progress: { 0: 1.0 } }),
    observationSnapshot({ targetSchoolId: 1, progress: { 1: 0.05, 0: 0.95 } }),
    { discovered: false },
  );
  assert.equal(changed.reason, OBSERVATION_INTERRUPTED_REASON.TARGET_CHANGED);
  // 2) 稳定观察 1 号群（同一目标、进度上涨）：不提示，并为下一次中断重新武装。
  assert.equal(monitor.check(
    observationSnapshot({ targetSchoolId: 1, progress: { 1: 0.2 } }),
    observationSnapshot({ targetSchoolId: 1, progress: { 1: 0.4 } }),
    { discovered: false },
  ), null);
  assert.equal(monitor.isAnnounced(), false);
  // 3) 1 号群被惊散：再报一次。
  const again = monitor.check(
    observationSnapshot({ targetSchoolId: 1, progress: { 1: 0.6 } }),
    observationSnapshot({ targetSchoolId: null, progress: { 1: 0.58 } }),
    { discovered: false },
  );
  assert.ok(again && again.reason === OBSERVATION_INTERRUPTED_REASON.SCATTERED_OR_INVALID);
});

test('progress that has already decayed to nothing is not reported as an interruption', () => {
  const monitor = createObservationMonitor();
  const result = monitor.check(
    observationSnapshot({ targetSchoolId: null, progress: {} }),
    observationSnapshot({ targetSchoolId: null, progress: {} }),
    { discovered: false },
  );
  assert.equal(result, null);
});

test('observationSnapshot reads the target and its progress without changing the state', () => {
  const state = { targetSchoolId: 3, targetSpeciesId: 'indigo', progress: { 3: 1.25, 4: 0.2 } };
  const snapshot = observationSnapshot(state);
  assert.deepEqual(snapshot, { targetSchoolId: 3, targetSpeciesId: 'indigo', progress: 1.25 });
  assert.equal(state.targetSchoolId, 3, 'snapshot is read-only');
  assert.equal(state.progress[3], 1.25);
});
