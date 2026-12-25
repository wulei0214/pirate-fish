import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import {
  WAKE_FOAM_CAPACITY,
  WAKE_FOAM_Y,
  WAKE_FOAM_MIN_DIAMETER,
  WAKE_FOAM_MAX_DIAMETER,
  WAKE_FOAM_MIN_LIFETIME,
  WAKE_FOAM_MAX_LIFETIME,
  WAKE_FOAM_BREAK_DISTANCE,
  WAKE_FOAM_MAX_SPREAD,
  WAKE_FOAM_THREE_SPEED,
  WAKE_FOAM_COLORS,
  WAKE_SPLASH_MIN_SPEED,
  WAKE_SPLASH_DISTANCE,
  WAKE_SPLASH_MIN_SIZE,
  WAKE_SPLASH_MAX_SIZE,
  WAKE_SPLASH_MIN_LIFETIME,
  WAKE_SPLASH_MAX_LIFETIME,
  WAKE_TRAIL_OPACITY_A,
  WAKE_TRAIL_BASE_OPACITY,
  WAKE_VARIANT_DEFAULT,
  createWakeFoamSystem,
  applyWakeVariant,
  normalizeWakeVariant,
} from '../src/game/wake-foam.js';
import { createWakeTrail, updateWakeTrail } from '../src/game/boat-feedback.js';

const DT = 1 / 60;
const close = (actual, expected, eps = 1e-6, message = '') => {
  assert.ok(Math.abs(actual - expected) <= eps, `${message}: expected ${expected}, got ${actual}`);
};
const boatAt = (x = 0, z = 0, speed = 3, heading = 0) => ({ x, z, heading, speed, roll: 0, pitch: 0 });
const straightPoints = (count, { x = 0, z = 0, step = 0.28, startTime = 0, dt = 0.05 } = {}) => Array.from(
  { length: count },
  (_, index) => ({ x, z: z + index * step, time: startTime + index * dt }),
);
const wakePuffs = system => system.getStats().emitted - system.getStats().splashes;

// 逐帧追加采样点（每个点出现后，前一个点才拥有“下一邻点”并生成）；返回每个点实际生成的泡沫枚数。
function feedOneByOne(system, boat, { count = 24, step = 0.28, dt = 0.05, startTime = 0 } = {}) {
  const points = [];
  const deltas = [];
  let now = startTime;
  for (let i = 0; i < count; i += 1) {
    points.push({ x: 0, z: i * step, time: now });
    const before = wakePuffs(system);
    system.update(points, now, boat);
    deltas.push(wakePuffs(system) - before);
    now += dt;
  }
  return { points, deltas, now: now - dt };
}

test('1. 使用单个 InstancedMesh：共享几何/材质 + 逐实例 alpha 注入 + 不投影', () => {
  const world = new THREE.Scene();
  const system = createWakeFoamSystem({ world, seed: 7 });
  const { mesh } = system;
  assert.equal(mesh.isInstancedMesh, true);
  assert.equal(world.children.length, 1, '只向 world 加入一个网格');
  assert.equal(world.children[0], mesh);
  let meshCount = 0;
  world.traverse(object => { if (object.isMesh) meshCount += 1; });
  assert.equal(meshCount, 1, '不为单颗泡沫创建 Mesh');

  // 共享几何：CircleGeometry(0.5, 8) 放平（y=0）、半径 0.5、8 个三角
  assert.equal(mesh.geometry.type, 'CircleGeometry');
  const position = mesh.geometry.attributes.position;
  assert.equal(position.count, 10);
  for (let i = 0; i < position.count; i += 1) {
    close(position.getY(i), 0, 1e-6, `flat y@${i}`);
    const radius = Math.hypot(position.getX(i), position.getZ(i));
    assert.ok(radius <= 0.5 + 1e-6, `radius@${i}`);
    if (radius > 1e-6) close(radius, 0.5, 1e-6, `rim radius@${i}`);
  }
  assert.equal(mesh.geometry.index.count, 24, '8 三角/实例');

  // 共享材质
  assert.equal(mesh.material.isMeshBasicMaterial, true);
  assert.equal(mesh.material.transparent, true);
  assert.equal(mesh.material.depthWrite, false);
  assert.equal(mesh.castShadow, false);
  assert.equal(mesh.receiveShadow, false);

  // 逐实例透明度：InstancedBufferAttribute + onBeforeCompile 注入 + customProgramCacheKey
  const alpha = mesh.geometry.attributes.instanceAlpha;
  assert.equal(alpha.isInstancedBufferAttribute, true);
  assert.equal(alpha.count, WAKE_FOAM_CAPACITY);
  assert.equal(alpha.itemSize, 1);
  assert.equal(typeof mesh.material.onBeforeCompile, 'function');
  const shader = {
    vertexShader: '#include <common>\n#include <begin_vertex>',
    fragmentShader: '#include <common>\n#include <color_fragment>',
  };
  mesh.material.onBeforeCompile(shader);
  assert.match(shader.vertexShader, /attribute float instanceAlpha;/);
  assert.match(shader.vertexShader, /vFoamAlpha = instanceAlpha;/);
  assert.match(shader.fragmentShader, /varying float vFoamAlpha;/);
  assert.match(shader.fragmentShader, /diffuseColor\.a \*= vFoamAlpha;/);
  assert.equal(typeof mesh.material.customProgramCacheKey, 'function');
  assert.ok(mesh.material.customProgramCacheKey().length > 0);

  // 颜色浅白/淡青白，不是高不透明纯白
  assert.ok(WAKE_FOAM_COLORS.length >= 3);
  for (const hex of WAKE_FOAM_COLORS) {
    assert.notEqual(hex, 0xffffff, 'no pure white instance color');
    const r = (hex >> 16) & 0xff;
    const g = (hex >> 8) & 0xff;
    const b = hex & 0xff;
    assert.ok(r >= 0xd8 && g >= 0xe8 && b >= 0xf0, `pale color ${hex.toString(16)}`);
    assert.ok(r <= b && g <= b, `cyan-white ${hex.toString(16)}`);
  }
  assert.ok(mesh.instanceColor, 'per-instance color set');
});

test('2. 容量固定 128：实例缓冲、对象池与 mesh.count 不随发射增长', () => {
  const system = createWakeFoamSystem({ seed: 3 });
  assert.equal(WAKE_FOAM_CAPACITY, 128);
  assert.equal(system.capacity, 128);
  assert.equal(system.mesh.count, 128);
  assert.equal(system.mesh.instanceMatrix.count, 128);
  assert.equal(system.mesh.geometry.attributes.instanceAlpha.count, 128);
  assert.equal(system.mesh.instanceColor.count, 128);
  // 发射远超容量的采样点
  const points = straightPoints(200);
  system.update(points, 1, boatAt(0, 0, 3));
  const stats = system.getStats();
  assert.equal(stats.capacity, 128);
  assert.equal(system.capacity, 128);
  assert.equal(system.mesh.count, 128);
  assert.equal(system.mesh.instanceMatrix.count, 128);
  assert.equal(system.mesh.geometry.attributes.instanceAlpha.count, 128);
  assert.equal(system.mesh.instanceColor.count, 128);
  assert.ok(stats.active <= 128);
  assert.ok(stats.active === 128, 'pool filled but not exceeded');
});

test('3. 每个采样点只生成一次（采样点对象引用稳定，WeakSet 去重）', () => {
  const system = createWakeFoamSystem({ seed: 5 });
  const points = straightPoints(10);
  const boat = boatAt(0, 0, 3);
  system.update(points, 1, boat);
  const stats = system.getStats();
  assert.equal(stats.pointsGenerated, 9, '尾点等待下一邻点；前 9 个点各生成一次');
  assert.equal(stats.dropped, 0);
  const particles = system.getParticles();
  for (let i = 0; i < 9; i += 1) {
    const count = particles.filter(p => Math.abs(p.originZ - points[i].z) < 1e-9 && Math.abs(p.originX - points[i].x) < 1e-9).length;
    assert.ok(count >= 2 && count <= 3, `point ${i} puffs ${count}`);
  }
  const lastCount = particles.filter(p => Math.abs(p.originZ - points[9].z) < 1e-9).length;
  assert.equal(lastCount, 0, '没有有效邻点的尾点先等待');
  // 重复传入同一批点（同一引用 / 数组副本）都不再生成
  system.update(points, 1.1, boat);
  system.update([...points], 1.2, boat);
  system.update(points, 1.3, boat);
  assert.equal(system.getStats().emitted, stats.emitted);
  assert.equal(system.getStats().pointsGenerated, 9);
  // 尾点仍留在数组中，等待有效下一邻点
  assert.ok(system.getStats().emitted > 0);
});

test('4. 每采样点 2–3 枚；速度 > 4.5 时固定 2 枚', () => {
  // 速度 ≤ 4.5：2–3 枚
  const slow = createWakeFoamSystem({ seed: 11 });
  const slowDeltas = feedOneByOne(slow, boatAt(0, 0, 4.0), { count: 24 }).deltas;
  const slowPerPoint = slowDeltas.slice(1);
  assert.equal(slowPerPoint.length, 23);
  for (const delta of slowPerPoint) assert.ok(delta >= 2 && delta <= 3, `slow puffs ${delta}`);
  assert.ok(slowPerPoint.some(delta => delta === 3), '≤4.5 时存在 3 枚的点');
  assert.ok(slowPerPoint.some(delta => delta === 2), '≤4.5 时存在 2 枚的点');
  // 主泡沫直径 0.15–0.45，大小不一
  const slowParticles = slow.getParticles().filter(p => p.kind === 'wake');
  assert.ok(slowParticles.length > 0);
  for (const p of slowParticles) {
    assert.ok(p.baseSize >= WAKE_FOAM_MIN_DIAMETER - 1e-9 && p.baseSize <= WAKE_FOAM_MAX_DIAMETER + 1e-9, `diameter ${p.baseSize}`);
  }
  assert.ok(slowParticles.some(p => p.baseSize > 0.32), 'has larger puffs');
  assert.ok(slowParticles.some(p => p.baseSize < 0.2), 'has smaller puffs');
  // 速度 = 4.5 仍属于 2–3 枚
  const edge = createWakeFoamSystem({ seed: 11 });
  const edgeDeltas = feedOneByOne(edge, boatAt(0, 0, 4.5), { count: 20 }).deltas.slice(1);
  for (const delta of edgeDeltas) assert.ok(delta >= 2 && delta <= 3);
  // 速度 > 4.5：固定 2 枚
  const fast = createWakeFoamSystem({ seed: 11 });
  const fastDeltas = feedOneByOne(fast, boatAt(0, 0, 6.5), { count: 24 }).deltas.slice(1);
  assert.equal(fastDeltas.length, 23);
  for (const delta of fastDeltas) assert.equal(delta, 2, 'speed > 4.5 → exactly 2 puffs');
  assert.ok(WAKE_FOAM_THREE_SPEED === 4.5);
});

test('5. 左右形成 V 形：每点两侧都有泡沫，且横向张开量随年龄增大', () => {
  const system = createWakeFoamSystem({ seed: 13 });
  const boat = boatAt(0, 0, 3);
  const points = [];
  let now = 0;
  for (let i = 0; i < 12; i += 1) {
    points.push({ x: 0, z: i * 0.28, time: now });
    system.update(points, now, boat);
    now += 0.05;
  }
  const particles = system.getParticles().filter(p => p.kind === 'wake');
  assert.ok(particles.length > 0);
  const origins = new Map();
  for (const p of particles) {
    const key = `${p.originX.toFixed(3)},${p.originZ.toFixed(3)}`;
    if (!origins.has(key)) origins.set(key, []);
    origins.get(key).push(p);
  }
  assert.ok(origins.size >= 10, `generated origins ${origins.size}`);
  for (const group of origins.values()) {
    assert.ok(group.some(p => p.side === 1), 'right side puff');
    assert.ok(group.some(p => p.side === -1), 'left side puff');
    for (const p of group) {
      // 直航 +z：局部切线 (0,1)，局部法线 (1,0)；左右位置沿法线
      close(p.normalX, 1, 1e-6);
      close(p.normalZ, 0, 1e-6);
      close(p.x - p.originX, p.normalX * p.side * p.offset, 1e-6, 'lateral offset x');
      close(p.z - p.originZ, p.normalZ * p.side * p.offset, 1e-6, 'lateral offset z');
      assert.ok(p.offset <= WAKE_FOAM_MAX_SPREAD + 1e-9);
      assert.ok(p.side !== 0 || p.offset === 0, 'center puff stays on centerline');
    }
  }
  // 更早出生的粒子横向张开量 > 最新出生的粒子（V 形随时间张开）
  const spread = list => list.reduce((sum, p) => sum + Math.abs(p.x - p.originX), 0) / list.length;
  const births = [...new Set(particles.map(p => p.birth))].sort((a, b) => a - b);
  assert.ok(births.length >= 3);
  const oldest = particles.filter(p => p.birth === births[0] && p.side !== 0);
  const newest = particles.filter(p => p.birth === births[births.length - 1] && p.side !== 0);
  assert.ok(spread(oldest) > spread(newest), `old ${spread(oldest)} vs new ${spread(newest)}`);
});

test('6. 弯道局部法线由前后邻点求得（不使用船头方向）', () => {
  const system = createWakeFoamSystem({ seed: 17 });
  const radius = 10;
  const angleStep = 0.028;
  const count = 14;
  const points = Array.from({ length: count }, (_, i) => {
    const angle = i * angleStep;
    return { x: Math.sin(angle) * radius, z: Math.cos(angle) * radius - radius, time: i * 0.05 };
  });
  // 故意给与航迹无关的船头方向（0），证明法线来自邻点而不是 heading。
  system.update(points, 0.8, boatAt(0, 0, 3, 0));
  const particles = system.getParticles().filter(p => p.kind === 'wake');
  assert.ok(particles.length >= (count - 1) * 2);
  for (let i = 0; i < count - 1; i += 1) {
    const point = points[i];
    const prev = i > 0 ? points[i - 1] : null;
    const next = points[i + 1];
    let dx;
    let dz;
    if (prev) {
      dx = next.x - prev.x;
      dz = next.z - prev.z;
    } else {
      dx = next.x - point.x;
      dz = next.z - point.z;
    }
    const length = Math.hypot(dx, dz);
    const expectedX = dz / length;
    const expectedZ = -dx / length;
    const group = particles.filter(p => Math.abs(p.originX - point.x) < 1e-9 && Math.abs(p.originZ - point.z) < 1e-9);
    assert.ok(group.length >= 2, `point ${i} has puffs`);
    for (const p of group) {
      close(p.normalX, expectedX, 1e-6, `normal x @${i}`);
      close(p.normalZ, expectedZ, 1e-6, `normal z @${i}`);
      close(p.normalX * dx + p.normalZ * dz, 0, 1e-6, `normal ⟂ local tangent @${i}`);
      close(p.x - p.originX, p.normalX * p.side * p.offset, 1e-6, `lateral x @${i}`);
      close(p.z - p.originZ, p.normalZ * p.side * p.offset, 1e-6, `lateral z @${i}`);
    }
    // 弯道后段法线明显偏离船头方向对应的法线 (1, 0)
    if (i >= 8) {
      const p = group[0];
      assert.ok(Math.abs(p.normalX - 1) + Math.abs(p.normalZ) > 0.1, `heading-independent normal @${i}`);
    }
  }
  // 不同位置的局部法线不同（沿弯道旋转）
  const normals = new Set(particles.map(p => `${p.normalX.toFixed(3)},${p.normalZ.toFixed(3)}`));
  assert.ok(normals.size >= 5, 'normals follow the curved path');
});

test('7. 横向扩散随年龄增大，且不超过 1.6', () => {
  const system = createWakeFoamSystem({ seed: 19 });
  const boat = boatAt(0, 0, 3);
  const points = straightPoints(10);
  system.update(points, 0.5, boat);
  const start = system.getParticles();
  let maxOffset = 0;
  for (const p of start) {
    assert.ok(p.offsetMax <= WAKE_FOAM_MAX_SPREAD + 1e-9, `offsetMax ${p.offsetMax}`);
    maxOffset = Math.max(maxOffset, p.offset);
  }
  const sample = start.find(p => p.side !== 0);
  assert.ok(sample);
  let previous = sample.offset;
  let grew = false;
  for (let step = 1; step <= 8; step += 1) {
    const now = 0.5 + step * 0.2;
    system.update([], now, boat);
    const current = system.getParticles().find(p => p.index === sample.index && p.kind === 'wake' && Math.abs(p.birth - sample.birth) < 1e-9);
    if (!current) break;
    assert.ok(current.offset >= previous - 1e-9, 'offset non-decreasing with age');
    if (current.offset > previous) grew = true;
    assert.ok(current.offset <= WAKE_FOAM_MAX_SPREAD + 1e-9, `offset ${current.offset} ≤ 1.6`);
    close(current.x - current.originX, current.normalX * current.side * current.offset, 1e-6);
    maxOffset = Math.max(maxOffset, current.offset);
    previous = current.offset;
  }
  assert.ok(grew, 'offset grows with age');
  assert.ok(maxOffset <= WAKE_FOAM_MAX_SPREAD + 1e-9);
  // 大量样本：确实存在接近上限的扩散（不是永远很小），且没有超过 1.6
  const many = createWakeFoamSystem({ seed: 23 });
  many.update(straightPoints(40), 0.5, boat);
  let observedMax = 0;
  for (const p of many.getParticles()) observedMax = Math.max(observedMax, p.offsetMax);
  assert.ok(observedMax > 1.4 && observedMax <= WAKE_FOAM_MAX_SPREAD + 1e-9, `observed max ${observedMax}`);
});

test('8. 随年龄变淡、略微变小；实例矩阵与 instanceAlpha 同步', () => {
  const system = createWakeFoamSystem({ seed: 29 });
  const boat = boatAt(0, 0, 3);
  system.update(straightPoints(4), 0.4, boat);
  const first = system.getParticles().find(p => p.kind === 'wake' && p.side !== 0);
  assert.ok(first);
  close(first.y, WAKE_FOAM_Y, 1e-9, 'foam height');
  let previousAlpha = Infinity;
  let previousSize = Infinity;
  let samples = 0;
  for (let step = 0; step <= 7; step += 1) {
    const now = 0.4 + step * 0.2;
    system.update([], now, boat);
    const current = system.getParticles().find(p => p.index === first.index && p.kind === 'wake' && Math.abs(p.birth - first.birth) < 1e-9);
    if (!current) break;
    samples += 1;
    assert.ok(current.alpha < previousAlpha, 'alpha strictly decreases');
    assert.ok(current.size < previousSize, 'size strictly decreases');
    assert.ok(current.alpha > 0 && current.alpha <= current.alphaPeak + 1e-9);
    assert.ok(current.size > 0 && current.size <= current.baseSize + 1e-9);
    assert.ok(current.size >= current.baseSize * 0.55, 'size shrinks only slightly');
    previousAlpha = current.alpha;
    previousSize = current.size;
    // 实例缓冲与粒子状态一致
    const alphaArray = system.mesh.geometry.attributes.instanceAlpha.array;
    close(alphaArray[current.index], current.alpha, 1e-6, 'instanceAlpha attribute');
    const matrix = system.mesh.instanceMatrix.array;
    const base = current.index * 16;
    // 列主序：列 0 = (e0, e1, e2) 模长 = x 缩放；列 2 = (e8, e9, e10) 模长 = z 缩放。
    const scaleX = Math.hypot(matrix[base + 0], matrix[base + 2]);
    const scaleZ = Math.hypot(matrix[base + 8], matrix[base + 10]);
    close(scaleX, current.size, 1e-5, 'matrix x scale = size');
    close(scaleZ, current.size * current.ellipse, 1e-5, 'matrix z scale = size × ellipse');
    close(matrix[base + 12], current.x, 1e-5, 'matrix x');
    close(matrix[base + 13], current.y, 1e-5, 'matrix y');
    close(matrix[base + 14], current.z, 1e-5, 'matrix z');
  }
  assert.ok(samples >= 5, `age samples ${samples}`);
  assert.ok(previousAlpha < first.alphaPeak && previousSize < first.baseSize);
});

test('9. 主泡沫寿命 1.5–2.2 s，到期即回收', () => {
  const system = createWakeFoamSystem({ seed: 31 });
  const boat = boatAt(0, 0, 3);
  system.update(straightPoints(30), 0.5, boat);
  const lives = [];
  let now = 0.5;
  const collect = () => {
    for (const p of system.getParticles()) if (p.kind === 'wake') lives.push(p.life);
  };
  collect();
  for (let step = 1; step <= 10; step += 1) {
    now += 0.1;
    system.update([], now, boat);
    collect();
  }
  assert.ok(lives.length > 40, `lives ${lives.length}`);
  for (const life of lives) {
    assert.ok(life >= WAKE_FOAM_MIN_LIFETIME - 1e-9 && life <= WAKE_FOAM_MAX_LIFETIME + 1e-9, `life ${life}`);
  }
  assert.ok(Math.min(...lives) < 1.7, 'has short-lived puffs');
  assert.ok(Math.max(...lives) > 2.0, 'has long-lived puffs');
  // 到期回收：寿命前存活、寿命后消失
  const tracked = system.getParticles().find(p => p.kind === 'wake');
  assert.ok(tracked);
  const before = tracked.birth + tracked.life - 0.02;
  const after = tracked.birth + tracked.life + 0.02;
  assert.ok(before > now);
  system.update([], before, boat);
  const aliveBefore = system.getParticles().some(p => p.index === tracked.index && p.birth === tracked.birth && p.kind === 'wake');
  assert.equal(aliveBefore, true, 'alive just before lifetime');
  system.update([], after, boat);
  const aliveAfter = system.getParticles().some(p => p.index === tracked.index && p.birth === tracked.birth && p.kind === 'wake');
  assert.equal(aliveAfter, false, 'recycled at lifetime');
});

test('10. 停船后 2.5 秒内所有泡沫消散、网格隐藏、不再发射', () => {
  const system = createWakeFoamSystem({ seed: 37 });
  const state = createWakeTrail();
  const boat = boatAt(0, 0, 4.5);
  let now = 0;
  for (let i = 0; i < 180; i += 1) {
    boat.z += boat.speed * DT;
    now += DT;
    system.update(updateWakeTrail(state, boat, now), now, boat);
  }
  const moving = system.getStats();
  assert.ok(moving.active > 0 && moving.visible === true);
  boat.speed = 0;
  const emittedAtStop = system.getStats().emitted;
  const stopTime = now;
  let hiddenAt = null;
  for (let i = 0; i < 150; i += 1) {
    now += DT;
    system.update(updateWakeTrail(state, boat, now), now, boat);
    const stats = system.getStats();
    if (stats.active === 0 && stats.visible === false) {
      hiddenAt = now - stopTime;
      break;
    }
  }
  assert.ok(hiddenAt !== null && hiddenAt <= 2.5 + 1e-9, `hidden after ${hiddenAt}s`);
  const stopped = system.getStats();
  assert.equal(stopped.active, 0);
  assert.equal(stopped.visible, false);
  assert.equal(system.mesh.visible, false);
  assert.equal(system.getParticles().length, 0);
  assert.equal(stopped.emitted, emittedAtStop, '停船后不再发射新泡沫');
});

test('11. 池满时拒绝新增并计数 dropped，容量与实例数不增长', () => {
  const system = createWakeFoamSystem({ seed: 41 });
  const boat = boatAt(0, 0, 3);
  system.update(straightPoints(120), 1, boat);
  const stats = system.getStats();
  assert.equal(stats.pointsGenerated, 119);
  assert.equal(stats.emitted, 128, 'pool filled exactly to capacity');
  assert.equal(stats.active, 128);
  assert.equal(stats.capacity, 128);
  assert.ok(stats.dropped > 0, 'excess puffs are rejected and counted');
  assert.equal(stats.emitted + stats.dropped, stats.dropped + 128);
  assert.equal(system.getParticles().length, 128);
  assert.equal(system.mesh.count, 128);
  assert.equal(system.mesh.instanceMatrix.count, 128);
  assert.equal(system.mesh.geometry.attributes.instanceAlpha.count, 128);
  // 继续新增采样点：活动数仍为 128，dropped 继续累加，容量不增长
  const droppedBefore = stats.dropped;
  system.update(straightPoints(160), 1.05, boat);
  const after = system.getStats();
  assert.equal(after.active, 128);
  assert.equal(after.capacity, 128);
  assert.equal(after.emitted, 128, 'no new puff accepted while full');
  assert.ok(after.dropped > droppedBefore);
  assert.equal(system.getParticles().length, 128);
  assert.equal(system.mesh.count, 128);
  // 时间推进到寿命之外：全部回收，容量仍不变
  system.update([], 4, boat);
  const cleared = system.getStats();
  assert.equal(cleared.active, 0);
  assert.equal(cleared.visible, false);
  assert.equal(cleared.capacity, 128);
  assert.equal(system.mesh.count, 128);
});

test('12. 同输入同种子结果一致；逻辑不读系统时钟/全局随机', () => {
  const run = seed => {
    const system = createWakeFoamSystem({ seed });
    const boat = boatAt(0, 0, 4);
    const points = [];
    let now = 0;
    for (let i = 0; i < 40; i += 1) {
      boat.z += boat.speed * DT;
      now += DT;
      if (i % 2 === 0) points.push({ x: 0, z: boat.z - 2.6, time: now });
      system.update(points, now, boat);
    }
    return {
      stats: system.getStats(),
      particles: system.getParticles(),
      matrix: Array.from(system.mesh.instanceMatrix.array),
      alpha: Array.from(system.mesh.geometry.attributes.instanceAlpha.array),
    };
  };
  const a = run(97);
  const b = run(97);
  assert.deepEqual(a.particles, b.particles);
  assert.deepEqual(a.stats, b.stats);
  assert.deepEqual(a.matrix, b.matrix);
  assert.deepEqual(a.alpha, b.alpha);
  const c = run(98);
  assert.notDeepEqual(a.particles, c.particles, 'different seed produces different foam');
  const source = readFileSync(new URL('../src/game/wake-foam.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /Math\.random|Date\.now|performance\.now|new Date\b/, 'time/random only via parameters/seed');
});

test('13. 无效输入（NaN、非数组、空数组、无效点）不污染状态', () => {
  const system = createWakeFoamSystem({ seed: 43 });
  const boat = boatAt(0, 0, 3);
  const snapshot = () => JSON.stringify(system.getStats());
  const initial = snapshot();
  // NaN 时间：完全不改动
  assert.doesNotThrow(() => system.update(straightPoints(4), NaN, boat));
  assert.equal(snapshot(), initial);
  assert.equal(system.getParticles().length, 0);
  // 非数组 / null / undefined / 类数组：不抛错、不生成
  for (const bad of [null, undefined, 'oops', 42, { length: 3 }]) {
    assert.doesNotThrow(() => system.update(bad, 1, boat));
    assert.equal(snapshot(), initial, `bad input ${String(bad)}`);
  }
  // 含 NaN 坐标/时间/字符串坐标/空元素的点：不生成、不写入 NaN
  const dirty = [
    { x: NaN, z: 0, time: 1 },
    { x: 0, z: NaN, time: 1 },
    { x: 0, z: 0.28, time: NaN },
    { x: 0, z: 0.56, time: 1 },
    null,
    { x: '0', z: 0.84, time: 1 },
  ];
  assert.doesNotThrow(() => system.update(dirty, 1.1, boat));
  assert.equal(snapshot(), initial, 'invalid points do not emit');
  // 空数组：不生成，只允许推进已有粒子
  system.update([], 1.2, boat);
  assert.equal(system.getStats().emitted, 0);
  // 之后的有效输入照常工作，且状态里没有 NaN
  system.update(straightPoints(5, { startTime: 1.3 }), 1.3, boat);
  const stats = system.getStats();
  assert.ok(stats.emitted >= 8);
  for (const value of Object.values(stats)) {
    assert.ok(!(typeof value === 'number' && Number.isNaN(value)));
  }
  for (const p of system.getParticles()) {
    for (const key of ['x', 'y', 'z', 'originX', 'originZ', 'normalX', 'normalZ', 'offset', 'size', 'baseSize', 'alpha', 'alphaPeak', 'life', 'age', 'birth']) {
      assert.ok(Number.isFinite(p[key]), `${key} finite`);
    }
  }
  for (const value of system.mesh.geometry.attributes.instanceAlpha.array) assert.ok(Number.isFinite(value));
  for (const value of system.mesh.instanceMatrix.array) assert.ok(Number.isFinite(value));
});

test('14. 不修改船状态与采样点（冻结对象可安全调用）', () => {
  const system = createWakeFoamSystem({ seed: 47 });
  const boat = Object.freeze({ x: 3, z: -2, heading: 0.7, speed: 4.5, roll: 0.1, pitch: -0.05 });
  const points = Object.freeze(straightPoints(8).map(p => Object.freeze(p)));
  const snapshot = JSON.stringify(boat);
  let now = 0.5;
  for (let i = 0; i < 60; i += 1) {
    assert.doesNotThrow(() => system.update(points, now, boat));
    now += DT;
  }
  assert.equal(JSON.stringify(boat), snapshot);
  assert.equal(points.length, 8);
  for (const p of points) assert.deepEqual(Object.keys(p).sort(), ['time', 'x', 'z']);
  const stats = system.getStats();
  assert.ok(stats.emitted > 0);
  assert.ok(stats.splashes > 0, 'high speed emits splashes without writing boat');
  const source = readFileSync(new URL('../src/game/wake-foam.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /boat(?:\.|\?\.)[A-Za-z_]+\s*=[^=]/, 'module never assigns to boat fields');
});

test('15. 旧采样点不重复生成（长时间航行累计 + 重复更新）', () => {
  const system = createWakeFoamSystem({ seed: 53 });
  const state = createWakeTrail();
  const boat = boatAt(0, 0, 3);
  let now = 0;
  const sampled = new Set();
  let lastWake = 0;
  for (let i = 0; i < 12 / DT; i += 1) {
    boat.z += boat.speed * DT;
    now += DT;
    const points = updateWakeTrail(state, boat, now);
    for (const p of points) sampled.add(p);
    system.update(points, now, boat);
    const wake = wakePuffs(system);
    const delta = wake - lastWake;
    assert.ok(delta === 0 || (delta >= 2 && delta <= 3), `per-update wake delta ${delta}`);
    lastWake = wake;
  }
  const stats = system.getStats();
  assert.ok(stats.pointsGenerated > 100, `generated ${stats.pointsGenerated}`);
  assert.equal(stats.pointsGenerated, sampled.size - 1, 'all sampled points except the pending tail generated once');
  assert.ok(wakePuffs(system) >= stats.pointsGenerated * 2);
  assert.ok(wakePuffs(system) <= stats.pointsGenerated * 3);
  assert.ok(state.points.length > 0, 'old points retained within 2.8 s trail lifetime');
  // 停船后重复传入旧点/数组副本/推进时间：旧点不再生成
  boat.speed = 0;
  const before = system.getStats().emitted;
  system.update(state.points, now + 0.01, boat);
  system.update([...state.points], now + 0.02, boat);
  system.update(state.points, now + 0.5, boat);
  assert.equal(system.getStats().emitted, before, 'old points never emit twice');
  assert.equal(system.getStats().pointsGenerated, stats.pointsGenerated);
});

test('16. aboveWater === true；首帧前创建、紧随尾迹更新、不进入水下 Pass', () => {
  const system = createWakeFoamSystem({ seed: 59 });
  assert.equal(system.mesh.userData.aboveWater, true);
  assert.equal(system.getStats().aboveWater, true);
  // water.js 水下 Pass 首帧扫描：aboveWater 网格进入 dryMeshes 并被临时隐藏
  const water = readFileSync(new URL('../src/game/water.js', import.meta.url), 'utf8');
  assert.match(water, /object\.userData\.aboveWater === true/);
  assert.match(water, /pass\.dryMeshes\.push\(object\)/);
  const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  // 初始化早于 start() / 首次渲染（模块顶层，在 splash 系统之后）
  const created = main.indexOf('createWakeFoamSystem({ world, seed:');
  assert.ok(created > 0);
  assert.ok(created < main.indexOf('window.__pirateGame ='), 'created at module init');
  assert.ok(created < main.indexOf('async function start()'), 'created before start()');
  assert.ok(main.indexOf('const splashSystem = createSplashSystem') < created, 'created right after splash system');
  // updateBoat 中紧随 updateBoatWakeTrail 之后，使用同一 time 与同一 points 数组
  const trailCall = main.indexOf('updateBoatWakeTrail(boatObject.userData.wakeTrail, updateWakeTrail(boatWakeTrail, boat, time), time);');
  const foamCall = main.indexOf('wakeFoam.update(boatWakeTrail.points, time, boat);');
  assert.ok(trailCall > 0 && foamCall > trailCall, 'foam update follows trail update');
  assert.equal(main.indexOf('updateBoatWakeTrail(', trailCall + 1), -1, 'existing trail update statement not duplicated/rewritten');
  // debug 状态字段（供 Worker-C 证据脚本）
  assert.match(main, /getWakeFoamState: \(\) => \(\{/);
  assert.match(main, /variant: wakeVariant,/);
  assert.match(main, /trailVisible:/);
  assert.match(main, /trailOpacity:/);
  assert.match(main, /getWakeFoamParticles: \(\) => wakeFoam\.getParticles\(\)/);
  assert.equal(WAKE_VARIANT_DEFAULT, 'b');
  assert.match(main, /let wakeVariant = WAKE_VARIANT_DEFAULT;/);
});

test('17. 无活跃粒子时网格隐藏；A/B 方案（默认 B 隐藏尾带、A 尾带 0.30）', () => {
  const system = createWakeFoamSystem({ seed: 61 });
  // 速度 ≤ 2.5：本用例只验证可见性，不让水花参与。
  const boat = boatAt(0, 0, 2);
  assert.equal(system.mesh.visible, false);
  system.update([], 0, boat);
  assert.equal(system.mesh.visible, false);
  system.update([{ x: 0, z: 0, time: 0 }], 0.1, boat);
  assert.equal(system.mesh.visible, false, 'single isolated point waits');
  system.update(straightPoints(3), 0.2, boat);
  assert.equal(system.mesh.visible, true);
  assert.ok(system.getStats().active > 0);
  system.update([], 3, boat);
  assert.equal(system.mesh.visible, false);
  assert.equal(system.getStats().active, 0);
  // A/B 方案：默认 B = 隐藏尾带（尾浪臂随父级隐藏），材质 opacity 保持基准 0.78；
  // A = 保留尾带并压到 0.30（0.25–0.35），可随时切回对照。
  const trail = { visible: true, material: { opacity: WAKE_TRAIL_BASE_OPACITY } };
  assert.equal(WAKE_VARIANT_DEFAULT, 'b');
  assert.equal(normalizeWakeVariant('a'), 'a');
  assert.equal(normalizeWakeVariant('b'), 'b');
  assert.equal(normalizeWakeVariant('nonsense'), 'a');
  // 默认值（B）应用后：尾带隐藏、opacity 保持 0.78（更新接口仍在 main 中每帧调用）
  assert.equal(applyWakeVariant(trail, WAKE_VARIANT_DEFAULT), true);
  assert.equal(trail.visible, false);
  assert.equal(trail.material.opacity, WAKE_TRAIL_BASE_OPACITY);
  // 切回 A 对照：尾带可见、opacity 0.30
  assert.equal(applyWakeVariant(trail, 'a'), true);
  assert.equal(trail.visible, true);
  assert.ok(trail.material.opacity >= 0.25 && trail.material.opacity <= 0.35);
  assert.equal(trail.material.opacity, WAKE_TRAIL_OPACITY_A);
  // 再切回 B：隐藏并恢复基准 opacity
  applyWakeVariant(trail, 'b');
  assert.equal(trail.visible, false);
  assert.equal(trail.material.opacity, WAKE_TRAIL_BASE_OPACITY);
  assert.equal(applyWakeVariant(null, 'a'), false);
  // main.js debug 接线
  const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /setWakeVariant: variant => \{/);
  assert.match(main, /getWakeVariant: \(\) => wakeVariant/);
  assert.match(main, /applyWakeVariant\(\);/);
  assert.match(main, /import \{ createWakeFoamSystem, applyWakeVariant as applyWakeTrailVariant, normalizeWakeVariant, WAKE_VARIANT_DEFAULT \}/);
  assert.match(main, /applyWakeTrailVariant\(boatObject\?\.userData\.wakeTrail \?\? null, wakeVariant\)/);
});

test('18. 船侧水花只在 speed > 2.5 时按航行距离发射（每 1.2 单位至多一次）', () => {
  const boat = boatAt(0, 0, 0);
  const state = createWakeTrail();
  // 静止/低速（≤ 2.5）：不发射水花
  for (const speed of [0, 1.2, 2.4, WAKE_SPLASH_MIN_SPEED]) {
    const system = createWakeFoamSystem({ seed: 67 });
    boat.speed = speed;
    let now = 0;
    for (let i = 0; i < 600; i += 1) {
      boat.z += speed * DT;
      now += DT;
      system.update(updateWakeTrail(state, boat, now), now, boat);
    }
    assert.equal(system.getStats().splashes, 0, `no splash at speed ${speed}`);
    assert.ok(system.getStats().activeWake > 0 || speed === 0);
    state.points.length = 0;
    state.lastSample = null;
  }
  // 高速：按距离发射；相邻两次水花间隔 ≥ 1.2 单位
  const system = createWakeFoamSystem({ seed: 71 });
  const runState = createWakeTrail();
  boat.speed = 3.0;
  boat.x = 0;
  boat.z = 0;
  boat.heading = 0.4;
  const emissions = [];
  const seen = new Set();
  const splashSamples = [];
  let now = 0;
  let distance = 0;
  const forwardX = Math.sin(boat.heading);
  const forwardZ = Math.cos(boat.heading);
  for (let i = 0; i < 600; i += 1) {
    const step = boat.speed * DT;
    boat.x += forwardX * step;
    boat.z += forwardZ * step;
    distance += step;
    now += DT;
    const before = system.getStats().splashes;
    system.update(updateWakeTrail(runState, boat, now), now, boat);
    const after = system.getStats();
    if (after.splashes > before) emissions.push({ distance });
    for (const p of system.getParticles()) {
      if (p.kind !== 'splash') continue;
      const key = `${p.index}:${p.birth}`;
      if (seen.has(key)) continue;
      seen.add(key);
      splashSamples.push({ ...p, boatX: boat.x, boatZ: boat.z });
    }
  }
  assert.ok(emissions.length >= 20, `splashes ${emissions.length}`);
  for (let i = 1; i < emissions.length; i += 1) {
    assert.ok(emissions[i].distance - emissions[i - 1].distance >= WAKE_SPLASH_DISTANCE - 1e-6, 'at most one per 1.2 units');
  }
  assert.ok(splashSamples.length >= emissions.length);
  for (const p of splashSamples) {
    assert.ok(p.baseSize >= WAKE_SPLASH_MIN_SIZE - 1e-9 && p.baseSize <= WAKE_SPLASH_MAX_SIZE + 1e-9, `splash size ${p.baseSize}`);
    assert.ok(p.size <= WAKE_SPLASH_MAX_SIZE + 1e-9);
    assert.ok(p.life >= WAKE_SPLASH_MIN_LIFETIME - 1e-9 && p.life <= WAKE_SPLASH_MAX_LIFETIME + 1e-9, `splash life ${p.life}`);
    assert.ok(p.life < WAKE_FOAM_MIN_LIFETIME, 'splash lifetime shorter than main wake');
    // 位于船侧/船尾附近：后向 ≥ 1.0，距船 1.0–3.0，不遮挡船体
    const dx = p.originX - p.boatX;
    const dz = p.originZ - p.boatZ;
    const ahead = dx * forwardX + dz * forwardZ;
    assert.ok(ahead <= -1.0, `splash not in front (ahead=${ahead})`);
    const dist = Math.hypot(dx, dz);
    assert.ok(dist >= 1.0 && dist <= 3.0, `splash near side/stern (dist=${dist})`);
  }
});

test('19. 速度 6.5 连续航行 10 秒（含水花）没有丢弃，容量不溢出', () => {
  const system = createWakeFoamSystem({ seed: 73 });
  const state = createWakeTrail();
  const boat = boatAt(0, 0, 6.5);
  let now = 0;
  let maxActive = 0;
  let sawDropped = false;
  let sawSplash = false;
  for (let i = 0; i < 600; i += 1) {
    boat.z += boat.speed * DT;
    now += DT;
    system.update(updateWakeTrail(state, boat, now), now, boat);
    const stats = system.getStats();
    maxActive = Math.max(maxActive, stats.active);
    if (stats.dropped > 0) sawDropped = true;
    if (stats.splashes > 0) sawSplash = true;
    assert.ok(stats.active <= 128, `active ${stats.active}`);
  }
  const stats = system.getStats();
  assert.equal(sawDropped, false, 'no drops during 10 s at 6.5');
  assert.equal(stats.dropped, 0);
  assert.ok(sawSplash, 'side splashes emitted at 6.5');
  assert.ok(stats.splashes > 30, `splashes ${stats.splashes}`);
  assert.ok(stats.emitted > 400, `emitted ${stats.emitted}`);
  assert.ok(stats.pointsGenerated > 200, `points ${stats.pointsGenerated}`);
  assert.ok(stats.active > 40 && stats.active < 128, `steady active ${stats.active}`);
  assert.ok(maxActive <= 128);
  assert.equal(stats.capacity, 128);
  assert.equal(system.mesh.count, 128);
  assert.equal(system.getParticles().length, stats.active);
});

test('20. 停航再启动不跨断口生成（旧尾点不跨断口求切线/不生成）', () => {
  const system = createWakeFoamSystem({ seed: 79 });
  const state = createWakeTrail();
  const boat = boatAt(0, 0, 4);
  let now = 0;
  // 第一段：正常航行
  for (let i = 0; i < 120; i += 1) {
    boat.z += boat.speed * DT;
    now += DT;
    system.update(updateWakeTrail(state, boat, now), now, boat);
  }
  const oldPoints = state.points.slice();
  assert.ok(oldPoints.length > 10);
  const oldSet = new Set(oldPoints);
  const oldLast = oldPoints[oldPoints.length - 1];
  // 停航 0.5 s：旧点保留，不产生新点
  boat.speed = 0;
  for (let i = 0; i < 30; i += 1) {
    now += DT;
    system.update(updateWakeTrail(state, boat, now), now, boat);
  }
  const emittedAtStop = system.getStats().emitted;
  assert.ok(state.points.length > 0, 'old points retained during the pause');
  // 在远处重新起步：距旧尾点 3（> 1 断口、< 12 使 boat-feedback 保留旧点并追加新点）
  boat.z = oldLast.z + 3 + 2.6;
  boat.speed = 4;
  const newSeen = new Set();
  let newFirst = null;
  for (let i = 0; i < 30; i += 1) {
    boat.z += boat.speed * DT;
    now += DT;
    const points = updateWakeTrail(state, boat, now);
    for (const p of points) {
      if (oldSet.has(p) || newSeen.has(p)) continue;
      newSeen.add(p);
      if (!newFirst) newFirst = p;
    }
    system.update(points, now, boat);
  }
  assert.ok(newFirst, 'new chain appended while old points are retained');
  const gap = Math.hypot(newFirst.x - oldLast.x, newFirst.z - oldLast.z);
  assert.ok(gap > WAKE_FOAM_BREAK_DISTANCE, `gap ${gap} > 1`);
  assert.ok(gap < 12, 'boat-feedback kept the old points');
  const particles = system.getParticles();
  const at = point => particles.filter(p => Math.abs(p.originX - point.x) < 1e-9 && Math.abs(p.originZ - point.z) < 1e-9);
  // 断口前的旧尾点只有 prev、没有有效 next：不生成，也不跨断口求切线
  assert.equal(at(oldLast).length, 0, 'old tail point must not generate across the gap');
  // 旧链最后一个已生成点保持旧链法线（直航 +z → (1,0)）
  const oldSecondLast = oldPoints[oldPoints.length - 2];
  const oldGroup = at(oldSecondLast);
  assert.ok(oldGroup.length >= 2, 'old chain keeps its own foam');
  for (const p of oldGroup) {
    close(p.normalX, 1, 1e-6);
    close(p.normalZ, 0, 1e-6);
  }
  // 新链起点在下一新点出现后生成，法线来自新链方向 (1,0)，不混入旧链方向
  const newGroup = at(newFirst);
  assert.ok(newGroup.length >= 2, 'new chain start generates once its next point arrives');
  for (const p of newGroup) {
    close(p.normalX, 1, 1e-6);
    close(p.normalZ, 0, 1e-6);
    assert.ok(p.side !== 0 || p.offset === 0);
  }
  // 断口两侧没有任何泡沫的 origin 落在断口之间的虚空里
  for (const p of particles) {
    const inGap = p.originZ > oldLast.z + 1e-6 && p.originZ < newFirst.z - 1e-6;
    assert.equal(inGap, false, `no foam origin inside the gap (z=${p.originZ})`);
  }
  assert.ok(system.getStats().emitted > emittedAtStop, 'restart resumes emitting on the new chain');
});
