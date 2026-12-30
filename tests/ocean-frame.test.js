import assert from 'node:assert/strict';
import test from 'node:test';
import { createOceanFramePacer } from '../src/career/frame-pacer.js';

test('屏幕刷新略偏离 120 Hz 时，远洋场景保持每两次回调绘制一次', () => {
  for (const hz of [119.8, 120, 120.2]) {
    const pacer = createOceanFramePacer();
    const draws = [];
    for (let i = 0; i < hz * 20; i++) {
      const time = Math.round((i * 1000 / hz + .27 * Math.sin(i * .9)) * 10) / 10;
      if (pacer(time) && time >= 2000) draws.push(time);
    }
    assert.ok(Math.abs(draws.length - 1080) <= 2);
    assert.ok(draws.slice(1).every((time, i) => time - draws[i] < 18));
  }
});

test('60、90 和 144 Hz 下仍维持约每秒 60 次绘制', () => {
  for (const hz of [60, 90, 144]) {
    const pacer = createOceanFramePacer();
    let draws = 0;
    for (let i = 0; i < hz * 10; i++) if (pacer(i * 1000 / hz)) draws++;
    assert.ok(Math.abs(draws - 600) <= 3, `${hz} Hz ${draws}`);
  }
});

test('120 Hz 中偶发丢失一次刷新，不会永久损失一帧绘制', () => {
  const pacer = createOceanFramePacer();
  const draws = [];
  for (let i = 0; i < 2400; i++) {
    if (i > 240 && i % 61 === 0) continue;
    const time = i * 1000 / 120;
    if (pacer(time) && time >= 2000) draws.push(time);
  }
  assert.ok(Math.abs(draws.length - 1080) <= 2, `实际绘制 ${draws.length} 帧，预期约 1080`);
});
