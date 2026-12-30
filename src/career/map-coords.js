// 远洋生涯在地图 MAP_A 上的唯一坐标来源：港口、航道、渔场、边界与碰撞体全部由地图数据派生。
// 纯 JS，不依赖 Three.js 或 DOM，便于模拟器与单元测试直接引用。
import { CONFIG, REGIONS } from './config.js';
import { OCEAN_DOCK_LAYOUT } from './config/navigation.js';
import { MAP_A } from '../game/world-data.js';
import { ISLAND_SHORE, PORT_LAYOUT, getDockBarrier } from '../game/scene-art.js';
import { offshorePort } from '../game/offshore-config.js';

const point = ({ x, z }) => Object.freeze({ x, z });
const homeIsland = MAP_A.islands.find(island => island.type === 'port');
const oceanIsland = MAP_A.islands.find(island => island.type === 'rock');
export const OCEAN_PORT_DOCK = Object.freeze({ island: oceanIsland, dock: OCEAN_DOCK_LAYOUT });
const portDocks = Object.freeze({ home: { island: homeIsland, dock: PORT_LAYOUT.dock }, ocean: OCEAN_PORT_DOCK });
const berths = Object.freeze(Object.fromEntries(Object.entries(portDocks).map(([region, { island, dock }]) => [
  region, Object.freeze(offshorePort(island, dock)),
])));
export const berthFor = region => berths[region];
export const BERTH = point(berths.home);
export const BERTH_HEADING = berths.home.heading;
const gate = MAP_A.harborRoute.waypoints.at(-1);
export const GATE = point({ x: gate[0], z: gate[1] });

export function headingFromTo(from, to) {
  return Math.atan2(to.x - from.x, to.z - from.z);
}

export const GATE_HEADING_TO_PORT = headingFromTo(GATE, BERTH);
export const GATE_HEADING_TO_SEA = headingFromTo(BERTH, GATE);

// 两海区渔场与 MAP_A 六个鱼群点的对应：母港用银湾、海草床，远洋用珊瑚外坡、岩脊背风湾。
const GROUND_IDS = Object.freeze({
  home: Object.freeze({ coast: 'silver-bay', shelf: 'seagrass-bed' }),
  ocean: Object.freeze({ shoal: 'coral-slope', trench: 'rock-lee-bay' }),
});

function mapGround(id) {
  const ground = MAP_A.grounds.find(item => item.id === id);
  if (!ground) throw new RangeError(`MAP_A 缺少渔场：${id}`);
  return point(ground);
}

export const REGION_GROUNDS = Object.freeze(Object.fromEntries(Object.entries(GROUND_IDS).map(([region, grounds]) => [
  region,
  Object.freeze(Object.fromEntries(Object.entries(grounds).map(([key, id]) => [key, mapGround(id)]))),
])));

export function groundsFor(region) {
  return REGIONS[region].grounds.map(id => REGION_GROUNDS[region][id]);
}

export const GROUNDS_AT = Object.freeze(groundsFor('home'));
export const FISH_CENTERS = Object.freeze(MAP_A.grounds.map(({ x, z }) => Object.freeze([x, z])));

export function navigationBounds(config = CONFIG, region) {
  const margin = config.navigationMargin;
  const { field } = MAP_A;
  return Object.freeze({
    minX: region === 'ocean' ? GATE.x : field.minX + margin,
    maxX: region === 'home' ? GATE.x : field.maxX - margin,
    minZ: field.minZ + margin,
    maxZ: field.maxZ - margin,
  });
}

export const NAV_BOUNDS = navigationBounds();

// 岛屿碰撞只覆盖陆地核心（岸线内圈），避免浅滩/岸坡误伤近岸航线与围网回旋。
export function islandObstacles(config = CONFIG) {
  const clearance = config.islandClearance;
  return Object.freeze(MAP_A.islands.map(island => Object.freeze({
    id: island.name,
    x: island.x,
    z: island.z,
    radius: island.radius * ISLAND_SHORE.shoreInner + clearance,
  })));
}

export const ISLAND_OBSTACLES = islandObstacles();

export function dockBarriers(config = CONFIG) {
  const clearance = config.dockClearance;
  return Object.freeze(Object.values(portDocks).map(({ island, dock }) => {
    const barrier = getDockBarrier(island, dock);
    return Object.freeze({ ...barrier, radius: barrier.halfWidth + clearance });
  }));
}

export const DOCK_BARRIERS = dockBarriers();
