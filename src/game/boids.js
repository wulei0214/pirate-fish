const MAX_SPEED = 5.6;
const MAX_FORCE = 8;
const RECOVER_PANIC = 0.62;
const SCHOOL_PANIC = 0.12;

export function createFish({ x, y = -1.2, z, homeX = x, homeZ = z, seed = 1 }) {
  return {
    x, y, z, homeX, homeZ, vx: Math.sin(seed * 11.7) * 0.2, vy: 0, vz: Math.cos(seed * 7.3) * 0.2,
    seed, phase: seed * 1.9, state: 'school', panic: 0, age: 0, recoverTime: 0, schoolId: 0,
  };
}

function limit(x, y, z, max) {
  const length = Math.hypot(x, y, z);
  if (length <= max || length === 0) return [x, y, z];
  const scale = max / length;
  return [x * scale, y * scale, z * scale];
}

export function stepFish(fish, { dt, boat, threatRadius, schoolCenter, bounds, neighbors = [], obstacles = [], separationRadius = 2.2 }) {
  const safeDt = Math.min(dt, 0.05);
  fish.age += safeDt;
  const dx = fish.x - boat.x;
  const dz = fish.z - boat.z;
  const threatDistance = Math.hypot(dx, dz);
  const threat = threatDistance < threatRadius;
  if (threat) {
    fish.state = 'flee';
    fish.recoverTime = 0;
    fish.panic = Math.min(1, fish.panic + safeDt * 3.2);
  } else {
    fish.panic = Math.max(0, fish.panic - safeDt * 0.55);
    if (fish.state === 'flee' && fish.panic <= RECOVER_PANIC) fish.state = 'recover';
    if (fish.state === 'recover') {
      fish.recoverTime += safeDt;
      if (fish.panic <= SCHOOL_PANIC && fish.recoverTime >= 1.3) fish.state = 'school';
    }
  }

  let ax = 0;
  let ay = Math.sin(fish.age * 1.4 + fish.phase) * 0.15;
  let az = 0;
  if (threat) {
    const inv = 1 / Math.max(threatDistance, 0.15);
    ax += dx * inv * (12 + fish.panic * 20);
    az += dz * inv * (12 + fish.panic * 20);
    ay += Math.sin(fish.phase) * 1.2 * fish.panic;
    for (const neighbor of neighbors) {
      if (neighbor === fish) continue;
      const ndx = neighbor.x - fish.x;
      const ndz = neighbor.z - fish.z;
      const distance = Math.hypot(ndx, ndz);
      if (distance > 0.001 && distance < separationRadius) {
        const weight = (separationRadius - distance) / (distance * separationRadius);
        ax -= ndx * weight * 5.4;
        az -= ndz * weight * 5.4;
      }
    }
  } else {
    const homeDx = fish.homeX - fish.x;
    const homeDz = fish.homeZ - fish.z;
    ax += homeDx * 0.75 + (schoolCenter.x - fish.x) * 0.18;
    az += homeDz * 0.75 + (schoolCenter.z - fish.z) * 0.18;
    ax += Math.sin(fish.age * 0.7 + fish.phase) * 0.9;
    az += Math.cos(fish.age * 0.53 + fish.phase) * 0.9;

    let separateX = 0;
    let separateZ = 0;
    let alignmentX = 0;
    let alignmentZ = 0;
    let cohesionX = 0;
    let cohesionZ = 0;
    let neighborCount = 0;
    for (const neighbor of neighbors) {
      if (neighbor === fish) continue;
      const ndx = neighbor.x - fish.x;
      const ndz = neighbor.z - fish.z;
      const distance = Math.hypot(ndx, ndz);
      if (distance <= 0.001 || distance > separationRadius * 2.8) continue;
      alignmentX += neighbor.vx;
      alignmentZ += neighbor.vz;
      cohesionX += neighbor.x;
      cohesionZ += neighbor.z;
      if (distance < separationRadius) {
        const weight = (separationRadius - distance) / (distance * separationRadius);
        separateX -= ndx * weight;
        separateZ -= ndz * weight;
      }
      neighborCount += 1;
    }
    if (neighborCount > 0) {
      const recoveryScale = fish.state === 'recover' ? 1.35 : 1;
      ax += separateX * 5.4 * recoveryScale;
      az += separateZ * 5.4 * recoveryScale;
      ax += (alignmentX / neighborCount - fish.vx) * 0.62;
      az += (alignmentZ / neighborCount - fish.vz) * 0.62;
      ax += (cohesionX / neighborCount - fish.x) * (fish.state === 'recover' ? 0.24 : 0.16);
      az += (cohesionZ / neighborCount - fish.z) * (fish.state === 'recover' ? 0.24 : 0.16);
    }

  }
  for (const obstacle of obstacles) {
    const ox = fish.x - obstacle.x;
    const oz = fish.z - obstacle.z;
    const distance = Math.hypot(ox, oz);
    const safeRadius = (obstacle.radius ?? 0) + 1.4;
    if (distance > 0.001 && distance < safeRadius) {
      const strength = (safeRadius - distance) / safeRadius;
      ax += ox / distance * strength * 16;
      az += oz / distance * strength * 16;
    }
  }
  if (Math.abs(fish.x) > bounds.x) ax += -Math.sign(fish.x) * 8;
  if (Math.abs(fish.z) > bounds.z) az += -Math.sign(fish.z) * 8;
  [ax, ay, az] = limit(ax, ay, az, MAX_FORCE * (threat ? 1.8 : 1));
  fish.vx = moveToward(fish.vx, fish.vx + ax * safeDt, MAX_SPEED * safeDt);
  fish.vy = moveToward(fish.vy, fish.vy + ay * safeDt, MAX_SPEED * safeDt);
  fish.vz = moveToward(fish.vz, fish.vz + az * safeDt, MAX_SPEED * safeDt);
  [fish.vx, fish.vy, fish.vz] = limit(fish.vx, fish.vy, fish.vz, MAX_SPEED * (threat ? 1.25 : 0.72));
  fish.x += fish.vx * safeDt;
  fish.y = Math.max(-4.5, Math.min(-0.45, fish.y + fish.vy * safeDt));
  fish.z += fish.vz * safeDt;
  return fish;
}

function moveToward(current, target, maxDelta) {
  if (Math.abs(target - current) <= maxDelta) return target;
  return current + Math.sign(target - current) * maxDelta;
}

export { MAX_SPEED };
