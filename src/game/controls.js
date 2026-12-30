import * as THREE from 'three';
import { groundHeightAt } from './island-terrain.js';
import { BOAT_SAFE_DEPTH, isWithinBoatBoundary } from './boat.js';

const TAP_RADIUS_CSS = 8;

export function isNavigableWaterAt(x, z, islands = []) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
  if (!isWithinBoatBoundary(x, z)) return false;
  return groundHeightAt(x, z, islands) <= -BOAT_SAFE_DEPTH + 1e-9;
}

// 同一次有序射线检测水面与真实遮挡物：只有首先命中水面，且当地水深足够时才返回目标。
export function pickWaterTarget({ raycaster, camera, pointer, ocean, blockers = [], isNavigable = () => true }) {
  if (!ocean) return { status: 'none' };
  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObjects([ocean, ...blockers.filter(Boolean)], true);
  if (!hits.length) return { status: 'none' };
  const first = hits[0];
  if (first.object !== ocean) return { status: 'blocked' };
  const point = { x: first.point.x, z: first.point.z };
  if (!isNavigable(point.x, point.z)) return { status: 'invalid' };
  return { status: 'water', point };
}

export function bindControls({ canvas, camera, keys, getOcean, getNavigationBlockers = () => [], isNavigable = () => true, onTarget, onClearTarget, onZoom, onReset, onPan, onFollow }) {
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  // R6-A：会话门禁。menu/paused/result 时禁用驾驶输入，并清空键盘与自动航行目标。
  let inputEnabled = true;
  let gesture = null;
  const canvasPointers = new Set();
  const releaseCapture = (element, pointerId) => {
    if (typeof element.hasPointerCapture === 'function' && !element.hasPointerCapture(pointerId)) return;
    element.releasePointerCapture?.(pointerId);
  };
  const clearPendingGesture = () => {
    gesture = null;
    for (const id of canvasPointers) {
      canvasPointers.delete(id);
      releaseCapture(canvas, id);
    }
  };

  const onKeyDown = event => {
    if (!inputEnabled) return;
    const target = event.target;
    if (onPan || onFollow) {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      if (target?.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(target?.tagName)
        || target?.closest?.('input, select, textarea, [role="slider"], [role="listbox"]')) return;
      if ((event.code === 'Space' || event.code === 'Enter')
        && (/^(BUTTON|SUMMARY|A)$/.test(target?.tagName) || target?.closest?.('button, summary, a[href], [role="button"]'))) return;
    }
    if (event.code === 'KeyC' && onFollow) {
      if (event.repeat) return;
      event.preventDefault();
      onFollow();
      return;
    }
    const focusedButton = event.code === 'Space'
      && (target?.tagName === 'BUTTON' || target?.closest?.('button'));
    if (focusedButton) return;
    keys.add(event.code);
    if (event.code === 'Space') onClearTarget?.();
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(event.code)) event.preventDefault();
  };
  const onKeyUp = event => { keys.delete(event.code); };
  const onBlur = () => {
    clearPendingGesture();
    for (const pointerId of touchPointers.keys()) releaseTouch(pointerId);
    keys.clear();
  };
  addEventListener('keydown', onKeyDown);
  addEventListener('keyup', onKeyUp);
  addEventListener('blur', onBlur);

  const setPointerTarget = event => {
    if (!inputEnabled) return;
    const rect = canvas.getBoundingClientRect();
    pointer.x = (event.clientX - rect.left) / rect.width * 2 - 1;
    pointer.y = -(event.clientY - rect.top) / rect.height * 2 + 1;
    const result = pickWaterTarget({
      raycaster,
      camera,
      pointer,
      ocean: getOcean(),
      blockers: getNavigationBlockers(),
      isNavigable,
    });
    if (result.status === 'water') onTarget(result.point);
    else onClearTarget?.();
  };
  const onPointerDown = event => {
    if (!inputEnabled || ![0, 1, 2].includes(event.button)) return;
    const { pointerId, clientX, clientY, button, pointerType } = event;
    gesture = canvasPointers.size ? null : {
      id: pointerId, button, startX: clientX, startY: clientY, lastX: clientX, lastY: clientY,
      dragged: false, canPan: pointerType === 'touch' || button === 1 || button === 2,
    };
    canvasPointers.add(pointerId);
    if (button === 1 || button === 2) event.preventDefault();
    canvas.setPointerCapture?.(pointerId);
  };
  const onPointerMove = event => {
    if (gesture?.id !== event.pointerId) return;
    const { clientX, clientY } = event;
    if (!gesture.dragged) {
      const beyondTapRadius = ({ clientX: x, clientY: y }) => Math.hypot(x - gesture.startX, y - gesture.startY) > TAP_RADIUS_CSS;
      gesture.dragged = beyondTapRadius(event) || (event.getCoalescedEvents?.().some(beyondTapRadius) ?? false);
    }
    if (!gesture.dragged || !gesture.canPan) return;
    const dx = clientX - gesture.lastX;
    const dy = clientY - gesture.lastY;
    gesture.lastX = clientX;
    gesture.lastY = clientY;
    if (dx || dy) onPan(dx, dy);
  };
  const endCanvasPointer = event => {
    const id = event.pointerId;
    if (!canvasPointers.delete(id)) return;
    if (gesture?.id === id) gesture = null;
    releaseCapture(canvas, id);
  };
  const onPointerUp = event => {
    onPointerMove(event);
    const isTap = gesture?.id === event.pointerId && gesture.button === 0 && event.button === 0 && !gesture.dragged;
    endCanvasPointer(event);
    if (isTap) setPointerTarget(event);
  };
  const canvasEvents = onPan ? {
    pointerdown: onPointerDown,
    pointermove: onPointerMove,
    pointerup: onPointerUp,
    pointercancel: endCanvasPointer,
    lostpointercapture: endCanvasPointer,
    contextmenu: event => event.preventDefault(),
  } : { pointerdown: setPointerTarget };
  for (const [type, handler] of Object.entries(canvasEvents)) canvas.addEventListener(type, handler);
  const onVisibilityChange = () => {
    if (document.hidden) clearPendingGesture();
  };
  if (onPan) document.addEventListener('visibilitychange', onVisibilityChange);

  const onWheel = event => {
    if (!inputEnabled) return;
    if (event.ctrlKey) return;
    onZoom(event.deltaY * 0.035);
    event.preventDefault();
  };
  canvas.addEventListener('wheel', onWheel, { passive: false });

  const resetButton = document.querySelector('#reset-camera');
  const onResetClick = () => onReset();
  resetButton?.addEventListener('click', onResetClick);

  const buttonMap = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' };
  const cleanups = [];
  const touchPointers = new Map();
  const keyHolders = new Map();
  const addKeyHolder = code => {
    keyHolders.set(code, (keyHolders.get(code) ?? 0) + 1);
    keys.add(code);
  };
  const removeKeyHolder = code => {
    const count = (keyHolders.get(code) ?? 0) - 1;
    if (count > 0) keyHolders.set(code, count);
    else {
      keyHolders.delete(code);
      keys.delete(code);
    }
  };
  const releaseTouch = (pointerId, expectedButton = null) => {
    const active = touchPointers.get(pointerId);
    if (!active || (expectedButton && active.button !== expectedButton)) return false;
    removeKeyHolder(active.code);
    touchPointers.delete(pointerId);
    releaseCapture(active.button, pointerId);
    return true;
  };
  const buttonAtPoint = event => {
    const element = document.elementFromPoint?.(event.clientX, event.clientY);
    const button = element?.closest?.('.touch-controls button') ?? (element?.dataset?.key ? element : null);
    return button && buttonMap[button.dataset.key] ? button : null;
  };
  document.querySelectorAll('.touch-controls button').forEach(button => {
    const press = (event, nextButton = button) => {
      if (!inputEnabled) return;
      const pointerId = event.pointerId ?? 1;
      const active = touchPointers.get(pointerId);
      const nextCode = buttonMap[nextButton.dataset.key];
      if (!nextCode) return;
      if (active?.button === nextButton) return;
      if (active) releaseTouch(pointerId);
      touchPointers.set(pointerId, { button: nextButton, code: nextCode });
      addKeyHolder(nextCode);
      nextButton.setPointerCapture?.(pointerId);
    };
    const down = event => { event.preventDefault?.(); press(event); };
    const move = event => {
      event.preventDefault?.();
      const pointerId = event.pointerId ?? 1;
      if (touchPointers.get(pointerId)?.button !== button) return;
      const nextButton = buttonAtPoint(event);
      if (nextButton) press(event, nextButton);
      // 按钮之间的像素空隙不应打断同一根手指的捕获；抬起/取消仍会释放。
    };
    const up = event => { event.preventDefault?.(); releaseTouch(event.pointerId ?? 1, button); };
    button.addEventListener('pointerdown', down);
    button.addEventListener('pointermove', move);
    button.addEventListener('pointerup', up);
    button.addEventListener('pointercancel', up);
    button.addEventListener('lostpointercapture', up);
    cleanups.push(() => {
      button.removeEventListener('pointerdown', down);
      button.removeEventListener('pointermove', move);
      button.removeEventListener('pointerup', up);
      button.removeEventListener('pointercancel', up);
      button.removeEventListener('lostpointercapture', up);
    });
  });

  return {
    setEnabled(enabled) {
      const next = Boolean(enabled);
      if (next === inputEnabled) return inputEnabled;
      inputEnabled = next;
      if (!inputEnabled) {
        clearPendingGesture();
        for (const pointerId of touchPointers.keys()) releaseTouch(pointerId);
        keys.clear();
        onClearTarget?.();
      }
      return inputEnabled;
    },
    isInputEnabled: () => inputEnabled,
    clearPendingGesture,
    dispose() {
      removeEventListener('keydown', onKeyDown);
      removeEventListener('keyup', onKeyUp);
      removeEventListener('blur', onBlur);
      for (const [type, handler] of Object.entries(canvasEvents)) canvas.removeEventListener(type, handler);
      if (onPan) document.removeEventListener('visibilitychange', onVisibilityChange);
      clearPendingGesture();
      canvas.removeEventListener('wheel', onWheel);
      resetButton?.removeEventListener('click', onResetClick);
      for (const pointerId of touchPointers.keys()) releaseTouch(pointerId);
      for (const cleanup of cleanups) cleanup();
    },
  };
}
