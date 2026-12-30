import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { getQualityProfile } from '../game/quality.js';
import { MAP_A } from '../game/world-data.js';
import { createSceneWorld, makeDock } from '../game/scene.js';
import { createWater, renderUnderwater, updateWater } from '../game/water.js';
import { loadBoatVisual, updateBoatWake, updateBoatWakeTrail } from '../game/boat-model.js';
import { createWakeTrail, getBoatMotionPose, updateWakeTrail } from '../game/boat-feedback.js';
import { loadPalmVisual } from '../game/palm-model.js';
import { createFishSystem } from '../game/fish-school.js';
import { createAtmosphere } from '../game/atmosphere.js';
import { createAmbientLife, AMBIENT_SEED } from '../game/ambient-life.js';
import { DEFAULT_CAMERA_DISTANCE, getCameraPose, getOrthographicBounds } from '../game/view.js';
import { DEFAULT_TIME_OF_DAY } from '../game/day-night.js';
import { BERTH, BERTH_HEADING, GATE, GATE_HEADING_TO_PORT, OCEAN_PORT_DOCK, berthFor, groundsFor } from './map-coords.js';
import { createSailRig } from './sail-rig.js';
import { createShadowRefresh } from './shadow-refresh.js';

const WEATHER = {
  fair: { cover: 0, rain: 0 },
  rain: { cover: .54, rain: .52 },
  storm: { cover: .84, rain: 1 },
};
const GRAY_SKY = new THREE.Color('#758798');
const GRAY_SEA = new THREE.Color('#254456');
const OFFSHORE_TINT = new THREE.Color('#204879');
const clamp = THREE.MathUtils.clamp;
const GEAR_TRACE_CAPACITY = 64;
const RAIN_SEGMENTS = 180;
const CAMERA_FOLLOW_BASE = .0008;
const CAMERA_SNAP_DISTANCE = 40;
const CAMERA_FAR = 500;
const MARKER_GATE_OFFSET = 7;

// 按运动组烘焙几何和顶点颜色，港区和船每个部件组只需一次绘制。
function batch() {
  const parts = [];
  const color = new THREE.Color();
  function add(geometry, paint) {
    if (geometry.index) {
      const indexed = geometry;
      geometry = indexed.toNonIndexed();
      indexed.dispose();
    }
    const count = geometry.attributes.position.count;
    const rgb = new Float32Array(count * 3);
    color.set(paint);
    for (let i = 0; i < count; i++) color.toArray(rgb, i * 3);
    geometry.deleteAttribute('uv');
    geometry.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
    parts.push(geometry);
  }
  return {
    add,
    box(x, y, z, w, h, d, paint, turn = 0) {
      add(new THREE.BoxGeometry(w, h, d).rotateY(turn).translate(x, y, z), paint);
    },
    post(x, y, z, top, bottom, height, paint, sides = 8) {
      add(new THREE.CylinderGeometry(top, bottom, height, sides).translate(x, y, z), paint);
    },
    mesh(material) {
      const geometry = mergeGeometries(parts);
      for (const part of parts) part.dispose();
      return new THREE.Mesh(geometry, material);
    },
  };
}

// 航道标志和各区渔场分别合批，保留各海区独立显隐。
function makeMarkers(material, region) {
  const parts = batch();
  const sideX = Math.cos(GATE_HEADING_TO_PORT) * MARKER_GATE_OFFSET;
  const sideZ = -Math.sin(GATE_HEADING_TO_PORT) * MARKER_GATE_OFFSET;
  const marks = region ? groundsFor(region).map(({ x, z }) => [x, z, '#ffc959', false]) : [
    [GATE.x + sideX, GATE.z + sideZ, '#5bceaf', true],
    [GATE.x - sideX, GATE.z - sideZ, '#dc674b', true],
  ];
  for (const [x, z, color, tall] of marks) {
    const scale = tall ? 1 : .72;
    parts.post(x, .17, z, .91 * scale, 1.25 * scale, .65, '#243f52');
    parts.post(x, .63, z, .55 * scale, .87 * scale, .48, color);
    parts.post(x, 1.65 * scale, z, .15, .31 * scale, 2.18 * scale, color, 6);
    parts.box(x, 2.77 * scale, z, .58 * scale, .23, .58 * scale, '#e6e4cd', Math.PI / 4);
    parts.post(x, 3.14 * scale, z, 0, .56 * scale, .65 * scale, color, 4);
  }
  const mesh = parts.mesh(material);
  mesh.name = 'career-markers';
  mesh.userData.aboveWater = true;
  return mesh;
}

// 蟹笼浮标与围网航迹：浮标为合并 Mesh，航迹为 64 点动态折线。
function makeGearView() {
  const material = new THREE.MeshBasicMaterial({ vertexColors: true });
  const parts = batch();
  parts.post(0, .38, 0, .64, .49, .7, '#f2804e');
  parts.post(0, .81, 0, .47, .61, .19, '#fff2c3');
  parts.post(0, 1.34, 0, .055, .085, 1, '#f7d38b', 5);
  parts.box(.18, 1.83, 0, .51, .38, .055, '#fa5d43');
  const buoy = parts.mesh(material);
  buoy.name = 'career-gear-buoy';
  buoy.userData.aboveWater = true;
  buoy.visible = false;
  const geometry = new THREE.BufferGeometry();
  const positions = new THREE.BufferAttribute(new Float32Array(GEAR_TRACE_CAPACITY * 3), 3);
  positions.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', positions);
  geometry.setDrawRange(0, 0);
  const trace = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: '#ffd677' }));
  trace.name = 'career-gear-trace';
  trace.userData.aboveWater = true;
  trace.frustumCulled = false;
  trace.visible = false;
  return { buoy, trace, positions };
}

function makeRain() {
  const geometry = new THREE.BufferGeometry();
  const positions = new Float32Array(RAIN_SEGMENTS * 6);
  const tips = new Float32Array(RAIN_SEGMENTS * 2);
  const fraction = n => n - Math.floor(n);
  for (let i = 0; i < RAIN_SEGMENTS; i++) {
    const x = (fraction(i * .754877666) - .5) * 44;
    const y = fraction(i * .569840291) * 20;
    const z = (fraction(i * .438578026) - .5) * 44;
    positions.set([x, y, z, x, y, z], i * 6);
    tips[i * 2 + 1] = .54;
  }
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('tip', new THREE.BufferAttribute(tips, 1));
  const material = new THREE.ShaderMaterial({
    uniforms: { seconds: { value: 0 }, intensity: { value: 0 } }, transparent: true, depthWrite: false,
    vertexShader: `uniform float seconds;
      attribute float tip;
      varying float vFade;
      void main() {
        float height = mod(position.y - seconds * 15.0, 20.0);
        float y = height + tip;
        vec3 p = vec3(position.x - y * 0.31, y, position.z + y * 0.14);
        vFade = smoothstep(0.0, 2.0, height) * (1.0 - smoothstep(17.5, 20.0, height));
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: `uniform float intensity;
      varying float vFade;
      void main() {
        gl_FragColor = vec4(0.53, 0.66, 0.72, intensity * vFade * 0.6);
        #include <colorspace_fragment>
      }`,
  });
  const rain = new THREE.LineSegments(geometry, material);
  rain.name = 'career-rain';
  rain.userData.aboveWater = true;
  rain.frustumCulled = false;
  rain.renderOrder = 5;
  rain.visible = false;
  return { rain, values: material.uniforms };
}

/** 在调用方的 rAF 内绘制。使用旧经典模式的 MAP_A 三维世界、水面与昼夜系统。 */
export async function createSeaView(canvas, { pixelRatio } = {}) {
  const quality = getQualityProfile();
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: quality.antialias, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = quality.shadows;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  // 各渲染通道开头显式清空统计，方便独立读取主画面和水下通道的开销。
  renderer.info.autoReset = false;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#78d2d2');
  scene.fog = new THREE.FogExp2('#70c8ca', 0.0014);

  const initialWidth = canvas.clientWidth || globalThis.innerWidth || 1280;
  const initialHeight = canvas.clientHeight || globalThis.innerHeight || 720;
  const initialBounds = getOrthographicBounds(DEFAULT_CAMERA_DISTANCE, initialWidth / initialHeight);
  const camera = new THREE.OrthographicCamera(
    initialBounds.left, initialBounds.right, initialBounds.top, initialBounds.bottom, .1, CAMERA_FAR,
  );

  const { world, islands, obstacles, palmGroups, reef, lights } = createSceneWorld(scene, quality, MAP_A, { optimizeSeabed: true });
  const { island, dock } = OCEAN_PORT_DOCK;
  const homeDock = world.getObjectByName('island-dock');
  const oceanDock = makeDock(world, island.x + dock.x, island.z + dock.z, dock.angle);
  oceanDock.name = 'career-ocean-dock';
  const ocean = createWater({ islands, quality });
  ocean.position.y = 0;
  world.add(ocean);
  // 两遍渲染常驻相同数量的裁剪面，避免反复切换着色器变体。
  renderer.clippingPlanes = ocean.userData.underwater.planes;
  const waterValues = ocean.material.uniforms;
  const baseWater = {
    waveStrength: waterValues.waveStrength.value,
    waveSpeed: waterValues.waveSpeed.value,
    foamStrength: waterValues.foamStrength.value,
  };

  // P1 叠加视觉全部在首帧 renderUnderwater() 扫描前创建，保证 aboveWater 标记生效。
  const markerMaterial = new THREE.MeshLambertMaterial({ vertexColors: true });
  const homeMarkers = makeMarkers(markerMaterial, 'home');
  const oceanMarkers = makeMarkers(markerMaterial, 'ocean');
  const gearView = makeGearView();
  const { rain, values: rainValues } = makeRain();
  world.add(makeMarkers(markerMaterial), homeMarkers, oceanMarkers, gearView.buoy, gearView.trace, rain);

  // 鱼群与原型加载失败时各自回退；世界仍保持完整。
  const [boatGroup, fishSystem] = await Promise.all([
    loadBoatVisual(world),
    createFishSystem({
      world,
      quality,
      obstacles,
      islands,
      localCenters: MAP_A.grounds.map(({ x, z }) => [x, z]),
    }),
    loadPalmVisual(palmGroups),
  ]);
  const sailRig = createSailRig();
  boatGroup.add(sailRig.group);
  world.add(boatGroup);

  const atmosphere = createAtmosphere({
    scene,
    world,
    water: ocean,
    lights,
    fishSystem,
    islands,
    reefPlan: reef?.plan,
  });
  // 游戏时钟由生涯状态驱动，昼夜系统只在小时变化时切换。
  atmosphere.setPaused(true);
  const ambientLife = createAmbientLife({
    world,
    islands,
    reefPlan: reef?.plan,
    fishSources: fishSystem.instancers,
    seed: AMBIENT_SEED,
  });

  const graySky = new THREE.Color();
  const graySea = new THREE.Color();
  const wakeState = createWakeTrail();
  const refreshShadow = createShadowRefresh();
  let camFocus = null;
  let lastHour = DEFAULT_TIME_OF_DAY;
  let lastDraw = 0;
  let viewWidth = 0;
  let viewHeight = 0;
  let viewRatio = 0;
  let disposed = false;

  function syncSize(targetRatio) {
    const width = Math.max(1, Math.round(canvas.clientWidth || globalThis.innerWidth || initialWidth));
    const height = Math.max(1, Math.round(canvas.clientHeight || globalThis.innerHeight || initialHeight));
    const ratio = Number.isFinite(targetRatio) && targetRatio > 0 ? targetRatio : 1;
    if (width === viewWidth && height === viewHeight && ratio === viewRatio) return;
    viewWidth = width;
    viewHeight = height;
    viewRatio = ratio;
    renderer.setDrawingBufferSize(width, height, ratio);
    const bounds = getOrthographicBounds(DEFAULT_CAMERA_DISTANCE, width / height);
    camera.left = bounds.left;
    camera.right = bounds.right;
    camera.top = bounds.top;
    camera.bottom = bounds.bottom;
    camera.updateProjectionMatrix();
  }

  function renderFrame(updateShadow = true) {
    renderer.info.reset();
    renderUnderwater(ocean, renderer, scene, camera);
    renderer.info.reset();
    // 复用一帧影图，保留阴影分辨率；水下与主画面继续逐帧更新。
    renderer.shadowMap.autoUpdate = updateShadow;
    renderer.render(scene, camera);
  }

  function updateCamera(x, z, dt) {
    if (!camFocus || Math.hypot(x - camFocus.x, z - camFocus.z) > CAMERA_SNAP_DISTANCE) {
      camFocus = { x, z };
    } else {
      const k = 1 - Math.pow(CAMERA_FOLLOW_BASE, dt);
      camFocus.x += (x - camFocus.x) * k;
      camFocus.z += (z - camFocus.z) * k;
    }
    const pose = getCameraPose(camFocus, DEFAULT_CAMERA_DISTANCE, viewWidth / viewHeight);
    camera.position.set(pose.position.x, pose.position.y, pose.position.z);
    camera.lookAt(pose.lookAt.x, pose.lookAt.y, pose.lookAt.z);
  }

  // 在昼夜系统写回的原始状态之上叠加 P1 天气与远洋色调；每帧调用以覆盖 applyDayNightState。
  function applyWeather(day, region, seaState, visibility, wave) {
    const { cover } = seaState;
    const overcastLight = 1 - day.nightGlow * .93;
    graySky.copy(GRAY_SKY).multiplyScalar(overcastLight);
    graySea.copy(GRAY_SEA).multiplyScalar(overcastLight);
    const offshore = (region === 'ocean' ? .29 : 0) * overcastLight;

    scene.background.set(day.background).lerp(graySky, cover);
    scene.fog.color.set(day.fogColor).lerp(graySky, cover);
    scene.fog.density = day.fogDensity + (cover ? (1.46 / (32 + visibility * 17)) * cover : 0);

    lights.sun.intensity = day.sunIntensity * (1 - cover * .71);
    lights.hemisphere.intensity = day.hemisphereIntensity * (1 - cover * .24);
    lights.hemisphere.color.set(day.hemisphereSky).lerp(graySky, cover * .49);
    lights.hemisphere.groundColor.set(day.hemisphereGround).lerp(graySea, cover * .38);
    lights.fill.intensity = day.fillIntensity * (1 - cover * .45);

    waterValues.skyColor.value.set(day.water.sky).lerp(graySky, cover * .75);
    waterValues.lagoonColor.value.set(day.water.lagoon).lerp(graySea, cover * .62);
    waterValues.shallowColor.value.set(day.water.shallow).lerp(graySea, cover * .66);
    waterValues.deepColor.value.set(day.water.deep).lerp(OFFSHORE_TINT, offshore).lerp(graySea, cover * .5);
    waterValues.abyssColor.value.set(day.water.abyss).lerp(OFFSHORE_TINT, offshore * .6).lerp(graySea, cover * .45);
    waterValues.foamColor.value.set(day.water.foam).lerp(graySea, cover * .32);
    waterValues.foamStrength.value = baseWater.foamStrength * (1 - cover * .35);
    waterValues.highlightStrength.value = day.water.highlightStrength * (1 - cover * .68);
    waterValues.waveStrength.value = baseWater.waveStrength * (1 + cover * 1.15 + Math.max(0, wave - 2) * .07);
    waterValues.waveSpeed.value = baseWater.waveSpeed * (1 + cover * .4);
    waterValues.farWaveStrength.value = Math.min(1, day.farWaveStrength + cover * .65);
  }

  function draw(state, visual) {
    if (disposed) return;
    const targetRatio = visual?.pixelRatio ?? pixelRatio ?? quality.pixelRatio;
    syncSize(targetRatio);
    if (!viewWidth || !viewHeight) return;

    const now = performance.now();
    const dt = lastDraw ? clamp((now - lastDraw) / 1000, 0, .1) : 0;
    lastDraw = now;

    const region = state.trip?.region ?? state.port;
    homeDock.visible = homeMarkers.visible = region === 'home';
    oceanDock.visible = oceanMarkers.visible = region === 'ocean';
    const berth = berthFor(region);
    const x = Number.isFinite(visual?.x) ? visual.x : berth.x;
    const z = Number.isFinite(visual?.z) ? visual.z : berth.z;
    const heading = Number.isFinite(visual?.heading) ? visual.heading : berth.heading;
    const seconds = Number.isFinite(visual?.seconds) ? visual.seconds : 0;

    const rawClimate = state.trip?.weather ?? state.climate.weather;
    const climate = WEATHER[rawClimate] ? rawClimate : 'fair';
    const seaState = WEATHER[climate];
    const visibility = state.config?.[`${climate}Visibility`] ?? 14;
    const wave = state.config?.[`${climate}Wave`] ?? .6;
    const hour = ((state.clock % 24) + 24) % 24;
    if (!Number.isFinite(hour)) lastHour = DEFAULT_TIME_OF_DAY;
    if (Number.isFinite(hour) && Math.abs(hour - lastHour) > 1e-4) {
      atmosphere.setTimeOfDay(hour);
      lastHour = hour;
    }
    atmosphere.update(seconds, 0);
    const day = atmosphere.getDayNightState();
    applyWeather(day, region, seaState, visibility, wave);

    rain.visible = seaState.rain > 0;
    rainValues.intensity.value = seaState.rain;
    rainValues.seconds.value = seconds;
    rain.position.set(x, 0, z);

    const motionBoat = { x, z, heading, speed: visual?.speed ?? 0, roll: 0, pitch: 0 };
    const pose = getBoatMotionPose(motionBoat, seconds);
    boatGroup.position.set(x, pose.y, z);
    boatGroup.rotation.set(pose.pitch, heading, pose.roll);
    sailRig.setMode(visual?.mode ?? 'hybrid');
    updateBoatWake(boatGroup, motionBoat.speed);
    updateBoatWakeTrail(boatGroup.userData.wakeTrail, updateWakeTrail(wakeState, motionBoat, seconds), seconds);
    updateWater(ocean, seconds, motionBoat);
    fishSystem.update(dt, motionBoat, seconds);
    ambientLife?.update(seconds, dt);
    reef?.update(seconds);

    const gear = visual?.gear;
    gearView.buoy.visible = Boolean(gear?.anchor);
    if (gear?.anchor) {
      gearView.buoy.position.set(gear.anchor.x, .05 + Math.sin(seconds * 2.17) * .07, gear.anchor.z);
    }
    const count = Math.min(gear?.points?.length ?? 0, GEAR_TRACE_CAPACITY);
    gearView.trace.visible = count > 1;
    if (count > 1) {
      for (let i = 0; i < count; i++) {
        const point = gear.points[i];
        gearView.positions.setXYZ(i, point.x, .22, point.z);
      }
      gearView.positions.needsUpdate = true;
      gearView.trace.geometry.setDrawRange(0, count);
    } else {
      gearView.trace.geometry.setDrawRange(0, 0);
    }

    updateCamera(x, z, dt);
    renderFrame(refreshShadow(region, lastHour));
  }

  // 预热：在加载阶段把夜间与白昼着色器各编译一次，同时预热雨线与渔具材质。
  syncSize(pixelRatio ?? quality.pixelRatio);
  const berthMotion = { x: BERTH.x, z: BERTH.z, heading: BERTH_HEADING, speed: 0, roll: 0, pitch: 0 };
  const berthPose = getBoatMotionPose(berthMotion, 0);
  boatGroup.position.set(BERTH.x, berthPose.y, BERTH.z);
  boatGroup.rotation.set(berthPose.pitch, BERTH_HEADING, berthPose.roll);
  updateWater(ocean, 0, berthMotion);
  updateCamera(BERTH.x, BERTH.z, 0);
  rain.visible = true;
  rainValues.intensity.value = 1;
  rain.position.set(BERTH.x, 0, BERTH.z);
  gearView.buoy.visible = true;
  gearView.buoy.position.set(BERTH.x + 6, .05, BERTH.z);
  gearView.trace.visible = true;
  gearView.positions.setXYZ(0, BERTH.x, .22, BERTH.z);
  gearView.positions.setXYZ(1, BERTH.x + 4, .22, BERTH.z + 2);
  gearView.positions.needsUpdate = true;
  gearView.trace.geometry.setDrawRange(0, 2);
  atmosphere.setTimeOfDay(23);
  renderFrame();
  atmosphere.setTimeOfDay(DEFAULT_TIME_OF_DAY);
  renderFrame();
  rain.visible = false;
  gearView.buoy.visible = false;
  gearView.trace.visible = false;
  gearView.trace.geometry.setDrawRange(0, 0);
  camFocus = null;
  lastHour = DEFAULT_TIME_OF_DAY;
  lastDraw = 0;

  function dispose() {
    if (disposed) return;
    disposed = true;
    atmosphere.dispose();
    ambientLife?.dispose();
    const geometries = new Set();
    const materials = new Set();
    scene.traverse(object => {
      if (object.geometry) geometries.add(object.geometry);
      const material = object.material;
      if (Array.isArray(material)) for (const item of material) materials.add(item);
      else if (material) materials.add(material);
    });
    for (const material of materials) material.dispose();
    for (const geometry of geometries) geometry.dispose();
    const underwater = ocean.userData.underwater;
    underwater.target.depthTexture?.dispose();
    underwater.target.dispose();
    waterValues.tNormalMap0.value?.dispose();
    waterValues.tNormalMap1.value?.dispose();
    renderer.dispose();
  }

  return { draw, dispose, renderer };
}
