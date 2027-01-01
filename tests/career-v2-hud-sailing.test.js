import test from 'node:test';
import assert from 'node:assert/strict';
import { createVoyage } from '../src/career-v2/voyage.js';
import { edgePosition, helmText, warningsFor } from '../src/career-v2/interface.js';
import { rodReading, supplyReading, holdReading } from '../src/career-v2/hud-sailing.js';
import { wishIcon } from '../src/career-v2/hud-icons.js';
import { WISHES } from '../src/career-v2/rules-config.js';

test('红鲷提前提示松手，但只有实际达到 0.80 才显示拉力过高', () => {
  const read = (tension, stage = 'hooked') => rodReading({ species: 'snapper', tension, stage, reel: 2.15 });
  assert.match(read(0, 'waiting').text, /等鱼/);
  assert.match(read(.71).text, /收线/);
  for (const n of [.72, .78, .799]) assert.equal(read(n).text, '松手 · 接近危险');
  assert.equal(read(.799).value, '0.79');
  assert.equal(read(.80).text, '松手 · 拉力过高');
  assert.equal(read(.8).progress, 50);
  assert.equal(rodReading({species:'silver',tension:.81,reel:0,stage:'hooked'}).text.includes('松手'), false);
});
for (const [key, full, low] of [['fuel',8,7.99],['food',4,3.99],['water',6.4,6.39]]) {
  test(`${key} 仅在低于 20% 时报警，精度不掩盖阈值与耗尽`, () => {
    assert.equal(supplyReading(key, full).low, false);
    assert.equal(supplyReading(key, low).low, true);
    assert.equal(supplyReading(key, low).text, String(low));
    assert.equal(supplyReading(key, .001).text, '<0.01');
    assert.equal(supplyReading(key, 0).empty, true);
    assert.equal(supplyReading(key, 0).text, '0');
  });
}
test('170 千克舱还剩 2 千克不够下一条，五件心愿物各有其图', () => {
  const s = createVoyage(1); s.upgrades.hold = 2; s.catch = Array(21).fill({kg:8});
  assert.deepEqual(holdReading(s), { kg:168, limit:170, canFitOne:false });
  s.catch.pop(); assert.equal(holdReading(s).canFitOne,true);
  assert.deepEqual(WISHES.map(w=>wishIcon(w.name)), ['shell','stone','starfish','bell','bottle']);
  assert.equal(wishIcon('未登记物件'),'wish');
});
test('避开提示与船首后屏边灯牌不跨到相反象限', () => {
  const avoid = [{left:355,right:605,top:108,bottom:492},{left:5,right:173,top:385,bottom:540}];
  const side = edgePosition({x:-1.27,y:.1},960,600,[],avoid);
  assert.ok(Math.abs(side.x-58)<1e-8 && Math.abs(side.y-279.23)<.01);
  const left = edgePosition({x:-1.2,y:-2.7},960,600,[],avoid);
  assert.ok(left.x < 480 && left.y > 300 && left.y <= 478);
  const crowded = edgePosition({x:-1.2,y:-2.7},960,600,[],[...avoid,{left:0,right:180,top:370,bottom:600}]);
  assert.ok(crowded.x > 231 && crowded.x < 480 && crowded.y > 300);
  const second = edgePosition({x:-1.2,y:-2.7},960,600,[left],avoid);
  assert.ok(second.x<480 && second.y>300);
  assert.ok(Math.abs(left.x-second.x)>=102 || Math.abs(left.y-second.y)>=27);
});
test('耗尽与偏低有不同文案，速度读数不误示可交互', () => {
  const s=createVoyage(2); s.docked=null; s.stocks.water=0; s.stocks.food=0;
  assert.match(warningsFor(s), /食物耗尽.*淡水耗尽/);
  assert.match(helmText({...s.boat,actualSpeed:1.01,pilot:0}), />1.0 格\/秒.*定向开/);
});
