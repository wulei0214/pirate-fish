import { createIslandOutline, ISLAND_SHORE } from '../game/scene-art.js';
import { currentWish } from './voyage.js';
import { bearing, compassPoint, degrees, directions as DIRECTIONS, WORLD } from './world.js';
import { GIFTS, SUPPLIES } from './rules-config.js';

const WIDTH = 640, HEIGHT = 384, SCALE = .069;
const EDGE_SLOTS = [[320, 58], [554, 58], [554, 186], [554, 313], [320, 319], [85, 269], [85, 186], [85, 58]];
const SERVICES = { home: '补给 · 修船', coral: '食物·淡水', rock: '舱容·船壳', sand: '船灯·帆' };
const SITE_NAMES = { fish: '鱼点', reef: '礁石', float: '漂流点', wreck: '沉船' };
const HOME = WORLD.islands.find(i => i.id === 'home');
const PALETTES = {
  port: ['#d7b981', '#829461', '#4b7455', '#a2ae69'],
  coral: ['#e0c38b', '#a4bd76', '#6d9e77', '#b5c986'],
  rock: ['#b8aa8e', '#858777', '#646e69', '#aeb2a0'],
  sand: ['#e4c98d', '#b9b774', '#889c65', '#d5cc86'],
};
const rounded = n => Math.round(n * 100) / 100;
export const giftText = id => Object.entries(GIFTS[id]).map(([key, n]) =>
  key === 'kg' ? `鱼 ${n} 千克` : `${SUPPLIES[key].name} ${n}`).join('、');
const outline = (island, band) => `M${createIslandOutline(island.radius * band, island.seed, 48, island.type)
  // 世界比例下岛屿只有几像素；岛符同倍率放大，不移动岛心、不冒充精准海岸线。
  .map(({ x, z }) => `${rounded(x * SCALE * 8.7)} ${rounded(-z * SCALE * 8.7)}`).join('L')}Z`;

export function islandChartStatus(state, island) {
  return island.id === 'home' || state.friends.includes(island.id) ? 'official'
    : state.visited.includes(island.id) ? 'temporary' : null;
}

/** 只返回已经允许在海图上出现的资料；未发现目标只输出一个八方位值。 */
export function buildVisualChart(state) {
  const { boat, found } = state;
  const visible = i => islandChartStatus(state, i);
  const known = WORLD.islands.filter(visible);
  const places = WORLD.sites.filter(p => p.kind === 'fish' ? state.fishDays[p.id] : p.discovery && found.includes(p.id));
  // 只按已知点选比例，避免从缩放反推出未知岛的坐标。
  const extent = [boat, ...known, ...places];
  const scale = [.32, .16, SCALE].find(k => extent.every(p => Math.abs(p.x*k) <= 175 && Math.abs(p.z*k) <= 112)) ?? SCALE;
  const project = ({x,z}) => ({ x: rounded(320+x*scale), y: rounded(185-z*scale) });
  const islands = known.map(i => {
    const light = visible(i) === 'official';
    const base = { ...project(i), shore: outline(i, ISLAND_SHORE.shoreBeach), side: i.x < 0 ? -1 : 1,
      distance: Math.round(Math.hypot(boat.x-i.x,boat.z-i.z)) };
    if (!light) return { ...base, kind: 'temporary', name: '临时岛位', light, service: `交付：${giftText(i.id)}` };
    return {
      ...base, kind: 'official', home: i === HOME, name: i.name, service: SERVICES[i.id], light, palette: PALETTES[i.type],
      layers: [1.48, 1.24, ISLAND_SHORE.shoreWet, ISLAND_SHORE.shoreInner, ISLAND_SHORE.shoreMeadow].map(band => outline(i, band)),
    };
  });
  const sites = places.map(p => ({ ...project(p), kind: p.kind }));
  const target = WORLD.islands.find(i => i.id === currentWish(state)?.at && !visible(i));
  const clue = target ? compassPoint(degrees(bearing(boat, target))) : null;
  const atBerth = boat.x === HOME.berth.x && boat.z === HOME.berth.z;
  const homeBerth = { ...project(HOME.berth), direction: state.docked === 'home' || atBerth ? null : compassPoint(degrees(bearing(boat, HOME.berth))) };
  return { islands, sites, scale, boat: { ...project(boat), heading: degrees(boat.heading) }, homeBerth, clue };
}

const translate = (x, y) => `translate(${rounded(x)} ${rounded(y)})`;
const text = (value, x, y, { size = 13, color = '#f4f0dc', anchor = 'start', weight = 500, halo = false } = {}) =>
  `<text x="${x}" y="${y}" text-anchor="${anchor}" style="font-size:${size}px;fill:${color};font-weight:${weight}"
    ${halo ? 'paint-order="stroke" stroke="#102d43" stroke-width="3.5" stroke-linejoin="round"' : ''}>${value}</text>`;
const line = (x1, y1, x2, y2) => `M${x1} ${y1}L${x2} ${y2}`;
const ticks = [
  ...Array.from({ length: 30 }, (_, i) => {
    const x = 30 + i * 20, d = i % 5 === 0 ? 7 : 3;
    return line(x, 48, x, 48 + d) + line(x, 336, x, 336 - d);
  }),
  ...Array.from({ length: 15 }, (_, i) => {
    const y = 51 + i * 20, d = i % 5 === 0 ? 7 : 3;
    return line(21, y, 21 + d, y) + line(619, y, 619 - d, y);
  }),
].join('');
const grid = [
  ...Array.from({ length: 17 }, (_, i) => line(44 + i * 34.5, 48, 44 + i * 34.5, 336)),
  ...Array.from({ length: 8 }, (_, i) => line(22, 65 + i * 34.5, 618, 65 + i * 34.5)),
].join('');
const waves = Array.from({ length: 35 }, (_, i) => {
  const x = 42 + (i % 7) * 80 + (i * 17 % 27), y = 65 + Math.floor(i / 7) * 53 + (i * 13 % 19);
  return `M${x} ${y}q4-3 8 0t8 0m-11 4q4-2.5 8 0t7 0`;
}).join('');

function compassRose() {
  const rays = Array.from({ length: 8 }, (_, i) => {
    const length = i % 2 ? 19 : 28;
    return `<g transform="rotate(${i * 45})"><path d="M0-${length}L5 0 0 4-5 0Z" fill="#173d47" stroke="#e6bc75" stroke-width=".65"/><path d="M0-${length}L0 4-5 0Z" fill="${i ? '#a68b62' : '#fbe0a3'}"/></g>`;
  }).join('');
  return `<g transform="translate(572 245) scale(.82)">
    <circle r="31" fill="#122c44" fill-opacity=".92" stroke="#c5a474"/><circle r="25" fill="none" stroke="#ddc598" stroke-opacity=".66" stroke-dasharray="1 2"/>
    ${rays}<circle r="2.5" fill="#efdba8"/>
    ${[['北', 0, -36], ['东', 41, 4], ['南', 0, 45], ['西', -41, 4]].map(([label, x, y]) => text(label, x, y, { size: 12, anchor: 'middle', weight: 650 })).join('')}
  </g>`;
}

function scaleBar(scale) {
  const units = scale === SCALE ? 1000 : scale === .16 ? 500 : 250;
  const scaleLength = scale * units;
  return `<g transform="translate(41 302)">
  ${text('比例尺', 0, -2, { size: 11, color: '#bfd1c4' })}
  <path d="M0 5H${scaleLength}V11H0Z" fill="#103340" stroke="#dbc18d"/><path d="M0 5H${scaleLength / 2}V11H0Z" fill="#dbc18d"/>
  ${text('0', 0, 25, { size: 11 })}${text(`${units} 格`, scaleLength + 3, 25, { size: 11, anchor: 'end' })}
</g>`;
}

function background(id) {
  return `<defs>
    <radialGradient id="${id}-sea" cx="44%" cy="40%" r="76%"><stop stop-color="#2b5975"/><stop offset=".66" stop-color="#19405e"/><stop offset="1" stop-color="#112b45"/></radialGradient>
    <pattern id="${id}-grain" width="17" height="13" patternUnits="userSpaceOnUse"><path d="M2 1h1m7 3h2m-7 5h3m5 2h1M1 11h1m13-10h1" stroke="#cff8ee" stroke-opacity=".085" stroke-width=".6"/></pattern>
  </defs>
  <rect x="2" y="2" width="636" height="380" rx="10" fill="#10283e" stroke="#ac8860" stroke-width="2"/>
  <rect x="21" y="48" width="598" height="288" rx="3" fill="url(#${id}-sea)" stroke="#7195a5" stroke-opacity=".6"/>
  <rect x="22" y="49" width="596" height="286" fill="url(#${id}-grain)"/>
  <path d="${grid}" fill="none" stroke="#accecf" stroke-opacity=".24" stroke-width=".7" stroke-dasharray="2 4"/>
  <path d="${waves}" fill="none" stroke="#b0d7d2" stroke-width=".8" stroke-opacity=".19" stroke-linecap="round"/>
  <path d="${ticks}" fill="none" stroke="#c8bf9f" stroke-opacity=".60" stroke-width=".8"/>
  ${compassRose()}`;
}

function drawIsland({ x, y, shore, layers, palette, name, service, side, light, home, distance }) {
  const [sand, outer, green, meadow] = palette ?? [];
  const [swell, shoal, wet, inner, high] = layers ?? [];
  const body = light ? `
    <path d="${swell}" fill="none" stroke="#a8c7aa" stroke-opacity=".38" stroke-dasharray="1 2"/>
    <path d="${shoal}" fill="#4e9695" fill-opacity=".58" stroke="#8fc7be" stroke-width=".65"/>
    <path d="${shore}" fill="${sand}" stroke="#f9dda2" stroke-width=".85"/>
    <path d="${wet}" fill="${outer}" stroke="#9b875e" stroke-width=".45"/>
    <path d="${inner}" fill="${green}" stroke="#d3cf9f" stroke-width=".5"/>
    <path d="${high}" fill="${meadow}" stroke="#385c50" stroke-width=".6"/>
    <path d="M-8 1l4-5 3 2 3-4 5 6M-5 4l3-2 3 1 3-2 4 2" fill="none" stroke="#f6e8b8" stroke-width=".65" stroke-opacity=".68"/>`
    : `<path d="${shore}" fill="#849598" fill-opacity=".66" stroke="#c4d0ce" stroke-width="1.15" stroke-dasharray="3 2"/>`;
  const labelOffset = 27 * side, anchor = side < 0 ? 'end' : 'start';
  return `<g transform="${translate(x, y)}" data-chart-island="${light ? 'official' : 'temporary'}">
    ${body}${light ? `<g data-chart-beacon transform="translate(${side * 16} -15)"><title>灯已点亮</title>
      <circle r="8" fill="#ebbf6a" fill-opacity=".22"/><path d="M0-8V-5M6-5L4-3M-6-5L-4-3M-8 0H-5M5 0H8" stroke="#f1cb76" stroke-linecap="round"/>
      <path d="M-3 5L-2-2 0-4 2-2 3 5Z" fill="#fff0ba" stroke="#513c2c" stroke-width=".8"/><path d="M-1-1H1" stroke="#b3723c" stroke-width="1.4"/>
    </g>` : ''}
    ${text(home ? '主港岛 · 母港' : name, labelOffset, -12, { size: home ? 17 : 16, color: light ? '#ffdfa2' : '#e3ebed', anchor, weight: 750, halo: true })}
    ${text(service, labelOffset, 10, { size: 13, color: light ? '#f1debb' : '#dce6e9', anchor, halo: true })}
    ${text(`${light ? '' : '待交付 · '}${distance} 格`, labelOffset, 28, { size: 12, color: '#c3dce0', anchor, halo: true })}
  </g>`;
}

const siteGlyph = {
  fish: '<path d="M-5 0Q-2-5 3-1L6-3V3L3 1Q-2 5-5 0Z" fill="#7ae1de"/><circle cx="-2" cy="-.5" r=".8"/>',
  reef: '<path d="M-4 3L-2-2 0-1 2-4 4 3ZM-5 5H5" fill="#dbac82" stroke="#ffe0aa" stroke-width=".75"/>',
  float: '<path d="M0-4L4 0 0 4-4 0Z" fill="#86d7c5" stroke="#e0fff1" stroke-width=".75"/><circle r="1.1" fill="#18414b"/>',
  wreck: '<path d="M-5 0H5L3 3H-2ZM0 0V-4L3-2" fill="#e7c78f" stroke="#ffe8b9" stroke-width=".75"/>',
};
const shipGlyph = '<path d="M0-13L8 8 0 4-8 8Z" fill="#ffdb83" stroke="#18293a" stroke-width="1.5" stroke-linejoin="round"/><path d="M0-11V4L7 7Z" fill="#fff2c8"/>';
const berthGlyph = '<path d="M0-6V5m-5-5h10M-6 3l1 2q5 5 10 0l1-2" fill="none" stroke="#ffdf9b" stroke-width="1.45" stroke-linecap="round"/><circle cy="-6" r="1.8" fill="#1a344b" stroke="#ffdf9b" stroke-width="1.2"/>';
const beaconGlyph = '<path d="M-4 5L-3-3 0-6 3-3 4 5Z" fill="#fff0c2"/><path d="M-8-2H-5M5-2H8M0-9V-7" stroke="#f5c577" stroke-linecap="round"/>';

function drawBoat(boat, islands, docked, moving) {
  const island = islands.find(i => Math.hypot(boat.x - i.x, boat.y - i.y) < 43);
  const side = island ? -island.side : 1;
  const labelX = boat.x + side * 33, labelY = boat.y + (boat.y < 72 ? 24 : -20);
  return `<g data-chart-boat-label transform="${translate(labelX, labelY)}">
    <rect x="-18" y="-10" width="36" height="18" rx="3" fill="#122b40" stroke="#ffda87" stroke-opacity=".75"/>
    ${text('本船', 0, 4, { size: 12, color: '#ffe7ae', anchor: 'middle', weight: 750 })}
  </g>
  <g data-chart-boat transform="${translate(boat.x, boat.y)} rotate(${rounded(boat.heading)})"><title>${docked ? '本船已停泊' : '本船航向'}</title>
    ${moving ? '<path d="M-4 9Q-8 13-10 18M4 9Q8 13 10 18M0 11v7" fill="none" stroke="#d9f7ee" stroke-opacity=".7" stroke-linecap="round"/>' : ''}
    <circle r="11" fill="#122e48" stroke="#ffda87" stroke-width="1.4"/><circle r="15" fill="none" stroke="#ffda87" stroke-opacity=".38"/>
    ${shipGlyph}
  </g>`;
}

function drawBerth({ x, y }) {
  return `<g data-chart-home-berth transform="${translate(x, y)}"><title>母港泊位</title>
    <path d="M0 0v22l15 8h5" fill="none" stroke="#ffdf9b" stroke-width=".9" stroke-dasharray="2 2"/>
    <circle r="2.6" fill="#102b42" stroke="#ffdf9b"/>
    <g transform="translate(49 30)"><rect x="-28" y="-10" width="72" height="20" rx="4" fill="#152f45" stroke="#c6a473"/>
      <g transform="translate(-18 0)">${berthGlyph}</g>
      ${text('母港泊位', -7, 4, { size: 12, color: '#ffe6ad', weight: 700 })}
    </g>
  </g>`;
}

function drawSites(sites, islands, boat, berth) {
  // 给附近已发现地点的图签错层，细引线始终落在该地点的真实投影上。
  const used = [boat];
  return sites.map(({ x, y, kind }) => {
    let labelY = y;
    for (const offset of [0, 18, -18, 36, -36, 54, -54, 72, -72]) {
      const candidate = y + offset;
      if (candidate < 58 || candidate > 325 || used.some(p => Math.hypot(x - p.x, candidate - p.y) < 18)
        || islands.some(i => Math.abs(x - i.x) < 25 && Math.abs(candidate - i.y) < 25)
        || (x > berth.x + 12 && x < berth.x + 101 && Math.abs(candidate - berth.y - 30) < 17)) continue;
      labelY = candidate;
      break;
    }
    used.push({ x, y: labelY });
    const leader = labelY === y ? '' : `<path d="${line(x, y, x, labelY)}" stroke="#d8cea8" stroke-opacity=".76" stroke-dasharray="1.5 2"/><circle cx="${x}" cy="${y}" r="1.2" fill="#f4d99e"/>`;
    return `<g data-chart-site="${kind}"><title>${SITE_NAMES[kind]}</title>${leader}<g transform="${translate(x, labelY)}"><circle r="8" fill="#143349" stroke="${kind === 'fish' ? '#8eeadf' : '#bbd1d3'}" stroke-opacity=".75" stroke-width=".9"/>${siteGlyph[kind]}</g></g>`;
  }).join('');
}

function edgeClue(direction) {
  if (!direction) return '';
  const i = DIRECTIONS.indexOf(direction), [x, y] = EDGE_SLOTS[i];
  return `<g data-chart-clue="${direction}" transform="${translate(x, y)}">
    <rect x="-56" y="-10" width="112" height="22" rx="4" fill="#162e45" stroke="#edc47c" stroke-dasharray="3 2"/>
    <path d="M0-5L4 3 0 1-4 3Z" fill="#f7ca80" transform="translate(-44 1) rotate(${i * 45})"/>
    ${text(`目标线索 · ${direction}`, 7, 6, { size: 12, color: '#ffdf9b', anchor: 'middle', weight: 700 })}
  </g>`;
}

function navigation(heading, homeText, clue) {
  const cards = [[168, 124, `本船朝${heading}`, '#fff0c4'], [301, 136, homeText, '#ffda8c'],
    [446, 173, clue ? `目标大致在${clue}` : '无新方向线索', '#bbd4df']];
  return `${text('近航海图', 23, 24, { size: 18, color: '#f7ebc9', weight: 750 })}
    ${text('北向上', 101, 24, { size: 11, color: '#bbd4df' })}
    ${cards.map(([x, width, value, color]) => `<g><rect x="${x}" y="7" width="${width}" height="21" rx="4" fill="#1b3951" stroke="${color}" stroke-opacity=".37"/>
      ${text(value, x + width / 2, 22, { size: 14, color, anchor: 'middle', weight: 700 })}</g>`).join('')}`;
}

function legend() {
  const entries = [[33, '本船', `<g transform="scale(.68)">${shipGlyph}</g>`], [89, '母港泊位', berthGlyph], [173, '建交·灯亮', beaconGlyph],
    [265, '临时岛位', '<path d="M-6-2L-2-5 5-4 6 2 2 4-5 3Z" fill="#829397" stroke="#d5dfdd" stroke-dasharray="2 1"/>'],
    [374, '鱼点', siteGlyph.fish], [427, '礁石', siteGlyph.reef], [480, '沉船', siteGlyph.wreck], [533, '漂流点', siteGlyph.float]];
  return `<path d="M21 343H619V376H21Z" fill="#10283e"/>
    <path d="M348 344v28" fill="none" stroke="#92abbb" stroke-opacity=".5"/>
    ${text('航行标记', 25, 353, { size: 10, color: '#aac4d4', weight: 700 })}
    ${text('已发现地点', 365, 353, { size: 10, color: '#aac4d4', weight: 700 })}
    ${entries.map(([x, label, symbol]) => `<g transform="${translate(x, 366)}">${symbol}${text(label, 12, 4, { size: 12, color: '#edf3ed', weight: 600 })}</g>`).join('')}`;
}

function drawChart(state, id) {
  const { islands, sites, boat, homeBerth, clue, scale } = buildVisualChart(state);
  const heading = compassPoint(boat.heading);
  const homeText = homeBerth.direction ? `返港向${homeBerth.direction}` : state.docked === 'home' ? '已在母港' : '船在母港泊位';
  const reads = ['已知海图，北向上', `本船朝${heading}`, homeText,
    ...islands.map(i => i.light ? `${i.name}，${i.service}，灯已点亮` : `临时岛位，尚未建交，需交付${i.service}`),
    ...new Set(sites.map(p => SITE_NAMES[p.kind])), ...(clue ? [`${clue}方线索`] : [])];
  return `<svg xmlns="http://www.w3.org/2000/svg" class="visual-chart" viewBox="0 0 ${WIDTH} ${HEIGHT}"
    role="img" aria-label="${reads.join('；')}" font-family="'Microsoft YaHei UI', 'PingFang SC', sans-serif">
    ${background(id)}${navigation(heading, homeText, clue)}${scaleBar(scale)}${edgeClue(clue)}${islands.map(drawIsland).join('')}${drawSites(sites, islands, boat, homeBerth)}
    ${drawBerth(homeBerth)}${drawBoat(boat, islands, state.docked, !state.docked && state.boat.speed > 0)}
    ${legend()}
  </svg>`;
}

/** 可离线渲染的单张 SVG；直接挂入页面时使用 createVisualChart，避免多张图的 defs 同名。 */
export const renderVisualChart = state => drawChart(state, 'visual-chart');

let nextId = 0;
/** 接受现有航次状态，返回独立 SVGSVGElement，不注册监听、不修改状态。 */
export function createVisualChart(state) {
  const template = document.createElement('template');
  template.innerHTML = drawChart(state, `visual-chart-${nextId++}`);
  return template.content.firstElementChild;
}
