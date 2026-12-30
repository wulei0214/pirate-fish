import { BOOST_KEY_CODES, DRIVE_KEY_CODES } from './gameplay.js';

const phases = { idle: '选点', preview: '预览', deploying: '落网', setting: '绕行', pursing: '收底', closed: '封圈', hauling: '收网', recovering: '回收', result: '本次渔获' };
const directions = ['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft'];
const arrows = ['↑', '→', '↓', '←'];
const sideArrows = { 北: '↑', 东: '→', 南: '↓', 西: '←' };
const drifts = [0, 0.2, 0.4, 0.6, -0.2, -0.4, -0.6];
const text = (el, value) => { if (el.textContent !== value) el.textContent = value; };

// 一个方向是一个世界方位，不是相对舵角。只提示提前换向，不代按键或写船状态。
function guidance(state, boat, fish, events) {
  const progress = `${Math.floor(state.progress * 100)}%`;
  const load = `待入舱 ${state.pending} 尾`;
  const speed = `船速 ${boat.speed.toFixed(1)}`;
  if (state.adjusting) {
    const start = state.nodes[0];
    const distance = start && Math.hypot(start.x - boat.x, start.z - boat.z);
    const tip = distance > 5 ? '用方向键靠回红旗 5 单位内' : '松开方向键，减速到 1 以下';
    return [`${progress} · ${speed}${state.phase === 'hauling' ? ` · ${load}` : ''}`, tip, `进度暂停 · 还可调整 ${(10 - state.awayTime).toFixed(1)} 秒`];
  }
  switch (state.phase) {
    case 'idle': return ['', '从船尾放网，绕鱼群一圈', '方向键或点水面选位，先预览再下网'];
    case 'preview':
    case 'deploying':
    case 'setting': {
      if (state.waiting) return [speed, '正在减速，稍后自动下网', '作业镜头跟随 · 船速上限 4.5'];
      const h = boat.heading;
      let turn = 0;
      if (Math.abs(boat.headingVelocity) > 0.1) turn = -Math.sign(boat.headingVelocity);
      else {
        const x = -Math.cos(h), z = Math.sin(h);
        turn = fish.reduce((sum, f) => sum + (f.x - boat.x) * x + (f.z - boat.z) * z, 0) >= 0 ? 1 : -1;
      }
      const facing = Math.round((Math.PI - h) / (Math.PI / 2));
      const arrow = n => arrows[((facing + n * turn) % 4 + 4) % 4];
      if (state.phase === 'preview') return [`网长 90 · ${speed}`, `按住 ${arrow(1)} 起步，再依次 ${arrow(2)}  ${arrow(3)}  ${arrow(4)}`, '镜头跟随 · 别等船头转正，提前换向'];
      const last = events.escapes.at(-1);
      const escape = last ? ` · ${sideArrows[last.side]} ${last.side}侧有鱼逃出` : '';
      const stats = `余网 ${Math.max(0, 90 - state.length).toFixed(1)} · 缺口 ${state.gap.toFixed(1)}${escape}`;
      const near = state.length >= 24 && state.gap <= 9;
      return [stats, near ? '船尾靠向红旗，缺口 ≤ 3 封圈' : `按住 ${arrow(1)}，提前换到 ${arrow(2)}`, near ? '封圈后松开方向键，让船减速' : '沿鱼群外侧转弯，船尾绕回红旗'];
    }
    case 'pursing': return [`收底 ${progress}`, '已封圈，正在收紧网底', '松开方向键，停在红旗附近'];
    case 'closed': return [state.pending ? `可收网 · ${load}` : '封圈成功，空网', '按下收网，完成这一网', '留在红旗附近，等网具收回'];
    case 'hauling': return [`收网 ${progress} · ${load}`, '正在起网，保持靠停', '收网完成后才计入渔获'];
    case 'recovering': return [`回收 ${progress}`, state.result.reason, '正在回收网具，本次不入舱'];
    default: return ['', '', ''];
  }
}

function explain(result, escapes, caught) {
  const { reason, count, kind } = result;
  const sides = new Map();
  let lost = 0;
  for (const { id, side } of escapes) {
    if (caught.has(id)) continue;
    sides.set(side, (sides.get(side) ?? 0) + 1);
    lost++;
  }
  const mainSide = [...sides].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (kind === 'cancel' || kind === 'failure') {
    const advice = [
      [/网长/, '提前转回红旗'], [/自交/, '别穿过已铺网线'], [/障碍|浅岸/, '换到深水下网'],
      [/超时/, '封圈后松键减速'], [/面积|铺网不足/, '绕大一圈'], [/节点/, '少折返'],
    ].find(([pattern]) => pattern.test(reason));
    return [`入舱 0 尾 · 整网放回${lost ? ` · ${mainSide}侧有鱼逃出` : ''}`, advice ? `${reason} · ${advice[1]}` : reason];
  }
  let tip = '封圈成功，未见鱼从缺口逃出';
  if (mainSide) tip = `${sideArrows[mainSide]} ${mainSide}侧缺口漏鱼，下次先在${mainSide}侧下网`;
  else if (escapes.length) tip = `从${escapes[0].side}侧逃出的鱼已重新入网`;
  else if (kind === 'empty') tip = '封圈未围住鱼，往鱼群前方下网';
  return [`入舱 ${count} 尾 · 逃出 ${lost} 尾`, tip];
}

export function createSeineUI({ canvas, keys, onAction, onCancel, onPause, onRetry, onExit, onDrift, onPoint }) {
  const doc = canvas.ownerDocument, win = doc.defaultView;
  const controller = new AbortController();
  const listen = (el, name, fn) => el.addEventListener(name, fn, { signal: controller.signal });
  function make(parent, tag, id, value = '') {
    const el = doc.createElement(tag);
    if (id) el.id = `seine-${id}`;
    if (tag === 'button') el.type = 'button';
    el.textContent = value;
    parent.append(el);
    return el;
  }
  const root = make(canvas.parentElement, 'section', 'hud');
  root.setAttribute('aria-label', '围网试场');
  const head = make(root, 'header', 'head');
  const brand = make(head, 'div', 'brand');
  make(brand, 'strong', 'title', '围网试场');
  const phaseName = make(brand, 'span', 'phase');
  const driftSelect = make(head, 'select', 'drift');
  driftSelect.setAttribute('aria-label', '鱼群漂移方向与速度');
  for (const d of drifts) make(driftSelect, 'option', '', d ? `向${d > 0 ? '东' : '西'} ${Math.abs(d)}` : '固定鱼群').value = String(d);
  const stats = make(head, 'div', 'stats');
  const commands = make(head, 'div', 'commands');
  const pause = make(commands, 'button', 'pause', '暂停');
  const exit = make(commands, 'button', 'exit', '退出');
  const dock = make(root, 'div', 'dock');
  const pad = make(dock, 'div', 'pad');
  const coach = make(dock, 'div', 'coach');
  const tip = make(coach, 'strong', 'tip');
  const clue = make(coach, 'span', 'clue');
  const gear = make(dock, 'div', 'gear');
  const action = make(gear, 'button', 'action');
  const cancel = make(gear, 'button', 'cancel');
  const shade = make(root, 'div', 'shade');
  const report = make(shade, 'div', 'report');
  report.setAttribute('role', 'dialog');
  report.setAttribute('aria-modal', 'true');
  report.setAttribute('aria-labelledby', 'seine-summary');
  report.setAttribute('aria-describedby', 'seine-reason');
  const summary = make(report, 'strong', 'summary');
  const reason = make(report, 'span', 'reason');
  const choices = make(report, 'div', 'choices');
  const retry = make(choices, 'button', 'retry', '再试一网');
  phaseName.setAttribute('role', 'status');
  const oldTouchAction = canvas.style.touchAction;
  canvas.style.touchAction = 'none';
  let phase, modal, manual, pointable, canAct, canCancel, percent;
  const caught = new Set(), held = new Map(), gestures = new Map();
  const focusSea = () => canvas.focus({ preventScroll: true });

  // 键盘与每根手指独立持有方向。只有最后一个来源释放，才撤销该方向。
  function hold(id, code) {
    const old = held.get(id);
    if (old === code) return;
    held.delete(id);
    if (old && ![...held.values()].includes(old)) keys.delete(old);
    if (code) { held.set(id, code); keys.add(code); }
    for (const btn of pad.children) btn.dataset.held = String(keys.has(btn.dataset.code));
  }
  function release(id) {
    const owner = gestures.get(id)?.owner;
    gestures.delete(id);
    hold(id);
    if (owner?.hasPointerCapture(id)) owner.releasePointerCapture(id);
  }
  function clear() {
    for (const id of gestures.keys()) release(id);
    held.clear(); keys.clear();
    for (const btn of pad.children) btn.dataset.held = 'false';
  }
  function pointerControl(el, enabled, commit) {
    const direction = el.dataset.code;
    const outside = (e, g) => Math.hypot(e.clientX - g.x, e.clientY - g.y) > 8;
    listen(el, 'pointerdown', e => {
      if (e.button !== 0 || !enabled()) return;
      e.preventDefault();
      const id = e.pointerId;
      if (direction || el === canvas) focusSea();
      gestures.set(id, { owner: el, x: e.clientX, y: e.clientY, phase });
      el.setPointerCapture(id);
      if (direction) hold(id, direction);
    });
    listen(el, 'pointermove', e => {
      const g = gestures.get(e.pointerId);
      if (g?.owner !== el) return;
      if (direction) {
        const next = doc.elementFromPoint(e.clientX, e.clientY);
        if (next?.parentElement === pad) hold(e.pointerId, next.dataset.code);
      } else if (el === canvas && outside(e, g)) release(e.pointerId);
    });
    listen(el, 'pointerup', e => {
      const g = gestures.get(e.pointerId);
      if (g?.owner !== el) return;
      release(e.pointerId);
      if (direction || !enabled() || doc.elementFromPoint(e.clientX, e.clientY) !== el) return;
      if (el === canvas) { if (!outside(e, g)) onPoint(e.clientX, e.clientY); }
      // 预览取消和放弃整网共用按键，不能让旧手势在另一阶段生效。
      else if (el !== cancel || (phase === 'preview') === (g.phase === 'preview')) commit();
    });
    for (const name of ['pointercancel', 'lostpointercapture']) listen(el, name, e => {
      if (gestures.get(e.pointerId)?.owner === el) release(e.pointerId);
    });
    // 非主指可能没有 click；触控/鼠标已在 pointerup 提交，click 只处理键盘和辅助技术。
    if (commit) listen(el, 'click', e => { if (!e.detail && !e.pointerType && enabled()) commit(); });
  }
  directions.forEach((code, i) => {
    const btn = make(pad, 'button', '', arrows[i]);
    btn.dataset.code = code;
    btn.setAttribute('aria-label', `向${'上右下左'[i]}航行`);
    btn.tabIndex = -1;
    pointerControl(btn, () => manual);
  });
  const act = () => { focusSea(); onAction(); };
  pointerControl(canvas, () => pointable);
  pointerControl(action, () => canAct, act);
  pointerControl(cancel, () => canCancel, () => { focusSea(); onCancel(); });
  pointerControl(pause, () => modal !== 'result', onPause);
  pointerControl(retry, () => modal === 'result', onRetry);
  pointerControl(exit, () => true, onExit);
  listen(driftSelect, 'change', () => {
    const d = Number(driftSelect.value);
    if (!modal && phase === 'idle' && drifts.includes(d)) { focusSea(); onDrift(d); }
  });
  listen(doc, 'keydown', e => {
    const { code, target } = e;
    if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
    if (modal && code === 'Tab') {
      const primary = modal === 'result' ? retry : pause;
      e.preventDefault(); (doc.activeElement === primary ? exit : primary).focus(); return;
    }
    if (target.isContentEditable || /^(SELECT|TEXTAREA|INPUT)$/.test(target.tagName)) {
      e.stopPropagation();
      if (code === 'Escape' && !e.repeat) focusSea();
      return;
    }
    if (e.repeat) {
      if (target.tagName === 'BUTTON' && ['Enter', 'Space'].includes(code)) e.preventDefault();
      return;
    }
    if ((code === 'Escape' || code === 'KeyP') && modal !== 'result') { e.preventDefault(); onPause(); return; }
    if (code === 'KeyE' && modal === 'result' && target === retry) { e.preventDefault(); onRetry(); return; }
    if (target.tagName === 'BUTTON' || modal) { e.stopPropagation(); return; }
    if (code === 'KeyE' && canAct) { e.preventDefault(); act(); return; }
    if (manual && (DRIVE_KEY_CODES.includes(code) || (pointable && code === 'Space') || (phase === 'idle' && BOOST_KEY_CODES.includes(code)))) {
      e.preventDefault(); hold(code, code);
    }
  });
  listen(doc, 'keyup', e => hold(e.code));
  listen(win, 'blur', clear);

  function update({ state, boat, fish, events, paused, drift }) {
    const next = paused ? 'paused' : state.phase === 'result' ? 'result' : '';
    const changed = phase !== state.phase || modal !== next;
    const driving = !next && (['idle', 'preview', 'deploying', 'setting'].includes(state.phase) || Boolean(state.adjusting));
    if ((manual && !driving) || modal !== next || (changed && ['idle', 'preview', 'pursing', 'recovering'].includes(state.phase))) clear();
    phase = state.phase;
    manual = driving;
    pointable = !next && ['idle', 'deploying', 'setting'].includes(phase);
    canAct = !next && !state.waiting && !state.adjusting && ['idle', 'preview', 'closed'].includes(phase);
    canCancel = !next && !['idle', 'recovering'].includes(phase);
    if (changed) {
      if (phase === 'idle') caught.clear();
      if (phase === 'closed' || phase === 'hauling') for (const id of state.candidateIds) caught.add(id);
      root.dataset.phase = phase;
      text(phaseName, phases[phase]);
      phaseName.hidden = phase === 'idle';
      driftSelect.hidden = phase !== 'idle';
      stats.hidden = phase === 'idle';
      text(cancel, phase === 'preview' ? '取消预览' : '放弃本次网');
      text(action, { idle: '预览下网', preview: '确认下网', closed: '收网' }[phase] ?? phases[phase]);
      dirty = true;
    }
    if (modal !== next) {
      const wasOpen = modal;
      modal = next;
      head.inert = dock.inert = Boolean(modal);
      shade.hidden = !modal;
      retry.hidden = modal !== 'result';
      text(pause, modal === 'paused' ? '继续' : '暂停');
      if (modal) {
        if (modal === 'paused') {
          text(summary, '围网试场 · 已暂停'); text(reason, '继续后从当前进度恢复');
          choices.append(pause, exit); pause.focus();
        } else {
          const [title, hint] = explain(state.result, events.escapes, caught);
          text(summary, title); text(reason, hint);
          commands.append(pause); choices.append(exit); retry.focus();
        }
      } else if (wasOpen) { commands.append(pause, exit); focusSea(); }
    }
    if (modal) return;
    if (phase === 'idle' && driftSelect.value !== String(drift)) driftSelect.value = String(drift);
    if (action.disabled === canAct) action.disabled = !canAct;
    if (cancel.hidden === canCancel) cancel.hidden = !canCancel;
    for (const btn of pad.children) if (btn.disabled === manual) btn.disabled = !manual;
    const fill = Math.floor(100 * (phase === 'setting' ? state.length / 90 : state.progress));
    if (fill !== percent) { percent = fill; action.style.setProperty('--progress', `${fill}%`); }
    const [readout, instruction, hint] = guidance(state, boat, fish, events);
    text(stats, readout); text(tip, instruction); text(clue, hint);
  }

  // 只在布局改变时量取真实边缘；逐帧取景不强制同步布局。
  let dirty = true, bounds;
  const resize = () => {
    dirty = true;
    const view = win.visualViewport;
    if (view) Object.assign(root.style, { left: `${view.offsetLeft}px`, top: `${view.offsetTop}px`, width: `${view.width}px`, height: `${view.height}px` });
  };
  listen(win, 'resize', resize);
  if (win.visualViewport) for (const name of ['resize', 'scroll']) listen(win.visualViewport, name, resize);
  resize();
  const observer = win.ResizeObserver && new win.ResizeObserver(() => { dirty = true; });
  observer?.observe(head); observer?.observe(dock);
  function insets() {
    if (dirty) {
      const viewport = canvas.getBoundingClientRect(), top = head.getBoundingClientRect();
      bounds = { top: top.bottom - viewport.top, right: viewport.right - top.right, bottom: viewport.bottom - dock.getBoundingClientRect().top, left: top.left - viewport.left };
      dirty = false;
    }
    return bounds;
  }
  function dispose() {
    clear(); controller.abort(); observer?.disconnect(); root.remove(); canvas.style.touchAction = oldTouchAction;
  }
  return { update, clear, insets, dispose };
}
