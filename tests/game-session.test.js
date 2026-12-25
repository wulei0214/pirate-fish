import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CHALLENGE_DURATION_SECONDS,
  CHALLENGE_SCORING,
  STAR_THRESHOLDS,
  createSession,
  startFreeRoam,
  startChallenge,
  pauseSession,
  resumeSession,
  recordDiscovery,
  recordHerdSuccess,
  tickChallenge,
  finishChallenge,
  scoreOf,
  starsFor,
  challengeResult,
  backToMenu,
  isInputEnabled,
  isSimulationRunning,
  createRunCodex,
} from '../src/game/game-session.js';
import { FISH_SPECIES } from '../src/game/gameplay.js';

test('a fresh session opens on the menu with no countdown and no input', () => {
  const session = createSession();
  assert.equal(session.state, 'menu');
  assert.equal(session.mode, null);
  assert.equal(session.remaining, CHALLENGE_DURATION_SECONDS);
  assert.equal(CHALLENGE_DURATION_SECONDS, 180);
  assert.equal(isInputEnabled(session), false);
  assert.equal(isSimulationRunning(session), false);
  assert.equal(session.score, 0);
  assert.deepEqual(session.discovered, []);
});

test('menu can start free roam without a timer, and free roam can be paused back to itself', () => {
  const session = createSession();
  startFreeRoam(session);
  assert.equal(session.state, 'freeRoam');
  assert.equal(session.mode, 'freeRoam');
  assert.equal(isInputEnabled(session), true);
  assert.equal(isSimulationRunning(session), true);
  assert.equal(tickChallenge(session, 1), false, 'free roam has no challenge countdown');
  assert.equal(session.remaining, CHALLENGE_DURATION_SECONDS);
  assert.equal(pauseSession(session), true);
  assert.equal(session.state, 'paused');
  assert.equal(isInputEnabled(session), false);
  assert.equal(isSimulationRunning(session), false);
  resumeSession(session);
  assert.equal(session.state, 'freeRoam', 'resume must restore the mode that was paused');
  assert.equal(isInputEnabled(session), true);
});

test('challenge counts the full 180 seconds with a real elapsed clock', () => {
  const session = createSession();
  startChallenge(session);
  assert.equal(session.state, 'challenge');
  assert.equal(session.remaining, 180);
  for (let i = 0; i < 179; i += 1) assert.equal(tickChallenge(session, 1), false);
  assert.ok(Math.abs(session.remaining - 1) < 1e-9);
  assert.equal(tickChallenge(session, 1), true, 'the 180th second ends the challenge');
  assert.equal(session.remaining, 0);
  assert.equal(session.state, 'result');
  assert.equal(session.result, 'failure');
});

test('pause freezes the challenge countdown and resumes into the challenge', () => {
  const session = createSession();
  startChallenge(session);
  tickChallenge(session, 30);
  assert.ok(Math.abs(session.remaining - 150) < 1e-9);
  pauseSession(session);
  assert.equal(session.state, 'paused');
  assert.equal(session.remaining, 150);
  resumeSession(session);
  assert.equal(session.state, 'challenge');
  tickChallenge(session, 150);
  assert.equal(session.state, 'result');
});

test('only a discovery plus a real herd success can make the challenge succeed', () => {
  const noDiscovery = createSession();
  startChallenge(noDiscovery);
  recordHerdSuccess(noDiscovery, { elapsed: 20 });
  assert.equal(noDiscovery.success, false);
  assert.equal(noDiscovery.score, CHALLENGE_SCORING.herd);

  const noHerd = createSession();
  startChallenge(noHerd);
  recordDiscovery(noHerd, 'silver');
  assert.equal(noHerd.success, false);

  const both = createSession();
  startChallenge(both);
  recordDiscovery(both, 'silver');
  recordHerdSuccess(both, { elapsed: 40 });
  assert.equal(both.success, true);
  // 赶鱼成功发生在两个目标都达成时：立即结算，剩余 180 秒 × 2 分也计入。
  assert.equal(both.state, 'result');
  assert.equal(both.score, CHALLENGE_SCORING.discovery + CHALLENGE_SCORING.herd + 180 * CHALLENGE_SCORING.perSecond);
});

test('each species scores once per run even when observed again', () => {
  const session = createSession();
  startChallenge(session);
  assert.equal(recordDiscovery(session, 'yellow'), true);
  assert.equal(recordDiscovery(session, 'yellow'), false);
  assert.equal(session.score, CHALLENGE_SCORING.discovery);
  assert.equal(recordDiscovery(session, 'silver'), true);
  assert.equal(session.score, CHALLENGE_SCORING.discovery * 2);
  assert.equal(session.herdSuccess, false);
  assert.equal(recordDiscovery(session, 'unknown-species'), false);
});

test('time bonus is only granted on a successful run and counts whole remaining seconds', () => {
  const session = createSession();
  startChallenge(session);
  recordDiscovery(session, 'pink');
  tickChallenge(session, 30);
  recordHerdSuccess(session, { elapsed: 30 });
  // 两个目标都达成后 recordHerdSuccess 立即结算：剩余 150 秒整。
  assert.ok(Math.abs(session.remaining - 150) < 1e-9);
  assert.ok(Math.abs(session.finishedRemaining - 150) < 1e-9, 'the time bonus must use the remaining seconds at settlement');
  assert.ok(Math.abs(session.finishedElapsed - 30) < 1e-9, 'completion time is the whole challenge elapsed time, not the herd-phase elapsed time');
  assert.equal(session.herdElapsed, 30, 'the herd-phase elapsed time is kept separately');
  const finished = finishChallenge(session);
  assert.equal(finished.success, true);
  assert.equal(session.timeBonus, 150 * CHALLENGE_SCORING.perSecond);
  assert.equal(session.score, CHALLENGE_SCORING.discovery + CHALLENGE_SCORING.herd + 300);
  assert.equal(scoreOf(session), session.score);
});

test('a failed run keeps discovery points but grants no herd or time bonus', () => {
  const session = createSession();
  startChallenge(session);
  recordDiscovery(session, 'orange');
  tickChallenge(session, 180);
  // 只发现了一种鱼、没完成赶鱼：第 180 秒耗尽按失败结算。
  const result = challengeResult(session);
  assert.equal(session.state, 'result');
  assert.equal(session.result, 'failure');
  assert.equal(session.success, false);
  assert.equal(session.herdSuccess, false);
  assert.equal(result.timeBonus, 0);
  assert.equal(session.score, CHALLENGE_SCORING.discovery, 'discovery points survive, no herd or time bonus');
  assert.deepEqual(result.failedGoals, ['herd']);
});

test('a herd success without any discovery still ends as a failure at 180 seconds', () => {
  const session = createSession();
  startChallenge(session);
  recordHerdSuccess(session, { elapsed: 40 });
  assert.equal(session.success, false);
  tickChallenge(session, 180);
  assert.equal(session.result, 'failure');
  // 任务书 §6.1：失败局只保留发现分；本局没有发现，所以最终 0 分。
  assert.equal(session.score, 0, 'a failed run never pays the herd reward');
  assert.deepEqual(challengeResult(session).failedGoals, ['discovery']);
});

test('a discovery made after a herd success settles immediately with the time bonus', () => {
  const session = createSession();
  startChallenge(session);
  tickChallenge(session, 40);
  recordHerdSuccess(session, { elapsed: 5 });
  assert.equal(session.state, 'challenge', 'no discovery yet: the run keeps going');
  assert.equal(session.herdSuccess, true);
  tickChallenge(session, 10);
  assert.equal(recordDiscovery(session, 'silver'), true);
  assert.equal(session.state, 'result');
  assert.equal(session.result, 'success');
  assert.ok(Math.abs(session.remaining - 130) < 1e-9);
  assert.equal(session.timeBonus, 130 * CHALLENGE_SCORING.perSecond);
  assert.equal(session.score, CHALLENGE_SCORING.discovery + CHALLENGE_SCORING.herd + 260);
  assert.ok(Math.abs(session.finishedElapsed - 50) < 1e-9, 'completion time is the whole challenge elapsed time');
  assert.equal(session.herdElapsed, 5);
});

test('backToMenu clears the previous run from the session so the menu is a clean slate', () => {
  const session = createSession();
  startChallenge(session);
  recordDiscovery(session, 'pink');
  tickChallenge(session, 20);
  pauseSession(session);
  assert.equal(backToMenu(session), true);
  assert.equal(session.state, 'menu');
  assert.equal(session.mode, null);
  assert.equal(session.score, 0);
  assert.equal(session.elapsed, 0);
  assert.equal(session.remaining, 180);
  assert.deepEqual(session.discovered, []);
  assert.equal(session.herdSuccess, false);
  assert.equal(session.result, null);
});

test('stars follow the three published thresholds and clamp at three', () => {
  assert.equal(STAR_THRESHOLDS.one, 350);
  assert.equal(starsFor(0), 0);
  assert.equal(starsFor(349), 0);
  assert.equal(starsFor(350), 1);
  assert.equal(starsFor(549), 1);
  assert.equal(starsFor(550), 2);
  assert.equal(starsFor(749), 2);
  assert.equal(starsFor(750), 3);
  assert.equal(starsFor(99999), 3);
});

test('rewards cannot be collected twice after the run is settled', () => {
  const session = createSession();
  startChallenge(session);
  recordDiscovery(session, 'silver');
  finishChallenge(session);
  const initial = session.score;
  assert.equal(finishChallenge(session).score, initial, 'settling twice must not pay the time bonus twice');
  assert.equal(recordDiscovery(session, 'pink'), false);
  assert.equal(recordHerdSuccess(session, { elapsed: 1 }), false);
  assert.equal(tickChallenge(session, 5), false);
  assert.equal(session.score, initial);
});

test('result screens can restart the same mode or return to free roam/menu', () => {
  const session = createSession();
  startChallenge(session);
  recordDiscovery(session, 'silver');
  finishChallenge(session);
  const score = session.score;
  createRunCodex(session);
  startChallenge(session);
  assert.equal(session.state, 'challenge');
  assert.equal(session.remaining, 180);
  assert.equal(session.score, 0);
  assert.deepEqual(session.discovered, []);
  assert.notEqual(score, Infinity);

  finishChallenge(session);
  startFreeRoam(session);
  assert.equal(session.state, 'freeRoam');
  assert.equal(session.remaining, 180);

  pauseSession(session);
  assert.equal(backToMenu(session), true);
  assert.equal(session.state, 'menu');
  assert.equal(session.mode, null);
});

test('session module stays free of three.js, DOM and storage globals', () => {
  const source = readFileSync(new URL('../src/game/game-session.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from 'three'/);
  assert.doesNotMatch(source, /document\.|window\.|localStorage|performance\./);
  assert.match(source, /CHALLENGE_DURATION_SECONDS/);
});
