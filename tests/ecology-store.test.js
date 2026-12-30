import test from 'node:test';
import assert from 'node:assert/strict';
import { CODEX_STORAGE_KEY } from '../src/game/gameplay.js';
import {
  ECOLOGY_RECORD_LIMIT,
  ECOLOGY_STORAGE_KEY,
  allocateEcoEventRecordId,
  appendEcoEventRecord,
  emptyEcology,
  loadEcology,
  parseEcology,
  saveEcology,
} from '../src/game/ecology-store.js';

const memoryStorage = () => {
  const store = new Map();
  return {
    store,
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: key => store.delete(key),
  };
};
const event = (overrides = {}) => ({
  eventId: 'feeding-frenzy', dayIndex: 0, minuteOfDay: 660, targetSchoolId: 4,
  speciesId: 'silver', outcome: 'quiet', reason: null, witnessed: true, ...overrides,
});

test('EC-STORE 独立key，不写入或改写codex存档', () => {
  assert.equal(ECOLOGY_STORAGE_KEY, 'haidao.ecology.v1');
  assert.notEqual(ECOLOGY_STORAGE_KEY, CODEX_STORAGE_KEY);
  const storage = memoryStorage();
  storage.setItem(CODEX_STORAGE_KEY, JSON.stringify({ version: 1, discovered: ['silver'] }));
  const state = emptyEcology();
  assert.deepEqual(parseEcology(''), { version: 1, nextRecordId: 1, eventRecords: [] });
  const id = allocateEcoEventRecordId(state);
  assert.equal(appendEcoEventRecord(state, id, event()), true);
  assert.equal(saveEcology(state, storage), true);
  assert.equal(storage.getItem(CODEX_STORAGE_KEY), '{"version":1,"discovered":["silver"]}');
  assert.deepEqual([...storage.store.keys()].sort(), [CODEX_STORAGE_KEY, ECOLOGY_STORAGE_KEY]);
  const stored = JSON.parse(storage.getItem(ECOLOGY_STORAGE_KEY));
  assert.deepEqual(Object.keys(stored).sort(), ['eventRecords', 'nextRecordId', 'version']);
  assert.equal(stored.version, 1);
  assert.equal(stored.eventRecords.length, 1);
});

test('EC-STORE quiet写witnessed=true，disrupted/unobserved/cancelled写false', () => {
  for (const outcome of ['quiet', 'disrupted', 'unobserved', 'cancelled']) {
    const state = emptyEcology();
    const id = allocateEcoEventRecordId(state);
    const record = event({ outcome, witnessed: outcome === 'quiet', reason: outcome === 'cancelled' ? 'menu' : null });
    assert.equal(appendEcoEventRecord(state, id, record), true);
    const saved = state.eventRecords[0];
    assert.equal(saved.id, id);
    assert.equal(saved.outcome, outcome);
    assert.equal(saved.witnessed, outcome === 'quiet');
    assert.equal(saved.reason, outcome === 'cancelled' ? 'menu' : null);
    assert.equal(saved.speciesId, 'silver');
  }
  const state = emptyEcology();
  assert.equal(appendEcoEventRecord(state, 1, event({ outcome: 'quiet', witnessed: false })), false, 'witnessed must equal quiet');
  assert.equal(appendEcoEventRecord(state, 1, event({ outcome: 'disrupted', witnessed: true })), false);
});

test('EC-STORE 记录ID单调递增，同一ID重复提交幂等且同ID不同内容拒绝覆盖', () => {
  const state = emptyEcology();
  const first = allocateEcoEventRecordId(state);
  const second = allocateEcoEventRecordId(state);
  assert.equal(first, 1);
  assert.equal(second, 2);
  assert.equal(appendEcoEventRecord(state, first, event({ minuteOfDay: 660 })), true);
  assert.equal(appendEcoEventRecord(state, first, event({ minuteOfDay: 660 })), true, 'same record is idempotent');
  assert.equal(state.eventRecords.length, 1);
  assert.equal(appendEcoEventRecord(state, first, event({ minuteOfDay: 661 })), false, 'same ID with different content is refused');
  assert.equal(state.eventRecords[0].minuteOfDay, 660);
  assert.equal(appendEcoEventRecord(state, second, event({ outcome: 'disrupted', witnessed: false })), true);
  assert.equal(state.nextRecordId, 3);
  assert.equal(state.eventRecords.length, 2);
});

test('EC-STORE 最多保留最近256条，淘汰最旧但nextRecordId不回退', () => {
  assert.equal(ECOLOGY_RECORD_LIMIT, 256);
  const state = emptyEcology();
  for (let i = 0; i < 260; i += 1) {
    const id = allocateEcoEventRecordId(state);
    assert.equal(appendEcoEventRecord(state, id, event({ minuteOfDay: 420 + (i % 30) })), true);
  }
  assert.equal(state.eventRecords.length, 256);
  assert.equal(state.eventRecords[0].id, 5);
  assert.equal(state.eventRecords.at(-1).id, 260);
  assert.equal(state.nextRecordId, 261);
  const storage = memoryStorage();
  assert.equal(saveEcology(state, storage), true);
  const reloaded = parseEcology(storage.getItem(ECOLOGY_STORAGE_KEY));
  assert.equal(reloaded.eventRecords.length, 256);
  assert.equal(reloaded.eventRecords[0].id, 5);
  assert.equal(reloaded.nextRecordId, 261);
  assert.equal(allocateEcoEventRecordId(reloaded), 261, 'trimming must not reuse old IDs');
});

test('EC-STORE 坏JSON、缺失字段、未知字段和非法记录安全容错', () => {
  assert.deepEqual(parseEcology('not json').eventRecords, []);
  assert.deepEqual(parseEcology('null').eventRecords, []);
  assert.deepEqual(parseEcology('[]').eventRecords, []);
  assert.deepEqual(parseEcology('{"version":2}').eventRecords, []);
  const raw = JSON.stringify({
    version: 1,
    nextRecordId: 1,
    extra: 'ignored',
    eventRecords: [
      { ...event(), id: 1, extra: 'ignored' },
      { ...event(), id: 2, speciesId: 'wrong' },
      { ...event(), id: 3, targetSchoolId: 6 },
      { ...event(), id: 4, minuteOfDay: 1440 },
      { ...event(), id: 5, witnessed: false },
      { ...event(), id: 6, outcome: 'mystery' },
      { ...event(), id: 7, dayIndex: -1 },
      { ...event(), id: 1, minuteOfDay: 1050 },
      { ...event(), id: 8, targetSchoolId: 1, speciesId: 'yellow', outcome: 'disrupted', witnessed: false, reason: 'bad' },
    ],
  });
  const state = parseEcology(raw);
  assert.deepEqual(state.eventRecords.map(record => record.id), [1, 8]);
  assert.equal(state.eventRecords[0].minuteOfDay, 660, 'duplicate id keeps the first valid record');
  assert.equal(state.eventRecords[1].reason, null, 'non-cancelled reason is normalized to null');
  assert.equal('extra' in state.eventRecords[0], false);
  assert.equal(state.nextRecordId, 9);
  assert.equal(parseEcology('{"version":1,"eventRecords":"bad"}').eventRecords.length, 0);
});

test('EC-STORE version>1只读，禁止v1覆盖未来数据且不分配记录ID', () => {
  const storage = memoryStorage();
  const future = JSON.stringify({ version: 2, eventRecords: [{ id: 9, future: true }], extra: 'keep' });
  storage.setItem(ECOLOGY_STORAGE_KEY, future);
  const state = loadEcology(storage);
  assert.equal(state.version, 2);
  assert.equal(state.readOnly, true);
  assert.equal(allocateEcoEventRecordId(state), null);
  assert.equal(appendEcoEventRecord(state, 1, event()), false);
  assert.equal(saveEcology(state, storage), false);
  assert.equal(storage.getItem(ECOLOGY_STORAGE_KEY), future, 'future payload must remain byte-for-byte unchanged');
  assert.equal(parseEcology(future).readOnly, true);
});

test('EC-STORE storage缺失/抛错时可加载空记录且保存失败不影响游戏继续', () => {
  assert.deepEqual(loadEcology(null).eventRecords, []);
  const throwing = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); },
  };
  assert.deepEqual(loadEcology(throwing).eventRecords, []);
  const state = emptyEcology();
  const id = allocateEcoEventRecordId(state);
  assert.equal(appendEcoEventRecord(state, id, event()), true);
  assert.equal(saveEcology(state, throwing), false);
  assert.equal(saveEcology(state, null), false);
  assert.equal(state.eventRecords.length, 1, 'in-memory event still exists after storage failure');
});

test('EC-STORE 取消原因保留；非取消结局reason为null；无系统时间字段', () => {
  const state = emptyEcology();
  const id = allocateEcoEventRecordId(state);
  assert.equal(appendEcoEventRecord(state, id, event({ outcome: 'cancelled', witnessed: false, reason: 'herd-conflict' })), true);
  assert.equal(state.eventRecords[0].reason, 'herd-conflict');
  assert.equal('timestamp' in state.eventRecords[0], false);
  assert.equal('createdAt' in state.eventRecords[0], false);
});
