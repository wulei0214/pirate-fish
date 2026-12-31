import { driveFor, HOUR_SECONDS, shiftGear, stepHelm } from './helm.js';
import { insideWorld, WORLD } from './world.js';
import { FISH, GIFTS, RULES as R, SUPPLIES, UPGRADES, WISHES, WISH_REWARD } from './rules-config.js';
import { seededValue, weatherFor } from './weather.js';

const home = WORLD.islands[0];
const islands = new Map(WORLD.islands.map(i => [i.id, i]));
const sites = new Map(WORLD.sites.map(s => [s.id, s]));
const species = Object.keys(FISH);
const finite = (n, min, max) => Number.isFinite(n) && n >= min && n <= max;
const isNatural = (n, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && finite(n, 0, max);
const round = n => Math.round(n * 100) / 100;
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const totalCatch = s => s.catch.reduce((sum, fish) => sum + fish.kg, 0);
const limit = s => UPGRADES.hold.values[s.upgrades.hold];
const payDown = (s, cents) => {
  const paid = Math.min(Math.round(s.debt * 100), cents);
  s.debt = round(s.debt - paid / 100);
  s.wallet = round(s.wallet + (cents - paid) / 100);
};
const expense = (s, cents) => {
  const fromCash = Math.min(Math.round(s.wallet * 100), cents);
  s.wallet = round(s.wallet - fromCash / 100);
  s.debt = round(s.debt + (cents - fromCash) / 100);
};
const lockedPrice = hour => (hour % 24 < 4 || hour % 24 >= 20 ? R.nightPrice : R.fishPrice);
const atRest = berth => ({ ...berth, gear: 0, sail: false, pilot: null, speed: 0, actualSpeed: 0 });

export function createVoyage(seed) {
  if (!isNatural(seed, 0xffffffff)) throw new RangeError('invalid seed');
  return {
    version: 2, seed, clock: R.start, wallet: R.startingCash, debt: 0, condition: 100,
    docked: 'home', boat: atRest(home.berth), trip: null, trips: 0, event: 0,
    stocks: Object.fromEntries(Object.keys(SUPPLIES).map(k => [k, 0])),
    health: Array(R.crewCount).fill(100), morale: 100, catch: [], friends: [], visited: ['home'], found: [],
    fishDays: {}, castCount: 0, rod: null, wish: { index: 0, taken: false }, upgrades: { hold: 0, hull: 0, light: 0, sail: 0 },
    homeTurn: null, lastReceipt: null, allLightsSeen: false,
  };
}

export function saveSnapshot(s) {
  // 竿只属于当前页面；落盘时已耗掉的饵保留，但读档不恢复拉力或再发鱼。
  return { ...s, rod: null };
}

function validateSaveShape(s) {
  return s?.version === 2 && s.rod === null && isNatural(s.seed, 0xffffffff) && finite(s.clock, 0, 1e8)
    && finite(s.wallet, 0, 1e9) && finite(s.debt, 0, 1e9) && finite(s.condition, 0, 100)
    && finite(s.morale, 0, 100) && isNatural(s.trips) && isNatural(s.castCount) && isNatural(s.event)
    && Array.isArray(s.health) && s.health.length === R.crewCount && s.health.every(h => finite(h, 0, 100))
    && Object.entries(SUPPLIES).every(([key, cfg]) => finite(s.stocks?.[key], 0, cfg.max))
    && Object.keys(UPGRADES).every(key => isNatural(s.upgrades?.[key], 2))
    && s.boat && insideWorld(s.boat) && finite(s.boat.x, -2000, 2000) && finite(s.boat.z, -2000, 2000)
    && finite(s.boat.heading, -Math.PI, Math.PI) && finite(s.boat.speed, -20, 20) && finite(s.boat.actualSpeed, 0, 30)
    && [-1, 0, 1, 2].includes(s.boat.gear) && typeof s.boat.sail === 'boolean'
    && (s.boat.pilot === null || finite(s.boat.pilot, -Math.PI, Math.PI))
    && (s.boat.contact === undefined || typeof s.boat.contact === 'boolean')
    && (s.boat.contactSeconds === undefined || finite(s.boat.contactSeconds, 0, 1e10))
    && (s.docked === null || islands.has(s.docked)) && (s.docked !== null || !!s.trip)
    && (s.trip === null || (isNatural(s.trip.id) && s.trip.id > 0 && s.trip.id === s.trips && finite(s.trip.start, 0, s.clock)))
    && (s.homeTurn === null || (isNatural(s.homeTurn.id) && s.homeTurn.id <= s.trips && typeof s.homeTurn.sold === 'boolean'))
    && (s.lastReceipt === null || (isNatural(s.lastReceipt.id) && s.lastReceipt.id <= s.event && typeof s.lastReceipt.kind === 'string'))
    && typeof s.allLightsSeen === 'boolean'
    && isNatural(s.wish?.index, WISHES.length) && typeof s.wish.taken === 'boolean'
    && Array.isArray(s.catch) && s.catch.length <= 21 && s.catch.every(f => f && f.kg === R.fishKg && Object.hasOwn(FISH, f.species)
      && [R.fishPrice, R.nightPrice].includes(f.price) && finite(f.age, 0, s.clock) && finite(f.at, 0, s.clock))
    && totalCatch(s) <= limit(s) && Array.isArray(s.friends) && s.friends.every(k => islands.has(k) && k !== 'home')
    && Array.isArray(s.visited) && s.visited.every(k => islands.has(k))
    && Array.isArray(s.found) && s.found.every(k => sites.has(k)) && s.fishDays && typeof s.fishDays === 'object' && !Array.isArray(s.fishDays)
    && Object.entries(s.fishDays).every(([k, v]) => sites.get(k)?.kind === 'fish' && v && isNatural(v.day) && isNatural(v.count, R.fishLimit));
}

export function validateVoyage(s) { return !!validateSaveShape(s); }
export const settlementQuote = (s, share = 1) => Math.round(s.catch.reduce((cents, fish) => cents
  + fish.price * (fish.age >= R.freshHours ? R.staleMultiplier : 1) * share, 0));
export const isSeaworthy = s => s.condition >= R.fitHull && s.health.every(h => h >= R.fitHealth);
export const currentWish = s => WISHES[s.wish.index] ?? null;
export function speciesAt(seed, id) {
  const i = WORLD.sites.indexOf(sites.get(id));
  return species[Math.floor(seededValue(seed, i, 7) * species.length)];
}
export function fishLeft(s, id) {
  const day = Math.floor(s.clock / 24), last = s.fishDays[id];
  return R.fishLimit - (last?.day === day ? last.count : 0);
}
export function castBlock(s, id) {
  if (s.boat.actualSpeed > R.fishingSpeed) return 'fish-speed';
  if (weatherFor(s).wave > R.fishingWave) return 'wave';
  if (fishLeft(s, id) <= 0) return 'fish-empty';
  if (totalCatch(s) + R.fishKg > limit(s)) return 'hold-full';
  return s.stocks.bait < 1 ? 'bait' : null;
}
export const canTreat = s => s.stocks.medicine >= 1 && s.health.some(h => h < R.fitHealth);
export function activityFor(s) {
  let dock = null, fish = null, find = null;
  if (!s.docked) {
    dock = WORLD.islands.find(i => distance(s.boat, i.berth) <= R.berthRange) ?? null;
    const nearest = WORLD.sites.filter(p => distance(s.boat, p) <= R.fishRange).sort((a, b) => distance(s.boat, a) - distance(s.boat, b));
    fish = nearest.find(p => p.kind === 'fish') ?? null;
    find = nearest.find(p => p.discovery && (!s.found.includes(p.id) || (!s.wish.taken && currentWish(s)?.kind === p.kind))) ?? null;
  }
  return { dock, fish, find };
}

function supplyQuote(s, key, fill, quantity = 1) {
  const cfg = Object.hasOwn(SUPPLIES, key) ? SUPPLIES[key] : null;
  if (!cfg || (s.docked !== 'home' && (s.docked !== 'coral' || !s.friends.includes('coral') || !['food', 'water'].includes(key)))) return null;
  if (!fill && (!Number.isSafeInteger(quantity) || quantity < 1)) return null;
  const units = Math.max(0, fill ? cfg.standard - s.stocks[key] : Math.min(quantity, cfg.max - s.stocks[key]));
  return { key, units, cost: Math.round(units * cfg.cents) };
}
export const quoteSupplyPurchase = (s, key, quantity = 1) => supplyQuote(s, key, false, quantity);
export function standardQuote(s) {
  return Object.keys(SUPPLIES).map(k => supplyQuote(s, k, true)).filter(q => q && q.units > 0).reduce((sum, q) => sum + q.cost, 0);
}

function receipt(s, kind, extra = {}) {
  s.event++;
  s.lastReceipt = { id: s.event, kind, ...extra };
}

function rescue(s, cause) {
  const cents = settlementQuote(s, R.rescueShare);
  expense(s, R.rescueCents);
  payDown(s, cents);
  s.docked = 'home'; s.boat = atRest(home.berth); s.rod = null; s.catch = [];
  s.homeTurn = { id: s.trips, sold: true }; s.trip = null;
  receipt(s, 'rescue', { cents, cause });
}

export function act(s, action) {
  const reject = code => ({ ok: false, code, state: s });
  const a = action?.type, dock = s.docked;
  if (['gear', 'sail', 'pilot'].includes(a)) {
    if (dock) return reject('docked');
    if (a === 'gear' && ![-1, 0, 1].includes(action.direction)) return reject('invalid');
    const boat = { ...s.boat };
    if (a === 'gear') boat.gear = action.direction ? shiftGear(boat.gear, action.direction) : 0;
    if (a === 'sail') boat.sail = !boat.sail;
    if (a === 'pilot') boat.pilot = boat.pilot == null ? boat.heading : null;
    return { ok: true, save: false, state: { ...s, boat } };
  }
  const n = structuredClone(s);
  switch (a) {
    case 'stock-standard': case 'buy': {
      const quotes = (a === 'buy' ? [quoteSupplyPurchase(s, action.key, action.quantity)] : Object.keys(SUPPLIES).map(k => supplyQuote(s, k, true))).filter(q => q?.units > 0);
      if (!quotes.length) return reject('no-supply');
      const cost = quotes.reduce((sum, q) => sum + q.cost, 0);
      if (cost > Math.round(s.wallet * 100)) return reject('funds');
      for (const q of quotes) n.stocks[q.key] += q.units;
      expense(n, cost);
      receipt(n, 'buy', { cents: cost });
      break;
    }
    case 'relief': {
      if (dock !== 'home') return reject('not-home');
      let cents = 0;
      for (const [key, cfg] of Object.entries(SUPPLIES)) {
        const units = Math.max(0, cfg.minimum - s.stocks[key]);
        cents += Math.round(units * cfg.cents); n.stocks[key] += units;
      }
      cents += Math.round(Math.max(0, R.fitHull - s.condition) * R.repairCents);
      n.condition = Math.max(R.fitHull, s.condition);
      n.health = s.health.map(h => {
        const doses = Math.max(0, Math.ceil((R.fitHealth - h) / R.medicineEffect));
        cents += doses * SUPPLIES.medicine.cents;
        return Math.min(100, h + doses * R.medicineEffect);
      });
      if (!cents) return reject('unneeded');
      if (s.wallet >= cents / 100 && s.debt === 0 && isSeaworthy(s)) return reject('use-shop');
      expense(n, cents);
      receipt(n, 'relief', { cents });
      break;
    }
    case 'treat': {
      const who = s.health.indexOf(Math.min(...s.health));
      if (!canTreat(s)) return reject('no-treatment');
      n.stocks.medicine--;
      n.health[who] = Math.min(100, s.health[who] + R.medicineEffect);
      receipt(n, 'treat', { crew: who });
      break;
    }
    case 'repair': {
      if (dock !== 'home' || s.condition >= 100) return reject('unneeded');
      const cents = Math.round((100 - s.condition) * R.repairCents);
      if (s.wallet < cents / 100) return reject('funds');
      expense(n, cents); n.condition = 100; receipt(n, 'repair', { cents });
      break;
    }
    case 'depart': {
      if (!dock) return reject('not-docked');
      if (!isSeaworthy(s)) return reject('unfit');
      if (dock === 'home' && s.homeTurn) return reject('rest-first');
      n.boat = atRest(islands.get(dock).berth);
      if (dock === 'home') { n.trips++; n.trip = { id: n.trips, start: n.clock }; }
      n.docked = null;
      receipt(n, 'depart');
      break;
    }
    case 'dock': {
      const at = islands.get(action.island);
      if (dock || !at || distance(s.boat, at.berth) > R.berthRange) return reject('not-near');
      if (s.boat.actualSpeed > R.dockingSpeed) return reject('dock-speed');
      n.docked = at.id; n.boat = atRest(at.berth); n.rod = null;
      if (!n.visited.includes(at.id)) n.visited.push(at.id);
      if (at.id === 'home') { n.homeTurn = { id: n.trips, sold: false }; n.trip = null; }
      receipt(n, 'dock', { at: at.id });
      break;
    }
    case 'cast': {
      const at = sites.get(action.site);
      if (dock || s.rod || at?.kind !== 'fish' || distance(s.boat, at) > R.fishRange) return reject('not-near');
      const reason = castBlock(s, at.id);
      if (reason) return reject(reason);
      n.stocks.bait--;
      n.rod = { stage: 'waiting', site: at.id, species: speciesAt(s.seed, at.id), wait: 3 + 5 * seededValue(s.seed, s.castCount, 9),
        time: 0, tension: 0, danger: 0, reel: 0 };
      n.castCount++;
      break;
    }
    case 'befriend': {
      const gift = GIFTS[dock];
      if (!gift || s.friends.includes(dock)) return reject('already-friends');
      if (totalCatch(s) < gift.kg || Object.entries(gift).some(([key, qty]) => key !== 'kg' && s.stocks[key] < qty)) return reject('gift-short');
      n.catch = n.catch.slice(gift.kg / R.fishKg);
      for (const [key, qty] of Object.entries(gift)) if (key !== 'kg') n.stocks[key] -= qty;
      n.friends.push(dock); receipt(n, 'befriend', { at: dock });
      break;
    }
    case 'take-wish': {
      if (s.wish.taken || !dock || currentWish(s)?.at !== dock) return reject('no-wish-here');
      if (dock === 'coral' && !s.friends.includes('coral')) return reject('wish-needs-friend');
      n.wish.taken = true; receipt(n, 'take-wish', { wish: s.wish.index });
      break;
    }
    case 'discover': {
      const p = sites.get(action.site);
      if (dock || !p?.discovery || distance(s.boat, p) > R.fishRange) return reject('not-near');
      if (!s.wish.taken && currentWish(s)?.kind === p.kind) n.wish.taken = true;
      if (!n.found.includes(p.id)) {
        n.found.push(p.id);
        if (p.kind === 'wreck' || p.kind === 'float') n.wallet = round(n.wallet + (p.kind === 'wreck' ? 12 : 5));
      }
      if (n.wish.taken === s.wish.taken && n.found.length === s.found.length) return reject('already-found');
      receipt(n, 'discover', { site: p.id });
      break;
    }
    case 'sell': {
      if (dock !== 'home' || (s.catch.length === 0 && s.homeTurn?.sold !== false)) return reject('nothing-to-sell');
      const cents = settlementQuote(s);
      payDown(n, cents); n.catch = [];
      if (n.homeTurn) n.homeTurn.sold = true;
      receipt(n, 'sell', { cents });
      break;
    }
    case 'gift': {
      if (dock !== 'home' || s.homeTurn?.sold !== true || !s.wish.taken || !currentWish(s)) return reject('gift-not-ready');
      n.wallet = round(s.wallet + WISH_REWARD);
      n.wish = { index: s.wish.index + 1, taken: false };
      receipt(n, 'gift', { cents: WISH_REWARD * 100, wish: s.wish.index });
      break;
    }
    case 'sleep': {
      if (dock !== 'home' || s.homeTurn?.sold !== true || s.wish.taken) return reject('sleep-not-ready');
      n.clock = (Math.floor(s.clock / 24) + 1) * 24 + R.start;
      n.homeTurn = null;
      receipt(n, 'sleep');
      break;
    }
    case 'upgrade': {
      const item = UPGRADES[action.key];
      if (!item || dock !== item.at || !s.friends.includes(dock) || s.upgrades[action.key] >= 2) return reject('no-upgrade');
      const cost = item.prices[s.upgrades[action.key]];
      if (s.wallet < cost) return reject('funds');
      expense(n, cost * 100); n.upgrades[action.key]++; receipt(n, 'upgrade', { key: action.key });
      break;
    }
    case 'rescue': {
      if (!s.trip || dock === 'home') return reject('not-at-sea');
      rescue(n, 'request'); break;
    }
    default: return reject('unknown-action');
  }
  return { ok: true, save: true, state: n };
}

function advanceRod(s, dt, pull, wave) {
  if (!s.rod) return;
  if (wave > R.fishingWave) {
    s.stocks = { ...s.stocks, bait: Math.min(SUPPLIES.bait.max, s.stocks.bait + 1) };
    s.rod = null; receipt(s, 'wave-refund'); return;
  }
  const rod = { ...s.rod };
  s.rod = rod;
  rod.time += dt;
  if (rod.stage === 'waiting') {
    if (rod.time >= rod.wait) { rod.stage = 'hooked'; rod.time = 0; rod.tension = .18; }
    return;
  }
  const fish = FISH[rod.species];
  const swell = (Math.sin(rod.time * Math.PI * 2 / fish.period) + 1) / 2;
  rod.tension = Math.min(1, Math.max(0, rod.tension + (pull ? fish.rise + fish.surge * swell ** 5 : -fish.fall) * dt));
  rod.danger = pull && rod.tension >= fish.danger ? rod.danger + dt : 0;
  if (rod.danger >= .8) { s.rod = null; receipt(s, 'line-break'); return; }
  if (pull && rod.tension < fish.danger) rod.reel += dt * (rod.tension < fish.low ? .85 : 1);
  if (rod.reel >= fish.reelSeconds) {
    s.rod = null;
    if (totalCatch(s) + R.fishKg > limit(s) || fishLeft(s, rod.site) === 0) return;
    const day = Math.floor(s.clock / 24);
    s.fishDays = { ...s.fishDays, [rod.site]: { day, count: R.fishLimit - fishLeft(s, rod.site) + 1 } };
    s.catch = [...s.catch, { kg: R.fishKg, species: rod.species, price: lockedPrice(s.clock), at: s.clock, age: 0 }];
    receipt(s, 'catch', { species: rod.species });
  }
}

export function stepVoyage(s, input = {}, dt) {
  if (!(dt > 0) || !Number.isFinite(dt) || (!s.trip && !s.catch.length)) return s;
  const elapsed = dt / HOUR_SECONDS;
  const n = { ...s, clock: s.clock + elapsed, stocks: { ...s.stocks } };
  const env = weatherFor(s);
  if (s.trip) {
    const food = R.foodPerCrew * R.crewCount * elapsed, water = R.waterPerCrew * R.crewCount * elapsed;
    const shortage = 1 - Math.min(1, s.stocks.food / food, s.stocks.water / water);
    n.stocks.food = Math.max(0, s.stocks.food - food);
    n.stocks.water = Math.max(0, s.stocks.water - water);
    if (shortage > 0) {
      n.health = s.health.map(h => Math.max(0, h - R.healthLoss * shortage * elapsed));
      n.morale = Math.max(0, s.morale - R.moraleLoss * shortage * elapsed);
    }
  }
  if (s.catch.length) {
    const use = R.iceUse * totalCatch(s) * elapsed, kept = Math.min(1, n.stocks.ice / use);
    n.stocks.ice = Math.max(0, n.stocks.ice - use);
    n.catch = s.catch.map(f => ({ ...f, age: f.age + elapsed * (kept * R.iceAging + 1 - kept) }));
  }
  if (!s.docked) {
    const { fuel, condition, holdKg, cargoKg, sailBonus, damageFactor, ...boat } = stepHelm({ ...s.boat,
      fuel: s.stocks.fuel, condition: s.condition, holdKg: limit(s), cargoKg: totalCatch(s),
      sailBonus: UPGRADES.sail.values[s.upgrades.sail], damageFactor: UPGRADES.hull.values[s.upgrades.hull],
    }, input, env, dt);
    n.boat = boat; n.stocks.fuel = fuel;
    const stormDamage = env.storm && boat.sail ? R.stormSailDamage * elapsed * damageFactor * (env.sheltered ? R.shelterFactor : 1) : 0;
    n.condition = Math.max(0, condition - stormDamage);
    advanceRod(n, dt, !!input.pull, weatherFor(n).wave);
    // 进入可抛竿范围即记入原有鱼点日表；不消耗名额，也不计作一次发现物奖励。
    const spot = WORLD.sites.find(p => p.kind === 'fish' && !n.fishDays[p.id] && distance(boat, p) <= R.fishRange);
    if (spot) n.fishDays = { ...n.fishDays, [spot.id]: { day: Math.floor(n.clock / 24), count: 0 } };
    if (boat.pilotReleased) receipt(n, 'pilot-released', { cause: input.rudder ? 'rudder' : 'obstacle', hit: boat.hit });
    else if (boat.hit) receipt(n, 'collision');
  }
  if (n.trip && n.clock - n.trip.start >= R.tripLimit - 1e-9) rescue(n, 'timeout');
  else if (n.trip && n.condition <= 0) rescue(n, 'hull');
  return n;
}

export function routeFuel(s, id) {
  const target = islands.get(id);
  if (!target || !(s.visited.includes(id) || s.friends.includes(id))) return null;
  const { speed, fuelRate } = driveFor({ heading: 0, gear: 2, sail: false, fuel: 1 });
  return 2 * distance(home, target) / speed / HOUR_SECONDS * fuelRate;
}
