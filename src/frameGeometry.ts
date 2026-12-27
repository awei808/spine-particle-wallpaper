/**
 * @license
 * Spine Wallpaper Engine. This is a Spine animation player for wallpaper engine.
 * Copyright (C) 2023 Spicy Wolf
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * 自由取景的**纯几何**（TODO §1.4 N1）。
 *
 * 这里只放"设计画布像素坐标系里的一次矩形运算"：
 *   - 原始设计画布 = `[0, W] × [0, H]`（`config.width × config.height`，原点左上）；
 *   - **最大画幅** `frameBounds` = 最底层 `texture` 贴图的屏幕覆盖 ∪ 设计画布
 *     （S9 是 `1700×1558`，比设计画幅 1700×750 高得多；推算见 `maxFrameRectOf`）。
 *     设计画布垂直中心恒为 prefab 根节点 / 画布中心（world y=0），不锚最底层贴图底边
 *     （Aurora_S3 的最底层 `Background_02` 只是偏上的局部背景层）。
 *     自由取景的显示矩形 `frameRect` 允许落在它的任意位置（y 可以是负数）；
 *   - 用户选择的显示矩形 `displayRect` 始终**锁定为当前屏幕比例**（只平移/缩放，
 *     不做自由拉伸）：见 `resolveFrameRectForViewport`；
 *   - 非设计比例窗口的留边/填充策略 `frameFill`（contain / cover）仍保留给旧数据，
 *     比例已锁定时 `contain` / `cover` 结果相同。
 *
 * ★ 不在这里做透视/相机换算：`initScene.computeFitView` 是唯一把设计画布坐标
 *   变成世界/相机参数的地方；本模块的结果只按设计坐标参与线性投影，热区/字幕锚点
 *   和 initScene 用的是同一份 `viewRect`，不存在第二套取景数学。
 */

import { Configs, FrameFillMode, FrameRect } from './config.type';

/** 测试/缺省场景（读不到 config 尺寸时）使用的设计画布尺寸 */
export const DEFAULT_FRAME_DESIGN_SIZE = { width: 1700, height: 750 };

/**
 * Single source of truth for the effective fit-aspect alignment.
 * Only an explicit `'height'` selects height; missing/unknown values fall back
 * to the desktop default `'width'` (same rule in initScene, readView and the
 * limitEdge stripping in index.ts).
 */
export const resolveFitAspect = (cfg: {
  fitAspect?: string;
}): 'width' | 'height' => (cfg.fitAspect === 'height' ? 'height' : 'width');

const isFiniteNum = (v: unknown): v is number =>
  typeof v === 'number' && isFinite(v);

const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;

/** 整张设计画布矩形 */
export const fullFrameRect = (designW: number, designH: number): FrameRect => ({
  x: 0,
  y: 0,
  w: designW,
  h: designH,
});

/** 合法矩形（有限数且宽高为正）；非法 ⇒ `null` */
const validRect = (r: unknown): FrameRect | null => {
  if (!r || typeof r !== 'object') {
    return null;
  }
  const x = r as { x?: unknown; y?: unknown; w?: unknown; h?: unknown };
  if (
    !isFiniteNum(x.x) ||
    !isFiniteNum(x.y) ||
    !isFiniteNum(x.w) ||
    !isFiniteNum(x.h) ||
    x.w <= 0 ||
    x.h <= 0
  ) {
    return null;
  }
  return { x: x.x, y: x.y, w: x.w, h: x.h };
};

/** 把可选 bounds 归一成合法矩形；缺省 = 整张设计画布 */
const boundsOf = (
  bounds: FrameRect | null | undefined,
  designW: number,
  designH: number
): FrameRect =>
  validRect(bounds) ??
  fullFrameRect(
    isFiniteNum(designW) && designW > 0
      ? designW
      : DEFAULT_FRAME_DESIGN_SIZE.width,
    isFiniteNum(designH) && designH > 0
      ? designH
      : DEFAULT_FRAME_DESIGN_SIZE.height
  );

/**
 * 归一化并**夹到 bounds 内**的显示矩形。
 *
 * - `bounds` 省略 ⇒ 老口径：夹到 `[0,W] × [0,H]` 设计画布；
 *   自由取景传最大画幅（S9 的 y 起点是负数，不能再用 `0` 当左/上界）；
 * - 非对象 / 任一字段不是有限数 / 宽或高为 0 ⇒ `null`（= 无自定义矩形）；
 * - 负宽高按端点交换处理（与热区 `W_ZONE_FLIPPED` 的宽容口径同向）；
 * - 超出 bounds 的部分裁掉（保证自由取景永远不会选到画布外 ⇒ 不会意外露黑）；
 * - 裁剪后宽高 <= 0 ⇒ `null`。
 */
export const normalizeFrameRect = (
  raw: unknown,
  designW: number,
  designH: number,
  bounds?: FrameRect | null
): FrameRect | null => {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  if (!(isFiniteNum(designW) && designW > 0)) {
    return null;
  }
  if (!(isFiniteNum(designH) && designH > 0)) {
    return null;
  }
  const r = raw as { x?: unknown; y?: unknown; w?: unknown; h?: unknown };
  if (
    !isFiniteNum(r.x) ||
    !isFiniteNum(r.y) ||
    !isFiniteNum(r.w) ||
    !isFiniteNum(r.h)
  ) {
    return null;
  }
  const b = boundsOf(bounds, designW, designH);
  const x0 = b.x;
  const x1 = b.x + b.w;
  const y0 = b.y;
  const y1 = b.y + b.h;
  let xa = Math.min(r.x, r.x + r.w);
  let xb = Math.max(r.x, r.x + r.w);
  let ya = Math.min(r.y, r.y + r.h);
  let yb = Math.max(r.y, r.y + r.h);
  xa = clamp(xa, x0, x1);
  xb = clamp(xb, x0, x1);
  ya = clamp(ya, y0, y1);
  yb = clamp(yb, y0, y1);
  if (xb - xa <= 1e-9 || yb - ya <= 1e-9) {
    return null;
  }
  return { x: xa, y: ya, w: xb - xa, h: yb - ya };
};

/** 该矩形是否已经是整张设计画布（浮点容差内） */
export const isFullFrameRect = (
  rect: FrameRect,
  designW: number,
  designH: number,
  eps = 1e-6
): boolean =>
  Math.abs(rect.x) <= eps &&
  Math.abs(rect.y) <= eps &&
  Math.abs(rect.w - designW) <= eps &&
  Math.abs(rect.h - designH) <= eps;

/**
 * 在 `bounds` 内能放下的最大「指定比例」矩形尺寸。
 *
 * 比例非法 ⇒ 用 bounds 自身比例；结果宽高都不超过 bounds。
 */
export const fitAspectRectSize = (
  bounds: FrameRect,
  aspect: number
): { w: number; h: number } => {
  const b = validRect(bounds) ?? fullFrameRect(1700, 750);
  const a = isFiniteNum(aspect) && aspect > 0 ? aspect : b.w / b.h;
  let w = b.w;
  let h = w / a;
  if (h > b.h) {
    h = b.h;
    w = h * a;
  }
  return {
    w: Math.min(b.w, w),
    h: Math.min(b.h, h),
  };
};

/**
 * 默认取景矩形：以**设计画布宽度**为基准的屏幕比例矩形，锚点为调用方传入的
 * 设计画布中心（运行时/面板传 `designW/2, designH/2`；未传时回落 bounds 中心），
 * 夹回 bounds 内。
 *
 * 为什么不直接从 `bounds`（最大画幅）取最大比例矩形：`bounds` 来自最底层
 * texture 的覆盖范围，不同皮肤底图大小差别很大（例如 S9 1700×1558、部分皮肤
 * 2943×1755），直接按 bounds 取景会让默认构图随底图尺寸漂移、画面被缩得过小。
 * 默认值改为与桌面端“按宽对齐”同尺度：宽取设计画布宽（忽略 `bounds` 多出的
 * 宽度），高按视口比例计算，只有超出 `bounds` 时才等比缩小以保证不露黑。
 *
 * 为什么锚设计中心而不是 max frame 中心：设计画幅才是原游戏构图（S9 的
 * 1700×750 位于 1700×1558 最大画幅的中下部），按设计中心取景能保留原构图，
 * 环视到最大画幅的上下额外素材；居中放 max frame 反而会丢掉底部内容。
 */
export const defaultFrameRectFor = (
  bounds: FrameRect,
  aspect: number,
  anchorX?: number,
  anchorY?: number,
  designW?: number
): FrameRect => {
  const b = validRect(bounds) ?? fullFrameRect(1700, 750);
  const a = isFiniteNum(aspect) && aspect > 0 ? aspect : b.w / b.h;
  const baseW = isFiniteNum(designW) && designW > 0 ? designW : b.w;
  let w = Math.max(1e-9, baseW);
  let h = Math.max(1e-9, w / (isFiniteNum(a) && a > 0 ? a : 1));
  // 只有以设计宽为基准的矩形超出最大画幅时才等比缩小，避免越界露黑。
  const s = Math.min(1, b.w / w, b.h / h);
  w = Math.min(b.w, Math.max(1e-9, w * s));
  h = Math.min(b.h, Math.max(1e-9, h * s));
  const ax = isFiniteNum(anchorX) ? anchorX : b.x + b.w / 2;
  const ay = isFiniteNum(anchorY) ? anchorY : b.y + b.h / 2;
  const x = clamp(ax - w / 2, b.x, Math.max(b.x, b.x + b.w - w));
  const y = clamp(ay - h / 2, b.y, Math.max(b.y, b.y + b.h - h));
  return { x, y, w, h };
};

/**
 * 把显示矩形**锁定到当前屏幕比例**（只允许平移/缩放，不做自由拉伸）。
 *
 * - `raw` 为空/非法 ⇒ 取默认设计宽度基准取景 `defaultFrameRectFor`；
 * - `raw` 已合法但比例不等于 `aspect`（旧存档、窗口改比例后）⇒ 保留中心与宽度，
 *   把高度改成 `w / aspect`；超出 bounds 时等比缩小并夹回 bounds 内；
 * - 比例已一致（浮点容差内）⇒ 原样返回（幂等）。
 */
export const resolveFrameRectForViewport = (
  raw: unknown,
  bounds: FrameRect,
  aspect: number,
  anchorX?: number,
  anchorY?: number,
  designW?: number,
  designH?: number
): FrameRect => {
  const b = validRect(bounds) ?? fullFrameRect(1700, 750);
  const dw =
    isFiniteNum(designW) && designW > 0
      ? designW
      : isFiniteNum(anchorX)
      ? anchorX * 2
      : b.w;
  const dh =
    isFiniteNum(designH) && designH > 0
      ? designH
      : isFiniteNum(anchorY)
      ? anchorY * 2
      : b.h;
  const norm = normalizeFrameRect(raw, dw, dh, b);
  if (!norm) {
    return defaultFrameRectFor(b, aspect, anchorX, anchorY, dw);
  }
  const a = isFiniteNum(aspect) && aspect > 0 ? aspect : norm.w / norm.h;
  if (Math.abs(norm.w / norm.h - a) <= 1e-9) {
    return norm;
  }
  const maxSize = fitAspectRectSize(b, a);
  let w = norm.w;
  let h = w / a;
  if (w > maxSize.w + 1e-9 || h > maxSize.h + 1e-9) {
    const s = Math.min(maxSize.w / w, maxSize.h / h);
    w = Math.min(b.w, w * s);
    h = Math.min(b.h, h * s);
  }
  const cx = norm.x + norm.w / 2;
  const cy = norm.y + norm.h / 2;
  const x = clamp(cx - w / 2, b.x, Math.max(b.x, b.x + b.w - w));
  const y = clamp(cy - h / 2, b.y, Math.max(b.y, b.y + b.h - h));
  return { x, y, w, h };
};

/**
 * 原始设计画布矩形 → 当前视口可见范围（设计画布像素，**比例恒等于视口比例**）。
 *
 * 均匀缩放、围绕 `display` 中心：
 *   - `contain`（留边）：可见范围在某一轴上**扩大**到视口比例，`display`
 *     等比完整显示、居中留边（`initScene` 会用不透明边条盖住 `display` 外的部分）；
 *   - `cover`（填充）：可见范围在某一轴上**缩小**到视口比例（`display` 被裁切），
 *     铺满视口、无变形。
 *
 * 结果可能超出 bounds；这是相机实际看到的设计范围，真正展示的内容仍严格是
 * `display` 矩形本身。比例锁定时 `display.w/display.h == viewportAspect` ⇒
 * contain/cover 两者都返回 `display` 本身。
 */
export const effectiveViewRectOf = (
  display: FrameRect,
  fill: FrameFillMode,
  viewportAspect: number
): FrameRect => {
  const a =
    isFiniteNum(viewportAspect) && viewportAspect > 0
      ? viewportAspect
      : display.w > 0 && display.h > 0
      ? display.w / display.h
      : 1;
  const displayAspect = display.w / display.h;
  let w: number;
  let h: number;
  if (fill === 'cover') {
    if (displayAspect >= a) {
      // 选中的矩形比视口宽 ⇒ 高度铺满、左右裁切
      h = display.h;
      w = display.h * a;
    } else {
      w = display.w;
      h = display.w / a;
    }
  } else {
    if (displayAspect >= a) {
      // 选中的矩形比视口宽 ⇒ 宽度铺满、上下留边
      w = display.w;
      h = display.w / a;
    } else {
      h = display.h;
      w = display.h * a;
    }
  }
  const cx = display.x + display.w / 2;
  const cy = display.y + display.h / 2;
  return { x: cx - w / 2, y: cy - h / 2, w, h };
};

/**
 * 平移显示矩形（设计 px 增量），夹在 `bounds`（缺省设计画布）内；
 * `rect = null` ⇒ 以整张 bounds 为基准（不能平移）。
 */
export const panFrameRect = (
  rect: FrameRect | null,
  dx: number,
  dy: number,
  designW: number,
  designH: number,
  bounds?: FrameRect | null
): FrameRect => {
  const b = boundsOf(bounds, designW, designH);
  const base = normalizeFrameRect(rect, designW, designH, b) ?? { ...b };
  const maxX = Math.max(b.x, b.x + b.w - base.w);
  const maxY = Math.max(b.y, b.y + b.h - base.h);
  const x = clamp(base.x + (isFiniteNum(dx) ? dx : 0), b.x, maxX);
  const y = clamp(base.y + (isFiniteNum(dy) ? dy : 0), b.y, maxY);
  return { x, y, w: base.w, h: base.h };
};

/**
 * 按标量缩放显示矩形（绕中心，保持矩形自身宽高比），夹在 `bounds`
 * （缺省设计画布）内并等比缩放到恰好不越界。
 * `factor < 1` = 放大（选中范围变小）；`factor > 1` = 缩小（范围变大）。
 */
export const scaleFrameRect = (
  rect: FrameRect | null,
  factor: number,
  designW: number,
  designH: number,
  bounds?: FrameRect | null
): FrameRect => {
  const b = boundsOf(bounds, designW, designH);
  const base = normalizeFrameRect(rect, designW, designH, b) ?? { ...b };
  const f = isFiniteNum(factor) && factor > 0 ? factor : 1;
  const maxS = Math.min(b.w / base.w, b.h / base.h);
  // 至少保留 4 个设计 px 的可见边，避免无限放大后矩形退化成点
  const minS = Math.min(
    maxS,
    Math.max(Math.min(1, 4 / base.w), Math.min(1, 4 / base.h))
  );
  const s = clamp(f, minS, maxS);
  const w = Math.min(b.w, base.w * s);
  const h = Math.min(b.h, base.h * s);
  const cx = base.x + base.w / 2;
  const cy = base.y + base.h / 2;
  const x = clamp(cx - w / 2, b.x, Math.max(b.x, b.x + b.w - w));
  const y = clamp(cy - h / 2, b.y, Math.max(b.y, b.y + b.h - h));
  return { x, y, w, h };
};

/* ── 最大画幅（最底层 texture 的屏幕覆盖矩形） ─────────────────── */

/** 最底层 texture 层的世界矩形（宽高已乘 scale），z 为负 */
export type FrameBaseLayer = {
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
};

/**
 * 取最底层 `texture` 层（与 `initScene.computeFitBase` 同一选取规则：
 * 只认 texture、必须有 position、取 z 最小即最负的一层）。
 */
export const bottomTextureLayerOf = (
  meshes: Configs['meshes'] | undefined
): FrameBaseLayer | null => {
  const list = meshes || [];
  let best: FrameBaseLayer | null = null;
  let zMin = Infinity;
  for (let i = 0; i < list.length; i++) {
    const m = list[i] as
      | {
          type?: string;
          position?: { x: number; y: number; z: number };
          width?: number;
          height?: number;
          scale?: number;
        }
      | undefined;
    if (!m || !m.position || m.type !== 'texture') {
      continue;
    }
    if (m.position.z < zMin) {
      zMin = m.position.z;
      best = {
        x: m.position.x,
        y: m.position.y,
        w: (m.width || 1) * (m.scale || 1),
        h: (m.height || 1) * (m.scale || 1),
        z: m.position.z,
      };
    }
  }
  return best;
};

/**
 * 最大画幅：最底层 texture 在**设计画布坐标**里的完整屏幕覆盖矩形。
 *
 * 推导（与 `initScene.computeFitView` 的 `pxWorld` / `designCamY` 完全同源）：
 *   - 设计画布 1 px = `2·|base.z|·tan(fovDesign/2) / designH` 世界单位；
 *   - 设计画布垂直中心 = prefab 根节点 / 画布中心（world y=0，`designCamY=0`），
 *     不随最底层贴图底边漂移（2026-12-26：旧实现把底边当设计画布底，遇到
 *     Aurora_S3 这种最底层只是偏上局部背景层的皮肤会把整窗抬高近半屏）；
 *   - 最大画幅取「最底层 texture 覆盖 ∪ 设计画布」，保证底图不是整幅底图时
 *     自由取景仍能覆盖原游戏画幅（S9 等底图已包住设计画布 ⇒ 结果不变）；
 *   - 因此 layer 世界矩形直接线性换算成设计 px 即可。
 *
 * 没有 texture 层（spine/particle-only）⇒ 回落到整张设计画布。
 */
export const frameBoundsOfBaseLayer = (
  layer: FrameBaseLayer | null | undefined,
  designW: number,
  designH: number,
  fovDesign: number,
  cameraX: number
): FrameRect => {
  const safeW =
    isFiniteNum(designW) && designW > 0
      ? designW
      : DEFAULT_FRAME_DESIGN_SIZE.width;
  const safeH =
    isFiniteNum(designH) && designH > 0
      ? designH
      : DEFAULT_FRAME_DESIGN_SIZE.height;
  const full = fullFrameRect(safeW, safeH);
  const l = validRect(
    layer ? { x: layer.x, y: layer.y, w: layer.w, h: layer.h } : null
  );
  if (!layer || !l) {
    return full;
  }
  const depth = Math.abs(layer.z);
  const fov = isFiniteNum(fovDesign) && fovDesign > 0 ? fovDesign : 75;
  const tanHalfDesign = Math.tan((fov * Math.PI) / 360);
  const designHalfH = depth * tanHalfDesign;
  if (!(designHalfH > 0)) {
    return full;
  }
  const pxWorld = (2 * designHalfH) / safeH;
  if (!(pxWorld > 0) || !isFinite(pxWorld)) {
    return full;
  }
  const camX = isFiniteNum(cameraX) ? cameraX : 0;
  const x0 = safeW / 2 + (layer.x - layer.w / 2 - camX) / pxWorld;
  const x1 = safeW / 2 + (layer.x + layer.w / 2 - camX) / pxWorld;
  const y0 = safeH / 2 - (layer.y + layer.h / 2) / pxWorld;
  const y1 = safeH / 2 - (layer.y - layer.h / 2) / pxWorld;
  const layerRect: FrameRect = {
    x: Math.min(x0, x1),
    y: Math.min(y0, y1),
    w: Math.abs(x1 - x0),
    h: Math.abs(y1 - y0),
  };
  if (
    !isFiniteNum(layerRect.x) ||
    !isFiniteNum(layerRect.y) ||
    !(layerRect.w > 1e-9) ||
    !(layerRect.h > 1e-9)
  ) {
    return full;
  }
  // 底图可能只是偏上的局部背景层（Aurora_S3）：至少保留原游戏设计画布，
  // 否则自由取景/最大画幅缩略图只能看到上半截。
  const xa = Math.min(layerRect.x, full.x);
  const ya = Math.min(layerRect.y, full.y);
  const xb = Math.max(layerRect.x + layerRect.w, full.x + full.w);
  const yb = Math.max(layerRect.y + layerRect.h, full.y + full.h);
  return { x: xa, y: ya, w: xb - xa, h: yb - ya };
};

/**
 * 直接从 `config` 算最大画幅（设置持久化 / 面板预览 / 引擎共用同一口径）：
 * 最底层 texture 覆盖 ∪ 设计画布（垂直中心锚画布中心 world y=0）。
 */
export const maxFrameRectOf = (
  cfg: Pick<Configs, 'width' | 'height' | 'fov' | 'cameraX' | 'meshes'>
): FrameRect =>
  frameBoundsOfBaseLayer(
    bottomTextureLayerOf(cfg.meshes),
    cfg.width,
    cfg.height,
    cfg.fov ?? 75,
    cfg.cameraX ?? 0
  );

/** 设计画布点 → 视口归一化（`viewRect` = 当前可见范围，单位设计 px） */
export const projectFramePointToViewport = (
  x: number,
  y: number,
  viewRect: FrameRect
): { u: number; v: number } => ({
  u: (x - viewRect.x) / viewRect.w,
  v: (y - viewRect.y) / viewRect.h,
});

/** 设计画布矩形 → 视口归一化矩形（端点已排序；支持负宽高） */
export const projectFrameRectToViewport = (
  r: { x: number; y: number; w: number; h: number },
  viewRect: FrameRect
): { u0: number; v0: number; u1: number; v1: number } => {
  const a = projectFramePointToViewport(r.x, r.y, viewRect);
  const b = projectFramePointToViewport(r.x + r.w, r.y + r.h, viewRect);
  return {
    u0: Math.min(a.u, b.u),
    v0: Math.min(a.v, b.v),
    u1: Math.max(a.u, b.u),
    v1: Math.max(a.v, b.v),
  };
};

/** 两个显示矩形是否等价（数值比较；`null` 代表未指定） */
export const sameFrameRect = (
  a: FrameRect | null | undefined,
  b: FrameRect | null | undefined,
  eps = 1e-6
): boolean => {
  if (!a || !b) {
    return !a && !b;
  }
  return (
    Math.abs(a.x - b.x) <= eps &&
    Math.abs(a.y - b.y) <= eps &&
    Math.abs(a.w - b.w) <= eps &&
    Math.abs(a.h - b.h) <= eps
  );
};
