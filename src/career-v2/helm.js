import { BOAT_BEAM, BOAT_LENGTH } from '../game/boat.js';
import { insideWorld, isShoreHazard, WORLD } from './world.js';

export const HOUR_SECONDS = 30;
export const HELM = Object.freeze({
  speeds: [4, 7, 8], bareSail: [0, 2, 4], engineSpeed: 7, reverseSpeed: 2.5,
  engineFuel: 2.25, sailFuel: .9, lowGear: .6, stopLength: 3 * BOAT_LENGTH,
  acceleration: 1.7, idleDeceleration: .75, turnRate: .8, propWash: .14,
  obstacleAhead: 60, obstacleSide: 6, reefRadius: 1.9,
});
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const turnAngle = a => Math.atan2(Math.sin(a), Math.cos(a));
const approach = (x, target, change) => x + clamp(target - x, -change, change);
const reefs = WORLD.sites.filter(s => s.kind === 'reef').map(s => ({ ...s, radius: HELM.reefRadius }));
const pilotHazards = [...reefs, ...WORLD.islands.map(s => ({ x: s.x, z: s.z, radius: s.radius }))];

export function shiftGear(gear, direction) { return clamp(gear + Math.sign(direction), -1, 2); }

export function driveFor(boat, { windFrom = 0 } = {}) {
  const angle = Math.abs(turnAngle(windFrom - boat.heading));
  const band = angle < Math.PI / 4 - 1e-12 ? 0 : angle <= Math.PI / 2 + 1e-12 ? 1 : 2;
  if (boat.gear <= 0 || boat.fuel <= 0) {
    if (boat.gear === -1 && boat.fuel > 0) return { speed: -HELM.reverseSpeed, fuelRate: HELM.engineFuel };
    return { speed: boat.sail ? HELM.bareSail[band] : 0, fuelRate: 0 };
  }
  return { speed: (boat.sail ? HELM.speeds[band] + (boat.sailBonus ?? 0) : HELM.engineSpeed) * (boat.gear === 1 ? HELM.lowGear : 1),
    fuelRate: boat.sail ? HELM.sailFuel : HELM.engineFuel };
}

function obstacleAhead(boat, hazards) {
  const sin = Math.sin(boat.heading), cos = Math.cos(boat.heading);
  return hazards.some(({ x, z, radius = 0 }) => {
    const dx = x - boat.x, dz = z - boat.z;
    const ahead = dx * sin + dz * cos - BOAT_LENGTH / 2, side = dx * cos - dz * sin;
    return ahead + radius >= 0 && ahead - radius <= HELM.obstacleAhead
      && Math.abs(side) <= HELM.obstacleSide + BOAT_BEAM / 2 + radius;
  });
}

function overlapsDock({ x, z }) {
  return WORLD.islands.some(({ dockBarrier: d }) => {
    const vx = d.bx - d.ax, vz = d.bz - d.az;
    const t = clamp(((x - d.ax) * vx + (z - d.az) * vz) / (vx * vx + vz * vz), 0, 1);
    return Math.hypot(x - d.ax - vx * t, z - d.az - vz * t) <= d.halfWidth + .4;
  });
}

function touchesWorld(boat) {
  for (const offset of [-BOAT_LENGTH / 2, 0, BOAT_LENGTH / 2]) {
    const p = { x: boat.x + offset * Math.sin(boat.heading), z: boat.z + offset * Math.cos(boat.heading) };
    if (!insideWorld(p) || isShoreHazard(p) || overlapsDock(p)
      || reefs.some(reef => Math.hypot(reef.x - p.x, reef.z - p.z) < reef.radius + BOAT_BEAM / 2)) return true;
  }
  return false;
}

export function stepHelm(boat, { rudder = 0 } = {}, env = {}, dt, { hazards = pilotHazards } = {}) {
  if (!(dt > 0) || !Number.isFinite(dt)) return boat;
  const { speed: target, fuelRate } = driveFor(boat, env);
  const powered = fuelRate > 0 ? boat.fuel * HOUR_SECONDS / fuelRate : dt;
  if (powered < dt) {
    const first = stepPhase(boat, rudder, env, powered, hazards, target, fuelRate);
    const exhausted = { ...first, fuel: 0 };
    const { speed } = driveFor(exhausted, env);
    const last = stepPhase(exhausted, rudder, env, dt - powered, hazards, speed, 0);
    return { ...last, actualSpeed: Math.hypot(last.x - boat.x, last.z - boat.z) / dt,
      hit: first.hit || last.hit, pilotReleased: first.pilotReleased || last.pilotReleased };
  }
  return stepPhase(boat, rudder, env, dt, hazards, target, fuelRate);
}

function stepPhase(boat, rudder, env, dt, hazards, target, fuelRate) {
  const boost = boat.speed > 0 && target < 0 ? 7 ** 2 / (2 * HELM.stopLength) : HELM.acceleration;
  const speed = approach(boat.speed, target, (target === 0 ? HELM.idleDeceleration : boost) * dt);
  const pilot = boat.pilot != null && (rudder !== 0 || obstacleAhead(boat, hazards)) ? null : boat.pilot;
  const meanSpeed = (boat.speed + speed) / 2;
  const load = boat.holdKg > 0 ? clamp(boat.cargoKg / boat.holdKg, 0, 1) : 0;
  const steer = pilot != null ? clamp(turnAngle(pilot - boat.heading) * 2, -1, 1) : clamp(rudder, -1, 1);
  const authority = clamp(Math.abs(meanSpeed) / 3, target > 0 && fuelRate ? HELM.propWash : 0, 1) * (1 - .33 * load);
  const reverse = meanSpeed < 0;
  const heading = turnAngle(boat.heading + (steer * HELM.turnRate * (reverse ? -.35 : 1) - (reverse ? .04 : 0)) * authority * dt);
  const midpoint = boat.heading + turnAngle(heading - boat.heading) / 2, pivot = BOAT_LENGTH / 6;
  const propelledX = boat.x + Math.sin(midpoint) * meanSpeed * dt + pivot * (Math.sin(boat.heading) - Math.sin(heading));
  const propelledZ = boat.z + Math.cos(midpoint) * meanSpeed * dt + pivot * (Math.cos(boat.heading) - Math.cos(heading));
  const x = propelledX + (env.flowX ?? 0) * dt, z = propelledZ + (env.flowZ ?? 0) * dt;
  const next = { ...boat, x, z, heading, speed, pilot,
    fuel: Math.max(0, boat.fuel - fuelRate * dt / HOUR_SECONDS), actualSpeed: Math.hypot(x - boat.x, z - boat.z) / dt,
    pilotReleased: boat.pilot != null && pilot == null };
  if (touchesWorld(next)) {
    const time = (boat.contactSeconds ?? 2);
    if (boat.contact && (x !== propelledX || z !== propelledZ) && (propelledX !== boat.x || propelledZ !== boat.z)) {
      // 贴障后先排除把船压向障碍的水流；只有操船本身能通过同一碰撞检查才让船动。
      const away = { ...next, x: propelledX, z: propelledZ };
      if (!touchesWorld(away)) return { ...away, actualSpeed: Math.hypot(away.x - boat.x, away.z - boat.z) / dt,
        contact: true, contactSeconds: time + dt, hit: false };
    }
    const damaging = next.actualSpeed > 3 && !boat.contact && time >= 2;
    return { ...next, x: boat.x, z: boat.z, heading: boat.heading, actualSpeed: 0, speed: 0, contact: true,
      contactSeconds: damaging ? 0 : time + dt,
      condition: damaging ? Math.max(0, boat.condition - clamp(5 + (next.actualSpeed - 3) * 2, 5, 15) * (boat.damageFactor ?? 1)) : boat.condition,
      hit: damaging };
  }
  return { ...next, contact: false, contactSeconds: (boat.contactSeconds ?? 2) + dt, hit: false };
}
