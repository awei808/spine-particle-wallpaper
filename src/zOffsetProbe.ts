/**
 * zOffset 探针引擎入口（2026-12-25）
 *
 * 独立的 webpack 入口（`webpack.zoffset-probe.js`），**不参与正常 `npm run build`**。
 * 不修改正式引擎代码；运行时观察到 `Scene.renderer` 后包装 `renderer.render`：
 *   1. 用新引擎（`SkeletonMesh.zOffset = 0`，全槽位共面）渲染到离屏 RT；
 *   2. 临时把同场景所有 `SkeletonMesh.zOffset` 切回旧默认 `0.1`（每附件递增 z），
 *      重建几何后渲染到第二张 RT；
 *   3. 用全屏着色器合成：默认显示新引擎画面，并把旧/新像素差以**洋红色**叠加；
 *      可切换底色旧/新、仅差异、原图对比。
 *
 * 差异口径：在两份同姿势、同相机、同贴图的渲染中逐像素比较 `max(|ΔR|,|ΔG|,|ΔB|)`。
 * 只会动 zOffset / 重建同一个骨架的顶点缓冲；不推进动画时间，也不触碰非骨架图层。
 */
import * as THREE from 'three';
import './index';
import * as Scene from './initScene';

const OLD_Z_OFFSET = 0.1;
const NEW_Z_OFFSET = 0;

type SpineMeshLike = THREE.Object3D & {
  zOffset: number;
  skeleton?: unknown;
  state?: unknown;
  updateGeometry?: () => void;
  update?: (delta: number) => void;
};

type ProbeState = {
  mode: number;
  threshold: number;
  frames: number;
  spineMeshes: number;
  width: number;
  height: number;
};

const MODES = [
  '新引擎 + 洋红差异',
  '旧引擎 + 洋红差异',
  '仅差异（黑底洋红）',
  '新引擎原图',
  '旧引擎原图',
] as const;

const state: ProbeState = {
  mode: 0,
  threshold: 8,
  frames: 0,
  spineMeshes: 0,
  width: 0,
  height: 0,
};

let renderer: THREE.WebGLRenderer | null = null;
let rtNew: THREE.WebGLRenderTarget | null = null;
let rtOld: THREE.WebGLRenderTarget | null = null;
let composeScene: THREE.Scene | null = null;
let composeCamera: THREE.OrthographicCamera | null = null;
let composeMaterial: THREE.ShaderMaterial | null = null;
let hudRoot: HTMLElement | null = null;
let hudModeButtons: HTMLButtonElement[] = [];
let hudModeText: HTMLElement | null = null;
let hudStats: HTMLElement | null = null;
let hudThreshold: HTMLInputElement | null = null;
let hudThresholdVal: HTMLElement | null = null;
let installed = false;
const tmpSize = new THREE.Vector2();

const FRAGMENT = `
precision highp float;
uniform sampler2D tNew;
uniform sampler2D tOld;
uniform float uMode;
uniform float uThreshold;
varying vec2 vUv;
void main() {
  vec3 cNew = texture2D(tNew, vUv).rgb;
  vec3 cOld = texture2D(tOld, vUv).rgb;
  float d = max(max(abs(cNew.r - cOld.r), abs(cNew.g - cOld.g)), abs(cNew.b - cOld.b));
  float lo = uThreshold * 0.5;
  float hiEdge = max(uThreshold * 1.5, lo + 0.002);
  float m = smoothstep(lo, hiEdge, d);
  vec3 magenta = vec3(1.0, 0.0, 1.0);
  if (uMode < 0.5) {
    gl_FragColor = vec4(mix(cNew, magenta, m), 1.0);
  } else if (uMode < 1.5) {
    gl_FragColor = vec4(mix(cOld, magenta, m), 1.0);
  } else if (uMode < 2.5) {
    gl_FragColor = vec4(magenta * m, 1.0);
  } else if (uMode < 3.5) {
    gl_FragColor = vec4(cNew, 1.0);
  } else {
    gl_FragColor = vec4(cOld, 1.0);
  }
}
`;

const VERTEX = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const rebuild = (m: SpineMeshLike): void => {
  if (typeof m.updateGeometry === 'function') {
    m.updateGeometry();
  } else if (typeof m.update === 'function') {
    m.update(0);
  }
};

const ensureTargets = (): void => {
  if (!renderer) return;
  if (!rtNew || !rtOld) {
    const opts: THREE.WebGLRenderTargetOptions = {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: true,
      stencilBuffer: false,
    };
    rtNew = new THREE.WebGLRenderTarget(1, 1, opts);
    rtOld = new THREE.WebGLRenderTarget(1, 1, opts);
  }
  const size = renderer.getDrawingBufferSize(tmpSize);
  const w = Math.max(1, Math.floor(size.x));
  const h = Math.max(1, Math.floor(size.y));
  if (rtNew.width !== w || rtNew.height !== h) {
    rtNew.setSize(w, h);
    rtOld.setSize(w, h);
  }
  state.width = w;
  state.height = h;
};

const ensureCompose = (): void => {
  if (composeScene || !rtNew || !rtOld) return;
  composeMaterial = new THREE.ShaderMaterial({
    uniforms: {
      tNew: { value: rtNew.texture },
      tOld: { value: rtOld.texture },
      uMode: { value: state.mode },
      uThreshold: { value: state.threshold / 255 },
    },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    depthTest: false,
    depthWrite: false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), composeMaterial);
  quad.frustumCulled = false;
  composeScene = new THREE.Scene();
  composeScene.add(quad);
  composeCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
};

const updateHud = (): void => {
  if (hudModeText) {
    hudModeText.textContent = `当前：${MODES[state.mode]}`;
  }
  hudModeButtons.forEach((b, i) => {
    const active = i === state.mode;
    b.style.background = active ? '#d21fbf' : '#273543';
    b.style.borderColor = active ? '#ff7df3' : '#3d4b5e';
    b.style.color = active ? '#ffffff' : '#dbe5f2';
  });
  if (hudThresholdVal) {
    hudThresholdVal.textContent = String(state.threshold);
  }
  if (hudStats) {
    hudStats.textContent = `${state.width}×${state.height} · 骨架 ${state.spineMeshes} · 第 ${state.frames} 帧`;
  }
};

const setMode = (mode: number): void => {
  state.mode = ((mode % MODES.length) + MODES.length) % MODES.length;
  if (composeMaterial) composeMaterial.uniforms.uMode.value = state.mode;
  updateHud();
};

const setThreshold = (value: number): void => {
  state.threshold = Math.max(1, Math.min(64, Math.round(value)));
  if (composeMaterial) {
    composeMaterial.uniforms.uThreshold.value = state.threshold / 255;
  }
  if (hudThreshold) hudThreshold.value = String(state.threshold);
  updateHud();
};

const stopPageEvents = (el: HTMLElement): void => {
  const events = [
    'mousedown',
    'mouseup',
    'mousemove',
    'pointerdown',
    'pointerup',
    'pointermove',
    'click',
    'dblclick',
    'wheel',
    'contextmenu',
    'input',
  ];
  events.forEach((ev) => el.addEventListener(ev, (e) => e.stopPropagation(), false));
};

const buildHud = (): void => {
  if (hudRoot) return;
  const root = document.createElement('div');
  root.id = '__zoffset_probe_hud';
  root.style.cssText =
    'position:fixed;left:12px;top:12px;z-index:2147483647;' +
    'background:rgba(10,14,20,.88);color:#e8eef7;border:1px solid #3b4a5f;' +
    'border-radius:8px;padding:10px 12px;max-width:520px;' +
    'font:12px/1.55 Consolas,"Microsoft YaHei",system-ui,sans-serif;' +
    'box-shadow:0 6px 24px rgba(0,0,0,.45);user-select:none;';
  const title = document.createElement('div');
  title.textContent = 'zOffset 探针引擎 · 洋红 = 修改前后差异';
  title.style.cssText = 'font-weight:700;font-size:13px;margin-bottom:2px;color:#fff;';
  const sub = document.createElement('div');
  sub.textContent = '旧 zOffset=0.1（每附件递增 z） → 新 zOffset=0（同骨架插槽共面）';
  sub.style.cssText = 'color:#9fb0c6;font-size:11px;margin-bottom:6px;';
  root.appendChild(title);
  root.appendChild(sub);

  const row = document.createElement('div');
  row.style.cssText = 'display:flex;gap:5px;flex-wrap:wrap;margin:5px 0;';
  const labels = ['新+差异', '旧+差异', '仅差异', '新原图', '旧原图'];
  labels.forEach((label, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.style.cssText =
      'font:12px/1.2 "Microsoft YaHei",sans-serif;padding:4px 7px;border-radius:5px;' +
      'border:1px solid #3d4b5e;cursor:pointer;';
    b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      setMode(i);
    });
    row.appendChild(b);
    hudModeButtons.push(b);
  });
  root.appendChild(row);

  hudModeText = document.createElement('div');
  hudModeText.style.cssText = 'color:#ff9cf7;margin:2px 0;';
  root.appendChild(hudModeText);

  const thrRow = document.createElement('div');
  thrRow.style.cssText = 'display:flex;align-items:center;gap:6px;margin-top:4px;';
  const thrLabel = document.createElement('span');
  thrLabel.textContent = '洋红阈值';
  thrRow.appendChild(thrLabel);
  const input = document.createElement('input');
  input.type = 'range';
  input.min = '1';
  input.max = '64';
  input.value = String(state.threshold);
  input.style.cssText = 'width:150px;accent-color:#e83ee0;';
  input.addEventListener('input', (ev) => {
    ev.stopPropagation();
    setThreshold(Number(input.value));
  });
  thrRow.appendChild(input);
  hudThreshold = input;
  hudThresholdVal = document.createElement('span');
  hudThresholdVal.textContent = String(state.threshold);
  thrRow.appendChild(hudThresholdVal);
  const unit = document.createElement('span');
  unit.textContent = '/255';
  unit.style.color = '#8b9bb0';
  thrRow.appendChild(unit);
  root.appendChild(thrRow);

  const hint = document.createElement('div');
  hint.innerHTML =
    '洋红越亮 = 同姿势下旧/新像素差异越大；阈值越低越敏感。<br>' +
    '快捷键：<code>M</code> 或空格循环模式，<code>[</code> / <code>]</code> 调阈值。<br>' +
    '只临时切换全场景骨架的 zOffset 重画，不推进时间、不改非骨架图层。';
  hint.style.cssText = 'color:#8b9bb0;font-size:11px;margin-top:6px;';
  root.appendChild(hint);

  hudStats = document.createElement('div');
  hudStats.style.cssText = 'color:#6f8198;font-size:11px;margin-top:4px;';
  root.appendChild(hudStats);

  stopPageEvents(root);
  document.body.appendChild(root);
  hudRoot = root;
  updateHud();

  window.addEventListener('keydown', (ev) => {
    if (ev.target instanceof HTMLInputElement) return;
    if (ev.key === 'm' || ev.key === 'M' || ev.key === ' ') {
      ev.preventDefault();
      setMode(state.mode + 1);
    } else if (ev.key === '[' || ev.key === ']') {
      ev.preventDefault();
      setThreshold(state.threshold + (ev.key === ']' ? 1 : -1));
    }
  });
};

const install = (r: THREE.WebGLRenderer): void => {
  if (installed) return;
  installed = true;
  renderer = r;
  const originalRender = r.render.bind(r);

  ensureTargets();
  ensureCompose();
  buildHud();

  const wrapped = (scene: THREE.Object3D, camera: THREE.Camera): void => {
    // 原图新引擎模式：直接走原渲染（单遍，顺畅查看看修改后的实际壁纸）。
    if (state.mode === 3) {
      originalRender(scene, camera);
      state.frames++;
      return;
    }
    if (!rtNew || !rtOld || !composeScene || !composeCamera || !composeMaterial) {
      originalRender(scene, camera);
      return;
    }
    ensureTargets();

    const meshes: SpineMeshLike[] = [];
    scene.traverse((o) => {
      const m = o as unknown as SpineMeshLike;
      if (
        m &&
        typeof m.zOffset === 'number' &&
        m.skeleton != null &&
        m.state != null &&
        typeof m.update === 'function'
      ) {
        meshes.push(m);
      }
    });
    state.spineMeshes = meshes.length;

    // ① 新引擎（zOffset = 0）
    for (const m of meshes) {
      if (m.zOffset !== NEW_Z_OFFSET) {
        m.zOffset = NEW_Z_OFFSET;
        rebuild(m);
      }
    }
    r.setRenderTarget(rtNew);
    originalRender(scene, camera);

    // ② 旧引擎（zOffset = 0.1；仅重建同一姿势/同一相机的几何）
    for (const m of meshes) {
      m.zOffset = OLD_Z_OFFSET;
      rebuild(m);
    }
    r.setRenderTarget(rtOld);
    originalRender(scene, camera);

    // ③ 恢复新引擎几何，避免下一次 update 前状态残留
    for (const m of meshes) {
      m.zOffset = NEW_Z_OFFSET;
      rebuild(m);
    }

    // ④ 全屏合成（新/旧 + 洋红差异）
    r.setRenderTarget(null);
    ensureCompose();
    composeMaterial.uniforms.uMode.value = state.mode;
    composeMaterial.uniforms.uThreshold.value = state.threshold / 255;
    originalRender(composeScene, composeCamera);
    state.frames++;
  };

  (r as unknown as { render: (s: THREE.Object3D, c: THREE.Camera) => void }).render =
    wrapped;
};

const tryInstall = (): boolean => {
  if (installed) return true;
  const r = Scene.renderer;
  if (!r || !Scene.scene || !Scene.camera) return false;
  install(r);
  return true;
};

const api = {
  state,
  setMode,
  setThreshold,
  modes: MODES,
};

declare global {
  interface Window {
    __ZOFFSET_PROBE__?: typeof api;
  }
}
window.__ZOFFSET_PROBE__ = api;

const poll = window.setInterval(() => {
  if (tryInstall()) {
    window.clearInterval(poll);
  }
}, 25);
// 立刻尝试一次（脚本在 bundle 末尾执行时 renderer 可能已经就绪）
if (!tryInstall()) {
  // 等 load 后再试兜底
  window.addEventListener('load', () => {
    tryInstall();
  });
} else {
  window.clearInterval(poll);
}
