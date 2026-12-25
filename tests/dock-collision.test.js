import test from 'node:test';
import assert from 'node:assert/strict';
import { createBoatState, stepBoat, isAutoSailStuck, resolveBoatBarriers, BOAT_HULL_OFFSETS, BOAT_HULL_RADIUS } from '../src/game/boat.js';
import { getDockBarrier, PORT_LAYOUT } from '../src/game/scene-art.js';

const port = { x: -22, z: 17 };
const dock = getDockBarrier(port, PORT_LAYOUT.dock);
const hullGap = state => Math.min(...BOAT_HULL_OFFSETS.map(offset => {
  const px = state.x + Math.sin(state.heading) * offset;
  const pz = state.z + Math.cos(state.heading) * offset;
  const cx = Math.max(dock.ax, Math.min(dock.bx, px));
  return Math.hypot(px - cx, pz - dock.az) - dock.halfWidth - BOAT_HULL_RADIUS;
}));

test('dock barrier matches the rendered planks', () => {
  assert.ok(Math.abs(dock.ax - -12.71) < 0.02 && Math.abs(dock.bx - -4.49) < 0.02);
  assert.ok(Math.abs(dock.az - 17.1) < 1e-9 && Math.abs(dock.bz - 17.1) < 1e-9);
});

for (const [name, start, input] of [
  ['from the north', { x: -7, z: 10, heading: 0 }, { moveX: 0, moveZ: 1 }],
  ['from the south', { x: -7, z: 24, heading: Math.PI }, { moveX: 0, moveZ: -1 }],
  ['diagonally with boost', { x: -1, z: 11, heading: -Math.PI / 4 }, { moveX: -0.7, moveZ: 0.7, boost: true }],
  ['head on at the tip', { x: 4, z: 17.1, heading: -Math.PI / 2 }, { moveX: -1, moveZ: 0 }],
]) {
  test(`the hull never passes through the dock ${name}`, () => {
    const state = createBoatState(start);
    for (let i = 0; i < 600; i += 1) {
      stepBoat(state, { ...input, dt: 1 / 60 });
      resolveBoatBarriers(state, [dock]);
      assert.ok(hullGap(state) > -0.05, `overlap ${hullGap(state).toFixed(2)} at step ${i}`);
    }
  });
}

test('without barriers the trajectory is unchanged', () => {
  const a = createBoatState({ x: 0, z: 0, heading: 0 });
  const b = createBoatState({ x: 0, z: 0, heading: 0 });
  for (let i = 0; i < 120; i += 1) {
    stepBoat(a, { moveX: 0.5, moveZ: 1, dt: 1 / 60 });
    stepBoat(b, { moveX: 0.5, moveZ: 1, dt: 1 / 60 });
    resolveBoatBarriers(b, []);
  }
  assert.deepEqual(a, b);
});

test('auto sail gives up after being held still for 1.5 seconds', () => {
  let time = 0;
  for (let i = 0; i < 89; i += 1) time = isAutoSailStuck(time, 0.1, 1 / 60).time;
  assert.equal(isAutoSailStuck(time - 1 / 60, 0.1, 1 / 60).stuck, false);
  assert.equal(isAutoSailStuck(1.49, 0.1, 1 / 60).stuck, true);
  assert.equal(isAutoSailStuck(1.4, 2, 1 / 60).time, 0);
});
