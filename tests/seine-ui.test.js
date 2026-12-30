import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeineUI } from '../src/game/seine-ui.js';

// 只替代页面与布局，事件监听/释放走原生 EventTarget；不依赖浏览器或 CSS 加载器。
function mount(t) {
  const doc = new EventTarget();
  doc.defaultView = Object.assign(new EventTarget(), { innerWidth: 390, innerHeight: 844 });
  const nodes = [];
  doc.createElement = tag => {
    const el = Object.assign(new EventTarget(), {
      tagName: tag.toUpperCase(), ownerDocument: doc, dataset: {}, children: [],
      style: { setProperty(name, value) { this[name] = value; } },
      textContent: '', disabled: false, hidden: false,
      setAttribute(name, value) { this[name] = value; },
      focus() { doc.activeElement = this; },
      append(...items) { for (const item of items) { item.remove(); item.parentElement = this; this.children.push(item); } },
      remove() { const p = this.parentElement; if (p) p.children.splice(p.children.indexOf(this), 1); this.parentElement = null; },
      getBoundingClientRect() { return this.box ?? { top: 0, left: 0, right: 390, bottom: 844 }; },
      setPointerCapture(id) { this.captured = id; },
      hasPointerCapture(id) { return this.captured === id; },
      releasePointerCapture() { this.captured = null; },
    });
    nodes.push(el);
    return el;
  };
  const canvas = doc.createElement('canvas');
  doc.body = doc.createElement('body');
  doc.body.append(canvas);
  const get = id => nodes.find(n => n.id === `seine-${id}` || n.dataset.code === id);
  const calls = [], keys = new Set();
  const callbacks = Object.fromEntries(['Action', 'Pause', 'Retry', 'Exit', 'Cancel', 'Drift', 'Point']
    .map(name => [`on${name}`, (...args) => calls.push([name, ...args])]));
  const ui = createSeineUI({ canvas, keys, ...callbacks });
  t.after(ui.dispose);
  const boat = { x: -11, z: -110, heading: Math.PI, speed: 0 };
  const events = { contacts: 0, escapes: [] };
  const update = (phase, patch = {}, paused = false) => ui.update({
    state: Object.freeze({ phase, progress: 0, gap: 0, length: 0, pending: 0, nodes: [], awayTime: 0, candidateIds: [], ...patch }),
    boat, fish: [{ x: 0, z: -110 }], events, drift: 0, paused,
  });
  const fire = (el, type, props) => {
    const event = Object.assign(new Event(type, { cancelable: true }), props);
    el.dispatchEvent(event);
    return event;
  };
  function key(code, type = 'keydown', repeat = false) {
    const event = Object.assign(new Event(type, { cancelable: true }), { code, repeat });
    Object.defineProperty(event, 'target', { value: doc.activeElement ?? canvas });
    doc.dispatchEvent(event);
    return event;
  }
  const pointer = (el, type, pointerId, x = 20, y = 60, over = el) => {
    doc.elementFromPoint = () => over;
    fire(el, `pointer${type}`, { pointerId, button: 0, pointerType: 'touch', clientX: x, clientY: y });
  };
  update('idle');
  return { doc, ui, get, fire, pointer, key, calls, keys, canvas, update, events, boat };
}

test('预览清除旧键、加速和未提交轻点；按住 E 不会连续部署或绕过减速', t => {
  const { key, update, keys, canvas, pointer, calls, get } = mount(t);
  key('ShiftLeft'); key('KeyW');
  assert.deepEqual([...keys], ['ShiftLeft', 'KeyW']);
  pointer(canvas, 'down', 3);
  key('KeyE'); update('preview');
  pointer(canvas, 'up', 3);
  key('KeyW', 'keydown', true); key('KeyE', 'keydown', true); key('ShiftRight');
  assert.equal(keys.size, 0);
  assert.deepEqual(calls, [['Action']]);
  assert.match(get('clue').textContent, /镜头跟随/);
  key('KeyE'); update('preview', { waiting: true }); key('KeyE');
  assert.match(get('tip').textContent, /减速/);
  update('setting'); key('KeyE');
  assert.deepEqual(calls, [['Action'], ['Action']]);
});

test('原生控件保留按键，Esc 先离开选择器再暂停；继续/取消后焦点回画布', t => {
  const { doc, canvas, key, update, keys, calls, fire, get } = mount(t);
  const select = get('drift');
  for (const target of [select, get('pause'), doc.createElement('input')]) {
    target.focus();
    for (const code of ['KeyE', 'KeyD', 'ArrowUp', 'KeyM', 'Space']) key(code);
  }
  assert.equal(keys.size, 0); assert.deepEqual(calls, []);
  select.focus(); key('Escape');
  assert.equal(doc.activeElement, canvas);
  select.value = '-0.4'; fire(select, 'change');
  update('preview'); fire(select, 'change'); key('Escape');
  update('preview', {}, true); key('ArrowLeft'); key('KeyE');
  assert.equal(doc.activeElement, get('pause'));
  get('exit').focus(); key('Tab'); assert.equal(doc.activeElement, get('pause'));
  key('Escape'); update('preview');
  assert.equal(doc.activeElement, canvas);
  get('cancel').focus(); fire(get('cancel'), 'click'); update('idle');
  assert.equal(doc.activeElement, canvas);
  assert.deepEqual(calls, [['Drift', -0.4], ['Pause'], ['Pause'], ['Cancel']]);
});

test('触控可滑动换向，另一指确认下网不松舵；同键多指与键盘分别释放', t => {
  const { get, pointer, keys, key, update, calls, fire } = mount(t);
  update('preview');
  const right = get('ArrowRight'), down = get('ArrowDown'), action = get('action');
  pointer(right, 'down', 1); pointer(action, 'down', 2); pointer(action, 'up', 2);
  fire(action, 'click', { detail: 1, pointerType: 'touch' });
  update('deploying');
  assert.deepEqual([...keys], ['ArrowRight']);
  assert.deepEqual(calls, [['Action']]);
  pointer(right, 'move', 1, 0, 0, null);
  assert.ok(keys.has('ArrowRight'));
  pointer(right, 'move', 1, 0, 0, down);
  update('setting'); assert.deepEqual([...keys], ['ArrowDown']);
  pointer(down, 'down', 3); key('ArrowDown'); pointer(right, 'cancel', 1);
  key('ArrowDown', 'keyup'); assert.ok(keys.has('ArrowDown'));
  fire(down, 'lostpointercapture', { pointerId: 3 }); assert.equal(keys.size, 0);
});

test('按键不恢复旧触控；跨按钮取消、失焦以及鼠标的后续 click 不会误操作', t => {
  const { get, pointer, fire, calls, key, keys, doc, update, ui } = mount(t);
  const action = get('action');
  pointer(action, 'down', 1); pointer(action, 'up', 1, 20, 60, get('exit'));
  pointer(action, 'down', 2); pointer(action, 'cancel', 2); pointer(action, 'up', 2);
  assert.deepEqual(calls, []);
  doc.elementFromPoint = () => action;
  const mouse = { pointerId: 3, pointerType: 'mouse', button: 0, clientX: 10, clientY: 10 };
  fire(action, 'pointerdown', mouse); fire(action, 'pointerup', mouse);
  fire(action, 'click', { ...mouse, detail: 1 }); update('preview');
  pointer(get('ArrowRight'), 'down', 4); key('KeyA'); pointer(action, 'down', 5);
  fire(doc.defaultView, 'blur'); pointer(action, 'up', 5);
  assert.deepEqual(calls, [['Action']]);
  assert.equal(keys.size, 0); assert.equal(get('ArrowRight').captured, null);
  ui.clear(); key('KeyA', 'keydown', true); assert.equal(keys.size, 0);
});

test('按住取消预览时用另一手确认，旧指松开不能变成放弃本次网', t => {
  const { get, pointer, key, update, calls } = mount(t);
  update('preview'); pointer(get('cancel'), 'down', 1);
  key('KeyE'); update('deploying'); pointer(get('cancel'), 'up', 1);
  assert.deepEqual(calls, [['Action']]);
});

test('水面只在原指轻点抬起提交，跨过 8px 即使折返也无效；暂停和靠网不能自动导航', t => {
  const { canvas, pointer, calls, update, key, keys, get } = mount(t);
  pointer(canvas, 'down', 1); pointer(canvas, 'up', 2);
  assert.deepEqual(calls, []);
  pointer(canvas, 'up', 1, 28);
  pointer(canvas, 'down', 2); pointer(canvas, 'move', 2, 29); pointer(canvas, 'up', 2);
  pointer(canvas, 'down', 3); pointer(canvas, 'cancel', 3); pointer(canvas, 'up', 3);
  pointer(canvas, 'down', 4); pointer(canvas, 'up', 4, 20, 60, get('action'));
  update('setting'); pointer(canvas, 'down', 5); key('KeyA');
  update('setting', {}, true); pointer(canvas, 'up', 5); key('KeyW'); assert.equal(keys.size, 0);
  update('pursing', { adjusting: true, awayTime: 7.2 });
  pointer(canvas, 'down', 6); pointer(canvas, 'up', 6); key('KeyD');
  assert.ok(keys.has('KeyD')); assert.deepEqual(calls, [['Point', 28, 60]]);
  update('pursing'); assert.equal(keys.size, 0);
});

test('方向教学、网长和缺口实报，收底/收网暂不把待入舱写成渔获', t => {
  const { update, get, key, calls, events } = mount(t);
  update('preview');
  assert.match(get('tip').textContent, /→.*↓.*←.*↑/);
  update('setting', { length: 68.7, gap: 6.4 });
  assert.match(get('stats').textContent, /余网 21\.3.*缺口 6\.4/);
  events.escapes.push({ id: 1, side: '西' });
  update('setting', { length: 70, gap: 5 });
  assert.match(get('stats').textContent, /西侧/);
  update('pursing', { progress: 0.25, adjusting: true, awayTime: 8.2 });
  assert.match(get('stats').textContent, /25%/);
  assert.match(get('clue').textContent, /1\.8/);
  update('closed');
  assert.match(get('stats').textContent, /封圈成功，空网/);
  assert.match(get('action').textContent, /收网/);
  key('KeyE'); update('hauling', { progress: 0.5, pending: 2 }); key('KeyE');
  assert.match(get('stats').textContent, /50%.*待入舱 2/);
  assert.equal(get('action').style['--progress'], '50%');
  assert.deepEqual(calls, [['Action']]);
});

test('调整、回收和离网状态不会误显下网确认或提前启用收网', t => {
  const { get, key, calls, update } = mount(t);
  update('closed', { adjusting: true, nodes: [{ x: -3, z: -110 }] });
  assert.match(get('tip').textContent, /靠回红旗/);
  assert.equal(get('action').disabled, true); key('KeyE');
  update('recovering', { result: { reason: '网线自交（1，2）' } });
  assert.match(get('tip').textContent, /自交/);
  assert.equal(get('cancel').hidden, true); assert.equal(get('ArrowDown').disabled, true);
  assert.deepEqual(calls, []);
});

test('三行结果以实际主要逃逸侧指导下一网，不把曾逃出又被捕的样本算作损失；E 可重试', t => {
  const { doc, canvas, key, update, get, events, calls, keys } = mount(t);
  events.escapes.push({ id: 1, side: '东' }, { id: 2, side: '东' }, { id: 3, side: '西' });
  update('closed', { candidateIds: [1, 2], pending: 2 });
  update('hauling', { candidateIds: [1, 2], pending: 2 });
  update('result', { result: { count: 2, kind: 'success', reason: '收网完成' } });
  assert.equal(get('report').children.length, 3);
  assert.match(get('summary').textContent, /入舱 2.*逃出 1/);
  assert.match(get('reason').textContent, /西侧.*下网/);
  assert.equal(doc.activeElement, get('retry'));
  key('KeyE', 'keydown', true); key('KeyE');
  assert.deepEqual(calls, [['Retry']]);
  update('idle'); assert.equal(doc.activeElement, canvas);
  key('KeyW'); assert.deepEqual([...keys], ['KeyW']);
});

test('曾经逃出又被围住的鱼会说明重新入网，不误报从未逃出', t => {
  const { events, update, get } = mount(t);
  events.escapes.push({ id: 1, side: '东' });
  update('closed', { candidateIds: [1], pending: 1 });
  update('result', { result: { count: 1, kind: 'success', reason: '收网完成' } });
  assert.match(get('reason').textContent, /东侧.*重新入网/);
});

test('空网、放弃、缺网和超时各有真实原因与改法，不编造侧向逃逸', t => {
  const { update, get, fire, calls } = mount(t);
  for (const [kind, reason, expected] of [
    ['empty', '封圈成功，未围住鱼', /未围住鱼.*下网/],
    ['cancel', '主动放弃本次网', /放弃/],
    ['failure', '网长耗尽，缺口 6.7 单位', /6\.7.*转/],
    ['failure', '靠网调整累计 10 秒超时', /超时.*减速/],
  ]) {
    update('idle'); update('result', { result: { count: 0, reason, kind } });
    assert.match(get('reason').textContent, expected);
    assert.doesNotMatch(get('reason').textContent, /侧/);
  }
  fire(get('exit'), 'click'); assert.deepEqual(calls, [['Exit']]);
});

test('实测取景边距覆盖上下操作区；退出后不留监听、按键或指针捕获', t => {
  const { doc, ui, get, canvas, pointer, key, keys, calls } = mount(t);
  get('head').box = { bottom: 92, left: 10, right: 376 };
  get('dock').box = { top: 680 };
  doc.defaultView.dispatchEvent(new Event('resize'));
  assert.deepEqual(ui.insets(), { top: 92, bottom: 164, left: 10, right: 14 });
  const dir = get('ArrowUp'); pointer(dir, 'down', 5); ui.dispose();
  key('KeyE'); pointer(canvas, 'down', 6); pointer(canvas, 'up', 6);
  assert.equal(keys.size, 0); assert.equal(dir.captured, null); assert.deepEqual(calls, []);
  assert.deepEqual(doc.body.children, [canvas]);
});
