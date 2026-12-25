// 场景主光（太阳）与水面高光的唯一权威定义。
// 约定：SUN_POSITION / SUN_TARGET 为世界坐标；水面着色器用的 sunDirection 是
// normalize(SUN_POSITION - SUN_TARGET)，即由目标指向太阳（水面高光取高光方向）。
// 对外只返回新数组或写入调用方提供的目标，不暴露可被外部修改的共享 Vector3。
export const SUN_POSITION = Object.freeze([-58, 52, 34]);
export const SUN_TARGET = Object.freeze([0, 0, 0]);

// 主光 / 补光 / 半球光强度；保持既有约束 key ≤ 3、fill ≤ 0.6（见 tests/water.test.js）。
export const SCENE_LIGHTING = Object.freeze({ key: 2.95, fill: 0.4, hemisphere: 0.95 });

// 阴影正交相机范围（±extent）与阴影参数。extent 由光空间覆盖核算确定：
// 见 tests/lighting.test.js（全部 castShadow、四岛岸线、码头、航标、鱼群、海床接收面与船在台地内均留余量）。
export const SHADOW_CAMERA = Object.freeze({ extent: 88, bias: -0.0003, normalBias: 0.025, radius: 3 });

export function getSunPosition() {
  return [...SUN_POSITION];
}

export function getSunTarget() {
  return [...SUN_TARGET];
}

// 水面 shader 的 sunDirection：单位向量，方向 = 太阳位置 - 目标。
export function getSunDirection() {
  const [dx, dy, dz] = directionOf(SUN_POSITION, SUN_TARGET);
  const length = Math.hypot(dx, dy, dz);
  if (!(length > 0)) throw new RangeError('sun position and target must differ');
  return [dx / length, dy / length, dz / length];
}

// 与 THREE.DirectionalLightShadow 的 OrthographicCamera 视图轴一致的光空间基：
// z = normalize(position - target)；x = normalize(cross(up, z))；y = cross(z, x)。
// 阴影相机的 left/right/top/bottom 正是点在这个 (x, y) 基上的投影范围（相机中心在目标点）。
export function getLightSpaceBasis(position = SUN_POSITION, target = SUN_TARGET, up = [0, 1, 0]) {
  const direction = directionOf(position, target);
  if (!(Math.hypot(direction[0], direction[1], direction[2]) > 0)) throw new RangeError('sun position and target must differ');
  const z = normalize(direction);
  const x = normalize(cross(up, z));
  if (!(Math.hypot(x[0], x[1], x[2]) > 0)) throw new RangeError('up must not be parallel to the sun direction');
  const y = cross(z, x);
  return { x, y, z };
}

// point 可为 [x, y, z] 或 { x, y, z }；返回 { x, y, z } 三个光空间分量（z 为沿太阳方向的深度分量）。
export function toLightSpace(point, basis = getLightSpaceBasis()) {
  const p = Array.isArray(point) ? point : [point.x, point.y, point.z];
  return {
    x: p[0] * basis.x[0] + p[1] * basis.x[1] + p[2] * basis.x[2],
    y: p[0] * basis.y[0] + p[1] * basis.y[1] + p[2] * basis.y[2],
    z: p[0] * basis.z[0] + p[1] * basis.z[1] + p[2] * basis.z[2],
  };
}

// 给定一组世界坐标点，算出阴影相机在 (x, y) 光空间上至少需要的对称半幅。
// points 可混合传入数组或 Vector3；position/target 默认取共享太阳定义。
export function measureLightSpaceCoverage(points, { position = SUN_POSITION, target = SUN_TARGET } = {}) {
  const basis = getLightSpaceBasis(position, target);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    const { x, y } = toLightSpace(point, basis);
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  if (minX === Infinity) return { minX: 0, maxX: 0, minY: 0, maxY: 0, halfExtent: 0, basis };
  return { minX, maxX, minY, maxY, halfExtent: Math.max(Math.abs(minX), Math.abs(maxX), Math.abs(minY), Math.abs(maxY)), basis };
}

function directionOf(position, target) {
  return [position[0] - target[0], position[1] - target[1], position[2] - target[2]];
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize(v) {
  const length = Math.hypot(v[0], v[1], v[2]);
  if (!(length > 0)) return [0, 0, 0];
  return [v[0] / length, v[1] / length, v[2] / length];
}
