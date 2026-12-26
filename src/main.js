import * as THREE from 'three';
import {
  BOAT_BEAM,
  BOAT_DRAFT,
  BOAT_KEEL_CLEARANCE,
  BOAT_SAFE_DEPTH,
  BOAT_SHALLOW_DEPTH,
  createBoatState,
  getEffectiveMaxSpeed,
  getSailingInput,
  hullMinWaterDepth,
  shallowWaterSpeedFactor,
  stepBoat,
  START_POSITION,
  isAutoSailStuck,
  resolveBoatBarriers,
} from './game/boat.js';
import { getQualityProfile } from './game/quality.js';
import {
  DEFAULT_CAMERA_DISTANCE,
  clampCameraDistance,
  computeBoostCameraOffset,
  getCameraPose,
  getEffectiveCameraDistance,
  getOrthographicBounds,
} from './game/view.js';
import { createSceneWorld, ISLANDS } from './game/scene.js';
import { getDockBarrier, HARBOR_ROUTE, PORT_LAYOUT } from './game/scene-art.js';
import { createWater, getWaterParameters, setWaterParameters, setWaterDetail, updateWater, renderUnderwater } from './game/water.js';
import { loadBoatVisual, updateBoatWake, updateBoatWakeTrail } from './game/boat-model.js';
import { createWakeTrail, getBoatMotionPose, updateWakeTrail } from './game/boat-feedback.js';
import { loadPalmVisual } from './game/palm-model.js';
import { auditFishWater, createFishSystem } from './game/fish-school.js';
import { createAmbientLife, AMBIENT_SEED } from './game/ambient-life.js';
import { createAtmosphere } from './game/atmosphere.js';
import { createSplashSystem } from './game/splash-particles.js';
import { createWakeFoamSystem, applyWakeVariant as applyWakeTrailVariant, normalizeWakeVariant, WAKE_VARIANT_DEFAULT } from './game/wake-foam.js';
import { bindControls, isNavigableWaterAt } from './game/controls.js';
import { advanceFrameMark, shouldRenderFrame } from './game/render-budget.js';
import {
  FISH_SPECIES,
  HERD_BAY,
  HERD_STAY_DURATION,
  HERD_TARGET_SCHOOL,
  abandonHerd,
  clearCodexState,
  codexRows,
  createHerdState,
  finishHerdReturn,
  isBoostHeld,
  isManualDriving,
  loadCodexState,
  manualMove,
  observationProgress,
  persistCodexState,
  resetCodexObservation,
  startHerd,
  stepHerd,
  stepObservation,
} from './game/gameplay.js';
import { createGameplayUI } from './game/gameplay-ui.js';
import { createGameUI } from './game/game-ui.js';
import { createAudioSystem } from './game/audio.js';
import {
  createObservationMonitor,
  observationSnapshot,
} from './game/observation-feedback.js';
import {
  backToMenu,
  challengeResult,
  createRunCodex,
  createSession,
  isInputEnabled,
  isSimulationRunning,
  pauseSession,
  recordDiscovery,
  recordHerdSuccess,
  resumeSession,
  startChallenge,
  startFreeRoam,
  tickChallenge,
} from './game/game-session.js';
import { bestOf, loadChallengeBest, saveChallengeBest } from './game/challenge-store.js';
import { groundHeightAt } from './game/island-terrain.js';
import './styles.css';

const canvas = document.querySelector('#game-canvas');
const quality = getQualityProfile();
const scene = new THREE.Scene();
scene.background = new THREE.Color('#78d2d2');
scene.fog = new THREE.FogExp2('#70c8ca', 0.0014);

const initialBounds = getOrthographicBounds(DEFAULT_CAMERA_DISTANCE, innerWidth / innerHeight);
const camera = new THREE.OrthographicCamera(initialBounds.left, initialBounds.right, initialBounds.top, initialBounds.bottom, 0.1, 500);
const renderer = new THREE.WebGLRenderer({ canvas, antialias: quality.antialias, powerPreference: 'high-performance' });
renderer.setPixelRatio(quality.pixelRatio);
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = quality.shadows;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
// 手动累计 renderer.info：一帧含水下目标 pass 与主 pass，autoReset 会在每个 pass 开头清空读数。
renderer.info.autoReset = false;

const { world, islands, obstacles, navigationBlockers, palmGroups, routeMarkers, reef, vegetation, lights } = createSceneWorld(scene, quality);
const ocean = createWater({ islands, quality });
ocean.position.y = 0;
world.add(ocean);
// R1c-01：鱼群惊散水花（在首帧 renderUnderwater() 扫描之前创建；aboveWater=true，不进水下 Pass）。
const splashSystem = createSplashSystem({ world, quality, seed: 0x51a5b1 });
// R4A：点状 V 形泡沫尾迹（同样在首帧 renderUnderwater() 扫描之前创建；aboveWater=true，不进水下 Pass）。
const wakeFoam = createWakeFoamSystem({ world, seed: 0x7a4e0f });

const boat = createBoatState(START_POSITION);
const keys = new Set();
const marker = makePointerMarker();
let autoTarget = null;
let stuckTime = 0;
const barriers = ISLANDS.filter(island => island.type === 'port')
  .map(island => getDockBarrier(island, PORT_LAYOUT.dock));
const buoys = HARBOR_ROUTE.buoys.map(buoy => ({ x: buoy.x, z: buoy.z, radius: buoy.radius }));
const getWaterDepthAt = (x, z) => -groundHeightAt(x, z, islands);
// 取景距离 = 手动距离（滚轮/重置，20..72）+ 加速拉远量（满加速巡航 ≈8，平滑跟随）。
let manualCameraDistance = DEFAULT_CAMERA_DISTANCE;
let boostCameraOffset = 0;
let projectedCamera = null;
// 加速镜头一阶指数平滑的时间常数（秒）；1/6s 让拉远/回落都无跳帧，又不至于慢半拍。
const BOOST_CAMERA_FOLLOW_RATE = 6;
let currentIsland = '主港岛';
let boatObject = null;
const boatWakeTrail = createWakeTrail();
// R4A A/B 对照：默认 B（仅点状泡沫，隐藏尾带）；A 可切回对照（保留尾带并压到 0.30）；更新接口保留。
let wakeVariant = WAKE_VARIANT_DEFAULT;
function applyWakeVariant() {
  applyWakeTrailVariant(boatObject?.userData.wakeTrail ?? null, wakeVariant);
}
let fishSystem = null;
let ambientLife = null;
let atmosphere = null;
const codex = loadCodexState();
const herd = createHerdState();
let gameplayUI = null;
let gameUI = null;
const session = createSession();
let runCodex = createRunCodex();
let challengeBest = loadChallengeBest();
let controls = null;
let audio = null;
let observationMonitor = createObservationMonitor();
let simulationTime = 0;
let lastRun = 'freeRoam';
let renderedFrames = 0;
let framePasses = {
  underwater: { calls: 0, triangles: 0 },
  main: { calls: 0, triangles: 0 },
  total: { calls: 0, triangles: 0 },
};

function renderFrame() {
  renderer.info.reset();
  renderUnderwater(ocean, renderer, scene, camera);
  const underwaterCalls = renderer.info.render.calls;
  const underwaterTriangles = renderer.info.render.triangles;
  renderer.render(scene, camera);
  const totalCalls = renderer.info.render.calls;
  const totalTriangles = renderer.info.render.triangles;
  framePasses = {
    underwater: { calls: underwaterCalls, triangles: underwaterTriangles },
    main: { calls: totalCalls - underwaterCalls, triangles: totalTriangles - underwaterTriangles },
    total: { calls: totalCalls, triangles: totalTriangles },
  };
}

function makePointerMarker() {
  const ring = new THREE.Mesh(new THREE.RingGeometry(.7, .85, 32), new THREE.MeshBasicMaterial({ color: '#ffe08a', transparent: true, opacity: .9, side: THREE.DoubleSide }));
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = .24;
  ring.visible = false;
  world.add(ring);
  return ring;
}

function currentCameraDistance() {
  return getEffectiveCameraDistance(manualCameraDistance, boostCameraOffset);
}

function updateCameraProjection() {
  const distance = currentCameraDistance();
  const aspect = innerWidth / innerHeight;
  if (projectedCamera && projectedCamera.distance === distance && projectedCamera.manualDistance === manualCameraDistance && projectedCamera.aspect === aspect) return;
  const bounds = getOrthographicBounds(distance, aspect, manualCameraDistance);
  camera.left = bounds.left;
  camera.right = bounds.right;
  camera.top = bounds.top;
  camera.bottom = bounds.bottom;
  camera.updateProjectionMatrix();
  projectedCamera = { distance, manualDistance: manualCameraDistance, aspect };
}

function snapCamera() {
  const pose = getCameraPose(boat, currentCameraDistance(), innerWidth / innerHeight, manualCameraDistance);
  camera.position.set(pose.position.x, pose.position.y, pose.position.z);
  camera.lookAt(pose.lookAt.x, pose.lookAt.y, pose.lookAt.z);
}

function updateCamera(dt) {
  const effectiveMaxSpeed = getEffectiveMaxSpeed(boat.boostProgress);
  const targetOffset = computeBoostCameraOffset({ boostProgress: boat.boostProgress, speed: boat.speed, effectiveMaxSpeed });
  const follow = 1 - Math.exp(-BOOST_CAMERA_FOLLOW_RATE * Math.max(0, dt));
  boostCameraOffset += (targetOffset - boostCameraOffset) * follow;
  if (Math.abs(targetOffset - boostCameraOffset) < 0.0001) boostCameraOffset = targetOffset;
  updateCameraProjection();
  const pose = getCameraPose(boat, currentCameraDistance(), innerWidth / innerHeight, manualCameraDistance);
  const desired = new THREE.Vector3(pose.position.x, pose.position.y, pose.position.z);
  camera.position.lerp(desired, 1 - Math.pow(.0008, dt));
  camera.lookAt(pose.lookAt.x, pose.lookAt.y, pose.lookAt.z);
}

function resetCamera() {
  manualCameraDistance = DEFAULT_CAMERA_DISTANCE;
  updateCameraProjection();
  snapCamera();
}

function setPointerTarget(point) {
  autoTarget = { x: point.x, z: point.z };
  marker.position.set(point.x, .24, point.z);
  marker.visible = true;
}

function clearPointerTarget() {
  autoTarget = null;
  marker.visible = false;
}

function updateIslandStatus() {
  let nearest = { name: '开放海域', d: Infinity, radius: 0 };
  for (const item of islands) {
    const d = Math.hypot(boat.x - item.x, boat.z - item.z);
    if (d < nearest.d) nearest = { name: item.name, d, radius: item.radius };
  }
  currentIsland = nearest.d < nearest.radius * 1.7 ? nearest.name : '开放海域';
}

function updateBoat(dt) {
  // 手动驾驶只认 WASD / 方向键；B 等按键不会取消点击自动航行。
  const hasKeyboard = isManualDriving(keys);
  const manual = manualMove(keys);
  // Shift 只加速，不算移动输入：按住 Shift 不取消 autoTarget（自动航行同样适用加速上限）。
  const boost = isBoostHeld(keys);
  let moveX = manual.moveX;
  let moveZ = manual.moveZ;
  if (autoTarget && !hasKeyboard) {
    const dx = autoTarget.x - boat.x;
    const dz = autoTarget.z - boat.z;
    const distance = Math.hypot(dx, dz);
    moveX = dx;
    moveZ = dz;
    const scale = Math.max(Math.hypot(moveX, moveZ), 1);
    moveX /= scale;
    moveZ /= scale;
    if (distance < .9) {
      clearPointerTarget();
      moveX = 0;
      moveZ = 0;
    }
  }
  const sailing = getSailingInput(moveX, moveZ, boat.heading);
  stepBoat(boat, { ...sailing, dt, boost }, { obstacles, buoys, getWaterDepth: getWaterDepthAt });
  resolveBoatBarriers(boat, barriers);
  if (autoTarget && !hasKeyboard) {
    const state = isAutoSailStuck(stuckTime, boat.speed, dt);
    stuckTime = state.time;
    if (state.stuck) { clearPointerTarget(); stuckTime = 0; }
  } else stuckTime = 0;
  if (boatObject) {
    const time = simulationTime;
    const pose = getBoatMotionPose(boat, time);
    boatObject.position.set(boat.x, pose.y, boat.z);
    boatObject.rotation.set(pose.pitch, boat.heading, pose.roll);
    updateBoatWake(boatObject, boat.speed);
    updateBoatWakeTrail(boatObject.userData.wakeTrail, updateWakeTrail(boatWakeTrail, boat, time), time);
    wakeFoam.update(boatWakeTrail.points, time, boat);
  }
  // R6-B：引擎音量/音高跟随真实 boat.speed 与 boostProgress；不创建节点、不改船只物理。
  audio?.updateEngine({
    speed: boat.speed,
    boostProgress: boat.boostProgress,
    dt,
    active: isSimulationRunning(session) && session.state !== 'result',
  });
  updateIslandStatus();
}

function beginHerd() {
  if (!fishSystem || activeHerd().phase !== 'idle' || !isInputEnabled(session)) return;
  const target = activeHerd();
  startHerd(target);
  // 新一次赶鱼开始：允许这一次的真实 herd-success 再播一次成功音（同一次事件仍只播一次）。
  audio?.resetHerdCue?.();
  fishSystem.setHerdSchool(HERD_TARGET_SCHOOL);
}

function cancelHerd() {
  const target = activeHerd();
  if (target.phase !== 'herding') return;
  abandonHerd(target);
  fishSystem?.setHerdSchool(null);
}

function updateHerd(dt) {
  if (!fishSystem) return;
  const target = activeHerd();
  const fish = fishSystem.getSchoolFish(HERD_TARGET_SCHOOL);
  const events = stepHerd(target, dt, { fish });
  for (const event of events) {
    if (event.type !== 'herd-success') continue;
    // 成功后：停止赶鱼，锚点停在浅湾 20 秒，再平滑返回原位
    fishSystem.setHerdSchool(null);
    fishSystem.holdAnchor(HERD_TARGET_SCHOOL, HERD_STAY_DURATION);
    gameplayUI?.showToast(`赶鱼成功！用时 ${event.elapsed.toFixed(1)} 秒 · 鱼群将在浅湾停留 ${HERD_STAY_DURATION} 秒`);
    if (session.state === 'challenge') {
      // 挑战中的赶鱼成功由结算统一播放结果音（settleChallenge），这里不重复播赶鱼音。
      recordHerdSuccess(session, { elapsed: event.elapsed });
    } else {
      // 自由巡航：短促温暖的成功和弦（一次）。
      audio?.playHerdSuccess();
    }
  }
  if (target.phase === 'returning') {
    const anchor = fishSystem.getAnchors()[HERD_TARGET_SCHOOL];
    if (!anchor || Math.hypot(anchor.x - anchor.baseX, anchor.z - anchor.baseZ) < 0.15) finishHerdReturn(target);
  }
}

// ---------- R6-A：一局游戏闭环 ----------

// 当前一局使用的图鉴与赶鱼状态：挑战用本局独立状态，自由巡航复用现有永久图鉴与赶鱼状态。
function activeCodex() {
  return session.mode === 'challenge' ? runCodex : codex;
}

function activeHerd() {
  return session.mode === 'challenge' ? challengeHerd : herd;
}

function mergeRunDiscoveries() {
  if (!runCodex.discovered.length) return;
  const merged = [...codex.discovered];
  for (const species of runCodex.discovered) if (!merged.includes(species)) merged.push(species);
  if (merged.length !== codex.discovered.length) {
    codex.discovered = merged;
    persistCodexState(codex);
  }
}

function clearInputAndTargets() {
  keys.clear();
  autoTarget = null;
  stuckTime = 0;
  marker.visible = false;
}

// 统一复位：船、输入、自动航行、鱼群、赶鱼、本局观察、计时、镜头、水花与泡沫、昼夜与 HUD。
function resetRun() {
  const start = createBoatState(START_POSITION);
  Object.assign(boat, start);
  boatObject?.position.set(boat.x, .06, boat.z);
  boatObject?.rotation.set(0, boat.heading, 0);
  clearInputAndTargets();
  fishSystem?.reset();
  Object.assign(herd, createHerdState());
  Object.assign(challengeHerd, createHerdState());
  runCodex = createRunCodex();
  resetCodexObservation(codex);
  manualCameraDistance = DEFAULT_CAMERA_DISTANCE;
  boostCameraOffset = 0;
  projectedCamera = null;
  boatWakeTrail.points.length = 0;
  boatWakeTrail.lastSample = null;
  splashSystem.reset();
  wakeFoam.reset();
  atmosphere?.setPaused(false);
  atmosphere?.setSpeed(1);
  atmosphere?.setTimeOfDay(9.5);
  simulationTime = 0;
  updateCameraProjection();
  snapCamera();
  gameplayUI?.setPanel(false);
  gameplayUI?.update(0, { schools: fishSystem?.getSchoolStatus() ?? [], time: 0 });
  gameUI?.update(session, challengeBest);
}

function awardRunSummary() {
  const result = challengeResult(session);
  const previous = { ...challengeBest };
  challengeBest = bestOf(challengeBest, {
    success: result.success,
    score: result.score,
    stars: result.stars,
    elapsed: result.elapsed,
  });
  // bestOf 在不刷新时返回同一个对象，这里按字段比较，避免最佳成绩没有落盘。
  if (challengeBest.bestScore !== previous.bestScore
    || challengeBest.bestStars !== previous.bestStars
    || challengeBest.bestTime !== previous.bestTime) {
    saveChallengeBest(challengeBest);
  }
  mergeRunDiscoveries();
  return result;
}

function settleChallenge() {
  // 结算只在进入 result 的那一帧执行一次：重复调用会把同一局重复并入图鉴/最高分。
  if (settledRunId === runId) return lastSettlementResult;
  // 会话可能由 recordHerdSuccess() 直接进入 result，也可能由倒计时耗尽进入；两者都在这里统一结算。
  if (session.state !== 'result' || session.mode !== 'challenge') return lastSettlementResult;
  settledRunId = runId;
  const result = awardRunSummary();
  lastSettlementResult = result;
  gameUI?.showMenu(challengeBest);
  gameUI?.hideMenu();
  gameUI?.showResult(result, challengeBest);
  gameUI?.update(session, challengeBest);
  // 结算面板期间同样不接受驾驶输入：关门禁时会一并清空按键与自动航行目标。
  applyInputGate();
  // R6-B：进入结算时停引擎，按真实结果播放一次结果音（UI 按钮不能触发）。
  audio?.setGameActive(false);
  if (result.success) audio?.playChallengeSuccess();
  else audio?.playChallengeFailure();
  return result;
}

function applyInputGate() {
  const enabled = isInputEnabled(session);
  controls?.setEnabled(enabled);
  if (!enabled) clearInputAndTargets();
}

function startRun(mode) {
  clearInputAndTargets();
  observationMonitor.reset();
  fishSystem?.reset();
  const fresh = createHerdState();
  Object.assign(herd, fresh);
  Object.assign(challengeHerd, fresh);
  runCodex = createRunCodex();
  // 新一局从零开始观察：只清自由巡航上一局的观察进度与目标，永久图鉴保留；挑战照旧用独立的 runCodex。
  resetCodexObservation(codex);
  Object.assign(boat, createBoatState(START_POSITION));
  boatObject?.position.set(boat.x, .06, boat.z);
  boatObject?.rotation.set(0, boat.heading, 0);
  manualCameraDistance = DEFAULT_CAMERA_DISTANCE;
  boostCameraOffset = 0;
  projectedCamera = null;
  boatWakeTrail.points.length = 0;
  boatWakeTrail.lastSample = null;
  splashSystem.reset();
  wakeFoam.reset();
  atmosphere?.setPaused(false);
  atmosphere?.setSpeed(1);
  atmosphere?.setTimeOfDay(9.5);
  simulationTime = 0;
  if (mode === 'challenge') startChallenge(session);
  else startFreeRoam(session);
  runId += 1;
  settledRunId = -1;
  lastSettlementResult = null;
  gameUI?.hideMenu();
  gameUI?.update(session, challengeBest);
  updateCameraProjection();
  snapCamera();
  applyInputGate();
  // R6-B：新一局从当前模式开始（声音偏好不重置）；此调用可能来自菜单点击手势。
  audio?.startRun();
  audio?.setGameActive(true);
  return session.state;
}

function pauseRun() {
  if (!pauseSession(session)) return false;
  clearInputAndTargets();
  applyInputGate();
  audio?.setGameActive(false);
  gameUI?.update(session, challengeBest);
  return true;
}

function resumeRun() {
  if (!resumeSession(session)) return false;
  applyInputGate();
  audio?.activateFromGesture();
  audio?.setGameActive(true);
  gameUI?.update(session, challengeBest);
  return true;
}

function restartRun() {
  const mode = session.mode === 'challenge' || lastRun === 'challenge' ? 'challenge' : 'freeRoam';
  lastRun = mode;
  return startRun(mode);
}

function returnToMenu() {
  backToMenu(session);
  clearInputAndTargets();
  applyInputGate();
  audio?.setGameActive(false);
  gameUI?.showMenu(challengeBest);
  gameUI?.update(session, challengeBest);
}

function returnToFreeRoam() {
  lastRun = 'freeRoam';
  startRun('freeRoam');
}

const challengeHerd = createHerdState();
let runId = 0;
let settledRunId = -1;
let lastSettlementResult = null;

function stepChallengeClock(realSeconds) {
  if (session.state !== 'challenge') return;
  tickChallenge(session, realSeconds);
  if (session.state === 'result') settleChallenge();
}

// 统一推进一次游戏模拟：所有时间驱动系统共用 simulationTime。
function advanceSimulation(dt) {
  if (!isSimulationRunning(session)) return false;
  simulationTime += dt;
  const t = simulationTime;
  for (const palm of palmGroups) {
    palm.rotation.z = (palm.userData.baseTiltZ ?? 0) + Math.sin(t * .7 + palm.userData.windPhase) * .025;
    palm.userData.crown.rotation.x = Math.sin(t * .9 + palm.userData.windPhase) * .045;
  }
  for (const routeMarker of routeMarkers) routeMarker.position.y = Math.sin(t * .9 + routeMarker.userData.floatPhase) * .045;
  updateBoat(dt);
  fishSystem?.update(dt, boat, t);
  splashSystem.update(dt);
  const schools = fishSystem?.getSchoolStatus() ?? [];
  const observationState = activeCodex();
  const observationBefore = observationSnapshot(observationState);
  if (session.state === 'challenge') {
    const discoveries = stepObservation(observationState, dt, { boat, schools });
    const discoveredNow = discoveries.some(event => event.type === 'discovered');
    const interrupted = observationMonitor.check(observationBefore, observationSnapshot(observationState), { discovered: discoveredNow });
    if (interrupted) gameplayUI?.showToast(interrupted.message, 3.6);
    for (const event of discoveries) {
      if (event.type !== 'discovered') continue;
      recordDiscovery(session, event.speciesId);
      // 防御性同步：本局图鉴行、计分与会话三方始终一致。
      if (!runCodex.discovered.includes(event.speciesId)) runCodex.discovered.push(event.speciesId);
      // 任务书 §5.2：本局发现成功后即合并进永久图鉴（只增不减），并持久化。
      mergeRunDiscoveries();
      const species = FISH_SPECIES.find(item => item.id === event.speciesId);
      gameplayUI?.showToast(`本局发现：${species?.name ?? event.speciesId}`);
      audio?.playDiscovery(event.speciesId);
    }
  } else {
    const discoveries = stepObservation(observationState, dt, { boat, schools });
    const discoveredNow = discoveries.some(event => event.type === 'discovered');
    const interrupted = observationMonitor.check(observationBefore, observationSnapshot(observationState), { discovered: discoveredNow });
    if (interrupted) gameplayUI?.showToast(interrupted.message, 3.6);
    for (const event of discoveries) {
      if (event.type !== 'discovered') continue;
      persistCodexState(codex);
      const species = FISH_SPECIES.find(item => item.id === event.speciesId);
      gameplayUI?.showToast(`发现新鱼种：${species?.name ?? event.speciesId}`);
      audio?.playDiscovery(event.speciesId);
    }
  }
  updateHerd(dt);
  gameplayUI?.update(dt, { schools, time: t });
  reef?.update(t);
  atmosphere?.update(t, dt);
  ambientLife?.update(t, dt);
  updateCamera(dt);
  updateWater(ocean, t, boat);
  return true;
}

updateCameraProjection();
snapCamera();
gameplayUI = createGameplayUI({
  world,
  // 图鉴 UI 展示永久收藏；观察环用当前模式的观察状态（挑战里是本局 runCodex）。
  codex,
  herd: activeHerd,
  observationCodex: activeCodex,
  actions: {
    clearCodex: () => {
      clearCodexState(codex);
      persistCodexState(codex);
      gameplayUI?.showToast('已清空图鉴记录');
    },
    startHerd: beginHerd,
    abandonHerd: cancelHerd,
    isOverlayOpen: () => session.state === 'menu' || session.state === 'paused' || session.state === 'result',
  },
});
gameUI = createGameUI({
  actions: {
    // 菜单按钮是真实用户手势：开启声音偏好时，在这里允许创建/恢复 AudioContext（随后 startRun 进入游戏态）。
    startFreeRoam: () => { audio?.activateFromGesture(); lastRun = 'freeRoam'; startRun('freeRoam'); },
    startChallenge: () => { audio?.activateFromGesture(); lastRun = 'challenge'; startRun('challenge'); },
    pause: () => pauseRun(),
    resume: () => resumeRun(),
    restart: () => { audio?.activateFromGesture(); restartRun(); },
    mainMenu: () => returnToMenu(),
    again: () => { audio?.activateFromGesture(); restartRun(); },
    freeRoam: () => { audio?.activateFromGesture(); returnToFreeRoam(); },
    // 声音开关：手势入口，开启时创建/恢复 AudioContext；默认静音时只是关闭。
    toggleSound: () => {
      audio?.toggleMuted();
      gameUI?.updateAudioState?.(audio?.getState?.() ?? null);
    },
  },
});
audio = createAudioSystem();
gameUI.showMenu(challengeBest);
gameUI.update(session, challengeBest);
gameUI.updateAudioState(audio.getState());
controls = bindControls({
  canvas,
  camera,
  keys,
  getOcean: () => ocean,
  getNavigationBlockers: () => navigationBlockers,
  isNavigable: (x, z) => isNavigableWaterAt(x, z, islands),
  onTarget: setPointerTarget,
  onClearTarget: clearPointerTarget,
  onZoom: delta => {
    manualCameraDistance = clampCameraDistance(manualCameraDistance + delta);
    updateCameraProjection();
  },
  onReset: resetCamera,
});
controls.setEnabled(isInputEnabled(session));

window.__pirateGame = {
  getWaterParameters: () => getWaterParameters(ocean),
  setWaterParameters: parameters => setWaterParameters(ocean, parameters),
  setWaterDetail: detail => setWaterDetail(ocean, detail),
  getState: () => ({
    boat: {
      x: boat.x,
      z: boat.z,
      speed: boat.speed,
      heading: boat.heading,
      headingVelocity: boat.headingVelocity,
      velocity: { x: boat.vx, z: boat.vz },
      boostProgress: boat.boostProgress,
      effectiveMaxSpeed: getEffectiveMaxSpeed(boat.boostProgress),
      boosting: isBoostHeld(keys),
    },
    fish: fishSystem ? fishSystem.getStats() : { total: 0, animated: 0, instanced: 0, fleeing: 0, recovering: 0, pending: 0, clipCount: 0 },
    island: currentIsland,
    autoTarget: autoTarget ? { ...autoTarget } : null,
    quality: quality.name,
  }),
  getCameraState: () => {
    const distance = currentCameraDistance();
    return {
      distance,
      manualDistance: manualCameraDistance,
      boostOffset: boostCameraOffset,
      effectiveDistance: distance,
      position: camera.position.toArray(),
      direction: camera.getWorldDirection(new THREE.Vector3()).toArray(),
      bounds: [camera.left, camera.right, camera.top, camera.bottom],
    };
  },
  getPressedKeys: () => [...keys],
  getSceneStats: () => {
    let meshes = 0;
    let groups = 0;
    scene.traverse(object => { if (object.isMesh) meshes += 1; if (object.isGroup) groups += 1; });
    return {
      meshes,
      groups,
      render: {
        calls: framePasses.main.calls,
        triangles: framePasses.main.triangles,
        renderedFrames,
        targetFps: quality.targetFps,
        programs: renderer.info.programs?.length ?? null,
        passes: {
          underwater: { ...framePasses.underwater },
          main: { ...framePasses.main },
          total: { ...framePasses.total },
        },
      },
      boat: {
        source: boatObject?.userData.modelSource ?? null,
        parts: boatObject?.children.length ?? 0,
        scale: boatObject?.scale.x ?? 0,
        wakeOpacity: boatObject?.userData.wake?.material.opacity ?? 0,
      },
      palms: {
        count: palmGroups.length,
        source: palmGroups[0]?.userData.modelSource ?? null,
      },
      vegetation: {
        palms: vegetation.palmCount,
        shrubs: vegetation.shrubs,
        flowers: vegetation.flowers,
        palmMeshes: vegetation.palmMeshes,
        shrubInstancedMeshes: vegetation.shrubInstancedMeshes,
        flowerInstancedMeshes: vegetation.flowerInstancedMeshes,
        boulderMeshes: vegetation.boulderMeshes,
        drawCalls: vegetation.drawCalls,
      },
      harborRoute: {
        buoyCount: routeMarkers.length,
        buoyIds: routeMarkers.map(marker => marker.userData.routeId),
      },
      water: {
        isWater: Boolean(ocean.isWater),
        type: ocean.type,
        hasUnderwaterPass: Boolean(ocean.material.uniforms.tUnderwater.value),
        palette: ['lagoonColor', 'shallowColor', 'deepColor', 'abyssColor'].map(key => ocean.material.uniforms[key].value.getHexString()),
      },
    };
  },
  // R5a 调试：列出当前 WebGL 程序缓存键（用于验证昼夜切换不新增 Shader 编译）。
  getWebGLPrograms: () => (renderer.info.programs ?? []).map(program => program.cacheKey),
  getIslandDistances: () => ISLANDS.map(item => ({ name: item.name, distance: Math.hypot(boat.x - item.x, boat.z - item.z), radius: item.radius })),
  getReefStats: () => (reef ? reef.getStats() : null),
  getAmbientLifeStats: () => ambientLife?.getStats() ?? null,
  getAmbientLifeState: () => ambientLife?.getState() ?? null,
  getPhysicsState: () => {
    const minHullDepth = hullMinWaterDepth(boat.x, boat.z, boat.heading, getWaterDepthAt);
    return {
      constants: {
        beam: BOAT_BEAM,
        draft: BOAT_DRAFT,
        keelClearance: BOAT_KEEL_CLEARANCE,
        safeDepth: BOAT_SAFE_DEPTH,
        shallowDepth: BOAT_SHALLOW_DEPTH,
      },
      boat: {
        x: boat.x,
        z: boat.z,
        heading: boat.heading,
        speed: boat.speed,
        centerDepth: getWaterDepthAt(boat.x, boat.z),
        minHullDepth,
        shallowFactor: shallowWaterSpeedFactor(minHullDepth),
        navigable: isNavigableWaterAt(boat.x, boat.z, islands),
      },
      buoys: buoys.map(buoy => ({ ...buoy })),
      fish: fishSystem ? auditFishWater(fishSystem.units, islands) : null,
      navigation: {
        blockerCount: navigationBlockers.length,
        autoTarget: autoTarget ? { ...autoTarget } : null,
        markerVisible: marker.visible,
      },
    };
  },
  projectWorldToScreen: (x, y, z) => {
    const point = new THREE.Vector3(x, y, z).project(camera);
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + (point.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-point.y * 0.5 + 0.5) * rect.height,
      ndcZ: point.z,
      inView: point.x >= -1 && point.x <= 1 && point.y >= -1 && point.y <= 1 && point.z >= -1 && point.z <= 1,
    };
  },
  getDayNightState: () => atmosphere?.getDayNightState() ?? null,
  getAtmosphereStats: () => atmosphere?.getStats() ?? null,
  getAtmosphereState: () => atmosphere?.getState() ?? null,
  getTimeOfDay: () => atmosphere?.getTimeOfDay() ?? null,
  setTimeOfDay: hours => atmosphere?.setTimeOfDay(hours) ?? null,
  setDayNightPaused: paused => atmosphere?.setPaused(paused) ?? null,
  setDayNightSpeed: speed => atmosphere?.setSpeed(speed) ?? null,
  // 挑战里返回本局独立图鉴（含本局观察进度），自由巡航返回永久图鉴；两者不会互相覆盖。
  getCodexState: () => {
    const view = activeCodex();
    const permanentRows = codexRows(codex);
    return {
      mode: session.mode ?? 'freeRoam',
      // discovered/count/progress/target 为当前模式的观察与计分状态（挑战里是 runCodex）。
      discovered: [...view.discovered],
      count: view.discovered.length,
      total: FISH_SPECIES.length,
      targetSchoolId: view.targetSchoolId,
      targetSpeciesId: view.targetSpeciesId,
      progress: observationProgress(view),
      // 图鉴行与按钮始终展示永久收藏（任务书 §5.2）。
      rows: permanentRows,
      ringVisible: Boolean(gameplayUI?.observationRing.visible),
      ringY: gameplayUI?.observationRing.position.y ?? null,
      permanent: [...codex.discovered],
      permanentCount: codex.discovered.length,
      runDiscovered: [...runCodex.discovered],
    };
  },
  getSchoolStatus: () => fishSystem?.getSchoolStatus() ?? [],
  getSplashState: () => splashSystem.getStats(),
  // R4A 证据/调试：点状泡沫状态（含 A/B 方案与连续尾带当前可见性/不透明度）。
  getWakeFoamState: () => ({
    ...wakeFoam.getStats(),
    variant: wakeVariant,
    trailVisible: boatObject?.userData.wakeTrail?.visible ?? null,
    trailOpacity: boatObject?.userData.wakeTrail?.material?.opacity ?? null,
  }),
  getWakeFoamParticles: () => wakeFoam.getParticles(),
  setWakeVariant: variant => {
    wakeVariant = normalizeWakeVariant(variant);
    applyWakeVariant();
    return wakeVariant;
  },
  getWakeVariant: () => wakeVariant,
  clearCodex: () => {
    clearCodexState(codex);
    persistCodexState(codex);
  },
  getHerdState: () => ({
    // 挑战里返回本局赶鱼状态，自由巡航返回现有赶鱼状态（两者互不影响）。
    phase: activeHerd().phase,
    elapsed: activeHerd().elapsed,
    inside: activeHerd().inside,
    total: activeHerd().total,
    insideRatio: activeHerd().insideRatio,
    successAt: activeHerd().successAt,
    stay: activeHerd().stay,
    targetSchoolId: activeHerd().targetSchoolId,
    bay: { ...HERD_BAY },
    anchor: fishSystem ? fishSystem.getAnchors()[HERD_TARGET_SCHOOL] : null,
    bayRingVisible: Boolean(gameplayUI?.bayRing.visible),
    buttonDisabled: Boolean(document.querySelector('#herd-toggle')?.disabled),
  }),
  startHerd: () => beginHerd(),
  abandonHerd: () => cancelHerd(),
  // 证据/调试用：同步渲染一帧并导出当前画面；hideWater=true 时临时隐藏水面，看到水下地形与鱼群。
  captureSceneDataUrl: ({ hideWater = false } = {}) => {
    if (hideWater) ocean.visible = false;
    renderer.info.reset();
    renderer.render(scene, camera);
    const dataUrl = renderer.domElement.toDataURL('image/png');
    ocean.visible = true;
    renderer.render(scene, camera);
    return dataUrl;
  },
  setCodexPanel: open => gameplayUI?.setPanel(Boolean(open)),
  isCodexPanelOpen: () => Boolean(gameplayUI?.isPanelOpen()),
  setAutoTarget: (x, z) => setPointerTarget({ x, z }),
  getSessionState: () => ({
    state: session.state,
    mode: session.mode,
    resumedMode: session.resumedMode,
    remaining: session.remaining,
    elapsed: session.elapsed,
    pausedFrom: session.state === 'paused' ? session.resumedMode : null,
    score: session.score,
    stars: session.stars,
    discovered: [...session.discovered],
    herdSuccess: session.herdSuccess,
    success: session.success,
    result: session.result,
    inputEnabled: isInputEnabled(session),
    simulationRunning: isSimulationRunning(session),
    simulationTime,
    best: { ...challengeBest },
    runProgress: { ...runCodex.progress, target: runCodex.targetSchoolId },
    challengeHerd: { ...challengeHerd },
    menuVisible: gameUI?.elements?.menu ? !gameUI.elements.menu.hidden : null,
    pauseVisible: gameUI?.isPausedPanelOpen?.() ?? null,
    resultVisible: gameUI?.isResultPanelOpen?.() ?? null,
  }),
  // R6-B：音频状态（只读，供测试/取证）。
  getAudioState: () => (audio ? audio.getState() : null),
  isAudioMuted: () => (audio ? audio.isMuted() : true),
  setAudioMuted: muted => {
    audio?.setMuted(Boolean(muted));
    gameUI?.updateAudioState?.(audio?.getState?.() ?? null);
    return audio?.isMuted?.() ?? true;
  },
  toggleAudio: () => {
    audio?.toggleMuted();
    gameUI?.updateAudioState?.(audio?.getState?.() ?? null);
    return audio?.isMuted?.() ?? true;
  },
  activateAudioFromGesture: () => {
    const result = audio?.activateFromGesture?.() ?? false;
    gameUI?.updateAudioState?.(audio?.getState?.() ?? null);
    return result;
  },
  getObservationState: () => {
    const view = activeCodex();
    return { ...observationSnapshot(view), mode: session.mode ?? 'freeRoam', announced: observationMonitor.isAnnounced() };
  },
  getChallengeBest: () => ({ ...challengeBest }),
  // 取证/排障：帧循环与可见性状态（只读）。
  getFrameLoopState: () => ({
    ...frameLoopStateDebug,
    visibilityEvents: visibilityEvents.slice(-6),
    visibilityResume: visibilityResume.slice(-6),
    running: frameLoopState ? frameLoopState.isRunning() : null,
    hidden: typeof document !== 'undefined' ? document.hidden : null,
    visibility: typeof document !== 'undefined' ? document.visibilityState : null,
    renderedFrames,
  }),
  // 调试/取证：直接跑一次结算链路并回报每一步的中间值（只读观察，不改变游戏规则）。
  debugSettleTrace: () => {
    const result = challengeResult(session);
    const probe = bestOf({ version: 1, bestScore: 0, bestStars: 0, bestTime: null }, { success: result.success, score: result.score, stars: result.stars, elapsed: result.elapsed });
    const storage = (() => { try { return globalThis.localStorage; } catch { return null; } })();
    return { session: { state: session.state, result: session.result, score: session.score, stars: session.stars, finishedRemaining: session.finishedRemaining, finishedElapsed: session.finishedElapsed }, result, probe, currentBest: { ...challengeBest }, stored: (() => { try { return storage?.getItem('haidao.challenge.v1'); } catch { return null; } })() };
  },
  getRunCodex: () => ({ discovered: [...runCodex.discovered], progress: { ...runCodex.progress } }),
  hasFishReset: () => (fishSystem ? fishSystem.getResetCount() : 0),
  startMode: mode => startRun(mode === 'challenge' ? 'challenge' : 'freeRoam'),
  startChallengeMode: () => startRun('challenge'),
  startFreeRoamMode: () => startRun('freeRoam'),
  pauseGame: () => pauseRun(),
  resumeGame: () => resumeRun(),
  restartGame: () => restartRun(),
  returnMenu: () => returnToMenu(),
  resetRun: () => resetRun(),
  setBoatPosition: (x, z) => {
    boat.x = x;
    boat.z = z;
    if (boatObject) boatObject.position.set(x, .06, z);
  },
  step: (dt = 1 / 60) => {
    // 调试用固定步长：只推进一次统一的游戏模拟（与主循环同一路径）。
    advanceSimulation(dt);
    renderFrame();
    renderedFrames += 1;
    return window.__pirateGame.getState();
  },
};

function resize() {
  updateCameraProjection();
  renderer.setSize(innerWidth, innerHeight);
}
addEventListener('resize', resize);

// 主循环的驱动状态：定时器挂到模块级，即使 start() 中途异常也能由可见性变化重新驱动。
let frameLoopState = null;
const frameLoopStateDebug = { created: 0, resumed: 0, stopped: 0, resumeRequests: 0 };
const visibilityEvents = [];
const visibilityResume = [];

function ensureFrameLoop() {
  if (!fishSystem || !boatObject) return null;
  if (!frameLoopState) {
    frameLoopState = createFrameLoop();
    frameLoopStateDebug.created += 1;
  }
  return frameLoopState;
}

function createFrameLoop() {
  let last = performance.now();
  let lastRenderedAt = null;
  let animationFrame = 0;
  let lastWall = null;
  const targetFps = quality.targetFps;
  function frame(now) {
    if (document.hidden) {
      animationFrame = 0;
      return;
    }
    // 真实经过时间驱动挑战倒计时（不受物理 dt 的 0.05s 钳制影响）。
    // 注意：节流跳过的帧不能消费 lastWall，否则被跳过的时长会永久丢失，倒计时会慢于真实时间。
    const wallDt = lastWall === null ? 0 : Math.max(0, (now - lastWall) / 1000);
    if (!shouldRenderFrame(now, lastRenderedAt, targetFps)) {
      animationFrame = requestAnimationFrame(frame);
      return;
    }
    lastWall = now;
    const dt = Math.min((now - last) / 1000, .05);
    last = now;
    lastRenderedAt = advanceFrameMark(now, lastRenderedAt, targetFps);
    stepChallengeClock(wallDt);
    advanceSimulation(dt);
    // 赶鱼成功会让会话在 advanceSimulation() 内部直接进入 result；这里统一兜底结算一次。
    if (session.state === 'result' && session.mode === 'challenge') settleChallenge();
    gameUI?.update(session, challengeBest);
    renderFrame();
    renderedFrames += 1;
    animationFrame = requestAnimationFrame(frame);
  }
  function startLoop() {
    if (document.hidden || animationFrame) return;
    last = performance.now();
    lastRenderedAt = null;
    lastWall = null;
    animationFrame = requestAnimationFrame(frame);
  }
  return {
    stop() {
      frameLoopStateDebug.stopped += 1;
      if (animationFrame) cancelAnimationFrame(animationFrame);
      animationFrame = 0;
    },
    resume() {
      frameLoopStateDebug.resumeRequests += 1;
      // 调用方（可见性监听）已在 document.hidden 为 false 时分会到这条路径；此处不再重复读取 document.hidden。
      if (animationFrame) return;
      last = performance.now();
      lastRenderedAt = null;
      lastWall = null;
      animationFrame = requestAnimationFrame(frame);
      frameLoopStateDebug.resumed += 1;
    },
    isRunning: () => animationFrame !== 0,
  };
}

async function start() {
  const [visual, fish] = await Promise.all([
    loadBoatVisual(world),
    createFishSystem({
      world,
      quality,
      obstacles,
      islands,
      onSplash: event => {
        splashSystem.emitSplash({ x: event.x, z: event.z });
        // R6-B：群级惊散一次水花声（不按单鱼、不绕过既有群冷却；音频模块另有限流）。
        audio?.playSplash();
      },
    }),
    loadPalmVisual(palmGroups),
  ]);
  boatObject = visual;
  fishSystem = fish;
  atmosphere = createAtmosphere({
    scene,
    world,
    water: ocean,
    lights,
    fishSystem,
    islands,
    reefPlan: reef?.plan,
  });
  ambientLife = createAmbientLife({
    world,
    islands,
    reefPlan: reef?.plan,
    fishSources: fishSystem.instancers,
    seed: AMBIENT_SEED,
  });
  world.add(boatObject);
  applyWakeVariant();
  boatObject.position.set(boat.x, .06, boat.z);
  // R5a：加载阶段（loading 遮挡下）先在夜间状态真实渲染一帧，把串灯/窗/光斑/萤火虫等夜间材质
  // 的 Shader 程序全部创建好；恢复默认白昼并再渲染一帧。进入主循环后时间变化不再触发 Shader 编译。
  atmosphere.setTimeOfDay(23);
  renderFrame();
  atmosphere.setTimeOfDay(9.5);
  renderFrame();
  document.querySelector('#loading').style.display = 'none';

  // P：暂停 / 继续（两种模式通用）；Escape：图鉴打开时先关图鉴（由 gameplay-ui 处理），否则暂停（两种模式通用）。
  // 捕获阶段先于图鉴的冒泡监听执行：图鉴打开时由这里“吃掉” Escape，保证只关图鉴不暂停。
  addEventListener('keydown', event => {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.code === 'KeyP') {
      if (session.state === 'paused') resumeRun();
      else pauseRun();
      event.preventDefault();
    } else if (event.code === 'Escape' && gameplayUI?.isPanelOpen()) {
      // 只关闭图鉴，不暂停；阻止图鉴监听重复处理同一次按键。
      gameplayUI.setPanel(false);
      event.preventDefault();
      event.stopPropagation();
    } else if (event.code === 'Escape' && (session.state === 'challenge' || session.state === 'freeRoam')) {
      pauseRun();
      event.preventDefault();
    }
  }, true);
  ensureFrameLoop()?.resume();
}

// 模块级可见性处理：即使 start() 因异常或时序问题未跑完，也保证“隐藏停帧、可见恢复”。
document.addEventListener('visibilitychange', () => {
  // 取证计数：确认本监听确实被浏览器触发（隐藏/可见各一次）。
  visibilityEvents.push({ at: Math.round(performance.now()), hidden: document.hidden, phase: document.visibilityState });
  if (document.hidden) {
    // 离开标签页/窗口：先暂停当前一局并清空输入与自动航行目标，回来时停在暂停界面由玩家主动继续。
    if (session.state === 'challenge' || session.state === 'freeRoam') pauseRun();
    audio?.setGameActive(false);
    frameLoopState?.stop();
    return;
  }
  // 可见时确保循环在跑：若之前从未启动（start() 异常）则在这里惰性创建。
  visibilityResume.push({ at: Math.round(performance.now()), loop: Boolean(ensureFrameLoop()), fish: Boolean(fishSystem), boat: Boolean(boatObject) });
  ensureFrameLoop()?.resume();
});

// R6-B：页面卸载时释放音频（一个页面只用一个 AudioContext）。
addEventListener('pagehide', event => { if (!event.persisted) audio?.dispose?.(); });
addEventListener('beforeunload', () => audio?.dispose?.());

start();
