import { advanceFrameMark, shouldRenderFrame } from '../game/render-budget.js';

export function createOceanFramePacer() {
  let previous;
  let lastDraw;
  let mark;
  let doubleRate = 0;
  let recoverNext = false;

  return now => {
    const interval = now - previous;
    previous = now;
    if (interval >= 7.9 && interval <= 8.8) doubleRate = Math.min(12, doubleRate + 1);
    else doubleRate = Math.max(0, doubleRate - 2);

    // 120 Hz 下以实际刷新间隔分频，避免固定 60 Hz 时间基准与屏幕漂移后换相。
    const gap = now - lastDraw;
    const at120Hz = doubleRate >= 8;
    if (at120Hz ? gap < 12.5 && !recoverNext : !shouldRenderFrame(now, mark, 60)) return false;
    // 若一次刷新缺失导致三拍间隔，下一拍绘制以恢复原相位，不累积欠帧。
    recoverNext = at120Hz && gap > 21 && gap < 29;
    lastDraw = now;
    mark = at120Hz ? now : advanceFrameMark(now, mark, 60);
    return true;
  };
}
