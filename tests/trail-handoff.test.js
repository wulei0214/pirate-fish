import test from 'node:test';
import assert from 'node:assert/strict';
import { createTrail, stepTrail, trailPilotTarget } from '../src/game/fish-trails.js';

const schools = [{ id: 5, x: 36, z: 7 }];

test('手动驶过外礁转向点再交回领航，船继续前往下一点，不折返也不提前盖章', () => {
  const trail = createTrail('offshore');
  const [first, second] = trail.route.transit[0];
  trail.guiding = false;
  stepTrail(trail, 0.05, { ...first, speed: 4 }, schools);
  const boat = { x: first.x + 1, z: first.z - 3, speed: 4 };
  stepTrail(trail, 0.05, boat, schools);
  assert.equal(trailPilotTarget(trail, boat, schools), null);
  trail.guiding = true;
  assert.deepEqual(trailPilotTarget(trail, boat, schools), second);
  assert.deepEqual(trail.stamps, []);
});

test('手动抄近路经过末尾转向点，只剩靠近鱼群，不再回到航线起点', () => {
  const trail = createTrail('offshore');
  trail.guiding = false;
  const boat = { ...trail.route.transit[0].at(-1), speed: 3 };
  stepTrail(trail, 0.05, boat, schools);
  trail.guiding = true;
  const target = trailPilotTarget(trail, boat, schools);
  assert.ok(Math.hypot(target.x - 36, target.z - 7) < 10, '应驶向静观圈');
  assert.deepEqual(trail.stamps, []);
  trail.guiding = false;
  const watching = { x: 37, z: 16, speed: 0 };
  stepTrail(trail, 1.8, watching, schools);
  trail.guiding = true;
  assert.equal(trailPilotTarget(trail, watching, schools), null, '已经静观时不要重新给油');
  assert.equal(stepTrail(trail, 0.7, watching, schools).schoolId, 5);
});

test('手动驾驶未到转向点时仍保留绕岛路线，自动靠近时也不能多跳一段', () => {
  const trail = createTrail('offshore');
  const [first] = trail.route.transit[0];
  const boat = { x: first.x - 4, z: first.z, speed: 4 };
  trail.guiding = false;
  stepTrail(trail, 0.05, boat, schools);
  trail.guiding = true;
  assert.deepEqual(trailPilotTarget(trail, boat, schools), first);
  stepTrail(trail, 0.05, { ...first, speed: 1 }, schools);
  assert.deepEqual(trailPilotTarget(trail, boat, schools), first);
});
