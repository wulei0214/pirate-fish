import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { DEEP_SEA_GROUND_Y, ISLAND_TERRAIN, groundHeightAt } from '../src/game/island-terrain.js';
import { getIslandOutlineRadius } from '../src/game/scene-art.js';
import { createSceneWorld, ISLANDS } from '../src/game/scene.js';
import { seabedHeightAt } from '../src/game/seabed-field.js';
import { createReefGeometry } from '../src/game/reef.js';

const RING_HEIGHTS = [0.14, 0.045, 0.005, -0.58];

function ringRadii(island, index, angle) {
  const style = island.type === 'port' ? 'port' : island.type;
  const seed = index + 3;
  const beach = getIslandOutlineRadius(island.radius * ISLAND_TERRAIN.shoreBeach, seed, angle, style);
  return [
    getIslandOutlineRadius(island.radius * ISLAND_TERRAIN.shoreInner, seed + 1, angle, style),
    beach * (ISLAND_TERRAIN.shoreWet / ISLAND_TERRAIN.shoreBeach),
    beach,
    beach * (ISLAND_TERRAIN.shoreOuter / ISLAND_TERRAIN.shoreBeach),
  ];
}

test('groundHeightAt matches each shore ring height and hands the deep skirt to the seabed field', () => {
  for (const [index, island] of ISLANDS.entries()) {
    const isolated = { ...island, seed: index + 3 };
    for (const angle of [0, 0.9, 2.2, 4.6, 5.9]) {
      const radii = ringRadii(island, index, angle);
      for (const [ring, distance] of radii.entries()) {
        const inside = ring === 0 ? Math.max(0, distance - 1e-4) : distance - 1e-4;
        const x = island.x + Math.cos(angle) * inside;
        const z = island.z + Math.sin(angle) * inside;
        const y = groundHeightAt(x, z, [isolated]);
        assert.ok(
          Math.abs(y - RING_HEIGHTS[ring]) < 0.01,
          `${island.name} ring${ring} at angle ${angle}: expected ${RING_HEIGHTS[ring]}, got ${y}`,
        );
      }
      // ring3 之外不再由岸坡固定 -3.5，而是交给世界级 heightfield
      const beyond = radii[3] + 1.5;
      const x = island.x + Math.cos(angle) * beyond;
      const z = island.z + Math.sin(angle) * beyond;
      assert.ok(Math.abs(groundHeightAt(x, z, [isolated]) - seabedHeightAt(x, z, [isolated])) < 1e-9);
      assert.ok(groundHeightAt(x, z, [isolated]) < -0.6, 'beyond ring3 should already be below the shallow edge');
      const centerY = groundHeightAt(island.x, island.z, [isolated]);
      assert.equal(centerY, RING_HEIGHTS[0], `${island.name} interior must be the land plateau`);
    }
  }
  assert.equal(DEEP_SEA_GROUND_Y, -3.5);
  assert.equal(groundHeightAt(0, -70, ISLANDS), -3.5);
  assert.equal(groundHeightAt(18, 17, ISLANDS), RING_HEIGHTS[0], 'multi-island lookup reaches the coral interior');
  assert.equal(groundHeightAt(12, 12, []), -3.5);
  assert.equal(groundHeightAt(12, 12), -3.5);
  assert.throws(() => groundHeightAt(Number.NaN, 0, ISLANDS), RangeError);
});

test('groundHeightAt is radially continuous and never rises toward the sea', () => {
  for (const [index, island] of ISLANDS.entries()) {
    const isolated = { ...island, seed: index + 3 };
    for (const angle of [0.4, 2.0, 3.5, 5.2]) {
      const radii = ringRadii(island, index, angle);
      let previous = Infinity;
      for (let step = 0; step <= 60; step += 1) {
        const distance = radii[0] + (radii[3] + 10 - radii[0]) * (step / 60);
        const x = island.x + Math.cos(angle) * distance;
        const z = island.z + Math.sin(angle) * distance;
        const y = groundHeightAt(x, z, [isolated]);
        assert.ok(y <= previous + 1e-9, `${island.name} at angle ${angle} rose at distance ${distance}`);
        assert.ok(y >= -3.5 - 1e-9);
        previous = y;
      }
    }
  }
});

test('the 18 fixed-height floating sea grass cones are gone and every reef model sits on the ground', () => {
  const scene = new THREE.Scene();
  const world = createSceneWorld(scene, { shadows: false, shadowMapSize: 512, name: 'high' });
  // 旧的 seaGrass 数组（18 根固定 y=-0.58 的锥体）已删除；海草现在来自 reef 生态实例
  assert.equal(world.seaGrass, undefined, 'the fixed-height sea grass list must be removed');
  assert.equal(world.world.getObjectByName('seagrass'), undefined);
  const seagrassMesh = world.world.getObjectByName('reef-seagrass');
  assert.ok(seagrassMesh?.isInstancedMesh, 'seagrass should be one instanced reef mesh');
  assert.equal(seagrassMesh.count, 500, 'seagrass beds should have about 500 tufts');

  // 所有生态实例都按实际模型底部验收：几何体局部 min.y = 0，底部高度 = 实例 y（仅绕 Y 轴旋转）。
  const { reef } = world;
  const plan = reef.plan;
  const geometries = new Map();
  const instances = [...plan.clusters, ...plan.grassBeds, ...plan.rocks, ...plan.stars];
  assert.ok(instances.length > 700);
  for (const instance of instances) {
    if (!geometries.has(instance.type)) geometries.set(instance.type, createReefGeometry(instance.type));
    const geometry = geometries.get(instance.type);
    geometry.computeBoundingBox();
    const bottom = instance.y + geometry.boundingBox.min.y * instance.scale;
    const ground = groundHeightAt(instance.x, instance.z, ISLANDS);
    const seabed = seabedHeightAt(instance.x, instance.z, ISLANDS);
    assert.ok(Math.abs(bottom - ground) <= 0.05, `${instance.type} at (${instance.x.toFixed(2)},${instance.z.toFixed(2)}) bottom ${bottom} vs ground ${ground}`);
    assert.ok(Math.abs(bottom - seabed) <= 0.05, `${instance.type} bottom vs seabed query`);
    // 不再存在固定在 -0.58 的旧海草
    assert.ok(Math.abs(instance.y + 0.58) > 0.02 || Math.abs(bottom + 0.58) > 0.02, 'no fixed -0.58 grass');
  }
  // 海草实例的具体 y 随海床起伏变化，而不是同一高度
  const grassYs = plan.grassBeds.map(item => Number(item.y.toFixed(2)));
  assert.ok(new Set(grassYs).size >= 6, 'seagrass heights must follow the seabed instead of one fixed y');
  const floats = plan.grassBeds.filter(item => item.y > -0.6);
  assert.equal(floats.length, 0, 'seagrass roots must be under water, not floating above the shallow shelf edge');
});
