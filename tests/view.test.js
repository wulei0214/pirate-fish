import test from 'node:test';
import assert from 'node:assert/strict';
import * as view from '../src/game/view.js';
import {
  DEFAULT_CAMERA_DISTANCE,
  clampCameraDistance,
  getCameraPose,
  getOrthographicBounds,
} from '../src/game/view.js';

test('camera projection preserves viewport aspect and requested vertical span', () => {
  const desktop = getOrthographicBounds(DEFAULT_CAMERA_DISTANCE, 16 / 9);
  assert.ok(Math.abs(desktop.top - DEFAULT_CAMERA_DISTANCE) < 1e-9);
  assert.ok(Math.abs(desktop.bottom + DEFAULT_CAMERA_DISTANCE) < 1e-9);
  assert.ok(Math.abs((desktop.right - desktop.left) / (desktop.top - desktop.bottom) - 16 / 9) < 1e-9);

  const portrait = getOrthographicBounds(DEFAULT_CAMERA_DISTANCE, 390 / 844);
  assert.equal(portrait.right, 32, 'portrait exposes the opening islands from the boat-centered frame');
  assert.equal(portrait.left, -32);
  assert.ok(portrait.top > DEFAULT_CAMERA_DISTANCE);
});

test('camera pose stays near vertical and places the boat lower-left of the island view', () => {
  const pose = getCameraPose({ x: -30, z: 35 }, DEFAULT_CAMERA_DISTANCE, 16 / 10);
  assert.equal(pose.position.y, DEFAULT_CAMERA_DISTANCE);
  assert.equal(pose.lookAt.x, -26);
  assert.equal(pose.lookAt.z, 28);
  assert.ok(pose.position.x > -30);
  assert.ok(pose.position.z < 35 + DEFAULT_CAMERA_DISTANCE * 0.56);
  assert.ok(pose.position.z - pose.lookAt.z < pose.position.y * 0.56, 'top-down angle stays close to vertical');
});

test('portrait camera includes the boat, port island and left sandbar within its horizontal frame', () => {
  const pose = getCameraPose({ x: -30, z: 35 }, DEFAULT_CAMERA_DISTANCE, 390 / 844);
  const bounds = getOrthographicBounds(DEFAULT_CAMERA_DISTANCE, 390 / 844);
  const center = pose.lookAt.x;
  assert.ok(-30 >= center + bounds.left && -30 <= center + bounds.right, 'boat should stay in frame');
  assert.ok(-22 - 16 >= center + bounds.left && -22 + 16 <= center + bounds.right, 'main port island should stay in frame');
  assert.ok(-56 - 13 >= center + bounds.left, 'left sandbar should fit in frame instead of being cropped');
});

test('camera zoom is clamped and reset reaches the default distance', () => {
  assert.equal(clampCameraDistance(5), 20);
  assert.equal(clampCameraDistance(500), 72);
  assert.equal(clampCameraDistance(DEFAULT_CAMERA_DISTANCE), DEFAULT_CAMERA_DISTANCE);
  assert.equal(DEFAULT_CAMERA_DISTANCE, 30);
});

test('看海拖动按投影换算，水面跟手，焦点不会脱离航行边界', () => {
  const focus = view.panCameraFocus({ x: 0, z: 0 }, 48, -30, { halfHeight: 30, height: 900 });
  assert.ok(Math.abs(focus.x + 3.2) < 1e-9);
  assert.ok(Math.abs(focus.z - 2 * Math.hypot(1, .55)) < 1e-9);
  assert.deepEqual(view.panCameraFocus(focus, 1e6, -1e6, { halfHeight: 30, height: 900 }), { x: -189, z: 189 });
});

test('看海出屏箭头留在安全边缘并指向真实船位，船回到屏内则隐藏', () => {
  const viewport = { width: 390, height: 844 };
  assert.equal(view.offscreenBoatArrow({ x: .9, y: -.9 }, viewport), null);
  const arrow = view.offscreenBoatArrow({ x: -3, y: 4 }, viewport);
  assert.ok(arrow.x >= 44 && arrow.x <= viewport.width - 44);
  assert.ok(arrow.y >= 108 && arrow.y <= viewport.height - 124);
  assert.ok(arrow.angle < 0 && arrow.angle > -Math.PI / 2);
});

test('窄屏缩放不突破最小半宽且不会让按钮静默失效', () => {
  const aspect = 390 / 844;
  assert.equal(view.cameraZoomStep(30, -1, aspect), null);
  const next = view.cameraZoomStep(30, 1, aspect);
  assert.ok(view.getCameraFrame(next, aspect).halfWidth > 32);
  assert.equal(view.getCameraFrame(view.cameraZoomStep(next, -1, aspect), aspect).halfWidth, 32);
  assert.equal(view.cameraZoomStep(72, 1, aspect), null);
  assert.equal(view.cameraZoomStep(30, -1, 1.6), 25);
});
