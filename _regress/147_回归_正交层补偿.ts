/**
 * 147 · 回归：正交投影 2D 层基准平面补偿（TODO §1.8 #1，2026-12-27，P1-1）
 *
 * 背景：管线把每层的世界坐标/尺寸按各自的 `s(z)` 烘焙进 config。正交相机共用常数
 * `s = s(base.z)`、没有近大远小 ⇒ 近层会真的缩小 `|z|/|base.z|` 并偏移。渲染层统一用
 * `k(z) = |base.z|/|z|`：尺寸 ×k；位置**绕相机轴锚定** `p' = cam + (p-cam)×k`
 * （x 以 camX、y 以 camY 为锚；camY 随 resize 变化时经锚点监听重算）。
 *
 * 覆盖：
 *   A. 纯函数 `orthoLayerCompensation` / `anchorCompensatePosition`：透视恒 1；S9 深度 k；
 *      z=0/非有限守卫；锚点式与旧 p×k 的残差 = cameraX×(k-1)；
 *   B. 透视逐位不变（改动前基线常量）：texture / slice / video / spine / particle；
 *   C. 正交解析式露黑：补偿后四边 0（补偿前四边露黑）；cameraX/camY≠0 时与透视逐边一致；
 *      `computeVisibleRectAtZ` 正交任意 z 同一矩形（与补偿后层同坐标平面）；
 *   D. 各层类型在正交下的 mesh 变换：位置锚点、尺寸 ×k、粒子不二次缩放；
 *      texture clipRect / slice / motion、particle clip/fade、spine 骨架缩放；
 *      sub-emitter 位置不二次变换；
 *   E. 对照透视基线的 NDC 等价（四类层 × 16:9/21:9/4:3，cameraX/camY≠0、resize）、
 *      自由取景 viewOffset、热区设计坐标投影、voiceBubble 锚点、S9 数值误差复核；
 *   F. pointerTrail 正交近裁剪面（-near < planeZ < 0）一次性告警且不发粒子。
 *
 * 纯函数 + DOM 桩，无浏览器。用法（仓库根目录）：
 *   npx ts-node --transpile-only _regress/147_回归_正交层补偿.ts
 */
import { installDom } from './100_dom_stub';
installDom();

import * as path from 'path';
import * as THREE from 'three';
import * as threejsSpine from 'threejs-spine-3.8-runtime-es6';
import {
  applyCameraFit,
  computeFitBase,
  computeFitView,
  computeLeak,
  computeVisibleRectAtZ,
  layerCompensation,
  orthoLayerCompensation,
  type FitViewMetrics,
} from '../src/initScene';
import {
  ORTHO_LAYER_COMPENSATION_FALLBACK,
  anchorCompensatePosition,
  projectFramePointToViewport,
  resolveProjection,
} from '../src/frameGeometry';
import { designPointToViewport, normalizeZones } from '../src/touchZones';
import { resolveAnchor } from '../src/voiceBubble';
import { bindParticleScene } from '../packages/spine-particle-runtime/src/sceneBridge';

const ROOT = path.resolve(__dirname, '..');
const NodeModule: any = require('module');
const origResolve: any = NodeModule._resolveFilename;
NodeModule._resolveFilename = function (
  request: any,
  parent: any,
  isMain: any,
  options: any
) {
  if (typeof request === 'string' && request.startsWith('@src/')) {
    request = path.join(ROOT, 'src', request.slice('@src/'.length));
  }
  return origResolve.call(this, request, parent, isMain, options);
};

/* eslint-disable @typescript-eslint/no-var-requires */
const Scene: any = require(path.join(ROOT, 'src', 'initScene'));
const { TextureAnimator } = require(path.join(
  ROOT,
  'src',
  'animator',
  'TextureAnimator'
));
const { VideoAnimator } = require(path.join(
  ROOT,
  'src',
  'animator',
  'VideoAnimator'
));
const { SpineAnimator, cursorWorldOnPlane } = require(path.join(
  ROOT,
  'src',
  'animator',
  'SpineAnimator'
));
const { ParticleAnimator } = require(path.join(
  ROOT,
  'packages',
  'spine-particle-runtime',
  'src',
  'ParticleAnimator'
));
const { PointerTrail } = require(path.join(ROOT, 'src', 'pointerTrail'));

let pass = 0;
let fail = 0;
const check = (ok: boolean, label: string, detail = ''): void => {
  if (ok) pass++;
  else fail++;
  console.log(
    '  [' +
      (ok ? ' OK ' : 'FAIL') +
      '] ' +
      label +
      (detail ? '  ' + detail : '')
  );
};
const near = (a: number, b: number, eps = 1e-6): boolean =>
  Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
const arrNear = (a: number[], b: number[], eps = 1e-5): boolean =>
  a.length === b.length && a.every((v, i) => near(v, b[i], eps));

const W = 1700;
const H = 750;
const FOV = 59.255924;
const CAMX = -33.96;
const AD = W / H;
const tanHalfDesign = Math.tan((FOV * Math.PI) / 360);
const sBase = (2 * 1520 * tanHalfDesign) / H; // 2.305231054495581
const sAt = (z: number): number => (2 * Math.abs(z) * tanHalfDesign) / H;

const scene = new THREE.Scene();
const setScene = (): void => {
  scene.clear();
  Scene.scene = scene;
};
const setProjection = (
  mode: 'perspective' | 'orthographic',
  baseZ: number | null
): void => {
  Scene.projectionMode = mode;
  Scene.orthoBaseZ = baseZ;
  Scene.orthoUnitScale = mode === 'orthographic' ? sBase : null;
};
/** 设置测试用相机锚点（getCameraAnchor() 读 Scene.camera.position） */
const setAnchorCamera = (
  camX: number,
  camY: number
): THREE.OrthographicCamera => {
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 5000);
  cam.position.set(camX, camY, 0);
  cam.updateMatrixWorld();
  Scene.camera = cam;
  return cam;
};

/* ── 网格读数助手 ─────────────────────────────────────────────────────── */
type MeshPose = {
  pos: [number, number, number];
  scale: [number, number, number];
  rotZ: number;
  min: [number, number, number];
  max: [number, number, number];
};
const poseOf = (m: any): MeshPose => {
  m.geometry.computeBoundingBox();
  const b = m.geometry.boundingBox as THREE.Box3;
  return {
    pos: [m.position.x, m.position.y, m.position.z],
    scale: [m.scale.x, m.scale.y, m.scale.z],
    rotZ: m.rotation.z,
    min: [b.min.x, b.min.y, b.min.z],
    max: [b.max.x, b.max.y, b.max.z],
  };
};
const geomSpan = (m: any): { x: number; y: number } => {
  m.geometry.computeBoundingBox();
  const b = m.geometry.boundingBox as THREE.Box3;
  return { x: b.max.x - b.min.x, y: b.max.y - b.min.y };
};
const clipUniformsOf = (mat: any): any => {
  const shader: any = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <begin_vertex>',
    fragmentShader: '#include <common>\n#include <clipping_planes_fragment>',
  };
  mat.onBeforeCompile(shader);
  return shader.uniforms;
};

/* ── 夹具 ─────────────────────────────────────────────────────────────── */
const TEX_CFG: any = {
  type: 'texture',
  textureFileName: 't.png',
  position: { x: 123.45, y: -67.89, z: -1400 },
  width: 300,
  height: 180,
  scale: 0.75,
  rotation: 12,
  motion: { dx: 40, dy: -25, duration: 2, style: 1 },
  clipRect: { cx: 50, cy: 60, halfW: 100, halfH: 80, rotation: 5 },
};
const SLICE_CFG: any = {
  type: 'texture',
  position: { x: -10, y: 20, z: -1200 },
  width: 200,
  height: 100,
  scale: 1.25,
  slice: {
    left: 10,
    right: 20,
    bottom: 5,
    top: 15,
    uLeft: 0.1,
    uRight: 0.9,
    vBottom: 0.1,
    vTop: 0.8,
  },
};
const VIDEO_CFG: any = {
  type: 'video',
  videoFileName: 'v.mp4',
  position: { x: 50, y: -30, z: -1300 },
  width: 640,
  height: 360,
  scale: 0.5,
};
const SKEL_JSON = {
  skeleton: { spine: '3.8.99', width: 100, height: 100 },
  bones: [
    { name: 'root' },
    { name: 'body', parent: 'root', x: 100, y: -40, length: 10 },
  ],
  slots: [],
  skins: [],
  animations: { idle: { bones: { body: {} } } },
};
const SPINE_CFG: any = {
  type: 'spine',
  jsonFileName: 'a.json',
  atlasFileName: 'a.atlas',
  animationName: 'idle',
  scale: 0.864346,
  position: { x: -1323.2183, y: -846.3895, z: -1000 },
  flipX: true,
};
const spineAssetManager = (): any => ({
  get(name: string) {
    return name.endsWith('.json') ? SKEL_JSON : {};
  },
});

const K = (a: number): any => ({ mode: 0, a, b: a });
const makeParticleCfg = (over: any = {}): any =>
  Object.assign(
    {
      type: 'particle',
      name: 't147',
      textureFileName: 't.png',
      maskFileName: null,
      blend: 'normal',
      alphe: 1,
      startColor: [1, 1, 1, 1],
      unitScale: 2.205894,
      localScale: 1,
      sizeScale: 1,
      startDelay: 0,
      nodeRotZ: 0,
      emitDir: [0, 1],
      cycleSec: 1,
      maxNumParticles: 16,
      prewarm: false,
      looping: false,
      autoplay: true,
      startLifetime: K(10),
      startSpeed: K(0),
      startSize: K(20),
      startSizeY: K(20),
      startSizeZ: K(1),
      size3D: false,
      startRotation: K(0),
      rotationEnabled: false,
      rotationCurve: K(0),
      velocity: { enabled: false, x: K(0), y: K(0), speedModifier: 1 },
      sizeModule: { enabled: false, curve: K(1) },
      colorModule: {
        enabled: false,
        alphaKeys: [],
        alphaSource: 'constant',
      },
      uv: {
        enabled: false,
        tilesX: 1,
        tilesY: 1,
        cycles: 1,
        animationType: 0,
        frameOverTime: null,
        driftX: 0,
        driftY: 0,
        wrap: 'clamp',
      },
      customData: { enabled: false, offon: 0, curve: K(0) },
      emission: {
        rateOverTime: K(0),
        bursts: [{ time: 0, count: K(1) }],
      },
      shape: { enabled: false },
      clamp: { enabled: false, dampen: 0, magnitude: K(1) },
      noise: {
        enabled: false,
        strength: 0,
        frequency: 0,
        damping: true,
        quality: 2,
        positionAmount: 0,
        gain: 0,
      },
      scale: 1,
      position: { x: -76.62, y: 411.64, z: -1454.5 },
      groupRotation: null,
    },
    over
  );

// 视频层需要 document.createElement('video')；DOM 桩没有 video 专属字段，临时补一个
const origCreateElement = (globalThis as any).document.createElement;
const withVideoStub = <T>(fn: () => T): T => {
  (globalThis as any).document.createElement = (tag: string) => {
    if (tag === 'video') {
      return {
        src: '',
        width: 640,
        height: 360,
        muted: true,
        loop: true,
        style: {},
        play: () => Promise.resolve(),
      };
    }
    return origCreateElement(tag);
  };
  try {
    return fn();
  } finally {
    (globalThis as any).document.createElement = origCreateElement;
  }
};

/* ══════════════════════════════════════════════════════════════
 * A. 纯函数：k(z) = |base.z| / |z|
 * ══════════════════════════════════════════════════════════════ */
console.log('\n── A. orthoLayerCompensation 纯函数 ──');
{
  check(
    resolveProjection({}) === 'perspective' &&
      resolveProjection({ projection: 'orthographic' }) === 'orthographic',
    'A1 投影解析：缺省 perspective / 显式 orthographic'
  );
  const pOk = [-1520, -1455, -1000, -100, -1, 0, NaN, Infinity].every(
    (z) => orthoLayerCompensation(z, -1520, 'perspective') === 1
  );
  check(pOk, 'A2 透视下任意 z / baseZ：k ≡ 1（逐位不变）');

  const ks = [
    [-1520, 1],
    [-1000, 1.52],
    [-1455, 1520 / 1455],
    [-1454, 1520 / 1454],
    [-1400, 1520 / 1400],
  ] as const;
  const kOk = ks.every(([z, want]) =>
    near(orthoLayerCompensation(z, -1520, 'orthographic'), want, 1e-12)
  );
  check(
    kOk &&
      near(orthoLayerCompensation(-1000, -1520, 'orthographic'), 1.52, 1e-12) &&
      near(
        orthoLayerCompensation(-1455, -1520, 'orthographic'),
        1.0446735395189003,
        1e-12
      ) &&
      near(
        orthoLayerCompensation(-1454, -1520, 'orthographic'),
        1.0453920220082531,
        1e-12
      ) &&
      near(
        orthoLayerCompensation(-1400, -1520, 'orthographic'),
        1.0857142857142856,
        1e-12
      ),
    'A3 S9 深度 k 值：base -1520 ⇒ -1000=1.52 / -1455 / -1454 / -1400 / 基准=1',
    ks
      .map(([z]) => z + ':' + orthoLayerCompensation(z, -1520, 'orthographic'))
      .join(' ')
  );

  const guardCases: Array<[number, number]> = [
    [0, -1520],
    [-0, -1520],
    [NaN, -1520],
    [Infinity, -1520],
    [-Infinity, -1520],
    [-1000, 0],
    [-1000, NaN],
    [-1000, Infinity],
  ];
  check(
    guardCases.every(
      ([z, b]) =>
        orthoLayerCompensation(z, b, 'orthographic') ===
        ORTHO_LAYER_COMPENSATION_FALLBACK
    ) && ORTHO_LAYER_COMPENSATION_FALLBACK === 1,
    'A4 守卫：z=0 / 非有限或 baseZ 无效 ⇒ k=1（不产生 Infinity/NaN）'
  );

  const k152 = orthoLayerCompensation(-1000, -1520, 'orthographic');
  const a0 = anchorCompensatePosition(1000, 200, CAMX, 80, k152);
  const p0 = anchorCompensatePosition(123.45, -67.89, CAMX, 80, 1);
  const naive = { x: 1000 * k152, y: 200 * k152 };
  check(
    p0.x === 123.45 &&
      p0.y === -67.89 &&
      near(a0.x, CAMX + (1000 - CAMX) * k152, 1e-12) &&
      near(a0.y, 80 + (200 - 80) * k152, 1e-12) &&
      near(naive.x - a0.x, CAMX * (k152 - 1), 1e-9),
    "A5 锚点式补偿 p'=cam+(p-cam)k：k=1 逐位不变；S9 主角原点半径残余 = cameraX×(k-1)",
    `anchor=(${a0.x},${a0.y}) naive=(${naive.x},${naive.y})`
  );
}

/* ══════════════════════════════════════════════════════════════
 * B. 透视逐位不变（改动前基线常量 2026-12-27 实跑）
 * ══════════════════════════════════════════════════════════════ */
console.log('\n── B. 透视基线（k≡1，mesh 变换与改动前逐值相同） ──');
{
  setProjection('perspective', null);
  Scene.camera = null;
  check(
    layerCompensation(-1400) === 1 &&
      layerCompensation(0) === 1 &&
      layerCompensation(NaN) === 1,
    'B1 透视模块状态：layerCompensation 恒 1'
  );

  setScene();
  const tex = new TextureAnimator(TEX_CFG, new THREE.Texture());
  const tm = tex.textureMesh;
  const p0 = poseOf(tm);
  check(
    arrNear(p0.pos, [123.45, -67.89, -1400], 1e-9) &&
      arrNear(p0.scale, [1, 1, 1], 1e-12) &&
      near(p0.rotZ, 0.20943951023931953, 1e-15) &&
      arrNear(p0.min, [-112.5, -67.5, 0], 1e-9) &&
      arrNear(p0.max, [112.5, 67.5, 0], 1e-9),
    'B2 透视 TextureAnimator 初始变换/几何 = 改动前基线',
    JSON.stringify(p0)
  );
  tex.update(0.5);
  const p1 = poseOf(tm);
  check(
    arrNear(p1.pos, [133.45, -74.14, -1400], 1e-9),
    'B3 透视 TweenPosition 0.5s 位置 = 改动前基线',
    JSON.stringify(p1.pos)
  );
  const clipP = clipUniformsOf(tm.material);
  check(
    near(clipP.uClipCenter.value.x, 50, 1e-12) &&
      near(clipP.uClipCenter.value.y, 60, 1e-12) &&
      near(clipP.uClipHalf.value.x, 100, 1e-12) &&
      near(clipP.uClipHalf.value.y, 80, 1e-12),
    'B4 透视 clipRect 遮罩中心/半宽 = 改动前基线'
  );

  const slic = new TextureAnimator(SLICE_CFG, new THREE.Texture());
  const sp = poseOf(slic.textureMesh);
  check(
    arrNear(sp.pos, [-10, 20, -1200], 1e-12) &&
      arrNear(sp.min, [-125, -62.5, 0], 1e-9) &&
      arrNear(sp.max, [125, 62.5, 0], 1e-9),
    'B5 透视九宫格几何 = 改动前基线',
    JSON.stringify(sp)
  );

  setScene();
  withVideoStub(() => new VideoAnimator(VIDEO_CFG));
  const vm = scene.children[0];
  const vp = poseOf(vm);
  check(
    arrNear(vp.pos, [50, -30, -1300], 1e-12) &&
      arrNear(vp.min, [-160, -90, 0], 1e-9) &&
      arrNear(vp.max, [160, 90, 0], 1e-9),
    'B6 透视 VideoAnimator 变换/几何 = 改动前基线',
    JSON.stringify(vp)
  );

  setScene();
  const spine = new SpineAnimator(SPINE_CFG, spineAssetManager(), undefined);
  const sm = spine.mesh;
  const sBones = spine.getSkeletonData().bones;
  const bodyBone = sBones.find((b: any) => b.name === 'body');
  check(
    arrNear(
      [sm.position.x, sm.position.y, sm.position.z],
      [-1323.2183, -846.3895, -1000],
      1e-9
    ) &&
      arrNear([sm.scale.x, sm.scale.y, sm.scale.z], [-1, 1, 1], 1e-12) &&
      near(bodyBone.x, 86.43459999999999, 1e-9) &&
      near(bodyBone.y, -34.57384, 1e-9),
    'B7 透视 SpineAnimator（含 flipX / 骨架 scale）= 改动前基线',
    JSON.stringify({ bodyX: bodyBone.x, bodyY: bodyBone.y })
  );
  spine.dispose();

  bindParticleScene(null);
  const part = new ParticleAnimator(makeParticleCfg(), new THREE.Texture());
  const pp = poseOf(part.getMesh());
  check(
    arrNear(pp.pos, [-76.62, 411.64, -1454.5], 1e-9) &&
      arrNear(pp.scale, [1, 1, 1], 1e-12),
    'B8 透视 ParticleAnimator mesh 位置/scale = 改动前基线',
    JSON.stringify(pp.pos)
  );
}

/* ══════════════════════════════════════════════════════════════
 * C. 解析式露黑与可见矩形
 * ══════════════════════════════════════════════════════════════ */
console.log('\n── C. 正交解析式露黑 / 可见矩形 ──');
{
  const nearZ = -1000;
  const sNear = sAt(nearZ);
  const base = computeFitBase(
    [
      {
        type: 'texture',
        position: { x: 0, y: 0, z: -1520 },
        width: 10,
        height: 10,
        scale: 1,
      },
      {
        type: 'texture',
        position: { x: 0, y: 0, z: nearZ },
        width: W * sNear,
        height: H * sNear,
        scale: 1,
      },
    ] as any,
    H,
    FOV
  );
  const view = computeFitView(base, {
    fitAspect: 'width',
    fovDesign: FOV,
    tanHalfDesign,
    aspectD: AD,
    vw: W,
    vh: H,
    designW: W,
    designH: H,
    cameraX: 0,
    projection: 'orthographic',
  });
  const target = { l: -1, r: 1, b: -1, t: 1 };
  const leakNew = computeLeak(base.cov, view, W, H, target);
  // 模拟补偿前（k=1）：把 baseZ 置 0 ⇒ orthoLayerCompensation 守卫回退 1
  const leakOld = computeLeak(base.cov, { ...view, baseZ: 0 }, W, H, target);
  check(
    leakOld.left > 100 &&
      leakOld.right > 100 &&
      leakOld.top > 50 &&
      leakOld.bottom > 50,
    'C1 补偿前正交解析式：设计画幅近层四边露黑（k=1）',
    JSON.stringify({
      l: +leakOld.left.toFixed(2),
      r: +leakOld.right.toFixed(2),
      t: +leakOld.top.toFixed(2),
      b: +leakOld.bottom.toFixed(2),
    })
  );
  check(
    leakNew.left <= 1e-6 &&
      leakNew.right <= 1e-6 &&
      leakNew.top <= 1e-6 &&
      leakNew.bottom <= 1e-6,
    'C2 补偿后正交解析式：有效矩形 = 原始 × k ⇒ 四边露黑 0',
    JSON.stringify(leakNew)
  );
  // 可见矩形在正交下任意 z 恒定（与补偿后的层共面）
  const vr1 = computeVisibleRectAtZ(view, -1520);
  const vr2 = computeVisibleRectAtZ(view, -1000);
  const vr3 = computeVisibleRectAtZ(view, -100);
  check(
    JSON.stringify(vr1) === JSON.stringify(vr2) &&
      JSON.stringify(vr2) === JSON.stringify(vr3) &&
      near(vr1.top - vr1.bottom, H * sBase, 1e-9) &&
      near(vr1.right - vr1.left, W * sBase, 1e-9),
    'C3 正交 computeVisibleRectAtZ 任意 z 同一矩形（= 设计画幅 × 常数 s）',
    JSON.stringify(vr1)
  );
  // 相机投影补偿后的近层矩形 === 可见范围（解析式与渲染一致）
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 5000);
  applyCameraFit(cam, view);
  cam.position.z = 0;
  cam.updateMatrixWorld();
  const halfWWorld = view.halfH * view.a;
  const leftNdc = -(W * sBase) / 2 / halfWWorld; // 补偿后层左缘（设计左缘）
  const pLeft = new THREE.Vector3(-(W * sBase) / 2, 0, nearZ).project(cam);
  const pRight = new THREE.Vector3((W * sBase) / 2, 0, nearZ).project(cam);
  check(
    near(pLeft.x, leftNdc, 1e-9) &&
      near(pRight.x, -leftNdc, 1e-9) &&
      near(pLeft.x, -1, 1e-9) &&
      near(pRight.x, 1, 1e-9),
    'C4 正交相机投影补偿后的近层左右缘 = 可见范围（露黑 0 与渲染一致）',
    `pLeft=${pLeft.x} pRight=${pRight.x}`
  );

  // cameraX≠0 + camY≠0：锚点式覆盖与透视逐边一致（旧 p*k 会留下 cameraX×(k-1) 偏差）
  const covBase = computeFitBase(
    [
      {
        type: 'texture',
        position: { x: 0, y: 0, z: -1520 },
        width: 10,
        height: 10,
        scale: 1,
      },
      {
        type: 'texture',
        position: {
          x: 120,
          y: 400,
          z: -1000,
        },
        width: W * sAt(-1000),
        height: 1200,
        scale: 1,
      },
    ] as any,
    H,
    FOV
  );
  let c5Ok = true;
  let c5Detail = '';
  for (const [vw, vh] of [
    [1920, 1080],
    [2560, 1080],
    [1440, 1080],
  ] as const) {
    const common = {
      fitAspect: 'width' as const,
      fovDesign: FOV,
      tanHalfDesign,
      aspectD: AD,
      vw,
      vh,
      designW: W,
      designH: H,
      cameraX: CAMX,
    };
    const vp = computeFitView(covBase, {
      ...common,
      projection: 'perspective',
    });
    const vo = computeFitView(covBase, {
      ...common,
      projection: 'orthographic',
    });
    const lp = computeLeak(covBase.cov, vp, vw, vh, {
      l: -1,
      r: 1,
      b: -1,
      t: 1,
    });
    const lo = computeLeak(covBase.cov, vo, vw, vh, {
      l: -1,
      r: 1,
      b: -1,
      t: 1,
    });
    for (const side of ['left', 'right', 'top', 'bottom'] as const) {
      if (!near(lp[side], lo[side], 1e-9)) {
        c5Ok = false;
        c5Detail = `${vw}x${vh} ${side} p=${lp[side]} o=${lo[side]}`;
      }
    }
  }
  check(
    c5Ok,
    'C5 cameraX=-33.96 且 camY≠0：正交锚点式 computeLeak 与透视逐边一致',
    c5Detail
  );
}

/* ══════════════════════════════════════════════════════════════
 * D. 各层类型在正交下的补偿
 * ══════════════════════════════════════════════════════════════ */
console.log('\n── D. 正交各层类型：位置锚点补偿 / 尺寸 ×k ──');
{
  setProjection('orthographic', -1520);
  const D_ANCHOR = { x: CAMX, y: 123.45 };
  setAnchorCamera(D_ANCHOR.x, D_ANCHOR.y);
  const at = (x: number, y: number, k: number) =>
    anchorCompensatePosition(x, y, D_ANCHOR.x, D_ANCHOR.y, k);

  // Texture + slice + clipRect + TweenPosition
  setScene();
  const kTex = orthoLayerCompensation(-1400, -1520, 'orthographic');
  const tex = new TextureAnimator(TEX_CFG, new THREE.Texture());
  const tm = tex.textureMesh;
  const tp0 = poseOf(tm);
  const texPos = at(123.45, -67.89, kTex);
  check(
    arrNear(tp0.pos, [texPos.x, texPos.y, -1400], 1e-9) &&
      arrNear(tp0.scale, [1, 1, 1], 1e-12) &&
      near(tp0.rotZ, 0.20943951023931953, 1e-15) &&
      arrNear(tp0.min, [-112.5 * kTex, -67.5 * kTex, 0], 1e-3) &&
      arrNear(tp0.max, [112.5 * kTex, 67.5 * kTex, 0], 1e-3),
    "D1 TextureAnimator：位置锚点 p'=cam+(p-cam)k、尺寸 ×k、z 与旋转不变",
    `k=${kTex} pose=${JSON.stringify(tp0)}`
  );
  const clipO = clipUniformsOf(tm.material);
  const clipCenter = at(50, 60, kTex);
  check(
    near(clipO.uClipCenter.value.x, clipCenter.x, 1e-9) &&
      near(clipO.uClipCenter.value.y, clipCenter.y, 1e-9) &&
      near(clipO.uClipHalf.value.x, 100 * kTex, 1e-9) &&
      near(clipO.uClipHalf.value.y, 80 * kTex, 1e-9),
    'D2 TextureAnimator clipRect（世界坐标遮罩）中心锚点补偿、半宽 ×k',
    JSON.stringify(clipO.uClipCenter.value)
  );
  tex.update(0.5);
  const tp1 = poseOf(tm);
  const texPosMoved = at(123.45 + 10, -67.89 - 6.25, kTex);
  check(
    arrNear(tp1.pos, [texPosMoved.x, texPosMoved.y, -1400], 1e-9),
    'D3 TextureAnimator TweenPosition 位移也 ×k 且绕当前锚点（不退回 s(z) 尺度）',
    JSON.stringify(tp1.pos)
  );

  const kSlice = orthoLayerCompensation(-1200, -1520, 'orthographic');
  const slic = new TextureAnimator(SLICE_CFG, new THREE.Texture());
  const sp = poseOf(slic.textureMesh);
  const slicePos = at(-10, 20, kSlice);
  check(
    arrNear(sp.pos, [slicePos.x, slicePos.y, -1200], 1e-9) &&
      arrNear(sp.min, [-125 * kSlice, -62.5 * kSlice, 0], 1e-3) &&
      arrNear(sp.max, [125 * kSlice, 62.5 * kSlice, 0], 1e-3),
    'D4 九宫格 TextureAnimator：位置锚点补偿、几何（含 slice 边框）×k',
    JSON.stringify(sp)
  );

  // Video
  setScene();
  const kVideo = orthoLayerCompensation(-1300, -1520, 'orthographic');
  withVideoStub(() => new VideoAnimator(VIDEO_CFG));
  const vp = poseOf(scene.children[0]);
  const videoPos = at(50, -30, kVideo);
  check(
    arrNear(vp.pos, [videoPos.x, videoPos.y, -1300], 1e-9) &&
      arrNear(vp.min, [-160 * kVideo, -90 * kVideo, 0], 1e-3) &&
      arrNear(vp.max, [160 * kVideo, 90 * kVideo, 0], 1e-3),
    'D5 VideoAnimator：位置锚点补偿、尺寸 ×k、z 不变',
    JSON.stringify(vp)
  );

  // Spine（含 flipX 镜像）
  setScene();
  const kSpine = orthoLayerCompensation(-1000, -1520, 'orthographic');
  const spine = new SpineAnimator(SPINE_CFG, spineAssetManager(), undefined);
  const sm = spine.mesh;
  const sBones = spine.getSkeletonData().bones;
  const bodyBone = sBones.find((b: any) => b.name === 'body');
  const spinePos = at(-1323.2183, -846.3895, kSpine);
  check(
    arrNear(
      [sm.position.x, sm.position.y, sm.position.z],
      [spinePos.x, spinePos.y, -1000],
      1e-9
    ) &&
      arrNear([sm.scale.x, sm.scale.y, sm.scale.z], [-1, 1, 1], 1e-12) &&
      near(bodyBone.x, 100 * 0.864346 * kSpine, 1e-9) &&
      near(bodyBone.y, -40 * 0.864346 * kSpine, 1e-9),
    'D6 SpineAnimator：mesh 位置锚点补偿、骨架尺度 ×k、flipX 仍为 scale.x=-1',
    `k=${kSpine} bone=${bodyBone.x},${bodyBone.y}`
  );
  spine.mirrorCharacterAnimation('idle');
  check(
    arrNear([sm.scale.x, sm.scale.y, sm.scale.z], [-1, 1, 1], 1e-12) &&
      near(sm.position.x, spinePos.x, 1e-9) &&
      near(sm.position.y, spinePos.y, 1e-9),
    'D7 Spine 镜像动作切换不改 mesh 变换（补偿保持；镜像轴不变）'
  );
  // 骨骼跟随：正交 unproject 出的世界点 - 补偿后 mesh.position → worldToLocal，
  // 与“骨架数据已按 scale×k 缩放”同尺度（落在 body 骨骼世界点时局部偏移=数据坐标）
  {
    const sk = spine.getSkeletonMesh();
    sk.skeleton.setToSetupPose();
    sk.skeleton.updateWorldTransform();
    const bodyBoneLive = sk.skeleton.findBone('body');
    const camC = new THREE.OrthographicCamera(
      -1000,
      1000,
      1000,
      -1000,
      1,
      5000
    );
    camC.position.z = 0;
    camC.updateMatrixWorld();
    const wx = sm.position.x + bodyBoneLive.worldX;
    const wy = sm.position.y + bodyBoneLive.worldY;
    const at = cursorWorldOnPlane(camC, wx / 1000, wy / 1000, sm.position.z);
    const local = bodyBoneLive.parent.worldToLocal(
      new threejsSpine.Vector2(at.x - sm.position.x, at.y - sm.position.y)
    );
    check(
      near(local.x, bodyBoneLive.x, 1e-6) &&
        near(local.y, bodyBoneLive.y, 1e-6) &&
        near(local.x, 100 * 0.864346 * kSpine, 1e-6),
      'D7b Spine 骨骼跟随：正交世界点 − 补偿后 mesh 位置经 worldToLocal 与骨架 scale×k 同尺度',
      JSON.stringify({ local: [local.x, local.y], want: bodyBoneLive.x })
    );
  }
  spine.dispose();

  // Particle：位置锚点补偿、尺寸不二次缩放、clip/fade 用补偿后位置
  const orthoBridge = {
    getScene: () => scene,
    getCamera: () => null,
    designFrameRectAtZ: () => ({
      left: -850,
      right: 850,
      bottom: -375,
      top: 375,
    }),
    visibleRectAtZ: () => ({
      left: -960,
      right: 960,
      bottom: -540,
      top: 540,
    }),
    getProjection: () => 'orthographic',
    getUnitScale: () => sBase,
    getLayerCompensation: (z: number) =>
      orthoLayerCompensation(z, -1520, 'orthographic'),
    getCameraAnchor: () => Scene.getCameraAnchor(),
    registerLayerAnchor: (fn: any) => Scene.registerLayerAnchor(fn),
  };
  bindParticleScene(orthoBridge as any);
  const pZ = -1454.5;
  const kPart = orthoLayerCompensation(pZ, -1520, 'orthographic');
  const partCfg = makeParticleCfg({
    position: { x: -76.62, y: 411.64, z: pZ },
    clipToDesignFrame: true,
    fadeBelowDesignFrame: 40,
    startSize: K(20),
    startSizeY: K(20),
  });
  const part = new ParticleAnimator(partCfg, new THREE.Texture());
  const pm = part.getMesh();
  const partPos = at(-76.62, 411.64, kPart);
  check(
    arrNear(
      [pm.position.x, pm.position.y, pm.position.z],
      [partPos.x, partPos.y, pZ],
      1e-9
    ) && arrNear([pm.scale.x, pm.scale.y, pm.scale.z], [1, 1, 1], 1e-12),
    'D8 ParticleAnimator：mesh.position 锚点补偿、z 不变、mesh.scale 保持 1',
    `k=${kPart} pos=${JSON.stringify(pm.position.toArray())}`
  );
  part.update(1 / 60);
  const span = geomSpan(pm);
  check(
    near(span.x, 20 * sBase, 1e-3) &&
      near(span.y, 20 * sBase, 1e-3) &&
      !near(span.x, 20 * sBase * kPart, 1e-2),
    'D9 粒子尺寸只由常数 s（不乘 k、不二次缩放）',
    `span=${JSON.stringify(span)} want=${20 * sBase}`
  );
  const pu: any = pm.material.uniforms || (pm.material as any)[0]?.uniforms;
  const clipRectV = pu.uClipRect.value.toArray();
  const fadeV = pu.uFadeBelowRange.value.toArray();
  check(
    arrNear(
      clipRectV,
      [-850 - partPos.x, 850 - partPos.x, -375 - partPos.y, 375 - partPos.y],
      1e-6
    ) && arrNear(fadeV, [-375 - partPos.y, -375 - partPos.y - 40], 1e-6),
    'D10 粒子 clipToDesignFrame/fadeBelowDesignFrame 的本地矩形相对锚点补偿后位置',
    JSON.stringify({ clipRectV, fadeV })
  );

  // sub-emitter：子实例位置 = 父 mesh 位置（已锚点补偿），不二次变换
  const parentCfg = makeParticleCfg({
    name: 'p147',
    position: { x: 100, y: 50, z: -500 },
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    subEmitters: [{ target: 'child147', trigger: 'birth', inherit: 'nothing' }],
  });
  const childCfg = makeParticleCfg({
    name: 'child147',
    subOnly: true,
    position: { x: -999, y: 888, z: -50 },
  });
  const created: any[] = [];
  const parent = new ParticleAnimator(parentCfg, new THREE.Texture());
  parent.configureSubEmitters(
    { meshes: [parentCfg, childCfg] } as any,
    (cfg: any) => {
      const a = new ParticleAnimator(cfg, new THREE.Texture());
      created.push(a);
      return a;
    }
  );
  parent.update(0.1);
  const kSub = orthoLayerCompensation(-500, -1520, 'orthographic');
  const parentPos = at(100, 50, kSub);
  const doublePos = at(parentPos.x, parentPos.y, kSub);
  const child = created[0];
  check(
    !!child &&
      near(child.mesh.position.x, parentPos.x, 1e-9) &&
      near(child.mesh.position.y, parentPos.y, 1e-9) &&
      near(child.mesh.position.z, -500, 1e-9) &&
      !near(child.mesh.position.x, doublePos.x, 1e-6),
    'D11 子发射器位置 = 父 mesh 已锚点坐标，不二次锚点补偿',
    child
      ? `child=${JSON.stringify(child.mesh.position.toArray())} want=${
          parentPos.x
        },${parentPos.y}`
      : 'child missing'
  );
  bindParticleScene(null);
}

/* ══════════════════════════════════════════════════════════════
 * E. 对照透视基线：NDC 等价 / resize / 热区 / voiceBubble
 * ══════════════════════════════════════════════════════════════ */
console.log('\n── E. 透视基线对照：NDC / resize / 热区 / voiceBubble ──');
{
  // 覆盖夹具：底层 texture 定 base.z=-1520；近层 y=400/h=1200 使 16:9/21:9/4:3 的 camY 都非 0
  const VIEW_BASE = computeFitBase(
    [
      {
        type: 'texture',
        position: { x: 0, y: 0, z: -1520 },
        width: 10,
        height: 10,
        scale: 1,
      },
      {
        type: 'texture',
        position: { x: 0, y: 400, z: -1000 },
        width: W * sAt(-1000),
        height: 1200,
        scale: 1,
      },
    ] as any,
    H,
    FOV
  );
  const VIEW_CASES = [
    { name: '16:9', vw: 1920, vh: 1080 },
    { name: '21:9', vw: 2560, vh: 1080 },
    { name: '4:3', vw: 1440, vh: 1080 },
  ];
  const makeView = (
    vw: number,
    vh: number,
    projection: 'perspective' | 'orthographic',
    free = false
  ): FitViewMetrics =>
    computeFitView(VIEW_BASE, {
      fitAspect: 'width',
      fovDesign: FOV,
      tanHalfDesign,
      aspectD: AD,
      vw,
      vh,
      designW: W,
      designH: H,
      fitAdaptive: free ? false : undefined,
      frameRect: free ? { x: 300, y: 100, w: 600, h: 300 } : undefined,
      cameraX: CAMX,
      projection,
    });
  const viewsP = VIEW_CASES.map((c) => makeView(c.vw, c.vh, 'perspective'));
  const viewsO = VIEW_CASES.map((c) => makeView(c.vw, c.vh, 'orthographic'));
  check(
    viewsO.every(
      (v, i) =>
        near(v.camX, viewsP[i].camX, 1e-12) &&
        near(v.camY, viewsP[i].camY, 1e-12) &&
        near(v.halfH, viewsP[i].halfH, 1e-12) &&
        near(v.fov, viewsP[i].fov, 1e-12)
    ) &&
      viewsO.every(
        (v) =>
          near(v.camX, CAMX, 1e-12) &&
          Math.abs(v.camX) > 1e-9 &&
          Math.abs(v.camY) > 1e-9
      ),
    'E0 透视/正交取景：cameraX=-33.96、三个视口 camY 均≠0，且 camX/camY/halfH/fov 同值',
    JSON.stringify(
      viewsO.map((v) => ({
        camX: v.camX,
        camY: v.camY,
        halfH: v.halfH,
      }))
    )
  );

  // 代表层配置（texture 带 TweenPosition；particle 带 clip/fade）
  const PROJ_TEX: any = {
    type: 'texture',
    textureFileName: 't.png',
    position: { x: 640.5, y: -280.25, z: -1400 },
    width: 420,
    height: 260,
    scale: 0.8,
    rotation: 11,
    motion: { dx: 30, dy: -12, duration: 2, style: 1 },
  };
  const PROJ_VID: any = {
    type: 'video',
    videoFileName: 'v.mp4',
    position: { x: 520, y: -190, z: -1300 },
    width: 640,
    height: 360,
    scale: 0.6,
  };
  const PROJ_SPINE: any = {
    ...SPINE_CFG,
    flipX: false,
    position: { x: -1323.2183, y: -846.3895, z: -1000 },
  };
  const makeProjPartCfg = (): any =>
    makeParticleCfg({
      name: 'proj147',
      position: { x: -76.62, y: 411.64, z: -1454.5 },
      unitScale: sAt(-1454.5),
      startSize: K(20),
      startSizeY: K(20),
      clipToDesignFrame: true,
      fadeBelowDesignFrame: 40,
    });
  const bindProjectionBridge = (
    projection: 'perspective' | 'orthographic'
  ): void => {
    bindParticleScene({
      getScene: () => scene,
      getCamera: () => null,
      designFrameRectAtZ: () => ({
        left: -850,
        right: 850,
        bottom: -375,
        top: 375,
      }),
      visibleRectAtZ: () => ({
        left: -960,
        right: 960,
        bottom: -540,
        top: 540,
      }),
      getProjection: () => projection,
      getUnitScale: () => (projection === 'orthographic' ? sBase : null),
      getLayerCompensation: (z: number) =>
        projection === 'orthographic'
          ? orthoLayerCompensation(z, -1520, 'orthographic')
          : 1,
      getCameraAnchor: () => Scene.getCameraAnchor(),
      registerLayerAnchor: (fn: any) => Scene.registerLayerAnchor(fn),
    } as any);
  };

  // ── 透视基线层：原始烘焙坐标（不做锚点补偿）──
  setProjection('perspective', null);
  Scene.camera = null;
  bindProjectionBridge('perspective');
  setScene();
  const pTex = new TextureAnimator(PROJ_TEX, new THREE.Texture());
  pTex.update(0.5);
  const pTexMesh = pTex.textureMesh;
  pTexMesh.updateMatrixWorld(true);
  const pTexLocal = new THREE.Vector3(
    PROJ_TEX.width * PROJ_TEX.scale * 0.25,
    PROJ_TEX.height * PROJ_TEX.scale * -0.2,
    0
  );
  const pTexWorld = pTexLocal.clone().applyMatrix4(pTexMesh.matrixWorld);
  setScene();
  withVideoStub(() => new VideoAnimator(PROJ_VID));
  const pVidMesh = scene.children[0];
  pVidMesh.updateMatrixWorld(true);
  const pVidLocal = new THREE.Vector3(
    PROJ_VID.width * PROJ_VID.scale * 0.2,
    PROJ_VID.height * PROJ_VID.scale * 0.15,
    0
  );
  const pVidWorld = pVidLocal.clone().applyMatrix4(pVidMesh.matrixWorld);
  setScene();
  const pSpine = new SpineAnimator(PROJ_SPINE, spineAssetManager(), undefined);
  const pSpineMesh = pSpine.mesh;
  pSpineMesh.updateMatrixWorld(true);
  const pBone = pSpine
    .getSkeletonData()
    .bones.find((b: any) => b.name === 'body');
  const pSpineWorld = new THREE.Vector3(pBone.x, pBone.y, 0).applyMatrix4(
    pSpineMesh.matrixWorld
  );
  pSpine.dispose();
  setScene();
  const pPart = new ParticleAnimator(makeProjPartCfg(), new THREE.Texture());
  pPart.update(1 / 60);
  const pPartMesh = pPart.getMesh();
  pPartMesh.updateMatrixWorld(true);
  const pPartLocal = new THREE.Vector3(10 * sAt(-1454.5), 10 * sAt(-1454.5), 0);
  const pPartWorld = pPartLocal.clone().applyMatrix4(pPartMesh.matrixWorld);
  const pWorlds = [pTexWorld, pVidWorld, pSpineWorld, pPartWorld];
  const kindNames = ['texture', 'video', 'spine', 'particle'];

  // ── 正交层：构造时锚在 16:9 的 (camX,camY)；resize 用 Scene.syncLayerAnchors() ──
  setProjection('orthographic', -1520);
  const oCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 5000);
  applyCameraFit(oCam, viewsO[0]);
  oCam.position.z = 0;
  oCam.updateMatrixWorld();
  Scene.camera = oCam;
  bindProjectionBridge('orthographic');
  setScene();
  const oTex = new TextureAnimator(PROJ_TEX, new THREE.Texture());
  oTex.update(0.5);
  const oTexMesh = oTex.textureMesh;
  setScene();
  withVideoStub(() => new VideoAnimator(PROJ_VID));
  const oVidMesh = scene.children[0];
  setScene();
  const oSpine = new SpineAnimator(PROJ_SPINE, spineAssetManager(), undefined);
  const oSpineMesh = oSpine.mesh;
  const oBone = oSpine
    .getSkeletonData()
    .bones.find((b: any) => b.name === 'body');
  setScene();
  const oPart = new ParticleAnimator(makeProjPartCfg(), new THREE.Texture());
  oPart.update(1 / 60);
  const oPartMesh = oPart.getMesh();
  const oPartUniforms: any = oPartMesh.material.uniforms;
  const oTexLocal = pTexLocal
    .clone()
    .multiplyScalar(orthoLayerCompensation(-1400, -1520, 'orthographic'));
  const oVidLocal = pVidLocal
    .clone()
    .multiplyScalar(orthoLayerCompensation(-1300, -1520, 'orthographic'));
  const oPartLocal = pPartLocal
    .clone()
    .multiplyScalar(orthoLayerCompensation(-1454.5, -1520, 'orthographic'));
  const orthoPoints = (): THREE.Vector3[] => {
    oTexMesh.updateMatrixWorld(true);
    oVidMesh.updateMatrixWorld(true);
    oSpineMesh.updateMatrixWorld(true);
    oPartMesh.updateMatrixWorld(true);
    return [
      oTexLocal.clone().applyMatrix4(oTexMesh.matrixWorld),
      oVidLocal.clone().applyMatrix4(oVidMesh.matrixWorld),
      new THREE.Vector3(oBone.x, oBone.y, 0).applyMatrix4(
        oSpineMesh.matrixWorld
      ),
      oPartLocal.clone().applyMatrix4(oPartMesh.matrixWorld),
    ];
  };

  let maxNdcDiff = 0;
  const tableDetail: string[] = [];
  let sawNonZeroCamY = true;
  let resizeChecked = false;
  let saved16: any = null;
  for (let i = 0; i < VIEW_CASES.length; i++) {
    const vP = viewsP[i];
    const vO = viewsO[i];
    const pCam = new THREE.PerspectiveCamera(1, 1, 1, 5000);
    applyCameraFit(pCam, vP);
    pCam.position.z = 0;
    pCam.updateMatrixWorld();
    applyCameraFit(oCam, vO);
    oCam.position.z = 0;
    oCam.updateMatrixWorld();
    Scene.camera = oCam;
    Scene.syncLayerAnchors();
    const oWorlds = orthoPoints();
    let viewMax = 0;
    const diffs: string[] = [];
    for (let j = 0; j < pWorlds.length; j++) {
      const a = pWorlds[j].clone().project(pCam);
      const b = oWorlds[j].clone().project(oCam);
      const d = Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
      viewMax = Math.max(viewMax, d);
      maxNdcDiff = Math.max(maxNdcDiff, d);
      diffs.push(kindNames[j] + '=' + d.toExponential(2));
    }
    if (vO.camY === 0) {
      sawNonZeroCamY = false;
    }
    tableDetail.push(
      VIEW_CASES[i].name +
        ' (camY=' +
        vO.camY.toFixed(2) +
        '): ' +
        diffs.join(' ') +
        ' max=' +
        viewMax.toExponential(2)
    );

    if (i === 0) {
      saved16 = {
        camY: vO.camY,
        texPos: { x: oTexMesh.position.x, y: oTexMesh.position.y },
        partPos: { x: oPartMesh.position.x, y: oPartMesh.position.y },
      };
    }
    if (i === 1 && saved16) {
      resizeChecked = true;
      const kT = orthoLayerCompensation(-1400, -1520, 'orthographic');
      // TweenPosition 在 0.5s（duration 2s loop）= 25% ⇒ off=(7.5,-3)
      const texRawAt = {
        x: PROJ_TEX.position.x + 7.5,
        y: PROJ_TEX.position.y - 3,
      };
      const texExp = anchorCompensatePosition(
        texRawAt.x,
        texRawAt.y,
        vO.camX,
        vO.camY,
        kT
      );
      const kP = orthoLayerCompensation(-1454.5, -1520, 'orthographic');
      const partExp = anchorCompensatePosition(
        -76.62,
        411.64,
        vO.camX,
        vO.camY,
        kP
      );
      const clipNow = oPartUniforms.uClipRect.value.toArray();
      check(
        vO.camY !== saved16.camY &&
          near(oTexMesh.position.x, texExp.x, 1e-9) &&
          near(oTexMesh.position.y, texExp.y, 1e-9) &&
          near(
            oTexMesh.position.y - saved16.texPos.y,
            (vO.camY - saved16.camY) * (1 - kT),
            1e-9
          ) &&
          near(oPartMesh.position.x, partExp.x, 1e-9) &&
          near(oPartMesh.position.y, partExp.y, 1e-9) &&
          near(
            oPartMesh.position.y - saved16.partPos.y,
            (vO.camY - saved16.camY) * (1 - kP),
            1e-9
          ) &&
          arrNear(
            clipNow,
            [
              -850 - partExp.x,
              850 - partExp.x,
              -375 - partExp.y,
              375 - partExp.y,
            ],
            1e-6
          ),
        'E2 resize 16:9→21:9：Texture TweenPosition 位移保留；粒子位置与 clip 矩形随 camY 锚点重算',
        JSON.stringify({
          camY: [saved16.camY, vO.camY],
          texPos: [oTexMesh.position.x, oTexMesh.position.y],
          texExp: [texExp.x, texExp.y],
          partPos: [oPartMesh.position.x, oPartMesh.position.y],
        })
      );
    }
  }
  check(
    maxNdcDiff < 1e-9 && sawNonZeroCamY,
    'E1 texture/video/spine/particle 四类代表层：16:9/21:9/4:3（cameraX≠0、camY≠0）透视 vs 正交 NDC 差 < 1e-9',
    tableDetail.join('\n    ')
  );
  check(resizeChecked, 'E2 21:9 resize 断言已执行');

  // 自由取景（viewOffset）：相机平移作用于已补偿共面场景；与透视基线同解
  const vPf = makeView(1920, 1080, 'perspective', true);
  const vOf = makeView(1920, 1080, 'orthographic', true);
  const pCamF = new THREE.PerspectiveCamera(1, 1, 1, 5000);
  applyCameraFit(pCamF, vPf);
  pCamF.position.z = 0;
  pCamF.updateMatrixWorld();
  applyCameraFit(oCam, vOf);
  oCam.position.z = 0;
  oCam.updateMatrixWorld();
  Scene.camera = oCam;
  Scene.syncLayerAnchors();
  {
    const oWorlds = orthoPoints();
    let freeMax = 0;
    for (let j = 0; j < pWorlds.length; j++) {
      const a = pWorlds[j].clone().project(pCamF);
      const b = oWorlds[j].clone().project(oCam);
      freeMax = Math.max(freeMax, Math.abs(a.x - b.x), Math.abs(a.y - b.y));
    }
    check(
      freeMax < 1e-9,
      'E3 自由取景（fitAdaptive:false + viewOffset）四类层：透视 vs 正交 NDC 差 < 1e-9',
      `max=${freeMax.toExponential(2)}`
    );
  }

  // 热区投影（基准平面）与 voiceBubble：回到 16:9 自适应，设计坐标取自透视基线
  applyCameraFit(oCam, viewsO[0]);
  oCam.position.z = 0;
  oCam.updateMatrixWorld();
  Scene.camera = oCam;
  Scene.syncLayerAnchors();
  const pCam16 = new THREE.PerspectiveCamera(1, 1, 1, 5000);
  applyCameraFit(pCam16, viewsP[0]);
  pCam16.position.z = 0;
  pCam16.updateMatrixWorld();
  const ndcP = pTexWorld.clone().project(pCam16);
  oTexMesh.updateMatrixWorld(true);
  const ndcO = oTexLocal
    .clone()
    .applyMatrix4(oTexMesh.matrixWorld)
    .project(oCam);
  const uP = (ndcP.x + 1) / 2;
  const vP = (1 - ndcP.y) / 2;
  const uO = (ndcO.x + 1) / 2;
  const vO = (1 - ndcO.y) / 2;
  const designX = viewsP[0].viewRect.x + uP * viewsP[0].viewRect.w;
  const designY = viewsP[0].viewRect.y + vP * viewsP[0].viewRect.h;
  const designFitP: any = {
    halfH: viewsP[0].halfH,
    halfHD: viewsP[0].halfHD,
    aspect: viewsP[0].a,
    aspectD: AD,
    designW: W,
    designH: H,
    viewRect: viewsP[0].viewRect,
    freeFrame: viewsP[0].freeFrame,
  };
  const designFitO: any = {
    halfH: viewsO[0].halfH,
    halfHD: viewsO[0].halfHD,
    aspect: viewsO[0].a,
    aspectD: AD,
    designW: W,
    designH: H,
    viewRect: viewsO[0].viewRect,
    freeFrame: viewsO[0].freeFrame,
  };
  const pointViaZoneP = designPointToViewport(designX, designY, designFitP);
  const pointViaZoneO = designPointToViewport(designX, designY, designFitO);
  const normalized = normalizeZones(
    [
      {
        id: 'p',
        design: { x: designX - 10, y: designY - 10, w: 20, h: 20 },
      },
    ] as any,
    designFitO
  );
  const z0 = normalized.zones[0];
  const zoneCenter =
    z0 && z0.u0 !== undefined
      ? { u: (z0.u0 + z0.u1) / 2, v: (z0.v0 + z0.v1) / 2 }
      : null;
  check(
    near(uO, uP, 1e-9) &&
      near(vO, vP, 1e-9) &&
      near(pointViaZoneP.u, uP, 1e-9) &&
      near(pointViaZoneP.v, vP, 1e-9) &&
      near(pointViaZoneO.u, uP, 1e-9) &&
      near(pointViaZoneO.v, vP, 1e-9) &&
      !!zoneCenter &&
      near(zoneCenter.u, uP, 1e-9) &&
      near(zoneCenter.v, vP, 1e-9),
    'E4 热区投影（设计坐标/透视基线）与正交锚点补偿后屏幕坐标一致（designPointToViewport / normalizeZones）',
    JSON.stringify({
      p: { u: uP, v: vP },
      o: { u: uO, v: vO },
      zoneCenter,
    })
  );

  // voiceBubble 锚点：透视/正交设计取景相同 ⇒ 锚点逐位一致
  const bubbleStyle: any = {
    position: 'game',
    anchorU: 0.5,
    anchorV: 0.9,
    bottomMargin: 0.1,
    gameOffset: { x: 12, y: -8 },
    charAnchor: { u: 0.42, v: 0.7 },
    canvas: { w: W, h: H },
  };
  const bubbleP = resolveAnchor(bubbleStyle, designFitP);
  const bubbleO = resolveAnchor(bubbleStyle, designFitO);
  check(
    JSON.stringify(designFitP.viewRect) ===
      JSON.stringify(designFitO.viewRect) &&
      near(bubbleP.u, bubbleO.u, 1e-12) &&
      near(bubbleP.v, bubbleO.v, 1e-12) &&
      near(bubbleP.u, 0.42 + 12 / W, 1e-12) &&
      near(bubbleP.v, 1 - (0.7 + -8 / H), 1e-12),
    'E5 voiceBubble game 锚点：透视/正交设计取景相同、锚点逐位一致',
    JSON.stringify({ bubbleP, bubbleO })
  );

  // S9 数值复核：cameraX=-33.96 / base.z=-1520，主角 z=-1000(k=1.52) 与背景 z=-1400
  const S9_BASE = computeFitBase(
    [
      {
        type: 'texture',
        position: { x: CAMX, y: 0, z: -1520 },
        width: W * sBase,
        height: H * sBase,
        scale: 1,
      },
    ] as any,
    H,
    FOV
  );
  const s9ViewP = computeFitView(S9_BASE, {
    fitAspect: 'width',
    fovDesign: FOV,
    tanHalfDesign,
    aspectD: AD,
    vw: 1920,
    vh: 1080,
    designW: W,
    designH: H,
    cameraX: CAMX,
    projection: 'perspective',
  });
  const s9ViewO = computeFitView(S9_BASE, {
    fitAspect: 'width',
    fovDesign: FOV,
    tanHalfDesign,
    aspectD: AD,
    vw: 1920,
    vh: 1080,
    designW: W,
    designH: H,
    cameraX: CAMX,
    projection: 'orthographic',
  });
  const s9PCam = new THREE.PerspectiveCamera(1, 1, 1, 5000);
  applyCameraFit(s9PCam, s9ViewP);
  s9PCam.position.z = 0;
  s9PCam.updateMatrixWorld();
  const s9OCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 5000);
  applyCameraFit(s9OCam, s9ViewO);
  s9OCam.position.z = 0;
  s9OCam.updateMatrixWorld();
  const s9Points = [
    { name: 'main', x: -1323.2183, y: -846.3895, z: -1000 },
    { name: 'bg', x: 1094.03, y: 330.39, z: -1400 },
  ];
  let s9Max = 0;
  let s9OldMainPx = 0;
  let s9OldBgPx = 0;
  for (const pt of s9Points) {
    const k = orthoLayerCompensation(pt.z, -1520, 'orthographic');
    const anchored = anchorCompensatePosition(
      pt.x,
      pt.y,
      s9ViewO.camX,
      s9ViewO.camY,
      k
    );
    const pNdc = new THREE.Vector3(pt.x, pt.y, pt.z).project(s9PCam);
    const oNdc = new THREE.Vector3(anchored.x, anchored.y, pt.z).project(
      s9OCam
    );
    s9Max = Math.max(
      s9Max,
      Math.abs(pNdc.x - oNdc.x),
      Math.abs(pNdc.y - oNdc.y)
    );
    // 旧式 p*k（绕原点）的屏幕像素误差
    const oldNdc = new THREE.Vector3(pt.x * k, pt.y * k, pt.z).project(s9OCam);
    const px = Math.abs(oldNdc.x - pNdc.x) * 960;
    if (pt.name === 'main') {
      s9OldMainPx = px;
    } else {
      s9OldBgPx = px;
    }
  }
  check(
    s9Max < 1e-9 &&
      s9OldMainPx > 8 &&
      s9OldMainPx < 9.5 &&
      s9OldBgPx > 1 &&
      s9OldBgPx < 2,
    'E6 S9 数值（cameraX=-33.96/base -1520）：主角(-1000)与背景(-1400) 锚点后 NDC 差=0；旧 p*k 误差 ≈8.65px / ≈1.4px',
    `maxNdc=${s9Max.toExponential(2)} oldMainPx=${s9OldMainPx.toFixed(
      3
    )} oldBgPx=${s9OldBgPx.toFixed(3)}`
  );

  bindParticleScene(null);
  oSpine.dispose();
  Scene.camera = null;
}

/* ══════════════════════════════════════════════════════════════
 * F. pointerTrail 正交近裁剪面告警（P2-6）
 * ══════════════════════════════════════════════════════════════ */
console.log('\n── F. pointerTrail 正交近裁剪面（-near < planeZ < 0） ──');
{
  setProjection('perspective', null);
  const prevCamera = Scene.camera;
  const prevWarn = console.warn;
  const warns: string[] = [];
  console.warn = (...args: any[]) => {
    warns.push(args.map(String).join(' '));
  };
  const makeTrail = (planeZ: number): any => {
    const trail = new PointerTrail(
      {
        enabled: true,
        planeZ,
        emitters: [
          {
            name: 't',
            textureFileName: 'tex',
            colors: [
              [1, 1, 1, 1],
              [1, 0, 0, 1],
            ],
            lifetime: [1, 1],
            sizePx: [10, 10],
            spacingPx: 10,
            maxParticles: 8,
          },
        ],
      } as any,
      { tex: new THREE.Texture() }
    );
    return { trail, emitter: trail.emitters[0] };
  };
  const cam = new THREE.OrthographicCamera(-960, 960, 540, -540, 1, 5000);
  cam.position.z = 0;
  Scene.camera = cam;
  try {
    const { trail: trailOk, emitter: emitOk } = makeTrail(-100);
    const okPos = emitOk.ndcToWorld(0, 0);
    check(
      !!okPos &&
        Number.isFinite(okPos.x) &&
        Number.isFinite(okPos.y) &&
        warns.length === 0,
      'F1 缺省 planeZ=-100 在正交相机（near=1）内：正常取点、无告警',
      JSON.stringify(okPos)
    );
    trailOk.dispose();

    const { trail: trailNear, emitter: emitNear } = makeTrail(-0.5);
    const nearPos1 = emitNear.ndcToWorld(0, 0);
    const nearPos2 = emitNear.ndcToWorld(0.1, 0.1);
    check(
      nearPos1 === null &&
        nearPos2 === null &&
        warns.length === 1 &&
        /近裁剪面/.test(warns[0]),
      'F2 planeZ=-0.5（-near < planeZ < 0）：返回 null 并只告警一次',
      warns[0] || ''
    );
    trailNear.dispose();

    warns.length = 0;
    const { trail: trailSame, emitter: emitSame } = makeTrail(5);
    const samePos = emitSame.ndcToWorld(0, 0);
    check(
      samePos === null && warns.length === 1,
      'F3 planeZ=5（相机同侧）仍告警一次并返回 null'
    );
    trailSame.dispose();
  } finally {
    console.warn = prevWarn;
    Scene.camera = prevCamera;
  }
}

console.log(
  '\n' +
    (fail === 0 ? '✅ 全部通过' : '❌ 有失败项') +
    '：' +
    pass +
    ' PASS / ' +
    fail +
    ' FAIL'
);
process.exit(fail === 0 ? 0 : 1);
