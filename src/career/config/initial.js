import { defineRows } from './shared.js';

export const INITIAL_ROWS = defineRows('initial', [
  ['initialCondition', 100, '状态点', 0, 100, 1, '新航次与初始存档的船况基线'],
  ['initialSatiety', 100, '状态点', 0, 100, 1, '船员初始饱食基线'],
  ['initialFatigue', 0, '状态点', 0, 100, 1, '船员初始疲劳基线'],
  ['initialHealth', 100, '状态点', 0, 100, 1, '船员初始健康基线'],
  ['initialMorale', 100, '状态点', 0, 100, 1, '船员初始士气基线'],
  ['initialWet', 0, '状态点', 0, 100, 1, '船员初始潮湿基线'],
]);
