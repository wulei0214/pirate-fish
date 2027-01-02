import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createVoyage, saveSnapshot, validateVoyage } from '../src/career-v2/voyage.js';
import { weatherFor } from '../src/career-v2/weather.js';

test('首航前在家不会预报离港时凭空消失的风暴', () => {
  for (const seed of [1, 2]) {
    const s = createVoyage(seed);
    assert.equal(weatherFor(s).kind, 'fair');
    assert.equal(weatherFor(s).forecast, null);
    assert.deepEqual(weatherFor(s), weatherFor(act(s, { type: 'depart' }).state));
  }
});

test('第二趟从离港时划分完整八小时，固定风暴后晴段不会在第 48 小时被截断', () => {
  const s = { ...createVoyage(0), trips: 2, trip: { id: 2, start: 30 }, docked: null, clock: 46 };
  Object.assign(s.boat, { x: 240, z: -216 });
  assert.deepEqual(weatherFor(s).forecast, { at: 54, kind: 'storm' });
  assert.equal(weatherFor(s, 48).kind, 'fair');
  assert.equal(weatherFor(s, 53.999).kind, 'fair');
  assert.equal(weatherFor(s, 54).kind, 'storm');
  assert.equal(weatherFor(s, 54.5).wave, 2.6);
  assert.equal(weatherFor(s, 55).wave, 4.6);
});

test('第二趟每个预报边界才换风换流，跨日和重载保持一致', () => {
  for (const start of [30, 54, 78]) {
    const s = { ...createVoyage(41), trips: 2, trip: { id: 2, start }, docked: null };
    for (let hour = start; hour < start + 112; hour += 8) {
      const now = weatherFor(s, hour), late = weatherFor(s, hour + 7.999), next = weatherFor(s, hour + 8);
      assert.deepEqual(now.forecast, { at: hour + 8, kind: next.kind });
      assert.deepEqual(now.forecast, late.forecast);
      for (const field of ['windFrom', 'flowX', 'flowZ']) {
        assert.equal(now[field], late[field]);
        assert.notEqual(late[field], next[field]);
      }
      const loaded = JSON.parse(JSON.stringify(saveSnapshot({ ...s, clock: hour + 7.999 })));
      assert.ok(validateVoyage(loaded));
      assert.deepEqual(weatherFor(loaded), late);
    }
  }
});
