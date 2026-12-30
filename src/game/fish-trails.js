import { BOAT_LENGTH } from './boat.js';
import { createCodexState, OBSERVE_MAX_SPEED, OBSERVE_RADIUS, observationProgress, speciesForSchool, stepObservation } from './gameplay.js';

// 按鱼群而非鱼种定位，港口和北礁的两群银光鱼不能互相代替。
export const TRAILS = {
  coast: {
    name: '港湾晨巡',
    hour: 9.5,
    firstSchoolSeed: 9, // 三档都能在出生点静观，不必冲向群心。
    stops: [0, 1, 3],
    // 从主港南面进水道，第三站沿最后一枚浮标的东侧北上。
    transit: [[], [{ x: -1, z: 36 }, { x: 3, z: 20 }], [{ x: 6.1, z: 10.4 }, { x: 6, z: 3 }]],
  },
  offshore: {
    name: '外礁追光',
    hour: 17.5,
    firstSchoolSeed: 7,
    stops: [5, 2, 4],
    // 先绕过珊瑚环礁南岸，回程从环礁和岩脊岛之间穿过。
    transit: [[{ x: 32, z: 35 }, { x: 37, z: 23 }], [{ x: 34, z: 1 }, { x: 16, z: 0 }], [{ x: 3, z: -4 }]],
  },
};

export function createTrail(id, { inVoyage = false } = {}) {
  const classic = TRAILS[id];
  const route = inVoyage ? { ...classic, transit: classic.stops.map(() => []) } : classic;
  return { id, route, inVoyage, observation: createCodexState(), stamps: [], startled: false, elapsed: 0, guiding: !inVoyage, navigationIndex: 0 };
}

function currentSchool(trail, schools) {
  const id = trail.route.stops[trail.stamps.length];
  return id == null ? null : schools.find(school => school.id === id);
}

// 自动寻踪只把船带到鱼群外侧的观察距离，避免直冲群心触发惊散。
export function trailApproachPoint(boat, school, radius = 8.5) {
  const dx = Number(school?.x) - Number(boat?.x);
  const dz = Number(school?.z) - Number(boat?.z);
  const distance = Math.hypot(dx, dz);
  const safeRadius = Number.isFinite(radius) && radius > 0 ? radius : 8.5;
  if (!Number.isFinite(distance)) return null;
  if (distance < 1e-6) {
    const heading = boat.heading ?? 0;
    return { x: school.x + Math.sin(heading) * safeRadius, z: school.z + Math.cos(heading) * safeRadius };
  }
  return { x: school.x - (dx / distance) * safeRadius, z: school.z - (dz / distance) * safeRadius };
}

// 只在到达转向点或鱼群漂出观察距离后选取新目标，不能每帧重置靠停控制器。
export function trailPilotTarget(trail, boat, schools) {
  const school = currentSchool(trail, schools);
  if (trail.inVoyage || !trail.guiding || !school) return null;
  const via = trail.route.transit[trail.stamps.length];
  const distance = Math.hypot(boat.x - school.x, boat.z - school.z);
  // 玩家可能手动抄近路，已到观察圈时不要再折返沿途航点。
  if (trail.navigationIndex < via.length && distance <= OBSERVE_RADIUS) trail.navigationIndex = via.length + 1;
  if (trail.navigationIndex < via.length) return via[trail.navigationIndex];
  if (trail.navigationIndex > via.length && distance >= 7 && distance <= OBSERVE_RADIUS) return null;
  return trailApproachPoint(boat, school);
}

export function stepTrail(trail, dt, boat, schools, wallDt = dt) {
  const step = Number.isFinite(dt) && dt > 0 ? dt : 0;
  if (step <= 0 || trail.stamps.length >= trail.route.stops.length) return null;
  // 成绩用实际游玩时间；观察仍用受限的物理步长，卡帧不能直接盖章。
  trail.elapsed += Number.isFinite(wallDt) && wallDt >= 0 ? wallDt : step;
  const school = currentSchool(trail, schools);
  if (!school) return null;
  // 手动驾驶掠过半个船长内的转向点就算通过；自动领航仍由靠停控制器推进，不能重复跳点。
  if (!trail.guiding && boat) {
    const via = trail.route.transit[trail.stamps.length];
    if (Math.hypot(boat.x - school.x, boat.z - school.z) <= OBSERVE_RADIUS) trail.navigationIndex = via.length + 1;
    for (let i = trail.navigationIndex; i < via.length; i++) {
      if (Math.hypot(boat.x - via[i].x, boat.z - via[i].z) <= BOAT_LENGTH / 2) trail.navigationIndex = i + 1;
    }
  }
  if (school.flee || school.alert) trail.startled = true;
  const [event] = stepObservation(trail.observation, step, { boat, schools: [school] });
  if (!event) return null;
  const quiet = !trail.startled;
  trail.stamps.push(quiet);
  trail.startled = false;
  trail.guiding = false;
  trail.navigationIndex = 0;
  return { ...event, quiet, complete: trail.stamps.length === trail.route.stops.length };
}

const bearings = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
export function trailGuide(trail, boat, schools) {
  const school = currentSchool(trail, schools);
  if (!school) return null;
  const dx = school.x - boat.x, dz = school.z - boat.z;
  const distance = Math.hypot(dx, dz);
  const direction = bearings[(Math.round(Math.atan2(dx, -dz) * 4 / Math.PI) + 8) % 8];
  const progress = observationProgress(trail.observation);
  let hint = trail.inVoyage ? '向目标鱼群航行，靠近后减速观察' : '靠近至 8–10 格，松开油门';
  if (school.alert || school.flee) hint = '退开一点，等鱼群平静';
  else if (distance <= OBSERVE_RADIUS && boat.speed > OBSERVE_MAX_SPEED) hint = '松开油门，让船慢下来';
  else if (distance <= OBSERVE_RADIUS) hint = `静观中 · ${Math.floor(progress * 100)}%`;
  else if (trail.guiding) hint = '沿虚线领航，可手动接管';
  return { school, name: speciesForSchool(school.id).name, distance, direction, hint, progress };
}

const keyFor = id => `haidao.trail.v1.${id}`;

export function readTrailBest(id, storage) {
  try {
    const { quiet, time } = JSON.parse((storage ?? globalThis.localStorage).getItem(keyFor(id)));
    if (!Number.isInteger(quiet) || quiet < 0 || quiet > TRAILS[id].stops.length || !Number.isFinite(time) || time <= 0) return null;
    return { quiet, time };
  } catch { return null; }
}

// 速度与静海印分开记录，不要求玩家为了刷时间牺牲观察质量。
export function saveTrailBest(trail, storage) {
  if (trail.stamps.length !== trail.route.stops.length || !Number.isFinite(trail.elapsed) || trail.elapsed <= 0) return false;
  const previous = readTrailBest(trail.id, storage);
  const quiet = Math.max(previous?.quiet ?? 0, trail.stamps.filter(Boolean).length);
  const time = Math.min(previous?.time ?? Infinity, trail.elapsed);
  try {
    (storage ?? globalThis.localStorage).setItem(keyFor(trail.id), JSON.stringify({ quiet, time }));
    return true;
  } catch { return false; }
}
