// ECO-INTEGRATION-01：独立生态游戏时钟。
// 只维护 dayIndex / minuteOfDay；不读取墙钟、系统日期或浏览器计时器。
// 时间来源是调用方传入的 atmosphere.getTimeOfDay()，同步只根据其自然推进结果判断跨日。
export const ECO_DAY_MINUTES = 1440;
export const ECO_DEFAULT_DAY_INDEX = 0;
export const ECO_DEFAULT_TIME_OF_DAY = 9.5;

export const ECOLOGICAL_PERIODS = Object.freeze([
  Object.freeze({ id: 'morning', label: '晨', start: 5.5, end: 9.5 }),
  Object.freeze({ id: 'day', label: '昼', start: 9.5, end: 16.5 }),
  Object.freeze({ id: 'dusk', label: '昏', start: 16.5, end: 19.5 }),
  Object.freeze({ id: 'night', label: '夜', start: 19.5, end: 5.5 }),
]);

function normalizeTimeOfDay(value) {
  if (!Number.isFinite(value)) return null;
  let wrapped = value % 24;
  if (wrapped < 0) wrapped += 24;
  return wrapped;
}

function minuteFromTime(timeOfDay) {
  return timeOfDay * 60;
}

function validClock(clock) {
  return clock && typeof clock === 'object'
    && Number.isSafeInteger(clock.dayIndex) && clock.dayIndex >= 0
    && Number.isFinite(clock.timeOfDay);
}

function snapshot(clock) {
  return {
    dayIndex: clock.dayIndex,
    minuteOfDay: clock.minuteOfDay,
    timeOfDay: clock.timeOfDay,
  };
}

export function createEcoClock(initialTimeOfDay = ECO_DEFAULT_TIME_OF_DAY) {
  const timeOfDay = normalizeTimeOfDay(initialTimeOfDay);
  const safeTime = timeOfDay === null ? ECO_DEFAULT_TIME_OF_DAY : timeOfDay;
  return {
    dayIndex: ECO_DEFAULT_DAY_INDEX,
    timeOfDay: safeTime,
    minuteOfDay: minuteFromTime(safeTime),
  };
}

/** 只同步昼夜系统的自然推进结果；从接近 24 点回到 0 点才增加 dayIndex。 */
export function syncEcoClock(clock, timeOfDay) {
  if (!validClock(clock)) return null;
  const next = normalizeTimeOfDay(timeOfDay);
  if (next === null) return snapshot(clock);
  const midnightEpsilon = 1e-9;
  const nearMidnightSnap = next !== clock.timeOfDay && next >= 24 - midnightEpsilon;
  if (nearMidnightSnap) {
    clock.dayIndex += 1;
    clock.timeOfDay = 0;
    clock.minuteOfDay = 0;
    return snapshot(clock);
  }
  if (next < clock.timeOfDay - 1e-9) clock.dayIndex += 1;
  clock.timeOfDay = next;
  clock.minuteOfDay = minuteFromTime(next);
  return snapshot(clock);
}

/** 调试/手动调时：只改当天时刻，不增加 dayIndex。 */
export function setEcoClockTime(clock, timeOfDay) {
  if (!validClock(clock)) return null;
  const next = normalizeTimeOfDay(timeOfDay);
  if (next === null) return snapshot(clock);
  clock.timeOfDay = next;
  clock.minuteOfDay = minuteFromTime(next);
  return snapshot(clock);
}

export function getEcoClockSnapshot(clock) {
  if (!validClock(clock)) return null;
  return snapshot(clock);
}

/** 四生态时段：[05:30,09:30) 晨，[09:30,16:30) 昼，[16:30,19:30) 昏，[19:30,05:30) 夜。 */
export function ecologicalPeriodAt(timeOfDay) {
  const time = normalizeTimeOfDay(timeOfDay);
  if (time === null) return null;
  for (const period of ECOLOGICAL_PERIODS) {
    if (period.id === 'night') {
      if (time >= period.start || time < period.end) return period;
    } else if (time >= period.start && time < period.end) {
      return period;
    }
  }
  return null;
}
