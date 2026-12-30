import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeineFish, stepSeineFish } from '../src/game/seine-fish.js';
import { Group, Matrix4 } from 'three';
import { auditFishWater, createFishSystem } from '../src/game/fish-school.js';
import { ISLANDS } from '../src/game/scene.js';

const farBoat = { x: -30, z: -110, speed: 0, heading: Math.PI };
const idle = { phase: 'idle', nodes: [] };
const preview = { phase: 'preview', nodes: [] };
const meanX = fish => fish.reduce((sum, f) => sum + f.x, 0) / fish.length;

test('异地渔场保持本地漂移中心，靠岸鱼不会跨入不足水深', () => {
  const center = { x: -115, z: 4 };
  const fish = createSeineFish(center);
  assert.ok(fish.every(f => Math.hypot(f.x - center.x, f.z - center.z) < 6));
  const boat = { x: -150, z: 20, speed: 0, heading: 0 };
  for (let i = 0; i < 540; i++) {
    stepSeineFish(fish, { dt: 1/60, boat, state: idle, drift: 0.6, getWaterDepth: x => x < -106 ? 3.5 : .2 });
    assert.ok(fish.every(f => f.x < -106));
  }
  assert.ok(fish[0].anchor.x > -110 && fish[0].anchor.x <= -109);
});

test('只把标准鱼样本写入所选渔场的既有实例槽', async () => {
  const world = new Group(), quality = { name: 'mobile', fishPerSchool: 8 };
  const system = await createFishSystem({ world, quality, rng: () => .5 });
  const matrix = new Matrix4();
  const positions = id => system.getSchoolFish(id).map(f => {
    f.instance.mesh.getMatrixAt(f.instanceIndex, matrix);
    return [matrix.elements[12], matrix.elements[14]];
  });
  const original = Array.from({ length: 6 }, (_, id) => positions(id));
  const fish = createSeineFish({ x: 32, z: 16 });
  system.setSeineFish(fish, 5);
  assert.deepEqual(positions(0), original[0]);
  assert.deepEqual(positions(5), fish.slice(0, 8).map(f => [Math.fround(f.x), Math.fround(f.z)]));
  system.setSeineFish(null);
  assert.deepEqual(positions(5), original[5]);
  assert.equal(world.children.length, 2);
});

test('三档原实例只抽样显示第一群，不跑额外 boids，解绑和复位恢复原鱼', async () => {
  for (const fishPerSchool of [15,10,8]) {
    const world = new Group();
    const system = await createFishSystem({ world, quality: { fishPerSchool }, offshore: true });
    const fish = createSeineFish();
    const slots = system.getSchoolFish(0);
    const matrix = new Matrix4();
    const matrixZ = i => {
      slots[i].instance.mesh.getMatrixAt(slots[i].instanceIndex, matrix);
      return matrix.elements[14];
    };
    const oldZ = matrixZ(0), before = structuredClone(fish);
    system.setSeineFish(fish);
    system.update(.05, farBoat, .05);
    assert.deepEqual(fish, before);
    assert.ok(slots.every(f => f.age === 0));
    assert.ok(system.getSchoolFish(1).every(f => f.age > 0));
    assert.equal(slots.length, fishPerSchool);
    assert.equal(system.units.length, fishPerSchool * 6);
    assert.equal(world.children.length, 2);
    assert.equal(system.instancers.reduce((n, i) => n + i.mesh.count, 0), fishPerSchool * 6);
    for (let i = 0; i < fishPerSchool; i++) assert.ok(Math.abs(matrixZ(i) - fish[i].z) < 1e-5);
    system.setSeineFish(null);
    assert.equal(matrixZ(0), oldZ);
    system.setSeineFish(fish);
    system.reset();
    system.update(.05, farBoat, .05);
    assert.ok(matrixZ(0) > -98 && slots[0].age > 0);
  }
});

test('重试给出同一组独立的 15 个样本；空闲与预览可辨相反水流，固定群不迁走', () => {
  const samples = createSeineFish();
  const retry = createSeineFish();
  assert.equal(samples.length, 15);
  assert.equal(new Set(samples.map(f => f.id)).size, 15);
  assert.deepEqual(samples, retry);
  assert.notEqual(samples[0], retry[0]);
  assert.equal(auditFishWater(samples, ISLANDS).violations, 0);
  const x = [];
  for (const drift of [-0.6, -0.4, -0.2, 0, 0.2, 0.4, 0.6]) {
    const fish = createSeineFish();
    for (let i = 0; i < 200; i++) {
      stepSeineFish(fish, { dt: 0.05, boat: farBoat, state: i < 100 ? idle : preview, drift });
    }
    x.push(meanX(fish));
    assert.ok(fish.every(f => f.z < -98 && f.y >= -2.2 && f.y <= -0.45));
    assert.equal(auditFishWater(fish, ISLANDS).violations, 0);
  }
  assert.ok(Math.abs(x[3]) < 0.8);
  for (let i = 0; i < x.length; i++) assert.ok(Math.abs(x[i] - x[3] - (i - 3) * 2) < 0.1);
});

test('长时间看水流与贴船驱赶都不会把鱼赶出半径 25 的深水试场；暂停不动', () => {
  const fish = createSeineFish();
  for (let i = 0; i < 1800; i++) {
    const boat = i < 1000 ? farBoat : { x: fish[0].x - 1, z: fish[0].z, speed: 4.5, heading: 0 };
    stepSeineFish(fish, { dt: 0.05, boat, state: preview, drift: 0.6 });
    assert.ok(fish.every(f => Math.hypot(f.x, f.z + 110) <= 25));
  }
  assert.equal(auditFishWater(fish, ISLANDS).violations, 0);
  const before = structuredClone(fish);
  for (const dt of [NaN, -1, 0]) stepSeineFish(fish, { dt, boat: farBoat, state: preview, drift: -0.6 });
  assert.deepEqual(fish, before);
});

function crossingFish(x = -0.2, vx = 7, z = -110) {
  const f = createSeineFish()[0];
  Object.assign(f, { x, z, vx, vz: 0, homeX: x, homeZ: z });
  return [f];
}

function sweep(fish, nodes, phase = 'setting', events = { contacts: 0, escapes: [] }) {
  const boat = { x: fish[0].x - Math.sign(fish[0].vx) * 2, z: fish[0].z, speed: 4.5, heading: 0 };
  let length = 0;
  for (let i = 1; i < nodes.length; i++) length += Math.hypot(nodes[i].x - nodes[i - 1].x, nodes[i].z - nodes[i - 1].z);
  stepSeineFish(fish, { dt: 0.05, boat, events, state: { phase, nodes, length } });
  return events;
}

test('7 单位/秒扫掠首先撞到最近的有限网段，反向并锁定其两端，延长线不挡鱼', () => {
  const nodes = [{ x: 0.1, z: -112 }, { x: 0.1, z: -108 }, { x: 0, z: -108 }, { x: 0, z: -112 }];
  const fish = crossingFish();
  assert.deepEqual(sweep(fish, nodes), { contacts: 1, escapes: [] });
  assert.ok(fish[0].vx < 0 && fish[0].x < 0 && fish[0].x > -0.2);
  assert.deepEqual(nodes.map(n => Boolean(n.locked)), [false, false, true, true]);
  const free = crossingFish(-0.2, 7, -107);
  assert.deepEqual(sweep(free, nodes), { contacts: 0, escapes: [] });
  assert.ok(free[0].x > 0.1);
});

test('落网时对已经铺下的网段也做扫掠', () => {
  const fish = crossingFish();
  assert.equal(sweep(fish, [{ x: 0, z: -112 }, { x: 0, z: -108 }], 'deploying').contacts, 1);
  assert.ok(fish[0].x < 0);
});

const eastGap = () => [
  { x: 0, z: -115 }, { x: -10, z: -115 }, { x: -10, z: -105 }, { x: 0, z: -105 },
];

test('收底与待收网时闭合连接段也挡鱼，不能按缺口再漏鱼', () => {
  for (const phase of ['pursing', 'closed']) {
    const fish = crossingFish();
    const nodes = eastGap();
    assert.deepEqual(sweep(fish, nodes, phase), { contacts: 1, escapes: [] });
    assert.ok(fish[0].x < 0 && fish[0].vx < 0);
    assert.ok(nodes[0].locked && nodes.at(-1).locked);
  }
});

test('缺口仅记录真实由内向外穿越时的交点和方位，同一鱼去重，反向入网和外侧经过不报', () => {
  for (const nodes of [eastGap(), eastGap().reverse()]) {
    const events = sweep(crossingFish(), nodes);
    assert.equal(events.contacts, 0);
    assert.equal(events.escapes.length, 1);
    const { id, x, z, side } = events.escapes[0];
    assert.equal(id, crossingFish()[0].id);
    assert.ok(Math.abs(x) < 1e-6 && Math.abs(z + 110) < 0.05);
    assert.equal(side, '东');
    sweep(crossingFish(), nodes, 'setting', events);
    assert.equal(events.escapes.length, 1);
    assert.equal(sweep(crossingFish(0.2, -7), nodes).escapes.length, 0);
    assert.equal(sweep(crossingFish(-0.2, 7, -104), nodes).escapes.length, 0);
    assert.equal(sweep(crossingFish(), nodes, 'preview').escapes.length, 0);
    assert.equal(sweep(crossingFish(), [nodes[0], { x: -2, z: -110 }, nodes.at(-1)]).escapes.length, 0,
      '刚铺出的浅弧与假想弦不能算逃出');
  }
});

test('候选鱼随收网进度向真实起点等比收拢，靠回期间同一进度不重复收缩', () => {
  const fish = crossingFish(-2);
  const state = { phase: 'hauling', nodes: eastGap(), progress: 0.5, candidateIds: [fish[0].id] };
  const events = { contacts: 0, escapes: [] };
  for (let i = 0; i < 3; i++) {
    stepSeineFish(fish, { dt: 0.05, boat: farBoat, state, drift: -0.6, events });
    assert.equal(fish[0].x, -1);
    assert.equal(fish[0].z, -112.5);
  }
  state.progress = 0.75;
  stepSeineFish(fish, { dt: 0.05, boat: farBoat, state, drift: -0.6, events });
  assert.equal(fish[0].x, -0.5);
  assert.equal(fish[0].z, -113.75);
  assert.deepEqual(events, { contacts: 0, escapes: [] });
});
