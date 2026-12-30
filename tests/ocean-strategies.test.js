import assert from 'node:assert/strict';
import test from 'node:test';

const loadRunner = () => import('../scripts/simulate-ocean-career.mjs');

test('种子 101 首航账本固定了近港出售、远洋往返和远洋港订单三个样本', async () => {
  const { runCareer } = await loadRunner();
  const actual = ['near', 'offshore', 'hybrid'].map(strategy => {
    const { receipt } = runCareer({ strategy, seed: 101, voyages: 1 }).voyages[0];
    return { net: receipt.net, revenue: receipt.revenue, hours: receipt.hours, port: receipt.port, loss: receipt.lossReason };
  });
  assert.deepEqual(actual, [
    { net: 84.81, revenue: 132.43, hours: 6, port: 'home', loss: null },
    { net: 176.87, revenue: 624.87, hours: 83, port: 'home', loss: null },
    { net: 400.1, revenue: 656.64, hours: 54, port: 'ocean', loss: null },
  ]);
});

test('策略以固定种子完成真实结算，区分近港竿钓与远洋混合作业', async () => {
  const { runCareer } = await loadRunner();
  const near = runCareer({ strategy: 'near', seed: 101, voyages: 3 });
  const offshore = runCareer({ strategy: 'offshore', seed: 101, voyages: 3 });
  const hybrid = runCareer({ strategy: 'hybrid', seed: 101, voyages: 3 });
  assert.deepEqual(runCareer({ strategy: 'near', seed: 101, voyages: 3 }), near);
  assert.notDeepEqual(runCareer({ strategy: 'near', seed: 102, voyages: 3 }).voyages, near.voyages);
  for (const run of [near, offshore, hybrid]) {
    assert.equal(run.voyages.length, 3);
    assert.equal(new Set(run.voyages.map(({ receipt }) => receipt.id)).size, 3);
    let wallet = run.startWallet;
    for (const { receipt, walletAfter } of run.voyages) {
      assert.ok(receipt.expenses.supplies > 0);
      assert.ok(receipt.expenses.wages > 0);
      assert.ok(Math.abs(receipt.revenue - Object.values(receipt.expenses).reduce((a, b) => a + b) - receipt.net) < 0.06);
      wallet += receipt.net;
      assert.ok(Math.abs(walletAfter - wallet) < 0.06);
    }
  }
  assert.deepEqual(Object.keys(near.voyages[0].completedGear), ['rod']);
  assert.ok(offshore.voyages.some(({ completedGear }) => completedGear.seine > 0 && completedGear.pot > 0));
  assert.ok(hybrid.voyages.some(({ completedGear }) => completedGear.rod > 0 && completedGear.pot > 0));
  assert.ok(offshore.voyages[0].receipt.distance > near.voyages[0].receipt.distance);
  assert.ok(hybrid.voyages.some(({ modes }) => modes.hybrid > 0));
  assert.deepEqual(hybrid.voyages.slice(0, 2).map(({ initialRegion, port }) => [initialRegion, port]), [
    ['home', 'ocean'], ['ocean', 'home'],
  ]);
});

test('报告在同一批种子上覆盖单航次与 3/10/30 航次及六项独立扰动', async () => {
  const { buildReport, reportCsv, summarizeReport } = await loadRunner();
  const report = buildReport({ seeds: [101, 102] });
  const { baseline, sensitivity, config } = report;
  assert.equal(baseline.runs.length, 6);
  assert.deepEqual([...new Set(baseline.rows.map(({ horizon }) => horizon))], [1, 3, 10, 30]);
  assert.equal(baseline.rows.length, 12);
  assert.ok(baseline.rows.every(({ meanNetPerHour, meanSoldKg }) => Number.isFinite(meanNetPerHour) && meanSoldKg > 0));
  const offshore = baseline.rows.find(({ strategy, horizon }) => strategy === 'offshore' && horizon === 30);
  assert.ok(offshore.meanFuelPurchased > offshore.meanFuelUsed && offshore.meanFuelUsed > 0);
  assert.ok(Math.abs(offshore.meanFuelPurchased - offshore.meanFuelUsed - offshore.meanFuelLeft) < 1e-9);
  assert.ok(baseline.rows.every(({ samples }) => samples === 2));
  assert.ok(baseline.runs.every(({ voyages, stopReason }) => voyages.length === 30 || stopReason));
  assert.deepEqual(sensitivity.map(({ parameter, percent }) => `${parameter}:${percent}`), [
    'fishPrice:10', 'fishPrice:20', 'rates:10', 'rates:20', 'freshHours:10', 'freshHours:20',
    'wage:10', 'wage:20', 'repairPrice:10', 'repairPrice:20', 'stormSpeed:10', 'stormSpeed:20',
  ]);
  for (const { parameter, percent, value, rows } of sensitivity) {
    assert.ok(Math.abs(value - config[parameter] * (1 + percent / 100)) < 1e-9);
    assert.equal(rows.length, 12);
    assert.ok(rows.every(({ samples }) => samples === 2));
  }
  const priceIncrease = sensitivity.find(({ parameter, percent }) => parameter === 'fishPrice' && percent === 20);
  assert.ok(priceIncrease.rows.find(({ strategy, horizon }) => strategy === 'near' && horizon === 3).deltaNet > 0);
  const csv = reportCsv(report).trim().split('\n');
  assert.equal(csv.length, 1 + 12 * 13);
  for (const field of ['meanNetPerHour', 'meanFuelPurchased', 'meanFuelUsed', 'meanFuelLeft']) assert.ok(csv[0].split(',').includes(field));
  assert.match(summarizeReport(report), /回本/);
});

test('同策略同种子升级配对排除购买航次，并按真实支付额计算回本', async () => {
  const { buildReport } = await loadRunner();
  const report = buildReport({ seeds: [101, 102] });
  assert.equal(report.upgrade.length, 3);
  for (const { strategy, pairs, incrementalNet, price, estimatedPayback, meanFuelPurchasedSaved, meanFuelUsedSaved } of report.upgrade) {
    assert.deepEqual(pairs.map(({ seed }) => seed), [101, 102]);
    assert.ok(pairs.some(({ purchasedAt }) => purchasedAt !== null), strategy);
    const comparison = pairs.flatMap(({ voyages }) => voyages);
    assert.ok(comparison.length > 0, strategy);
    for (const pair of pairs) {
      for (const row of pair.voyages) {
        assert.ok(row.number > pair.purchasedAt);
        assert.ok(Math.abs(row.deltaNet - (row.upgradedNet - row.baselineNet)) < 1e-9);
        assert.ok(Math.abs(row.fuelUsedSaved - (row.fuelPurchasedSaved - row.fuelLeftReduced)) < 1e-9);
        assert.ok(Math.abs(row.usageAdjustedDeltaNet - (row.deltaNet - row.fuelLeftReduced * report.config.fuelPrice)) < 1e-9);
      }
    }
    assert.ok(Math.abs(incrementalNet - comparison.reduce((sum, row) => sum + row.usageAdjustedDeltaNet, 0) / comparison.length) < 1e-9);
    assert.ok(price > 0);
    assert.equal(estimatedPayback, incrementalNet > 0 ? price / incrementalNet : null);
    if (strategy === 'near') assert.equal(incrementalNet, 0);
    else assert.ok(meanFuelPurchasedSaved > meanFuelUsedSaved && meanFuelUsedSaved > 0);
  }
});

test('帕累托按收益、失败率与最低健康比较全维，忽略相等及存在取舍的打法', async () => {
  const { findDominance } = await loadRunner();
  const rows = [
    { strategy: 'a', horizon: 3, meanNet: 30, failureRate: 0, meanMinHealth: 90 },
    { strategy: 'b', horizon: 3, meanNet: 20, failureRate: 0.1, meanMinHealth: 90 },
    { strategy: 'c', horizon: 3, meanNet: 30, failureRate: 0, meanMinHealth: 90 },
    { strategy: 'd', horizon: 3, meanNet: 40, failureRate: 0.2, meanMinHealth: 80 },
  ];
  const dominance = findDominance(rows);
  assert.deepEqual(dominance.map(({ better, worse }) => [better, worse]), [['a', 'b'], ['c', 'b']]);
  assert.deepEqual(dominance[0].strictlyBetter, ['meanNet', 'failureRate']);
  assert.deepEqual(findDominance(rows.map((row, index) => ({ ...row, meanNetPerHour: index === 1 ? 15 : 10, meanSoldKg: 20 })),
    { includeTimeAndCatch: true }), []);
});
