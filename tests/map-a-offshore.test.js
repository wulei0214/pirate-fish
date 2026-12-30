import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createAutoSail, getAutoSailInput } from '../src/game/auto-sail.js';
import { BOAT_NAV_LIMIT, BOAT_SHALLOW_DEPTH, createBoatState, hullMinWaterDepth, resolveBoatBarriers, stepBoat } from '../src/game/boat.js';
import { groundHeightAt } from '../src/game/island-terrain.js';
import { OFFSHORE_FUEL, OFFSHORE_GROUNDS, offshorePort } from '../src/game/offshore-config.js';
import { getDockBarrier, PORT_LAYOUT } from '../src/game/scene-art.js';
import { createSceneWorld } from '../src/game/scene.js';
import { MAP_A } from '../src/game/world-data.js';

test('地图 A 的 B 场返港参考航路绕开环礁并保留完整船体净空', () => {
  assert.ok(MAP_A.offshoreReturnWaypoints?.length, '地图 A 缺少 B 场返港参考航路');
  assert.equal(BOAT_NAV_LIMIT, 189);
  assert.equal(OFFSHORE_FUEL.initial, 130);

  const { islands, obstacles, harborRoute } = createSceneWorld(new THREE.Scene(), {}, MAP_A);
  const portIsland = islands.find(island => island.type === 'port');
  const port = offshorePort(portIsland, PORT_LAYOUT.dock);
  const barriers = [getDockBarrier(portIsland, PORT_LAYOUT.dock)];
  const getWaterDepth = (x, z) => -groundHeightAt(x, z, islands);
  const b = OFFSHORE_GROUNDS.find(ground => ground.id === 'B');
  const route = [...MAP_A.offshoreReturnWaypoints.map(([x, z]) => ({ x, z })), port];
  const dt = 1 / 60;

  for (const heading of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    const boat = createBoatState({ ...b, heading });
    for (const target of route) {
      const auto = createAutoSail();
      for (let frame = 0; frame < 70 / dt; frame++) {
        const next = getAutoSailInput(auto, boat, target, dt);
        if (next.done) break;
        stepBoat(boat, { ...next.input, dt }, { obstacles, buoys: harborRoute.buoys, getWaterDepth });
        resolveBoatBarriers(boat, barriers);
        assert.ok(hullMinWaterDepth(boat.x, boat.z, boat.heading, getWaterDepth) >= BOAT_SHALLOW_DEPTH,
          `返港船体进入浅水 (${boat.x.toFixed(2)},${boat.z.toFixed(2)})`);
      }
      assert.ok(auto.done && !auto.stuck, `返港航点 (${target.x},${target.z}) 受阻`);
    }
    assert.ok(Math.hypot(boat.x - port.x, boat.z - port.z) <= 1, '船只未抵达实际港口');
  }
});
