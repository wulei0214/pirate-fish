const MAX_SPEED = 4.5;
// Shift 渐进加速：上限 6.5，1.2s 渐入、1.0s 渐出（按实际 dt 累计；stepBoat 的 dt 仍钳到 ≤0.05）。
export const BOOST_MAX_SPEED = 6.5;
export const BOOST_RAMP_UP = 1.2;
export const BOOST_RAMP_DOWN = 1.0;
const ACCELERATION = 3.2;
const DRAG = 2.4;
const LATERAL_GRIP = 5.5;
const TURN_ACCELERATION = 3.4;
const TURN_DAMPING = 5.2;
const MAX_TURN_RATE = 1.5;
export const BOAT_COLLISION_MARGIN = 2;
export const START_POSITION = { x: -30, z: 35, heading: Math.PI };

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

// 加速进度 p∈[0,1] 的 smoothstep 曲线：0→0、0.5→0.5、1→1。
// 船只速度上限与摄像机拉远共用同一条曲线，保证“船更快”与“镜头更远”同步。
export function getBoostFactor(progress) {
  const p = clamp01(progress);
  return p * p * (3 - 2 * p);
}

// 当前加速进度下的最高前进速度：4.5（p=0）→ 6.5（p=1）。
export function getEffectiveMaxSpeed(progress) {
  return MAX_SPEED + (BOOST_MAX_SPEED - MAX_SPEED) * getBoostFactor(progress);
}

export function getSailingInput(moveX, moveZ, heading) {
  const magnitude = Math.min(Math.hypot(moveX, moveZ), 1);
  if (magnitude < 0.001) return { throttle: 0, steer: 0 };
  const targetHeading = Math.atan2(moveX, moveZ);
  let error = targetHeading - heading;
  while (error > Math.PI) error -= Math.PI * 2;
  while (error < -Math.PI) error += Math.PI * 2;
  return {
    throttle: magnitude * Math.max(0.28, Math.cos(error)),
    steer: Math.max(-1, Math.min(1, error / 1.25)),
  };
}

export function createBoatState({ x = 0, z = 0, heading = 0 } = {}) {
  return { x, z, heading, headingVelocity: 0, vx: 0, vz: 0, speed: 0, roll: 0, pitch: 0, autoTarget: null, boostProgress: 0 };
}

// 转向时横向速度分量会让速度模长瞬时略超目标；这里只在超过绝对上限 6.5 时截断。
// 无 Shift 时速度远低于 6.5，不会触发，保持旧轨迹逐值一致。
function capBoostSpeed(state) {
  if (state.speed <= BOOST_MAX_SPEED) return;
  const scale = BOOST_MAX_SPEED / state.speed;
  state.vx *= scale;
  state.vz *= scale;
  state.speed = BOOST_MAX_SPEED;
}

function moveToward(current, target, maxDelta) {
  if (Math.abs(target - current) <= maxDelta) return target;
  return current + Math.sign(target - current) * maxDelta;
}

function getObstacleRadius(obstacle, dx, dz) {
  const outline = obstacle.outline;
  if (!outline?.length) return obstacle.radius ?? 1;
  const angle = (Math.atan2(dz, dx) + Math.PI * 2) % (Math.PI * 2);
  const scaledIndex = angle / (Math.PI * 2) * outline.length;
  const index = Math.floor(scaledIndex) % outline.length;
  const next = (index + 1) % outline.length;
  const blend = scaledIndex - Math.floor(scaledIndex);
  const first = Math.hypot(outline[index].x, outline[index].z);
  const second = Math.hypot(outline[next].x, outline[next].z);
  return first + (second - first) * blend;
}

// 船体按船尾、船身、船头三个圆近似，用于栈桥这类细长障碍。
export const BOAT_HULL_OFFSETS = Object.freeze([-1.6, 0, 1.6]);
export const BOAT_HULL_RADIUS = 1;

export function resolveBoatBarriers(state, barriers) {
  for (let pass = 0; pass < 3; pass += 1) {
    let touched = false;
    for (const barrier of barriers) {
      for (const offset of BOAT_HULL_OFFSETS) {
        const px = state.x + Math.sin(state.heading) * offset;
        const pz = state.z + Math.cos(state.heading) * offset;
        const sx = barrier.bx - barrier.ax;
        const sz = barrier.bz - barrier.az;
        const t = clamp01(((px - barrier.ax) * sx + (pz - barrier.az) * sz) / (sx * sx + sz * sz || 1));
        const dx = px - (barrier.ax + sx * t);
        const dz = pz - (barrier.az + sz * t);
        const distance = Math.hypot(dx, dz);
        const minimum = barrier.halfWidth + BOAT_HULL_RADIUS;
        if (distance >= minimum || distance < 1e-6) continue;
        const nx = dx / distance;
        const nz = dz / distance;
        state.x += nx * (minimum - distance);
        state.z += nz * (minimum - distance);
        const inward = state.vx * nx + state.vz * nz;
        if (inward < 0) {
          state.vx -= inward * nx;
          state.vz -= inward * nz;
          state.headingVelocity *= 0.9;
        }
        state.speed = Math.hypot(state.vx, state.vz);
        touched = true;
      }
    }
    if (!touched) break;
  }
}

// 点击自动航行被挡住时放弃目标，避免船一直顶着障碍。
export function isAutoSailStuck(time, speed, dt) {
  const next = speed < 0.4 ? time + dt : 0;
  return { time: next, stuck: next >= 1.5 };
}

export function stepBoat(state, input, { obstacles = [] } = {}) {
  const dt = Math.min(input.dt ?? 1 / 60, 0.05);
  // 加速进度按 dt 推进（不按帧数）；dt 已被钳到 ≤0.05，所以真实时间可能慢于 1.2s/1.0s，见报告。
  const boostHeld = Boolean(input.boost);
  const rampDt = Math.max(0, dt);
  const currentBoost = clamp01(state.boostProgress);
  state.boostProgress = moveToward(currentBoost, boostHeld ? 1 : 0, rampDt / (boostHeld ? BOOST_RAMP_UP : BOOST_RAMP_DOWN));
  state.boostProgress = clamp01(state.boostProgress);
  // 浮点累加可能留下 1e-16 量级的残差；进度吸附到 0/1，便于调试口径与摄像机判定。
  if (state.boostProgress > 1 - 1e-12) state.boostProgress = 1;
  else if (state.boostProgress < 1e-12) state.boostProgress = 0;
  const effectiveMaxSpeed = getEffectiveMaxSpeed(state.boostProgress);
  let moveX = Number.isFinite(input.moveX) ? input.moveX : 0;
  let moveZ = Number.isFinite(input.moveZ) ? input.moveZ : 0;
  let steering = 0;
  let throttle = 0;
  if (!('moveX' in input) && !('moveZ' in input)) {
    throttle = Math.max(-1, Math.min(1, input.throttle ?? 0));
    steering = Math.max(-1, Math.min(1, input.steer ?? 0));
    const speedRatio = Math.min(Math.abs(state.speed) / MAX_SPEED, 1);
    const rudderAuthority = Math.abs(throttle) * 1.1 + speedRatio * 0.2;
    state.headingVelocity = moveToward(state.headingVelocity, steering * rudderAuthority, dt * (0.45 + rudderAuthority * 3.4));
    if (throttle < -0.02) state.headingVelocity *= 0.28;
    state.heading += state.headingVelocity * dt;
    const forwardX = Math.sin(state.heading);
    const forwardZ = Math.cos(state.heading);
    let forwardSpeed = state.vx * forwardX + state.vz * forwardZ;
    // 加速只作用于前进；倒车仍用未加速的 4.5*0.35。
    const reverseTarget = throttle < 0 ? throttle * MAX_SPEED * 0.35 : throttle * effectiveMaxSpeed;
    forwardSpeed = moveToward(forwardSpeed, reverseTarget, (Math.abs(throttle) > 0.02 ? ACCELERATION : DRAG) * dt);
    const targetVX = forwardX * forwardSpeed;
    const targetVZ = forwardZ * forwardSpeed;
    state.vx = moveToward(state.vx, targetVX, LATERAL_GRIP * dt);
    state.vz = moveToward(state.vz, targetVZ, LATERAL_GRIP * dt);
    state.speed = Math.hypot(state.vx, state.vz);
    capBoostSpeed(state);
    const nx = state.x + state.vx * dt;
    const nz = state.z + state.vz * dt;
    let blockedObstacle = null;
    for (const obstacle of obstacles) {
      const dx = nx - obstacle.x, dz = nz - obstacle.z;
      const minDistance = getObstacleRadius(obstacle, dx, dz) + BOAT_COLLISION_MARGIN;
      if (dx * dx + dz * dz < minDistance * minDistance) { blockedObstacle = obstacle; break; }
    }
    if (blockedObstacle) {
      const distance = Math.max(Math.hypot(state.x - blockedObstacle.x, state.z - blockedObstacle.z), 0.001);
      const nxNormal = (state.x - blockedObstacle.x) / distance;
      const nzNormal = (state.z - blockedObstacle.z) / distance;
      const inward = state.vx * nxNormal + state.vz * nzNormal;
      if (inward < 0) { state.vx -= inward * nxNormal; state.vz -= inward * nzNormal; }
      const slideX = state.x + state.vx * dt, slideZ = state.z + state.vz * dt;
      const minimum = getObstacleRadius(blockedObstacle, slideX - blockedObstacle.x, slideZ - blockedObstacle.z) + BOAT_COLLISION_MARGIN;
      if (Math.hypot(slideX - blockedObstacle.x, slideZ - blockedObstacle.z) >= minimum) { state.x = slideX; state.z = slideZ; }
      else { state.x = blockedObstacle.x + nxNormal * minimum; state.z = blockedObstacle.z + nzNormal * minimum; }
      state.vx *= 0.72; state.vz *= 0.72; state.speed = Math.hypot(state.vx, state.vz); state.headingVelocity *= 0.75;
    } else { state.x = nx; state.z = nz; }
    state.roll = moveToward(state.roll, -state.headingVelocity * Math.min(state.speed / effectiveMaxSpeed, 1) * 0.08, dt * 1.8);
    state.pitch = moveToward(state.pitch, Math.sin(state.speed * 0.35) * 0.025, dt * 1.4);
    return state;
  }
  const moveLength = Math.min(Math.hypot(moveX, moveZ), 1);
  const targetHeading = moveLength > 0.001 ? Math.atan2(moveX, moveZ) : state.heading;
  let headingError = targetHeading - state.heading;
  while (headingError > Math.PI) headingError -= Math.PI * 2;
  while (headingError < -Math.PI) headingError += Math.PI * 2;
  const turnAcceleration = Math.max(-TURN_ACCELERATION, Math.min(TURN_ACCELERATION, headingError * 8 - state.headingVelocity * TURN_DAMPING));
  state.headingVelocity = Math.max(-MAX_TURN_RATE, Math.min(MAX_TURN_RATE, state.headingVelocity + turnAcceleration * dt));
  state.heading += state.headingVelocity * dt;

  const forwardX = Math.sin(state.heading);
  const forwardZ = Math.cos(state.heading);
  const rightX = forwardZ;
  const rightZ = -forwardX;
  let forwardSpeed = state.vx * forwardX + state.vz * forwardZ;
  let lateralSpeed = state.vx * rightX + state.vz * rightZ;
  const targetSpeed = moveLength * effectiveMaxSpeed;
  forwardSpeed = moveToward(forwardSpeed, targetSpeed, (moveLength > 0.001 ? ACCELERATION : DRAG) * dt);
  lateralSpeed = moveToward(lateralSpeed, 0, LATERAL_GRIP * dt);
  state.vx = forwardX * forwardSpeed + rightX * lateralSpeed;
  state.vz = forwardZ * forwardSpeed + rightZ * lateralSpeed;
  state.speed = Math.hypot(state.vx, state.vz);
  capBoostSpeed(state);

  const nx = state.x + state.vx * dt;
  const nz = state.z + state.vz * dt;
  let blocked = false;
  let blockedObstacle = null;
  for (const obstacle of obstacles) {
    const dx = nx - obstacle.x;
    const dz = nz - obstacle.z;
    const minDistance = getObstacleRadius(obstacle, dx, dz) + BOAT_COLLISION_MARGIN;
    if (dx * dx + dz * dz < minDistance * minDistance) {
      blocked = true;
      blockedObstacle = obstacle;
      break;
    }
  }
  if (!blocked) {
    state.x = nx;
    state.z = nz;
  } else {
    const obstacle = blockedObstacle;
    if (obstacle) {
      const distance = Math.max(Math.hypot(state.x - obstacle.x, state.z - obstacle.z), 0.001);
      const normalX = (state.x - obstacle.x) / distance;
      const normalZ = (state.z - obstacle.z) / distance;
      const inward = state.vx * normalX + state.vz * normalZ;
      if (inward < 0) {
        state.vx -= inward * normalX;
        state.vz -= inward * normalZ;
      }
      const slideX = state.x + state.vx * dt;
      const slideZ = state.z + state.vz * dt;
      const slideDistance = Math.hypot(slideX - obstacle.x, slideZ - obstacle.z);
      const minimum = getObstacleRadius(obstacle, slideX - obstacle.x, slideZ - obstacle.z) + BOAT_COLLISION_MARGIN;
      if (slideDistance >= minimum) {
        state.x = slideX;
        state.z = slideZ;
      } else {
        state.x = obstacle.x + normalX * minimum;
        state.z = obstacle.z + normalZ * minimum;
      }
    }
    state.vx *= 0.72;
    state.vz *= 0.72;
    state.speed = Math.hypot(state.vx, state.vz);
    state.headingVelocity *= 0.75;
  }
  state.roll = moveToward(state.roll, -state.headingVelocity * Math.min(state.speed / effectiveMaxSpeed, 1) * 0.08, dt * 1.8);
  state.pitch = moveToward(state.pitch, Math.sin(state.speed * 0.35) * 0.025, dt * 1.4);
  return state;
}

export { MAX_SPEED };
