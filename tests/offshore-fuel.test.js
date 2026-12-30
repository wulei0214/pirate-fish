import test from 'node:test';
import assert from 'node:assert/strict';
import { createBoatState, stepBoat } from '../src/game/boat.js';
import * as loop from '../src/game/offshore-loop.js';

function active() {
  const run = loop.createOffshoreVoyage({ seed: 1, port: { x: 0, z: 0 } });
  loop.startOffshoreVoyage(run, { x: 0, z: 0, speed: 0 });
  return run;
}
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} != ${b}`);

test('fuel follows actual displacement, boost multiplier and wall elapsed rather than simulation frames', () => {
  const run = active();
  loop.stepOffshoreVoyage(run, 0.1, { boat: { x: 3, z: 4, speed: 1 }, wallDt: 0.4 });
  near(run.distance, 5); near(run.fuel, 129.5); near(run.fuelUsed, 0.5);
  near(run.time, 0.1); near(run.elapsed, 0.4);
  loop.stepOffshoreVoyage(run, 0.1, { boat: { x: 6, z: 8, speed: 1 }, boost: true });
  near(run.fuelUsed, 1.125);
  const before = run.fuel;
  loop.stepOffshoreVoyage(run, 1, { boat: { x: 6, z: 8, speed: 0 } });
  near(run.fuel, before);
});

test('same route at 20 and 120 Hz costs the same and pause consumes neither fuel nor elapsed', () => {
  const runs = [20, 120].map(hz => {
    const run = active();
    for (let i = 1; i <= hz * 10; i += 1) loop.stepOffshoreVoyage(run, 1 / hz, { boat: { x: i / hz * 4, z: 0, speed: 4 }, boost: true });
    return run;
  });
  near(runs[0].fuelUsed, 5); near(runs[0].fuelUsed, runs[1].fuelUsed);
  const run = runs[0], fuel = run.fuel, elapsed = run.elapsed;
  loop.stepOffshoreVoyage(run, 1, { boat: { x: 40, z: 0, speed: 0 }, paused: true });
  near(run.fuel, fuel); near(run.elapsed, elapsed);
});

test('refuel is port-only and tracks added fuel without changing lifetime consumed fuel', () => {
  const run = active();
  loop.stepOffshoreVoyage(run, 1, { boat: { x: 10, z: 0, speed: 0 } });
  assert.equal(loop.refuelOffshoreVoyage(run, { x: 100, z: 0, speed: 0 }).ok, false);
  assert.equal(loop.refuelOffshoreVoyage(run, { x: 0, z: 0, speed: 2 }).ok, false);
  assert.equal(loop.refuelOffshoreVoyage(run, { x: 0, z: 0, speed: 0 }).ok, true);
  near(run.fuel, 130); near(run.fuelUsed, 1); near(run.fuelAdded, 1);
  assert.equal(loop.refuelOffshoreVoyage(run, { x: 0, z: 0, speed: 0 }).ok, false);
});

test('zero fuel is bounded and emergency controls cap existing momentum while preserving steering and other modes', () => {
  const run = active();
  run.fuel = 0.01;
  loop.stepOffshoreVoyage(run, 1, { boat: { x: 10, z: 0, speed: 0 } });
  near(run.fuel, 0); near(run.fuelUsed, 0.01);
  const boat = createBoatState({ x: 10, z: 0, heading: -Math.PI / 2 });
  Object.assign(boat, { vx: -6.5, vz: 0, speed: 6.5, boostProgress: 1 });
  const original = { throttle: 1, steer: 0.7, boost: true };
  const input = loop.offshoreEmergencyInput(run, original, boat, 0.05);
  near(input.throttle, 1.5 / 4.5); near(input.steer, 0.7);
  assert.equal(input.boost, false);
  assert.ok(boat.speed <= 1.5);
  for (let i = 0; i < 160; i += 1) {
    const sailing = loop.offshoreEmergencyInput(run, { throttle: 1, steer: 0 }, boat, 0.05);
    stepBoat(boat, { ...sailing, dt: 0.05 });
    loop.capOffshoreEmergencySpeed(run, boat);
    assert.ok(boat.speed <= 1.5 + 1e-9);
  }
  assert.ok(boat.x < 1, 'zero fuel boat can still return to port');
  for (const other of [null, { phase: 'active', fuel: 0 }, { ...run, phase: 'completed' }]) {
    const copy = structuredClone(boat);
    assert.equal(loop.offshoreEmergencyInput(other, original, copy, 0.05), original);
    assert.deepEqual(copy, boat);
  }
});

test('nonfinite or excessive dt, wallDt and boat positions do not corrupt fuel metrics', () => {
  const run = active(), before = loop.offshoreSnapshot(run);
  for (const options of [
    { boat: { x: Infinity, z: 0, speed: 0 } },
    { boat: { x: 0, z: 0, speed: 0 }, wallDt: NaN },
    { boat: { x: 0, z: 0, speed: 0 }, wallDt: 100000 },
    { boat: { x: 190, z: 0, speed: 0 } },
  ]) {
    loop.stepOffshoreVoyage(run, 0.1, options);
    assert.deepEqual(loop.offshoreSnapshot(run), before);
  }
});
