import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUDIO_STORAGE_KEY,
  emptyAudioPrefs,
  loadAudioPrefs,
  parseAudioPrefs,
  saveAudioPrefs,
} from '../src/game/audio-prefs.js';

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    _map: map,
  };
}

test('audio starts muted by default with the documented schema and storage key', () => {
  assert.equal(AUDIO_STORAGE_KEY, 'haidao.audio.v1');
  assert.deepEqual(emptyAudioPrefs(), { version: 1, enabled: false });
  assert.deepEqual(loadAudioPrefs(memoryStorage()), { version: 1, enabled: false });
});

test('explicit enable and disable are persisted and read back', () => {
  const storage = memoryStorage();
  assert.equal(saveAudioPrefs({ version: 1, enabled: true }, storage), true);
  assert.deepEqual(JSON.parse(storage._map.get(AUDIO_STORAGE_KEY)), { version: 1, enabled: true });
  assert.deepEqual(loadAudioPrefs(storage), { version: 1, enabled: true });

  assert.equal(saveAudioPrefs({ version: 1, enabled: false }, storage), true);
  assert.deepEqual(JSON.parse(storage._map.get(AUDIO_STORAGE_KEY)), { version: 1, enabled: false });
  assert.deepEqual(loadAudioPrefs(storage), { version: 1, enabled: false });
});

test('corrupt, missing, wrong-type or hostile audio saves fall back to muted', () => {
  for (const raw of ['{', 'null', '[]', '"on"', '42', '{"enabled":"true"}', '{"enabled":1}', '{"version":99,"enabled":true}']) {
    assert.deepEqual(parseAudioPrefs(raw), { version: 1, enabled: false }, `raw ${raw}`);
  }
  assert.deepEqual(parseAudioPrefs('{}'), { version: 1, enabled: false });
  assert.deepEqual(parseAudioPrefs('{"version":1,"enabled":true}'), { version: 1, enabled: true });
});

test('missing or broken localStorage degrades to muted without throwing', () => {
  const throwing = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); },
  };
  assert.deepEqual(loadAudioPrefs(throwing), { version: 1, enabled: false });
  assert.equal(saveAudioPrefs({ version: 1, enabled: true }, throwing), false);
  assert.equal(saveAudioPrefs({ version: 1, enabled: true }, null), false);
  assert.deepEqual(loadAudioPrefs(null), { version: 1, enabled: false });
});

test('audio preferences never touch the codex or challenge storage keys', () => {
  const storage = memoryStorage({
    'haidao.codex.v1': '{"version":1,"discovered":["silver"]}',
    'haidao.challenge.v1': '{"version":1,"bestScore":500,"bestStars":1,"bestTime":60}',
  });
  saveAudioPrefs({ version: 1, enabled: true }, storage);
  assert.equal(storage._map.get('haidao.codex.v1'), '{"version":1,"discovered":["silver"]}');
  assert.equal(storage._map.get('haidao.challenge.v1'), '{"version":1,"bestScore":500,"bestStars":1,"bestTime":60}');
  assert.deepEqual([...storage._map.keys()].sort(), ['haidao.audio.v1', 'haidao.challenge.v1', 'haidao.codex.v1']);
});
