import * as THREE from 'three';
import { createIslandOutline, getIslandOutlineRadius } from './scene-art.js';
import { SEABED_DEPTH, seabedHeightAt } from './seabed-field.js';

export const ISLAND_TERRAIN = Object.freeze({
  shoreInner: 0.78, shoreBeach: 0.96, shoreWet: 0.90, shoreOuter: 1.08,
  shoreWaterDepth: 0.58, wetSandColor: '#c6b688', shallowSandColor: '#7fc4b4',
  airStart: 20, airEnd: 85, airMix: 0.24, airColor: '#91a9b5', cloudShade: 0.10,
});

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

// 按世界坐标返回岸坡／海床高度（不含 RELIEF 微地形与草甸 0.17 台面）。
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
    nearest = { shoreGap, distance, radii };
  }
  if (!nearest) return DEEP_SEA_GROUND_Y;
  const { distance, radii } = nearest;
  if (distance > radii[3]) return seabedHeightAt(x, z, islands);
  if (distance <= radii[0]) return SHORE_RING_HEIGHTS[0];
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
    { scale: SHORE_RING_SCALES[0], y: SHORE_RING_HEIGHTS[0], color: '#d8d5a8' },
    { scale: SHORE_RING_SCALES[1], y: SHORE_RING_HEIGHTS[1], color: '#e4d7ae' },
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

export function createReliefGeometry(radius, seed, type) {
  const definition = RELIEF[type];
  if (!definition) throw new TypeError(`Unknown island relief: ${type}`);
  const outline = createIslandOutline(radius * definition.radius, seed + definition.lobe, 32, 'natural');
  const positions = [definition.shift[0], 0.19 + definition.height, definition.shift[1]];
  const colors = [0.91, 0.91, 0.91];
  const indices = [];
  for (let i = 0; i < outline.length; i++) {
    const angle = i / outline.length * Math.PI * 2;
    const lobe = radiusAt(angle, seed, definition.lobe, definition.phase);
    positions.push(definition.shift[0] + outline[i].x * lobe * definition.aspect[0], 0.19, definition.shift[1] + outline[i].z * lobe * definition.aspect[1]);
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
          .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvIslandWorldXZ = (modelMatrix * vec4(transformed, 1.0)).xz;');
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
      copy.customProgramCacheKey = () => 'pirate-island-atmosphere-v3';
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
