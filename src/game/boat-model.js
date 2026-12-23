import * as THREE from 'three';
import { WAKE_LIFETIME, WAKE_MAX_POINTS } from './boat-feedback.js';

export const BOAT_MODEL_PATH = '/models/boat/motorboat.glb';
export const BOAT_VISUAL_SCALE = 0.92;
const WAKE_VERTEX_CAPACITY = WAKE_MAX_POINTS * 2;

function makeFallbackBoat() {
  const fallback = new THREE.Group();
  const hull = new THREE.Mesh(new THREE.BoxGeometry(1.7, .6, 4.8), new THREE.MeshStandardMaterial({ color: '#c89762', roughness: .85, flatShading: true }));
  hull.position.y = .05;
  fallback.add(hull);
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.1, .65, 1.5), new THREE.MeshStandardMaterial({ color: '#efd9aa', roughness: .85, flatShading: true }));
  cabin.position.y = .68;
  cabin.position.z = -.1;
  fallback.add(cabin);
  fallback.name = 'fallback-wooden-boat';
  return fallback;
}

export async function loadBoatVisual(world) {
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
  const loader = new GLTFLoader();
  let model;
  let source = 'glb';
  try {
    const gltf = await loader.loadAsync(BOAT_MODEL_PATH);
    model = gltf.scene;
    model.name = 'motorboat-glb';
    model.scale.setScalar(BOAT_VISUAL_SCALE);
    model.traverse(object => {
      if (object.isMesh) {
        object.castShadow = true;
        object.receiveShadow = true;
      }
    });
  } catch (error) {
    console.warn('GLB boat failed to load, using fallback', error);
    model = makeFallbackBoat();
    source = 'fallback';
  }

  const group = new THREE.Group();
  group.name = 'player-motorboat';
  group.userData.modelSource = source;
  group.add(model);

  const wakeMaterial = new THREE.MeshBasicMaterial({ color: '#f4fff8', transparent: true, opacity: .12, depthWrite: false });
  const wake = new THREE.Mesh(new THREE.CircleGeometry(.82, 24), wakeMaterial);
  wake.rotation.x = -Math.PI / 2;
  wake.scale.set(.85, 1.55, 1);
  wake.position.set(0, .025, -2.95);
  wake.renderOrder = 2;
  group.add(wake);
  group.userData.wake = wake;

  const foamA = new THREE.Mesh(new THREE.BoxGeometry(.1, .03, 1.75), new THREE.MeshBasicMaterial({ color: '#f4fff8', transparent: true, opacity: .08, depthWrite: false }));
  foamA.position.set(.52, .03, -3.45);
  foamA.rotation.y = -0.13;
  foamA.renderOrder = 2;
  group.add(foamA);
  const foamB = foamA.clone();
  foamB.position.x = -.52;
  foamB.rotation.y = 0.13;
  group.add(foamB);
  group.userData.wakeFoam = [foamA, foamB];
  const wakeGeometry = new THREE.BufferGeometry();
  wakeGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(WAKE_VERTEX_CAPACITY * 3), 3));
  wakeGeometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(WAKE_VERTEX_CAPACITY * 3), 3));
  const indices = [];
  for (let i = 0; i < WAKE_MAX_POINTS - 1; i += 1) {
    const left = i * 2;
    indices.push(left, left + 1, left + 2, left + 1, left + 3, left + 2);
  }
  wakeGeometry.setIndex(indices);
  wakeGeometry.setDrawRange(0, 0);
  const wakeTrail = new THREE.Mesh(wakeGeometry, new THREE.MeshBasicMaterial({
    color: '#b7fbf4', vertexColors: true, transparent: true, opacity: .42,
    depthWrite: false, side: THREE.DoubleSide,
  }));
  wakeTrail.name = 'boat-world-wake';
  wakeTrail.renderOrder = 2;
  world.add(wakeTrail);
  group.userData.wakeTrail = wakeTrail;
  return group;
}

export function updateBoatWake(boatGroup, speed) {
  const ratio = Math.min(Math.abs(speed) / 9, 1);
  boatGroup.userData.wake.scale.set(.82 + ratio * .55, 1.42 + ratio * 1.45, 1);
  boatGroup.userData.wake.material.opacity = .02 + ratio * .07;
  for (const foam of boatGroup.userData.wakeFoam) {
    foam.scale.z = .65 + ratio * .9;
    foam.material.opacity = .015 + ratio * .05;
  }
}

export function updateBoatWakeTrail(mesh, points, now) {
  const positions = mesh.geometry.attributes.position.array;
  const colors = mesh.geometry.attributes.color.array;
  for (let i = 0; i < points.length; i += 1) {
    const previous = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];
    const dx = next.x - previous.x;
    const dz = next.z - previous.z;
    const length = Math.hypot(dx, dz) || 1;
    const age = Math.max(0, 1 - (now - points[i].time) / WAKE_LIFETIME);
    const width = .055 + age * .09;
    const offsetX = dz / length * width;
    const offsetZ = -dx / length * width;
    const vertex = i * 2;
    positions[vertex * 3] = points[i].x + offsetX;
    positions[vertex * 3 + 1] = .035;
    positions[vertex * 3 + 2] = points[i].z + offsetZ;
    positions[(vertex + 1) * 3] = points[i].x - offsetX;
    positions[(vertex + 1) * 3 + 1] = .035;
    positions[(vertex + 1) * 3 + 2] = points[i].z - offsetZ;
    const intensity = age * age;
    for (let side = 0; side < 2; side += 1) {
      const colorIndex = (vertex + side) * 3;
      colors[colorIndex] = .68 * intensity;
      colors[colorIndex + 1] = .98 * intensity;
      colors[colorIndex + 2] = .96 * intensity;
    }
  }
  mesh.geometry.attributes.position.needsUpdate = true;
  mesh.geometry.attributes.color.needsUpdate = true;
  mesh.geometry.setDrawRange(0, Math.max(0, points.length - 1) * 6);
  mesh.geometry.computeBoundingSphere();
}
