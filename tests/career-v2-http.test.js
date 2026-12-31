import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { createVoyage } from '../src/career-v2/voyage.js';

async function loadHandler() {
  let module;
  try { module = await import('../scripts/career-v2-http.mjs'); }
  catch (error) { if (!error.url?.endsWith('/scripts/career-v2-http.mjs')) throw error; }
  assert.ok(module, '缺少同源 V2 存档入口');
  return module;
}

test('浏览器只从同源存取固定槽，不从请求接受文件或槽名', async t => {
  const { createSaveHandler } = await loadHandler();
  const fresh = createVoyage(7);
  let writes = 0;
  const store = {
    read: async () => ({ ok: true, state: null, revision: 0 }),
    write: async ({ state, revision, operationId }) => {
      writes++;
      assert.equal(operationId, 'e941c9da-ea54-43ed-bb55-188eed57f4ca');
      if (revision) return { ok: false, code: 'stale' };
      return { ok: true, state, revision: 1 };
    },
  };
  const route = createSaveHandler(store);
  const server = createServer((req, res) => route(req, res, () => { res.writeHead(404).end(); }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`, url = `${base}/api/career-v2/save`;
  const send = (fields, origin = base) => fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(fields) });
  const fields = { revision: 0, operationId: 'e941c9da-ea54-43ed-bb55-188eed57f4ca', state: fresh };
  const clean = await fetch(url);
  assert.equal(clean.status, 200);
  assert.equal(clean.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await clean.json(), { ok: true, state: null, revision: 0 });
  assert.equal((await fetch(`${url}?slot=test`)).status, 400);
  assert.equal((await send(fields, 'http://localhost:6000')).status, 403);
  assert.equal((await send({ ...fields, directory: 'unrelated' })).status, 400);
  assert.equal((await send({ ...fields, state: { ...fresh, version: 1 } })).status, 400);
  assert.equal(writes, 0);
  assert.equal((await (await send(fields)).json()).revision, 1);
  assert.equal((await send({ ...fields, revision: 1 })).status, 409);
  assert.equal(writes, 2);
});
