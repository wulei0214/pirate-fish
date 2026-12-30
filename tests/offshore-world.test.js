import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { groundHeightAt } from '../src/game/island-terrain.js';
import { ISLANDS } from '../src/game/scene.js';

const GROUNDS = [
  { id: 'A', x: 15, z: -138, radius: 8, terrain: 'sand' },
  { id: 'B', x: 135, z: 58, radius: 8, terrain: 'reef' },
];
const PORT = { x: -8.6, z: 17.1 };
async function makeWorld() {
  const module = await import('../src/game/offshore-world.js').catch(error => {
    assert.fail(`远海场景模块尚未实现: ${error.code}`);
  });
  const world = new THREE.Group();
  const offshore = module.createOffshoreWorld({ world, grounds: GROUNDS, port: PORT });
  const meshes = {};
  world.traverse(object => { if (object.isMesh) meshes[object.name] = object; });
  return { world, offshore, meshes };
}
function pot(groundId = 'A', state = 'soaking') {
  const ground = GROUNDS.find(item => item.id === groundId);
  return { potId: groundId === 'A' ? 1 : 2, groundId, state, x: ground.x, z: ground.z,
    deployedAt: 10, soakSeconds: 0, haulSeconds: 0, catch: null, sorted: false };
}
function run(pots = [], time = 10, phase = 'active') { return { phase, time, pots }; }
function matrixAt(mesh, index) {
  const matrix = new THREE.Matrix4();
  mesh.getMatrixAt(index, matrix);
  return matrix;
}
function positionAt(mesh, index) { return new THREE.Vector3().setFromMatrixPosition(matrixAt(mesh, index)); }
function triangles(mesh) {
  const geometry = mesh.geometry;
  return (geometry.index?.count ?? geometry.attributes.position.count) / 3 * (mesh.isInstancedMesh ? mesh.count : 1);
}

test('world 首帧前建齐对象，非作业阶段与reset隐藏全部实例但保留资源', async () => {
  const { world, offshore, meshes } = await makeWorld();
  assert.equal(Object.keys(meshes).length, 3);
  assert.deepEqual(Object.values(meshes).map(mesh => mesh.visible), [false, false, false]);
  const original = world.children.slice();
  const active = run([pot()]);
  offshore.update(active, 10);
  assert.ok(Object.values(meshes).every(mesh => mesh.visible));
  for (const state of [null, run([], 0, 'preparing'), run([], 80, 'completed')]) {
    offshore.update(state, 80);
    assert.equal(offshore.getStats().calls, 0);
    assert.equal(offshore.getStats().buoyCount, 0);
    assert.equal(offshore.getStats().potCount, 0);
    assert.ok(Object.values(meshes).every(mesh => !mesh.visible));
    offshore.update(active, 10);
  }
  const before = structuredClone(active);
  offshore.reset();
  assert.deepEqual(world.children, original);
  assert.deepEqual(active, before);
  assert.equal(offshore.getStats().calls, 0);
});

test('world 投放落底、起笼上升使用航次模拟秒，回收移除对应浮标', async () => {
  const { offshore, meshes } = await makeWorld();
  const cage = meshes['offshore-pots'];
  const buoy = meshes['offshore-buoys'];
  const item = pot();
  const voyage = run([item]);
  offshore.update(voyage, 1000);
  const start = positionAt(cage, 0);
  voyage.time = 11;
  offshore.update(voyage, 2000);
  const halfway = positionAt(cage, 0);
  voyage.time = 13;
  offshore.update(voyage, 3000);
  const settled = positionAt(cage, 0);
  assert.ok(start.y > halfway.y && halfway.y > settled.y);
  assert.equal(settled.x, 15);
  assert.equal(settled.z, -138);
  cage.geometry.computeBoundingBox();
  const bounds = cage.geometry.boundingBox.clone().applyMatrix4(matrixAt(cage, 0));
  assert.ok(bounds.min.y >= -3.501, `蟹笼底缘 ${bounds.min.y} 穿透海床`);
  assert.ok(bounds.max.y < -2.5);
  const frozen = Array.from(cage.instanceMatrix.array);
  offshore.update(voyage, 9000);
  assert.deepEqual(Array.from(cage.instanceMatrix.array), frozen);
  item.state = 'hauling';
  item.haulSeconds = 1;
  offshore.update(voyage, 9000);
  assert.ok(positionAt(cage, 0).y > settled.y);
  item.state = 'retrieved';
  offshore.update(voyage, 9000);
  assert.equal(cage.count, 0);
  assert.equal(buoy.count, 0);
  assert.equal(cage.visible, false);
  assert.equal(buoy.visible, false);
});

test('world 两笼位置独立、A/B浮标颜色和剪影可区分，水下笼不进入干网格缓存', async () => {
  const { offshore, meshes } = await makeWorld();
  const a = pot('A', 'ready');
  const b = pot('B', 'ready');
  b.x += 1.25;
  b.z -= 0.75;
  offshore.update(run([a, b], 60), 60);
  const buoy = meshes['offshore-buoys'];
  const cage = meshes['offshore-pots'];
  assert.equal(buoy.count, 2);
  assert.equal(cage.count, 2);
  assert.deepEqual([positionAt(buoy, 0).x, positionAt(buoy, 0).z], [15, -138]);
  assert.deepEqual([positionAt(cage, 1).x, positionAt(cage, 1).z], [136.25, 57.25]);
  const ca = new THREE.Color(); const cb = new THREE.Color();
  buoy.getColorAt(0, ca); buoy.getColorAt(1, cb);
  assert.notDeepEqual(ca.toArray(), cb.toArray());
  const sa = new THREE.Vector3().setFromMatrixScale(matrixAt(buoy, 0));
  const sb = new THREE.Vector3().setFromMatrixScale(matrixAt(buoy, 1));
  assert.ok(Math.abs(sa.x / sa.y - sb.x / sb.y) > 0.2, 'A/B剪影比例应不同');
  assert.equal(buoy.userData.aboveWater, true);
  assert.notEqual(cage.userData.aboveWater, true);
  assert.notEqual(meshes['offshore-grounds'].userData.aboveWater, true);
  a.state = 'retrieved';
  offshore.update(run([a, b], 60), 60);
  assert.equal(buoy.count, 1);
  assert.equal(positionAt(buoy, 0).x, 136.25);
});

test('world 局部砂砾/礁缘海床不高于既有深底，定位标覆盖两个作业点', async () => {
  const { offshore, meshes } = await makeWorld();
  offshore.update(run(), 0);
  const terrain = meshes['offshore-grounds'];
  const position = terrain.geometry.attributes.position;
  const color = terrain.geometry.attributes.color;
  const groundColors = [new Set(), new Set()];
  const markers = [0, 0];
  const groundHeights = [new Set(), new Set()];
  for (let i = 0; i < position.count; i += 1) {
    const x = position.getX(i); const y = position.getY(i); const z = position.getZ(i);
    const index = x < 70 ? 0 : 1;
    const ground = GROUNDS[index];
    assert.ok(Math.abs(x - ground.x) < 20 && Math.abs(z - ground.z) < 20, '海床仅覆盖两个局部作业点');
    if (y < 0) {
      assert.ok(y <= -3.5 + 1e-6, `地形高于查询海床: ${y}`);
      assert.ok(y >= -3.63, `局部地形深度不匹配: ${y}`);
      groundHeights[index].add(y.toFixed(3));
      groundColors[index].add([color.getX(i), color.getY(i), color.getZ(i)].join(','));
      assert.equal(groundHeightAt(x, z, ISLANDS), -3.5);
    } else markers[index] += 1;
  }
  assert.ok(markers.every(count => count > 10));
  assert.ok(groundColors.every(colors => colors.size > 1));
  assert.notDeepEqual([...groundColors[0]], [...groundColors[1]]);
  assert.ok(groundHeights[1].size > 1, '礁缘保留低幅深水过渡');
});

test('world 满载实际几何预算≤970三角和4calls，帧间资源及对象稳定', async () => {
  const { world, offshore, meshes } = await makeWorld();
  const voyage = run([pot('A', 'ready'), pot('B', 'ready')], 60);
  offshore.update(voyage, 60);
  const original = Object.values(meshes).map(mesh => [mesh, mesh.geometry, mesh.material, mesh.instanceMatrix?.array, mesh.instanceColor?.array]);
  const actualTriangles = Object.values(meshes).reduce((sum, mesh) => sum + triangles(mesh), 0);
  const stats = offshore.getStats();
  assert.equal(stats.triangles, actualTriangles);
  assert.equal(stats.calls, Object.values(meshes).filter(mesh => mesh.visible).length);
  assert.ok(actualTriangles <= 970, `${actualTriangles}超过灰盒预算`);
  assert.ok(stats.calls <= 4);
  assert.deepEqual(stats.meshCounts, { grounds: 1, buoys: 2, pots: 2 });
  for (let frame = 0; frame < 180; frame += 1) {
    voyage.time = 60 + frame / 60;
    offshore.update(voyage, 6000 + frame);
  }
  assert.equal(world.children.length, 3);
  for (const [mesh, geometry, material, matrix, colors] of original) {
    assert.equal(mesh.geometry, geometry);
    assert.equal(mesh.material, material);
    assert.equal(mesh.instanceMatrix?.array, matrix);
    assert.equal(mesh.instanceColor?.array, colors);
    assert.ok(material.isMeshStandardMaterial || material.isMeshBasicMaterial);
    assert.equal(material.map, null);
    assert.equal(material.transparent, false);
  }
  assert.equal(Object.values(meshes).filter(mesh => mesh.isLight).length, 0);
});

test('world 无效坐标与超额蟹笼不写入NaN矩阵，dispose只释放自有资源且幂等', async () => {
  const { world, offshore, meshes } = await makeWorld();
  const external = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  world.add(external);
  let externalDisposes = 0;
  external.geometry.addEventListener('dispose', () => { externalDisposes += 1; });
  offshore.update(run([{ ...pot(), x: NaN }, pot('B'), pot('A'), pot('B')], NaN), Infinity);
  assert.ok(offshore.getStats().potCount <= 2);
  for (const mesh of Object.values(meshes)) {
    if (mesh.isInstancedMesh) assert.ok(Array.from(mesh.instanceMatrix.array).every(Number.isFinite));
  }
  const disposed = new Map();
  for (const mesh of Object.values(meshes)) {
    for (const resource of [mesh.geometry, mesh.material]) {
      disposed.set(resource, 0);
      resource.addEventListener('dispose', () => disposed.set(resource, disposed.get(resource) + 1));
    }
  }
  offshore.dispose();
  offshore.dispose();
  offshore.update(run([pot()], 60), 60);
  assert.deepEqual(world.children, [external]);
  assert.equal(externalDisposes, 0);
  assert.ok([...disposed.values()].every(count => count === 1));
  assert.equal(offshore.getStats().calls, 0);
});
