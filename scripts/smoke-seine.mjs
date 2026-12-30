// 生产入口只读采样；航行只用浏览器键、鼠标及触点，不调用游戏调试接口。
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { preview } from 'vite';
import { chromium } from 'playwright-core';
import { hullMinWaterDepth } from '../src/game/boat.js';
import { groundHeightAt } from '../src/game/island-terrain.js';
import { ISLANDS } from '../src/game/scene.js';
import { MAP_A } from '../src/game/world-data.js';
import { startClassicMode } from './smoke-classic-menu.mjs';

const mode = process.argv[2] ?? 'entry';
const isMapA = mode === 'map-a';
const dist = process.env.SEINE_DIST ?? 'dist';
const port = Number(process.env.SEINE_PORT ?? 5356);
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const sourceStatus = () => git('status', '--porcelain', '--', 'src', 'scripts', 'index.html', 'package.json', 'package-lock.json');
const out = resolve(isMapA ? '.draft/current/M05' : '.draft/current/M0-A', new Date().toISOString().replaceAll(':', '-'));
mkdirSync(out, { recursive: true });
console.log('输出', out);
const save = (name, data) => writeFileSync(resolve(out, `${name}.json`), JSON.stringify(data));
const executablePath = process.env.CHROME_PATH ?? resolve(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe');
const server = await preview({ build: { outDir: dist }, preview: { host: '127.0.0.1', port, open: false, strictPort: true } });
const url = server.resolvedUrls.local[0];
const errors = [];
let browser;
const tiers = [['high',1440,900], ['balanced',960,600], ['mobile',390,844]];

async function open(width, height, touch = false, survey = 'route', lag = 0, replay = null, ground) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1, hasTouch: touch, isMobile: touch });
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(() => {
    window.samples = [];
    window.inputs = [];
    addEventListener('seine-sample', e => { window.samples.push(e.detail); window.last = e.detail; });
    for (const type of ['pointerdown','pointerup','keydown','keyup']) addEventListener(type, e => {
      window.inputs.push({ type, t: performance.now(), code: e.code, trusted: e.isTrusted, target: e.target.id,
        pointer: e.pointerType, x: e.clientX, y: e.clientY });
    }, true);
  });
  if (lag) await page.addInitScript(({ rate, spike }) => {
    const raf = requestAnimationFrame.bind(window);
    let last = -Infinity, count = 0;
    window.requestAnimationFrame = fn => {
      const run = now => {
        if (now - last < 1000 / rate - .9) raf(run);
        else { last = now; fn(now); }
      };
      if (++count % 90 === 0 && spike) setTimeout(() => raf(run), spike);
      else raf(run);
    };
  }, lag);
  if (replay) await page.addInitScript(rows => { window.__seineReplay = rows; }, replay);
  const query = new URLSearchParams({ seine: '1', survey });
  if (ground) {
    query.set('map', 'a');
    query.set('ground', ground.id);
    query.set('side', String(ground.side));
  }
  await page.goto(`${url}?${query}`);
  await page.waitForSelector('#loading', { state: 'hidden', timeout: 45000 });
  assert.equal(await page.locator('#startup-error').isVisible(), false, errors.join('; '));
  assert.ok(await page.locator('#seine-action').isVisible(), '应直接进入独立试场');
  assert.equal(await page.evaluate(() => '__pirateGame' in window), false);
  assert.equal(await page.locator('#game-canvas').evaluate(el => el.inert), false);
  await page.waitForFunction(() => Boolean(window.last), null, { polling: 50 });
  return page;
}

const keys = ['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft'];
const rad = Math.PI / 2;
const working = new Set(['deploying', 'setting']);
const read = page => page.evaluate(() => last);
async function phase(page, name, timeout = 30000) {
  await page.waitForFunction(want => last.phase === want, name, { timeout, polling: 50 });
}

async function drive(page, mode, direction, shots, capture) {
  let finger, held, clicks = -1;
  const cdp = mode === 'touch' ? await page.context().newCDPSession(page) : null;
  const startTouch = async (type, ids) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: ids });
  async function switchTo(key) {
    if (held === key) return;
    if (mode === 'touch') {
      const box = await page.locator(`[data-code="${key}"]`).boundingBox();
      assert.ok(box);
      const next = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 };
      await startTouch(finger ? 'touchMove' : 'touchStart', [next]);
      finger = next;
    } else {
      if (held) await page.keyboard.up(held);
      await page.keyboard.down(key);
    }
    held = key;
  }
  try {
    if (mode === 'keyboard') await page.keyboard.press('e');
    else if (cdp) await page.tap('#seine-action');
    else await page.click('#seine-action');
    await phase(page, 'preview');
    if (shots) await page.screenshot({ path: resolve(out, `${capture}-01-预览.png`) });
    if (mode === 'keyboard') await page.keyboard.press('e');
    else if (cdp) {
      await switchTo(direction > 0 ? 'ArrowRight' : 'ArrowLeft');
      const box = await page.locator('#seine-action').boundingBox();
      const action = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 2 };
      await startTouch('touchStart', [finger, action]);
      await startTouch('touchEnd', [action]);
    } else await page.click('#seine-action');
    await phase(page, 'deploying', 5000);
    const first = await read(page);
    const heading = first.boat.heading;
    let sawMid = false, sawEscape = false;
    while (true) {
      const f = await read(page);
      if (!working.has(f.phase) && f.phase !== 'preview') break;
      if (f.time - first.time > 27) {
        if (cdp) await page.tap('#seine-cancel');
        else await page.click('#seine-cancel');
        break;
      }
      const angle = (heading - f.boat.heading) * direction;
      if (mode === 'click') {
        const next = Math.floor(angle / .35);
        if (next > clicks) {
          clicks = next;
          const a = f.boat.heading - direction * .49;
          const [x, y, unit] = f.screen;
          await page.mouse.click(x + 14 * Math.sin(a) * unit, y + 14 * Math.cos(a) * unit / Math.hypot(1, .55));
        }
      } else {
        const quadrant = (Math.floor((angle + .45) / rad) + 1) * direction;
        await switchTo(keys[(quadrant % 4 + 4) % 4]);
      }
      if (shots && !sawMid && f.length > 45) {
        sawMid = true;
        await page.screenshot({ path: resolve(out, `${capture}-02-绕行.png`) });
      }
      if (shots && !sawEscape && f.escapes.length) {
        sawEscape = true;
        await page.screenshot({ path: resolve(out, `${capture}-逃逸.png`) });
      }
      await page.waitForTimeout(28);
    }
  } finally {
    if (finger) await startTouch('touchEnd', []);
    else if (held) await page.keyboard.up(held);
    await cdp?.detach();
  }
  const sealed = await read(page);
  if (['pursing', 'closed'].includes(sealed.phase)) {
    await phase(page, 'closed', 60000);
    if (shots) await page.screenshot({ path: resolve(out, `${capture}-03-封圈.png`) });
    if (mode === 'keyboard') await page.keyboard.press('e');
    else if (mode === 'touch') await page.tap('#seine-action');
    else await page.click('#seine-action');
    if (shots) {
      await page.waitForFunction(() => last.phase === 'hauling' && last.progress > .35);
      await page.screenshot({ path: resolve(out, `${capture}-04-收网.png`) });
    }
  }
  await phase(page, 'result', 90000);
  if (shots) await page.screenshot({ path: resolve(out, `${capture}-05-结果.png`) });
  return read(page);
}

async function voyage({ name, width = 1440, height = 900, mode = 'keyboard', direction = 1, drift = 0, observe = 0, shots = true, survey = 'route', lag = 0, ground }) {
  const page = await open(width, height, mode === 'touch', survey, lag, null, ground);
  try {
    if (drift) await page.selectOption('#seine-drift', String(drift));
    if (observe) await page.waitForTimeout(observe);
    const result = await drive(page, mode, direction, shots, name);
    console.log(name, result.result, 'escapes', result.escapes.length, 'contacts', result.contacts, 'programs', result.programsBefore, result.programs);
    return result;
  } finally {
    const data = await page.evaluate(() => ({ samples, inputs, userAgent: navigator.userAgent, dpr: devicePixelRatio,
      viewport: [innerWidth, innerHeight], gl: (() => {
        const gl = document.querySelector('canvas').getContext('webgl2');
        const extension = gl.getExtension('WEBGL_debug_renderer_info');
        return extension && gl.getParameter(extension.UNMASKED_RENDERER_WEBGL);
      })() }));
    const metrics = summarize(data.samples);
    save(name, { ...data, metrics });
    const expectedQuality = tiers.find(([, w, h]) => width === w && height === h)?.[0];
    if (expectedQuality) assert.ok(data.samples.every(f => f.quality === expectedQuality));
    await page.close();
    returnEvidence.set(name, metrics);
    if (survey === 'pair' && name.endsWith('-geometry')) {
      const start = data.samples.findIndex(sample => sample.phase === 'deploying');
      const samples = data.samples.slice(start);
      replayEvidence.set(name, samples.map((sample,i) => ({
        boat: sample.boat, camera: sample.camera, fish: sample.fish, phase: sample.phase, time: sample.time,
        dt: i ? sample.time - samples[i-1].time : 1/60,
      })));
    }
  }
}

const returnEvidence = new Map();
const replayEvidence = new Map();
const quantile = (values, q) => values.length ? [...values].sort((a, b) => a - b)[Math.ceil(values.length * q) - 1] : null;
function summarize(samples) {
  const phases = [...new Set(samples.map(f => f.phase))];
  const first = samples.find(f => f.phase === 'deploying');
  const closed = samples.find(f => f.phase === 'pursing');
  const finish = samples.find(f => f.phase === 'result');
  const cpu = samples.filter(f => !f.paused && Number.isFinite(f.cpu)).map(f => f.cpu);
  const depth = (x,z) => -groundHeightAt(x,z,isMapA ? MAP_A.islands : ISLANDS);
  const paired = {};
  for (const name of phases) {
    const group = samples.filter(f => f.phase === name && f.baseline);
    if (!group.length) continue;
    paired[name] = Object.fromEntries(['main', 'underwater'].map(pass => [pass,
      Object.fromEntries(['calls', 'triangles'].map(metric => [metric, Math.max(...group.map(f => f.passes[pass][metric] - f.baseline[pass][metric]))]))]));
  }
  const startFrame = samples.some(f => f.replayIndex) ? samples.find(f => f.replayIndex > 0) : first;
  const fpsWindow = startFrame ? samples.filter(f => f.now >= startFrame.now && f.now <= startFrame.now + 10000) : [];
  const intervals = fpsWindow.slice(1).map((f,i) => f.now - fpsWindow[i].now);
  const fps = intervals.length ? 1000 * intervals.length / intervals.reduce((a,b) => a+b,0) : null;
  let maxTurn = 0, maxSpeed = 0, minHull = Infinity, minFish = Infinity, minNet = Infinity;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i-1], b = samples[i];
    if (working.has(a.phase) && working.has(b.phase) && b.time > a.time) {
      maxTurn = Math.max(maxTurn, Math.abs(b.boat.heading - a.boat.heading) / (b.time - a.time));
      maxSpeed = Math.max(maxSpeed, b.boat.speed);
    }
    minHull = Math.min(minHull, hullMinWaterDepth(b.boat.x,b.boat.z,b.boat.heading,depth));
    for (const [x,y,z] of b.fish ?? []) minFish = Math.min(minFish, depth(x,z) + y);
    const net = b.net;
    if (net?.length) {
      const closed = ['pursing','closed','hauling'].includes(b.phase);
      const drop = b.phase === 'deploying' ? .1 + .9*b.progress : b.phase === 'hauling' ? Math.sqrt(1-b.progress) : 1;
      const purse = b.phase === 'pursing' ? b.progress : Number(closed);
      const scale = b.phase === 'hauling' ? 1-b.progress : 1;
      const cx = net.reduce((n,p)=>n+p[0],0)/net.length, cz = net.reduce((n,p)=>n+p[1],0)/net.length;
      for (let i = 0; i < net.length - 1 + Number(closed); i++) {
        const p = net[i], q = net[(i+1)%net.length];
        const count = Math.max(1, Math.ceil(Math.hypot(p[0]-q[0],p[1]-q[1])/.15));
        for (let j = 0; j <= count; j++) {
          const x = p[0] + (q[0]-p[0])*j/count, z = p[1] + (q[1]-p[1])*j/count;
          const lowX = net[0][0] + (x-net[0][0] + (cx-x)*.92*purse)*scale;
          const lowZ = net[0][1] + (z-net[0][1] + (cz-z)*.92*purse)*scale;
          minNet = Math.min(minNet, depth(lowX,lowZ) - 2.2*drop);
        }
      }
    }
  }
  return {
    phases, captured: finish?.result, contacts: finish?.contacts, escapes: finish?.escapes, fits: samples.every(f => f.frame?.fits),
    deployToClose: first && closed ? closed.time - first.time : null,
    deployToCloseWall: first && closed ? (closed.now - first.now) / 1000 : null,
    closedLength: closed?.length, maxTurn, maxSpeed, minHull, minFish, minNet, paired, cpuSteps: cpu.length, ruleP95: quantile(cpu,.95),
    fps, intervalP95: quantile(intervals,.95), intervalP99: quantile(intervals,.99), maxInterval: quantile(intervals,1),
    longFrames: intervals.filter(v=>v>50).length, frames: intervals.length,
    programsBefore: samples[0]?.programsBefore, programs: [...new Set(samples.map(f=>f.programs))],
    resources: [...new Set(samples.map(f=>JSON.stringify(f.resources)))].map(JSON.parse),
  };
}

async function measureReplay(name, width, height, trace, hidden) {
  const warmupCount = Math.ceil((width <= 700 ? 30 : 60) * 5.2);
  const replay = [...Array(warmupCount).fill({ ...trace[0], phase: 'idle' }), ...trace];
  const page = await open(width, height, false, hidden ? 'replay-off' : 'replay-on', 0, replay);
  try {
    await page.waitForFunction(count => last.replayIndex > count, warmupCount);
    await page.waitForFunction(count => {
      const start = samples.find(f => f.replayIndex > count);
      return start && last.now >= start.now + 10000;
    }, warmupCount);
    const data = await page.evaluate(count => ({ samples: samples.filter(f => f.replayIndex > count),
      warmupMs: samples.find(f=>f.replayIndex > count).now - samples[0].now, dpr: devicePixelRatio }), warmupCount);
    const metrics = summarize(data.samples);
    assert.ok(data.warmupMs >= 5000, `${name} 预热不足`);
    assert.ok(metrics.frames > 0);
    returnEvidence.set(name, metrics);
    save(name, { ...data, metrics });
    console.log(name, metrics.fps.toFixed(2), 'FPS', metrics.intervalP95.toFixed(2), 'ms P95');
  } finally { await page.close(); }
}

async function checkEntry() {
  const page = await open(1440, 900, false, 'pair');
  const before = (await read(page)).resources;
  await page.keyboard.down('Shift');
  await page.keyboard.down('ArrowUp');
  await page.waitForFunction(() => last.boat.speed > 6.3);
  await page.keyboard.press('e');
  await page.waitForFunction(() => last.phase === 'preview');
  await page.keyboard.up('ArrowUp');
  await page.keyboard.up('Shift');
  await page.keyboard.press('e');
  await page.waitForFunction(() => last.phase === 'preview' && last.waiting && last.nodes === 0);
  await page.waitForFunction(() => last.phase === 'deploying');
  assert.ok((await read(page)).boat.speed <= 4.5);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => last.paused);
  const paused = await read(page);
  await page.waitForTimeout(250);
  const still = await read(page);
  assert.deepEqual([still.time, still.length, still.progress], [paused.time, paused.length, paused.progress]);
  await page.screenshot({ path: resolve(out, '暂停.png') });
  await page.keyboard.press('p');
  await page.waitForFunction(() => !last.paused);
  for (let i = 0; i < 10; i++) {
    await page.click('#seine-cancel');
    await phase(page, 'recovering');
    await phase(page, 'result');
    assert.equal((await read(page)).total, 0);
    await page.click('#seine-retry');
    await phase(page, 'idle');
    const idle = await read(page);
    assert.equal(idle.nodes, 0);
    assert.deepEqual(idle.resources, before);
    if (i < 9) {
      await page.keyboard.press('e');
      await phase(page, 'preview');
      await page.keyboard.press('e');
      await phase(page, 'deploying');
    }
  }
  const data = await page.evaluate(() => ({ samples, inputs }));
  save('entry-ten-retries', data);
  returnEvidence.set('entry-ten-retries', summarize(data.samples));
  await page.click('#seine-exit');
  await page.waitForSelector('#menu-classic-toggle', { state: 'visible' });
  await startClassicMode(page);
  await page.waitForSelector('#herd-toggle', { state: 'visible' });
  await page.close();
}

async function checkSuccessRetry() {
  const page = await open(1440, 900);
  try {
    const first = await drive(page, 'keyboard', 1, false, 'repeat');
    assert.equal(first.result.kind, 'success');
    await page.click('#seine-retry');
    await phase(page, 'idle');
    const idle = await read(page);
    assert.equal(idle.total, first.result.count);
    assert.equal(idle.nodes, 0);
    const second = await drive(page, 'keyboard', 1, false, 'repeat');
    assert.equal(second.result.kind, 'success');
    assert.equal(second.setId, first.setId + 1);
    assert.equal(second.total, first.result.count + second.result.count);
    save('success-retry', { first, second });
  } finally { await page.close(); }
}

try {
  browser = await chromium.launch({ executablePath, headless: process.env.SEINE_VISIBLE !== '1' });
  const index = readFileSync(resolve(dist, 'index.html'), 'utf8');
  const entry = index.match(/src="(\/assets\/[^"\s]+\.js)"/)?.[1];
  const commit = git('rev-parse', 'HEAD');
  const sourceDirty = Boolean(sourceStatus());
  const bundles = () => Object.fromEntries(readdirSync(resolve(dist, 'assets')).filter(name => /\.(js|css)$/.test(name)).map(name =>
    [name, createHash('sha256').update(readFileSync(resolve(dist, 'assets', name))).digest('hex')]));
  const manifest = bundles();
  if (isMapA) assert.equal(sourceDirty, false, '地图 A 证据要求固定已提交源码');
  save('environment', { mode, browser: browser.version(), headless: process.env.SEINE_VISIBLE !== '1', node: process.version,
    commit, sourceDirty, entry, bundles: manifest });
  if (mode === 'entry') { await checkEntry(); await checkSuccessRetry(); }
  else if (mode === 'routes') {
    for (const config of [
      { name: 'keyboard' }, { name: 'click', mode: 'click' }, { name: 'wrong-side', mode: 'click', direction: -1 },
      { name: 'portrait', width: 390, height: 844, mode: 'touch', drift: .4 },
      { name: 'landscape', width: 915, height: 412, mode: 'touch', drift: -.6, observe: 5000 },
      { name: 'narrow', width: 320, height: 568, mode: 'touch' },
    ]) await voyage(config);
  } else if (isMapA) {
    const filter = process.argv[3];
    const grounds = MAP_A.grounds.filter(ground => !filter || filter === ground.id);
    assert.ok(grounds.length, `未知渔场 ${filter}`);
    for (const ground of grounds) for (const side of [1, -1]) {
      const name = `${ground.id}-${side}`;
      const result = await voyage({ name, direction: side, shots: false, ground: { ...ground, side } });
      const summary = returnEvidence.get(name);
      assert.equal(result.result?.kind, 'success', name);
      assert.ok(result.result.count > 0 && result.total === result.result.count, name);
      assert.ok(summary.minHull >= .4 && summary.minFish >= .15 && summary.minNet >= 0, `${name} 净空不足`);
    }
    assert.equal(git('rev-parse', 'HEAD'), commit);
    assert.equal(sourceStatus(), '');
    assert.deepEqual(bundles(), manifest);
  } else if (mode === 'route') await voyage({ name: process.argv[3] ?? 'keyboard', mode: process.argv[3] ?? 'keyboard' });
  else if (mode === 'escape') await voyage({ name: 'west-current', drift: -.6, observe: 5000, survey: 'pair' });
  else if (mode === 'lag') {
    for (const lag of [{ rate: 10, spike: 0 }, { rate: 15, spike: 0 }, { rate: 60, spike: 100 }, { rate: 60, spike: 250 }]) {
      const result = await voyage({ name: `lag-${lag.rate}hz-${lag.spike}ms`, lag, shots: false });
      assert.equal(result.result.kind, 'success');
      assert.equal(result.total, result.result.count);
      assert.equal(result.setId, 1);
    }
  } else if (mode === 'perf') {
    for (const [tier, width, height] of tiers) {
      await voyage({ name: `${tier}-geometry`, width, height, survey: 'pair', shots: false });
      const trace = replayEvidence.get(`${tier}-geometry`);
      for (let r = 1; r <= 3; r++) {
        // 同画质逐轮交错基线与成品，避免固定采样顺序掩盖后台负载变化。
        for (const hidden of [r % 2 === 1, r % 2 === 0]) {
          await measureReplay(`${tier}-${r}-${hidden ? 'off' : 'on'}`, width, height, trace, hidden);
        }
      }
    }
  }
  else throw new Error(`未知模式：${mode}`);
  assert.deepEqual(errors, []);
  console.log(`${mode} 采集结束`);
} finally {
  save('summary', Object.fromEntries(returnEvidence));
  save('errors', errors);
  await browser?.close();
  await server.close();
}
