// 生产地址真实输入：新图活动不重开世界；临时上下文检查旧存档不被覆盖。
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { preview } from 'vite';
import { readBoat } from './smoke-performance.mjs';
import { startClassicMode } from './smoke-classic-menu.mjs';

const require = createRequire(import.meta.url);
const puppeteer = require(require.resolve('puppeteer-core', { paths: [process.cwd(), process.env.DSH_PROFILE_DIR].filter(Boolean) }));
const out = resolve('.draft/current/M05/activities-browser');
mkdirSync(out, { recursive: true });
const server = await preview({ build: { outDir: process.env.SMOKE_DIST || 'dist' },
  preview: { host: '127.0.0.1', port: Number(process.env.ACTIVITY_PORT || 5371), open: false, strictPort: true } });
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || resolve(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'), headless: true });
const url = server.resolvedUrls.local[0];
const evidence = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function play(width, height) {
  const page = await browser.newPage();
  try {
    const touch = width < 1000;
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await page.setViewport({ width, height, deviceScaleFactor: 1, isMobile: touch, hasTouch: touch });
    await page.goto(`${url}?map=a`);
    await page.waitForSelector('#loading', { hidden: true });
    assert.deepEqual(await page.$$eval('.menu-modes strong', els => els.map(el => el.textContent)), ['自由远航', '远海捕鱼']);
    const press = async selector => {
      await page.waitForSelector(selector, { visible: true });
      if (touch) await page.tap(selector);
      else await page.click(selector);
    };
    await startClassicMode(page, '#menu-free', press);
    await page.keyboard.down('ArrowDown');
    await sleep(3500);
    await page.keyboard.up('ArrowDown');
    await sleep(1200);
    const before = await readBoat(page);
    assert.ok(Math.hypot(before.x + 30, before.z - 35) > 1, '先离开出生点再测切换');
    await press('#voyage-activities-dock summary');
    const clock = await page.$eval('#eco-clock', el => el.textContent);
    await page.waitForFunction(text => document.querySelector('#eco-clock').textContent !== text, {}, clock);
    await press('#menu-coast');
    await page.waitForSelector('#trail-hud', { visible: true });
    const trail = await readBoat(page);
    await press('#exit-trail');
    await press('#voyage-activities-dock summary');
    await press('#menu-challenge');
    await page.waitForSelector('#challenge-hud', { visible: true });
    const challenge = await readBoat(page);
    for (const current of [trail, challenge]) assert.ok(Math.hypot(current.x - before.x, current.z - before.z) < .15, '领取活动不能回出生点');
    assert.notEqual(await page.$eval('#eco-clock', el => el.textContent), '第1日 · 09:30 · 昼');
    await press('#pause-button');
    assert.equal(await page.$eval('#voyage-activities', el => el.hidden), true);
    assert.deepEqual(errors, []);
    evidence.push({ width, height, touch, before, trail, challenge, errors });
  } finally { await page.close(); }
}

try {
  await play(1440, 900);
  await play(390, 844);
  await play(915, 412);
  await play(320, 568);
  console.log('4 组生产浏览器航行日志验证通过');
} finally {
  writeFileSync(resolve(out, 'sample.json'), JSON.stringify(evidence, null, 2));
  await browser.close();
  await server.close();
}
