// ECO-INTEGRATION-01：生态事件编排，只协调调度器、鱼群临时锚点、海鸥覆盖与记录回调。
// 不依赖 Three.js、DOM 或存储；不实现第二套计时器，所有生命周期由 stepEco 输出驱动。
import {
  armEco,
  cancelEcoActive,
  createEcoScheduler,
  disarmEco,
  getEcoState,
  resetEco,
  stepEco,
} from './eco-events.js';
import { speciesForSchool } from './gameplay.js';

function findSchool(schools, targetSchoolId) {
  if (!Array.isArray(schools)) return null;
  for (const school of schools) {
    if (!school) continue;
    const id = school.schoolId ?? school.id;
    if (id !== targetSchoolId) continue;
    if (!Number.isFinite(school.x) || !Number.isFinite(school.z)) return null;
    const alert = school.alert ?? 0;
    const flee = school.flee ?? 0;
    if (!Number.isFinite(alert) || alert < 0 || !Number.isFinite(flee) || flee < 0) return null;
    return { schoolId: id, x: school.x, z: school.z };
  }
  return null;
}

function cleanEvent(event) {
  if (!event) return event;
  const copy = { ...event };
  if (event.anchor && typeof event.anchor === 'object') copy.anchor = { ...event.anchor };
  return copy;
}

export function createEcoRuntime({
  scheduler = createEcoScheduler(),
  fishSystem = null,
  ambientLife = null,
  allocateRecordId = null,
  onRecord = null,
  onEvent = null,
} = {}) {
  let lastSimulationTime = 0;
  let fallbackRecordId = 0;
  let activeRecord = null;
  let lastRecord = null;

  function reserveRecordId() {
    if (typeof allocateRecordId === 'function') {
      try {
        const id = allocateRecordId();
        return Number.isSafeInteger(id) && id > 0 ? id : null;
      } catch {
        return null;
      }
    }
    fallbackRecordId += 1;
    return fallbackRecordId;
  }

  function notify(event) {
    if (typeof onEvent !== 'function') return;
    try {
      onEvent(cleanEvent(event));
    } catch {
      // UI 通知失败不能反向破坏事件状态或记录写入。
    }
  }

  function emitRecord(meta, event) {
    if (!meta) return;
    const outcome = event.outcome;
    const record = {
      id: meta.recordId,
      eventId: meta.eventId,
      dayIndex: meta.dayIndex,
      minuteOfDay: meta.minuteOfDay,
      targetSchoolId: meta.targetSchoolId,
      speciesId: meta.speciesId,
      outcome,
      reason: outcome === 'cancelled' ? (event.reason ?? null) : null,
      witnessed: outcome === 'quiet',
    };
    activeRecord = null;
    if (!Number.isSafeInteger(record.id) || record.id < 1) return;
    lastRecord = record;
    if (typeof onRecord === 'function') {
      try {
        onRecord({ ...record });
      } catch {
        // 存储失败由调用方提示，不能中断事件清理。
      }
    }
  }

  function cleanupOverrides(targetSchoolId, outcome) {
    if (!Number.isInteger(targetSchoolId) || targetSchoolId < 1 || targetSchoolId > 5) return;
    try {
      fishSystem?.clearEventAnchor?.(targetSchoolId);
    } catch {
      // 清理失败不改变已确定的终态；后续鱼群 reset/新局仍会兜底。
    }
    if (outcome === 'unobserved') return;
    try {
      ambientLife?.clearGullEventOverride?.(targetSchoolId);
    } catch {
      // 海鸥清理是表现层清理；失败也不得伪造成功记录。
    }
  }

  function handleTerminal(event, simulationTime) {
    const meta = activeRecord;
    const targetSchoolId = meta?.targetSchoolId ?? event.targetSchoolId;
    cleanupOverrides(targetSchoolId, event.outcome);
    if (meta) emitRecord(meta, event);
    notify(event);
    return cleanEvent(event);
  }

  function failureEvents(startedEvent, reason, simulationTime) {
    const cancelled = cancelEcoActive(scheduler, reason);
    if (cancelled.length) return cancelled.map(event => handleTerminal(event, simulationTime));
    // 调度器不再持有活动槽时仍要清理本帧已准备的覆盖和半成品元数据。
    const fallback = { ...cleanEvent(startedEvent), type: 'cancelled', outcome: 'cancelled', reason };
    return [handleTerminal(fallback, simulationTime)];
  }

  function setupStarted(event, context, simulationTime) {
    activeRecord = {
      recordId: reserveRecordId(),
      eventId: event.eventId,
      dayIndex: Number.isSafeInteger(context?.clock?.dayIndex) ? context.clock.dayIndex : 0,
      minuteOfDay: Number.isFinite(context?.clock?.minuteOfDay) ? context.clock.minuteOfDay : 0,
      targetSchoolId: event.targetSchoolId,
      speciesId: speciesForSchool(event.targetSchoolId)?.id ?? null,
      startTime: Number.isFinite(simulationTime) ? simulationTime : null,
    };
    if (!Number.isFinite(simulationTime)) return 'integration-failure';
    const target = findSchool(context?.schools, event.targetSchoolId);
    if (!target) return 'target-missing';
    let fishSet = false;
    try {
      fishSet = fishSystem?.setEventAnchor?.(target.schoolId, { x: target.x, z: target.z }) === true;
    } catch {
      fishSet = false;
    }
    if (!fishSet) return 'integration-failure';
    let gullSet = false;
    try {
      gullSet = ambientLife?.setGullEventOverride?.({
        schoolId: target.schoolId,
        x: target.x,
        z: target.z,
        startTime: simulationTime,
      }) === true;
    } catch {
      gullSet = false;
    }
    if (!gullSet) return 'integration-failure';
    return null;
  }

  function handleEvents(events, context, simulationTime) {
    const handled = [];
    for (const event of events) {
      if (!event) continue;
      if (event.type === 'started') {
        const failure = setupStarted(event, context, simulationTime);
        if (failure === null) {
          handled.push(cleanEvent(event));
          notify(event);
        } else {
          handled.push(...failureEvents(event, failure, simulationTime));
        }
      } else if (event.type === 'resolved' || event.type === 'cancelled') {
        handled.push(handleTerminal(event, simulationTime));
      } else {
        handled.push(cleanEvent(event));
        notify(event);
      }
    }
    return handled;
  }

  function arm(clock) {
    const current = getEcoState(scheduler);
    if (current?.active) {
      // armEco 自身会以 rearmed 终止活动事件；先由运行时清理并留记录，避免半接入状态。
      const events = cancelEcoActive(scheduler, 'rearmed');
      handleEvents(events, null, lastSimulationTime);
    }
    return armEco(scheduler, clock);
  }

  function step(dt, context, simulationTime) {
    if (Number.isFinite(simulationTime)) lastSimulationTime = simulationTime;
    const simTime = Number.isFinite(simulationTime) ? simulationTime : lastSimulationTime;
    const active = getEcoState(scheduler)?.active;
    if (active && context?.mode === 'freeRoam'
      && !(context.herdPhase !== 'idle' && context.herdTargetSchoolId === active.targetSchoolId)
      && !findSchool(context?.schools, active.targetSchoolId)) {
      const cancelled = cancelEcoActive(scheduler, 'target-missing');
      return handleEvents(cancelled, context, simTime);
    }
    const events = stepEco(scheduler, dt, context);
    return handleEvents(events, context, simTime);
  }

  function cancel(reason = 'cancelled') {
    const events = cancelEcoActive(scheduler, reason);
    return handleEvents(events, null, lastSimulationTime);
  }

  function disarm(reason = 'disarmed') {
    const events = disarmEco(scheduler, reason);
    return handleEvents(events, null, lastSimulationTime);
  }

  function reset(simulationTime = 0) {
    const events = [];
    if (getEcoState(scheduler)?.active) {
      const cancelled = cancelEcoActive(scheduler, 'reset');
      events.push(...handleEvents(cancelled, null, Number.isFinite(simulationTime) ? simulationTime : lastSimulationTime));
    }
    try {
      const anchor = fishSystem?.getEventAnchor?.();
      if (anchor && Number.isInteger(anchor.schoolId)) fishSystem?.clearEventAnchor?.(anchor.schoolId);
    } catch {
      // 新局的 fishSystem.reset() 还会再次清理临时锚点。
    }
    try {
      ambientLife?.resetGullEventOverride?.(Number.isFinite(simulationTime) ? simulationTime : lastSimulationTime);
    } catch {
      // 海鸥复位失败不回滚调度器新局状态。
    }
    resetEco(scheduler);
    activeRecord = null;
    lastRecord = null;
    if (Number.isFinite(simulationTime)) lastSimulationTime = simulationTime;
    return events;
  }

  function getState() {
    const state = getEcoState(scheduler);
    return {
      armed: Boolean(state?.armed),
      status: state?.status ?? 'disarmed',
      nextAnchor: state?.nextAnchor ? { ...state.nextAnchor } : null,
      active: state?.active
        ? { ...state.active, anchor: { ...state.active.anchor }, recordId: activeRecord?.recordId ?? null, startTime: activeRecord?.startTime ?? null }
        : null,
      lastEvent: cleanEvent(state?.lastEvent) ?? null,
      lastRecord: lastRecord ? { ...lastRecord } : null,
      pendingRecordId: activeRecord?.recordId ?? null,
    };
  }

  return { arm, step, cancel, disarm, reset, getState };
}
