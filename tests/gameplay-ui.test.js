import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import {
  DRIVE_KEY_CODES,
  HERD_BAY,
  createCodexState,
  herdBayNorm,
  isManualDriving,
  manualMove,
  stepObservation,
} from '../src/game/gameplay.js';
import {
  OBSERVATION_RING_Y,
  TOAST_DURATION,
  createGameplayUI,
  formatCodexButton,
  formatEcoClock,
  formatEcoEventStatus,
} from '../src/game/gameplay-ui.js';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');

test('manual driving only reacts to WASD and arrow keys so the B codex key never cancels click-to-sail', () => {
  assert.deepEqual([...DRIVE_KEY_CODES].sort(), ['ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'KeyA', 'KeyD', 'KeyS', 'KeyW']);
  assert.equal(isManualDriving(new Set(['KeyB'])), false, 'B must not count as manual driving');
  assert.equal(isManualDriving(new Set(['Space'])), false);
  assert.equal(isManualDriving(new Set()), false);
  assert.equal(isManualDriving(new Set(['KeyW'])), true);
  assert.equal(isManualDriving(new Set(['KeyB', 'ArrowLeft'])), true);
  assert.deepEqual(manualMove(new Set(['KeyB'])), { moveX: 0, moveZ: 0 });
  assert.deepEqual(manualMove(new Set(['KeyW'])), { moveX: 0, moveZ: -1 });
  assert.deepEqual(manualMove(new Set(['KeyB', 'KeyD', 'ArrowUp'])), { moveX: 1, moveZ: -1 });
  assert.deepEqual(manualMove(new Set(['KeyA', 'KeyS'])), { moveX: -1, moveZ: 1 });
  assert.deepEqual(manualMove(new Set(['ArrowLeft', 'ArrowRight'])), { moveX: 0, moveZ: 0 });

  // main.js 必须改为只认 WASD/方向键，而不是任何按键都算手动驾驶
  const mainSource = read('src/main.js');
  assert.doesNotMatch(mainSource, /keys\.size\s*>\s*0/, 'main.js must not treat any key press as manual driving');
  assert.match(mainSource, /isManualDriving\(keys\)/);
  assert.match(mainSource, /manualMove\(keys\)/);
  assert.doesNotMatch(mainSource, /keys\.has\('KeyA'\)/, 'the movement mapping should live in gameplay.js manualMove()');
});

test('codex UI module keeps pure formatting helpers without touching the DOM at import time', () => {
  assert.equal(OBSERVATION_RING_Y, 0.24, 'the observation ring floats above the waterline');
  assert.equal(TOAST_DURATION, 3, 'discovery toast lasts three seconds');
  const state = createCodexState();
  assert.equal(formatCodexButton(state), '图鉴 0/5');
  const schools = [{ id: 0, x: -39, z: 32, count: 15, alert: 0, flee: 0 }];
  const boat = { x: -39, z: 32, speed: 0, heading: 0 };
  for (let i = 0; i < 160; i += 1) stepObservation(state, 1 / 60, { boat, schools });
  assert.deepEqual(state.discovered, ['silver']);
  assert.equal(formatCodexButton(state), '图鉴 1/5');
});

test('index.html exposes the codex button, panel, in-page clear confirmation and toast outside the aria-live HUD', () => {
  const html = read('index.html');
  for (const id of ['codex-toggle', 'codex-panel', 'codex-list', 'codex-clear', 'codex-clear-confirm', 'codex-clear-cancel', 'toast']) {
    assert.match(html, new RegExp(`id="${id}"`), `missing #${id}`);
  }
  // 进度和计时不放进现有 aria-live 区域：新的图鉴元素必须在 aria-live 的 section 之外
  const liveSections = [...html.matchAll(/<section[^>]*aria-live="polite"[^>]*>[\s\S]*?<\/section>/g)].map(match => match[0]);
  assert.equal(liveSections.length, 1, 'only the existing top HUD keeps aria-live');
  for (const id of ['codex-toggle', 'codex-panel', 'codex-list', 'codex-clear', 'toast']) {
    assert.ok(!liveSections[0].includes(`id="${id}"`), `#${id} must live outside the aria-live region`);
  }
  // 面板默认隐藏；清空确认是页面内按钮，不是 window.confirm
  assert.match(html, /id="codex-panel"[^>]*hidden/);
  assert.match(html, /id="codex-clear-confirm"[^>]*hidden/);
  assert.match(html, /id="codex-clear-cancel"[^>]*hidden/);
  assert.match(html, /id="codex-toggle"[^>]*type="button"/);
  // 面板内的中文按钮文案（清空记录需二次确认）
  assert.match(html, /id="codex-clear"[^>]*>清空记录</);
  assert.match(html, /id="codex-clear-confirm"[^>]*>确认清空</);
  assert.match(html, /id="codex-clear-cancel"[^>]*>取消</);
  // 提示条不抢 aria-live（用 role=status 的独立元素）
  assert.match(html, /id="toast"[^>]*role="status"/);
});

test('gameplay UI is built in gameplay-ui.js with B toggle, observation ring and in-page clear confirmation', () => {
  const source = read('src/game/gameplay-ui.js');
  assert.match(source, /export function createGameplayUI/);
  assert.match(source, /KeyB/);
  assert.match(source, /addEventListener\('keydown'/);
  assert.match(source, /#codex-clear'/);
  assert.match(source, /#codex-clear-confirm'/);
  assert.match(source, /#codex-clear-cancel'/);
  assert.match(source, /setConfirming/);
  assert.doesNotMatch(source, /\bconfirm\s*\(/, 'must not use window.confirm');
  assert.doesNotMatch(source, /\bprompt\s*\(/, 'must not use window.prompt');
  assert.doesNotMatch(source, /\balert\s*\(/, 'must not use window.alert');
  assert.doesNotMatch(source, /localStorage/, 'storage stays in gameplay.js / main.js');
  assert.match(source, /RingGeometry/, 'observation progress ring is a 3D ring, not DOM text');
  assert.match(source, /uProgress/, 'the ring exposes its progress as a shader uniform');
  assert.match(source, /\.24\b|0\.24/, 'the ring sits at y = 0.24 above the waterline');
  // 主程序接入：图鉴按钮、B 面板、观察进度都接上
  const mainSource = read('src/main.js');
  assert.match(mainSource, /createGameplayUI/);
  assert.match(mainSource, /stepObservation/);
  assert.match(mainSource, /getSchoolStatus/);
  assert.match(mainSource, /loadCodexState|persistCodexState/);
});

test('mobile CSS keeps the codex buttons clear of the reset button and the touch arrows', () => {
  const css = read('src/styles.css');
  assert.match(css, /\.hud-codex\s*\{[^}]*position:\s*fixed/);
  assert.match(css, /\.hud-codex\s*\{[^}]*right:/);
  assert.match(css, /\.hud-codex\s*\{[^}]*pointer-events:\s*none/);
  assert.match(css, /\.hud-codex\s+button\s*\{[^}]*pointer-events:\s*auto/);
  assert.match(css, /\.codex-panel\s*\{[^}]*position:\s*fixed/);
  assert.match(css, /@media \(max-width: 700px\)[\s\S]*\.hud-codex/);
  assert.match(css, /@media \(max-width: 380px\)[\s\S]*\.hud-codex/);
  // 触控方向键只在底部左侧，按钮区在顶部右侧，互不覆盖
  assert.match(css, /\.hud-codex\s*\{[^}]*top:/);
  assert.match(css, /\.touch-controls\s*\{[^}]*bottom:/);
});

test('herd UI exposes start/abandon button, bay glow ring and in-bay counter outside aria-live', () => {
  const html = read('index.html');
  for (const id of ['herd-toggle', 'herd-status']) assert.match(html, new RegExp(`id="${id}"`), `missing #${id}`);
  const liveSections = [...html.matchAll(/<section[^>]*aria-live="polite"[^>]*>[\s\S]*?<\/section>/g)].map(match => match[0]);
  for (const id of ['herd-toggle', 'herd-status']) {
    assert.ok(!liveSections[0].includes(`id="${id}"`), `#${id} must live outside the aria-live region`);
  }
  assert.match(html, /id="herd-toggle"[^>]*>赶鱼</);
  const ui = read('src/game/gameplay-ui.js');
  assert.match(ui, /#herd-toggle/);
  assert.match(ui, /#herd-status/);
  assert.match(ui, /herd-bay-ring/);
  assert.match(ui, /BAY_FRAGMENT/);
  assert.match(ui, /herdButtonLabel/);
  assert.match(ui, /herdStatusText/);
  assert.match(ui, /herdDisabledReason/, 'disabled button must carry a visible reason');
  assert.match(ui, /herdToggle\.title = reason/, 'reason must be exposed on the button title');
  assert.match(ui, /aria-disabled/, 'disabled state must be exposed to assistive tech');
  assert.match(ui, /abandonHerd/);
  assert.match(ui, /startHerd/);
  assert.match(ui, /bayRing\.visible/, 'the bay ring only shows while herding');
  const css = read('src/styles.css');
  assert.match(css, /\.herd-status\s*\{/);
  assert.match(css, /\.hud-button\[disabled\]/);
  const main = read('src/main.js');
  assert.match(main, /stepHerd/);
  assert.match(main, /setHerdSchool/);
  assert.match(main, /holdAnchor/);
  assert.match(main, /finishHerdReturn/);
  assert.match(main, /赶鱼成功/);
  assert.match(main, /鱼群将在浅湾停留/, 'success toast must mention the hold');
});

test('herd bay ring stays horizontal in world XZ and its transformed rim matches containment edges', () => {
  const previousDocument = globalThis.document;
  const previousAddEventListener = globalThis.addEventListener;
  const previousRemoveEventListener = globalThis.removeEventListener;
  const make = id => ({
    id,
    hidden: id === 'codex-panel' || id === 'codex-clear-confirm' || id === 'codex-clear-cancel',
    textContent: '',
    attributes: {},
    dataset: {},
    addEventListener() {},
    setAttribute(name, value) { this.attributes[name] = String(value); },
    append() {},
    className: '',
  });
  const elements = new Map(['codex-panel', 'codex-toggle', 'codex-list', 'codex-clear', 'codex-clear-confirm', 'codex-clear-cancel', 'toast', 'herd-toggle', 'herd-status'].map(id => [`#${id}`, make(id)]));
  globalThis.document = { querySelector: selector => elements.get(selector) ?? null, createElement: () => make('entry') };
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};
  try {
    const ui = createGameplayUI({ world: new THREE.Scene(), codex: createCodexState(), herd: { phase: 'idle' }, actions: {} });
    const position = ui.bayRing.geometry.getAttribute('position');
    ui.bayRing.updateMatrixWorld(true);
    for (let i = 1; i < position.count; i += 1) {
      const worldPoint = new THREE.Vector3().fromBufferAttribute(position, i);
      ui.bayRing.localToWorld(worldPoint);
      assert.ok(Math.abs(worldPoint.y - OBSERVATION_RING_Y) < 1e-6, `rim vertex ${i} must stay on world water plane`);
      assert.ok(Math.abs(herdBayNorm(worldPoint.x, worldPoint.z, HERD_BAY) - 1) < 1e-5, `rim vertex ${i} must be a world containment edge`);
    }
    ui.dispose();
  } finally {
    globalThis.document = previousDocument;
    globalThis.addEventListener = previousAddEventListener;
    globalThis.removeEventListener = previousRemoveEventListener;
  }
});

test('gameplay UI resetRun clears toast timer, confirmation state, panel and both rings', () => {
  const previousDocument = globalThis.document;
  const previousAddEventListener = globalThis.addEventListener;
  const previousRemoveEventListener = globalThis.removeEventListener;
  const listeners = {};
  const make = id => ({
    id,
    hidden: id === 'codex-panel' || id === 'codex-clear-confirm' || id === 'codex-clear-cancel',
    textContent: '',
    attributes: {},
    dataset: {},
    addEventListener(type, handler) { (this.listeners ??= {})[type] = handler; },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    append() {},
    className: '',
  });
  const elements = new Map(['codex-panel', 'codex-toggle', 'codex-list', 'codex-clear', 'codex-clear-confirm', 'codex-clear-cancel', 'toast', 'herd-toggle', 'herd-status'].map(id => [`#${id}`, make(id)]));
  globalThis.document = { querySelector: selector => elements.get(selector) ?? null, createElement: () => make('entry') };
  globalThis.addEventListener = (type, handler) => { (listeners[type] ??= []).push(handler); };
  globalThis.removeEventListener = () => {};
  try {
    const world = new THREE.Scene();
    const ui = createGameplayUI({ world, codex: createCodexState(), herd: { phase: 'idle' }, actions: { isOverlayOpen: () => true } });
    ui.showToast('旧提示', 10);
    ui.setPanel(true);
    elements.get('#codex-clear').listeners.click();
    assert.equal(elements.get('#codex-clear-confirm').hidden, false);
    assert.equal(elements.get('#codex-clear-cancel').hidden, false);
    listeners.keydown[0]({ code: 'KeyB', repeat: false, ctrlKey: false, metaKey: false, altKey: false, preventDefault() {} });
    assert.equal(elements.get('#codex-panel').hidden, false, 'overlay must swallow B even when codex is already open');
    ui.observationRing.visible = true;
    ui.bayRing.visible = true;
    ui.resetRun();
    assert.equal(elements.get('#toast').hidden, true);
    assert.equal(elements.get('#toast').textContent, '', 'reset clears stale prompt text');
    assert.equal(elements.get('#codex-panel').hidden, true);
    assert.equal(elements.get('#codex-clear-confirm').hidden, true);
    assert.equal(elements.get('#codex-clear-cancel').hidden, true);
    assert.equal(ui.observationRing.visible, false);
    assert.equal(ui.bayRing.visible, false);
    ui.dispose();
  } finally {
    globalThis.document = previousDocument;
    globalThis.addEventListener = previousAddEventListener;
    globalThis.removeEventListener = previousRemoveEventListener;
  }
});

test('ECO-UI 格式化游戏日、HH:MM、四时段与活动事件三阶段文案', () => {
  assert.equal(formatEcoClock({ dayIndex: 0, minuteOfDay: 570, timeOfDay: 9.5, periodLabel: '昼' }), '第1日 · 09:30 · 昼');
  assert.equal(formatEcoClock({ dayIndex: 4, minuteOfDay: 1050, timeOfDay: 17.5, periodLabel: '昏' }), '第5日 · 17:30 · 昏');
  assert.equal(formatEcoClock({ dayIndex: 1, minuteOfDay: 0, timeOfDay: 0, periodLabel: '夜' }), '第2日 · 00:00 · 夜');
  assert.equal(formatEcoClock(null), '');
  assert.equal(formatEcoEventStatus('gathering'), '海面觅食潮 · 聚集');
  assert.equal(formatEcoEventStatus('feeding'), '海面觅食潮 · 觅食');
  assert.equal(formatEcoEventStatus('dispersal'), '海面觅食潮 · 散去');
  assert.equal(formatEcoEventStatus(null), '');
  assert.equal(formatEcoEventStatus('unknown'), '');
});

test('ECO-UI 时间与事件状态只在变化时更新DOM，终态隐藏活动状态，reset清除旧状态', () => {
  const previousDocument = globalThis.document;
  const previousAddEventListener = globalThis.addEventListener;
  const previousRemoveEventListener = globalThis.removeEventListener;
  const make = (id, tracked = false) => {
    const element = {
      id,
      hidden: id === 'codex-panel' || id === 'codex-clear-confirm' || id === 'codex-clear-cancel' || id === 'eco-event-status',
      textContent: '',
      attributes: {},
      dataset: {},
      sets: 0,
      addEventListener() {},
      setAttribute(name, value) { this.attributes[name] = String(value); },
      append() {},
      className: '',
    };
    if (tracked) {
      let text = '';
      Object.defineProperty(element, 'textContent', {
        get() { return text; },
        set(value) { this.sets += 1; text = String(value); },
      });
    }
    return element;
  };
  const ids = ['codex-panel', 'codex-toggle', 'codex-list', 'codex-clear', 'codex-clear-confirm', 'codex-clear-cancel', 'toast', 'herd-toggle', 'herd-status', 'eco-clock', 'eco-event-status'];
  const elements = new Map(ids.map(id => [`#${id}`, make(id, id === 'eco-clock' || id === 'eco-event-status')]));
  globalThis.document = { querySelector: selector => elements.get(selector) ?? null, createElement: () => make('entry') };
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};
  try {
    const ecoView = { dayIndex: 0, minuteOfDay: 570, timeOfDay: 9.5, periodLabel: '昼', eventPhase: null };
    const ui = createGameplayUI({
      world: new THREE.Scene(),
      codex: createCodexState(),
      herd: { phase: 'idle' },
      eco: () => ecoView,
      actions: {},
    });
    ui.update(0, { schools: [], time: 0 });
    assert.equal(elements.get('#eco-clock').textContent, '第1日 · 09:30 · 昼');
    assert.equal(elements.get('#eco-event-status').hidden, true);
    const clockSets = elements.get('#eco-clock').sets;
    const statusSets = elements.get('#eco-event-status').sets;
    ui.update(0, { schools: [], time: 0 });
    assert.equal(elements.get('#eco-clock').sets, clockSets, 'unchanged time must not rewrite DOM');
    assert.equal(elements.get('#eco-event-status').sets, statusSets);
    ecoView.dayIndex = 1;
    ecoView.minuteOfDay = 630;
    ecoView.timeOfDay = 10.5;
    ecoView.periodLabel = '昼';
    ui.update(0, { schools: [], time: 0 });
    assert.equal(elements.get('#eco-clock').textContent, '第2日 · 10:30 · 昼');
    assert.ok(elements.get('#eco-clock').sets > clockSets, 'changed time updates once');
    ecoView.eventPhase = 'feeding';
    ui.update(0, { schools: [], time: 0 });
    assert.equal(elements.get('#eco-event-status').textContent, '海面觅食潮 · 觅食');
    assert.equal(elements.get('#eco-event-status').hidden, false);
    ecoView.eventPhase = 'dispersal';
    ui.update(0, { schools: [], time: 0 });
    assert.equal(elements.get('#eco-event-status').textContent, '海面觅食潮 · 散去');
    ecoView.eventPhase = null;
    ui.update(0, { schools: [], time: 0 });
    assert.equal(elements.get('#eco-event-status').textContent, '');
    assert.equal(elements.get('#eco-event-status').hidden, true);
    ecoView.eventPhase = 'gathering';
    ui.update(0, { schools: [], time: 0 });
    assert.equal(elements.get('#eco-event-status').hidden, false);
    ui.resetRun();
    assert.equal(elements.get('#eco-event-status').hidden, true);
    assert.equal(elements.get('#eco-event-status').textContent, '', 'new run clears stale event status');
    ui.dispose();
  } finally {
    globalThis.document = previousDocument;
    globalThis.addEventListener = previousAddEventListener;
    globalThis.removeEventListener = previousRemoveEventListener;
  }
});

test('ECO-UI index/styles expose clock and event status outside controls, with mobile layout rule', () => {
  const html = read('index.html');
  const css = read('src/styles.css');
  assert.match(html, /id="eco-clock"[^>]*aria-hidden="true"/);
  assert.match(html, /id="eco-event-status"[^>]*role="status"[^>]*hidden/);
  for (const id of ['eco-clock', 'eco-event-status']) {
    const liveSections = [...html.matchAll(/<section[^>]*aria-live="polite"[^>]*>[\s\S]*?<\/section>/g)].map(match => match[0]);
    assert.equal(liveSections.length, 1);
    assert.ok(!liveSections[0].includes(`id="${id}"`) || id === 'eco-clock', `#${id} should not spam the live HUD`);
  }
  assert.match(css, /\.eco-event-status\s*\{/);
  assert.match(css, /@media \(max-width: 700px\)[\s\S]*\.eco-event-status/);
  const main = read('src/main.js');
  assert.match(main, /eco:\s*\(\)\s*=>\s*ecoHud/);
  assert.match(main, /createGameplayUI/);
});

test('ECO-UI 生态时钟/运行时/存档与HUD路径不新增Three资源或渲染对象', () => {
  for (const path of ['src/game/eco-clock.js', 'src/game/eco-runtime.js', 'src/game/ecology-store.js']) {
    const source = read(path);
    assert.doesNotMatch(source, /from ['"]three|new THREE|InstancedMesh|BufferGeometry|ShaderMaterial|Mesh\(/, `${path} stays pure of Three resources`);
  }
  const ui = read('src/game/gameplay-ui.js');
  const ecoSlice = ui.slice(ui.indexOf('function renderEcoHud()'), ui.indexOf('function setPanel('));
  assert.ok(ecoSlice.length > 0);
  assert.doesNotMatch(ecoSlice, /new THREE|new Mesh|geometry|material|Texture|Shader/i);
  const main = read('src/main.js');
  const clockSlice = main.slice(main.indexOf('function updateEcoHudState()'), main.indexOf('function clearInputAndTargets()'));
  assert.ok(clockSlice.length > 0);
  assert.doesNotMatch(clockSlice, /new THREE|world\.add|scene\.add|InstancedMesh/);
});
