import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { CAREER_STORAGE_KEY } from '../src/career/save.js';
import { CONFIG } from '../src/career/config.js';
import { BERTH, GATE, berthFor, groundsFor } from '../src/career/map-coords.js';

const oceanPort = process.argv.includes('--ocean-port');
const out = resolve(oceanPort ? '.draft/current/P1-smoke-ocean-port' : '.draft/current/P1-smoke');
const ROCK_LEE = groundsFor('ocean')[1];
const CIRCLE_MS = Math.ceil((Math.PI * 2 + .15) / CONFIG.helmSteerRate * 1000);
mkdirSync(out, { recursive: true });
const server = await preview({ build: { outDir: process.env.SMOKE_DIST || 'dist' },
  preview: { host: '127.0.0.1', port: 5376, strictPort: true, open: false } });
const marks = [];
const errors = [];
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || resolve(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe') });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('haidao.challenge.v1', '{"version":1,"bestScore":321,"bestStars":2,"bestTime":80}');
  });
  const url = server.resolvedUrls.local[0];
  await page.goto(url);
  await page.locator('#loading').waitFor({ state: 'hidden' });
  const classicAssets = ['/models/boat/motorboat.glb', '/textures/water_normal_0.png', '/textures/water_normal_1.png'];
  const assetLoads = Promise.all(classicAssets.map(asset => page.waitForResponse(response =>
    new URL(response.url()).pathname === asset && (response.ok() || response.status() === 304))));
  await page.locator('#menu-career').click();
  await Promise.all([assetLoads, page.locator('#career-app[aria-busy="false"]').waitFor(), page.locator('#career-port').waitFor()]);
  const read = () => page.evaluate(key => JSON.parse(localStorage.getItem(key))?.state, CAREER_STORAGE_KEY);
  const wait = async (predicate, label, timeout = 26000) => {
    const until = Date.now() + timeout;
    do {
      const state = await read();
      if (predicate(state)) return state;
      await page.waitForTimeout(140);
    } while (Date.now() < until);
    const s = await read();
    throw new Error(`${label}: ${JSON.stringify({phase:s?.phase,hour:s?.clock,weather:s?.trip?.weather,gear:s?.trip?.gear,remaining:s?.trip?.transit?.remaining})}`);
  };
  const mark = async label => {
    const s = await read();
    marks.push({ label, clock: s.clock, region: s.trip?.region ?? s.port, phase: s.phase, catch: s.trip?.catch, fuel: s.trip?.stocks.fuel });
    console.log(JSON.stringify(marks.at(-1)));
    await page.screenshot({ path: resolve(out, `${label}.png`) });
  };
  const click = id => page.locator(`#career-${id}`).click({ timeout: 8000 });
  const focus = () => page.locator('#career-sea').focus();
  const hold = async (keys, ms) => {
    await focus();
    for (const key of keys) await page.keyboard.down(key);
    await page.waitForTimeout(ms);
    for (const key of keys.slice().reverse()) await page.keyboard.up(key);
  };
  const position = async () => {
    await page.waitForFunction(() => document.querySelector('#career-guide')?.textContent.startsWith('位置'), null, { timeout: 5000 });
    const hint = await page.locator('#career-guide').textContent();
    const m = hint.match(/位置\s+(-?[\d.]+),\s*(-?[\d.]+).*?航向\s+(\d+)/);
    if (!m) throw new Error(`没有驾驶坐标：${hint}`);
    return { x: Number(m[1]), z: Number(m[2]), heading: Number(m[3]) * Math.PI / 180 };
  };
  const brake = () => hold(['x'], 260);
  async function drive(x, z, tolerance = 5) {
    for (let turn = 0; turn < 32; turn++) {
      const p = await position();
      const range = Math.hypot(x - p.x, z - p.z);
      if (range <= tolerance) { await brake(); return; }
      const heading = Math.atan2(x - p.x, z - p.z);
      const delta = Math.atan2(Math.sin(heading - p.heading), Math.cos(heading - p.heading));
      if (Math.abs(delta) > .13) await hold([delta > 0 ? 'd' : 'a', 'x'], Math.min(550, Math.abs(delta) / 1.45 * 1000));
      else await hold(['w'], Math.min(930, Math.max(220, range * 52)));
      await page.waitForTimeout(135);
    }
    throw new Error(`航点未到 ${x},${z} ${JSON.stringify(await position())}`);
  }
  async function cross(to) {
    await drive(GATE.x, GATE.z, 8);
    await focus();
    await page.keyboard.press('e');
    await page.waitForFunction(() => /跨区航行.*船速 [1-9][\d.]* 节/.test(document.querySelector('#career-guide').textContent),
      null, { timeout: 12000 });
    await wait(s => s?.trip?.region === to && !s.trip.transit, `进入${to}`, 80000);
    await mark(to);
  }
  const act = () => click('gear-act');
  const startGear = gear => page.locator(`[data-gear="${gear}"]`).click({ timeout: 8000 });
  const weatherWindow = (hours = 0) => wait(s => s?.phase === 'sailing' && s.trip.weather !== 'storm'
      && !(s.trip.forecast.weather === 'storm' && s.trip.forecast.hour > s.clock && s.trip.forecast.hour - s.clock <= hours), '等待作业天气', 52000);

  for (const [key, value] of Object.entries({ fuel: 175, food: 110, water: 150, ice: 42, bait: 22, medicine: 4 })) {
    await page.locator(`#career-supplies [name="${key}"]`).fill(String(value));
  }
  await click('depart');
  await wait(s => s?.phase === 'sailing', '离港');
  await page.waitForFunction(() => /船速 0\.0 格\/秒/.test(document.querySelector('#career-guide').textContent));
  await page.locator('#career-mode').selectOption('engine');
  await page.locator('#career-duty').selectOption('rest');
  await cross('ocean');
  assert.equal(await page.locator('#career-dock').isDisabled(), true, '航道口未进入远洋港靠泊范围');
  // 由西侧进点并摆正朝东，再下网；左转 W+A 的圆轨迹避开岩脊岛与海图边界。
  await drive(18, ROCK_LEE.z, 3);
  await drive(ROCK_LEE.x, ROCK_LEE.z, 3);
  await weatherWindow(4);
  await page.locator('#career-duty').selectOption('work');
  await startGear('seine');
  await act();
  await hold(['w', 'a'], CIRCLE_MS);
  await brake();
  await page.locator('#career-gear-act:not([disabled])').waitFor({ timeout: 16000 });
  await act();
  await wait(s => s?.trip?.gear?.stage === 'closed', '封圈', 16000);
  await act();
  await wait(s => s?.trip?.catch.some(item => item.source === 'seine'), '围网入舱');
  await mark('seine');

  await drive(ROCK_LEE.x, ROCK_LEE.z, 8);
  await weatherWindow(2);
  await startGear('rod');
  await wait(s => s?.trip?.gear?.stage === 'hooked', '咬钩');
  await hold(['Space'], 1730);
  await act();
  await wait(s => s?.trip?.catch.some(item => item.source === 'rod'), '竿线入舱');
  await mark('rod');

  await weatherWindow();
  await startGear('pot');
  await page.locator('#career-duty').selectOption('rest');
  await wait(s => s?.trip?.gear?.stage === 'ready', '蟹笼完成浸泡');
  await weatherWindow();
  await act();
  await wait(s => s?.trip?.gear?.stage === 'sorting', '起笼');
  await act();
  await wait(s => !s?.trip?.gear, '分拣');
  await mark('pot');
  assert.ok((await read()).trip.catch.some(item => item.source === 'pot'), '蟹笼应入舱');
  if (!oceanPort) await cross('home');
  assert.equal((await read()).phase, 'sailing', '靠港前须避开救援');
  const berth = oceanPort ? berthFor('ocean') : BERTH;
  await drive(berth.x, berth.z, 5);
  await focus();
  await page.keyboard.press('e');
  await wait(s => s.phase === 'arrived', '靠港');
  await mark('arrived');
  await click('settle');
  const settled = await wait(s => s.phase === 'port' && s.ledger.length === 1, '结算');
  const expectedDistance = oceanPort ? CONFIG.legDistance : CONFIG.legDistance * 2;
  assert.ok(Math.abs(settled.ledger[0].distance - expectedDistance) < 1e-9,
    `跨区里程应为 ${expectedDistance}，实际 ${settled.ledger[0].distance}`);
  assert.equal(settled.port, oceanPort ? 'ocean' : 'home');
  assert.equal(settled.ledger[0].port, settled.port);
  assert.equal(settled.ledger[0].lossReason, null);
  assert.ok(settled.ledger[0].events.some(event => event.type === 'weather'));
  await page.reload();
  await page.locator('#career-port').waitFor();
  assert.deepEqual(await read(), settled);
  assert.equal(await page.evaluate(() => localStorage.getItem('haidao.challenge.v1')), '{"version":1,"bestScore":321,"bestStars":2,"bestTime":80}');
  assert.deepEqual(errors, []);
  marks.push({ label: 'reload', receipt: settled.ledger[0], wallet: settled.wallet });
  console.log(`完成${oceanPort ? '远洋港靠泊' : '跨区往返'}，入账 ${settled.ledger[0].net} 金币`);
} finally {
  writeFileSync(resolve(out, '航次证据.json'), JSON.stringify({ marks, errors }, null, 2) + '\n');
  await browser?.close();
  await server.close();
}
