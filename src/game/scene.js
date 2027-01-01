import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createIslandOutline, getIslandCollisionRadius, ISLAND_LAYOUTS, PORT_LAYOUT } from './scene-art.js';
import { applyIslandAtmosphere, createIslandGreenGeometry, createReliefGeometry, createShoreGeometry, groundHeightAt } from './island-terrain.js';
import { createSeabedFieldGeometry, createSeabedTransitions, SEABED_DEPTH } from './seabed-field.js';
import { createReef } from './reef.js';
import { getSunPosition, getSunTarget, SCENE_LIGHTING, SHADOW_CAMERA } from './lighting.js';
import { CLASSIC_ISLANDS, CLASSIC_WORLD, MAP_A, islandsWithField } from './world-data.js';

export { SCENE_LIGHTING };

export { CLASSIC_ISLANDS as ISLANDS };

const COLORS = {
  sand: new THREE.Color('#f6e8c3'),
  rock: new THREE.Color('#9b907f'),
  leaf: new THREE.Color('#3fa65a'),
  coral: new THREE.Color('#e978a8'),
};

const PALM_LEAF_COLORS = ['#2f9d50', '#3fb35a', '#57c466', '#79d278'];
const PALM_NUT_COLOR = '#8c6239';
const PALM_TRUNK_COLORS = ['#a87446', '#c08a56', '#b98455', '#9c6b40'];
const BUSH_COLORS = ['#5db560', '#7ac96a', '#4ea55b', '#8bd578'];
const FLOWER_COLORS = ['#fff3c4', '#ffd65c', '#ff9d7e'];

const GEO = {
  leaf: new THREE.SphereGeometry(1, 6, 4),
  core: new THREE.SphereGeometry(.3, 7, 5),
  nut: new THREE.SphereGeometry(.12, 6, 4),
  bush: new THREE.IcosahedronGeometry(1, 1),
  flower: new THREE.SphereGeometry(.16, 6, 4),
  box: new THREE.BoxGeometry(1, 1, 1),
};

const MATERIAL = {
  palmCrown: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .85, flatShading: true }),
  palmTrunk: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .92 }),
  shrub: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .9, flatShading: true }),
  flower: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .78, flatShading: true }),
  boulder: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true }),
  seabedPatch: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true }),
};

const tempObject = new THREE.Object3D();
const colorCache = new Map();

function linearColor(value) {
  if (value && value.isColor) return value;
  const key = String(value);
  if (!colorCache.has(key)) colorCache.set(key, new THREE.Color(key));
  return colorCache.get(key);
}

function coloredPart(geometry, color, { position = [0, 0, 0], rotation = [0, 0, 0], scale = 1 } = {}) {
  const part = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  tempObject.position.set(position[0], position[1], position[2]);
  tempObject.rotation.set(rotation[0], rotation[1], rotation[2]);
  if (Array.isArray(scale)) tempObject.scale.set(scale[0], scale[1], scale[2]);
  else tempObject.scale.setScalar(scale);
  tempObject.updateMatrix();
  part.applyMatrix4(tempObject.matrix);
  part.deleteAttribute('uv');
  if (part.getAttribute('uv1')) part.deleteAttribute('uv1');
  if (part.getAttribute('uv2')) part.deleteAttribute('uv2');
  if (!part.getAttribute('normal')) part.computeVertexNormals();
  const c = linearColor(color);
  const count = part.attributes.position.count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  part.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return part;
}

function mergedGeometry(parts) {
  if (!parts.length) return null;
  const merged = mergeGeometries(parts, false);
  for (const part of parts) part.dispose();
  return merged;
}

// 竖向灰度明暗的部件（顶点色只做明暗，颜色由 instanceColor / 材质提供）。
function shadedPart(source, { position = [0, 0, 0], rotation = [0, 0, 0], scale = 1, bottom = 0.62, top = 1.0 } = {}) {
  const part = source.index ? source.toNonIndexed() : source.clone();
  tempObject.position.set(position[0], position[1], position[2]);
  tempObject.rotation.set(rotation[0], rotation[1], rotation[2]);
  if (Array.isArray(scale)) tempObject.scale.set(scale[0], scale[1], scale[2]);
  else tempObject.scale.setScalar(scale);
  tempObject.updateMatrix();
  part.applyMatrix4(tempObject.matrix);
  for (const name of ['uv', 'uv1', 'uv2']) if (part.getAttribute(name)) part.deleteAttribute(name);
  if (!part.getAttribute('normal')) part.computeVertexNormals();
  part.computeBoundingBox();
  const { min, max } = part.boundingBox;
  const span = max.y - min.y;
  const positionAttribute = part.getAttribute('position');
  const colors = new Float32Array(positionAttribute.count * 3);
  for (let i = 0; i < positionAttribute.count; i += 1) {
    const t = span > 0 ? (positionAttribute.getY(i) - min.y) / span : 0;
    const shade = bottom + (top - bottom) * t;
    colors[i * 3] = shade;
    colors[i * 3 + 1] = shade;
    colors[i * 3 + 2] = shade;
  }
  part.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return part;
}

let bushClusterGeometry = null;
function getBushClusterGeometry() {
  if (bushClusterGeometry) return bushClusterGeometry;
  const blobs = [
    { position: [0, 0.36, 0], rotation: [0, 0.4, 0.08], scale: [0.62, 0.42, 0.56] },
    { position: [0.44, 0.3, 0.2], rotation: [0.18, 1.3, 0], scale: [0.46, 0.38, 0.44] },
    { position: [-0.42, 0.28, 0.16], rotation: [0, 2.1, 0.12], scale: [0.44, 0.34, 0.4] },
    { position: [0.08, 0.3, -0.44], rotation: [0.12, 0.8, 0], scale: [0.42, 0.32, 0.38] },
  ];
  const parts = blobs.map(blob => shadedPart(GEO.bush, { ...blob, bottom: 0.58, top: 1.0 }));
  bushClusterGeometry = mergedGeometry(parts);
  bushClusterGeometry.computeBoundingBox();
  bushClusterGeometry.translate(0, -bushClusterGeometry.boundingBox.min.y, 0);
  bushClusterGeometry.computeBoundingSphere();
  return bushClusterGeometry;
}

let flowerClusterGeometry = null;
function getFlowerClusterGeometry() {
  if (flowerClusterGeometry) return flowerClusterGeometry;
  const parts = [];
  for (let i = 0; i < 5; i += 1) {
    const angle = i * 1.26 + 0.3;
    const radius = i === 0 ? 0.05 : 0.3;
    const px = Math.cos(angle) * radius;
    const pz = Math.sin(angle) * radius;
    const height = 0.16 + (i % 3) * 0.05;
    parts.push(coloredPart(new THREE.ConeGeometry(0.02, height, 4), '#4e9a4a', { position: [px, height / 2, pz] }));
    parts.push(coloredPart(GEO.flower, FLOWER_COLORS[(i + 1) % FLOWER_COLORS.length], { position: [px, height, pz], scale: [1.1, 0.9, 1.1] }));
  }
  flowerClusterGeometry = mergedGeometry(parts);
  flowerClusterGeometry.computeBoundingBox();
  flowerClusterGeometry.translate(0, -flowerClusterGeometry.boundingBox.min.y, 0);
  flowerClusterGeometry.computeBoundingSphere();
  return flowerClusterGeometry;
}

function addLights(scene, quality) {
  const hemisphere = new THREE.HemisphereLight('#fff9e9', '#6c9c92', SCENE_LIGHTING.hemisphere);
  scene.add(hemisphere);
  const sun = new THREE.DirectionalLight('#fff0d6', SCENE_LIGHTING.key);
  // 主光位置/目标与水面 shader 的 sunDirection 共用 lighting.js 的唯一太阳定义。
  sun.position.fromArray(getSunPosition());
  sun.target.position.fromArray(getSunTarget());
  scene.add(sun.target);
  sun.castShadow = quality.shadows;
  sun.shadow.mapSize.set(quality.shadowMapSize, quality.shadowMapSize);
  // 阴影相机范围与参数来自统一配置；范围由 tests/lighting.test.js 的光空间覆盖核算锁定。
  sun.shadow.camera.left = -SHADOW_CAMERA.extent;
  sun.shadow.camera.right = SHADOW_CAMERA.extent;
  sun.shadow.camera.top = SHADOW_CAMERA.extent;
  sun.shadow.camera.bottom = -SHADOW_CAMERA.extent;
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = SHADOW_CAMERA.bias;
  sun.shadow.normalBias = SHADOW_CAMERA.normalBias;
  sun.shadow.radius = SHADOW_CAMERA.radius;
  scene.add(sun);
  const fill = new THREE.DirectionalLight('#b7e1e8', SCENE_LIGHTING.fill);
  fill.position.set(40, 25, -50);
  scene.add(fill);
  // R5a：返回三盏基础光源供昼夜系统运行时更新（不新增光源、不改初始 R3c 状态）。
  return { sun, fill, hemisphere };
}

function makeIsland(world, def, index, obstacles, palmGroups, vegetation, islands) {
  const { name, x, z, radius, type } = def;
  const group = new THREE.Group();
  group.position.set(x, 0, z);
  group.userData.name = name;
  group.userData.radius = radius;
  group.name = `${name}-island`;
  const seed = Number.isInteger(def.seed) ? def.seed : index + 3;
  const outlineStyle = type === 'port' ? 'port' : type;
  // 所有岛上装饰统一按世界坐标查地面高度（绿地起伏、沙滩坡度都包含在内）
  const groundY = (lx, lz) => groundHeightAt(x + lx, z + lz, islands);

  const cliffShape = new THREE.Shape();
  const cliffOutline = createIslandOutline(radius * 0.9, seed, 48, outlineStyle);
  cliffShape.moveTo(cliffOutline[0].x, -cliffOutline[0].z);
  for (const point of cliffOutline.slice(1)) cliffShape.lineTo(point.x, -point.z);
  cliffShape.closePath();
  const cliffColor = type === 'rock' ? '#8f8577' : type === 'sand' ? '#e3c58f' : '#d8bd92';
  const cliff = new THREE.Mesh(
    new THREE.ExtrudeGeometry(cliffShape, { depth: 1.1, bevelEnabled: true, bevelSegments: 2, steps: 1, bevelSize: 0.24, bevelThickness: 0.28 }),
    new THREE.MeshStandardMaterial({ color: cliffColor, roughness: 1, flatShading: true }),
  );
  cliff.rotation.x = -Math.PI / 2;
  cliff.position.y = -1.35;
  cliff.castShadow = true;
  cliff.receiveShadow = true;
  group.add(cliff);

  // 绿地：草甸 + 草地合成一块起伏网格，轮廓与岸坡 ring0 同源（shoreInner 共享常量），
  // 边界不规则、带轻微起伏与草色斑块；不再叠两块平面。
  const meadowColor = type === 'rock' ? '#8ab88e' : type === 'coral' ? '#8ad27a' : '#96d57d';
  const green = new THREE.Mesh(
    createIslandGreenGeometry(radius, seed + 1, outlineStyle, { grass: def.color, meadow: meadowColor }),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }),
  );
  green.name = 'island-green';
  green.receiveShadow = true;
  group.add(green);
  const shore = new THREE.Mesh(createShoreGeometry(radius, seed, outlineStyle, type), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, side: THREE.DoubleSide }));
  shore.name = 'shore-transition';
  shore.receiveShadow = true;
  group.add(shore);
  const reliefGeometry = createReliefGeometry(radius, seed, type, outlineStyle);
  const relief = new THREE.Mesh(reliefGeometry, new THREE.MeshStandardMaterial({ color: reliefGeometry.userData.baseColor, vertexColors: true, roughness: 0.96, flatShading: true, side: THREE.DoubleSide }));
  relief.name = 'island-relief';
  relief.castShadow = true;
  relief.receiveShadow = true;
  group.add(relief);

  const layout = type === 'port' ? PORT_LAYOUT : ISLAND_LAYOUTS[type];
  for (const [groveIndex, grove] of layout.palmGroves.entries()) {
    grove.palms.forEach(([px, pz, scale], indexInGrove) => {
      makePalm(group, px, pz, scale, groveIndex * 3 + indexInGrove * 0.9, palmGroups, groundY(px, pz));
    });
  }

  if (type === 'port') makeDock(group, PORT_LAYOUT.dock.x, PORT_LAYOUT.dock.z, PORT_LAYOUT.dock.angle);
  if (type === 'port') {
    for (const house of PORT_LAYOUT.houses) {
      const hut = makeHut(group, house.x, house.z, house.scale, house.roof, house.wall, groundY(house.x, house.z) - 0.02);
      hut.rotation.y = house.angle;
    }
    makeBench(group, 2.0, 4.7, 0.2, groundY(2.0, 4.7));
    makeBeachPath(group, PORT_LAYOUT.beachPath);
  }
  if (type === 'sand') {
    makeHut(group, 1.8, -2.2, 1.15, '#d99b54', '#e6c28b', groundY(1.8, -2.2) - 0.02);
    makeHut(group, -3.2, 3.0, 0.8, '#e38850', '#e6c28b', groundY(-3.2, 3.0) - 0.02);
  }
  for (const [px, pz, scale] of layout.rockPatches ?? []) makeBoulderStack(group, px, pz, scale, groundY(px, pz));
  if (type === 'port') {
    PORT_LAYOUT.rockPatches.forEach(([px, pz, scale], rockIndex) => makeRock(group, px, pz, scale, rockIndex, groundY(px, pz)));
  }

  // 灌木 / 花带：同岛各合并成 1 个 InstancedMesh（实例色做层次变化），避免每丛一个 mesh。
  const bushPlacements = [];
  const flowerPlacements = [];
  for (const [patchIndex, patch] of layout.shrubPatches.entries()) {
    for (let i = 0; i < patch.count; i += 1) {
      const angle = i * 2.25 + patchIndex * 1.1;
      const px = patch.x + Math.cos(angle) * (0.35 + (i % 2) * 0.42);
      const pz = patch.z + Math.sin(angle) * (0.28 + (i % 3) * 0.3);
      bushPlacements.push({ x: px, z: pz, scale: (patch.scale ?? 0.9) * (0.78 + (i % 3) * 0.14), seed: patchIndex * 5 + i });
      if (i === 1 || i === patch.count - 1) flowerPlacements.push({ x: px + 0.38, z: pz + 0.24, scale: 0.72, seed: i + patchIndex });
    }
  }
  addShrubs(group, bushPlacements, groundY);
  addFlowers(group, flowerPlacements, groundY);
  vegetation.shrubs += bushPlacements.length;
  vegetation.flowers += flowerPlacements.length;
  vegetation.shrubMeshes += bushPlacements.length ? 1 : 0;
  vegetation.flowerMeshes += flowerPlacements.length ? 1 : 0;

  group.traverse(object => { if (object.isMesh) object.userData.island = name; });
  applyIslandAtmosphere(group);
  world.add(group);
  obstacles.push({
    x,
    z,
    radius: getIslandCollisionRadius(radius),
    outline: createIslandOutline(radius * 0.96, seed, 48, outlineStyle),
  });
  return group;
}

function makeBeachPath(parent, points) {
  const left = [];
  const right = [];
  for (let i = 0; i < points.length; i += 1) {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];
    const dx = next[0] - prev[0];
    const dz = next[1] - prev[1];
    const length = Math.hypot(dx, dz) || 1;
    const offsetX = -dz / length * 0.36;
    const offsetZ = dx / length * 0.36;
    left.push([points[i][0] + offsetX, points[i][1] + offsetZ]);
    right.push([points[i][0] - offsetX, points[i][1] - offsetZ]);
  }
  const path = new THREE.Shape();
  path.moveTo(left[0][0], -left[0][1]);
  for (const [x, z] of left.slice(1)) path.lineTo(x, -z);
  for (const [x, z] of right.reverse()) path.lineTo(x, -z);
  path.closePath();
  const mesh = new THREE.Mesh(
    new THREE.ShapeGeometry(path),
    new THREE.MeshStandardMaterial({ color: '#d9c38f', roughness: 1, side: THREE.DoubleSide }),
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.065;
  mesh.receiveShadow = true;
  parent.add(mesh);
}

function makeRock(parent, x, z, s, seed = 0, baseY = 0.85) {
  const rock = new THREE.Mesh(
    new THREE.DodecahedronGeometry(s, 0),
    new THREE.MeshStandardMaterial({ color: COLORS.rock, roughness: 1, flatShading: true }),
  );
  rock.name = 'island-boulders';
  rock.position.set(x, baseY + s * 0.9, z);
  rock.scale.y = 1.1;
  rock.rotation.y = seed * 1.37 + x * 0.21 + z * 0.13;
  rock.castShadow = true;
  parent.add(rock);
}

// 备用棕榈树干：弯曲、带环状粗细变化与深浅环纹顶点色（不是单色直圆柱）。
let fallbackPalmTrunkGeometry = null;
function getFallbackPalmTrunkGeometry() {
  if (fallbackPalmTrunkGeometry) return fallbackPalmTrunkGeometry;
  const height = 2.5;
  const geometry = new THREE.CylinderGeometry(0.12, 0.24, height, 7, 6, false);
  const position = geometry.getAttribute('position');
  const colors = new Float32Array(position.count * 3);
  const shadeColor = new THREE.Color();
  for (let i = 0; i < position.count; i += 1) {
    const y = position.getY(i);
    const t = (y + height / 2) / height;
    const bulge = 1 + 0.12 * Math.sin(t * Math.PI * 7 + 0.4);
    const bend = 0.16 * Math.sin(Math.PI * t);
    position.setX(i, position.getX(i) * bulge + bend);
    position.setZ(i, position.getZ(i) * bulge);
    shadeColor.set(PALM_TRUNK_COLORS[Math.floor(t * 3.999) % PALM_TRUNK_COLORS.length]);
    const shade = 0.68 + 0.32 * Math.cos(t * Math.PI * 7);
    colors[i * 3] = shadeColor.r * shade;
    colors[i * 3 + 1] = shadeColor.g * shade;
    colors[i * 3 + 2] = shadeColor.b * shade;
  }
  geometry.translate(0, height / 2, 0);
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  fallbackPalmTrunkGeometry = geometry;
  return geometry;
}

function makePalm(parent, x, z, s, phase = 0, palmGroups, baseY = 0.14) {
  const group = new THREE.Group();
  group.position.set(x, baseY - 0.04, z);
  group.rotation.y = phase * 1.9 + x * 0.31 + z * 0.17;
  // 适度倾斜：不同棕榈朝向与倾角略有差异，避免一排直筒
  group.rotation.x = 0.09 * Math.cos(phase * 1.3 + z * 0.37);
  group.rotation.z = 0.12 * Math.sin(phase * 1.7 + x * 0.41);
  group.userData.baseTiltZ = group.rotation.z;
  const heightScale = 0.92 + 0.18 * ((Math.sin(phase * 2.7 + x * 0.37 + z * 0.23) + 1) / 2);
  group.scale.set(s, s * heightScale, s);
  group.userData.windPhase = phase;
  const trunk = new THREE.Mesh(getFallbackPalmTrunkGeometry(), MATERIAL.palmTrunk);
  trunk.name = 'PalmTrunk';
  trunk.userData.aboveWater = true;
  trunk.castShadow = true;
  group.add(trunk);

  const crown = new THREE.Group();
  crown.position.set(0.2, 2.48, 0);
  crown.userData.windPhase = phase;
  group.add(crown);
  const parts = [];
  parts.push(coloredPart(GEO.core, '#3b9f4e', { position: [0, .05, 0] }));
  for (let i = 0; i < 12; i += 1) {
    const angle = i * Math.PI * 2 / 12;
    parts.push(coloredPart(GEO.leaf, PALM_LEAF_COLORS[i % PALM_LEAF_COLORS.length], {
      position: [Math.sin(angle) * (1.02 + (i % 2) * .16), -.05 - (i % 3) * .045, Math.cos(angle) * (1.02 + (i % 2) * .16)],
      rotation: [.15 + (i % 3) * .055, angle, 0],
      scale: [.36 + (i % 3) * .04, .075, 1.18 + (i % 3) * .16],
    }));
  }
  for (let i = 0; i < 3; i += 1) {
    parts.push(coloredPart(GEO.nut, PALM_NUT_COLOR, { position: [Math.cos(i * 2.1) * .27, -.03, Math.sin(i * 2.1) * .27] }));
  }
  const crownMesh = new THREE.Mesh(mergedGeometry(parts), MATERIAL.palmCrown);
  crownMesh.name = 'PalmCrown';
  crownMesh.userData.aboveWater = true;
  crownMesh.castShadow = true;
  crown.add(crownMesh);
  group.userData.crown = crown;
  parent.add(group);
  palmGroups.push(group);
  return group;
}

function makeHut(parent, x, z, s = 1, roofColor = '#2f9d62', wallColor = '#c99a63', baseY = 0.16) {
  const hut = new THREE.Group();
  hut.position.set(x, baseY, z);
  hut.scale.setScalar(s);
  const walls = new THREE.Mesh(GEO.box, new THREE.MeshStandardMaterial({ color: wallColor, roughness: .9, flatShading: true }));
  walls.scale.set(1.45, .95, 1.3);
  walls.position.y = .5;
  walls.castShadow = true;
  hut.add(walls);
  const roof = new THREE.Mesh(new THREE.ConeGeometry(1.28, .76, 4), new THREE.MeshStandardMaterial({ color: roofColor, roughness: .85, flatShading: true }));
  roof.position.y = 1.34;
  roof.rotation.y = Math.PI / 4;
  roof.castShadow = true;
  hut.add(roof);
  const eave = new THREE.Mesh(GEO.box, new THREE.MeshStandardMaterial({ color: '#fff1c8', roughness: .88 }));
  eave.scale.set(2.02, .13, 1.88);
  eave.position.y = .96;
  eave.castShadow = true;
  hut.add(eave);
  const chimney = new THREE.Mesh(GEO.box, new THREE.MeshStandardMaterial({ color: '#b98162', roughness: 1 }));
  chimney.scale.set(.24, .48, .24);
  chimney.position.set(.55, 1.62, -.4);
  chimney.castShadow = true;
  hut.add(chimney);
  const door = new THREE.Mesh(GEO.box, new THREE.MeshStandardMaterial({ color: '#80573d', roughness: 1 }));
  door.scale.set(.34, .58, .05);
  door.position.set(0, .34, .67);
  hut.add(door);
  const porch = new THREE.Mesh(GEO.box, new THREE.MeshStandardMaterial({ color: '#a9764b', roughness: .95 }));
  porch.scale.set(1.6, .11, .5);
  porch.position.set(0, .1, .83);
  porch.receiveShadow = true;
  hut.add(porch);
  parent.add(hut);
  return hut;
}

function makeBench(parent, x, z, a = 0, baseY = 0.16) {
  const bench = new THREE.Group();
  bench.position.set(x, baseY, z);
  bench.rotation.y = a;
  const wood = new THREE.MeshStandardMaterial({ color: '#a87449', roughness: .95 });
  const seat = new THREE.Mesh(GEO.box, wood);
  seat.scale.set(1.45, .12, .42);
  seat.position.y = .42;
  seat.castShadow = true;
  bench.add(seat);
  const back = new THREE.Mesh(GEO.box, wood);
  back.scale.set(1.45, .36, .1);
  back.position.set(0, .67, -.2);
  back.castShadow = true;
  bench.add(back);
  for (const sx of [-.52, .52]) {
    const leg = new THREE.Mesh(GEO.box, wood);
    leg.scale.set(.1, .4, .36);
    leg.position.set(sx, .2, 0);
    bench.add(leg);
  }
  parent.add(bench);
  return bench;
}

// 同岛灌木合并为 1 个 InstancedMesh（顶点色明暗 + instanceColor 绿色层次），底端贴地。
function addShrubs(parent, placements, groundY) {
  if (!placements.length) return null;
  const mesh = new THREE.InstancedMesh(getBushClusterGeometry(), MATERIAL.shrub, placements.length);
  mesh.name = 'island-shrubs';
  mesh.userData.aboveWater = true;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  placements.forEach((item, index) => {
    dummy.position.set(item.x, groundY(item.x, item.z) - 0.03, item.z);
    dummy.rotation.set(0, item.seed * 1.7, 0);
    dummy.scale.setScalar(item.scale);
    dummy.updateMatrix();
    mesh.setMatrixAt(index, dummy.matrix);
    color.set(BUSH_COLORS[item.seed % BUSH_COLORS.length]);
    color.multiplyScalar(0.86 + 0.2 * ((Math.sin(item.seed * 2.3) + 1) / 2));
    mesh.setColorAt(index, color);
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  parent.add(mesh);
  return mesh;
}

// 同岛花带合并为 1 个 InstancedMesh（顶点色带花瓣色 + 花茎），底端贴地。
function addFlowers(parent, placements, groundY) {
  if (!placements.length) return null;
  const mesh = new THREE.InstancedMesh(getFlowerClusterGeometry(), MATERIAL.flower, placements.length);
  mesh.name = 'island-flowers';
  mesh.userData.aboveWater = true;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  const dummy = new THREE.Object3D();
  placements.forEach((item, index) => {
    dummy.position.set(item.x, groundY(item.x, item.z), item.z);
    dummy.rotation.set(0, item.seed * 1.3 + item.x * 0.4, 0);
    dummy.scale.setScalar(item.scale);
    dummy.updateMatrix();
    mesh.setMatrixAt(index, dummy.matrix);
  });
  mesh.instanceMatrix.needsUpdate = true;
  parent.add(mesh);
  return mesh;
}

// 礁石堆：三块石头合并成 1 个顶点色 mesh（1 draw call），底端埋入沙中。
function makeBoulderStack(parent, x, z, s = 1, baseY = 0.15) {
  const parts = [];
  for (let i = 0; i < 3; i += 1) {
    const geometry = new THREE.DodecahedronGeometry(.62 - i * .11, 0);
    parts.push(coloredPart(geometry, i === 0 ? '#8c7762' : '#a28a70', {
      position: [(i - 1) * .38, .46 + (i === 1 ? .55 : 0), (i % 2) * .25],
      rotation: [i * .4, i * 1.1, i * .25],
    }));
    geometry.dispose();
  }
  const mesh = new THREE.Mesh(mergedGeometry(parts), MATERIAL.boulder);
  mesh.name = 'island-boulders';
  mesh.position.set(x, baseY, z);
  mesh.scale.setScalar(s);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

export function makeDock(parent, x, z, a) {
  const dock = new THREE.Group();
  dock.name = 'island-dock';
  dock.position.set(x, 0, z);
  dock.rotation.y = a;
  const wood = new THREE.MeshStandardMaterial({ color: '#b37f4d', roughness: .92 });
  const postWood = new THREE.MeshStandardMaterial({ color: '#7e593c', roughness: 1 });
  for (let i = 0; i < 8; i += 1) {
    const plank = new THREE.Mesh(GEO.box, wood);
    plank.scale.set(1.55, .14, .94);
    plank.position.set(0, .47 + (i % 2) * .012, -3.64 + i * 1.04);
    plank.castShadow = true;
    dock.add(plank);
  }
  for (const px of [-.66, .66]) {
    for (const pz of [-3.4, -1.1, 1.2, 3.5]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(.085, .1, 1.35, 6), postWood);
      post.position.set(px, .1, pz);
      dock.add(post);
    }
  }
  parent.add(dock);
  return dock;
}

function makeRouteBuoy(world, definition, index) {
  const group = new THREE.Group();
  group.name = `harbor-route-buoy-${definition.id}`;
  group.position.set(definition.x, 0, definition.z);
  group.userData.floatPhase = index * 1.73;
  group.userData.routeId = definition.id;
  const body = new THREE.Mesh(
    new THREE.SphereGeometry(definition.radius, 9, 6),
    new THREE.MeshStandardMaterial({ color: definition.color, roughness: 0.62, metalness: 0.02 }),
  );
  body.scale.set(1, 0.58, 1);
  body.position.y = 0.18;
  body.castShadow = true;
  group.add(body);
  const collar = new THREE.Mesh(
    new THREE.CylinderGeometry(definition.radius * 0.45, definition.radius * 0.45, 0.1, 8),
    new THREE.MeshStandardMaterial({ color: '#fff3d2', roughness: 0.72 }),
  );
  collar.position.y = 0.31;
  group.add(collar);
  const beacon = new THREE.Mesh(
    new THREE.ConeGeometry(definition.radius * 0.42, 0.48, 5),
    new THREE.MeshStandardMaterial({ color: definition.color, roughness: 0.58 }),
  );
  beacon.position.y = 0.58;
  beacon.castShadow = true;
  group.add(beacon);
  world.add(group);
  return group;
}

// 远离可航区的圆盘外沿减少 6 个顶点，换取平坦海床的矩形接缝，底层仍为 72 三角。
function createSeabedBaseGeometry({ minX, maxX, minZ, maxZ }) {
  const rim = Array.from({ length: 66 }, (_, i) => {
    const angle = 2 * Math.PI * i / 66;
    return new THREE.Vector2(640 * Math.cos(angle), 640 * Math.sin(angle));
  });
  const inner = [new THREE.Vector2(minX, minZ), new THREE.Vector2(minX, maxZ),
    new THREE.Vector2(maxX, maxZ), new THREE.Vector2(maxX, minZ)];
  const indices = THREE.ShapeUtils.triangulateShape(rim, [inner]).flatMap(([a, b, c]) => [a, c, b]);
  const positions = rim.concat(inner).flatMap(({ x, y }) => [x, -3.62, y]);
  const first = positions.length / 3;
  positions.push(...inner.flatMap(({ x, y }) => [x, SEABED_DEPTH.deep, y]));
  indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const color = linearColor('#69ad9e');
  const colors = new Float32Array(positions.length);
  for (let i = 0; i < colors.length; i += 3) color.toArray(colors, i);
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geometry;
}

function makeBatchedSeabed(scene, world, islands) {
  const base = createSeabedBaseGeometry(islands.field);
  const transitions = createSeabedTransitions(islands);
  const geometry = mergedGeometry([base, ...transitions]);
  const fullIndex = geometry.index.array.slice();
  geometry.index.setUsage(THREE.DynamicDrawUsage);
  const baseCount = base.index.count;
  let offset = baseCount;
  const shelves = transitions.map(({ boundingBox, index }, i) => {
    const indices = fullIndex.subarray(offset, offset + index.count);
    offset += index.count;
    return { boundingBox, indices, name: islands[i].name };
  });
  // 共面的底层先画，随后平坡接缝以 LessEqual 保留原顶点法线。
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }));
  mesh.name = 'seabed-field';
  mesh.userData.seabedRole = 'batch';
  mesh.userData.baseTriangles = baseCount / 3;
  const visibleIslands = mesh.userData.visibleIslands = [];
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  world.add(mesh);

  const beforeRender = scene.onBeforeRender;
  const frustum = new THREE.Frustum();
  const projectionView = new THREE.Matrix4();
  const bounds = new THREE.Box3();
  let previousMask = (1 << shelves.length) - 1;
  visibleIslands.push(...shelves.map(({ name }) => name));
  geometry.setDrawRange(0, fullIndex.length);
  // r170 在更新相机和场景矩阵后、投影视锥裁剪前调用 Scene.onBeforeRender。
  scene.onBeforeRender = function (renderer, activeScene, camera, target) {
    beforeRender.call(this, renderer, activeScene, camera, target);
    frustum.setFromProjectionMatrix(projectionView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    let mask = 0;
    for (let i = 0; i < shelves.length; i += 1) {
      if (frustum.intersectsBox(bounds.copy(shelves[i].boundingBox).applyMatrix4(mesh.matrixWorld))) mask |= 1 << i;
    }
    if (mask === previousMask) return;
    previousMask = mask;
    // 底层索引固定。只有命中的岛片组合变化时，才改写并上传紧随其后的索引。
    let count = baseCount;
    visibleIslands.length = 0;
    for (let i = 0; i < shelves.length; i += 1) {
      if (!(mask & (1 << i))) continue;
      const { indices, name } = shelves[i];
      geometry.index.array.set(indices, count);
      count += indices.length;
      visibleIslands.push(name);
    }
    geometry.index.clearUpdateRanges();
    if (count > baseCount) {
      geometry.index.addUpdateRange(baseCount, count - baseCount);
      geometry.index.needsUpdate = true;
    }
    geometry.setDrawRange(0, count);
  };
}

// 海床：深水圆盘 + 74 块色斑只做 heightfield 之外的深水底色（都在 heightfield 之下，
// 圆盘 -3.62、色斑 -3.57~-3.60，不会与 heightfield 的 -3.50 最低点 z-fight），
// 浅水沙台由世界级 heightfield 承接。
function makeSeabed(scene, world, islands, optimized) {
  if (!optimized) {
    const geo = new THREE.CircleGeometry(640, 72).rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: '#69ad9e', roughness: 1, flatShading: true }));
    mesh.name = 'seabed-base';
    mesh.userData.seabedRole = 'base';
    mesh.position.y = -3.62;
    mesh.receiveShadow = true;
    world.add(mesh);
  }

  const sandColors = ['#74b2a0', '#66a99c', '#6daf9b', '#76b09e'];
  const patchParts = [];
  for (let i = 0; i < 74; i += 1) {
    const x = Math.sin(i * 12.989) * 78;
    const z = Math.cos(i * 7.233) * 78;
    const geometry = new THREE.CircleGeometry(1.2 + (i % 4) * 0.42, 12);
    const part = coloredPart(geometry, sandColors[i % sandColors.length], {
      position: [x, -3.57 - (i % 3) * 0.015, z],
      rotation: [-Math.PI / 2, 0, 0],
      scale: [2.1 + (i % 3) * 0.7, 0.72 + (i % 4) * 0.24, 1],
    });
    geometry.dispose();
    if (optimized) {
      part.computeBoundingBox();
      const { min, max } = part.boundingBox;
      const { minX, maxX, minZ, maxZ } = islands.field;
      // 内矩形的实心底层位于色斑上方，跨接缝的色斑仍保留。
      if (min.x >= minX && max.x <= maxX && min.z >= minZ && max.z <= maxZ) {
        part.dispose();
        continue;
      }
    }
    patchParts.push(part);
  }
  const patches = new THREE.Mesh(mergedGeometry(patchParts), MATERIAL.seabedPatch);
  patches.name = 'seabed-patches';
  patches.userData.seabedRole = 'patches';
  patches.receiveShadow = true;
  world.add(patches);

  if (optimized) {
    makeBatchedSeabed(scene, world, islands);
    return;
  }
  const field = new THREE.Mesh(
    createSeabedFieldGeometry(islands),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 }),
  );
  field.name = 'seabed-field';
  field.userData.seabedRole = 'field';
  field.receiveShadow = true;
  world.add(field);
}

export function createSceneWorld(scene, quality, map = CLASSIC_WORLD, { optimizeSeabed = false } = {}) {
  const { field = CLASSIC_WORLD.field, harborRoute = CLASSIC_WORLD.harborRoute } = map;
  const islands = islandsWithField(map.islands ?? CLASSIC_ISLANDS, field);
  const world = new THREE.Group();
  world.name = 'island-world';
  scene.add(world);
  const lights = addLights(scene, quality);
  const obstacles = [];
  const palmGroups = [];
  const vegetation = { shrubs: 0, flowers: 0, shrubMeshes: 0, flowerMeshes: 0 };
  const routeMarkers = harborRoute.buoys.map((buoy, index) => makeRouteBuoy(world, buoy, index));
  const navigationBlockers = [...routeMarkers];
  makeSeabed(scene, world, islands, optimizeSeabed && map === MAP_A);
  islands.forEach((island, index) => {
    const group = makeIsland(world, island, index, obstacles, palmGroups, vegetation, islands);
    // 自动航行只把真实岛屿（含建筑/栈桥）与浮标当遮挡；鱼群和粒子不参与点击命中。
    navigationBlockers.push(group);
  });
  const layouts = { port: PORT_LAYOUT, coral: ISLAND_LAYOUTS.coral, rock: ISLAND_LAYOUTS.rock, sand: ISLAND_LAYOUTS.sand };
  const reef = createReef(world, { islands, layouts, harborRoute });
  let palmMeshes = 0;
  for (const palm of palmGroups) palm.traverse(object => { if (object.isMesh) palmMeshes += 1; });
  let boulderMeshes = 0;
  world.traverse(object => { if (object.isMesh && object.name === 'island-boulders') boulderMeshes += 1; });
  vegetation.palmCount = palmGroups.length;
  vegetation.palmMeshes = palmMeshes;
  vegetation.shrubInstancedMeshes = vegetation.shrubMeshes;
  vegetation.flowerInstancedMeshes = vegetation.flowerMeshes;
  vegetation.boulderMeshes = boulderMeshes;
  vegetation.drawCalls = palmMeshes + vegetation.shrubMeshes + vegetation.flowerMeshes + boulderMeshes;
  return { world, islands, field, harborRoute, obstacles, navigationBlockers, palmGroups, routeMarkers, reef, vegetation, lights };
}
