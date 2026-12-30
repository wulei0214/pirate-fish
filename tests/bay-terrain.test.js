import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  HERD_BAY,
  HERD_HOLD_DURATION,
  HERD_SUCCESS_RATIO,
  HERD_TARGET_SCHOOL,
  countFishInBay,
  createHerdState,
  herdBayBoundary,
  herdBayContains,
  herdBayNorm,
  startHerd,
  stepHerd,
} from '../src/game/gameplay.js';
import {
  SEABED_EDGE_MARGIN,
  SEABED_FIELD,
  seabedEdgeBlend,
  seabedHeightAt,
  shoreDistanceAt,
} from '../src/game/seabed-field.js';
import { ISLANDS } from '../src/game/scene.js';
import { BOAT_COLLISION_MARGIN, START_POSITION } from '../src/game/boat.js';
import { HARBOR_ROUTE, getIslandCollisionRadius } from '../src/game/scene-art.js';
import { FISH_SCHOOL_CENTERS, FISH_SEABED_CLEARANCE, createFishSystem, fishDisplayY } from '../src/game/fish-school.js';
import { groundHeightAt } from '../src/game/island-terrain.js';
import { createHerdBayGeometry } from '../src/game/gameplay-ui.js';

test('活动地图浅湾用于赶鱼判定，不误记旧图浅湾', () => {
  const bay = { x: -37, z: 29, rx: 8.5, rz: 3.6, rotation: Math.PI / 3 };
  const state = createHerdState();
  startHerd(state);
  const fish = [{ x: bay.x, z: bay.z }];
  assert.equal(countFishInBay(fish, bay), 1);
  assert.equal(countFishInBay(fish), 0);
  assert.ok(stepHerd(state, HERD_HOLD_DURATION, { fish, bay }).some(event => event.type === 'herd-success'));
});

// 在浅湾椭圆内做网格采样（世界坐标）。
function baySamples(bay = HERD_BAY, step = 0.1) {
  const cos = Math.cos(bay.rotation);
  const sin = Math.sin(bay.rotation);
  const samples = [];
  for (let u = -1; u <= 1.0001; u += step) {
    for (let v = -1; v <= 1.0001; v += step) {
      if (u * u + v * v > 1) continue;
      const lx = u * bay.rx;
      const lz = v * bay.rz;
      samples.push({ x: bay.x + lx * cos - lz * sin, z: bay.z + lx * sin + lz * cos, u, v });
    }
  }
  return samples;
}

test('herd bay sits inside the seabed field on the real shallow shelf instead of deep water', () => {
  // 旧位置 (-50,43) 半径 7：中心在 -3.5 深海，圆环北缘 z=50 超出 SEABED_FIELD（maxZ 45），边缘还落在 6u 压深带里。
  assert.ok(seabedHeightAt(-50, 43, ISLANDS) <= -3.4, 'the old bay centre was deep water');
  assert.ok(seabedEdgeBlend(-50, 43) < 0.5, 'the old bay sat inside the boundary compression zone');
  assert.ok(43 + 7 > SEABED_FIELD.maxZ, 'the old bay ring overflowed the heightfield');

  const { x, z } = HERD_BAY;
  const samples = baySamples();
  assert.ok(samples.length > 300, 'dense grid sample');
  let minHeight = Infinity;
  let maxHeight = -Infinity;
  let minShore = Infinity;
  let minEdge = Infinity;
  let depthSum = 0;
  for (const { x: sx, z: sz } of samples) {
    const height = seabedHeightAt(sx, sz, ISLANDS);
    const shore = shoreDistanceAt(sx, sz, ISLANDS);
    const edge = Math.min(sx - SEABED_FIELD.minX, SEABED_FIELD.maxX - sx, sz - SEABED_FIELD.minZ, SEABED_FIELD.maxZ - sz);
    minHeight = Math.min(minHeight, height);
    maxHeight = Math.max(maxHeight, height);
    minShore = Math.min(minShore, shore);
    minEdge = Math.min(minEdge, edge);
    depthSum += -height;
  }
  // 1) 整个区域都在 SEABED_FIELD 有效范围内，且离边界 ≥ 6u（不会落入边缘压深带）
  assert.ok(minEdge >= SEABED_EDGE_MARGIN, `bay must stay inside the heightfield with a 6u margin, got ${minEdge}`);
  for (const { x: sx, z: sz } of samples) assert.ok(seabedEdgeBlend(sx, sz) >= 0.999, `edge blend compresses (${sx},${sz})`);
  // 2) 区域在真实水域中（不是岛/沙滩）：离最近 ring3 岸线至少 1.2u
  assert.ok(minShore >= 1.2, `bay must be in water, nearest shore ${minShore}`);
  // 3) 区域海床属于浅水台地（depth ≤ 2.6 = shoreDistanceAt ≤ 9 的浅水带），而不是 -3.5 深海 / d>9 的开阔水域
  assert.ok(minHeight >= -2.6 - 1e-6, `bay floor too deep: ${minHeight}`);
  assert.ok(maxHeight <= -0.85, `bay floor too shallow for fish: ${maxHeight}`);
  const meanDepth = depthSum / samples.length;
  assert.ok(meanDepth <= 2.1, `mean bay depth should be shallow, got ${meanDepth.toFixed(2)}`);
  assert.ok(meanDepth >= 1.2, `mean bay depth should still hold fish, got ${meanDepth.toFixed(2)}`);
  for (const { x: sx, z: sz } of samples) {
    const shore = shoreDistanceAt(sx, sz, ISLANDS);
    assert.ok(shore <= 9.05, `bay point (${sx},${sz}) leaves the shallow shelf: shoreDistance ${shore}`);
    const height = seabedHeightAt(sx, sz, ISLANDS);
    assert.ok(height >= -2.6 - 1e-6 && height <= -0.6, `bay point (${sx},${sz}) height ${height}`);
  }
  // 4) 中心确实在浅水（深度 1.5 左右），不是深水
  const centerHeight = seabedHeightAt(x, z, ISLANDS);
  assert.ok(centerHeight >= -2.2 && centerHeight <= -1.0, `bay centre height ${centerHeight}`);
});

test('the displayed bay geometry, herding containment and visible area share one ellipse definition', () => {
  // 网格：中心 + 边界环，aRadial 0→1
  const geometry = createHerdBayGeometry(HERD_BAY, 72);
  const position = geometry.getAttribute('position');
  const radial = geometry.getAttribute('aRadial');
  assert.equal(position.count, 73);
  assert.equal(radial.getX(0), 0);
  assert.ok(geometry.index.count / 3 === 72, 'fan of 72 triangles');
  // 边界顶点：相对浅湾中心的椭圆归一化坐标 = 1，且判定为「在区域内」
  for (let i = 1; i < position.count; i += 1) {
    const lx = position.getX(i);
    const lz = position.getZ(i);
    const wx = HERD_BAY.x + lx;
    const wz = HERD_BAY.z + lz;
    assert.ok(Math.abs(herdBayNorm(wx, wz) - 1) < 1e-6, `geometry boundary vertex ${i} must lie on the herd ellipse`);
    assert.equal(radial.getX(i), 1);
    assert.equal(herdBayContains(wx, wz), true, 'boundary counts as inside (≤ 1)');
    // 边界外侧 2% 不在区域内，内侧 2% 在区域内
    const nx = lx * 1.02;
    const nz = lz * 1.02;
    assert.equal(herdBayContains(HERD_BAY.x + nx, HERD_BAY.z + nz), false, '2% outside the displayed rim must be outside the capture area');
    const ix = lx * 0.98;
    const iz = lz * 0.98;
    assert.equal(herdBayContains(HERD_BAY.x + ix, HERD_BAY.z + iz), true);
  }
  // 与 herdBayBoundary() 一致（显示与判定同一份边界）
  const boundary = herdBayBoundary(HERD_BAY, 72);
  for (let i = 0; i < 72; i += 1) {
    const px = position.getX(1 + i);
    const pz = position.getZ(1 + i);
    assert.ok(Math.abs(px - (boundary[i].x - HERD_BAY.x)) < 1e-5);
    assert.ok(Math.abs(pz - (boundary[i].z - HERD_BAY.z)) < 1e-5);
    assert.ok(Math.abs(herdBayNorm(boundary[i].x, boundary[i].z) - 1) < 1e-6);
  }
  // 判定函数：中心、长轴/短轴、内部、外部
  const cos = Math.cos(HERD_BAY.rotation);
  const sin = Math.sin(HERD_BAY.rotation);
  const at = (u, v) => ({ x: HERD_BAY.x + (u * HERD_BAY.rx) * cos - (v * HERD_BAY.rz) * sin, z: HERD_BAY.z + (u * HERD_BAY.rx) * sin + (v * HERD_BAY.rz) * cos });
  assert.equal(herdBayContains(HERD_BAY.x, HERD_BAY.z), true);
  assert.equal(herdBayContains(at(0.99, 0).x, at(0.99, 0).z), true);
  assert.equal(herdBayContains(at(0, 0.99).x, at(0, 0.99).z), true);
  assert.equal(herdBayContains(at(0.8, 0.8).x, at(0.8, 0.8).z), false, '0.8,0.8 → norm 1.28 outside');
  assert.equal(herdBayContains(at(1.001, 0).x, at(1.001, 0).z), false);
  // 鱼群计数与 stepHerd 使用同一判定
  const insideFish = [at(0, 0), at(0.9, 0), at(0, 0.9), at(0.5, 0.5), at(-0.9, 0.1), at(0.2, -0.9), at(-0.5, -0.5)];
  const outsideFish = [at(1.05, 0), at(0, 1.05), at(0.8, 0.8)];
  assert.equal(insideFish.every(fish => herdBayContains(fish.x, fish.z)), true);
  assert.equal(outsideFish.every(fish => !herdBayContains(fish.x, fish.z)), true);
  const fish = [...insideFish, ...outsideFish];
  assert.equal(countFishInBay(fish), 7);
  // 7/10 正好 70%：保持 1 秒成功，和圆/椭圆判定一致
  const state = createHerdState();
  startHerd(state);
  let events = [];
  for (let i = 0; i < 60; i += 1) events.push(...stepHerd(state, 1 / 60, { fish }));
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'herd-success');
  assert.equal(events[0].inside, 7);
  assert.equal(events[0].total, 10);
  assert.ok(Math.abs(events[0].elapsed - 1) < 1e-6);
  assert.equal(HERD_HOLD_DURATION, 1);
  assert.equal(HERD_SUCCESS_RATIO, 0.7);
  assert.equal(HERD_TARGET_SCHOOL, 0);
  geometry.dispose();
});

test('the new bay keeps clear of the harbor route, buoys, spawn and island collisions', () => {
  const samples = baySamples(HERD_BAY, 0.2);
  // 航道（折线）与浮标
  let minRoute = Infinity;
  for (const { x, z } of samples) {
    for (let i = 0; i < HARBOR_ROUTE.waypoints.length - 1; i += 1) {
      const [ax, az] = HARBOR_ROUTE.waypoints[i];
      const [bx, bz] = HARBOR_ROUTE.waypoints[i + 1];
      const dx = bx - ax;
      const dz = bz - az;
      const lengthSq = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / lengthSq));
      minRoute = Math.min(minRoute, Math.hypot(x - (ax + dx * t), z - (az + dz * t)));
    }
    for (const buoy of HARBOR_ROUTE.buoys) minRoute = Math.min(minRoute, Math.hypot(x - buoy.x, z - buoy.z));
  }
  assert.ok(minRoute > 3.4, `bay must stay outside the harbor route clearance, got ${minRoute}`);
  // 出生点不在浅湾内，且离浅湾有足够距离（不会一开局就触发成功）
  assert.equal(herdBayContains(START_POSITION.x, START_POSITION.z), false);
  let spawnDistance = Infinity;
  for (const { x, z } of samples) spawnDistance = Math.min(spawnDistance, Math.hypot(x - START_POSITION.x, z - START_POSITION.z));
  assert.ok(spawnDistance > 6, `spawn should stay clear of the bay, got ${spawnDistance}`);
  // 岛屿碰撞：浅湾整圈都在各岛碰撞圈（含船体碰撞余量）之外 → 船可以贴着推鱼而不会被岛挡住
  for (const island of ISLANDS) {
    let nearest = Infinity;
    for (const { x, z } of samples) nearest = Math.min(nearest, Math.hypot(x - island.x, z - island.z));
    const clearance = getIslandCollisionRadius(island.radius) + BOAT_COLLISION_MARGIN;
    assert.ok(nearest > clearance, `${island.name} collision circle (${clearance.toFixed(2)}) must stay outside the bay, nearest ${nearest.toFixed(2)}`);
  }
  // 碰撞半径公式本身不变（0.84R）
  assert.equal(getIslandCollisionRadius(16), 13.44);
  assert.equal(getIslandCollisionRadius(12), 10.08);
  assert.equal(getIslandCollisionRadius(14), 11.76);
});

test('fish logic and rendered positions both stay above the local seabed inside the shallow bay', async () => {
  const world = new THREE.Scene();
  const obstacles = ISLANDS.map((island, index) => ({
    x: island.x,
    z: island.z,
    radius: getIslandCollisionRadius(island.radius),
    outline: null,
    seed: index,
  }));
  const system = await createFishSystem({
    world,
    quality: { name: 'high', fishPerSchool: 8 },
    obstacles,
    islands: ISLANDS,
    rng: () => 0.42,
  });
  // 在 0 号鱼群中心踩住 10 秒：鱼群惊散；硬约束必须把逻辑 y 也限制在海床净空之上。
  const boat = { x: FISH_SCHOOL_CENTERS[0][0], z: FISH_SCHOOL_CENTERS[0][1], heading: 0, speed: 0 };
  for (let i = 0; i < 600; i += 1) system.update(1 / 60, boat, i / 60);
  for (const fish of system.units) {
    const ground = groundHeightAt(fish.x, fish.z, ISLANDS);
    assert.ok(ground <= -0.45 - FISH_SEABED_CLEARANCE + 1e-6, `fish ${fish.seed} entered too-shallow water/land at (${fish.x},${fish.z})`);
    assert.ok(fish.y >= ground + FISH_SEABED_CLEARANCE - 1e-6, `logical y ${fish.y} penetrates seabed ${ground}`);
    assert.ok(fish.y <= -0.45 + 1e-6, `logical y ${fish.y} floats above the water surface`);
    assert.ok(Math.abs(fishDisplayY(fish, ISLANDS) - fish.y) < 1e-9, 'rendered height must agree with legal logical y');
    const display = fishDisplayY(fish, ISLANDS);
    assert.ok(display >= Math.min(-0.45, groundHeightAt(fish.x, fish.z, ISLANDS) + FISH_SEABED_CLEARANCE) - 1e-6, 'rendered fish stay above the local seabed');
    assert.ok(display <= -0.45 + 1e-6, 'rendered fish stay underwater');
  }
  // 逻辑 y 与渲染 y 一致：未贴地时保持原始高度
  const sampleFish = { x: -60, z: 30, y: -1.2 };
  assert.equal(fishDisplayY(sampleFish, ISLANDS), -1.2);
  // 浅湾里任意点的海床 + 净空都低于水面，鱼群在浅湾内可被看到
  for (const { x, z } of baySamples(HERD_BAY, 0.3)) {
    const floor = Math.min(-0.45, seabedHeightAt(x, z, ISLANDS) + FISH_SEABED_CLEARANCE);
    assert.ok(floor > seabedHeightAt(x, z, ISLANDS) + 0.3, `shallow bay floor at (${x.toFixed(1)},${z.toFixed(1)}) must leave clearance above the seabed`);
    assert.ok(floor <= -0.45 + 1e-6);
  }
  assert.ok(FISH_SEABED_CLEARANCE >= 0.3);
});
