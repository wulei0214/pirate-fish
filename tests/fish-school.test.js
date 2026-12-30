import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createHash } from 'node:crypto';
import {
  FISH_PROTOTYPES,
  FISH_SCHOOL_CENTERS,
  SCHOOL_COLORS,
  SILVER_COLOR,
  createFishPrototypeMaterial,
  createFishSystem,
  fishInstanceColor,
  planFishInstances,
  HERD_ANCHOR_FOLLOW_RATE,
  HERD_ANCHOR_RETURN_RATE,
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

test('initial and reset instance matrices carry each fish logical position', async () => {
  const system = await createFishSystem({
    world: new THREE.Scene(),
    quality: { name: 'high', fishPerSchool: 15 },
    obstacles: [],
    rng: () => 0.5,
  });
  const assertMatricesMatchLogic = (label) => {
    for (const fish of system.units) {
      const matrix = new THREE.Matrix4();
      fish.instance.mesh.getMatrixAt(fish.instanceIndex, matrix);
      const position = new THREE.Vector3().setFromMatrixPosition(matrix);
      assert.ok(Math.abs(position.x - fish.x) < 1e-6, `${label}: x mismatch for fish ${fish.seed}`);
      assert.ok(Math.abs(position.y - fish.y) < 1e-6, `${label}: y mismatch for fish ${fish.seed}`);
      assert.ok(Math.abs(position.z - fish.z) < 1e-6, `${label}: z mismatch for fish ${fish.seed}`);
    }
  };
  assertMatricesMatchLogic('initial');
  system.update(1 / 60, { x: 999, z: 999, heading: 0, speed: 0 }, 1);
  system.reset();
  assertMatricesMatchLogic('reset');
});

const calmBoat = { x: 999, z: 999, heading: 0, speed: 0 };
const eventSystem = (count = 15) => createFishSystem({
  world: new THREE.Scene(), quality: { name: count === 8 ? 'mobile' : 'high', fishPerSchool: count }, rng: () => 0.5,
});
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} != ${expected}`);

test('事件锚点初始为空，1和5号群可设置，边界坐标合法', async () => {
  const system = await eventSystem();
  assert.equal(system.getEventAnchor(), null);
  assert.equal(system.setEventAnchor(1, { x: -98, z: 98 }), true);
  assert.deepEqual(system.getEventAnchor(), { schoolId: 1, x: -98, z: 98 });
  assert.equal(system.clearEventAnchor(1), true);
  assert.equal(system.setEventAnchor(5, { x: 98, z: -98 }), true);
  assert.deepEqual(system.getEventAnchor(), { schoolId: 5, x: 98, z: -98 });
});

test('事件ID严格拒绝0、6、负数、小数、字符串和缺失，不污染已有槽位', async () => {
  const system = await eventSystem();
  system.setEventAnchor(1, { x: 10, z: 20 });
  const before = system.getEventAnchor();
  for (const id of [0, 6, -1, 1.5, '1', null, undefined, NaN, Infinity]) {
    assert.equal(system.setEventAnchor(id, { x: 1, z: 2 }), false);
    assert.equal(system.clearEventAnchor(id), false);
    assert.deepEqual(system.getEventAnchor(), before);
  }
});

test('非法目标与越界坐标原子拒绝，不能清理或部分更新有效目标', async () => {
  const system = await eventSystem();
  system.setEventAnchor(1, { x: 10, z: 20 });
  const before = system.getEventAnchor();
  for (const target of [null, undefined, {}, [], { x: 2 }, { z: 2 }, { x: NaN, z: 1 }, { x: 1, z: Infinity },
    { x: -Infinity, z: 0 }, { x: '1', z: 2 }, { x: 98.001, z: 0 }, { x: 0, z: -98.001 }]) {
    assert.equal(system.setEventAnchor(1, target), false);
    assert.deepEqual(system.getEventAnchor(), before);
  }
});

test('目标与getter均拷贝，设置和清除本身不直接修改鱼或锚点', async () => {
  const system = await eventSystem();
  const anchors = system.getAnchors();
  const fish = system.units.map(({ instance, ...unit }) => unit);
  const matrices = system.instancers.map(item => Array.from(item.mesh.instanceMatrix.array));
  const target = { x: 10, z: 20 };
  system.setEventAnchor(1, target);
  target.x = 90;
  const copy = system.getEventAnchor();
  copy.schoolId = 5; copy.x = -90;
  assert.deepEqual(system.getEventAnchor(), { schoolId: 1, x: 10, z: 20 });
  system.clearEventAnchor(1);
  assert.deepEqual(system.getAnchors(), anchors);
  assert.deepEqual(system.units.map(({ instance, ...unit }) => unit), fish);
  assert.deepEqual(system.instancers.map(item => Array.from(item.mesh.instanceMatrix.array)), matrices);
});

test('全局只允许单锚点，同群更新有效，其他群不能静默覆盖', async () => {
  const system = await eventSystem();
  assert.equal(system.setEventAnchor(1, { x: 10, z: 20 }), true);
  assert.equal(system.setEventAnchor(5, { x: 30, z: 40 }), false);
  assert.deepEqual(system.getEventAnchor(), { schoolId: 1, x: 10, z: 20 });
  assert.equal(system.setEventAnchor(1, { x: 11, z: 21 }), true);
  assert.deepEqual(system.getEventAnchor(), { schoolId: 1, x: 11, z: 21 });
  system.clearEventAnchor(1);
  assert.equal(system.setEventAnchor(5, { x: 30, z: 40 }), true);
});

test('清理限定目标，错误ID不误清，重复清理安全', async () => {
  const system = await eventSystem();
  system.setEventAnchor(1, { x: 10, z: 20 });
  assert.equal(system.clearEventAnchor(5), false);
  assert.equal(system.getEventAnchor().schoolId, 1);
  assert.equal(system.clearEventAnchor(1), true);
  assert.equal(system.clearEventAnchor(1), false);
  assert.equal(system.getEventAnchor(), null);
});

test('事件只平滑移动指定群，其他群逻辑和实例矩阵与默认系统逐位相同', async () => {
  const [system, control] = await Promise.all([eventSystem(), eventSystem()]);
  const before = system.getAnchors()[1];
  const target = { x: before.x + 10, z: before.z - 4 };
  system.setEventAnchor(1, target);
  system.update(0.05, calmBoat, 0.05);
  control.update(0.05, calmBoat, 0.05);
  const moved = system.getAnchors()[1];
  near(moved.x, before.x + 10 * HERD_ANCHOR_FOLLOW_RATE * 0.05);
  near(moved.z, before.z - 4 * HERD_ANCHOR_FOLLOW_RATE * 0.05);
  assert.notEqual(moved.x, target.x, '正常物理步长不得瞬移到目标');
  for (let school = 0; school < 6; school++) {
    if (school === 1) continue;
    assert.deepEqual(system.getAnchors()[school], control.getAnchors()[school]);
    assert.deepEqual(system.getSchoolFish(school).map(({ instance, ...fish }) => fish), control.getSchoolFish(school).map(({ instance, ...fish }) => fish));
    for (const fish of system.getSchoolFish(school)) {
      const other = control.units.find(unit => unit.seed === fish.seed);
      const a = new THREE.Matrix4(), b = new THREE.Matrix4();
      fish.instance.mesh.getMatrixAt(fish.instanceIndex, a);
      other.instance.mesh.getMatrixAt(other.instanceIndex, b);
      assert.deepEqual(a.elements, b.elements);
    }
  }
  for (const fish of system.getSchoolFish(1)) {
    assert.equal(fish.homeX, moved.x + fish.anchorOffsetX);
    assert.equal(fish.homeZ, moved.z + fish.anchorOffsetZ);
    assert.equal(fish.state, 'school');
  }
});

test('清除事件后按原return rate回归base，而非立即跳回', async () => {
  const system = await eventSystem();
  const base = system.getAnchors()[1];
  system.setEventAnchor(1, { x: base.x + 10, z: base.z - 6 });
  system.update(0.05, calmBoat, 0.05);
  const before = system.getAnchors()[1];
  system.clearEventAnchor(1);
  system.update(0.05, calmBoat, 0.1);
  const after = system.getAnchors()[1];
  near(after.x, before.x + (base.x - before.x) * HERD_ANCHOR_RETURN_RATE * 0.05);
  near(after.z, before.z + (base.z - before.z) * HERD_ANCHOR_RETURN_RATE * 0.05);
  assert.notEqual(after.x, base.x);
});

test('赶鱼控制和hold中的群拒绝取得事件锚点', async () => {
  const system = await eventSystem();
  system.setHerdSchool(1);
  assert.equal(system.setEventAnchor(1, { x: 10, z: 20 }), false);
  assert.equal(system.setEventAnchor(2, { x: 10, z: 20 }), true);
  system.clearEventAnchor(2);
  system.setHerdSchool(null);
  system.holdAnchor(5, 1);
  assert.equal(system.setEventAnchor(5, { x: 10, z: 20 }), false);
  assert.equal(system.getEventAnchor(), null);
});

test('hold优先停留并清除同群事件，其他群hold不清理事件', async () => {
  const system = await eventSystem();
  system.setEventAnchor(1, { x: 10, z: 20 });
  system.update(0.05, calmBoat, 0.05);
  const parked = system.getAnchors()[1];
  system.holdAnchor(5, 2);
  assert.equal(system.getEventAnchor().schoolId, 1);
  system.holdAnchor(1, 2);
  assert.equal(system.getEventAnchor(), null);
  system.update(0.05, calmBoat, 0.1);
  assert.equal(system.getAnchors()[1].x, parked.x);
  assert.equal(system.getAnchors()[1].z, parked.z);
  assert.equal(system.getAnchors()[1].hold, 1.95);
});

test('零时长或非法hold不取得停留权，不清除事件', async () => {
  const system = await eventSystem();
  system.setEventAnchor(1, { x: 10, z: 20 });
  for (const seconds of [0, -1, NaN, Infinity, undefined]) {
    system.holdAnchor(1, seconds);
    assert.equal(system.getEventAnchor().schoolId, 1);
  }
  system.holdAnchor(8, 2);
  assert.equal(system.getEventAnchor().schoolId, 1);
});

test('赶鱼接管优先于已有事件，未逃离时不被事件拉动，解除后继续事件', async () => {
  const system = await eventSystem();
  system.setEventAnchor(1, { x: 10, z: 20 });
  const before = system.getAnchors()[1];
  system.setHerdSchool(1);
  system.update(0.05, calmBoat, 0.05);
  assert.equal(system.getAnchors()[1].x, before.x);
  assert.equal(system.getAnchors()[1].z, before.z);
  assert.equal(system.getEventAnchor().schoolId, 1);
  system.setHerdSchool(null);
  system.update(0.05, calmBoat, 0.1);
  assert.ok(system.getAnchors()[1].x > before.x);
});

test('逃离群被赶鱼接管时仍只跟随真实群心，不跟随事件目标', async () => {
  const system = await eventSystem();
  system.setEventAnchor(1, { x: 90, z: 90 });
  const group = system.getSchoolFish(1);
  const before = system.getAnchors()[1];
  // 按现有模拟真实触发逃离，再验证原赶鱼分支；不把事件当作惊散原因。
  for (let frame = 1; frame <= 8; frame++) system.update(0.05, { x: -4, z: 11, heading: 0, speed: 6 }, frame * 0.05);
  assert.ok(group.some(fish => fish.state === 'flee'));
  system.setHerdSchool(1);
  const anchor = system.getAnchors()[1];
  const center = system.getSchoolStatus()[1];
  system.update(0.05, calmBoat, 0.45);
  const after = system.getAnchors()[1];
  near(after.x, anchor.x + (center.x - anchor.x) * HERD_ANCHOR_FOLLOW_RATE * 0.05);
  near(after.z, anchor.z + (center.z - anchor.z) * HERD_ANCHOR_FOLLOW_RATE * 0.05);
  assert.ok(before.x < 90);
});

test('reset清除事件槽、恢复锚点，之后可由其他群取得槽位', async () => {
  const system = await eventSystem();
  const initial = system.getAnchors();
  system.setEventAnchor(1, { x: 10, z: 20 });
  system.update(0.05, calmBoat, 0.05);
  system.reset();
  assert.equal(system.getEventAnchor(), null);
  assert.deepEqual(system.getAnchors(), initial);
  assert.equal(system.setEventAnchor(5, { x: 30, z: 10 }), true);
});

test('事件锚点移动仅使用safeDt，非法步长不推动锚点', async () => {
  for (const dt of [0, -1, NaN, Infinity, undefined]) {
    const system = await eventSystem();
    const before = system.getAnchors();
    system.setEventAnchor(1, { x: 10, z: 20 });
    system.update(dt, calmBoat, 0);
    assert.deepEqual(system.getAnchors(), before);
  }
});

for (const [name, count, expected] of [
  ['high', 15, ['2a4cf8439e2f07e6d5a603659e9f964edc545717069561cfb0511a9a98540707', '8cc5b1fde003de59667fbd668655cc5eb5b18eac03068544e48a6b5fc5e5f81c', '789a3bd4e3e0c649842a2d222ae7f1933b7b484c9a777a10994f04f53f20e02d']],
  ['mobile', 8, ['74f0c2adada62afd586a694274288143467534e2533c50cf1b78c948c8479dc0', '2feea48b7b7fbf1ddd0f94db85bd6a7674499cc75e52d8bd9e9d73836a0489c6', 'f20110745db3354de0839a7002ffb507061f5585315985f951a997f9c55c1c68']],
]) {
  test(`${name} 无事件时默认、赶鱼和hold轨迹与d70f2d7的120步快照逐位一致`, async () => {
    for (const [index, scenario] of ['default', 'herd', 'hold'].entries()) {
      const system = await eventSystem(count);
      const hash = createHash('sha256');
      for (let frame = 1; frame <= 120; frame++) {
        if (scenario !== 'default' && frame === 1) system.setHerdSchool(0);
        if (scenario === 'herd' && frame === 40) system.setHerdSchool(null);
        if (scenario === 'hold' && frame === 40) { system.holdAnchor(0, 0.5); system.setHerdSchool(null); }
        const boat = frame < 30 && scenario !== 'default' ? { x: -39, z: 32, heading: 0, speed: 6 } : calmBoat;
        system.update(1 / 30, boat, frame / 30);
        hash.update(JSON.stringify({ units: system.units.map(({ instance, ...fish }) => fish), anchors: system.getAnchors(), status: system.getSchoolStatus(), matrices: system.instancers.map(item => Array.from(item.mesh.instanceMatrix.array)), uTime: system.uTime.value }));
      }
      assert.equal(hash.digest('hex'), expected[index], scenario);
    }
  });

  test(`${name} 设置更新清理事件不增资源，保持${count}鱼每群和getSchoolStatus的id结构`, async () => {
    const world = new THREE.Scene();
    const system = await createFishSystem({ world, quality: { name, fishPerSchool: count }, rng: () => 0.5 });
    const meshes = system.instancers.map(item => item.mesh);
    const geometries = meshes.map(mesh => mesh.geometry);
    const materials = meshes.map(mesh => mesh.material);
    const nodes = [...world.children];
    const uniforms = materials.map(material => material.onBeforeCompile);
    for (let frame = 1; frame <= 120; frame++) {
      assert.equal(system.setEventAnchor(5, { x: 40 + frame / 120, z: 10 }), true);
      system.update(1 / 30, calmBoat, frame / 30);
      if (frame % 10 === 0) system.clearEventAnchor(5);
    }
    assert.equal(system.units.length, count * 6);
    assert.deepEqual(system.getSchoolStatus().map(group => group.count), Array(6).fill(count));
    assert.ok(system.getSchoolStatus().every(group => JSON.stringify(Object.keys(group)) === JSON.stringify(['id', 'x', 'z', 'count', 'alert', 'flee'])));
    assert.deepEqual(world.children, nodes);
    assert.deepEqual(system.instancers.map(item => item.mesh), meshes);
    assert.deepEqual(meshes.map(mesh => mesh.geometry), geometries);
    assert.deepEqual(meshes.map(mesh => mesh.material), materials);
    assert.deepEqual(materials.map(material => material.onBeforeCompile), uniforms);
    assert.equal(meshes.length, 2);
    assert.deepEqual(meshes.map(mesh => mesh.count), [count * 2, count * 4]);
  });
}
