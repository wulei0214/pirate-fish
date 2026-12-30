import { defineRows } from './shared.js';

export const GROUND_ROWS = defineRows('grounds', [
  ['oceanYield', 1.40, '倍率', 1.01, 2.5, .01, '远洋较高的资源密度'],
  ['coastYield', .78, '倍率', .4, 1.5, .01, '近港岸侧较稳定、渔量较少'],
  ['shelfYield', 1, '倍率', .5, 1.6, .01, '母港外陆架标准渔量'],
  ['shoalYield', 1, '倍率', .5, 1.6, .01, '远洋浅滩标准渔量'],
  ['trenchYield', 1.12, '倍率', .5, 1.8, .01, '远洋沟缘较集中的鱼情'],
]);
