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
  startTrail,
  leaveTrail,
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
import { createCodexState, FISH_SPECIES, resetCodexObservation, stepObservation } from '../src/game/gameplay.js';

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

test('menu can start a named fish trail and pause/resume it without losing the route', () => {
  const session = createSession();
  startTrail(session, 'coast');
  assert.equal(session.state, 'trail');
  assert.equal(session.mode, 'trail');
  assert.equal(session.trailId, 'coast');
  assert.equal(isInputEnabled(session), true);
  assert.equal(isSimulationRunning(session), true);
  assert.equal(pauseSession(session), true);
  assert.equal(session.state, 'paused');
  assert.equal(session.resumedMode, 'trail');
  assert.equal(session.trailId, 'coast');
  assert.equal(resumeSession(session), true);
  assert.equal(session.state, 'trail');
  assert.equal(session.trailId, 'coast');
  backToMenu(session);
  assert.equal(session.trailId, null);
});

test('结束寻踪只对当前航线有效，退出后暂停继续不再带回旧航线', () => {
  const session = startTrail(createSession(), 'offshore');
  pauseSession(session);
  assert.equal(leaveTrail(session), false);
  assert.equal(session.trailId, 'offshore');
  resumeSession(session);
  assert.equal(leaveTrail(session), true);
  assert.equal(session.trailId, null);
  assert.equal(session.mode, 'freeRoam');
  assert.equal(isInputEnabled(session), true);
  assert.equal(isSimulationRunning(session), true);
  pauseSession(session);
  resumeSession(session);
  assert.equal(session.state, 'freeRoam');
  startChallenge(session);
  tickChallenge(session, 10);
  assert.equal(leaveTrail(session), false);
  assert.equal(session.state, 'challenge');
  assert.equal(session.remaining, 170);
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

// R6-A 终审整改：两种模式共用同一套暂停/继续（HUD 按钮、P、Escape），继续时回到原模式。
test('pausing keeps the whole run so resuming returns to exactly the mode that was paused', () => {
  for (const [label, start, mode] of [['free roam', startFreeRoam, 'freeRoam'], ['challenge', startChallenge, 'challenge']]) {
    const session = createSession();
    start(session);
    if (mode === 'challenge') {
      recordDiscovery(session, 'silver');
      tickChallenge(session, 42.5);
    }
    const snapshot = { ...session };
    assert.equal(pauseSession(session), true);
    assert.equal(session.state, 'paused');
    assert.equal(session.resumedMode, mode);
    assert.equal(session.mode, mode, `${label}: the mode is kept while paused`);
    assert.equal(isInputEnabled(session), false, `${label}: no driving input while paused`);
    assert.equal(isSimulationRunning(session), false, `${label}: the world is frozen while paused`);
    assert.deepEqual({ ...session, state: snapshot.state, resumedMode: snapshot.resumedMode }, snapshot, `${label}: pausing changes nothing else in the run`);
    assert.equal(pauseSession(session), false, 'an already paused session cannot be paused twice');

    assert.equal(resumeSession(session), true);
    assert.equal(session.state, mode, `${label}: resume returns to the mode that was paused`);
    assert.equal(session.mode, mode);
    assert.equal(session.resumedMode, null);
    assert.equal(isInputEnabled(session), true);
    assert.deepEqual(session, snapshot, `${label}: the run continues with the same score, discoveries and clock`);

    backToMenu(session);
    assert.equal(session.state, 'menu');
    assert.equal(isInputEnabled(session), false, `${label}: no driving input on the menu`);
    assert.equal(pauseSession(session), false, 'the menu cannot be paused');
  }
  const finished = createSession();
  startChallenge(finished);
  recordDiscovery(finished, 'pink');
  recordHerdSuccess(finished, { elapsed: 10 });
  assert.equal(finished.state, 'result');
  assert.equal(isInputEnabled(finished), false, 'no driving input on the result screen');
  assert.equal(pauseSession(finished), false, 'the result screen cannot be paused');
});

test('the challenge observes into its own run codex even for species the permanent codex already has', () => {
  const calm = (id, x, z) => ({ id, x, z, count: 15, alert: 0, flee: 0 });
  const silverSchool = calm(0, -39, 32);
  const boatAtSilver = { x: -39, z: 32, speed: 0 };
  // 永久图鉴里早已有银光鱼；上一局自由巡航还对阳光黄（1 号群）观察到一半。
  const permanent = createCodexState({ discovered: ['silver'] });
  stepObservation(permanent, 1.2, { boat: { x: -4, z: 11, speed: 0 }, schools: [calm(1, -4, 11)] });
  assert.equal(permanent.targetSchoolId, 1, 'the previous free roam run left halfway progress');
  const permanentBefore = JSON.stringify(permanent);

  const session = createSession();
  startChallenge(session);
  const run = createRunCodex();
  assert.deepEqual(run.discovered, [], 'the run starts with nothing discovered');
  assert.deepEqual(stepObservation(run, 2.4, { boat: boatAtSilver, schools: [silverSchool] }), [], 'the run needs its own full 2.5 s');
  const events = stepObservation(run, 0.2, { boat: boatAtSilver, schools: [silverSchool] });
  assert.deepEqual(events.map(event => event.speciesId), ['silver'], 'the already unlocked species is observed again this run');
  assert.equal(recordDiscovery(session, events[0].speciesId), true);
  assert.equal(session.score, CHALLENGE_SCORING.discovery, 'the run discovery pays the run reward');
  assert.deepEqual(session.discovered, ['silver']);
  assert.equal(JSON.stringify(permanent), permanentBefore, 'observing in the challenge does not touch the free roam codex');

  // 回到新一局自由巡航：上一局的观察进度清零，永久图鉴原样保留。
  resetCodexObservation(permanent);
  assert.deepEqual(permanent.discovered, ['silver']);
  assert.equal(permanent.targetSchoolId, null);
  assert.deepEqual(permanent.progress, {});
});

test('session module stays free of three.js, DOM and storage globals', () => {
  const source = readFileSync(new URL('../src/game/game-session.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from 'three'/);
  assert.doesNotMatch(source, /document\.|window\.|localStorage|performance\./);
  assert.match(source, /CHALLENGE_DURATION_SECONDS/);
});
