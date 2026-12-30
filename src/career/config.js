// 远洋生涯配置总表：按领域拆分在 ./config/，这里保留统一 barrel 导出与跨表校验。
import { CREW_ROWS } from './config/crew.js';
import { ECONOMY_ROWS } from './config/economy.js';
import { GEAR_ROWS } from './config/gear.js';
import { GROUND_ROWS } from './config/grounds.js';
import { INITIAL_ROWS } from './config/initial.js';
import { NAVIGATION_ROWS } from './config/navigation.js';
import { REGION_ROWS } from './config/regions.js';
import { SHIP_ROWS } from './config/ship.js';
import { SPECIES_ROWS } from './config/species.js';
import { SUPPLY_ROWS } from './config/supplies.js';
import { UPGRADE_ROWS } from './config/upgrade.js';
import { WEATHER_ROWS } from './config/weather.js';

export const CONFIG_DOMAINS = Object.freeze({
  regions: REGION_ROWS,
  supplies: SUPPLY_ROWS,
  economy: ECONOMY_ROWS,
  upgrade: UPGRADE_ROWS,
  ship: SHIP_ROWS,
  weather: WEATHER_ROWS,
  crew: CREW_ROWS,
  grounds: GROUND_ROWS,
  species: SPECIES_ROWS,
  gear: GEAR_ROWS,
  navigation: NAVIGATION_ROWS,
  initial: INITIAL_ROWS,
});

export const PARAMETERS = Object.freeze(Object.values(CONFIG_DOMAINS).flat());
export const CONFIG = Object.freeze(Object.fromEntries(PARAMETERS.map(row => [row.id, row.value])));
export const SUPPLIES = Object.freeze(['fuel', 'food', 'water', 'ice', 'bait', 'medicine', 'parts']);
export const ROLES = Object.freeze(['captain', 'mate', 'cook', 'engineer', 'doctor', 'sailor', 'sailor', 'sailor', 'sailor', 'sailor']);
export const REGIONS = Object.freeze({
  home: Object.freeze({ port: 'home', next: 'ocean', defaultGround: 'shelf', grounds: Object.freeze(['coast', 'shelf']), gear: Object.freeze(['rod', 'pot']) }),
  ocean: Object.freeze({ port: 'ocean', next: 'home', defaultGround: 'shoal', grounds: Object.freeze(['shoal', 'trench']), gear: Object.freeze(['rod', 'pot', 'seine']) }),
});
export const PORTS = Object.freeze({
  home: Object.freeze({ name: '母港', fishOrder: null, crabDemand: null }),
  ocean: Object.freeze({ name: '远洋港', fishOrder: 'orderKg', crabDemand: 'oceanMarketCrab' }),
});
export const GROUNDS = Object.freeze({ coast: 'coastYield', shelf: 'shelfYield', shoal: 'shoalYield', trench: 'trenchYield' });
export const SPECIES = Object.freeze({ fish: Object.freeze({ price: 'fishPrice', gear: Object.freeze(['rod', 'seine']) }), crab: Object.freeze({ price: 'crabPrice', gear: Object.freeze(['pot']) }) });
const sensitivityKeys = new Set(['fishPrice', 'rates', 'freshHours', 'wage', 'repairPrice', 'stormSpeed']);

export function validateConfig(config, { strictStep = true } = {}) {
  if (!config || Object.keys(config).length !== PARAMETERS.length) throw new TypeError('配置字段数量不匹配');
  for (const { id, range: { min, max, step } } of PARAMETERS) {
    const value = config[id];
    if (!Object.hasOwn(config, id) || !Number.isFinite(value) || value < min || value > max
      || ((strictStep || !sensitivityKeys.has(id)) && Math.abs((value - min) / step - Math.round((value - min) / step)) > 1e-7)) throw new RangeError(`配置越界：${id}`);
  }
  if (config.forecastLead + config.seasonShift >= config.weatherPeriod || config.rainWave > config.stormWave) throw new RangeError('天气配置顺序无效');
  if (config.stormChance + config.oceanStorm + config.rainChance > 1 || config.safeTemperature > config.normalTemperature) throw new RangeError('概率或体温配置无效');
  if (config.dawnHour >= config.duskHour || config.hourSeconds <= 0) throw new RangeError('昼夜或时钟配置无效');
  if (config.initialCondition <= 0 || config.initialHealth <= config.boardingHealth) throw new RangeError('初始状态配置无效');
  if (config.reelSeconds <= 0 || config.escapeSeconds <= 0 || config.netSpacing <= 0 || config.netMinStep <= 0 || config.netStepRate <= 0) throw new RangeError('作业操控配置无效');
  if (config.helmSteerRate <= 0 || config.helmAccelRate <= 0 || config.helmBrakeRate <= 0 || config.helmEngineSpeed <= 0) throw new RangeError('操舵配置无效');
  for (const region of Object.values(REGIONS)) {
    if (!Object.hasOwn(PORTS, region.port) || !Object.hasOwn(REGIONS, region.next) || !region.grounds.includes(region.defaultGround)
      || region.grounds.some(id => !Object.hasOwn(config, GROUNDS[id]))) throw new RangeError('海区引用无效');
  }
  if (Object.values(SPECIES).some(species => !Object.hasOwn(config, species.price))) throw new RangeError('鱼种价格引用无效');
  return true;
}
