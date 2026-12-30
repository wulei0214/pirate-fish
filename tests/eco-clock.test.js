import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceDayNightTime } from '../src/game/day-night.js';
import {
  ECO_DAY_MINUTES,
  ECOLOGICAL_PERIODS,
  createEcoClock,
  ecologicalPeriodAt,
  getEcoClockSnapshot,
  setEcoClockTime,
  syncEcoClock,
} from '../src/game/eco-clock.js';

const near = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);

test('EC-CLOCK 默认09:30启动，日序号为0，分钟和时段正确', () => {
  const clock = createEcoClock();
  assert.deepEqual(getEcoClockSnapshot(clock), { dayIndex: 0, minuteOfDay: 570, timeOfDay: 9.5 });
  assert.equal(ecologicalPeriodAt(9.5).label, '昼');
  assert.equal(ECO_DAY_MINUTES, 1440);
  assert.deepEqual(ECOLOGICAL_PERIODS.map(period => period.label), ['晨', '昼', '昏', '夜']);
});

test('EC-CLOCK 1×下480模拟秒完成24小时，dayIndex增加1', () => {
  const clock = createEcoClock(9.5);
  let timeOfDay = clock.timeOfDay;
  const dt = 1 / 60;
  for (let i = 0; i < 480 * 60; i += 1) {
    timeOfDay = advanceDayNightTime(timeOfDay, dt, 1);
    syncEcoClock(clock, timeOfDay);
  }
  assert.equal(clock.dayIndex, 1);
  near(clock.timeOfDay, 9.5, 1e-6);
  near(clock.minuteOfDay, 570, 1e-4);
});

test('EC-CLOCK 8×加速会让同480模拟秒跨越更多游戏日，但不改变生态时钟的独立日序号机制', () => {
  const slow = createEcoClock(0);
  const fast = createEcoClock(0);
  let slowTime = 0;
  let fastTime = 0;
  for (let i = 0; i < 480 * 60; i += 1) {
    slowTime = advanceDayNightTime(slowTime, 1 / 60, 1);
    fastTime = advanceDayNightTime(fastTime, 1 / 60, 8);
    syncEcoClock(slow, slowTime);
    syncEcoClock(fast, fastTime);
  }
  assert.equal(slow.dayIndex, 1);
  assert.equal(fast.dayIndex, 8);
  near(slow.timeOfDay, 0, 1e-5);
  near(fast.timeOfDay, 0, 1e-5);
});

test('EC-CLOCK 午夜自然跨越增加dayIndex；调试设时不误判自然跨日', () => {
  const clock = createEcoClock(23.99);
  syncEcoClock(clock, 0.01);
  assert.equal(clock.dayIndex, 1);
  near(clock.minuteOfDay, 0.6);
  const manual = createEcoClock(23.99);
  const snapshot = setEcoClockTime(manual, 0.01);
  assert.equal(manual.dayIndex, 0, 'manual debug set must not look like a natural midnight crossing');
  assert.deepEqual(snapshot, { dayIndex: 0, minuteOfDay: 0.6, timeOfDay: 0.01 });
  assert.equal(setEcoClockTime(manual, NaN).dayIndex, 0);
  assert.equal(syncEcoClock(manual, clock.timeOfDay).dayIndex, 0);
});

test('EC-CLOCK 四生态时段边界采用左闭右开', () => {
  const cases = [
    [5.5, '晨'], [5.4999, '夜'], [9.4999, '晨'], [9.5, '昼'], [16.4999, '昼'],
    [16.5, '昏'], [19.4999, '昏'], [19.5, '夜'], [0, '夜'], [24, '夜'],
  ];
  for (const [time, label] of cases) {
    assert.equal(ecologicalPeriodAt(time).label, label, `time ${time}`);
  }
  assert.equal(ecologicalPeriodAt(5.5).id, 'morning');
  assert.equal(ecologicalPeriodAt(9.5).id, 'day');
  assert.equal(ecologicalPeriodAt(16.5).id, 'dusk');
  assert.equal(ecologicalPeriodAt(19.5).id, 'night');
  assert.equal(ecologicalPeriodAt(0).id, 'night');
  assert.equal(ecologicalPeriodAt(NaN), null);
});

test('EC-CLOCK 同一时刻重复同步不推进、不产生额外跨日；暂停由不调用同步体现', () => {
  const clock = createEcoClock(12);
  const before = getEcoClockSnapshot(clock);
  for (let i = 0; i < 100; i += 1) syncEcoClock(clock, 12);
  assert.deepEqual(getEcoClockSnapshot(clock), before);
  // 暂停时不调用 syncEcoClock：调用方应保持完全不变。
  const paused = createEcoClock(9.5);
  const pausedBefore = getEcoClockSnapshot(paused);
  assert.deepEqual(getEcoClockSnapshot(paused), pausedBefore);
  paused.dayIndex = 3;
  assert.equal(getEcoClockSnapshot(paused).dayIndex, 3);
});

test('EC-CLOCK 非有限时间同步安全，不污染时钟与跨日计数', () => {
  const clock = createEcoClock(9.5);
  const before = getEcoClockSnapshot(clock);
  for (const time of [NaN, Infinity, -Infinity, undefined, null, '9.5']) {
    assert.deepEqual(syncEcoClock(clock, time), before);
    assert.deepEqual(setEcoClockTime(clock, time), before);
  }
  assert.deepEqual(getEcoClockSnapshot(clock), before);
  assert.equal(getEcoClockSnapshot(null), null);
});
