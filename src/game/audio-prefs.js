// PIRATE-FISH-R6-B：声音偏好存档（独立键，默认关闭）。
// 纯函数：不引用 THREE/DOM；storage 由调用方注入（默认 globalThis.localStorage）。

export const AUDIO_STORAGE_KEY = 'haidao.audio.v1';
export const AUDIO_STORE_VERSION = 1;

export function emptyAudioPrefs() {
  return { version: AUDIO_STORE_VERSION, enabled: false };
}

export function parseAudioPrefs(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return emptyAudioPrefs();
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return emptyAudioPrefs();
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return emptyAudioPrefs();
  if (data.version !== undefined && data.version !== AUDIO_STORE_VERSION) return emptyAudioPrefs();
  if (typeof data.enabled !== 'boolean') return emptyAudioPrefs();
  return { version: AUDIO_STORE_VERSION, enabled: data.enabled };
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadAudioPrefs(storage) {
  try {
    const target = resolveStorage(storage);
    if (!target || typeof target.getItem !== 'function') return emptyAudioPrefs();
    return parseAudioPrefs(target.getItem(AUDIO_STORAGE_KEY));
  } catch {
    return emptyAudioPrefs();
  }
}

export function saveAudioPrefs(prefs, storage) {
  try {
    const target = resolveStorage(storage);
    if (!target || typeof target.setItem !== 'function') return false;
    const payload = { version: AUDIO_STORE_VERSION, enabled: prefs?.enabled === true };
    target.setItem(AUDIO_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}
