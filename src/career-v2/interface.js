import { driveFor, HELM, HOUR_SECONDS } from './helm.js';
import { FISH, GIFTS, RULES, SUPPLIES, UPGRADES, WISHES } from './rules-config.js';
import { activityFor, currentWish, fishLeft, routeFuel, settlementQuote, standardQuote } from './voyage.js';
import { WORLD } from './world.js';
import { getCareerLighthousePosition } from './sea-view.js';

const island = id => WORLD.islands.find(row => row.id === id);
const turn = a => Math.atan2(Math.sin(a), Math.cos(a));
const bearing = (from, to) => Math.atan2(to.x - from.x, to.z - from.z);
const headingText = a => `${String((360 + Math.round(a * 180 / Math.PI)) % 360).padStart(3, '0')}°`;
const gauge = n => Number(n).toLocaleString('zh-CN', { maximumFractionDigits: 1 });
const money = cents => `${(cents / 100).toFixed(2)} 金币`;
const compass = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
const cardinal = a => compass[(8 + Math.round(a / (Math.PI / 4))) % 8];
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
};

export const statusFor = r => ({
  catch: `钓到${FISH[r?.species]?.name ?? '一条鱼'} · 8 千克`, 'line-break': '鱼线断了：下次拉力太高时松开空格。',
  'wave-refund': '浪太大，已收竿并退回一份饵。', 'pilot-released': '定向舵已解除，请接手驾驶。',
  collision: '撞上了岸或浅礁，船况下降。', dock: '已靠泊。按 E 打开靠泊窗口。',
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

// 补给窗口里关于「油够不够、没去过的岛怎么算」的说明。按任务单 §4：只给已到过（已靠岸或已建交）岛屿的里程，
// 不泄露没到过的岛的位置与里程；所以这里只讲规则，以及当前油量纯机动最远能开到多远再开回来。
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

function byId(id) { return document.getElementById(`v4-${id}`); }
function tag(name, text, className = '') {
  const el = document.createElement(name);
  el.textContent = text;
  if (className) el.className = className;
  return el;
}

export function mountInterface(actions) {
  document.body.className = 'follow-mode';
  document.body.innerHTML = `
    <main class="follow-game" aria-label="海岛惊鱼 · 远洋生涯">
      <canvas id="v4-canvas" tabindex="0" aria-label="机帆船驾驶区"></canvas>
      <header class="follow-brand"><span>海岛惊鱼</span><small>远洋生涯 · 试玩</small></header>
      <section class="follow-compass" aria-label="罗盘"><strong id="v4-heading">北 000°</strong><span id="v4-helm"></span></section>
      <section class="follow-weather" aria-label="航况"><strong id="v4-clock">正在装船</strong><span id="v4-weather"></span></section>
      <div id="v4-markers" class="follow-markers" aria-hidden="true"></div>
      <section class="follow-guide" aria-label="方向与操作">
        <div id="v4-course"></div><button id="v4-prompt" type="button" hidden></button>
        <div id="v4-rod" hidden></div><p id="v4-notice" role="status" aria-live="polite"></p>
      </section>
      <footer class="follow-footer"><div id="v4-stock" class="follow-stocks" aria-label="船上库存"></div>
        <div class="follow-controls"><span>W/S 车钟 · A/D 舵 · X 空挡 · R 帆 · F 定向舵 · E 交互 · 空格 收线</span><div>
        <button id="v4-chart" type="button">海图 <kbd>M</kbd></button><button id="v4-menu" type="button">菜单 <kbd>Esc</kbd></button></div></div>
      </footer>
      <dialog id="v4-dialog" aria-labelledby="v4-dialog-title"><div class="follow-sheet"><header><h1 id="v4-dialog-title"></h1><button id="v4-close" type="button" aria-label="关闭">关闭</button></header><div id="v4-sheet-content"></div><p id="v4-sheet-status" role="status" aria-live="polite"></p></div></dialog>
      <div id="v4-loading" class="follow-loading" role="status">正在加载海图和存档</div>
    </main>`;
  const canvas = byId('canvas'), dialog = byId('dialog'), stock = byId('stock');
  const notice = byId('notice');
  let page = null, message = '', memo = '';
  const line = text => tag('p', text);
  const button = (text, run, disabled = false, featured = false) => {
    const el = tag('button', text, featured ? 'follow-primary' : '');
    el.type = 'button'; el.disabled = disabled; el.onclick = run;
    return el;
  };
  function chartContent(s) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 512 420'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', '已知海图，北向上');
    const point = p => [256 + p.x * .12, 210 - p.z * .095];
    const mark = (p, label, tone, size = 4) => {
      const [x, y] = point(p);
      const node = document.createElementNS(svg.namespaceURI, 'circle');
      const caption = document.createElementNS(svg.namespaceURI, 'text');
      node.setAttribute('cx', x); node.setAttribute('cy', y); node.setAttribute('r', size); node.setAttribute('fill', tone);
      caption.setAttribute('x', x + 9); caption.setAttribute('y', y - 6); caption.textContent = label;
      svg.append(node, caption);
    };
    const shadow = ['#79968a', '#ffda9b'];
    for (const i of WORLD.islands) {
      const ally = i.id === 'home' || s.friends.includes(i.id);
      if (ally || s.visited.includes(i.id)) mark(i, ally ? `◆ ${i.name}` : `临时 · ${i.name}`, shadow[Number(ally)], 5);
    }
    for (const id of s.found) {
      const p = WORLD.sites.find(site => site.id === id);
      if (p) mark(p, { reef: '礁', float: '漂流点', wreck: '沉船' }[p.kind] ?? '', '#c8b49a');
    }
    mark(s.boat, '本船', '#ffffff', 3);
    if (currentWish(s)?.at && !s.visited.includes(currentWish(s).at)) {
      const hint = island(currentWish(s).at), a = bearing(s.boat, hint);
      mark({ x: Math.sin(a) * 1660, z: Math.cos(a) * 1660 }, `${cardinal(a)}方线索`, '#bda775');
    }
    return svg;
  }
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
        const bare = s.stocks.fuel < 1 || s.stocks.bait < 1;
        if (bare) nodes.push(line('船上的燃油或鱼饵不足。先整备，再出港。'));
        nodes.push(button('开启补给与修船', () => open('supplies'), false, bare));
      }
    } else {
      const gift = GIFTS[id];
      if (s.friends.includes(id)) nodes.push(line(`${name}的灯已经点亮了。夜里可沿它认方向。`));
      else if (gift) {
        const display = Object.entries(gift).map(([k, v]) => k === 'kg' ? `鱼 ${v} 千克` : `${SUPPLIES[k].name} ${v}`).join('、');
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
    const bareHome = id === 'home' && !s.homeTurn && (s.stocks.fuel < 1 || s.stocks.bait < 1);
    nodes.push(button(id === 'home' ? '出港' : '继续航行', () => actions.act({ type: 'depart' }), id === 'home' && (!!s.homeTurn || bareHome), !bareHome));
    return nodes;
  }
  function supplyContent(s) {
    const nodes = [];
    const cost = standardQuote(s);
    const options = tag('div', '', 'follow-buy-grid');
    for (const [key, cfg] of Object.entries(SUPPLIES)) {
      if (s.docked !== 'home' && !['food', 'water'].includes(key)) continue;
      options.append(button(`${cfg.name} ${gauge(s.stocks[key])}/${cfg.max} · 买 1`, () => actions.act({ type: 'buy', key }), s.stocks[key] >= cfg.max));
    }
    nodes.push(line(`金币 ${gauge(s.wallet)} · 欠款 ${gauge(s.debt)}`),
      button(`补到标准库存 · ${money(cost)}`, () => actions.act({ type: 'stock-standard' }), cost === 0, true), options);
    if (s.docked === 'home') {
      for (const i of WORLD.islands.slice(1)) {
        const estimate = routeFuel(s, i.id);
        if (estimate !== null) nodes.push(line(`${i.name}纯机动直航往返约需 ${gauge(estimate)} 油${estimate > s.stocks.fuel ? `，当前差约 ${gauge(estimate - s.stocks.fuel)}` : ''}；风浪与绕路另计。`));
      }
      for (const note of supplyNotes(s)) nodes.push(line(note));
      nodes.push(button('修船', () => actions.act({ type: 'repair' }), s.condition >= 100),
        button('申请家庭保底', () => actions.act({ type: 'relief' })), button('返回家里', () => open('dock')));
    } else nodes.push(button('返回码头', () => open('dock')));
    return nodes;
  }
  function show(s) {
    if (!page) return;
    const settings = page === 'menu' || page === 'rescue';
    const active = document.activeElement?.textContent;
    byId('dialog-title').textContent = ({ menu: '航行暂停', chart: '已知海图', dock: island(s.docked)?.name ?? '靠泊', supplies: '补给窗口', rescue: '呼叫救援' })[page];
    const content = byId('sheet-content');
    let nodes = [];
    switch (page) {
      case 'dock': nodes = dockContent(s, true); break;
      case 'supplies': nodes = supplyContent(s); break;
      case 'chart': {
        const position = line(`本船坐标：${s.boat.x.toFixed(2)}, ${s.boat.z.toFixed(2)}`);
        position.id = 'v4-chart-position';
        nodes = [line('北向上 · 灰点为已靠岸、未建交岛 · 未发现岛只有方向'), chartContent(s), position];
        break;
      }
      case 'menu': {
        const back = tag('a', '返回试玩入口'); back.href = '/?view=follow';
        nodes = [line(actions.blocked() ? '当前窗口暂停，未确认的操作没有覆盖现有存档。' : '船与时间均已暂停。关闭后继续。'),
          line(actions.lastSaved() ? `最近保存：${new Date(actions.lastSaved()).toLocaleTimeString('zh-CN')}` : '本页尚无新写入。')];
        if (!actions.blocked()) nodes.push(button('继续', close, actions.pending(), true), button('呼叫救援', () => open('rescue'), !s.trip || actions.pending()));
        nodes.push(button('重新读取存档', () => location.reload()), back);
        break;
      }
      case 'rescue': nodes = [line(`拖返母港需 125 金币，现金不足记账。按渔获重量的 45% 一次结算，预计鱼款 ${money(settlementQuote(s, RULES.rescueShare))}；心愿物保留。`),
        button('确认呼救', () => actions.act({ type: 'rescue' }), false, true), button('取消呼救', () => open('menu'))]; break;
    }
    if (actions.pending() && settings) nodes.push(button('重试保存', actions.retry));
    content.replaceChildren(...nodes);
    byId('sheet-status').textContent = message;
    const nextFocus = [...content.querySelectorAll('button,a')].find(b => b.textContent === active && !b.disabled);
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
  const bins = Object.entries(SUPPLIES).map(([key, item]) => {
    const el = key === 'medicine' ? button('', () => actions.act({ type: 'treat' })) : tag('span', '');
    el.className = 'follow-bin'; el.title = item.name;
    stock.append(el); return [key, el];
  });
  const hold = tag('span', '', 'follow-bin'), token = tag('span', '', 'follow-bin'); stock.append(hold, token);

  function hud(s, env) {
    const hour = Math.floor(s.clock % 24), minute = Math.floor((s.clock - Math.floor(s.clock)) * 60);
    byId('clock').textContent = `第 ${Math.floor(s.clock / 24) + 1} 天 · ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    const hint = env.forecast?.kind === 'storm' ? ` · 风暴约 ${gauge(env.forecast.at - s.clock)} 小时后` : '';
    byId('weather').textContent = `${climateText[env.kind]}${hint} · 来风 ${cardinal(env.windFrom)} · 船况 ${gauge(s.condition)} · ${gauge(s.wallet)} 金币`;
    byId('heading').textContent = `${cardinal(s.boat.heading)} ${headingText(s.boat.heading)}`;
    byId('helm').textContent = `${gearLabel[s.boat.gear + 1]} · ${gauge(s.boat.actualSpeed)} 格/秒 · ${s.boat.sail ? '张帆' : '收帆'} · 定向${s.boat.pilot != null ? '开' : '关'}`;
    const goal = island(currentWish(s)?.at), carried = s.wish.taken, home = WORLD.islands[0];
    const homeA = bearing(s.boat, home);
    const known = s.visited.includes(goal?.id);
    const next = !carried && goal && !s.docked ? ` · ${known ? goal.name : '心愿线索'} ${cardinal(bearing(s.boat, goal))}` : '';
    byId('course').textContent = s.docked ? `${island(s.docked)?.name ?? '港口'} · 已靠泊` : `母港 ${cardinal(homeA)} ${headingText(homeA)} · ${gauge(Math.round(Math.hypot(s.boat.x-home.x, s.boat.z-home.z)))} 格${next}`;
    const markers = WORLD.islands.filter(i => !s.docked && (i.id === 'home' || s.friends.includes(i.id)))
      .map(i => ({ island: i, pos: getCareerLighthousePosition(i) }))
      .filter(({ pos }) => Math.hypot(s.boat.x - pos.x, s.boat.z - pos.z) <= 600)
      .map(({ island, pos }) => [island, turn(bearing(s.boat, pos) - s.boat.heading), actions.hasBeaconInView(pos)])
      .filter(([, , inView]) => !inView);
    const markersKey = markers.map(([i, angle]) => `${i.id}${angle < 0 ? 'L' : 'R'}`).join(',');
    if (byId('markers').dataset.show !== markersKey) {
      byId('markers').dataset.show = markersKey;
      byId('markers').replaceChildren(...markers.map(([i, angle]) => tag('span', `${angle < 0 ? '‹' : '›'} ◆ ${i.name}`, angle < 0 ? 'to-left' : 'to-right')));
    }
    for (const [key, el] of bins) {
      el.textContent = `${SUPPLIES[key].name} ${gauge(s.stocks[key])}`;
      const low = ['fuel','food','water'].includes(key) && s.stocks[key] < SUPPLIES[key].max * RULES.warningFrac;
      el.classList.toggle('is-low', low); el.title = low ? `${SUPPLIES[key].name}余量低` : SUPPLIES[key].name;
      if (key === 'medicine') el.disabled = !s.health.some(h => h < RULES.fitHealth) || s.stocks.medicine < 1;
    }
    hold.textContent = `鱼舱 ${s.catch.length * 8}/${UPGRADES.hold.values[s.upgrades.hold]} 千克`;
    token.textContent = carried ? `已取得${currentWish(s)?.name ?? '心愿物'}` : `心愿 ${currentWish(s)?.name ?? '已完成'}`;
    const act = activityFor(s);
    let text = '';
    if (s.docked) text = 'E 打开靠泊窗口';
    else if (act.dock) text = s.boat.actualSpeed > RULES.dockingSpeed ? '降至 1.5 格/秒后靠泊' : `E 靠泊 · ${act.dock.name}`;
    else if (act.fish && !s.rod) text = s.boat.actualSpeed > RULES.fishingSpeed ? '降至 1 格/秒后抛竿' : `E 抛竿 · 今日剩 ${fishLeft(s, act.fish.id)} 条`;
    else if (act.find) text = 'E 查看发现物';
    else text = arrivalReminder(s);
    if (actions.blocked()) text = '按 Esc 打开菜单，重新读取存档';
    else if (actions.pending()) text = '按 Esc 打开菜单，重试保存';
    prompt.hidden = !text; prompt.textContent = text;
    prompt.disabled = !text.startsWith('E ');
    const r = s.rod, rod = byId('rod');
    rod.hidden = !r;
    const lineText = r?.stage === 'waiting' ? '等鱼咬钩…' : r ? r.tension > FISH[r.species].danger - .09 ? '松手 · 拉力过高' : '按住空格收线' : '';
    if (r && !rod.firstChild) {
      const meter = document.createElement('progress'); meter.max = 1; meter.setAttribute('aria-label','鱼线拉力');
      rod.append(tag('span',''), meter);
    }
    if (r) { rod.firstChild.textContent = lineText; rod.lastChild.value = r.tension; }
  }

  return { canvas, hud, open, close, get page() { return page; }, refresh: show,
    ready() { byId('loading').hidden = true; },
    notify(text) { if (text !== memo) { memo = message = text; notice.textContent = text; byId('sheet-status').textContent = text; } },
    error(text) { const loading = byId('loading'); loading.classList.add('is-error'); loading.replaceChildren(line(text), button('重试连接', () => location.reload()), button('返回主菜单', () => { location.href = '/'; })); },
    pauseHint(text) { canvas.setAttribute('aria-label', text); },
  };
}
