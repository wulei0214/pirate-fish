import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { WORLD } from '../src/career-v2/world.js';

// 同一隔离存档在此脚本拥有的服务间重启；不会用正式槽或改动用户浏览器。
const id = `smoke-${randomUUID()}`, out = resolve('.draft/current/v4试玩取证', id);
await mkdir(out, { recursive: true });
const report = { id, steps: [], errors: [], notices: [], sizes: [] };
const chrome = process.env.CHROME_PATH || resolve(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe');
const base = 'http://127.0.0.1:5422', address = `${base}/career.html?view=follow`;
let server, browser;
const endpoint = `${base}/api/career-v2/save`;
const visit = step => { report.steps.push(step); console.log(step); };
const read = async () => (await fetch(endpoint)).json();
async function start() {
  server = spawn(process.execPath, ['scripts/play-career-v2.mjs', '--test', id], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  await new Promise((done, fail) => {
    const timeout = setTimeout(() => fail(new Error('试玩服务启动超时')), 15000);
    const get = b => {
      const line = String(b); report.notices.push(line.trim());
      if (line.includes(address)) { clearTimeout(timeout); done(); }
    };
    server.stdout.on('data', get); server.stderr.on('data', get);
    server.on('error', e => { clearTimeout(timeout); fail(e); });
    server.on('exit', code => { clearTimeout(timeout); fail(new Error(`服务退出 ${code}`)); });
  });
}
async function stop() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  await new Promise(done => { server.once('exit', done); server.kill(); });
}
const numbers = async el => (await el.textContent()).match(/-?[\d.]+/g).map(Number);
let page;
async function launchPage() {
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', e => report.errors.push(e.message));
  page.on('console', msg => {
    if (msg.type() === 'error') report.errors.push(msg.text());
    else if (msg.type() === 'warning') report.notices.push(msg.text());
  });
  const response = await page.goto(address);
  assert.equal(response.status(), 200, '需实际加载 v4 入口页面');
  await page.locator('#v4-canvas').waitFor({ timeout: 15000 });
  await page.locator('#v4-loading').waitFor({ state: 'hidden', timeout: 15000 });
}
const pause = async () => { await page.keyboard.press('m'); await page.locator('#v4-chart-position').waitFor(); };
const resume = async () => { await page.keyboard.press('m'); await page.locator('#v4-canvas').focus(); };
const angle = a => Math.atan2(Math.sin(a), Math.cos(a));
async function position() {
  await pause();
  const [x, z] = await numbers(page.locator('#v4-chart-position'));
  await resume();
  const [h] = await numbers(page.locator('#v4-heading'));
  return { x, z, h: h * Math.PI / 180 };
}
async function smoothTurn(dest, initial) {
  const desired = Math.atan2(dest.x - initial.x, dest.z - initial.z);
  const delta = angle(desired - initial.h);
  if (Math.abs(delta) < .055) return;
  const key = delta > 0 ? 'd' : 'a';
  const started = Date.now();
  await page.keyboard.down(key);
  try {
    while (true) {
      const [heading] = await numbers(page.locator('#v4-heading'));
      if (Math.abs(angle(heading * Math.PI / 180 - desired)) < .12) break;
      assert.ok(Date.now() - started < 12000, `转舵无法对齐 ${desired}`);
      await page.waitForTimeout(35);
    }
  } finally { await page.keyboard.up(key); }
}
async function slowTo(limit) {
  await page.keyboard.press('x');
  await page.waitForFunction(value => /空挡/.test(document.querySelector('#v4-helm').textContent)
    && Number(document.querySelector('#v4-helm').textContent.match(/([\d.]+) 格/)[1]) <= value, limit, { timeout: 13000 });
}
async function navigate(dest, { passage = false } = {}) {
  await page.locator('#v4-canvas').focus();
  for (let step = 0; step < 170; step++) {
    const p = await position();
    const gap = Math.hypot(dest.x - p.x, dest.z - p.z);
    if (passage && gap < 10) return;
    if (gap < (dest.kind === 'fish' ? 8 : 4.4)) {
      const speed = (await numbers(page.locator('#v4-helm')))[0];
      if (speed <= (dest.kind === 'fish' ? .9 : 1.4)) return;
    }
    const speed = (await numbers(page.locator('#v4-helm')))[0];
    const h = Math.atan2(dest.x - p.x, dest.z - p.z);
    if (gap < 28 && speed > 4.5 && Math.abs(angle(h - p.h)) < .38) {
      await page.keyboard.press('s');
      await page.waitForTimeout(1150);
    } else if (gap <= 15 && speed > 2 && Math.abs(angle(h - p.h)) < .38) {
      await slowTo(.8);
    } else {
      if (/空挡/.test(await page.locator('#v4-helm').textContent())) await page.keyboard.press('w');
      if (gap > 48 && /前进一/.test(await page.locator('#v4-helm').textContent())) await page.keyboard.press('w');
      if (gap < 16 && Math.abs(angle(h - p.h)) < .22) {
        await page.waitForTimeout(420);
        await slowTo(.8);
      } else {
        await smoothTurn(dest, p);
        await page.waitForTimeout(gap > 60 ? 1700 : 350);
      }
    }
    if (step % 15 === 14) console.log(`${dest.id ?? '途经点'} 当前到目标 ${gap.toFixed(1)} 格`);
  }
  assert.fail(`无法抵达 ${JSON.stringify(dest)}`);
}

async function buyAndDepart() {
  await page.getByRole('button', { name: '开启补给与修船' }).click();
  await page.getByRole('button', { name: /补到标准库存/ }).click();
  await page.locator('.supply-account').getByText('172.00', { exact: true }).waitFor();
  const purchase = await read();
  assert.equal(purchase.state.wallet, 172);
  assert.equal(purchase.state.debt, 0);
  assert.deepEqual(purchase.state.stocks, { fuel:30, food:10, water:16, ice:10, bait:16, medicine:2, parts:4 });
  await page.getByRole('button', { name: '返回家里' }).click();
  await page.getByRole('button', { name: '出港', exact: true }).click();
  await page.locator('#v4-dialog').waitFor({ state: 'hidden' });
}

try {
  await start();
  assert.equal((await read()).revision, 0);
  browser = await chromium.launch({ executablePath: chrome, headless: true });
  await launchPage();
  for (const [width, height] of [[960, 600], [1440, 900], [1920, 1000]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(150);
    const valid = await page.evaluate(() => {
      const rects = ['.follow-brand','.follow-compass','.follow-weather','.follow-footer','dialog'].map(s => document.querySelector(s).getBoundingClientRect());
      for (let i = 0; i < rects.length; i++) for (let k = i + 1; k < rects.length; k++) {
        const a = rects[i], b = rects[k];
        if (a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top) return false;
      }
      return !document.querySelector('aside') && document.querySelector('canvas').width > 1;
    });
    assert.equal(valid, true, `控件重叠或画布未加载：${width}×${height}`);
    report.sizes.push([width, height]);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: resolve(out, '01-启航前.png') });
  await buyAndDepart(); visit('真实点击购买标准包并出港，余额 172');
  await page.locator('#v4-menu').click();
  await page.locator('#v4-close').click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'v4-canvas');
  await page.keyboard.press('w');
  await page.getByText(/前进一 ·/).waitFor();
  await page.keyboard.press('x');
  const fish = WORLD.routes[0].sites.find(p => p.kind === 'fish');
  await navigate(fish);
  await page.keyboard.press('e');
  await page.getByText('按住空格收线', { exact: true }).waitFor({ timeout: 12000 });
  await page.keyboard.down('Space');
  try {
    const until = Date.now() + 18000;
    while (await page.locator('#v4-rod').isVisible()) {
      assert.ok(Date.now() < until, '收线超时');
      if ((await page.locator('#v4-rod').innerText()).includes('松手')) {
        await page.keyboard.up('Space'); await page.waitForTimeout(350); await page.keyboard.down('Space');
      }
      await page.waitForTimeout(40);
    }
  } finally { await page.keyboard.up('Space'); }
  await page.locator('#v4-notice').filter({ hasText: /钓到.*8 千克/ }).waitFor();
  visit('航行至实际鱼点，低速 E 抛竿并用空格拉线入舱');
  const [home, coral] = WORLD.islands;
  await navigate({ id: '环礁外绕开浅礁', x: 250, z: 107 }, { passage: true });
  await navigate({ ...coral.berth, id: coral.id });
  await page.keyboard.press('e');
  await page.getByRole('button', { name: '交付物资并点灯' }).click();
  await page.getByText(/建交完成/).last().waitFor();
  await page.getByRole('button', { name: '取蓝贝壳' }).click();
  await page.getByText('已取得蓝贝壳', { exact: true }).waitFor();
  await page.screenshot({ path: resolve(out, '02-点灯取贝.png') });
  const before = await read();
  assert.equal(before.state.wish.taken, true);
  assert.deepEqual(before.state.friends, ['coral']);
  assert.equal(before.state.catch.length, 0);
  await page.close(); await stop(); await start(); await launchPage();
  assert.equal((await read()).revision, before.revision);
  await page.getByText('已取得蓝贝壳', { exact: true }).waitFor();
  visit('实际关页和重启服务，环礁灯与蓝贝壳仍在');
  await page.getByRole('button', { name: '继续航行' }).click();
  await page.locator('#v4-dialog').waitFor({ state:'hidden' });
  await navigate({ id: '返航绕开浅礁', x: 250, z: 104 }, { passage: true });
  await navigate({ id: '近港礁东侧转入主航道', x: 113, z: home.berth.z - 1 }, { passage: true });
  await navigate({ id: '母港东侧对准泊位', x: home.berth.x + 45, z: home.berth.z }, { passage: true });
  await navigate({ ...home.berth, id: home.id });
  await page.keyboard.press('e');
  await page.getByRole('button', { name: /结算渔获/ }).click();
  await page.getByRole('button', { name: /交给小满/ }).click();
  await page.getByText(/会发亮的石头/).first().waitFor();
  const end = await read();
  assert.equal(end.state.wallet, 222);
  assert.equal(end.state.wish.index, 1);
  assert.equal(end.state.trip, null);
  assert.deepEqual(report.errors, []);
  await page.screenshot({ path: resolve(out, '03-回家下一岛线索.png') });
  visit('返港结算、一次领奖，余额 222、下一岛线索出现');
  report.pass = true;
} catch (error) {
  report.failure = error.stack;
  if (page && !page.isClosed()) await page.screenshot({ path: resolve(out, '失败现场.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close(); await stop();
  await writeFile(resolve(out, '生产操作证据.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`证据：${out}`);
}
