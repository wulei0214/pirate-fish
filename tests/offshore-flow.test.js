import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ISLANDS } from '../src/game/scene.js';
import { PORT_LAYOUT, getDockBarrier } from '../src/game/scene-art.js';
import { offshorePort, OFFSHORE_GROUNDS, OFFSHORE_FUEL } from '../src/game/offshore-config.js';
import { createOffshoreVoyage, startOffshoreVoyage, deployOffshorePot, stepOffshoreVoyage, haulOffshorePot, sortOffshorePot, deliverOffshoreVoyage } from '../src/game/offshore-loop.js';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const main = read('src/main.js');

test('远海原型由独立入口接线，默认六群关闭、只按真实位移推进并隔离旧生态与观察', () => {
  for (const pattern of [
    /offshore:\s*true/,
    /fishSystem\?\.setOffshoreEnabled\(false\)/,
    /fishSystem\.setOffshoreEnabled\(true\)/,
    /createOffshoreVoyage\(\{ seed, port: offshorePortPoint \}\)/,
    /stepOffshoreVoyage\(offshore, dt, \{ boat, boost: isBoostHeld\(keys\) && !offshoreSeine\?\.active\(\), paused: false, wallDt \}\)/,
    /stepOffshoreObservation\(offshore, dt, boat, fishSystem\?\.getAllSchoolStatus\(\) \?\? \[\]\)/,
    /if \(!offshore\) ecoRuntime\?\.step/,
    /offshoreInteraction\(offshoreRun, boat\)/,
    /confirmOffshoreSort\(potId\)/,
  ]) assert.match(main, pattern);
  assert.match(read('index.html'), /id="menu-offshore-loop"[^>]*>\s*<strong>远海捕鱼<\/strong>/);
  assert.doesNotMatch(read('src/game/offshore-loop.js'), /localStorage|sessionStorage|Date\.now|performance\.now|setInterval|setTimeout/);
  assert.doesNotMatch(read('src/game/offshore-ui.js'), /localStorage|sessionStorage/);
  assert.doesNotMatch(main, /haidao\.offshore|haidao\.voyage/);
});

test('港口由原栈桥推导且完整两笼航次可交付，重新进入创建新航次而非继承结果', () => {
  const portIsland = ISLANDS.find(island => island.type === 'port');
  const port = offshorePort(portIsland, PORT_LAYOUT.dock);
  const barrier = getDockBarrier(portIsland, PORT_LAYOUT.dock);
  // 新靠泊点位于栈桥外侧、深水中；与旧航道和鱼群坐标不冲突。
  assert.ok(port.z > barrier.az + 2 && port.z > 17.1);
  const run = createOffshoreVoyage({ seed: 77, port });
  assert.equal(startOffshoreVoyage(run, { ...port, speed: 0 }).ok, true);
  for (const ground of OFFSHORE_GROUNDS) {
    assert.equal(deployOffshorePot(run, ground.id, { ...ground, speed: 0 }).ok, true);
  }
  for (const pot of run.pots) {
    for (let remaining = 45; remaining > 1e-9; remaining -= 0.5) {
      stepOffshoreVoyage(run, Math.min(0.5, remaining), { boat: { x: OFFSHORE_GROUNDS[0].x, z: OFFSHORE_GROUNDS[0].z, speed: 0 } });
    }
    const point = pot.groundId === 'A' ? OFFSHORE_GROUNDS[0] : OFFSHORE_GROUNDS[1];
    assert.equal(haulOffshorePot(run, pot.potId, { ...point, speed: 0 }).ok, true);
    for (let i = 0; i < 30; i += 1) stepOffshoreVoyage(run, 0.1, { boat: { ...point, speed: 0 } });
    assert.equal(pot.state, 'retrieved');
    assert.equal(sortOffshorePot(run, pot.potId).ok, true);
  }
  assert.equal(deliverOffshoreVoyage(run, { ...port, speed: 0 }).ok, true);
  assert.equal(run.phase, 'completed');
  assert.ok(run.report.elapsed >= 45);
  assert.ok(OFFSHORE_FUEL.initial >= 100);
  const restarted = createOffshoreVoyage({ seed: 78, port });
  assert.equal(restarted.phase, 'preparing');
  assert.equal(restarted.fuel, OFFSHORE_FUEL.initial);
  assert.ok(restarted.pots.every(pot => pot.state === 'carried' && pot.catch === null));
  assert.deepEqual(restarted.counts, { male: 0, released: 0, empty: 0 });
});
