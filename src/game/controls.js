import * as THREE from 'three';
import { groundHeightAt } from './island-terrain.js';
import { BOAT_SAFE_DEPTH } from './boat.js';

export function isNavigableWaterAt(x, z, islands = []) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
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

export function bindControls({ canvas, camera, keys, getOcean, getNavigationBlockers = () => [], isNavigable = () => true, onTarget, onClearTarget, onZoom, onReset }) {
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  // R6-A：会话门禁。menu/paused/result 时禁用驾驶输入，并清空键盘与自动航行目标。
  let inputEnabled = true;

  const onKeyDown = event => {
    if (!inputEnabled) return;
    keys.add(event.code);
    if (event.code === 'Space') onClearTarget?.();
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(event.code)) event.preventDefault();
  };
  const onKeyUp = event => { keys.delete(event.code); };
  const onBlur = () => keys.clear();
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
  canvas.addEventListener('pointerdown', setPointerTarget);

  const onWheel = event => {
    if (!inputEnabled) return;
    onZoom(event.deltaY * 0.035);
    event.preventDefault();
  };
  canvas.addEventListener('wheel', onWheel, { passive: false });

  const resetButton = document.querySelector('#reset-camera');
  const onResetClick = () => onReset();
  resetButton?.addEventListener('click', onResetClick);

  const buttonMap = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' };
  const cleanups = [];
  document.querySelectorAll('.touch-controls button').forEach(button => {
    const code = buttonMap[button.dataset.key];
    const down = event => { event.preventDefault(); keys.add(code); };
    const up = event => { event.preventDefault(); keys.delete(code); };
    button.addEventListener('pointerdown', down);
    button.addEventListener('pointerup', up);
    button.addEventListener('pointercancel', up);
    button.addEventListener('pointerleave', up);
    cleanups.push(() => {
      button.removeEventListener('pointerdown', down);
      button.removeEventListener('pointerup', up);
      button.removeEventListener('pointercancel', up);
      button.removeEventListener('pointerleave', up);
    });
  });

  return {
    setEnabled(enabled) {
      const next = Boolean(enabled);
      if (next === inputEnabled) return inputEnabled;
      inputEnabled = next;
      if (!inputEnabled) {
        keys.clear();
        onClearTarget?.();
      }
      return inputEnabled;
    },
    isInputEnabled: () => inputEnabled,
    dispose() {
      removeEventListener('keydown', onKeyDown);
      removeEventListener('keyup', onKeyUp);
      removeEventListener('blur', onBlur);
      canvas.removeEventListener('pointerdown', setPointerTarget);
      canvas.removeEventListener('wheel', onWheel);
      resetButton?.removeEventListener('click', onResetClick);
      for (const cleanup of cleanups) cleanup();
    },
  };
}
