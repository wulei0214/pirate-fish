import assert from 'node:assert/strict';
import test from 'node:test';
import { groundHeightAt } from '../src/game/island-terrain.js';
import { BOAT_LENGTH, BOAT_SAFE_DEPTH } from '../src/game/boat.js';

async function worldModule() {
  let world;
  try { world = await import('../src/career-v2/world.js'); }
  catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND' || !error.url?.endsWith('/src/career-v2/world.js')) throw error;
  }
  assert.ok(world, '缺少独立的连续海图');
  return world;
}

test('四岛按定稿放大重排，最远岛和出发点都在连续海界内', async () => {
  const { WORLD, insideWorld } = await worldModule();
  assert.deepEqual(WORLD.islands.map(({ id, x, z, radius }) => [id, x, z, radius]), [
    ['home', -22, 17, 32], ['coral', 376, 151, 24], ['rock', 770, -674, 28], ['sand', -1677, 308, 24],
  ]);
  assert.equal(insideWorld({ x: -2000, z: 2000 }), true);
  assert.equal(insideWorld({ x: -2000.01, z: 0 }), false);
  assert.equal(insideWorld({ x: NaN, z: 0 }), false);
  for (const island of WORLD.islands) assert.equal(insideWorld(island.berth), true, island.id);
});

test('每座泊位的船身和向海出港方向都有实际水深余量', async () => {
  const { WORLD, isShoreHazard } = await worldModule();
  for (const { id, berth } of WORLD.islands) {
    for (const along of [-BOAT_LENGTH / 2, 0, BOAT_LENGTH / 2, 10, 20]) {
      const x = berth.x + Math.sin(berth.heading) * along;
      const z = berth.z + Math.cos(berth.heading) * along;
      assert.equal(isShoreHazard({ x, z }), false, `${id} ${along} 格`);
      assert.ok(groundHeightAt(x, z, WORLD.islands) <= -BOAT_SAFE_DEPTH, `${id} ${along} 格水深`);
    }
  }
  assert.equal(isShoreHazard({ x: -22, z: 17 }), true);
  assert.equal(isShoreHazard({ x: 600, z: 300 }), false);
});

test('母港三条线分别有固定 ID 的首次发现物和鱼点', async () => {
  const { WORLD, insideWorld, isShoreHazard } = await worldModule();
  assert.deepEqual(WORLD.routes.map(r => r.to), ['coral', 'rock', 'sand']);
  const ids = new Set();
  for (const route of WORLD.routes) {
    assert.ok(route.sites.filter(site => site.discovery).length >= 4, route.to);
    assert.ok(route.sites.filter(site => site.kind === 'fish').length >= (route.to === 'coral' ? 3 : 2), route.to);
    for (const site of route.sites) {
      assert.equal(ids.has(site.id), false, site.id);
      ids.add(site.id);
      assert.equal(insideWorld(site), true, site.id);
      assert.equal(isShoreHazard(site), false, site.id);
    }
  }
});

test('岸线推出量与禁区判定一致：圈内给外法向和深度，圈外为空', async () => {
  const { WORLD, isShoreHazard, shorePush } = await worldModule();
  assert.equal(shorePush({ x: 600, z: 300 }), null);
  for (const island of WORLD.islands) {
    const center = shorePush(island);
    assert.ok(center && center.depth > 10, `${island.id} 岛心在禁入圈内`);
    for (let a = 0; a < Math.PI * 2; a += Math.PI / 16) {
      const p = { x: island.x + Math.cos(a) * island.radius * 1.15, z: island.z + Math.sin(a) * island.radius * 1.15 };
      const push = shorePush(p);
      assert.equal(!!push, isShoreHazard(p), `${island.id} ${a.toFixed(2)}`);
      if (push) assert.ok(push.depth > 0 && Math.abs(Math.hypot(push.nx, push.nz) - 1) < 1e-9);
    }
  }
});
