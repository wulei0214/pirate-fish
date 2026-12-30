import { createFish, stepFish } from './boids.js';
import { insideSeine } from './seine-path.js';

const bounds = { x: 160, z: 160 };

export function createSeineFish(center = { x: 0, z: -110 }) {
  const anchor = { x: center.x, z: center.z, originX: center.x };
  return Array.from({ length: 15 }, (_, i) => {
    // 交错半径配黄金角，使前 8/10 个样本同样覆盖鱼群内外圈。
    const radius = Math.sqrt(((i * 7) % 15 + 0.5) / 15);
    const angle = i * Math.PI * (3 - Math.sqrt(5));
    const x = anchor.x + Math.cos(angle) * radius * 5.5;
    const z = anchor.z + Math.sin(angle) * radius * 4;
    const fish = createFish({ x, y: -0.8, z, seed: i + 1 });
    return { ...fish, id: i + 1, anchor, bounds: bounds.x };
  });
}

// 鱼心扫掠段 (x,z) + t·(dx,dz) 和有限网段 a + u·(b-a) 的首次交点。
function crossTime(x, z, dx, dz, a, b) {
  const sx = b.x - a.x, sz = b.z - a.z;
  const det = dx * sz - dz * sx;
  if (Math.abs(det) < 1e-12) return Infinity;
  const ax = a.x - x, az = a.z - z;
  const t = (ax * sz - az * sx) / det;
  if (t <= 0 || t > 1) return Infinity;
  const u = (ax * dz - az * dx) / det;
  return u >= -1e-9 && u <= 1 + 1e-9 ? t : Infinity;
}

function checkEscape(f, x, z, dx, dz, state, events) {
  const { nodes, length } = state;
  if (nodes.length < 3) return;
  const a = nodes[0], b = nodes.at(-1);
  const t = crossTime(x, z, dx, dz, a, b);
  if (t >= 1) return;
  // 早期浅弧的长弦还不是出口。固定本步网形检查两侧，不能把端点移动扫过鱼当作鱼逃出。
  const nx = a.z - b.z, nz = b.x - a.x;
  if (length < 2 * Math.hypot(nx, nz) || !insideSeine({ x, z }, nodes) || insideSeine(f, nodes)) return;
  if (events.escapes.some(event => event.id === f.id)) return;
  const sign = Math.sign(dx * nx + dz * nz);
  const side = Math.abs(nx) > Math.abs(nz) ? (nx * sign > 0 ? '东' : '西') : (nz * sign > 0 ? '南' : '北');
  events.escapes.push({ id: f.id, x: x + dx * t, z: z + dz * t, side });
}

function sweepNet(f, x, z, dt, state, closed, events) {
  const { nodes } = state;
  const dx = f.x - x, dz = f.z - z;
  let first = Infinity, hitA, hitB;
  for (let i = closed ? 0 : 1; i < nodes.length; i++) {
    const a = nodes[i ? i - 1 : nodes.length - 1], b = nodes[i];
    const t = crossTime(x, z, dx, dz, a, b);
    if (t < first) {
      first = t;
      hitA = a;
      hitB = b;
    }
  }
  if (!hitA) {
    if (!closed) checkEscape(f, x, z, dx, dz, state, events);
    return;
  }

  // 停在原侧，保留切向、衰减反射法向。舍弃本步剩余位移，避免反射后穿过第二段。
  const t = Math.max(0, first - 0.001 / Math.hypot(dx, dz));
  f.x = x + dx * t;
  f.z = z + dz * t;
  const nx = hitA.z - hitB.z, nz = hitB.x - hitA.x;
  const normal = (dx * nx + dz * nz) / (nx * nx + nz * nz);
  f.vx = (dx - 1.7 * nx * normal) / dt;
  f.vz = (dz - 1.7 * nz * normal) / dt;
  hitA.locked = hitB.locked = true;
  events.contacts++;
}

export function stepSeineFish(fish, { dt, boat, state, drift = 0, events, getWaterDepth }) {
  if (!Number.isFinite(dt) || dt <= 0) return;
  dt = Math.min(dt, 0.05);
  const anchor = fish[0].anchor;
  const closed = state.phase === 'pursing' || state.phase === 'closed';
  // 久看水流时留出完整一圈的漂移余量；不折返伪造反向水流。
  const limit = state.phase === 'idle' || state.phase === 'preview' ? 6 : 16;
  const shift = Math.min(anchor.originX + limit, Math.max(anchor.originX - limit, anchor.x + drift * dt)) - anchor.x;
  anchor.x += shift;
  const threatRadius = 4.6 + Math.min(Math.abs(boat.speed) * 0.35, 3);
  for (const f of fish) {
    f.previousX = f.x;
    f.homeX += shift;
    f.x += shift;
  }
  for (const f of fish) {
    const x = f.previousX, z = f.z;
    if (state.phase === 'hauling' && state.candidateIds.includes(f.id)) {
      const start = state.nodes[0];
      f.haulX ??= x;
      f.haulZ ??= z;
      f.x = f.haulX + (start.x - f.haulX) * state.progress;
      f.z = f.haulZ + (start.z - f.haulZ) * state.progress;
      f.vx = (start.x - f.haulX) / 8;
      f.vz = (start.z - f.haulZ) / 8;
      continue;
    }
    stepFish(f, { dt, boat, threatRadius, schoolCenter: anchor, bounds, neighbors: fish, lateralSpread: 1 });
    f.y = Math.max(-1.35, Math.min(-0.55, f.y));
    const shallow = getWaterDepth && Math.min(getWaterDepth(f.x, f.z), getWaterDepth((f.x + x) / 2, (f.z + z) / 2)) < -f.y + .15;
    if (shallow || Math.hypot(f.x - anchor.originX, f.z - anchor.z) > 24.5) {
      f.x = x;
      f.z = z;
      f.vx = (anchor.originX - x) * 0.15;
      f.vz = (anchor.z - z) * 0.15;
    }
    if (closed || state.phase === 'setting' || state.phase === 'deploying') sweepNet(f, x, z, dt, state, closed, events);
  }
}
