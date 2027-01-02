import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { PALM_MODEL_PATH } from '../src/game/palm-model.js';
import { createIslandOutline, ISLAND_SHORE } from '../src/game/scene-art.js';
import { createHarborArt } from '../src/career-v2/harbor-art.js';
import { makeIsland } from '../src/career-v2/island-art.js';
import { WORLD } from '../src/career-v2/world.js';

const art = { box: new THREE.BoxGeometry(), terrain: new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide }) };
const harbor = createHarborArt(), scene = new THREE.Scene();
const bytes = await readFile(new URL(`../public${PALM_MODEL_PATH}`, import.meta.url));
const { scene: palm } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '');
palm.updateMatrixWorld(true);
const islands = WORLD.islands.map(i => makeIsland(i, scene, art, palm, harbor, () => {}));
scene.updateMatrixWorld(true);

function ground(root, x, z) {
  const origin = new THREE.Vector3(root.position.x + x, 30, root.position.z + z);
  return new THREE.Raycaster(origin, new THREE.Vector3(0, -1, 0))
    .intersectObject(root.getObjectByName('island-terrain'))[0].point.y;
}

test('三档地表在海平面经过同一条 48 点沙滩线，栈桥入口不被岸坡顶穿', () => {
  for (const { island, near, mid, far } of islands) {
    const shore = createIslandOutline(island.radius * ISLAND_SHORE.shoreBeach, island.seed, 48, island.type);
    for (const root of [near, mid, far]) {
      assert.equal(root.parent, scene);
      assert.deepEqual(root.position.toArray(), [island.x, 0, island.z]);
      for (const { x, z } of shore) {
        assert.ok(Math.abs(ground(root, x, z)) < .02, `${island.id} 岸线偏移`);
        assert.ok(ground(root, x * .96, z * .96) > .03);
        assert.ok(ground(root, x * 1.04, z * 1.04) < 0);
      }
      const { dockBarrier: d } = island;
      const y = ground(root, d.ax - island.x, d.az - island.z);
      assert.ok(y > 0 && y < .45, `${island.id} 桥脚高度 ${y}`);
    }
  }
});

test('远景仍保留母港山坡、低环围水、陡崖和沙洲，切换不改变地势', () => {
  for (const { island, near, mid, far } of islands) {
    const heights = [];
    for (const root of [near, mid, far]) {
      const terrain = root.getObjectByName('island-terrain');
      terrain.geometry.computeBoundingBox();
      const peak = terrain.geometry.boundingBox.max.y;
      heights.push(peak);
      if (island.id === 'home') assert.ok(peak > 4 && peak < 9);
      if (island.id === 'rock') {
        assert.ok(peak > 10);
        assert.equal(terrain.castShadow, root === near, '近处岩脊要有真实日光投影，远档不增加阴影通道');
      }
      if (island.id === 'sand') assert.ok(peak > .55 && peak < 2);
      if (island.id === 'coral') {
        assert.ok(peak < 3 && ground(root, 0, 0) < -.25);
        for (const [x, z] of [[12, 0], [-12, 0], [0, 12], [0, -12]]) assert.ok(ground(root, x, z) > 0);
      }
    }
    assert.ok(Math.max(...heights) - Math.min(...heights) < .3);
  }
});

test('棕榈实例根部贴在可见三角面，港口保留装饰，房舍窗光可由昼夜驱动', () => {
  for (const { island, near, mid, windows } of islands) {
    assert.ok(near.getObjectByName('harbor-fittings'));
    const trunks = near.children.find(mesh => mesh.geometry === palm.getObjectByName('Trunk').geometry);
    assert.ok(trunks?.isInstancedMesh && trunks.count >= 4);
    for (let i = 0; i < trunks.count; i++) {
      const matrix = new THREE.Matrix4();
      trunks.getMatrixAt(i, matrix);
      const { x, y, z } = new THREE.Vector3().setFromMatrixPosition(matrix);
      const height = ground(near, x, z);
      assert.ok(height > .08 && Math.abs(height - y) < .12, `${island.id} 树根 ${i}: ${y}/${height}`);
    }
    if (['home', 'sand'].includes(island.id)) {
      for (const root of [near, mid]) {
        assert.ok(root.children.some(m => windows.includes(m.material) && m.material.emissive.r > 0));
      }
    }
  }
});

test('中远层按岛合批、控制面数；无模型时近景仍可生成', () => {
  for (const { island, mid, far } of islands) {
    for (const root of [mid, far]) {
      let calls = 0, triangles = 0;
      root.traverse(m => {
        if (!m.isMesh) return;
        assert.ok(m.geometry.attributes.position.array.every(Number.isFinite));
        calls++;
        triangles += (m.geometry.index?.count ?? m.geometry.attributes.position.count) / 3;
      });
      assert.ok(calls <= 3 && triangles < 4000, `${island.id} ${calls} 次绘制，${triangles} 面`);
    }
    const { near } = makeIsland(island, new THREE.Scene(), art, null, harbor, () => {});
    assert.ok(near.getObjectByName('island-terrain'));
  }
});

test('主港村落的地基四角嵌地，墙脚露出，泊位后方的木箱与木桶落在同一块平地', () => {
  const { near } = islands[0];
  // 用独立的垂直射线复核墙基接地，不用生成地形时的插值函数。
  const { position, color } = near.getObjectByName('island-scenery').geometry.attributes;
  const stone = new THREE.Color('#8d7966');
  const corners = new Map();
  for (let i = 0; i < position.count; i++) {
    if (Math.abs(color.getX(i) - stone.r) > 1e-5 || Math.abs(color.getY(i) - stone.g) > 1e-5) continue;
    const x = position.getX(i), z = position.getZ(i), key = `${x}/${z}`;
    if (!corners.has(key)) corners.set(key, { x, z, heights: [] });
    corners.get(key).heights.push(position.getY(i));
  }
  assert.ok(corners.size >= 12);
  for (const { x, z, heights } of corners.values()) {
    const y = ground(near, x, z);
    assert.ok(Math.min(...heights) <= y && Math.max(...heights) > y, `${x},${z} 房脚悬空或没入地表`);
  }
  for (const { island: { dock }, near: root } of islands) {
    const direction = Math.sin(dock.angle);
    const hold = ground(root, dock.x - 7.2 * direction, -2 * direction);
    const barrel = ground(root, dock.x - 7.9 * direction, -3.24 * direction);
    assert.ok(Math.abs(hold - barrel) < .16, `栈桥货场高差 ${hold - barrel}`);
  }
});
