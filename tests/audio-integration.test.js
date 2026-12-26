import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

function sliceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  if (start < 0) return '';
  if (!endMarker) return source.slice(start);
  const end = source.indexOf(endMarker, start);
  return end < 0 ? source.slice(start) : source.slice(start, end + endMarker.length);
}

test('audio module stays free of three.js and has no external audio dependency', () => {
  const audio = read('src/game/audio.js');
  assert.doesNotMatch(audio, /from 'three'/);
  assert.doesNotMatch(audio, /howler|tone\.js|tonejs/i);
  assert.match(audio, /createAudioSystem/);
  const pkg = JSON.parse(read('package.json'));
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ['three', 'vite']);
});

test('main.js wires audio into boat, fish splash, observation, herd and settlement', () => {
  const main = read('src/main.js');
  assert.match(main, /import \{ createAudioSystem \} from '\.\/game\/audio\.js';/);
  assert.match(main, /import \{[\s\S]{0,200}createObservationMonitor[\s\S]{0,200}\} from '\.\/game\/observation-feedback\.js';/);

  const boat = sliceBetween(main, 'function updateBoat(dt) {', 'updateIslandStatus();');
  assert.match(boat, /audio\?\.updateEngine\(\{[\s\S]{0,200}speed: boat\.speed,[\s\S]{0,120}boostProgress: boat\.boostProgress,/, 'engine reads real boat.speed/boostProgress');
  assert.match(boat, /active: isSimulationRunning\(session\) && session\.state !== 'result'/, 'engine only active while sailing');
  assert.doesNotMatch(boat, /boat\.speed\s*=|boat\.boostProgress\s*=[^=]/, 'audio never writes boat physics');

  assert.match(main, /onSplash: event => \{[\s\S]{0,260}splashSystem\.emitSplash\([\s\S]{0,120}audio\?\.playSplash\(\);/, 'group splash triggers the water sound');
  const herd = sliceBetween(main, 'function updateHerd(dt) {', 'function activeCodex()');
  assert.match(herd, /session\.state === 'challenge'\) \{[\s\S]{0,160}recordHerdSuccess/, 'challenge herd success is recorded, not played directly');
  assert.match(herd, /audio\?\.playHerdSuccess\(\)/, 'free-roam herd success plays the success chord');
  const beginHerd = sliceBetween(main, 'function beginHerd() {', 'function cancelHerd()');
  assert.match(beginHerd, /audio\?\.resetHerdCue\?\.\(\)/, 'a new herd attempt re-arms the one-shot success cue');
  assert.match(beginHerd, /startHerd\(target\)/, 'beginHerd drives the same herd state as the HUD button');

  const settle = sliceBetween(main, 'function settleChallenge() {', 'return result;');
  assert.match(settle, /if \(settledRunId === runId\) return lastSettlementResult;/, 'settlement is idempotent');
  assert.match(settle, /audio\?\.setGameActive\(false\)/, 'settlement stops the engine');
  assert.match(settle, /if \(result\.success\) audio\?\.playChallengeSuccess\(\);[\s\S]{0,80}else audio\?\.playChallengeFailure\(\);/, 'result tone follows the real result once');
  assert.ok(settle.length > 0, 'settleChallenge block is non-empty');
  const startRun = sliceBetween(main, 'function startRun(mode) {', 'function pauseRun()');
  assert.match(startRun, /audio\?\.startRun\(\)/, 'a new run resets per-run audio de-duplication');
  assert.match(startRun, /audio\?\.setGameActive\(true\)/);
  assert.doesNotMatch(startRun, /activateFromGesture/, 'startRun itself never creates an AudioContext (debug calls are not user gestures)');
  const menuActions = sliceBetween(main, 'gameUI = createGameUI({', '});');
  for (const handler of ['startFreeRoam', 'startChallenge', 'restart', 'again', 'freeRoam']) {
    assert.match(menuActions, new RegExp(`${handler}: \\(\\) => \\{ audio\\?\\.activateFromGesture\\(\\)`), `${handler} is a real user gesture and may activate audio`);
  }
  assert.doesNotMatch(startRun, /setMuted\(|toggleMuted\(|localStorage/, 'starting a run never turns sound on by itself');
  const pauseRun = sliceBetween(main, 'function pauseRun() {', 'function resumeRun()');
  assert.match(pauseRun, /audio\?\.setGameActive\(false\)/, 'pause fades the engine');
  const resumeRun = sliceBetween(main, 'function resumeRun() {', 'function restartRun()');
  assert.match(resumeRun, /audio\?\.activateFromGesture\(\)[\s\S]{0,120}audio\?\.setGameActive\(true\)/, 'resume restores engine at current speed');
  const returnMenu = sliceBetween(main, 'function returnToMenu() {', 'function returnToFreeRoam()');
  assert.match(returnMenu, /audio\?\.setGameActive\(false\)/, 'returning to the menu silences the engine');
  const visibility = sliceBetween(main, "document.addEventListener('visibilitychange'", 'resume();');
  assert.match(visibility, /audio\?\.setGameActive\(false\)/, 'tab hiding fades audio out');
  assert.match(main, /pagehide[\s\S]{0,120}audio\?\.dispose/, 'page unload disposes audio');
});

test('observation feedback is checked around stepObservation for both modes without changing the rules', () => {
  const main = read('src/main.js');
  const advance = sliceBetween(main, 'function advanceSimulation(dt) {', 'return true;');
  assert.match(advance, /const observationBefore = observationSnapshot\(observationState\);/, 'snapshot before stepObservation');
  assert.match(advance, /observationMonitor\.check\(observationBefore, observationSnapshot\(observationState\), \{ discovered: discoveredNow \}\)/, 'interruption is decided from before/after snapshots');
  assert.match(advance, /if \(interrupted\) gameplayUI\?\.showToast\(interrupted\.message, 3\.6\);/, 'shows the interruption hint');
  assert.match(advance, /audio\?\.playDiscovery\(event\.speciesId\);/, 'discovery event plays the cue');
  // 观察规则阈值仍来自 gameplay.js，main.js 不写观察规则
  const gameplay = read('src/game/gameplay.js');
  assert.match(gameplay, /OBSERVE_RADIUS = 10/);
  assert.match(gameplay, /OBSERVE_MAX_SPEED = 1\.8/);
  assert.match(gameplay, /OBSERVE_DURATION = 2\.5/);
  assert.match(gameplay, /OBSERVE_DECAY_RATE = 2/);
  assert.doesNotMatch(advance, /state\.progress\s*\[|observationState\.progress\s*\[/, 'main.js never edits observation progress directly');
});

test('sound toggles exist in menu, HUD, pause and result and stay synchronized', () => {
  const html = read('index.html');
  for (const id of ['sound-toggle', 'menu-sound', 'pause-sound', 'result-sound']) {
    assert.match(html, new RegExp(`id="${id}"[^>]*aria-pressed="false"[^>]*data-muted="true"[^>]*>声音：关<`), `${id} starts muted with correct ARIA`);
  }
  assert.match(html, /id="sound-toggle"[^>]*class="reset-button sound-button"/, 'sound button sits in the top HUD beside reset');
  const ui = read('src/game/game-ui.js');
  assert.match(ui, /export function formatSoundButton/);
  assert.match(ui, /updateAudioState\(state\)/);
  const soundBlock = sliceBetween(ui, 'updateAudioState(state) {', 'elements:');
  assert.match(soundBlock, /setAttribute\('aria-pressed', String\(enabled\)\)/);
  assert.match(soundBlock, /textContent = text/);
  assert.match(ui, /actions\.toggleSound/, 'all sound buttons route through one action');
  const main = read('src/main.js');
  const action = sliceBetween(main, 'toggleSound: () => {', '},');
  assert.match(action, /audio\?\.toggleMuted\(\)/);
  assert.doesNotMatch(action, /pauseRun|resumeRun|startRun|tickChallenge|recordDiscovery/, 'toggling sound never changes game state, timer or score');
  const css = read('src/styles.css');
  assert.match(css, /\.sound-button/);
});
