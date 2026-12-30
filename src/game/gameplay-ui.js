import * as THREE from 'three';
import {
  EMPTY_SPECIES_LABEL,
  FISH_SPECIES,
  HERD_BAY,
  codexRows,
  discoveredCount,
  herdButtonLabel,
  herdDisabledReason,
  herdStatusText,
  observationProgress,
} from './gameplay.js';
import { ecologicalPeriodAt } from './eco-clock.js';

// 观察进度环浮在水面以上的高度（与轨道指示环一致）。
export const OBSERVATION_RING_Y = 0.24;
export const TOAST_DURATION = 3;

export function formatCodexButton(state) {
  return `图鉴 ${discoveredCount(state)}/${FISH_SPECIES.length}`;
}

const EVENT_PHASE_LABELS = Object.freeze({ gathering: '聚集', feeding: '觅食', dispersal: '散去' });

export function formatEcoClock(snapshot) {
  if (!snapshot) return '';
  const dayIndex = Number.isSafeInteger(snapshot.dayIndex) && snapshot.dayIndex >= 0 ? snapshot.dayIndex : 0;
  const rawMinutes = Number.isFinite(snapshot.minuteOfDay)
    ? snapshot.minuteOfDay
    : (Number.isFinite(snapshot.timeOfDay) ? snapshot.timeOfDay * 60 : 0);
  const minuteOfDay = Math.min(1439, Math.max(0, Math.floor(rawMinutes + 1e-9)));
  const period = snapshot.periodLabel ?? ecologicalPeriodAt(snapshot.timeOfDay)?.label ?? '';
  const hh = String(Math.floor(minuteOfDay / 60)).padStart(2, '0');
  const mm = String(minuteOfDay % 60).padStart(2, '0');
  return `第${dayIndex + 1}日 · ${hh}:${mm}${period ? ` · ${period}` : ''}`;
}

export function formatEcoEventStatus(phase) {
  return EVENT_PHASE_LABELS[phase] ? `海面觅食潮 · ${EVENT_PHASE_LABELS[phase]}` : '';
}

const RING_VERTEX = `
  varying vec2 vLocal;
  void main() {
    vLocal = position.xy;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const RING_FRAGMENT = `
  uniform float uProgress;
  uniform vec3 uColor;
  uniform vec3 uTrack;
  uniform float uOpacity;
  varying vec2 vLocal;
  void main() {
    // 从正上方（世界 -Z / 屏幕上方）开始，顺时针填充
    float angle = atan(vLocal.x, vLocal.y) / 6.28318530718;
    if (angle < 0.0) angle += 1.0;
    float on = step(angle, uProgress);
    gl_FragColor = vec4(mix(uTrack, uColor, on), mix(0.36, 0.95, on) * uOpacity);
  }
`;

const BAY_VERTEX = `
  attribute float aRadial;
  varying float vRadial;
  void main() {
    vRadial = aRadial;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// 浅湾可视区域：与 herdBayContains 同一椭圆（中心淡光 + 边缘亮环），vRadial 为椭圆归一化半径。
const BAY_FRAGMENT = `
  uniform float uTime;
  uniform vec3 uColor;
  uniform float uOpacity;
  varying float vRadial;
  void main() {
    float rim = smoothstep(0.84, 0.965, vRadial) * (1.0 - smoothstep(0.985, 1.0, vRadial));
    float pulse = 0.78 + 0.22 * sin(uTime * 2.2);
    gl_FragColor = vec4(mix(uColor * 0.72, uColor, rim), (0.10 + 0.42 * rim) * pulse * uOpacity);
  }
`;

// 浅湾椭圆网格（XZ 平面，原点在浅湾中心）：与 HERD_BAY / herdBayContains 共用同一份椭圆参数。
export function createHerdBayGeometry(bay = HERD_BAY, segments = 72) {
  const cos = Math.cos(bay.rotation);
  const sin = Math.sin(bay.rotation);
  const positions = [0, 0, 0];
  const radials = [0];
  for (let i = 0; i < segments; i += 1) {
    const angle = (i / segments) * Math.PI * 2;
    const lx = Math.cos(angle) * bay.rx;
    const lz = Math.sin(angle) * bay.rz;
    positions.push(lx * cos - lz * sin, 0, lx * sin + lz * cos);
    radials.push(1);
  }
  const indices = [];
  for (let i = 0; i < segments; i += 1) {
    const next = (i + 1) % segments;
    indices.push(0, 1 + next, 1 + i);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('aRadial', new THREE.Float32BufferAttribute(radials, 1));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}

function makeRing({ name, geometry: suppliedGeometry = null, inner = 0, outer = 1, segments = 48, vertexShader, fragmentShader, color = '#ffe9a3', track = '#0d4f47' }) {
  const geometry = suppliedGeometry ?? new THREE.RingGeometry(inner, outer, segments, 1);
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uProgress: { value: 0 },
      uColor: { value: new THREE.Color(color) },
      uTrack: { value: new THREE.Color(track) },
      uOpacity: { value: 1 },
      uTime: { value: 0 },
    },
    vertexShader,
    fragmentShader,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  // THREE.RingGeometry 默认在 XY 平面，观察环需转到水平 XZ；浅湾网格已经按世界 XZ 生成，保持零旋转。
  if (!suppliedGeometry) mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = OBSERVATION_RING_Y;
  mesh.visible = false;
  mesh.renderOrder = 5;
  mesh.frustumCulled = false;
  return mesh;
}

function setButtonText(button, text) {
  if (button && button.textContent !== text) button.textContent = text;
}

// R6-A：codex（图鉴面板展示的永久收藏）可以是固定对象；herd / observationCodex 可以是返回当前对象的函数。
// 任务书 §5.2：图鉴 UI 展示永久收藏；观察进度环使用当前模式实际运行的观察状态。
export function createGameplayUI({ world, codex, herd, bay = HERD_BAY, observationCodex = null, eco = null, actions = {} }) {
  const resolveCodex = typeof codex === 'function' ? codex : () => codex;
  const resolveObservation = typeof observationCodex === 'function'
    ? observationCodex
    : resolveCodex;
  const resolveHerd = typeof herd === 'function' ? herd : () => herd;
  const resolveEco = typeof eco === 'function' ? eco : () => eco;
  const panel = document.querySelector('#codex-panel');
  const toggle = document.querySelector('#codex-toggle');
  const list = document.querySelector('#codex-list');
  const clearButton = document.querySelector('#codex-clear');
  const confirmButton = document.querySelector('#codex-clear-confirm');
  const cancelButton = document.querySelector('#codex-clear-cancel');
  const toast = document.querySelector('#toast');
  const ecoClockText = document.querySelector('#eco-clock');
  const ecoEventStatus = document.querySelector('#eco-event-status');
  const herdToggle = document.querySelector('#herd-toggle');
  const herdStatus = document.querySelector('#herd-status');
  const observationRing = makeRing({
    name: 'codex-observation-ring',
    inner: 1.25,
    outer: 1.75,
    segments: 48,
    vertexShader: RING_VERTEX,
    fragmentShader: RING_FRAGMENT,
  });
  world.add(observationRing);
  const bayRing = makeRing({
    name: 'herd-bay-ring',
    geometry: createHerdBayGeometry(bay),
    vertexShader: BAY_VERTEX,
    fragmentShader: BAY_FRAGMENT,
    color: '#ffe08a',
    track: '#ffb347',
  });
  bayRing.position.set(bay.x, OBSERVATION_RING_Y, bay.z);
  world.add(bayRing);

  let panelOpen = false;
  let toastLeft = 0;
  let lastDiscoveredKey = null;

  function renderCodex() {
    const view = resolveCodex();
    const rows = codexRows(view);
    if (list) {
      list.textContent = '';
      for (const row of rows) {
        const entry = document.createElement('li');
        entry.className = row.discovered ? 'codex-entry is-found' : 'codex-entry';
        entry.dataset.species = row.id;
        const dot = document.createElement('span');
        dot.className = 'codex-dot';
        dot.setAttribute('aria-hidden', 'true');
        const label = document.createElement('span');
        label.className = 'codex-name';
        label.textContent = row.discovered ? row.name : EMPTY_SPECIES_LABEL;
        entry.append(dot, label);
        list.append(entry);
      }
    }
    lastDiscoveredKey = view.discovered.join(',');
    setButtonText(toggle, formatCodexButton(view));
  }

  function setConfirming(value) {
    if (clearButton) clearButton.hidden = value;
    if (confirmButton) confirmButton.hidden = !value;
    if (cancelButton) cancelButton.hidden = !value;
  }

  function renderEcoHud() {
    const view = resolveEco();
    if (!view) return;
    if (ecoClockText) {
      const text = formatEcoClock(view);
      if (ecoClockText.textContent !== text) ecoClockText.textContent = text;
    }
    if (ecoEventStatus) {
      const text = formatEcoEventStatus(view.eventPhase);
      if (ecoEventStatus.textContent !== text) ecoEventStatus.textContent = text;
      if (ecoEventStatus.hidden !== (text === '')) ecoEventStatus.hidden = text === '';
    }
  }

  function setPanel(open) {
    panelOpen = Boolean(open);
    if (panel) panel.hidden = !panelOpen;
    toggle?.setAttribute('aria-expanded', String(panelOpen));
    setConfirming(false);
    if (panelOpen) renderCodex();
  }

  function showToast(text, seconds = TOAST_DURATION) {
    if (!toast) return;
    toast.textContent = text;
    toast.hidden = false;
    toastLeft = seconds;
  }

  const onKeyDown = event => {
    // 菜单 / 暂停 / 结算覆层打开时不响应图鉴快捷键，避免在“已暂停”背后偷偷开面板。
    if (actions.isOverlayOpen?.()) return;
    if (event.code === 'KeyB' && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey) {
      setPanel(!panelOpen);
      event.preventDefault();
    } else if (event.code === 'Escape' && panelOpen) {
      // 图鉴优先消费 Escape：关闭面板并阻止主循环的 Escape 监听再把它当成“暂停”。
      setPanel(false);
      event.preventDefault();
      event.stopPropagation();
    }
  };
  addEventListener('keydown', onKeyDown);
  toggle?.addEventListener('click', () => setPanel(!panelOpen));
  clearButton?.addEventListener('click', () => setConfirming(true));
  cancelButton?.addEventListener('click', () => setConfirming(false));
  confirmButton?.addEventListener('click', () => {
    actions.clearCodex?.();
    setConfirming(false);
    renderCodex();
  });
  herdToggle?.addEventListener('click', () => {
    const current = resolveHerd();
    if (!current) return;
    if (current.phase === 'herding') actions.abandonHerd?.();
    else if (current.phase === 'idle') actions.startHerd?.();
  });
  renderCodex();

  function resetRun() {
    // 新一局不应继承上一局的提示、倒计时、清空确认或任何可见提示环。
    toastLeft = 0;
    if (toast) {
      toast.hidden = true;
      toast.textContent = '';
    }
    if (ecoEventStatus) {
      ecoEventStatus.hidden = true;
      ecoEventStatus.textContent = '';
    }
    setPanel(false);
    observationRing.visible = false;
    observationRing.material.uniforms.uProgress.value = 0;
    bayRing.visible = false;
    bayRing.material.uniforms.uTime.value = 0;
  }

  return {
    update(dt, { schools = [], time = 0 } = {}) {
      const view = resolveCodex();
      const observation = resolveObservation();
      const currentHerd = resolveHerd();
      const targetId = observation.targetSchoolId;
      const progress = observationProgress(observation);
      const target = targetId == null ? null : schools.find(school => school.id === targetId);
      if (target && progress > 0) {
        observationRing.visible = true;
        observationRing.position.set(target.x, OBSERVATION_RING_Y, target.z);
        observationRing.material.uniforms.uProgress.value = progress;
      } else {
        observationRing.visible = false;
      }
      const key = view.discovered.join(',');
      if (key !== lastDiscoveredKey) renderCodex();
      setButtonText(toggle, formatCodexButton(view));
      if (currentHerd) {
        if (herdToggle) {
          setButtonText(herdToggle, herdButtonLabel(currentHerd));
          herdToggle.disabled = currentHerd.phase === 'success' || currentHerd.phase === 'returning';
          const reason = herdDisabledReason(currentHerd);
          if (herdToggle.title !== reason) herdToggle.title = reason;
          herdToggle.setAttribute('aria-disabled', String(herdToggle.disabled));
        }
        const herdActive = currentHerd.phase === 'herding' || currentHerd.phase === 'success';
        bayRing.visible = herdActive;
        if (herdActive) {
          bayRing.position.set(bay.x, OBSERVATION_RING_Y, bay.z);
          bayRing.material.uniforms.uTime.value = time;
        }
        if (herdStatus) {
          const text = herdStatusText(currentHerd);
          if (herdStatus.textContent !== text) herdStatus.textContent = text;
          herdStatus.hidden = text === '';
        }
      }
      if (toastLeft > 0) {
        toastLeft = Math.max(0, toastLeft - Math.max(0, Number.isFinite(dt) ? dt : 0));
        if (toastLeft === 0 && toast) toast.hidden = true;
      }
      renderEcoHud();
    },
    showToast,
    resetRun,
    setPanel,
    isPanelOpen: () => panelOpen,
    observationRing,
    bayRing,
    dispose() {
      removeEventListener('keydown', onKeyDown);
      world.remove(observationRing);
      world.remove(bayRing);
      observationRing.geometry.dispose();
      observationRing.material.dispose();
      bayRing.geometry.dispose();
      bayRing.material.dispose();
      if (toast) toast.hidden = true;
    },
  };
}
