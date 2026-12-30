import * as THREE from 'three';
import { createBoatState } from './boat.js';
import { clampCameraDistance, DEFAULT_CAMERA_DISTANCE } from './view.js';
import { pickWaterTarget } from './controls.js';
import { createSeine, actSeine, cancelSeine, stepSeine } from './seine-rules.js';
import { createSeineFish, stepSeineFish } from './seine-fish.js';
import { createSeineView, frameSeine } from './seine-view.js';
import { createSeineUI } from './seine-ui.js';
import { netObstruction, workCommand } from './seine-boat.js';
export { netObstruction, workCommand } from './seine-boat.js';

export function createSeineTrial({ world, camera, canvas, ocean, navigationBlockers, renderer, renderFrame, quality,
  boat, keys, fishSystem, marker, setPointerTarget, clearPointerTarget, getWaterDepth, buoys, barriers, resetWake, ground }) {
  for (const el of canvas.parentElement.children) {
    if (el === canvas) continue;
    el.hidden = el.inert = true;
    el.style.display = 'none';
  }
  canvas.inert = false;
  document.title = ground ? `${ground.name} · 围网试场 · 海岛惊鱼` : '围网试场 · 海岛惊鱼';
  const url = new URL(location.href);
  const survey = url.searchParams.get('survey');
  // 两侧按相同的一段实航记录回放船、鱼及相机，对照侧跳过作业规则和网具更新。
  const replay = survey?.startsWith('replay-') ? window.__seineReplay : null;
  const hideGear = survey === 'replay-off';
  const view = createSeineView(world);
  view.group.visible = !hideGear;
  const raycaster = new THREE.Raycaster();
  const blocked = netObstruction({ getWaterDepth, buoys, barriers });
  const bindFish = () => {
    fish = createSeineFish(ground);
    fishSystem.setSeineFish(fish, ground?.schoolId ?? 0);
  };
  let paused = false, drift = 0, manualDistance = DEFAULT_CAMERA_DISTANCE;
  let state, fish, events, frame, programsBefore, time = 0, cpu = null, escapeUntil = 0, replayIndex = 0;
  const ui = createSeineUI({
    canvas, keys,
    onAction() {
      if (paused) return;
      if (state.phase === 'idle') clear();
      actSeine(state, boat);
      draw();
    },
    onCancel() {
      if (paused) return;
      clear();
      cancelSeine(state);
      draw();
    },
    onRetry() { if (!paused && state.phase === 'result') reset(); },
    onPause() { pause(!paused); },
    onDrift(value) {
      if (!paused && state.phase === 'idle') {
        drift = value;
        bindFish();
      }
    },
    onExit() {
      clear();
      url.searchParams.delete('seine');
      url.searchParams.delete('survey');
      url.searchParams.delete('ground');
      location.replace(url);
    },
    onPoint(x, y) {
      const rect = canvas.getBoundingClientRect();
      const pointer = new THREE.Vector2((x - rect.left) * 2 / rect.width - 1, 1 - (y - rect.top) * 2 / rect.height);
      const hit = pickWaterTarget({ raycaster, camera, pointer, ocean, blockers: navigationBlockers });
      if (hit.status === 'water') setPointerTarget(hit.point);
      else clearPointerTarget();
    },
  });

  function clear() {
    ui.clear();
    clearPointerTarget();
  }
  function reset() {
    clear();
    state = createSeine(state);
    events = { contacts: 0, escapes: [] };
    escapeUntil = 0;
    const side = ground && url.searchParams.get('side') === '-1' ? -1 : 1;
    Object.assign(boat, createBoatState({ x: (ground?.x ?? 0) - 11 * side, z: ground?.z ?? -110, heading: Math.PI }));
    resetWake();
    bindFish();
    draw();
  }
  function pause(value = true) {
    if (state.phase === 'result' || paused === value) return;
    paused = value;
    clear();
    draw();
  }
  function onBlur() { pause(); }
  function zoom(e) {
    if (state.phase !== 'idle' || paused || e.ctrlKey) return;
    manualDistance = clampCameraDistance(manualDistance + e.deltaY * .035);
    e.preventDefault();
  }
  reset();
  addEventListener('blur', onBlur);
  canvas.addEventListener('wheel', zoom, { passive: false });

  function step(dt, t) {
    time = t;
    cpu = null;
    const previous = state.phase;
    if (previous === 'result' || dt <= 0) return;
    const start = survey && performance.now();
    const escapes = events.escapes.length;
    const hauling = previous === 'hauling';
    const startPoint = hauling ? state.nodes[0] : null;
    const candidates = hauling ? state.candidateIds.slice() : null;
    const advanceFish = () => stepSeineFish(fish, { dt, boat, state, drift, events, getWaterDepth: ground ? getWaterDepth : undefined });
    if (previous === 'idle') advanceFish();
    else stepSeine(state, { dt, boat, time, fish, advanceFish, blocked });
    if (hauling && (state.phase === 'hauling' || state.result?.kind === 'success')) {
      for (const sample of fish) {
        if (!candidates.includes(sample.id)) continue;
        sample.x = sample.haulX + (startPoint.x - sample.haulX) * state.progress;
        sample.z = sample.haulZ + (startPoint.z - sample.haulZ) * state.progress;
        sample.retained = state.phase === 'result';
      }
    }
    if (survey && previous !== 'idle' && previous !== 'preview') cpu = performance.now() - start;
    if (events.escapes.length > escapes) escapeUntil = t + 2;
    if (previous !== state.phase && ['pursing', 'recovering', 'result'].includes(state.phase)) clear();
  }
  function replayFrame() {
    if (!replay || replayIndex >= replay.length) return false;
    const row = replay[replayIndex++];
    Object.assign(boat, row.boat);
    if (!hideGear) {
      if (row.phase === 'deploying' && state.phase === 'idle') {
        actSeine(state, boat);
        actSeine(state, boat);
      }
      step(row.dt, row.time);
    }
    for (let i = 0; i < fish.length; i++) {
      const [x, y, z, vx, vz, fishPhase] = row.fish[i];
      Object.assign(fish[i], { x, y, z, vx, vz, state: fishPhase });
    }
    if (hideGear) cpu = null;
    const [x, y, z, qx, qy, qz, qw, left, right, top, bottom] = row.camera;
    camera.position.set(x, y, z);
    camera.quaternion.set(qx, qy, qz, qw);
    Object.assign(camera, { left, right, top, bottom });
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    if (!hideGear) draw(false);
    return row;
  }
  function draw(reframe = true) {
    ui.update({ state, boat, fish, events, paused, drift, camera });
    view.update(state, boat, time < escapeUntil ? events.escapes.at(-1) : undefined);
    if (reframe) frame = frameSeine(camera, { boat, state, fish, width: innerWidth, height: innerHeight, insets: ui.insets(), manualDistance });
  }
  function warmup() {
    // 先预热旧点击标记；再单独测网具程序数，不把已有标记误算进增量。
    marker.position.set(boat.x, .24, boat.z);
    marker.visible = true;
    renderFrame();
    marker.visible = false;
    programsBefore = renderer.info.programs.length;
    view.group.visible = true;
    view.warmup(ground);
    renderFrame();
    view.group.visible = !hideGear;
    draw();
    renderFrame();
  }
  function render(now) {
    if (!survey) return renderFrame();
    // 仅显式测量时同帧复绘。除了网具，其余物体、鱼、相机、光照均不变。
    let baseline;
    if (survey === 'pair') {
      const visible = view.group.visible;
      view.group.visible = false;
      try { baseline = renderFrame(); } finally { view.group.visible = visible; }
    }
    const passes = renderFrame();
    const { phase, progress, length, gap, adjusting, awayTime, nodes, setId, pending, total, result, waiting } = state;
    const detail = {
      now, time, cpu: paused ? null : cpu, paused, phase, progress, length, gap, adjusting, awayTime, setId, pending,
      total, result: result && { ...result }, waiting, drift, boat: { ...boat }, nodes: nodes.length, frame,
      contacts: events.contacts, escapes: events.escapes.slice(), target: marker.visible, passes, baseline,
      quality: quality.name, visibleFish: quality.fishPerSchool, programsBefore, programs: renderer.info.programs.length, replayIndex,
      resources: { ...renderer.info.memory, objects: world.children.length, gear: view.group.children.length },
    };
    if (!survey.startsWith('replay')) {
      const origin = new THREE.Vector3(boat.x, 0, boat.z).project(camera);
      const unit = innerWidth / (camera.right - camera.left);
      detail.screen = [(1 + origin.x) * innerWidth / 2, (1 - origin.y) * innerHeight / 2, unit];
      detail.fish = fish.map(f => [f.x, f.y, f.z, f.vx, f.vz, f.state]);
      detail.camera = [...camera.position.toArray(), ...camera.quaternion.toArray(), camera.left, camera.right, camera.top, camera.bottom];
      detail.start = nodes[0] && { ...nodes[0] };
      detail.end = nodes.length ? { ...nodes.at(-1) } : null;
      detail.net = nodes.map(({ x, z }) => [x, z]);
      detail.candidates = state.candidateIds.slice();
    }
    dispatchEvent(new CustomEvent('seine-sample', { detail }));
  }
  function dispose() {
    clear();
    removeEventListener('blur', onBlur);
    canvas.removeEventListener('wheel', zoom);
    ui.dispose();
    view.dispose();
    fishSystem.setSeineFish(null);
  }
  return {
    get paused() { return paused; },
    get replaying() { return Boolean(replay); },
    sampleFish: survey ? write => {
      if (cpu === null) return write();
      const start = performance.now();
      write();
      cpu += performance.now() - start;
    } : undefined,
    get workingTurnLimit() { return ['deploying', 'setting'].includes(state.phase) ? .40 : undefined; },
    command(manual, sailing) {
      if (keys.has('Space')) clearPointerTarget();
      return workCommand(state, boat, manual, keys.has('Space') ? {} : sailing);
    },
    step, draw, warmup, render, pause, dispose, replayFrame,
  };
}
