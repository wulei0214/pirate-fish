import test from 'node:test';
import assert from 'node:assert/strict';
import { createTrail, stepTrail, trailGuide, trailApproachPoint, trailPilotTarget, readTrailBest, saveTrailBest } from '../src/game/fish-trails.js';
import * as THREE from 'three';
import { createSceneWorld } from '../src/game/scene.js';
import { createFishSystem } from '../src/game/fish-school.js';
import { getDockBarrier, HARBOR_ROUTE, PORT_LAYOUT } from '../src/game/scene-art.js';
import { groundHeightAt } from '../src/game/island-terrain.js';
import { createBoatState, START_POSITION, stepBoat, resolveBoatBarriers } from '../src/game/boat.js';
import { createAutoSail, getAutoSailInput } from '../src/game/auto-sail.js';
import { mulberry32 } from '../src/game/atmosphere.js';

const boat = { x: 0, z: 0, speed: 0 };
const school = (id, props = {}) => ({ id, x: 0, z: -9, count: 15, ...props });

test('寻踪按群编号而非鱼种计站：先到下一站或另一群银光鱼不能盖章', () => {
  const trail = createTrail('coast');
  assert.equal(stepTrail(trail, 3, boat, [school(4), school(1)]), null);
  assert.equal(trail.stamps.length, 0);
  assert.equal(stepTrail(trail, 2.4, boat, [school(0)]), null);
  assert.equal(stepTrail(trail, 0.1, boat, [school(0)]).speciesId, 'silver');
  assert.deepEqual(trail.stamps, [true]);
  assert.equal(trailPilotTarget(trail, boat, [school(1)]), null, '不能替玩家自动开始下一站');
  assert.equal(stepTrail(trail, 4, boat, [school(0)]), null);
  assert.equal(trailGuide(trail, boat, [school(1, { x: 30, z: 0 })]).direction, '东');
});

test('寻踪经过的时间由步进累加，未盖章也不能丢失航线计时', () => {
  const trail = createTrail('coast');
  assert.equal(trail.elapsed, 0);
  stepTrail(trail, 1.25, boat, [school(4)]);
  assert.equal(trail.elapsed, 1.25);
  stepTrail(trail, 0.75, boat, [school(4)]);
  assert.equal(trail.elapsed, 2);
});

test('自动寻踪把目标放在鱼群外侧的安全观察距离，不直接撞进鱼群', () => {
  const point = trailApproachPoint({ x: -30, z: 35 }, { x: -39, z: 32 });
  assert.ok(Math.abs(Math.hypot(point.x + 39, point.z - 32) - 8.5) < 1e-9);
  assert.ok(point.x > -39, '从出生点接近港湾鱼群时应停在鱼群东侧');
  const centered = trailApproachPoint(boat, school(0, { x: 0, z: 0 }));
  assert.equal(Math.hypot(centered.x, centered.z), 8.5, '从群心接管时也要驶离惊鱼区');
});

test('手动抄近路到达观察圈后再开领航，不应把船带回已经绕过的航点', () => {
  const trail = createTrail('offshore');
  trail.guiding = false;
  const schools = [school(5)];
  stepTrail(trail, 1, boat, schools);
  trail.guiding = true;
  assert.equal(trailPilotTarget(trail, boat, schools), null);
  const next = trailPilotTarget(trail, boat, [school(5, { z: -11 })]);
  assert.equal(next.x, 0);
  assert.equal(next.z, -2.5, '鱼群漂远只需重新接近它，而不是从上一段航道重走');
});

test('仅当前群的惊动扣掉本站静海印，仍可完成；过快、太远、尚在逃离均不能观察', () => {
  const trail = createTrail('offshore');
  assert.equal(stepTrail(trail, 3, boat, [school(5, { z: -12 })]), null);
  assert.equal(stepTrail(trail, 3, { ...boat, speed: 2 }, [school(5)]), null);
  assert.equal(stepTrail(trail, 3, boat, [school(5, { alert: 1 })]), null);
  assert.equal(stepTrail(trail, 3, boat, [school(5, { flee: 2 })]), null);
  assert.equal(stepTrail(trail, 2.5, boat, [school(5)]).quiet, false);
  assert.equal(stepTrail(trail, 2.5, boat, [school(2), school(5, { flee: 2 })]).quiet, true);
  const last = stepTrail(trail, 2.5, boat, [school(4)]);
  assert.equal(last.complete, true);
  assert.deepEqual(trail.stamps, [false, true, true]);
  assert.equal(stepTrail(trail, 4, boat, [school(4)]), null);
  assert.equal(trailGuide(trail, boat, []), null);
  assert.equal(createTrail('offshore').stamps.length, 0);
});

test('航线独立存储静海印和最快时间，拒绝损坏记录，写失败不冒充成功', () => {
  const store = new Map();
  const storage = { getItem: key => store.get(key), setItem: (key, value) => store.set(key, value) };
  const trail = createTrail('coast');
  assert.equal(readTrailBest('coast', storage), null);
  assert.equal(saveTrailBest(trail, storage), false);
  for (const id of [0, 1, 3]) stepTrail(trail, 2.5, boat, [school(id)]);
  assert.equal(saveTrailBest(trail, storage), true);
  assert.deepEqual(readTrailBest('coast', storage), { quiet: 3, time: 7.5 });
  stepTrail(trail, 8, boat, [school(3)]);
  assert.equal(trail.elapsed, 7.5, '完成后计时必须冻结');
  store.clear();
  trail.elapsed = 80.75;
  assert.equal(saveTrailBest(trail, storage), true);
  trail.elapsed = 51.25;
  trail.stamps[0] = false;
  assert.equal(saveTrailBest(trail, storage), true);
  assert.deepEqual(readTrailBest('coast', storage), { quiet: 3, time: 51.25 });
  assert.equal(readTrailBest('offshore', storage), null);
  assert.equal(readTrailBest('coast', { getItem: () => '{"quiet":4,"time":-8}' }), null);
  assert.equal(readTrailBest('coast', { getItem: () => '{' }), null);
  assert.equal(saveTrailBest(trail, { ...storage, setItem() { throw Error('quota'); } }), false);
});

test('航线用实际游玩时间计成绩，卡顿不加速静观进度', () => {
  const trail = createTrail('coast');
  assert.equal(stepTrail(trail, 0.05, boat, [school(0)], 3), null);
  assert.equal(trail.elapsed, 3);
  assert.equal(trailGuide(trail, boat, [school(0)]).progress, 0.02);
});

for (const [id, order] of [['coast', [0, 1, 3]], ['offshore', [5, 2, 4]]]) {
  test(`${id} 航道可经真实岛岸、水深、浮标和动态鱼群依次完成三站`, async () => {
    const quality = { name: 'high', fishPerSchool: 15, shadows: false, shadowMapSize: 512 };
    const { world, islands, obstacles } = createSceneWorld(new THREE.Scene(), quality);
    const physics = { obstacles, buoys: HARBOR_ROUTE.buoys, getWaterDepth: (x, z) => -groundHeightAt(x, z, islands) };
    const docks = islands.filter(i => i.type === 'port').map(i => getDockBarrier(i, PORT_LAYOUT.dock));
    const fish = await createFishSystem({ world, quality, obstacles, islands, rng: mulberry32(1) });
    const vessel = createBoatState(START_POSITION);
    const trail = createTrail(id);
    const visited = [];
    const dt = 1 / 30;
    let target, auto;
    for (let frame = 0; frame < 90 * 30; frame++) {
      if (!target) {
        target = trailPilotTarget(trail, vessel, fish.getSchoolStatus());
        auto = createAutoSail();
      }
      const nav = target ? getAutoSailInput(auto, vessel, target, dt) : { input: {} };
      assert.ok(!nav.stuck, `第 ${visited.length + 1} 站在 ${vessel.x},${vessel.z} 受阻`);
      stepBoat(vessel, { ...nav.input, dt }, physics);
      resolveBoatBarriers(vessel, docks);
      fish.update(dt, vessel, trail.elapsed + dt);
      const event = stepTrail(trail, dt, vessel, fish.getSchoolStatus());
      if (event) {
        visited.push(event.schoolId);
        if (event.complete) break;
        assert.equal(trail.guiding, false);
        trail.guiding = true;
        target = null;
      } else if (nav.done) {
        trail.navigationIndex++;
        target = null;
      }
    }
    assert.deepEqual(visited, order);
  });
}
