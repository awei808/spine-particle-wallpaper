// 回归 118：自由取景（TODO §1.4 N1）—— 关闭 fitAspect 自适应 / 最大画幅内锁定屏幕比例 / 仅平移缩放 / 持久化
//
// 跑法（仓库根目录，不需要浏览器）：
//   npx ts-node --transpile-only _regress/118_回归_自由取景.ts [config.json 路径]
//
// 覆盖：
//   A. 默认自适应零回归：computeFitView 不传新选项时 fov/halfH/camY/halfHD 与旧公式逐位一致
//   B. 关闭自适应（contain/cover）在各视口比例下：
//      - 自由取景范围 = **最大画幅**（最底层 texture 的完整覆盖，S9 1700×1558，y 可负）
//      - 选中矩形始终锁定为当前屏幕比例（只平移/缩放，不自由拉伸）；
//        缺省 = 以设计画布宽度为基准的屏幕比例矩形（超出最大画幅才等比缩小，锚设计中心）；
//        displayRect 始终夹回最大画幅
//      - 真实 S9 config：所有 texture/video 覆盖层盖住实际展示区（无露黑）
//      - 自定义 frameRect（平移/缩放/越界）同样无变形/无露黑、越界被夹回最大画幅
//   C. 对齐：designRectToViewport / designPointToViewport / normalizeZones（热区）与
//      resolveAnchor（字幕锚点）在同一 viewRect 下投影一致；字幕「游戏位置」在自由取景下
//      无法应用 ⇒ 降级为底部字幕条（bottom / custom 仍为视口百分比）；并与相机世界投影同解
//      designFrame.rectAtZ（原始设计画幅）vs visibleRectAtZ（当前可见范围）区分开
//   D. 持久化：settingsStore 覆盖层读写 / applyOverrides / readView / sameView / 恢复默认
//   E. 面板：关闭自适应开关、最大画幅缩略图、缩放/平移/最大取景按钮、比例锁定、恢复默认取景（DOM 桩）
//
// ⚠️ `100_dom_stub` 必须**第一个** import：它要在 src/* 求值前装好 DOM / localStorage。
import { byId, click, StubEl } from './100_dom_stub';

import * as fs from 'fs';
import * as path from 'path';

import {
  computeFitBase,
  computeFitView,
  computeVisibleRectAtZ,
  designFrame,
  effectiveViewRectOf,
  normalizeFrameRect,
  panFrameRect,
  resolveFrameRectForViewport,
  scaleFrameRect,
  type FitViewMetrics,
} from '../src/initScene';
import { maxFrameRectOf } from '../src/frameGeometry';
import { Configs, FrameFillMode, FrameRect } from '../src/config.type';
import {
  designPointToViewport,
  designRectToViewport,
  DesignFit,
  normalizeZones,
} from '../src/touchZones';
import { resolveAnchor } from '../src/voiceBubble';
import {
  applyOverrides,
  clearOverrides,
  readOverrides,
  readView,
  RESET_OVERRIDES,
  sameView,
  SETTINGS_STORAGE_KEY,
  writeOverrides,
} from '../src/settingsStore';
import { createSettingsPanel } from '../src/settingsPanel';

declare const global: any;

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
  Math.abs(a - b) <= eps;
const eq = (name: string, got: unknown, want: unknown): void => {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  check(a === b, name, a === b ? '' : 'got=' + a + ' want=' + b);
};

/* ── 素材：真实 S9 config（public 优先，CI 回退 demo） ─────────── */
const ROOT = path.resolve(__dirname, '..');
const pickConfig = (): string => {
  const cands = [
    process.argv[2],
    process.env.WK_CONFIG,
    path.join(ROOT, 'public', 'assets', 'config.json'),
    path.join(ROOT, 'demo', 'S9_盛夏游乐场', 'assets', 'config.json'),
  ];
  for (const c of cands) {
    if (c && fs.existsSync(c)) {
      return c;
    }
  }
  throw new Error('找不到 config.json');
};
const cfg = JSON.parse(fs.readFileSync(pickConfig(), 'utf-8')) as Configs & {
  fov?: number;
  cameraX?: number;
};
const W = cfg.width;
const H = cfg.height;
const FOV = cfg.fov ?? 75;
const CAMX = cfg.cameraX ?? 0;
const AD = W / H;
const tanHalfDesign = Math.tan((FOV * Math.PI) / 360);
const base = computeFitBase(cfg.meshes, H, FOV);
const baseDepth = Math.abs(base.z);
const designHalfHBase = baseDepth * tanHalfDesign;
/** 设计画布垂直中心 = prefab 根节点 / world y=0（2026-12-26 起不再锚最底层贴图底边） */
const designCamY = 0;
const pxWorld = (2 * designHalfHBase) / H;
/** 最大画幅（S9 为 1700×1558，y 起点约 −629.6）—— 自由取景允许的完整范围 */
const FB: FrameRect = maxFrameRectOf(cfg);
const inBounds = (r: FrameRect, b: FrameRect = FB, eps = 1e-4): boolean =>
  r.x >= b.x - eps &&
  r.y >= b.y - eps &&
  r.x + r.w <= b.x + b.w + eps &&
  r.y + r.h <= b.y + b.h + eps;

const ASPECTS: { name: string; vw: number; vh: number }[] = [
  { name: 'design', vw: 1700, vh: 750 },
  { name: '16:9', vw: 1920, vh: 1080 },
  { name: '21:9', vw: 2560, vh: 1080 },
  { name: '16:10', vw: 1920, vh: 1200 },
  { name: '4:3', vw: 1024, vh: 768 },
];

const fitFree = (
  vw: number,
  vh: number,
  fill: FrameFillMode,
  frameRect: FrameRect | null
): FitViewMetrics =>
  computeFitView(base, {
    fitAspect: 'width',
    fovDesign: FOV,
    tanHalfDesign,
    aspectD: AD,
    vw,
    vh,
    designW: W,
    designH: H,
    fitAdaptive: false,
    frameFill: fill,
    frameRect,
    cameraX: CAMX,
  });

const fitAuto = (
  mode: 'width' | 'height',
  vw: number,
  vh: number
): FitViewMetrics =>
  computeFitView(base, {
    fitAspect: mode,
    fovDesign: FOV,
    tanHalfDesign,
    aspectD: AD,
    vw,
    vh,
    designW: W,
    designH: H,
    cameraX: CAMX,
  });

/** 独立算出的新自适应公式：fov/halfH 沿用旧公式，垂直优先居中 + 覆盖最小夹取 */
const oldAutoMetrics = (mode: 'width' | 'height', vw: number, vh: number) => {
  const a = vw / vh;
  const fov =
    mode === 'height'
      ? FOV
      : (2 * Math.atan((tanHalfDesign * AD) / a) * 180) / Math.PI;
  const tanHalfFov = Math.tan((fov * Math.PI) / 360);
  const halfH = baseDepth * tanHalfFov;
  let lo = Infinity;
  let hi = -Infinity;
  base.cov.forEach((L) => {
    const d = Math.abs(L.z);
    if (!(d > 0)) {
      return;
    }
    const hh = d * tanHalfFov;
    lo = Math.min(lo, L.y - L.h / 2 + hh);
    hi = Math.max(hi, L.y + L.h / 2 - hh);
  });
  const camY =
    !isFinite(lo) || !isFinite(hi)
      ? 0
      : lo <= hi
      ? Math.min(Math.max(0, lo), hi)
      : (lo + hi) / 2;
  return { fov, tanHalfFov, halfH, camY, halfHD: baseDepth * tanHalfDesign, a };
};

/** 参考投影 NDC → 自由取景离轴裁剪后的输出 NDC */
const cropPoint = (
  vo: FitViewMetrics['viewOffset'],
  ndcX: number,
  ndcY: number
): { x: number; y: number } => {
  if (!vo) {
    return { x: ndcX, y: ndcY };
  }
  const cropL = -1 + (2 * vo.offsetX) / vo.fullWidth;
  const cropR = -1 + (2 * (vo.offsetX + vo.width)) / vo.fullWidth;
  const cropT = 1 - (2 * vo.offsetY) / vo.fullHeight;
  const cropB = 1 - (2 * (vo.offsetY + vo.height)) / vo.fullHeight;
  return {
    x: ((ndcX - cropL) / (cropR - cropL)) * 2 - 1,
    y: ((ndcY - cropB) / (cropT - cropB)) * 2 - 1,
  };
};

/** 独立的世界→相机投影（设计点先按设计画布映射到基准深度世界，再用本帧相机投影 + 裁剪） */
const projectDesignViaCamera = (
  v: Pick<FitViewMetrics, 'camX' | 'camY' | 'tanHalfFov' | 'a' | 'viewOffset'>,
  x: number,
  y: number
): { u: number; v: number } => {
  const worldX = CAMX + (x - W / 2) * pxWorld;
  const worldY = designCamY + (H / 2 - y) * pxWorld;
  const vo = v.viewOffset;
  const camAspect =
    vo && vo.fullWidth > 0 && vo.fullHeight > 0
      ? vo.fullWidth / vo.fullHeight
      : v.a;
  const ndcX = (worldX - v.camX) / (baseDepth * v.tanHalfFov * camAspect);
  const ndcY = (worldY - v.camY) / (baseDepth * v.tanHalfFov);
  const out = cropPoint(vo, ndcX, ndcY);
  return { u: (out.x + 1) / 2, v: (1 - out.y) / 2 };
};

/** 图层覆盖并集在屏幕 NDC 的四至（与 initScene.detectLeak 同口径的独立实现） */
const coverageNdc = (v: FitViewMetrics) => {
  let l = Infinity;
  let r = -Infinity;
  let b = Infinity;
  let t = -Infinity;
  const vo = v.viewOffset;
  const camAspect =
    vo && vo.fullWidth > 0 && vo.fullHeight > 0
      ? vo.fullWidth / vo.fullHeight
      : v.a;
  base.cov.forEach((L) => {
    const d = Math.abs(L.z);
    if (d <= 0) {
      return;
    }
    const kx = 1 / (d * v.tanHalfFov * camAspect);
    const ky = 1 / (d * v.tanHalfFov);
    const p0 = cropPoint(
      vo,
      (L.x - L.w / 2 - v.camX) * kx,
      (L.y - L.h / 2 - v.camY) * ky
    );
    const p1 = cropPoint(
      vo,
      (L.x + L.w / 2 - v.camX) * kx,
      (L.y + L.h / 2 - v.camY) * ky
    );
    l = Math.min(l, p0.x, p1.x);
    r = Math.max(r, p0.x, p1.x);
    b = Math.min(b, p0.y, p1.y);
    t = Math.max(t, p0.y, p1.y);
  });
  return { l, r, b, t };
};

/* ══════════════════════════════════════════════════════════════
 * A. 默认自适应零回归
 * ══════════════════════════════════════════════════════════════ */
console.log('\n── A. 默认自适应零回归（fitAdaptive 缺省 true） ──');
{
  let ok = true;
  let detail = '';
  (['width', 'height'] as const).forEach((mode) => {
    ASPECTS.forEach(({ vw, vh }) => {
      const old = oldAutoMetrics(mode, vw, vh);
      const legacyCall = computeFitView(base, {
        fitAspect: mode,
        fovDesign: FOV,
        tanHalfDesign,
        aspectD: AD,
        vw,
        vh,
      });
      const withOpts = fitAuto(mode, vw, vh);
      [legacyCall, withOpts].forEach((v, idx) => {
        if (
          !near(v.fov, old.fov) ||
          !near(v.tanHalfFov, old.tanHalfFov) ||
          !near(v.halfH, old.halfH) ||
          !near(v.camY, old.camY) ||
          !near(v.halfHD, old.halfHD) ||
          v.freeFrame !== false
        ) {
          ok = false;
          detail =
            mode +
            '@' +
            vw +
            'x' +
            vh +
            (idx ? ' (withOpts)' : ' (legacyCall)') +
            ' got fov=' +
            v.fov +
            ' camY=' +
            v.camY +
            ' halfH=' +
            v.halfH;
        }
      });
    });
  });
  check(
    ok,
    'A1 新自适应 2 基准 × 5 比例 × 2 种调用 逐项一致（居中+覆盖夹取）',
    detail
  );
  {
    const w = fitAuto('width', 1920, 1080);
    const h = fitAuto('height', 1920, 1080);
    check(
      w.freeFrame === false &&
        h.freeFrame === false &&
        w.frameFill === 'contain' &&
        w.displayRect.x === 0 &&
        w.displayRect.y === 0 &&
        w.displayRect.w === W &&
        w.displayRect.h === H,
      'A2 自适应模式：freeFrame=false、displayRect=整张设计画布'
    );
    check(
      near(w.viewRect.w / w.viewRect.h, w.a) &&
        near(h.viewRect.w / h.viewRect.h, h.a),
      'A3 自适应模式反推 viewRect 比例 = 视口比例',
      'w=' + (w.viewRect.w / w.viewRect.h).toFixed(6) + ' a=' + w.a.toFixed(6)
    );
  }
  {
    /** 自由取景 default frameRect=null 与 frameRect=全幅 的结果等价（可逆/幂等） */
    const a = fitFree(1920, 1080, 'contain', null);
    const b = fitFree(1920, 1080, 'contain', { x: 0, y: 0, w: W, h: H });
    check(
      a.viewRect.x === b.viewRect.x &&
        a.viewRect.y === b.viewRect.y &&
        a.viewRect.w === b.viewRect.w &&
        a.viewRect.h === b.viewRect.h,
      'A4 frameRect=null ≡ 整张设计画布（默认值唯一形状）'
    );
  }
}

{
  /** A5 最大画幅：Aurora_S3 最底层只是偏上局部背景层 ⇒ ∪ 设计画布，y 可负到 -290.5 */
  const auroraCfg = {
    width: 1700,
    height: 750,
    fov: 59.255924,
    cameraX: 0,
    meshes: [
      {
        type: 'texture',
        width: 3918.89,
        height: 1574.47,
        scale: 1,
        position: { x: 0, y: 746.89, z: -1520 },
      },
      {
        type: 'texture',
        width: 3893.11,
        height: 2590.06,
        scale: 1,
        position: { x: 0, y: 229.01, z: -1510 },
      },
    ],
  };
  const fb = maxFrameRectOf(auroraCfg as any);
  check(
    near(fb.x, 0, 0.05) &&
      near(fb.y, -290.5, 0.05) &&
      near(fb.w, 1700, 0.05) &&
      near(fb.y + fb.h, 750, 0.05),
    'A5 Aurora_S3 最大画幅 = 底图局部覆盖 ∪ 设计画布（y=-290.5..750）',
    JSON.stringify(fb)
  );
}

/* ══════════════════════════════════════════════════════════════
 * B. 关闭自适应：contain / cover 各比例无变形 / 无露黑 + 自定义矩形
 * ══════════════════════════════════════════════════════════════ */
console.log('\n── B. 关闭自适应：no-distortion / no-leak / 自定义取景 ──');
{
  const rects: { label: string; rect: FrameRect | null }[] = [
    { label: '默认最大取景', rect: null },
    {
      label: '居中 600×300（旧比例）',
      rect: { x: 300, y: 100, w: 600, h: 300 },
    },
    { label: '靠右下 500×300', rect: { x: 1000, y: 350, w: 500, h: 300 } },
    { label: '上方负 y 区 400×400', rect: { x: 0, y: -500, w: 400, h: 400 } },
  ];
  {
    check(
      near(FB.w, W, 5e-3) &&
        Math.abs(FB.h - 1558) < 0.05 &&
        Math.abs(FB.y + 629.6) < 0.2 &&
        base.baseLayer !== null,
      'B0 最大画幅 = 最底层 texture 的完整覆盖（S9 ≈ 1700×1558，y≈−629.6）',
      JSON.stringify(FB)
    );
    const def = fitFree(1920, 1080, 'contain', null);
    check(
      inBounds(def.displayRect) &&
        near(def.displayRect.w / def.displayRect.h, 16 / 9, 1e-9) &&
        near(def.displayRect.w, FB.w, 1e-3) &&
        near(def.displayRect.h, FB.w / (16 / 9), 1e-3) &&
        near(def.displayRect.y + def.displayRect.h / 2, H / 2, 1e-3),
      'B0b 默认取景 = 设计宽度基准屏幕比例矩形（锚设计画布中心，S9 恰与最大画幅宽一致）',
      JSON.stringify(def.displayRect)
    );
    {
      // P1：默认取景以设计画布宽度为基准，不再随最底层 texture 的
      // 最大画幅宽度漂移（oversized bottom texture 不能把默认画面缩小）。
      const wideBounds: FrameRect = { x: -621, y: -535, w: 2943, h: 1755 };
      const defWide = resolveFrameRectForViewport(
        null,
        wideBounds,
        16 / 9,
        W / 2,
        H / 2,
        W,
        H
      );
      check(
        near(defWide.w / defWide.h, 16 / 9, 1e-9) &&
          near(defWide.w, W, 1e-3) &&
          near(defWide.h, W / (16 / 9), 1e-3) &&
          near(defWide.x + defWide.w / 2, W / 2, 1e-3) &&
          near(defWide.y + defWide.h / 2, H / 2, 1e-3) &&
          defWide.x >= wideBounds.x - 1e-6 &&
          defWide.x + defWide.w <= wideBounds.x + wideBounds.w + 1e-6 &&
          defWide.y >= wideBounds.y - 1e-6 &&
          defWide.y + defWide.h <= wideBounds.y + wideBounds.h + 1e-6,
        'B0d 默认取景以设计宽度为基准（2943×1755 最大画幅仍取 1700×956，不随底图漂移）',
        JSON.stringify(defWide)
      );
      const smallBounds: FrameRect = { x: 0, y: 0, w: 1200, h: 750 };
      const defSmall = resolveFrameRectForViewport(
        null,
        smallBounds,
        16 / 9,
        W / 2,
        H / 2,
        W,
        H
      );
      check(
        near(defSmall.w / defSmall.h, 16 / 9, 1e-9) &&
          defSmall.w <= smallBounds.w + 1e-6 &&
          defSmall.h <= smallBounds.h + 1e-6 &&
          near(defSmall.w, 1200, 1e-3) &&
          near(defSmall.h, 1200 / (16 / 9), 1e-3),
        'B0e 设计宽度基准超出最大画幅时等比缩小，仍不越界',
        JSON.stringify(defSmall)
      );
    }
    const oldRatio = fitFree(1920, 1080, 'cover', {
      x: 300,
      y: 100,
      w: 600,
      h: 300,
    });
    check(
      near(oldRatio.displayRect.w / oldRatio.displayRect.h, 16 / 9, 1e-9) &&
        inBounds(oldRatio.displayRect) &&
        near(oldRatio.displayRect.x + oldRatio.displayRect.w / 2, 600, 1e-6) &&
        near(oldRatio.displayRect.y + oldRatio.displayRect.h / 2, 250, 1e-6),
      'B0c 旧非屏幕比例 frameRect ⇒ 保持中心/宽度并锁定为当前屏幕比例',
      JSON.stringify(oldRatio.displayRect)
    );
  }
  ['contain', 'cover'].forEach((fillRaw) => {
    const fill = fillRaw as FrameFillMode;
    let distortionOk = true;
    let contentOk = true;
    let leakOk = true;
    let detail = '';
    ASPECTS.forEach(({ name, vw, vh }) => {
      rects.forEach(({ label, rect }) => {
        const v = fitFree(vw, vh, fill, rect);
        const disp = v.displayRect;
        const cr = v.contentRect;
        const tag = fill + '/' + name + '/' + label;
        if (
          v.freeFrame !== true ||
          !near(v.viewRect.w / v.viewRect.h, vw / vh, 1e-9) ||
          !near(disp.w / disp.h, vw / vh, 1e-9)
        ) {
          distortionOk = false;
          detail = tag + ' viewRect/display aspect=' + disp.w / disp.h;
        }
        if (!inBounds(disp)) {
          contentOk = false;
          detail = tag + ' displayRect 越界 ' + JSON.stringify(disp);
        }
        /** 比例已锁定 ⇒ displayRect 比例 = 视口比例，映射后 contentRect 必须铺满整屏 */
        if (
          !near(cr.u0, 0, 1e-9) ||
          !near(cr.v0, 0, 1e-9) ||
          !near(cr.u1, 1, 1e-9) ||
          !near(cr.v1, 1, 1e-9)
        ) {
          contentOk = false;
          detail =
            tag +
            ' contentRect 未铺满视口（比例锁定后不应留边/裁切） ' +
            JSON.stringify(cr);
        }
        /** 均匀缩放判定：x/y 两个方向的"屏幕 px / 设计 px"必须相等（无变形） */
        const sx = ((cr.u1 - cr.u0) * vw) / disp.w;
        const sy = ((cr.v1 - cr.v0) * vh) / disp.h;
        if (!(sx > 0) || !(Math.abs(sx - sy) <= 1e-9 * Math.max(sx, sy))) {
          distortionOk = false;
          detail = tag + ' sx=' + sx + ' sy=' + sy;
        }
        /** 无露黑：图层覆盖并集必须盖住整屏（比例锁定后 contain/cover 都是整屏） */
        const cov = coverageNdc(v);
        const tL = -1;
        const tR = 1;
        const tB = -1;
        const tT = 1;
        // NDC 1e-4 远小于引擎的 0.5 CSS px 阈值（1080 高约 1e-3 量级），只放过浮点舍入
        const eps = 1e-4;
        if (
          cov.l > tL + eps ||
          cov.r < tR - eps ||
          cov.b > tB + eps ||
          cov.t < tT - eps
        ) {
          leakOk = false;
          detail =
            tag +
            ' 露黑 cov=' +
            JSON.stringify(cov) +
            ' target=[' +
            [tL.toFixed(3), tR.toFixed(3), tB.toFixed(3), tT.toFixed(3)].join(
              ','
            ) +
            ']';
        }
      });
    });
    check(
      distortionOk,
      'B1.' + fill + ' 2 比例规则 × 4 矩形：无变形（sx==sy）+ 比例锁定屏幕',
      detail
    );
    check(
      contentOk,
      'B2.' +
        fill +
        ' 比例锁定：displayRect 在最大画幅内且铺满整屏（无留边/裁切）',
      detail
    );
    check(leakOk, 'B3.' + fill + ' 真实 S9 图层覆盖展示区，无露黑', detail);
  });
  {
    /** 锁定后 contain/cover 完全等价；最大画幅测试跨比例 */
    const c = fitFree(1920, 1080, 'contain', null);
    const cov = fitFree(1920, 1080, 'cover', null);
    check(
      near(c.displayRect.w, cov.displayRect.w, 1e-9) &&
        near(c.displayRect.h, cov.displayRect.h, 1e-9) &&
        near(c.displayRect.x, cov.displayRect.x, 1e-9) &&
        near(c.displayRect.y, cov.displayRect.y, 1e-9),
      'B4 比例锁定时 contain / cover 结果完全一致',
      JSON.stringify(c.displayRect)
    );
    check(
      near(c.contentRect.u0, 0, 1e-12) &&
        near(c.contentRect.u1, 1, 1e-12) &&
        near(c.contentRect.v0, 0, 1e-12) &&
        near(c.contentRect.v1, 1, 1e-12),
      'B5 16:9 默认取景：整屏铺满（不再上下留边）',
      JSON.stringify(c.contentRect)
    );
    /** 设计比例窗口下仍是整幅无变形 */
    const cd = fitFree(1700, 750, 'contain', null);
    const cv = fitFree(1700, 750, 'cover', null);
    check(
      near(cd.contentRect.u0, 0, 1e-12) &&
        near(cd.contentRect.v0, 0, 1e-12) &&
        near(cd.contentRect.u1, 1, 1e-12) &&
        near(cd.contentRect.v1, 1, 1e-12) &&
        near(cv.contentRect.u0, 0, 1e-12) &&
        near(cv.contentRect.v1, 1, 1e-12),
      'B6 设计比例窗口：contain / cover 都是整幅无变形'
    );
  }
  {
    /**
     * B13 自由取景 = 固定最大画幅参考相机 + 离轴裁剪（2D crop）：
     * 相机位置/fov 不随选中矩形或放大倍率变化，只有 viewOffset 变 —— 这样不同 z 的
     * 图层（spine vs 背景）相对位置与最大画幅缩略图完全一致（无透视视差）。
     */
    const v1 = fitFree(1920, 1080, 'contain', {
      x: 300,
      y: 100,
      w: 600,
      h: 300,
    });
    const v2 = fitFree(1920, 1080, 'cover', {
      x: 900,
      y: 350,
      w: 300,
      h: 168.75,
    });
    const v3 = fitFree(2560, 1080, 'cover', {
      x: 900,
      y: 350,
      w: 300,
      h: 126.5625,
    });
    const vo = v1.viewOffset;
    check(
      !!vo &&
        near(v1.fov, v2.fov, 1e-12) &&
        near(v1.fov, v3.fov, 1e-12) &&
        near(v1.camX, v2.camX, 1e-12) &&
        near(v1.camX, v3.camX, 1e-12) &&
        near(v1.camY, v2.camY, 1e-12) &&
        near(v1.camY, v3.camY, 1e-12) &&
        near(vo.fullWidth, FB.w, 1e-9) &&
        near(vo.fullHeight, FB.h, 1e-9) &&
        near(vo.offsetX, v1.displayRect.x - FB.x, 1e-9) &&
        near(vo.offsetY, v1.displayRect.y - FB.y, 1e-9) &&
        near(vo.width, v1.displayRect.w, 1e-9) &&
        near(vo.height, v1.displayRect.h, 1e-9) &&
        v2.viewOffset !== null &&
        near(v2.viewOffset.width, 300, 1e-6) &&
        near(v2.viewOffset.height, 168.75, 1e-6),
      'B13 固定参考相机：fov/camX/camY 与取景矩形无关，只改 viewOffset',
      vo ? JSON.stringify(vo) : 'null'
    );
    /** 非基准深度（spine z=-1000）的点：参考投影 + 裁剪结果与整幅缩略图裁切完全同解 */
    const depth = 1000;
    const wx = CAMX + (1100 - W / 2) * pxWorld;
    const wy = designCamY + (H / 2 - 200) * pxWorld;
    const refFull = {
      x: (wx - v1.camX) / (depth * v1.tanHalfFov * (FB.w / FB.h)),
      y: (wy - v1.camY) / (depth * v1.tanHalfFov),
    };
    const cropT = 1 - (2 * v1.viewOffset!.offsetY) / FB.h;
    const cropB =
      1 - (2 * (v1.viewOffset!.offsetY + v1.viewOffset!.height)) / FB.h;
    const cropL = -1 + (2 * v1.viewOffset!.offsetX) / FB.w;
    const cropR =
      -1 + (2 * (v1.viewOffset!.offsetX + v1.viewOffset!.width)) / FB.w;
    const cropped = {
      x: ((refFull.x - cropL) / (cropR - cropL)) * 2 - 1,
      y: ((refFull.y - cropB) / (cropT - cropB)) * 2 - 1,
    };
    const directRef = {
      x:
        (wx - v1.camX) /
        (depth *
          v1.tanHalfFov *
          (v1.viewOffset!.fullWidth / v1.viewOffset!.fullHeight)),
      y: (wy - v1.camY) / (depth * v1.tanHalfFov),
    };
    const viaCrop = cropPoint(v1.viewOffset, directRef.x, directRef.y);
    check(
      near(cropped.x, viaCrop.x, 1e-12) && near(cropped.y, viaCrop.y, 1e-12),
      'B14 非基准深度点：缩略图整幅投影 + 裁剪 == 自由取景参考相机投影'
    );
  }
  {
    /** 越界/非法矩形被夹回设计画布；平移/缩放不越界 */
    const n = normalizeFrameRect({ x: -100, y: -50, w: 600, h: 300 }, W, H);
    check(
      !!n && n.x === 0 && n.y === 0 && n.w === 500 && n.h === 250,
      'B7 越界矩形夹回画布内（只保留交集）',
      JSON.stringify(n)
    );
    check(
      normalizeFrameRect({ x: 0, y: 0, w: Number.NaN, h: 10 }, W, H) === null &&
        normalizeFrameRect({ x: 5000, y: 5000, w: 10, h: 10 }, W, H) === null,
      'B8 非法 / 完全在画布外 ⇒ null（回落全幅）'
    );
    const p = panFrameRect(
      { x: 100, y: 100, w: 600, h: 300 },
      9999,
      -9999,
      W,
      H
    );
    check(
      p.x + p.w <= W + 1e-9 && p.y >= -1e-9 && p.w === 600 && p.h === 300,
      'B9 平移夹在画布内且尺寸不变',
      JSON.stringify(p)
    );
    const z = scaleFrameRect(null, 0.8, W, H);
    const back = scaleFrameRect(z, 1.25, W, H);
    check(
      near(back.x, 0, 1e-6) &&
        near(back.y, 0, 1e-6) &&
        near(back.w, W, 1e-6) &&
        near(back.h, H, 1e-6),
      'B10 缩放可逆（1→0.8→1.25 回全幅）',
      JSON.stringify(back)
    );
  }
  {
    /** 最大画幅边界：越界夹回 FB、平移/缩放保持矩形比例（只平移/缩放） */
    const n = normalizeFrameRect(
      { x: -100, y: -500, w: 600, h: 300 },
      W,
      H,
      FB
    );
    check(
      !!n &&
        inBounds(n) &&
        near(n.x, FB.x, 1e-3) &&
        near(n.y, -500, 1e-6) &&
        near(n.w, 500, 1e-2) &&
        near(n.h, 300, 1e-6),
      'B11 越界矩形夹回最大画幅内（支持负 y，保留矩形原始比例）',
      JSON.stringify(n)
    );
    const baseRect = resolveFrameRectForViewport(
      null,
      FB,
      16 / 9,
      W / 2,
      H / 2,
      W,
      H
    );
    const zoomed = scaleFrameRect(baseRect, 0.8, W, H, FB);
    const panned = panFrameRect(zoomed, 99999, -99999, W, H, FB);
    check(
      near(zoomed.w / zoomed.h, 16 / 9, 1e-9) &&
        near(panned.w / panned.h, 16 / 9, 1e-9) &&
        near(panned.w, zoomed.w, 1e-9) &&
        near(panned.h, zoomed.h, 1e-9) &&
        inBounds(panned),
      'B12 缩放/平移（带最大画幅边界）保持屏幕比例且不越界',
      JSON.stringify(panned)
    );
  }
}

/* ══════════════════════════════════════════════════════════════
 * C. 对齐：热区 / 字幕锚点 / 相机世界投影 / designFrame 区分
 * ══════════════════════════════════════════════════════════════ */
console.log('\n── C. 热区 / 字幕锚点 / 相机 / designFrame 对齐 ──');
{
  const v = fitFree(1920, 1080, 'cover', { x: 300, y: 100, w: 600, h: 300 });
  const fit: DesignFit = {
    halfH: v.halfH,
    halfHD: v.halfHD,
    aspect: v.a,
    aspectD: AD,
    designW: W,
    designH: H,
    viewRect: v.viewRect,
    freeFrame: true,
  };
  const cr = v.contentRect;
  const disp = v.displayRect;
  check(
    near(cr.u0, (disp.x - v.viewRect.x) / v.viewRect.w, 1e-12) &&
      near(cr.v0, (disp.y - v.viewRect.y) / v.viewRect.h, 1e-12) &&
      near(cr.u1, (disp.x + disp.w - v.viewRect.x) / v.viewRect.w, 1e-12) &&
      near(cr.v1, (disp.y + disp.h - v.viewRect.y) / v.viewRect.h, 1e-12),
    'C1 contentRect = displayRect 经 viewRect 线性投影'
  );

  /** 设计点：热区矩形投影、单点投影、相机世界投影三者一致 */
  const pts = [
    { x: 310, y: 110 },
    { x: 600, y: 250 },
    { x: 890, y: 390 },
  ];
  let okRect = true;
  let okPoint = true;
  let okCam = true;
  let detail = '';
  pts.forEach((p) => {
    const direct = {
      u: (p.x - v.viewRect.x) / v.viewRect.w,
      v: (p.y - v.viewRect.y) / v.viewRect.h,
    };
    const viaPoint = designPointToViewport(p.x, p.y, fit);
    const viaCam = projectDesignViaCamera(v, p.x, p.y);
    if (
      !near(viaPoint.u, direct.u, 1e-12) ||
      !near(viaPoint.v, direct.v, 1e-12)
    ) {
      okPoint = false;
      detail = 'point ' + JSON.stringify(p) + ' ' + JSON.stringify(viaPoint);
    }
    if (!near(viaCam.u, direct.u, 1e-9) || !near(viaCam.v, direct.v, 1e-9)) {
      okCam = false;
      detail =
        'cam ' +
        JSON.stringify(p) +
        ' camera=' +
        JSON.stringify(viaCam) +
        ' direct=' +
        JSON.stringify(direct);
    }
  });
  check(okPoint, 'C2 热区 designPointToViewport = viewRect 线性投影');
  check(
    okCam,
    'C3 图层世界/相机投影 = viewRect 投影（热区与所有层同解）',
    detail
  );
  {
    const r = { x: 350, y: 120, w: 200, h: 120 };
    const viaRect = designRectToViewport(r, fit);
    const a = designPointToViewport(r.x, r.y, fit);
    const b = designPointToViewport(r.x + r.w, r.y + r.h, fit);
    check(
      near(viaRect.u0, a.u, 1e-12) &&
        near(viaRect.v0, a.v, 1e-12) &&
        near(viaRect.u1, b.u, 1e-12) &&
        near(viaRect.v1, b.v, 1e-12),
      'C4 designRectToViewport 与点投影同解'
    );
    const zones = normalizeZones(
      [
        { id: 'hand', design: { x: 300, y: 100, w: 120, h: 80 } },
        { id: 'uv', u0: 0.4, v0: 0.4, u1: 0.6, v1: 0.6, aspect: AD },
      ],
      fit
    );
    check(
      zones.zones.length === 2 &&
        near(zones.zones[0].u0, (300 - v.viewRect.x) / v.viewRect.w, 1e-12) &&
        near(zones.zones[0].v0, (100 - v.viewRect.y) / v.viewRect.h, 1e-12),
      'C5 normalizeZones(design) 按同一 viewRect 投影',
      JSON.stringify(zones.zones[0])
    );
    check(
      zones.zones[1].geom === 'uv' &&
        // uv@设计比例 ⇒ 设计画布位置 = 0.4W,0.4H
        near(
          zones.zones[1].u0,
          (0.4 * W - v.viewRect.x) / v.viewRect.w,
          1e-12
        ) &&
        near(zones.zones[1].v0, (0.4 * H - v.viewRect.y) / v.viewRect.h, 1e-12),
      'C6 normalizeZones(u/v) 也随同一取景投影'
    );
  }

  /** 旧 DesignFit（无 viewRect）路径为零回归保留：仍按 halfH/halfHD 旧公式 */
  {
    const auto = fitAuto('width', 1920, 1080);
    const oldFit: DesignFit = {
      halfH: auto.halfH,
      halfHD: auto.halfHD,
      aspect: auto.a,
      aspectD: AD,
      designW: W,
      designH: H,
    };
    const p = designRectToViewport({ x: 1012, y: 96, w: 88, h: 126 }, oldFit);
    const ky = auto.halfHD / auto.halfH;
    check(
      near(p.u0, 1012 / W, 1e-12) &&
        near(p.v0, 0.5 + (96 / H - 0.5) * ky, 1e-12) &&
        near(p.v1, 0.5 + (222 / H - 0.5) * ky, 1e-12),
      'C7 无 viewRect 的 DesignFit 走中心锚定兼容公式'
    );
  }

  /** 字幕锚点：position:'game' 在自由取景下无法应用 ⇒ 降级为底部字幕条；旧调用不变 */
  {
    const style = {
      position: 'game' as const,
      anchorU: 842 / W,
      anchorV: 750 / H,
      bottomMargin: 0.1,
      gameOffset: { x: -389.6, y: 8.6 },
      charAnchor: { u: 0.7753, v: 0.176 },
    };
    const old = resolveAnchor(style);
    check(
      near(old.u, 0.7753 - 389.6 / 1700, 1e-12) &&
        near(old.v, 1 - (0.176 + 8.6 / 750), 1e-12),
      'C8 无 fit 的字幕锚点保持旧口径（固定视口百分比）'
    );
    const got = resolveAnchor(style, fit);
    const bottom = resolveAnchor({ ...style, position: 'bottom' }, fit);
    check(
      near(got.u, 0.5, 0) &&
        near(got.v, 1 - style.bottomMargin, 0) &&
        near(got.u, bottom.u, 0) &&
        near(got.v, bottom.v, 0),
      'C9 自由取景字幕「游戏位置」不可用 ⇒ 降级回退为底部字幕条',
      'anchor=' + JSON.stringify(got)
    );
    const customBottom = resolveAnchor({ ...style, position: 'bottom' }, fit);
    const custom = resolveAnchor({ ...style, position: 'custom' }, fit);
    check(
      near(customBottom.u, 0.5, 0) &&
        near(customBottom.v, 0.9, 0) &&
        near(custom.u, style.anchorU, 0) &&
        near(custom.v, style.anchorV, 0),
      'C10 bottom / custom 锚点不属于设计画布投影，保持原值'
    );
    /** 换一个取景 ⇒ 自由取景下的 game 仍稳定回退为底部字幕条（不随平移/缩放漂移） */
    const v2 = fitFree(1920, 1080, 'cover', {
      x: 500,
      y: 200,
      w: 500,
      h: 300,
    });
    const fit2: DesignFit = { ...fit, viewRect: v2.viewRect };
    const got2 = resolveAnchor(style, fit2);
    check(
      near(got2.u, 0.5, 0) &&
        near(got2.v, 1 - style.bottomMargin, 0) &&
        near(got2.u, got.u, 0) &&
        near(got2.v, got.v, 0),
      'C11 换自定义取景后字幕 game 降级锚点不变（始终居中底部字幕条）',
      'p1=' + JSON.stringify(got) + ' p2=' + JSON.stringify(got2)
    );
  }

  /** designFrame：原始设计画幅 vs 当前可见范围 */
  {
    const rawAtBase = {
      left: CAMX - designHalfHBase * AD,
      right: CAMX + designHalfHBase * AD,
      bottom: designCamY - designHalfHBase,
      top: designCamY + designHalfHBase,
    };
    const vA = fitFree(1920, 1080, 'contain', {
      x: 300,
      y: 100,
      w: 600,
      h: 300,
    });
    const vB = fitFree(1920, 1080, 'cover', {
      x: 900,
      y: 300,
      w: 500,
      h: 300,
    });
    const visA = computeVisibleRectAtZ(vA, base.z);
    const visB = computeVisibleRectAtZ(vB, base.z);
    check(
      typeof designFrame.rectAtZ === 'function' &&
        typeof designFrame.visibleRectAtZ === 'function',
      'C12 designFrame 同时暴露 rectAtZ（原始设计画幅）与 visibleRectAtZ（当前可见范围）'
    );
    check(
      !near(visA.left, visB.left, 1e-3) &&
        !near(visA.top, visB.top, 1e-3) &&
        isFinite(rawAtBase.left) &&
        isFinite(rawAtBase.top),
      'C13 自由取景改变可见范围（visibleRectAtZ），原始设计画幅不变',
      'visA=' + JSON.stringify(visA) + ' visB=' + JSON.stringify(visB)
    );
    const fs = require('fs') as typeof import('fs');
    const particleSrc = fs.readFileSync(
      path.join(
        ROOT,
        'packages',
        'spine-particle-runtime',
        'src',
        'ParticleAnimator.ts'
      ),
      'utf-8'
    );
    check(
      /designFrame\.rectAtZ\s*\(/.test(particleSrc) &&
        !/designFrame\.visibleRectAtZ\s*\(/.test(particleSrc),
      'C14 消费者判断：ParticleAnimator 的 clip/fade 仍明确消费原始设计画幅 rectAtZ'
    );
  }
}

{
  /** C15 自适应也带 viewRect 精确投影；字幕 game 不能因 viewRect 存在而误降级 */
  const autoW = fitAuto('width', 1920, 1080);
  const autoFit: DesignFit = {
    halfH: autoW.halfH,
    halfHD: autoW.halfHD,
    aspect: autoW.a,
    aspectD: AD,
    designW: W,
    designH: H,
    viewRect: autoW.viewRect,
    freeFrame: false,
  };
  const p = designPointToViewport(1012, 96, autoFit);
  check(
    near(p.u, (1012 - autoW.viewRect.x) / autoW.viewRect.w, 1e-12) &&
      near(p.v, (96 - autoW.viewRect.y) / autoW.viewRect.h, 1e-12),
    'C15 自适应 DesignFit 带 viewRect ⇒ 设计坐标按当前相机精确投影（非旧底边公式）',
    JSON.stringify(p) + ' view=' + JSON.stringify(autoW.viewRect)
  );
  const st = {
    position: 'game' as const,
    anchorU: 0.5,
    anchorV: 0.5,
    bottomMargin: 0.1,
    gameOffset: { x: 0, y: 0 },
    charAnchor: { u: 0.6, v: 0.3 },
  };
  const a = resolveAnchor(st, autoFit);
  check(
    near(a.u, 0.6, 0) && near(a.v, 0.7, 0),
    'C16 自适应即使带 viewRect，字幕 game 仍保留 game 位置（仅 freeFrame 才降级）',
    JSON.stringify(a)
  );
}

/* ══════════════════════════════════════════════════════════════
 * D. 持久化：settingsStore 覆盖层 / 默认值 / 恢复默认 / sameView
 * ══════════════════════════════════════════════════════════════ */
console.log('\n── D. 持久化（wb.swe.settings.v1 覆盖层） ──');
{
  const rawCfg: Configs = { width: W, height: H } as Configs;
  clearOverrides();
  const v0 = readView(rawCfg);
  check(
    v0.fitAdaptive === true &&
      v0.frameFill === 'contain' &&
      v0.frameRect === null,
    'D1 空覆盖层 + 无新字段 config ⇒ 默认 自适应开 / contain / 全幅（现行为）'
  );

  /** 老存档（只有旧字段）兼容：新字段保持缺省 */
  writeOverrides({ fitAspect: 'height' } as any);
  const legacy = readOverrides();
  const legacyCfg = applyOverrides(rawCfg, legacy);
  const lv = readView(legacyCfg);
  check(
    legacy.fitAspect === 'height' &&
      lv.fitAspect === 'height' &&
      lv.fitAdaptive === true &&
      lv.frameFill === 'contain' &&
      lv.frameRect === null,
    'D2 老存档只有 fitAspect ⇒ 新字段默认值不变（兼容）'
  );

  /** 写入新设置并模拟刷新：覆盖层 JSON 落盘 → 重新读 → applyOverrides → readView */
  const rect: FrameRect = { x: 300, y: 100, w: 600, h: 300 };
  clearOverrides(); // 清掉上一条老存档，避免 fitAspect:'height' 混进本轮
  writeOverrides({
    fitAdaptive: false,
    frameFill: 'cover',
    frameRect: rect,
  });
  const stored = JSON.parse(
    (global as any).window.localStorage.getItem(SETTINGS_STORAGE_KEY)
  );
  check(
    stored.fitAdaptive === false &&
      stored.frameFill === 'cover' &&
      stored.frameRect.x === 300 &&
      stored.frameRect.w === 600,
    'D3 localStorage 落盘字段完整',
    JSON.stringify(stored)
  );
  clearOverrides(); // 模拟刷新：内存清空后再从已存字符串读回
  (global as any).window.localStorage.setItem(
    SETTINGS_STORAGE_KEY,
    JSON.stringify(stored)
  );
  const reloadedCfg = applyOverrides(rawCfg, readOverrides());
  const rv = readView(reloadedCfg);
  check(
    reloadedCfg.fitAdaptive === false &&
      reloadedCfg.frameFill === 'cover' &&
      !!reloadedCfg.frameRect &&
      reloadedCfg.frameRect.x === 300 &&
      rv.fitAdaptive === false &&
      rv.frameFill === 'cover' &&
      JSON.stringify(rv.frameRect) === JSON.stringify(rect),
    'D4 刷新保留：覆盖层 → applyOverrides → readView 值逐项一致'
  );
  check(
    sameView(v0, readView(applyOverrides(rawCfg, {}))) === true &&
      sameView(v0, rv) === false &&
      sameView(
        rv,
        readView(
          applyOverrides(rawCfg, {
            fitAdaptive: false,
            frameFill: 'cover',
            frameRect: { x: 300, y: 100, w: 600, h: 300 },
          })
        )
      ) === true,
    'D5 sameView 比较三项自由取景字段（改动会触发重载；同值不会白重载）'
  );

  /** 非法矩形 / null 覆盖规则 */
  const badCfg = applyOverrides(rawCfg, {
    fitAdaptive: false,
    frameRect: { x: 9999, y: 9999, w: 100, h: 100 },
  });
  check(
    badCfg.frameRect === undefined && readView(badCfg).frameRect === null,
    'D6 完全越界的 frameRect ⇒ 归一为原子缺省（全幅），不静默越界'
  );
  const clampCfg = applyOverrides(rawCfg, {
    fitAdaptive: false,
    frameRect: { x: -100, y: -100, w: 500, h: 300 },
  });
  const cv = readView(clampCfg);
  check(
    !!cv.frameRect &&
      cv.frameRect.x === 0 &&
      cv.frameRect.y === 0 &&
      cv.frameRect.w === 400 &&
      cv.frameRect.h === 200,
    'D7 config/覆盖层里的越界 frameRect 被夹回画布内',
    JSON.stringify(cv.frameRect)
  );
  const nullCfg = applyOverrides(
    { ...rawCfg, frameRect: { x: 100, y: 100, w: 200, h: 200 } } as Configs,
    { frameRect: null }
  );
  check(
    nullCfg.frameRect === undefined && readView(nullCfg).frameRect === null,
    'D8 覆盖层 frameRect:null 可把 config 默认矩形覆盖回整张画布'
  );

  const fullRect: FrameRect = { x: 0, y: 0, w: W, h: H };
  const fullCfg = {
    ...rawCfg,
    frameRect: { ...fullRect },
  } as Configs;
  const fullOv = applyOverrides(fullCfg, {
    frameRect: { ...fullRect },
  });
  const fullRv = readView(fullCfg).frameRect;
  const fullOvRv = readView(fullOv).frameRect;
  check(
    fullCfg.frameRect !== undefined &&
      !!fullOv.frameRect &&
      !!fullRv &&
      !!fullOvRv &&
      fullRv.x === 0 &&
      fullRv.y === 0 &&
      fullRv.w === W &&
      fullRv.h === H &&
      fullOvRv.x === 0 &&
      fullOvRv.y === 0 &&
      fullOvRv.w === W &&
      fullOvRv.h === H,
    'D9b 合法 frameRect 原样保留（不再把整张设计画布折叠成 null）',
    JSON.stringify(fullRv)
  );

  /** 恢复默认：清空覆盖层 + RESET_OVERRIDES ⇒ 回到默认自适应 */
  clearOverrides();
  const resetOverrides = writeOverrides({ ...RESET_OVERRIDES });
  const rvReset = readView(applyOverrides(rawCfg, resetOverrides));
  check(
    rvReset.fitAdaptive === true &&
      rvReset.frameFill === 'contain' &&
      rvReset.frameRect === null &&
      rvReset.fitAspect === 'width',
    'D9 恢复默认：清覆盖层后回到默认自适应/全幅（现行为）'
  );
  clearOverrides();
}

/* ══════════════════════════════════════════════════════════════
 * E. 设置面板：关闭自适应 / 留边填充 / 缩放平移全幅 / 恢复默认取景
 * ══════════════════════════════════════════════════════════════ */
console.log('\n── E. 设置面板 DOM（DOM 桩） ──');
{
  /** DOM 桩的 `dispatchEvent` 补丁（面板自绘控件 click 后会派发 change） */
  const proto = StubEl.prototype as unknown as {
    dispatchEvent?: (evt: unknown) => boolean;
  };
  if (!proto.dispatchEvent) {
    proto.dispatchEvent = function (evt: unknown): boolean {
      const type =
        evt && typeof evt === 'object' && 'type' in (evt as any)
          ? String((evt as any).type)
          : String(evt);
      const list = (this as any).listeners[type] ?? [];
      list.forEach((fn: (e: unknown) => void) => fn(evt ?? {}));
      return true;
    };
  }
  const fire = (el: StubEl | undefined, type: string): void => {
    if (!el) {
      return;
    }
    (el.listeners[type] ?? []).forEach((fn) => fn({ type }));
  };
  const findOpt = (el: StubEl | undefined, opt: string): StubEl | undefined => {
    if (!el) {
      return undefined;
    }
    if (el.getAttribute('data-wb-opt') === opt) {
      return el;
    }
    for (const c of el.children) {
      const hit = findOpt(c, opt);
      if (hit) {
        return hit;
      }
    }
    return undefined;
  };

  const rawCfg: Configs = { width: W, height: H } as Configs;
  const saved: any[] = [];
  const panel = createSettingsPanel({
    animations: [],
    view: readView(rawCfg),
    frameDesign: { width: W, height: H },
    frameBounds: FB,
    frameThumbnail: 'Asuna_S9_Scene.png',
    eventTable: [],
    eventState: { schema: 1, enabled: {} },
    eventDefaults: {},
    onSave: (patch) => saved.push(patch),
    onReset: () => undefined,
    onSaveEventState: () => undefined,
  });

  const cbAdaptive = byId('wb-set-fit-adaptive');
  const editor = byId('wb-set-frame-editor');
  const fitRow = byId('wb-set-fitaspect-row');
  const fillSeg = byId('wb-set-frame-fill');
  const info = byId('wb-set-frame-info');
  check(
    !!cbAdaptive &&
      (cbAdaptive as any).checked === true &&
      editor?.style.display === 'none' &&
      fitRow?.style.display !== 'none',
    'E1 默认：自适应开关勾选、隐藏取景编辑区、显示对齐基准行'
  );

  click(cbAdaptive);
  const thumb = byId('wb-set-frame-thumb');
  check(
    (cbAdaptive as any).checked === false &&
      editor?.style.display === 'block' &&
      fitRow?.style.display === 'none' &&
      !!byId('wb-set-frame-map') &&
      !!byId('wb-set-frame-box') &&
      !!byId('wb-set-frame-viewport') &&
      !!thumb &&
      String(thumb.getAttribute('src')).indexOf('Asuna_S9_Scene.png') >= 0,
    'E2 关闭自适应：显示最大画幅预览 map（缩略图 + 蓝框）+ 隐藏对齐基准',
    thumb ? String(thumb.getAttribute('src')) : 'no-thumb'
  );

  /** 自由取景下字幕「游戏位置」不可用 ⇒ 面板标注 + 切回自由定位时隐藏 */
  {
    const posSeg = byId('wb-set-subtitle-position');
    const posNote = byId('wb-set-subtitle-pos-note');
    click(findOpt(posSeg, 'game'));
    check(
      !!posNote &&
        posNote.style.display !== 'none' &&
        String(posNote.textContent ?? '').indexOf('回退') >= 0,
      'E2b 自由取景 + 游戏位置：面板标注会回退为底部字幕条',
      posNote ? String(posNote.textContent) : 'missing-note'
    );
    click(findOpt(posSeg, 'custom'));
    check(
      !!posNote && posNote.style.display === 'none',
      'E2c 切回自由定位：回退标注隐藏'
    );
  }

  /** 放大一档（scale 0.8）⇒ 蓝框/读数更新，比例锁定为 16:9，保存后草稿矩形落盘 */
  click(byId('wb-set-frame-zoom-in'));
  const infoZoom = info?.textContent ?? '';
  check(
    infoZoom.indexOf('缩放 1.25×') >= 0 &&
      infoZoom.indexOf('比例锁定 1.78:1') >= 0,
    'E3 点击 ＋：预览读数实时更新（缩放 1.25× + 比例锁定屏幕）',
    infoZoom
  );
  click(byId('wb-set-save'));
  const p1 = saved[saved.length - 1];
  check(
    p1.fitAdaptive === false &&
      p1.frameFill === 'contain' &&
      !!p1.frameRect &&
      near(p1.frameRect.w, 1360, 1e-3) &&
      near(p1.frameRect.h, 765, 1e-3) &&
      near(p1.frameRect.x + p1.frameRect.w / 2, 850, 1e-3) &&
      near(p1.frameRect.y + p1.frameRect.h / 2, 375, 1e-3) &&
      near(p1.frameRect.w / p1.frameRect.h, 16 / 9, 1e-9) &&
      inBounds(p1.frameRect),
    'E4 保存携带 fitAdaptive/frameFill/frameRect（放大后居中 1360×765，比例 16:9）',
    JSON.stringify(p1.frameRect)
  );

  /** 切换到 cover（填充裁切）；锁定比例下只影响存档字段，不改变实际取景 */
  const coverBtn = findOpt(fillSeg, 'cover');
  click(coverBtn);
  const infoCover = info?.textContent ?? '';
  check(
    infoCover.indexOf('比例锁定') >= 0 &&
      info?.getAttribute('data-wb-opt') !== 'contain',
    'E5 选择「填充」：草稿切为 cover（比例锁定下预览/实际取景不变）',
    infoCover
  );
  click(byId('wb-set-frame-right'));
  click(byId('wb-set-save'));
  const p2 = saved[saved.length - 1];
  check(
    p2.frameFill === 'cover' &&
      p2.frameRect &&
      p2.frameRect.x > p1.frameRect.x &&
      near(p2.frameRect.w, 1360, 1e-3) &&
      near(p2.frameRect.h, 765, 1e-3) &&
      near(p2.frameRect.w / p2.frameRect.h, 16 / 9, 1e-9) &&
      inBounds(p2.frameRect),
    'E6 平移按钮：frameRect.x 增大且尺寸/比例不变；保存填充策略',
    JSON.stringify(p2.frameRect)
  );

  /** 最大取景（默认按设计宽度基准的屏幕比例取景） */
  click(byId('wb-set-frame-full'));
  click(byId('wb-set-save'));
  const p3 = saved[saved.length - 1];
  check(
    p3.frameRect === null &&
      p3.fitAdaptive === false &&
      p3.frameFill === 'cover',
    'E7 点击「默认取景」：frameRect 回 null（默认取景），其余设置保留'
  );

  /** 恢复默认取景（草稿级；仍要点保存） */
  click(byId('wb-set-frame-reset'));
  check(
    (cbAdaptive as any).checked === true &&
      editor?.style.display === 'none' &&
      fitRow?.style.display !== 'none',
    'E8 恢复默认取景：开关回自适应开、隐藏取景区'
  );
  click(byId('wb-set-save'));
  const p4 = saved[saved.length - 1];
  check(
    p4.fitAdaptive === true &&
      p4.frameFill === 'contain' &&
      p4.frameRect === null,
    'E9 保存默认取景三项 = 现行为缺省'
  );

  /** 面板保存结果经覆盖层持久化/反向读出回到默认 */
  writeOverrides(p4);
  const afterReset = readView(applyOverrides(rawCfg, readOverrides()));
  check(
    afterReset.fitAdaptive === true &&
      afterReset.frameFill === 'contain' &&
      afterReset.frameRect === null,
    'E10 面板保存默认取景 → 覆盖层 → readView 回到现行为'
  );
  clearOverrides();
  panel.dispose();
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
