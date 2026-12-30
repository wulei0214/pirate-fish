import './career.css';
import { PORTS, REGIONS, SUPPLIES } from './config.js';
import { dispatch } from './simulation.js';
import { createCareerStore } from './save.js';
import { createSeaView } from './sea-view.js';
import { createGearControls } from './gear-controls.js';
import { GATE, distanceTo, moveHelm } from './helm.js';
import { berthFor, groundsFor, headingFromTo } from './map-coords.js';
import { createOceanFramePacer } from './frame-pacer.js';

const $ = id => document.getElementById(`career-${id}`);
const supplyNames = { fuel: '燃油', food: '食物', water: '淡水', ice: '冰块', bait: '饵料', medicine: '药品', parts: '修理材料' };
const roles = { captain: '船长', mate: '大副', cook: '厨师', engineer: '轮机／船匠', doctor: '船医', sailor: '水手' };
const sky = { fair: '晴', rain: '雨', storm: '风暴' };
const regionNames = { home: '母港海域', ocean: '远洋海区' };
const grounds = { coast: '近岸', shelf: '外陆架', shoal: '远洋浅滩', trench: '远洋沟缘' };
const expenseNames = { supplies: '补给', wages: '工资', repair: '维修', treatment: '治疗与休整', rescue: '救援', upgrade: '改装' };
const gearNames = { rod: '竿线钓', seine: '围网', pot: '蟹笼' };
const actionNames = { reel: '收线', circle: '下网', close: '封圈', haul: '回收', sort: '分拣' };
const reasons = {
  'storage-read-failed': '无法读取存档，请检查浏览器设置。', 'storage-write-failed': '无法保存，本次操作未提交。',
  'stale-state': '存档已在另一页面更新，请刷新后继续。', 'invalid-save': '存档损坏，已保留原始记录。',
  'unsupported-version': '此版本无法读取该存档，已保留原始记录。', funds: '金币不足。',
  'invalid-supplies': '请检查补给用量。', unfit: '船况或船员健康不足，请在港内处理。',
  'rough-sea': '浪高超过作业上限。', 'wrong-ground': '请回到对应的作业海区。',
  'gear-restricted': '母港海域禁止围网。', bait: '饵料不足。', capacity: '鱼舱或渔场额度已满。',
  'wrong-gear-stage': '作业时间未到，请查看当前阶段。', 'gear-unavailable': '当前无法开始新作业。',
  'not-ready-to-dock': '请完成作业并驶入港口。', 'invalid-route': '当前无法进入航道，请结束甲板作业。',
  'treatment-unavailable': '该船员无需治疗或药品不足。', 'maintenance-unavailable': '无需维护或修理材料不足。',
  'service-unneeded': '船员和船体无需港内修整。', 'already-upgraded': '节油改装已安装。',
};
const events = {
  weather: event => `天气转为${sky[event.weather]}`, sick: event => `船员 ${event.crewId.slice(5)} 出现伤病`,
  treated: event => `已治疗船员 ${event.crewId.slice(5)}`, rescue: event => `救援返港 · ${rescueReason(event.reason)}`,
};
const rescueReason = reason => ({ fuel: '燃油用尽', hull: '船体受损', crew: '船员健康危急', overdue: '超过最晚返航时间' })[reason] ?? reason;
const number = value => Number(value).toFixed(1);
const clockLabel = hour => `第 ${Math.floor(hour / 24) + 1} 日 ${String(hour % 24).padStart(2, '0')}:00`;

async function start() {
  let persistence;
  try { persistence = createCareerStore(window.localStorage); }
  catch { $('app').setAttribute('aria-busy', 'false'); $('status').textContent = reasons['storage-read-failed']; return; }
  const loaded = persistence.load();
  if (!loaded.ok) { $('app').setAttribute('aria-busy', 'false'); $('status').textContent = reasons[loaded.reason] ?? '无法打开航次存档。'; return; }
  let state = loaded.state;
  const view = await createSeaView($('sea'));
  const gearControl = createGearControls(state.config);
  const currentRegion = () => state.trip?.region ?? state.port;
  const currentBerth = () => berthFor(currentRegion());
  const ship = { ...currentBerth(), speed: 0, seconds: 0, mode: 'hybrid', pull: false };
  const keys = new Set();
  const activeCodes = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyX', 'KeyE', 'KeyP', 'Space']);
  let paused = false;
  let elapsed = 0;
  let gauge = null;
  let wasGearReady = null;
  let sceneTime = 0;
  let transitSpeed = null;
  let localSpeed = 0;
  let committing = false;
  const mode = () => $('mode').value;
  const duty = () => $('duty').value;
  const status = message => { $('status').textContent = message; };
  const regionGrounds = () => groundsFor(currentRegion());
  const groundIndex = () => {
    const targets = regionGrounds();
    return targets.reduce((nearest, target, i) => distanceTo(ship, target) < distanceTo(ship, targets[nearest]) ? i : nearest, 0);
  };
  function resetShip(point = currentBerth(), heading = point.heading) {
    Object.assign(ship, { x: point.x, z: point.z, heading, speed: 0, pull: false });
    localSpeed = 0;
    keys.clear();
  }
  if (state.trip?.transit) resetShip(GATE, headingFromTo(currentBerth(), GATE));
  else if (state.phase === 'sailing' && state.trip.gear) {
    const index = REGIONS[state.trip.region].grounds.indexOf(state.trip.gear.ground);
    const point = state.trip.gear.region === state.trip.region ? (state.trip.gear.anchor ?? regionGrounds()[index] ?? currentBerth()) : currentBerth();
    ship.x = point.x;
    ship.z = point.z;
  }

  async function apply(command, success) {
    if (committing) return false;
    committing = true;
    try {
      const commit = () => applyNow(command, success);
      return navigator.locks ? await navigator.locks.request('haidao.ocean-career.v1', commit) : commit();
    } catch {
      status(reasons['storage-write-failed']);
      if (command.type === 'tick') setPaused(true);
      return false;
    } finally { committing = false; }
  }

  function applyNow(command, success) {
    const from = currentRegion();
    const sailing = state.phase === 'sailing';
    const previousTransit = state.trip?.transit;
    const previousDistance = state.trip?.distance;
    const result = persistence.apply(state, command);
    if (!result.ok) {
      status(reasons[result.reason] ?? result.reason ?? '无法执行该操作。');
      if (command.type === 'tick') setPaused(true);
      return false;
    }
    state = result.state;
    if (!state.trip?.transit) transitSpeed = null;
    else if (command.type === 'tick' && previousTransit) transitSpeed = state.trip.distance - previousDistance;
    if (command.type === 'depart' || command.type === 'settle' || (sailing && state.phase === 'arrived')) resetShip();
    if (currentRegion() !== from && state.phase === 'sailing') resetShip(GATE, headingFromTo(GATE, currentBerth()));
    gauge = gearControl.update(state.trip?.gear ?? null, ship, 0);
    if (typeof success === 'function') status(success(result));
    else if (success) status(success);
    if (result.reason && command.type === 'tick') status(`救援返港 · ${rescueReason(result.reason)}`);
    render();
    return true;
  }

  function setPaused(value) {
    paused = value;
    keys.clear();
    $('pause').setAttribute('aria-pressed', String(paused));
    $('pause').textContent = paused ? '继续航行' : '暂停';
    refreshActions();
  }

  for (const [key, name] of Object.entries(supplyNames)) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.name = key;
    input.type = 'number';
    input.required = true;
    input.min = '0';
    input.max = String(state.config[key] * state.config.stockLimit);
    input.step = 'any';
    input.value = String(state.config[key]);
    label.append(name, input);
    $('supply-inputs').append(label);
  }
  const stocks = () => Object.fromEntries(SUPPLIES.map(key => [key, $('supplies').elements.namedItem(key).valueAsNumber]));
  function updateOrder() {
    const price = Object.entries(stocks()).reduce((sum, [key, amount]) => sum + amount * state.config[`${key}Price`], 0);
    $('order').textContent = Number.isFinite(price) ? `补给费用 ${number(price)} 金币` : '请填写全部补给数量。';
  }

  function receiptRows(container, receipt) {
    container.replaceChildren();
    if (!receipt) return;
    const heading = document.createElement('h3');
    heading.textContent = `航次 ${receipt.id} · ${PORTS[receipt.port].name}`;
    const table = document.createElement('dl');
    const rows = [['渔获净重', `${number(receipt.soldKg)} 千克`], ['航程', `${number(receipt.distance)} 海里`],
      ['渔获收入', number(receipt.revenue)], ...Object.entries(receipt.expenses).map(([key, value]) => [expenseNames[key], number(value)]), ['净收益', number(receipt.net)]];
    if (receipt.lossReason) rows.push(['救援原因', rescueReason(receipt.lossReason)]);
    for (const [label, value] of rows) {
      const term = document.createElement('dt'); const definition = document.createElement('dd');
      term.textContent = label; definition.textContent = value; table.append(term, definition);
    }
    container.append(heading, table);
  }

  function quote() {
    if (state.phase !== 'arrived') return;
    const result = dispatch(structuredClone(state), settleCommand());
    receiptRows($('quote'), result.receipt);
    if (!result.ok) $('quote').textContent = reasons[result.reason] ?? result.reason;
    $('settle').disabled = !result.ok;
  }
  const settleCommand = () => ({ type: 'settle', id: state.trip.id, repair: $('repair').checked, upgrade: $('upgrade').checked });

  function refreshActions() {
    const t = state.trip;
    const sailing = state.phase === 'sailing';
    const work = t?.gear;
    $('cross').disabled = !sailing || paused || !!t.transit || distanceTo(ship, GATE) > state.config.gateReach || (work && work.type !== 'pot');
    $('dock').disabled = !sailing || paused || !!t.transit || !!work || distanceTo(ship, currentBerth()) > state.config.dockReach || Math.abs(ship.speed) > state.config.dockSpeedLimit || state.clock === t.start;
    $('maintain').disabled = !sailing || paused || t.stocks.parts <= 0 || state.condition >= 100;
    $('gear-options').hidden = Boolean(work);
    $('active-gear').hidden = !work;
    for (const button of $('gear-options').querySelectorAll('button')) button.disabled = !sailing || paused || !!t.transit
      || distanceTo(ship, regionGrounds()[groundIndex()]) > state.config.groundReach || !REGIONS[currentRegion()].gear.includes(button.dataset.gear);
    if (work) {
      const result = gearControl.action(work);
      const readyToClose = work.stage !== 'setting' || work.hours >= state.config.seineHours;
      $('gear-act').disabled = paused || !!t.transit || work.region !== t.region || !result.ok || !readyToClose;
      $('gear-act').textContent = actionNames[result.action] ?? '确认作业';
      const text = `${gearNames[work.type]} · ${gauge?.hint ?? ''}${readyToClose ? '' : ` · 铺网 ${work.hours}/${state.config.seineHours} 小时`}`;
      if ($('gear-description').textContent !== text) $('gear-description').textContent = text;
    } else if ($('gear-description').textContent !== '驶近渔场后选择作业。') $('gear-description').textContent = '驶近渔场后选择作业。';
  }

  function render() {
    const t = state.trip;
    const region = currentRegion();
    const condition = state.climate;
    $('summary').textContent = `${clockLabel(state.clock)} · ${sky[condition.weather]} · 资金 ${number(state.wallet)} 金币 · 船况 ${number(state.condition)}`;
    $('port').hidden = state.phase !== 'port';
    $('navigation').hidden = state.phase !== 'sailing';
    $('arrived').hidden = state.phase !== 'arrived';
    $('crew').querySelector('summary').textContent = `船员 · ${state.crew.length} 人${state.crew.some(p => p.sick) ? ' · 有伤病' : ''}`;
    const crewRows = state.crew.map((person, i) => {
      const row = document.createElement('li');
      row.textContent = `${String(i + 1).padStart(2, '0')} ${roles[person.role]} · 饱食 ${number(person.satiety)} · 疲劳 ${number(person.fatigue)} · 健康 ${number(person.health)} · 士气 ${number(person.morale)} · ${number(person.temperature)}°C · 潮湿 ${number(person.wet)}`;
      if (state.phase === 'sailing' && t.stocks.medicine >= state.config.medicineDose && person.health < 100) {
        const treatment = document.createElement('button'); treatment.type = 'button'; treatment.textContent = '用药';
        treatment.addEventListener('click', () => apply({ type: 'treat', crewId: person.id }, '治疗已记录。'));
        row.append(' ', treatment);
      }
      return row;
    });
    $('crew-list').replaceChildren(...crewRows);
    const lastEvents = t?.events ?? state.ledger.at(-1)?.events ?? [];
    $('event-list').replaceChildren(...lastEvents.slice(-10).reverse().map(event => {
      const row = document.createElement('li'); row.textContent = `${clockLabel(event.hour)} · ${events[event.type]?.(event) ?? event.type}`; return row;
    }));
    if (state.phase === 'port') {
      $('market').textContent = `母港鱼价 ${state.config.fishPrice}，蟹价 ${state.config.crabPrice} 金币/千克。远洋港限量 ${state.config.orderKg} 千克鱼单加价 ${Math.round((state.config.oceanMarketFish - 1) * 100)}%，蟹价为母港的 ${Math.round(state.config.oceanMarketCrab * 100)}%。`;
      receiptRows($('last-receipt'), state.ledger.at(-1));
      updateOrder();
    }
    if (t && state.phase === 'sailing') {
      const mass = t.catch.reduce((sum, batch) => sum + batch.kg, 0);
      const fresh = t.catch.reduce((sum, batch) => sum + batch.kg * Math.max(state.config.freshFloor, 1 - batch.age / state.config.freshHours), 0);
      $('inventory').textContent = `${SUPPLIES.map(key => `${supplyNames[key]} ${number(t.stocks[key])}`).join(' · ')} · 鱼舱 ${number(mass)}/${state.config.holdKg} 千克${mass > 0 ? ` · 鲜度 ${Math.round(fresh / mass * 100)}%` : ''}`;
    }
    $('location').textContent = `${regionNames[region]} · ${condition.forecast.hour > state.clock ? `${clockLabel(condition.forecast.hour)} 预计${sky[condition.forecast.weather]}` : `当前${sky[condition.weather]}`}`;
    $('upgrade').parentElement.hidden = state.upgraded;
    if (state.upgraded) $('upgrade').checked = false;
    quote();
    refreshActions();
  }

  function gearAction() {
    ship.pull = keys.has('Space');
    gauge = gearControl.update(state.trip?.gear ?? null, ship, 0);
    refreshActions();
    if ($('gear-act').disabled) return;
    const action = gearControl.action(state.trip?.gear);
    if (!action.ok) { status(action.reason); return; }
    apply({ type: 'work', action: action.action, quality: action.quality }, result => result.caught === undefined
      ? `${actionNames[action.action]}完成。` : result.caught > 0 ? `入舱 ${number(result.caught)} 千克。` : '未入舱，渔获脱钩、放回或超出舱容。');
  }

  $('supplies').addEventListener('input', updateOrder);
  $('supplies').addEventListener('submit', async event => {
    event.preventDefault();
    if (await apply({ type: 'depart', stocks: stocks() }, '已出港。')) {
      elapsed = 0; setPaused(false); $('sea').focus();
    }
  });
  $('service').addEventListener('click', () => apply({ type: 'service' }, result => `维修与治疗花费 ${number(result.cost)} 金币。`));
  $('cross').addEventListener('click', () => apply({ type: 'sail', to: REGIONS[currentRegion()].next, mode: mode() }, '进入跨区航段。'));
  $('dock').addEventListener('click', async () => { if (await apply({ type: 'dock' }, '已靠港，请核对账单。')) $('settle').focus(); });
  $('maintain').addEventListener('click', () => apply({ type: 'maintain' }, '已使用修理材料。'));
  $('pause').addEventListener('click', () => setPaused(!paused));
  for (const button of $('gear-options').querySelectorAll('button')) button.addEventListener('click', async () => {
    if (await apply({ type: 'begin', gear: button.dataset.gear, ground: REGIONS[currentRegion()].grounds[groundIndex()], anchor: { x: ship.x, z: ship.z } }, '已开始作业。')) $('sea').focus();
  });
  $('gear-act').addEventListener('click', gearAction);
  $('gear-cancel').addEventListener('click', () => apply({ type: 'cancel' }, '已结束作业。'));
  $('settle').addEventListener('click', async () => {
    if (state.phase === 'arrived' && await apply(settleCommand(), '结算已保存。')) $('depart').focus();
  });
  $('repair').addEventListener('change', quote);
  $('upgrade').addEventListener('change', quote);

  function keyDown(event) {
    if (!activeCodes.has(event.code) || event.altKey || event.ctrlKey || event.metaKey || event.isComposing || state.phase !== 'sailing') return;
    if (event.target.closest('input, select, button, summary, a') && event.code !== 'KeyP') return;
    event.preventDefault();
    if (!event.repeat && event.code === 'KeyP') { setPaused(!paused); return; }
    if (paused) return;
    if (!event.repeat && event.code === 'KeyE') {
      if (state.trip.gear) gearAction();
      else if (!$('cross').disabled && ($('dock').disabled || distanceTo(ship, GATE) < distanceTo(ship, currentBerth()))) $('cross').click();
      else if (!$('dock').disabled) $('dock').click();
      return;
    }
    keys.add(event.code);
  }
  window.addEventListener('keydown', keyDown);
  window.addEventListener('keyup', event => keys.delete(event.code));
  window.addEventListener('blur', () => { if (state.phase === 'sailing') setPaused(true); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && state.phase === 'sailing') setPaused(true); });
  const held = (...codes) => Number(codes.some(code => keys.has(code)));
  let previous = performance.now();
  let elapsedUi = 0;
  const shouldDraw = createOceanFramePacer();
  function frame(now) {
    const dt = Math.min(.05, Math.max(0, (now - previous) / 1000));
    previous = now;
    if (state.phase === 'sailing' && !paused && !document.hidden) {
      sceneTime += dt;
      ship.pull = !!held('Space');
      if (!state.trip.transit) {
        localSpeed = moveHelm(ship, { steer: held('ArrowRight', 'KeyD') - held('ArrowLeft', 'KeyA'),
          throttle: held('ArrowUp', 'KeyW') - held('ArrowDown', 'KeyS'), brake: !!held('KeyX') }, dt, mode(), state.trip.weather, state.config, state.trip.region);
      }
      gauge = gearControl.update(state.trip.gear, ship, dt);
      elapsed += dt;
      if (elapsed >= state.config.hourSeconds && !committing) { elapsed -= state.config.hourSeconds; apply({ type: 'tick', duty: duty(), mode: mode() }); }
    }
    const quality = state.trip?.gear?.index;
    elapsedUi += dt;
    if (elapsedUi >= .12 || quality !== wasGearReady) {
      wasGearReady = quality; elapsedUi = 0;
      refreshActions();
      const t = state.trip;
      const bearing = target => `${number(distanceTo(ship, target))} 格`;
      const guide = t?.transit ? `跨区航行 · 剩余 ${number(t.transit.remaining)} 海里 · 船速 ${paused ? '已暂停' : transitSpeed === null ? '待测' : `${number(transitSpeed)} 节`}`
        : state.phase === 'sailing' ? `位置 ${number(ship.x)}, ${number(ship.z)} · 航向 ${Math.round((ship.heading * 180 / Math.PI + 360) % 360)}° · 船速 ${paused ? '已暂停' : `${number(localSpeed)} 格/秒`} · 港口 ${bearing(currentBerth())} · 航道 ${bearing(GATE)} · ${grounds[REGIONS[currentRegion()].grounds[groundIndex()]]} ${bearing(regionGrounds()[groundIndex()])} · WASD 驾驶 · X 刹停 · E 操作`
          : '试航海图 · 港口 → 外海航道 → 相邻海区';
      if ($('guide').textContent !== guide) $('guide').textContent = guide;
    }
    if (shouldDraw(now)) {
      ship.seconds = sceneTime;
      ship.mode = mode();
      ship.gear = state.trip?.gear?.region === currentRegion() && !state.trip?.transit ? gauge : null;
      view.draw(state, ship);
    }
    requestAnimationFrame(frame);
  }
  render();
  $('app').setAttribute('aria-busy', 'false');
  requestAnimationFrame(frame);
}

start().catch(error => {
  console.error('远洋生涯启动失败', error);
  $('app').setAttribute('aria-busy', 'false');
  $('status').textContent = '无法启动远洋生涯，请检查 WebGL 或本地存档。';
});
