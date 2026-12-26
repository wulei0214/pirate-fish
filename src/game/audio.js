// PIRATE-FISH-R6-B：WebAudio 程序合成音效（独立模块，与 Three.js 渲染解耦）。
// 只通过明确接口供 main.js 调用；不引用 DOM，例外是用户手势后才创建 AudioContext。
// 参数集中定义，可后续调整；不使用任何第三方音频库或外部素材。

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

export function createAudioSystem({ audioContextFactory, storage, now } = {}) {
  const initial = loadAudioPrefs(storage);
  let enabled = initial.enabled === true;
  let disposed = false;
  let context = null;
  let master = null;
  let engine = null;
  let noiseBuffer = null;
  let active = false;
  let lastSplashAt = -Infinity;
  let activeSplash = 0;
  let error = null;
  // 每局发现音去重：同一局同一鱼种只播一次；startRun() 时清空。
  const playedSpecies = new Set();
  let state = {
    enabled,
    contextCreated: false,
    contextState: 'none',
    disposed: false,
    error: null,
    engine: { active: false, frequency: ENGINE_MIN_FREQUENCY, gain: 0 },
    activeSplash: 0,
    masterGain: 0,
  };

  function currentTime() {
    if (context && Number.isFinite(context.currentTime)) return context.currentTime;
    return 0;
  }

  // 测试/取证用：注入时钟时推进上下文时间（真实环境由 WebAudio 自己推进）。
  function advanceTime(seconds) {
    if (!context || !Number.isFinite(seconds)) return;
    try { context.currentTime = (Number.isFinite(context.currentTime) ? context.currentTime : 0) + Math.max(0, seconds); } catch { /* ignore */ }
  }

  function persist() {
    saveAudioPrefs({ version: 1, enabled }, storage);
  }

  function ensureContext() {
    if (disposed) return null;
    if (context) return context;
    const factory = resolveFactory(audioContextFactory);
    if (!factory) {
      error = 'WebAudioUnavailable';
      enabled = false;
      persist();
      return null;
    }
    try {
      context = factory();
    } catch (e) {
      error = 'ctx:' + String(e?.name ?? e?.message ?? ''); console.warn('[audio] create failed', e);
      enabled = false;
      persist();
      return null;
    }
    state.contextCreated = true;
    state.contextState = context.state ?? 'suspended';
    try {
      master = context.createGain();
      master.gain.value = 0;
      master.connect(context.destination);
    } catch (e) {
      error = 'gain:' + String(e?.name ?? e?.message ?? '');
      enabled = false;
      master = null;
    }
    return context;
  }

  function applyMaster() {
    if (!master) return;
    const target = enabled && active ? MASTER_GAIN : 0;
    setParam(master.gain, target, 0.05);
    state.masterGain = target;
  }

  function setParam(param, value, constant) {
    if (!param) return;
    try {
      if (typeof param.cancelScheduledValues === 'function') param.cancelScheduledValues(currentTime());
      if (typeof param.setTargetAtTime === 'function') {
        // 只安排平滑过渡；不要再写 param.value（那会按规范立刻跳到目标值，抵消淡入淡出）。
        param.setTargetAtTime(value, currentTime(), constant);
      }
      else param.value = value;
    } catch {
      try { param.value = value; } catch { /* ignore */ }
    }
  }

  function ensureEngine() {
    if (engine || !context || !master) return engine;
    try {
      const oscillator = context.createOscillator();
      oscillator.type = AUDIO_PARAMS.engine.oscillatorType;
      oscillator.frequency.value = ENGINE_MIN_FREQUENCY;
      const filter = context.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = AUDIO_PARAMS.engine.lowpassFrequency;
      filter.Q.value = AUDIO_PARAMS.engine.lowpassQ;
      const gain = context.createGain();
      gain.gain.value = 0;
      oscillator.connect(filter);
      filter.connect(gain);
      gain.connect(master);
      oscillator.start();
      engine = { oscillator, filter, gain };
    } catch (e) {
      console.warn('[audio] engine chain failed', e);
      error = `${e?.name ?? ''}:${e?.message ?? ''}` || 'EngineChainFailed';
      engine = null;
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
      error = 'noise:' + String(e?.name ?? e?.message ?? '');
      noiseBuffer = null;
    }
    return noiseBuffer;
  }

  function canPlayEvent() {
    return !disposed && enabled && active && context && master && context.state !== 'closed';
  }

  // 进入结算时的一次性结果音：不依赖 active（结算时引擎已被淡出停用），只要求声音开启且上下文就绪。
  function canPlayResultCue() {
    return !disposed && enabled && context && master && context.state !== 'closed';
  }

  // 短音：创建临时 osc/gain，结束后 stop + disconnect；只在真正播放时创建。
  function playNote(freq, startAt, duration, gainValue, type = 'sine') {
    if (!context || !master) return false;
    try {
      const osc = context.createOscillator();
      osc.type = type;
      osc.frequency.value = freq;
      const gain = context.createGain();
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, gainValue), startAt + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
      osc.connect(gain);
      gain.connect(master);
      osc.start(startAt);
      osc.stop(startAt + duration + 0.02);
      osc.onended = () => safeCall(() => { try { osc.disconnect(); gain.disconnect(); } catch { /* ignore */ } });
      return true;
    } catch (e) {
      error = 'note:' + String(e?.name ?? '') + ':' + String(e?.message ?? ''); console.warn('[audio] note failed', e, freq, startAt, duration);
      return false;
    }
  }

  function playChord(notes, { allowInactive = false } = {}) {
    if (!(allowInactive ? canPlayResultCue() : canPlayEvent())) return false;
    const t0 = currentTime();
    let any = false;
    notes.frequencies.forEach((freq, index) => {
      if (playNote(freq, t0 + index * notes.staggerSeconds, notes.noteSeconds, notes.gain)) any = true;
    });
    return any;
  }

  function setMuted(muted) {
    if (disposed) return true;
    const nextMuted = Boolean(muted);
    const nextEnabled = !nextMuted;
    const changed = nextEnabled !== enabled;
    enabled = nextEnabled;
    persist();
    if (!enabled) {
      // 立即静音：master 归零，引擎目标增益归零。
      if (master) setParam(master.gain, 0, 0.01);
      state.masterGain = 0;
      if (engine) {
        setParam(engine.gain.gain, 0, 0.02);
        state.engine = { ...state.engine, gain: 0 };
      }
    } else {
      applyMaster();
    }
    state.enabled = enabled;
    return changed;
  }

  function toggleMuted() {
    if (disposed) return true;
    const nextMuted = enabled; // enabled → mute; muted → enable
    setMuted(nextMuted);
    if (!nextMuted) {
      ensureContext();
      activateFromGesture();
    }
    return enabled;
  }

  function activateFromGesture() {
    if (disposed) return false;
    // 只有用户已经在声音开关处明确开启（enabled=true）才允许创建/恢复 AudioContext。
    // 静音时这里什么都不做：进入自由巡航/挑战/重开/继续都不会自动打开声音、不会建 context、不写存储。
    if (!enabled) return false;
    const ctx = ensureContext();
    if (!ctx) return false;
    try {
      if (ctx.state === 'running') {
        applyMaster();
        return true;
      }
      const result = ctx.resume?.();
      if (result && typeof result.then === 'function') {
        result.then(() => {
          state.contextState = ctx.state;
          error = null;
          state.error = null;
          if (enabled) applyMaster();
          ensureEngine();
        }).catch(e => {
          error = 'resume:' + String(e?.name ?? e?.message ?? '');
          state.error = error;
          // 安全降级：运行时静音，但保留用户明确保存的开启偏好（下次手势可再尝试恢复）。
          enabled = false;
          state.enabled = false;
          state.masterGain = 0;
          if (master) setParam(master.gain, 0, 0.02);
        });
      } else {
        state.contextState = ctx.state;
      }
      state.contextState = ctx.state ?? 'suspended';
      // 注意：resume() 可能是异步的；只有成功兑现后才 applyMaster()。
      return true;
    } catch (e) {
      error = 'resume:' + String(e?.name ?? e?.message ?? '');
      state.error = error;
      // 同上：不覆盖已保存的偏好。
      enabled = false;
      state.enabled = false;
      return false;
    }
  }

  function setGameActive(nextActive) {
    if (disposed) return;
    const next = Boolean(nextActive);
    active = next;
    state.engine = {
      ...state.engine,
      active: next && enabled && Boolean(engine || context),
      gain: next ? state.engine.gain : 0,
    };
    applyMaster();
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
    // 静止（speed≈0）时无引擎声；随着速度线性起来；boost 略加厚不加响太多。
    const gain = !enabled || !activeNow
      ? 0
      : (safeSpeed <= 0.05 ? ENGINE_SILENT_GAIN : clamp(speedRatio * AUDIO_PARAMS.engine.cruiseGain + safeBoost * AUDIO_PARAMS.engine.boostGainBonus, 0, 0.2));
    if (state.engine.frequency !== frequency || state.engine.gain !== gain || state.engine.active !== (activeNow && enabled)) {
      state.engine = { active: Boolean(activeNow && enabled), frequency, gain };
    }
    if (!enabled || disposed) {
      if (engine) setParam(engine.gain.gain, 0, 0.02);
      return;
    }
    if (!context) return; // 没有用户手势前不创建节点
    const chain = ensureEngine();
    if (!chain) return;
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
      activeSplash += 1;
      lastSplashAt = t;
      source.onended = () => {
        activeSplash = Math.max(0, activeSplash - 1);
        safeCall(() => { try { source.disconnect(); filter.disconnect(); gain.disconnect(); } catch { /* ignore */ } });
      };
      source.start(t);
      source.stop(t + AUDIO_PARAMS.splash.duration + 0.02);
      state.activeSplash = activeSplash;
      return true;
    } catch (e) {
      error = 'splash:' + String(e?.name ?? e?.message ?? ''); console.warn('[audio] splash failed', e);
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

  function playChallengeSuccess() {
    if (state.challengeResultPlayed === 'success') return false;
    if (!canPlayResultCue()) return false;
    const ok = playChord(AUDIO_PARAMS.challengeSuccess, { allowInactive: true });
    if (ok) state.challengeResultPlayed = 'success';
    return ok;
  }

  function playChallengeFailure() {
    if (state.challengeResultPlayed === 'failure') return false;
    if (!canPlayResultCue()) return false;
    const ok = playChord(AUDIO_PARAMS.challengeFailure, { allowInactive: true });
    if (ok) state.challengeResultPlayed = 'failure';
    return ok;
  }

  function startRun() {
    playedSpecies.clear();
    state.herdPlayed = false;
    state.challengeResultPlayed = null;
  }

  function getState() {
    return {
      ...state,
      enabled,
      engine: { ...state.engine },
      masterGain: enabled && active ? MASTER_GAIN : (master ? 0 : 0),
      contextCreated: Boolean(context),
      contextState: context?.state ?? 'none',
      error,
      disposed,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    state.disposed = true;
    try { if (engine) { engine.oscillator.stop?.(); engine.gain.disconnect(); engine.filter.disconnect(); engine.oscillator.disconnect(); } } catch { /* ignore */ }
    engine = null;
    try { master?.disconnect?.(); } catch { /* ignore */ }
    master = null;
    try { context?.close?.(); } catch { /* ignore */ }
    context = null;
    noiseBuffer = null;
    active = false;
    state.contextState = 'closed';
  }

  // 首屏/默认静音：不建 context。只有手势才激活。
  return {
    setMuted,
    toggleMuted,
    isMuted: () => !enabled,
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
    dispose,
  };
}

export { AUDIO_STORAGE_KEY };
