import test from 'node:test';
import assert from 'node:assert/strict';

// ---------- 注入式假 WebAudio：记录所有节点创建与参数写入，不依赖声卡 ----------
function createFakeAudio({ resumeFails = false, startTime = 0, deferSplashEnded = false } = {}) {
  const stats = { contexts: 0, oscillators: 0, gains: 0, filters: 0, buffers: 0, bufferSources: 0, resumed: 0, closed: 0 };
  const contexts = [];
  class Param {
    constructor(name, value = 0) { this.name = name; this._value = value; this.events = []; this.lastTarget = null; }
    get value() { return this._value; }
    set value(next) { this._value = Number(next); this.events.push({ kind: 'set', value: this._value }); }
    setValueAtTime(value, time) { this._value = Number(value); this.events.push({ kind: 'setValueAtTime', value: this._value, time }); return this; }
    setTargetAtTime(value, time, constant) { this._value = Number(value); this.lastTarget = { value: this._value, time, constant }; this.events.push({ kind: 'setTargetAtTime', value: this._value, time, constant }); return this; }
    linearRampToValueAtTime(value, time) { this._value = Number(value); this.events.push({ kind: 'linearRampToValueAtTime', value: this._value, time }); return this; }
    exponentialRampToValueAtTime(value, time) { this._value = Number(value); this.events.push({ kind: 'exponentialRampToValueAtTime', value: this._value, time }); return this; }
    cancelScheduledValues(time) { this.events.push({ kind: 'cancelScheduledValues', time }); return this; }
  }
  class Node {
    constructor(ctx, kind) { this.ctx = ctx; this.kind = kind; this.connections = []; this.disconnected = false; }
    connect(target) { this.connections.push(target); return target; }
    disconnect() { this.disconnected = true; this.connections.length = 0; }
  }
  class FakeContext {
    constructor() {
      stats.contexts += 1;
      this.id = stats.contexts;
      this.currentTime = startTime;
      this.state = 'suspended';
      this.destination = new Node(this, 'destination');
      this.nodes = [];
      contexts.push(this);
    }
    createGain() { stats.gains += 1; const n = new Node(this, 'gain'); n.gain = new Param('gain', 1); this.nodes.push(n); return n; }
    createOscillator() {
      stats.oscillators += 1;
      const n = new Node(this, 'oscillator');
      n.frequency = new Param('frequency', 440); n.detune = new Param('detune', 0); n.type = 'sine';
      n.started = false; n.stopped = false; n.onended = null;
      n.start = () => { n.started = true; };
      n.stop = () => { n.stopped = true; if (n.onended) n.onended(); };
      this.nodes.push(n); return n;
    }
    createBiquadFilter() {
      stats.filters += 1; const n = new Node(this, 'filter');
      n.frequency = new Param('frequency', 350); n.Q = new Param('Q', 0.7); n.gain = new Param('gain', 0); n.type = 'lowpass';
      this.nodes.push(n); return n;
    }
    createBuffer(channels, length, rate) {
      stats.buffers += 1;
      return { channels, length, sampleRate: rate, data: new Float32Array(length) };
    }
    createBufferSource() {
      stats.bufferSources += 1; const n = new Node(this, 'bufferSource');
      n.buffer = null; n.loop = false; n.playbackRate = new Param('playbackRate', 1);
      n.started = false; n.stopped = false; n.onended = null;
      n.start = () => { n.started = true; };
      n.stop = () => { n.stopped = true; if (!deferSplashEnded && n.onended) n.onended(); };
      this.nodes.push(n); return n;
    }
    resume() {

      if (resumeFails) { const err = new Error('AudioContext resume rejected'); err.name = 'NotAllowedError'; return Promise.reject(err); }
      this.state = 'running'; stats.resumed += 1; return Promise.resolve();
    }
    suspend() { this.state = 'suspended'; return Promise.resolve(); }
    close() { this.state = 'closed'; stats.closed += 1; return Promise.resolve(); }
  }
  return { FakeContext, stats, contexts };
}

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { map, getItem: key => (map.has(key) ? map.get(key) : null), setItem: (key, value) => map.set(key, String(value)) };
}

const audioModule = await import('../src/game/audio.js');
const {
  createAudioSystem,
  ENGINE_MIN_FREQUENCY,
  ENGINE_MAX_FREQUENCY,
  MAX_CONCURRENT_SPLASH,
  ENGINE_SILENT_GAIN,
  MASTER_GAIN,
} = audioModule;

function makeSystem({ resumeFails = false, storage = memoryStorage(), deferSplashEnded = false } = {}) {
  const fake = createFakeAudio({ resumeFails, deferSplashEnded });
  const system = createAudioSystem({ audioContextFactory: () => new fake.FakeContext(), storage });
  return { system, fake, storage };
}

test('a fresh audio system is muted, creates no AudioContext, and does not auto-play', () => {
  const { system, fake, storage } = makeSystem();
  assert.equal(system.isMuted(), true);
  assert.equal(fake.stats.contexts, 0, 'no AudioContext before a user gesture');
  const state = system.getState();
  assert.equal(state.enabled, false);
  assert.equal(state.contextCreated, false);
  assert.equal(state.contextState, 'none');
  system.updateEngine({ speed: 4, boostProgress: 0, dt: 0.016, active: true });
  system.playSplash();
  system.playDiscovery('silver');
  system.playHerdSuccess();
  system.playChallengeSuccess();
  assert.equal(fake.stats.contexts, 0, 'muted/no-gesture calls must not create audio nodes');
  assert.equal(fake.stats.oscillators, 0);
  assert.equal(fake.stats.gains, 0);
  assert.equal(storage.map.size, 0, 'loading must not write storage');
});

test('a saved enabled preference never bypasses the first user gesture on reload', () => {
  const storage = memoryStorage({ 'haidao.audio.v1': JSON.stringify({ version: 1, enabled: true }) });
  const { system, fake } = makeSystem({ storage });
  assert.equal(system.isMuted(), false, 'preference is remembered');
  assert.equal(fake.stats.contexts, 0, 'but AudioContext is still not created before a gesture');
  const on = system.activateFromGesture();
  assert.equal(on, true);
  assert.equal(fake.stats.contexts, 1);
});

test('a user gesture creates exactly one AudioContext and resume failure degrades to muted', async () => {
  const good = makeSystem();
  good.system.setMuted(false); // 用户明确开启后，手势才创建 AudioContext
  assert.equal(good.system.activateFromGesture(), true);
  good.system.activateFromGesture();
  good.system.activateFromGesture();
  assert.equal(good.fake.stats.contexts, 1, 'only one context per page');
  assert.equal(good.fake.stats.resumed, 1, 'resume is called once on an already-running context');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(good.system.getState().contextState, 'running');

  const bad = makeSystem({ resumeFails: true });
  bad.system.setMuted(false);
  const result = bad.system.activateFromGesture();
  assert.equal(result, true, 'context creation is attempted; the async resume rejects');
  await new Promise(resolve => setTimeout(resolve, 0));
  const state = bad.system.getState();
  // R6B-POST B-3：resume 失败只降级运行时（runtimeStatus unavailable），用户偏好（preferenceEnabled/enabled）保持 true。
  assert.equal(state.runtimeStatus, 'unavailable', 'resume failure degrades runtime availability');
  assert.equal(state.preferenceEnabled, true, 'user preference is unchanged by a resume failure');
  assert.equal(state.enabled, true, 'compat field enabled mirrors preferenceEnabled');
  assert.equal(state.isAudible, false, 'not audible while runtime is unavailable');
  assert.equal(state.error, 'resume:NotAllowedError:AudioContext resume rejected');
  assert.equal(state.runtimeError, state.error);
  assert.equal(state.contextCreated, true);
  assert.equal(state.contextState, 'suspended');
  // 用户明确保存的开启偏好不被一次 resume 失败覆盖。
  assert.equal(JSON.parse(bad.storage.map.get('haidao.audio.v1')).enabled, true);
});

test('a gesture with sound muted never enables sound, creates a context or writes storage', () => {
  const { system, fake, storage } = makeSystem();
  assert.equal(system.activateFromGesture(), false, 'muted: activation is a no-op');
  assert.equal(system.isMuted(), true);
  assert.equal(fake.stats.contexts, 0, 'no AudioContext for a muted user');
  assert.equal(storage.map.size, 0, 'no preference written');

  // 保存的偏好是开启、但运行时被静音（例如 resume 失败降级）时，手势会重新尝试恢复。
  const storage2 = memoryStorage({ 'haidao.audio.v1': JSON.stringify({ version: 1, enabled: true }) });
  const second = makeSystem({ storage: storage2 });
  assert.equal(second.system.activateFromGesture(), true);
  assert.equal(second.fake.stats.contexts, 1);
});

test('toggling sound from a gesture persists the preference and does not touch other keys', () => {
  const storage = memoryStorage({
    'haidao.codex.v1': '{"version":1,"discovered":["silver"]}',
    'haidao.challenge.v1': '{"version":1,"bestScore":500,"bestStars":1,"bestTime":60}',
  });
  const { system, fake } = makeSystem({ storage });
  assert.equal(system.toggleMuted(), true, 'first toggle turns sound ON and returns enabled=true');
  assert.equal(system.isMuted(), false);
  assert.equal(fake.stats.contexts, 1);
  assert.deepEqual(JSON.parse(storage.map.get('haidao.audio.v1')), { version: 1, enabled: true });
  assert.equal(system.toggleMuted(), false, 'second toggle turns sound OFF');
  assert.deepEqual(JSON.parse(storage.map.get('haidao.audio.v1')), { version: 1, enabled: false });
  assert.equal(storage.map.get('haidao.codex.v1'), '{"version":1,"discovered":["silver"]}');
  assert.equal(storage.map.get('haidao.challenge.v1'), '{"version":1,"bestScore":500,"bestStars":1,"bestTime":60}');
});

test('engine frequency rises with speed and boost and gain fades out when inactive', async () => {
  const { system, fake } = makeSystem();
  system.toggleMuted();
  await new Promise(resolve => setTimeout(resolve, 0));
  system.setGameActive(true);
  system.updateEngine({ speed: 0, boostProgress: 0, dt: 1 / 60, active: true });
  const idle = system.getState().engine;
  system.updateEngine({ speed: 2, boostProgress: 0, dt: 1 / 60, active: true });
  const slow = system.getState().engine;
  system.updateEngine({ speed: 4.5, boostProgress: 0, dt: 1 / 60, active: true });
  const fast = system.getState().engine;
  system.updateEngine({ speed: 4.5, boostProgress: 1, dt: 1 / 60, active: true });
  const boosted = system.getState().engine;
  assert.ok(idle.frequency <= ENGINE_MIN_FREQUENCY + 1e-6, `idle freq ${idle.frequency}`);
  assert.ok(slow.frequency > idle.frequency, 'slow > idle');
  assert.ok(fast.frequency > slow.frequency, 'fast > slow');
  assert.ok(boosted.frequency > fast.frequency, 'boost raises frequency');
  assert.ok(boosted.frequency > ENGINE_MAX_FREQUENCY, 'boost may exceed the base max');
  assert.ok(boosted.frequency <= ENGINE_MAX_FREQUENCY * 1.15, 'frequency stays bounded');
  assert.ok(idle.gain <= 0.0005, `standstill must be silent, got ${idle.gain}`);

  const afterCreate = { ...fake.stats };
  for (let i = 0; i < 120; i += 1) system.updateEngine({ speed: 3, boostProgress: i % 2, dt: 1 / 60, active: true });
  assert.deepEqual(fake.stats, afterCreate, 'updateEngine must never create nodes per frame');

  system.setGameActive(false);
  system.updateEngine({ speed: 4, boostProgress: 0, dt: 1 / 60, active: false });
  const off = system.getState().engine;
  assert.equal(off.active, false);
  assert.ok(off.gain <= 0.0005, `inactive gain ${off.gain}`);
  assert.ok(ENGINE_SILENT_GAIN <= 0.001);
  system.setGameActive(true);
  system.updateEngine({ speed: 4, boostProgress: 0, dt: 1 / 60, active: true });
  assert.ok(system.getState().engine.gain > 0.005, 'resumes at current boat speed');
});

test('splash is group-level, rate-limited, reuses one noise buffer and limits concurrency', async () => {
  const { system, fake } = makeSystem();
  system.toggleMuted();
  await new Promise(resolve => setTimeout(resolve, 0));
  system.setGameActive(true);
  system.updateEngine({ speed: 0, boostProgress: 0, dt: 0.016, active: true });
  const buffersBefore = fake.stats.buffers;
  assert.equal(system.playSplash(), true);
  assert.equal(fake.stats.buffers - buffersBefore, 1, 'one noise buffer generated once');
  const firstBuffers = fake.stats.buffers;
  let played = 0;
  for (let i = 0; i < 8; i += 1) if (system.playSplash()) played += 1;
  assert.equal(played, 0, `rapid splash events limited, got ${played}`);
  assert.ok(MAX_CONCURRENT_SPLASH >= 1 && MAX_CONCURRENT_SPLASH <= 3);
  assert.ok(system.getState().activeSplash <= MAX_CONCURRENT_SPLASH);
  // 推进上下文时间越过冷却后可再播，仍复用同一 buffer
  system.advanceTime(1.5);
  assert.equal(system.playSplash(), true);
  assert.equal(fake.stats.buffers, firstBuffers, 'noise buffer is never rebuilt');
});

test('rebuilding a context resets splash timing and ignores stale source onended callbacks', async () => {
  const { system, fake } = makeSystem({ deferSplashEnded: true });
  system.toggleMuted();
  await new Promise(resolve => setTimeout(resolve, 0));
  const oldContext = fake.contexts[0];
  system.setGameActive(true);
  oldContext.currentTime = 120;
  assert.equal(system.playSplash(), true, 'old context has an active splash');
  const staleSource = oldContext.nodes.find(node => node.kind === 'bufferSource');
  assert.ok(staleSource, 'old splash source is retained for the stale callback check');

  oldContext.state = 'closed';
  oldContext.onstatechange?.();
  assert.equal(system.getState().contextCreated, false, 'closed context is released');

  assert.equal(system.activateFromGesture(), true);
  await new Promise(resolve => setTimeout(resolve, 0));
  const freshContext = fake.contexts[1];
  assert.equal(freshContext.currentTime, 0, 'fresh context starts with a fresh clock');
  assert.equal(system.playSplash(), true, 'fresh context is not blocked by the old clock');
  system.advanceTime(0.5);
  assert.equal(system.playSplash(), true, 'fresh context can fill the two-splash limit');

  staleSource.onended();
  system.advanceTime(0.5);
  assert.equal(system.playSplash(), false, 'stale onended cannot decrement fresh active splash count');
});

test('discovery plays a soft rising cue once per species; herd/challenge results each play once', async () => {
  const { system, fake } = makeSystem();
  system.toggleMuted();
  await new Promise(resolve => setTimeout(resolve, 0));
  system.setGameActive(true);
  system.updateEngine({ speed: 0, boostProgress: 0, dt: 0.016, active: true });
  const oscBefore = fake.stats.oscillators;
  assert.equal(system.playDiscovery('silver'), true);
  assert.equal(system.playDiscovery('silver'), false, 'same species in the same run is not played twice');
  assert.equal(system.playDiscovery('yellow'), true);
  assert.ok(fake.stats.oscillators > oscBefore, 'discovery uses short oscillators');
  assert.equal(system.playHerdSuccess(), true);
  assert.equal(system.playHerdSuccess(), false, 'herd success is a one-shot');
  system.resetHerdCue();
  assert.equal(system.playHerdSuccess(), true, 'a later herd attempt in the same run can play again');
  assert.equal(system.playChallengeSuccess(), true);
  assert.equal(system.playChallengeSuccess(), false);
  assert.equal(system.playChallengeFailure(), true);
  assert.equal(system.playChallengeFailure(), false);
  system.startRun();
  assert.equal(system.playDiscovery('silver'), true, 'a new run may rediscover the same species');
});

test('muting stops all audible output immediately; events are silent while muted', async () => {
  const { system, fake } = makeSystem();
  system.toggleMuted();
  await new Promise(resolve => setTimeout(resolve, 0));
  system.setGameActive(true);
  system.updateEngine({ speed: 4, boostProgress: 0, dt: 0.016, active: true });
  assert.ok(system.getState().masterGain > 0.001);
  system.setMuted(true);
  assert.equal(system.getState().masterGain, 0, 'master gain drops to zero immediately');
  const oscBefore = fake.stats.oscillators;
  const gainBefore = fake.stats.gains;
  assert.equal(system.playDiscovery('silver'), false);
  assert.equal(system.playSplash(), false);
  assert.equal(system.playHerdSuccess(), false);
  assert.equal(fake.stats.oscillators, oscBefore, 'no nodes created while muted');
  assert.equal(fake.stats.gains, gainBefore);
  system.updateEngine({ speed: 4, boostProgress: 1, dt: 0.016, active: true });
  assert.equal(system.getState().engine.gain, 0, 'engine gain is zero while muted');
});

test('challenge result cue still plays once after the engine is faded out on settlement', async () => {
  const { system, fake } = makeSystem();
  system.toggleMuted();
  await new Promise(resolve => setTimeout(resolve, 0));
  system.setGameActive(true);
  const oscBefore = fake.stats.oscillators;
  // 结算顺序：先停引擎，再播结果音（settleChallenge 的真实调用顺序）。
  system.setGameActive(false);
  assert.equal(system.playChallengeFailure(), true, 'failure cue is not blocked by the engine gate');
  assert.ok(fake.stats.oscillators > oscBefore, 'failure cue creates its short notes');
  assert.equal(fake.stats.oscillators - oscBefore, 2, 'failure cue is two soft notes');
  assert.equal(system.playChallengeFailure(), false, 'only once per settlement');
  system.startRun();
  assert.equal(system.playChallengeSuccess(), true, 'a new run can play the success cue');
  assert.equal(system.getState().challengeResultPlayed, 'success');
});

test('repeated runs, pauses and restarts never create a second AudioContext; dispose stops everything', async () => {
  const { system, fake } = makeSystem();
  system.toggleMuted();
  await new Promise(resolve => setTimeout(resolve, 0));
  for (let i = 0; i < 10; i += 1) {
    system.setGameActive(true);
    system.updateEngine({ speed: 3, boostProgress: 0, dt: 0.016, active: true });
    system.setGameActive(false);
    system.startRun();
  }
  assert.equal(fake.stats.contexts, 1, 'only one AudioContext across restarts');
  const nodesBeforeDispose = fake.stats.oscillators + fake.stats.gains + fake.stats.filters;
  system.dispose();
  const afterDispose = { ...fake.stats };
  assert.equal(system.getState().disposed, true);
  assert.equal(system.activateFromGesture(), false, 'disposed system cannot restart');
  assert.equal(system.playSplash(), false);
  assert.equal(system.playDiscovery('pink'), false);
  system.updateEngine({ speed: 4, boostProgress: 0, dt: 0.016, active: true });
  assert.deepEqual(fake.stats, afterDispose, 'nothing is created or updated after dispose');
  assert.ok(nodesBeforeDispose > 0);
  assert.ok(MASTER_GAIN <= 0.18, 'master gain stays restrained');
});
