import assert from 'node:assert/strict';
import test from 'node:test';
import { stepHelm } from '../src/career-v2/helm.js';
import { BOAT_LENGTH } from '../src/game/boat.js';

const cruising = { speed: 7, gear: 2, sail: false, fuel: 30, condition: 100, pilot: null };

function advance(boat, flow, frames, rudder = 0) {
  for (let i = 0; i < frames; i++) {
    boat = stepHelm(boat, { rudder }, flow, 1 / 60);
    assert.ok(Math.abs(boat.x) + Math.abs(Math.sin(boat.heading)) * BOAT_LENGTH / 2 <= 2000, '船身越过东西界');
    assert.ok(Math.abs(boat.z) + Math.abs(Math.cos(boat.heading)) * BOAT_LENGTH / 2 <= 2000, '船身越过南北界');
  }
  return boat;
}

for (const [name, dx, dz] of [
  ['东', 1, 0], ['西', -1, 0], ['南', 0, -1], ['北', 0, 1],
  ['东北', 1, 1], ['东南', 1, -1], ['西北', -1, 1], ['西南', -1, -1],
]) {
  test(`外推海流下正撞地图${name}侧只扣一次，倒车能驶离`, () => {
    const along = Math.hypot(dx, dz);
    const flow = { flowX: .2 * dx / along, flowZ: .2 * dz / along };
    const start = 2000 - (BOAT_LENGTH / 2 + .01) / along;
    const boat = { ...cruising, x: dx * start, z: dz * start, heading: Math.atan2(dx, dz) };
    const hit = advance(boat, flow, 1);
    assert.ok(hit.hit && hit.condition < 100 && hit.condition >= 85);
    const stuck = advance(hit, flow, 180);
    assert.equal(stuck.condition, hit.condition);
    assert.equal(stuck.contact, true);
    for (const rudder of [-1, 0, 1]) {
      const back = advance({ ...stuck, gear: -1 }, flow, 300, rudder);
      assert.ok((stuck.x - back.x) * dx + (stuck.z - back.z) * dz > 5 * along, `舵位 ${rudder} 倒车五秒应退出五格以上`);
      assert.equal(back.contact, false);
      assert.equal(back.condition, hit.condition);
    }
  });
}

test('侧流把船压在地图东界时仍能向北航行', () => {
  const boat = { ...cruising, x: 1999.99, z: 100, heading: 0 };
  const next = advance(boat, { flowX: .2, flowZ: 0 }, 180);
  assert.ok(next.z > 120, '沿边航行三秒应保留切向速度');
  assert.equal(next.contact, true);
});
