// 玩法纯逻辑：鱼种表、图鉴观察进度、存档读写与手动驾驶按键。
// 只放纯函数和状态：不引用 three.js，也不直接读写 DOM。

// 5 种鱼，对应现有 6 个鱼群（鱼群编号见 fish-school.js 的 FISH_SCHOOL_CENTERS）。
export const FISH_SPECIES = Object.freeze([
  Object.freeze({ id: 'silver', name: '银光鱼', schools: Object.freeze([0, 4]) }),
  Object.freeze({ id: 'yellow', name: '阳光黄', schools: Object.freeze([1]) }),
  Object.freeze({ id: 'pink', name: '珊瑚粉', schools: Object.freeze([2]) }),
  Object.freeze({ id: 'indigo', name: '深海靛', schools: Object.freeze([3]) }),
  Object.freeze({ id: 'orange', name: '余烬橙', schools: Object.freeze([5]) }),
]);
export const CODEX_STORAGE_KEY = 'haidao.codex.v1';
export const EMPTY_SPECIES_LABEL = '？？？';

// 观察规则：船到鱼群实时中心 ≤ 10、船速 ≤ 1.8、该群没有 alert / flee 的鱼，连续 2.5 秒记为发现。
export const OBSERVE_RADIUS = 10;
export const OBSERVE_MAX_SPEED = 1.8;
export const OBSERVE_DURATION = 2.5;
export const OBSERVE_DECAY_RATE = 2;

// 手动驾驶只认 WASD 和方向键；B 等其它按键不能取消点击自动航行。
export const DRIVE_KEY_CODES = Object.freeze([
  'KeyA', 'KeyD', 'KeyW', 'KeyS',
  'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
]);

const SPECIES_BY_ID = new Map(FISH_SPECIES.map(species => [species.id, species]));
const SPECIES_BY_SCHOOL = new Map();
for (const species of FISH_SPECIES) {
  for (const school of species.schools) SPECIES_BY_SCHOOL.set(school, species);
}

function hasKey(keys, code) {
  if (!keys) return false;
  if (typeof keys.has === 'function') return keys.has(code);
  if (Array.isArray(keys)) return keys.includes(code);
  return false;
}

export function speciesForSchool(schoolId) {
  return SPECIES_BY_SCHOOL.get(schoolId) ?? null;
}

export function isManualDriving(keys) {
  return DRIVE_KEY_CODES.some(code => hasKey(keys, code));
}

export function manualMove(keys) {
  let moveX = 0;
  let moveZ = 0;
  if (hasKey(keys, 'KeyA') || hasKey(keys, 'ArrowLeft')) moveX -= 1;
  if (hasKey(keys, 'KeyD') || hasKey(keys, 'ArrowRight')) moveX += 1;
  if (hasKey(keys, 'KeyW') || hasKey(keys, 'ArrowUp')) moveZ -= 1;
  if (hasKey(keys, 'KeyS') || hasKey(keys, 'ArrowDown')) moveZ += 1;
  return { moveX, moveZ };
}

// ---------- 图鉴存档（localStorage） ----------

export function emptyCodex() {
  return { version: 1, discovered: [] };
}

function uniqueKnownSpecies(ids) {
  const discovered = [];
  for (const id of ids) {
    if (typeof id !== 'string' || discovered.includes(id) || !SPECIES_BY_ID.has(id)) continue;
    discovered.push(id);
  }
  return discovered;
}

// 解析存档字符串：坏了、缺字段、类型不对都按空记录处理；未知 id / 重复项会被清理。
export function parseCodex(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return emptyCodex();
  try {
    const data = JSON.parse(raw);
    const list = Array.isArray(data) ? data : (data && Array.isArray(data.discovered) ? data.discovered : []);
    return { version: 1, discovered: uniqueKnownSpecies(list) };
  } catch {
    return emptyCodex();
  }
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadCodex(storage) {
  try {
    const target = resolveStorage(storage);
    if (!target || typeof target.getItem !== 'function') return emptyCodex();
    return parseCodex(target.getItem(CODEX_STORAGE_KEY));
  } catch {
    return emptyCodex();
  }
}

export function saveCodex(codex, storage) {
  try {
    const target = resolveStorage(storage);
    if (!target || typeof target.setItem !== 'function') return false;
    const payload = { version: 1, discovered: uniqueKnownSpecies(codex?.discovered ?? []) };
    target.setItem(CODEX_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

// ---------- 图鉴运行状态 ----------

export function createCodexState(initial = emptyCodex()) {
  return {
    discovered: uniqueKnownSpecies(initial?.discovered ?? []),
    progress: {},
    targetSchoolId: null,
    targetSpeciesId: null,
  };
}

export function loadCodexState(storage) {
  return createCodexState(loadCodex(storage));
}

export function persistCodexState(state, storage) {
  return saveCodex({ discovered: state.discovered }, storage);
}

export function clearCodexState(state) {
  state.discovered = [];
  state.progress = {};
  state.targetSchoolId = null;
  state.targetSpeciesId = null;
}

export function discoveredCount(state) {
  return state.discovered.length;
}

export function isSpeciesDiscovered(state, speciesId) {
  return state.discovered.includes(speciesId);
}

export function progressFor(state, schoolId) {
  return Math.max(0, state.progress[schoolId] ?? 0);
}

export function observationProgress(state) {
  const schoolId = state.targetSchoolId;
  if (schoolId == null) return 0;
  return Math.min(1, progressFor(state, schoolId) / OBSERVE_DURATION);
}

export function codexRows(state) {
  return FISH_SPECIES.map(species => {
    const discovered = state.discovered.includes(species.id);
    return {
      id: species.id,
      name: species.name,
      schools: species.schools,
      discovered,
      label: discovered ? species.name : EMPTY_SPECIES_LABEL,
    };
  });
}

// 推进观察：只有最近的合格鱼群累计，其余（含被中断的）以两倍速度回落。
// 返回事件列表（目前只有 { type: 'discovered', speciesId, schoolId }），不改鱼的行为。
export function stepObservation(state, dt, { boat, schools = [] } = {}) {
  const step = Number.isFinite(dt) && dt > 0 ? dt : 0;
  const events = [];
  const boatSpeed = Math.abs(Number.isFinite(boat?.speed) ? boat.speed : 0);
  const boatX = Number.isFinite(boat?.x) ? boat.x : NaN;
  const boatZ = Number.isFinite(boat?.z) ? boat.z : NaN;
  if (step <= 0) return events;

  const discovered = new Set(state.discovered);
  let target = null;
  for (const school of schools) {
    if (!school || !Number.isFinite(school.id) || !Number.isFinite(school.x) || !Number.isFinite(school.z)) continue;
    const species = speciesForSchool(school.id);
    if (!species || discovered.has(species.id)) continue;
    if (boatSpeed > OBSERVE_MAX_SPEED) continue;
    if ((school.alert ?? 0) + (school.flee ?? 0) > 0) continue;
    if (!Number.isFinite(boatX) || !Number.isFinite(boatZ)) continue;
    const distance = Math.hypot(boatX - school.x, boatZ - school.z);
    if (distance > OBSERVE_RADIUS) continue;
    if (!target || distance < target.distance - 1e-9) target = { school, species, distance };
  }

  for (const key of Object.keys(state.progress)) {
    const schoolId = Number(key);
    if (target && target.school.id === schoolId) continue;
    const next = Math.max(0, (state.progress[key] ?? 0) - step * OBSERVE_DECAY_RATE);
    if (next <= 1e-9) delete state.progress[key];
    else state.progress[schoolId] = next;
  }

  state.targetSchoolId = target ? target.school.id : null;
  state.targetSpeciesId = target ? target.species.id : null;
  if (target) {
    const key = target.school.id;
    const next = Math.min(OBSERVE_DURATION, (state.progress[key] ?? 0) + step);
    if (next >= OBSERVE_DURATION - 1e-9) {
      delete state.progress[key];
      if (!state.discovered.includes(target.species.id)) {
        state.discovered.push(target.species.id);
        events.push({ type: 'discovered', speciesId: target.species.id, schoolId: target.school.id });
      }
      state.targetSchoolId = null;
      state.targetSpeciesId = null;
    } else {
      state.progress[key] = next;
    }
  }
  return events;
}

// ---------- 赶鱼入湾（关卡状态机） ----------

export const HERD_TARGET_SCHOOL = 0;
export const HERD_BAY = Object.freeze({ x: -50, z: 43, radius: 7 });
export const HERD_SUCCESS_RATIO = 0.7;
export const HERD_HOLD_DURATION = 1;
export const HERD_STAY_DURATION = 20;

export function createHerdState() {
  return {
    phase: 'idle',
    targetSchoolId: HERD_TARGET_SCHOOL,
    elapsed: 0,
    inside: 0,
    total: 0,
    insideRatio: 0,
    insideTime: 0,
    successAt: null,
    stay: 0,
  };
}

export function startHerd(state) {
  state.phase = 'herding';
  state.elapsed = 0;
  state.inside = 0;
  state.total = 0;
  state.insideRatio = 0;
  state.insideTime = 0;
  state.successAt = null;
  state.stay = 0;
}

export function abandonHerd(state) {
  state.phase = 'idle';
  state.elapsed = 0;
  state.inside = 0;
  state.total = 0;
  state.insideRatio = 0;
  state.insideTime = 0;
  state.successAt = null;
  state.stay = 0;
}

export function finishHerdReturn(state) {
  if (state.phase === 'returning') state.phase = 'idle';
}

export function countFishInBay(fish) {
  let inside = 0;
  for (const item of fish ?? []) {
    if (!item || !Number.isFinite(item.x) || !Number.isFinite(item.z)) continue;
    if (Math.hypot(item.x - HERD_BAY.x, item.z - HERD_BAY.z) <= HERD_BAY.radius) inside += 1;
  }
  return inside;
}

// 实时统计圈内鱼数；herding 中累计 ≥70% 保持 1 秒 → success；
// success 保持 20 秒 → returning（锚点由 fish-school.js 平滑返回原位）。
export function stepHerd(state, dt, { fish = [] } = {}) {
  const step = Number.isFinite(dt) && dt > 0 ? dt : 0;
  const events = [];
  state.total = Array.isArray(fish) ? fish.length : 0;
  state.inside = countFishInBay(fish);
  state.insideRatio = state.total ? state.inside / state.total : 0;
  if (state.phase === 'idle' || state.phase === 'returning') return events;
  if (state.phase === 'herding') {
    state.elapsed += step;
    if (state.insideRatio >= HERD_SUCCESS_RATIO - 1e-9) state.insideTime += step;
    else state.insideTime = 0;
    if (state.insideTime >= HERD_HOLD_DURATION - 1e-9) {
      state.phase = 'success';
      state.successAt = state.elapsed;
      state.stay = HERD_STAY_DURATION;
      state.insideTime = 0;
      events.push({ type: 'herd-success', elapsed: state.elapsed, inside: state.inside, total: state.total });
    }
  } else if (state.phase === 'success') {
    state.stay = Math.max(0, state.stay - step);
    if (state.stay <= 1e-9) {
      state.stay = 0;
      state.phase = 'returning';
      events.push({ type: 'herd-return' });
    }
  }
  return events;
}

export function herdStatusText(state) {
  if (state.phase === 'idle' || state.phase === 'returning') return '';
  const base = `入湾 ${state.inside}/${state.total}`;
  if (state.phase === 'success') return `${base} · 成功 ${state.successAt.toFixed(1)} 秒`;
  return base;
}

export function herdButtonLabel(state) {
  return state.phase === 'herding' ? '放弃' : '赶鱼';
}
