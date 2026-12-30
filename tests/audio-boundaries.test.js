import test from 'node:test';
import assert from 'node:assert/strict';

// PIRATE-FISH-R6B-POST：B-2（独立结果总线）与 B-3（偏好 vs 运行时）专项测试。
// 全部使用注入式假 WebAudio，不依赖声卡。
// B-2 的关键：假 AudioParam 按 AudioContext 时间真实求值（setTargetAtTime 指数趋近、
// setValueAtTime / exponentialRamp / cancel 记录并求值），节点连接图可寻路到 destination sink。
// 不能用“setTargetAtTime 瞬间完成”的假 Param，否则测不出“结果音被淡出吞掉”。

const audioModule = await import('../src/game/audio.js');
const {
  createAudioSystem,
  MASTER_GAIN,
  AUDIO_PARAMS,
} = audioModule;
const { challengeSuccess, challengeFailure } = AUDIO_PARAMS;

// ---------- 时间真实的假 AudioParam ----------
class TimeParam {
  constructor(value = 0) { this._v = Number(value) || 0; this.events = []; }
  get value() { return this._v; }
  set value(next) { this._v = Number(next) || 0; this.events.push({ kind: 'set', t: -Infinity, v: this._v }); }
  setValueAtTime(value, time) { this.events.push({ kind: 'sv', t: time, v: Number(value) }); return this; }
  setTargetAtTime(value, time, constant) { this.events.push({ kind: 'target', t: time, v: Number(value), k: Number(constant) }); return this; }
  exponentialRampToValueAtTime(value, time) { this.events.push({ kind: 'exp', t: time, v: Number(value) }); return this; }
  linearRampToValueAtTime(value, time) { this.events.push({ kind: 'lin', t: time, v: Number(value) }); return this; }
  cancelScheduledValues(time) { this.events = this.events.filter(e => !(e.t >= time)); return this; }
  // 按时间求值：set 值一直保持；setTargetAtTime 从当前值指数趋近 target（v0 + (t-v0)e^{-(t-t0)/k}）；
  // exp/lin 作为到达时刻的值（简化：在到达时刻生效）。
  at(time) {
    let v = this._v;
    const ev = [...this.events].filter(e => e.t <= time).sort((a, b) => a.t - b.t);
    for (const e of ev) {
      if (e.kind === 'set') { v = e.v; }
      else if (e.kind === 'sv') { v = e.v; }
      else if (e.kind === 'target') {
        const k = e.k > 0 ? e.k : 1e-6;
        v = e.v + (v - e.v) * Math.exp(-(time - e.t) / k);
      } else if (e.kind === 'exp' || e.kind === 'lin') { v = e.v; }
    }
    return v;
  }
}

// ---------- 节点图 ----------
class GraphNode {
  constructor(ctx, kind, id) { this.ctx = ctx; this.kind = kind; this.id = id; this.out = []; this.in = []; }
  connect(dst) { this.out.push(dst); if (dst && Array.isArray(dst.in)) dst.in.push(this); return dst; }
  disconnect() { for (const d of this.out) { if (d && Array.isArray(d.in)) d.in = d.in.filter(x => x !== this); } this.out = []; }
}

function createGraphAudio({ resumeFails = false, ctorThrows = false, factoryNull = false, gainThrows = false, startTime = 0 } = {}) {
  const stats = { contexts: 0, oscillators: 0, gains: 0, filters: 0, buffers: 0, bufferSources: 0, resumed: 0, closed: 0 };
  class FakeContext {
    constructor(fake) {
      stats.contexts += 1;
      fake.lastContext = this;
      this.id = stats.contexts;
      this.currentTime = startTime;
      this.state = 'suspended';
      this.sampleRate = 44100;
      this.destination = new GraphNode(this, 'destination', 'dest');
      this.destination.connect = () => this.destination;
      this.nodes = [];
    }
    _add(node) { this.nodes.push(node); return node; }
    createGain() {
      if (gainThrows) { const e = new Error('gain boom'); e.name = 'InvalidStateError'; throw e; }
      stats.gains += 1;
      const n = this._add(new GraphNode(this, 'gain', `g${stats.gains}`));
      n.gain = new TimeParam(1);
      return n;
    }
    createOscillator() {
      stats.oscillators += 1;
      const n = this._add(new GraphNode(this, 'oscillator', `o${stats.oscillators}`));
      n.frequency = new TimeParam(440); n.detune = new TimeParam(0); n.type = 'sine';
      n.started = false; n.stopped = false; n.onended = null;
      n.startedAt = null;
      n.start = (t = 0) => { n.started = true; n.startedAt = t; };
      n.stop = () => { n.stopped = true; if (n.onended) n.onended(); };
      return n;
    }
    createBiquadFilter() {
      stats.filters += 1;
      const n = this._add(new GraphNode(this, 'filter', `f${stats.filters}`));
      n.frequency = new TimeParam(350); n.Q = new TimeParam(0.7); n.gain = new TimeParam(0); n.type = 'lowpass';
      return n;
    }
    createBuffer(channels, length, rate) {
      stats.buffers += 1;
      const data = new Float32Array(length);
      return { channels, length, sampleRate: rate, data, getChannelData: () => data };
    }
    createBufferSource() {
      stats.bufferSources += 1;
      const n = this._add(new GraphNode(this, 'bufferSource', `s${stats.bufferSources}`));
      n.buffer = null; n.loop = false; n.playbackRate = new TimeParam(1);
      n.started = false; n.stopped = false; n.onended = null;
      n.start = () => { n.started = true; };
      n.stop = () => { n.stopped = true; if (n.onended) n.onended(); };
      return n;
    }
    resume() {
      if (resumeFails) { const err = new Error('AudioContext resume rejected'); err.name = 'NotAllowedError'; return Promise.reject(err); }
      this.state = 'running'; stats.resumed += 1; return Promise.resolve();
    }
    suspend() { this.state = 'suspended'; return Promise.resolve(); }
    close() { this.state = 'closed'; stats.closed += 1; return Promise.resolve(); }
  }
  const fake = { FakeContext: class extends FakeContext { constructor() { super(fake); } }, stats, lastContext: null };
  const factory = () => {
    if (ctorThrows) { const e = new Error('ctor boom'); e.name = 'NotSupportedError'; throw e; }
    return new fake.FakeContext();
  };
  return { FakeContext: fake.FakeContext, factory, stats: fake.stats, ctxRef: fake };
}

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { map, getItem: key => (map.has(key) ? map.get(key) : null), setItem: (key, value) => map.set(key, String(value)) };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

// 从节点出发能否到达 destination sink。
function reachableToSink(from, sink) {
  const seen = new Set();
  const stack = [from];
  while (stack.length) {
    const n = stack.pop();
    if (!n || seen.has(n)) continue;
    seen.add(n);
    if (n === sink) return true;
    for (const next of n.out ?? []) stack.push(next);
  }
  return false;
}

// 找出直接接到 destination 的总线 gain（只含没有 setValueAtTime 包络事件的 gain：音符 gain 在 t0 精确达到峰值 0.06，
// 会被“≈ MASTER_GAIN”误判）。总线 gain 的 gain.events 只有 setTargetAtTime / set。
function outputBuses(ctx) {
  return ctx.nodes.filter(n => n.kind === 'gain' && n.out.includes(ctx.destination)
    && !n.gain.events.some(e => e.kind === 'sv' || e.kind === 'exp' || e.kind === 'lin'));
}

// 找出某条 bus 上的音符 gain（gain 节点连到 bus），以及其上游 osc。
function noteGainsOnBus(ctx, bus) {
  return ctx.nodes.filter(n => n.kind === 'gain' && n.out.includes(bus));
}

function noteChainPeakAt(bus, time) {
  // 该 bus 上全部音符 gain 在 time 的增益（音符包络求值）。
  return noteGainsOnBus(bus.ctx, bus).map(g => g.gain.at(time));
}

function makeSystem(options = {}) {
  const fake = createGraphAudio(options);
  const storage = options.storage ?? memoryStorage();
  const changes = [];
  const system = createAudioSystem({
    audioContextFactory: options.factoryNull === true ? null : () => fake.factory(),
    storage,
    onChange: () => changes.push(system.getState()),
  });
  return { system, fake, storage, changes };
}

function captureCtx(fake) {
  return fake.ctxRef.lastContext;
}

// 冻结接到 resultBus 的音符链（gain → 上游 osc → 包络峰值/起始时间）。
function freezeNoteChains(ctx, bus) {
  const result = [];
  for (const g of ctx.nodes.filter(n => n.kind === 'gain' && n.out.includes(bus))) {
    // 音符包络：setValueAtTime(0.0001,t) → expRamp(gainValue, t+0.02) → expRamp(0.0001, t+duration)
    const sv = g.gain.events.find(e => e.kind === 'sv');
    const ramps = g.gain.events.filter(e => e.kind === 'exp').sort((a, b) => a.t - b.t);
    const osc = g.in.find(n => n.kind === 'oscillator');
    const oscStart = osc?.startedAt ?? (sv ? sv.t : 0);
    const peak = ramps.length ? ramps[0].v : 0;
    result.push({ gainNode: g, osc, oscStart, peak, startAt: sv ? sv.t : 0 });
  }
  return result;
}

// 建立可播状态：偏好开 + 手势激活 → running。
async function makeAudible(options = {}) {
  const made = makeSystem(options);
  made.system.setMuted(false);
  made.system.activateFromGesture();
  await flush();
  assert.equal(made.system.getState().runtimeStatus, 'running');
  return made;
}

// ====================== B-2：独立结果音总线 ======================

test('B2-1 result bus and master bus both connect to destination and are distinct nodes', async () => {
  const { system, fake } = await makeAudible();
  system.setGameActive(true);
  const state = system.getState();
  assert.equal(state.masterGain, MASTER_GAIN, 'master bus target is MASTER_GAIN while active');
  assert.equal(state.resultGain, MASTER_GAIN, 'result bus target is MASTER_GAIN while audible');
  const ctx = captureCtx(fake);
  const buses = outputBuses(ctx);
  assert.equal(buses.length, 2, 'exactly two output buses directly connect destination (master + result)');
  assert.ok(buses.every(b => b.out.includes(ctx.destination)), 'both buses connect context.destination');
  // 引擎 gain 接 master，不是 result
  assert.ok(fake.stats.gains >= 3, 'buses + engine gain created');
});

test('B2-2 success cue after setGameActive(false) keeps result bus at MASTER_GAIN, 4 notes peak on result chain', async () => {
  const made = await makeAudible();
  const { system, fake } = made;
  const ctx = captureCtx(fake);
  system.setGameActive(true);
  system.setGameActive(false); // 结算顺序：先停引擎（ctx.currentTime 仍为 0）
  assert.equal(system.getState().masterGain, 0, 'master target 0 after setGameActive(false)');
  // 结果总线不被 setGameActive(false) 影响
  assert.equal(system.getState().resultGain, MASTER_GAIN, 'result bus target stays MASTER_GAIN');

  const before = fake.stats.oscillators;
  assert.equal(system.playChallengeSuccess(), true, 'success cue plays after inactive');
  assert.equal(fake.stats.oscillators - before, 4, 'success cue has 4 notes');

  const buses = outputBuses(ctx);
  assert.ok(buses.length >= 2, 'two output buses directly connect destination');
  // 识别 result bus：setGameActive(false) 后仍 ≈ MASTER_GAIN 的那个。
  // 注意：音符包络在 t0 精确到达峰值 0.06，所以音符 gain 不该被当作总线；总线 gain 没有 setValueAtTime 事件。
  const t0 = ctx.currentTime;
  const resultBus = buses.find(b => b.gain.at(t0 + 0.5) > MASTER_GAIN * 0.99);
  assert.ok(resultBus, `result bus envelope stays at MASTER_GAIN after game-inactive fade (bus gains: ${buses.map(b => b.gain.at(t0 + 0.5)).join(',')})`);
  const masterBus = buses.find(b => b !== resultBus);
  assert.ok(masterBus, 'master bus exists');
  assert.ok(masterBus.gain.at(t0 + 0.5) < MASTER_GAIN * 0.01, 'master bus fades to ~0 on game inactive');

  // 4 个音符各自包络峰值在 result 链路上（音符 gain 连到 resultBus，osc→gain→resultBus→sink 寻路）。
  const notes = freezeNoteChains(ctx, resultBus);
  assert.equal(notes.length, 4, '4 note gains connect to result bus');
  for (const note of notes) {
    assert.ok(reachableToSink(note.gainNode, ctx.destination), 'osc→gain→resultBus→destination path');
    const peak = note.peak;
    assert.ok(peak > 0.01, `note peak ${peak} must be audible on result chain`);
  }
  // 音符错开：起始时间递增（stagger 0.1s）。
  const starts = notes.map(n => n.oscStart);
  for (let i = 1; i < starts.length; i += 1) assert.ok(starts[i] > starts[i - 1] + 0.05, 'notes are staggered');
  // 在若干时间点用上下文时间推进采样：result 链路上音符增益有效（>0.005）
  let elapsed = 0;
  for (const dt of [0.02, 0.1, 0.2, 0.3, 0.5]) {
    system.advanceTime(dt - elapsed);
    elapsed = dt;
    const t = ctx.currentTime;
    const audible = noteGainsOnBus(ctx, resultBus).some(g => g.gain.at(t) > 0.005);
    assert.ok(audible, `at +${dt}s some note gain on result chain is audible`);
    // 结果总线：t=0 由 setTargetAtTime(0.16, 0, 0.01) 指数趋近，0.05s 时 ≥ MASTER_GAIN 的 99%（e^-5），绝不衰减到 0。
    const expectedFloor = dt >= 0.05 ? MASTER_GAIN * 0.99 : MASTER_GAIN * 0.5;
    assert.ok(resultBus.gain.at(t) > expectedFloor, `result bus stays ≥ ${expectedFloor.toFixed(4)} at +${dt}s (got ${resultBus.gain.at(t)})`);
    assert.ok(resultBus.gain.at(t) > 0.01, `result bus never decays to 0 at +${dt}s`);
  }
  assert.ok(resultBus.gain.at(ctx.currentTime) > MASTER_GAIN * 0.99, 'result bus never decays to 0');
});

test('B2-3 failure cue after setGameActive(false) has 2 notes on result chain, not swallowed', async () => {
  const made = await makeAudible();
  const { system, fake } = made;
  const ctx = captureCtx(fake);
  system.setGameActive(true);
  system.setGameActive(false);
  const before = fake.stats.oscillators;
  assert.equal(system.playChallengeFailure(), true);
  assert.equal(fake.stats.oscillators - before, 2, 'failure cue has 2 notes');
  const resultBus = outputBuses(ctx).find(b => b.gain.at(ctx.currentTime + 0.05) > MASTER_GAIN * 0.99);
  assert.ok(resultBus, 'result bus found (≈ MASTER_GAIN after game-inactive fade)');
  const notes = freezeNoteChains(ctx, resultBus);
  assert.equal(notes.length, 2, '2 note gains on result bus');
  for (const note of notes) assert.ok(note.peak > 0.01, `failure note peak ${note.peak} audible`);
  assert.ok(resultBus.gain.at(ctx.currentTime + 0.3) > MASTER_GAIN * 0.99, 'result bus stays ≈ MASTER_GAIN after failure cue');
});

test('B2-4 user mute blocks result cue: returns false, creates no nodes, both buses at 0', async () => {
  const made = await makeAudible();
  const { system, fake } = made;
  const ctx = captureCtx(fake);
  system.setGameActive(false);
  system.setMuted(true);
  assert.equal(system.getState().preferenceEnabled, false);
  assert.equal(system.getState().masterGain, 0);
  assert.equal(system.getState().resultGain, 0);
  for (const bus of outputBuses(ctx)) {
    assert.ok(Math.abs(bus.gain.at(ctx.currentTime + 0.05)) < 1e-6, 'all output buses at 0 while muted');
  }
  const oscBefore = fake.stats.oscillators;
  const gainBefore = fake.stats.gains;
  assert.equal(system.playChallengeSuccess(), false, 'muted: success cue silent');
  assert.equal(system.playChallengeFailure(), false, 'muted: failure cue silent');
  assert.equal(fake.stats.oscillators, oscBefore, 'no oscillator created while muted');
  assert.equal(fake.stats.gains, gainBefore, 'no gain created while muted');
  // 静音后恢复偏好：结果音仍不播放（同一局可播，但音符要再经 result bus，且总线恢复）
  system.setMuted(false);
  await flush();
  assert.equal(system.getState().resultGain, MASTER_GAIN, 'result bus restored to MASTER_GAIN when unmuted');
});

test('B2-5 setGameActive(false) gates splash/discovery; engine fades; resume restores at current speed', async () => {
  const made = await makeAudible();
  const { system, fake } = made;
  const ctx = captureCtx(fake);
  system.setGameActive(true);
  system.updateEngine({ speed: 0, boostProgress: 0, dt: 0.016, active: true });
  system.updateEngine({ speed: 3, boostProgress: 0, dt: 1 / 60, active: true });
  assert.ok(system.getState().engine.gain > 0.001, 'engine audible while active');
  assert.equal(system.playSplash(), true, 'splash allowed while active');

  system.setGameActive(false);
  assert.equal(system.getState().masterGain, 0, 'master target 0');
  assert.equal(system.playSplash(), false, 'splash gated while inactive');
  assert.equal(system.playDiscovery('silver'), false, 'discovery gated while inactive');
  system.updateEngine({ speed: 4, boostProgress: 0, dt: 1 / 60, active: false });
  assert.equal(system.getState().engine.gain, 0, 'engine gain target 0 while inactive');
  const engineGain = ctx.nodes.find(n => n.kind === 'gain' && n.in.some(i => i.kind === 'filter'));
  assert.ok(engineGain, 'engine gain chain exists');
  assert.ok(engineGain.gain.at(ctx.currentTime + 1.0) < 0.001, 'engine gain envelope decays to 0');

  // 恢复：按当前 speed 恢复引擎
  system.setGameActive(true);
  assert.equal(system.getState().masterGain, MASTER_GAIN, 'master restored');
  system.updateEngine({ speed: 4.5, boostProgress: 0, dt: 1 / 60, active: true });
  assert.ok(system.getState().engine.gain > 0.005, 'engine resumes at current speed');
});

test('B2-6 result cue is once per run; startRun re-arms; second call false', async () => {
  const made = await makeAudible();
  const { system, fake } = made;
  system.setGameActive(true);
  system.setGameActive(false);
  assert.equal(system.playChallengeSuccess(), true);
  const oscAfter = fake.stats.oscillators;
  assert.equal(system.playChallengeSuccess(), false, 'second success cue in same run is silent');
  assert.equal(fake.stats.oscillators, oscAfter, 'no nodes for deduped cue');
  assert.equal(system.playChallengeFailure(), true, 'different outcome in same run allowed once (compat)');
  assert.equal(system.playChallengeFailure(), false);
  system.startRun();
  assert.equal(system.playChallengeSuccess(), true, 'new run re-arms the success cue');
  assert.equal(fake.stats.oscillators - oscAfter, 2 + 4, 're-armed run creates its 4-note cue again');
});

// ====================== B-3：用户偏好 vs 运行时状态 ======================
// 这些用例共用 createGraphAudio；按钮同步用 game-ui 的最小 DOM 桩（与 tests/game-ui.test.js 同思路）。

import { readFileSync } from 'node:fs';
import { createGameUI, formatSoundButton, soundButtonRuntime } from '../src/game/game-ui.js';

function withGameDom(run) {
  const ids = [...readFileSync(new URL('../index.html', import.meta.url), 'utf8').matchAll(/id="([^"]+)"/g)].map(match => match[1]);
  const make = id => ({
    id, hidden: false, textContent: '', title: '',
    attributes: {}, dataset: {},
    listeners: {},
    addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    getAttribute(name) { return this.attributes[name] ?? null; },
    append() {},
    classList: { on: new Set(), toggle(name, force) { if (force === undefined) { if (this.on.has(name)) this.on.delete(name); else this.on.add(name); } else if (force) this.on.add(name); else this.on.delete(name); } },
  });
  const elements = new Map(ids.map(id => [`#${id}`, make(id)]));
  const previous = globalThis.document;
  globalThis.document = {
    querySelector: selector => elements.get(selector) ?? null,
    createElement: () => make(''),
  };
  try {
    return run({ el: id => elements.get(`#${id}`) });
  } finally {
    globalThis.document = previous;
  }
}

const SOUND_IDS = ['sound-toggle', 'menu-sound', 'pause-sound', 'result-sound'];
const enabledStorage = () => memoryStorage({ 'haidao.audio.v1': JSON.stringify({ version: 1, enabled: true }) });

// 带控制器的假 factory：可控制 resume 由本测试手动 resolve/reject。
function createDeferredAudio() {
  const stats = { contexts: 0, oscillators: 0, gains: 0 };
  let pendingResume = null;
  class FakeContext {
    constructor() {
      stats.contexts += 1;
      this.currentTime = 0; this.state = 'suspended'; this.sampleRate = 44100;
      this.destination = new GraphNode(this, 'destination', 'dest');
      this.destination.connect = () => this.destination;
      this.nodes = [];
    }
    createGain() {
      stats.gains += 1;
      const n = new GraphNode(this, 'gain', `g${stats.gains}`);
      n.gain = new TimeParam(1); this.nodes.push(n); return n;
    }
    createOscillator() {
      stats.oscillators += 1;
      const n = new GraphNode(this, 'oscillator', `o${stats.oscillators}`);
      n.frequency = new TimeParam(440); n.type = 'sine'; n.startedAt = null;
      n.start = (t = 0) => { n.startedAt = t; }; n.stop = () => {};
      this.nodes.push(n); return n;
    }
    createBiquadFilter() {
      const n = new GraphNode(this, 'filter', `f${stats.gains}`);
      n.frequency = new TimeParam(350); n.Q = new TimeParam(0.7); n.gain = new TimeParam(0); n.type = 'lowpass';
      this.nodes.push(n); return n;
    }
    createBuffer(c, length, rate) { const data = new Float32Array(length); return { getChannelData: () => data }; }
    createBufferSource() {
      const n = new GraphNode(this, 'bufferSource', `s${stats.oscillators}`);
      n.playbackRate = new TimeParam(1); n.start = () => {}; n.stop = () => {};
      this.nodes.push(n); return n;
    }
    resume() {
      // 悬而未决的 resume：由测试调用 resolveResume()/rejectResume() 决定。
      pendingResume = { ctx: this };
      const p = new Promise((resolve, reject) => {
        pendingResume.resolve = () => { this.state = 'running'; resolve(); };
        pendingResume.reject = e => reject(e);
      });
      return p;
    }
    close() { this.state = 'closed'; return Promise.resolve(); }
  }
  const fake = { stats, contexts: [] };
  const factory = () => { const c = new FakeContext(); fake.contexts.push(c); return c; };
  return {
    factory, stats, contexts: fake.contexts,
    pendingResume: () => pendingResume,
  };
}

test('B3-1 no WebAudio available: runtime unavailable, preference untouched, storage untouched, onChange fires', async () => {
  const storage = enabledStorage();
  const changes = [];
  const system = createAudioSystem({
    audioContextFactory: null,
    storage,
    onChange: () => changes.push(system.getState()),
  });
  // 确保当前进程没有全局 AudioContext（Node 中默认没有；防御性检查）
  assert.equal(typeof globalThis.AudioContext, 'undefined', 'node runtime has no AudioContext');
  assert.equal(system.getState().preferenceEnabled, true, 'saved preference remains enabled');
  assert.equal(system.getState().runtimeStatus, 'idle');
  const before = changes.length;
  assert.equal(system.activateFromGesture(), false, 'unsupported: activation fails');
  const state = system.getState();
  assert.equal(state.runtimeStatus, 'unavailable');
  assert.equal(state.runtimeError, 'WebAudioUnavailable');
  assert.equal(state.preferenceEnabled, true, 'failure never clears user preference');
  assert.equal(state.isAudible, false);
  assert.equal(state.error, 'WebAudioUnavailable', 'compat error field mirrors runtimeError');
  assert.deepEqual(JSON.parse(storage.map.get('haidao.audio.v1')), { version: 1, enabled: true }, 'storage not overwritten by failure');
  assert.ok(changes.length > before, 'onChange fired for runtime change');
  assert.equal(changes.at(-1).runtimeStatus, 'unavailable', 'callback snapshot carries new runtime');
  // 偏好关闭后运行时回到 idle，且不建 context
  system.setMuted(true);
  assert.equal(system.getState().preferenceEnabled, false);
  assert.equal(system.getState().runtimeStatus, 'idle');
  assert.equal(system.getState().isAudible, false);
});

test('B3-2 AudioContext constructor throws: runtime unavailable, preference + storage unchanged, onChange fires', async () => {
  const storage = enabledStorage();
  const fake = createGraphAudio({ ctorThrows: true });
  const changes = [];
  const system = createAudioSystem({
    audioContextFactory: () => fake.factory(),
    storage,
    onChange: () => changes.push(system.getState()),
  });
  // 存储 enabled:true；直接手势激活（不手动 setMuted，避免偏好变化先触发一次 onChange）。
  const before = changes.length;
  assert.equal(system.activateFromGesture(), false);
  const state = system.getState();
  assert.equal(state.runtimeStatus, 'unavailable');
  assert.match(state.runtimeError, /^ctx:/);
  assert.match(state.runtimeError, /ctor boom/);
  assert.equal(state.preferenceEnabled, true);
  assert.equal(state.isAudible, false);
  assert.deepEqual(JSON.parse(storage.map.get('haidao.audio.v1')), { version: 1, enabled: true }, 'storage still enabled:true');
  assert.ok(changes.length > before, 'onChange fired for runtime unavailable');
  assert.equal(changes.at(-1).runtimeStatus, 'unavailable');
  assert.equal(state.contextCreated, false);
  // 再次手势尝试：仍失败，但仍不覆盖偏好
  assert.equal(system.activateFromGesture(), false);
  assert.equal(system.getState().preferenceEnabled, true);
  assert.deepEqual(JSON.parse(storage.map.get('haidao.audio.v1')), { version: 1, enabled: true });
});

test('B3-3 async resume reject: runtime unavailable, preference stays, storage stays true, onChange count', async () => {
  const storage = enabledStorage();
  const deferred = createDeferredAudio();
  let changeCount = 0;
  const system = createAudioSystem({
    audioContextFactory: () => deferred.factory(),
    storage,
    onChange: () => { changeCount += 1; },
  });
  // 存储 enabled:true 下直接手势激活（不手动 setMuted，验证真实现）
  const ok = system.activateFromGesture();
  assert.equal(ok, true);
  assert.equal(changeCount, 1, 'synchronous suspended transition fires onChange once');
  assert.equal(system.getState().runtimeStatus, 'suspended');
  const pending = deferred.pendingResume();
  assert.ok(pending && typeof pending.reject === 'function');
  const err = new Error('resume blocked'); err.name = 'NotAllowedError';
  pending.reject(err);
  await flush();
  const state = system.getState();
  assert.equal(state.runtimeStatus, 'unavailable', 'async reject degrades runtime');
  assert.match(state.runtimeError, /^resume:NotAllowedError/);
  assert.equal(state.preferenceEnabled, true, 'preference not changed by async reject');
  assert.equal(state.enabled, true, 'compat enabled mirrors preferenceEnabled');
  assert.equal(state.isAudible, false);
  assert.equal(changeCount, 2, 'onChange fired once more for async failure');
  assert.deepEqual(JSON.parse(storage.map.get('haidao.audio.v1')), { version: 1, enabled: true }, 'storage still enabled:true');
  // 回调最多一次/变化：没有多余通知
  await flush();
  assert.equal(changeCount, 2);
});

test('B3-4 async failure refreshes all 4 sound buttons to “声音不可用（点击关闭）” with aria-pressed=true and data-runtime=unavailable', async () => {
  const storage = enabledStorage();
  const deferred = createDeferredAudio();
  await withGameDom(async ({ el }) => {
    const ui = createGameUI({ actions: {} });
    let audio = null;
    audio = createAudioSystem({
      audioContextFactory: () => deferred.factory(),
      storage,
      onChange: () => gameUIUpdate(ui, audio),
    });
    const gameUIUpdate = (gameUI, sys) => gameUI?.updateAudioState?.(sys?.getState?.() ?? null);
    ui.updateAudioState(audio.getState());
     assert.equal(el('sound-toggle').textContent, '声音待激活（点击开启）', 'initial: preference on (from storage), runtime idle → idle text');
    audio.activateFromGesture();
    const pending = deferred.pendingResume();
    pending.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }));
    await flush();
    for (const id of SOUND_IDS) {
      const b = el(id);
      assert.equal(b.textContent, '声音不可用（点击关闭）', `${id} text after async failure`);
      assert.equal(b.attributes['aria-pressed'], 'true', `${id} aria-pressed reflects user preference`);
      assert.equal(b.dataset.runtime, 'unavailable', `${id} data-runtime`);
      assert.equal(b.dataset.muted, 'false', `${id} data-muted false while preference on`);
    }
    assert.equal(audio.getState().runtimeStatus, 'unavailable');
  });
});

test('B3-5 after runtime failure toggleMuted still turns preference off: storage false, no nodes, buttons “声音：关”', async () => {
  const storage = enabledStorage();
  const deferred = createDeferredAudio();
  await withGameDom(async ({ el }) => {
    const ui = createGameUI({ actions: {} });
    let audio = null;
    audio = createAudioSystem({
      audioContextFactory: () => deferred.factory(),
      storage,
      onChange: () => gameUIUpdate(ui, audio),
    });
    const gameUIUpdate = (gameUI, sys) => gameUI?.updateAudioState?.(sys?.getState?.() ?? null);
    ui.updateAudioState(audio.getState());
    audio.activateFromGesture();
    const pending = deferred.pendingResume();
    pending.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }));
    await flush();
    assert.equal(audio.getState().runtimeStatus, 'unavailable');
    const oscBefore = deferred.stats.oscillators;
    const gainBefore = deferred.stats.gains;
    const ctxBefore = deferred.stats.contexts;
    assert.equal(audio.toggleMuted(), false, 'toggle from runtime failure turns preference OFF (returns new preferenceEnabled=false)');
    assert.equal(audio.getState().preferenceEnabled, false);
    assert.equal(audio.getState().runtimeStatus, 'idle');
    assert.deepEqual(JSON.parse(storage.map.get('haidao.audio.v1')), { version: 1, enabled: false }, 'preference persisted false');
    assert.equal(deferred.stats.contexts, ctxBefore, 'no new context built when turning preference off');
    assert.equal(deferred.stats.oscillators, oscBefore, 'no nodes created turning off');
    assert.equal(deferred.stats.gains, gainBefore);
    for (const id of SOUND_IDS) {
      assert.equal(el(id).textContent, '声音：关', `${id} shows 声音：关 after user turns preference off`);
      assert.equal(el(id).attributes['aria-pressed'], 'false');
      assert.equal(el(id).dataset.muted, 'true');
    }
  });
});

test('B3-6 creation/resume failures never overwrite an existing stored enabled:true', async () => {
  // 构造失败
  const storageA = enabledStorage();
  const fakeA = createGraphAudio({ ctorThrows: true });
  const sysA = createAudioSystem({ audioContextFactory: () => fakeA.factory(), storage: storageA });
  sysA.setMuted(false);
  sysA.activateFromGesture();
  assert.equal(storageA.map.get('haidao.audio.v1'), JSON.stringify({ version: 1, enabled: true }));
  // 无 WebAudio
  const storageB = enabledStorage();
  const sysB = createAudioSystem({ audioContextFactory: null, storage: storageB });
  sysB.activateFromGesture();
  assert.equal(storageB.map.get('haidao.audio.v1'), JSON.stringify({ version: 1, enabled: true }));
  // 同步 resume 抛错
  const storageC = enabledStorage();
  const fakeC = createGraphAudio();
  const origResumeThrow = fakeC.FakeContext.prototype.resume;
  fakeC.FakeContext.prototype.resume = function resumeThrow() { const e = new Error('sync boom'); e.name = 'NotAllowedError'; throw e; };
  const sysC = createAudioSystem({ audioContextFactory: () => fakeC.factory(), storage: storageC });
  sysC.activateFromGesture();
  assert.equal(sysC.getState().runtimeStatus, 'unavailable');
  assert.equal(sysC.getState().preferenceEnabled, true);
  assert.equal(storageC.map.get('haidao.audio.v1'), JSON.stringify({ version: 1, enabled: true }));
  fakeC.FakeContext.prototype.resume = origResumeThrow;
  // 增益链创建失败
  const storageD = enabledStorage();
  const fakeD = createGraphAudio({ gainThrows: true });
  const sysD = createAudioSystem({ audioContextFactory: () => fakeD.factory(), storage: storageD });
  sysD.activateFromGesture();
  assert.equal(sysD.getState().runtimeStatus, 'unavailable');
  assert.match(sysD.getState().runtimeError, /^gain:/);
  assert.equal(storageD.map.get('haidao.audio.v1'), JSON.stringify({ version: 1, enabled: true }));
});

test('B3-7 re-enabling / a later gesture retries resume; on success runtime running, isAudible true, buttons “声音：开”', async () => {
  const storage = enabledStorage();
  const deferred = createDeferredAudio();
  await withGameDom(async ({ el }) => {
    const ui = createGameUI({ actions: {} });
    let audio = null;
    audio = createAudioSystem({
      audioContextFactory: () => deferred.factory(),
      storage,
      onChange: () => gameUIUpdate(ui, audio),
    });
    const gameUIUpdate = (gameUI, sys) => gameUI?.updateAudioState?.(sys?.getState?.() ?? null);
    ui.updateAudioState(audio.getState());
    // 第一次手势：resume 失败
    audio.activateFromGesture();
    deferred.pendingResume().reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }));
    await flush();
    assert.equal(audio.getState().runtimeStatus, 'unavailable');
    assert.equal(el('sound-toggle').textContent, '声音不可用（点击关闭）');
    // 用户再次以有效手势重试激活（activateFromGesture）：偏好仍 true → 重新尝试 resume
    const retry = audio.activateFromGesture();
    assert.equal(retry, true, 'retry attempt allowed while preference enabled');
    const pending2 = deferred.pendingResume();
    assert.ok(pending2, 'a new resume attempt was made');
    pending2.resolve();
    await flush();
    const state = audio.getState();
    assert.equal(state.runtimeStatus, 'running');
    assert.equal(state.isAudible, true);
    assert.equal(state.preferenceEnabled, true);
    assert.equal(state.runtimeError, null);
    for (const id of SOUND_IDS) {
      assert.equal(el(id).textContent, '声音：开', `${id} text after recovery`);
      assert.equal(el(id).attributes['aria-pressed'], 'true');
      assert.equal(el(id).dataset.runtime, 'running');
    }
    assert.deepEqual(JSON.parse(storage.map.get('haidao.audio.v1')), { version: 1, enabled: true });
    // 现已在 running，再次手势不会重复 resume
    const resumedBefore = deferred.ctxCountAfter = deferred.stats.contexts;
    assert.equal(audio.activateFromGesture(), true, 'already running: returns true without creating context');
    assert.equal(deferred.stats.contexts, resumedBefore, 'no second AudioContext');
  });
});

test('B3-8 corrupt stored preference falls back to default OFF and runtime stays idle', async () => {
  const storage = memoryStorage({ 'haidao.audio.v1': '{broken json' });
  const fake = createGraphAudio();
  const system = createAudioSystem({ audioContextFactory: () => fake.factory(), storage });
  assert.equal(system.getState().preferenceEnabled, false, 'corrupt JSON → default off');
  assert.equal(system.getState().runtimeStatus, 'idle');
  assert.equal(system.activateFromGesture(), false, 'muted preference: gesture is a no-op');
  assert.equal(fake.stats.contexts, 0);
  assert.equal(fake.stats.gains, 0);
  assert.equal(storage.map.get('haidao.audio.v1'), '{broken json', 'loading corrupt value does not rewrite storage');
});

test('B3-9 dispose makes stale resume callbacks inert: no state change, no throw, no onChange; startRun token not overwritten', async () => {
  // 9a: dispose 后旧 Promise resolve 不改变状态、不抛错、不触发 onChange
  const storage = enabledStorage();
  const deferred = createDeferredAudio();
  let changeCount = 0;
  const system = createAudioSystem({
    audioContextFactory: () => deferred.factory(),
    storage,
    onChange: () => { changeCount += 1; },
  });
  system.activateFromGesture();
  const pending = deferred.pendingResume();
  const before = changeCount;
  system.dispose();
  assert.equal(system.getState().disposed, true);
  pending.resolve();
  await flush();
  assert.equal(system.getState().runtimeStatus, 'suspended', 'stale resolve must not set running after dispose');
  assert.equal(system.getState().isAudible, false);
  assert.equal(changeCount, before, 'no onChange after dispose');
  // 9b: dispose 后旧 Promise reject 不抛错、不改变状态
  const deferred2 = createDeferredAudio();
  const system2 = createAudioSystem({ audioContextFactory: () => deferred2.factory(), storage: enabledStorage() });
  system2.activateFromGesture();
  const p2 = deferred2.pendingResume();
  system2.dispose();
  p2.reject(Object.assign(new Error('late'), { name: 'NotAllowedError' }));
  await flush();
  assert.equal(system2.getState().disposed, true);
  assert.equal(system2.getState().runtimeStatus, 'suspended', 'stale reject after dispose ignored');
  // 9c: 新的激活（用户关闭再开启偏好）递增 token，旧 resume 的 resolve 不覆盖新状态
  const deferred3 = createDeferredAudio();
  const system3 = createAudioSystem({ audioContextFactory: () => deferred3.factory(), storage: enabledStorage() });
  system3.activateFromGesture();
  const stale = deferred3.pendingResume();
  // 关闭偏好 → token 递增；再开启偏好 → 新激活
  system3.setMuted(true);
  const retry = system3.setMuted(false); // 用户重新开启偏好：在已有上下文上再次尝试 resume
  assert.equal(retry, true, 'preference changed off→on');
  const fresh = deferred3.pendingResume();
  assert.ok(fresh && fresh !== stale, 'a fresh resume promise was created');
  assert.equal(system3.getState().runtimeStatus, 'suspended', 'new attempt is suspended while awaiting resume');
  // 旧的 resume 先 resolve：token 已变 → 不应设 running
  stale.resolve();
  await flush();
  assert.equal(system3.getState().runtimeStatus, 'suspended', 'stale activation token must not win');
  fresh.resolve();
  await flush();
  assert.equal(system3.getState().runtimeStatus, 'running', 'current activation sets running');
  assert.equal(system3.getState().isAudible, true);
});

test('B3-10 runtime unavailable ≠ user off: preferenceEnabled=true + unavailable distinct from preferenceEnabled=false', async () => {
  const storage = enabledStorage();
  const deferred = createDeferredAudio();
  const system = createAudioSystem({ audioContextFactory: () => deferred.factory(), storage });
  system.activateFromGesture();
  deferred.pendingResume().reject(Object.assign(new Error('resume blocked'), { name: 'NotAllowedError' }));
  await flush();
  const unavailable = system.getState();
  assert.equal(unavailable.preferenceEnabled, true);
  assert.equal(unavailable.runtimeStatus, 'unavailable');
  assert.equal(unavailable.isAudible, false);
  assert.equal(unavailable.enabled, true, 'compat: enabled = preferenceEnabled');
  assert.match(unavailable.error, /^resume:NotAllowedError/);
  assert.equal(soundButtonRuntime(unavailable), 'unavailable');

  system.setMuted(true); // 用户显式关闭偏好
  const off = system.getState();
  assert.equal(off.preferenceEnabled, false);
  assert.equal(off.runtimeStatus, 'idle');
  assert.equal(off.isAudible, false);
  assert.equal(off.runtimeError, null);
  assert.equal(formatSoundButton(off), '声音：关');
  assert.equal(soundButtonRuntime(off), 'off');
  assert.notDeepEqual(
    { p: unavailable.preferenceEnabled, r: unavailable.runtimeStatus },
    { p: off.preferenceEnabled, r: off.runtimeStatus },
  );
});

test('B3-11 setMuted(false) on a non-gesture caller still activates when a context factory is present (preference on → attempt)', async () => {
  const deferred = createDeferredAudio();
  const system = createAudioSystem({ audioContextFactory: () => deferred.factory(), storage: memoryStorage() });
  assert.equal(system.setMuted(false), true, 'preference changed off→on');
  assert.equal(deferred.stats.contexts, 1, 'enabling attempts activation when a factory exists');
  deferred.pendingResume().resolve();
  await flush();
  assert.equal(system.getState().runtimeStatus, 'running');
  assert.equal(system.getState().isAudible, true);
});
