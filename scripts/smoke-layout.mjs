import { readBoat } from './smoke-performance.mjs';
import { openClassicMenu, startClassicMode } from './smoke-classic-menu.mjs';
import { startVoyageActivity } from './smoke-voyage-activities.mjs';

// TASK-05 的固定八视口矩阵；切换 isMobile/hasTouch 后必须重新导航，避免把旧页面当作新设备。
export const LAYOUT_VIEWPORTS = Object.freeze([
  { name: '320x568', width: 320, height: 568, isMobile: true, hasTouch: true },
  { name: '375x667', width: 375, height: 667, isMobile: true, hasTouch: true },
  { name: '390x844', width: 390, height: 844, isMobile: true, hasTouch: true },
  { name: '568x320', width: 568, height: 320, isMobile: true, hasTouch: true },
  { name: '667x375', width: 667, height: 375, isMobile: true, hasTouch: true },
  { name: '844x390', width: 844, height: 390, isMobile: true, hasTouch: true },
  { name: '915x412', width: 915, height: 412, isMobile: true, hasTouch: true },
  { name: '1440x900', width: 1440, height: 900, isMobile: false, hasTouch: false },
]);

const MOBILE_VIEWPORTS = LAYOUT_VIEWPORTS.slice(0, -1);
const SOUND_LABELS = new Set([
  '声音：关',
  '声音待激活（点击开启）',
  '声音暂停（点击恢复）',
  '声音：开（引擎音不可用）',
  '声音不可用（点击关闭）',
  '声音：开',
]);

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitReady(page) {
  await page.waitForSelector('#loading', { hidden: true, timeout: 45000 });
  await page.waitForSelector('#main-menu', { visible: true, timeout: 15000 });
}

async function waitVisible(page, selector, timeout = 15000) {
  await page.waitForSelector(selector, { visible: true, timeout });
}

async function click(page, selector) {
  await waitVisible(page, selector);
  await page.click(selector);
}

async function clickIfVisible(page, selector) {
  if (await page.$eval(selector, element => !element.hidden).catch(() => false)) await page.click(selector);
}

async function readLayout(page, selectors, pairs = []) {
  return page.evaluate(({ selectors, pairs }) => {
    const visible = element => element && !element.hidden && getComputedStyle(element).display !== 'none';
    const rect = element => {
      const box = element.getBoundingClientRect();
      return {
        left: +box.left.toFixed(2), top: +box.top.toFixed(2), right: +box.right.toFixed(2), bottom: +box.bottom.toFixed(2),
        width: +box.width.toFixed(2), height: +box.height.toFixed(2),
      };
    };
    const boxes = {};
    const issues = [];
    for (const selector of selectors) {
      const elements = selector === '.touch-controls button'
        ? [...document.querySelectorAll(selector)]
        : [document.querySelector(selector)];
      if (selector === '.touch-controls button' && elements.length === 0) issues.push(`${selector} 不可见`);
      for (const element of elements) {
        const name = selector === '.touch-controls button' ? `${selector}[data-key="${element.dataset.key}"]` : selector;
        if (!visible(element)) {
          issues.push(`${name} 不可见`);
          continue;
        }
        const box = rect(element);
        boxes[name] = box;
        if (box.width <= 0 || box.height <= 0 || box.left < -1 || box.top < -1 || box.right > innerWidth + 1 || box.bottom > innerHeight + 1) {
          issues.push(`${name} 越界`);
        }
        if (element.matches('button, summary, a[href]')) {
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          if (!element.contains(hit)) issues.push(`${name} 中心不可点击`);
        }
      }
    }
    const overlap = (a, b) => a && b && a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
    const expand = selector => selector === '.touch-controls button'
      ? Object.keys(boxes).filter(name => name.startsWith(`${selector}[data-key=`))
      : [selector];
    for (const [a, b] of pairs) {
      for (const left of expand(a)) for (const right of expand(b)) {
        if (overlap(boxes[left], boxes[right])) issues.push(`${left} 遮挡 ${right}`);
      }
    }
    return { boxes, issues };
  }, { selectors, pairs });
}

async function readMenuScroll(page) {
  return page.$eval('.menu-panel', panel => {
    const before = panel.scrollTop;
    const canScroll = panel.scrollHeight > panel.clientHeight + 1;
    panel.scrollTop = panel.scrollHeight;
    const last = [...panel.querySelectorAll('button')].at(-1);
    const lastBox = last?.getBoundingClientRect();
    const panelBox = panel.getBoundingClientRect();
    const reachable = !last || (lastBox.top >= panelBox.top - 1 && lastBox.bottom <= panelBox.bottom + 1);
    panel.scrollTop = before;
    return { canScroll, reachable, scrollHeight: panel.scrollHeight, clientHeight: panel.clientHeight };
  });
}

async function checkMenuLayout(page, state) {
  await page.$eval('.menu-panel', panel => { panel.scrollTop = 0; });
  await checkStateLayout(page, state, 'main-menu-top', ['#menu-career', '#menu-classic-toggle']);
  await openClassicMenu(page);
  for (const selector of ['#menu-free', '#menu-offshore-loop']) {
    await page.$eval(selector, element => element.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    await checkStateLayout(page, state, 'main-menu-classic', [selector]);
  }
  await page.$eval('#menu-sound', element => element.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  await checkStateLayout(page, state, 'main-menu-scroll', ['#menu-sound']);
  await page.$eval('.menu-panel', panel => { panel.scrollTop = 0; });
}

async function soundRecord(page, state) {
  const buttons = await page.$$eval('#sound-toggle, #menu-sound, #pause-sound, #result-sound', elements => elements
    .filter(element => !element.hidden)
    .map(element => ({ id: element.id, text: element.textContent.trim(), runtime: element.dataset.runtime, pressed: element.getAttribute('aria-pressed') })));
  state.sound = buttons;
  for (const button of buttons) if (!SOUND_LABELS.has(button.text)) state.issues.push(`${button.id} 声音文案异常：${button.text}`);
}

async function assertNoDriving(page, state, label) {
  const before = await readBoat(page);
  await page.keyboard.down('w');
  await sleep(350);
  const held = await readBoat(page);
  await page.keyboard.up('w');
  const after = await readBoat(page);
  const unchanged = (a, b) => Math.hypot(a.x - b.x, a.z - b.z) < 1e-4 && Math.abs(a.heading - b.heading) < 1e-4;
  state.driving.push({ label, before, held, after, unchangedWhileHeld: unchanged(before, held), unchangedAfterRelease: unchanged(before, after) });
  if (!unchanged(before, held)) state.issues.push(`${label} 按键期间船位变化`);
}

async function detachClient(client) {
  try {
    await client.detach();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

async function beginTouch(page, key, id = 42) {
  const controls = await page.$$eval('.touch-controls button', elements => elements
    .filter(element => !element.hidden)
    .map(element => {
      const box = element.getBoundingClientRect();
      return { key: element.dataset.key, x: box.left + box.width / 2, y: box.top + box.height / 2 };
    }));
  const target = controls.find(button => button.key === key);
  if (!target) return { client: null, controls, error: `缺少 ${key} 触控键` };
  const client = await page.target().createCDPSession();
  await client.send('Input.dispatchTouchEvent', {
    type: 'touchStart', touchPoints: [{ x: Math.round(target.x), y: Math.round(target.y), id }], modifiers: 0,
  });
  return { client, controls, target, id, error: null };
}

async function endTouch(touch) {
  if (!touch?.client) return null;
  await touch.client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], modifiers: 0 });
  return detachClient(touch.client);
}

async function readSvgPose(page) {
  return page.$eval('#chart-boat', element => {
    const transform = element.getAttribute('transform') ?? '';
    const match = transform.match(/translate\(\s*([-+\d.e]+)\s+([-+\d.e]+)\s*\)\s*rotate\(\s*([-+\d.e]+)\s*\)/);
    if (!match) return { transform, x: null, z: null, rotation: null };
    return { transform, x: Number(match[1]), z: Number(match[2]), rotation: Number(match[3]) };
  }).catch(error => ({ transform: null, x: null, z: null, rotation: null, error: error instanceof Error ? error.message : String(error) }));
}

function poseDistance(a, b) {
  if (![a?.x, a?.z, b?.x, b?.z].every(Number.isFinite)) return null;
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function angleDistance(a, b) {
  if (![a?.rotation, b?.rotation].every(Number.isFinite)) return null;
  let delta = Math.abs(a.rotation - b.rotation) % 360;
  return delta > 180 ? 360 - delta : delta;
}

async function setMobileTouch(page, state) {
  const controls = await page.$$eval('.touch-controls button', elements => elements
    .filter(element => !element.hidden)
    .map(element => {
      const box = element.getBoundingClientRect();
      return { key: element.dataset.key, x: box.left + box.width / 2, y: box.top + box.height / 2 };
    }));
  const byKey = Object.fromEntries(controls.map(button => [button.key, button]));
  if (!byKey.up || !byKey.right || controls.length !== 4) {
    state.issues.push('触控方向键未完整显示四个方向');
    return;
  }
  const boatBefore = await readBoat(page);
  const svgBefore = await readSvgPose(page);
  const touch = await beginTouch(page, 'up', 42);
  if (!touch.client) {
    state.issues.push(touch.error ?? 'CDP 触摸初始化失败');
    return;
  }
  await sleep(280);
  const svgForward = await readSvgPose(page);
  await touch.client.send('Input.dispatchTouchEvent', {
    type: 'touchMove', touchPoints: [{ x: Math.round(byKey.right.x), y: Math.round(byKey.right.y), id: touch.id }], modifiers: 0,
  });
  await sleep(280);
  const svgTurn = await readSvgPose(page);
  const detachError = await endTouch(touch);
  await sleep(120);
  const svgReleased = await readSvgPose(page);
  await sleep(300);
  const svgSettled = await readSvgPose(page);
  const boatAfter = await readBoat(page);
  const forwardDistance = poseDistance(svgBefore, svgForward);
  const turnDistance = poseDistance(svgForward, svgTurn);
  const headingDelta = angleDistance(svgForward, svgTurn);
  const releaseDistance = poseDistance(svgReleased, svgSettled);
  state.touch = {
    controls, boatBefore, boatAfter,
    svgSamples: { before: svgBefore, forward: svgForward, turn: svgTurn, released: svgReleased, settled: svgSettled },
    forwardDistance, turnDistance, headingDelta, releaseDistance,
    moved: (forwardDistance ?? 0) > 0.01,
    decelerated: releaseDistance == null || turnDistance == null || releaseDistance <= turnDistance + 0.05,
    released: true, detachError,
  };
  if ((forwardDistance ?? 0) <= 0.01) state.issues.push('CDP 真触摸按住前进未形成连续船位趋势');
  if ((headingDelta ?? 0) <= 0.5) state.issues.push('CDP 真触摸移动到右转未改变船向');
  if (!state.touch.decelerated) state.issues.push('CDP 真触摸抬起后未减速或回稳');
}

async function checkStateLayout(page, state, stage, selectors, pairs = []) {
  const result = await readLayout(page, selectors, pairs);
  state.layouts ??= [];
  state.layouts.push({ stage, ...result });
  state.issues.push(...result.issues);
  return result;
}

async function runFreeChecks(page, state, mobile) {
  await startClassicMode(page, '#menu-free', selector => click(page, selector));
  await sleep(120);
  await checkStateLayout(page, state, 'free-running', [
    '#sound-toggle', '#reset-camera', '#codex-toggle', '#herd-toggle', '#pause-button', ...(mobile ? ['.touch-controls button'] : []),
  ], [['#sound-toggle', '#reset-camera'], ['#pause-button', '#herd-status'], ['#pause-button', '#codex-panel']]);
  await soundRecord(page, state);
  await click(page, '#codex-toggle');
  await page.$eval('#codex-panel', panel => { panel.scrollTop = panel.scrollHeight; });
  await checkStateLayout(page, state, 'free-codex-open', ['#codex-panel', '#codex-clear'], [['#codex-panel', '#pause-button'], ['#codex-panel', '.touch-controls button']]);
  await click(page, '#codex-toggle');
  await click(page, '#pause-button');
  await assertNoDriving(page, state, '自由巡航暂停');
  await checkStateLayout(page, state, 'free-paused', ['#pause-panel', '#pause-resume', '#pause-restart', '#pause-menu', '#pause-sound']);
  await soundRecord(page, state);
  await click(page, '#pause-resume');
  if (await page.$eval('#pause-panel', element => !element.hidden)) state.issues.push('暂停继续后面板仍可见');
  await click(page, '#reset-camera');
  await click(page, '#pause-button');
  await click(page, '#pause-menu');
  if (!(await page.$eval('#main-menu', element => !element.hidden))) state.issues.push('暂停退出未回到主菜单');
}

async function runChallengeChecks(page, state) {
  await startVoyageActivity(page, 'challenge', selector => click(page, selector));
  await sleep(120);
  await checkStateLayout(page, state, 'challenge-running', ['#sound-toggle', '#reset-camera', '#codex-toggle', '#herd-toggle', '#pause-button', '#challenge-hud', '#challenge-timer', '#challenge-score', '#challenge-species']);
  await soundRecord(page, state);
  await click(page, '#codex-toggle');
  await page.$eval('#codex-panel', panel => { panel.scrollTop = panel.scrollHeight; });
  await checkStateLayout(page, state, 'challenge-codex-open', ['#codex-panel', '#codex-clear'], [['#codex-panel', '#pause-button']]);
  await click(page, '#codex-toggle');
  await click(page, '#pause-button');
  await assertNoDriving(page, state, '挑战暂停');
  await click(page, '#pause-resume');
  await page.evaluate(() => { window.timeoutOffset = 181000; });
  const result = await page.waitForSelector('#result-panel', { visible: true, timeout: 1800 }).then(() => true).catch(() => false);
  state.challengeResult = { reached: result, offsetApplied: await page.evaluate(() => (window.timeoutOffset ?? 0) >= 181000) };
  if (result) {
    await assertNoDriving(page, state, '挑战结算');
    await checkStateLayout(page, state, 'challenge-result', ['#result-panel', '#result-again', '#result-free', '#result-sound']);
    await soundRecord(page, state);
    await click(page, '#result-free');
    await click(page, '#pause-button');
    await click(page, '#pause-menu');
  } else {
    await clickIfVisible(page, '#pause-button');
    await clickIfVisible(page, '#pause-menu');
  }
}

async function runTrailChecks(page, state, mobile, shot, viewport) {
  await startVoyageActivity(page, 'coast', selector => click(page, selector));
  await waitVisible(page, '#trail-hud');
  await page.waitForFunction(() => document.querySelector('#trail-name')?.textContent.includes('/3'), { timeout: 25000 });
  await checkStateLayout(page, state, 'trail-running', [
    '#trail-hud', '#trail-chart', '#trail-name', '#trail-hint', '#trail-stamps', '#trail-pilot', '#exit-trail', '#pause-button', ...(mobile ? ['.touch-controls button'] : []),
  ], [['#trail-hud', '.touch-controls button'], ['#trail-hud', '#pause-button'], ['#trail-hud', '#herd-status']]);
  state.trail = await page.evaluate(() => ({
    route: document.querySelector('#trail-route')?.textContent,
    station: document.querySelector('#trail-name')?.textContent,
    hint: document.querySelector('#trail-hint')?.textContent,
    stamps: document.querySelector('#trail-stamps')?.children.length ?? 0,
    pilot: document.querySelector('#trail-pilot')?.textContent,
    exit: document.querySelector('#exit-trail')?.textContent,
    chart: Boolean(document.querySelector('#trail-chart')),
  }));
  if (state.trail.stamps !== 3 || !state.trail.hint || !state.trail.chart) state.issues.push('航线海图 / 当前站点 / 观察提示 / 静海印缺失');
  await click(page, '#trail-pilot');
  await page.waitForFunction(() => document.querySelector('#trail-pilot')?.textContent === '开始领航');
  await click(page, '#trail-pilot');
  await page.waitForFunction(() => document.querySelector('#trail-pilot')?.textContent === '停止领航');
  if (mobile) {
    await click(page, '#trail-pilot');
    await setMobileTouch(page, state);
    if (viewport.name === '320x568' || viewport.name === '568x320') {
      const screenshot = `touch-${viewport.name}`;
      await shot(screenshot);
      state.screenshots.push(screenshot);
    }
  }
  const layoutScreenshot = `layout-${viewport.name}`;
  await shot(layoutScreenshot);
  state.screenshots.push(layoutScreenshot);
  await click(page, '#exit-trail');
  if (!(await page.$eval('#trail-hud', element => element.hidden)) || !(await page.$eval('#pause-button', element => !element.hidden))) state.issues.push('航线退出未落到自由巡航');
}

async function applyMetrics(client, viewport, dpr = 1) {
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: viewport.width, height: viewport.height, deviceScaleFactor: dpr,
    mobile: Boolean(viewport.isMobile), screenWidth: viewport.width, screenHeight: viewport.height,
  });
}

async function layoutViewport(page) {
  return page.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio, touch: navigator.maxTouchPoints > 0 }));
}

export async function checkLayouts({ page, url, shot }) {
  if (!page || !url || typeof shot !== 'function') throw new TypeError('checkLayouts 需要 page、url 和 shot(name)');
  const records = [];
  for (const viewport of LAYOUT_VIEWPORTS) {
    await page.setViewport({ ...viewport, deviceScaleFactor: 1 });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await waitReady(page);
    const state = { viewport, actual: await layoutViewport(page), issues: [], driving: [], sound: [], screenshots: [] };
    await checkMenuLayout(page, state);
    state.menuScroll = await readMenuScroll(page);
    if (!state.menuScroll.reachable) state.issues.push('主菜单滚动后末按钮不可达');
    await soundRecord(page, state);
    await runFreeChecks(page, state, viewport.hasTouch);
    await runChallengeChecks(page, state);
    await runTrailChecks(page, state, viewport.hasTouch, shot, viewport);
    records.push(state);
  }
  return { matrix: LAYOUT_VIEWPORTS.map(({ name, width, height, isMobile, hasTouch }) => ({ name, width, height, isMobile, hasTouch })), records };
}

async function completionState(page) {
  const result = await readLayout(page, [
    '#trail-hud', '#trail-chart', '#trail-name', '#trail-hint', '#trail-stamps', '#trail-again', '#exit-trail', '#pause-button',
  ], [['#trail-hud', '#pause-button'], ['#trail-hud', '.touch-controls button']]);
  const summary = await page.evaluate(() => ({
    title: document.querySelector('#trail-name')?.textContent,
    hint: document.querySelector('#trail-hint')?.textContent,
    stamps: document.querySelector('#trail-stamps')?.children.length ?? 0,
    again: !document.querySelector('#trail-again')?.hidden,
    exit: document.querySelector('#exit-trail')?.textContent,
  }));
  return { ...result, summary, issues: [...result.issues] };
}

export async function checkCompletion({ page, shot }) {
  if (!page || typeof shot !== 'function') throw new TypeError('checkCompletion 需要 page 和 shot(name)');
  const client = await page.target().createCDPSession();
  const initial = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio }));
  const initialViewport = page.viewport?.() ?? {};
  const mobile = Boolean(initialViewport.hasTouch);
  const targets = mobile ? MOBILE_VIEWPORTS : [LAYOUT_VIEWPORTS.at(-1)];
  const records = [];
  try {
    for (const viewport of targets) {
      await applyMetrics(client, viewport, initial.dpr || 1);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const state = await completionState(page);
      state.viewport = viewport;
      state.actual = await layoutViewport(page);
      if (!state.summary.title?.includes('航线完成')) state.issues.push('完成页标题缺失');
      if (!state.summary.hint || state.summary.stamps !== 3 || !state.summary.again) state.issues.push('完成页航线信息不完整');
      const takeShot = targets.length === 1 || viewport === targets[0] || viewport === targets.at(-1);
      if (takeShot) {
        const name = `complete-${viewport.name}`;
        await shot(name);
        state.screenshot = name;
      }
      records.push(state);
    }
  } finally {
    await client.detach().catch(() => {});
    await page.setViewport(initialViewport.width && initialViewport.height
      ? initialViewport
      : { width: initial.width, height: initial.height, deviceScaleFactor: initial.dpr || 1 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  return { mode: mobile ? 'mobile-offshore' : 'desktop-coast', initial, restored: await page.evaluate(({ width, height }) => innerWidth === width && innerHeight === height, initial), records };
}
