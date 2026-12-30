import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createEcoScheduler, armEco, cancelEcoActive, disarmEco, resetEco, stepEco, getEcoState } from '../src/game/eco-events.js';

const clock = (minuteOfDay, dayIndex = 0) => ({ dayIndex, minuteOfDay });
const school = (schoolId = 1, x = 20, z = 0, extra = {}) => ({ schoolId, x, z, alert: 0, flee: 0, ...extra });
const context = (time = clock(660), extra = {}) => ({
  clock: time, mode: 'freeRoam', herdPhase: 'idle', herdTargetSchoolId: 0,
  boat: { x: 0, z: 0, speed: 0 }, schools: [school()], observedSchoolId: null, ...extra,
});
function armed(minute = 570) {
  const scheduler = createEcoScheduler();
  assert.equal(armEco(scheduler, clock(minute)), true);
  return scheduler;
}
function active(extra = {}) {
  const scheduler = armed();
  assert.equal(stepEco(scheduler, 1 / 60, context(clock(660), extra))[0].type, 'started');
  return scheduler;
}

test('新建为disarmed，未启用时不调度', () => {
  const scheduler = createEcoScheduler();
  assert.equal(getEcoState(scheduler).status, 'disarmed');
  assert.deepEqual(stepEco(scheduler, 1, context()), []);
  assert.equal(getEcoState(scheduler).active, null);
});

test('09:30启用后等待11:00，不使用相对首次延迟', () => {
  const scheduler = armed();
  assert.deepEqual(getEcoState(scheduler).nextAnchor, clock(660));
  assert.deepEqual(stepEco(scheduler, 25, context(clock(645))), []);
  assert.equal(getEcoState(scheduler).status, 'waiting');
});

for (const [before, at] of [[419, 420], [570, 660], [660 - 1 / 60, 660], [1049, 1050]]) {
  test(`固定边界 ${before}→${at} 分触发`, () => {
    const scheduler = armed(before);
    const [event] = stepEco(scheduler, 1 / 30, context(clock(at)));
    assert.equal(event.type, 'started');
    assert.equal(event.eventId, 'feeding-frenzy');
    assert.equal(event.targetSchoolId, 1);
    assert.deepEqual(event.anchor, clock(at));
    assert.equal(event.phase, 'gathering');
    assert.equal(getEcoState(scheduler).active.elapsed, 0, '触发步不把跨锚点前的dt计入新事件');
  });
}

test('启用时已到达锚点属于错过，11:00→11:00:01不补触发', () => {
  const scheduler = armed(660);
  assert.deepEqual(getEcoState(scheduler).nextAnchor, clock(1050));
  assert.deepEqual(stepEco(scheduler, 1, context(clock(660 + 1 / 60))), []);
});

test('11:20重新启用只等17:30，07:00和11:00均不补播', () => {
  const scheduler = armed(680);
  assert.deepEqual(getEcoState(scheduler).nextAnchor, clock(1050));
  assert.deepEqual(stepEco(scheduler, 1, context(clock(700))), []);
});

test('同日同锚点只触发一次，终态不会重复输出', () => {
  const scheduler = active();
  assert.equal(stepEco(scheduler, 1, context(clock(660), { observedSchoolId: 1 }))[0].outcome, 'quiet');
  assert.deepEqual(stepEco(scheduler, 1, context(clock(660))), []);
  assert.equal(getEcoState(scheduler).status, 'waiting');
  assert.equal(getEcoState(scheduler).active, null);
});

test('同日可按三个锚点各发生一场，无额外120秒冷却', () => {
  const scheduler = armed(419);
  for (const minute of [420, 660, 1050]) {
    const [start] = stepEco(scheduler, 1, context(clock(minute)));
    assert.equal(start.type, 'started');
    assert.deepEqual(start.anchor, clock(minute));
    assert.equal(stepEco(scheduler, 1, context(clock(minute), { observedSchoolId: 1 }))[0].outcome, 'quiet');
  }
  assert.deepEqual(getEcoState(scheduler).nextAnchor, clock(420, 1));
});

test('23:59→次日00:00无事件，次日06:59→07:00正常触发', () => {
  const scheduler = armed(1439);
  assert.deepEqual(stepEco(scheduler, 1, context(clock(0, 1))), []);
  assert.deepEqual(stepEco(scheduler, 1, context(clock(419, 1))), []);
  assert.deepEqual(stepEco(scheduler, 1, context(clock(420, 1)))[0].anchor, clock(420, 1));
});

test('一次跨过多个锚点全部跳过，后续不排队重试', () => {
  const scheduler = armed(419);
  const [skip] = stepEco(scheduler, 1, context(clock(1100)));
  assert.equal(skip.type, 'skipped');
  assert.equal(skip.reason, 'clock-jump');
  assert.equal(skip.count, 3);
  assert.equal(getEcoState(scheduler).active, null);
  assert.deepEqual(stepEco(scheduler, 1, context(clock(1101))), []);
  assert.deepEqual(getEcoState(scheduler).nextAnchor, clock(420, 1));
});

test('极大的跨日跳跃只返回压缩跳过记录，不构建逐日队列', () => {
  const scheduler = armed(0);
  const events = stepEco(scheduler, 1, context(clock(0, 1000000)));
  assert.equal(events.length, 1);
  assert.equal(events[0].count, 3000000);
  assert.equal(getEcoState(scheduler).active, null);
});

test('浮点边界误差不漏锚点或重复触发', () => {
  const scheduler = armed(659.99);
  assert.equal(stepEco(scheduler, 1 / 60, context(clock(660 - 1e-10)))[0].type, 'started');
  assert.deepEqual(stepEco(scheduler, 1 / 60, context(clock(660 + 1e-10))), []);
  assert.deepEqual(getEcoState(scheduler).active.anchor, clock(660));
  const exact = armed(660 - 1e-10);
  assert.deepEqual(getEcoState(exact).nextAnchor, clock(1050), 'arm边界应用同一容差');
});

for (const mode of ['challenge', 'trail', 'menu', 'result']) {
  test(`${mode}错过启动锚点且不在返回自由巡航时补播`, () => {
    const scheduler = armed();
    const [skip] = stepEco(scheduler, 1, context(clock(660), { mode }));
    assert.equal(skip.type, 'skipped');
    assert.equal(skip.reason, 'mode');
    assert.deepEqual(stepEco(scheduler, 1, context(clock(661))), []);
  });
}

test('paused完整冻结状态，不推进、取消或接受观察', () => {
  const scheduler = active();
  stepEco(scheduler, 10, context());
  const before = getEcoState(scheduler);
  assert.deepEqual(stepEco(scheduler, 999, context(clock(1050), { mode: 'paused', observedSchoolId: 1 })), []);
  assert.deepEqual(getEcoState(scheduler), before);
  stepEco(scheduler, 1, context(clock(661)));
  assert.equal(getEcoState(scheduler).active.elapsed, 11);
});

test('赶鱼忙碌时消耗锚点，不在idle后补播', () => {
  const scheduler = armed();
  assert.equal(stepEco(scheduler, 1, context(clock(660), { herdPhase: 'active' }))[0].reason, 'herd-busy');
  assert.deepEqual(stepEco(scheduler, 1, context(clock(661))), []);
});

test('永久排除0号群，且只接受整数1到5的schoolId', () => {
  const scheduler = armed();
  const [start] = stepEco(scheduler, 1, context(clock(660), { schools: [school(0, 15), school(6, 16), school(1.5, 17), school('1', 18), school(3, 40)] }));
  assert.equal(start.targetSchoolId, 3);
});

test('目标距离含15和45边界，排除范围外与非法坐标', () => {
  for (const distance of [15, 45]) {
    const scheduler = armed();
    const [event] = stepEco(scheduler, 1, context(clock(660), { schools: [school(1, distance)] }));
    assert.equal(event.type, 'started');
  }
  for (const x of [14.999, 45.001, NaN, Infinity, '20']) {
    const scheduler = armed();
    assert.equal(stepEco(scheduler, 1, context(clock(660), { schools: [school(1, x)] }))[0].reason, 'no-target');
  }
});

test('选择最近鱼群而非列表首项，平面距离同时使用x和z', () => {
  const scheduler = armed();
  const [event] = stepEco(scheduler, 1, context(clock(660), { schools: [school(1, 30, 0), school(2, 12, 16), school(3, 25, 0)] }));
  assert.equal(event.targetSchoolId, 2);
});

test('等距按较小schoolId稳定决胜，不受输入顺序影响', () => {
  for (const schools of [[school(5, 20), school(2, 0, 20)], [school(2, 0, 20), school(5, 20)]]) {
    const scheduler = armed();
    assert.equal(stepEco(scheduler, 1, context(clock(660), { schools }))[0].targetSchoolId, 2);
  }
});

test('alert/flee或非法状态字段的鱼群不作候选', () => {
  const scheduler = armed();
  const schools = [school(1, 15, 0, { alert: 1 }), school(2, 16, 0, { flee: 1 }), school(3, 17, 0, { alert: NaN }), school(4, 18, 0, { flee: -1 }), school(5, 25)];
  assert.equal(stepEco(scheduler, 1, context(clock(660), { schools }))[0].targetSchoolId, 5);
});

test('无可用群输出no-target，只消耗一次，不产生成功', () => {
  const scheduler = armed();
  assert.equal(stepEco(scheduler, 1, context(clock(660), { schools: [] }))[0].reason, 'no-target');
  assert.deepEqual(stepEco(scheduler, 1, context(clock(660.1))), []);
  assert.equal(getEcoState(scheduler).active, null);
});

test('阶段严格采用0/12/33/45秒边界', () => {
  const scheduler = active();
  for (const [dt, elapsed, phase] of [[11, 11, 'gathering'], [1, 12, 'feeding'], [20, 32, 'feeding'], [1, 33, 'dispersal'], [11, 44, 'dispersal']]) {
    assert.deepEqual(stepEco(scheduler, dt, context()), []);
    assert.equal(getEcoState(scheduler).active.elapsed, elapsed);
    assert.equal(getEcoState(scheduler).active.phase, phase);
  }
  const [end] = stepEco(scheduler, 1, context());
  assert.equal(end.type, 'resolved');
  assert.equal(end.outcome, 'unobserved');
  assert.equal(end.elapsed, 45);
  assert.equal(getEcoState(scheduler).active, null);
});

test('正确目标完整观察后立即quiet，不自行重复计2.5秒', () => {
  const scheduler = active();
  const [end] = stepEco(scheduler, 0, context(clock(660), { observedSchoolId: 1 }));
  assert.equal(end.outcome, 'quiet');
  assert.equal(end.elapsed, 0);
  assert.equal(getEcoState(scheduler).lastEvent.outcome, 'quiet');
});

test('开始同帧的目标观察完成信号不会丢失，输出started和quiet', () => {
  const scheduler = armed();
  const events = stepEco(scheduler, 1 / 60, context(clock(660), { observedSchoolId: 1 }));
  assert.deepEqual(events.map(event => event.type), ['started', 'resolved']);
  assert.equal(events[1].outcome, 'quiet');
  assert.equal(events[1].elapsed, 0);
  assert.equal(getEcoState(scheduler).active, null);
});

test('观察其他鱼群不能结束当前事件，船速本身不决定惊散', () => {
  const scheduler = active();
  assert.deepEqual(stepEco(scheduler, 1, context(clock(660), { observedSchoolId: 2, boat: { x: 0, z: 0, speed: 100 } })), []);
  assert.equal(getEcoState(scheduler).active.elapsed, 1);
});

for (const field of ['alert', 'flee']) {
  test(`活动目标${field}立即disrupted，优先于同帧观察成功`, () => {
    const scheduler = active();
    const [end] = stepEco(scheduler, 1, context(clock(660), { observedSchoolId: 1, schools: [school(1, 20, 0, { [field]: 1 })] }));
    assert.equal(end.outcome, 'disrupted');
    assert.equal(getEcoState(scheduler).active, null);
  });
}

test('45秒后不接受迟到的观察完成，事件计时不依赖游戏时钟增量', () => {
  const scheduler = active();
  stepEco(scheduler, 44, context());
  const [end] = stepEco(scheduler, 2, context(clock(660), { observedSchoolId: 1 }));
  assert.equal(end.outcome, 'unobserved');
  assert.equal(end.elapsed, 45);
});

test('disarm取消活动事件且幂等，终态与disrupted明确区分', () => {
  const scheduler = active();
  const [end] = disarmEco(scheduler);
  assert.equal(end.type, 'cancelled');
  assert.equal(end.outcome, 'cancelled');
  assert.equal(end.reason, 'disarmed');
  assert.equal(getEcoState(scheduler).status, 'disarmed');
  assert.deepEqual(disarmEco(scheduler), []);
  assert.deepEqual(stepEco(scheduler, 1, context(clock(1050))), []);
});

for (const mode of ['challenge', 'trail', 'menu', 'result']) {
  test(`活动事件进入${mode}时取消且不产生quiet`, () => {
    const scheduler = active();
    const events = stepEco(scheduler, 1, context(clock(661), { mode, observedSchoolId: 1 }));
    assert.equal(events[0].type, 'cancelled');
    assert.equal(events[0].reason, 'mode');
    assert.equal(events.some(e => e.outcome === 'quiet'), false);
    assert.equal(getEcoState(scheduler).active, null);
  });
}

test('活动目标被赶鱼占用时取消；非目标赶鱼不误取消', () => {
  const scheduler = active();
  assert.deepEqual(stepEco(scheduler, 1, context(clock(660), { herdPhase: 'active', herdTargetSchoolId: 0 })), []);
  const [end] = stepEco(scheduler, 1, context(clock(660), { herdPhase: 'active', herdTargetSchoolId: 1, observedSchoolId: 1 }));
  assert.equal(end.type, 'cancelled');
  assert.equal(end.reason, 'herd-conflict');
});

test('活动期间跨越其他锚点只消耗该场，不重叠，结束后不补播', () => {
  const scheduler = active();
  const events = stepEco(scheduler, 1, context(clock(1050)));
  assert.equal(events[0].type, 'skipped');
  assert.equal(events[0].reason, 'active-event');
  assert.deepEqual(getEcoState(scheduler).active.anchor, clock(660));
  stepEco(scheduler, 1, context(clock(1050), { observedSchoolId: 1 }));
  assert.deepEqual(stepEco(scheduler, 1, context(clock(1051))), []);
});

test('reset清理活动状态和日程，新局允许从第0日重新启用', () => {
  const scheduler = active();
  assert.equal(resetEco(scheduler), true);
  assert.deepEqual(getEcoState(scheduler), getEcoState(createEcoScheduler()));
  armEco(scheduler, clock(570));
  assert.equal(stepEco(scheduler, 1, context())[0].type, 'started');
});

test('重新arm清理活动事件但不允许同局时钟倒退重播', () => {
  const scheduler = active();
  assert.equal(armEco(scheduler, clock(680)), true);
  assert.equal(getEcoState(scheduler).active, null);
  assert.deepEqual(getEcoState(scheduler).nextAnchor, clock(1050));
  assert.equal(armEco(scheduler, clock(570)), false);
  assert.deepEqual(getEcoState(scheduler).nextAnchor, clock(1050));
});

test('非法dt不累加、不倒退或NaN传播，但仍允许安全取消', () => {
  const scheduler = active();
  for (const dt of [undefined, null, NaN, Infinity, -Infinity, -1, '1', 0]) {
    stepEco(scheduler, dt, context());
    assert.equal(getEcoState(scheduler).active.elapsed, 0);
  }
  assert.equal(stepEco(scheduler, NaN, context(clock(661), { mode: 'menu' }))[0].outcome, 'cancelled');
});

test('非法/缺失/倒退时钟不污染已有日程，合法时钟可继续', () => {
  const scheduler = armed();
  const before = getEcoState(scheduler);
  for (const time of [null, {}, clock(NaN), clock(Infinity), clock(-1), clock(1440), clock(660, -1), clock(660, 0.5), clock(660, Number.MAX_VALUE), clock(569)]) {
    assert.deepEqual(stepEco(scheduler, 1, context(time)), []);
    assert.deepEqual(getEcoState(scheduler), before);
    assert.equal(armEco(scheduler, time), false);
  }
  assert.equal(stepEco(scheduler, 1, context())[0].type, 'started');
});

test('非法船位或鱼群输入安全跳过且不污染状态', () => {
  for (const extra of [{ boat: null }, { boat: { x: NaN, z: 0 } }, { boat: { x: 0, z: Infinity } }, { schools: null }, { schools: [null, {}, school(1, 20, NaN)] }]) {
    const scheduler = armed();
    assert.equal(stepEco(scheduler, 1, context(clock(660), extra))[0].reason, 'no-target');
    assert.equal(getEcoState(scheduler).active, null);
    assert.ok(!JSON.stringify(getEcoState(scheduler)).includes('NaN'));
  }
  assert.deepEqual(stepEco(armed(), 1, null), []);
});

test('不修改冻结的输入，输出快照与事件均不可反向修改调度器', () => {
  const scheduler = armed();
  const input = context();
  Object.freeze(input.clock); Object.freeze(input.boat); input.schools.forEach(Object.freeze); Object.freeze(input.schools); Object.freeze(input);
  const [event] = stepEco(scheduler, 1, input);
  event.anchor.minuteOfDay = 0;
  const state = getEcoState(scheduler);
  state.active.anchor.minuteOfDay = 1;
  state.nextAnchor.minuteOfDay = 2;
  assert.deepEqual(getEcoState(scheduler).active.anchor, clock(660));
  assert.deepEqual(getEcoState(scheduler).nextAnchor, clock(1050));
});

test('相同输入序列得到完全一致的状态与事件', () => {
  function run() {
    const scheduler = armed(419);
    const events = [];
    for (const [minute, dt, extra] of [[420, 1, {}], [421, 12, {}], [422, 1, { observedSchoolId: 1 }], [660, 1, { herdPhase: 'active' }], [1050, 1, {}], [1051, 45, {}]]) events.push(...stepEco(scheduler, dt, context(clock(minute), extra)));
    return { events, state: getEcoState(scheduler) };
  }
  assert.deepEqual(run(), run());
});

test('30Hz/60Hz同一游戏时钟速度下锚点相同、45模拟秒结局与累计时间一致', () => {
  function run(fps) {
    const scheduler = armed();
    const dt = 1 / fps;
    const events = [];
    for (let frame = 1; frame <= 80 * fps; frame++) {
      events.push(...stepEco(scheduler, dt, context(clock(570 + (frame / fps) * 3))));
    }
    return { start: events.find(e => e.type === 'started'), end: events.find(e => e.type === 'resolved') };
  }
  const a = run(30), b = run(60);
  assert.deepEqual(a.start.anchor, clock(660));
  assert.deepEqual(a.start.anchor, b.start.anchor);
  assert.equal(a.end.outcome, 'unobserved');
  assert.equal(a.end.outcome, b.end.outcome);
  assert.ok(Math.abs(a.end.elapsed - b.end.elapsed) <= 1 / 60);
  assert.ok(Math.abs(a.end.elapsed - 45) <= 1 / 60);
});

test('昼夜时钟1倍和8倍只改变调度，不缩短45秒事件生命周期', () => {
  for (const speed of [1, 8]) {
    const scheduler = active();
    let end = null;
    for (let frame = 1; frame <= 45 * 60; frame++) {
      const absolute = 660 + frame / 60 * 3 * speed;
      const events = stepEco(scheduler, 1 / 60, context(clock(absolute % 1440, Math.floor(absolute / 1440))));
      const resolved = events.find(event => event.type === 'resolved');
      if (frame < 45 * 60) assert.equal(resolved, undefined);
      else end = resolved;
    }
    assert.equal(end.outcome, 'unobserved');
    assert.equal(end.elapsed, 45);
  }
});

test('waiting暂停时不消费锚点，正常恢复原时钟后可跨越触发', () => {
  const scheduler = armed(659);
  const before = getEcoState(scheduler);
  assert.deepEqual(stepEco(scheduler, 10, context(clock(660), { mode: 'paused' })), []);
  assert.deepEqual(getEcoState(scheduler), before);
  assert.equal(stepEco(scheduler, 1 / 60, context(clock(660)))[0].type, 'started');
});

test('输入缺失时不从活动状态产生伪成功，仍可由有效dt自然超时', () => {
  const scheduler = active();
  const before = getEcoState(scheduler);
  assert.deepEqual(stepEco(scheduler, 1, undefined), []);
  assert.deepEqual(stepEco(scheduler, 1, context(clock(660), { mode: 'unknown' })), []);
  assert.deepEqual(getEcoState(scheduler), before);
  assert.equal(stepEco(scheduler, 45, context(clock(660), { schools: null, observedSchoolId: 1 }))[0].outcome, 'unobserved');
});

test('模式离开必须清理活动事件，即使该帧时钟缺失也不能滞留', () => {
  const scheduler = active();
  const [end] = stepEco(scheduler, 0, context(null, { mode: 'menu', observedSchoolId: 1 }));
  assert.equal(end.type, 'cancelled');
  assert.equal(end.reason, 'mode');
  assert.equal(getEcoState(scheduler).active, null);
});

test('活动目标占用取消不依赖缺失时钟，保留日程高水位', () => {
  const scheduler = active();
  const next = getEcoState(scheduler).nextAnchor;
  const [end] = stepEco(scheduler, 1, context(null, { herdPhase: 'active', herdTargetSchoolId: 1 }));
  assert.equal(end.reason, 'herd-conflict');
  assert.deepEqual(getEcoState(scheduler).nextAnchor, next);
});

test('大游戏日仍保留分钟小数精度，不因绝对分钟舍入漏掉锚点', () => {
  const scheduler = createEcoScheduler();
  assert.equal(armEco(scheduler, clock(659.999, 1e12)), true);
  assert.deepEqual(getEcoState(scheduler).nextAnchor, clock(660, 1e12));
  const [event] = stepEco(scheduler, 1 / 60, context(clock(660, 1e12)));
  assert.equal(event.type, 'started');
  assert.deepEqual(event.anchor, clock(660, 1e12));
});

test('模块无运行时导入、浏览器、系统时钟、计时器和随机依赖', () => {
  const source = readFileSync(new URL('../src/game/eco-events.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\bimport\s|\b(?:window|document|localStorage)\b|Date\.now|performance\.now|\b(?:setTimeout|setInterval)\s*\(|Math\.random/);
});

test('cancelEcoActive只取消活动事件，保持armed与日程高水位，重复调用安全', () => {
  const scheduler = armed();
  assert.equal(armEco(scheduler, clock(570)), true);
  const [started] = stepEco(scheduler, 1 / 60, context(clock(660)));
  assert.equal(started.type, 'started');
  const nextBefore = getEcoState(scheduler).nextAnchor;
  const [end] = cancelEcoActive(scheduler, 'integration-failure');
  assert.equal(end.type, 'cancelled');
  assert.equal(end.outcome, 'cancelled');
  assert.equal(end.reason, 'integration-failure');
  assert.equal(end.targetSchoolId, 1);
  assert.equal(getEcoState(scheduler).active, null);
  assert.equal(getEcoState(scheduler).status, 'waiting');
  assert.equal(getEcoState(scheduler).armed, true);
  assert.deepEqual(getEcoState(scheduler).nextAnchor, nextBefore);
  assert.deepEqual(cancelEcoActive(scheduler, 'again'), []);
  assert.equal(getEcoState(scheduler).active, null);
});

test('disarmEco可传入明确reason且默认disarmed保持兼容', () => {
  const scheduler = active();
  const [end] = disarmEco(scheduler, 'menu');
  assert.equal(end.type, 'cancelled');
  assert.equal(end.reason, 'menu');
  assert.equal(getEcoState(scheduler).status, 'disarmed');
  const second = active();
  const [defaultEnd] = disarmEco(second);
  assert.equal(defaultEnd.reason, 'disarmed');
});
