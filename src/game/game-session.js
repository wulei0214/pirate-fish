// PIRATE-FISH-R6-A：游戏会话领域状态机（纯函数）。
// 只保存游戏规则与会话状态：不引用 three.js、页面全局对象、浏览器存储或性能计时器。
// 时间推进由调用方以真实经过秒数驱动（main.js 用 rAF 时间戳计算）。

export const CHALLENGE_DURATION_SECONDS = 180;

// 集中式计分参数（第一版初始平衡；后续调整只改这里）。
export const CHALLENGE_SCORING = Object.freeze({
  discovery: 100,
  herd: 250,
  perSecond: 2,
});

// 星级阈值（分）。
export const STAR_THRESHOLDS = Object.freeze({ one: 350, two: 550, three: 750 });

export const CHALLENGE_GOALS = Object.freeze(['discovery', 'herd']);
export const CHALLENGE_GOAL_LABELS = Object.freeze({ discovery: '发现至少一种鱼', herd: '赶鱼入湾' });

const KNOWN_SPECIES = new Set(['silver', 'yellow', 'pink', 'indigo', 'orange']);

function clampInt(value, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.min(Math.floor(value), max);
}

// 本局独立的图鉴观察状态（与永久图鉴完全分离）。
export function createRunCodex() {
  return { discovered: [], progress: {}, targetSchoolId: null, targetSpeciesId: null };
}

export function createSession() {
  return {
    state: 'menu',
    mode: null,
    trailId: null,
    resumedMode: null,
    remaining: CHALLENGE_DURATION_SECONDS,
    elapsed: 0,
    discovered: [],
    herdSuccess: false,
    success: false,
    result: null,
    score: 0,
    timeBonus: 0,
    stars: 0,
    finishedElapsed: null,
    finishedRemaining: null,
    herdElapsed: null,
  };
}

export function isInputEnabled(session) {
  return Boolean(session) && (session.state === 'freeRoam' || session.state === 'challenge' || session.state === 'trail');
}

export function isSimulationRunning(session) {
  return isInputEnabled(session);
}

function resetRunFields(session) {
  session.remaining = CHALLENGE_DURATION_SECONDS;
  session.elapsed = 0;
  session.discovered = [];
  session.herdSuccess = false;
  session.success = false;
  session.result = null;
  session.score = 0;
  session.timeBonus = 0;
  session.stars = 0;
  session.finishedElapsed = null;
  session.finishedRemaining = null;
  session.herdElapsed = null;
  session.resumedMode = null;
  session.trailId = null;
}

export function startFreeRoam(session) {
  resetRunFields(session);
  session.state = 'freeRoam';
  session.mode = 'freeRoam';
  return session;
}

export function startChallenge(session) {
  resetRunFields(session);
  session.state = 'challenge';
  session.mode = 'challenge';
  return session;
}

export function startTrail(session, trailId) {
  resetRunFields(session);
  session.state = 'trail';
  session.mode = 'trail';
  session.trailId = typeof trailId === 'string' && trailId ? trailId : null;
  return session;
}

export function leaveTrail(session) {
  if (session?.state !== 'trail') return false;
  session.state = 'freeRoam';
  session.mode = 'freeRoam';
  session.trailId = null;
  return true;
}

export function pauseSession(session) {
  if (!session || (session.state !== 'freeRoam' && session.state !== 'challenge' && session.state !== 'trail')) return false;
  session.resumedMode = session.state;
  session.state = 'paused';
  return true;
}

export function resumeSession(session) {
  if (!session || session.state !== 'paused') return false;
  session.state = session.resumedMode === 'challenge'
    ? 'challenge'
    : session.resumedMode === 'trail' ? 'trail' : 'freeRoam';
  session.mode = session.state;
  session.resumedMode = null;
  return true;
}

// 记录本局首次发现：每种鱼每局只计一次；成功局/结算后不再计分。
export function recordDiscovery(session, speciesId) {
  if (!session || session.state !== 'challenge' || session.success || session.result) return false;
  if (!KNOWN_SPECIES.has(speciesId) || session.discovered.includes(speciesId)) return false;
  session.discovered.push(speciesId);
  session.score += CHALLENGE_SCORING.discovery;
  // 先赶鱼成功后才发现鱼种：两条主要目标此时都达成，立即结算（与“先发现后赶鱼”同等待遇与时间奖励）。
  if (session.herdSuccess && !session.result) finishChallenge(session);
  return true;
}

// 只在真实 herd-success 事件发生时调用；每局只奖励一次。
export function recordHerdSuccess(session, { elapsed = null } = {}) {
  if (!session || session.state !== 'challenge' || session.herdSuccess || session.result) return false;
  session.herdSuccess = true;
  // elapsed 是赶鱼阶段自身的用时（仅作记录）；“完成耗时 / bestTime”取整局挑战经过时间。
  if (Number.isFinite(elapsed) && elapsed >= 0) session.herdElapsed = elapsed;
  session.score += CHALLENGE_SCORING.herd;
  const achieved = session.discovered.length >= 1;
  session.success = achieved;
  // 两个主要目标都在时，赶鱼成功即立刻结算（剩余时间奖励与星级）。
  if (achieved) finishChallenge(session);
  return true;
}

// 以真实经过秒数推进挑战（main.js 用 rAF 时间差，不受物理 dt 钳制影响）。
// 返回 true 表示本次推进触发了结算（成功或超时失败）。
export function tickChallenge(session, seconds) {
  if (!session || session.state !== 'challenge') return false;
  const step = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  if (step <= 0) return false;
  session.elapsed += step;
  session.remaining = Math.max(0, CHALLENGE_DURATION_SECONDS - session.elapsed);
  if (session.success) return finishChallenge(session).success;
  if (session.remaining > 0) return false;
  finishChallenge(session);
  return true;
}

export function finishChallenge(session) {
  // 进入 result 后再次调用（例如结算帧被重复触发）不得重复发放剩余时间奖励或重复计分。
  if (!session || session.state !== 'challenge') return session || null;
  const succeeded = session.discovered.length >= 1 && session.herdSuccess;
  session.success = succeeded;
  session.result = succeeded ? 'success' : 'failure';
  session.state = 'result';
  session.resumedMode = null;
  session.finishedRemaining = session.remaining;
  // 成功结算发生在赶鱼成功的那一帧：此时 session.elapsed 就是整局挑战完成耗时。
  session.finishedElapsed = session.elapsed;
  if (succeeded) {
    session.timeBonus = clampInt(session.finishedRemaining) * CHALLENGE_SCORING.perSecond;
    session.score += session.timeBonus;
  } else {
    session.timeBonus = 0;
    // 任务书 §6.1：失败局只保留已取得的发现分数，不发赶鱼奖励与剩余时间奖励。
    session.score = session.discovered.length * CHALLENGE_SCORING.discovery;
  }
  session.stars = succeeded ? starsFor(session.score) : 0;
  return session;
}

// 结算展示：得分明细与未完成目标。
export function challengeResult(session) {
  const succeeded = session.result === 'success';
  const failedGoals = CHALLENGE_GOALS.filter(goal => (goal === 'discovery' ? session.discovered.length < 1 : !session.herdSuccess));
  return {
    state: session.state,
    result: session.result,
    success: succeeded,
    score: session.score,
    stars: session.stars,
    discovered: [...session.discovered],
    discoveredCount: session.discovered.length,
    herdSuccess: session.herdSuccess,
    elapsed: session.finishedElapsed,
    remaining: session.finishedRemaining,
    timeBonus: session.timeBonus,
    failedGoals,
    failedGoalLabels: failedGoals.map(goal => CHALLENGE_GOAL_LABELS[goal]),
    goals: CHALLENGE_GOALS.map(goal => ({
      id: goal,
      label: CHALLENGE_GOAL_LABELS[goal],
      done: goal === 'discovery' ? session.discovered.length >= 1 : session.herdSuccess,
    })),
  };
}

export function scoreOf(session) {
  return session ? clampInt(session.score) : 0;
}

export function starsFor(score) {
  const value = Number.isFinite(score) ? score : 0;
  if (value >= STAR_THRESHOLDS.three) return 3;
  if (value >= STAR_THRESHOLDS.two) return 2;
  if (value >= STAR_THRESHOLDS.one) return 1;
  return 0;
}

export function backToMenu(session) {
  if (!session) return false;
  resetRunFields(session);
  session.state = 'menu';
  session.mode = null;
  session.resumedMode = null;
  return true;
}
