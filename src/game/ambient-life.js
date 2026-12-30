import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { groundHeightAt } from './island-terrain.js';
import { SEABED_FIELD, shoreDistanceAt } from './seabed-field.js';

// R4B 环境生命（PIRATE-FISH-R4B）：海鸥 5 只 + 海鸥影子 5 个 + 海龟 2 只 + 深水背景鱼影 10 条。
// 只做表现：不参与物理/玩法/碰撞/惊散，不修改 boat、鱼群或图鉴状态。
// 结构：4 个 InstancedMesh（海鸥 / 影子 / 海龟 / 背景鱼），固定实例数；
// 时间由调用方传入（纯时间函数，不依赖帧数），随机数由种子生成（mulberry32），
// 所以同时间同种子可复现、update 与 debug step 走同一条时间函数。
// 背景鱼影直接复用 fishSystem 银白流线型的 geometry/material（共享 uTime 尾摆 Shader），
// 只拥有自己的 instanceMatrix / instanceColor；dispose 时绝不释放共享几何/材质。
export const AMBIENT_SEED = 0x4b21a7;
export const GULL_COUNT = 5;
export const GULL_SHADOW_COUNT = 5;
export const TURTLE_COUNT = 2;
export const AMBIENT_FISH_COUNT = 10;

// 海鸥：3 条闭环路线（椭圆/圆，弧长参数化），高度 6–10、水平速度恒定 4 u/s。
// R4B 路线修正：三条路线都掠过岛上空（岛面影子可达），路线间仍保持 ≥16u 安全距离、全部在 SEABED_FIELD 内；
// 高度 ≥6 远高于棕榈（约 4.4）与房屋，不会穿过模型。
// - 沙洲环线 rx8/rz16：32.3% 采样点在沙洲陆地上空（groundHeightAt>0.1 占 17.8%）；
// - 主港环线 r9.5：100% 在主港岛陆地上空（groundHeightAt>0.1 占 57.4%），岛面影子随时可达；
// - 珊瑚-岩脊大环 rx16/rz28：42.8% 在珊瑚/岩脊陆地上空（珊瑚 16.1%、岩脊 26.7%，>0.1 占 12.2%）。
export const GULL_SPEED = 4;
export const GULL_MIN_HEIGHT = 6;
export const GULL_MAX_HEIGHT = 10;
export const GULL_FLAP_SPEED = 5.2;
export const GULL_ROUTE_SEGMENTS = 512;
// ECO-BIRDS-01：事件只在既有5只海鸥中选择0/2/3，三条原路线各1只；不新增资源。
const GULL_EVENT_RADIUS = 8;
const GULL_EVENT_DURATION = 45;
const GULL_EVENT_GATHER_END = 12;
const GULL_EVENT_FEED_END = 33;
const GULL_EVENT_RETURN_DURATION = 2;
const GULL_EVENT_PHASE_STEP = (Math.PI * 2) / 3;
const GULL_EVENT_BOUND = 98;
export const GULL_ROUTES = Object.freeze([
  Object.freeze({ id: 'sandbar', name: '棕榈沙洲环线', cx: -56, cz: 14, rx: 8, rz: 16 }),
  Object.freeze({ id: 'harbor', name: '主港岛环线', cx: -22, cz: 17, rx: 9.5, rz: 9.5 }),
  Object.freeze({ id: 'coral-rock', name: '珊瑚-岩脊大环', cx: 22, cz: -1, rx: 16, rz: 28 }),
]);
// 5 只分配到 3 条路线（2 / 1 / 2）；同一路线的基础相位相隔 >0.4 圈，永不同时重叠。
export const GULL_ASSIGNMENTS = Object.freeze([
  Object.freeze({ route: 0, phase: 0.02 }),
  Object.freeze({ route: 0, phase: 0.44 }),
  Object.freeze({ route: 1, phase: 0.18 }),
  Object.freeze({ route: 2, phase: 0.04 }),
  Object.freeze({ route: 2, phase: 0.56 }),
]);

// 海鸥影子：低透明深青灰椭圆；越高越大且越淡。
export const SHADOW_WATER_Y = 0.03;
export const SHADOW_GROUND_OFFSET = 0.03;
export const SHADOW_MATERIAL_OPACITY = 0.18;
export const SHADOW_ALPHA_MIN = 0.78;
export const SHADOW_ALPHA_MAX = 1;
export const SHADOW_BASE_SCALE = 1.55;
export const SHADOW_ASPECT = 0.62;

// 海龟：围绕草床区域中心的闭合圆，速度 0.55 u/s，y = groundHeightAt + 0.35（±0.02 起伏）。
export const TURTLE_SPEED = 0.55;
export const TURTLE_CLEARANCE = 0.35;
export const TURTLE_BOB_AMPLITUDE = 0.02;
export const TURTLE_BOB_FREQUENCY = 0.9;
export const TURTLE_FIN_SPEED = 2.1;
// 鳍肢 Shader：只向上划（0→LIFT），不下摆穿海床；前后小幅划水。
export const TURTLE_FIN_LIFT = 0.3;
export const TURTLE_FIN_STROKE = 0.1;
export const TURTLE_SHORE_MIN = 0.8;
export const TURTLE_SHORE_MAX = 7.5;
// 选路时使用更严格的内缩边界，给采样误差留余量（最终验证仍按 0.8–7.5）。
export const TURTLE_SHORE_MARGIN = 0.05;
export const TURTLE_MIN_RADIUS = 2;
export const TURTLE_MAX_RADIUS = 3.5;
export const TURTLE_RADIUS_STEP = 0.05;
export const TURTLE_ROUTE_SAMPLES = 128;
export const TURTLE_ISLAND_TYPES = Object.freeze(['coral', 'sand']);

// 深水背景鱼影：2 组 5+5，复用银白流线型几何/材质；低对比蓝青灰实例色。
export const AMBIENT_FISH_SEABED_CLEARANCE = 0.55;
export const AMBIENT_FISH_MIN_Y = -1.8;
export const AMBIENT_FISH_MIN_SPEED = 0.2;
export const AMBIENT_FISH_MAX_SPEED = 0.45;
export const AMBIENT_FISH_MIN_SHORE = 10;
export const AMBIENT_FISH_MIN_SCHOOL_DISTANCE = 12;
export const AMBIENT_FISH_COLORS = Object.freeze(['#6f8a92', '#5f7c86', '#7d97a0', '#587780', '#6a8790']);
export const AMBIENT_FISH_SITES = Object.freeze([
  Object.freeze({ id: 'southwest', x: -66, z: -24, count: 5 }),
  Object.freeze({ id: 'northeast', x: 36, z: 34, count: 5 }),
]);

function mulberry32(seed) {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function wrap(value, period) {
  if (!(period > 0)) return 0;
  const wrapped = value % period;
  return wrapped < 0 ? wrapped + period : wrapped;
}

function clamp01(value) {
  return Math.min(1, Math.max(0, value));
}

function smoothStep01(value) {
  const t = clamp01(value);
  return t * t * (3 - 2 * t);
}

function blendAngle(from, to, amount) {
  return from + (wrap(to - from + Math.PI, Math.PI * 2) - Math.PI) * amount;
}

function triangleCountOf(geometry) {
  if (!geometry) return 0;
  if (geometry.index) return Math.floor(geometry.index.count / 3);
  const position = geometry.getAttribute('position');
  return position ? Math.floor(position.count / 3) : 0;
}

// 椭圆路线弧长参数化：一次预计算累计弧长表，运行期按距离二分查找，水平速度恒定。
function createRouteSampler(route, segments = GULL_ROUTE_SEGMENTS) {
  const { cx, cz, rx, rz } = route;
  const cumulative = new Float64Array(segments + 1);
  let prevX = cx + rx;
  let prevZ = cz;
  for (let i = 1; i <= segments; i += 1) {
    const theta = (i / segments) * Math.PI * 2;
    const x = cx + Math.cos(theta) * rx;
    const z = cz + Math.sin(theta) * rz;
    cumulative[i] = cumulative[i - 1] + Math.hypot(x - prevX, z - prevZ);
    prevX = x;
    prevZ = z;
  }
  const length = cumulative[segments];
  return {
    length,
    pointAt(distance, out) {
      const d = wrap(distance, length);
      let lo = 0;
      let hi = segments;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (cumulative[mid] <= d) lo = mid;
        else hi = mid;
      }
      const span = cumulative[lo + 1] - cumulative[lo];
      const t = span > 0 ? (d - cumulative[lo]) / span : 0;
      const theta = ((lo + t) / segments) * Math.PI * 2;
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);
      out.x = cx + cos * rx;
      out.z = cz + sin * rz;
      out.theta = theta;
      const tx = -sin * rx;
      const tz = cos * rz;
      const tangentLength = Math.hypot(tx, tz);
      out.heading = tangentLength > 1e-9 ? Math.atan2(tx, tz) : 0;
      return out;
    },
  };
}

// ---------------------------------------------------------------------------
// 低模程序几何（只在这里创建一次；运行期不重建）
// ---------------------------------------------------------------------------

const tempPosition = new THREE.Vector3();
const tempScale = new THREE.Vector3();
const tempQuaternion = new THREE.Quaternion();
const tempEuler = new THREE.Euler();
const tempMatrix = new THREE.Matrix4();

function makePart(source, { color, kind, wing = 0, wingSide = 0, fin = 0, finSide = 0, position = [0, 0, 0], rotation = [0, 0, 0], scale = 1 }) {
  const part = source.index ? source.toNonIndexed() : source.clone();
  source.dispose();
  for (const name of ['normal', 'uv', 'uv1', 'uv2', 'tangent']) {
    if (part.getAttribute(name)) part.deleteAttribute(name);
  }
  tempPosition.set(position[0], position[1], position[2]);
  tempEuler.set(rotation[0], rotation[1], rotation[2]);
  tempQuaternion.setFromEuler(tempEuler);
  if (Array.isArray(scale)) tempScale.set(scale[0], scale[1], scale[2]);
  else tempScale.setScalar(scale);
  tempMatrix.compose(tempPosition, tempQuaternion, tempScale);
  part.applyMatrix4(tempMatrix);
  const count = part.getAttribute('position').count;
  const colorValue = new THREE.Color(color);
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    colors[i * 3] = colorValue.r;
    colors[i * 3 + 1] = colorValue.g;
    colors[i * 3 + 2] = colorValue.b;
  }
  part.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  if (kind === 'wing') {
    part.setAttribute('wing', new THREE.BufferAttribute(new Float32Array(count).fill(wing), 1));
    part.setAttribute('wingSide', new THREE.BufferAttribute(new Float32Array(count).fill(wingSide), 1));
  } else {
    part.setAttribute('fin', new THREE.BufferAttribute(new Float32Array(count).fill(fin), 1));
    part.setAttribute('finSide', new THREE.BufferAttribute(new Float32Array(count).fill(finSide), 1));
  }
  return part;
}

function triangleSource(a, b, c) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([...a, ...b, ...c], 3));
  return geometry;
}

function quadSource(a, b, c, d) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([...a, ...b, ...c, ...a, ...c, ...d], 3));
  return geometry;
}

function mergeParts(parts, label) {
  const merged = mergeGeometries(parts, false);
  for (const part of parts) part.dispose();
  if (!merged) throw new Error(`ambient-life: failed to merge ${label} geometry`);
  merged.computeBoundingSphere();
  merged.userData.triangles = triangleCountOf(merged);
  return merged;
}

// 海鸥：身体 / 头 / 喙 / 尾 / 左右内翼 / 左右外翼合并为一个 BufferGeometry（51 三角/只）。
// 顶点属性 wing=1 标记翼部、wingSide=±1 标记左右（+x 为右）；翼根在 |x|≈0.10。
export function createGullGeometry() {
  const parts = [];
  parts.push(makePart(new THREE.SphereGeometry(0.26, 5, 3), {
    color: '#f4f7f5', kind: 'wing', position: [0, 0.02, 0.02], scale: [0.95, 0.82, 2.05],
  }));
  parts.push(makePart(new THREE.SphereGeometry(0.15, 4, 3), {
    color: '#f4f7f5', kind: 'wing', position: [0, 0.10, 0.58], scale: [0.95, 0.9, 1.15],
  }));
  parts.push(makePart(new THREE.ConeGeometry(0.05, 0.2, 3), {
    color: '#f0a13a', kind: 'wing', position: [0, 0.085, 0.78], rotation: [Math.PI / 2, 0, 0],
  }));
  parts.push(makePart(triangleSource([-0.16, 0.02, -0.44], [0.16, 0.02, -0.44], [0, 0.04, -0.92]), {
    color: '#dfe5e6', kind: 'wing',
  }));
  for (const side of [1, -1]) {
    parts.push(makePart(quadSource(
      [0.10, 0.04, 0.30], [0.78, 0.07, 0.22], [0.78, 0.07, -0.30], [0.10, 0.04, -0.24],
    ), { color: '#e5eaec', kind: 'wing', wing: 1, wingSide: side, scale: [side, 1, 1] }));
    parts.push(makePart(quadSource(
      [0.78, 0.07, 0.22], [1.58, 0.04, -0.08], [1.52, 0.04, -0.34], [0.78, 0.07, -0.30],
    ), { color: '#8c989f', kind: 'wing', wing: 1, wingSide: side, scale: [side, 1, 1] }));
  }
  return mergeParts(parts, 'gull');
}

// 海龟：壳体 / 腹部 / 头 / 4 鳍 / 尾合并为一个 BufferGeometry（102 三角/只，明显大于普通鱼）。
// 壳体压低到 top=0.32、腹部抬到 bottom=-0.21，使整只龟（含起伏与鳍肢）在浅水草床全程位于水面以下。
// 顶点属性 fin=1 标记鳍肢、finSide=±1 标记左右（+x 为右）；鳍根在 |x|≈0.40。
export function createTurtleGeometry() {
  const parts = [];
  parts.push(makePart(new THREE.SphereGeometry(1, 6, 4), {
    color: '#5f7550', kind: 'fin', position: [0, 0.07, 0], scale: [0.62, 0.25, 0.86],
  }));
  parts.push(makePart(new THREE.SphereGeometry(1, 6, 2), {
    color: '#d8c79a', kind: 'fin', position: [0, -0.11, 0], scale: [0.50, 0.10, 0.72],
  }));
  // 头部略抬、略收短（z 0.95→0.80）：浅水草床有坡度，避免头部下缘穿入前方较高的海床。
  parts.push(makePart(new THREE.SphereGeometry(0.19, 4, 3), {
    color: '#78906a', kind: 'fin', position: [0, 0.06, 0.8], scale: [0.9, 0.75, 1.1],
  }));
  parts.push(makePart(new THREE.ConeGeometry(0.08, 0.3, 3), {
    color: '#78906a', kind: 'fin', position: [0, 0.02, -0.9], rotation: [-Math.PI / 2, 0, 0],
  }));
  for (const side of [1, -1]) {
    parts.push(makePart(new THREE.SphereGeometry(1, 4, 2), {
      color: '#6b825e', kind: 'fin', fin: 1, finSide: side,
      position: [side * 0.82, 0, 0.42], rotation: [0, side * 0.35, 0], scale: [0.42, 0.04, 0.16],
    }));
    parts.push(makePart(new THREE.SphereGeometry(1, 4, 2), {
      color: '#6b825e', kind: 'fin', fin: 1, finSide: side,
      position: [side * 0.64, 0, -0.52], rotation: [0, side * 0.5, 0], scale: [0.30, 0.04, 0.14],
    }));
  }
  return mergeParts(parts, 'turtle');
}

// 影子：扁平圆片（8 三角），实例缩放成椭圆并随海鸥朝向旋转。
export function createGullShadowGeometry() {
  const geometry = new THREE.CircleGeometry(1, 8);
  geometry.rotateX(-Math.PI / 2);
  geometry.userData.triangles = triangleCountOf(geometry);
  return geometry;
}

// ---------------------------------------------------------------------------
// 共享材质：顶点色无光照低模 + onBeforeCompile 注入拍翅 / 划水 / 逐实例影子透明度
// ---------------------------------------------------------------------------

export function createGullMaterial(uTime) {
  const material = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
  material.onBeforeCompile = shader => {
    shader.uniforms.uTime = uTime;
    const begin = '#include <begin_vertex>';
    const flap = `${begin}
      float gullPhase = uTime * ${GULL_FLAP_SPEED.toFixed(2)} + aFlapPhase;
      float gullFlap = sin(gullPhase);
      float gullPivot = max(abs(position.x) - 0.12, 0.0);
      transformed.y += gullFlap * wing * gullPivot * 0.55;
      transformed.z += wing * wingSide * cos(gullPhase) * gullPivot * 0.12;`;
    shader.vertexShader = `uniform float uTime;\nattribute float wing;\nattribute float wingSide;\nattribute float aFlapPhase;\n${shader.vertexShader.replace(begin, flap)}`;
  };
  material.customProgramCacheKey = () => 'ambient-gull-flap-v1';
  return material;
}

export function createTurtleMaterial(uTime) {
  const material = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
  material.onBeforeCompile = shader => {
    shader.uniforms.uTime = uTime;
    const begin = '#include <begin_vertex>';
    const stroke = `${begin}
      float turtleWave = sin(uTime * ${TURTLE_FIN_SPEED.toFixed(2)} + aFinPhase + position.z * 1.2);
      float turtlePivot = max(abs(position.x) - 0.40, 0.0);
      transformed.y += (0.5 + 0.5 * turtleWave) * fin * turtlePivot * ${TURTLE_FIN_LIFT.toFixed(2)};
      transformed.z += fin * finSide * turtleWave * turtlePivot * ${TURTLE_FIN_STROKE.toFixed(2)};`;
    shader.vertexShader = `uniform float uTime;\nattribute float fin;\nattribute float finSide;\nattribute float aFinPhase;\n${shader.vertexShader.replace(begin, stroke)}`;
  };
  material.customProgramCacheKey = () => 'ambient-turtle-fin-v1';
  return material;
}

// 与 createTurtleMaterial 的顶点 Shader 保持同一公式：wave 为 sin(...) 值。
// 鳍肢只获得向上的抬升（0..LIFT），不会低于静止姿态；stroke 为前后小幅划水。
export function turtleFinOffset(x, fin, finSide, wave) {
  const pivot = Math.max(Math.abs(x) - 0.40, 0);
  return {
    y: (0.5 + 0.5 * wave) * fin * pivot * TURTLE_FIN_LIFT,
    z: fin * finSide * wave * pivot * TURTLE_FIN_STROKE,
  };
}

export function createGullShadowMaterial() {
  const material = new THREE.MeshBasicMaterial({
    color: 0x244045,
    transparent: true,
    opacity: SHADOW_MATERIAL_OPACITY,
    depthWrite: false,
  });
  material.onBeforeCompile = shader => {
    const begin = '#include <begin_vertex>';
    shader.vertexShader = `attribute float aShadowAlpha;\nvarying float vShadowAlpha;\n${shader.vertexShader.replace(begin, `${begin}\nvShadowAlpha = aShadowAlpha;`)}`;
    const color = '#include <color_fragment>';
    shader.fragmentShader = `varying float vShadowAlpha;\n${shader.fragmentShader.replace(color, `${color}\ndiffuseColor.a *= vShadowAlpha;`)}`;
  };
  material.customProgramCacheKey = () => 'ambient-gull-shadow-alpha-v1';
  return material;
}

// ---------------------------------------------------------------------------
// 纯函数：影子高度 / 尺寸 / 透明度、海龟草床选路、背景鱼落位校验
// ---------------------------------------------------------------------------

// 海面上方 0.03；岛面（groundHeightAt > 0）取地面 + 0.03。
export function gullShadowYAt(x, z, islands = []) {
  const ground = groundHeightAt(x, z, islands);
  return Math.max(SHADOW_WATER_Y, ground + SHADOW_GROUND_OFFSET);
}

// 高度 6–10 → 影子越大越淡（尺寸 1.32–1.78，透明度因子 1.0–0.78 × 材质 0.18 → 有效 0.14–0.18）。
export function gullShadowSizeAt(height) {
  const t = clamp01((height - GULL_MIN_HEIGHT) / (GULL_MAX_HEIGHT - GULL_MIN_HEIGHT));
  return SHADOW_BASE_SCALE * (0.85 + 0.30 * t);
}

export function gullShadowAlphaAt(height) {
  const t = clamp01((height - GULL_MIN_HEIGHT) / (GULL_MAX_HEIGHT - GULL_MIN_HEIGHT));
  return SHADOW_ALPHA_MAX + (SHADOW_ALPHA_MIN - SHADOW_ALPHA_MAX) * t;
}

// 校验围绕 (centerX, centerZ)、半径 radius 的圆形海龟路线：所有采样点 shoreDistanceAt ∈ [0.8, 7.5]。
export function validateTurtleRoute(centerX, centerZ, radius, islands = [], samples = TURTLE_ROUTE_SAMPLES, margin = 0) {
  if (!(radius > 0) || !Number.isFinite(centerX) || !Number.isFinite(centerZ)) {
    return { ok: false, shoreMin: NaN, shoreMax: NaN };
  }
  let shoreMin = Infinity;
  let shoreMax = -Infinity;
  let ok = true;
  for (let i = 0; i < samples; i += 1) {
    const angle = (i / samples) * Math.PI * 2;
    const x = centerX + Math.cos(angle) * radius;
    const z = centerZ + Math.sin(angle) * radius;
    if (!Number.isFinite(x) || !Number.isFinite(z)) {
      ok = false;
      continue;
    }
    const distance = shoreDistanceAt(x, z, islands);
    if (distance < shoreMin) shoreMin = distance;
    if (distance > shoreMax) shoreMax = distance;
    if (!(distance >= TURTLE_SHORE_MIN + margin) || !(distance <= TURTLE_SHORE_MAX - margin)) ok = false;
  }
  return { ok, shoreMin, shoreMax };
}

function chooseTurtleRadius(bed, islands) {
  const start = Math.min(TURTLE_MAX_RADIUS, Math.max(TURTLE_MIN_RADIUS, bed.radiusMax + 0.15));
  for (let radius = start; radius >= TURTLE_MIN_RADIUS - 1e-9; radius -= TURTLE_RADIUS_STEP) {
    const rounded = Math.round(radius * 100) / 100;
    const validation = validateTurtleRoute(bed.centerX, bed.centerZ, rounded, islands, TURTLE_ROUTE_SAMPLES, TURTLE_SHORE_MARGIN);
    if (validation.ok) return { radius: rounded, shoreMin: validation.shoreMin, shoreMax: validation.shoreMax };
  }
  return null;
}

function bedOrdinal(bedId) {
  const digits = String(bedId).replace(/\D+/g, '');
  return digits ? Number.parseInt(digits, 10) : Number.MAX_SAFE_INTEGER;
}

// 从 reefPlan.grassBeds 按 bedId 分组计算中心/范围，按最近岛心归属，只保留珊瑚环礁与棕榈沙洲；
// 每个目标岛按 bedId 顺序尝试草床，选第一条满足路线采样 shoreDistance ∈ [0.8, 7.5] 的草床。
export function selectTurtleBeds(islands = [], grassBeds = []) {
  if (!Array.isArray(islands) || !Array.isArray(grassBeds)) return [];
  const groups = new Map();
  for (const plant of grassBeds) {
    if (!plant || typeof plant.bedId !== 'string' || !Number.isFinite(plant.x) || !Number.isFinite(plant.z)) continue;
    let group = groups.get(plant.bedId);
    if (!group) {
      group = { bedId: plant.bedId, sumX: 0, sumZ: 0, points: [] };
      groups.set(plant.bedId, group);
    }
    group.points.push(plant);
    group.sumX += plant.x;
    group.sumZ += plant.z;
  }
  const beds = [];
  for (const group of groups.values()) {
    const count = group.points.length;
    if (!count) continue;
    const centerX = group.sumX / count;
    const centerZ = group.sumZ / count;
    let radiusMax = 0;
    for (const point of group.points) radiusMax = Math.max(radiusMax, Math.hypot(point.x - centerX, point.z - centerZ));
    let nearest = null;
    let nearestDistance = Infinity;
    for (const island of islands) {
      if (!island || !Number.isFinite(island.x) || !Number.isFinite(island.z)) continue;
      const distance = Math.hypot(centerX - island.x, centerZ - island.z);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = island;
      }
    }
    if (!nearest || !TURTLE_ISLAND_TYPES.includes(nearest.type)) continue;
    beds.push({
      bedId: group.bedId,
      island: nearest,
      islandType: nearest.type,
      islandName: nearest.name,
      centerX,
      centerZ,
      radiusMax,
      count,
    });
  }
  beds.sort((a, b) => (bedOrdinal(a.bedId) - bedOrdinal(b.bedId)) || (a.bedId < b.bedId ? -1 : a.bedId > b.bedId ? 1 : 0));
  const selected = [];
  for (const islandType of TURTLE_ISLAND_TYPES) {
    for (const bed of beds) {
      if (bed.islandType !== islandType) continue;
      const radius = chooseTurtleRadius(bed, islands);
      if (!radius) continue;
      const validation = validateTurtleRoute(bed.centerX, bed.centerZ, radius.radius, islands, TURTLE_ROUTE_SAMPLES);
      if (!validation.ok) continue;
      selected.push({ ...bed, radius: radius.radius, shoreMin: validation.shoreMin, shoreMax: validation.shoreMax });
      break;
    }
  }
  return selected;
}

// 背景鱼落位校验：深水（岸距 ≥ 10）、在 SEABED_FIELD 内、远离正式鱼群 / 航道 / 出生点。
export function isAmbientFishSiteValid(x, z, islands = [], schoolCenters = [], routeDistance = Infinity, spawn = null) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
  const field = islands.field ?? SEABED_FIELD;
  if (x < field.minX || x > field.maxX || z < field.minZ || z > field.maxZ) return false;
  if (!(shoreDistanceAt(x, z, islands) >= AMBIENT_FISH_MIN_SHORE)) return false;
  for (const center of schoolCenters) {
    if (Math.hypot(x - center[0], z - center[1]) < AMBIENT_FISH_MIN_SCHOOL_DISTANCE) return false;
  }
  if (!(routeDistance >= 15)) return false;
  if (spawn && Math.hypot(x - spawn.x, z - spawn.z) < 20) return false;
  return true;
}

// ---------------------------------------------------------------------------
// 创建环境生命系统
// ---------------------------------------------------------------------------

export function createAmbientLife({ world = null, islands = [], reefPlan = null, fishSources = [], seed = AMBIENT_SEED } = {}) {
  const safeSeed = Number.isFinite(seed) ? seed >>> 0 : AMBIENT_SEED;
  const random = mulberry32(safeSeed);
  const uTime = { value: 0 };
  const islandList = Array.isArray(islands) ? islands : [];
  const dummy = new THREE.Object3D();

  // ---- 海鸥路线采样器 + 5 只海鸥状态（固定，不再新建） ----
  const routeSamplers = GULL_ROUTES.map(route => createRouteSampler(route));
  const routeSample = { x: 0, z: 0, theta: 0, heading: 0 };
  const gulls = GULL_ASSIGNMENTS.map((assignment, index) => {
    const route = GULL_ROUTES[assignment.route];
    const sampler = routeSamplers[assignment.route];
    const phaseJitter = (random() - 0.5) * 0.06;
    return {
      index,
      route: assignment.route,
      routeId: route.id,
      sampler,
      eventSlot: index === 0 ? 0 : index === 2 ? 1 : index === 3 ? 2 : -1,
      eventFromX: 0,
      eventFromZ: 0,
      eventFromHeading: 0,
      eventFromTheta: 0,
      eventFromDistance: 0,
      eventFromPhase: 0,
      phaseOffset: wrap(assignment.phase + phaseJitter, 1),
      altitudeBase: 7.35 + random() * 1.1,
      altitudeAmplitude: 0.55 + random() * 0.5,
      altitudeFrequency: 0.35 + random() * 0.35,
      altitudePhase: random() * Math.PI * 2,
      wingPhase: random() * Math.PI * 2,
      scale: 0.92 + random() * 0.2,
      x: 0, y: 0, z: 0, heading: 0, theta: 0, distance: 0, phase: 0,
    };
  });

  const gullGeometry = createGullGeometry();
  const gullMaterial = createGullMaterial(uTime);
  const flapPhases = new Float32Array(gulls.length);
  for (let i = 0; i < gulls.length; i += 1) flapPhases[i] = gulls[i].wingPhase;
  const flapAttribute = new THREE.InstancedBufferAttribute(flapPhases, 1);
  gullGeometry.setAttribute('aFlapPhase', flapAttribute);
  const gullMesh = new THREE.InstancedMesh(gullGeometry, gullMaterial, gulls.length);
  gullMesh.name = 'ambient-gulls';
  gullMesh.count = gulls.length;
  gullMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  gullMesh.frustumCulled = false;
  gullMesh.castShadow = false;
  gullMesh.receiveShadow = false;
  gullMesh.userData.aboveWater = true;
  world?.add(gullMesh);

  // ---- 海鸥影子：第二个 InstancedMesh（≤5），逐实例透明度 aShadowAlpha ----
  const shadowGeometry = createGullShadowGeometry();
  const shadowMaterial = createGullShadowMaterial();
  const shadowAlphas = new Float32Array(gulls.length);
  const shadowAlphaAttribute = new THREE.InstancedBufferAttribute(shadowAlphas, 1);
  shadowAlphaAttribute.setUsage(THREE.DynamicDrawUsage);
  shadowGeometry.setAttribute('aShadowAlpha', shadowAlphaAttribute);
  const shadowMesh = new THREE.InstancedMesh(shadowGeometry, shadowMaterial, gulls.length);
  shadowMesh.name = 'ambient-gull-shadows';
  shadowMesh.count = gulls.length;
  shadowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  shadowMesh.frustumCulled = false;
  shadowMesh.castShadow = false;
  shadowMesh.receiveShadow = false;
  shadowMesh.renderOrder = 2;
  shadowMesh.userData.aboveWater = true;
  world?.add(shadowMesh);
  const gullShadows = gulls.map(gull => ({
    index: gull.index, x: 0, y: SHADOW_WATER_Y, z: 0, heading: 0, scaleX: 0, scaleZ: 0, alpha: 1, opacity: SHADOW_MATERIAL_OPACITY,
  }));

  // ---- 海龟：从真实草床选路（珊瑚环礁 + 棕榈沙洲各一只） ----
  const turtleBeds = selectTurtleBeds(islandList, reefPlan?.grassBeds ?? []);
  const turtles = turtleBeds.map((bed, index) => {
    const angleOffset = (index === 0 ? 0.12 : 0.58 + random() * 0.12) * Math.PI * 2;
    return {
      index,
      bedId: bed.bedId,
      island: bed.islandName,
      islandType: bed.islandType,
      centerX: bed.centerX,
      centerZ: bed.centerZ,
      radius: bed.radius,
      radiusMax: bed.radiusMax,
      shoreMin: bed.shoreMin,
      shoreMax: bed.shoreMax,
      angleOffset,
      angle: angleOffset,
      phaseOffset: wrap(angleOffset / (Math.PI * 2), 1),
      bobPhase: random() * Math.PI * 2,
      finPhase: random() * Math.PI * 2,
        scale: index === 0 ? 0.95 : 0.9,
      x: 0, y: 0, yBase: 0, z: 0, heading: 0, phase: 0,
    };
  });
  let turtleGeometry = null;
  let turtleMaterial = null;
  let turtleMesh = null;
  let turtleFinAttribute = null;
  if (turtles.length) {
    turtleGeometry = createTurtleGeometry();
    turtleMaterial = createTurtleMaterial(uTime);
    const finPhases = new Float32Array(turtles.length);
    for (let i = 0; i < turtles.length; i += 1) finPhases[i] = turtles[i].finPhase;
    turtleFinAttribute = new THREE.InstancedBufferAttribute(finPhases, 1);
    turtleGeometry.setAttribute('aFinPhase', turtleFinAttribute);
    turtleMesh = new THREE.InstancedMesh(turtleGeometry, turtleMaterial, turtles.length);
    turtleMesh.name = 'ambient-turtles';
    turtleMesh.count = turtles.length;
    turtleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    turtleMesh.frustumCulled = false;
    turtleMesh.castShadow = false;
    turtleMesh.receiveShadow = false;
    // 不设 aboveWater：进入水下 Pass 与主 Pass。
    world?.add(turtleMesh);
  }

  // ---- 深水背景鱼影：2 组 5+5，复用银白流线型几何/材质（共享 uTime 尾摆 Shader） ----
  const silver = Array.isArray(fishSources)
    ? fishSources.find(source => source && source.key === 'silver-streamline' && source.mesh)
    : null;
  const ambientFishGeometry = silver?.mesh?.geometry ?? null;
  const ambientFishMaterial = silver?.mesh?.material ?? null;
  const ambientFish = [];
  if (ambientFishGeometry && ambientFishMaterial) {
    for (const site of AMBIENT_FISH_SITES) {
      for (let i = 0; i < site.count; i += 1) {
        const radius = 0.9 + random() * 2.1;
        const angleOffset = random() * Math.PI * 2;
        ambientFish.push({
          index: ambientFish.length,
          group: site.id,
          siteX: site.x,
          siteZ: site.z,
          radius,
          speed: AMBIENT_FISH_MIN_SPEED + random() * (AMBIENT_FISH_MAX_SPEED - AMBIENT_FISH_MIN_SPEED),
          direction: random() < 0.5 ? 1 : -1,
          angleOffset,
          angle: 0,
          phaseOffset: wrap(angleOffset / (Math.PI * 2), 1),
          bobPhase: random() * Math.PI * 2,
          bobFrequency: 0.55 + random() * 0.35,
          bobAmplitude: 0.035 + random() * 0.025,
          scale: 0.85 + random() * 0.25,
          color: AMBIENT_FISH_COLORS[Math.floor(random() * AMBIENT_FISH_COLORS.length) % AMBIENT_FISH_COLORS.length],
          x: 0, y: 0, yBase: 0, z: 0, heading: 0, phase: 0,
        });
      }
    }
  }
  let ambientFishMesh = null;
  if (ambientFish.length) {
    ambientFishMesh = new THREE.InstancedMesh(ambientFishGeometry, ambientFishMaterial, ambientFish.length);
    ambientFishMesh.name = 'ambient-fish';
    ambientFishMesh.count = ambientFish.length;
    ambientFishMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    ambientFishMesh.frustumCulled = false;
    ambientFishMesh.castShadow = false;
    ambientFishMesh.receiveShadow = false;
    // 不设 aboveWater：进入水下 Pass 与主 Pass。
    const color = new THREE.Color();
    for (let i = 0; i < ambientFish.length; i += 1) {
      color.set(ambientFish[i].color);
      ambientFishMesh.setColorAt(i, color);
    }
    if (ambientFishMesh.instanceColor) ambientFishMesh.instanceColor.needsUpdate = true;
    world?.add(ambientFishMesh);
  }

  // ---- 运行期状态（固定字段；update 只写这些对象与实例矩阵，不新建对象） ----
  let lastTime = 0;
  let lastDt = 0;
  let updateCount = 0;
  let disposed = false;
  let initialized = false;
  let gullEventOverride = null;
  let gullEventExiting = false;
  let gullEventExitStart = 0;
  let gullEventActive = false;

  function writeGulls(time) {
    if (gullEventOverride && time >= gullEventOverride.startTime + GULL_EVENT_DURATION - 1e-9) {
      gullEventOverride = null;
    }
    if (gullEventExiting && time >= gullEventExitStart + GULL_EVENT_RETURN_DURATION) {
      gullEventExiting = false;
    }
    gullEventActive = !!(gullEventOverride
      && time > gullEventOverride.startTime
      && time < gullEventOverride.startTime + GULL_EVENT_DURATION);
    for (let i = 0; i < gulls.length; i += 1) {
      const gull = gulls[i];
      const sampler = gull.sampler;
      const distance = wrap(gull.phaseOffset * sampler.length + GULL_SPEED * time, sampler.length);
      sampler.pointAt(distance, routeSample);
      const altitude = Math.min(GULL_MAX_HEIGHT, Math.max(GULL_MIN_HEIGHT,
        gull.altitudeBase + Math.sin(time * gull.altitudeFrequency + gull.altitudePhase) * gull.altitudeAmplitude));
      if (!Number.isFinite(routeSample.x) || !Number.isFinite(routeSample.z) || !Number.isFinite(altitude)) continue;
      let x = routeSample.x;
      let z = routeSample.z;
      let heading = routeSample.heading;
      let theta = routeSample.theta;
      let stateDistance = distance;
      let statePhase = distance / sampler.length;
      if (gull.eventSlot >= 0) {
        if (gullEventExiting) {
          const u = clamp01((time - gullEventExitStart) / GULL_EVENT_RETURN_DURATION);
          if (u > 0) {
            const q = smoothStep01(u);
            x = gull.eventFromX + (routeSample.x - gull.eventFromX) * q;
            z = gull.eventFromZ + (routeSample.z - gull.eventFromZ) * q;
            heading = blendAngle(gull.eventFromHeading, routeSample.heading, q);
            theta = blendAngle(gull.eventFromTheta, routeSample.theta, q);
            stateDistance = gull.eventFromDistance + (distance - gull.eventFromDistance) * q;
            statePhase = gull.eventFromPhase + (statePhase - gull.eventFromPhase) * q;
          } else {
            x = gull.eventFromX;
            z = gull.eventFromZ;
            heading = gull.eventFromHeading;
            theta = gull.eventFromTheta;
            stateDistance = gull.eventFromDistance;
            statePhase = gull.eventFromPhase;
          }
        } else if (gullEventOverride && time >= gullEventOverride.startTime) {
          const elapsed = time - gullEventOverride.startTime;
          if (elapsed > 0 && elapsed < GULL_EVENT_DURATION) {
            const angle = wrap(gull.eventSlot * GULL_EVENT_PHASE_STEP + (GULL_SPEED / GULL_EVENT_RADIUS) * elapsed, Math.PI * 2);
            const orbitX = gullEventOverride.x + Math.cos(angle) * GULL_EVENT_RADIUS;
            const orbitZ = gullEventOverride.z + Math.sin(angle) * GULL_EVENT_RADIUS;
            const orbitHeading = Math.atan2(-Math.sin(angle), Math.cos(angle));
            const orbitPhase = angle / (Math.PI * 2);
            if (elapsed < GULL_EVENT_GATHER_END) {
              const w = smoothStep01(elapsed / GULL_EVENT_GATHER_END);
              x += (orbitX - x) * w;
              z += (orbitZ - z) * w;
              heading = blendAngle(heading, orbitHeading, w);
              theta = blendAngle(theta, angle, w);
              statePhase = orbitPhase;
              stateDistance = orbitPhase * sampler.length;
            } else if (elapsed < GULL_EVENT_FEED_END) {
              x = orbitX;
              z = orbitZ;
              heading = orbitHeading;
              theta = angle;
              statePhase = orbitPhase;
              stateDistance = orbitPhase * sampler.length;
            } else {
              const w = smoothStep01((elapsed - GULL_EVENT_FEED_END) / (GULL_EVENT_DURATION - GULL_EVENT_FEED_END));
              x = orbitX + (x - orbitX) * w;
              z = orbitZ + (z - orbitZ) * w;
              heading = blendAngle(orbitHeading, heading, w);
              theta = blendAngle(angle, theta, w);
              statePhase = orbitPhase + (statePhase - orbitPhase) * w;
              stateDistance = statePhase * sampler.length;
            }
          }
        }
      }
      gull.x = x;
      gull.y = altitude;
      gull.z = z;
      gull.heading = heading;
      gull.theta = theta;
      gull.distance = stateDistance;
      gull.phase = statePhase;
      dummy.position.set(gull.x, gull.y, gull.z);
      dummy.rotation.set(0, gull.heading, 0);
      dummy.scale.setScalar(gull.scale);
      dummy.updateMatrix();
      gullMesh.setMatrixAt(i, dummy.matrix);

      const shadow = gullShadows[i];
      const shadowY = gullShadowYAt(gull.x, gull.z, islandList);
      const size = gullShadowSizeAt(gull.y);
      const alpha = gullShadowAlphaAt(gull.y);
      if (!Number.isFinite(shadowY) || !Number.isFinite(size) || !Number.isFinite(alpha)) continue;
      shadow.x = gull.x;
      shadow.y = shadowY;
      shadow.z = gull.z;
      shadow.heading = gull.heading;
      shadow.scaleX = size;
      shadow.scaleZ = size * SHADOW_ASPECT;
      shadow.alpha = alpha;
      shadow.opacity = SHADOW_MATERIAL_OPACITY * alpha;
      dummy.position.set(shadow.x, shadow.y, shadow.z);
      dummy.rotation.set(0, shadow.heading, 0);
      dummy.scale.set(shadow.scaleX, 1, shadow.scaleZ);
      dummy.updateMatrix();
      shadowMesh.setMatrixAt(i, dummy.matrix);
      shadowAlphas[i] = alpha;
    }
    gullMesh.instanceMatrix.needsUpdate = true;
    shadowMesh.instanceMatrix.needsUpdate = true;
    shadowAlphaAttribute.needsUpdate = true;
  }

  function writeTurtles(time) {
    if (!turtleMesh) return;
    for (let i = 0; i < turtles.length; i += 1) {
      const turtle = turtles[i];
      const angle = wrap(turtle.angleOffset + (TURTLE_SPEED / turtle.radius) * time, Math.PI * 2);
      const x = turtle.centerX + Math.cos(angle) * turtle.radius;
      const z = turtle.centerZ + Math.sin(angle) * turtle.radius;
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      const heading = Math.atan2(-Math.sin(angle), Math.cos(angle));
      const ground = groundHeightAt(x, z, islandList);
      const yBase = ground + TURTLE_CLEARANCE;
      const y = yBase + Math.sin(time * TURTLE_BOB_FREQUENCY + turtle.bobPhase) * TURTLE_BOB_AMPLITUDE;
      if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(yBase) || !Number.isFinite(y) || !Number.isFinite(heading)) continue;
      turtle.angle = angle;
      turtle.phase = angle / (Math.PI * 2);
      turtle.x = x;
      turtle.y = y;
      turtle.yBase = yBase;
      turtle.z = z;
      turtle.heading = heading;
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, heading, 0);
      dummy.scale.setScalar(turtle.scale);
      dummy.updateMatrix();
      turtleMesh.setMatrixAt(i, dummy.matrix);
    }
    turtleMesh.instanceMatrix.needsUpdate = true;
  }

  function writeAmbientFish(time) {
    if (!ambientFishMesh) return;
    for (let i = 0; i < ambientFish.length; i += 1) {
      const fish = ambientFish[i];
      const omega = fish.direction * fish.speed / fish.radius;
      const angle = wrap(fish.angleOffset + omega * time, Math.PI * 2);
      const x = fish.siteX + Math.cos(angle) * fish.radius;
      const z = fish.siteZ + Math.sin(angle) * fish.radius;
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      const vx = -Math.sin(angle) * fish.radius * omega;
      const vz = Math.cos(angle) * fish.radius * omega;
      const heading = Math.hypot(vx, vz) > 1e-6 ? Math.atan2(vx, vz) : 0;
      const ground = groundHeightAt(x, z, islandList);
      const yBase = Math.max(ground + AMBIENT_FISH_SEABED_CLEARANCE, AMBIENT_FISH_MIN_Y);
      const y = yBase + Math.sin(time * fish.bobFrequency + fish.bobPhase) * fish.bobAmplitude;
      if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(y) || !Number.isFinite(heading)) continue;
      fish.angle = angle;
      fish.phase = angle / (Math.PI * 2);
      fish.x = x;
      fish.y = y;
      fish.yBase = yBase;
      fish.z = z;
      fish.heading = heading;
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, heading, 0);
      dummy.scale.setScalar(fish.scale);
      dummy.updateMatrix();
      ambientFishMesh.setMatrixAt(i, dummy.matrix);
    }
    ambientFishMesh.instanceMatrix.needsUpdate = true;
  }

  // 初始化即写入 t=0 的合法矩阵（未调用 update 前也可安全显示）。
  writeGulls(0);
  writeTurtles(0);
  writeAmbientFish(0);
  initialized = true;

  function update(time, dt) {
    if (disposed || !initialized) return getStats();
    if (!Number.isFinite(time) || !Number.isFinite(dt) || dt < 0) return getStats();
    lastTime = time;
    lastDt = dt;
    updateCount += 1;
    uTime.value = time;
    writeGulls(time);
    writeTurtles(time);
    writeAmbientFish(time);
    return getStats();
  }

  function getStats() {
    const gullTriangles = gullGeometry.userData.triangles ?? triangleCountOf(gullGeometry);
    const shadowTriangles = shadowGeometry.userData.triangles ?? triangleCountOf(shadowGeometry);
    const turtleTriangles = turtleGeometry ? (turtleGeometry.userData.triangles ?? triangleCountOf(turtleGeometry)) : 0;
    const fishTriangles = ambientFishGeometry ? triangleCountOf(ambientFishGeometry) : 0;
    const turtleInstances = turtleMesh ? turtleMesh.count : 0;
    const fishInstances = ambientFishMesh ? ambientFishMesh.count : 0;
    const mainTriangles = gullTriangles * gullMesh.count + shadowTriangles * shadowMesh.count
      + turtleTriangles * turtleInstances + fishTriangles * fishInstances;
    const underwaterTriangles = turtleTriangles * turtleInstances + fishTriangles * fishInstances;
    return {
      seed: safeSeed,
      gullCount: gulls.length,
      turtleCount: turtles.length,
      ambientFishCount: ambientFish.length,
      gullMeshCount: gullMesh ? 1 : 0,
      gullShadowMeshCount: shadowMesh ? 1 : 0,
      turtleMeshCount: turtleMesh ? 1 : 0,
      ambientFishMeshCount: ambientFishMesh ? 1 : 0,
      gullShadowCount: shadowMesh ? shadowMesh.count : 0,
      aboveWater: {
        gulls: gullMesh.userData.aboveWater === true,
        gullShadows: shadowMesh.userData.aboveWater === true,
        turtles: turtleMesh?.userData.aboveWater === true,
        ambientFish: ambientFishMesh?.userData.aboveWater === true,
      },
      triangles: {
        gull: gullTriangles,
        gullShadow: shadowTriangles,
        turtle: turtleTriangles,
        ambientFish: fishTriangles,
        main: mainTriangles,
        underwater: underwaterTriangles,
      },
      drawCalls: {
        main: (gullMesh ? 1 : 0) + (shadowMesh ? 1 : 0) + (turtleMesh ? 1 : 0) + (ambientFishMesh ? 1 : 0),
        underwater: (turtleMesh ? 1 : 0) + (ambientFishMesh ? 1 : 0),
      },
      // 派生相位口径（与 Shader 一致）：getState 中 gulls[].flapPhase / turtles[].finPhaseLive。
      derived: {
        gullFlapSpeed: GULL_FLAP_SPEED,
        turtleFinSpeed: TURTLE_FIN_SPEED,
        gullFlapPhase: 'time * 5.2 + wingPhase',
        turtleFinPhaseLive: 'time * 2.1 + finPhase',
      },
      lastTime,
      lastDt,
      updated: updateCount > 0,
      updateCount,
      disposed,
    };
  }

  function getState() {
    const gullGround = gulls.map(gull => groundHeightAt(gull.x, gull.z, islandList));
    const gullShore = gulls.map(gull => shoreDistanceAt(gull.x, gull.z, islandList));
    return {
      time: lastTime,
      updatedAt: lastTime,
      seed: safeSeed,
      gulls: gulls.map(gull => ({
        index: gull.index,
        route: gull.route,
        routeId: gull.routeId,
        position: { x: gull.x, y: gull.y, z: gull.z },
        x: gull.x,
        y: gull.y,
        z: gull.z,
        heading: gull.heading,
        theta: gull.theta,
        distance: gull.distance,
        phase: gull.phase,
        phaseOffset: gull.phaseOffset,
        speed: GULL_SPEED,
        wingPhase: gull.wingPhase,
        flapPhase: lastTime * GULL_FLAP_SPEED + gull.wingPhase,
        altitudeBase: gull.altitudeBase,
        altitudeAmplitude: gull.altitudeAmplitude,
        scale: gull.scale,
        groundHeight: gullGround[gull.index],
        aboveGround: gull.y - gullGround[gull.index],
        shoreDistance: gullShore[gull.index],
        overWater: gullGround[gull.index] <= 0,
      })),
      gullShadows: gullShadows.map(shadow => ({
        index: shadow.index,
        position: { x: shadow.x, y: shadow.y, z: shadow.z },
        x: shadow.x,
        y: shadow.y,
        z: shadow.z,
        heading: shadow.heading,
        scaleX: shadow.scaleX,
        scaleZ: shadow.scaleZ,
        alpha: shadow.alpha,
        opacity: shadow.opacity,
      })),
      turtles: turtles.map(turtle => ({
        index: turtle.index,
        bedId: turtle.bedId,
        island: turtle.island,
        islandType: turtle.islandType,
        centerX: turtle.centerX,
        centerZ: turtle.centerZ,
        center: { x: turtle.centerX, z: turtle.centerZ },
        radius: turtle.radius,
        radiusMax: turtle.radiusMax,
        position: { x: turtle.x, y: turtle.y, z: turtle.z },
        x: turtle.x,
        y: turtle.y,
        yBase: turtle.yBase,
        z: turtle.z,
        heading: turtle.heading,
        angle: turtle.angle,
        phase: turtle.phase,
        phaseOffset: turtle.phaseOffset,
        speed: TURTLE_SPEED,
        finPhase: turtle.finPhase,
        finPhaseLive: lastTime * TURTLE_FIN_SPEED + turtle.finPhase,
        scale: turtle.scale,
        shoreMin: turtle.shoreMin,
        shoreMax: turtle.shoreMax,
        shoreDistance: shoreDistanceAt(turtle.x, turtle.z, islandList),
        groundHeight: groundHeightAt(turtle.x, turtle.z, islandList),
      })),
      ambientFish: ambientFish.map(fish => ({
        index: fish.index,
        group: fish.group,
        siteX: fish.siteX,
        siteZ: fish.siteZ,
        site: { x: fish.siteX, z: fish.siteZ },
        position: { x: fish.x, y: fish.y, z: fish.z },
        x: fish.x,
        y: fish.y,
        yBase: fish.yBase,
        z: fish.z,
        heading: fish.heading,
        angle: fish.angle,
        phase: fish.phase,
        phaseOffset: fish.phaseOffset,
        radius: fish.radius,
        speed: fish.speed,
        direction: fish.direction,
        scale: fish.scale,
        color: fish.color,
        colorHex: fish.color.replace('#', '').toLowerCase(),
      })),
      routes: GULL_ROUTES.map((route, index) => ({ ...route, length: routeSamplers[index].length })),
      turtleRoutes: turtleBeds.map(bed => ({
        bedId: bed.bedId,
        island: bed.islandName,
        islandType: bed.islandType,
        centerX: bed.centerX,
        centerZ: bed.centerZ,
        radius: bed.radius,
        radiusMax: bed.radiusMax,
        shoreMin: bed.shoreMin,
        shoreMax: bed.shoreMax,
      })),
      fishSites: AMBIENT_FISH_SITES.map(site => ({ ...site })),
    };
  }

  function setGullEventOverride(next) {
    if (!next || typeof next !== 'object' || Array.isArray(next)) return false;
    const { schoolId, x, z, startTime } = next;
    if (!Number.isInteger(schoolId) || schoolId < 1 || schoolId > 5
      || !Number.isFinite(x) || !Number.isFinite(z)
      || Math.abs(x) > GULL_EVENT_BOUND || Math.abs(z) > GULL_EVENT_BOUND
      || !Number.isFinite(startTime) || startTime < 0) return false;
    if (gullEventExiting) return false;
    if (gullEventOverride && gullEventOverride.schoolId !== schoolId) return false;
    gullEventOverride = { schoolId, x, z, startTime };
    return true;
  }

  function clearGullEventOverride(schoolId) {
    if (!gullEventOverride || gullEventOverride.schoolId !== schoolId) return false;
    if (gullEventActive) {
      for (const gull of gulls) {
        if (gull.eventSlot < 0) continue;
        gull.eventFromX = gull.x;
        gull.eventFromZ = gull.z;
        gull.eventFromHeading = gull.heading;
        gull.eventFromTheta = gull.theta;
        gull.eventFromDistance = gull.distance;
        gull.eventFromPhase = gull.phase;
      }
      gullEventExitStart = lastTime;
      gullEventExiting = true;
    }
    gullEventOverride = null;
    gullEventActive = false;
    return true;
  }

  function getGullEventOverride() {
    return gullEventOverride ? { ...gullEventOverride } : null;
  }

  // 新局彻底复位：同时清掉活动覆盖与两秒返回过渡，并立即重写默认海鸥/影子。
  // 普通事件提前清理仍使用 clearGullEventOverride() 的平滑返回。
  function resetGullEventOverride(time) {
    const safeTime = Number.isFinite(time) ? time : lastTime;
    gullEventOverride = null;
    gullEventExiting = false;
    gullEventExitStart = 0;
    gullEventActive = false;
    lastTime = safeTime;
    uTime.value = safeTime;
    writeGulls(safeTime);
    return true;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const mesh of [gullMesh, shadowMesh, turtleMesh, ambientFishMesh]) {
      if (!mesh) continue;
      world?.remove(mesh);
      mesh.dispose();
    }
    gullGeometry.dispose();
    gullMaterial.dispose();
    shadowGeometry.dispose();
    shadowMaterial.dispose();
    turtleGeometry?.dispose();
    turtleMaterial?.dispose();
    // 背景鱼影的 geometry/material 属于 fishSystem（共享），只释放自己的 instanceMatrix/instanceColor。
  }

  return {
    update,
    getStats,
    getState,
    dispose,
    meshes: {
      gulls: gullMesh,
      gullShadows: shadowMesh,
      turtles: turtleMesh,
      ambientFish: ambientFishMesh,
    },
    uTime,
    seed: safeSeed,
    setGullEventOverride,
    clearGullEventOverride,
    getGullEventOverride,
    resetGullEventOverride,
  };
}

export { mulberry32, triangleCountOf };
