import assert from 'node:assert/strict';
import test from 'node:test';
import { createShadowRefresh } from '../src/career/shadow-refresh.js';

test('影图与主画面分频，跨区和日照变化立即更新', () => {
  const needsUpdate = createShadowRefresh();
  assert.equal(needsUpdate('home', 9), true);
  assert.equal(needsUpdate('home', 9), false);
  assert.equal(needsUpdate('home', 9), true);
  assert.equal(needsUpdate('ocean', 9), true);
  assert.equal(needsUpdate('ocean', 10), true);
  assert.equal(needsUpdate('ocean', 10), false);
  assert.equal(needsUpdate('ocean', 10), true);
});
