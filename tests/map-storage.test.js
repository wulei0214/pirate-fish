import test from 'node:test';
import assert from 'node:assert/strict';
import { loadChallengeBest, saveChallengeBest } from '../src/game/challenge-store.js';
import { emptyEcology, loadEcology, saveEcology } from '../src/game/ecology-store.js';
import { createTrail, readTrailBest, saveTrailBest } from '../src/game/fish-trails.js';
import { loadCodex, saveCodex } from '../src/game/gameplay.js';
import * as mapStorage from '../src/game/map-storage.js';

const { createMapStorage } = mapStorage;

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
  };
}

const classicChallenge = '{ "version": 1, "bestScore": 900, "bestStars": 3, "bestTime": 20 }';
const newChallenge = { version: 1, bestScore: 450, bestStars: 2, bestTime: 60 };

test('地图 A 试验沿用 sessionStorage 前缀及已有试验存档', () => {
  const stores = {
    localStorage: memoryStorage({ 'haidao.challenge.v1': classicChallenge }),
    sessionStorage: memoryStorage({
      'haidao.map-a-preview.haidao.challenge.v1': '{"bestScore":200}',
    }),
  };
  const preview = createMapStorage('map-a-preview', stores);

  assert.equal(loadChallengeBest(preview).bestScore, 200);
  assert.equal(saveChallengeBest(newChallenge, preview), true);
  assert.deepEqual(loadChallengeBest(preview), newChallenge);
  assert.equal(stores.sessionStorage.getItem('haidao.map-a-preview.haidao.challenge.v1'), JSON.stringify(newChallenge));
  assert.equal(stores.localStorage.getItem('haidao.challenge.v1'), classicChallenge);
  assert.equal(stores.localStorage.getItem('haidao.challenge.v2'), null);
});

test('地图 A 正式版从空榜开始，挑战和两条鱼迹只写 v2', () => {
  const localStorage = memoryStorage({
    'haidao.challenge.v1': classicChallenge,
    'haidao.trail.v1.coast': '{ "quiet": 3, "time": 30 }',
    'haidao.trail.v1.offshore': '{ "quiet": 3, "time": 40 }',
  });
  const sessionStorage = memoryStorage({
    'haidao.map-a-preview.haidao.challenge.v1': '{"bestScore":800}',
    'haidao.map-a-preview.haidao.trail.v1.coast': '{"quiet":3,"time":10}',
  });
  const stores = { localStorage, sessionStorage };
  const release = createMapStorage('map-a', stores);

  assert.equal(loadChallengeBest(release).bestScore, 0);
  assert.equal(saveChallengeBest(newChallenge, release), true);
  assert.deepEqual(loadChallengeBest(createMapStorage('map-a', stores)), newChallenge);
  assert.equal(localStorage.getItem('haidao.challenge.v2'), JSON.stringify(newChallenge));
  assert.equal(localStorage.getItem('haidao.challenge.v1'), classicChallenge);
  assert.equal(sessionStorage.getItem('haidao.map-a-preview.haidao.challenge.v1'), '{"bestScore":800}');

  for (const [id, legacyKey, releaseKey, legacyRaw] of [
    ['coast', 'haidao.trail.v1.coast', 'haidao.trail.v2.coast', '{ "quiet": 3, "time": 30 }'],
    ['offshore', 'haidao.trail.v1.offshore', 'haidao.trail.v2.offshore', '{ "quiet": 3, "time": 40 }'],
  ]) {
    assert.equal(readTrailBest(id, release), null);
    const trail = createTrail(id, { inVoyage: true });
    trail.stamps = [true, false, true];
    trail.elapsed = 50;
    assert.equal(saveTrailBest(trail, release), true);
    assert.deepEqual(readTrailBest(id, createMapStorage('map-a', stores)), { quiet: 2, time: 50 });
    assert.equal(localStorage.getItem(releaseKey), '{"quiet":2,"time":50}');
    assert.equal(localStorage.getItem(legacyKey), legacyRaw);
  }
  assert.equal(sessionStorage.getItem('haidao.map-a-preview.haidao.trail.v1.coast'), '{"quiet":3,"time":10}');
});

test('地图 A 图鉴和生态使用独立命名空间，经典图沿用原键', () => {
  const oldCodex = '{ "version": 1, "discovered": ["silver"] }';
  const oldEcology = '{ "version": 1, "nextRecordId": 3, "eventRecords": [] }';
  const localStorage = memoryStorage({ 'haidao.codex.v1': oldCodex, 'haidao.ecology.v1': oldEcology });
  const stores = { localStorage };
  const classic = createMapStorage(undefined, stores);
  const release = createMapStorage('map-a', stores);

  assert.deepEqual(loadCodex(classic).discovered, ['silver']);
  assert.equal(loadEcology(classic).nextRecordId, 3);
  assert.deepEqual(loadCodex(release).discovered, []);
  assert.deepEqual(loadEcology(release), emptyEcology());
  assert.equal(saveCodex({ discovered: ['silver'] }, release), true);
  assert.equal(saveEcology({ ...emptyEcology(), nextRecordId: 7 }, release), true);
  assert.deepEqual(loadCodex(release).discovered, ['silver']);
  assert.equal(loadEcology(release).nextRecordId, 7);
  assert.equal(localStorage.getItem('haidao.map-a.codex.v1'), '{"version":1,"discovered":["silver"]}');
  assert.equal(JSON.parse(localStorage.getItem('haidao.map-a.ecology.v1')).nextRecordId, 7);
  assert.equal(localStorage.getItem('haidao.codex.v1'), oldCodex);
  assert.equal(localStorage.getItem('haidao.ecology.v1'), oldEcology);
});

test('旧海图成绩仅供读取，经典图仍可按旧键保存', () => {
  const classicTrail = '{ "quiet": 3, "time": 30 }';
  const localStorage = memoryStorage({
    'haidao.challenge.v1': classicChallenge,
    'haidao.trail.v1.coast': classicTrail,
    'haidao.codex.v1': '{"version":1,"discovered":["silver"]}',
  });
  const stores = { localStorage };
  assert.equal(typeof mapStorage.createLegacyScoreStorage, 'function');
  const legacy = mapStorage.createLegacyScoreStorage(stores);
  assert.equal(loadChallengeBest(legacy).bestScore, 900);
  assert.deepEqual(readTrailBest('coast', legacy), { quiet: 3, time: 30 });
  assert.equal(legacy.getItem('haidao.codex.v1'), null);
  assert.equal(legacy.setItem, undefined);
  assert.equal(saveChallengeBest(newChallenge, legacy), false);
  assert.equal(localStorage.getItem('haidao.challenge.v1'), classicChallenge);

  const trail = createTrail('coast');
  trail.stamps = [true, true, true];
  trail.elapsed = 25;
  assert.equal(saveTrailBest(trail, legacy), false);
  assert.equal(localStorage.getItem('haidao.trail.v1.coast'), classicTrail);

  const classic = createMapStorage('classic', stores);
  assert.equal(saveChallengeBest(newChallenge, classic), true);
  assert.equal(saveTrailBest(trail, classic), true);
  assert.equal(localStorage.getItem('haidao.challenge.v1'), JSON.stringify(newChallenge));
  assert.equal(localStorage.getItem('haidao.trail.v1.coast'), '{"quiet":3,"time":25}');
  assert.equal(localStorage.getItem('haidao.challenge.v2'), null);
  assert.equal(localStorage.getItem('haidao.trail.v2.coast'), null);
});

test('拼错地图存储模式时拒绝创建适配器，避免误写经典图', () => {
  assert.throws(() => createMapStorage('mapa'), RangeError);
});
