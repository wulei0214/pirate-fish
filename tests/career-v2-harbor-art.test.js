import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createHarborArt } from '../src/career-v2/harbor-art.js';
import { WORLD, isShoreHazard } from '../src/career-v2/world.js';
import { groundHeightAt } from '../src/game/island-terrain.js';
import { BOAT_BEAM, BOAT_LENGTH } from '../src/game/boat.js';

function meshes(root) {
  const result = [];
  root.traverse(node => { if (node.isMesh) result.push(node); });
  return result;
}

function triangles(mesh) {
  return (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3 * (mesh.count ?? 1);
}

function eachVertex(root, visit) {
  root.updateMatrixWorld(true);
  const v = new THREE.Vector3();
  for (const mesh of meshes(root)) {
    const points = mesh.geometry.attributes.position;
    for (let i = 0; i < points.count; i++) visit(v.fromBufferAttribute(points, i).applyMatrix4(mesh.matrixWorld));
  }
}

test('四岛新增模型不侵入可航水域或停泊船身，暖灯只装在母港', () => {
  const art = createHarborArt();
  for (const i of WORLD.islands) {
    const root = new THREE.Group();
    root.position.set(i.x, 0, i.z);
    art.decorateIsland(i, root, (x, z) => groundHeightAt(i.x + x, i.z + z, WORLD.islands));
    const props = meshes(root);
    assert.ok(props.length > 0 && props.length <= 2, `${i.id}：最多两批岛屿装饰`);
    assert.ok(props.reduce((n, mesh) => n + triangles(mesh), 0) <= 950, `${i.id}：装饰三角面预算`);
    assert.equal(props.some(mesh => mesh.material.isMeshBasicMaterial), i.id === 'home', `${i.id}：无额外导航灯`);
    const { ax, az, bx, bz, halfWidth } = i.dockBarrier;
    const length = Math.hypot(bx - ax, bz - az);
    const ux = (bx - ax) / length, uz = (bz - az) / length;
    eachVertex(root, v => {
      const along = (v.x - ax) * ux + (v.z - az) * uz;
      const across = (v.x - ax) * uz - (v.z - az) * ux;
      const onDock = along >= -1e-5 && along <= length + 1e-5 && Math.abs(across) <= halfWidth + 1e-5;
      assert.ok(Number.isFinite(v.y) && (onDock || isShoreHazard(v)), `${i.id}：顶点超出现有栈桥或岸线碰撞`);
      const berthAlong = (v.x - i.berth.x) * ux + (v.z - i.berth.z) * uz;
      const berthAcross = (v.x - i.berth.x) * uz - (v.z - i.berth.z) * ux;
      assert.ok(Math.abs(berthAlong) > BOAT_LENGTH / 2 || Math.abs(berthAcross) > BOAT_BEAM / 2,
        `${i.id}：装饰侵入停泊船身`);
    });
  }
});

test('鱼群、沉船和漂流箱各用一批可见几何，并在各航线复用资源', () => {
  const art = createHarborArt();
  const geometryByKind = new Map();
  const envelopes = {
    fish: { maxTriangles: 360, minWidth: 3, maxWidth: 9, minHeight: .04, maxHeight: .45 },
    float: { maxTriangles: 220, minWidth: 1.6, maxWidth: 4, minHeight: .5, maxHeight: 1.5 },
    wreck: { maxTriangles: 360, minWidth: 3.7, maxWidth: 7, minHeight: 1.8, maxHeight: 3.7 },
  };
  for (const site of WORLD.sites) {
    const root = new THREE.Group();
    root.position.set(site.x, 0, site.z);
    art.decorateSite(site, root);
    const expected = envelopes[site.kind];
    const parts = meshes(root);
    assert.equal(parts.length, expected ? 1 : 0, `${site.kind}：礁石、海鸟由原场景负责`);
    if (!expected) continue;
    const [mesh] = parts;
    assert.ok(triangles(mesh) <= expected.maxTriangles, `${site.kind}：超三角面预算`);
    assert.ok(mesh.material.vertexColors, `${site.kind}：同批也应保留不同部件颜色`);
    assert.ok(mesh.geometry.attributes.color.count === mesh.geometry.attributes.position.count);
    const bounds = new THREE.Box3().setFromObject(root, true);
    const width = Math.max(bounds.max.x - bounds.min.x, bounds.max.z - bounds.min.z);
    assert.ok(width >= expected.minWidth && width <= expected.maxWidth, `${site.kind}：投影轮廓失衡 (${width})`);
    assert.ok(bounds.max.y >= expected.minHeight && bounds.max.y <= expected.maxHeight, `${site.kind}：出水轮廓失衡`);
    const { center } = mesh.geometry.boundingSphere;
    assert.ok(Math.hypot(center.x, center.z) < 1, `${site.kind}：模型偏离互动锚点`);
    if (geometryByKind.has(site.kind)) assert.equal(mesh.geometry, geometryByKind.get(site.kind));
    geometryByKind.set(site.kind, mesh.geometry);
  }
  assert.equal(new Set(geometryByKind.values()).size, 3, '三类地点不可退化为同一块通用木板');
});
