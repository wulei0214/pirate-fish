import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  FISH_PROTOTYPES,
  FISH_SCHOOL_CENTERS,
  SCHOOL_COLORS,
  SILVER_COLOR,
  createFishPrototypeMaterial,
  createFishSystem,
  fishInstanceColor,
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

test('fish material is unlit MeshBasic with vertex colours, DoubleSide and shared uTime tail sway', () => {
  const uTime = { value: 0 };
  const material = createFishPrototypeMaterial(uTime);
  assert.equal(material.isMeshBasicMaterial, true, 'fish use the unlit MeshBasic path so water blending keeps their colour');
  assert.equal(material.vertexColors, true);
  assert.equal(material.side, THREE.DoubleSide);
  assert.notEqual(material.toneMapped, false, 'tone mapping stays at its default behaviour');
  assert.notEqual(material.fog, false, 'fog stays on for the fish');
  assert.equal(material.emissive, undefined, 'no emissive fake brightness is added');
  const shader = { uniforms: {}, vertexShader: '#include <begin_vertex>', fragmentShader: '' };
  material.onBeforeCompile(shader);
  assert.equal(shader.uniforms.uTime, uTime);
  assert.match(shader.vertexShader, /uniform float uTime;/);
  assert.match(shader.vertexShader, /instanceMatrix\[3\]/);
  assert.match(shader.vertexShader, /1\.0 - smoothstep\(-0\.62, 0\.15, position\.z\)/);
  assert.match(shader.vertexShader, /sin\(uTime \* 5\.2 \+ fishPhase \+ position\.z \* 2\.4\) \* 0\.13/);
  material.dispose();
});

test('each fish gets a deterministic small colour variation around its school colour', () => {
  const hueOf = color => {
    const hsl = { h: 0, s: 0, l: 0 };
    color.getHSL(hsl, THREE.SRGBColorSpace);
    return hsl;
  };
  // 同一 seed 结果完全相同
  const a = fishInstanceColor(1, 123);
  const b = fishInstanceColor(1, 123);
  assert.equal(a.getHexString(), b.getHexString(), 'same seed must produce the same colour');

  // 同一鱼群内颜色有差异，但都落在主色附近
  const colorfulSeeds = Array.from({ length: 15 }, (_, i) => fishInstanceColor(1, 101 + i));
  const hexes = new Set(colorfulSeeds.map(c => c.getHexString()));
  assert.ok(hexes.size >= 8, `yellow school should show per-fish variation, got ${hexes.size} distinct colours`);
  const baseHsl = hueOf(new THREE.Color(SCHOOL_COLORS[1]));
  for (const c of colorfulSeeds) {
    const hsl = hueOf(c);
    let dh = Math.abs(hsl.h - baseHsl.h);
    if (dh > 0.5) dh = 1 - dh;
    assert.ok(dh <= 0.021, `hue drift ${dh} too large for yellow school`);
    assert.ok(Math.abs(hsl.s - baseHsl.s) <= 0.051, 'saturation drift too large');
    assert.ok(Math.abs(hsl.l - baseHsl.l) <= 0.051, 'lightness drift too large');
  }

  // 银白鱼群保持银白：高亮度、低饱和，只有轻微冷暖与明暗变化
  for (const school of [0, 4]) {
    const silverBase = hueOf(new THREE.Color(SILVER_COLOR));
    const samples = Array.from({ length: 15 }, (_, i) => fishInstanceColor(school, school * 100 + i + 1));
    assert.ok(new Set(samples.map(c => c.getHexString())).size >= 4, 'silver school also gets slight individual variation');
    for (const c of samples) {
      const hsl = hueOf(c);
      const spread = Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
      assert.ok(hsl.l >= 0.9, `silver fish must stay bright, got lightness ${hsl.l}`);
      assert.ok(spread <= 0.09, `silver fish must stay near-neutral, got channel spread ${spread}`);
      assert.ok(Math.abs(hsl.l - silverBase.l) <= 0.03, 'silver lightness variation stays small');
    }
  }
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
  assert.ok(meshes.every(mesh => mesh.instanceColor), 'both prototypes carry per-instance colours');
  const colorful = system.instancers.find(item => item.key === 'colorful-round').mesh;
  const colors = [];
  for (let i = 0; i < colorful.count; i += 1) {
    const c = new THREE.Color();
    colorful.getColorAt(i, c);
    colors.push(c.getHexString());
  }
  assert.ok(new Set(colors).size >= 8, `colourful schools should vary per fish, got ${new Set(colors).size} distinct colours`);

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
