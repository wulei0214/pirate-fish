import test from 'node:test';
import assert from 'node:assert/strict';
import * as shop from '../src/career-v2/supply-shop.js';
import { act, createVoyage } from '../src/career-v2/voyage.js';

test('购买数量实时使用原报价，小数库存仍只购买剩余量', () => {
  assert.equal(typeof shop.readSupplySelection, 'function', '补给输入应产出可直接用于单笔购买的同源报价');
  const state = createVoyage(3);
  const order = shop.readSupplySelection(state, 'fuel', '3');
  assert.equal(order.quantity, 3);
  assert.deepEqual(order.quote, { key: 'fuel', units: 3, cost: 420 });
  assert.equal(order.error, '');
  const purchase = act(state, { type: 'buy', key: 'fuel', quantity: order.quantity });
  assert.equal(purchase.state.stocks.fuel, 3);
  assert.equal(purchase.state.lastReceipt.cents, 420);
  assert.equal(purchase.state.event, 1);

  state.stocks.fuel = 39.25;
  const tail = shop.readSupplySelection(state, 'fuel', '1');
  assert.equal(tail.quantity, 1);
  assert.deepEqual(tail.quote, { key: 'fuel', units: .75, cost: 105 });
  assert.equal(tail.error, '');
});

test('非法购买数、已满库存、非本港物资和余额不足阻止提交', () => {
  assert.equal(typeof shop.readSupplySelection, 'function');
  const state = createVoyage(3);
  for (const raw of ['', '0', '-1', '+2', '1.5', '1e1', ' 2', 'NaN', '41', '9007199254740992']) {
    const order = shop.readSupplySelection(state, 'fuel', raw);
    assert.ok(order.error, `应阻止 ${JSON.stringify(raw)}`);
    assert.equal(order.quote, null);
  }
  state.wallet = 2;
  const poor = shop.readSupplySelection(state, 'fuel', '3');
  assert.ok(poor.error);
  assert.equal(poor.quote.cost, 420, '余额不足仍展示真实报价');
  state.stocks.fuel = 40;
  assert.equal(shop.readSupplySelection(state, 'fuel', '1').quote, null);
  state.docked = 'coral';
  state.friends = ['coral'];
  assert.ok(shop.readSupplySelection(state, 'fuel', '1').error);
  assert.equal(shop.readSupplySelection(state, 'water', '2').quote.cost, 60);
});

function pointer(type, id = 1) {
  return Object.assign(new Event(type), { pointerId: id, button: 0, isPrimary: true });
}

test('按住按钮连续调整，松开、取消、失焦和换页都停止；键盘点击仍单步', t => {
  assert.equal(typeof shop.bindSupplyRepeat, 'function');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const control = new EventTarget(), window = new EventTarget();
  control.ownerDocument = { defaultView: window };
  let calls = 0;
  const stop = shop.bindSupplyRepeat(control, () => { calls++; return true; });
  control.dispatchEvent(pointer('pointerdown'));
  assert.equal(calls, 1);
  t.mock.timers.tick(500);
  assert.ok(calls > 1);
  window.dispatchEvent(pointer('pointerup', 2));
  t.mock.timers.tick(500);
  const held = calls;
  window.dispatchEvent(pointer('pointerup'));
  control.dispatchEvent(Object.assign(new Event('click'), { detail: 1 }));
  t.mock.timers.tick(800);
  assert.equal(calls, held, 'pointerclick 不重复加一，pointerup 停表');
  for (const end of [() => window.dispatchEvent(pointer('pointercancel')), () => control.dispatchEvent(pointer('lostpointercapture')),
    () => control.dispatchEvent(new Event('blur')), () => window.dispatchEvent(new Event('blur')), stop]) {
    control.dispatchEvent(pointer('pointerdown'));
    const current = calls;
    assert.ok(current > held, '每次可重新开始');
    end();
    t.mock.timers.tick(1000);
    assert.equal(calls, current);
  }
  const released = calls;
  control.dispatchEvent(Object.assign(new Event('click'), { detail: 0 }));
  assert.equal(calls, released + 1);
});

test('按住后换页主动释放指针捕获，不依赖鼠标仍在窗口', () => {
  const control = new EventTarget(), window = new EventTarget();
  control.ownerDocument = { defaultView: window };
  let captured;
  control.setPointerCapture = id => { captured = id; };
  control.hasPointerCapture = id => captured === id;
  control.releasePointerCapture = () => { captured = undefined; };
  const stop = shop.bindSupplyRepeat(control, () => true);
  control.dispatchEvent(pointer('pointerdown', 7));
  const whileHeld = captured;
  stop();
  assert.equal(whileHeld, 7);
  assert.equal(captured, undefined);
});
