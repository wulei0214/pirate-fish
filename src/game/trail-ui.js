import { Vector3 } from 'three';
import { TRAILS, readTrailBest, trailGuide } from './fish-trails.js';

const $ = id => document.getElementById(id);
const text = (el, value) => { if (el.textContent !== value) el.textContent = value; };
const clock = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export function createTrailUI({ obstacles, camera, start, exit, replay, togglePilot, scoreStore }) {
  const panel = $('trail-hud'), chart = $('trail-chart'), beacon = $('trail-beacon');
  const vessel = $('chart-boat'), goal = $('chart-target'), stamps = $('trail-stamps');
  const route = $('trail-route'), title = $('trail-name'), hint = $('trail-hint'), elapsed = $('trail-clock');
  const again = $('trail-again'), leave = $('exit-trail'), herd = $('herd-toggle');
  const course = $('chart-course'), pilot = $('trail-pilot');
  const projected = new Vector3();
  const map = obstacles.reduce((bounds, i) => ({
    left: Math.min(bounds.left, i.x - i.radius - 3), top: Math.min(bounds.top, i.z - i.radius - 3),
    right: Math.max(bounds.right, i.x + i.radius + 3), bottom: Math.max(bounds.bottom, i.z + i.radius + 3),
  }), { left: -77, top: -45, right: 51, bottom: 49 });
  let lastStation = -1;
  // 岛岸直接复用当前地图的碰撞轮廓。海图朝向与俯视镜头一致，上北下南。
  for (const island of obstacles) {
    const polygon = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    polygon.setAttribute('points', island.outline.map(p => `${(island.x + p.x).toFixed(1)},${(island.z + p.z).toFixed(1)}`).join(' '));
    $('chart-islands').append(polygon);
  }
  for (const id of Object.keys(TRAILS)) $('menu-' + id).addEventListener('click', () => start(id));
  leave.addEventListener('click', exit);
  again.addEventListener('click', replay);
  pilot.addEventListener('click', togglePilot);

  function updateBest() {
    for (const id of Object.keys(TRAILS)) {
      const best = readTrailBest(id, scoreStore);
      text($('best-' + id), best ? `静海印 ${best.quiet}/3 · 最快 ${best.time.toFixed(1)} 秒` : '尚未完成');
    }
  }
  updateBest();

  function show(trail) {
    panel.hidden = leave.hidden = !trail;
    herd.hidden = Boolean(trail);
    again.hidden = beacon.hidden = true;
    if (!trail) {
      course.removeAttribute('points');
      goal.setAttribute('visibility', 'hidden');
      return;
    }
    lastStation = -1;
    pilot.hidden = trail.inVoyage;
    goal.setAttribute('visibility', 'visible');
    text(route, trail.route.name);
    text(leave, '结束寻踪');
    stamps.replaceChildren(...trail.route.stops.map((_, index) => {
      const el = document.createElement('span');
      el.textContent = String(index + 1);
      return el;
    }));
  }

  function update(trail, boat, schools) {
    const guide = trailGuide(trail, boat, schools);
    const count = trail.stamps.length;
    text(elapsed, clock(trail.elapsed));
    if (lastStation !== count) {
      lastStation = count;
      const earned = trail.stamps.filter(Boolean).length;
      stamps.setAttribute('aria-label', `已完成 ${count} 站，静海印 ${earned} 枚`);
      [...stamps.children].forEach((item, i) => {
        item.className = i < count ? (trail.stamps[i] ? 'quiet' : 'visited') : i === count ? 'current' : '';
        text(item, i < count ? (trail.stamps[i] ? '✦' : '✓') : String(i + 1));
      });
    }
    // 岛、目标和船同时落入图幅；地图预览可能远超旧图的固定范围。
    const x = Math.min(map.left, boat.x - 7, (guide?.school.x ?? boat.x) - 10);
    const z = Math.min(map.top, boat.z - 7, (guide?.school.z ?? boat.z) - 10);
    const maxX = Math.max(map.right, boat.x + 7, (guide?.school.x ?? boat.x) + 10);
    const maxZ = Math.max(map.bottom, boat.z + 7, (guide?.school.z ?? boat.z) + 10);
    const bounds = `${x} ${z} ${maxX - x} ${maxZ - z}`;
    if (chart.getAttribute('viewBox') !== bounds) chart.setAttribute('viewBox', bounds);
    vessel.setAttribute('transform', `translate(${boat.x} ${boat.z}) rotate(${180 - boat.heading * 180 / Math.PI})`);
    if (!guide) {
      if (!again.hidden || count !== trail.route.stops.length) return;
      const earned = trail.stamps.filter(Boolean).length;
      beacon.hidden = true;
      pilot.hidden = true;
      course.removeAttribute('points');
      goal.setAttribute('visibility', 'hidden');
      text(title, `航线完成 · 静海印 ${earned}/3`);
      text(hint, `${trail.elapsed.toFixed(1)} 秒 · ${earned === 3 ? '三站都没惊动目标鱼群' : '下次试试提前收油'}`);
      text(leave, '自由远航');
      again.hidden = false;
      updateBest();
      return;
    }
    text(pilot, trail.guiding ? '停止领航' : '开始领航');
    const via = trail.route.transit[count].slice(trail.navigationIndex);
    const line = trail.inVoyage ? '' : [boat, ...via, guide.school].map(p => `${p.x.toFixed(1)},${p.z.toFixed(1)}`).join(' ');
    if (course.getAttribute('points') !== line) course.setAttribute('points', line);
    goal.setAttribute('transform', `translate(${guide.school.x} ${guide.school.z})`);
    text(title, `${count + 1}/3 · ${guide.name}`);
    text(hint, `${guide.direction} ${Math.round(guide.distance)} 格 · ${guide.hint}`);
    const active = stamps.children[count];
    if (trail.startled && !active.classList.contains('startled')) {
      active.classList.add('startled');
      text(active, '≈');
    }
    camera.updateMatrixWorld();
    projected.set(guide.school.x, 0.24, guide.school.z).project(camera);
    beacon.hidden = Math.abs(projected.x) > 0.96 || Math.abs(projected.y) > 0.94;
    if (!beacon.hidden) beacon.style.transform = `translate(${(1 + projected.x) * innerWidth / 2}px, ${(1 - projected.y) * innerHeight / 2}px) translate(-50%, -100%)`;
  }
  return { show, update };
}
