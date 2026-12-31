import assert from 'node:assert/strict';
import test from 'node:test';
import { createVoyage } from '../src/career-v2/voyage.js';
import { WORLD, WORLD_BOUNDS } from '../src/career-v2/world.js';
import { createIslandOutline, ISLAND_SHORE } from '../src/game/scene-art.js';

const chartModule = import('../src/career-v2/visual-chart.js').catch(error => {
  if (error.code !== 'ERR_MODULE_NOT_FOUND' || !error.url?.endsWith('/src/career-v2/visual-chart.js')) throw error;
  return {};
});
async function chart() {
  const api = await chartModule;
  assert.equal(typeof api.createVisualChart, 'function', '应有可挂载的 SVG 海图入口');
  return api;
}

test('新航次只画母港与一条粗方向线索；同扇区不同精确方位共用边框槽位', async () => {
  const { buildVisualChart, renderVisualChart } = await chart();
  const state = createVoyage(17);
  const secondPosition = { ...state, boat: { ...state.boat, x: 35, z: 113 } };
  const first = buildVisualChart(state);
  assert.deepEqual(first.islands.map(i => i.name), ['主港岛']);
  assert.deepEqual(first.sites, []);
  assert.equal(first.clue, '东');
  assert.equal(buildVisualChart(secondPosition).clue, '东');
  const markup = renderVisualChart(state);
  assert.match(markup, /viewBox="0 0 \d+ \d+"/);
  assert.match(markup, /已知海图，北向上/);
  assert.doesNotMatch(markup, /珊瑚环礁|岩脊岛|棕榈沙洲|\b(?:coral|rock|sand)\b|\b420\b/);
  const edgeClue = html => html.match(/<g data-chart-clue="[^"]+"[\s\S]*?<\/g>/)?.[0];
  assert.ok(edgeClue(markup));
  assert.equal(edgeClue(markup), edgeClue(renderVisualChart(secondPosition)));
});

test('仅靠近不登记岛位，已靠泊显示匿名灰岸，建交才出现正式岛名、服务和灯标', async () => {
  const { buildVisualChart, renderVisualChart } = await chart();
  const state = createVoyage(18);
  const coral = WORLD.islands.find(i => i.id === 'coral');
  state.boat = { ...state.boat, ...coral.berth };
  assert.equal(buildVisualChart(state).islands.length, 1);
  state.visited.push('coral');
  const temporary = buildVisualChart(state);
  assert.equal(temporary.clue, null);
  assert.equal(temporary.islands[1].kind, 'temporary');
  assert.ok(temporary.islands[1].shore.startsWith('M'));
  assert.match(renderVisualChart(state), /临时岛位/);
  assert.match(renderVisualChart(state), /交付：鱼 8 千克/);
  assert.doesNotMatch(renderVisualChart(state), /珊瑚环礁|食物·淡水/);
  assert.equal((renderVisualChart(state).match(/data-chart-beacon/g) ?? []).length, 1);
  state.friends.push('coral');
  const official = buildVisualChart(state).islands[1];
  assert.equal(official.kind, 'official');
  assert.equal(official.name, '珊瑚环礁');
  assert.equal(official.shore, temporary.islands[1].shore);
  assert.equal(official.light, true);
  assert.match(renderVisualChart(state), /珊瑚环礁/);
  assert.match(renderVisualChart(state), /食物·淡水/);
  assert.equal((renderVisualChart(state).match(/data-chart-beacon/g) ?? []).length, 2);
});

test('小地图同样按发现状态显示，建交才显示灯光颜色', async () => {
  const { islandChartStatus } = await chart();
  const s = createVoyage(7);
  const [home, coral, rock] = WORLD.islands;
  assert.equal(islandChartStatus(s, home), 'official');
  assert.equal(islandChartStatus(s, coral), null);
  s.visited.push(coral.id);
  assert.equal(islandChartStatus(s, coral), 'temporary');
  s.friends.push(rock.id);
  assert.equal(islandChartStatus(s, rock), 'official');
});

test('岛符分层沿用世界岛形和参数，不把四岛画成相同的圆形图钉', async () => {
  const { buildVisualChart } = await chart();
  const state = createVoyage(19);
  state.friends = ['coral', 'rock', 'sand'];
  const { islands, clue } = buildVisualChart(state);
  assert.equal(clue, null);
  assert.equal(new Set(islands.map(i => i.shore)).size, 4);
  for (const [index, known] of islands.entries()) {
    const island = WORLD.islands[index];
    const worldPoints = createIslandOutline(island.radius * ISLAND_SHORE.shoreBeach, island.seed, 48, island.type);
    const chartPoints = [...known.shore.matchAll(/[-\d.]+/g)].map(m => Number(m[0]));
    const scale = chartPoints[0] / worldPoints[0].x;
    assert.ok(scale > 0);
    for (const [p, { x, z }] of worldPoints.entries()) {
      assert.ok(Math.abs(chartPoints[p * 2] - x * scale) <= .06);
      assert.ok(Math.abs(chartPoints[p * 2 + 1] + z * scale) <= .06);
    }
    assert.ok(known.layers.length >= 3);
  }
});

test('仅记录已揭晓的非岛屿发现，不加鱼点、海鸟、未发现的沉船路线', async () => {
  const { buildVisualChart, renderVisualChart } = await chart();
  const state = createVoyage(21);
  state.found = ['coral-reef-2', 'coral-float-3', 'coral-fish-1', 'rock-birds-4', 'missing', 'coral-reef-2'];
  assert.deepEqual(buildVisualChart(state).sites.map(s => s.kind), ['reef', 'float']);
  const markup = renderVisualChart(state);
  assert.equal((markup.match(/data-chart-site=/g) ?? []).length, 2);
  assert.doesNotMatch(markup, /data-chart-site="(?:fish|birds|wreck)"/);
});

test('北上东右且两轴等比，本船航向用顺时针角，绘图不改状态', async () => {
  const { buildVisualChart, renderVisualChart } = await chart();
  const state = createVoyage(22);
  const here = (x, z, heading) => buildVisualChart({ ...state, boat: { x, z, heading } }).boat;
  const origin = here(0, 0, 0), north = here(0, 100, 0), east = here(100, 0, Math.PI / 2);
  assert.equal(north.x, origin.x);
  assert.equal(east.y, origin.y);
  assert.ok(north.y < origin.y && east.x > origin.x);
  assert.ok(Math.abs((origin.y - north.y) - (east.x - origin.x)) < .02);
  assert.deepEqual([origin.heading, east.heading, here(0, 0, Math.PI).heading, here(0, 0, -Math.PI / 2).heading], [0, 90, 180, 270]);
  const snapshot = structuredClone(state);
  Object.freeze(state.boat); Object.freeze(state.visited); Object.freeze(state.friends); Object.freeze(state.found); Object.freeze(state);
  assert.match(renderVisualChart(state), /data-chart-boat[^>]+rotate\(90\)/);
  assert.deepEqual(state, snapshot);
});

test('返港入口落在实际泊位而非岛心，指向与本船航向分别显示', async () => {
  const { buildVisualChart, renderVisualChart } = await chart();
  const state = createVoyage(22);
  const [home] = WORLD.islands;
  const atHome = buildVisualChart(state);
  assert.match(renderVisualChart(state), /已在母港/);
  assert.deepEqual([atHome.homeBerth.x, atHome.homeBerth.y], [atHome.boat.x, atHome.boat.y]);
  assert.match(renderVisualChart({ ...state, docked: null }), /船在母港泊位/);
  const sailing = { ...state, docked: null, boat: { x: 130, z: home.berth.z, heading: 0 } };
  const { homeBerth, islands, scale } = buildVisualChart(sailing);
  assert.notEqual(homeBerth.x, islands[0].x);
  assert.ok(Math.abs(homeBerth.x - (320 + home.berth.x * scale)) < .01);
  assert.equal(homeBerth.direction, '西');
  const markup = renderVisualChart(sailing);
  assert.match(markup, /本船朝北/);
  assert.match(markup, /返港向西/);
  assert.match(markup, /data-chart-home-berth[^>]+>/);
  assert.match(markup, /母港泊位/);
  assert.doesNotMatch(markup, /role="button"|<a\s/);
});

test('船位、粗方向线索与已知地点各有清晰的海图标注', async () => {
  const { renderVisualChart } = await chart();
  const state = createVoyage(22);
  state.fishDays['coral-fish-1'] = { day: 1, caught: 0 };
  state.found = ['coral-reef-2', 'coral-float-3', 'coral-wreck-5'];
  const markup = renderVisualChart(state);
  assert.match(markup, /data-chart-boat-label[^>]*>[\s\S]*?>本船</);
  assert.match(markup, /data-chart-clue="东"[^>]*>[\s\S]*?目标线索/);
  for (const [kind, label] of [['fish', '鱼点'], ['reef', '礁石'], ['float', '漂流点'], ['wreck', '沉船']]) {
    assert.match(markup, new RegExp(`data-chart-site="${kind}"[^>]*>\\s*<title>${label}</title>`));
  }
  assert.match(markup, /航行标记/);
  assert.match(markup, /已发现地点/);
});

test('船出现在四个世界角时不会被裁掉，港岛仍在同一张图上', async () => {
  const { buildVisualChart, renderVisualChart } = await chart();
  const state = createVoyage(23);
  const [, width, height] = renderVisualChart(state).match(/viewBox="0 0 (\d+) (\d+)"/);
  const { minX, maxX, minZ, maxZ } = WORLD_BOUNDS;
  for (const x of [minX, maxX]) for (const z of [minZ, maxZ]) {
    const { boat, islands } = buildVisualChart({ ...state, boat: { x, z, heading: 0 } });
    for (const marker of [boat, ...islands]) {
      assert.ok(marker.x >= 20 && marker.x <= +width - 20);
      assert.ok(marker.y >= 20 && marker.y <= +height - 20);
    }
  }
});
