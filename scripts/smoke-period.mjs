// ECO-PERIOD-01 / P4：生产页自然跨四时段；不写存储、时钟、船鱼或 Three 对象。
// 调用方持有 browser/preview；本模块仅创建并关闭自己的 context。
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, relative, sep, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { groundHeightAt } from '../src/game/island-terrain.js';
import { createIslandOutline } from '../src/game/scene-art.js';
import { startClassicMode } from './smoke-classic-menu.mjs';

const TOTAL_MS = 1_200_000;
const OPEN_MS = 105_000;
const READ_MS = 20_000;
const PERIODS = [
  { id: 'day', label: '昼', start: 10, hour: 10, activity: 1, alert: 1 },
  { id: 'dusk', label: '昏', start: 145, hour: 16.75, activity: 1.25, alert: 1.2 },
  { id: 'night', label: '夜', start: 220, hour: 20.5, activity: .5, alert: .75 },
  { id: 'morning', label: '晨', start: 410, hour: 6, activity: 1.25, alert: 1.2 },
];
const SPECIES = ['silver', 'yellow', 'pink', 'indigo', 'silver', 'orange'];
const sleep = ms => new Promise(done => setTimeout(done, ms));
const errorInfo = error => ({ name: error?.name, message: error?.message ?? String(error), stack: error?.stack });
const saveJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n', 'utf8');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

async function bounded(ms, name, action) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(action),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${name} 超时（${Math.ceil(ms)}ms）`)), Math.max(1, ms)); }),
    ]);
  } finally { clearTimeout(timer); }
}

// 与旧生态观察器使用相同的只读堆定位思想；不导入或重写其私有实现。
async function instances(page, type) {
  const prototype = await page.evaluateHandle(async typeName => {
    const bundle = performance.getEntriesByType('resource').find(e => /\/assets\/three-.*\.js$/.test(e.name));
    if (!bundle) throw new Error('未找到生产 Three bundle');
    const exports = await import(bundle.name);
    const ctor = Object.values(exports).find(v => typeof v === 'function' && String(v).includes(`this.is${typeName}=`));
    if (!ctor) throw new Error(`未找到 ${typeName} 原型`);
    return ctor.prototype;
  }, type);
  try { return await page.queryObjects(prototype); }
  finally { await prototype.dispose(); }
}

async function createPeriodObserver(page) {
  const handles = [];
  const keep = handle => { handles.push(handle); return handle; };
  try {
    const scenes = keep(await instances(page, 'Scene'));
    assert.equal(await scenes.evaluate(list => list.filter(s => s.getObjectByName('ocean-water') && s.getObjectByName('player-motorboat')).length), 1, '生产 Scene 不唯一');
    const scene = keep(await scenes.evaluateHandle(list => list.find(s => s.getObjectByName('ocean-water') && s.getObjectByName('player-motorboat'))));
    const cameras = keep(await instances(page, 'OrthographicCamera'));
    const camera = keep(await cameras.evaluateHandle(list => {
      const matched = list.filter(c => c.right - c.left > 20 && Math.abs((c.right - c.left) / (c.top - c.bottom) - innerWidth / innerHeight) < 1e-3);
      if (matched.length !== 1) throw new Error(`主正交相机不唯一：${matched.length}`);
      return matched[0];
    }));
    const proto = keep(await page.evaluateHandle(() => Object.prototype));
    const all = keep(await page.queryObjects(proto));
    const fish = keep(await all.evaluateHandle(list => {
      const matched = list.filter(o => o && Array.isArray(o.units) && o.units.length && Array.isArray(o.instancers)
        && typeof o.getSchoolStatus === 'function' && typeof o.getEventAnchor === 'function' && o.uTime);
      if (matched.length !== 1) throw new Error(`鱼群系统不唯一：${matched.length}`);
      return matched[0];
    }));
    const context = keep(await all.evaluateHandle(list => {
      const matched = list.filter(o => o && o.clock && typeof o.clock.minuteOfDay === 'number' && Array.isArray(o.schools)
        && o.schools.length === 5 && o.boat && typeof o.mode === 'string' && 'observedSchoolId' in o && 'herdPhase' in o);
      if (matched.length !== 1) throw new Error(`生态上下文不唯一：${matched.length}`);
      return matched[0];
    }));
    const sampler = keep(await scene.evaluateHandle((world, fishSystem, eco, cam) => {
      const water = world.getObjectByName('ocean-water');
      const ring = world.getObjectByName('codex-observation-ring');
      // 临时向量是观察器自建对象，project 不改相机/生产对象。
      const point = cam.position.clone();
      const project = (x, y, z) => {
        point.set(x, y, z).project(cam);
        const rect = document.querySelector('#game-canvas').getBoundingClientRect();
        return { x: rect.x + (point.x + 1) * rect.width / 2, y: rect.y + (1 - point.y) * rect.height / 2,
          visible: Math.abs(point.x) <= 0.98 && Math.abs(point.y) <= 0.98 && Math.abs(point.z) <= 1 };
      };
      return () => {
        const b = water.material.uniforms.boatData.value;
        const units = fishSystem.units.map((f, index) => ({ index, schoolId: f.schoolId, x: f.x, y: f.y, z: f.z,
          vx: f.vx, vz: f.vz, state: f.state, screen: project(f.x, f.y, f.z) }));
        const hud = {};
        for (const id of ['eco-clock', 'eco-event-status', 'toast', 'pause-panel', 'trail-hud', 'challenge-hud', 'main-menu']) {
          const el = document.getElementById(id);
          hud[id] = { text: el?.textContent ?? '', hidden: el?.hidden ?? true };
        }
        return {
          simTime: water.material.uniforms.time.value,
          clock: { dayIndex: eco.clock.dayIndex, minuteOfDay: eco.clock.minuteOfDay, timeOfDay: eco.clock.timeOfDay },
          mode: eco.mode, herdPhase: eco.herdPhase, herdTargetSchoolId: eco.herdTargetSchoolId,
          boat: [b.x, b.y, b.z, b.w], camera: { position: cam.position.toArray(), quaternion: cam.quaternion.toArray(),
            left: cam.left, right: cam.right, top: cam.top, bottom: cam.bottom, zoom: cam.zoom },
          eventAnchor: fishSystem.getEventAnchor(), schools: fishSystem.getSchoolStatus(), units, hud,
          // getter 若由 B2 正式实现提供则留输入值；缺省不影响轨迹取证，也不依赖 DEV 接口。
          ecoRules: typeof fishSystem.getEcoRules === 'function' ? fishSystem.getEcoRules() : null,
          ring: { visible: ring.visible, progress: ring.material.uniforms.uProgress.value, x: ring.position.x, z: ring.position.z },
          codexRaw: localStorage.getItem('haidao.codex.v1'), ecologyRaw: localStorage.getItem('haidao.ecology.v1'),
          productionDebugAbsent: !('__pirateGame' in window),
          visibility: document.visibilityState,
        };
      };
    }, fish, context, camera));
    return {
      sample: () => sampler.evaluate(fn => fn()),
      project: (x, z) => camera.evaluate((cam, x, z) => {
        const vector = cam.position.clone().set(x, 0, z).project(cam);
        const canvas = document.querySelector('#game-canvas');
        const rect = canvas.getBoundingClientRect();
        const sx = rect.x + (vector.x + 1) * rect.width / 2;
        const sy = rect.y + (1 - vector.y) * rect.height / 2;
        return { x: sx, y: sy, hitCanvas: document.elementFromPoint(sx, sy) === canvas };
      }, x, z),
      dispose: () => Promise.allSettled(handles.map(h => h.dispose())),
    };
  } catch (error) {
    await Promise.allSettled(handles.map(h => h.dispose()));
    throw error;
  }
}

function periodAt(hour) {
  if (hour >= 5.5 && hour < 9.5) return 'morning';
  if (hour >= 9.5 && hour < 16.5) return 'day';
  if (hour >= 16.5 && hour < 19.5) return 'dusk';
  return 'night';
}

function pollution(sample, schoolId) {
  const reasons = [];
  const units = sample.units.filter(u => u.schoolId === schoolId);
  if (sample.eventAnchor?.schoolId === schoolId) reasons.push('event-target');
  if (sample.herdPhase !== 'idle' && sample.herdTargetSchoolId === schoolId) reasons.push('herd-owned');
  if (units.some(u => u.state !== 'school')) reasons.push('non-school-state');
  if (units.some(u => !u.screen.visible)) reasons.push('outside-camera');
  if (sample.visibility !== 'visible') reasons.push('document-hidden');
  if (Math.abs(sample.boat[3]) > 0.01) reasons.push('boat-moving');
  if (sample.mode !== 'freeRoam' || !sample.hud['pause-panel'].hidden) reasons.push('not-running-free');
  return reasons;
}

function discovered(sample) {
  if (sample.codexRaw === null) return [];
  const parsed = JSON.parse(sample.codexRaw);
  assert.ok(Array.isArray(parsed.discovered), '图鉴载荷契约错误');
  return parsed.discovered;
}

// 独立只读海图只为输出真实鼠标目的地；无页面状态注入。
const ISLANDS = [
  { x: -22, z: 17, radius: 16, type: 'port' }, { x: 18, z: 17, radius: 12, type: 'coral' },
  { x: 21, z: -19, radius: 14, type: 'rock' }, { x: -56, z: 14, radius: 12, type: 'sand' },
];
function segmentDistance(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(px - ax - t * dx, pz - az - t * dz);
}
function createNavigation() {
  const outlines = ISLANDS.map((island, i) => createIslandOutline(island.radius * 0.96, i + 3, 48, island.type));
  const clear = (x, z) => {
    if (Math.abs(x) > 85 || Math.abs(z) > 65) return false;
    for (let k = 0; k < 8; k++) {
      const a = k * Math.PI / 4;
      if (-groundHeightAt(x + Math.cos(a) * 1.6, z + Math.sin(a) * 1.6, ISLANDS) < 0.65) return false;
    }
    for (let i = 0; i < ISLANDS.length; i++) {
      const island = ISLANDS[i], dx = x - island.x, dz = z - island.z;
      const angle = ((Math.atan2(dz, dx) + 2 * Math.PI) % (2 * Math.PI)) / (2 * Math.PI) * outlines[i].length;
      const lo = Math.floor(angle), hi = (lo + 1) % outlines[i].length, f = angle - lo;
      const radius = Math.hypot(outlines[i][lo].x, outlines[i][lo].z) * (1 - f) + Math.hypot(outlines[i][hi].x, outlines[i][hi].z) * f;
      if (Math.hypot(dx, dz) < radius + 2.8) return false;
    }
    if (segmentDistance(x, z, -12.71, 17.1, -4.49, 17.1) < 2.6) return false;
    return ![-4, -1.5, 1, 3.5].some((bx, i) => Math.hypot(x - bx, z - (i === 0 || i === 3 ? 10.5 : 10.2)) < 2.2);
  };
  const segment = (a, b, units = [], fishMargin = 0) => {
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    for (let i = 0; i <= Math.ceil(length * 2); i++) {
      const t = i / Math.max(1, Math.ceil(length * 2));
      if (!clear(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t)) return false;
    }
    return units.every(u => segmentDistance(u.x, u.z, a.x, a.z, b.x, b.z) >= fishMargin);
  };
  const nodes = [];
  const byKey = new Map();
  for (let z = -64; z <= 64; z += 2) for (let x = -84; x <= 84; x += 2) {
    if (clear(x, z)) { const node = { x, z, index: nodes.length }; nodes.push(node); byKey.set(`${x},${z}`, node); }
  }
  const route = (start, goal, units = [], margin = 0) => {
    if (!clear(goal.x, goal.z)) return null;
    if (segment(start, goal, units, margin)) return [goal];
    const closest = p => [...nodes].sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z))
      .find(n => Math.hypot(n.x - p.x, n.z - p.z) < 6 && segment(p, n, units, margin));
    const first = closest(start), last = closest(goal);
    if (!first || !last) return null;
    const queue = [first], previous = new Map([[first.index, null]]);
    for (let index = 0; index < queue.length && !previous.has(last.index); index++) {
      const node = queue[index];
      for (const [dx, dz] of [[2, 0], [-2, 0], [0, 2], [0, -2], [2, 2], [2, -2], [-2, 2], [-2, -2]]) {
        const next = byKey.get(`${node.x + dx},${node.z + dz}`);
        if (next && !previous.has(next.index) && segment(node, next, units, margin)) {
          previous.set(next.index, node); queue.push(next);
        }
      }
    }
    if (!previous.has(last.index)) return null;
    const reversed = [goal];
    for (let node = last; node; node = previous.get(node.index)) reversed.push(node);
    reversed.reverse();
    const smooth = [];
    let from = start, at = 0;
    while (at < reversed.length) {
      let end = reversed.length - 1;
      while (end > at && !segment(from, reversed[end], units, margin)) end--;
      smooth.push({ x: reversed[end].x, z: reversed[end].z }); from = reversed[end]; at = end + 1;
    }
    return smooth;
  };
  return { clear, segment, route };
}

function writeBlindReplay(path, windows, schoolId) {
  // 真实坐标，同一固定投影、同色/同尺寸；不含 HUD/时间/时段/速度答案。
  // 非同初态采样不冒充 P-E 的同初态六组比较，映射仅在独立 manifest 中。
  const data = windows.map((win, index) => ({ id: `片段 ${index + 1}`, frames: win.samples.map(s => ({
    t: s.simTime - win.samples[0].simTime,
    fish: s.units.filter(u => u.schoolId === schoolId).map(u => [u.screen.x, u.screen.y]),
  })) }));
  writeFileSync(path, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>真实轨迹盲看</title>
<style>body{background:#e9eeee;color:#172e35;font:18px system-ui;margin:24px}canvas{display:block;width:min(100%,1280px);background:#dce5e5;border:1px solid #60787c}button,select{font:inherit;margin:12px;padding:8px}</style>
<p>真实轨迹等色回放。选择片段后点播放；各片段保留实际位移与相同固定投影。</p><select id="clip"></select><button id="play">播放</button><canvas width="1280" height="800"></canvas>
<script>const clips=${JSON.stringify(data).replaceAll('<', '\\u003c')};const c=document.querySelector('canvas'),ctx=c.getContext('2d'),select=document.querySelector('select');clips.forEach((v,i)=>select.add(new Option(v.id,i)));let token=0;function draw(frame){ctx.clearRect(0,0,c.width,c.height);ctx.fillStyle='#173e49';for(const [x,y]of frame.fish){ctx.beginPath();ctx.arc(x,y,5,0,Math.PI*2);ctx.fill()}}function reset(){token++;draw(clips[select.value].frames[0])}select.onchange=reset;document.querySelector('button').onclick=()=>{const mine=++token,frames=clips[select.value].frames,start=performance.now();function tick(now){if(mine!==token)return;const elapsed=(now-start)/1000;let i=0;while(i+1<frames.length&&frames[i+1].t<=elapsed)i++;draw(frames[i]);if(i+1<frames.length)requestAnimationFrame(tick)}requestAnimationFrame(tick)};reset();</script></html>`, 'utf8');
}

/** 在 runEcologySmoke 后调用；成功返回取证摘要，任何失败抛错；不关闭调用方 browser/server。 */
export async function runPeriodSmoke({ browser, url, watch, build = null, commit = null,
  outDir = process.env.PERIOD_SMOKE_OUT_DIR || resolve('.draft/ECO-PERIOD-01', new Date().toISOString().replace(/[:.]/g, '-')) } = {}) {
  assert.ok(browser && typeof browser.createBrowserContext === 'function', '必须传入已启动 browser');
  assert.equal(typeof watch, 'function', '必须传入 watch(page, scope)');
  assert.ok(new URL(url).protocol.startsWith('http'), '必须传入 production preview URL');
  const root = resolve(outDir);
  // 截图、日志和轨迹只允许留在项目草稿；防止误交付临时 Chrome/个人目录。
  const draftRelative = relative(resolve('.draft'), root);
  assert.ok(draftRelative && !isAbsolute(draftRelative) && !draftRelative.startsWith(`..${sep}`) && draftRelative !== '..', 'outDir 必须是当前项目 .draft 下的子目录');
  mkdirSync(root, { recursive: true });
  const report = { taskId: 'ECO-PERIOD-01', startedAt: new Date().toISOString(), commit, build,
    browserVersion: null, url, outDir: root,
    limits: { totalMs: TOTAL_MS, openMs: OPEN_MS, readMs: READ_MS },
    method: 'production; isolated context; natural 1x; read-only CDP; trusted mouse/keyboard',
    windows: [], approaches: [], timeline: [], inputs: [], errors: [],
    humanPlaytest: 'NOT MEASURED / 待负责人试玩；本次自然轨迹不是同初态六组 A/B',
    cleanup: {}, pass: false };
  const started = performance.now(), totalEnd = started + TOTAL_MS;
  let stage = { name: 'open-page', end: Math.min(totalEnd, started + OPEN_MS) };
  let context, page, observer, lastSample, primaryError, terminal = false, inputLog, lastAdvanceAt = performance.now();
  let totalTimer;
  let pendingCreation = null;
  const lateCleanupErrors = [];
  const check = () => {
    if (terminal) throw primaryError ?? new Error('场景已结束');
    if (performance.now() >= Math.min(totalEnd, stage.end)) {
      const error = new Error(`P4 ${stage.name} 单调墙钟截止`);
      error.periodCategory = lastSample && performance.now() - lastSample.receivedAt > READ_MS ? 'page-sampling-failure' : 'target-timeout';
      throw error;
    }
  };
  const call = async (name, action) => {
    check();
    const value = await bounded(Math.min(READ_MS, totalEnd - performance.now(), stage.end - performance.now()), name, action);
    check(); return value;
  };
  // 创建超时不等于底层请求取消；迟到资源仍登记所有权并自行关闭。
  const createOwned = (name, create, receive) => call(name, () => {
    const operation = (async () => {
      try {
        const resource = await create();
        receive(resource);
        if (terminal) {
          try { await bounded(10_000, `关闭迟到资源：${name}`, () => resource.close()); }
          catch (error) { lateCleanupErrors.push(errorInfo(error)); }
          check();
        }
        return resource;
      } finally {
        pendingCreation = null;
        if (report.finishedAt) {
          report.cleanup.creationPending = false;
          report.cleanup.absentFromBrowser = context ? !browser.browserContexts().includes(context) : true;
          report.cleanup.pageClosed = page ? page.isClosed() : true;
          report.cleanup.lateErrors = lateCleanupErrors;
          saveJson(resolve(root, 'period-evidence.json'), report);
        }
      }
    })();
    pendingCreation = operation;
    return operation;
  });
  const step = (name, ms) => { check(); stage = { name, end: Math.min(totalEnd, performance.now() + ms) }; console.log(`[ECO-PERIOD-01] ${name}`); };
  const sample = async (record = true) => {
    const value = await call('读取生产轨迹', () => observer.sample());
    assert.ok(Number.isFinite(value.simTime) && Number.isFinite(value.clock?.timeOfDay), '生产时钟无效');
    assert.equal(value.productionDebugAbsent, true, '生产调试接口暴露');
    assert.ok(Math.abs(value.clock.dayIndex * 1440 + value.clock.minuteOfDay - 570 - value.simTime * 3) <= 0.151,
      '自由巡航应从09:30按1×自然推进，时钟与模拟经过时间不一致');
    value.receivedAt = performance.now();
    if (lastSample && value.simTime < lastSample.simTime - 1e-8) throw new Error('自然航行模拟时间倒退');
    if (!lastSample || value.simTime > lastSample.simTime + 1e-8) lastAdvanceAt = value.receivedAt;
    if (value.receivedAt - lastAdvanceAt > 15_000) {
      const error = new Error('P4 连续15秒成功读取但模拟未推进');
      error.periodCategory = 'simulation-stalled'; throw error;
    }
    lastSample = value;
    if (record) report.timeline.push(value);
    return value;
  };
  const press = async (key, reason) => {
    report.inputs.push({ atMs: performance.now() - started, simTime: lastSample?.simTime, action: 'keyboard.press', key, reason });
    await call(`按键 ${key}`, () => page.keyboard.press(key));
  };
  const clickWorld = async (point, reason) => {
    // 路径平滑后的远航点可能出屏；沿同一直线先点击20格内的真实水面，不改相机。
    const from = { x: lastSample.boat[0], z: lastSample.boat[1] };
    const distance = Math.hypot(point.x - from.x, point.z - from.z);
    const fraction = Math.min(1, 20 / Math.max(distance, 0.001));
    const localPoint = { x: from.x + (point.x - from.x) * fraction, z: from.z + (point.z - from.z) * fraction };
    const p = await call('投影航点', () => observer.project(localPoint.x, localPoint.z));
    report.inputs.push({ atMs: performance.now() - started, simTime: lastSample?.simTime, action: 'mouse.click', point: localPoint, routeGoal: point, projection: p, reason });
    if (!p.hitCanvas) return false;
    await call('点击水面', () => page.mouse.click(p.x, p.y));
    return true;
  };
  const shot = name => call('截图', () => page.screenshot({ path: resolve(root, `${name}.png`) }));
  const waitSim = async target => {
    const current = lastSample ?? await sample();
    step(`natural-wait-${target.toFixed(2)}`, 2 * Math.max(0, target - current.simTime) * 1000 + 60_000);
    while (lastSample.simTime < target) { await sleep(250); await sample(); }
  };
  const work = async () => {
    report.browserVersion = await call('读取Chrome版本', () => browser.version());
    await createOwned('创建隔离上下文', () => browser.createBrowserContext(), value => { context = value; });
    await createOwned('创建新页面', () => context.newPage(), value => { page = value; });
    watch(page, 'eco-period');
    page.on('pageerror', error => report.errors.push(errorInfo(error)));
    page.on('console', entry => { if (entry.type() === 'error') report.errors.push({ message: entry.text() }); });
    page.on('response', response => { if (response.status() >= 400) report.errors.push({ message: `${response.status()} ${response.url()}` }); });
    await call('设置视口', () => page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false }));
    await call('打开生产页面', () => page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 }));
    await bounded(Math.min(65_000, stage.end - performance.now()), '生产页面就绪', async () => {
      await page.waitForSelector('#loading', { hidden: true, timeout: 45_000 });
      await page.waitForSelector('#menu-classic-toggle', { visible: true, timeout: 15_000 });
    });
    check();
    assert.equal(await call('核对生产入口', () => page.evaluate(() => !('__pirateGame' in window) && /\/assets\/index-.*\.js$/.test(document.querySelector('script[type=module]')?.src ?? ''))), true, '必须为无调试接口的 production 构建');
    // 只读被动监听器，记录真实输入可信标记；不挂 window，不阻止任何事件。
    inputLog = await call('建立输入旁听', () => page.evaluateHandle(() => {
      const entries = [];
      for (const type of ['pointerdown', 'keydown', 'keyup']) document.addEventListener(type, e => {
        entries.push({ type, code: e.code ?? null, x: e.clientX ?? null, y: e.clientY ?? null, trusted: e.isTrusted, at: performance.now() });
      }, { capture: true, passive: true });
      return entries;
    }));
    await call('开始自由巡航', () => startClassicMode(page));
    await call('自由巡航 HUD', () => page.waitForSelector('#pause-button', { visible: true, timeout: 15_000 }));
    // 真实 Tab 离开菜单按钮焦点，避免 Space 被按钮的原生激活语义截获。
    await press('Tab', '离开菜单开始按钮焦点');
    step('prepare-readonly-observer', 65_000);
    observer = await call('建立只读观察器', () => createPeriodObserver(page));
    const initial = await sample();
    report.initial = initial;
    assert.equal(initial.mode, 'freeRoam');
    assert.ok(initial.simTime < 10, `建立观察器过慢，错过首个推荐起点：${initial.simTime}`);
    const fixedBoat = initial.boat, fixedCamera = initial.camera;
    let common = [0, 1, 2, 3, 4, 5];
    const accepted = new Map();
    // 第一日依推荐起点，受干扰片段保留；相同群四窗无法成立时在次日同起点补样。
    for (let day = 0; accepted.size < 4; day++) {
      for (const period of PERIODS) {
        if (accepted.has(period.id)) continue;
        const target = period.start + day * 480;
        if (lastSample.simTime > target + 1) continue;
        await waitSim(target);
        step(`capture-${period.id}-day-${day}`, 80_000);
        const win = { periodId: period.id, intendedStart: target, naturalDay: day, samples: [], pollution: {}, accepted: false };
        report.windows.push(win);
        const first = await sample();
        win.samples.push(first);
        await shot(`${report.windows.length}-${period.id}-start`);
        while (lastSample.simTime - first.simTime < 10) {
          await sleep(100);
          win.samples.push(await sample());
        }
        for (const s of win.samples) {
          assert.equal(periodAt(s.clock.timeOfDay), period.id, '10 秒窗跨越时段边界');
          assert.ok(s.clock.timeOfDay >= period.hour - 0.05 || day > 0, '时钟未自然到达推荐窗口');
          assert.deepEqual(s.boat, fixedBoat, '四时段固定泊位发生变化');
          assert.deepEqual(s.camera, fixedCamera, '四时段相机发生变化');
          // 读取的是游戏 clock；不以墙钟或 HUD 四舍五入文字反推阶段。
          assert.ok(!s.hud['eco-clock'].hidden && s.hud['eco-clock'].text.endsWith(` · ${period.label}`), 'HUD 时间或时段标签不符');
          if (s.ecoRules) assert.deepEqual(s.ecoRules, { activity: period.activity, alert: period.alert, neutralSchoolId: null }, '正式鱼群系统未收到当前时段规则');
        }
        for (let id = 0; id < 6; id++) win.pollution[id] = [...new Set(win.samples.flatMap(s => pollution(s, id)))];
        const clean = common.filter(id => !win.pollution[id].length);
        win.cleanSchoolIds = [0, 1, 2, 3, 4, 5].filter(id => !win.pollution[id].length);
        if (clean.length) { common = clean; accepted.set(period.id, win); win.accepted = true; }
        else win.reason = '没有与既有合格窗口共有的无污染可见群；保留并下一日补样';
        await shot(`${report.windows.length}-${period.id}-end`);
        saveJson(resolve(root, 'period-progress.json'), report);
      }
      if (accepted.size < 4) console.log(`[ECO-PERIOD-01] 保留受干扰窗口，下一游戏日补样；已完成 ${accepted.size}/4`);
    }
    const selected = common.find(id => id === 3) ?? common[0];
    report.selectedSchoolId = selected;
    report.commonCleanSchoolIds = common;
    const selectedWindows = [...accepted.values()];
    const shuffled = [...selectedWindows].sort((a, b) => sha(`${a.periodId}:${report.startedAt}`).localeCompare(sha(`${b.periodId}:${report.startedAt}`)));
    writeBlindReplay(resolve(root, 'blind-replay.html'), shuffled, selected);
    report.blindMapping = shuffled.map((win, index) => ({ clip: index + 1, periodId: win.periodId, schoolId: selected, simTime: win.samples[0].simTime }));
    report.movement = selectedWindows.map(win => {
      const first = win.samples[0], last = win.samples.at(-1);
      let distance = 0;
      for (let i = 1; i < win.samples.length; i++) {
        const previous = win.samples[i - 1].units;
        for (const fish of win.samples[i].units.filter(u => u.schoolId === selected)) {
          const old = previous.find(u => u.index === fish.index);
          distance += Math.hypot(fish.x - old.x, fish.z - old.z);
        }
      }
      return { periodId: win.periodId, samples: win.samples.length, durationSim: last.simTime - first.simTime,
        sampledHorizontalDistancePerFishPerSec: distance / first.units.filter(u => u.schoolId === selected).length / (last.simTime - first.simTime),
        note: '约10Hz只读折线，非逐物理帧速度门，不代替P-B固定种子对照' };
    });

    step('approach-observe', 210_000);
    const nav = createNavigation();
    const approach = { type: 'quiet-observation', samples: [], actionsStart: report.inputs.length, targetSchoolId: null, ringSeen: false };
    report.approaches.push(approach);
    const beforeDiscoveries = new Set(discovered(lastSample));
    let lastPlan = -Infinity, path = [], pathIndex = 0, lastClick = -Infinity, found = false;
    while (!found) {
      const s = await sample(); approach.samples.push(s);
      const boat = { x: s.boat[0], z: s.boat[1] };
      if (approach.targetSchoolId !== null && discovered(s).includes(SPECIES[approach.targetSchoolId])) {
        assert.ok(approach.ringSeen, '新增发现未捕获真实观察环');
        found = true; approach.completed = s; break;
      }
      const target = s.schools.find(school => school.id === approach.targetSchoolId);
      if (target && s.ring.visible && Math.hypot(s.ring.x - target.x, s.ring.z - target.z) < 0.1) {
        approach.ringSeen = true;
        await press('Space', '观察环出现，清除自动航行并松油');
        await sleep(100); continue;
      }
      if (s.simTime - lastPlan > 2.5) {
        const candidates = [];
        for (const school of s.schools) {
          if (beforeDiscoveries.has(SPECIES[school.id]) || (s.eventAnchor && s.eventAnchor.schoolId !== school.id) || school.alert || school.flee) continue;
          for (let k = 0; k < 32; k++) {
            const angle = k * Math.PI / 16;
            const goal = { x: school.x + Math.cos(angle) * 9.1, z: school.z + Math.sin(angle) * 9.1 };
            const fish = s.units.filter(u => u.schoolId === school.id);
            if (!nav.clear(goal.x, goal.z) || fish.some(u => Math.hypot(goal.x - u.x, goal.z - u.z) < 6.1)) continue;
            candidates.push({ school, goal, distance: Math.hypot(goal.x - boat.x, goal.z - boat.z) });
          }
        }
        candidates.sort((a, b) => a.distance - b.distance);
        let best;
        for (const candidate of candidates.slice(0, 12)) {
          // 已发现的近泊群可能贴船；不能要求其当前位置瞬间移出路径。
          // 规划只避让本次待观察群，其余群如受惊会完整记录在实航样本里。
          const route = nav.route(boat, candidate.goal, s.units.filter(u => u.schoolId === candidate.school.id), 5.9);
          if (route) { best = { ...candidate, route }; break; }
        }
        if (best) { approach.targetSchoolId = best.school.id; path = best.route; pathIndex = 0; lastPlan = s.simTime; }
      }
      while (pathIndex < path.length - 1 && Math.hypot(boat.x - path[pathIndex].x, boat.z - path[pathIndex].z) < 2.5) pathIndex++;
      const goal = path[pathIndex];
      if (goal && s.simTime - lastClick > 0.7) {
        if (Math.hypot(boat.x - goal.x, boat.z - goal.z) < 0.7) await press('Space', '静泊等待观察');
        else await clickWorld(goal, '第一次真实接近：沿可航路径靠近未发现鱼群');
        lastClick = s.simTime;
      }
      await sleep(100);
    }
    await press('Space', '首次观察完成，结束自动航行');
    await shot('approach-1-observed');
    approach.actionsEnd = report.inputs.length;

    step('approach-disrupt-retreat', 150_000);
    const reaction = { type: 'close-approach-and-retreat', targetSchoolId: approach.targetSchoolId, samples: [] };
    report.approaches.push(reaction);
    let startled = null, lastPointAt = -Infinity;
    while (!startled) {
      const s = await sample(); reaction.samples.push(s);
      const target = s.schools.find(school => school.id === reaction.targetSchoolId);
      if (target.alert + target.flee > 0) { startled = s; break; }
      if (s.simTime - lastPointAt > 0.6) {
        await clickWorld({ x: target.x, z: target.z }, '第二次真实接近：驶向同群群心验证受惊');
        lastPointAt = s.simTime;
      }
      await sleep(100);
    }
    reaction.startled = startled;
    await press('Space', '捕获警觉或惊散，停止追赶');
    await shot('approach-2-startled');
    const target = startled.schools.find(school => school.id === reaction.targetSchoolId);
    const boat = { x: startled.boat[0], z: startled.boat[1] };
    const awayAngle = Math.atan2(boat.z - target.z, boat.x - target.x);
    let retreatPath;
    for (const offset of [0, 0.5, -0.5, 1, -1, 1.5, -1.5]) {
      const goal = { x: target.x + Math.cos(awayAngle + offset) * 22, z: target.z + Math.sin(awayAngle + offset) * 22 };
      const route = nav.route(boat, goal);
      if (route) { retreatPath = route; break; }
    }
    assert.ok(retreatPath, '无法找到真实可航撤离路径');
    let waypoint = 0, quietSince = null;
    lastPointAt = -Infinity;
    while (true) {
      const s = await sample(); reaction.samples.push(s);
      const school = s.schools.find(item => item.id === reaction.targetSchoolId);
      const distance = Math.hypot(s.boat[0] - school.x, s.boat[1] - school.z);
      const fullyQuiet = s.units.filter(u => u.schoolId === school.id).every(u => u.state === 'school');
      if (distance > 16 && Math.abs(s.boat[3]) < 0.05 && fullyQuiet) quietSince ??= s.simTime;
      else quietSince = null;
      if (quietSince !== null && s.simTime - quietSince >= 2.5) { reaction.recovered = s; break; }
      while (waypoint < retreatPath.length - 1 && Math.hypot(s.boat[0] - retreatPath[waypoint].x, s.boat[1] - retreatPath[waypoint].z) < 2.5) waypoint++;
      if (distance > 19) await press('Space', '撤离至安全外沿，静待鱼群重组');
      else if (s.simTime - lastPointAt > 0.8) {
        await clickWorld(retreatPath[waypoint], '真实水面点击撤离'); lastPointAt = s.simTime;
      }
      await sleep(150);
    }
    await shot('approach-2-recovered');
    report.trustedInputs = await call('读取输入旁听', () => inputLog.evaluate(entries => entries));
    assert.ok(report.trustedInputs.some(e => e.type === 'pointerdown' && e.trusted), '缺真实水面点击证据');
    assert.ok(report.trustedInputs.some(e => e.type === 'keydown' && e.trusted), '缺真实键盘证据');
    assert.ok(report.trustedInputs.every(e => e.trusted), '出现合成 DOM 输入');
    assert.equal(report.errors.length, 0, '生产页有错误，详见报告');
    report.pass = true;
  };
  let task;
  try {
    const totalStop = new Promise((_, reject) => { totalTimer = setTimeout(() => reject(new Error('P4 总墙钟达到1200秒')), TOTAL_MS); });
    task = work();
    await Promise.race([task, totalStop]);
  } catch (error) {
    primaryError = error; terminal = true; report.pass = false;
    report.failure = { stage: stage.name, error: errorInfo(error), lastSample, inputs: report.inputs,
      atMs: performance.now() - started, category: error.periodCategory ?? 'script-or-contract-failure' };
    saveJson(resolve(root, 'period-failure.json'), report.failure);
    try {
      if (inputLog && page && !page.isClosed()) {
        report.trustedInputs = await bounded(3_000, '失败输入取证', () => inputLog.evaluate(entries => entries));
      }
      if (page && !page.isClosed()) {
        await bounded(5_000, '失败现场截图', () => page.screenshot({ path: resolve(root, 'failure.png') }));
        report.failure.screenshot = 'failure.png';
      }
    } catch (captureError) { report.failure.screenshotError = errorInfo(captureError); }
  } finally {
    clearTimeout(totalTimer);
    terminal = true;
    const cleanupErrors = [];
    try { if (context) await bounded(10_000, '关闭自有 context', () => context.close()); }
    catch (error) { cleanupErrors.push(errorInfo(error)); }
    try { if (task) await bounded(10_000, '等待场景停止', () => Promise.allSettled([task])); }
    catch (error) { cleanupErrors.push(errorInfo(error)); }
    try { if (pendingCreation) await bounded(10_000, '等待创建请求结束', () => Promise.allSettled([pendingCreation])); }
    catch (error) { cleanupErrors.push(errorInfo(error)); }
    // 若 createBrowserContext 在总截止后才返回，仍再次关闭自己拿到的 context。
    try { if (context && browser.browserContexts().includes(context)) await bounded(10_000, '补关迟到 context', () => context.close()); }
    catch (error) { cleanupErrors.push(errorInfo(error)); }
    report.cleanup = { contextId: context?.id ?? null, creationPending: Boolean(pendingCreation),
      absentFromBrowser: context ? !browser.browserContexts().includes(context) : !pendingCreation,
      pageClosed: page ? page.isClosed() : true, errors: cleanupErrors, lateErrors: lateCleanupErrors, ownerBrowserClosed: false };
    if (pendingCreation || !report.cleanup.absentFromBrowser || !report.cleanup.pageClosed || cleanupErrors.length || lateCleanupErrors.length) {
      report.pass = false; primaryError ??= new Error('P4 自有 context 清理未验证');
    }
    // 页面关闭已释放观察器与被动监听闭包；不再向关闭目标发送 dispose 请求。
    report.finishedAt = new Date().toISOString(); report.elapsedMs = performance.now() - started;
    if (primaryError) report.error = errorInfo(primaryError);
    if (report.failure) saveJson(resolve(root, 'period-failure.json'), { ...report.failure, cleanup: report.cleanup, trustedInputs: report.trustedInputs ?? [] });
    saveJson(resolve(root, 'period-evidence.json'), report);
    const trajectory = report.windows.map(w => ({ ...w, samples: w.samples.map(s => ({ simTime: s.simTime, clock: s.clock, boat: s.boat,
      camera: s.camera, eventAnchor: s.eventAnchor, schools: s.schools, units: s.units, hud: s.hud, mode: s.mode, herdPhase: s.herdPhase })) }));
    saveJson(resolve(root, 'period-trajectories.json'), trajectory);
  }
  if (primaryError) throw primaryError;
  console.log(`[ECO-PERIOD-01] PASS ${root}；真人试玩 NOT MEASURED`);
  return { pass: true, outDir: root, selectedSchoolId: report.selectedSchoolId, windows: report.windows.map(w => ({
    periodId: w.periodId, accepted: w.accepted, samples: w.samples.length, cleanSchoolIds: w.cleanSchoolIds })),
    approaches: report.approaches.map(a => ({ type: a.type, targetSchoolId: a.targetSchoolId })),
    humanPlaytest: report.humanPlaytest, cleanup: report.cleanup };
}
