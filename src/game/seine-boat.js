import { MAX_SPEED } from './boat.js';

// 铺网沿用两条驾驶路径；封口后先自然减速，低速时才允许手动靠回。
export function workCommand(state, boat, manual, sailing) {
  if (state.phase === 'idle' || state.phase === 'result') return { input: sailing };
  if (state.phase === 'preview') return { input: { throttle: 0, steer: 0 } };
  if (state.phase === 'deploying' || state.phase === 'setting') {
    return { input: sailing.autoSail ? sailing : manual, workSpeed: MAX_SPEED };
  }
  const canAdjust = state.adjusting && boat.speed <= 1.5
    && ['pursing', 'closed', 'hauling'].includes(state.phase);
  return canAdjust ? { input: manual, workSpeed: 1.5 }
    : { input: { steer: 0, throttle: 0 }, workSpeed: MAX_SPEED };
}

export function netObstruction({ getWaterDepth, barriers, buoys }) {
  return (a, b) => {
    const dx = b.x - a.x, dz = b.z - a.z;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / .15));
    for (let i = 0; i <= steps; i++) {
      const x = a.x + dx * i / steps, z = a.z + dz * i / steps;
      if (getWaterDepth(x, z) <= 2.2) return true;
      for (const buoy of buoys) {
        if (Math.hypot(x - buoy.x, z - buoy.z) <= buoy.radius + .08) return true;
      }
      for (const { ax, az, bx, bz, halfWidth } of barriers) {
        const vx = bx - ax, vz = bz - az;
        const t = Math.max(0, Math.min(1, ((x-ax)*vx + (z-az)*vz) / (vx*vx + vz*vz || 1)));
        if (Math.hypot(x - ax - vx*t, z - az - vz*t) <= halfWidth + .08) return true;
      }
    }
    return false;
  };
}

// 与表现内收的 0.92、底沿 2.2 一致。只在封圈、转收时检查实际会扫过的区域。
export function netBottomClearance(nodes, getWaterDepth, start = null) {
  const scan = scanNetBottom(nodes, getWaterDepth, start);
  let result;
  do { result = scan.next(); } while (!result.done);
  return result.value;
}

export function* scanNetBottom(nodes, getWaterDepth, start = null) {
  let result = Infinity;
  const center = start ?? nodes.reduce((p, node) => ({ x: p.x + node.x / nodes.length, z: p.z + node.z / nodes.length }), { x: 0, z: 0 });
  const pull = start ? 1 : .92;
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i], b = nodes[(i + 1) % nodes.length];
    const along = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / .45));
    for (let j = 0; j <= along; j++) {
      const x = a.x + (b.x - a.x) * j / along;
      const z = a.z + (b.z - a.z) * j / along;
      const across = Math.max(1, Math.ceil(Math.hypot(center.x - x, center.z - z) * pull / .45));
      for (let k = 0; k <= across; k++) {
        const t = pull * k / across;
        const drop = start ? Math.sqrt(1 - t) : 1;
        result = Math.min(result, getWaterDepth(x + (center.x - x) * t, z + (center.z - z) * t) - 2.2 * drop);
        yield;
      }
    }
  }
  return result;
}
