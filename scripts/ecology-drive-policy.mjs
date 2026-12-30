import { createBoatState, getSailingInput, stepBoat } from '../src/game/boat.js';

// 观察环只证明当前帧满足10米条件，不能替代有余量的停车准入。
export function canHoldObservation({ distance, speed, minFish, stopDistance, stopFish, predictedFish }) {
  return distance >= 4.8 && distance <= 8.9 && speed <= 1.35
    && minFish >= 5.8 && stopDistance <= 9.1 && stopFish >= 5.5 && predictedFish >= 5.4;
}

export function shortlistApproachPoints(points, boatX, boatZ) {
  return [...points].sort((a, b) => Math.hypot(a.x - boatX, a.z - boatZ) - Math.hypot(b.x - boatX, b.z - boatZ)).slice(0, 8);
}

// 只在Node侧复制船态试算：230ms真实WASD加油及之后自然滑行，逐步验证转向期间的轨迹。
export function chooseSafeEscape({ boat, velocity, headingVelocity = 0, units, waterClear }) {
  if (!units.length || !units.every(u => [u.x, u.z, u.vx, u.vz].every(Number.isFinite))) return null;
  let best = null;
  for (const [dx, dz, codes] of [[1, 0, ['KeyD']], [-1, 0, ['KeyA']], [0, 1, ['KeyS']], [0, -1, ['KeyW']],
    [1, 1, ['KeyD', 'KeyS']], [1, -1, ['KeyD', 'KeyW']], [-1, 1, ['KeyA', 'KeyS']], [-1, -1, ['KeyA', 'KeyW']]]) {
    const state = { ...createBoatState({ x: boat[0], z: boat[1], heading: boat[2] }), vx: velocity.x, vz: velocity.z, speed: boat[3], headingVelocity };
    let minMargin = Infinity, minFish = Infinity, safe = true;
    for (let i = 1; i <= 90; i++) {
      const t = i / 60;
      const sailing = getSailingInput(t <= 0.23 ? dx : 0, t <= 0.23 ? dz : 0, state.heading);
      stepBoat(state, { ...sailing, dt: 1 / 60 });
      if (!waterClear(state.x, state.z)) { safe = false; break; }
      const dist = Math.min(...units.map(u => Math.hypot(state.x - u.x - u.vx * t, state.z - u.z - u.vz * t)));
      minFish = Math.min(minFish, dist);
      minMargin = Math.min(minMargin, dist - (4.6 + Math.min(state.speed * 0.35, 3)));
    }
    if (!safe || minMargin <= 0.65 || minFish < 5.5) continue;
    const score = Math.min(...units.map(u => Math.hypot(state.x - u.x - u.vx * 1.5, state.z - u.z - u.vz * 1.5)));
    if (!best || score > best.score) best = { codes, minMargin, minFish, score, target: [state.x, state.z] };
  }
  return best;
}
