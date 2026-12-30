import { MAX_SPEED } from './boat.js';
import { insideSeine, laySeine, tryClose } from './seine-path.js';
export { sternOf } from './seine-path.js';

// 重试只延续本次试场的临时渔获和编号；不携带轨迹、候选或操作状态。
export function createSeine(previous) {
  return {
    phase: 'idle', nodes: [], pose: null, opened: false, length: 0, gap: 0,
    progress: 0, waiting: false, adjusting: false, awayTime: 0,
    setId: previous?.setId ?? 0, total: previous?.total ?? 0,
    pending: 0, candidateIds: [], capturedAt: null, recovery: null, result: null,
  };
}

function enter(state, phase) {
  state.phase = phase;
  state.progress = 0;
}

function progress(state, dt, duration) {
  state.progress += dt / duration;
  if (state.progress < 1 - 1e-10) return false;
  state.progress = 1;
  return true;
}

function confirm(state, boat) {
  state.waiting = Math.abs(boat.speed) > MAX_SPEED || boat.boostProgress > 0;
  if (state.waiting) return;
  state.setId++;
  enter(state, 'deploying');
  laySeine(state, boat);
}

export function actSeine(state, boat) {
  if (state.phase === 'idle') enter(state, 'preview');
  else if (state.phase === 'preview') confirm(state, boat);
  else if (state.phase === 'closed' && !state.adjusting) enter(state, 'hauling');
}

export function cancelSeine(state) {
  if (state.phase === 'preview') Object.assign(state, createSeine(state));
  else if (['deploying', 'setting', 'pursing', 'closed', 'hauling'].includes(state.phase)) {
    recover(state, 'cancel', '已放弃本次网');
  }
}

function recover(state, kind, reason) {
  state.recovery = { phase: state.phase, progress: state.progress };
  state.result = { count: 0, kind, reason };
  state.candidateIds.length = 0;
  state.pending = 0;
  state.capturedAt = null;
  state.adjusting = false;
  enter(state, 'recovering');
}

function finish(state) {
  state.nodes.length = 0;
  state.candidateIds.length = 0;
  state.pending = 0;
  state.pose = null;
  state.opened = false;
  state.recovery = null;
  state.phase = 'result';
}

function workAtNet(state, boat, dt, fish, time) {
  const start = state.nodes[0];
  state.adjusting = Math.hypot(boat.x - start.x, boat.z - start.z) > 5 || Math.abs(boat.speed) > 1;
  if (state.adjusting) {
    state.awayTime += dt;
    if (state.awayTime >= 10 - 1e-10) recover(state, 'failure', '靠网调整累计 10 秒超时');
    return;
  }
  if (state.phase === 'pursing' && progress(state, dt, 1)) {
    for (const sample of fish) {
      if (insideSeine(sample, state.nodes)) state.candidateIds.push(sample.id);
    }
    state.pending = state.candidateIds.length;
    state.capturedAt = time;
    enter(state, 'closed');
  } else if (state.phase === 'hauling' && progress(state, dt, 8)) {
    // 一次 setId 只有此处能从 hauling 提交，随即进入不可再次操作的 result。
    const count = state.pending;
    state.total += count;
    state.result = count ? { count, kind: 'success', reason: '收网完成' }
      : { count, kind: 'empty', reason: '封圈成功，未围住鱼' };
    finish(state);
  }
}

export function stepSeine(state, { dt, boat, time, fish, advanceFish, blocked }) {
  if (!Number.isFinite(dt) || dt <= 0 || state.phase === 'idle' || state.phase === 'result') return;
  dt = Math.min(dt, 0.05);
  if (state.phase === 'preview') {
    if (state.waiting) confirm(state, boat);
    advanceFish?.();
    return;
  }
  if (state.phase === 'deploying' || state.phase === 'setting') {
    const reason = (state.progress === 0 && state.phase === 'deploying' && blocked?.(state.nodes[0], state.nodes[0]))
      ? '起点碰浅岸或障碍' : laySeine(state, boat, blocked);
    if (reason) return recover(state, 'failure', reason);
    // 这一步的鱼仍可能从缺口逃出。先按开口线扫掠，再结算接合段。
    advanceFish?.();
    if (state.phase === 'deploying' && progress(state, dt, 1.5)) enter(state, 'setting');
    if (state.phase === 'setting') {
      const closure = tryClose(state, blocked);
      if (closure?.reason) recover(state, 'failure', closure.reason);
      else if (closure?.closed) enter(state, 'pursing');
    }
    return;
  }
  advanceFish?.();
  if (state.phase === 'recovering') {
    if (progress(state, dt, .6)) finish(state);
  } else workAtNet(state, boat, dt, fish, time);
}
