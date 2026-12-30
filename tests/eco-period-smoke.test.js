import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { runPeriodSmoke } from '../scripts/smoke-period.mjs';

// 浏览器创建调用无生产场景可进入；用可控时钟验证脚本的截止及资源所有权。
async function finish(t, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const directory = join('.draft', 'ECO-PERIOD-01', '受控故障');
  mkdirSync(directory, { recursive: true });
  const root = mkdtempSync(join(directory, 'period-timeout-'));
  let contextClosed = false, pageClosed = false;
  const page = { async close() { pageClosed = true; }, isClosed: () => pageClosed };
  const context = { id: 'controlled-context', async close() { if (options.closeFails) throw new Error('controlled close failure'); contextClosed = true; pageClosed = true; },
    newPage: () => new Promise(resolve => setTimeout(() => resolve(page), options.pageDelay ?? 0)) };
  const browser = { async version() { return 'controlled-browser'; }, browserContexts: () => contextClosed ? [] : [context],
    createBrowserContext: () => new Promise(resolve => { if (!options.neverReturns) setTimeout(() => resolve(context), options.contextDelay ?? 0); }) };
  let settled = false, error;
  const done = runPeriodSmoke({ browser, url: 'http://127.0.0.1:5317', watch() {}, outDir: root }).catch(e => { error = e; }).finally(() => { settled = true; });
  const drain = async () => { for (let k=0;k<30;k++) await Promise.resolve(); };
  await drain(); t.mock.timers.tick(0); await drain();
  t.mock.timers.tick(20_001); await drain();
  // finally 中的有界汇合允许另10秒，不得退到总场景1200秒。
  t.mock.timers.tick(10_001); await drain();
  assert.equal(settled, true, '创建页面/上下文必须在关键读预算及清理预算内结束');
  await done;
  assert.match(error?.message ?? '', /创建|新页面|隔离|超时/);
  const evidence = JSON.parse(readFileSync(join(root, 'period-evidence.json'), 'utf8'));
  assert.equal(evidence.pass, false);
  assert.ok(evidence.error);
  t.mock.timers.tick(40_000); await drain();
  const finalEvidence = JSON.parse(readFileSync(join(root, 'period-evidence.json'), 'utf8'));
  if (!options.closeFails && !options.neverReturns) assert.equal(contextClosed, true, '迟到的自有上下文仍需被关闭');
  return { evidence, finalEvidence, contextClosed, pageClosed };
}

test('P4创建context超过20秒时失败留证，finally后迟到的context自行关闭', async t => {
  await finish(t, { contextDelay: 40_000 });
});

test('P4创建page超过20秒时失败留证，原context关闭且迟到page被关闭', async t => {
  const result = await finish(t, { pageDelay: 40_000 });
  assert.equal(result.pageClosed, true);
});

test('P4创建请求不返回时仍按关键截止退出，清理不得伪报完成', async t => {
  const result = await finish(t, { neverReturns: true });
  assert.equal(result.evidence.cleanup.creationPending, true);
  assert.equal(result.evidence.cleanup.absentFromBrowser, false);
  assert.ok(result.evidence.cleanup.errors.length);
});

test('P4迟到context关闭失败保留首个超时，另记清理错误', async t => {
  const result = await finish(t, { contextDelay: 40_000, closeFails: true });
  assert.match(result.finalEvidence.error.message, /创建隔离上下文.*超时/);
  assert.ok(result.finalEvidence.cleanup.lateErrors.some(e => e.message === 'controlled close failure'));
  assert.equal(result.finalEvidence.cleanup.absentFromBrowser, false);
  assert.equal(result.finalEvidence.pass, false);
});

test('P4正常创建后业务错误保留首错并关闭自己的context', async () => {
  const directory = join('.draft', 'ECO-PERIOD-01', '受控故障');
  mkdirSync(directory, { recursive: true });
  const root = mkdtempSync(join(directory, 'period-startup-'));
  let closed = false;
  const first = new Error('controlled viewport failure');
  const page = { on() {}, async setViewport() { throw first; }, isClosed: () => closed,
    async screenshot() { throw new Error('controlled screenshot failure'); } };
  const context = { id: 'normal-startup', async newPage() { return page; }, async close() { closed = true; } };
  const browser = { async version() { return 'controlled-browser'; }, async createBrowserContext() { return context; }, browserContexts: () => closed ? [] : [context] };
  await assert.rejects(runPeriodSmoke({ browser, url: 'http://127.0.0.1:5317', watch() {}, outDir: root }), error => error === first);
  const evidence = JSON.parse(readFileSync(join(root, 'period-evidence.json'), 'utf8'));
  assert.equal(closed, true);
  assert.equal(evidence.cleanup.creationPending, false);
  assert.equal(evidence.cleanup.absentFromBrowser, true);
  assert.equal(evidence.error.message, first.message);
  assert.equal(evidence.failure.screenshotError.message, 'controlled screenshot failure');
});
