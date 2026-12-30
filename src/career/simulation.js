import { CONFIG, GROUNDS, PORTS, REGIONS, ROLES, SPECIES, SUPPLIES, validateConfig } from './config.js';

const clamp = (n, low = 0, high = 100) => Math.min(high, Math.max(low, n));
const mean = values => values.reduce((a, b) => a + b, 0) / values.length;
const money = n => Math.round(n * 100) / 100;
const modes = ['engine', 'sail', 'hybrid'];
const gearRules = {
  rod: { stage: 'waiting', hours: 'rodHours', bait: 'rodBait', kg: 'rodKg', species: 'fish' },
  seine: { stage: 'preview', hours: 'seineHours', bait: 'seineBait', kg: 'seineKg', species: 'fish' },
  pot: { stage: 'soaking', hours: 'potHours', bait: 'potBait', kg: 'potKg', species: 'crab' },
};
const yes = extra => ({ ok: true, ...extra });
const no = reason => ({ ok: false, reason });

// 独立随机流按种子、航次、事件域和序号取值。捕鱼动作不改变后续天气。
function roll(state, lane, index, voyage = 0) {
  let value = (state.seed ^ Math.imul(voyage, 0x9e3779b9) ^ Math.imul(index + 1, 0x85ebca6b) ^ lane) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);
  return ((value ^ (value >>> 16)) >>> 0) / 2 ** 32;
}

function forecast(state, cycle) {
  const c = state.config;
  const chance = roll(state, 11, cycle);
  // 预报按更暴露的海区发出，进入两区均保留已发布的预告时点。
  const storm = c.stormChance + c.oceanStorm;
  return { hour: state.clock + c.forecastLead + Math.floor(roll(state, 23, cycle) * (c.seasonShift + 1)),
    weather: chance < storm ? 'storm' : chance < storm + c.rainChance ? 'rain' : 'fair' };
}

export function createCareer({ seed = 1, config = CONFIG, sensitivity = false } = {}) {
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) throw new RangeError('种子须为 32 位无符号整数');
  validateConfig(config, { strictStep: !sensitivity });
  const state = { seed, config: Object.freeze({ ...config }), phase: 'port', port: 'home', clock: config.startHour,
    wallet: config.startingCash, condition: config.initialCondition, upgraded: false, trip: null, ledger: [],
    climate: { weather: 'fair', cycle: 0, forecast: null, nextForecast: config.startHour + config.weatherPeriod },
    crew: ROLES.map((role, i) => ({ id: `crew-${i + 1}`, role, satiety: config.initialSatiety, fatigue: config.initialFatigue,
      health: config.initialHealth, morale: config.initialMorale, wet: config.initialWet,
      temperature: config.normalTemperature, sick: false })) };
  state.climate.forecast = forecast(state, 0);
  return state;
}

function advanceClock(state) {
  state.clock += 1;
  const climate = state.climate;
  if (state.clock === climate.nextForecast) {
    climate.cycle += 1;
    climate.forecast = forecast(state, climate.cycle);
    climate.nextForecast += state.config.weatherPeriod;
  }
  if (state.clock !== climate.forecast.hour) return false;
  climate.weather = climate.forecast.weather;
  return true;
}

function depart(state, order = {}) {
  if (!order || typeof order !== 'object' || Array.isArray(order) || Object.keys(order).some(key => !SUPPLIES.includes(key))) return no('invalid-supplies');
  const c = state.config;
  const stocks = Object.fromEntries(SUPPLIES.map(key => [key, Object.hasOwn(order, key) ? order[key] : c[key]]));
  if (SUPPLIES.some(key => !Number.isFinite(stocks[key]) || stocks[key] < 0 || stocks[key] > c[key] * c.stockLimit)) return no('invalid-supplies');
  const supplies = money(SUPPLIES.reduce((cost, key) => cost + stocks[key] * c[`${key}Price`], 0));
  if (state.wallet < supplies) return no('funds');
  if (state.condition <= 0 || state.crew.some(person => person.health <= c.boardingHealth)) return no('unfit');
  state.wallet = money(state.wallet - supplies);
  state.trip = { id: state.ledger.length + 1, region: state.port, from: state.port, start: state.clock,
    weather: state.climate.weather, cycle: state.climate.cycle, stocks, forecast: { ...state.climate.forecast }, catch: [], gear: null, transit: null, warnings: [],
    distance: 0, operations: 0, areaKg: { home: 0, ocean: 0 }, supplies,
    minHealth: Math.min(...state.crew.map(p => p.health)), events: [] };
  state.phase = 'sailing';
  return yes();
}

function conditions(state) {
  const { config: c, trip: t } = state;
  const dayHour = state.clock % 24;
  const night = dayHour < c.dawnHour || dayHour >= c.duskHour;
  return { wave: c[`${t.weather}Wave`], wind: c[`${t.weather}Wind`], visibility: c[`${t.weather}Visibility`],
    temperature: c[`${t.weather}Temp`] - (night ? c.nightCold : 0), night };
}

function updateCrew(state, duty, env) {
  const { config: c, trip: t } = state;
  const team = duty === 'work' ? c.workCrew : c.watchCrew;
  const active = state.crew.map((_, i) => (i + state.clock) % ROLES.length < team);
  const demands = active.map(on => !on ? c.restDemand : duty === 'work' ? c.workDemand : 1);
  const food = demands.reduce((a, b) => a + b, 0) * c.foodRate;
  const water = demands.reduce((a, b) => a + b, 0) * c.waterRate;
  const intake = Math.min(1, t.stocks.food / food, t.stocks.water / water);
  t.stocks.food = Math.max(0, t.stocks.food - food);
  t.stocks.water = Math.max(0, t.stocks.water - water);
  for (const [i, p] of state.crew.entries()) {
    const exposed = active[i] && duty !== 'rest';
    const wetGain = exposed && t.weather !== 'fair' ? t.weather === 'storm' ? c.wetStorm : c.wetRain : -c.dryRate;
    p.wet = clamp(p.wet + wetGain);
    p.temperature = c.normalTemperature - c.coldWet * p.wet - (exposed ? Math.max(0, c.fairTemp - env.temperature) * c.exposure : 0);
    p.satiety = clamp(p.satiety + (intake - 1) * c.hungerDrop);
    p.fatigue = clamp(p.fatigue + (exposed ? duty === 'work' ? c.fatigueWork : c.fatigueWatch : -c.fatigueRest));
    p.health = clamp(p.health - Math.max(0, c.safeTemperature - p.temperature) * c.coldDamage - (1 - intake) * c.hungerDamage);
    p.morale = clamp(p.morale + (exposed && (t.weather === 'storm' || intake < 1) ? -c.moraleStress : c.moraleRecovery));
    if (p.health < c.sicknessHealth && !p.sick) {
      p.sick = true;
      t.events.push({ type: 'sick', crewId: p.id, hour: state.clock });
    }
  }
  t.minHealth = Math.min(t.minHealth, ...state.crew.map(p => p.health));
}

function efficiency(state, gear) {
  const { config: c, crew, trip } = state;
  const leads = gear === 'rod' ? ['captain'] : ['mate', 'sailor'];
  return mean(crew.map(p => c.baseSkill * (leads.includes(p.role) ? c.roleSkill : 1) * p.health / 100 * (1 - c.fatigueImpact * p.fatigue / 100)
    * (c.moraleFloor + (1 - c.moraleFloor) * p.morale / 100)
    * (c.hungerFloor + (1 - c.hungerFloor) * p.satiety / 100))) * (trip.weather === 'fair' ? 1 : c.weatherWork);
}

function sailHour(state, mode, env, duty) {
  const { config: c, trip: t } = state;
  const load = t.catch.reduce((a, fish) => a + fish.kg, 0) / c.holdKg;
  const direction = t.transit.to === 'ocean' ? 1 : -1;
  const flow = (2 * roll(state, 31, t.cycle) - 1) * direction;
  const sail = clamp(env.wind / c.fairWind * (1 + flow) / 2, c.windFloor, c.windLimit);
  const propulsion = mode === 'engine' ? c.engineSpeed : mode === 'sail' ? c.sailSpeed * sail
    : c.hybridSpeed * (1 - c.hybridSail + c.hybridSail * sail);
  const sea = t.weather === 'storm' ? c.stormSpeed : t.weather === 'rain' ? c.rainSpeed : 1;
  const watchSpeed = duty === 'rest' ? c.restSpeed : 1;
  const speed = Math.max(c.minSpeed, propulsion * sea * watchSpeed * (1 - c.loadPenalty * load)
    * (1 - c.conditionSpeed * (1 - state.condition / 100)) + c.current * flow);
  const distance = Math.min(speed, t.transit.remaining);
  const rate = mode === 'engine' ? c.engineRate : mode === 'hybrid' ? c.hybridRate : 0;
  const fuel = rate * c.rates * (1 + c.fuelLoad * load) * (t.weather === 'storm' ? 1 + c.stormFuel : 1)
    * (state.upgraded ? 1 - c.upgradeFuel : 1) * distance / speed;
  if (t.stocks.fuel + Number.EPSILON < fuel) return rescue(state, 'fuel');
  t.stocks.fuel = Math.max(0, t.stocks.fuel - fuel);
  t.distance += distance;
  t.transit.remaining -= distance;
  state.condition = clamp(state.condition - c.equipWear - (t.weather === 'storm' ? c.stormWear : 0));
  if (state.condition <= 0) return rescue(state, 'hull');
  if (t.transit.remaining <= 0) {
    t.region = t.transit.to;
    t.transit = null;
  }
  return yes();
}

function rescue(state, reason) {
  const { config: c, trip: t } = state;
  t.catch = t.catch.map(fish => ({ ...fish, kg: fish.kg * c.rescueRetention }));
  t.lossReason = reason;
  t.events.push({ type: 'rescue', reason, hour: state.clock, lostGear: t.gear?.type ?? null });
  t.region = t.from;
  t.transit = t.gear = null;
  state.phase = 'arrived';
  return yes({ reason });
}

function tick(state, cmd) {
  const { config: c, trip: t } = state;
  const duty = cmd.duty ?? 'watch';
  const mode = cmd.mode ?? t.transit?.mode ?? 'hybrid';
  if (!['rest', 'watch', 'work'].includes(duty) || !modes.includes(mode)) return no('invalid-tick');
  const changed = advanceClock(state);
  const climate = state.climate;
  t.cycle = climate.cycle;
  t.forecast = { ...climate.forecast };
  t.weather = climate.weather;
  if (changed) {
    t.events.push({ type: 'weather', weather: t.weather, hour: state.clock });
  }
  if (t.weather !== 'fair' && t.warnings.at(-1)?.weather !== t.weather) t.warnings.push({ weather: t.weather, hour: state.clock });
  const env = conditions(state);
  updateCrew(state, duty, env);
  const mass = t.catch.reduce((sum, fish) => sum + fish.kg, 0);
  const iceNeed = mass * c.iceUse;
  const iced = iceNeed > 0 ? Math.min(1, t.stocks.ice / iceNeed) : 0;
  t.stocks.ice = Math.max(0, t.stocks.ice - iceNeed);
  for (const fish of t.catch) fish.age += 1 - iced * (1 - c.iceAging);
  const work = t.gear;
  if (work && (work.type === 'pot' || duty === 'work' && env.wave <= c.noWorkWave)) {
    work.hours += 1;
    if (work.type === 'rod' && work.stage === 'waiting' && work.hours >= c.rodHours) work.stage = 'hooked';
    if (work.type === 'pot' && work.stage === 'soaking' && work.hours >= c.potHours) work.stage = 'ready';
  }
  if (state.crew.some(person => person.health <= c.boardingHealth)) return rescue(state, 'crew');
  if (state.clock - t.start >= c.maxHours) return rescue(state, 'overdue');
  return t.transit ? sailHour(state, mode, env, duty) : yes();
}

function begin(state, gear, ground, anchor) {
  const { config: c, trip: t } = state;
  if (!Object.hasOwn(gearRules, gear) || t.gear || t.transit) return no('gear-unavailable');
  if (anchor !== undefined && (!Number.isFinite(anchor?.x) || !Number.isFinite(anchor?.z))) return no('invalid-work');
  const region = REGIONS[t.region];
  ground ??= region.defaultGround;
  if (!region.grounds.includes(ground)) return no('wrong-ground');
  if (!region.gear.includes(gear)) return no('gear-restricted');
  const rule = gearRules[gear];
  if (conditions(state).wave > c.noWorkWave) return no('rough-sea');
  if (t.stocks.bait < c[rule.bait]) return no('bait');
  if (t.areaKg[t.region] >= c.areaLimit || t.catch.reduce((a, item) => a + item.kg, 0) >= c.holdKg) return no('capacity');
  t.stocks.bait -= c[rule.bait];
  t.gear = { type: gear, stage: rule.stage, hours: 0, quality: 1, index: t.operations++, region: t.region, ground };
  if (anchor) t.gear.anchor = { x: anchor.x, z: anchor.z };
  return yes();
}

function landCatch(state, quality) {
  const { config: c, trip: t } = state;
  const gear = t.gear;
  const rule = gearRules[gear.type];
  const skill = efficiency(state, gear.type);
  const chance = roll(state, 59, gear.index, t.id);
  const factor = c.minSkillYield + (1 - c.minSkillYield) * skill;
  const limit = Math.min(c.holdKg - t.catch.reduce((a, item) => a + item.kg, 0), c.areaLimit - t.areaKg[t.region]);
  const missChance = gear.type === 'pot' ? c.smallCatch : gear.type === 'rod' ? c.rodEscape * (2 - skill - quality) : 0;
  const eligible = quality >= c.qualityCutoff && chance >= missChance;
  const yieldKg = c[rule.kg] * c[GROUNDS[gear.ground]] * (t.region === 'ocean' ? c.oceanYield : 1) * factor * quality;
  const kg = eligible && (gear.type !== 'rod' || limit >= yieldKg) ? Math.max(0, Math.min(yieldKg, limit)) : 0;
  t.gear = null;
  if (kg <= 0) return yes({ caught: 0, reason: eligible ? 'capacity' : 'escaped-or-released' });
  t.catch.push({ species: rule.species, kg, age: 0, quality, source: gear.type, ground: gear.ground });
  t.areaKg[t.region] += kg;
  return yes({ caught: kg });
}

function work(state, action, quality = 1) {
  const { config: c, trip: t } = state;
  const gear = t.gear;
  if (!gear || t.transit || !Number.isFinite(quality) || quality < 0 || quality > 1) return no('invalid-work');
  if (gear.region !== t.region) return no('wrong-ground');
  if (conditions(state).wave > c.noWorkWave && action !== 'sort') return no('rough-sea');
  const stage = gear.stage;
  if (stage === 'preview' && action === 'circle') { gear.stage = 'setting'; gear.hours = 0; gear.quality = quality; return yes(); }
  if (stage === 'setting' && action === 'close' && gear.hours >= c.seineHours) { gear.stage = 'closed'; gear.quality = Math.min(quality, gear.quality); return yes(); }
  if (stage === 'ready' && action === 'haul') { gear.stage = 'sorting'; gear.quality = quality; return yes(); }
  if ((stage === 'hooked' && action === 'reel') || (stage === 'closed' && action === 'haul') || (stage === 'sorting' && action === 'sort')) return landCatch(state, Math.min(gear.quality, quality));
  return no('wrong-gear-stage');
}

function settle(state, command) {
  const saved = state.ledger.find(receipt => receipt.id === command.id);
  if (saved) return yes({ receipt: structuredClone(saved) });
  const { config: c, trip: t } = state;
  if (state.phase !== 'arrived' || t.id !== command.id) return no('not-arrived');
  if (command.upgrade && state.upgraded) return no('already-upgraded');
  const port = PORTS[REGIONS[t.region].port];
  let orderLeft = c[port.fishOrder] ?? 0;
  const sale = t.catch.map(fish => {
    const freshness = clamp(1 - fish.age / c.freshHours, c.freshFloor, 1);
    const order = fish.species === 'fish' ? Math.min(orderLeft, fish.kg) : 0;
    orderLeft -= order;
    const market = fish.species === 'crab' ? (c[port.crabDemand] ?? 1) : 1;
    const revenue = money(c[SPECIES[fish.species].price] * freshness * fish.quality * (fish.kg * market + order * (c.oceanMarketFish - 1)));
    return { ...fish, freshness, order, revenue };
  });
  const revenue = money(sale.reduce((sum, batch) => sum + batch.revenue, 0));
  const hours = state.clock - t.start;
  const expenses = { supplies: t.supplies, wages: money(hours * ROLES.length * c.wage),
    repair: command.repair ? money((100 - state.condition) * c.repairPrice) : 0,
    treatment: money(c.portCarePrice + state.crew.reduce((sum, person) => sum + Math.min(c.portRecovery, 100 - person.health), 0) * c.hospitalPrice),
    rescue: t.lossReason ? c.rescueFee : 0, upgrade: command.upgrade ? c.upgradePrice : 0 };
  const net = money(revenue - Object.values(expenses).reduce((a, b) => a + b, 0));
  const balance = money(state.wallet + net + expenses.supplies);
  if (command.upgrade && balance < 0) return no('funds');
  const receipt = { id: t.id, revenue, net, expenses, lossReason: t.lossReason ?? null, hours, port: t.region,
    caught: sale.length, soldKg: sale.reduce((n, item) => n + item.kg, 0), minHealth: t.minHealth, distance: t.distance, sale,
    suppliesLeft: { ...t.stocks }, events: structuredClone(t.events) };
  state.ledger.push(receipt);
  state.wallet = balance;
  state.port = t.region;
  if (command.repair) state.condition = 100;
  state.upgraded ||= Boolean(command.upgrade);
  for (const person of state.crew) {
    person.health = clamp(person.health + c.portRecovery);
    person.sick = person.health < c.sicknessHealth;
    person.fatigue = Math.max(0, person.fatigue - c.portRecovery);
    person.wet = 0;
    person.temperature = c.normalTemperature;
    person.satiety = clamp(person.satiety + c.portRecovery);
    person.morale = clamp(person.morale + c.portRecovery);
  }
  state.phase = 'port';
  state.trip = null;
  for (let i = 0; i < c.portHours; i++) advanceClock(state);
  return yes({ receipt: structuredClone(receipt) });
}

export function dispatch(state, cmd) {
  if (!cmd || typeof cmd.type !== 'string') return no('invalid-command');
  if (cmd.type === 'settle') return settle(state, cmd);
  if (state.phase === 'port') {
    if (cmd.type === 'depart') return depart(state, cmd.stocks);
    if (cmd.type !== 'service') return no('in-port');
    const c = state.config;
    const price = money((100 - state.condition) * c.repairPrice
      + state.crew.reduce((sum, p) => sum + 100 - p.health, 0) * c.hospitalPrice);
    if (price <= 0) return no('service-unneeded');
    if (state.wallet < price) return no('funds');
    state.wallet = money(state.wallet - price);
    state.condition = 100;
    for (const person of state.crew) { person.health = 100; person.sick = false; }
    for (let i = 0; i < c.portHours; i++) advanceClock(state);
    return yes({ cost: price });
  }
  if (state.phase !== 'sailing') return no('arrived');
  const { config: c, trip: t } = state;
  switch (cmd.type) {
    case 'tick': return tick(state, cmd);
    case 'begin': return begin(state, cmd.gear, cmd.ground, cmd.anchor);
    case 'work': return work(state, cmd.action, cmd.quality);
    case 'cancel':
      if (!t.gear) return no('no-gear');
      t.gear = null;
      return yes();
    case 'sail':
      if (cmd.to !== REGIONS[t.region].next || t.transit || (t.gear && t.gear.type !== 'pot') || !modes.includes(cmd.mode)) return no('invalid-route');
      t.transit = { to: cmd.to, remaining: c.legDistance, mode: cmd.mode };
      return yes();
    case 'dock':
      if (t.transit || t.gear || state.clock === t.start) return no('not-ready-to-dock');
      state.phase = 'arrived';
      return yes();
    case 'treat': {
      const person = state.crew.find(crew => crew.id === cmd.crewId);
      if (!person || person.health >= 100 || t.stocks.medicine < c.medicineDose) return no('treatment-unavailable');
      t.stocks.medicine -= c.medicineDose;
      person.health = clamp(person.health + c.treatment);
      person.sick = person.health < c.sicknessHealth;
      t.events.push({ type: 'treated', crewId: person.id, hour: state.clock });
      return yes();
    }
    case 'maintain': {
      const gain = Math.min(c.maintenance, 100 - state.condition);
      const cost = gain * c.repairMaterialCost;
      if (gain <= 0 || t.stocks.parts < cost) return no('maintenance-unavailable');
      state.condition += gain;
      t.stocks.parts -= cost;
      return yes();
    }
    default: return no('unknown-command');
  }
}
