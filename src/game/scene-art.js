export const PORT_SHORE = Object.freeze([
  [0, 0.66], [0.48, 0.79], [1.05, 0.82], [1.57, 0.8],
  [2.05, 0.84], [2.64, 0.8], [3.14, 0.79], [3.72, 0.81],
  [4.3, 0.84], [4.95, 0.81], [5.55, 0.83], [Math.PI * 2, 0.66],
].map(point => Object.freeze(point)));

export const PORT_SHORE_RADIUS = 0.84;

export function getIslandShoreRadiusRatio(style = 'natural') {
  if (style === 'port') return PORT_SHORE.reduce((sum, [, ratio]) => sum + ratio, 0) / PORT_SHORE.length;
  return 0.92;
}

export function getIslandOutlineRadius(radius, seed, angle, style = 'natural') {
  if (style === 'coral') {
    return radius * (0.86 + Math.sin(angle * 4 + seed * 0.71) * 0.055 + Math.cos(angle * 7 - seed * 0.39) * 0.025);
  }
  if (style === 'rock') {
    return radius * (0.89 + Math.sin(angle * 2 + seed * 0.71) * 0.10 + Math.cos(angle * 3 - seed * 0.39) * 0.04);
  }
  if (style === 'sand') {
    return radius * (0.92 + Math.sin(angle * 3 + seed * 0.71) * 0.035 + Math.cos(angle * 6 - seed * 0.39) * 0.02);
  }
  const wave = Math.sin(angle * 3 + seed * 0.71) * 0.045
    + Math.cos(angle * 5 - seed * 0.37) * 0.035
    + Math.sin(angle * 2 + seed * 1.13) * 0.02;
  if (style !== 'port') return radius * (0.92 + wave);
  const next = PORT_SHORE.findIndex(([controlAngle]) => controlAngle > angle);
  const [startAngle, startRadius] = PORT_SHORE[Math.max(0, next - 1)];
  const [endAngle, endRadius] = PORT_SHORE[next < 0 ? PORT_SHORE.length - 1 : next];
  const t = (angle - startAngle) / (endAngle - startAngle);
  const smooth = t * t * (3 - 2 * t);
  return radius * Math.max(0.70, Math.min(PORT_SHORE_RADIUS, startRadius + (endRadius - startRadius) * smooth + wave * 0.45));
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
    Object.freeze({ palms: Object.freeze([[-8.5, -2.5, 1.15], [-6.7, -4.2, 1.02], [-9.8, -5.1, 0.9]]) }),
    Object.freeze({ palms: Object.freeze([[7.0, 5.3, 1.08], [9.0, 6.2, 0.96], [5.3, 7.0, 0.86]]) }),
  ]),
  shrubPatches: Object.freeze([
    Object.freeze({ x: -5.4, z: 4.3, count: 5, scale: 1.0 }),
    Object.freeze({ x: 1.4, z: -7.0, count: 4, scale: 0.88 }),
    Object.freeze({ x: 9.3, z: -1.4, count: 3, scale: 0.82 }),
  ]),
  rockPatches: Object.freeze([[-11.3, 1.4, 0.6], [-8.4, 8.5, 0.56], [10.8, 3.0, 0.68]]),
  coralPatches: Object.freeze([[-14.4, -3.2, 0.82], [-10.0, 11.8, 0.9], [11.7, -9.7, 0.86]]),
  beachPath: Object.freeze([[-8.9, 7.2], [-7.2, 9.2], [-4.4, 10.8], [-1.2, 11.5], [2, 11.2], [5.2, 9.7], [7.8, 7.6], [9.8, 4.8]]),
  seaGrassPatches: Object.freeze([[-14, 8], [-16, -2], [-9, -12], [5, -15], [14, 8]]),
});

export const ISLAND_LAYOUTS = Object.freeze({
  coral: Object.freeze({
    palmGroves: Object.freeze([{ palms: Object.freeze([[-4.8, -1.8, 1.02], [-3.0, -3.0, 0.92], [-1.2, -2.3, 0.84]]) }, { palms: Object.freeze([[3.9, 3.0, 0.94], [5.0, 4.2, 0.82]]) }]),
    shrubPatches: Object.freeze([{ x: -4.6, z: 3.6, count: 4 }, { x: 2.8, z: -5.2, count: 4 }]),
    coralPatches: Object.freeze([[-10.5, -4.5, 1.15], [-8.6, 5.8, 1], [0.4, 10.5, 1.1], [9.5, 5.1, 1.08], [10.2, -5.4, 0.96], [1.1, -10.8, 1.2]]),
    seaGrassPatches: Object.freeze([[-11, 1], [-6, -10], [8, -9], [12, 3], [-1, 13]]),
  }),
  rock: Object.freeze({
    palmGroves: Object.freeze([{ palms: Object.freeze([[-7.4, -2.5, 1.04], [-5.8, -4.0, 0.92]]) }, { palms: Object.freeze([[6.2, 4.5, 0.9], [7.5, 2.8, 0.82]]) }]),
    shrubPatches: Object.freeze([{ x: -6.0, z: 4.2, count: 3 }, { x: 4.2, z: -5.8, count: 4 }]),
    rockPatches: Object.freeze([[-2.0, -2.8, 1.2], [3.8, 2.0, 0.96], [-5.2, 5.2, 0.72], [7.0, -3.4, 0.78]]),
    seaGrassPatches: Object.freeze([[-13, -3], [-8, -12], [8, -11], [13, 4]]),
  }),
  sand: Object.freeze({
    palmGroves: Object.freeze([{ palms: Object.freeze([[-4.8, -2.4, 1.08], [-3.2, -3.8, 0.98], [-5.4, -4.5, 0.88]]) }, { palms: Object.freeze([[5.0, 3.7, 1.0], [6.2, 2.2, 0.9]]) }]),
    shrubPatches: Object.freeze([{ x: -2.0, z: 5.2, count: 4 }, { x: 3.8, z: -4.6, count: 3 }]),
    coralPatches: Object.freeze([[-9.8, -4.0, 0.82], [-7.0, 7.3, 0.9], [2.0, -11.0, 0.86], [10.8, 1.5, 0.92]]),
    seaGrassPatches: Object.freeze([[-11, -7], [-8, 9], [3, -13], [12, 5]]),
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
