import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = name => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

test('远洋生涯从原菜单可达，并可返回原入口', () => {
  assert.match(source('index.html'), /<a[^>]+id="menu-career"[^>]+href="\/career.html"/);
  assert.match(source('career.html'), /<a[^>]+href="\/"[^>]*>经典模式<\/a>/);
  assert.match(source('career.html'), /<canvas id="career-sea"/);
  assert.match(source('vite.config.js'), /career\.html/);
});
