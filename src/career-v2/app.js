import './follow.css';
import { createCareerV2View, getCareerCameraPose } from './sea-view.js';
import { mountInterface, ERRORS, statusFor } from './interface.js';
import { createSession, loadProgress } from './session.js';
import { activityFor, createVoyage } from './voyage.js';
import { weatherFor } from './weather.js';
import { createOceanFramePacer } from '../career/frame-pacer.js';

const keys = new Set();
const motionKeys = new Set(['KeyA', 'KeyD', 'Space']);
let session, view, lastEvent = 0, lastPaint = 0, autosaveTime = 0, pendingNotice = '';
const ui = mountInterface({
  state: () => session?.state, pending: () => !!session?.pending && !session?.canAdvance, clearKeys: () => keys.clear(),
  lastSaved: () => session?.lastSaved, blocked: () => session?.blocked,
  hasBeaconInView({ x, z }) {
    const boat = session.state.boat, { halfWidth, halfHeight, target } = getCareerCameraPose(boat, ui.canvas.clientWidth, ui.canvas.clientHeight);
    const dx = x - target[0], dz = z - target[2], sin = Math.sin(boat.heading), cos = Math.cos(boat.heading);
    return Math.abs(dx * cos - dz * sin) <= halfWidth && Math.abs(dx * sin + dz * cos) * Math.sin(48 * Math.PI / 180) <= halfHeight;
  },
  act: onAction, retry: onRetry, interact,
});

function feedback(result) {
  if (!result.ok) {
    ui.notify(ERRORS[result.code] ?? '现在不能执行这个操作。');
    if ((session?.pending || session?.blocked) && !session.busy && ui.page !== 'menu') ui.open('menu');
    return;
  }
  const s = session.state;
  const detail = statusFor(s.lastReceipt);
  if (s.event !== lastEvent) {
    lastEvent = s.event;
    if (detail) ui.notify(detail);
    else ui.notify(session.lastSaved ? `已保存 · ${new Date(session.lastSaved).toLocaleTimeString('zh-CN')}` : '');
  }
}
async function onAction(action) {
  if (!session || (session.busy && !session.canAdvance)) return;
  const result = await session.perform(action);
  feedback(result);
  if (result.ok && ['depart', 'cast'].includes(action.type)) ui.close();
  if (result.ok && ['dock', 'rescue'].includes(action.type)) ui.open('dock');
  if (!ui.page && ['cast', 'dock', 'treat', 'discover'].includes(action.type)) ui.canvas.focus();
  if (result.ok && action.type === 'gear' && action.direction && session.state.boat.gear === (action.direction > 0 ? 2 : -1)) {
    ui.notify(action.direction > 0 ? '已到前进二档' : '已到倒车档');
  }
  ui.refresh(session.state);
}
async function onRetry() {
  const result = await session.retry();
  feedback(result);
  if (result.ok) ui.notify('存档已确认，可以继续。');
  ui.refresh(session.state);
}
function interact() {
  if (!session?.canAdvance || ui.page) return;
  const s = session.state;
  if (s.docked) return ui.open('dock');
  const { dock, fish, find } = activityFor(s);
  if (dock) return onAction({ type: 'dock', island: dock.id });
  if (fish && !s.rod) return onAction({ type: 'cast', site: fish.id });
  if (find) return onAction({ type: 'discover', site: find.id });
}

function bindKeys() {
  window.addEventListener('keydown', e => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing || !session) return;
    if (e.code === 'Escape' && !ui.page) { e.preventDefault(); ui.open('menu'); return; }
    if (e.code === 'KeyM' && !e.repeat && (!ui.page || ui.page === 'chart')) { e.preventDefault(); ui.page ? ui.close() : ui.open('chart'); return; }
    if (ui.page || (e.target instanceof HTMLElement && e.target.closest('button,input,textarea,a'))) return;
    if (motionKeys.has(e.code)) { e.preventDefault(); keys.add(e.code); return; }
    if (e.repeat) return;
    switch (e.code) {
      case 'KeyE': e.preventDefault(); interact(); break;
      case 'KeyW': onAction({ type: 'gear', direction: 1 }); break;
      case 'KeyS': onAction({ type: 'gear', direction: -1 }); break;
      case 'KeyX': onAction({ type: 'gear', direction: 0 }); break;
      case 'KeyR': onAction({ type: 'sail' }); break;
      case 'KeyF': onAction({ type: 'pilot' }); break;
      case 'KeyH': onAction({ type: 'treat' }); break;
    }
  });
  window.addEventListener('keyup', e => keys.delete(e.code));
  const lostFocus = () => { keys.clear(); if (session?.state.trip && !ui.page) ui.open('menu'); };
  window.addEventListener('blur', lostFocus);
  document.addEventListener('visibilitychange', () => { if (document.hidden) lostFocus(); });
}

let lastFrame;
const shouldDraw = createOceanFramePacer();
function frame(now) {
  const dt = lastFrame == null ? 0 : Math.min(.05, (now - lastFrame) / 1000);
  lastFrame = now;
  if (!ui.page && !document.hidden && session.canAdvance) {
    const before = session.state;
    const autoRescue = session.advance({ rudder: Number(keys.has('KeyD')) - Number(keys.has('KeyA')), pull: keys.has('Space') }, dt);
    if (before.trip) autosaveTime += dt;
    if (autoRescue) {
      autoRescue.then(result => { feedback(result); if (result.ok) ui.open('dock'); else ui.open('menu'); });
    } else if (autosaveTime >= 30 && !session.busy) {
      autosaveTime %= 30;
      session.autosave().then(result => { if (!result.ok) feedback(result); });
    }
  }
  const state = session.state, weather = weatherFor(state);
  if (state.event !== lastEvent && (session.canAdvance || !session.busy)) feedback({ ok: true });
  if (now - lastPaint >= 90) {
    lastPaint = now;
    ui.hud(state, weather);
    const warnings = !state.docked && [state.stocks.fuel < 8 && (state.stocks.fuel <= 0 ? '燃油耗尽，可张帆或呼救' : '燃油低于 8，可张帆省油'),
      state.stocks.food < 4 && '食物偏低', state.stocks.water < 6.4 && '淡水偏低'].filter(Boolean).join(' · ');
    if (warnings && pendingNotice !== warnings) ui.notify(warnings);
    pendingNotice = warnings;
  }
  if (!document.hidden && shouldDraw(now)) view?.draw(state, now / 1000, weather);
  requestAnimationFrame(frame);
}

async function boot() {
  try {
    const loaded = await loadProgress();
    if (!loaded.ok) {
      const scenery = createVoyage(1680);
      try { view = await createCareerV2View(ui.canvas); view.draw(scenery, 0, weatherFor(scenery)); } catch { /* 仍显示真正的服务状态 */ }
      ui.error(loaded.code === 'connection' ? '连接本地存档服务超时，请确认服务已启动后再连接。' : ERRORS[loaded.code] ?? '无法读取本地存档。'); return;
    }
    const initial = loaded.state ?? createVoyage(crypto.getRandomValues(new Uint32Array(1))[0]);
    session = createSession({ initial, revision: loaded.revision });
    view = await createCareerV2View(ui.canvas);
    lastEvent = initial.event;
    bindKeys(); ui.hud(initial, weatherFor(initial)); ui.ready();
    if (loaded.recovered) ui.notify('已从上一份有效备份继续。');
    if (initial.docked) ui.open('dock');
    else ui.canvas.focus();
    requestAnimationFrame(frame);
  } catch {
    ui.error('航行画面未能启动。请检查浏览器 WebGL 支持后再试。');
  }
}
void boot();
window.addEventListener('pagehide', event => { if (!event.persisted) view?.dispose(); });
