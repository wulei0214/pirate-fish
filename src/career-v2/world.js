import { CLASSIC_ISLANDS, islandsWithField } from '../game/world-data.js';
import { ISLAND_SHORE, getDockBarrier, getIslandOutlineRadius } from '../game/scene-art.js';

// 船首沿 +Z 为北，+X 为东；与俯视相机的固定方位无关。
export const bearing = (from, to) => Math.atan2(to.x - from.x, to.z - from.z);
export const degrees = radians => (radians * 180 / Math.PI % 360 + 360) % 360;
export const directions = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
export const compassPoint = angle => directions[Math.round(angle / 45) % 8];

const placement = [
  ['home', -22, 17, Math.PI / 2],
  ['coral', 376, 151, -Math.PI / 2],
  ['rock', 770, -674, -Math.PI / 2],
  ['sand', -1677, 308, Math.PI / 2],
];
export const WORLD_BOUNDS = Object.freeze({ minX: -2000, maxX: 2000, minZ: -2000, maxZ: 2000 });

const islands = placement.map(([id, x, z, angle], i) => {
  const original = CLASSIC_ISLANDS[i];
  const radius = original.radius * 2;
  const seed = i + 3;
  const direction = { x: Math.sin(angle), z: Math.cos(angle) };
  const bearing = (Math.atan2(direction.z, direction.x) + 2 * Math.PI) % (2 * Math.PI);
  const beach = getIslandOutlineRadius(radius * ISLAND_SHORE.shoreBeach, seed, bearing, original.type);
  const dock = Object.freeze({ x: direction.x * (beach + 1), z: direction.z * (beach + 1), angle });
  const berth = Object.freeze({
    x: x + dock.x + direction.x * 9 - direction.z * 3.2,
    z: z + dock.z + direction.z * 9 + direction.x * 3.2,
    heading: angle,
  });
  const layout = original.layout ? Object.freeze({ ...original.layout, dock }) : undefined;
  const harbor = { id, name: original.name, type: original.type, color: original.color, x, z, radius, seed, dock, berth, layout };
  return Object.freeze({ ...harbor, dockBarrier: Object.freeze(getDockBarrier(harbor, dock)) });
});

// 航线点直接登记世界坐标；海图不因发现而改动坐标，种子只决定各鱼点鱼种。
const siteRows = {
  coral: [
    ['fish', 58, 56], ['reef', 92, 39], ['float', 128, 58], ['fish', 160, 104],
    ['wreck', 212, 75], ['reef', 253, 128], ['fish', 300, 131],
  ],
  rock: [
    ['reef', 111, -63], ['fish', 198, -137], ['float', 288, -270], ['birds', 395, -316],
    ['wreck', 484, -396], ['fish', 584, -495], ['reef', 681, -569],
  ],
  sand: [
    ['reef', -166, 48], ['fish', -330, 66], ['float', -512, 103], ['birds', -695, 135],
    ['wreck', -876, 169], ['fish', -1055, 202], ['reef', -1237, 239], ['birds', -1418, 269], ['fish', -1586, 293],
  ],
};

const routes = Object.freeze(islands.slice(1).map(({ id }) => Object.freeze({
  from: 'home', to: id, sites: Object.freeze(siteRows[id].map(([kind, x, z], i) => Object.freeze({
    id: `${id}-${kind}-${i + 1}`, kind, x, z, discovery: kind === 'reef' || kind === 'wreck' || kind === 'float',
  }))),
})));
const field = Object.freeze({ ...WORLD_BOUNDS, segmentsX: 160, segmentsZ: 160 });
export const WORLD = Object.freeze({
  id: 'career-v2', field, islands: Object.freeze(islandsWithField(islands, field)), routes,
  sites: Object.freeze(routes.flatMap(route => route.sites)),
  harborRoute: Object.freeze({ waypoints: Object.freeze([]), buoys: Object.freeze([]) }),
});

export function insideWorld({ x, z }) {
  return x >= WORLD_BOUNDS.minX && x <= WORLD_BOUNDS.maxX && z >= WORLD_BOUNDS.minZ && z <= WORLD_BOUNDS.maxZ;
}

export function shoreOutline(island, dx, dz) {
  const angle = (Math.atan2(dz, dx) + 2 * Math.PI) % (2 * Math.PI);
  return getIslandOutlineRadius(island.radius * ISLAND_SHORE.shoreOuter, island.seed, angle, island.type) + .4;
}

export function isShoreHazard({ x, z }) {
  return islands.some(island => {
    const dx = x - island.x, dz = z - island.z;
    return dx * dx + dz * dz <= shoreOutline(island, dx, dz) ** 2;
  });
}

// 点落在岸线禁入圈里时，返回把它推出来的单位法向与压入深度（供操船做滑动碰撞用）。
export function shorePush({ x, z }) {
  let push = null;
  for (const island of islands) {
    const dx = x - island.x, dz = z - island.z, dist = Math.hypot(dx, dz);
    const depth = shoreOutline(island, dx, dz) - dist;
    if (depth > 0 && (!push || depth > push.depth)) push = { nx: dx / (dist || 1), nz: dz / (dist || 1), depth };
  }
  return push;
}
