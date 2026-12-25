export const PORT_SHORE = Object.freeze([
  [0, 0.66], [0.48, 0.79], [1.05, 0.82], [1.57, 0.8],
  [2.05, 0.84], [2.64, 0.8], [3.14, 0.79], [3.72, 0.81],
  [4.3, 0.84], [4.95, 0.81], [5.55, 0.83], [Math.PI * 2, 0.66],
].map(point => Object.freeze(point)));

export const PORT_SHORE_RADIUS = 0.84;

// 岛屿地形共用比例（绿地 / 草甸 / 湿沙 / 沙滩 / 岸坡）：scene.js、island-terrain.js、seabed-field.js 共用同一组数值，
// 避免各处硬编码 radius * 0.78 / 0.56 造成轮廓不一致。放这里是因为 scene-art 不依赖其它模块，不会形成循环依赖。
export const ISLAND_SHORE = Object.freeze({
  shoreInner: 0.64,
  shoreMeadow: 0.44,
  shoreWet: 0.90,
  shoreBeach: 0.96,
  shoreOuter: 1.08,
  shoreWaterDepth: 0.58,
});

export function getIslandShoreRadiusRatio(style = 'natural') {
  if (style === 'port') return PORT_SHORE.reduce((sum, [, ratio]) => sum + ratio, 0) / PORT_SHORE.length;
  return 0.92;
}

export function getIslandOutlineRadius(radius, seed, angle, style = 'natural') {
  if (style === 'coral') {
    return radius * (0.86 + Math.sin(angle * 4 + seed * 0.71) * 0.06 + Math.cos(angle * 7 - seed * 0.39) * 0.03
      + Math.sin(angle * 9 + seed * 1.1) * 0.022);
  }
  if (style === 'rock') {
    return radius * (0.89 + Math.sin(angle * 2 + seed * 0.71) * 0.10 + Math.cos(angle * 3 - seed * 0.39) * 0.045
      + Math.sin(angle * 7 + seed * 0.9) * 0.025);
  }
  if (style === 'sand') {
    const body = 0.92 + Math.sin(angle * 3 + seed * 0.71) * 0.04 + Math.cos(angle * 6 - seed * 0.39) * 0.022
      + Math.sin(angle * 8 + seed * 0.6) * 0.016;
    // 东西向拉长，保持狭长沙洲的轮廓特征
    return radius * body * (1 + 0.10 * Math.cos(2 * angle + seed * 0.07));
  }
  const wave = Math.sin(angle * 3 + seed * 0.71) * 0.05
    + Math.cos(angle * 5 - seed * 0.37) * 0.038
    + Math.sin(angle * 2 + seed * 1.13) * 0.022
    + Math.cos(angle * 7 + seed * 0.6) * 0.016;
  if (style !== 'port') return radius * (0.92 + wave);
  const next = PORT_SHORE.findIndex(([controlAngle]) => controlAngle > angle);
  const [startAngle, startRadius] = PORT_SHORE[Math.max(0, next - 1)];
  const [endAngle, endRadius] = PORT_SHORE[next < 0 ? PORT_SHORE.length - 1 : next];
  const t = (angle - startAngle) / (endAngle - startAngle);
  const smooth = t * t * (3 - 2 * t);
  const extra = Math.sin(angle * 6 + seed * 0.9) * 0.016 + Math.cos(angle * 9 - seed * 0.5) * 0.010;
  return radius * Math.max(0.70, Math.min(PORT_SHORE_RADIUS, startRadius + (endRadius - startRadius) * smooth + wave * 0.45 + extra));
}

export function createIslandOutline(radius, seed = 1, segments = 48, style = 'natural') {
  if (!Number.isFinite(radius) || radius <= 0) throw new RangeError('radius must be a positive number');
  if (!Number.isInteger(segments) || segments < 12) throw new RangeError('segments must be an integer greater than or equal to 12');

  const outline = [];
  for (let i = 0; i < segments; i += 1) {
    const angle = (i / segments) * Math.PI * 2;
    const localRadius = getIslandOutlineRadius(radius, seed, angle, style);
    outline.push({ x: Math.cos(angle) * localRadius, z: Math.sin(angle) * localRadius });
  }
  return outline;
}

export const PORT_LAYOUT = Object.freeze({
  dock: Object.freeze({ x: 13.4, z: 0.1, angle: Math.PI / 2 }),
  houses: Object.freeze([
    Object.freeze({ x: -3.1, z: 0.7, scale: 1.65, roof: '#397d72', wall: '#e8d1a5', angle: -0.2 }),
    Object.freeze({ x: 5.1, z: -3.8, scale: 0.92, roof: '#d47c55', wall: '#d9bd91', angle: 0.35 }),
  ]),
  palmGroves: Object.freeze([
    Object.freeze({ palms: Object.freeze([[-8.5, -2.5, 1.15], [-6.7, -4.2, 1.02], [-9.8, -5.1, 0.9], [-11.0, -1.2, 0.95], [-4.8, -6.0, 0.88]]) }),
    Object.freeze({ palms: Object.freeze([[7.0, 5.3, 1.08], [9.0, 6.2, 0.96], [5.3, 7.0, 0.86], [8.0, 3.4, 1.0], [3.4, 8.6, 0.82]]) }),
  ]),
  shrubPatches: Object.freeze([
    Object.freeze({ x: -5.4, z: 4.3, count: 6, scale: 1.0 }),
    Object.freeze({ x: 1.4, z: -7.0, count: 5, scale: 0.88 }),
    Object.freeze({ x: 9.3, z: -1.4, count: 5, scale: 0.82 }),
  ]),
  rockPatches: Object.freeze([[-11.3, 1.4, 0.6], [-8.4, 8.5, 0.56], [10.8, 3.0, 0.68]]),
  // 浅水生态簇锚点（世界坐标 = 岛心 + 局部坐标）：位于岸坡 ring3 外的浅水沙台上，草/珊瑚/礁台各自成簇。
  coralPatches: Object.freeze([[-15.22, 6.29, 0.82], [-14.56, -7.19, 0.9], [4.73, -15.98, 0.86]]),
  beachPath: Object.freeze([[-8.9, 7.2], [-7.2, 9.2], [-4.4, 10.8], [-1.2, 11.5], [2, 11.2], [5.2, 9.7], [7.8, 7.6], [9.8, 4.8]]),
  seaGrassPatches: Object.freeze([[9.9, 12.48], [-14.56, 8.76], [-15.53, -0.91], [-10.07, -14.33], [10.83, -13.19]]),
  platformPatches: Object.freeze([[9.29, -17.51, 1.0]]),
});

export const ISLAND_LAYOUTS = Object.freeze({
  coral: Object.freeze({
    palmGroves: Object.freeze([{ palms: Object.freeze([[-4.8, -1.8, 1.02], [-3.0, -3.0, 0.92], [-1.2, -2.3, 0.84], [-5.6, 0.6, 0.96], [-2.0, -4.6, 0.9]]) }, { palms: Object.freeze([[3.9, 3.0, 0.94], [5.0, 4.2, 0.82], [6.2, 1.8, 0.88]]) }]),
    shrubPatches: Object.freeze([{ x: -4.6, z: 3.6, count: 6 }, { x: 2.8, z: -5.2, count: 6 }]),
    coralPatches: Object.freeze([[13.45, 2.73, 1.15], [9.04, 9.31, 1], [2.45, 14.21, 1.1], [-7.03, 12.02, 1.08], [-4.39, -13.58, 0.96], [8.33, -10.14, 1.2]]),
    seaGrassPatches: Object.freeze([[11.52, 6.29], [5.62, 14.46], [-5.48, 11.97], [-1.62, -14.37], [13.09, -6.87]]),
    platformPatches: Object.freeze([[9.26, 14.42, 1.0]]),
  }),
  rock: Object.freeze({
    palmGroves: Object.freeze([{ palms: Object.freeze([[-7.4, -2.5, 1.04], [-5.8, -4.0, 0.92], [-8.8, -0.6, 0.95], [-4.6, -5.6, 0.88]]) }, { palms: Object.freeze([[6.2, 4.5, 0.9], [7.5, 2.8, 0.82], [8.6, 5.4, 0.86]]) }]),
    shrubPatches: Object.freeze([{ x: -6.0, z: 4.2, count: 6 }, { x: 4.2, z: -5.8, count: 5 }]),
    rockPatches: Object.freeze([[-2.0, -2.8, 1.2], [3.8, 2.0, 0.96], [-5.2, 5.2, 0.72], [7.0, -3.4, 0.78]]),
    coralPatches: Object.freeze([[11.61, 9.78, 1.0], [-12.9, 11.82, 0.95], [-4.94, -15.31, 0.9], [13.51, -8.91, 0.98]]),
    seaGrassPatches: Object.freeze([[14.99, 3.04], [-0.49, 16.75], [-14.61, -2.33], [6.84, -16.74]]),
    platformPatches: Object.freeze([[-14.96, -7.38, 1.0]]),
  }),
  sand: Object.freeze({
    palmGroves: Object.freeze([{ palms: Object.freeze([[-4.8, -2.4, 1.08], [-3.2, -3.8, 0.98], [-5.4, -4.5, 0.88], [-6.6, -1.2, 0.94], [-1.6, -6.2, 0.9]]) }, { palms: Object.freeze([[5.0, 3.7, 1.0], [6.2, 2.2, 0.9]]) }]),
    shrubPatches: Object.freeze([{ x: -2.0, z: 5.2, count: 7 }, { x: 3.8, z: -4.6, count: 6 }]),
    coralPatches: Object.freeze([[12.73, 6.95, 0.82], [-3.29, 14.09, 0.9], [-14.21, 2.03, 0.86], [-5.71, -13.05, 0.92]]),
    seaGrassPatches: Object.freeze([[9.17, 11.55], [-8.61, 11.84], [-13.3, -6.56], [4.17, -14.09]]),
  }),
});

export const HARBOR_ROUTE = Object.freeze({
  name: '主港出海航道',
  waypoints: Object.freeze([
    Object.freeze([-5.6, 17.1]),
    Object.freeze([-4.8, 14.2]),
    Object.freeze([-4.0, 11.0]),
    Object.freeze([-1.0, 10.0]),
    Object.freeze([3.5, 10.5]),
  ]),
  buoys: Object.freeze([
    Object.freeze({ id: 'harbor-green', x: -4.0, z: 10.5, radius: 0.48, color: '#34b88a' }),
    Object.freeze({ id: 'harbor-red-a', x: -1.5, z: 10.2, radius: 0.48, color: '#f2765e' }),
    Object.freeze({ id: 'harbor-green-b', x: 1.0, z: 10.2, radius: 0.48, color: '#34b88a' }),
    Object.freeze({ id: 'harbor-red-b', x: 3.5, z: 10.5, radius: 0.48, color: '#f2765e' }),
  ]),
});

export function getIslandCollisionRadius(radius) {
  if (!Number.isFinite(radius) || radius <= 0) throw new RangeError('radius must be a positive number');
  return radius * PORT_SHORE_RADIUS;
}

export function getIslandCoralPatches(layout) {
  return layout.coralPatches ?? [];
}

// 栈桥的碰撞线段，尺寸与 scene.js 的 makeDock 一致：8 块板沿局部 z 排布。
export function getDockBarrier(island, dock) {
  const x = island.x + dock.x;
  const z = island.z + dock.z;
  const dx = Math.sin(dock.angle) * 4.11;
  const dz = Math.cos(dock.angle) * 4.11;
  const snap = value => (Math.abs(value) < 1e-9 ? 0 : value);
  return { ax: x - snap(dx), az: z - snap(dz), bx: x + snap(dx), bz: z + snap(dz), halfWidth: 0.775 };
}
