import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldRenderFrame } from '../src/game/render-budget.js';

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
