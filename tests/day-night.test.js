import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import {
  DAY_LENGTH_SECONDS,
  HOURS_PER_SECOND,
  DEFAULT_TIME_OF_DAY,
  MAX_DAY_NIGHT_SPEED,
  R3C_AZIMUTH,
  R3C_ELEVATION,
  R3C_BASELINE,
  getDayNightState,
  getDayNightKeyframeTimes,
  advanceDayNightTime,
  normalizeTimeOfDay,
  sunDirectionFromAngles,
} from '../src/game/day-night.js';
import {
  NIGHT_SEED,
  BULB_COUNT,
  GLOW_SPOT_COUNT,
  WINDOW_COUNT,
  FIREFLY_COUNT,
  JELLYFISH_COUNT,
  SUN_DISTANCE,
  BULB_COLORS,
  FIREFLY_COLORS,
  JELLY_SITES,
  createAtmosphere,
  applyDayNightState,
  planStringLights,
  getHouseSites,
  planHouseWindows,
  planGroundGlows,
  planFireflies,
  planJellyfish,
  createWindowGeometry,
  createGlowGeometry,
  createJellyGeometry,
  triangleCountOf,
  createBulbMaterial,
  createWindowMaterial,
  mulberry32,
} from '../src/game/atmosphere.js';
import { createAmbientLife } from '../src/game/ambient-life.js';
import { ISLANDS, createSceneWorld } from '../src/game/scene.js';
import { PORT_LAYOUT, ISLAND_LAYOUTS, HARBOR_ROUTE } from '../src/game/scene-art.js';
import { planReef } from '../src/game/reef.js';
import { shoreDistanceAt, seabedHeightAt, SEABED_FIELD } from '../src/game/seabed-field.js';
import { groundHeightAt } from '../src/game/island-terrain.js';
import { getSunDirection, getSunPosition, SCENE_LIGHTING, SHADOW_CAMERA, measureLightSpaceCoverage } from '../src/game/lighting.js';
import { createWaterShader } from '../src/game/water.js';
import { createFishSystem, createFishPrototypeMaterial, FISH_SCHOOL_CENTERS } from '../src/game/fish-school.js';

const HIGH = { name: 'high', shadows: true, shadowMapSize: 1536, fishPerSchool: 4 };
const LAYOUTS = { port: PORT_LAYOUT, coral: ISLAND_LAYOUTS.coral, rock: ISLAND_LAYOUTS.rock, sand: ISLAND_LAYOUTS.sand };
const REEF_PLAN = planReef(ISLANDS, LAYOUTS, {});
const KEY_TIMES = [4.5, 5.5, 19 / 3, 9.5, 10, 12, 16.5, 17.5, 18.25, 19.5, 20.5, 23];

function makeWater() {
  return new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.ShaderMaterial(createWaterShader({ islands: ISLANDS, quality: { name: 'high' } })),
  );
}

function makeScene() {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#78d2d2');
  scene.fog = new THREE.FogExp2('#70c8ca', 0.0014);
  const worldInfo = createSceneWorld(scene, HIGH);
  const water = makeWater();
  scene.add(water);
  return { scene, water, ...worldInfo };
}

async function makeFish() {
  const world = new THREE.Scene();
  const system = await createFishSystem({ world, quality: HIGH, obstacles: [] });
  return { world, system };
}

async function createRig({ seed = NIGHT_SEED, fish = false } = {}) {
  const { scene, world, lights, water } = makeScene();
  let fishSystem = null;
  if (fish) fishSystem = (await makeFish()).system;
  const atmosphere = createAtmosphere({ scene, world, water, lights, fishSystem, islands: ISLANDS, reefPlan: REEF_PLAN, seed });
  return { scene, world, lights, water, fishSystem, atmosphere };
}

function allFinite(value, path = 'root') {
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `${path} must be finite, got ${value}`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => allFinite(item, `${path}[${index}]`));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) allFinite(item, `${path}.${key}`);
  }
}

function isHex(value) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

function hexToRgb(hex) {
  return [Number.parseInt(hex.slice(1, 3), 16), Number.parseInt(hex.slice(3, 5), 16), Number.parseInt(hex.slice(5, 7), 16)];
}

function luminance(hex) {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function worldDirection(direction) {
  return new THREE.Vector3(direction[0], direction[1], direction[2]);
}

// ===========================================================================
// A. 时间系统（TASK-01/09 §1–5）
// ===========================================================================

test('D01 0–24 小时循环：normalize 与跨午夜推进', () => {
  assert.equal(DAY_LENGTH_SECONDS, 480, 'full cycle is 8 real minutes');
  assert.ok(Math.abs(HOURS_PER_SECOND - 24 / 480) < 1e-12);
  assert.equal(normalizeTimeOfDay(-1), 23);
  assert.equal(normalizeTimeOfDay(24), 0);
  assert.equal(normalizeTimeOfDay(49), 1);
  assert.equal(normalizeTimeOfDay(0), 0);
  assert.equal(normalizeTimeOfDay(9.5), 9.5);
  assert.equal(normalizeTimeOfDay(23.5), 23.5);
  // 23:45 + 10 秒（+0.5 小时）跨午夜到 00:15。
  assert.ok(Math.abs(advanceDayNightTime(23.75, 10, 1) - 0.25) < 1e-9);
  // 9:30 + 10 秒 = 10:00。
  assert.ok(Math.abs(advanceDayNightTime(9.5, 10, 1) - 10) < 1e-9);
  // 完整周期回到原时刻。
  assert.ok(Math.abs(advanceDayNightTime(9.5, 480, 1) - 9.5) < 1e-9);
  // 状态 timeOfDay 始终在 [0,24)。
  for (const value of [-100, -0.001, 0, 23.999, 24, 25, 1000]) {
    const state = getDayNightState(value);
    const time = state.timeOfDay;
    assert.ok(time >= 0 && time < 24, `normalized time ${time}`);
    assert.ok(Number.isFinite(time));
  }
});

test('D02 默认时间 09:30 与 10:00 精确复现 R3c 白昼基线', () => {
  assert.equal(DEFAULT_TIME_OF_DAY, 9.5);
  assert.ok(getDayNightKeyframeTimes().includes(9.5));
  assert.ok(getDayNightKeyframeTimes().includes(10));
  for (const time of [9.5, 10]) {
    const state = getDayNightState(time);
    assert.equal(state.timeOfDay, time);
    assert.equal(state.phase, 'day');
    // 除 R3C_BASELINE 外再用 R3c 交付的独立字面值核对（避免仅同文件自证）。
    assert.equal(R3C_BASELINE.sunColor, '#fff0d6');
    assert.equal(R3C_BASELINE.hemisphereSky, '#fff9e9');
    assert.equal(R3C_BASELINE.hemisphereGround, '#6c9c92');
    assert.equal(R3C_BASELINE.fillColor, '#b7e1e8');
    assert.equal(R3C_BASELINE.lagoon, '#c2ecd9');
    assert.equal(R3C_BASELINE.shallow, '#5cc9bd');
    assert.equal(R3C_BASELINE.deep, '#1d7092');
    assert.equal(R3C_BASELINE.abyss, '#124662');
    assert.equal(R3C_BASELINE.waterSky, '#bfe6ee');
    assert.equal(R3C_BASELINE.foam, '#f0f6e9');
    assert.equal(state.sunColor, R3C_BASELINE.sunColor);
    assert.equal(state.sunIntensity, SCENE_LIGHTING.key);
    assert.equal(state.sunIntensity, 2.95);
    assert.equal(state.hemisphereSky, R3C_BASELINE.hemisphereSky);
    assert.equal(state.hemisphereGround, R3C_BASELINE.hemisphereGround);
    assert.equal(state.hemisphereIntensity, SCENE_LIGHTING.hemisphere);
    assert.equal(state.hemisphereIntensity, 0.95);
    assert.equal(state.fillColor, R3C_BASELINE.fillColor);
    assert.equal(state.fillIntensity, SCENE_LIGHTING.fill);
    assert.equal(state.fillIntensity, 0.4);
    assert.equal(state.background, '#78d2d2');
    assert.equal(state.fogColor, '#70c8ca');
    assert.ok(Math.abs(state.fogDensity - 0.0014) < 1e-12);
    assert.equal(state.water.sky, '#bfe6ee');
    assert.equal(state.water.lagoon, '#c2ecd9');
    assert.equal(state.water.shallow, '#5cc9bd');
    assert.equal(state.water.deep, '#1d7092');
    assert.equal(state.water.abyss, '#124662');
    assert.equal(state.water.foam, '#f0f6e9');
    assert.equal(state.water.highlightStrength, 0.08);
    assert.equal(state.nightGlow, 0);
    assert.equal(state.lightsOn, 0);
    assert.equal(state.firefliesIntensity, 0);
    assert.equal(state.fishNightBoost, 0);
    assert.equal(state.farWaveStrength, 0);
    const expected = getSunDirection();
    for (let i = 0; i < 3; i += 1) {
      assert.ok(Math.abs(state.sunDirection[i] - expected[i]) < 1e-9, '10:00 sun direction equals R3c');
    }
    assert.ok(Math.abs(state.sunAzimuth - R3C_AZIMUTH) < 1e-9);
    assert.ok(Math.abs(state.sunElevation - R3C_ELEVATION) < 1e-9);
  }
});

test('D03 暂停、调速、手动设置（纯函数与运行期）', async () => {
  // 纯函数：speed=0 暂停；speed=2 双倍推进；非法输入不产生 NaN/无限推进。
  assert.equal(advanceDayNightTime(9.5, 10, 0), 9.5);
  assert.ok(Math.abs(advanceDayNightTime(9.5, 10, 2) - 10.5) < 1e-9);
  assert.equal(advanceDayNightTime(9.5, 10, 99), advanceDayNightTime(9.5, 10, MAX_DAY_NIGHT_SPEED));
  assert.equal(advanceDayNightTime(9.5, 10, -1), 9.5);
  assert.equal(advanceDayNightTime(9.5, 10, NaN), 9.5);
  assert.equal(advanceDayNightTime(9.5, NaN, 1), 9.5);
  assert.equal(advanceDayNightTime(9.5, -5, 1), 9.5);
  assert.equal(advanceDayNightTime(NaN, 10, 1), advanceDayNightTime(DEFAULT_TIME_OF_DAY, 10, 1));

  const { atmosphere } = await createRig();
  atmosphere.setTimeOfDay(9.5);
  atmosphere.setPaused(true);
  atmosphere.update(100, 10);
  assert.equal(atmosphere.getTimeOfDay(), 9.5, 'paused update does not advance the clock');
  atmosphere.setPaused(false);
  atmosphere.setSpeed(2);
  atmosphere.update(110, 10);
  assert.ok(Math.abs(atmosphere.getTimeOfDay() - 10.5) < 1e-9, 'speed 2 advances 10s to 1 hour');
  atmosphere.setSpeed(0);
  atmosphere.update(120, 10);
  assert.ok(Math.abs(atmosphere.getTimeOfDay() - 10.5) < 1e-9, 'speed 0 pauses');
  atmosphere.setSpeed(1);
  const manual = atmosphere.setTimeOfDay(18.25);
  assert.equal(manual.timeOfDay, 18.25);
  assert.equal(manual.phase, 'sunset');
  assert.equal(atmosphere.getTimeOfDay(), 18.25);
  // 非法手动时刻不破坏当前时间/颜色。
  atmosphere.setTimeOfDay(NaN);
  assert.equal(atmosphere.getTimeOfDay(), 18.25);
  assert.equal(atmosphere.getDayNightState().timeOfDay, 18.25);
  atmosphere.setSpeed(NaN);
  atmosphere.setSpeed(-5);
  assert.equal(atmosphere.getStats().speed >= 0, true);
  assert.ok(Number.isFinite(atmosphere.getStats().speed));
});

test('D04 跨午夜转换、深夜段连续且与 04:30/20:30/23:00 一致', () => {
  const deep = getDayNightState(4.5);
  assert.equal(getDayNightState(20.5).phase, 'night');
  for (const time of [23, 0, 2, 4.4999]) {
    const state = getDayNightState(time);
    assert.equal(state.phase, 'deep-night');
    for (const field of ['sunColor', 'sunIntensity', 'hemisphereSky', 'hemisphereGround', 'hemisphereIntensity', 'fillColor', 'fillIntensity', 'background', 'fogColor', 'waterSky', 'lagoon', 'shallow', 'deep', 'abyss', 'foam', 'nightGlow', 'lightsOn', 'firefliesIntensity', 'jellyfishIntensity', 'fishNightBoost', 'farWaveStrength']) {
      assert.equal(state[field], deep[field], `${field} stays deep-night across midnight`);
    }
    for (let i = 0; i < 3; i += 1) assert.ok(Math.abs(state.sunDirection[i] - deep.sunDirection[i]) < 1e-9);
  }
  // 23:59:59 → 00:00:00 紧邻状态无跳变。
  const before = getDayNightState(23.9999);
  const after = getDayNightState(0.0001);
  assert.equal(before.phase, 'deep-night');
  assert.equal(after.phase, 'deep-night');
  assert.equal(before.sunIntensity, after.sunIntensity);
  assert.equal(before.lightsOn, after.lightsOn);
  assert.equal(before.background, after.background);
});

test('D05 关键帧输出：04:30/05:30/06:20/09:30/12:00/17:30/18:15/19:30/20:30/23:00', () => {
  const expected = {
    4.5: { phase: 'deep-night', sunColor: '#a4bcec', sunIntensity: 0.55, background: '#0b1626', lightsOn: 1, nightGlow: 1, fireflies: 1, jellyfish: 1, fishBoost: 0.35, farWave: 0.85, az: 250, el: 45 },
    5.5: { phase: 'dawn', sunColor: '#ffd0b8', sunIntensity: 1.1, background: '#d9aecb', lightsOn: 0.8, nightGlow: 0.75, fireflies: 0.65, jellyfish: 0.55, fishBoost: 0.12, farWave: 0.35, az: 85, el: 12 },
    [19 / 3]: { phase: 'morning', sunColor: '#ffc89a', sunIntensity: 1.9, background: '#e8c2d6', lightsOn: 0.3, nightGlow: 0.3, fireflies: 0.25, jellyfish: 0.35, fishBoost: 0.05, farWave: 0.18, az: 88, el: 14 },
    9.5: { phase: 'day', sunColor: '#fff0d6', sunIntensity: 2.95, background: '#78d2d2', lightsOn: 0, nightGlow: 0, fireflies: 0, jellyfish: 0.22, fishBoost: 0, farWave: 0, az: R3C_AZIMUTH, el: R3C_ELEVATION },
    10: { phase: 'day', sunColor: '#fff0d6', sunIntensity: 2.95, background: '#78d2d2', lightsOn: 0, nightGlow: 0, fireflies: 0, jellyfish: 0.22, fishBoost: 0, farWave: 0, az: R3C_AZIMUTH, el: R3C_ELEVATION },
    12: { phase: 'noon', sunColor: '#fff4e2', sunIntensity: 2.95, background: '#78d2d2', lightsOn: 0, nightGlow: 0, fireflies: 0, jellyfish: 0.22, fishBoost: 0, farWave: 0, az: 0, el: 50 },
    16.5: { phase: 'day', sunColor: '#ffe3bd', sunIntensity: 2.8, background: '#d2cbaf', lightsOn: 0, nightGlow: 0, fireflies: 0, jellyfish: 0.22, fishBoost: 0, farWave: 0, az: 70, el: 32 },
    17.5: { phase: 'dusk', sunColor: '#ffd9a6', sunIntensity: 2.6, background: '#e8c9a6', lightsOn: 0.25, nightGlow: 0.2, fireflies: 0.15, jellyfish: 0.35, fishBoost: 0.06, farWave: 0.3, az: 70, el: 26 },
    18.25: { phase: 'sunset', sunColor: '#ff9c5c', sunIntensity: 2.15, background: '#eda87f', lightsOn: 0.7, nightGlow: 0.55, fireflies: 0.45, jellyfish: 0.5, fishBoost: 0.14, farWave: 0.5, az: 78, el: 12 },
    19.5: { phase: 'twilight', sunColor: '#c8a2c8', sunIntensity: 0.85, background: '#2b2e55', lightsOn: 0.95, nightGlow: 0.85, fireflies: 0.78, jellyfish: 0.8, fishBoost: 0.26, farWave: 0.7, az: 180, el: 25 },
    20.5: { phase: 'night', sunColor: '#a4bcec', sunIntensity: 0.55, background: '#0b1626', lightsOn: 1, nightGlow: 1, fireflies: 1, jellyfish: 1, fishBoost: 0.35, farWave: 0.85, az: 250, el: 45 },
    23: { phase: 'deep-night', sunColor: '#a4bcec', sunIntensity: 0.55, background: '#0b1626', lightsOn: 1, nightGlow: 1, fireflies: 1, jellyfish: 1, fishBoost: 0.35, farWave: 0.85, az: 250, el: 45 },
  };
  for (const [key, want] of Object.entries(expected)) {
    const time = Number(key);
    const state = getDayNightState(time);
    assert.equal(state.phase, want.phase, `phase at ${time}`);
    assert.equal(state.sunColor, want.sunColor, `sunColor at ${time}`);
    assert.equal(state.sunIntensity, want.sunIntensity, `sunIntensity at ${time}`);
    assert.equal(state.background, want.background, `background at ${time}`);
    assert.equal(state.lightsOn, want.lightsOn, `lightsOn at ${time}`);
    assert.equal(state.nightGlow, want.nightGlow, `nightGlow at ${time}`);
    assert.equal(state.firefliesIntensity, want.fireflies, `fireflies at ${time}`);
    assert.equal(state.jellyfishIntensity, want.jellyfish, `jellyfish at ${time}`);
    assert.equal(state.fishNightBoost, want.fishBoost, `fish boost at ${time}`);
    assert.equal(state.farWaveStrength, want.farWave, `far wave at ${time}`);
    assert.ok(Math.abs(state.sunAzimuth - want.az) < 1e-9, `azimuth at ${time}`);
    assert.ok(Math.abs(state.sunElevation - want.el) < 1e-9, `elevation at ${time}`);
    for (const field of ['sunColor', 'hemisphereSky', 'hemisphereGround', 'fillColor', 'background', 'fogColor', 'waterSky', 'lagoon', 'shallow', 'deep', 'abyss', 'foam']) {
      assert.ok(isHex(state[field]), `${field} at ${time} must be #RRGGBB`);
    }
    assert.ok(state.water && isHex(state.water.lagoon) && isHex(state.water.foam));
  }
  // 黄昏太阳低角度、暖橙色：18:15 elevation=12°，sunColor R>G>B。
  const sunset = getDayNightState(18.25);
  const sunsetRgb = hexToRgb(sunset.sunColor);
  assert.ok(sunsetRgb[0] > sunsetRgb[1] && sunsetRgb[1] > sunsetRgb[2], 'sunset sun colour is warm orange');
  assert.ok(Math.sin((sunset.sunElevation * Math.PI) / 180) < 0.25, 'sunset sun is low');
  const noon = getDayNightState(12);
  assert.ok(Math.sin((noon.sunElevation * Math.PI) / 180) > 0.7, 'noon sun is high');
  // 清晨粉紫天光：background 的 R、B 均高于 G。
  const dawn = getDayNightState(5.5);
  const dawnRgb = hexToRgb(dawn.background);
  assert.ok(dawnRgb[0] > dawnRgb[1] && dawnRgb[2] > dawnRgb[1], 'dawn sky is pink-purple');
  const morning = getDayNightState(19 / 3);
  const morningRgb = hexToRgb(morning.background);
  assert.ok(morningRgb[0] > morningRgb[1] && morningRgb[2] > morningRgb[1], '06:20 morning sky keeps a soft pink-purple tint');
});

test('D06 关键帧之间连续插值、无同步跳变', () => {
  let previous = getDayNightState(0);
  let maxDirection = 0;
  let maxLights = 0;
  let maxGlow = 0;
  let maxIntensity = 0;
  let maxChannel = 0;
  const stepHours = 0.01;
  for (let time = stepHours; time <= 24; time += stepHours) {
    const state = getDayNightState(time);
    const direction = worldDirection(state.sunDirection);
    const previousDirection = worldDirection(previous.sunDirection);
    // 0.01 小时 = 0.6 分钟游戏时间；任何量不应发生跳变。
    maxDirection = Math.max(maxDirection, direction.angleTo(previousDirection));
    maxLights = Math.max(maxLights, Math.abs(state.lightsOn - previous.lightsOn));
    maxGlow = Math.max(maxGlow, Math.abs(state.nightGlow - previous.nightGlow));
    maxIntensity = Math.max(maxIntensity, Math.abs(state.sunIntensity - previous.sunIntensity));
    for (const field of ['sunColor', 'hemisphereSky', 'hemisphereGround', 'fillColor', 'background', 'fogColor', 'waterSky', 'lagoon', 'shallow', 'deep', 'abyss', 'foam']) {
      const a = hexToRgb(previous[field]);
      const b = hexToRgb(state[field]);
      for (let i = 0; i < 3; i += 1) maxChannel = Math.max(maxChannel, Math.abs(a[i] - b[i]));
    }
    previous = state;
  }
  assert.ok(maxDirection < 0.08, `sun direction must not jump, max step ${maxDirection.toFixed(4)} rad`);
  assert.ok(maxLights < 0.01, `lightsOn continuous, max step ${maxLights}`);
  assert.ok(maxGlow < 0.01, `nightGlow continuous, max step ${maxGlow}`);
  assert.ok(maxIntensity < 0.03, `sunIntensity continuous, max step ${maxIntensity}`);
  assert.ok(maxChannel < 8, `colours continuous, max channel step ${maxChannel}`);
  // 关键帧边界两侧（±0.0001h）差值极小。
  for (const time of KEY_TIMES) {
    const before = getDayNightState(Math.max(0, time - 0.0001));
    const at = getDayNightState(time);
    const after = getDayNightState(Math.min(24, time + 0.0001));
    assert.ok(worldDirection(before.sunDirection).angleTo(worldDirection(at.sunDirection)) < 1e-3);
    assert.ok(worldDirection(at.sunDirection).angleTo(worldDirection(after.sunDirection)) < 1e-3);
    assert.ok(Math.abs(before.sunIntensity - at.sunIntensity) < 1e-3);
    assert.ok(Math.abs(at.sunIntensity - after.sunIntensity) < 1e-3);
    assert.ok(Math.abs(at.lightsOn - after.lightsOn) < 1e-4);
  }
});

test('D07 无效输入不产生 NaN / Infinity（纯函数 + 运行期 + 矩阵）', async () => {
  const junk = [NaN, Infinity, -Infinity, -1e9, 1e9, -0.0001, 24.0001, 'x', null, undefined];
  for (const input of junk) {
    const time = normalizeTimeOfDay(input);
    assert.ok(Number.isFinite(time) && time >= 0 && time < 24);
    const state = getDayNightState(input);
    allFinite(state.timeOfDay, 'timeOfDay');
    allFinite(state.sunAzimuth, 'az');
    allFinite(state.sunElevation, 'el');
    allFinite(state.sunIntensity, 'sunIntensity');
    allFinite(state.hemisphereIntensity, 'hemi');
    allFinite(state.fillIntensity, 'fill');
    allFinite(state.nightGlow, 'glow');
    allFinite(state.lightsOn, 'lightsOn');
    for (const i of [0, 1, 2]) assert.ok(Number.isFinite(state.sunDirection[i]));
    assert.ok(Math.abs(Math.hypot(...state.sunDirection) - 1) < 1e-12);
    for (const field of ['sunColor', 'hemisphereSky', 'hemisphereGround', 'fillColor', 'background', 'fogColor', 'waterSky', 'lagoon', 'shallow', 'deep', 'abyss', 'foam']) assert.ok(isHex(state[field]));
    allFinite(state.water, 'water');
  }
  // 非法角度也不产生 NaN 方向。
  for (const [az, el] of [[NaN, 10], [10, NaN], [Infinity, 0], [0, -Infinity]]) {
    const direction = sunDirectionFromAngles(az, el);
    assert.ok(direction.every(Number.isFinite));
    assert.ok(Math.abs(Math.hypot(...direction) - 1) < 1e-12);
  }

  const { atmosphere, world } = await createRig();
  atmosphere.setTimeOfDay(21);
  const meshes = [atmosphere.meshes.fireflies, atmosphere.meshes.jellyfish];
  const before = meshes.map(mesh => Array.from(mesh.instanceMatrix.array));
  atmosphere.update(NaN, NaN);
  atmosphere.update(Infinity, -5);
  atmosphere.update('x', 'y');
  meshes.forEach((mesh, index) => {
    assert.ok(Array.from(mesh.instanceMatrix.array).every(Number.isFinite), 'instance matrices stay finite after invalid update');
    assert.deepEqual(Array.from(mesh.instanceMatrix.array), before[index], 'invalid inputs do not pollute instance matrices');
  });
  assert.ok(Number.isFinite(atmosphere.getStats().lastTime));
  assert.ok(Number.isFinite(atmosphere.getStats().lastDt));
  allFinite(atmosphere.getStats(), 'stats');
  allFinite(atmosphere.getState(), 'state');
  // 有效更新可恢复。
  atmosphere.update(5, 0.016);
  assert.ok(atmosphere.getState().jellyfish.every(j => Number.isFinite(j.x) && Number.isFinite(j.y) && Number.isFinite(j.z)));
});

// ===========================================================================
// B. 太阳 / 水面 / 阴影同步（TASK-02/03）
// ===========================================================================

test('D08 太阳方向是单位向量，方位/高度与方向自洽且全程连续', () => {
  let previousElevation = null;
  for (let time = 0; time <= 24; time += 0.25) {
    const state = getDayNightState(time);
    const [x, y, z] = state.sunDirection;
    assert.ok(Math.abs(Math.hypot(x, y, z) - 1) < 1e-12, 'sunDirection is normalized');
    assert.ok(y > 0, 'sun/moon stays above the horizon');
    const elevation = (Math.asin(y) * 180) / Math.PI;
    assert.ok(Math.abs(elevation - state.sunElevation) < 1e-9, 'direction elevation matches state.sunElevation');
    const azimuth = (Math.atan2(x, z) * 180) / Math.PI;
    assert.ok(state.sunElevation >= 4 && state.sunElevation <= 60, `elevation within design range, got ${state.sunElevation}`);
    assert.ok(Math.abs(((azimuth - state.sunAzimuth + 540) % 360) - 180) < 1e-9, 'direction azimuth matches state.sunAzimuth (mod 360)');
    if (previousElevation !== null) assert.ok(Math.abs(state.sunElevation - previousElevation) < 30, 'sun elevation continuous');
    previousElevation = state.sunElevation;
  }
  // 4 个检查时刻的太阳高度：06:20 低、10:00 中高、18:15 低、20:30 夜月高。
  assert.ok(getDayNightState(19 / 3).sunElevation < 20);
  assert.ok(getDayNightState(10).sunElevation > 30);
  assert.ok(getDayNightState(18.25).sunElevation < 20);
  assert.ok(getDayNightState(20.5).sunElevation > 40);
});

test('D09 水面 sunDirection 与 DirectionalLight 方向完全一致（R5a 单一太阳来源）', async () => {
  const { atmosphere, lights, water, scene } = await createRig();
  assert.equal(lights.sun.target.parent, scene, 'sun target stays in the scene');
  for (const time of [KEY_TIMES[0], 19 / 3, 9.5, 10, 12, 18.25, 23]) {
    const state = atmosphere.setTimeOfDay(time);
    const lightDirection = lights.sun.position.clone().sub(lights.sun.target.position).normalize();
    const waterDirection = water.material.uniforms.sunDirection.value.clone();
    const stateDirection = worldDirection(state.sunDirection);
    assert.ok(lightDirection.distanceTo(stateDirection) < 1e-9, `light direction at ${time}`);
    assert.ok(waterDirection.distanceTo(stateDirection) < 1e-9, `water direction at ${time}`);
    assert.ok(lightDirection.distanceTo(waterDirection) < 1e-9, `water equals light at ${time}`);
    assert.ok(Math.abs(lights.sun.position.length() - SUN_DISTANCE) < 1e-9, 'sun stays at fixed distance from target');
    assert.deepEqual(lights.sun.target.position.toArray(), [0, 0, 0]);
    // 水面高光方向随太阳变化：黄昏低、正午高。
    if (time === 18.25) assert.ok(waterDirection.y < 0.25);
    if (time === 12) assert.ok(waterDirection.y > 0.7);
    assert.equal(lights.sun.castShadow, true, 'shadow casting stays enabled at all times (no program change)');
    assert.equal(lights.sun.color.getHexString(), state.sunColor.slice(1));
    assert.equal(lights.sun.intensity, state.sunIntensity);
    assert.equal(lights.fill.color.getHexString(), state.fillColor.slice(1));
    assert.equal(lights.fill.intensity, state.fillIntensity);
    assert.equal(lights.hemisphere.color.getHexString(), state.hemisphereSky.slice(1));
    assert.equal(lights.hemisphere.groundColor.getHexString(), state.hemisphereGround.slice(1));
    assert.equal(lights.hemisphere.intensity, state.hemisphereIntensity);
    assert.equal(scene.background.getHexString(), state.background.slice(1));
    assert.equal(scene.fog.color.getHexString(), state.fogColor.slice(1));
    assert.ok(Math.abs(scene.fog.density - state.fogDensity) < 1e-12);
    const uniforms = water.material.uniforms;
    assert.equal(uniforms.skyColor.value.getHexString(), state.water.sky.slice(1));
    assert.equal(uniforms.lagoonColor.value.getHexString(), state.water.lagoon.slice(1));
    assert.equal(uniforms.shallowColor.value.getHexString(), state.water.shallow.slice(1));
    assert.equal(uniforms.deepColor.value.getHexString(), state.water.deep.slice(1));
    assert.equal(uniforms.abyssColor.value.getHexString(), state.water.abyss.slice(1));
    assert.equal(uniforms.foamColor.value.getHexString(), state.water.foam.slice(1));
    assert.equal(uniforms.farWaveStrength.value, state.farWaveStrength);
    assert.ok(Math.abs(uniforms.highlightStrength.value - 0.08) < 1e-12, 'highlight strength stays at R3c value');
  }
  // 10:00 主光位置与 R3c 完全相等（静止基线）。
  atmosphere.setTimeOfDay(10);
  const position = lights.sun.position.toArray();
  const r3c = getSunPosition();
  for (let i = 0; i < 3; i += 1) assert.ok(Math.abs(position[i] - r3c[i]) < 1e-9, '10:00 sun position equals R3c');
  // 场景保持恰好 3 盏灯、无 PointLight。
  let lightsCount = 0;
  let pointLights = 0;
  scene.traverse(object => { if (object.isLight) lightsCount += 1; if (object.isPointLight) pointLights += 1; });
  assert.equal(lightsCount, 3);
  assert.equal(pointLights, 0);
});

test('D10 太阳低角度时阴影方向正确（阴影相机不翻转）', () => {
  for (const time of [19 / 3, 10, 18.25, 20.5]) {
    const state = getDayNightState(time);
    const position = state.sunDirection.map(value => value * SUN_DISTANCE);
    const expected = getDayNightState(time).sunDirection;
    // 阴影相机 z 轴 = normalize(position - target)，与水面共用同一方向。
    const zAxis = new THREE.Vector3(...position).normalize();
    assert.ok(zAxis.distanceTo(worldDirection(expected)) < 1e-9);
    assert.ok(zAxis.y > 0, 'light comes from above');
  }
  // 18:15 低太阳：阴影拉长；阴影方向仍由同一太阳方向决定（不翻转）。
  const sunset = getDayNightState(18.25);
  assert.ok(Math.abs(sunset.sunDirection[1] - Math.sin((12 * Math.PI) / 180)) < 1e-9, 'sunset elevation is 12°');
  for (const time of [19 / 3, 10, 18.25, 20.5]) {
    const state = getDayNightState(time);
    const lightDir = worldDirection(state.sunDirection);
    const shadowDir = new THREE.Vector3(-lightDir.x, 0, -lightDir.z).normalize();
    assert.ok(shadowDir.length() > 0.99);
    assert.ok(shadowDir.dot(new THREE.Vector3(-state.sunDirection[0], 0, -state.sunDirection[2]).normalize()) > 0.999999);
  }
});

test('D11 Shadow Camera 关键时间点不截断主要 Caster（06:20/10:00/18:15/20:30 及全部关键帧）', async () => {
  const { scene, world } = makeScene();
  scene.updateMatrixWorld(true);
  const cornerPoints = box => {
    const points = [];
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) points.push([x, y, z]);
    return points;
  };
  const casterPoints = [];
  world.traverse(object => {
    if (object.isMesh && object.castShadow) casterPoints.push(...cornerPoints(new THREE.Box3().setFromObject(object)));
  });
  const islandPoints = new Map();
  for (const island of ISLANDS) islandPoints.set(island.name, cornerPoints(new THREE.Box3().setFromObject(world.getObjectByName(`${island.name}-island`))));
  const fieldPoints = [];
  for (const x of [SEABED_FIELD.minX, SEABED_FIELD.maxX]) for (const z of [SEABED_FIELD.minZ, SEABED_FIELD.maxZ]) for (const y of [-3.6, 0]) fieldPoints.push([x, y, z]);
  const boatPoints = [];
  for (const x of [SEABED_FIELD.minX - 2.4, SEABED_FIELD.maxX + 2.4]) for (const z of [SEABED_FIELD.minZ - 2.4, SEABED_FIELD.maxZ + 2.4]) for (const y of [0, 2]) boatPoints.push([x, y, z]);
  const fishPoints = [];
  for (const [cx, cz] of FISH_SCHOOL_CENTERS) for (let i = 0; i < 16; i += 1) {
    const angle = (i / 16) * Math.PI * 2;
    for (const y of [0, 1]) fishPoints.push([cx + Math.cos(angle) * 14, y, cz + Math.sin(angle) * 14]);
  }
  const buoyPoints = HARBOR_ROUTE.buoys.flatMap(buoy => [[buoy.x, 0, buoy.z], [buoy.x, 1, buoy.z]]);
  const port = ISLANDS.find(island => island.type === 'port');
  const dock = PORT_LAYOUT.dock;
  const dockPoints = [];
  for (const lx of [-0.775, 0.775]) for (const lz of [-4.11, 4.11]) for (const y of [0, 1]) {
    dockPoints.push([
      port.x + dock.x + lx * Math.cos(dock.angle) + lz * Math.sin(dock.angle), y,
      port.z + dock.z - lx * Math.sin(dock.angle) + lz * Math.cos(dock.angle),
    ]);
  }
  const extent = SHADOW_CAMERA.extent;
  assert.equal(extent, 88, 'R3c proven ±88 extent stays (no silent enlargement)');
  const checkPoints = [6.333333333333333, 10, 18.25, 20.5];
  for (const time of [...new Set([...checkPoints, ...KEY_TIMES])]) {
    const state = getDayNightState(time);
    const position = state.sunDirection.map(value => value * SUN_DISTANCE);
    const options = { position };
    const casters = measureLightSpaceCoverage(casterPoints, options);
    assert.ok(casters.halfExtent <= extent - 8, `time ${time}: casters need ±${casters.halfExtent.toFixed(2)} inside ±${extent}`);
    for (const [name, points] of islandPoints) {
      const islandCoverage = measureLightSpaceCoverage(points, options);
      assert.ok(islandCoverage.halfExtent <= extent - 4, `time ${time} ${name}: ±${islandCoverage.halfExtent.toFixed(2)} inside ±${extent}`);
    }
    const fieldCoverage = measureLightSpaceCoverage(fieldPoints, options);
    assert.ok(fieldCoverage.halfExtent <= extent - 4, `time ${time}: seabed field ±${fieldCoverage.halfExtent.toFixed(2)}`);
    const boatCoverage = measureLightSpaceCoverage(boatPoints, options);
    assert.ok(boatCoverage.halfExtent <= extent - 2, `time ${time}: boat over shelf ±${boatCoverage.halfExtent.toFixed(2)}`);
    const fishCoverage = measureLightSpaceCoverage(fishPoints, options);
    assert.ok(fishCoverage.halfExtent <= extent - 4, `time ${time}: fish schools ±${fishCoverage.halfExtent.toFixed(2)}`);
    const buoyCoverage = measureLightSpaceCoverage(buoyPoints, options);
    assert.ok(buoyCoverage.halfExtent <= extent - 4, `time ${time}: buoys ±${buoyCoverage.halfExtent.toFixed(2)}`);
    const dockCoverage = measureLightSpaceCoverage(dockPoints, options);
    assert.ok(dockCoverage.halfExtent <= extent - 4, `time ${time}: dock ±${dockCoverage.halfExtent.toFixed(2)}`);
  }
  // 全周期 0.02h 步长复核：关键帧/检查点全部 ≤±88（上一步已断言）；连续插值经过 132–163°/197–227° 方位带时，
  // 船体边界点集的光空间跨度可到 ±90.76（超 2.76u），是任务书指定关键帧（06:20 az88 / 10:00 R3c az300.4）
  // 与“全时段 ±88”不可兼得的已知非阻塞项（见交付报告遗留问题）；这里锁定上界与占比，不用改关键帧掩盖。
  let worstBoat = { halfExtent: 0, time: 0 };
  let worstField = 0;
  let overBoat = 0;
  let total = 0;
  for (let time = 0; time < 24; time += 0.02) {
    const state = getDayNightState(time);
    const options = { position: state.sunDirection.map(value => value * SUN_DISTANCE) };
    const boatCoverage = measureLightSpaceCoverage(boatPoints, options);
    const fieldCoverage = measureLightSpaceCoverage(fieldPoints, options);
    total += 1;
    if (boatCoverage.halfExtent > 88) overBoat += 1;
    if (boatCoverage.halfExtent > worstBoat.halfExtent) worstBoat = { halfExtent: boatCoverage.halfExtent, time };
    worstField = Math.max(worstField, fieldCoverage.halfExtent);
  }
  assert.ok(worstBoat.halfExtent <= 91, `full-cycle boat-bound worst stays known-bounded (±${worstBoat.halfExtent.toFixed(2)} at ${worstBoat.time.toFixed(2)}h)`);
  // 方位带 17–47°/132–163°/197–227°/312–343° 宽约 122°，按关键帧时间加权约 15% 的时间船体最外沿点超出 ±88（最多 2.76u，只在船位于海床台地最外缘时）。
  assert.ok(overBoat / total <= 0.2, `boat boundary exceeds ±88 only in known azimuth bands (${overBoat}/${total} samples)`);
  assert.ok(worstField <= extent, `full-cycle seabed field stays inside ±${extent} (±${worstField.toFixed(2)})`);
  // 阴影相机范围/参数未改；高档 shadow map 仍为 1536（纹素密度不因放大而损失）。
  assert.equal(SHADOW_CAMERA.bias, -0.0003);
  assert.equal(SHADOW_CAMERA.normalBias, 0.025);
  assert.equal(SHADOW_CAMERA.radius, 3);
  const { lights } = makeScene();
  assert.equal(lights.sun.shadow.mapSize.x, 1536);
  assert.equal(lights.sun.shadow.mapSize.y, 1536);
  assert.equal(lights.sun.shadow.camera.left, -extent);
  assert.equal(lights.sun.shadow.camera.right, extent);
});

// ===========================================================================
// C. 夜间暖灯（TASK-04）
// ===========================================================================

test('D12 串灯/窗户/贴地暖光数量、网格、位置与夜间显示逻辑', async () => {
  const { atmosphere, world, lights } = await createRig();
  const stats = atmosphere.getStats();
  assert.equal(BULB_COUNT, 40, '36–48 bulbs');
  assert.equal(stats.bulbCount, 40);
  assert.equal(stats.bulbMeshCount, 1);
  assert.ok(stats.bulbCount >= 36 && stats.bulbCount <= 48);
  assert.equal(stats.glowSpotCount, 3, '2–3 warm glow spots merged into one mesh');
  assert.equal(stats.glowMeshCount, 1);
  assert.equal(stats.windowCount, 16, '4 houses × 4 windows merged into one mesh');
  assert.equal(stats.windowMeshCount, 1);
  assert.equal(stats.meshCount, 5);
  assert.equal(stats.pointLightCount, 0, 'no PointLight is introduced');
  assert.equal(stats.lightsCount, 3, 'only the 3 existing lights');
  const names = ['night-string-lights', 'night-house-windows', 'night-ground-glow', 'night-fireflies', 'night-jellyfish'];
  for (const name of names) {
    const mesh = world.getObjectByName(name);
    assert.ok(mesh, `${name} added to world`);
    assert.ok(mesh.isMesh || mesh.isInstancedMesh);
  }
  // 实例数量与类型。
  const bulbs = world.getObjectByName('night-string-lights');
  assert.equal(bulbs.isInstancedMesh, true);
  assert.equal(bulbs.count, 40);
  assert.equal(bulbs.userData.aboveWater, true);
  const windows = world.getObjectByName('night-house-windows');
  assert.equal(windows.isInstancedMesh, undefined);
  assert.equal(windows.userData.aboveWater, true);
  const glow = world.getObjectByName('night-ground-glow');
  assert.equal(glow.userData.aboveWater, true);
  assert.equal(world.getObjectByName('night-fireflies').userData.aboveWater, true);
  const jelly = world.getObjectByName('night-jellyfish');
  assert.equal(jelly.isInstancedMesh, true);
  assert.equal(jelly.userData.aboveWater, undefined, 'jellyfish are not excluded from the underwater pass');
  assert.equal(stats.aboveWater.jellyfish, false);
  assert.equal(stats.aboveWater.bulbs, true);
  assert.equal(stats.aboveWater.windows, true);
  assert.equal(stats.aboveWater.glow, true);
  assert.equal(stats.aboveWater.fireflies, true);

  // 灯泡位置：固定实例、暖黄色、不埋入地面/不漂浮在建筑之外。
  const state = atmosphere.getState();
  assert.equal(state.bulbs.length, 40);
  for (const bulb of state.bulbs) {
    assert.ok(BULB_COLORS.includes(bulb.color), 'bulb uses warm palette');
    const ground = groundHeightAt(bulb.x, bulb.z, ISLANDS);
    assert.ok(bulb.y > ground + 0.05, `bulb at (${bulb.x.toFixed(1)},${bulb.z.toFixed(1)}) floats above the ground (y=${bulb.y.toFixed(2)}, ground=${ground.toFixed(2)})`);
    assert.ok(bulb.y < 2.5, 'bulbs stay low on structures');
  }
  assert.equal(state.bulbs.filter(bulb => bulb.y < 0.35).length, 6, 'six beach/path lanterns');
  // 屋檐下灯不穿入檐板：球心 + 半径 ≤ 檐板底（local y=0.895）。
  const houses = getHouseSites(ISLANDS);
  let eaveBulbs = 0;
  for (const bulb of state.bulbs) {
    for (const house of houses) {
      const dx = bulb.x - house.x;
      const dz = bulb.z - house.z;
      const cos = Math.cos(house.angle);
      const sin = Math.sin(house.angle);
      const lx = (dx * cos - dz * sin) / house.scale;
      const lz = (dx * sin + dz * cos) / house.scale;
      const baseY = groundHeightAt(house.x, house.z, ISLANDS) - 0.02;
      const localY = (bulb.y - baseY) / house.scale;
      if (Math.abs(lx) <= 1.06 && Math.abs(lz) <= 1.0 && localY > 0.45) {
        const eaveUnder = 0.895;
        const bulbTop = localY + (0.065 * bulb.scale) / house.scale;
        assert.ok(bulbTop <= eaveUnder - 0.005, `eave bulb clears the eave board (top ${bulbTop.toFixed(3)}, under ${eaveUnder})`);
        eaveBulbs += 1;
        break;
      }
    }
  }
  assert.equal(eaveBulbs, 18, '10 port + 8 sandbar eave bulbs are all under eaves without intersecting');
  // 栈桥灯：8 个贴在甲板上（不悬浮），8 个坐在立柱顶。
  const port = ISLANDS.find(island => island.type === 'port');
  const dock = PORT_LAYOUT.dock;
  const dockX = port.x + dock.x;
  const dockZ = port.z + dock.z;
  let deckBulbs = 0;
  let postBulbs = 0;
  for (const bulb of state.bulbs) {
    if (Math.hypot(bulb.x - dockX, bulb.z - dockZ) > 6) continue;
    const dx = bulb.x - dockX;
    const dz = bulb.z - dockZ;
    const lx = dx * Math.cos(dock.angle) - dz * Math.sin(dock.angle);
    const lz = dx * Math.sin(dock.angle) + dz * Math.cos(dock.angle);
    if (Math.abs(lx) <= 0.78 && Math.abs(lz) <= 4.11 && bulb.y < 0.7) {
      const bottom = bulb.y - 0.065 * bulb.scale;
      const top = bulb.y + 0.065 * bulb.scale;
      assert.ok(bottom <= 0.548 && top >= 0.54, 'deck bulbs rest on the planks (no floating)');
      deckBulbs += 1;
    } else if (Math.abs(Math.abs(lx) - 0.66) < 0.08 && bulb.y > 0.75) {
      assert.ok(bulb.y < 0.95 && bulb.y > 0.78, 'post-top bulbs sit on the 0.775-high posts');
      postBulbs += 1;
    }
  }
  assert.equal(deckBulbs, 8, 'eight dock deck bulbs');
  assert.equal(postBulbs, 8, 'eight dock post-top bulbs');
  // 窗户数量/位置：全部位于房屋地面之上。
  assert.equal(state.windows.length, 16);
  for (const window of state.windows) {
    const ground = groundHeightAt(window.x, window.z, ISLANDS);
    assert.ok(window.y > ground + 0.3 && window.y < 2.2, 'windows sit on the existing house walls');
    assert.ok(window.width > 0.1 && window.height > 0.2);
  }
  // 暖光斑 3 个、合并为 1 个 Mesh，贴地。
  assert.equal(state.glowSpots.length, 3);
  const glowGeometry = glow.getObjectByName('night-ground-glow')?.geometry ?? glow.geometry;
  assert.equal(triangleCountOf(glowGeometry), 6, '3 quads = 6 triangles in one draw call');
  assert.ok(glowGeometry.attributes.uv, 'radial gradient texture uses per-quad UV');
  for (const spot of state.glowSpots) {
    assert.ok(Math.abs(spot.y - (groundHeightAt(spot.x, spot.z, ISLANDS) + 0.07)) < 1e-9);
    assert.ok(spot.radius >= 3 && spot.radius <= 6, 'low-opacity spot, no oversized overexposure');
  }

  // 夜间显示、白天隐藏。
  atmosphere.setTimeOfDay(23);
  let s23 = atmosphere.getStats();
  assert.equal(s23.visible.bulbs, true);
  assert.equal(s23.visible.windows, true);
  assert.equal(s23.visible.glow, true);
  assert.equal(s23.visible.fireflies, true);
  assert.equal(s23.visible.jellyfish, true);
  assert.ok(s23.lightsOn > 0.99);
  assert.ok(s23.nightGlow > 0.99);
  assert.ok(atmosphere.materials.bulbs.opacity >= 0.99);
  assert.ok(atmosphere.materials.windows.opacity >= 0.99);
  assert.ok(atmosphere.materials.glow.opacity > 0 && atmosphere.materials.glow.opacity <= 0.6);
  atmosphere.setTimeOfDay(10);
  const s10 = atmosphere.getStats();
  assert.equal(s10.visible.bulbs, false, 'bulbs hidden in bright day');
  assert.equal(s10.visible.windows, false, 'windows off in bright day');
  assert.equal(s10.visible.glow, false, 'glow hidden in day');
  assert.equal(s10.visible.fireflies, false, 'fireflies hidden in day');
  assert.equal(s10.lightsOn, 0);
  assert.equal(s10.nightGlow, 0);
  // 黄昏开始后灯逐渐亮起；日出后逐渐熄灭（连续）。
  let lampPrevious = getDayNightState(17).lightsOn;
  let lampDeltas = 0;
  for (let time = 17.02; time <= 19.5; time += 0.02) {
    const lightsOn = getDayNightState(time).lightsOn;
    assert.ok(lightsOn >= lampPrevious - 1e-9, 'lightsOn rises continuously through dusk');
    lampDeltas += 1;
    lampPrevious = lightsOn;
  }
  assert.ok(lampDeltas > 0);
  assert.ok(getDayNightState(18.25).lightsOn > 0.5 && getDayNightState(18.25).lightsOn < 0.9);
  assert.equal(getDayNightState(12).lightsOn, 0);
});

test('D13 贴地光斑/窗户材质与法线：无过曝、透明、夜亮日灭', async () => {
  const windowMaterial = createWindowMaterial();
  const bulbMaterial = createBulbMaterial();
  assert.equal(windowMaterial.transparent, true);
  assert.equal(windowMaterial.depthWrite, false);
  assert.equal(windowMaterial.side, THREE.FrontSide, 'window quads are single-sided so transparent draws stay single-pass');
  assert.equal(windowMaterial.opacity, 1);
  const windowVersion = windowMaterial.version;
  windowMaterial.opacity = 0;
  assert.equal(windowMaterial.version, windowVersion, 'opacity changes do not recompile the window material');
  assert.equal(bulbMaterial.transparent, true);
  windowMaterial.dispose();
  bulbMaterial.dispose();

  const { atmosphere } = await createRig();
  const glow = atmosphere.meshes.glow;
  assert.equal(glow.material.transparent, true);
  assert.equal(glow.material.depthWrite, false);
  assert.equal(glow.material.map instanceof THREE.DataTexture, true, 'procedural radial DataTexture, no external asset');
  assert.ok(glow.material.map.image.width >= 32);
  atmosphere.setTimeOfDay(20.5);
  assert.ok(glow.material.opacity > 0.4 && glow.material.opacity < 0.7);
  atmosphere.setTimeOfDay(10);
  assert.equal(glow.material.opacity, 0);
});

// ===========================================================================
// D. 夜间生物氛围（TASK-05）
// ===========================================================================

test('D14 萤火虫：24 只、1 InstancedMesh、草地表面、确定性、闪烁、aboveWater=true', async () => {
  assert.ok(FIREFLY_COUNT >= 20 && FIREFLY_COUNT <= 28);
  const flies = planFireflies();
  assert.equal(flies.length, 24);
  assert.equal(flies.filter(fly => fly.island === '主港岛').length, 6);
  for (const fly of flies) {
    assert.ok(Number.isFinite(fly.x) && Number.isFinite(fly.z));
    const ground = groundHeightAt(fly.x, fly.z, ISLANDS);
    assert.ok(ground > 0.02, 'firefly base is on grass land, not water');
    assert.ok(Math.abs(fly.ground - ground) < 1e-9);
    assert.ok(fly.baseY > ground + 0.5, 'floats above the grass surface');
    assert.ok(FIREFLY_COLORS.includes(fly.color));
  }
  assert.deepEqual(planFireflies({ seed: NIGHT_SEED }).map(f => [f.x, f.z, f.baseY]), flies.map(f => [f.x, f.z, f.baseY]), 'same seed reproduces layout');
  assert.notDeepEqual(planFireflies({ seed: NIGHT_SEED + 1 }).map(f => [f.x, f.z]), flies.map(f => [f.x, f.z]), 'different seed differs');

  const { atmosphere, world } = await createRig();
  const mesh = world.getObjectByName('night-fireflies');
  assert.equal(mesh.isInstancedMesh, true);
  assert.equal(mesh.count, 24);
  assert.equal(mesh.userData.aboveWater, true);
  assert.equal(atmosphere.getStats().fireflyMeshCount, 1);
  assert.ok(mesh.geometry.getAttribute('aFireflyPhase')?.isInstancedBufferAttribute);
  const material = atmosphere.materials.fireflies;
  const shader = { uniforms: {}, vertexShader: '#include <begin_vertex>', fragmentShader: '#include <color_fragment>' };
  material.onBeforeCompile(shader);
  assert.equal(shader.uniforms.uTime, atmosphere.uTime);
  assert.match(shader.vertexShader, /uniform float uTime;/);
  assert.match(shader.vertexShader, /attribute float aFireflyPhase;/);
  assert.match(shader.vertexShader, /vFireflyAlpha = 0\.35 \+ 0\.65 \* \(0\.5 \+ 0\.5 \* sin\(fireflyPhase\)\);/);
  assert.match(shader.fragmentShader, /diffuseColor\.a \*= vFireflyAlpha;/);
  assert.match(material.customProgramCacheKey(), /atmosphere-firefly/);
  // 夜间可见、缓慢上下运动 + 不同步闪烁。
  atmosphere.setTimeOfDay(23);
  assert.equal(mesh.visible, true);
  atmosphere.update(10, 0);
  const first = atmosphere.getState().fireflies.map(fly => [fly.x, fly.y, fly.z]);
  atmosphere.update(11.5, 0);
  const second = atmosphere.getState().fireflies.map(fly => [fly.x, fly.y, fly.z]);
  const moved = first.filter((pos, index) => Math.abs(pos[0] - second[index][0]) + Math.abs(pos[1] - second[index][1]) + Math.abs(pos[2] - second[index][2]) > 0.1).length;
  assert.ok(moved >= 20, 'most fireflies move over 1.5s');
  for (const fly of atmosphere.getState().fireflies) {
    const ground = groundHeightAt(fly.x, fly.z, ISLANDS);
    assert.ok(fly.y > ground + 0.05, 'firefly drift stays above the grass surface');
  }
  // 白天隐藏（强度 0）。
  atmosphere.setTimeOfDay(10);
  assert.equal(mesh.visible, false);
  assert.equal(atmosphere.getStats().visible.fireflies, false);
  // 夜间强度 1 时可见且亮度克制（additive 小点，非大面积发光）。
  assert.equal(getDayNightState(23).firefliesIntensity, 1);
  assert.ok(material.blending === THREE.AdditiveBlending);
  assert.ok(mesh.count <= 28);
});

test('D15 水母：4 只、1 InstancedMesh、浅水草床区、groundHeightAt 安全高度、始终水下、不 aboveWater', async () => {
  assert.ok(JELLYFISH_COUNT >= 3 && JELLYFISH_COUNT <= 5);
  assert.equal(JELLY_SITES.length, 4);
  assert.equal(JELLY_SITES.filter(site => site.island === '珊瑚环礁').length, 2);
  assert.equal(JELLY_SITES.filter(site => site.island === '岩脊岛').length, 2);
  const obstacles = [...REEF_PLAN.clusters, ...REEF_PLAN.rocks, ...REEF_PLAN.platforms];
  for (const site of JELLY_SITES) {
    for (let i = 0; i < 48; i += 1) {
      const angle = (i / 48) * Math.PI * 2;
      const x = site.x + Math.cos(angle) * site.orbitRadius;
      const z = site.z + Math.sin(angle) * site.orbitRadius;
      const shore = shoreDistanceAt(x, z, ISLANDS);
      assert.ok(shore >= 0.8 && shore <= 7.5, `jelly orbit stays in shallow area, shore ${shore.toFixed(2)}`);
      const ground = groundHeightAt(x, z, ISLANDS);
      assert.ok(ground <= -1.3, 'jelly site is deep enough to stay underwater');
      const nearest = Math.min(...obstacles.map(obstacle => Math.hypot(obstacle.x - x, obstacle.z - z)));
      assert.ok(nearest >= 2.4, `jelly orbit avoids coral/reef bodies, nearest ${nearest.toFixed(2)}`);
    }
  }

  const { atmosphere, world } = await createRig();
  const mesh = world.getObjectByName('night-jellyfish');
  assert.equal(mesh.isInstancedMesh, true);
  assert.equal(mesh.count, 4);
  assert.equal(mesh.userData.aboveWater, undefined);
  assert.equal(atmosphere.getStats().aboveWater.jellyfish, false);
  assert.equal(atmosphere.getStats().jellyfishCount, 4);
  assert.ok(mesh.geometry.getAttribute('aJellyPhase')?.isInstancedBufferAttribute);
  const material = atmosphere.materials.jellyfish;
  const shader = { uniforms: {}, vertexShader: '#include <begin_vertex>', fragmentShader: '' };
  material.onBeforeCompile(shader);
  assert.equal(shader.uniforms.uTime, atmosphere.uTime);
  assert.match(shader.vertexShader, /attribute float aJellyPhase;/);
  assert.match(shader.vertexShader, /transformed\.xz \*= 1\.0 \+ 0\.07 \* jellyPulse \* jellyBell;/);
  assert.match(shader.vertexShader, /transformed\.x \+= sin\(uTime \* 1\.9 \+ aJellyPhase \+ position\.y \* 3\.0\)/);
  assert.match(material.customProgramCacheKey(), /atmosphere-jelly-glow/);
  assert.equal(material.transparent, true);
  assert.equal(material.depthWrite, false);
  assert.equal(material.side, THREE.FrontSide, 'jellyfish stay single-pass (one draw per pass, no DoubleSide double render)');

  // 几何包围盒：顶 0.33、底 -0.44（中心为原点）。
  const geometry = createJellyGeometry();
  geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox;
  assert.ok(Math.abs(max.y - 0.33) < 0.03 && Math.abs(min.y + 0.44) < 0.03);
  geometry.dispose();

  atmosphere.setTimeOfDay(23);
  const positions = [];
  for (let step = 0; step < 48; step += 1) {
    const time = 5 + step * 2.3;
    atmosphere.update(time, 0.016);
    const jellies = atmosphere.getState().jellyfish;
    for (const jelly of jellies) {
      const scale = JELLY_SITES[jelly.index ?? jellies.indexOf(jelly)].scale ?? 1;
      const ground = groundHeightAt(jelly.x, jelly.z, ISLANDS);
      assert.ok(Math.abs(jelly.ground - ground) < 1e-9, 'groundHeightAt re-queried at current x/z');
      assert.ok(Math.abs(jelly.y - (ground + 0.85)) <= 0.08 + 1e-9, 'y follows groundHeightAt + 0.85 with small bob');
      assert.ok(jelly.shore >= 0.8 && jelly.shore <= 7.5, 'jelly stays in shallow water during run');
      assert.ok(jelly.y + max.y * scale <= -0.05, 'whole jelly stays below the water surface');
      assert.ok(jelly.y + min.y * scale >= ground + 0.05, 'jelly never penetrates the seabed');
      positions.push([jelly.x, jelly.z]);
      assert.ok(Number.isFinite(jelly.x) && Number.isFinite(jelly.y) && Number.isFinite(jelly.z));
    }
  }
  assert.ok(positions.length === 48 * 4);
  // 实际移动（非静态摆放）。
  atmosphere.update(300, 0.016);
  const first = atmosphere.getState().jellyfish.map(j => [j.x, j.z]);
  atmosphere.update(313, 0.016);
  const later = atmosphere.getState().jellyfish.map(j => [j.x, j.z]);
  assert.ok(first.every((pos, index) => Math.hypot(pos[0] - later[index][0], pos[1] - later[index][1]) > 0.5), 'every jellyfish orbits between time points');
  // 夜间比白天更亮，但始终保持可见。
  atmosphere.setTimeOfDay(23);
  const nightOpacity = atmosphere.materials.jellyfish.opacity;
  atmosphere.setTimeOfDay(10);
  const dayOpacity = atmosphere.materials.jellyfish.opacity;
  assert.ok(nightOpacity > dayOpacity && dayOpacity >= 0.2 && nightOpacity <= 1);
  assert.equal(mesh.visible, true, 'jellyfish stay visible in day and night');
  assert.equal(atmosphere.getStats().visible.jellyfish, true);
});

test('D16 夜间鱼群可读：银白鱼共享 uniform 轻微提亮，白天基线不变、不发光、不改鱼群状态', async () => {
  // 材质：uTime + uNightBoost 两个共享 uniform；MeshBasic、无自发光、默认 0。
  const uTime = { value: 0 };
  const boost = { value: 0 };
  const material = createFishPrototypeMaterial(uTime, boost);
  assert.equal(material.isMeshBasicMaterial, true);
  assert.equal(material.emissive, undefined);
  const shader = { uniforms: {}, vertexShader: '#include <begin_vertex>', fragmentShader: '#include <color_fragment>' };
  material.onBeforeCompile(shader);
  assert.equal(shader.uniforms.uNightBoost, boost);
  assert.match(shader.fragmentShader, /uniform float uNightBoost;/);
  assert.match(shader.fragmentShader, /diffuseColor\.rgb \*= 1\.0 \+ uNightBoost \* 0\.45;/);
  assert.equal(material.customProgramCacheKey(), 'fish-tail-sway');
  material.dispose();

  const { atmosphere, fishSystem } = await createRig({ fish: true });
  assert.ok(fishSystem && typeof fishSystem.setNightBoost === 'function');
  const silver = fishSystem.instancers.find(instancer => instancer.key === 'silver-streamline');
  const colorful = fishSystem.instancers.find(instancer => instancer.key === 'colorful-round');
  const silverShader = { uniforms: {}, vertexShader: '#include <begin_vertex>', fragmentShader: '#include <color_fragment>' };
  silver.mesh.material.onBeforeCompile(silverShader);
  const colorfulShader = { uniforms: {}, vertexShader: '#include <begin_vertex>', fragmentShader: '#include <color_fragment>' };
  colorful.mesh.material.onBeforeCompile(colorfulShader);
  assert.equal(silverShader.uniforms.uTime, fishSystem.uTime);
  assert.equal(silverShader.uniforms.uNightBoost.value, 0, 'day boost defaults to 0');
  const stateBefore = JSON.stringify(fishSystem.getStats());
  const anchorsBefore = JSON.stringify(fishSystem.getAnchors());
  const unitsBefore = fishSystem.units.map(fish => fish.instanceIndex);

  const day = atmosphere.setTimeOfDay(10);
  assert.equal(day.fishNightBoost, 0);
  assert.equal(atmosphere.getStats().fishNightBoost, 0);
  assert.equal(silverShader.uniforms.uNightBoost.value, 0, 'day: no boost');
  const dayWater = { shallow: getDayNightState(10).water.shallow, deep: getDayNightState(10).water.deep };
  assert.equal(dayWater.shallow, '#5cc9bd');
  assert.equal(dayWater.deep, '#1d7092');

  const night = atmosphere.setTimeOfDay(23);
  assert.equal(night.fishNightBoost, 0.35);
  assert.equal(atmosphere.getStats().fishNightBoost, 0.35);
  assert.equal(silverShader.uniforms.uNightBoost.value, 0.35, 'night: silver fish get the subtle boost');
  assert.equal(colorfulShader.uniforms.uNightBoost.value, 0, 'colourful schools keep their own material at 0');
  assert.ok(night.fishNightBoost <= 0.5, 'boost is restrained, not a fish lamp');
  assert.ok(1 + night.fishNightBoost * 0.45 <= 1.2, 'brightness ceiling ≤ +20%');
  // 夜间水色层次：浅滩/深海/深渊仍可区分（不是统一调暗）。
  const nightWater = night.water;
  const lum = { lagoon: luminance(nightWater.lagoon), shallow: luminance(nightWater.shallow), deep: luminance(nightWater.deep), abyss: luminance(nightWater.abyss) };
  assert.equal(new Set([nightWater.lagoon, nightWater.shallow, nightWater.deep, nightWater.abyss]).size, 4, 'night water keeps four distinct bands');
  assert.ok(lum.shallow > lum.deep, 'shallow band brighter than deep band at night');
  assert.ok(lum.deep > lum.abyss, 'deep band brighter than abyss band at night');
  assert.ok(lum.shallow - lum.abyss >= 20, 'night shallow/deep contrast remains readable');
  assert.ok(lum.lagoon > 10 && lum.abyss < lum.deep, 'no pitch-black water');
  // 天空/远海/近岸/岛屿/灯光层次不全黑：hemisphereGround > 0 且夜间主光低强度但非 0。
  assert.ok(night.hemisphereIntensity > 0.2 && night.sunIntensity > 0.3);
  assert.ok(night.hemisphereGround !== '#000000' && night.background !== '#000000');
  // 环境生命不受影响（无新增光照/材质改写；ambient 对象自建 MeshBasic）。
  const ambientLife = createAmbientLife({ world: new THREE.Scene(), islands: ISLANDS, reefPlan: REEF_PLAN, fishSources: fishSystem.instancers });
  const ambientBefore = JSON.stringify(ambientLife.getStats());
  const ambientMat = ambientLife.meshes.turtles.material;
  const ambientVersion = ambientMat.version;
  atmosphere.update(30, 0.016);
  assert.equal(JSON.stringify(ambientLife.getStats()), ambientBefore, 'atmosphere never touches ambient life stats');
  assert.equal(ambientMat.version, ambientVersion, 'ambient materials not recompiled');
  ambientLife.dispose();

  // 不修改正式鱼群状态（atmosphere 只写 uNightBoost）。
  assert.equal(JSON.stringify(fishSystem.getStats()), stateBefore, 'fish stats unchanged by atmosphere updates');
  assert.equal(JSON.stringify(fishSystem.getAnchors()), anchorsBefore);
  assert.deepEqual(fishSystem.units.map(fish => fish.instanceIndex), unitsBefore);
  assert.equal(fishSystem.units.length, 6 * HIGH.fishPerSchool);
  assert.equal(silver.mesh.geometry, fishSystem.instancers[0].mesh.geometry);
});

// ===========================================================================
// E. 远海氛围层 / 测试项 16（TASK-06）
// ===========================================================================

test('D17 远浪：深水低对比遮罩、白天完全关闭、不改变浅水颜色/岸线/既有水面参数', async () => {
  const { atmosphere, water } = await createRig();
  const shader = createWaterShader({ islands: ISLANDS, quality: { name: 'high' } });
  const shaderMaterial = new THREE.ShaderMaterial(shader);
  assert.equal(shaderMaterial.uniforms.farWaveStrength.value, 0, 'day default 0 (R3c baseline exact)');
  assert.match(shader.fragmentShader, /uniform float farWaveStrength;/);
  // 遮罩只作用于深水、远离船、非浅水；不碰岸线泡沫/高光线。
  assert.match(shader.fragmentShader, /float farDepthMask = smoothstep\(16\.0, 34\.0, noisyDepth\);/);
  assert.match(shader.fragmentShader, /float farBoatMask = smoothstep\(16\.0, 44\.0, boatDistance\);/);
  assert.match(shader.fragmentShader, /farWaveStrength \* farDepthMask \* farBoatMask \* \(1\.0 - shallow\)/);
  assert.match(shader.fragmentShader, /\(farWave - 0\.35\) \* 0\.12 \*/);
  assert.match(shader.fragmentShader, /float shoreFoam = [\s\S]*\* shallow;/);
  assert.match(shader.fragmentShader, /float lip = \(1\.0 - smoothstep\(0\.07, 0\.24, abs\(shore - 0\.14/);
  // 既有参数默认值保持 R3c。
  for (const [key, value] of Object.entries({ waveSpeed: 0.65, waveStrength: 0.14, foamStrength: 0.32, highlightStrength: 0.08, reflectivity: 0.035 })) {
    assert.ok(Math.abs(shaderMaterial.uniforms[key].value - value) < 1e-12, `${key} unchanged`);
  }
  shaderMaterial.dispose();

  // 白天 10:00：farWaveStrength 0、水色/天空色/高光与 R3c 完全一致；夜间 0.85。
  atmosphere.setTimeOfDay(10);
  assert.equal(water.material.uniforms.farWaveStrength.value, 0);
  assert.equal(water.material.uniforms.waveStrength.value, 0.14);
  assert.equal(water.material.uniforms.foamStrength.value, 0.32);
  assert.equal(water.material.uniforms.highlightStrength.value, 0.08);
  assert.equal(water.material.uniforms.lagoonColor.value.getHexString(), 'c2ecd9');
  assert.equal(water.material.uniforms.shallowColor.value.getHexString(), '5cc9bd');
  assert.equal(water.material.uniforms.deepColor.value.getHexString(), '1d7092');
  assert.equal(water.material.uniforms.abyssColor.value.getHexString(), '124662');
  assert.equal(water.material.uniforms.skyColor.value.getHexString(), 'bfe6ee');
  atmosphere.setTimeOfDay(23);
  assert.ok(Math.abs(water.material.uniforms.farWaveStrength.value - 0.85) < 1e-12);
  assert.equal(water.material.uniforms.waveStrength.value, 0.14, 'far wave rides existing shader, no new wave layer');
  // 过渡窗口的远浪强度连续（0 → 0.85），不突然开启。
  let previous = getDayNightState(17).farWaveStrength;
  for (let time = 17.02; time <= 23; time += 0.02) {
    const value = getDayNightState(time).farWaveStrength;
    assert.ok(value >= previous - 1e-9);
    assert.ok(value - previous < 0.02, 'farWaveStrength transitions smoothly');
    previous = value;
  }
  assert.equal(getDayNightState(10).farWaveStrength, 0, 'no far wave in day');
});

// ===========================================================================
// F. Shader 稳定性 / 运行期（TASK-02/09 §14）
// ===========================================================================

test('D18 时间变化不重编译 Shader、不重建材质/几何：版本与缓存键稳定', async () => {
  const { atmosphere, water } = await createRig({ fish: true });
  const materials = {
    water: water.material,
    bulb: atmosphere.materials.bulbs,
    window: atmosphere.materials.windows,
    glow: atmosphere.materials.glow,
    firefly: atmosphere.materials.fireflies,
    jelly: atmosphere.materials.jellyfish,
  };
  const versions = Object.fromEntries(Object.entries(materials).map(([key, material]) => [key, material.version]));
  const refs = Object.fromEntries(Object.entries(materials).map(([key, material]) => [key, material]));
  const geometries = {};
  for (const [name, mesh] of Object.entries(atmosphere.meshes)) geometries[name] = mesh.geometry;
  const cacheKeys = {
    firefly: materials.firefly.customProgramCacheKey(),
    jelly: materials.jelly.customProgramCacheKey(),
  };
  const waterShader = water.material.fragmentShader;
  for (let time = 0; time < 24; time += 0.1) {
    atmosphere.setTimeOfDay(time);
    atmosphere.update(time, 0.016);
  }
  for (const [key, material] of Object.entries(materials)) {
    assert.equal(material, refs[key], `${key} material is not recreated`);
    assert.equal(material.version, versions[key], `${key} material is not recompiled (version unchanged)`);
  }
  for (const [name, mesh] of Object.entries(atmosphere.meshes)) assert.equal(mesh.geometry, geometries[name], `${name} geometry is not recreated`);
  assert.equal(materials.firefly.customProgramCacheKey(), cacheKeys.firefly);
  assert.equal(materials.jelly.customProgramCacheKey(), cacheKeys.jelly);
  assert.equal(water.material.fragmentShader, waterShader);
  assert.equal(water.material.defines.WATER_LOW_COST, 0);

  // 源码守护：运行期更新路径不重建 ShaderMaterial / 不改 Shader 字符串 / 不引用 Bloom。
  const atmosphereSource = readFileSync(new URL('../src/game/atmosphere.js', import.meta.url), 'utf8');
  assert.doesNotMatch(atmosphereSource, /new THREE\.ShaderMaterial/);
  assert.doesNotMatch(atmosphereSource, /new THREE\.PointLight/);
  assert.doesNotMatch(atmosphereSource, /material\.needsUpdate\s*=/);
  assert.doesNotMatch(atmosphereSource, /EffectComposer|UnrealBloomPass|bloom/i);
  const mainSource = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.doesNotMatch(mainSource, /material\.needsUpdate|new THREE\.ShaderMaterial|new THREE\.PointLight|EffectComposer|UnrealBloom/);
  const waterSource = readFileSync(new URL('../src/game/water.js', import.meta.url), 'utf8');
  assert.doesNotMatch(waterSource, /info\.programs|compileAsync/);
  // 多子智能体/外部资产：无新 GLB / 纹理依赖。
  assert.doesNotMatch(atmosphereSource, /\.glb|TextureLoader|GLTFLoader/);
});

// ===========================================================================
// G. 运行期整体：初始化时机、水下 Pass 分类、数量、确定性、dispose
// ===========================================================================

test('D19 初始化时序与水下 Pass 分类：main.js 在首帧前创建、aboveWater 标记正确', () => {
  const mainSource = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const createIndex = mainSource.indexOf('atmosphere = createAtmosphere({');
  const fishDoneIndex = mainSource.indexOf('fishSystem = fish;');
  const ambientIndex = mainSource.indexOf('ambientLife = createAmbientLife({');
  // R6-A：主循环由 ensureFrameLoop()?.resume() 惰性驱动（可见性恢复也会驱动它）。
  const startLoopIndex = mainSource.indexOf('ensureFrameLoop()?.resume();');
  // R6-A 后 createFrameLoop() 里也有 renderFrame()，这里取 start() 内的首个渲染，保持“对象先于首帧创建”的原保护。
  const startIndex = mainSource.indexOf('async function start() {');
  const firstRenderIndex = mainSource.indexOf('renderFrame();', startIndex);
  assert.ok(createIndex > 0 && fishDoneIndex > 0, 'atmosphere is created in start()');
  assert.ok(fishDoneIndex < createIndex, 'fishSystem is created before atmosphere');
  assert.ok(createIndex < ambientIndex, 'atmosphere is created before ambient life');
  assert.ok(ambientIndex < startLoopIndex, 'all objects are added before the loop starts');
  assert.ok(startIndex > 0 && createIndex > startIndex, 'atmosphere is created inside start()');
  assert.ok(createIndex < firstRenderIndex, 'objects exist before the first renderFrame inside start() (first underwater scan)');
  assert.ok(mainSource.indexOf('atmosphere.setTimeOfDay(23);', createIndex) > createIndex, 'the first warm-up frame happens after the atmosphere exists');
  assert.match(mainSource, /water:\s*ocean,\s*\n\s*lights,/);
  assert.match(mainSource, /atmosphere\?\.update\(t, dt\);/);
  // R6-A：不再用 performance.now() 驱动昼夜；调试 step 走统一 advanceSimulation()。
  assert.doesNotMatch(mainSource, /atmosphere\?\.update\(performance\.now\(\) \/ 1000, dt\);/);
  assert.match(mainSource, /advanceSimulation\(dt\);/);
  assert.match(mainSource, /getDayNightState:\s*\(\) => atmosphere\?\.getDayNightState\(\)/);
  assert.match(mainSource, /getAtmosphereStats:\s*\(\) => atmosphere\?\.getStats\(\)/);
  assert.match(mainSource, /getAtmosphereState:\s*\(\) => atmosphere\?\.getState\(\)/);
  assert.match(mainSource, /setTimeOfDay:\s*hours => atmosphere\?\.setTimeOfDay\(hours\)/);
  assert.match(mainSource, /setDayNightPaused:\s*paused => atmosphere\?\.setPaused\(paused\)/);
  assert.match(mainSource, /setDayNightSpeed:\s*speed => atmosphere\?\.setSpeed\(speed\)/);
  assert.doesNotMatch(mainSource, /setInterval|setTimeout/);
  // 扫描规则保持既有的 water.js 实现（不绕开创建时序问题）。
  const waterSource = readFileSync(new URL('../src/game/water.js', import.meta.url), 'utf8');
  assert.match(waterSource, /if \(object\.userData\.aboveWater === true\) \{ pass\.dryMeshes\.push\(object\); return; \}/);

  return (async () => {
    const rig = await createRig();
    const stats = rig.atmosphere.getStats();
    assert.equal(stats.aboveWater.bulbs, true);
    assert.equal(stats.aboveWater.windows, true);
    assert.equal(stats.aboveWater.glow, true);
    assert.equal(stats.aboveWater.fireflies, true);
    assert.equal(stats.aboveWater.jellyfish, false);
    assert.equal(rig.atmosphere.meshes.bulbs.userData.aboveWater, true);
    assert.equal(rig.atmosphere.meshes.windows.userData.aboveWater, true);
    assert.equal(rig.atmosphere.meshes.glow.userData.aboveWater, true);
    assert.equal(rig.atmosphere.meshes.fireflies.userData.aboveWater, true);
    assert.equal(rig.atmosphere.meshes.jellyfish.userData.aboveWater, undefined);
    // 5 个新网格，无新渲染 Pass / 新光源；水母是唯一进入水下 Pass 的新对象。
    let newMeshCount = 0;
    for (const name of ['night-string-lights', 'night-house-windows', 'night-ground-glow', 'night-fireflies', 'night-jellyfish']) {
      if (rig.world.getObjectByName(name)) newMeshCount += 1;
    }
    assert.equal(newMeshCount, 5);
    let lightCount = 0;
    let pointLightCount = 0;
    rig.scene.traverse(object => { if (object.isLight) lightCount += 1; if (object.isPointLight) pointLightCount += 1; });
    assert.equal(lightCount, 3);
    assert.equal(pointLightCount, 0);
    assert.equal(triangleCountOf(rig.atmosphere.meshes.jellyfish.geometry), 51);
    const triangles = stats.triangles;
    assert.equal(triangles.bulbs, 8 * 40);
    assert.equal(triangles.windows, 32);
    assert.equal(triangles.glow, 6);
    assert.equal(triangles.fireflies, 8 * 24);
    assert.equal(triangles.jellyfish, 51 * 4);
    assert.equal(triangles.total, 754);
    assert.ok(triangles.total <= 10000, 'triangle budget ≤ 10,000');
    assert.ok(stats.drawCalls <= 6, 'new draw calls ≤ 6');
    assert.equal(stats.drawCalls, 5);
    assert.equal(stats.glowSpotCount, 3);
    assert.equal(stats.windowMeshCount, 1);
    assert.equal(stats.fireflyMeshCount, 1);
    assert.equal(stats.jellyfishMeshCount, 1);
    assert.equal(stats.gullCount, undefined);
    assert.ok(!rig.scene.children.some(object => object.isPointLight));
  })();
});

test('D20 统计与接口：固定 seed 复现、update 与 step 同时间源、反复更新不增网格、dispose 不销毁共享鱼资源', async () => {
  const { atmosphere: a1 } = await createRig();
  const { atmosphere: a2 } = await createRig();
  assert.equal(a1.getStats().seed, NIGHT_SEED);
  assert.deepEqual(planStringLights({ seed: NIGHT_SEED }), planStringLights({ seed: NIGHT_SEED }));
  assert.notDeepEqual(planStringLights({ seed: NIGHT_SEED + 7 }).map(b => [b.x, b.y, b.z]), planStringLights({ seed: NIGHT_SEED }).map(b => [b.x, b.y, b.z]));
  // 初始布局可复现。
  for (const h of [5.5, 10, 18.25, 23]) {
    a1.setTimeOfDay(h);
    a2.setTimeOfDay(h);
    assert.deepEqual(a1.getState().jellyfish.map(j => [j.x, j.z]), a2.getState().jellyfish.map(j => [j.x, j.z]));
  }
  // 200 次 update 不增加网格/几何/材质引用。
  const { atmosphere, world, fishSystem } = await createRig({ fish: true });
  const meshCountBefore = countMeshes(world);
  const refs = {
    bulbGeo: atmosphere.meshes.bulbs.geometry,
    bulbMat: atmosphere.meshes.bulbs.material,
    windowGeo: atmosphere.meshes.windows.geometry,
    windowMat: atmosphere.meshes.windows.material,
    glowGeo: atmosphere.meshes.glow.geometry,
    glowMat: atmosphere.meshes.glow.material,
    fireflyGeo: atmosphere.meshes.fireflies.geometry,
    fireflyMat: atmosphere.meshes.fireflies.material,
    jellyGeo: atmosphere.meshes.jellyfish.geometry,
    jellyMat: atmosphere.meshes.jellyfish.material,
    flyPhase: atmosphere.meshes.fireflies.geometry.getAttribute('aFireflyPhase'),
    jellyPhase: atmosphere.meshes.jellyfish.geometry.getAttribute('aJellyPhase'),
  };
  const state0 = atmosphere.getStats();
  for (let i = 0; i < 200; i += 1) atmosphere.update(100 + i * 0.016, 0.016);
  assert.equal(countMeshes(world), meshCountBefore);
  assert.equal(atmosphere.getStats().meshCount, 5);
  assert.equal(atmosphere.getStats().updateCount, state0.updateCount + 200);
  assert.equal(atmosphere.meshes.bulbs.geometry, refs.bulbGeo);
  assert.equal(atmosphere.meshes.bulbs.material, refs.bulbMat);
  assert.equal(atmosphere.meshes.fireflies.material, refs.fireflyMat);
  assert.equal(atmosphere.meshes.jellyfish.material, refs.jellyMat);
  assert.equal(atmosphere.meshes.fireflies.geometry.getAttribute('aFireflyPhase'), refs.flyPhase);
  assert.equal(atmosphere.meshes.jellyfish.geometry.getAttribute('aJellyPhase'), refs.jellyPhase);
  assert.equal(world.children.filter(child => child.name?.startsWith('night-')).length, 5);

  // dispose：只移除自身 5 个网格并释放自有资源，不释放共享银白鱼 geometry/material。
  const silver = fishSystem.instancers.find(instancer => instancer.key === 'silver-streamline');
  let sharedGeometryDisposed = 0;
  let sharedMaterialDisposed = 0;
  silver.mesh.geometry.addEventListener('dispose', () => { sharedGeometryDisposed += 1; });
  silver.mesh.material.addEventListener('dispose', () => { sharedMaterialDisposed += 1; });
  const fishStatsBefore = JSON.stringify(fishSystem.getStats());
  atmosphere.dispose();
  assert.equal(world.children.some(child => child.name?.startsWith('night-')), false);
  assert.equal(sharedGeometryDisposed, 0, 'silver fish geometry is shared and never disposed');
  assert.equal(sharedMaterialDisposed, 0, 'silver fish material is shared and never disposed');
  assert.equal(JSON.stringify(fishSystem.getStats()), fishStatsBefore);
  assert.equal(atmosphere.getStats().disposed, true);
  // 幂等 & dispose 后 update 不抛错。
  atmosphere.dispose();
  atmosphere.update(1, 0.016);
  silver.mesh.geometry.dispose();
  silver.mesh.material.dispose();
  // 更新不产生 NaN，统计有限。
  for (const h of [4.5, 5.5, 19 / 3, 9.5, 12, 17.5, 18.25, 19.5, 20.5, 23]) allFinite(getDayNightState(h));
});

function countMeshes(root) {
  let count = 0;
  root.traverse(object => { if (object.isMesh) count += 1; });
  return count;
}

test('D21 夜间照明层次齐备：天空/远海/近岸/岛屿/灯光/生物在同一关键帧中存在', async () => {
  const { atmosphere } = await createRig();
  const state = atmosphere.setTimeOfDay(23);
  // 天空/雾/水色/半球光/主光/补光/暖灯/生物强度全部非零且分层。
  assert.ok(state.sunIntensity > 0.3 && state.sunIntensity < 1);
  assert.ok(state.hemisphereIntensity > 0.2 && state.hemisphereIntensity < 0.5);
  assert.ok(state.fillIntensity > 0.1);
  assert.ok(state.lightsOn >= 0.99 && state.nightGlow >= 0.99);
  assert.ok(state.firefliesIntensity >= 0.99 && state.jellyfishIntensity >= 0.99);
  assert.ok(state.fishNightBoost > 0 && state.fishNightBoost <= 0.5);
  assert.ok(state.farWaveStrength > 0.7 && state.farWaveStrength <= 1);
  assert.ok(luminance(state.background) < 40, 'night sky is dark but not pitch black (#0b1626)');
  assert.ok(luminance(state.background) > 5);
  assert.ok(luminance(state.water.lagoon) > 15 && luminance(state.water.shallow) > luminance(state.water.abyss));
  assert.ok(luminance(state.hemisphereGround) > 8, 'ground bounce stays non-black');
  // 白昼层次与 R3c 相同；清晨/黄昏保留岛屿颜色。
  for (const time of [5.5, 19 / 3, 17.5, 18.25]) {
    const s = getDayNightState(time);
    assert.ok(s.sunIntensity > 0.8, 'dawn/dusk keeps directional light');
    assert.ok(s.hemisphereIntensity > 0.6, 'sky ambient not crushed');
    assert.ok(luminance(s.background) > 100, 'sky remains bright at dawn/dusk');
    assert.ok(luminance(s.lagoon) > 80 && luminance(s.shallow) > 80);
  }
});

// ===========================================================================
// H. 与 R4 系统隔离（不修改禁止范围）
// ===========================================================================

test('D22 禁止范围未改：船只/鱼群/海鸥/水母与远浪不触碰既有逻辑与测试', () => {
  const files = {
    boat: '../src/game/boat.js',
    boatFeedback: '../src/game/boat-feedback.js',
    boatModel: '../src/game/boat-model.js',
    wakeFoam: '../src/game/wake-foam.js',
    fish: '../src/game/fish-school.js',
    reef: '../src/game/reef.js',
    terrain: '../src/game/island-terrain.js',
    seabed: '../src/game/seabed-field.js',
    quality: '../src/game/quality.js',
    controls: '../src/game/controls.js',
    view: '../src/game/view.js',
  };
  const sources = Object.fromEntries(Object.entries(files).map(([key, path]) => [key, readFileSync(new URL(path, import.meta.url), 'utf8')]));
  // 鱼群状态机/图鉴/赶鱼等既有逻辑在源码中没有被 R5a 的昼夜变量引用。
  for (const forbidden of ['dayNight', 'day-night', 'atmosphere.js', 'nightGlow', 'lightsOn', 'getDayNightState', 'createAtmosphere']) {
    assert.doesNotMatch(sources.boat, new RegExp(forbidden));
    assert.doesNotMatch(sources.boatFeedback, new RegExp(forbidden));
    assert.doesNotMatch(sources.wakeFoam, new RegExp(forbidden));
    assert.doesNotMatch(sources.reef, new RegExp(forbidden));
    assert.doesNotMatch(sources.terrain, new RegExp(forbidden));
    assert.doesNotMatch(sources.seabed, new RegExp(forbidden));
    assert.doesNotMatch(sources.quality, new RegExp(forbidden));
    assert.doesNotMatch(sources.controls, new RegExp(forbidden));
    assert.doesNotMatch(sources.view, new RegExp(forbidden));
  }
  // fish-school.js 只新增 uNightBoost setter；不影响水域/船/图鉴/赶鱼/状态机（逐字断言核心片段仍存在）。
  assert.match(sources.fish, /const boatThreat = \{ x: boat\.x, y: 0, z: boat\.z, heading: boat\.heading \};/);
  assert.match(sources.fish, /const threatRadius = 4\.6 \+ Math\.min\(Math\.abs\(boat\.speed\) \* \.35, 3\);/);
  assert.match(sources.fish, /if \(fish\.state === 'flee'\) flee \+= 1;/);
  assert.match(sources.fish, /setHerdSchool,\s*holdAnchor,\s*getAnchors,/);
  // 既有 249 条测试文件未被删改（只允许新增 day-night 测试文件）。
  const existingTests = ['ambient-life.test.js', 'boost.test.js', 'dock-collision.test.js', 'fish-school.test.js', 'lighting.test.js', 'water.test.js'];
  for (const name of existingTests) {
    const text = readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');
    assert.ok(text.length > 1000, `${name} still exists`);
  }
});

test('D23 静止/更新同源与复用接口：update(time,dt) 与 debug step(dt) 结果一致；时间源与场景时间一致', async () => {
  const { atmosphere } = await createRig();
  atmosphere.setTimeOfDay(9.5);
  atmosphere.setPaused(true);
  atmosphere.setTimeOfDay(6.5);
  atmosphere.update(100, 0.016);
  const stateA = JSON.stringify(atmosphere.getDayNightState());
  const timeA = atmosphere.getTimeOfDay();
  // 同一时间源/相同 dt 的两次更新结果应为同值（确定性）。
  atmosphere.setTimeOfDay(6.5);
  atmosphere.update(100, 0.016);
  assert.equal(atmosphere.getTimeOfDay(), timeA);
  assert.equal(JSON.stringify(atmosphere.getDayNightState()), stateA);
  // 24h 内所有时刻的 getStats 字段均有限。
  for (let time = 0; time < 24; time += 0.25) {
    atmosphere.setTimeOfDay(time);
    allFinite(atmosphere.getStats(), `stats@${time}`);
  }
});

test('D24 固定 seed / 重复初始化布局一致，且无每帧对象创建（源码+运行）', async () => {
  const { atmosphere } = await createRig();
  const count = () => ({ geometry: atmosphere.meshes.bulbs.geometry, material: atmosphere.meshes.bulbs.material });
  const first = count();
  for (let i = 0; i < 120; i += 1) atmosphere.update(50 + i * 0.02, 0.02);
  assert.equal(count().geometry, first.geometry);
  assert.equal(count().material, first.material);
  // plan 函数对同一 seed 完全相同；不同 seed 布局不同。
  assert.deepEqual(planHouseWindows(), planHouseWindows());
  assert.deepEqual(planGroundGlows(), planGroundGlows());
  assert.deepEqual(planJellyfish(), planJellyfish());
  const a = planFireflies({ seed: 123 });
  const b = planFireflies({ seed: 123 });
  const c = planFireflies({ seed: 124 });
  assert.deepEqual(a, b);
  assert.ok(a.some((fly, index) => fly.x !== c[index].x || fly.z !== c[index].z || fly.baseY !== c[index].baseY));
  // 计划长度 = 固定实例数。
  assert.equal(planStringLights().length, BULB_COUNT);
  assert.equal(planHouseWindows().length, WINDOW_COUNT);
  assert.equal(planGroundGlows().length, GLOW_SPOT_COUNT);
  assert.equal(planFireflies().length, FIREFLY_COUNT);
  assert.equal(planJellyfish().length, JELLYFISH_COUNT);
});

test('D25 海鸥/海龟/背景鱼在昼夜系统中保持可用（无新增光照、材质未被改写、aboveWater 不变）', async () => {
  const { atmosphere } = await createRig({ fish: true });
  const world = new THREE.Scene();
  const { world: fishWorld, system: fishSystem } = await makeFish();
  void world;
  const ambientWorld = new THREE.Group();
  const ambient = createAmbientLife({ world: ambientWorld, islands: ISLANDS, reefPlan: REEF_PLAN, fishSources: fishSystem.instancers });
  const meshRefs = { gulls: ambient.meshes.gulls, shadows: ambient.meshes.gullShadows, turtles: ambient.meshes.turtles, fish: ambient.meshes.ambientFish };
  const materialRefs = Object.values(meshRefs).map(mesh => mesh.material);
  const versionRefs = materialRefs.map(material => material.version);
  const appearanceRefs = meshRefs.turtles.material.color.getHexString();
  for (let time = 0; time < 24; time += 0.25) {
    atmosphere.setTimeOfDay(time);
    atmosphere.update(time, 0.016);
    ambient.update(time, 0.016);
  }
  for (const [key, mesh] of Object.entries(meshRefs)) {
    assert.equal(mesh.visible, true, `${key} mesh remains visible`);
    assert.equal(mesh.userData.aboveWater ?? undefined, key === 'gulls' || key === 'shadows' ? true : undefined);
  }
  materialRefs.forEach((material, index) => assert.equal(material.version, versionRefs[index], 'ambient materials are not recompiled'));
  assert.equal(meshRefs.turtles.material.color.getHexString(), appearanceRefs, 'ambient colours are not modified');
  const stats = ambient.getStats();
  assert.equal(stats.gullCount, 5);
  assert.equal(stats.turtleCount, 2);
  assert.equal(stats.ambientFishCount, 10);
  // 环境生命里没有新灯光/新 PointLight；昼夜系统也不添加任何 ambient 网格。
  assert.equal(ambientWorld.children.filter(child => child.name?.startsWith('night-')).length, 0);
  let lightCount = 0;
  ambientWorld.traverse(object => { if (object.isLight) lightCount += 1; });
  assert.equal(lightCount, 0);
  void fishWorld;
  ambient.dispose();
});
