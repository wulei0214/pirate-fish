import { driveFor, HELM, HOUR_SECONDS } from './helm.js';
import { FISH, GIFTS, RULES, SUPPLIES, UPGRADES, WISHES } from './rules-config.js';
import { activityFor, canTreat, castBlock, currentWish, fishLeft, routeFuel, settlementQuote } from './voyage.js';
import { bearing, degrees, compassPoint, WORLD } from './world.js';
import { createVisualChart, giftText } from './visual-chart.js';
import { getCareerCameraPose, getCareerLighthousePosition, getCareerLightState, LAMP_HEIGHT, projectCareerGround } from './sea-view.js';
import { createSupplyShop } from './supply-shop.js';

export { canTreat };

const island = id => WORLD.islands.find(row => row.id === id);
const headingText = angle => `${String(Math.round(angle) % 360).padStart(3, '0')}°`;
const gauge = n => Number(n).toLocaleString('zh-CN', { maximumFractionDigits: 1 });
const money = cents => `${(cents / 100).toFixed(2)} 金币`;
const gearLabel = ['倒车', '空挡', '前进一', '前进二'];
const climateText = { fair: '晴', rain: '雨', storm: '风暴' };

export const ERRORS = {
  stale: '另一个窗口已更新进度。先刷新本页，再继续操作。',
  corrupt: '主档与备份无法读取。原件保留，没有创建新档。',
  'unsupported-version': '存档版本不兼容。原件保留，没有覆盖。',
  disconnected: '未连接本地存档服务。请用 npm run play 启动游戏。',
  connection: '没有收到写盘结果；请先重试同一笔保存。',
  'write-failed': '写盘失败，本次操作没有生效。',
  'retry-pending': '还有一笔存档待确认，请先重试保存。',
  invalid: '本次进度未通过存档校验，原档未改。', unavailable: '本地存档服务暂不可用。',
  unfit: '不能出港：船况至少 40，全员健康至少 70。回家窗口可以修船、用药或申请保底。',
  'use-shop': '现有现金够补到最低库存，请按需采购。', 'no-supply': '这里不供应这些物资，或库存已够。',
  funds: '金币不足。可以少买一些，或回家申请保底。', 'rest-first': '先在家处理这一趟的渔获和心愿，再睡到清晨。',
  'dock-speed': '船速过快，请减到 1.5 格/秒再靠泊。', 'fish-speed': '船速过快，减到 1 格/秒再抛竿。',
  wave: '浪高超过 3.5 米，不能抛竿。', 'fish-empty': '今天这片鱼点已经钓完，换一片水纹。',
  'hold-full': '鱼舱剩余不足 8 千克。', bait: '没有饵料。',
  'gift-short': '物资不足，未扣除任何渔获或材料。', 'nothing-to-sell': '这次没有待结算渔获。',
  'sleep-not-ready': '先结算渔获，能交的礼物先交给小满。', 'gift-not-ready': '先处理渔获，并把这次的礼物带回家。',
  'no-treatment': '当前没有可用的药，或无人需要用药。', unneeded: '目前不需要这项服务。',
  'no-wish-here': '这次的心愿物还不在这里。', 'no-upgrade': '尚未开放这项升级。',
  'wish-needs-friend': '先交付一条鱼、与渔婆建交，才能取蓝贝壳。',
  'not-near': '还没进入可互动范围，请查看航行提示。',
};

export const statusFor = r => ({
  catch: `钓到${FISH[r?.species]?.name ?? '一条鱼'} · 8 千克`, 'line-break': '鱼线断了：下次拉力太高时松开空格。',
  'wave-refund': '浪太大，已收竿并退回一份饵。',
  'pilot-released': `${r?.cause === 'rudder' ? '主动打舵' : '前方有障碍'} · 定向舵已解除${r?.hit ? ' · 碰撞受损' : ''}`,
  collision: '撞上了岸或浅礁，船况下降。', dock: '已靠泊。', treat: '已使用一剂药品。',
  gift: '小满收到了礼物 · 获得 50 金币', befriend: '建交完成：灯塔点亮，新服务已开放。',
  'take-wish': `已取得${WISHES[r?.wish]?.name ?? '心愿物'} · 回母港交给小满`,
  sell: `本趟渔获结算 ${money(r?.cents ?? 0)}`, rescue: `获救回家 · 保留渔获折售 ${money(r?.cents ?? 0)}`,
  sleep: '睡到次日 06:00。', discover: '已把新地点记入海图。',
})[r?.kind] ?? '';

// 这是减速提示，不扩大靠泊范围，也不给未发现的岛添加标记。
// 没到过的岛也按同一把尺提示：只要以当前船速算出的停船距离内正对泊位，就提醒收油，
// 不再要求先贴近岛心（原先离岛心半径+20 格才提示，7 格/秒时要到泊位前十来格才亮，刹不住）。
export function arrivalReminder({ boat, docked }) {
  if (docked || boat.actualSpeed <= RULES.dockingSpeed || boat.speed <= 0) return '';
  const stop = (boat.speed ** 2 - RULES.dockingSpeed ** 2) / (2 * HELM.idleDeceleration) + RULES.berthRange;
  const sin = Math.sin(boat.heading), cos = Math.cos(boat.heading);
  const toward = WORLD.islands.some(i => {
    const dx = i.berth.x - boat.x, dz = i.berth.z - boat.z;
    const across = Math.abs(dx * cos - dz * sin);
    const ahead = dx * sin + dz * cos;
    return ahead > 0 && ahead <= stop && across <= RULES.berthRange + 3;
  });
  return toward ? (boat.sail ? '前方泊位 · 收帆 R，回空挡 X 提前减速' : '前方泊位 · 按 X 回空挡，提前减速') : '';
}

export function supplyNotes(s) {
  if (s.docked !== 'home') return [];
  const unvisited = WORLD.islands.slice(1).some(i => routeFuel(s, i.id) === null);
  const { speed, fuelRate } = driveFor({ heading: 0, gear: 2, sail: false, fuel: 1 });
  const reach = Math.round(s.stocks.fuel * speed * HOUR_SECONDS / fuelRate / 2);
  return [
    ...(unvisited ? ['还没去过的岛不显示里程和油耗；到过一座后，这里会补上它的往返估算。'] : []),
    s.stocks.fuel < 1 ? '当前燃油 0：纯机动开不出海，先补油。'
      : `当前燃油 ${gauge(s.stocks.fuel)}：纯机动来回最远能开到约 ${reach} 格外的岛；风浪、绕路和张帆会改变实际耗油。`,
  ];
}

export function continuousHeading(previous, next) {
  const delta = (next - previous) * Math.PI / 180;
  return previous + Math.atan2(Math.sin(delta), Math.cos(delta)) * 180 / Math.PI;
}

const towers = WORLD.islands.map(i => ({ id: i.id, name: i.name, pos: getCareerLighthousePosition(i) }));
const homeBerth = WORLD.islands[0].berth;
const distanceTo = (boat, point) => Math.hypot(point.x - boat.x, point.z - boat.z);
const closeToHomeBerth = boat => distanceTo(boat, homeBerth) <= 48;
const relativeTo = (boat, point) => {
  const delta = bearing(boat, point) - boat.heading;
  return Math.atan2(Math.sin(delta), Math.cos(delta));
};
const targetSide = (boat, point) => ['正前', '右前', '右侧', '右后', '正后', '左后', '左侧', '左前'][Math.round(degrees(relativeTo(boat, point)) / 45) % 8];
export function navigationFor(s, width, height, pose = getCareerCameraPose(s.boat, width, height)) {
  const { boat } = s, heading = degrees(boat.heading);
  function direction(point) {
    const angle = degrees(bearing(boat, point));
    return { angle, relative: continuousHeading(heading, angle) - heading, distance: Math.hypot(point.x-boat.x,point.z-boat.z) };
  }
  const lit = getCareerLightState(s).beacons;
  const markers = [];
  for (const {id, name, pos} of towers) {
    if (!lit.includes(id)) continue;
    const course = direction(pos);
    if (course.distance > 600) continue;
    const screen = projectCareerGround(pose, pos, LAMP_HEIGHT);
    if (Math.max(Math.abs(screen.x), Math.abs(screen.y)) > 1) markers.push({ id, name, screen, ...course });
  }
  const approachingBerth = !s.docked && closeToHomeBerth(boat);
  return { heading, home: { ...direction(approachingBerth ? homeBerth : WORLD.islands[0]), ...(approachingBerth && { approachingBerth }) }, markers };
}

export function edgePosition(screen, w, h, used) {
  const dx = screen.x*w/2, dy = -screen.y*h/2;
  const halfX = w/2-58, halfY = h/2-122;
  const k = Math.min(halfX/Math.abs(dx), halfY/Math.abs(dy));
  let x=w/2+dx*k, y=h/2+dy*k;
  // 底边左段有航况告警；灯点沿边界绕到左栏，不向中心侵入船首视野。
  if (dy>0 && x < w*.30+65 && y>=h-155) { x=58; y=h-180; }
  const vertical = x<60 || x>w-60;
  const offsets = vertical ? [0,31,-31,62,-62,93,-93] : [0,107,-107,214,-214,321,-321];
  for (const shift of offsets) {
    const px=x+(vertical?0:shift), py=y+(vertical?shift:0);
    if (px<58 || px>w-58 || py<121.99 || py>h-121.99) continue;
    if (py>h-155 && px < w*.30+65) continue;
    if (used.every(p=>Math.abs(px-p.x)>=106 || Math.abs(py-p.y)>=30)) return {x:px,y:py};
  }
  return {x,y};
}

function speedText(actual) {
  const rounded = actual.toFixed(1);
  const limit = [RULES.fishingSpeed, RULES.dockingSpeed].find(value => actual > value && Number(rounded) === value);
  return limit == null ? rounded : `>${limit.toFixed(1)}`;
}
export const helmText = boat => `${gearLabel[boat.gear + 1]} · ${speedText(boat.actualSpeed)} 格/秒 · ${boat.sail ? '已张帆' : '已收帆'} · 定向${boat.pilot != null ? '开' : '关'}`;
const low = (s, key) => s.stocks[key] < SUPPLIES[key].max * RULES.warningFrac;
export function warningsFor(s, env) {
  const warnings = [];
  if (s.health.some(h => h < RULES.fitHealth)) warnings.push(canTreat(s) ? '船员伤病 · H 用药' : '船员伤病 · 缺药，请补给');
  if (!s.docked) {
    if (low(s,'fuel')) warnings.push(`${s.stocks.fuel <= 0 ? '燃油耗尽' : '燃油偏低'} · 张帆或呼救`);
    if (low(s,'food')) warnings.push('食物偏低');
    if (low(s,'water')) warnings.push('淡水偏低');
    const { boat } = s;
    if (boat.contact && boat.actualSpeed < .8) warnings.unshift(s.stocks.fuel <= 0
      ? '船身贴障且无油 · 借顺风驶离或呼救'
      : boat.gear === -1 ? '船身贴障 · 保持倒车，轻打舵驶离' : '船身贴障 · 按 S 降档至倒车，离开再进');
    else if (env && s.stocks.fuel > 0 && !s.rod && !arrivalReminder(s) && !closeToHomeBerth(boat)) {
      const powered = { ...boat, fuel: s.stocks.fuel, sailBonus: UPGRADES.sail.values[s.upgrades.sail] };
      const engine = driveFor({ ...powered, gear: 2, sail: false }, env).speed;
      const top = driveFor({ ...powered, gear: 2 }, env).speed;
      if (boat.gear === 1) warnings.push(`W 升档 · 前进二约 ${top.toFixed(1)} 格/秒`);
      else if (boat.gear === 2 && boat.sail && top < engine) warnings.push(`${top <= HELM.speeds[0] + powered.sailBonus ? '顶风' : '逆风'} · R 收帆，纯机动约 ${engine.toFixed(1)} 格/秒`);
      else if (boat.gear === 2 && boat.speed >= 0 && boat.speed < top - .5) warnings.push('按住 Shift 更快达到巡航速度');
    }
  }
  return warnings.join(' · ');
}

// 提示和按键、点击共同使用这一项裁决，不能在按键时穿透到另一个目标。
export function interactionFor(s) {
  const hint = text => ({ text, action: null });
  if (s.docked) return { text: 'E 打开靠泊窗口', action: {type:'open-dock'} };
  if (s.rod) return hint('');
  const {dock,fish,find} = activityFor(s);
  if (dock) {
    if (s.boat.actualSpeed > RULES.dockingSpeed) return hint(`降至 ${RULES.dockingSpeed} 可靠泊`);
    return { text: s.visited.includes(dock.id) ? `E 靠泊 · ${dock.name}` : 'E 靠泊', action:{type:'dock',island:dock.id} };
  }
  if (fish) {
    const reason = castBlock(s,fish.id);
    if (reason) return hint(reason === 'fish-speed' ? `鱼点 · ${s.boat.sail ? 'R 收帆、' : ''}X 空挡，减到 ${RULES.fishingSpeed} 格/秒再抛竿` : ERRORS[reason]);
    return { text:`E 抛竿 · 今日剩 ${fishLeft(s,fish.id)} 条`, action:{type:'cast',site:fish.id} };
  }
  if (find) return { text:`E 查看${{reef:'礁石',float:'漂流物',wreck:'沉船'}[find.kind]}`, action:{type:'discover',site:find.id} };
  const arrival = arrivalReminder(s);
  if (arrival) return hint(arrival);
  if (closeToHomeBerth(s.boat) && (s.boat.contact || distanceTo(s.boat, homeBerth) <= 18 || Math.abs(relativeTo(s.boat, homeBerth)) < Math.PI / 2)) {
    return hint(`母港泊位 ${Math.round(distanceTo(s.boat, homeBerth))} 格 · ${targetSide(s.boat, homeBerth)} · 绕过栈桥，慢速靠近`);
  }
  let nearbyFish, nearest = Math.max(26, RULES.fishRange + (s.boat.speed ** 2 - RULES.fishingSpeed ** 2) / (2 * HELM.idleDeceleration));
  for (const point of WORLD.sites) {
    if (point.kind !== 'fish') continue;
    const range = distanceTo(s.boat, point);
    if (range < nearest) { nearest = range; nearbyFish = point; }
  }
  if (!nearbyFish) return hint('');
  const brake = s.boat.actualSpeed > RULES.fishingSpeed ? `${s.boat.sail ? 'R 收帆、' : ''}X 空挡 · ` : '';
  return hint(`鱼点 ${Math.round(nearest)} 格 · ${targetSide(s.boat, nearbyFish)} · ${brake}${RULES.fishRange} 格内、≤${RULES.fishingSpeed} 格/秒可抛竿`);
}

function byId(id) { return document.getElementById(`v4-${id}`); }
function tag(name, text, className = '') {
  const el = document.createElement(name);
  el.textContent = text;
  if (className) el.className = className;
  return el;
}

// 同一套 24×24 手绘轮廓，沿用底栏文字和单位，不用系统 emoji。
const icons = {
  fuel: '<path fill="#e68a53" d="M5 7L9 3H18L21 7V21H4V8Z"/><path d="M9 7h7V5H11ZM8 11l9 7m0-7-9 7M4 4l3 2"/>',
  food: '<path fill="#dc9e55" d="M3 15Q6 3 15 4Q23 4 21 12Q17 20 8 20Q2 20 3 15Z"/><path d="M7 9l3 4m1-7 3 4m1-6 3 4"/>',
  water: '<path fill="#44abc9" d="M12 2Q4 12 5 15A7.2 7.2 0 0 0 19 15Q20 12 12 2Z"/><path d="M8 14q0 3 3 4"/>',
  ice: '<path fill="#87cddd" d="M3 7L12 3 21 7V17L12 21 3 17Z"/><path d="M3 7l9 4 9-4M12 11v10M6 14v-3"/>',
  bait: '<path d="M16 6v9a6 6 0 0 1-12 0v-4l4 4"/><circle cx="16" cy="4" r="2"/><path stroke="#ee9866" stroke-width="3.5" d="M11 9q1-3 5 0t3 4q-1 2-5 0"/>',
  medicine: '<rect x="3" y="7" width="18" height="14" rx="3" fill="#c25e47"/><path d="M8 7V4H16V7M12 10v8M8 14h8" stroke-width="2.5"/>',
  parts: '<path fill="#b4c3bf" d="M20 8a6 6 0 0 1-7 5L6 21Q2 22 3 17L11 10A6 6 0 0 1 17 3L14 7 17 10Z"/>',
  hold: '<path fill="#50a999" d="M3 12Q9 3 17 10L22 7 21 17 17 14Q9 21 3 12Z"/><path d="M10 8q4 4 0 8"/><circle cx="7" cy="12" r="1" fill="#153540"/>',
  wish: '<path fill="#dc955b" d="M8 21L2 10Q2 4 8 5Q12 0 16 5Q22 4 22 10L16 21Z"/><path d="M8 5l3 14M16 5l-3 14M3 9l6 10M21 9l-6 10M8 18h8"/>',
};
const setText = (el,text) => { if (el.textContent !== text) el.textContent = text; };

export function mountInterface(actions) {
  document.body.className = 'follow-mode';
  document.body.innerHTML = `
    <main class="follow-game" aria-label="海岛惊鱼 · 远洋生涯">
      <canvas id="v4-canvas" tabindex="0" aria-label="机帆船驾驶区"></canvas>
      <header class="follow-brand" aria-label="母港方向，相对船首">
        <svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="#123b49" stroke="#e9bd73"/>
          <circle cx="24" cy="24" r="19" stroke="#c4d9d6" stroke-dasharray="1 4" fill="none"/>
          <g id="v4-home-arrow"><path d="M24 6L33 35 24 30 15 35Z" fill="#ffcf6b"/><path d="M24 6V30L33 35Z" fill="#df8b36"/></g></svg>
        <div><strong id="v4-home"></strong><div id="v4-course"></div></div>
      </header>
      <section class="follow-compass" aria-label="船首航向与操船状态">
        <svg id="v4-tape" class="follow-tape" viewBox="0 0 432 48" aria-hidden="true">
          <g id="v4-tape-scroll"></g><path d="M208 1H224L216 13Z" fill="#ffd173" stroke="#925323"/>
          <g id="v4-lights"></g></svg>
        <div><strong id="v4-heading"></strong><span id="v4-helm"></span></div>
      </section>
      <section class="follow-weather" aria-label="航况">
        <div><strong id="v4-clock"></strong><span id="v4-climate"></span></div>
        <div id="v4-weather"></div><div><span id="v4-condition"></span><span id="v4-wallet"></span></div>
      </section>
      <div id="v4-markers" class="follow-markers" aria-hidden="true"></div>
      <section class="follow-guide" aria-label="方向与操作">
        <button id="v4-prompt" type="button" hidden></button><div id="v4-rod" hidden></div>
      </section>
      <section class="follow-alerts" role="status" aria-live="polite"><p id="v4-warning"></p><p id="v4-notice"></p></section>
      <footer class="follow-footer">
        <button id="v4-chart" type="button">海图 <kbd>M</kbd></button>
        <div id="v4-stock" class="follow-stocks" aria-label="船上库存"></div>
        <button id="v4-menu" type="button">菜单 <kbd>Esc</kbd></button>
      </footer>
      <dialog id="v4-dialog" aria-labelledby="v4-dialog-title"><div class="follow-sheet"><header><h1 id="v4-dialog-title"></h1><button id="v4-close" type="button" aria-label="关闭">关闭</button></header><div id="v4-sheet-content"></div><p id="v4-sheet-status" role="status" aria-live="polite"></p></div></dialog>
      <div id="v4-loading" class="follow-loading" role="status">正在加载海图和存档</div>
    </main>`;
  // 三圈连续刻度覆盖接缝。滚动时只平移，不对归一化角度做 CSS 补间。
  const tape = byId('tape-scroll');
  const labels = ['N','NE','E','SE','S','SW','W','NW'];
  const marks = [];
  for (let a=-360; a<=720; a+=5) {
    const x = a * 1.2;
    marks.push(`<path d="M${x} 2v${a%45===0 ? 10 : a%15===0 ? 7 : 4}" stroke="${a%45===0 ? '#ffd588' : '#8cb0b6'}"/>`);
    if (a%45===0) marks.push(`<text x="${x}" y="28" text-anchor="middle" class="${a%90===0 ? 'major' : ''}">${labels[(a/45+8)%8]}</text>`);
  }
  tape.innerHTML = marks.join('');
  const canvas = byId('canvas'), dialog = byId('dialog'), stock = byId('stock');
  const notice = byId('notice');
  let page = null, message = '', noticeTimer;
  const shopPreferences = { key: 'fuel', quantities: Object.create(null), busy: false };
  const line = text => tag('p', text);
  const button = (text, run, disabled = false, featured = false) => {
    const el = tag('button', text, featured ? 'follow-primary' : '');
    el.type = 'button'; el.disabled = disabled; el.onclick = run;
    return el;
  };
  function dockContent(s, preserved) {
    const nodes = [];
    const id = s.docked, name = island(id)?.name ?? '';
    if (id === 'home') {
      const wish = currentWish(s);
      const wishes = [
        '小满：听说珊瑚环礁有蓝贝壳。那座岛在东偏北。沿途先钓一条鱼，渔婆说不定肯让你登门。',
        '小满：蓝贝壳真漂亮。下一次，听说东南边的岩脊岛有会发亮的石头。',
        '阿澜：棕榈沙洲在西偏北。小满在等一枚海星。',
      ];
      nodes.push(line(wishes[s.wish.index] ?? (wish ? `小满：这次想要「${wish.name}」。` : '阿澜：你的礼物都收好了。想走就再出一趟海。')));
      if (s.homeTurn || s.catch.length) nodes.push(button(`结算渔获 · ${money(settlementQuote(s))}`, () => actions.act({ type: 'sell' }), s.homeTurn?.sold === true && !s.catch.length, true));
      if (s.wish.taken) nodes.push(button(`交给小满 · ${wish?.name ?? '礼物'}`, () => actions.act({ type: 'gift' }), s.homeTurn?.sold !== true, true));
      if (s.homeTurn) {
        const canSleep = s.homeTurn.sold && !s.wish.taken;
        nodes.push(button('休息至次日 06:00', () => actions.act({ type: 'sleep' }), !canSleep, canSleep));
        if (canSleep) nodes.push(line('今天先歇下：休息到次日 06:00，明早再出港。'));
      }
      if (!s.homeTurn) {
        nodes.push(line('阿澜：风向会变，留够回来的油。慢到 1 格/秒才好抛线，靠岸也要提前收速。'));
      }
      const bare = s.stocks.fuel < 1 || s.stocks.bait < 1;
      if (bare) nodes.push(line('船上的燃油或鱼饵不足。先整备，再出港。'));
      nodes.push(button('开启补给与修船', () => open('supplies'), false, bare));
    } else {
      const gift = GIFTS[id];
      if (s.friends.includes(id)) nodes.push(line(`${name}的灯已经点亮了。夜里可沿它认方向。`));
      else if (gift) {
        const display = giftText(id);
        const lack = Object.entries(gift).map(([key, qty]) => [key, qty - (key === 'kg' ? s.catch.length * 8 : s.stocks[key])]).filter(([, qty]) => qty > 0);
        nodes.push(line(`建交要交齐：${display}。${lack.length ? '还缺 ' + lack.map(([k, v]) => `${k === 'kg' ? '鱼(千克)' : SUPPLIES[k].name} ${gauge(v)}`).join('、') : '物资已备齐。'}`));
        nodes.push(button('交付物资并点灯', () => actions.act({ type: 'befriend' }), false, true));
      }
      const wish = currentWish(s);
      if (wish?.at === id && !s.wish.taken) {
        if (id === 'coral' && !s.friends.includes(id)) nodes.push(line('渔婆：交一条鱼，点灯后我就带你去取蓝贝壳。'));
        else nodes.push(button(`取${wish.name}`, () => actions.act({ type: 'take-wish' }), false, true));
      }
      if (s.friends.includes(id) && id === 'coral') nodes.push(button('购买食物和淡水', () => open('supplies')));
      for (const [key, item] of Object.entries(UPGRADES)) if (item.at === id && s.friends.includes(id) && s.upgrades[key] < 2) {
        const price = item.prices[s.upgrades[key]];
        nodes.push(button(`升级${item.name} · ${price} 金币`, () => actions.act({ type: 'upgrade', key }), s.wallet < price));
      }
    }
    if (s.trips > 0 || preserved) nodes.push(line(`金币 ${gauge(s.wallet)} · 欠款 ${gauge(s.debt)}`));
    if (s.health.some(h => h < RULES.fitHealth)) nodes.push(button('船员伤病 · 用药', () => actions.act({type:'treat'}), !canTreat(s)));
    const bareHome = id === 'home' && !s.homeTurn && (s.stocks.fuel < 1 || s.stocks.bait < 1);
    nodes.push(button(id === 'home' ? '出港' : '继续航行', () => actions.act({ type: 'depart' }), id === 'home' && (!!s.homeTurn || bareHome), !bareHome));
    return nodes;
  }
  function supplyContent(s) {
    const notes = [];
    if (s.docked === 'home') {
      for (const i of WORLD.islands.slice(1)) {
        const estimate = routeFuel(s, i.id);
        if (estimate !== null) notes.push(`${i.name}纯机动直航往返约需 ${gauge(estimate)} 油${estimate > s.stocks.fuel ? `，当前差约 ${gauge(estimate - s.stocks.fuel)}` : ''}；风浪与绕路另计。`);
      }
      notes.push(...supplyNotes(s));
    }
    return [createSupplyShop(s, shopPreferences, actions, () => {
      if (page === 'supplies') show(actions.state());
    }, () => open('dock'), notes)];
  }
  function show(s) {
    if (!page) return;
    shopPreferences.stopHold?.();
    dialog.dataset.page = page;
    dialog.dataset.berth = s.docked ?? '';
    const settings = page === 'menu' || page === 'rescue';
    const active = document.activeElement?.textContent;
    const activeKey = document.activeElement?.dataset.supplyFocus ?? shopPreferences.restoreFocus;
    byId('dialog-title').textContent = ({ menu: '航行暂停', chart: '已知海图', dock: island(s.docked)?.name ?? '靠泊', supplies: '补给商店', rescue: '呼叫救援' })[page];
    const content = byId('sheet-content');
    let nodes = [];
    switch (page) {
      case 'dock': nodes = dockContent(s, true); break;
      case 'supplies': nodes = supplyContent(s); break;
      case 'chart': {
        const position = line(`本船坐标：${s.boat.x.toFixed(2)}, ${s.boat.z.toFixed(2)}`);
        position.id = 'v4-chart-position';
        nodes = [createVisualChart(s), position];
        break;
      }
      case 'menu': {
        const back = tag('a', '返回试玩入口'); back.href = '/?view=follow';
        nodes = [line(actions.blocked() ? '当前窗口暂停，未确认的操作没有覆盖现有存档。' : '船与时间均已暂停。关闭后继续。'),
          line(actions.lastSaved() ? `最近保存：${new Date(actions.lastSaved()).toLocaleTimeString('zh-CN')}` : '本页尚无新写入。')];
        nodes.push(line('W/S 换档 · A/D 打舵 · Shift 二档提速 · X 空挡 · R 帆 · F 定向舵 · E 交互 · 空格收线 · H 用药 · M 海图'));
        if (!actions.blocked()) nodes.push(button('继续', close, actions.pending(), true), button('呼叫救援', () => open('rescue'), !s.trip || actions.pending()));
        nodes.push(button('重新读取存档', () => location.reload()), back);
        break;
      }
      case 'rescue': nodes = [line(`拖返母港需 ${money(RULES.rescueCents)}，现金不足记账。渔获损失 ${Math.round((1-RULES.rescueShare)*100)}%（${gauge(s.catch.length*RULES.fishKg*(1-RULES.rescueShare))} 千克），保留 ${RULES.rescueShare*100}% 一次结算，预计鱼款 ${money(settlementQuote(s, RULES.rescueShare))}；心愿物保留。`),
        button('确认呼救', () => actions.act({ type: 'rescue' }), false, true), button('取消呼救', () => open('menu'))]; break;
    }
    if (actions.pending() && settings) nodes.push(button('重试保存', actions.retry));
    content.replaceChildren(...nodes);
    byId('sheet-status').textContent = message;
    let nextFocus;
    if (page === 'supplies' && activeKey && !shopPreferences.busy) {
      nextFocus = [...content.querySelectorAll('button:not(:disabled),input:not(:disabled)')].find(b => b.dataset.supplyFocus === activeKey)
        ?? content.querySelector('.supply-choose[aria-pressed="true"]');
      shopPreferences.restoreFocus = null;
    } else nextFocus = [...content.querySelectorAll('button,a')].find(b => b.textContent === active && !b.disabled);
    if (dialog.open && nextFocus) nextFocus.focus();
  }
  function open(which) {
    if (!actions.state()) return;
    page = which;
    show(actions.state());
    if (!dialog.open) dialog.showModal();
    actions.clearKeys();
  }
  function close() {
    shopPreferences.stopHold?.();
    if (dialog.open) dialog.close();
    page = null;
    canvas.focus();
    actions.clearKeys();
  }
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  byId('close').onclick = close;
  byId('menu').onclick = () => open('menu');
  byId('chart').onclick = () => open('chart');
  const prompt = byId('prompt'); prompt.onclick = actions.interact;
  function bin(key, name) {
    const el = key === 'medicine' ? button('', () => actions.act({ type: 'treat' })) : tag('span', '');
    el.className = 'follow-bin'; el.dataset.item = key; el.title = name;
    el.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="#ffebc0" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round">${icons[key]}</svg><span>${name}</span><b></b>`;
    stock.append(el); return el;
  }
  const bins = Object.entries(SUPPLIES).map(([key,item]) => [key,bin(key,item.name)]);
  const hold = bin('hold','鱼舱'), token = bin('wish','心愿物');
  const dots = new Map();
  let lastHeading;
  function navigate(s, pose) {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    const {heading,home,markers} = navigationFor(s,w,h,pose);
    setText(byId('heading'),`${compassPoint(heading)} ${headingText(heading)}`);
    lastHeading = continuousHeading(lastHeading ?? heading,heading);
    if (lastHeading < -180 || lastHeading > 540) lastHeading = heading;
    tape.setAttribute('transform',`translate(${216-lastHeading*1.2} 0)`);
    byId('home-arrow').setAttribute('transform',`rotate(${home.relative} 24 24)`);
    setText(byId('home'),`${home.approachingBerth ? '母港泊位' : '母港'} ${headingText(home.angle)} · ${Math.round(home.distance)} 格`);
    setText(byId('helm'),helmText(s.boat));
    for (const [id,{edge,mark}] of dots) if (!markers.some(m=>m.id===id)) {
      edge.remove(); mark.remove(); dots.delete(id);
    }
    const used = [], ticks = [];
    for (const {id,screen,relative,name,angle} of markers) {
      if (!dots.has(id)) {
        const edge = tag('span',name,'follow-light'); edge.dataset.tower = id;
        edge.prepend(tag('i','')); byId('markers').append(edge);
        const mark = document.createElementNS('http://www.w3.org/2000/svg','g');
        mark.dataset.tower = id;
        mark.innerHTML = `<title>${name}灯塔</title><path d="M-4 6L-2-3 0-5 2-3 4 6Z M-7-3H-4M4-3H7M0-6V-8" stroke="currentColor" fill="currentColor"/>`;
        byId('lights').append(mark); dots.set(id,{edge,mark});
      }
      const {edge,mark} = dots.get(id);
      const spot=edgePosition(screen,w,h,used);
      used.push(spot); edge.style.left=`${spot.x}px`; edge.style.top=`${spot.y}px`;
      edge.firstChild.style.transform=`rotate(${Math.atan2(-screen.y*h,screen.x*w)}rad)`;
      const tx = Math.max(9,Math.min(423,216+relative*1.2));
      const slot = [0,16,-16,32,-32].map(d=>tx+d).find(v=>v>=9 && v<=423 && ticks.every(t=>Math.abs(t-v)>=15)) ?? tx;
      ticks.push(slot);
      mark.setAttribute('transform',`translate(${slot} 39)`);
      setText(mark.firstChild,`${name}灯塔 ${headingText(angle)}`);
    }
  }

  function hud(s, env) {
    const hour = Math.floor(s.clock % 24), minute = Math.floor((s.clock - Math.floor(s.clock)) * 60);
    byId('clock').textContent = `第 ${Math.floor(s.clock / 24) + 1} 天 · ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    const hint = env.forecast?.kind === 'storm' ? ` · ${gauge(env.forecast.at - s.clock)} 小时后风暴` : '';
    setText(byId('climate'),climateText[env.kind]);
    byId('clock').classList.toggle('dusk',hour>=17 && hour<20);
    setText(byId('weather'),`来风 ${compassPoint(degrees(env.windFrom))}${hint}`);
    byId('weather').style.setProperty('--wind',`${env.windFrom}rad`);
    setText(byId('condition'),`船况 ${gauge(s.condition)}`);
    setText(byId('wallet'),`${s.wallet.toLocaleString('zh-CN')} 金币`);
    const goal = island(currentWish(s)?.at), carried = s.wish.taken;
    setText(byId('course'),s.docked ? '已靠泊' : !carried && goal
      ? `心愿线索 · ${compassPoint(degrees(bearing(s.boat,goal)))}` : '箭头相对船首');
    setText(byId('warning'),warningsFor(s, env));
    for (const [key, el] of bins) {
      setText(el.lastChild,gauge(s.stocks[key]));
      const alert = ['fuel','food','water'].includes(key) && low(s,key);
      el.classList.toggle('is-low',alert); el.title = SUPPLIES[key].name + (alert ? '余量低' : '');
      if (key === 'medicine') el.disabled = !canTreat(s) || actions.pending() || !!actions.blocked();
    }
    setText(hold.lastChild,`${s.catch.length * RULES.fishKg}/${UPGRADES.hold.values[s.upgrades.hold]} 千克`);
    setText(token.lastChild,`${carried ? '已取得' : ''}${currentWish(s)?.name ?? '已完成'}`);
    const interaction = interactionFor(s);
    let text = interaction.text;
    if (actions.blocked()) text = '按 Esc 打开菜单，重新读取存档';
    else if (actions.pending()) text = '按 Esc 打开菜单，重试保存';
    prompt.hidden = !text || !!page; setText(prompt,text);
    prompt.disabled = !interaction.action || !!actions.blocked() || actions.pending();
    const r = s.rod, rod = byId('rod');
    rod.hidden = !r;
    const lineText = r?.stage === 'waiting' ? '等鱼咬钩…' : r ? r.tension > FISH[r.species].danger - .09 ? '松手 · 拉力过高' : '按住空格收线' : '';
    if (r && !rod.firstChild) {
      const meter = document.createElement('progress'); meter.max = 1; meter.setAttribute('aria-label','鱼线拉力');
      rod.append(tag('span',''), tag('span','拉力'), meter);
    }
    if (r) { setText(rod.firstChild,lineText); rod.lastChild.value = r.tension; rod.classList.toggle('danger',lineText.includes('松手')); }
  }

  return { canvas, hud, navigate, open, close, get page() { return page; }, refresh: show,
    ready() { byId('loading').hidden = true; },
    notify(text) {
      clearTimeout(noticeTimer);
      message = text; notice.textContent = text; byId('sheet-status').textContent = text;
      noticeTimer = setTimeout(() => { message = ''; notice.textContent = ''; }, 4200);
    },
    error(text) { const loading = byId('loading'); loading.classList.add('is-error'); loading.replaceChildren(line(text), button('重试连接', () => location.reload()), button('返回主菜单', () => { location.href = '/'; })); },
    pauseHint(text) { canvas.setAttribute('aria-label', text); },
  };
}
