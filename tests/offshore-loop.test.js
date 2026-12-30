import test from 'node:test';
import assert from 'node:assert/strict';
import * as loop from '../src/game/offshore-loop.js';
import { OFFSHORE_GROUNDS } from '../src/game/offshore-config.js';

const port = { x: -30, z: 35 };
const boatAt = (point, speed = 0) => ({ x: point.x, z: point.z, speed });
function active(seed = 123) {
  const run = loop.createOffshoreVoyage({ seed, port });
  assert.equal(loop.startOffshoreVoyage(run, boatAt(port)).ok, true);
  return run;
}
function advance(run, seconds, boat) {
  for (let left = seconds; left > 1e-8; left -= 0.25) {
    loop.stepOffshoreVoyage(run, Math.min(0.25, left), { boat });
  }
}
function retrieve(run, ground) {
  const pot = run.pots.find(p => p.groundId === ground.id);
  assert.equal(loop.haulOffshorePot(run, pot.potId, boatAt(ground)).ok, true);
  advance(run, 3, boatAt(ground));
  assert.equal(pot.state, 'retrieved');
  return pot;
}

test('two pots complete independent deploy, soak, haul, explicit sort and delivery exactly once', () => {
  const run = active();
  const [a, b] = OFFSHORE_GROUNDS;
  assert.equal(loop.deliverOffshoreVoyage(run, boatAt(port)).ok, false);
  assert.equal(loop.deployOffshorePot(run, 'A', boatAt(a)).ok, true);
  assert.equal(loop.deployOffshorePot(run, 'A', boatAt(a)).ok, false);
  advance(run, 15, boatAt(a));
  assert.equal(loop.deployOffshorePot(run, 'B', boatAt(b)).ok, true);
  advance(run, 45, boatAt(b));
  const first = retrieve(run, a);
  assert.equal(first.sorted, false);
  const frozen = first.soakSeconds;
  assert.equal(loop.sortOffshorePot(run, first.potId).ok, true);
  assert.equal(loop.sortOffshorePot(run, first.potId).ok, false);
  const second = retrieve(run, b);
  assert.equal(loop.deliverOffshoreVoyage(run, boatAt(port)).ok, false);
  assert.equal(loop.sortOffshorePot(run, second.potId).ok, true);
  assert.equal(first.soakSeconds, frozen);
  assert.equal(loop.deliverOffshoreVoyage(run, boatAt(port, 2)).ok, false);
  assert.equal(loop.deliverOffshoreVoyage(run, boatAt(a)).ok, false);
  assert.equal(loop.deliverOffshoreVoyage(run, boatAt(port)).ok, true);
  assert.equal(run.phase, 'completed');
  assert.equal(run.report.deployedCount, 2);
  assert.equal(run.report.male + run.report.released + run.report.empty, 2);
  assert.equal(run.report.pots[0].soakSeconds, frozen);
  const report = structuredClone(run.report);
  assert.equal(loop.deliverOffshoreVoyage(run, boatAt(port)).ok, false);
  assert.deepEqual(run.report, report);
});

test('one ground is enough for a valid trip and a new run clears all voyage state', () => {
  const run = active();
  const a = OFFSHORE_GROUNDS[0];
  loop.deployOffshorePot(run, 'A', boatAt(a));
  advance(run, 45, boatAt(a));
  const pot = retrieve(run, a);
  loop.sortOffshorePot(run, pot.potId);
  assert.equal(loop.deliverOffshoreVoyage(run, boatAt(port)).ok, true);
  assert.equal(run.report.deployedCount, 1);
  const fresh = loop.createOffshoreVoyage({ seed: 1, port });
  assert.equal(fresh.phase, 'preparing');
  assert.equal(fresh.time, 0);
  assert.equal(fresh.report, null);
  assert.deepEqual(fresh.observations, []);
  assert.ok(fresh.pots.every(p => p.state === 'carried' && p.catch === null));
});

test('interaction gates explain wrong ground, too far, too fast, immature and repeated hauling', () => {
  const run = active();
  const [a, b] = OFFSHORE_GROUNDS;
  assert.match(loop.deployOffshorePot(run, 'missing', boatAt(a)).reason, /渔场/);
  assert.match(loop.deployOffshorePot(run, 'A', boatAt(port)).reason, /距离/);
  assert.match(loop.deployOffshorePot(run, 'A', boatAt(a, -1.1)).reason, /减速/);
  const { potId } = loop.deployOffshorePot(run, 'A', boatAt(a, 1));
  assert.equal(loop.haulOffshorePot(run, potId, boatAt(a)).ok, false);
  advance(run, 45, boatAt(b));
  assert.match(loop.haulOffshorePot(run, potId, boatAt(b)).reason, /距离/);
  assert.equal(loop.haulOffshorePot(run, potId, boatAt(a)).ok, true);
  assert.equal(loop.haulOffshorePot(run, potId, boatAt(a)).ok, false);
  advance(run, 2, boatAt(a));
  advance(run, 0.25, boatAt(b));
  const pot = run.pots.find(p => p.potId === potId);
  assert.equal(pot.state, 'ready');
  assert.equal(pot.haulSeconds, 0);
  assert.equal(loop.haulOffshorePot(run, potId, boatAt(a)).ok, true);
  advance(run, 2.75, boatAt(a));
  assert.equal(pot.state, 'hauling');
  advance(run, 0.25, boatAt(a));
  assert.equal(pot.state, 'retrieved');
  assert.equal(pot.haulSeconds, 3, '完成起笼时应记录精确的模拟时长');
  assert.equal(loop.haulOffshorePot(run, potId, boatAt(a)).ok, false);
});

test('seed, pot and ground fix the result before retrieval; distribution follows each ground weights', () => {
  const hits = { A: { male: 0, undersized: 0, female: 0, empty: 0 }, B: { male: 0, undersized: 0, female: 0, empty: 0 } };
  for (let seed = 0; seed < 2000; seed += 1) {
    const run = active(seed);
    for (const ground of OFFSHORE_GROUNDS) {
      loop.deployOffshorePot(run, ground.id, boatAt(ground));
      const pot = run.pots.find(p => p.groundId === ground.id);
      hits[ground.id][pot.catch] += 1;
      const same = active(seed);
      if (ground.id === 'B') loop.deployOffshorePot(same, 'A', boatAt(OFFSHORE_GROUNDS[0]));
      loop.deployOffshorePot(same, ground.id, boatAt(ground));
      assert.equal(same.pots.find(p => p.groundId === ground.id).catch, pot.catch);
      assert.equal(loop.deployOffshorePot(run, ground.id, boatAt(ground)).ok, false);
      assert.equal(run.pots.find(p => p.groundId === ground.id).catch, pot.catch);
    }
  }
  for (const [ground, expected] of [['A', [0.4, 0.25, 0.15, 0.2]], ['B', [0.3, 0.2, 0.2, 0.3]]]) {
    Object.values(hits[ground]).forEach((count, i) => assert.ok(Math.abs(count / 2000 - expected[i]) < 0.04, JSON.stringify(hits)));
  }
});

test('each result is explicitly sorted into keep, release or empty with no duplicate credit', () => {
  const seen = new Set();
  for (let seed = 0; seed < 100 && seen.size < 4; seed += 1) {
    const run = active(seed), a = OFFSHORE_GROUNDS[0];
    loop.deployOffshorePot(run, 'A', boatAt(a));
    advance(run, 45, boatAt(a));
    const pot = retrieve(run, a);
    assert.deepEqual(run.counts, { male: 0, released: 0, empty: 0 });
    loop.sortOffshorePot(run, pot.potId);
    assert.deepEqual(run.counts, { male: Number(pot.catch === 'male'), released: Number(['undersized', 'female'].includes(pot.catch)), empty: Number(pot.catch === 'empty') });
    const counts = { ...run.counts };
    loop.sortOffshorePot(run, pot.potId);
    assert.deepEqual(run.counts, counts);
    seen.add(pot.catch);
  }
  assert.equal(seen.size, 4);
});

test('自然60Hz起笼完成时统一吸附到3秒，报告不留下浮点欠时', () => {
  const run = active(), ground = OFFSHORE_GROUNDS[0];
  const deployed = loop.deployOffshorePot(run, 'A', boatAt(ground));
  advance(run, 45, boatAt(ground));
  loop.haulOffshorePot(run, deployed.potId, boatAt(ground));
  for (let i = 0; i < 180; i++) loop.stepOffshoreVoyage(run, 1 / 60, { boat: boatAt(ground) });
  const pot = run.pots.find(item => item.potId === deployed.potId);
  assert.equal(pot.state, 'retrieved');
  assert.equal(pot.haulSeconds, 3);
});

test('paused, inactive and invalid steps cannot advance state, and snapshot cannot mutate the run', () => {
  const run = active(), a = OFFSHORE_GROUNDS[0];
  loop.deployOffshorePot(run, 'A', boatAt(a));
  loop.stepOffshoreVoyage(run, 0.25, { boat: boatAt(a), paused: true });
  const paused = loop.offshoreSnapshot(run);
  loop.stepOffshoreVoyage(run, 0.25, { boat: boatAt(a), paused: true });
  assert.deepEqual(loop.offshoreSnapshot(run), paused);
  assert.equal(loop.deployOffshorePot(run, 'B', boatAt(OFFSHORE_GROUNDS[1])).ok, false);
  for (const dt of [NaN, Infinity, -1, 0, 1000]) {
    loop.stepOffshoreVoyage(run, dt, { boat: boatAt(a) });
    assert.deepEqual(loop.offshoreSnapshot(run), paused);
  }
  for (const boat of [{ x: NaN, z: 0, speed: 0 }, { x: 1e10, z: 0, speed: 0 }, { ...a, speed: Infinity }]) {
    loop.stepOffshoreVoyage(run, 0.25, { boat });
    assert.deepEqual(loop.offshoreSnapshot(run), paused);
  }
  const detached = loop.offshoreSnapshot(run);
  detached.pots[0].state = 'retrieved';
  assert.equal(run.pots[0].state, 'soaking');
  const fresh = loop.createOffshoreVoyage({ seed: 1, port });
  loop.stepOffshoreVoyage(fresh, 1, { boat: boatAt(port) });
  assert.equal(fresh.time, 0);
});

test('nearest interaction proposes correct action and gives useful rejection reasons', () => {
  const run = active(), a = OFFSHORE_GROUNDS[0];
  assert.equal(loop.offshoreInteraction(run, boatAt(a)).kind, 'deploy');
  assert.match(loop.offshoreInteraction(run, boatAt(a, 2)).reason, /减速/);
  loop.deployOffshorePot(run, 'A', boatAt(a));
  assert.equal(loop.offshoreInteraction(run, boatAt(a)).kind, 'haul');
  assert.match(loop.offshoreInteraction(run, boatAt(a)).reason, /尚未/);
  advance(run, 45, boatAt(a));
  retrieve(run, a);
  assert.equal(loop.offshoreInteraction(run, boatAt(a)).kind, 'sort');
  loop.sortOffshorePot(run, run.pots[0].potId);
  assert.equal(loop.offshoreInteraction(run, boatAt(port)).kind, 'deliver');
});

test('offshore observation uses existing B2 duration, decay, speed and species grouping without changing old mapping', () => {
  const run = active(), boat = boatAt({ x: 0, z: -140 });
  const schools = [{ id: 6, x: 0, z: -140, alert: 0, flee: 0 }];
  for (let i = 0; i < 4; i += 1) loop.stepOffshoreObservation(run, 0.5, boat, schools);
  assert.equal(run.observations.length, 0);
  loop.stepOffshoreObservation(run, 0.5, { ...boat, speed: 2 }, schools);
  loop.stepOffshoreObservation(run, 0.5, boat, schools);
  assert.equal(run.observations.length, 0);
  loop.stepOffshoreObservation(run, 1, boat, schools);
  assert.equal(run.observations[0].speciesId, 'silver');
  assert.equal(run.observations[0].sourceSchoolId, 6);
  for (let i = 0; i < 5; i += 1) loop.stepOffshoreObservation(run, 1, boat, [{ ...schools[0], id: 0 }]);
  assert.equal(run.observations.length, 1);
  run.paused = true;
  const before = loop.offshoreSnapshot(run);
  loop.stepOffshoreObservation(run, 1, boat, [{ id: 7, ...boat }]);
  assert.deepEqual(loop.offshoreSnapshot(run), before);
});
