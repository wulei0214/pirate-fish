import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import * as lighting from '../src/game/lighting.js';
import * as sceneModule from '../src/game/scene.js';
import * as water from '../src/game/water.js';
import { HARBOR_ROUTE, PORT_LAYOUT } from '../src/game/scene-art.js';
import { FISH_SCHOOL_CENTERS } from '../src/game/fish-school.js';
import { SEABED_FIELD } from '../src/game/seabed-field.js';

const SOURCE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const SUN_LITERAL = /-?\s*58\s*,\s*52\s*,\s*34/;
const OLD_SUN_LITERAL = /-?\s*50\s*,\s*70\s*,\s*30/;

const scene = new THREE.Scene();
const { world } = sceneModule.createSceneWorld(scene, { shadows: true, shadowMapSize: 1536, name: 'high' });
scene.updateMatrixWorld(true);

const lights = [];
scene.traverse(object => { if (object.isLight) lights.push(object); });
const directionalLights = lights.filter(light => light.isDirectionalLight);
const hemisphereLights = lights.filter(light => light.isHemisphereLight);
const sun = directionalLights.find(light => light.castShadow);
const fill = directionalLights.find(light => !light.castShadow);
const hemisphere = hemisphereLights[0];

function sourceFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...sourceFiles(full));
    else if (entry.name.endsWith('.js')) files.push(full);
  }
  return files;
}

function corners(box) {
  const points = [];
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) points.push([x, y, z]);
  return points;
}

function circlePoints(cx, cz, radius, ys = [0, 1]) {
  const points = [];
  for (let i = 0; i < 16; i += 1) {
    const angle = (i / 16) * Math.PI * 2;
    for (const y of ys) points.push([cx + Math.cos(angle) * radius, y, cz + Math.sin(angle) * radius]);
  }
  return points;
}

test('the sun position has a single authoritative definition in lighting.js', () => {
  assert.deepEqual([...lighting.SUN_POSITION], [-58, 52, 34]);
  assert.deepEqual([...lighting.SUN_TARGET], [0, 0, 0]);
  assert.ok(Object.isFrozen(lighting.SUN_POSITION), 'sun position is a frozen constant');
  assert.ok(Object.isFrozen(lighting.SUN_TARGET), 'sun target is a frozen constant');

  const first = lighting.getSunPosition();
  const second = lighting.getSunPosition();
  assert.notEqual(first, second, 'getters return fresh arrays instead of a shared mutable vector');
  first[0] = 999;
  assert.deepEqual(lighting.getSunPosition(), [-58, 52, 34], 'mutating a returned array cannot poison the shared sun');
  assert.deepEqual(second, [-58, 52, 34]);

  const files = sourceFiles(SOURCE_ROOT);
  const sources = new Map(files.map(file => [file, readFileSync(file, 'utf8')]));
  const sunDefinitions = [...sources].filter(([, source]) => SUN_LITERAL.test(source)).map(([file]) => path.basename(file));
  assert.deepEqual(sunDefinitions, ['lighting.js'], 'the sun position literal may only be written in lighting.js');
  const oldDefinitions = [...sources].filter(([, source]) => OLD_SUN_LITERAL.test(source)).map(([file]) => path.basename(file));
  assert.deepEqual(oldDefinitions, [], 'the old hardcoded sun position must be gone from src');
  const lightingValueDefinitions = [...sources].filter(([, source]) => /SCENE_LIGHTING\s*=\s*Object\.freeze/.test(source)).map(([file]) => path.basename(file));
  assert.deepEqual(lightingValueDefinitions, ['lighting.js'], 'lighting values are defined once and re-exported by scene.js');
  const shadowDefinitions = [...sources].filter(([, source]) => /SHADOW_CAMERA\s*=\s*Object\.freeze/.test(source)).map(([file]) => path.basename(file));
  assert.deepEqual(shadowDefinitions, ['lighting.js'], 'shadow camera range is defined once');

  const sceneSource = sources.get(path.join(SOURCE_ROOT, 'game', 'scene.js'));
  const waterSource = sources.get(path.join(SOURCE_ROOT, 'game', 'water.js'));
  assert.match(sceneSource, /from '\.\/lighting\.js'/, 'scene.js imports the shared lighting module');
  assert.match(waterSource, /from '\.\/lighting\.js'/, 'water.js imports the shared lighting module');
  assert.doesNotMatch(sceneSource, SUN_LITERAL, 'scene.js must not hardcode the sun position');
  assert.doesNotMatch(waterSource, SUN_LITERAL, 'water.js must not hardcode the sun position');
  assert.match(waterSource, /sunDirection:\s*\{\s*value:\s*new THREE\.Vector3\(\)\.fromArray\(getSunDirection\(\)\)\s*\}/, 'water sunDirection is derived from getSunDirection()');
});

test('the scene main directional light uses the shared sun position and target', () => {
  assert.equal(lights.length, 3, 'scene keeps exactly hemisphere + key + fill lights (no new lights)');
  assert.equal(directionalLights.length, 2);
  assert.equal(hemisphereLights.length, 1);
  assert.ok(sun, 'main shadow-casting directional light exists');
  assert.ok(fill, 'fill directional light exists');
  assert.ok(hemisphere, 'hemisphere light exists');

  assert.deepEqual(sun.position.toArray(), lighting.getSunPosition(), 'sun position comes from lighting.js');
  assert.deepEqual(sun.target.position.toArray(), lighting.getSunTarget(), 'sun target comes from lighting.js');
  assert.equal(sun.target.parent, scene, 'sun target is part of the scene so its world matrix updates');
  assert.equal(sun.intensity, lighting.SCENE_LIGHTING.key);
  assert.equal(sun.color.getHexString(), 'fff0d6');
  assert.deepEqual(fill.position.toArray(), [40, 25, -50], 'fill light placement is unchanged');
  assert.equal(fill.intensity, lighting.SCENE_LIGHTING.fill);
  assert.equal(fill.color.getHexString(), 'b7e1e8');
  assert.equal(hemisphere.intensity, lighting.SCENE_LIGHTING.hemisphere);
  assert.equal(hemisphere.color.getHexString(), 'fff9e9');
  assert.equal(hemisphere.groundColor.getHexString(), '6c9c92');
});

test('the water shader reads the same shared sun direction', () => {
  const shader = water.createWaterShader({ islands: sceneModule.ISLANDS, quality: { name: 'high' } });
  const material = new THREE.ShaderMaterial(shader);
  assert.deepEqual(material.uniforms.sunDirection.value.toArray(), lighting.getSunDirection(), 'water shader consumes the shared sun direction');
  assert.match(shader.fragmentShader, /uniform vec3 sunDirection;/);
  assert.match(shader.fragmentShader, /vec3 halfway = normalize\(sunDirection \+ toEye\);/);
  material.dispose();
});

test('the shared sun direction is a unit vector from the target toward the sun', () => {
  const direction = lighting.getSunDirection();
  assert.ok(Math.abs(Math.hypot(direction[0], direction[1], direction[2]) - 1) < 1e-12, 'sun direction is normalized');
  assert.ok(direction[1] > 0, 'the sun is above the horizon');
  const expected = new THREE.Vector3(...lighting.getSunPosition()).sub(new THREE.Vector3(...lighting.getSunTarget())).normalize().toArray();
  for (let i = 0; i < 3; i += 1) assert.ok(Math.abs(direction[i] - expected[i]) < 1e-12, 'direction = normalize(position - target)');
  assert.deepEqual(lighting.getSunDirection(), direction, 'direction is deterministic');
  const mutated = lighting.getSunDirection();
  mutated[1] = -5;
  assert.ok(lighting.getSunDirection()[1] > 0, 'mutating a returned direction array cannot poison the shared sun');
});

test('the water direction matches the main light position minus its target', () => {
  const shader = water.createWaterShader({ islands: sceneModule.ISLANDS, quality: { name: 'high' } });
  const material = new THREE.ShaderMaterial(shader);
  const uniform = material.uniforms.sunDirection.value;
  const fromLight = sun.position.clone().sub(sun.target.position).normalize();
  assert.ok(uniform.distanceTo(fromLight) < 1e-9, 'water direction equals normalize(sun.position - sun.target)');
  assert.ok(uniform.dot(fromLight) > 0.999999, 'water direction points toward the sun, not away from it');
  assert.ok(uniform.y > 0);
  assert.ok(uniform.dot(sun.position) > 0, 'with target at the origin, water direction aligns with the sun position');
  material.dispose();
});

test('water shader parameters, palette and highlight math are unchanged', () => {
  const shader = water.createWaterShader({ islands: sceneModule.ISLANDS, quality: { name: 'high' } });
  const material = new THREE.ShaderMaterial(shader);
  assert.equal(material.uniforms.waveStrength.value, 0.14);
  assert.equal(material.uniforms.highlightStrength.value, 0.08);
  assert.equal(material.uniforms.foamStrength.value, 0.32);
  assert.equal(material.uniforms.cameraRange.value, 500);
  assert.equal(material.uniforms.reflectivity.value, 0.035);
  assert.equal(material.uniforms.lagoonColor.value.getHexString(), 'c2ecd9');
  assert.equal(material.uniforms.shallowColor.value.getHexString(), '5cc9bd');
  assert.equal(material.uniforms.deepColor.value.getHexString(), '1d7092');
  assert.equal(material.uniforms.abyssColor.value.getHexString(), '124662');
  assert.deepEqual(water.WATER_DEFAULTS, { waveSpeed: 0.65, waveStrength: 0.14, deepColor: '#1d7092', shallowColor: '#5cc9bd', foamStrength: 0.32, highlightStrength: 0.08 });
  assert.deepEqual(water.WATER_ART, { caustic: 0.075, wavelet: 0.065, foamOpacity: 0.32 });
  assert.match(shader.fragmentShader, /float specular = pow\(sunDot, 24\.0\) \* 0\.72 \+ pow\(sunDot, 6\.0\) \* 0\.28;/);
  assert.match(shader.fragmentShader, /waterColor \+= vec3\(1\.0, 0\.92, 0\.78\) \* specular \* highlightStrength;/);
  material.dispose();
});

test('existing scene lighting constraints and shadow settings still hold', () => {
  assert.ok(lighting.SCENE_LIGHTING.key <= 3, 'key intensity stays under the soft warm-key ceiling');
  assert.ok(lighting.SCENE_LIGHTING.fill <= 0.6, 'fill intensity stays under the cool-fill ceiling');
  assert.equal(lighting.SCENE_LIGHTING.key, 2.95);
  assert.equal(lighting.SCENE_LIGHTING.fill, 0.4);
  assert.equal(lighting.SCENE_LIGHTING.hemisphere, 0.95);
  assert.equal(sceneModule.SCENE_LIGHTING, lighting.SCENE_LIGHTING, 'scene.js re-exports the same frozen lighting object');
  assert.equal(lighting.SHADOW_CAMERA.extent, 88, 'shadow camera extent is the proven ±88');
  assert.equal(sun.castShadow, true);
  assert.equal(sun.shadow.mapSize.x, 1536);
  assert.equal(sun.shadow.mapSize.y, 1536);
  assert.equal(sun.shadow.bias, -0.0003);
  assert.equal(sun.shadow.normalBias, 0.025);
  assert.equal(sun.shadow.radius, 3);
  const camera = sun.shadow.camera;
  assert.deepEqual([camera.left, camera.right, camera.top, camera.bottom], [-88, 88, 88, -88]);
  assert.equal(camera.right - camera.left, 2 * lighting.SHADOW_CAMERA.extent);
  assert.ok(Math.abs(camera.projectionMatrix.elements[0] - 1 / lighting.SHADOW_CAMERA.extent) < 1e-12, 'projection matrix reflects the ±88 extent');
  assert.ok(Math.abs(camera.projectionMatrix.elements[5] - 1 / lighting.SHADOW_CAMERA.extent) < 1e-12);
});

test('shadow camera extent covers casters and shadow-relevant receivers in light space with margin', () => {
  const extent = lighting.SHADOW_CAMERA.extent;

  // 1) 与 THREE 真实阴影相机视图坐标一致（不是只看世界 X/Z）。
  sun.shadow.updateMatrices(sun);
  for (const point of [[-69.2, 0, 14.7], [36, 0, -34], [-22, 3, 17], [45, -3.6, -45], [10, 1, -7]]) {
    const expected = new THREE.Vector3(...point).applyMatrix4(sun.shadow.camera.matrixWorldInverse);
    const actual = lighting.toLightSpace(point);
    assert.ok(Math.abs(expected.x - actual.x) < 1e-9 && Math.abs(expected.y - actual.y) < 1e-9, `light-space basis matches THREE shadow camera at ${point}`);
  }

  // 2) 全部 castShadow 网格（岛体、植被、房屋、礁石、码头、航标）。
  const casterPoints = [];
  world.traverse(object => {
    if (!object.isMesh || !object.castShadow) return;
    casterPoints.push(...corners(new THREE.Box3().setFromObject(object)));
  });
  assert.ok(casterPoints.length > 0, 'scene has shadow casters');
  const casters = lighting.measureLightSpaceCoverage(casterPoints);
  assert.ok(casters.halfExtent <= extent - 40, `castShadow meshes need ±${casters.halfExtent.toFixed(2)}, want ≥40u margin inside ±${extent}`);

  // 3) 四岛整组（岸线外缘 1.08r、植被、房屋、礁石、码头），世界 AABB 为保守上界。
  for (const island of sceneModule.ISLANDS) {
    const group = world.getObjectByName(`${island.name}-island`);
    assert.ok(group, `${island.name} island group exists`);
    const coverage = lighting.measureLightSpaceCoverage(corners(new THREE.Box3().setFromObject(group)));
    assert.ok(coverage.halfExtent <= extent - 20, `${island.name} needs ±${coverage.halfExtent.toFixed(2)}, want ≥20u margin inside ±${extent}`);
  }

  // 4) 沙洲最左端与岩脊最下端（世界极值点投影到光空间）。
  const sandBox = new THREE.Box3().setFromObject(world.getObjectByName('棕榈沙洲-island'));
  const sandEdge = lighting.measureLightSpaceCoverage([
    [sandBox.min.x, 0, sandBox.min.z], [sandBox.min.x, 0, sandBox.max.z], [sandBox.max.x, 0, sandBox.min.z], [sandBox.max.x, 0, sandBox.max.z],
  ]);
  assert.ok(sandEdge.halfExtent <= extent - 20, `sand shoal west edge x=${sandBox.min.x.toFixed(2)} needs ±${sandEdge.halfExtent.toFixed(2)}`);
  const rockBox = new THREE.Box3().setFromObject(world.getObjectByName('岩脊岛-island'));
  const rockEdge = lighting.measureLightSpaceCoverage([
    [rockBox.min.x, 0, rockBox.min.z], [rockBox.min.x, 0, rockBox.max.z], [rockBox.max.x, 0, rockBox.min.z], [rockBox.max.x, 0, rockBox.max.z],
  ]);
  assert.ok(rockEdge.halfExtent <= extent - 20, `rock ridge south edge z=${rockBox.min.z.toFixed(2)} needs ±${rockEdge.halfExtent.toFixed(2)}`);

  // 5) 码头世界矩形（PORT_LAYOUT.dock 旋转后，含板厚/柱高 1u）。
  const port = sceneModule.ISLANDS.find(island => island.type === 'port');
  const dock = PORT_LAYOUT.dock;
  const dockX = port.x + dock.x;
  const dockZ = port.z + dock.z;
  const dockPoints = [];
  for (const localX of [-0.775, 0.775]) for (const localZ of [-4.11, 4.11]) for (const y of [0, 1]) {
    dockPoints.push([
      dockX + localX * Math.cos(dock.angle) + localZ * Math.sin(dock.angle),
      y,
      dockZ - localX * Math.sin(dock.angle) + localZ * Math.cos(dock.angle),
    ]);
  }
  const dockCoverage = lighting.measureLightSpaceCoverage(dockPoints);
  assert.ok(dockCoverage.halfExtent <= extent - 20, `dock needs ±${dockCoverage.halfExtent.toFixed(2)}`);

  // 6) 航标。
  const buoyPoints = HARBOR_ROUTE.buoys.flatMap(buoy => [[buoy.x, 0, buoy.z], [buoy.x, 1, buoy.z]]);
  const buoyCoverage = lighting.measureLightSpaceCoverage(buoyPoints);
  assert.ok(buoyCoverage.halfExtent <= extent - 20, `route buoys need ±${buoyCoverage.halfExtent.toFixed(2)}`);

  // 7) 鱼群活动区（群心 ±14u，覆盖惊散与赶鱼）。
  for (const [cx, cz] of FISH_SCHOOL_CENTERS) {
    const coverage = lighting.measureLightSpaceCoverage(circlePoints(cx, cz, 14));
    assert.ok(coverage.halfExtent <= extent - 20, `fish school (${cx},${cz}) needs ±${coverage.halfExtent.toFixed(2)}`);
  }

  // 8) 海床接收面：water.js 的 seabedFade 之外的海床不可见，可见接收面落在 SEABED_FIELD 内。
  const fieldPoints = [];
  for (const x of [SEABED_FIELD.minX, SEABED_FIELD.maxX]) for (const z of [SEABED_FIELD.minZ, SEABED_FIELD.maxZ]) for (const y of [-3.6, 0]) fieldPoints.push([x, y, z]);
  const fieldCoverage = lighting.measureLightSpaceCoverage(fieldPoints);
  assert.ok(fieldCoverage.halfExtent <= extent - 8, `seabed field receiver needs ±${fieldCoverage.halfExtent.toFixed(2)}, want ≥8u margin inside ±${extent}`);

  // 9) 船在台地接收面内任意位置（船体半长 2.4u、高 2u）；船无世界边界，但超出此处的船影只落在不可见深海。
  const boatPoints = [];
  for (const x of [SEABED_FIELD.minX - 2.4, SEABED_FIELD.maxX + 2.4]) for (const z of [SEABED_FIELD.minZ - 2.4, SEABED_FIELD.maxZ + 2.4]) for (const y of [0, 2]) boatPoints.push([x, y, z]);
  const boatCoverage = lighting.measureLightSpaceCoverage(boatPoints);
  assert.ok(boatCoverage.halfExtent <= extent - 4, `boat over the seabed shelf needs ±${boatCoverage.halfExtent.toFixed(2)}, want ≥4u margin inside ±${extent}`);
});
