import * as THREE from 'three';
import {
  EMPTY_SPECIES_LABEL,
  FISH_SPECIES,
  HERD_BAY,
  codexRows,
  discoveredCount,
  herdButtonLabel,
  herdStatusText,
  observationProgress,
} from './gameplay.js';

// 观察进度环浮在水面以上的高度（与轨道指示环一致）。
export const OBSERVATION_RING_Y = 0.24;
export const TOAST_DURATION = 3;

export function formatCodexButton(state) {
  return `图鉴 ${discoveredCount(state)}/${FISH_SPECIES.length}`;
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
  varying vec2 vLocal;
  void main() {
    vLocal = position.xy;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const BAY_FRAGMENT = `
  uniform float uTime;
  uniform vec3 uColor;
  uniform float uOpacity;
  varying vec2 vLocal;
  void main() {
    float angle = atan(vLocal.y, vLocal.x);
    float pulse = 0.68 + 0.32 * sin(uTime * 2.2 + angle * 3.0);
    gl_FragColor = vec4(uColor, (0.34 + 0.24 * pulse) * uOpacity);
  }
`;

function makeRing({ name, inner, outer, segments, vertexShader, fragmentShader, color = '#ffe9a3', track = '#0d4f47' }) {
  const geometry = new THREE.RingGeometry(inner, outer, segments, 1);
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
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = OBSERVATION_RING_Y;
  mesh.visible = false;
  mesh.renderOrder = 5;
  mesh.frustumCulled = false;
  return mesh;
}

function setButtonText(button, text) {
  if (button && button.textContent !== text) button.textContent = text;
}

export function createGameplayUI({ world, codex, herd, actions = {} }) {
  const panel = document.querySelector('#codex-panel');
  const toggle = document.querySelector('#codex-toggle');
  const list = document.querySelector('#codex-list');
  const clearButton = document.querySelector('#codex-clear');
  const confirmButton = document.querySelector('#codex-clear-confirm');
  const cancelButton = document.querySelector('#codex-clear-cancel');
  const toast = document.querySelector('#toast');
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
    inner: 6.25,
    outer: 7.06,
    segments: 72,
    vertexShader: BAY_VERTEX,
    fragmentShader: BAY_FRAGMENT,
    color: '#ffe08a',
    track: '#ffb347',
  });
  bayRing.position.set(HERD_BAY.x, OBSERVATION_RING_Y, HERD_BAY.z);
  world.add(bayRing);

  let panelOpen = false;
  let toastLeft = 0;
  let lastDiscoveredKey = null;

  function renderCodex() {
    const rows = codexRows(codex);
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
    lastDiscoveredKey = codex.discovered.join(',');
    setButtonText(toggle, formatCodexButton(codex));
  }

  function setConfirming(value) {
    if (clearButton) clearButton.hidden = value;
    if (confirmButton) confirmButton.hidden = !value;
    if (cancelButton) cancelButton.hidden = !value;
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
    if (event.code === 'KeyB' && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey) {
      setPanel(!panelOpen);
      event.preventDefault();
    } else if (event.code === 'Escape' && panelOpen) {
      setPanel(false);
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
    if (!herd) return;
    if (herd.phase === 'herding') actions.abandonHerd?.();
    else if (herd.phase === 'idle') actions.startHerd?.();
  });
  renderCodex();

  return {
    update(dt, { schools = [], time = 0 } = {}) {
      const targetId = codex.targetSchoolId;
      const progress = observationProgress(codex);
      const target = targetId == null ? null : schools.find(school => school.id === targetId);
      if (target && progress > 0) {
        observationRing.visible = true;
        observationRing.position.set(target.x, OBSERVATION_RING_Y, target.z);
        observationRing.material.uniforms.uProgress.value = progress;
      } else {
        observationRing.visible = false;
      }
      const key = codex.discovered.join(',');
      if (key !== lastDiscoveredKey) renderCodex();
      setButtonText(toggle, formatCodexButton(codex));
      if (herd) {
        if (herdToggle) {
          setButtonText(herdToggle, herdButtonLabel(herd));
          herdToggle.disabled = herd.phase === 'success' || herd.phase === 'returning';
        }
        const herdActive = herd.phase === 'herding' || herd.phase === 'success';
        bayRing.visible = herdActive;
        if (herdActive) {
          bayRing.position.set(HERD_BAY.x, OBSERVATION_RING_Y, HERD_BAY.z);
          bayRing.material.uniforms.uTime.value = time;
        }
        if (herdStatus) {
          const text = herdStatusText(herd);
          if (herdStatus.textContent !== text) herdStatus.textContent = text;
          herdStatus.hidden = text === '';
        }
      }
      if (toastLeft > 0) {
        toastLeft = Math.max(0, toastLeft - Math.max(0, Number.isFinite(dt) ? dt : 0));
        if (toastLeft === 0 && toast) toast.hidden = true;
      }
    },
    showToast,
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
