export function shouldRenderFrame(now, lastRenderedAt, targetFps = 30) {
  if (!Number.isFinite(now) || !Number.isFinite(targetFps) || targetFps <= 0) return false;
  if (!Number.isFinite(lastRenderedAt)) return true;
  return now - lastRenderedAt >= 1000 / targetFps;
}
