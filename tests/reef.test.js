import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  planReef,
  REEF_SPECIES,
  CORAL_TYPES,
  REEF_COUNTS,
  REEF_SWAY,
  REEF_CLEARANCE,
  createReef,
  createReefGeometry,
  createReefPlatformGeometry,
  triangleCount,
  isReefSiteAvailable,
  harborRouteDistance,
  nearestBuoyDistance,
} from '../src/game/reef.js';
import { ISLANDS, createSceneWorld } from '../src/game/scene.js';
import { ISLAND_LAYOUTS, PORT_LAYOUT, HARBOR_ROUTE } from '../src/game/scene-art.js';
import { groundHeightAt } from '../src/game/island-terrain.js';
import { seabedHeightAt, shoreDistanceAt } from '../src/game/seabed-field.js';
import { START_POSITION } from '../src/game/boat.js';

const layouts = { port: PORT_LAYOUT, coral: ISLAND_LAYOUTS.coral, rock: ISLAND_LAYOUTS.rock, sand: ISLAND_LAYOUTS.sand };
const plan = planReef(ISLANDS, layouts, {});
const instancedInstances = [...plan.clusters, ...plan.grassBeds, ...plan.rocks, ...plan.stars];

function geometryCache() {
  const cache = new Map();
  for (const type of REEF_SPECIES) cache.set(type, createReefGeometry(type));
  return cache;
}

test('reef plan is deterministic for a fixed seed and changes with another seed', () => {
  const again = planReef(ISLANDS, layouts, {});
  assert.deepEqual(again, plan, 'same seed must produce the same layout');
  const other = planReef(ISLANDS, layouts, { seed: 12345 });
  assert.notDeepEqual(other, plan);
  assert.equal(other.clusters.length, plan.clusters.length, 'the same anchors still produce the same density');
  assert.equal(other.grassBeds.length, plan.grassBeds.length);
});

test('reef plan covers all ten low-poly species with the required counts', () => {
  assert.deepEqual([...REEF_SPECIES].sort(), [
    'anemone', 'brain-coral', 'disc-coral', 'reef-rock', 'sea-fan', 'seagrass', 'shell', 'staghorn-coral', 'starfish', 'tube-sponge',
  ]);
  const counts = {};
  for (const instance of instancedInstances) counts[instance.type] = (counts[instance.type] ?? 0) + 1;
  for (const type of REEF_SPECIES) assert.ok((counts[type] ?? 0) > 0, `${type} should exist`);
  assert.equal(plan.clusters.length, plan.clusters.filter(item => CORAL_TYPES.includes(item.type)).length);
  assert.ok(plan.clusters.length >= REEF_COUNTS.coralMin && plan.clusters.length <= REEF_COUNTS.coralMax,
    `coral count ${plan.clusters.length} should be 220-240`);
  assert.ok(plan.grassBeds.every(item => item.type === 'seagrass'));
  assert.ok(plan.grassBeds.length >= 450 && plan.grassBeds.length <= 550, `grass count ${plan.grassBeds.length} should be ~500`);
  assert.equal(plan.grassBeds.length, REEF_COUNTS.grass);
  assert.equal(plan.rocks.length, REEF_COUNTS.rocks);
  assert.ok(plan.rocks.every(item => item.type === 'reef-rock'));
  assert.equal(plan.stars.length, REEF_COUNTS.stars);
  assert.ok(plan.stars.some(item => item.type === 'starfish') && plan.stars.some(item => item.type === 'shell'));
  assert.equal(plan.platforms.length, REEF_COUNTS.platforms);
  assert.ok(plan.platforms.every(item => item.type === 'reef-platform'));
  // 每个实例都带完整的字段
  for (const instance of [...instancedInstances, ...plan.platforms]) {
    for (const key of ['x', 'y', 'z', 'scale', 'rotation', 'seed']) {
      assert.ok(Number.isFinite(instance[key]), `${instance.type} missing finite ${key}`);
    }
    assert.ok(typeof instance.type === 'string' && instance.type.length > 0, 'instance needs a type');
    assert.ok(/^#[0-9a-f]{6}$/i.test(instance.color), `${instance.type} needs a colour`);
  }
});

test('all reef instances stay in the shallow band, away from route, buoys and spawn', () => {
  assert.ok(REEF_CLEARANCE.shore > 0 && REEF_CLEARANCE.shelf < 9);
  let minShore = Infinity;
  let maxShore = -Infinity;
  let minRoute = Infinity;
  let minBuoy = Infinity;
  let minSpawn = Infinity;
  for (const instance of instancedInstances) {
    assert.ok(isReefSiteAvailable(instance.x, instance.z, ISLANDS), `${instance.type} at (${instance.x},${instance.z}) is outside the safe shallow band`);
    const distance = shoreDistanceAt(instance.x, instance.z, ISLANDS);
    minShore = Math.min(minShore, distance);
    maxShore = Math.max(maxShore, distance);
    minRoute = Math.min(minRoute, harborRouteDistance(instance.x, instance.z));
    minBuoy = Math.min(minBuoy, nearestBuoyDistance(instance.x, instance.z));
    minSpawn = Math.min(minSpawn, Math.hypot(instance.x - START_POSITION.x, instance.z - START_POSITION.z));
    assert.ok(distance > 0.4 && distance < 9, `instance outside shallow band: d=${distance}`);
    assert.ok(harborRouteDistance(instance.x, instance.z) >= REEF_CLEARANCE.route);
    assert.ok(nearestBuoyDistance(instance.x, instance.z) >= REEF_CLEARANCE.buoy);
  }
  assert.ok(minRoute >= 3.4, `closest instance to the route is ${minRoute}`);
  assert.ok(minBuoy >= 2.0, `closest instance to a buoy is ${minBuoy}`);
  assert.ok(minSpawn >= 5.0, `closest instance to spawn is ${minSpawn}`);
  // 航道折线本身不被任何实例占据
  let waypointClear = true;
  for (const [x, z] of HARBOR_ROUTE.waypoints) {
    for (const instance of instancedInstances) {
      if (Math.hypot(instance.x - x, instance.z - z) < 2.5) waypointClear = false;
    }
  }
  assert.ok(waypointClear, 'no reef instance may sit on a harbor waypoint');
  // 礁台位于浅水外缘，同样离开航道/浮标/出生点
  for (const platform of plan.platforms) {
    const distance = shoreDistanceAt(platform.x, platform.z, ISLANDS);
    assert.ok(distance >= 2.5 && distance <= 7.5, `platform distance ${distance}`);
    assert.ok(isReefSiteAvailable(platform.x, platform.z, ISLANDS));
    assert.ok(harborRouteDistance(platform.x, platform.z) >= REEF_CLEARANCE.route + 3);
    assert.ok(Math.hypot(platform.x - START_POSITION.x, platform.z - START_POSITION.z) >= 10);
  }
});

test('every reef model bottom sits on the seabed within 0.05 (model bottom, not just centre y)', () => {
  const geometries = geometryCache();
  let checked = 0;
  let worst = 0;
  for (const instance of instancedInstances) {
    const geometry = geometries.get(instance.type);
    geometry.computeBoundingBox();
    const localBottom = geometry.boundingBox.min.y;
    assert.ok(Math.abs(localBottom) < 1e-6, `${instance.type} geometry bottom must be at local y=0, got ${localBottom}`);
    // 只绕 Y 轴旋转，底部高度 = 实例 y（不随旋转改变）
    const bottom = instance.y + localBottom * instance.scale;
    const seabed = seabedHeightAt(instance.x, instance.z, ISLANDS);
    const ground = groundHeightAt(instance.x, instance.z, ISLANDS);
    assert.ok(Math.abs(instance.y - seabed) < 1e-6, `${instance.type} centre y should come from the seabed query`);
    assert.ok(Math.abs(bottom - seabed) <= 0.05, `${instance.type} bottom clearance ${Math.abs(bottom - seabed)} exceeds 0.05`);
    assert.ok(Math.abs(bottom - ground) <= 0.05, `${instance.type} ground query disagreement`);
    worst = Math.max(worst, Math.abs(bottom - seabed));
    checked += 1;
  }
  assert.equal(checked, instancedInstances.length);
  assert.ok(worst <= 0.05, `worst grounding error ${worst}`);
  // 平台：中心 y 用统一查询；裙边埋入沙中、绝不悬空
  for (const platform of plan.platforms) {
    const geometry = createReefPlatformGeometry(platform.variant);
    geometry.computeBoundingBox();
    assert.ok(Math.abs(platform.y - seabedHeightAt(platform.x, platform.z, ISLANDS)) < 1e-6);
    assert.ok(geometry.boundingBox.min.y < -1, 'platform skirt must extend below the seabed to avoid floating');
    assert.ok(geometry.boundingBox.max.y > 0.5, 'platform should rise visibly above the seabed');
    for (const [dx, dz] of [[1.2, 0], [-1.2, 0], [0, 1.2], [0, -1.2]]) {
      const groundAtCorner = seabedHeightAt(platform.x + dx, platform.z + dz, ISLANDS);
      assert.ok(platform.y + geometry.boundingBox.min.y < groundAtCorner, 'platform skirt stays buried around the centre');
    }
  }
});

test('reef geometry and stats stay inside the draw call and triangle budgets', () => {
  const scene = new THREE.Scene();
  const world = createSceneWorld(scene, { shadows: false, shadowMapSize: 512, name: 'high' });
  const stats = world.reef.getStats();
  assert.equal(stats.platforms, 3);
  assert.equal(stats.instancedMeshes, 10);
  assert.equal(stats.totalInstances, plan.clusters.length + plan.grassBeds.length + plan.rocks.length + plan.stars.length);
  assert.equal(stats.totalInstances, 798);
  assert.ok(stats.drawCalls <= 12, `reef drawCalls ${stats.drawCalls} exceeds 12`);
  assert.equal(stats.drawCalls, 11, '10 instanced meshes + 1 merged platform mesh');
  assert.ok(stats.triangles <= 60000, `reef triangles ${stats.triangles} exceed 60k`);
  // 统计必须来自真实几何：逐类型三角数 × 实例数
  const geometries = geometryCache();
  let expected = 0;
  for (const instance of instancedInstances) expected += triangleCount(geometries.get(instance.type));
  for (const platform of plan.platforms) expected += triangleCount(createReefPlatformGeometry(platform.variant));
  assert.equal(stats.triangles, expected, 'getStats().triangles must match real geometry*instances');
  // 场景里确实有 10 个生态 InstancedMesh + 1 个礁台 Mesh，且没有额外的旧海草/旧珊瑚
  const reefMeshes = [];
  world.world.traverse(object => { if (object.userData.reefType) reefMeshes.push(object); });
  assert.equal(reefMeshes.length, 10);
  assert.ok(reefMeshes.every(mesh => mesh.isInstancedMesh && mesh.instanceColor));
  assert.equal(world.world.getObjectByName('reef-platforms')?.isMesh, true);
  const heightfield = world.world.getObjectByName('seabed-field');
  assert.ok(heightfield && heightfield.isMesh);
  heightfield.geometry.computeBoundingBox();
  assert.ok(heightfield.geometry.index.count / 3 <= 40000, 'heightfield stays in its 40k budget');
  assert.equal(heightfield.userData.reefType, undefined, 'heightfield is not an ecology instance mesh');
});

test('soft reef species sway in the vertex shader with one shared uTime while their bases stay fixed', () => {
  const scene = new THREE.Scene();
  const world = createSceneWorld(scene, { shadows: false, shadowMapSize: 512, name: 'high' });
  const meshes = new Map();
  world.reef.group.traverse(object => { if (object.isInstancedMesh) meshes.set(object.userData.reefType, object); });
  assert.equal(meshes.size, 10);
  const swayMeshes = ['seagrass', 'sea-fan', 'anemone'].map(type => meshes.get(type));
  const uniform = world.reef.uTime;
  for (const [index, mesh] of swayMeshes.entries()) {
    const shader = { uniforms: {}, vertexShader: '#include <begin_vertex>', fragmentShader: '' };
    mesh.material.onBeforeCompile(shader);
    assert.equal(shader.uniforms.uTime, uniform, 'all swaying species share the same uTime uniform');
    assert.match(shader.vertexShader, /uniform float uTime;/);
    assert.match(shader.vertexShader, /instanceMatrix\[3\]/);
    assert.match(shader.vertexShader, /smoothstep\(0\.02, /);
    assert.match(shader.vertexShader, /position\.y/);
  }
  // 底端固定：权重函数在 y=0 时为 0，顶部才最大；没有逐帧 JS 旋转
  for (const type of Object.keys(REEF_SWAY)) {
    const spec = REEF_SWAY[type];
    const weight = y => {
      const t = Math.min(1, Math.max(0, (y - 0.02) / (spec.top - 0.02)));
      return t * t * (3 - 2 * t);
    };
    assert.equal(weight(0), 0, `${type} base must not move`);
    assert.equal(weight(0.02), 0);
    assert.ok(weight(spec.top) > 0.99);
  }
  // 硬珊瑚/礁石/海星/贝壳没有顶点摇曳：材质不注入 uTime
  for (const type of ['disc-coral', 'staghorn-coral', 'brain-coral', 'tube-sponge', 'starfish', 'shell', 'reef-rock']) {
    const mesh = meshes.get(type);
    assert.equal(mesh.material.onBeforeCompile, THREE.Material.prototype.onBeforeCompile, `${type} should stay static`);
  }
  world.reef.update(3.5);
  assert.equal(uniform.value, 3.5);
  // 场景中没有独立动画 Mixer 或逐根旧海草对象
  let mixers = 0;
  world.world.traverse(object => { if (object.isMesh && typeof object.mixer !== 'undefined' && object.mixer) mixers += 1; });
  assert.equal(mixers, 0);
});

test('three platforms have distinct silhouettes and layers rather than identical cylinders', () => {
  const variants = [0, 1, 2].map(variant => createReefPlatformGeometry(variant));
  const shapes = variants.map(geometry => {
    geometry.computeBoundingBox();
    const size = new THREE.Vector3();
    geometry.boundingBox.getSize(size);
    return `${size.x.toFixed(2)}x${size.y.toFixed(2)}x${size.z.toFixed(2)}/${geometry.attributes.position.count}`;
  });
  assert.equal(new Set(shapes).size, 3, `platform variants should differ: ${shapes.join(' | ')}`);
  for (const geometry of variants) {
    assert.ok(triangleCount(geometry) >= 100, 'platform should be layered, not a single primitive');
    assert.ok(geometry.attributes.color, 'platform has its own vertex colours');
  }
  variants.forEach(geometry => geometry.dispose());
});

test('reef rendering does not add collision bodies or change the harbor route', () => {
  const scene = new THREE.Scene();
  const world = createSceneWorld(scene, { shadows: false, shadowMapSize: 512, name: 'high' });
  assert.equal(world.obstacles.length, 4, 'only the four islands remain collision obstacles');
  for (const [index, island] of ISLANDS.entries()) {
    assert.ok(Math.abs(world.obstacles[index].radius - island.radius * 0.84) < 1e-9);
    assert.ok(Math.abs(world.obstacles[index].x - island.x) < 1e-9);
    assert.ok(Math.abs(world.obstacles[index].z - island.z) < 1e-9);
  }
  assert.equal(world.routeMarkers.length, HARBOR_ROUTE.buoys.length);
  assert.equal(world.world.getObjectByName('reef-ecosystem')?.isGroup, true);
  // 旧固定高度海草列表已从场景返回值中移除
  assert.equal(world.seaGrass, undefined);
  // 生态不进入岛的碰撞圈
  for (const instance of instancedInstances) {
    for (const [index, island] of ISLANDS.entries()) {
      const dx = instance.x - island.x;
      const dz = instance.z - island.z;
      if (Math.hypot(dx, dz) < island.radius * 0.84) {
        assert.fail(`${instance.type} at (${instance.x},${instance.z}) overlaps ${island.name} collision radius`);
      }
      assert.ok(index >= 0);
    }
  }
});

test('cluster colour stays coordinated inside a cluster and differs between clusters', () => {
  const hue = hex => {
    const color = new THREE.Color(hex);
    const hsl = { h: 0, s: 0, l: 0 };
    color.getHSL(hsl, THREE.SRGBColorSpace);
    return hsl;
  };
  const byCluster = new Map();
  for (const instance of plan.clusters) {
    if (!byCluster.has(instance.clusterId)) byCluster.set(instance.clusterId, []);
    byCluster.get(instance.clusterId).push(instance);
  }
  assert.ok(byCluster.size >= 12, `expected clustered coral anchors, got ${byCluster.size}`);
  const baseHues = [];
  for (const [clusterId, items] of byCluster) {
    const hues = items.map(item => hue(item.color).h);
    const spread = Math.max(...hues) - Math.min(...hues);
    assert.ok(spread <= 0.03, `${clusterId} colour spread ${spread} too wide`);
    const lights = items.map(item => hue(item.color).l);
    assert.ok(Math.max(...lights) - Math.min(...lights) <= 0.11, `${clusterId} lightness spread too wide`);
    const sats = items.map(item => hue(item.color).s);
    assert.ok(Math.max(...sats) - Math.min(...sats) <= 0.12, `${clusterId} saturation spread too wide`);
    baseHues.push(hues[0]);
  }
  assert.ok(new Set(baseHues.map(h => h.toFixed(2))).size >= 6, 'different clusters should use different main colours');
});
