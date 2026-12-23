export const WAKE_LIFETIME = 2.8;
export const WAKE_SPACING = 0.28;
export const WAKE_MAX_POINTS = 48;

export function createWakeTrail() {
  return { points: [], lastSample: null };
}

export function updateWakeTrail(state, boat, now) {
  while (state.points.length && now - state.points[0].time > WAKE_LIFETIME) state.points.shift();

  if (Math.abs(boat.speed) < 0.18) {
    state.lastSample = null;
  } else {
    const stern = { x: boat.x - Math.sin(boat.heading) * 2.6, z: boat.z - Math.cos(boat.heading) * 2.6 };
    const gapExpired = state.lastSample && now - state.lastSample.time > WAKE_LIFETIME;
    if (!state.lastSample) {
      const lastPoint = state.points[state.points.length - 1];
      if (lastPoint && Math.hypot(stern.x - lastPoint.x, stern.z - lastPoint.z) > 12) state.points.length = 0;
      state.points.push({ ...stern, time: now });
      state.lastSample = { ...stern, time: now };
    } else if (gapExpired) {
      state.points.length = 0;
      state.points.push({ ...stern, time: now });
      state.lastSample = { ...stern, time: now };
    } else {
      const dx = stern.x - state.lastSample.x;
      const dz = stern.z - state.lastSample.z;
      const distance = Math.hypot(dx, dz);
      if (distance > 12) {
        state.points.length = 0;
        state.points.push({ ...stern, time: now });
        state.lastSample = { ...stern, time: now };
      } else if (distance >= WAKE_SPACING) {
        const count = Math.floor(distance / WAKE_SPACING);
        for (let step = 1; step <= count; step += 1) {
          const along = step * WAKE_SPACING / distance;
          const point = { x: state.lastSample.x + dx * along, z: state.lastSample.z + dz * along, time: now };
          state.points.push(point);
          if (state.points.length > WAKE_MAX_POINTS) state.points.shift();
        }
        state.lastSample = { x: state.lastSample.x + dx * count * WAKE_SPACING / distance, z: state.lastSample.z + dz * count * WAKE_SPACING / distance, time: now };
      }
    }
  }
  while (state.points.length > WAKE_MAX_POINTS) state.points.shift();
  return state.points;
}

export function getBoatMotionPose(boat, time) {
  const phase = time * 1.25 + boat.x * 0.11 + boat.z * 0.07;
  return {
    y: 0.06 + Math.sin(phase) * 0.045,
    roll: boat.roll + Math.sin(phase * 0.83 + 1.1) * 0.012,
    pitch: boat.pitch + Math.sin(phase * 0.71 + 2.2) * 0.008,
  };
}
