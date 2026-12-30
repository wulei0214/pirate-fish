// PIRATE-FISH-R6-B：WebAudio 程序合成音效（独立模块，与 Three.js 渲染解耦）。
// 只通过明确接口供 main.js 调用；不引用 DOM，例外是用户手势后才创建 AudioContext。
// 参数集中定义，可后续调整；不使用任何第三方音频库或外部素材。
//
// PIRATE-FISH-R6B-POST 整改：
// - B-2：两条输出总线。masterGain 只承载游戏活动音（受“用户静音 × 游戏活动”门禁）；
//   resultGain 只承载挑战结果音（受用户静音门禁，不受 setGameActive(false) 淡出）。
//   两者都直接接 context.destination，互不串联。
// - B-3：用户偏好（preferenceEnabled，只由用户显式开关改写、只由它写盘）与运行时状态
//   （runtimeStatus = idle | suspended | running | unavailable + runtimeError）分离。
//   创建/恢复失败只改运行时状态，绝不回写偏好；供 UI 刷新的 onStateChange 回调带 token 保护，
//   dispose 或新的激活之后，过期的异步回调不再改状态、不再触发回调。

import {
  AUDIO_STORAGE_KEY,
  loadAudioPrefs,
  saveAudioPrefs,
} from './audio-prefs.js';

// ---------- 集中参数 ----------
export const AUDIO_PARAMS = Object.freeze({
  masterGain: 0.16,
  engine: Object.freeze({
    minFrequency: 42,
    maxFrequency: 118,
    boostFrequencyFactor: 1.12,
    idleGain: 0,
    cruiseGain: 0.09,
    boostGainBonus: 0.035,
    speedForFullGain: 4.5,
    oscillatorType: 'triangle',
    lowpassFrequency: 220,
    lowpassQ: 0.7,
    fadeInConstant: 0.12,
    fadeOutConstant: 0.08,
  }),
  splash: Object.freeze({
    gain: 0.11,
    minCooldownSeconds: 0.45,
    bandpassFrequency: 1500,
    bandpassQ: 0.8,
    duration: 0.32,
    maxConcurrent: 2,
    noiseSeconds: 0.5,
  }),
  discovery: Object.freeze({
    gain: 0.055,
    frequencies: Object.freeze([659.25, 783.99, 987.77]),
    staggerSeconds: 0.11,
    noteSeconds: 0.16,
  }),
  herdSuccess: Object.freeze({
    gain: 0.05,
    frequencies: Object.freeze([523.25, 659.25, 783.99]),
    staggerSeconds: 0.09,
    noteSeconds: 0.34,
  }),
  challengeSuccess: Object.freeze({
    gain: 0.06,
    frequencies: Object.freeze([523.25, 659.25, 783.99, 1046.5]),
    staggerSeconds: 0.1,
    noteSeconds: 0.42,
  }),
  challengeFailure: Object.freeze({
    gain: 0.045,
    frequencies: Object.freeze([392, 329.63]),
    staggerSeconds: 0.16,
    noteSeconds: 0.36,
  }),
});

export const ENGINE_MIN_FREQUENCY = AUDIO_PARAMS.engine.minFrequency;
export const ENGINE_MAX_FREQUENCY = AUDIO_PARAMS.engine.maxFrequency;
export const ENGINE_SILENT_GAIN = AUDIO_PARAMS.engine.idleGain;
export const MAX_CONCURRENT_SPLASH = AUDIO_PARAMS.splash.maxConcurrent;
export const MASTER_GAIN = AUDIO_PARAMS.masterGain;

// 运行时状态取值（getState().runtimeStatus）。
export const RUNTIME_STATUS = Object.freeze({
  idle: 'idle',             // 偏好关闭或尚未尝试激活
  suspended: 'suspended',   // 上下文已创建但尚未恢复
  running: 'running',       // 可播放
  unavailable: 'unavailable', // 不支持 WebAudio / 构造失败 / 恢复失败 / 增益链失败
});

// 引擎链状态独立于 AudioContext 运行时状态：引擎失败不应阻断水花、发现和结果音。
export const ENGINE_STATUS = Object.freeze({
  idle: 'idle',
  running: 'running',
  unavailable: 'unavailable',
});

// 总线过渡常数：淡出/淡入（秒）。用户静音用更短的常数“立即”压下。
const FADE_CONSTANT = 0.05;
const MUTE_CONSTANT = 0.01;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function resolveFactory(factory) {
  if (typeof factory === 'function') return factory;
  if (factory && typeof factory.createAudioContext === 'function') return factory.createAudioContext;
  const Ctor = globalThis.AudioContext ?? globalThis.webkitAudioContext;
  if (typeof Ctor !== 'function') return null;
  return () => new Ctor();
}

function safeCall(fn) {
  try { fn(); } catch { /* 音频失败不影响游戏 */ }
}

function closeContext(ctx) {
  if (!ctx || typeof ctx.close !== 'function') return;
  try {
    const result = ctx.close();
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch { /* 音频失败不影响游戏 */ }
}

function errorLabel(prefix, e) {
  const name = String(e?.name ?? '').trim();
  const message = String(e?.message ?? '').trim();
  const detail = name && message ? `${name}:${message}` : (name || message || String(e ?? '').trim());
  if (!detail) return prefix || 'error';
  return prefix ? `${prefix}:${detail}` : detail;
}

export function createAudioSystem({ audioContextFactory, storage, now, onChange, onSaveError } = {}) {
  const initial = loadAudioPrefs(storage);
  // ---- 用户偏好：唯一可写盘的音频状态 ----
  let preferenceEnabled = initial.enabled === true;
  // ---- 运行时状态：由环境决定，失败不回写偏好 ----
  let runtimeStatus = RUNTIME_STATUS.idle;
  let runtimeError = null;
  let disposed = false;
  let context = null;
  let master = null;
  let resultGain = null;
  let engine = null;
  let noiseBuffer = null;
  let contextStateListener = null;
  let active = false;
  let engineStatus = ENGINE_STATUS.idle;
  let engineError = null;
  // 激活令牌：每次尝试激活 / 关闭偏好 / dispose 都递增；异步 resume 回调只在令牌未变且未 dispose 时生效。
  let activationToken = 0;

  let lastSplashAt = -Infinity;
  let activeSplash = 0;
  let splashGeneration = 0;
  // 每局发现音去重：同一局同一鱼种只播一次；startRun() 时清空。
  const playedSpecies = new Set();
  const state = {
    contextCreated: false,
    contextState: 'none',
    disposed: false,
    engine: { active: false, frequency: ENGINE_MIN_FREQUENCY, gain: 0 },
    activeSplash: 0,
    masterGain: 0,
    resultGain: 0,
  };

  // 状态变化回调（UI 刷新用）。onChange 参数是工厂注入的初始回调，onStateChange 可追加/替换。
  let stateListener = typeof onChange === 'function' ? onChange : null;

  function isAudibleNow() {
    return !disposed
      && preferenceEnabled
      && runtimeStatus === RUNTIME_STATUS.running
      && context?.state === 'running';
  }

  function currentTime() {
    if (context && Number.isFinite(context.currentTime)) return context.currentTime;
    return 0;
  }

  // 测试/取证用：注入时钟时推进上下文时间（真实环境由 WebAudio 自己推进）。
  function advanceTime(seconds) {
    if (!context || !Number.isFinite(seconds)) return;
    try { context.currentTime = (Number.isFinite(context.currentTime) ? context.currentTime : 0) + Math.max(0, seconds); } catch { /* ignore */ }
  }

  function persistPreference() {
    const saved = saveAudioPrefs({ version: 1, enabled: preferenceEnabled }, storage);
    if (!saved && typeof onSaveError === 'function') {
      safeCall(() => onSaveError({ key: AUDIO_STORAGE_KEY, enabled: preferenceEnabled }));
    }
    return saved;
  }

  // 通知 UI：回调异常被吞掉；dispose 后不再调用。
  function emitStateChange() {
    if (disposed || !stateListener) return;
    const snapshot = getState();
    try { stateListener(snapshot); } catch { /* 回调异常不影响音频 */ }
  }

  // 运行时状态转移：只在真正变化时写状态并通知（最多一次/变化）。
  function setRuntime(nextStatus, nextError = null) {
    const errorText = nextError === null || nextError === undefined ? null : String(nextError);
    if (runtimeStatus === nextStatus && runtimeError === errorText) return false;
    runtimeStatus = nextStatus;
    runtimeError = errorText;
    emitStateChange();
    return true;
  }

  // 引擎链状态转移：只记录振荡器/滤波器/引擎增益链本身的故障，不能污染 runtimeStatus。
  function setEngineStatus(nextStatus, nextError = null) {
    const errorText = nextError === null || nextError === undefined ? null : String(nextError);
    if (engineStatus === nextStatus && engineError === errorText) return false;
    engineStatus = nextStatus;
    engineError = errorText;
    emitStateChange();
    return true;
  }

  // 偏好变化：写盘 + 通知（偏好是唯一写盘来源）。
  function setPreference(nextEnabled) {
    const next = Boolean(nextEnabled);
    const changed = next !== preferenceEnabled;
    preferenceEnabled = next;
    persistPreference();
    emitStateChange();
    return changed;
  }

  function unbindContextState(ctx) {
    if (!ctx || !contextStateListener) return;
    const listener = contextStateListener;
    contextStateListener = null;
    if (typeof ctx.removeEventListener === 'function') {
      safeCall(() => ctx.removeEventListener('statechange', listener));
    } else if (ctx.onstatechange === listener) {
      try { ctx.onstatechange = null; } catch { /* ignore */ }
    }
  }

  function clearAudioGraph() {
    try {
      if (engine) {
        engine.oscillator.stop?.();
        engine.gain.disconnect();
        engine.filter.disconnect();
        engine.oscillator.disconnect();
      }
    } catch { /* ignore */ }
    engine = null;
    try { master?.disconnect?.(); } catch { /* ignore */ }
    master = null;
    try { resultGain?.disconnect?.(); } catch { /* ignore */ }
    resultGain = null;
    noiseBuffer = null;
    lastSplashAt = -Infinity;
    activeSplash = 0;
    splashGeneration += 1;
    state.activeSplash = 0;
    state.masterGain = 0;
    state.resultGain = 0;
    state.engine = { ...state.engine, active: false, gain: 0 };
    engineStatus = ENGINE_STATUS.idle;
    engineError = null;
  }

  function releaseContext({ close = false, keepState = false } = {}) {
    const doomed = context;
    if (doomed) unbindContextState(doomed);
    clearAudioGraph();
    context = null;
    state.contextCreated = false;
    if (!keepState) state.contextState = 'none';
    if (close) closeContext(doomed);
  }

  function handleContextStateChange(ctx) {
    if (disposed || ctx !== context) return;
    const next = ctx.state ?? 'suspended';
    state.contextState = next;
    if (next === 'closed') {
      // 释放前解绑，避免 closed 事件的过期回调污染新上下文。
      releaseContext({ keepState: true });
      state.contextState = 'closed';
      const changed = setRuntime(
        preferenceEnabled ? RUNTIME_STATUS.unavailable : RUNTIME_STATUS.idle,
        preferenceEnabled ? 'context:closed' : null,
      );
      if (!changed) emitStateChange();
      return;
    }
    if (next === 'running' || next === 'suspended' || next === 'interrupted') {
      // resume reject 后，浏览器可能晚到 statechange；只有新的显式激活才允许恢复。
      if (runtimeStatus === RUNTIME_STATUS.unavailable) return;
    }
    if (next === 'running') {
      const changed = setRuntime(preferenceEnabled ? RUNTIME_STATUS.running : RUNTIME_STATUS.idle, null);
      applyBusesFromState();
      if (preferenceEnabled) ensureEngine();
      if (!changed) emitStateChange();
      return;
    }
    if (next === 'suspended' || next === 'interrupted') {
      const changed = setRuntime(preferenceEnabled ? RUNTIME_STATUS.suspended : RUNTIME_STATUS.idle, null);
      applyBusesFromState();
      if (!changed) emitStateChange();
    }
  }

  function bindContextState(ctx) {
    const listener = () => handleContextStateChange(ctx);
    contextStateListener = listener;
    if (typeof ctx.addEventListener === 'function') {
      ctx.addEventListener('statechange', listener);
    } else {
      try { ctx.onstatechange = listener; } catch { /* ignore */ }
    }
  }

  function ensureContext() {
    if (disposed) return null;
    if (context?.state === 'closed') releaseContext({ keepState: true });
    if (context) return context;
    const factory = resolveFactory(audioContextFactory);
    if (!factory) {
      // 不支持 WebAudio：只记运行时原因，不写盘、不改偏好。
      setRuntime(RUNTIME_STATUS.unavailable, 'WebAudioUnavailable');
      return null;
    }
    let ctx;
    try {
      ctx = factory();
    } catch (e) {
      setRuntime(RUNTIME_STATUS.unavailable, errorLabel('ctx', e));
      console.warn('[audio] create failed', e);
      return null;
    }
    if (!ctx) {
      setRuntime(RUNTIME_STATUS.unavailable, 'ctx:null');
      return null;
    }
    context = ctx;
    state.contextCreated = true;
    state.contextState = context.state ?? 'suspended';
    try {
      master = context.createGain();
      master.gain.value = 0;
      master.connect(context.destination);
      resultGain = context.createGain();
      resultGain.gain.value = 0;
      resultGain.connect(context.destination);
    } catch (e) {
      // 增益链失败：拆掉已建的部分，运行时不可用；偏好不变。
      const reason = errorLabel('gain', e);
      releaseContext({ close: true });
      setRuntime(RUNTIME_STATUS.unavailable, reason);
      return null;
    }
    bindContextState(context);
    setRuntime(context.state === 'running' ? RUNTIME_STATUS.running : RUNTIME_STATUS.suspended, null);
    return context;
  }

  function setParam(param, value, constant) {
    if (!param) return;
    try {
      if (typeof param.cancelScheduledValues === 'function') param.cancelScheduledValues(currentTime());
      if (typeof param.setTargetAtTime === 'function') {
        // 只安排平滑过渡；不要再写 param.value（那会按规范立刻跳到目标值，抵消淡入淡出）。
        param.setTargetAtTime(value, currentTime(), constant);
      } else param.value = value;
    } catch {
      try { param.value = value; } catch { /* ignore */ }
    }
  }

  // 游戏活动总线：目标 = 可播 && 活动 ? MASTER_GAIN : 0。只受 setGameActive 与偏好/运行时影响。
  function applyMaster(constant = FADE_CONSTANT) {
    if (!master) return;
    const target = isAudibleNow() && active ? MASTER_GAIN : 0;
    setParam(master.gain, target, constant);
    state.masterGain = target;
  }

  // 结果总线：目标 = 可播 ? MASTER_GAIN : 0。不受 active 影响；静音/不可播时归零。
  function applyResultGain(constant = MUTE_CONSTANT) {
    if (!resultGain) return;
    const target = isAudibleNow() ? MASTER_GAIN : 0;
    setParam(resultGain.gain, target, constant);
    state.resultGain = target;
  }

  // 偏好开启且运行时可用时，按当前 active/结果态恢复两条总线。
  function applyBusesFromState() {
    applyMaster();
    applyResultGain(MUTE_CONSTANT);
  }

  function ensureEngine() {
    if (engine) {
      setEngineStatus(ENGINE_STATUS.running, null);
      return engine;
    }
    if (!context || !master || engineStatus === ENGINE_STATUS.unavailable) return null;
    let oscillator = null;
    let filter = null;
    let gain = null;
    try {
      oscillator = context.createOscillator();
      oscillator.type = AUDIO_PARAMS.engine.oscillatorType;
      oscillator.frequency.value = ENGINE_MIN_FREQUENCY;
      filter = context.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = AUDIO_PARAMS.engine.lowpassFrequency;
      filter.Q.value = AUDIO_PARAMS.engine.lowpassQ;
      gain = context.createGain();
      gain.gain.value = 0;
      oscillator.connect(filter);
      filter.connect(gain);
      gain.connect(master);
      oscillator.start();
      engine = { oscillator, filter, gain };
      setEngineStatus(ENGINE_STATUS.running, null);
    } catch (e) {
      try { oscillator?.stop?.(); } catch { /* ignore */ }
      try { gain?.disconnect?.(); } catch { /* ignore */ }
      try { filter?.disconnect?.(); } catch { /* ignore */ }
      try { oscillator?.disconnect?.(); } catch { /* ignore */ }
      console.warn('[audio] engine chain failed', e);
      engine = null;
      setEngineStatus(ENGINE_STATUS.unavailable, errorLabel('engine', e) || 'EngineChainFailed');
    }
    return engine;
  }

  function ensureNoiseBuffer() {
    if (noiseBuffer || !context) return noiseBuffer;
    try {
      const seconds = AUDIO_PARAMS.splash.noiseSeconds;
      const rate = Number.isFinite(context.sampleRate) && context.sampleRate > 0 ? context.sampleRate : 44100;
      const length = Math.max(1, Math.floor(rate * seconds));
      noiseBuffer = context.createBuffer(1, length, rate);
      const data = noiseBuffer.getChannelData ? noiseBuffer.getChannelData(0) : noiseBuffer.data;
      // 确定性伪随机，避免每次刷新噪声不同；振幅很小。
      let seed = 0x51a5b1;
      for (let i = 0; i < data.length; i += 1) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        data[i] = (seed / 0xffffffff * 2 - 1) * 0.5;
      }
    } catch (e) {
      runtimeError = errorLabel('noise', e);
      noiseBuffer = null;
    }
    return noiseBuffer;
  }

  function canPlayEvent() {
    return isAudibleNow() && active && context && master && context.state === 'running';
  }

  // 进入结算时的一次性结果音：不依赖 active（结算时引擎已被淡出停用），
  // 只要偏好开启、运行时可播、上下文与结果总线就绪即可。必须经 resultGain（不被 setGameActive 淡出）。
  function canPlayResultCue() {
    return isAudibleNow() && context && master && resultGain && context.state === 'running';
  }

  // 短音：创建临时 osc/gain，结束后 stop + disconnect；只在真正播放时创建。
  // bus 默认 master（游戏活动音）；结果音传 resultGain。
  function playNote(freq, startAt, duration, gainValue, type = 'sine', bus = master) {
    if (!context || !bus) return false;
    try {
      const osc = context.createOscillator();
      osc.type = type;
      osc.frequency.value = freq;
      const gain = context.createGain();
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, gainValue), startAt + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
      osc.connect(gain);
      gain.connect(bus);
      osc.start(startAt);
      osc.stop(startAt + duration + 0.02);
      osc.onended = () => safeCall(() => { try { osc.disconnect(); gain.disconnect(); } catch { /* ignore */ } });
      return true;
    } catch (e) {
      runtimeError = errorLabel('note', e);
      console.warn('[audio] note failed', e, freq, startAt, duration);
      return false;
    }
  }

  function playChord(notes, { allowInactive = false, bus = master } = {}) {
    if (!(allowInactive ? canPlayResultCue() : canPlayEvent())) return false;
    const t0 = currentTime();
    let any = false;
    notes.frequencies.forEach((freq, index) => {
      if (playNote(freq, t0 + index * notes.staggerSeconds, notes.noteSeconds, notes.gain, 'sine', bus)) any = true;
    });
    return any;
  }

  // 用户显式设置偏好（true=静音/关闭偏好）。开启时尝试激活（在已有手势上下文中调用即可）。
  // 返回 changed（偏好是否变化），兼容旧语义。
  function setMuted(muted) {
    if (disposed) return !preferenceEnabled; // 兼容语义：返回 changed；dispose 后不写盘、不改状态
    const nextEnabled = !Boolean(muted);
    if (nextEnabled) {
      const changed = setPreference(true);
      requestActivation();
      return changed;
    }
    // 关闭偏好：解除当前进行中的激活，两条总线归零，不建节点。
    activationToken += 1;
    const changed = setPreference(false);
    if (master) setParam(master.gain, 0, MUTE_CONSTANT);
    state.masterGain = 0;
    if (resultGain) setParam(resultGain.gain, 0, MUTE_CONSTANT);
    state.resultGain = 0;
    if (engine) {
      setParam(engine.gain.gain, 0, 0.02);
      state.engine = { ...state.engine, active: false, gain: 0 };
    }
    // 关闭偏好后，下一次开启允许重新尝试此前失败的引擎链。
    setEngineStatus(ENGINE_STATUS.idle, null);
    // 偏好关闭后运行时回到 idle（不写盘）。
    setRuntime(RUNTIME_STATUS.idle, null);
    return changed;
  }

  // 按 preferenceEnabled 翻转：偏好开 → 关闭（写盘 false、总线归 0、不建节点）；
  // 偏好关 → 开启（写盘 true + 尝试激活）。返回新 preferenceEnabled（兼容旧语义：原返回 enabled）。
  function toggleMuted() {
    if (disposed) return preferenceEnabled; // dispose 后不翻转、不写盘，返回当前 preferenceEnabled（兼容返回语义）
    if (!preferenceEnabled) {
      setMuted(false);
    } else if (runtimeStatus === RUNTIME_STATUS.unavailable
      || runtimeStatus === RUNTIME_STATUS.running
      || context?.state === 'running') {
      // 运行时不可用或已运行时，按钮动作是关闭；不可用必须先关再开才会重试。
      setMuted(true);
    } else {
      // 保存的开启偏好在首屏/暂停态只尝试激活或恢复，不把用户偏好清成关闭。
      requestActivation();
    }
    return preferenceEnabled;
  }

  // 激活的内部实现：偏好关闭 → no-op；偏好开启 → ensureContext + resume。
  function requestActivation({ retryUnavailable = true } = {}) {
    if (disposed) return false;
    if (!preferenceEnabled) return false; // 偏好关闭：不建 context、不写盘
    if (runtimeStatus === RUNTIME_STATUS.unavailable && retryUnavailable !== true) return false;
    const token = ++activationToken;
    const ctx = ensureContext();
    if (!ctx) return false;
    try {
      if (ctx.state === 'running') {
        // 已在运行：同步可用，无需等 Promise。
        setRuntime(RUNTIME_STATUS.running, null);
        applyBusesFromState();
        ensureEngine();
        return true;
      }
      // 在调用 resume 前先离开 unavailable；这样同步 statechange 也只会来自本次显式激活。
      state.contextState = ctx.state ?? 'suspended';
      setRuntime(RUNTIME_STATUS.suspended, null);
      const result = ctx.resume?.();
      if (result && typeof result.then === 'function') {
        // 重新尝试期间：运行时保持 suspended，等 Promise 兑现再转 running。
        result.then(() => {
          // 过期回调（dispose 或期间 token 变了 / 偏好已关）：静默忽略，不改状态、不触发回调。
          if (disposed || token !== activationToken || !preferenceEnabled || ctx !== context) return;
          if (ctx.state !== 'running') {
            handleContextStateChange(ctx);
            return;
          }
          setRuntime(RUNTIME_STATUS.running, null);
          applyBusesFromState();
          ensureEngine();
        }, e => {
          if (disposed || token !== activationToken || ctx !== context) return;
          // resume 失败：只记运行时原因，不写盘、不改偏好（下次有效手势可再尝试）。
          setRuntime(RUNTIME_STATUS.unavailable, errorLabel('resume', e));
          if (master) setParam(master.gain, 0, 0.02);
          state.masterGain = 0;
          if (resultGain) setParam(resultGain.gain, 0, 0.02);
          state.resultGain = 0;
        });
        return true;
      }
      // 同步 resume（少数实现返回 undefined）：按 ctx.state 判定。
      if (ctx.state === 'running') {
        setRuntime(RUNTIME_STATUS.running, null);
        applyBusesFromState();
        ensureEngine();
        return true;
      }
      setRuntime(RUNTIME_STATUS.suspended, null);
      return true;
    } catch (e) {
      if (disposed || token !== activationToken) return false;
      setRuntime(RUNTIME_STATUS.unavailable, errorLabel('resume', e));
      return false;
    }
  }

  function activateFromGesture({ retryUnavailable = true } = {}) {
    if (disposed) return false;
    // 只有用户明确开启了声音偏好才允许创建/恢复 AudioContext。
    // 偏好关闭时这里什么都不做：进入自由巡航/挑战/重开/继续都不会自动打开声音、不会建 context、不写存储。
    if (!preferenceEnabled) return false;
    return requestActivation({ retryUnavailable });
  }

  function setGameActive(nextActive) {
    if (disposed) return;
    const next = Boolean(nextActive);
    active = next;
    // 只动游戏活动总线（master）与引擎；结果总线的目标只由“是否可播”决定，与 active 无关
    // （applyResultGain 只在可播时保持 MASTER_GAIN、不可播时归零，不会因 inactive 被淡出）。
    state.engine = {
      ...state.engine,
      active: next && isAudibleNow() && engineStatus === ENGINE_STATUS.running && Boolean(engine),
      gain: next ? state.engine.gain : 0,
    };
    applyMaster();
    // 按“是否可播”重放结果总线目标（不是按 active）：即使此前的激活回调过期，也保证
    // getState().resultGain 与实际 AudioParam 一致，且不影响结果音的完整输出。
    applyResultGain(MUTE_CONSTANT);
    if (engine) {
      if (!active) setParam(engine.gain.gain, 0, AUDIO_PARAMS.engine.fadeOutConstant);
      else setParam(engine.gain.gain, state.engine.gain, AUDIO_PARAMS.engine.fadeInConstant);
    }
  }

  function updateEngine({ speed = 0, boostProgress = 0, dt = 0, active: activeInput } = {}) {
    if (disposed) return;
    const activeNow = activeInput === undefined ? active : Boolean(activeInput);
    active = activeNow;
    const safeSpeed = Number.isFinite(speed) ? Math.max(0, speed) : 0;
    const safeBoost = clamp(Number.isFinite(boostProgress) ? boostProgress : 0, 0, 1);
    const speedRatio = clamp(safeSpeed / AUDIO_PARAMS.engine.speedForFullGain, 0, 1);
    const frequency = ENGINE_MIN_FREQUENCY
      + (ENGINE_MAX_FREQUENCY - ENGINE_MIN_FREQUENCY) * speedRatio
      * (1 + (AUDIO_PARAMS.engine.boostFrequencyFactor - 1) * safeBoost);
    if (isAudibleNow() && context && !engine && engineStatus !== ENGINE_STATUS.unavailable) ensureEngine();
    const engineAvailable = engineStatus === ENGINE_STATUS.running && Boolean(engine);
    // 静止（speed≈0）时无引擎声；随着速度线性起来；boost 略加厚不加响太多。
    const gain = !isAudibleNow() || !activeNow || !engineAvailable
      ? 0
      : (safeSpeed <= 0.05 ? ENGINE_SILENT_GAIN : clamp(speedRatio * AUDIO_PARAMS.engine.cruiseGain + safeBoost * AUDIO_PARAMS.engine.boostGainBonus, 0, 0.2));
    const engineActive = Boolean(activeNow && isAudibleNow() && engineAvailable);
    if (state.engine.frequency !== frequency || state.engine.gain !== gain || state.engine.active !== engineActive) {
      state.engine = { active: engineActive, frequency, gain };
    }
    if (!isAudibleNow() || disposed) {
      if (engine) setParam(engine.gain.gain, 0, 0.02);
      return;
    }
    if (!context || !engineAvailable) return; // 没有用户手势或引擎链不可用时不创建节点
    const chain = engine;
    setParam(chain.oscillator.frequency, frequency, 0.08);
    setParam(chain.gain.gain, gain, activeNow ? AUDIO_PARAMS.engine.fadeInConstant : AUDIO_PARAMS.engine.fadeOutConstant);
  }

  function playSplash() {
    if (!canPlayEvent()) return false;
    const t = currentTime();
    if (t - lastSplashAt < AUDIO_PARAMS.splash.minCooldownSeconds) return false;
    if (activeSplash >= MAX_CONCURRENT_SPLASH) return false;
    const buffer = ensureNoiseBuffer();
    if (!buffer) return false;
    try {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = 1;
      const filter = context.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = AUDIO_PARAMS.splash.bandpassFrequency;
      filter.Q.value = AUDIO_PARAMS.splash.bandpassQ;
      const gain = context.createGain();
      gain.gain.setValueAtTime(AUDIO_PARAMS.splash.gain, t);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + AUDIO_PARAMS.splash.duration);
      source.connect(filter);
      filter.connect(gain);
      gain.connect(master);
      const generation = splashGeneration;
      activeSplash += 1;
      lastSplashAt = t;
      source.onended = () => {
        if (generation === splashGeneration) {
          activeSplash = Math.max(0, activeSplash - 1);
          state.activeSplash = activeSplash;
        }
        safeCall(() => { try { source.disconnect(); filter.disconnect(); gain.disconnect(); } catch { /* ignore */ } });
      };
      source.start(t);
      source.stop(t + AUDIO_PARAMS.splash.duration + 0.02);
      state.activeSplash = activeSplash;
      return true;
    } catch (e) {
      runtimeError = errorLabel('splash', e); console.warn('[audio] splash failed', e);
      return false;
    }
  }

  function playDiscovery(speciesId) {
    if (!canPlayEvent()) return false;
    if (typeof speciesId === 'string' && speciesId && playedSpecies.has(speciesId)) return false;
    const ok = playChord(AUDIO_PARAMS.discovery);
    if (ok && typeof speciesId === 'string' && speciesId) playedSpecies.add(speciesId);
    return ok;
  }

  function playHerdSuccess() {
    if (state.herdPlayed) return false;
    if (!canPlayEvent()) return false;
    const ok = playChord(AUDIO_PARAMS.herdSuccess);
    if (ok) state.herdPlayed = true;
    return ok;
  }

  // 自由巡航里鱼群会 20 秒后归队、可以再次赶鱼：新一次赶鱼开始时重置去重标记。
  // 同一次 herd-success 事件仍只会播一次（连续两次调用第二次返回 false）。
  function resetHerdCue() {
    state.herdPlayed = false;
  }

  // 结果音：经 resultGain 输出（不被 setGameActive(false) 淡出），仍受用户静音门禁；同一局只播一次。
  function playChallengeSuccess() {
    if (state.challengeResultPlayed === 'success') return false;
    if (!canPlayResultCue()) return false;
    const ok = playChord(AUDIO_PARAMS.challengeSuccess, { allowInactive: true, bus: resultGain });
    if (ok) state.challengeResultPlayed = 'success';
    return ok;
  }

  function playChallengeFailure() {
    if (state.challengeResultPlayed === 'failure') return false;
    if (!canPlayResultCue()) return false;
    const ok = playChord(AUDIO_PARAMS.challengeFailure, { allowInactive: true, bus: resultGain });
    if (ok) state.challengeResultPlayed = 'failure';
    return ok;
  }

  function startRun() {
    playedSpecies.clear();
    state.herdPlayed = false;
    state.challengeResultPlayed = null;
  }

  function getState() {
    const audible = isAudibleNow();
    return {
      ...state,
      preferenceEnabled,
      enabled: preferenceEnabled, // 兼容旧取证字段（= 用户偏好）
      runtimeStatus,
      runtimeError,
      engineStatus,
      engineError,
      isAudible: audible,
      error: runtimeError, // 兼容旧取证字段（= runtimeError）
      engine: { ...state.engine },
      masterGain: audible && active ? MASTER_GAIN : 0,
      resultGain: resultGain ? (audible ? MASTER_GAIN : 0) : 0,
      contextCreated: Boolean(context),
      contextState: context?.state ?? state.contextState,
      disposed,
    };
  }

  function onStateChange(callback) {
    stateListener = typeof callback === 'function' ? callback : null;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    activationToken += 1;
    state.disposed = true;
    releaseContext({ close: true, keepState: true });
    active = false;
    state.contextState = 'closed';
    // dispose 后不再触发 onStateChange（也不把“已释放”当作一次变化广播）。
    stateListener = null;
  }

  // 首屏/默认静音：不建 context。只有手势才激活。
  return {
    setMuted,
    toggleMuted,
    isMuted: () => !preferenceEnabled,
    activateFromGesture,
    setGameActive,
    updateEngine,
    playSplash,
    playDiscovery,
    playHerdSuccess,
    resetHerdCue,
    playChallengeSuccess,
    playChallengeFailure,
    startRun,
    advanceTime,
    getState,
    onStateChange,
    dispose,
  };
}

export { AUDIO_STORAGE_KEY };
