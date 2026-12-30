import * as THREE from 'three';
import { BOAT_LENGTH, BOAT_BEAM } from './boat.js';
import { sternOf } from './seine-path.js';
import {
  CAMERA_BACK_OFFSET, DEFAULT_CAMERA_DISTANCE, MIN_CAMERA_DISTANCE,
  clampCameraDistance, getCameraFrame,
} from './view.js';

// 相机保持原俯角，正交投影中，屏幕向右为 x，向下为 (z - y * back) * tilt。
const TILT = 1 / Math.hypot(1, CAMERA_BACK_OFFSET);
const HULL_RADIUS = Math.hypot(BOAT_LENGTH, BOAT_BEAM) / 2;

function netPose(state) {
  const recovering = state.phase === 'recovering';
  const { phase, progress = 0 } = recovering && state.recovery ? state.recovery : state;
  const scale = (phase === 'hauling' ? 1 - progress : 1) * (recovering ? 1 - state.progress : 1);
  return {
    scale,
    drop: (phase === 'deploying' ? 0.1 + 0.9 * progress : 1) * Math.sqrt(scale),
    closed: phase === 'pursing' || phase === 'closed' || phase === 'hauling',
    purse: phase === 'pursing' ? progress : Number(phase === 'closed' || phase === 'hauling'),
  };
}

export function frameSeine(camera, { boat, state, fish = [], width, height, insets = {}, manualDistance = DEFAULT_CAMERA_DISTANCE }) {
  const { left = 0, top = 0, right = 0, bottom = 0 } = insets;
  const safeWidth = width - left - right;
  const safeHeight = height - top - bottom;
  if (!(safeWidth > 0 && safeHeight > 0)) return { distance: null, fits: false };
  const aspect = width / height;
  const working = state.phase !== 'idle' && state.phase !== 'result';
  const boatRow = boat.z * TILT;
  const hull = HULL_RADIUS + (state.phase === 'preview' ? 2 : 0.4);
  let minX = boat.x - hull, maxX = boat.x + hull;
  let minRow = boatRow - hull - 0.8, maxRow = boatRow + hull;
  if (working && state.nodes?.length) {
    const start = state.nodes[0];
    const { scale } = netPose(state);
    for (const point of state.nodes) {
      const x = start.x + (point.x - start.x) * scale;
      const row = (start.z + (point.z - start.z) * scale) * TILT;
      // 连旗尖、起止标环和水下 2.2 深的沉纲一起留在可视区。
      minX = Math.min(minX, x - 2); maxX = Math.max(maxX, x + 2);
      minRow = Math.min(minRow, row - 2); maxRow = Math.max(maxRow, row + 2);
    }
  }
  const gearX = (minX + maxX) / 2, gearRow = (minRow + maxRow) / 2;
  const gearWidth = maxX - minX, gearHeight = maxRow - minRow;
  for (const target of fish) {
    const row = (target.z - (target.y ?? -0.8) * CAMERA_BACK_OFFSET) * TILT;
    minX = Math.min(minX, target.x - 1); maxX = Math.max(maxX, target.x + 1);
    minRow = Math.min(minRow, row - 1); maxRow = Math.max(maxRow, row + 1);
  }
  const required = Math.max((maxX - minX) / safeWidth, (maxRow - minRow) / safeHeight) * height / 2;
  const initial = clampCameraDistance(working ? MIN_CAMERA_DISTANCE : manualDistance);
  const distance = required <= getCameraFrame(initial, aspect).halfHeight ? initial : clampCameraDistance(required);
  const { halfWidth, halfHeight } = getCameraFrame(distance, aspect);
  const unit = 2 * halfHeight / height;
  const fits = required <= halfHeight + 1e-6;
  // 远离鱼群或极窄屏超过取景上限时，保船网优先，不越过原有缩放限值。
  let centerX = (minX + maxX) / 2, centerRow = (minRow + maxRow) / 2;
  if (!fits) {
    centerX = gearWidth <= safeWidth * unit ? gearX : boat.x;
    centerRow = gearHeight <= safeHeight * unit ? gearRow : boatRow;
  } else if (!working) {
    centerX = Math.max(maxX - safeWidth * unit / 2, Math.min(boat.x, minX + safeWidth * unit / 2));
    centerRow = Math.max(maxRow - safeHeight * unit / 2, Math.min(boatRow, minRow + safeHeight * unit / 2));
  }
  const x = centerX + (right - left) * unit / 2;
  const z = (centerRow + (bottom - top) * unit / 2) / TILT;
  camera.left = -halfWidth;
  camera.right = halfWidth;
  camera.top = halfHeight;
  camera.bottom = -halfHeight;
  camera.position.set(x, halfHeight, z + halfHeight * CAMERA_BACK_OFFSET);
  camera.lookAt(x, 0, z);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return { distance, fits };
}

const MAX_NODES = 128;
const MAX_FLOATS = 32;
const cream = new THREE.Color('#fff5cd');
const gold = new THREE.Color('#ffc14a');
const red = new THREE.Color('#fb5331');
const mint = new THREE.Color('#82fff1');
const blue = new THREE.Color('#157487');
const ink = new THREE.Color('#163e53');

// 镂空的菱形网目要写深度，才能在现有水面折射中显色；上下实线为纲绳。
// 水上物共用纹理的实色边，主/水下各只需一种输出色域的 Basic 程序。
function netTexture() {
  const size = 64;
  const pixels = new Uint8Array(size * size * 4).fill(255);
  for (let y = 3; y < size - 3; y++) {
    for (let x = 0; x < size; x++) {
      const a = (x + 2 * y) % size, b = (x - 2 * y + 2 * size) % size;
      if (Math.min(a, size - a, b, size - b) > 3) pixels[(y * size + x) * 4 + 3] = 0;
    }
  }
  const texture = new THREE.DataTexture(pixels, size, size);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

// 每批一次提交，共享索引点。预分配上限：每个四边形最多四顶点、两三角。
function netBatch(name, material, triangles) {
  const geometry = new THREE.BufferGeometry();
  const attribute = size => new THREE.BufferAttribute(new Float32Array(triangles * 2 * size), size)
    .setUsage(THREE.DynamicDrawUsage);
  const position = attribute(3), color = attribute(3), uv = attribute(2);
  const index = new THREE.BufferAttribute(new Uint16Array(triangles * 3), 1).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', position);
  geometry.setAttribute('color', color);
  geometry.setAttribute('uv', uv);
  geometry.setIndex(index);
  geometry.setDrawRange(0, 0);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.frustumCulled = false;
  mesh.visible = false;
  let count = 0, cursor = 0;
  function vertex(x, y, z, tint, u = 0, v = 0, shade = 1) {
    position.setXYZ(count, x, y, z);
    color.setXYZ(count, tint.r * shade, tint.g * shade, tint.b * shade);
    uv.setXY(count, u, v);
    return count++;
  }
  function tri(a, b, c) {
    index.setXYZ(cursor, a, b, c);
    cursor += 3;
  }
  function quad(a, b, c, d) {
    tri(a, b, c);
    tri(c, b, d);
  }
  function flush() {
    mesh.visible = cursor > 0;
    geometry.setDrawRange(0, cursor);
    if (mesh.visible) position.needsUpdate = color.needsUpdate = uv.needsUpdate = index.needsUpdate = true;
    cursor = count = 0;
  }
  return { mesh, vertex, tri, quad, flush };
}

function halo(batch, x, z, radius, tint, dashed = false) {
  const sectors = 24;
  const width = dashed ? .26 : .19;
  let previous;
  for (let i = 0; i <= sectors; i++) {
    const angle = i * Math.PI * 2 / sectors;
    const dx = Math.cos(angle), dz = Math.sin(angle);
    const edge = batch.vertex(x + dx * radius, .09, z + dz * radius, tint);
    batch.vertex(x + dx * (radius - width), .09, z + dz * (radius - width), dashed ? tint : cream);
    if (i && (!dashed || i % 3)) batch.quad(previous, previous + 1, edge, edge + 1);
    previous = edge;
  }
}

function startFlag(batch, x, z) {
  const pole = batch.vertex(x - .12, .35, z, ink);
  batch.vertex(x + .12, .35, z, cream);
  batch.vertex(x - .12, 3.4, z, cream);
  batch.vertex(x + .12, 3.4, z, cream);
  batch.quad(pole, pole + 1, pole + 2, pole + 3);
  // 三角旗略朝镜头展开；俯视窄屏下仍能认出靠回目标。
  const flag = batch.vertex(x + .1, 3.25, z - .24, red);
  batch.vertex(x + .1, 1.8, z + .5, red, 0, 0, .72);
  batch.vertex(x + 1.87, 2.54, z + .02, red);
  batch.tri(flag, flag + 1, flag + 2);
}

function escapeMark(batch, { x, z, side }) {
  halo(batch, x, z, 1.5, gold, true);
  const dx = side === '东' ? 1 : side === '西' ? -1 : 0;
  const dz = side === '南' ? 1 : side === '北' ? -1 : 0;
  const tip = batch.vertex(x + dx * 2.15, .12, z + dz * 2.15, gold);
  batch.vertex(x - dz * .65 + dx * .8, .12, z + dx * .65 + dz * .8, cream);
  batch.vertex(x + dz * .65 + dx * .8, .12, z - dx * .65 + dz * .8, cream);
  batch.tri(tip, tip + 1, tip + 2);
}

// 沿浮纲排列的拱形软木浮子。两端削肩，中间白箍；顶亮底暗，保留低模棱面。
// 白箍两侧使用同位置不同色的顶点，不增加三角形，也不将色带插值成一团白点。
const profile = [-1, -.32, -.32, .32, .32, 1];
const archX = [1, Math.SQRT1_2, 0, -Math.SQRT1_2, -1];
const archY = [0, Math.SQRT1_2, 1, Math.SQRT1_2, 0];
function cork(batch, x, z, dx, dz, tint, size) {
  let first;
  for (let ring = 0; ring < profile.length; ring++) {
    const end = ring === 0 || ring === 5;
    const color = ring === 2 || ring === 3 ? cream : tint;
    const along = profile[ring] * .58 * size;
    const radius = (end ? .25 : .4) * size;
    for (let j = 0; j <= 4; j++) {
      const across = radius * archX[j];
      const height = archY[j];
      const point = batch.vertex(x + dx * along - dz * across, .05 + radius * height,
        z + dz * along + dx * across, color, 0, 0, .34 + .66 * height);
      if (!ring && !j) first = point;
      if (ring % 2 && j) batch.quad(point - 6, point - 5, point - 1, point);
    }
    if (end) {
      const cap = first + ring * 5;
      for (let j = 1; j <= 3; j++) batch.tri(cap, cap + j, cap + j + 1);
    }
  }
}

function drawNet(surface, skirt, state) {
  const { nodes } = state;
  const { scale, drop, closed, purse } = netPose(state);
  if (scale <= 0 || !nodes.length) return;
  if (nodes.length > MAX_NODES) throw new RangeError('围网节点超出显示容量');
  const start = nodes[0];
  const end = nodes.at(-1);
  let cx = 0, cz = 0;
  for (const node of nodes) { cx += node.x; cz += node.z; }
  cx /= nodes.length;
  cz /= nodes.length;
  // 锚定投放点，收网按与候选鱼相同的比例缩回。沉纲先于水面浮纲内收。
  const count = nodes.length + Number(closed);
  const gap = Math.hypot(start.x - end.x, start.z - end.z) * scale;
  let length = 0, nextFloat = 2.9, floatCount = 1;
  let prevX = start.x, prevZ = start.z;
  let lastEdge;
  for (let i = 0; i < count; i++) {
    const node = nodes[i % nodes.length];
    const x = start.x + (node.x - start.x) * scale;
    const z = start.z + (node.z - start.z) * scale;
    const len = Math.hypot(x - prevX, z - prevZ);
    const u = (length + len) / 1.6;
    const edge = skirt.vertex(x, .01, z, cream, u, 1);
    skirt.vertex(x, -1.38 * drop, z, mint, u, .4);
    skirt.vertex(x + (cx - node.x) * .92 * scale * purse, -2.2 * drop,
      z + (cz - node.z) * .92 * scale * purse, gold, u, -2 * purse);
    if (len > 0) {
      skirt.quad(lastEdge, lastEdge + 1, edge, edge + 1);
      skirt.quad(lastEdge + 1, lastEdge + 2, edge + 1, edge + 2);
      const dx = (x - prevX) / len, dz = (z - prevZ) / len;
      const rope = surface.vertex(prevX - dz * .13, .08, prevZ + dx * .13, closed ? mint : cream);
      surface.vertex(prevX + dz * .13, .08, prevZ - dx * .13, closed ? blue : gold);
      surface.vertex(x - dz * .13, .08, z + dx * .13, closed ? mint : cream);
      surface.vertex(x + dz * .13, .08, z - dx * .13, closed ? blue : gold);
      surface.quad(rope, rope + 1, rope + 2, rope + 3);
      // 沿实际折线量距而非按节点序号布浮子，简化节点时不会忽疏忽密。
      while (nextFloat <= length + len && floatCount < MAX_FLOATS - 1) {
        const offset = nextFloat - length;
        cork(surface, prevX + offset * dx, prevZ + offset * dz, dx, dz, closed ? blue : red, 1);
        floatCount++;
        nextFloat += 2.9;
      }
      length += len;
    }
    lastEdge = edge;
    prevX = x;
    prevZ = z;
  }
  halo(surface, start.x, start.z, 1.25, closed ? mint : gold);
  cork(surface, start.x, start.z, 1, 0, red, 1.55);
  startFlag(surface, start.x, start.z);
  if (!closed && gap > 1.4) {
    halo(surface, prevX, prevZ, Math.min(.96, gap * .35), mint);
    cork(surface, prevX, prevZ, 0, 1, blue, 1.18);
  }
}

/** 在水下通道首次扫描前创建；预热时由外层执行一次包含水下通道的真实渲染。 */
export function createSeineView(world) {
  const group = new THREE.Group();
  group.name = 'seine-gear';
  const material = new THREE.MeshBasicMaterial({
    map: netTexture(), alphaTest: .5, vertexColors: true, side: THREE.DoubleSide,
  });
  const skirt = netBatch('seine-skirt', material, MAX_NODES * 4);
  const surface = netBatch('seine-floatline', material, MAX_NODES * 2 + MAX_FLOATS * 30 + 133);
  surface.mesh.userData.aboveWater = true;
  group.add(skirt.mesh, surface.mesh);
  world.add(group);
  let disposed = false;

  function update(state, boat, escape) {
    if (disposed) return;
    if (state.phase === 'preview') {
      const { x, z } = sternOf(boat);
      halo(surface, x, z, 1.85, state.waiting ? gold : mint, true);
    } else if (state.phase !== 'idle' && state.phase !== 'result') {
      drawNet(surface, skirt, state);
      if (escape) escapeMark(surface, escape);
    }
    surface.flush();
    skirt.flush();
  }

  function warmup({ x = 0, z = -110 } = {}) {
    update({ phase: 'setting', nodes: [{ x: x - 6, z }, { x, z: z - 6 }, { x: x + 6, z }] });
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    group.removeFromParent();
    skirt.mesh.geometry.dispose();
    surface.mesh.geometry.dispose();
    material.map.dispose();
    material.dispose();
  }
  return { group, update, warmup, dispose };
}
