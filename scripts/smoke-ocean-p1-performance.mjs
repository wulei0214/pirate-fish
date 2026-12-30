import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';
import { CAREER_STORAGE_KEY, createCareerStore } from '../src/career/save.js';
import { groundsFor } from '../src/career/map-coords.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const started = new Date().toISOString();
const out = resolve(dirname(git('rev-parse', '--path-format=absolute', '--git-common-dir').trim()),
  '.draft/current/P1-performance', started.replaceAll(/[:.]/g, '-'));
const outDir = resolve(out, 'dist');
const require = createRequire(import.meta.url);
const puppeteer = require(require.resolve('puppeteer-core', { paths: [root, process.env.DSH_PROFILE_DIR].filter(Boolean) }));
const chromePath = process.env.CHROME_PATH || resolve(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe');
const warmupMs = 5000;
const sampleMs = 20000;
const tiers = [['high', 1440, 900], ['balanced', 960, 600]];
const thresholds = { fps: 59, p95Ms: 17, minOneSecondFps: 59 };

function makeFixture(seed, advance) {
  let raw = null;
  const store = createCareerStore({ getItem: () => raw, setItem: (_key, value) => { raw = value; } }, { seed });
  let { state } = store.load();
  const commands = [];
  function apply(command) {
    const result = store.apply(state, command);
    assert.ok(result.ok && !result.reason, JSON.stringify({ command, reason: result.reason }));
    commands.push(command);
    state = result.state;
  }
  apply({ type: 'depart', stocks: { fuel: 175, food: 110, water: 150, ice: 42, bait: 22, medicine: 4 } });
  const tick = () => apply({ type: 'tick', duty: 'rest', mode: 'engine' });
  const sail = () => apply({ type: 'sail', to: 'ocean', mode: 'engine' });
  const reachOcean = () => {
    sail();
    for (let i = 0; i < 40 && state.trip.transit; i++) tick();
    assert.equal(state.trip.region, 'ocean');
  };
  advance({ getState: () => state, apply, tick, sail, reachOcean });
  assert.deepEqual(store.load().state, state);
  return { seed, commands, save: JSON.parse(raw) };
}

const fixtures = {
  'home-port': null,
  'ocean-settlement': makeFixture(103, ({ reachOcean, apply }) => {
    reachOcean();
    apply({ type: 'dock' });
  }),
  'storm': makeFixture(101, ({ getState, tick }) => {
    while (getState().clock < getState().climate.forecast.hour - 3) tick();
    assert.equal(getState().climate.forecast.weather, 'storm');
  }),
  'transit': makeFixture(103, ({ sail }) => sail()),
  'seine': makeFixture(103, ({ reachOcean, apply }) => {
    reachOcean();
    apply({ type: 'begin', gear: 'seine', ground: 'trench', anchor: groundsFor('ocean')[1] });
  }),
  'rod': makeFixture(103, ({ apply }) => {
    apply({ type: 'begin', gear: 'rod', ground: 'coast', anchor: groundsFor('home')[0] });
  }),
  'pot': makeFixture(103, ({ apply, tick }) => {
    apply({ type: 'begin', gear: 'pot', ground: 'coast', anchor: groundsFor('home')[0] });
    for (let hour = 0; hour < 5; hour++) tick();
  }),
};

const requested = process.argv.slice(2);
const scenarios = requested.length ? requested : Object.keys(fixtures);
assert.equal(new Set(scenarios).size, scenarios.length, '场景不可重复');
assert.ok(scenarios.every(scene => Object.hasOwn(fixtures, scene)), `可选场景 ${Object.keys(fixtures).join(' ')}`);

function sourceFingerprint() {
  const files = git('ls-files', '-z', '--cached', '--others', '--exclude-standard', '--',
    'src', 'public', 'career.html', 'index.html', 'vite.config.js', 'package.json', 'package-lock.json').split('\0').filter(Boolean).sort();
  return sha(files.map(file => `${file}\0${sha(readFileSync(resolve(root, file)))}`).join('\0'));
}

function summarize(frames) {
  const stamps = frames.map(frame => frame.timestamp);
  assert.ok(stamps.length >= 300, '实际完成的绘制样本不足');
  const elapsedMs = stamps.at(-1) - stamps[0];
  assert.ok(elapsedMs >= 19500 && elapsedMs <= 20500, '实际采样时长不符合 Phase 0 口径');
  const intervals = stamps.slice(1).map((time, i) => time - stamps[i]).sort((a, b) => a - b);
  assert.ok(intervals.every(value => Number.isFinite(value) && value > 0), '绘制时间戳须递增');
  const buckets = Array(Math.floor(elapsedMs / 1000)).fill(0);
  for (const stamp of stamps) {
    const index = Math.floor((stamp - stamps[0]) / 1000);
    if (index < buckets.length) buckets[index]++;
  }
  const fps = intervals.length * 1000 / elapsedMs;
  const p95Ms = intervals[Math.ceil(intervals.length * .95) - 1];
  const minOneSecondFps = Math.min(...buckets);
  const stats = field => [Math.min(...frames.map(frame => frame[field])), Math.max(...frames.map(frame => frame[field]))];
  return { elapsedMs, frames: frames.length, fps, p95Ms, minOneSecondFps, buckets,
    p99Ms: intervals[Math.ceil(intervals.length * .99) - 1], worstFrameMs: intervals.at(-1),
    calls: stats('calls'), triangles: stats('triangles'), lines: stats('lines'),
    pass: fps >= thresholds.fps && p95Ms <= thresholds.p95Ms && minOneSecondFps >= thresholds.minOneSecondFps };
}

function assertScene(scenario, { before, after, frames, actions }) {
  switch (scenario) {
    case 'home-port':
      assert.ok(before.portVisible && after.portVisible && !before.state && !after.state);
      break;
    case 'ocean-settlement':
      assert.ok(before.arrivedVisible && before.state.trip.region === 'ocean');
      assert.ok(after.portVisible && after.state.port === 'ocean' && after.state.ledger.at(-1).lossReason === null);
      assert.ok(actions.some(action => action.target === 'career-settle'));
      break;
    case 'storm':
      assert.equal(before.state.trip.weather, 'fair');
      assert.equal(after.state.trip.weather, 'storm');
      assert.ok(frames.some(frame => frame.lines >= 180), '实际风暴绘制应包含雨线');
      break;
    case 'transit':
      assert.ok(before.state.trip.transit.remaining > after.state.trip.transit.remaining);
      break;
    case 'seine':
      assert.equal(before.state.trip.gear.stage, 'setting');
      assert.equal(after.state.trip.gear.stage, 'setting');
      assert.ok(frames.every(frame => frame.lines > 1 && frame.lines < 180), '实际围网绘制应包含铺设航迹');
      break;
    case 'rod':
      assert.equal(before.state.trip.gear.stage, 'waiting');
      assert.equal(after.state.trip.gear, null);
      assert.ok(after.state.trip.catch.some(batch => batch.source === 'rod'), '竿钓实操应入舱');
      assert.equal(actions.find(action => action.target === 'career-gear-act')?.label, '收线');
      break;
    case 'pot':
      assert.equal(before.state.trip.gear.stage, 'soaking');
      assert.equal(after.state.trip.gear, null);
      assert.ok(frames.some(frame => frame.calls > frames.at(-1).calls), '应绘制蟹笼浮标');
      assert.deepEqual(actions.filter(action => action.target === 'career-gear-act').map(action => action.label), ['回收', '分拣']);
      break;
  }
}

const evidence = {
  base: git('rev-parse', 'HEAD').trim(), branch: git('branch', '--show-current').trim(),
  started, warmupMs, sampleMs, tiers, scenarios, thresholds, rows: [],
  sourceSha256: sourceFingerprint(),
  scope: '可到达阶段存档恢复后采集生产页面。补充同船连续实航验证。',
  measurement: '每次生产 Three.js renderer.render 返回后读取已提交绘制统计，沿用 Phase 0 的 rAF 时间戳和门禁算法。',
};
mkdirSync(out, { recursive: true });
const evidencePath = resolve(out, '性能证据.json');
const saveEvidence = () => writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
writeFileSync(resolve(out, '性能场景存档.json'), `${JSON.stringify(fixtures, null, 2)}\n`);

let server;
let browser;
try {
  await build({ root, build: { outDir } });
  assert.equal(sourceFingerprint(), evidence.sourceSha256, '生产构建期间源码发生变化');
  server = await preview({ root, build: { outDir }, preview: { host: '127.0.0.1', port: 5377, strictPort: true, open: false } });
  const url = server.resolvedUrls.local[0];
  const boundaries = ['index.html', 'career.html'];
  for (const file of boundaries.slice()) {
    const html = readFileSync(resolve(outDir, file), 'utf8');
    boundaries.push(...Array.from(html.matchAll(/(?:src|href)="\/(assets\/[^"\s]+\.(?:js|css))"/g), match => match[1]));
  }
  evidence.artifacts = {};
  for (const file of [...new Set(boundaries)].sort()) {
    const response = await fetch(new URL(file, url));
    assert.ok(response.ok, `生产构建未提供 ${file}`);
    const hash = sha(readFileSync(resolve(outDir, file)));
    assert.equal(sha(Buffer.from(await response.arrayBuffer())), hash, `生产构建不一致 ${file}`);
    evidence.artifacts[file] = hash;
  }
  saveEvidence();
  browser = await puppeteer.launch({ executablePath: chromePath, headless: false, defaultViewport: null, args: ['--window-size=1600,1100',
    '--disable-features=CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'] });
  evidence.browser = await browser.version();
  const [shellPage] = await browser.pages();
  const windowChrome = await shellPage.evaluate(() => ({ width: outerWidth - innerWidth, height: outerHeight - innerHeight }));
  const fitWindow = async (page, width, height) => {
    const client = await page.createCDPSession();
    try {
      const { windowId } = await client.send('Browser.getWindowForTarget');
      await client.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal', width: width + windowChrome.width, height: height + windowChrome.height } });
    } finally {
      await client.detach();
    }
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
  };
  for (const scenario of scenarios) for (const [quality, width, height] of tiers) {
    const context = await browser.createBrowserContext();
    const errors = [];
    const key = `${quality}-${scenario}`;
    const row = { quality, scenario, errors };
    evidence.rows.push(row);
    try {
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      await fitWindow(page, width, height);
      await page.bringToFront();
      await page.evaluateOnNewDocument((storageKey, fixture) => {
        if (location.pathname !== '/career.html') return;
        if (fixture && !localStorage.getItem(storageKey)) localStorage.setItem(storageKey, JSON.stringify(fixture));
        const raf = window.requestAnimationFrame.bind(window);
        window.requestAnimationFrame = callback => raf(timestamp => {
          window.__p1PerfInput?.push(timestamp);
          window.__p1PerfRaf = timestamp;
          try { return callback(timestamp); }
          finally { window.__p1PerfRaf = undefined; }
        });
      }, CAREER_STORAGE_KEY, fixtures[scenario]?.save ?? null);
      await page.goto(new URL('career.html', url).href, { waitUntil: 'load' });
      await page.waitForSelector('#career-app[aria-busy="false"]');
      const prototype = await page.evaluateHandle(async () => {
        const entry = performance.getEntriesByType('resource').find(item => /\/assets\/three-.*\.js$/.test(item.name));
        const exports = await import(entry.name);
        return Object.values(exports).find(value => typeof value === 'function' && String(value).includes('this.isWebGLRenderer=')).prototype;
      });
      const renderers = await page.queryObjects(prototype);
      await prototype.dispose();

      if (fixtures[scenario]?.save.state.phase === 'sailing') {
        await page.select('#career-mode', 'engine');
        await page.select('#career-duty', ['seine', 'rod'].includes(scenario) ? 'work' : 'rest');
        await page.bringToFront();
        const resume = '#career-pause[aria-pressed="true"]';
        if (await page.$(resume)) await page.click(resume);
        assert.ok(await page.evaluate(() => document.hasFocus()), '航行页面须有焦点');
      }
      if (scenario === 'seine') {
        await page.click('#career-gear-act');
        await page.waitForFunction(storageKey => JSON.parse(localStorage.getItem(storageKey)).state.trip.gear.stage === 'setting', {}, CAREER_STORAGE_KEY);
        await page.focus('#career-sea');
        await page.keyboard.down('w');
        await page.keyboard.down('a');
        await sleep(4430);
        await page.keyboard.up('a');
        await page.keyboard.up('w');
        await page.keyboard.down('x');
        await sleep(260);
        await page.keyboard.up('x');
      }

      const measure = renderers.evaluate(async (list, { warmupMs, sampleMs, storageKey }) => {
        const canvas = document.querySelector('#career-sea');
        const renderer = list.find(item => item.domElement === canvas);
        if (!renderer) throw new Error('未找到生产页面渲染器');
        const gl = renderer.getContext();
        const info = gl.getExtension('WEBGL_debug_renderer_info');
        const gpu = info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
        if (!gpu || !/RTX 2060.*Direct3D11/i.test(gpu)) throw new Error(`GPU 不符合门禁 ${gpu}`);
        const environment = { width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
          screen: [screen.width, screen.height], debug: '__pirateGame' in window, focused: document.hasFocus() };
        const audit = () => ({
          state: JSON.parse(localStorage.getItem(storageKey))?.state ?? null,
          portVisible: !document.querySelector('#career-port').hidden,
          arrivedVisible: !document.querySelector('#career-arrived').hidden,
          paused: document.querySelector('#career-pause').getAttribute('aria-pressed') === 'true',
          status: document.querySelector('#career-status').textContent,
          guide: document.querySelector('#career-guide').textContent,
        });
        let visible = document.visibilityState === 'visible';
        const verifyVisibility = () => { visible &&= document.visibilityState === 'visible'; };
        document.addEventListener('visibilitychange', verifyVisibility);
        const frames = [];
        const inputFrames = [];
        const { render } = renderer;
        const start = performance.now() + warmupMs;
        const end = start + sampleMs;
        window.__p1PerfInput = inputFrames;
        const blurs = [];
        const recordBlur = () => blurs.push(performance.now() - start);
        window.addEventListener('blur', recordBlur);
        const longTasks = [];
        const observer = new PerformanceObserver(list => {
          for (const { startTime, duration } of list.getEntries()) {
            if (startTime < end && startTime + duration >= start) longTasks.push({ startTime, duration });
          }
        });
        observer.observe({ type: 'longtask' });
        const actions = [];
        const recordAction = event => {
          if (event.isTrusted && ['career-settle', 'career-gear-act'].includes(event.target.id)) {
            actions.push({ timestamp: performance.now(), target: event.target.id, label: event.target.textContent });
          }
        };
        document.addEventListener('click', recordAction, true);
        renderer.render = function (...args) {
          const timestamp = window.__p1PerfRaf;
          if (this.getRenderTarget() !== null) return render.apply(this, args);
          const previous = this.info.render.frame;
          const result = render.apply(this, args);
          const { frame, calls, triangles, lines } = this.info.render;
          if (timestamp >= start && timestamp < end && frame > previous && calls > 0 && triangles > 0) {
            frames.push({ timestamp, frame, calls, triangles, lines });
          }
          return result;
        };
        const before = audit();
        try { await new Promise(resolve => setTimeout(resolve, warmupMs + sampleMs)); }
        finally {
          renderer.render = render;
          delete window.__p1PerfInput;
          window.removeEventListener('blur', recordBlur);
          observer.disconnect();
          document.removeEventListener('click', recordAction, true);
          document.removeEventListener('visibilitychange', verifyVisibility);
          verifyVisibility();
        }
        return { gpu, environment, visible, backing: [gl.drawingBufferWidth, gl.drawingBufferHeight],
          canvas: [canvas.clientWidth, canvas.clientHeight], sampleStart: start, actions, longTasks, blurs, before, after: audit(), frames,
          inputFrames: inputFrames.filter(timestamp => timestamp >= start && timestamp < end) };
      }, { warmupMs, sampleMs, storageKey: CAREER_STORAGE_KEY });
      const interact = async () => {
        if (!['ocean-settlement', 'rod', 'pot'].includes(scenario)) return;
        await sleep(warmupMs + sampleMs / 2);
        if (scenario === 'ocean-settlement') {
          await page.click('#career-settle');
          return;
        }
        if (scenario === 'rod') {
          await page.waitForFunction(storageKey => JSON.parse(localStorage.getItem(storageKey)).state.trip.gear?.stage === 'hooked',
            { timeout: 3500 }, CAREER_STORAGE_KEY);
          await page.focus('#career-sea');
          await page.keyboard.down('Space');
          await sleep(1730);
          await page.keyboard.up('Space');
        }
        const act = '#career-gear-act:not([disabled])';
        await page.waitForSelector(act, { timeout: 3500 });
        await page.click(act);
        if (scenario === 'pot') {
          await page.waitForFunction(() => document.querySelector('#career-gear-act')?.textContent === '分拣', { timeout: 3500 });
          await page.click(act);
        }
      };
      const [measurement, interaction] = await Promise.allSettled([measure, interact()]);
      await renderers.dispose();
      if (measurement.status === 'rejected') throw measurement.reason;
      const data = measurement.value;
      Object.assign(row, data);
      if (interaction.status === 'rejected') throw interaction.reason;
      assert.equal(data.visible, true, '窗口须持续可见');
      assert.equal(data.environment.debug, false, '须使用生产入口');
      assert.ok(!data.before.paused && !data.after.paused,
        `采样期间页面必须正常推进（失焦 ${data.blurs.length} 次，页面反馈：${data.after.status}）`);
      assert.ok(Math.abs(data.environment.dpr - 1) < 1e-6, 'DPR 须为 1');
      assert.deepEqual([data.environment.width, data.environment.height], [width, height]);
      assert.deepEqual(data.backing, data.canvas);
      assert.ok(data.backing.every(value => value > 0));
      assert.deepEqual(errors, []);
      assertScene(scenario, data);
      row.summary = summarize(data.frames);
      const { pass, fps, p95Ms, minOneSecondFps, calls, triangles, lines } = row.summary;
      console.log(`${key} ${pass ? 'PASS' : 'FAIL'} ${fps.toFixed(2)} FPS / P95 ${p95Ms.toFixed(2)} ms / 最低整秒 ${minOneSecondFps} FPS`,
        JSON.stringify({ backing: data.backing, calls, triangles, lines }));
      await page.screenshot({ path: resolve(out, `${key}.png`) });
    } catch (error) {
      row.error = error.stack;
      console.error(`${key} INVALID`, error.message);
    } finally {
      saveEvidence();
      if (browser.connected) await context.close();
    }
  }
  evidence.pass = evidence.rows.every(row => !row.error && row.summary?.pass);
  if (!evidence.pass) process.exitCode = 1;
} finally {
  evidence.finished = new Date().toISOString();
  saveEvidence();
  console.log(`证据 ${evidencePath}`);
  await browser?.close();
  if (server) await new Promise(resolve => server.httpServer.close(resolve));
}
