import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { readBoat } from './smoke-performance.mjs';

// 外礁首站，390×844 触屏。航行中只读海图；不注入输入事件、不拨快时钟。
function chartState() {
  const el = id => document.getElementById(id);
  const position = id => {
    const { e: x, f: z } = el(id).transform.baseVal.getItem(0).matrix;
    return { x, z };
  };
  const boat = position('chart-boat'), school = position('chart-target');
  const line = Array.from(el('chart-course').points, p => [p.x, p.y]);
  return {
    boat, school, line, distance: Math.hypot(boat.x - school.x, boat.z - school.z),
    clock: el('trail-clock').textContent, station: el('trail-name').textContent,
    hint: el('trail-hint').textContent, pilot: el('trail-pilot').textContent,
    stamps: el('trail-stamps').getAttribute('aria-label'), codex: el('codex-toggle').textContent,
  };
}

export async function checkPilot({ page, shot }) {
  const records = {};
  async function until(label, condition, timeout = 15000) {
    const end = Date.now() + timeout;
    for (;;) {
      const state = await page.evaluate(chartState);
      if (condition(state)) {
        records[label] = state;
        return state;
      }
      assert.ok(Date.now() < end, `${label} 超时：${JSON.stringify(state)}`);
      await delay(60);
    }
  }
  const guiding = state => state.pilot === '停止领航';
  const manual = state => state.pilot === '开始领航';
  async function start(label) {
    await page.tap('#trail-pilot');
    return until(label, guiding);
  }
  async function drive(key, label, reached) {
    await page.keyboard.down(key);
    try { return await until(label, s => manual(s) && reached(s)); }
    finally { await page.keyboard.up(key); }
  }

  const launch = await until('launch', guiding);
  assert.match(launch.station, /1\/3 · 余烬橙/);
  assert.deepEqual(launch.line.slice(1, 3), [[32, 35], [37, 23]]);
  await page.tap('#trail-pilot');
  const stop = await until('stop', manual);
  await delay(500);
  const idle = await until('idle', manual);
  assert.ok(Math.hypot(idle.boat.x - stop.boat.x, idle.boat.z - stop.boat.z) < 0.3);
  const wasd = await start('beforeWASD');
  await drive('d', 'wasd', s => s.boat.x > wasd.boat.x + 1);
  const water = await start('beforeWater');
  // 船的东南侧是外海，和首段向东的原航向不同；无效点击也会关领航，必须验证真实转向。
  const tap = records.tap = { x: 310, y: 515 };
  assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, tap), 'game-canvas');
  await page.touchscreen.tap(tap.x, tap.y);
  await until('water', s => manual(s) && s.boat.z > water.boat.z + 1);
  await shot('pilot-water');

  await start('towardTurn');
  await until('beforeTurn', s => guiding(s) && s.boat.x > 22, 35000);
  const passed = await drive('ArrowRight', 'passedTurn', s => {
    records.arrowTakeover ??= s;
    return s.boat.x > 32.6;
  });
  assert.deepEqual(records.arrowTakeover.line.slice(1, -1), [[32, 35], [37, 23]], '必须先接管再过点');
  assert.ok(Math.hypot(passed.boat.x - 32, passed.boat.z - 35) < 2.65);
  assert.deepEqual(passed.line.slice(1, -1), [[37, 23]]);
  await shot('pilot-manual-turn');
  const resumed = await start('afterTurn');
  assert.deepEqual(resumed.line.slice(1, -1), [[37, 23]]);
  await page.tap('#pause-button');
  await page.waitForSelector('#pause-panel', { visible: true });
  const paused = await until('paused', guiding);
  await delay(1200);
  assert.deepEqual(await until('frozen', guiding), paused, '暂停应冻结船、鱼群、计时与航点');
  await page.tap('#pause-resume');
  await page.waitForSelector('#pause-panel', { hidden: true });
  const onward = await until('onward', s => {
    assert.ok(guiding(s) && s.boat.x > 32 && s.station === paused.station, '继续领航不得折回首个航点');
    assert.deepEqual(s.line.slice(1, -1), [[37, 23]]);
    return s.boat.z < paused.boat.z - 4;
  });
  assert.notEqual(onward.clock, paused.clock, '继续后计时应恢复');
  await shot('pilot-onward');

  // 手动穿过观察圈，等真实鱼群漂移、船驶到另一侧，验证重领航只重新接近实时群心。
  const approach = await until('approach', s => guiding(s) && s.line.length === 2 && s.distance < 10, 30000);
  const beyond = await drive('w', 'beyond', s => s.boat.z < s.school.z - 11);
  assert.equal(beyond.station, approach.station);
  assert.equal(beyond.line.length, 2);
  const drift = records.schoolDrift = Math.hypot(beyond.school.x - approach.school.x, beyond.school.z - approach.school.z);
  assert.ok(drift > 0.1, '实时群心应产生位移');
  await shot('pilot-drift');
  const rejoin = await start('rejoin');
  assert.equal(rejoin.line.length, 2);
  const observing = await until('observing', s => guiding(s) && s.distance < 10 && /静观中 · [1-9]\d%/.test(s.hint), 35000);
  assert.equal(observing.line.length, 2);
  assert.equal(observing.station, approach.station);
  for (const s of [approach, beyond, observing]) {
    const [x, z] = s.line.at(-1);
    assert.ok(Math.abs(x - s.school.x) <= 0.051 && Math.abs(z - s.school.z) <= 0.051, '海图末点必须追踪实时鱼群');
  }
  await shot('pilot-reapproach');
  const visited = await until('visited', s => manual(s) && s.station.includes('珊瑚粉'), 30000);
  assert.match(visited.stamps, /已完成 1 站，静海印 0 枚/, '穿过目标群后仍可过站，但不能获得静海印');
  const before = records.beforeExit = await readBoat(page);
  await page.tap('#exit-trail');
  await page.waitForSelector('#herd-toggle', { visible: true });
  const after = records.afterExit = await readBoat(page);
  assert.ok(Math.hypot(after.x - before.x, after.z - before.z) < 0.5 && Math.abs(after.heading - before.heading) < 0.1);
  assert.ok(await page.evaluate(() => ['trail-hud', 'trail-beacon', 'exit-trail', 'trail-again'].every(id => document.getElementById(id).hidden)
    && !document.getElementById('chart-course').points.length));
  await page.tap('#herd-toggle');
  await page.waitForSelector('#herd-status', { visible: true });
  records.herd = await page.$eval('#herd-status', el => el.textContent);
  assert.match(records.herd, /入湾 \d+\/\d+/);
  await page.tap('#herd-toggle');
  await page.waitForSelector('#herd-status', { hidden: true });
  await page.tap('#codex-toggle');
  await page.waitForSelector('#codex-panel', { visible: true });
  records.codex = await page.$$eval('#codex-list .is-found', entries => entries.map(item => item.dataset.species));
  assert.ok(records.codex.includes('orange'));
  assert.equal(await page.$eval('#codex-toggle', el => el.textContent), visited.codex);
  await shot('pilot-free-codex');
  return records;
}
