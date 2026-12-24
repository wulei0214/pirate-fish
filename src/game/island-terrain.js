import * as THREE from 'three';
import { ISLAND_SHORE, createIslandOutline, getIslandOutlineRadius } from './scene-art.js';
import { SEABED_DEPTH, seabedHeightAt } from './seabed-field.js';

// 岸坡 / 沙滩 / 绿地比例统一来自 scene-art.js 的 ISLAND_SHORE（不再各处硬编码 0.78 / 0.56）。
export const ISLAND_TERRAIN = Object.freeze({
  ...ISLAND_SHORE,
  wetSandColor: '#c3ac80', drySandColor: '#ecd9ae', edgeSandColor: '#e2d3a6', shallowSandColor: '#7fc4b4',
  airStart: 20, airEnd: 85, airMix: 0.24, airColor: '#91a9b5', cloudShade: 0.10,
});

// 绿地内部轻微起伏：只在绿地内（ring0 以内）生效，中心与 ring0 边界为 0，保证与岸坡、草甸无缝衔接。
export const INTERIOR_UNDULATION = 0.10;

function interiorDip(dx, dz, angle, ring0Radius, seed) {
  const distance = Math.hypot(dx, dz);
  if (!(ring0Radius > 0) || distance >= ring0Radius) return 0;
  const t = distance / ring0Radius;
  const wave = 0.5 + 0.5 * Math.sin(angle * 3 + seed * 0.71 + t * 2.4);
  return -INTERIOR_UNDULATION * Math.sin(Math.PI * t) * wave;
}

// 绿地内某局部坐标点的地面高度（相对岛心；供绿地网格 / 浮雕边缘 / 贴地装饰共用）。
export function interiorGroundAt(radius, seed, style, localX, localZ) {
  const distance = Math.hypot(localX, localZ);
  const rawAngle = Math.atan2(localZ, localX);
  const angle = rawAngle < 0 ? rawAngle + Math.PI * 2 : rawAngle;
  const ring0 = getIslandOutlineRadius(radius * ISLAND_TERRAIN.shoreInner, seed + 1, angle, style);
  return SHORE_RING_HEIGHTS[0] + interiorDip(localX, localZ, angle, ring0, seed);
}

// 岸坡 4 环共用同一组比例与高度：网格生成与 groundHeightAt 插值都从这里取值。
// 最外侧深裙（原 ring4 y=-3.5）已交给 seabed-field.js 的世界级 heightfield 承接。
const SHORE_RING_SCALES = Object.freeze([
  ISLAND_TERRAIN.shoreInner / ISLAND_TERRAIN.shoreBeach,
  ISLAND_TERRAIN.shoreWet / ISLAND_TERRAIN.shoreBeach,
  1,
  ISLAND_TERRAIN.shoreOuter / ISLAND_TERRAIN.shoreBeach,
]);
const SHORE_RING_HEIGHTS = Object.freeze([0.14, 0.045, 0.005, -ISLAND_TERRAIN.shoreWaterDepth]);
export const DEEP_SEA_GROUND_Y = SEABED_DEPTH.deep;

// 按世界坐标返回岸坡／海床高度（含绿地轻微起伏，不含 RELIEF 微地形）。
// ring0–3 仍由岸坡环插值；ring3 之外统一交给 seabedHeightAt，避免两套海底高度定义。
// islands 缺省或空时返回深海高度；默认 seed = 数组下标 + 3，与 createSceneWorld 一致。
export function groundHeightAt(x, z, islands = []) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) throw new RangeError('groundHeightAt requires finite x and z');
  if (!Array.isArray(islands) || islands.length === 0) return DEEP_SEA_GROUND_Y;
  let nearest = null;
  for (let index = 0; index < islands.length; index += 1) {
    const island = islands[index];
    if (!island || !Number.isFinite(island.x) || !Number.isFinite(island.z)
      || !Number.isFinite(island.radius) || island.radius <= 0) continue;
    const style = island.type === 'port' ? 'port' : island.type;
    if (!style) continue;
    const seed = Number.isInteger(island.seed) ? island.seed : index + 3;
    const dx = x - island.x;
    const dz = z - island.z;
    const distance = Math.hypot(dx, dz);
    const rawAngle = Math.atan2(dz, dx);
    const angle = rawAngle < 0 ? rawAngle + Math.PI * 2 : rawAngle;
    const beachRadius = getIslandOutlineRadius(island.radius * ISLAND_TERRAIN.shoreBeach, seed, angle, style);
    // 用「到 ring3 外缘的有符号距离」选主岛，与 seabed-field.js 的最近岸线口径一致，
    // 避免两岛浅水台地重叠区在轮廓边界跳变。
    const shoreGap = distance - beachRadius * SHORE_RING_SCALES[3];
    if (nearest && shoreGap >= nearest.shoreGap) continue;
    const radii = [
      getIslandOutlineRadius(island.radius * ISLAND_TERRAIN.shoreInner, seed + 1, angle, style),
      beachRadius * SHORE_RING_SCALES[1],
      beachRadius * SHORE_RING_SCALES[2],
      beachRadius * SHORE_RING_SCALES[3],
    ];
    nearest = { shoreGap, distance, radii, angle, seed, dx, dz };
  }
  if (!nearest) return DEEP_SEA_GROUND_Y;
  const { distance, radii, angle, seed, dx, dz } = nearest;
  if (distance > radii[3]) return seabedHeightAt(x, z, islands);
  if (distance <= radii[0]) return SHORE_RING_HEIGHTS[0] + interiorDip(dx, dz, angle, radii[0], seed);
  for (let ring = 1; ring < radii.length; ring += 1) {
    if (distance > radii[ring]) continue;
    const span = radii[ring] - radii[ring - 1];
    const t = span > 0 ? (distance - radii[ring - 1]) / span : 1;
    return SHORE_RING_HEIGHTS[ring - 1] + (SHORE_RING_HEIGHTS[ring] - SHORE_RING_HEIGHTS[ring - 1]) * t;
  }
  return DEEP_SEA_GROUND_Y;
}

const RELIEF = Object.freeze({
  port: { radius: 0.19, height: 1.2, shift: [-0.5, -4.2], aspect: [1, 0.7], phase: 0.4, lobe: 3, color: '#8f9b70' },
  coral: { radius: 0.26, height: 0.82, shift: [0, 0], aspect: [1, 0.7], phase: 1.7, lobe: 5, color: '#acb6a0' },
  rock: { radius: 0.27, height: 2.9, shift: [0, 0], aspect: [0.6, 1.2], phase: 2.8, lobe: 2, color: '#858780' },
  sand: { radius: 0.25, height: 0.55, shift: [0, 0.2], aspect: [1, 0.4], phase: 3.9, lobe: 4, color: '#cfbf94' },
});

function radiusAt(angle, seed, lobe, phase) {
  return 0.83 + Math.sin(angle * lobe + seed * 0.71 + phase) * 0.095
    + Math.cos(angle * (lobe + 2) - seed * 0.39) * 0.055;
}

export function createShoreGeometry(radius, seed, style = 'natural', type = 'port') {
  const outline = createIslandOutline(radius * ISLAND_TERRAIN.shoreBeach, seed, 48, style);
  const landEdge = createIslandOutline(radius * ISLAND_TERRAIN.shoreInner, seed + 1, 48, style);
  const rings = [
    { scale: SHORE_RING_SCALES[0], y: SHORE_RING_HEIGHTS[0], color: ISLAND_TERRAIN.edgeSandColor },
    { scale: SHORE_RING_SCALES[1], y: SHORE_RING_HEIGHTS[1], color: ISLAND_TERRAIN.drySandColor },
    { scale: SHORE_RING_SCALES[2], y: SHORE_RING_HEIGHTS[2], color: ISLAND_TERRAIN.wetSandColor },
    { scale: SHORE_RING_SCALES[3], y: SHORE_RING_HEIGHTS[3], color: ISLAND_TERRAIN.shallowSandColor },
  ];
  if (type === 'sand') rings[3].color = '#8cc6b0';
  const positions = [], colors = [], indices = [];
  const colorA = new THREE.Color();
  for (const [ringIndex, ring] of rings.entries()) {
    colorA.set(ring.color);
    for (let i = 0; i < outline.length; i++) {
      const point = ringIndex === 0 ? landEdge[i] : outline[i];
      const scale = ringIndex === 0 ? 1 : ring.scale;
      positions.push(point.x * scale, ring.y, point.z * scale);
      colors.push(colorA.r, colorA.g, colorA.b);
    }
  }
  for (let r = 0; r < rings.length - 1; r++) for (let i = 0; i < outline.length; i++) {
    const next = (i + 1) % outline.length;
    const a = r * outline.length + i, b = r * outline.length + next;
    const c = (r + 1) * outline.length + next, d = (r + 1) * outline.length + i;
    indices.push(a, b, d, b, c, d);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function smootherStep(t) {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

// 绿地（草甸 + 草地）：以岸坡 ring0 轮廓为边界（与 createShoreGeometry 的 landEdge 同源同 seed），
// 带轻微起伏与不规则草甸边界、顶点色斑块；不再用两块平面叠放。
export function createIslandGreenGeometry(radius, seed, style = 'natural', palette = {}) {
  const segments = 48;
  const outline = createIslandOutline(radius * ISLAND_TERRAIN.shoreInner, seed, segments, style);
  const grass = new THREE.Color(palette.grass ?? '#79c566');
  const meadow = new THREE.Color(palette.meadow ?? '#96d57d');
  const meadowBoundary = ISLAND_TERRAIN.shoreMeadow / ISLAND_TERRAIN.shoreInner;
  const ringFractions = [0.3, 0.5, 0.62, 0.74, 0.86, 0.95, 1.0];
  const positions = [0, SHORE_RING_HEIGHTS[0], 0];
  const colors = [];
  const colorAt = (t, angle) => {
    const wobble = 1 + 0.10 * Math.sin(angle * 3 + seed * 0.6) + 0.05 * Math.cos(angle * 5 - seed * 0.4);
    const weight = 1 - smootherStep((t - (meadowBoundary * wobble - 0.07)) / 0.14);
    const patch = 1 + 0.08 * Math.sin(angle * 5 + seed * 1.7 + t * 3.1) * Math.cos(t * 4.2 - seed * 0.6);
    return [
      (meadow.r * weight + grass.r * (1 - weight)) * patch,
      (meadow.g * weight + grass.g * (1 - weight)) * patch,
      (meadow.b * weight + grass.b * (1 - weight)) * patch,
    ];
  };
  const centerColor = colorAt(0, 0);
  colors.push(centerColor[0], centerColor[1], centerColor[2]);
  for (const fraction of ringFractions) {
    for (let i = 0; i < segments; i += 1) {
      const point = outline[i];
      const x = point.x * fraction;
      const z = point.z * fraction;
      const angle = Math.atan2(z, x) < 0 ? Math.atan2(z, x) + Math.PI * 2 : Math.atan2(z, x);
      const ring0Radius = Math.hypot(point.x, point.z);
      const y = SHORE_RING_HEIGHTS[0] + interiorDip(x, z, angle, ring0Radius, seed);
      const color = colorAt(fraction, angle);
      positions.push(x, y, z);
      colors.push(color[0], color[1], color[2]);
    }
  }
  const indices = [];
  for (let i = 0; i < segments; i += 1) {
    const next = (i + 1) % segments;
    indices.push(0, 1 + next, 1 + i);
  }
  for (let ring = 0; ring < ringFractions.length - 1; ring += 1) {
    for (let i = 0; i < segments; i += 1) {
      const next = (i + 1) % segments;
      const a = 1 + ring * segments + i;
      const b = 1 + ring * segments + next;
      const c = 1 + (ring + 1) * segments + next;
      const d = 1 + (ring + 1) * segments + i;
      indices.push(a, b, d, b, c, d);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

export function createReliefGeometry(radius, seed, type, style = 'natural') {
  const definition = RELIEF[type];
  if (!definition) throw new TypeError(`Unknown island relief: ${type}`);
  const outline = createIslandOutline(radius * definition.radius, seed + definition.lobe, 32, 'natural');
  const positions = [definition.shift[0], 0.19 + definition.height, definition.shift[1]];
  const colors = [0.91, 0.91, 0.91];
  const indices = [];
  for (let i = 0; i < outline.length; i++) {
    const angle = i / outline.length * Math.PI * 2;
    const lobe = radiusAt(angle, seed, definition.lobe, definition.phase);
    const rimX = definition.shift[0] + outline[i].x * lobe * definition.aspect[0];
    const rimZ = definition.shift[1] + outline[i].z * lobe * definition.aspect[1];
    // 浮雕边缘贴着起伏后的绿地表面，不悬空也不形成高边
    const rimY = interiorGroundAt(radius, seed, style, rimX, rimZ);
    positions.push(rimX, rimY, rimZ);
    const shade = 0.78 + 0.18 * (0.5 + 0.5 * Math.sin(angle * 3 + definition.phase));
    colors.push(shade, shade, shade);
    const next = (i + 1) % outline.length;
    indices.push(0, next + 1, i + 1);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.userData.baseColor = definition.color;
  return geometry;
}

const AIR_COLOR = new THREE.Color(ISLAND_TERRAIN.airColor);
const atmosphereMaterials = new WeakMap();
export function applyIslandAtmosphere(root) {
  root.traverse(object => {
    if (!object.isMesh || !object.material) return;
    const source = Array.isArray(object.material) ? object.material : [object.material];
    const cloned = source.map(material => {
      if (material.userData.islandAtmosphere) return material;
      if (atmosphereMaterials.has(material)) return atmosphereMaterials.get(material);
      const copy = material.clone();
      copy.userData.islandAtmosphere = true;
      copy.onBeforeCompile = shader => {
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec2 vIslandWorldXZ;')
          .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
            #ifdef USE_INSTANCING
              vIslandWorldXZ = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xz;
            #else
              vIslandWorldXZ = (modelMatrix * vec4(transformed, 1.0)).xz;
            #endif`);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', `#include <common>
            varying vec2 vIslandWorldXZ;
            float islandHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
            float islandNoise(vec2 p) {
              vec2 i = floor(p), f = fract(p);
              f = f * f * (3.0 - 2.0 * f);
              return mix(mix(islandHash(i), islandHash(i + vec2(1.0, 0.0)), f.x),
                mix(islandHash(i + vec2(0.0, 1.0)), islandHash(i + vec2(1.0)), f.x), f.y);
            }`)
          .replace('#include <color_fragment>', `#include <color_fragment>
            float islandCloud = sin(vIslandWorldXZ.x * 0.095 + sin(vIslandWorldXZ.y * 0.071) * 1.8)
              * cos(vIslandWorldXZ.y * 0.083 - vIslandWorldXZ.x * 0.039);
            diffuseColor.rgb *= 1.0 - max(islandCloud, 0.0) * ${ISLAND_TERRAIN.cloudShade.toFixed(3)};
            // 两个尺度的颗粒：大块草色/沙色斑驳 + 细颗粒，打破纯色塑料面。
            float islandPatch = islandNoise(vIslandWorldXZ * 0.55);
            float islandGrain = islandNoise(vIslandWorldXZ * 3.1);
            diffuseColor.rgb *= 1.0 + (islandPatch - 0.5) * 0.30 + (islandGrain - 0.5) * 0.20;
            diffuseColor.r *= 1.0 + (islandPatch - 0.5) * 0.14;`)
          .replace('#include <opaque_fragment>', `
            float islandAir = smoothstep(${ISLAND_TERRAIN.airStart.toFixed(1)}, ${ISLAND_TERRAIN.airEnd.toFixed(1)}, length(cameraPosition.xz - vIslandWorldXZ));
            outgoingLight = mix(outgoingLight, vec3(${AIR_COLOR.r.toFixed(4)}, ${AIR_COLOR.g.toFixed(4)}, ${AIR_COLOR.b.toFixed(4)}), islandAir * ${ISLAND_TERRAIN.airMix.toFixed(3)});
            #include <opaque_fragment>`);
      };
      copy.customProgramCacheKey = () => 'pirate-island-atmosphere-v4';
      atmosphereMaterials.set(material, copy);
      return copy;
    });
    object.material = Array.isArray(object.material) ? cloned : cloned[0];
  });
  return root;
}

export function createReliefDefinition(type) {
  const relief = RELIEF[type];
  if (!relief) throw new TypeError(`Unknown island relief: ${type}`);
  return { ...relief, shift: [...relief.shift] };
}
