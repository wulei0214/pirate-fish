import test from 'node:test';
import assert from 'node:assert/strict';
import * as sea from '../src/career-v2/sea-view.js';
import { RULES } from '../src/career-v2/rules-config.js';
import { WORLD } from '../src/career-v2/world.js';
import { createShoreGeometry } from '../src/game/island-terrain.js';

const { sampleCareerSeaHeight, createCareerWake, isCareerFishSchoolVisible, getCareerBerthFloatPositions } = sea;

function spread(values) {
  return Math.max(...values) - Math.min(...values);
}

test('可见海面起伏随时间变化，船边保留较平缓的实际吃水区', () => {
  assert.equal(typeof sampleCareerSeaHeight, 'function');
  const boat = { x: 70, z: 50 };
  const times = [0, 1, 2, 3, 4, 5, 6];
  const offshore = times.map(t => sampleCareerSeaHeight(81, 58, t, 1, boat));
  const waterline = times.map(t => sampleCareerSeaHeight(71, 51, t, 1, boat));
  assert.ok(spread(offshore) > .45);
  assert.ok(spread(waterline) > .04 && spread(waterline) < .32);
  assert.ok(spread(times.map(t => sampleCareerSeaHeight(81, 58, t, 4, boat))) > spread(offshore));
});

test('晴天和风暴的浪峰均不盖过四座岛的干沙滩或港口栈桥', () => {
  for (const island of WORLD.islands) {
    const { x, z, radius, seed, type, berth, dockBarrier } = island;
    const shore = createShoreGeometry(radius, seed, type, type);
    const p = shore.attributes.position;
    const dryPoints = [{ x, z, height: .04 },
      { x: dockBarrier.ax, z: dockBarrier.az, height: .47 }, { x: dockBarrier.bx, z: dockBarrier.bz, height: .47 }];
    for (let i = 0; i < p.count; i++) {
      if (p.getY(i) > 0) dryPoints.push({ x: x + p.getX(i), z: z + p.getZ(i), height: p.getY(i) });
    }
    shore.dispose();
    for (const {x, z, height} of dryPoints) for (const wave of [.6,4.6]) for (let it=0; it<64; it++) {
      const y = sampleCareerSeaHeight(x,z,180+it*.137,wave,berth);
      assert.ok(y <= height, `${island.id} ${x.toFixed(1)},${z.toFixed(1)} 水面 ${y.toFixed(3)} > 地面 ${height.toFixed(3)}`);
    }
  }
});

test('尾迹留在旧世界坐标，转舵后不随船转动，到时消散且读档跳转不残留', () => {
  assert.equal(typeof createCareerWake, 'function');
  const sample = createCareerWake();
  const boat = { x: 12, z: 8, heading: 0, speed: 7 };
  const first = sample(boat, 10)[0];
  assert.equal(first.x, 12);
  assert.ok(first.y > 5 && first.y < 6);
  const stern = first.toArray().slice(0, 3);
  const turned = sample({ ...boat, x: 13.5, heading: Math.PI / 2 }, 10.3);
  assert.ok(turned[1].x < 12 && Math.abs(turned[1].y - 8) < 1e-6);
  assert.deepEqual(turned[0].toArray().slice(0, 3), stern);
  const stopped = sample({ ...boat, x: 13.5, speed: 0 }, 13);
  assert.ok(stopped.every(point => point.w === 0));
  sample(boat, 14);
  const jumped = sample({ ...boat, x: 260, speed: 0 }, 14.05);
  assert.ok(jumped.every(point => point.w === 0));
});

test('鱼群不会标记海鸟地点；当天钓尽隐藏，次日恢复', () => {
  assert.equal(typeof isCareerFishSchoolVisible, 'function');
  const fish = WORLD.sites.find(site => site.kind === 'fish');
  const birds = WORLD.sites.find(site => site.kind === 'birds');
  assert.equal(isCareerFishSchoolVisible({ clock: 8, fishDays: {} }, birds), false);
  assert.equal(isCareerFishSchoolVisible({ clock: 8, fishDays: {} }, fish), true);
  const fishDays = { [fish.id]: { day: 0, count: RULES.fishLimit } };
  assert.equal(isCareerFishSchoolVisible({ clock: 23.9, fishDays }, fish), false);
  assert.equal(isCareerFishSchoolVisible({ clock: 24, fishDays }, fish), true);
});

test('母港浮标在实际泊位两侧，入口沿艏向净空', () => {
  assert.equal(typeof getCareerBerthFloatPositions, 'function');
  const { berth } = WORLD.islands[0];
  const [left, right] = getCareerBerthFloatPositions(berth);
  assert.ok(left.z < berth.z && right.z > berth.z);
  assert.ok(Math.abs(left.z + right.z - 2 * berth.z) < 1e-9);
  assert.ok(Math.abs(left.x - right.x) < 1e-9);
  assert.ok(left.x > berth.x && left.x - berth.x < RULES.berthRange);
  assert.ok(right.z - left.z > 5);
});
