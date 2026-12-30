// 只测生产构建，不调用游戏调试接口。使用本机 Chrome 与共享 Puppeteer Core。
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpus, platform, release } from 'node:os';
import { resolve } from 'node:path';
import { preview } from 'vite';
import { START_POSITION } from '../src/game/boat.js';
import { checkAudio } from './smoke-audio.mjs';
import { startClassicMode } from './smoke-classic-menu.mjs';
import { openVoyageActivities, startVoyageActivity } from './smoke-voyage-activities.mjs';
import { checkCompletion, checkLayouts } from './smoke-layout.mjs';
import { checkPilot } from './smoke-pilot.mjs';
import { checkExit, readBoat, samplePerformance } from './smoke-performance.mjs';
import { prepareChallengeFirstObservation, runEcologySmoke } from './smoke-ecology.mjs';
import { runPeriodSmoke } from './smoke-period.mjs';

const require = createRequire(import.meta.url);
const puppeteer = require(require.resolve('puppeteer-core', {
  paths: [process.cwd(), process.env.DSH_PROFILE_DIR].filter(Boolean),
}));
const userChrome = process.env.LOCALAPPDATA && resolve(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe');
const executablePath = process.env.CHROME_PATH || (userChrome && existsSync(userChrome) ? userChrome : 'chrome');
const started = new Date().toISOString();
const run = resolve('.draft/smoke', started.replace(/[:.]/g, '-'));
const out = resolve(run, 'evidence');
mkdirSync(out, { recursive: true });
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const commit = git('rev-parse', 'HEAD');
const dirty = () => Boolean(git('status', '--porcelain', '--', 'src', 'scripts', 'index.html', 'public', 'package*.json', 'vite.config.js'));
const save = (name, data) => writeFileSync(resolve(out, `${name}.json`), JSON.stringify({ commit, started, ...data }, null, 2) + '\n');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const manifest = root => Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true })
  .filter(file => file.isFile()).map(file => {
    const path = resolve(file.parentPath, file.name);
    return [path.slice(resolve(root).length + 1).replaceAll('\\', '/'), sha(readFileSync(path))];
  }));
const buildDir = process.env.SMOKE_DIST || 'dist';
const build = manifest(buildDir);
const sourceDirty = dirty();
console.log('本次证据', out, commit, { sourceDirty });
const server = await preview({ build: { outDir: buildDir }, preview: { host: '127.0.0.1', port: 5317, open: false } });
const url = server.resolvedUrls.local[0];
const errors = [];
const injected = [];
const warnings = [];
function watch(page, scope) {
  page.on('pageerror', error => errors.push(`${scope}: ${error.message}`));
  page.on('console', entry => {
    if (entry.type() === 'error') {
      const expected = scope === 'blocked' && /WebGL|海岛惊鱼启动失败/.test(entry.text());
      (expected ? injected : errors).push(`${scope}: ${entry.text()}`);
    }
    if (entry.type() === 'warn' && entry.text().startsWith('[audio]')) warnings.push(`${scope}: ${entry.text()}`);
  });
  page.on('response', response => {
    if (response.status() >= 400) errors.push(`${scope}: ${response.status()} ${response.url()}`);
  });
}
const camera = page => name => page.screenshot({ path: resolve(out, `${name}.png`) });

// 保持同一个触点跨过输入门禁，再移动/抬起。仅挑战结算沿用原超时模拟。
async function touchGates({ page, url, shot }) {
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.evaluateOnNewDocument(() => {
    const raf = requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => raf(time => callback(time + (window.timeoutOffset ?? 0)));
  });
  await page.goto(url);
  await page.waitForSelector('#loading', { hidden: true, timeout: 45000 });
  const client = await page.createCDPSession();
  const records = [];
  const send = async (type, key) => {
    const touchPoints = key ? [await page.$eval(`[data-key="${key}"]`, el => {
      const rect = el.getBoundingClientRect();
      return { id: 1, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    })] : [];
    await client.send('Input.dispatchTouchEvent', { type, touchPoints });
    records.push({ type, key, touchPoints });
  };
  const held = async mode => {
    if (mode === 'free') await startClassicMode(page);
    else await startVoyageActivity(page, mode);
    const initial = await readBoat(page);
    await send('touchStart', 'up');
    await new Promise(resolve => setTimeout(resolve, 650));
    const moving = await readBoat(page);
    assert.ok(moving.z < initial.z - 0.1, `${mode} 按住前进无位移`);
    records.push({ mode, initial, moving });
  };
  const frozen = async (selector, key) => {
    await page.waitForSelector(selector, { visible: true });
    const before = await readBoat(page);
    await send('touchMove', key);
    await new Promise(resolve => setTimeout(resolve, 400));
    const after = await readBoat(page);
    assert.deepEqual(after, before, `${selector} 持续触摸仍在驱动`);
    records.push({ selector, before, after });
    await shot(`touch-${selector.slice(1)}`);
  };
  await held('free');
  await page.keyboard.press('p');
  await frozen('#pause-panel', 'right');
  await page.click('#pause-menu');
  await frozen('#main-menu', 'left');
  await send('touchEnd');
  await held('challenge');
  await page.evaluate(() => { window.timeoutOffset = 181000; });
  await frozen('#result-panel', 'right');
  await send('touchEnd');
  await page.click('#result-free');
  await new Promise(resolve => setTimeout(resolve, 500));
  const restarted = await readBoat(page);
  assert.deepEqual(restarted, START_POSITION, '结算后驾驶键泄漏');
  await client.detach();
  return { records, restarted };
}

let browser;
try {
  browser = await puppeteer.launch({ executablePath, headless: true,
    ignoreDefaultArgs: ['--disable-back-forward-cache'],
    userDataDir: resolve(run, 'chrome'), args: ['--disable-sync', '--disable-background-networking'] });
  const page = await browser.newPage();
  watch(page, 'production');
  const assets = new Set();
  page.on('response', response => {
    if (/\.glb$/.test(response.url())) assets.add(response.url());
  });
  const visible = selector => page.waitForSelector(selector, { visible: true, timeout: 15000 });
  const focus = () => page.evaluate(() => document.activeElement.id);
  const shot = camera(page);
  const ready = async () => {
    await page.waitForSelector('#loading', { hidden: true, timeout: 45000 });
    await visible('#menu-classic-toggle');
  };
  const check = (value, label) => { if (!value) errors.push(label); };
  await page.setViewport({ width: 1280, height: 800 });
  // 仅在测试配置中跳过等待超时所需的墙钟时间，不写得分、会话或鱼群状态。
  await page.evaluateOnNewDocument(() => {
    addEventListener('pageshow', event => { window.restoredFromCache = event.persisted; });
    const raf = requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => raf(time => callback(time + (window.testElapsed || 0)));
  });
  await page.goto(url);
  await ready();
  const bundle = await page.$eval('script[type=module]', el => el.src);
  assert.match(bundle, /\/assets\/index-.*\.js/);
  const loaded = await page.evaluate(() => performance.getEntriesByType('resource')
    .map(e => new URL(e.name).pathname.slice(1)).filter(path => path.startsWith('assets/')));
  assert.ok(loaded.some(path => /^assets\/main-.*\.js$/.test(path)));
  for (const path of new Set(['index.html', ...loaded])) {
    assert.equal(sha(new Uint8Array(await (await fetch(new URL(path, url))).arrayBuffer())), build[path], path);
  }
  console.log('生产入口', bundle, '模型数', assets.size);
  check(assets.size >= 4, '未加载船、棕榈和鱼群模型');
  check(await page.evaluate(() => !('__pirateGame' in window)), '生产调试接口未关闭');
  await page.evaluate(() => { for (const key of ['haidao.codex.v1', 'haidao.audio.v1', 'haidao.challenge.v1', 'haidao.trail.v1.coast', 'haidao.trail.v1.offshore']) localStorage.removeItem(key); });
  await page.reload();
  await ready();
  await shot('menu');
  assert.equal(await focus(), 'menu-career', '首页应先聚焦远洋生涯');
  const classicOpen = () => page.$eval('#menu-classic', element => element.open);
  assert.equal(await classicOpen(), false, '首页默认收起经典模式');
  await page.keyboard.press('Tab');
  assert.equal(await focus(), 'menu-classic-toggle');
  await page.keyboard.press('Tab');
  assert.equal(await focus(), 'menu-sound', 'Tab 应跳过已收起的经典子项');
  await page.keyboard.down('Shift');
  try { await page.keyboard.press('Tab'); }
  finally { await page.keyboard.up('Shift'); }
  await page.keyboard.press('Enter');
  assert.equal(await classicOpen(), true);
  await page.keyboard.press('Tab');
  assert.equal(await focus(), 'menu-free');
  await page.keyboard.press('Escape');
  assert.equal(await classicOpen(), false);
  assert.equal(await focus(), 'menu-classic-toggle');
  const checkTrailLayout = async () => {
    const issues = await page.evaluate(() => {
      const visible = ['trail-chart', 'trail-name', 'trail-hint', 'trail-stamps', 'trail-pilot', 'trail-again', 'exit-trail', 'pause-button'];
      const panel = document.getElementById('trail-hud');
      const issues = [];
      if (panel.hidden || !panel.getBoundingClientRect().width) issues.push('海图不可见');
      if (panel.scrollHeight > panel.clientHeight + 1) issues.push('海图内容溢出');
      for (const button of document.querySelectorAll('.touch-controls button')) {
        const box = button.getBoundingClientRect();
        if (box.width && !button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))) issues.push(button.dataset.key);
      }
      for (const id of visible) {
        const el = document.getElementById(id);
        if (el?.hidden) continue;
        const rect = el?.getBoundingClientRect();
        if (!rect?.width || rect.left < 0 || rect.top < 0 || rect.right > innerWidth || rect.bottom > innerHeight) issues.push(id);
        else if (el.tagName === 'BUTTON' && !el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))) issues.push(`${id} 不可点击`);
      }
      return issues;
    });
    assert.deepEqual(issues, []);
  };
  // 只读页面反馈并按真实按钮，航行、鱼群和观察不改时钟、不改船位。
  const routes = {};
  async function record(id, action) {
    const frame = await page.evaluate(() => {
      const el = id => document.getElementById(id);
      return { ms: Math.round(performance.now()), clock: el('trail-clock').textContent,
        title: el('trail-name').textContent, hint: el('trail-hint').textContent,
        pilot: el('trail-pilot').hidden ? null : el('trail-pilot').textContent,
        boat: el('chart-boat').getAttribute('transform'), course: el('chart-course').getAttribute('points'),
        stamps: el('trail-stamps').getAttribute('aria-label'), paused: !el('pause-panel').hidden };
    });
    routes[id].steps.push({ action, ...frame });
    return frame;
  }
  async function startTrace(id) {
    routes[id] = { viewport: page.viewport(), steps: [] };
    const first = await record(id, `menu-${id}`);
    assert.equal(first.pilot, '停止领航');
    await page.evaluate(() => {
      const el = id => document.getElementById(id);
      window.voyage = [];
      window.sampler = setInterval(() => window.voyage.push({ clock: el('trail-clock').textContent,
        boat: el('chart-boat').getAttribute('transform'), target: el('chart-target').getAttribute('transform'),
        station: el('trail-name').textContent, hint: el('trail-hint').textContent }), 1000);
    });
  }
  async function finishTrail(id, names, press) {
    const key = `haidao.trail.v1.${id}`;
    await page.evaluate(key => {
      const write = Storage.prototype.setItem;
      window.trailWrites = 0;
      Storage.prototype.setItem = function (name, value) {
        if (name === key) window.trailWrites++;
        return write.call(this, name, value);
      };
    }, key);
    for (const name of names) {
      // 领航钮与站名在同一渲染批次更新；等可交互状态，不用单个跨帧 DOM 读数判失败。
      await page.waitForFunction(name => document.querySelector('#trail-name').textContent.includes(name)
        && document.querySelector('#trail-pilot').textContent === '开始领航', { timeout: 90000 }, name);
      assert.equal(await page.$eval('#trail-pilot', el => el.textContent), '开始领航');
      console.log(id, name, await page.$eval('#trail-clock', el => el.textContent));
      await record(id, `观察上一站完成，选择领航至${name}`);
      await shot(`${id}-station-${names.indexOf(name) + 2}`);
      await press('#trail-pilot');
      await page.waitForFunction(() => document.querySelector('#trail-pilot')?.textContent === '停止领航');
      assert.equal((await record(id, 'trail-pilot')).pilot, '停止领航');
    }
    await page.waitForSelector('#trail-again', { visible: true, timeout: 90000 });
    await checkTrailLayout();
    await shot(`${id}-complete`);
    await record(id, '三站完成');
    routes[id].samples = await page.evaluate(() => { clearInterval(window.sampler); return window.voyage; });
    const summary = await page.evaluate(key => ({
      best: JSON.parse(localStorage.getItem(key)),
      total: document.querySelectorAll('#trail-stamps .quiet, #trail-stamps .visited').length,
      quiet: document.querySelectorAll('#trail-stamps .quiet').length,
      title: document.querySelector('#trail-name').textContent,
      hint: document.querySelector('#trail-hint').textContent,
      writes: window.trailWrites,
    }), key);
    console.log('实航完成', id, summary);
    assert.equal(summary.total, 3);
    assert.equal(summary.writes, 1);
    assert.equal(summary.best.quiet, summary.quiet);
    assert.ok(summary.best.time > 7.5 && summary.hint.includes(summary.best.time.toFixed(1)));
    assert.ok(summary.title.includes(`静海印 ${summary.quiet}/3`));
    routes[id].summary = summary;
    const completion = await checkCompletion({ page, shot });
    const completionIssues = completion.records.flatMap(item => (item.issues ?? []).map(issue => `${item.viewport?.name ?? 'completion'}: ${issue}`));
    assert.deepEqual(completionIssues, [], `${id} 完成页布局`);
    assert.equal(completion.restored, true, `${id} 完成页检查后视口未恢复`);
    save(`${id}-completion-layout`, { completion });
    await press('#trail-again');
    await visible('#trail-pilot');
    assert.equal(await page.$eval('#trail-name', el => el.textContent.startsWith('1/3')), true);
    assert.equal(await page.$eval('#trail-clock', el => el.textContent), '0:00');
    assert.equal(await page.$$eval('#trail-stamps .quiet, #trail-stamps .visited', items => items.length), 0);
    await record(id, 'trail-again');
    return summary.best;
  }
  await startVoyageActivity(page, 'coast');
  await visible('#trail-hud');
  await startTrace('coast');
  await checkTrailLayout();
  await page.waitForFunction(() => document.querySelector('#trail-name').textContent.includes('阳光黄'), { timeout: 25000 });
  await shot('coast');
  assert.equal(await page.$eval('#codex-toggle', el => el.textContent), '图鉴 1/5');
  const coast = await finishTrail('coast', ['阳光黄', '深海靛'], selector => page.click(selector));
  await page.waitForFunction(() => document.querySelector('#trail-name').textContent.includes('阳光黄'), { timeout: 25000 });
  await page.keyboard.press('p');
  await page.click('#pause-restart');
  check(await page.$eval('#trail-name', el => el.textContent.includes('银光鱼')), '重新开始应回到同一航线起点，即使已收录银光鱼');
  await page.click('#exit-trail');
  await visible('#herd-toggle');
  check(await page.$eval('#trail-hud', el => el.hidden), '退出航线应撤下海图');
  await page.keyboard.press('p');
  await page.click('#pause-menu');
  await openVoyageActivities(page);
  check(await page.$eval('#best-coast', (el, time) => el.textContent.includes(time), coast.time.toFixed(1)), '远航活动未刷新晨巡纪录');
  await page.click('#menu-challenge');
  await visible('#challenge-hud');
  await prepareChallengeFirstObservation(page);
  await page.waitForFunction(() => document.querySelector('#challenge-species').textContent === '1', { timeout: 25000 });
  await page.click('#codex-toggle');
  await page.click('#codex-clear');
  await page.click('#codex-clear-confirm');
  await page.keyboard.press('Escape');
  await page.click('#pause-button');
  await visible('#pause-resume');
  check(await focus() === 'pause-resume', '暂停未接收焦点');
  await page.keyboard.down('Shift');
  await page.keyboard.press('Tab');
  await page.keyboard.up('Shift');
  check(await focus() === 'pause-sound', '暂停焦点越界');
  await page.click('#pause-resume');
  check(await focus() === 'pause-button', '暂停未恢复焦点');
  await page.evaluate(() => { window.testElapsed = 181000; });
  await visible('#result-panel');
  check(await focus() === 'result-again', '结算未接收焦点');
  check(await page.$eval('#result-score', el => el.textContent === '100'), '清空图鉴不应清本局分数');
  await shot('timeout');
  await page.click('#result-sound');
  await visible('#result-sound[data-runtime="running"]');
  await page.click('#result-sound');
  await visible('#result-sound[data-runtime="off"]');
  await page.reload();
  await ready();
  check(await page.evaluate(() => JSON.parse(localStorage.getItem('haidao.codex.v1'))?.discovered.length === 0), '结算后旧图鉴回写');
  await startClassicMode(page);
  await page.click('#codex-toggle');
  await page.click('#codex-clear');
  await page.keyboard.press('p');
  await page.click('#pause-restart');
  check(await page.evaluate(() => ['codex-panel', 'codex-clear-confirm', 'toast'].every(id => document.getElementById(id).hidden)), '新局残留旧面板或提示');
  await page.click('#sound-toggle');
  await visible('#sound-toggle[data-runtime="running"]');
  await page.goto(`${url}?return-test`);
  await ready();
  await page.goBack({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.restoredFromCache === 'boolean');
  const restored = await page.evaluate(() => window.restoredFromCache);
  console.log('浏览器回退缓存', restored ? '命中' : '未命中，不能验证缓存恢复');
  if (restored) {
    await visible('#pause-resume');
    await page.click('#pause-resume');
    await visible('#sound-toggle[data-runtime="running"]');
  }
  await page.setViewport({ width: 360, height: 640, isMobile: true, hasTouch: true });
  await page.goto(url);
  await ready();
  await startVoyageActivity(page, 'offshore', selector => page.tap(selector));
  await visible('#trail-hud');
  await startTrace('offshore');
  check(await page.$eval('#trail-name', el => el.textContent.includes('余烬橙')), '外礁线首站错误');
  await visible('#sound-toggle[data-runtime="running"]');
  for (const [width, height] of [[320, 568], [640, 360], [360, 640]]) {
    await page.setViewport({ width, height, isMobile: true, hasTouch: true });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await checkTrailLayout();
    await shot(`trail-touch-${width}`);
  }
  await shot('offshore');
  const pilotStationBefore = await page.$eval('#trail-name', el => el.textContent);
  await page.keyboard.down('ArrowRight');
  await page.waitForFunction(station => document.querySelector('#trail-pilot').textContent === '开始领航'
    && document.querySelector('#trail-name').textContent === station, { timeout: 2000 }, pilotStationBefore);
  await page.keyboard.up('ArrowRight');
  await record('offshore', 'ArrowRight 接管');
  await page.tap('#trail-pilot');
  await page.waitForFunction(() => document.querySelector('#trail-pilot').textContent === '停止领航');
  await record('offshore', '恢复领航');
  const other = await browser.newPage();
  await other.bringToFront();
  await page.waitForFunction(() => document.hidden, { polling: 100 });
  const hidden = await record('offshore', '切出标签页');
  await page.bringToFront();
  await other.close();
  await visible('#pause-resume');
  await shot('offshore-paused');
  const returned = await record('offshore', '返回后仍暂停');
  assert.ok(hidden.paused && returned.paused);
  assert.equal(returned.boat, hidden.boat);
  assert.equal(returned.clock, hidden.clock);
  await page.tap('#pause-resume');
  assert.equal((await record('offshore', '主动继续')).paused, false);
  await shot('offshore-resumed');
  const offshore = await finishTrail('offshore', ['珊瑚粉', '银光鱼'], selector => page.tap(selector));
  await page.tap('#pause-button');
  await page.tap('#pause-menu');
  await page.reload();
  await ready();
  await openVoyageActivities(page);
  for (const [id, best] of Object.entries({ coast, offshore })) {
    const record = await page.$eval(`#best-${id}`, el => el.textContent);
    assert.ok(record.includes(`${best.quiet}/3`) && record.includes(best.time.toFixed(1)), `刷新后未读回 ${id} 航线成绩`);
    routes[id].readBack = record;
    save(id, routes[id]);
  }
  await page.tap('#menu-challenge');
  await visible('#challenge-hud');
  await page.tap('#herd-toggle');
  await visible('#herd-status');
  for (const [width, height] of [[360, 640], [320, 568], [640, 360]]) {
    await page.setViewport({ width, height, isMobile: true, hasTouch: true });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const layout = await page.evaluate(() => {
      const hud = document.querySelector('#challenge-hud').getBoundingClientRect();
      return [...document.querySelectorAll('.touch-controls button, #pause-button, #herd-toggle, #codex-toggle, #sound-toggle, #reset-camera')].filter(el => {
        const b = el.getBoundingClientRect();
        const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
        return !el.contains(hit) || (b.left < hud.right && b.right > hud.left && b.top < hud.bottom && b.bottom > hud.top);
      }).map(el => el.id || el.dataset.key);
    });
    check(!layout.length, `${width}×${height} 遮挡 ${layout.join(',')}`);
    await shot(`touch-${width}`);
    await page.tap('[data-key="up"]');
  }
  await page.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException('quota', 'QuotaExceededError'); }; });
  await page.tap('#sound-toggle');
  check(await page.evaluate(() => Boolean(document.querySelector('#save-warning:not([hidden])'))), '没有写入失败提示');
  const blocked = await browser.newPage();
  watch(blocked, 'blocked');
  await blocked.evaluateOnNewDocument(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (name, ...args) {
      return name.startsWith('webgl') ? null : original.call(this, name, ...args);
    };
  });
  await blocked.goto(url, { waitUntil: 'networkidle0' });
  check(await blocked.evaluate(() => document.activeElement.id === 'startup-retry' && document.body.innerText.includes('WebGL')), 'WebGL 失败无可操作提示');
  await blocked.close();
  await page.close();

  async function scenario(name, run) {
    const context = await browser.createBrowserContext();
    try {
      const page = await context.newPage();
      watch(page, name);
      console.log('验收', name);
      const data = await run({ page, url, shot: camera(page) });
      assert.ok(data != null, `${name} 未返回可归档证据`);
      save(name, { data });
    } finally { await context.close(); }
  }
  await scenario('audio', checkAudio);
  await scenario('touch-gates', touchGates);
  await scenario('layouts', async options => {
    await options.page.evaluateOnNewDocument(() => {
      const raf = requestAnimationFrame.bind(window);
      window.requestAnimationFrame = callback => raf(time => callback(time + (window.timeoutOffset ?? 0)));
    });
    const data = await checkLayouts(options);
    const layoutIssues = data.records.flatMap(record => record.issues.map(issue => `${record.viewport.name}: ${issue}`));
    assert.deepEqual(layoutIssues, [], '八视口布局存在未解决问题');
    const resultIssues = data.records.filter(record => !record.challengeResult?.reached).map(record => record.viewport.name);
    assert.deepEqual(resultIssues, [], '待处理视口未进入挑战结算');
    return data;
  });
  await scenario('pilot', async options => {
    const { page } = options;
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await page.goto(url);
    await page.waitForSelector('#loading', { hidden: true, timeout: 45000 });
    await startVoyageActivity(page, 'offshore', selector => page.tap(selector));
    return checkPilot(options);
  });
  await scenario('exit', async ({ page, shot }) => {
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto(url);
    await page.waitForSelector('#loading', { hidden: true, timeout: 45000 });
    await page.click('#menu-sound');
    await startVoyageActivity(page, 'offshore');
    await page.waitForFunction(() => document.querySelector('#trail-clock').textContent === '0:03');
    const moving = await checkExit(page);
    assert.ok(Math.hypot(moving.before.world.x + 30, moving.before.world.z - 35) > 1);
    await new Promise(resolve => setTimeout(resolve, 600));
    moving.coasting = await readBoat(page);
    assert.ok(moving.coasting.x > moving.after.world.x && moving.coasting.x - moving.after.world.x < 5, '退出后应连续滑行');
    await shot('exit-moving');
    const menu = async () => { await page.click('#pause-button'); await page.click('#pause-menu'); };
    await menu();
    await startClassicMode(page);
    const spawn = await readBoat(page);
    assert.deepEqual(spawn, START_POSITION);
    await menu();
    await startVoyageActivity(page, 'coast');
    await page.waitForFunction(() => /静观中 · [2-6]\d%/.test(document.querySelector('#trail-hint').textContent));
    const partial = await checkExit(page);
    assert.ok(partial.before.observing && partial.before.progress > 0);
    await page.waitForFunction(() => document.querySelector('#codex-toggle').textContent === '图鉴 1/5', { timeout: 25000 });
    await menu();
    await startVoyageActivity(page, 'coast');
    for (const name of ['阳光黄', '深海靛']) {
      await page.waitForFunction(n => document.querySelector('#trail-name').textContent.includes(n), { timeout: 90000 }, name);
      await page.click('#trail-pilot');
    }
    await page.waitForSelector('#trail-again', { visible: true, timeout: 90000 });
    await shot('exit-before');
    const complete = await checkExit(page);
    assert.ok(Math.hypot(complete.after.world.x - spawn.x, complete.after.world.z - spawn.z) > 10);
    assert.equal(complete.after.world.codex.discovered.length, 3);
    assert.equal(await page.$eval('#codex-toggle', el => el.textContent), '图鉴 3/5');
    await page.click('#herd-toggle');
    await page.waitForSelector('#herd-status', { visible: true });
    await shot('exit-after');
    return { moving, spawn, partial, complete };
  });
  await scenario('performance', samplePerformance);
  // B1-5 / ECO-SMOKE-01：无条件完整执行原烟测之上的生产生态事件验证（不跳过任何原有断言）。
  await runEcologySmoke({ browser, url, watch, executablePath, build });
  await runPeriodSmoke({ browser, url, watch, build, commit });
  console.log('自动化验收（超时使用 rAF 时间偏移，WebGL/存储故障为注入）', errors);
  assert.deepEqual(errors, []);
  assert.deepEqual(manifest(buildDir), build, '测试时构建发生变化');
  assert.equal(git('rev-parse', 'HEAD'), commit);
  save('console', { errors, injected, warnings, restoredFromCache: restored });
  save('manifest', { completed: new Date().toISOString(), sourceDirty: sourceDirty || dirty(), browser: await browser.version(),
    headless: true, os: `${platform()} ${release()}`, cpu: cpus()[0].model, debug: false,
    loaded: [...new Set(loaded)], build, evidence: manifest(out) });
} finally {
  await browser?.close();
  await server.close();
}
