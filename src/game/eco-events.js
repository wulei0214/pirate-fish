// ECO-EVENTS-01：只处理调用方游戏时钟、目标选择和生命周期，不接管观察或鱼群。
const ANCHORS = Object.freeze([420, 660, 1050]);
const CLOCK_EPSILON = 1e-8; // 分钟，约0.6微秒；arm与跨锚点判定使用同一容差。
const TIME_EPSILON = 1e-9;
const DURATION = 45;
const MODES = new Set(['freeRoam', 'challenge', 'trail', 'menu', 'result', 'paused']);

function validClock(clock) {
  if (!clock || !Number.isSafeInteger(clock.dayIndex) || clock.dayIndex < 0
    || !Number.isFinite(clock.minuteOfDay) || clock.minuteOfDay < 0 || clock.minuteOfDay >= 1440) return null;
  // 日序号与分钟分开保存，避免大日数合成绝对分钟后吞掉锚点前的小数。
  return clock.dayIndex <= Math.floor(Number.MAX_SAFE_INTEGER / 1440) - 1
    ? { dayIndex: clock.dayIndex, minuteOfDay: clock.minuteOfDay } : null;
}

function clockDifference(a, b) {
  return a.dayIndex === b.dayIndex ? a.minuteOfDay - b.minuteOfDay : a.dayIndex > b.dayIndex ? 1440 : -1440;
}

// 用场次序号作高水位，跨越再多游戏日也不分配历史队列。
function nextIndexAt(time) {
  return time.dayIndex * ANCHORS.length + ANCHORS.filter(anchor => anchor <= time.minuteOfDay + CLOCK_EPSILON).length;
}

function anchorAt(index) {
  return { dayIndex: Math.floor(index / ANCHORS.length), minuteOfDay: ANCHORS[index % ANCHORS.length] };
}

function copyEvent(event) {
  return event ? { ...event, anchor: { ...event.anchor } } : null;
}

function validSchool(school) {
  return school && Number.isInteger(school.schoolId) && school.schoolId >= 1 && school.schoolId <= 5
    && Number.isFinite(school.x) && Number.isFinite(school.z)
    && Number.isFinite(school.alert) && school.alert >= 0 && Number.isFinite(school.flee) && school.flee >= 0;
}

function nearestSchool(boat, schools) {
  if (!boat || !Number.isFinite(boat.x) || !Number.isFinite(boat.z) || !Array.isArray(schools)) return null;
  let nearest = null;
  let bestDistance = Infinity;
  for (const school of schools) {
    if (!validSchool(school) || school.alert > 0 || school.flee > 0) continue;
    const distance = Math.hypot(school.x - boat.x, school.z - boat.z);
    if (!Number.isFinite(distance) || distance < 15 || distance > 45) continue;
    if (distance < bestDistance || (distance === bestDistance && school.schoolId < nearest.schoolId)) {
      nearest = school;
      bestDistance = distance;
    }
  }
  return nearest;
}

function finish(scheduler, outcome, reason = null) {
  const event = { ...scheduler.active, type: outcome === 'cancelled' ? 'cancelled' : 'resolved', outcome, reason };
  scheduler.active = null;
  scheduler.lastEvent = event;
  return copyEvent(event);
}

/** 调用方持有的可变纯数据状态；终态保存在lastEvent，不积累无界历史。 */
export function createEcoScheduler() {
  return { armed: false, lastClock: null, nextIndex: null, active: null, lastEvent: null };
}

/** 当前已到达的锚点视为错过；同局拒绝倒退，只有resetEco可重新从第0日开始。 */
export function armEco(scheduler, clock) {
  const time = validClock(clock);
  if (!scheduler || time === null || (scheduler.lastClock !== null && clockDifference(time, scheduler.lastClock) < -CLOCK_EPSILON)) return false;
  if (scheduler.active) finish(scheduler, 'cancelled', 'rearmed');
  const safeTime = scheduler.lastClock && clockDifference(time, scheduler.lastClock) < 0 ? scheduler.lastClock : time;
  scheduler.armed = true;
  scheduler.lastClock = safeTime;
  scheduler.nextIndex = nextIndexAt(safeTime);
  return true;
}

/** 显式停用；活动事件输出一次cancelled，不产生成功记录。 */
export function disarmEco(scheduler, reason = 'disarmed') {
  if (!scheduler) return [];
  const events = scheduler.active ? [finish(scheduler, 'cancelled', reason ?? 'disarmed')] : [];
  scheduler.armed = false;
  return events;
}

/** 只取消当前活动事件，保留 armed 与日程高水位；重复调用安全。 */
export function cancelEcoActive(scheduler, reason = 'cancelled') {
  if (!scheduler?.active) return [];
  return [finish(scheduler, 'cancelled', reason ?? 'cancelled')];
}

/** 新局复位到disarmed；清理所有临时状态，不隐式启用。 */
export function resetEco(scheduler) {
  if (!scheduler) return false;
  Object.assign(scheduler, createEcoScheduler());
  return true;
}

/**
 * context使用{clock,mode,herdPhase,herdTargetSchoolId,boat,schools,observedSchoolId}。
 * schools按schoolId规范化；输入只读。返回一次性started/skipped/resolved/cancelled数组。
 * 新事件触发步elapsed=0，不将跨锚点前的整步dt算进事件；后续只累加有效正dt。
 * 同帧优先级：模式/目标占用取消 > 目标惊散 > 超时 > 观察成功。
 * 多锚点跳跃全部消耗，不补播；paused完整冻结，高水位不回退。
 */
export function stepEco(scheduler, dt, context) {
  if (!scheduler?.armed || !context || !MODES.has(context.mode) || context.mode === 'paused') return [];
  const events = [];
  const wasActive = Boolean(scheduler.active);
  // 生命周期清理不依赖时钟字段有效；非法时钟仍不得改变调度高水位。
  if (wasActive && context.mode !== 'freeRoam') events.push(finish(scheduler, 'cancelled', 'mode'));
  else if (wasActive && context.herdPhase !== 'idle' && context.herdTargetSchoolId === scheduler.active.targetSchoolId) {
    events.push(finish(scheduler, 'cancelled', 'herd-conflict'));
  }
  const time = validClock(context.clock);
  if (time === null || clockDifference(time, scheduler.lastClock) < -CLOCK_EPSILON) return events;
  const now = clockDifference(time, scheduler.lastClock) < 0 ? scheduler.lastClock : time;
  const nextIndex = nextIndexAt(now);
  const crossed = nextIndex - scheduler.nextIndex;
  const previousIndex = scheduler.nextIndex;
  scheduler.lastClock = now;
  scheduler.nextIndex = nextIndex;

  if (scheduler.active) {
    const target = Array.isArray(context.schools)
      ? context.schools.find(school => validSchool(school) && school.schoolId === scheduler.active.targetSchoolId) : null;
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, DURATION) : 0;
    const elapsed = Math.min(DURATION, scheduler.active.elapsed + safeDt);
    scheduler.active.elapsed = elapsed >= DURATION - TIME_EPSILON ? DURATION : elapsed;
    scheduler.active.phase = elapsed < 12 - TIME_EPSILON ? 'gathering' : elapsed < 33 - TIME_EPSILON ? 'feeding' : 'dispersal';
    if (target && (target.alert > 0 || target.flee > 0)) events.push(finish(scheduler, 'disrupted'));
    else if (scheduler.active.elapsed >= DURATION) events.push(finish(scheduler, 'unobserved'));
    else if (target && context.observedSchoolId === target.schoolId) events.push(finish(scheduler, 'quiet'));
  }

  if (crossed <= 0) return events;
  const anchor = anchorAt(previousIndex);
  let reason = crossed > 1 ? 'clock-jump' : wasActive ? 'active-event' : context.mode !== 'freeRoam' ? 'mode'
    : context.herdPhase !== 'idle' ? 'herd-busy' : null;
  const target = reason ? null : nearestSchool(context.boat, context.schools);
  if (!reason && !target) reason = 'no-target';
  if (reason) {
    events.push({ type: 'skipped', eventId: 'feeding-frenzy', anchor, count: crossed, reason });
    return events;
  }
  scheduler.active = {
    eventId: 'feeding-frenzy', anchor, targetSchoolId: target.schoolId, phase: 'gathering', elapsed: 0,
  };
  events.push({ ...copyEvent(scheduler.active), type: 'started' });
  if (context.observedSchoolId === target.schoolId) events.push(finish(scheduler, 'quiet'));
  return events;
}

/** 仅返回独立的纯数据副本；waiting可同时保留上一场的终态，活动槽位最多一个。 */
export function getEcoState(scheduler) {
  if (!scheduler) return null;
  return {
    status: !scheduler.armed ? 'disarmed' : scheduler.active ? 'active' : 'waiting',
    armed: scheduler.armed,
    nextAnchor: scheduler.nextIndex === null ? null : anchorAt(scheduler.nextIndex),
    active: copyEvent(scheduler.active),
    lastEvent: copyEvent(scheduler.lastEvent),
  };
}
