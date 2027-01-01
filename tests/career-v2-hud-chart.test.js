import assert from 'node:assert/strict';
import test from 'node:test';
import { createVoyage } from '../src/career-v2/voyage.js';
import { WORLD, WORLD_BOUNDS } from '../src/career-v2/world.js';
import { buildVisualChart, createVisualChart, renderVisualChart } from '../src/career-v2/visual-chart.js';

test('向西找沙洲时，西侧线索框避开最靠左的本船', () => {
  const s = createVoyage(17);
  s.docked = null;
  s.wish = { index: 2, taken: false };
  s.visited = ['home','coral','rock'];
  s.friends = ['coral','rock'];
  Object.assign(s.boat, { x: -1090, z: 75 });
  const chart = buildVisualChart(s);
  assert.equal(chart.clue, '西');
  const slot = renderVisualChart(s).match(/data-chart-clue="西" transform="translate\(([\d.]+) [\d.]+\)"><rect x="(-[\d.]+)"[^>]*width="([\d.]+)"/);
  assert.ok(slot);
  assert.ok(+slot[1] + +slot[2] + +slot[3] < chart.boat.x - 15);
});

test('已取得心愿物时撤下过期的下一岛线索，含图签、标题和读屏文本', () => {
  const state = createVoyage(17);
  state.friends = ['coral'];
  state.wish = { index: 1, taken: false };
  assert.equal(buildVisualChart(state).clue, '东南');
  state.wish.taken = true;
  assert.equal(buildVisualChart(state).clue, null);
  const svg = renderVisualChart(state);
  assert.doesNotMatch(svg, /data-chart-clue|目标大致在|方线索|岩脊岛/);
  assert.match(svg, /珊瑚环礁/);
});

test('四岛和全部地点按真实坐标落图；靠泊、世界四角与长交付图签不重叠', () => {
  const state = createVoyage(23);
  state.visited = ['coral', 'rock', 'sand'];
  state.found = WORLD.sites.map(p => p.id);
  for (const site of WORLD.sites.filter(p => p.kind === 'fish')) state.fishDays[site.id] = { day: 1, caught: 0 };
  const { minX, maxX, minZ, maxZ } = WORLD_BOUNDS;
  const corners = [minX, maxX].flatMap(x => [minZ, maxZ].map(z => ({ x, z })));
  for (const pos of [...WORLD.islands.map(i => i.berth), ...corners, { x: -304, z: -870 }, { x: -304, z: -1130 }]) {
    Object.assign(state.boat, pos);
    state.docked = WORLD.islands.find(i => i.berth === pos)?.id ?? null;
    for (const friends of [state.visited, [], ['coral']]) {
      state.friends = friends;
      const svg = renderVisualChart(state);
      const chart = buildVisualChart(state);
      assert.equal((svg.match(/data-chart-site=/g) ?? []).length, 20);
      assert.equal((svg.match(/data-chart-beacon/g) ?? []).length, 1 + friends.length);
      for (const { x, y } of chart.sites) {
        assert.ok(svg.includes(`M${x} ${y}L`) || svg.includes(`translate(${x} ${y})`), '地点引线或图标必须落在真实位置');
      }
      const boxes = [];
      const markers = [...svg.matchAll(/<g transform="translate\(([-\d.]+) ([-\d.]+)\)" data-chart-island="\w+"[\s\S]*?<text x="([-\d.]+)" y="([-\d.]+)"[^>]*>(主港岛 · 母港|临时岛位|珊瑚环礁|岩脊岛|棕榈沙洲)<\/text>/g)];
      assert.equal(markers.length, 4);
      for (const [i, [, ax, ay, tx, ty]] of markers.entries()) {
        const island = chart.islands[i];
        assert.deepEqual([+ax, +ay], [island.x, island.y]);
        const x = +ax + +tx, y = +ay + +ty;
        const width = island.home ? 100 : island.light ? 68 : [0, 100, 171, 145][i];
        assert.ok(x - width / 2 > 20 && x + width / 2 < 620 && y > 46 && y + 47 < 342);
        for (const b of boxes) assert.ok(Math.abs(b.y - y) > 58 || Math.abs(b.x - x) > (b.width + width) / 2, '密集岛屿图签相交');
        boxes.push({ x, y, width });
      }
    }
  }
});

test('连续挂载时底纹、海面和灯光各用本图的定义，图例不算作已点亮的岛', t => {
  // Node 没有 HTMLTemplateElement；只接收实际挂载入口生成的整张 SVG。
  const previous = globalThis.document;
  t.after(() => { if (previous) globalThis.document = previous; else delete globalThis.document; });
  globalThis.document = { createElement: () => ({
    set innerHTML(value) { this.content = { firstElementChild: value }; },
  }) };
  const state = createVoyage(12);
  state.visited = ['coral'];
  const seen = new Set();
  for (let n = 0; n < 20; n++) {
    const svg = createVisualChart(state);
    const ids = [...svg.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
    const refs = [...svg.matchAll(/url\(#([^)]+)\)/g)].map(m => m[1]);
    assert.ok(svg.includes('<filter') && svg.includes('filter="url(#'), '灯光应当引用 SVG 滤镜');
    assert.deepEqual(new Set(refs), new Set(ids));
    for (const id of ids) { assert.ok(!seen.has(id)); seen.add(id); }
    assert.equal(svg.match(/data-chart-beacon/g)?.length, 1);
    assert.equal(svg.match(/data-chart-unknown/g)?.length, 1);
    assert.ok(!svg.includes('珊瑚环礁') && !svg.includes('食物·淡水'));
  }
});
