import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { WORLD } from '../src/career-v2/world.js';
import { CAREER_CAMERA_LAG_LIMIT, getCareerCameraPose, projectCareerGround } from '../src/career-v2/sea-view.js';
import { BOAT_LENGTH } from '../src/game/boat.js';
import { startClassicMode } from './smoke-classic-menu.mjs';

// 同一隔离存档在此脚本拥有的服务间重启；不会用正式槽或改动用户浏览器。
const id = `smoke-${randomUUID()}`, out = resolve('.draft/current/v4试玩取证', id);
await mkdir(out, { recursive: true });
const report = { id, steps: [], errors: [], notices: [], sizes: [], steering: [] };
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
const sizes = [[960,600],[1440,900],[1920,1000]];
const shot = async name => {
  const evidence = await page.evaluate(() => ({
    helm: document.querySelector('#v4-helm').innerText, heading: document.querySelector('#v4-heading').innerText,
    home: document.querySelector('#v4-home').innerText, arrow: document.querySelector('#v4-home-arrow').getAttribute('transform'),
    lights: [...document.querySelectorAll('#v4-lights title')].map(e => e.textContent),
    edges: [...document.querySelectorAll('.follow-light')].map(e => e.innerText),
    edgeIds: [...document.querySelectorAll('#v4-markers [data-tower]')].map(e => e.dataset.tower),
    compassIds: [...document.querySelectorAll('#v4-lights [data-tower]')].map(e => e.dataset.tower),
    prompt: document.querySelector('.follow-guide').innerText, notice: document.querySelector('#v4-notice').innerText,
  }));
  assert.equal(evidence.lights.length, evidence.edges.length);
  assert.deepEqual(evidence.edgeIds, evidence.compassIds);
  (report.frames ??= {})[name] = evidence;
  await page.screenshot({path:resolve(out,`${name}.png`)});
};
async function checkLayout(name, docked = false) {
  const {width,height} = page.viewportSize();
  const rects = await page.evaluate(() => [...document.querySelectorAll(
    '.follow-brand,.follow-compass,.follow-weather,.follow-footer,.follow-light,#v4-prompt,#v4-rod,.follow-alerts,dialog[open]')]
    .map(e=>({id:e.id || e.className,...e.getBoundingClientRect().toJSON()})).filter(r=>r.width && r.height));
  (report.layout ??= []).push({name,width,height,rects});
  for(const [n,a] of rects.entries()) {
    assert.ok(a.left>=0 && a.right<=width && a.top>=0 && a.bottom<=height,`${name} 越界 ${a.id}`);
    for(const b of rects.slice(n+1)) assert.ok(a.left>=b.right || a.right<=b.left || a.top>=b.bottom || a.bottom<=b.top,`${name} 相交 ${a.id} / ${b.id}`);
  }
  const pose = getCareerCameraPose({x:0,z:0},width,height);
  // 用实拍的 HUD 矩形验证所有合法镜头滞后，不只验证镜头恰好在船位的瞬间。
  const east = projectCareerGround(pose, {x:1,z:0}), north = projectCareerGround(pose, {x:0,z:1});
  const lag = docked ? 0 : CAREER_CAMERA_LAG_LIMIT;
  const lagX = lag * width / 2 * Math.hypot(east.x, north.x);
  const lagY = lag * height / 2 * Math.hypot(east.y, north.y);
  const headings = docked ? [(await numbers(page.locator('#v4-heading')))[0]] : Array.from({length:360},(_,i)=>i);
  for(const deg of headings) {
    const rad = deg*Math.PI/180;
    const p = projectCareerGround(pose,{x:Math.sin(rad),z:Math.cos(rad)});
    for(let i=0;i<=310;i++) {
      const d=BOAT_LENGTH/2+i/10, x=width*(1+p.x*d)/2, y=height*(1-p.y*d)/2;
      assert.ok(x>=lagX && x<=width-lagX && y>=lagY && y<=height-lagY, `${name} ${deg}° 前 ${i/10} 格在画布外`);
      const obstruction=rects.find(r=>x>=r.left-lagX && x<=r.right+lagX && y>=r.top-lagY && y<=r.bottom+lagY);
      if(obstruction) assert.fail(`${name} ${deg}° 前 ${i/10} 格被 ${obstruction.id} 遮挡`);
    }
  }
  await shot(name);
}
async function chartStage(label, temporary, official) {
  await pause();
  assert.equal(await page.locator('[data-chart-island=temporary]').count(),temporary);
  assert.equal(await page.locator('[data-chart-beacon]').count(),official);
  if(temporary) assert.match(await page.locator('.visual-chart').textContent(),/鱼 8 千克/);
  if(official===2) assert.match(await page.locator('.visual-chart').textContent(),/珊瑚环礁/);
  else assert.doesNotMatch(await page.locator('.visual-chart').textContent(),/珊瑚环礁/);
  await shot(`海图-${label}`); await resume();
}
async function launchPage() {
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', e => report.errors.push(e.message));
  page.on('console', msg => {
    if (msg.type() === 'error') report.errors.push(msg.text());
    else if (msg.type() === 'warning') report.notices.push(msg.text());
  });
  const response = await page.goto(address);
  assert.equal(response.status(), 200, '需实际加载 v4 入口页面');
  const entry = (await response.text()).match(/<script[^>]+src="([^"]+)"/)[1];
  const js = await page.request.get(new URL(entry, address).href);
  assert.equal(js.status(), 200);
  const bundle = { entry, sha256: createHash('sha256').update(await js.body()).digest('hex') };
  if (report.bundle) assert.deepEqual(bundle, report.bundle, '重启应继续验证同一个生产包');
  report.bundle = bundle;
  await page.locator('#v4-canvas').waitFor({ timeout: 15000 });
  await page.locator('#v4-loading').waitFor({ state: 'hidden', timeout: 15000 });
}
const pause = async () => { await page.keyboard.press('m'); await page.locator('#v4-chart-position').waitFor(); };
const resume = async () => { await page.keyboard.press('m'); await page.locator('#v4-canvas').focus(); };
const angle = a => Math.atan2(Math.sin(a), Math.cos(a));
async function checkSteering() {
  const heading = async () => (await numbers(page.locator('#v4-heading')))[0];
  const sequence = [];
  for (const key of ['a', 'd', 'a', 'd']) {
    const before = await heading(), sign = key === 'd' ? 1 : -1;
    await page.keyboard.down(key);
    try {
      await page.waitForFunction(({ before, sign }) => {
        const after = Number(document.querySelector('#v4-heading').textContent.match(/(\d+)°/)[1]);
        return ((after - before + 540) % 360 - 180) * sign >= 5;
      }, { before, sign }, { timeout: 3500 });
    } finally { await page.keyboard.up(key); }
    const after = await heading();
    assert.ok(((after - before + 540) % 360 - 180) * sign >= 5, `${key} 舵向应与罗盘同向`);
    sequence.push({ key, before, after });
  }
  await pause();
  const chartPosition = await page.locator('#v4-chart-position').textContent();
  // HUD 与仿真不同频。等海图打开后的首次时钟绘制，再对冻结值作严格比较。
  const clock = await page.locator('#v4-clock').evaluate(el => new Promise((done, fail) => {
    const observer = new MutationObserver(() => {
      observer.disconnect(); clearTimeout(timer); done(el.textContent);
    });
    const timer = setTimeout(() => { observer.disconnect(); fail(new Error('海图打开后 HUD 未刷新')); }, 2000);
    observer.observe(el, { childList: true, characterData: true, subtree: true });
  }));
  const pausedHeading = await heading();
  await page.keyboard.down('d');
  try { await page.waitForTimeout(1200); } finally { await page.keyboard.up('d'); }
  assert.equal(await page.locator('#v4-chart-position').textContent(), chartPosition);
  assert.equal(await page.locator('#v4-clock').textContent(), clock);
  assert.equal(await heading(), pausedHeading);
  await resume();
  report.steering.push({ ...page.viewportSize(), sequence, pauseHeld: true });
}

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
async function navigate(dest, { passage = false, pilot = false } = {}) {
  await page.locator('#v4-canvas').focus();
  for (let step = 0; step < 170; step++) {
    const p = await position();
    const gap = Math.hypot(dest.x - p.x, dest.z - p.z);
    if (!passage && dest.kind !== 'fish' && gap < 5 && await page.locator('#v4-prompt:enabled').filter({hasText:'E 靠泊'}).isVisible()) return;
    if (pilot && report.frames['定向开启'] && !report.frames['障碍解除'] && /障碍/.test(await page.locator('#v4-notice').textContent())) {
      await shot('障碍解除'); assert.match(report.frames['障碍解除'].helm,/定向关/);
    }
    if (passage && gap < 10) return;
    if (gap < (dest.kind === 'fish' ? 8 : 4.65)) {
      const speed = (await numbers(page.locator('#v4-helm')))[0];
      if (speed <= (dest.kind === 'fish' ? .9 : 1.4)) return;
    }
    const speed = (await numbers(page.locator('#v4-helm')))[0];
    const h = Math.atan2(dest.x - p.x, dest.z - p.z);
    if (gap < 28 && speed > 4.5 && Math.abs(angle(h - p.h)) < .38) {
      await page.keyboard.press('s');
      await page.waitForTimeout(1150);
    } else if (!passage && gap <= 15 && speed > 2) {
      // 泊位附近艏向偏开时也先减速，避免脚本以巡航速度不断绕过 5 格靠泊窗口。
      await slowTo(.8);
    } else {
      if (/空挡/.test(await page.locator('#v4-helm').textContent())) await page.keyboard.press('w');
      if (gap > 48 && /前进一/.test(await page.locator('#v4-helm').textContent())) await page.keyboard.press('w');
      if (gap < 16 && Math.abs(angle(h - p.h)) < .22) {
        await page.waitForTimeout(420);
        await slowTo(.8);
      } else {
        await smoothTurn(dest, p);
        if (pilot && gap>78 && !report.frames['定向开启']) {
          await page.keyboard.press('f'); await page.locator('#v4-helm').filter({hasText:'定向开'}).waitFor({timeout:2500});
          await shot('定向开启');
          await page.locator('#v4-notice').filter({hasText:'障碍'}).waitFor({timeout:14000});
          await shot('障碍解除'); assert.match(report.frames['障碍解除'].helm,/定向关/);
        }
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
  console.log(out);
  for (const [width, height] of sizes) {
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
    await checkLayout(`母港靠泊-${width}`,true);
    assert.deepEqual(await page.locator('#v4-stock>*').evaluateAll(els=>els.map(e=>e.dataset.item)),
      ['fuel','food','water','ice','bait','medicine','parts','hold','wish']);
    assert.equal(await page.locator('#v4-stock button:enabled').count(),0);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: resolve(out, '01-启航前.png') });
  await buyAndDepart(); visit('真实点击购买标准包并出港，余额 172');
  await chartStage('A-未发现',0,1);
  await page.locator('#v4-menu').click();
  await page.locator('#v4-close').click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'v4-canvas');
  await page.keyboard.press('w');
  await page.getByText(/前进一 ·/).waitFor();
  await page.keyboard.press('f'); await page.keyboard.down('a');
  await page.locator('#v4-notice').filter({hasText:'主动打舵'}).waitFor({timeout:2500});
  await page.waitForTimeout(600); await page.keyboard.up('a');
  await shot('手动接管');
  assert.notEqual(report.frames['手动接管'].heading,report.frames['海图-A-未发现'].heading);
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await checkSteering();
    await shot(`连续左右舵-${width}×${height}`);
  }
  await page.setViewportSize({width:1440,height:900});
  visit('三种画布实测 A/D/A/D 与打开海图后暂停');
  await page.keyboard.press('x');
  const fish = WORLD.routes[0].sites.find(p => p.kind === 'fish');
  await navigate(fish);
  await page.locator('#v4-prompt').filter({hasText:'E 抛竿'}).waitFor({timeout:3500});
  await shot('鱼点抛竿');
  await page.keyboard.press('e');
  await page.getByText('按住空格收线', { exact: true }).waitFor({ timeout: 12000 });
  await checkLayout('中鱼收线');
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
  await page.keyboard.press('Escape'); await page.getByRole('button',{name:'呼叫救援'}).click();
  assert.match(await page.locator('#v4-sheet-content').innerText(),/125\.00 金币.*损失 55%.*4\.4 千克.*保留 45%.*14\.40 金币/);
  await shot('呼救确认前'); await page.getByRole('button',{name:'取消呼救'}).click(); await page.locator('#v4-close').click();
  const [home, coral] = WORLD.islands;
  await navigate({ id: '环礁外绕开浅礁', x: 250, z: 107 }, { passage: true });
  await page.locator('#v4-markers [data-tower=home]').waitFor();
  await page.keyboard.press('r');
  for (const [width,height] of sizes) {
    await page.setViewportSize({width,height}); await page.waitForTimeout(200);
    const frame = `实航-${width}×${height}`;
    await checkLayout(frame);
    assert.deepEqual(report.frames[frame].edgeIds, ['home'], '未建交环礁不应暴露灯点');
  }
  await page.keyboard.press('r'); await page.setViewportSize({width:1440,height:900});
  await navigate({ id: '环礁泊位西侧', x: 329, z: coral.berth.z },{passage:true,pilot:true});
  await slowTo(.65);
  await navigate({ ...coral.berth, id: coral.id });
  await shot('环礁靠泊提示');
  await page.keyboard.press('e');
  await page.locator('dialog[data-page=dock]').waitFor(); await page.locator('#v4-close').click();
  await chartStage('B-临时岛位',1,1);
  await page.keyboard.press('e');
  await page.getByRole('button', { name: '交付物资并点灯' }).click();
  await page.getByText(/建交完成/).last().waitFor();
  await page.locator('#v4-close').click(); await chartStage('C-建交点灯',0,2);
  await page.waitForTimeout(200); await shot('环礁塔入镜');
  assert.ok(!report.frames['环礁塔入镜'].edgeIds.includes('coral'), '环礁灯室入镜后撤下屏边及罗盘灯标');
  await page.keyboard.press('e');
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
  await page.locator('#v4-markers [data-tower=coral]').waitFor({ timeout: 4000 });
  await shot('建交后离开环礁灯标恢复');
  assert.ok(report.frames['建交后离开环礁灯标恢复'].edgeIds.includes('coral'));
  visit('未建交无环礁灯标、灯室入镜撤下、离开后屏边与罗盘灯标同时恢复');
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
  await page.goto(base); await startClassicMode(page);
  await page.locator('#codex-toggle').waitFor(); assert.equal(await page.locator('.follow-game,#v4-tape').count(),0);
  await page.keyboard.press('p'); await page.locator('#pause-restart').waitFor();
  await page.locator('#pause-restart').click(); await page.locator('#codex-toggle').waitFor();
  assert.deepEqual(report.errors, []); visit('经典模式启动、暂停、重开，无新生涯 HUD');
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
