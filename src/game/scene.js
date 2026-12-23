import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createIslandOutline, getIslandCollisionRadius, getIslandCoralPatches, HARBOR_ROUTE, ISLAND_LAYOUTS, PORT_LAYOUT } from './scene-art.js';
import { applyIslandAtmosphere, createReliefGeometry, createShoreGeometry } from './island-terrain.js';

export const ISLANDS = [
  { name: '主港岛', x: -22, z: 17, radius: 16, type: 'port', color: '#79c566', layout: PORT_LAYOUT },
  { name: '珊瑚环礁', x: 18, z: 17, radius: 12, type: 'coral', color: '#7bdc91' },
  { name: '岩脊岛', x: 21, z: -19, radius: 14, type: 'rock', color: '#8ebf91' },
  { name: '棕榈沙洲', x: -56, z: 14, radius: 12, type: 'sand', color: '#8edb83' },
];

const COLORS = {
  sand: new THREE.Color('#f6e8c3'),
  rock: new THREE.Color('#9b907f'),
  leaf: new THREE.Color('#3fa65a'),
  coral: new THREE.Color('#e978a8'),
};

const PALM_LEAF_COLORS = ['#2f9d50', '#3fb35a', '#57c466', '#79d278'];
const PALM_NUT_COLOR = '#8c6239';
const BUSH_COLORS = ['#5db560', '#7ac96a', '#4ea55b', '#8bd578'];
const FLOWER_COLORS = ['#fff3c4', '#ffd65c', '#ff9d7e'];
const CORAL_COLORS = [COLORS.coral, new THREE.Color('#ffcf73'), new THREE.Color('#d96fb1')];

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
  trunk: new THREE.MeshStandardMaterial({ color: '#b77b4b', roughness: 1, flatShading: true }),
  bush: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .9, flatShading: true }),
  flower: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .75, flatShading: true }),
  coral: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .8, flatShading: true }),
  seabedPatch: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true }),
};

export const SCENE_LIGHTING = Object.freeze({ key: 2.65, fill: 0.45, hemisphere: 1.25 });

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

function makeIslandSurface(radius, seed, y, color, segments = 48, style = 'natural') {
  const outline = createIslandOutline(radius, seed, segments, style);
  const shape = new THREE.Shape();
  shape.moveTo(outline[0].x, -outline[0].z);
  for (const point of outline.slice(1)) shape.lineTo(point.x, -point.z);
  shape.closePath();
  const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshStandardMaterial({ color, roughness: 1, flatShading: true }));
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = y;
  mesh.receiveShadow = true;
  return mesh;
}

function addLights(scene, quality) {
  scene.add(new THREE.HemisphereLight('#fff9e9', '#6c9c92', SCENE_LIGHTING.hemisphere));
  const sun = new THREE.DirectionalLight('#fff0d6', SCENE_LIGHTING.key);
  sun.position.set(-50, 70, 30);
  sun.castShadow = quality.shadows;
  sun.shadow.mapSize.set(quality.shadowMapSize, quality.shadowMapSize);
  sun.shadow.camera.left = -100;
  sun.shadow.camera.right = 100;
  sun.shadow.camera.top = 100;
  sun.shadow.camera.bottom = -100;
  sun.shadow.bias = -0.0003;
  sun.shadow.normalBias = 0.025;
  sun.shadow.radius = 3;
  scene.add(sun);
  const fill = new THREE.DirectionalLight('#b7e1e8', SCENE_LIGHTING.fill);
  fill.position.set(40, 25, -50);
  scene.add(fill);
}

function makeIsland(world, def, index, obstacles, palmGroups) {
  const { name, x, z, radius, type } = def;
  const group = new THREE.Group();
  group.position.set(x, 0, z);
  group.userData.name = name;
  group.userData.radius = radius;
  group.name = `${name}-island`;
  const seed = index + 3;
  const color = linearColor(def.color);

  const cliffShape = new THREE.Shape();
  const outlineStyle = type === 'port' ? 'port' : type;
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

  const land = makeIslandSurface(radius * 0.78, seed + 1, 0.14, color, 48, outlineStyle);
  land.castShadow = true;
  group.add(land);
  const meadowColor = type === 'rock' ? '#8ab88e' : type === 'coral' ? '#8ad27a' : '#96d57d';
  group.add(makeIslandSurface(radius * 0.56, seed + 2, 0.17, meadowColor, 48, outlineStyle));
  const shore = new THREE.Mesh(createShoreGeometry(radius, seed, outlineStyle, type), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, side: THREE.DoubleSide }));
  shore.name = 'shore-transition';
  shore.receiveShadow = true;
  group.add(shore);
  const reliefGeometry = createReliefGeometry(radius, seed, type);
  const relief = new THREE.Mesh(reliefGeometry, new THREE.MeshStandardMaterial({ color: reliefGeometry.userData.baseColor, vertexColors: true, roughness: 0.96, flatShading: true, side: THREE.DoubleSide }));
  relief.name = 'island-relief';
  relief.castShadow = true;
  relief.receiveShadow = true;
  group.add(relief);

  const layout = type === 'port' ? PORT_LAYOUT : ISLAND_LAYOUTS[type];
  if (type === 'port') {
    for (const [groveIndex, grove] of PORT_LAYOUT.palmGroves.entries()) {
      grove.palms.forEach(([px, pz, scale], indexInGrove) => makePalm(group, px, pz, scale, groveIndex * 3 + indexInGrove * 0.9, palmGroups));
    }
  } else {
    for (const [groveIndex, grove] of layout.palmGroves.entries()) {
      grove.palms.forEach(([px, pz, scale], indexInGrove) => makePalm(group, px, pz, scale, groveIndex * 3 + indexInGrove * 0.9, palmGroups));
    }
  }

  if (type === 'port') makeDock(group, PORT_LAYOUT.dock.x, PORT_LAYOUT.dock.z, PORT_LAYOUT.dock.angle);
  for (const [px, pz, scale] of getIslandCoralPatches(layout)) {
    makeCoral(group, px, pz, scale, type === 'port' ? -1.45 : type === 'sand' ? -1.35 : -1.5);
  }
  if (type === 'port') {
    for (const house of PORT_LAYOUT.houses) {
      const hut = makeHut(group, house.x, house.z, house.scale, house.roof, house.wall);
      hut.rotation.y = house.angle;
    }
    makeBench(group, 2.0, 4.7, 0.2);
    makeBeachPath(group, PORT_LAYOUT.beachPath);
  }
  if (type === 'sand') {
    makeHut(group, 1.8, -2.2, 1.15, '#d99b54', '#e6c28b');
    makeHut(group, -3.2, 3.0, 0.8, '#e38850', '#e6c28b');
  }
  for (const [px, pz, scale] of layout.rockPatches ?? []) makeBoulderStack(group, px, pz, scale);

  if (type === 'port') {
    for (const [patchIndex, patch] of PORT_LAYOUT.shrubPatches.entries()) {
      for (let i = 0; i < patch.count; i += 1) {
        const angle = i * 2.25 + patchIndex * 1.1;
        const px = patch.x + Math.cos(angle) * (0.35 + (i % 2) * 0.42);
        const pz = patch.z + Math.sin(angle) * (0.28 + (i % 3) * 0.3);
        makeBush(group, px, pz, patch.scale * (0.78 + (i % 3) * 0.14), patchIndex * 5 + i);
        if (i === 1 || i === patch.count - 1) makeFlowerPatch(group, px + 0.38, pz + 0.24, 0.72, i + patchIndex);
      }
    }
    PORT_LAYOUT.rockPatches.forEach(([px, pz, scale]) => makeRock(group, px, pz, scale));
  } else {
    for (const [patchIndex, patch] of layout.shrubPatches.entries()) {
      for (let i = 0; i < patch.count; i += 1) {
        const angle = i * 2.25 + patchIndex * 1.1;
        const px = patch.x + Math.cos(angle) * (0.35 + (i % 2) * 0.42);
        const pz = patch.z + Math.sin(angle) * (0.28 + (i % 3) * 0.3);
        makeBush(group, px, pz, (patch.scale ?? 0.9) * (0.78 + (i % 3) * 0.14), patchIndex * 5 + i);
        if (i === 1 || i === patch.count - 1) makeFlowerPatch(group, px + 0.38, pz + 0.24, 0.72, i + patchIndex);
      }
    }
  }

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

function makeRock(parent, x, z, s, seed = 0) {
  const rock = new THREE.Mesh(
    new THREE.DodecahedronGeometry(s, 0),
    new THREE.MeshStandardMaterial({ color: COLORS.rock, roughness: 1, flatShading: true }),
  );
  rock.position.set(x, 0.85, z);
  rock.scale.y = 1.1;
  rock.rotation.y = seed * 1.37 + x * 0.21 + z * 0.13;
  rock.castShadow = true;
  parent.add(rock);
}

function makeCoral(parent, x, z, s = 1, baseY = -0.12) {
  const parts = [];
  for (let i = 0; i < 3; i += 1) {
    const geometry = new THREE.ConeGeometry(0.28 + i * 0.05, 1.05 + ((i * 7) % 3) * 0.24, 5);
    parts.push(coloredPart(geometry, CORAL_COLORS[i], {
      position: [(i - 1) * 0.3, 0.55, (i % 2) * 0.24],
      rotation: [0, 0, (i - 1) * 0.18],
    }));
    geometry.dispose();
  }
  const group = new THREE.Group();
  group.position.set(x, baseY, z);
  group.scale.setScalar(s);
  const mesh = new THREE.Mesh(mergedGeometry(parts), MATERIAL.coral);
  group.add(mesh);
  parent.add(group);
  return group;
}

function makePalm(parent, x, z, s, phase = 0, palmGroups) {
  const group = new THREE.Group();
  group.position.set(x, 0.25, z);
  group.scale.setScalar(s);
  group.userData.windPhase = phase;
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.23, 2.5, 7), MATERIAL.trunk);
  trunk.position.y = 1.25;
  trunk.rotation.z = 0.08;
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
  crownMesh.castShadow = true;
  crown.add(crownMesh);
  group.userData.crown = crown;
  parent.add(group);
  palmGroups.push(group);
  return group;
}

function makeHut(parent, x, z, s = 1, roofColor = '#2f9d62', wallColor = '#c99a63') {
  const hut = new THREE.Group();
  hut.position.set(x, 0.16, z);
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

function makeBench(parent, x, z, a = 0) {
  const bench = new THREE.Group();
  bench.position.set(x, .16, z);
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

function makeBush(parent, x, z, s = 1, seed = 0) {
  const parts = [];
  for (let i = 0; i < 3; i += 1) {
    parts.push(coloredPart(GEO.bush, BUSH_COLORS[(seed + i) % BUSH_COLORS.length], {
      position: [(i - 1) * .38, i === 1 ? .2 : 0, (i % 2) * .24],
      rotation: [0, i * 1.3, 0],
      scale: [.56, .42, .52],
    }));
  }
  const bush = new THREE.Group();
  bush.position.set(x, .18, z);
  bush.scale.setScalar(s);
  const mesh = new THREE.Mesh(mergedGeometry(parts), MATERIAL.bush);
  mesh.castShadow = true;
  bush.add(mesh);
  parent.add(bush);
  return bush;
}

function makeFlowerPatch(parent, x, z, s = 1, seed = 0) {
  const parts = [];
  for (let i = 0; i < 5; i += 1) {
    parts.push(coloredPart(GEO.flower, FLOWER_COLORS[(seed + i) % FLOWER_COLORS.length], {
      position: [Math.cos(i * 1.7 + seed) * .3, 0, Math.sin(i * 1.7 + seed) * .3],
    }));
  }
  const flowers = new THREE.Group();
  flowers.position.set(x, .34, z);
  flowers.scale.setScalar(s);
  flowers.add(new THREE.Mesh(mergedGeometry(parts), MATERIAL.flower));
  parent.add(flowers);
  return flowers;
}

function makeBoulderStack(parent, x, z, s = 1) {
  const group = new THREE.Group();
  group.position.set(x, 0.15, z);
  group.scale.setScalar(s);
  for (let i = 0; i < 3; i += 1) {
    const rock = new THREE.Mesh(
      new THREE.DodecahedronGeometry(.62 - i * .11, 0),
      new THREE.MeshStandardMaterial({ color: i === 0 ? '#8c7762' : '#a28a70', roughness: 1, flatShading: true }),
    );
    rock.position.set((i - 1) * .38, .46 + (i === 1 ? .55 : 0), (i % 2) * .25);
    rock.rotation.set(i * .4, i * 1.1, i * .25);
    rock.castShadow = true;
    group.add(rock);
  }
  parent.add(group);
  return group;
}

function makeDock(parent, x, z, a) {
  const dock = new THREE.Group();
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

function makeSeabed(world, seaGrass) {
  const geo = new THREE.CircleGeometry(142, 72);
  geo.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: '#69ad9e', roughness: 1, flatShading: true }));
  mesh.position.y = -3.6;
  mesh.receiveShadow = true;
  world.add(mesh);

  const sandColors = ['#c8d6a4', '#86c6aa', '#75bd9d', '#d8d1a2'];
  const patchParts = [];
  for (let i = 0; i < 74; i += 1) {
    const x = Math.sin(i * 12.989) * 78;
    const z = Math.cos(i * 7.233) * 78;
    const geometry = new THREE.CircleGeometry(1.2 + (i % 4) * 0.42, 12);
    patchParts.push(coloredPart(geometry, sandColors[i % sandColors.length], {
      position: [x, -3.55 - (i % 3) * 0.018, z],
      rotation: [-Math.PI / 2, 0, 0],
      scale: [2.1 + (i % 3) * 0.7, 0.72 + (i % 4) * 0.24, 1],
    }));
    geometry.dispose();
  }
  const patches = new THREE.Mesh(mergedGeometry(patchParts), MATERIAL.seabedPatch);
  patches.receiveShadow = true;
  world.add(patches);

  for (const island of ISLANDS) {
    const layout = island.type === 'port' ? PORT_LAYOUT : ISLAND_LAYOUTS[island.type];
    for (const [index, [localX, localZ]] of layout.seaGrassPatches.entries()) {
      const grass = new THREE.Mesh(
        new THREE.ConeGeometry(0.13, 0.62 + (index % 3) * 0.16, 4),
        new THREE.MeshStandardMaterial({ color: index % 2 ? '#3eb399' : '#6dd59b', flatShading: true, roughness: 0.85 }),
      );
      grass.position.set(island.x + localX, -0.58, island.z + localZ);
      grass.scale.x = 0.6;
      grass.rotation.z = Math.sin(index * 1.4) * 0.35;
      grass.userData.sway = index * 0.6 + island.x;
      world.add(grass);
      seaGrass.push(grass);
    }
  }
}

export function createSceneWorld(scene, quality) {
  const world = new THREE.Group();
  world.name = 'island-world';
  scene.add(world);
  addLights(scene, quality);
  const obstacles = [];
  const palmGroups = [];
  const seaGrass = [];
  const routeMarkers = HARBOR_ROUTE.buoys.map((buoy, index) => makeRouteBuoy(world, buoy, index));
  makeSeabed(world, seaGrass);
  ISLANDS.forEach((island, index) => makeIsland(world, island, index, obstacles, palmGroups));
  return { world, islands: ISLANDS, obstacles, palmGroups, seaGrass, routeMarkers };
}
