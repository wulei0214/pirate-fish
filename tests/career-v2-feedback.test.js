import assert from 'node:assert/strict';
import test from 'node:test';
import * as view from '../src/career-v2/interface.js';
import { createVoyage } from '../src/career-v2/voyage.js';
import { WORLD } from '../src/career-v2/world.js';

test('取贝的交易回执给出拿到的物品，不落到通用保存提示', () => {
  assert.equal(view.statusFor({ kind: 'take-wish', wish: 0 }), '已取得蓝贝壳 · 回母港交给小满');
});

test('前方泊位按滑行距离提示；没到过的岛同样进入停船距离就提示', () => {
  const [home, coral] = WORLD.islands;
  const make = (island, distance, speed, visited = ['home']) => ({ ...createVoyage(1), docked: null, visited,
    boat: { x: island.berth.x, z: island.berth.z - distance, heading: 0, speed, actualSpeed: speed } });
  assert.equal(view.arrivalReminder(make(home, 30, 7)), '前方泊位 · 按 X 回空挡，提前减速');
  assert.equal(view.arrivalReminder(make(home, 40, 7)), '');
  assert.equal(view.arrivalReminder(make(home, -30, 7)), '');
  assert.equal(view.arrivalReminder(make(home, 30, 1.5)), '');
  // 未到过的珊瑚环礁：7 格/秒停船距离约 36.2 格，30 格处就提示；8 格/秒约 46.2 格，44 格处提示、47 格处不提示。
  assert.equal(view.arrivalReminder(make(coral, 30, 7)), '前方泊位 · 按 X 回空挡，提前减速');
  assert.equal(view.arrivalReminder(make(coral, 44, 8)), '前方泊位 · 按 X 回空挡，提前减速');
  assert.equal(view.arrivalReminder(make(coral, 47, 8)), '');
  assert.equal(view.arrivalReminder(make(coral, 30, 7, ['home', 'coral'])), '前方泊位 · 按 X 回空挡，提前减速');
  // 侧向偏出泊位走廊（超过靠泊范围 5 格 + 3 格）不提示，不扩大靠泊范围。
  const aside = make(coral, 20, 7); aside.boat.x += 9;
  assert.equal(view.arrivalReminder(aside), '');
  const sail = make(coral, 30, 7); sail.boat.sail = true;
  assert.equal(view.arrivalReminder(sail), '前方泊位 · 收帆 R，回空挡 X 提前减速');
});

test('补给窗口：讲清没去过的岛不显示里程，并给出当前油量纯机动的往返范围', () => {
  const fresh = createVoyage(7);
  const stocked = { ...fresh, stocks: { ...fresh.stocks, fuel: 30 }, visited: ['home', 'coral'] };
  const notes = view.supplyNotes(stocked);
  assert.ok(notes.some(t => t.includes('还没去过的岛不显示里程和油耗')), '还有没去过的岛时给说明');
  assert.ok(notes.includes('当前燃油 30：纯机动来回最远能开到约 1400 格外的岛；风浪、绕路和张帆会改变实际耗油。'));
  assert.equal(notes.some(t => /珊瑚环礁|岩脊岛|棕榈沙洲|约需/.test(t)), false, '说明里不点名任何岛，也不报某座岛的里程');
  assert.ok(view.supplyNotes(fresh).includes('当前燃油 0：纯机动开不出海，先补油。'), '没油时给的是补油提示');
  // 三座外岛都到过以后不再提示「还没去过」；15 油按约 93 格/油 折算约 700 格。
  const all = { ...fresh, stocks: { ...fresh.stocks, fuel: 15 }, visited: ['home', 'coral', 'rock', 'sand'] };
  assert.deepEqual(view.supplyNotes(all), ['当前燃油 15：纯机动来回最远能开到约 700 格外的岛；风浪、绕路和张帆会改变实际耗油。']);
  assert.deepEqual(view.supplyNotes({ ...all, docked: 'coral' }), []);
});
