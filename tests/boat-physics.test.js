import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  BOAT_BEAM,
  BOAT_DRAFT,
  BOAT_HULL_OFFSETS,
  BOAT_HULL_RADIUS,
  BOAT_KEEL_CLEARANCE,
  BOAT_LENGTH,
  BOAT_SAFE_DEPTH,
  BOAT_SHALLOW_DEPTH,
  createBoatState,
  hullMinWaterDepth,
  stepBoat,
} from '../src/game/boat.js';
import { BOAT_VISUAL_SCALE } from '../src/game/boat-model.js';
import { HARBOR_ROUTE } from '../src/game/scene-art.js';

const buoys = HARBOR_ROUTE.buoys.map(buoy => ({ ...buoy }));

function hullPoints(state) {
  return BOAT_HULL_OFFSETS.map(offset => ({
    x: state.x + Math.sin(state.heading) * offset,
    z: state.z + Math.cos(state.heading) * offset,
  }));
}

function hullMinDepth(state, getWaterDepth) {
  return Math.min(...hullPoints(state).map(point => getWaterDepth(point.x, point.z)));
}

test('boat physical constants are derived from the real scaled motorboat GLB', async () => {
  const raw = readFileSync(new URL('../public/models/boat/motorboat.glb', import.meta.url));
  const arrayBuffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  const gltf = await new GLTFLoader().parseAsync(arrayBuffer, '');
  gltf.scene.scale.setScalar(BOAT_VISUAL_SCALE);
  gltf.scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(gltf.scene);
  const size = box.getSize(new THREE.Vector3());
  assert.ok(Math.abs(BOAT_BEAM - size.x) < 0.001, `beam ${BOAT_BEAM} vs GLB ${size.x}`);
  assert.ok(Math.abs(BOAT_LENGTH - size.z) < 0.001, `length ${BOAT_LENGTH} vs GLB ${size.z}`);
  // 运行时 y 基点 0.06 ± 0.045；最低船体在模型局部 y=-0.2944。
  const derivedDraft = -box.min.y - (0.06 - 0.045);
  assert.ok(BOAT_DRAFT >= derivedDraft - 1e-6, 'draft must cover the worst-case model bottom');
  assert.ok(BOAT_KEEL_CLEARANCE >= 0.1, 'keel clearance is a positive safety margin');
  assert.ok(Math.abs(BOAT_SAFE_DEPTH - (BOAT_DRAFT + BOAT_KEEL_CLEARANCE)) < 1e-9);
  assert.ok(Math.abs(BOAT_SHALLOW_DEPTH - (BOAT_SAFE_DEPTH + BOAT_BEAM / 2)) < 1e-9);
});

test('shallow water reduces cruise speed while deep water keeps the existing maximum', () => {
  const deep = createBoatState({ x: 0, z: 0, heading: Math.PI / 2 });
  const shallow = createBoatState({ x: 0, z: 0, heading: Math.PI / 2 });
  const depthAt = (x, z) => (x > 1 ? 2 : 2); // deep control
  const shallowDepthAt = (x, z) => (x < 0.5 ? 2 : 1.0);
  for (let i = 0; i < 900; i += 1) {
    stepBoat(deep, { throttle: 1, steer: 0, dt: 1 / 60 }, { obstacles: [], getWaterDepth: depthAt });
    stepBoat(shallow, { throttle: 1, steer: 0, dt: 1 / 60 }, { obstacles: [], getWaterDepth: shallowDepthAt });
  }
  assert.ok(deep.speed > 4.49, `deep water speed ${deep.speed}`);
  assert.ok(shallow.speed < deep.speed * 0.85, `shallow speed ${shallow.speed} should be lower than ${deep.speed}`);
  assert.ok(shallow.speed > 0.5, 'shallow water slows the boat instead of freezing it at 1.0 depth');
});

test('a boat cannot drive its hull into water shallower than its safe depth', () => {
  const state = createBoatState({ x: 0, z: 0, heading: Math.PI / 2 });
  const getWaterDepth = (x, z) => 2 - x * 0.5;
  for (let i = 0; i < 900; i += 1) {
    stepBoat(state, { throttle: 1, steer: 0, dt: 1 / 60 }, { obstacles: [], getWaterDepth });
    assert.ok(hullMinDepth(state, getWaterDepth) >= BOAT_SAFE_DEPTH - 1e-6,
      `hull entered unsafe water at step ${i}: depth ${hullMinDepth(state, getWaterDepth)}`);
  }
  assert.ok(state.x > 0.3, 'boat should still move through deeper water before grounding');
  assert.ok(state.x < 3.2, 'boat must stop before the shallow boundary');
  assert.ok(state.speed < 0.4, `grounded boat should stop, speed ${state.speed}`);
  for (let i = 0; i < 180; i += 1) stepBoat(state, { throttle: 1, steer: 0, dt: 1 / 60 }, { obstacles: [], getWaterDepth });
  assert.ok(state.x < 3.2 && hullMinDepth(state, getWaterDepth) >= BOAT_SAFE_DEPTH - 1e-6, 'grounding stays stable');
});

test('buoys block the hull using real buoy radii instead of the island collision margin', () => {
  const buoy = { x: 0, z: 0, radius: 0.48 };
  const state = createBoatState({ x: -10, z: 0, heading: Math.PI / 2 });
  for (let i = 0; i < 600; i += 1) {
    stepBoat(state, { throttle: 1, steer: 0, dt: 1 / 60 }, { obstacles: [], buoys: [buoy] });
  }
  for (const point of hullPoints(state)) {
    const gap = Math.hypot(point.x - buoy.x, point.z - buoy.z) - (buoy.radius + BOAT_HULL_RADIUS);
    assert.ok(gap >= -0.02, `hull segment passed through buoy, gap ${gap}`);
  }
  assert.ok(state.x < -1.4, 'head-on buoy collision prevents passing through');
});

test('a boat can pass through open water beside the harbor buoy line without the buoys becoming a wall', () => {
  const state = createBoatState({ x: 6.2, z: 16, heading: Math.PI });
  let minSpeedAfterStart = Infinity;
  for (let i = 0; i < 720; i += 1) {
    stepBoat(state, { throttle: 1, steer: 0, dt: 1 / 60 }, { obstacles: [], buoys });
    if (i > 120) minSpeedAfterStart = Math.min(minSpeedAfterStart, state.speed);
  }
  assert.ok(state.z < 6, `boat should get past the buoy line, z=${state.z}`);
  assert.ok(state.speed > 3.5, `open-water passage should not be blocked, speed ${state.speed}`);
  assert.ok(minSpeedAfterStart > 3.4, `passage was obstructed, min speed ${minSpeedAfterStart}`);
});

test('buoys do not reuse the large island collision margin and can be circled at normal spacing', () => {
  const state = createBoatState({ x: 5.6, z: 0, heading: Math.PI / 2 });
  for (let i = 0; i < 600; i += 1) {
    stepBoat(state, { throttle: 1, steer: 0, dt: 1 / 60 }, { obstacles: [], buoys });
  }
  assert.ok(state.x > 9, `boat should pass the nearest buoy at 1.4u clearance, x=${state.x}`);
});

test('turning near a shallow boundary cannot sweep the hull into unsafe water', () => {
  const getWaterDepth = (x, z) => 2 - Math.max(0, x - 0.4) * 2;
  const state = createBoatState({ x: 0, z: 0, heading: 0 });
  for (let i = 0; i < 120; i += 1) {
    stepBoat(state, { moveX: 1, moveZ: 0, dt: 1 / 60 }, { obstacles: [], getWaterDepth });
    const depth = hullMinWaterDepth(state.x, state.z, state.heading, getWaterDepth);
    assert.ok(depth >= BOAT_SAFE_DEPTH - 1e-6, `turn swept the hull into shallow water at step ${i}: depth ${depth}, heading ${state.heading}`);
  }
  assert.ok(state.heading < 1.2, `heading should be constrained by the shallow boundary, got ${state.heading}`);
});
