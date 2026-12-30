import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  createFish,
  stepFish,
  fishReactionDelay,
  fishHoldDuration,
  fishRegroupDuration,
} from './boids.js';
import { groundHeightAt } from './island-terrain.js';
import { seabedHeightAt, shoreDistanceAt } from './seabed-field.js';
import { SPLASH_GROUP_COOLDOWN } from './splash-particles.js';
import { OFFSHORE_SCHOOLS, offshoreFishCount } from './offshore-config.js';

export const FISH_SCHOOL_CENTERS = [[-39, 32], [-4, 11], [5, 8], [10, -7], [-14, -11], [36, 7]];
// 两个原型：银白流线型（深水两群）与彩色圆润型（其余四群）。
// 原六个物种 GLB 与 scripts/create_fish_glb.py 保留为回退方案。
export const FISH_PROTOTYPES = Object.freeze([
  { key: 'silver-streamline', file: '/models/fish/prototype-silver-streamline.glb', schools: [0, 4], tinted: false },
  { key: 'colorful-round', file: '/models/fish/prototype-colorful-round.glb', schools: [1, 2, 3, 5], tinted: true },
]);
export const SCHOOL_COLORS = Object.freeze([0x2088c9, 0xf2ad2f, 0xec587b, 0x283780, 0x28b78f, 0xef5d2c]);
// 银白鱼群的主色（近白微冷），个体只在很小的冷暖/明暗范围内浮动。
export const SILVER_COLOR = 0xf7fafc;
const SILVER_SCHOOLS = FISH_PROTOTYPES[0].schools;
const COLOR_VARIATION = Object.freeze({
  colorful: { hue: 0.02, saturation: 0.05, lightness: 0.05 },
  silver: { hue: 0.008, saturation: 0.01, lightness: 0.025 },
});
const instanceDummy = new THREE.Object3D();

function seededUnit(seed, salt) {
  const value = Math.sin(seed * 12.9898 + salt * 78.233) * 43758.5453;
  return value - Math.floor(value);
}

function colorSchoolId(schoolId) {
  return OFFSHORE_SCHOOLS.find(school => school.id === schoolId)?.colorSchoolId ?? schoolId;
}

function isSilverSchool(schoolId) {
  return SILVER_SCHOOLS.includes(colorSchoolId(schoolId));
}

function baseColorForSchool(schoolId) {
  return isSilverSchool(schoolId) ? SILVER_COLOR : SCHOOL_COLORS[colorSchoolId(schoolId)];
}

// 确定性个体颜色：同群保持主色，每条鱼在色相/饱和度/明度上有小幅且可复现的偏移。
export function fishInstanceColor(schoolId, seed) {
  const color = new THREE.Color(baseColorForSchool(schoolId));
  const hsl = { h: 0, s: 0, l: 0 };
  color.getHSL(hsl, THREE.SRGBColorSpace);
  const variation = isSilverSchool(schoolId) ? COLOR_VARIATION.silver : COLOR_VARIATION.colorful;
  const hue = hsl.h + (seededUnit(seed, 11) - 0.5) * 2 * variation.hue;
  const saturation = THREE.MathUtils.clamp(hsl.s + (seededUnit(seed, 23) - 0.5) * 2 * variation.saturation, 0, 1);
  const lightness = THREE.MathUtils.clamp(hsl.l + (seededUnit(seed, 37) - 0.5) * 2 * variation.lightness, 0, 1);
  color.setHSL(((hue % 1) + 1) % 1, saturation, lightness, THREE.SRGBColorSpace);
  return color;
}

// getState().fish 的统计口径：保留旧字段，新增 pending（警觉错峰中）。
export function summarizeFishStats(units) {
  let animated = 0;
  let instanced = 0;
  let fleeing = 0;
  let recovering = 0;
  let pending = 0;
  let clipCount = 0;
  for (const fish of units) {
    if (fish.object) animated += 1;
    if (fish.instance) instanced += 1;
    if (fish.state === 'flee') fleeing += 1;
    if (fish.state === 'recover' || fish.state === 'regroup') recovering += 1;
    if (fish.state === 'alert') pending += 1;
    if (fish.mixer) clipCount += 1;
  }
  return { total: units.length, animated, instanced, fleeing, recovering, pending, clipCount };
}

// 每个原型的实例数：按群共享一个 InstancedMesh，总数由质量档的 fishPerSchool 决定。
export function planFishInstances(quality, { offshore = false } = {}) {
  return FISH_PROTOTYPES.map(prototype => {
    const extra = offshore ? OFFSHORE_SCHOOLS.filter(school => school.prototypeKey === prototype.key) : [];
    return {
      key: prototype.key,
      schools: [...prototype.schools, ...extra.map(school => school.id)],
      count: prototype.schools.length * quality.fishPerSchool + extra.length * offshoreFishCount(quality),
    };
  });
}

// 共享 uTime 的顶点着色器尾摆：尾端摆幅大、头部不动，零 JS 成本、零 Mixer。
// 无光照 MeshBasic 材质：A/B 验证过 Standard/Lambert 在水色路径下会把鱼压暗、去饱和；
// Basic 保留 vertexColors、DoubleSide、雾与默认 tone mapping，不引入自发光。
export function createFishPrototypeMaterial(uTime = { value: 0 }, nightBoost = { value: 0 }) {
  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
  });
  material.onBeforeCompile = shader => {
    shader.uniforms.uTime = uTime;
    shader.uniforms.uNightBoost = nightBoost;
    const begin = '#include <begin_vertex>';
    const sway = `${begin}
      #ifdef USE_INSTANCING
        vec3 fishOrigin = instanceMatrix[3].xyz;
      #else
        vec3 fishOrigin = vec3(0.0);
      #endif
      float fishPhase = fishOrigin.x * 1.7 + fishOrigin.z * 1.3;
      float fishTailWeight = 1.0 - smoothstep(-0.62, 0.15, position.z);
      transformed.x += sin(uTime * 5.2 + fishPhase + position.z * 2.4) * 0.13 * fishTailWeight;`;
    shader.vertexShader = `uniform float uTime;\n${shader.vertexShader.replace(begin, sway)}`;
    // R5a：夜间只有共享 uniform 的轻微提亮（默认 0；上限由调用方钳制），仍是 MeshBasic、无自发光。
    const color = '#include <color_fragment>';
    if (typeof shader.fragmentShader === 'string') {
      shader.fragmentShader = `uniform float uNightBoost;\n${shader.fragmentShader.replace(color, `${color}\n      diffuseColor.rgb *= 1.0 + uNightBoost * 0.45;`)}`;
    }
  };
  material.customProgramCacheKey = () => 'fish-tail-sway';
  return material;
}

function makeFallbackFish(color, scale = 1) {
  const group = new THREE.Group();
  const body = new THREE.Mesh(new THREE.SphereGeometry(.42, 8, 5), new THREE.MeshStandardMaterial({ color, flatShading: true }));
  body.scale.set(.62, .65, 1.65);
  group.add(body);
  const tail = new THREE.Mesh(new THREE.ConeGeometry(.28, .7, 3), new THREE.MeshStandardMaterial({ color, flatShading: true }));
  tail.rotation.x = -Math.PI / 2;
  tail.position.z = -.66;
  group.add(tail);
  group.scale.setScalar(scale);
  return group;
}

async function loadFishPrototypes() {
  // Node 测试环境没有页面 URL，相对 GLB 路径无法 fetch：直接走几何兜底。
  // （FileLoader 在同步 throw 后会把 loading[url] 留在内部表里，重复调用会挂起。）
  if (typeof location === 'undefined') return FISH_PROTOTYPES.map(() => null);
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
  const loader = new GLTFLoader();
  return Promise.all(FISH_PROTOTYPES.map(prototype => new Promise(resolve => {
    try {
      loader.load(prototype.file, gltf => resolve({ key: prototype.key, scene: gltf.scene }), undefined, () => resolve(null));
    } catch {
      // Node 测试环境没有可用的相对 URL / fetch 时，加载失败落到几何兜底。
      resolve(null);
    }
  })));
}

function makeInstancedGeometry(source) {
  if (!source) return null;
  source.scene.updateMatrixWorld(true);
  const parts = [];
  source.scene.traverse(object => {
    if (!object.isMesh) return;
    const geometry = object.geometry.clone();
    geometry.applyMatrix4(object.matrixWorld);
    if (geometry.index) {
      const nonIndexed = geometry.toNonIndexed();
      geometry.dispose();
      parts.push(nonIndexed);
    } else {
      parts.push(geometry);
    }
  });
  if (!parts.length) return null;
  const merged = mergeGeometries(parts, false);
  for (const part of parts) part.dispose();
  return merged;
}

function ensureVertexColors(geometry) {
  if (geometry.attributes.color) return geometry;
  const count = geometry.attributes.position.count;
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 3).fill(1), 3));
  return geometry;
}

// 赶鱼时锚点向鱼群实时中心靠近的速度：每步 min(1, 1.5 × dt)。
export const HERD_ANCHOR_FOLLOW_RATE = 1.5;
// 放弃 / 成功后锚点平滑返回原位的速度。
export const HERD_ANCHOR_RETURN_RATE = 1.0;
// 鱼与海床的最小净空：鱼群进入浅湾时不会钻到海床/沙面以下（浅湾需要能看见鱼）。
export const FISH_SEABED_CLEARANCE = 0.35;
// R5-P：最终硬约束。鱼必须处于有效水域，并同时高于海床净空、低于水面。
export const FISH_HARD_BOUNDS = 98;
export const FISH_MIN_WATER_GROUND_Y = -0.45 - FISH_SEABED_CLEARANCE;

function legalFishGroundAt(x, z, islands, bounds) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
  if (Math.abs(x) > bounds || Math.abs(z) > bounds) return false;
  const ground = groundHeightAt(x, z, islands);
  return ground <= FISH_MIN_WATER_GROUND_Y + 1e-9 ? ground : false;
}

function isLegalFishPoint(x, z, islands, bounds) {
  if (legalFishGroundAt(x, z, islands, bounds) === false) return false;
  // 只有在正常步进已经非法、进入修复搜索时才额外校验岸线距离。
  return shoreDistanceAt(x, z, islands) >= 0.5;
}

function findSafeFishPoint(x, z, islands, bounds) {
  const startX = Math.max(-bounds, Math.min(bounds, Number.isFinite(x) ? x : 0));
  const startZ = Math.max(-bounds, Math.min(bounds, Number.isFinite(z) ? z : 0));
  if (isLegalFishPoint(startX, startZ, islands, bounds)) return { x: startX, z: startZ };
  for (let radius = 0.5; radius <= 100; radius += 0.5) {
    for (let i = 0; i < 24; i += 1) {
      const angle = (i / 24) * Math.PI * 2;
      const px = Math.max(-bounds, Math.min(bounds, startX + Math.cos(angle) * radius));
      const pz = Math.max(-bounds, Math.min(bounds, startZ + Math.sin(angle) * radius));
      if (isLegalFishPoint(px, pz, islands, bounds)) return { x: px, z: pz };
    }
  }
  return { x: startX, z: startZ };
}

// 确定性位置修正：优先沿原方向做轴滑动，其次回退到上一步合法位置；若上一步本身不合法
// （例如外部把鱼放进岛内），则向外搜索最近的合法水域。最后统一钳制 y 的上下界。
export function constrainFishToWater(fish, islands = [], previous = null) {
  const bounds = fish.bounds ?? FISH_HARD_BOUNDS;
  const hasPrevious = previous && Number.isFinite(previous.x) && Number.isFinite(previous.z);
  const prevX = hasPrevious ? previous.x : fish.x;
  const prevZ = hasPrevious ? previous.z : fish.z;
  let x = Number.isFinite(fish.x) ? fish.x : prevX;
  let z = Number.isFinite(fish.z) ? fish.z : prevZ;
  let repaired = false;
  let ground = legalFishGroundAt(x, z, islands, bounds);
  if (ground === false) {
    repaired = true;
    const clampedX = Math.max(-bounds, Math.min(bounds, x));
    const clampedZ = Math.max(-bounds, Math.min(bounds, z));
    if (legalFishGroundAt(clampedX, z, islands, bounds) !== false) {
      x = clampedX;
    } else if (legalFishGroundAt(x, clampedZ, islands, bounds) !== false) {
      z = clampedZ;
    } else if (legalFishGroundAt(clampedX, prevZ, islands, bounds) !== false) {
      x = clampedX;
      z = prevZ;
    } else if (legalFishGroundAt(prevX, clampedZ, islands, bounds) !== false) {
      x = prevX;
      z = clampedZ;
    } else if (legalFishGroundAt(prevX, prevZ, islands, bounds) !== false) {
      x = prevX;
      z = prevZ;
    } else {
      const safe = findSafeFishPoint(clampedX, clampedZ, islands, bounds);
      x = safe.x;
      z = safe.z;
    }
  }
  fish.x = x;
  fish.z = z;
  if (repaired) {
    if (Number.isFinite(fish.vx)) fish.vx *= 0.25;
    if (Number.isFinite(fish.vz)) fish.vz *= 0.25;
  }
  if (ground === false) ground = legalFishGroundAt(x, z, islands, bounds);
  if (ground === false) ground = groundHeightAt(x, z, islands);
  const floor = Math.min(-0.45, ground + FISH_SEABED_CLEARANCE);
  let y = Number.isFinite(fish.y) ? fish.y : floor;
  if (y < floor) {
    y = floor;
    if (Number.isFinite(fish.vy) && fish.vy < 0) fish.vy = 0;
  } else if (y > -0.45) {
    y = -0.45;
    if (Number.isFinite(fish.vy) && fish.vy > 0) fish.vy = 0;
  }
  fish.y = y;
  return fish;
}

// 浏览器证据/审查用：逐鱼审计真实逻辑位置与渲染位置，任何陆地、海床穿透、超界或浮出水面都计数。
export function auditFishWater(units = [], islands = []) {
  let minClearance = Infinity;
  let minShore = Infinity;
  let maxGround = -Infinity;
  const violations = [];
  const stateCounts = {};
  for (const fish of units ?? []) {
    if (!fish) continue;
    if (!Number.isFinite(fish.x) || !Number.isFinite(fish.z) || !Number.isFinite(fish.y)) {
      if (fish.state) stateCounts[fish.state] = (stateCounts[fish.state] ?? 0) + 1;
      violations.push({
        schoolId: fish.schoolId, seed: fish.seed, state: fish.state, x: fish.x, y: fish.y, z: fish.z,
        ground: null, shore: null, reasons: ['non-finite'],
      });
      continue;
    }
    const ground = Math.max(groundHeightAt(fish.x, fish.z, islands), seabedHeightAt(fish.x, fish.z, islands));
    const shore = shoreDistanceAt(fish.x, fish.z, islands);
    const clearance = fish.y - ground;
    const display = fishDisplayY(fish, islands);
    const reasons = [];
    const bounds = fish.bounds ?? FISH_HARD_BOUNDS;
    if (Math.abs(fish.x) > bounds || Math.abs(fish.z) > bounds) reasons.push('world-bounds');
    if (ground > FISH_MIN_WATER_GROUND_Y + 1e-6) reasons.push('land-or-too-shallow');
    if (clearance < FISH_SEABED_CLEARANCE - 1e-6) reasons.push('seabed-penetration');
    if (fish.y > -0.45 + 1e-6) reasons.push('above-water');
    if (Math.abs(display - fish.y) > 1e-9) reasons.push('display-mismatch');
    if (reasons.length) {
      violations.push({
        schoolId: fish.schoolId, seed: fish.seed, state: fish.state, x: fish.x, y: fish.y, z: fish.z,
        ground, shore, reasons,
      });
    }
    if (Number.isFinite(clearance)) minClearance = Math.min(minClearance, clearance);
    if (Number.isFinite(shore)) minShore = Math.min(minShore, shore);
    if (Number.isFinite(ground)) maxGround = Math.max(maxGround, ground);
    if (fish.state) stateCounts[fish.state] = (stateCounts[fish.state] ?? 0) + 1;
  }
  const round = value => (Number.isFinite(value) ? Math.round(value * 1e4) / 1e4 : null);
  return {
    total: units?.length ?? 0,
    violations: violations.length,
    violationSamples: violations.slice(0, 12),
    minClearance: round(minClearance),
    minShore: round(minShore),
    maxGround: round(maxGround),
    stateCounts,
  };
}

// 兼容旧调用：硬约束后的逻辑 y 已高于海床净空，因此这里返回的渲染高度与 fish.y 一致。
export function fishDisplayY(fish, islands = []) {
  const floor = Math.min(-0.45, groundHeightAt(fish.x, fish.z, islands) + FISH_SEABED_CLEARANCE);
  return fish.y < floor ? floor : fish.y;
}

function spawnFish(school, seed, rng, islands, localCenters = FISH_SCHOOL_CENTERS) {
  const offshoreSchool = OFFSHORE_SCHOOLS.find(item => item.id === school);
  const [cx, cz] = localCenters[school] ?? [offshoreSchool.x, offshoreSchool.z];
  const fish = createFish({
    x: cx + (rng() - .5) * 8,
    y: -0.62 - rng() * 0.7,
    z: cz + (rng() - .5) * 6,
    homeX: cx + (rng() - .5) * 2.5,
    homeZ: cz + (rng() - .5) * 2.5,
    seed,
  });
  fish.schoolId = school;
  fish.anchorOffsetX = fish.homeX - cx;
  fish.anchorOffsetZ = fish.homeZ - cz;
  if (offshoreSchool) fish.bounds = offshoreSchool.bounds;
  else if (localCenters !== FISH_SCHOOL_CENTERS) fish.bounds = 160;
  constrainFishToWater(fish, islands);
  return fish;
}

export async function createFishSystem({ world, quality, obstacles = [], rng = Math.random, islands = [], onSplash = null, offshore = false, localCenters = FISH_SCHOOL_CENTERS }) {
  const loaded = await loadFishPrototypes();
  const uTime = { value: 0 };
  const nightBoosts = [];
  const units = [];
  const allUnits = [];
  const instancers = [];
  const centers = [...localCenters, ...(offshore ? OFFSHORE_SCHOOLS.map(({ x, z }) => [x, z]) : [])];
  const schoolGroups = centers.map(() => []);
  const plan = planFishInstances(quality, { offshore });
  let offshoreEnabled = false;
  let seineFish = null;
  let seineSchoolId = 0;
  // 可变锚点：初值即 FISH_SCHOOL_CENTERS（原常量不改）；每条鱼记录相对锚点的 home 偏移。
  const baseAnchors = centers.map(([x, z]) => ({ x, z }));
  const anchors = baseAnchors.map(anchor => ({ ...anchor }));
  const anchorHolds = baseAnchors.map(() => 0);
  // 惊散水花：按群聚合（每条鱼 state 从非 flee → flee 计一次“新惊散”），群级时钟与冷却。
  const splashState = baseAnchors.map(() => ({ lastTime: -Infinity, bursts: 0 }));
  let systemClock = 0;
  let herdSchoolId = null;
  let eventAnchor = null;
  let ecoActivity = 1;
  let ecoAlert = 1;
  let neutralSchoolId = null;

  function setEcoRules({ activity, alert, neutralSchoolId: neutral } = {}) {
    ecoActivity = Number.isFinite(activity) && activity > 0 ? activity : 1;
    ecoAlert = Number.isFinite(alert) && alert > 0 ? alert : 1;
    neutralSchoolId = Number.isInteger(neutral) && neutral >= 0 && neutral < FISH_SCHOOL_CENTERS.length ? neutral : null;
  }

  function getEcoRules() {
    return { activity: ecoActivity, alert: ecoAlert, neutralSchoolId };
  }

  FISH_PROTOTYPES.forEach((prototype, index) => {
    const source = loaded[index];
    let geometry = source ? makeInstancedGeometry(source) : null;
    if (!geometry) geometry = makeInstancedGeometry({ scene: makeFallbackFish(0xffffff) });
    ensureVertexColors(geometry);
    const nightBoost = { value: 0 };
    nightBoosts.push(nightBoost);
    const material = createFishPrototypeMaterial(uTime, nightBoost);
    const count = plan[index].count;
    const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, count));
    mesh.name = `fish-${prototype.key}`;
    mesh.count = prototype.schools.length * quality.fishPerSchool;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    world.add(mesh);
    instancers.push({ key: prototype.key, mesh, nextIndex: 0 });
  });

  function writeFishInstance(fish, slot = fish) {
    const speed = Math.hypot(fish.vx, fish.vz);
    const angle = speed > .05 ? Math.atan2(fish.vx, fish.vz) : 0;
    const scale = fish.state === 'flee' ? 1.1 : 1;
    instanceDummy.position.set(fish.x, fish.y, fish.z);
    instanceDummy.rotation.set(0, angle, 0);
    instanceDummy.scale.setScalar(fish.retained ? 0 : scale * 1.05);
    instanceDummy.updateMatrix();
    slot.instance.mesh.setMatrixAt(slot.instanceIndex, instanceDummy.matrix);
  }

  function writeSeineFish(id = seineSchoolId, samples = seineFish) {
    const slots = schoolGroups[id];
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      writeFishInstance(samples?.[i] ?? slot, slot);
    }
    slots[0].instance.mesh.instanceMatrix.needsUpdate = true;
  }

  function setSeineFish(samples, id = seineSchoolId) {
    if (samples === null && seineFish === null) return;
    if (samples !== null && (samples.length !== 15 || !Number.isInteger(id) || id < 0 || id >= localCenters.length)) {
      throw new RangeError('围网试场需要有效鱼群和 15 个样本');
    }
    if (seineFish && (samples === null || id !== seineSchoolId)) writeSeineFish(seineSchoolId, null);
    seineFish = samples;
    if (samples) {
      seineSchoolId = id;
      writeSeineFish();
    }
  }

  for (let school = 0; school < centers.length; school += 1) {
    const prototypeIndex = plan.findIndex(prototype => prototype.schools.includes(school));
    const instancer = instancers[prototypeIndex];
    const count = school < FISH_SCHOOL_CENTERS.length ? quality.fishPerSchool : offshoreFishCount(quality);
    for (let i = 0; i < count; i += 1) {
      const instanceIndex = instancer.nextIndex;
      instancer.nextIndex += 1;
      const fish = spawnFish(school, school * 100 + i + 1, rng, islands, localCenters);
      fish.instance = instancer;
      fish.instanceIndex = instanceIndex;
      instancer.mesh.setColorAt(instanceIndex, fishInstanceColor(school, fish.seed));
      fish.reactionDelay = fishReactionDelay(fish.seed);
      fish.holdDuration = fishHoldDuration(fish.seed);
      fish.regroupDuration = fishRegroupDuration(fish.seed);
      // 快照前先写入逻辑坐标，避免首帧和复位时所有实例堆在原点。
      writeFishInstance(fish);
      allUnits.push(fish);
      if (school < FISH_SCHOOL_CENTERS.length) units.push(fish);
      schoolGroups[school].push(fish);
    }
  }

  // R6-A：创建完成（已过初始水域约束）后的完整快照；reset() 用它恢复 90 条鱼的逻辑与渲染状态。
  const unitKeys = Object.freeze([
    'x', 'y', 'z', 'vx', 'vy', 'vz', 'homeX', 'homeZ', 'anchorOffsetX', 'anchorOffsetZ', 'state', 'panic', 'age',
    'recoverTime', 'schoolId', 'alertTime', 'fleeHold', 'regroupTime',
    'seed', 'phase', 'bounds', 'reactionDelay', 'holdDuration', 'regroupDuration',
  ]);
  const initialUnits = allUnits.map(fish => {
    const snapshot = { instanceIndex: fish.instanceIndex };
    for (const key of unitKeys) if (Object.hasOwn(fish, key)) snapshot[key] = fish[key];
    return snapshot;
  });
  const initialMatrices = allUnits.map(fish => {
    const matrix = new THREE.Matrix4();
    fish.instance.mesh.getMatrixAt(fish.instanceIndex, matrix);
    return matrix.clone();
  });
  const initialAnchors = baseAnchors.map(anchor => ({ x: anchor.x, z: anchor.z }));

  function setOffshoreEnabled(enabled) {
    offshoreEnabled = offshore && enabled === true;
    units.length = 0;
    for (const fish of allUnits) {
      if (offshoreEnabled || fish.schoolId < FISH_SCHOOL_CENTERS.length) units.push(fish);
    }
    instancers.forEach((instancer, index) => {
      instancer.mesh.count = offshoreEnabled ? plan[index].count : FISH_PROTOTYPES[index].schools.length * quality.fishPerSchool;
    });
    return offshoreEnabled;
  }

  const silverBoost = nightBoosts[FISH_PROTOTYPES.findIndex(prototype => prototype.key === 'silver-streamline')];
  function setNightBoost(value) {
    const safe = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
    if (silverBoost) silverBoost.value = safe;
    return safe;
  }
  for (const instancer of instancers) {
    if (instancer.mesh.instanceColor) instancer.mesh.instanceColor.needsUpdate = true;
  }

  function update(dt, boat, time, sampleSeine) {
    uTime.value = Number.isFinite(time) ? time : uTime.value + dt;
    const boatThreat = { x: boat.x, y: 0, z: boat.z, heading: boat.heading };
    const threatRadius = 4.6 + Math.min(Math.abs(boat.speed) * .35, 3);
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
    systemClock += safeDt;
    // 每群实时中心（推进锚点前先取鱼群当前均值）。
    const centers = schoolGroups.map(schoolFish => {
      let x = 0;
      let z = 0;
      for (const fish of schoolFish) {
        x += fish.x;
        z += fish.z;
      }
      return { x: x / Math.max(1, schoolFish.length), z: z / Math.max(1, schoolFish.length) };
    });
    for (let school = 0; school < anchors.length; school += 1) {
      if (!offshoreEnabled && school >= FISH_SCHOOL_CENTERS.length) continue;
      const anchor = anchors[school];
      const base = baseAnchors[school];
      if (anchorHolds[school] > 0) {
        // 成功后停在浅湾：保持锚点不动，等待保持期结束
        anchorHolds[school] = Math.max(0, anchorHolds[school] - safeDt);
      } else if (herdSchoolId === school) {
        // 赶鱼中：只有群内有鱼在 flee 时才把锚点拉向鱼群实时中心
        if (schoolGroups[school].some(fish => fish.state === 'flee')) {
          const k = Math.min(1, HERD_ANCHOR_FOLLOW_RATE * safeDt);
          anchor.x += (centers[school].x - anchor.x) * k;
          anchor.z += (centers[school].z - anchor.z) * k;
        }
      } else if (eventAnchor?.schoolId === school) {
        const k = Math.min(1, HERD_ANCHOR_FOLLOW_RATE * safeDt);
        anchor.x += (eventAnchor.x - anchor.x) * k;
        anchor.z += (eventAnchor.z - anchor.z) * k;
      } else if (Math.hypot(anchor.x - base.x, anchor.z - base.z) > 1e-4) {
        // 未开启赶鱼（含放弃 / 保持期结束）：锚点平滑返回原位
        const k = Math.min(1, HERD_ANCHOR_RETURN_RATE * safeDt);
        anchor.x += (base.x - anchor.x) * k;
        anchor.z += (base.z - anchor.z) * k;
        if (Math.hypot(anchor.x - base.x, anchor.z - base.z) < 0.02) {
          anchor.x = base.x;
          anchor.z = base.z;
        }
      }
    }
    // 惊散水花检测：记录推进前各群 flee 数，以及本步从非 flee 真正进入 flee 的鱼数。
    const fleeBefore = schoolGroups.map(schoolFish => {
      let count = 0;
      for (const fish of schoolFish) if (fish.state === 'flee') count += 1;
      return count;
    });
    const newlyFlee = schoolGroups.map(() => 0);
    for (const fish of units) {
      if (seineFish && fish.schoolId === seineSchoolId) continue;
      const anchor = anchors[fish.schoolId];
      // 每条鱼的家 = 当前锚点 + 相对偏移；群心 = 当前锚点
      fish.homeX = anchor.x + fish.anchorOffsetX;
      fish.homeZ = anchor.z + fish.anchorOffsetZ;
      const center = anchor;
      const neighbors = schoolGroups[fish.schoolId];
      const stateBefore = fish.state;
      const previousX = fish.x;
      const previousZ = fish.z;
      const offshoreSchool = fish.schoolId >= FISH_SCHOOL_CENTERS.length;
      stepFish(fish, {
        dt,
        boat: boatThreat,
        threatRadius: threatRadius * (offshoreSchool || fish.schoolId === neutralSchoolId ? 1 : ecoAlert),
        activity: offshoreSchool || fish.schoolId === neutralSchoolId ? 1 : ecoActivity,
        schoolCenter: { x: center.x, y: -1.2, z: center.z },
        bounds: { x: fish.bounds ?? FISH_HARD_BOUNDS, z: fish.bounds ?? FISH_HARD_BOUNDS },
        neighbors,
        obstacles,
        reactionDelay: fish.reactionDelay,
        holdDuration: fish.holdDuration,
        regroupDuration: fish.regroupDuration,
        lateralSpread: 1,
      });
      constrainFishToWater(fish, islands, { x: previousX, z: previousZ });
      if (stateBefore !== 'flee' && fish.state === 'flee') newlyFlee[fish.schoolId] += 1;
      // R5-P：硬约束已保证逻辑坐标在有效水域、海床净空之上；渲染直接使用同一逻辑位置。
      writeFishInstance(fish);
    }
    // 群级聚合：一群在一次连续惊散（此前没有鱼在 flee）且冷却已过时只发一次；错峰进入 flee 的鱼不再重复触发。
    for (let school = 0; school < schoolGroups.length; school += 1) {
      if (newlyFlee[school] <= 0 || fleeBefore[school] > 0) continue;
      const state = splashState[school];
      if (systemClock - state.lastTime < SPLASH_GROUP_COOLDOWN - 1e-9) continue;
      state.lastTime = systemClock;
      state.bursts += 1;
      const group = schoolGroups[school];
      let sumX = 0;
      let sumZ = 0;
      for (const fish of group) {
        sumX += fish.x;
        sumZ += fish.z;
      }
      const count = Math.max(1, group.length);
      if (typeof onSplash === 'function') {
        onSplash({
          schoolId: school,
          x: sumX / count,
          z: sumZ / count,
          time: systemClock,
          newlyFlee: newlyFlee[school],
          bursts: state.bursts,
        });
      }
    }
    if (seineFish) {
      if (sampleSeine) sampleSeine(writeSeineFish);
      else writeSeineFish();
    }
    for (const instance of instancers) instance.mesh.instanceMatrix.needsUpdate = true;
  }

  function getStats() {
    return summarizeFishStats(units);
  }

  // R6-A：完整复位（不重建 Mesh/Material/几何）。恢复每条鱼的全部模拟字段与实例矩阵、
  // 锚点与停留、惊散水花群级状态、系统时钟、赶鱼目标与 uTime。
  let resetCount = 0;
  function reset({ schoolId, rng: schoolRng } = {}) {
    seineFish = null;
    for (let i = 0; i < allUnits.length; i += 1) {
      const fish = allUnits[i];
      const snapshot = initialUnits[i];
      // 只替换航线首群的开局布局，不覆盖原快照或复用已推进的随机序列。
      if (snapshot.schoolId === schoolId && schoolRng) {
        Object.assign(fish, spawnFish(schoolId, fish.seed, schoolRng, islands, localCenters));
        writeFishInstance(fish);
        continue;
      }
      fish.instanceIndex = snapshot.instanceIndex;
      for (const key of unitKeys) if (Object.hasOwn(snapshot, key)) fish[key] = snapshot[key];
      fish.instance.mesh.setMatrixAt(snapshot.instanceIndex, initialMatrices[i]);
    }
    for (let i = 0; i < anchors.length; i += 1) {
      anchors[i].x = initialAnchors[i].x;
      anchors[i].z = initialAnchors[i].z;
      anchorHolds[i] = 0;
      splashState[i].lastTime = -Infinity;
      splashState[i].bursts = 0;
    }
    systemClock = 0;
    herdSchoolId = null;
    eventAnchor = null;
    setEcoRules();
    uTime.value = 0;
    for (const instance of instancers) instance.mesh.instanceMatrix.needsUpdate = true;
    resetCount += 1;
    return getStats();
  }

  function setHerdSchool(id) {
    if (id === null || id === undefined) {
      herdSchoolId = null;
      return;
    }
    const index = Number(id);
    herdSchoolId = Number.isInteger(index) && index >= 0 && index < FISH_SCHOOL_CENTERS.length ? index : null;
  }

  // 成功后让锚点停在当前位置：seconds 秒内不移动、也不返回原位；到期后平滑返回。
  function holdAnchor(id, seconds) {
    const index = Number(id);
    if (!Number.isInteger(index) || index < 0 || index >= FISH_SCHOOL_CENTERS.length) return;
    anchorHolds[index] = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
    if (anchorHolds[index] > 0) clearEventAnchor(index);
  }

  // 全局单槽位，只接收事件群1–5；验证通过后才原子替换，不触碰鱼个体。
  function setEventAnchor(schoolId, target) {
    if (!Number.isInteger(schoolId) || schoolId < 1 || schoolId > 5
      || !target || typeof target !== 'object' || Array.isArray(target)
      || !Number.isFinite(target.x) || !Number.isFinite(target.z)
      || Math.abs(target.x) > FISH_HARD_BOUNDS || Math.abs(target.z) > FISH_HARD_BOUNDS
      || herdSchoolId === schoolId || anchorHolds[schoolId] > 0
      || (eventAnchor && eventAnchor.schoolId !== schoolId)) return false;
    eventAnchor = { schoolId, x: target.x, z: target.z };
    return true;
  }

  function clearEventAnchor(schoolId) {
    if (!Number.isInteger(schoolId) || schoolId < 1 || schoolId > 5 || eventAnchor?.schoolId !== schoolId) return false;
    eventAnchor = null;
    return true;
  }

  function getEventAnchor() {
    return eventAnchor ? { ...eventAnchor } : null;
  }

  function getAnchors() {
    return anchors.map((anchor, school) => ({
      x: anchor.x,
      z: anchor.z,
      baseX: baseAnchors[school].x,
      baseZ: baseAnchors[school].z,
      hold: anchorHolds[school],
    }));
  }

  function getSchoolFish(id) {
    return schoolGroups[id] ?? [];
  }

  // 图鉴用：每群实时中心（鱼当前位置均值）、数量与 alert / flee 计数；只读，不改变鱼的行为。
  function schoolStatus(schoolCenters) {
    return schoolCenters.map((center, schoolId) => {
      const schoolFish = schoolGroups[schoolId];
      let x = 0;
      let z = 0;
      let alert = 0;
      let flee = 0;
      for (const fish of schoolFish) {
        x += fish.x;
        z += fish.z;
        if (fish.state === 'alert') alert += 1;
        if (fish.state === 'flee') flee += 1;
      }
      const count = schoolFish.length;
      return {
        id: schoolId,
        x: count ? x / count : center[0],
        z: count ? z / count : center[1],
        count,
        alert,
        flee,
      };
    });
  }

  function getSchoolStatus() {
    return schoolStatus(localCenters);
  }

  function getAllSchoolStatus() {
    return schoolStatus(centers);
  }

  return {
    units,
    instancers,
    uTime,
    setNightBoost,
    setEcoRules,
    getEcoRules,
    update,
    getStats,
    getSchoolStatus,
    getAllSchoolStatus,
    setOffshoreEnabled,
    setSeineFish,
    setHerdSchool,
    holdAnchor,
    getAnchors,
    getSchoolFish,
    getHerdSchool: () => herdSchoolId,
    setEventAnchor,
    clearEventAnchor,
    getEventAnchor,
    reset,
    getResetCount: () => resetCount,
  };
}
