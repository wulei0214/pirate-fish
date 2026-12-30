import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CONFIG, GROUNDS, PARAMETERS, PORTS, REGIONS, ROLES, SPECIES } from '../src/career/config.js';
import { createCareer, dispatch } from '../src/career/simulation.js';

const HORIZONS = [1, 3, 10, 30];
const SEEDS = [101, 102, 173, 239, 353, 509, 607, 719];
const SENSITIVITY = ['fishPrice', 'rates', 'freshHours', 'wage', 'repairPrice', 'stormSpeed'];
const MAX_LEG_HOURS = 120;
const MAX_GEAR_STEPS = 24;

const STRATEGIES = {
  near: {
    name: '近港竿钓', mode: 'sail', route: 'local',
    stocks: { fuel: 0, food: 12, water: 18, ice: 5, bait: 8, medicine: 0, parts: 0 },
    gear: ['rod', 'rod', 'rod', 'rod', 'rod'], quality: 0.91, restEvery: 3,
  },
  offshore: {
    name: '远洋围网蟹笼', mode: 'engine', route: 'roundTrip',
    stocks: { fuel: 155, food: 62, water: 100, ice: 44, bait: 12, medicine: 1, parts: 0 },
    gear: ['seine', 'pot', 'seine', 'seine', 'seine'], quality: 0.92, restEvery: 7,
  },
  hybrid: {
    name: '低耗混合与保鲜', mode: 'hybrid', route: 'alternating',
    stocks: { fuel: 44, food: 52, water: 80, ice: 39, bait: 11, medicine: 1, parts: 0 },
    gear: ['rod', 'pot', 'rod', 'seine', 'seine'], quality: 0.90, restEvery: 2,
  },
};

const gearAction = { hooked: 'reel', preview: 'circle', setting: 'close', closed: 'haul', ready: 'haul', sorting: 'sort' };
const increment = (counts, key) => { counts[key] = (counts[key] ?? 0) + 1; };
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

function playVoyage(state, plan, config, upgrade) {
  const startHour = state.clock;
  const stocks = { ...plan.stocks };
  if (state.upgraded) stocks.fuel *= 1 - config.upgradeFuel;
  const depart = dispatch(state, { type: 'depart', stocks });
  if (!depart.ok) return { stopReason: depart.reason ?? 'departRejected' };
  const id = state.trip.id;
  const initialRegion = state.trip.region;
  const crosses = plan.route !== 'local';
  const modes = {};
  const weatherHours = {};
  const completedGear = {};
  const skippedGear = [];
  const canAct = () => state.phase === 'sailing' && !state.trip.lossReason;

  function requireCommand(command) {
    const result = dispatch(state, command);
    if (!result.ok) throw new Error(`航次 ${id} 的 ${command.type} 指令被拒绝（${result.reason}）`);
    return result;
  }

  function tick(mode, duty) {
    if (state.trip.transit) increment(modes, mode);
    requireCommand({ type: 'tick', mode, duty });
    increment(weatherHours, state.trip.weather);
    if (!canAct() || state.trip.stocks.medicine < 1) return;
    const patient = state.crew.reduce((worst, crew) => crew.health < worst.health ? crew : worst);
    if (patient.health < 75) requireCommand({ type: 'treat', crewId: patient.id });
  }

  function sailTo(to) {
    if (!canAct() || state.trip.region === to) return;
    requireCommand({ type: 'sail', to, mode: plan.mode });
    for (let hour = 0; canAct() && state.trip.transit; hour++) {
      if (hour >= MAX_LEG_HOURS) throw new Error(`航次 ${id} 前往 ${to} 超过 ${MAX_LEG_HOURS} 小时`);
      const rest = (hour + 1) % plan.restEvery === 0 || state.trip.weather === 'storm';
      tick(plan.mode, rest ? 'rest' : 'watch');
    }
  }

  function fish(gear) {
    if (!canAct()) return;
    const roughSea = () => config[`${state.trip.weather}Wave`] > config.noWorkWave;
    const workHours = config[`${gear}Hours`];
    // 双程策略至少留出按风暴航速返航的时间。船况和载重仍可能延误返程。
    const returnHours = plan.route === 'roundTrip' ? Math.ceil(config.legDistance / (config.engineSpeed * config.stormSpeed * (1 - config.loadPenalty))) : 0;
    const cutoff = startHour + config.maxHours - returnHours - workHours;
    for (let wait = 0; crosses && roughSea() && canAct() && state.clock < cutoff && wait < config.weatherPeriod; wait++) {
      tick('sail', 'rest');
    }
    if (!canAct()) return;
    if (state.clock >= cutoff) {
      skippedGear.push({ gear, reason: 'return-window' });
      return;
    }
    const begin = dispatch(state, { type: 'begin', gear });
    if (!begin.ok) {
      skippedGear.push({ gear, reason: begin.reason ?? 'beginRejected' });
      return;
    }
    for (let step = 0; canAct() && state.trip.gear; step++) {
      if (step >= MAX_GEAR_STEPS) throw new Error(`航次 ${id} 的 ${gear} 作业超过 ${MAX_GEAR_STEPS} 步`);
      const { stage, hours } = state.trip.gear;
      if (roughSea() && ['waiting', 'setting'].includes(stage)) {
        skippedGear.push({ gear, stage, reason: 'rough-sea' });
        requireCommand({ type: 'cancel' });
        return;
      }
      if (stage === 'waiting' || (stage === 'setting' && hours < config.seineHours) || stage === 'soaking') {
        tick('sail', stage === 'soaking' ? 'rest' : 'work');
        continue;
      }
      const action = gearAction[stage];
      if (!action) throw new Error(`未识别的 ${gear} 作业阶段 ${stage}`);
      const result = dispatch(state, { type: 'work', action, quality: plan.quality });
      if (!result.ok) {
        skippedGear.push({ gear, stage, reason: result.reason ?? 'workRejected' });
        if (canAct() && state.trip.gear) requireCommand({ type: 'cancel' });
        return;
      }
      if (canAct() && !state.trip.gear) increment(completedGear, gear);
    }
  }

  if (crosses) sailTo(initialRegion === 'home' || plan.route === 'roundTrip' ? 'ocean' : 'home');
  for (const gear of plan.gear) fish(gear === 'seine' && state.trip.region === 'home' && plan.route === 'alternating' ? 'pot' : gear);
  if (canAct() && state.clock === startHour) tick(plan.mode, 'rest');
  if (plan.route === 'roundTrip') sailTo('home');
  if (state.phase === 'sailing') requireCommand({ type: 'dock' });
  const upgradeRequested = upgrade && !state.upgraded && !state.trip.lossReason;
  const settle = { type: 'settle', id, repair: true, upgrade: upgradeRequested };
  let result = dispatch(state, settle);
  const upgradeRejection = upgradeRequested && !result.ok ? result.reason : null;
  if (upgradeRequested && !result.ok) result = requireCommand({ ...settle, upgrade: false });
  if (!result.ok || !result.receipt) throw new Error(`航次 ${id} 未取得有效结算（${result.reason}）`);
  return {
    receipt: result.receipt, startHour, endHour: state.clock, walletAfter: state.wallet,
    initialRegion, port: state.port, stocks, modes, weatherHours, completedGear, skippedGear, upgradeRejection,
    crew: state.crew.map(({ id, health, morale, fatigue }) => ({ id, health, morale, fatigue })),
  };
}

export function runCareer({ strategy, seed, voyages, config = CONFIG, upgrade = false, sensitivity = false }) {
  if (!Object.hasOwn(STRATEGIES, strategy)) throw new RangeError(`未知策略 ${strategy}`);
  if (!Number.isInteger(voyages) || voyages < 1 || voyages > HORIZONS.at(-1)) throw new RangeError('航次数须为 1–30');
  const state = createCareer({ seed, config, sensitivity });
  const run = { strategy, seed, requested: voyages, startWallet: state.wallet, voyages: [], stopReason: null };
  for (let number = 1; number <= voyages; number++) {
    const result = playVoyage(state, STRATEGIES[strategy], config, upgrade);
    if (result.stopReason) {
      run.stopReason = result.stopReason;
      break;
    }
    run.voyages.push({ number, ...result });
  }
  return run;
}

function compareHorizon(runs, horizon) {
  return Object.entries(STRATEGIES).map(([strategy, plan]) => {
    const samples = runs.filter((run) => run.strategy === strategy);
    const prefixes = samples.map((run) => run.voyages.slice(0, horizon));
    const settled = prefixes.flat();
    const receipts = settled.map(({ receipt }) => receipt);
    const settledLosses = receipts.filter(({ lossReason }) => Boolean(lossReason)).length;
    const uncompleted = samples.length * horizon - receipts.length;
    const sums = (key) => receipts.reduce((sum, receipt) => sum + receipt[key], 0);
    const hours = sums('hours');
    const meanFuelPurchased = settled.reduce((sum, { stocks }) => sum + stocks.fuel, 0) / samples.length;
    const meanFuelLeft = receipts.reduce((sum, { suppliesLeft }) => sum + suppliesLeft.fuel, 0) / samples.length;
    return {
      strategy, name: plan.name, horizon, samples: samples.length,
      completed: receipts.length, settledLosses, uncompleted,
      failureRate: (settledLosses + uncompleted) / (samples.length * horizon),
      meanRevenue: sums('revenue') / samples.length,
      meanNet: sums('net') / samples.length,
      meanNetPerHour: hours > 0 ? sums('net') / hours : null,
      meanMinHealth: mean(prefixes.filter((voyages) => voyages.length)
        .map((voyages) => Math.min(...voyages.map(({ receipt }) => receipt.minHealth)))),
      meanEndWallet: mean(samples.map((run, i) => prefixes[i].at(-1)?.walletAfter ?? run.startWallet)),
      meanSoldKg: sums('soldKg') / samples.length,
      meanFuelPurchased, meanFuelUsed: meanFuelPurchased - meanFuelLeft, meanFuelLeft,
      meanDistance: sums('distance') / samples.length,
      meanHours: hours / samples.length,
    };
  });
}

// 最低健康缺样本时报告为空，避免将从未出航的样本视为完美健康。
export function findDominance(rows, { includeTimeAndCatch = false } = {}) {
  const objectives = { meanNet: 1, failureRate: -1, meanMinHealth: 1 };
  if (includeTimeAndCatch) Object.assign(objectives, { meanNetPerHour: 1, meanSoldKg: 1 });
  const dominance = [];
  for (const better of rows) for (const worse of rows) {
    if (better.strategy === worse.strategy || better.horizon !== worse.horizon) continue;
    const differences = Object.entries(objectives).map(([key, direction]) =>
      [key, Number.isFinite(better[key]) && Number.isFinite(worse[key]) ? direction * (better[key] - worse[key]) : NaN]);
    const strictlyBetter = differences.filter(([, difference]) => difference > 1e-9).map(([key]) => key);
    if (strictlyBetter.length && differences.every(([, difference]) => difference >= -1e-9)) {
      dominance.push({ horizon: better.horizon, better: better.strategy, worse: worse.strategy, strictlyBetter });
    }
  }
  return dominance;
}

function paybackFor(strategy, baseline, upgraded, fuelPrice) {
  const pairs = baseline.filter((run) => run.strategy === strategy).map((control) => {
    const treatment = upgraded.find((run) => run.seed === control.seed && run.strategy === strategy);
    const purchase = treatment.voyages.find(({ receipt }) => receipt.expenses.upgrade > 0);
    const price = purchase?.receipt.expenses.upgrade ?? null;
    let cumulativeDelta = 0;
    let realizedPayback = null;
    const voyages = [];
    if (purchase) {
      for (const row of treatment.voyages.slice(purchase.number)) {
        const controlRow = control.voyages[row.number - 1];
        if (!controlRow) break;
        const baselineNet = controlRow.receipt.net;
        const upgradedNet = row.receipt.net;
        const deltaNet = upgradedNet - baselineNet;
        const fuelPurchasedSaved = controlRow.stocks.fuel - row.stocks.fuel;
        const fuelLeftReduced = controlRow.receipt.suppliesLeft.fuel - row.receipt.suppliesLeft.fuel;
        const fuelUsedSaved = fuelPurchasedSaved - fuelLeftReduced;
        const usageAdjustedDeltaNet = deltaNet - fuelLeftReduced * fuelPrice;
        cumulativeDelta += usageAdjustedDeltaNet;
        if (realizedPayback === null && cumulativeDelta >= price) realizedPayback = row.number - purchase.number;
        voyages.push({ number: row.number, baselineNet, upgradedNet, deltaNet,
          fuelPurchasedSaved, fuelLeftReduced, fuelUsedSaved, usageAdjustedDeltaNet, cumulativeDelta });
      }
    }
    return { seed: control.seed, price, purchasedAt: purchase?.number ?? null, realizedPayback, voyages };
  });
  const comparisons = pairs.flatMap(({ voyages }) => voyages);
  const average = (key) => mean(comparisons.map((row) => row[key]));
  const incrementalNet = average('usageAdjustedDeltaNet');
  const price = mean(pairs.map((pair) => pair.price).filter((value) => value !== null));
  const estimatedPayback = incrementalNet > 0 ? price / incrementalNet : null;
  return { strategy, price, incrementalNet, estimatedPayback, meanLedgerDeltaNet: average('deltaNet'),
    meanFuelPurchasedSaved: average('fuelPurchasedSaved'), meanFuelUsedSaved: average('fuelUsedSaved'), pairs };
}

export function buildReport({ seeds = SEEDS, config = CONFIG } = {}) {
  if (!seeds.length || seeds.some((seed) => !Number.isInteger(seed)) || new Set(seeds).size !== seeds.length) {
    throw new RangeError('需要一个或多个不重复的整数种子');
  }
  const strategies = Object.keys(STRATEGIES);
  const simulate = (scenario, options = {}) => strategies.flatMap((strategy) => seeds.map((seed) =>
    runCareer({ strategy, seed, voyages: HORIZONS.at(-1), config: scenario, ...options })));
  const runs = simulate(config);
  const rows = HORIZONS.flatMap((horizon) => compareHorizon(runs, horizon));
  const sensitivity = SENSITIVITY.flatMap((parameter) => [10, 20].map((percent) => {
    const value = config[parameter] * (1 + percent / 100);
    const sample = simulate({ ...config, [parameter]: value }, { sensitivity: true });
    const sampledRows = HORIZONS.flatMap((horizon) => compareHorizon(sample, horizon));
    return {
      parameter, percent, value,
      rows: sampledRows.map((row, index) => ({
        ...row, deltaNet: row.meanNet - rows[index].meanNet, deltaFailureRate: row.failureRate - rows[index].failureRate,
      })),
      dominance: findDominance(sampledRows),
      expandedDominance: findDominance(sampledRows, { includeTimeAndCatch: true }),
    };
  }));
  const upgraded = simulate(config, { upgrade: true });
  return {
    seedList: [...seeds], horizons: [...HORIZONS], config: { ...config }, strategies: structuredClone(STRATEGIES),
    baseline: { rows, runs, dominance: findDominance(rows), expandedDominance: findDominance(rows, { includeTimeAndCatch: true }) },
    sensitivity, upgrade: strategies.map((strategy) => paybackFor(strategy, runs, upgraded, config.fuelPrice)),
  };
}

export function reportCsv(report) {
  const header = ['parameter', 'percent', 'value', 'strategy', 'horizon', 'samples', 'completed', 'settledLosses',
    'uncompleted', 'failureRate', 'meanRevenue', 'meanNet', 'meanNetPerHour', 'meanMinHealth', 'meanEndWallet', 'meanSoldKg',
    'meanDistance', 'meanHours', 'meanFuelPurchased', 'meanFuelUsed', 'meanFuelLeft', 'deltaNet', 'deltaFailureRate'];
  const rows = [
    ...report.baseline.rows.map((row) => ({ parameter: 'baseline', percent: 0, ...row })),
    ...report.sensitivity.flatMap(({ parameter, percent, value, rows: samples }) =>
      samples.map((row) => ({ parameter, percent, value, ...row }))),
  ];
  return [header.join(','), ...rows.map((row) => header.map((key) => row[key] ?? '').join(','))].join('\n') + '\n';
}

export function summarizeReport(report) {
  const number = (value) => value === null ? '无可用样本' : value.toFixed(2);
  const lines = [`远洋生涯 D1 模拟（${report.seedList.length} 个配对种子）`];
  for (const row of report.baseline.rows.filter(({ horizon }) => horizon === 30)) {
    lines.push(`${row.name}：30 航次均净收益 ${number(row.meanNet)}，每小时净收益 ${number(row.meanNetPerHour)}，失败率 ${number(100 * row.failureRate)}%，平均最低健康 ${number(row.meanMinHealth)}`);
  }
  lines.push(`基线三维支配 ${report.baseline.dominance.length} 项，五维支配 ${report.baseline.expandedDominance.length} 项，敏感性 ${report.sensitivity.length} 组`);
  for (const row of report.baseline.dominance) {
    lines.push(`${row.horizon} 航次三维比较中，${STRATEGIES[row.better].name}支配${STRATEGIES[row.worse].name}（优势项 ${row.strictlyBetter.join('、')}）`);
  }
  for (const row of report.upgrade) {
    const payback = row.estimatedPayback === null ? '暂无正向回本估计' : `预计 ${number(row.estimatedPayback)} 航次回本`;
    lines.push(`${STRATEGIES[row.strategy].name}：升级后每航次少购油 ${number(row.meanFuelPurchasedSaved)}，少耗油 ${number(row.meanFuelUsedSaved)}，按实耗修正增量 ${number(row.incrementalNet)}，${payback}`);
  }
  return lines.join('\n') + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const outDir = resolve(process.argv[2] ?? fileURLToPath(new URL('../.draft/current/ocean-career-d1/', import.meta.url)));
  const report = buildReport();
  const summary = summarizeReport(report);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'ocean-career.json'), JSON.stringify(report, null, 2) + '\n');
  writeFileSync(join(outDir, 'ocean-career.csv'), reportCsv(report));
  writeFileSync(join(outDir, 'ocean-career-summary.txt'), summary);
  writeFileSync(join(outDir, 'ocean-career-config.json'), JSON.stringify({
    parameters: PARAMETERS, regions: REGIONS, ports: PORTS, grounds: GROUNDS, crewRoles: ROLES, species: SPECIES,
  }, null, 2) + '\n');
  console.log(`${summary}\n输出目录 ${outDir}`);
  if (report.baseline.dominance.length || report.baseline.expandedDominance.length
    || report.baseline.runs.some(run => run.stopReason || run.voyages.every(({ receipt }) => receipt.lossReason))) process.exitCode = 1;
}
