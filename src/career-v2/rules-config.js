export const SUPPLIES = Object.freeze({
  fuel: { name: '燃油', standard: 30, max: 40, cents: 140, minimum: 12 },
  food: { name: '食物', standard: 10, max: 20, cents: 110, minimum: 6 },
  water: { name: '淡水', standard: 16, max: 32, cents: 30, minimum: 10 },
  ice: { name: '冰', standard: 10, max: 30, cents: 90, minimum: 0 },
  bait: { name: '饵料', standard: 16, max: 24, cents: 220, minimum: 6 },
  medicine: { name: '药品', standard: 2, max: 10, cents: 700, minimum: 0 },
  parts: { name: '修理材料', standard: 4, max: 15, cents: 300, minimum: 0 },
});
export const RULES = Object.freeze({
  start: 6, startingCash: 300, holdKg: 80, fishKg: 8, fishLimit: 6, fishPrice: 3200, nightPrice: 4160,
  freshHours: 16, staleMultiplier: .5, iceUse: .004, iceAging: .27, foodPerCrew: .074, waterPerCrew: .12,
  crewCount: 4, medicineEffect: 21, fitHull: 40, fitHealth: 70, repairCents: 85,
  rescueCents: 12500, rescueShare: .45, tripLimit: 120, forecastHours: 8, stormSailDamage: 5,
  fishRange: 10, berthRange: 5, fishingSpeed: 1, dockingSpeed: 1.5, fishingWave: 3.5,
  healthLoss: 2.1, moraleLoss: 2, warningFrac: .2, shelterDistance: 40, shelterFactor: .5,
});
export const FISH = Object.freeze({
  silver: { name: '银鱼', low: .12, danger: .94, rise: .115, fall: .57, surge: .025, period: 2.6, reelSeconds: 4 },
  snapper: { name: '红鲷', low: .20, danger: .80, rise: .19, fall: .61, surge: .44, period: 2.7, reelSeconds: 4.3 },
  mackerel: { name: '蓝鲭', low: .16, danger: .86, rise: .15, fall: .68, surge: .26, period: 1.2, reelSeconds: 4.2 },
});
export const WISHES = Object.freeze([
  { name: '蓝贝壳', at: 'coral' }, { name: '会发亮的石头', at: 'rock' }, { name: '沙洲海星', at: 'sand' },
  { name: '旧船铃', kind: 'wreck' }, { name: '漂流的玻璃瓶', kind: 'float' },
]);
export const WISH_REWARD = 50;
export const GIFTS = Object.freeze({ coral: { kg: 8 }, rock: { kg: 16, parts: 2 }, sand: { kg: 24, medicine: 1 } });
export const UPGRADES = Object.freeze({
  hold: { name: '鱼舱', at: 'rock', prices: [400, 900], values: [80, 120, 170] },
  hull: { name: '船壳', at: 'rock', prices: [350, 800], values: [1, .8, .6] },
  light: { name: '船灯', at: 'sand', prices: [250, 600], values: [14, 20, 28] },
  sail: { name: '帆', at: 'sand', prices: [300, 700], values: [0, .5, 1] },
});
