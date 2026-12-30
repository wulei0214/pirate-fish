import * as THREE from 'three';
import { ISLAND_SHORE, getIslandOutlineRadius } from './scene-art.js';
import { CLASSIC_FIELD } from './world-data.js';

// 世界级浅水台地：覆盖四岛外围的一整张 heightfield，替换岸坡最外侧的深裙环（原 ring4）。
// 纯函数 seabedHeightAt / shoreDistanceAt 可在 Node 中单测，场景与生态落位共用同一套查询。
export const SEABED_FIELD = CLASSIC_FIELD;
export const SEABED_TRIANGLES = SEABED_FIELD.segmentsX * SEABED_FIELD.segmentsZ * 2;

// 岸坡比例（相对 island.radius）：直接取 scene-art.js 的共享常量，避免与 island-terrain.js 重复维护。
export const SEABED_SHORE = Object.freeze({
  shoreBeach: ISLAND_SHORE.shoreBeach,
  shoreOuter: ISLAND_SHORE.shoreOuter,
  ring3Scale: ISLAND_SHORE.shoreOuter / ISLAND_SHORE.shoreBeach,
});

export const SEABED_DEPTH = Object.freeze({
  shallowEdge: -0.60,
  interior: -0.70,
  deep: -3.50,
});

// heightfield 覆盖边界内侧 6u 平滑压到深海，避免沙洲西侧等处的浅台地在网格边界被硬切出断崖。
export const SEABED_EDGE_MARGIN = 6;

// 距离 d 从最近岛 ring3 边界起算：d<=0 在岛内/岸坡下方，d>0 向外变深。
const PROFILE = Object.freeze([
  { d: -2.5, y: SEABED_DEPTH.interior },
  { d: 0, y: SEABED_DEPTH.shallowEdge },
  { d: 2, y: -1.0 },
  { d: 5, y: -1.6 },
  { d: 9, y: -2.6 },
  { d: 15, y: SEABED_DEPTH.deep },
]);

export const SEABED_COLORS = Object.freeze(['#c7d3b0', '#a9c9b4', '#86bfae', '#69ad9e']);
const COLOR_DEPTHS = Object.freeze([-0.6, -1.0, -1.6, -2.6]);
const COLOR_LINEAR = SEABED_COLORS.map(hex => {
  const color = new THREE.Color(hex);
  return [color.r, color.g, color.b];
});

function smootherstep(t) {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

function islandStyle(island) {
  return island.type === 'port' ? 'port' : island.type;
}

function islandSeed(island, index) {
  return Number.isInteger(island.seed) ? island.seed : index + 3;
}

// 某岛在给定角度上的 ring3 外缘半径（岸坡最外环，浅水台地的起点）。
export function islandShoreRing3Radius(island, index, angle) {
  const style = islandStyle(island);
  const seed = islandSeed(island, index);
  return getIslandOutlineRadius(island.radius * SEABED_SHORE.shoreBeach, seed, angle, style) * SEABED_SHORE.ring3Scale;
}

function outlineRadiusAt(island, index, angle) {
  return islandShoreRing3Radius(island, index, angle);
}

function normalizedAngle(dx, dz) {
  const raw = Math.atan2(dz, dx);
  return raw < 0 ? raw + Math.PI * 2 : raw;
}

// 同 groundHeightAt 一致的岸坡外缘（ring3）到点的最近有符号距离。
export function shoreDistanceAt(x, z, islands = []) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) throw new RangeError('shoreDistanceAt requires finite x and z');
  if (!Array.isArray(islands) || islands.length === 0) return Infinity;
  let nearest = Infinity;
  for (let index = 0; index < islands.length; index += 1) {
    const island = islands[index];
    if (!island || !Number.isFinite(island.x) || !Number.isFinite(island.z)
      || !Number.isFinite(island.radius) || island.radius <= 0) continue;
    const style = islandStyle(island);
    if (!style) continue;
    const dx = x - island.x;
    const dz = z - island.z;
    const ring3 = outlineRadiusAt(island, index, normalizedAngle(dx, dz));
    const distance = Math.hypot(dx, dz) - ring3;
    if (distance < nearest) nearest = distance;
  }
  return nearest;
}

// 距离曲线：在控制点间用 smoothstep 过渡，连续、平滑、向外单调变深。
export function seabedProfile(distance) {
  const first = PROFILE[0];
  const last = PROFILE[PROFILE.length - 1];
  if (!Number.isFinite(distance)) return last.y;
  if (distance <= first.d) return first.y;
  if (distance >= last.d) return last.y;
  for (let i = 1; i < PROFILE.length; i += 1) {
    if (distance > PROFILE[i].d) continue;
    const from = PROFILE[i - 1];
    const to = PROFILE[i];
    const t = (distance - from.d) / (to.d - from.d);
    return from.y + (to.y - from.y) * smootherstep(t);
  }
  return last.y;
}

export function seabedHeightAt(x, z, islands = [], field = islands?.field ?? SEABED_FIELD) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) throw new RangeError('seabedHeightAt requires finite x and z');
  const distance = shoreDistanceAt(x, z, islands);
  const profile = Number.isFinite(distance) ? seabedProfile(distance) : SEABED_DEPTH.deep;
  const blend = seabedEdgeBlend(x, z, field);
  if (blend >= 1) return profile;
  return SEABED_DEPTH.deep + (profile - SEABED_DEPTH.deep) * blend;
}

// 覆盖区边界处为 0（压到 -3.5），向内 SEABED_EDGE_MARGIN 后为 1（保持距离曲线）。
export function seabedEdgeBlend(x, z, field = SEABED_FIELD) {
  const edge = Math.min(x - field.minX, field.maxX - x, z - field.minZ, field.maxZ - z);
  if (edge >= SEABED_EDGE_MARGIN) return 1;
  if (edge <= 0) return 0;
  const t = edge / SEABED_EDGE_MARGIN;
  return t * t * (3 - 2 * t);
}

// 顶点色：按深度从浅沙 #c7d3b0 过渡到 #a9c9b4 → #86bfae → #69ad9e，返回线性工作空间 RGB。
export function seabedColorAt(y) {
  if (!Number.isFinite(y)) return [...COLOR_LINEAR[COLOR_LINEAR.length - 1]];
  if (y >= COLOR_DEPTHS[0]) return [...COLOR_LINEAR[0]];
  for (let i = 1; i < COLOR_DEPTHS.length; i += 1) {
    if (y <= COLOR_DEPTHS[i]) continue;
    const t = (COLOR_DEPTHS[i - 1] - y) / (COLOR_DEPTHS[i - 1] - COLOR_DEPTHS[i]);
    const from = COLOR_LINEAR[i - 1];
    const to = COLOR_LINEAR[i];
    return [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, from[2] + (to[2] - from[2]) * t];
  }
  return [...COLOR_LINEAR[COLOR_LINEAR.length - 1]];
}

// 经典与地图 A 都使用 160 × 120 分段，覆盖范围分别配置。
export function createSeabedFieldGeometry(islands = [], field = islands?.field ?? SEABED_FIELD) {
  const { minX, maxX, minZ, maxZ, segmentsX, segmentsZ } = field;
  const columns = segmentsX + 1;
  const rows = segmentsZ + 1;
  const positions = new Float32Array(columns * rows * 3);
  const colors = new Float32Array(columns * rows * 3);
  const indices = new Uint32Array(segmentsX * segmentsZ * 6);
  let cursor = 0;
  for (let row = 0; row < rows; row += 1) {
    const z = minZ + (maxZ - minZ) * (row / segmentsZ);
    for (let column = 0; column < columns; column += 1) {
      const x = minX + (maxX - minX) * (column / segmentsX);
      const y = seabedHeightAt(x, z, islands, field);
      const color = seabedColorAt(y);
      positions[cursor] = x;
      positions[cursor + 1] = y;
      positions[cursor + 2] = z;
      colors[cursor] = color[0];
      colors[cursor + 1] = color[1];
      colors[cursor + 2] = color[2];
      cursor += 3;
    }
  }
  let triangle = 0;
  for (let row = 0; row < segmentsZ; row += 1) {
    for (let column = 0; column < segmentsX; column += 1) {
      const a = row * columns + column;
      const b = a + 1;
      const c = a + columns;
      const d = c + 1;
      indices[triangle++] = a;
      indices[triangle++] = c;
      indices[triangle++] = b;
      indices[triangle++] = b;
      indices[triangle++] = c;
      indices[triangle++] = d;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.userData.triangles = indices.length / 3;
  return geometry;
}

// 保留每个原三角的顶点色与法线。平坦三角若邻接到坡面的共享顶点，法线也要保留。
export function createSeabedTransitions(islands) {
  const source = createSeabedFieldGeometry(islands);
  const { position, color, normal } = source.attributes;
  const groups = islands.map(() => []);
  const { array: indices } = source.index;
  const flat = i => position.getY(i) === SEABED_DEPTH.deep && normal.getY(i) === 1
    && normal.getX(i) === 0 && normal.getZ(i) === 0;
  for (let offset = 0; offset < indices.length; offset += 3) {
    const a = indices[offset], b = indices[offset + 1], c = indices[offset + 2];
    if (flat(a) && flat(b) && flat(c)) continue;
    const x = (position.getX(a) + position.getX(b) + position.getX(c)) / 3;
    const z = (position.getZ(a) + position.getZ(b) + position.getZ(c)) / 3;
    let nearest = 0;
    let distance = Infinity;
    for (const [i, island] of islands.entries()) {
      const dx = x - island.x, dz = z - island.z;
      const current = Math.hypot(dx, dz) - islandShoreRing3Radius(island, i, normalizedAngle(dx, dz));
      if (current < distance) {
        nearest = i;
        distance = current;
      }
    }
    groups[nearest].push(a, b, c);
  }
  const transitions = groups.map(indices => {
    const geometry = new THREE.BufferGeometry();
    const compact = new Map();
    const positions = [], colors = [], normals = [];
    const localIndices = indices.map(i => {
      if (!compact.has(i)) {
        compact.set(i, compact.size);
        positions.push(position.getX(i), position.getY(i), position.getZ(i));
        colors.push(color.getX(i), color.getY(i), color.getZ(i));
        normals.push(normal.getX(i), normal.getY(i), normal.getZ(i));
      }
      return compact.get(i);
    });
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geometry.setIndex(localIndices);
    geometry.computeBoundingBox();
    geometry.userData.triangles = localIndices.length / 3;
    return geometry;
  });
  source.dispose();
  return transitions;
}
