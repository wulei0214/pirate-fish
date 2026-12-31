import assert from 'node:assert/strict';
import test from 'node:test';

async function helmModule() {
  let helm;
  try { helm = await import('../src/career-v2/helm.js'); }
  catch (error) { if (!error.url?.endsWith('/src/career-v2/helm.js')) throw error; }
  assert.ok(helm, '缺少独立操船模块');
  return helm;
}

const boat = (overrides = {}) => ({ x: 200, z: -300, heading: 0, speed: 0, gear: 0, sail: false,
  holdKg: 0, cargoKg: 0, fuel: 30, condition: 100, pilot: null, ...overrides });
const calm = { windFrom: 0, flowX: 0, flowZ: 0 };
const near = (actual, expected, tolerance = .001) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} ≉ ${expected}`);

test('车钟只动一档并限制两端；X 回空挡仍有惯性', async () => {
  const { shiftGear, stepHelm } = await helmModule();
  assert.deepEqual([shiftGear(-1, -1), shiftGear(1, 1), shiftGear(2, 1), shiftGear(2, -1)], [-1, 2, 2, 1]);
  const next = stepHelm(boat({ speed: 7, gear: 0 }), {}, calm, .05);
  assert.ok(next.speed > 0 && next.speed < 7);
  assert.ok(next.z > -300);
  near(next.fuel, 30);
});

test('风角 45 和 90 含端点，前进一档是二档的六成但仍按相同耗油率', async () => {
  const { driveFor } = await helmModule();
  for (const [angle, top, noFuel] of [[0, 4, 0], [44, 4, 0], [45, 7, 2], [90, 7, 2], [91, 8, 4], [180, 8, 4]]) {
    const env = { ...calm, windFrom: angle * Math.PI / 180 };
    const sailing = boat({ gear: 2, sail: true });
    near(driveFor(sailing, env).speed, top);
    near(driveFor({ ...sailing, gear: 1 }, env).speed, top * .6);
    near(driveFor({ ...sailing, gear: 1 }, env).fuelRate, .9);
    near(driveFor({ ...sailing, fuel: 0 }, env).speed, noFuel);
    near(driveFor({ ...sailing, fuel: 0 }, env).fuelRate, 0);
  }
  near(driveFor(boat({ gear: -1, sail: true }), calm).speed, -2.5);
  near(driveFor(boat({ gear: -1, sail: true }), calm).fuelRate, 2.25);
});

test('静船空挡不能原地转向；挂前进挡有舵效，纯机动 30 秒耗油 2.25', async () => {
  const { stepHelm } = await helmModule();
  const neutral = stepHelm(boat(), { rudder: 1 }, { ...calm, flowX: .2 }, .05);
  near(neutral.heading, 0);
  near(neutral.x, 200.01);
  const start = stepHelm(boat({ gear: 2 }), { rudder: 1 }, calm, .05);
  assert.ok(start.heading > 0 && start.speed > 0);
  let moving = boat({ gear: 2 });
  for (let i = 0; i < 600; i++) moving = stepHelm(moving, {}, calm, .05);
  near(moving.fuel, 27.75);
  near(moving.speed, 7);
});

test('7 格每秒倒车至首次停住，滑行约三倍船长', async () => {
  const { stepHelm } = await helmModule();
  let s = boat({ gear: -1, speed: 7 });
  for (let i = 0; s.speed > 0 && i < 2000; i++) s = stepHelm(s, {}, calm, .01);
  assert.ok(s.speed <= 0);
  near(s.z + 300, 15.93, .12);
});

test('定向舵在前方 60 格遇障或手动打舵时解除', async () => {
  const { stepHelm } = await helmModule();
  const s = boat({ pilot: 0, gear: 2 });
  const check = z => stepHelm(s, {}, calm, .01, { hazards: [{ x: 200, z, radius: 0 }] });
  const bow = 5.3084 / 2;
  assert.equal(check(s.z + bow + 61).pilot, 0);
  assert.equal(check(s.z + bow + 60).pilot, null);
  assert.equal(stepHelm(s, { rudder: -1 }, calm, .01).pilot, null);
});

test('倒车耗尽燃油后不再倒车，已有张帆可借顺风前进', async () => {
  const { driveFor, stepHelm } = await helmModule();
  const env = { ...calm, windFrom: Math.PI };
  const s = boat({ gear: -1, fuel: 0, sail: true });
  assert.deepEqual(driveFor(s, env), { speed: 4, fuelRate: 0 });
  const next = stepHelm(s, {}, env, .05);
  assert.ok(next.z > s.z);
  near(next.fuel, 0);
  assert.deepEqual(driveFor({ ...s, sail: false }, env), { speed: 0, fuelRate: 0 });
});

test('帧中途耗尽燃油时，余下时间按断机后的惯性计算', async () => {
  const { stepHelm } = await helmModule();
  const s = boat({ speed: 7, gear: 2, fuel: .001875 }); // 纯机动只够 0.025 秒。
  const next = stepHelm(s, {}, calm, .05);
  near(next.fuel, 0);
  near(next.speed, 6.98125, 1e-8);
  near(next.z + 300, .349765625, 1e-8);
});

test('环礁回归：贴栈桥外缘时不让向内的水流抵消驶离栈桥的推进，倒车沿圆头滑开', async () => {
  const { stepHelm, touchesWorld } = await helmModule();
  // 冻结版 Day 7 作废试航，从隔离档读取的事发坐标和艏向。
  const s = boat({ x: 347.4210859937753, z: 151.83387624742838, heading: -.8591423078772804,
    gear: 1, contact: true, contactSeconds: 15.7584, fuel: 24.6847725, condition: 92.4994599 });
  const flow = { ...calm, flowX: .1482815741675228, flowZ: .11284780316100033 };
  let forward = s;
  for (let i = 0; i < 120; i++) { forward = stepHelm(forward, {}, flow, .05); assert.equal(touchesWorld(forward), false); }
  assert.ok(Math.hypot(forward.x - s.x, forward.z - s.z) > 5, '前进一档必须能驶离');
  near(forward.condition, s.condition);
  assert.equal(forward.contact, false);

  let intoDock = { ...s, gear: -1 };
  for (let i = 0; i < 120; i++) { intoDock = stepHelm(intoDock, {}, flow, .05); assert.equal(touchesWorld(intoDock), false); }
  // 倒车时船身沿栈桥圆头蹭到南侧（不再原地楔死）；任何一帧都不压进栈桥或岸线，船况不再掉。
  assert.ok(intoDock.z < s.z - 5, '倒车应沿圆头滑到南侧');
  near(intoDock.condition, s.condition);
});

test('栈桥圆头旁不再楔死：倒车或带舵前进都能滑出来', async () => {
  const { stepHelm, touchesWorld } = await helmModule();
  // 修复前的卡死姿态：九个档位、舵位组合 3 秒位移都是 0。
  const wedged = boat({ x: 349, z: 150.5, heading: 105 * Math.PI / 180, gear: 2, contact: true, contactSeconds: 3 });
  assert.equal(touchesWorld(wedged), false);
  let back = { ...wedged, gear: -1 };
  for (let i = 0; i < 90; i++) { back = stepHelm(back, {}, calm, .05); assert.equal(touchesWorld(back), false); }
  assert.ok(Math.hypot(back.x - wedged.x, back.z - wedged.z) > 5, '倒车 4.5 秒应退出 5 格以上');
  near(back.condition, wedged.condition);
  let around = wedged;
  for (let i = 0; i < 90; i++) { around = stepHelm(around, { rudder: 1 }, {}, .05); assert.equal(touchesWorld(around), false); }
  assert.ok(Math.hypot(around.x - wedged.x, around.z - wedged.z) > 5, '带右舵前进 4.5 秒应绕过圆头');
});

test('正撞岸线仍按撞击处理：只扣一次船况并停下，不往岸里穿', async () => {
  const { stepHelm, touchesWorld } = await helmModule();
  // 从环礁正西朝岛心直开。
  let s = boat({ x: 430, z: 151, heading: -Math.PI / 2, gear: 2, speed: 7, actualSpeed: 7, contactSeconds: 10 });
  let hits = 0, hitAt = -1, after = 0;
  for (let i = 0; i < 300; i++) {
    const n = stepHelm(s, {}, calm, .02);
    assert.equal(touchesWorld(n), false);
    if (n.hit) { hits++; hitAt = i; }
    if (hitAt >= 0) after += Math.hypot(n.x - s.x, n.z - s.z);
    s = n;
  }
  assert.equal(hits, 1, '同一次接触只扣一次');
  assert.ok(s.condition < 100 && s.condition >= 80, '撞岸应扣一次船况');
  assert.equal(s.contact, true);
  assert.ok(after < 1, '正撞后基本停在原地');
});
