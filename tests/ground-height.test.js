import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { DEEP_SEA_GROUND_Y, ISLAND_TERRAIN, groundHeightAt } from '../src/game/island-terrain.js';
import { getIslandOutlineRadius } from '../src/game/scene-art.js';
import { createSceneWorld, ISLANDS } from '../src/game/scene.js';

const RING_HEIGHTS = [0.14, 0.045, 0.005, -0.58, -3.5];

function ringRadii(island, index, angle) {
  const style = island.type === 'port' ? 'port' : island.type;
  const seed = index + 3;
  const beach = getIslandOutlineRadius(island.radius * ISLAND_TERRAIN.shoreBeach, seed, angle, style);
  return [
    getIslandOutlineRadius(island.radius * ISLAND_TERRAIN.shoreInner, seed + 1, angle, style),
    beach * (ISLAND_TERRAIN.shoreWet / ISLAND_TERRAIN.shoreBeach),
    beach,
    beach * (ISLAND_TERRAIN.shoreOuter / ISLAND_TERRAIN.shoreBeach),
    beach * (1.46 / ISLAND_TERRAIN.shoreBeach),
  ];
}

test('groundHeightAt matches each shore ring height and lands the deep fallback', () => {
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
      for (let step = 0; step <= 40; step += 1) {
        const distance = radii[0] + (radii[4] + 4 - radii[0]) * (step / 40);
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

test('the 18 existing sea grass cones stay detached from the ground profile (baseline debt lock)', () => {
  const scene = new THREE.Scene();
  const { seaGrass } = createSceneWorld(scene, { shadows: false, shadowMapSize: 512 });
  assert.equal(seaGrass.length, 18);
  assert.ok(seaGrass.every(grass => Math.abs(grass.position.y + 0.58) < 1e-6), 'all baseline grass was placed at fixed y = -0.58');

  // clearance = 草根高度 - 地面高度：> 0 悬空，< 0 插进沙里。
  const expectedClearance = [
    1.275, 1.862, 0.277, 1.13, 1.724,
    -0.326, 0.242, 0.867, 1.017, 1.66,
    0.829, 1.61, -0.491, 0.747,
    0.575, 0.325, 1.02, 0.809,
  ];
  const clearances = seaGrass.map(grass => (
    grass.position.y - groundHeightAt(grass.position.x, grass.position.z, ISLANDS)
  ));
  clearances.forEach((clearance, index) => {
    assert.ok(
      Math.abs(clearance - expectedClearance[index]) < 0.01,
      `grass ${index} clearance drifted: expected ${expectedClearance[index]}, got ${clearance}`,
    );
    assert.ok(Math.abs(clearance) > 0.05, `grass ${index} should not be grounded in the baseline`);
  });
  const floating = clearances.filter(clearance => clearance > 0.05);
  const buried = clearances.filter(clearance => clearance < -0.05);
  assert.equal(floating.length, 16);
  assert.equal(buried.length, 2);
  assert.ok(Math.max(...floating) > 1.85 && Math.max(...floating) < 1.87);
  assert.ok(Math.min(...clearances) < -0.48);
});
