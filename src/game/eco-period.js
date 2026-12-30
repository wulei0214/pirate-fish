import { ecologicalPeriodAt, ECOLOGICAL_PERIODS } from './eco-clock.js';

const RULES = Object.freeze({
  morning: Object.freeze({ activity: 1.25, alert: 1.2 }),
  day: Object.freeze({ activity: 1, alert: 1 }),
  dusk: Object.freeze({ activity: 1.25, alert: 1.2 }),
  night: Object.freeze({ activity: .5, alert: .75 }),
});

// 按当前游戏小时直接求值，边界前半小时插值；时段标签仍由生态钟决定。
export function periodRules(timeOfDay) {
  const period = ecologicalPeriodAt(timeOfDay);
  if (!period) return { periodId: null, activity: 1, alert: 1, blending: false };
  const remainder = timeOfDay % 24;
  const hour = remainder < 0 ? remainder + 24 : remainder;
  // 只在跨午夜时加 24，避免把边界前最后一个可表示的差值舍入为零。
  const difference = period.end - hour;
  const left = difference < 0 ? difference + 24 : difference;
  const blending = left > 0 && left <= .5;
  const current = RULES[period.id];
  if (!blending) return { periodId: period.id, ...current, blending };
  const next = RULES[ECOLOGICAL_PERIODS[(ECOLOGICAL_PERIODS.indexOf(period) + 1) % ECOLOGICAL_PERIODS.length].id];
  const t = 1 - left / .5;
  return {
    periodId: period.id,
    activity: current.activity + (next.activity - current.activity) * t,
    alert: current.alert + (next.alert - current.alert) * t,
    blending,
  };
}
