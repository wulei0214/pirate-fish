import { defineRows } from './shared.js';

export const UPGRADE_ROWS = defineRows('upgrade', [
  ['upgradePrice', 190, '金币', 40, 600, 1, '低耗主机改装候选'],
  ['upgradeFuel', .24, '比例', .05, .5, .01, '改装后降低的机动油耗'],
]);
