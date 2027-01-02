import { BOAT_BEAM, BOAT_LENGTH } from '../game/boat.js';
import { insideWorld, shorePush, WORLD, WORLD_BOUNDS } from './world.js';
import { createIslandOutline, ISLAND_SHORE } from '../game/scene-art.js';

export const HOUR_SECONDS = 30;
export const HELM = Object.freeze({
  speeds: [4, 7, 8], bareSail: [0, 2, 4], engineSpeed: 7, reverseSpeed: 2.5,
  engineFuel: 2.25, sailFuel: .9, lowGear: .6, stopLength: 3 * BOAT_LENGTH,
  acceleration: 1.7, cruiseAcceleration: 3.4, idleDeceleration: .75, turnRate: .8, propWash: .14,
  obstacleAhead: 60, obstacleSide: 6, reefRadius: 1.9,
});
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const turnAngle = a => Math.atan2(Math.sin(a), Math.cos(a));
const approach = (x, target, change) => x + clamp(target - x, -change, change);
const reefs = WORLD.sites.filter(s => s.kind === 'reef').map(s => ({ ...s, radius: HELM.reefRadius }));
const HULL_POINTS = [-BOAT_LENGTH / 2, 0, BOAT_LENGTH / 2];
// 撞障后切向位移至少占本步位移的这一比例，才按「贴着障碍滑过去」处理；更小的按正面顶住、停船处理。
const SLIDE_MIN = .12;
// 沿实际岸线和码头取样，避免把凹岸、泊位当成岛心圆；仅在定向且接近岛时检测。
const shores = WORLD.islands.map(i => {
  const points = createIslandOutline(i.radius * ISLAND_SHORE.shoreOuter, i.seed, 512, i.type)
    .map(p => ({ x: i.x + p.x, z: i.z + p.z, radius: .4 }));
  const d = i.dockBarrier;
  for (let k = 0; k <= 64; k++) points.push({ x: d.ax + (d.bx-d.ax)*k/64, z: d.az + (d.bz-d.az)*k/64, radius: d.halfWidth + .4 });
  return { island: i, points };
});

export function shiftGear(gear, direction) { return clamp(gear + Math.sign(direction), -1, 2); }

export function driveFor(boat, { windFrom = 0 } = {}) {
  const angle = Math.abs(turnAngle(windFrom - boat.heading));
  const band = angle < Math.PI / 4 - 1e-12 ? 0 : angle <= Math.PI / 2 + 1e-12 ? 1 : 2;
  if (boat.gear <= 0 || boat.fuel <= 0) {
    if (boat.gear === -1 && boat.fuel > 0) return { speed: -HELM.reverseSpeed, fuelRate: HELM.engineFuel };
    return { speed: boat.sail ? HELM.bareSail[band] : 0, fuelRate: 0 };
  }
  return { speed: (boat.sail ? HELM.speeds[band] + (boat.sailBonus ?? 0) : HELM.engineSpeed) * (boat.gear === 1 ? HELM.lowGear : 1),
    fuelRate: boat.sail ? HELM.sailFuel : HELM.engineFuel };
}

function obstacleAhead(boat, hazards) {
  const sin = Math.sin(boat.heading), cos = Math.cos(boat.heading);
  const width = HELM.obstacleSide + BOAT_BEAM / 2;
  const intersects = ({ x, z, radius = 0 }) => {
    const dx = x - boat.x, dz = z - boat.z;
    const ahead = dx * sin + dz * cos - BOAT_LENGTH / 2, side = dx * cos - dz * sin;
    const du = Math.max(0, -ahead, ahead - HELM.obstacleAhead), dv = Math.max(0, Math.abs(side) - width);
    return du * du + dv * dv <= radius * radius + 1e-12;
  };
  if (hazards) return hazards.some(intersects);
  const reach = BOAT_LENGTH / 2 + HELM.obstacleAhead;
  const x = boat.x + reach * sin, z = boat.z + reach * cos;
  if (x + width*Math.abs(cos) >= WORLD_BOUNDS.maxX || x - width*Math.abs(cos) <= WORLD_BOUNDS.minX
    || z + width*Math.abs(sin) >= WORLD_BOUNDS.maxZ || z - width*Math.abs(sin) <= WORLD_BOUNDS.minZ) return true;
  return reefs.some(intersects) || shores.some(({island, points}) =>
    Math.hypot(island.x-boat.x,island.z-boat.z) < reach + width + 2*island.radius && points.some(intersects));
}

// 船身取艏、中、艉三点。某点压在障碍里时，返回把它推出来的单位法向与压入深度；没压到则返回 null。
function pointPush(p) {
  let worst = null;
  const mark = (nx, nz, depth) => { if (depth > 0 && (!worst || depth > worst.depth)) worst = { nx, nz, depth }; };
  if (!insideWorld(p)) {
    const margins = [p.x - WORLD_BOUNDS.minX, WORLD_BOUNDS.maxX - p.x, p.z - WORLD_BOUNDS.minZ, WORLD_BOUNDS.maxZ - p.z];
    const i = margins.indexOf(Math.min(...margins));
    mark([1, -1, 0, 0][i], [0, 0, 1, -1][i], -margins[i]);
  }
  const shore = shorePush(p);
  if (shore) mark(shore.nx, shore.nz, shore.depth);
  for (const { dockBarrier: d } of WORLD.islands) {
    const vx = d.bx - d.ax, vz = d.bz - d.az;
    const t = clamp(((p.x - d.ax) * vx + (p.z - d.az) * vz) / (vx * vx + vz * vz), 0, 1);
    const cx = d.ax + vx * t, cz = d.az + vz * t, dist = Math.hypot(p.x - cx, p.z - cz), limit = d.halfWidth + .4;
    if (dist <= limit) mark(dist > 1e-9 ? (p.x - cx) / dist : 0, dist > 1e-9 ? (p.z - cz) / dist : 1, limit - dist);
  }
  for (const reef of reefs) {
    const dist = Math.hypot(p.x - reef.x, p.z - reef.z), limit = reef.radius + BOAT_BEAM / 2;
    if (dist < limit) mark((p.x - reef.x) / (dist || 1), (p.z - reef.z) / (dist || 1), limit - dist);
  }
  return worst;
}

export function touchesWorld(boat) {
  return HULL_POINTS.some(offset => pointPush({
    x: boat.x + offset * Math.sin(boat.heading), z: boat.z + offset * Math.cos(boat.heading) }) !== null);
}

// 撞障后的滑动：从候选位置出发，反复把压得最深的船身点沿法向推出障碍，去掉指向障碍的那部分位移，
// 留下沿着障碍边缘的切向位移。推几轮仍压着障碍就返回 null（这时按正面顶住处理）。
function slideAlong(boat, rounds = 5) {
  let x = boat.x, z = boat.z;
  for (let round = 0; round < rounds; round++) {
    let worst = null;
    for (const offset of HULL_POINTS) {
      const push = pointPush({ x: x + offset * Math.sin(boat.heading), z: z + offset * Math.cos(boat.heading) });
      if (push && (!worst || push.depth > worst.depth)) worst = push;
    }
    if (!worst) return { x, z };
    x += worst.nx * (worst.depth + 1e-6);
    z += worst.nz * (worst.depth + 1e-6);
  }
  return touchesWorld({ x, z, heading: boat.heading }) ? null : { x, z };
}

export function stepHelm(boat, { rudder = 0, boost = false } = {}, env = {}, dt, { hazards } = {}) {
  if (!(dt > 0) || !Number.isFinite(dt)) return boat;
  const { speed: target, fuelRate } = driveFor(boat, env);
  const powered = fuelRate > 0 ? boat.fuel * HOUR_SECONDS / fuelRate : dt;
  if (powered < dt) {
    const first = stepPhase(boat, rudder, env, powered, hazards, target, fuelRate, boost);
    const exhausted = { ...first, fuel: 0 };
    const { speed } = driveFor(exhausted, env);
    const last = stepPhase(exhausted, rudder, env, dt - powered, hazards, speed, 0);
    return { ...last, actualSpeed: Math.hypot(last.x - boat.x, last.z - boat.z) / dt,
      hit: first.hit || last.hit, pilotReleased: first.pilotReleased || last.pilotReleased };
  }
  return stepPhase(boat, rudder, env, dt, hazards, target, fuelRate, boost);
}

function stepPhase(boat, rudder, env, dt, hazards, target, fuelRate, boost = false) {
  const accelerating = boost && boat.gear === 2 && fuelRate > 0 && !boat.contact && boat.speed >= 0 && boat.speed < target;
  const rate = boat.speed > 0 && target < 0 ? 7 ** 2 / (2 * HELM.stopLength) : accelerating ? HELM.cruiseAcceleration : HELM.acceleration;
  const speed = approach(boat.speed, target, (target === 0 ? HELM.idleDeceleration : rate) * dt);
  const pilot = boat.pilot != null && (rudder !== 0 || obstacleAhead(boat, hazards)) ? null : boat.pilot;
  const meanSpeed = (boat.speed + speed) / 2;
  const load = boat.holdKg > 0 ? clamp(boat.cargoKg / boat.holdKg, 0, 1) : 0;
  const steer = pilot != null ? clamp(turnAngle(pilot - boat.heading) * 2, -1, 1) : clamp(rudder, -1, 1);
  const authority = clamp(Math.abs(meanSpeed) / 3, target > 0 && fuelRate ? HELM.propWash : 0, 1) * (1 - .33 * load);
  const reverse = meanSpeed < 0;
  const turn = pilot != null ? steer * HELM.turnRate : steer * HELM.turnRate * (reverse ? -.35 : 1) - (reverse ? .04 : 0);
  const heading = turnAngle(boat.heading + turn * authority * dt);
  const midpoint = boat.heading + turnAngle(heading - boat.heading) / 2, pivot = BOAT_LENGTH / 6;
  const x = boat.x + Math.sin(midpoint) * meanSpeed * dt + (env.flowX ?? 0) * dt + pivot * (Math.sin(boat.heading) - Math.sin(heading));
  const z = boat.z + Math.cos(midpoint) * meanSpeed * dt + (env.flowZ ?? 0) * dt + pivot * (Math.cos(boat.heading) - Math.cos(heading));
  const next = { ...boat, x, z, heading, speed, pilot,
    fuel: Math.max(0, boat.fuel - fuelRate * dt / HOUR_SECONDS), actualSpeed: Math.hypot(x - boat.x, z - boat.z) / dt,
    pilotReleased: boat.pilot != null && pilot == null };
  if (!touchesWorld(next)) return { ...next, contact: false, contactSeconds: (boat.contactSeconds ?? 2) + dt, hit: false };
  const time = (boat.contactSeconds ?? 2);
  const damaging = next.actualSpeed > 3 && !boat.contact && time >= 2;
  const condition = damaging ? Math.max(0, boat.condition - clamp(5 + (next.actualSpeed - 3) * 2, 5, 15) * (boat.damageFactor ?? 1)) : boat.condition;
  // 撞障分两种结果：还留有切向位移的，沿障碍边缘滑过去（船况仍按撞击规则只扣一次）；
  // 正面顶住、推完几乎没动的，按原来的停住处理：船速清零，位置与艏向不动，等玩家倒车或打舵走开。
  const slid = slideAlong(next);
  const moved = slid ? Math.hypot(slid.x - boat.x, slid.z - boat.z) : 0;
  // 推进方向与推出方向相同，说明正在离障。起步时海流可能抵消位移，仍要让船速积累到足以克服海流。
  const separating = slid && meanSpeed * ((slid.x - x) * Math.sin(midpoint) + (slid.z - z) * Math.cos(midpoint)) > 0;
  if (slid && (separating || moved > Math.abs(meanSpeed) * dt * SLIDE_MIN)) {
    return { ...next, x: slid.x, z: slid.z, actualSpeed: moved / dt, contact: true, hit: damaging,
      contactSeconds: damaging ? 0 : time + dt, condition };
  }
  return { ...next, x: boat.x, z: boat.z, heading: boat.heading, actualSpeed: 0, speed: 0, contact: true,
    contactSeconds: damaging ? 0 : time + dt, condition, hit: damaging };
}
