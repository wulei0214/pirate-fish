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

// ECO-FIX-01：挑战开局观察锁。本局船离出发点达到 3 格前不累计观察；达到一次即永久解锁。
export const CHALLENGE_OBSERVE_UNLOCK_DISTANCE = 3;

// 纯函数：返回下一步的锁定状态。已解锁后保持解锁；船或出发点坐标无效时保持锁定，避免误解锁。
export function nextChallengeObservationLock(locked, boat, start) {
  if (locked !== true) return false;
  const x = boat?.x;
  const z = boat?.z;
  const startX = start?.x;
  const startZ = start?.z;
  if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(startX) || !Number.isFinite(startZ)) return true;
  return Math.hypot(x - startX, z - startZ) < CHALLENGE_OBSERVE_UNLOCK_DISTANCE;
}

// 手动驾驶只认 WASD 和方向键；B 等其它按键不能取消点击自动航行。
export const DRIVE_KEY_CODES = Object.freeze([
  'KeyA', 'KeyD', 'KeyW', 'KeyS',
  'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
]);
// Shift 渐进加速：左右 Shift 都识别；它不是移动输入，不取消点击自动航行。
export const BOOST_KEY_CODES = Object.freeze(['ShiftLeft', 'ShiftRight']);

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

export function isBoostHeld(keys) {
  return BOOST_KEY_CODES.some(code => hasKey(keys, code));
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

// 只清观察运行状态（各鱼群进度与当前目标），供新一局自由巡航从零开始观察；永久图鉴 discovered 原样保留。
// 不要拿 clearCodexState 代替：那会删掉玩家的永久收藏。
export function resetCodexObservation(state) {
  state.progress = {};
  state.targetSchoolId = null;
  state.targetSpeciesId = null;
  return state;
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
// 返回事件列表：{ type: 'discovered', speciesId, schoolId } 与事件观察的
// { type: 'observed', speciesId, schoolId }。eventTargetSchoolId 只在当前存在生态事件时由调用方传入。
// 不传时保持原默认路径（跳过已发现鱼种）；传入合法 1–5 群时只观察该事件目标，允许已发现鱼种重复观察。
export function stepObservation(state, dt, { boat, schools = [], eventTargetSchoolId = null } = {}) {
  const step = Number.isFinite(dt) && dt > 0 ? dt : 0;
  const events = [];
  // 挑战开局锁定：不累计、不衰减、不改目标、不产生事件；锁定状态由调用方在每步调用前更新。
  if (state?.observationLocked === true) return events;
  const boatSpeed = Math.abs(Number.isFinite(boat?.speed) ? boat.speed : 0);
  const boatX = Number.isFinite(boat?.x) ? boat.x : NaN;
  const boatZ = Number.isFinite(boat?.z) ? boat.z : NaN;
  if (step <= 0) return events;

  const discovered = new Set(state.discovered);
  const eventTarget = Number.isInteger(eventTargetSchoolId)
    && eventTargetSchoolId >= 1 && eventTargetSchoolId <= 5 ? eventTargetSchoolId : null;
  let target = null;
  for (const school of schools) {
    if (!school || !Number.isFinite(school.id) || !Number.isFinite(school.x) || !Number.isFinite(school.z)) continue;
    if (eventTarget !== null && school.id !== eventTarget) continue;
    const species = speciesForSchool(school.id);
    if (!species || (eventTarget === null && discovered.has(species.id))) continue;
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
      if (eventTarget !== null && target.school.id === eventTarget) {
        events.push({ type: 'observed', speciesId: target.species.id, schoolId: target.school.id });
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
// 浅湾：主港岛与棕榈沙洲之间的浅水台地上的椭圆区域（x,z 为中心，rx/rz 为半轴，rotation 为长轴在 XZ 平面的朝向）。
// 位置由 tests/bay-terrain.test.js 用 seabedHeightAt()/shoreDistanceAt() 采样锁定：全部落在浅水台地内、
// 离 SEABED_FIELD 边界 ≥ 6u、在真实水域中；赶鱼判定（herdBayContains）、UI 环形提示（createHerdBayGeometry）
// 与可视区域共用这一份定义。
export const HERD_BAY = Object.freeze({
  x: -49.5,
  z: 29,
  rx: 8.5,
  rz: 3.6,
  rotation: (155 * Math.PI) / 180,
});
export const HERD_SUCCESS_RATIO = 0.7;
export const HERD_HOLD_DURATION = 1;
export const HERD_STAY_DURATION = 20;
// 归队阶段的安全上限：正常锚点 1.0/s 返回，最多约 5 秒；超时兜底避免界面卡在“归队中”。
export const HERD_RETURN_TIMEOUT = 12;
// 边界判定容差：椭圆边界上的点（含 UI 网格顶点）算作区域内，避免浮点误差把边界排除在外。
export const HERD_BAY_EPSILON = 1e-6;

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
    returnTime: 0,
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
  state.returnTime = 0;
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
  state.returnTime = 0;
}

export function finishHerdReturn(state) {
  if (state.phase === 'returning') {
    state.phase = 'idle';
    state.returnTime = 0;
  }
}

// 浅湾椭圆的归一化坐标：<1 在区域内，=1 在边界，>1 在区域外。
export function herdBayNorm(x, z, bay = HERD_BAY) {
  const dx = x - bay.x;
  const dz = z - bay.z;
  const cos = Math.cos(bay.rotation);
  const sin = Math.sin(bay.rotation);
  const u = (dx * cos + dz * sin) / bay.rx;
  const v = (-dx * sin + dz * cos) / bay.rz;
  return u * u + v * v;
}

export function herdBayContains(x, z, bay = HERD_BAY) {
  return herdBayNorm(x, z, bay) <= 1 + HERD_BAY_EPSILON;
}

// 浅湾边界的采样点（世界坐标）：测试用它校验「判定区域 = 显示区域」。
export function herdBayBoundary(bay = HERD_BAY, segments = 64) {
  const cos = Math.cos(bay.rotation);
  const sin = Math.sin(bay.rotation);
  const points = [];
  for (let i = 0; i < segments; i += 1) {
    const angle = (i / segments) * Math.PI * 2;
    const lx = Math.cos(angle) * bay.rx;
    const lz = Math.sin(angle) * bay.rz;
    points.push({ x: bay.x + lx * cos - lz * sin, z: bay.z + lx * sin + lz * cos });
  }
  return points;
}

export function countFishInBay(fish, bay = HERD_BAY) {
  let inside = 0;
  for (const item of fish ?? []) {
    if (!item || !Number.isFinite(item.x) || !Number.isFinite(item.z)) continue;
    if (herdBayContains(item.x, item.z, bay)) inside += 1;
  }
  return inside;
}

// 实时统计圈内鱼数；herding 中累计 ≥70% 保持 1 秒 → success；
// success 保持 20 秒 → returning（锚点由 fish-school.js 平滑返回原位）。
export function stepHerd(state, dt, { fish = [], bay = HERD_BAY } = {}) {
  const step = Number.isFinite(dt) && dt > 0 ? dt : 0;
  const events = [];
  state.total = Array.isArray(fish) ? fish.length : 0;
  state.inside = countFishInBay(fish, bay);
  state.insideRatio = state.total ? state.inside / state.total : 0;
  if (state.phase === 'idle') return events;
  if (state.phase === 'returning') {
    state.returnTime += step;
    if (state.returnTime >= HERD_RETURN_TIMEOUT - 1e-9) {
      // 兜底：即使锚点迟迟没回到原位，也不让界面卡在不可操作的“归队中”
      state.returnTime = 0;
      state.phase = 'idle';
      events.push({ type: 'herd-idle' });
    }
    return events;
  }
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
  if (state.phase === 'idle') return '';
  const base = `入湾 ${state.inside}/${state.total}`;
  if (state.phase === 'returning') return '鱼群归队中…';
  if (state.phase === 'success') return `${base} · 成功用时 ${state.successAt.toFixed(1)} 秒 · 停留剩余 ${state.stay.toFixed(1)} 秒`;
  return base;
}

export function herdButtonLabel(state) {
  return state.phase === 'herding' ? '放弃' : '赶鱼';
}

// 按钮禁用时的原因说明（同时用于 title 与可读提示）：空字符串表示按钮可用。
export function herdDisabledReason(state) {
  if (state.phase === 'success') return `鱼群在浅湾停留中，剩余 ${state.stay.toFixed(1)} 秒后返回`;
  if (state.phase === 'returning') return '鱼群归队中…';
  return '';
}
