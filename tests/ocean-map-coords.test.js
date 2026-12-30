import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG } from '../src/career/config.js';
import { GATE, GATE_HEADING_TO_PORT, GATE_HEADING_TO_SEA, moveHelm } from '../src/career/helm.js';
import {
  BERTH, BERTH_HEADING, DOCK_BARRIERS, FISH_CENTERS, GROUNDS_AT, ISLAND_OBSTACLES, NAV_BOUNDS,
  REGION_GROUNDS, berthFor, groundsFor, headingFromTo,
} from '../src/career/map-coords.js';
import { MAP_A } from '../src/game/world-data.js';
import { groundHeightAt } from '../src/game/island-terrain.js';

const close = (a, b, epsilon = 1e-9) => assert.ok(Math.abs(a - b) < epsilon, `${a} != ${b}`);

test('靠泊点、航道口与朝向由 MAP_A 和码头布局派生', () => {
  close(BERTH.x, -3.6);
  close(BERTH.z, 20.1);
  close(BERTH_HEADING, Math.PI / 2);
  assert.deepEqual({ ...GATE }, { x: 10, z: 10.2 });
  close(GATE_HEADING_TO_PORT, headingFromTo(GATE, BERTH));
  close(GATE_HEADING_TO_SEA, headingFromTo(BERTH, GATE));
  assert.ok(GATE_HEADING_TO_PORT < 0 && GATE_HEADING_TO_SEA > 0);
});

test('两海区渔场映射到对应 MAP_A 鱼群点，保留 GROUNDS_AT 兼容导出', () => {
  assert.deepEqual(GROUNDS_AT.map(point => ({ ...point })), [{ x: -48, z: 39 }, { x: -82, z: 58 }]);
  assert.deepEqual(groundsFor('home').map(point => ({ ...point })), [{ x: -48, z: 39 }, { x: -82, z: 58 }]);
  assert.deepEqual(groundsFor('ocean').map(point => ({ ...point })), [{ x: 75, z: 62 }, { x: 33, z: -68 }]);
  assert.deepEqual(Object.keys(REGION_GROUNDS.home), ['coast', 'shelf']);
  assert.deepEqual(Object.keys(REGION_GROUNDS.ocean), ['shoal', 'trench']);
  assert.deepEqual(FISH_CENTERS.map(([x, z]) => ({ x, z })), MAP_A.grounds.map(({ x, z }) => ({ x, z })));
});

test('两个港各有可航行的靠泊点和码头碰撞区，不共享同一锚点', () => {
  const home = berthFor('home');
  const ocean = berthFor('ocean');
  close(home.x, BERTH.x);
  close(home.z, BERTH.z);
  assert.ok(Math.hypot(home.x - ocean.x, home.z - ocean.z) > 2 * CONFIG.dockReach);
  assert.ok(ocean.x > 40 && ocean.x < 55 && ocean.z < -50, '远洋港应位于旧岩脊岛西岸');
  assert.ok(groundHeightAt(ocean.x, ocean.z, MAP_A.islands) < -1);
  assert.ok(ocean.x >= NAV_BOUNDS.minX && ocean.x <= NAV_BOUNDS.maxX);
  assert.ok(ocean.z >= NAV_BOUNDS.minZ && ocean.z <= NAV_BOUNDS.maxZ);
  assert.ok(ISLAND_OBSTACLES.every(island => Math.hypot(ocean.x - island.x, ocean.z - island.z) > island.radius));
  assert.ok(DOCK_BARRIERS.some(dock => Math.hypot(ocean.x - dock.bx, ocean.z - dock.bz) < CONFIG.dockReach));
});

test('直接操舵无法越过海区边界，完成跨区后才可到另一侧', () => {
  const controls = { steer: 0, throttle: 1, brake: false };
  const home = { ...GATE, heading: Math.PI / 2, speed: 0 };
  const ocean = { ...GATE, heading: -Math.PI / 2, speed: 0 };
  for (let frame = 0; frame < 60; frame++) {
    close(moveHelm(home, controls, 1 / 60, 'engine', 'fair', CONFIG, 'home'), 0);
    moveHelm(ocean, controls, 1 / 60, 'engine', 'fair', CONFIG, 'ocean');
  }
  close(home.x, GATE.x);
  close(ocean.x, GATE.x);
  const crossed = { ...GATE, heading: Math.PI / 2, speed: 0 };
  assert.ok(moveHelm(crossed, controls, 1 / 60, 'engine', 'fair', CONFIG, 'ocean') > 0);
  assert.ok(crossed.x > GATE.x);
});

test('导航边界与岛屿、栈桥碰撞体全部落在 MAP_A 数据内', () => {
  assert.deepEqual({ ...NAV_BOUNDS }, { minX: -124, maxX: 94, minZ: -89, maxZ: 69 });
  for (const point of [BERTH, GATE, ...groundsFor('home'), ...groundsFor('ocean')]) {
    assert.ok(point.x >= NAV_BOUNDS.minX && point.x <= NAV_BOUNDS.maxX);
    assert.ok(point.z >= NAV_BOUNDS.minZ && point.z <= NAV_BOUNDS.maxZ);
  }
  for (const obstacle of ISLAND_OBSTACLES) {
    assert.ok(obstacle.radius > 0 && obstacle.radius < MAP_A.islands.find(island => island.name === obstacle.id).radius);
    for (const point of [BERTH, ...groundsFor('home'), ...groundsFor('ocean')]) {
      assert.ok(Math.hypot(point.x - obstacle.x, point.z - obstacle.z) > obstacle.radius, `${obstacle.id} 不应覆盖 ${point.x},${point.z}`);
    }
  }
  assert.equal(DOCK_BARRIERS.length, 2);
  assert.ok(DOCK_BARRIERS.every(dock => dock.radius > dock.halfWidth));
  assert.ok(CONFIG.islandClearance > 0 && CONFIG.dockClearance > 0 && CONFIG.navigationMargin > 0);
});
