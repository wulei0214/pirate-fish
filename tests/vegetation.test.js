import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createSceneWorld, ISLANDS } from '../src/game/scene.js';
import { PORT_LAYOUT, ISLAND_LAYOUTS, getIslandOutlineRadius } from '../src/game/scene-art.js';
import { groundHeightAt, ISLAND_TERRAIN } from '../src/game/island-terrain.js';
import { harborRouteDistance } from '../src/game/reef.js';

const layouts = { port: PORT_LAYOUT, coral: ISLAND_LAYOUTS.coral, rock: ISLAND_LAYOUTS.rock, sand: ISLAND_LAYOUTS.sand };
const scene = new THREE.Scene();
const world = createSceneWorld(scene, { shadows: false, shadowMapSize: 512, name: 'high' });

test('vegetation counts match the R3-A targets: 32 palms and 52 shrub clusters', () => {
  assert.equal(world.palmGroups.length, 32, 'palm trees should be about 32');
  assert.equal(world.vegetation.shrubs, 52, 'shrub clusters should be about 52');
  assert.equal(world.vegetation.flowers, 18);
  assert.equal(world.vegetation.palmCount, 32);
  // 每座岛的分配合理，不要求平均
  const perIsland = {};
  ISLANDS.forEach(island => {
    const layout = layouts[island.type];
    perIsland[island.type] = {
      palms: layout.palmGroves.reduce((sum, grove) => sum + grove.palms.length, 0),
      shrubs: layout.shrubPatches.reduce((sum, patch) => sum + patch.count, 0),
    };
  });
  assert.deepEqual(Object.fromEntries(Object.entries(perIsland).map(([k, v]) => [k, v.palms])), { port: 10, coral: 8, rock: 7, sand: 7 });
  assert.deepEqual(Object.fromEntries(Object.entries(perIsland).map(([k, v]) => [k, v.shrubs])), { port: 16, coral: 12, rock: 11, sand: 13 });
  // 主港岛仍保持两个命名椰林（既有断言）
  assert.equal(PORT_LAYOUT.palmGroves.length, 2);
  // 原有每丛至少 2 棵、每岛至少 1 丛的布局约束仍成立
  for (const layout of Object.values(layouts)) {
    assert.ok(layout.palmGroves.length >= 1);
    assert.ok(layout.palmGroves.every(grove => grove.palms.length >= 2));
    assert.ok(layout.shrubPatches.length >= 1);
  }
});

test('every palm trunk and shrub cluster is grounded on the terrain (base, not centre)', () => {
  let palms = 0;
  for (const palm of world.palmGroups) {
    const island = ISLANDS.find(item => item.name === palm.parent.userData.name);
    assert.ok(island, 'palm should live in an island group');
    const trunk = palm.getObjectByName('PalmTrunk');
    assert.ok(trunk?.isMesh, 'palm must have a named trunk mesh');
    trunk.geometry.computeBoundingBox();
    // 组只绕 Y 轴旋转/均匀缩放，树干底端 y = 组 y + 局部 min.y × 组 y 缩放
    const baseY = palm.position.y + trunk.geometry.boundingBox.min.y * palm.scale.y;
    const ground = groundHeightAt(island.x + palm.position.x, island.z + palm.position.z, ISLANDS);
    assert.ok(Math.abs(baseY - ground) <= 0.05, `palm trunk base ${baseY} vs ground ${ground}`);
    // 树干底端不能悬空，也不应整棵埋进沙里
    assert.ok(baseY - ground <= 0.0 + 1e-9, `palm trunk base is floating above ground at ${palm.position.x},${palm.position.z}`);
    assert.ok(ground - baseY <= 0.05, 'palm trunk is sunk too deep');
    palms += 1;
  }
  assert.equal(palms, 32);

  let shrubInstances = 0;
  world.world.traverse(object => {
    if (!object.isInstancedMesh || object.name !== 'island-shrubs') return;
    const island = ISLANDS.find(item => item.name === object.parent.userData.name);
    const geometry = object.geometry;
    geometry.computeBoundingBox();
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    for (let i = 0; i < object.count; i += 1) {
      object.getMatrixAt(i, matrix);
      position.setFromMatrixPosition(matrix);
      const scale = new THREE.Vector3().setFromMatrixScale(matrix).y;
      const bottom = position.y + geometry.boundingBox.min.y * scale;
      const ground = groundHeightAt(island.x + position.x, island.z + position.z, ISLANDS);
      assert.ok(bottom <= ground + 1e-6, 'shrub must not float above the terrain');
      assert.ok(ground - bottom <= 0.05, `shrub sunk too deep: ${ground - bottom}`);
      shrubInstances += 1;
    }
  });
  assert.equal(shrubInstances, 52, 'all 52 shrub clusters are instanced');

  let flowerInstances = 0;
  world.world.traverse(object => {
    if (!object.isInstancedMesh || object.name !== 'island-flowers') return;
    const island = ISLANDS.find(item => item.name === object.parent.userData.name);
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    for (let i = 0; i < object.count; i += 1) {
      object.getMatrixAt(i, matrix);
      position.setFromMatrixPosition(matrix);
      const bottom = position.y + object.geometry.boundingBox.min.y;
      const ground = groundHeightAt(island.x + position.x, island.z + position.z, ISLANDS);
      assert.ok(Math.abs(bottom - ground) <= 0.05, 'flower cluster stems should root on the ground');
      flowerInstances += 1;
    }
  });
  assert.equal(flowerInstances, 18);
});

test('palms and shrubs stay on land or dry beach, away from the dock, buildings and harbor approach', () => {
  const islandFor = name => ISLANDS.find(item => item.name === name);
  const ringRadius = (island, lx, lz) => {
    const style = island.type === 'port' ? 'port' : island.type;
    const angle = Math.atan2(lz, lx) < 0 ? Math.atan2(lz, lx) + Math.PI * 2 : Math.atan2(lz, lx);
    return getIslandOutlineRadius(island.radius * ISLAND_TERRAIN.shoreBeach, ISLANDS.indexOf(island) + 3, angle, style);
  };
  // 主港的码头、房屋、长凳、沙滩路径
  const port = islandFor('主港岛');
  const dock = PORT_LAYOUT.dock;
  const houses = PORT_LAYOUT.houses.map(house => ({ x: house.x, z: house.z }));
  const path = PORT_LAYOUT.beachPath;
  const checkDry = (island, lx, lz, label) => {
    const ground = groundHeightAt(island.x + lx, island.z + lz, ISLANDS);
    const radius = Math.hypot(lx, lz);
    assert.ok(ground > 0.0, `${label} at ${lx},${lz} is in the water (ground ${ground})`);
    assert.ok(radius < ringRadius(island, lx, lz) - 0.2, `${label} at ${lx},${lz} overflows the dry beach edge`);
    assert.ok(harborRouteDistance(island.x + lx, island.z + lz) > 3.4, `${label} blocks the harbor route`);
  };
  for (const palm of world.palmGroups) {
    const island = islandFor(palm.parent.userData.name);
    const lx = palm.position.x;
    const lz = palm.position.z;
    checkDry(island, lx, lz, 'palm');
    if (island.type === 'port') {
      assert.ok(Math.hypot(lx - dock.x, lz - dock.z) > 3.0, 'palm must not crowd the dock');
      for (const house of houses) assert.ok(Math.hypot(lx - house.x, lz - house.z) > 2.0, 'palm must not crowd a hut');
    }
  }
  world.world.traverse(object => {
    if (!object.isInstancedMesh || object.name !== 'island-shrubs') return;
    const island = islandFor(object.parent.userData.name);
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    for (let i = 0; i < object.count; i += 1) {
      object.getMatrixAt(i, matrix);
      position.setFromMatrixPosition(matrix);
      checkDry(island, position.x, position.z, 'shrub');
      if (island.type === 'port') {
        assert.ok(Math.hypot(position.x - dock.x, position.z - dock.z) > 3.0, 'shrub must not crowd the dock');
        for (const house of houses) assert.ok(Math.hypot(position.x - house.x, position.z - house.z) > 1.6, 'shrub must not cover a hut');
        for (const [px, pz] of path) assert.ok(Math.hypot(position.x - px, position.z - pz) > 0.9, 'shrub must not swallow the beach path');
      }
    }
  });
});

test('vegetation uses instancing/merged meshes instead of one mesh per plant', () => {
  let shrubMeshes = 0;
  let flowerMeshes = 0;
  let boulderMeshes = 0;
  world.world.traverse(object => {
    if (!object.isMesh) return;
    if (object.name === 'island-shrubs') {
      shrubMeshes += 1;
      assert.ok(object.isInstancedMesh && object.instanceColor, 'shrubs should be one instanced mesh per island with per-instance colours');
    }
    if (object.name === 'island-flowers') flowerMeshes += 1;
    if (object.name === 'island-boulders') boulderMeshes += 1;
  });
  assert.equal(shrubMeshes, 4, 'one shrub InstancedMesh per island');
  assert.equal(flowerMeshes, 4, 'one flower InstancedMesh per island');
  assert.equal(boulderMeshes, 10, 'boulder stacks merge three rocks into one mesh (7 stacks + 3 port single rocks)');
  // 棕榈每棵只有树干 + 树冠两个 mesh（GLB 4 部件合并后）
  for (const palm of world.palmGroups) {
    const meshes = [];
    palm.traverse(object => { if (object.isMesh) meshes.push(object); });
    assert.equal(meshes.length, 2, 'palm keeps one trunk mesh and one crown mesh');
  }
  const vegetation = world.vegetation;
  assert.equal(vegetation.palmMeshes, 64);
  assert.ok(vegetation.drawCalls <= 82, `vegetation draw calls ${vegetation.drawCalls} should not blow up`);
  assert.equal(vegetation.drawCalls, 64 + 4 + 4 + 10);
});

test('palm trunks have a tapered curved silhouette and banded trunk colours instead of one flat colour', () => {
  const trunk = world.palmGroups[0].getObjectByName('PalmTrunk');
  const geometry = trunk.geometry;
  geometry.computeBoundingBox();
  const size = new THREE.Vector3();
  geometry.boundingBox.getSize(size);
  assert.ok(size.y > 2.2, 'trunk should be more than 2 units tall');
  assert.ok(size.x > 0.5, `trunk should bend/taper visibly, got x span ${size.x}`);
  const color = geometry.getAttribute('color');
  assert.ok(color, 'trunk needs vertex colours (ring bands)');
  const shades = new Set();
  for (let i = 0; i < color.count; i += 1) shades.add((color.getX(i) + color.getY(i) + color.getZ(i)).toFixed(2));
  assert.ok(shades.size >= 3, `trunk colours should have bands, got ${shades.size} shades`);
  assert.ok(trunk.material.vertexColors, 'trunk material must read vertex colours');
  // 树冠有多片叶子（合并网格）
  const crown = world.palmGroups[0].getObjectByName('PalmCrown');
  assert.ok(crown && crown.geometry.attributes.position.count > 20, 'crown should keep its fronds');
  assert.ok(trunk.userData.aboveWater && crown.userData.aboveWater, 'above-water palm meshes are skipped in the underwater pass');
});

test('all vegetation and island structures keep the existing collision and layout invariants', () => {
  assert.equal(world.obstacles.length, 4, 'no new collision body is added for vegetation');
  assert.equal(world.routeMarkers.length, 4, 'harbor route buoys stay untouched');
  for (const [index, island] of ISLANDS.entries()) {
    assert.ok(Math.abs(world.obstacles[index].radius - island.radius * 0.84) < 1e-9);
    assert.ok(Math.abs(world.obstacles[index].x - island.x) < 1e-9);
    assert.ok(Math.abs(world.obstacles[index].z - island.z) < 1e-9);
  }
  // 每个岛仍有自己的绿地、岸坡、浮雕、码头/房屋等结构
  for (const island of ISLANDS) {
    const group = world.world.getObjectByName(island.name + '-island');
    assert.ok(group.getObjectByName('island-green'), 'each island keeps its green surface');
    assert.ok(group.getObjectByName('shore-transition'));
    assert.ok(group.getObjectByName('island-relief'));
  }
  assert.ok(world.world.getObjectByName('seabed-field'), 'R2b heightfield is untouched');
  assert.ok(world.world.getObjectByName('reef-ecosystem'), 'R2b reef is untouched');
  assert.equal(world.world.getObjectByName('reef-seagrass').count, 500, 'underwater sea grass count stays 500');
});
