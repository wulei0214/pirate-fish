import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  SEABED_FIELD,
  SEABED_TRIANGLES,
  SEABED_DEPTH,
  SEABED_COLORS,
  seabedHeightAt,
  seabedProfile,
  seabedColorAt,
  shoreDistanceAt,
  seabedEdgeBlend,
  createSeabedFieldGeometry,
} from '../src/game/seabed-field.js';
import { ISLANDS } from '../src/game/scene.js';
import { groundHeightAt } from '../src/game/island-terrain.js';
import { getIslandOutlineRadius } from '../src/game/scene-art.js';

test('seabed heightfield covers the four-island bounding box at 160 × 120 within the 40k triangle budget', () => {
  assert.deepEqual({ ...SEABED_FIELD }, { minX: -75, maxX: 45, minZ: -45, maxZ: 45, segmentsX: 160, segmentsZ: 120 });
  const geometry = createSeabedFieldGeometry(ISLANDS);
  const position = geometry.getAttribute('position');
  assert.equal(position.count, 161 * 121, '19,481 vertices');
  const triangles = geometry.index.count / 3;
  assert.equal(triangles, SEABED_TRIANGLES);
  assert.equal(SEABED_TRIANGLES, 38400);
  assert.ok(triangles <= 40000, 'heightfield must stay inside the 40k triangle budget');
  geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox;
  assert.ok(Math.abs(min.x + 75) < 1e-6 && Math.abs(max.x - 45) < 1e-6, 'x covers -75..45');
  assert.ok(Math.abs(min.z + 45) < 1e-6 && Math.abs(max.z - 45) < 1e-6, 'z covers -45..45');
  assert.ok(max.y <= SEABED_DEPTH.shallowEdge + 1e-6, 'no heightfield vertex rises above the shallow shelf edge');
  assert.ok(min.y <= SEABED_DEPTH.deep + 1e-6, 'heightfield reaches the deep seabed');
  assert.ok(geometry.getAttribute('color'), 'heightfield carries depth vertex colours');
  assert.ok(geometry.getAttribute('normal'), 'heightfield has normals for smooth shading');
  // 网格顶点高度与纯函数一致（含边界点）
  const columns = SEABED_FIELD.segmentsX + 1;
  for (const [col, row] of [[0, 0], [0, 120], [160, 0], [160, 120], [80, 60]]) {
    const index = row * columns + col;
    const x = position.getX(index);
    const z = position.getZ(index);
    assert.ok(Math.abs(position.getY(index) - seabedHeightAt(x, z, ISLANDS)) < 1e-6);
  }
  geometry.dispose();
});

test('seabed profile is continuous, smooth and monotonically deeper away from the shore', () => {
  for (const [distance, height] of [[0, -0.6], [2, -1.0], [5, -1.6], [9, -2.6], [15, -3.5]]) {
    assert.ok(Math.abs(seabedProfile(distance) - height) < 1e-9, `profile(${distance}) should be ${height}`);
  }
  assert.equal(seabedProfile(-3), SEABED_DEPTH.interior);
  assert.equal(seabedProfile(40), SEABED_DEPTH.deep);
  let previous = seabedProfile(0);
  let maxStep = 0;
  for (let distance = 0.05; distance <= 20; distance += 0.05) {
    const height = seabedProfile(distance);
    assert.ok(height <= previous + 1e-9, `profile rose at ${distance}`);
    assert.ok(height >= SEABED_DEPTH.deep - 1e-9);
    maxStep = Math.max(maxStep, previous - height);
    previous = height;
  }
  assert.ok(maxStep < 0.03, `profile step ${maxStep} should be smooth (no cliff)`);
  assert.ok(Math.abs(seabedProfile(-2.5) - SEABED_DEPTH.interior) < 1e-9);
  assert.ok(Math.abs(seabedProfile(-0.001) - SEABED_DEPTH.shallowEdge) < 0.01, 'inside edge is below the shore ring3');
});

test('seabed heightfield has no unnatural bumps in open water between the islands', () => {
  // 四岛之间的开阔水域：离最近岸线越远越深，不允许孤立隆起
  for (let x = -74; x <= 44; x += 2) {
    for (let z = -44; z <= 44; z += 2) {
      const distance = shoreDistanceAt(x, z, ISLANDS);
      const height = seabedHeightAt(x, z, ISLANDS);
      if (distance > 9) assert.ok(height <= -2.6 + 1e-6, `open water (${x},${z}) d=${distance} rose to ${height}`);
      if (distance > 15) assert.ok(Math.abs(height + 3.5) < 1e-6, `deep water (${x},${z}) should settle at -3.5`);
      if (distance > 0) assert.ok(height <= SEABED_DEPTH.shallowEdge + 1e-6);
      assert.ok(height >= SEABED_DEPTH.deep - 1e-6);
    }
  }
  // 岛与岛之间的中点不应形成高于 -1.6 的孤立台地（主港-珊瑚之间由各自浅台地连续过渡）
  const between = [
    [-2, 4], [0, -4], [4, 22], [-42, 20], [-44, 6], [6, -8], [28, -4],
  ];
  for (const [x, z] of between) {
    const distance = shoreDistanceAt(x, z, ISLANDS);
    const height = seabedHeightAt(x, z, ISLANDS);
    if (distance > 3) assert.ok(height <= -1.0, `(${x},${z}) d=${distance} height=${height}`);
  }
});

test('heightfield grid is continuous: no sharp folds between neighbouring vertices', () => {
  const geometry = createSeabedFieldGeometry(ISLANDS);
  const position = geometry.getAttribute('position');
  const columns = SEABED_FIELD.segmentsX + 1;
  let maxDelta = 0;
  for (let row = 0; row < SEABED_FIELD.segmentsZ; row += 1) {
    for (let col = 0; col < SEABED_FIELD.segmentsX; col += 1) {
      const index = row * columns + col;
      const right = index + 1;
      const down = index + columns;
      maxDelta = Math.max(maxDelta, Math.abs(position.getY(index) - position.getY(right)));
      maxDelta = Math.max(maxDelta, Math.abs(position.getY(index) - position.getY(down)));
    }
  }
  assert.ok(maxDelta < 0.6, `neighbour height delta ${maxDelta} too large for a 0.75u grid`);
  geometry.dispose();
});

test('groundHeightAt and seabedHeightAt share one underwater height definition', () => {
  for (const [index, island] of ISLANDS.entries()) {
    const style = island.type === 'port' ? 'port' : island.type;
    for (const angle of [0.3, 1.4, 2.6, 4.1, 5.5]) {
      const ring3 = getIslandOutlineRadius(island.radius * 0.96, index + 3, angle, style) * (1.08 / 0.96);
      for (const offset of [0.05, 0.6, 2.5, 6, 12, 20]) {
        const radius = ring3 + offset;
        const x = island.x + Math.cos(angle) * radius;
        const z = island.z + Math.sin(angle) * radius;
        const ground = groundHeightAt(x, z, ISLANDS);
        const seabed = seabedHeightAt(x, z, ISLANDS);
        // 多岛情况下取最近岸线的距离，而不是单岛角度上的 offset；靠覆盖边界时按边缘混合压到深海
        const distance = shoreDistanceAt(x, z, ISLANDS);
        const blended = -3.5 + (seabedProfile(distance) + 3.5) * seabedEdgeBlend(x, z);
        assert.ok(Math.abs(seabed - blended) < 1e-9);
        if (distance > 0) {
          assert.ok(Math.abs(ground - seabed) < 1e-9, `(${x},${z}) ground ${ground} vs seabed ${seabed}`);
        } else {
          // 岸坡/岛内：groundHeightAt 给岸坡或陆地高度，heightfield 埋在下面（-0.70）
          assert.ok(ground > seabed, `inside ring3 the shore must sit above the buried heightfield at (${x},${z})`);
        }
      }
    }
  }
  // 岸坡 ring3 的 y=-0.58 与 heightfield 的 -0.60 只差 2cm，不共面也不出现台阶感
  const island = ISLANDS[0];
  const angle = 0.7;
  const ring3 = getIslandOutlineRadius(island.radius * 0.96, 3, angle, 'port') * (1.08 / 0.96);
  const inside = groundHeightAt(island.x + Math.cos(angle) * (ring3 - 0.02), island.z + Math.sin(angle) * (ring3 - 0.02), ISLANDS);
  const outside = groundHeightAt(island.x + Math.cos(angle) * (ring3 + 0.02), island.z + Math.sin(angle) * (ring3 + 0.02), ISLANDS);
  assert.ok(Math.abs(inside + 0.58) < 0.01, `ring3 shore should stay at -0.58, got ${inside}`);
  assert.ok(Math.abs(outside + 0.60) < 0.01, `heightfield just outside ring3 should be -0.60, got ${outside}`);
  assert.ok(Math.abs(inside - outside) < 0.03, 'shore to heightfield seam must be small and below the shore edge');
  // 岛内 groundHeightAt 仍是陆地台面，heightfield 在岛内压到 -0.70 以下
  assert.equal(groundHeightAt(island.x, island.z, ISLANDS), 0.14);
  assert.ok(seabedHeightAt(island.x, island.z, ISLANDS) <= -0.70 + 1e-6);
  // 空岛列表退化为深海
  assert.equal(seabedHeightAt(0, -70, []), -3.5);
  assert.equal(groundHeightAt(0, -70, []), -3.5);
  assert.throws(() => seabedHeightAt(Number.NaN, 0, ISLANDS), RangeError);
  assert.throws(() => shoreDistanceAt(0, Number.POSITIVE_INFINITY, ISLANDS), RangeError);
});

test('heightfield colours transition with depth instead of one flat colour', () => {
  assert.equal(SEABED_COLORS.length, 4);
  const shallow = seabedColorAt(-0.6);
  const mid = seabedColorAt(-1.2);
  const deeper = seabedColorAt(-2.0);
  const deep = seabedColorAt(-3.5);
  for (const color of [shallow, mid, deeper, deep]) {
    assert.equal(color.length, 3);
    assert.ok(color.every(value => Number.isFinite(value) && value >= 0 && value <= 1));
  }
  assert.ok(shallow[0] > deep[0], 'shallow sand should be lighter/warmer than deep teal');
  assert.ok(Math.abs(shallow[1] - deep[1]) > 0.02, 'green channel should differ between shallow and deep');
  assert.ok(mid[0] !== deeper[0] || mid[2] !== deeper[2], 'intermediate depths must not collapse to one colour');
  // 网格上至少存在 4 种明显不同的顶点色
  const geometry = createSeabedFieldGeometry(ISLANDS);
  const colors = geometry.getAttribute('color');
  const unique = new Set();
  for (let i = 0; i < colors.count; i += 37) {
    unique.add([colors.getX(i), colors.getY(i), colors.getZ(i)].map(v => v.toFixed(3)).join(','));
  }
  assert.ok(unique.size > 20, `expected a depth gradient, got ${unique.size} sampled colours`);
  geometry.dispose();
});
