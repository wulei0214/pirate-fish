import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createGameUI,
  formatChallengeClock,
  formatMenuBest,
  formatStars,
  resultDetailRows,
  resultSubtitle,
  resultTitle,
} from '../src/game/game-ui.js';
import { challengeResult, createSession, finishChallenge, pauseSession, resumeSession, startChallenge, recordDiscovery, startFreeRoam } from '../src/game/game-session.js';

// R6-A 终审整改：暂停按钮在两种模式都显示。最小 DOM 桩按 index.html 的真实 id 集合造元素，
// 只实现 createGameUI 用到的属性与方法，不引入 jsdom 等新依赖。
function withGameDom(run) {
  const ids = [...readFileSync(new URL('../index.html', import.meta.url), 'utf8').matchAll(/id="([^"]+)"/g)].map(match => match[1]);
  const make = id => ({
    id,
    hidden: false,
    textContent: '',
    title: '',
    listeners: {},
    addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); },
    setAttribute() {},
    append() {},
    classList: { toggle() {} },
  });
  const elements = new Map(ids.map(id => [`#${id}`, make(id)]));
  const previous = globalThis.document;
  globalThis.document = {
    querySelector: selector => elements.get(selector) ?? null,
    createElement: () => make(''),
  };
  try {
    return run({ el: id => elements.get(`#${id}`) });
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
