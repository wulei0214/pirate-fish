import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { bindControls, isNavigableWaterAt, pickWaterTarget } from '../src/game/controls.js';
import { ISLANDS, createSceneWorld } from '../src/game/scene.js';

function cameraAboveOrigin() {
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
  camera.position.set(0, 12, 0);
  camera.up.set(0, 0, -1);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  return camera;
}

function waterPlane(size = 30) {
  const ocean = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial());
  ocean.rotation.x = -Math.PI / 2;
  ocean.updateMatrixWorld(true);
  return ocean;
}

function pick({ ocean = waterPlane(), blockers = [], isNavigable = () => true } = {}) {
  return pickWaterTarget({
    raycaster: new THREE.Raycaster(),
    camera: cameraAboveOrigin(),
    pointer: new THREE.Vector2(0, 0),
    ocean,
    blockers,
    isNavigable,
  });
}

test('an open-water ray creates a target at the actual ocean intersection', () => {
  const result = pick();
  assert.equal(result.status, 'water');
  assert.ok(Math.abs(result.point.x) < 1e-9);
  assert.ok(Math.abs(result.point.z) < 1e-9);
});

test('land, buildings, a dock or a buoy in front of the ocean never create a target', () => {
  for (const name of ['island', 'building', 'dock', 'buoy']) {
    const blocker = new THREE.Mesh(new THREE.BoxGeometry(2, 1, 2), new THREE.MeshBasicMaterial());
    blocker.name = name;
    blocker.position.y = 0.5;
    blocker.updateMatrixWorld(true);
    assert.equal(pick({ blockers: [blocker] }).status, 'blocked', `${name} must occlude the water hit`);
  }
});

test('a visible ocean intersection is rejected when the local water is too shallow', () => {
  const result = pick({ isNavigable: () => false });
  assert.equal(result.status, 'invalid');
});

test('all four island interiors and dry shore are invalid while open water remains navigable', () => {
  for (const island of ISLANDS) {
    assert.equal(isNavigableWaterAt(island.x, island.z, ISLANDS), false, `${island.name} centre is land`);
  }
  // 主港岛正东方的 dry beach / shallow rim；同一射线若只打水面会错误接受这些点。
  assert.equal(isNavigableWaterAt(-11, 17, ISLANDS), false);
  assert.equal(isNavigableWaterAt(-8.5, 17, ISLANDS), true, 'the outer shelf has enough water');
  assert.equal(isNavigableWaterAt(0, 40, ISLANDS), true, 'open sea remains available');
});

function controlsHarness({ ocean, blockers, isNavigable }) {
  const listeners = new Map();
  const previous = { add: globalThis.addEventListener, remove: globalThis.removeEventListener, document: globalThis.document };
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};
  globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };
  const canvas = {
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
  };
  return {
    canvas,
    click() { for (const fn of listeners.get('pointerdown') ?? []) fn({ clientX: 50, clientY: 50 }); },
    restore() {
      if (previous.add === undefined) delete globalThis.addEventListener; else globalThis.addEventListener = previous.add;
      if (previous.remove === undefined) delete globalThis.removeEventListener; else globalThis.removeEventListener = previous.remove;
      if (previous.document === undefined) delete globalThis.document; else globalThis.document = previous.document;
    },
  };
}

test('rapid valid and invalid clicks deterministically set or clear the previous auto target', () => {
  const ocean = waterPlane();
  const blocker = new THREE.Mesh(new THREE.BoxGeometry(2, 1, 2), new THREE.MeshBasicMaterial());
  blocker.position.y = 0.5;
  blocker.updateMatrixWorld(true);
  const harness = controlsHarness({ ocean, blockers: [blocker], isNavigable: () => true });
  const targets = [];
  let cleared = 0;
  const controls = bindControls({
    canvas: harness.canvas,
    camera: cameraAboveOrigin(),
    keys: new Set(),
    getOcean: () => ocean,
    getNavigationBlockers: () => [blocker],
    isNavigable: () => true,
    onTarget: point => targets.push(point),
    onClearTarget: () => { cleared += 1; },
    onZoom: () => {},
    onReset: () => {},
  });
  try {
    blocker.position.x = 3;
    blocker.updateMatrixWorld(true);
    harness.click();
    assert.equal(targets.length, 1, 'open water sets a target');
    blocker.position.x = 0;
    blocker.updateMatrixWorld(true);
    harness.click();
    assert.equal(cleared, 1, 'a blocked click clears the previous target');
    blocker.position.x = 3;
    blocker.updateMatrixWorld(true);
    harness.click();
    assert.equal(targets.length, 2, 'a later valid click still works');
    blocker.position.x = 0;
    blocker.updateMatrixWorld(true);
    harness.click();
    harness.click();
    assert.equal(cleared, 3, 'repeated invalid clicks are safe and deterministic');
    assert.equal(targets.length, 2, 'invalid clicks never add a target');
  } finally {
    controls.dispose();
    harness.restore();
  }
});

test('a click with no ocean hit (ray miss / sky) also clears the previous auto target', () => {
  const harness = controlsHarness({ ocean: null, blockers: [], isNavigable: () => true });
  const targets = [];
  let cleared = 0;
  const controls = bindControls({
    canvas: harness.canvas,
    camera: cameraAboveOrigin(),
    keys: new Set(),
    getOcean: () => null,
    onTarget: point => targets.push(point),
    onClearTarget: () => { cleared += 1; },
    onZoom: () => {},
    onReset: () => {},
  });
  try {
    harness.click();
    assert.equal(cleared, 1);
    assert.equal(targets.length, 0);
  } finally {
    controls.dispose();
    harness.restore();
  }
});

test('real scene geometry blocks island, dock and buoy clicks while open water still targets', () => {
  const scene = new THREE.Scene();
  const { navigationBlockers } = createSceneWorld(scene, { shadows: false, shadowMapSize: 512, name: 'high' });
  const ocean = waterPlane(400);
  scene.add(ocean);
  scene.updateMatrixWorld(true);
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 500);
  camera.up.set(0, 0, -1);
  const raycaster = new THREE.Raycaster();
  function pickAt(label, x, z) {
    camera.position.set(x, 30, z);
    camera.lookAt(x, 0, z);
    camera.updateMatrixWorld(true);
    const result = pickWaterTarget({
      raycaster,
      camera,
      pointer: new THREE.Vector2(0, 0),
      ocean,
      blockers: navigationBlockers,
      isNavigable: (px, pz) => isNavigableWaterAt(px, pz, ISLANDS),
    });
    return { label, result };
  }
  for (const island of ISLANDS) {
    const { label, result } = pickAt(island.name, island.x, island.z);
    assert.equal(result.status, 'blocked', `${label} interior must occlude the water surface`);
  }
  assert.equal(pickAt('shore shallow', -11, 17).result.status, 'blocked', 'island shore geometry blocks the click');
  assert.equal(pickAt('dock plank', -9.12, 17.1).result.status, 'blocked', 'dock plank blocks the click');
  assert.equal(pickAt('buoy', -4.0, 10.5).result.status, 'blocked', 'buoy geometry blocks the click');
  const open = pickAt('open sea', 0, 40).result;
  assert.equal(open.status, 'water');
  assert.ok(Math.abs(open.point.x - 0) < 1e-6 && Math.abs(open.point.z - 40) < 1e-6);
});

test('main.js passes real navigation blockers, terrain depth and buoy collision into the runtime', () => {
  const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(source, /getNavigationBlockers: \(\) => navigationBlockers,/);
  assert.match(source, /isNavigable: \(x, z\) => isNavigableWaterAt\(x, z, islands\),/);
  assert.match(source, /const buoys = HARBOR_ROUTE\.buoys\.map\(buoy => \(\{ x: buoy\.x, z: buoy\.z, radius: buoy\.radius \}\)\);/);
  assert.match(source, /const getWaterDepthAt = \(x, z\) => -groundHeightAt\(x, z, islands\);/);
  assert.match(source, /getPhysicsState: \(\) => \{/);
  assert.match(source, /projectWorldToScreen: \(x, y, z\) => \{/);
});
