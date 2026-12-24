import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  SPLASH_BURST_SIZE,
  SPLASH_CAPACITY,
  SPLASH_COLORS,
  SPLASH_GROUP_COOLDOWN,
  SPLASH_MAX_LIFETIME,
  SPLASH_MAX_RISE,
  SPLASH_MAX_SIZE,
  SPLASH_MAX_SPEED,
  SPLASH_MIN_LIFETIME,
  SPLASH_MIN_RISE,
  SPLASH_MIN_SIZE,
  SPLASH_MIN_SPEED,
  SPLASH_Y_START,
  createSplashSystem,
  splashBurstSizeFor,
  splashCapacityFor,
} from '../src/game/splash-particles.js';
import { FISH_SCHOOL_CENTERS, createFishSystem } from '../src/game/fish-school.js';
import { getQualityProfile } from '../src/game/quality.js';

const dt = 1 / 60;

// 固定种子（可复现）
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

const FAR_BOAT = { x: 90, z: 90, heading: 0, speed: 0 };

function makeSplash(quality = { name: 'high' }, seed = 7) {
  const world = new THREE.Scene();
  const splash = createSplashSystem({ world, quality, seed });
  return { world, splash };
}

// 带水花回调的鱼群系统；events 收集惊散事件。
async function makeFish({ fishPerSchool = 8, seed = 11, quality = { name: 'high', fishPerSchool }, splash = null } = {}) {
  const world = new THREE.Scene();
  const events = [];
  const system = await createFishSystem({
    world,
    quality: { name: 'high', fishPerSchool },
    obstacles: [],
    rng: mulberry32(seed),
    onSplash: event => {
      events.push(event);
      if (splash) splash.emitSplash({ x: event.x, z: event.z });
    },
  });
  return { world, system, events };
}

function driveBoatThrough(schoolId, { dir = 1, startDistance = 9, steps = 360, speed = 4.5 } = {}) {
  // dir=1：从西侧驶向东；dir=-1：从东侧驶向西。返回每步回调。
  const center = FISH_SCHOOL_CENTERS[schoolId];
  const boat = { x: center[0] - dir * startDistance, z: center[1] + 0.4, heading: Math.PI / 2, speed };
  return { boat, advance: () => { boat.x += dir * speed * dt; return boat; } };
}

async function waitCalm(system, boat, startTime, maxSeconds = 12) {
  let time = startTime;
  for (let i = 0; i < maxSeconds / dt; i += 1) {
    system.update(dt, boat, time);
    time += dt;
    const stats = system.getStats();
    if (stats.fleeing === 0 && stats.pending === 0 && stats.recovering === 0) return { time, seconds: (i + 1) * dt };
  }
  return { time, seconds: maxSeconds, calm: false };
}

test('splash particles: one instanced mesh, above water, capacity by quality tier', () => {
  const high = makeSplash(getQualityProfile({ width: 1440, dpr: 1, cores: 12, memory: 16, saveData: false }));
  assert.equal(high.splash.capacity, 96);
  assert.equal(high.splash.mesh.isInstancedMesh, true);
  assert.equal(high.splash.mesh.userData.aboveWater, true, 'splash must be excluded from the underwater pass');
  assert.equal(high.splash.mesh.name, 'fish-splash');
  assert.equal(high.splash.mesh.count, 96);
  assert.equal(high.splash.mesh.visible, false, 'no draw call before first emission');
  assert.equal(high.world.children.filter(child => child.isMesh).length, 1, 'exactly one mesh added to the scene');
  assert.deepEqual({ ...SPLASH_CAPACITY }, { high: 96, balanced: 64, mobile: 32 });
  assert.deepEqual({ ...SPLASH_BURST_SIZE }, { high: 20, balanced: 14, mobile: 10 });
  assert.equal(SPLASH_GROUP_COOLDOWN, 1.0);
  const balanced = getQualityProfile({ width: 900, dpr: 1, cores: 8, memory: 8, saveData: false });
  const mobile = getQualityProfile({ width: 390, dpr: 3, cores: 4, memory: 4, saveData: true });
  assert.deepEqual([high.splash.capacity, splashCapacityFor(balanced), splashCapacityFor(mobile)], [96, 64, 32]);
  assert.equal(balanced.splashCapacity, 64);
  assert.equal(mobile.splashCapacity, 32);
  assert.equal(splashBurstSizeFor(balanced), 14);
  assert.equal(splashBurstSizeFor({ name: 'mobile', splashCapacity: 999 }), 10);
  assert.equal(splashCapacityFor({ name: 'mobile', splashCapacity: 999 }), 32, 'tier capacity is a hard ceiling');
  // 几何/材质只创建一次，多次更新/发射不新建对象
  const geometry = high.splash.mesh.geometry;
  const material = high.splash.mesh.material;
  high.splash.emitSplash({ x: 1, z: 2 });
  for (let i = 0; i < 90; i += 1) high.splash.update(dt);
  high.splash.emitSplash({ x: 3, z: 4 });
  for (let i = 0; i < 90; i += 1) high.splash.update(dt);
  assert.equal(high.splash.mesh.geometry, geometry);
  assert.equal(high.splash.mesh.material, material);
  assert.equal(high.world.children.filter(child => child.isMesh).length, 1);
  assert.ok(SPLASH_COLORS.length >= 2);
});

test('splash particles: burst starts in the configured ranges and moves outward, up, then shrinks', () => {
  const { splash } = makeSplash({ name: 'high' }, 3);
  const spawned = splash.emitSplash({ x: 5, z: 7 });
  assert.equal(spawned, splash.burstSize);
  assert.equal(splash.getStats().bursts, 1);
  assert.deepEqual(splash.getStats().lastBurst, { x: 5, z: 7, y: SPLASH_Y_START, count: splash.burstSize });
  assert.equal(splash.mesh.visible, true);
  const start = splash.getParticles();
  assert.equal(start.length, splash.burstSize);
  for (const p of start) {
    assert.equal(p.x, 5);
    assert.equal(p.z, 7);
    assert.ok(p.y >= SPLASH_Y_START - 1e-9 && p.y <= SPLASH_Y_START + 0.03);
    const horizontal = Math.hypot(p.vx, p.vz);
    assert.ok(horizontal >= SPLASH_MIN_SPEED - 1e-9 && horizontal <= SPLASH_MAX_SPEED + 1e-9, `horizontal speed ${horizontal}`);
    assert.ok(p.vy >= SPLASH_MIN_RISE - 1e-9 && p.vy <= SPLASH_MAX_RISE + 1e-9, `rise ${p.vy}`);
    assert.ok(p.life >= SPLASH_MIN_LIFETIME - 1e-9 && p.life <= SPLASH_MAX_LIFETIME + 1e-9, `life ${p.life}`);
    assert.ok(p.size >= SPLASH_MIN_SIZE - 1e-9 && p.size <= SPLASH_MAX_SIZE + 1e-9, `size ${p.size}`);
    assert.ok(p.vy > 0, 'particles pop up briefly');
  }
  // 向外扩散 + 上扬（短时间后离中心更远、比起点更高）
  splash.update(0.06);
  const afterRise = splash.getParticles();
  assert.ok(afterRise.length > 0);
  for (const p of afterRise) {
    assert.ok(Math.hypot(p.x - 5, p.z - 7) > 0, 'particles radiate outward from the burst centre');
    assert.ok(p.y > SPLASH_Y_START, 'particles rise above the water surface');
  }
  // 逐渐缩小：取存活最久的一粒，比较两时刻的矩阵缩放
  const longLived = afterRise.reduce((best, p) => (p.life > best.life ? p : best), afterRise[0]);
  const before = new THREE.Matrix4();
  const after = new THREE.Matrix4();
  const beforeDecompose = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), scale: new THREE.Vector3() };
  const afterDecompose = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), scale: new THREE.Vector3() };
  splash.mesh.getMatrixAt(longLived.index, before);
  before.decompose(beforeDecompose.position, beforeDecompose.quaternion, beforeDecompose.scale);
  const scaleBefore = beforeDecompose.scale.x;
  splash.update(0.3);
  const stillAlive = splash.getParticles().find(p => p.index === longLived.index);
  assert.ok(stillAlive, 'the longest lived particle is still expanding');
  splash.mesh.getMatrixAt(longLived.index, after);
  after.decompose(afterDecompose.position, afterDecompose.quaternion, afterDecompose.scale);
  const scaleAfter = afterDecompose.scale.x;
  assert.ok(scaleAfter < scaleBefore, `particle should shrink (${scaleBefore} -> ${scaleAfter})`);
  assert.ok(scaleAfter > 0);
  // 生命周期结束后回收：最多 0.9 秒后全部消失
  for (let i = 0; i < 90; i += 1) splash.update(dt);
  assert.equal(splash.getParticles().length, 0);
  assert.equal(splash.getStats().active, 0);
  assert.equal(splash.mesh.visible, false);
});

test('splash particles: expiry recycles slots and re-emission reuses the same mesh', () => {
  const { world, splash } = makeSplash({ name: 'high' }, 5);
  splash.emitSplash({ x: 0, z: 0 });
  for (let i = 0; i < 30; i += 1) splash.update(dt);
  assert.ok(splash.getStats().active > 0);
  for (let i = 0; i < 60; i += 1) splash.update(dt);
  assert.equal(splash.getStats().active, 0, 'all particles expire after the max lifetime');
  assert.equal(splash.getParticles().length, 0);
  for (let i = 0; i < 96; i += 1) {
    const matrix = new THREE.Matrix4();
    splash.mesh.getMatrixAt(i, matrix);
    assert.equal(matrix.elements[0], 0, 'expired slots are zero-scaled and hidden');
  }
  const emittedBefore = splash.getStats().emitted;
  const spawned = splash.emitSplash({ x: 2, z: 3 });
  assert.equal(spawned, splash.burstSize);
  assert.equal(splash.getStats().active, splash.burstSize);
  assert.equal(splash.getStats().emitted, emittedBefore + splash.burstSize);
  assert.equal(splash.mesh.visible, true);
  assert.equal(world.children.filter(child => child.isMesh).length, 1, 'no new mesh was created');
});

test('splash particles: capacity exhaustion drops extra particles instead of growing', () => {
  const { world, splash } = makeSplash({ name: 'mobile' }, 9);
  assert.equal(splash.capacity, 32);
  const first = splash.emitSplash({ x: 1, z: 2, count: 500 });
  assert.equal(first, 32, 'a single burst can never exceed the capacity');
  assert.equal(splash.getParticles().length, 32);
  const activeBefore = splash.getStats().active;
  const droppedBefore = splash.getStats().dropped;
  const extra = splash.emitSplash({ x: 1, z: 2, count: 10 });
  assert.equal(extra, 0);
  assert.equal(splash.getStats().active, activeBefore);
  assert.equal(splash.getStats().dropped, droppedBefore + 10);
  for (let i = 0; i < 20; i += 1) splash.emitSplash({ x: 4, z: 5 });
  assert.ok(splash.getStats().active <= 32);
  assert.equal(splash.getParticles().length <= 32, true);
  assert.equal(splash.mesh.count, 32);
  assert.equal(world.children.filter(child => child.isMesh).length, 1);
  // 负/异常 count 不炸、也不会超过容量
  const weird = splash.emitSplash({ x: 1, z: 2, count: -5 });
  assert.ok(Number.isFinite(weird) && weird >= 0 && weird <= 32);
});

test('splash particles: same seed and inputs reproduce identical particles and matrices', () => {
  const run = seed => {
    const { splash } = makeSplash({ name: 'high' }, seed);
    splash.emitSplash({ x: 1.5, z: -2.5 });
    for (let i = 0; i < 12; i += 1) splash.update(dt);
    splash.emitSplash({ x: -3, z: 4 });
    for (let i = 0; i < 20; i += 1) splash.update(dt);
    return {
      particles: splash.getParticles(),
      matrices: Array.from(splash.mesh.instanceMatrix.array),
      stats: splash.getStats(),
    };
  };
  const a = run(42);
  const b = run(42);
  assert.deepEqual(a, b);
  const c = run(43);
  assert.notDeepEqual(a.particles, c.particles);
  assert.notDeepEqual(a.matrices, c.matrices);
});

test('splash particles: invalid coordinates and times never produce NaN', () => {
  const { splash } = makeSplash({ name: 'high' }, 11);
  assert.equal(splash.emitSplash({ x: Number.NaN, z: 0 }), 0);
  assert.equal(splash.emitSplash({ x: 0, z: Number.POSITIVE_INFINITY }), 0);
  assert.equal(splash.emitSplash({ x: 'a', z: 1 }), 0);
  assert.equal(splash.emitSplash(), 0);
  assert.equal(splash.getStats().active, 0);
  const spawned = splash.emitSplash({ x: 2, z: 3 });
  assert.equal(spawned, splash.burstSize);
  splash.update(Number.NaN);
  splash.update(-1);
  splash.update(Number.POSITIVE_INFINITY);
  splash.update('nope');
  splash.update(1e9); // 异常大步长被钳到 0.25 秒
  assert.ok(splash.getStats().active > 0, 'a huge dt does not wipe or explode the pool');
  for (let i = 0; i < 20; i += 1) splash.update(0.05);
  const stats = splash.getStats();
  for (const value of [stats.active, stats.capacity, stats.burstSize, stats.bursts, stats.emitted, stats.dropped, stats.meshCount]) {
    assert.ok(Number.isFinite(value), 'stats stay finite');
  }
  for (const p of splash.getParticles()) {
    for (const value of [p.x, p.y, p.z, p.vx, p.vy, p.vz, p.age, p.life, p.size]) assert.ok(Number.isFinite(value), 'particle values stay finite');
  }
  for (const value of splash.mesh.instanceMatrix.array) assert.ok(Number.isFinite(value), 'matrices stay finite');
  assert.equal(splash.emitSplash({ x: 1, z: 1, count: Number.NaN }), splash.burstSize, 'NaN count falls back to the tier burst size');
});

test('fish scare event fires once per school episode, at the live centre, and never during alert only', async () => {
  const splash = createSplashSystem({ world: new THREE.Scene(), quality: { name: 'high' }, seed: 7 });
  const { system, events } = await makeFish({ fishPerSchool: 8, seed: 11, splash });
  const { boat, advance } = driveBoatThrough(0);
  let sawAlertOnly = false;
  let firstEvent = null;
  let maxFleeingAfterEvent = 0;
  let liveCenterAtEvent = null;
  let meanAtEvent = null;
  let time = 0;
  for (let step = 0; step < 240; step += 1) {
    advance();
    const before = events.length;
    system.update(dt, boat, time);
    time += dt;
    const status = system.getSchoolStatus()[0];
    if (status.alert > 0 && status.flee === 0) {
      sawAlertOnly = true;
      assert.equal(events.length, before, 'alert alone must not trigger a splash');
    }
    if (events.length > before) {
      assert.equal(events.length, before + 1, 'staggered flee must not emit extra events in one step');
      firstEvent = { event: events[events.length - 1], status };
      liveCenterAtEvent = { x: status.x, z: status.z };
      let meanX = 0;
      let meanZ = 0;
      for (const fish of system.getSchoolFish(0)) { meanX += fish.x; meanZ += fish.z; }
      meanAtEvent = { x: meanX / system.getSchoolFish(0).length, z: meanZ / system.getSchoolFish(0).length };
    }
    if (firstEvent) maxFleeingAfterEvent = Math.max(maxFleeingAfterEvent, status.flee);
  }
  assert.ok(sawAlertOnly, 'the test must observe alert fish before any flee');
  assert.ok(firstEvent, 'fish should flee and raise a splash event');
  assert.equal(events.length, 1, 'one continuous scare = exactly one group splash');
  assert.equal(firstEvent.event.schoolId, 0);
  assert.ok(firstEvent.event.newlyFlee >= 1);
  assert.ok(firstEvent.status.flee >= 1, 'a splash event is emitted in the same step fish enter flee');
  assert.ok(maxFleeingAfterEvent > 1, 'staggered fish joined the flee after the first splash');
  // 发射位置 = 当时鱼群实时中心（鱼位置均值），不是固定锚点
  const liveCenter = liveCenterAtEvent;
  assert.ok(Math.abs(firstEvent.event.x - liveCenter.x) < 1e-9);
  assert.ok(Math.abs(firstEvent.event.z - liveCenter.z) < 1e-9);
  assert.ok(Math.abs(firstEvent.event.x - meanAtEvent.x) < 1e-9);
  assert.ok(Math.abs(firstEvent.event.z - meanAtEvent.z) < 1e-9);
  // 只发了一次水花 burst，且中心与事件一致
  assert.equal(splash.getStats().bursts, 1);
  assert.deepEqual(splash.getStats().lastBurst, { x: liveCenter.x, z: liveCenter.z, y: SPLASH_Y_START, count: splash.burstSize });
});

test('fish scare events are independent per school and the splash only fires when flee really starts', async () => {
  const { system, events } = await makeFish({ fishPerSchool: 6, seed: 13 });
  const { boat, advance } = driveBoatThrough(0);
  let time = 0;
  for (let step = 0; step < 120; step += 1) {
    advance();
    system.update(dt, boat, time);
    time += dt;
    if (events.length >= 1) break;
  }
  assert.equal(events.length, 1);
  assert.equal(events[0].schoolId, 0);
  const stamp = events[0].time;
  // 立刻把船放到 1 号鱼群中心：0 号群冷却未过，但 1 号群要能独立触发
  const [sx, sz] = FISH_SCHOOL_CENTERS[1];
  const other = { x: sx, z: sz, heading: 0, speed: 0 };
  for (let i = 0; i < 60; i += 1) {
    system.update(dt, other, time);
    time += dt;
    if (events.some(event => event.schoolId === 1)) break;
  }
  const school1 = events.filter(event => event.schoolId === 1);
  assert.equal(school1.length, 1, 'school 1 triggers its own single splash');
  assert.ok(school1[0].time - stamp < SPLASH_GROUP_COOLDOWN, 'school 1 fired while school 0 cooldown was still running');
  assert.equal(events.filter(event => event.schoolId === 0).length, 1, 'school 0 did not fire again during its own flee episode');
  assert.ok(Math.abs(events[1].x - system.getSchoolStatus()[1].x) < 5, 'event is at the school 1 live area');
  for (const event of events) assert.ok(event.schoolId === 0 || event.schoolId === 1);
});

test('fish re-flee after the threat leaves triggers a fresh splash from the moved school centre', async () => {
  const { system, events } = await makeFish({ fishPerSchool: 8, seed: 11 });
  let time = 0;
  // 第 1 次惊散
  let run = driveBoatThrough(0);
  for (let step = 0; step < 360 && events.length === 0; step += 1) {
    run.advance();
    system.update(dt, run.boat, time);
    time += dt;
  }
  assert.equal(events.length, 1);
  // 船开走，等鱼群完全恢复
  const calm1 = await waitCalm(system, FAR_BOAT, time);
  assert.ok(calm1.calm !== false, 'fish recover after the threat leaves');
  time = calm1.time;
  // 把鱼群赶到另一处（赶鱼锚点跟随），让鱼群中心离开初始锚点
  system.setHerdSchool(0);
  const push = driveBoatThrough(0, { dir: -1, startDistance: 9, steps: 240 });
  for (let step = 0; step < 240; step += 1) {
    push.advance();
    system.update(dt, push.boat, time);
    time += dt;
  }
  // 船开走，保持赶鱼状态让锚点停在被赶到的地方，等鱼群安顿
  const calm2 = await waitCalm(system, FAR_BOAT, time);
  assert.ok(calm2.calm !== false, 'fish settle after herding');
  time = calm2.time;
  system.setHerdSchool(null);
  const movedCenter = system.getSchoolStatus()[0];
  const anchor = system.getAnchors()[0];
  assert.ok(Math.hypot(movedCenter.x - FISH_SCHOOL_CENTERS[0][0], movedCenter.z - FISH_SCHOOL_CENTERS[0][1]) > 1.5, 'the school was moved away from its original anchor');
  // 第 2 次惊散：从西侧再次靠近
  const eventsBefore = events.length;
  const approach = { x: movedCenter.x - 9, z: movedCenter.z + 0.4, heading: Math.PI / 2, speed: 4.5 };
  let second = null;
  for (let step = 0; step < 360; step += 1) {
    approach.x += 4.5 * dt;
    system.update(dt, approach, time);
    time += dt;
    if (events.length > eventsBefore) { second = events[events.length - 1]; break; }
  }
  assert.ok(second, 'a new scare after calm triggers a new splash');
  assert.equal(events.length, eventsBefore + 1);
  assert.equal(second.schoolId, 0);
  assert.ok(second.time - events[0].time > SPLASH_GROUP_COOLDOWN);
  const live = system.getSchoolStatus()[0];
  assert.ok(Math.abs(second.x - live.x) < 1e-9);
  assert.ok(Math.abs(second.z - live.z) < 1e-9);
  assert.ok(Math.abs(second.x - anchor.x) > 0.5 || Math.abs(second.z - anchor.z) > 0.5, 'splash centre follows live fish, not the anchor constant');
  assert.ok(Math.hypot(second.x - FISH_SCHOOL_CENTERS[0][0], second.z - FISH_SCHOOL_CENTERS[0][1]) > 1.0, 'splash centre is not the original FISH_SCHOOL_CENTERS entry');
});

test('the splash callback does not alter fish positions, states or anchors (boids untouched)', async () => {
  const withSplash = await makeFish({ fishPerSchool: 8, seed: 17, splash: createSplashSystem({ world: new THREE.Scene(), quality: { name: 'high' }, seed: 7 }) });
  const withoutSplash = await makeFish({ fishPerSchool: 8, seed: 17 });
  const a = driveBoatThrough(0);
  const b = driveBoatThrough(0);
  let time = 0;
  for (let step = 0; step < 240; step += 1) {
    a.advance();
    b.advance();
    withSplash.system.update(dt, a.boat, time);
    withoutSplash.system.update(dt, b.boat, time);
    time += dt;
  }
  assert.ok(withSplash.events.length >= 1, 'the splash system was actually exercised');
  assert.equal(withSplash.system.units.length, withoutSplash.system.units.length);
  for (let i = 0; i < withSplash.system.units.length; i += 1) {
    const fa = withSplash.system.units[i];
    const fb = withoutSplash.system.units[i];
    assert.equal(fa.state, fb.state);
    assert.ok(Math.abs(fa.x - fb.x) < 1e-12 && Math.abs(fa.z - fb.z) < 1e-12 && Math.abs(fa.y - fb.y) < 1e-12, 'fish simulation is deterministic and untouched');
  }
  assert.deepEqual(withSplash.system.getAnchors(), withoutSplash.system.getAnchors());
});

