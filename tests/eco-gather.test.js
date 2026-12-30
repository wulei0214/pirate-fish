import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ISLANDS } from '../src/game/scene.js';
import { FISH_SCHOOL_CENTERS } from '../src/game/fish-school.js';
import { shoreDistanceAt } from '../src/game/seabed-field.js';
import {
  GATHER_FEED_END,
  GATHER_GATHER_END,
  GATHER_MIN_SHORE_DISTANCE,
  GATHER_PHASE_END,
  GATHER_SEARCH_RADIUS,
  gatherTarget,
  resolveGatherCenter,
} from '../src/game/eco-gather.js';

// ECO-GATHER-01 B1：聚集中心与圆周锚点纯函数（不接入主循环）。

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

test('ECO-GATHER-01: gather constants match the task window and constraints', () => {
  assert.equal(GATHER_MIN_SHORE_DISTANCE, 4);
  assert.equal(GATHER_SEARCH_RADIUS, 8);
  assert.equal(GATHER_GATHER_END, 12);
  assert.equal(GATHER_FEED_END, 33);
  assert.equal(GATHER_PHASE_END, 45);
});

test('ECO-GATHER-01: resolveGatherCenter keeps qualified school centres unchanged', () => {
  for (const schoolId of [1, 2, 4, 5]) {
    const [x, z] = FISH_SCHOOL_CENTERS[schoolId];
    assert.ok(shoreDistanceAt(x, z, ISLANDS) >= 4, `school ${schoolId} is already ≥ 4 from shore`);
    const school = { id: schoolId, x, z, count: 15, alert: 0, flee: 0 };
    const frozen = Object.freeze({ ...school });
    const resolved = resolveGatherCenter(frozen, ISLANDS);
    assert.deepEqual(resolved, { x, z }, `school ${schoolId} keeps its centre`);
    assert.deepEqual(Object.keys(resolved).sort(), ['x', 'z'], 'returns a plain water point');
    assert.equal(frozen.x, x);
    assert.equal(frozen.z, z);
  }
});

test('ECO-GATHER-01: resolveGatherCenter moves the near-shore school 3 to the nearest qualified water', () => {
  const [bx, bz] = FISH_SCHOOL_CENTERS[3]; // (10, -7)，离岸约 0.8 格，不满足 ≥ 4
  assert.ok(shoreDistanceAt(bx, bz, ISLANDS) < 4, 'school 3 really starts inside the 4-unit shore band');
  const resolved = resolveGatherCenter({ x: bx, z: bz }, ISLANDS);
  assert.ok(resolved, 'school 3 must resolve to a qualified point');
  assert.ok(Number.isFinite(resolved.x) && Number.isFinite(resolved.z));
  assert.ok(Math.abs(resolved.x) <= 98 && Math.abs(resolved.z) <= 98, 'inside the event-anchor bounds');
  assert.ok(shoreDistanceAt(resolved.x, resolved.z, ISLANDS) >= 4 - 1e-9, 'resolved point is at least 4 units from shore');
  const moved = distance(resolved, { x: bx, z: bz });
  assert.ok(moved > 0.5 && moved <= 8 + 1e-9, `move stays within the 8-unit search radius (moved ${moved.toFixed(3)})`);
  assert.ok(moved >= 2, `cannot reach shore ≥ 4 by moving less than ~3.2 units (moved ${moved.toFixed(3)})`);
  // 最近性核验：返回点内侧 0.5 格的圆周上（720 个方向）不存在合格点。
  const inner = moved - 0.5;
  for (let i = 0; i < 720; i += 1) {
    const angle = (i / 720) * Math.PI * 2;
    const x = bx + Math.cos(angle) * inner;
    const z = bz + Math.sin(angle) * inner;
    assert.ok(shoreDistanceAt(x, z, ISLANDS) < 4, `no qualified point ${inner.toFixed(2)} from school 3`);
  }
});

test('ECO-GATHER-01: all five event schools 1–5 resolve to qualified points within 8 units', () => {
  for (const schoolId of [1, 2, 3, 4, 5]) {
    const [x, z] = FISH_SCHOOL_CENTERS[schoolId];
    const resolved = resolveGatherCenter({ x, z }, ISLANDS);
    assert.ok(resolved, `school ${schoolId} resolves`);
    assert.ok(Number.isFinite(resolved.x) && Number.isFinite(resolved.z));
    assert.ok(shoreDistanceAt(resolved.x, resolved.z, ISLANDS) >= 4 - 1e-9, `school ${schoolId} is ≥ 4 from shore`);
    assert.ok(distance(resolved, { x, z }) <= 8 + 1e-9, `school ${schoolId} moves at most 8 units`);
    assert.ok(Math.abs(resolved.x) <= 98 && Math.abs(resolved.z) <= 98);
  }
});

test('ECO-GATHER-01: resolveGatherCenter returns null when no qualified point exists within 8 units', () => {
  // 特大岛：任意方向 8 格内离岸距离都远小于 4。
  const hugeIsland = [{ x: 0, z: 0, radius: 300, type: 'rock' }];
  assert.equal(resolveGatherCenter({ x: 0, z: 0 }, hugeIsland), null);
  // 真实群岛外侧、靠近世界边界：8 格内找不到 ±98 以内的合格点（107 - 8 = 99 > 98）。
  assert.equal(resolveGatherCenter({ x: 107, z: 0 }, ISLANDS), null);
  // 104 出发 8 格内还能碰到 98 的边界：若返回点则必须在界内且合格。
  const edge = resolveGatherCenter({ x: 104, z: 0 }, ISLANDS);
  assert.ok(edge, 'boundary case still resolves inside ±98');
  assert.ok(Math.abs(edge.x) <= 98 && Math.abs(edge.z) <= 98);
  assert.ok(shoreDistanceAt(edge.x, edge.z, ISLANDS) >= 4);
});

test('ECO-GATHER-01: resolveGatherCenter rejects invalid inputs without throwing', () => {
  for (const bad of [null, undefined, 42, 'school', {}, { x: NaN, z: 0 }, { x: 0, z: Infinity }, { x: '0', z: 1 }]) {
    assert.equal(resolveGatherCenter(bad, ISLANDS), null, `bad school: ${JSON.stringify(bad)}`);
  }
  for (const badIslands of [null, undefined, [], 'islands', {}, [{ x: 0, z: 0, radius: 0, type: 'rock' }], [{ x: NaN, z: 0, radius: 10, type: 'rock' }], [{ x: 0, z: 0, radius: 10 }], [{ x: 0, z: 0, radius: 10, type: '' }]]) {
    assert.equal(resolveGatherCenter({ x: 10, z: -7 }, badIslands), null, `bad islands: ${JSON.stringify(badIslands)}`);
  }
  // 无 type 的岛会被 shoreDistanceAt 跳过（距离恒为 Infinity），不得据此把任意点判为合格。
  assert.equal(resolveGatherCenter({ x: 30, z: 30 }, [{ x: 0, z: 0, radius: 10 }]), null);
});

test('ECO-GATHER-01: gatherTarget moves on a circle whose radius ramps up, holds, and returns to zero', () => {
  const center = Object.freeze({ x: 12.5, z: -8.25 });
  const options = Object.freeze({ radius: 2, period: 8 });
  const at = elapsed => gatherTarget(center, elapsed, options);
  assert.deepEqual(at(0), { x: center.x, z: center.z }, 'starts at the centre');
  // 0–12 秒线性渐增（半径系数 elapsed / 12）。
  for (const t of [1, 3, 6, 9, 11.4]) {
    const point = at(t);
    assert.ok(Math.abs(distance(point, center) - 2 * (t / 12)) < 1e-9, `gathering radius at ${t}s`);
  }
  // 12–33 秒保持满半径。
  for (const t of [12, 15, 20, 26.5, 33]) {
    const point = at(t);
    assert.ok(Math.abs(distance(point, center) - 2) < 1e-9, `feeding radius at ${t}s`);
  }
  // 33–45 秒线性收回。
  for (const t of [35, 39, 42, 44.4]) {
    const point = at(t);
    assert.ok(Math.abs(distance(point, center) - 2 * ((45 - t) / 12)) < 1e-9, `dispersal radius at ${t}s`);
  }
  assert.deepEqual(at(45), { x: center.x, z: center.z }, 'ends back at the centre');
  // 范围外始终返回中心，形状与输入一致的新对象。
  for (const t of [-0.001, -5, 45.001, 100, 1e6]) {
    assert.deepEqual(at(t), { x: center.x, z: center.z }, `outside 0–45 returns the centre (t=${t})`);
  }
  const a = at(14);
  const b = at(14);
  assert.deepEqual(a, b);
  assert.notEqual(a, b, 'each call returns a fresh point');
});

test('ECO-GATHER-01: gatherTarget follows angle 2π·elapsed/period deterministically', () => {
  const center = { x: 0, z: 0 };
  // t=12, period=8 → angle 3π → (-r, 0)
  assert.ok(Math.abs(gatherTarget(center, 12, { radius: 2, period: 8 }).x - (-2)) < 1e-9);
  assert.ok(Math.abs(gatherTarget(center, 12, { radius: 2, period: 8 }).z) < 1e-9);
  // t=14, period=8 → angle 3.5π → (0, -r)
  const quarter = gatherTarget(center, 14, { radius: 1.5, period: 8 });
  assert.ok(Math.abs(quarter.x) < 1e-9);
  assert.ok(Math.abs(quarter.z - (-1.5)) < 1e-9);
  // t=20: period 8 → angle 5π → (-r, 0)；period 10 → angle 4π → (+r, 0)
  const p8 = gatherTarget(center, 20, { radius: 2, period: 8 });
  const p10 = gatherTarget(center, 20, { radius: 2, period: 10 });
  assert.ok(Math.abs(p8.x - (-2)) < 1e-9 && Math.abs(p8.z) < 1e-9);
  assert.ok(Math.abs(p10.x - 2) < 1e-9 && Math.abs(p10.z) < 1e-9);
  // 同一输入重复调用结果逐位一致（无状态、无随机）。
  const options = { radius: 1, period: 8 };
  for (let t = 0; t <= 45; t += 0.75) {
    assert.deepEqual(gatherTarget(center, t, options), gatherTarget(center, t, options));
  }
  // 全程不超过给定半径。
  for (let t = 0; t <= 45; t += 0.25) {
    const point = gatherTarget(center, t, options);
    assert.ok(distance(point, center) <= 1 + 1e-9, `radius never exceeds 1 at ${t}s`);
  }
});

test('ECO-GATHER-01: gatherTarget returns null for invalid inputs', () => {
  const center = { x: 1, z: 2 };
  const options = { radius: 1, period: 8 };
  for (const badCenter of [null, undefined, {}, { x: NaN, z: 0 }, { x: 0, z: Infinity }, { x: '1', z: 2 }]) {
    assert.equal(gatherTarget(badCenter, 10, options), null, `bad center: ${JSON.stringify(badCenter)}`);
  }
  for (const badElapsed of [NaN, Infinity, -Infinity, '10', undefined, null]) {
    assert.equal(gatherTarget(center, badElapsed, options), null, `bad elapsed: ${String(badElapsed)}`);
  }
  for (const badOptions of [null, undefined, {}, { radius: 1 }, { period: 8 }, { radius: 0, period: 8 }, { radius: -1, period: 8 }, { radius: 1, period: 0 }, { radius: 1, period: -8 }, { radius: NaN, period: 8 }, { radius: 1, period: Infinity }, { radius: '1', period: 8 }]) {
    assert.equal(gatherTarget(center, 10, badOptions), null, `bad options: ${JSON.stringify(badOptions)}`);
  }
  // 非法输入不修改调用方对象。
  const frozenCenter = Object.freeze({ x: 1, z: 2 });
  const frozenOptions = Object.freeze({ radius: 1.5, period: 10 });
  assert.ok(gatherTarget(frozenCenter, 20, frozenOptions));
});

test('ECO-GATHER-01: the pure module stays unimported by the game loop and free of DOM/three/storage', () => {
  const source = read('src/game/eco-gather.js');
  assert.doesNotMatch(source, /from 'three'/);
  assert.doesNotMatch(source, /document\.|window\.|localStorage|performance\./);
  assert.match(source, /export function resolveGatherCenter/);
  assert.match(source, /export function gatherTarget/);
  assert.doesNotMatch(read('src/main.js'), /eco-gather/, 'main.js must not reference the new module yet');
  assert.doesNotMatch(read('src/game/fish-school.js'), /eco-gather/, 'fish-school.js must not reference the new module yet');
});
