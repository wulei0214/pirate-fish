import { createSeine, actSeine, cancelSeine, stepSeine, sternOf } from './seine-rules.js';
import { createSeineFish, stepSeineFish } from './seine-fish.js';
import { createSeineView, frameSeine } from './seine-view.js';
import { netObstruction, scanNetBottom, workCommand } from './seine-boat.js';
import { recordOffshoreSeine } from './offshore-loop.js';

const labels = { preview: '确认下网', deploying: '正在下网', setting: '绕行封圈', pursing: '收紧网底', closed: '收网', hauling: '正在收网', recovering: '正在回收' };

export function createOffshoreSeine({ world, camera, boat, grounds, fishSystem, getWaterDepth, barriers, buoys,
  clearInput, onFinish }) {
  const view = createSeineView(world);
  let state = createSeine(), ground = null, fish = [], events = null, currentRun = null, checks = null;
  const nearGround = () => grounds.find(point => Math.hypot(boat.x - point.x, boat.z - point.z) <= 18);
  const blocked = netObstruction({ getWaterDepth, barriers, buoys });
  const netBlocked = (a, b) => {
    if (blocked(a, b)) return true;
    const dx = b.x - a.x, dz = b.z - a.z;
    for (const pot of currentRun?.pots ?? []) {
      if (!pot.buoy || pot.state === 'retrieved') continue;
      const t = Math.max(0, Math.min(1, ((pot.x - a.x) * dx + (pot.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
      if (Math.hypot(pot.x - a.x - dx * t, pot.z - a.z - dz * t) <= .8) return true;
    }
    return false;
  };
  const active = () => state.phase !== 'idle' && state.phase !== 'result';
  const turnLimited = () => state.phase === 'deploying' || state.phase === 'setting';
  const hasDeployClearance = () => {
    const stern = sternOf(boat);
    return Boolean(ground && Math.hypot(boat.x - ground.x, boat.z - ground.z) <= 18 && !netBlocked(stern, stern));
  };
  const validRun = run => run?.phase === 'active' && !run.paused;
  const canStart = (run, nearby = nearGround()) => validRun(run) && run.fuel > 0 && nearby
    && !run.netCatches?.some(item => item.ground === nearby.name)
    && !run.pots.some(p => p.state === 'hauling' || (p.state === 'retrieved' && !p.sorted));

  function clearGear() {
    fishSystem.setSeineFish(null);
    fish = [];
    ground = null;
    events = null;
    checks = null;
    view.update({ phase: 'idle' }, boat);
  }

  function reset() {
    clearGear();
    currentRun = null;
    state = createSeine();
  }

  function act(run) {
    if (!validRun(run)) return false;
    if (!active()) {
      if (!canStart(run)) return false;
      if (currentRun !== run) reset();
      currentRun = run;
      ground = nearGround();
      fish = createSeineFish(ground);
      events = { contacts: 0, escapes: [] };
      state = createSeine(state);
      fishSystem.setSeineFish(fish, ground.schoolId);
      clearInput();
      actSeine(state, boat);
    } else {
      if (state.phase === 'preview') {
        if (run.fuel <= 0 || state.waiting || !hasDeployClearance()) return false;
      }
      actSeine(state, boat);
    }
    view.update(state, boat);
    return true;
  }

  function cancel() {
    if (!active()) return;
    clearInput();
    cancelSeine(state);
    checks = null;
    if (state.phase === 'idle') clearGear();
  }

  function step(run, dt) {
    if (!active() || !validRun(run)) return;
    if (run.fuel <= 0 && state.phase !== 'recovering') {
      cancel();
      if (!active()) return;
    }
    if (state.phase === 'preview' && state.waiting && !hasDeployClearance()) { cancel(); return; }
    const phase = state.phase;
    const escapes = events.escapes.length;
    const resultGround = ground.name;
    const advanceFish = () => stepSeineFish(fish, { dt, boat, state, events, getWaterDepth });
    if (checks) {
      // 封圈的地形查询分帧，不能用一次长任务拖慢驾驶和整帧渲染。
      const until = performance.now() + .45;
      do {
        const test = checks[0].next();
        if (test.done) {
          events.minNetClearance = Math.min(events.minNetClearance ?? Infinity, test.value);
          checks.shift();
        }
      } while (checks.length && performance.now() < until);
      if (checks.length) {
        advanceFish();
        return;
      }
      checks = null;
      if (events.minNetClearance <= 0) {
        cancel();
        state.result = { count: 0, kind: 'failure', reason: '圈内有浅水，换个下网方向' };
      }
    }
    stepSeine(state, { dt, boat, time: run.time, fish, blocked: netBlocked, advanceFish });
    if (phase === 'setting' && state.phase === 'pursing') {
      // 收网阶段先缩向起点，底沿又向圈心偏移；沿实际收拢轨迹检测。
      const center = state.nodes.reduce((p, node) => ({ x: p.x + node.x / state.nodes.length, z: p.z + node.z / state.nodes.length }), { x: 0, z: 0 });
      const tightened = state.nodes.map(point => ({ x: point.x + (center.x - point.x) * .92, z: point.z + (center.z - point.z) * .92 }));
      checks = [scanNetBottom(state.nodes, getWaterDepth), scanNetBottom(tightened, getWaterDepth, state.nodes[0])];
    }
    if (state.phase === 'result') {
      recordOffshoreSeine(run, { ...state.result, setId: state.setId, ground: resultGround });
      clearGear();
      clearInput();
      onFinish?.(state.result);
      return;
    }
    if (phase !== state.phase && ['pursing', 'recovering'].includes(state.phase)) clearInput();
    if (events.escapes.length > escapes) events.escapeUntil = run.time + 2;
    view.update(state, boat, run.time < (events.escapeUntil ?? 0) ? events.escapes.at(-1) : undefined);
  }

  return {
    act, cancel, step, reset, active, turnLimited,
    get phase() { return state.phase; },
    summary(run) {
      const nearby = nearGround();
      if (active()) return { visible: true, active: true, phase: state.phase, label: labels[state.phase],
        ...(events.minNetClearance === undefined ? {} : { minNetClearance: events.minNetClearance }),
        enabled: (state.phase === 'preview' && !state.waiting && hasDeployClearance()) || (state.phase === 'closed' && !state.adjusting),
        detail: checks ? '正在检查网底水深' : state.adjusting ? '低速靠回浮子' : turnLimited() ? `已铺 ${state.length.toFixed(1)} / 90 格 · 缺口 ${state.gap.toFixed(1)} 格`
          : state.phase === 'preview' ? '用方向键绕过鱼群后回到起点' : `${Math.round(state.progress * 100)}% · 待收 ${state.pending} 尾` };
      const harvested = run?.netCatches?.some(item => item.ground === nearby?.name);
      return { visible: Boolean(nearby), active: false, label: '预览围网', enabled: Boolean(canStart(run, nearby)),
        detail: nearby ? `${nearby.name} · ${harvested ? '本航次已收网' : '在深水下网'}` : '' };
    },
    movement(manual, sailing) { return workCommand(state, boat, manual, sailing); },
    frame(width, height, manualDistance) {
      if (!active()) return false;
      frameSeine(camera, { boat, state, fish, width, height, manualDistance, insets: { top: 110, right: 16, bottom: 126, left: 16 } });
      return true;
    },
    warmup(render) { view.warmup(grounds[0]); render(); view.update({ phase: 'idle' }, boat); },
  };
}
