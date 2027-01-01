import { FISH, RULES, SUPPLIES, UPGRADES } from './rules-config.js';
import { compassPoint, degrees, directions } from './world.js';
import { icon, wishIcon } from './hud-icons.js';

const format = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const gauge = n => format.format(n);
const metered = new Set(['fuel', 'food', 'water']);
export const supplyLow = (key, value) => metered.has(key) && value < SUPPLIES[key].max * RULES.warningFrac;
export function supplyReading(key, value) {
  const max = SUPPLIES[key].max, threshold = max * RULES.warningFrac;
  const low = supplyLow(key, value);
  // 避免把刚刚低于阈值的余量显示为安全值，或把微量显示成耗尽。
  let text = gauge(value);
  if (value > 0 && (text === '0' || (low && Number(text) >= threshold))) {
    text = value < .01 ? '<0.01' : String(Math.floor(value * 100 + 1e-9) / 100);
  }
  return { low, empty: value <= 0, text, max };
}
export function holdReading(s) {
  const kg = s.catch.length * RULES.fishKg, limit = UPGRADES.hold.values[s.upgrades.hold];
  return { kg, limit, canFitOne: kg + RULES.fishKg <= limit };
}
export function rodReading(rod) {
  const { danger, name, reelSeconds } = FISH[rod.species];
  const waiting = rod.stage === 'waiting';
  const high = !waiting && rod.tension >= danger;
  const warn = !waiting && rod.tension > danger - .09;
  const text = waiting ? '等鱼咬钩…' : high ? '松手 · 拉力过高' : warn ? '松手 · 接近危险' : '按住空格收线';
  const value = (Math.floor(rod.tension * 100 + 1e-9) / 100).toFixed(2);
  return { name, danger, waiting, warn, text, value, progress: Math.min(100, Math.round(rod.reel / reelSeconds * 100)) };
}

const headingText = angle => `${String(Math.round(angle) % 360).padStart(3, '0')}°`;
const climateText = { fair: '晴', rain: '雨', storm: '风暴' };
const climateIcon = { fair: 'sun', rain: 'rain', storm: 'storm' };
const setText = (el, text) => { if (el && el.textContent !== text) el.textContent = text; };
const KEY_TOKEN = /(^|[\s·，、：:])(Shift|空格|Esc|[A-Z])(?=$|[\s·，、。：:])/g;
// 把文本里的键名换成实体键帽；文字节点与键帽分开，不用 textContent 覆盖图标。
function withKeys(el, text) {
  const parts = [];
  let last = 0;
  for (const m of text.matchAll(KEY_TOKEN)) {
    if (m.index > last) parts.push({ text: text.slice(last, m.index) });
    parts.push({ text: m[1] }, { key: m[2] });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  const signature = parts.map(p => p.key ? `[${p.key}]` : p.text).join('');
  if (el.dataset.signature === signature) return;
  el.dataset.signature = signature;
  el.replaceChildren(...parts.filter(p => p.text !== '').map(p => p.key
    ? Object.assign(document.createElement('span'), { className: `hk-key${p.key.length > 1 ? ' hk-key--wide' : ''}`, textContent: p.key })
    : document.createTextNode(p.text)));
}
const classifyWarning = w => /贴障|耗尽|写盘|未确认/.test(w) ? 'danger' : /伤病|燃油|食物|淡水/.test(w) ? 'warning' : 'info';
const warningIcon = w => /伤病/.test(w) ? 'crew' : /燃油/.test(w) ? 'fuel' : /食物/.test(w) ? 'food' : /淡水/.test(w) ? 'water' : /贴障/.test(w) ? 'rocks' : /升档|Shift/.test(w) ? 'wheel' : /收帆/.test(w) ? 'sail' : 'info';
const hintLevel = text => /降至|减到|超过|不足|没有|钓完|耗尽/.test(text) ? 'warning' : '';

export function mountSailingHud(root, actions, { continuousHeading, edgePosition }) {
  root.className = 'hud';
  root.innerHTML = `
    <header class="follow-brand hk-panel" data-region="home" aria-label="母港方向，相对船首">
      <svg class="home-dial" viewBox="0 0 56 56" aria-hidden="true">
        <circle cx="28" cy="28" r="26.5" fill="#0C1B2D" stroke="#E6B771" stroke-width="1.6"/>
        <path d="M8.5 14.5A26 26 0 0 1 28 2" fill="none" stroke="#FFF0C2" stroke-width="1.2" stroke-linecap="round" opacity=".9"/>
        <circle cx="28" cy="28" r="22.5" fill="#142D49" stroke="#9B673C" stroke-width="1"/>
        <circle cx="28" cy="28" r="16.5" fill="none" stroke="#B9CBDB" stroke-width="1" stroke-dasharray="1 4" opacity=".7"/>
        <path d="M28 5.5l2.6 4.2h-5.2z" fill="#FFF2DF"/>
        <g id="v4-home-arrow"><path d="M28 11.5L35.5 35 28 31.5 20.5 35Z" fill="#FFD27A" stroke="#5B3A1E" stroke-width=".6" stroke-linejoin="round"/><path d="M28 11.5V31.5L35.5 35Z" fill="#DF8B36"/></g>
      </svg>
      <div class="home-text"><strong id="v4-home"></strong><div id="v4-course"></div></div>
    </header>
    <section class="follow-compass hk-panel hk-panel--data" data-region="compass" aria-label="船首航向与操船状态">
      <svg id="v4-tape" class="follow-tape" aria-hidden="true"><g id="v4-tape-scroll"></g><g id="v4-tape-bow"></g><g id="v4-lights"></g></svg>
      <div class="helm-row">
        <div class="helm-heading"><strong id="v4-heading" class="hk-num"></strong><span class="helm-point" id="v4-point"></span></div>
        <i class="hk-divider"></i>
        <div id="v4-helm" role="group"><div class="helm-item hk-slot" id="v4-gear-item"><span class="hk-key hk-key--wide">W S</span><span id="v4-gear"></span></div> <span class="helm-separator">·</span>
        <div class="helm-item helm-speed hk-slot"><strong id="v4-speed" class="hk-num"></strong> <span class="hk-unit">格/秒</span></div>
        <div class="helm-item hk-slot" id="v4-sail-item"><span class="hk-key">R</span><span id="v4-sail"></span></div>
        <div class="helm-item hk-slot" id="v4-pilot-item"><span class="hk-key">F</span><span id="v4-pilot"></span></div></div>
      </div>

    </section>
    <section class="follow-weather hk-panel" data-region="weather" aria-label="航况">
      <div class="wx-row"><span class="hk-icon" id="v4-dayicon"></span><strong id="v4-clock"></strong>
        <span class="wx-kind"><span class="hk-icon hk-icon--sm" id="v4-climateicon"></span><span id="v4-climate"></span></span></div>
      <div class="wx-row"><span class="hk-icon hk-icon--sm" id="v4-windicon"></span><span id="v4-weather"></span>
        <span class="wx-wave">浪 <b id="v4-wave"></b> 米</span><span class="wx-shelter" id="v4-shelter" hidden></span></div>
      <div class="wx-row wx-forecast" id="v4-forecast-row" hidden><span class="hk-icon hk-icon--sm" id="v4-forecasticon"></span><span id="v4-forecast"></span></div>
      <div class="wx-row wx-status"><span class="hk-icon hk-icon--sm" id="v4-hullicon"></span><span>船况</span><div class="hk-meter hk-meter--thin" id="v4-hull-meter"><i></i></div><b id="v4-condition"></b>
        <i class="hk-divider"></i><span class="wx-wallet"><span class="hk-icon hk-icon--sm hk-icon--gold" id="v4-coinicon"></span><b id="v4-wallet"></b><span class="hk-unit">金币</span></span></div>
    </section>
    <div id="v4-markers" class="follow-markers" aria-hidden="true"></div>
    <section class="follow-guide" data-region="guide" aria-label="方向与操作">
      <button id="v4-prompt" type="button" hidden></button><div id="v4-rod" hidden></div>
    </section>
    <section class="follow-alerts" data-region="alerts" role="status" aria-live="polite"><div id="v4-warning"></div><p id="v4-notice" class="alert alert--notice" hidden></p></section>
    <footer class="follow-footer" data-region="footer">
      <button id="v4-chart" class="hk-button hk-button--secondary" type="button"><span id="v4-charticon"></span>海图<span class="hk-key hk-key--dark">M</span></button>
      <div id="v4-stock" class="follow-stocks hk-panel" aria-label="船上库存"></div>
      <button id="v4-menu" class="hk-button hk-button--secondary" type="button">菜单<span class="hk-key hk-key--dark">Esc</span></button>
    </footer>`;
  const elements = new Map([...root.querySelectorAll('[id]')].map(el => [el.id.slice(3), el]));
  const $ = id => elements.get(id);
  $('charticon').innerHTML = icon('chart', 'hk-icon--sm');
  $('windicon').innerHTML = icon('wind', 'hk-icon--sm'); $('forecasticon').innerHTML = icon('warning', 'hk-icon--sm');
  $('hullicon').innerHTML = icon('hull', 'hk-icon--sm'); $('coinicon').innerHTML = icon('coin', 'hk-icon--sm hk-icon--gold');
  $('shelter').innerHTML = `${icon('shelter', 'hk-icon--xs')}背风`;
  const stock = $('stock');
  const BINS = ['fuel', 'food', 'water', 'ice', 'bait', 'medicine', 'parts', 'hold', 'wish'];
  const bins = new Map();
  for (const key of BINS) {
    const el = key === 'medicine' ? document.createElement('button') : document.createElement('span');
    if (key === 'medicine') { el.type = 'button'; el.onclick = () => actions.act({ type: 'treat' }); }
    el.className = 'follow-bin'; el.dataset.item = key;
    el.innerHTML = `<span class="bin-icon"></span><span class="hk-alert"></span><span class="bin-body"><span class="bin-name"><span class="bin-title"></span><span class="bin-state" hidden></span></span><span class="bin-value"><b></b><span class="hk-unit"></span></span></span><span class="hk-meter hk-meter--thin bin-meter"><i></i></span>${key === 'medicine' ? '<span class="hk-key bin-key">H</span>' : ''}`;
    if (key !== 'wish') el.querySelector('.bin-icon').innerHTML = icon(key);
    el.querySelector('.hk-alert').innerHTML = icon('warning');
    el.querySelector('.bin-title').textContent = SUPPLIES[key]?.name ?? (key === 'hold' ? '鱼舱' : '心愿物');
    stock.append(el);
    bins.set(key, { el, iconEl: el.querySelector('.bin-icon'), alertEl: el.querySelector('.hk-alert'), value: el.querySelector('.bin-value b'),
      unit: el.querySelector('.hk-unit'), state: el.querySelector('.bin-state'), meter: el.querySelector('.bin-meter'), fill: el.querySelector('.bin-meter i'), key: el.querySelector('.bin-key'), iconNow: '' });
  }
  // 刻度带：按实际像素宽度生成三圈刻度（覆盖接缝），滚动只做平移，不对归一化角度做 CSS 补间。
  const tape = $('tape'), tapeScroll = $('tape-scroll'), tapeBow = $('tape-bow');
  let w, h, tapeWidth, pxPerDeg, cx;
  function resize(width, height) {
    w = width; h = height;
    root.classList.toggle('hud--compact', w <= 1160);
    root.classList.toggle('hud--wide', w >= 1700);
    tapeWidth = root.querySelector('.follow-compass').clientWidth;
    const tapeHeight = w <= 1160 ? 36 : 44;
    pxPerDeg = tapeWidth / 120; cx = tapeWidth / 2;
    tape.setAttribute('width', tapeWidth); tape.setAttribute('height', tapeHeight); tape.setAttribute('viewBox', `0 0 ${tapeWidth} ${tapeHeight}`);
    const marks = [];
    for (let a = -360; a <= 720; a += 5) {
      const x = (a * pxPerDeg).toFixed(1), major = a % 45 === 0, mid = a % 15 === 0;
      marks.push(`<path d="M${x} 3v${major ? 12 : mid ? 8 : 4}" stroke="${major ? '#E6B771' : 'rgba(185,203,219,.62)'}" stroke-width="${major ? 1.4 : 1}"/>`);
      if (major) marks.push(`<text x="${x}" y="${tapeHeight - 7}" text-anchor="middle" class="${a % 90 === 0 ? 'major' : ''}${((a % 360) + 360) % 360 === 0 ? ' cardinal-n' : ''}">${directions[(((a / 45) % 8) + 8) % 8]}</text>`);
    }
    tapeScroll.innerHTML = marks.join('');
    tapeBow.innerHTML = `<path d="M${cx} 4L${cx + 7} 11H${cx - 7}Z" fill="#FFD98A" stroke="#5B3A1E" stroke-width=".7" stroke-linejoin="round"/><path d="M${cx} 12V${tapeHeight - 2}" stroke="#FFD98A" stroke-width="1" stroke-opacity=".5" stroke-dasharray="2 3"/>`;
    measure();
  }
  const dots = new Map();
  let lastHeading;
  const markersLayer = $('markers');

  const brand = root.querySelector('.follow-brand');
  const obstacles = [...root.querySelectorAll('.follow-alerts,.follow-guide,.follow-weather,.follow-brand,.follow-compass')];
  let avoid = [];
  function measure() {
    // 只在面板大小改变时读取布局，不在操船帧中反复触发布局计算。
    avoid = [{ left:w*.37, right:w*.63, top:108, bottom:h-108 }];
    for (const el of obstacles) {
      const r = el.getBoundingClientRect();
      if (r.width && r.height) avoid.push({ left:r.left-4, right:r.right+4, top:r.top-4, bottom:r.bottom+4 });
    }
  }
  const observer = new ResizeObserver(measure);
  for (const panel of obstacles) observer.observe(panel);
  function renderNav(nav, width, height) {
    if (w !== width || h !== height) resize(width,height);
    setText($('heading'), headingText(nav.heading));
    setText($('point'), compassPoint(nav.heading));
    lastHeading = continuousHeading(lastHeading ?? nav.heading, nav.heading);
    if (lastHeading < -180 || lastHeading > 540) lastHeading = nav.heading;
    tapeScroll.setAttribute('transform', `translate(${(cx - lastHeading * pxPerDeg).toFixed(2)} 0)`);
    $('home-arrow').setAttribute('transform', `rotate(${nav.home.relative.toFixed(2)} 28 28)`);
    const homeName = nav.home.approachingBerth ? '母港泊位' : '母港';
    setText($('home'), `${homeName} ${headingText(nav.home.angle)} · ${Math.round(nav.home.distance)} 格`);
    const rel = Math.round(((nav.home.relative + 540) % 360) - 180);
    brand.setAttribute('aria-label', `${homeName}在 ${compassPoint(nav.home.angle)} ${headingText(nav.home.angle)}，距离 ${Math.round(nav.home.distance)} 格，相对船首 ${rel}°`);
    for (const [id, { edge, mark }] of dots) if (!nav.markers.some(m => m.id === id)) { edge.remove(); mark.remove(); dots.delete(id); }
    const used = [], ticks = [cx];
    for (const { id, screen, relative, name, angle, distance } of nav.markers) {
      if (!dots.has(id)) {
        const edge = document.createElement('span'); edge.className = 'follow-light'; edge.dataset.tower = id;
        edge.innerHTML = `<i></i><span class="light-icon"></span><span class="light-name"></span>`;
        markersLayer.append(edge);
        const mark = document.createElementNS('http://www.w3.org/2000/svg', 'g'); mark.dataset.tower = id;
        mark.innerHTML = `<title></title><rect x="-6" y="-8" width="12" height="13" fill="#102a43" rx="2"/><path d="M-2.5 4L-1.5-3 0-4.5 1.5-3 2.5 4ZM-5-2.5H-3.5M3.5-2.5H5M0-5.5V-7" stroke="currentColor" fill="currentColor" stroke-width="1.1" stroke-linejoin="round"/>`;
        $('lights').append(mark); dots.set(id, { edge, mark });
        edge.querySelector('.light-icon').innerHTML = icon('lighthouse');
      }
      const { edge, mark } = dots.get(id);
      const spot = edgePosition(screen, w, h, used, avoid);
      used.push(spot); edge.style.left = `${spot.x}px`; edge.style.top = `${spot.y}px`;
      edge.firstChild.style.transform = `rotate(${Math.atan2(-screen.y * h, screen.x * w)}rad)`;
      setText(edge.querySelector('.light-name'), name);
      const label = `${name}灯塔 ${headingText(angle)} · ${Math.round(distance)} 格`;
      edge.setAttribute('aria-label', label);
      const tx = Math.max(9, Math.min(tapeWidth - 9, cx + relative * pxPerDeg));
      const slot = [0, 14, -14, 28, -28, 42, -42, 56, -56].map(d => tx + d).find(v => v >= 9 && v <= tapeWidth - 9 && ticks.every(t => Math.abs(t - v) >= 13)) ?? tx;
      ticks.push(slot);
      mark.setAttribute('transform', `translate(${slot.toFixed(1)} 9)`);
      setText(mark.firstChild, label);
    }
  }
  function renderHelm(boat, { gear, speed, sail, pilot }) {
    const text = `${gear} · ${speed} 格/秒 · ${sail} · ${pilot}`;
    if ($('helm').getAttribute('aria-label') === text) return;
    $('helm').setAttribute('aria-label', text);
    setText($('gear'), gear); setText($('speed'), speed);
    setText($('sail'), sail); setText($('pilot'), pilot);
    $('sail-item').dataset.on = boat.sail; $('pilot-item').dataset.on = boat.pilot != null;
    $('gear-item').dataset.on = boat.gear !== 0;
  }
  function renderWeather(s, env) {
    const hour = Math.floor(s.clock % 24), minute = Math.floor((s.clock - Math.floor(s.clock)) * 60);
    const night = hour < 4 || hour >= 20;
    // 保留游戏钟每次 HUD 同步的更新语义，海图暂停检查以该次刷新为准。
    $('clock').textContent = `第 ${Math.floor(s.clock/24)+1} 天 · ${String(hour).padStart(2,'0')}:${String(minute).padStart(2,'0')}`;
    $('clock').classList.toggle('dusk',hour >= 17 && hour < 20);
    if ($('dayicon').dataset.phase !== String(night)) {
      $('dayicon').dataset.phase = night; $('dayicon').innerHTML = icon(night ? 'moon' : 'sun');
    }
    if ($('climate').textContent !== climateText[env.kind]) {
      $('climateicon').innerHTML = icon(climateIcon[env.kind], 'hk-icon--sm');
      setText($('climate'), climateText[env.kind]);
    }
    setText($('weather'), `来风 ${compassPoint(degrees(env.windFrom))}`);
    $('windicon').style.transform = `rotate(${env.windFrom - Math.PI / 2}rad)`;
    setText($('wave'), env.wave > RULES.fishingWave && +env.wave.toFixed(1) === RULES.fishingWave ? `>${RULES.fishingWave}` : env.wave.toFixed(1));
    $('shelter').hidden = !env.sheltered;
    const storm = env.forecast?.kind === 'storm';
    $('forecast-row').hidden = !storm;
    if (storm) setText($('forecast'), `${gauge(env.forecast.at - s.clock)} 小时后风暴`);
    $('hull-meter').dataset.level = s.condition < RULES.fitHull ? 'low' : 'ok';
    $('hull-meter').firstElementChild.style.width = `${s.condition}%`;
    setText($('condition'), gauge(s.condition));
    $('condition').classList.toggle('is-low', s.condition < RULES.fitHull);
    setText($('wallet'), s.wallet.toLocaleString('zh-CN'));
  }
  function renderStocks(s, wish, locked) {
    for (const [key, b] of bins) {
      if (key === 'wish') {
        const ic = wishIcon(wish?.name);
        if (b.iconNow !== ic) { b.iconEl.innerHTML = icon(ic); b.iconNow = ic; }
        setText(b.value, wish?.name ?? '已完成');
        const taken = !!wish && s.wish.taken;
        const target = taken ? b.value.parentNode : b.el.querySelector('.bin-name');
        if (b.state.parentNode !== target) {
          if (taken) target.prepend(b.state); else target.append(b.state);
        }
        b.state.hidden = !wish; setText(b.state, !wish ? '' : taken ? '已取得' : '未取');
        b.state.dataset.state = s.wish.taken ? 'taken' : '';
        b.meter.hidden = true; b.alertEl.hidden = true;
        continue;
      }
      if (key === 'hold') {
        const { kg, limit, canFitOne } = holdReading(s);
        setText(b.value, `${kg}/${limit}`); setText(b.unit, '千克');
        b.state.hidden = canFitOne; setText(b.state, canFitOne ? '' : kg === limit ? '已满' : '将满');
        b.el.title = canFitOne ? `鱼舱已装 ${s.catch.length} 条` : `余量不足 ${RULES.fishKg} 千克，不能再装一条`;
        b.fill.style.width = `${(kg / limit * 100).toFixed(1)}%`;
        b.meter.dataset.level = canFitOne ? 'ok' : 'low';
        b.el.classList.toggle('is-low', !canFitOne); b.alertEl.hidden = canFitOne;
        continue;
      }
      const amount = s.stocks[key];
      const { low, text, max, empty } = supplyReading(key, amount);
      setText(b.value, text);
      b.meter.hidden = !metered.has(key);
      if (!b.meter.hidden) {
        b.fill.style.width = `${(amount / max * 100).toFixed(1)}%`;
        b.meter.dataset.level = low ? 'low' : 'ok';
      }
      b.el.classList.toggle('is-low', low); b.alertEl.hidden = !low;
      if (key === 'medicine') {
        const sick = s.health.some(h => h < RULES.fitHealth);
        b.el.disabled = !!locked || !actions.canTreat(s); b.key.hidden = b.el.disabled;
        b.el.title = locked || (!sick ? '目前无人需要用药' : empty ? '没有药品，请补给' : '点击或按 H 使用一剂药品');
        b.el.classList.toggle('is-low', sick && b.el.disabled); b.alertEl.hidden = !sick;
      } else b.el.title = `${SUPPLIES[key].name} ${text} / ${max}${empty ? ' · 已耗尽' : low ? ' · 余量偏低' : ''}`;
    }
  }
  const rod = $('rod'), prompt = $('prompt');
  prompt.onclick = actions.interact;
  rod.innerHTML = `<div class="rod-head"><span class="rod-icon"></span><span class="rod-text"></span><span class="rod-species"></span></div>
    <div class="rod-bar"><progress max="1" aria-label="鱼线拉力"></progress><div class="danger-zone"></div></div>
    <div class="hk-meter rod-reel"><i></i></div><div class="rod-scale"><span class="rod-read"></span><span class="rod-reeltext"></span></div>`;
  function renderRod(f) {
    const {name, danger, waiting, warn, text, value, progress} = rodReading(f);
    const head = rod.querySelector('.rod-head');
    if (head.dataset.level !== (warn ? 'danger' : 'normal')) {
      head.dataset.level = warn ? 'danger' : 'normal';
      head.querySelector('.rod-icon').innerHTML = icon(warn ? 'warning' : 'hold');
      rod.querySelector('.rod-bar').dataset.level = head.dataset.level;
    }
    const action = head.querySelector('.rod-text');
    if (action.textContent !== text) {
      if (warn || waiting) action.textContent = text;
      else action.innerHTML = '按住<kbd class="hk-key hk-key--wide">空格</kbd>收线';
    }
    setText(head.querySelector('.rod-species'), `${name} · 危险 ≥ ${danger.toFixed(2)}`);
    rod.querySelector('progress').value = f.tension;
    rod.querySelector('.danger-zone').style.width = `${(1-danger)*100}%`;
    setText(rod.querySelector('.rod-read'), `拉力 ${value}`);
    setText(rod.querySelector('.rod-reeltext'), waiting ? '等待咬钩' : `收线 ${progress}%`);
    rod.querySelector('.rod-reel i').style.width = `${progress}%`;
  }
  function renderGuide(s, interaction, locked) {
    rod.hidden = !s.rod || !!locked;
    if (!rod.hidden) { prompt.hidden = true; prompt.disabled = true; renderRod(s.rod); return; }
    let text = locked || interaction.text;
    const kind = !locked && interaction.action ? 'action' : 'hint';
    const level = locked ? 'danger' : hintLevel(text);
    prompt.hidden = !text;
    prompt.disabled = kind !== 'action';
    if (kind === 'action') text = text.replace(/^E\s+/, '');
    prompt.className = kind === 'action' ? 'hk-button hk-button--primary' : level === 'danger' ? 'hk-button hk-button--danger' : 'hk-button hk-button--hint';
    if (kind === 'action') {
      const a = interaction.action, name = { dock: '靠泊', cast: '抛竿', discover: '查看', 'open-dock': '打开靠泊窗口' }[a.type] ?? '交互';
      const ic = a.type === 'dock' || a.type === 'open-dock' ? 'anchor' : a.type === 'cast' ? 'hook' : 'flag';
      const sig = `E|${text}`;
      if (prompt.dataset.signature !== sig) { prompt.dataset.signature = sig; prompt.innerHTML = `<span class="hk-key hk-key--dark">E</span> ${icon(ic, 'hk-icon--sm')}<span class="prompt-text"></span>`; setText(prompt.lastElementChild, text); }
      prompt.setAttribute('aria-label', `${name}：${text}（快捷键 E）`);
    } else {
      const sig = `H|${level}|${text}`;
      if (prompt.dataset.signature !== sig) { prompt.dataset.signature = sig; prompt.innerHTML = `${icon(level ? 'warning' : 'info', level ? 'hk-icon--warn' : 'hk-icon--blue')}<span class="prompt-text"></span>`; }
      withKeys(prompt.lastElementChild, text);
      prompt.removeAttribute('aria-label');
    }
    prompt.dataset.level = level;
  }
  function renderAlerts(list) {
    const box = $('warning');
    const signature = list.join('\u0001');
    if (box.dataset.signature !== signature) {
      box.dataset.signature = signature;
      box.replaceChildren(...list.map(w => {
        const el = document.createElement('div'); el.className = 'alert'; el.dataset.level = classifyWarning(w); el.dataset.warning = w;
        el.innerHTML = `${icon(warningIcon(w))}<span class="alert-body"><span class="alert-head"></span><span class="alert-tail"></span></span>`;
        const [head, ...tail] = w.split(' · ');
        setText(el.querySelector('.alert-head'), head);
        withKeys(el.querySelector('.alert-tail'), tail.length ? ` · ${tail.join(' · ')}` : '');
        return el;
      }));
    }
  }
  function notify(noticeText) {
    const notice = $('notice');
    notice.hidden = !noticeText;
    if (!noticeText) { notice.replaceChildren(); delete notice.dataset.signature; return; }
    if (notice.dataset.signature === noticeText) return;
    notice.dataset.signature = noticeText;
    const risk = /断了|受损|保存|重试|失败|未确认|受阻|超时|不足|耗尽/.test(noticeText);
    notice.dataset.level = risk ? 'danger' : 'info';
    notice.innerHTML = `${icon(risk ? 'warning' : 'check')}<span class="alert-body"></span>`;
    withKeys(notice.lastElementChild, noticeText);
  }
  function renderStatus(s, env, { wish, clue, warnings, interaction, locked }) {
    renderWeather(s, env);
    renderStocks(s, wish, locked);
    renderGuide(s, interaction, locked);
    renderAlerts(warnings);
    const course = $('course');
    const text = s.docked ? '已靠泊 · 指针相对船首' : !wish ? '心愿全部完成' : s.wish.taken ? '已取得 · 回母港交礼'
      : clue ? `心愿线索 · ${clue}方` : '指针相对船首';
    if (course.dataset.signature !== text) {
      course.dataset.signature = text;
      course.innerHTML = icon(s.wish.taken ? 'wish' : clue ? 'rose' : 'info');
      course.append(document.createTextNode(text));
    }
  }
  return { renderStatus, renderNav, renderHelm, notify };
}
