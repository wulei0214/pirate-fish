import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { FISH_SCHOOL_CENTERS, FISH_SEABED_CLEARANCE, createFishSystem, fishDisplayY } from '../src/game/fish-school.js';
import { createBoatState, stepBoat, START_POSITION } from '../src/game/boat.js';
import { ISLANDS } from '../src/game/scene.js';
import { createIslandOutline, getIslandCollisionRadius, HARBOR_ROUTE } from '../src/game/scene-art.js';
import { groundHeightAt } from '../src/game/island-terrain.js';
import {
  HERD_BAY,
  HERD_HOLD_DURATION,
  HERD_RETURN_TIMEOUT,
  HERD_STAY_DURATION,
  HERD_SUCCESS_RATIO,
  HERD_TARGET_SCHOOL,
  abandonHerd,
  createHerdState,
  herdButtonLabel,
  herdBayContains,
  herdDisabledReason,
  herdStatusText,
  startHerd,
  stepHerd,
} from '../src/game/gameplay.js';

const obstacles = ISLANDS.map((island, index) => ({
  x: island.x,
  z: island.z,
  radius: getIslandCollisionRadius(island.radius),
  outline: createIslandOutline(island.radius * 0.96, index + 3, 48, island.type === 'port' ? 'port' : island.type),
}));
const buoys = HARBOR_ROUTE.buoys.map(buoy => ({ x: buoy.x, z: buoy.z, radius: buoy.radius }));
const getWaterDepth = (x, z) => -groundHeightAt(x, z, ISLANDS);

// 确定性随机数（机器人测试用固定种子）
function mulberry32(seed) {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6D2B79F5) >>> 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const schoolFish = (system, id = HERD_TARGET_SCHOOL) => system.units.filter(fish => fish.schoolId === id);
function assertSchoolFishLegal(system, context = '') {
  for (const fish of schoolFish(system)) {
    const ground = groundHeightAt(fish.x, fish.z, ISLANDS);
    assert.ok(ground <= -0.45 - FISH_SEABED_CLEARANCE + 1e-6, `${context}: school fish entered land/too-shallow water`);
    assert.ok(fish.y >= ground + FISH_SEABED_CLEARANCE - 1e-6, `${context}: logical y penetrates seabed`);
    assert.ok(fish.y <= -0.45 + 1e-6, `${context}: logical y floats above water`);
    assert.ok(Math.abs(fishDisplayY(fish, ISLANDS) - fish.y) < 1e-9, `${context}: rendered height must equal logical y`);
  }
}
function fishCenter(fish) {
  let x = 0;
  let z = 0;
  for (const item of fish) { x += item.x; z += item.z; }
  return { x: x / fish.length, z: z / fish.length };
}

function bayPositions(total, insideCount) {
  return Array.from({ length: total }, (_, i) => (i < insideCount
    ? { x: HERD_BAY.x, z: HERD_BAY.z }
    : { x: HERD_BAY.x + 30, z: HERD_BAY.z + 30 }));
}

// 简化推鱼：船从鱼群背向浅湾一侧出发，沿鱼群→浅湾方向全速推进若干步。
function driveSchoolTowardBay(system, boat, steps, dt = 1 / 60) {
  for (let i = 0; i < steps; i += 1) {
    const center = fishCenter(schoolFish(system));
    const dx = HERD_BAY.x - center.x;
    const dz = HERD_BAY.z - center.z;
    const length = Math.hypot(dx, dz) || 1;
    stepBoat(boat, { moveX: dx / length, moveZ: dz / length, dt }, { obstacles });
    system.update(dt, boat, i * dt);
  }
}

test('herd level constants follow the task book', () => {
  assert.equal(HERD_TARGET_SCHOOL, 0, 'school 0 near the spawn is the herd target');
  // HDJY-GP-002 TASK-01：浅湾从 (-50,43) r7 深海＋超界区改为主港岛-沙洲之间浅水台地上的椭圆（地形校验见 bay-terrain.test.js）。
  assert.deepEqual({ ...HERD_BAY }, { x: -49.5, z: 29, rx: 8.5, rz: 3.6, rotation: (155 * Math.PI) / 180 });
  assert.equal(HERD_SUCCESS_RATIO, 0.7);
  assert.equal(HERD_HOLD_DURATION, 1);
  assert.equal(HERD_STAY_DURATION, 20);
  assert.equal(herdButtonLabel(createHerdState()), '赶鱼');
});

test('herd counts fish inside the bay and succeeds only after 70% stay for one second', () => {
  const state = createHerdState();
  assert.equal(state.phase, 'idle');
  assert.deepEqual(stepHerd(state, 5, { fish: bayPositions(10, 10) }), [], 'idle herds do nothing');
  startHerd(state);
  assert.equal(state.phase, 'herding');
  assert.equal(herdButtonLabel(state), '放弃');
  assert.equal(herdStatusText(state), '入湾 0/0');

  // 6/10 = 60% 永远不成功，即使一直待在圈里
  let events = [];
  for (let i = 0; i < 300; i += 1) events.push(...stepHerd(state, 1 / 60, { fish: bayPositions(10, 6) }));
  assert.deepEqual(events, []);
  assert.equal(state.phase, 'herding');
  assert.equal(state.inside, 6);
  assert.equal(state.total, 10);
  assert.equal(herdStatusText(state), '入湾 6/10');

  // 70% 刚好达标；保持 0.5 秒后掉回 60% 会清空保持计时
  for (let i = 0; i < 30; i += 1) events.push(...stepHerd(state, 1 / 60, { fish: bayPositions(10, 7) }));
  assert.deepEqual(events, [], 'half a second is not enough');
  events.push(...stepHerd(state, 0.1, { fish: bayPositions(10, 6) }));
  assert.equal(state.insideTime, 0, 'dipping below 70% resets the hold timer');
  for (let i = 0; i < 59; i += 1) events.push(...stepHerd(state, 1 / 60, { fish: bayPositions(10, 7) }));
  assert.deepEqual(events, [], '0.98 s hold is still not enough');
  events.push(...stepHerd(state, 1 / 60, { fish: bayPositions(10, 7) }));
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'herd-success');
  assert.equal(events[0].inside, 7);
  assert.equal(events[0].total, 10);
  assert.ok(Math.abs(events[0].elapsed - (5 + 0.5 + 0.1 + 1)) < 0.05, `elapsed ${events[0].elapsed} should keep counting the whole attempt`);
  assert.equal(state.phase, 'success');
  assert.ok(Math.abs(state.successAt - events[0].elapsed) < 1e-9);
  assert.ok(/^入湾 7\/10 · 成功用时 \d+\.\d 秒 · 停留剩余 20\.0 秒$/.test(herdStatusText(state)));
  assert.equal(herdButtonLabel(state), '赶鱼');
  assert.equal(herdDisabledReason(state), '鱼群在浅湾停留中，剩余 20.0 秒后返回');
});

test('a finished herd keeps the anchor 20 seconds and then releases it; abandon resets immediately', () => {
  const state = createHerdState();
  startHerd(state);
  for (let i = 0; i < 70; i += 1) stepHerd(state, 1 / 60, { fish: bayPositions(10, 8) });
  assert.equal(state.phase, 'success');
  assert.ok(Math.abs(state.stay - (HERD_STAY_DURATION - 10 * 1 / 60)) < 0.05);
  // 成功后的 20 秒保持期没有事件，仍然算成功
  let events = [];
  for (let i = 0; i < 1100; i += 1) events.push(...stepHerd(state, 1 / 60, { fish: bayPositions(10, 8) }));
  assert.deepEqual(events, [], 'stay period must last 20 seconds');
  assert.equal(state.phase, 'success');
  events = [];
  for (let i = 0; i < 120; i += 1) events.push(...stepHerd(state, 1 / 60, { fish: bayPositions(10, 8) }));
  assert.equal(events[0]?.type, 'herd-return');
  assert.equal(state.phase, 'returning');
  assert.equal(herdStatusText(state), '鱼群归队中…');
  assert.equal(herdDisabledReason(state), '鱼群归队中…');
  // 归队阶段：计数仍在更新但不再成功/重置；超过安全上限会兜底回 idle（不卡在不可操作状态）
  let returnEvents = [];
  for (let i = 0; i < (HERD_RETURN_TIMEOUT - 1) * 60; i += 1) returnEvents.push(...stepHerd(state, 1 / 60, { fish: bayPositions(10, 8) }));
  assert.deepEqual(returnEvents, [], 'returning alone must not flip state before the timeout');
  assert.equal(state.phase, 'returning');
  for (let i = 0; i < 61; i += 1) returnEvents.push(...stepHerd(state, 1 / 60, { fish: bayPositions(10, 8) }));
  assert.equal(returnEvents[0]?.type, 'herd-idle');
  assert.equal(state.phase, 'idle');
  assert.equal(herdStatusText(state), '');
  assert.equal(herdDisabledReason(state), '');
  assert.equal(herdButtonLabel(state), '赶鱼');
  assert.equal(HERD_RETURN_TIMEOUT, 12);

  // 放弃：任意阶段立即回到 idle
  const quitting = createHerdState();
  startHerd(quitting);
  for (let i = 0; i < 200; i += 1) stepHerd(quitting, 1 / 60, { fish: bayPositions(10, 2) });
  assert.ok(quitting.elapsed > 3);
  abandonHerd(quitting);
  assert.equal(quitting.phase, 'idle');
  assert.equal(quitting.elapsed, 0);
  assert.equal(quitting.inside, 0);
  assert.equal(herdStatusText(quitting), '');
  const successState = createHerdState();
  startHerd(successState);
  for (let i = 0; i < 70; i += 1) stepHerd(successState, 1 / 60, { fish: bayPositions(10, 9) });
  assert.equal(successState.phase, 'success');
  abandonHerd(successState);
  assert.equal(successState.phase, 'idle');
});

test('anchors start at FISH_SCHOOL_CENTERS and never move while herding is off', async () => {
  const world = new THREE.Scene();
  const system = await createFishSystem({ world, quality: { name: 'high', fishPerSchool: 6 }, obstacles, rng: mulberry32(11), islands: ISLANDS });
  assert.equal(typeof system.setHerdSchool, 'function', 'fish-system needs setHerdSchool(id | null)');
  assert.equal(typeof system.getAnchors, 'function');
  const anchors = system.getAnchors();
  assert.deepEqual(anchors.map(anchor => [anchor.x, anchor.z]), FISH_SCHOOL_CENTERS.map(([x, z]) => [x, z]), 'anchors start at the original centres');
  // 每条鱼记录相对锚点的偏移（偏移就是原来 home 相对 FISH_SCHOOL_CENTERS 的偏移）
  for (const fish of system.units) {
    const [cx, cz] = FISH_SCHOOL_CENTERS[fish.schoolId];
    assert.ok(Number.isFinite(fish.anchorOffsetX) && Number.isFinite(fish.anchorOffsetZ), 'every fish records its offset from the anchor');
    assert.ok(Math.abs(fish.anchorOffsetX) <= 1.26 && Math.abs(fish.anchorOffsetZ) <= 1.26);
    assert.ok(Math.abs(fish.homeX - (cx + fish.anchorOffsetX)) < 1e-9);
    assert.ok(Math.abs(fish.homeZ - (cz + fish.anchorOffsetZ)) < 1e-9);
  }
  const farBoat = { x: 90, z: 90, heading: 0, speed: 0 };
  for (let i = 0; i < 120; i += 1) system.update(1 / 60, farBoat, i / 60);
  assert.deepEqual(system.getAnchors().map(anchor => [anchor.x, anchor.z]), FISH_SCHOOL_CENTERS.map(([x, z]) => [x, z]));
  // 不开启赶鱼时，即使正踩着鱼群惊散，锚点也不动
  const scareBoat = { x: FISH_SCHOOL_CENTERS[0][0] - 1, z: FISH_SCHOOL_CENTERS[0][1], heading: 0, speed: 0 };
  for (let i = 0; i < 120; i += 1) system.update(1 / 60, scareBoat, i / 60);
  assert.ok(system.getSchoolStatus()[0].flee + system.getSchoolStatus()[0].alert > 0, 'the boat did startle school 0');
  assert.deepEqual(system.getAnchors().map(anchor => [anchor.x, anchor.z]), FISH_SCHOOL_CENTERS.map(([x, z]) => [x, z]), 'no herding means the anchors stay at the original centres');
});

test('setHerdSchool only moves the selected school anchor toward its fleeing school', async () => {
  const world = new THREE.Scene();
  const system = await createFishSystem({ world, quality: { name: 'high', fishPerSchool: 8 }, obstacles, rng: mulberry32(23), islands: ISLANDS });
  system.setHerdSchool(HERD_TARGET_SCHOOL);
  const [baseX, baseZ] = FISH_SCHOOL_CENTERS[0];
  // 船从鱼群背向浅湾一侧把鱼往浅湾方向赶
  const boat = createBoatState({ x: baseX + 3.5, z: baseZ - 3.5, heading: 0 });
  driveSchoolTowardBay(system, boat, 300);
  const moved = system.getAnchors()[0];
  const movedDistance = Math.hypot(moved.x - baseX, moved.z - baseZ);
  assert.ok(movedDistance > 1.5, `the selected anchor should follow the fleeing school, moved ${movedDistance}`);
  // 鱼的家 = 锚点 + 偏移
  for (const fish of schoolFish(system)) {
    assert.ok(Math.abs(fish.homeX - (moved.x + fish.anchorOffsetX)) < 1e-6);
    assert.ok(Math.abs(fish.homeZ - (moved.z + fish.anchorOffsetZ)) < 1e-6);
  }
  // 其它群的锚点完全不动
  for (const id of [1, 2, 3, 4, 5]) {
    const anchor = system.getAnchors()[id];
    assert.ok(Math.abs(anchor.x - FISH_SCHOOL_CENTERS[id][0]) < 1e-9, `school ${id} anchor x must not move`);
    assert.ok(Math.abs(anchor.z - FISH_SCHOOL_CENTERS[id][1]) < 1e-9, `school ${id} anchor z must not move`);
  }
  // 船离开、鱼不再惊散：赶鱼仍开启时锚点保持在被推到的位置
  const farBoat = { x: 90, z: 90, heading: 0, speed: 0 };
  for (let i = 0; i < 600; i += 1) system.update(1 / 60, farBoat, i / 60);
  const held = system.getAnchors()[0];
  assert.ok(Math.hypot(held.x - baseX, held.z - baseZ) > 0.8, 'anchor must stay put while herding is active');
  // 放弃赶鱼：锚点平滑返回原位
  system.setHerdSchool(null);
  const beforeReturn = system.getAnchors()[0];
  for (let i = 0; i < 60; i += 1) system.update(1 / 60, farBoat, i / 60);
  const afterOneSecond = system.getAnchors()[0];
  const distanceBefore = Math.hypot(beforeReturn.x - baseX, beforeReturn.z - baseZ);
  const distanceAfter = Math.hypot(afterOneSecond.x - baseX, afterOneSecond.z - baseZ);
  assert.ok(distanceAfter < distanceBefore - 0.6, `anchor should smoothly return after abandon (${distanceBefore.toFixed(2)} -> ${distanceAfter.toFixed(2)})`);
  for (let i = 0; i < 720; i += 1) system.update(1 / 60, farBoat, i / 60);
  const home = system.getAnchors()[0];
  assert.ok(Math.hypot(home.x - baseX, home.z - baseZ) < 0.2, `anchor should settle back at its original centre, got ${home.x},${home.z}`);
  // 非法 id 被忽略
  system.setHerdSchool(99);
  for (let i = 0; i < 30; i += 1) system.update(1 / 60, farBoat, i / 60);
  assert.ok(Math.hypot(system.getAnchors()[0].x - baseX, system.getAnchors()[0].z - baseZ) < 0.2);
});

test('success hold keeps the anchor in the bay for 20 seconds before it returns', async () => {
  const world = new THREE.Scene();
  const system = await createFishSystem({ world, quality: { name: 'high', fishPerSchool: 6 }, obstacles, rng: mulberry32(37), islands: ISLANDS });
  const [baseX, baseZ] = FISH_SCHOOL_CENTERS[0];
  system.setHerdSchool(0);
  const boat = createBoatState({ x: baseX + 3.5, z: baseZ - 3.5, heading: 0 });
  driveSchoolTowardBay(system, boat, 300);
  const parked = system.getAnchors()[0];
  assert.ok(Math.hypot(parked.x - baseX, parked.z - baseZ) > 0.8);
  // 成功后：停止赶鱼并让锚点停在当前位置 20 秒
  system.setHerdSchool(null);
  assert.equal(typeof system.holdAnchor, 'function');
  system.holdAnchor(0, 20);
  const farBoat = { x: 90, z: 90, heading: 0, speed: 0 };
  for (let i = 0; i < 19 * 60; i += 1) {
    system.update(1 / 60, farBoat, i / 60);
    if (i % 60 === 0) assertSchoolFishLegal(system, `stay hold step ${i}`);
  }
  const duringHold = system.getAnchors()[0];
  assert.ok(Math.hypot(duringHold.x - parked.x, duringHold.z - parked.z) < 0.2, 'anchor must stay in the bay during the 20 second hold');
  for (let i = 0; i < 5 * 60; i += 1) {
    system.update(1 / 60, farBoat, i / 60);
    if (i % 60 === 0) assertSchoolFishLegal(system, `return step ${i}`);
  }
  assertSchoolFishLegal(system, 'after return');
  const returned = system.getAnchors()[0];
  assert.ok(Math.hypot(returned.x - baseX, returned.z - baseZ) < 0.3, 'after the hold the anchor smoothly returns to its original centre');
});

// 机器人：先绕到鱼群背向浅湾一侧 5.5，再向浅湾推进；固定步长 1/60。
async function runRobot(seed, { seconds = 90, fishPerSchool = 15, physics = false } = {}) {
  const dt = 1 / 60;
  const world = new THREE.Scene();
  const system = await createFishSystem({ world, quality: { name: 'high', fishPerSchool }, obstacles, rng: mulberry32(seed), islands: ISLANDS });
  system.setHerdSchool(HERD_TARGET_SCHOOL);
  const herd = createHerdState();
  startHerd(herd);
  const boat = createBoatState(START_POSITION);
  let mode = 'approach';
  let sideSign = 1;
  let elapsed = 0;
  for (let step = 0; step < seconds / dt; step += 1) {
    const fish = schoolFish(system);
    const center = fishCenter(fish);
    const toBay = { x: HERD_BAY.x - center.x, z: HERD_BAY.z - center.z };
    const bayDistance = Math.hypot(toBay.x, toBay.z) || 1;
    const u = { x: toBay.x / bayDistance, z: toBay.z / bayDistance }; // 鱼群 → 浅湾
    const perp = { x: -u.z, z: u.x };
    const behind = { x: center.x - u.x * 5.5, z: center.z - u.z * 5.5 }; // 鱼群背向浅湾一侧 5.5
    const behindDot = (boat.x - center.x) * u.x + (boat.z - center.z) * u.z; // <0 船在鱼群后方（远离浅湾一侧）
    const lateral = (boat.x - center.x) * perp.x + (boat.z - center.z) * perp.z;
    const boatToCenter = Math.hypot(boat.x - center.x, boat.z - center.z);
    let target;
    if (mode === 'push') {
      // 向浅湾推进；鱼群溜到侧面或跑过船头时重新绕位
      target = HERD_BAY;
      if (Math.abs(lateral) > 5.5 || behindDot > 1.5) mode = 'approach';
    } else {
      // 绕位：船在鱼群前侧/侧翼时先绕到侧后方，再站到 behind 点
      if (boatToCenter < 9 && behindDot > -2.5) {
        sideSign = lateral >= 0 ? 1 : -1;
        target = { x: center.x - u.x * 8 + perp.x * sideSign * 8, z: center.z - u.z * 8 + perp.z * sideSign * 8 };
      } else {
        target = behind;
      }
      if (Math.hypot(boat.x - behind.x, boat.z - behind.z) < 1.6 && Math.abs(lateral) < 3) mode = 'push';
    }
    const dx = target.x - boat.x;
    const dz = target.z - boat.z;
    const length = Math.hypot(dx, dz) || 1;
    // physics=true 使用 R5-P 的真实浅水/搁浅与浮标碰撞（与 main.js 同一组参数）；默认保留旧 harness 的鱼群回归口径。
    stepBoat(boat, { moveX: dx / length, moveZ: dz / length, dt }, physics ? { obstacles, buoys, getWaterDepth } : { obstacles });
    system.update(dt, boat, elapsed);
    elapsed += dt;
    if (step % 30 === 0) assertSchoolFishLegal(system, `robot seed ${seed} step ${step}`);
    const events = stepHerd(herd, dt, { fish: schoolFish(system).map(fishUnit => ({ x: fishUnit.x, z: fishUnit.z })) });
    const success = events.find(event => event.type === 'herd-success');
    if (success) {
      // 浅湾里鱼群必须能看见：湾内每条鱼的逻辑/渲染高度都在当地海床之上（≥0.3 净空）
      let minClearance = Infinity;
      for (const fishUnit of schoolFish(system)) {
        if (!herdBayContains(fishUnit.x, fishUnit.z)) continue;
        assert.ok(Math.abs(fishDisplayY(fishUnit, ISLANDS) - fishUnit.y) < 1e-9, 'rendered height must equal legal logical y');
        minClearance = Math.min(minClearance, fishUnit.y - groundHeightAt(fishUnit.x, fishUnit.z, ISLANDS));
      }
      assert.ok(Number.isFinite(minClearance), 'success needs fish inside the bay');
      assertSchoolFishLegal(system, `robot success seed ${seed}`);
      return { seed, success: true, elapsed: success.elapsed, inside: success.inside, total: success.total, minClearance };
    }
  }
  return { seed, success: false, elapsed, inside: herd.inside, total: herd.total, phase: herd.phase };
}

test('a robot boat can herd school 0 into the bay in at least 4 of 5 seeded runs within 90 seconds', async () => {
  const results = [];
  for (const seed of [1, 2026, 777, 424242, 9001]) results.push(await runRobot(seed));
  const successes = results.filter(result => result.success);
  console.log('robot herd results:', results.map(result => result.success ? `${result.seed}:${result.elapsed.toFixed(1)}s` : `${result.seed}:fail(${result.inside}/${result.total})`).join(' '));
  assert.ok(successes.length >= 4, `robot must succeed at least 4/5, got ${successes.length}/5: ${JSON.stringify(results)}`);
  for (const result of successes) assert.ok(result.elapsed <= 90);
  for (const result of successes) assert.ok(result.minClearance >= 0.3, `fish must stay visible above the seabed, got clearance ${result.minClearance}`);
  for (const result of results) assert.equal(result.total, 15, 'all 15 fish of school 0 were simulated');
});

// TASK-04：移动端鱼群数量档（8 鱼/群）同样要能被自然赶入浅湾，沿用 ≥4/5 标准。
test('a robot boat can herd school 0 into the bay at the mobile fish count in at least 4 of 5 seeded runs', async () => {
  const results = [];
  for (const seed of [1, 2026, 777, 424242, 9001]) results.push(await runRobot(seed, { fishPerSchool: 8 }));
  const successes = results.filter(result => result.success);
  console.log('robot herd results (mobile 8 fish):', results.map(result => result.success ? `${result.seed}:${result.elapsed.toFixed(1)}s(${result.inside}/${result.total},clear=${result.minClearance.toFixed(2)})` : `${result.seed}:fail(${result.inside}/${result.total})`).join(' '));
  assert.ok(successes.length >= 4, `robot must succeed at least 4/5 at 8 fish, got ${successes.length}/5: ${JSON.stringify(results)}`);
  for (const result of successes) assert.ok(result.elapsed <= 90);
  for (const result of successes) assert.ok(result.minClearance >= 0.3, `fish clearance ${result.minClearance}`);
  for (const result of results) assert.equal(result.total, 8, 'all 8 fish per school were simulated');
});

// R5-P 真实船体物理对照：把浅水/搁浅/浮标碰撞接入同一赶鱼机器人，验收线仍为每档 ≥4/5。
test('the herd robot still succeeds with R5-P shallow-water and buoy physics enabled', async () => {
  for (const fishPerSchool of [15, 8]) {
    const results = [];
    for (const seed of [1, 2026, 777, 424242, 9001]) {
      results.push(await runRobot(seed, { fishPerSchool, physics: true }));
    }
    const successes = results.filter(result => result.success);
    console.log(`robot herd results (R5-P physics, ${fishPerSchool} fish):`, results.map(result => result.success ? `${result.seed}:${result.elapsed.toFixed(1)}s` : `${result.seed}:fail(${result.inside}/${result.total})`).join(' '));
    assert.ok(successes.length >= 4, `R5-P physics ${fishPerSchool} fish must succeed at least 4/5, got ${successes.length}/5: ${JSON.stringify(results)}`);
    for (const result of successes) assert.ok(result.elapsed <= 90);
    for (const result of results) assert.equal(result.total, fishPerSchool, `all ${fishPerSchool} fish of school 0 were simulated`);
  }
});
