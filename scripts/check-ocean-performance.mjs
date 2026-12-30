import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const [path] = process.argv.slice(2);
assert.ok(path, '用法：node scripts/check-ocean-performance.mjs <采样 JSON>');
const evidence = JSON.parse(readFileSync(path, 'utf8'));
const tiers = { high: [1440, 900], balanced: [960, 600] };
const scenes = ['free-idle', 'free-cruise', 'offshore-cruise'];
assert.equal(evidence.rows.length, 6, '须采集两档各三个场景');
assert.equal(evidence.warmupMs, 5000);
assert.equal(evidence.sampleMs, 20000);

for (const [quality, size] of Object.entries(tiers)) {
  for (const scenario of scenes) {
    const key = `${quality}/${scenario}`;
    const matches = evidence.rows.filter(row => row.quality === quality && row.scenario === scenario);
    assert.equal(matches.length, 1, `${key} 记录数量`);
    const [row] = matches;
    assert.deepEqual(row.backing, size, `${key} 画布尺寸`);
    assert.deepEqual([row.environment.width, row.environment.height], size, `${key} 视口尺寸`);
    assert.ok(Math.abs(row.environment.dpr - 1) < 1e-6, `${key} DPR`);
    assert.equal(row.environment.debug, false, `${key} 生产入口`);
    assert.equal(row.visible, true, `${key} 前台窗口`);
    assert.match(row.gpu, /RTX 2060.*Direct3D11/i, `${key} 硬件渲染`);
    const stamps = row.frames.map(frame => frame.timestamp);
    assert.ok(stamps.length >= 300, `${key} 样本不足`);
    const elapsed = stamps.at(-1) - stamps[0];
    assert.ok(elapsed >= 19500 && elapsed <= 20500, `${key} 实际采样时长`);
    const intervals = stamps.slice(1).map((time, i) => time - stamps[i]).sort((a, b) => a - b);
    assert.ok(intervals.every(value => Number.isFinite(value) && value > 0), `${key} 时间戳须递增`);
    const fps = intervals.length * 1000 / elapsed;
    const p95 = intervals[Math.ceil(intervals.length * .95) - 1];
    const buckets = Array(Math.floor(elapsed / 1000)).fill(0);
    for (const stamp of stamps) {
      const index = Math.floor((stamp - stamps[0]) / 1000);
      if (index < buckets.length) buckets[index] += 1;
    }
    const minFps = Math.min(...buckets);
    assert.ok(fps >= 59 && p95 <= 17 && minFps >= 59,
      `${key} 门禁失败：${fps.toFixed(2)} FPS，P95 ${p95.toFixed(2)} ms，最低整秒 ${minFps} FPS`);
    console.log(`${key} ${fps.toFixed(2)} FPS / P95 ${p95.toFixed(2)} ms / 最低整秒 ${minFps} FPS`);
  }
}
