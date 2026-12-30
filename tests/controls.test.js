import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { bindControls } from '../src/game/controls.js';

function makeTouchHarness() {
  const listeners = new Map();
  const buttons = ['left', 'up', 'down', 'right'].map(key => ({
    dataset: { key },
    tagName: 'BUTTON',
    listeners: new Map(),
    captured: new Set(),
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); },
    setPointerCapture(pointerId) { this.captured.add(pointerId); },
    releasePointerCapture(pointerId) { this.captured.delete(pointerId); },
    contains(node) { return node === this; },
    dispatch(type, event) {
      for (const fn of this.listeners.get(type) ?? []) fn({ ...event, currentTarget: this, target: this });
    },
  }));
  const previous = {
    add: globalThis.addEventListener,
    remove: globalThis.removeEventListener,
    document: globalThis.document,
  };
  const dispatch = (type, event) => {
    let prevented = false;
    for (const fn of listeners.get(type) ?? []) fn({ preventDefault() { prevented = true; }, ...event });
    return prevented;
  };
  globalThis.addEventListener = (type, fn) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
  };
  globalThis.removeEventListener = (type, fn) => listeners.get(type)?.delete(fn);
  globalThis.document = {
    addEventListener(type, fn) { globalThis.addEventListener(`document:${type}`, fn); },
    removeEventListener(type, fn) { globalThis.removeEventListener(`document:${type}`, fn); },
    querySelector: () => null,
    querySelectorAll: selector => selector === '.touch-controls button' ? buttons : [],
    elementFromPoint: x => x > 80 ? buttons[3] : x < 45 ? buttons[1] : null,
  };
  const canvas = {
    captured: new Set(),
    setPointerCapture(pointerId) { this.captured.add(pointerId); },
    hasPointerCapture(pointerId) { return this.captured.has(pointerId); },
    releasePointerCapture(pointerId) { this.captured.delete(pointerId); },
    addEventListener(type, fn) {
      if (!listeners.has(`canvas:${type}`)) listeners.set(`canvas:${type}`, new Set());
      listeners.get(`canvas:${type}`).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(`canvas:${type}`)?.delete(fn); },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
    dispatch(type, event) {
      if (type === 'lostpointercapture') this.captured.delete(event.pointerId);
      return dispatch(`canvas:${type}`, {
        pointerId: 1, pointerType: 'mouse', button: 0, clientX: 50, clientY: 50, target: this, ...event,
      });
    },
  };
  return {
    buttons,
    canvas,
    dispatch,
    blur() { for (const fn of listeners.get('blur') ?? []) fn(); },
    restore() {
      if (previous.add === undefined) delete globalThis.addEventListener; else globalThis.addEventListener = previous.add;
      if (previous.remove === undefined) delete globalThis.removeEventListener; else globalThis.removeEventListener = previous.remove;
      if (previous.document === undefined) delete globalThis.document; else globalThis.document = previous.document;
    },
  };
}

function makeNavigationHarness(t, options = {}) {
  const harness = makeTouchHarness();
  const camera = new THREE.PerspectiveCamera(90, 1, 0.1, 100);
  camera.position.set(0, 10, 0);
  camera.rotation.x = -Math.PI / 2;
  camera.updateMatrixWorld();
  const ocean = new THREE.Mesh(new THREE.PlaneGeometry(100, 100), new THREE.MeshBasicMaterial());
  ocean.rotation.x = -Math.PI / 2;
  ocean.updateMatrixWorld();
  const effects = [];
  const keys = new Set();
  const controls = bindControls({
    canvas: harness.canvas, camera, keys, getOcean: () => ocean,
    onTarget: ({ x, z }) => effects.push(['target', Math.round(x) + 0, Math.round(z) + 0]),
    onClearTarget: () => effects.push(['clear']),
    onPan: (dx, dy) => effects.push(['pan', dx, dy]),
    onFollow: () => effects.push(['follow']),
    ...options,
  });
  t.after(() => {
    controls.dispose();
    harness.restore();
    ocean.geometry.dispose();
    ocean.material.dispose();
  });
  return { ...harness, controls, keys, effects, point: (type, event) => harness.canvas.dispatch(type, event) };
}

test('opt-in left mouse taps commit at release within 8 CSS px', t => {
  const { point, effects, canvas } = makeNavigationHarness(t);
  point('pointerdown');
  assert.deepEqual(effects, []);
  assert.ok(canvas.hasPointerCapture(1));
  point('pointerup', { clientX: 58 });
  assert.deepEqual(effects, [['target', 2, 0]]);
  assert.equal(canvas.hasPointerCapture(1), false);
});

test('a left mouse drag that returns to its origin never pans or sets a target', t => {
  const { point, effects } = makeNavigationHarness(t);
  point('pointerdown');
  point('pointermove', { clientX: 56, clientY: 56 });
  point('pointermove');
  point('pointerup');
  assert.deepEqual(effects, []);
});

for (const { button, pointerType } of [
  { button: 1, pointerType: 'mouse' }, { button: 2, pointerType: 'mouse' }, { button: 0, pointerType: 'touch' },
]) {
  test(`${pointerType} button ${button} pans only past the threshold, preserving the target`, t => {
    const { point, effects } = makeNavigationHarness(t);
    point('pointerdown', { button, pointerType });
    point('pointermove', { pointerType, button: -1, clientX: 58 });
    assert.deepEqual(effects, []);
    point('pointermove', { pointerType, button: -1, clientX: 60, clientY: 51 });
    point('pointermove', { pointerType, button: -1, clientX: 57, clientY: 55 });
    point('pointerup', { button, pointerType, clientX: 57, clientY: 55 });
    assert.deepEqual(effects, [['pan', 10, 1], ['pan', -3, 4]]);
  });
}

test('touch taps commit on release', t => {
  const { point, effects } = makeNavigationHarness(t);
  point('pointerdown', { pointerType: 'touch' });
  assert.deepEqual(effects, []);
  point('pointerup', { pointerType: 'touch' });
  assert.deepEqual(effects, [['target', 0, 0]]);
});

test('without onPan the classic binding targets on pointerdown', t => {
  const { point, effects } = makeNavigationHarness(t, { onPan: undefined, onFollow: undefined });
  point('pointerdown', { pointerType: 'touch' });
  assert.deepEqual(effects, [['target', 0, 0]]);
  point('pointerup', { pointerType: 'touch' });
  assert.equal(effects.length, 1);
});

test('a direction button finger does not steal a canvas touch tap', t => {
  const { point, effects, buttons, keys } = makeNavigationHarness(t);
  const up = buttons.find(button => button.dataset.key === 'up');
  up.dispatch('pointerdown', { pointerId: 4 });
  point('pointerdown', { pointerId: 5, pointerType: 'touch', isPrimary: false });
  point('pointerup', { pointerId: 5, pointerType: 'touch', isPrimary: false });
  assert.deepEqual(effects, [['target', 0, 0]]);
  assert.deepEqual([...keys], ['ArrowUp']);
});

test('two simultaneous canvas touches invalidate both until lifted', t => {
  const { point, effects } = makeNavigationHarness(t);
  const touch = (type, pointerId, clientX = 50) => point(type, { pointerType: 'touch', pointerId, clientX });
  touch('pointerdown', 1);
  touch('pointerdown', 2);
  touch('pointerup', 1);
  touch('pointerdown', 3);
  touch('pointermove', 2, 80);
  touch('pointerup', 3);
  touch('pointerup', 2);
  assert.deepEqual(effects, []);
  touch('pointerdown', 4);
  touch('pointerup', 4);
  assert.deepEqual(effects, [['target', 0, 0]]);
});

for (const [name, interrupt, expected = []] of [
  ['pointercancel', ({ point }) => point('pointercancel')],
  ['lostpointercapture', ({ point }) => point('lostpointercapture', { pointerId: 1 })],
  ['blur', ({ blur }) => blur()],
  ['visibilitychange', ({ dispatch }) => {
    document.hidden = true;
    dispatch('document:visibilitychange');
    document.hidden = false;
  }],
  ['disable then enable', ({ controls }) => { controls.setEnabled(false); controls.setEnabled(true); }, [['clear']]],
  ['explicit clear', ({ controls }) => { controls.clearPendingGesture(); controls.clearPendingGesture(); }],
]) {
  test(`${name} drops the pending tap and releases capture`, t => {
    const harness = makeNavigationHarness(t);
    const { canvas, effects, point } = harness;
    point('pointerdown', { pointerType: 'touch' });
    assert.ok(canvas.hasPointerCapture(1));
    interrupt(harness);
    assert.equal(canvas.hasPointerCapture(1), false);
    point('pointermove', { pointerType: 'touch', clientX: 80 });
    point('pointerup', { pointerType: 'touch' });
    assert.deepEqual(effects, expected);
    point('pointerdown', { pointerType: 'touch' });
    point('pointerup', { pointerType: 'touch' });
    assert.deepEqual(effects, [...expected, ['target', 0, 0]]);
  });
}

test('context menu prevention is canvas-only in opt-in mode', t => {
  const { point, dispatch, effects } = makeNavigationHarness(t);
  assert.equal(point('contextmenu'), true);
  assert.equal(dispatch('contextmenu', { target: { tagName: 'BUTTON' } }), false);
  assert.deepEqual(effects, []);
});

test('C follows the boat once per press while controls are enabled', t => {
  const { controls, canvas, dispatch, effects, keys } = makeNavigationHarness(t);
  const pressC = (event = {}) => dispatch('keydown', { code: 'KeyC', target: canvas, ...event });
  assert.equal(pressC(), true);
  assert.equal(pressC({ repeat: true }), false);
  assert.equal(pressC({ ctrlKey: true }), false);
  assert.equal(pressC({ metaKey: true }), false);
  assert.equal(pressC({ altKey: true }), false);
  assert.deepEqual(effects, [['follow']]);
  assert.deepEqual([...keys], []);
  controls.setEnabled(false);
  assert.equal(pressC(), false);
  assert.deepEqual(effects, [['follow'], ['clear']]);
});

test('focused native controls keep their keyboard behavior in opt-in mode', t => {
  const { canvas, dispatch, effects, keys } = makeNavigationHarness(t);
  for (const target of [
    { tagName: 'INPUT' }, { tagName: 'SELECT' }, { tagName: 'TEXTAREA' }, { isContentEditable: true },
  ]) {
    for (const code of ['KeyC', 'Space', 'ArrowDown', 'KeyW']) {
      assert.equal(dispatch('keydown', { code, target }), false);
    }
  }
  assert.deepEqual(effects, []);
  assert.deepEqual([...keys], []);
  assert.equal(dispatch('keydown', { code: 'ArrowDown', target: canvas }), true);
  assert.equal(dispatch('keydown', { code: 'Space', target: canvas }), true);
  assert.deepEqual(effects, [['clear']]);
  assert.ok(keys.has('ArrowDown'));
});

test('恢复普通按钮焦点后仍可驾驶，Space 和 Enter 留给按钮', t => {
  const { dispatch, effects, keys } = makeNavigationHarness(t);
  for (const target of [{ tagName: 'BUTTON' }, { tagName: 'SUMMARY' },
    { tagName: 'SPAN', closest: selector => selector.includes('button') ? {} : null }]) {
    assert.equal(dispatch('keydown', { code: 'ArrowDown', target }), true);
    assert.equal(dispatch('keydown', { code: 'KeyC', target }), true);
    assert.equal(dispatch('keydown', { code: 'Space', target }), false);
    assert.equal(dispatch('keydown', { code: 'Enter', target }), false);
    dispatch('keydown', { code: 'ShiftLeft', target });
    dispatch('keydown', { code: 'KeyW', target });
  }
  assert.deepEqual([...keys], ['ArrowDown', 'ShiftLeft', 'KeyW']);
  assert.deepEqual(effects, [['follow'], ['follow'], ['follow']]);
});

test('a coalesced excursion outside 8 CSS px cancels a returning tap', t => {
  const { point, effects } = makeNavigationHarness(t);
  point('pointerdown');
  point('pointermove', { getCoalescedEvents: () => [{ clientX: 59, clientY: 50 }, { clientX: 50, clientY: 50 }] });
  point('pointerup');
  assert.deepEqual(effects, []);
});

test('touch pointer capture keeps a held direction and switches on drag', () => {
  const harness = makeTouchHarness();
  const keys = new Set();
  const controls = bindControls({
    canvas: harness.canvas,
    camera: new THREE.PerspectiveCamera(),
    keys,
    getOcean: () => null,
    onTarget: () => {},
    onClearTarget: () => {},
    onZoom: () => {},
    onReset: () => {},
  });
  try {
    const up = harness.buttons.find(button => button.dataset.key === 'up');
    const right = harness.buttons.find(button => button.dataset.key === 'right');
    up.dispatch('pointerdown', { pointerId: 11, clientX: 25, clientY: 25, preventDefault() {} });
    assert.deepEqual([...keys], ['ArrowUp']);
    assert.ok(up.captured.has(11));
    up.dispatch('pointermove', { pointerId: 11, clientX: 90, clientY: 25, preventDefault() {} });
    assert.deepEqual([...keys], ['ArrowRight']);
    right.dispatch('pointerup', { pointerId: 11, preventDefault() {} });
    assert.deepEqual([...keys], []);
    assert.equal(up.captured.size, 0);
  } finally {
    controls.dispose();
    harness.restore();
  }
});

test('disabling controls releases a captured touch and clears the key set', () => {
  const harness = makeTouchHarness();
  const keys = new Set();
  const controls = bindControls({
    canvas: harness.canvas,
    camera: new THREE.PerspectiveCamera(),
    keys,
    getOcean: () => null,
    onTarget: () => {},
    onClearTarget: () => {},
    onZoom: () => {},
    onReset: () => {},
  });
  try {
    const up = harness.buttons.find(button => button.dataset.key === 'up');
    up.dispatch('pointerdown', { pointerId: 7, preventDefault() {} });
    assert.deepEqual([...keys], ['ArrowUp']);
    controls.setEnabled(false);
    assert.deepEqual([...keys], []);
    assert.equal(up.captured.size, 0);
  } finally {
    controls.dispose();
    harness.restore();
  }
});

test('touch move, lost capture, blur and multi-touch release never leak a direction', () => {
  const harness = makeTouchHarness();
  const keys = new Set();
  const controls = bindControls({
    canvas: harness.canvas,
    camera: new THREE.PerspectiveCamera(),
    keys,
    getOcean: () => null,
    onTarget: () => {},
    onClearTarget: () => {},
    onZoom: () => {},
    onReset: () => {},
  });
  try {
    const up = harness.buttons.find(button => button.dataset.key === 'up');
    const right = harness.buttons.find(button => button.dataset.key === 'right');
    up.dispatch('pointermove', { pointerId: 1, clientX: 25, clientY: 25, preventDefault() {} });
    assert.deepEqual([...keys], [], 'move without pointerdown must not drive');
    up.dispatch('pointerdown', { pointerId: 1, preventDefault() {} });
    up.dispatch('pointerdown', { pointerId: 2, preventDefault() {} });
    assert.deepEqual([...keys], ['ArrowUp']);
    up.dispatch('pointerup', { pointerId: 1, preventDefault() {} });
    assert.deepEqual([...keys], ['ArrowUp'], 'one of two same-direction touches remains held');
    up.dispatch('lostpointercapture', { pointerId: 2, preventDefault() {} });
    assert.deepEqual([...keys], []);
    up.dispatch('pointerdown', { pointerId: 3, preventDefault() {} });
    up.dispatch('pointermove', { pointerId: 3, clientX: 60, clientY: 25, preventDefault() {} });
    assert.deepEqual([...keys], ['ArrowUp'], 'button gap must keep the captured direction');
    up.dispatch('pointermove', { pointerId: 3, clientX: 90, clientY: 25, preventDefault() {} });
    assert.deepEqual([...keys], ['ArrowRight']);
    controls.setEnabled(false);
    right.dispatch('pointermove', { pointerId: 3, clientX: 25, clientY: 25, preventDefault() {} });
    assert.deepEqual([...keys], [], 'disabled controls ignore a later move');
    controls.setEnabled(true);
    up.dispatch('pointerdown', { pointerId: 4, preventDefault() {} });
    harness.blur();
    assert.deepEqual([...keys], [], 'blur releases captured touches');
  } finally {
    controls.dispose();
    harness.restore();
  }
});
