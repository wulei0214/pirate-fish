// PIRATE-FISH-R6-A：挑战最高分存档（独立键，与永久图鉴 haidao.codex.v1 完全分离）。
// 纯函数：不引用 three.js / DOM；storage 由调用方注入（默认 globalThis.localStorage）。

export const CHALLENGE_STORAGE_KEY = 'haidao.challenge.v1';
export const CHALLENGE_STORE_VERSION = 1;
const MAX_SCORE = 1000000;
const MAX_TIME = 100000;

export function emptyChallengeBest() {
  return { version: CHALLENGE_STORE_VERSION, bestScore: 0, bestStars: 0, bestTime: null };
}

function finiteInt(value, { min = 0, max = MAX_SCORE } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

export function parseChallengeBest(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return emptyChallengeBest();
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return emptyChallengeBest();
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return emptyChallengeBest();
  const bestScore = finiteInt(data.bestScore);
  if (bestScore === null) return emptyChallengeBest();
  const bestStarsRaw = finiteInt(data.bestStars, { max: 3 });
  const bestStars = bestStarsRaw === null ? 0 : bestStarsRaw;
  return { version: CHALLENGE_STORE_VERSION, bestScore, bestStars, bestTime: wholeSeconds(data.bestTime) };
}

// 完成时间：正的有限秒数，向下取整到整秒；缺失、非数值、0、负值与不足 1 秒都算“没有有效时间”。
function wholeSeconds(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const whole = Math.floor(value);
  return whole <= 0 ? null : Math.min(MAX_TIME, whole);
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadChallengeBest(storage) {
  try {
    const target = resolveStorage(storage);
    if (!target || typeof target.getItem !== 'function') return emptyChallengeBest();
    return parseChallengeBest(target.getItem(CHALLENGE_STORAGE_KEY));
  } catch {
    return emptyChallengeBest();
  }
}

export function saveChallengeBest(record, storage) {
  try {
    const target = resolveStorage(storage);
    if (!target || typeof target.setItem !== 'function') return false;
    const bestScore = finiteInt(record?.bestScore) ?? 0;
    const bestStars = Math.min(3, finiteInt(record?.bestStars, { max: 3 }) ?? 0);
    const payload = {
      version: CHALLENGE_STORE_VERSION,
      bestScore,
      bestStars,
      bestTime: wholeSeconds(record?.bestTime),
    };
    target.setItem(CHALLENGE_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

// 只有成功的挑战才可能刷新最佳；失败不覆盖。
// bestScore / bestStars（最高分及其星级）与 bestTime（成功挑战中最短的整局完成时间）是两条独立记录：
// 分数更高才刷新最高分，完成更快就刷新最快时间，互不绑定。
export function bestOf(previous, run = {}) {
  const base = previous && Number.isFinite(previous.bestScore) ? { ...emptyChallengeBest(), ...previous } : emptyChallengeBest();
  if (run && run.success === false) return base;
  const score = finiteInt(run?.score);
  if (score === null || score <= 0) return base;
  const elapsed = wholeSeconds(run?.elapsed);
  const baseTime = wholeSeconds(base.bestTime);
  const higher = score > base.bestScore;
  const faster = elapsed !== null && (baseTime === null || elapsed < baseTime);
  if (!higher && !faster) return base;
  return {
    version: CHALLENGE_STORE_VERSION,
    bestScore: higher ? score : base.bestScore,
    bestStars: higher ? Math.min(3, finiteInt(run?.stars, { max: 3 }) ?? 0) : base.bestStars,
    bestTime: faster ? elapsed : baseTime,
  };
}
