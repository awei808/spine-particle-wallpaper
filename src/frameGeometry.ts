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
 *   - 用户选择的显示矩形 `displayRect` = `frameRect`（缺省 = 整张设计画布）；
 *   - 非设计比例窗口的留边/填充策略 `frameFill`（contain / cover）把
 *     `displayRect` 按**均匀缩放**映射到视口，得到**当前可见范围** `viewRect`
 *     （与视口同比例 `viewportAspect`，单位仍是设计画布像素）。
 *
 * ★ 不在这里做透视/相机换算：`initScene.computeFitView` 是唯一把设计画布坐标
 *   变成世界/相机参数的地方；本模块的结果只按设计坐标参与线性投影，热区/字幕锚点
 *   和 initScene 用的是同一份 `viewRect`，不存在第二套取景数学。
 */

import { FrameFillMode, FrameRect } from './config.type';

/** 测试/缺省场景（读不到 config 尺寸时）使用的设计画布尺寸 */
export const DEFAULT_FRAME_DESIGN_SIZE = { width: 1700, height: 750 };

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

/**
 * 归一化并**夹到设计画布内**的显示矩形。
 *
 * - 非对象 / 任一字段不是有限数 / 宽或高为 0 ⇒ `null`（= 无自定义矩形，整张画布）；
 * - 负宽高按端点交换处理（与热区 `W_ZONE_FLIPPED` 的宽容口径同向）；
 * - 超出设计画布的部分裁掉（保证自由取景永远不会选到画布外 ⇒ 不会意外露黑）；
 * - 裁剪后宽高 <= 0 ⇒ `null`。
 */
export const normalizeFrameRect = (
  raw: unknown,
  designW: number,
  designH: number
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
  let xa = Math.min(r.x, r.x + r.w);
  let xb = Math.max(r.x, r.x + r.w);
  let ya = Math.min(r.y, r.y + r.h);
  let yb = Math.max(r.y, r.y + r.h);
  xa = clamp(xa, 0, designW);
  xb = clamp(xb, 0, designW);
  ya = clamp(ya, 0, designH);
  yb = clamp(yb, 0, designH);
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
 * 原始设计画布矩形 → 当前视口可见范围（设计画布像素，**比例恒等于视口比例**）。
 *
 * 均匀缩放、围绕 `display` 中心：
 *   - `contain`（留边）：可见范围在某一轴上**扩大**到视口比例，`display`
 *     等比完整显示、居中留边（`initScene` 会用不透明边条盖住 `display` 外的部分）；
 *   - `cover`（填充）：可见范围在某一轴上**缩小**到视口比例（`display` 被裁切），
 *     铺满视口、无变形。
 *
 * 结果可能超出 `[0,W]×[0,H]`（contain 留边时）；这是相机实际看到的设计范围，
 * 真正展示的内容仍严格是 `display` 矩形本身（永远在画布内）。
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
 * 平移显示矩形（设计 px 增量），夹在画布内；`null` = 整张画布（不能平移）。
 */
export const panFrameRect = (
  rect: FrameRect | null,
  dx: number,
  dy: number,
  designW: number,
  designH: number
): FrameRect => {
  const base =
    normalizeFrameRect(rect, designW, designH) ??
    fullFrameRect(designW, designH);
  const x = clamp(base.x + (isFiniteNum(dx) ? dx : 0), 0, designW - base.w);
  const y = clamp(base.y + (isFiniteNum(dy) ? dy : 0), 0, designH - base.h);
  return { x, y, w: base.w, h: base.h };
};

/**
 * 按标量缩放显示矩形（绕中心，保持矩形自身宽高比），夹在画布内。
 * `factor < 1` = 放大（选中范围变小）；`factor > 1` = 缩小（范围变大）。
 */
export const scaleFrameRect = (
  rect: FrameRect | null,
  factor: number,
  designW: number,
  designH: number
): FrameRect => {
  const base =
    normalizeFrameRect(rect, designW, designH) ??
    fullFrameRect(designW, designH);
  const f = isFiniteNum(factor) && factor > 0 ? factor : 1;
  const maxS = Math.min(designW / base.w, designH / base.h);
  // 至少保留 4 个设计 px 的可见边，避免无限放大后矩形退化成点
  const minS = Math.max(Math.min(1, 4 / base.w), Math.min(1, 4 / base.h));
  const s = clamp(f, minS, maxS);
  const w = base.w * s;
  const h = base.h * s;
  const cx = base.x + base.w / 2;
  const cy = base.y + base.h / 2;
  const x = clamp(cx - w / 2, 0, designW - w);
  const y = clamp(cy - h / 2, 0, designH - h);
  return { x, y, w, h };
};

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

/** 两个显示矩形是否等价（数值比较；`null` 代表整张画布） */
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
