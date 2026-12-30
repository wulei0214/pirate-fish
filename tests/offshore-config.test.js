import test from 'node:test';
import assert from 'node:assert/strict';
import { OFFSHORE_SCHOOLS, OFFSHORE_GROUNDS, offshoreFishCount, offshorePort } from '../src/game/offshore-config.js';
import { ISLANDS } from '../src/game/scene.js';
import { PORT_LAYOUT } from '../src/game/scene-art.js';
import { hullMinWaterDepth, BOAT_NAV_LIMIT } from '../src/game/boat.js';
import { groundHeightAt } from '../src/game/island-terrain.js';

test('offshore schools and grounds stay within the existing navigable deep water', () => {
  assert.deepEqual(OFFSHORE_SCHOOLS.map(s => [s.id, s.speciesId]), [[6, 'silver'], [7, 'orange'], [8, 'indigo']]);
  assert.deepEqual(['high', 'balanced', 'mobile'].map(name => offshoreFishCount({ name })), [5, 4, 3]);
  for (const point of [...OFFSHORE_SCHOOLS, ...OFFSHORE_GROUNDS]) {
    assert.ok(Math.abs(point.x) <= 160 && Math.abs(point.z) <= 160);
    assert.ok(Math.abs(point.x) < BOAT_NAV_LIMIT && Math.abs(point.z) < BOAT_NAV_LIMIT);
    assert.equal(groundHeightAt(point.x, point.z, ISLANDS), -3.5);
    for (let heading = 0; heading < Math.PI * 2; heading += Math.PI / 8) {
      assert.ok(hullMinWaterDepth(point.x, point.z, heading, (x, z) => -groundHeightAt(x, z, ISLANDS)) >= 0.4);
    }
  }
  assert.deepEqual(OFFSHORE_GROUNDS.map(g => g.weights), [
    { male: 0.4, undersized: 0.25, female: 0.15, empty: 0.2 },
    { male: 0.3, undersized: 0.2, female: 0.2, empty: 0.3 },
  ]);
});

test('offshore port is derived from the existing dock and is safe for a complete boat hull', () => {
  const port = offshorePort(ISLANDS.find(i => i.type === 'port'), PORT_LAYOUT.dock);
  assert.ok(Math.hypot(port.x + 8.6, port.z - 17.1) < 10);
  for (let heading = 0; heading < Math.PI * 2; heading += Math.PI / 8) {
    assert.ok(hullMinWaterDepth(port.x, port.z, heading, (x, z) => -groundHeightAt(x, z, ISLANDS)) >= 0.4);
  }
});
