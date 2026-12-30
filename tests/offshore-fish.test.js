import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  createFishSystem, planFishInstances, FISH_PROTOTYPES, FISH_SCHOOL_CENTERS,
  auditFishWater, constrainFishToWater, fishDisplayY, fishInstanceColor,
} from '../src/game/fish-school.js';
import { mulberry32 } from '../src/game/atmosphere.js';
import { ISLANDS } from '../src/game/scene.js';

const qualities = [['high', 15, 5], ['balanced', 10, 4], ['mobile', 8, 3]];
const calmBoat = { x: 999, z: 999, speed: 0, heading: 0 };
const make = (quality, offshore = true) => createFishSystem({
  world: new THREE.Scene(), quality, offshore, rng: mulberry32(17), islands: ISLANDS,
});

test('三档远海群出生、修复、活动和审计使用160边界，近岸保留98', async () => {
  for (const [name, fishPerSchool, added] of qualities) {
    const system = await make({ name, fishPerSchool });
    system.setOffshoreEnabled(true);
    const offshore = system.units.filter(f => f.schoolId >= 6);
    assert.equal(offshore.length, added * 3);
    assert.ok(offshore.every(f => Math.hypot(f.x, f.z) > 100), '出生不被钳回群岛');
    assert.equal(auditFishWater(system.units, ISLANDS).violations, 0);
    for (const fish of offshore) {
      Object.assign(fish, { x: 200, z: -180, y: -10 });
      constrainFishToWater(fish, ISLANDS);
      assert.equal(fish.x, 160);
      assert.equal(fish.z, -160);
      assert.equal(fishDisplayY(fish, ISLANDS), fish.y);
      assert.equal(auditFishWater([fish], ISLANDS).violations, 0);
      fish.x = 160.001;
      assert.ok(auditFishWater([fish], ISLANDS).violationSamples[0].reasons.includes('world-bounds'));
      Object.assign(fish, { x: NaN, z: Infinity, y: NaN });
      constrainFishToWater(fish, ISLANDS);
      assert.equal(auditFishWater([fish], ISLANDS).violations, 0, '非法坐标经安全点搜索修复');
    }
    const near = system.getSchoolFish(0)[0];
    Object.assign(near, { x: 120, z: -140 });
    constrainFishToWater(near, ISLANDS);
    assert.ok(Math.abs(near.x) <= 98 && Math.abs(near.z) <= 98);
    system.reset();
    let sawFlee = false;
    for (let frame = 1; frame <= 240; frame++) {
      const fish = system.getSchoolFish(6)[0];
      system.update(1 / 30, frame < 90 ? { x: fish.x, z: fish.z, speed: 6, heading: 0 } : calmBoat, frame / 30);
      sawFlee ||= system.getSchoolFish(6).some(f => f.state === 'flee');
      if (frame % 30 === 0) assert.equal(auditFishWater(system.units, ISLANDS).violations, 0);
    }
    assert.equal(sawFlee, true, '远海鱼保留受惊行为');
    assert.ok(system.getSchoolFish(6).every(f => f.z < -98));
  }
});
const stateOf = ({ instance, ...fish }) => ({ ...fish });
const matrixOf = fish => {
  const matrix = new THREE.Matrix4();
  fish.instance.mesh.getMatrixAt(fish.instanceIndex, matrix);
  return matrix.elements;
};

test('远海容量只由显式选项分配，三档追加实例且不改原型和六群常量', () => {
  assert.equal(FISH_SCHOOL_CENTERS.length, 6);
  assert.deepEqual(FISH_PROTOTYPES.map(p => p.schools), [[0, 4], [1, 2, 3, 5]]);
  for (const [name, fishPerSchool, added] of qualities) {
    const quality = { name, fishPerSchool };
    assert.deepEqual(planFishInstances(quality).map(p => p.count), [fishPerSchool * 2, fishPerSchool * 4]);
    const plan = planFishInstances(quality, { offshore: true });
    assert.deepEqual(plan.map(p => p.count), [fishPerSchool * 2 + added, fishPerSchool * 4 + added * 2]);
    assert.deepEqual(plan.map(p => p.schools), [[0, 4, 6], [1, 2, 3, 5, 7, 8]]);
  }
});

test('远海实例默认停用，开关同步模拟、绘制与稳定公开集合，普通构建不扩容', async () => {
  for (const [name, fishPerSchool, added] of qualities) {
    const quality = { name, fishPerSchool };
    const system = await make(quality);
    const units = system.units;
    const meshCounts = () => system.instancers.map(i => i.mesh.count);
    assert.equal(units.length, fishPerSchool * 6);
    assert.deepEqual(meshCounts(), [fishPerSchool * 2, fishPerSchool * 4]);
    assert.deepEqual(system.instancers.map(i => i.mesh.instanceMatrix.count), [fishPerSchool * 2 + added, fishPerSchool * 4 + added * 2]);
    assert.equal(system.getSchoolStatus().length, 6);
    assert.equal(system.getAllSchoolStatus().length, 9);
    const hidden = system.getSchoolFish(6)[0];
    const before = stateOf(hidden);
    system.update(1 / 30, calmBoat, 1 / 30);
    assert.deepEqual(stateOf(hidden), before, '未启用的远海鱼不推进');
    assert.equal(system.setOffshoreEnabled(true), true);
    assert.equal(system.units, units);
    assert.equal(units.length, fishPerSchool * 6 + added * 3);
    assert.equal(system.getStats().total, units.length);
    assert.deepEqual(meshCounts(), [fishPerSchool * 2 + added, fishPerSchool * 4 + added * 2]);
    assert.deepEqual(system.getAllSchoolStatus().slice(6).map(s => s.count), [added, added, added]);
    assert.equal(system.getSchoolStatus().length, 6);
    for (const fish of units.filter(f => f.schoolId >= 6)) {
      assert.ok(fish.instanceIndex >= (fish.schoolId === 6 ? fishPerSchool * 2 : fishPerSchool * 4));
    }
    system.update(1 / 30, calmBoat, 2 / 30);
    assert.notDeepEqual(stateOf(hidden), before, '启用后正常推进');
    assert.equal(system.setOffshoreEnabled(false), false);
    assert.equal(system.units, units);
    assert.equal(units.length, fishPerSchool * 6);
    assert.equal(system.getStats().total, fishPerSchool * 6);
    assert.deepEqual([...new Set(units.map(f => f.schoolId))], [0, 1, 2, 3, 4, 5]);
    assert.deepEqual(meshCounts(), [fishPerSchool * 2, fishPerSchool * 4]);
    const ordinary = await make(quality, false);
    assert.equal(ordinary.setOffshoreEnabled(true), false);
    assert.equal(ordinary.getAllSchoolStatus().length, 6);
    assert.equal(ordinary.units.length, fishPerSchool * 6);
  }
});

test('原六群在预留远海容量时仍按旧随机流与实例索引逐位推进', async () => {
  const quality = { name: 'high', fishPerSchool: 15 };
  const system = await make(quality), control = await make(quality, false);
  for (let frame = 0; frame < 90; frame++) {
    if (frame === 30) system.setOffshoreEnabled(true);
    if (frame === 60) system.setOffshoreEnabled(false);
    const near = system.units.filter(f => f.schoolId < 6);
    assert.deepEqual(near.map(stateOf), control.units.map(stateOf));
    assert.deepEqual(near.map(matrixOf), control.units.map(matrixOf));
    system.update(1 / 30, calmBoat, frame / 30);
    control.update(1 / 30, calmBoat, frame / 30);
  }
});

test('远海6银7橙8靛沿用对应近岸色系和同一个体颜色规则', async () => {
  const system = await make({ name: 'mobile', fishPerSchool: 8 });
  for (const [id, colorSchoolId] of [[6, 0], [7, 5], [8, 3]]) {
    for (const fish of system.getSchoolFish(id)) {
      const expected = fishInstanceColor(colorSchoolId, fish.seed);
      assert.deepEqual(fishInstanceColor(id, fish.seed), expected);
      const actual = new THREE.Color();
      fish.instance.mesh.getColorAt(fish.instanceIndex, actual);
      assert.ok(actual.distanceTo ? actual.distanceTo(expected) < 1e-6 : Math.abs(actual.r - expected.r) + Math.abs(actual.g - expected.g) + Math.abs(actual.b - expected.b) < 1e-6);
    }
  }
});

test('远海拒绝赶鱼、hold和事件目标，时段规则只作用原六群', async () => {
  const quality = { name: 'mobile', fishPerSchool: 8 };
  const system = await make(quality), control = await make(quality);
  system.setOffshoreEnabled(true); control.setOffshoreEnabled(true);
  for (const id of [6, 7, 8]) {
    system.setHerdSchool(id);
    assert.equal(system.getHerdSchool(), null);
    system.holdAnchor(id, 10);
    assert.equal(system.getAnchors()[id].hold, 0);
    assert.equal(system.setEventAnchor(id, { x: 0, z: -140 }), false);
    assert.equal(system.clearEventAnchor(id), false);
    system.setEcoRules({ activity: 0.5, alert: 1.2, neutralSchoolId: id });
    assert.equal(system.getEcoRules().neutralSchoolId, null);
  }
  for (let frame = 1; frame <= 90; frame++) {
    const fish = control.getSchoolFish(6)[0];
    const boat = frame < 30 ? { x: fish.x + 5, z: fish.z, speed: 0, heading: 0 } : calmBoat;
    system.update(1 / 30, boat, frame / 30);
    control.update(1 / 30, boat, frame / 30);
  }
  assert.deepEqual(system.units.filter(f => f.schoolId >= 6).map(stateOf), control.units.filter(f => f.schoolId >= 6).map(stateOf));
  assert.notDeepEqual(system.getSchoolFish(1).map(stateOf), control.getSchoolFish(1).map(stateOf));
});

test('reset恢复隐藏和启用的全部鱼初态与矩阵，保持公开数组和启停选择', async () => {
  const system = await make({ name: 'high', fishPerSchool: 15 });
  system.setOffshoreEnabled(true);
  const units = system.units;
  const all = [...units];
  const initial = all.map(stateOf), matrices = all.map(matrixOf), anchors = system.getAnchors();
  for (let frame = 1; frame <= 90; frame++) {
    const fish = system.getSchoolFish(7)[0];
    system.update(1 / 30, { x: fish.x, z: fish.z, speed: 6, heading: 0 }, frame / 30);
  }
  system.setOffshoreEnabled(false);
  for (const fish of all) { fish.seed = -1; fish.phase = 999; fish.reactionDelay = 99; fish.instanceIndex = 0; }
  system.reset();
  assert.equal(system.units, units);
  assert.equal(units.length, 90);
  assert.deepEqual(all.map(stateOf), initial);
  assert.deepEqual(all.map(matrixOf), matrices);
  assert.deepEqual(system.getAnchors(), anchors);
  assert.equal(system.uTime.value, 0);
  system.setOffshoreEnabled(true);
  system.update(1 / 30, calmBoat, 1 / 30);
  system.reset();
  assert.equal(units.length, 105);
  assert.deepEqual(all.map(stateOf), initial);
  assert.equal(auditFishWater(units, ISLANDS).violations, 0);
});
