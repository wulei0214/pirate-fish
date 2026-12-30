import { DRAG, getEffectiveMaxSpeed } from './boat.js';

const ARRIVAL_RADIUS = 0.9;
const SETTLE_SPEED = 0.4;
const STUCK_TIMEOUT = 2.9;
const MIN_PROGRESS = 0.01;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function headingError(targetHeading, heading) {
  let error = targetHeading - heading;
  while (error > Math.PI) error -= Math.PI * 2;
  while (error < -Math.PI) error += Math.PI * 2;
  return error;
}

export function createAutoSail() {
  return {
    bestDistance: Infinity,
    noProgressTime: 0,
    lastDistance: Infinity,
    reapproachReset: false,
    done: false,
    stuck: false,
  };
}

// 由主循环每帧调用；返回 stepBoat 可直接接受的 throttle/steer 输入。
// 目标越近越早按真实阻力刹车，避免“到点才刹”造成冲过目标后绕圈。
export function getAutoSailInput(state, boat, target, dt = 1 / 60, { turnLimit } = {}) {
  if (!state || !boat || !target) return { input: { throttle: 0, steer: 0 }, done: true, stuck: false };
  if (state.done) return { input: { throttle: 0, steer: 0 }, done: true, stuck: Boolean(state.stuck) };
  const seconds = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.05) : 1 / 60;
  const dx = target.x - boat.x;
  const dz = target.z - boat.z;
  const distance = Math.hypot(dx, dz);
  const targetHeading = Math.atan2(dx, dz);
  const error = headingError(targetHeading, boat.heading);

  if (distance <= ARRIVAL_RADIUS && boat.speed <= SETTLE_SPEED) {
    state.done = true;
    return { input: { throttle: 0, steer: 0 }, done: true, stuck: false, distance };
  }

  // 窗口覆盖一次原地掉头；朝向变化本身不算前进，避免贴岸打转永不退出。
  const isActuallyShrinking = distance < state.lastDistance - MIN_PROGRESS;
  if (distance < state.bestDistance - MIN_PROGRESS) {
    state.bestDistance = distance;
    state.noProgressTime = 0;
  } else if (isActuallyShrinking && !state.reapproachReset) {
    // 掉头后的惯性可能先把船带远；只在首次重新靠近时重置基准，避免往返抖动逐帧清空计时。
    state.bestDistance = distance;
    state.noProgressTime = 0;
    state.reapproachReset = true;
  } else {
    state.noProgressTime += seconds;
  }
  state.lastDistance = distance;
  // 作业限角下，朝向仍在有效收敛时不把低速掉头误判为搁浅。
  if (turnLimit && Math.abs(error) > .55 && Math.abs(error) < (state.lastTurnError ?? Infinity) - .05 * turnLimit * seconds) {
    state.noProgressTime = 0;
  }
  if (turnLimit) state.lastTurnError = Math.abs(error);
  if (distance > ARRIVAL_RADIUS && state.noProgressTime >= STUCK_TIMEOUT) {
    state.done = true;
    state.stuck = true;
    return { input: { throttle: 0, steer: 0 }, done: true, stuck: true, distance };
  }

  if (distance <= 1e-6) {
    return { input: { throttle: 0, steer: 0 }, done: false, stuck: false, distance };
  }

  const maxSpeed = getEffectiveMaxSpeed(boat.boostProgress);
  const remaining = Math.max(0, distance - ARRIVAL_RADIUS * 0.6);
  // 以总船速制动，侧向掠过目标时不能只看径向分速。先回转对准再给油。
  const desiredSpeed = Math.min(maxSpeed, Math.sqrt(2 * DRAG * remaining)) * Math.max(0, Math.cos(error)) ** 3;
  const throttle = boat.speed > desiredSpeed ? 0 : desiredSpeed / maxSpeed;
  const steer = clamp(error * 1.6 - boat.headingVelocity * 0.15, -1, 1);
  return {
    input: { throttle, steer, autoSail: true },
    done: false,
    stuck: false,
    distance,
  };
}
