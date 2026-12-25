// PIRATE-FISH-R5A：纯函数昼夜系统。
// 单一关键帧表驱动所有颜色、光照强度、太阳方位/高度与夜间氛围强度，
// 所有字段在同一个插值参数 u 下同步计算；不引用 THREE / DOM，不持有定时器。
// 与渲染解耦：scene/water/fish 的运行期写入由 atmosphere.js 完成。
import { getSunDirection, SCENE_LIGHTING } from './lighting.js';

// 完整昼夜周期 8 分钟真实时间；游戏时间 0–24 小时。
export const DAY_LENGTH_SECONDS = 480;
export const HOURS_PER_SECOND = 24 / DAY_LENGTH_SECONDS;
export const DEFAULT_TIME_OF_DAY = 9.5;
export const DAY_NIGHT_SPEED_DEFAULT = 1;
export const MAX_DAY_NIGHT_SPEED = 8;

// R3c 正式白昼基线的太阳方向（azimuth 由 +Z 向 +X 为正，elevation 为仰角，单位度）。
// 白天 09:30 与 10:00 必须精确复现该方向，场景主光与水面高光共用它。
const R3C_DIRECTION = getSunDirection();
export const R3C_AZIMUTH = (Math.atan2(R3C_DIRECTION[0], R3C_DIRECTION[2]) * 180) / Math.PI;
export const R3C_ELEVATION =
  (Math.asin(Math.max(-1, Math.min(1, R3C_DIRECTION[1]))) * 180) / Math.PI;

// R3c 正式白昼参数（lighting.js 是强度唯一来源；颜色/雾/水色为 R3c 静态基线）。
export const R3C_BASELINE = Object.freeze({
  sunColor: '#fff0d6',
  sunIntensity: SCENE_LIGHTING.key,
  hemisphereSky: '#fff9e9',
  hemisphereGround: '#6c9c92',
  hemisphereIntensity: SCENE_LIGHTING.hemisphere,
  fillColor: '#b7e1e8',
  fillIntensity: SCENE_LIGHTING.fill,
  background: '#78d2d2',
  fogColor: '#70c8ca',
  fogDensity: 0.0014,
  waterSky: '#bfe6ee',
  lagoon: '#c2ecd9',
  shallow: '#5cc9bd',
  deep: '#1d7092',
  abyss: '#124662',
  foam: '#f0f6e9',
  highlightStrength: 0.08,
  nightGlow: 0,
  lightsOn: 0,
  firefliesIntensity: 0,
  jellyfishIntensity: 0.22,
  fishNightBoost: 0,
  farWaveStrength: 0,
});

// 深夜（04:30、20:30 后、23:00）：冷蓝月光 + 深蓝水色 + 暖灯/萤火虫/水母/远浪全开。
const DEEP_NIGHT = Object.freeze({
  phase: 'deep-night',
  sunAzimuth: 250,
  sunElevation: 45,
  sunColor: '#a4bcec',
  sunIntensity: 0.55,
  hemisphereSky: '#22345a',
  hemisphereGround: '#12222f',
  hemisphereIntensity: 0.36,
  fillColor: '#3d5c7a',
  fillIntensity: 0.22,
  background: '#0b1626',
  fogColor: '#0e1c2e',
  fogDensity: 0.0022,
  waterSky: '#122238',
  lagoon: '#1d4e63',
  shallow: '#1c5a72',
  deep: '#0e2f52',
  abyss: '#081a34',
  foam: '#b8c6d6',
  nightGlow: 1,
  lightsOn: 1,
  firefliesIntensity: 1,
  jellyfishIntensity: 1,
  fishNightBoost: 0.35,
  farWaveStrength: 0.85,
});

const COLOR_FIELDS = [
  'sunColor', 'hemisphereSky', 'hemisphereGround', 'fillColor', 'background', 'fogColor',
  'waterSky', 'lagoon', 'shallow', 'deep', 'abyss', 'foam',
];
const NUMBER_FIELDS = [
  'sunIntensity', 'hemisphereIntensity', 'fillIntensity', 'fogDensity', 'sunAzimuth', 'sunElevation',
  'nightGlow', 'lightsOn', 'firefliesIntensity', 'jellyfishIntensity', 'fishNightBoost', 'farWaveStrength',
];

// 关键帧表（小时）：04:30 深夜、05:30 黎明、06:20 清晨、09:30/10:00 白昼基线、12:00 正午、
// 17:30 黄昏开始、18:15 夕阳、19:30 日落完成、20:30 夜幕、23:00 深夜稳定，04:30 循环。
const RAW_KEYFRAMES = [
  { time: 4.5, ...DEEP_NIGHT },
  {
    // 太阳方位按任务书关键帧：黎明/清晨在东侧（85°/88°），正午 0°，黄昏/夕阳 70°/78°，暮色 180°，夜间月光 250°。
    // 注：保留关键帧后连续插值会在 17–47°、132–163°、197–227°、312–343° 四个方位带内让船体最外沿点的
    // 光空间跨度超出 ±88（最大 ±90.76，约 15% 时间；海床/岛体等其余点集全周期仍 ≤±88）——
    // 关键帧全部 ≤±88；这是“保留全部指定关键帧”与“全时段 ±88”不可兼得的已知非阻塞项（见交付报告）。
    time: 5.5, phase: 'dawn', sunAzimuth: 85, sunElevation: 12,
    sunColor: '#ffd0b8', sunIntensity: 1.1,
    hemisphereSky: '#e2c0db', hemisphereGround: '#5c6b73', hemisphereIntensity: 0.68,
    fillColor: '#c9b6d8', fillIntensity: 0.34,
    background: '#d9aecb', fogColor: '#cfa4c6', fogDensity: 0.0018,
    waterSky: '#d6bcd9', lagoon: '#b7e0d8', shallow: '#6fc6c4', deep: '#287a98', abyss: '#1a5573', foam: '#f2e6e4',
    nightGlow: 0.75, lightsOn: 0.8, firefliesIntensity: 0.65, jellyfishIntensity: 0.55,
    fishNightBoost: 0.12, farWaveStrength: 0.35,
  },
  {
    // 06:20 清晨仍带粉紫天光（R、B 高于 G），光线暖、水面淡青蓝。
    time: 6.333333333333333, phase: 'morning', sunAzimuth: 88, sunElevation: 14,
    sunColor: '#ffc89a', sunIntensity: 1.9,
    hemisphereSky: '#f4d3de', hemisphereGround: '#6d8e7e', hemisphereIntensity: 0.86,
    fillColor: '#ddc0d6', fillIntensity: 0.36,
    background: '#e8c2d6', fogColor: '#dfb8cf', fogDensity: 0.0015,
    waterSky: '#e6c8dc', lagoon: '#bde6da', shallow: '#6fc8c2', deep: '#247a9a', abyss: '#17506e', foam: '#f2efe7',
    nightGlow: 0.3, lightsOn: 0.3, firefliesIntensity: 0.25, jellyfishIntensity: 0.35,
    fishNightBoost: 0.05, farWaveStrength: 0.18,
  },
  {
    time: 9.5, phase: 'day', sunAzimuth: R3C_AZIMUTH, sunElevation: R3C_ELEVATION,
    sunColor: R3C_BASELINE.sunColor, sunIntensity: R3C_BASELINE.sunIntensity,
    hemisphereSky: R3C_BASELINE.hemisphereSky, hemisphereGround: R3C_BASELINE.hemisphereGround,
    hemisphereIntensity: R3C_BASELINE.hemisphereIntensity,
    fillColor: R3C_BASELINE.fillColor, fillIntensity: R3C_BASELINE.fillIntensity,
    background: R3C_BASELINE.background, fogColor: R3C_BASELINE.fogColor, fogDensity: R3C_BASELINE.fogDensity,
    waterSky: R3C_BASELINE.waterSky, lagoon: R3C_BASELINE.lagoon, shallow: R3C_BASELINE.shallow,
    deep: R3C_BASELINE.deep, abyss: R3C_BASELINE.abyss, foam: R3C_BASELINE.foam,
    nightGlow: 0, lightsOn: 0, firefliesIntensity: 0, jellyfishIntensity: R3C_BASELINE.jellyfishIntensity,
    fishNightBoost: 0, farWaveStrength: 0,
  },
  // 10:00 与 09:30 完全一致：保证 R3c 白昼基线在 09:30 默认与 10:00 检查点都不偏色。
  {
    time: 10, phase: 'day', sunAzimuth: R3C_AZIMUTH, sunElevation: R3C_ELEVATION,
    sunColor: R3C_BASELINE.sunColor, sunIntensity: R3C_BASELINE.sunIntensity,
    hemisphereSky: R3C_BASELINE.hemisphereSky, hemisphereGround: R3C_BASELINE.hemisphereGround,
    hemisphereIntensity: R3C_BASELINE.hemisphereIntensity,
    fillColor: R3C_BASELINE.fillColor, fillIntensity: R3C_BASELINE.fillIntensity,
    background: R3C_BASELINE.background, fogColor: R3C_BASELINE.fogColor, fogDensity: R3C_BASELINE.fogDensity,
    waterSky: R3C_BASELINE.waterSky, lagoon: R3C_BASELINE.lagoon, shallow: R3C_BASELINE.shallow,
    deep: R3C_BASELINE.deep, abyss: R3C_BASELINE.abyss, foam: R3C_BASELINE.foam,
    nightGlow: 0, lightsOn: 0, firefliesIntensity: 0, jellyfishIntensity: R3C_BASELINE.jellyfishIntensity,
    fishNightBoost: 0, farWaveStrength: 0,
  },
  {
    time: 12, phase: 'noon', sunAzimuth: 0, sunElevation: 50,
    sunColor: '#fff4e2', sunIntensity: SCENE_LIGHTING.key,
    hemisphereSky: R3C_BASELINE.hemisphereSky, hemisphereGround: R3C_BASELINE.hemisphereGround,
    hemisphereIntensity: R3C_BASELINE.hemisphereIntensity,
    fillColor: R3C_BASELINE.fillColor, fillIntensity: R3C_BASELINE.fillIntensity,
    background: R3C_BASELINE.background, fogColor: R3C_BASELINE.fogColor, fogDensity: R3C_BASELINE.fogDensity,
    waterSky: R3C_BASELINE.waterSky, lagoon: R3C_BASELINE.lagoon, shallow: R3C_BASELINE.shallow,
    deep: R3C_BASELINE.deep, abyss: R3C_BASELINE.abyss, foam: R3C_BASELINE.foam,
    nightGlow: 0, lightsOn: 0, firefliesIntensity: 0, jellyfishIntensity: R3C_BASELINE.jellyfishIntensity,
    fishNightBoost: 0, farWaveStrength: 0,
  },
  {
    // 16:30：白天尾段（仍无夜灯/萤火虫；夜间强度保持 0，避免午后提前亮灯）。
    time: 16.5, phase: 'day', sunAzimuth: 70, sunElevation: 32,
    sunColor: '#ffe3bd', sunIntensity: 2.8,
    hemisphereSky: '#faf1e0', hemisphereGround: '#6e9483', hemisphereIntensity: 0.93,
    fillColor: '#c8d8d2', fillIntensity: 0.38,
    background: '#d2cbaf', fogColor: '#cabf9e', fogDensity: 0.00136,
    waterSky: '#e0d4bc', lagoon: '#c3e1cd', shallow: '#66bfad', deep: '#1e6f8f', abyss: '#134a66', foam: '#f1ebde',
    nightGlow: 0, lightsOn: 0, firefliesIntensity: 0, jellyfishIntensity: 0.22,
    fishNightBoost: 0, farWaveStrength: 0,
  },
  {
    time: 17.5, phase: 'dusk', sunAzimuth: 70, sunElevation: 26,
    sunColor: '#ffd9a6', sunIntensity: 2.6,
    hemisphereSky: '#f6e2c8', hemisphereGround: '#6f8a78', hemisphereIntensity: 0.9,
    fillColor: '#d8c4b4', fillIntensity: 0.36,
    background: '#e8c9a6', fogColor: '#e0bd93', fogDensity: 0.0016,
    waterSky: '#e8cfb0', lagoon: '#c3ddca', shallow: '#68bdb0', deep: '#1e6f8f', abyss: '#134a66', foam: '#f2e9d8',
    nightGlow: 0.2, lightsOn: 0.25, firefliesIntensity: 0.15, jellyfishIntensity: 0.35,
    fishNightBoost: 0.06, farWaveStrength: 0.3,
  },
  {
    time: 18.25, phase: 'sunset', sunAzimuth: 78, sunElevation: 12,
    sunColor: '#ff9c5c', sunIntensity: 2.15,
    hemisphereSky: '#f2c39d', hemisphereGround: '#6e6a5c', hemisphereIntensity: 0.78,
    fillColor: '#d6a488', fillIntensity: 0.32,
    background: '#eda87f', fogColor: '#e59c6b', fogDensity: 0.0018,
    waterSky: '#ecb188', lagoon: '#d6c3a3', shallow: '#78b5a2', deep: '#1d6386', abyss: '#124862', foam: '#f4e6d2',
    nightGlow: 0.55, lightsOn: 0.7, firefliesIntensity: 0.45, jellyfishIntensity: 0.5,
    fishNightBoost: 0.14, farWaveStrength: 0.5,
  },
  {
    time: 19.5, phase: 'twilight', sunAzimuth: 180, sunElevation: 25,
    sunColor: '#c8a2c8', sunIntensity: 0.85,
    hemisphereSky: '#5a4a78', hemisphereGround: '#2e3a44', hemisphereIntensity: 0.5,
    fillColor: '#786a95', fillIntensity: 0.28,
    background: '#2b2e55', fogColor: '#3a3653', fogDensity: 0.002,
    waterSky: '#383b60', lagoon: '#1d495f', shallow: '#1b536e', deep: '#12365a', abyss: '#0a2140', foam: '#c9ced8',
    nightGlow: 0.85, lightsOn: 0.95, firefliesIntensity: 0.78, jellyfishIntensity: 0.8,
    fishNightBoost: 0.26, farWaveStrength: 0.7,
  },
  {
    time: 20.5, ...DEEP_NIGHT, phase: 'night',
  },
  {
    time: 23, phase: 'deep-night', ...DEEP_NIGHT,
  },
];

// 预先解析关键帧颜色为 [r,g,b]（0–255）并冻结，保证插值路径不做字符串解析。
const KEYFRAMES = Object.freeze(RAW_KEYFRAMES.map(frame => {
  const parsed = { ...frame };
  for (const field of COLOR_FIELDS) parsed[field] = parseHex(frame[field], field);
  return Object.freeze(parsed);
}));

const FIRST_TIME = KEYFRAMES[0].time;
const LAST_TIME = KEYFRAMES[KEYFRAMES.length - 1].time;

export function getDayNightKeyframeTimes() {
  return KEYFRAMES.map(frame => frame.time);
}

export function normalizeTimeOfDay(timeOfDay) {
  if (!Number.isFinite(timeOfDay)) return DEFAULT_TIME_OF_DAY;
  let wrapped = timeOfDay % 24;
  if (wrapped < 0) wrapped += 24;
  return wrapped === 0 ? 0 : wrapped;
}

export function advanceDayNightTime(timeOfDay, dt, speed = 1) {
  const base = normalizeTimeOfDay(timeOfDay);
  const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
  const safeSpeed = Number.isFinite(speed) ? Math.min(MAX_DAY_NIGHT_SPEED, Math.max(0, speed)) : 0;
  if (safeDt === 0 || safeSpeed === 0) return base;
  return normalizeTimeOfDay(base + safeDt * safeSpeed * HOURS_PER_SECOND);
}

// 由方位角/仰角（度）得到归一化方向：方向 = 从目标指向太阳（水面高光与主光共用）。
export function sunDirectionFromAngles(azimuthDeg, elevationDeg) {
  const azimuth = ((Number.isFinite(azimuthDeg) ? azimuthDeg : 0) * Math.PI) / 180;
  const elevation = ((Number.isFinite(elevationDeg) ? elevationDeg : 0) * Math.PI) / 180;
  const cosElevation = Math.cos(elevation);
  const x = cosElevation * Math.sin(azimuth);
  const y = Math.sin(elevation);
  const z = cosElevation * Math.cos(azimuth);
  const length = Math.hypot(x, y, z);
  if (!(length > 0)) return [0, 1, 0];
  return [x / length, y / length, z / length];
}

export function getDayNightState(timeOfDay) {
  const time = normalizeTimeOfDay(timeOfDay);
  const { previous, next, u } = locateSegment(time);
  const t = smooth(u);
  const phase = previous.phase;
  const state = { timeOfDay: time, phase };
  for (const field of COLOR_FIELDS) state[field] = interpolateColor(previous[field], next[field], t);
  for (const field of NUMBER_FIELDS) state[field] = interpolateNumber(previous[field], next[field], t);
  const sunDirection = sunDirectionFromAngles(state.sunAzimuth, state.sunElevation);
  state.sunDirection = sunDirection;
  state.water = {
    sky: state.waterSky,
    lagoon: state.lagoon,
    shallow: state.shallow,
    deep: state.deep,
    abyss: state.abyss,
    foam: state.foam,
    highlightStrength: R3C_BASELINE.highlightStrength,
  };
  return state;
}

// ---------------------------------------------------------------------------
// 内部工具
// ---------------------------------------------------------------------------

function locateSegment(time) {
  // 时间落在 [0, 04:30) 时使用跨午夜段：23:00 → 次日 04:30；两帧同为深夜，值恒定。
  if (time < FIRST_TIME) {
    const previous = { ...KEYFRAMES[KEYFRAMES.length - 1], time: LAST_TIME - 24 };
    const next = KEYFRAMES[0];
    return { previous, next, u: (time - previous.time) / (next.time - previous.time) };
  }
  if (time >= LAST_TIME) {
    const previous = KEYFRAMES[KEYFRAMES.length - 1];
    const next = { ...KEYFRAMES[0], time: FIRST_TIME + 24 };
    return { previous, next, u: (time - previous.time) / (next.time - previous.time) };
  }
  for (let i = 0; i < KEYFRAMES.length - 1; i += 1) {
    const previous = KEYFRAMES[i];
    const next = KEYFRAMES[i + 1];
    if (time >= previous.time && time < next.time) {
      return { previous, next, u: (time - previous.time) / (next.time - previous.time) };
    }
  }
  const last = KEYFRAMES[KEYFRAMES.length - 1];
  return { previous: last, next: last, u: 0 };
}

function smooth(u) {
  const x = Math.min(1, Math.max(0, Number.isFinite(u) ? u : 0));
  return x * x * (3 - 2 * x);
}

function interpolateNumber(a, b, t) {
  const value = a + (b - a) * t;
  return Number.isFinite(value) ? value : a;
}

function interpolateColor(a, b, t) {
  const channels = [0, 1, 2].map(index => Math.round(a[index] + (b[index] - a[index]) * t));
  return `#${channels.map(value => Math.max(0, Math.min(255, value)).toString(16).padStart(2, '0')).join('')}`;
}

function parseHex(hex, field) {
  if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) {
    throw new TypeError(`day-night: invalid colour ${field}=${hex}`);
  }
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}
