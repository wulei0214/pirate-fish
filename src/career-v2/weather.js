import { getIslandOutlineRadius, ISLAND_SHORE } from '../game/scene-art.js';
import { WORLD } from './world.js';
import { RULES } from './rules-config.js';

const TAU = Math.PI * 2;
const WAVES = { fair: .6, rain: 2, storm: 4.6 };
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

export function seededValue(seed, index, channel) {
  let v = seed ^ Math.imul(index + 1, 0x9e3779b1) ^ Math.imul(channel, 0x85ebca6b);
  v = Math.imul(v ^ v >>> 16, 0x21f0aaad);
  v = Math.imul(v ^ v >>> 15, 0x735a2d97);
  return ((v ^ v >>> 15) >>> 0) / 2 ** 32;
}

const segment = hour => Math.floor(hour / RULES.forecastHours);
function cycleWeather(s, i) {
  const rng = seededValue(s.seed, i, 1);
  return rng < .18 ? 'storm' : rng < .39 ? 'rain' : 'fair';
}

function weatherSegment(s, hour) {
  const clockSegment = segment(hour);
  if (s.trip?.id === 1) return { key: clockSegment, kind: 'fair', from: 'fair', start: clockSegment * RULES.forecastHours };
  const onset = s.trip?.id === 2 ? s.trip.start + RULES.forecastHours : null;
  if (onset !== null) {
    if (hour < onset) return { key: clockSegment, kind: 'fair', from: 'fair', start: clockSegment * RULES.forecastHours };
    const end = onset + RULES.forecastHours;
    if (hour < end) return { key: segment(onset), kind: 'storm', from: 'fair', start: onset };
    if (hour < (segment(end) + 1) * RULES.forecastHours) return { key: segment(end), kind: cycleWeather(s, segment(end)), from: 'storm', start: end };
  }
  return { key: clockSegment, kind: cycleWeather(s, clockSegment), from: cycleWeather(s, clockSegment - 1), start: clockSegment * RULES.forecastHours };
}

export function weatherFor(s, clock = s.clock) {
  const part = weatherSegment(s, clock);
  const windFrom = seededValue(s.seed, part.key, 2) * TAU;
  const currentAngle = seededValue(s.seed, part.key, 3) * TAU;
  const current = .1 + .2 * seededValue(s.seed, part.key, 4);
  const dt = clamp(clock - part.start, 0, 1);
  const storm = part.kind === 'storm';
  const sheltered = storm && WORLD.islands.some(island => {
    const dx = s.boat.x - island.x, dz = s.boat.z - island.z;
    const bearing = (Math.atan2(dz, dx) + TAU) % TAU;
    const shore = getIslandOutlineRadius(island.radius * ISLAND_SHORE.shoreBeach, island.seed, bearing, island.type);
    const distance = Math.hypot(dx, dz) - shore;
    return distance >= 0 && distance <= RULES.shelterDistance && dx * Math.sin(windFrom) + dz * Math.cos(windFrom) < 0;
  });
  const wave = (WAVES[part.from] + (WAVES[part.kind] - WAVES[part.from]) * dt) * (sheltered ? RULES.shelterFactor : 1);
  const next = (part.key + 1) * RULES.forecastHours;
  const onset = s.trip?.id === 2 ? s.trip.start + RULES.forecastHours : null;
  const forcedEnd = onset === null ? null : onset + RULES.forecastHours;
  const forecastAt = onset !== null && clock < onset ? onset
    : forcedEnd !== null && clock < forcedEnd ? forcedEnd : next;
  const forecast = s.trip?.id === 1 ? null : { at: forecastAt, kind: weatherSegment(s, forecastAt).kind };
  return { kind: part.kind, rain: part.kind !== 'fair', storm, wave, windFrom, sheltered, forecast,
    flowX: Math.sin(currentAngle) * current, flowZ: Math.cos(currentAngle) * current };
}
