import test from 'node:test';
import assert from 'node:assert/strict';

const { createAudioSystem, MASTER_GAIN } = await import('../src/game/audio.js');

class Param {
  constructor(value = 0) { this.value = value; }
  cancelScheduledValues() {}
  setTargetAtTime(value) { this.value = value; }
  setValueAtTime(value) { this.value = value; }
  exponentialRampToValueAtTime(value) { this.value = value; }
}

class Node {
  constructor(kind) { this.kind = kind; this.connections = []; }
  connect(target) { this.connections.push(target); return target; }
  disconnect() { this.connections.length = 0; }
}

class Context {
  constructor({ fail = null } = {}) {
    this.fail = fail;
    this.state = 'suspended';
    this.currentTime = 0;
    this.sampleRate = 44100;
    this.destination = new Node('destination');
    this.listeners = new Set();
    this.nodes = [];
  }
  addEventListener(type, callback) { if (type === 'statechange') this.listeners.add(callback); }
  removeEventListener(type, callback) { if (type === 'statechange') this.listeners.delete(callback); }
  createGain() {
    this.gainCalls = (this.gainCalls ?? 0) + 1;
    if (this.fail === 'gain' && this.gainCalls === 3) {
      throw new Error('engine gain unavailable');
    }
    const node = new Node('gain');
    node.gain = new Param(1);
    this.nodes.push(node);
    return node;
  }
  createOscillator() {
    this.oscillatorCalls = (this.oscillatorCalls ?? 0) + 1;
    if (this.fail === 'oscillator' && this.oscillatorCalls === 1) throw new Error('engine oscillator unavailable');
    const node = new Node('oscillator');
    node.frequency = new Param(440);
    node.start = () => {};
    node.stop = () => {};
    this.nodes.push(node);
    return node;
  }
  createBiquadFilter() {
    this.filterCalls = (this.filterCalls ?? 0) + 1;
    if (this.fail === 'filter' && this.filterCalls === 1) throw new Error('engine filter unavailable');
    const node = new Node('filter');
    node.frequency = new Param(350);
    node.Q = new Param(0.7);
    this.nodes.push(node);
    return node;
  }
  resume() { this.state = 'running'; return Promise.resolve(); }
  close() { this.state = 'closed'; return Promise.resolve(); }
}

function storage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { map, getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, String(value)) };
}

const enabled = () => storage({ 'haidao.audio.v1': JSON.stringify({ version: 1, enabled: true }) });
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

test('engine chain failure is isolated from runtime and event/result buses', async () => {
  const context = new Context({ fail: 'oscillator' });
  const system = createAudioSystem({ audioContextFactory: () => context, storage: enabled() });
  assert.equal(system.activateFromGesture(), true);
  await flush();

  assert.equal(system.getState().runtimeStatus, 'running');
  assert.equal(system.getState().engineStatus, 'unavailable');
  system.setGameActive(true);
  system.updateEngine({ speed: 3, boostProgress: 0, active: true });
  const failed = system.getState();
  assert.equal(failed.runtimeStatus, 'running');
  assert.equal(failed.engineStatus, 'unavailable');
  assert.match(failed.engineError, /engine oscillator unavailable/);
  assert.equal(failed.isAudible, true);
  assert.equal(system.playDiscovery('silver'), true, 'discovery remains on the master bus');
  system.setGameActive(false);
  assert.equal(system.playChallengeSuccess(), true, 'result cue remains on the result bus');
  assert.equal(system.getState().resultGain, MASTER_GAIN);
});

test('engine failure does not retry node creation on every update frame', async () => {
  const context = new Context({ fail: 'filter' });
  const system = createAudioSystem({ audioContextFactory: () => context, storage: enabled() });
  system.activateFromGesture();
  await flush();
  system.setGameActive(true);
  system.updateEngine({ speed: 3, boostProgress: 0, active: true });
  const created = context.nodes.length;
  for (let i = 0; i < 120; i += 1) system.updateEngine({ speed: 3, boostProgress: i % 2, active: true });
  assert.equal(context.nodes.length, created, 'failed engine chain is not rebuilt every frame');
  assert.equal(system.getState().engineStatus, 'unavailable');
});

test('engine gain failure is isolated just like oscillator/filter failures', async () => {
  const context = new Context({ fail: 'gain' });
  const system = createAudioSystem({ audioContextFactory: () => context, storage: enabled() });
  system.activateFromGesture();
  await flush();
  const state = system.getState();
  assert.equal(state.runtimeStatus, 'running');
  assert.equal(state.engineStatus, 'unavailable');
  assert.match(state.engineError, /engine gain unavailable/);
  system.setGameActive(true);
  assert.equal(system.playDiscovery('yellow'), true, 'event cues survive an engine gain failure');
});

test('toggleMuted only enables idle/suspended saved preferences and closes running/unavailable audio', async () => {
  const context = new Context();
  const storageRef = enabled();
  const system = createAudioSystem({ audioContextFactory: () => context, storage: storageRef });
  assert.equal(system.toggleMuted(), true, 'idle saved preference stays enabled and activates');
  assert.equal(JSON.parse(storageRef.map.get('haidao.audio.v1')).enabled, true);
  await flush();
  assert.equal(system.getState().runtimeStatus, 'running');
  assert.equal(system.toggleMuted(), false, 'running audio closes on the next button action');
  assert.equal(system.getState().runtimeStatus, 'idle');
  assert.equal(JSON.parse(storageRef.map.get('haidao.audio.v1')).enabled, false);
  assert.equal(system.toggleMuted(), true, 'a second button action re-enables the preference');
  assert.equal(JSON.parse(storageRef.map.get('haidao.audio.v1')).enabled, true);
});

test('implicit activation may refuse retrying unavailable runtime while a real gesture retries by default', async () => {
  let resumeAttempts = 0;
  const contexts = [];
  const system = createAudioSystem({
    audioContextFactory: () => {
      const context = new Context();
      contexts.push(context);
      context.resume = () => {
        resumeAttempts += 1;
        if (resumeAttempts === 1) return Promise.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }));
        context.state = 'running';
        return Promise.resolve();
      };
      return context;
    },
    storage: enabled(),
  });
  assert.equal(system.activateFromGesture(), true);
  await flush();
  assert.equal(system.getState().runtimeStatus, 'unavailable');
  const context = contexts[0];
  context.state = 'running';
  for (const callback of context.listeners) callback();
  assert.equal(system.getState().runtimeStatus, 'unavailable', 'late statechange cannot bypass close-and-reopen retry');
  context.state = 'suspended';
  for (const callback of context.listeners) callback();
  assert.equal(system.getState().runtimeStatus, 'unavailable', 'late suspended statechange also stays unavailable');
  assert.equal(system.activateFromGesture({ retryUnavailable: false }), false);
  assert.equal(resumeAttempts, 1, 'implicit activation does not retry an unavailable runtime');
  assert.equal(system.activateFromGesture(), true);
  await flush();
  assert.equal(resumeAttempts, 2, 'real gesture retries the unavailable runtime');
  assert.equal(system.getState().runtimeStatus, 'running');
  assert.equal(contexts.length, 1, 'a suspended context can be retried without rebuilding');
});
