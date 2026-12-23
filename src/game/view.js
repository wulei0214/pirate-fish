export const DEFAULT_CAMERA_DISTANCE = 30;
export const MIN_CAMERA_DISTANCE = 20;
export const MAX_CAMERA_DISTANCE = 72;
export const CAMERA_BACK_OFFSET = 0.18;
export const CAMERA_MIN_HALF_WIDTH = 32;
export const CAMERA_LOOK_OFFSET_X = 4;
export const PORTRAIT_CAMERA_LOOK_OFFSET_X = -8;
export const CAMERA_LOOK_OFFSET_Z = -7;

export function clampCameraDistance(distance) {
  return Math.max(MIN_CAMERA_DISTANCE, Math.min(MAX_CAMERA_DISTANCE, distance));
}

export function getCameraFrame(distance, aspect) {
  const halfWidth = Math.max(clampCameraDistance(distance) * aspect, CAMERA_MIN_HALF_WIDTH);
  return { halfWidth, halfHeight: halfWidth / aspect };
}

export function getOrthographicBounds(distance, aspect) {
  const { halfWidth, halfHeight } = getCameraFrame(distance, aspect);
  return {
    left: -halfWidth,
    right: halfWidth,
    top: halfHeight,
    bottom: -halfHeight,
  };
}

export function getCameraPose({ x, z }, distance, aspect) {
  const { halfHeight } = getCameraFrame(distance, aspect);
  const lookOffsetX = aspect < 1 ? PORTRAIT_CAMERA_LOOK_OFFSET_X : CAMERA_LOOK_OFFSET_X;
  const lookAt = { x: x + lookOffsetX, y: 0, z: z + CAMERA_LOOK_OFFSET_Z };
  return {
    position: { x: lookAt.x, y: halfHeight, z: lookAt.z + halfHeight * CAMERA_BACK_OFFSET },
    lookAt,
  };
}
