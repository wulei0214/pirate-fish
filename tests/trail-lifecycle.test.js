import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createBoatState, resolveBoatBarriers, START_POSITION, stepBoat } from '../src/game/boat.js';
import { createFishSystem } from '../src/game/fish-school.js';
import { createTrail, stepTrail, trailGuide, trailPilotTarget } from '../src/game/fish-trails.js';
import { createAutoSail, getAutoSailInput } from '../src/game/auto-sail.js';
import { getQualityProfile } from '../src/game/quality.js';
import { createSceneWorld } from '../src/game/scene.js';
import { groundHeightAt } from '../src/game/island-terrain.js';
import { getDockBarrier, HARBOR_ROUTE, PORT_LAYOUT } from '../src/game/scene-art.js';
import { mulberry32 } from '../src/game/atmosphere.js';

function begin(fish, id) {
  const trail = createTrail(id);
  fish.reset({ schoolId: trail.route.stops[0], rng: mulberry32(trail.route.firstSchoolSeed) });
  return trail;
}

test('地图 A 航程活动沿用现有鱼群，只提供方向，不冒用旧图航点', () => {
  for (const id of ['coast', 'offshore']) {
    const trail = createTrail(id, { inVoyage: true });
    const idAtFirstStop = id === 'coast' ? 0 : 5;
    const boat = { x: -23, z: 37, speed: 2.1, heading: 1 };
    const schools = [{ id: idAtFirstStop, x: -44, z: 36, state: 'school' }];
    assert.equal(trail.guiding, false);
    assert.equal(trailPilotTarget(trail, boat, schools), null);
    assert.match(trailGuide(trail, boat, schools).hint, /减速|观察/);
    for (const via of trail.route.transit) assert.deepEqual(via, []);
    assert.equal(createTrail(id).guiding, true, '历史回归仍测既有自动领航');
  }
});

function layout(fish) {
  return fish.units.map(({ schoolId, x, y, z, homeX, homeZ, anchorOffsetX, anchorOffsetZ, instance, instanceIndex }) => {
    const matrix = new THREE.Matrix4();
    instance.mesh.getMatrixAt(instanceIndex, matrix);
    assert.deepEqual(matrix.elements.slice(12, 15), [x, y, z].map(Math.fround), '实例坐标与逻辑位置一致');
    return { schoolId, x, y, z, homeX, homeZ, anchorOffsetX, anchorOffsetZ };
  });
}

test('只有本线首群采用教学布局，切线或普通重开恢复其他鱼的原始位置与锚点偏移', async () => {
  const fish = await createFishSystem({ world: new THREE.Scene(), quality: getQualityProfile(), rng: mulberry32(12) });
  const initial = layout(fish);
  for (const [id, first] of [['coast', 0], ['offshore', 5]]) {
    begin(fish, id);
    const onRoute = layout(fish);
    assert.notDeepEqual(onRoute.filter(f => f.schoolId === first), initial.filter(f => f.schoolId === first));
    assert.deepEqual(onRoute.filter(f => f.schoolId !== first), initial.filter(f => f.schoolId !== first));
    fish.update(0.05, createBoatState(START_POSITION), 0.05);
    begin(fish, id);
    assert.deepEqual(layout(fish), onRoute, '重开同一航线可重现首站');
  }
  fish.reset();
  assert.deepEqual(layout(fish), initial);
});

test('两线首群被惊散后重开，速度、行为阶段和各计时器均回到首帧', async () => {
  const fish = await createFishSystem({ world: new THREE.Scene(), quality: getQualityProfile(), rng: mulberry32(91) });
  for (const id of ['coast', 'offshore']) {
    const first = begin(fish, id).route.stops[0];
    const group = fish.units.filter(f => f.schoolId === first);
    const dynamics = () => group.map(({ vx, vy, vz, state, panic, age, recoverTime, alertTime, fleeHold, regroupTime }) =>
      ({ vx, vy, vz, state, panic, age, recoverTime, alertTime, fleeHold, regroupTime }));
    const fresh = dynamics();
    const { x, z } = fish.getSchoolStatus()[first];
    for (let frame = 1; frame <= 12; frame++) fish.update(0.05, { x, z, speed: 8, heading: 0 }, frame * 0.05);
    assert.ok(group.some(f => f.state === 'flee' && f.panic > 0), `${id} 应先触发真实惊散`);
    begin(fish, id);
    assert.deepEqual(dynamics(), fresh, id);
    assert.equal(fish.getSchoolStatus()[first].flee, 0);
  }
});

async function firstStop(quality, id, guiding) {
  const { world, islands, obstacles } = createSceneWorld(new THREE.Scene(), quality);
  const physics = { obstacles, buoys: HARBOR_ROUTE.buoys, getWaterDepth: (x, z) => -groundHeightAt(x, z, islands) };
  const docks = islands.filter(i => i.type === 'port').map(i => getDockBarrier(i, PORT_LAYOUT.dock));
  const fish = await createFishSystem({ world, quality, obstacles, islands, rng: mulberry32(12) });
  const dt = 1 / quality.targetFps;
  const trail = begin(fish, id);
  trail.guiding = guiding;
  const boat = createBoatState(START_POSITION);
  let target, auto;
  for (let frame = 1; frame <= 40 * quality.targetFps; frame++) {
    if (!target) {
      target = trailPilotTarget(trail, boat, fish.getSchoolStatus());
      if (target) auto = createAutoSail();
    }
    const nav = target ? getAutoSailInput(auto, boat, target, dt) : { input: {} };
    assert.ok(!nav.stuck, `航点 ${trail.navigationIndex} 受阻`);
    if (nav.done) {
      trail.navigationIndex++;
      target = null;
    }
    stepBoat(boat, { ...nav.input, dt }, physics);
    resolveBoatBarriers(boat, docks);
    fish.update(dt, boat, frame * dt);
    const schools = fish.getSchoolStatus();
    const { x, z, alert, flee } = schools[id === 'coast' ? 0 : 5];
    const distance = Math.hypot(boat.x - x, boat.z - z);
    assert.equal(alert + flee, 0);
    if (id === 'coast') {
      assert.equal(boat.speed, 0);
      assert.ok(distance <= 10);
    } else if (frame === 1) assert.ok(distance > 65, '外礁不能在出生点直接观察');
    const event = stepTrail(trail, dt, boat, schools);
    if (!event) continue;
    assert.deepEqual(trail.stamps, [true]);
    assert.equal(trail.guiding, false);
    assert.ok(distance <= 10 && boat.speed <= 1.8);
    return { frame, event, boat };
  }
  assert.fail('首站超时');
}

for (const width of [390, 960, 1440]) {
  const quality = getQualityProfile({ width, dpr: 1, cores: 8, memory: 8, saveData: false });
  test(`${quality.name} 晨巡开局自动领航和停止领航都要静止观察满 2.5 秒才得首印`, async () => {
    for (const guiding of [true, false]) {
      const { frame, event } = await firstStop(quality, 'coast', guiding);
      assert.equal(frame, 2.5 * quality.targetFps);
      assert.equal(event.schoolId, 0);
    }
  });
  test(`${quality.name} 外礁按生产首群布局实航，驶离出生点并安静观察余烬橙`, async () => {
    const { event, boat } = await firstStop(quality, 'offshore', true);
    assert.equal(event.schoolId, 5);
    assert.equal(event.speciesId, 'orange');
    assert.ok(Math.hypot(boat.x - START_POSITION.x, boat.z - START_POSITION.z) > 60);
  });
}
