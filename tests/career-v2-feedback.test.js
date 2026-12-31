import assert from 'node:assert/strict';
import test from 'node:test';
import * as view from '../src/career-v2/interface.js';
import { createVoyage } from '../src/career-v2/voyage.js';
import { WORLD } from '../src/career-v2/world.js';

test('取贝的交易回执给出拿到的物品，不落到通用保存提示', () => {
  assert.equal(view.statusFor({ kind: 'take-wish', wish: 0 }), '已取得蓝贝壳 · 回母港交给小满');
});

test('前方泊位按滑行距离提示；未发现岛只在靠近海岸时给通用提示', () => {
  const [home, coral] = WORLD.islands;
  const make = (island, distance, speed, visited = ['home']) => ({ ...createVoyage(1), docked: null, visited,
    boat: { x: island.berth.x, z: island.berth.z - distance, heading: 0, speed, actualSpeed: speed } });
  assert.equal(view.arrivalReminder(make(home, 30, 7)), '前方泊位 · 按 X 回空挡，提前减速');
  assert.equal(view.arrivalReminder(make(home, 40, 7)), '');
  assert.equal(view.arrivalReminder(make(home, -30, 7)), '');
  assert.equal(view.arrivalReminder(make(home, 30, 1.5)), '');
  assert.equal(view.arrivalReminder(make(coral, 30, 7)), '');
  assert.equal(view.arrivalReminder(make(coral, 30, 7, ['home','coral'])), '前方泊位 · 按 X 回空挡，提前减速');
  assert.equal(view.arrivalReminder(make(coral, 18, 7)), '前方泊位 · 按 X 回空挡，提前减速');
});
