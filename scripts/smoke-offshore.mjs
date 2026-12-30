// OFFSHORE-LOOP-01 生产航次烟测。只通过真实键盘/鼠标输入驾驶；审计数据仅从页面展示读取。
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { BOAT_SAFE_DEPTH, hullMinWaterDepth } from '../src/game/boat.js';
import { groundHeightAt } from '../src/game/island-terrain.js';
import { MAP_A } from '../src/game/world-data.js';
import { openClassicMenu, startClassicMode } from './smoke-classic-menu.mjs';

const args = process.argv.slice(2);
const mapId = args.includes('--map=a') ? 'a' : 'classic';
const combined = args.includes('--combined');
if (new Set(args).size !== args.length || args.some(arg => !['--map=a', '--map=classic', '--combined'].includes(arg))
  || (args.includes('--map=a') && args.includes('--map=classic')) || (combined && mapId !== 'a')) {
  throw new Error('用法：npm run smoke:offshore -- [--map=a|--map=classic] [--combined（仅地图 A）]');
}
const mapA = mapId === 'a';
const started = new Date().toISOString();
const out = resolve('.draft/current/M05', `offshore-${mapId}${combined ? '-combined' : ''}`, started.replace(/[:.]/g, '-'));
const evidence = resolve(out, 'evidence');
mkdirSync(evidence, { recursive: true });
const writeLine = line => console.log(line);
const startedAt = performance.now();
const requestedBudget = Number(process.env.OFFSHORE_SMOKE_BUDGET_MS);
// 仅用于验证测试自身的截止路径，不注入或加速游戏时钟。
const TOTAL_BUDGET_MS = Number.isFinite(requestedBudget) && requestedBudget > 0
  ? Math.min(8 * 60 * 1000, requestedBudget) : 8 * 60 * 1000;
const totalDeadline = startedAt + TOTAL_BUDGET_MS;
const telemetry = [];
const inputs = [];
let lastTelemetry = 0;
let page = null;
let browser = null;
let browserServer = null;
let server = null;
let context = null;
let mainError = null;
let lastState = null;
let commit = null;
let previewUrl = null;
let returnAudit = null;
let combinedAudit = null;
const mapAWaterDepth = (x, z) => -groundHeightAt(x, z, MAP_A.islands);
const browserErrors = [];
const warnings = [];
const cleanup = { browserClosed: null, contextClosed: null, serverClosed: null, errors: [] };
const buildManifest = {};
const screenshots = [];

function write(file, value) {
  writeFileSync(resolve(evidence, file), typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n');
}
function sha(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
function assert(condition, message) { if (!condition) throw new Error(message); }
function remaining() { return totalDeadline - performance.now(); }
function checkDeadline(label, deadline = totalDeadline) {
  if (performance.now() > deadline || remaining() <= 0) throw new Error(`单调墙钟截止：${label}`);
}
function stepDeadline(ms) { return Math.min(totalDeadline, performance.now() + ms); }

async function bounded(label, operation, ms = 8000, useTotal = true) {
  const budget = Math.max(1, Math.min(ms, useTotal ? remaining() : ms));
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`操作截止：${label}`)), budget); }),
    ]);
  } finally { clearTimeout(timer); }
}

async function acquire(label, operation, ms) {
  let accepted = false;
  const pending = Promise.resolve().then(operation);
  try {
    const resource = await bounded(label, () => pending, ms);
    accepted = true;
    return resource;
  } finally {
    if (!accepted) pending.then(resource => resource.close()).catch(error => log(`迟到资源清理：${label}：${error.message}`));
  }
}

// 总截止不依赖下一次UI轮询，页面无响应时也主动断开浏览器使挂起输入失败。
const watchdog = setTimeout(() => {
  const error = new Error('航次总预算截止');
  mainError ??= error;
  log(error.message);
  browser?.close().catch(() => {});
}, TOTAL_BUDGET_MS);
watchdog.unref();

let logBuffer = '';
function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  writeLine(line);
  logBuffer += line + '\n';
}

async function saveShot(name) {
  const path = resolve(evidence, `${name}.png`);
  await bounded(`截图${name}`, () => page.screenshot({ path, timeout: 5000 }), 5500);
  screenshots.push(path);
}

async function audit() {
  const text = await bounded('读取航次状态', () => page.locator('#offshore-audit').textContent({ timeout: 3500 }), 4000);
  lastState = JSON.parse(text);
  if (lastState.run.phase === 'active' && lastState.metrics?.fishAudit?.total === 105) {
    assert(lastState.metrics.fishAudit.violations === 0, `实际鱼群水域违规：${JSON.stringify(lastState.metrics.fishAudit)}`);
  }
  if (mapA) {
    const { x, z, heading } = lastState.boat;
    assert(Math.abs(x) <= 189 && Math.abs(z) <= 189, `船位超出 ±189 航行边界：(${x},${z})`);
    if (returnAudit && lastState.run.phase === 'active') {
      const depth = hullMinWaterDepth(x, z, heading, mapAWaterDepth);
      assert(depth >= BOAT_SAFE_DEPTH, `返港途中船体水深不足：${depth} @ (${x},${z})`);
      returnAudit.minHullDepth = Math.min(returnAudit.minHullDepth, depth);
      returnAudit.samples += 1;
    }
  }
  return lastState;
}
function sample(state, label, extra = {}) {
  const now = performance.now();
  if (now - lastTelemetry < 180 && label === 'drive') return;
  lastTelemetry = now;
  telemetry.push({
    at: new Date().toISOString(), wallElapsed: ((now - startedAt) / 1000).toFixed(2), label,
    boat: state.boat, runTime: state.run.time, fuel: state.run.fuel,
    pots: state.run.pots.map(pot => ({ potId: pot.potId, state: pot.state, groundId: pot.groundId, soakSeconds: +pot.soakSeconds.toFixed(3) })),
    schools: state.schools.filter(school => school.id >= 6).map(school => ({ id: school.id, x: +school.x.toFixed(2), z: +school.z.toFixed(2), alert: school.alert, flee: school.flee })),
    fishAudit: state.metrics?.fishAudit,
    passes: state.metrics?.passes,
    world: state.metrics?.world,
    ...extra,
  });
}

const held = new Set();
async function setKeys(desired) {
  for (const code of [...held]) if (!desired.has(code)) {
    await bounded('松开驾驶键', () => page.keyboard.up(code)); held.delete(code); inputs.push({ at: performance.now() - startedAt, up: code });
  }
  for (const code of desired) if (!held.has(code)) {
    await bounded('按下驾驶键', () => page.keyboard.down(code)); held.add(code); inputs.push({ at: performance.now() - startedAt, down: code });
  }
}
async function releaseKeys() { await setKeys(new Set()); }
async function focusCanvas() { await bounded('聚焦驾驶区', () => page.locator('#game-canvas').focus()); }
async function pressE() {
  await releaseKeys();
  await focusCanvas();
  inputs.push({ at: performance.now() - startedAt, press: 'e' });
  await bounded('作业键E', () => page.keyboard.press('e'));
}

function steeringKeys(dx, dz, dist) {
  const desired = new Set();
  const track = Math.max(0.9, Math.min(1.8, dist * 0.04));
  if (Math.abs(dz) >= Math.abs(dx)) {
    desired.add(dz < 0 ? 'KeyW' : 'KeyS');
    if (dx > track) desired.add('KeyD');
    else if (dx < -track) desired.add('KeyA');
  } else {
    desired.add(dx > 0 ? 'KeyD' : 'KeyA');
    if (dz > track) desired.add('KeyS');
    else if (dz < -track) desired.add('KeyW');
  }
  return desired;
}

async function driveTo(label, target, { tolerance = 4.5, timeoutMs = 90000, stopped = true } = {}) {
  const deadline = stepDeadline(timeoutMs, label);
  while (true) {
    checkDeadline(label, deadline);
    const state = await audit();
    const point = typeof target === 'function' ? target(state) : target;
    const dx = point.x - state.boat.x, dz = point.z - state.boat.z;
    const dist = Math.hypot(dx, dz);
    const speed = Math.abs(state.boat.speed);
    sample(state, 'drive', { goal: label, target: point, targetDistance: +dist.toFixed(3) });
    if (stopped && dist <= tolerance && speed <= 0.15) {
      await releaseKeys();
      return { state, dist };
    }
    if (stopped && dist <= tolerance) {
      await releaseKeys();
      await sleep(100);
      continue;
    }
    const stopDist = (speed * speed) / (2 * 2.4) + 1.2;
    if (stopped && speed > 0.7 && dist <= stopDist) {
      await releaseKeys();
      await sleep(100);
      continue;
    }
    await setKeys(steeringKeys(dx, dz, dist));
    await sleep(90);
  }
}

async function waitFor(label, predicate, timeoutMs = 12000) {
  const deadline = stepDeadline(timeoutMs, label);
  while (true) {
    checkDeadline(label, deadline);
    const state = await audit();
    if (predicate(state)) return state;
    sample(state, 'wait', { reason: label });
    await sleep(120);
  }
}

async function startVoyage() {
  await bounded('打开生产页面', () => page.goto(previewUrl, { waitUntil: 'load', timeout: 45000 }), 46000);
  await page.waitForSelector('#loading', { state: 'hidden', timeout: 45000 });
  const resources = await bounded('核对生产资源', () => page.evaluate(() => performance.getEntriesByType('resource')
    .map(entry => new URL(entry.name).pathname.slice(1)).filter(path => path.startsWith('assets/'))));
  for (const path of new Set(['index.html', ...resources])) {
    assert(buildManifest[path], `未在生产清单找到资源${path}`);
    const response = await bounded(`校验${path}`, () => fetch(new URL(path, previewUrl), { signal: AbortSignal.timeout(5000) }), 5500);
    const bytes = new Uint8Array(await bounded('读取资源', () => response.arrayBuffer(), 5000));
    assert(sha(bytes) === buildManifest[path], `生产资源哈希不一致：${path}`);
  }
  await openClassicMenu(page);
  assert(await page.locator('#menu-offshore-loop').isVisible(), '经典模式无远海试捕入口');
  await saveShot('00-menu');
  await page.click('#menu-offshore-loop');
  await page.waitForSelector('#offshore-preparation', { state: 'visible', timeout: 8000 });
  assert((await page.locator('#offshore-preparation').innerText()).includes('45 模拟秒'), '准备面板缺少作业说明');
  await saveShot('01-preparation');
  if (mapA) assert((await audit()).run.fuel === 130, '地图 A 航次应仍以 130 燃油出港');
  await page.click('#offshore-start');
  await page.waitForSelector('#offshore-hud', { state: 'visible', timeout: 8000 });
  await focusCanvas();
  const state = await waitFor('开始航次', s => s.run.phase === 'active' && s.run.time > 0.2);
  assert(state.metrics.fish.total === 105, `high 档应启用105条鱼，实际 ${state.metrics.fish.total}`);
  assert(state.schools.length === 9, '远海航次未提供九群');
  assert(state.metrics.fishAudit?.total === 105 && state.metrics.fishAudit.violations === 0, '开始航次缺少完整逐鱼水域审计');
  const chartPositions = await page.locator('#offshore-chart-islands circle').evaluateAll(circles =>
    circles.map(circle => [Number(circle.getAttribute('cx')), Number(circle.getAttribute('cy'))]));
  const expectedPositions = mapA ? [[-22, 17], [52, 42], [64, -58], [-96, 30]] : [[-22, 17], [18, 17], [21, -19], [-56, 14]];
  assert(JSON.stringify(chartPositions) === JSON.stringify(expectedPositions), `海图没有绘制当前岛位：${JSON.stringify(chartPositions)}`);
  log(`开始航次：port=(${state.run.port.x},${state.run.port.z}) fish=${state.metrics.fish.total}`);
  sample(state, 'started');
  await saveShot('02-start-port');
}

async function deployAt(ground, potId, shotPrefix) {
  if (ground.id === 'A' && mapA) {
    await driveTo('地图 A 从码头东端出港', { x: 0.2, z: 20.1 }, { tolerance: 1.0, timeoutMs: 17000 });
    await driveTo('地图 A 进入外海', { x: 10, z: 13 }, { tolerance: 2.0, timeoutMs: 20000 });
    await driveTo('地图 A 向北抵达渔场A', { x: ground.x, z: ground.z }, { tolerance: 4.2, timeoutMs: 75000 });
  } else if (ground.id === 'A') {
    // 真实出港操船：从栈桥东端绕出，在栈桥与航标之间横移到航标西侧，再沿岩脊岛西侧北上。
    await driveTo('出港贴栈桥东侧', { x: -0.8, z: 20.1 }, { tolerance: 1.0, timeoutMs: 12000 });
    await driveTo('绕过栈桥东端', { x: -0.8, z: 12.0 }, { tolerance: 2.0, timeoutMs: 15000 });
    await driveTo('转入航标西侧', { x: -6.8, z: 13.8 }, { tolerance: 1.0, timeoutMs: 20000 });
    await driveTo('岩脊岛西侧北上', { x: -6.8, z: -138 }, { tolerance: 2.5, timeoutMs: 75000 });
    await driveTo('抵达渔场A', { x: ground.x, z: ground.z }, { tolerance: 4.2, timeoutMs: 35000 });
  } else {
    if (mapA) await driveTo('地图 A 绕岩脊岛北侧', { x: 110, z: -116 }, { tolerance: 3, timeoutMs: 55000 });
    // A→B：先沿东南向到外海，再向南抵达外礁坡，不穿越岛群。
    await driveTo('外海东南斜航', { x: 135, z: -18 }, { tolerance: 3, timeoutMs: 80000 });
    await driveTo('抵达渔场B', { x: ground.x, z: ground.z }, { tolerance: 4.2, timeoutMs: 45000 });
  }
  const before = await audit();
  sample(before, `arrived-${ground.id}`);
  await saveShot(`${shotPrefix}-arrive`);
  await pressE();
  const state = await waitFor(`投放蟹笼 ${potId}`, s => s.run.pots.some(pot => pot.potId === potId && pot.state !== 'carried'));
  const pot = state.run.pots.find(item => item.potId === potId);
  assert(pot.groundId === ground.id && pot.state === 'soaking', `投放状态不符 ${JSON.stringify(pot)}`);
  log(`投放 ${potId}：${ground.id} (${pot.x},${pot.z}) time=${state.run.time.toFixed(2)} fuel=${state.run.fuel.toFixed(2)}`);
  sample(state, `deployed-${ground.id}`);
  await saveShot(`${shotPrefix}-deployed`);
  if (ground.id === 'A') {
    // 真正暂停不推进浸泡、燃油或船位；恢复后仍是同一只蟹笼。
    await bounded('暂停航次', () => page.keyboard.press('p'));
    await page.waitForSelector('#pause-panel', { state: 'visible', timeout: 5000 });
    const pausedBefore = await audit();
    await sleep(500);
    const pausedAfter = await audit();
    assert(pausedBefore.run.time === pausedAfter.run.time && pausedBefore.run.fuel === pausedAfter.run.fuel,
      '暂停期间仍推进计时或燃油');
    assert(pausedBefore.run.pots[0].soakSeconds === pausedAfter.run.pots[0].soakSeconds, '暂停期间仍浸泡');
    await bounded('恢复航次', () => page.click('#pause-resume'));
    await waitFor('暂停后恢复', s => !s.paused && s.run.time > pausedAfter.run.time);
    await pressE();
    const premature = await audit();
    assert(premature.run.pots[0].state === 'soaking', '提前起笼被错误完成');
    assert(premature.run.pots[0].catch === null, '投放后提前泄露捕获结果');
    log('暂停/恢复冻结与提前起笼拒绝通过');
  }
}

async function observeOffshore() {
  let lastAttempt = 0;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    checkDeadline('远海观察');
    await driveTo('靠近远海银光群', state => {
      const school = state.schools.find(item => item.id === 6);
      let dx = state.boat.x - school.x, dz = state.boat.z - school.z;
      let distance = Math.hypot(dx, dz);
      if (distance < 1e-3) { dx = 1; dz = 0; distance = 1; }
      return { x: school.x + (dx / distance) * 7.0, z: school.z + (dz / distance) * 7.0 };
    }, { tolerance: 1.8, timeoutMs: 22000 });
    await releaseKeys();
    const waitDeadline = stepDeadline(9000, '等待安静观察');
    while (performance.now() < waitDeadline && remaining() > 0) {
      const state = await audit();
      sample(state, 'observe', { attempt });
      if (state.run.observations.length > 0) {
        log(`远海观察完成：${JSON.stringify(state.run.observations[0])}`);
        await saveShot('04-observation');
        return state;
      }
      await sleep(150);
    }
    lastAttempt = attempt;
  }
  throw new Error(`远海观察未完成（尝试 ${lastAttempt} 次）`);
}

async function haulAndSort(ground, potId, shotPrefix) {
  if (combined && ground.id === 'A') {
    await driveTo('沉船礁回到近海航道', { x: 11, z: 13 }, { tolerance: 1.9, timeoutMs: 22000 });
    await driveTo('返回A浮标', { x: ground.x, z: ground.z }, { tolerance: 4.2, timeoutMs: 75000 });
  } else if (ground.id === 'A') {
    await driveTo('B返A外海斜航', { x: 15, z: -62 }, { tolerance: 3, timeoutMs: 80000 });
    await driveTo('返回A浮标', { x: ground.x, z: ground.z }, { tolerance: 4.2, timeoutMs: 45000 });
  } else {
    if (mapA) await driveTo('地图 A 绕岩脊岛北侧', { x: 110, z: -116 }, { tolerance: 3, timeoutMs: 55000 });
    await driveTo('A返B外海斜航', { x: 135, z: -18 }, { tolerance: 3, timeoutMs: 80000 });
    await driveTo('返回B浮标', { x: ground.x, z: ground.z }, { tolerance: 4.2, timeoutMs: 45000 });
  }
  const before = await waitFor(`${ground.id}渔场可起笼`, s => {
    const pot = s.run.pots.find(item => item.potId === potId);
    return pot?.state === 'ready';
  }, 50000);
  assert(Math.abs(before.boat.speed) <= 1, `接近浮标未减速：${before.boat.speed}`);
  await saveShot(`${shotPrefix}-buoy-ready`);
  await pressE();
  const hauling = await waitFor(`${ground.id}开始起笼`, s => s.run.pots.find(item => item.potId === potId)?.state === 'hauling', 8000);
  log(`起笼 ${potId}：hauling time=${hauling.run.time.toFixed(2)}`);
  await sleep(600);
  await saveShot(`${shotPrefix}-hauling`);
  const retrieved = await waitFor(`${ground.id}完成回收`, s => s.run.pots.find(item => item.potId === potId)?.state === 'retrieved', 10000);
  const pot = retrieved.run.pots.find(item => item.potId === potId);
  assert(pot.soakSeconds >= 45, `浸泡不足：${pot.soakSeconds}`);
  assert(pot.sorted === false, '回收后不应自动分拣');
  sample(retrieved, `retrieved-${ground.id}`);
  await saveShot(`${shotPrefix}-retrieved-unsorted`);
  await page.waitForSelector('#offshore-sort-panel', { state: 'visible', timeout: 5000 });
  const disposition = await page.locator('#offshore-sort-result').innerText();
  log(`分拣提示 ${potId}：catch=${pot.catch} ${disposition}`);
  await page.click('#offshore-sort');
  const sorted = await waitFor(`${ground.id}确认分拣`, s => s.run.pots.find(item => item.potId === potId)?.sorted === true, 5000);
  const after = sorted.run.pots.find(item => item.potId === potId);
  assert(after.catch === pot.catch, '回收后捕获结果发生重抽');
  log(`分拣确认 ${potId}：${after.catch} counts=${JSON.stringify(sorted.run.counts)}`);
  sample(sorted, `sorted-${ground.id}`);
  await focusCanvas();
  await saveShot(`${shotPrefix}-sorted`);
}

async function returnAndDeliver() {
  const ready = await waitFor('核对全部已投蟹笼回收与分拣', s => s.run.pots.every(pot =>
    (combined && pot.state === 'carried') || (pot.state === 'retrieved' && pot.sorted)));
  if (combined) {
    returnAudit = { samples: 0, minHullDepth: Infinity, waypoints: [] };
    const { state } = await driveTo('新图回港外侧航点', { x: 10, z: 13 }, { tolerance: 2, timeoutMs: 75000 });
    returnAudit.waypoints.push({ target: { x: 10, z: 13 }, boat: state.boat, fuel: state.run.fuel });
    const dock = await clickApproach(.2, 20.1);
    returnAudit.waypoints.push({ target: { x: .2, z: 20.1 }, boat: dock.boat, fuel: dock.run.fuel });
  } else if (mapA) {
    const chart = page.locator('#offshore-chart-details');
    await chart.locator('summary').click();
    await page.locator('#offshore-target').selectOption('port');
    await page.locator('#offshore-chart-islands polyline[visibility="visible"]').waitFor({ state: 'visible' });
    assert((await page.locator('#offshore-bearing').innerText()).includes('沿虚线绕礁'), '地图 A 海图缺少 B 场绕礁指引');
    await saveShot('10-map-a-return-chart');
    await chart.locator('summary').click();
    await focusCanvas();
    returnAudit = { samples: 0, minHullDepth: Infinity, waypoints: [] };
    for (const [index, [x, z]] of MAP_A.offshoreReturnWaypoints.entries()) {
      const { state } = await driveTo(`地图 A 返港航点 ${index + 1}`, { x, z }, { tolerance: index < 3 ? 2.5 : 1, timeoutMs: 45000 });
      returnAudit.waypoints.push({ target: { x, z }, boat: state.boat, fuel: state.run.fuel });
    }
  } else {
    await driveTo('从B驶向环礁南侧', { x: 40, z: 40 }, { tolerance: 3, timeoutMs: 80000 });
    await driveTo('从环礁南侧向西', { x: -1, z: 40 }, { tolerance: 2.5, timeoutMs: 45000 });
  }
  if (combined) await clickApproach(ready.run.port.x, ready.run.port.z);
  else await driveTo('返港', ready.run.port, { tolerance: 4.8, timeoutMs: 45000 });
  const atPort = await audit();
  assert(Math.abs(atPort.boat.speed) <= 1, `到港未减速：${atPort.boat.speed}`);
  sample(atPort, 'at-port');
  await saveShot('11-port');
  const interaction = await page.locator('#offshore-interact').innerText();
  assert(interaction.includes('返港交付'), `到港动作应为交付，实际 ${interaction}`);
  await pressE();
  const completed = await waitFor('返港交付', s => s.run.phase === 'completed', 6000);
  await page.waitForSelector('#offshore-report', { state: 'visible', timeout: 6000 });
  await saveShot('12-report');
  return completed;
}

// 窄航点沿用玩家点击领航；停船时等镜头跟随收敛，不能改相机或船坐标。
async function clickApproach(x, z) {
  await sleep(320);
  const { boat } = await audit();
  const screenX = (x - boat.x - 4 + 48) / 96 * 1440;
  const screenY = (30 + (z - boat.z + 7) / Math.hypot(1, .55)) / 60 * 900;
  assert(screenX > 20 && screenX < 1420 && screenY > 20 && screenY < 880, '靠停航点出屏');
  await page.mouse.click(screenX, screenY);
  return waitFor('水面点击后自动靠停', s => Math.hypot(s.boat.x - x, s.boat.z - z) < 1.6 && s.boat.speed <= .45, 17000);
}

async function combinedSeine() {
  await driveTo('A浮标离开后返回近海航道', { x: 11, z: 13 }, { tolerance: 2, timeoutMs: 75000 });
  await clickApproach(21, 24);
  const before = await clickApproach(21, 16);
  assert(Math.abs(Math.atan2(Math.sin(before.boat.heading - Math.PI), Math.cos(before.boat.heading - Math.PI))) < .5,
    `围网进场船向偏离：${before.boat.heading}`);
  assert(before.run.pots[0].state === 'ready' && before.run.pots[1].state === 'carried', '围网前必须保留已投笼');
  await page.click('#offshore-net');
  await waitFor('进入围网预览', s => s.net?.phase === 'preview');
  await pressE();
  await waitFor('沉船礁下网', s => s.net?.phase === 'deploying');
  const deadline = stepDeadline(30000);
  const directions = ['KeyW', 'KeyD', 'KeyS', 'KeyA'];
  try {
    while (true) {
      checkDeadline('沉船礁围网', deadline);
      const frame = await audit();
      if (!['deploying','setting'].includes(frame.net?.phase)) break;
      const angle = ((Math.PI - frame.boat.heading + .3) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - .3;
      const index = (Math.floor((angle + .45) / (Math.PI / 2)) + 1) % 4;
      await setKeys(new Set([directions[index]]));
      sample(frame, 'seine-setting');
      await sleep(34);
    }
  } finally { await releaseKeys(); }
  await waitFor('围网封圈靠停', s => s.net?.phase === 'closed', 14000);
  await saveShot('06-seine-closed');
  await pressE();
  const after = await waitFor('围网入舱', s => s.run.netCatches?.length === 1, 16000);
  const pot = after.run.pots[0];
  assert(pot.state === 'ready' && pot.deployedAt === before.run.pots[0].deployedAt, '围网后已投笼被重置');
  assert(pot.soakSeconds > before.run.pots[0].soakSeconds && after.run.fuel < before.run.fuel, '围网期间应持续计时和耗油');
  assert(after.run.pots[1].state === 'carried' && after.run.netCatches[0].count > 0, '混合航次围网结算异常');
  combinedAudit = { before: { pot: before.run.pots[0], fuel: before.run.fuel, time: before.run.time },
    after: { pot, fuel: after.run.fuel, time: after.run.time }, fish: after.run.netCatches[0].count };
  log(`同一航次：围网 ${combinedAudit.fish} 尾，蟹笼继续浸泡`);
  write('combined.json', combinedAudit);
}

async function verifyReport(state) {
  const report = state.run.report;
  assert(state.metrics.fishAudit?.total === 105 && state.metrics.fishAudit.violations === 0, '完成航次缺少完整逐鱼水域审计');
  assert(report && state.run.phase === 'completed', '缺少完成报告');
  assert(report.elapsed > 0 && report.distance > 100, '报告缺少真实耗时/距离');
  const expectedPots = combined ? 1 : 2;
  assert(report.deployedCount === expectedPots && report.pots.length === 2, '报告实际投放数或蟹笼总数错误');
  assert(report.male + report.released + report.empty === expectedPots, '分拣计数不一致');
  if (combined) assert(combinedAudit && report.netFish === combinedAudit.fish, '返港遗漏同航次围网渔获');
  assert(report.fuelUsed > 0 && report.fuelRemaining >= 0, '燃油数值无效');
  if (mapA) {
    assert(returnAudit?.samples > 0 && returnAudit.waypoints.length > 0, '地图 A 航次缺少绕礁返港采样');
    assert(report.fuelAdded === 0 && Math.abs(report.fuelUsed + report.fuelRemaining - 130) < 1e-6, '地图 A 航次超出 130 燃油预算');
    log(`地图 A 返港：四点实航船体最低采样水深=${returnAudit.minHullDepth.toFixed(3)}，样本=${returnAudit.samples}`);
    write('map-a-return.json', returnAudit);
  }
  assert(report.observedOffshore === true && report.observations.length > 0, '缺少本航次观察记录');
  for (const pot of report.pots) {
    if (combined && pot.potId === 'pot-2') {
      assert(pot.state === 'carried' && pot.catch === null, '未投蟹笼状态异常');
      continue;
    }
    assert(pot.state === 'retrieved' && pot.sorted && pot.soakSeconds >= 45 && pot.haulSeconds >= 3, `逐笼报告不完整 ${JSON.stringify(pot)}`);
  }
  const sum = report.pots.reduce((total, pot) => total + (pot.catch === 'male' ? 1 : 0), 0);
  assert(sum === report.male, '雄蟹暂存数量与逐笼结果不一致');
  log(`航次完成：elapsed=${report.elapsed.toFixed(2)}s distance=${report.distance.toFixed(2)} fuelUsed=${report.fuelUsed.toFixed(2)} remaining=${report.fuelRemaining.toFixed(2)} male=${report.male} released=${report.released} empty=${report.empty} observations=${report.observations.length}`);
  log(`逐笼结果：${report.pots.map(p => `${p.potId}/${p.groundId}/${p.catch}/soak=${p.soakSeconds.toFixed(2)}`).join(' | ')}`);
  const displayed = await page.locator('#offshore-report-summary').innerText();
  assert(displayed.includes(report.elapsed.toFixed(1)) && displayed.includes(report.distance.toFixed(1)), '报告界面数值与运行状态不一致');
}

try {
  log(`OFFSHORE-LOOP-01 生产烟测开始 ${started} map=${mapId}`);
  log(`Node=${process.version} platform=${process.platform} arch=${process.arch}`);
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  commit = git('rev-parse', 'HEAD');
  const sourceDirty = Boolean(git('status', '--porcelain', '--', 'src', 'scripts', 'index.html', 'package.json', 'package-lock.json'));
  assert(!sourceDirty, '生产烟测发现未提交源码变更，需提交后重跑');
  const buildDir = resolve(process.env.SMOKE_DIST || 'dist');
  const distIndex = readFileSync(resolve(buildDir, 'index.html'));
  for (const entry of readdirSync(buildDir, { recursive: true, withFileTypes: true }).filter(item => item.isFile())) {
    const path = resolve(entry.parentPath, entry.name);
    buildManifest[path.slice(buildDir.length + 1).replaceAll('\\', '/')] = sha(readFileSync(path));
  }
  write('build-sha256.json', buildManifest);
  log(`commit=${commit} dist/index.html sha256=${sha(distIndex)} sourceDirty=${sourceDirty}`);
  server = await acquire('启动生产预览', () => preview({ build: { outDir: buildDir }, preview: { host: '127.0.0.1', port: 5328, strictPort: true, open: false } }), 12000);
  previewUrl = new URL(`?map=${mapId}`, server.resolvedUrls.local[0]).href;
  const executablePath = process.env.CHROME_PATH || 'C:/Users/wu\'lei/AppData/Local/Google/Chrome/Application/chrome.exe';
  assert(existsSync(executablePath), `找不到 Chrome：${executablePath}`);
  browserServer = await acquire('启动浏览器进程', () => chromium.launchServer({
    executablePath, headless: true,
    timeout: 25000,
    args: ['--disable-background-networking', '--disable-sync', '--disable-features=CalculateNativeWinOcclusion'],
  }), 26000);
  browser = await acquire('连接自有浏览器', () => chromium.connect(browserServer.wsEndpoint(), { timeout: 7000 }), 8000);
  context = await acquire('创建浏览器上下文', () => browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: 'zh-CN' }), 8000);
  context.setDefaultTimeout(7000);
  page = await acquire('创建页面', () => context.newPage(), 8000);
  page.on('pageerror', error => browserErrors.push(`pageerror: ${error.message}`));
  page.on('console', entry => {
    if (entry.type() === 'error') browserErrors.push(`console: ${entry.text()}`);
    if (entry.type() === 'warning') warnings.push(entry.text());
  });
  page.on('requestfailed', request => browserErrors.push(`requestfailed: ${request.url()} ${request.failure()?.errorText}`));
  page.on('response', response => { if (response.status() >= 400) browserErrors.push(`http ${response.status()} ${response.url()}`); });

  await startVoyage();
  const environment = await bounded('读取运行环境', () => page.evaluate(() => ({
    width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
    cores: navigator.hardwareConcurrency, memory: navigator.deviceMemory,
    userAgent: navigator.userAgent, debugInterface: '__pirateGame' in window,
    title: document.title,
  })));
  assert(environment.debugInterface === false, '不得使用生产调试接口');
  write('environment.json', { started, commit, previewUrl, map: mapId, ...environment, node: process.version, platform: process.platform, chrome: executablePath });
  log(`environment=${JSON.stringify(environment)}`);

  await deployAt({ id: 'A', x: 15, z: -138 }, 'pot-1', '03-A');
  await observeOffshore();
  if (combined) await combinedSeine();
  else await deployAt({ id: 'B', x: 135, z: 58 }, 'pot-2', '05-B');
  await haulAndSort({ id: 'A', x: 15, z: -138 }, 'pot-1', '06-A');
  if (!combined) await haulAndSort({ id: 'B', x: 135, z: 58 }, 'pot-2', '08-B');
  const final = await returnAndDeliver();
  await verifyReport(final);
  sample(final, 'completed');
  const transitions = final.run.transitions;
  for (const potId of combined ? ['pot-1'] : ['pot-1', 'pot-2']) {
    const states = transitions.filter(item => item.potId === potId).map(item => item.to);
    assert(states[0] === 'soaking' && states.at(-1) === 'sorted', `${potId} 状态链不完整 ${states}`);
  }
  assert(browserErrors.length === 0, `浏览器异常：${browserErrors.join(' | ')}`);
  write('transitions.json', transitions);
  write('telemetry.json', telemetry);
  write('inputs.json', inputs);
  write('observations.json', final.run.observations);
  write('fish-audit.json', {
    fish: final.metrics.fish, passes: final.metrics.passes, world: final.metrics.world,
    audit: final.metrics.fishAudit,
    schools: final.schools.map(school => ({ id: school.id, count: school.count, alert: school.alert, flee: school.flee })),
    report: final.run.report,
  });
  write('result.json', {
    ok: true, commit, map: mapId, started, finished: new Date().toISOString(),
    wallElapsedSeconds: (performance.now() - startedAt) / 1000,
    simulationElapsed: final.run.report.elapsed, report: final.run.report,
    screenshots: screenshots.map(path => ({ path, sha256: sha(readFileSync(path)) })),
    browserErrors, warnings, quality: 'high', environment,
  });
  await bounded('从报告再开航次', () => page.click('#offshore-again'));
  const fresh = await waitFor('重新准备航次', s => s.run.phase === 'preparing');
  assert(fresh.run.pots.every(pot => pot.state === 'carried' && pot.catch === null) && fresh.run.report === null,
    '重开残留上局蟹笼或报告');
  assert(fresh.metrics.world.calls === 0 && fresh.metrics.fish.total === 90, '准备阶段残留远海实例');
  await bounded('准备阶段退出', () => page.click('#offshore-preparation-menu'));
  await page.waitForSelector('#main-menu', { state: 'visible', timeout: 6000 });
  assert(await page.locator('#offshore-audit').textContent() === '', '返回菜单残留航次审计状态');
  await bounded('进入普通自由巡航', () => startClassicMode(page));
  assert(await page.locator('#offshore-hud').isHidden(), '普通巡航残留远海HUD');
  write('lifecycle.json', { pauseFrozen: true, prematureHaulRejected: true, restartClean: true, menuClean: true, freeRoamNeutral: true });
  log(`PASS wallElapsed=${((performance.now() - startedAt) / 1000).toFixed(2)}s screenshots=${screenshots.length}`);
} catch (error) {
  mainError ??= error;
  log(`FAIL ${error.stack || error.message}`);
  write('failure-state.json', { lastState, error: mainError.stack || mainError.message });
  try { if (page) await bounded('失败截图', () => page.screenshot({ path: resolve(evidence, 'failure.png'), timeout: 2500 }), 3000, false); }
  catch (e) { log(`失败截图未完成：${e.message}`); }
  write('result.json', { ok: false, commit, map: mapId, started, finished: new Date().toISOString(), wallElapsedSeconds: (performance.now() - startedAt) / 1000, error: mainError.stack || mainError.message, browserErrors, warnings, screenshots, telemetry, inputs, returnAudit });
  process.exitCode = 1;
} finally {
  clearTimeout(watchdog);
  for (const [key, resource] of [['contextClosed', context], ['browserClosed', browser], ['serverClosed', server]]) {
    if (!resource) { cleanup[key] = true; continue; }
    try { await bounded(`清理${key}`, () => resource.close(), 7000, false); cleanup[key] = true; }
    catch (error) { cleanup[key] = false; cleanup.errors.push(`${key}: ${error.message}`); log(`清理异常：${key}: ${error.message}`); process.exitCode = 1; }
  }
  if (browserServer) {
    try { await bounded('关闭自有浏览器进程', () => browserServer.close(), 5000, false); }
    catch (error) {
      try { await bounded('终止自有浏览器进程', () => browserServer.kill(), 5000, false); }
      catch (killError) { cleanup.errors.push(`browserProcess: ${killError.message}`); }
    }
    cleanup.browserPid = browserServer.process()?.pid ?? null;
    cleanup.browserProcessExited = browserServer.process()?.exitCode !== null;
    if (!cleanup.browserProcessExited) cleanup.errors.push('自有浏览器进程退出未确认');
  }
  if (server && cleanup.serverClosed === false) {
    server.httpServer?.closeAllConnections?.();
    server.httpServer?.close?.();
    cleanup.serverClosed = !server.httpServer?.listening;
  }
  if (browser) cleanup.browserClosed = !browser.isConnected();
  if (cleanup.errors.length) {
    process.exitCode = 1;
    const resultPath = resolve(evidence, 'result.json');
    const result = existsSync(resultPath) ? JSON.parse(readFileSync(resultPath, 'utf8')) : {};
    write('result.json', { ...result, ok: false, cleanupErrors: cleanup.errors });
  }
  write('cleanup.json', { at: new Date().toISOString(), ...cleanup });
  log(`证据目录：${evidence}`);
  write('smoke.log', logBuffer);
  // 所有证据同步落盘后退出，避免迟到的库句柄让失败烟测永远占用作业。
  process.exit(process.exitCode || 0);
}
