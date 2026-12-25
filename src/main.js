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
  startHerd,
  stepHerd,
  stepObservation,
} from './game/gameplay.js';
import { createGameplayUI } from './game/gameplay-ui.js';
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
    const time = performance.now() / 1000;
    const pose = getBoatMotionPose(boat, time);
    boatObject.position.set(boat.x, pose.y, boat.z);
    boatObject.rotation.set(pose.pitch, boat.heading, pose.roll);
    updateBoatWake(boatObject, boat.speed);
    updateBoatWakeTrail(boatObject.userData.wakeTrail, updateWakeTrail(boatWakeTrail, boat, time), time);
    wakeFoam.update(boatWakeTrail.points, time, boat);
  }
  updateIslandStatus();
}

function beginHerd() {
  if (!fishSystem || herd.phase !== 'idle') return;
  startHerd(herd);
  fishSystem.setHerdSchool(HERD_TARGET_SCHOOL);
}

function cancelHerd() {
  if (herd.phase !== 'herding') return;
  abandonHerd(herd);
  fishSystem?.setHerdSchool(null);
}

function updateHerd(dt) {
  if (!fishSystem) return;
  const fish = fishSystem.getSchoolFish(HERD_TARGET_SCHOOL);
  const events = stepHerd(herd, dt, { fish });
  for (const event of events) {
    if (event.type !== 'herd-success') continue;
    // 成功后：停止赶鱼，锚点停在浅湾 20 秒，再平滑返回原位
    fishSystem.setHerdSchool(null);
    fishSystem.holdAnchor(HERD_TARGET_SCHOOL, HERD_STAY_DURATION);
    gameplayUI?.showToast(`赶鱼成功！用时 ${event.elapsed.toFixed(1)} 秒 · 鱼群将在浅湾停留 ${HERD_STAY_DURATION} 秒`);
  }
  if (herd.phase === 'returning') {
    const anchor = fishSystem.getAnchors()[HERD_TARGET_SCHOOL];
    if (!anchor || Math.hypot(anchor.x - anchor.baseX, anchor.z - anchor.baseZ) < 0.15) finishHerdReturn(herd);
  }
}

updateCameraProjection();
snapCamera();
gameplayUI = createGameplayUI({
  world,
  codex,
  herd,
  actions: {
    clearCodex: () => {
      clearCodexState(codex);
      persistCodexState(codex);
      gameplayUI?.showToast('已清空图鉴记录');
    },
    startHerd: beginHerd,
    abandonHerd: cancelHerd,
  },
});
bindControls({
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
  getCodexState: () => ({
    discovered: [...codex.discovered],
    count: codex.discovered.length,
    total: FISH_SPECIES.length,
    targetSchoolId: codex.targetSchoolId,
    targetSpeciesId: codex.targetSpeciesId,
    progress: observationProgress(codex),
    rows: codexRows(codex),
    ringVisible: Boolean(gameplayUI?.observationRing.visible),
    ringY: gameplayUI?.observationRing.position.y ?? null,
  }),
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
    phase: herd.phase,
    elapsed: herd.elapsed,
    inside: herd.inside,
    total: herd.total,
    insideRatio: herd.insideRatio,
    successAt: herd.successAt,
    stay: herd.stay,
    targetSchoolId: herd.targetSchoolId,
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
  setBoatPosition: (x, z) => {
    boat.x = x;
    boat.z = z;
    if (boatObject) boatObject.position.set(x, .06, z);
  },
  step: (dt = 1 / 60) => {
    updateBoat(dt);
    fishSystem?.update(dt, boat, performance.now() / 1000);
    splashSystem.update(dt);
    atmosphere?.update(performance.now() / 1000, dt);
    ambientLife?.update(performance.now() / 1000, dt);
    const schools = fishSystem?.getSchoolStatus() ?? [];
    stepObservation(codex, dt, { boat, schools });
    updateHerd(dt);
    gameplayUI?.update(dt, { schools, time: performance.now() / 1000 });
    updateCamera(dt);
    return window.__pirateGame.getState();
  },
};

function resize() {
  updateCameraProjection();
  renderer.setSize(innerWidth, innerHeight);
}
addEventListener('resize', resize);

async function start() {
  const [visual, fish] = await Promise.all([
    loadBoatVisual(world),
    createFishSystem({
      world,
      quality,
      obstacles,
      islands,
      onSplash: event => splashSystem.emitSplash({ x: event.x, z: event.z }),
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

  let last = performance.now();
  let lastRenderedAt = null;
  let animationFrame = 0;
  const targetFps = quality.targetFps;
  function frame(now) {
    if (document.hidden) {
      animationFrame = 0;
      return;
    }
    if (!shouldRenderFrame(now, lastRenderedAt, targetFps)) {
      animationFrame = requestAnimationFrame(frame);
      return;
    }
    const dt = Math.min((now - last) / 1000, .05);
    last = now;
    lastRenderedAt = advanceFrameMark(now, lastRenderedAt, targetFps);
    const t = now / 1000;
    for (const palm of palmGroups) {
      palm.rotation.z = (palm.userData.baseTiltZ ?? 0) + Math.sin(t * .7 + palm.userData.windPhase) * .025;
      palm.userData.crown.rotation.x = Math.sin(t * .9 + palm.userData.windPhase) * .045;
    }
    for (const marker of routeMarkers) marker.position.y = Math.sin(t * .9 + marker.userData.floatPhase) * .045;
    updateBoat(dt);
    fishSystem.update(dt, boat, t);
    splashSystem.update(dt);
    const schools = fishSystem.getSchoolStatus();
    const discoveryEvents = stepObservation(codex, dt, { boat, schools });
    for (const event of discoveryEvents) {
      if (event.type !== 'discovered') continue;
      persistCodexState(codex);
      const species = FISH_SPECIES.find(item => item.id === event.speciesId);
      gameplayUI.showToast(`发现新鱼种：${species?.name ?? event.speciesId}`);
    }
    updateHerd(dt);
    gameplayUI.update(dt, { schools, time: t });
    reef?.update(t);
    atmosphere?.update(t, dt);
    ambientLife?.update(t, dt);
    updateCamera(dt);
    updateWater(ocean, t, boat);
    renderFrame();
    renderedFrames += 1;
    animationFrame = requestAnimationFrame(frame);
  }
  function startLoop() {
    if (document.hidden || animationFrame) return;
    last = performance.now();
    lastRenderedAt = null;
    animationFrame = requestAnimationFrame(frame);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (animationFrame) cancelAnimationFrame(animationFrame);
      animationFrame = 0;
      return;
    }
    startLoop();
  });
  startLoop();
}

start();
