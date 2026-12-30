// B1-5 / ECO-SMOKE-01：生产构建生态事件实航冒烟。
// 铁律：
// - 只测 Vite production preview 页面，桌面 Chrome 1280×800 DPR1，非触控。
// - 每个场景独立 browser.createBrowserContext()（localStorage 天然隔离）；绝不写 localStorage、
//   绝不注入 rAF 时间偏移、绝不挂 window 调试接口、绝不修改任何游戏状态或 Three 对象。
// - 只读观测仅用 CDP queryObjects + 纯属性读取 + 生产自身的纯快照 getter；输入只用 Puppeteer 真实键盘/鼠标事件。
// - 失败时先把已采集证据与失败现场落盘到 .draft/ECO-SMOKE-01/，再原样抛出，绝不吞错报 PASS。
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { cpus, platform, release, totalmem, version as osVersion } from 'node:os';
import { getQualityProfile } from '../src/game/quality.js';
import { isNavigableWaterAt } from '../src/game/controls.js';
import { createIslandOutline } from '../src/game/scene-art.js';
import { groundHeightAt } from '../src/game/island-terrain.js';
import { canHoldObservation, chooseSafeEscape, shortlistApproachPoints } from './ecology-drive-policy.mjs';
import { startVoyageActivity } from './smoke-voyage-activities.mjs';
import { startClassicMode } from './smoke-classic-menu.mjs';

const require = createRequire(import.meta.url);

// 独立硬编码期望（不 import speciesForSchool / GULL_ROUTES 等被测常量自证）。
const SPECIES_BY_SCHOOL = Object.freeze({ 1: 'yellow', 2: 'pink', 3: 'indigo', 4: 'silver', 5: 'orange' });
const GULL_ROUTE_PARAMS = Object.freeze([
  Object.freeze({ cx: -56, cz: 14, rx: 8, rz: 16 }),
  Object.freeze({ cx: -22, cz: 17, rx: 9.5, rz: 9.5 }),
  Object.freeze({ cx: 22, cz: -1, rx: 16, rz: 28 }),
]);
const GULL_ROUTE_OF_INDEX = Object.freeze([0, 0, 1, 2, 2]); // GULL_ASSIGNMENTS：0,1→路线0；2→路线1；3,4→路线2
const EVENT_GULL_INDICES = Object.freeze([0, 2, 3]); // 下标 0/2/3，对应 eventSlot 0/1/2
const ECOLOGY_KEY = 'haidao.ecology.v1';
const CODEX_KEY = 'haidao.codex.v1';

const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms));
const sha256 = data => createHash('sha256').update(data).digest('hex');
const writeJson = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n', 'utf8');

// f20e8aa 正式轮：触发约 30 模拟秒、事件 45 秒、C 两个模式约 70 模拟秒。
// 墙钟放宽给慢机、加载、A 的随机开局预筛及 B 的最多三次真实驾驶，不改变模拟判据。
const ECO_SCOPE_MS = { A: 720_000, B: 480_000, C: 330_000 };
const B_ATTEMPT_MS = 240_000;
const OPEN_MS = 105_000;
const SAMPLE_MS = 20_000;
const CLEANUP_MS = 10_000;
const HARDEN_TASK = 'ECO-SMOKE-HARDEN-01';

const errorInfo = error => ({ name: error?.name ?? 'Error', message: error?.message ?? String(error), stack: error?.stack ?? '' });

async function within(ms, label, action) {
  let timer;
  try {
    return await Promise.race([
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} 超过 ${ms}ms`)), ms); }),
      Promise.resolve().then(action),
    ]);
  } finally { clearTimeout(timer); }
}

// 每次尝试只拥有一个 context。超时先停止采样循环，再限时取证并关闭 context；关闭会取消在途 CDP 请求。
// B 上层把同一个全局截止传给每次尝试，阶段与重试均不能刷新总预算。
async function runEcoScope({ browser, url, watch, outDir, phase, attempt = 1, attempts = [], totalDeadline, testFixture }, run) {
  const label = `ECO-${phase}${phase === 'B' ? `-attempt-${attempt}` : ''}`;
  const scopeStart = performance.now();
  const scopeWallStart = Date.now();
  const scopeEnd = Math.min(totalDeadline ?? Infinity, scopeStart + (phase === 'B' ? B_ATTEMPT_MS : ECO_SCOPE_MS[phase]));
  let context, page, timer, step, lastSample, lastInStep, inFlight, signalError, primaryError, result;
  const background = [];
  let rejectStop;
  const stop = new Promise((_, reject) => { rejectStop = reject; });
  const fail = error => {
    if (signalError) return;
    signalError = error;
    clearTimeout(timer);
    rejectStop(error);
  };
  const check = () => {
    if (step && performance.now() >= step.deadline) timeout();
    if (signalError) throw signalError;
  };
  const timeout = () => {
    if (signalError) return;
    const duration = performance.now() - step.started;
    const stillFor = Math.min(5_000, duration * 0.75);
    const stalled = lastInStep && lastInStep.count >= 2
      && performance.now() - lastInStep.at < 3_000
      && (lastInStep.at - lastInStep.simAdvanced >= stillFor || lastInStep.at - lastInStep.clockAdvanced >= stillFor);
    const category = stalled ? 'simulation-stalled'
      : step.name === 'open-page' || (inFlight?.step === step && (!lastInStep || performance.now() - inFlight.at >= stillFor))
        ? 'page-sampling-failure' : 'target-timeout';
    const error = new Error(`[${HARDEN_TASK}] ${label} / ${step.name}：${category}，墙钟截止 ${Math.round(step.deadline - step.started)}ms`);
    error.ecoCategory = category;
    error.ecoDeadline = true;
    fail(error);
  };
  const guard = {
    step(name, ms) {
      check();
      clearTimeout(timer);
      const proposed = testFixture?.budgetMs?.({ phase, step: name, ms, attempt });
      const budget = Number.isFinite(proposed) && proposed > 0 ? Math.min(ms, proposed) : ms;
      const started = performance.now();
      step = { name, started, startedAt: Date.now(), deadline: Math.min(scopeEnd, started + budget) };
      lastInStep = null;
      timer = setTimeout(timeout, Math.max(0, step.deadline - started));
      if (started >= step.deadline) { timeout(); check(); }
    },
    observe(observer) {
      const read = async (method, args, isBackground = false) => {
        check();
        const pending = { method, step, at: performance.now() };
        if (!isBackground) inFlight = pending;
        try {
          return await within(SAMPLE_MS, `${method} 读取`, () => Promise.race([stop, observer[method](...args)]));
        } catch (cause) {
          check();
          const error = new Error(`[${HARDEN_TASK}] ${label} / ${step.name}：${method} 读取失败：${cause.message}`, { cause });
          error.ecoCategory = 'page-sampling-failure';
          fail(error);
          throw error;
        } finally { if (inFlight === pending) inFlight = null; }
      };
      return {
        ...observer,
        async sample(...args) {
          let sample = await read('sample', args);
          try { sample = testFixture?.sample?.({ phase, step: step.name, sample, attempt }) ?? sample; }
          catch (cause) {
            const error = new Error(`[${HARDEN_TASK}] ${label} / ${step.name}：采样替身失败：${cause.message}`, { cause });
            error.ecoCategory = 'page-sampling-failure';
            fail(error);
            throw error;
          }
          check();
          const at = performance.now();
          const { simTime, clock, eventAnchor, gullOverride, hud, ring, boat } = sample;
          const minute = clock?.minuteOfDay;
          lastSample = { wallTime: new Date().toISOString(), simTime, clock, eventAnchor, gullOverride, hud, ring, boat };
          lastInStep = {
            at, simTime, minute, count: (lastInStep?.count ?? 0) + 1,
            simAdvanced: lastInStep && lastInStep.simTime === simTime ? lastInStep.simAdvanced : at,
            clockAdvanced: lastInStep && lastInStep.minute === minute ? lastInStep.clockAdvanced : at,
          };
          return sample;
        },
        // 后台护栏读原样本，但不能替前台等待报进度；退出时同样停止。
        backgroundSample: (...args) => read('sample', args, true),
        perfGate: (...args) => read('perfGate', args),
        samplePerformanceWindow: (...args) => read('samplePerformanceWindow', args),
      };
    },
    track(task) {
      const handled = task.catch(error => { fail(error); });
      background.push(handled);
      return handled;
    },
    check,
  };

  const work = Promise.resolve().then(async () => {
    guard.step('open-page', OPEN_MS);
    context = await browser.createBrowserContext();
    check();
    page = await context.newPage();
    check();
    const opened = await openEcoPage(page, url, watch, label.toLowerCase());
    check();
    const value = await run({ ...opened, guard });
    check();
    return value;
  });
  try { result = await Promise.race([work, stop]); }
  catch (error) { primaryError = error; fail(error); }
  clearTimeout(timer);

  const startedAt = step?.startedAt ?? Date.now();
  const cleanup = { contextId: context?.id ?? null, contextClosed: false, absentFromBrowser: false, pageClosed: false, tasksSettled: false, errors: [] };
  let capture;
  const browserStatus = () => ({ connected: browser.connected, pageClosed: page?.isClosed() ?? null, url: page?.url() ?? url });
  const markFailure = () => ({
    taskId: HARDEN_TASK, scenario: `ECO-${phase}`, phase, step: step?.name ?? 'open-page', attempt,
    startedAt: new Date(startedAt).toISOString(), deadlineAt: new Date(startedAt + (step ? step.deadline - step.started : 0)).toISOString(),
    elapsedMs: Math.round(performance.now() - (step?.started ?? performance.now())),
    scopeDeadlineAt: new Date(scopeWallStart + scopeEnd - scopeStart).toISOString(),
    retryDeadlineAt: totalDeadline === undefined ? null : new Date(scopeWallStart + totalDeadline - scopeStart).toISOString(),
    category: primaryError.ecoCategory ?? (['TimeoutError', 'TargetCloseError', 'ProtocolError'].includes(primaryError.name) ? 'page-sampling-failure' : 'script-exception'),
    error: errorInfo(primaryError),
    previousAttempts: attempts.map(a => ({ attempt: a.attemptNumber, result: a.result, error: a.error ?? a.failureDetail?.outcome ?? null })),
    lastSuccessfulSampleAt: lastSample?.wallTime ?? null, lastSample: lastSample ?? null, browser: browserStatus(),
    screenshot: { path: resolve(outDir, '失败现场', `${label}-failure.png`), success: false, error: null },
  });
  const saveCapture = () => {
    try { writeJson(resolve(outDir, '失败现场', `${label}-failure.json`), { ...capture, cleanup, pass: false }); }
    catch (error) { console.error(`[${HARDEN_TASK}] ${label} 失败现场写入失败：${error.message}`); }
  };
  if (primaryError) {
    capture = markFailure();
    try {
      mkdirSync(dirname(capture.screenshot.path), { recursive: true });
      saveCapture();
      if (!page || page.isClosed()) throw new Error('没有可截图的页面');
      await within(5_000, '失败截图', () => page.screenshot({ path: capture.screenshot.path }));
      capture.screenshot.success = true;
    } catch (error) { capture.screenshot.error = errorInfo(error); }
  }

  const closeContext = async () => {
    try { if (context && !context.closed) await within(CLEANUP_MS, '关闭浏览器上下文', () => context.close()); }
    catch (error) { cleanup.errors.push(errorInfo(error)); }
  };
  const contextAtCleanup = context;
  await closeContext();
  try {
    await within(CLEANUP_MS, '等待采样/场景收尾', () => Promise.allSettled([work, ...background]));
    cleanup.tasksSettled = true;
  } catch (error) { cleanup.errors.push(errorInfo(error)); }
  if (!contextAtCleanup && context) await closeContext();
  cleanup.contextId = context?.id ?? null;
  cleanup.contextClosed = Boolean(context?.closed);
  cleanup.absentFromBrowser = Boolean(context && !browser.browserContexts().includes(context));
  cleanup.pageClosed = page?.isClosed() ?? null;
  if (context && (!cleanup.contextClosed || !cleanup.absentFromBrowser || cleanup.pageClosed === false)) {
    cleanup.errors.push(errorInfo(new Error('未能验证上下文已关闭并从浏览器移除')));
  }
  if (cleanup.errors.length && !primaryError) {
    primaryError = new Error(`[${HARDEN_TASK}] ${label} / ${step.name}：浏览器清理失败`);
    capture = markFailure();
    capture.screenshot.error = errorInfo(new Error('清理完成后检测到异常，未采集截图'));
    try { mkdirSync(dirname(capture.screenshot.path), { recursive: true }); } catch { /* saveCapture 会报告落盘错误 */ }
  }
  if (primaryError) {
    if (cleanup.errors.length) primaryError.ecoCleanupUnverified = true;
    saveCapture();
    throw primaryError;
  }
  return result;
}

function distManifest(root = 'dist') {
  const base = resolve(root);
  return Object.fromEntries(readdirSync(base, { recursive: true, withFileTypes: true })
    .filter(file => file.isFile()).map(file => {
      const full = resolve(file.parentPath, file.name);
      return [full.slice(base.length + 1).replaceAll('\\', '/'), sha256(readFileSync(full))];
    }));
}

function medianSorted(values) {
  const list = [...values].sort((a, b) => a - b);
  return list[Math.floor(list.length / 2)];
}

function statsOf(values) {
  const list = [...values].sort((a, b) => a - b);
  const histogram = {};
  for (const v of list) histogram[v] = (histogram[v] || 0) + 1;
  return { min: list[0], median: list[Math.floor(list.length / 2)], max: list.at(-1), histogram };
}

function wrapPi(angle) {
  let a = (angle + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
}

function ellipseResidual(x, z, routeIndex) {
  const r = GULL_ROUTE_PARAMS[routeIndex];
  return Math.abs(((x - r.cx) / r.rx) ** 2 + ((z - r.cz) / r.rz) ** 2 - 1);
}

// 独立海鸥路线弧长参数化模型（1024 段数值积分，纯数学实现，不引用被测模块常量）
function buildIndependentRouteSampler(routeIndex) {
  const { cx, cz, rx, rz } = GULL_ROUTE_PARAMS[routeIndex];
  const segments = 1024;
  const cumulative = new Float64Array(segments + 1);
  let px = cx + rx, pz = cz;
  for (let i = 1; i <= segments; i++) {
    const th = (i / segments) * Math.PI * 2;
    const x = cx + Math.cos(th) * rx, z = cz + Math.sin(th) * rz;
    cumulative[i] = cumulative[i - 1] + Math.hypot(x - px, z - pz);
    px = x; pz = z;
  }
  const length = cumulative[segments];
  const wrapD = d => ((d % length) + length) % length;
  const pointAt = distance => {
    const d = wrapD(distance);
    let lo = 0, hi = segments;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cumulative[mid] <= d) lo = mid; else hi = mid;
    }
    const span = cumulative[lo + 1] - cumulative[lo];
    const t = span > 0 ? (d - cumulative[lo]) / span : 0;
    const theta = ((lo + t) / segments) * Math.PI * 2;
    return { x: cx + Math.cos(theta) * rx, z: cz + Math.sin(theta) * rz };
  };
  const thetaToDistance = theta => {
    const t = ((theta % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    const f = (t / (Math.PI * 2)) * segments;
    const lo = Math.min(segments - 1, Math.floor(f));
    return cumulative[lo] + (cumulative[lo + 1] - cumulative[lo]) * (f - lo);
  };
  return { length, pointAt, thetaToDistance };
}
function independentRoutePoint(idx, phaseOffset, simTime, samplers) {
  const sampler = samplers[GULL_ROUTE_OF_INDEX[idx]];
  return sampler.pointAt(phaseOffset * sampler.length + 4 * simTime);
}
const smoothStepIndependent = v => {
  const t = Math.min(1, Math.max(0, v));
  return t * t * (3 - 2 * t);
};

function gullGeometry(positions, center) {
  return positions.map(([x, y, z], i) => {
    const routeIndex = GULL_ROUTE_OF_INDEX[i];
    const entry = { index: i, x, y, z, routeIndex, ellipseResidual: ellipseResidual(x, z, routeIndex) };
    if (center) {
      entry.distToOrbitCenter = Math.hypot(x - center.x, z - center.z);
      entry.orbitAngle = Math.atan2(z - center.z, x - center.x);
    }
    return entry;
  });
}

function assertCodexSchemaClean(raw, label) {
  if (raw == null) return { raw: null, keys: [] };
  const parsed = JSON.parse(raw);
  assert.ok(parsed && typeof parsed === 'object' && !Array.isArray(parsed), `${label} 旧图鉴结构异常`);
  const keys = Object.keys(parsed);
  for (const forbidden of ['eventRecords', 'nextRecordId', 'witnessed', 'outcome', 'ecology']) {
    assert.ok(!(forbidden in parsed), `${label} 旧图鉴混入生态字段 ${forbidden}`);
  }
  assert.ok(Array.isArray(parsed.discovered) && parsed.version === 1, `${label} 旧图鉴 schema 被改变`);
  return { raw, keys };
}

function assertEcologyRecord(raw, { expectedOutcome, expectedWitnessed, targetSchoolId }) {
  assert.ok(typeof raw === 'string', `${ECOLOGY_KEY} 未写入`);
  const data = JSON.parse(raw);
  assert.equal(data.version, 1);
  assert.ok(Array.isArray(data.eventRecords) && data.eventRecords.length === 1, `eventRecords 应恰有 1 条，实际 ${data.eventRecords?.length}`);
  const record = data.eventRecords[0];
  assert.equal(record.eventId, 'feeding-frenzy');
  assert.ok(Number.isInteger(record.targetSchoolId) && record.targetSchoolId >= 1 && record.targetSchoolId <= 5);
  if (targetSchoolId != null) assert.equal(record.targetSchoolId, targetSchoolId);
  assert.equal(record.speciesId, SPECIES_BY_SCHOOL[record.targetSchoolId], 'speciesId 与独立映射不符');
  assert.equal(record.outcome, expectedOutcome);
  assert.equal(record.witnessed, expectedWitnessed);
  assert.equal(record.reason, expectedOutcome === 'cancelled' ? record.reason : null);
  if (expectedOutcome !== 'cancelled') assert.equal(record.reason, null);
  assert.ok(Number.isSafeInteger(record.id) && record.id >= 1, '记录 id 必须为 ≥1 安全整数');
  assert.ok(data.nextRecordId > record.id, 'nextRecordId 必须大于记录 id');
  assert.equal(data.eventRecords.filter(item => item.id === record.id).length, 1, '记录 id 重复');
  assert.equal(data.eventRecords.filter(item => item.eventId === 'feeding-frenzy').length, 1, '同一事件重复记录');
  assert.equal(data.eventRecords.filter(item => item.witnessed || item.outcome === 'quiet').length, expectedWitnessed ? 1 : 0);
  return { raw, data, record };
}

// 静态源码检查：确认 eco-gather.js 未被 src/ 其他模块 import。
function checkGatherModuleStatic() {
  const files = readdirSync(resolve('src'), { recursive: true, withFileTypes: true })
    .filter(file => file.isFile() && file.name.endsWith('.js'))
    .map(file => resolve(file.parentPath, file.name));
  const importers = [];
  for (const file of files) {
    if (file.endsWith('eco-gather.js')) continue;
    const text = readFileSync(file, 'utf8');
    if (/from\s+['"][^'"]*eco-gather\.js['"]|import\s*\(\s*['"][^'"]*eco-gather\.js['"]/.test(text)) {
      importers.push(file);
    }
  }
  const gatherFile = resolve('src/game/eco-gather.js');
  return {
    gatherFileExists: existsSync(gatherFile),
    gatherExportsPresent: existsSync(gatherFile) && /export function (gatherTarget|resolveGatherCenter)/.test(readFileSync(gatherFile, 'utf8')),
    productionImporters: importers,
    wiredIntoProduction: importers.length > 0,
    note: 'eco-gather.js 圆周扩散/收缩轨迹纯函数未接入生产；三阶段鱼群视觉差主要由事件锚点收敛、海鸥 0/2/3 航路与 HUD 文案呈现，boids 参数三阶段不变。',
  };
}

// CDP 只读堆查询：通过已加载的 three-*.js 模块缓存拿原型，不依赖压缩导出名。
async function instancesOfType(page, type) {
  const prototype = await page.evaluateHandle(async typeName => {
    const bundle = performance.getEntriesByType('resource').find(e => /\/assets\/three-.*\.js$/.test(e.name));
    const exports = await import(bundle.name);
    const found = Object.values(exports).find(value => typeof value === 'function' && String(value).includes(`this.is${typeName}=`));
    return found.prototype;
  }, type);
  try { return await page.queryObjects(prototype); }
  finally { await prototype.dispose(); }
}

// 建立只读句柄与纯函数采样器（闭包保留在 CDP handle 中，绝不挂到 window）。
async function createObserver(page) {
  const scenes = await instancesOfType(page, 'Scene');
  const sceneMatchCount = await scenes.evaluate(list => list.filter(s => s.getObjectByName('ocean-water') && s.getObjectByName('player-motorboat')).length);
  assert.equal(sceneMatchCount, 1, `含 ocean-water/player-motorboat 的 Scene 数量异常：${sceneMatchCount}`);
  const sceneHandle = await scenes.evaluateHandle(list => list.find(s => s.getObjectByName('ocean-water') && s.getObjectByName('player-motorboat')));
  await scenes.dispose();

  const renderers = await instancesOfType(page, 'WebGLRenderer');
  assert.equal(await renderers.evaluate(list => list.filter(r => r.domElement === document.querySelector('#game-canvas')).length), 1);
  const rendererHandle = await renderers.evaluateHandle(list => list.find(r => r.domElement === document.querySelector('#game-canvas')));
  await renderers.dispose();

  const cameras = await instancesOfType(page, 'OrthographicCamera');
  assert.equal(await cameras.evaluate(list => list.filter(c => (c.right - c.left) > 20 && Math.abs((c.right - c.left) / (c.top - c.bottom) - innerWidth / innerHeight) < 1e-3).length), 1, '主正交相机不唯一');
  const cameraHandle = await cameras.evaluateHandle(list => list.find(c => (c.right - c.left) > 20 && Math.abs((c.right - c.left) / (c.top - c.bottom) - innerWidth / innerHeight) < 1e-3));
  await cameras.dispose();

  const objProto = await page.evaluateHandle(() => Object.prototype);
  const allObjects = await page.queryObjects(objProto);
  await objProto.dispose();
  try {
    const groups = await allObjects.evaluateHandle(list => ({
      fish: list.filter(o => o && Array.isArray(o.units) && o.units.length > 0 && Array.isArray(o.instancers)
        && o.uTime && typeof o.uTime.value === 'number' && typeof o.getEventAnchor === 'function'
        && typeof o.getSchoolStatus === 'function' && typeof o.getAnchors === 'function'),
      ctx: list.filter(o => o && o.clock && typeof o.clock.minuteOfDay === 'number' && Array.isArray(o.schools)
        && o.schools.length === 5 && o.boat && typeof o.boat.x === 'number' && typeof o.mode === 'string'
        && 'observedSchoolId' in o && 'herdPhase' in o),
      amb: list.filter(o => o && typeof o.getGullEventOverride === 'function' && typeof o.setGullEventOverride === 'function'),
    }));
    try {
      const counts = await groups.evaluate(g => ({ fish: g.fish.length, ctx: g.ctx.length, amb: g.amb.length }));
      assert.deepEqual(counts, { fish: 1, ctx: 1, amb: 1 }, `闭包对象唯一匹配失败：${JSON.stringify(counts)}`);
      const fishHandle = await groups.evaluateHandle(g => g.fish[0]);
      const ctxHandle = await groups.evaluateHandle(g => g.ctx[0]);
      const ambHandle = await groups.evaluateHandle(g => g.amb[0]);

      const structure = await sceneHandle.evaluate((scene, fishSystem, ecoCtx) => ({
        unitCount: fishSystem.units.length,
        schoolIds: [...new Set(fishSystem.units.map(u => u.schoolId))].sort((a, b) => a - b),
        instancers: fishSystem.instancers.map(i => ({ key: i.key, meshName: i.mesh.name, count: i.mesh.count })),
        schoolStatusIds: fishSystem.getSchoolStatus().map(s => ({ id: s.id, count: s.count })),
        anchorCount: fishSystem.getAnchors().length,
        gullInstanceCount: scene.getObjectByName('ambient-gulls')?.count,
        ctxMode: ecoCtx.mode,
      }), fishHandle, ctxHandle);

      const samplerHandle = await sceneHandle.evaluateHandle((scene, fishSystem, ecoCtx, amb) => {
        const water = scene.getObjectByName('ocean-water');
        const gullMesh = scene.getObjectByName('ambient-gulls');
        const ringMesh = scene.getObjectByName('codex-observation-ring');
        const bayMesh = scene.getObjectByName('herd-bay-ring');
        const boatObj = scene.getObjectByName('player-motorboat');
        const splashMesh = scene.getObjectByName('fish-splash');
        const foamMesh = scene.getObjectByName('wake-foam');
        let markerMesh = null;
        scene.traverse(o => {
          if (o.isMesh && o.geometry?.type === 'RingGeometry'
            && Math.abs((o.geometry.parameters?.innerRadius ?? 0) - 0.7) < 1e-6
            && Math.abs((o.geometry.parameters?.outerRadius ?? 0) - 0.85) < 1e-6) markerMesh = o;
        });

        // 矩阵 FNV-1a 32 位字节哈希（用于跨窗口/跨样本变化比对；暂停冻结另用全量逐位比较）。
        const hashArrays = arrays => {
          const buf = new Uint8Array(4);
          const f32 = new Float32Array(buf.buffer);
          let h = 0x811c9dc5;
          for (const arr of arrays) {
            for (let i = 0; i < arr.length; i++) {
              f32[0] = arr[i];
              for (let b = 0; b < 4; b++) { h ^= buf[b]; h = Math.imul(h, 0x01000193) >>> 0; }
            }
          }
          return h.toString(16).padStart(8, '0');
        };

        return (opts = {}) => {
          const u = water.material.uniforms;
          const b = u.boatData.value;
          const gArr = gullMesh.instanceMatrix.array;
          const gulls = Array.from({ length: gullMesh.count }, (_, i) => [gArr[i * 16 + 12], gArr[i * 16 + 13], gArr[i * 16 + 14]]);
          const anchors = fishSystem.getAnchors();
          const schools = fishSystem.getSchoolStatus();
          const eventAnchor = fishSystem.getEventAnchor();
          let maxHomeErr = 0;
          let maxInstanceErr = 0;
          for (const f of fishSystem.units) {
            const a = anchors[f.schoolId];
            const homeErr = Math.hypot(f.homeX - (a.x + f.anchorOffsetX), f.homeZ - (a.z + f.anchorOffsetZ));
            if (homeErr > maxHomeErr) maxHomeErr = homeErr;
            const e = f.instance.mesh.instanceMatrix.array;
            const off = f.instanceIndex * 16;
            const instErr = Math.hypot(e[off + 12] - f.x, e[off + 13] - f.y, e[off + 14] - f.z);
            if (instErr > maxInstanceErr) maxInstanceErr = instErr;
          }
          const sample = {
            simTime: u.time.value,
            boat: [b.x, b.y, b.z, b.w], // x, z, heading, speed（water.js updateWater 口径）
            boatObjectXz: [boatObj.position.x, boatObj.position.z],
            marker: markerMesh ? { visible: markerMesh.visible, x: markerMesh.position.x, z: markerMesh.position.z } : null,
            clock: {
              dayIndex: ecoCtx.clock?.dayIndex ?? null,
              minuteOfDay: ecoCtx.clock?.minuteOfDay ?? null,
              timeOfDay: ecoCtx.clock?.timeOfDay ?? null,
              mode: ecoCtx.mode,
              herdPhase: ecoCtx.herdPhase,
              observedSchoolId: ecoCtx.observedSchoolId,
            },
            hud: {
              clockText: document.querySelector('#eco-clock')?.textContent ?? '',
              statusHidden: document.querySelector('#eco-event-status')?.hidden ?? true,
              statusText: document.querySelector('#eco-event-status')?.textContent ?? '',
              toastHidden: document.querySelector('#toast')?.hidden ?? true,
              toastText: document.querySelector('#toast')?.textContent ?? '',
              pauseHidden: document.querySelector('#pause-panel')?.hidden ?? true,
              trailHidden: document.querySelector('#trail-hud')?.hidden ?? true,
              trailClock: document.querySelector('#trail-clock')?.textContent ?? '',
              trailName: document.querySelector('#trail-name')?.textContent ?? '',
              challengeHidden: document.querySelector('#challenge-hud')?.hidden ?? true,
            },
            eventAnchor,
            gullOverride: amb.getGullEventOverride(),
            anchors,
            schools,
            maxHomeErr,
            maxInstanceErr,
            gulls,
            ring: { visible: ringMesh.visible, uProgress: ringMesh.material.uniforms.uProgress.value },
            bayRingVisible: bayMesh ? bayMesh.visible : false,
            splashVisible: splashMesh ? splashMesh.visible : false,
            foamVisible: foamMesh ? foamMesh.visible : false,
            fishMatHash: hashArrays(fishSystem.instancers.map(inst => inst.mesh.instanceMatrix.array)),
          };
          if (opts.matrices) {
            sample.fishMatrices = fishSystem.instancers.map(inst => Array.from(inst.mesh.instanceMatrix.array));
            sample.gullMatrices = Array.from(gArr);
          }
          if (opts.targetSchoolId != null) {
            sample.targetUnits = fishSystem.units
              .filter(unit => unit.schoolId === opts.targetSchoolId)
              .map(unit => ({ x: unit.x, z: unit.z, vx: unit.vx, vz: unit.vz, state: unit.state, homeX: unit.homeX, homeZ: unit.homeZ }));
          }
          if (opts.storage !== false) {
            sample.ecologyRaw = localStorage.getItem('haidao.ecology.v1');
            sample.codexRaw = localStorage.getItem('haidao.codex.v1');
          }
          return sample;
        };
      }, fishHandle, ctxHandle, ambHandle);

      // 性能窗口零干扰前置门控（只读）：在真实模拟里等待一段自然无 splash / 无惊散、鱼群离停靠船有足够余量的平静时段再开窗。
      // 绝不修改 Three 对象 visible、不冻结/偏移时间、不干预鱼行为；只是把测量起点选在稳态无瞬时特效的自然区间。
      const perfGateHandle = await sceneHandle.evaluateHandle((scene, fishSystem) => {
        const water = scene.getObjectByName('ocean-water');
        const ringMesh = scene.getObjectByName('codex-observation-ring');
        const bayMesh = scene.getObjectByName('herd-bay-ring');
        const splashMesh = scene.getObjectByName('fish-splash');
        const foamMesh = scene.getObjectByName('wake-foam');
        let markerMesh = null;
        scene.traverse(o => {
          if (o.isMesh && o.geometry?.type === 'RingGeometry'
            && Math.abs((o.geometry.parameters?.innerRadius ?? 0) - 0.7) < 1e-6
            && Math.abs((o.geometry.parameters?.outerRadius ?? 0) - 0.85) < 1e-6) markerMesh = o;
        });
        return () => {
          // 注意 water.js 中 boatData = (boat.x, boat.z, boat.heading, boat.speed)，y 分量才是世界 z 坐标
          const b = water.material.uniforms.boatData.value;
          const bx = b.x, bz = b.y;
          let minFishDist = Infinity;
          let minProjectedDist = Infinity;
          for (const f of fishSystem.units) {
            const d = Math.hypot(f.x - bx, f.z - bz);
            if (d < minFishDist) minFishDist = d;
            for (let t = 0.5; t <= 7.0; t += 0.5) {
              const pd = Math.hypot(f.x + f.vx * t - bx, f.z + f.vz * t - bz);
              if (pd < minProjectedDist) minProjectedDist = pd;
            }
          }
          const status = fishSystem.getSchoolStatus();
          let fleeTotal = 0, alertTotal = 0;
          for (const s of status) { fleeTotal += s.flee; alertTotal += s.alert; }
          return {
            simTime: water.material.uniforms.time.value,
            minFishDist, minProjectedDist, fleeTotal, alertTotal,
            splashVisible: splashMesh ? splashMesh.visible : false,
            ringVisible: ringMesh.visible,
            ringProgress: ringMesh.material.uniforms.uProgress.value,
            markerVisible: markerMesh ? markerMesh.visible : false,
            bayRingVisible: bayMesh ? bayMesh.visible : false,
            foamVisible: foamMesh ? foamMesh.visible : false,
          };
        };
      }, fishHandle);

      const projectorHandle = await cameraHandle.evaluateHandle(camera => {
        const vec = camera.position.clone();
        return (x, z) => {
          const canvas = document.querySelector('#game-canvas');
          const rect = canvas.getBoundingClientRect();
          vec.set(x, 0, z).project(camera);
          const sx = rect.left + (vec.x + 1) / 2 * rect.width;
          const sy = rect.top + (1 - vec.y) / 2 * rect.height;
          const hit = document.elementFromPoint(sx, sy);
          return { x: sx, y: sy, inViewport: sx >= 0 && sy >= 0 && sx < innerWidth && sy < innerHeight,
            hitCanvas: hit === canvas, hitTag: hit ? `${hit.tagName}#${hit.id}` : 'none' };
        };
      });

      const fullSnapshot = async () => ({
        scene: await rendererHandle.evaluate((renderer, scene) => {
          const lights = {};
          let mesh = 0, instanced = 0, lightsTotal = 0;
          const geoUUIDs = new Set(), texUUIDs = new Set(), matUUIDs = new Set();
          scene.traverse(o => {
            if (o.isLight) { lights[o.type] = (lights[o.type] || 0) + 1; lightsTotal++; }
            if (o.isInstancedMesh) instanced++; else if (o.isMesh) mesh++;
            if (o.geometry) geoUUIDs.add(o.geometry.uuid);
            const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
            for (const m of mats) {
              matUUIDs.add(m.uuid);
              for (const k of Object.keys(m)) if (m[k]?.isTexture) texUUIDs.add(m[k].uuid);
              if (m.uniforms) for (const u of Object.values(m.uniforms)) if (u.value?.isTexture) texUUIDs.add(u.value.uuid);
            }
          });
          const gl = renderer.getContext();
          return {
            lights, lightsTotal, mesh, instanced,
            geometryUUIDCount: geoUUIDs.size, materialCount: matUUIDs.size, textureUUIDCount: texUUIDs.size,
            memGeometries: renderer.info.memory.geometries, memTextures: renderer.info.memory.textures,
            programsLen: renderer.info.programs.length,
            programKeys: renderer.info.programs.map(p => ({ name: p.name, cacheKey: p.cacheKey })),
            pixelRatio: renderer.getPixelRatio(), shadowEnabled: renderer.shadowMap.enabled, shadowAutoUpdate: renderer.shadowMap.autoUpdate,
            canvasBuffer: [renderer.domElement.width, renderer.domElement.height],
            viewport: [innerWidth, innerHeight, devicePixelRatio],
            rendererName: gl.getParameter(gl.RENDERER),
          };
        }, sceneHandle),
        camera: await cameraHandle.evaluate(c => ({
          position: c.position.toArray(), quaternion: c.quaternion.toArray(),
          left: c.left, right: c.right, top: c.top, bottom: c.bottom, near: c.near, far: c.far, zoom: c.zoom,
        })),
      });

      const cameraSnapshot = () => cameraHandle.evaluate(c => ({
        position: c.position.toArray(), quaternion: c.quaternion.toArray(),
        left: c.left, right: c.right, top: c.top, bottom: c.bottom, near: c.near, far: c.far,
      }));

      const sample = (opts) => samplerHandle.evaluate((fn, options) => fn(options), opts ?? {});
      const project = (x, z) => projectorHandle.evaluate((fn, px, pz) => fn(px, pz), x, z);
      const perfGate = () => perfGateHandle.evaluate(fn => fn());
      const dispose = async () => {
        await Promise.allSettled([sceneHandle, rendererHandle, cameraHandle, fishHandle, ctxHandle, ambHandle, samplerHandle, projectorHandle, perfGateHandle].map(h => h.dispose()));
      };

      // 性能窗口：bindFramebuffer 旁听水下 Pass，rAF 中只在真实发生 render 的帧记录；每 tick 末尾无条件清 underwater。
      const samplePerformanceWindow = async ({ warmupMs = 1000, collectMs = 5000, qualityName }) => {
        const pre = await sample({ storage: false });
        const fullBefore = await fullSnapshot();
        const perf = await runRendererWindow(rendererHandle, sceneHandle, { warmupMs, collectMs });
        const fullAfter = await fullSnapshot();
        const post = await sample({ storage: false });
        return { qualityName, pre: summarizeInterferenceSample(pre), post: summarizeInterferenceSample(post), fullBefore, fullAfter, ...perf };
      };

      return { structure, sample, project, fullSnapshot, cameraSnapshot, samplePerformanceWindow, perfGate, dispose };
    } finally { await groups.dispose(); }
  } finally { await allObjects.dispose(); }
}

function summarizeInterferenceSample(s) {
  return {
    simTime: s.simTime, boat: s.boat, markerVisible: s.marker?.visible ?? null,
    ringVisible: s.ring.visible, ringProgress: s.ring.uProgress, bayRingVisible: s.bayRingVisible,
    splashVisible: s.splashVisible, foamVisible: s.foamVisible, statusHidden: s.hud.statusHidden, statusText: s.hud.statusText,
  };
}

async function runRendererWindow(rendererHandle, sceneHandle, { warmupMs, collectMs }) {
  return rendererHandle.evaluate(async (renderer, scene, params) => {
    const gl = renderer.getContext();
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const gpu = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    const stats = renderer.info.render;
    let ringMesh = scene.getObjectByName('codex-observation-ring');
    let bayMesh = scene.getObjectByName('herd-bay-ring');
    let splashMesh = scene.getObjectByName('fish-splash');
    let foamMesh = scene.getObjectByName('wake-foam');
    let markerMesh = null;
    scene.traverse(o => {
      if (o.isMesh && o.geometry?.type === 'RingGeometry'
        && Math.abs((o.geometry.parameters?.innerRadius ?? 0) - 0.7) < 1e-6
        && Math.abs((o.geometry.parameters?.outerRadius ?? 0) - 0.85) < 1e-6) markerMesh = o;
    });
    const flags = { ringVisible: 0, ringProgress: 0, markerVisible: 0, bayRingVisible: 0, splashVisible: 0, foamVisible: 0, ticks: 0 };
    const bind = gl.bindFramebuffer;
    let underwater = null;
    gl.bindFramebuffer = function (target, buffer) {
      if (!buffer && target === gl.FRAMEBUFFER && stats.calls && !underwater) {
        underwater = { calls: stats.calls, triangles: stats.triangles };
      }
      return bind.call(this, target, buffer);
    };
    const frames = [];
    let skippedTicks = 0;
    const start = performance.now();
    try {
      while (performance.now() - start < params.warmupMs + params.collectMs) {
        const t = await new Promise(requestAnimationFrame);
        flags.ticks++;
        if (ringMesh?.visible) flags.ringVisible++;
        if ((ringMesh?.material.uniforms.uProgress.value ?? 0) !== 0) flags.ringProgress++;
        if (markerMesh?.visible) flags.markerVisible++;
        if (bayMesh?.visible) flags.bayRingVisible++;
        if (splashMesh?.visible) flags.splashVisible++;
        if (foamMesh?.visible) flags.foamVisible++;
        if (underwater && t - start >= params.warmupMs) {
          const uCalls = underwater.calls, uTris = underwater.triangles;
          const mCalls = stats.calls - uCalls, mTris = stats.triangles - uTris;
          if (mCalls <= 0 || mTris <= 0 || uCalls <= 0 || uTris <= 0) throw new Error('未捕获完整双 Pass');
          frames.push({ t, mainCalls: mCalls, mainTriangles: mTris, underwaterCalls: uCalls, underwaterTriangles: uTris, splashVisible: Boolean(splashMesh?.visible) });
        } else if (t - start >= params.warmupMs) {
          skippedTicks++;
        }
        underwater = null; // 必须无条件清空，防 60FPS 限频非渲染 tick 串帧
      }
    } finally { gl.bindFramebuffer = bind; }
    return { gpu, frames, skippedTicks, flags, durationMs: frames.at(-1).t - frames[0].t };
  }, sceneHandle, { warmupMs, collectMs });
}

function summarizePerformanceWindow(win) {
  const frames = win.frames;
  assert.ok(frames.length >= 30 && win.durationMs > 3000, `性能窗口有效样本不足：${frames.length} 帧 / ${win.durationMs}ms`);
  const ranges = {
    mainCalls: statsOf(frames.map(f => f.mainCalls)),
    mainTriangles: statsOf(frames.map(f => f.mainTriangles)),
    underwaterCalls: statsOf(frames.map(f => f.underwaterCalls)),
    underwaterTriangles: statsOf(frames.map(f => f.underwaterTriangles)),
  };
  const intervalsMs = frames.slice(1).map((f, i) => +(f.t - frames[i].t).toFixed(3));
  return {
    qualityName: win.qualityName,
    gpu: win.gpu,
    frameCount: frames.length,
    durationMs: +win.durationMs.toFixed(1),
    fps: +((frames.length - 1) * 1000 / win.durationMs).toFixed(2),
    skippedTicks: win.skippedTicks,
    flags: win.flags,
    ranges,
    intervalsMs,
    pre: win.pre, post: win.post,
    fullBefore: win.fullBefore, fullAfter: win.fullAfter,
    frames: frames.map(f => ({ ...f, t: +(f.t - frames[0].t).toFixed(2) })),
  };
}

function programMultisetDiff(afterKeys, beforeKeys) {
  const counts = new Map();
  for (const item of beforeKeys) {
    const key = JSON.stringify([item.name, item.cacheKey]);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const added = [];
  for (const item of afterKeys) {
    const key = JSON.stringify([item.name, item.cacheKey]);
    const left = counts.get(key) ?? 0;
    if (left <= 0) added.push(item);
    else counts.set(key, left - 1);
  }
  return added;
}

// 只读等待自然平静时段：用于三性能窗口开窗起点，避免恰好撞上鱼群自然游走擦过船边触发 0.9s 水花。
// 硬断言（flags 全 0、calls 增量全 0）在 assertPerformanceWindows 中完全保留不放宽。
async function waitForPerfQuiescence(obs, { label, holdSimSec = 0.9, mustStartBySimTime = null, timeoutMs = 60000 }) {
  const t0 = Date.now();
  let cleanSinceSim = null;
  let checks = 0;
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    const q = await obs.perfGate();
    last = q;
    checks += 1;
    const elapsedWall = Date.now() - t0;
    // 首选当前最近鱼距 >= 8.2m 且 7s 速度外推最近鱼距 >= 6.8m（覆盖 1s 预热 + 5s 采样全程），超时搜索放宽到 7.2m
    const distFloor = elapsedWall < 10000 ? 8.2 : 7.2;
    const staticClean = !q.splashVisible && !q.ringVisible && q.ringProgress === 0 && !q.markerVisible && !q.bayRingVisible
      && !q.foamVisible && q.fleeTotal === 0 && q.alertTotal === 0;
    const clean = staticClean && q.minFishDist >= distFloor && q.minProjectedDist >= distFloor - 1.4;
    if (clean) {
      if (cleanSinceSim === null) cleanSinceSim = q.simTime;
      if (q.simTime - cleanSinceSim >= holdSimSec) {
        return { ...q, label, waitedWallMs: elapsedWall, heldSim: q.simTime - cleanSinceSim, checks, deadlineFallback: false };
      }
    } else {
      cleanSinceSim = null;
    }
    // 到达最晚开窗时刻：不再等距离阈值，但仍等当前 splash 完全消失且无人 flee 才开窗（给 3s 额外缓冲清尾粒子）
    if (mustStartBySimTime !== null && q.simTime >= mustStartBySimTime) {
      const clearNow = staticClean && (q.minFishDist >= 5.6 || q.simTime >= mustStartBySimTime + 3);
      if (clearNow) {
        return { ...q, label, waitedWallMs: elapsedWall, heldSim: cleanSinceSim === null ? 0 : q.simTime - cleanSinceSim, checks, deadlineFallback: true };
      }
    }
    await sleep(90);
  }
  throw new Error(`${label} 等待性能平静窗口超时：${JSON.stringify(last)}`);
}

function assertPerformanceWindows(windows) {
  const [before, during, after] = windows;
  const checks = {};
  const deltas = {};
  for (const [label, win] of [['during', during], ['after', after]]) {
    const d = {};
    for (const metric of ['mainCalls', 'mainTriangles', 'underwaterCalls', 'underwaterTriangles']) {
      d[metric] = {
        min: win.ranges[metric].min - before.ranges[metric].min,
        median: win.ranges[metric].median - before.ranges[metric].median,
        max: win.ranges[metric].max - before.ranges[metric].max,
      };
      // 主/水下 Pass draw calls 与水下 triangles 全部严格零增量；主 Pass triangles 中位数零增量。
      if (metric !== 'mainTriangles') {
        assert.deepEqual(d[metric], { min: 0, median: 0, max: 0 }, `${label} 相对 before 的 ${metric} 非零增量`);
      } else {
        assert.equal(d[metric].median, 0, `${label} mainTriangles 中位数非零增量`);
      }
    }
    deltas[label] = d;

    assert.deepEqual(win.flags, { ...win.flags, ringVisible: 0, ringProgress: 0, markerVisible: 0, bayRingVisible: 0, splashVisible: 0, foamVisible: 0 },
      `${label} 窗口内出现观察环/指针标记/浅湾环/水花/泡沫激活，破坏零干扰前提`);
    assert.deepEqual(before.flags, { ...before.flags, ringVisible: 0, ringProgress: 0, markerVisible: 0, bayRingVisible: 0, splashVisible: 0, foamVisible: 0 });
    assert.deepEqual(after.flags, { ...after.flags, ringVisible: 0, ringProgress: 0, markerVisible: 0, bayRingVisible: 0, splashVisible: 0, foamVisible: 0 });

    // 窗口首尾零干扰快照
    for (const [endName, snap] of [['pre', win.pre], ['post', win.post], ['beforePre', before.pre], ['beforePost', before.post], ['afterPre', after.pre], ['afterPost', after.post]]) {
      assert.equal(snap.ringVisible, false, `${label}.${endName} 观察环可见`);
      assert.equal(snap.ringProgress, 0, `${label}.${endName} 观察环进度非零`);
      assert.equal(snap.markerVisible, false, `${label}.${endName} 指针标记可见`);
      assert.equal(snap.splashVisible, false, `${label}.${endName} 水花可见`);
    }

    // 窗口内部首尾 scene/renderer 计数不增长；三窗口相对 before 严格相等
    for (const [endPair, a, b] of [
      [`${label}-internal`, win.fullAfter, win.fullBefore],
      [`${label}-vs-before`, win.fullAfter, before.fullAfter],
      [`${label}-beforeSnap-vs-before`, win.fullBefore, before.fullBefore],
    ]) {
      const addedPrograms = programMultisetDiff(a.scene.programKeys, b.scene.programKeys);
      assert.deepEqual(addedPrograms, [], `${endPair} 新增 Shader program`);
      for (const key of ['lightsTotal', 'mesh', 'instanced', 'geometryUUIDCount', 'materialCount', 'textureUUIDCount', 'memGeometries', 'memTextures']) {
        assert.equal(a.scene[key], b.scene[key], `${endPair} ${key} 变化`);
      }
      assert.deepEqual(a.scene.lights, b.scene.lights, `${endPair} 灯光分类计数变化`);
      assert.ok(a.scene.programsLen <= b.scene.programsLen, `${endPair} programs.length 增长`);
      assert.equal(a.scene.pixelRatio, 1, `${endPair} pixelRatio 非 1`);
      assert.equal(a.scene.shadowEnabled, b.scene.shadowEnabled);
      assert.equal(a.scene.shadowAutoUpdate, b.scene.shadowAutoUpdate);
      assert.deepEqual(a.scene.viewport, [1280, 800, 1], `${endPair} 视口/DPR 改变`);
      assert.deepEqual(a.scene.canvasBuffer, b.scene.canvasBuffer, `${endPair} canvas 绘图缓冲尺寸改变`);
      assert.deepEqual(a.camera, b.camera, `${endPair} 相机位置/朝向/正交 bounds 改变`);
      checks[`${endPair}:programMultiset`] = 'ok';
    }
    // 船位/航向/速度全程不动
    assert.deepEqual(win.pre.boat, before.pre.boat, `${label} 船位/航向/速度与事件前不同`);
    assert.deepEqual(win.post.boat, before.pre.boat, `${label} 窗尾船位/航向/速度与事件前不同`);
  }
  return { deltas, qualityNames: windows.map(w => w.qualityName), fps: windows.map(w => w.fps) };
}

// 新开干净上下文 + 页面（watch 全量接入）；不做任何 localStorage / rAF 注入。
async function openEcoPage(page, url, watch, scope) {
  watch(page, scope);
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
  const loadedResponses = [];
  page.on('response', response => { loadedResponses.push(new URL(response.url()).pathname); });
  await page.goto(url);
  await page.waitForSelector('#loading', { hidden: true, timeout: 45000 });
  await page.waitForSelector('#menu-classic-toggle', { visible: true, timeout: 15000 });
  assert.equal(await page.evaluate(() => !('__pirateGame' in window)), true, `${scope} 生产调试接口未关闭`);
  return { page, loadedResponses };
}

async function localStorageSnapshot(page) {
  return page.evaluate(() => {
    const out = {};
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      out[key] = localStorage.getItem(key);
    }
    return out;
  });
}

async function checkEnvironmentAt1280(page) {
  const env = await page.evaluate(() => ({
    width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
    cores: navigator.hardwareConcurrency, memory: navigator.deviceMemory,
    saveData: navigator.connection?.saveData ?? false,
    debug: '__pirateGame' in window, touch: navigator.maxTouchPoints,
  }));
  assert.deepEqual([env.width, env.height, env.dpr], [1280, 800, 1]);
  assert.equal(env.debug, false);
  return { ...env, qualityName: getQualityProfile(env).name };
}

// ============================== 场景 ECO-A ==============================
async function runScenarioEcoA({ outDir, build, manifestDir, url }, { page, loadedResponses, guard }) {
  const shotDir = resolve(outDir, '截图');
  const evidence = { scenario: 'ECO-A', startedAt: new Date().toISOString(), assertions: {}, storageChecks: {} };
  try {
    guard.step('menu-pre-screen', 480_000);
    evidence.environment = await checkEnvironmentAt1280(page);
    evidence.initialLocalStorage = await localStorageSnapshot(page);
    assert.equal(evidence.initialLocalStorage[ECOLOGY_KEY] ?? null, null, '新 context 初始生态存档非 null');
    assert.ok(evidence.initialLocalStorage && Object.keys(evidence.initialLocalStorage).every(k => k !== ECOLOGY_KEY));
    assert.ok((await page.$eval('#eco-clock', el => el.textContent)).includes('09:30'), '开局时钟非 09:30');

    // ECO-A 远湾泊位真驾驶方案（彻底取代旧预运行解锁 silver 准备局）：
    // 出生点 (-30,35) 距 0 号银鱼群基准中心 (-39,32) 仅约 9.49m，船停出生点会被动观察并使 uProgress uniform 残留非零。
    // 注意：fishSystem.reset() 恢复页面加载时 initialUnits 固定快照，且 stepObservation 在 boat.speed<=1.8 且群实时均值距船 <=10m 时立即累计；
    // gameplay-ui 只在 target && progress>0 时写 uProgress（环隐藏只改 visible 不清 uProgress），故开局首帧哪怕 1 帧 progress>0 都会永久残留非零。
    // 因此在正式开局前只读菜单态 school0 初始均值，若距出生点 <10.3m 则 page.reload() 重取随机初始快照（全程未进正式局，localStorage 从未被写入，
    // codex/ecology 键始终为 null）；均值距 >=10.3m 后才从经典模式开始自由远航，先采首帧做 R2 断言，再立即用真实鼠标自动航行去远湾泊位并 Space 刹停。
    const FISH_BASE_CENTERS_ECOA = [[-39, 32], [-4, 11], [5, 8], [10, -7], [-14, -11], [36, 7]];
    const START_XZ = [-30, 35];
    assert.equal(evidence.initialLocalStorage[CODEX_KEY] ?? null, null, '新 context 初始旧图鉴 codex 非 null');
    assert.equal(evidence.initialLocalStorage[ECOLOGY_KEY] ?? null, null, '新 context 初始生态存档非 null');

    const navModel = getNavModel();
    // Node 侧纯函数初筛泊位：waterClearAt（可航行边界、中心水深、1.6m 环水深、岛轮廓、栈桥、浮标）+ 2.5m 环水深 + 直线 segmentClear 航线。
    const berthCandidates = [];
    for (let mx = -44; mx <= 6; mx += 1) {
      for (let mz = 26; mz <= 54; mz += 1) {
        if (!navModel.waterClearAt(mx, mz)) continue;
        if (-groundHeightAt(mx, mz, NAV_ISLANDS) < 1.6) continue;
        let ringOk = true;
        for (let k = 0; k < 12; k++) {
          const a = k / 12 * Math.PI * 2;
          if (-groundHeightAt(mx + Math.cos(a) * 2.5, mz + Math.sin(a) * 2.5, NAV_ISLANDS) < 1.2) { ringOk = false; break; }
        }
        if (!ringOk) continue;
        const travel = Math.hypot(mx - START_XZ[0], mz - START_XZ[1]);
        if (travel < 16 || travel > 24) continue;
        const ds = FISH_BASE_CENTERS_ECOA.map(([cx, cz]) => Math.hypot(mx - cx, mz - cz));
        const minAll = Math.min(...ds);
        const dMin15 = Math.min(...ds.slice(1));
        if (minAll < 25 || dMin15 < 25 || dMin15 > 37) continue;
        if (!navModel.segmentClear(START_XZ[0], START_XZ[1], mx, mz)) continue;
        const score = Math.min(minAll, 36) * 2 - Math.abs(dMin15 - 31) * 2 - travel * 0.5;
        berthCandidates.push({ x: mx, z: mz, travel, minAllBase: minAll, min15Base: dMin15, baseDistances: ds, score });
      }
    }
    berthCandidates.sort((a, b) => b.score - a.score);
    assert.ok(berthCandidates.length >= 5, `纯函数初筛可用泊位候选不足：${berthCandidates.length}`);

    const menuPreScreenLog = [];
    let obs = null;
    let chosenPageD0Menu = null;
    for (let attempt = 0; attempt < 60; attempt++) {
      obs = guard.observe(await createObserver(page));
      const menuSample = await obs.sample({ storage: true });
      const d0Menu = Math.hypot(menuSample.schools[0].x - START_XZ[0], menuSample.schools[0].z - START_XZ[1]);
      menuPreScreenLog.push({ attempt, d0School0MeanToSpawn: d0Menu, school0Mean: [menuSample.schools[0].x, menuSample.schools[0].z], simTime: menuSample.simTime });
      if (d0Menu >= 10.3) {
        chosenPageD0Menu = d0Menu;
        assert.equal(menuSample.codexRaw, null, '菜单预筛时 codexRaw 非 null');
        assert.equal(menuSample.ecologyRaw, null, '菜单预筛时 ecologyRaw 非 null');
        break;
      }
      await obs.dispose(); obs = null;
      await page.reload();
      await page.waitForSelector('#loading', { hidden: true, timeout: 45000 });
      await page.waitForSelector('#menu-classic-toggle', { visible: true, timeout: 15000 });
    }
    assert.ok(obs && chosenPageD0Menu !== null, `60 次干净页面加载内未获得 school0 初始均值距出生点 >=10.3m 的开局：${JSON.stringify(menuPreScreenLog.slice(-5))}`);
    assert.equal(await page.evaluate(() => !('__pirateGame' in window)), true);

    // 正式 ECO-A 唯一开局：干净 context 从经典模式开始自由远航，首帧采样后立即做 R2 与零图鉴断言，再开始驾驶
    guard.step('moor-and-pre-event-采样', 120_000);
    await startClassicMode(page);
    await page.waitForSelector('#pause-button', { visible: true, timeout: 15000 });
    const postRestartSample = await obs.sample({ storage: true });
    assert.ok(postRestartSample.simTime >= 0 && postRestartSample.simTime < 1.0, `正式局开局首帧 simulationTime=${postRestartSample.simTime} 未接近 0`);
    assert.ok(postRestartSample.clock.minuteOfDay >= 569.5 && postRestartSample.clock.minuteOfDay <= 575, `正式局 minuteOfDay=${postRestartSample.clock.minuteOfDay} 未回到 09:30 附近`);
    assert.equal(postRestartSample.ring.visible, false);
    assert.equal(postRestartSample.ring.uProgress, 0, `正式局开局首帧 uProgress 非 0：${postRestartSample.ring.uProgress}`);
    assert.ok(Math.hypot(postRestartSample.boat[0] - START_XZ[0], postRestartSample.boat[1] - START_XZ[1]) < 0.01, '正式局船未在原出生点 (-30,35)');
    assert.equal(postRestartSample.ecologyRaw, null, '正式局开局出现生态记录');
    assert.equal(postRestartSample.codexRaw, null, '正式局开局 codexRaw 非 null（未预解锁任何鱼种）');
    assert.equal(postRestartSample.marker.visible, false);
    evidence.preRunPassiveDiscovery = {
      removed: true,
      mode: 'none-direct-fresh-menu-free-open-water-mooring',
      reason: '已彻底移除预运行解锁 silver 准备局；正式 ECO-A 在干净 localStorage 从经典模式开始自由远航（codexRaw 起始为 null），真实输入驶往远湾泊位停稳，全程零主动/被动观察，uProgress 恒 0。菜单态 school0 初始均值距出生点 >=10.3m 预筛仅用于避免开局首帧静止时 10m 观察圈擦边产生 uProgress 残留。',
      preRunActions: [],
      preRunCodexRaw: null,
      postRestartBoat: postRestartSample.boat,
      postRestartSimTime: postRestartSample.simTime,
      postRestartRing: postRestartSample.ring,
      scriptWroteLocalStorage: false,
      menuPreScreenReloads: menuPreScreenLog.length - 1,
      menuPreScreenLog,
    };

    let guardRunning = false;
    let guardTask = null;
    try {
      evidence.fishStructure = obs.structure;
      assert.deepEqual(obs.structure.schoolIds, [0, 1, 2, 3, 4, 5]);
      assert.equal(obs.structure.schoolStatusIds.length, 6);

      // 全程观察负向监控（从正式局首帧到自然结束后 reload 前连续采样）
      const observationGuard = [{
        simTime: postRestartSample.simTime, ringVisible: postRestartSample.ring.visible, ringProgress: postRestartSample.ring.uProgress,
        codexRaw: postRestartSample.codexRaw, minSchoolMeanDist: Math.min(...postRestartSample.schools.map(sc => Math.hypot(postRestartSample.boat[0] - sc.x, postRestartSample.boat[1] - sc.z))), source: 'postRestartSample',
      }];
      guardRunning = true;
      guardTask = guard.track((async () => {
        while (guardRunning) {
          const g = await obs.backgroundSample({ storage: true });
          observationGuard.push({
            simTime: g.simTime, ringVisible: g.ring.visible, ringProgress: g.ring.uProgress, codexRaw: g.codexRaw,
            minSchoolMeanDist: Math.min(...g.schools.map(sc => Math.hypot(g.boat[0] - sc.x, g.boat[1] - sc.z))),
          });
          await sleep(120);
        }
      })());

      // 用开局实测各群实时均值中心从初筛 shortlist 中复核选择最终目标泊位
      const liveDistAtBerth = p => postRestartSample.schools.map(sc => Math.hypot(p.x - sc.x, p.z - sc.z));
      let berth = null;
      for (const cand of berthCandidates) {
        const liveD = liveDistAtBerth(cand);
        const minLiveAll = Math.min(...liveD);
        const minLive15 = Math.min(...liveD.slice(1));
        if (minLiveAll >= 24 && minLive15 >= 25 && minLive15 <= 39) {
          berth = { ...cand, liveDistancesAtSelect: liveD, minLiveAllAtSelect: minLiveAll, minLive15AtSelect: minLive15 };
          break;
        }
      }
      assert.ok(berth, 'shortlist 中没有经开局实测群中心复核满足的泊位（minAll>=24, min15∈[25,39]）');
      assert.ok(berth.minAllBase >= 22 && berth.minLiveAllAtSelect >= 22, '目标泊位距各群距离未 >=22m');
      assert.ok(berth.minLive15AtSelect >= 24 && berth.minLive15AtSelect <= 40, '目标泊位最近 1–5 群实测距离不在 [24,40]');

      const mooringActions = [];
      const mooringSamples = [];
      let lastSpaceWall = 0, spaceBraked = false, fallbackStopUsed = false, minFishDistNearBerth = Infinity;
      const clickBerthPoint = async (tx, tz, label) => {
        const p = await obs.project(tx, tz);
        if (!p.inViewport || !p.hitCanvas) return false;
        await page.mouse.click(p.x, p.y);
        mooringActions.push({ action: label, wallMs: Date.now(), tx, tz, screenX: p.x, screenY: p.y });
        return true;
      };
      const firstClickOk = await clickBerthPoint(berth.x, berth.z, 'click-autoSail-to-berth');
      assert.ok(firstClickOk, `泊位目标不在视口 canvas 可点范围内：${JSON.stringify({ x: berth.x, z: berth.z })}`);
      // 若首击后自动目标未建立（极小概率），补一次真实点击
      await sleep(120);

      let prevSettleRef = null;
      let settledProof = null;
      let lastMoorSample = null;
      let reClicks = 0;
      let lastReClickWall = Date.now();
      while (true) {
        const s = await obs.sample({ storage: true });
        lastMoorSample = s;
        const bx = s.boat[0], bz = s.boat[1], speed = s.boat[3];
        const dTarget = Math.hypot(bx - berth.x, bz - berth.z);
        const schoolDists = s.schools.map(sc => Math.hypot(bx - sc.x, bz - sc.z));
        const minSchoolMeanD = Math.min(...schoolDists);
        mooringSamples.push({
          simTime: s.simTime, x: bx, z: bz, speed, dTarget, markerVisible: s.marker?.visible ?? null,
          ringVisible: s.ring.visible, uProgress: s.ring.uProgress, minSchoolMeanDist: minSchoolMeanD,
        });
        assert.ok(s.simTime < 13, `泊位停稳超时（simTime=${s.simTime} >= 13）：${JSON.stringify(mooringSamples.at(-1))}`);
        assert.equal(s.ring.uProgress, 0, `驶向/停泊泊位期间 uProgress 非 0：simTime=${s.simTime} uProgress=${s.ring.uProgress} d0=${schoolDists[0]}`);
        assert.equal(s.ring.visible, false, `驶向/停泊泊位期间观察环意外亮起：simTime=${s.simTime}`);
        assert.equal(s.codexRaw, null, `驶向/停泊泊位期间 codexRaw 被写入：${s.codexRaw}`);
        assert.equal(s.ecologyRaw, null, `11:00 前出现生态记录：simTime=${s.simTime}`);

        const nowW = Date.now();
        if (!spaceBraked) {
          if (!s.marker?.visible && dTarget > 1.5 && reClicks < 3 && nowW - lastReClickWall > 800 && s.simTime < 10.5) {
            await clickBerthPoint(berth.x, berth.z, 'click-autoSail-retry-to-berth');
            reClicks += 1;
            lastReClickWall = nowW;
          }
          const autoDoneNearBerth = !s.marker?.visible && dTarget <= 1.4;
          if (dTarget <= 1.2 || autoDoneNearBerth || s.simTime >= 11.4) {
            await page.keyboard.press('Space');
            lastSpaceWall = nowW;
            spaceBraked = true;
            fallbackStopUsed = dTarget > 1.5;
            mooringActions.push({ action: fallbackStopUsed ? 'Space-fallback-stop-by-simTime' : 'Space-clear-target-at-berth', wallMs: nowW, simTime: s.simTime, x: bx, z: bz, speed, dTarget });
          }
        } else {
          if (s.marker?.visible && nowW - lastSpaceWall > 400) {
            await page.keyboard.press('Space');
            lastSpaceWall = nowW;
            mooringActions.push({ action: 'Space-reassert-clear-marker', wallMs: nowW, simTime: s.simTime });
          }
          const cam = await obs.cameraSnapshot();
          const snap = { simTime: s.simTime, x: bx, z: bz, speed, markerVisible: s.marker?.visible ?? null, camPos: cam.position, schoolDists, minSchoolMeanD };
          if (speed < 0.03 && !snap.markerVisible) {
            if (!prevSettleRef) prevSettleRef = snap;
            else if (s.simTime - prevSettleRef.simTime >= 0.4) {
              const boatDrift = Math.hypot(bx - prevSettleRef.x, bz - prevSettleRef.z);
              const cameraDrift = Math.hypot(cam.position[0] - prevSettleRef.camPos[0], cam.position[1] - prevSettleRef.camPos[1], cam.position[2] - prevSettleRef.camPos[2]);
              if (boatDrift < 0.02 && cameraDrift < 0.02) {
                settledProof = { boatDrift, cameraDrift, pairSpanSimSec: s.simTime - prevSettleRef.simTime, refSimTime: prevSettleRef.simTime };
                break;
              }
              prevSettleRef = snap;
            }
          } else {
            prevSettleRef = null;
          }
          if (!settledProof && s.simTime >= 12.2) {
            assert.ok(minSchoolMeanD > 15, `接近 13s 兜底停稳点距群心过近：${minSchoolMeanD}`);
            const d15Near = Math.min(...schoolDists.slice(1));
            assert.ok(d15Near >= 15 && d15Near <= 45, '接近 13s 兜底停稳点最近 1–5 群不在 [15,45]');
          }
        }
        if (dTarget <= 2.5 || spaceBraked) {
          const pg = await obs.perfGate();
          if (minSchoolMeanD > 15) minFishDistNearBerth = Math.min(minFishDistNearBerth, pg.minFishDist);
        }
        await sleep(80);
      }

      // 船已停稳后用真实 HUD 按钮 #reset-camera（内部走 snapCamera）把 lerp 渐近相机精确吸附到 desired，
      // 消除逐帧 lerp 1-ULP 收敛残差，保证三性能窗口 camera deepEqual 逐位一致（不改任何相机/游戏对象）。
      await page.waitForSelector('#reset-camera', { visible: true, timeout: 5000 });
      await page.click('#reset-camera');
      mooringActions.push({ action: 'click-reset-camera-snap-for-bit-exact-steady-camera', wallMs: Date.now() });
      await sleep(150);
      const camAfterSnap = await obs.cameraSnapshot();
      const restGate = await obs.perfGate();
      const postSnapMoorSample = await obs.sample({ storage: false });
      lastMoorSample = postSnapMoorSample;
      assert.ok(postSnapMoorSample.boat[3] < 0.03 && postSnapMoorSample.marker.visible === false, '镜头吸附后船未保持静止/无标记');
      assert.equal(postSnapMoorSample.ring.uProgress, 0, '镜头吸附后 uProgress 非 0');
      const moorPos = [lastMoorSample.boat[0], lastMoorSample.boat[1]];
      const finalSchoolDists = lastMoorSample.schools.map(sc => Math.hypot(moorPos[0] - sc.x, moorPos[1] - sc.z));
      const finalBaseDistances = FISH_BASE_CENTERS_ECOA.map(([cx, cz]) => Math.hypot(moorPos[0] - cx, moorPos[1] - cz));
      const minFishDistAtStop = restGate.minFishDist;
      const nearest15AtRest = Math.min(...finalSchoolDists.slice(1));
      assert.ok(Math.min(...finalSchoolDists) > 15, `停稳泊位距实时群心均值未 >15m：${JSON.stringify(finalSchoolDists)}`);
      assert.ok(nearest15AtRest >= 15 && nearest15AtRest <= 45, `停稳泊位最近 1–5 群距离不在 [15,45]：${nearest15AtRest}`);
      assert.ok(lastMoorSample.marker.visible === false, '停稳后 markerVisible 非 false');
      assert.ok(lastMoorSample.boat[3] < 0.03, `停稳后船速未 <0.03：${lastMoorSample.boat[3]}`);
      assert.ok(evidence && lastMoorSample.simTime < 13);
      if (!fallbackStopUsed) assert.ok(Math.hypot(moorPos[0] - berth.x, moorPos[1] - berth.z) <= 1.5, '停稳点偏离目标泊位超过 1.5m');

      evidence.mooring = {
        method: 'real-input autoSail click + Space brake; pure-function waterClearAt/segmentClear shortlist + live school centers check',
        target: { x: berth.x, z: berth.z },
        position: { x: moorPos[0], z: moorPos[1] },
        boat: lastMoorSample.boat, // [x, z, heading, speed]
        positionErrorM: Math.hypot(moorPos[0] - berth.x, moorPos[1] - berth.z),
        distancesToBaseCenters: finalBaseDistances,
        liveSchoolDistancesAtStop: finalSchoolDists,
        minSchoolMeanDistanceAtStop: Math.min(...finalSchoolDists),
        nearest15SchoolDistanceAtStop: nearest15AtRest,
        minSingleFishDistanceAtStop: minFishDistAtStop,
        minSingleFishDistanceNearBerthObserved: Number.isFinite(minFishDistNearBerth) ? minFishDistNearBerth : minFishDistAtStop,
        minProjectedFishDistanceAtStop: restGate.minProjectedDist,
        settledSimTime: lastMoorSample.simTime,
        settledProof,
        cameraSnapAfterResetPosition: camAfterSnap.position,
        fallbackStopUsed,
        markerVisibleAtRest: lastMoorSample.marker.visible,
        uProgressAtRest: lastMoorSample.ring.uProgress,
        actions: mooringActions,
        driveSamples: mooringSamples,
        berthCandidatesCount: berthCandidates.length,
        school0MeanDistanceToSpawnAtMenu: chosenPageD0Menu,
      };

      const startSample = await obs.sample({ matrices: true });
      assert.equal(startSample.marker.visible, false);
      assert.equal(startSample.ring.uProgress, 0);
      evidence.boatSpawn = postRestartSample.boat;

      // 性能「事件前」窗口（远早于 11:00；simTime 5–20 区间起采，船在泊位全程不动）
      while ((await obs.sample({ storage: false })).simTime < 5) await sleep(150);
      const preQuiescence = await waitForPerfQuiescence(obs, { label: 'before', mustStartBySimTime: 19 });
      const baselineResourceEntries = await page.evaluate(() => ({
        paths: performance.getEntriesByType('resource').map(e => decodeURIComponent(new URL(e.name).pathname)),
        count: performance.getEntriesByType('resource').length,
      }));
      assert.ok(baselineResourceEntries.count < 200, `资源计时条目数接近 250 上限：${baselineResourceEntries.count}`);
      const baselinePathSet = new Set(baselineResourceEntries.paths.map(p => p.replace(/^\/+/, '')));
      const modelTexBaseline = [...baselinePathSet].filter(p => p.startsWith('models/') || p.startsWith('textures/'));
      const responseBaselineIndex = loadedResponses.length;

      const prePerf = summarizePerformanceWindow(await obs.samplePerformanceWindow({ warmupMs: 1000, collectMs: 5000, qualityName: evidence.environment.qualityName }));
      assert.ok(prePerf.post.simTime < 27, `before 性能窗口整体未在 11:00 触发前结束：post.simTime=${prePerf.post.simTime}（要求 <27）`);
      evidence.mooring.beforeWindowEndSimTime = prePerf.post.simTime;
      const afterPreResources = await page.evaluate(() => performance.getEntriesByType('resource').map(e => decodeURIComponent(new URL(e.name).pathname).replace(/^\/+/, '')));
      const newAfterPre = afterPreResources.filter(p => !baselinePathSet.has(p));

      // 基线非目标群锚点记录（事件触发前）
      const preEventSample = await obs.sample({ storage: true });
      const baselineAnchors = preEventSample.anchors.map(a => ({ x: a.x, z: a.z }));

      // 等待 11:00 自动触发（真实模拟时钟）
      let triggerSample = null;
      guard.step('event-trigger', 90_000);
      while (true) {
        const s = await obs.sample({ storage: true });
        if (s.eventAnchor) { triggerSample = s; break; }
        if (s.simTime > 33) throw new Error(`simTime=${s.simTime.toFixed(2)} 仍未触发 11:00 事件`);
        await sleep(60);
      }
      assert.ok(triggerSample, '等待事件触发超时');
      const eventAnchor = { ...triggerSample.eventAnchor };
      const targetSchoolId = eventAnchor.schoolId;
      assert.ok(Number.isInteger(targetSchoolId) && targetSchoolId >= 1 && targetSchoolId <= 5);
      assert.ok(triggerSample.gullOverride, '触发时海鸥覆盖参数未设置');
      const startTime = triggerSample.gullOverride.startTime; // eco-runtime setupStarted 记录的真实 simulationTime
      const triggerMinuteOfDay = triggerSample.clock.minuteOfDay;
      assert.ok(Math.abs(startTime - 30) <= 0.5, `触发 simulationTime=${startTime} 不在 30±0.5`);
      assert.ok(Math.abs(triggerSample.simTime - 30) <= 0.5, `触发 uniform simulationTime=${triggerSample.simTime} 不在 30±0.5`);
      assert.ok(Math.abs(triggerSample.simTime - startTime) < 0.1, `触发 uniform simulationTime=${triggerSample.simTime} 与 startTime=${startTime} 偏差过大`);
      assert.ok(triggerMinuteOfDay >= 659.9 && triggerMinuteOfDay <= 661.5, `触发 minuteOfDay=${triggerMinuteOfDay} 异常`);
      assert.ok(!triggerSample.hud.statusHidden && triggerSample.hud.statusText === '海面觅食潮 · 聚集', `触发 HUD 状态异常：${triggerSample.hud.statusText}`);
      assert.equal(triggerSample.ring.visible, false);
      assert.equal(triggerSample.ring.uProgress, 0, '11:00 触发时 uProgress 非 0');
      assert.equal(triggerSample.codexRaw, null, '11:00 触发时 codexRaw 非 null');

      evidence.trigger = {
        startTime, observedSimTime: triggerSample.simTime, minuteOfDay: triggerMinuteOfDay, clockText: triggerSample.hud.clockText,
        eventAnchor, targetSchoolId, expectedSpeciesId: SPECIES_BY_SCHOOL[targetSchoolId],
        statusText: triggerSample.hud.statusText,
      };
      const startShotMeta = await obs.sample({ storage: false });
      await page.screenshot({ path: resolve(shotDir, 'eco-event-start.png') });
      evidence.screenshots = { 'eco-event-start.png': { simTime: startShotMeta.simTime, statusText: startShotMeta.hud.statusText, statusHidden: startShotMeta.hud.statusHidden, elapsedSim: startShotMeta.simTime - startTime, minuteOfDay: startShotMeta.clock.minuteOfDay } };

      // 全程时间线后台采样（每 ~220ms 墙钟一次，覆盖三阶段与结束后）
      const timeline = [];
      let timelineRunning = true;
      const timelineTask = guard.track((async () => {
        while (timelineRunning) {
          const s = await obs.backgroundSample({ targetSchoolId, storage: true });
          const nonTargetDrift = s.anchors.reduce((max, a, idx) => idx === targetSchoolId ? max : Math.max(max, Math.hypot(a.x - baselineAnchors[idx].x, a.z - baselineAnchors[idx].z)), 0);
          const targetAnchor = s.anchors[targetSchoolId];
          const anchorDistToEvent = Math.hypot(targetAnchor.x - eventAnchor.x, targetAnchor.z - eventAnchor.z);
          timeline.push({
            simTime: s.simTime, elapsedSim: s.simTime - startTime, minuteOfDay: s.clock.minuteOfDay, clockText: s.hud.clockText,
            statusHidden: s.hud.statusHidden, statusText: s.hud.statusText, toastText: s.hud.toastHidden ? '' : s.hud.toastText,
            anchorDistToEvent, nonTargetDrift, maxHomeErr: s.maxHomeErr, maxInstanceErr: s.maxInstanceErr, fishMatHash: s.fishMatHash,
            eventAnchor: s.eventAnchor, gullOverride: s.gullOverride, anchors: s.anchors.map(a => ({ x: a.x, z: a.z })),
            gulls: s.gulls, ringVisible: s.ring.visible, ringProgress: s.ring.uProgress, codexRaw: s.codexRaw, ecologyRaw: s.ecologyRaw,
          });
          await sleep(200);
        }
      })());

      let gatheringShotSample, feedingShotSample, dispersalShotSample, pauseEvidence;
      try {
        // 等聚集阶段中段 [2,10] 拍聚集截图
        guard.step('gathering-采样', 45_000);
        while (true) {
          const s = await obs.sample({ storage: false });
          if (s.simTime - startTime >= 4) { gatheringShotSample = s; break; }
          await sleep(80);
        }
        assert.equal(gatheringShotSample.hud.statusText, '海面觅食潮 · 聚集');
        assert.ok(gatheringShotSample.simTime - startTime < 11);
        await page.screenshot({ path: resolve(shotDir, 'eco-phase-gathering.png') });

        // 暂停与恢复（聚集阶段中段，暂停 2.5–3 墙钟秒）
        guard.step('pause-and-resume', 35_000);
        await page.click('#pause-button');
        await page.waitForSelector('#pause-panel', { visible: true, timeout: 5000 });
        assert.equal(await page.$eval('#pause-panel', el => !el.hidden), true);
        const pauseSamples = [];
        for (let i = 0; i < 7; i++) {
          pauseSamples.push(await obs.sample({ matrices: true, storage: true }));
          if (i < 6) await sleep(420);
        }
        const firstPause = pauseSamples[0];
        const pauseFrozenChecks = pauseSamples.map((s, idx) => {
          assert.equal(s.simTime, firstPause.simTime, `暂停第 ${idx} 次 simulationTime 变化`);
          assert.equal(s.clock.minuteOfDay, firstPause.clock.minuteOfDay, '暂停 minuteOfDay 变化');
          assert.equal(s.hud.statusHidden, false, '暂停期间事件被取消/隐藏');
          assert.equal(s.hud.statusText, firstPause.hud.statusText);
          assert.deepEqual(s.eventAnchor, firstPause.eventAnchor, '暂停 eventAnchor 变化');
          assert.deepEqual(s.fishMatrices, firstPause.fishMatrices, '暂停鱼实例矩阵非逐位不变');
          assert.deepEqual(s.gullMatrices, firstPause.gullMatrices, '暂停海鸥矩阵非逐位不变');
          assert.equal(s.ecologyRaw, null, '暂停期间新增生态记录');
          return true;
        });
        await page.screenshot({ path: resolve(shotDir, 'eco-paused.png') });
        await page.click('#pause-resume');
        await page.waitForSelector('#pause-panel', { hidden: true, timeout: 5000 });
        const resumedFirst = await obs.sample({ storage: true });
        const resumeDelta = resumedFirst.simTime - firstPause.simTime;
        assert.ok(resumeDelta >= 0 && resumeDelta < 0.25, `恢复首读 simulationTime 跳变 ${resumeDelta}`);
        assert.ok(resumedFirst.eventAnchor && resumedFirst.eventAnchor.schoolId === targetSchoolId, '恢复后事件 targetSchoolId 改变');
        assert.ok(!resumedFirst.hud.statusHidden, '恢复后事件未继续');
        pauseEvidence = {
          pauseDurationWallMs: pauseSamples.at(-1).simTime - firstPause.simTime, // 应为 0
          wallSpanMsApprox: 6 * 420, samplesCount: pauseSamples.length, pauseFrozenAll: pauseFrozenChecks.every(Boolean),
          pausedSimTime: firstPause.simTime, resumedFirstSimTime: resumedFirst.simTime, resumeDeltaSimTime: resumeDelta,
          statusTextDuringPause: firstPause.hud.statusText, eventAnchorDuringPause: firstPause.eventAnchor,
          pausedScreenshot: 'eco-paused.png',
        };
        evidence.pauseResume = pauseEvidence;

        // 等待觅食阶段并拍截图
        guard.step('feeding-采样', 75_000);
        while (true) {
          const s = await obs.sample({ storage: false });
          if (s.simTime - startTime >= 14) { feedingShotSample = s; break; }
          await sleep(80);
        }
        assert.ok(feedingShotSample.simTime - startTime < 31, `觅食截图时刻越界 ${feedingShotSample.simTime - startTime}`);
        assert.equal(feedingShotSample.hud.statusText, '海面觅食潮 · 觅食');
        await page.screenshot({ path: resolve(shotDir, 'eco-phase-feeding.png') });

        // 性能「活动中」窗口（整体落在觅食阶段 [12,33) 内）
        guard.step('feeding-performance-采样', 85_000);
        while ((await obs.sample({ storage: false })).simTime - startTime < 14.6) await sleep(60);
        const duringQuiescence = await waitForPerfQuiescence(obs, { label: 'during', mustStartBySimTime: startTime + 23.5 });
        const duringPerf = summarizePerformanceWindow(await obs.samplePerformanceWindow({ warmupMs: 1000, collectMs: 5000, qualityName: evidence.environment.qualityName }));
        const afterDuringResources = await page.evaluate(() => performance.getEntriesByType('resource').map(e => decodeURIComponent(new URL(e.name).pathname).replace(/^\/+/, '')));
        const newAfterDuring = afterDuringResources.filter(p => !baselinePathSet.has(p));

        // 等待散去阶段并拍截图
        guard.step('dispersal-采样', 75_000);
        while (true) {
          const s = await obs.sample({ storage: false });
          if (s.simTime - startTime >= 34.5) { dispersalShotSample = s; break; }
          await sleep(80);
        }
        assert.ok(dispersalShotSample.simTime - startTime < 44.4, `散去截图时刻越界 ${dispersalShotSample.simTime - startTime}`);
        assert.equal(dispersalShotSample.hud.statusText, '海面觅食潮 · 散去');
        await page.screenshot({ path: resolve(shotDir, 'eco-phase-dispersal.png') });

        // 等待自然结束：getEventAnchor 清空 + HUD 隐藏 + 生态记录写入（同一帧原子发生）
        let endSample = null;
        guard.step('natural-end', 60_000);
        while (true) {
          const s = await obs.sample({ storage: true });
          if (s.eventAnchor === null && s.hud.statusHidden) { endSample = s; break; }
          if (s.simTime - startTime > 48) throw new Error('事件超过 45 模拟秒未自然结束');
          await sleep(30);
        }
        assert.ok(endSample, '等待自然结束超时');
        const endSimTime = endSample.simTime;
        const endMinuteOfDay = endSample.clock.minuteOfDay;
        await page.screenshot({ path: resolve(shotDir, 'eco-event-end.png') });
        evidence.screenshots['eco-phase-gathering.png'] = { simTime: gatheringShotSample.simTime, statusText: gatheringShotSample.hud.statusText, statusHidden: gatheringShotSample.hud.statusHidden, elapsedSim: gatheringShotSample.simTime - startTime, minuteOfDay: gatheringShotSample.clock.minuteOfDay };
        evidence.screenshots['eco-phase-feeding.png'] = { simTime: feedingShotSample.simTime, statusText: feedingShotSample.hud.statusText, statusHidden: feedingShotSample.hud.statusHidden, elapsedSim: feedingShotSample.simTime - startTime, minuteOfDay: feedingShotSample.clock.minuteOfDay };
        evidence.screenshots['eco-phase-dispersal.png'] = { simTime: dispersalShotSample.simTime, statusText: dispersalShotSample.hud.statusText, statusHidden: dispersalShotSample.hud.statusHidden, elapsedSim: dispersalShotSample.simTime - startTime, minuteOfDay: dispersalShotSample.clock.minuteOfDay };
        evidence.screenshots['eco-event-end.png'] = { simTime: endSimTime, statusText: endSample.hud.statusText, statusHidden: endSample.hud.statusHidden, elapsedSim: endSimTime - startTime, minuteOfDay: endMinuteOfDay, toastText: endSample.hud.toastText, toastHidden: endSample.hud.toastHidden };

        // 性能「事件后」窗口（事件自然结束之后，等待自然平静时段起采，仍在事件已结束的稳态里）
        guard.step('post-event-performance-采样', 115_000);
        const afterQuiescence = await waitForPerfQuiescence(obs, { label: 'after', mustStartBySimTime: null, timeoutMs: 90000 });
        const afterPerf = summarizePerformanceWindow(await obs.samplePerformanceWindow({ warmupMs: 1000, collectMs: 5000, qualityName: evidence.environment.qualityName }));
        const afterEndResources = await page.evaluate(() => performance.getEntriesByType('resource').map(e => decodeURIComponent(new URL(e.name).pathname).replace(/^\/+/, '')));
        const newAfterEnd = afterEndResources.filter(p => !baselinePathSet.has(p));
        evidence.performanceQuiescence = { before: preQuiescence, during: duringQuiescence, after: afterQuiescence };
        writeJson(resolve(outDir, '性能采样原始记录.json'), { scenario: 'ECO-A', windows: { before: prePerf, during: duringPerf, after: afterPerf }, quiescence: evidence.performanceQuiescence, newAfterPre, newAfterDuring, newAfterEnd });

        timelineRunning = false;
        await timelineTask;

        guard.step('verify-and-reload', 105_000);
        // ---- 断言汇总：独立复算 ----
        // 1) 结束时长与游戏时钟（11:00 -> 约 13:15，增量 135 游戏分钟）
        const durationSim = endSimTime - startTime;
        const minuteDelta = endMinuteOfDay - triggerMinuteOfDay;
        assert.ok(durationSim >= 44.95 && durationSim <= 45.25, `自然结束持续 simulationTime=${durationSim} 异常`);
        assert.ok(minuteDelta >= 134.5 && minuteDelta <= 135.5, `游戏时钟增量=${minuteDelta} 游戏分钟，期望约 135`);
        assert.ok(Math.abs(endMinuteOfDay - 795) <= 1.0, `结束时 minuteOfDay=${endMinuteOfDay} 不在 795±1.0`);
        assert.equal(endSample.hud.toastHidden, false);
        assert.equal(endSample.hud.toastText, '事件自然结束 · 未完成观察');
        assert.equal(endSample.gullOverride, null, '自然结束后 gullEventOverride 未清空');
        assert.ok(endSample.ecologyRaw !== null);

        // 时间线一致性、三阶段 HUD、鱼锚点收敛与 home/实例矩阵一致性、非目标群不受拉动
        const activeTimeline = timeline.filter(t => !t.statusHidden);
        assert.ok(activeTimeline.length > 100, `活动时间线样本过少：${activeTimeline.length}`);
        assert.ok(activeTimeline.every(t => t.eventAnchor && t.eventAnchor.schoolId === targetSchoolId));
        assert.ok(activeTimeline.every(t => t.maxHomeErr < 1e-6 && t.maxInstanceErr < 0.001), 'home 或实例矩阵与逻辑坐标不一致');
        const phaseRank = { '海面觅食潮 · 聚集': 0, '海面觅食潮 · 觅食': 1, '海面觅食潮 · 散去': 2 };
        const activeRanks = activeTimeline.map(t => phaseRank[t.statusText]);
        assert.ok(activeRanks.every(r => r !== undefined), '活动时间线出现未识别的 HUD 阶段文案');
        for (let i = 1; i < activeRanks.length; i++) {
          assert.ok(activeRanks[i] >= activeRanks[i - 1], `活动时间线阶段回跳：${activeTimeline[i - 1].statusText} -> ${activeTimeline[i].statusText}`);
        }
        assert.deepEqual([...new Set(activeRanks)], [0, 1, 2], '活动时间线未依次覆盖聚集/觅食/散去三阶段');
        assert.ok(timeline.some(t => t.statusHidden && t.eventAnchor === null));
        const maxNonTargetDrift = Math.max(...timeline.map(t => t.nonTargetDrift));
        assert.ok(maxNonTargetDrift < 0.05, `非目标群锚点被拉动：最大偏移 ${maxNonTargetDrift}`);

        const phaseCheck = (lo, hi, text) => {
          const list = timeline.filter(t => t.elapsedSim >= lo && t.elapsedSim <= hi);
          assert.ok(list.length > 0, `窗口 [${lo},${hi}] 无样本`);
          assert.ok(list.every(t => !t.statusHidden && t.statusText === text), `窗口 [${lo},${hi}] HUD 文案不恒为 ${text}`);
          return list.length;
        };
        evidence.phaseSampleCounts = {
          gathering: phaseCheck(0.5, 11.4, '海面觅食潮 · 聚集'),
          feeding: phaseCheck(12.6, 32.4, '海面觅食潮 · 觅食'),
          dispersal: phaseCheck(33.6, 44.4, '海面觅食潮 · 散去'),
        };

        const lateGathering = timeline.filter(t => t.elapsedSim >= 8 && t.statusHidden === false);
        const maxStableAnchorDist = Math.max(...lateGathering.map(t => t.anchorDistToEvent));
        assert.ok(maxStableAnchorDist < 0.1, `事件锚点未收敛锁定：稳定后最大距离 ${maxStableAnchorDist}`);
        const earlyAnchorDist = timeline.find(t => t.elapsedSim >= 0.3)?.anchorDistToEvent ?? null;
        assert.notEqual(activeTimeline[0].fishMatHash, activeTimeline.at(-1).fishMatHash, '事件期间鱼实例矩阵未随模拟推进');

        // 海鸥几何独立断言
        const maxNonEventResidual = Math.max(...timeline.map(t => Math.max(
          ellipseResidual(t.gulls[1][0], t.gulls[1][2], GULL_ROUTE_OF_INDEX[1]),
          ellipseResidual(t.gulls[4][0], t.gulls[4][2], GULL_ROUTE_OF_INDEX[4]),
        )));
        assert.ok(maxNonEventResidual < 0.02, `非事件海鸥 1/4 偏离路线椭圆：${maxNonEventResidual}`);

        const feedingGullSamples = timeline.filter(t => t.elapsedSim >= 13.2 && t.elapsedSim <= 31.8);
        assert.ok(feedingGullSamples.length >= 20, '觅食海鸥采样点不足');
        let maxOrbitRadiusErr = 0, maxAngleErr = 0;
        for (const t of feedingGullSamples) {
          for (const idx of EVENT_GULL_INDICES) {
            const [gx, , gz] = t.gulls[idx];
            const slot = idx === 0 ? 0 : idx === 2 ? 1 : 2;
            const r = Math.hypot(gx - eventAnchor.x, gz - eventAnchor.z);
            maxOrbitRadiusErr = Math.max(maxOrbitRadiusErr, Math.abs(r - 8));
            const expectedAngle = slot * (Math.PI * 2 / 3) + 0.5 * t.elapsedSim;
            maxAngleErr = Math.max(maxAngleErr, Math.abs(wrapPi(Math.atan2(gz - eventAnchor.z, gx - eventAnchor.x) - expectedAngle)));
          }
        }
        assert.ok(maxOrbitRadiusErr < 0.05, `觅食半径偏离 8 过大：${maxOrbitRadiusErr}`);
        assert.ok(maxAngleErr < 0.02, `觅食角度推进偏离 0.5 rad/s 公式：${maxAngleErr}`);
        // 三鸥相位差独立核对（以首帧为参考每鸥角度增量一致 / 角度持续递增）
        const firstFeed = feedingGullSamples[0], lastFeed = feedingGullSamples.at(-1);
        for (const idx of EVENT_GULL_INDICES) {
          const a0 = Math.atan2(firstFeed.gulls[idx][2] - eventAnchor.z, firstFeed.gulls[idx][0] - eventAnchor.x);
          const a1 = Math.atan2(lastFeed.gulls[idx][2] - eventAnchor.z, lastFeed.gulls[idx][0] - eventAnchor.x);
          assert.ok(Math.abs(wrapPi(wrapPi(a1 - a0) - 0.5 * (lastFeed.elapsedSim - firstFeed.elapsedSim))) < 0.02, `海鸥 ${idx} 角速度不符`);
        }

        // 聚集/散去精确混合公式独立复算（route 由事件前实测坐标反解 phaseOffset 后用独立弧长表推算）
        const routeSamplers = [0, 1, 2].map(buildIndependentRouteSampler);
        const preSim = preEventSample.simTime;
        const phaseOffsets = {};
        for (const idx of [0, 1, 2, 3, 4]) {
          const s = routeSamplers[GULL_ROUTE_OF_INDEX[idx]];
          const r = GULL_ROUTE_PARAMS[GULL_ROUTE_OF_INDEX[idx]];
          const theta0 = Math.atan2((preEventSample.gulls[idx][2] - r.cz) / r.rz, (preEventSample.gulls[idx][0] - r.cx) / r.rx);
          phaseOffsets[idx] = (((s.thetaToDistance(theta0) - 4 * preSim) / s.length) % 1 + 1) % 1;
        }
        let maxNonEventRouteModelPosErr = 0;
        for (const t of timeline) {
          for (const idx of [1, 4]) {
            const rp = independentRoutePoint(idx, phaseOffsets[idx], t.simTime, routeSamplers);
            maxNonEventRouteModelPosErr = Math.max(maxNonEventRouteModelPosErr, Math.hypot(t.gulls[idx][0] - rp.x, t.gulls[idx][2] - rp.z));
          }
        }
        assert.ok(maxNonEventRouteModelPosErr < 0.05, `非事件海鸥独立路线模型位置误差过大：${maxNonEventRouteModelPosErr}`);
        let maxGatherFormulaPosErr = 0, maxDispersalFormulaPosErr = 0, gatherFormulaCount = 0, dispersalFormulaCount = 0;
        for (const t of timeline) {
          if (!t.gullOverride) continue;
          for (const idx of EVENT_GULL_INDICES) {
            const slot = idx === 0 ? 0 : idx === 2 ? 1 : 2;
            const angle = slot * (Math.PI * 2 / 3) + 0.5 * t.elapsedSim;
            const ox = t.gullOverride.x + Math.cos(angle) * 8, oz = t.gullOverride.z + Math.sin(angle) * 8;
            const rp = independentRoutePoint(idx, phaseOffsets[idx], t.simTime, routeSamplers);
            if (t.elapsedSim >= 0.4 && t.elapsedSim <= 11.4) {
              const w = smoothStepIndependent(t.elapsedSim / 12);
              const ex = rp.x + (ox - rp.x) * w, ez = rp.z + (oz - rp.z) * w;
              maxGatherFormulaPosErr = Math.max(maxGatherFormulaPosErr, Math.hypot(t.gulls[idx][0] - ex, t.gulls[idx][2] - ez));
              gatherFormulaCount++;
            } else if (t.elapsedSim >= 33.5 && t.elapsedSim <= 44.85) {
              const w = smoothStepIndependent((t.elapsedSim - 33) / 12);
              const ex = ox + (rp.x - ox) * w, ez = oz + (rp.z - oz) * w;
              maxDispersalFormulaPosErr = Math.max(maxDispersalFormulaPosErr, Math.hypot(t.gulls[idx][0] - ex, t.gulls[idx][2] - ez));
              dispersalFormulaCount++;
            }
          }
        }
        assert.ok(gatherFormulaCount >= 30 && dispersalFormulaCount >= 30, '混合公式采样数不足');
        assert.ok(maxGatherFormulaPosErr < 0.05, `聚集混合公式位置偏差过大：${maxGatherFormulaPosErr}`);
        assert.ok(maxDispersalFormulaPosErr < 0.05, `散去混合公式位置偏差过大：${maxDispersalFormulaPosErr}`);

        // 对齐单启发式窗口指标：记录实测值并在公式末段收紧断言
        const earlyGatherMeanOrbitOffset = medianSorted(timeline.filter(t => t.elapsedSim >= 0.5 && t.elapsedSim <= 2.5)
          .flatMap(t => EVENT_GULL_INDICES.map(i => Math.abs(Math.hypot(t.gulls[i][0] - eventAnchor.x, t.gulls[i][2] - eventAnchor.z) - 8))));
        const lateGatherWindow = timeline.filter(t => t.elapsedSim >= 9 && t.elapsedSim <= 11.4)
          .flatMap(t => EVENT_GULL_INDICES.map(i => Math.abs(Math.hypot(t.gulls[i][0] - eventAnchor.x, t.gulls[i][2] - eventAnchor.z) - 8)));
        const lateGatherMaxOrbitOffset = Math.max(...lateGatherWindow);
        const veryLateGatherOffset = Math.max(...timeline.filter(t => t.elapsedSim >= 10.8 && t.elapsedSim <= 11.4)
          .flatMap(t => EVENT_GULL_INDICES.map(i => Math.abs(Math.hypot(t.gulls[i][0] - eventAnchor.x, t.gulls[i][2] - eventAnchor.z) - 8))));
        const lateGatherMedianOrbitOffset = medianSorted(lateGatherWindow);
        assert.ok(veryLateGatherOffset < 2.5 && lateGatherMedianOrbitOffset < earlyGatherMeanOrbitOffset, `聚集末段未明显靠近环绕圈：medianLate=${lateGatherMedianOrbitOffset}, veryLateMax=${veryLateGatherOffset}`);

        const docDispersalWindow = timeline.filter(t => t.elapsedSim >= 41.5 && t.elapsedSim <= 44.8);
        const docDispersalResidualMax = Math.max(...docDispersalWindow.flatMap(t => EVENT_GULL_INDICES.map(i => ellipseResidual(t.gulls[i][0], t.gulls[i][2], GULL_ROUTE_OF_INDEX[i]))));
        const lateDispersal = timeline.filter(t => t.elapsedSim >= 43.8 && t.elapsedSim <= 44.85);
        assert.ok(lateDispersal.length > 0, '散去末段无样本');
        const lateDispersalMaxResidual = Math.max(...lateDispersal.flatMap(t => EVENT_GULL_INDICES.map(i => ellipseResidual(t.gulls[i][0], t.gulls[i][2], GULL_ROUTE_OF_INDEX[i]))));
        // 散去末段主判据为上方精确混合公式位置误差 <0.05m（w→1 时收敛到路线）；椭圆弦近似残差如实记录不设经验死线，结束后残差 <0.02 由下方 immediateEndResiduals 硬断言。
        assert.ok(lateDispersalMaxResidual < 0.5, `散去末段位置异常偏离椭圆与混合轨道：${lateDispersalMaxResidual}`);
        evidence.gullGeometryChecks = {
          maxOrbitRadiusErr, maxAngleErr, maxNonEventResidual, phaseOffsets, maxNonEventRouteModelPosErr,
          maxGatherFormulaPosErr, maxDispersalFormulaPosErr, gatherFormulaCount, dispersalFormulaCount,
          earlyGatherMeanOrbitOffset, lateGatherMedianOrbitOffset, lateGatherWindowOrbitOffsetMax: lateGatherMaxOrbitOffset, veryLateGatherOrbitOffsetMax: veryLateGatherOffset,
          docDispersalWindowResidualMax41_5To44_8: docDispersalResidualMax, lateDispersalMaxResidual43_8To44_85: lateDispersalMaxResidual,
        };

        // 自然结束立即在默认椭圆上（无 2 秒过渡）
        const immediateEndResiduals = endSample.gulls.map(([x, , z], i) => ellipseResidual(x, z, GULL_ROUTE_OF_INDEX[i]));
        assert.ok(immediateEndResiduals.every(r => r < 0.02), `自然结束海鸥未立即回到默认路线：${immediateEndResiduals}`);

        // 生态存档持久化与旧图鉴无污染
        const ecoBeforeReload = assertEcologyRecord(endSample.ecologyRaw, { expectedOutcome: 'unobserved', expectedWitnessed: false, targetSchoolId });
        assert.equal(ecoBeforeReload.record.speciesId, evidence.trigger.expectedSpeciesId);
        const codexBefore = assertCodexSchemaClean(endSample.codexRaw, 'ECO-A');
        const responseCountBeforeReload = loadedResponses.length; // reload 重新拉取模型/贴图属于新文档加载，不计入事件窗口新增响应
        // 正式局全程（首帧 → 自然结束 → 事件后性能窗口 → reload 前）负向硬断言：零观察环、uProgress 恒 0、codexRaw 恒 null
        guardRunning = false;
        await guardTask;
        const guardViolations = observationGuard.filter(g => g.ringVisible !== false || g.ringProgress !== 0 || g.codexRaw !== null);
        assert.equal(guardViolations.length, 0, `ECO-A 正式局全程出现观察/图鉴写入：count=${guardViolations.length} first=${JSON.stringify(guardViolations[0])}`);
        assert.ok(observationGuard.length >= 100, `全程观察负向样本过少：${observationGuard.length}`);
        assert.ok(timeline.every(t => t.ringVisible === false && t.ringProgress === 0 && t.codexRaw === null), 'timeline 中出现 ringVisible/uProgress/codexRaw 非零或非 null');
        assert.equal(endSample.ring.uProgress, 0, '自然结束时 uProgress 非 0');
        assert.equal(endSample.codexRaw, postRestartSample.codexRaw, '自然结束 codexRaw 与开局不一致');
        assert.equal(endSample.codexRaw, null, '自然结束 codexRaw 非 null（发生了被动或主动发现）');
        const afterMoorGuard = observationGuard.filter(g => g.simTime >= evidence.mooring.settledSimTime);
        evidence.observationNegativeCheck = {
          totalGuardSamples: observationGuard.length, allRingVisibleFalse: true, allUProgressZero: true, allCodexRawNull: true,
          startSimTime: observationGuard[0].simTime, endSimTime: observationGuard.at(-1).simTime,
          minSchoolMeanDistAfterMooring: afterMoorGuard.length ? Math.min(...afterMoorGuard.map(g => g.minSchoolMeanDist)) : null,
        };
        await page.reload();
        await page.waitForSelector('#loading', { hidden: true, timeout: 45000 });
        await page.waitForSelector('#menu-classic-toggle', { visible: true, timeout: 15000 });
        assert.equal(await page.evaluate(() => !('__pirateGame' in window)), true);
        const afterReloadStorage = await localStorageSnapshot(page);
        assert.equal(afterReloadStorage[ECOLOGY_KEY], ecoBeforeReload.raw, '刷新后生态存档 raw 不一致');
        assert.deepEqual(JSON.parse(afterReloadStorage[ECOLOGY_KEY]), ecoBeforeReload.data, '刷新后生态存档字段不一致');
        assert.equal(afterReloadStorage[CODEX_KEY] ?? null, codexBefore.raw, '刷新后旧图鉴发生非预期改写');
        assert.equal(afterReloadStorage[CODEX_KEY] ?? null, null, '刷新后旧图鉴仍应为 null（全程未写入任何鱼种）');
        assertCodexSchemaClean(afterReloadStorage[CODEX_KEY] ?? null, 'ECO-A reload');

        // 性能硬断言与资源零新增核对
        const perfSummary = assertPerformanceWindows([prePerf, duringPerf, afterPerf]);
        assert.deepEqual(newAfterPre, [], '事件前窗口后出现新增资源');
        assert.deepEqual(newAfterDuring, [], '活动中窗口后出现新增资源');
        assert.deepEqual(newAfterEnd, [], '事件后窗口后出现新增资源');
        assert.equal(afterPreResources.length, baselineResourceEntries.count, '事件前窗口后 resource 条目总数增加（含同 URL 重复请求）');
        assert.equal(afterDuringResources.length, baselineResourceEntries.count, '活动中窗口后 resource 条目总数增加（含同 URL 重复请求）');
        assert.equal(afterEndResources.length, baselineResourceEntries.count, '事件后窗口后 resource 条目总数增加（含同 URL 重复请求）');
        const modelTexResponsesAfterBaseline = loadedResponses.slice(responseBaselineIndex, responseCountBeforeReload).filter(p => {
          const rel = p.replace(/^\/+/, '');
          return rel.startsWith('models/') || rel.startsWith('textures/') || rel.endsWith('.glb');
        });
        assert.deepEqual(modelTexResponsesAfterBaseline, [], '性能基线后新增模型/贴图网络响应');

        // 模型与贴图 SHA256 核对（补齐原 smoke 仅核对 assets/ 的缺口）
        assert.ok(modelTexBaseline.every(p => Boolean(build[p])), `部分已加载模型/贴图不在 dist manifest 中：${modelTexBaseline.filter(p => !build[p]).join(', ')}`);
        const modelTexFiles = [...modelTexBaseline];
        assert.ok(modelTexFiles.length >= 4, `已加载 models/textures 资源过少：${modelTexFiles.length}`);
        const modelTexHashes = [];
        for (const rel of modelTexFiles) {
          const resp = await fetch(new URL(rel, url));
          assert.equal(resp.status, 200, `fetch ${rel} 非 200`);
          const digest = sha256(Buffer.from(await resp.arrayBuffer()));
          assert.equal(digest, build[rel], `${rel} 浏览器加载内容 SHA256 与 dist manifest 不符`);
          modelTexHashes.push({ path: rel, sha256: digest, matched: true });
        }
        writeJson(resolve(manifestDir, '生产资源SHA256清单.json'), {
          generatedAt: new Date().toISOString(),
          distFileCount: Object.keys(build).length,
          distManifest: build,
          browserModelsAndTexturesVerified: modelTexHashes,
          baselineResourceCount: baselineResourceEntries.count,
          resourceCountAfterEndBeforeReload: afterEndResources.length,
          newResourcesAfterBaseline: newAfterEnd,
          newModelTextureResponsesAfterBaseline: modelTexResponsesAfterBaseline,
          originalSmokeAssetCheck: 'browser-smoke.mjs 原有 index.html + assets/ 逐文件 SHA256 循环原样保留并执行',
        });
        writeJson(resolve(outDir, '性能采样对照.json'), {
          scenario: 'ECO-A', viewport: [1280, 800], deviceScaleFactor: 1, qualityName: evidence.environment.qualityName,
          hardAssertionsPassed: true, deltas: perfSummary.deltas, fps: perfSummary.fps, qualityNames: perfSummary.qualityNames,
          windows: { before: prePerf, during: duringPerf, after: afterPerf },
        });

        evidence.performanceSummary = {
          fps: perfSummary.fps, deltas: perfSummary.deltas,
          ranges: Object.fromEntries([['before', prePerf], ['during', duringPerf], ['after', afterPerf]].map(([k, w]) => [k, w.ranges])),
          sceneCountsBefore: prePerf.fullAfter.scene, zeroInterferenceFlags: [prePerf.flags, duringPerf.flags, afterPerf.flags],
        };
        evidence.anchorAndGullSummary = {
          durationSim, minuteDelta, startTime, endSimTime, triggerMinuteOfDay, endMinuteOfDay,
          earlyAnchorDistToEvent: earlyAnchorDist, maxStableAnchorDistAfter8s: maxStableAnchorDist,
          maxHomeErr: Math.max(...activeTimeline.map(t => t.maxHomeErr)),
          maxInstanceErr: Math.max(...activeTimeline.map(t => t.maxInstanceErr)),
          maxNonTargetAnchorDrift: maxNonTargetDrift, maxNonEventGullResidual: maxNonEventResidual,
          maxFeedingOrbitRadiusErr: maxOrbitRadiusErr, maxFeedingAngleErrRad: maxAngleErr,
          lateGatherMaxOrbitOffset, lateDispersalMaxEllipseResidual: lateDispersalMaxResidual,
          immediateEndGullResiduals: immediateEndResiduals,
        };
        evidence.ecologyStorageBeforeReload = ecoBeforeReload.data;
        evidence.ecologyRawBeforeReload = ecoBeforeReload.raw;
        evidence.ecologyAfterReloadEqual = true;
        evidence.codexCheck = { keysBeforeReload: codexBefore.keys, afterReloadRaw: afterReloadStorage[CODEX_KEY] ?? null };
        // 时间线保留（含矩阵哈希、锚点、海鸥位置、HUD、生态 raw 于结束时点）
        evidence.timeline = timeline;
        evidence.pass = true;
        return evidence;
      } finally { timelineRunning = false; guardRunning = false; }
    } finally {
      guardRunning = false;
      if (guardTask) await Promise.allSettled([guardTask]);
      if (obs) await obs.dispose();
    }
  } catch (error) {
    try { writeJson(resolve(outDir, 'ECO-A证据.json'), { ...evidence, pass: false, error: errorInfo(error) }); } catch { /* 防止覆盖原异常 */ }
    throw error;
  }
}

// ============================== 场景 ECO-B ==============================
// 离线静态海图（只读源码中的岛屿中心/半径/轮廓算法与水文纯函数），用于在 Node 侧规划避开岛屿/栈桥/浮标的航线。
// 不在页面执行，不触碰任何运行时对象；坐标与 src/game/scene.js ISLANDS 一致。

const NAV_ISLANDS = Object.freeze([
  Object.freeze({ name: '主港岛', x: -22, z: 17, radius: 16, type: 'port' }),
  Object.freeze({ name: '珊瑚环礁', x: 18, z: 17, radius: 12, type: 'coral' }),
  Object.freeze({ name: '岩脊岛', x: 21, z: -19, radius: 14, type: 'rock' }),
  Object.freeze({ name: '棕榈沙洲', x: -56, z: 14, radius: 12, type: 'sand' }),
]);
const NAV_BUOYS = Object.freeze([
  { x: -4.0, z: 10.5 }, { x: -1.5, z: 10.2 }, { x: 1.0, z: 10.2 }, { x: 3.5, z: 10.5 },
]);

function segmentPointDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const len2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / len2));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

function obstacleRadiusAt(obstacle, dx, dz) {
  const angle = (Math.atan2(dz, dx) + Math.PI * 2) % (Math.PI * 2);
  const scaled = angle / (Math.PI * 2) * obstacle.outline.length;
  const i = Math.floor(scaled) % obstacle.outline.length;
  const j = (i + 1) % obstacle.outline.length;
  const b = scaled - Math.floor(scaled);
  const r0 = Math.hypot(obstacle.outline[i].x, obstacle.outline[i].z);
  const r1 = Math.hypot(obstacle.outline[j].x, obstacle.outline[j].z);
  return r0 + (r1 - r0) * b;
}

function buildNavigationModel() {
  const obstacles = NAV_ISLANDS.map((isl, index) => ({
    x: isl.x, z: isl.z,
    outline: createIslandOutline(isl.radius * 0.96, index + 3, 48, isl.type === 'port' ? 'port' : isl.type),
  }));
  // 真实碰撞参数（只读源码 boat.js / scene-art.js）：岛屿障碍 minDistance = outlineR + BOAT_COLLISION_MARGIN(2.0)，
  // 浮标半径 0.48 + BOAT_HULL_RADIUS(1.0) = 1.48m，栈桥 halfWidth 0.775 + 1.0 = 1.775m；搁浅回退阈值 BOAT_SAFE_DEPTH=0.4m，
  // 全速水深 BOAT_SHALLOW_DEPTH=1.3384m。旧模型在 2m 网格上叠加 2.8m/2.6m 大余量 + 全点 1.5m 水深，导致主港航道在 z=10 整行被封死，
  // A* 被迫绕主港岛西侧 ~150m 远路。现用 1m 网格 + 贴合真实碰撞余量的水深阈值（中心 ≥1.38m 保证全速，环向 1.6m 处 ≥1.05m 保证 smoothstep 航速系数 ≥0.74 且远高于 0.4m 回退线）。
  const OFF8 = Array.from({ length: 8 }, (_, k) => [Math.cos(k / 8 * Math.PI * 2) * 1.6, Math.sin(k / 8 * Math.PI * 2) * 1.6]);
  const makeClearFn = (centerDepth, ringDepth) => (x, z) => {
    if (!isNavigableWaterAt(x, z, NAV_ISLANDS)) return false; // 与 setPointerTarget 相同的可点击/边界门槛
    if (-groundHeightAt(x, z, NAV_ISLANDS) < centerDepth) return false;
    for (const [hx, hz] of OFF8) if (-groundHeightAt(x + hx, z + hz, NAV_ISLANDS) < ringDepth) return false;
    for (const o of obstacles) {
      const dx = x - o.x, dz = z - o.z;
      if (Math.hypot(dx, dz) < obstacleRadiusAt(o, dx, dz) + 2.5) return false;
    }
    for (const b of NAV_BUOYS) if (Math.hypot(x - b.x, z - b.z) < 1.75) return false;
    // 主港栈桥阻挡线段：halfWidth 0.775 + hull 1.0 = 1.775m，加 0.475m 余量取 2.25m
    if (segmentPointDist(x, z, -12.71, 17.1, -4.49, 17.1) < 2.25) return false;
    return true;
  };
  const waterClearAt = makeClearFn(1.38, 1.05);
  const waterClearNear = makeClearFn(1.15, 0.85);
  const CS = 1, X0 = -96, Z0 = -86, NX = 193, NZ = 173;
  const walk = new Uint8Array(NX * NZ);
  const walkNear = new Uint8Array(NX * NZ);
  for (let iz = 0; iz < NZ; iz++) {
    for (let ix = 0; ix < NX; ix++) {
      const idx = iz * NX + ix, wx = X0 + ix * CS, wz = Z0 + iz * CS;
      walk[idx] = waterClearAt(wx, wz) ? 1 : 0;
      walkNear[idx] = waterClearNear(wx, wz) ? 1 : 0;
    }
  }
  const toCell = (x, z) => [Math.max(0, Math.min(NX - 1, Math.round((x - X0) / CS))), Math.max(0, Math.min(NZ - 1, Math.round((z - Z0) / CS)))];
  const toWorld = (ix, iz) => [X0 + ix * CS, Z0 + iz * CS];
  const nearestCell = (x, z) => {
    const [cx, cz] = toCell(x, z);
    if (walk[cz * NX + cx]) return [cx, cz];
    for (let r = 1; r <= 8; r++) {
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          const nx = cx + dx, nz = cz + dz;
          if (nx >= 0 && nx < NX && nz >= 0 && nz < NZ && walk[nz * NX + nx]) return [nx, nz];
        }
      }
    }
    return null;
  };
  const gridWalkable = (x, z) => {
    const [ix, iz] = toCell(x, z);
    return walk[iz * NX + ix] === 1 && waterClearAt(x, z);
  };
  const segmentClearGrid = (grid, x1, z1, x2, z2, fish = null, minFishDist = 0, avoidPoints = []) => {
    const len = Math.hypot(x2 - x1, z2 - z1);
    const steps = Math.max(1, Math.ceil(len / 0.8));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps, x = x1 + (x2 - x1) * t, z = z1 + (z2 - z1) * t;
      const [ix, iz] = toCell(x, z);
      if (!grid[iz * NX + ix]) return false; // 平滑检查用预计算网格，避免 O(步数×9次地形噪声) 阻塞主线程
      if (fish && minFishDist > 0) {
        for (const [fx, fz] of fish) if (Math.hypot(x - fx, z - fz) < minFishDist) return false;
      }
      for (const ap of avoidPoints) if (segmentPointDist(ap.x, ap.z, x1, z1, x2, z2) < 3.2) return false;
    }
    return true;
  };
  const segmentClear = (x1, z1, x2, z2, fish = null, minFishDist = 0, avoidPoints = []) => segmentClearGrid(walk, x1, z1, x2, z2, fish, minFishDist, avoidPoints);
  const segmentNearClear = (x1, z1, x2, z2, fish = null, minFishDist = 0) => segmentClearGrid(walkNear, x1, z1, x2, z2, fish, minFishDist, []);
  const aStar = (startX, startZ, goalX, goalZ, fish, avoidPoints, penaltyGrid) => {
    const s = nearestCell(startX, startZ), g = nearestCell(goalX, goalZ);
    if (!s || !g) return null;
    const n = NX * NZ, gScore = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1), closed = new Uint8Array(n);
    const sid = s[1] * NX + s[0], gid = g[1] * NX + g[0];
    gScore[sid] = 0;
    // 二叉最小堆（消除旧线性扫描在重复入堆节点上的 O(N^2) 开销，防止 Node 单线程阻塞近 2 秒）
    const heapId = [sid], heapF = [0];
    const pushHeap = (id, f) => {
      let i = heapId.length;
      heapId.push(id); heapF.push(f);
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heapF[p] <= f) break;
        heapId[i] = heapId[p]; heapF[i] = heapF[p]; i = p;
      }
      heapId[i] = id; heapF[i] = f;
    };
    const popHeap = () => {
      const topId = heapId[0], topF = heapF[0];
      const lastId = heapId.pop(), lastF = heapF.pop();
      if (heapId.length) {
        let i = 0;
        const len = heapId.length;
        while (true) {
          let l = i * 2 + 1;
          if (l >= len) break;
          const r = l + 1;
          const m = (r < len && heapF[r] < heapF[l]) ? r : l;
          if (heapF[m] >= lastF) break;
          heapId[i] = heapId[m]; heapF[i] = heapF[m]; i = m;
        }
        heapId[i] = lastId; heapF[i] = lastF;
      }
      return { id: topId, f: topF };
    };
    const dirs = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [-1, -1, 1.414]];
    while (heapId.length) {
      const cur = popHeap();
      if (closed[cur.id]) continue;
      closed[cur.id] = 1;
      if (cur.id === gid) break;
      const cx = cur.id % NX, cz = Math.floor(cur.id / NX);
      const extra = penaltyGrid ? penaltyGrid[cur.id] : 0;
      for (const [dx, dz, c] of dirs) {
        const nx = cx + dx, nz = cz + dz;
        if (nx < 0 || nx >= NX || nz < 0 || nz >= NZ) continue;
        const nid = nz * NX + nx;
        if (closed[nid] || !walk[nid]) continue;
        if (dx && dz && (!walk[cz * NX + nx] || !walk[nz * NX + cx])) continue;
        const ng = gScore[cur.id] + c + extra;
        if (ng < gScore[nid]) {
          gScore[nid] = ng;
          prev[nid] = cur.id;
          const [gx, gz] = toWorld(nx, nz);
          pushHeap(nid, ng + Math.hypot(gx - goalX, gz - goalZ) / CS);
        }
      }
    }
    if (prev[gid] === -1 && sid !== gid) return null;
    const cells = [];
    for (let cur = gid; cur !== -1; cur = prev[cur]) cells.push([cur % NX, Math.floor(cur / NX)]);
    cells.reverse();
    const raw = [[startX, startZ], ...cells.map(([ix, iz]) => toWorld(ix, iz)), [goalX, goalZ]];
    const smooth = [raw[0]];
    let i = 0;
    while (i < raw.length - 1) {
      let j = raw.length - 1;
      while (j > i + 1) {
        if (segmentClear(raw[i][0], raw[i][1], raw[j][0], raw[j][1], fish, 6.2, avoidPoints)) break;
        j--;
      }
      smooth.push(raw[j]);
      i = j;
    }
    smooth.shift();
    return { waypoints: smooth.map(([x, z]) => ({ x, z })), cost: gScore[gid] };
  };
  const pathMinFishDist = (waypoints, boatX, boatZ, fish) => {
    let minD = Infinity, prevX = boatX, prevZ = boatZ;
    for (const w of waypoints) {
      for (const [fx, fz] of fish) minD = Math.min(minD, segmentPointDist(fx, fz, prevX, prevZ, w.x, w.z));
      prevX = w.x; prevZ = w.z;
    }
    return minD;
  };
  const planToSchool = ({ boatX, boatZ, centerX, centerZ, fishPos, avoidPoints = [] }) => {
    let candidates = [];
    for (const minAllowed of [6.0]) {
      candidates = [];
      for (const radius of [8.4, 7.8, 9.0, 7.2, 8.8]) {
        for (let k = 0; k < 48; k++) {
          const a = k / 48 * Math.PI * 2;
          const x = centerX + Math.cos(a) * radius, z = centerZ + Math.sin(a) * radius;
          if (!waterClearNear(x, z)) continue;
          if (!avoidPoints.every(ap => Math.hypot(x - ap.x, z - ap.z) > 4)) continue;
          let minFish = Infinity;
          for (const [fx, fz] of fishPos) minFish = Math.min(minFish, Math.hypot(x - fx, z - fz));
          if (minFish < minAllowed) continue;
          candidates.push({ x, z, distCenter: radius, minFish });
        }
      }
      if (candidates.length > 0) break;
    }
    // 优先船所在近侧停车位（不按远侧最大 minFish 优先，避免停车位绕到鱼群背面引起大掉头）
    candidates.sort((a, b) => (Math.hypot(a.x - boatX, a.z - boatZ) - a.minFish * 0.45) - (Math.hypot(b.x - boatX, b.z - boatZ) - b.minFish * 0.45));
    const shortlist = shortlistApproachPoints(candidates, boatX, boatZ);
    // 只在船与候选点包围盒（外扩 14m）内计算鱼群/坏点惩罚，毫秒级完成
    const penaltyGrid = new Float32Array(NX * NZ);
    const minBX = Math.min(boatX, ...shortlist.map(c => c.x)) - 14, maxBX = Math.max(boatX, ...shortlist.map(c => c.x)) + 14;
    const minBZ = Math.min(boatZ, ...shortlist.map(c => c.z)) - 14, maxBZ = Math.max(boatZ, ...shortlist.map(c => c.z)) + 14;
    const [x0i, z0i] = toCell(minBX, minBZ), [x1i, z1i] = toCell(maxBX, maxBZ);
    for (let iz = z0i; iz <= z1i; iz++) {
      for (let ix = x0i; ix <= x1i; ix++) {
        const idx = iz * NX + ix;
        if (!walk[idx]) continue;
        const wx = X0 + ix * CS, wz = Z0 + iz * CS;
        let extra = 0;
        for (const [fx, fz] of fishPos) { const d = Math.hypot(wx - fx, wz - fz); if (d < 6.2) extra += (6.2 - d) * 2.0; }
        for (const ap of avoidPoints) { const d = Math.hypot(wx - ap.x, wz - ap.z); if (d < 4.5) extra += (4.5 - d) * 20; }
        penaltyGrid[idx] = extra;
      }
    }
    let best = null;
    for (const cand of shortlist) {
      const path = aStar(boatX, boatZ, cand.x, cand.z, fishPos, avoidPoints, penaltyGrid);
      if (!path) continue;
      const minSegFish = pathMinFishDist(path.waypoints, boatX, boatZ, fishPos);
      // 用纯几何路径长度计分（不把惩罚格膨胀计入距离成本），防止为躲鱼阴影而绕 80m+ 大远路
      let pathLen = 0, px = boatX, pz = boatZ;
      for (const w of path.waypoints) { pathLen += Math.hypot(w.x - px, w.z - pz); px = w.x; pz = w.z; }
      const score = Math.min(minSegFish, 10.5) * 4 + cand.minFish * 2 - pathLen * 1.1 + (minSegFish >= 6.0 ? 10 : 0);
      if (!best || score > best.score) best = { goal: cand, waypoints: path.waypoints, minPathFishDist: minSegFish, pathLen, score };
    }
    return best;
  };
  return { waterClearAt, waterClearNear, segmentNearClear, segmentClear, planToSchool };
}
let cachedNavModel = null;
const getNavModel = () => (cachedNavModel ??= buildNavigationModel());

async function runEcoBOnce({ outDir, attemptNumber, attemptsLog }, { page, guard }) {
  const scope = `eco-b-attempt-${attemptNumber}`;
  const shotDir = resolve(outDir, '截图');
  const attemptRecord = { attemptNumber, scope, startedAt: new Date().toISOString(), result: 'running' };
  attemptsLog.push(attemptRecord);
  let obs = null;
  let trustedLogHandle = null;
  const driveTimeline = [];
  const inputActions = [];
  try {
    guard.step('prepare-drive', 65_000);
    // 只读被动事件监听：证明 Puppeteer 产生的鼠标/键盘输入 isTrusted === true（不挂 window，由闭包 handle 保存）
    trustedLogHandle = await page.evaluateHandle(() => {
      const records = [];
      document.addEventListener('pointerdown', e => { if (e.target?.id === 'game-canvas') records.push({ type: 'pointerdown', isTrusted: e.isTrusted, x: e.clientX, y: e.clientY, t: performance.now() }); }, true);
      document.addEventListener('keydown', e => { if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) records.push({ type: 'keydown', code: e.code, isTrusted: e.isTrusted, t: performance.now() }); }, true);
      document.addEventListener('keyup', e => { if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) records.push({ type: 'keyup', code: e.code, isTrusted: e.isTrusted, t: performance.now() }); }, true);
      return records;
    });
    const trustedSnapshot = async () => trustedLogHandle.evaluate(r => r);

    const env = await checkEnvironmentAt1280(page);
    assert.equal((await localStorageSnapshot(page))[ECOLOGY_KEY] ?? null, null);
    obs = guard.observe(await createObserver(page));
    getNavModel(); // 开局前在 Node 侧预热 1m 海图与 walk 网格（约 2s，避免游戏运行中首次构建阻塞）
    await startClassicMode(page);
    await page.waitForSelector('#pause-button', { visible: true, timeout: 15000 });
    await sleep(250);

    // 等待 11:00 自动触发
    let triggerSample = null;
    guard.step('event-trigger', 90_000);
    while (true) {
      const s = await obs.sample({ storage: true });
      if (s.eventAnchor) { triggerSample = s; break; }
      await sleep(80);
    }
    assert.ok(triggerSample, 'ECO-B 11:00 未触发');
    const targetSchoolId = triggerSample.eventAnchor.schoolId;
    const startTime = triggerSample.gullOverride.startTime;
    attemptRecord.trigger = { targetSchoolId, startTime, eventAnchor: triggerSample.eventAnchor, speciesExpected: SPECIES_BY_SCHOOL[targetSchoolId] };

    // 真实输入驾驶闭环：输出只走 page.mouse.click / page.keyboard.*，每步基于只读采样决策
    const navModel = getNavModel();
    const rejectedPoints = [];
    let heldKeys = new Set();
    const setKeys = async (nextCodes, reason) => {
      const next = new Set(nextCodes);
      for (const code of [...heldKeys]) {
        if (!next.has(code)) { await page.keyboard.up(code); inputActions.push({ tWall: Date.now(), action: 'keyboard.up', code, reason }); }
      }
      for (const code of next) {
        if (!heldKeys.has(code)) { await page.keyboard.down(code); inputActions.push({ tWall: Date.now(), action: 'keyboard.down', code, reason }); }
      }
      heldKeys = next;
    };
    const releaseAllKeys = async reason => { await setKeys([], reason); };
    let spaceBrakeCount = 0;
    const tapSpace = async reason => {
      spaceBrakeCount++;
      await releaseAllKeys(`space-before:${reason}`);
      await page.keyboard.press('Space');
      inputActions.push({ tWall: Date.now(), action: 'keyboard.press', code: 'Space', reason });
    };
    const clickWorldPoint = async (point, reason) => {
      await releaseAllKeys('before-mouse-click');
      const p = await obs.project(point.x, point.z);
      if (!p.inViewport || !p.hitCanvas) {
        inputActions.push({ tWall: Date.now(), action: 'mouse.click.skipped-not-canvas', world: [point.x, point.z], projection: p, reason });
        return { clicked: false, reason: 'not-canvas' };
      }
      await page.mouse.click(p.x, p.y);
      inputActions.push({ tWall: Date.now(), action: 'mouse.click', x: p.x, y: p.y, world: [point.x, point.z], reason });
      await sleep(70);
      const after = await obs.sample({ storage: false });
      const markerResponded = Boolean(after.marker?.visible && Math.hypot(after.marker.x - point.x, after.marker.z - point.z) < 1.5);
      inputActions.push({ tWall: Date.now(), action: 'verify-target-response', world: [point.x, point.z], markerVisible: after.marker?.visible ?? null, markerXZ: after.marker ? [after.marker.x, after.marker.z] : null, markerResponded });
      return { clicked: true, markerResponded };
    };

    let outcome = null, lastBrakeWall = 0;
    let path = null, pathSeq = 0, wpIndex = 0, lastClickedWp = -1, lastClickWall = 0, lastReplanWall = 0, lastLocalClickWall = 0;
    let lowSpeedSimAccum = 0, lastLoopSim = null, stuckRecoveryCount = 0;
    let progressRef = null, noProgressSim = 0;
    let velX = 0, velZ = 0, headingVelocity = 0, prevBoat = null;
    const maxDriveEndElapsed = 42.0; // 必须在 45 秒自然结束前完成
    // 两阶段真人式驾驶状态机：approach（宏观航渡 + 近距短跳/主动提前 Space 刹停） ↔ hold（静默观察保持）
    let drivePhase = 'approach';
    let holdBadSim = 0, holdEnterCount = 0, holdExitCount = 0, evadeCount = 0;
    let holdPhaseMarkerVisibleCount = 0, maxSpeedInHold = 0;
    let parkTarget = null, parkTargetSim = -10, nextClickAllowedWall = 0, lastEvadeWall = 0;

    const minFishAtPoint = (x, z, units, tAhead = 0) => {
      let m = Infinity;
      for (const u of units) m = Math.min(m, Math.hypot(x - (u.x + u.vx * tAhead), z - (u.z + u.vz * tAhead)));
      return m;
    };
    const segmentMinFishAt = (x1, z1, x2, z2, units, tAhead = 0) => {
      let m = Infinity;
      for (const u of units) m = Math.min(m, segmentPointDist(u.x + u.vx * tAhead, u.z + u.vz * tAhead, x1, z1, x2, z2));
      return m;
    };

    guard.step('drive-and-observe', 110_000);
    while (true) {
      let s = await obs.sample({ targetSchoolId, storage: true });
      // 观察环一旦亮起，第一时间 Space 清掉任何残余自动航行目标并重新只读采样，确保观察窗口内 markerVisible 恒为 false
      if (s.ring.visible && (s.marker?.visible || heldKeys.size > 0)) {
        await tapSpace('ring-visible-immediate-clear-target');
        s = await obs.sample({ targetSchoolId, storage: true });
      }
      const bx = s.boat[0], bz = s.boat[1], speed = s.boat[3];
      const school = s.schools[targetSchoolId];
      const distCenter = Math.hypot(bx - school.x, bz - school.z);
      const fishPos = s.targetUnits.map(u => [u.x, u.z]);
      const minFishDist = fishPos.reduce((m, [fx, fz]) => Math.min(m, Math.hypot(bx - fx, bz - fz)), Infinity);
      const threatR = 4.6 + Math.min(Math.abs(speed) * 0.35, 3);
      const elapsed = s.simTime - startTime;
      const stepSim = lastLoopSim === null ? 0 : Math.max(0, s.simTime - lastLoopSim);
      lastLoopSim = s.simTime;

      if (prevBoat && stepSim > 0.015) {
        const ivx = (bx - prevBoat.x) / stepSim, ivz = (bz - prevBoat.z) / stepSim;
        velX = velX * 0.45 + ivx * 0.55;
        velZ = velZ * 0.45 + ivz * 0.55;
        headingVelocity = Math.atan2(Math.sin(s.boat[2] - prevBoat.heading), Math.cos(s.boat[2] - prevBoat.heading)) / stepSim;
      }
      prevBoat = { x: bx, z: bz, heading: s.boat[2] };

      if (drivePhase === 'hold' && s.marker?.visible) holdPhaseMarkerVisibleCount++;
      driveTimeline.push({
        simTime: s.simTime, elapsed, boat: s.boat, distCenter, minFishDist, alert: school.alert, flee: school.flee,
        ringVisible: s.ring.visible, uProgress: s.ring.uProgress, statusHidden: s.hud.statusHidden,
        markerVisible: s.marker?.visible, markerXZ: s.marker ? [s.marker.x, s.marker.z] : null, hasEcologyRecord: s.ecologyRaw !== null,
        phase: drivePhase,
      });

      if (s.ecologyRaw !== null || (s.eventAnchor === null && s.hud.statusHidden)) {
        outcome = s.ecologyRaw ? JSON.parse(s.ecologyRaw).eventRecords?.[0]?.outcome ?? 'unknown' : 'unknown';
        break;
      }
      if (!s.hud.toastHidden && s.hud.toastText === '鱼群惊散 · 未记录成功目击') { outcome = 'disrupted-toast'; break; }
      if (elapsed > maxDriveEndElapsed) { outcome = 'timeout-driving'; break; }

      const nowWall = Date.now();
      // 松油滑行轨迹（DRAG=2.4 m/s² 线性减速，d(t)=v*t-1.2*t²，停止距离 v²/4.8）
      let dirX = velX, dirZ = velZ;
      const vLen = Math.hypot(dirX, dirZ);
      if (vLen < 0.05) { dirX = Math.sin(s.boat[2]); dirZ = Math.cos(s.boat[2]); }
      else { dirX /= vLen; dirZ /= vLen; }
      const coastDistAt = t => Math.max(0, speed * Math.min(t, speed / 2.4) - 1.2 * Math.min(t, speed / 2.4) ** 2);
      const ptAt = t => ({ x: bx + dirX * coastDistAt(t), z: bz + dirZ * coastDistAt(t) });
      const stopPt = ptAt(10), p10 = ptAt(1.0), p15 = ptAt(1.5);
      const stopT = Math.min(2.0, speed / 2.4);
      const stopDistCenter = Math.hypot(stopPt.x - school.x, stopPt.z - school.z);
      const stopMinFish = minFishAtPoint(stopPt.x, stopPt.z, s.targetUnits, stopT * 0.5);
      const predMinFish10 = minFishAtPoint(p10.x, p10.z, s.targetUnits, 1.0);
      const predMinFish15 = minFishAtPoint(p15.x, p15.z, s.targetUnits, 1.5);

      // 0) 最高优先级：鱼逼近威胁圈（alert 即惊散）时立即 Space 清 autoTarget + 短促真实 WASD 脱离，绝不靠点击逃逸留新标记。
      //    保持阶段船靠水阻停稳（threatR→4.6m），阈值随船速收紧，避免鱼群正常巡游摆动触发无谓惊扰。
      const evadeNearMargin = drivePhase === 'hold' ? Math.max(5.12, threatR + 0.45) : Math.max(5.65, threatR + 0.55);
      const evadePredMargin = drivePhase === 'hold' ? 5.05 : 5.55;
      const evadeStopMargin = drivePhase === 'hold' ? 4.95 : 5.45;
      const evadeNeed = (distCenter <= 12 || minFishDist < 12) && (
        minFishDist < evadeNearMargin
        || predMinFish10 < evadePredMargin
        || stopMinFish < evadeStopMargin
      );
      if (evadeNeed) {
        if (nowWall - lastEvadeWall < 300) { await sleep(30); continue; }
        await tapSpace('fish-danger-clear-target');
        path = null;
        const bestEsc = chooseSafeEscape({ boat: s.boat, velocity: { x: velX, z: velZ }, headingVelocity, units: s.targetUnits,
          waterClear: (x, z) => navModel.waterClearNear(x, z) });
        lastEvadeWall = Date.now();
        nextClickAllowedWall = Date.now() + 520;
        if (bestEsc) {
          evadeCount++;
          const codes = bestEsc.codes;
          inputActions.push({ tWall: nowWall, action: 'keyboard-evade-burst', target: bestEsc.target, codes, minFishDist, predictedMargin: bestEsc.minMargin });
          await setKeys(codes, 'fish-evade-burst');
          await sleep(230);
          await releaseAllKeys('fish-evade-burst-end');
          await tapSpace('fish-evade-after-burst');
        }
        await sleep(35);
        continue;
      }

      // 2) 静默观察保持阶段：绝不点鼠标、不按油门；仅自然水阻减速完成观察。滞回退出（环隐藏且连续 0.8s 不满足条件）。
      if (drivePhase === 'hold') {
        if (s.marker?.visible) {
          await tapSpace('hold-residual-marker-clear');
          await sleep(45);
          continue;
        }
        maxSpeedInHold = Math.max(maxSpeedInHold, speed);
        const obsConditionsOk = speed <= 1.8 && distCenter <= 9.8 && school.alert === 0 && school.flee === 0;
        holdBadSim = obsConditionsOk ? 0 : holdBadSim + stepSim;
        if (s.eventAnchor !== null && !s.ring.visible && holdBadSim >= 0.8 && (distCenter > 9.8 || speed > 1.8)) {
          drivePhase = 'approach';
          holdExitCount++;
          holdBadSim = 0;
          parkTarget = null;
          nextClickAllowedWall = nowWall + 250;
          inputActions.push({ tWall: nowWall, action: 'phase-hold-exit', boat: [bx, bz], speed, distCenter });
        } else {
          await sleep(45);
          continue;
        }
      }

      // 进入保持阶段的准入：距中心 ≤8.9、船速 ≤1.35，鱼净距与滑行终点均留足余量；刚亮环不能绕过准入。
      const canEnterHold = s.eventAnchor !== null && school.alert === 0 && school.flee === 0
        && canHoldObservation({ distance: distCenter, speed, minFish: minFishDist,
          stopDistance: stopDistCenter, stopFish: stopMinFish, predictedFish: predMinFish10 });
      const stoppedNearRing = s.eventAnchor !== null && school.alert === 0 && school.flee === 0
        && distCenter >= 4.8 && distCenter <= 8.9 && speed <= 0.8 && minFishDist >= 5.8 && stopMinFish >= 5.5;
      const ringQuietKeep = s.ring.visible && s.eventAnchor !== null && school.alert === 0 && school.flee === 0
        && drivePhase === 'hold' && speed <= 1.8 && distCenter <= 10 && minFishDist >= 5.0;
      if (canEnterHold || stoppedNearRing || ringQuietKeep) {
        if (s.marker?.visible || speed > 0.35 || heldKeys.size > 0) await tapSpace('enter-hold-clear-target');
        drivePhase = 'hold';
        holdEnterCount++;
        holdBadSim = 0;
        path = null; parkTarget = null;
        inputActions.push({ tWall: nowWall, action: 'phase-hold-enter', boat: [bx, bz], speed, distCenter, minFishDist, ringVisible: s.ring.visible });
        await sleep(45);
        continue;
      }

      // 接近限速：仅在近鱼区（距群心 ≤14.5m 或距鱼 ≤14.5m）限速 ≤1.78 m/s；远距航渡保持 4.5 m/s 高效接近。
      const nearZone = distCenter <= 14.5 || minFishDist < 14.5;
      if (nearZone && speed > 1.78) {
        if (nowWall - lastBrakeWall > 200) {
          lastBrakeWall = nowWall;
          await tapSpace('near-zone-speed-brake');
          path = null;
        }
        nextClickAllowedWall = Math.max(nextClickAllowedWall, Date.now() + 260);
        await sleep(45);
        continue;
      }

      if (speed < 0.45) lowSpeedSimAccum += stepSim; else lowSpeedSimAccum = 0;
      if (!progressRef || Math.hypot(bx - progressRef.x, bz - progressRef.z) > 2.0 || s.ring.visible) {
        progressRef = { x: bx, z: bz }; noProgressSim = 0;
      } else noProgressSim += stepSim;

      // 3) 宏观航线接近（距群心 >14.5m 且鱼净距 ≥14.5m）：粘性 A* 路径 + 沿折线弧长前瞻 11m 点击，长距离平顺巡航。
      if (distCenter > 14.5 && minFishDist >= 14.5) {
        const goalOutOfRange = path && Math.hypot(path.goal.x - school.x, path.goal.z - school.z) > 11.0;
        const needPlan = !path || wpIndex >= path.waypoints.length || goalOutOfRange
          || (lowSpeedSimAccum >= 3.5 && nowWall - lastReplanWall > 2000);
        if (needPlan && nowWall - lastReplanWall > 800) {
          if (goalOutOfRange || lowSpeedSimAccum >= 3.5 || !path) path = null;
          const planned = navModel.planToSchool({ boatX: bx, boatZ: bz, centerX: school.x, centerZ: school.z, fishPos, avoidPoints: [] });
          lastReplanWall = nowWall;
          if (planned && planned.waypoints.length) {
            path = { ...planned, id: ++pathSeq };
            wpIndex = 0;
            lastClickedWp = -1;
            inputActions.push({ tWall: nowWall, action: 'plan-path', pathId: path.id, goal: planned.goal, waypoints: planned.waypoints, minPathFishDist: planned.minPathFishDist });
            lowSpeedSimAccum = 0;
          } else {
            inputActions.push({ tWall: nowWall, action: 'plan-path-none' });
          }
        }

        if (path && wpIndex < path.waypoints.length) {
          const wps = path.waypoints;
          let w = wps[wpIndex];
          let dW = Math.hypot(bx - w.x, bz - w.z);
          while (wpIndex < wps.length - 1) {
            w = wps[wpIndex];
            const next = wps[wpIndex + 1];
            const passed = (bx - w.x) * (next.x - w.x) + (bz - w.z) * (next.z - w.z) > 0;
            dW = Math.hypot(bx - w.x, bz - w.z);
            if (dW <= 3.2 || (passed && navModel.segmentClear(bx, bz, next.x, next.z))) wpIndex++;
            else break;
          }
          // 沿剩余航点折线取弧长 ~11m 处作为平滑前瞻点（避免 2m 小航点造成频繁转向减速与重复点击）
          let px = bx, pz = bz, rem = 11;
          let lookPt = { x: wps.at(-1).x, z: wps.at(-1).z };
          for (let i = wpIndex; i < wps.length; i++) {
            const segL = Math.hypot(wps[i].x - px, wps[i].z - pz);
            if (segL >= rem) { const f = rem / Math.max(segL, 1e-6); lookPt = { x: px + (wps[i].x - px) * f, z: pz + (wps[i].z - pz) * f }; break; }
            rem -= segL; px = wps[i].x; pz = wps[i].z;
          }
          if (!navModel.waterClearNear(lookPt.x, lookPt.z) || !navModel.segmentClear(bx, bz, lookPt.x, lookPt.z)) {
            const wNow = wps[Math.min(wpIndex, wps.length - 1)];
            lookPt = { x: (bx + wNow.x) * 0.5, z: (bz + wNow.z) * 0.5 };
          }
          // 每 1.5s 朝 11m 前瞻点续点一次，让 autoSail 持续保持高油门平顺巡航（不会因旧 marker 残留而断油停船）
          const shouldClick = nowWall >= nextClickAllowedWall && nowWall - lastClickWall > 1500 && !s.ring.visible;
          if (shouldClick) {
            const res = await clickWorldPoint(lookPt, 'click-route-lookahead');
            lastClickWall = Date.now();
            if (res.clicked && !res.markerResponded) {
              path = null;
              lastReplanWall = -1e9;
              nextClickAllowedWall = Date.now() + 500;
              await sleep(50);
              continue;
            }
          }
        }

        if (noProgressSim >= 8 && !s.ring.visible) {
          const awayX = bx - (-22), awayZ = bz - 17;
          const codes = [];
          if (Math.abs(awayX) > 1) codes.push(awayX > 0 ? 'KeyD' : 'KeyA');
          if (Math.abs(awayZ) > 1) codes.push(awayZ > 0 ? 'KeyS' : 'KeyW');
          await setKeys(codes.slice(0, 2), 'no-progress-manual-drive');
          stuckRecoveryCount++;
          inputActions.push({ tWall: Date.now(), action: 'stuck-recovery', count: stuckRecoveryCount, boat: [bx, bz], keys: codes.slice(0, 2) });
          await sleep(600);
          await releaseAllKeys('stuck-recovery-end');
          noProgressSim = 0;
          progressRef = null;
          lowSpeedSimAccum = 0;
          path = null;
          lastReplanWall = -1e9;
        }
        await sleep(50);
        continue;
      }

      // 4) 近距短跳接近（distCenter ≤14.5 或 minFishDist <14.5）：
      //    车位围绕稳定锚点取半径 8.0–8.6m（均值中心距离控制在 6.4–9.2m），优先选当前鱼净距最大、船所在近侧的点，
      //    车位缓存 ~1.1 模拟秒防止逐帧抖动换点；每次短跳 ≤3.2m 并提前 Space 刹停，点击与取消走廊用滞回阈值避免自我打断。
      const anchorPt = s.anchors?.[targetSchoolId] ?? { x: school.x, z: school.z };
      const pickBestPark = () => {
        let best = null;
        for (const radius of [8.0, 8.3, 8.6]) {
          for (let k = 0; k < 36; k++) {
            const a = k / 36 * Math.PI * 2;
            const tx = anchorPt.x + Math.cos(a) * radius, tz = anchorPt.z + Math.sin(a) * radius;
            if (!navModel.waterClearNear(tx, tz)) continue;
            const dC = Math.hypot(tx - school.x, tz - school.z);
            if (dC < 6.4 || dC > 9.2) continue;
            const minFAtT = minFishAtPoint(tx, tz, s.targetUnits, 0);
            const minFSeg = segmentMinFishAt(bx, bz, tx, tz, s.targetUnits, 0);
            const nearSideDot = distCenter > 1e-3 ? ((bx - school.x) * (tx - school.x) + (bz - school.z) * (tz - school.z)) / (distCenter * dC) : 1;
            const score = minFAtT * 5.0 + nearSideDot * 8.0 + Math.min(minFSeg, 9) * 1.2
              - Math.hypot(tx - bx, tz - bz) * 1.1 - Math.abs(dC - 8.0) * 2.5;
            if (!best || score > best.score) best = { x: tx, z: tz, score, minFAtT };
          }
        }
        return best;
      };

      const dParkOld = parkTarget ? Math.hypot(parkTarget.x - bx, parkTarget.z - bz) : Infinity;
      if (!parkTarget || s.simTime - parkTargetSim > 1.1 || dParkOld < 1.3) {
        const nextPark = pickBestPark();
        if (nextPark && (!parkTarget || s.simTime - parkTargetSim > 1.1 || dParkOld < 1.3)) {
          parkTarget = { x: nextPark.x, z: nextPark.z };
          parkTargetSim = s.simTime;
        }
      }
      if (!parkTarget) { await sleep(50); continue; }

      const dPark = Math.hypot(parkTarget.x - bx, parkTarget.z - bz);
      const makeHop = len => {
        const L = Math.min(len, dPark);
        return { x: bx + (parkTarget.x - bx) / Math.max(dPark, 1e-6) * L, z: bz + (parkTarget.z - bz) / Math.max(dPark, 1e-6) * L };
      };
      // hopClickOk：发车门槛；hopKeepOk：已发车保持门槛（更宽，滞回防止鱼轻摆导致自我取消）
      const hopClickOk = hp => navModel.waterClearNear(hp.x, hp.z)
        && navModel.segmentNearClear(bx, bz, hp.x, hp.z, null, 0)
        && minFishAtPoint(hp.x, hp.z, s.targetUnits, 0) >= 5.6
        && segmentMinFishAt(bx, bz, hp.x, hp.z, s.targetUnits, 0) >= Math.min(5.55, minFishDist - 0.02);
      const hopKeepOk = hp => navModel.waterClearNear(hp.x, hp.z)
        && minFishAtPoint(hp.x, hp.z, s.targetUnits, 0) >= 5.25
        && segmentMinFishAt(bx, bz, hp.x, hp.z, s.targetUnits, 0) >= Math.min(5.2, minFishDist - 0.05);

      if (s.marker?.visible) {
        const distToMarker = Math.hypot(s.marker.x - bx, s.marker.z - bz);
        const markerCorridorSafe = hopKeepOk({ x: s.marker.x, z: s.marker.z });
        const brakeTrigger = distToMarker <= Math.max(0.9, speed * 0.6) // 接近短跳落点提前刹停
          || speed > 1.62 // 近鱼区限速主动 Space 刹车
          || minFishDist < 5.75 // 鱼群游近时立即清目标停船
          || !markerCorridorSafe; // 当前 marker 走廊明显不安全时取消 autoTarget
        if (brakeTrigger && nowWall - lastBrakeWall > 180) {
          lastBrakeWall = nowWall;
          await tapSpace('short-hop-early-brake');
          nextClickAllowedWall = Date.now() + 240;
          await sleep(45);
          continue;
        }
        await sleep(45); // 短跳正常低速执行中：不重设目标、不干扰方向
        continue;
      }

      // marker 已清空：等船速降到 ≤1.3 且冷却结束后再评估下一跳；落点依次尝试 3.2m / 2.2m / 1.4m
      let hopPt = null;
      for (const L of [3.2, 2.2, 1.4]) {
        const cand = makeHop(L);
        if (hopClickOk(cand)) { hopPt = cand; break; }
      }
      if (hopPt && speed <= 1.3 && nowWall >= nextClickAllowedWall && nowWall - lastLocalClickWall > 560) {
        lastLocalClickWall = Date.now();
        lastClickWall = lastLocalClickWall;
        const res = await clickWorldPoint(hopPt, 'near-short-hop');
        if (res.clicked && !res.markerResponded) {
          rejectedPoints.push({ x: hopPt.x, z: hopPt.z });
          parkTarget = null;
          await tapSpace('hop-rejected-clear-target');
          nextClickAllowedWall = Date.now() + 300;
        }
      } else if (!hopPt) {
        parkTarget = null; // 走廊暂不安全，下轮重选车位
        nextClickAllowedWall = Date.now() + 350;
      }
      await sleep(45);
    }
    guard.step('read-observation-outcome', 45_000);
    await releaseAllKeys('event-terminal');

    // 读取终态详情（若惊散也完整记录现场供制作人复核）
    const terminalSample = await obs.sample({ targetSchoolId, storage: true });
    const terminalStorage = await localStorageSnapshot(page);
    attemptRecord.driveEnd = {
      outcome, simTime: terminalSample.simTime, elapsed: terminalSample.simTime - startTime,
      toastText: terminalSample.hud.toastText, toastHidden: terminalSample.hud.toastHidden,
      statusHidden: terminalSample.hud.statusHidden, eventAnchor: terminalSample.eventAnchor,
      boat: terminalSample.boat, ecologyRaw: terminalSample.ecologyRaw, codexRaw: terminalSample.codexRaw,
      rejectedPointCount: rejectedPoints.length, stuckRecoveryCount,
      spaceBrakeCount, holdEnterCount, holdExitCount, evadeCount, holdPhaseMarkerVisibleCount, maxSpeedInHold,
    };

    const trustedEvents = await trustedSnapshot();
    await trustedLogHandle.dispose();
    trustedLogHandle = null;
    assert.ok(trustedEvents.length > 0, '未采集到任何真实输入事件');
    assert.ok(trustedEvents.every(e => e.isTrusted === true), '存在 isTrusted=false 的非真实输入事件');

    if (outcome !== 'quiet' || terminalSample.ecologyRaw === null || terminalSample.hud.toastHidden) {
      // 把失败现场落盘后由上层决定是否重试（disrupted 允许在全新 context 重试）
      const failDir = resolve(outDir, '失败尝试');
      mkdirSync(failDir, { recursive: true });
      const shotName = `eco-b-attempt-${attemptNumber}-fail.png`;
      await within(5_000, '观察失败截图', () => page.screenshot({ path: resolve(shotDir, shotName) })).catch(error => {
        attemptRecord.failureScreenshotError = errorInfo(error);
      });
      attemptRecord.result = outcome === 'quiet' ? 'unexpected-toast-state' : 'failed';
      attemptRecord.failureDetail = { outcome, storage: terminalStorage, failureScreenshot: shotName };
      attemptRecord.driveTimelineSampleCount = driveTimeline.length;
      attemptRecord.driveTimeline = driveTimeline.filter((_, i) => i % 2 === 0 || driveTimeline[i].ringVisible);
      attemptRecord.inputActions = inputActions;
      attemptRecord.trustedEventsSummary = { count: trustedEvents.length, allTrusted: true };
      writeJson(resolve(failDir, `ECO-B-attempt-${attemptNumber}.json`), attemptRecord);
      const err = new Error(`ECO-B 第 ${attemptNumber} 次尝试未成功观察：outcome=${outcome}`);
      err.isEcoBAttemptFailure = true;
      err.attemptRecord = attemptRecord;
      throw err;
    }

    assert.equal(terminalSample.hud.toastText, '观察成功 · 已记录目击', `成功 toast 文案不符：${terminalSample.hud.toastText}`);
    assert.equal(terminalSample.hud.statusHidden, true);
    assert.equal(terminalSample.eventAnchor, null);
    const clearSimTime = terminalSample.simTime;
    await page.screenshot({ path: resolve(shotDir, 'eco-quiet-success.png') });

    // 成功路径后海鸥约 2 秒平滑回归路线椭圆（cleanUpOverrides 对 quiet 调 clearGullEventOverride）
    const returnTimeline = [];
    guard.step('gull-return', 30_000);
    while (true) {
      const s = await obs.sample({ storage: true });
      const elapsedSinceClear = s.simTime - clearSimTime;
      returnTimeline.push({
        simTime: s.simTime, elapsedSinceClear,
        residuals: s.gulls.map(([x, , z], i) => ellipseResidual(x, z, GULL_ROUTE_OF_INDEX[i])),
        positions: s.gulls, gullOverride: s.gullOverride, ecologyRaw: s.ecologyRaw,
      });
      if (elapsedSinceClear >= 3.2) break;
      await sleep(70);
    }
    const earlyReturnResidual = medianSorted(returnTimeline.filter(t => t.elapsedSinceClear >= 0.15 && t.elapsedSinceClear <= 0.9)
      .flatMap(t => EVENT_GULL_INDICES.map(i => t.residuals[i])));
    const afterReturnMaxResidual = Math.max(...returnTimeline.filter(t => t.elapsedSinceClear >= 2.5)
      .flatMap(t => EVENT_GULL_INDICES.map(i => t.residuals[i])));
    assert.ok(afterReturnMaxResidual < 0.02, `quiet 后 2.5 秒海鸥未回到路线椭圆：${afterReturnMaxResidual}`);
    assert.ok(returnTimeline.every(t => t.residuals[1] < 0.02 && t.residuals[4] < 0.02), 'quiet 返回期间非事件鸥偏离路线');
    assert.ok(returnTimeline.every(t => t.ecologyRaw === terminalSample.ecologyRaw), '等待海鸥返回期间生态记录被重复改写');
    guard.step('verify-and-reload', 100_000);

    // 观察环 uProgress 单调增长序列：取结束前最后一段连续可见且 uProgress>0 的样本（排除途中对其它鱼群的旧观察残值）
    let lastRingIdx = -1;
    for (let i = driveTimeline.length - 1; i >= 0; i--) {
      if (driveTimeline[i].ringVisible && driveTimeline[i].uProgress > 0) { lastRingIdx = i; break; }
    }
    assert.ok(lastRingIdx >= 0, '终态前未找到观察环可见样本');
    let startRingIdx = lastRingIdx;
    while (startRingIdx > 0) {
      const prev = driveTimeline[startRingIdx - 1];
      const cur = driveTimeline[startRingIdx];
      // 桥接 ≤3 帧的瞬时 ringVisible 抖动（前提 uProgress 无回落），不跨过真实观察中断/衰减段
      if (prev.ringVisible && prev.uProgress > 0 && prev.uProgress <= cur.uProgress + 1e-9) { startRingIdx--; continue; }
      if (!prev.ringVisible) {
        let gapEnd = startRingIdx - 1, gapLen = 0;
        while (gapEnd >= 0 && !driveTimeline[gapEnd].ringVisible && gapLen <= 3) { gapEnd--; gapLen++; }
        const beforeGap = gapEnd >= 0 ? driveTimeline[gapEnd] : null;
        if (beforeGap && gapLen >= 1 && gapLen <= 3 && beforeGap.ringVisible && beforeGap.uProgress > 0
          && beforeGap.uProgress <= driveTimeline[startRingIdx].uProgress + 1e-9
          && driveTimeline[startRingIdx].simTime - beforeGap.simTime < 0.25) {
          startRingIdx = gapEnd;
          continue;
        }
      }
      break;
    }
    const ringSamples = driveTimeline.slice(startRingIdx, lastRingIdx + 1).filter(t => t.ringVisible);
    assert.ok(ringSamples.length >= 15, `连续观察环可见样本过少：${ringSamples.length}`);
    let nonMonotonicCount = 0;
    for (let i = 1; i < ringSamples.length; i++) {
      if (ringSamples[i].uProgress < ringSamples[i - 1].uProgress - 1e-9) nonMonotonicCount++;
    }
    assert.equal(nonMonotonicCount, 0, `观察环 uProgress 出现回落（非单调）：${nonMonotonicCount} 次`);
    assert.ok(ringSamples[0].uProgress < 0.4, `首次捕获 uProgress 偏大，疑似跳变：${ringSamples[0].uProgress}`);
    assert.ok(ringSamples.at(-1).uProgress > 0.6, `结束前最大 uProgress 偏小：${ringSamples.at(-1).uProgress}`);
    const ringSpanSim = ringSamples.at(-1).simTime - ringSamples[0].simTime;
    const observedSpanSim = terminalSample.simTime - ringSamples[0].simTime;
    assert.ok(observedSpanSim >= 2.35, `从观察环开始到 quiet 的模拟时长不足：${observedSpanSim}（连续环跨度 ${ringSpanSim}）`);
    assert.ok(ringSamples.every(t => t.alert === 0 && t.flee === 0), '观察环期间目标群出现 alert/flee');
    assert.ok(ringSpanSim >= 2.3, `连续观察环内模拟时长跨度不足 2.3s：${ringSpanSim}`);
    const progressSpanSec = (ringSamples.at(-1).uProgress - ringSamples[0].uProgress) * 2.5;
    assert.ok(Math.abs(progressSpanSec - ringSpanSim) <= Math.max(0.2, ringSpanSim * 0.12), `uProgress 对应观察时长 ${progressSpanSec} 与环内 simTime 跨度 ${ringSpanSim} 不吻合`);
    const maxObservedSpeedDuringRing = Math.max(...ringSamples.map(t => Math.abs(t.boat[3])));
    const maxDistCenterDuringRing = Math.max(...ringSamples.map(t => t.distCenter));
    assert.ok(maxObservedSpeedDuringRing <= 1.8 && maxDistCenterDuringRing <= 10);
    // 加强的驾驶内部过程断言（不放宽任何结果断言）：保持阶段及最终观察环窗口内绝不留存自动航行 marker
    const holdPhaseMarkerVisibleInRingCount = ringSamples.filter(t => t.markerVisible).length;
    assert.equal(holdPhaseMarkerVisibleCount, 0, `保持阶段采样到 markerVisible=true：${holdPhaseMarkerVisibleCount} 次`);
    assert.equal(holdPhaseMarkerVisibleInRingCount, 0, `观察环窗口内 markerVisible=true：${holdPhaseMarkerVisibleInRingCount} 次`);

    const ecoSaved = assertEcologyRecord(terminalSample.ecologyRaw, { expectedOutcome: 'quiet', expectedWitnessed: true, targetSchoolId });
    assert.equal(ecoSaved.record.speciesId, SPECIES_BY_SCHOOL[targetSchoolId]);
    const codexSaved = assertCodexSchemaClean(terminalSample.codexRaw, 'ECO-B quiet');

    // 多等数秒确认不重复写入
    await sleep(3500);
    const afterExtraWait = await localStorageSnapshot(page);
    assert.equal(afterExtraWait[ECOLOGY_KEY], ecoSaved.raw, '保存后多等数秒生态记录被追加或改写');

    // page.reload 后读回一致且仍只有一条
    await page.reload();
    await page.waitForSelector('#loading', { hidden: true, timeout: 45000 });
    await page.waitForSelector('#menu-classic-toggle', { visible: true, timeout: 15000 });
    assert.equal(await page.evaluate(() => !('__pirateGame' in window)), true);
    const afterReload = await localStorageSnapshot(page);
    assert.equal(afterReload[ECOLOGY_KEY], ecoSaved.raw, 'ECO-B 刷新后生态存档不一致');
    assert.deepEqual(JSON.parse(afterReload[ECOLOGY_KEY]).eventRecords, ecoSaved.data.eventRecords);
    assertCodexSchemaClean(afterReload[CODEX_KEY] ?? null, 'ECO-B reload');
    assert.equal(attemptRecord.result, 'running');
    attemptRecord.result = 'pass';

    return {
      scenario: 'ECO-B', pass: true, environment: env, attemptNumber,
      trigger: attemptRecord.trigger,
      inputSummary: {
        method: 'Puppeteer CDP 真实输入：page.mouse.click（自动航行点击水面）+ page.keyboard.down/up/press（Space/WASD 减速刹停）',
        actionCount: inputActions.length, clickCount: inputActions.filter(a => a.action === 'mouse.click').length,
        keyboardEventCount: inputActions.filter(a => a.action.startsWith('keyboard')).length,
        trustedEventCount: trustedEvents.length, allTrustedEvents: true,
        rejectedPointCount: rejectedPoints.length, stuckRecoveryCount,
        spaceBrakeCount, holdEnterCount, holdExitCount, evadeCount,
        holdPhaseMarkerVisibleCount, holdPhaseMarkerVisibleInRingCount,
        maxSpeedWhileRingVisible: maxObservedSpeedDuringRing, maxSpeedInHold,
      },
      inputActions, trustedEvents,
      toastAtSuccess: terminalSample.hud.toastText,
      ringProgressEvidence: {
        visibleSampleCount: ringSamples.length, nonMonotonicCount, firstProgress: ringSamples[0].uProgress,
        lastProgress: ringSamples.at(-1).uProgress, maxProgress: Math.max(...ringSamples.map(t => t.uProgress)),
        ringSpanSimSeconds: ringSpanSim, spanSimSeconds: observedSpanSim, progressSpanSec,
        maxObservedSpeed: maxObservedSpeedDuringRing, maxDistCenter: maxDistCenterDuringRing,
        sequence: ringSamples.map(t => ({ simTime: t.simTime, uProgress: t.uProgress, boatSpeed: t.boat[3], distCenter: t.distCenter, minFishDist: t.minFishDist, alert: t.alert, flee: t.flee })),
      },
      gullReturnAfterQuiet: { earlyReturnMedianResidual: earlyReturnResidual, afterReturnMaxResidual, timeline: returnTimeline },
      ecologyBeforeReload: ecoSaved.data, ecologyRawBeforeReload: ecoSaved.raw,
      ecologyUnchangedAfterExtraWait: true, ecologyAfterReloadEqual: true,
      codexCheck: { savedKeys: codexSaved.keys, afterReloadRaw: afterReload[CODEX_KEY] ?? null },
      driveTimeline,
    };
  } catch (error) {
    try {
      mkdirSync(resolve(outDir, '失败现场'), { recursive: true });
      writeJson(resolve(outDir, '失败现场', `ECO-B-attempt-${attemptNumber}-diagnostics.json`), {
        attemptNumber, scope, message: error.message, stack: error.stack,
        driveTimeline, inputActionsTail: inputActions.slice(-120),
      });
    } catch { /* 诊断落盘失败不覆盖原始异常 */ }
    if (!error.isEcoBAttemptFailure) {
      attemptRecord.result = 'error';
      attemptRecord.error = error.message;
    }
    throw error;
  } finally {
    if (trustedLogHandle) await Promise.allSettled([trustedLogHandle.dispose()]);
    await obs?.dispose().catch(() => {});
  }
}

async function runScenarioEcoB(options) {
  const { outDir } = options;
  const attemptsLog = [];
  const maxAttempts = 3;
  const totalDeadline = performance.now() + ECO_SCOPE_MS.B;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const passResult = await runEcoScope({ ...options, phase: 'B', attempt, attempts: attemptsLog, totalDeadline }, opened =>
        runEcoBOnce({ outDir, attemptNumber: attempt, attemptsLog }, opened));
      passResult.attemptsSummary = attemptsLog.map(a => ({
        attemptNumber: a.attemptNumber, result: a.result, trigger: a.trigger,
        driveEnd: a.driveEnd ?? null, failureReason: a.failureDetail?.outcome ?? null,
      }));
      writeJson(resolve(outDir, 'ECO-B证据.json'), passResult);
      return passResult;
    } catch (error) {
      if (!error.isEcoBAttemptFailure || error.ecoCleanupUnverified || attempt === maxAttempts || performance.now() >= totalDeadline) {
        try { writeJson(resolve(outDir, 'ECO-B证据.json'), { scenario: 'ECO-B', pass: false, attemptsSummary: attemptsLog, finalError: error.message }); } catch { /* 不掩盖原异常 */ }
        throw error;
      }
      console.log(`[ECO-B] 第 ${attempt} 次尝试失败（${error.message}），在全新干净 context 重试`);
    }
  }
  try { writeJson(resolve(outDir, 'ECO-B证据.json'), { scenario: 'ECO-B', pass: false, attemptsSummary: attemptsLog, finalError: '重试次数耗尽仍未通过' }); } catch { /* 不掩盖原异常 */ }
  throw new Error('ECO-B 重试次数耗尽仍未通过');
}

// ============================== 场景 ECO-C ==============================
async function runScenarioEcoC({ outDir }, { page, guard }) {
  const evidence = { scenario: 'ECO-C', startedAt: new Date().toISOString() };
  try {
    guard.step('prepare-isolation', 55_000);
    await checkEnvironmentAt1280(page);
    evidence.initialLocalStorage = await localStorageSnapshot(page);
    assert.equal(evidence.initialLocalStorage[ECOLOGY_KEY] ?? null, null);
    const obs = guard.observe(await createObserver(page));
    try {
      const isolationChecks = [];
      const checkIsolation = (s, phase) => {
        const residuals = s.gulls.map(([x, , z], i) => ellipseResidual(x, z, GULL_ROUTE_OF_INDEX[i]));
        isolationChecks.push({
          phase, simTime: s.simTime, minuteOfDay: s.clock.minuteOfDay, clockText: s.hud.clockText,
          statusHidden: s.hud.statusHidden, statusText: s.hud.statusText,
          anchorIsNull: s.eventAnchor === null, maxGullResidual: Math.max(...residuals), ecologyRaw: s.ecologyRaw,
          trailHidden: s.hud.trailHidden, trailClock: s.hud.trailClock, trailName: s.hud.trailName, challengeHidden: s.hud.challengeHidden,
        });
        assert.ok(s.hud.statusHidden && s.hud.statusText === '', `${phase} #eco-event-status 未隐藏/非空：${s.hud.statusText}`);
        assert.equal(s.eventAnchor, null, `${phase} 非自由巡航出现了事件鱼群锚点`);
        assert.ok(residuals.every(r => r < 0.02), `${phase} 海鸥偏离默认路线椭圆：${residuals}`);
        assert.equal(s.ecologyRaw, null, `${phase} 非自由巡航写入了 ${ECOLOGY_KEY}`);
      };

      // 1) 挑战模式：09:30 自然推进跨过 11:00（至少 simTime ≥ 34 且 minuteOfDay ≥ 666）
      guard.step('challenge-cross-anchor', 110_000);
      await startVoyageActivity(page, 'challenge');
      await page.waitForSelector('#challenge-hud', { visible: true, timeout: 10000 });
      const challengeFirstClock = await page.$eval('#eco-clock', el => el.textContent);
      while (true) {
        const s = await obs.sample({ storage: true });
        checkIsolation(s, 'challenge');
        if (s.simTime >= 34 && s.clock.minuteOfDay >= 666) break;
        if (s.hud.pauseHidden === false) throw new Error('挑战模式意外暂停');
        await sleep(110); // ≤ 200ms 采样间隔
      }
      const challengeLast = await page.evaluate(() => ({ clock: document.querySelector('#eco-clock').textContent, statusHidden: document.querySelector('#eco-event-status').hidden }));
      evidence.challenge = {
        startClockText: challengeFirstClock, endClockText: challengeLast.clock,
        sampleCountInWindow: isolationChecks.filter(c => c.phase === 'challenge').length,
        minSimTimeCovered: Math.min(...isolationChecks.filter(c => c.phase === 'challenge').map(c => c.simTime)),
        maxSimTimeCovered: Math.max(...isolationChecks.filter(c => c.phase === 'challenge').map(c => c.simTime)),
        minMinuteOfDayCovered: Math.min(...isolationChecks.filter(c => c.phase === 'challenge').map(c => c.minuteOfDay)),
        maxMinuteOfDayCovered: Math.max(...isolationChecks.filter(c => c.phase === 'challenge').map(c => c.minuteOfDay)),
        challengeHudVisible: true, ecoStatusAlwaysHidden: true, maxGullResidual: Math.max(...isolationChecks.map(c => c.maxGullResidual)),
      };
      assert.ok(evidence.challenge.minSimTimeCovered < 30 && evidence.challenge.maxSimTimeCovered >= 34, '挑战模式未完整覆盖跨过 11:00 触发窗口');
      assert.ok(evidence.challenge.maxMinuteOfDayCovered >= 666, '挑战模式时钟未推进到 11:06 以后');
      const minChallengeMinute = evidence.challenge.minMinuteOfDayCovered;
      assert.ok(minChallengeMinute < 660 && minChallengeMinute >= 569, `挑战起点 minuteOfDay=${minChallengeMinute} 不在 [569,660) 锚点前窗口`);
      assert.ok(challengeFirstClock.includes('09:30'), `挑战起点时钟文本不含 09:30：${challengeFirstClock}`);

      // 真实 UI 退出回主菜单：#pause-button -> #pause-menu
      guard.step('switch-to-coast', 35_000);
      await page.click('#pause-button');
      await page.waitForSelector('#pause-menu', { visible: true, timeout: 5000 });
      await page.click('#pause-menu');
      await page.waitForSelector('#menu-classic-toggle', { visible: true, timeout: 5000 });
      await sleep(200);

      // 2) 寻鱼航线：coast 起始 hour=9.5（09:30），最快跨过 11:00 锚点（约 30 模拟秒）。
      // offshore 起始 hour=17.5 恰在 17:30 锚点上（该锚点视为已错过），下一锚点为次日 07:00（270 模拟秒后），故选 coast 实跨锚点。
      await startVoyageActivity(page, 'coast');
      await page.waitForSelector('#trail-hud', { visible: true, timeout: 10000 });
      const trailSamplesStart = isolationChecks.length;
      guard.step('coast-cross-anchor', 110_000);
      while (true) {
        const s = await obs.sample({ storage: true });
        checkIsolation(s, 'trail-coast');
        if (s.simTime >= 36 && s.clock.minuteOfDay >= 666) break;
        await sleep(110);
      }
      const trailChecks = isolationChecks.slice(trailSamplesStart);
      evidence.trailCoast = {
        hourSource: 'src/game/fish-trails.js TRAILS.coast.hour = 9.5（起始 09:30，静态只读核对）',
        offshoreNotChosenReason: 'TRAILS.offshore.hour = 17.5 恰在 17:30 锚点时刻，arm/nextIndexAt 视当前时刻锚点为已错过，下一锚点为次日 07:00（270 模拟秒），不适合快速实跨验证',
        sampleCountInWindow: trailChecks.length,
        minSimTimeCovered: Math.min(...trailChecks.map(c => c.simTime)),
        maxSimTimeCovered: Math.max(...trailChecks.map(c => c.simTime)),
        minMinuteOfDayCovered: Math.min(...trailChecks.map(c => c.minuteOfDay)),
        maxMinuteOfDayCovered: Math.max(...trailChecks.map(c => c.minuteOfDay)),
        trailHudVisible: true,
        trailClockFirst: trailChecks[0].trailClock, trailClockLast: trailChecks.at(-1).trailClock,
        trailNameLast: trailChecks.at(-1).trailName,
        ecoStatusAlwaysHidden: true, maxGullResidual: Math.max(...trailChecks.map(c => c.maxGullResidual)),
      };
      assert.ok(evidence.trailCoast.minSimTimeCovered < 30 && evidence.trailCoast.maxSimTimeCovered >= 36, '航线模式未完整覆盖跨过 11:00 窗口');
      assert.ok(evidence.trailCoast.maxMinuteOfDayCovered >= 666, '航线时钟未跨过 11:00（660 分钟）推进到 666 分钟以上');
      assert.ok(evidence.trailCoast.minMinuteOfDayCovered < 640, '航线起点时钟不在 11:00 之前');
      assert.notEqual(evidence.trailCoast.trailClockFirst, evidence.trailCoast.trailClockLast, '航线 #trail-clock 未推进');

      // 成绩键未被脚本伪造：未完成挑战与未完成航线时应保持 null；codex 不含生态字段
      guard.step('verify-isolation', 30_000);
      const finalStorage = await localStorageSnapshot(page);
      assert.equal(finalStorage[ECOLOGY_KEY] ?? null, null, 'ECO-C 结束生态存档非 null');
      assert.equal(finalStorage['haidao.challenge.v1'] ?? null, null, '出现未真实完成挑战的伪造成绩键');
      assert.equal(finalStorage['haidao.trail.v1.coast'] ?? null, null, '出现未完成航线的伪造 coast 成绩');
      assert.equal(finalStorage['haidao.trail.v1.offshore'] ?? null, null, '出现伪造 offshore 成绩');
      evidence.scoreKeysCheck = {
        'haidao.challenge.v1': finalStorage['haidao.challenge.v1'] ?? null,
        'haidao.trail.v1.coast': finalStorage['haidao.trail.v1.coast'] ?? null,
        'haidao.trail.v1.offshore': finalStorage['haidao.trail.v1.offshore'] ?? null,
        codexCheck: assertCodexSchemaClean(finalStorage[CODEX_KEY] ?? null, 'ECO-C'),
      };
      evidence.isolationSummary = {
        totalSamples: isolationChecks.length,
        challengeSamples: evidence.challenge.sampleCountInWindow,
        trailSamples: evidence.trailCoast.sampleCountInWindow,
        allEcoStatusHidden: true, allEventAnchorsNull: true, allGullsOnRoute: true, allEcologyStorageNull: true,
        maxGullResidual: Math.max(...isolationChecks.map(c => c.maxGullResidual)),
      };
      // 时序明细抽样保留（每第 2 个样本一条，覆盖全窗口且控制 JSON 体积）
      evidence.isolationSamples = isolationChecks.filter((_, i) => i % 2 === 0 || i === isolationChecks.length - 1);
      evidence.pass = true;
      return evidence;
    } finally { await obs.dispose(); }
  } catch (error) {
    try { writeJson(resolve(outDir, 'ECO-C证据.json'), { ...evidence, pass: false, error: errorInfo(error) }); } catch { /* 防止覆盖原异常 */ }
    throw error;
  }
}

// ============================== 环境与入口 ==============================
function resolvePuppeteerVersion() {
  try {
    const paths = [process.cwd(), process.env.DSH_PROFILE_DIR, resolve('.draft/tools')].filter(Boolean);
    let dir = resolve(require.resolve('puppeteer-core', { paths }));
    for (let i = 0; i < 8; i++) {
      const pkgPath = resolve(dir, 'package.json');
      if (existsSync(pkgPath)) {
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
        if (pkg.name === 'puppeteer-core') return pkg.version;
      }
      const parent = resolve(dir, '..');
      if (parent === dir) break;
      dir = parent;
    }
  } catch { /* 记录 unknown */ }
  return 'unknown';
}

async function collectEnvInfo(browser, executablePath, manifestDir) {
  const git = (await import('node:child_process')).execFileSync;
  const runGit = (...args) => git('git', args, { encoding: 'utf8' }).trim();
  return {
    windows: { platform: platform(), release: release(), version: osVersion() },
    nodeVersion: process.version,
    chrome: { fullVersion: await browser.version(), executablePath, headless: true, headlessNote: '桌面 Chrome headless（非实体手机真机；模拟触屏用例属于原脚本场景）' },
    puppeteerCoreVersion: resolvePuppeteerVersion(),
    cpu: { model: cpus()[0]?.model, cores: cpus().length },
    memory: { totalBytes: totalmem(), totalGB: +(totalmem() / 1024 ** 3).toFixed(2) },
    git: { head: runGit('rev-parse', 'HEAD'), originMain: runGit('rev-parse', 'origin/main') },
    ecologyOriginNote: '脚本模拟输入（CDP 产生 isTrusted=true 的真实浏览器输入事件），不是人工真人试玩。',
    manifestDirRecorded: manifestDir,
  };
}

export async function runEcologySmoke({ browser, url, watch, executablePath = '', build = null,
  outDir = resolve(process.env.ECO_SMOKE_OUT_DIR || '.draft/ECO-SMOKE-01'), only = null, testFixture = null } = {}) {
  assert.equal(typeof watch, 'function', '必须传入 browser-smoke 的 watch(page, scope) 监听器');
  assert.ok(!testFixture || only?.length === 1, '采样替身仅限单场景故障验证，正式入口不得使用');
  mkdirSync(outDir, { recursive: true });
  mkdirSync(resolve(outDir, '截图'), { recursive: true });
  // 防陈旧证据（R4）：开跑前把上一轮根目录证据/失败目录/失败截图移动到 历史轮次归档/<时间戳>/，不永久删除历史文件。
  const archiveStamp = new Date().toISOString().replace(/[:.]/g, '-');
  const archiveRoot = resolve(outDir, '历史轮次归档', archiveStamp);
  const moveToArchive = (relPath) => {
    const src = resolve(outDir, relPath);
    if (!existsSync(src)) return;
    const dest = resolve(archiveRoot, relPath);
    try {
      mkdirSync(dirname(dest), { recursive: true });
      try { renameSync(src, dest); } catch { cpSync(src, dest, { recursive: true }); }
      console.log(`[ECO] 上一轮文件已归档：${relPath} -> 历史轮次归档/${archiveStamp}/`);
    } catch (archiveErr) {
      console.warn(`[ECO] 归档上一轮文件失败（继续执行，后续同名文件会被本轮覆盖）：${relPath}：${archiveErr.message}`);
    }
  };
  for (const name of ['ECO-A证据.json', 'ECO-B证据.json', 'ECO-C证据.json', 'ECO冒烟汇总.json', '性能采样对照.json', '性能采样原始记录.json', '生产资源SHA256清单.json']) {
    moveToArchive(name);
  }
  moveToArchive('失败尝试');
  moveToArchive('失败现场');
  const shotRoot = resolve(outDir, '截图');
  if (existsSync(shotRoot)) {
    for (const name of readdirSync(shotRoot)) {
      if (name.endsWith('-fail.png')) moveToArchive(`截图/${name}`);
    }
  }
  const startedAt = new Date().toISOString();
  const dist = build ?? distManifest('dist');
  const staticCheck = checkGatherModuleStatic();
  const envInfo = await within(OPEN_MS, `[${HARDEN_TASK}] 读取浏览器环境`, () => collectEnvInfo(browser, executablePath, outDir));
  envInfo.ecoGatherStaticCheck = staticCheck;
  writeJson(resolve(outDir, '环境与版本.json'), envInfo);
  console.log('[ECO] 开始生产生态冒烟 ECO-SMOKE-01，输出目录', outDir);

  const summary = { startedAt, outDir, staticCheck, scenarios: {} };
  const options = { browser, url, watch, outDir, testFixture };
  // 正式入口（browser-smoke.mjs）不传 only，三场景无条件全部执行。
  if (!only || only.includes('ecoA')) {
    const a = await runEcoScope({ ...options, phase: 'A' }, opened => runScenarioEcoA({ outDir, build: dist, manifestDir: outDir, url }, opened));
    writeJson(resolve(outDir, 'ECO-A证据.json'), a);
    summary.scenarios.ecoA = { pass: a.pass, targetSchoolId: a.trigger.targetSchoolId, speciesId: a.trigger.expectedSpeciesId, durationSim: a.anchorAndGullSummary.durationSim, anchorSummary: a.anchorAndGullSummary, fps: a.performanceSummary.fps, screenshots: Object.keys(a.screenshots) };
    console.log('[ECO-A] 通过：自然结束 + 三阶段截图 + 暂停恢复 + 鱼锚点/海鸥断言 + 性能零增量 + unobserved 持久化');
  }
  if (!only || only.includes('ecoB')) {
    const b = await runScenarioEcoB(options);
    writeJson(resolve(outDir, 'ECO-B证据.json'), b);
    summary.scenarios.ecoB = { pass: b.pass, attemptNumber: b.attemptNumber, targetSchoolId: b.trigger.targetSchoolId, ring: { ...b.ringProgressEvidence, sequence: undefined, sequenceCount: b.ringProgressEvidence.sequence.length }, attemptsSummary: b.attemptsSummary, gullAfterReturnMaxResidual: b.gullReturnAfterQuiet.afterReturnMaxResidual };
    console.log(`[ECO-B] 通过：真实输入驾驶第 ${b.attemptNumber} 次尝试 quiet 成功，uProgress 样本 ${b.ringProgressEvidence.visibleSampleCount} 个单调上升`);
  }
  if (!only || only.includes('ecoC')) {
    const c = await runEcoScope({ ...options, phase: 'C' }, opened => runScenarioEcoC({ outDir }, opened));
    writeJson(resolve(outDir, 'ECO-C证据.json'), c);
    summary.scenarios.ecoC = { pass: c.pass, isolationSummary: c.isolationSummary, challenge: c.challenge, trailCoast: c.trailCoast };
    console.log('[ECO-C] 通过：挑战与晨巡航线跨过 11:00 锚点均未触发事件、未写生态存档、海鸥走原路线');
  }
  summary.completedAt = new Date().toISOString();
  writeJson(resolve(outDir, 'ECO冒烟汇总.json'), summary);
  return summary;
}


// ---------------------------------------------------------------------------
// 原 browser-smoke.mjs 挑战首观察前置真实输入适配（经制作人批准的基线 8a543b2 冒烟阻塞修复）。
// 背景：提交 8a543b2 增加挑战开局距出发点 3m 观察锁（observationLocked）但未同步原冒烟无输入停船等待。
// 本函数仅用真实 page.mouse.click / page.keyboard.press('Space') 闭环驾驶离港解锁并完成第 1 个物种观察，
// 随后退到远离所有鱼群实时中心的开阔水面并停稳，确保原后续 #result-score === '100' 等断言条件成立。
// 绝不写 localStorage、不改 observationLocked / 船状态 / 图鉴 / 分数、不挂 window、不注入时间偏移。
// ---------------------------------------------------------------------------
export async function prepareChallengeFirstObservation(page) {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const scenes = await instancesOfType(page, 'Scene');
  const waterSceneH = await scenes.evaluateHandle(list => list.find(s => s.getObjectByName('ocean-water')));
  await scenes.dispose();
  const waterH = await waterSceneH.evaluateHandle(s => s.getObjectByName('ocean-water'));
  await waterSceneH.dispose();
  const objProto = await page.evaluateHandle(() => Object.prototype);
  const allObjects = await page.queryObjects(objProto);
  const fishH = await allObjects.evaluateHandle(list => list.find(o => o && Array.isArray(o.units) && o.units.length > 0
    && Array.isArray(o.instancers) && o.uTime && typeof o.getSchoolStatus === 'function' && typeof o.getAnchors === 'function'));
  await objProto.dispose(); await allObjects.dispose();
  const cams = await instancesOfType(page, 'OrthographicCamera');
  const camH = await cams.evaluateHandle(list => list.find(c => (c.right - c.left) > 20
    && Math.abs((c.right - c.left) / (c.top - c.bottom) - innerWidth / innerHeight) < 1e-3));
  await cams.dispose();

  const readMarkerVisible = () => waterSceneParentEval();
  function waterSceneParentEval() {
    return waterH.evaluate(w => {
      let s = w; while (s.parent) s = s.parent;
      let m = null;
      s.traverse(o => {
        if (!m && o.isMesh && o.geometry?.type === 'RingGeometry'
          && Math.abs((o.geometry.parameters?.innerRadius ?? 0) - 0.7) < 1e-6
          && Math.abs((o.geometry.parameters?.outerRadius ?? 0) - 0.85) < 1e-6) m = o;
      });
      return m ? m.visible : false;
    });
  }
  const readState = () => waterH.evaluate((w, f) => {
    const b = w.material.uniforms.boatData.value;
    const bx = b.x, bz = b.y, spd = Math.abs(b.w);
    const schools = f.getSchoolStatus().map(s => {
      const us = f.units.filter(u => u.schoolId === s.id);
      return { id: s.id, x: s.x, z: s.z, alert: s.alert || 0, flee: s.flee || 0,
        fish: us.map(u => ({ x: u.x, z: u.z, vx: u.vx || 0, vz: u.vz || 0 })) };
    });
    return { bx, bz, spd, dStart: Math.hypot(bx - (-30), bz - 35),
      speciesCount: Number(document.querySelector('#challenge-species').textContent),
      resultShown: !document.querySelector('#result-panel').hidden, schools };
  }, fishH);

  const clickWorld = async (tx, tz) => {
    const pt = await camH.evaluate((cam, x, z) => {
      const v = cam.position.clone().set(x, 0, z).project(cam);
      const canvas = document.querySelector('#game-canvas');
      const r = canvas.getBoundingClientRect();
      const sx = r.left + (v.x + 1) / 2 * r.width, sy = r.top + (1 - v.y) / 2 * r.height;
      return { sx, sy, ok: sx >= 2 && sy >= 2 && sx < innerWidth - 2 && sy < innerHeight - 2 && document.elementFromPoint(sx, sy) === canvas };
    }, tx, tz);
    if (!pt.ok) return false;
    await page.mouse.click(pt.sx, pt.sy);
    return true;
  };

  const distToFishMin = (fish, x, z, horizonSec = 0) => {
    let m = Infinity;
    for (const u of fish) m = Math.min(m, Math.hypot(u.x + u.vx * horizonSec - x, u.z + u.vz * horizonSec - z));
    return m;
  };
  const rankedVantages = (st, sc) => {
    const list = [];
    for (const r of [9.35, 9.1, 9.55, 8.8]) {
      for (let i = 0; i < 72; i++) {
        const a = i / 72 * Math.PI * 2;
        const tx = sc.x + Math.cos(a) * r, tz = sc.z + Math.sin(a) * r;
        if (Math.hypot(tx + 22, tz - 17) < 21.5 || Math.hypot(tx + 56, tz - 14) < 18) continue;
        const mf = distToFishMin(sc.fish, tx, tz, 0);
        const mfP = distToFishMin(sc.fish, tx, tz, 3.5);
        const dBoat = Math.hypot(tx - st.bx, tz - st.bz);
        const score = Math.min(mf, mfP + 0.4) * 6 - dBoat * 0.3 - Math.abs(r - 9.35) * 3;
        list.push({ tx, tz, score });
      }
    }
    return list.sort((a, b) => b.score - a.score).slice(0, 10);
  };

  const t0 = Date.now();
  const trace = [];
  let clicks = 0, lastClickWall = 0, lastTraceWall = 0, parkedGoal = null;
  try {
    while (Date.now() - t0 < 105000) {
      const st = await readState();
      if (st.resultShown) throw new Error('挑战首观察准备期间提前进入结算面板');
      if (st.speciesCount >= 1) break;
      const now = Date.now();
      const sc = st.schools.map(s => ({ ...s, dc: Math.hypot(s.x - st.bx, s.z - st.bz) })).sort((a, b) => a.dc - b.dc)[0];
      const minFish = distToFishMin(sc.fish, st.bx, st.bz, 0);
      if (now - lastTraceWall > 1500) {
        lastTraceWall = now;
        trace.push(`t=${((now - t0) / 1000).toFixed(1)} b=(${st.bx.toFixed(1)},${st.bz.toFixed(1)}) s=${st.spd.toFixed(2)} dc=${sc.dc.toFixed(2)} mf=${minFish.toFixed(2)} a=${sc.alert} f=${sc.flee}`);
      }

      // 挑战开局解锁硬前提：必须先离开出发点 ≥3m（留余量取 dStart ≥ 3.5m），否则 observationLocked 恒为 true，永远停在原地也不会观察。
      if (st.dStart >= 3.5) {
        // 安全保持区：距群心 ≤9.85m、所有鱼均距船 ≥5.2m（远大于 4.6m 静止威胁半径）、船速 ≤1.5m/s。
        if (sc.dc <= 9.85 && minFish >= 5.2 && st.spd <= 1.5) { await sleep(80); continue; }
        if (sc.dc <= 9.85 && minFish >= 4.85 && st.spd <= 1.15) { await sleep(100); continue; }
      }

      if (now - lastClickWall < 700) { await sleep(70); continue; }
      if (st.spd > 2.2) { await page.keyboard.press('Space'); lastClickWall = now; await sleep(120); continue; }

      let goal = parkedGoal;
      // 未解锁前优先选择距出发点 ≥4.5m 且在群 9.3m 环上的停泊点，直达目标环一次到位，避免在出生点打转
      if (st.dStart < 3.5) {
        const cand0 = rankedVantages(st, sc).filter(c => Math.hypot(c.tx + 30, c.tz - 35) >= 4.6);
        goal = cand0.length ? cand0[0] : { tx: -25.2, tz: 38.8 }; // (-25.2,38.8) 距起点 6.6m 的开阔海湾兜底点
        parkedGoal = goal;
      } else if (!goal || Math.hypot(goal.tx - sc.x, goal.tz - sc.z) > 10.2 || Math.hypot(goal.tx - sc.x, goal.tz - sc.z) < 8.2) {
        const cand = rankedVantages(st, sc);
        goal = cand[0] || { tx: sc.x + 9.35, tz: sc.z };
        parkedGoal = goal;
      }
      const dGoal = Math.hypot(goal.tx - st.bx, goal.tz - st.bz);
      if (dGoal < 0.85) {
        // 已到目标停泊点：清自动目标停稳并等待下一次评估
        await page.keyboard.press('Space');
        parkedGoal = null;
        lastClickWall = now;
        await sleep(180);
        continue;
      }
      const step = Math.min(2.6, dGoal);
      const hopX = st.bx + (goal.tx - st.bx) / dGoal * step, hopZ = st.bz + (goal.tz - st.bz) / dGoal * step;
      const clicked = await clickWorld(hopX, hopZ);
      if (clicked) {
        await sleep(60);
        if (!(await readMarkerVisible())) {
          // 短跳点落在不可航行浅水/障碍上：直接朝候选停泊点 P 点击（让游戏自身校验通行点）
          for (const alt of rankedVantages(st, sc)) {
            if (await clickWorld(alt.tx, alt.tz)) { await sleep(60); if (await readMarkerVisible()) { parkedGoal = alt; break; } }
          }
        }
      }
      clicks += clicked ? 1 : 0;
      lastClickWall = now;
      await sleep(160);
    }

    const mid = await readState();
    if (mid.speciesCount < 1) throw new Error(`挑战首次观察超时：speciesCount=${mid.speciesCount}\n${trace.join('\n')}`);

    // 第二阶段：立即停船并退到距所有群心 >11.5m 的安全开阔水域，保证后续不会观察第 2 种
    await page.keyboard.press('Space');
    const r0 = Date.now();
    let lastRetreatClick = 0;
    while (Date.now() - r0 < 25000) {
      const st = await readState();
      if (st.resultShown) throw new Error('挑战退避期间提前进入结算面板');
      const minSchoolDist = Math.min(...st.schools.map(s => Math.hypot(s.x - st.bx, s.z - st.bz)));
      if (st.spd <= 0.12 && minSchoolDist > 11.5 && st.dStart >= 3.4) {
        await page.keyboard.press('Space');
        break;
      }
      if (Date.now() - lastRetreatClick < 850) { await sleep(100); continue; }
      if (st.spd > 2.4) { await page.keyboard.press('Space'); lastRetreatClick = Date.now(); continue; }
      let bestG = { tx: -28, tz: 39 }, bestClear = -1;
      for (let i = 0; i < 24; i++) {
        const a = i / 24 * Math.PI * 2;
        for (const r of [0, 2, 4]) {
          const gx = -28 + Math.cos(a) * r, gz = 39 + Math.sin(a) * r;
          if (Math.hypot(gx + 22, gz - 17) < 21.5) continue;
          const clear = Math.min(...st.schools.map(s => Math.hypot(s.x - gx, s.z - gz)));
          if (clear > bestClear) { bestClear = clear; bestG = { tx: gx, tz: gz }; }
        }
      }
      const dG = Math.hypot(bestG.tx - st.bx, bestG.tz - st.bz) || 1;
      if (minSchoolDist > 11.5 && dG < 3.5 && st.spd > 0.12) {
        await page.keyboard.press('Space'); lastRetreatClick = Date.now(); continue;
      }
      const step = Math.min(4.2, dG);
      await clickWorld(st.bx + (bestG.tx - st.bx) / dG * step, st.bz + (bestG.tz - st.bz) / dG * step);
      lastRetreatClick = Date.now();
      await sleep(150);
    }
    const end = await readState();
    if (end.speciesCount !== 1 || end.spd > 1.8 || end.dStart < 3) {
      throw new Error(`挑战准备自检失败：species=${end.speciesCount}, spd=${end.spd}, dStart=${end.dStart}`);
    }
    return { wallMs: Date.now() - t0, clicks, boat: [end.bx, end.bz], speed: end.spd, dStart: end.dStart, speciesCount: end.speciesCount };
  } finally {
    await Promise.allSettled([waterH.dispose(), fishH.dispose(), camH.dispose()]);
  }
}
