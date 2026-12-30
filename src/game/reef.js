import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { HARBOR_ROUTE } from './scene-art.js';
import { START_POSITION } from './boat.js';
import { SEABED_FIELD, islandShoreRing3Radius, seabedHeightAt, shoreDistanceAt } from './seabed-field.js';

// R2b 水下生态：纯规划函数 planReef + Three.js 渲染分离。
// 所有落位的高度统一来自 seabed-field.js（与 groundHeightAt 同一套查询），固定 seed 可复现。
export const REEF_SEED = 0x20261224;

export const REEF_SPECIES = Object.freeze([
  'disc-coral', 'staghorn-coral', 'brain-coral', 'tube-sponge', 'anemone', 'sea-fan',
  'starfish', 'shell', 'seagrass', 'reef-rock',
]);
export const CORAL_TYPES = Object.freeze(['disc-coral', 'staghorn-coral', 'brain-coral', 'tube-sponge', 'anemone', 'sea-fan']);
export const REEF_INSTANCED_TYPES = Object.freeze([...REEF_SPECIES]);

export const REEF_COUNTS = Object.freeze({
  coralMin: 220, coralMax: 240, grass: 500, rocks: 18, stars: 42, platforms: 3,
});

// 落位安全区：浅水带内、不挡航道/浮标/出生点。
export const REEF_CLEARANCE = Object.freeze({
  shore: 0.45, shelf: 8.5, route: 3.4, buoy: 2.0, spawn: 5.0,
});

// 摇曳参数：海草与软珊瑚（枝扇、海葵）共享 uTime，底端（position.y <= 0.02）固定。
export const REEF_SWAY = Object.freeze({
  seagrass: Object.freeze({ top: 0.8, x: 0.1, z: 0.06, speed: 1.7 }),
  'sea-fan': Object.freeze({ top: 0.52, x: 0.075, z: 0.03, speed: 1.35 }),
  anemone: Object.freeze({ top: 0.5, x: 0.035, z: 0.02, speed: 1.15 }),
});

// 每类主色（十六进制，供 instanceColor 使用；几何顶点色只负责明暗体积感）。
const PALETTES = Object.freeze({
  'disc-coral': ['#e9789f', '#f29f6b', '#d96fb1', '#ffb37a'],
  'staghorn-coral': ['#f4a259', '#e7825a', '#f7c16b', '#d97b9b'],
  'brain-coral': ['#c9b46a', '#d19c5e', '#b8a35e', '#d78c6e'],
  'tube-sponge': ['#7f5fd6', '#a06ad9', '#e0a13a', '#4f8fd6'],
  anemone: ['#f0d27a', '#e8a06b', '#d97b9b', '#f6e6a2'],
  'sea-fan': ['#d24a6e', '#b84a8e', '#e07a5f', '#a45fc9'],
  starfish: ['#f08a4b', '#e35d5b', '#f2b84b', '#d95f8f'],
  shell: ['#f6e3c4', '#f3c6b0', '#e8d3a1', '#f7d9c9'],
  seagrass: ['#3ea56b', '#5cbb6a', '#2f8f62', '#7cc878', '#49a97a'],
  'reef-rock': ['#8d8b7d', '#9a9482', '#7f8273', '#a39a86'],
});

const ROCK_DISTRIBUTION = Object.freeze({ port: 5, coral: 5, rock: 4, sand: 4 });
const STARFISH_DISTRIBUTION = Object.freeze({ port: 6, coral: 6, rock: 6, sand: 6 });
const SHELL_DISTRIBUTION = Object.freeze({ port: 5, coral: 5, rock: 4, sand: 4 });
const CORAL_PER_ANCHOR = 14;

// ---------------------------------------------------------------------------
// 纯函数工具：确定性随机、颜色、航道/浮标距离
// ---------------------------------------------------------------------------

function createRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function unitHash(seed, salt) {
  const value = Math.sin(seed * 12.9898 + salt * 78.233) * 43758.5453;
  return value - Math.floor(value);
}

function hexToHsl(hex) {
  const value = parseInt(hex.slice(1), 16);
  const r = ((value >> 16) & 255) / 255;
  const g = ((value >> 8) & 255) / 255;
  const b = (value & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;
  return { h, s, l };
}

function hslToHex(h, s, l) {
  const hue = ((h % 1) + 1) % 1;
  const channel = n => {
    const k = (n + hue * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    const value = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(value * 255).toString(16).padStart(2, '0');
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

// 同一簇共享主色；每条实例在色相/饱和/明度上小幅确定性偏移。
export function varyReefColor(baseHex, seed) {
  const hsl = hexToHsl(baseHex);
  const hue = hsl.h + (unitHash(seed, 11) - 0.5) * 0.024;
  const saturation = Math.min(1, Math.max(0, hsl.s + (unitHash(seed, 23) - 0.5) * 0.1));
  const lightness = Math.min(1, Math.max(0.08, hsl.l + (unitHash(seed, 37) - 0.5) * 0.1));
  return hslToHex(hue, saturation, lightness);
}

function distanceToSegment(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const lengthSq = dx * dx + dz * dz;
  let t = lengthSq > 0 ? ((px - ax) * dx + (pz - az) * dz) / lengthSq : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

export function harborRouteDistance(x, z, route = HARBOR_ROUTE) {
  let nearest = Infinity;
  const { waypoints } = route;
  for (let i = 1; i < waypoints.length; i += 1) {
    const distance = distanceToSegment(x, z, waypoints[i - 1][0], waypoints[i - 1][1], waypoints[i][0], waypoints[i][1]);
    if (distance < nearest) nearest = distance;
  }
  return nearest;
}

export function nearestBuoyDistance(x, z, route = HARBOR_ROUTE) {
  let nearest = Infinity;
  for (const buoy of route.buoys) {
    const distance = Math.hypot(x - buoy.x, z - buoy.z);
    if (distance < nearest) nearest = distance;
  }
  return nearest;
}

export function isReefSiteAvailable(x, z, islands, clearance = REEF_CLEARANCE, {
  harborRoute = HARBOR_ROUTE,
} = {}) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
  const field = islands?.field ?? SEABED_FIELD;
  if (x < field.minX + 0.5 || x > field.maxX - 0.5
    || z < field.minZ + 0.5 || z > field.maxZ - 0.5) return false;
  const distance = shoreDistanceAt(x, z, islands);
  if (!Number.isFinite(distance) || distance < clearance.shore || distance > clearance.shelf) return false;
  if (harborRouteDistance(x, z, harborRoute) < clearance.route) return false;
  if (nearestBuoyDistance(x, z, harborRoute) < clearance.buoy) return false;
  if (Math.hypot(x - START_POSITION.x, z - START_POSITION.z) < clearance.spawn) return false;
  return true;
}

function placeNear(random, centerX, centerZ, radius, isSiteAvailable, attempts = 36) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const angle = random() * Math.PI * 2;
    const distance = Math.sqrt(random()) * radius;
    const x = centerX + Math.cos(angle) * distance;
    const z = centerZ + Math.sin(angle) * distance;
    if (isSiteAvailable(x, z)) return { x, z };
  }
  return null;
}

function islandLayout(layouts, island) {
  if (layouts && typeof layouts === 'object' && layouts[island.type]) return layouts[island.type];
  return island.layout ?? {};
}

// ---------------------------------------------------------------------------
// 规划：纯数据，不依赖 THREE / DOM
// ---------------------------------------------------------------------------

export function planReef(islands, layouts, options = {}) {
  if (!Array.isArray(islands)) throw new TypeError('planReef requires an array of islands');
  const seed = Number.isFinite(options.seed) ? options.seed : REEF_SEED;
  const random = createRandom(seed);
  const isSiteAvailable = (x, z) => isReefSiteAvailable(x, z, islands, REEF_CLEARANCE, options);
  const clusters = [];
  const grassBeds = [];
  const rocks = [];
  const stars = [];
  const platforms = [];

  // 三个独立礁台：由各岛 layout.platformPatches 给出（只接受浅水台地外缘的锚点）。
  for (const island of islands) {
    const layout = islandLayout(layouts, island);
    for (const [lx, lz, scale = 1] of layout.platformPatches ?? []) {
      const x = island.x + lx;
      const z = island.z + lz;
      const distance = shoreDistanceAt(x, z, islands);
      if (!isSiteAvailable(x, z) || distance < 2.5 || distance > 7.5) continue;
      const instanceSeed = 9000 + platforms.length;
      platforms.push({
        type: 'reef-platform', variant: platforms.length % 3,
        x, y: seabedHeightAt(x, z, islands), z,
        scale, rotation: random() * Math.PI * 2, seed: instanceSeed,
        color: '#c9b898',
      });
    }
  }

  // 珊瑚簇：每个 coralPatches 锚点一簇（14 株，10 株主种 + 4 株相邻种），簇内共享主色。
  let anchorOrdinal = 0;
  for (const island of islands) {
    const layout = islandLayout(layouts, island);
    for (const [patchIndex, [lx, lz, scale = 1]] of (layout.coralPatches ?? []).entries()) {
      const centerX = island.x + lx;
      const centerZ = island.z + lz;
      const dominant = CORAL_TYPES[anchorOrdinal % CORAL_TYPES.length];
      const secondary = CORAL_TYPES[(anchorOrdinal + 1) % CORAL_TYPES.length];
      const palette = PALETTES[dominant];
      const clusterColor = palette[Math.floor(unitHash(seed, anchorOrdinal + 17) * palette.length) % palette.length];
      const clusterId = `coral-${island.type}-${patchIndex}`;
      const radius = 1.35 + Math.min(1.2, scale) * 0.5;
      for (let i = 0; i < CORAL_PER_ANCHOR; i += 1) {
        const spot = placeNear(random, centerX, centerZ, radius, isSiteAvailable);
        if (!spot) continue;
        const type = i < 10 ? dominant : secondary;
        const instanceSeed = anchorOrdinal * 100 + i + 1;
        clusters.push({
          type, x: spot.x, y: seabedHeightAt(spot.x, spot.z, islands), z: spot.z,
          scale: 0.78 + random() * 0.5, rotation: random() * Math.PI * 2,
          seed: instanceSeed, color: varyReefColor(clusterColor, instanceSeed), clusterId,
        });
      }
      anchorOrdinal += 1;
    }
  }

  // 海草床：每个 seaGrassPatches 锚点一片，约 500 丛（每丛多片尖叶）。
  const grassAnchors = [];
  for (const island of islands) {
    const layout = islandLayout(layouts, island);
    for (const [lx, lz] of layout.seaGrassPatches ?? []) {
      grassAnchors.push({ island, x: island.x + lx, z: island.z + lz });
    }
  }
  const grassBase = Math.floor(REEF_COUNTS.grass / Math.max(1, grassAnchors.length));
  const grassExtra = REEF_COUNTS.grass - grassBase * grassAnchors.length;
  grassAnchors.forEach((anchor, bedIndex) => {
    const count = grassBase + (bedIndex < grassExtra ? 1 : 0);
    const bedColor = PALETTES.seagrass[bedIndex % PALETTES.seagrass.length];
    const bedId = `grass-${bedIndex}`;
    for (let i = 0; i < count; i += 1) {
      const spot = placeNear(random, anchor.x, anchor.z, 2.5, isSiteAvailable, 44);
      if (!spot) continue;
      const instanceSeed = 5000 + bedIndex * 100 + i;
      grassBeds.push({
        type: 'seagrass', x: spot.x, y: seabedHeightAt(spot.x, spot.z, islands), z: spot.z,
        scale: 0.72 + random() * 0.62, rotation: random() * Math.PI * 2,
        seed: instanceSeed, color: varyReefColor(bedColor, instanceSeed), bedId,
      });
    }
  });

  // 礁石：18 组，围绕各岛浅水外缘，伴生珊瑚/海草床。
  const placeAroundIsland = (island, index, type, distribution, seedBase, minDistance, maxDistance, scaleRange, palette) => {
    const count = distribution[island.type] ?? 0;
    const placed = [];
    for (let i = 0; i < count; i += 1) {
      for (let attempt = 0; attempt < 48; attempt += 1) {
        const angle = random() * Math.PI * 2;
        const ring = islandShoreRing3Radius(island, index, angle);
        const distance = minDistance + random() * (maxDistance - minDistance);
        const x = island.x + Math.cos(angle) * (ring + distance);
        const z = island.z + Math.sin(angle) * (ring + distance);
        if (!isSiteAvailable(x, z)) continue;
        const instanceSeed = seedBase + i * 7 + 1;
        placed.push({
          type, x, y: seabedHeightAt(x, z, islands), z,
          scale: scaleRange[0] + random() * (scaleRange[1] - scaleRange[0]),
          rotation: random() * Math.PI * 2,
          seed: instanceSeed,
          color: varyReefColor(palette[Math.floor(random() * palette.length) % palette.length], instanceSeed),
        });
        break;
      }
    }
    return placed;
  };
  islands.forEach((island, index) => {
    rocks.push(...placeAroundIsland(island, index, 'reef-rock', ROCK_DISTRIBUTION, 7000, 1.5, 3.6, [0.8, 1.45], PALETTES['reef-rock']));
    stars.push(...placeAroundIsland(island, index, 'starfish', STARFISH_DISTRIBUTION, 8000, 0.8, 3.4, [0.75, 1.25], PALETTES.starfish));
    stars.push(...placeAroundIsland(island, index, 'shell', SHELL_DISTRIBUTION, 8500, 0.8, 3.4, [0.75, 1.25], PALETTES.shell));
  });

  return { seed, clusters, grassBeds, rocks, stars, platforms };
}

// ---------------------------------------------------------------------------
// 低模几何：每种形态一个几何体，底端统一落在局部 y = 0，顶点色只做明暗
// ---------------------------------------------------------------------------

const tempObject = new THREE.Object3D();

function transformPart(source, { position = [0, 0, 0], rotation = [0, 0, 0], scale = 1 } = {}) {
  const part = source.index ? source.toNonIndexed() : source.clone();
  tempObject.position.set(position[0], position[1], position[2]);
  tempObject.rotation.set(rotation[0], rotation[1], rotation[2]);
  if (Array.isArray(scale)) tempObject.scale.set(scale[0], scale[1], scale[2]);
  else tempObject.scale.setScalar(scale);
  tempObject.updateMatrix();
  part.applyMatrix4(tempObject.matrix);
  for (const name of ['uv', 'uv1', 'uv2']) if (part.getAttribute(name)) part.deleteAttribute(name);
  if (!part.getAttribute('normal')) part.computeVertexNormals();
  return part;
}

function mergeParts(parts) {
  const merged = mergeGeometries(parts, false);
  for (const part of parts) part.dispose();
  if (!merged) throw new Error('reef geometry merge failed');
  return merged;
}

function anchorBottom(geometry) {
  geometry.computeBoundingBox();
  geometry.translate(0, -geometry.boundingBox.min.y, 0);
  geometry.computeBoundingBox();
  return geometry;
}

// 灰度明暗：底部暗、顶部亮；最终颜色 = 顶点灰度 × instanceColor。
function applyVerticalShading(geometry, bottom = 0.6, top = 1.0) {
  geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox;
  const span = max.y - min.y;
  const position = geometry.attributes.position;
  const colors = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i += 1) {
    const t = span > 0 ? (position.getY(i) - min.y) / span : 0;
    const shade = bottom + (top - bottom) * t;
    colors[i * 3] = shade;
    colors[i * 3 + 1] = shade;
    colors[i * 3 + 2] = shade;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geometry;
}

function finishGeometry(geometry, bottom, top) {
  anchorBottom(geometry);
  applyVerticalShading(geometry, bottom, top);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function branchCone(radius, height, segments = 5) {
  const cone = new THREE.ConeGeometry(radius, height, segments, 1);
  cone.translate(0, height / 2, 0);
  return cone;
}

function buildDiscCoral() {
  const parts = [
    transformPart(new THREE.CylinderGeometry(0.46, 0.62, 0.16, 7, 1), { position: [0, 0.08, 0] }),
    transformPart(new THREE.CylinderGeometry(0.3, 0.4, 0.13, 7, 1), { position: [0.14, 0.225, -0.06], rotation: [0, 0.4, 0.06] }),
    transformPart(new THREE.CylinderGeometry(0.16, 0.24, 0.11, 6, 1), { position: [-0.08, 0.345, 0.1], rotation: [0.05, 0.9, -0.05] }),
  ];
  return finishGeometry(mergeParts(parts), 0.58, 1.0);
}

function buildStaghornCoral() {
  const branches = [
    { position: [0, 0, 0], rotation: [0, 0, 0.05], radius: 0.1, height: 0.42 },
    { position: [0.02, 0.32, 0], rotation: [0, 0, -0.62], radius: 0.075, height: 0.46 },
    { position: [-0.02, 0.32, 0.02], rotation: [0.1, 0.3, 0.66], radius: 0.07, height: 0.42 },
    { position: [0.16, 0.58, 0.02], rotation: [0.1, 0, -0.25], radius: 0.06, height: 0.36 },
    { position: [-0.16, 0.58, 0.02], rotation: [-0.15, 0, 0.42], radius: 0.055, height: 0.32 },
  ];
  const parts = branches.map(branch => transformPart(branchCone(branch.radius, branch.height, 5), branch));
  return finishGeometry(mergeParts(parts), 0.58, 1.0);
}

function buildBrainCoral() {
  const parts = [
    transformPart(new THREE.IcosahedronGeometry(0.42, 0), { position: [0, 0.33, 0], scale: [1.15, 0.8, 1.0], rotation: [0.2, 0.4, 0] }),
    transformPart(new THREE.IcosahedronGeometry(0.28, 0), { position: [0.42, 0.24, 0.1], scale: [1, 0.8, 1], rotation: [0.5, 0.2, 0.1] }),
  ];
  return finishGeometry(mergeParts(parts), 0.62, 1.0);
}

function buildTubeSponge() {
  const tubes = [
    { position: [0, 0, 0], height: 0.44, radius: 0.1 },
    { position: [0.18, 0, 0.06], height: 0.34, radius: 0.085 },
    { position: [-0.16, 0, 0.08], height: 0.38, radius: 0.08 },
    { position: [0.05, 0, 0.2], height: 0.3, radius: 0.07 },
    { position: [-0.06, 0, -0.16], height: 0.45, radius: 0.09 },
  ];
  const parts = tubes.map(tube => transformPart(
    new THREE.CylinderGeometry(tube.radius * 0.82, tube.radius, tube.height, 5, 1, true),
    { position: [tube.position[0], tube.height / 2, tube.position[2]], rotation: [0.04, tube.position[0] * 1.5, 0.05] },
  ));
  return finishGeometry(mergeParts(parts), 0.55, 1.0);
}

function buildAnemone() {
  const parts = [
    transformPart(new THREE.CylinderGeometry(0.08, 0.11, 0.26, 6, 1), { position: [0, 0.13, 0] }),
    transformPart(new THREE.ConeGeometry(0.26, 0.2, 8, 1), { position: [0, 0.36, 0] }),
    transformPart(new THREE.ConeGeometry(0.16, 0.16, 6, 1), { position: [0.26, 0.2, 0.1] }),
  ];
  return finishGeometry(mergeParts(parts), 0.6, 1.0);
}

function buildSeaFan() {
  const parts = [];
  for (let i = 0; i < 7; i += 1) {
    const spread = (i - 3) * 0.22;
    const height = 0.46 + (i % 3) * 0.1;
    const blade = new THREE.PlaneGeometry(0.07, height, 1, 1);
    blade.translate(0, height / 2, 0);
    parts.push(transformPart(blade, { position: [0, 0.04, 0], rotation: [0, 0.35, spread] }));
  }
  return finishGeometry(mergeParts(parts), 0.55, 1.0);
}

function buildStarfish() {
  const positions = [0, 0.09, 0];
  for (let i = 0; i < 10; i += 1) {
    const angle = (i / 10) * Math.PI * 2 + Math.PI / 2;
    const radius = i % 2 === 0 ? 0.44 : 0.17;
    positions.push(Math.cos(angle) * radius, 0.015, Math.sin(angle) * radius);
  }
  const indices = [];
  for (let i = 0; i < 10; i += 1) {
    const next = (i + 1) % 10;
    indices.push(0, next + 1, i + 1);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return finishGeometry(geometry, 0.72, 1.0);
}

function buildShell() {
  const hinge = [0, 0.075, 0.16];
  const positions = [];
  const indices = [];
  const points = 8;
  for (let i = 0; i <= points; i += 1) {
    const angle = -1.05 + (2.1 * i) / points;
    const radius = 0.36;
    positions.push(Math.sin(angle) * radius, 0.03 + 0.03 * Math.cos(angle), 0.16 - Math.cos(angle) * radius);
  }
  positions.push(...hinge);
  const center = points + 1;
  for (let i = 0; i < points; i += 1) indices.push(center, i, i + 1);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return finishGeometry(geometry, 0.78, 1.0);
}

function buildSeagrass() {
  const parts = [];
  for (let i = 0; i < 6; i += 1) {
    const angle = (i / 6) * Math.PI * 2 + 0.4;
    const lean = 0.1 + (i % 3) * 0.06;
    const height = 0.5 + (i % 4) * 0.12;
    const halfBase = 0.05;
    const halfTip = 0.016;
    const midY = height * 0.55;
    const positions = new Float32Array([
      -halfBase, 0, 0, halfBase, 0, 0, halfTip, midY, lean * 0.4,
      -halfBase, 0, 0, halfTip, midY, lean * 0.4, -halfTip, midY, lean * 0.4,
      -halfTip, midY, lean * 0.4, halfTip, midY, lean * 0.4, 0, height, lean,
    ]);
    const blade = new THREE.BufferGeometry();
    blade.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    blade.computeVertexNormals();
    parts.push(transformPart(blade, { rotation: [0, angle, 0] }));
  }
  return finishGeometry(mergeParts(parts), 0.55, 1.0);
}

function buildReefRock() {
  const parts = [
    transformPart(new THREE.IcosahedronGeometry(0.46, 0), { position: [0, 0.3, 0], scale: [1.25, 0.72, 1.05], rotation: [0.3, 0.5, 0.1] }),
    transformPart(new THREE.IcosahedronGeometry(0.3, 0), { position: [0.4, 0.2, 0.12], scale: [1.1, 0.75, 1], rotation: [0.1, 1.2, 0.4] }),
    transformPart(new THREE.IcosahedronGeometry(0.24, 0), { position: [-0.34, 0.16, -0.1], scale: [1.2, 0.8, 1], rotation: [0.6, 0.3, 0.2] }),
  ];
  return finishGeometry(mergeParts(parts), 0.62, 1.0);
}

const BUILDERS = Object.freeze({
  'disc-coral': buildDiscCoral,
  'staghorn-coral': buildStaghornCoral,
  'brain-coral': buildBrainCoral,
  'tube-sponge': buildTubeSponge,
  anemone: buildAnemone,
  'sea-fan': buildSeaFan,
  starfish: buildStarfish,
  shell: buildShell,
  seagrass: buildSeagrass,
  'reef-rock': buildReefRock,
});

export function createReefGeometry(type) {
  const builder = BUILDERS[type];
  if (!builder) throw new TypeError(`Unknown reef geometry: ${type}`);
  return builder();
}

export function triangleCount(geometry) {
  return geometry.index ? geometry.index.count / 3 : geometry.attributes.position.count / 3;
}

// ---------------------------------------------------------------------------
// 三个独立礁台：各自轮廓 / 层次不同，合并成一个静态 Mesh（1 draw call）
// ---------------------------------------------------------------------------

function tintPart(geometry, hex) {
  const color = new THREE.Color(hex);
  const count = geometry.attributes.position.count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geometry;
}

function irregularCylinder(topRadius, bottomRadius, height, seed, lobes, segments = 9) {
  const geometry = new THREE.CylinderGeometry(topRadius, bottomRadius, height, segments, 2);
  const position = geometry.attributes.position;
  for (let i = 0; i < position.count; i += 1) {
    const x = position.getX(i);
    const y = position.getY(i);
    const z = position.getZ(i);
    const angle = Math.atan2(z, x);
    const factor = 1 + 0.13 * Math.sin(angle * lobes + seed * 1.7) + 0.06 * Math.cos(angle * (lobes + 2) - seed * 0.9 + y * 1.5);
    position.setX(i, x * factor);
    position.setZ(i, z * factor);
  }
  geometry.computeVertexNormals();
  return geometry;
}

const PLATFORM_SPECS = Object.freeze([
  {
    tiers: [[1.7, 2.1, 0.36, 0.0], [1.25, 1.55, 0.3, 0.36], [0.82, 0.95, 0.26, 0.66]],
    skirt: [1.9, 2.3, 1.5], offset: [0, 0], aspect: [1.0, 0.82], lobes: 3, seed: 3.1,
    boulders: [[0.2, 1.0, -0.1, 0.34], [-0.5, 0.92, 0.3, 0.24]],
    accents: [[0.4, 1.12, 0.25, 0.18, '#e08a9a'], [-0.2, 1.02, -0.35, 0.16, '#e6b168']],
  },
  {
    tiers: [[1.4, 1.8, 0.32, 0.0], [1.0, 1.25, 0.3, 0.32], [0.62, 0.8, 0.24, 0.62], [0.36, 0.45, 0.2, 0.86]],
    skirt: [1.6, 1.95, 1.4], offset: [0.35, -0.15], aspect: [1.25, 0.62], lobes: 5, seed: 5.4,
    boulders: [[0.55, 1.12, -0.1, 0.3], [-0.35, 0.86, 0.3, 0.22]],
    accents: [[0.75, 1.3, 0.1, 0.16, '#d9798f'], [-0.1, 0.98, -0.25, 0.15, '#e0a563']],
  },
  {
    tiers: [[1.55, 2.0, 0.3, 0.0], [1.3, 1.62, 0.34, 0.3], [0.95, 1.1, 0.3, 0.64], [0.55, 0.62, 0.24, 0.94]],
    skirt: [1.8, 2.2, 1.6], offset: [-0.25, 0.2], aspect: [0.9, 1.15], lobes: 4, seed: 7.2,
    boulders: [[-0.2, 1.24, 0.2, 0.32], [0.4, 1.05, -0.2, 0.24]],
    accents: [[-0.35, 1.42, 0.1, 0.17, '#c46f9e'], [0.25, 1.22, 0.3, 0.15, '#e8c06a']],
  },
]);

export function createReefPlatformGeometry(variant = 0) {
  const spec = PLATFORM_SPECS[((variant % PLATFORM_SPECS.length) + PLATFORM_SPECS.length) % PLATFORM_SPECS.length];
  const parts = [];
  // 埋入沙中的裙边（局部 y 从 -skirtHeight 到 0）
  const skirt = irregularCylinder(spec.skirt[0], spec.skirt[1], spec.skirt[2], spec.seed, spec.lobes);
  parts.push(tintPart(transformPart(skirt, {
    position: [spec.offset[0], -spec.skirt[2] / 2, spec.offset[1]],
    scale: [spec.aspect[0], 1, spec.aspect[1]],
  }), '#8d8472'));
  let y = 0;
  spec.tiers.forEach(([topRadius, bottomRadius, height, baseY], index) => {
    y = baseY;
    const tier = irregularCylinder(topRadius, bottomRadius, height, spec.seed + index * 1.3, spec.lobes);
    parts.push(tintPart(transformPart(tier, {
      position: [spec.offset[0] * (1 - index * 0.12), y + height / 2, spec.offset[1] * (1 - index * 0.12)],
      scale: [spec.aspect[0], 1, spec.aspect[1]],
      rotation: [0, index * 0.35, 0],
    }), index === spec.tiers.length - 1 ? '#d4c093' : '#b8a683'));
  });
  for (const [bx, by, bz, radius] of spec.boulders) {
    const rock = new THREE.IcosahedronGeometry(radius, 0);
    parts.push(tintPart(transformPart(rock, {
      position: [bx, by, bz],
      scale: [1.2, 0.8, 1.0],
      rotation: [0.4, bx * 3, 0.2],
    }), '#9a8f7a'));
  }
  for (const [ax, ay, az, radius, color] of spec.accents) {
    const coral = new THREE.IcosahedronGeometry(radius, 0);
    parts.push(tintPart(transformPart(coral, {
      position: [ax, ay, az],
      scale: [1.1, 0.85, 1.0],
      rotation: [0.3, ax * 4, 0.1],
    }), color));
  }
  const geometry = mergeParts(parts);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.userData.variant = variant;
  return geometry;
}

// ---------------------------------------------------------------------------
// 渲染：每种形态 1 个 InstancedMesh（10 个）+ 3 个礁台合并成 1 个 Mesh（1 个）
// ---------------------------------------------------------------------------

function createReefMaterial(type, uTime) {
  const sway = REEF_SWAY[type];
  const doubleSided = type === 'seagrass' || type === 'sea-fan' || type === 'starfish' || type === 'shell' || type === 'tube-sponge';
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.86,
    metalness: 0,
    flatShading: true,
    side: doubleSided ? THREE.DoubleSide : THREE.FrontSide,
  });
  if (!sway) return material;
  material.onBeforeCompile = shader => {
    shader.uniforms.uTime = uTime;
    const begin = '#include <begin_vertex>';
    const swayChunk = `${begin}
      #ifdef USE_INSTANCING
        vec3 reefOrigin = instanceMatrix[3].xyz;
      #else
        vec3 reefOrigin = vec3(0.0);
      #endif
      float reefPhase = reefOrigin.x * 0.83 + reefOrigin.z * 0.61;
      float reefSway = smoothstep(0.02, ${sway.top.toFixed(2)}, position.y);
      transformed.x += sin(uTime * ${sway.speed.toFixed(2)} + reefPhase) * ${sway.x.toFixed(3)} * reefSway;
      transformed.z += cos(uTime * ${(sway.speed * 0.77).toFixed(2)} + reefPhase * 1.3) * ${sway.z.toFixed(3)} * reefSway;`;
    shader.vertexShader = `uniform float uTime;\n${shader.vertexShader.replace(begin, swayChunk)}`;
  };
  material.customProgramCacheKey = () => `reef-sway-${type}`;
  return material;
}

const tempMatrix = new THREE.Matrix4();
const tempPosition = new THREE.Vector3();
const tempQuaternion = new THREE.Quaternion();
const tempScale = new THREE.Vector3();
const tempColor = new THREE.Color();
const Y_AXIS = new THREE.Vector3(0, 1, 0);

function writeInstance(mesh, index, instance) {
  tempPosition.set(instance.x, instance.y, instance.z);
  tempQuaternion.setFromAxisAngle(Y_AXIS, instance.rotation);
  tempScale.setScalar(instance.scale);
  tempMatrix.compose(tempPosition, tempQuaternion, tempScale);
  mesh.setMatrixAt(index, tempMatrix);
  tempColor.set(instance.color);
  mesh.setColorAt(index, tempColor);
}

export function createReef(world, { islands, layouts, seed = REEF_SEED, harborRoute = HARBOR_ROUTE } = {}) {
  const plan = planReef(islands, layouts, { seed, harborRoute });
  const uTime = { value: 0 };
  const group = new THREE.Group();
  group.name = 'reef-ecosystem';
  world.add(group);

  const instancesByType = new Map(REEF_INSTANCED_TYPES.map(type => [type, []]));
  for (const list of [plan.clusters, plan.grassBeds, plan.rocks, plan.stars]) {
    for (const instance of list) instancesByType.get(instance.type)?.push(instance);
  }

  const geometryTriangles = {};
  const meshes = [];
  for (const type of REEF_INSTANCED_TYPES) {
    const instances = instancesByType.get(type);
    if (!instances.length) continue;
    const geometry = createReefGeometry(type);
    geometryTriangles[type] = triangleCount(geometry);
    const material = createReefMaterial(type, uTime);
    const mesh = new THREE.InstancedMesh(geometry, material, instances.length);
    mesh.name = `reef-${type}`;
    mesh.userData.reefType = type;
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    instances.forEach((instance, index) => writeInstance(mesh, index, instance));
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    group.add(mesh);
    meshes.push(mesh);
  }

  // 三个礁台：各自几何体（独立轮廓/层次）合并成一个 Mesh，单 draw call。
  const platformVariants = [0, 1, 2].map(variant => createReefPlatformGeometry(variant));
  const platformTriangles = platformVariants.map(triangleCount);
  const platformParts = [];
  for (const platform of plan.platforms) {
    const source = platformVariants[platform.variant % platformVariants.length];
    const part = source.clone();
    tempPosition.set(platform.x, platform.y, platform.z);
    tempQuaternion.setFromAxisAngle(Y_AXIS, platform.rotation);
    tempScale.setScalar(platform.scale);
    tempMatrix.compose(tempPosition, tempQuaternion, tempScale);
    part.applyMatrix4(tempMatrix);
    platformParts.push(part);
  }
  let platformMesh = null;
  if (platformParts.length) {
    const merged = mergeGeometries(platformParts, false);
    for (const part of platformParts) part.dispose();
    merged.computeBoundingBox();
    merged.computeBoundingSphere();
    platformMesh = new THREE.Mesh(merged, new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.92, metalness: 0, flatShading: true,
    }));
    platformMesh.name = 'reef-platforms';
    platformMesh.castShadow = false;
    platformMesh.receiveShadow = false;
    group.add(platformMesh);
  }
  for (const variant of platformVariants) variant.dispose();

  const stats = (() => {
    const instances = {};
    let totalInstances = 0;
    let triangles = 0;
    for (const type of REEF_INSTANCED_TYPES) {
      const count = instancesByType.get(type).length;
      if (!count) continue;
      instances[type] = count;
      totalInstances += count;
      triangles += count * geometryTriangles[type];
    }
    for (const platform of plan.platforms) triangles += platformTriangles[platform.variant % platformTriangles.length];
    const instancedMeshes = meshes.length;
    const drawCalls = instancedMeshes + (platformMesh ? 1 : 0);
    return {
      instances,
      totalInstances,
      instancedMeshes,
      drawCalls,
      triangles,
      trianglesByType: { ...geometryTriangles },
      platforms: plan.platforms.length,
      coral: plan.clusters.length,
      grass: plan.grassBeds.length,
      rocks: plan.rocks.length,
      stars: plan.stars.length,
    };
  })();

  return {
    group,
    plan,
    uTime,
    update(time) {
      uTime.value = time;
    },
    getStats() {
      return { ...stats, instances: { ...stats.instances }, trianglesByType: { ...stats.trianglesByType } };
    },
  };
}
