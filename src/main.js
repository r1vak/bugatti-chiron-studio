import './styles.css';
import { ChironWebGL } from './webgl.js';
import { studioAudio } from './audio.js';

const PAINT_LABELS = ['#002D72 French Blue', '#14161A Exposed Carbon', '#D8DEE6 Glacier Silver'];
const WHEEL_LABELS = ['Atelier Silver', 'Pur Sport Forged Carbon', 'Championship Gold'];
const PASS_NAMES = ['Studio', 'Normal map', 'Depth map', 'Roughness', 'Layers'];

// Anchors in 1344x756 image UV space + which exploded Z-plane each callout tracks
// Positioned in clear studio negative space away from top-right layer legend & CHIRON letters
const CALLOUT_DEFS = [
  {
    id: 'w16',
    ax: 0.34,
    ay: 0.46,
    lx: 0.34,
    ly: 0.13,
    z: -0.01,
    align: 'middle',
    title: 'Quad-turbo W16 engine',
    spec: () => '8.0L, 1,600 PS, Inconel headers',
  },
  {
    id: 'aero',
    ax: 0.21,
    ay: 0.38,
    lx: 0.06,
    ly: 0.21,
    z: 0.16,
    align: 'start',
    title: 'Active hydraulic airbrake',
    spec: (s) => (s.aeroTarget > 0.5 ? 'Carbon blade deployed' : 'Flush low-drag profile'),
  },
  {
    id: 'exhaust',
    ax: 0.25,
    ay: 0.68,
    lx: 0.06,
    ly: 0.82,
    z: 0.16,
    align: 'start',
    title: 'Quad exit exhaust',
    spec: (s) => (s.aeroTarget > 0.5 ? '3D-printed burnt titanium' : 'Stacked brushed chrome'),
  },
  {
    id: 'wheels',
    ax: 0.48,
    ay: 0.68,
    lx: 0.53,
    ly: 0.88,
    z: 0.34,
    align: 'start',
    title: 'Forged wheel & ceramic rotor',
    spec: (s) => `${WHEEL_LABELS[s.wheelIdx]}, 420 mm`,
  },
  {
    id: 'cline',
    ax: 0.65,
    ay: 0.49,
    lx: 0.72,
    ly: 0.13,
    z: 0.16,
    align: 'start',
    title: 'Sculpted C-line & finish',
    spec: (s) => PAINT_LABELS[s.paintCurr],
  },
];

const state = {
  // Visual targets
  paintCurr: 0,
  paintPrev: 0,
  paintMix: 1,

  wheelIdx: 0,
  wheelActive: 0,
  wheelActiveTarget: 0,

  aeroMix: 0,
  aeroTarget: 0,

  xrayAmount: 0,
  xrayTarget: 0,
  lensMode: false,
  lensX: 0.34,
  lensY: 0.54,
  lensTargetX: 0.34,
  lensTargetY: 0.54,

  explode: 0,
  explodeTarget: 0,

  lightPreset: 0,
  lightX: 0.48,
  lightY: 0.26,
  lightTargetX: 0.48,
  lightTargetY: 0.26,

  tiltX: 0,
  tiltY: 0,
  tiltTargetX: 0,
  tiltTargetY: 0,

  viewPass: 0,
  splitActive: false,
  splitX: 0.5,
  splitTargetX: 0.5,
  splitPass: 1, // Default left pass in Split mode = Normal Map

  specsEnabled: false,
  demoPlaying: false,
  demoStart: 0,
};

// DOM Elements
const appEl = document.getElementById('app');
const stageFrame = document.getElementById('stage-frame');
const canvas = document.getElementById('gl-canvas');
const svgCallouts = document.getElementById('svg-callouts');
const layerHud = document.getElementById('layer-stack-hud');
const splitDivider = document.getElementById('split-divider');
const splitLeftLabel = document.getElementById('split-left-label');
const lightGizmo = document.getElementById('light-gizmo');
const loader = document.getElementById('loader');
const loaderFill = document.getElementById('loader-fill');

const sliderExplode = document.getElementById('slider-explode');
const valExplode = document.getElementById('val-explode');
const sliderXray = document.getElementById('slider-xray');
const valXray = document.getElementById('val-xray');

const btnSplit = document.getElementById('btn-split');
const btnDemo = document.getElementById('btn-demo');
const btnAudio = document.getElementById('btn-audio');
const btnLens = document.getElementById('btn-lens');
const btnSpecs = document.getElementById('btn-specs');

function setActiveRadio(containerId, attr, val) {
  const container = document.getElementById(containerId);
  if (!container) return;
  container.querySelectorAll('[role="radio"]').forEach((btn) => {
    const match = btn.getAttribute(attr) === String(val);
    btn.classList.toggle('is-active', match);
    btn.setAttribute('aria-checked', match ? 'true' : 'false');
  });
}

function setPaint(idx, silent = false) {
  if (idx === state.paintCurr) return;
  state.paintPrev = state.paintCurr;
  state.paintCurr = idx;
  state.paintMix = 0;
  setActiveRadio('paint-group', 'data-paint', idx);
  if (!silent) studioAudio.swap();
}

function setWheel(idx, silent = false) {
  state.wheelIdx = idx;
  state.wheelActiveTarget = idx === 0 ? 0 : 1;
  setActiveRadio('wheel-group', 'data-wheel', idx);
  if (!silent) studioAudio.swap();
}

function setAero(idx, silent = false) {
  const next = idx === 1 ? 1 : 0;
  if (next !== state.aeroTarget && !silent) {
    studioAudio.hydraulic(next === 1);
  }
  state.aeroTarget = next;
  setActiveRadio('aero-group', 'data-aero', next);
}

function setLightPreset(idx, silent = false) {
  state.lightPreset = idx;
  setActiveRadio('light-group', 'data-light', idx);
  if (!silent) studioAudio.click(620, 0.03);
}

function setViewPass(passId, silent = false) {
  state.viewPass = passId;
  if (passId !== 0) {
    state.splitPass = passId;
    splitLeftLabel.textContent = PASS_NAMES[passId];
  }
  setActiveRadio('pass-group', 'data-pass', passId);
  if (!silent) studioAudio.click(740, 0.03);
}

function setSplit(active, silent = false) {
  state.splitActive = active;
  btnSplit.setAttribute('aria-pressed', active ? 'true' : 'false');
  splitDivider.hidden = !active;
  if (active && state.viewPass === 0) {
    splitLeftLabel.textContent = PASS_NAMES[state.splitPass];
  }
  if (!silent) studioAudio.click(680, 0.03);
}

function setExplode(val01) {
  state.explodeTarget = Math.max(0, Math.min(1, val01));
  const pct = Math.round(state.explodeTarget * 100);
  sliderExplode.value = String(pct);
  valExplode.textContent = `${pct}%`;
}

function setXray(val01) {
  state.xrayTarget = Math.max(0, Math.min(1, val01));
  const pct = Math.round(state.xrayTarget * 100);
  sliderXray.value = String(pct);
  valXray.textContent = `${pct}%`;
}

function setLens(active, silent = false) {
  state.lensMode = active;
  btnLens.setAttribute('aria-pressed', active ? 'true' : 'false');
  if (active && state.xrayTarget < 0.2) setXray(0.85);
  if (!silent) studioAudio.click(660, 0.03);
}

function setSpecs(active, silent = false) {
  state.specsEnabled = active;
  btnSpecs.setAttribute('aria-pressed', active ? 'true' : 'false');
  if (!silent) studioAudio.click(600, 0.03);
}

function setAspect(aspect) {
  appEl.setAttribute('data-aspect', aspect);
  setActiveRadio('aspect-group', 'data-aspect', aspect);
  studioAudio.click(580, 0.025);
}

function toggleDemo(force) {
  const next = typeof force === 'boolean' ? force : !state.demoPlaying;
  state.demoPlaying = next;
  btnDemo.setAttribute('aria-pressed', next ? 'true' : 'false');
  btnDemo.querySelector('.demo-label').textContent = next ? 'Stop demo' : 'Auto demo';
  if (next) {
    state.demoStart = performance.now() / 1000;
    state.lensMode = false;
    btnLens.setAttribute('aria-pressed', 'false');
    studioAudio.click(760, 0.04);
  }
}

// Cancel Auto Demo if the user manually interacts with controls
function cancelDemoOnManual() {
  if (state.demoPlaying) toggleDemo(false);
}

// Wire UI Controls
document.getElementById('paint-group').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-paint]');
  if (!btn) return;
  cancelDemoOnManual();
  setPaint(Number(btn.dataset.paint));
});

document.getElementById('wheel-group').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-wheel]');
  if (!btn) return;
  cancelDemoOnManual();
  setWheel(Number(btn.dataset.wheel));
});

document.getElementById('aero-group').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-aero]');
  if (!btn) return;
  cancelDemoOnManual();
  setAero(Number(btn.dataset.aero));
});

document.getElementById('light-group').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-light]');
  if (!btn) return;
  cancelDemoOnManual();
  setLightPreset(Number(btn.dataset.light));
});

document.getElementById('pass-group').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-pass]');
  if (!btn) return;
  cancelDemoOnManual();
  const id = Number(btn.dataset.pass);
  if (state.splitActive && id !== 0) {
    state.splitPass = id;
    splitLeftLabel.textContent = PASS_NAMES[id];
    setActiveRadio('pass-group', 'data-pass', id);
    studioAudio.click(700, 0.03);
  } else {
    setViewPass(id);
  }
});

document.getElementById('aspect-group').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-aspect]');
  if (!btn) return;
  setAspect(btn.dataset.aspect);
});

btnSplit.addEventListener('click', () => {
  cancelDemoOnManual();
  setSplit(!state.splitActive);
});

btnDemo.addEventListener('click', () => toggleDemo());

btnAudio.addEventListener('click', () => {
  const on = studioAudio.toggle();
  btnAudio.setAttribute('aria-pressed', on ? 'true' : 'false');
});

btnLens.addEventListener('click', () => {
  cancelDemoOnManual();
  setLens(!state.lensMode);
});

btnSpecs.addEventListener('click', () => {
  cancelDemoOnManual();
  setSpecs(!state.specsEnabled);
});

sliderExplode.addEventListener('input', (e) => {
  cancelDemoOnManual();
  setExplode(Number(e.target.value) / 100);
});

sliderXray.addEventListener('input', (e) => {
  cancelDemoOnManual();
  setXray(Number(e.target.value) / 100);
});

// Canvas Pointer Interactions: Hover moves studio light (+ lens), Drag tilts 2.5D orbit
let isDraggingOrbit = false;
let isDraggingSplit = false;
let dragStartX = 0;
let dragStartY = 0;
let baseTiltX = 0;
let baseTiltY = 0;

function updateLightFromPointer(clientX, clientY) {
  const rect = stageFrame.getBoundingClientRect();
  const nx = Math.max(0.02, Math.min(0.98, (clientX - rect.left) / rect.width));
  const ny = Math.max(0.02, Math.min(0.98, (clientY - rect.top) / rect.height));
  state.lightTargetX = nx;
  state.lightTargetY = ny;
  if (state.lensMode) {
    state.lensTargetX = nx;
    state.lensTargetY = ny;
  }
  lightGizmo.style.left = `${nx * 100}%`;
  lightGizmo.style.top = `${ny * 100}%`;
}

stageFrame.addEventListener('pointerenter', () => {
  if (!state.demoPlaying) lightGizmo.classList.add('is-visible');
});

stageFrame.addEventListener('pointerleave', () => {
  lightGizmo.classList.remove('is-visible');
  if (!isDraggingOrbit && !state.demoPlaying) {
    state.tiltTargetX = 0;
    state.tiltTargetY = 0;
  }
});

splitDivider.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  cancelDemoOnManual();
  isDraggingSplit = true;
  splitDivider.setPointerCapture(e.pointerId);
});

stageFrame.addEventListener('pointerdown', (e) => {
  if (e.target.closest('#split-divider')) return;
  cancelDemoOnManual();
  isDraggingOrbit = true;
  dragStartX = e.clientX;
  dragStartY = e.clientY;
  baseTiltX = state.tiltTargetX;
  baseTiltY = state.tiltTargetY;
  stageFrame.setPointerCapture(e.pointerId);
});

window.addEventListener('pointermove', (e) => {
  if (isDraggingSplit) {
    const rect = stageFrame.getBoundingClientRect();
    const nx = Math.max(0.06, Math.min(0.94, (e.clientX - rect.left) / rect.width));
    state.splitTargetX = nx;
    state.splitX = nx;
    splitDivider.style.left = `${nx * 100}%`;
    return;
  }
  if (isDraggingOrbit) {
    const rect = stageFrame.getBoundingClientRect();
    const dx = (e.clientX - dragStartX) / rect.width;
    const dy = (e.clientY - dragStartY) / rect.height;
    state.tiltTargetX = Math.max(-1, Math.min(1, baseTiltX + dx * 2.4));
    state.tiltTargetY = Math.max(-1, Math.min(1, baseTiltY + dy * 2.0));
    updateLightFromPointer(e.clientX, e.clientY);
    return;
  }
  if (!state.demoPlaying && e.target === canvas) {
    updateLightFromPointer(e.clientX, e.clientY);
    // Subtle hover parallax even without dragging
    const rect = stageFrame.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width - 0.5;
    const ny = (e.clientY - rect.top) / rect.height - 0.5;
    state.tiltTargetX = nx * 0.42;
    state.tiltTargetY = ny * 0.34;
  }
});

window.addEventListener('pointerup', () => {
  isDraggingOrbit = false;
  isDraggingSplit = false;
});

// Keyboard shortcuts for crisp studio recording
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (e.code === 'Space') {
    e.preventDefault();
    toggleDemo();
  } else if (e.key >= '1' && e.key <= '5') {
    cancelDemoOnManual();
    setViewPass(Number(e.key) - 1);
  } else if (e.key.toLowerCase() === 'e') {
    cancelDemoOnManual();
    setExplode(state.explodeTarget > 0.4 ? 0 : 0.9);
  } else if (e.key.toLowerCase() === 'x') {
    cancelDemoOnManual();
    setXray(state.xrayTarget > 0.4 ? 0 : 1.0);
  } else if (e.key.toLowerCase() === 't') {
    cancelDemoOnManual();
    setAero(state.aeroTarget > 0.5 ? 0 : 1);
  } else if (e.key.toLowerCase() === 's') {
    cancelDemoOnManual();
    setSplit(!state.splitActive);
  }
});

// Live SVG Callout Rendering synced with WebGL layer perspective transform
function buildCalloutSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  svgCallouts.innerHTML = '';
  for (const def of CALLOUT_DEFS) {
    const g = document.createElementNS(ns, 'g');
    g.setAttribute('data-callout', def.id);

    const path = document.createElementNS(ns, 'polyline');
    path.setAttribute('class', 'callout-line');

    const ring = document.createElementNS(ns, 'circle');
    ring.setAttribute('class', 'callout-ring');
    ring.setAttribute('r', '7');

    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('class', 'callout-dot');
    dot.setAttribute('r', '2.8');

    const title = document.createElementNS(ns, 'text');
    title.setAttribute('class', 'callout-title');
    title.setAttribute('text-anchor', def.align);
    title.textContent = def.title;

    const spec = document.createElementNS(ns, 'text');
    spec.setAttribute('class', 'callout-spec');
    spec.setAttribute('text-anchor', def.align);
    spec.textContent = def.spec(state);

    g.append(path, ring, dot, title, spec);
    svgCallouts.appendChild(g);
  }
}

function projectLayerPoint(ax, ay, zPlane) {
  const e = state.explode;
  const invScale = 1.0 / (1.0 - zPlane * 0.15 * e);
  const panX = zPlane * 0.135 * e + state.tiltX * 0.048 * (zPlane * (0.45 + 0.95 * e));
  const panY = -zPlane * 0.068 * e + state.tiltY * 0.028 * (zPlane * (0.45 + 0.95 * e));
  const px = (ax - 0.5) * invScale + 0.5 + panX;
  const py = (ay - 0.5) * invScale + 0.5 + panY;
  return [px * 1344, py * 756];
}

function updateCallouts() {
  const visible = state.specsEnabled || state.explode > 0.25;
  svgCallouts.classList.toggle('is-visible', visible);
  layerHud.classList.toggle('is-visible', state.explode > 0.18);
  if (!visible) return;

  for (const def of CALLOUT_DEFS) {
    const g = svgCallouts.querySelector(`[data-callout="${def.id}"]`);
    if (!g) continue;
    const [ax, ay] = projectLayerPoint(def.ax, def.ay, def.z);
    const lx = def.lx * 1344;
    const ly = def.ly * 756;
    const elbowX = def.align === 'start' ? lx + 18 : def.align === 'end' ? lx - 18 : lx;
    const lineY = def.ly < 0.35 ? ly + 18 : ly - 22;

    g.querySelector('.callout-dot').setAttribute('cx', ax.toFixed(1));
    g.querySelector('.callout-dot').setAttribute('cy', ay.toFixed(1));
    g.querySelector('.callout-ring').setAttribute('cx', ax.toFixed(1));
    g.querySelector('.callout-ring').setAttribute('cy', ay.toFixed(1));
    g.querySelector('.callout-line').setAttribute('points', `${ax.toFixed(1)},${ay.toFixed(1)} ${elbowX.toFixed(1)},${lineY.toFixed(1)} ${lx.toFixed(1)},${lineY.toFixed(1)}`);

    const title = g.querySelector('.callout-title');
    const spec = g.querySelector('.callout-spec');
    title.setAttribute('x', lx.toFixed(1));
    title.setAttribute('y', (ly - 6).toFixed(1));
    spec.setAttribute('x', lx.toFixed(1));
    spec.setAttribute('y', (ly + 12).toFixed(1));
    spec.textContent = def.spec(state);
  }
}

// 22-Second Choreographed Director Auto-Demo (loops cleanly for X recording)
let lastDemoBeat = -1;

function updateAutoDemo(nowSec) {
  const dur = 22.0;
  const t = (nowSec - state.demoStart) % dur;

  // Smooth orbital studio light sweep throughout
  state.lightTargetX = 0.50 + Math.sin(t * 0.95) * 0.34;
  state.lightTargetY = 0.28 + Math.cos(t * 0.62) * 0.14;
  lightGizmo.classList.add('is-visible');
  lightGizmo.style.left = `${state.lightX * 100}%`;
  lightGizmo.style.top = `${state.lightY * 100}%`;

  const smooth = (a, b, x) => {
    const u = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return u * u * (3 - 2 * u);
  };

  // Beat transitions (fire once per beat)
  let beat = 0;
  if (t < 3.4) beat = 0;
  else if (t < 6.6) beat = 1;
  else if (t < 10.6) beat = 2;
  else if (t < 12.2) beat = 3;
  else if (t < 13.7) beat = 4;
  else if (t < 15.3) beat = 5;
  else if (t < 19.0) beat = 6;
  else beat = 7;

  if (beat !== lastDemoBeat) {
    lastDemoBeat = beat;
    if (beat === 0) {
      setViewPass(0, true);
      setSplit(false, true);
      setPaint(0, true);
      setWheel(0, true);
      setAero(0, true);
      setLightPreset(0, true);
      setSpecs(false, true);
      setExplode(0);
      setXray(0);
    } else if (beat === 1) {
      state.splitPass = 1;
      splitLeftLabel.textContent = 'Normal map';
      setSplit(true, true);
    } else if (beat === 2) {
      setSplit(false, true);
      setSpecs(true, true);
    } else if (beat === 3) {
      setSpecs(false, true);
      setPaint(1, false);
      setWheel(2, true);
    } else if (beat === 4) {
      setAero(1, false);
    } else if (beat === 5) {
      setPaint(2, false);
      setWheel(1, true);
    } else if (beat === 6) {
      setPaint(1, false);
      setWheel(2, true);
      setLightPreset(1, false);
    } else if (beat === 7) {
      setLightPreset(2, false);
    }
  }

  // Continuous choreography per beat
  if (beat === 0) {
    state.tiltTargetX = Math.sin(t * 0.9) * 0.35;
    state.tiltTargetY = Math.cos(t * 0.7) * 0.16;
  } else if (beat === 1) {
    // Sweep Split comparison left -> right -> left
    const p = (t - 3.4) / 3.2;
    const sx = p < 0.55 ? 0.10 + smooth(0, 0.55, p) * 0.78 : 0.88 - smooth(0.55, 1.0, p) * 0.78;
    if (p > 0.52 && state.splitPass !== 2) {
      state.splitPass = 2;
      splitLeftLabel.textContent = 'Depth map';
    }
    state.splitTargetX = sx;
    state.tiltTargetX = (sx - 0.5) * 0.35;
    state.tiltTargetY = 0;
  } else if (beat === 2) {
    // Exploded View smooth separation & gentle 3D tilt
    const p = (t - 6.6) / 4.0;
    const ex = p < 0.72 ? smooth(0, 0.42, p) * 0.92 : (1 - smooth(0.72, 1.0, p)) * 0.92;
    setExplode(ex);
    state.tiltTargetX = Math.sin(p * Math.PI) * 0.58;
    state.tiltTargetY = Math.sin(p * Math.PI) * -0.24;
  } else if (beat >= 3 && beat <= 5) {
    setExplode(0);
    state.tiltTargetX = Math.sin(t * 1.1) * 0.25;
    state.tiltTargetY = -0.05;
  } else if (beat === 6) {
    // W16 Mechanical Cutaway sweep under Tokyo Neon relighting
    const p = (t - 15.3) / 3.7;
    const xr = p < 0.78 ? smooth(0, 0.45, p) : 1 - smooth(0.78, 1.0, p);
    setXray(xr);
    state.tiltTargetX = Math.sin(p * Math.PI) * -0.32;
    state.tiltTargetY = 0.08;
  } else {
    // Dark Tunnel torchlight sweep finale
    setXray(0);
    const p = (t - 19.0) / 3.0;
    state.lightTargetX = 0.14 + smooth(0, 1, p) * 0.72;
    state.lightTargetY = 0.44 - Math.sin(p * Math.PI) * 0.16;
    state.tiltTargetX = (p - 0.5) * 0.38;
    state.tiltTargetY = 0;
  }
}

// Expose test hook for automated inspection / recording scripts
window.__CHIRON_STUDIO__ = {
  state,
  setPaint,
  setWheel,
  setAero,
  setLightPreset,
  setViewPass,
  setSplit,
  setExplode,
  setXray,
  setLens,
  setSpecs,
  setAspect,
  toggleDemo,
};

async function boot() {
  buildCalloutSvg();
  const renderer = new ChironWebGL(canvas);

  await renderer.loadAssets((progress) => {
    loaderFill.style.width = `${Math.round(progress * 100)}%`;
  });

  loader.classList.add('is-hidden');

  let prevMs = performance.now();
  function frame(nowMs) {
    const dt = Math.min(0.05, (nowMs - prevMs) / 1000);
    prevMs = nowMs;
    const k = 1 - Math.exp(-dt * 11);
    const kFast = 1 - Math.exp(-dt * 15);

    if (state.demoPlaying) {
      updateAutoDemo(nowMs / 1000);
    }

    state.paintMix = Math.min(1, state.paintMix + dt * 4.8);
    state.wheelActive += (state.wheelActiveTarget - state.wheelActive) * kFast;
    state.aeroMix += (state.aeroTarget - state.aeroMix) * k;
    state.xrayAmount += (state.xrayTarget - state.xrayAmount) * k;
    state.explode += (state.explodeTarget - state.explode) * k;
    state.lightX += (state.lightTargetX - state.lightX) * k;
    state.lightY += (state.lightTargetY - state.lightY) * k;
    state.lensX += (state.lensTargetX - state.lensX) * kFast;
    state.lensY += (state.lensTargetY - state.lensY) * kFast;
    state.tiltX += (state.tiltTargetX - state.tiltX) * k;
    state.tiltY += (state.tiltTargetY - state.tiltY) * k;
    state.splitX += (state.splitTargetX - state.splitX) * kFast;

    if (state.splitActive && !isDraggingSplit) {
      splitDivider.style.left = `${state.splitX * 100}%`;
    }

    renderer.render(state, nowMs / 1000);
    updateCallouts();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

boot().catch((err) => {
  console.error(err);
  loader.innerHTML = `<div style="color:#f87171;font-size:14px">Failed to initialize WebGL2 studio: ${err.message}</div>`;
});
