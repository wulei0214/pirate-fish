import { layoutChart } from './hud-chart-layout.js';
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
  // 固定的方向槽最远伸至 x=141；给半径 15 的船标和上下线索各留出间隔。
  const scale = [.32, .16, SCALE].find(k => extent.every(p => Math.abs(p.x*k) <= 160 && Math.abs(p.z*k) <= 98)) ?? SCALE;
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
  const wishIsland = state.wish.taken ? null : currentWish(state)?.at;
  const target = WORLD.islands.find(i => i.id === wishIsland && !visible(i));
  const clue = target ? compassPoint(degrees(bearing(boat, target))) : null;
  const atBerth = boat.x === HOME.berth.x && boat.z === HOME.berth.z;
  const homeBerth = { ...project(HOME.berth), direction: state.docked === 'home' || atBerth ? null : compassPoint(degrees(bearing(boat, HOME.berth))) };
  return { islands, sites, scale, boat: { ...project(boat), heading: degrees(boat.heading) }, homeBerth, clue };
}

const translate = (x, y) => `translate(${rounded(x)} ${rounded(y)})`;
const text = (value, x, y, { size = 13, color = '#FFF2DF', anchor = 'start', weight = 500, halo = false, family = 'ui' } = {}) =>
  `<text x="${x}" y="${y}" text-anchor="${anchor}" style="font-size:${size}px;fill:${color};font-weight:${weight};${family === 'num' ? 'font-family:Consolas,monospace;' : ''}"
    ${halo ? 'paint-order="stroke" stroke="#0D243B" stroke-width="3.5" stroke-linejoin="round"' : ''}>${value}</text>`;
const line = (x1, y1, x2, y2) => `M${x1} ${y1}L${x2} ${y2}`;

const borderTicks = [
  ...Array.from({ length: 30 }, (_, i) => { const x = 30 + i * 20, d = i % 5 === 0 ? 7 : 3; return line(x, 32, x, 32 + d) + line(x, 342, x, 342 - d); }),
  ...Array.from({ length: 15 }, (_, i) => { const y = 51 + i * 20, d = i % 5 === 0 ? 7 : 3; return line(21, y, 21 + d, y) + line(619, y, 619 - d, y); }),
].join('');
const grid = [
  ...Array.from({ length: 17 }, (_, i) => line(44 + i * 34.5, 32, 44 + i * 34.5, 342)),
  ...Array.from({ length: 8 }, (_, i) => line(22, 65 + i * 34.5, 618, 65 + i * 34.5)),
].join('');
const waves = Array.from({ length: 35 }, (_, i) => {
  const x = 42 + (i % 7) * 80 + (i * 17 % 27), y = 65 + Math.floor(i / 7) * 53 + (i * 13 % 19);
  return `M${x} ${y}q4-3 8 0t8 0m-11 4q4-2.5 8 0t7 0`;
}).join('');

function frame(id) {
  const corners = [[10, 2, 31, 2, 10, 2, 2, 10], [629, 2, 608, 2, 629, 2, 637, 10], [10, 381, 31, 381, 10, 381, 2, 373], [629, 381, 608, 381, 629, 381, 637, 373]];
  return `<defs>
    <radialGradient id="${id}-sea" cx="44%" cy="40%" r="76%"><stop stop-color="#244F6E"/><stop offset=".66" stop-color="#153A57"/><stop offset="1" stop-color="#0F2A44"/></radialGradient>
    <pattern id="${id}-grain" width="17" height="13" patternUnits="userSpaceOnUse"><path d="M2 1h1m7 3h2m-7 5h3m5 2h1M1 11h1m13-10h1" stroke="#CFE8F5" stroke-opacity=".08" stroke-width=".6"/></pattern>
    <filter id="${id}-glow" x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="2.2"/></filter>
  </defs>
  <rect x="2" y="2" width="636" height="380" rx="12" fill="#102A43" stroke="#E6B771" stroke-opacity=".72" stroke-width="1.2"/>
  <rect x="4.5" y="4.5" width="631" height="375" rx="10" fill="none" stroke="#FFF2DF" stroke-opacity=".08"/>
  ${corners.map(([x1, y1, x2, y2, x3, y3, x4, y4]) => `<path d="${line(x1, y1, x2, y2)}${line(x3, y3, x4, y4)}" stroke="#E6B771" stroke-opacity=".85" stroke-width="1.2" stroke-linecap="round"/>`).join('')}
  <rect x="21" y="32" width="598" height="310" rx="4" fill="url(#${id}-sea)" stroke="#7195A5" stroke-opacity=".5"/>
  <rect x="22" y="33" width="596" height="308" fill="url(#${id}-grain)"/>
  <path d="${grid}" fill="none" stroke="#ACCECF" stroke-opacity=".2" stroke-width=".7" stroke-dasharray="2 4"/>
  <path d="${waves}" fill="none" stroke="#B0D7D2" stroke-width=".8" stroke-opacity=".18" stroke-linecap="round"/>
  <path d="${borderTicks}" fill="none" stroke="#C8BF9F" stroke-opacity=".55" stroke-width=".8"/>`;
}

function compassRose() {
  const rays = Array.from({ length: 8 }, (_, i) => {
    const length = i % 2 ? 17 : 27;
    return `<g transform="rotate(${i * 45})"><path d="M0-${length}L4.5 0 0 3.5-4.5 0Z" fill="${i % 2 ? '#27405A' : '#E6B771'}" stroke="${i % 2 ? '#B9CBDB' : '#FFE3A5'}" stroke-width=".6"/><path d="M0-${length}L0 3.5-4.5 0Z" fill="${i % 2 ? '#1A2F46' : '#C98B3A'}"/></g>`;
  }).join('');
  return `<g transform="translate(572 245) scale(.86)" data-chart-rose>
    <circle r="33" fill="#0C1B2D" stroke="#E6B771" stroke-width="1.6"/><circle r="28.5" fill="#142D49" stroke="#FFF0C2" stroke-opacity=".3"/>
    <circle r="22" fill="none" stroke="#B9CBDB" stroke-opacity=".4" stroke-dasharray="1 3"/>${rays}<circle r="2.2" fill="#FFE3A5"/>
    ${[['北', 0, -40], ['东', 46, 4], ['南', 0, 50], ['西', -46, 4]].map(([label, x, y]) => text(label, x, y, { size: 12, anchor: 'middle', weight: 750, color: '#FFE3A5', halo: true })).join('')}
  </g>`;
}
function scaleBar(scale) {
  const units = scale === SCALE ? 1000 : scale === .16 ? 500 : 250, len = scale * units;
  return `<g transform="translate(41 302)" data-chart-scale>${text('比例尺', 0, -2, { size: 11, color: '#B9CBDB', weight: 600 })}
    <path d="M0 5H${len}V11H0Z" fill="#0D243B" stroke="#E6B771"/><path d="M0 5H${len / 2}V11H0Z" fill="#E6B771"/>
    ${text('0', 0, 25, { size: 11, family: 'num' })}${text(`${units} 格`, len + 3, 25, { size: 11, anchor: 'end', family: 'num' })}</g>`;
}
const siteGlyph = {
  fish: '<path d="M-5 0Q-2-5 3-1L6-3V3L3 1Q-2 5-5 0Z" fill="#7AE1DE"/><circle cx="-2" cy="-.5" r=".8" fill="#0D243B"/>',
  reef: '<path d="M-4 3L-2-2 0-1 2-4 4 3ZM-5 5H5" fill="#DBAC82" stroke="#FFE0AA" stroke-width=".75"/>',
  float: '<path d="M0-4L4 0 0 4-4 0Z" fill="#86D7C5" stroke="#E0FFF1" stroke-width=".75"/><circle r="1.1" fill="#18414B"/>',
  wreck: '<path d="M-5 0H5L3 3H-2ZM0 0V-4L3-2" fill="#E7C78F" stroke="#FFE8B9" stroke-width=".75"/>',
};
const shipGlyph = '<path d="M0-13L8 8 0 4-8 8Z" fill="#FFDB83" stroke="#18293A" stroke-width="1.5" stroke-linejoin="round"/><path d="M0-11V4L7 7Z" fill="#FFF2C8"/>';
const berthGlyph = '<path d="M0-6V5m-5-5h10M-6 3l1 2q5 5 10 0l1-2" fill="none" stroke="#FFDF9B" stroke-width="1.45" stroke-linecap="round"/><circle cy="-6" r="1.8" fill="#1A344B" stroke="#FFDF9B" stroke-width="1.2"/>';
const beaconGlyph = id => `<circle r="9" fill="#FFD98A" fill-opacity=".55" filter="url(#${id}-glow)"/>
  <path d="M-3.2 6L-2-2.5 0-4.5 2-2.5 3.2 6Z" fill="#FFF0BA" stroke="#513C2C" stroke-width=".8"/><path d="M-1.2-1H1.2" stroke="#B3723C" stroke-width="1.4"/>
  <path d="M0-8.5V-6.5M6-5.5L4.5-4M-6-5.5L-4.5-4M-8.5 0H-6.5M6.5 0H8.5" stroke="#FFE3A5" stroke-width="1" stroke-linecap="round"/>`;

function drawIsland(island, id, label, badge) {
  const { x, y, shore, layers, palette, name, service, light, home } = island;
  const [sand, outer, green, meadow] = palette ?? [];
  const [swell, shoal, wet, inner, high] = layers ?? [];
  const body = light ? `
    <path d="${swell}" fill="none" stroke="#A8C7AA" stroke-opacity=".38" stroke-dasharray="1 2"/>
    <path d="${shoal}" fill="#4E9695" fill-opacity=".55" stroke="#8FC7BE" stroke-width=".65"/>
    <path d="${shore}" fill="${sand}" stroke="#F9DDA2" stroke-width=".9"/>
    <path d="${wet}" fill="${outer}" stroke="#9B875E" stroke-width=".45"/>
    <path d="${inner}" fill="${green}" stroke="#D3CF9F" stroke-width=".5"/>
    <path d="${high}" fill="${meadow}" stroke="#385C50" stroke-width=".6"/>
    <path d="M-8 1l4-5 3 2 3-4 5 6M-5 4l3-2 3 1 3-2 4 2" fill="none" stroke="#F6E8B8" stroke-width=".65" stroke-opacity=".68"/>`
    : `<path d="${shore}" fill="#849598" fill-opacity=".6" stroke="#C4D0CE" stroke-width="1.2" stroke-dasharray="3 2"/>`;
  const tx = rounded(label.x - x), anchor = 'middle', top = rounded(label.y - y - 32);
  const badgeX = rounded(badge.x - x), badgeY = rounded(badge.y - y);
  const symbol = light ? `<title>灯已点亮</title>${beaconGlyph(id)}`
    : `<circle r="7" fill="#0D243B" stroke="#C4D0CE" stroke-dasharray="2 1.5"/>${text('?', 0, 3.5, { size: 10, anchor, weight: 750, color: '#C4D0CE' })}`;
  return `<g transform="${translate(x, y)}" data-chart-island="${light ? 'official' : 'temporary'}">
    <path d="${line(0, 0, tx, top + 25)}${line(0, 0, badgeX, badgeY)}" stroke="#d9ce9d" stroke-dasharray="2 2" opacity=".6"/>
    ${body}<g transform="${translate(badgeX, badgeY)}" ${light ? 'data-chart-beacon' : 'data-chart-unknown'}>${symbol}</g>
    ${text(home ? '主港岛 · 母港' : name, tx, top + 16, { size: home ? 17 : 16, color: light ? '#FFDFA2' : '#E3EBED', anchor, weight: 750, halo: true })}
    ${text(service, tx, top + 38, { size: 13, color: light ? '#F1DEBB' : '#DCE6E9', anchor, halo: true })}
    ${text(`${light ? '' : '待交付 · '}${island.distance} 格`, tx, top + 57, { size: 12, color: '#C3DCE0', anchor, halo: true, family: 'num' })}
  </g>`;
}
function drawBoat(boat, tag, docked, moving) {
  const {x:labelX,y:labelY} = tag;
  return `<path d="${line(boat.x,boat.y,labelX,labelY)}" stroke="#E6B771"/><g data-chart-boat-label transform="${translate(labelX, labelY)}"><rect x="-19" y="-10.5" width="38" height="21" rx="5" fill="#0D243B" stroke="#E6B771" stroke-opacity=".7"/>${text('本船', 0, 4, { size: 12, color: '#FFE7AE', anchor: 'middle', weight: 750 })}</g>
  <g data-chart-boat transform="${translate(boat.x, boat.y)} rotate(${rounded(boat.heading)})"><title>${docked ? '本船已停泊' : '本船航向'}</title>
    ${moving ? '<path d="M-4 9Q-8 12-9 15M4 9Q8 12 9 15M0 11v5" fill="none" stroke="#D9F7EE" stroke-opacity=".7" stroke-linecap="round"/>' : ''}
    <circle r="15" fill="#FFE3A5" fill-opacity=".12"/><circle r="11" fill="#142D49" stroke="#FFDA87" stroke-width="1.5"/><circle r="8" fill="none" stroke="#FFF2DF" stroke-opacity=".18" stroke-dasharray="1 3"/>
    ${shipGlyph}</g>`;
}
function drawBerth({ x, y }, tag) {
  return `<g data-chart-home-berth transform="${translate(x, y)}"><title>母港泊位</title>
    <path d="${line(0,0,tag.x-x,tag.y-y)}" fill="none" stroke="#FFDF9B" stroke-width=".9" stroke-dasharray="2 2"/><circle r="2.6" fill="#0D243B" stroke="#FFDF9B"/>
    <g transform="${translate(tag.x-x-8,tag.y-y)}"><rect x="-29" y="-10.5" width="74" height="21" rx="5" fill="#0D243B" stroke="#E6B771" stroke-opacity=".7"/><g transform="translate(-18 0)">${berthGlyph}</g>${text('母港泊位', -7, 4, { size: 12, color: '#FFE6AD', weight: 700 })}</g></g>`;
}
function drawSites(sites, points) {
  return sites.map(({ x, y, kind },i) => {
    const {x:labelX,y:labelY}=points[i];
    const leader = labelY === y && labelX === x ? '' : `<path d="${line(x, y, labelX, labelY)}" stroke="#D8CEA8" stroke-opacity=".76" stroke-dasharray="1.5 2"/><circle cx="${x}" cy="${y}" r="1.2" fill="#F4D99E"/>`;
    return `<g data-chart-site="${kind}"><title>${SITE_NAMES[kind]}</title>${leader}<g transform="${translate(labelX, labelY)}"><circle r="8.5" fill="#142F49" stroke="${kind === 'fish' ? '#8EEADF' : '#C6D7DA'}" stroke-opacity=".8" stroke-width=".9"/>${siteGlyph[kind]}</g></g>`;
  }).join('');
}
// 未发现目标：同扇区不同精确方位共用同一个边框槽，输出字节完全相同。
function edgeClue(direction) {
  if (!direction) return '';
  const i = DIRECTIONS.indexOf(direction), [x, y] = EDGE_SLOTS[i];
  return `<g data-chart-clue="${direction}" transform="${translate(x, y)}"><rect x="-56" y="-10.5" width="112" height="21" rx="5" fill="#0D243B" stroke="#E6B771" stroke-dasharray="3 2"/>
    <path d="M0-5L4 3 0 1-4 3Z" fill="#F7CA80" transform="translate(-44 1) rotate(${i * 45})"/>${text(`目标线索 · ${direction}`, 7, 4.5, { size: 12, color: '#FFDF9B', anchor: 'middle', weight: 700 })}</g>`;
}
function navigation(heading, homeText, clue) {
  const cards = [[168, 124, `本船朝${heading}`], [301, 136, homeText], [446, 173, clue ? `目标大致在${clue}` : '无新方向线索']];
  return `${text('近航海图', 23, 24, { size: 18, color: '#FFF2DF', weight: 750 })}${text('北向上', 101, 24, { size: 11, color: '#B9CBDB', weight: 600 })}
    ${cards.map(([x, width, value]) => `<g><rect x="${x}" y="7" width="${width}" height="21" rx="5" fill="#0D243B" stroke="#E6B771" stroke-opacity=".3"/>${text(value, x + width / 2, 22, { size: 13, color: '#FFE3A5', anchor: 'middle', weight: 700 })}</g>`).join('')}`;
}
function legend(id) {
  const entries = [[33, '本船', `<g transform="scale(.62)">${shipGlyph}</g>`], [89, '母港泊位', berthGlyph], [173, '建交·灯亮', `<g transform="scale(.8)">${beaconGlyph(id)}</g>`],
    [265, '临时岛位', '<path d="M-6-2L-2-5 5-4 6 2 2 4-5 3Z" fill="#829397" stroke="#D5DFDD" stroke-dasharray="2 1"/>'],
    [374, '鱼点', siteGlyph.fish], [427, '礁石', siteGlyph.reef], [480, '沉船', siteGlyph.wreck], [533, '漂流点', siteGlyph.float]];
  return `<path d="M21 343H619V376H21Z" fill="#0D243B"/><path d="M21 343H619" stroke="#E6B771" stroke-opacity=".3"/>
    <path d="M348 348v24" stroke="#92ABBB" stroke-opacity=".4"/>${text('航行标记', 25, 353, { size: 10, color: '#B9CBDB', weight: 700, halo: true })}${text('已发现地点', 365, 353, { size: 10, color: '#B9CBDB', weight: 700 })}
    ${entries.map(([x, label, symbol]) => `<g transform="${translate(x, 366)}">${symbol}${text(label, 12, 4, { size: 12, color: '#EDF3ED', weight: 600 })}</g>`).join('')}`;
}

function drawChart(state, id) {
  const chart = buildVisualChart(state);
  const { islands, sites, boat, homeBerth, clue, scale } = chart;
  const heading = compassPoint(boat.heading);
  const homeText = homeBerth.direction ? `返港向${homeBerth.direction}` : state.docked === 'home' ? '已在母港' : '船在母港泊位';
  const reads = ['已知海图，北向上', `本船朝${heading}`, homeText,
    ...islands.map(i => i.light ? `${i.name}，${i.service}，灯已点亮` : `临时岛位，尚未建交，${i.service}`),
    ...new Set(sites.map(p => SITE_NAMES[p.kind])), ...(clue ? [`${clue}方线索`] : [])];
  const { labels, badges, boatTag, berthTag, points } = layoutChart(chart, EDGE_SLOTS[DIRECTIONS.indexOf(clue)]);
  return `<svg xmlns="http://www.w3.org/2000/svg" class="visual-chart" viewBox="0 0 ${WIDTH} ${HEIGHT}"
    role="img" aria-label="${reads.join('；')}" font-family="'Microsoft YaHei UI', 'PingFang SC', sans-serif">
    ${frame(id)}${navigation(heading, homeText, clue)}${scaleBar(scale)}${compassRose()}${edgeClue(clue)}
    ${islands.map((island, i) => drawIsland(island, id, labels[i], badges[i])).join('')}
    ${drawSites(sites, points)}${drawBerth(homeBerth, berthTag)}
    ${drawBoat(boat, boatTag, state.docked, !state.docked && state.boat.speed > 0)}${legend(id)}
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
