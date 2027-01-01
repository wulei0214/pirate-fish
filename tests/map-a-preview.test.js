import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { getQualityProfile } from '../src/game/quality.js';
import { groundHeightAt } from '../src/game/island-terrain.js';
import { harborRouteDistance, isReefSiteAvailable, nearestBuoyDistance } from '../src/game/reef.js';
import { createSceneWorld, ISLANDS } from '../src/game/scene.js';
import { SEABED_DEPTH, SEABED_FIELD, SEABED_TRIANGLES, createSeabedFieldGeometry, seabedHeightAt } from '../src/game/seabed-field.js';
import { getCameraPose, getOrthographicBounds } from '../src/game/view.js';
import { CLASSIC_WORLD, MAP_A } from '../src/game/world-data.js';

const quality = getQualityProfile();
const locations = [[-22, 17], [52, 42], [64, -58], [-96, 30]];
const field = { minX: -130, maxX: 100, minZ: -95, maxZ: 75, segmentsX: 160, segmentsZ: 120 };
const harborRoute = { waypoints: [[-3.6, 20.1], [0.2, 20.1], [2.8, 17.2], [6, 13.2], [10, 10.2]], buoys: [] };
const candidate = { islands: ISLANDS.map((island, i) => ({ ...island, x: locations[i][0], z: locations[i][1] })), field, harborRoute };

test('地图 A 为六个现有鱼群提供稳定的渔场身份和候选坐标', () => {
  assert.equal(CLASSIC_WORLD.islands, ISLANDS);
  assert.deepEqual(MAP_A.islands.map(({ x, z }) => [x, z]), locations);
  assert.deepEqual(MAP_A.harborRoute.waypoints, harborRoute.waypoints);
  assert.deepEqual(MAP_A.field, field);
  assert.equal(new Set(MAP_A.grounds.map(ground => ground.id)).size, 6);
  assert.deepEqual(MAP_A.grounds.map(({ schoolId, name, x, z }) => [schoolId, name, x, z]), [
    [0, '银湾', -48, 39], [1, '海草床', -82, 58], [2, '珊瑚外坡', 75, 62],
    [3, '岩脊背风湾', 33, -68], [4, '沙洲外浅滩', -115, 4], [5, '沉船礁', 32, 16],
  ]);
});

test('选用地图 A 时更换岛屿和碰撞位置并移除旧航标，默认场景仍使用旧图', () => {
  const classic = createSceneWorld(new THREE.Scene(), quality);
  const preview = createSceneWorld(new THREE.Scene(), quality, MAP_A);
  assert.equal(classic.islands, ISLANDS);
  assert.equal(classic.routeMarkers.length, 4);
  assert.equal(classic.navigationBlockers.length, 8);
  const centers = points => points.map(({ x, z }) => [x, z]);
  assert.deepEqual(centers(preview.islands), locations);
  assert.deepEqual(centers(preview.obstacles), locations);
  assert.deepEqual(preview.navigationBlockers.map(island => [island.position.x, island.position.z]), locations);
  assert.equal(preview.routeMarkers.length, 0);
  assert.equal(preview.harborRoute, MAP_A.harborRoute);
  assert.equal(preview.field, MAP_A.field);
});

test('活动岛屿数组给海床、岸坡和网格提供相同的覆盖参数', () => {
  const { islands, world } = createSceneWorld(new THREE.Scene(), quality, candidate);
  const mesh = world.getObjectByName('seabed-field');
  const { geometry } = mesh;
  const { min, max } = geometry.boundingBox;
  assert.deepEqual([min.x, max.x, min.z, max.z], [-130, 100, -95, 75]);
  assert.equal(geometry.attributes.position.count, 19481);
  assert.equal(geometry.index.count / 3, SEABED_TRIANGLES);
  assert.equal(geometry.userData.triangles, 38400);
  assert.equal(world.children.filter(item => item.name === 'seabed-field').length, 1);
  assert.equal(mesh.castShadow, false);
  assert.equal(mesh.material.transparent, false);
  assert.equal(mesh.userData.aboveWater, undefined);
  assert.equal(candidate.islands.field, undefined, '构建场景不能修改调用方提供的数组');
  assert.ok(Math.abs(groundHeightAt(-112, 30, islands) - (-1.1042717302)) < 1e-6);
  assert.equal(groundHeightAt(-112, 30, candidate.islands), -3.5);
  assert.equal(seabedHeightAt(-112, 30, candidate.islands, field), groundHeightAt(-112, 30, islands));
  assert.equal(seabedHeightAt(-112, 30, MAP_A.islands), groundHeightAt(-112, 30, islands));
  assert.equal(seabedHeightAt(-130, 30, islands), -3.5);
  const position = geometry.attributes.position;
  const index = 88 * 161 + 13;
  assert.ok(Math.abs(position.getY(index) - seabedHeightAt(position.getX(index), position.getZ(index), islands)) < 1e-6);
  assert.equal(SEABED_FIELD.minX, -75);
});

test('礁区按活动矩形落位并避让所选航道', () => {
  const crossing = { waypoints: [[-112, 24], [-112, 36]], buoys: [] };
  const { islands, reef } = createSceneWorld(new THREE.Scene(), quality, candidate);
  assert.equal(isReefSiteAvailable(-112, 30, islands), true);
  assert.equal(isReefSiteAvailable(-112, 30, islands, undefined, { harborRoute: crossing }), false);
  assert.equal(harborRouteDistance(-112, 30, crossing), 0);
  assert.equal(nearestBuoyDistance(-4, 10.5, harborRoute), Infinity);
  assert.equal(nearestBuoyDistance(-4, 10.5), 0);
  const moved = createSceneWorld(new THREE.Scene(), quality, { ...candidate, harborRoute: crossing });
  const instances = plan => Object.values(plan).filter(Array.isArray).flat();
  assert.ok(instances(reef.plan).some(item => item.x < -75 && harborRouteDistance(item.x, item.z, crossing) < 3.4));
  for (const item of instances(moved.reef.plan)) {
    assert.ok(harborRouteDistance(item.x, item.z, crossing) >= 3.4);
    assert.equal(item.y, seabedHeightAt(item.x, item.z, moved.islands));
  }
});

function moveView(scene, x, z, aspect, distance = 30) {
  const { left, right, top, bottom } = getOrthographicBounds(distance, aspect);
  const camera = new THREE.OrthographicCamera(left, right, top, bottom, 0.1, 500);
  const pose = getCameraPose({ x, z }, distance, aspect);
  camera.position.copy(pose.position);
  camera.lookAt(new THREE.Vector3().copy(pose.lookAt));
  scene.updateMatrixWorld();
  camera.updateMatrixWorld();
  scene.onBeforeRender(null, scene, camera);
  return camera;
}

test('地图 A 的深水底层和入画过渡面共用一次提交，离开视锥后恢复底层范围', () => {
  const scene = new THREE.Scene();
  const { world } = createSceneWorld(scene, quality, MAP_A, { optimizeSeabed: true });
  const seabed = world.children.filter(mesh => ['base', 'transition', 'batch'].includes(mesh.userData.seabedRole));
  assert.equal(seabed.length, 1);
  const [mesh] = seabed;
  assert.ok(mesh.material.vertexColors && !mesh.castShadow && mesh.receiveShadow);
  assert.equal(mesh.geometry.groups.length, 0, '单一材质与连续索引范围只提交一次');

  for (const [w, h] of [[1440, 900], [960, 600], [390, 844]]) {
    moveView(scene, 135, 58, w / h);
    assert.deepEqual(mesh.geometry.drawRange, { start: 0, count: 72 * 3 }, `远海 B ${w}×${h}`);
  }
  moveView(scene, 32, 16, 1440 / 900);
  assert.deepEqual(mesh.geometry.drawRange, { start: 0, count: (72 + 2955 + 2500 + 2909) * 3 }, '沉船礁跨三个岛片');
  const wreckIndices = mesh.geometry.index.array.slice(0, mesh.geometry.drawRange.count);
  moveView(scene, -115, 4, 390 / 844);
  assert.deepEqual(mesh.geometry.drawRange, { start: 0, count: (72 + 2628) * 3 }, '沙洲保留完整过渡面');
  moveView(scene, 0, -140, 390 / 844);
  assert.deepEqual(mesh.geometry.drawRange, { start: 0, count: 72 * 3 });
  moveView(scene, 32, 16, 1440 / 900);
  assert.deepEqual(mesh.geometry.index.array.slice(0, mesh.geometry.drawRange.count), wreckIndices, '再次入画恢复原索引');
});

test('地图 A 合批后的全部过渡三角保留原网格的绕序、位置、顶点色和法线', () => {
  const scene = new THREE.Scene();
  const { world } = createSceneWorld(scene, quality, MAP_A, { optimizeSeabed: true });
  const { geometry } = world.getObjectByName('seabed-field');
  moveView(scene, 0, 0, 2.5, 72);
  const original = createSeabedFieldGeometry(MAP_A.islands);
  const attributes = ['position', 'color', 'normal'];
  const signature = (mesh, triangle) => triangle.flatMap(i => attributes.flatMap(name => {
    const attr = mesh.attributes[name];
    return [attr.getX(i), attr.getY(i), attr.getZ(i)];
  })).join(',');
  const expected = new Set();
  const { position, normal } = original.attributes;
  for (let offset = 0; offset < original.index.count; offset += 3) {
    const triangle = Array.from(original.index.array.subarray(offset, offset + 3));
    if (triangle.every(i => position.getY(i) === SEABED_DEPTH.deep
      && normal.getX(i) === 0 && normal.getY(i) === 1 && normal.getZ(i) === 0)) continue;
    expected.add(signature(original, triangle));
  }
  assert.equal(expected.size, 10_992);
  const baseIndices = 72 * 3;
  assert.equal(geometry.drawRange.count, baseIndices + expected.size * 3);
  for (let offset = baseIndices; offset < geometry.drawRange.count; offset += 3) {
    const triangle = Array.from(geometry.index.array.subarray(offset, offset + 3));
    assert.ok(expected.delete(signature(geometry, triangle)), `意外或重复三角 ${offset / 3}`);
  }
  assert.equal(expected.size, 0);
});

test('地图 A 的深水底层与过渡面保留原高度且不会露出原来被挡的色斑', () => {
  const scene = new THREE.Scene();
  const { world } = createSceneWorld(scene, quality, MAP_A, { optimizeSeabed: true });
  moveView(scene, 0, 0, 2.5, 72);
  const optimized = world.children.filter(mesh => mesh.userData.seabedRole);
  const reference = new THREE.Mesh(createSeabedFieldGeometry(MAP_A.islands));
  const ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
  for (const [x, z] of [[98, 42], [-128, 30], [-118.7, 19.4], [-112, 30], [-91.5, 4.17], [22.3, -22.7]]) {
    ray.ray.origin.set(x, 1, z);
    const expected = ray.intersectObject(reference)[0].point.y;
    const result = ray.intersectObjects(optimized)[0];
    assert.ok(result, `海床缺口 ${x}, ${z}`);
    assert.ok(Math.abs(result.point.y - expected) < 1e-6, `${x}, ${z}: ${result.point.y} vs ${expected}`);
    assert.notEqual(result.object.userData.seabedRole, 'patches');
  }
});

test('地图 A 仅提交至少部分露出深水底层矩形的色斑，并保留跨边缘的色斑', () => {
  const reference = createSceneWorld(new THREE.Scene(), quality, MAP_A);
  const optimized = createSceneWorld(new THREE.Scene(), quality, MAP_A, { optimizeSeabed: true });
  const positions = world => world.getObjectByName('seabed-patches').geometry.attributes.position;
  const before = positions(reference.world);
  const after = positions(optimized.world);
  const crossesSouth = attr => Array.from({ length: attr.count }, (_, i) => attr.getZ(i))
    .filter(z => z > MAP_A.field.maxZ).sort((a, b) => a - b);
  assert.equal(after.count / 3, 120);
  assert.deepEqual(crossesSouth(after), crossesSouth(before));
  assert.ok(crossesSouth(after).length > 0);
  assert.ok(Array.from({ length: after.count }, (_, i) => after.getZ(i)).some(z => z < MAP_A.field.maxZ));
});
