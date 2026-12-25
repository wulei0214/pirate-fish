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
  const bestTimeValue = data.bestTime === null || data.bestTime === undefined ? null : finiteInt(data.bestTime, { max: MAX_TIME });
  const bestTime = bestTimeValue === null ? null : bestTimeValue;
  if (typeof data.bestTime === 'number' && Number.isFinite(data.bestTime) && data.bestTime <= 0) {
    return { version: CHALLENGE_STORE_VERSION, bestScore, bestStars, bestTime: null };
  }
  return { version: CHALLENGE_STORE_VERSION, bestScore, bestStars, bestTime };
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
    const timeValue = finiteInt(record?.bestTime, { max: MAX_TIME });
    const payload = {
      version: CHALLENGE_STORE_VERSION,
      bestScore,
      bestStars,
      bestTime: timeValue === null ? null : timeValue,
    };
    target.setItem(CHALLENGE_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

// 只有成功的挑战才可能刷新最佳；失败不覆盖。
export function bestOf(previous, run = {}) {
  const base = previous && Number.isFinite(previous.bestScore) ? { ...emptyChallengeBest(), ...previous } : emptyChallengeBest();
  if (run && run.success === false) return base;
  const score = finiteInt(run?.score);
  if (score === null || score <= 0) return base;
  if (score <= base.bestScore) return base;
  return {
    version: CHALLENGE_STORE_VERSION,
    bestScore: score,
    bestStars: Math.min(3, finiteInt(run?.stars, { max: 3 }) ?? 0),
    bestTime: finiteInt(run?.elapsed, { max: MAX_TIME }),
  };
}
