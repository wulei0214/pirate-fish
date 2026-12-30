import { CONFIG, GROUNDS, REGIONS, ROLES, SPECIES, SUPPLIES, validateConfig } from './config.js';
import { REGION_GROUNDS } from './map-coords.js';
import { createCareer, dispatch } from './simulation.js';

export const CAREER_STORAGE_KEY = 'haidao.ocean-career.v1';
const VERSION = 1;

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isCount = value => Number.isSafeInteger(value) && value >= 0;
const isNonnegative = value => Number.isFinite(value) && value >= 0;
const isPercent = value => isNonnegative(value) && value <= 100;
const isRatio = value => isNonnegative(value) && value <= 1;
const isKey = (record, value) => typeof value === 'string' && Object.hasOwn(record, value);
const isRegion = value => isKey(REGIONS, value);
const isWeather = value => ['fair', 'rain', 'storm'].includes(value);
const isLoss = value => ['fuel', 'hull', 'crew', 'overdue'].includes(value);
const isForecast = value => isRecord(value) && isCount(value.hour) && isWeather(value.weather);
const isStocks = value => isRecord(value) && SUPPLIES.every(key => isNonnegative(value[key]));
const gearStages = { rod: ['waiting', 'hooked'], seine: ['preview', 'setting', 'closed'], pot: ['soaking', 'ready', 'sorting'] };

const addedV1ConfigKeys = new Set([
  'hourSeconds', 'gateReach', 'dockReach', 'dockSpeedLimit', 'groundReach',
  'reelSeconds', 'escapeSeconds', 'netLength', 'netExcursion', 'netTurnFactor', 'netArea', 'netGap', 'netPointLimit',
  'netSpacing', 'netMinStep', 'netStepRate', 'netStepSlack', 'netTensionRelease', 'netProgressScale', 'potReach', 'potSpeed',
  'helmSteerRate', 'helmAccelRate', 'helmBrakeRate', 'helmReverseFactor', 'helmEngineSpeed', 'helmHybridSpeed', 'helmSailSpeed',
  'navigationMargin', 'islandClearance', 'dockClearance', 'initialCondition', 'initialSatiety', 'initialFatigue',
  'initialHealth', 'initialMorale', 'initialWet',
]);
const legacyV1ConfigKeys = Object.keys(CONFIG).filter(key => !addedV1ConfigKeys.has(key));

function isCrewMember(person, index) {
  return isRecord(person) && person.id === `crew-${index + 1}` && person.role === ROLES[index]
    && [person.satiety, person.fatigue, person.health, person.morale, person.wet].every(isPercent)
    && Number.isFinite(person.temperature) && typeof person.sick === 'boolean';
}

function isEvent(event) {
  if (!isRecord(event) || !isCount(event.hour)) return false;
  switch (event.type) {
    case 'weather': return isWeather(event.weather);
    case 'sick':
    case 'treated': return ROLES.some((_, i) => event.crewId === `crew-${i + 1}`);
    case 'rescue': return isLoss(event.reason) && (event.lostGear === null || isKey(gearStages, event.lostGear));
    default: return false;
  }
}

function isCatch(batch) {
  return isRecord(batch) && isKey(SPECIES, batch.species) && SPECIES[batch.species].gear.includes(batch.source)
    && isKey(GROUNDS, batch.ground) && isNonnegative(batch.kg) && isNonnegative(batch.age) && isRatio(batch.quality);
}

function isReceipt(receipt, index) {
  return isRecord(receipt) && receipt.id === index + 1 && isRegion(receipt.port)
    && (receipt.lossReason === null || isLoss(receipt.lossReason)) && isCount(receipt.hours) && receipt.hours > 0
    && Number.isFinite(receipt.net) && isNonnegative(receipt.revenue) && isPercent(receipt.minHealth)
    && isNonnegative(receipt.distance) && isNonnegative(receipt.soldKg) && isStocks(receipt.suppliesLeft)
    && isRecord(receipt.expenses) && ['supplies', 'wages', 'repair', 'treatment', 'rescue', 'upgrade']
      .every(key => isNonnegative(receipt.expenses[key]))
    && Array.isArray(receipt.sale) && receipt.caught === receipt.sale.length
    && receipt.sale.every(batch => isCatch(batch) && isRatio(batch.freshness) && isNonnegative(batch.order) && isNonnegative(batch.revenue))
    && Array.isArray(receipt.events) && receipt.events.every(isEvent);
}

function isGear(gear, operations) {
  return isRecord(gear) && isKey(gearStages, gear.type) && gearStages[gear.type].includes(gear.stage)
    && isRegion(gear.region) && REGIONS[gear.region].grounds.includes(gear.ground)
    && REGIONS[gear.region].gear.includes(gear.type) && isRatio(gear.quality)
    && isCount(gear.hours) && isCount(gear.index) && gear.index < operations
    && (gear.anchor === undefined || isAnchor(gear.anchor));
}

function isAnchor(anchor) {
  return isRecord(anchor) && Object.keys(anchor).length === 2
    && Number.isFinite(anchor.x) && Number.isFinite(anchor.z);
}

function upgradeV1Map(state) {
  const config = state?.config;
  if (!isRecord(config) || Object.keys(config).length !== legacyV1ConfigKeys.length
    || !legacyV1ConfigKeys.every(key => Object.hasOwn(config, key))) return state;
  const trip = state.trip;
  const gear = trip?.gear;
  const grounds = REGION_GROUNDS[gear?.region];
  const ground = isKey(grounds ?? {}, gear?.ground) ? grounds[gear.ground] : null;
  // 旧航次的投放坐标属于简化海图，按同一渔场重新定位；保留作业进度。
  const migratedTrip = ground && isAnchor(gear.anchor)
    ? { ...trip, gear: { ...gear, anchor: { ...ground } } }
    : trip;
  return { ...state, config: { ...CONFIG, ...config }, trip: migratedTrip };
}

function isTrip(trip, state) {
  if (state.phase === 'port') return trip === null;
  if (!isRecord(trip) || trip.id !== state.ledger.length + 1 || trip.from !== state.port || !isRegion(trip.region)
    || !isCount(trip.start) || trip.start > state.clock || !isCount(trip.cycle) || !isWeather(trip.weather)
    || !isForecast(trip.forecast) || !isStocks(trip.stocks) || !isNonnegative(trip.distance)
    || !isCount(trip.operations) || !isNonnegative(trip.supplies) || !isPercent(trip.minHealth)
    || !isRecord(trip.areaKg) || !Object.keys(REGIONS).every(key => isNonnegative(trip.areaKg[key]))
    || !Array.isArray(trip.catch) || !trip.catch.every(isCatch) || !Array.isArray(trip.events) || !trip.events.every(isEvent)
    || !Array.isArray(trip.warnings) || !trip.warnings.every(isForecast)) return false;
  if (state.phase === 'arrived') {
    return trip.gear === null && trip.transit === null && trip.start < state.clock
      && (trip.lossReason === undefined || isLoss(trip.lossReason));
  }
  if (trip.lossReason !== undefined || (trip.gear !== null && !isGear(trip.gear, trip.operations))) return false;
  const { transit } = trip;
  return transit === null || (isRecord(transit) && transit.to === REGIONS[trip.region].next
    && isNonnegative(transit.remaining) && transit.remaining > 0 && ['engine', 'sail', 'hybrid'].includes(transit.mode));
}

function isCareerState(state) {
  if (!isRecord(state) || !isRecord(state.config) || !isCount(state.seed) || state.seed > 0xffffffff
    || !['port', 'sailing', 'arrived'].includes(state.phase) || !isRegion(state.port) || !isCount(state.clock)
    || !Number.isFinite(state.wallet) || !isPercent(state.condition) || typeof state.upgraded !== 'boolean'
    || !Array.isArray(state.crew) || state.crew.length !== ROLES.length || !state.crew.every(isCrewMember)
    || !Array.isArray(state.ledger) || !state.ledger.every(isReceipt)) return false;
  const { climate } = state;
  return isRecord(climate) && isWeather(climate.weather) && isCount(climate.cycle) && isForecast(climate.forecast)
    && isCount(climate.nextForecast) && isTrip(state.trip, state) && validateConfig(state.config);
}

// 调用方把 load/apply 返回的未修改快照传回同一 store，apply 会克隆后再执行指令。
export function createCareerStore(storage, { seed = 101 } = {}) {
  const snapshots = new WeakMap();

  function load() {
    let raw;
    try {
      raw = storage.getItem(CAREER_STORAGE_KEY);
    } catch {
      return { ok: false, state: null, reason: 'storage-read-failed' };
    }
    let state;
    if (raw === null) {
      state = createCareer({ seed });
    } else {
      try {
        const save = JSON.parse(raw);
        if (!isRecord(save) || !isCount(save.version)) return { ok: false, state: null, reason: 'invalid-save' };
        if (save.version !== VERSION) return { ok: false, state: null, reason: 'unsupported-version' };
        state = upgradeV1Map(save.state);
        if (!isCareerState(state)) return { ok: false, state: null, reason: 'invalid-save' };
      } catch {
        return { ok: false, state: null, reason: 'invalid-save' };
      }
    }
    snapshots.set(state, raw);
    return { ok: true, state };
  }

  function apply(state, command) {
    const fail = reason => ({ ok: false, state, reason });
    const previous = snapshots.get(state);
    if (previous === undefined) return fail('stale-state');
    const next = structuredClone(state);
    const result = dispatch(next, command);
    if (!result.ok) return { ...result, state };
    const replay = command.type === 'settle' && next.ledger.length === state.ledger.length;
    const raw = replay ? previous : JSON.stringify({ version: VERSION, state: next });
    let current;
    try {
      current = storage.getItem(CAREER_STORAGE_KEY);
    } catch {
      return fail('storage-read-failed');
    }
    // shortcut: Web Storage 的读写不能原子比较并交换，若需保证并发提交应改用事务存储。
    if (current !== previous) return fail('stale-state');
    if (replay) return { ...result, state };
    try {
      storage.setItem(CAREER_STORAGE_KEY, raw);
    } catch {
      return fail('storage-write-failed');
    }
    snapshots.set(next, raw);
    return { ...result, state: next };
  }

  return { load, apply };
}
