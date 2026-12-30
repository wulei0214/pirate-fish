import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG, PARAMETERS, validateConfig } from '../src/career/config.js';
import { createCareer, dispatch } from '../src/career/simulation.js';

const run = (state, command) => {
  const result = dispatch(state, command);
  assert.equal(result.ok, true, JSON.stringify({ command, result }));
  return result;
};
const step = (state, hours, duty = 'watch') => {
  for (let i = 0; i < hours && state.phase === 'sailing'; i++) run(state, { type: 'tick', duty });
};

test('数值登记和键集合一一对应，无效数值拒绝载入', () => {
  assert.deepEqual(Object.keys(CONFIG).sort(), PARAMETERS.map(row => row.id).sort());
  assert.equal(validateConfig(CONFIG), true);
  assert.throws(() => validateConfig({ ...CONFIG, fuel: -1 }));
  assert.throws(() => validateConfig({ ...CONFIG, unregistered: 1 }));
  const { rates, ...missing } = CONFIG;
  assert.throws(() => validateConfig(missing));
});

test('锚定出港扣款与结算幂等，固定种子可重放', () => {
  function voyage() {
    const state = createCareer({ seed: 456 });
    assert.equal(state.crew.length, 10);
    const opening = state.wallet;
    run(state, { type: 'depart' });
    assert.ok(state.wallet < opening);
    run(state, { type: 'begin', gear: 'rod' });
    step(state, 3, 'work');
    run(state, { type: 'work', action: 'reel', quality: 1 });
    run(state, { type: 'dock' });
    const id = state.trip.id;
    const { receipt } = run(state, { type: 'settle', id, repair: true });
    assert.equal(receipt.caught, 1);
    assert.equal(state.wallet, opening + receipt.net);
    assert.deepEqual(run(state, { type: 'settle', id }).receipt, receipt);
    assert.equal(state.wallet, opening + receipt.net);
    return state;
  }
  assert.deepEqual(voyage(), voyage());
});

test('舱容约束、蟹笼浸泡、坏天气预报和低油救援生效', () => {
  const state = createCareer({ seed: 4 });
  run(state, { type: 'depart', stocks: { fuel: 1 } });
  assert.ok(state.trip.forecast.hour > state.clock);
  run(state, { type: 'begin', gear: 'pot' });
  assert.equal(dispatch(state, { type: 'work', action: 'haul' }).ok, false);
  run(state, { type: 'cancel' });
  run(state, { type: 'sail', to: 'ocean', mode: 'engine' });
  step(state, 20);
  assert.equal(state.phase, 'arrived');
  assert.equal(state.trip.lossReason, 'fuel');
  const { receipt } = run(state, { type: 'settle', id: state.trip.id });
  assert.ok(receipt.net < 0);
  assert.ok(receipt.expenses.rescue > 0);
});

test('进港冻结时间，拒绝恶意数值，坏天气能影响六状态', () => {
  const state = createCareer({ seed: 17 });
  assert.equal(dispatch(state, { type: 'depart', stocks: { fuel: -1 } }).ok, false);
  run(state, { type: 'depart' });
  step(state, 20, 'work');
  assert.ok(state.trip.warnings.length > 0);
  assert.ok(state.crew.some(person => person.wet > 0 && person.fatigue > 0));
  if (state.phase === 'sailing') run(state, { type: 'dock' });
  const clock = state.clock;
  assert.equal(dispatch(state, { type: 'tick' }).ok, false);
  assert.equal(state.clock, clock);
});

test('跨区后不能在另一海区起原地浸泡的蟹笼', () => {
  const state = createCareer({ seed: 4 });
  run(state, { type: 'depart', stocks: { fuel: 120 } });
  run(state, { type: 'begin', gear: 'pot' });
  run(state, { type: 'sail', to: 'ocean', mode: 'engine' });
  while (state.trip.transit && state.phase === 'sailing') step(state, 1);
  assert.equal(state.trip.region, 'ocean');
  assert.equal(state.trip.gear.stage, 'ready');
  assert.deepEqual(dispatch(state, { type: 'work', action: 'haul' }), { ok: false, reason: 'wrong-ground' });
});

test('救援回到出发港，记录损失且允许正常结算', () => {
  const state = createCareer({ seed: 4 });
  run(state, { type: 'depart', stocks: { fuel: 115 } });
  run(state, { type: 'sail', to: 'ocean', mode: 'engine' });
  while (state.trip.transit && state.phase === 'sailing') step(state, 1);
  assert.equal(state.trip.region, 'ocean');
  step(state, CONFIG.maxHours, 'rest');
  const { receipt } = run(state, { type: 'settle', id: state.trip.id });
  assert.equal(receipt.port, 'home');
  assert.ok(receipt.lossReason);
  assert.equal(state.port, 'home');
});

test('休息航行减轻船员疲劳，也会少走一段路', () => {
  const voyage = duty => {
    const state = createCareer({ seed: 4 });
    run(state, { type: 'depart' });
    run(state, { type: 'sail', to: 'ocean', mode: 'engine' });
    step(state, 4, duty);
    return state;
  };
  const resting = voyage('rest');
  const watching = voyage('watch');
  assert.ok(resting.trip.distance < watching.trip.distance);
  assert.ok(Math.max(...resting.crew.map(p => p.fatigue)) < Math.max(...watching.crew.map(p => p.fatigue)));
});

test('围网容量有限，重复收网与空航次无法新增收入', () => {
  const state = createCareer({ seed: 456, config: { ...CONFIG, holdKg: 40, noWorkWave: 5 } });
  run(state, { type: 'depart', stocks: { fuel: 120 } });
  run(state, { type: 'sail', to: 'ocean', mode: 'engine' });
  while (state.trip.transit) step(state, 1);
  for (let i = 0; i < 2; i++) {
    run(state, { type: 'begin', gear: 'seine', ground: 'shoal' });
    run(state, { type: 'work', action: 'circle' });
    step(state, CONFIG.seineHours, 'work');
    run(state, { type: 'work', action: 'close' });
    run(state, { type: 'work', action: 'haul', quality: .65 });
    assert.equal(dispatch(state, { type: 'work', action: 'haul' }).ok, false);
  }
  assert.equal(state.trip.catch.reduce((sum, fish) => sum + fish.kg, 0), 40);
  assert.equal(dispatch(state, { type: 'begin', gear: 'seine' }).reason, 'capacity');
  run(state, { type: 'dock' });
  run(state, { type: 'settle', id: state.trip.id });
  const wallet = state.wallet;
  run(state, { type: 'depart' });
  step(state, 1);
  run(state, { type: 'dock' });
  const { receipt } = run(state, { type: 'settle', id: state.trip.id });
  assert.equal(receipt.revenue, 0);
  assert.ok(state.wallet < wallet);
});

test('回港再出航仍沿用同一预报，零时长不能结算，近港禁止围网', () => {
  const state = createCareer({ seed: 101 });
  run(state, { type: 'depart' });
  const start = state.clock;
  const forecast = { ...state.trip.forecast };
  assert.equal(dispatch(state, { type: 'dock' }).ok, false);
  assert.equal(dispatch(state, { type: 'begin', gear: 'seine' }).reason, 'gear-restricted');
  step(state, 1);
  run(state, { type: 'dock' });
  run(state, { type: 'settle', id: state.trip.id });
  assert.ok(state.clock > start + 1);
  run(state, { type: 'depart' });
  assert.deepEqual(state.trip.forecast, forecast);
  step(state, forecast.hour - state.clock);
  assert.equal(state.trip.weather, forecast.weather);
});

test('船况救援后仍可通过收费港内维修继续出航', () => {
  const state = createCareer({ seed: 17, config: { ...CONFIG, equipWear: 3 } });
  run(state, { type: 'depart', stocks: { fuel: 150, food: 80, water: 125 } });
  run(state, { type: 'sail', to: 'ocean', mode: 'sail' });
  step(state, CONFIG.maxHours, 'rest');
  assert.equal(state.trip.lossReason, 'hull');
  run(state, { type: 'settle', id: state.trip.id });
  assert.equal(dispatch(state, { type: 'depart' }).reason, 'unfit');
  const { cost } = run(state, { type: 'service' });
  assert.ok(cost > 0);
  assert.equal(state.condition, 100);
  run(state, { type: 'depart' });
});
