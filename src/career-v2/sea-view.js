import * as THREE from 'three';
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
const SEA_DEEP = '#146991';
const SEA_SHALLOW = '#69bac2';
const SKY_DAY = new THREE.Color('#a9dde0'), SKY_DUSK = new THREE.Color('#e8955f'), SKY_NIGHT = new THREE.Color('#232840');
export const BEAM_RANGE = 80;
export const LAMP_HEIGHT = 4.25;
const DETAIL_RANGE = 48;
const SILHOUETTE_RANGE = 220;
const clamp01 = x => Math.max(0, Math.min(1, x));

const VIEW_BEARING = Math.PI / 5, VIEW_PITCH = 48 * Math.PI / 180;
export const CAREER_CAMERA_LAG_LIMIT = 1.5;
// 页面在画布层翻转水平轴，使航海世界的北 +Z、东 +X 对应正常左右舵；HUD/海图不翻转。
const viewRightX = Math.cos(VIEW_BEARING), viewRightZ = -Math.sin(VIEW_BEARING);
const viewUpX = Math.sin(VIEW_BEARING) * Math.sin(VIEW_PITCH), viewUpZ = Math.cos(VIEW_BEARING) * Math.sin(VIEW_PITCH);

export function getCareerCameraPose({ x, z }, width, height) {
  // 固定看向一个世界方向，只平移跟住船；船艏与操作坐标不变。
  // 导航带的 30 格净空还要计入镜头滞后在画面纵轴上的投影。
  const clearHeight = 25 + CAREER_CAMERA_LAG_LIMIT * Math.sin(VIEW_PITCH);
  const back = 45, halfHeight = Math.max(36, clearHeight / (1 - 276 / Math.max(480, height)));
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
    y: (dx * viewUpX + dz * viewUpZ + elevation * Math.cos(VIEW_PITCH)) / halfHeight };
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

const WAKE_COUNT = 9, WAKE_SECONDS = 2.2;
export function createCareerWake() {
  const points = Array.from({ length: WAKE_COUNT }, () => new THREE.Vector4(0, 0, 0, 0));
  const stamps = points.map(() => ({ time: -Infinity, strength: 0 }));
  let cursor = 0, last = -Infinity, lastX = 0, lastZ = 0, lastTime = -Infinity;
  return ({ x, z, speed, heading }, seconds, docked) => {
    if (docked || seconds < lastTime || Math.hypot(x - lastX, z - lastZ) > 14) {
      for (const mark of stamps) mark.time = -Infinity;
      cursor = 0;
      last = -Infinity;
    }
    const strength = clamp01(Math.abs(speed ?? 0) / 7);
    if (!docked && strength > .08 && seconds - last >= .26) {
      const i = cursor++ % WAKE_COUNT, direction = speed < 0 ? heading + Math.PI : heading;
      points[i].set(x - Math.sin(direction) * 2.45, z - Math.cos(direction) * 2.45, direction, strength);
      stamps[i].time = last = seconds;
      stamps[i].strength = strength;
    }
    for (let i = 0; i < WAKE_COUNT; i++) {
      const mark = stamps[i];
      points[i].w = mark.strength * clamp01(1 - (seconds - mark.time) / WAKE_SECONDS);
    }
    lastX = x; lastZ = z; lastTime = seconds;
    return points;
  };
}

const WATER_VERTEX = /* glsl */`
  varying vec2 world;
  uniform vec2 boat, bow;
  uniform float time, wave, motion;
  ${WAVE_SHADER}
  void main() {
    vec4 p = modelMatrix * vec4(position, 1.);
    world = p.xz;
    float waveLift = seaSurface(world, boat, time, wave).x;
    vec2 offset = world - boat;
    if (dot(offset, offset) < 18.) {
      float along = dot(offset, bow) * sign(motion);
      float side = abs(dot(offset, vec2(bow.y, -bow.x)));
      float bowFace = 1. - smoothstep(.12, .70, abs(along - (2.68 - .70 * side)));
      waveLift += .30 * abs(motion) * bowFace * (1. - smoothstep(.48, 2.1, side));
    }
    p.y += waveLift * offshoreWave(world, ${SHORE_MESH_PAD}.0);
    gl_Position = projectionMatrix * viewMatrix * p;
  }
`;
const WATER_FRAGMENT = /* glsl */`
  varying vec2 world;
  uniform vec2 boat, bow;
  uniform vec3 deepColor, shallowColor, skyTint, duskColor;
  uniform float time, wave, darkness, rain, lampRange, warmth, motion;
  uniform vec4 shore[4], beacon[4], wake[${WAKE_COUNT}];
  ${WAVE_SHADER}
  vec2 inHullFrame(vec2 offset, vec2 forward) {
    return vec2(dot(offset, vec2(forward.y, -forward.x)), dot(offset, forward));
  }
  void main() {
    vec2 p = world;
    float distanceToBoat = distance(p, boat);
    float coast = 300.;
    for (int i = 0; i < 4; i++) {
      vec2 offset = p - shore[i].xy;
      coast = min(coast, length(offset * vec2(1., shore[i].w)) - shore[i].z);
    }
    float shallows = 1. - smoothstep(0., 22., coast + 1.3 * sin(p.x * .21) * sin(p.y * .18));
    vec3 surface = seaSurface(p, boat, time, wave) * mix(.24, 1., offshoreWave(p, 0.));
    float nearDetail = 1. - smoothstep(20., 64., distanceToBoat);
    float shortWave = sin(dot(p, vec2(1.45, -.72)) + time * 1.7 + 1.05 * sin(dot(p, vec2(.29, .42))));
    float broadCurrent = sin(dot(p, vec2(.044, -.031)) + 2. * sin(dot(p, vec2(.039, .055))));
    vec3 normal = normalize(vec3(-surface.y * 2.8, 1., -surface.z * 2.8));
    float swellLight = dot(normal, vec3(.57, .70, -.42));
    float faceLight = smoothstep(.39, .95, swellLight);
    float crest = smoothstep(.16, .38, surface.x + .055 * shortWave);
    float chips = sin(dot(p, vec2(2.71, 1.97)) + time * .7) * sin(dot(p, vec2(-1.53, 3.14)) - time * 1.14);
    float spray = smoothstep(.73, .99, crest * .62 + shortWave * .29 + chips * .23) * nearDetail;
    vec3 water = mix(deepColor, shallowColor, shallows) * (.54 + faceLight * .62 + broadCurrent * .08);
    float warmStreak = smoothstep(-.85, .86, broadCurrent);
    water = mix(water, duskColor, warmth * (.12 + .28 * warmStreak));
    water += skyTint * (.060 * faceLight + crest * .12 + warmth * warmStreak * crest * .16);
    water += vec3(.035, .108, .14) * smoothstep(.63, 1., shortWave) * nearDetail * (.35 + crest * .65);

    float churn = 0.;
    if (distanceToBoat < 27.) {
      vec2 local = inHullFrame(p - boat, bow);
      float thrust = abs(motion);
      float hullWidth = mix(.72, .14, smoothstep(.58, 2.34, local.y));
      float edge = max(abs(local.x) - hullWidth, max(local.y - 2.32, -local.y - 2.30));
      // 吃水暗边与断续白沫同画在海面曲面上，不会像悬空的贴片。
      water *= 1. - .47 * (1. - smoothstep(-.04, .78, edge + .09 * shortWave));
      float wash = 1. - smoothstep(.055, .35 + thrust * .28, abs(edge - .13 - .08 * shortWave));
      churn = wash * smoothstep(-.37, .62, .49 * shortWave + .51 * chips) * (.34 + thrust * .62);
      float bowWave = 1. - smoothstep(.08, .36, abs(local.y * sign(motion) - (2.68 - .70 * abs(local.x)) + .08 * chips));
      churn = max(churn, bowWave * (1. - smoothstep(.9, 2.1, abs(local.x))) * thrust * smoothstep(-.57, .39, chips));
      for (int i = 0; i < ${WAKE_COUNT}; i++) {
        if (wake[i].w > 0. && distance(p, wake[i].xy) < 4.) {
          vec2 travel = vec2(sin(wake[i].z), cos(wake[i].z));
          vec2 q = inHullFrame(p - wake[i].xy, travel);
          float fresh = wake[i].w;
          float width = .46 + (1. - fresh) * 1.24 - q.y * .33;
          float branch = 1. - smoothstep(.045, .25, abs(abs(q.x) - width + .14 * chips));
          float wash = (1. - smoothstep(.09, .63 + fresh * .28, abs(q.x + .18 * shortWave))) * .62;
          float lengthwise = 1. - smoothstep(.42, 1.50, abs(q.y));
          churn = max(churn, max(branch, wash) * lengthwise * fresh * smoothstep(-.54, .58, chips + .38 * shortWave));
        }
      }
    }
    water = mix(water, vec3(.76, .91, .94), min(.94, max(spray * .86, churn)));
    float smallDrops = sin(p.x * 6.2 + time * 22.) * sin(p.y * 7.7 + time * 17.);
    water += vec3(.13, .18, .21) * pow(max(0., smallDrops), 8.) * rain * nearDetail;
    water *= mix(1., .15, darkness);
    water = mix(water, water * vec3(.62, .70, .92) + vec3(.010, .008, .016), darkness);
    float shipLight = (1. - smoothstep(0., lampRange, distanceToBoat)) * darkness;
    water += shipLight * vec3(.14, .115, .082) * (.70 + faceLight * .62);
    for (int i = 0; i < 4; i++) {
      vec2 fromTower = p - beacon[i].xy;
      float range = length(fromTower);
      if (range < ${BEAM_RANGE}. && beacon[i].w > 0.) {
        vec2 direction = vec2(sin(beacon[i].z), cos(beacon[i].z));
        float ray = smoothstep(.975, .999, dot(fromTower / max(range, .01), direction));
        float glow = (ray + (1. - smoothstep(0., 8., range)) * .6) * (1. - range / ${BEAM_RANGE}.);
        water += vec3(.55, .37, .13) * glow * mix(.32, 1., darkness) * (.65 + .35 * faceLight);
      }
    }
    gl_FragColor = vec4(water, 1.);
    #include <colorspace_fragment>
  }
`;

function createSea(scene) {
  const uniforms = {
    boat: { value: new THREE.Vector2() }, bow: { value: new THREE.Vector2(0, 1) },
    motion: { value: 0 }, wake: { value: null }, deepColor: { value: new THREE.Color(SEA_DEEP) },
    shallowColor: { value: new THREE.Color(SEA_SHALLOW) }, skyTint: { value: new THREE.Color('#dff2df') },
    time: { value: 0 }, wave: { value: 0 }, rain: { value: 0 }, darkness: { value: 0 }, lampRange: { value: 14 }, warmth: { value: 0 },
    duskColor: { value: new THREE.Color('#d0763c') },
    waveGuards: { value: waveGuards.map(({x,z,radius}) => new THREE.Vector3(x,z,radius)) },
    shore: { value: WORLD.islands.map(island => new THREE.Vector4(island.x, island.z,
      island.radius * ISLAND_SHORE.shoreBeach * (island.type === 'port' ? .79 : .91), island.type === 'sand' ? 1.18 : 1)) },
    beacon: { value: WORLD.islands.map(island => {
      const position = getCareerLighthousePosition(island);
      return new THREE.Vector4(position.x, position.z, 0, 0);
    }) },
  };
  const material = new THREE.ShaderMaterial({ uniforms, vertexShader: WATER_VERTEX, fragmentShader: WATER_FRAGMENT });
  const geometry = new THREE.PlaneGeometry(2 * SEA_HALF_SIZE, 2 * SEA_HALF_SIZE, SEA_SEGMENTS, SEA_SEGMENTS);
  const vertices = geometry.attributes.position;
  // 不另开一层水：网格中心密、外缘疏，单次绘制照顾水线和远海。
  for (let i = 0; i < vertices.count; i++) vertices.setXY(i, seaFocus(vertices.getX(i)), seaFocus(vertices.getY(i)));
  const sea = new THREE.Mesh(geometry, material);
  sea.rotation.x = -Math.PI / 2;
  scene.add(sea);
  return sea;
}

const standard = color => new THREE.MeshStandardMaterial({ color, roughness: .9, flatShading: true });
const place = (parent, geometry, material, x = 0, y = 0, z = 0) => {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
};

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

function makeIsland(island, scene, art, palm, harborArt) {
  const { x, z, radius, seed, type, color } = island;
  const near = new THREE.Group(), far = new THREE.Group();
  near.position.set(x, 0, z);
  far.position.copy(near.position);
  scene.add(near, far);
  place(near, createIslandGreenGeometry(radius, seed + 1, type, { grass: color }), art.terrain);
  place(near, createShoreGeometry(radius, seed, type, type), art.terrain);
  const relief = createReliefGeometry(radius, seed, type, type);
  const reliefMaterial = art.terrain.clone();
  reliefMaterial.color.set(relief.userData.baseColor);
  place(near, relief, reliefMaterial);
  const outline = createIslandOutline(radius * ISLAND_SHORE.shoreBeach, seed, 16, type);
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
  const windows = [];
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
  return { island, near, far, windows };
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

export async function createCareerV2View(canvas) {
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
  const scene = new THREE.Scene();
  const art = makeArt();
  const camera = new THREE.OrthographicCamera(-60, 60, 36, -36, .1, 450);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  const loader = new GLTFLoader();
  const base = import.meta.env?.BASE_URL ?? '/';
  const load = async path => {
    try { return (await loader.loadAsync(`${base}${path.slice(1)}`)).scene; }
    catch (error) { console.warn(`远洋场景资源未加载：${path}`, error); return null; }
  };
  const [boatModel, palm] = await Promise.all([load(BOAT_MODEL_PATH), load(PALM_MODEL_PATH)]);
  palm?.updateMatrixWorld(true);
  const sea = createSea(scene);
  const uniforms = sea.material.uniforms;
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
    boat.add(boatModel);
  } else {
    const hull = art.wood.clone();
    shadeWetHull(hull);
    place(boat, art.box, hull, 0, .1).scale.set(1.7, .6, 4.8);
    place(boat, art.box, art.cream, 0, .68).scale.set(1.1, .65, 1.5);
  }
  const sail = sailFor(boat, art);
  const updateWake = createCareerWake();
  const hemi = new THREE.HemisphereLight('#fff8df', '#4f9a92', 1.25);
  const sun = new THREE.DirectionalLight('#fff0d6', 2.12);
  sun.position.set(20, 28, -14);
  scene.add(hemi, sun);
  scene.background = SKY_DAY.clone();
  const sunDay = new THREE.Color('#fff0d6'), sunDusk = new THREE.Color('#ff7a30');
  const hemiDay = new THREE.Color('#fff8df');
  const waterDay = new THREE.Color('#a7dce5'), waterDusk = new THREE.Color('#ffb078');
  const shipLamp = new THREE.PointLight('#ffdf9d', 16, 14, 1.1);
  shipLamp.position.set(0, 2.2, .75);
  boat.add(shipLamp);
  let width = 0, height = 0, pixelRatio = 0, disposed = false;
  const follow = createCareerCameraFollow();
  let cameraPose;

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

    const { x, z, heading, sail: isSailing, speed } = state.boat;
    // 所有视觉相位只依赖游戏钟；菜单等冻结不因真实秒数变化而追帧。
    const time = (state.clock % 1440) * HOUR_SECONDS;
    // 浪花池计时基准：单调不取模，日切回卷不会让相位跳变。
    const worldClock = state.clock * HOUR_SECONDS;
    const hour = state.clock % 24;
    const light = getCareerLightState(state);
    const storm = clamp01(Number(water.storm ?? 0));
    const darkness = Math.max(Number(light.night), storm);
    const dusk = (1 - clamp01(Math.abs(hour - 19) / 2.5)) * (1 - darkness);
    const wave = Math.min(5, Math.max(0, water.wave ?? .6));
    sea.position.set(x, 0, z);
    uniforms.boat.value.set(x, z);
    uniforms.bow.value.set(Math.sin(heading), Math.cos(heading));
    uniforms.motion.value = state.docked ? 0 : Math.sign(speed ?? 0) * clamp01(Math.abs(speed ?? 0) / 7);
    uniforms.wake.value = updateWake(state.boat, worldClock, state.docked);
    uniforms.time.value = time;
    uniforms.wave.value = wave;
    uniforms.rain.value = clamp01(Number(water.rain ?? 0));
    uniforms.darkness.value = darkness;
    uniforms.lampRange.value = light.shipRange;
    uniforms.warmth.value = dusk;
    uniforms.skyTint.value.copy(waterDay).lerp(waterDusk, dusk);
    scene.background.copy(SKY_DAY).lerp(SKY_DUSK, dusk).lerp(SKY_NIGHT, darkness);
    sun.color.copy(sunDay).lerp(sunDusk, dusk);
    sun.intensity = (2.12 - dusk * 1.0) * (1 - darkness * .93);
    hemi.color.copy(hemiDay).lerp(sunDusk, dusk * .6);
    hemi.intensity = 1.25 - darkness * 1.12;
    shipLamp.intensity = 16 * darkness;
    shipLamp.distance = light.shipRange;
    boat.position.set(x, .004 + sampleCareerSeaHeight(x, z, time, wave, state.boat), z);
    boat.rotation.set(Math.sin(time * 1.4) * (.008 + wave * .012), heading, Math.sin(time * 1.75) * (.012 + wave * .018), 'YXZ');
    sail.visible = Boolean(isSailing);
    for (const buoy of berthFloats) {
      const p = buoy.position;
      buoy.visible = Math.hypot(x - p.x, z - p.z) < DETAIL_RANGE;
      if (buoy.visible) p.y = sampleCareerSeaHeight(p.x, p.z, time, wave, state.boat);
    }

    for (const { island, near, far, windows } of islands) {
      const range = Math.hypot(x - island.x, z - island.z) - island.radius;
      near.visible = range < DETAIL_RANGE;
      far.visible = !near.visible && range < SILHOUETTE_RANGE;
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
    const resources = new Set(Object.values(art));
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
