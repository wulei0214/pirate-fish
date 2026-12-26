// PIRATE-FISH-R6-B：观察中断即时提示的纯函数检测器。
// 只读取 stepObservation 调用前后的观察状态并区分"发现"与"中断"，不改观察规则、阈值或进度衰减。

export const OBSERVATION_INTERRUPTED_MESSAGE =
  '观察中断：鱼群受惊或距离过远，进度正在回落。请降低船速并保持安静。';

export const OBSERVATION_INTERRUPTED_REASON = Object.freeze({
  SCATTERED_OR_INVALID: 'scattered-or-invalid',
  TARGET_CHANGED: 'target-changed',
});

export function observationSnapshot(state) {
  const targetSchoolId = state?.targetSchoolId ?? null;
  const targetSpeciesId = state?.targetSpeciesId ?? null;
  const raw = targetSchoolId == null ? 0 : state?.progress?.[targetSchoolId];
  const progress = Number.isFinite(raw) ? Math.max(0, raw) : 0;
  return { targetSchoolId, targetSpeciesId, progress };
}

export function createObservationMonitor() {
  let announced = false;

  // before/after: observationSnapshot(...) 的结果；options.discovered: 本帧是否有真实发现事件。
  // 返回 null 或 { reason, progress, message }；同一次中断只返回一次。
  function check(before, after, { discovered = false, reason = null } = {}) {
    if (discovered) {
      // 真实发现：stepObservation 会把 targetSchoolId 清空，这不是中断。
      announced = false;
      return null;
    }
    const hadProgress = before && before.targetSchoolId != null && before.progress > 0.02;
    if (!hadProgress) {
      // 没有在观察：若之后重新开始观察，重置一次性标记。
      if (after && after.targetSchoolId != null) announced = false;
      return null;
    }
    const targetLost = after.targetSchoolId == null;
    const targetChanged = after.targetSchoolId != null && after.targetSchoolId !== before.targetSchoolId;
    const decaying = typeof after.progress === 'number' && after.progress < before.progress - 1e-9;
    if (!targetLost && !targetChanged) {
      // 观察正常继续（含被中断后重新稳定在某个目标上）：为下一次独立中断重新武装提示。
      announced = false;
      return null;
    }
    if (after.targetSchoolId == null && !decaying && after.progress > 0.02) return null;
    if (announced) return null;
    announced = true;
    // 中断时的进度：目标丢失（惊散/超速/离开范围）用 before 的进度（此时进度开始按 2 倍回落），
    // 目标切换则用新目标的进度。
    const interruptedProgress = targetChanged ? after.progress : Math.max(0, before.progress);
    return {
      reason: targetChanged ? OBSERVATION_INTERRUPTED_REASON.TARGET_CHANGED : OBSERVATION_INTERRUPTED_REASON.SCATTERED_OR_INVALID,
      progress: interruptedProgress,
      message: OBSERVATION_INTERRUPTED_MESSAGE,
      ...(reason ? { cause: reason } : {}),
    };
  }

  function reset() {
    announced = false;
  }

  return {
    check,
    reset,
    isAnnounced: () => announced,
  };
}
