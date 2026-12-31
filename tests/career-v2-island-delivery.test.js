import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createCareerV2FileStore } from '../scripts/career-v2-file-store.mjs';
import { createSession } from '../src/career-v2/session.js';
import { createVoyage, validateVoyage } from '../src/career-v2/voyage.js';
import { WORLD } from '../src/career-v2/world.js';

test('岩脊岛缺一件材料不扣鱼；齐货后原子交付、点灯并可读档，回执重试不再次扣货', async () => {
  const parent = path.resolve('.draft/current/交付复验/隔离文件档');
  await mkdir(parent, { recursive: true });
  const slot = await mkdtemp(path.join(parent, 'slot-'));
  const filename = path.join(slot, 'career-v2.json');
  const store = createCareerV2FileStore(slot, { validateState: validateVoyage });
  const initial = createVoyage(42), rock = WORLD.islands.find(i => i.id === 'rock');
  const fish = [{ species:'silver', kg:8, price:3200, at:6, age:0 }, { species:'snapper', kg:8, price:3200, at:6, age:0 }];
  const short = { ...initial, docked:'rock', visited:['home','rock'], boat:{ ...initial.boat,...rock.berth },
    stocks:{ ...initial.stocks, parts:1 }, catch:fish };
  assert.equal((await store.write({ revision:0, operationId:'test-fixture-short', state:short })).revision,1);
  const bytesBefore = await readFile(filename);

  const requests = [];
  let lost = false;
  const run = (state, revision) => createSession({ initial:state, revision, write: async payload => {
    requests.push(payload);
    const saved = await store.write(payload);
    if (lost && saved.ok && !saved.replayed) throw Error('测试：提交已落盘，客户端没收到回执');
    return saved;
  } });
  const blocked = run(short,1);
  assert.equal((await blocked.perform({ type:'befriend' })).code,'gift-short');
  assert.equal(requests.length,0);
  assert.deepEqual(await readFile(filename),bytesBefore);
  assert.equal(blocked.state.stocks.parts,1);
  assert.deepEqual(blocked.state.catch,fish);
  assert.deepEqual(blocked.state.friends,[]);

  // 只更新独立夹具以模拟玩家已经补齐；岩脊岛并不开放修材购买。
  const ready = { ...short, stocks:{ ...short.stocks, parts:2 } };
  assert.equal((await store.write({ revision:1, operationId:'test-fixture-ready', state:ready })).revision,2);
  const session = run(ready,2);
  lost = true;
  assert.equal((await session.perform({ type:'befriend' })).code,'connection');
  assert.equal(session.state.stocks.parts,2);
  assert.equal(session.state.catch.length,2);
  assert.deepEqual(session.state.friends,[]);
  const delivered = await store.read();
  assert.equal(delivered.revision,3);
  assert.equal(delivered.state.stocks.parts,0);
  assert.equal(delivered.state.catch.length,0);
  assert.deepEqual(delivered.state.friends,['rock']);
  const after = await readFile(filename);

  const retried = await session.retry();
  assert.equal(retried.replayed,true);
  assert.strictEqual(requests[0],requests[1]);
  assert.equal(session.revision,3);
  assert.deepEqual(session.state,delivered.state);
  const reopened = await createCareerV2FileStore(slot, { validateState: validateVoyage }).read();
  const resumed = run(reopened.state,reopened.revision);
  assert.equal((await resumed.perform({ type:'befriend' })).code,'already-friends');
  assert.equal((await resumed.perform({ type:'sell' })).code,'nothing-to-sell');
  assert.equal(requests.length,2);
  assert.deepEqual(await readFile(filename),after);
});
