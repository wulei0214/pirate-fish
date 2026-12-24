import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  createFish,
  stepFish,
  fishReactionDelay,
  fishHoldDuration,
  fishRegroupDuration,
} from './boids.js';

export const FISH_SCHOOL_CENTERS = [[-39, 32], [-4, 11], [5, 8], [10, -7], [-14, -11], [36, 7]];
const FISH_NAMES = ['reef-blue', 'sun-yellow', 'coral-pink', 'deep-indigo', 'mint-stripe', 'ember-orange'];
const FALLBACK_COLORS = [0x2088c9, 0xf2ad2f, 0xec587b, 0x283780, 0x28b78f, 0xef5d2c];
const instanceDummy = new THREE.Object3D();

// getState().fish 的统计口径：保留旧字段，新增 pending（警觉错峰中）。
export function summarizeFishStats(units) {
  let animated = 0;
  let instanced = 0;
  let fleeing = 0;
  let recovering = 0;
  let pending = 0;
  let clipCount = 0;
  for (const fish of units) {
    if (fish.object) animated += 1;
    if (fish.instance) instanced += 1;
    if (fish.state === 'flee') fleeing += 1;
    if (fish.state === 'recover' || fish.state === 'regroup') recovering += 1;
    if (fish.state === 'alert') pending += 1;
    if (fish.mixer) clipCount += 1;
  }
  return { total: units.length, animated, instanced, fleeing, recovering, pending, clipCount };
}

function makeFallbackFish(color, scale = 1) {
  const group = new THREE.Group();
  const body = new THREE.Mesh(new THREE.SphereGeometry(.42, 8, 5), new THREE.MeshStandardMaterial({ color, flatShading: true }));
  body.scale.set(.62, .65, 1.65);
  group.add(body);
  const tail = new THREE.Mesh(new THREE.ConeGeometry(.28, .7, 3), new THREE.MeshStandardMaterial({ color, flatShading: true }));
  tail.rotation.x = -Math.PI / 2;
  tail.position.z = -.66;
  group.add(tail);
  group.scale.setScalar(scale);
  return group;
}

async function loadFishPrototypes() {
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
  const loader = new GLTFLoader();
  return Promise.all(FISH_NAMES.map(name => new Promise(resolve => {
    loader.load(`/models/fish/${name}.glb`, gltf => resolve({ name, scene: gltf.scene, clips: gltf.animations }), undefined, () => resolve(null));
  })));
}

function makeInstancedGeometry(source) {
  if (!source) return null;
  source.scene.updateMatrixWorld(true);
  const parts = [];
  source.scene.traverse(object => {
    if (!object.isMesh) return;
    const geometry = object.geometry.clone();
    geometry.applyMatrix4(object.matrixWorld);
    if (geometry.index) {
      const nonIndexed = geometry.toNonIndexed();
      geometry.dispose();
      parts.push(nonIndexed);
    } else {
      parts.push(geometry);
    }
  });
  if (!parts.length) return null;
  const merged = mergeGeometries(parts, false);
  for (const part of parts) part.dispose();
  return merged;
}

export async function createFishSystem({ world, quality, obstacles = [] }) {
  const prototypes = await loadFishPrototypes();
  const units = [];
  const instancers = new Map();
  const mixers = [];
  const schoolGroups = Array.from({ length: FISH_NAMES.length }, () => []);

  for (let species = 0; species < prototypes.length; species += 1) {
    const source = prototypes[species];
    const fallback = makeFallbackFish(FALLBACK_COLORS[species], 1);
    const fallbackMesh = fallback.children[0];
    fallbackMesh.geometry.computeVertexNormals();
    const sourceMesh = source?.scene.getObjectByProperty('isMesh', true) ?? fallbackMesh;
    const geometry = makeInstancedGeometry(source) ?? sourceMesh.geometry.clone();
    const material = sourceMesh.material.clone();
    const count = Math.max(0, quality.fishPerSchool - quality.animatedFishPerSchool);
    const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, count));
    mesh.name = `distant-fish-${source?.name ?? FISH_NAMES[species]}`;
    mesh.count = count;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    world.add(mesh);
    instancers.set(species, { mesh, nextIndex: 0 });
  }

  for (let school = 0; school < FISH_NAMES.length; school += 1) {
    const [cx, cz] = FISH_SCHOOL_CENTERS[school];
    for (let i = 0; i < quality.fishPerSchool; i += 1) {
      const source = prototypes[school];
      const animated = i < quality.animatedFishPerSchool;
      const position = {
        x: cx + (Math.random() - .5) * 8,
        y: -0.62 - Math.random() * 0.7,
        z: cz + (Math.random() - .5) * 6,
      };
      let object = null;
      let instance = null;
      let instanceIndex = -1;
      if (animated) {
        object = source ? source.scene.clone(true) : makeFallbackFish(FALLBACK_COLORS[school], 1);
        object.scale.multiplyScalar(1.06 + Math.random() * 0.24);
        object.position.set(position.x, position.y, position.z);
        object.userData.fishIndex = school;
        object.traverse(node => {
          if (node.isMesh) {
            node.castShadow = false;
            node.receiveShadow = false;
          }
        });
        world.add(object);
      } else {
        instance = instancers.get(school);
        instanceIndex = instance.nextIndex;
        instance.nextIndex += 1;
      }
      const fish = createFish({
        x: position.x,
        y: position.y,
        z: position.z,
        homeX: cx + (Math.random() - .5) * 2.5,
        homeZ: cz + (Math.random() - .5) * 2.5,
        seed: school * 100 + i + 1,
      });
      fish.schoolId = school;
      fish.object = object;
      fish.baseScale = object ? object.scale.clone() : new THREE.Vector3(1.05, 1.05, 1.05);
      fish.instance = instance;
      fish.instanceIndex = instanceIndex;
      fish.reactionDelay = fishReactionDelay(fish.seed);
      fish.holdDuration = fishHoldDuration(fish.seed);
      fish.regroupDuration = fishRegroupDuration(fish.seed);
      units.push(fish);
      schoolGroups[school].push(fish);
      if (object && source?.clips?.length) {
        const mixer = new THREE.AnimationMixer(object);
        mixer.clipAction(source.clips[0]).play();
        mixers.push(mixer);
        fish.mixer = mixer;
      }
    }
  }

  function update(dt, boat) {
    const boatThreat = { x: boat.x, y: 0, z: boat.z, heading: boat.heading };
    const threatRadius = 4.6 + Math.min(Math.abs(boat.speed) * .35, 3);
    for (const fish of units) {
      const center = FISH_SCHOOL_CENTERS[fish.schoolId];
      const neighbors = schoolGroups[fish.schoolId];
      stepFish(fish, {
        dt,
        boat: boatThreat,
        threatRadius,
        schoolCenter: { x: center[0], y: -1.2, z: center[1] },
        bounds: { x: 98, z: 98 },
        neighbors,
        obstacles,
        reactionDelay: fish.reactionDelay,
        holdDuration: fish.holdDuration,
        regroupDuration: fish.regroupDuration,
        lateralSpread: 1,
      });
      const speed = Math.hypot(fish.vx, fish.vz);
      const angle = speed > .05 ? Math.atan2(fish.vx, fish.vz) : 0;
      const scale = fish.state === 'flee' ? 1.1 : 1;
      if (fish.object) {
        fish.object.position.set(fish.x, fish.y, fish.z);
        fish.object.rotation.set(Math.sin(fish.age * 3.4 + fish.phase) * .045, angle, Math.sin(fish.age * 6 + fish.phase) * .04);
        if (fish.state === 'flee') fish.object.scale.copy(fish.baseScale).multiplyScalar(1.1);
        else fish.object.scale.lerp(fish.baseScale, .06);
        if (fish.mixer) fish.mixer.update(dt);
      } else if (fish.instance) {
        instanceDummy.position.set(fish.x, fish.y, fish.z);
        instanceDummy.rotation.set(0, angle, 0);
        instanceDummy.scale.setScalar(scale * 1.05);
        instanceDummy.updateMatrix();
        fish.instance.mesh.setMatrixAt(fish.instanceIndex, instanceDummy.matrix);
      }
    }
    for (const instance of instancers.values()) instance.mesh.instanceMatrix.needsUpdate = true;
  }

  function getStats() {
    return summarizeFishStats(units);
  }

  return { units, mixers, instancers, update, getStats };
}
