import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceFrameMark, shouldRenderFrame } from '../src/game/render-budget.js';

test('render budget limits drawing to the configured frame rate', () => {
  assert.equal(shouldRenderFrame(0, null, 30), true);
  assert.equal(shouldRenderFrame(16, 0, 30), false);
  assert.equal(shouldRenderFrame(34, 0, 30), true);
  assert.equal(shouldRenderFrame(68, 34, 30), true);
});

test('render budget can be tested with a lower frame rate', () => {
  assert.equal(shouldRenderFrame(49, 0, 20), false);
  assert.equal(shouldRenderFrame(50, 0, 20), true);
});

test('30 fps target holds with real requestAnimationFrame timestamps on common displays', () => {
  for (const hz of [60, 90, 120, 144, 165]) {
    let mark = null;
    let rendered = 0;
    for (let i = 0; i < hz * 10; i += 1) {
      const now = Math.round((1000 + i * 1000 / hz) * 10) / 10; // Chrome 时间戳精度 0.1 ms
      if (!shouldRenderFrame(now, mark, 30)) continue;
      rendered += 1;
      mark = advanceFrameMark(now, mark, 30);
    }
    assert.ok(Math.abs(rendered / 10 - 30) <= 0.5, `${hz} Hz rendered ${rendered / 10} fps`);
  }
});
