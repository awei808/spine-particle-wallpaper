/**
 * 145 · 回归：正交投影取景（TODO §1.8 #1 投影模型，2026-12-27；共 62 项断言）
 *
 * 覆盖：
 *   A. 缺省 / `projection:'perspective'` 逐位等价：`computeFitView` / `computeVisibleRectAtZ`
 *      输出与改动前基线逐值相同（基线常量来自 2026-12-27 改动前生产代码实跑）；
 *   B. 正交常数缩放 `s`：`visibleRectAtZ(z)` 对任意 z 返回同一矩形、`designFrame.rectAtZ`
 *      同理；基准层映射与透视基准深度一致（只消除近大远小）；正交与透视共用同一套
 *      camX/camY 覆盖（B8：两者都=125.124；锚点式补偿后不再另算 190.19）；
 *   C. 正交露黑检测：`fitAspect` width/height × 16:9 / 21:9 / 4:3 的逐边像素；
 *      近层 z=-1000 补偿后与透视一致（C3：左右 0 / 上下 116.47，不再钉四边露黑 328）；
 *      C3b：设计比例 1700×750 近层补偿后四边露黑 0；C4：同设计画幅近层挪 z
 *      （-1000→-1200）补偿后两种投影覆盖都相同（原始世界尺寸不同）；
 *   D. 自由取景（`fitAdaptive:false`）：`frameRect` 平移/缩放 + 离轴 `viewOffset` 在正交下
 *      正确；`projectFramePointToViewport` / `applyCameraFit`（THREE.OrthographicCamera）
 *      与 `viewRect` 同解；D9 `applyCameraFit` 不把 `v.fov` 写进正交相机；
 *      D10 配置的 `fovDesign` 仍是常数 `s` 的标定来源（改 fov 改变 unitScale 与可见世界矩形，
 *      设计 `viewRect` 不变）；
 *   E. 投影桥：`projectionBridgeOf` / `getProjection` / `getUnitScale` 两种模式输出。
 *
 * 纯函数 + THREE 数学（不需要 DOM / WebGL / dist/bundle.js）。
 *
 * 用法（仓库根目录）：
 *   npx ts-node --transpile-only _regress/145_回归_正交投影取景.ts
 */
import * as THREE from 'three';
import {
  applyCameraFit,
  computeDesignFrameRectAtZ,
  computeFitBase,
  computeFitView,
  computeLeak,
  computeVisibleRectAtZ,
  getProjection,
  getUnitScale,
  orthoFrustumOf,
  projectionBridgeOf,
  type FitViewMetrics,
} from '../src/initScene';
import {
  maxFrameRectOf,
  projectFramePointToViewport,
  projectFrameRectToViewport,
  resolveProjection,
} from '../src/frameGeometry';

let pass = 0;
let fail = 0;
const check = (ok: boolean, label: string, detail = ''): void => {
  if (ok) {
    pass++;
  } else {
    fail++;
  }
  console.log(
    '  [' +
      (ok ? ' OK ' : 'FAIL') +
      '] ' +
      label +
      (detail ? '  ' + detail : '')
  );
};
const near = (a: number, b: number, eps = 1e-9): boolean =>
  Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
const eq = (name: string, got: unknown, want: unknown): void => {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  check(a === b, name, a === b ? '' : 'got=' + a + ' want=' + b);
};

/* ══════════════════════════════════════════════════════════════
 * 固定夹具（与基线采集时同一份，不依赖 public/demo 素材）
 * ══════════════════════════════════════════════════════════════ */
const W = 1700;
const H = 750;
const FOV = 59.255924;
const CAMX = -33.96;
const AD = W / H;
const tanHalfDesign = Math.tan((FOV * Math.PI) / 360);
const sBase = (2 * 1520 * tanHalfDesign) / H; // 2.305231054495581
const s1000 = (2 * 1000 * tanHalfDesign) / H;

const FIX_MESHES = [
  {
    type: 'texture',
    position: { x: -33.96, y: 520.08, z: -1520 },
    width: 3918.89,
    height: 3591.55,
    scale: 1,
  },
  {
    type: 'texture',
    position: { x: 0, y: 0, z: -1480 },
    width: 2000,
    height: 1000,
    scale: 1,
  },
  {
    type: 'texture',
    position: { x: 0, y: 0, z: -1000 },
    width: 1000,
    height: 600,
    scale: 1,
  },
  { type: 'spine', position: { x: 0, y: 0, z: -1000 }, scale: 1 },
];
const FIX_BASE = computeFitBase(FIX_MESHES as any, H, FOV);

type CaseOpts = {
  fitAspect: 'width' | 'height';
  vw: number;
  vh: number;
  fitAdaptive?: boolean;
  frameRect?: { x: number; y: number; w: number; h: number } | null;
};
const CASES: Record<string, CaseOpts> = {
  autoW169: { fitAspect: 'width', vw: 1920, vh: 1080 },
  autoH169: { fitAspect: 'height', vw: 1920, vh: 1080 },
  autoW219: { fitAspect: 'width', vw: 2560, vh: 1080 },
  autoH43: { fitAspect: 'height', vw: 1024, vh: 768 },
  free169: {
    fitAspect: 'width',
    vw: 1920,
    vh: 1080,
    fitAdaptive: false,
    frameRect: { x: 300, y: 100, w: 600, h: 300 },
  },
  free219: {
    fitAspect: 'width',
    vw: 2560,
    vh: 1080,
    fitAdaptive: false,
    frameRect: { x: 900, y: 350, w: 300, h: 168.75 },
  },
};
const fitCase = (
  c: CaseOpts,
  projection?: 'perspective' | 'orthographic',
  base: any = FIX_BASE,
  cameraX = CAMX,
  designW = W,
  designH = H,
  fov = FOV
): FitViewMetrics =>
  computeFitView(base, {
    fitAspect: c.fitAspect,
    fovDesign: fov,
    tanHalfDesign: Math.tan((fov * Math.PI) / 360),
    aspectD: designW / designH,
    vw: c.vw,
    vh: c.vh,
    designW,
    designH,
    fitAdaptive: c.fitAdaptive,
    frameRect: c.frameRect,
    cameraX,
    ...(projection ? { projection } : {}),
  });

const snap = (v: FitViewMetrics) => ({
  fov: v.fov,
  tanHalfFov: v.tanHalfFov,
  halfH: v.halfH,
  camX: v.camX,
  camY: v.camY,
  halfHD: v.halfHD,
  viewRect: v.viewRect,
  viewOffset: v.viewOffset,
  frameBounds: v.frameBounds,
  contentRect: v.contentRect,
});

/* ══════════════════════════════════════════════════════════════
 * A. 缺省 perspective 零回归（基线为改动前实跑值）
 * ══════════════════════════════════════════════════════════════ */
console.log('\n── A. 缺省 / perspective：逐值等于改动前基线 ──');
{
  check(
    resolveProjection({}) === 'perspective' &&
      resolveProjection({ projection: 'unknown' }) === 'perspective' &&
      resolveProjection({ projection: 'perspective' }) === 'perspective' &&
      resolveProjection({ projection: 'orthographic' }) === 'orthographic',
    'A1 投影解析：缺省/未知 = perspective，仅显式 orthographic 生效'
  );

  const EXPECT: Record<string, ReturnType<typeof snap>> = {
    autoW169: {
      fov: 71.89354281244334,
      tanHalfFov: 0.7251240775859865,
      halfH: 1102.1885979306994,
      camX: -33.96,
      camY: 0,
      halfHD: 864.4616454358428,
      viewRect: {
        x: 2.2737367544323206e-13,
        y: -103.12499999999989,
        w: 1699.9999999999995,
        h: 956.2499999999998,
      },
      viewOffset: null,
      frameBounds: {
        x: 0,
        y: -629.6086250155709,
        w: 1700,
        h: 1558.0000074161264,
      },
      contentRect: {
        u0: -1.3374922084896007e-16,
        v0: 0.10784313725490187,
        u1: 1.0000000000000002,
        v1: 0.8921568627450981,
      },
    },
    autoH169: {
      fov: 59.255924,
      tanHalfFov: 0.5687247667341071,
      halfH: 864.4616454358428,
      camX: -33.96,
      camY: 0,
      halfHD: 864.4616454358428,
      viewRect: { x: 183.33333333333337, y: 0, w: 1333.3333333333333, h: 750 },
      viewOffset: null,
      frameBounds: {
        x: 0,
        y: -629.6086250155709,
        w: 1700,
        h: 1558.0000074161264,
      },
      contentRect: { u0: -0.13750000000000004, v0: 0, u1: 1.1375, v1: 1 },
    },
    autoW219: {
      fov: 57.07850315981446,
      tanHalfFov: 0.54384305818949,
      halfH: 826.6414484480248,
      camX: -33.96,
      camY: 0,
      halfHD: 864.4616454358428,
      viewRect: { x: 0, y: 16.40625, w: 1700, h: 717.1875 },
      viewOffset: null,
      frameBounds: {
        x: 0,
        y: -629.6086250155709,
        w: 1700,
        h: 1558.0000074161264,
      },
      contentRect: {
        u0: 0,
        v0: -0.02287581699346405,
        u1: 1,
        v1: 1.022875816993464,
      },
    },
    autoH43: {
      fov: 59.255924,
      tanHalfFov: 0.5687247667341071,
      halfH: 864.4616454358428,
      camX: -33.96,
      camY: 0,
      halfHD: 864.4616454358428,
      viewRect: {
        x: 350.00000000000006,
        y: 0,
        w: 999.9999999999999,
        h: 750,
      },
      viewOffset: null,
      frameBounds: {
        x: 0,
        y: -629.6086250155709,
        w: 1700,
        h: 1558.0000074161264,
      },
      contentRect: { u0: -0.3500000000000001, v0: 0, u1: 1.35, v1: 1 },
    },
    free169: {
      fov: 99.50876400171241,
      tanHalfFov: 1.1814309210526315,
      halfH: 1795.7749999999999,
      camX: -33.96,
      camY: 520.08,
      halfHD: 864.4616454358428,
      viewRect: { x: 300, y: 81.25, w: 600, h: 337.5 },
      viewOffset: {
        fullWidth: 1700,
        fullHeight: 1558.0000074161264,
        offsetX: 300,
        offsetY: 710.8586250155709,
        width: 600,
        height: 337.5,
      },
      frameBounds: {
        x: 0,
        y: -629.6086250155709,
        w: 1700,
        h: 1558.0000074161264,
      },
      contentRect: { u0: 0, v0: 0, u1: 1, v1: 1 },
    },
    free219: {
      fov: 99.50876400171241,
      tanHalfFov: 1.1814309210526315,
      halfH: 1795.7749999999999,
      camX: -33.96,
      camY: 520.08,
      halfHD: 864.4616454358428,
      viewRect: { x: 900, y: 371.09375, w: 300, h: 126.5625 },
      viewOffset: {
        fullWidth: 1700,
        fullHeight: 1558.0000074161264,
        offsetX: 900,
        offsetY: 1000.7023750155709,
        width: 300,
        height: 126.5625,
      },
      frameBounds: {
        x: 0,
        y: -629.6086250155709,
        w: 1700,
        h: 1558.0000074161264,
      },
      contentRect: { u0: 0, v0: 0, u1: 1, v1: 1 },
    },
  };
  Object.keys(EXPECT).forEach((name) => {
    const c = CASES[name];
    const implicit = fitCase(c);
    const explicit = fitCase(c, 'perspective');
    check(
      implicit.projection === 'perspective' &&
        explicit.projection === 'perspective' &&
        implicit.unitScale === sBase,
      'A2.' + name + ' 缺省/显式 perspective 同模式，unitScale=s(base.z)',
      'unitScale=' + implicit.unitScale
    );
    eq(
      'A3.' + name + ' 缺省调用逐值等于改动前基线',
      snap(implicit),
      EXPECT[name]
    );
    eq(
      'A4.' + name + ' 显式 perspective 与缺省逐值相同',
      snap(explicit),
      snap(implicit)
    );
  });

  const visExpect: Record<string, any> = {
    autoW169: {
      m1520: {
        left: -1993.4063963212434,
        right: 1925.4863963212433,
        bottom: -1102.1885979306994,
        top: 1102.1885979306994,
      },
      m1000: {
        left: -1323.0694712639759,
        right: 1255.1494712639758,
        bottom: -725.1240775859865,
        top: 725.1240775859865,
      },
      m100: {
        left: -162.87094712639762,
        right: 94.95094712639761,
        bottom: -72.51240775859866,
        top: 72.51240775859866,
      },
    },
    free169: {
      m1520: {
        left: -1301.8370799725692,
        right: 81.30155272477904,
        bottom: -100.85385863418162,
        top: 677.1616222580769,
      },
      m1000: {
        left: -868.0896578766901,
        right: 41.869968897880945,
        bottom: 111.5708824775121,
        top: 623.4231725382085,
      },
      m100: {
        left: -117.37296578766902,
        right: -26.377003110211906,
        bottom: 479.22908824775124,
        top: 530.4143172538209,
      },
    },
  };
  Object.keys(visExpect).forEach((name) => {
    const v = fitCase(CASES[name]);
    const got = {
      m1520: computeVisibleRectAtZ(v, -1520),
      m1000: computeVisibleRectAtZ(v, -1000),
      m100: computeVisibleRectAtZ(v, -100),
    };
    eq(
      'A5.' + name + ' computeVisibleRectAtZ 逐值等于改动前基线',
      got,
      visExpect[name]
    );
  });
}

/* ══════════════════════════════════════════════════════════════
 * B. 正交：常数 s / z 不改变屏幕尺寸 / 基准层映射不变 / camY 覆盖
 * ══════════════════════════════════════════════════════════════ */
console.log('\n── B. 正交：常数 s 与 z 无关 ──');
{
  const ortho = (name: string) => fitCase(CASES[name], 'orthographic');
  const w169 = ortho('autoW169');
  const h169 = ortho('autoH169');
  const free169 = ortho('free169');
  const free219 = ortho('free219');

  check(
    w169.projection === 'orthographic' &&
      w169.unitScale === sBase &&
      h169.unitScale === sBase &&
      free169.unitScale === sBase,
    'B1 正交 unitScale = 常数 s = 2·|base.z|·tan(fov/2)/designH，所有视图同值',
    'unitScale=' + w169.unitScale
  );

  [w169, h169, free169, free219].forEach((v, i) => {
    const zs = [-1520, -1480, -1000, -100, -1, 0];
    const rects = zs.map((z) => JSON.stringify(computeVisibleRectAtZ(v, z)));
    check(
      rects.every((r) => r === rects[0]),
      'B2.' + i + ' 正交 visibleRectAtZ 对任意 z 返回同一矩形',
      rects[0]
    );
  });

  // 基准层（z=base.z）的可见世界矩形与透视基准深度一致（只消除近大远小）
  const perspW169 = fitCase(CASES.autoW169, 'perspective');
  const visPerspBase = computeVisibleRectAtZ(perspW169, FIX_BASE.z);
  const visOrthoBase = computeVisibleRectAtZ(w169, FIX_BASE.z);
  const visPerspNear = computeVisibleRectAtZ(perspW169, -100);
  const visOrthoNear = computeVisibleRectAtZ(w169, -100);
  check(
    near(visPerspBase.left, visOrthoBase.left, 1e-9) &&
      near(visPerspBase.right, visOrthoBase.right, 1e-9) &&
      near(visPerspBase.bottom, visOrthoBase.bottom, 1e-9) &&
      near(visPerspBase.top, visOrthoBase.top, 1e-9),
    'B3 正交基准深度可见矩形 == 透视基准深度（基准层映射不变）',
    'persp=' +
      JSON.stringify(visPerspBase) +
      ' ortho=' +
      JSON.stringify(visOrthoBase)
  );
  check(
    !near(visPerspNear.left, visOrthoNear.left, 1e-3) &&
      near(visOrthoNear.left, visOrthoBase.left, 1e-9) &&
      near(visOrthoNear.top, visOrthoBase.top, 1e-9),
    'B4 正交近层不再按 |z| 缩放（visibleRectAtZ 恒定）；透视近层仍变',
    'perspNear.left=' +
      visPerspNear.left +
      ' orthoNear.left=' +
      visOrthoNear.left
  );

  // 正交可见世界矩形 ↔ 设计 viewRect 的换算（常数 s）
  const toWorld = (x: number, y: number) => ({
    x: CAMX + (x - W / 2) * sBase,
    y: (H / 2 - y) * sBase,
  });
  const vr = w169.viewRect;
  const wl = toWorld(vr.x, vr.y + vr.h); // 左下
  const wr = toWorld(vr.x + vr.w, vr.y); // 右上
  const visW = computeVisibleRectAtZ(w169, -999);
  check(
    near(visW.left, wl.x, 1e-9) &&
      near(visW.right, wr.x, 1e-9) &&
      near(visW.bottom, wl.y, 1e-9) &&
      near(visW.top, wr.y, 1e-9),
    'B5 正交 visibleRectAtZ ↔ 设计 viewRect 按常数 s 线性互算',
    JSON.stringify(visW) + ' vs ' + JSON.stringify({ wl, wr })
  );

  // designFrame.rectAtZ（原始设计画幅）正交恒定，透视随 z
  const dfOrtho1 = computeDesignFrameRectAtZ(
    'orthographic',
    -1520,
    1520,
    tanHalfDesign,
    AD,
    0
  );
  const dfOrtho2 = computeDesignFrameRectAtZ(
    'orthographic',
    -100,
    1520,
    tanHalfDesign,
    AD,
    0
  );
  const dfPersp1 = computeDesignFrameRectAtZ(
    'perspective',
    -1520,
    1520,
    tanHalfDesign,
    AD,
    0
  );
  const dfPersp2 = computeDesignFrameRectAtZ(
    'perspective',
    -100,
    1520,
    tanHalfDesign,
    AD,
    0
  );
  check(
    JSON.stringify(dfOrtho1) === JSON.stringify(dfOrtho2) &&
      near(dfOrtho1.left, -1959.4463963212436, 1e-9) &&
      near(dfOrtho1.bottom, -864.4616454358428, 1e-9) &&
      dfPersp1.left !== dfPersp2.left &&
      JSON.stringify(dfPersp1) === JSON.stringify(dfOrtho1),
    'B6 designFrame.rectAtZ：正交恒定（= 透视基准深度），透视随 z',
    JSON.stringify(dfOrtho1)
  );

  // 自适应正交 halfH 与常数 s、可见设计高一致
  check(
    near(w169.halfH, (W / (1920 / 1080) / 2) * sBase, 1e-9) &&
      near(h169.halfH, (H / 2) * sBase, 1e-9) &&
      near(w169.viewRect.w, W, 1e-9) &&
      near(w169.viewRect.h, W / (1920 / 1080), 1e-9) &&
      near(h169.viewRect.w, H * (1920 / 1080), 1e-9) &&
      near(h169.viewRect.h, H, 1e-9),
    'B7 正交自适应：width 锁可见宽=设计宽 / height 锁可见高=设计高，halfH=可见高/2×s'
  );

  // 覆盖 camY 用常数 halfH（近层在透视下只覆盖自身 |z| 窗口、正交下要盖住同一 halfH）
  const CAMY_FIX = computeFitBase(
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
        position: { x: 0, y: 200, z: -1000 },
        width: W * s1000,
        height: 1600,
        scale: 1,
      },
      { type: 'spine', position: { x: 0, y: 0, z: -500 }, scale: 1 },
    ] as any,
    H,
    FOV
  );
  const camOpts: CaseOpts = { fitAspect: 'width', vw: 1920, vh: 1080 };
  const camP = fitCase(camOpts, 'perspective', CAMY_FIX, 0, W, H, FOV);
  const camO = fitCase(camOpts, 'orthographic', CAMY_FIX, 0, W, H, FOV);
  // 正交层按锚点式 p'=cam+(p-cam)k 渲染 ⇒ 层相对相机的有效矩形与透视相同，
  // 垂直覆盖公式与透视同一套（camY 不再另算 190.19）
  check(
    near(camP.camY, 125.12407758598647, 1e-6) &&
      near(camO.camY, 125.12407758598647, 1e-6) &&
      near(camO.camY, camP.camY, 1e-12),
    'B8 垂直覆盖 camY：正交与透视同一套 camX/camY（都=125.124）；不再另算 190.19',
    'persp=' + camP.camY + ' ortho=' + camO.camY
  );
}

/* ══════════════════════════════════════════════════════════════
 * C. 正交露黑判定：fitAspect width/height × 16:9 / 21:9 / 4:3
 * ══════════════════════════════════════════════════════════════ */
console.log('\n── C. 正交露黑检测（逐边像素） ──');
{
  // 底图恰好覆盖设计画幅（宽=W·s、高=H·s，中心 world 0）
  const COVER_BASE = computeFitBase(
    [
      {
        type: 'texture',
        position: { x: 0, y: 0, z: -1520 },
        width: W * sBase,
        height: H * sBase,
        scale: 1,
      },
    ] as any,
    H,
    FOV
  );
  const leakOf = (
    proj: 'perspective' | 'orthographic',
    c: CaseOpts,
    base: any = COVER_BASE
  ) => {
    const v = fitCase(c, proj, base, 0, W, H, FOV);
    const l = computeLeak(base.cov, v, c.vw, c.vh, {
      l: -1,
      r: 1,
      b: -1,
      t: 1,
    });
    return { v, l, bad: Math.max(l.left, l.right, l.top, l.bottom) > 0.5 };
  };
  const COMBOS: {
    name: string;
    c: CaseOpts;
    want: { l: number; r: number; t: number; b: number; bad: boolean };
  }[] = [
    {
      name: 'width/16:9',
      c: { fitAspect: 'width', vw: 1920, vh: 1080 },
      want: { l: 0, r: 0, t: 116.470588, b: 116.470588, bad: true },
    },
    {
      name: 'width/21:9',
      c: { fitAspect: 'width', vw: 2560, vh: 1080 },
      want: { l: 0, r: 0, t: 0, b: 0, bad: false },
    },
    {
      name: 'width/4:3',
      c: { fitAspect: 'width', vw: 1024, vh: 768 },
      want: { l: 0, r: 0, t: 158.117647, b: 158.117647, bad: true },
    },
    {
      name: 'height/16:9',
      c: { fitAspect: 'height', vw: 1920, vh: 1080 },
      want: { l: 0, r: 0, t: 0, b: 0, bad: false },
    },
    {
      name: 'height/21:9',
      c: { fitAspect: 'height', vw: 2560, vh: 1080 },
      want: { l: 56, r: 56, t: 0, b: 0, bad: true },
    },
    {
      name: 'height/4:3',
      c: { fitAspect: 'height', vw: 1024, vh: 768 },
      want: { l: 0, r: 0, t: 0, b: 0, bad: false },
    },
  ];
  COMBOS.forEach(({ name, c, want }) => {
    const o = leakOf('orthographic', c);
    const p = leakOf('perspective', c);
    check(
      near(o.l.left, want.l, 1e-5) &&
        near(o.l.right, want.r, 1e-5) &&
        near(o.l.top, want.t, 1e-5) &&
        near(o.l.bottom, want.b, 1e-5) &&
        o.bad === want.bad,
      'C1.' + name + ' 正交露黑逐边像素 + bad 判定',
      JSON.stringify({
        l: +o.l.left.toFixed(4),
        r: +o.l.right.toFixed(4),
        t: +o.l.top.toFixed(4),
        b: +o.l.bottom.toFixed(4),
        bad: o.bad,
      })
    );
    // 单底图（基准层）时两种投影逐值一致
    check(
      near(o.l.left, p.l.left, 1e-9) &&
        near(o.l.right, p.l.right, 1e-9) &&
        near(o.l.top, p.l.top, 1e-9) &&
        near(o.l.bottom, p.l.bottom, 1e-9),
      'C2.' + name + ' 基准层单层：透视/正交露黑一致（基准映射不变）'
    );
  });

  // 近层（z=-1000，世界尺寸按其自身 z 的 s(z) 烘焙，覆盖设计画幅）：
  // 正交下渲染层会乘 k=|base.z|/|z| 回到基准平面 ⇒ 解析式露黑必须按有效矩形算，
  // 结果与透视一致（左右 0 / 上下 116.47），不再是未补偿时的四边 328。
  const makeNearBase = (nearZ: number) => {
    const sNear = (2 * Math.abs(nearZ) * tanHalfDesign) / H;
    return computeFitBase(
      [
        {
          type: 'texture',
          position: { x: 0, y: 0, z: -1520 },
          width: 100,
          height: 100,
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
  };
  const NEAR_BASE = makeNearBase(-1000);
  const NEAR_BASE_MOVED = makeNearBase(-1200);
  const cw169: CaseOpts = { fitAspect: 'width', vw: 1920, vh: 1080 };
  const nearP = leakOf('perspective', cw169, NEAR_BASE);
  const nearO = leakOf('orthographic', cw169, NEAR_BASE);
  check(
    near(nearP.l.left, 0, 1e-6) &&
      near(nearP.l.right, 0, 1e-6) &&
      near(nearP.l.top, 116.470588, 1e-5) &&
      near(nearP.l.bottom, 116.470588, 1e-5) &&
      near(nearO.l.left, 0, 1e-6) &&
      near(nearO.l.right, 0, 1e-6) &&
      near(nearO.l.top, 116.470588, 1e-5) &&
      near(nearO.l.bottom, 116.470588, 1e-5),
    'C3 近层 z=-1000：正交补偿后与透视一致（左右 0 / 上下 116.47；不再四边 328）',
    'persp=' + JSON.stringify(nearP.l) + ' ortho=' + JSON.stringify(nearO.l)
  );
  // 设计比例下「为覆盖设计画幅而做的近层」补偿后四边都不露黑
  const nearDesign = leakOf(
    'orthographic',
    { fitAspect: 'width', vw: W, vh: H },
    NEAR_BASE
  );
  check(
    nearDesign.l.left <= 1e-6 &&
      nearDesign.l.right <= 1e-6 &&
      nearDesign.l.top <= 1e-6 &&
      nearDesign.l.bottom <= 1e-6 &&
      nearDesign.bad === false,
    'C3b 设计比例 1700×750：正交近层补偿到基准平面后四边露黑 0',
    JSON.stringify(nearDesign.l)
  );
  const nearOMoved = leakOf('orthographic', cw169, NEAR_BASE_MOVED);
  const nearPMoved = leakOf('perspective', cw169, NEAR_BASE_MOVED);
  const rawW1000 = NEAR_BASE.cov[1].w;
  const rawW1200 = NEAR_BASE_MOVED.cov[1].w;
  check(
    near(rawW1000, W * s1000, 1e-9) &&
      !near(rawW1000, rawW1200, 1e-3) &&
      near(nearOMoved.l.left, nearO.l.left, 1e-9) &&
      near(nearOMoved.l.right, nearO.l.right, 1e-9) &&
      near(nearOMoved.l.top, nearO.l.top, 1e-9) &&
      near(nearOMoved.l.bottom, nearO.l.bottom, 1e-9) &&
      near(nearPMoved.l.left, nearP.l.left, 1e-9) &&
      near(nearPMoved.l.top, nearP.l.top, 1e-9),
    'C4 按各自 z 烘焙的同设计画幅近层（-1000→-1200）：补偿后两种投影覆盖都相同（原始世界尺寸不同）',
    'ortho=' +
      JSON.stringify(nearOMoved.l) +
      ' perspMoved=' +
      JSON.stringify(nearPMoved.l)
  );
}

/* ══════════════════════════════════════════════════════════════
 * D. 自由取景（frameRect + viewOffset）与相机/投影一致性
 * ══════════════════════════════════════════════════════════════ */
console.log('\n── D. 自由取景 / 离轴 viewOffset / 投影一致性 ──');
{
  const v = fitCase(CASES.free169, 'orthographic');
  const v2 = fitCase(CASES.free219, 'orthographic');
  check(
    JSON.stringify(v.displayRect) ===
      JSON.stringify({ x: 300, y: 81.25, w: 600, h: 337.5 }) &&
      JSON.stringify(v.viewRect) === JSON.stringify(v.displayRect) &&
      JSON.stringify(v.viewOffset) ===
        JSON.stringify({
          fullWidth: 1700,
          fullHeight: 1558.0000074161264,
          offsetX: 300,
          offsetY: 710.8586250155709,
          width: 600,
          height: 337.5,
        }) &&
      near(v.halfH, 1795.775, 1e-9) &&
      v.camX === -33.96 &&
      v.camY === 520.08,
    'D1 正交自由取景：frameRect 比例锁定 + 最大画幅参考相机 + viewOffset 逐值正确',
    JSON.stringify({
      viewRect: v.viewRect,
      viewOffset: v.viewOffset,
      halfH: v.halfH,
    })
  );
  check(
    JSON.stringify(v2.viewRect) ===
      JSON.stringify({ x: 900, y: 371.09375, w: 300, h: 126.5625 }) &&
      v2.viewOffset !== null &&
      JSON.stringify(v2.viewOffset) ===
        JSON.stringify({
          fullWidth: 1700,
          fullHeight: 1558.0000074161264,
          offsetX: 900,
          offsetY: 1000.7023750155709,
          width: 300,
          height: 126.5625,
        }) &&
      near(v2.camX, v.camX, 1e-9) &&
      near(v2.camY, v.camY, 1e-9) &&
      near(v2.halfH, v.halfH, 1e-9),
    'D2 不同显示矩形只改 viewOffset/viewRect，正交参考相机位置与半高恒定（只裁剪不视差）'
  );

  // projectFramePointToViewport / projectFrameRectToViewport
  const pCenter = projectFramePointToViewport(600, 250, v.viewRect);
  const pTL = projectFramePointToViewport(300, 81.25, v.viewRect);
  const pBR = projectFramePointToViewport(900, 418.75, v.viewRect);
  const rectView = projectFrameRectToViewport(v.displayRect, v.viewRect);
  check(
    near(pCenter.u, 0.5, 1e-12) &&
      near(pCenter.v, 0.5, 1e-12) &&
      near(pTL.u, 0, 1e-12) &&
      near(pTL.v, 0, 1e-12) &&
      near(pBR.u, 1, 1e-12) &&
      near(pBR.v, 1, 1e-12) &&
      JSON.stringify(rectView) ===
        JSON.stringify({ u0: 0, v0: 0, u1: 1, v1: 1 }),
    'D3 正交自由取景 projectFramePoint/RectToViewport：中心/四角/整幅映射正确',
    JSON.stringify({ pCenter, pTL, pBR, rectView })
  );
  // 任意设计点（含缩放后的取景窗口内）
  const pts = [
    { x: 300, y: 81.25 },
    { x: 450, y: 180 },
    { x: 750, y: 350 },
    { x: 900, y: 418.75 },
  ];
  check(
    pts.every((p) => {
      const q = projectFramePointToViewport(p.x, p.y, v.viewRect);
      return (
        near(q.u, (p.x - 300) / 600, 1e-12) &&
        near(q.v, (p.y - 81.25) / 337.5, 1e-12)
      );
    }),
    'D4 正交自由取景线性投影（设计 px → 视口 u/v）'
  );

  // THREE.OrthographicCamera + applyCameraFit：世界点（含不同 z）投影 == viewRect 投影
  const projectViaCamera = (
    view: FitViewMetrics,
    designX: number,
    designY: number,
    worldZ: number
  ) => {
    const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 5000);
    applyCameraFit(cam, view);
    cam.position.z = 0;
    cam.updateMatrixWorld();
    const wx = view.camX + (designX - W / 2) * view.unitScale;
    const wy = (H / 2 - designY) * view.unitScale;
    const p = new THREE.Vector3(wx, wy, worldZ).project(cam);
    return { u: (p.x + 1) / 2, v: (1 - p.y) / 2 };
  };
  let camOk = true;
  let camDetail = '';
  [
    v,
    v2,
    fitCase(CASES.autoW169, 'orthographic'),
    fitCase(CASES.autoH169, 'orthographic'),
  ].forEach((view, vi) => {
    [-1520, -1000, -100, -1].forEach((z) => {
      pts.forEach((p) => {
        const camP = projectViaCamera(view, p.x, p.y, z);
        const exp = projectFramePointToViewport(p.x, p.y, view.viewRect);
        if (!near(camP.u, exp.u, 1e-9) || !near(camP.v, exp.v, 1e-9)) {
          camOk = false;
          camDetail =
            'view#' +
            vi +
            ' z=' +
            z +
            ' pt=' +
            JSON.stringify(p) +
            ' cam=' +
            JSON.stringify(camP) +
            ' exp=' +
            JSON.stringify(exp);
        }
      });
    });
  });
  check(
    camOk,
    'D5 applyCameraFit(OrthographicCamera) 与 projectFramePointToViewport 同解（任意 z 同屏幕位置）',
    camDetail
  );

  // orthoFrustumOf：自适应 = 视口比例；自由 = viewOffset fullWidth/fullHeight
  const fAuto = orthoFrustumOf(fitCase(CASES.autoW169, 'orthographic'));
  const fFree = orthoFrustumOf(v);
  check(
    near(fAuto.left, -fAuto.right, 1e-9) &&
      near(fAuto.top, fAuto.right / (1920 / 1080), 1e-9) &&
      fAuto.aspect === 1920 / 1080 &&
      near(fFree.top, v.halfH, 1e-9) &&
      near(fFree.right, v.halfH * (1700 / 1558.0000074161264), 1e-9) &&
      near(fFree.aspect, 1700 / 1558.0000074161264, 1e-12),
    'D6 orthoFrustumOf：自适应用视口比例 / 自由取景用最大画幅参考比例',
    JSON.stringify({ fAuto, fFree })
  );

  // 透视 applyCameraFit 仍按旧行为（fov/aspect/viewOffset）
  const pv = fitCase(CASES.free169, 'perspective');
  const pcam = new THREE.PerspectiveCamera(1, 1, 1, 5000);
  applyCameraFit(pcam, pv);
  check(
    pcam.fov === pv.fov &&
      pcam.position.x === pv.camX &&
      pcam.position.y === pv.camY &&
      !!pcam.view &&
      pcam.view.enabled === true &&
      pcam.view.fullWidth === 1700 &&
      pcam.view.fullHeight === 1558.0000074161264 &&
      pcam.view.offsetX === 300 &&
      pcam.view.offsetY === 710.8586250155709 &&
      pcam.view.width === 600 &&
      pcam.view.height === 337.5,
    'D7 透视 applyCameraFit 保持旧行为（fov/position/viewOffset）'
  );

  // applyCameraFit 不把 v.fov 写进正交相机（配置 fov 已在 computeFitView 里作为 s 的标定来源）
  const oc = fitCase(CASES.autoW169, 'orthographic');
  const camA = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 5000);
  const camB = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 5000);
  applyCameraFit(camA, oc);
  applyCameraFit(camB, { ...oc, fov: 123.456 });
  check(
    JSON.stringify(camA.projectionMatrix.elements) ===
      JSON.stringify(camB.projectionMatrix.elements) &&
      (camA as unknown as { fov?: number }).fov === undefined,
    'D9 applyCameraFit 不把 v.fov 写进正交相机（投影矩阵与记录值 v.fov 无关；配置 fov 仍标定 s，见 D10）'
  );

  // 配置 fov 在正交下仍是 s 的标定来源（不是「忽略 fov」：改它会经 s 改变世界映射）
  const ocFov75 = fitCase(
    CASES.autoW169,
    'orthographic',
    FIX_BASE,
    CAMX,
    W,
    H,
    75
  );
  const s75 = (2 * 1520 * Math.tan((75 * Math.PI) / 360)) / H;
  check(
    near(ocFov75.unitScale, s75, 1e-9) &&
      !near(ocFov75.unitScale, oc.unitScale, 1e-3) &&
      near(ocFov75.viewRect.w, oc.viewRect.w, 1e-9) &&
      near(ocFov75.viewRect.h, oc.viewRect.h, 1e-9) &&
      !near(
        computeVisibleRectAtZ(ocFov75, -1000).top,
        computeVisibleRectAtZ(oc, -1000).top,
        1e-3
      ),
    'D10 正交下 fov 仍是 s 的标定来源：fov 75 改变 unitScale 与可见世界矩形（设计 viewRect 不变）',
    `sBase=${oc.unitScale} s75=${ocFov75.unitScale}`
  );

  // maxFrameRectOf 两种投影共用（正交常数 s 就是基准深度换算）
  const fb = maxFrameRectOf({
    width: W,
    height: H,
    fov: FOV,
    cameraX: CAMX,
    meshes: FIX_MESHES as any,
  });
  check(
    JSON.stringify(fb) === JSON.stringify(v.frameBounds),
    'D8 maxFrameRectOf（最底层 texture ∪ 设计画布）与正交 frameBounds 一致',
    JSON.stringify(fb)
  );
}

/* ══════════════════════════════════════════════════════════════
 * E. 投影桥：投影模式 + 常数缩放
 * ══════════════════════════════════════════════════════════════ */
console.log('\n── E. 投影桥（粒子运行时 #5 输入） ──');
{
  // 未调用 initScene 时默认值（模块初始化态）
  check(
    getProjection() === 'perspective' && getUnitScale() === null,
    'E1 投影桥缺省态：getProjection()=perspective / getUnitScale()=null',
    'projection=' + getProjection() + ' unitScale=' + getUnitScale()
  );
  const p = fitCase(CASES.autoW169, 'perspective');
  const o = fitCase(CASES.autoW169, 'orthographic');
  eq(
    'E2 透视投影桥：projection=perspective，unitScale=null（无常数缩放）',
    projectionBridgeOf(p),
    { projection: 'perspective', unitScale: null }
  );
  eq(
    'E3 正交投影桥：projection=orthographic，unitScale=s(base.z)',
    projectionBridgeOf(o),
    { projection: 'orthographic', unitScale: sBase }
  );
  check(
    p.unitScale === sBase && o.unitScale === sBase,
    'E4 FitViewMetrics.unitScale 两种模式都是基准深度 s(base.z)（正交=常数 s）',
    'p=' + p.unitScale + ' o=' + o.unitScale
  );
  // 两种模式相同 viewRect 形状，但正交可见世界矩形恒定、透视随 z
  check(
    getProjection() === 'perspective' && getUnitScale() === null,
    'E5 纯函数测试不污染模块级桥状态（仍为缺省）'
  );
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
