import { BOAT_LENGTH } from './boat.js';

const EPS = 1e-6;
const SAMPLE = 0.5;
const MAX_NODES = 128;
const MAX_LENGTH = 90;
const CLOSE_GAP = 3;
const distance = (a, b) => Math.hypot(b.x - a.x, b.z - a.z);

export function sternOf({ x, z, heading }) {
  return { x: x - Math.sin(heading) * BOAT_LENGTH / 2, z: z - Math.cos(heading) * BOAT_LENGTH / 2 };
}

function distanceToSegment(p, a, b) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const projection = ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1);
  const t = Math.min(1, Math.max(0, projection));
  return Math.hypot(p.x - a.x - dx * t, p.z - a.z - dz * t);
}

// 末端到首点是封口段；鱼心恰好在网线上算留在圈内。
export function insideSeine(point, nodes) {
  if (nodes.length < 3) return false;
  let inside = false;
  for (let i = 0, j = nodes.length - 1; i < nodes.length; j = i++) {
    const a = nodes[j], b = nodes[i];
    if (distanceToSegment(point, a, b) <= EPS) return true;
    if ((a.z > point.z) !== (b.z > point.z)
      && point.x < a.x + (point.z - a.z) * (b.x - a.x) / (b.z - a.z)) inside = !inside;
  }
  return inside;
}

// 相邻段可共享一端，但不能在该端折返重叠。端点碰到非邻段也算自交。
function intersection(a, b, c, d) {
  if (Math.max(a.x, b.x) + EPS < Math.min(c.x, d.x) || Math.max(c.x, d.x) + EPS < Math.min(a.x, b.x)
    || Math.max(a.z, b.z) + EPS < Math.min(c.z, d.z) || Math.max(c.z, d.z) + EPS < Math.min(a.z, b.z)) return null;
  const rx = b.x - a.x, rz = b.z - a.z, sx = d.x - c.x, sz = d.z - c.z;
  const det = rx * sz - rz * sx;
  const shared = a === c || a === d ? a : b === c || b === d ? b : null;
  if (Math.abs(det) < 1e-12) {
    if (c !== shared && distanceToSegment(c, a, b) <= EPS) return c;
    if (d !== shared && distanceToSegment(d, a, b) <= EPS) return d;
    if (a !== shared && distanceToSegment(a, c, d) <= EPS) return a;
    if (b !== shared && distanceToSegment(b, c, d) <= EPS) return b;
    return null;
  }
  if (shared) return null;
  const x = c.x - a.x, z = c.z - a.z;
  const t = (x * sz - z * sx) / det, u = (x * rz - z * rx) / det;
  if (t < -EPS || t > 1 + EPS || u < -EPS || u > 1 + EPS) return null;
  return { x: a.x + t * rx, z: a.z + t * rz };
}

function crossing(nodes, a, b, removed) {
  for (let i = 1; i < nodes.length; i++) {
    const c = nodes[i - 1], d = nodes[i];
    if (removed === c || removed === d) continue;
    const point = intersection(a, b, c, d);
    if (point) return `网线自交（${point.x.toFixed(1)}，${point.z.toFixed(1)}）`;
  }
  return null;
}

// 每个节点的 error 是其入边对原始轨迹的偏差上界。两段合一时，旧误差不能清零。
function mergeError(a, b, c) {
  if (b.locked) return Infinity;
  const dot = (b.x - a.x) * (c.x - b.x) + (b.z - a.z) * (c.z - b.z);
  if (dot < 0.9 * distance(a, b) * distance(b, c)) return Infinity;
  return Math.max(b.error ?? 0, c.error ?? 0) + distanceToSegment(b, a, c);
}

function makeRoom(nodes, end, blocked) {
  let index = -1, best = Infinity;
  for (let i = 1; i < nodes.length - 1; i++) {
    const a = nodes[i - 1], b = nodes[i], c = nodes[i + 1];
    const error = mergeError(a, b, c);
    if (error > 0.1) continue;
    // 同等偏差下先合短段，避免直段反复合并到起点。
    const score = error + 1e-6 * distance(a, c);
    if (score >= best || blocked?.(a, c) || crossing(nodes, a, c, b)
      || intersection(a, c, nodes.at(-1), end)) continue;
    best = score;
    index = i;
  }
  if (index < 0) return false;
  const merged = nodes[index + 1];
  merged.error = mergeError(nodes[index - 1], nodes[index], merged);
  nodes.splice(index, 1);
  return true;
}

function append(nodes, end, blocked) {
  const a = nodes.at(-2), b = nodes.at(-1);
  if (blocked?.(b, end)) return `第 ${nodes.length} 段碰浅岸或障碍`;
  const target = a && distance(nodes[0], end) <= EPS ? nodes[0] : end;
  const collision = crossing(nodes, b, target);
  if (collision) return collision;
  if (a && distance(a, b) < SAMPLE - EPS) {
    const error = mergeError(a, b, end);
    if (error <= 0.1 && !blocked?.(a, end) && !crossing(nodes, a, target, b)) {
      end.error = error;
      nodes[nodes.length - 1] = end;
      return null;
    }
  }
  if (nodes.length >= MAX_NODES && !makeRoom(nodes, target, blocked)) return '网线节点已满，无法安全简化';
  nodes.push(end);
  return null;
}

// 接收碰撞结算后的船体位姿；网长独立于碰网/显示用折线。扫尾用弧长而非船心位移。
export function laySeine(state, boat, blocked) {
  const { x, z, heading } = boat;
  const { nodes, pose } = state;
  state.pose = { x, z, heading };
  if (!nodes.length) {
    nodes.push(sternOf(boat));
    return blocked?.(nodes[0], nodes[0]) ? '起点碰浅岸或障碍' : null;
  }
  const dx = x - pose.x, dz = z - pose.z, turn = heading - pose.heading;
  const sweep = Math.abs(turn) * BOAT_LENGTH / 2;
  const steps = Math.ceil((Math.hypot(dx, dz) + sweep) / SAMPLE);
  for (let i = 1; i <= steps; i++) {
    const end = sternOf(i === steps ? boat : {
      x: pose.x + dx * i / steps, z: pose.z + dz * i / steps, heading: pose.heading + turn * i / steps,
    });
    const moved = distance(nodes.at(-1), end);
    if (!moved) continue;
    state.length += dx || dz ? moved : sweep / steps;
    state.gap = distance(nodes[0], end);
    if (state.gap > CLOSE_GAP + EPS) state.opened = true;
    if (state.length > MAX_LENGTH + EPS || (state.length >= MAX_LENGTH && state.gap > EPS)) return exhausted(state);
    const reason = append(nodes, end, blocked);
    if (reason) return reason;
  }
  return null;
}

function exhausted(state) {
  return `网长耗尽，缺口 ${state.gap.toFixed(2)} 单位`;
}

// 铺网完成且本步鱼群已游动后才尝试接合。未离开起点圈时，不把刚下网当成短圈。
export function tryClose(state, blocked) {
  const { length, gap, nodes } = state;
  if (!state.opened || gap > CLOSE_GAP + EPS) return null;
  if (length + gap > MAX_LENGTH + EPS) return { reason: exhausted(state) };
  if (length < 24 - EPS) return { reason: '铺网不足 24 单位' };
  const start = nodes[0], end = nodes.at(-1);
  if (gap > EPS) {
    if (blocked?.(end, start)) return { reason: '封口段碰浅岸或障碍' };
    const reason = crossing(nodes, end, start);
    if (reason) return { reason };
  }
  let area2 = 0;
  for (let i = 0, j = nodes.length - 1; i < nodes.length; j = i++) {
    area2 += nodes[j].x * nodes[i].z - nodes[j].z * nodes[i].x;
  }
  if (Math.abs(area2) / 2 < 60 - EPS) return { reason: '围网面积不足 60' };
  start.locked = end.locked = true;
  state.gap = 0;
  state.length += gap;
  return { closed: true };
}
