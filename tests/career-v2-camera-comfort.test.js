import assert from 'node:assert/strict';
import test from 'node:test';
import { OrthographicCamera, Vector3 } from 'three';
import * as view from '../src/career-v2/sea-view.js';
import { stepHelm } from '../src/career-v2/helm.js';

test('A/D 改变艏向，固定方位跟随镜头只平移，不旋转世界', () => {
  let boat = { x: 100, z: 100, heading: 0, gear: 2, speed: 4, fuel: 30, condition: 100, pilot: null };
  const orientation = ({ eye, target }) => eye.map((v, i) => v - target[i]);
  const reference = view.getCareerCameraPose(boat, 960, 600);
  for (const rudder of [-1, 1]) {
    for (let i = 0; i < 20; i++) boat = stepHelm(boat, { rudder }, {}, .05);
    const pose = view.getCareerCameraPose(boat, 960, 600);
    orientation(pose).forEach((v, i) => assert.ok(Math.abs(v - orientation(reference)[i]) < 1e-10));
    assert.deepEqual(pose.target, [boat.x, 0, boat.z]);
  }
  const turned = { ...boat, heading: Math.PI / 2 };
  assert.deepEqual(view.getCareerCameraPose(boat, 960, 600), view.getCareerCameraPose(turned, 960, 600));
});

test('灯塔屏幕方向与实际 Three.js 投影一致，不随船头变化', () => {
  const boat = { x: 26, z: 31, heading: 2 };
  const pose = view.getCareerCameraPose(boat, 1440, 900);
  const camera = new OrthographicCamera(-pose.halfWidth, pose.halfWidth, pose.halfHeight, -pose.halfHeight, .1, 450);
  camera.position.set(...pose.eye);
  camera.lookAt(...pose.target);
  camera.updateMatrixWorld();
  for (const point of [{ x: 40, z: 50 }, { x: 5, z: 171 }, { x: -52, z: -70 }]) {
    const projected = new Vector3(point.x, 0, point.z).project(camera);
    const screen = view.projectCareerGround(pose, point);
    // 画布在 CSS 中左右翻转，以让 +X 向东的航海坐标有正确的屏幕左右手性。
    assert.ok(Math.abs(screen.x + projected.x) < 1e-10);
    assert.ok(Math.abs(screen.y - projected.y) < 1e-10);
  }
});

test('D 右舵向屏幕右侧转，A 左舵反之，视角仍固定', () => {
  const start = { x: 100, z: 100, heading: Math.PI / 5, gear: 2, speed: 4, fuel: 30, condition: 100, pilot: null };
  const after = rudder => stepHelm(start, { rudder }, {}, .05);
  const bowX = boat => view.projectCareerGround(view.getCareerCameraPose(boat, 1440, 900), {
    x: boat.x + 5 * Math.sin(boat.heading), z: boat.z + 5 * Math.cos(boat.heading),
  }).x;
  assert.ok(bowX(after(1)) > bowX(start));
  assert.ok(bowX(after(-1)) < bowX(start));
});

test('跟随点在近距离位移时缓追，暂停时不追赶，靠泊或救援立即复位', () => {
  const follow = view.createCareerCameraFollow();
  const pose = (x, z, seconds, docked = null) => follow({ boat: { x, z }, clock: seconds / 30, docked }, 960, 600);
  assert.deepEqual(pose(10, 8, 0).target, [10, 0, 8]);
  const started = pose(11, 8, .0167);
  assert.ok(started.target[0] > 10 && started.target[0] < 11);
  assert.deepEqual(pose(11, 8, .0167).target, started.target, '同一游戏时刻不得追赶');
  const followed = pose(11, 8, .5);
  assert.ok(followed.target[0] > started.target[0] && followed.target[0] <= 11);
  assert.deepEqual(pose(13, 8, .5, 'coral').target, [13, 0, 8]);
  assert.deepEqual(pose(-30, 40, 1).target, [-30, 0, 40]);
});

test('急转与连续快航时，跟随滞后不超出三画布的 30 格净视野', () => {
  for (const [width, height] of [[960, 600], [1440, 900], [1920, 1000]]) {
    const follow = view.createCareerCameraFollow();
    follow({ boat: { x: 0, z: 0 }, clock: 0, docked: null }, width, height);
    for (let i = 1; i < 120; i++) {
      const boat = { x: i * .15, z: 0 };
      const pose = follow({ boat, clock: i / 1800, docked: null }, width, height);
      const lag = Math.hypot(boat.x - pose.target[0], boat.z - pose.target[2]);
      assert.ok(lag <= 1.500001);
      for (let angle = 0; angle < 360; angle += 5) {
        const h = angle * Math.PI / 180;
        const p = view.projectCareerGround(pose, { x: boat.x + Math.sin(h) * 32.6542, z: boat.z + Math.cos(h) * 32.6542 });
        assert.ok(Math.abs(p.x) < .9 && Math.abs(p.y) < .78, `${width}×${height} ${angle}°`);
      }
    }
  }
});
