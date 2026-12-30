import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeine, actSeine, cancelSeine, stepSeine, sternOf } from '../src/game/seine-rules.js';

// 夹具以船尾坐标描述实际网线，船心沿朝向在船尾前方半船长处。
const boatAt = (x = 0, z = 0, speed = 0) => ({ x, z: z + 2.6542, heading: 0, speed, boostProgress: 0 });
const step = (state, boat = boatAt(), extras) => stepSeine(state, { dt: 0.05, time: 100, fish: [], boat, ...extras });
function ticks(state, n, boat, extras) {
  for (let i = 0; i < n; i++) step(state, boat, extras);
}
function deploy(previous) {
  const state = createSeine(previous);
  actSeine(state, boatAt());
  actSeine(state, boatAt());
  assert.equal(state.phase, 'deploying');
  return state;
}

test('预览可取消，等待期间不偷铺网，物理过快或加速余量未消退均不部署', () => {
  const state = createSeine();
  const boat = { ...boatAt(0, 0, 6.5), boostProgress: 1 };
  let calls = 0;
  const advanceFish = () => calls++;
  step(state, boat, { advanceFish });
  assert.equal(calls, 0);
  actSeine(state, boat);
  assert.equal(state.phase, 'preview');
  assert.equal(state.waiting, false);
  actSeine(state, boat);
  assert.equal(state.waiting, true);
  cancelSeine(state);
  assert.deepEqual(state, createSeine());
  actSeine(state, boat);
  actSeine(state, boat);
  boat.boostProgress = 0;
  boat.speed = 4.5001;
  step(state, boat, { advanceFish });
  assert.equal(state.phase, 'preview');
  boat.x = 1;
  boat.boostProgress = 0.01;
  boat.speed = 4.5;
  step(state, boat, { advanceFish });
  assert.equal(state.nodes.length, 0);
  boat.x = 2;
  boat.boostProgress = 0;
  step(state, boat, { advanceFish });
  assert.equal(state.phase, 'deploying');
  assert.equal(calls, 3);
  assert.equal(state.waiting, false);
  assert.equal(state.length, 0);
  assert.deepEqual(state.nodes, [sternOf(boat)]);
  assert.equal(state.setId, 1);
});

test('落网 1.5 模拟秒照扣真实位移，静止不重铺，暂停零步冻结，250ms 卡顿只推进 50ms', () => {
  const state = deploy();
  const before = structuredClone(state);
  for (const dt of [0, -1, NaN]) step(state, boatAt(4), { dt, advanceFish: assert.fail });
  assert.deepEqual(state, before);
  const first = boatAt(0.2);
  step(state, first, { dt: 0.25 });
  assert.ok(Math.abs(state.progress - 1 / 30) < 1e-10);
  ticks(state, 28, first);
  actSeine(state, first);
  assert.equal(state.phase, 'deploying');
  assert.equal(state.length, 0.2);
  step(state, boatAt(0.4));
  assert.equal(state.phase, 'setting');
  assert.equal(state.length, 0.4);
  assert.equal(state.setId, 1);
  ticks(state, 20, boatAt(0.4));
  assert.equal(state.length, 0.4);
});

function circle(advanceFish) {
  const state = deploy();
  ticks(state, 30);
  for (const p of [[10, 0], [10, 10], [0, 10]]) step(state, boatAt(...p));
  step(state, boatAt(0, 2), { advanceFish: () => advanceFish?.(state) });
  assert.equal(state.phase, 'pursing');
  return state;
}

test('先铺到本帧末端，再推进一次鱼群，再补封口段；封口首帧不偷进收底', () => {
  let calls = 0;
  const state = circle(s => {
    calls++;
    assert.equal(s.phase, 'setting');
    assert.equal(s.length, 38);
    // 4.6542 的双精度船心坐标还原到船尾时并非整数 2。
    const actualZ = boatAt(0, 2).z - 2.6542;
    assert.equal(s.gap, actualZ);
    assert.equal(s.nodes.at(-1).z, actualZ);
    s.nodes.at(-1).locked = true;
  });
  assert.equal(calls, 1);
  assert.equal(state.length, 40);
  assert.equal(state.gap, 0);
  assert.equal(state.progress, 0);
  assert.equal(state.pending, 0);
  assert.equal(state.capturedAt, null);
});

test('收底满 1 秒以当步鱼心与世界时间锁候选，必须主动收网且整整 8 秒后只入账一次', () => {
  const state = circle();
  const fish = [{ id: 0, x: 11, z: 3 }, { id: 1, x: 8, z: 8 }, { id: 2, x: 12, z: 3 }];
  const near = { ...boatAt(), x: 5, z: 0, speed: 1 };
  ticks(state, 19, near, { fish });
  assert.equal(state.phase, 'pursing');
  assert.equal(state.capturedAt, null);
  assert.equal(state.pending, 0);
  step(state, near, { fish, time: 123.5, advanceFish: () => { fish[0].x = 9; } });
  assert.equal(state.phase, 'closed');
  assert.deepEqual(state.candidateIds, [0, 1]);
  assert.equal(state.capturedAt, 123.5);
  assert.equal(state.pending, 2);
  fish[0].x = 12;
  fish[2].x = 3;
  ticks(state, 200, near, { fish });
  assert.deepEqual(state.candidateIds, [0, 1]);
  assert.equal(state.total, 0);
  assert.equal(state.phase, 'closed');
  actSeine(state, near);
  ticks(state, 159, near, { fish });
  assert.equal(state.phase, 'hauling');
  assert.equal(state.total, 0);
  assert.equal(state.pending, 2);
  actSeine(state, near);
  step(state, near, { fish });
  assert.equal(state.phase, 'result');
  assert.equal(state.total, 2);
  assert.equal(state.result.kind, 'success');
  assert.equal(state.result.count, 2);
  assert.equal(state.capturedAt, 123.5);
  assert.equal(state.pending, 0);
  assert.deepEqual(state.candidateIds, []);
  assert.deepEqual(state.nodes, []);
  assert.equal(state.pose, null);
  const final = structuredClone(state);
  actSeine(state, near);
  cancelSeine(state);
  ticks(state, 200, near, { advanceFish: assert.fail });
  assert.deepEqual(state, final);
  const next = deploy(state);
  assert.equal(next.setId, 2);
  assert.equal(next.total, 2);
  assert.equal(next.capturedAt, null);
  assert.equal(next.result, null);
});

test('有效网圈没有鱼是空网，不能算成功，也不在收网途中重新抽样', () => {
  const state = circle();
  ticks(state, 20);
  assert.equal(state.phase, 'closed');
  assert.equal(state.pending, 0);
  actSeine(state, boatAt());
  ticks(state, 160, boatAt(), { fish: [{ id: 7, x: 5, z: 5 }] });
  assert.equal(state.phase, 'result');
  assert.equal(state.total, 0);
  assert.equal(state.result.kind, 'empty');
  assert.match(state.result.reason, /未围住鱼/);
});

test('漂出和过快均暂停进度；靠回恢复原进度，封口后不铺网、不重抽', () => {
  const state = circle();
  const original = structuredClone(state.nodes);
  const far = boatAt(6);
  const fast = boatAt(0, 0, 1.00001);
  ticks(state, 10);
  const partial = state.progress;
  let calls = 0;
  ticks(state, 20, far, { advanceFish: () => calls++ });
  ticks(state, 20, fast);
  assert.equal(calls, 20);
  assert.equal(state.progress, partial);
  assert.equal(state.adjusting, true);
  assert.ok(Math.abs(state.awayTime - 2) < 1e-8);
  ticks(state, 10, boatAt(), { fish: [{ id: 5, x: 4, z: 3 }] });
  assert.equal(state.phase, 'closed');
  assert.equal(state.adjusting, false);
  actSeine(state, boatAt());
  ticks(state, 80);
  const half = state.progress;
  ticks(state, 10, far);
  assert.equal(state.progress, half);
  assert.equal(state.adjusting, true);
  assert.deepEqual(state.nodes, original);
  assert.equal(state.length, 40);
  assert.deepEqual(state.candidateIds, [5]);
  ticks(state, 80);
  assert.equal(state.total, 1);
});

test('靠网不合格时间跨收底、待收、收网累计，暂停无效，恰到 10 秒回收且不记账', () => {
  const state = circle();
  const far = boatAt(8);
  ticks(state, 80, far);
  ticks(state, 20, boatAt(), { fish: [{ id: 17, x: 5, z: 3 }] });
  assert.equal(state.phase, 'closed');
  ticks(state, 60, far);
  assert.equal(state.adjusting, true);
  step(state);
  actSeine(state, boatAt());
  ticks(state, 59, far);
  ticks(state, 500, far, { dt: 0 });
  assert.equal(state.phase, 'hauling');
  assert.ok(Math.abs(state.awayTime - 9.95) < 1e-8);
  assert.equal(state.pending, 1);
  step(state, far);
  assert.equal(state.phase, 'recovering');
  assert.match(state.result.reason, /10 秒超时/);
  assert.equal(state.adjusting, false);
  assert.equal(state.pending, 0);
  assert.equal(state.capturedAt, null);
  assert.deepEqual(state.candidateIds, []);
  ticks(state, 12, far);
  assert.equal(state.phase, 'result');
  assert.equal(state.result.kind, 'failure');
  assert.equal(state.total, 0);
});

for (const phase of ['deploying', 'setting', 'pursing', 'closed', 'hauling']) {
  test(`${phase} 时取消整网释放，回收原进度可读，不清此前已入账数量`, () => {
    const state = ['deploying', 'setting'].includes(phase) ? deploy() : circle();
    if (phase === 'setting') ticks(state, 30);
    if (phase === 'closed' || phase === 'hauling') ticks(state, 20, boatAt(), { fish: [{ id: 3, x: 4, z: 5 }] });
    if (phase === 'hauling') {
      actSeine(state, boatAt());
      ticks(state, 159);
    }
    assert.equal(state.phase, phase);
    state.total = 9;
    const progress = state.progress;
    cancelSeine(state);
    assert.equal(state.pending, 0);
    assert.deepEqual(state.candidateIds, []);
    assert.equal(state.capturedAt, null);
    assert.equal(state.phase, 'recovering');
    assert.deepEqual(state.recovery, { phase, progress });
    assert.ok(state.nodes.length);
    ticks(state, 11);
    assert.equal(state.phase, 'recovering');
    cancelSeine(state);
    actSeine(state, boatAt());
    step(state);
    assert.equal(state.phase, 'result');
    assert.equal(state.result.kind, 'cancel');
    assert.equal(state.result.count, 0);
    assert.equal(state.total, 9);
    assert.deepEqual(state.nodes, []);
    assert.equal(state.recovery, null);
    assert.equal(state.pose, null);
  });
}

test('起点、实铺、封口碰障或自交与网长耗尽均保留原因，回收有上限且取消不覆写失败', () => {
  for (const [path, blocked, pattern] of [
    [[[0, 0]], () => true, /起点.*障碍/],
    [[[5, 0]], (a, b) => b.x >= 3, /第 .*段.*障碍/],
    [[[10, 0], [10, 10], [0, 10], [0, 2]], (a, b) => a.z > 1 && b.z === 0, /封口段.*障碍/],
    [[[10, 0], [10, 10], [4, 10], [4, -5]], null, /自交/],
    [[[90, 0]], null, /网长.*缺口/],
    [[[10, 0], [10, 5], [0, 5], [0, 2]], null, /面积/],
  ]) {
    const state = deploy();
    ticks(state, 30, boatAt(), { blocked });
    for (const p of path) {
      if (state.phase === 'setting') step(state, boatAt(...p), { blocked });
    }
    assert.ok(['recovering', 'result'].includes(state.phase), String(pattern));
    cancelSeine(state);
    ticks(state, 12);
    assert.equal(state.phase, 'result');
    assert.equal(state.result.kind, 'failure');
    assert.match(state.result.reason, pattern);
    assert.equal(state.result.count, 0);
    assert.deepEqual(state.nodes, []);
  }
});
