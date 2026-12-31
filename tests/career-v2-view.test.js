import test from 'node:test';
import assert from 'node:assert/strict';
import { OrthographicCamera, Vector3 } from 'three';
import { BOAT_LENGTH } from '../src/game/boat.js';
import { getIslandOutlineRadius, ISLAND_SHORE } from '../src/game/scene-art.js';
import { WORLD } from '../src/career-v2/world.js';
import { getCareerCameraPose, getCareerLighthousePosition, getCareerLightState } from '../src/career-v2/sea-view.js';

// 以实际 Three.js 裁剪空间验收；量距从船首算，而不是从船心算。
test('三种画布从任意航向可见船首前方至少 30 格，船身与前方留出 HUD 边缘', () => {
  for (const [width, height] of [[960, 600], [1440, 900], [1920, 1000]]) {
    for (const { berth } of WORLD.islands) {
      for (let degrees = 0; degrees < 360; degrees += 5) {
        const heading = degrees * Math.PI / 180;
        const { eye, target, halfWidth, halfHeight } = getCareerCameraPose({ ...berth, heading }, width, height);
        const pitch = Math.atan2(eye[1] - target[1], Math.hypot(eye[0] - target[0], eye[2] - target[2])) * 180 / Math.PI;
        assert.ok(pitch >= 45 && pitch <= 50, `俯角 ${pitch}`);
        const camera = new OrthographicCamera(-halfWidth, halfWidth, halfHeight, -halfHeight, .1, 450);
        camera.position.set(...eye);
        camera.lookAt(...target);
        camera.updateMatrixWorld();
        for (const length of [-BOAT_LENGTH / 2, 30 + BOAT_LENGTH / 2]) {
          const p = new Vector3(berth.x + length * Math.sin(heading), 0, berth.z + length * Math.cos(heading)).project(camera);
          assert.ok(Math.abs(p.x) < .9 && Math.abs(p.y) < .78 && Math.abs(p.z) < 1,
            `${width}×${height} ${degrees}° 船首偏移 ${length}: ${p.toArray()}`);
        }
      }
    }
  }
});

test('灯台坐标在实际岸线之外，且不会挡住标准泊位', () => {
  for (const island of WORLD.islands) {
    const { x, z } = getCareerLighthousePosition(island);
    const dx = x - island.x, dz = z - island.z;
    const angle = (Math.atan2(dz, dx) + Math.PI * 2) % (Math.PI * 2);
    const shoreline = getIslandOutlineRadius(island.radius * ISLAND_SHORE.shoreBeach, island.seed, angle, island.type);
    assert.ok(Math.abs(Math.hypot(dx, dz) - shoreline - (island.id === 'home' ? 18 : 12)) < 1e-7);
    assert.ok(Math.hypot(x - island.berth.x, z - island.berth.z) > BOAT_LENGTH);
  }
});

test('建交前不点外岛灯；母港全天亮，且绝对时钟跨日不改昼夜边界', () => {
  assert.deepEqual(getCareerLightState({ clock: 19.999, friends: [] }), { night: false, shipRange: 14, beacons: ['home'] });
  assert.deepEqual(getCareerLightState({ clock: 44, friends: ['coral'] }), { night: true, shipRange: 14, beacons: ['home', 'coral'] });
  assert.equal(getCareerLightState({ clock: 52, friends: [] }).night, false);
  assert.equal(getCareerLightState({ clock: 3, upgrades: { light: 1 } }).shipRange, 20);
  assert.equal(getCareerLightState({ clock: 3, upgrades: { light: 2 } }).shipRange, 28);
});
