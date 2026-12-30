import test from 'node:test';
import assert from 'node:assert/strict';
import { insideSeine, sternOf, laySeine, tryClose } from '../src/game/seine-path.js';

const at = (x, z) => ({ x, z });

test('船尾沿局部负 Z 方向偏移半个船长，转向绕船心扫过', () => {
  assert.deepEqual(sternOf({ x: 1, z: 0, heading: 0 }), at(1, -2.6542));
  const west = sternOf({ x: 0, z: -110, heading: Math.PI / 2 });
  assert.equal(west.x, -2.6542);
  assert.equal(west.z, -110);
});

test('凹多边形按隐式封口判定，顺逆向一致，凹口外的鱼不计，压网线计入', () => {
  const nodes = [at(0, 0), at(10, 0), at(10, 10), at(4, 5), at(0, 10)];
  for (const polygon of [nodes, [...nodes].reverse()]) {
    assert.equal(insideSeine(at(4, 6), polygon), false);
    assert.equal(insideSeine(at(4, 4), polygon), true);
    assert.equal(insideSeine(at(0, 2), polygon), true);
    assert.equal(insideSeine(at(4, 5), polygon), true);
    assert.equal(insideSeine(at(-0.01, 0), polygon), false);
  }
  assert.equal(insideSeine(at(0, 0), []), false);
});

function start() {
  const state = { nodes: [], length: 0, gap: 0 };
  move(state, 0, 0);
  return state;
}

function move(state, x, z, blocked) {
  return laySeine(state, { x, z: z + 2.6542, heading: 0 }, blocked);
}

test('位姿静止不记网长，原地转向弧长记在船尾，起点和真实末端都在折线上', () => {
  const state = start();
  for (let i = 0; i < 200; i++) move(state, 0, 0);
  assert.equal(state.nodes.length, 1);
  assert.equal(state.length, 0);
  const boat = { x: 0, z: 2.6542, heading: Math.PI / 2 };
  assert.equal(laySeine(state, boat), null);
  assert.ok(Math.abs(state.length - Math.PI * 2.6542 / 2) < 1e-6);
  assert.deepEqual(state.nodes[0], at(0, 0));
  assert.equal(state.nodes.at(-1).x, -2.6542);
  assert.ok(Math.abs(state.gap - 3.753604) < 0.001);
  assert.ok(state.nodes.length > 5);
});

test('直段约半单位，锁定的鱼网接触点在真实末端更新后仍保持原位', () => {
  const state = start();
  for (let i = 1; i <= 200; i++) move(state, i / 20, 0);
  assert.ok(state.nodes.length >= 19 && state.nodes.length <= 23);
  move(state, 10.05, 0);
  const contact = state.nodes.at(-1);
  contact.locked = true;
  for (let i = 202; i <= 1750; i++) assert.equal(move(state, i / 20, 0), null);
  assert.equal(state.nodes.length <= 128, true);
  assert.ok(state.nodes.includes(contact));
  assert.equal(contact.x, 10.05);
  assert.equal(state.nodes.at(-1).x, 87.5);
  assert.ok(Math.abs(state.length - 87.5) < 1e-6);
});

test('连续压缩整段曲线最大偏差不超过 0.10，且累计真实长度不回减', () => {
  const state = start();
  const points = [at(0, 0)];
  let length = 0;
  for (let i = 1; i <= 1000; i++) {
    const x = i * 0.08, z = Math.sin(x * 0.8) * 0.7;
    const previous = points.at(-1);
    length += Math.hypot(x - previous.x, z - previous.z);
    points.push(at(x, z));
    assert.equal(move(state, x, z), null);
    assert.ok(state.nodes.length <= 128);
    assert.ok(Math.abs(length - state.length) < 1e-6);
  }
  for (const p of points.slice(1)) {
    const i = state.nodes.findIndex(n => n.x >= p.x);
    const a = state.nodes[i - 1], b = state.nodes[i];
    const zOnLine = a.z + (p.x - a.x) * (b.z - a.z) / (b.x - a.x);
    assert.ok(Math.abs(p.z - zOnLine) / Math.hypot(1, (b.z - a.z) / (b.x - a.x)) <= 0.10);
  }
});

test('128 个受保护节点无法压缩时明确失败，不截掉任何旧节点', () => {
  const state = start();
  for (let i = 1; i <= 127; i++) {
    move(state, i * 0.2, 0);
    state.nodes.at(-1).locked = true;
  }
  const original = structuredClone(state.nodes);
  assert.match(move(state, 25.6, 0), /节点/);
  assert.equal(state.nodes.length, 128);
  assert.deepEqual(state.nodes, original);
});

test('起点、原始轨迹、封口分别验障；只有捷径碰障时保留拐点', () => {
  const state = start();
  assert.match(laySeine({ nodes: [] }, { x: 0, z: 0, heading: 0 }, () => true), /起点/);
  const blocked = (a, b) => a.x === 0 && b.x === 0.4;
  move(state, 0.2, 0.02, blocked);
  assert.equal(move(state, 0.4, 0, blocked), null);
  assert.equal(state.nodes[1].x, 0.2);
  assert.match(move(state, 0.5, 0, () => true), /第 3 段.*障碍/);
  const square = start();
  for (const p of [[10, 0], [10, 10], [0, 10], [0, 2]]) move(square, ...p);
  assert.match(tryClose(square, () => true).reason, /封口段.*障碍/);
});

test('本步碰旧网段、折返压线、封口段穿网均能定位自交；正常首尾相接不误判', () => {
  const path = start();
  move(path, 10, 0);
  move(path, 10, 8);
  move(path, 5, 8);
  assert.match(move(path, 5, -1), /自交.*5\.0.*0\.0/);
  const reverse = start();
  move(reverse, 4, 0);
  assert.match(move(reverse, 3.9, 0), /自交/);
  const crossing = start();
  for (const p of [[10, 0], [10, 10], [-5, 10], [-5, -1], [1, -1]]) {
    assert.equal(move(crossing, ...p), null);
  }
  // 起点与末端间的封口段会先穿过 x=0.5 的下探网段。
  const hook = { nodes: [at(0, 0), at(0.5, 1), at(0.5, -2), at(12, -2), at(12, 10), at(2, 10), at(2, 0)],
    gap: 2, length: 47.6, opened: true };
  assert.match(tryClose(hook).reason, /自交/);
  const ring = start();
  for (const p of [[10, 0], [10, 10], [0, 10], [0, 0]]) assert.equal(move(ring, ...p), null);
  assert.equal(tryClose(ring).closed, true);
});

test('精确计算 87/87.1/89 与 2.95 缺口，固定 1e-6 容差，封口本身不追加节点', () => {
  for (const [length, allowed] of [[87, true], [87.1, false], [89, false], [87.05, true], [87.0500009, true], [87.0500011, false]]) {
    const state = start();
    const width = (length + 2.95) / 2 - 20;
    for (const p of [[width, 0], [width, 20], [0, 20], [0, 2.95]]) assert.equal(move(state, ...p), null);
    assert.ok(Math.abs(state.length - length) < 1e-8);
    const n = state.nodes.length;
    const closure = tryClose(state);
    if (allowed) {
      assert.equal(closure.closed, true);
      assert.equal(state.gap, 0);
      assert.ok(Math.abs(state.length - (length + 2.95)) < 1e-8);
      assert.equal(state.nodes.length, n);
      assert.ok(state.nodes.at(-1).locked && state.nodes[0].locked);
    } else {
      assert.match(closure.reason, /网长.*2\.95/);
    }
  }
});

test('短折圈和狭长退化圈不成立，临界面积 60、缺口 3 允许闭合', () => {
  for (const [w, h, gap, reason] of [[5, 6, 2, /铺网/], [15, 2, 1, /面积/], [10, 6, 3, null]]) {
    const state = start();
    assert.equal(tryClose(state), null);
    for (const p of [[w, 0], [w, h], [0, h], [0, gap]]) move(state, ...p);
    const result = tryClose(state);
    if (reason) assert.match(result.reason, reason);
    else assert.equal(result.closed, true);
  }
});

test('铺满 90 仍未接合时不等下一次位移，提示真实缺口并停止铺网', () => {
  const state = start();
  assert.match(move(state, 90, 0), /网长.*缺口 90\.00/);
  assert.ok(state.nodes.length <= 128);
});
