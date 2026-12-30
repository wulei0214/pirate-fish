// ECO-INTEGRATION-01：独立生态记录存储，仅实现 B1 事件结局记录。
// 唯一 key 为 haidao.ecology.v1；不触碰 haidao.codex.v1，不实现 20 格图鉴或围养面板。
import { speciesForSchool } from './gameplay.js';

export const ECOLOGY_STORAGE_KEY = 'haidao.ecology.v1';
export const ECOLOGY_VERSION = 1;
export const ECOLOGY_RECORD_LIMIT = 256;
const OUTCOMES = new Set(['quiet', 'disrupted', 'unobserved', 'cancelled']);

function attachReadOnly(state, readOnly) {
  Object.defineProperty(state, 'readOnly', { value: readOnly, enumerable: false });
  return state;
}

function safeNextRecordId(value, records = []) {
  let maxId = 0;
  for (const record of records) {
    if (Number.isSafeInteger(record?.id) && record.id > maxId) maxId = record.id;
  }
  const fromState = Number.isSafeInteger(value) && value >= 1 ? value : 1;
  return Math.max(1, fromState, maxId + 1);
}

function emptyState(readOnly = false, version = ECOLOGY_VERSION) {
  return attachReadOnly({
    version,
    nextRecordId: 1,
    eventRecords: [],
  }, readOnly);
}

export function emptyEcology() {
  return emptyState(false, ECOLOGY_VERSION);
}

function canonicalReason(value, outcome) {
  if (outcome !== 'cancelled') return null;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function normalizedRecord(candidate) {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
  const {
    id, eventId, dayIndex, minuteOfDay, targetSchoolId, speciesId, outcome, reason,
  } = candidate;
  if (!Number.isSafeInteger(id) || id < 1) return null;
  if (typeof eventId !== 'string' || eventId.length === 0) return null;
  if (!Number.isSafeInteger(dayIndex) || dayIndex < 0) return null;
  if (typeof minuteOfDay !== 'number' || !Number.isFinite(minuteOfDay) || minuteOfDay < 0 || minuteOfDay >= 1440) return null;
  if (!Number.isInteger(targetSchoolId) || targetSchoolId < 1 || targetSchoolId > 5) return null;
  const species = speciesForSchool(targetSchoolId);
  if (!species || species.id !== speciesId) return null;
  if (!OUTCOMES.has(outcome)) return null;
  const witnessed = candidate.witnessed === undefined ? outcome === 'quiet' : candidate.witnessed;
  if (witnessed !== (outcome === 'quiet')) return null;
  return {
    id,
    eventId,
    dayIndex,
    minuteOfDay,
    targetSchoolId,
    speciesId,
    outcome,
    reason: canonicalReason(reason, outcome),
    witnessed,
  };
}

function sameRecord(a, b) {
  return a.id === b.id && a.eventId === b.eventId && a.dayIndex === b.dayIndex
    && a.minuteOfDay === b.minuteOfDay && a.targetSchoolId === b.targetSchoolId
    && a.speciesId === b.speciesId && a.outcome === b.outcome
    && a.reason === b.reason && a.witnessed === b.witnessed;
}

function trimOldest(records) {
  if (records.length > ECOLOGY_RECORD_LIMIT) records.splice(0, records.length - ECOLOGY_RECORD_LIMIT);
  return records;
}

/** 解析存档；坏 JSON、缺失/非法字段安全回到空状态；version>1 只读拒绝降级覆盖。 */
export function parseEcology(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return emptyEcology();
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return emptyEcology();
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return emptyEcology();
  if (Number.isFinite(data.version) && data.version > ECOLOGY_VERSION) {
    const future = emptyState(true, data.version);
    future.nextRecordId = safeNextRecordId(data.nextRecordId);
    return future;
  }
  if (data.version !== ECOLOGY_VERSION) return emptyEcology();
  const rawRecords = Array.isArray(data.eventRecords) ? data.eventRecords : [];
  const records = [];
  const seen = new Set();
  for (const candidate of rawRecords) {
    const record = normalizedRecord(candidate);
    if (!record || seen.has(record.id)) continue;
    seen.add(record.id);
    records.push(record);
  }
  records.sort((a, b) => a.id - b.id);
  trimOldest(records);
  const state = emptyState(false, ECOLOGY_VERSION);
  state.eventRecords = records;
  state.nextRecordId = safeNextRecordId(data.nextRecordId, records);
  return state;
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadEcology(storage) {
  try {
    const target = resolveStorage(storage);
    if (!target || typeof target.getItem !== 'function') return emptyEcology();
    return parseEcology(target.getItem(ECOLOGY_STORAGE_KEY));
  } catch {
    return emptyEcology();
  }
}

/** 预分配单调递增记录 ID；只读未来版本或非法状态返回 null，不写盘。 */
export function allocateEcoEventRecordId(state) {
  if (!state || typeof state !== 'object' || state.readOnly === true || state.version !== ECOLOGY_VERSION) return null;
  const records = Array.isArray(state.eventRecords) ? state.eventRecords : [];
  let next = safeNextRecordId(state.nextRecordId, records);
  if (!Number.isSafeInteger(next) || next >= Number.MAX_SAFE_INTEGER) return null;
  state.nextRecordId = next + 1;
  return next;
}

/** 按记录 ID 幂等追加；重复同内容不追加，非法/只读状态安全拒绝。 */
export function appendEcoEventRecord(state, id, event) {
  if (!state || typeof state !== 'object' || state.readOnly === true || state.version !== ECOLOGY_VERSION) return false;
  if (!Array.isArray(state.eventRecords)) state.eventRecords = [];
  const record = normalizedRecord({ ...event, id });
  if (!record) return false;
  const existing = state.eventRecords.find(item => item?.id === id);
  if (existing) return sameRecord(existing, record);
  state.eventRecords.push(record);
  state.eventRecords.sort((a, b) => a.id - b.id);
  trimOldest(state.eventRecords);
  state.nextRecordId = safeNextRecordId(state.nextRecordId, state.eventRecords);
  return true;
}

/** 写入独立 key；只读未来版本、storage 不可用或写入异常一律返回 false。 */
export function saveEcology(state, storage) {
  if (!state || typeof state !== 'object' || state.readOnly === true || state.version !== ECOLOGY_VERSION) return false;
  try {
    const target = resolveStorage(storage);
    if (!target || typeof target.setItem !== 'function') return false;
    const records = (Array.isArray(state.eventRecords) ? state.eventRecords : [])
      .map(normalizedRecord)
      .filter(Boolean)
      .sort((a, b) => a.id - b.id);
    trimOldest(records);
    const payload = {
      version: ECOLOGY_VERSION,
      nextRecordId: safeNextRecordId(state.nextRecordId, records),
      eventRecords: records,
    };
    target.setItem(ECOLOGY_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}
