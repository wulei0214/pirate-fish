// PIRATE-FISH-R5A：昼夜渲染应用与夜间氛围对象（串灯 / 贴地暖光 / 房屋窗户 / 萤火虫 / 水母）。
// 设计约束：
// - 所有对象在第一次 renderUnderwater() 扫描前创建；各对象固定实例数、不每帧新建 Mesh/Material/Geometry。
// - 只通过已有 Light.color / Light.intensity / position、材质 opacity / visible、ShaderMaterial uniform 运行期更新；
//   不改写 Shader 字符串、不重建材质、不新增 PointLight / 新 Pass / 外部依赖。
// - 串灯/光斑/窗户/萤火虫 aboveWater=true（仅主 Pass）；水母不设 aboveWater（主 + 水下 Pass）。
// - 固定 seed 确保布局可复现；时间与 dt 由 update 传入；无效输入不写矩阵/状态。
import * as THREE from 'three';
import { ISLANDS } from './scene.js';
import { PORT_LAYOUT } from './scene-art.js';
import { groundHeightAt } from './island-terrain.js';
import { shoreDistanceAt, seabedHeightAt } from './seabed-field.js';
import { getSunPosition } from './lighting.js';
import {
  DEFAULT_TIME_OF_DAY,
  MAX_DAY_NIGHT_SPEED,
  DAY_NIGHT_SPEED_DEFAULT,
  advanceDayNightTime,
  getDayNightState,
  normalizeTimeOfDay,
} from './day-night.js';

export const NIGHT_SEED = 0x5a17c3;
export const BULB_COUNT = 40;
export const GLOW_SPOT_COUNT = 3;
export const WINDOW_COUNT = 16;
export const FIREFLY_COUNT = 24;
export const JELLYFISH_COUNT = 4;

// 主光位置由方向 × 距离得到；距离沿用 R3c 太阳位置长度，保证白昼 10:00 与 R3c 完全一致。
export const SUN_DISTANCE = Math.hypot(...getSunPosition());
export const BULB_COLORS = Object.freeze(['#ffd27a', '#ffe4aa', '#ffc46a', '#ffdf9a']);
export const FIREFLY_COLORS = Object.freeze(['#ffe78a', '#fff2a8', '#ffd76a', '#ffe9b0']);
export const BULB_MATERIAL_OPACITY = 1;
export const WINDOW_COLOR = '#ffcf7a';
export const GLOW_COLOR = '#ffc27a';
export const GLOW_OPACITY = 0.55;
export const FIREFLY_OPACITY = 0.95;
export const JELLY_OPACITY_DAY = 0.22;
export const JELLY_OPACITY_NIGHT = 0.9;

// 沙洲两座小屋（与 scene.js 的 makeHut(1.8,-2.2,1.15) / makeHut(-3.2,3.0,0.8) 对齐）。
export const SAND_HUTS = Object.freeze([
  Object.freeze({ x: 1.8, z: -2.2, scale: 1.15, angle: 0 }),
  Object.freeze({ x: -3.2, z: 3.0, scale: 0.8, angle: 0 }),
]);

export const GLOW_SPOT_SITES = Object.freeze([
  Object.freeze({ x: -25.1, z: 19.4, radius: 4.8, note: '主港岛房屋/门廊' }),
  Object.freeze({ x: -14.0, z: 22.5, radius: 4.2, note: '主港岛沙滩小径' }),
  Object.freeze({ x: -53.5, z: 12.6, radius: 4.4, note: '棕榈沙洲小屋' }),
]);

// 水母：由 shoreDistanceAt / groundHeightAt 离线校验过的浅水站点（珊瑚环礁 2 + 岩脊岛 2）。
// 轨道半径 0.55 内全采样 shore ∈ [0.8,7.5]、ground ≤ -1.30、距最近珊瑚/礁石 ≥ 2.6。
export const JELLY_SITES = Object.freeze([
  Object.freeze({ x: 31.42, z: 24.75, island: '珊瑚环礁', orbitRadius: 0.55, phase: 0.4, scale: 1.0, color: '#9fe8e0' }),
  Object.freeze({ x: 15.31, z: 32.26, island: '珊瑚环礁', orbitRadius: 0.55, phase: 2.1, scale: 0.9, color: '#b9b0ee' }),
  Object.freeze({ x: 36.97, z: -13.19, island: '岩脊岛', orbitRadius: 0.55, phase: 4.0, scale: 1.05, color: '#f2c0d6' }),
  Object.freeze({ x: 37.02, z: -9.75, island: '岩脊岛', orbitRadius: 0.55, phase: 1.3, scale: 0.92, color: '#a6e6cf' }),
]);

// ---------------------------------------------------------------------------
// 确定性布局（纯函数，供测试与证据复用）
// ---------------------------------------------------------------------------

export function mulberry32(seed) {
  let a = Number.isFinite(seed) ? seed >>> 0 : NIGHT_SEED;
  return function next() {
    a += 0x6d2b79f5;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function getHouseSites(islands = ISLANDS) {
  const port = islands.find(island => island.type === 'port');
  const sand = islands.find(island => island.type === 'sand');
  const houses = [];
  if (port) for (const house of PORT_LAYOUT.houses) houses.push({ x: port.x + house.x, z: port.z + house.z, scale: house.scale, angle: house.angle, island: '主港岛' });
  if (sand) for (const hut of SAND_HUTS) houses.push({ x: sand.x + hut.x, z: sand.z + hut.z, scale: hut.scale, angle: hut.angle, island: '棕榈沙洲' });
  return houses;
}

function rotateLocal(house, lx, lz) {
  const cos = Math.cos(house.angle);
  const sin = Math.sin(house.angle);
  return [
    house.x + (lx * cos + lz * sin) * house.scale,
    house.z + (-lx * sin + lz * cos) * house.scale,
  ];
}

export function planStringLights({ islands = ISLANDS, seed = NIGHT_SEED } = {}) {
  const rng = mulberry32(seed);
  const bulbs = [];
  const push = (x, y, z, jitter = 0.035, yJitter = 0.5) => {
    const color = BULB_COLORS[Math.floor(rng() * BULB_COLORS.length) % BULB_COLORS.length];
    const scale = 0.82 + rng() * 0.36;
    bulbs.push({
      x: x + (rng() - 0.5) * jitter,
      y: y + (rng() - 0.5) * jitter * yJitter,
      z: z + (rng() - 0.5) * jitter,
      scale,
      color,
    });
  };
  const port = islands.find(island => island.type === 'port');
  if (port) {
    const dock = PORT_LAYOUT.dock;
    const dockX = port.x + dock.x;
    const dockZ = port.z + dock.z;
    const cos = Math.cos(dock.angle);
    const sin = Math.sin(dock.angle);
    const dockAt = (lx, lz) => [dockX + lx * cos + lz * sin, dockZ - lx * sin + lz * cos];
    // 栈桥立柱顶 8 个（立柱顶 y≈0.775，灯泡 y=0.84，略高于柱顶，不穿入木板）。
    for (const lx of [-0.66, 0.66]) {
      for (const lz of [-3.4, -1.1, 1.2, 3.5]) {
        const [x, z] = dockAt(lx, lz);
        push(x, 0.84, z, 0.03);
      }
    }
    // 栈桥甲板边 8 个小灯：直接放在木板（顶面 y≈0.54、半宽 0.775）上，不悬浮。
    // 球心 y=0.60（半径 0.053–0.077）→ 底缘 0.523–0.547，贴合/略嵌入板面。
    for (const lx of [-0.62, 0.62]) {
      for (const lz of [-2.6, -0.9, 0.9, 2.6]) {
        const [x, z] = dockAt(lx, lz);
        push(x, 0.6, z, 0.02, 0.2);
      }
    }
    // 主港两座小屋屋檐下 10 个（小屋 A 前缘 4 + 侧缘 2；小屋 B 前缘 4）。
    const houses = getHouseSites(islands).filter(house => house.island === '主港岛');
    const eaveLayouts = [
      [
        { lx: -0.72, lz: 0.92 }, { lx: -0.24, lz: 0.92 }, { lx: 0.24, lz: 0.92 }, { lx: 0.72, lz: 0.92 },
        { lx: 0.97, lz: -0.22 }, { lx: -0.97, lz: 0.22 },
      ],
      [
        { lx: -0.6, lz: 0.92 }, { lx: -0.2, lz: 0.92 }, { lx: 0.2, lz: 0.92 }, { lx: 0.6, lz: 0.92 },
      ],
    ];
    houses.forEach((house, index) => {
      const baseY = groundHeightAt(house.x, house.z, islands) - 0.02;
      for (const spot of eaveLayouts[index] ?? eaveLayouts[1]) {
        const [x, z] = rotateLocal(house, spot.lx, spot.lz);
        // 檐板底 local y=0.895；球心 0.77、最大半径 0.077 → 顶缘 ≤0.847，不穿入檐板。
        push(x, baseY + 0.77 * house.scale, z, 0.025, 0.3);
      }
    });
    // 沙滩小径 6 个贴地的小灯（沿海滩路径，y=地面+0.14）。
    const beachIndexes = [1, 2, 3, 4, 5, 6];
    for (const index of beachIndexes) {
      const [lx, lz] = PORT_LAYOUT.beachPath[index];
      const x = port.x + lx;
      const z = port.z + lz;
      push(x, groundHeightAt(x, z, islands) + 0.14, z, 0.16, 0.3);
    }
  }
  // 棕榈沙洲两座小屋屋檐下 8 个。
  const sandHouses = getHouseSites(islands).filter(house => house.island === '棕榈沙洲');
  const sandLayout = [
    { lx: -0.62, lz: 0.92 }, { lx: -0.21, lz: 0.92 }, { lx: 0.21, lz: 0.92 }, { lx: 0.62, lz: 0.92 },
  ];
  for (const house of sandHouses) {
    const baseY = groundHeightAt(house.x, house.z, islands) - 0.02;
    for (const spot of sandLayout) {
      const [x, z] = rotateLocal(house, spot.lx, spot.lz);
      push(x, baseY + 0.77 * house.scale, z, 0.025, 0.3);
    }
  }
  return bulbs;
}

export function planHouseWindows({ islands = ISLANDS } = {}) {
  const windows = [];
  for (const house of getHouseSites(islands)) {
    const baseY = groundHeightAt(house.x, house.z, islands) - 0.02;
    const specs = [
      { lx: -0.4, ly: 0.62, lz: 0.665, w: 0.27, h: 0.33, face: 0 },
      { lx: 0.4, ly: 0.62, lz: 0.665, w: 0.27, h: 0.33, face: 0 },
      { lx: 0.745, ly: 0.62, lz: 0, w: 0.23, h: 0.33, face: 1 },
      { lx: -0.745, ly: 0.62, lz: 0, w: 0.23, h: 0.33, face: -1 },
    ];
    for (const spec of specs) {
      const [x, z] = rotateLocal(house, spec.lx, spec.lz);
      const angle = house.angle + (spec.face === 1 ? Math.PI / 2 : spec.face === -1 ? -Math.PI / 2 : 0);
      windows.push({
        x, y: baseY + spec.ly * house.scale, z, angle,
        width: spec.w * house.scale, height: spec.h * house.scale,
        face: spec.face, island: house.island,
      });
    }
  }
  return windows;
}

export function planGroundGlows({ islands = ISLANDS } = {}) {
  return GLOW_SPOT_SITES.map(site => ({
    x: site.x, z: site.z, radius: site.radius, note: site.note,
    y: groundHeightAt(site.x, site.z, islands) + 0.07,
  }));
}

export function planFireflies({ islands = ISLANDS, seed = NIGHT_SEED, count = FIREFLY_COUNT } = {}) {
  const rng = mulberry32((seed ^ 0x9e3779b9) >>> 0);
  const perIsland = Math.max(1, Math.ceil(count / islands.length));
  const flies = [];
  for (const island of islands) {
    let placed = 0;
    let attempts = 0;
    while (placed < perIsland && attempts < 400 && flies.length < count) {
      attempts += 1;
      const angle = rng() * Math.PI * 2;
      const radius = island.radius * (0.3 + rng() * 0.42);
      const x = island.x + Math.cos(angle) * radius;
      const z = island.z + Math.sin(angle) * radius;
      const ground = groundHeightAt(x, z, islands);
      if (!(ground > 0.02)) continue;
      flies.push({
        x, z, ground,
        baseY: ground + 0.55 + rng() * 0.6,
        phase: rng() * Math.PI * 2,
        bobPhase: rng() * Math.PI * 2,
        scale: 0.82 + rng() * 0.4,
        island: island.name,
        color: FIREFLY_COLORS[Math.floor(rng() * FIREFLY_COLORS.length) % FIREFLY_COLORS.length],
      });
      placed += 1;
    }
    // 草地中心兜底（正常情况下不会走到这里），保证固定 24 只。
    while (placed < perIsland && flies.length < count) {
      const ground = Math.max(groundHeightAt(island.x, island.z, islands), 0.03);
      flies.push({
        x: island.x, z: island.z, ground, baseY: ground + 0.9,
        phase: rng() * Math.PI * 2, bobPhase: rng() * Math.PI * 2, scale: 0.9,
        island: island.name, color: FIREFLY_COLORS[Math.floor(rng() * FIREFLY_COLORS.length) % FIREFLY_COLORS.length],
      });
      placed += 1;
    }
  }
  return flies.slice(0, count);
}

export function planJellyfish() {
  return JELLY_SITES.map(site => ({ ...site }));
}

// 水母站点与珊瑚/礁石/礁台的最小中心距（由真实 reef.plan 计算；无 plan 时返回 null）。
export function jellyReefClearance(reefPlan) {
  const obstacles = [...(reefPlan?.clusters ?? []), ...(reefPlan?.rocks ?? []), ...(reefPlan?.platforms ?? [])];
  if (!obstacles.length) return null;
  const perSite = JELLY_SITES.map(site => {
    let nearest = Infinity;
    for (const obstacle of obstacles) {
      for (let i = 0; i < 24; i += 1) {
        const angle = (i / 24) * Math.PI * 2;
        const d = Math.hypot(obstacle.x - (site.x + Math.cos(angle) * site.orbitRadius), obstacle.z - (site.z + Math.sin(angle) * site.orbitRadius));
        if (d < nearest) nearest = d;
      }
    }
    return +nearest.toFixed(3);
  });
  return { perSite, min: Math.min(...perSite) };
}

// ---------------------------------------------------------------------------
// 几何 / 材质
// ---------------------------------------------------------------------------

export function triangleCountOf(geometry) {
  if (!geometry) return 0;
  if (geometry.index) return geometry.index.count / 3;
  return (geometry.attributes.position?.count ?? 0) / 3;
}

function disposeParts(parts) {
  for (const part of parts) part.geometry.dispose();
}

// 将多个非索引几何按矩阵合并为仅含 position 的 BufferGeometry（窗户/水母使用）。
function mergePositions(parts) {
  const positions = [];
  for (const part of parts) {
    const source = part.geometry.index ? part.geometry.toNonIndexed() : part.geometry;
    const matrix = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(...(part.rotation ?? [0, 0, 0])));
    matrix.compose(
      new THREE.Vector3(...(part.position ?? [0, 0, 0])),
      quaternion,
      new THREE.Vector3(...(part.scale ?? [1, 1, 1])),
    );
    const position = source.attributes.position;
    const v = new THREE.Vector3();
    for (let i = 0; i < position.count; i += 1) {
      v.fromBufferAttribute(position, i).applyMatrix4(matrix);
      positions.push(v.x, v.y, v.z);
    }
    if (source !== part.geometry) source.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  merged.computeBoundingSphere();
  merged.userData.triangles = triangleCountOf(merged);
  return merged;
}

export function createWindowGeometry(windows) {
  const parts = windows.map(window => {
    const plane = new THREE.PlaneGeometry(window.width, window.height);
    return { geometry: plane, position: [window.x, window.y, window.z], rotation: [0, window.angle, 0] };
  });
  const merged = mergePositions(parts);
  disposeParts(parts);
  return merged;
}

export function createGlowGeometry(glows) {
  const positions = [];
  const uvs = [];
  for (const spot of glows) {
    const plane = new THREE.PlaneGeometry(spot.radius * 2, spot.radius * 2);
    plane.rotateX(-Math.PI / 2);
    plane.translate(spot.x, spot.y, spot.z);
    const source = plane.index ? plane.toNonIndexed() : plane;
    const position = source.attributes.position;
    const uv = source.attributes.uv;
    for (let i = 0; i < position.count; i += 1) {
      positions.push(position.getX(i), position.getY(i), position.getZ(i));
      uvs.push(uv.getX(i), uv.getY(i));
    }
    if (source !== plane) source.dispose();
    plane.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  merged.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  merged.computeBoundingSphere();
  merged.userData.triangles = triangleCountOf(merged);
  return merged;
}

function createGlowTexture() {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = ((x + 0.5) / size) * 2 - 1;
      const dy = ((y + 0.5) / size) * 2 - 1;
      const r = Math.min(1, Math.hypot(dx, dy));
      const alpha = Math.round(Math.pow(1 - r, 1.6) * 255);
      const offset = (y * size + x) * 4;
      data[offset] = 255;
      data[offset + 1] = 255;
      data[offset + 2] = 255;
      data[offset + 3] = alpha;
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

export function createBulbGeometry() {
  const geometry = new THREE.OctahedronGeometry(0.065, 0);
  geometry.userData.triangles = triangleCountOf(geometry);
  return geometry;
}

export function createFireflyGeometry() {
  const geometry = new THREE.OctahedronGeometry(0.065, 0);
  geometry.userData.triangles = triangleCountOf(geometry);
  return geometry;
}

export function createJellyGeometry() {
  const parts = [];
  const bell = new THREE.SphereGeometry(0.3, 6, 4);
  parts.push({ geometry: bell, position: [0, 0.08, 0], scale: [1, 0.82, 1] });
  for (let i = 0; i < 5; i += 1) {
    const angle = (i / 5) * Math.PI * 2;
    const cone = new THREE.ConeGeometry(0.035, 0.4, 3, 1, true);
    parts.push({
      geometry: cone,
      position: [Math.cos(angle) * 0.15, -0.24, Math.sin(angle) * 0.15],
      rotation: [Math.PI, 0, 0],
    });
  }
  const merged = mergePositions(parts);
  disposeParts(parts);
  return merged;
}

export function createBulbMaterial() {
  return new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: BULB_MATERIAL_OPACITY,
    depthWrite: true,
  });
}

export function createWindowMaterial() {
  return new THREE.MeshBasicMaterial({
    color: WINDOW_COLOR,
    transparent: true,
    opacity: 1,
    // 窗户平面朝外；FrontSide 避免透明双面材质被 three 分两遍绘制（draw call/三角翻倍）。
    side: THREE.FrontSide,
    depthWrite: false,
  });
}

export function createGlowMaterial(texture) {
  return new THREE.MeshBasicMaterial({
    map: texture,
    color: GLOW_COLOR,
    transparent: true,
    opacity: GLOW_OPACITY,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
}

export function createFireflyMaterial(uTime) {
  const material = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 1,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  material.onBeforeCompile = shader => {
    shader.uniforms.uTime = uTime;
    const begin = '#include <begin_vertex>';
    const body = `${begin}
      float fireflyPhase = uTime * 2.3 + aFireflyPhase;
      vFireflyAlpha = 0.35 + 0.65 * (0.5 + 0.5 * sin(fireflyPhase));`;
    shader.vertexShader = `uniform float uTime;\nattribute float aFireflyPhase;\nvarying float vFireflyAlpha;\n${shader.vertexShader.replace(begin, body)}`;
    const color = '#include <color_fragment>';
    shader.fragmentShader = `varying float vFireflyAlpha;\n${shader.fragmentShader.replace(color, `${color}\n      diffuseColor.a *= vFireflyAlpha;`)}`;
  };
  material.customProgramCacheKey = () => 'atmosphere-firefly-v1';
  return material;
}

export function createJellyMaterial(uTime) {
  const material = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: JELLY_OPACITY_NIGHT,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    // 水母始终从外侧看；FrontSide 单遍绘制（主/水下各 +1 call，避免透明双面 ×2）。
    side: THREE.FrontSide,
  });
  material.onBeforeCompile = shader => {
    shader.uniforms.uTime = uTime;
    const begin = '#include <begin_vertex>';
    const body = `${begin}
      float jellyPulse = 0.5 + 0.5 * sin(uTime * 1.6 + aJellyPhase);
      float jellyBell = smoothstep(0.02, 0.25, position.y);
      transformed.xz *= 1.0 + 0.07 * jellyPulse * jellyBell;
      transformed.x += sin(uTime * 1.9 + aJellyPhase + position.y * 3.0) * 0.07 * clamp(-position.y / 0.4, 0.0, 1.0);`;
    shader.vertexShader = `uniform float uTime;\nattribute float aJellyPhase;\n${shader.vertexShader.replace(begin, body)}`;
  };
  material.customProgramCacheKey = () => 'atmosphere-jelly-glow-v1';
  return material;
}

// ---------------------------------------------------------------------------
// 运行期应用：把纯函数 state 写入已有灯光 / 水面 uniform / 雾 / 鱼材质
// ---------------------------------------------------------------------------

export function applyDayNightState({ scene, lights, water, fishSystem, state } = {}) {
  if (!state) throw new TypeError('applyDayNightState requires a day-night state');
  if (lights?.sun) {
    const direction = state.sunDirection;
    lights.sun.position.set(
      direction[0] * SUN_DISTANCE,
      direction[1] * SUN_DISTANCE,
      direction[2] * SUN_DISTANCE,
    );
    lights.sun.target.position.set(0, 0, 0);
    lights.sun.color.set(state.sunColor);
    lights.sun.intensity = state.sunIntensity;
  }
  if (lights?.fill) {
    lights.fill.color.set(state.fillColor);
    lights.fill.intensity = state.fillIntensity;
  }
  if (lights?.hemisphere) {
    lights.hemisphere.color.set(state.hemisphereSky);
    lights.hemisphere.groundColor.set(state.hemisphereGround);
    lights.hemisphere.intensity = state.hemisphereIntensity;
  }
  if (scene) {
    if (scene.background?.isColor) scene.background.set(state.background);
    else scene.background = new THREE.Color(state.background);
    if (scene.fog?.color) {
      scene.fog.color.set(state.fogColor);
      if ('density' in scene.fog) scene.fog.density = state.fogDensity;
    }
  }
  const uniforms = water?.material?.uniforms;
  if (uniforms) {
    if (uniforms.sunDirection) uniforms.sunDirection.value.fromArray(state.sunDirection);
    if (uniforms.skyColor) uniforms.skyColor.value.set(state.water.sky);
    if (uniforms.lagoonColor) uniforms.lagoonColor.value.set(state.water.lagoon);
    if (uniforms.shallowColor) uniforms.shallowColor.value.set(state.water.shallow);
    if (uniforms.deepColor) uniforms.deepColor.value.set(state.water.deep);
    if (uniforms.abyssColor) uniforms.abyssColor.value.set(state.water.abyss);
    if (uniforms.foamColor) uniforms.foamColor.value.set(state.water.foam);
    if (uniforms.highlightStrength) uniforms.highlightStrength.value = state.water.highlightStrength;
    if (uniforms.farWaveStrength) uniforms.farWaveStrength.value = state.farWaveStrength;
  }
  if (fishSystem?.setNightBoost) fishSystem.setNightBoost(state.fishNightBoost);
  return state;
}

// ---------------------------------------------------------------------------
// 系统
// ---------------------------------------------------------------------------

export function createAtmosphere({
  scene,
  world,
  water,
  lights,
  fishSystem = null,
  islands = ISLANDS,
  reefPlan = null,
  seed = NIGHT_SEED,
} = {}) {
  if (!world) throw new TypeError('createAtmosphere requires a world');
  const uTime = { value: 0 };
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();

  const bulbPlans = planStringLights({ islands, seed });
  const windowPlans = planHouseWindows({ islands });
  const windowCount = windowPlans.length;
  const jellyClearance = jellyReefClearance(reefPlan);
  const glowPlans = planGroundGlows({ islands });
  const fireflyPlans = planFireflies({ islands, seed });
  const jellyPlans = planJellyfish();

  // 1) 串灯：36–48 个暖黄色小灯泡，单个 InstancedMesh。
  const bulbGeometry = createBulbGeometry();
  const bulbMaterial = createBulbMaterial();
  const bulbMesh = new THREE.InstancedMesh(bulbGeometry, bulbMaterial, bulbPlans.length);
  bulbMesh.name = 'night-string-lights';
  bulbMesh.userData.aboveWater = true;
  bulbMesh.castShadow = false;
  bulbMesh.receiveShadow = false;
  bulbMesh.frustumCulled = false;
  bulbMesh.renderOrder = 2;
  bulbMesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
  bulbPlans.forEach((bulb, index) => {
    dummy.position.set(bulb.x, bulb.y, bulb.z);
    dummy.rotation.set(0, (index % 7) * 0.37, 0);
    dummy.scale.setScalar(bulb.scale);
    dummy.updateMatrix();
    bulbMesh.setMatrixAt(index, dummy.matrix);
    bulbMesh.setColorAt(index, color.set(bulb.color));
  });
  bulbMesh.instanceMatrix.needsUpdate = true;
  if (bulbMesh.instanceColor) bulbMesh.instanceColor.needsUpdate = true;
  world.add(bulbMesh);

  // 2) 房屋窗户：16 个暖黄色发光面合并为一个 Mesh。
  const windowGeometry = createWindowGeometry(windowPlans);
  const windowMaterial = createWindowMaterial();
  const windowMesh = new THREE.Mesh(windowGeometry, windowMaterial);
  windowMesh.name = 'night-house-windows';
  windowMesh.userData.aboveWater = true;
  windowMesh.castShadow = false;
  windowMesh.receiveShadow = false;
  windowMesh.frustumCulled = false;
  windowMesh.renderOrder = 2;
  world.add(windowMesh);

  // 3) 贴地暖光：3 个径向渐变光斑合并为一个 Mesh（单张程序化 DataTexture）。
  const glowTexture = createGlowTexture();
  const glowGeometry = createGlowGeometry(glowPlans);
  const glowMaterial = createGlowMaterial(glowTexture);
  const glowMesh = new THREE.Mesh(glowGeometry, glowMaterial);
  glowMesh.name = 'night-ground-glow';
  glowMesh.userData.aboveWater = true;
  glowMesh.castShadow = false;
  glowMesh.receiveShadow = false;
  glowMesh.frustumCulled = false;
  glowMesh.renderOrder = 3;
  world.add(glowMesh);

  // 4) 萤火虫：20–28 只，单个 InstancedMesh，每实例相位驱动闪烁。
  const fireflyGeometry = createFireflyGeometry();
  const fireflyPhases = new Float32Array(fireflyPlans.length);
  fireflyPlans.forEach((fly, index) => { fireflyPhases[index] = fly.phase; });
  const fireflyPhaseAttribute = new THREE.InstancedBufferAttribute(fireflyPhases, 1);
  fireflyGeometry.setAttribute('aFireflyPhase', fireflyPhaseAttribute);
  const fireflyMaterial = createFireflyMaterial(uTime);
  const fireflyMesh = new THREE.InstancedMesh(fireflyGeometry, fireflyMaterial, fireflyPlans.length);
  fireflyMesh.name = 'night-fireflies';
  fireflyMesh.userData.aboveWater = true;
  fireflyMesh.castShadow = false;
  fireflyMesh.receiveShadow = false;
  fireflyMesh.frustumCulled = false;
  fireflyMesh.renderOrder = 2;
  fireflyMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  fireflyPlans.forEach((fly, index) => {
    fireflyMesh.setColorAt(index, color.set(fly.color));
    fireflyMesh.setMatrixAt(index, new THREE.Matrix4());
  });
  if (fireflyMesh.instanceColor) fireflyMesh.instanceColor.needsUpdate = true;
  world.add(fireflyMesh);

  // 5) 水母：3–5 只，单个 InstancedMesh；不设 aboveWater（主 + 水下 Pass）。
  const jellyGeometry = createJellyGeometry();
  const jellyPhases = new Float32Array(jellyPlans.length);
  jellyPlans.forEach((jelly, index) => { jellyPhases[index] = jelly.phase; });
  const jellyPhaseAttribute = new THREE.InstancedBufferAttribute(jellyPhases, 1);
  jellyGeometry.setAttribute('aJellyPhase', jellyPhaseAttribute);
  const jellyMaterial = createJellyMaterial(uTime);
  const jellyMesh = new THREE.InstancedMesh(jellyGeometry, jellyMaterial, jellyPlans.length);
  jellyMesh.name = 'night-jellyfish';
  jellyMesh.castShadow = false;
  jellyMesh.receiveShadow = false;
  jellyMesh.frustumCulled = false;
  jellyMesh.renderOrder = 2;
  jellyMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  jellyPlans.forEach((jelly, index) => {
    jellyMesh.setColorAt(index, color.set(jelly.color));
    jellyMesh.setMatrixAt(index, new THREE.Matrix4());
  });
  if (jellyMesh.instanceColor) jellyMesh.instanceColor.needsUpdate = true;
  world.add(jellyMesh);

  let timeOfDay = DEFAULT_TIME_OF_DAY;
  let speed = DAY_NIGHT_SPEED_DEFAULT;
  let paused = false;
  let lastTime = 0;
  let lastDt = 0;
  let updateCount = 0;
  let disposed = false;
  let state = getDayNightState(timeOfDay);
  const latest = {
    fireflies: fireflyPlans.map(fly => ({ ...fly, x: fly.x, y: fly.baseY, z: fly.z, ground: fly.ground })),
    jellyfish: jellyPlans.map(jelly => ({ ...jelly, x: jelly.x, y: groundHeightAt(jelly.x, jelly.z, islands) + 0.85, z: jelly.z, ground: groundHeightAt(jelly.x, jelly.z, islands) })),
  };

  function applyState(next) {
    state = next;
    applyDayNightState({ scene, lights, water, fishSystem, state });
    // 串灯：夜间渐亮，白天隐藏。
    bulbMesh.visible = state.lightsOn > 0.02;
    bulbMaterial.opacity = BULB_MATERIAL_OPACITY * Math.min(1, 0.2 + 0.8 * state.lightsOn);
    // 窗户：夜间亮灯，白天隐藏。
    windowMesh.visible = state.lightsOn > 0.02;
    windowMaterial.opacity = Math.min(1, state.lightsOn);
    // 贴地暖光：只在夜间明显显示。
    glowMesh.visible = state.nightGlow > 0.03;
    glowMaterial.opacity = GLOW_OPACITY * state.nightGlow;
    // 萤火虫：只在夜间明显可见（强度 0 时隐藏）。
    fireflyMesh.visible = state.firefliesIntensity > 0.02;
    fireflyMaterial.opacity = FIREFLY_OPACITY * Math.min(1, state.firefliesIntensity + 0.1);
    // 水母：夜间更亮，白天保留很低的微光（始终可见）。
    jellyMaterial.opacity = JELLY_OPACITY_DAY + (JELLY_OPACITY_NIGHT - JELLY_OPACITY_DAY) * state.jellyfishIntensity;
    return state;
  }

  function updateDynamic(time) {
    const t = Number.isFinite(time) ? time : lastTime;
    // 萤火虫：草地表面上方轻微上下 + 缓慢漂浮；实例矩阵只在可见时更新。
    if (fireflyMesh.visible) {
      for (let i = 0; i < fireflyPlans.length; i += 1) {
        const fly = fireflyPlans[i];
        const x = fly.x + Math.sin(t * 0.45 + fly.phase) * 0.32 + Math.sin(t * 0.17 + fly.phase * 2) * 0.18;
        const z = fly.z + Math.cos(t * 0.37 + fly.phase) * 0.28;
        const y = fly.baseY + Math.sin(t * 0.8 + fly.bobPhase) * 0.26;
        dummy.position.set(x, y, z);
        dummy.rotation.set(0, fly.phase, 0);
        dummy.scale.setScalar(fly.scale);
        dummy.updateMatrix();
        fireflyMesh.setMatrixAt(i, dummy.matrix);
        const item = latest.fireflies[i];
        item.x = x; item.y = y; item.z = z; item.ground = groundHeightAt(x, z, islands);
      }
      fireflyMesh.instanceMatrix.needsUpdate = true;
    }
    // 水母：沿 0.55u 小轨道缓慢漂移；y 每帧按当前 x/z 的 groundHeightAt 重新查；整体保持水面以下。
    for (let i = 0; i < jellyPlans.length; i += 1) {
      const jelly = jellyPlans[i];
      const angle = t * 0.12 + jelly.phase;
      const x = jelly.x + Math.cos(angle) * jelly.orbitRadius;
      const z = jelly.z + Math.sin(angle) * jelly.orbitRadius;
      const ground = groundHeightAt(x, z, islands);
      const y = ground + 0.85 + Math.sin(t * 0.7 + jelly.phase) * 0.08;
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, angle, 0);
      dummy.scale.setScalar(jelly.scale);
      dummy.updateMatrix();
      jellyMesh.setMatrixAt(i, dummy.matrix);
      const item = latest.jellyfish[i];
      item.x = x; item.y = y; item.z = z; item.ground = ground;
      item.shore = shoreDistanceAt(x, z, islands);
      item.seabed = seabedHeightAt(x, z, islands);
    }
    jellyMesh.instanceMatrix.needsUpdate = true;
  }

  function update(time, dt) {
    if (disposed) return state;
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
    const safeTime = Number.isFinite(time) ? time : lastTime;
    if (!paused && safeDt > 0) timeOfDay = advanceDayNightTime(timeOfDay, safeDt, speed);
    lastTime = safeTime;
    lastDt = safeDt;
    uTime.value = safeTime;
    updateCount += 1;
    applyState(getDayNightState(timeOfDay));
    updateDynamic(safeTime);
    return state;
  }

  function setTimeOfDay(hours) {
    if (!Number.isFinite(hours)) return state;
    timeOfDay = normalizeTimeOfDay(hours);
    applyState(getDayNightState(timeOfDay));
    updateDynamic(lastTime);
    return state;
  }

  function setSpeed(nextSpeed) {
    if (!Number.isFinite(nextSpeed)) return speed;
    speed = Math.min(MAX_DAY_NIGHT_SPEED, Math.max(0, nextSpeed));
    return speed;
  }

  function setPaused(nextPaused) {
    paused = Boolean(nextPaused);
    return paused;
  }

  function getTimeOfDay() {
    return timeOfDay;
  }

  function getDayNightStateNow() {
    return state;
  }

  function getStats() {
    const triangles = {
      bulbs: triangleCountOf(bulbGeometry) * bulbMesh.count,
      windows: triangleCountOf(windowGeometry),
      glow: triangleCountOf(glowGeometry),
      fireflies: triangleCountOf(fireflyGeometry) * fireflyMesh.count,
      jellyfish: triangleCountOf(jellyGeometry) * jellyMesh.count,
    };
    triangles.total = triangles.bulbs + triangles.windows + triangles.glow + triangles.fireflies + triangles.jellyfish;
    let pointLights = 0;
    let lightsCount = 0;
    scene?.traverse?.(object => {
      if (object.isLight) lightsCount += 1;
      if (object.isPointLight) pointLights += 1;
    });
    return {
      seed,
      bulbCount: bulbMesh.count,
      bulbMeshCount: 1,
      glowSpotCount: glowPlans.length,
      glowMeshCount: 1,
      windowCount,
      windowMeshCount: 1,
      fireflyCount: fireflyMesh.count,
      fireflyMeshCount: 1,
      jellyfishCount: jellyMesh.count,
      jellyfishMeshCount: 1,
      meshCount: 5,
      aboveWater: {
        bulbs: bulbMesh.userData.aboveWater === true,
        glow: glowMesh.userData.aboveWater === true,
        windows: windowMesh.userData.aboveWater === true,
        fireflies: fireflyMesh.userData.aboveWater === true,
        jellyfish: jellyMesh.userData.aboveWater === true,
      },
      visible: {
        bulbs: bulbMesh.visible,
        glow: glowMesh.visible,
        windows: windowMesh.visible,
        fireflies: fireflyMesh.visible,
        jellyfish: jellyMesh.visible,
      },
      triangles,
      drawCalls: 5,
      jellyReefClearance: jellyClearance,
      lightsCount,
      pointLightCount: pointLights,
      timeOfDay,
      phase: state.phase,
      lightsOn: state.lightsOn,
      nightGlow: state.nightGlow,
      firefliesIntensity: state.firefliesIntensity,
      jellyfishIntensity: state.jellyfishIntensity,
      fishNightBoost: state.fishNightBoost,
      farWaveStrength: state.farWaveStrength,
      sunDirection: state.sunDirection,
      paused,
      speed,
      lastTime,
      lastDt,
      updateCount,
      updated: updateCount > 0,
      disposed,
    };
  }

  function getState() {
    return {
      timeOfDay,
      phase: state.phase,
      sunDirection: state.sunDirection,
      sunAzimuth: state.sunAzimuth,
      sunElevation: state.sunElevation,
      sunColor: state.sunColor,
      sunIntensity: state.sunIntensity,
      lightsOn: state.lightsOn,
      nightGlow: state.nightGlow,
      firefliesIntensity: state.firefliesIntensity,
      jellyfishIntensity: state.jellyfishIntensity,
      fishNightBoost: state.fishNightBoost,
      farWaveStrength: state.farWaveStrength,
      bulbs: bulbPlans.map(bulb => ({ ...bulb })),
      windows: windowPlans.map(window => ({ ...window })),
      glowSpots: glowPlans.map(spot => ({ ...spot })),
      fireflies: latest.fireflies.map(fly => ({ ...fly })),
      jellyfish: latest.jellyfish.map(jelly => ({ ...jelly })),
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const mesh of [bulbMesh, windowMesh, glowMesh, fireflyMesh, jellyMesh]) {
      world.remove(mesh);
    }
    bulbGeometry.dispose();
    bulbMaterial.dispose();
    windowGeometry.dispose();
    windowMaterial.dispose();
    glowGeometry.dispose();
    glowMaterial.dispose();
    glowTexture.dispose();
    fireflyGeometry.dispose();
    fireflyMaterial.dispose();
    jellyGeometry.dispose();
    jellyMaterial.dispose();
  }

  applyState(getDayNightState(timeOfDay));
  updateDynamic(0);

  return {
    update,
    setTimeOfDay,
    setSpeed,
    setPaused,
    getTimeOfDay,
    getDayNightState: getDayNightStateNow,
    getStats,
    getState,
    dispose,
    meshes: { bulbs: bulbMesh, windows: windowMesh, glow: glowMesh, fireflies: fireflyMesh, jellyfish: jellyMesh },
    materials: { bulbs: bulbMaterial, windows: windowMaterial, glow: glowMaterial, fireflies: fireflyMaterial, jellyfish: jellyMaterial },
    uTime,
    sunDistance: SUN_DISTANCE,
  };
}
