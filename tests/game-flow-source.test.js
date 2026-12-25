import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('main.js runs the world on one simulation clock that only advances during active play', () => {
  const main = read('src/main.js');
  assert.match(main, /simulationTime/, 'single simulation clock');
  assert.match(main, /advanceSimulation/, 'one helper advances the world');
  assert.match(main, /isSimulationRunning\(session\)/, 'the loop asks the session whether to advance');
  assert.match(main, /function advanceSimulation\(dt\) \{[\s\S]*?if \(!isSimulationRunning\(session\)\) return false;[\s\S]*?simulationTime \+= dt;/, 'simulationTime only advances during active play');
  assert.match(main, /atmosphere\?\.update\(t, dt\);/, 'day/night is driven by the simulation clock');
  assert.match(main, /ambientLife\?\.update\(t, dt\);/, 'ambient life is driven by the simulation clock');
  assert.match(main, /updateWater\(ocean, t, boat\);/, 'water is driven by the simulation clock');
  assert.doesNotMatch(main, /fishSystem\.update\(dt, boat, t\)/, 'raw rAF time must not feed the fish clock');
  assert.doesNotMatch(main, /atmosphere\?\.update\((?:now|performance)/, 'raw wall/rAF time must not feed the day/night clock');
  assert.doesNotMatch(main, /ambientLife\?\.update\((?:now|performance)/, 'raw wall/rAF time must not feed ambient life');
  assert.doesNotMatch(main, /updateWater\(ocean, (?:now|performance\.now)/, 'raw wall/rAF time must not feed the water shader');
  assert.match(main, /visibilitychange[\s\S]{0,400}pauseRun\(\)|pauseRun\(\)[\s\S]{0,400}visibilitychange/, 'tab hiding pauses the run');
  assert.match(main, /resetRun\(\)/, 'one resetRun() restores the whole world');
  assert.match(main, /createSceneWorld\(/, 'the scene is still created exactly once by the existing factory');
  assert.match(main, /runCodex/, 'challenge observation uses a per-run codex');
  assert.match(main, /persistCodexState/, 'permanent codex persistence is kept');
  assert.match(main, /getHerdState:\s*\(\) => \(\{[\s\S]{0,400}activeHerd\(\)\.phase/, 'debug herd state must follow the active mode');
  assert.match(main, /getCodexState:\s*\(\) => \{[\s\S]{0,200}activeCodex\(\)/, 'debug codex state must follow the active mode');
  assert.match(main, /function settleChallenge\(\) \{[\s\S]{0,260}session\.state !== 'result'/, 'settlement refuses to run outside a finished challenge');
  assert.match(main, /settledRunId === runId/, 'settlement is idempotent per run');
  assert.match(main, /advanceSimulation\(dt\);[\s\S]{0,220}settleChallenge\(\);/, 'a herd success that ends the run is still settled in the same frame');
});

test('input binding can be disabled and clears keys/targets when it happens', () => {
  const controls = read('src/game/controls.js');
  assert.match(controls, /setEnabled/, 'controls expose an input gate');
  assert.match(controls, /isInputEnabled/, 'controls expose the gate state');
  const controlsBlock = controls.slice(controls.indexOf('setEnabled(enabled)'));
  assert.match(controlsBlock, /keys\.clear\(\)/, 'disabling input clears held keys');
  assert.match(controlsBlock, /onClearTarget/, 'disabling input clears the auto-sail target');
});

test('P and Escape both pause, and Escape closes the codex before pausing', () => {
  const main = read('src/main.js');
  assert.match(main, /event\.code === 'KeyP'[\s\S]{0,160}if \(session\.state === 'paused'\) resumeRun\(\);/, 'P toggles pause/resume');
  assert.match(main, /event\.code === 'Escape' && gameplayUI\?\.isPanelOpen\(\)[\s\S]{0,120}setPanel\(false\)[\s\S]{0,80}stopPropagation\(\)/, 'with the codex open, Escape closes it and stops the pause handler');
  assert.match(main, /event\.code === 'Escape' && session\.state === 'challenge'\)[\s\S]{0,80}pauseRun\(\)/, 'with the codex closed, Escape pauses the challenge');
  assert.match(main, /addEventListener\('keydown'[\s\S]{0,2400}\}, true\);/, 'the keyboard handler runs in the capture phase so it can claim Escape');
  const ui = read('src/game/gameplay-ui.js');
  assert.match(ui, /isOverlayOpen/, 'the codex shortcut is ignored while menu/pause/result overlays are open');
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
