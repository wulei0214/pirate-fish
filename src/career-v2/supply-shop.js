import { RULES, SUPPLIES } from './rules-config.js';
import { quoteSupplyPurchase, standardQuote } from './voyage.js';
import { supplyIcon, supplyStall } from './supply-icons.js';

const cents = n => (n / 100).toFixed(2);
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const available = (s, key) => Math.max(0, Math.ceil(SUPPLIES[key].max - s.stocks[key]));
const notes = { fuel: '机动航行消耗', food: '维持全船口粮', water: '出航饮水储备', ice: '减慢渔获老化', bait: '每次抛竿一份', medicine: '供船员伤病时用药', parts: '随船携带的修理材料' };
const categories = [
  ['全部', null], ['渔用', ['bait', 'ice']], ['食水', ['food', 'water']],
  ['燃油', ['fuel']], ['船务', ['medicine', 'parts']],
];

export function readSupplySelection(s, key, raw) {
  const invalid = error => ({ quantity: null, quote: null, error });
  const initial = quoteSupplyPurchase(s, key);
  if (!initial) return invalid('本港不供应此物资。');
  const max = available(s, key);
  if (!max) return invalid('库存已满。');
  const quantity = Number(raw);
  if (!/^[0-9]+$/.test(raw) || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > max) {
    return invalid(`请输入 1–${max} 的整数。`);
  }
  const quote = quoteSupplyPurchase(s, key, quantity);
  return { quantity, quote, error: quote.cost > Math.round(s.wallet * 100) ? '余额不足，请减少数量。' : '' };
}

// 按住期间只更新清单，避免重建按钮而丢失指针；普通键盘 click 则只走一步。
export function bindSupplyRepeat(control, step) {
  const win = control.ownerDocument.defaultView;
  let timer, pointerId;
  const finish = event => { if (event.pointerId === pointerId) stop(); };
  function stop() {
    clearTimeout(timer);
    const id = pointerId;
    pointerId = undefined;
    if (id !== undefined && control.hasPointerCapture?.(id)) control.releasePointerCapture(id);
    win.removeEventListener('pointerup', finish, true);
    win.removeEventListener('pointercancel', finish, true);
    win.removeEventListener('blur', stop);
  }
  const repeat = () => { if (step()) timer = setTimeout(repeat, 95); else stop(); };
  control.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary || control.disabled) return;
    stop();
    if (!step()) return;
    pointerId = event.pointerId;
    try { control.setPointerCapture?.(pointerId); }
    catch (error) { if (error.name !== 'NotFoundError') throw error; }
    win.addEventListener('pointerup', finish, true);
    win.addEventListener('pointercancel', finish, true);
    win.addEventListener('blur', stop);
    // 捕获保证鼠标离开按钮或移出窗口仍可释放；窗口同时监听原生取消。
    timer = setTimeout(repeat, 360);
  });
  control.addEventListener('lostpointercapture', finish);
  control.addEventListener('blur', stop);
  control.addEventListener('click', event => { if (event.detail === 0 && !control.disabled) step(); });
  return stop;
}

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
  if (handler) node.addEventListener('click', handler);
  return node;
}
function textPair(title, value, emphasis = false) {
  const cell = el('div', 'supply-stat');
  cell.append(el('span', '', title), el('strong', emphasis ? 'supply-gold' : '', value));
  return cell;
}

function portServices(s, preferences, tx, openDock, fuelNotes) {
  const footer = el('section', 'supply-footer');
  const controls = el('div', 'supply-actions');
  const totalStandard = standardQuote(s);
  const standard = button(`补到标准库存 · ${cents(totalStandard)} 金币`, () => tx({ type: 'stock-standard' }), 'follow-primary supply-standard', 'standard');
  standard.disabled = !totalStandard;
  controls.append(standard);
  if (s.docked === 'home') {
    const repairCost = cents(Math.round((100 - s.condition) * RULES.repairCents));
    const repair = button(s.condition >= 100 ? '修船' : `修船 · ${repairCost} 金币`, () => tx({ type: 'repair' }), '', 'repair');
    repair.title = `修至 100 船况：${repairCost} 金币`;
    repair.setAttribute('aria-label', '修船');
    repair.disabled = s.condition >= 100;
    controls.append(repair, button('申请家庭保底', () => tx({ type: 'relief' }), '', 'relief'));
  }
  controls.append(button(s.docked === 'home' ? '返回家里' : '返回码头', openDock, 'supply-return', 'back'));
  footer.append(controls);
  if (fuelNotes.length) {
    const tips = el('details', 'supply-tips'); tips.open = preferences.tips === true;
    tips.addEventListener('toggle', () => { if (tips.isConnected) preferences.tips = tips.open; });
    tips.append(el('summary', '', '航程估算与燃油提示'), ...fuelNotes.map(text => el('p', '', text))); footer.append(tips);
  }
  return footer;
}

export function createSupplyShop(s, preferences, actions, refresh, openDock, fuelNotes) {
  const home = s.docked === 'home';
  const allowed = Object.keys(SUPPLIES).filter(key => quoteSupplyPurchase(s, key) !== null);
  const root = el('div', 'supply-window');
  if (!allowed.length) {
    root.append(el('p', '', '本港暂未开放补给。'), button('返回码头', openDock));
    return root;
  }
  const filters = categories.filter(([, ids]) => !ids || ids.some(id => allowed.includes(id)));
  const category = filters.findIndex(([name]) => name === preferences.category);
  const [, ids] = filters[Math.max(0, category)];
  const listed = ids ? allowed.filter(id => ids.includes(id)) : allowed;
  const key = listed.includes(preferences.key) ? preferences.key : listed[0];
  const cfg = SUPPLIES[key], busy = !!preferences.busy, max = available(s, key);
  const select = (selected, group = preferences.category) => {
    if (busy) return;
    preferences.stopHold?.();
    preferences.key = selected;
    preferences.category = group;
    refresh();
  };
  const tx = async action => {
    if (preferences.busy || !root.isConnected) return;
    preferences.stopHold?.();
    preferences.restoreFocus = root.ownerDocument.activeElement?.dataset.supplyFocus;
    preferences.busy = true;
    refresh();
    try { await actions.act(action); }
    finally { preferences.busy = false; refresh(); }
  };
  root.setAttribute('aria-busy', String(busy));
  const top = el('div', 'supply-account');
  top.append(el('span', 'supply-port', home ? '母港 · 船上整备' : '珊瑚环礁 · 淡水与口粮'),
    textPair('金币', cents(Math.round(s.wallet * 100)), true), textPair('欠款', cents(Math.round(s.debt * 100))),
    textPair('船况', `${number.format(s.condition)} / 100`));
  root.append(top);

  const body = el('div', 'supply-body'), scene = el('div', 'supply-scene');
  scene.append(supplyStall());
  const ledger = el('section', 'supply-ledger');
  ledger.setAttribute('aria-label', '补给物资');
  const tabs = el('div', 'supply-filters');
  tabs.setAttribute('role', 'group'); tabs.setAttribute('aria-label', '物资分类');
  for (const [name] of filters) {
    const tab = button(name, () => select(key, name), 'supply-filter', `category-${name}`);
    tab.setAttribute('aria-pressed', String(name === filters[Math.max(0, category)][0]));
    tabs.append(tab);
  }
  const shelf = el('div', 'supply-list');
  shelf.setAttribute('role', 'group'); shelf.setAttribute('aria-label', '补给物资列表');
  for (const id of listed) {
    const item = SUPPLIES[id];
    const choose = button('', () => select(id), `supply-row supply-choose${id === key ? ' is-selected' : ''}`, `select-${id}`);
    choose.append(supplyIcon(id), el('strong', 'supply-name', item.name),
      el('span', 'supply-unit', `${number.format(item.cents / 100)} 金币`),
      el('span', 'supply-stock', `库存 ${number.format(s.stocks[id])} / ${item.max}`));
    choose.setAttribute('aria-pressed', String(id === key));
    choose.setAttribute('aria-label', `查看${item.name}，库存 ${number.format(s.stocks[id])} / ${item.max}，单价 ${number.format(item.cents / 100)} 金币`);
    shelf.append(choose);
  }
  ledger.append(tabs, shelf);

  const detail = el('section', 'supply-detail');
  detail.append(el('h2', 'supply-section', '购物清单'));
  const item = el('div', 'supply-detail-item'), label = el('div', 'supply-item-label');
  const units = el('span', 'supply-units');
  label.append(el('strong', '', cfg.name), el('span', '', notes[key]), units);
  item.append(supplyIcon(key), label);
  const counter = el('div', 'supply-counter');
  const stepper = el('div', 'supply-stepper');
  const amount = el('input');
  amount.id = 'v4-shop-quantity'; amount.type = 'text'; amount.inputMode = 'numeric'; amount.autocomplete = 'off';
  amount.dataset.supplyFocus = 'quantity'; amount.disabled = busy || !max;
  amount.value = String(Math.min(max, preferences.quantities[key] ?? 1));
  amount.setAttribute('aria-describedby', 'v4-shop-quantity-note');
  const caption = el('label', '', '购买数量'); caption.htmlFor = amount.id;
  const minus = button('−', null, '', 'minus'), plus = button('+', null, '', 'plus');
  minus.setAttribute('aria-label', `减少${cfg.name}购买数量`); plus.setAttribute('aria-label', `增加${cfg.name}购买数量`);
  stepper.append(minus, amount, plus);
  counter.append(caption, stepper);
  const total = el('div', 'supply-total'), price = el('strong'); price.id = 'v4-shop-total';
  total.append(el('span', '', '小计'), price);
  const status = el('p', 'supply-stock-note'); status.id = 'v4-shop-quantity-note'; status.role = 'status';
  const pay = button('购买', () => {
    const order = readSupplySelection(s, key, amount.value);
    if (!order.error) return tx({ type: 'buy', key, quantity: order.quantity });
  }, 'follow-primary supply-pay', 'confirm');
  const update = () => {
    const order = readSupplySelection(s, key, amount.value);
    if (order.quantity !== null) preferences.quantities[key] = order.quantity;
    amount.setAttribute('aria-invalid', String(!!max && !order.quote));
    price.textContent = order.quote ? `${cents(order.quote.cost)} 金币` : '—';
    units.textContent = order.quote ? `实购 ${number.format(order.quote.units)}` : `单价 ${number.format(cfg.cents / 100)} 金币`;
    if (status.textContent !== order.error) status.textContent = order.error;
    minus.disabled = busy || !max || order.quantity === 1;
    plus.disabled = busy || !max || order.quantity === max;
    pay.disabled = busy || !!order.error;
    return order.quantity;
  };
  const step = delta => {
    if (preferences.busy || !root.isConnected) return false;
    const quantity = readSupplySelection(s, key, amount.value).quantity;
    const next = quantity === null ? 1 : quantity + delta;
    if (next < 1 || next > max) return false;
    amount.value = String(next);
    update();
    return delta > 0 ? next < max : next > 1;
  };
  const stopMinus = bindSupplyRepeat(minus, () => step(-1)), stopPlus = bindSupplyRepeat(plus, () => step(1));
  preferences.stopHold = () => { stopMinus(); stopPlus(); };
  amount.addEventListener('input', update);
  amount.addEventListener('keydown', event => {
    if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    step(event.key === 'ArrowUp' ? 1 : -1);
  });
  update();
  detail.append(item, counter, total, status, pay);
  body.append(scene, ledger, detail);
  root.append(body, portServices(s, preferences, tx, () => { preferences.stopHold(); openDock(); }, fuelNotes));
  if (busy) for (const b of root.querySelectorAll('button')) b.disabled = true;
  return root;
}
