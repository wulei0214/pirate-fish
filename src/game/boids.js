const MAX_SPEED = 5.6;
const MAX_FORCE = 8;
const RECOVER_PANIC = 0.62;
const SCHOOL_PANIC = 0.12;
const RECOVER_BASE_TIME = 1.3;

function seedUnit(seed, salt) {
  const value = Math.sin(seed * 12.9898 + salt * 78.233) * 43758.5453;
  return value - Math.floor(value);
}

// 每个个体按种子错峰：警觉 0.08–0.30 s、离开威胁后保持 1.2–1.8 s、重聚 2–3 s。
export function fishReactionDelay(seed) {
  return 0.08 + seedUnit(seed, 1) * 0.22;
}

export function fishHoldDuration(seed) {
  return 1.2 + seedUnit(seed, 2) * 0.6;
}

export function fishRegroupDuration(seed) {
  return 2 + seedUnit(seed, 3) * 1;
}

export function createFish({ x, y = -1.2, z, homeX = x, homeZ = z, seed = 1 }) {
  return {
    x, y, z, homeX, homeZ, vx: Math.sin(seed * 11.7) * 0.2, vy: 0, vz: Math.cos(seed * 7.3) * 0.2,
    seed, phase: seed * 1.9, state: 'school', panic: 0, age: 0, recoverTime: 0, schoolId: 0,
    alertTime: 0, fleeHold: 0, regroupTime: 0,
  };
}

function limit(x, y, z, max) {
  const length = Math.hypot(x, y, z);
  if (length <= max || length === 0) return [x, y, z];
  const scale = max / length;
  return [x * scale, y * scale, z * scale];
}

export function stepFish(fish, {
  dt, boat, threatRadius, schoolCenter, bounds, neighbors = [], obstacles = [], separationRadius = 2.2,
  reactionDelay = 0, holdDuration = 0, regroupDuration = 0, regroupRadius = 2.5, lateralSpread = 0,
  activity = 1,
}) {
  const safeDt = Math.min(dt, 0.05);
  fish.age += safeDt;
  const dx = fish.x - boat.x;
  const dz = fish.z - boat.z;
  const threatDistance = Math.hypot(dx, dz);
  const threat = threatDistance < threatRadius;
  if (threat) {
    // 五阶段：巡游 school → 警觉 alert（错峰 reactionDelay）→ 惊散 flee。
    if (reactionDelay > 0 && (fish.state === 'school' || fish.state === 'alert')) {
      if (fish.state !== 'alert') {
        fish.state = 'alert';
        fish.alertTime = 0;
      }
      fish.alertTime += safeDt;
      if (fish.alertTime >= reactionDelay) {
        fish.state = 'flee';
        fish.alertTime = 0;
      }
    } else {
      fish.state = 'flee';
    }
    if (fish.state === 'flee') {
      fish.recoverTime = 0;
      fish.fleeHold = 0;
      fish.panic = Math.min(1, fish.panic + safeDt * 3.2);
    }
  } else {
    fish.panic = Math.max(0, fish.panic - safeDt * 0.55);
    if (fish.state === 'alert') {
      // 还没炸开威胁就离开了，回到巡游。
      fish.state = 'school';
      fish.alertTime = 0;
    } else if (fish.state === 'flee') {
      fish.fleeHold += safeDt;
      if (fish.panic <= RECOVER_PANIC && (holdDuration <= 0 || fish.fleeHold >= holdDuration)) {
        fish.state = 'recover';
        fish.recoverTime = 0;
      }
    } else if (fish.state === 'recover') {
      fish.recoverTime += safeDt;
      if (fish.panic <= SCHOOL_PANIC && fish.recoverTime >= RECOVER_BASE_TIME) {
        if (regroupDuration > 0) {
          const homeDistance = Math.hypot(fish.homeX - fish.x, fish.homeZ - fish.z);
          if (homeDistance <= regroupRadius) {
            fish.state = 'regroup';
            fish.regroupTime = 0;
          }
        } else {
          fish.state = 'school';
        }
      }
    } else if (fish.state === 'regroup') {
      fish.regroupTime += safeDt;
      if (fish.regroupTime >= regroupDuration) fish.state = 'school';
    }
  }

  const activityScale = !threat && fish.state === 'school' && Number.isFinite(activity) && activity > 0 ? activity : 1;
  let ax = 0;
  let ay = Math.sin(fish.age * 1.4 + fish.phase) * 0.15;
  let az = 0;
  if (threat) {
    const inv = 1 / Math.max(threatDistance, 0.15);
    // 警觉阶段只轻微转头加速；惊散阶段才是满力逃散。
    const urgency = fish.state === 'flee' ? 1 : 0.35;
    ax += dx * inv * (12 + fish.panic * 20) * urgency;
    az += dz * inv * (12 + fish.panic * 20) * urgency;
    ay += Math.sin(fish.phase) * 1.2 * fish.panic;
    if (fish.state === 'flee' && lateralSpread > 0) {
      // 径向远离 + 按个体在船头左右侧的切向分量，形成向两侧炸开的帘状散开。
      const heading = Number.isFinite(boat.heading) ? boat.heading : 0;
      const rightX = Math.cos(heading);
      const rightZ = -Math.sin(heading);
      let side = Math.sign(dx * rightX + dz * rightZ);
      if (side === 0) side = Math.sin(fish.seed * 3.7) >= 0 ? 1 : -1;
      const lateral = lateralSpread * (4 + fish.panic * 8);
      ax += rightX * side * lateral;
      az += rightZ * side * lateral;
    }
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
    // 保持期内不回家、不向群心靠拢，只靠水阻减速滑开，让散开的队形停留一会儿。
    const holding = fish.state === 'flee' && holdDuration > 0;
    const homeDx = fish.homeX - fish.x;
    const homeDz = fish.homeZ - fish.z;
    if (holding) {
      ax -= fish.vx * 0.8;
      az -= fish.vz * 0.8;
    } else {
      ax += homeDx * 0.75 + (schoolCenter.x - fish.x) * 0.18;
      az += homeDz * 0.75 + (schoolCenter.z - fish.z) * 0.18;
    }
    if (!holding) {
      ax += Math.sin(fish.age * 0.7 + fish.phase) * 0.9 * activityScale;
      az += Math.cos(fish.age * 0.53 + fish.phase) * 0.9 * activityScale;
    }

    let separateX = 0;
    let separateZ = 0;
    let alignmentX = 0;
    let alignmentZ = 0;
    let cohesionX = 0;
    let cohesionZ = 0;
    let neighborCount = 0;
    const settling = fish.state === 'recover' || fish.state === 'regroup';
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
    if (holding) {
      ax += separateX * 5.4;
      az += separateZ * 5.4;
    } else if (neighborCount > 0) {
      const recoveryScale = settling ? 1.35 : 1;
      ax += separateX * 5.4 * recoveryScale;
      az += separateZ * 5.4 * recoveryScale;
      ax += (alignmentX / neighborCount - fish.vx) * 0.62;
      az += (alignmentZ / neighborCount - fish.vz) * 0.62;
      ax += (cohesionX / neighborCount - fish.x) * (settling ? 0.24 : 0.16);
      az += (cohesionZ / neighborCount - fish.z) * (settling ? 0.24 : 0.16);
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
  [fish.vx, fish.vy, fish.vz] = limit(fish.vx, fish.vy, fish.vz, MAX_SPEED * (threat ? 1.25 : 0.72 * activityScale));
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
