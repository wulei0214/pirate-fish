import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatChallengeClock,
  formatMenuBest,
  formatStars,
  resultDetailRows,
  resultSubtitle,
  resultTitle,
} from '../src/game/game-ui.js';
import { challengeResult, createSession, startChallenge, recordDiscovery, finishChallenge } from '../src/game/game-session.js';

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
