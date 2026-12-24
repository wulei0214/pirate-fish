import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import * as water from '../src/game/water.js';
import * as scene from '../src/game/scene.js';
import { getIslandShoreRadiusRatio, PORT_SHORE_RADIUS } from '../src/game/scene-art.js';

test('water accents stay subdued and scene lighting keeps a soft warm key', () => {
  assert.ok(water.WATER_ART, 'water accent values should be explicit');
  assert.ok(water.WATER_ART.caustic <= 0.1);
  assert.ok(water.WATER_ART.wavelet <= 0.08);
  assert.ok(water.WATER_ART.foamOpacity <= 0.45);
  assert.ok(scene.SCENE_LIGHTING, 'island lighting values should be explicit');
  assert.ok(scene.SCENE_LIGHTING.key <= 3);
  assert.ok(scene.SCENE_LIGHTING.fill <= 0.6);
  assert.equal(water.WATER_SHORE_RADIUS, 0.96 * getIslandShoreRadiusRatio('port'), 'water colour bands derive from the visible beach control profile');
  assert.ok(water.WATER_SHORE_RADIUS < PORT_SHORE_RADIUS, 'the water transition center is the mean beach edge inside the outer collision envelope');
});

test('water shader gates shore foam by shallow depth instead of whitening deep sea', () => {
  const shader = water.createWaterShader({ islands: scene.ISLANDS, quality: { name: 'high' } });
  assert.match(shader.fragmentShader, /shoreFoam[\s\S]*\* shallow/);
  assert.match(shader.fragmentShader, /surf[\s\S]*\* shallow/);
  const material = new THREE.ShaderMaterial(shader);
  assert.equal(material.uniforms.waveStrength.value, 0.14);
  assert.equal(material.uniforms.highlightStrength.value, 0.08);
  assert.equal(material.uniforms.foamStrength.value, 0.32);
  material.dispose();
});

test('water shader reads depth-based underwater clarity instead of Water2 reflection textures', () => {
  const shader = water.createWaterShader({ islands: scene.ISLANDS, quality: { name: 'high' } });
  assert.equal(typeof water.renderUnderwater, 'function');
  assert.match(shader.fragmentShader, /uniform sampler2D tUnderwater;/);
  assert.match(shader.fragmentShader, /uniform sampler2D tUnderwaterDepth;/);
  assert.match(shader.fragmentShader, /float clarity = min\(exp\(-thickness \* 0\.42\), 0\.92\);/);
  assert.doesNotMatch(shader.fragmentShader, /tReflectionMap|tRefractionMap/);
  const material = new THREE.ShaderMaterial(shader);
  assert.ok(material.uniforms.tUnderwater);
  assert.ok(material.uniforms.tUnderwaterDepth);
  assert.equal(material.uniforms.cameraRange.value, 500);
  material.dispose();
});

test('R2a water palette and underwater mix clear the shallows and deepen the sea', () => {
  const shader = water.createWaterShader({ islands: scene.ISLANDS, quality: { name: 'high' } });
  const material = new THREE.ShaderMaterial(shader);
  assert.equal(material.uniforms.lagoonColor.value.getHexString(), 'c2ecd9');
  assert.equal(material.uniforms.shallowColor.value.getHexString(), '5cc9bd');
  assert.equal(material.uniforms.deepColor.value.getHexString(), '1d7092');
  assert.equal(material.uniforms.abyssColor.value.getHexString(), '124662');
  assert.match(shader.fragmentShader, /mix\(vec3\(1\.0\), base \* 1\.6, 0\.22\)/);
  assert.match(shader.fragmentShader, /float seabedFade = 1\.0 - smoothstep\(2\.4, 3\.4, thickness\);/);
  assert.match(shader.fragmentShader, /clarity \* seabedFade/);
  assert.equal(material.uniforms.waveStrength.value, 0.14);
  assert.equal(material.uniforms.highlightStrength.value, 0.08);
  assert.equal(material.uniforms.foamStrength.value, 0.32);
  material.dispose();
});

test('water shader adds low-frequency swell shading without the M4 glitter mask', () => {
  const shader = water.createWaterShader({ islands: scene.ISLANDS, quality: { name: 'high' } });
  assert.match(shader.fragmentShader, /float swell = noise2\(p \* 0\.03 \+ vec2\(t \* 0\.045, t \* 0\.027\)\) \* 0\.65/);
  assert.match(shader.fragmentShader, /waterColor \*= 1\.0 \+ \(swell - 0\.5\) \* 0\.22 \* \(1\.0 - shallow \* 0\.6\);/);
  assert.doesNotMatch(shader.fragmentShader, /float glitter =/);
  const material = new THREE.ShaderMaterial(shader);
  assert.equal(material.uniforms.waveStrength.value, 0.14);
  assert.equal(material.uniforms.highlightStrength.value, 0.08);
  material.dispose();
});

function waterMaterial(name = 'high') {
  assert.equal(typeof water.createWaterShader, 'function', 'water shader must be constructible without a browser');
  return new THREE.ShaderMaterial(water.createWaterShader({ islands: scene.ISLANDS, quality: { name } }));
}

test('water parameters update real shader uniforms without recompiling or changing unrelated values', () => {
  const material = waterMaterial();
  const ocean = { material };
  const version = material.version;
  water.setWaterParameters(ocean, { waveSpeed: 0, waveStrength: 0.4, deepColor: '#123456', shallowColor: '#66ccbb', foamStrength: 0, highlightStrength: 0.2 });
  assert.deepEqual(water.getWaterParameters(ocean), { waveSpeed: 0, waveStrength: 0.4, deepColor: '#123456', shallowColor: '#66ccbb', foamStrength: 0, highlightStrength: 0.2 });
  assert.equal(material.uniforms.islandData.value.length, 4);
  assert.equal(material.uniforms.sunDirection.value.length().toFixed(5), '1.00000');
  assert.equal(material.version, version);
  material.dispose();
});

test('invalid water parameters cannot partially poison a running shader', () => {
  const material = waterMaterial();
  const ocean = { material };
  const before = water.getWaterParameters(ocean);
  for (const patch of [{ waveSpeed: 2, highlightStrength: NaN }, { waveStrength: -1 }, { foamStrength: 4 }, { deepColor: 'not-a-color' }, { unknown: 1 }, { toString: 1 }]) {
    assert.throws(() => water.setWaterParameters(ocean, patch));
    assert.deepEqual(water.getWaterParameters(ocean), before);
  }
  material.dispose();
});

test('water animation reads frozen boat state without writing gameplay state', () => {
  const material = waterMaterial();
  const ocean = { material };
  const boat = Object.freeze({ x: -30, z: 35, heading: Math.PI / 2, speed: 4.5 });
  water.updateWater(ocean, 12, boat);
  assert.equal(material.uniforms.time.value, 12);
  assert.deepEqual(material.uniforms.boatData.value.toArray(), [-30, 35, Math.PI / 2, 4.5]);
  water.updateWater(ocean, 13, Object.freeze({ x: 18, z: 9, heading: 0, speed: 0 }));
  assert.deepEqual(material.uniforms.boatData.value.toArray(), [18, 9, 0, 0]);
  material.dispose();
});

test('low water detail keeps palette and boat contact while changing only shader cost', () => {
  const material = waterMaterial('mobile');
  const ocean = { material };
  const before = water.getWaterParameters(ocean);
  assert.equal(material.defines.WATER_LOW_COST, 1);
  water.updateWater(ocean, 1, { x: 2, z: 3, heading: 0, speed: 1 });
  water.setWaterDetail(ocean, 'standard');
  assert.equal(material.defines.WATER_LOW_COST, 0);
  assert.deepEqual(water.getWaterParameters(ocean), before);
  assert.deepEqual(material.uniforms.boatData.value.toArray(), [2, 3, 0, 1]);
  assert.throws(() => water.setWaterDetail(ocean, 'ultra'));
  material.dispose();
});

test('water shore outline harmonics mirror the R3-A island outlines', () => {
  const shader = water.createWaterShader({ islands: scene.ISLANDS, quality: { name: 'high' } });
  // 与 scene-art.js getIslandOutlineRadius 的公式保持同步：四个岛各自的谐波与沙洲东西向拉长
  assert.match(shader.fragmentShader, /sin\(angle \* 3\.0 \+ seed \* 0\.71\) \* 0\.05/);
  assert.match(shader.fragmentShader, /sin\(angle \* 4\.0 \+ seed \* 0\.71\) \* 0\.06/);
  assert.match(shader.fragmentShader, /sin\(angle \* 7\.0 \+ seed \* 0\.9\) \* 0\.025/);
  assert.match(shader.fragmentShader, /sin\(angle \* 8\.0 \+ seed \* 0\.6\) \* 0\.016/);
  assert.match(shader.fragmentShader, /sin\(angle \* 9\.0 \+ seed \* 1\.1\) \* 0\.022/);
  assert.match(shader.fragmentShader, /\(1\.0 \+ 0\.10 \* cos\(2\.0 \* angle \+ seed \* 0\.07\)\)/);
  assert.match(shader.fragmentShader, /sin\(angle \* 6\.0 \+ seed \* 0\.9\) \* 0\.016/);
  const material = new THREE.ShaderMaterial(shader);
  material.dispose();
});
