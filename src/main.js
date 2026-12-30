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
  resolveBoatBarriers,
} from './game/boat.js';
import { createAutoSail, getAutoSailInput } from './game/auto-sail.js';
import { getQualityProfile } from './game/quality.js';
import {
  DEFAULT_CAMERA_DISTANCE,
  clampCameraDistance,
  computeBoostCameraOffset,
  getCameraPose,
  getEffectiveCameraDistance,
  getOrthographicBounds,
  panCameraFocus,
  offscreenBoatArrow,
  cameraZoomStep,
} from './game/view.js';
import { createSceneWorld } from './game/scene.js';
import { CLASSIC_WORLD, MAP_A } from './game/world-data.js';
import { createMapStorage } from './game/map-storage.js';
import { getDockBarrier, PORT_LAYOUT } from './game/scene-art.js';
import { createWater, getWaterParameters, setWaterParameters, setWaterDetail, updateWater, renderUnderwater } from './game/water.js';
import { loadBoatVisual, updateBoatWake, updateBoatWakeTrail } from './game/boat-model.js';
import { createWakeTrail, getBoatMotionPose, updateWakeTrail } from './game/boat-feedback.js';
import { loadPalmVisual } from './game/palm-model.js';
import { auditFishWater, createFishSystem } from './game/fish-school.js';
import { createAmbientLife, AMBIENT_SEED } from './game/ambient-life.js';
import { createEcoClock, ecologicalPeriodAt, getEcoClockSnapshot, setEcoClockTime, syncEcoClock } from './game/eco-clock.js';
import { createEcoRuntime } from './game/eco-runtime.js';
import { periodRules } from './game/eco-period.js';
import { allocateEcoEventRecordId, appendEcoEventRecord, loadEcology, saveEcology } from './game/ecology-store.js';
import { createAtmosphere, mulberry32 } from './game/atmosphere.js';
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
  nextChallengeObservationLock,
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
  leaveTrail,
  pauseSession,
  recordDiscovery,
  recordHerdSuccess,
  resumeSession,
  startChallenge,
  startTrail,
  startFreeRoam,
  tickChallenge,
} from './game/game-session.js';
import { TRAILS, createTrail, saveTrailBest, stepTrail, trailPilotTarget } from './game/fish-trails.js';
import { createTrailUI } from './game/trail-ui.js';
import { bestOf, loadChallengeBest, saveChallengeBest } from './game/challenge-store.js';
import { groundHeightAt } from './game/island-terrain.js';
import { OFFSHORE_GROUNDS, offshorePort } from './game/offshore-config.js';
import {
  createOffshoreVoyage,
  startOffshoreVoyage,
  stepOffshoreVoyage,
  deployOffshorePot,
  haulOffshorePot,
  sortOffshorePot,
  deliverOffshoreVoyage,
  refuelOffshoreVoyage,
  offshoreInteraction,
  stepOffshoreObservation,
  offshoreSnapshot,
  offshoreEmergencyInput,
  capOffshoreEmergencySpeed,
} from './game/offshore-loop.js';
import { createOffshoreWorld } from './game/offshore-world.js';
import { createOffshoreUI } from './game/offshore-ui.js';

const canvas = document.querySelector('#game-canvas');
const bootQuery = new URLSearchParams(location.search);
const trialMode = bootQuery.get('seine') === '1';
const selectedWorld = bootQuery.get('map') === 'a' ? MAP_A : CLASSIC_WORLD;
const activeHerdBay = selectedWorld.herdBay ?? HERD_BAY;
const mapPreviewStore = selectedWorld === MAP_A ? createMapStorage('map-a-preview') : undefined;
const previewGround = selectedWorld.grounds?.find(ground => ground.id === bootQuery.get('ground'));
const mapAFishCenters = MAP_A.grounds.map(({ x, z }) => [x, z]);
const sampleSeabed = trialMode && bootQuery.get('survey') === 'seabed';
let trial = null;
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

const { world, islands, harborRoute, obstacles, navigationBlockers, palmGroups, routeMarkers, reef, vegetation, lights } = createSceneWorld(scene, quality, selectedWorld);
const seabedMesh = world.getObjectByName('seabed-field');
const seabedDraws = { main: 0, underwater: 0, triangles: 0 };
if (sampleSeabed) {
  seabedDraws.triangles = seabedMesh.geometry.index.count / 3;
  seabedMesh.onBeforeRender = activeRenderer => {
    seabedDraws[activeRenderer.getRenderTarget() ? 'underwater' : 'main']++;
  };
}
const ocean = createWater({ islands, quality });
// 两遍渲染常驻相同数量的裁剪面，避免反复切换着色器变体。
renderer.clippingPlanes = ocean.userData.underwater.planes;
ocean.position.y = 0;
world.add(ocean);
// R1c-01：鱼群惊散水花（在首帧 renderUnderwater() 扫描之前创建；aboveWater=true，不进水下 Pass）。
const splashSystem = createSplashSystem({ world, quality, seed: 0x51a5b1 });
// R4A：点状 V 形泡沫尾迹（同样在首帧 renderUnderwater() 扫描之前创建；aboveWater=true，不进水下 Pass）。
const wakeFoam = createWakeFoamSystem({ world, seed: 0x7a4e0f });
const offshorePortPoint = offshorePort(islands.find(island => island.type === 'port'), PORT_LAYOUT.dock);
const offshoreWorld = createOffshoreWorld({ world, grounds: OFFSHORE_GROUNDS, port: offshorePortPoint });

const boat = createBoatState(START_POSITION);
const keys = new Set();
const marker = makePointerMarker();
let autoTarget = null;
let autoSail = createAutoSail();
const barriers = islands.filter(island => island.type === 'port')
  .map(island => getDockBarrier(island, PORT_LAYOUT.dock));
const buoys = harborRoute.buoys.map(buoy => ({ x: buoy.x, z: buoy.z, radius: buoy.radius }));
const getWaterDepthAt = (x, z) => -groundHeightAt(x, z, islands);
// 跟船取景在手动缩放 20..72 上叠加加速余量；看海保留手动缩放。
let manualCameraDistance = DEFAULT_CAMERA_DISTANCE;
let boostCameraOffset = 0;
let projectedCamera = null;
let seaFocus = null;
const boatArrow = document.querySelector('#camera-boat-arrow');
const boatArrowDistance = boatArrow.querySelector('output');
const cameraZoomControls = document.querySelector('.camera-zoom');
const cameraCloser = document.querySelector('#camera-closer');
const cameraFarther = document.querySelector('#camera-farther');
const projectedBoat = new THREE.Vector3();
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
const codex = loadCodexState(mapPreviewStore);
const ecology = loadEcology(mapPreviewStore);
const herd = createHerdState();
let gameplayUI = null;
let gameUI = null;
let trailUI = null;
let trailRun = null;
let offshoreRun = null;
let offshoreUI = null;
let offshoreSeine = null;
let offshoreFishAudit = null;
let offshoreAuditTime = -Infinity;
const session = createSession();
let runCodex = createRunCodex();
let challengeBest = loadChallengeBest(mapPreviewStore);
let controls = null;
let audio = null;
let observationMonitor = createObservationMonitor();
let ecoRuntime = null;
let ecoClock = null;
let lastEcoRules = periodRules(null);
let simulationTime = 0;
let renderedFrames = 0;
let framePasses = {
  underwater: { calls: 0, triangles: 0 },
  main: { calls: 0, triangles: 0 },
  total: { calls: 0, triangles: 0 },
};
// 5 个事件鱼群适配对象与上下文在每个模拟步复用，避免逐帧创建数组/大量临时对象。
const ecoSchoolAdapters = Array.from({ length: 5 }, (_, index) => ({
  schoolId: index + 1, x: 0, z: 0, alert: 0, flee: 0,
}));
const ecoContext = {
  clock: null,
  mode: 'freeRoam',
  herdPhase: 'idle',
  herdTargetSchoolId: 0,
  boat: { x: 0, z: 0, speed: 0 },
  schools: ecoSchoolAdapters,
  observedSchoolId: null,
};
const ecoHud = {
  dayIndex: 0, minuteOfDay: 570, timeOfDay: 9.5, periodLabel: '昼', eventPhase: null,
};

function renderFrame() {
  if (sampleSeabed) {
    seabedDraws.main = seabedDraws.underwater = 0;
    const pose = getCameraPose({ x: 135, z: 58 }, DEFAULT_CAMERA_DISTANCE, innerWidth / innerHeight);
    camera.position.set(pose.position.x, pose.position.y, pose.position.z);
    camera.lookAt(pose.lookAt.x, pose.lookAt.y, pose.lookAt.z);
    const bounds = getOrthographicBounds(DEFAULT_CAMERA_DISTANCE, innerWidth / innerHeight);
    Object.assign(camera, bounds);
    camera.updateProjectionMatrix();
  }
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
  if (sampleSeabed) framePasses.seabed = { ...seabedDraws };
  return framePasses;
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
  cameraCloser.disabled = cameraZoomStep(manualCameraDistance, -1, aspect) === null;
  cameraFarther.disabled = cameraZoomStep(manualCameraDistance, 1, aspect) === null;
}

function snapCamera() {
  const pose = getCameraPose(seaFocus ?? boat, currentCameraDistance(), innerWidth / innerHeight, manualCameraDistance);
  camera.position.set(pose.position.x, pose.position.y, pose.position.z);
  camera.lookAt(pose.lookAt.x, pose.lookAt.y, pose.lookAt.z);
}

function updateCamera(dt) {
  if (offshoreSeine?.frame(innerWidth, innerHeight, manualCameraDistance)) {
    projectedCamera = null;
    return;
  }
  const effectiveMaxSpeed = getEffectiveMaxSpeed(boat.boostProgress);
  const targetOffset = seaFocus ? 0 : computeBoostCameraOffset({ boostProgress: boat.boostProgress, speed: boat.speed, effectiveMaxSpeed });
  const follow = 1 - Math.exp(-BOOST_CAMERA_FOLLOW_RATE * Math.max(0, dt));
  boostCameraOffset += (targetOffset - boostCameraOffset) * follow;
  if (Math.abs(targetOffset - boostCameraOffset) < 0.0001) boostCameraOffset = targetOffset;
  updateCameraProjection();
  const pose = getCameraPose(seaFocus ?? boat, currentCameraDistance(), innerWidth / innerHeight, manualCameraDistance);
  const desired = new THREE.Vector3(pose.position.x, pose.position.y, pose.position.z);
  camera.position.lerp(desired, 1 - Math.pow(.0008, dt));
  camera.lookAt(pose.lookAt.x, pose.lookAt.y, pose.lookAt.z);
  updateBoatArrow();
}

function resetCamera() {
  seaFocus = null;
  boatArrow.hidden = true;
  updateCameraProjection();
}

function resetCameraFromButton() {
  // 原复位按钮仍是确定机位，生态配对取证依赖其同步到位；C 和指向仍平滑跟回。
  manualCameraDistance = DEFAULT_CAMERA_DISTANCE;
  resetCamera();
  snapCamera();
}

function updateBoatArrow() {
  if (!seaFocus) return;
  camera.updateMatrixWorld();
  const projected = projectedBoat.set(boat.x, 0, boat.z).project(camera);
  const arrow = offscreenBoatArrow(projected, { width: innerWidth, height: innerHeight });
  boatArrow.hidden = !arrow;
  if (!arrow) return;
  boatArrow.style.left = `${arrow.x}px`;
  boatArrow.style.top = `${arrow.y}px`;
  boatArrow.style.setProperty('--boat-arrow-angle', `${arrow.angle}rad`);
  const label = `${Math.round(Math.hypot(boat.x - seaFocus.x, boat.z - seaFocus.z))} 格`;
  if (boatArrowDistance.textContent !== label) boatArrowDistance.textContent = label;
}

function panCamera(dx, dy) {
  if (!isInputEnabled(session) || (offshoreRun && offshoreRun.phase !== 'active')) return;
  seaFocus = panCameraFocus(seaFocus ?? boat, dx, dy, { halfHeight: camera.top, height: innerHeight });
  boostCameraOffset = 0;
  updateCameraProjection();
  snapCamera();
  updateBoatArrow();
}

function changeCameraZoom(delta) {
  if (!isInputEnabled(session) || (offshoreRun && offshoreRun.phase !== 'active')) return;
  manualCameraDistance = clampCameraDistance(manualCameraDistance + delta);
  updateCameraProjection();
}

function setPointerTarget(point) {
  if ((!trial && !isInputEnabled(session)) || !isNavigableWaterAt(point.x, point.z, islands)) return clearPointerTarget();
  if (offshoreSeine?.active() && !offshoreSeine.turnLimited()) return;
  if (trailRun) trailRun.guiding = false;
  autoSail = createAutoSail();
  autoTarget = { x: point.x, z: point.z };
  marker.position.set(point.x, .24, point.z);
  marker.visible = true;
}

function clearPointerTarget() {
  autoTarget = null;
  marker.visible = false;
}

function setTrailPilot(enabled) {
  if (session.state !== 'trail' || !trailRun || trailRun.inVoyage) return;
  clearPointerTarget();
  trailRun.guiding = enabled;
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
  if (!trial?.replaying) moveBoat(dt);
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

function moveBoat(dt) {
  // 手动驾驶只认 WASD / 方向键；B 等按键不会取消点击自动航行。
  const hasKeyboard = isManualDriving(keys);
  const manual = manualMove(keys);
  // Shift 只加速，不算移动输入：按住 Shift 不取消 autoTarget（自动航行同样适用加速上限）。
  const boost = isBoostHeld(keys);
  let sailing = getSailingInput(manual.moveX, manual.moveZ, boat.heading);
  if (hasKeyboard) {
    if (trailRun) trailRun.guiding = false;
    if (autoTarget) clearPointerTarget();
  } else if (trailRun?.guiding && !autoTarget) {
    autoTarget = trailPilotTarget(trailRun, boat, fishSystem.getSchoolStatus());
    if (autoTarget) autoSail = createAutoSail();
  }
  if (autoTarget) {
    const turnLimit = trial?.workingTurnLimit ?? (offshoreSeine?.turnLimited() ? .4 : undefined);
    const next = getAutoSailInput(autoSail, boat, autoTarget, dt, turnLimit ? { turnLimit } : undefined);
    sailing = next.input;
    if (next.done) {
      clearPointerTarget();
      if (trailRun?.guiding) {
        if (next.stuck) {
          trailRun.guiding = false;
          gameplayUI?.showToast('前方受阻，请手动绕开后再领航');
        } else trailRun.navigationIndex++;
      }
    }
  }
  if (trial) {
    const { input, workSpeed } = trial.command(manual, { ...sailing, boost });
    stepBoat(boat, { ...input, dt }, { obstacles, buoys, getWaterDepth: getWaterDepthAt, workSpeed });
  } else if (offshoreRun?.phase === 'active' && offshoreRun.fuel <= 0) {
    const boatInput = offshoreEmergencyInput(offshoreRun, { ...sailing, dt, boost }, boat, dt);
    stepBoat(boat, boatInput, { obstacles, buoys, getWaterDepth: getWaterDepthAt });
  } else if (offshoreSeine?.active()) {
    const { input, workSpeed } = offshoreSeine.movement(manual, sailing);
    stepBoat(boat, { ...input, dt }, { obstacles, buoys, getWaterDepth: getWaterDepthAt, workSpeed });
  } else {
    stepBoat(boat, { ...sailing, dt, boost }, { obstacles, buoys, getWaterDepth: getWaterDepthAt });
  }
  if (offshoreRun?.phase === 'active') capOffshoreEmergencySpeed(offshoreRun, boat);
  resolveBoatBarriers(boat, barriers);
}

function beginHerd() {
  if (offshoreRun || !fishSystem || activeHerd().phase !== 'idle' || !isInputEnabled(session)) return;
  const target = activeHerd();
  startHerd(target);
  // 新一次赶鱼开始：允许这一次的真实 herd-success 再播一次成功音（同一次事件仍只播一次）。
  audio?.resetHerdCue?.();
  fishSystem.setHerdSchool(HERD_TARGET_SCHOOL);
}

function releaseActivityHerd() {
  const state = activeHerd();
  if (state.phase === 'herding') {
    abandonHerd(state);
    fishSystem?.setHerdSchool(null);
  }
}

function cancelHerd() {
  const target = activeHerd();
  if (target.phase !== 'herding') return;
  abandonHerd(target);
  fishSystem?.setHerdSchool(null);
}

function updateHerd(dt) {
  if (!fishSystem || offshoreRun) return;
  const target = activeHerd();
  const fish = fishSystem.getSchoolFish(HERD_TARGET_SCHOOL);
  const events = stepHerd(target, dt, { fish, bay: activeHerdBay });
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
  if (trailRun) return trailRun.observation;
  return session.mode === 'challenge' ? runCodex : codex;
}

function activeHerd() {
  return session.mode === 'challenge' ? challengeHerd : herd;
}

const saveWarning = document.querySelector('#save-warning');
let saveWarningUntil = 0;
function warnSaveFailed() {
  if (!saveWarning.hidden) return;
  saveWarning.hidden = false;
  saveWarningUntil = performance.now() + 5500;
}

function saveCollection() {
  const saved = persistCodexState(codex, mapPreviewStore);
  if (!saved) warnSaveFailed();
  return saved;
}

// 清空永久收藏不撤销本局得分。只接收新事件，不在结算时重放本局历史。
function saveDiscovery(speciesId) {
  if (codex.discovered.includes(speciesId)) return;
  codex.discovered.push(speciesId);
  saveCollection();
}

function saveEcoRecord(record) {
  if (!record || ecology.readOnly) return;
  if (appendEcoEventRecord(ecology, record.id, record) && !saveEcology(ecology, mapPreviewStore)) warnSaveFailed();
}

function handleEcoEvent(event) {
  if (!event) return;
  if (event.type === 'resolved') {
    const message = event.outcome === 'quiet' ? '观察成功 · 已记录目击'
      : event.outcome === 'disrupted' ? '鱼群惊散 · 未记录成功目击'
        : event.outcome === 'unobserved' ? '事件自然结束 · 未完成观察' : '';
    if (message) gameplayUI?.showToast(message);
  } else if (event.type === 'cancelled') {
    gameplayUI?.showToast('事件取消');
  }
}

function updateEcoHudState() {
  if (ecoClock) {
    ecoHud.dayIndex = ecoClock.dayIndex;
    ecoHud.minuteOfDay = ecoClock.minuteOfDay;
    ecoHud.timeOfDay = ecoClock.timeOfDay;
    ecoHud.periodLabel = ecologicalPeriodAt(ecoClock.timeOfDay)?.label ?? '';
  }
  ecoHud.eventPhase = ecoRuntime?.getState()?.active?.phase ?? null;
}

function clearInputAndTargets() {
  keys.clear();
  clearPointerTarget();
}

// 统一复位：船、输入、自动航行、鱼群、赶鱼、本局观察、计时、镜头、水花与泡沫、昼夜与 HUD。
function resetRun() {
  observationMonitor.reset();
  ecoRuntime?.reset(0);
  const start = createBoatState(START_POSITION);
  Object.assign(boat, start);
  boatObject?.position.set(boat.x, .06, boat.z);
  boatObject?.rotation.set(0, boat.heading, 0);
  clearInputAndTargets();
  const route = trailRun?.route;
  offshoreSeine?.reset();
  fishSystem?.reset(route ? { schoolId: route.stops[0], rng: mulberry32(route.firstSchoolSeed) } : undefined);
  fishSystem?.setOffshoreEnabled(false);
  offshoreRun = null;
  offshoreFishAudit = null;
  offshoreAuditTime = -Infinity;
  offshoreWorld?.reset();
  offshoreUI?.hide();
  lastEcoRules = periodRules(null);
  Object.assign(herd, createHerdState());
  Object.assign(challengeHerd, createHerdState());
  runCodex = createRunCodex();
  runCodex.observationLocked = session.state === 'challenge';
  resetCodexObservation(codex);
  resetCamera();
  manualCameraDistance = DEFAULT_CAMERA_DISTANCE;
  boostCameraOffset = 0;
  projectedCamera = null;
  boatWakeTrail.points.length = 0;
  boatWakeTrail.lastSample = null;
  splashSystem.reset();
  wakeFoam.reset();
  atmosphere?.setPaused(false);
  atmosphere?.setSpeed(1);
  const initialHour = trailRun?.route.hour ?? 9.5;
  atmosphere?.setTimeOfDay(initialHour);
  ecoClock = createEcoClock(initialHour);
  ecoContext.clock = ecoClock;
  simulationTime = 0;
  if (ecoRuntime && session.state === 'freeRoam') ecoRuntime.arm(ecoClock);
  updateCameraProjection();
  snapCamera();
  updateEcoHudState();
  gameplayUI?.resetRun();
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
  // 最高分和最快时间独立刷新。
  if (challengeBest.bestScore !== previous.bestScore
    || challengeBest.bestStars !== previous.bestStars
    || challengeBest.bestTime !== previous.bestTime) {
    if (!saveChallengeBest(challengeBest, mapPreviewStore)) warnSaveFailed();
  }
  return result;
}

function settleChallenge() {
  // 每局只结算一次，不重复存分、播放结果音或移动键盘焦点。
  if (settledRunId === runId) return lastSettlementResult;
  // 会话可能由 recordHerdSuccess() 直接进入 result，也可能由倒计时耗尽进入；两者都在这里统一结算。
  if (session.state !== 'result' || session.mode !== 'challenge') return lastSettlementResult;
  settledRunId = runId;
  const result = awardRunSummary();
  lastSettlementResult = result;
  gameUI?.showResult(result, challengeBest);
  gameUI?.update(session, challengeBest);
  // 结算面板期间同样不接受驾驶输入：关门禁时会一并清空按键与自动航行目标。
  applyInputGate();
  // R6-B / R6B-POST：进入结算时停引擎，按真实结果播放一次结果音（经独立结果总线输出，不被引擎淡出吞掉）。
  audio?.setGameActive(false);
  if (result.success) audio?.playChallengeSuccess();
  else audio?.playChallengeFailure();
  return result;
}

function applyInputGate() {
  const enabled = isInputEnabled(session) && (!offshoreRun || (offshoreRun.phase === 'active' && session.state === 'freeRoam'));
  controls?.setEnabled(enabled);
  cameraZoomControls.hidden = !enabled;
  if (!enabled) clearInputAndTargets();
}

function updateOffshoreView() {
  offshoreWorld?.update(offshoreRun, simulationTime);
  if (!offshoreUI || !offshoreRun) return;
  if (fishSystem && (!offshoreFishAudit || simulationTime - offshoreAuditTime >= 1)) {
    offshoreFishAudit = auditFishWater(fishSystem.units, islands);
    offshoreAuditTime = simulationTime;
  }
  offshoreUI.update({
    run: offshoreRun,
    boat: { x: boat.x, z: boat.z, speed: boat.speed, heading: boat.heading },
    schools: offshoreRun ? fishSystem?.getAllSchoolStatus() ?? [] : [],
    paused: session.state === 'paused',
    net: offshoreSeine?.summary(offshoreRun),
    metrics: {
      simulationTime,
      passes: { main: { ...framePasses.main }, underwater: { ...framePasses.underwater } },
      fish: fishSystem?.getStats() ?? null,
      fishAudit: offshoreFishAudit,
      quality: quality.name,
      renderedFrames,
      programs: renderer.info.programs?.length ?? null,
      world: offshoreWorld?.getStats() ?? null,
    },
  });
}

function enterOffshorePreparation() {
  if (!fishSystem) return;
  startRun('freeRoam');
  ecoRuntime?.disarm('offshore');
  const seed = Math.floor(Math.random() * 0x100000000);
  offshoreRun = createOffshoreVoyage({ seed, port: offshorePortPoint });
  fishSystem.setOffshoreEnabled(false);
  offshoreWorld?.reset();
  clearInputAndTargets();
  applyInputGate();
  updateOffshoreView();
}

function startOffshoreRun() {
  if (!offshoreRun || offshoreRun.phase !== 'preparing' || !fishSystem) return false;
  Object.assign(boat, createBoatState({ x: offshoreRun.port.x, z: offshoreRun.port.z, heading: offshoreRun.port.heading }));
  boatObject?.position.set(boat.x, 0.06, boat.z);
  boatObject?.rotation.set(0, boat.heading, 0);
  const result = startOffshoreVoyage(offshoreRun, boat);
  if (!result.ok) {
    gameplayUI?.showToast(result.reason);
    updateOffshoreView();
    return false;
  }
  fishSystem.setOffshoreEnabled(true);
  offshoreFishAudit = null;
  offshoreAuditTime = -Infinity;
  clearInputAndTargets();
  applyInputGate();
  snapCamera();
  updateOffshoreView();
  return true;
}

function performOffshoreInteraction() {
  if (!offshoreRun || offshoreRun.phase !== 'active' || session.state !== 'freeRoam') return;
  if (offshoreSeine?.active()) return actOffshoreNet();
  const action = offshoreInteraction(offshoreRun, boat);
  if (action.kind === 'sort') {
    confirmOffshoreSort(action.potId);
    return;
  }
  let result = { ok: false, reason: action.reason || '当前无法执行作业' };
  if (action.kind === 'deploy') result = deployOffshorePot(offshoreRun, action.groundId, boat);
  else if (action.kind === 'haul') result = haulOffshorePot(offshoreRun, action.potId, boat);
  else if (action.kind === 'deliver') result = deliverOffshoreVoyage(offshoreRun, boat);
  else if (action.kind === 'refuel') result = refuelOffshoreVoyage(offshoreRun, boat);
  if (result.reason) gameplayUI?.showToast(result.reason, 3.2);
  if (result.ok && action.kind === 'deliver') applyInputGate();
  updateOffshoreView();
}

function actOffshoreNet() {
  if (!offshoreSeine || session.state !== 'freeRoam') return;
  if (!offshoreSeine.act(offshoreRun)) {
    gameplayUI?.showToast('请到渔场深水处下网，或先完成当前作业');
  } else {
    resetCamera();
    canvas.focus({ preventScroll: true });
  }
  updateOffshoreView();
}

function confirmOffshoreSort(potId) {
  if (!offshoreRun || offshoreRun.phase !== 'active' || session.state !== 'freeRoam') return;
  const result = sortOffshorePot(offshoreRun, potId);
  if (result.reason) gameplayUI?.showToast(result.reason);
  updateOffshoreView();
}

function startRun(mode) {
  trailRun = Object.hasOwn(TRAILS, mode) ? createTrail(mode) : null;
  if (trailRun) startTrail(session, mode);
  else if (mode === 'challenge') startChallenge(session);
  else startFreeRoam(session);
  runId += 1;
  settledRunId = -1;
  lastSettlementResult = null;
  gameUI?.hideMenu();
  resetRun();
  applyInputGate();
  // R6-B：新一局从当前模式开始（声音偏好不重置）；此调用可能来自菜单点击手势。
  audio?.startRun();
  audio?.setGameActive(true);
  trailUI?.show(trailRun);
  if (trailRun) trailUI?.update(trailRun, boat, fishSystem.getSchoolStatus());
  return session.state;
}

function takeVoyageTrail(id) {
  if (selectedWorld !== MAP_A) return startRun(id);
  const canTake = !offshoreRun && (session.state === 'freeRoam' || session.state === 'trail'
    || (session.state === 'paused' && session.mode === 'freeRoam'));
  if (!canTake || !Object.hasOwn(TRAILS, id)) return false;
  releaseActivityHerd();
  trailRun = createTrail(id, { inVoyage: true });
  startTrail(session, id);
  controls?.clearPendingGesture();
  clearInputAndTargets();
  ecoRuntime?.disarm('trail');
  observationMonitor.reset();
  applyInputGate();
  audio?.setGameActive(true);
  trailUI?.show(trailRun);
  trailUI?.update(trailRun, boat, fishSystem.getSchoolStatus());
  updateEcoHudState();
  gameUI?.update(session, challengeBest);
  return true;
}

function takeVoyageChallenge() {
  if (selectedWorld !== MAP_A) return startRun('challenge');
  if (offshoreRun || !(session.state === 'freeRoam' || session.state === 'result'
    || (session.state === 'paused' && ['freeRoam', 'challenge'].includes(session.mode)))) return false;
  releaseActivityHerd();
  startChallenge(session);
  runId += 1;
  settledRunId = -1;
  lastSettlementResult = null;
  runCodex = createRunCodex();
  Object.assign(challengeHerd, createHerdState());
  fishSystem?.setHerdSchool(null);
  controls?.clearPendingGesture();
  clearInputAndTargets();
  ecoRuntime?.disarm('challenge');
  observationMonitor.reset();
  applyInputGate();
  audio?.startRun();
  audio?.setGameActive(true);
  updateEcoHudState();
  gameplayUI?.resetRun();
  gameUI?.update(session, challengeBest);
  return true;
}

function pauseRun() {
  if (!pauseSession(session)) return false;
  if (offshoreRun) offshoreRun.paused = true;
  clearInputAndTargets();
  applyInputGate();
  audio?.setGameActive(false);
  gameUI?.update(session, challengeBest, { allowActivities: !offshoreRun });
  return true;
}

function resumeRun() {
  if (!resumeSession(session)) return false;
  if (offshoreRun) offshoreRun.paused = false;
  applyInputGate();
  audio?.activateFromGesture({ retryUnavailable: false });
  audio?.setGameActive(true);
  gameUI?.update(session, challengeBest);
  return true;
}

function restartRun() {
  if (offshoreRun) return enterOffshorePreparation();
  if (selectedWorld === MAP_A && session.mode === 'challenge') return takeVoyageChallenge();
  if (trailRun?.inVoyage && session.state === 'paused') {
    resumeRun();
    return takeVoyageTrail(trailRun.id);
  }
  const mode = session.trailId ?? session.mode;
  return startRun(mode);
}

function returnToMenu() {
  backToMenu(session);
  offshoreSeine?.reset();
  resetCamera();
  offshoreRun = null;
  fishSystem?.setOffshoreEnabled(false);
  offshoreWorld?.reset();
  offshoreUI?.hide();
  ecoRuntime?.disarm('menu');
  trailRun = null;
  trailUI?.show(null);
  clearInputAndTargets();
  applyInputGate();
  audio?.setGameActive(false);
  gameUI?.showMenu(challengeBest);
  gameUI?.update(session, challengeBest);
  updateEcoHudState();
  gameplayUI?.update(0, { schools: fishSystem?.getSchoolStatus() ?? [], time: simulationTime });
}

function returnToFreeRoam() {
  if (selectedWorld === MAP_A && session.state === 'result' && session.mode === 'challenge') {
    startFreeRoam(session);
    applyInputGate();
    ecoRuntime?.arm(ecoClock);
    observationMonitor.reset();
    audio?.setGameActive(true);
    updateEcoHudState();
    gameplayUI?.resetRun();
    gameUI?.update(session, challengeBest);
    return;
  }
  startRun('freeRoam');
}

// 寻踪退出只交还驾驶权，不重开世界：保留船的惯性、鱼群、镜头、模拟时钟和声音。
function exitTrail() {
  if (!leaveTrail(session)) return;
  ecoRuntime?.arm(ecoClock);
  trailRun = null;
  clearPointerTarget();
  resetCodexObservation(codex);
  observationMonitor.reset();
  trailUI?.show(null);
  gameplayUI?.resetRun(); // 只清提示、确认和观察环，不复位世界。
  updateEcoHudState();
  gameplayUI?.update(0, { schools: fishSystem.getSchoolStatus(), time: simulationTime });
  gameUI?.update(session, challengeBest);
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
function advanceSimulation(dt, wallDt = dt) {
  if (!isSimulationRunning(session)) return false;
  const offshore = typeof offshoreRun === 'undefined' ? null : offshoreRun;
  if (offshore && (offshore.phase !== 'active' || session.state !== 'freeRoam')) return false;
  simulationTime += dt;
  const t = simulationTime;
  for (const palm of palmGroups) {
    palm.rotation.z = (palm.userData.baseTiltZ ?? 0) + Math.sin(t * .7 + palm.userData.windPhase) * .025;
    palm.userData.crown.rotation.x = Math.sin(t * .9 + palm.userData.windPhase) * .045;
  }
  for (const routeMarker of routeMarkers) routeMarker.position.y = Math.sin(t * .9 + routeMarker.userData.floatPhase) * .045;
  updateBoat(dt);
  if (offshore) {
    stepOffshoreVoyage(offshore, dt, { boat, boost: isBoostHeld(keys) && !offshoreSeine?.active(), paused: false, wallDt });
    capOffshoreEmergencySpeed(offshore, boat);
    offshoreSeine?.step(offshore, dt);
  }
  const ecoRules = periodRules(session.state === 'freeRoam' && !offshore ? ecoClock?.timeOfDay : null);
  lastEcoRules = ecoRules;
  const occupiedHerd = activeHerd();
  fishSystem?.setEcoRules({ ...ecoRules, neutralSchoolId: session.state === 'freeRoam' && occupiedHerd.phase !== 'idle' ? occupiedHerd.targetSchoolId : null });
  fishSystem?.update(dt, boat, t);
  splashSystem.update(dt);
  const schools = fishSystem?.getSchoolStatus() ?? [];
  const observationState = activeCodex();
  const observationBefore = observationSnapshot(observationState);
  const activeEventBefore = session.state === 'freeRoam' ? ecoRuntime?.getState()?.active : null;
  const eventTargetSchoolId = activeEventBefore?.targetSchoolId ?? null;
  let observedSchoolId = null;
  if (offshore) {
    stepOffshoreObservation(offshore, dt, boat, fishSystem?.getAllSchoolStatus() ?? []);
  } else if (trailRun) {
    const event = stepTrail(trailRun, dt, boat, schools, wallDt);
    if (event) {
      clearPointerTarget();
      saveDiscovery(event.speciesId);
      audio?.playDiscovery(event.speciesId);
      if (event.complete && !saveTrailBest(trailRun, typeof mapPreviewStore === 'undefined' ? undefined : mapPreviewStore)) warnSaveFailed();
      const species = FISH_SPECIES.find(item => item.id === event.speciesId);
      gameplayUI?.showToast(`${species.name} · ${event.quiet ? '获得静海印' : '观察完成，未获静海印'}`);
    }
  } else if (session.state === 'challenge') {
    observationState.observationLocked = nextChallengeObservationLock(observationState.observationLocked, boat, START_POSITION);
    const discoveries = stepObservation(observationState, dt, { boat, schools });
    const discoveredNow = discoveries.some(event => event.type === 'discovered');
    const interrupted = observationMonitor.check(observationBefore, observationSnapshot(observationState), { discovered: discoveredNow });
    if (interrupted) gameplayUI?.showToast(interrupted.message, 3.6);
    for (const event of discoveries) {
      if (event.type !== 'discovered') continue;
      recordDiscovery(session, event.speciesId);
      // 防御性同步：本局图鉴行、计分与会话三方始终一致。
      if (!runCodex.discovered.includes(event.speciesId)) runCodex.discovered.push(event.speciesId);
      saveDiscovery(event.speciesId);
      const species = FISH_SPECIES.find(item => item.id === event.speciesId);
      gameplayUI?.showToast(`本局发现：${species?.name ?? event.speciesId}`);
      audio?.playDiscovery(event.speciesId);
    }
  } else {
    const discoveries = stepObservation(observationState, dt, { boat, schools, eventTargetSchoolId });
    const discoveredNow = discoveries.some(event => event.type === 'discovered');
    const observedNow = discoveries.some(event => event.type === 'observed');
    const observed = discoveries.find(event => event.type === 'observed');
    if (observed) observedSchoolId = observed.schoolId;
    const interrupted = observationMonitor.check(observationBefore, observationSnapshot(observationState), { discovered: discoveredNow || observedNow });
    if (interrupted) gameplayUI?.showToast(interrupted.message, 3.6);
    for (const event of discoveries) {
      if (event.type !== 'discovered') continue;
      saveCollection();
      const species = FISH_SPECIES.find(item => item.id === event.speciesId);
      gameplayUI?.showToast(`发现新鱼种：${species?.name ?? event.speciesId}`);
      audio?.playDiscovery(event.speciesId);
    }
  }
  updateHerd(dt);
  reef?.update(t);
  atmosphere?.update(t, dt);
  if (ecoClock && atmosphere) syncEcoClock(ecoClock, atmosphere.getTimeOfDay());
  ecoContext.clock = ecoClock;
  ecoContext.mode = session.state;
  const ecoHerd = activeHerd();
  ecoContext.herdPhase = ecoHerd.phase;
  ecoContext.herdTargetSchoolId = ecoHerd.targetSchoolId;
  ecoContext.boat.x = boat.x;
  ecoContext.boat.z = boat.z;
  ecoContext.boat.speed = boat.speed;
  ecoContext.observedSchoolId = observedSchoolId;
  for (let index = 0; index < ecoSchoolAdapters.length; index += 1) {
    const adapter = ecoSchoolAdapters[index];
    const raw = schools.find(school => school?.id === index + 1);
    if (raw) {
      adapter.schoolId = raw.id;
      adapter.x = raw.x;
      adapter.z = raw.z;
      adapter.alert = raw.alert ?? 0;
      adapter.flee = raw.flee ?? 0;
    } else {
      adapter.schoolId = index + 1;
      adapter.x = NaN;
      adapter.z = NaN;
      adapter.alert = 0;
      adapter.flee = 0;
    }
  }
  if (!offshore) ecoRuntime?.step(dt, ecoContext, t);
  ambientLife?.update(t, dt);
  updateEcoHudState();
  gameplayUI?.update(dt, { schools, time: t });
  updateCamera(dt);
  if (trailRun) trailUI?.update(trailRun, boat, schools);
  updateWater(ocean, t, boat);
  return true;
}

updateCameraProjection();
snapCamera();
if (selectedWorld === MAP_A) {
  document.querySelector('#voyage-activities > p').textContent = '选择本次远航的可选目标，船和世界保持原状。';
}
gameplayUI = createGameplayUI({
  world,
  bay: activeHerdBay,
  // 图鉴 UI 展示永久收藏；观察环用当前模式的观察状态（挑战里是本局 runCodex）。
  codex,
  herd: activeHerd,
  observationCodex: activeCodex,
  eco: () => ecoHud,
  actions: {
    clearCodex: () => {
      clearCodexState(codex);
      if (saveCollection()) gameplayUI?.showToast('已清空图鉴记录');
    },
    startHerd: beginHerd,
    abandonHerd: cancelHerd,
    isOverlayOpen: () => session.state === 'menu' || session.state === 'paused' || session.state === 'result',
  },
});
trailUI = createTrailUI({
  obstacles,
  camera,
  scoreStore: mapPreviewStore,
  start: id => { audio?.activateFromGesture({ retryUnavailable: false }); takeVoyageTrail(id); },
  exit: exitTrail,
  replay: () => { audio?.activateFromGesture({ retryUnavailable: false }); takeVoyageTrail(trailRun?.id); },
  togglePilot: () => setTrailPilot(!trailRun.guiding),
});
gameUI = createGameUI({
  activitiesInVoyage: selectedWorld === MAP_A,
  actions: {
    // 游戏手势可激活已开启的声音；不可用时只由声音按钮显式重试。
    startFreeRoam: () => { audio?.activateFromGesture({ retryUnavailable: false }); startRun('freeRoam'); },
    startChallenge: () => { audio?.activateFromGesture({ retryUnavailable: false }); takeVoyageChallenge(); },
    pause: () => pauseRun(),
    resume: () => resumeRun(),
    restart: () => { audio?.activateFromGesture({ retryUnavailable: false }); restartRun(); },
    mainMenu: () => returnToMenu(),
    again: () => { audio?.activateFromGesture({ retryUnavailable: false }); restartRun(); },
    freeRoam: () => { audio?.activateFromGesture({ retryUnavailable: false }); returnToFreeRoam(); },
    // 显式声音操作由音频系统根据偏好与运行状态决定开启、关闭或重试。
    toggleSound: () => {
      audio?.toggleMuted();
      gameUI?.updateAudioState?.(audio?.getState?.() ?? null);
    },
  },
});
offshoreUI = createOffshoreUI({
  islands,
  returnWaypoints: selectedWorld.offshoreReturnWaypoints,
  onEnter: () => {
    audio?.activateFromGesture({ retryUnavailable: false });
    enterOffshorePreparation();
  },
  onStart: () => {
    audio?.activateFromGesture({ retryUnavailable: false });
    startOffshoreRun();
  },
  onInteract: () => performOffshoreInteraction(),
  onNet: actOffshoreNet,
  onCancelNet: () => { offshoreSeine?.cancel(); canvas.focus({ preventScroll: true }); updateOffshoreView(); },
  onSort: potId => confirmOffshoreSort(potId),
  onFocusControls: () => { controls?.clearPendingGesture(); clearInputAndTargets(); },
  onMenu: () => returnToMenu(),
  onRestart: () => {
    audio?.activateFromGesture({ retryUnavailable: false });
    enterOffshorePreparation();
  },
});
// R6B-POST：异步运行时状态变化（resume resolve/reject、不可用等）经 onStateChange 立即刷新 UI。
let audioStateChangeCount = 0;
audio = createAudioSystem({
  onSaveError: warnSaveFailed,
  onChange: () => {
    audioStateChangeCount += 1;
    gameUI?.updateAudioState?.(audio?.getState?.() ?? null);
  },
});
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
  onClearTarget: () => {
    if (session.state === 'trail') setTrailPilot(false);
    else clearPointerTarget();
  },
  onZoom: changeCameraZoom,
  onPan: trialMode ? undefined : panCamera,
  onFollow: trialMode ? undefined : resetCamera,
  onReset: resetCameraFromButton,
});
function zoomCameraButton(direction) {
  const next = cameraZoomStep(manualCameraDistance, direction, innerWidth / innerHeight);
  if (next !== null) changeCameraZoom(next - manualCameraDistance);
}
cameraCloser.addEventListener('click', () => zoomCameraButton(-1));
cameraFarther.addEventListener('click', () => zoomCameraButton(1));
function followBoatFromArrow() {
  resetCamera();
  canvas.focus({ preventScroll: true });
}
boatArrow.addEventListener('click', followBoatFromArrow);
// 触屏刚离开画布拖动时，浏览器可能不合成 click；只接收同一按钮内完成的单指轻点。
let arrowTouch = null;
boatArrow.addEventListener('pointerdown', event => {
  if (event.pointerType === 'touch' && event.isPrimary) arrowTouch = { id: event.pointerId, x: event.clientX, y: event.clientY };
});
boatArrow.addEventListener('pointerup', event => {
  if (arrowTouch?.id !== event.pointerId) return;
  const { x, y } = arrowTouch;
  arrowTouch = null;
  if (Math.hypot(event.clientX - x, event.clientY - y) <= 8
    && boatArrow.contains(document.elementFromPoint(event.clientX, event.clientY))) followBoatFromArrow();
});
boatArrow.addEventListener('pointercancel', () => { arrowTouch = null; });
boatArrow.addEventListener('lostpointercapture', () => { arrowTouch = null; });
controls.setEnabled(isInputEnabled(session));

if (import.meta.env.DEV) window.__pirateGame = {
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
    offshore: offshoreRun ? { phase: offshoreRun.phase, fuel: offshoreRun.fuel, time: offshoreRun.time } : null,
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
      offshore: offshoreWorld ? offshoreWorld.getStats() : null,
    };
  },
  // R5a 调试：列出当前 WebGL 程序缓存键（用于验证昼夜切换不新增 Shader 编译）。
  getWebGLPrograms: () => (renderer.info.programs ?? []).map(program => program.cacheKey),
  getIslandDistances: () => islands.map(item => ({ name: item.name, distance: Math.hypot(boat.x - item.x, boat.z - item.z), radius: item.radius })),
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
  getEcoClock: () => (ecoClock ? getEcoClockSnapshot(ecoClock) : null),
  getEcoRules: () => ({ ...lastEcoRules, ...fishSystem?.getEcoRules() }),
  getEcoRuntimeState: () => ecoRuntime?.getState() ?? null,
  getEcoFishAnchor: () => fishSystem?.getEventAnchor?.() ?? null,
  getEcoGullOverride: () => ambientLife?.getGullEventOverride?.() ?? null,
  getOffshoreState: () => offshoreRun ? {
    run: offshoreSnapshot(offshoreRun),
    boat: { x: boat.x, z: boat.z, speed: boat.speed, heading: boat.heading },
    schools: fishSystem?.getAllSchoolStatus() ?? [],
    fishAudit: fishSystem ? auditFishWater(fishSystem.units, islands) : null,
    world: offshoreWorld?.getStats() ?? null,
    settlement: offshoreRun.phase === 'completed' ? 'completed' : null,
  } : null,
  getEcologyState: () => ({
    version: ecology.version,
    nextRecordId: ecology.nextRecordId,
    eventRecords: ecology.eventRecords.map(record => ({ ...record })),
    readOnly: ecology.readOnly === true,
  }),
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
    saveCollection();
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
    bay: { ...activeHerdBay },
    anchor: fishSystem ? fishSystem.getAnchors()[HERD_TARGET_SCHOOL] : null,
    bayRingVisible: Boolean(gameplayUI?.bayRing.visible),
    buttonDisabled: Boolean(document.querySelector('#herd-toggle')?.disabled),
  }),
  startHerd: () => beginHerd(),
  abandonHerd: () => cancelHerd(),
  // 证据/调试用：同步渲染一帧并导出当前画面；hideWater=true 时临时隐藏水面，看到水下地形与鱼群。
  captureSceneDataUrl: ({ hideWater = false } = {}) => {
    const visible = ocean.visible;
    try {
      if (hideWater) ocean.visible = false;
      renderer.info.reset();
      renderer.render(scene, camera);
      return renderer.domElement.toDataURL('image/png');
    } finally {
      ocean.visible = visible;
      if (hideWater) renderer.render(scene, camera);
    }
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
  // R6B-POST：经 audio.onStateChange 订阅的运行时变化回调，供取证核对 UI 是否收到刷新。
  getAudioStateChangeCount: () => audioStateChangeCount,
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
    updateOffshoreView();
    renderFrame();
    renderedFrames += 1;
    return window.__pirateGame.getState();
  },
};

function resize() {
  if (trial) trial.draw();
  else updateCameraProjection();
  renderer.setSize(innerWidth, innerHeight);
}
addEventListener('resize', resize);

// 独立试场只驱动场景与这一网，不触发图鉴、生态任务或经典模式计分。
function advanceTrial(dt) {
  if (!trial.paused && dt > 0) {
    const replayed = trial.replayFrame();
    if (trial.replaying && !replayed) return;
    if (replayed) dt = replayed.dt;
    simulationTime = replayed?.time ?? simulationTime + dt;
    const t = simulationTime;
    updateBoat(dt);
    if (!replayed) trial.step(dt, t);
    fishSystem?.update(dt, boat, t, trial.sampleFish);
    splashSystem.update(dt);
    reef?.update(t);
    atmosphere.update(t, dt);
    ambientLife?.update(t, dt);
    updateWater(ocean, t, boat);
  }
  if (!trial.replaying) trial.draw();
}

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
    if (trial) {
      advanceTrial(dt);
      trial.render(now);
    } else {
      stepChallengeClock(wallDt);
      advanceSimulation(dt, wallDt);
      // 赶鱼成功会让会话在 advanceSimulation() 内部直接进入 result；这里统一兜底结算一次。
      if (session.state === 'result' && session.mode === 'challenge') settleChallenge();
      if (!saveWarning.hidden && now >= saveWarningUntil) saveWarning.hidden = true;
      gameUI?.update(session, challengeBest, { allowActivities: !offshoreRun });
      updateOffshoreView();
      renderFrame();
    }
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
  const [visual, fish, , trialModule, offshoreNetModule] = await Promise.all([
    loadBoatVisual(world),
    createFishSystem({
      world,
      quality,
      obstacles,
      islands,
      localCenters: selectedWorld === MAP_A ? mapAFishCenters : undefined,
      offshore: true,
      onSplash: event => {
        splashSystem.emitSplash({ x: event.x, z: event.z });
        // R6-B：群级惊散一次水花声（不按单鱼、不绕过既有群冷却；音频模块另有限流）。
        audio?.playSplash();
      },
    }),
    loadPalmVisual(palmGroups),
    trialMode ? Promise.all([import('./game/seine-trial.js'), import('./game/seine.css')]) : null,
    !trialMode && selectedWorld === MAP_A ? import('./game/offshore-seine.js') : null,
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
  const originalSetTimeOfDay = atmosphere.setTimeOfDay;
  atmosphere.setTimeOfDay = hours => {
    const result = originalSetTimeOfDay(hours);
    if (ecoClock) setEcoClockTime(ecoClock, atmosphere.getTimeOfDay());
    return result;
  };
  ambientLife = createAmbientLife({
    world,
    islands,
    reefPlan: reef?.plan,
    fishSources: fishSystem.instancers,
    seed: AMBIENT_SEED,
  });
  world.add(boatObject);
  applyWakeVariant();
  if (offshoreNetModule) offshoreSeine = offshoreNetModule.createOffshoreSeine({
    world, camera, boat, grounds: selectedWorld.grounds.filter(ground => ground.id === 'wreck-reef'),
    fishSystem, getWaterDepth: getWaterDepthAt, barriers, buoys,
    clearInput: () => { controls?.setEnabled(false); applyInputGate(); },
    onFinish: result => {
      projectedCamera = null;
      gameplayUI?.showToast(result.kind === 'success' ? `围网入舱 ${result.count} 尾` : result.reason);
    },
  });
  if (trialModule) {
    const [{ createSeineTrial }] = trialModule;
    controls.dispose();
    trial = createSeineTrial({
      world, camera, canvas, ocean, navigationBlockers, renderer, renderFrame, quality,
      boat, keys, fishSystem, marker, setPointerTarget, clearPointerTarget,
      getWaterDepth: getWaterDepthAt, buoys, barriers, ground: previewGround,
      resetWake() {
        Object.assign(boatWakeTrail, createWakeTrail());
        wakeFoam.reset();
        splashSystem.reset();
      },
    });
    trial.draw();
  }
  boatObject.position.set(boat.x, .06, boat.z);
  if (trial) boatObject.rotation.y = boat.heading;
  // R5a：加载阶段（loading 遮挡下）先在夜间状态真实渲染一帧，把串灯/窗/光斑/萤火虫等夜间材质
  // 的 Shader 程序全部创建好；恢复默认白昼并再渲染一帧。进入主循环后时间变化不再触发 Shader 编译。
  atmosphere.setTimeOfDay(23);
  renderFrame();
  atmosphere.setTimeOfDay(9.5);
  renderFrame();
  offshoreSeine?.warmup(renderFrame);
  if (trial) {
    atmosphere.setPaused(true);
    // 旧运动特效与网具分别预热，初次起航也不能在作业中编译程序。
    wakeFoam.mesh.visible = splashSystem.mesh.visible = true;
    renderFrame();
    wakeFoam.mesh.visible = splashSystem.mesh.visible = false;
    trial.warmup();
    ensureFrameLoop()?.resume();
    return;
  }
  ecoClock = createEcoClock(atmosphere.getTimeOfDay());
  ecoContext.clock = ecoClock;
  ecoRuntime = createEcoRuntime({
    fishSystem,
    ambientLife,
    allocateRecordId: () => allocateEcoEventRecordId(ecology),
    onRecord: saveEcoRecord,
    onEvent: handleEcoEvent,
  });
  updateEcoHudState();
  gameplayUI?.update(0, { schools: fishSystem.getSchoolStatus(), time: simulationTime });

  // P：暂停 / 继续（两种模式通用）；Escape：图鉴打开时先关图鉴（由 gameplay-ui 处理），否则暂停（两种模式通用）。
  // 捕获阶段先于图鉴的冒泡监听执行：图鉴打开时由这里“吃掉” Escape，保证只关图鉴不暂停。
  addEventListener('keydown', event => {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.code === 'Escape' && (session.state === 'paused' || (selectedWorld === MAP_A && session.state === 'freeRoam'))) {
      const activities = document.querySelector('#voyage-activities[open]:not([hidden])');
      if (activities) {
        activities.open = false;
        activities.querySelector('summary')?.focus();
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }
    if (event.code === 'KeyP') {
      if (session.state === 'paused') resumeRun();
      else pauseRun();
      event.preventDefault();
    } else if (event.code === 'Escape' && gameplayUI?.isPanelOpen()) {
      // 只关闭图鉴，不暂停；阻止图鉴监听重复处理同一次按键。
      gameplayUI.setPanel(false);
      event.preventDefault();
      event.stopPropagation();
    } else if (event.code === 'Escape' && (session.state === 'challenge' || session.state === 'freeRoam' || session.state === 'trail')) {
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
    trial?.pause();
    if (isSimulationRunning(session)) pauseRun();
    audio?.setGameActive(false);
    frameLoopState?.stop();
    return;
  }
  // 可见时确保循环在跑：若之前从未启动（start() 异常）则在这里惰性创建。
  visibilityResume.push({ at: Math.round(performance.now()), loop: Boolean(ensureFrameLoop()), fish: Boolean(fishSystem), boat: Boolean(boatObject) });
  ensureFrameLoop()?.resume();
});

// 仅真正离开时释放；进入浏览器前进/后退缓存时保留可恢复的音频上下文。
addEventListener('pagehide', event => {
  if (!event.persisted) {
    trial?.dispose();
    audio?.dispose?.();
  }
});

export const ready = start();
