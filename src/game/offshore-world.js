import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { OFFSHORE_GROUNDS, OFFSHORE_SETTINGS } from './offshore-config.js';

const FLOOR = -3.5;
const BASE = -3.62;
const COLORS = ['#e9b751', '#78c8ce'];
const MAX_POTS = 2;

function triangleCount(geometry) {
  return (geometry.index?.count ?? geometry.attributes.position.count) / 3;
}

// 部件由这里接管：转换后的临时几何与原几何各释放一次；合并产物归系统所有。
function part(geometry, color, x = 0, y = 0, z = 0) {
  const result = geometry.index ? geometry.toNonIndexed() : geometry;
  if (result !== geometry) geometry.dispose();
  result.translate(x, y, z);
  result.deleteAttribute('uv');
  const tint = new THREE.Color(color);
  const colors = new Float32Array(result.attributes.position.count * 3);
  for (let i = 0; i < colors.length; i += 3) {
    colors[i] = tint.r; colors[i + 1] = tint.g; colors[i + 2] = tint.b;
  }
  result.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return result;
}

function merge(parts) {
  const geometry = mergeGeometries(parts, false);
  for (const source of parts) source.dispose();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function createGroundGeometry(grounds) {
  const parts = [];
  for (let index = 0; index < grounds.length; index += 1) {
    const ground = grounds[index];
    const reef = index === 1;
    const plane = new THREE.PlaneGeometry(28, 24, 6, 6);
    plane.rotateX(-Math.PI / 2);
    const positions = plane.attributes.position;
    for (let i = 0; i < positions.count; i += 1) {
      const x = positions.getX(i);
      // 礁缘只向深处过渡，不抬高既有 -3.5 的查询海床。
      positions.setY(i, reef ? BASE + 0.075 * (x / 28 + 0.5) : BASE + 0.012);
    }
    plane.computeVertexNormals();
    parts.push(part(plane, reef ? '#4c827e' : '#a7b69b', ground.x, 0, ground.z));
    const count = reef ? 12 : 18;
    for (let i = 0; i < count; i += 1) {
      const angle = i * 2.399963;
      const radius = 3 + (i % 5) * 1.7;
      const stone = new THREE.OctahedronGeometry(1, 0);
      stone.scale(reef ? 1.2 : 0.4, reef ? 0.045 : 0.018, reef ? 0.8 : 0.3);
      parts.push(part(stone, reef ? (i % 2 ? '#75918a' : '#5d7774') : (i % 2 ? '#ccd0b0' : '#839d8b'),
        ground.x + Math.cos(angle) * radius, reef ? -3.55 : -3.58, ground.z + Math.sin(angle) * radius));
    }
    // 固定作业点旗标与局部海床共用一次提交；偏移出投放中心，避免与蟹笼重叠。
    const markerX = ground.x + 3;
    const markerZ = ground.z + 2.5;
    parts.push(part(new THREE.BoxGeometry(0.09, 1.4, 0.09), '#ebe4ca', markerX, 0.76, markerZ));
    const sign = reef ? new THREE.BoxGeometry(1.05, 0.48, 0.18) : new THREE.OctahedronGeometry(0.52, 0);
    parts.push(part(sign, COLORS[index], markerX, 1.45, markerZ));
  }
  return merge(parts);
}

function createBuoyGeometry() {
  return merge([
    part(new THREE.OctahedronGeometry(0.46, 0), '#ffffff', 0, 0.49, 0),
    part(new THREE.BoxGeometry(0.07, 0.65, 0.07), '#b6b49f', 0, 1.02, 0),
    part(new THREE.BoxGeometry(0.55, 0.28, 0.05), '#ffffff', 0.23, 1.3, 0),
  ]);
}

function createPotGeometry() {
  const parts = [];
  // 空心框架和顶面横栅能直接辨认蟹笼，不靠数字或不透明实心方块代替。
  for (const y of [0.035, 0.615]) {
    for (const z of [-0.48, 0.48]) parts.push(part(new THREE.BoxGeometry(1.25, 0.07, 0.07), '#ffffff', 0, y, z));
    for (const x of [-0.59, 0.59]) parts.push(part(new THREE.BoxGeometry(0.07, 0.07, 0.96), '#ffffff', x, y, 0));
  }
  for (const x of [-0.59, 0.59]) {
    for (const z of [-0.48, 0.48]) parts.push(part(new THREE.BoxGeometry(0.07, 0.58, 0.07), '#ffffff', x, 0.325, z));
  }
  for (const x of [-0.2, 0.2]) parts.push(part(new THREE.BoxGeometry(0.045, 0.045, 0.96), '#b3c7bc', x, 0.615, 0));
  return merge(parts);
}

/** 在第一次 renderUnderwater 扫描前调用。只读取航次状态；reset 保留资源，dispose 释放自有资源。 */
export function createOffshoreWorld({ world, grounds = OFFSHORE_GROUNDS, port } = {}) {
  if (!world?.add || !world?.remove) throw new TypeError('createOffshoreWorld requires a world');
  if (!Array.isArray(grounds) || grounds.length !== 2
    || grounds.some(ground => !Number.isFinite(ground.x) || !Number.isFinite(ground.z))) {
    throw new TypeError('createOffshoreWorld requires two finite grounds');
  }
  const groundIndex = new Map(grounds.map((ground, index) => [ground.id, index]));
  const terrainGeometry = createGroundGeometry(grounds);
  const buoyGeometry = createBuoyGeometry();
  const potGeometry = createPotGeometry();
  const material = () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true });
  const terrain = new THREE.Mesh(terrainGeometry, material());
  const buoys = new THREE.InstancedMesh(buoyGeometry, material(), MAX_POTS);
  const pots = new THREE.InstancedMesh(potGeometry, material(), MAX_POTS);
  terrain.name = 'offshore-grounds';
  buoys.name = 'offshore-buoys';
  pots.name = 'offshore-pots';
  buoys.userData.aboveWater = true;
  const meshes = [terrain, buoys, pots];
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  const buoyColors = COLORS.map(value => new THREE.Color(value));
  const cageColor = new THREE.Color('#547d70');
  const haulingColor = new THREE.Color('#e8d9a6');
  for (const mesh of meshes) {
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    world.add(mesh);
  }
  for (const mesh of [buoys, pots]) {
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < MAX_POTS; i += 1) {
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, color.set('#ffffff'));
    }
    mesh.count = 0;
  }
  const terrainTriangles = triangleCount(terrainGeometry);
  const buoyTriangles = triangleCount(buoyGeometry);
  const potTriangles = triangleCount(potGeometry);
  let disposed = false;

  function reset() {
    for (let i = 0; i < meshes.length; i += 1) meshes[i].visible = false;
    buoys.count = 0;
    pots.count = 0;
  }

  // run.time 是唯一动画时钟；暂停重复传入同一航次时，外部time变化不会推进下沉/起笼或浮动。
  function update(run, time) {
    if (disposed) return;
    if (run?.phase !== 'active') { reset(); return; }
    const t = Number.isFinite(run.time) ? run.time : 0;
    terrain.visible = true;
    let count = 0;
    const entries = run.pots;
    for (let i = 0; i < (entries?.length ?? 0) && count < MAX_POTS; i += 1) {
      const item = entries[i];
      if (!item || (item.state !== 'soaking' && item.state !== 'ready' && item.state !== 'hauling')) continue;
      const index = groundIndex.get(item.groundId);
      if (index === undefined || !Number.isFinite(item.x) || !Number.isFinite(item.z)) continue;
      const deployedAt = Number.isFinite(item.deployedAt) ? item.deployedAt : t;
      const sink = Math.min(1, Math.max(0, (t - deployedAt) / OFFSHORE_SETTINGS.deploySeconds));
      const haul = item.state === 'hauling' && Number.isFinite(item.haulSeconds)
        ? Math.min(1, Math.max(0, item.haulSeconds / OFFSHORE_SETTINGS.haulSeconds)) : 0;
      const y = item.state === 'hauling' ? FLOOR + 0.02 + haul * 3.25 : -0.68 + (FLOOR + 0.7) * sink;
      dummy.position.set(item.x, y, item.z);
      dummy.rotation.set(0, index * Math.PI / 4, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      pots.setMatrixAt(count, dummy.matrix);
      pots.setColorAt(count, item.state === 'hauling' ? haulingColor : cageColor);
      dummy.position.set(item.x, 0.1 + Math.sin(t * 1.7 + index * 2) * 0.055, item.z);
      dummy.rotation.set(0, index * Math.PI / 2, 0);
      // A为细高菱形，B为宽矮菱形；相同几何通过实例矩阵保持颜色以外的剪影区别。
      dummy.scale.set(index ? 1.35 : 0.85, index ? 0.72 : 1.15, index ? 1.35 : 0.85);
      dummy.updateMatrix();
      buoys.setMatrixAt(count, dummy.matrix);
      buoys.setColorAt(count, buoyColors[index]);
      count += 1;
    }
    buoys.count = count;
    pots.count = count;
    buoys.visible = count > 0;
    pots.visible = count > 0;
    buoys.instanceMatrix.needsUpdate = true;
    pots.instanceMatrix.needsUpdate = true;
    buoys.instanceColor.needsUpdate = true;
    pots.instanceColor.needsUpdate = true;
  }

  function getStats() {
    const calls = Number(terrain.visible) + Number(buoys.visible) + Number(pots.visible);
    const triangles = (terrain.visible ? terrainTriangles : 0)
      + (buoys.visible ? buoyTriangles * buoys.count : 0) + (pots.visible ? potTriangles * pots.count : 0);
    return {
      calls, drawCalls: calls, triangles,
      meshCounts: { grounds: Number(terrain.visible), buoys: buoys.count, pots: pots.count },
      meshCount: disposed ? 0 : 3, groundCount: terrain.visible ? grounds.length : 0,
      buoyCount: buoys.count, potCount: pots.count,
      capacityTriangles: terrainTriangles + (buoyTriangles + potTriangles) * MAX_POTS,
      trianglesByMesh: { grounds: terrainTriangles, buoy: buoyTriangles, pot: potTriangles },
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    reset();
    disposed = true;
    for (const mesh of meshes) {
      world.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
      if (mesh.isInstancedMesh) mesh.dispose();
    }
  }

  return { update, reset, getStats, dispose };
}
