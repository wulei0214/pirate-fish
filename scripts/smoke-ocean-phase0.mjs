import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { preview } from 'vite';
import { getQualityProfile } from '../src/game/quality.js';
import { startClassicMode } from './smoke-classic-menu.mjs';

const require = createRequire(import.meta.url);
const puppeteer = require(require.resolve('puppeteer-core', { paths: [process.cwd(), process.env.DSH_PROFILE_DIR].filter(Boolean) }));
const out = resolve('.draft/current/远洋生涯-Phase0/性能复测');
mkdirSync(out, { recursive: true });
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const base = git('rev-parse', 'HEAD');
const entry = readFileSync('dist/index.html', 'utf8').match(/src="(\/assets\/[^"\s]+\.js)"/)?.[1];
assert.ok(entry);
assert.equal(git('status', '--porcelain', '--', 'src', 'public', 'index.html', 'package.json', 'package-lock.json'), '');
const server = await preview({ preview: { host: '127.0.0.1', port: 5373, strictPort: true, open: false } });
const executablePath = process.env.CHROME_PATH || resolve(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe');
let browser;
const started = new Date().toISOString();
const rows = [];
const tiers = [['high', 1440, 900], ['balanced', 960, 600]];
const scenarios = ['free-idle', 'free-cruise', 'offshore-cruise'];
const warmupMs = 5000, sampleMs = 20000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const evidence = { base, branch: git('branch', '--show-current'), started, entry, entrySha256: sha(readFileSync(`dist${entry}`)), warmupMs, sampleMs, tiers, scenarios, rows };
try {
  browser = await puppeteer.launch({ executablePath, headless: false, args: ['--disable-features=CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'] });
  evidence.browser = await browser.version();
  for (const [quality, width, height] of tiers) for (const scenario of scenarios) {
    const context = await browser.createBrowserContext();
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      page.on('console', entry => { if (entry.type() === 'error') errors.push(entry.text()); });
      await page.setViewport({ width, height, deviceScaleFactor: 1 });
      await page.bringToFront();
      await page.goto(server.resolvedUrls.local[0], { waitUntil: 'load' });
      await page.waitForSelector('#loading', { hidden: true, timeout: 45000 });
      await page.waitForSelector('#menu-classic-toggle', { visible: true });
      const environment = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
        cores: navigator.hardwareConcurrency, memory: navigator.deviceMemory, saveData: Boolean(navigator.connection?.saveData),
        debug: '__pirateGame' in window, visible: document.visibilityState, screen: [screen.width, screen.height] }));
      assert.equal(getQualityProfile(environment).name, quality);
      assert.equal(environment.visible, 'visible');
      assert.equal(environment.debug, false);
      const prototype = await page.evaluateHandle(async () => {
        const entry = performance.getEntriesByType('resource').find(item => /\/assets\/three-.*\.js$/.test(item.name));
        const exports = await import(entry.name);
        return Object.values(exports).find(value => typeof value === 'function' && String(value).includes('this.isWebGLRenderer=')).prototype;
      });
      const renderers = await page.queryObjects(prototype);
      await prototype.dispose();
      if (scenario.startsWith('offshore')) {
        await startClassicMode(page, '#menu-offshore-loop');
        await page.click('#offshore-start');
        await page.waitForSelector('#offshore-hud', { visible: true });
      } else await startClassicMode(page);
      const driving = scenario !== 'free-idle';
      if (driving) await page.keyboard.down('ArrowDown');
      await sleep(warmupMs);
      const data = await renderers.evaluate(async (list, duration) => {
        const renderer = list.find(item => item.domElement === document.querySelector('#game-canvas'));
        const gl = renderer.getContext();
        const info = gl.getExtension('WEBGL_debug_renderer_info');
        if (!info || document.hidden) throw Error('无法确认 GPU 或窗口可见性');
        const gpu = gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
        if (/swiftshader|software|llvmpipe/i.test(gpu)) throw Error(`软件渲染 ${gpu}`);
        const frames = [];
        const bind = gl.bindFramebuffer;
        const stats = renderer.info.render;
        let underwater;
        let visible = true;
        gl.bindFramebuffer = function (target, buffer) {
          if (target === gl.FRAMEBUFFER && !buffer && stats.calls && !underwater) {
            underwater = { calls: stats.calls, triangles: stats.triangles };
          }
          return bind.call(this, target, buffer);
        };
        const start = performance.now();
        const audit = () => {
          const data = document.querySelector('#offshore-audit')?.textContent;
          return data ? JSON.parse(data).boat : null;
        };
        const boatStart = audit();
        try {
          while (performance.now() - start < duration) {
            const timestamp = await new Promise(requestAnimationFrame);
            visible &&= !document.hidden;
            if (underwater && stats.calls > underwater.calls && stats.triangles > underwater.triangles) {
              frames.push({ timestamp, underwater, main: { calls: stats.calls - underwater.calls, triangles: stats.triangles - underwater.triangles } });
            }
            underwater = null;
          }
        } finally { gl.bindFramebuffer = bind; }
        return { gpu, backing: [gl.drawingBufferWidth, gl.drawingBufferHeight], visible, boatStart, boatEnd: audit(), frames };
      }, sampleMs);
      if (driving) await page.keyboard.up('ArrowDown');
      assert.equal(data.visible, true);
      assert.ok(data.frames.length >= 300, '帧样本不足');
      assert.deepEqual(errors, []);
      const intervals = data.frames.slice(1).map((frame, i) => frame.timestamp - data.frames[i].timestamp);
      const sorted = [...intervals].sort((a, b) => a - b);
      const elapsedMs = data.frames.at(-1).timestamp - data.frames[0].timestamp;
      assert.ok(elapsedMs >= sampleMs - 500);
      const minOneSecondFps = Math.min(...Array.from({ length: Math.floor(elapsedMs / 1000) }, (_, i) => data.frames.filter(frame => {
        const t = frame.timestamp - data.frames[0].timestamp;
        return t >= i * 1000 && t < (i + 1) * 1000;
      }).length));
      const summary = { elapsedMs, frames: data.frames.length, fps: intervals.length * 1000 / elapsedMs,
        p95Ms: sorted[Math.ceil(sorted.length * .95) - 1], p99Ms: sorted[Math.ceil(sorted.length * .99) - 1],
        worstFrameMs: sorted.at(-1), minOneSecondFps };
      const key = `${quality}-${scenario}`;
      await page.screenshot({ path: resolve(out, `${key}.png`) });
      rows.push({ quality, scenario, environment, summary, ...data });
      console.log(JSON.stringify({ key, gpu: data.gpu, ...summary }));
      await renderers.dispose();
    } finally { await context.close(); }
  }
  assert.equal(git('rev-parse', 'HEAD'), base);
  assert.equal(sha(readFileSync(`dist${entry}`)), evidence.entrySha256);
} finally {
  evidence.finished = new Date().toISOString();
  writeFileSync(resolve(out, 'baseline.json'), JSON.stringify(evidence, null, 2));
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
