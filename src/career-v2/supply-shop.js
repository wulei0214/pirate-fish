import { RULES, SUPPLIES } from './rules-config.js';
import { quoteSupplyPurchase, standardQuote } from './voyage.js';
import { supplyIcon } from './supply-icons.js';

const cents = n => (n / 100).toFixed(2);
const unitPrice = n => new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(n / 100);
const stock = n => new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(n);
const nearLimit = (kind, value) => Math.max(0, Math.ceil(SUPPLIES[kind].max - value));
const notes = { fuel: '机动航行消耗', food: '维持全船口粮', water: '出航饮水储备', ice: '有冰时渔获老化更慢', bait: '每次抛竿使用一份', medicine: '供船员伤病时用药', parts: '随船携带的修理材料' };

function el(tag, name = '', text = '') {
  const node = document.createElement(tag);
  if (name) node.className = name;
  if (text) node.textContent = text;
  return node;
}
function button(text, handler, name = '', focusKey = null) {
  const node = el('button', name, text);
  node.type = 'button';
  if (focusKey) node.dataset.supplyFocus = focusKey;
  node.addEventListener('click', handler);
  return node;
}
function textPair(title, value, emphasis = false) {
  const cell = el('div', 'supply-stat');
  cell.append(el('span', '', title), el('strong', emphasis ? 'supply-gold' : '', value));
  return cell;
}

export function createSupplyShop(s, preferences, actions, refresh, openDock, fuelNotes) {
  const home = s.docked === 'home';
  const allowed = Object.keys(SUPPLIES).filter(key => quoteSupplyPurchase(s, key) !== null);
  const key = allowed.includes(preferences.key) ? preferences.key : allowed[0];
  const root = el('div', 'supply-window');
  if (!key) {
    root.append(el('p', '', '本港暂未开放补给。'), button('返回码头', openDock));
    return root;
  }
  const change = fn => { if (preferences.busy) return; fn(); refresh(); };
  const tx = async action => {
    if (preferences.busy) return;
    preferences.restoreFocus = document.activeElement?.dataset.supplyFocus;
    preferences.busy = true;
    refresh();
    try { await actions.act(action); }
    finally { preferences.busy = false; refresh(); }
  };
  const cashCents = Math.round(s.wallet * 100);
  const quantityFor = id => Math.min(nearLimit(id, s.stocks[id]), Math.max(1, preferences.quantities[id] ?? 1));
  const buy = id => {
    const quantity = quantityFor(id);
    if (quantity > 0) return tx({ type: 'buy', key: id, quantity });
  };
  const adjust = (id, delta, focus) => {
    const count = quantityFor(id);
    const control = button(delta > 0 ? '+' : '−', () => change(() => {
      preferences.key = id;
      preferences.quantities[id] = count + delta;
    }), '', focus);
    control.setAttribute('aria-label', `${delta > 0 ? '增加' : '减少'}${SUPPLIES[id].name}购买数量${focus.startsWith('row-') ? '，列表' : ''}`);
    control.disabled = !count || (delta < 0 ? count <= 1 : count >= nearLimit(id, s.stocks[id]));
    return control;
  };
  const cfg = SUPPLIES[key], quantity = quantityFor(key), quote = quoteSupplyPurchase(s, key, quantity);
  root.setAttribute('aria-busy', String(preferences.busy));

  const top = el('div', 'supply-account');
  top.append(el('span', 'supply-port', home ? '母港 · 船上整备' : '珊瑚环礁 · 淡水与口粮'),
    textPair('金币', cents(cashCents), true), textPair('欠款', cents(Math.round(s.debt * 100))),
    textPair('船况', `${stock(s.condition)} / 100`));
  root.append(top);

  const body = el('div', 'supply-body');
  const ledger = el('div', 'supply-ledger');
  ledger.append(el('h2', 'supply-section', '补给物资'));
  const table = el('div', 'supply-list');
  table.setAttribute('role', 'group'); table.setAttribute('aria-label', '补给物资列表');
  const head = el('div', 'supply-list-head');
  for (const title of ['物资', '库存 / 上限', '单价', '操作']) head.append(el('span', '', title));
  table.append(head);
  for (const id of allowed) {
    const item = SUPPLIES[id], count = quantityFor(id), price = quoteSupplyPurchase(s, id, count);
    const line = el('div', `supply-row${id === key ? ' is-selected' : ''}`);
    const choose = button('', () => change(() => { preferences.key = id; }), 'supply-choose', `select-${id}`);
    choose.append(supplyIcon(id), el('span', '', item.name));
    choose.setAttribute('aria-pressed', String(id === key));
    choose.setAttribute('aria-label', `查看${item.name}`);
    const order = button('购买', () => buy(id), 'supply-row-buy', `buy-${id}`);
    order.setAttribute('aria-label', `购买${item.name}，共 ${cents(price?.cost ?? 0)} 金币`);
    order.disabled = !price?.units || price.cost > cashCents;
    const rowControls = el('div', 'supply-row-actions'), rowStepper = el('div', 'supply-row-step');
    rowStepper.append(adjust(id, -1, `row-minus-${id}`), el('output', '', stock(price?.units ?? 0)), adjust(id, 1, `row-plus-${id}`));
    rowControls.append(rowStepper, order);
    line.append(choose, el('span', 'supply-stock', `${stock(s.stocks[id])} / ${item.max}`),
      el('span', 'supply-unit', `${unitPrice(item.cents)} 金币`), rowControls);
    table.append(line);
  }
  ledger.append(table);

  const detail = el('section', 'supply-detail');
  detail.setAttribute('aria-label', '购买详情');
  detail.append(el('h2', 'supply-section', '购买详情'));
  const hero = el('div', 'supply-detail-item'), label = el('div', 'supply-item-label');
  label.append(el('strong', '', cfg.name), el('span', '', notes[key]));
  hero.append(supplyIcon(key), label);
  const stats = el('div', 'supply-detail-stats');
  stats.append(textPair('当前库存 / 上限', `${stock(s.stocks[key])} / ${cfg.max}`), textPair('单价', `${unitPrice(cfg.cents)} 金币`));
  const counter = el('div', 'supply-counter');
  const stepper = el('div', 'supply-stepper');
  const amount = el('output', '', stock(quote?.units ?? 0)); amount.id = 'v4-shop-quantity'; amount.setAttribute('aria-label', '购买数量');
  stepper.append(adjust(key, -1, 'minus'), amount, adjust(key, 1, 'plus'));
  counter.append(el('span', '', '购买数量'), stepper);
  const total = el('div', 'supply-total');
  const price = el('strong', '', `${cents(quote?.cost ?? 0)} 金币`); price.id = 'v4-shop-total';
  total.append(el('span', '', '购买总价'), price);
  const unavailable = quote?.units ? quote.cost > cashCents ? '余额不足，请减少购买数量。' : '' : '库存已满。';
  const status = el('p', 'supply-stock-note', unavailable); status.role = 'status';
  const pay = button(`确认购买 · ${cfg.name}`, () => buy(key), 'follow-primary supply-pay', 'confirm');
  pay.disabled = !!unavailable;
  detail.append(hero, stats, counter, total, pay, status);
  body.append(ledger, detail);
  root.append(body);

  const footer = el('section', 'supply-footer');
  const controls = el('div', 'supply-actions');
  const totalStandard = standardQuote(s);
  const standard = button(`补到标准库存 · ${cents(totalStandard)} 金币`, () => tx({ type: 'stock-standard' }), 'follow-primary supply-standard', 'standard');
  standard.disabled = !totalStandard;
  controls.append(standard);
  if (home) {
    const repairCost = cents(Math.round((100 - s.condition) * RULES.repairCents));
    const repair = button(s.condition >= 100 ? '修船' : `修船 · ${repairCost} 金币`, () => tx({ type: 'repair' }), '', 'repair');
    repair.title = `修至 100 船况：${repairCost} 金币`;
    repair.setAttribute('aria-label', '修船');
    repair.disabled = s.condition >= 100;
    controls.append(repair, button('申请家庭保底', () => tx({ type: 'relief' }), '', 'relief'));
  }
  controls.append(button(home ? '返回家里' : '返回码头', openDock, 'supply-return', 'back'));
  footer.append(controls);
  if (fuelNotes.length) {
    const tips = el('details', 'supply-tips'); tips.open = preferences.tips === true;
    tips.addEventListener('toggle', () => { if (tips.isConnected) preferences.tips = tips.open; });
    tips.append(el('summary', '', '航程估算与燃油提示'), ...fuelNotes.map(text => el('p', '', text))); footer.append(tips);
  }
  root.append(footer);
  if (preferences.busy) for (const b of root.querySelectorAll('button')) b.disabled = true;
  return root;
}
