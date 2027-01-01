import * as THREE from 'three';
import { BOAT_LENGTH } from '../game/boat.js';
import { BOAT_MODEL_PATH, BOAT_VISUAL_SCALE } from '../game/boat-model.js';
import { PALM_MODEL_PATH } from '../game/palm-model.js';
import { createIslandOutline, getIslandOutlineRadius, ISLAND_LAYOUTS, ISLAND_SHORE } from '../game/scene-art.js';
import { createIslandGreenGeometry, createReliefGeometry, createShoreGeometry, groundHeightAt } from '../game/island-terrain.js';
import { HOUR_SECONDS } from './helm.js';
import { createHarborArt } from './harbor-art.js';
import { UPGRADES } from './rules-config.js';
import { fishLeft } from './voyage.js';
import { WORLD } from './world.js';

const TAU = 2 * Math.PI;
const SEA_DEEP = '#0f6f96';
const SEA_SHALLOW = '#66c3c6';
const SKY_DAY = new THREE.Color('#bfe4e8'), SKY_DUSK = new THREE.Color('#f0a468'), SKY_NIGHT = new THREE.Color('#1a2238'), SKY_STORM = new THREE.Color('#55636c');
export const BEAM_RANGE = 80;
export const LAMP_HEIGHT = 4.25;
const clamp01 = x => Math.max(0, Math.min(1, x));

// 俯角候选可由构建环境变量 VITE_V4_VIEW_PITCH（度）覆盖，用于同场景对比 48° / 42° / 38°；正式值取任务书 §10 的 45–50° 下沿。
const VIEW_BEARING = Math.PI / 5, DEFAULT_VIEW_PITCH = 46;
const VIEW_PITCH = Math.min(60, Math.max(30, Number(import.meta.env?.VITE_V4_VIEW_PITCH) || DEFAULT_VIEW_PITCH)) * Math.PI / 180;
const SIN_PITCH = Math.sin(VIEW_PITCH), COS_PITCH = Math.cos(VIEW_PITCH);
export const CAREER_CAMERA_LAG_LIMIT = 1.5;
// 页面在画布层翻转水平轴，使航海世界的北 +Z、东 +X 对应正常左右舵；HUD/海图不翻转。
const viewRightX = Math.cos(VIEW_BEARING), viewRightZ = -Math.sin(VIEW_BEARING);
const viewUpX = Math.sin(VIEW_BEARING) * SIN_PITCH, viewUpZ = Math.cos(VIEW_BEARING) * SIN_PITCH;
// 船首前 30 格（单测口径）/ 31 格（烟测口径）加镜头滞后，必须落在三段 HUD 之下并留余量：
// 顶部罗盘带实测底边 106 px；屏边灯塔标签中心离边 ≥ 122 px、半高 13.5 px；单测另要求 32.65 格在 |y| < .78 内。
// 三项都只和 sin(俯角) 成正比，所以低俯角能换到更大放大。
const AHEAD_CLEARANCE = BOAT_LENGTH / 2 + 30, COMPASS_BAND = 106 + 6, LIGHT_BAND = 122 + 13.5 + 3;

export function getCareerCameraPose({ x, z }, width, height) {
  // 固定看向一个世界方向，只平移跟住船；船艏与操作坐标不变。
  const half = Math.max(480, height) / 2, clear = AHEAD_CLEARANCE + CAREER_CAMERA_LAG_LIMIT;
  const back = 45, halfHeight = SIN_PITCH * Math.max(clear / .78,
    half * (clear + 1) / (half - COMPASS_BAND), half * clear / (half - LIGHT_BAND));
  const target = [x, 0, z];
  const eye = [x - Math.sin(VIEW_BEARING) * back, back * Math.tan(VIEW_PITCH), z - Math.cos(VIEW_BEARING) * back];
  return { eye, target, halfHeight, halfWidth: halfHeight * width / height };
}

export function createCareerCameraFollow() {
  let x, z, lastX, lastZ, lastClock, lastDock;
  // 以游戏时间缓追位置，不过滤船舵。滞后上限保证船头净视野，跳位置时不拖着海面扫过去。
  const jump = 8, timeConstant = .16;
  return ({ boat, clock, docked }, width, height) => {
    if (lastClock === undefined || docked !== lastDock || clock < lastClock
        || Math.hypot(boat.x - lastX, boat.z - lastZ) > jump) {
      ({ x, z } = boat);
    } else if (clock > lastClock) {
      const alpha = -Math.expm1(-(clock - lastClock) * HOUR_SECONDS / timeConstant);
      x += (boat.x - x) * alpha;
      z += (boat.z - z) * alpha;
      const dx = x - boat.x, dz = z - boat.z, lag = Math.hypot(dx, dz);
      if (lag > CAREER_CAMERA_LAG_LIMIT) {
        x = boat.x + dx * CAREER_CAMERA_LAG_LIMIT / lag;
        z = boat.z + dz * CAREER_CAMERA_LAG_LIMIT / lag;
      }
    }
    lastClock = clock; lastDock = docked; lastX = boat.x; lastZ = boat.z;
    return getCareerCameraPose({ x, z }, width, height);
  };
}

export function projectCareerGround({ target, halfWidth, halfHeight }, { x, z }, elevation = 0) {
  const dx = x - target[0], dz = z - target[2];
  return { x: (dx * viewRightX + dz * viewRightZ) / halfWidth,
    y: (dx * viewUpX + dz * viewUpZ + elevation * COS_PITCH) / halfHeight };
}

export function getCareerLighthousePosition(island) {
  const heading = island.dock.angle - Math.PI / 4;
  const bearing = (Math.PI / 2 - heading + TAU) % TAU;
  const shore = getIslandOutlineRadius(island.radius * ISLAND_SHORE.shoreBeach, island.seed, bearing, island.type);
  const radius = shore + (island.id === 'home' ? 18 : 12);
  return { x: island.x + Math.sin(heading) * radius, z: island.z + Math.cos(heading) * radius };
}

export function getCareerLightState({ clock, friends = [], upgrades }) {
  const hour = ((clock % 24) + 24) % 24;
  return {
    night: hour < 4 || hour >= 20,
    shipRange: UPGRADES.light.values[upgrades?.light ?? 0],
    beacons: WORLD.islands.filter(({ id }) => id === 'home' || friends.includes(id)).map(({ id }) => id),
  };
}

// 昼夜与光照方向只看时钟和风暴，不看发现、建交等进度。
// 黄昏太阳压低到视线方位附近，海面高光才会聚成一条朝镜头来的金色反射带；夜里换成月光。
const fromAzEl = (azimuth, elevation) => {
  const e = elevation * Math.PI / 180;
  return [Math.sin(azimuth) * Math.cos(e), Math.sin(e), Math.cos(azimuth) * Math.cos(e)];
};
const SUN_DAY = fromAzEl(VIEW_BEARING + .42, 50), SUN_DUSK = fromAzEl(VIEW_BEARING + .08, 11), MOON_NIGHT = fromAzEl(VIEW_BEARING + .8, 40);
export function getCareerDaylight({ clock, storm = 0 }) {
  const hour = ((clock % 24) + 24) % 24;
  const night = hour < 4 || hour >= 20 ? 1 : 0, s = clamp01(Number(storm) || 0);
  const darkness = Math.max(night, s);
  const sunset = 1 - clamp01(Math.abs(hour - 19) / 2.5);
  const dusk = sunset * (1 - darkness);
  const mix3 = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
  const sun = mix3(mix3(SUN_DAY, SUN_DUSK, sunset), MOON_NIGHT, night);
  const length = Math.hypot(...sun);
  return { hour, night, storm: s, darkness, dusk, sun: sun.map(v => v / length) };
}

// 三画布海平面对角半径约 75–97 格。保留船首 30 格内的完整港景，远景只减细节，不动导航。
export const ISLAND_LOD = Object.freeze({ near: 40, mid: 54, far: 600 });
export function careerIslandLevel(distanceToShore) {
  return distanceToShore < ISLAND_LOD.near ? 'near' : distanceToShore < ISLAND_LOD.mid ? 'mid' : distanceToShore < ISLAND_LOD.far ? 'far' : null;
}

// 同组波相同时驱动网格、法线和漂浮物；船身附近抑制大浪，避免整艘小船周期性吞没。
const SWELLS = [[.24, .27, 1.75, .34], [-.47, .13, -1.25, .16], [.76, .51, 2.45, .075]];
const SEA_HALF_SIZE = 220, SEA_SEGMENTS = 64;
const meshSpacing = 2 * SEA_HALF_SIZE / SEA_SEGMENTS;
const seaFocus = p => p * (.065 + .935 * Math.abs(p) / SEA_HALF_SIZE);
// 陆地相交的三角面可能由岸外顶点插值；安全带至少覆盖最长网格对角线。
const SHORE_MESH_PAD = Math.ceil(Math.SQRT2 * (SEA_HALF_SIZE - seaFocus(SEA_HALF_SIZE - meshSpacing)));
const SHORE_WAVE_FADE = 18;
const waveGuards = WORLD.islands.map(({x,z,radius,seed,type,dockBarrier}) => {
  const shore = createIslandOutline(radius * ISLAND_SHORE.shoreOuter, seed, 48, type);
  const green = createIslandOutline(radius * ISLAND_SHORE.shoreInner, seed + 1, 48, type);
  const land = Math.max(...[...shore,...green].map(p => Math.hypot(p.x,p.z)));
  const dock = Math.max(Math.hypot(dockBarrier.ax-x,dockBarrier.az-z), Math.hypot(dockBarrier.bx-x,dockBarrier.bz-z)) + dockBarrier.halfWidth;
  return { x, z, radius: Math.max(land, dock) + 1 };
});
const WAVE_SHADER = /* glsl */`
  uniform vec3 waveGuards[${waveGuards.length}];
  float offshoreWave(vec2 p, float pad) {
    float coastGap = 4400.;
    for (int i = 0; i < ${waveGuards.length}; i++) {
      coastGap = min(coastGap, distance(p, waveGuards[i].xy) - waveGuards[i].z);
    }
    return smoothstep(pad, pad + ${SHORE_WAVE_FADE}.0, coastGap);
  }
  vec3 seaSurface(vec2 p, vec2 boat, float time, float wave) {
    // x 为浪高，yz 为解析坡度（网格顶点位移与片元法线共用同一组波）。
    vec3 surface = vec3(0.);
    ${SWELLS.map(([kx, kz, rate, amplitude], i) => /* glsl */`
      vec2 k${i} = vec2(${kx}, ${kz});
      float phase${i} = dot(k${i}, p) - ${rate < 0 ? `(${rate})` : rate} * time;
      surface += ${amplitude} * vec3(sin(phase${i}), k${i} * cos(phase${i}));`).join('')}
    return surface * (.58 + wave * .21) * mix(.28, 1., smoothstep(2.5, 8., distance(p, boat)));
  }
`;

export function sampleCareerSeaHeight(x, z, time, wave, boat) {
  const t = clamp01((Math.hypot(x - boat.x, z - boat.z) - 2.5) / 5.5);
  const damp = .28 + .72 * t * t * (3 - 2 * t);
  let height = 0;
  for (const [kx, kz, rate, amplitude] of SWELLS) height += amplitude * Math.sin(kx * x + kz * z - rate * time);
  const coastGap = Math.min(...waveGuards.map(guard => Math.hypot(x-guard.x,z-guard.z) - guard.radius));
  const offshore = clamp01((coastGap - SHORE_MESH_PAD) / SHORE_WAVE_FADE);
  return height * (.58 + wave * .21) * damp * offshore * offshore * (3 - 2 * offshore);
}

// 未受船身压浪抑制的涌浪坡度：船体姿态跟着真实浪面起伏，但吃水仍按 sampleCareerSeaHeight 贴合。
function careerSwellSlope(x, z, time, wave) {
  const sx = [0, 0], scale = .58 + wave * .21;
  for (const [kx, kz, rate, amplitude] of SWELLS) {
    const slope = amplitude * Math.cos(kx * x + kz * z - rate * time) * scale;
    sx[0] += kx * slope; sx[1] += kz * slope;
  }
  return sx;
}

const WAKE_COUNT = 9, WAKE_SECONDS = 2.2, WAKE_INTERVAL = .26;
// 巡航 V 形尾迹：更长的寿命和点数，着色器沿相邻两点连线画连续的臂。
export const WAKE_TRAIL = Object.freeze({ count: 24, seconds: 7, interval: .28 });
export function createCareerWake({ count = WAKE_COUNT, seconds = WAKE_SECONDS, interval = WAKE_INTERVAL } = {}) {
  const points = Array.from({ length: count }, () => new THREE.Vector4(0, 0, 0, 0));
  // meta.x 归一化船速，meta.y 年龄占比（0 新、1 将消散）。
  const meta = points.map(() => new THREE.Vector2(0, 1));
  const stamps = points.map(() => ({ time: -Infinity, strength: 0 }));
  let laid = 0, last = -Infinity, lastX = 0, lastZ = 0, lastTime = -Infinity;
  const sample = ({ x, z, speed, heading }, now, docked) => {
    if (docked || now < lastTime || Math.hypot(x - lastX, z - lastZ) > 14) {
      for (const mark of stamps) mark.time = -Infinity;
      for (const m of meta) m.set(0, 1);
      laid = 0;
      last = -Infinity;
    }
    const strength = clamp01(Math.abs(speed ?? 0) / 7);
    if (!docked && strength > .08 && now - last >= interval) {
      // 队列按时间从旧到新排列：满了就把最旧的一点挪到末尾复用。
      if (laid >= count) { points.push(points.shift()); meta.push(meta.shift()); stamps.push(stamps.shift()); }
      const i = Math.min(laid, count - 1), direction = speed < 0 ? heading + Math.PI : heading;
      points[i].set(x - Math.sin(direction) * 2.45, z - Math.cos(direction) * 2.45, direction, strength);
      stamps[i].time = last = now;
      stamps[i].strength = strength;
      laid++;
    }
    for (let i = 0; i < count; i++) {
      const mark = stamps[i];
      const fresh = clamp01(1 - (now - mark.time) / seconds);
      points[i].w = mark.strength * fresh;
      meta[i].set(fresh > 0 ? mark.strength : 0, 1 - fresh);
    }
    lastX = x; lastZ = z; lastTime = now;
    return points;
  };
  sample.meta = meta;
  return sample;
}

// 细节法线来自周期噪声纹理：detailTex 存两档梯度（RG 4 格、BA 16 格），noiseTex 存四档噪声值（供泡沫、浅海边界、尾迹破碎）。
// 梯度场每格一个波瓣，不能当噪声值用；两层不同尺度、不同旋转、不同滚速叠加后没有可见周期。
export function createSeaNoiseTextures(size = 256) {
  const lattice = (n, salt) => {
    const values = new Float32Array(n * n);
    let seed = (n * 7919 + salt) >>> 0;
    for (let i = 0; i < values.length; i++) {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      values[i] = .12 + .76 * (((t ^ (t >>> 14)) >>> 0) / 4294967296);
    }
    return values;
  };
  const smooth = t => t * t * (3 - 2 * t), slope = t => 6 * t * (1 - t);
  const sample = (values, n, x, y) => {
    const fx = x * n, fy = y * n, ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
    const v = (i, j) => values[((iy + j) % n) * n + ((ix + i) % n)];
    const a = (1 - smooth(ty)) * (v(1, 0) - v(0, 0)) + smooth(ty) * (v(1, 1) - v(0, 1));
    const b = (1 - smooth(tx)) * (v(0, 1) - v(0, 0)) + smooth(tx) * (v(1, 1) - v(1, 0));
    const value = (1 - smooth(tx)) * ((1 - smooth(ty)) * v(0, 0) + smooth(ty) * v(0, 1)) + smooth(tx) * ((1 - smooth(ty)) * v(1, 0) + smooth(ty) * v(1, 1));
    return [slope(tx) * a, slope(ty) * b, value];
  };
  const gradientCells = [4, 16], gradientTables = gradientCells.map((n, i) => lattice(n, 31 * i + 7));
  const valueCells = [4, 16, 7, 23], valueTables = valueCells.map((n, i) => lattice(n, 101 * i + 13));
  const gradientData = new Uint8Array(size * size * 4), valueData = new Uint8Array(size * size * 4);
  const encode = (g, n) => Math.round(255 * clamp01(.5 + g / (3 * n)));
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const x = (i + .5) / size, y = (j + .5) / size, at = (j * size + i) * 4;
    const low = sample(gradientTables[0], gradientCells[0], x, y), high = sample(gradientTables[1], gradientCells[1], x, y);
    gradientData[at] = encode(low[0], gradientCells[0]); gradientData[at + 1] = encode(low[1], gradientCells[0]);
    gradientData[at + 2] = encode(high[0], gradientCells[1]); gradientData[at + 3] = encode(high[1], gradientCells[1]);
    for (let c = 0; c < 4; c++) valueData[at + c] = Math.round(255 * sample(valueTables[c], valueCells[c], x, y)[2]);
  }
  const texture = data => {
    const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.minFilter = t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    return t;
  };
  return { detail: texture(gradientData), noise: texture(valueData) };
}

const WATER_VERTEX = /* glsl */`
  #include <common>
  #include <fog_pars_vertex>
  #include <shadowmap_pars_vertex>
  varying vec3 vWorld;
  uniform vec2 boat, bow;
  uniform float time, wave, motion;
  ${WAVE_SHADER}
  void main() {
    vec4 p = modelMatrix * vec4(position, 1.);
    vec2 world = p.xz;
    float waveLift = seaSurface(world, boat, time, wave).x;
    vec2 offset = world - boat;
    if (dot(offset, offset) < 18.) {
      float along = dot(offset, bow) * sign(motion);
      float side = abs(dot(offset, vec2(bow.y, -bow.x)));
      float bowFace = 1. - smoothstep(.12, .70, abs(along - (2.68 - .70 * side)));
      waveLift += .30 * abs(motion) * bowFace * (1. - smoothstep(.48, 2.1, side));
    }
    // 细节网格边缘位移归零，外缘三角面不翘起。
    float edge = 1. - smoothstep(${SEA_HALF_SIZE - 40}.0, ${SEA_HALF_SIZE}.0, max(abs(position.x), abs(position.y)));
    p.y += waveLift * offshoreWave(world, ${SHORE_MESH_PAD}.0) * edge;
    vWorld = p.xyz;
    vec4 mvPosition = viewMatrix * p;
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
    vec4 worldPosition = p;
    vec3 transformedNormal = normalMatrix * normal;
    #include <shadowmap_vertex>
  }
`;
// 尾迹条带：沿折线各段取"到线段（含端点圆帽）的距离"，相邻段在弯道上自然衔接，不会各自画出长线。
const ribbonGLSL = (name, count, width0, width1, intensity) => /* glsl */`
      for (int i = 0; i < ${count - 1}; i++) {
        vec4 a = ${name}[i], b = ${name}[i + 1];
        if (a.w <= 0. || b.w <= 0.) continue;
        vec2 ab = b.xy - a.xy;
        float len2 = dot(ab, ab);
        if (len2 < 1e-5) continue;
        float ageMax = max(a.z, b.z), reach = ${width0} + ${width1} * ageMax + .6;
        if (distance(p, (a.xy + b.xy) * .5) > sqrt(len2) * .5 + reach) continue;
        float t = clamp(dot(p - a.xy, ab) / len2, 0., 1.);
        vec2 toP = p - a.xy - ab * t;
        if (dot(toP, toP) > reach * reach) continue;
        float age = mix(a.z, b.z, t), strength = mix(a.w, b.w, t);
        float band = 1. - smoothstep((${width0} + ${width1} * age) * .55, ${width0} + ${width1} * age, length(toP));
        foam = max(foam, band * (${intensity}) * strength * (.55 + .45 * n));
      }
`;
// 噪声值域为 .12–.88，取最高的一小段作为近船雨点。
export const RAIN_POINT_START = .80, RAIN_POINT_END = .87;
const WATER_FRAGMENT = /* glsl */`
  #include <common>
  #include <packing>
  #include <fog_pars_fragment>
  #include <shadowmap_pars_fragment>
  varying vec3 vWorld;
  uniform vec2 boat, bow, windDir, sunSide;
  uniform vec3 deepColor, shallowColor, skyTint, duskColor, sunDir, sunColor, foamColor, nightTint, viewDir;
  uniform float time, wave, darkness, night, storm, rain, lampRange, warmth, motion, specPower, specStrength;
  uniform sampler2D detailTex, noiseTex;
  uniform vec4 shore[4], beacon[4], wake[${WAKE_COUNT}], trail[${WAKE_TRAIL.count}], trailArmL[${WAKE_TRAIL.count}], trailArmR[${WAKE_TRAIL.count}];
  ${WAVE_SHADER}
  vec2 inHullFrame(vec2 offset, vec2 forward) {
    return vec2(dot(offset, vec2(forward.y, -forward.x)), dot(offset, forward));
  }
  mat2 rot2(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
  void main() {
    vec2 p = vWorld.xz;
    float d = distance(p, boat);
    float offshore = offshoreWave(p, 0.);
    vec3 surface = seaSurface(p, boat, time, wave) * mix(.24, 1., offshore);
    float nearDetail = 1. - smoothstep(9., 28., d);
    float midDetail = 1. - smoothstep(30., 115., d);
    float weather = clamp(wave / 4.6, 0., 1.);
    // 两层不同尺度、不同走向的噪声沿风向滚动：粗层各向同性，细层顺风向拉长成波纹；近船保留高频，远海只剩低频起伏。
    vec2 flow = windDir * time;
    vec2 windFrame = rot2(-atan(windDir.x, windDir.y)) * p;
    vec4 t1 = texture2D(detailTex, (p - flow * 1.35) / 17.0);
    vec4 t2 = texture2D(detailTex, (rot2(.55) * windFrame - flow * 2.4) / vec2(9.0, 4.2));
    vec4 nv = texture2D(noiseTex, (p - flow * .9) / 23.0);
    float n = nv.r, nf = texture2D(noiseTex, (rot2(.83) * p - rot2(-.4) * flow * 2.2) / 7.1).g;
    vec2 fine = (t1.zw - .5) * 1.7 + (t2.xy - .5) * 1.4 + (t2.zw - .5) * (.8 * nearDetail);
    vec2 slope = surface.yz * 2.6 + ((t1.xy - .5) * .9 + fine * mix(.16, .62, midDetail)) * (.55 + .45 * weather);
    vec3 N = normalize(vec3(-slope.x, 1., -slope.y));
    vec3 Nswell = normalize(vec3(-surface.y * 2.6, 1., -surface.z * 2.6));
    // 高光只认幅度很小的细坡度：只有最陡的细波正对半程向量时才闪，才是碎金而不是大块亮斑。
    vec3 Nfine = normalize(vec3(-fine.x * .22, 1., -fine.y * .22));
    // 正交相机所有光线平行：视线方向是常量，不能用相机位置减片元位置（否则边缘高光会偏成一个大圆斑）。
    vec3 V = viewDir;
    vec3 L = sunDir;
    vec3 H = normalize(L + V);
    float ndl = max(dot(Nswell, L), 0.), ndh = max(dot(Nfine, H), 0.), ndhSwell = max(dot(Nswell, H), 0.);
    float shadow = getShadow(directionalShadowMap[0], directionalLightShadows[0].shadowMapSize, directionalLightShadows[0].shadowIntensity, directionalLightShadows[0].shadowBias, directionalLightShadows[0].shadowRadius, vDirectionalShadowCoord[0]);

    // 浅海：椭圆按噪声扰动边界，岸脚再叠一层极浅色，不成生硬色块。
    float coast = 300.;
    for (int i = 0; i < 4; i++) {
      vec2 offset = p - shore[i].xy;
      coast = min(coast, length(offset * vec2(1., shore[i].w)) - shore[i].z);
    }
    float wobble = (n - .5) * 6. + (nf - .5) * 2.5;
    float shallows = 1. - smoothstep(0., 24., coast + wobble);
    float shelf = 1. - smoothstep(-2., 9., coast + wobble * .6);
    vec3 base = mix(deepColor, shallowColor, shallows);
    base = mix(base, shallowColor * 1.18 + vec3(.06, .05, .01), shelf * .7);

    float amp = .58 + wave * .21;
    float crest = smoothstep(.05, .42, surface.x / amp);
    // 浪峰透出青绿，风暴里波谷压暗、波峰提亮，涌浪的起伏靠明暗读出来。
    base += vec3(.03, .13, .14) * crest * (.55 + .45 * weather);
    base *= 1. - .28 * weather * (1. - crest);

    // 水面近乎镜面：环境光为主体；方向光只给涌浪朝阳面一层中性明暗（不染色），让大浪靠明暗读出来。
    vec3 color = base * (mix(.78, .58, weather) * mix(1., .58, night) + .16 * ndl * shadow * mix(1.1, .5, night));
    // 天色反射：46° 视角下水面的菲涅尔反射很弱，只给背向镜头的坡面一点天色，远海再向天色过渡形成大气透视。
    float fres = pow(1. - max(dot(N, V), 0.), 3.);
    color = mix(color, skyTint, .03 + fres * .08 + .14 * smoothstep(18., 95., d));
    // 细波纹的亮度纹理：不靠泡沫也能看出水面的细碎起伏，远海减弱。
    color *= 1. + .11 * (nf - .5) * 2. * mix(.35, 1., midDetail);
    // 太阳 / 月亮的颜色只出现在反射带里：细尺度法线给出闪烁碎金，涌浪法线给出宽而弱的底光（只在黄昏）；
    // 白天带很宽且稀疏，黄昏收成一条沿太阳方位的窄金色反射带，夜里是淡淡的月光。
    float lateral = dot(p - boat, sunSide);
    float crossPath = lateral / mix(120., 18., warmth);
    float path = exp(-crossPath * crossPath);
    float glint = pow(ndh, specPower) + pow(ndhSwell, specPower * .35) * .50 * warmth;
    color += sunColor * glint * path * specStrength * shadow;
    // 黄昏反射带：带内所有涌浪朝阳面都染上金色，和带外的紫蓝海面形成明确的方向感。
    color += duskColor * path * warmth * (.10 + .26 * crest + .45 * pow(ndhSwell, 12.));

    // 白浪：以顺风拉丝的噪声值为主、浪峰与陡度为辅；好天几乎不出，风暴增多但被距离和噪声压住，不铺满画面。
    vec2 streakSample = texture2D(noiseTex, (windFrame - vec2(time * 2.6, 0.)) / vec2(14.0, 2.6)).ba;
    float streak = streakSample.x * .65 + streakSample.y * .35;
    float steep = length(slope);
    float capT = mix(1.32, .56, weather);
    float caps = smoothstep(capT, capT + .09, crest * .28 + steep * .16 + (streak - .5) * 1.25 + (n - .5) * .35);
    caps *= mix(1., .25, smoothstep(14., 70., d)) * (.35 + .65 * smoothstep(.2, .7, nf)) * (.55 + .45 * weather);
    float foam = caps;

    float thrust = abs(motion);
    if (d < 30.) {
      vec2 local = inHullFrame(p - boat, bow);
      float hullWidth = mix(.72, .14, smoothstep(.58, 2.34, local.y));
      float edge = max(abs(local.x) - hullWidth, max(local.y - 2.32, -local.y - 2.30));
      // 吃水暗边与断续白沫同画在海面曲面上，不会像悬空的贴片。
      color *= 1. - .55 * (1. - smoothstep(-.03, .62, edge + .09 * (n - .5)));
      float wash = (1. - smoothstep(.03, .20 + thrust * .18, abs(edge - .12 - .07 * (n - .5)))) * (.18 + thrust * .62);
      foam = max(foam, wash * (.55 + .45 * smoothstep(-.4, .6, n)));
      float bowWave = 1. - smoothstep(.05, .26, abs(local.y * sign(motion) - (2.68 - .70 * abs(local.x)) + .08 * (n - .5)));
      foam = max(foam, bowWave * (1. - smoothstep(.7, 1.8, abs(local.x))) * thrust * (.35 + .45 * n));
      // 船尾湍流：短寿命，只在船艉正后方翻白。
      for (int i = 0; i < ${WAKE_COUNT}; i++) {
        if (wake[i].w <= 0.) continue;
        vec2 travel = vec2(sin(wake[i].z), cos(wake[i].z));
        if (distance(p, wake[i].xy) > 4.) continue;
        vec2 q = inHullFrame(p - wake[i].xy, travel);
        float fresh = wake[i].w;
        float churn = (1. - smoothstep(.06, .42 + fresh * .22, abs(q.x + .18 * (n - .5)))) * (1. - smoothstep(.42, 1.50, abs(q.y)));
        foam = max(foam, churn * .45 * fresh * smoothstep(-.5, .6, (n - .5) * 2. + .4 * (nf - .5) * 2.));
      }
    }
    // 巡航尾迹：沿实际航迹的三条折线（中央湍流带、左右开角约 14° 的臂），按年龄张开、变淡。
    if (d < 70.) {
      ${ribbonGLSL('trail', WAKE_TRAIL.count, '.42', '1.30', 'pow(1. - age, 2.6) * .62')}
      ${ribbonGLSL('trailArmL', WAKE_TRAIL.count, '.16', '.62', 'smoothstep(0., .08, age) * pow(1. - age, 1.4) * 1.05 * (.70 + .30 * smoothstep(.2, .75, nf))')}
      ${ribbonGLSL('trailArmR', WAKE_TRAIL.count, '.16', '.62', 'smoothstep(0., .08, age) * pow(1. - age, 1.4) * 1.05 * (.70 + .30 * smoothstep(.2, .75, nv.a))')}
    }
    // 雨点打在水面：近船细碎亮点。
    foam = max(foam, smoothstep(${RAIN_POINT_START}, ${RAIN_POINT_END}, nv.a) * rain * nearDetail * .4);

    color = mix(color, foamColor * (.55 + .45 * ndl) * mix(1., shadow, .8), clamp(foam, 0., .95));
    color *= mix(1., .26, night);
    color = mix(color, color * nightTint + vec3(.004, .006, .014), night);
    // 暗部保留冷色浪脊；不扩大船灯半径，也不提亮整片夜海或岛屿。
    color += night * vec3(.003, .012, .023) * crest * (.55 + .45 * ndl);
    float grey = dot(color, vec3(.3, .5, .2));
    color = mix(color, vec3(grey) * vec3(.62, .70, .74), storm * .7);
    color *= mix(1., .58, storm * (1. - night));
    float shipLight = (1. - smoothstep(0., lampRange, d)) * max(darkness, storm * .5);
    color += shipLight * vec3(.16, .13, .085) * (.7 + crest * .6);
    for (int i = 0; i < 4; i++) {
      vec2 fromTower = p - beacon[i].xy;
      float range = length(fromTower);
      if (range < ${BEAM_RANGE}. && beacon[i].w > 0.) {
        vec2 direction = vec2(sin(beacon[i].z), cos(beacon[i].z));
        float ray = smoothstep(.975, .999, dot(fromTower / max(range, .01), direction));
        float glow = (ray + (1. - smoothstep(0., 8., range)) * .6) * (1. - range / ${BEAM_RANGE}.);
        color += vec3(.55, .37, .13) * glow * mix(.32, 1., darkness) * (.65 + .35 * ndl);
      }
    }
    gl_FragColor = vec4(color, 1.);
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

function createSea(scene) {
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.lights, THREE.UniformsLib.fog, {
    boat: { value: new THREE.Vector2() }, bow: { value: new THREE.Vector2(0, 1) },
    windDir: { value: new THREE.Vector2(0, 1) }, sunSide: { value: new THREE.Vector2(1, 0) },
    motion: { value: 0 }, wake: { value: null }, trail: { value: null }, trailArmL: { value: null }, trailArmR: { value: null },
    deepColor: { value: new THREE.Color(SEA_DEEP) }, shallowColor: { value: new THREE.Color(SEA_SHALLOW) },
    skyTint: { value: new THREE.Color('#9fd0dc') }, duskColor: { value: new THREE.Color('#ffa65a') },
    sunDir: { value: new THREE.Vector3(0, 1, 0) }, viewDir: { value: new THREE.Vector3(0, 1, 0) }, sunColor: { value: new THREE.Color('#fff4dc') },
    foamColor: { value: new THREE.Color('#eef8f8') }, nightTint: { value: new THREE.Color('#33406a') },
    detailTex: { value: null }, noiseTex: { value: null },
    time: { value: 0 }, wave: { value: 0 }, rain: { value: 0 }, darkness: { value: 0 }, night: { value: 0 }, storm: { value: 0 },
    lampRange: { value: 14 }, warmth: { value: 0 }, specPower: { value: 600 }, specStrength: { value: .5 },
    waveGuards: { value: waveGuards.map(({x,z,radius}) => new THREE.Vector3(x,z,radius)) },
    shore: { value: WORLD.islands.map(island => new THREE.Vector4(island.x, island.z,
      island.radius * ISLAND_SHORE.shoreBeach * (island.type === 'port' ? .79 : .91), island.type === 'sand' ? 1.18 : 1)) },
    beacon: { value: WORLD.islands.map(island => {
      const position = getCareerLighthousePosition(island);
      return new THREE.Vector4(position.x, position.z, 0, 0);
    }) },
  }]);
  const textures = createSeaNoiseTextures();
  uniforms.detailTex.value = textures.detail;
  uniforms.noiseTex.value = textures.noise;
  const material = new THREE.ShaderMaterial({ uniforms, vertexShader: WATER_VERTEX, fragmentShader: WATER_FRAGMENT, lights: true, fog: true });
  const geometry = new THREE.PlaneGeometry(2 * SEA_HALF_SIZE, 2 * SEA_HALF_SIZE, SEA_SEGMENTS, SEA_SEGMENTS);
  const vertices = geometry.attributes.position;
  // 不另开一层水：网格中心密、外缘疏，单次绘制照顾水线和远海。
  for (let i = 0; i < vertices.count; i++) vertices.setXY(i, seaFocus(vertices.getX(i)), seaFocus(vertices.getY(i)));
  const sea = new THREE.Mesh(geometry, material);
  sea.rotation.x = -Math.PI / 2;
  sea.receiveShadow = true;
  scene.add(sea);
  return { sea, material, textures };
}

const standard = color => new THREE.MeshStandardMaterial({ color, roughness: .9, flatShading: true });
const place = (parent, geometry, material, x = 0, y = 0, z = 0) => {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
};
const shadowCasters = (root, cast = true, receive = true) => root.traverse(object => {
  if (object.isMesh) { object.castShadow = cast; object.receiveShadow = receive; }
});

function makeDock(island, parent, art) {
  const { dock, dockBarrier } = island;
  const length = Math.hypot(dockBarrier.bx - dockBarrier.ax, dockBarrier.bz - dockBarrier.az);
  const width = 2 * dockBarrier.halfWidth;
  const group = new THREE.Group();
  group.position.set(dock.x, 0, dock.z);
  group.rotation.y = dock.angle;
  parent.add(group);
  const deck = new THREE.InstancedMesh(art.box, art.wood, 8);
  const posts = new THREE.InstancedMesh(art.post, art.darkWood, 8);
  const pose = new THREE.Object3D();
  for (let i = 0; i < 8; i++) {
    pose.position.set(0, .47 + i % 2 * .012, length * ((i + .5) / 8 - .5));
    pose.scale.set(width, .14, length / 9);
    pose.updateMatrix();
    deck.setMatrixAt(i, pose.matrix);
    pose.position.set((i < 4 ? -1 : 1) * width * .42, .10, length * ((i % 4) / 3 - .5) * .84);
    pose.scale.setScalar(1);
    pose.updateMatrix();
    posts.setMatrixAt(i, pose.matrix);
  }
  group.add(deck, posts);
}

// 中景：平涂轮廓 + 简化房屋和栈桥，保留窗灯；远景：单张剪影，靠雾退到天色里。
const MID_RELIEF = { port: '#8f9b70', coral: '#acb6a0', rock: '#858780', sand: '#cfbf94' };
function makeIslandMid(island, art, windows) {
  const { radius, seed, type, color } = island;
  const mid = new THREE.Group();
  const flat = (ratio, material, lift, outlineSeed, segments = 48) => {
    const shape = new THREE.Shape(createIslandOutline(radius * ratio, outlineSeed, segments, type).map(({ x, z }) => new THREE.Vector2(x, -z)));
    return place(mid, new THREE.ShapeGeometry(shape), material, 0, lift).rotation.x = -Math.PI / 2;
  };
  flat(ISLAND_SHORE.shoreBeach, standard('#e2d3a6'), .05, seed);
  flat(ISLAND_SHORE.shoreInner, standard(color), .11, seed + 1);
  const relief = createIslandOutline(radius * .27, seed + 2, 16, 'natural');
  const reliefShape = new THREE.Shape(relief.map(({ x, z }) => new THREE.Vector2(x - .5, -z - 4.2)));
  place(mid, new THREE.ShapeGeometry(reliefShape), standard(MID_RELIEF[type]), 0, .16).rotation.x = -Math.PI / 2;
  const layout = island.layout ?? ISLAND_LAYOUTS[type];
  const houses = layout.houses ?? (type === 'sand' ? [{ x: 1.8, z: -2.2, scale: 1.15, wall: '#e6c28b', roof: '#d99b54', angle: .2 }] : []);
  for (const { x: px, z: pz, scale, wall, roof, angle } of houses) {
    const house = new THREE.Group();
    house.position.set(px * 1.5, .12, pz * 1.5);
    house.rotation.y = angle;
    house.scale.setScalar(scale);
    mid.add(house);
    place(house, art.box, standard(wall), 0, .9).scale.set(2.9, 1.8, 2.8);
    const cap = place(house, art.hutRoof, standard(roof), 0, 2.25);
    cap.scale.set(2.42, .9, 2.42);
    cap.rotation.y = Math.PI / 4;
    const material = standard('#4e887f');
    material.emissive.set('#ffad56');
    windows.push(material);
    place(house, art.box, material, -.63, 1.02, 1.415).scale.set(.58, .62, .05);
  }
  const plank = place(mid, art.box, art.wood, island.dock.x, .5, island.dock.z);
  plank.scale.set(1.4, .16, 8.2);
  plank.rotation.y = island.dock.angle;
  return mid;
}

function makeIsland(island, scene, art, palm, harborArt) {
  const { x, z, radius, seed, type, color } = island;
  const near = new THREE.Group(), mid = new THREE.Group(), far = new THREE.Group();
  near.position.set(x, 0, z);
  mid.position.copy(near.position);
  far.position.copy(near.position);
  scene.add(near, mid, far);
  const windows = [];
  place(near, createIslandGreenGeometry(radius, seed + 1, type, { grass: color }), art.terrain);
  place(near, createShoreGeometry(radius, seed, type, type), art.terrain);
  const relief = createReliefGeometry(radius, seed, type, type);
  const reliefMaterial = art.terrain.clone();
  reliefMaterial.color.set(relief.userData.baseColor);
  place(near, relief, reliefMaterial);
  const outline = createIslandOutline(radius * ISLAND_SHORE.shoreBeach, seed, 48, type);
  const shape = new THREE.Shape(outline.map(({ x, z }) => new THREE.Vector2(x, -z)));
  place(far, new THREE.ShapeGeometry(shape), standard(color), 0, .06).rotation.x = -Math.PI / 2;
  makeDock(island, near, art);

  const layout = island.layout ?? ISLAND_LAYOUTS[type];
  const localGround = (px, pz) => groundHeightAt(x + px, z + pz, WORLD.islands);
  harborArt.decorateIsland(island, near, localGround);
  const placements = layout.palmGroves.flatMap(grove => grove.palms).map(([px, pz, scale], i) => {
    const pose = new THREE.Object3D();
    pose.position.set(px * 1.5, localGround(px * 1.5, pz * 1.5), pz * 1.5);
    pose.rotation.y = i * 2.4;
    pose.scale.setScalar(scale);
    pose.updateMatrix();
    return pose.matrix;
  });
  palm?.traverse(part => {
    if (!part.isMesh) return;
    const instanced = new THREE.InstancedMesh(part.geometry, part.material, placements.length);
    const matrix = new THREE.Matrix4();
    placements.forEach((local, i) => instanced.setMatrixAt(i, matrix.multiplyMatrices(local, part.matrixWorld)));
    near.add(instanced);
  });
  const houses = layout.houses ?? (type === 'sand' ? [{ x: 1.8, z: -2.2, scale: 1.15, wall: '#e6c28b', roof: '#d99b54', angle: .2 }] : []);
  for (const { x: px, z: pz, scale, wall, roof, angle } of houses) {
    const house = new THREE.Group();
    house.position.set(px * 1.5, localGround(px * 1.5, pz * 1.5), pz * 1.5);
    house.scale.setScalar(scale);
    house.rotation.y = angle;
    near.add(house);
    place(house, art.box, standard(wall), 0, .9).scale.set(2.9, 1.8, 2.8);
    const cap = place(house, art.hutRoof, standard(roof), 0, 2.25);
    cap.scale.set(2.42, .9, 2.42);
    cap.rotation.y = Math.PI / 4;
    const material = standard('#4e887f');
    material.emissive.set('#ffad56');
    windows.push(material);
    place(house, art.box, material, -.63, 1.02, 1.415).scale.set(.58, .62, .05);
    place(house, art.box, material, 1.465, 1.02, -.45).scale.set(.05, .62, .58);
  }
  mid.add(makeIslandMid(island, art, windows));
  // 平涂的地形只接收阴影；房屋、棕榈、栈桥、灯塔和港边小件向水面和地面投影。
  shadowCasters(near, false, true);
  near.traverse(object => { if (object.isInstancedMesh) { object.castShadow = true; object.receiveShadow = true; } });
  for (const child of near.children) if (child.isGroup || child.isInstancedMesh) shadowCasters(child, true, true);
  shadowCasters(mid, false, false);
  shadowCasters(far, false, false);
  return { island, near, mid, far, windows };
}

export const isCareerFishSchoolVisible = (state, site) => site.kind === 'fish' && fishLeft(state, site.id) > 0;

function makeSite(site, scene, art, harborArt) {
  const group = new THREE.Group();
  group.position.set(site.x, 0, site.z);
  scene.add(group);
  const birds = [], ripples = [];
  if (site.kind === 'birds') {
    for (let i = 0; i < 3; i++) birds.push(place(group, art.wing, art.bird));
  } else if (site.kind === 'reef') {
    for (const [x, z, size] of [[0, 0, .9], [-.86, .62, .48], [.74, -.55, .52]]) {
      const boulder = place(group, art.rock, art.slate, x, .03, z);
      boulder.scale.set(size, size * .74, size * .94);
      boulder.rotation.y = x * 2;
    }
  }
  harborArt.decorateSite(site, group);
  if (site.kind === 'fish') {
    group.children[0].scale.setScalar(1.43);
    const jump = place(group, art.jump, art.fishFlash);
    return { site, group, birds, ripples, jump };
  }
  for (let i = 0; i < (site.kind === 'birds' ? 2 : 1); i++) {
    const foam = place(group, art.ripple, art.foam.clone(), 0, .24 + .03 * i, 0);
    foam.rotation.x = -Math.PI / 2;
    ripples.push(foam);
  }
  shadowCasters(group, true, false);
  return { site, group, birds, ripples };
}

export function getCareerBerthFloatPositions({ x, z, heading }) {
  const dx = Math.sin(heading), dz = Math.cos(heading);
  return [-1, 1].map(side => ({ x: x + 3.1 * dx - side * 2.7 * dz, z: z + 3.1 * dz + side * 2.7 * dx }));
}

function makeBerthFloats(scene, art) {
  return getCareerBerthFloatPositions(WORLD.islands[0].berth).map(({ x, z }) => {
    const buoy = new THREE.Group();
    buoy.position.set(x, 0, z);
    scene.add(buoy);
    place(buoy, art.tower, art.buoy, 0, .20).scale.set(.72, .64, .72);
    place(buoy, art.tower, art.buoyStripe, 0, .54).scale.set(.58, .13, .58);
    return buoy;
  });
}

function shadeWetHull(material) {
  material.onBeforeCompile = shader => {
    shader.vertexShader = 'varying float hullY;\n' + shader.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\n hullY = (modelMatrix * vec4(transformed, 1.)).y;');
    shader.fragmentShader = 'varying float hullY;\n' + shader.fragmentShader.replace('#include <color_fragment>', `
      #include <color_fragment>
      float wet = 1. - smoothstep(.045, .30, hullY);
      diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(.54, .64, .70), wet * .80);
    `);
  };
}

function makeBeacon(island, scene, art) {
  const { x, z } = getCareerLighthousePosition(island);
  const group = new THREE.Group();
  group.position.set(x, 0, z);
  scene.add(group);
  place(group, art.tower, art.darkWood, 0, .35).scale.set(1.14, .82, 1.14);
  place(group, art.tower, art.cream, 0, 2.35).scale.set(.70, 3.5, .70);
  place(group, art.tower, art.red, 0, 3.08).scale.set(.66, .67, .66);
  place(group, art.tower, art.glow, 0, LAMP_HEIGHT).scale.set(.62, .47, .62);
  place(group, art.peak, art.red, 0, 4.68).scale.set(.72, .58, .72);
  shadowCasters(group, true, true);

  const beam = new THREE.BufferGeometry();
  beam.setAttribute('position', new THREE.Float32BufferAttribute([0, LAMP_HEIGHT, 0, -10, .04, BEAM_RANGE, 10, .04, BEAM_RANGE], 3));
  beam.setAttribute('uv', new THREE.Float32BufferAttribute([.5, 0, 0, 1, 1, 1], 2));
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
    uniforms: { gain: { value: .3 }, gold: { value: new THREE.Color('#ffe6a1') } },
    vertexShader: `varying vec2 ray; void main() { ray = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
    fragmentShader: `varying vec2 ray; uniform float gain; uniform vec3 gold;
      void main() { gl_FragColor = vec4(gold, gain * (1. - ray.y) * (1. - smoothstep(0., .5, abs(ray.x - .5))));
      #include <colorspace_fragment>
      }`,
  });
  return { id: island.id, group, beam: place(group, beam, material), heading: island.dock.angle };
}

function sailFor(boat, art) {
  place(boat, art.post, art.darkWood, 0, 1.92, .83).scale.set(.55, 1.95, .55);
  const cloth = new THREE.BufferGeometry();
  cloth.setAttribute('position', new THREE.Float32BufferAttribute([
    0, 3.18, .80, 0, 1.43, .78, .91, 1.48, -.93,
    0, 3.18, .80, .91, 1.48, -.93, .89, 2.14, -.47,
  ], 3));
  cloth.computeVertexNormals();
  const fabric = art.cream.clone();
  fabric.side = THREE.DoubleSide;
  return place(boat, cloth, fabric);
}

function makeArt() {
  const wing = new THREE.BufferGeometry();
  wing.setAttribute('position', new THREE.Float32BufferAttribute([
    -1.25, .23, .06, -.46, .09, .42, 0, 0, -.09,
    0, 0, -.09, .46, .09, .42, 1.25, .23, .06,
  ], 3));
  const jump = new THREE.BufferGeometry();
  // 一条剪影同时有梭形鱼身与开叉尾，和空中海鸟、细碎白浪的轮廓不同。
  jump.setAttribute('position', new THREE.Float32BufferAttribute([
    0, 0, .80, .34, 0, .10, 0, 0, -.66,
    0, 0, .80, 0, 0, -.66, -.34, 0, .10,
    0, 0, -.60, -.42, 0, -1.11, 0, 0, -.90,
    0, 0, -.60, 0, 0, -.90, .42, 0, -1.11,
  ], 3));
  return {
    box: new THREE.BoxGeometry(), post: new THREE.CylinderGeometry(.085, .1, 1.35, 6),
    tower: new THREE.CylinderGeometry(.82, 1, 1, 8), peak: new THREE.ConeGeometry(1, 1, 8),
    hutRoof: new THREE.ConeGeometry(1, 1, 4), rock: new THREE.DodecahedronGeometry(1),
    wing, jump, ripple: new THREE.RingGeometry(.90, 1, 18, 1, .3, Math.PI * 1.42),
    terrain: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .94, side: THREE.DoubleSide }),
    wood: standard('#b37f4d'), darkWood: standard('#7e593c'), slate: standard('#849e94'), red: standard('#ab5346'),
    cream: standard('#fff0d4'), glow: new THREE.MeshBasicMaterial({ color: '#ffce78' }),
    bird: new THREE.MeshBasicMaterial({ color: '#edfff2', side: THREE.DoubleSide }),
    fishFlash: new THREE.MeshBasicMaterial({ color: '#ffe6a0', side: THREE.DoubleSide }),
    buoy: new THREE.MeshBasicMaterial({ color: '#e77d42' }),
    buoyStripe: new THREE.MeshBasicMaterial({ color: '#fff0d7' }),
    foam: new THREE.MeshBasicMaterial({ color: '#dbfff4', transparent: true, opacity: .5, depthWrite: false }),
  };
}

function animateSites(sites, state, time, darkness, wave) {
  const { boat } = state;
  for (const { site, group, birds, ripples, jump } of sites) {
    const distance = Math.hypot(site.x - boat.x, site.z - boat.z);
    group.visible = distance < 95 && (site.kind !== 'fish' || isCareerFishSchoolVisible(state, site));
    if (!group.visible) continue;
    const surface = sampleCareerSeaHeight(site.x, site.z, time, wave, boat);
    if (site.kind === 'float') group.position.y = surface;
    if (jump) {
      // 鱼群不是海面上的圈：暖色跃鱼与深色鱼身同时标出位置，波浪里仍能辨认。
      group.position.y = surface + .18;
      const phase = (time * .73 + Math.abs(site.x) * .093) % 1;
      jump.visible = phase < .68;
      const lift = Math.sin(Math.PI * phase / .68);
      jump.position.set(-1.4 + phase * 4, .16 + 1.08 * lift, -1.8 + phase * 3.8);
      jump.rotation.set(-.62 + phase * 1.56, .76 + .18 * Math.sin(time), 0, 'YXZ');
    }
    for (const [i, bird] of birds.entries()) {
      const a = time * .95 + i * TAU / 3;
      bird.position.set(5.3 * Math.cos(a), 2.6 + .53 * Math.cos(a * 3), 3.2 * Math.sin(a));
      bird.rotation.set(.27 * Math.sin(time * 12 + i), -a, .24);
      bird.visible = darkness < .8 || distance < 20;
    }
    for (const [i, ripple] of ripples.entries()) {
      const phase = (time * .65 + i * .5) % 1;
      const reef = site.kind === 'reef';
      const size = reef ? 1.3 + 1.1 * phase : 1.25 + 1.7 * phase;
      ripple.position.y = surface - group.position.y + .20 + .025 * i;
      ripple.scale.set(size, size * (reef ? .77 : .65), 1);
      ripple.material.opacity = (1 - phase) * (reef ? .64 : .45) * (darkness < .8 || reef ? 1 : .15);
    }
  }
}

const turnAngle = a => Math.atan2(Math.sin(a), Math.cos(a));

export async function createCareerV2View(canvas) {
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
  const scene = new THREE.Scene();
  const art = makeArt();
  // 远景剪影到 600 格外，远裁剪面要盖住相机到远岛的距离。
  const camera = new THREE.OrthographicCamera(-60, 60, 36, -36, .1, 1400);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  // 低成本阴影：一盏方向光、1024 贴图、跟随船的 64 格视箱；水面只接收不投射。
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const loader = new GLTFLoader();
  const base = import.meta.env?.BASE_URL ?? '/';
  const load = async path => {
    try { return (await loader.loadAsync(`${base}${path.slice(1)}`)).scene; }
    catch (error) { console.warn(`远洋场景资源未加载：${path}`, error); return null; }
  };
  const [boatModel, palm] = await Promise.all([load(BOAT_MODEL_PATH), load(PALM_MODEL_PATH)]);
  palm?.updateMatrixWorld(true);
  const { sea, material, textures } = createSea(scene);
  const uniforms = material.uniforms;
  const harborArt = createHarborArt();
  const islands = WORLD.islands.map(island => makeIsland(island, scene, art, palm, harborArt));
  const sites = WORLD.sites.map(site => makeSite(site, scene, art, harborArt));
  const beacons = WORLD.islands.map(island => makeBeacon(island, scene, art));
  const berthFloats = makeBerthFloats(scene, art);
  const boat = new THREE.Group();
  scene.add(boat);
  if (boatModel) {
    boatModel.scale.setScalar(BOAT_VISUAL_SCALE);
    const hull = boatModel.getObjectByName('Hull');
    if (hull?.isMesh) shadeWetHull(hull.material);
    shadowCasters(boatModel, true, true);
    boat.add(boatModel);
  } else {
    const hull = art.wood.clone();
    shadeWetHull(hull);
    place(boat, art.box, hull, 0, .1).scale.set(1.7, .6, 4.8);
    place(boat, art.box, art.cream, 0, .68).scale.set(1.1, .65, 1.5);
  }
  const sail = sailFor(boat, art);
  shadowCasters(sail, true, false);
  const updateWake = createCareerWake();
  const updateTrail = createCareerWake(WAKE_TRAIL);
  // 左右臂的折线顶点由 JS 按各点年龄算好（开角约 14°），着色器只画连续条带。
  const trailCenter = Array.from({ length: WAKE_TRAIL.count }, () => new THREE.Vector4(0, 0, 1, 0));
  const trailArmL = trailCenter.map(() => new THREE.Vector4(0, 0, 1, 0));
  const trailArmR = trailCenter.map(() => new THREE.Vector4(0, 0, 1, 0));
  const hemi = new THREE.HemisphereLight('#fff8df', '#4f9a92', 1.25);
  const sun = new THREE.DirectionalLight('#fff0d6', 2.12);
  sun.position.set(20, 28, -14);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  const shadowCamera = sun.shadow.camera;
  shadowCamera.left = shadowCamera.bottom = -64;
  shadowCamera.right = shadowCamera.top = 64;
  shadowCamera.near = 1;
  shadowCamera.far = 260;
  sun.shadow.bias = -.0005;
  sun.shadow.normalBias = .04;
  scene.add(hemi, sun, sun.target);
  scene.background = SKY_DAY.clone();
  scene.fog = new THREE.Fog(SKY_DAY.clone(), 90, 480);
  const sunDay = new THREE.Color('#fff3dc'), sunDusk = new THREE.Color('#ffc678'), moonNight = new THREE.Color('#9fb4e8');
  const hemiDay = new THREE.Color('#fff8df'), hemiNight = new THREE.Color('#8ea3d6');
  const groundDay = new THREE.Color('#4f9a92'), groundNight = new THREE.Color('#1d2a44');
  const waterDay = new THREE.Color('#9fd0dc'), waterDusk = new THREE.Color('#f0a878'), waterNight = new THREE.Color('#4a5a8a');
  const deepDay = new THREE.Color(SEA_DEEP), deepDusk = new THREE.Color('#153f68');
  const shipLamp = new THREE.PointLight('#ffdf9d', 16, 14, 1.1);
  shipLamp.position.set(0, 2.2, .75);
  boat.add(shipLamp);
  let width = 0, height = 0, pixelRatio = 0, disposed = false;
  const follow = createCareerCameraFollow();
  let cameraPose;
  // 船体姿态只用游戏钟推进，暂停时不摆动。
  let attitude = { pitch: 0, roll: 0, yawRate: 0, heading: null, clock: null };

  function draw(state, _realSeconds, water = {}) {
    if (disposed) return;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    cameraPose = follow(state, w, h);
    const { eye, target, halfWidth, halfHeight } = cameraPose;
    if (w !== width || h !== height || dpr !== pixelRatio) {
      renderer.setPixelRatio(dpr);
      renderer.setSize(w, h, false);
      camera.left = -halfWidth;
      camera.right = halfWidth;
      camera.top = halfHeight;
      camera.bottom = -halfHeight;
      camera.updateProjectionMatrix();
      width = w; height = h; pixelRatio = dpr;
    }
    camera.position.set(...eye);
    camera.lookAt(...target);
    uniforms.viewDir.value.set(eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]).normalize();

    const { x, z, heading, sail: isSailing, speed } = state.boat;
    // 所有视觉相位只依赖游戏钟；菜单等冻结不因真实秒数变化而追帧。
    const time = (state.clock % 1440) * HOUR_SECONDS;
    // 浪花池计时基准：单调不取模，日切回卷不会让相位跳变。
    const worldClock = state.clock * HOUR_SECONDS;
    const light = getCareerLightState(state);
    const day = getCareerDaylight({ clock: state.clock, storm: water.storm });
    const { night, storm, darkness, dusk } = day;
    const wave = Math.min(5, Math.max(0, water.wave ?? .6));
    const wind = Number(water.windFrom ?? 0);
    const motion = state.docked ? 0 : Math.sign(speed ?? 0) * clamp01(Math.abs(speed ?? 0) / 7);
    const speedNorm = clamp01(Math.abs(speed ?? 0) / 7);
    sea.position.set(x, 0, z);
    uniforms.boat.value.set(x, z);
    uniforms.bow.value.set(Math.sin(heading), Math.cos(heading));
    // 波浪顺着来风的反方向走：windFrom 是风的来向。
    uniforms.windDir.value.set(-Math.sin(wind), -Math.cos(wind));
    uniforms.motion.value = motion;
    uniforms.wake.value = updateWake(state.boat, worldClock, state.docked);
    const marks = updateTrail(state.boat, worldClock, state.docked), meta = updateTrail.meta;
    for (let i = 0; i < marks.length; i++) {
      const { x: mx, y: mz, z: direction, w } = marks[i], strength = meta[i].x, age = meta[i].y;
      const spread = .5 + 12 * strength * age, nx = Math.cos(direction) * spread, nz = -Math.sin(direction) * spread;
      trailCenter[i].set(mx, mz, age, w > 0 ? strength : 0);
      trailArmL[i].set(mx + nx, mz + nz, age, w > 0 ? strength : 0);
      trailArmR[i].set(mx - nx, mz - nz, age, w > 0 ? strength : 0);
    }
    uniforms.trail.value = trailCenter;
    uniforms.trailArmL.value = trailArmL;
    uniforms.trailArmR.value = trailArmR;
    uniforms.time.value = time;
    uniforms.wave.value = wave;
    uniforms.rain.value = clamp01(Number(water.rain ?? 0));
    uniforms.darkness.value = darkness;
    uniforms.night.value = night;
    uniforms.storm.value = storm;
    uniforms.lampRange.value = light.shipRange;
    uniforms.warmth.value = dusk;
    uniforms.sunDir.value.set(...day.sun);
    const sunAzimuth = Math.atan2(day.sun[0], day.sun[2]);
    uniforms.sunSide.value.set(Math.cos(sunAzimuth), -Math.sin(sunAzimuth));
    uniforms.skyTint.value.copy(waterDay).lerp(waterDusk, dusk).lerp(waterNight, night);
    uniforms.deepColor.value.copy(deepDay).lerp(deepDusk, dusk * .6);
    uniforms.sunColor.value.copy(sunDay).lerp(sunDusk, dusk).lerp(moonNight, night).multiplyScalar(1 - storm * .4);
    // 白天太阳高、只有对准的浪面闪；黄昏太阳低，反射带收窄加强；夜里是稀疏的月光碎金。
    uniforms.specPower.value = (600 - dusk * 540) * (1 - night) + 120 * night;
    uniforms.specStrength.value = .55 + dusk * 1.0 + night * .05;
    scene.background.copy(SKY_DAY).lerp(SKY_DUSK, dusk).lerp(SKY_NIGHT, night).lerp(SKY_STORM, storm * (1 - night) * .85);
    scene.fog.color.copy(scene.background);
    // 雾按镜头深度衰减，独立于导航灯牌和海图发现状态。
    const eyeDistance = Math.hypot(eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]);
    scene.fog.near = eyeDistance + 36 * COS_PITCH;
    scene.fog.far = eyeDistance + (ISLAND_LOD.far + 20) * COS_PITCH;
    sun.color.copy(sunDay).lerp(sunDusk, dusk).lerp(moonNight, night);
    sun.intensity = (2.12 - dusk * 1.05) * (1 - night * .84) * (1 - storm * .45);
    hemi.color.copy(hemiDay).lerp(sunDusk, dusk * .6).lerp(hemiNight, night);
    hemi.groundColor.copy(groundDay).lerp(groundNight, night);
    hemi.intensity = 1.25 - night * .9 + storm * .15;
    // 光源跟随船并按纹素对齐，阴影不随船抖动；夜里是月光，影子淡。
    const texel = (shadowCamera.right - shadowCamera.left) / sun.shadow.mapSize.x;
    const snap = v => Math.round(v / texel) * texel;
    sun.target.position.set(snap(x), 0, snap(z));
    sun.position.copy(sun.target.position).addScaledVector(uniforms.sunDir.value, 110);
    sun.target.updateMatrixWorld();
    sun.shadow.intensity = .92 * (1 - darkness * .78);
    shipLamp.intensity = 16 * Math.max(darkness, storm * .4);
    shipLamp.distance = light.shipRange;

    // 船体姿态：涌浪坡度决定俯仰横摇，推进抬艏，转向时船尾外甩、船身向外侧倾。
    const dt = attitude.clock === null ? 0 : (state.clock - attitude.clock) * HOUR_SECONDS;
    const yaw = attitude.heading === null ? 0 : turnAngle(heading - attitude.heading) / Math.max(dt, 1e-3);
    const slopes = careerSwellSlope(x, z, time, wave);
    const fx = Math.sin(heading), fz = Math.cos(heading);
    const along = slopes[0] * fx + slopes[1] * fz, across = slopes[0] * fz - slopes[1] * fx;
    const pitchTarget = state.docked ? 0 : -Math.atan(along) * .9 - .028 * motion;
    const rollTarget = state.docked ? 0 : Math.atan(across) * 1.1 + attitude.yawRate * speedNorm * .5;
    const blend = 1 - Math.exp(-dt * 5);
    if (state.docked || dt < 0) {
      attitude.pitch = attitude.roll = attitude.yawRate = 0;
    } else if (dt > 0) {
      attitude.pitch += (pitchTarget - attitude.pitch) * blend;
      attitude.roll += (rollTarget - attitude.roll) * blend;
      attitude.yawRate += (Math.max(-1, Math.min(1, yaw / .8)) - attitude.yawRate) * (1 - Math.exp(-dt * 3));
    }
    attitude.heading = heading; attitude.clock = state.clock;
    boat.position.set(x, .004 + sampleCareerSeaHeight(x, z, time, wave, state.boat), z);
    boat.rotation.set(attitude.pitch, heading, attitude.roll, 'YXZ');
    sail.visible = Boolean(isSailing);
    for (const buoy of berthFloats) {
      const p = buoy.position;
      buoy.visible = Math.hypot(x - p.x, z - p.z) < 70;
      if (buoy.visible) p.y = sampleCareerSeaHeight(p.x, p.z, time, wave, state.boat);
    }

    for (const { island, near: detailIsland, mid, far, windows } of islands) {
      const level = careerIslandLevel(Math.hypot(x - island.x, z - island.z) - island.radius);
      detailIsland.visible = level === 'near';
      mid.visible = level === 'mid';
      far.visible = level === 'far';
      for (const pane of windows) pane.emissiveIntensity = .07 + darkness * .8 + dusk * .35;
    }
    for (const [i, beacon] of beacons.entries()) {
      beacon.group.visible = light.beacons.includes(beacon.id);
      const beamHeading = beacon.heading + Math.sin(time * .65 + i) * 1.25;
      uniforms.beacon.value[i].z = beamHeading;
      uniforms.beacon.value[i].w = Number(beacon.group.visible);
      beacon.beam.rotation.y = beamHeading;
      beacon.beam.material.uniforms.gain.value = .13 + darkness * .53;
    }
    animateSites(sites, state, time, darkness, wave);
    renderer.render(scene, camera);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    const resources = new Set([...Object.values(art), ...Object.values(textures)]);
    for (const root of [scene, palm]) root?.traverse(object => {
      if (object.isInstancedMesh) object.dispose();
      if (object.geometry) resources.add(object.geometry);
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        if (!material) continue;
        resources.add(material);
        for (const value of Object.values(material)) if (value?.isTexture) resources.add(value);
      }
    });
    for (const resource of resources) resource.dispose();
    renderer.dispose();
  }

  return { draw, dispose, get cameraPose() { return cameraPose; } };
}
