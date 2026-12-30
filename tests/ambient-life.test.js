import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as THREE from 'three';
import {
  AMBIENT_SEED,
  GULL_COUNT,
  GULL_SHADOW_COUNT,
  TURTLE_COUNT,
  AMBIENT_FISH_COUNT,
  GULL_SPEED,
  GULL_MIN_HEIGHT,
  GULL_MAX_HEIGHT,
  GULL_FLAP_SPEED,
  GULL_ROUTES,
  GULL_ASSIGNMENTS,
  SHADOW_WATER_Y,
  SHADOW_GROUND_OFFSET,
  SHADOW_MATERIAL_OPACITY,
  SHADOW_ALPHA_MIN,
  SHADOW_ALPHA_MAX,
  SHADOW_BASE_SCALE,
  SHADOW_ASPECT,
  TURTLE_SPEED,
  TURTLE_CLEARANCE,
  TURTLE_BOB_AMPLITUDE,
  TURTLE_FIN_SPEED,
  TURTLE_FIN_LIFT,
  TURTLE_FIN_STROKE,
  TURTLE_SHORE_MIN,
  TURTLE_SHORE_MAX,
  TURTLE_MIN_RADIUS,
  TURTLE_MAX_RADIUS,
  TURTLE_ISLAND_TYPES,
  AMBIENT_FISH_SITES,
  AMBIENT_FISH_COLORS,
  AMBIENT_FISH_MIN_SHORE,
  AMBIENT_FISH_MIN_SPEED,
  AMBIENT_FISH_MAX_SPEED,
  AMBIENT_FISH_MIN_Y,
  AMBIENT_FISH_SEABED_CLEARANCE,
  AMBIENT_FISH_MIN_SCHOOL_DISTANCE,
  createAmbientLife,
  createGullGeometry,
  createTurtleGeometry,
  createGullShadowGeometry,
  createGullMaterial,
  createTurtleMaterial,
  createGullShadowMaterial,
  gullShadowYAt,
  gullShadowSizeAt,
  gullShadowAlphaAt,
  validateTurtleRoute,
  selectTurtleBeds,
  isAmbientFishSiteValid,
  triangleCountOf,
  mulberry32,
  turtleFinOffset,
} from '../src/game/ambient-life.js';
import { ISLANDS } from '../src/game/scene.js';
import { PORT_LAYOUT, ISLAND_LAYOUTS } from '../src/game/scene-art.js';
import { planReef, harborRouteDistance } from '../src/game/reef.js';
import { SEABED_FIELD, shoreDistanceAt, seabedHeightAt } from '../src/game/seabed-field.js';
import { groundHeightAt } from '../src/game/island-terrain.js';
import { createFishSystem, FISH_SCHOOL_CENTERS } from '../src/game/fish-school.js';
import { START_POSITION } from '../src/game/boat.js';

const DT = 1 / 60;
const FISH_QUALITY = { name: 'high', fishPerSchool: 4 };
const LAYOUTS = {
  port: PORT_LAYOUT,
  coral: ISLAND_LAYOUTS.coral,
  rock: ISLAND_LAYOUTS.rock,
  sand: ISLAND_LAYOUTS.sand,
};
const REEF_PLAN = planReef(ISLANDS, LAYOUTS);
// 真实 reef.plan 选出的两条海龟路线草床（见 T2）：珊瑚环礁 grass-6、棕榈沙洲 grass-14。
const EXPECTED_CORAL_BED = 'grass-6';
const EXPECTED_SAND_BED = 'grass-14';

let sharedFish = null;
async function getSharedFish() {
  if (!sharedFish) {
    const world = new THREE.Scene();
    const system = await createFishSystem({ world, quality: FISH_QUALITY, obstacles: [] });
    sharedFish = { world, system };
  }
  return sharedFish;
}

async function makeAmbient({ seed = AMBIENT_SEED, world = new THREE.Scene(), reefPlan = REEF_PLAN, fish = null } = {}) {
  const fishSystem = fish ?? (await getSharedFish()).system;
  const ambient = createAmbientLife({
    world,
    islands: ISLANDS,
    reefPlan,
    fishSources: fishSystem.instancers,
    seed,
  });
  return { ambient, world, fishSystem };
}

function findMesh(world, name) {
  let found = null;
  world.traverse(object => { if (object.name === name) found = object; });
  return found;
}

function instancedMeshes(world) {
  const list = [];
  world.traverse(object => { if (object.isInstancedMesh) list.push(object); });
  return list;
}

function stateSnapshot(ambient) {
  return JSON.parse(JSON.stringify(ambient.getState()));
}

function matrixSnapshot(ambient) {
  const out = {};
  for (const [key, mesh] of Object.entries(ambient.meshes)) {
    out[key] = mesh ? Array.from(mesh.instanceMatrix.array) : null;
  }
  return out;
}

function angleDelta(a, b) {
  let delta = a - b;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}

function computedBed(plan, bedId) {
  const points = plan.grassBeds.filter(plant => plant.bedId === bedId);
  const centerX = points.reduce((sum, plant) => sum + plant.x, 0) / points.length;
  const centerZ = points.reduce((sum, plant) => sum + plant.z, 0) / points.length;
  const radiusMax = Math.max(...points.map(plant => Math.hypot(plant.x - centerX, plant.z - centerZ)));
  return { points, centerX, centerZ, radiusMax };
}

function nearestIsland(x, z) {
  let nearest = null;
  let nearestDistance = Infinity;
  for (const island of ISLANDS) {
    const distance = Math.hypot(x - island.x, z - island.z);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearest = island;
    }
  }
  return nearest;
}

// ===========================================================================
// 海鸥（11）
// ===========================================================================

test('G1 海鸥：5 只 / 3 条闭环路线 / 单一 InstancedMesh', async () => {
  const { ambient, world } = await makeAmbient();
  const stats = ambient.getStats();
  assert.equal(stats.gullCount, 5);
  assert.equal(stats.gullMeshCount, 1);
  assert.equal(GULL_COUNT, 5);
  const state = ambient.getState();
  assert.equal(state.gulls.length, 5);
  assert.equal(state.routes.length, 3);
  assert.equal(GULL_ROUTES.length, 3);
  // 三条路线中心/半径：沙洲(-56,14) rx8/rz16、主港岛(-22,17) r9.5、珊瑚-岩脊(22,-1) rx16/rz28。
  assert.equal(GULL_ROUTES[0].cx, -56);
  assert.equal(GULL_ROUTES[0].cz, 14);
  assert.equal(GULL_ROUTES[0].rx, 8);
  assert.equal(GULL_ROUTES[0].rz, 16);
  assert.equal(GULL_ROUTES[1].cx, -22);
  assert.equal(GULL_ROUTES[1].cz, 17);
  assert.equal(GULL_ROUTES[1].rx, 9.5);
  assert.equal(GULL_ROUTES[1].rz, 9.5);
  assert.equal(GULL_ROUTES[2].cx, 22);
  assert.equal(GULL_ROUTES[2].cz, -1);
  assert.equal(GULL_ROUTES[2].rx, 16);
  assert.equal(GULL_ROUTES[2].rz, 28);
  // 珊瑚-岩脊大环的椭圆内部同时包住珊瑚环礁与岩脊岛。
  for (const island of ISLANDS.filter(item => item.type === 'coral' || item.type === 'rock')) {
    const dx = (island.x - GULL_ROUTES[2].cx) / GULL_ROUTES[2].rx;
    const dz = (island.z - GULL_ROUTES[2].cz) / GULL_ROUTES[2].rz;
    assert.ok(dx * dx + dz * dz < 1, `${island.name} must sit inside the coral-rock loop`);
  }
  // 5 只分配到 3 条路线（2 / 1 / 2），每条路线至少 1 只。
  const counts = [0, 0, 0];
  for (const gull of state.gulls) counts[gull.route] += 1;
  assert.deepEqual(counts, [2, 1, 2]);
  assert.deepEqual(GULL_ASSIGNMENTS.map(item => item.route), [0, 0, 1, 2, 2]);
  // 只有 1 个海鸥 InstancedMesh，没有逐只 Mesh；世界中共 4 个环境生命实例网格。
  const gullMesh = findMesh(world, 'ambient-gulls');
  assert.ok(gullMesh && gullMesh.isInstancedMesh);
  assert.equal(gullMesh.count, 5);
  assert.equal(instancedMeshes(world).length, 4);
  let plainMeshes = 0;
  world.traverse(object => { if (object.isMesh && !object.isInstancedMesh) plainMeshes += 1; });
  assert.equal(plainMeshes, 0, 'no per-gull Mesh objects');
});

test('G2 海鸥几何：单一合并低模 BufferGeometry（≤120 三角）与翼部顶点属性', async () => {
  const { ambient } = await makeAmbient();
  const geometry = ambient.meshes.gulls.geometry;
  assert.ok(geometry.isBufferGeometry);
  assert.equal(geometry.index, null, 'merged geometry is non-indexed');
  const triangles = triangleCountOf(geometry);
  assert.ok(triangles > 0 && triangles <= 120, `gull triangles ${triangles} must stay low-poly`);
  assert.equal(geometry.userData.triangles, triangles);
  for (const name of ['position', 'color', 'wing', 'wingSide']) {
    assert.ok(geometry.getAttribute(name), `gull geometry needs ${name}`);
  }
  assert.equal(geometry.getAttribute('color').itemSize, 3);
  // 翼部顶点（wing=1）左右两侧都有；身体顶点 wing=0。
  const wing = geometry.getAttribute('wing');
  const wingSide = geometry.getAttribute('wingSide');
  let right = 0;
  let left = 0;
  let body = 0;
  for (let i = 0; i < wing.count; i += 1) {
    if (wing.getX(i) === 1) {
      if (wingSide.getX(i) === 1) right += 1;
      else if (wingSide.getX(i) === -1) left += 1;
    } else {
      body += 1;
    }
  }
  assert.ok(right > 0 && left > 0, 'both wings are marked with wingSide ±1');
  assert.ok(body > 0, 'body/head/beak/tail vertices are not wing vertices');
  const mesh = ambient.meshes.gulls;
  const material = mesh.material;
  assert.equal(material.isMeshBasicMaterial, true, '低模无光照，不新增灯光');
  assert.equal(material.vertexColors, true);
  assert.equal(material.side, THREE.DoubleSide);
  assert.equal(mesh.castShadow, false);
  assert.equal(mesh.receiveShadow, false);
  assert.equal(mesh.frustumCulled, false);
  // 每只海鸥一个相位：InstancedBufferAttribute('aFlapPhase')。
  const phaseAttribute = geometry.getAttribute('aFlapPhase');
  assert.ok(phaseAttribute && phaseAttribute.isInstancedBufferAttribute);
  assert.equal(phaseAttribute.count, 5);
  assert.equal(phaseAttribute.itemSize, 1);
  const state = ambient.getState();
  for (let i = 0; i < 5; i += 1) assert.ok(Math.abs(phaseAttribute.getX(i) - state.gulls[i].wingPhase) < 1e-5);
  assert.ok(new Set(Array.from(phaseAttribute.array)).size >= 4, 'gulls flap with different phases');
  // 程序几何导出函数与系统内几何三角数一致。
  const standalone = createGullGeometry();
  assert.equal(triangleCountOf(standalone), triangles);
  standalone.dispose();
});

test('G3 海鸥材质：共享 uTime + 拍翅 Shader（wing/wingSide/aFlapPhase）', async () => {
  const uTime = { value: 0 };
  const material = createGullMaterial(uTime);
  const shader = { uniforms: {}, vertexShader: 'void main() {\n#include <begin_vertex>\n}', fragmentShader: '' };
  material.onBeforeCompile(shader);
  assert.equal(shader.uniforms.uTime, uTime);
  assert.match(shader.vertexShader, /uniform float uTime;/);
  assert.match(shader.vertexShader, /attribute float wing;/);
  assert.match(shader.vertexShader, /attribute float wingSide;/);
  assert.match(shader.vertexShader, /attribute float aFlapPhase;/);
  assert.match(shader.vertexShader, /float gullPhase = uTime \* 5\.20 \+ aFlapPhase;/);
  assert.match(shader.vertexShader, /float gullFlap = sin\(gullPhase\);/);
  assert.match(shader.vertexShader, /transformed\.y \+= gullFlap \* wing \* gullPivot \* 0\.55;/);
  assert.match(shader.vertexShader, /transformed\.z \+= wing \* wingSide \* cos\(gullPhase\) \* gullPivot \* 0\.12;/);
  assert.match(shader.vertexShader, /max\(abs\(position\.x\) - 0\.12, 0\.0\)/);
  assert.equal(GULL_FLAP_SPEED, 5.2);
  assert.match(material.customProgramCacheKey(), /ambient-gull-flap/);
  material.dispose();

  const { ambient } = await makeAmbient();
  const mesh = ambient.meshes.gulls;
  const fake = { uniforms: {}, vertexShader: 'void main() {\n#include <begin_vertex>\n}', fragmentShader: '' };
  mesh.material.onBeforeCompile(fake);
  assert.equal(fake.uniforms.uTime, ambient.uTime);
  ambient.update(2.5, DT);
  assert.equal(ambient.uTime.value, 2.5, 'update advances the shared uniform by absolute time');
  const gullClock = ambient.getState().gulls[0];
  assert.ok(Math.abs(gullClock.flapPhase - (2.5 * GULL_FLAP_SPEED + gullClock.wingPhase)) < 1e-9, 'flapPhase is the live shader clock');
  ambient.update(4.25, DT);
  assert.equal(fake.uniforms.uTime.value, 4.25);
  // 拍翅只改顶点，不在 JS 里重建几何。
  const before = mesh.geometry.getAttribute('position').array.slice();
  ambient.update(5.5, DT);
  assert.deepEqual(mesh.geometry.getAttribute('position').array, before, 'flapping is a vertex shader effect only');
});

test('G4 海鸥路线：世界边界内、四岛上空覆盖、高度 6–10', async () => {
  const { ambient } = await makeAmbient();
  const state0 = ambient.getState();
  // 逐只沿完整闭环采样：位置在 SEABED_FIELD 内、高度 6–10、无 NaN。
  for (let i = 0; i < 5; i += 1) {
    const route = state0.routes[state0.gulls[i].route];
    const period = route.length / GULL_SPEED;
    for (let k = 0; k < 120; k += 1) {
      const t = (k / 120) * period;
      ambient.update(t, DT);
      const gull = ambient.getState().gulls[i];
      assert.ok(gull.x >= SEABED_FIELD.minX && gull.x <= SEABED_FIELD.maxX, `gull ${i} x inside field`);
      assert.ok(gull.z >= SEABED_FIELD.minZ && gull.z <= SEABED_FIELD.maxZ, `gull ${i} z inside field`);
      assert.ok(gull.y >= GULL_MIN_HEIGHT && gull.y <= GULL_MAX_HEIGHT, `gull ${i} altitude ${gull.y}`);
      assert.ok(Number.isFinite(gull.heading));
      const ground = groundHeightAt(gull.x, gull.z, ISLANDS);
      assert.ok(Number.isFinite(ground) && ground >= -3.6 && ground <= 0.15, `gull ${i} ground ${ground}`);
      assert.equal(gull.groundHeight, ground);
      assert.equal(gull.overWater, ground <= 0);
    }
  }
  // 路线级覆盖：主港环线明显在陆地上空（>0.1 占比 ≥15%），至少两条路线有岛面采样，四岛都被掠过。
  const landIslands = new Set();
  const routesWithHighGround = [];
  for (const route of state0.routes) {
    let overLand = 0;
    let overHigh = 0;
    const samples = 720;
    for (let k = 0; k < samples; k += 1) {
      const theta = (k / samples) * Math.PI * 2;
      const x = route.cx + Math.cos(theta) * route.rx;
      const z = route.cz + Math.sin(theta) * route.rz;
      const ground = groundHeightAt(x, z, ISLANDS);
      const shore = shoreDistanceAt(x, z, ISLANDS);
      assert.ok(Number.isFinite(ground) && ground <= 0.15, `route ${route.id} stays out of deep island interior (ground ${ground})`);
      assert.ok(shore >= -6.5, `route ${route.id} shore ${shore} is not too deep inside an island`);
      if (ground > 0) {
        overLand += 1;
        landIslands.add(nearestIsland(x, z).name);
      }
      if (ground > 0.1) overHigh += 1;
    }
    if (overHigh / samples >= 0.15) routesWithHighGround.push(route.id);
  }
  assert.ok(routesWithHighGround.includes('harbor'), `harbor loop must spend ≥15% of samples over ground >0.1, got ${routesWithHighGround}`);
  assert.ok(routesWithHighGround.length >= 2, `at least two routes should cross high ground, got ${routesWithHighGround}`);
  assert.deepEqual([...landIslands].sort(), ISLANDS.map(island => island.name).sort(), 'all four islands are flown over');
});

test('G5 海鸥速度：弧长参数化 ≈4 u/s，航向为路线切线', async () => {
  const { ambient } = await makeAmbient();
  ambient.update(0, DT);
  for (let i = 0; i < 5; i += 1) {
    for (let k = 0; k < 50; k += 1) {
      const t0 = k * 0.05 + 0.3;
      ambient.update(t0, DT);
      const a = ambient.getState().gulls[i];
      ambient.update(t0 + 0.05, DT);
      const b = ambient.getState().gulls[i];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const distance = Math.hypot(dx, dz);
      const speed = distance / 0.05;
      assert.ok(Math.abs(speed - GULL_SPEED) < 0.08, `gull ${i} horizontal speed ${speed}`);
      const vx = dx / distance;
      const vz = dz / distance;
      const dot = Math.sin(b.heading) * vx + Math.cos(b.heading) * vz;
      assert.ok(dot > 0.999, `gull ${i} heading follows the velocity tangent`);
    }
  }
});

test('G6 海鸥闭环与连续性：无瞬移、航向连续、周期回位', async () => {
  const { ambient } = await makeAmbient();
  const state0 = ambient.getState();
  for (let i = 0; i < 5; i += 1) {
    const route = state0.routes[state0.gulls[i].route];
    const period = route.length / GULL_SPEED;
    const t0 = 1.234;
    ambient.update(t0, DT);
    const a = ambient.getState().gulls[i];
    ambient.update(t0 + period, DT);
    const b = ambient.getState().gulls[i];
    assert.ok(Math.hypot(a.x - b.x, a.z - b.z) < 1e-6, `gull ${i} returns to the same point after one full loop`);
    assert.ok(Math.abs(angleDelta(a.heading, b.heading)) < 1e-6, `gull ${i} heading repeats after one loop`);
    // 跨越闭环接缝的窗口内逐帧检查：位置连续、航向连续。
    let prev = null;
    for (let k = 0; k <= 48; k += 1) {
      const t = period - 1.2 + k * 0.05;
      ambient.update(t, DT);
      const gull = ambient.getState().gulls[i];
      assert.ok(Number.isFinite(gull.x) && Number.isFinite(gull.z) && Number.isFinite(gull.heading));
      if (prev) {
        const step = Math.hypot(gull.x - prev.x, gull.z - prev.z);
        assert.ok(step <= GULL_SPEED * 0.05 * 1.06, `gull ${i} step ${step} jumps at the seam`);
        assert.ok(Math.abs(angleDelta(gull.heading, prev.heading)) < 0.05, `gull ${i} heading jumps at the seam`);
      }
      prev = gull;
    }
  }
});

test('G7 海鸥相位：5 只不同相位、同路线不同时重叠', async () => {
  const { ambient } = await makeAmbient();
  const state = ambient.getState();
  const phases = state.gulls.map(gull => gull.phaseOffset);
  assert.equal(new Set(phases.map(value => value.toFixed(6))).size, 5, 'five distinct phase offsets');
  // 同一路线的两只海鸥相位差始终 > 0.3 圈。
  for (const [a, b] of [[0, 1], [3, 4]]) {
    let diff = Math.abs(state.gulls[a].phaseOffset - state.gulls[b].phaseOffset);
    diff = Math.min(diff, 1 - diff);
    assert.ok(diff > 0.3, `same-route gulls ${a}/${b} phase gap ${diff}`);
    for (let k = 0; k < 120; k += 1) {
      ambient.update(k * 0.37, DT);
      const current = ambient.getState().gulls;
      let gap = Math.abs(current[a].phase - current[b].phase);
      gap = Math.min(gap, 1 - gap);
      assert.ok(gap > 0.3, `phase gap stays constant at t=${k * 0.37}`);
    }
  }
  // 任意两只海鸥、任意时刻都不同时完全重叠（三条路线彼此保持 ≥10u 安全距离；实测最小 16.58u）。
  for (let k = 0; k < 180; k += 1) {
    ambient.update(k * 0.53, DT);
    const gulls = ambient.getState().gulls;
    for (let i = 0; i < gulls.length; i += 1) {
      for (let j = i + 1; j < gulls.length; j += 1) {
        const distance = Math.hypot(gulls[i].x - gulls[j].x, gulls[i].z - gulls[j].z);
        assert.ok(distance > 10, `gulls ${i}/${j} too close at t=${k * 0.53}: ${distance}`);
      }
    }
  }
});

test('G8 海鸥种子：同 seed 同布局，不同 seed 不同', async () => {
  const a = await makeAmbient({ seed: 0x1234 });
  const b = await makeAmbient({ seed: 0x1234 });
  const c = await makeAmbient({ seed: 0x5678 });
  for (const item of [a, b, c]) item.ambient.update(1.5, DT);
  assert.deepEqual(stateSnapshot(a.ambient), stateSnapshot(b.ambient), 'same seed reproduces the same layout');
  assert.notDeepEqual(stateSnapshot(a.ambient), stateSnapshot(c.ambient), 'different seed changes the layout');
  const diff = a.ambient.getState().gulls.some((gull, index) => (
    gull.phaseOffset !== c.ambient.getState().gulls[index].phaseOffset
    || gull.wingPhase !== c.ambient.getState().gulls[index].wingPhase
    || gull.altitudeBase !== c.ambient.getState().gulls[index].altitudeBase
  ));
  assert.ok(diff, 'gull phases/altitudes depend on the seed');
  // 默认 seed 常量直接参与布局。
  assert.equal(a.ambient.getStats().seed, 0x1234);
});

test('G9 海鸥时间驱动：update(t) 结果只取决于 t，帧数/步长无关', async () => {
  const a = await makeAmbient({ seed: 0x2222 });
  const b = await makeAmbient({ seed: 0x2222 });
  const c = await makeAmbient({ seed: 0x2222 });
  // a 从 0 连续推进到 3.0；b 直接跳到 3.0；c 用不同 dt 跳到 3.0。
  for (let i = 1; i <= 180; i += 1) a.ambient.update(i / 60, DT);
  b.ambient.update(3.0, DT);
  c.ambient.update(3.0, 1 / 30);
  assert.deepEqual(stateSnapshot(a.ambient), stateSnapshot(b.ambient));
  assert.deepEqual(stateSnapshot(a.ambient), stateSnapshot(c.ambient));
  assert.deepEqual(matrixSnapshot(a.ambient), matrixSnapshot(b.ambient));
  assert.deepEqual(matrixSnapshot(a.ambient), matrixSnapshot(c.ambient));
  // 重复调用同一 t 不改变结果。
  const again = stateSnapshot(a.ambient);
  a.ambient.update(3.0, DT);
  assert.deepEqual(stateSnapshot(a.ambient), again);
});

test('G10 海鸥无逐帧重建：几何/材质/实例属性引用稳定，不新增对象', async () => {
  const { ambient, world } = await makeAmbient();
  const gullMesh = ambient.meshes.gulls;
  const refs = {
    geometry: gullMesh.geometry,
    material: gullMesh.material,
    matrix: gullMesh.instanceMatrix,
    matrixArray: gullMesh.instanceMatrix.array,
    positionAttribute: gullMesh.geometry.getAttribute('position'),
    colorAttribute: gullMesh.geometry.getAttribute('color'),
    wingAttribute: gullMesh.geometry.getAttribute('wing'),
    phaseAttribute: gullMesh.geometry.getAttribute('aFlapPhase'),
    children: world.children.length,
  };
  for (let k = 0; k < 300; k += 1) ambient.update(k * 0.17, DT);
  assert.equal(world.children.length, refs.children);
  assert.equal(gullMesh.geometry, refs.geometry);
  assert.equal(gullMesh.material, refs.material);
  assert.equal(gullMesh.instanceMatrix, refs.matrix);
  assert.equal(gullMesh.instanceMatrix.array, refs.matrixArray);
  assert.equal(gullMesh.geometry.getAttribute('position'), refs.positionAttribute);
  assert.equal(gullMesh.geometry.getAttribute('color'), refs.colorAttribute);
  assert.equal(gullMesh.geometry.getAttribute('wing'), refs.wingAttribute);
  assert.equal(gullMesh.geometry.getAttribute('aFlapPhase'), refs.phaseAttribute);
  assert.equal(gullMesh.count, 5);
  assert.equal(gullMesh.userData.aboveWater, true);
  assert.equal(ambient.getStats().aboveWater.gulls, true);
});

test('G11 海鸥路线：三条路线互不相交（最小距离 ≥10u）、不越 SEABED_FIELD、不穿岛内深部', async () => {
  const { ambient } = await makeAmbient();
  const state = ambient.getState();
  const points = state.routes.map(route => {
    const list = [];
    for (let k = 0; k < 720; k += 1) {
      const theta = (k / 720) * Math.PI * 2;
      list.push({
        x: route.cx + Math.cos(theta) * route.rx,
        z: route.cz + Math.sin(theta) * route.rz,
      });
    }
    return list;
  });
  for (let i = 0; i < 3; i += 1) {
    for (let j = i + 1; j < 3; j += 1) {
      let minDistance = Infinity;
      for (const a of points[i]) {
        for (const b of points[j]) {
          const distance = Math.hypot(a.x - b.x, a.z - b.z);
          if (distance < minDistance) minDistance = distance;
        }
      }
      assert.ok(minDistance >= 10, `routes ${i}/${j} min distance ${minDistance} must stay safe`);
    }
  }
  for (let r = 0; r < 3; r += 1) {
    const route = state.routes[r];
    for (const point of points[r]) {
      assert.ok(point.x >= SEABED_FIELD.minX && point.x <= SEABED_FIELD.maxX, `route ${route.id} x inside field`);
      assert.ok(point.z >= SEABED_FIELD.minZ && point.z <= SEABED_FIELD.maxZ, `route ${route.id} z inside field`);
      const shore = shoreDistanceAt(point.x, point.z, ISLANDS);
      const ground = groundHeightAt(point.x, point.z, ISLANDS);
      assert.ok(shore >= -6.5, `route ${route.id} stays out of deep island interior (shore ${shore})`);
      assert.ok(ground >= -3.6 && ground <= 0.15, `route ${route.id} ground ${ground}`);
    }
  }
});

// ===========================================================================
// 海鸥影子（7）
// ===========================================================================

test('S1 影子：第二个 InstancedMesh（5 实例、低模圆片、独立于海鸥网格）', async () => {
  const { ambient, world } = await makeAmbient();
  const gullMesh = findMesh(world, 'ambient-gulls');
  const shadowMesh = findMesh(world, 'ambient-gull-shadows');
  assert.ok(gullMesh && gullMesh.isInstancedMesh);
  assert.ok(shadowMesh && shadowMesh.isInstancedMesh);
  assert.notEqual(shadowMesh, gullMesh);
  assert.equal(shadowMesh.count, 5);
  assert.equal(GULL_SHADOW_COUNT, 5);
  assert.equal(ambient.getStats().gullShadowMeshCount, 1);
  assert.equal(ambient.getStats().gullShadowCount, 5);
  assert.ok(shadowMesh.geometry !== gullMesh.geometry, 'shadow uses its own low-poly geometry');
  assert.equal(triangleCountOf(shadowMesh.geometry), 8);
  assert.ok(shadowMesh.geometry.type === 'CircleGeometry' || shadowMesh.geometry.attributes.position.count === 24);
  assert.equal(shadowMesh.castShadow, false);
  assert.equal(shadowMesh.receiveShadow, false);
  assert.equal(shadowMesh.frustumCulled, false);
  assert.equal(instancedMeshes(world).length, 4);
  // 导出几何与系统内几何一致。
  const standalone = createGullShadowGeometry();
  assert.equal(triangleCountOf(standalone), 8);
  standalone.dispose();
});

test('S2 影子材质：低透明深青灰、transparent、depthWrite=false、不新增灯光', async () => {
  const { ambient, world } = await makeAmbient();
  const shadowMesh = ambient.meshes.gullShadows;
  const material = shadowMesh.material;
  assert.equal(material.isMeshBasicMaterial, true);
  assert.equal(material.transparent, true);
  assert.equal(material.depthWrite, false);
  assert.ok(material.opacity >= 0.14 && material.opacity <= 0.22, `shadow opacity ${material.opacity}`);
  assert.equal(material.opacity, SHADOW_MATERIAL_OPACITY);
  const hsl = { h: 0, s: 0, l: 0 };
  material.color.getHSL(hsl, THREE.SRGBColorSpace);
  assert.ok(hsl.l < 0.35, `shadow color must be deep teal-grey, got lightness ${hsl.l}`);
  assert.ok(hsl.s < 0.6, `shadow color must be low-contrast, got saturation ${hsl.s}`);
  assert.ok(hsl.h > 0.45 && hsl.h < 0.58, `shadow hue should be cyan/teal, got ${hsl.h}`);
  let lights = 0;
  world.traverse(object => { if (object.isLight) lights += 1; });
  assert.equal(lights, 0, 'no new lights are added');
  assert.equal(shadowMesh.renderOrder, 2);
});

test('S3 影子跟随海鸥 XZ 与朝向，aboveWater=true', async () => {
  const { ambient } = await makeAmbient();
  assert.equal(ambient.meshes.gullShadows.userData.aboveWater, true);
  assert.equal(ambient.getStats().aboveWater.gullShadows, true);
  let landSamples = 0;
  let waterSamples = 0;
  for (let k = 0; k < 140; k += 1) {
    ambient.update(k * 0.53, DT);
    const state = ambient.getState();
    for (let i = 0; i < 5; i += 1) {
      const gull = state.gulls[i];
      const shadow = state.gullShadows[i];
      assert.equal(shadow.x, gull.x);
      assert.equal(shadow.z, gull.z);
      assert.equal(shadow.heading, gull.heading);
      const expectedY = gullShadowYAt(gull.x, gull.z, ISLANDS);
      assert.ok(Math.abs(shadow.y - expectedY) < 1e-9, `shadow y ${shadow.y} vs ${expectedY}`);
      if (gull.groundHeight > 0) {
        assert.equal(gull.overWater, false, 'gull over island ground is not marked overWater');
        assert.ok(shadow.y > SHADOW_WATER_Y, 'island shadow floats at groundHeightAt + offset');
        assert.ok(Math.abs(shadow.y - (gull.groundHeight + SHADOW_GROUND_OFFSET)) < 1e-9);
        landSamples += 1;
      } else {
        assert.equal(gull.overWater, true, 'gull over water is marked overWater');
        assert.ok(Math.abs(shadow.y - SHADOW_WATER_Y) < 1e-9, 'water shadow stays at the water surface offset');
        waterSamples += 1;
      }
    }
  }
  assert.ok(landSamples > 0, 'island shadows are reachable on the corrected routes');
  assert.ok(waterSamples > 0, 'water shadows remain reachable too');
});

test('S4 影子高度：水面 0.03、岛面 groundHeightAt+0.03', async () => {
  assert.ok(SHADOW_WATER_Y >= 0.02 && SHADOW_WATER_Y <= 0.04);
  const island = ISLANDS[0];
  const ground = groundHeightAt(island.x, island.z, ISLANDS);
  assert.ok(ground > 0.05, 'island interior is above water');
  assert.ok(Math.abs(gullShadowYAt(island.x, island.z, ISLANDS) - (ground + SHADOW_GROUND_OFFSET)) < 1e-9);
  for (const [x, z] of [[0, 45], [-66, -24], [36, 34]]) {
    assert.ok(groundHeightAt(x, z, ISLANDS) < 0, `(${x}, ${z}) is over water`);
    assert.equal(gullShadowYAt(x, z, ISLANDS), SHADOW_WATER_Y);
  }
  // 路线上的真实陆地样本：影子 y 必须 = groundHeightAt + offset（高于水面值），不允许条件跳过。
  const { ambient } = await makeAmbient();
  let landSamples = 0;
  for (let k = 0; k < 200 && landSamples < 20; k += 1) {
    ambient.update(10 + k * 0.35, DT);
    for (const gull of ambient.getState().gulls) {
      if (!gull.overWater && gull.groundHeight > 0.05) {
        assert.ok(Math.abs(gullShadowYAt(gull.x, gull.z, ISLANDS) - (gull.groundHeight + SHADOW_GROUND_OFFSET)) < 1e-9);
        assert.ok(gullShadowYAt(gull.x, gull.z, ISLANDS) > SHADOW_WATER_Y);
        landSamples += 1;
      }
    }
  }
  assert.ok(landSamples >= 5, `gull routes must produce real land shadow samples, got ${landSamples}`);
});

test('S5 影子随高度变大变淡（尺寸与逐实例透明度）', async () => {
  assert.ok(gullShadowSizeAt(10) > gullShadowSizeAt(6));
  assert.ok(gullShadowAlphaAt(10) < gullShadowAlphaAt(6));
  assert.equal(gullShadowAlphaAt(6), SHADOW_ALPHA_MAX);
  assert.equal(gullShadowAlphaAt(10), SHADOW_ALPHA_MIN);
  assert.equal(gullShadowSizeAt(6), SHADOW_BASE_SCALE * 0.85);
  assert.equal(gullShadowSizeAt(10), SHADOW_BASE_SCALE * 1.15);
  const effectiveLow = SHADOW_MATERIAL_OPACITY * gullShadowAlphaAt(6);
  const effectiveHigh = SHADOW_MATERIAL_OPACITY * gullShadowAlphaAt(10);
  assert.ok(effectiveLow >= 0.14 && effectiveLow <= 0.22);
  assert.ok(effectiveHigh >= 0.14 && effectiveHigh < effectiveLow, 'even the faintest shadow stays in the 0.14–0.22 band');
  const { ambient } = await makeAmbient();
  const samples = [];
  for (let k = 0; k < 120; k += 1) {
    ambient.update(k * 0.31, DT);
    const state = ambient.getState();
    for (let i = 0; i < 5; i += 1) {
      const gull = state.gulls[i];
      const shadow = state.gullShadows[i];
      assert.equal(shadow.scaleX, gullShadowSizeAt(gull.y));
      assert.equal(shadow.scaleZ, gullShadowSizeAt(gull.y) * SHADOW_ASPECT);
      assert.equal(shadow.alpha, gullShadowAlphaAt(gull.y));
      assert.equal(shadow.opacity, SHADOW_MATERIAL_OPACITY * shadow.alpha);
      if (i === 0) samples.push({ height: gull.y, size: shadow.scaleX, alpha: shadow.alpha });
    }
  }
  samples.sort((a, b) => a.height - b.height);
  assert.ok(samples[samples.length - 1].height - samples[0].height > 1.5, 'gull 0 altitude changes enough to observe');
  for (let i = 1; i < samples.length; i += 1) {
    assert.ok(samples[i].size >= samples[i - 1].size - 1e-12, 'shadow grows with altitude');
    assert.ok(samples[i].alpha <= samples[i - 1].alpha + 1e-12, 'shadow fades with altitude');
  }
});

test('S6 影子透明度 InstancedBufferAttribute + Shader 注入', async () => {
  const { ambient } = await makeAmbient();
  const shadowMesh = ambient.meshes.gullShadows;
  const attribute = shadowMesh.geometry.getAttribute('aShadowAlpha');
  assert.ok(attribute && attribute.isInstancedBufferAttribute);
  assert.equal(attribute.count, 5);
  assert.equal(attribute.itemSize, 1);
  const versionBefore = attribute.version;
  ambient.update(1.75, DT);
  assert.ok(attribute.version > versionBefore, 'per-instance alpha is uploaded on update');
  const state = ambient.getState();
  for (let i = 0; i < 5; i += 1) assert.ok(Math.abs(attribute.getX(i) - state.gullShadows[i].alpha) < 1e-5);
  const shader = {
    uniforms: {},
    vertexShader: 'void main() {\n#include <begin_vertex>\n}',
    fragmentShader: 'void main() {\n#include <color_fragment>\n}',
  };
  shadowMesh.material.onBeforeCompile(shader);
  assert.match(shader.vertexShader, /attribute float aShadowAlpha;/);
  assert.match(shader.vertexShader, /varying float vShadowAlpha;/);
  assert.match(shader.vertexShader, /vShadowAlpha = aShadowAlpha;/);
  assert.match(shader.fragmentShader, /varying float vShadowAlpha;/);
  assert.match(shader.fragmentShader, /diffuseColor\.a \*= vShadowAlpha;/);
  assert.match(shadowMesh.material.customProgramCacheKey(), /ambient-gull-shadow-alpha/);
  // 独立构造材质也能注入（不依赖实例）。
  const standalone = createGullShadowMaterial();
  const fake = { uniforms: {}, vertexShader: 'void main() {\n#include <begin_vertex>\n}', fragmentShader: 'void main() {\n#include <color_fragment>\n}' };
  standalone.onBeforeCompile(fake);
  assert.match(fake.fragmentShader, /diffuseColor\.a \*= vShadowAlpha;/);
  standalone.dispose();
});

test('S7 影子可达性：至少两条路线有岛面影子采样，四岛均被掠过，水面影子仍存在', async () => {
  const { ambient } = await makeAmbient();
  const state = ambient.getState();
  const routesWithLand = new Set();
  const routesWithWater = new Set();
  const landIslands = new Set();
  for (const route of state.routes) {
    for (let k = 0; k < 360; k += 1) {
      const theta = (k / 360) * Math.PI * 2;
      const x = route.cx + Math.cos(theta) * route.rx;
      const z = route.cz + Math.sin(theta) * route.rz;
      const ground = groundHeightAt(x, z, ISLANDS);
      if (ground > 0.1) {
        routesWithLand.add(route.id);
        landIslands.add(nearestIsland(x, z).name);
      }
      if (ground <= 0) routesWithWater.add(route.id);
    }
  }
  assert.ok(routesWithLand.size >= 2, `island shadow must be reachable on at least two routes, got ${[...routesWithLand]}`);
  assert.ok(routesWithLand.has('harbor'), 'the harbor loop must provide island shadows');
  assert.ok(routesWithWater.size >= 2, `water shadows must stay reachable on at least two routes, got ${[...routesWithWater]}`);
  assert.deepEqual([...landIslands].sort(), ISLANDS.map(island => island.name).sort(), 'all four islands are crossed at ground >0.1');
});

// ===========================================================================
// 海龟（11：T1–T9 + T10 草床回退 + T11 净空）
// ===========================================================================

test('T1 海龟：2 只 / 单一 InstancedMesh / 单一合并低模几何（≤120 三角）', async () => {
  const { ambient, world } = await makeAmbient();
  const turtleMesh = findMesh(world, 'ambient-turtles');
  assert.ok(turtleMesh && turtleMesh.isInstancedMesh);
  assert.equal(turtleMesh.count, 2);
  assert.equal(TURTLE_COUNT, 2);
  const stats = ambient.getStats();
  assert.equal(stats.turtleCount, 2);
  assert.equal(stats.turtleMeshCount, 1);
  const geometry = turtleMesh.geometry;
  assert.equal(geometry.index, null, 'merged turtle geometry is non-indexed');
  const triangles = triangleCountOf(geometry);
  assert.ok(triangles > 0 && triangles <= 120, `turtle triangles ${triangles} must stay low-poly`);
  assert.equal(geometry.userData.triangles, triangles);
  for (const name of ['position', 'color', 'fin', 'finSide']) assert.ok(geometry.getAttribute(name), `turtle geometry needs ${name}`);
  const fin = geometry.getAttribute('fin');
  const finSide = geometry.getAttribute('finSide');
  let right = 0;
  let left = 0;
  let body = 0;
  for (let i = 0; i < fin.count; i += 1) {
    if (fin.getX(i) === 1) {
      if (finSide.getX(i) === 1) right += 1;
      else if (finSide.getX(i) === -1) left += 1;
    } else {
      body += 1;
    }
  }
  assert.ok(right > 0 && left > 0, 'both left/right flippers are marked');
  assert.ok(body > 0, 'shell/belly/head/tail are not fin vertices');
  const material = turtleMesh.material;
  assert.equal(material.isMeshBasicMaterial, true);
  assert.equal(material.vertexColors, true);
  assert.equal(material.side, THREE.DoubleSide);
  assert.equal(turtleMesh.castShadow, false);
  assert.equal(turtleMesh.frustumCulled, false);
  const finPhaseAttribute = geometry.getAttribute('aFinPhase');
  assert.ok(finPhaseAttribute && finPhaseAttribute.isInstancedBufferAttribute);
  assert.equal(finPhaseAttribute.count, 2);
  const state = ambient.getState();
  for (let i = 0; i < 2; i += 1) assert.ok(Math.abs(finPhaseAttribute.getX(i) - state.turtles[i].finPhase) < 1e-5);
  const standalone = createTurtleGeometry();
  assert.equal(triangleCountOf(standalone), triangles);
  standalone.dispose();
});

test('T2 草床选路：按 bedId 分组、最近岛心归属、珊瑚+沙洲各一', async () => {
  const { ambient } = await makeAmbient();
  const state = ambient.getState();
  assert.equal(state.turtles.length, 2);
  assert.equal(state.turtleRoutes.length, 2);
  assert.deepEqual(state.turtleRoutes.map(route => route.islandType), ['coral', 'sand']);
  assert.deepEqual(state.turtleRoutes.map(route => route.bedId), [EXPECTED_CORAL_BED, EXPECTED_SAND_BED]);
  assert.deepEqual(TURTLE_ISLAND_TYPES, ['coral', 'sand']);
  for (const route of state.turtleRoutes) {
    const expected = computedBed(REEF_PLAN, route.bedId);
    assert.ok(Math.abs(route.centerX - expected.centerX) < 1e-9);
    assert.ok(Math.abs(route.centerZ - expected.centerZ) < 1e-9);
    assert.ok(Math.abs(route.radiusMax - expected.radiusMax) < 1e-9);
    const island = nearestIsland(route.centerX, route.centerZ);
    assert.equal(island.type, route.islandType, 'bed is attributed to the nearest island centre');
    assert.equal(island.name, route.island);
    assert.ok(route.radius >= TURTLE_MIN_RADIUS && route.radius <= TURTLE_MAX_RADIUS, `radius ${route.radius}`);
    assert.ok(route.radius >= route.radiusMax, 'orbit covers the real grass bed extent');
    assert.ok(route.shoreMin >= TURTLE_SHORE_MIN && route.shoreMax <= TURTLE_SHORE_MAX);
  }
  // 选路不依赖 seed。
  const other = await makeAmbient({ seed: 0x777 });
  assert.deepEqual(other.ambient.getState().turtleRoutes.map(route => route.bedId), [EXPECTED_CORAL_BED, EXPECTED_SAND_BED]);
});

test('T3 海龟路线：全环采样 shoreDistance ∈ [0.8,7.5]', async () => {
  const { ambient } = await makeAmbient();
  const state = ambient.getState();
  for (const route of state.turtleRoutes) {
    const validation = validateTurtleRoute(route.centerX, route.centerZ, route.radius, ISLANDS, 256);
    assert.equal(validation.ok, true, `route ${route.bedId} must stay in the shallow band`);
    assert.ok(validation.shoreMin >= TURTLE_SHORE_MIN, `route ${route.bedId} shoreMin ${validation.shoreMin}`);
    assert.ok(validation.shoreMax <= TURTLE_SHORE_MAX, `route ${route.bedId} shoreMax ${validation.shoreMax}`);
    assert.ok(validation.shoreMin > 0, 'route never crosses land');
  }
  // 运动状态同样满足约束（不是只在规划时验证）。
  for (const turtle of state.turtles) {
    const period = (Math.PI * 2 * turtle.radius) / TURTLE_SPEED;
    for (let k = 0; k < 120; k += 1) {
      ambient.update(k * (period / 120), DT);
      const current = ambient.getState().turtles.find(item => item.index === turtle.index);
      const distance = shoreDistanceAt(current.x, current.z, ISLANDS);
      assert.ok(distance >= TURTLE_SHORE_MIN && distance <= TURTLE_SHORE_MAX, `${current.bedId} shore ${distance}`);
    }
  }
});

test('T4 海龟速度 0.55 u/s，heading 为路径切线', async () => {
  const { ambient } = await makeAmbient();
  for (let i = 0; i < 2; i += 1) {
    for (let k = 0; k < 60; k += 1) {
      const t0 = k * 0.2;
      ambient.update(t0, DT);
      const a = ambient.getState().turtles[i];
      ambient.update(t0 + 0.2, DT);
      const b = ambient.getState().turtles[i];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const distance = Math.hypot(dx, dz);
      const speed = distance / 0.2;
      assert.ok(Math.abs(speed - TURTLE_SPEED) < 0.015, `turtle ${i} speed ${speed}`);
      const vx = dx / distance;
      const vz = dz / distance;
      const dot = Math.sin(b.heading) * vx + Math.cos(b.heading) * vz;
      assert.ok(dot > 0.999, `turtle ${i} heading follows the path tangent`);
      const expected = Math.atan2(-Math.sin(b.angle), Math.cos(b.angle));
      assert.ok(Math.abs(angleDelta(b.heading, expected)) < 1e-9);
      assert.ok(Math.abs(Math.hypot(b.x - b.centerX, b.z - b.centerZ) - b.radius) < 1e-6);
    }
  }
});

test('T5 海龟 y = groundHeightAt + 0.35（每帧按当前 x/z），小幅起伏 ≤0.05', async () => {
  const { ambient } = await makeAmbient();
  const bases = [[], []];
  for (let k = 0; k < 150; k += 1) {
    ambient.update(k * 0.41, DT);
    const state = ambient.getState();
    for (const turtle of state.turtles) {
      const ground = groundHeightAt(turtle.x, turtle.z, ISLANDS);
      const expectedBase = ground + TURTLE_CLEARANCE;
      assert.ok(Math.abs(turtle.yBase - expectedBase) < 1e-9, 'y base re-queries groundHeightAt at the current x/z');
      assert.ok(Math.abs(turtle.groundHeight - ground) < 1e-9);
      assert.ok(Math.abs(turtle.y - turtle.yBase) <= TURTLE_BOB_AMPLITUDE + 1e-9);
      assert.ok(Math.abs(turtle.y - turtle.yBase) <= 0.05);
      bases[turtle.index].push(turtle.yBase);
    }
  }
  for (const list of bases) {
    const range = Math.max(...list) - Math.min(...list);
    assert.ok(range > 0.2, `ground height changes along the orbit (range ${range}); y is not fixed at init`);
  }
});

test('T6 海龟不穿岛/海床、不离开浅水', async () => {
  const { ambient } = await makeAmbient();
  const state = ambient.getState();
  for (const turtle of state.turtles) {
    const period = (Math.PI * 2 * turtle.radius) / TURTLE_SPEED;
    for (let k = 0; k < 120; k += 1) {
      ambient.update(5 + k * (period / 120), DT);
      const current = ambient.getState().turtles[turtle.index];
      const ground = groundHeightAt(current.x, current.z, ISLANDS);
      const shore = shoreDistanceAt(current.x, current.z, ISLANDS);
      assert.ok(shore >= TURTLE_SHORE_MIN && shore <= TURTLE_SHORE_MAX, `shore ${shore}`);
      assert.ok(current.y > ground + TURTLE_CLEARANCE - TURTLE_BOB_AMPLITUDE - 1e-9, 'never sinks into the seabed');
      assert.ok(current.y < 0, 'stays underwater (below the surface)');
      assert.ok(current.y > seabedHeightAt(current.x, current.z, ISLANDS), 'above the seabed heightfield');
      assert.ok(current.x >= SEABED_FIELD.minX && current.x <= SEABED_FIELD.maxX);
      assert.ok(current.z >= SEABED_FIELD.minZ && current.z <= SEABED_FIELD.maxZ);
    }
  }
});

test('T11 海龟鳍肢/头部/壳顶相对实际海床与水面：鳍肢不下摆穿沙、整只龟保持水下', async () => {
  assert.ok(TURTLE_FIN_LIFT > 0 && TURTLE_FIN_STROKE >= 0);
  for (const x of [0.6, 0.9, 1.2]) {
    for (const wave of [-1, -0.5, 0, 0.5, 1]) {
      assert.ok(turtleFinOffset(x, 1, 1, wave).y >= 0, 'fin shader only lifts (never dips below rest pose)');
      assert.ok(turtleFinOffset(x, 1, -1, wave).y >= 0);
    }
  }
  const { ambient } = await makeAmbient();
  const geometry = createTurtleGeometry();
  const pos = geometry.attributes.position;
  const finAttr = geometry.attributes.fin;
  const sideAttr = geometry.attributes.finSide;
  const verts = [];
  for (let i = 0; i < pos.count; i += 1) {
    verts.push({ x: pos.getX(i), y: pos.getY(i), z: pos.getZ(i), fin: finAttr.getX(i), side: sideAttr.getX(i) });
  }
  for (const turtle of ambient.getState().turtles) {
    let minFin = Infinity;
    let minBody = Infinity;
    let maxY = -Infinity;
    const period = (Math.PI * 2 * turtle.radius) / TURTLE_SPEED;
    const N = 240;
    for (let k = 0; k < N; k += 1) {
      const time = (k / N) * period;
      const uTime = 10 + time;
      ambient.update(uTime, DT);
      const st = ambient.getState().turtles[turtle.index];
      const cos = Math.cos(st.heading);
      const sin = Math.sin(st.heading);
      for (const v of verts) {
        let oy = 0;
        let oz = 0;
        if (v.fin === 1) {
          const wave = Math.sin(uTime * TURTLE_FIN_SPEED + turtle.finPhase + v.z * 1.2);
          const off = turtleFinOffset(v.x, 1, v.side, wave);
          oy = off.y;
          oz = off.z;
        }
        const lz = v.z + oz;
        const wx = st.x + (cos * v.x + sin * lz) * turtle.scale;
        const wz = st.z + (-sin * v.x + cos * lz) * turtle.scale;
        const wy = st.y + (v.y + oy) * turtle.scale;
        const clearance = wy - groundHeightAt(wx, wz, ISLANDS);
        if (v.fin === 1) minFin = Math.min(minFin, clearance);
        else minBody = Math.min(minBody, clearance);
        maxY = Math.max(maxY, wy);
      }
    }
    assert.ok(minFin >= 0.02, `turtle ${turtle.bedId} fin clearance ${minFin}`);
    assert.ok(minBody >= 0.02, `turtle ${turtle.bedId} body clearance ${minBody}`);
    assert.ok(maxY <= -0.05, `turtle ${turtle.bedId} stays below water surface, max y ${maxY}`);
  }
});

test('T7 海龟相位不同、两岛分离、不同时重叠', async () => {
  const { ambient } = await makeAmbient();
  const state = ambient.getState();
  assert.notEqual(state.turtles[0].bedId, state.turtles[1].bedId);
  assert.notEqual(state.turtles[0].island, state.turtles[1].island);
  assert.ok(Math.abs(state.turtles[0].phaseOffset - state.turtles[1].phaseOffset) > 0.05);
  for (let k = 0; k < 120; k += 1) {
    ambient.update(k * 0.37, DT);
    const current = ambient.getState().turtles;
    const distance = Math.hypot(current[0].x - current[1].x, current[0].z - current[1].z);
    assert.ok(distance > 20, `turtles never overlap (distance ${distance})`);
  }
});

test('T8 海龟闭环、连续无瞬移、相位线性推进', async () => {
  const { ambient } = await makeAmbient();
  for (const turtle of ambient.getState().turtles) {
    const period = (Math.PI * 2 * turtle.radius) / TURTLE_SPEED;
    ambient.update(1.5, DT);
    const a = ambient.getState().turtles[turtle.index];
    ambient.update(1.5 + period, DT);
    const b = ambient.getState().turtles[turtle.index];
    assert.ok(Math.hypot(a.x - b.x, a.z - b.z) < 1e-6, 'closed orbit returns to the same point');
    assert.ok(Math.abs(angleDelta(a.heading, b.heading)) < 1e-6);
    assert.ok(Math.abs(b.phase - a.phase) < 1e-6, 'phase completes one full turn');
    assert.ok(Math.abs(a.yBase - b.yBase) < 1e-6, 'ground height at the same point is identical');
    let prev = null;
    for (let k = 0; k <= 48; k += 1) {
      const t = 1.5 + period - 1.2 + k * 0.05;
      ambient.update(t, DT);
      const current = ambient.getState().turtles[turtle.index];
      assert.ok(Number.isFinite(current.x) && Number.isFinite(current.z) && Number.isFinite(current.y));
      if (prev) {
        const step = Math.hypot(current.x - prev.x, current.z - prev.z);
        assert.ok(step <= TURTLE_SPEED * 0.05 * 1.05, `turtle step ${step} jumps at the seam`);
        assert.ok(Math.abs(angleDelta(current.heading, prev.heading)) < 0.05);
      }
      prev = current;
    }
  }
});

test('T9 海龟鳍肢动画 Shader 与材质/aboveWater 分类', async () => {
  const uTime = { value: 0 };
  const material = createTurtleMaterial(uTime);
  const shader = { uniforms: {}, vertexShader: 'void main() {\n#include <begin_vertex>\n}', fragmentShader: '' };
  material.onBeforeCompile(shader);
  assert.equal(shader.uniforms.uTime, uTime);
  assert.match(shader.vertexShader, /uniform float uTime;/);
  assert.match(shader.vertexShader, /attribute float fin;/);
  assert.match(shader.vertexShader, /attribute float finSide;/);
  assert.match(shader.vertexShader, /attribute float aFinPhase;/);
  assert.match(shader.vertexShader, /float turtleWave = sin\(uTime \* 2\.10 \+ aFinPhase \+ position\.z \* 1\.2\);/);
  assert.match(shader.vertexShader, new RegExp(`transformed\\.y \\+= \\(0\\.5 \\+ 0\\.5 \\* turtleWave\\) \\* fin \\* turtlePivot \\* ${TURTLE_FIN_LIFT.toFixed(2).replace('.', '\\.')};`));
  assert.match(shader.vertexShader, new RegExp(`transformed\\.z \\+= fin \\* finSide \\* turtleWave \\* turtlePivot \\* ${TURTLE_FIN_STROKE.toFixed(2).replace('.', '\\.')};`));
  assert.match(material.customProgramCacheKey(), /ambient-turtle-fin/);
  material.dispose();

  const { ambient, world } = await makeAmbient();
  const turtleMesh = ambient.meshes.turtles;
  const fake = { uniforms: {}, vertexShader: 'void main() {\n#include <begin_vertex>\n}', fragmentShader: '' };
  turtleMesh.material.onBeforeCompile(fake);
  assert.equal(fake.uniforms.uTime, ambient.uTime);
  ambient.update(3.75, DT);
  assert.equal(fake.uniforms.uTime.value, 3.75);
  const turtleClock = ambient.getState().turtles[0];
  assert.ok(Math.abs(turtleClock.finPhaseLive - (3.75 * TURTLE_FIN_SPEED + turtleClock.finPhase)) < 1e-9, 'finPhaseLive is the live shader clock');
  assert.equal(turtleMesh.userData.aboveWater, undefined, 'turtles are not marked aboveWater');
  assert.equal(ambient.getStats().aboveWater.turtles, false);
  assert.equal(turtleMesh.castShadow, false);
  // 水下 Pass 首帧扫描：未标 aboveWater 的 InstancedMesh 不会被放进 dryMeshes（仍在水下 Pass 绘制）。
  const water = readFileSync(new URL('../src/game/water.js', import.meta.url), 'utf8');
  assert.match(water, /if \(object\.userData\.aboveWater === true\) \{ pass\.dryMeshes\.push\(object\); return; \}/);
  assert.match(water, /if \(!object\.isInstancedMesh && box\.setFromObject\(object\)\.min\.y > 0\.02\) pass\.dryMeshes\.push\(object\);/);
  // 海龟是单材质、单几何；没有逐只 Mesh。
  const turtleMeshes = instancedMeshes(world).filter(mesh => mesh.name === 'ambient-turtles');
  assert.equal(turtleMeshes.length, 1);
});

test('T10 草床回退：无效草床换同岛其他草床；无有效草床时优雅降级', async () => {
  // 在珊瑚岛中心放一片永远不合法的草床（shoreDistance 为负），bedId 排在 grass-6 之前。
  const invalidBed = [];
  for (let i = 0; i < 12; i += 1) {
    const angle = (i / 12) * Math.PI * 2;
    invalidBed.push({
      type: 'seagrass', bedId: 'grass-1', x: 18 + Math.cos(angle) * 2, z: 17 + Math.sin(angle) * 2,
      y: -0.7, scale: 1, rotation: 0, seed: 1, color: '#3ea56b',
    });
  }
  const beds = [...REEF_PLAN.grassBeds, ...invalidBed];
  const selected = selectTurtleBeds(ISLANDS, beds);
  assert.deepEqual(selected.map(bed => bed.bedId), [EXPECTED_CORAL_BED, EXPECTED_SAND_BED], 'invalid bed is skipped for the next same-island bed');
  const { ambient } = await makeAmbient({ reefPlan: { ...REEF_PLAN, grassBeds: beds } });
  assert.equal(ambient.getStats().turtleCount, 2);
  assert.deepEqual(ambient.getState().turtleRoutes.map(route => route.bedId), [EXPECTED_CORAL_BED, EXPECTED_SAND_BED]);
  // 无有效草床：不抛错、不创建海龟网格、统计保持一致。
  assert.deepEqual(selectTurtleBeds(ISLANDS, []), []);
  const empty = await makeAmbient({ reefPlan: { ...REEF_PLAN, grassBeds: [] } });
  assert.equal(empty.ambient.getStats().turtleCount, 0);
  assert.equal(empty.ambient.getStats().turtleMeshCount, 0);
  assert.equal(empty.ambient.getStats().aboveWater.turtles, false);
  assert.equal(empty.ambient.getState().turtles.length, 0);
  empty.ambient.update(1.0, DT);
  for (let k = 0; k < 40; k += 1) empty.ambient.update(k * 0.5, DT);
  assert.equal(empty.ambient.getStats().turtleMeshCount, 0, 'no turtle mesh is created when there is no valid bed');
});

// ===========================================================================
// 背景鱼影（10）
// ===========================================================================

test('F1 背景鱼：2 组 5+5、单一 InstancedMesh、候选落位校验', async () => {
  const { ambient, world } = await makeAmbient();
  const stats = ambient.getStats();
  assert.equal(stats.ambientFishCount, 10);
  assert.equal(stats.ambientFishMeshCount, 1);
  assert.equal(AMBIENT_FISH_COUNT, 10);
  const state = ambient.getState();
  assert.equal(state.ambientFish.length, 10);
  const groups = new Map();
  for (const fish of state.ambientFish) {
    if (!groups.has(fish.group)) groups.set(fish.group, []);
    groups.get(fish.group).push(fish);
  }
  assert.equal(groups.get('southwest').length, 5);
  assert.equal(groups.get('northeast').length, 5);
  assert.equal(state.fishSites.length, 2);
  assert.deepEqual(state.fishSites.map(site => [site.id, site.x, site.z]), [
    ['southwest', -66, -24],
    ['northeast', 36, 34],
  ]);
  const mesh = findMesh(world, 'ambient-fish');
  assert.ok(mesh && mesh.isInstancedMesh);
  assert.equal(mesh.count, 10);
  for (const site of AMBIENT_FISH_SITES) {
    const shore = shoreDistanceAt(site.x, site.z, ISLANDS);
    assert.ok(shore >= AMBIENT_FISH_MIN_SHORE, `site ${site.id} shore ${shore}`);
    assert.ok(site.x >= SEABED_FIELD.minX && site.x <= SEABED_FIELD.maxX);
    assert.ok(site.z >= SEABED_FIELD.minZ && site.z <= SEABED_FIELD.maxZ);
    for (const [cx, cz] of FISH_SCHOOL_CENTERS) {
      const distance = Math.hypot(site.x - cx, site.z - cz);
      assert.ok(distance >= AMBIENT_FISH_MIN_SCHOOL_DISTANCE, `site ${site.id} too close to formal school: ${distance}`);
    }
    assert.ok(harborRouteDistance(site.x, site.z) >= 15);
    assert.ok(Math.hypot(site.x - START_POSITION.x, site.z - START_POSITION.z) >= 20);
    assert.equal(isAmbientFishSiteValid(site.x, site.z, ISLANDS, FISH_SCHOOL_CENTERS, harborRouteDistance(site.x, site.z), START_POSITION), true);
  }
  assert.ok(Math.hypot(AMBIENT_FISH_SITES[0].x - AMBIENT_FISH_SITES[1].x, AMBIENT_FISH_SITES[0].z - AMBIENT_FISH_SITES[1].z) > 20);
});

test('F2 背景鱼：geometry/material 与银白流线型完全共享', async () => {
  const { ambient, world, fishSystem } = await makeAmbient();
  const silver = fishSystem.instancers.find(instancer => instancer.key === 'silver-streamline');
  assert.ok(silver && silver.mesh);
  const mesh = findMesh(world, 'ambient-fish');
  assert.equal(mesh.geometry, silver.mesh.geometry, 'same geometry reference (not a clone)');
  assert.equal(mesh.material, silver.mesh.material, 'same material reference (shared uTime tail sway)');
  const shader = { uniforms: {}, vertexShader: 'void main() {\n#include <begin_vertex>\n}' };
  mesh.material.onBeforeCompile(shader);
  assert.equal(shader.uniforms.uTime, fishSystem.uTime, 'shader reads the fishSystem uTime uniform');
  assert.equal(silver.mesh.material.onBeforeCompile, mesh.material.onBeforeCompile);
  // 背景鱼与正式银色鱼共享几何/材质，但实例缓冲互相独立（见 F3）。
  assert.equal(ambient.getStats().ambientFishCount, 10);
});

test('F3 背景鱼：独立 instanceMatrix/instanceColor，低对比蓝青灰实例色', async () => {
  const { world, fishSystem } = await makeAmbient();
  const silver = fishSystem.instancers.find(instancer => instancer.key === 'silver-streamline');
  const mesh = findMesh(world, 'ambient-fish');
  assert.notEqual(mesh.instanceMatrix, silver.mesh.instanceMatrix);
  assert.notEqual(mesh.instanceColor, silver.mesh.instanceColor);
  assert.ok(mesh.instanceColor, 'ambient fish have their own per-instance colours');
  assert.equal(mesh.instanceColor.count, 10);
  const palette = AMBIENT_FISH_COLORS.map(value => value.replace('#', '').toLowerCase());
  const colors = [];
  const color = new THREE.Color();
  const hsl = { h: 0, s: 0, l: 0 };
  for (let i = 0; i < 10; i += 1) {
    mesh.getColorAt(i, color);
    const hex = color.getHexString();
    colors.push(hex);
    assert.ok(palette.includes(hex), `ambient fish colour ${hex} comes from the low-contrast palette`);
    color.getHSL(hsl, THREE.SRGBColorSpace);
    assert.ok(hsl.l < 0.6, `ambient fish colour ${hex} stays dark/low-contrast (lightness ${hsl.l})`);
    assert.ok(hsl.s < 0.5, `ambient fish colour ${hex} stays desaturated (saturation ${hsl.s})`);
    assert.ok(hsl.h > 0.45 && hsl.h < 0.62, `ambient fish colour ${hex} is blue-cyan (hue ${hsl.h})`);
    assert.notEqual(hex, 'f7fafc', 'not the bright silver fish colour');
  }
  assert.ok(new Set(colors).size >= 2, 'per-instance colours vary');
});

test('F4 背景鱼位置约束：深水、field、远离 6 鱼群/航道/出生点/两组互不重叠', async () => {
  const { ambient } = await makeAmbient();
  for (let k = 0; k < 80; k += 1) {
    ambient.update(k * 1.1, DT);
    const state = ambient.getState();
    for (const fish of state.ambientFish) {
      assert.ok(shoreDistanceAt(fish.x, fish.z, ISLANDS) >= AMBIENT_FISH_MIN_SHORE, `fish ${fish.index} is not deep enough`);
      assert.ok(fish.x >= SEABED_FIELD.minX && fish.x <= SEABED_FIELD.maxX);
      assert.ok(fish.z >= SEABED_FIELD.minZ && fish.z <= SEABED_FIELD.maxZ);
      for (const [cx, cz] of FISH_SCHOOL_CENTERS) {
        const distance = Math.hypot(fish.x - cx, fish.z - cz);
        assert.ok(distance >= AMBIENT_FISH_MIN_SCHOOL_DISTANCE, `fish ${fish.index} drifts toward formal school: ${distance}`);
      }
      assert.ok(harborRouteDistance(fish.x, fish.z) >= 15, `fish ${fish.index} stays clear of the harbor route`);
      assert.ok(Math.hypot(fish.x - START_POSITION.x, fish.z - START_POSITION.z) >= 20, `fish ${fish.index} stays clear of the spawn`);
      const otherSite = AMBIENT_FISH_SITES.find(site => site.id !== fish.group);
      assert.ok(Math.hypot(fish.x - otherSite.x, fish.z - otherSite.z) > 20, 'the two groups do not overlap');
    }
  }
});

test('F5 背景鱼运动：缓慢环绕 0.2–0.45 u/s、heading 随速度、个体差异', async () => {
  const { ambient } = await makeAmbient();
  const state0 = ambient.getState();
  const radii = state0.ambientFish.map(fish => fish.radius.toFixed(4));
  const phases = state0.ambientFish.map(fish => fish.phaseOffset.toFixed(4));
  const speeds = state0.ambientFish.map(fish => fish.speed.toFixed(4));
  assert.ok(new Set(radii).size >= 3, 'individual orbit radii vary');
  assert.ok(new Set(phases).size >= 5, 'individual phases vary');
  assert.ok(new Set(speeds).size >= 3, 'individual tangential speeds vary');
  for (const fish of state0.ambientFish) {
    assert.ok(fish.speed >= AMBIENT_FISH_MIN_SPEED - 1e-9 && fish.speed <= AMBIENT_FISH_MAX_SPEED + 1e-9, `speed ${fish.speed}`);
    const period = (Math.PI * 2 * fish.radius) / fish.speed;
    for (let k = 0; k < 40; k += 1) {
      const t0 = k * 0.25;
      ambient.update(t0, DT);
      const a = ambient.getState().ambientFish[fish.index];
      ambient.update(t0 + 0.05, DT);
      const b = ambient.getState().ambientFish[fish.index];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const distance = Math.hypot(dx, dz);
      const measured = distance / 0.05;
      assert.ok(Math.abs(measured - fish.speed) < 0.02, `fish ${fish.index} tangential speed ${measured} vs ${fish.speed}`);
      assert.ok(measured >= AMBIENT_FISH_MIN_SPEED - 0.02 && measured <= AMBIENT_FISH_MAX_SPEED + 0.02);
      const dot = Math.sin(b.heading) * (dx / distance) + Math.cos(b.heading) * (dz / distance);
      assert.ok(dot > 0.999, `fish ${fish.index} heading follows velocity (yaw convention atan2(vx, vz))`);
      assert.ok(Math.abs(Math.hypot(b.x - b.siteX, b.z - b.siteZ) - fish.radius) < 1e-6);
    }
    ambient.update(2.0, DT);
    const a = ambient.getState().ambientFish[fish.index];
    ambient.update(2.0 + period, DT);
    const b = ambient.getState().ambientFish[fish.index];
    assert.ok(Math.hypot(a.x - b.x, a.z - b.z) < 1e-6, `fish ${fish.index} orbit closes after one period`);
    assert.ok(Math.abs(angleDelta(a.heading, b.heading)) < 1e-6);
  }
});

test('F6 背景鱼 y：max(groundHeightAt+0.55,-1.8) + 小浮动，不穿海床不浮水面', async () => {
  const { ambient } = await makeAmbient();
  let lastState = null;
  for (let k = 0; k < 100; k += 1) {
    ambient.update(k * 0.43, DT);
    const state = ambient.getState();
    lastState = state;
    for (const fish of state.ambientFish) {
      const ground = groundHeightAt(fish.x, fish.z, ISLANDS);
      const expectedBase = Math.max(ground + AMBIENT_FISH_SEABED_CLEARANCE, AMBIENT_FISH_MIN_Y);
      assert.ok(Math.abs(fish.yBase - expectedBase) < 1e-9, 'y base = max(groundHeightAt + 0.55, -1.8)');
      assert.ok(Math.abs(fish.y - fish.yBase) <= 0.061, 'small vertical bob only');
      assert.ok(fish.y > ground + 0.5, 'never sinks into the seabed');
      assert.ok(fish.y < -0.5, 'never floats at the water surface');
      assert.ok(fish.y > -2.0, 'stays near the deep-water band, not far below the field');
      assert.ok(Number.isFinite(fish.y));
    }
  }
  // 两个候选点都足够深，所以 yBase 始终是 -1.8 下限。
  assert.ok(lastState.ambientFish.every(fish => Math.abs(fish.yBase - AMBIENT_FISH_MIN_Y) < 1e-9));
});

test('F7 背景鱼种子复现：同 seed 同布局，不同 seed 不同', async () => {
  const a = await makeAmbient({ seed: 21 });
  const b = await makeAmbient({ seed: 21 });
  const c = await makeAmbient({ seed: 22 });
  for (const item of [a, b, c]) item.ambient.update(3.1, DT);
  assert.deepEqual(a.ambient.getState().ambientFish, b.ambient.getState().ambientFish);
  assert.notDeepEqual(a.ambient.getState().ambientFish, c.ambient.getState().ambientFish);
  const fishA = a.ambient.getState().ambientFish;
  const fishC = c.ambient.getState().ambientFish;
  assert.ok(fishA.some((fish, index) => (
    fish.radius !== fishC[index].radius
    || fish.speed !== fishC[index].speed
    || fish.phaseOffset !== fishC[index].phaseOffset
    || fish.color !== fishC[index].color
  )));
  // mulberry32 本身确定：同种子同序列，不同种子不同序列。
  const r1 = mulberry32(99);
  const r2 = mulberry32(99);
  const r3 = mulberry32(100);
  const s1 = Array.from({ length: 5 }, () => r1());
  const s2 = Array.from({ length: 5 }, () => r2());
  const s3 = Array.from({ length: 5 }, () => r3());
  assert.deepEqual(s1, s2);
  assert.notDeepEqual(s1, s3);
});

test('F8 背景鱼隔离：不修改 fishSystem 统计/鱼群/units/uTime，不触发水花', async () => {
  const { ambient, fishSystem } = await makeAmbient();
  const statsBefore = JSON.stringify(fishSystem.getStats());
  const schoolsBefore = JSON.stringify(fishSystem.getSchoolStatus());
  const unitsSnapshot = fishSystem.units.map(fish => [
    fish.x, fish.y, fish.z, fish.vx, fish.vy, fish.vz, fish.state, fish.homeX, fish.homeZ, fish.instanceIndex,
  ]);
  const uTimeBefore = fishSystem.uTime.value;
  const unitsLength = fishSystem.units.length;
  const instancersBefore = fishSystem.instancers.length;
  for (let k = 0; k < 200; k += 1) ambient.update(k * 0.37, DT);
  assert.equal(JSON.stringify(fishSystem.getStats()), statsBefore);
  assert.equal(JSON.stringify(fishSystem.getSchoolStatus()), schoolsBefore);
  assert.deepEqual(fishSystem.units.map(fish => [
    fish.x, fish.y, fish.z, fish.vx, fish.vy, fish.vz, fish.state, fish.homeX, fish.homeZ, fish.instanceIndex,
  ]), unitsSnapshot);
  assert.equal(fishSystem.uTime.value, uTimeBefore, 'ambient life does not advance or rewrite the fish clock');
  assert.equal(fishSystem.units.length, unitsLength);
  assert.equal(fishSystem.instancers.length, instancersBefore);
  assert.ok(fishSystem.units.every(unit => !unit.ambient && unit.ambientIndex === undefined), 'no ambient fish in fishSystem.units');
  assert.equal(fishSystem.getSchoolStatus().length, FISH_SCHOOL_CENTERS.length);
  // 惊散 / 水花：ambient 生命周期内 onSplash 一次都不会被触发。
  let splashes = 0;
  const world = new THREE.Scene();
  const watched = await createFishSystem({
    world, quality: FISH_QUALITY, obstacles: [], onSplash: () => { splashes += 1; },
  });
  const observer = createAmbientLife({
    world: new THREE.Scene(), islands: ISLANDS, reefPlan: REEF_PLAN, fishSources: watched.instancers,
  });
  for (let k = 0; k < 200; k += 1) observer.update(k * 0.41, DT);
  assert.equal(splashes, 0, 'ambient fish never trigger splash bursts');
  assert.equal(watched.getStats().fleeing, 0);
  assert.equal(watched.getStats().pending, 0);
  assert.equal(watched.units.length, FISH_SCHOOL_CENTERS.length * FISH_QUALITY.fishPerSchool);
  observer.dispose();
});

test('F9 背景鱼不进 fishSystem 网格与水下分类（未设 aboveWater）', async () => {
  const { ambient, world, fishSystem } = await makeAmbient();
  const mesh = findMesh(world, 'ambient-fish');
  assert.equal(mesh.userData.aboveWater, undefined, 'ambient fish are not marked aboveWater');
  assert.equal(ambient.getStats().aboveWater.ambientFish, false);
  assert.equal(mesh.castShadow, false);
  assert.equal(mesh.receiveShadow, false);
  assert.equal(mesh.frustumCulled, false);
  assert.equal(instancedMeshes(world).length, 4);
  assert.equal(fishSystem.instancers.length, 2, 'fishSystem still owns only its two prototype meshes');
  assert.ok(!fishSystem.instancers.some(instancer => instancer.mesh === mesh));
  assert.equal(instancedMeshes(world).filter(item => item !== mesh).length, 3);
  // 水下 Pass 只跳过显式 aboveWater 的实例网格；未标记的背景鱼保留在水下 Pass。
  const water = readFileSync(new URL('../src/game/water.js', import.meta.url), 'utf8');
  assert.match(water, /if \(!object\.isInstancedMesh && box\.setFromObject\(object\)\.min\.y > 0\.02\) pass\.dryMeshes\.push\(object\);/);
  // 背景鱼与正式鱼的网格名称/引用都独立。
  const fishMeshNames = fishSystem.instancers.map(instancer => instancer.mesh.name);
  assert.deepEqual(fishMeshNames, ['fish-silver-streamline', 'fish-colorful-round']);
  assert.equal(mesh.name, 'ambient-fish');
});

test('F10 背景鱼更新稳定：不重建共享几何/材质，实例缓冲持续更新', async () => {
  const { ambient, world, fishSystem } = await makeAmbient();
  const mesh = findMesh(world, 'ambient-fish');
  const silver = fishSystem.instancers.find(instancer => instancer.key === 'silver-streamline');
  const refs = {
    geometry: mesh.geometry,
    material: mesh.material,
    matrix: mesh.instanceMatrix,
    matrixArray: mesh.instanceMatrix.array,
    color: mesh.instanceColor,
    colorArray: Array.from(mesh.instanceColor.array),
    children: world.children.length,
  };
  ambient.update(0, DT);
  const first = Array.from(mesh.instanceMatrix.array);
  for (let k = 1; k <= 200; k += 1) ambient.update(k * 0.11, DT);
  assert.equal(world.children.length, refs.children);
  assert.equal(mesh.geometry, refs.geometry);
  assert.equal(mesh.material, refs.material);
  assert.equal(mesh.geometry, silver.mesh.geometry);
  assert.equal(mesh.material, silver.mesh.material);
  assert.equal(mesh.instanceMatrix, refs.matrix);
  assert.equal(mesh.instanceMatrix.array, refs.matrixArray);
  assert.equal(mesh.instanceColor, refs.color);
  assert.deepEqual(Array.from(mesh.instanceColor.array), refs.colorArray, 'instance colours are written once at creation');
  assert.equal(mesh.count, 10);
  assert.notDeepEqual(Array.from(mesh.instanceMatrix.array), first, 'instance matrices keep updating');
});

// ===========================================================================
// 整体与渲染（9）
// ===========================================================================

test('O1 createAmbientLife API 与 getStats 字段', async () => {
  const { ambient } = await makeAmbient();
  assert.equal(typeof ambient.update, 'function');
  assert.equal(typeof ambient.getStats, 'function');
  assert.equal(typeof ambient.getState, 'function');
  assert.equal(typeof ambient.dispose, 'function');
  const stats = ambient.getStats();
  assert.equal(stats.gullCount, 5);
  assert.equal(stats.turtleCount, 2);
  assert.equal(stats.ambientFishCount, 10);
  assert.equal(stats.gullMeshCount, 1);
  assert.equal(stats.gullShadowMeshCount, 1);
  assert.equal(stats.turtleMeshCount, 1);
  assert.equal(stats.ambientFishMeshCount, 1);
  assert.equal(stats.gullShadowCount, 5);
  assert.deepEqual(stats.aboveWater, { gulls: true, gullShadows: true, turtles: false, ambientFish: false });
  assert.equal(stats.updated, false);
  assert.equal(stats.updateCount, 0);
  assert.equal(stats.lastTime, 0);
  assert.equal(stats.disposed, false);
  assert.equal(stats.seed, AMBIENT_SEED);
  assert.ok(stats.triangles.gull > 0 && stats.triangles.gull <= 120);
  assert.ok(stats.triangles.turtle > 0 && stats.triangles.turtle <= 120);
  assert.equal(stats.triangles.gullShadow, 8);
  assert.ok(stats.triangles.ambientFish > 0);
  assert.equal(stats.drawCalls.main, 4);
  assert.equal(stats.drawCalls.underwater, 2);
  assert.deepEqual(stats.derived, {
    gullFlapSpeed: 5.2,
    turtleFinSpeed: 2.1,
    gullFlapPhase: 'time * 5.2 + wingPhase',
    turtleFinPhaseLive: 'time * 2.1 + finPhase',
  });
  ambient.update(2.5, 0.016);
  const updated = ambient.getStats();
  assert.equal(updated.lastTime, 2.5);
  assert.equal(updated.lastDt, 0.016);
  assert.equal(updated.updated, true);
  assert.equal(updated.updateCount, 1);
  const state = ambient.getState();
  for (const key of ['x', 'y', 'z', 'heading', 'phase', 'wingPhase', 'flapPhase', 'routeId']) assert.ok(key in state.gulls[0], `gull state has ${key}`);
  for (const key of ['x', 'y', 'z', 'heading', 'phase', 'finPhase', 'finPhaseLive', 'bedId']) assert.ok(key in state.turtles[0], `turtle state has ${key}`);
  for (const key of ['x', 'y', 'z', 'heading', 'phase', 'color']) assert.ok(key in state.ambientFish[0], `fish state has ${key}`);
  for (const key of ['x', 'y', 'z', 'alpha', 'opacity', 'scaleX']) assert.ok(key in state.gullShadows[0], `shadow state has ${key}`);
  assert.equal(state.time, 2.5);
});

test('O2 world 集成：新增 4 个网格，dispose 移除自身', async () => {
  const added = [];
  const removed = [];
  const fakeWorld = {
    add(object) { added.push(object); },
    remove(object) { removed.push(object); },
  };
  const fish = await getSharedFish();
  const ambient = createAmbientLife({
    world: fakeWorld, islands: ISLANDS, reefPlan: REEF_PLAN, fishSources: fish.system.instancers,
  });
  assert.equal(added.length, 4);
  assert.deepEqual(added.map(mesh => mesh.name).sort(), [
    'ambient-fish', 'ambient-gull-shadows', 'ambient-gulls', 'ambient-turtles',
  ]);
  assert.ok(added.every(mesh => mesh.isInstancedMesh));
  for (let k = 0; k < 100; k += 1) ambient.update(k * 0.2, DT);
  assert.equal(added.length, 4, 'update never adds meshes');
  assert.equal(removed.length, 0);
  ambient.dispose();
  assert.equal(removed.length, 4);
  assert.deepEqual(removed, added);
  assert.equal(added.length, 4);
  const updateCount = ambient.getStats().updateCount;
  ambient.update(50, DT);
  assert.equal(ambient.getStats().updateCount, updateCount, 'update is a no-op after dispose');
  ambient.dispose();
  assert.equal(removed.length, 4, 'dispose is idempotent');
  assert.equal(ambient.getStats().disposed, true);
});

test('O3 三角数与 draw call：主/水下新增符合公式', async () => {
  const { ambient, world, fishSystem } = await makeAmbient();
  const stats = ambient.getStats();
  const gullMesh = ambient.meshes.gulls;
  const shadowMesh = ambient.meshes.gullShadows;
  const turtleMesh = ambient.meshes.turtles;
  const fishMesh = ambient.meshes.ambientFish;
  const gullTriangles = triangleCountOf(gullMesh.geometry);
  const shadowTriangles = triangleCountOf(shadowMesh.geometry);
  const turtleTriangles = triangleCountOf(turtleMesh.geometry);
  const silver = fishSystem.instancers.find(instancer => instancer.key === 'silver-streamline');
  const fishTriangles = triangleCountOf(silver.mesh.geometry);
  assert.equal(stats.triangles.gull, gullTriangles);
  assert.equal(stats.triangles.gullShadow, shadowTriangles);
  assert.equal(stats.triangles.turtle, turtleTriangles);
  assert.equal(stats.triangles.ambientFish, fishTriangles);
  const expectedMain = gullTriangles * 5 + shadowTriangles * 5 + turtleTriangles * 2 + fishTriangles * 10;
  const expectedUnderwater = turtleTriangles * 2 + fishTriangles * 10;
  assert.equal(stats.triangles.main, expectedMain);
  assert.equal(stats.triangles.underwater, expectedUnderwater);
  assert.ok(gullTriangles <= 120 && turtleTriangles <= 120);
  assert.equal(shadowTriangles, 8);
  assert.equal(stats.drawCalls.main, 4);
  assert.equal(stats.drawCalls.underwater, 2);
  assert.equal(instancedMeshes(world).length, 4);
  // 每只海鸥/海龟/影子/背景鱼都在固定实例数内。
  assert.equal(gullMesh.count, 5);
  assert.equal(shadowMesh.count, 5);
  assert.equal(turtleMesh.count, 2);
  assert.equal(fishMesh.count, 10);
});

test('O4 反复 update 不增 Mesh/Geometry/Material，实例缓冲引用稳定', async () => {
  const { ambient, world } = await makeAmbient();
  const meshList = instancedMeshes(world);
  const before = {
    children: world.children.length,
    meshes: meshList.map(mesh => ({
      mesh,
      geometry: mesh.geometry,
      material: mesh.material,
      matrix: mesh.instanceMatrix,
      matrixArray: mesh.instanceMatrix.array,
      color: mesh.instanceColor,
      attributes: Object.fromEntries(Object.entries(mesh.geometry.attributes)),
    })),
    geometries: new Set(meshList.map(mesh => mesh.geometry)).size,
    materials: new Set(meshList.map(mesh => mesh.material)).size,
  };
  for (let k = 0; k < 400; k += 1) ambient.update(k * 0.13, DT);
  assert.equal(world.children.length, before.children);
  assert.equal(instancedMeshes(world).length, 4);
  assert.equal(new Set(instancedMeshes(world).map(mesh => mesh.geometry)).size, before.geometries);
  assert.equal(new Set(instancedMeshes(world).map(mesh => mesh.material)).size, before.materials);
  for (const entry of before.meshes) {
    assert.equal(entry.mesh.geometry, entry.geometry);
    assert.equal(entry.mesh.material, entry.material);
    assert.equal(entry.mesh.instanceMatrix, entry.matrix);
    assert.equal(entry.mesh.instanceMatrix.array, entry.matrixArray);
    assert.equal(entry.mesh.instanceColor, entry.color);
    for (const [name, attribute] of Object.entries(entry.attributes)) {
      assert.equal(entry.mesh.geometry.getAttribute(name), attribute, `${entry.mesh.name}.${name} attribute identity stable`);
    }
    assert.equal(entry.mesh.skeleton, undefined);
    assert.equal(entry.mesh.morphTargetInfluences, undefined);
  }
  let plainMeshes = 0;
  world.traverse(object => { if (object.isMesh && !object.isInstancedMesh) plainMeshes += 1; });
  assert.equal(plainMeshes, 0);
});

test('O5 无效 time/dt 不污染矩阵/状态，有效更新可恢复', async () => {
  const { ambient } = await makeAmbient();
  ambient.update(2.0, DT);
  const matrices = matrixSnapshot(ambient);
  const state = stateSnapshot(ambient);
  const stats = ambient.getStats();
  for (const [time, dt] of [
    [NaN, DT], [Infinity, DT], [3.0, NaN], [3.0, Infinity], [3.0, -0.1],
    [undefined, undefined], [null, DT], [3.0, undefined],
  ]) {
    ambient.update(time, dt);
    assert.deepEqual(matrixSnapshot(ambient), matrices, `invalid update(${String(time)}, ${String(dt)}) must not write matrices`);
    assert.deepEqual(stateSnapshot(ambient), state, 'invalid update must not move any state');
    assert.equal(ambient.getStats().lastTime, 2.0);
    assert.equal(ambient.getStats().updateCount, stats.updateCount);
  }
  assert.equal(ambient.getStats().updated, true);
  ambient.update(4.0, DT);
  assert.notDeepEqual(matrixSnapshot(ambient), matrices);
  assert.equal(ambient.getStats().lastTime, 4.0);
  assert.equal(ambient.getStats().updateCount, stats.updateCount + 1);
  for (const mesh of Object.values(ambient.meshes)) {
    for (const value of mesh.instanceMatrix.array) assert.ok(Number.isFinite(value), 'no NaN/Infinity poisons matrices');
  }
});

test('O6 update 与 debug step 等价：同时间序列结果一致', async () => {
  const a = await makeAmbient({ seed: 0x3333 });
  const b = await makeAmbient({ seed: 0x3333 });
  // 帧循环：连续小步推进；debug step：直接调用同时间序列。
  for (let i = 1; i <= 90; i += 1) a.ambient.update(i / 60, DT);
  b.ambient.update(1.5, DT);
  assert.deepEqual(stateSnapshot(a.ambient), stateSnapshot(b.ambient));
  assert.deepEqual(matrixSnapshot(a.ambient), matrixSnapshot(b.ambient));
  // 主循环 / debug step 使用同一绝对时间与 dt 调用签名。
  const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  // R6-A：主循环与 debug step 都通过同一个 advanceSimulation() 使用统一模拟时间 t。
  assert.match(main, /ambientLife\?\.update\(t, dt\);/);
  const advance = main.indexOf('function advanceSimulation(dt, wallDt = dt) {');
  const ambientInAdvance = main.indexOf('ambientLife?.update(t, dt);', advance);
  assert.ok(advance > 0 && ambientInAdvance > advance, 'ambient life is advanced inside the shared simulation step');
  // R6-A：frame 内的更新已收敛到统一 advanceSimulation()，顺序判据改为在该函数体内部检查。
  const advanceStart = advance;
  const frameUpdate = main.indexOf('ambientLife?.update(t, dt);', advanceStart);
  const reefUpdate = main.indexOf('reef?.update(t);', advanceStart);
  const cameraUpdate = main.indexOf('updateCamera(dt);', frameUpdate);
  assert.ok(reefUpdate > 0 && frameUpdate > reefUpdate && frameUpdate < cameraUpdate, 'frame update sits by reef.update before camera/water/render');
  const stepStart = main.indexOf('step: (dt = 1 / 60) =>');
  const stepEnd = main.indexOf('getState();', stepStart);
  const stepAdvance = main.indexOf('advanceSimulation(dt);', stepStart);
  assert.ok(stepStart > 0 && stepAdvance > stepStart && stepAdvance < stepEnd, 'debug step advances the shared simulation');
});

test('O7 固定 seed 常量与布局可复现', async () => {
  assert.equal(AMBIENT_SEED, 0x4b21a7);
  const a = await makeAmbient();
  const b = await makeAmbient({ seed: AMBIENT_SEED });
  const c = await makeAmbient({ seed: AMBIENT_SEED + 1 });
  for (const item of [a, b, c]) item.ambient.update(2.0, DT);
  assert.deepEqual(stateSnapshot(a.ambient), stateSnapshot(b.ambient));
  assert.notDeepEqual(stateSnapshot(a.ambient), stateSnapshot(c.ambient));
  assert.equal(a.ambient.getStats().seed, 0x4b21a7);
  assert.equal(b.ambient.getStats().seed, 0x4b21a7);
  assert.equal(c.ambient.getStats().seed, 0x4b21a8);
  // 模块源码不含隐式时钟/随机源，时间/随机只来自参数与 seed。
  const source = readFileSync(new URL('../src/game/ambient-life.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /Math\.random|Date\.now|performance\.now|new Date\b/);
  assert.doesNotMatch(source, /requestAnimationFrame|setInterval|setTimeout/);
  // 不自建 Mesh（只有 InstancedMesh）、不引入 fish-school / boat / quality 依赖。
  assert.doesNotMatch(source, /new THREE\.Mesh\(/);
  assert.doesNotMatch(source, /from '\.\/fish-school\.js'|from '\.\/boat|from '\.\/quality\.js'/);
});

test('O8 dispose：释放自有几何/材质/attributes，不释放共享鱼几何/材质', async () => {
  const { ambient, world, fishSystem } = await makeAmbient();
  const gullMesh = ambient.meshes.gulls;
  const shadowMesh = ambient.meshes.gullShadows;
  const turtleMesh = ambient.meshes.turtles;
  const fishMesh = ambient.meshes.ambientFish;
  const silver = fishSystem.instancers.find(instancer => instancer.key === 'silver-streamline');
  const owned = [
    gullMesh.geometry, gullMesh.material,
    shadowMesh.geometry, shadowMesh.material,
    turtleMesh.geometry, turtleMesh.material,
  ];
  const disposeCounts = new Map(owned.map(target => [target, 0]));
  for (const target of owned) target.addEventListener('dispose', () => disposeCounts.set(target, disposeCounts.get(target) + 1));
  let sharedGeometryDisposed = 0;
  let sharedMaterialDisposed = 0;
  silver.mesh.geometry.addEventListener('dispose', () => { sharedGeometryDisposed += 1; });
  silver.mesh.material.addEventListener('dispose', () => { sharedMaterialDisposed += 1; });
  const fishMeshDisposed = { count: 0 };
  fishMesh.addEventListener('dispose', () => { fishMeshDisposed.count += 1; });
  const instanceMatrixRef = fishMesh.instanceMatrix;
  const instanceColorRef = fishMesh.instanceColor;
  ambient.update(1.0, DT);
  ambient.dispose();
  for (const target of owned) assert.equal(disposeCounts.get(target), 1, 'owned geometry/material disposed exactly once');
  assert.equal(sharedGeometryDisposed, 0, 'shared silver fish geometry is never disposed');
  assert.equal(sharedMaterialDisposed, 0, 'shared silver fish material is never disposed');
  assert.equal(fishMeshDisposed.count, 1, 'only the ambient fish mesh instance buffers are released');
  assert.equal(fishMesh.geometry, silver.mesh.geometry);
  assert.equal(fishMesh.material, silver.mesh.material);
  assert.equal(fishMesh.instanceMatrix, instanceMatrixRef);
  assert.equal(fishMesh.instanceColor, instanceColorRef);
  assert.equal(instancedMeshes(world).length, 0, 'all four ambient meshes removed from the world');
  // 共享几何/材质仍可继续用于正式鱼群。
  assert.ok(silver.mesh.geometry.getAttribute('position').count > 0);
  assert.equal(silver.mesh.parent, (await getSharedFish()).world);
  const shader = { uniforms: {}, vertexShader: 'void main() {\n#include <begin_vertex>\n}' };
  silver.mesh.material.onBeforeCompile(shader);
  assert.equal(shader.uniforms.uTime, fishSystem.uTime);
  const before = fishSystem.uTime.value;
  fishSystem.update(DT, { x: 0, z: 0, heading: 0, speed: 0 }, 1.25);
  assert.equal(fishSystem.uTime.value, 1.25);
  assert.notEqual(before, 1.25);
  fishSystem.update(DT, { x: 0, z: 0, heading: 0, speed: 0 }, before);
  // 真正的鱼群网格仍在其 world 中。
  assert.ok(silver.mesh.parent === (await getSharedFish()).world);
  // 再次 dispose 安全。
  ambient.dispose();
  assert.equal(fishMeshDisposed.count, 1);
});

test('O9 main.js 接线：start 创建、frame 更新、step 更新、debug API', async () => {
  const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /import \{ createAmbientLife, AMBIENT_SEED \} from '\.\/game\/ambient-life\.js';/);
  assert.match(main, /let ambientLife = null;/);
  const created = main.indexOf('ambientLife = createAmbientLife({');
  const fishAssigned = main.indexOf('fishSystem = fish;');
  const startIndex = main.indexOf('async function start()');
  const loopStartIndex = main.indexOf('ensureFrameLoop()?.resume();', created);
  assert.ok(startIndex > 0 && created > fishAssigned && created > startIndex && created < loopStartIndex, 'created in start() after fishSystem, before the loop is driven');
  const createBlock = main.slice(created, main.indexOf('});', created));
  assert.match(createBlock, /world,/);
  assert.match(createBlock, /islands,/);
  assert.match(createBlock, /reefPlan: reef\?\.plan,/);
  assert.match(createBlock, /fishSources: fishSystem\.instancers,/);
  assert.match(createBlock, /seed: AMBIENT_SEED,/);
  assert.match(main, /getAmbientLifeStats: \(\) => ambientLife\?\.getStats\(\) \?\? null,/);
  assert.match(main, /getAmbientLifeState: \(\) => ambientLife\?\.getState\(\) \?\? null,/);
  // 既有语句保留（只新增行）。
  assert.match(main, /fishSystem\?\.update\(dt, boat, t\);/);
  assert.match(main, /reef\?\.update\(t\);/);
  assert.match(main, /updateWater\(ocean, t, boat\);/);
  assert.match(main, /stepBoat\(boat, \{ \.\.\.sailing, dt, boost \}, \{ obstacles, buoys, getWaterDepth: getWaterDepthAt \}\);/);
  // ambient-life 模块不修改既有系统的配置/质量档。
  const quality = readFileSync(new URL('../src/game/quality.js', import.meta.url), 'utf8');
  assert.match(quality, /fishPerSchool/);
  const ambientSource = readFileSync(new URL('../src/game/ambient-life.js', import.meta.url), 'utf8');
  assert.match(ambientSource, /export function createAmbientLife/);
  assert.match(ambientSource, /export function update|function update\(time, dt\)/);
});

// ===========================================================================
// ECO-BIRDS-01：海鸥事件响应（独立纯时间逻辑，不接主循环）
// ===========================================================================

const EVENT_INDICES = [0, 2, 3];
const DEFAULT_INDICES = [1, 4];
const EVENT_CENTER = { x: 30, z: 22 };
const EVENT_START = 10;
const EVENT_END = EVENT_START + 45;
const EVENT_OPTION = { schoolId: 1, ...EVENT_CENTER, startTime: EVENT_START };
const GULL_SNAPSHOT_KEYS = ['index', 'route', 'routeId', 'x', 'y', 'z', 'heading', 'theta', 'distance', 'phase', 'phaseOffset', 'wingPhase', 'altitudeBase', 'altitudeAmplitude', 'scale'];
const SHADOW_SNAPSHOT_KEYS = ['index', 'x', 'y', 'z', 'heading', 'scaleX', 'scaleZ', 'alpha', 'opacity'];

function wrapAngle(value) {
  let wrapped = value % (Math.PI * 2);
  if (wrapped < 0) wrapped += Math.PI * 2;
  return wrapped;
}

function gullOnlyAmbient(seed = AMBIENT_SEED) {
  return createAmbientLife({ world: new THREE.Scene(), islands: ISLANDS, seed });
}

function gullSnapshot(ambient) {
  const state = ambient.getState();
  return {
    gullState: state.gulls.map(gull => Object.fromEntries(GULL_SNAPSHOT_KEYS.map(key => [key, gull[key]]))),
    shadowState: state.gullShadows.map(shadow => Object.fromEntries(SHADOW_SNAPSHOT_KEYS.map(key => [key, shadow[key]]))),
    gullMatrix: Array.from(ambient.meshes.gulls.instanceMatrix.array),
    shadowMatrix: Array.from(ambient.meshes.gullShadows.instanceMatrix.array),
    shadowAlpha: Array.from(ambient.meshes.gullShadows.geometry.getAttribute('aShadowAlpha').array),
    wingPhase: Array.from(ambient.meshes.gulls.geometry.getAttribute('aFlapPhase').array),
    uTime: ambient.uTime.value,
  };
}

function gullHash(ambient, time) {
  return createHash('sha256').update(JSON.stringify({ time, data: gullSnapshot(ambient) })).digest('hex');
}

function eventGulls(ambient) {
  return ambient.getState().gulls;
}

function eventShadows(ambient) {
  return ambient.getState().gullShadows;
}

const DEFAULT_GULL_BASELINE = [
  [4923815, 0, '3b5ff0224c983edadd081d08192b8c74544e189b5f8855a1fe9fb3d5819ff5f9'],
  [4923815, 0.016666666666666666, '5e2f5aabbab87b0da03ff9df404026b80f252c84abb0ad8a04e806a72cf3b1e9'],
  [4923815, 0.5, '7d77db63514959b87a0063f08a07dd850e67b35e4f3afa19f196d530bbe69222'],
  [4923815, 1, '085c7b906052558615f33325b7731370cdee15e4083eba583c1174b246c5b47b'],
  [4923815, 2.5, '76774695f40a1efb1e4c6b7f642b74b2e671544c5fd14bd57e004d9651815c15'],
  [4923815, 6, '9e3126cfc292e5610395d7635fbb6b94fbc4dc5c3f26030d920d6005a32a4872'],
  [4923815, 12, 'a075345411bdca25e14a7cf1547c5356784a69753cadec39d2371ec25be26f41'],
  [4923815, 20.25, '84608397a7b2474f813c2b0bebce08aaee6e951aab22755f96e75b77e3d07ea2'],
  [4923815, 33, 'c9074622c28e903c53f2211248f9bdbcdcb1663055128a794b2f4daecd298960'],
  [4923815, 44.999, '338f83fe98a11395ec906e358e29f074b6abc89d685feddadc3c72e854bb1ace'],
  [4923815, 45, 'e03ccedb1bf8973aa94ff10ce0b8195c5ebcd26bfa184e17a865e391ab6c02ef'],
  [4923815, 100, '35ae44317c987a557836f16e8d7b47b3311d75f0f4f29416062b93a58254a4f7'],
  [4923815, 480, '6371f4981e5e523ab1ed1fe401962db3a03e78b43b8c8ac6f558719df7b81f48'],
  [4923815, 1000, 'df1e1b05af216669871468e5bf8233f269d6c007b7be516d5c5692be947b1352'],
  [4660, 0, 'b070a634062d886750d0eecdfad9992ad19c60ce7aeaef62292948f796593edf'],
  [4660, 0.016666666666666666, '2dc591212bbdfe003063b44c733062315e0d1ccb1ed659c5a509660019ac8d59'],
  [4660, 0.5, '61c517f6aa56277bc0525235360c0a6ba5cd4254d827036849b9a9774f5d7a1d'],
  [4660, 1, 'adbbdf3564aaaef07207ee6af79cfb56e145c2306e388b0867b1635b7952e735'],
  [4660, 2.5, 'a213b7198c4671da299202cc2e116abd7a121db00f0d2a011bf9aa6c52d5aa7c'],
  [4660, 6, 'da0c271b3381bab25718fb28272827bcbbfb912f19622518acb4606f08a212f9'],
  [4660, 12, 'f108ad57e2f77c578ed633df54434a2754bf0f261d125bc9d28915eec1a6421d'],
  [4660, 20.25, '509b52057eb716aceef62b46edcb9126e9658b6e565f0232ed3baab1aa7ac949'],
  [4660, 33, 'a1736e52cf36a638a95e3bdcd08a22fbdfe09b7d36e1f7c63c4e9c31c75dfb92'],
  [4660, 44.999, 'a6e51e1e5461311f231112382836bd6ba8ffc2cc30f5435f2d6b3ccd1af4f029'],
  [4660, 45, '21d603077942214ade2485fd9e714b1642254119b12e627274dab464687b35f1'],
  [4660, 100, '0512fca43706340b5f1cb8d77a0f5b020172a7c677d08d336b024452156d17f2'],
  [4660, 480, '9d33f64a3fcc7f63517d7a0697d64b14a7e2ed1b1c35b6f16a042e435f6b6fa4'],
  [4660, 1000, 'cdfc7aee1b1f72b5261475d7c78c79c7b78fbbdeb0a83ab3ddbc856251a41e41'],
  [0, 0, 'd6f78b04508f788f9de398a3a97eb6fb11f34ffe6909a9986bd97af50dfbd558'],
  [0, 0.016666666666666666, '1852dd1c509e7684f691245b9bacff38a073f99fbd17123fde7f3ec32a994da4'],
  [0, 0.5, '21d8d65e8acb360eb9a030976e51c5e9ee9114b84711ab46905619bb144aa00f'],
  [0, 1, '93a61b86049afd28319e887f43d3122d75d04191c3cc53c82b07e883e2062270'],
  [0, 2.5, 'c0778939c1dd7b19412e0e5186dd665a173c7fea5ce13ab6fcd5e5c268276894'],
  [0, 6, 'ed0bfc775f0839099368c61ac183aee9c0cad7e66d2e598536123d620e40c6b3'],
  [0, 12, '0400cf382f221d6484c20e9adf177d7cfbae603f3dfe0be115ab1b088362e7db'],
  [0, 20.25, 'c9edd8fa09e9863ec533b29536d45ad95f15864ae05f90eeb71445ca69ba26fb'],
  [0, 33, '286f811cb691a25ecae21bd117a938fa45eb16ac95531d2fda2cbacac68d37a7'],
  [0, 44.999, 'eb2ec8d115f1df6cbf10d9c6cecaf7f014cfc795366e79e265f84292f4080dfa'],
  [0, 45, '55097fe55b623d7a82806f2570c4b1ca19c2d70885add1b15181005f549acdf1'],
  [0, 100, 'cb5815d19b3a438d8184b484ab8ecde301261c9e47b05723e8d3b65cb9fa9636'],
  [0, 480, '7a3ad674988634f12a7ec9f1bf12fa01a3f025b2078c2ffd95cc77102929d957'],
  [0, 1000, 'a24a9dba55088f7b4109783bf1d0c24bd3889a921bf263dcca787445a346bce5'],
  [4294967295, 0, '5ac7d541c7d74e75b590da014bb3bc3ea7ddb752087fa99126751ec382374832'],
  [4294967295, 0.016666666666666666, 'd4785067d4de69e080f8b530f266e303fc5ab3d5e400f0b1ba3198051e5e47f0'],
  [4294967295, 0.5, '608e7de41bb859f71e8de44d55ab7c9cfe7fb6d559124ed44a043cf61c142299'],
  [4294967295, 1, '5f8e0ddb8a68a74dc7a4bdc5661791a89a7972e578a8b5bcfbc4a690b2d4d038'],
  [4294967295, 2.5, 'ee4c27b5d7a582d80af260f4d733d439845cd28bcd90270a3c459a7232202d18'],
  [4294967295, 6, '3e3515e9f3003bd4ef6fb598921fd98e3f96205a7ec9b0fa9de5adb389df267d'],
  [4294967295, 12, 'fdc84903e2d304ced730623ee495ff061ec4fe18f317efddbf757ef9afd0dcea'],
  [4294967295, 20.25, '17bd7b24f2f47e3cbd5d44a98bc2eaffdfd854c30717e99134f69c9e2a7bc6a6'],
  [4294967295, 33, '36c703e61de2b7004f5d7a28ec475118b82ddab2b126d35a1ff9704be35acb28'],
  [4294967295, 44.999, '88c4455b7d8f070555d20e76b395d75690855009da3ddaa65547aba87de2ea93'],
  [4294967295, 45, 'd62da6fb0c81f2a1a5dbab44db010379e05e26a58a2cd1ead98187ba6748ee3b'],
  [4294967295, 100, '6c458126e2293a897287d2de4cec82b9fbc92f931835e5e5195b73b8100e0648'],
  [4294967295, 480, '5a8de4d065eeac580311e4ebd0e65a86fda0a19ffeab8cc40345521455f91a68'],
  [4294967295, 1000, '24a7f13a229eb0aa03e27f15ad7332d16a5a805aad63ca8f55a5f6c7b1b1f0d8'],
];

test('EC1 海鸥默认无覆盖轨迹与修改前多seed/多时刻基线逐位一致', () => {
  const bySeed = new Map();
  for (const [seed, time, expected] of DEFAULT_GULL_BASELINE) {
    if (!bySeed.has(seed)) bySeed.set(seed, []);
    bySeed.get(seed).push([time, expected]);
  }
  for (const [seed, cases] of bySeed) {
    const ambient = gullOnlyAmbient(seed);
    for (const [time, expected] of cases) {
      ambient.update(time, 0);
      assert.equal(gullHash(ambient, time), expected, `default gull output seed=${seed} t=${time}`);
    }
    ambient.dispose();
  }
});

test('EC2 GULL_ASSIGNMENTS与AMBIENT_SEED冻结，事件只选择0/2/3', async () => {
  assert.equal(AMBIENT_SEED, 0x4b21a7);
  assert.deepEqual(GULL_ASSIGNMENTS, [
    { route: 0, phase: 0.02 }, { route: 0, phase: 0.44 }, { route: 1, phase: 0.18 },
    { route: 2, phase: 0.04 }, { route: 2, phase: 0.56 },
  ]);
  const { ambient } = await makeAmbient();
  assert.deepEqual(ambient.getGullEventOverride(), null);
  assert.equal(ambient.setGullEventOverride({ ...EVENT_OPTION }), true);
  assert.equal(ambient.setGullEventOverride({ ...EVENT_OPTION, schoolId: 2 }), false);
  assert.deepEqual(ambient.getGullEventOverride(), EVENT_OPTION);
  const copy = ambient.getGullEventOverride();
  copy.x = -90;
  copy.schoolId = 5;
  assert.deepEqual(ambient.getGullEventOverride(), EVENT_OPTION);
  assert.equal(ambient.clearGullEventOverride(2), false);
  assert.equal(ambient.clearGullEventOverride(1), true);
  assert.equal(ambient.clearGullEventOverride(1), false);
  assert.equal(ambient.getGullEventOverride(), null);
});

test('EC3 事件参数严格校验，非法输入不改变已设置槽位', async () => {
  const { ambient } = await makeAmbient();
  for (const schoolId of [0, 6, -1, 1.5, '1', null, undefined]) {
    assert.equal(ambient.setGullEventOverride({ ...EVENT_OPTION, schoolId }), false);
  }
  for (const target of [null, undefined, [], {}]) {
    assert.equal(ambient.setGullEventOverride(target), false);
  }
  assert.equal(ambient.setGullEventOverride({ schoolId: 1, x: 1, startTime: 10 }), false);
  assert.equal(ambient.setGullEventOverride({ schoolId: 1, z: 1, startTime: 10 }), false);
  for (const target of [{ x: NaN, z: 0 }, { x: 0, z: Infinity }]) {
    assert.equal(ambient.setGullEventOverride({ ...EVENT_OPTION, ...target }), false);
  }
  for (const startTime of [-1, NaN, Infinity, -Infinity, '0', undefined]) {
    assert.equal(ambient.setGullEventOverride({ ...EVENT_OPTION, startTime }), false);
  }
  for (const x of [-98.001, 98.001]) assert.equal(ambient.setGullEventOverride({ ...EVENT_OPTION, x }), false);
  for (const z of [-98.001, 98.001]) assert.equal(ambient.setGullEventOverride({ ...EVENT_OPTION, z }), false);
  assert.equal(ambient.getGullEventOverride(), null);
  assert.equal(ambient.setGullEventOverride({ ...EVENT_OPTION, x: -98, z: 98, startTime: 0 }), true);
  const saved = { schoolId: 1, x: -98, z: 98, startTime: 0 };
  assert.equal(ambient.setGullEventOverride({ ...EVENT_OPTION, schoolId: 0 }), false);
  assert.deepEqual(ambient.getGullEventOverride(), saved);
  assert.equal(ambient.setGullEventOverride({ ...saved, schoolId: 1, x: 50, z: -50, startTime: 2 }), true);
  assert.deepEqual(ambient.getGullEventOverride(), { schoolId: 1, x: 50, z: -50, startTime: 2 });
});

test('EC4 事件期间只有0/2/3偏离默认，1/4轨迹、影子、矩阵逐位不变', async () => {
  const a = await makeAmbient();
  const b = await makeAmbient();
  b.ambient.setGullEventOverride({ ...EVENT_OPTION });
  for (const time of [EVENT_START, EVENT_START + DT, EVENT_START + 6, EVENT_START + 14, EVENT_START + 23, EVENT_START + 30, EVENT_END - 0.001, EVENT_END, EVENT_END + 5]) {
    a.ambient.update(time, DT);
    b.ambient.update(time, DT);
    const baseline = stateSnapshot(a.ambient);
    const current = stateSnapshot(b.ambient);
    for (const index of DEFAULT_INDICES) {
      assert.deepEqual(current.gulls[index], baseline.gulls[index], `default gull ${index} at t=${time}`);
      assert.deepEqual(current.gullShadows[index], baseline.gullShadows[index], `default shadow ${index} at t=${time}`);
      for (const key of ['gulls', 'gullShadows']) {
        const aMatrix = a.ambient.meshes[key].instanceMatrix.array;
        const bMatrix = b.ambient.meshes[key].instanceMatrix.array;
        assert.deepEqual(Array.from(bMatrix.slice(index * 16, index * 16 + 16)), Array.from(aMatrix.slice(index * 16, index * 16 + 16)));
      }
    }
    if (time > EVENT_START && time < EVENT_END) {
      for (const index of EVENT_INDICES) {
        assert.ok(
          current.gulls[index].x !== baseline.gulls[index].x || current.gulls[index].z !== baseline.gulls[index].z,
          `event gull ${index} should differ from default at t=${time}`,
        );
      }
    }
    if (time === EVENT_END) {
      assert.deepEqual(current.gulls, baseline.gulls);
      assert.equal(b.ambient.getGullEventOverride(), null, 'natural end clears the event slot');
      assert.deepEqual(matrixSnapshot(b.ambient), matrixSnapshot(a.ambient));
    }
  }
});

test('EC5 觅食阶段三鸥半径8、速度4、均匀相位且目标中心正确', async () => {
  const { ambient } = await makeAmbient();
  ambient.setGullEventOverride({ ...EVENT_OPTION });
  ambient.update(EVENT_START + 20, DT);
  const gulls = eventGulls(ambient);
  const angles = [];
  for (const index of EVENT_INDICES) {
    const gull = gulls[index];
    const radius = Math.hypot(gull.x - EVENT_CENTER.x, gull.z - EVENT_CENTER.z);
    assert.ok(Math.abs(radius - 8) < 1e-9, `gull ${index} orbit radius ${radius}`);
    assert.ok(gull.y >= GULL_MIN_HEIGHT && gull.y <= GULL_MAX_HEIGHT);
    angles.push(Math.atan2(gull.z - EVENT_CENTER.z, gull.x - EVENT_CENTER.x));
  }
  angles.sort((a, b) => a - b);
  for (let i = 0; i < 3; i += 1) {
    const delta = wrapAngle(angles[(i + 1) % 3] - angles[i]);
    assert.ok(Math.abs(delta - (Math.PI * 2 / 3)) < 1e-9, `phase gap ${delta}`);
  }
  const t0 = EVENT_START + 20;
  ambient.update(t0 + 0.05, DT);
  const gulls2 = eventGulls(ambient);
  for (const index of EVENT_INDICES) {
    const a = gulls[index];
    const b = gulls2[index];
    const distance = Math.hypot(b.x - a.x, b.z - a.z);
    assert.ok(Math.abs(distance / 0.05 - GULL_SPEED) < 0.08, `gull ${index} orbit speed ${distance / 0.05}`);
    const dx = (b.x - a.x) / distance;
    const dz = (b.z - a.z) / distance;
    assert.ok(Math.sin(b.heading) * dx + Math.cos(b.heading) * dz > 0.999, `gull ${index} orbit heading tangent`);
  }
});

test('EC6 0–12聚集、12–33环绕、33–45散去在边界切换且入口无瞬移', async () => {
  const baseline = await makeAmbient();
  const { ambient } = await makeAmbient();
  ambient.setGullEventOverride({ ...EVENT_OPTION });
  ambient.update(EVENT_START, DT);
  baseline.ambient.update(EVENT_START, DT);
  assert.deepEqual(eventGulls(ambient), eventGulls(baseline.ambient), 'at event start equal default');
  const atStart = eventGulls(ambient);
  ambient.update(EVENT_START + 0.01, DT);
  for (const index of EVENT_INDICES) {
    const b = eventGulls(ambient)[index];
    const a = atStart[index];
    assert.ok(Math.hypot(b.x - a.x, b.z - a.z) < 1, `gull ${index} entry jumps`);
  }
  for (const elapsed of [12, 20, 33]) {
    const time = EVENT_START + elapsed;
    ambient.update(time, DT);
    for (const index of EVENT_INDICES) {
      const gull = eventGulls(ambient)[index];
      const radius = Math.hypot(gull.x - EVENT_CENTER.x, gull.z - EVENT_CENTER.z);
      assert.ok(Math.abs(radius - 8) < 1e-9, `gull ${index} orbit radius at elapsed ${elapsed}: ${radius}`);
    }
  }
  ambient.update(EVENT_END - 0.001, DT);
  baseline.ambient.update(EVENT_END - 0.001, DT);
  assert.notDeepEqual(eventGulls(ambient), eventGulls(baseline.ambient), 'dispersal still moving before 45');
  ambient.update(EVENT_END, DT);
  baseline.ambient.update(EVENT_END, DT);
  assert.deepEqual(eventGulls(ambient), eventGulls(baseline.ambient));
  assert.deepEqual(gullSnapshot(ambient), gullSnapshot(baseline.ambient));
});

test('EC7 45秒自然结束后默认轨迹连续，影子随事件海鸥位置高度朝向计算', async () => {
  const baseline = await makeAmbient();
  const { ambient } = await makeAmbient();
  ambient.setGullEventOverride({ ...EVENT_OPTION });
  ambient.update(EVENT_START + 20, DT);
  const gulls = eventGulls(ambient);
  const shadows = eventShadows(ambient);
  for (const index of EVENT_INDICES) {
    const gull = gulls[index];
    const shadow = shadows[index];
    assert.equal(shadow.x, gull.x);
    assert.equal(shadow.z, gull.z);
    assert.equal(shadow.heading, gull.heading);
    assert.equal(shadow.y, gullShadowYAt(gull.x, gull.z, ISLANDS));
    assert.equal(shadow.scaleX, gullShadowSizeAt(gull.y));
    assert.equal(shadow.scaleZ, gullShadowSizeAt(gull.y) * SHADOW_ASPECT);
    assert.equal(shadow.alpha, gullShadowAlphaAt(gull.y));
    assert.equal(shadow.opacity, SHADOW_MATERIAL_OPACITY * gullShadowAlphaAt(gull.y));
  }
  ambient.update(EVENT_END - 0.001, DT);
  const beforeEnd = eventGulls(ambient);
  ambient.update(EVENT_END, DT);
  baseline.ambient.update(EVENT_END, DT);
  assert.deepEqual(eventGulls(ambient), eventGulls(baseline.ambient));
  for (const index of EVENT_INDICES) {
    const a = beforeEnd[index];
    const b = eventGulls(ambient)[index];
    assert.ok(Math.hypot(a.x - b.x, a.z - b.z) < GULL_SPEED * 0.01, 'no jump into default at 45');
  }
});

test('EC8 提前clear后当前时刻不跳变，2模拟秒内恢复默认并可释放槽位', async () => {
  const baseline = await makeAmbient();
  const { ambient } = await makeAmbient();
  ambient.setGullEventOverride({ ...EVENT_OPTION });
  const clearTime = EVENT_START + 7;
  ambient.update(clearTime, DT);
  baseline.ambient.update(clearTime, DT);
  const before = stateSnapshot(ambient);
  assert.equal(ambient.clearGullEventOverride(1), true);
  assert.equal(ambient.getGullEventOverride(), null);
  ambient.update(clearTime, DT);
  assert.deepEqual(eventGulls(ambient), before.gulls, 'clear keeps current event position');
  ambient.update(clearTime + DT, DT);
  for (const index of EVENT_INDICES) {
    const a = before.gulls[index];
    const b = eventGulls(ambient)[index];
    assert.ok(Math.hypot(b.x - a.x, b.z - a.z) < 1, `clear return jumps at gull ${index}`);
  }
  ambient.update(clearTime + 2, DT);
  baseline.ambient.update(clearTime + 2, DT);
  assert.deepEqual(eventGulls(ambient), eventGulls(baseline.ambient));
  assert.deepEqual(gullSnapshot(ambient), gullSnapshot(baseline.ambient));
  assert.equal(ambient.setGullEventOverride({ ...EVENT_OPTION, schoolId: 5, startTime: clearTime + 2 }), true);
});

test('EC9 环绕阶段提前clear同样在2秒内平滑回归；错误ID不错误清理', async () => {
  const baseline = await makeAmbient();
  const { ambient } = await makeAmbient();
  ambient.setGullEventOverride({ ...EVENT_OPTION });
  const clearTime = EVENT_START + 20;
  ambient.update(clearTime, DT);
  baseline.ambient.update(clearTime, DT);
  const before = eventGulls(ambient);
  assert.equal(ambient.clearGullEventOverride(5), false);
  assert.notEqual(ambient.getGullEventOverride(), null);
  assert.equal(ambient.clearGullEventOverride(1), true);
  ambient.update(clearTime, DT);
  assert.deepEqual(eventGulls(ambient), before);
  ambient.update(clearTime + 1, DT);
  ambient.update(clearTime + 2, DT);
  baseline.ambient.update(clearTime + 2, DT);
  assert.deepEqual(eventGulls(ambient), eventGulls(baseline.ambient));
  assert.deepEqual(gullSnapshot(ambient), gullSnapshot(baseline.ambient));
});

test('EC10 不同帧率/调用步长到同一绝对时间输出一致，提前clear后过渡也一致', async () => {
  const a = await makeAmbient();
  const b = await makeAmbient();
  const c = await makeAmbient();
  a.ambient.setGullEventOverride({ ...EVENT_OPTION });
  b.ambient.setGullEventOverride({ ...EVENT_OPTION });
  c.ambient.setGullEventOverride({ ...EVENT_OPTION });
  for (let i = 1; i <= 30 * 20; i += 1) a.ambient.update(i / 30, 1 / 30);
  for (let i = 1; i <= 60 * 20; i += 1) b.ambient.update(i / 60, 1 / 60);
  c.ambient.update(20, DT);
  assert.deepEqual(stateSnapshot(a.ambient), stateSnapshot(c.ambient));
  assert.deepEqual(stateSnapshot(b.ambient), stateSnapshot(c.ambient));
  assert.deepEqual(matrixSnapshot(a.ambient), matrixSnapshot(c.ambient));
  assert.deepEqual(matrixSnapshot(b.ambient), matrixSnapshot(c.ambient));
  for (const item of [a, b]) item.ambient.clearGullEventOverride(1);
  a.ambient.update(20 + 1, DT);
  b.ambient.update(20 + 1, DT);
  assert.deepEqual(stateSnapshot(a.ambient), stateSnapshot(b.ambient));
  assert.deepEqual(matrixSnapshot(a.ambient), matrixSnapshot(b.ambient));
});

test('EC11 事件期间资源引用、实例数量、drawCalls与海洋生物统计不变', async () => {
  const { ambient, world } = await makeAmbient();
  const beforeStats = ambient.getStats();
  const refs = {
    children: world.children.length,
    gullGeometry: ambient.meshes.gulls.geometry,
    gullMaterial: ambient.meshes.gulls.material,
    shadowGeometry: ambient.meshes.gullShadows.geometry,
    shadowMaterial: ambient.meshes.gullShadows.material,
    gullMatrix: ambient.meshes.gulls.instanceMatrix,
    gullMatrixArray: ambient.meshes.gulls.instanceMatrix.array,
    shadowMatrix: ambient.meshes.gullShadows.instanceMatrix,
    shadowMatrixArray: ambient.meshes.gullShadows.instanceMatrix.array,
    shadowAlpha: ambient.meshes.gullShadows.geometry.getAttribute('aShadowAlpha').array,
    wing: ambient.meshes.gulls.geometry.getAttribute('aFlapPhase').array,
  };
  ambient.setGullEventOverride({ ...EVENT_OPTION });
  for (let frame = 1; frame <= 600; frame += 1) {
    ambient.update(EVENT_START + frame / 60, 1 / 60);
    if (frame === 300) ambient.clearGullEventOverride(1);
  }
  assert.equal(world.children.length, refs.children);
  assert.equal(instancedMeshes(world).length, 4);
  assert.equal(ambient.meshes.gulls.count, 5);
  assert.equal(ambient.meshes.gullShadows.count, 5);
  assert.equal(ambient.meshes.gulls.geometry, refs.gullGeometry);
  assert.equal(ambient.meshes.gulls.material, refs.gullMaterial);
  assert.equal(ambient.meshes.gullShadows.geometry, refs.shadowGeometry);
  assert.equal(ambient.meshes.gullShadows.material, refs.shadowMaterial);
  assert.equal(ambient.meshes.gulls.instanceMatrix, refs.gullMatrix);
  assert.equal(ambient.meshes.gulls.instanceMatrix.array, refs.gullMatrixArray);
  assert.equal(ambient.meshes.gullShadows.instanceMatrix, refs.shadowMatrix);
  assert.equal(ambient.meshes.gullShadows.instanceMatrix.array, refs.shadowMatrixArray);
  assert.equal(ambient.meshes.gullShadows.geometry.getAttribute('aShadowAlpha').array, refs.shadowAlpha);
  assert.equal(ambient.meshes.gulls.geometry.getAttribute('aFlapPhase').array, refs.wing);
  const afterStats = ambient.getStats();
  assert.equal(afterStats.gullCount, 5);
  assert.equal(afterStats.gullShadowCount, 5);
  assert.equal(afterStats.drawCalls.main, beforeStats.drawCalls.main);
  assert.equal(afterStats.drawCalls.underwater, beforeStats.drawCalls.underwater);
  assert.equal(afterStats.drawCalls.main, 4);
  assert.equal(afterStats.drawCalls.underwater, 2);
  assert.equal(afterStats.triangles.main, beforeStats.triangles.main);
  assert.equal(afterStats.triangles.underwater, beforeStats.triangles.underwater);
  let plain = 0;
  world.traverse(object => { if (object.isMesh && !object.isInstancedMesh) plain += 1; });
  assert.equal(plain, 0);
});

test('EC12 事件开始时未来startTime不提前生效，源模块无系统时钟/定时器/新资源创建', async () => {
  const baseline = await makeAmbient();
  const { ambient } = await makeAmbient();
  ambient.setGullEventOverride({ ...EVENT_OPTION, startTime: EVENT_START + 10 });
  baseline.ambient.update(EVENT_START + 2, DT);
  ambient.update(EVENT_START + 2, DT);
  assert.deepEqual(eventGulls(ambient), eventGulls(baseline.ambient));
  ambient.update(EVENT_START + 10, DT);
  baseline.ambient.update(EVENT_START + 10, DT);
  assert.deepEqual(eventGulls(ambient), eventGulls(baseline.ambient), 'start moment joins smoothly');
  ambient.update(EVENT_START + 11, DT);
  assert.notDeepEqual(eventGulls(ambient), eventGulls(baseline.ambient));
  const beforeStart = await makeAmbient();
  const defaultBeforeStart = await makeAmbient();
  beforeStart.ambient.setGullEventOverride({ ...EVENT_OPTION, startTime: 100 });
  beforeStart.ambient.update(20, DT);
  defaultBeforeStart.ambient.update(20, DT);
  assert.deepEqual(eventGulls(beforeStart.ambient), eventGulls(defaultBeforeStart.ambient));
  assert.equal(beforeStart.ambient.clearGullEventOverride(1), true);
  beforeStart.ambient.update(21, DT);
  defaultBeforeStart.ambient.update(21, DT);
  assert.deepEqual(eventGulls(beforeStart.ambient), eventGulls(defaultBeforeStart.ambient));
  const atStart = await makeAmbient();
  const atStartDefault = await makeAmbient();
  atStart.ambient.setGullEventOverride({ ...EVENT_OPTION, startTime: EVENT_START });
  atStart.ambient.update(EVENT_START, DT);
  atStartDefault.ambient.update(EVENT_START, DT);
  assert.equal(atStart.ambient.clearGullEventOverride(1), true);
  atStart.ambient.update(EVENT_START + 1, DT);
  atStartDefault.ambient.update(EVENT_START + 1, DT);
  assert.deepEqual(eventGulls(atStart.ambient), eventGulls(atStartDefault.ambient));
  const source = readFileSync(new URL('../src/game/ambient-life.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /Date\.now|performance\.now|setInterval\s*\(|setTimeout\s*\(/);
});

test('EC13 聚集、散去和提前clear均按smoothstep曲线混合，阶段边界不是突变', async () => {
  const smooth = u => {
    const t = Math.min(1, Math.max(0, u));
    return t * t * (3 - 2 * t);
  };
  const slotByIndex = new Map([[0, 0], [2, 1], [3, 2]]);
  const base = await makeAmbient();
  const { ambient } = await makeAmbient();
  ambient.setGullEventOverride({ ...EVENT_OPTION });
  for (const [elapsed, w, orbitFirst] of [[3, smooth(3 / 12), false], [36, smooth(3 / 12), true]]) {
    const time = EVENT_START + elapsed;
    base.ambient.update(time, DT);
    ambient.update(time, DT);
    const defaultGulls = eventGulls(base.ambient);
    const eventGullsNow = eventGulls(ambient);
    for (const [index, slot] of slotByIndex) {
      const angle = wrapAngle(slot * (Math.PI * 2 / 3) + (GULL_SPEED / 8) * elapsed);
      const orbitX = EVENT_CENTER.x + Math.cos(angle) * 8;
      const orbitZ = EVENT_CENTER.z + Math.sin(angle) * 8;
      const expectedX = orbitFirst
        ? orbitX + (defaultGulls[index].x - orbitX) * w
        : defaultGulls[index].x + (orbitX - defaultGulls[index].x) * w;
      const expectedZ = orbitFirst
        ? orbitZ + (defaultGulls[index].z - orbitZ) * w
        : defaultGulls[index].z + (orbitZ - defaultGulls[index].z) * w;
      assert.ok(Math.abs(eventGullsNow[index].x - expectedX) < 1e-9, `smooth x index ${index} elapsed ${elapsed}`);
      assert.ok(Math.abs(eventGullsNow[index].z - expectedZ) < 1e-9, `smooth z index ${index} elapsed ${elapsed}`);
    }
  }
  const clearAmbient = await makeAmbient();
  const clearDefault = await makeAmbient();
  clearAmbient.ambient.setGullEventOverride({ ...EVENT_OPTION });
  const clearTime = EVENT_START + 20;
  clearAmbient.ambient.update(clearTime, DT);
  clearDefault.ambient.update(clearTime, DT);
  const before = eventGulls(clearAmbient.ambient);
  clearAmbient.ambient.clearGullEventOverride(1);
  const later = clearTime + 0.5;
  clearAmbient.ambient.update(later, DT);
  clearDefault.ambient.update(later, DT);
  const w = smooth(0.5 / 2);
  for (const index of EVENT_INDICES) {
    const expectedX = before[index].x + (eventGulls(clearDefault.ambient)[index].x - before[index].x) * w;
    const expectedZ = before[index].z + (eventGulls(clearDefault.ambient)[index].z - before[index].z) * w;
    assert.ok(Math.abs(eventGulls(clearAmbient.ambient)[index].x - expectedX) < 1e-9, `clear smooth x index ${index}`);
    assert.ok(Math.abs(eventGulls(clearAmbient.ambient)[index].z - expectedZ) < 1e-9, `clear smooth z index ${index}`);
  }
});

test('EC14 新局resetGullEventOverride立即清活动覆盖与退出过渡，并在simulationTime=0重写默认输出', async () => {
  const baseline = await makeAmbient();
  const { ambient } = await makeAmbient();
  ambient.setGullEventOverride({ ...EVENT_OPTION });
  ambient.update(EVENT_START + 5, DT);
  assert.notEqual(ambient.getGullEventOverride(), null);
  assert.equal(ambient.clearGullEventOverride(1), true, 'create an active early-return transition first');
  ambient.update(EVENT_START + 5.5, DT);
  assert.equal(ambient.resetGullEventOverride(0), true);
  assert.equal(ambient.getGullEventOverride(), null);
  baseline.ambient.update(0, DT);
  assert.deepEqual(eventGulls(ambient), eventGulls(baseline.ambient));
  assert.deepEqual(eventShadows(ambient), eventShadows(baseline.ambient));
  assert.deepEqual(
    Array.from(ambient.meshes.gulls.instanceMatrix.array),
    Array.from(baseline.ambient.meshes.gulls.instanceMatrix.array),
  );
  assert.deepEqual(
    Array.from(ambient.meshes.gullShadows.instanceMatrix.array),
    Array.from(baseline.ambient.meshes.gullShadows.instanceMatrix.array),
  );
  ambient.update(1, DT);
  baseline.ambient.update(1, DT);
  assert.deepEqual(eventGulls(ambient), eventGulls(baseline.ambient), 'no stale exit transition resumes');
  assert.deepEqual(eventShadows(ambient), eventShadows(baseline.ambient));
  assert.deepEqual(
    Array.from(ambient.meshes.gulls.instanceMatrix.array),
    Array.from(baseline.ambient.meshes.gulls.instanceMatrix.array),
  );
});
