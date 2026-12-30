import { CONFIG } from './config.js';

const hud = (hint = '', progress = 0) => ({ hint, progress });
const allow = (action, quality = 1) => ({ ok: true, action, quality });
const deny = reason => ({ ok: false, reason });
const hasPosition = motion => Number.isFinite(motion?.x) && Number.isFinite(motion?.z);
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const position = ({ x, z }) => ({ x, z });

function startNet(motion, config) {
  const start = Object.freeze(position(motion));
  return {
    start,
    last: start,
    points: [start],
    spacing: config.netSpacing,
    gap: 0,
    excursion: 0,
    length: 0,
    turn: 0,
    area: 0,
  };
}

function updateNet(net, motion, elapsed, config) {
  net.gap = distance(net.start, motion);
  const dx = motion.x - net.last.x;
  const dz = motion.z - net.last.z;
  const step = Math.hypot(dx, dz);
  if (step < config.netMinStep) return;
  if (step > config.netStepRate * elapsed + config.netStepSlack) net.broken = true;
  if (net.broken) return;

  const bearing = Math.atan2(dx, dz);
  if (net.bearing !== undefined) {
    const change = bearing - net.bearing;
    net.turn += Math.atan2(Math.sin(change), Math.cos(change));
  }
  // 以投网点为原点计算有向面积，沿原路折返不会增加围住的面积。
  net.area += ((net.last.x - net.start.x) * dz - (net.last.z - net.start.z) * dx) / 2;
  net.bearing = bearing;
  net.last = position(motion);
  net.length += step;
  net.excursion = Math.max(net.excursion, net.gap);
  if (distance(net.points.at(-1), net.last) >= net.spacing) {
    net.points.push(Object.freeze(net.last));
    if (net.points.length === config.netPointLimit) {
      net.points = net.points.filter((_, i) => i % 2 === 0);
      net.spacing *= 2;
    }
  }
}

function netStatus(net, config) {
  if (!net || net.broken) return hud('航迹中断，取消后重新下网');
  const progress = Math.min(1,
    net.length / config.netLength,
    net.excursion / config.netExcursion,
    Math.abs(net.turn) / (Math.PI * config.netTurnFactor),
    Math.abs(net.area) / config.netArea);
  if (progress < 1) return hud(`驶出宽弯绕行，距下网点 ${net.gap.toFixed(0)}`, progress * config.netProgressScale);
  if (net.gap > config.netGap) return hud(`驶回下网点 ${config.netGap} 单位内，当前 ${net.gap.toFixed(0)}`, config.netProgressScale);
  return { ...hud('缺口已合拢，可以封圈', 1), ready: true };
}

function netView(net) {
  if (!net) return {};
  const points = net.points.slice();
  if (points.at(-1) !== net.last) points.push(position(net.last));
  return { anchor: net.start, points };
}

function potStatus(pot, config) {
  if (!pot) return hud('缺少投放坐标，可取消作业');
  if (!Number.isFinite(pot.gap)) return hud('需要船位才能起笼');
  if (pot.gap > config.potReach) {
    return hud(`回到投放点 (${pot.x.toFixed(0)}, ${pot.z.toFixed(0)})，距离 ${pot.gap.toFixed(0)}`);
  }
  if (!Number.isFinite(pot.speed) || Math.abs(pot.speed) > config.potSpeed) return hud('已靠近蟹笼，减速后起笼');
  return hud('已靠近蟹笼，可以起笼', 1);
}

/** dt 为秒，speed 为本地单位/秒。HUD 可选 anchor 和 points 均为只读的本地 x/z 坐标。 */
export function createGearControls(config = CONFIG) {
  let active;

  function reset() {
    active = undefined;
  }

  function tracks(gear) {
    return active?.type === gear.type && active.index === gear.index;
  }

  function update(gear, motion, dt) {
    if (!gear) {
      reset();
      return hud();
    }
    if (!tracks(gear)) active = { type: gear.type, index: gear.index };
    active.stage = gear.stage;
    const elapsed = Number.isFinite(dt) && dt > 0 ? dt : 0;

    if (gear.stage === 'waiting') return hud('已抛竿，等待咬钩');
    if (gear.stage === 'hooked') {
      const line = active.line ??= { progress: 0, tension: 0, pulling: false, escaped: false };
      if (line.escaped) return hud('拉线过紧，鱼已脱钩。确认收回空钩');

      line.pulling = motion?.pull === true;
      if (line.pulling) {
        line.progress = Math.min(1, line.progress + elapsed / config.reelSeconds);
        line.tension += elapsed;
        if (line.tension >= config.escapeSeconds) {
          line.escaped = true;
          return hud('拉线过紧，鱼已脱钩。确认收回空钩');
        }
      } else {
        line.tension = Math.max(0, line.tension - config.netTensionRelease * elapsed);
      }
      if (line.progress < 1) return hud('中鱼，按住 Space 收线', line.progress);
      return hud(line.pulling ? '收线到位，松开 Space 防止脱钩' : '收线到位，可以起鱼', 1);
    }
    if (gear.stage === 'preview') return hud('选好起点后下网，沿宽弯驶回下网点');
    if (gear.stage === 'setting') {
      if (hasPosition(motion)) {
        const net = active.net ??= startNet(motion, config);
        updateNet(net, motion, elapsed, config);
      } else if (active.net) {
        active.net.broken = true;
      }
      return { ...netStatus(active.net, config), ...netView(active.net) };
    }
    if (gear.stage === 'closed') return { ...hud('围网已封圈，可以收网', 1), ...netView(active.net) };
    if (gear.type === 'pot' && hasPosition(gear.anchor)) active.pot ??= position(gear.anchor);
    if (gear.stage === 'soaking') {
      if (hasPosition(motion)) active.pot ??= position(motion);
      const status = hud('蟹笼正在浸泡，稍后返回投放点');
      return active.pot ? { ...status, anchor: position(active.pot) } : status;
    }
    if (gear.stage === 'ready') {
      if (active.pot) {
        active.pot.gap = hasPosition(motion) ? distance(active.pot, motion) : undefined;
        active.pot.speed = motion?.speed;
      }
      const status = potStatus(active.pot, config);
      return active.pot ? { ...status, anchor: position(active.pot) } : status;
    }
    if (gear.stage === 'sorting') return hud('蟹笼已起，可以分拣', 1);
    return hud();
  }

  function action(gear) {
    if (!gear) return deny('当前没有作业');
    if (gear.stage === 'waiting') return deny('还在等待咬钩');
    if (gear.stage === 'hooked') {
      const line = tracks(gear) && active.line;
      if (line?.escaped) return allow('reel', 0);
      if (!line || line.progress < 1) return deny('按住 Space 收线');
      if (line.pulling) return deny('先松开 Space，避免拉线过紧');
      return allow('reel');
    }
    if (gear.stage === 'preview') return allow('circle');
    if (gear.stage === 'setting') {
      const status = netStatus(tracks(gear) && active.net, config);
      return status.ready ? allow('close') : deny(status.hint);
    }
    if (gear.stage === 'closed') return allow('haul');
    if (gear.stage === 'soaking') return deny('蟹笼仍在浸泡');
    if (gear.stage === 'ready') {
      const status = potStatus(tracks(gear) && active.stage === 'ready' && active.pot, config);
      return status.progress === 1 ? allow('haul') : deny(status.hint);
    }
    if (gear.stage === 'sorting') return allow('sort');
    return deny('当前阶段无法执行作业');
  }

  return { update, action, reset };
}
