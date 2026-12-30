export function shouldRenderFrame(now, lastRenderedAt, targetFps = 30) {
  if (!Number.isFinite(now) || !Number.isFinite(targetFps) || targetFps <= 0) return false;
  if (!Number.isFinite(lastRenderedAt)) return true;
  // 浏览器时间戳有舍入，两个 60 Hz 帧可能只有 33.3 ms，留 0.9 ms 余量。
  return now - lastRenderedAt >= 1000 / targetFps - 0.9;
}

// 按固定节拍推进，而不是记“实际渲染时刻”，否则每次晚到的零头会累积成掉帧。
export function advanceFrameMark(now, lastRenderedAt, targetFps = 30) {
  if (!Number.isFinite(lastRenderedAt)) return now;
  const interval = 1000 / targetFps;
  return Math.max(lastRenderedAt + interval, now - interval);
}
