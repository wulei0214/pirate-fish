// ECO-GATHER-01：觅食潮聚集坐标纯函数。
// 只做几何/时间计算：不引用 three.js、DOM 或存储，不接入主循环，无状态、无随机。
import { shoreDistanceAt } from './seabed-field.js';

// 聚集中心离岸至少 4 格；不满足时在周围 8 格内找最近的合格点。
export const GATHER_MIN_SHORE_DISTANCE = 4;
export const GATHER_SEARCH_RADIUS = 8;
// 事件阶段边界（秒）：0–12 聚拢、12–33 觅食、33–45 散开。
export const GATHER_GATHER_END = 12;
export const GATHER_FEED_END = 33;
export const GATHER_PHASE_END = 45;

// 与 fish-school.js 的事件锚点边界一致；seabed-field.js 的搜索步长取 0.25 格。
const GATHER_WORLD_LIMIT = 98;
const SEARCH_RING_STEP = 0.25;
const SEARCH_ARC_STEP = 0.25;

// 与 seabed-field.js 的 shoreDistanceAt 口径一致：没有字符串 type 的岛会被距离查询跳过，
// 此时任意点都会得到 Infinity，因此必须先要求至少有一座会被实际计算的岛。
function hasValidIsland(islands) {
  return Array.isArray(islands) && islands.some(island => island
    && Number.isFinite(island.x) && Number.isFinite(island.z)
    && Number.isFinite(island.radius) && island.radius > 0
    && typeof island.type === 'string' && island.type.length > 0);
}

function isQualifiedPoint(x, z, islands) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
  if (Math.abs(x) > GATHER_WORLD_LIMIT || Math.abs(z) > GATHER_WORLD_LIMIT) return false;
  return shoreDistanceAt(x, z, islands) >= GATHER_MIN_SHORE_DISTANCE - 1e-9;
}

// 输入事件开始时的鱼群实时中心（读取 x/z，其余字段忽略），返回水面点 { x, z }：
// 已满足离岸 ≥ 4 时原样返回；否则在 8 格内由内向外按 0.25 格环、弧长 ≤ 0.25 格采样，
// 返回最先找到的合格点（即网格尺度上最近的点）；8 格内找不到返回 null。
export function resolveGatherCenter(school, islands) {
  if (!school || typeof school !== 'object' || Array.isArray(school)) return null;
  const sx = school.x;
  const sz = school.z;
  if (!Number.isFinite(sx) || !Number.isFinite(sz)) return null;
  if (!hasValidIsland(islands)) return null;
  if (isQualifiedPoint(sx, sz, islands)) return { x: sx, z: sz };
  for (let radius = SEARCH_RING_STEP; radius <= GATHER_SEARCH_RADIUS + 1e-9; radius += SEARCH_RING_STEP) {
    const samples = Math.max(24, Math.ceil((Math.PI * 2 * radius) / SEARCH_ARC_STEP));
    for (let i = 0; i < samples; i += 1) {
      const angle = (i / samples) * Math.PI * 2;
      const x = sx + Math.cos(angle) * radius;
      const z = sz + Math.sin(angle) * radius;
      if (isQualifiedPoint(x, z, islands)) return { x, z };
    }
  }
  return null;
}

// 返回时刻 elapsed 的圆周锚点 { x, z }：
// 0–12 秒半径由 0 线性增到 radius，12–33 秒保持，33–45 秒线性收回到 0；圆周角 2π·elapsed/period。
// elapsed 在 [0, 45] 之外返回中心；任一输入非法返回 null。
export function gatherTarget(center, elapsed, options) {
  if (!center || typeof center !== 'object' || Array.isArray(center)) return null;
  const cx = center.x;
  const cz = center.z;
  if (!Number.isFinite(cx) || !Number.isFinite(cz)) return null;
  if (typeof elapsed !== 'number' || !Number.isFinite(elapsed)) return null;
  if (!options || typeof options !== 'object' || Array.isArray(options)) return null;
  const { radius, period } = options;
  if (typeof radius !== 'number' || !Number.isFinite(radius) || radius <= 0) return null;
  if (typeof period !== 'number' || !Number.isFinite(period) || period <= 0) return null;
  if (elapsed <= 0 || elapsed >= GATHER_PHASE_END) return { x: cx, z: cz };
  let scale;
  if (elapsed < GATHER_GATHER_END) scale = elapsed / GATHER_GATHER_END;
  else if (elapsed <= GATHER_FEED_END) scale = 1;
  else scale = (GATHER_PHASE_END - elapsed) / (GATHER_PHASE_END - GATHER_FEED_END);
  const angle = (elapsed / period) * Math.PI * 2;
  const distance = radius * scale;
  return { x: cx + Math.cos(angle) * distance, z: cz + Math.sin(angle) * distance };
}
