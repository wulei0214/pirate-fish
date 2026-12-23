import * as THREE from 'three';

export function bindControls({ canvas, camera, keys, getOcean, onTarget, onClearTarget, onZoom, onReset }) {
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();

  const onKeyDown = event => {
    keys.add(event.code);
    if (event.code === 'Space') onClearTarget?.();
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(event.code)) event.preventDefault();
  };
  const onKeyUp = event => keys.delete(event.code);
  const onBlur = () => keys.clear();
  addEventListener('keydown', onKeyDown);
  addEventListener('keyup', onKeyUp);
  addEventListener('blur', onBlur);

  const setPointerTarget = event => {
    const rect = canvas.getBoundingClientRect();
    pointer.x = (event.clientX - rect.left) / rect.width * 2 - 1;
    pointer.y = -(event.clientY - rect.top) / rect.height * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const ocean = getOcean();
    const hits = ocean ? raycaster.intersectObject(ocean) : [];
    if (!hits.length) return;
    const point = hits[0].point;
    onTarget({ x: point.x, z: point.z });
  };
  canvas.addEventListener('pointerdown', setPointerTarget);

  const onWheel = event => {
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
