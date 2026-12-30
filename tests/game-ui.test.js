import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createGameUI,
  formatChallengeClock,
  formatMenuBest,
  formatSoundButton,
  formatStars,
  resultDetailRows,
  resultSubtitle,
  resultTitle,
  soundButtonRuntime,
} from '../src/game/game-ui.js';
import { challengeResult, createSession, finishChallenge, pauseSession, resumeSession, startChallenge, recordDiscovery, startFreeRoam, startTrail } from '../src/game/game-session.js';

// R6-A 终审整改：暂停按钮在两种模式都显示。最小 DOM 桩按 index.html 的真实 id 集合造元素，
// 只实现 createGameUI 用到的属性与方法，不引入 jsdom 等新依赖。
function withGameDom(run) {
  const nodes = [...readFileSync(new URL('../index.html', import.meta.url), 'utf8').matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"/g)];
  const focusGroups = {
    'main-menu': ['menu-career', 'menu-classic-toggle', 'menu-free', 'menu-offshore-loop', 'menu-sound'],
    'pause-panel': ['pause-resume', 'pause-restart', 'pause-menu', 'pause-sound'],
    'result-panel': ['result-again', 'result-free', 'result-sound'],
  };
  const make = (id, tag = '') => ({
    id,
    tagName: tag.toUpperCase(),
    get hidden() { return this._hidden ?? false; },
    set hidden(value) {
      this._hidden = value;
      if (value && document.activeElement === this) document.activeElement = null;
    },
    textContent: '',
    title: '',
    attributes: {},
    dataset: {},
    listeners: {},
    addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    getAttribute(name) { return this.attributes[name] ?? null; },
    focus() { if (!this.hidden && !this.disabled && !this.inert) document.activeElement = this; },
    closest(selector) {
      const classic = elements.get('#menu-classic');
      return ['menu-classic-toggle', 'menu-free', 'menu-offshore-loop'].includes(id)
        && selector === 'details:not([open])' && classic && !classic.open ? classic : null;
    },
    querySelectorAll() { return (focusGroups[this.id] ?? []).map(childId => elements.get(`#${childId}`)).filter(Boolean); },
    querySelector(selector) { return selector === 'summary' && this.id === 'voyage-activities' ? { textContent: '' } : null; },
    replaceChildren(...children) { this.children = children; },
    append() {},
    classList: {
      on: new Set(),
      toggle(name, force) {
        if (force === undefined) { if (this.on.has(name)) this.on.delete(name); else this.on.add(name); }
        else if (force) this.on.add(name); else this.on.delete(name);
      },
    },
  });
  const elements = new Map(nodes.map(([, tag, id]) => [`#${id}`, make(id, tag)]));
  const previous = globalThis.document;
  const listeners = {};
  globalThis.document = {
    querySelector: selector => elements.get(selector) ?? null,
    createElement: () => make(''),
    activeElement: null,
    addEventListener(type, handler) { (listeners[type] ??= []).push(handler); },
    removeEventListener(type, handler) { listeners[type] = listeners[type].filter(fn => fn !== handler); },
  };
  try {
    return run({
      el: id => elements.get(`#${id}`),
      dispatch: event => { for (const handler of listeners.keydown ?? []) handler(event); },
    });
  } finally {
    globalThis.document = previous;
  }
}

test('the challenge clock is a three minute countdown with an mm:ss display', () => {
  assert.equal(formatChallengeClock(180), '3:00');
  assert.equal(formatChallengeClock(179.2), '3:00', 'partial seconds round up so the timer never under-reports');
  assert.equal(formatChallengeClock(60), '1:00');
  assert.equal(formatChallengeClock(59.01), '1:00');
  assert.equal(formatChallengeClock(9.5), '0:10');
  assert.equal(formatChallengeClock(0), '0:00');
  assert.equal(formatChallengeClock(-5), '0:00');
  assert.equal(formatChallengeClock(Number.NaN), '0:00');
});

test('主菜单只有远洋生涯和经典模式两个玩法入口，经典玩法默认收起', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const menu = html.match(/id="main-menu"[\s\S]*?<\/section>/)[0];
  assert.deepEqual([...menu.matchAll(/<button\b[^>]*\bid="([^"]+)"/g)].map(match => match[1]), ['menu-free', 'menu-offshore-loop', 'menu-sound']);
  const classic = menu.match(/<details\b[^>]*\bid="menu-classic"[^>]*>\s*<summary\b[^>]*>\s*<strong>经典模式<\/strong>\s*<\/summary>[\s\S]*?<\/details>/)?.[0];
  assert.ok(classic, '经典玩法必须位于原生折叠菜单内');
  assert.doesNotMatch(classic.split('>')[0], /\sopen\b/);
  assert.match(classic, /id="menu-free"[^>]*>\s*<strong>自由远航<\/strong>/);
  assert.match(classic, /id="menu-offshore-loop"[^>]*>\s*<strong>远海捕鱼<\/strong>/);
  const topLevel = menu.replace(classic, '');
  assert.deepEqual([...topLevel.matchAll(/<(?:a|button)\b[^>]*\bid="([^"]+)"/g)].map(match => match[1]), ['menu-career', 'menu-sound']);
  assert.ok(menu.indexOf('id="menu-career"') < menu.indexOf('id="menu-classic"'));
});

test('经典玩法中的旧挑战和航线仍可从远航活动领取', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const activities = html.match(/id="voyage-activities"[\s\S]*?<\/details>/)?.[0] ?? '';
  for (const id of ['menu-challenge', 'menu-coast', 'menu-offshore']) assert.ok(activities.includes(`id="${id}"`), id);
});

test('远航活动只在自由远航暂停时出现；离开暂停收起，远海航次不显示', () => {
  withGameDom(({ el }) => {
    const ui = createGameUI();
    const session = createSession();
    const activities = el('voyage-activities');
    ui.update(session);
    assert.equal(activities.hidden, true);
    startFreeRoam(session);
    pauseSession(session);
    ui.update(session, { bestScore: 640, bestStars: 2, bestTime: 71 });
    assert.equal(activities.hidden, false);
    assert.match(el('menu-best').textContent, /640/);
    activities.open = true;
    resumeSession(session);
    ui.update(session);
    assert.equal(activities.hidden, true);
    assert.equal(activities.open, false);
    pauseSession(session);
    ui.update(session, null, { allowActivities: false });
    assert.equal(activities.hidden, true);
  });
});

test('新图的航行日志无需暂停，切到作业或暂停会收起当前活动列表', () => {
  withGameDom(({ el }) => {
    const ui = createGameUI({ activitiesInVoyage: true });
    const session = createSession();
    const panel = el('voyage-activities');
    startFreeRoam(session);
    ui.update(session);
    assert.equal(panel.hidden, false);
    panel.open = true;
    pauseSession(session);
    ui.update(session);
    assert.equal(panel.hidden, true);
    assert.equal(panel.open, false);
    resumeSession(session);
    ui.update(session, null, { allowActivities: false });
    assert.equal(panel.hidden, true);
  });
});

test('stars and best scores render with the existing island style', () => {
  assert.equal(formatStars(0), '☆☆☆');
  assert.equal(formatStars(1), '★☆☆');
  assert.equal(formatStars(2), '★★☆');
  assert.equal(formatStars(3), '★★★');
  assert.equal(formatStars(99), '★★★');
  assert.equal(formatMenuBest(null), '还没有挑战成绩，完成一次挑战会记录最高分。');
  assert.equal(formatMenuBest({ bestScore: 640, bestStars: 2, bestTime: 71 }), '最高分 640 ★★☆ · 最快完成 71 秒');
});

// R6-A 终审整改：最高分与最快完成是两条独立记录，文案必须如实分别显示。
test('the best line reports the best score and the fastest time as two independent records', () => {
  // 最高分与最快时间可以来自不同的局：分数与星级一组，时间单独一组。
  assert.equal(formatMenuBest({ bestScore: 900, bestStars: 3, bestTime: 60 }), '最高分 900 ★★★ · 最快完成 60 秒');
  assert.equal(formatMenuBest({ bestScore: 700, bestStars: 2, bestTime: 60 }), '最高分 700 ★★☆ · 最快完成 60 秒');
  // 没有最快时间（或该字段损坏被清空）：只显示最高分，不显示时间。
  assert.equal(formatMenuBest({ bestScore: 900, bestStars: 3, bestTime: null }), '最高分 900 ★★★');
  assert.equal(formatMenuBest({ bestScore: 900, bestStars: 3 }), '最高分 900 ★★★');
  assert.equal(formatMenuBest({ bestScore: 900, bestStars: 3, bestTime: -4 }), '最高分 900 ★★★');
  assert.equal(formatMenuBest({ bestScore: 0, bestStars: 0, bestTime: 60 }), '还没有挑战成绩，完成一次挑战会记录最高分。');
  // 结算面板上的同一行读的是同一条记录。
  withGameDom(({ el }) => {
    const ui = createGameUI({});
    const session = createSession();
    startChallenge(session);
    recordDiscovery(session, 'silver');
    const result = challengeResult(finishChallenge(session));
    ui.showResult(result, { bestScore: 900, bestStars: 3, bestTime: 60 });
    assert.equal(el('challenge-best').textContent, '最高分 900 ★★★ · 最快完成 60 秒');
    assert.equal(el('result-score').textContent, String(result.score), '本局分数与最佳记录分开展示');
  });
});

test('the HUD pause button is offered while free roam or a challenge is running', () => {
  withGameDom(({ el }) => {
    let pauses = 0;
    const ui = createGameUI({ actions: { pause: () => { pauses += 1; } } });
    const session = createSession();
    ui.showMenu(null);
    ui.update(session);
    assert.equal(el('pause-button').hidden, true, 'the menu does not offer a pause button');

    startFreeRoam(session);
    ui.update(session);
    assert.equal(el('pause-button').hidden, false, 'free roam shows the pause button');
    assert.equal(el('challenge-hud').hidden, true, 'free roam still has no challenge HUD');

    pauseSession(session);
    ui.update(session);
    assert.equal(el('pause-button').hidden, true, 'the pause panel replaces the button while paused');
    assert.equal(el('pause-panel').hidden, false, 'the pause panel is shown while paused');
    resumeSession(session);
    ui.update(session);
    assert.equal(el('pause-button').hidden, false, 'resuming brings the pause button back');
    assert.equal(el('pause-panel').hidden, true);

    startChallenge(session);
    ui.update(session);
    assert.equal(el('pause-button').hidden, false, 'the challenge shows the pause button');
    assert.equal(el('challenge-hud').hidden, false);
    pauseSession(session);
    ui.update(session);
    assert.equal(el('pause-panel').hidden, false);
    resumeSession(session);
    ui.update(session);
    assert.equal(el('pause-button').hidden, false);

    finishChallenge(session);
    ui.update(session);
    assert.equal(el('pause-button').hidden, true, 'the result screen hides the pause button');

    // 按钮真实点击回调：交给 actions.pause（与 Escape / P 走同一个 pauseRun）。
    for (const handler of el('pause-button').listeners.click) handler({ preventDefault() {} });
    assert.equal(pauses, 1);
  });
});

test('the HUD pause button is also offered while a fish trail is running', () => {
  withGameDom(({ el }) => {
    const ui = createGameUI({});
    const session = createSession();
    startTrail(session, 'coast');
    ui.update(session);
    assert.equal(el('pause-button').hidden, false);
    assert.equal(el('challenge-hud').hidden, true);
    pauseSession(session);
    ui.update(session);
    assert.equal(el('pause-panel').hidden, false);
    resumeSession(session);
    ui.update(session);
    assert.equal(el('pause-button').hidden, false);
  });
});

test('success results list score detail, elapsed time and the time bonus', () => {
  const session = createSession();
  startChallenge(session);
  recordDiscovery(session, 'silver');
  const result = challengeResult(finishChallenge(session));
  assert.equal(resultTitle(result), '挑战失败');
  assert.equal(resultTitle({ ...result, success: true }), '挑战成功');
  assert.match(resultSubtitle({ success: true }), /发现与赶鱼/);
  assert.match(resultSubtitle({ success: false }), /再来一次/);
  const rows = resultDetailRows({
    success: true,
    discoveredCount: 2,
    herdSuccess: true,
    elapsed: 88.4,
    remaining: 92,
    timeBonus: 184,
    failedGoalLabels: [],
  });
  assert.deepEqual(rows.map(row => row.label), ['本局发现鱼种', '赶鱼入湾', '完成耗时', '剩余时间奖励']);
  assert.equal(rows[0].value, '2/5');
  assert.equal(rows[1].value, '已完成');
  assert.equal(rows[2].value, '88.4 秒');
  assert.equal(rows[3].value, '184 分（剩余 92 秒 × 2）');
});

test('failed results name the missing goals instead of only saying game over', () => {
  const rows = resultDetailRows({
    success: false,
    discoveredCount: 1,
    herdSuccess: false,
    elapsed: 180,
    remaining: 0,
    timeBonus: 0,
    failedGoalLabels: ['赶鱼入湾'],
  });
  assert.deepEqual(rows.map(row => row.label), ['本局发现鱼种', '赶鱼入湾', '未完成目标']);
  assert.equal(rows[2].value, '赶鱼入湾');
  assert.deepEqual(resultDetailRows(null), []);
});

// ---------- R6B-POST：声音按钮三态与四按钮同步 ----------

test('formatSoundButton / soundButtonRuntime expose the three sound states and runtime data', () => {
  // 偏好关
  assert.equal(formatSoundButton({ preferenceEnabled: false, runtimeStatus: 'idle', isAudible: false }), '声音：关');
  assert.equal(soundButtonRuntime({ preferenceEnabled: false, runtimeStatus: 'idle', isAudible: false }), 'off');
  // 偏好开但尚未激活/上下文暂停
  assert.equal(formatSoundButton({ preferenceEnabled: true, runtimeStatus: 'idle', engineStatus: 'idle', isAudible: false }), '声音待激活（点击开启）');
  assert.equal(formatSoundButton({ preferenceEnabled: true, runtimeStatus: 'suspended', engineStatus: 'running', isAudible: false }), '声音暂停（点击恢复）');
  // 偏好开且可播
  assert.equal(formatSoundButton({ preferenceEnabled: true, runtimeStatus: 'running', isAudible: true }), '声音：开');
  assert.equal(soundButtonRuntime({ preferenceEnabled: true, runtimeStatus: 'running', isAudible: true }), 'running');
  // 上下文可播但引擎链故障：结果/发现音仍可用，显示独立降级文案
  assert.equal(formatSoundButton({ preferenceEnabled: true, runtimeStatus: 'running', engineStatus: 'unavailable', engineError: 'engine:Error:boom', isAudible: true }), '声音：开（引擎音不可用）');
  // 偏好开但运行时不可用
  assert.equal(formatSoundButton({ preferenceEnabled: true, runtimeStatus: 'unavailable', isAudible: false }), '声音不可用（点击关闭）');
  assert.equal(soundButtonRuntime({ preferenceEnabled: true, runtimeStatus: 'unavailable', isAudible: false }), 'unavailable');
  // 兼容旧取证字段（无 preferenceEnabled 时用 enabled）
  assert.equal(formatSoundButton({ enabled: true, runtimeStatus: 'running', isAudible: true }), '声音：开');
  assert.equal(formatSoundButton({ enabled: false }), '声音：关');
  // 缺失状态 → 关
  assert.equal(formatSoundButton(null), '声音：关');
  assert.equal(soundButtonRuntime(null), 'off');
});

test('updateAudioState synchronizes all four sound buttons: text, aria-pressed, data-muted, data-runtime, class', () => {
  withGameDom(({ el }) => {
    const ui = createGameUI({ actions: {} });
    const ids = ['sound-toggle', 'menu-sound', 'pause-sound', 'result-sound'];
    const snapshot = id => ({
      text: el(id).textContent,
      pressed: el(id).attributes['aria-pressed'],
      muted: el(id).dataset.muted,
      runtime: el(id).dataset.runtime,
      on: el(id).classList.on.has('is-on'),
    });
     // 1) 偏好开 + idle → 声音待激活（点击开启）
     ui.updateAudioState({ preferenceEnabled: true, runtimeStatus: 'idle', engineStatus: 'idle', isAudible: false });
     for (const id of ids) {
       assert.deepEqual(snapshot(id), { text: '声音待激活（点击开启）', pressed: 'true', muted: 'false', runtime: 'idle', on: true }, `${id} idle state`);
     }
     // 2) 偏好开 + running → 声音：开
     ui.updateAudioState({ preferenceEnabled: true, runtimeStatus: 'running', isAudible: true });
    for (const id of ids) {
      assert.deepEqual(snapshot(id), { text: '声音：开', pressed: 'true', muted: 'false', runtime: 'running', on: true }, `${id} audible state`);
    }
     // 3) 偏好开 + running 但引擎故障 → 声音：开（引擎音不可用）
     ui.updateAudioState({ preferenceEnabled: true, runtimeStatus: 'running', engineStatus: 'unavailable', isAudible: true });
     for (const id of ids) {
       assert.equal(snapshot(id).text, '声音：开（引擎音不可用）', `${id} engine-unavailable state`);
       assert.equal(snapshot(id).runtime, 'running');
       assert.equal(snapshot(id).pressed, 'true');
     }
     // 4) 偏好开 + unavailable → 声音不可用（点击关闭），aria-pressed 仍 true
     ui.updateAudioState({ preferenceEnabled: true, runtimeStatus: 'unavailable', isAudible: false });
    for (const id of ids) {
      assert.deepEqual(snapshot(id), { text: '声音不可用（点击关闭）', pressed: 'true', muted: 'false', runtime: 'unavailable', on: true }, `${id} unavailable state`);
    }
     // 5) 偏好关 → 声音：关
    ui.updateAudioState({ preferenceEnabled: false, runtimeStatus: 'idle', isAudible: false });
    for (const id of ids) {
      assert.deepEqual(snapshot(id), { text: '声音：关', pressed: 'false', muted: 'true', runtime: 'off', on: false }, `${id} off state`);
    }
     // 6) 仅 runtime 变化（running ↔ suspended）也要刷新 data-runtime 与文案
     ui.updateAudioState({ preferenceEnabled: true, runtimeStatus: 'suspended', isAudible: false });
     for (const id of ids) {
       assert.equal(snapshot(id).text, '声音暂停（点击恢复）', `${id} suspended text`);
      assert.equal(snapshot(id).runtime, 'suspended', `${id} data-runtime follows runtimeStatus despite same text`);
      assert.equal(snapshot(id).pressed, 'true');
    }
    // 5) 无变化时不重复写 DOM
    const before = el('sound-toggle').textContent;
    ui.updateAudioState({ preferenceEnabled: true, runtimeStatus: 'suspended', isAudible: false });
    assert.equal(el('sound-toggle').textContent, before);
  });
});

test('all four sound buttons route clicks to the single toggleSound action', () => {
  withGameDom(({ el }) => {
    let toggles = 0;
    createGameUI({ actions: { toggleSound: () => { toggles += 1; } } });
    for (const id of ['sound-toggle', 'menu-sound', 'pause-sound', 'result-sound']) {
      for (const handler of el(id).listeners.click ?? []) handler({ preventDefault() {} });
    }
    assert.equal(toggles, 4, 'each of the four sound buttons calls toggleSound once');
  });
});

test('overlays expose dialog semantics and the page keeps browser zoom available', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/);
  assert.doesNotMatch(html, /user-scalable\s*=\s*no|max(?:imum)?-scale\s*=\s*1/);
  assert.match(html, /id="main-menu"[^>]*role="dialog"[^>]*aria-modal="true"[^>]*aria-labelledby="menu-title"/);
  assert.match(html, /id="pause-panel"[^>]*role="dialog"[^>]*aria-modal="true"[^>]*aria-labelledby="pause-title"/);
  assert.match(html, /id="result-panel"[^>]*role="dialog"[^>]*aria-modal="true"[^>]*aria-labelledby="result-title"/);
});

test('dialog focus enters the active overlay, wraps on Tab, and restores the opener', () => {
  withGameDom(({ el, dispatch }) => {
    const opener = el('pause-button');
    opener.focus();
    const ui = createGameUI({});

    ui.showMenu(null);
    assert.equal(globalThis.document.activeElement, el('menu-career'), 'menu focuses its first action');
    assert.equal(el('game-hud').inert, true);
    assert.equal(el('game-canvas').inert, true);

    el('menu-sound').focus();
    dispatch({ key: 'Tab', shiftKey: false, preventDefault() {} });
    assert.equal(globalThis.document.activeElement, el('menu-career'), 'Tab wraps from the last menu action');

    ui.showResult({ success: true, score: 10, stars: 1, discoveredCount: 1, herdSuccess: true, elapsed: 5, remaining: 175, timeBonus: 350 });
    assert.equal(globalThis.document.activeElement, el('result-again'), 'switching overlays moves focus without restoring to the opener');
    assert.equal(el('main-menu').hidden, true);
    dispatch({ key: 'Tab', shiftKey: true, preventDefault() {} });
    assert.equal(document.activeElement, el('result-sound'), 'Shift+Tab wraps inside the new dialog');

    ui.update({ state: 'freeRoam', mode: 'freeRoam' });
    assert.equal(globalThis.document.activeElement, opener, 'closing the overlay restores focus to the opener');
    assert.equal(el('game-hud').inert, false);
    assert.equal(el('game-canvas').inert, false);
  });
});

test('an inert app leaves the startup retry button and its keyboard navigation alone', () => {
  withGameDom(({ el, dispatch }) => {
    const menu = el('main-menu');
    const retry = { id: 'startup-retry' };
    document.activeElement = retry;
    menu.closest = selector => selector.includes('[inert]') ? el('app') : null;
    const ui = createGameUI();
    ui.showMenu();
    assert.equal(document.activeElement, retry, 'do not move focus behind the startup overlay');
    dispatch({ key: 'Tab', preventDefault() { assert.fail('cannot trap Tab behind the startup overlay'); } });
  });
});

test('返回主菜单时保留经典菜单并聚焦摘要，Escape 收起子项并恢复可见焦点', () => {
  withGameDom(({ el, dispatch }) => {
    const ui = createGameUI();
    ui.showMenu();
    const classic = el('menu-classic');
    const toggle = el('menu-classic-toggle');
    assert.ok(classic && toggle, '主菜单提供经典折叠项');
    classic.open = true;
    el('menu-free').focus();
    ui.hideMenu();
    assert.equal(document.activeElement, el('game-canvas'));
    ui.showMenu();
    assert.equal(classic.open, true);
    assert.equal(document.activeElement, toggle);
    el('menu-offshore-loop').focus();
    let prevented = false;
    dispatch({ key: 'Escape', preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(classic.open, false);
    assert.equal(document.activeElement, toggle);
  });
});

test('pause captures focus before hiding its opener and frame updates do not steal it back', () => {
  withGameDom(({ el, dispatch }) => {
    const ui = createGameUI();
    const session = createSession();
    ui.showMenu();
    startChallenge(session);
    ui.hideMenu();
    ui.update(session);
    assert.equal(document.activeElement, el('game-canvas'), 'first run has no previous gameplay opener');
    el('pause-button').focus();
    pauseSession(session);
    ui.update(session);
    assert.equal(document.activeElement, el('pause-resume'));
    el('pause-menu').focus();
    ui.update(session);
    assert.equal(document.activeElement, el('pause-menu'));
    el('pause-sound').disabled = true;
    let prevented = false;
    dispatch({ key: 'Tab', preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(document.activeElement, el('pause-resume'), 'disabled tail is skipped');
    resumeSession(session);
    ui.update(session);
    assert.equal(document.activeElement, el('pause-button'));
    el('sound-toggle').focus();
    pauseSession(session);
    ui.update(session);
    el('sound-toggle').hidden = true;
    resumeSession(session);
    ui.update(session);
    assert.equal(document.activeElement, el('game-canvas'), 'a stale or hidden opener is not focused');
    ui.dispose();
    dispatch({ key: 'Tab', preventDefault() { assert.fail('no focus trap after dispose'); } });
  });
});

test('narrow layouts keep challenge controls above touch keys and make short landscape dialogs scrollable', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  const dock = html.match(/<div class="hud-dock">[\s\S]*?<\/section>\s*<\/div>/)?.[0] ?? '';
  assert.match(dock, /id="challenge-hud"[\s\S]*class="touch-controls"/);
  assert.match(styles, /#game-canvas\s*\{[^}]*touch-action:\s*pinch-zoom/);
  for (const side of ['top', 'right', 'bottom', 'left']) {
    assert.ok(styles.includes(`env(safe-area-inset-${side},`), `missing ${side} safe area`);
  }
  const mobile = styles.slice(styles.indexOf('@media (max-width: 700px)'));
  assert.match(mobile, /#game-hud\s*\{[^}]*display:\s*grid/);
  assert.match(mobile, /\.hud-dock\s*\{[^}]*display:\s*grid/);
  for (const cls of ['touch-controls', 'hud-challenge', 'codex-panel', 'pause-button']) {
    assert.ok(new RegExp(`\\.${cls}\\s*\\{[^}]*position:\\s*static`).test(mobile), `${cls} must take part in mobile layout`);
  }
  assert.match(styles, /@media \(max-height: 520px\) and \(orientation: landscape\)/);
  assert.match(styles, /\.menu-panel\s*\{[^}]*overflow-y:\s*auto/);
  assert.equal(styles.match(/^\.overlay\s*\{/gm).length, 1, 'duplicate overlay rules must not override each other');
});
