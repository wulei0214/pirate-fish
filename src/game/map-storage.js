import { CHALLENGE_STORAGE_KEY } from './challenge-store.js';
import { ECOLOGY_STORAGE_KEY } from './ecology-store.js';
import { CODEX_STORAGE_KEY } from './gameplay.js';

const CLASSIC_TRAIL_PREFIX = 'haidao.trail.v1.';

function releaseKey(key) {
  if (key === CHALLENGE_STORAGE_KEY) return 'haidao.challenge.v2';
  if (key.startsWith(CLASSIC_TRAIL_PREFIX)) return `haidao.trail.v2.${key.slice(CLASSIC_TRAIL_PREFIX.length)}`;
  if (key === CODEX_STORAGE_KEY) return 'haidao.map-a.codex.v1';
  if (key === ECOLOGY_STORAGE_KEY) return 'haidao.map-a.ecology.v1';
  return key;
}

// 独立选择存档模式。正式图仅改变键，沿用现有载荷格式和解析规则。
export function createMapStorage(mode = 'classic', stores = globalThis) {
  const preview = mode === 'map-a-preview';
  if (!preview && mode !== 'map-a' && mode !== 'classic') throw new RangeError('Unknown map storage mode');
  const storageName = preview ? 'sessionStorage' : 'localStorage';
  const keyFor = key => {
    if (preview) return `haidao.map-a-preview.${key}`;
    return mode === 'map-a' ? releaseKey(key) : key;
  };
  // 浏览器可能禁止访问存储，保留现有各存档模块对读写失败的处理。
  return {
    getItem: key => stores[storageName].getItem(keyFor(key)),
    setItem: (key, value) => stores[storageName].setItem(keyFor(key), value),
  };
}

// 正式图展示旧榜时复用既有解析器，返回的适配器没有写入能力。
export function createLegacyScoreStorage(stores = globalThis) {
  return {
    getItem(key) {
      if (key !== CHALLENGE_STORAGE_KEY && !key.startsWith(CLASSIC_TRAIL_PREFIX)) return null;
      return stores.localStorage.getItem(key);
    },
  };
}
