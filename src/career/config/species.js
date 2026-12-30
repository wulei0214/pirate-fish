import { defineRows } from './shared.js';

export const SPECIES_ROWS = defineRows('species', [
  ['fishPrice', 11, '金币/千克', 3, 42, .01, '基础鱼价'],
  ['crabPrice', 15, '金币/千克', 4, 46, .01, '基础蟹价'],
]);
