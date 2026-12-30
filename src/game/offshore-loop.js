import { OFFSHORE_GROUNDS, OFFSHORE_SETTINGS as SETTINGS, OFFSHORE_FUEL as FUEL } from './offshore-config.js';
import { createCodexState, stepObservation } from './gameplay.js';

const SCHOOL_PROXY = { 6: 0, 7: 5, 8: 3 };
const RESULT_IDS = ['male', 'undersized', 'female', 'empty'];
const validPoint = point => Number.isFinite(point?.x) && Number.isFinite(point?.z)
  && Math.abs(point.x) <= 189 && Math.abs(point.z) <= 189;
const validBoat = boat => validPoint(boat) && Number.isFinite(boat.speed) && Math.abs(boat.speed) <= 20;
const validDt = dt => Number.isFinite(dt) && dt > 0 && dt <= 1;
const isVoyage = run => run?.kind === 'offshore';
const isActive = run => isVoyage(run) && run.phase === 'active' && !run.paused;
const reject = reason => ({ ok: false, reason });
const distanceTo = (boat, point) => Math.hypot(boat.x - point.x, boat.z - point.z);
const groundFor = id => OFFSHORE_GROUNDS.find(ground => ground.id === id);
const potFor = (run, id) => run.pots.find(pot => pot.potId === id);

function activeReason(run) {
  if (!isVoyage(run) || run.phase !== 'active') return '当前航次不可作业';
  if (run.paused) return '请先恢复航次';
  return '';
}

function locationReason(boat, point) {
  if (!validBoat(boat)) return '船只状态无效';
  if (distanceTo(boat, point) > SETTINGS.interactionRadius) return '距离作业点太远';
  if (Math.abs(boat.speed) > SETTINGS.maxInteractionSpeed) return '请减速至1.0以下';
  return '';
}

function transition(run, pot, next) {
  run.transitions.push({ time: run.time, potId: pot.potId, groundId: pot.groundId, from: pot.state, to: next });
  pot.state = next;
}

// 独立键散列决定单笼结果；操作次数和帧数不参与随机源。
function catchFor(seed, potId, ground) {
  let hash = 2166136261;
  for (const char of `${seed}:${potId}:${ground.id}`) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x846ca68b);
  const value = ((hash ^ (hash >>> 16)) >>> 0) / 4294967296;
  const total = RESULT_IDS.reduce((sum, id) => sum + ground.weights[id], 0);
  let cumulative = 0;
  for (const id of RESULT_IDS) {
    cumulative += ground.weights[id] / total;
    if (value < cumulative) return id;
  }
  return 'empty';
}

export function createOffshoreVoyage({ seed = 1, port } = {}) {
  if (!validPoint(port)) throw new TypeError('港口坐标无效');
  if (!Number.isSafeInteger(seed)) throw new TypeError('航次种子必须为安全整数');
  return {
    kind: 'offshore', phase: 'preparing', seed, port: { ...port }, paused: false,
    time: 0, elapsed: 0, distance: 0, fuel: FUEL.initial, fuelUsed: 0, fuelAdded: 0,
    previousBoat: null, counts: { male: 0, released: 0, empty: 0 },
    pots: Array.from({ length: SETTINGS.potCount }, (_, index) => ({
      potId: `pot-${index + 1}`, state: 'carried', groundId: null, x: null, z: null,
      deployedAt: null, deploySeconds: 0, soakSeconds: 0, haulSeconds: 0,
      buoy: null, catch: null, sorted: false,
    })),
    observation: createCodexState(), observations: [], transitions: [], report: null,
    netCatches: [],
  };
}

export function startOffshoreVoyage(run, boat) {
  if (!isVoyage(run) || run.phase !== 'preparing') return reject('航次已经开始');
  const reason = locationReason(boat, run.port);
  if (reason) return reject(reason);
  run.phase = 'active';
  run.previousBoat = { x: boat.x, z: boat.z };
  return { ok: true };
}

export function stepOffshoreVoyage(run, dt, { boat, boost = false, paused = false, wallDt = dt } = {}) {
  if (!isVoyage(run) || run.phase !== 'active' || !validDt(dt) || !validBoat(boat)
    || !Number.isFinite(wallDt) || wallDt < 0 || wallDt > 60) return reject('航次推进输入无效');
  run.paused = Boolean(paused);
  if (run.paused) return { ok: true };
  run.time += dt;
  run.elapsed += wallDt;
  const distance = distanceTo(boat, run.previousBoat);
  const used = Math.min(run.fuel, distance * FUEL.rate * (boost ? FUEL.boostMultiplier : 1));
  run.distance += distance;
  run.fuelUsed += used;
  run.fuel = Math.max(0, run.fuel - used);
  run.previousBoat = { x: boat.x, z: boat.z };
  for (const pot of run.pots) {
    if (pot.state === 'carried' || pot.state === 'retrieved') continue;
    pot.deploySeconds = Math.min(SETTINGS.deploySeconds, pot.deploySeconds + dt);
    pot.soakSeconds += dt;
    if (pot.state === 'soaking' && pot.soakSeconds >= SETTINGS.soakSeconds - 1e-9) transition(run, pot, 'ready');
    if (pot.state === 'hauling') {
      if (locationReason(boat, pot)) {
        pot.haulSeconds = 0;
        transition(run, pot, 'ready');
      } else {
        pot.haulSeconds = Math.min(SETTINGS.haulSeconds, pot.haulSeconds + dt);
        if (pot.haulSeconds >= SETTINGS.haulSeconds - 1e-9) {
          pot.haulSeconds = SETTINGS.haulSeconds;
          pot.retrievedAt = run.time;
          transition(run, pot, 'retrieved');
        }
      }
    }
  }
  return { ok: true };
}

function deployReason(run, ground, boat) {
  const reason = activeReason(run);
  if (reason) return reason;
  if (!ground) return '未知渔场';
  const location = locationReason(boat, ground);
  if (location) return location;
  if (run.pots.some(pot => pot.groundId === ground.id)) return '该渔场已有蟹笼';
  if (!run.pots.some(pot => pot.state === 'carried')) return '没有可用蟹笼';
  return '';
}

export function deployOffshorePot(run, groundId, boat) {
  const ground = groundFor(groundId);
  const reason = deployReason(run, ground, boat);
  if (reason) return reject(reason);
  const pot = run.pots.find(item => item.state === 'carried');
  Object.assign(pot, { groundId, x: ground.x, z: ground.z, buoy: { x: ground.x, z: ground.z },
    deployedAt: run.time, catch: catchFor(run.seed, pot.potId, ground) });
  transition(run, pot, 'soaking');
  return { ok: true, potId: pot.potId };
}

function haulReason(run, pot, boat) {
  const reason = activeReason(run);
  if (reason) return reason;
  if (!pot) return '未知蟹笼';
  if (pot.state === 'carried') return '蟹笼尚未投放';
  const location = locationReason(boat, pot);
  if (location) return location;
  if (pot.state === 'soaking') return `尚未就绪，还需${Math.ceil(SETTINGS.soakSeconds - pot.soakSeconds)}秒`;
  if (pot.state === 'hauling') return '正在起笼，请保持低速并留在浮标附近';
  if (pot.state === 'retrieved') return '该蟹笼已经回收';
  return '';
}

export function haulOffshorePot(run, potId, boat) {
  const pot = isVoyage(run) ? potFor(run, potId) : null;
  const reason = haulReason(run, pot, boat);
  if (reason) return reject(reason);
  pot.haulSeconds = 0;
  transition(run, pot, 'hauling');
  return { ok: true, potId };
}

export function sortOffshorePot(run, potId) {
  const reason = activeReason(run);
  if (reason) return reject(reason);
  const pot = potFor(run, potId);
  if (!pot || pot.state !== 'retrieved') return reject('请先回收蟹笼');
  if (pot.sorted) return reject('该蟹笼已经分拣');
  pot.sorted = true;
  if (pot.catch === 'male') run.counts.male += 1;
  else if (pot.catch === 'empty') run.counts.empty += 1;
  else run.counts.released += 1;
  run.transitions.push({ time: run.time, potId, groundId: pot.groundId, from: 'unsorted', to: 'sorted', catch: pot.catch });
  return { ok: true, potId };
}

function deliverReason(run, boat) {
  const reason = activeReason(run);
  if (reason) return reason;
  const location = locationReason(boat, run.port);
  if (location) return location;
  const deployed = run.pots.filter(pot => pot.state !== 'carried');
  if (deployed.length === 0 && !run.netCatches?.length) return '请至少完成一项捕捞作业';
  if (deployed.some(pot => pot.state !== 'retrieved')) return '仍有蟹笼等待回收';
  if (deployed.some(pot => !pot.sorted)) return '请先完成活体分拣';
  return '';
}

export function recordOffshoreSeine(run, result) {
  if (!isActive(run) || result?.kind !== 'success' || !Number.isSafeInteger(result.setId) || result.setId < 1
    || !Number.isInteger(result.count) || result.count < 1 || result.count > 15
    || run.netCatches.some(item => item.setId === result.setId)) return reject('没有新的有效围网渔获');
  run.netCatches.push({ setId: result.setId, count: result.count, ground: result.ground, time: run.time });
  return { ok: true };
}

export function deliverOffshoreVoyage(run, boat) {
  const reason = deliverReason(run, boat);
  if (reason) return reject(reason);
  run.report = {
    seed: run.seed, time: run.time, elapsed: run.elapsed, distance: run.distance,
    fuelUsed: run.fuelUsed, fuelAdded: run.fuelAdded, fuelRemaining: run.fuel,
    deployedCount: run.pots.filter(pot => pot.state !== 'carried').length,
    netFish: (run.netCatches ?? []).reduce((sum, item) => sum + item.count, 0),
    ...run.counts, pots: offshoreSnapshot(run.pots), observations: offshoreSnapshot(run.observations),
    observedOffshore: run.observations.length > 0,
  };
  run.phase = 'completed';
  return { ok: true };
}

export function refuelOffshoreVoyage(run, boat) {
  const reason = activeReason(run) || locationReason(boat, run.port);
  if (reason) return reject(reason);
  if (run.fuel >= FUEL.initial) return reject('燃油已满');
  run.fuelAdded += FUEL.initial - run.fuel;
  run.fuel = FUEL.initial;
  return { ok: true };
}

export function offshoreInteraction(run, boat) {
  const inactive = activeReason(run);
  if (inactive || !validBoat(boat)) return { kind: null, label: '暂无交互', reason: inactive || '船只状态无效' };
  const unsorted = run.pots.find(pot => pot.state === 'retrieved' && !pot.sorted);
  if (unsorted) return { kind: 'sort', label: '确认活体分拣', reason: '', potId: unsorted.potId };
  const candidates = OFFSHORE_GROUNDS.map(ground => {
    const pot = run.pots.find(item => item.groundId === ground.id);
    if (pot && pot.state !== 'retrieved') return { kind: 'haul', label: '起笼', reason: haulReason(run, pot, boat), groundId: ground.id, potId: pot.potId, point: pot };
    return { kind: 'deploy', label: '投放蟹笼', reason: deployReason(run, ground, boat), groundId: ground.id, point: ground };
  });
  const delivery = deliverReason(run, boat);
  const canRefuel = delivery !== '' && run.fuel < FUEL.initial;
  candidates.push({ kind: canRefuel ? 'refuel' : 'deliver',
    label: canRefuel ? '港口加油' : '返港交付',
    reason: canRefuel ? locationReason(boat, run.port) : delivery, point: run.port });
  candidates.sort((a, b) => distanceTo(boat, a.point) - distanceTo(boat, b.point));
  const { point, ...interaction } = candidates[0];
  return interaction;
}

export function stepOffshoreObservation(run, dt, boat, schools = []) {
  if (!isActive(run) || !validDt(dt) || !validBoat(boat) || !Array.isArray(schools)) return [];
  const proxies = schools.filter(school => school && SCHOOL_PROXY[school.id] !== undefined)
    .map(school => ({ ...school, id: SCHOOL_PROXY[school.id] }));
  const events = stepObservation(run.observation, dt, { boat, schools: proxies });
  const mapped = events.map(event => ({ ...event, sourceSchoolId: Number(Object.keys(SCHOOL_PROXY).find(key => SCHOOL_PROXY[key] === event.schoolId)), time: run.time }));
  run.observations.push(...mapped);
  return mapped;
}

export function offshoreSnapshot(run) {
  return JSON.parse(JSON.stringify(run));
}

export function capOffshoreEmergencySpeed(run, boat) {
  if (!isActive(run) || run.fuel > 0 || !validBoat(boat)) return boat;
  boat.boostProgress = 0;
  const velocity = Number.isFinite(boat.vx) && Number.isFinite(boat.vz) ? Math.hypot(boat.vx, boat.vz) : 0;
  const speed = Math.max(Math.abs(boat.speed), velocity);
  if (speed > FUEL.emergencySpeed) {
    const factor = FUEL.emergencySpeed / speed;
    if (Number.isFinite(boat.vx)) boat.vx *= factor;
    if (Number.isFinite(boat.vz)) boat.vz *= factor;
    boat.speed = FUEL.emergencySpeed;
  }
  return boat;
}

export function offshoreEmergencyInput(run, sailing, boat, dt) {
  if (!isActive(run) || run.fuel > 0 || !validDt(dt) || !validBoat(boat)) return sailing;
  capOffshoreEmergencySpeed(run, boat);
  const limit = FUEL.emergencySpeed / 4.5;
  return { ...sailing, throttle: Math.max(-limit, Math.min(limit, Number.isFinite(sailing?.throttle) ? sailing.throttle : 0)), boost: false };
}
