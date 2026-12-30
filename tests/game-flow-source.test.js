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
  const advance = sliceBetween(main, 'function advanceSimulation(dt, wallDt = dt) {', 'return true;');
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
  assert.match(frame, /advanceSimulation\(dt, wallDt\);/, 'pass clamped physics dt and real elapsed seconds separately');
  assert.match(advance, /stepTrail\(trailRun, dt, boat, schools, wallDt\)/, 'a slow frame must not improve the trail time');
  assert.match(visibility, /if \(isSimulationRunning\(session\)\) pauseRun\(\);/, 'tab hiding must pause trails as well');
  assert.match(frame, /if \(session\.state === 'result' && session\.mode === 'challenge'\) settleChallenge\(\);/, 'a result reached inside the simulation is settled in the same frame');
});

test('challenge discovery keeps run codex, session score and permanent codex aligned, merging immediately', () => {
  const main = read('src/main.js');
  const advance = sliceBetween(main, 'function advanceSimulation(dt, wallDt = dt) {', 'return true;');
  const challengeBranch = sliceBetween(advance, "if (session.state === 'challenge') {", '} else {');
  assert.match(challengeBranch, /const discoveries = stepObservation\(observationState, dt, \{ boat, schools \}\);/);
  assert.match(challengeBranch, /recordDiscovery\(session, event\.speciesId\);/);
  assert.match(challengeBranch, /if \(!runCodex\.discovered\.includes\(event\.speciesId\)\) runCodex\.discovered\.push\(event\.speciesId\);/, 'run codex is kept in sync with scoring');
  assert.match(challengeBranch, /saveDiscovery\(event\.speciesId\)/, 'only the new discovery is merged into the permanent codex immediately');
  const award = sliceBetween(main, 'function awardRunSummary() {', 'return result;');
  assert.ok(award.length > 0);
  assert.doesNotMatch(award, /runCodex|saveDiscovery|persistCodexState|mergeRunDiscoveries/, 'settlement may not restore a cleared collection');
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

// R6-A 终审整改：P 与 Escape 在两种模式下都暂停；图鉴打开时 Escape 只关图鉴。
test('P and Escape both pause in either mode, and Escape closes the codex before pausing', () => {
  const main = read('src/main.js');
  const keyListener = sliceBetween(main, "addEventListener('keydown'", '}, true);');
  assert.ok(keyListener.length > 0, 'main.js registers a capture-phase keydown handler');
  assert.match(keyListener, /KeyP/, 'P is handled');
  // P：只看当前是否已暂停，不按模式分支 → 两种模式都能暂停和继续。
  const pBranch = sliceBetween(keyListener, "if (event.code === 'KeyP')", '} else if');
  assert.match(pBranch, /if \(session\.state === 'paused'\) resumeRun\(\);/, 'P toggles pause/resume');
  assert.match(pBranch, /pauseRun\(\);/, 'P pauses when not paused');
  assert.doesNotMatch(pBranch, /session\.mode|'challenge'|'freeRoam'/, 'P does not branch on the game mode');
  const escapeCodexOpen = sliceBetween(keyListener, "event.code === 'Escape' && gameplayUI?.isPanelOpen()", '} else if');
  assert.match(escapeCodexOpen, /gameplayUI\.setPanel\(false\);/, 'with the codex open, Escape closes it');
  assert.match(escapeCodexOpen, /event\.stopPropagation\(\);/, 'and stops the pause path from also firing');
  assert.doesNotMatch(escapeCodexOpen, /pauseRun\(\);/, 'the codex branch never pauses on the same key press');
  const escapePauseStart = "event.code === 'Escape' && (session.state === 'challenge' || session.state === 'freeRoam' || session.state === 'trail')";
  const escapeClosed = sliceBetween(keyListener, escapePauseStart, '}');
  assert.match(escapeClosed, /pauseRun\(\);/, 'with the codex closed, Escape pauses challenge, free roam and fish trails');
  // 优先级：图鉴分支在前，暂停分支是紧随其后的 else if —— 同一次 Escape 只会被图鉴分支消费。
  const codexIndex = keyListener.indexOf('gameplayUI?.isPanelOpen()');
  const pauseIndex = keyListener.indexOf(escapePauseStart);
  assert.ok(codexIndex >= 0 && pauseIndex > codexIndex, 'the codex branch is checked before the pause branch');
  assert.match(keyListener.slice(codexIndex, pauseIndex), /\}\s*else if \($/, 'the pause branch is chained after the codex branch');
  // 暂停期间挑战计时冻结：倒计时只认 challenge 状态。
  const clock = sliceBetween(main, 'function stepChallengeClock(realSeconds) {', '\n}');
  assert.match(clock, /if \(session\.state !== 'challenge'\) return;/, 'the countdown does not advance while paused');
  // 结算同样关门禁：结算面板期间驾驶按键不会进入按键集合。
  // 结束标记必须与源码一致（`return result;` 之后换行再 `}`）：写错时切片会一直切到文件末尾，
  // 把后面 pauseRun / resumeRun 里的 applyInputGate() 也算进来，断言就成了空转。
  const settle = sliceBetween(main, 'function settleChallenge() {', 'return result;');
  assert.ok(settle.length > 0, 'settleChallenge body must be found in main.js');
  assert.match(settle, /applyInputGate\(\);/, 'settling closes the input gate');
  // 暂停 / 继续走同一对会话函数，与模式无关：暂停清输入并关门禁，继续按恢复的模式重新开门禁。
  const pauseRun = sliceBetween(main, 'function pauseRun() {', '\n}');
  assert.match(pauseRun, /if \(!pauseSession\(session\)\) return false;/, 'pausing is decided by the session');
  assert.match(pauseRun, /clearInputAndTargets\(\);/, 'pausing drops held keys and the auto-sail target');
  assert.match(pauseRun, /applyInputGate\(\);/, 'pausing closes the input gate');
  const resumeRun = sliceBetween(main, 'function resumeRun() {', '\n}');
  assert.match(resumeRun, /if \(!resumeSession\(session\)\) return false;/, 'resuming is decided by the session');
  assert.match(resumeRun, /applyInputGate\(\);/, 'resuming reopens the input gate for the restored mode');
  for (const body of [pauseRun, resumeRun]) {
    assert.doesNotMatch(body, /startRun\(|resetCodexObservation|clearCodexState|createRunCodex/, 'pause/resume continues the same run and must not reset or restart anything');
  }
  const ui = read('src/game/gameplay-ui.js');
  assert.match(ui, /isOverlayOpen/, 'the codex shortcut is ignored while menu/pause/result overlays are open');
  const uiKeydown = sliceBetween(ui, 'const onKeyDown', 'addEventListener');
  assert.match(uiKeydown, /event\.stopPropagation\(\);/, 'the codex panel stops propagation when it consumes Escape');
});

// R6-A 终审整改：新一局复位观察进度，但保留永久图鉴。
test('a new run resets observation progress but never the permanent codex', () => {
  const gameplay = read('src/game/gameplay.js');
  const reset = sliceBetween(gameplay, 'export function resetCodexObservation', '\n}');
  assert.match(reset, /state\.progress = \{\};/);
  assert.match(reset, /state\.targetSchoolId = null;/);
  assert.match(reset, /state\.targetSpeciesId = null;/);
  assert.doesNotMatch(reset, /discovered/, 'the reset must never touch permanent discoveries');
  assert.doesNotMatch(reset, /storage|persist|save|removeItem/, 'the reset must not touch the saved codex');
  const main = read('src/main.js');
  const startRun = sliceBetween(main, 'function startRun(mode) {', 'return session.state;');
  assert.match(startRun, /resetRun\(\);/, 'every new run goes through the full reset');
  assert.match(startRun, /startFreeRoam\(session\);/, 'free roam is still started by the session');
  for (const name of ['pauseRun', 'resumeRun']) {
    const body = sliceBetween(main, `function ${name}() {`, '\n}');
    // 片段为空时下面的否定断言会无声通过，所以先确认确实切到了函数体。
    assert.ok(body.length > 0, `${name} body must be found in main.js`);
    assert.doesNotMatch(body, /resetCodexObservation|clearCodexState/, `${name} must not reset observation: it continues the current run`);
  }
  // 回菜单与重新开始都经过 startRun：旧观察进度不会跨局累计。
  const returnToFreeRoam = sliceBetween(main, 'function returnToFreeRoam() {', '\n}');
  assert.match(returnToFreeRoam, /startRun\('freeRoam'\)/);
  const restartRun = sliceBetween(main, 'function restartRun() {', '\n}');
  assert.match(restartRun, /return startRun\(mode\);/);
  // 统一复位 resetRun() 与 startRun() 保持一致：同样只清观察运行状态。返回菜单与复位都不清永久图鉴。
  const resetFn = sliceBetween(main, 'function resetRun() {', '\n}');
  const returnToMenu = sliceBetween(main, 'function returnToMenu() {', '\n}');
  assert.ok(resetFn.length > 0 && returnToMenu.length > 0, 'resetRun and returnToMenu bodies must be found in main.js');
  assert.match(resetFn, /resetCodexObservation\(codex\);/, 'the full reset also clears the previous observation state');
  assert.match(resetFn, /runCodex = createRunCodex\(\);/, 'the challenge keeps its own fresh run codex');
  assert.match(resetFn, /gameplayUI\?\.resetRun\(\);/, 'the reset also removes stale confirmations and messages');
  for (const body of [resetFn, returnToMenu]) {
    assert.doesNotMatch(body, /clearCodexState/, 'returning to the menu or resetting the world must not clear the permanent codex');
  }
});

test('index.html exposes the menu, challenge HUD, pause and result panels', () => {
  const html = read('index.html');
  for (const id of ['main-menu', 'menu-free', 'menu-challenge', 'challenge-hud', 'challenge-timer', 'challenge-score', 'pause-button', 'pause-panel', 'pause-resume', 'pause-restart', 'pause-menu', 'result-panel', 'result-title', 'result-detail', 'result-again', 'result-free', 'challenge-best']) {
    assert.match(html, new RegExp(`id="${id}"`), `missing #${id}`);
  }
  assert.match(html, /看海放松是底色，惊鱼是玩法/, 'the menu explains the product idea');
  assert.match(html, /自由远航/);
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
