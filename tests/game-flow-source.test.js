import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// 取源码中一段以 marker 开头到 endMarker 结束的片段（marker 不存在返回 ''），
// 避免用“跨行距离”正则做脆弱断言；每次调用都重新读取当前文件内容。
function sliceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  if (start < 0) return '';
  if (!endMarker) return source.slice(start);
  const end = source.indexOf(endMarker, start);
  return end < 0 ? source.slice(start) : source.slice(start, end + endMarker.length);
}

test('main.js runs the world on one simulation clock that only advances during active play', () => {
  const main = read('src/main.js');
  assert.match(main, /simulationTime/, 'single simulation clock');
  assert.match(main, /advanceSimulation/, 'one helper advances the world');
  assert.match(main, /isSimulationRunning\(session\)/, 'the loop asks the session whether to advance');
  const advance = sliceBetween(main, 'function advanceSimulation(dt) {', 'return true;');
  assert.match(advance, /if \(!isSimulationRunning\(session\)\) return false;/, 'simulation stops outside active play');
  assert.match(advance, /simulationTime \+= dt;/, 'simulationTime advances inside the active guard');
  assert.match(advance, /updateBoat\(dt\);/);
  assert.match(advance, /fishSystem\?\.update\(dt, boat, t\);/);
  assert.match(advance, /splashSystem\.update\(dt\);/);
  assert.match(advance, /stepObservation\(observationState, dt, \{ boat, schools \}\);/);
  assert.match(advance, /updateHerd\(dt\);/);
  assert.match(advance, /reef\?\.update\(t\);/);
  assert.match(advance, /atmosphere\?\.update\(t, dt\);/);
  assert.match(advance, /ambientLife\?\.update\(t, dt\);/);
  assert.match(advance, /updateCamera\(dt\);/);
  assert.match(advance, /updateWater\(ocean, t, boat\);/);
  assert.doesNotMatch(main, /fishSystem\.update\(dt, boat, t\)/, 'raw rAF time must not feed the fish clock');
  assert.doesNotMatch(main, /atmosphere\?\.update\((?:now|performance)/, 'raw wall/rAF time must not feed the day/night clock');
  assert.doesNotMatch(main, /ambientLife\?\.update\((?:now|performance)/, 'raw wall/rAF time must not feed ambient life');
  assert.doesNotMatch(main, /updateWater\(ocean, (?:now|performance\.now)/, 'raw wall/rAF time must not feed the water shader');
  const visibility = sliceBetween(main, "document.addEventListener('visibilitychange'", '\n});');
  assert.match(visibility, /pauseRun\(\)/, 'tab hiding pauses the run');
  assert.match(visibility, /frameLoopState\?\.stop\(\)/, 'tab hiding stops the frame loop');
  assert.match(visibility, /ensureFrameLoop\(\)\?\.resume\(\)/, 'returning to the tab resumes the frame loop');
  assert.match(main, /resetRun\(\)/, 'one resetRun() restores the whole world');
  assert.match(main, /createSceneWorld\(/, 'the scene is still created exactly once by the existing factory');
  assert.match(main, /runCodex/, 'challenge observation uses a per-run codex');
  assert.match(main, /persistCodexState/, 'permanent codex persistence is kept');
  const herdState = sliceBetween(main, 'getHerdState: () => ({', '\n  }),');
  assert.match(herdState, /activeHerd\(\)\.phase/, 'debug herd state follows the active mode');
  const settle = sliceBetween(main, 'function settleChallenge() {', 'return result;');
  assert.match(settle, /if \(settledRunId === runId\) return lastSettlementResult;/, 'settlement is idempotent per run');
  assert.match(settle, /session\.state !== 'result'/, 'settlement refuses to run outside a finished challenge');
  const frame = sliceBetween(main, 'function frame(now) {', 'renderedFrames += 1;');
  assert.match(frame, /stepChallengeClock\(wallDt\);/, 'the countdown uses the real rAF wall delta');
  assert.match(frame, /advanceSimulation\(dt\);/, 'the world is advanced with the clamped physics dt');
  assert.match(frame, /if \(session\.state === 'result' && session\.mode === 'challenge'\) settleChallenge\(\);/, 'a result reached inside the simulation is settled in the same frame');
});

test('challenge discovery keeps run codex, session score and permanent codex aligned, merging immediately', () => {
  const main = read('src/main.js');
  const advance = sliceBetween(main, 'function advanceSimulation(dt) {', 'return true;');
  const challengeBranch = sliceBetween(advance, "if (session.state === 'challenge') {", '} else {');
  assert.match(challengeBranch, /const discoveries = stepObservation\(observationState, dt, \{ boat, schools \}\);/);
  assert.match(challengeBranch, /recordDiscovery\(session, event\.speciesId\);/);
  assert.match(challengeBranch, /if \(!runCodex\.discovered\.includes\(event\.speciesId\)\) runCodex\.discovered\.push\(event\.speciesId\);/, 'run codex is kept in sync with scoring');
  assert.match(challengeBranch, /mergeRunDiscoveries\(\)/, 'discovery is merged into the permanent codex immediately');
  const codexState = sliceBetween(main, 'getCodexState: () => {', '\n  },');
  assert.match(codexState, /const view = activeCodex\(\);/, 'observation/score fields follow the active mode');
  assert.match(codexState, /const permanentRows = codexRows\(codex\);/, 'codex rows show the permanent collection');
  assert.match(codexState, /rows: permanentRows,/, 'rows are the permanent collection');
  // 图鉴 UI：展示永久收藏，但观察环读当前模式观察状态。
  const ui = read('src/game/gameplay-ui.js');
  assert.match(ui, /observationCodex/, 'gameplay UI accepts a separate observation codex');
  const split = sliceBetween(ui, 'const resolveCodex', 'const resolveHerd');
  assert.match(split, /resolveObservation/, 'observation ring uses the observation codex resolver');
  const mainUi = sliceBetween(main, 'gameplayUI = createGameplayUI({', '\n});');
  assert.match(mainUi, /\n  codex,/, 'permanent codex drives the codex panel');
  assert.match(mainUi, /observationCodex: activeCodex,/, 'the active (per-run) codex drives the observation ring');
});

test('input binding can be disabled and clears keys/targets when it happens', () => {
  const controls = read('src/game/controls.js');
  assert.match(controls, /setEnabled/, 'controls expose an input gate');
  assert.match(controls, /isInputEnabled/, 'controls expose the gate state');
  const controlsBlock = sliceBetween(controls, 'setEnabled(enabled)', 'dispose()');
  assert.match(controlsBlock, /keys\.clear\(\)/, 'disabling input clears held keys');
  assert.match(controlsBlock, /onClearTarget/, 'disabling input clears the auto-sail target');
  const pointer = sliceBetween(controls, 'const setPointerTarget', 'canvas.addEventListener');
  assert.match(pointer, /if \(!inputEnabled\) return;/, 'click auto-sail is gated');
  const keydown = sliceBetween(controls, 'const onKeyDown', 'const onKeyUp');
  assert.match(keydown, /if \(!inputEnabled\) return;/, 'keyboard driving is gated');
});

test('P and Escape both pause, and Escape closes the codex before pausing', () => {
  const main = read('src/main.js');
  const keyListener = sliceBetween(main, "addEventListener('keydown'", '}, true);');
  assert.ok(keyListener.length > 0, 'main.js registers a capture-phase keydown handler');
  assert.match(keyListener, /KeyP/, 'P is handled');
  assert.match(sliceBetween(keyListener, "if (event.code === 'KeyP')", '} else if'), /if \(session\.state === 'paused'\) resumeRun\(\);/, 'P toggles pause/resume');
  const escapeCodexOpen = sliceBetween(keyListener, "event.code === 'Escape' && gameplayUI?.isPanelOpen()", '} else if');
  assert.match(escapeCodexOpen, /gameplayUI\.setPanel\(false\);/, 'with the codex open, Escape closes it');
  assert.match(escapeCodexOpen, /event\.stopPropagation\(\);/, 'and stops the pause path from also firing');
  const escapeClosed = sliceBetween(keyListener, "event.code === 'Escape' && session.state === 'challenge'", '}');
  assert.match(escapeClosed, /pauseRun\(\);/, 'with the codex closed, Escape pauses the challenge');
  const ui = read('src/game/gameplay-ui.js');
  assert.match(ui, /isOverlayOpen/, 'the codex shortcut is ignored while menu/pause/result overlays are open');
  const uiKeydown = sliceBetween(ui, 'const onKeyDown', 'addEventListener');
  assert.match(uiKeydown, /event\.stopPropagation\(\);/, 'the codex panel stops propagation when it consumes Escape');
});

test('index.html exposes the menu, challenge HUD, pause and result panels', () => {
  const html = read('index.html');
  for (const id of ['main-menu', 'menu-free', 'menu-challenge', 'challenge-hud', 'challenge-timer', 'challenge-score', 'pause-button', 'pause-panel', 'pause-resume', 'pause-restart', 'pause-menu', 'result-panel', 'result-title', 'result-detail', 'result-again', 'result-free', 'challenge-best']) {
    assert.match(html, new RegExp(`id="${id}"`), `missing #${id}`);
  }
  assert.match(html, /看海放松是底色，惊鱼是玩法/, 'the menu explains the product idea');
  assert.match(html, /自由巡航/);
  assert.match(html, /3分钟惊鱼挑战|3 分钟惊鱼挑战/);
});

test('styles keep the light DOM overlay strategy and no new runtime dependency', () => {
  const css = read('src/styles.css');
  assert.match(css, /\.main-menu|\.menu-panel/);
  assert.match(css, /\.hud-challenge/);
  assert.match(css, /\.panel|\.overlay/, 'pause and result panels share the shared panel/overlay style');
  const pkg = JSON.parse(read('package.json'));
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ['three', 'vite'], 'no new runtime dependency');
});
