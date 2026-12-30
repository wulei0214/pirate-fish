import { OFFSHORE_GROUNDS, OFFSHORE_SCHOOLS, OFFSHORE_SETTINGS, OFFSHORE_FUEL, OFFSHORE_RESULTS } from './offshore-config.js';
import { offshoreInteraction } from './offshore-loop.js';
import { CLASSIC_ISLANDS } from './world-data.js';

const NS = 'http://www.w3.org/2000/svg';
const number = value => Number.isFinite(value) ? value.toFixed(1) : '—';
const text = (el, value) => { if (el && el.textContent !== String(value)) el.textContent = String(value); };
const stateLabels = { carried: '船上待投放', soaking: '浸泡中', ready: '可以起笼', hauling: '起笼中', retrieved: '已回收' };
const disposition = { male: '符合游戏内留取条件，活体暂存', undersized: '未达游戏内规格，放回海中', female: '雌蟹，放回海中', empty: '空笼，记录本次结果' };

// 只读渲染航次。目标选择仅影响海图文字，玩法校验和状态变更全部交给回调。
export function createOffshoreUI({ islands = CLASSIC_ISLANDS, returnWaypoints = [], onEnter, onStart, onInteract, onSort, onMenu, onRestart, onFocusControls, onNet, onCancelNet } = {}) {
  const $ = id => document.getElementById(id);
  const preparation = $('offshore-preparation'), hud = $('offshore-hud'), report = $('offshore-report');
  const canvas = $('game-canvas'), targetSelect = $('offshore-target'), sortPanel = $('offshore-sort-panel');
  const bind = (id, callback) => $(id)?.addEventListener('click', event => { event.preventDefault(); callback?.(); });
  let current = null, dialog = null, sortingPot = null, targetId = 'port';
  let lastPots = '', lastReport = '', lastAudit = '';
  const active = () => current?.run?.phase === 'active' && !current.paused;
  bind('menu-offshore-loop', onEnter);
  bind('offshore-start', onStart);
  bind('offshore-preparation-menu', onMenu);
  bind('offshore-report-menu', onMenu);
  bind('offshore-again', onRestart);
  bind('offshore-interact', () => { if (active()) onInteract?.(); });
  bind('offshore-net', () => { if (active()) onNet?.(); });
  bind('offshore-net-cancel', () => { if (active()) onCancelNet?.(); });
  bind('offshore-sort', () => { if (active() && sortingPot) onSort?.(sortingPot.potId); });
  targetSelect.addEventListener('change', () => { targetId = targetSelect.value; renderNavigation(); });
  for (const type of ['keydown', 'keyup']) targetSelect.addEventListener(type, event => event.stopPropagation());
  targetSelect.addEventListener('focus', () => onFocusControls?.());

  function element(tag, value, className) {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = value;
    if (className) node.className = className;
    return node;
  }
  function svg(tag, attributes, parent) {
    const node = document.createElementNS(NS, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    parent.append(node);
    return node;
  }
  const chartIslands = $('offshore-chart-islands');
  for (const island of islands) svg('circle', { cx: island.x, cy: island.z, r: island.radius, 'aria-label': island.name }, chartIslands);
  const bGround = OFFSHORE_GROUNDS.find(ground => ground.id === 'B');
  const returnLine = returnWaypoints.length ? svg('polyline', {
    fill: 'none', stroke: '#ffe8a0', 'stroke-width': 3, 'stroke-dasharray': '6 4', visibility: 'hidden',
  }, chartIslands) : null;
  const schoolMarkers = new Map();
  for (const school of OFFSHORE_SCHOOLS) {
    const marker = svg('g', {}, $('offshore-chart-markers'));
    svg('circle', { r: 6, class: 'offshore-chart-school' }, marker);
    text(svg('text', { x: 8, y: 4, class: 'offshore-chart-text' }, marker), school.name.replace('远海', ''));
    schoolMarkers.set(school.id, marker);
  }
  for (const ground of OFFSHORE_GROUNDS) {
    const marker = svg('g', { transform: `translate(${ground.x} ${ground.z})` }, $('offshore-chart-markers'));
    svg('rect', { x: -7, y: -7, width: 14, height: 14, class: 'offshore-chart-ground' }, marker);
    text(svg('text', { x: -4, y: 4, class: 'offshore-chart-letter' }, marker), ground.id);
    const card = element('article', undefined, 'offshore-ground');
    card.append(element('h3', `${ground.id} · ${ground.name}`), element('p', ground.description),
      element('small', ground.id === 'A' ? '结果较稳定，空笼概率较低。' : '空笼概率较高，可与 A 比较本次作业结果。'));
    $('offshore-ground-cards').append(card);
  }
  const portMarker = svg('g', {}, $('offshore-chart-markers'));
  svg('path', { d: 'M-6-6H6V6H-6Z', class: 'offshore-chart-port' }, portMarker);
  text(svg('text', { x: 9, y: 4, class: 'offshore-chart-text' }, portMarker), '港口');
  const potMarkers = Array.from({ length: OFFSHORE_SETTINGS.potCount }, () => svg('circle', { r: 4, class: 'offshore-chart-pot' }, $('offshore-chart-pots')));
  const targetOptions = [{ id: 'port', name: '港口' }, ...OFFSHORE_GROUNDS.map(g => ({ ...g, id: `ground-${g.id}`, name: `${g.id} · ${g.name}` })), ...OFFSHORE_SCHOOLS.map(s => ({ ...s, id: `school-${s.id}` }))];
  targetSelect.append(...targetOptions.map(option => {
    const node = element('option', option.name);
    node.value = option.id;
    return node;
  }));
  targetSelect.value = targetId;

  function targets() {
    return [{ id: 'port', name: '港口', ...current.run.port },
      ...OFFSHORE_GROUNDS.map(g => ({ ...g, id: `ground-${g.id}`, name: `${g.id} · ${g.name}` })),
      ...OFFSHORE_SCHOOLS.map(s => ({ ...s, ...(current.schools ?? []).find(item => item.id === s.id), id: `school-${s.id}` }))];
  }
  function renderNavigation() {
    if (!current?.run) return;
    const goal = targets().find(item => item.id === targetId) ?? targets()[0];
    const boat = current.boat ?? {};
    const dx = goal.x - boat.x, dz = goal.z - boat.z;
    const direction = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'][(Math.round(Math.atan2(dx, -dz) / (Math.PI / 4)) + 8) % 8];
    const showReturnLine = returnLine && goal.id === 'port';
    returnLine?.setAttribute('visibility', showReturnLine ? 'visible' : 'hidden');
    text($('offshore-bearing'), `${goal.name} · ${direction ?? '—'} · ${number(Math.hypot(dx, dz))} 格${showReturnLine ? ' · 从 B 场返港沿虚线绕礁' : ''}`);
  }
  function focusable(panel) {
    return Array.from(panel?.querySelectorAll('button') ?? []).filter(button => !button.hidden && !button.disabled && !button.closest?.('[inert]'));
  }
  function setDialog(next, paused) {
    if (next === dialog) return;
    const old = dialog;
    dialog = next;
    if (next) (focusable(next)[0] ?? next).focus();
    else if (!paused && old?.contains?.(document.activeElement)) canvas?.focus();
  }
  function keydown(event) {
    if (event.key === 'Tab' && dialog && !dialog.hidden) {
      const buttons = focusable(dialog), index = buttons.indexOf(document.activeElement);
      if (index < 0 || index === (event.shiftKey ? 0 : buttons.length - 1)) {
        event.preventDefault();
        (buttons.at(event.shiftKey ? -1 : 0) ?? dialog).focus();
      }
    }
    if (event.key?.toLowerCase() !== 'e' || event.repeat || event.altKey || event.ctrlKey || event.metaKey || !active()) return;
    if (event.target?.isContentEditable || /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(event.target?.tagName)) return;
    event.preventDefault();
    onInteract?.();
  }
  document.addEventListener('keydown', keydown);

  function renderPots(run) {
    const key = run.pots.map(pot => `${pot.potId}:${pot.state}:${pot.groundId}:${Math.ceil(pot.soakSeconds)}:${Math.floor(pot.haulSeconds * 10)}:${pot.state === 'retrieved' ? pot.catch : ''}:${pot.sorted}`).join('|');
    if (key === lastPots) return;
    lastPots = key;
    $('offshore-pots').replaceChildren(...run.pots.map(pot => {
      const remaining = Math.max(0, OFFSHORE_SETTINGS.soakSeconds - pot.soakSeconds);
      const detail = pot.state === 'soaking' ? ` · 还需 ${Math.ceil(remaining)} 模拟秒`
        : pot.state === 'hauling' ? ` · ${number(pot.haulSeconds)} / ${OFFSHORE_SETTINGS.haulSeconds} 秒`
          : pot.state === 'retrieved' ? ` · ${OFFSHORE_RESULTS[pot.catch] ?? '结果待确认'}${pot.sorted ? ' · 已分拣' : ' · 待分拣'}` : '';
      const node = element('li', `${pot.potId} · ${pot.groundId ?? '未选渔场'} · ${stateLabels[pot.state] ?? pot.state}${detail}`);
      node.dataset.potId = pot.potId;
      node.dataset.state = pot.state;
      return node;
    }));
  }
  function renderReport(run) {
    const data = run.report;
    const key = JSON.stringify(data ?? null);
    if (key === lastReport) return;
    lastReport = key;
    if (!data) {
      $('offshore-report-summary').replaceChildren(element('dt', '报告状态'), element('dd', '尚无交付记录'));
      $('offshore-report-pots').replaceChildren();
      return;
    }
    const rows = [['实际耗时', `${number(data.elapsed)} 秒`], ['航行距离', `${number(data.distance)} 格`],
      ['已投蟹笼', `${data.deployedCount} 只`], ['成熟雄蟹活体暂存', `${data.male} 只`], ['放回个体', `${data.released} 只`], ['空笼', `${data.empty} 只`],
      ['远海观察', data.observedOffshore ? `已完成 · ${data.observations?.length ?? 0} 次记录` : '未完成'],
      ['燃油消耗', number(data.fuelUsed)], ['港口补油', number(data.fuelAdded)], ['返港剩余燃油', number(data.fuelRemaining)]];
    if (data.netFish) rows.push(['围网渔获', `${data.netFish} 尾`]);
    $('offshore-report-summary').replaceChildren(...rows.flatMap(([label, value]) => [element('dt', label), element('dd', value)]));
    $('offshore-report-pots').replaceChildren(...data.pots.map(pot => element('li', `${pot.potId} · ${pot.groundId ?? '未投放'} · 实际浸泡 ${number(pot.soakSeconds)} 模拟秒 · ${stateLabels[pot.state] ?? pot.state} · ${OFFSHORE_RESULTS[pot.catch] ?? '无捕获记录'} · ${pot.sorted ? '分拣已确认' : '未分拣'}`)));
  }
  function renderActive(run, boat, schools, net) {
    text($('offshore-clock'), `${number(run.time)} 模拟秒`);
    text($('offshore-fuel'), `燃油 ${number(run.fuel)}`);
    $('offshore-fuel-warning').hidden = run.fuel > OFFSHORE_FUEL.lowThreshold;
    text($('offshore-fuel-warning'), run.fuel <= 0 ? '燃油用尽：应急低速仍可返港，请查看港口方位。' : '燃油偏低：请预留返航余量。');
    renderPots(run);
    const interaction = offshoreInteraction(run, boat);
    hud.dataset.netActive = String(Boolean(net?.active));
    text($('offshore-interact'), `E · ${net?.active ? net.label : interaction.label || '查看作业条件'}`);
    text($('offshore-interact-reason'), net?.active ? net.detail : interaction.reason || '接近作业点并减速后交互');
    if ($('offshore-net-tools')) {
      $('offshore-net-tools').hidden = !net?.visible;
      $('offshore-net').hidden = Boolean(net?.active);
      $('offshore-net').disabled = !net?.enabled;
      $('offshore-net-cancel').hidden = !net?.active;
      text($('offshore-net-detail'), net?.active ? '' : net?.detail ?? '');
      $('offshore-interact').disabled = Boolean(net?.active && !net.enabled);
    }
    hud.dataset.interaction = interaction.kind ?? '';
    sortingPot = run.pots.find(pot => pot.state === 'retrieved' && !pot.sorted) ?? null;
    sortPanel.hidden = !sortingPot;
    if (sortingPot) {
      text($('offshore-sort-result'), `${sortingPot.potId} · ${OFFSHORE_RESULTS[sortingPot.catch]}：${disposition[sortingPot.catch]}。请确认分拣。`);
      text($('offshore-sort'), sortingPot.catch === 'male' ? '确认活体暂存' : sortingPot.catch === 'empty' ? '确认空笼记录' : '确认放回');
      $('offshore-sort').dataset.potId = sortingPot.potId;
    }
    const observations = run.observations ?? [];
    const target = run.observation?.targetSchoolId;
    const progress = target == null ? 0 : run.observation.progress?.[target] ?? 0;
    text($('offshore-observation'), progress > 0
      ? `静观中 · ${Math.min(100, Math.floor(progress / 2.5 * 100))}% · 保持低速与安静`
      : observations.length ? `远海观察已记录 ${observations.length} 种 · 本次发现保存在航次报告`
        : '远海观察：靠近鱼群至10格内，船速≤1.8，静观2.5秒');
    $('offshore-chart-boat').setAttribute('transform', `translate(${boat.x} ${boat.z}) rotate(${180 - (boat.heading ?? 0) * 180 / Math.PI})`);
    portMarker.setAttribute('transform', `translate(${run.port.x} ${run.port.z})`);
    if (returnLine) returnLine.setAttribute('points', [[bGround.x, bGround.z], ...returnWaypoints, [run.port.x, run.port.z]].join(' '));
    for (const config of OFFSHORE_SCHOOLS) {
      const school = schools.find(item => item.id === config.id) ?? config;
      schoolMarkers.get(config.id).setAttribute('transform', `translate(${school.x} ${school.z})`);
    }
    potMarkers.forEach((marker, index) => {
      const pot = run.pots[index], visible = pot && !['carried', 'retrieved'].includes(pot.state);
      marker.setAttribute('visibility', visible ? 'visible' : 'hidden');
      if (visible) marker.setAttribute('transform', `translate(${pot.x} ${pot.z})`);
    });
    renderNavigation();
  }
  return {
    update({ run, boat = {}, schools = [], paused = false, metrics = null, net = null } = {}) {
      current = { run, boat, schools, paused };
      const next = !paused && (run?.phase === 'preparing' ? preparation : run?.phase === 'completed' ? report : null);
      preparation.hidden = next !== preparation;
      report.hidden = next !== report;
      hud.hidden = !run || run.phase !== 'active' || paused;
      setDialog(next, paused);
      if (!run) return;
      for (const [name, value] of Object.entries({ phase: run.phase, paused, boatX: boat.x, boatZ: boat.z, boatSpeed: boat.speed, boatHeading: boat.heading, time: run.time, fuel: run.fuel })) hud.dataset[name] = String(value);
      const publicRun = { ...run, seed: undefined, pots: run.pots.map(pot => ({ ...pot, catch: pot.state === 'retrieved' ? pot.catch : null })) };
      const audit = JSON.stringify({ run: publicRun, boat, schools, paused, metrics, net });
      if (audit !== lastAudit) { lastAudit = audit; text($('offshore-audit'), audit); }
      if (run.phase === 'active') renderActive(run, boat, schools, net);
      if (run.phase === 'completed') renderReport(run);
    },
    hide() {
      preparation.hidden = hud.hidden = report.hidden = true;
      current = null;
      sortingPot = null;
      setDialog(null, false);
      text($('offshore-audit'), '');
      lastPots = lastReport = lastAudit = '';
    },
    dispose() { this.hide(); document.removeEventListener('keydown', keydown); },
  };
}
