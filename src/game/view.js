import { BOAT_NAV_LIMIT, MAX_SPEED, getBoostFactor } from './boat.js';

export const DEFAULT_CAMERA_DISTANCE = 30;
export const MIN_CAMERA_DISTANCE = 20;
export const MAX_CAMERA_DISTANCE = 72;
export const CAMERA_BACK_OFFSET = 0.55;
export const CAMERA_MIN_HALF_WIDTH = 32;
export const CAMERA_LOOK_OFFSET_X = 4;
export const PORTRAIT_CAMERA_LOOK_OFFSET_X = -8;
export const CAMERA_LOOK_OFFSET_Z = -7;
export const BOOST_CAMERA_OFFSET = 8;

export function clampCameraDistance(distance) {
  return Math.max(MIN_CAMERA_DISTANCE, Math.min(MAX_CAMERA_DISTANCE, distance));
}

// 加速取景拉远量：8 * smoothstep(progress) * clamp(speed / effectiveMaxSpeed, 0, 1)。
// 静止按 Shift（speed=0）不拉远；满加速巡航（progress=1、speed=6.5）拉远 8；松开后随 progress 与 speed 回落。
export function computeBoostCameraOffset({ boostProgress = 0, speed = 0, effectiveMaxSpeed = MAX_SPEED } = {}) {
  const maxSpeed = Number.isFinite(effectiveMaxSpeed) && effectiveMaxSpeed > 0 ? effectiveMaxSpeed : MAX_SPEED;
  const speedRatio = Math.max(0, Math.min(1, Number.isFinite(speed) ? speed / maxSpeed : 0));
  return BOOST_CAMERA_OFFSET * getBoostFactor(boostProgress) * speedRatio;
}

// 当前有效取景距离：手动距离 + 加速拉远，始终限制在 20..72。
export function getEffectiveCameraDistance(manualDistance, boostOffset = 0) {
  const offset = Number.isFinite(boostOffset) ? boostOffset : 0;
  return clampCameraDistance(manualDistance + offset);
}

// 竖屏最小横向视野按“有效距离 / 手动距离”同步放大：不删 32、不降低默认构图；
// 加速/拉远时竖屏横向视野同比变宽（默认 manual=distance 时仍为 32，与既有测试一致）。
export function getCameraFrame(distance, aspect, manualDistance = distance) {
  const effective = clampCameraDistance(distance);
  const manual = clampCameraDistance(manualDistance);
  const boostScale = Math.min(MAX_CAMERA_DISTANCE / MIN_CAMERA_DISTANCE, Math.max(1, effective / manual));
  const halfWidth = Math.max(effective * aspect, CAMERA_MIN_HALF_WIDTH * boostScale);
  return { halfWidth, halfHeight: halfWidth / aspect };
}

export function getOrthographicBounds(distance, aspect, manualDistance = distance) {
  const { halfWidth, halfHeight } = getCameraFrame(distance, aspect, manualDistance);
  return {
    left: -halfWidth,
    right: halfWidth,
    top: halfHeight,
    bottom: -halfHeight,
  };
}

export function getCameraPose({ x, z }, distance, aspect, manualDistance = distance) {
  const { halfHeight } = getCameraFrame(distance, aspect, manualDistance);
  const lookOffsetX = aspect < 1 ? PORTRAIT_CAMERA_LOOK_OFFSET_X : CAMERA_LOOK_OFFSET_X;
  const lookAt = { x: x + lookOffsetX, y: 0, z: z + CAMERA_LOOK_OFFSET_Z };
  return {
    position: { x: lookAt.x, y: halfHeight, z: lookAt.z + halfHeight * CAMERA_BACK_OFFSET },
    lookAt,
  };
}

export function panCameraFocus(focus, dx, dy, { halfHeight, height }) {
  const scale = 2 * halfHeight / height;
  const clamp = value => Math.max(-BOAT_NAV_LIMIT, Math.min(BOAT_NAV_LIMIT, value));
  return { x: clamp(focus.x - dx * scale), z: clamp(focus.z - dy * scale * Math.hypot(1, CAMERA_BACK_OFFSET)) };
}

export function offscreenBoatArrow(ndc, { width, height }) {
  if (Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1) return null;
  const cx = width / 2, cy = height / 2;
  const dx = ndc.x * cx, dy = -ndc.y * cy;
  const yPad = Math.min(124, height * .35);
  const xPad = Math.min(44, width * .2);
  const scale = Math.min((cx - xPad) / Math.abs(dx), (cy - yPad) / Math.abs(dy));
  return { x: cx + dx * scale, y: cy + dy * scale, angle: Math.atan2(dx, -dy) };
}

export function cameraZoomStep(distance, direction, aspect) {
  const effectiveMin = Math.min(MAX_CAMERA_DISTANCE, Math.max(MIN_CAMERA_DISTANCE, CAMERA_MIN_HALF_WIDTH / aspect));
  const start = Math.max(effectiveMin, distance);
  const next = clampCameraDistance(Math.max(effectiveMin, start + Math.sign(direction) * 5));
  return Math.abs(next - start) < 1e-6 ? null : next;
}
