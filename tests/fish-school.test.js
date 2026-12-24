import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  FISH_PROTOTYPES,
  FISH_SCHOOL_CENTERS,
  createFishPrototypeMaterial,
  createFishSystem,
  planFishInstances,
} from '../src/game/fish-school.js';

test('two fish prototypes cover all six schools exactly once', () => {
  assert.equal(FISH_PROTOTYPES.length, 2);
  const schools = FISH_PROTOTYPES.flatMap(prototype => prototype.schools).sort((a, b) => a - b);
  assert.deepEqual(schools, [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(FISH_PROTOTYPES[0].schools, [0, 4], 'the two deep-water schools use the silver streamline prototype');
  assert.equal(FISH_PROTOTYPES[0].tinted, false);
  assert.equal(FISH_PROTOTYPES[1].tinted, true);
});

test('instanced plan assigns every fish to one of the two prototype meshes', () => {
  const plan = planFishInstances({ fishPerSchool: 15 });
  assert.equal(plan.length, 2);
  assert.equal(plan[0].count, 30);
  assert.equal(plan[1].count, 60);
  assert.equal(plan[0].count + plan[1].count, FISH_SCHOOL_CENTERS.length * 15);
});

test('fish material uses shared uTime vertex tail sway while the head stays still', () => {
  const uTime = { value: 0 };
  const material = createFishPrototypeMaterial(uTime);
  assert.equal(material.vertexColors, true);
  assert.equal(material.roughness, 0.42);
  assert.equal(material.metalness, 0.08);
  const shader = { uniforms: {}, vertexShader: '#include <begin_vertex>', fragmentShader: '' };
  material.onBeforeCompile(shader);
  assert.equal(shader.uniforms.uTime, uTime);
  assert.match(shader.vertexShader, /uniform float uTime;/);
  assert.match(shader.vertexShader, /instanceMatrix\[3\]/);
  assert.match(shader.vertexShader, /1\.0 - smoothstep\(-0\.62, 0\.15, position\.z\)/);
  assert.match(shader.vertexShader, /sin\(uTime \* 5\.2 \+ fishPhase \+ position\.z \* 2\.4\) \* 0\.13/);
  material.dispose();
});

test('fish school builds two InstancedMeshes and no per-fish objects or mixers', async () => {
  const world = new THREE.Scene();
  const quality = { name: 'high', fishPerSchool: 4 };
  const system = await createFishSystem({ world, quality, obstacles: [] });
  const meshes = [];
  world.traverse(object => { if (object.isInstancedMesh) meshes.push(object); });
  assert.equal(meshes.length, 2, 'one InstancedMesh per prototype');
  assert.equal(system.instancers.length, 2);
  assert.equal(system.units.length, FISH_SCHOOL_CENTERS.length * quality.fishPerSchool);
  assert.ok(system.units.every(fish => fish.instance && !fish.object && !fish.mixer), 'every fish is an instance, none is an independent object');
  assert.ok(system.units.every(fish => fish.instance.mesh.isInstancedMesh));
  assert.deepEqual(meshes.map(mesh => mesh.count).sort((a, b) => a - b), [8, 16]);

  // 两个原型的材质共享同一个 uTime uniform 对象。
  const shaderA = { uniforms: {}, vertexShader: '#include <begin_vertex>' };
  const shaderB = { uniforms: {}, vertexShader: '#include <begin_vertex>' };
  system.instancers[0].mesh.material.onBeforeCompile(shaderA);
  system.instancers[1].mesh.material.onBeforeCompile(shaderB);
  assert.equal(shaderA.uniforms.uTime, shaderB.uniforms.uTime);
  assert.equal(shaderA.uniforms.uTime, system.uTime);

  const stats = system.getStats();
  assert.equal(stats.animated, 0);
  assert.equal(stats.clipCount, 0);
  assert.equal(stats.instanced, system.units.length);

  system.update(1 / 30, { x: 999, z: 999, heading: 0, speed: 0 }, 1.25);
  assert.equal(system.uTime.value, 1.25);
  assert.ok(meshes.every(mesh => mesh.instanceMatrix.array.some(value => value !== 0)), 'instance matrices are written on update');
});
