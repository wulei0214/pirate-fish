import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MAP_A } from '../src/game/world-data.js';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

function withDom(action) {
  const ids = [...html.matchAll(/id="([^"]+)"/g)].map(match => match[1]);
  const groups = {
    'offshore-preparation': ['offshore-start', 'offshore-preparation-menu'],
    'offshore-report': ['offshore-again', 'offshore-report-menu'],
  };
  const elements = new Map();
  const make = id => ({
    id, hidden: false, disabled: false, dataset: {}, attributes: {}, children: [], listeners: {}, textContent: '',
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] ?? []).filter(item => item !== fn); },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    getAttribute(name) { return this.attributes[name] ?? null; },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    querySelectorAll() { return (groups[id] ?? []).map(child => elements.get(child)); },
    focus() { document.activeElement = this; },
    contains(node) { return this === node || (groups[id] ?? []).includes(node?.id); },
    closest() { return null; },
  });
  for (const id of ids) elements.set(id, make(id));
  const previous = globalThis.document;
  const listeners = {};
  globalThis.document = {
    body: make('body'), activeElement: null,
    getElementById: id => elements.get(id),
    querySelector: selector => elements.get(selector.slice(1)),
    createElement: () => make(''), createElementNS: () => make(''),
    addEventListener(type, fn) { (listeners[type] ??= []).push(fn); },
    removeEventListener(type, fn) { listeners[type] = (listeners[type] ?? []).filter(item => item !== fn); },
  };
  const el = id => elements.get(id);
  const click = id => { if (!el(id).disabled) for (const fn of el(id).listeners.click ?? []) fn({ preventDefault() {} }); };
  const key = event => { for (const fn of listeners.keydown ?? []) fn({ preventDefault() {}, ...event }); };
  try { action({ el, click, key }); } finally { globalThis.document = previous; }
}

const boat = { x: 0, z: 0, speed: 0, heading: 0 };
const preparing = () => ({ phase: 'preparing', port: { x: -20, z: 35 }, pots: [], fuel: 100, time: 0, elapsed: 0, distance: 0, fuelUsed: 0, observations: [] });

test('远海海图绘制所选地图的岛位，兼容经典图调用', async () => {
  const { createOffshoreUI } = await import('../src/game/offshore-ui.js');
  const islandPositions = el => el('offshore-chart-islands').children
    .map(island => [island.getAttribute('aria-label'), +island.getAttribute('cx'), +island.getAttribute('cy')]);
  withDom(({ el }) => {
    createOffshoreUI({ islands: MAP_A.islands });
    assert.deepEqual(islandPositions(el), [
      ['主港岛', -22, 17], ['珊瑚环礁', 52, 42], ['岩脊岛', 64, -58], ['棕榈沙洲', -96, 30],
    ]);
  });
  withDom(({ el }) => {
    createOffshoreUI();
    assert.deepEqual(islandPositions(el), [
      ['主港岛', -22, 17], ['珊瑚环礁', 18, 17], ['岩脊岛', 21, -19], ['棕榈沙洲', -56, 14],
    ]);
  });
});

test('选择港口时海图显示 B 场绕礁到本航次港口的参考线', async () => {
  const { createOffshoreUI } = await import('../src/game/offshore-ui.js');
  withDom(({ el }) => {
    const ui = createOffshoreUI({ returnWaypoints: [[110, 24], [58, 11]] });
    ui.update({ run: { ...preparing(), phase: 'active' }, boat });
    const route = el('offshore-chart-islands').children.find(node => node.getAttribute('points'));
    assert.equal(route?.getAttribute('points'), '135,58 110,24 58,11 -20,35');
    assert.match(el('offshore-bearing').textContent, /B 场.*沿虚线绕礁/);
    const select = el('offshore-target');
    select.value = 'ground-A';
    for (const handler of select.listeners.change ?? []) handler();
    assert.equal(route.getAttribute('visibility'), 'hidden');
    assert.doesNotMatch(el('offshore-bearing').textContent, /沿虚线绕礁/);
  });
});

test('远海入口和准备开始动作仅分发回调，并把键盘焦点移到独立准备面板', async () => {
  const { createOffshoreUI } = await import('../src/game/offshore-ui.js');
  withDom(({ el, click }) => {
    const calls = [];
    const ui = createOffshoreUI({ onEnter: () => calls.push('enter'), onStart: () => calls.push('start'), onMenu: () => calls.push('menu') });
    click('menu-offshore-loop');
    ui.update({ run: preparing(), boat });
    assert.equal(el('offshore-preparation').hidden, false);
    assert.equal(el('offshore-hud').hidden, true);
    assert.equal(document.activeElement, el('offshore-start'));
    click('offshore-start');
    click('offshore-preparation-menu');
    assert.deepEqual(calls, ['enter', 'start', 'menu']);
    ui.hide();
    assert.equal(el('offshore-preparation').hidden, true);
  });
});

test('航行HUD只读展示船位、各笼状态、鱼群与目标距离，E仅分发无参交互', async () => {
  const { createOffshoreUI } = await import('../src/game/offshore-ui.js');
  withDom(({ el, click, key }) => {
    const calls = [];
    const ui = createOffshoreUI({ onInteract: (...args) => calls.push(args) });
    const run = { ...preparing(), phase: 'active', fuel: 20, time: 12, elapsed: 14, distance: 36,
      pots: [{ potId: 'pot-1', state: 'soaking', groundId: 'A', x: 15, z: -138, soakSeconds: 12, haulSeconds: 0, catch: 'male', sorted: false }], transitions: [] };
    const before = JSON.stringify(run);
    ui.update({ run, boat: { ...boat, x: 15, z: -138, speed: 0.4 }, schools: [{ id: 6, x: 2, z: -139, state: 'calm' }] });
    assert.equal(el('offshore-hud').hidden, false);
    assert.equal(el('offshore-hud').dataset.boatX, '15');
    assert.equal(el('offshore-hud').dataset.boatSpeed, '0.4');
    assert.match(el('offshore-pots').children[0].textContent, /33.*模拟秒/);
    assert.equal(el('offshore-fuel-warning').hidden, false);
    const audit = JSON.parse(el('offshore-audit').textContent);
    assert.equal(audit.boat.x, 15);
    assert.equal(audit.schools[0].state, 'calm');
    assert.equal(audit.run.pots[0].state, 'soaking');
    assert.equal(audit.run.pots[0].catch, null, '未起笼不能从页面审计数据提前读取捕获结果');
    assert.match(el('offshore-bearing').textContent, /港口.*格/);
    click('offshore-interact');
    key({ key: 'e', target: el('game-canvas') });
    assert.deepEqual(calls, [[], []]);
    assert.equal(JSON.stringify(run), before, '渲染与输入不改动航次');
    ui.update({ run, boat, paused: true });
    key({ key: 'e', target: el('game-canvas') });
    assert.equal(calls.length, 2, '暂停不触发作业快捷键');
  });
});

test('远海目标选择的方向键不向驾驶按键传播', async () => {
  const { createOffshoreUI } = await import('../src/game/offshore-ui.js');
  withDom(({ el }) => {
    createOffshoreUI();
    const select = el('offshore-target');
    let stopped = 0;
    const event = { code: 'ArrowDown', key: 'ArrowDown', stopPropagation() { stopped++; } };
    for (const handler of select.listeners.keydown ?? []) handler(event);
    assert.equal(stopped, 1);
  });
});

test('回收后明确说明分拣原因、按potId确认，报告显示本次真实数值与逐笼记录', async () => {
  const { createOffshoreUI } = await import('../src/game/offshore-ui.js');
  withDom(({ el, click }) => {
    const sorted = [];
    const ui = createOffshoreUI({ onSort: id => sorted.push(id) });
    const pot = { potId: 'pot-2', state: 'retrieved', groundId: 'B', soakSeconds: 67.5, haulSeconds: 3, catch: 'female', sorted: false };
    const run = { ...preparing(), phase: 'active', pots: [pot] };
    ui.update({ run, boat });
    assert.equal(el('offshore-sort-panel').hidden, false);
    assert.match(el('offshore-sort-result').textContent, /雌蟹.*放回/);
    click('offshore-sort');
    assert.deepEqual(sorted, ['pot-2']);
    run.phase = 'completed';
    run.report = { elapsed: 382.7, distance: 738.2, fuelUsed: 76.4, fuelRemaining: 23.6, fuelAdded: 0, deployedCount: 1, male: 0, released: 1, empty: 0, observedOffshore: true, observations: [{ schoolId: 7 }], pots: [{ ...pot, sorted: true }] };
    ui.update({ run, boat });
    assert.equal(el('offshore-report').hidden, false);
    assert.equal(el('offshore-hud').hidden, true);
    const rows = el('offshore-report-summary').children.map(item => item.textContent).join('|');
    for (const value of ['382.7', '738.2', '76.4', '23.6']) assert.ok(rows.includes(value));
    assert.match(el('offshore-report-pots').children[0].textContent, /pot-2.*B.*67.5.*已回收.*雌蟹.*已确认/);
  });
});

test('准备和报告焦点只在打开时进入，Tab循环；hide后释放键盘，暂停不争用原焦点', async () => {
  const { createOffshoreUI } = await import('../src/game/offshore-ui.js');
  withDom(({ el, key }) => {
    const ui = createOffshoreUI();
    ui.update({ run: preparing(), boat });
    el('offshore-preparation-menu').focus();
    ui.update({ run: preparing(), boat });
    assert.equal(document.activeElement, el('offshore-preparation-menu'));
    key({ key: 'Tab' });
    assert.equal(document.activeElement, el('offshore-start'));
    const pauseFocus = el('pause-resume');
    pauseFocus.focus();
    ui.update({ run: preparing(), boat, paused: true });
    assert.equal(document.activeElement, pauseFocus);
    ui.hide();
    key({ key: 'Tab', preventDefault() { assert.fail('隐藏后不得拦截Tab'); } });
  });
});
