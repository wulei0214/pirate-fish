import assert from 'node:assert/strict';
import test from 'node:test';
import * as view from '../src/career-v2/interface.js';
import { act, createVoyage } from '../src/career-v2/voyage.js';
import { WORLD } from '../src/career-v2/world.js';
import { HELM, stepHelm } from '../src/career-v2/helm.js';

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

test('母港栈桥错侧的试玩复现点提醒去真实泊位，不扩大 E 靠泊圆', () => {
  const start = createVoyage(1);
  const s = { ...start, stocks: { ...start.stocks, fuel: 22 }, docked: null, boat: { x: 5.18, z: 15.19, heading: -Math.PI / 2, gear: 2, speed: .37, actualSpeed: .09, contact: true } };
  const current = view.interactionFor(s);
  assert.equal(current.action, null);
  assert.match(current.text, /母港泊位.*7 格.*右.*慢速靠近/);
  assert.equal(act(s, {type:'dock', island:'home'}).code, 'not-near');
  assert.match(view.warningsFor(s), /贴障.*S.*倒车/);
  const n = view.navigationFor(s, 1440, 900);
  assert.ok(n.home.approachingBerth);
  assert.equal(Math.round(n.home.distance), 7);
});

test('能看见但还不在鱼点圈时提示距离；范围内速度过快只提醒减速', () => {
  const fish = WORLD.sites[0], original = createVoyage(7);
  const s = { ...original, docked: null, boat: { ...original.boat, x: fish.x + 17, z: fish.z, actualSpeed: 4.2 } };
  assert.equal(view.interactionFor(s).action, null);
  assert.match(view.interactionFor(s).text, /鱼点.*17 格.*10 格.*1 格\/秒/);
  s.boat.x = fish.x;
  assert.match(view.interactionFor(s).text, /减到 1 格\/秒/);
  s.boat.actualSpeed = .4;
  s.stocks.bait = 1;
  assert.deepEqual(view.interactionFor(s).action, {type:'cast', site:fish.id});
});

test('航行建议优先解决贴障，开阔水域则明确 W 提速与顶风收帆', () => {
  const fresh = createVoyage(7);
  const s = { ...fresh, docked: null, stocks: { ...fresh.stocks, fuel: 12 }, boat: { ...fresh.boat, x: 120, z: 250, heading: 0, gear: 1, actualSpeed: 4.2 } };
  assert.match(view.warningsFor(s, {windFrom: 0}), /W 升档.*7.0 格\/秒/);
  s.boat.gear = 2; s.boat.sail = true;
  assert.match(view.warningsFor(s, {windFrom: 0}), /顶风.*R 收帆.*7.0 格\/秒/);
  s.boat.contact = true; s.boat.actualSpeed = .09;
  assert.doesNotMatch(view.warningsFor(s, {windFrom: 0}), /升档|顶风/);
});

test('靠泊与抛竿速度边界不会显示成已达标；二档进鱼点提前提醒收速', () => {
  const fish = WORLD.sites[0], fresh = createVoyage(1);
  const s = { ...fresh, docked: null, boat: { ...fresh.boat, x: fish.x - 33, z: fish.z, heading: Math.PI / 2, speed: 7, actualSpeed: 7 } };
  assert.match(view.interactionFor(s).text, /鱼点.*33 格.*X 空挡/);
  for (const [limit, sample] of [[1,1.001], [1.5,1.501]]) {
    assert.ok(view.helmText({ ...fresh.boat, actualSpeed: sample }).includes(`>${limit.toFixed(1)} 格`));
  }
});

test('二档按住加速更快到原有巡航速度，不抬上限或帮空挡、贴障与断油提速', () => {
  const boat = { ...createVoyage(1).boat, x: 150, z: 300, gear: 2, fuel: 20, condition: 100, speed: 0 };
  const run = (start, boost, frames) => {
    for (let i = 0; i < frames; i++) start = stepHelm(start, {boost}, {}, .05);
    return start;
  };
  const ordinary = run(boat, false, 20), faster = run(boat, true, 20);
  assert.ok(faster.speed > ordinary.speed);
  assert.equal(faster.fuel, ordinary.fuel);
  assert.equal(run(boat, true, 200).speed, HELM.engineSpeed);
  for (const changes of [{gear:1}, {gear:0}, {gear:-1}, {fuel:0}, {contact:true}]) {
    const start = {...boat, ...changes};
    assert.deepEqual(run(start,true,1),run(start,false,1));
  }
});
