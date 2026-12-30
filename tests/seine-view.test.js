import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { frameSeine, createSeineView } from '../src/game/seine-view.js';

const boat = { x: -11, z: -110, heading: Math.PI };
const fish = [{ x: -4, y: -0.55, z: -111 }, { x: 8, y: -1.35, z: -112 }];
const nodes = [
  { x: -11, z: -107.3458 }, { x: -10, z: -122 },
  { x: 12, z: -122 }, { x: 12, z: -98 }, { x: -9, z: -98 },
];

function checkVisible(camera, { width, height, insets }, x, y, z) {
  const p = new THREE.Vector3(x, y, z).project(camera);
  const px = (p.x + 1) * width / 2;
  const py = (1 - p.y) * height / 2;
  assert.ok(px >= insets.left && px <= width - insets.right, `水平出界 ${px} / ${width}`);
  assert.ok(py >= insets.top && py <= height - insets.bottom, `垂直出界 ${py} / ${height}`);
  assert.ok(Math.abs(p.z) <= 1, '未落在相机近远裁切范围');
}

for (const [width, height, top, right, bottom, left] of [
  [1440, 900, 84, 24, 96, 24], [960, 600, 74, 16, 92, 16],
  [915, 412, 64, 10, 118, 10], [390, 844, 94, 8, 166, 12], [320, 568, 94, 8, 166, 12],
]) {
  test(`作业取景 ${width}×${height}：船、网裙和真实鱼样本都在安全区`, () => {
    const viewport = { width, height, insets: { top, right, bottom, left } };
    const camera = new THREE.OrthographicCamera();
    camera.position.set(120, 40, -20);
    const targets = [...fish, { x: 29, y: -1.35, z: -90 }];
    const { distance, fits } = frameSeine(camera, {
      ...viewport, boat, fish: targets, state: { phase: 'setting', nodes },
    });
    assert.equal(fits, true);
    assert.ok(distance >= 20 && distance <= 72);
    assert.ok(camera.right >= 32 && Math.abs(camera.right / camera.top - width / height) < 1e-8);
    for (const { x, z } of nodes) {
      checkVisible(camera, viewport, x, -2.2, z);
      checkVisible(camera, viewport, x, 1.8, z);
    }
    for (const { x, y, z } of targets) checkVisible(camera, viewport, x, y, z);
    checkVisible(camera, viewport, -11, 1.5, -112.65);
    checkVisible(camera, viewport, -11, 0, -107.35);
  });
}

test('预览自动取景，作业结束恢复手动缩放；放不下时如实返回并优先保船和网', () => {
  const camera = new THREE.OrthographicCamera();
  const options = {
    width: 1440, height: 900, insets: { left: 200, top: 150, right: 15, bottom: 20 },
    boat, fish, manualDistance: 54,
  };
  frameSeine(camera, { ...options, state: { phase: 'preview', nodes: [] } });
  assert.equal(camera.top, 20);
  for (const phase of ['result', 'idle']) {
    frameSeine(camera, { ...options, state: { phase, nodes: [] } });
    assert.equal(camera.top, 54);
    checkVisible(camera, options, boat.x, 0, boat.z);
  }
  const large = frameSeine(camera, {
    ...options, state: { phase: 'setting', nodes }, fish: [{ x: 150, z: 158 }],
  });
  assert.equal(large.fits, false);
  assert.equal(large.distance, 72);
  for (const p of [boat, ...nodes]) checkVisible(camera, options, p.x, 0, p.z);
});

function meshes(group, wetOnly = false) {
  const visible = [];
  group.traverseVisible(obj => {
    if (obj.isMesh && (!wetOnly || !obj.userData.aboveWater)) visible.push(obj);
  });
  return visible;
}

function vertices(mesh) {
  const { index, attributes, drawRange } = mesh.geometry;
  assert.ok(drawRange.count > 0 && drawRange.count <= (index ?? attributes.position).count);
  return Array.from({ length: drawRange.count }, (_, i) => {
    const vertex = new THREE.Vector3().fromBufferAttribute(attributes.position, index ? index.getX(i) : i);
    assert.ok(Number.isFinite(vertex.lengthSq()));
    return vertex;
  });
}

test('真实缺口事件只往已有水上批次添加标记，离开活跃作业就清掉', () => {
  const view = createSeineView(new THREE.Group());
  const state = { phase: 'setting', nodes };
  view.update(state, boat);
  const [skirt, surface] = meshes(view.group);
  const count = surface.geometry.drawRange.count, wet = skirt.geometry.drawRange.count;
  view.update(state, boat, { x: -11, z: -101, side: '西' });
  assert.ok(surface.geometry.drawRange.count > count);
  assert.equal(skirt.geometry.drawRange.count, wet);
  assert.ok(vertices(surface).some(p => p.x < -12 && Math.abs(p.z + 101) < .1));
  view.update({ phase: 'result', nodes: [] }, boat, { x: -11, z: -101, side: '西' });
  assert.equal(meshes(view.group).length, 0);
});

test('下网前只有跟随真实船尾的虚标；静止部署有实物浮子，没有凭空增加的网段', () => {
  const view = createSeineView(new THREE.Group());
  assert.equal(meshes(view.group).length, 0);
  for (const heading of [Math.PI, Math.PI / 2]) {
    view.update({ phase: 'preview', nodes: [] }, { ...boat, heading });
    const preview = new THREE.Box3().setFromPoints(meshes(view.group).flatMap(vertices));
    const center = preview.getCenter(new THREE.Vector3());
    assert.ok(Math.abs(center.x - (heading === Math.PI ? -11 : -13.6542)) < .01);
    assert.ok(Math.abs(center.z - (heading === Math.PI ? -107.3458 : -110)) < .01);
    assert.ok(preview.min.y > .02 && preview.max.y < .3);
  }
  view.update({ phase: 'deploying', nodes: [nodes[0]], progress: 0 }, boat);
  assert.equal(meshes(view.group, true).length, 0);
  assert.ok(meshes(view.group).flatMap(vertices).some(p => p.y > 1), '起点有立体旗标');
});

test('320 竖屏的起点红旗在绕行、靠回时均有可见面积，位置不会随船漂移', () => {
  const camera = new THREE.OrthographicCamera();
  const view = createSeineView(new THREE.Group());
  const viewport = { width: 320, height: 568, insets: { top: 94, bottom: 166, left: 12, right: 12 } };
  for (const phase of ['setting', 'closed']) {
    const state = { phase, nodes };
    const moved = { ...boat, x: 14, z: -116 };
    view.update(state, moved);
    frameSeine(camera, { ...viewport, boat: moved, state, fish });
    const flag = new THREE.Box3();
    for (const mesh of meshes(view.group)) {
      const { index, attributes } = mesh.geometry;
      vertices(mesh).forEach((p, i) => {
        const c = new THREE.Color().fromBufferAttribute(attributes.color, index.getX(i));
        if (p.y < 1 || c.r < 2 * c.g) return;
        assert.ok(Math.hypot(p.x - nodes[0].x, p.z - nodes[0].z) < 2);
        flag.expandByPoint(p.project(camera));
      });
    }
    const size = flag.getSize(new THREE.Vector3());
    assert.ok(size.x * 160 >= 8 && size.y * 284 >= 6, '红旗投影不足 8×6 CSS 像素');
  }
});

test('实铺保留缺口，仅封圈补末段；下沉、收底、收网、取消均按真实进度且不改规则节点', () => {
  const view = createSeineView(new THREE.Group());
  const square = [{x:0,z:0}, {x:10,z:0}, {x:10,z:10}, {x:0,z:10}, {x:0,z:2}].map(Object.freeze);
  function skirt(phase, progress, recovery) {
    view.update({ phase, nodes: square, progress, recovery }, boat);
    return meshes(view.group, true).flatMap(vertices);
  }
  const bottom = points => Math.min(...points.map(p => p.y));
  const xMax = points => Math.max(...points.map(p => p.x));
  const deploying = skirt('deploying', .3);
  assert.ok(bottom(deploying) < 0 && bottom(deploying) > -2.2);
  const open = skirt('setting', 0);
  assert.ok(Math.abs(bottom(open) + 2.2) < 1e-5);
  function spansGap(points) {
    for (let i = 0; i < points.length; i += 3) {
      const tri = points.slice(i, i + 3);
      if (tri.every(p => p.x === 0) && tri.some(p => p.z === 0) && tri.some(p => p.z === 2)) return true;
    }
    return false;
  }
  assert.equal(spansGap(open), false);
  assert.equal(spansGap(skirt('pursing', 0)), true);
  const half = skirt('pursing', .5);
  const closed = skirt('closed', 0);
  const bottomEdge = points => points.filter(p => p.y < -2.19);
  assert.ok(xMax(bottomEdge(half)) < 10 && xMax(bottomEdge(closed)) < xMax(bottomEdge(half)));
  assert.equal(xMax(closed), 10, '水面仍在原位');
  const hauling = skirt('hauling', .5);
  assert.equal(xMax(hauling), 5);
  assert.ok(bottom(hauling) > bottom(closed));
  const recovery = { phase: 'hauling', progress: .5 };
  assert.deepEqual(skirt('recovering', 0, recovery), hauling);
  assert.equal(xMax(skirt('recovering', .5, recovery)), 2.5, '取消不先恢复整网');
  view.update({ phase: 'result', nodes: [] }, boat);
  assert.equal(meshes(view.group).length, 0);
});

test('预热覆盖双通道；128 节点的满网、收网与十次重开共享固定程序输入和资源', () => {
  const world = new THREE.Group();
  const view = createSeineView(world);
  view.warmup();
  const warmed = meshes(world);
  assert.ok(warmed.length > 0 && meshes(world, true).length > 0);
  const geometries = new Set(warmed.map(m => m.geometry));
  const materials = new Set(warmed.map(m => m.material));
  const resources = new Set([...geometries, ...materials, ...warmed.map(m => m.material.map).filter(Boolean)]);
  const disposed = [];
  for (const resource of resources) resource.addEventListener('dispose', () => disposed.push(resource));
  const ring = Array.from({ length: 128 }, (_, i) => ({
    x: Math.cos(Math.PI * i / 64) * 14.31, z: Math.sin(Math.PI * i / 64) * 14.31 - 110,
  }));
  const line = Array.from({ length: 128 }, (_, i) => ({ x: i * 90 / 127, z: -110 }));
  for (let iteration = 0; iteration < 10; iteration++) {
    for (const phase of ['deploying', 'setting', 'pursing', 'closed', 'hauling', 'recovering']) {
      view.update({ phase, nodes: phase === 'setting' ? line : ring, progress: .4 }, boat);
      for (const wet of [true, false]) {
        const batch = meshes(world, wet);
        assert.ok(batch.length > 0 && batch.length <= (wet ? 3 : 4));
        let triangles = 0;
        for (const mesh of batch) {
          assert.ok(warmed.includes(mesh) && geometries.has(mesh.geometry) && materials.has(mesh.material));
          assert.ok(!mesh.castShadow && !mesh.material.isShaderMaterial);
          assert.ok(!mesh.material.transparent || mesh.material.side !== THREE.DoubleSide || mesh.material.forceSinglePass);
          const points = vertices(mesh);
          triangles += points.length / 3 * (mesh.isInstancedMesh ? mesh.count : 1);
          if (mesh.userData.aboveWater) assert.ok(points.every(p => p.y > .02));
          else assert.ok(points.some(p => p.y < 0));
        }
        assert.ok(triangles <= (wet ? 1500 : 2000));
      }
    }
    view.update({ phase: 'idle', nodes: [] }, boat);
    assert.equal(meshes(world).length, 0);
    assert.equal(view.group.children.length, warmed.length);
  }
  view.dispose();
  view.dispose();
  assert.equal(view.group.parent, null);
  assert.equal(disposed.length, resources.size);
  assert.deepEqual(new Set(disposed), resources);
});
