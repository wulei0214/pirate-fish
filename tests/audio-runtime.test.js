import test from 'node:test';
import assert from 'node:assert/strict';

class Param {
  constructor(value = 0) {
    this._value = value;
    this.events = [];
  }

  get value() { return this._value; }
  set value(next) { this._value = Number(next); }
  setValueAtTime(value, time) { this._value = Number(value); this.events.push({ kind: 'setValueAtTime', value, time }); }
  setTargetAtTime(value, time, constant) { this._value = Number(value); this.events.push({ kind: 'setTargetAtTime', value, time, constant }); }
  exponentialRampToValueAtTime(value, time) { this._value = Number(value); this.events.push({ kind: 'exponentialRampToValueAtTime', value, time }); }
  cancelScheduledValues(time) { this.events.push({ kind: 'cancelScheduledValues', time }); }
}

class Node {
  constructor(kind) {
    this.kind = kind;
    this.disconnected = false;
    this.connections = [];
  }

  connect(target) { this.connections.push(target); return target; }
  disconnect() { this.disconnected = true; this.connections.length = 0; }
}

class FakeContext {
  constructor({ failGain = false, resumeDeferred = false } = {}) {
    this.state = 'suspended';
    this.currentTime = 0;
    this.sampleRate = 44100;
    this.destination = new Node('destination');
    this.listeners = new Set();
    this.failGain = failGain;
    this.resumeDeferred = resumeDeferred;
    this.resumeResolve = null;
    this.gainCalls = 0;
    this.gains = [];
    this.closed = false;
  }

  addEventListener(type, callback) {
    if (type === 'statechange') this.listeners.add(callback);
  }

  removeEventListener(type, callback) {
    if (type === 'statechange') this.listeners.delete(callback);
  }

  emitState(next) {
    this.state = next;
    for (const callback of [...this.listeners]) callback();
  }

  createGain() {
    this.gainCalls += 1;
    if (this.failGain && this.gainCalls === 2) throw new Error('gain bus unavailable');
    const node = new Node('gain');
    node.gain = new Param(1);
    this.gains.push(node);
    return node;
  }

  createOscillator() {
    const node = new Node('oscillator');
    node.frequency = new Param(440);
    node.type = 'sine';
    node.start = () => {};
    node.stop = () => {};
    return node;
  }

  createBiquadFilter() {
    const node = new Node('filter');
    node.frequency = new Param(350);
    node.Q = new Param(0.7);
    node.type = 'lowpass';
    return node;
  }

  resume() {
    if (this.resumeDeferred) {
      return new Promise(resolve => {
        this.resumeResolve = () => {
          this.emitState('running');
          resolve();
        };
      });
    }
    this.emitState('running');
    return Promise.resolve();
  }

  close() {
    this.closed = true;
    this.emitState('closed');
    return Promise.resolve();
  }
}

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
  };
}

const { createAudioSystem, MASTER_GAIN } = await import('../src/game/audio.js');

test('failed gain-chain initialization discards the context so activation retries with a fresh chain', async () => {
  const contexts = [];
  const system = createAudioSystem({
    storage: memoryStorage(),
    audioContextFactory: () => {
      const context = new FakeContext({ failGain: contexts.length === 0 });
      contexts.push(context);
      return context;
    },
  });

  system.setMuted(false);
  assert.equal(contexts.length, 1);
  assert.equal(system.getState().runtimeStatus, 'unavailable');
  assert.equal(system.getState().contextCreated, false);
  assert.equal(system.getState().isAudible, false);

  assert.equal(system.activateFromGesture(), true);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(contexts.length, 2, 'retry must construct a new context after the failed chain');
  assert.equal(system.getState().runtimeStatus, 'running');
  assert.equal(system.getState().isAudible, true);
  system.setGameActive(true);
  assert.equal(system.playDiscovery('silver'), true);
});

test('suspended and interrupted contexts stop consuming cues, recover on activation, and closed contexts can rebuild', async () => {
  const contexts = [];
  const stateChanges = [];
  const system = createAudioSystem({
    storage: memoryStorage(),
    onChange: state => stateChanges.push(state),
    audioContextFactory: () => {
      const context = new FakeContext();
      contexts.push(context);
      return context;
    },
  });

  system.setMuted(false);
  await new Promise(resolve => setTimeout(resolve, 0));
  const first = contexts[0];
  system.setGameActive(true);
  assert.equal(system.getState().runtimeStatus, 'running');
  assert.equal(first.gains[0].gain.value, MASTER_GAIN, 'running state applies MASTER_GAIN to the real master bus');
  assert.equal(first.gains[1].gain.value, MASTER_GAIN, 'running state applies MASTER_GAIN to the real result bus');
  assert.equal(system.playDiscovery('silver'), true);

  first.emitState('suspended');
  assert.equal(system.getState().runtimeStatus, 'suspended');
  assert.equal(system.getState().isAudible, false);
  assert.equal(first.gains[0].gain.value, 0, 'suspended state zeros the real master bus');
  assert.equal(first.gains[1].gain.value, 0, 'suspended state zeros the real result bus');
  assert.equal(system.playDiscovery('yellow'), false);

  first.emitState('interrupted');
  assert.equal(system.getState().runtimeStatus, 'suspended');
  assert.equal(system.playDiscovery('pink'), false);
  assert.equal(first.gains[0].gain.value, 0, 'interrupted state keeps the real master bus at zero');
  assert.equal(first.gains[1].gain.value, 0, 'interrupted state keeps the real result bus at zero');

  assert.equal(system.activateFromGesture(), true);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(system.getState().runtimeStatus, 'running');
  assert.equal(system.getState().isAudible, true);
  assert.equal(first.gains[0].gain.value, MASTER_GAIN, 'recovered state restores the real master bus');
  assert.equal(first.gains[1].gain.value, MASTER_GAIN, 'recovered state restores the real result bus');
  assert.equal(system.playDiscovery('yellow'), true);

  first.emitState('closed');
  assert.equal(system.getState().runtimeStatus, 'unavailable');
  assert.equal(system.getState().contextState, 'closed');
  assert.equal(system.getState().isAudible, false);
  assert.equal(system.playDiscovery('blue'), false);
  assert.equal(first.listeners.size, 0, 'closed context must be unbound');

  assert.equal(system.activateFromGesture(), true);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(contexts.length, 2, 'a closed context is recoverable through a new activation');
  assert.equal(system.getState().runtimeStatus, 'running');
  assert.equal(contexts[1].gains[0].gain.value, MASTER_GAIN, 'rebuilt context restores the real master bus');
  assert.equal(contexts[1].gains[1].gain.value, MASTER_GAIN, 'rebuilt context restores the real result bus');
  const beforeStaleState = stateChanges.length;
  first.emitState('running');
  assert.equal(stateChanges.length, beforeStaleState, 'stale context events cannot update the new state');
});

test('dispose unbinds context state listeners and ignores stale resume callbacks', async () => {
  const context = new FakeContext({ resumeDeferred: true });
  const stateChanges = [];
  const system = createAudioSystem({
    storage: memoryStorage(),
    onChange: state => stateChanges.push(state),
    audioContextFactory: () => context,
  });

  system.setMuted(false);
  assert.equal(context.listeners.size, 1);
  const beforeDispose = stateChanges.length;
  system.dispose();
  assert.equal(context.listeners.size, 0);
  context.resumeResolve();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(stateChanges.length, beforeDispose, 'expired resume callbacks cannot notify after dispose');
  context.emitState('running');
  assert.equal(stateChanges.length, beforeDispose, 'disposed contexts stay detached');
});

test('onSaveError only reports failed user preference writes', async () => {
  const saveErrors = [];
  const storage = {
    getItem: () => null,
    setItem: () => { throw new Error('quota exceeded'); },
  };
  const context = new FakeContext();
  const system = createAudioSystem({
    storage,
    audioContextFactory: () => context,
    onSaveError: error => saveErrors.push(error),
  });

  system.setGameActive(true);
  system.setMuted(false);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(saveErrors.length, 1);
  assert.equal(saveErrors[0].key, 'haidao.audio.v1');
  assert.equal(saveErrors[0].enabled, true);
  system.activateFromGesture();
  context.emitState('suspended');
  assert.equal(saveErrors.length, 1, 'runtime transitions do not report preference-save errors');
  system.setMuted(true);
  assert.equal(saveErrors.length, 2);
  assert.equal(saveErrors[1].enabled, false);
});
