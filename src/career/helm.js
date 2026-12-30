import { CONFIG } from './config.js';
import {
  BERTH, BERTH_HEADING, DOCK_BARRIERS, GATE, GATE_HEADING_TO_PORT, GATE_HEADING_TO_SEA,
  GROUNDS_AT, ISLAND_OBSTACLES, NAV_BOUNDS, dockBarriers, islandObstacles, navigationBounds,
} from './map-coords.js';

export { BERTH, BERTH_HEADING, GATE, GATE_HEADING_TO_PORT, GATE_HEADING_TO_SEA, GROUNDS_AT, NAV_BOUNDS };
export const distanceTo = (ship, target) => Math.hypot(ship.x - target.x, ship.z - target.z);

function weatherFactor(weather, config) {
  if (weather === 'storm') return config.stormSpeed;
  if (weather === 'rain') return config.rainSpeed;
  return 1;
}

const worldCache = new WeakMap();
function collisionWorld(config) {
  let world = worldCache.get(config);
  if (!world) {
    world = {
      bounds: {
        all: navigationBounds(config),
        home: navigationBounds(config, 'home'),
        ocean: navigationBounds(config, 'ocean'),
      },
      islands: islandObstacles(config),
      docks: dockBarriers(config),
    };
    worldCache.set(config, world);
  }
  return world;
}

function keepOutOfCircle(ship, circle) {
  const dx = ship.x - circle.x;
  const dz = ship.z - circle.z;
  const distance = Math.hypot(dx, dz);
  if (distance >= circle.radius) return;
  if (distance > Number.EPSILON) {
    ship.x = circle.x + dx / distance * circle.radius;
    ship.z = circle.z + dz / distance * circle.radius;
    return;
  }
  ship.x = circle.x + circle.radius;
}

function keepOutOfCapsule(ship, capsule) {
  const { ax, az, bx, bz, radius } = capsule;
  const vx = bx - ax;
  const vz = bz - az;
  const lengthSquared = vx * vx + vz * vz;
  const raw = lengthSquared > 0 ? ((ship.x - ax) * vx + (ship.z - az) * vz) / lengthSquared : 0;
  const t = Math.max(0, Math.min(1, raw));
  const cx = ax + vx * t;
  const cz = az + vz * t;
  const dx = ship.x - cx;
  const dz = ship.z - cz;
  const distance = Math.hypot(dx, dz);
  if (distance >= radius) return;
  if (distance > Number.EPSILON) {
    ship.x = cx + dx / distance * radius;
    ship.z = cz + dz / distance * radius;
    return;
  }
  const length = Math.hypot(vx, vz) || 1;
  ship.x = cx - vz / length * radius;
  ship.z = cz + vx / length * radius;
}

function clampToBounds(ship, bounds) {
  ship.x = Math.max(bounds.minX, Math.min(bounds.maxX, ship.x));
  ship.z = Math.max(bounds.minZ, Math.min(bounds.maxZ, ship.z));
}

export function moveHelm(ship, { steer, throttle, brake }, dt, mode, weather, config = CONFIG, region = 'all') {
  const { x, z } = ship;
  const maximum = {
    engine: config.helmEngineSpeed,
    hybrid: config.helmHybridSpeed,
    sail: config.helmSailSpeed,
  }[mode] * weatherFactor(weather, config);
  const desired = brake ? 0 : throttle > 0 ? maximum : throttle < 0 ? -maximum * config.helmReverseFactor : 0;
  const response = brake ? config.helmBrakeRate : config.helmAccelRate;
  ship.speed += (desired - ship.speed) * (1 - Math.exp(-response * dt));
  ship.heading = Math.atan2(
    Math.sin(ship.heading + steer * config.helmSteerRate * dt),
    Math.cos(ship.heading + steer * config.helmSteerRate * dt),
  );
  ship.x += Math.sin(ship.heading) * ship.speed * dt;
  ship.z += Math.cos(ship.heading) * ship.speed * dt;
  const world = collisionWorld(config);
  const bounds = world.bounds[region];
  clampToBounds(ship, bounds);
  for (const island of world.islands) keepOutOfCircle(ship, island);
  for (const dock of world.docks) keepOutOfCapsule(ship, dock);
  clampToBounds(ship, bounds);
  return dt > 0 ? Math.hypot(ship.x - x, ship.z - z) / dt : 0;
}

export { BERTH_HEADING as HEADING, DOCK_BARRIERS, ISLAND_OBSTACLES };
