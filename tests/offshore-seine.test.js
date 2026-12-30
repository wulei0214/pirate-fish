import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createOffshoreVoyage, startOffshoreVoyage, deliverOffshoreVoyage, recordOffshoreSeine } from '../src/game/offshore-loop.js';
import { createOffshoreSeine } from '../src/game/offshore-seine.js';
import { createBoatState, stepBoat } from '../src/game/boat.js';
import * as boatGeometry from '../src/game/seine-boat.js';

test('空网或取消不入舱，成功围网只能记一次并可随同一艘船返港', () => {
  const port = { x: 0, z: 0, speed: 0 };
  const voyage = createOffshoreVoyage({ port });
  startOffshoreVoyage(voyage, port);
  assert.equal(recordOffshoreSeine(voyage, { setId: 1, kind: 'empty', count: 0 }).ok, false);
  assert.equal(recordOffshoreSeine(voyage, { setId: 2, kind: 'cancel', count: 3 }).ok, false);
  assert.equal(deliverOffshoreVoyage(voyage, port).ok, false);
  const set = { setId: 3, kind: 'success', count: 4, ground: '银湾' };
  assert.equal(recordOffshoreSeine(voyage, set).ok, true);
  assert.equal(recordOffshoreSeine(voyage, set).ok, false);
  assert.equal(deliverOffshoreVoyage(voyage, port).ok, true);
  assert.equal(voyage.report.deployedCount, 0);
  assert.equal(voyage.report.netFish, 4);
});

test('净空检查覆盖网底内收的水域，而不是只查封口线', () => {
  const nodes = [{ x: -6, z: -6 }, { x: 6, z: -6 }, { x: 6, z: 6 }, { x: -6, z: 6 }];
  const shallow = (x, z) => Math.abs(x) < .6 && Math.abs(z) < .6 ? 1.8 : 3.5;
  const wall = boatGeometry.netObstruction({ getWaterDepth: shallow, barriers: [], buoys: [] });
  assert.equal(wall(nodes[0], nodes[3]), false, '实际网线没有碰到圈内浅点');
  assert.ok(Math.abs(boatGeometry.netBottomClearance(nodes, shallow) + .4) < 1e-9);
  assert.ok(boatGeometry.netBottomClearance(nodes, () => 3.5) > 1.2);
});

test('挂在远海船上的围网复用实例与时间，按平常驾驶完成一网后恢复原输入', () => {
  const port = { x: -11, z: 0, speed: 0 };
  const run = createOffshoreVoyage({ port });
  const boat = createBoatState({ ...port, heading: Math.PI });
  startOffshoreVoyage(run, boat);
  let bound = null, finish = null;
  const work = createOffshoreSeine({ world: new THREE.Group(), camera: new THREE.OrthographicCamera(), boat,
    grounds: [{ name: '测试场', x: 0, z: 0, schoolId: 5 }], fishSystem: {
      setSeineFish(samples, id) { bound = samples === null ? null : { samples, id }; },
    }, getWaterDepth: () => 3.5, barriers: [], buoys: [], clearInput() {}, onFinish(value) { finish = value; },
  });
  assert.equal(work.act(run), true);
  assert.equal(boat.x, -11);
  assert.equal(bound.id, 5);
  assert.equal(bound.samples.length, 15);
  assert.equal(work.act(run), true);
  const dt = 1 / 60;
  for (let i = 0; i < 60 * 37 && !finish; i++) {
    const aim = Math.PI - (Math.floor(((Math.PI - boat.heading) + .45) / (Math.PI / 2)) + 1) * Math.PI / 2;
    const hand = work.turnLimited() ? { moveX: Math.sin(aim), moveZ: Math.cos(aim) } : { moveX: 0, moveZ: 0 };
    const command = work.movement(hand, {});
    stepBoat(boat, { ...command.input, dt }, { workSpeed: command.workSpeed });
    run.time += dt;
    work.step(run, dt);
    if (work.phase === 'closed') work.act(run);
  }
  assert.equal(finish?.kind, 'success', finish?.reason);
  assert.equal(run.netCatches.length, 1);
  assert.equal(bound, null);
  assert.equal(work.active(), false);
  boat.x = -11;
  boat.z = 0;
  assert.equal(work.act(run), false, '已留取渔获的渔场不能靠重开自动刷回同一批鱼');
  assert.equal(work.movement({}, { throttle: .5 }).input.throttle, .5);
});
