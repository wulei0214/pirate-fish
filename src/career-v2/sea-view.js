import * as THREE from 'three';
import { BOAT_MODEL_PATH, BOAT_VISUAL_SCALE } from '../game/boat-model.js';
import { PALM_MODEL_PATH } from '../game/palm-model.js';
import { createIslandOutline, getIslandOutlineRadius, ISLAND_LAYOUTS, ISLAND_SHORE } from '../game/scene-art.js';
import { createIslandGreenGeometry, createReliefGeometry, createShoreGeometry, groundHeightAt } from '../game/island-terrain.js';
import { HOUR_SECONDS } from './helm.js';
import { createHarborArt } from './harbor-art.js';
import { UPGRADES } from './rules-config.js';
import { WORLD } from './world.js';

const TAU = 2 * Math.PI;
const SEA_DEEP = '#2286a4';
const SEA_SHALLOW = '#7fd4c0';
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

const WATER_VERTEX = /* glsl */`
  varying vec2 world;
  void main() {
    world = (modelMatrix * vec4(position, 1.)).xz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
  }
`;
const WATER_FRAGMENT = /* glsl */`
  varying vec2 world;
  uniform vec2 boat;
  uniform vec3 deepColor, shallowColor, skyTint, duskColor;
  uniform float time, wave, darkness, rain, lampRange, warmth;
  uniform vec4 shore[4], beacon[4];
  void main() {
    vec2 p = world;
    float distanceToBoat = distance(p, boat);
    float coast = 300.;
    for (int i = 0; i < 4; i++) {
      vec2 offset = p - shore[i].xy;
      coast = min(coast, length(offset * vec2(1., shore[i].w)) - shore[i].z);
    }
    float shallows = 1. - smoothstep(0., 22., coast + 1.3 * sin(p.x * .21) * sin(p.y * .18));
    vec3 water = mix(deepColor, shallowColor, shallows);
    vec2 tidal = vec2(dot(p, vec2(.82, -.57)), dot(p, vec2(.57, .82)));
    float longWave = sin(dot(p, vec2(.13, .23)) - time * 1.05 + 1.2 * sin(p.x * .10 - p.y * .062));
    float shortWave = sin(dot(p, vec2(.83, -.49)) + time * 1.3 + 1.8 * sin(dot(p, vec2(.18, .33))));
    float nearDetail = 1. - smoothstep(17., 48., distanceToBoat);
    float crests = pow(max(0., longWave), 6.);
    float detail = pow(max(0., shortWave), 5.) * nearDetail;
    float broadCurrent = sin(tidal.x * .045 + sin(tidal.y * .068) * 2.);
    float lightBands = pow(max(0., longWave * .61 + shortWave * .39), 4.);
    float warmStreak = smoothstep(-.85, .86, broadCurrent);
    water *= .92 + longWave * (.064 + .022 * wave) + .042 * broadCurrent;
    // 左右与近远保留青色海域，只给洋流上成片的夕照，不把整块海染成橙色。
    water = mix(water, duskColor, warmth * (.22 + .42 * warmStreak));
    water += skyTint * (crests * (.066 + .022 * wave) + .037 * detail + warmth * warmStreak * lightBands * .24);
    water += vec3(.065, .13, .12) * shallows * pow(max(0., shortWave), 11.) * nearDetail;
    float smallDrops = sin(p.x * 6.2 + time * 22.) * sin(p.y * 7.7 + time * 17.);
    water += vec3(.13, .18, .21) * pow(max(0., smallDrops), 8.) * rain * nearDetail;
    water *= mix(1., .15, darkness);
    water = mix(water, water * vec3(.62, .70, .92) + vec3(.010, .008, .016), darkness);
    float shipLight = (1. - smoothstep(0., lampRange, distanceToBoat)) * darkness;
    water += shipLight * vec3(.14, .115, .082) * (1. + .32 * longWave);
    for (int i = 0; i < 4; i++) {
      vec2 fromTower = p - beacon[i].xy;
      float range = length(fromTower);
      if (range < ${BEAM_RANGE}. && beacon[i].w > 0.) {
        vec2 direction = vec2(sin(beacon[i].z), cos(beacon[i].z));
        float ray = smoothstep(.975, .999, dot(fromTower / max(range, .01), direction));
        float glow = (ray + (1. - smoothstep(0., 8., range)) * .6) * (1. - range / ${BEAM_RANGE}.);
        water += vec3(.55, .37, .13) * glow * mix(.32, 1., darkness) * (.75 + .25 * longWave);
      }
    }
    gl_FragColor = vec4(water, 1.);
    #include <colorspace_fragment>
  }
`;

function createSea(scene) {
  const uniforms = {
    boat: { value: new THREE.Vector2() }, deepColor: { value: new THREE.Color(SEA_DEEP) },
    shallowColor: { value: new THREE.Color(SEA_SHALLOW) }, skyTint: { value: new THREE.Color('#dff2df') },
    time: { value: 0 }, wave: { value: 0 }, rain: { value: 0 }, darkness: { value: 0 }, lampRange: { value: 14 }, warmth: { value: 0 },
    duskColor: { value: new THREE.Color('#d0763c') },
    shore: { value: WORLD.islands.map(island => new THREE.Vector4(island.x, island.z,
      island.radius * ISLAND_SHORE.shoreBeach * (island.type === 'port' ? .79 : .91), island.type === 'sand' ? 1.18 : 1)) },
    beacon: { value: WORLD.islands.map(island => {
      const position = getCareerLighthousePosition(island);
      return new THREE.Vector4(position.x, position.z, 0, 0);
    }) },
  };
  const material = new THREE.ShaderMaterial({ uniforms, vertexShader: WATER_VERTEX, fragmentShader: WATER_FRAGMENT });
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(440, 440), material);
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

function makeSite(site, scene, art, harborArt) {
  const group = new THREE.Group();
  group.position.set(site.x, 0, site.z);
  scene.add(group);
  const birds = [], ripples = [];
  if (site.kind === 'fish' || site.kind === 'birds') {
    for (let i = 0; i < 3; i++) birds.push(place(group, art.wing, art.bird));
  } else if (site.kind === 'reef') {
    for (const [x, z, size] of [[0, 0, .9], [-.86, .62, .48], [.74, -.55, .52]]) {
      const boulder = place(group, art.rock, art.slate, x, .03, z);
      boulder.scale.set(size, size * .74, size * .94);
      boulder.rotation.y = x * 2;
    }
  }
  harborArt.decorateSite(site, group);
  for (let i = 0; i < 2; i++) {
    const foam = place(group, art.ripple, art.foam.clone(), 0, .026 + .002 * i, 0);
    foam.rotation.x = -Math.PI / 2;
    ripples.push(foam);
  }
  return { site, group, birds, ripples };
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
  return {
    box: new THREE.BoxGeometry(), post: new THREE.CylinderGeometry(.085, .1, 1.35, 6),
    tower: new THREE.CylinderGeometry(.82, 1, 1, 8), peak: new THREE.ConeGeometry(1, 1, 8),
    hutRoof: new THREE.ConeGeometry(1, 1, 4), rock: new THREE.DodecahedronGeometry(1),
    wing, ripple: new THREE.RingGeometry(.85, 1, 22),
    terrain: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .94, side: THREE.DoubleSide }),
    wood: standard('#b37f4d'), darkWood: standard('#7e593c'), slate: standard('#849e94'), red: standard('#ab5346'),
    cream: standard('#fff0d4'), glow: new THREE.MeshBasicMaterial({ color: '#ffce78' }),
    bird: new THREE.MeshBasicMaterial({ color: '#edfff2', side: THREE.DoubleSide }),
    foam: new THREE.MeshBasicMaterial({ color: '#dbfff4', transparent: true, opacity: .5, depthWrite: false }),
  };
}

function animateSites(sites, boat, time, darkness) {
  for (const { site, group, birds, ripples } of sites) {
    const distance = Math.hypot(site.x - boat.x, site.z - boat.z);
    group.visible = distance < 95;
    if (!group.visible) continue;
    for (const [i, bird] of birds.entries()) {
      const a = time * .95 + i * TAU / 3;
      bird.position.set(5.3 * Math.cos(a), 2.6 + .53 * Math.cos(a * 3), 3.2 * Math.sin(a));
      bird.rotation.set(.27 * Math.sin(time * 12 + i), -a, .24);
      bird.visible = darkness < .8 || distance < 20;
    }
    for (const [i, ripple] of ripples.entries()) {
      const phase = (time * .65 + i * .5) % 1;
      const reef = site.kind === 'reef';
      const size = reef ? 1.3 + 1.4 * phase : 1.9 + 3 * phase;
      ripple.scale.set(size * (reef ? 1 : 1.25), size * (reef ? .77 : .60), 1);
      ripple.material.opacity = (1 - phase) * (reef ? .7 : .56) * (darkness < .8 || reef ? 1 : .15);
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
  const boat = new THREE.Group();
  scene.add(boat);
  if (boatModel) {
    boatModel.scale.setScalar(BOAT_VISUAL_SCALE);
    boat.add(boatModel);
  } else {
    place(boat, art.box, art.wood, 0, .1).scale.set(1.7, .6, 4.8);
    place(boat, art.box, art.cream, 0, .68).scale.set(1.1, .65, 1.5);
  }
  const sail = sailFor(boat, art);
  const wake = place(boat, art.ripple, art.foam.clone(), 0, .02, -3.6);
  wake.rotation.x = -Math.PI / 2;
  // 尾迹浪花池：挂在 scene 根部（sea.position 每帧跟船，boat 会带着池子跑，都不行）。
  // 专用软边圆盘（CanvasTexture 径向渐变）叠出连续奶白泡沫带，不占用共享的 art.ripple/art.foam
  // （后者被 site 波纹与单环尾浪共用）。每盘独立 clone 材质以便独立 opacity；到寿回池复用。
  const foamCanvas = document.createElement('canvas');
  foamCanvas.width = 64; foamCanvas.height = 64;
  const foamCtx = foamCanvas.getContext('2d');
  const foamGradient = foamCtx.createRadialGradient(32, 32, 0, 32, 32, 32);
  foamGradient.addColorStop(0, 'rgba(255,255,255,1)');
  foamGradient.addColorStop(.55, 'rgba(255,255,255,.55)');
  foamGradient.addColorStop(1, 'rgba(255,255,255,0)');
  foamCtx.fillStyle = foamGradient;
  foamCtx.fillRect(0, 0, 64, 64);
  const foamTexture = new THREE.CanvasTexture(foamCanvas);
  foamTexture.colorSpace = THREE.SRGBColorSpace;
  const foamDiskGeometry = new THREE.CircleGeometry(1, 18);
  const foamBaseMaterial = new THREE.MeshBasicMaterial({
    map: foamTexture, transparent: true, depthWrite: false, color: '#f2f7ea',
  });
  const wakePool = [];
  for (let i = 0; i < 12; i++) {
    // 首盘直接挂基础材质（保证 dispose 的 traverse 能收集到它），其余 clone 出独立 opacity。
    const disk = place(scene, foamDiskGeometry, i === 0 ? foamBaseMaterial : foamBaseMaterial.clone(), 0, .022, 0);
    disk.rotation.order = 'YXZ';
    disk.rotation.x = -Math.PI / 2;
    disk.visible = false;
    wakePool.push({ mesh: disk, born: -1 });
  }
  let wakeCursor = 0, lastWakeSpawn = -1e9;
  const hemi = new THREE.HemisphereLight('#fff8df', '#4f9a92', 1.25);
  const sun = new THREE.DirectionalLight('#fff0d6', 2.12);
  sun.position.set(20, 28, -14);
  scene.add(hemi, sun);
  scene.background = SKY_DAY.clone();
  const sunDay = new THREE.Color('#fff0d6'), sunDusk = new THREE.Color('#ff7a30');
  const hemiDay = new THREE.Color('#fff8df');
  const waterDay = new THREE.Color('#dff2df'), waterDusk = new THREE.Color('#ff9e55');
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
    boat.position.set(x, .035 + Math.sin(time * 1.8) * wave * .035, z);
    boat.rotation.set(Math.sin(time * 1.4) * wave * .009, heading, Math.sin(time * 1.75) * wave * .012, 'YXZ');
    sail.visible = Boolean(isSailing);
    const motion = clamp01(Math.abs(speed ?? 0) / 8);
    wake.visible = motion > .06;
    wake.material.opacity = motion * .32;
    wake.scale.set(.75 + motion * .30, 1.1 + motion * 1.25, 1);
    // 浪花池：motion 足够时按约 0.25s 间隔在船尾世界坐标释放泡沫盘（沿反航向后退 2.2、左右随机 ±.5）。
    if (motion > .06 && worldClock - lastWakeSpawn >= .25) {
      lastWakeSpawn = worldClock;
      const dx = Math.sin(heading), dz = Math.cos(heading);
      const side = (Math.random() - .5);
      const slot = wakePool[wakeCursor++ % wakePool.length];
      slot.born = worldClock;
      slot.mesh.rotation.y = heading;
      slot.mesh.position.set(x - dx * 2.2 + dz * side, .022, z - dz * 2.2 - dx * side);
      slot.mesh.visible = true;
    }
    for (const { mesh, born } of wakePool) {
      if (!mesh.visible) continue;
      const age = (worldClock - born) / 1.8;
      if (age >= 1) { mesh.visible = false; continue; }
      const scale = .45 + 2.35 * age;
      mesh.scale.set(scale * .85, scale, 1);
      mesh.material.opacity = .62 * motion * (1 - age);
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
    animateSites(sites, state.boat, time, darkness);
    renderer.render(scene, camera);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    const resources = new Set(Object.values(art));
    // 浪花池 12 个泡沫盘挂在 scene 下，下面的 traverse 会收集其 clone 材质、
    // 共享几何（art.ripple 与 foamDiskGeometry）以及经材质.map 收集到的 CanvasTexture。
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
