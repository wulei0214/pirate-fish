const MAX_SPEED = 4.5;
const ACCELERATION = 3.2;
const DRAG = 2.4;
const LATERAL_GRIP = 5.5;
const TURN_ACCELERATION = 3.4;
const TURN_DAMPING = 5.2;
const MAX_TURN_RATE = 1.5;
export const BOAT_COLLISION_MARGIN = 2;
export const START_POSITION = { x: -30, z: 35, heading: Math.PI };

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
  return { x, z, heading, headingVelocity: 0, vx: 0, vz: 0, speed: 0, roll: 0, pitch: 0, autoTarget: null };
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

export function stepBoat(state, input, { obstacles = [] } = {}) {
  const dt = Math.min(input.dt ?? 1 / 60, 0.05);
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
    const reverseTarget = throttle < 0 ? throttle * MAX_SPEED * 0.35 : throttle * MAX_SPEED;
    forwardSpeed = moveToward(forwardSpeed, reverseTarget, (Math.abs(throttle) > 0.02 ? ACCELERATION : DRAG) * dt);
    const targetVX = forwardX * forwardSpeed;
    const targetVZ = forwardZ * forwardSpeed;
    state.vx = moveToward(state.vx, targetVX, LATERAL_GRIP * dt);
    state.vz = moveToward(state.vz, targetVZ, LATERAL_GRIP * dt);
    state.speed = Math.hypot(state.vx, state.vz);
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
    state.roll = moveToward(state.roll, -state.headingVelocity * Math.min(state.speed / MAX_SPEED, 1) * 0.08, dt * 1.8);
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
  const targetSpeed = moveLength * MAX_SPEED;
  forwardSpeed = moveToward(forwardSpeed, targetSpeed, (moveLength > 0.001 ? ACCELERATION : DRAG) * dt);
  lateralSpeed = moveToward(lateralSpeed, 0, LATERAL_GRIP * dt);
  state.vx = forwardX * forwardSpeed + rightX * lateralSpeed;
  state.vz = forwardZ * forwardSpeed + rightZ * lateralSpeed;
  state.speed = Math.hypot(state.vx, state.vz);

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
  state.roll = moveToward(state.roll, -state.headingVelocity * Math.min(state.speed / MAX_SPEED, 1) * 0.08, dt * 1.8);
  state.pitch = moveToward(state.pitch, Math.sin(state.speed * 0.35) * 0.025, dt * 1.4);
  return state;
}

export { MAX_SPEED };
