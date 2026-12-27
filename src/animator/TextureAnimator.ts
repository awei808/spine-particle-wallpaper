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

import * as THREE from 'three';
import {
  TextureClipRect,
  TextureMeshConfig,
  TextureMotionConfig,
  TextureSliceConfig,
} from '@src/config.type';
import * as Scene from '@src/initScene';

/**
 * Unity UI `Image.Type = Sliced` 的九宫格几何（2026-12-20）。
 *
 * `width/height` 是最终平面尺寸；`slice.left/right/bottom/top` 是固定边框的
 * **同一世界单位**尺寸，`uLeft/uRight/vBottom/vTop` 是纹理 UV 分界（缺省按
 * 边框/尺寸比例回退）。4×4 顶点 / 3×3 网格：四角与四边按原比例贴图，中间格
 * 拉伸——与 Unity `Image` Sliced 语义一致（替换旧版把整张图非等比拉伸）。
 */
function buildSlicedGeometry(
  width: number,
  height: number,
  slice: TextureSliceConfig
): THREE.BufferGeometry {
  const w = Number.isFinite(width) && width > 0 ? width : 1;
  const h = Number.isFinite(height) && height > 0 ? height : 1;
  const clampSide = (v: unknown, total: number) =>
    Number.isFinite(v as number)
      ? Math.max(0, Math.min(total, v as number))
      : 0;
  let L = clampSide(slice.left, w);
  let R = clampSide(slice.right, w);
  if (L + R > w) {
    const k = w / (L + R);
    L *= k;
    R *= k;
  }
  let B = clampSide(slice.bottom, h);
  let T = clampSide(slice.top, h);
  if (B + T > h) {
    const k = h / (B + T);
    B *= k;
    T *= k;
  }
  const uFrac = (
    v: unknown,
    world: number,
    total: number,
    fallbackEdge: boolean
  ) => {
    if (Number.isFinite(v as number)) {
      return Math.max(0, Math.min(1, v as number));
    }
    // 缺省：用世界边框/整幅宽度的比例（对未拉伸的图与 UV 分界一致）
    return fallbackEdge
      ? Math.max(0, Math.min(1, world / total))
      : 1 - Math.max(0, Math.min(1, world / total));
  };
  let uL = uFrac(slice.uLeft, L, w, true);
  let uR = uFrac(slice.uRight, R, w, false);
  let vB = uFrac(slice.vBottom, B, h, true);
  let vT = uFrac(slice.vTop, T, h, false);
  // 分界必须单调
  if (uR < uL) uR = uL;
  if (vT < vB) vT = vB;

  const xs = [-w / 2, -w / 2 + L, w / 2 - R, w / 2];
  const ys = [-h / 2, -h / 2 + B, h / 2 - T, h / 2];
  const us = [0, uL, uR, 1];
  const vs = [0, vB, vT, 1];
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let yi = 0; yi < 4; yi++) {
    for (let xi = 0; xi < 4; xi++) {
      pos.push(xs[xi], ys[yi], 0);
      uv.push(us[xi], vs[yi]);
    }
  }
  for (let yi = 0; yi < 3; yi++) {
    for (let xi = 0; xi < 3; xi++) {
      const a = yi * 4 + xi;
      const b = a + 1;
      const c = a + 4;
      const d = c + 1;
      idx.push(a, b, d, a, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

/**
 * Unity UI `Mask` / `RectMask2D` 裁剪（2026-12-23）。
 *
 * 把片元世界坐标转换到遮罩矩形本地坐标（支持 rotZ），落在矩形外即 discard。
 * 用 `onBeforeCompile` 注入而非新材质，保留 `MeshBasicMaterial` 的透明/颜色/
 * 纹理采样语义；`customProgramCacheKey` 确保带/不带裁剪的材质不会共用程序。
 */
function applyClipRectShader(
  material: THREE.MeshBasicMaterial,
  clipRect: TextureClipRect | undefined,
  compensation: number = 1,
  anchorX: number = 0,
  anchorY: number = 0
): THREE.Vector2 | null {
  if (!clipRect) return null;
  const cxRaw = Number(clipRect.cx);
  const cyRaw = Number(clipRect.cy);
  const halfWRaw = Number(clipRect.halfW);
  const halfHRaw = Number(clipRect.halfH);
  if (
    !Number.isFinite(cxRaw) ||
    !Number.isFinite(cyRaw) ||
    !Number.isFinite(halfWRaw) ||
    !Number.isFinite(halfHRaw) ||
    halfWRaw <= 0 ||
    halfHRaw <= 0
  ) {
    return null;
  }
  // 正交层锚点补偿：clipRect 与层几何同为「按 s(z) 烘焙的世界坐标」，整层绕相机轴
  // p' = cam + (p-cam)*k 时，遮罩中心同式、半宽/半高 ×k（透视 k=1 逐位不变）。
  const center = Scene.anchorCompensatePosition(
    cxRaw,
    cyRaw,
    anchorX,
    anchorY,
    compensation
  );
  const cx = center.x;
  const cy = center.y;
  const halfW = halfWRaw * compensation;
  const halfH = halfHRaw * compensation;
  const rad = ((Number(clipRect.rotation) || 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  /** 共享同一个 Vector2：resize 锚点变化时原地更新即可驱动 uniform（无需重编译） */
  const centerVec = new THREE.Vector2(cx, cy);
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uClipCenter = { value: centerVec };
    shader.uniforms.uClipHalf = { value: new THREE.Vector2(halfW, halfH) };
    shader.uniforms.uClipCos = { value: cos };
    shader.uniforms.uClipSin = { value: sin };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying vec2 vClipWorld;'
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvClipWorld = (modelMatrix * vec4(transformed, 1.0)).xy;'
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform vec2 uClipCenter;\nuniform vec2 uClipHalf;\nuniform float uClipCos;\nuniform float uClipSin;\nvarying vec2 vClipWorld;'
      )
      .replace(
        '#include <clipping_planes_fragment>',
        '#include <clipping_planes_fragment>\nvec2 clipRel = vClipWorld - uClipCenter;\nvec2 clipLocal = vec2(clipRel.x * uClipCos + clipRel.y * uClipSin, -clipRel.x * uClipSin + clipRel.y * uClipCos);\nif (abs(clipLocal.x) > uClipHalf.x || abs(clipLocal.y) > uClipHalf.y) discard;'
      );
  };
  material.customProgramCacheKey = () => 'wallpaper-texture-clip-v1';
  return centerVec;
}

/**
 * from example: https://stemkoski.github.io/Three.js/Texture-Animation.html
 */
export class TextureAnimator {
  private texture: THREE.Texture;
  private tilesHorizontal: number;
  private tilesVertical: number;
  private numberOfTiles: number;
  private tileDisplayDuration: number;
  private currentDisplayTime: number;
  private currentTile: number;
  /** 承载平面（自转要改它的 `rotation.z`） */
  private textureMesh: THREE.Mesh;
  /** 自转角速度（度/秒，带符号；0 = 不自转） */
  private spinDegPerSec: number;
  /** 静态初始位置（TweenPosition 位移的基准） */
  private baseX: number;
  private baseY: number;
  /** 位置补间列表（Unity NGUI TweenPosition / 多层叠加） */
  private motions: TextureMotionConfig[];
  /** 补间已累计的时间（秒） */
  private motionElapsed: number;
  /**
   * 正交基准平面补偿系数 `k = orthoLayerCompensation(z, baseZ, projection)`：
   * 尺寸 ×k、位置绕相机锚点 `p' = cam + (p-cam)*k`（透视恒 1）。TweenPosition
   * 位移也按同一系数缩放，否则补间跑起来时偏移会退回 `s(z)` 尺度。
   */
  private readonly compensation: number;
  /** 原始 config 位置（锚点变化时重算 base） */
  private cfgX: number;
  private cfgY: number;
  /** 最近一次 TweenPosition 位移（resize 改锚点时要保留位移，不能覆盖掉） */
  private lastOffX: number;
  private lastOffY: number;

  /**
   *
   * @param meshConfig
   * @param texture
   */
  constructor(meshConfig: TextureMeshConfig, texture: THREE.Texture) {
    if (!texture) {
      throw 'texture does not fully loaded';
    }
    /**
     * 正交下把本层（世界坐标/尺寸按 `s(z)` 烘焙）补偿到基准平面：
     * 尺寸 ×k；位置绕相机轴锚定 `p' = cam + (p-cam)*k`（`cam` 随 resize 的 camY 变，
     * 见 `registerLayerAnchor`）；z 不变；透视 `k=1` 逐位不变。
     */
    const layerZ = meshConfig?.position?.z ?? -1000;
    const layerK = Scene.layerCompensation(layerZ);
    this.compensation = layerK;
    const cfgX = meshConfig?.position?.x ?? 0;
    const cfgY = meshConfig?.position?.y ?? 0;
    this.cfgX = cfgX;
    this.cfgY = cfgY;
    this.lastOffX = 0;
    this.lastOffY = 0;
    const anchor = Scene.getCameraAnchor();
    const initialPos =
      layerK === 1
        ? { x: cfgX, y: cfgY }
        : Scene.anchorCompensatePosition(
            cfgX,
            cfgY,
            anchor.x,
            anchor.y,
            layerK
          );
    // [MODIFIED] 原模板为 { map, side: DoubleSide, alphaTest: 1 }。
    // alphaTest:1 会让着色器丢弃一切 a < 1.0 的片元（three r149 的 alphatest_fragment），
    // 于是"半透明贴图"被硬边裁掉：实测 13 张分层背景里 _05/_08 会 100% 消失、
    // _01/_10/_11/_14 等丢 85~90% 像素，只有近乎不透明的 _12 能看。
    // 分层背景必须走标准透明混合，故改为 transparent + 关 alphaTest + 不写深度。
    // 注意：本套分层图是**直通 alpha（非预乘）**存储，因此不需要反转预乘，
    // 保持 three 默认（texture.premultiplyAlpha=false / material.premultipliedAlpha=false）即正确。
    var material = new THREE.MeshBasicMaterial({
      map: texture,
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
      alphaTest: 0,
    });
    const clipCenter = applyClipRectShader(
      material,
      meshConfig?.clipRect,
      layerK,
      anchor.x,
      anchor.y
    );
    var geometry = meshConfig?.slice
      ? buildSlicedGeometry(
          meshConfig.width,
          meshConfig.height,
          meshConfig.slice
        )
      : new THREE.PlaneGeometry(meshConfig?.width, meshConfig?.height, 1, 1);
    geometry.scale(
      meshConfig.scale ?? 1,
      meshConfig.scale ?? 1,
      meshConfig.scale ?? 1
    );
    if (layerK !== 1) {
      // 只放大 x/y（平面 z=0）；九宫格边框同属几何坐标，一起随层尺寸缩放。
      geometry.scale(layerK, layerK, 1);
    }
    var textureMesh = new THREE.Mesh(geometry, material);
    this.baseX = initialPos.x;
    this.baseY = initialPos.y;
    textureMesh.position.set(this.baseX, this.baseY, layerZ);
    Scene.scene?.add(textureMesh);

    this.texture = texture;
    this.motions = [];
    if (meshConfig?.motion) {
      this.motions.push(meshConfig.motion);
    }
    if (Array.isArray(meshConfig?.motions)) {
      for (const m of meshConfig.motions) {
        if (m) this.motions.push(m);
      }
    }
    this.motionElapsed = 0;
    this.tilesHorizontal = meshConfig?.tilesHorizontal ?? 1;
    this.tilesVertical = meshConfig?.tilesVertical ?? 1;
    this.numberOfTiles = meshConfig?.numTiles ?? 1;
    this.tileDisplayDuration = meshConfig?.tileDisplayDuration ?? 0;
    // ★ 自转（可选）。`PlaneGeometry` 以平面中心为原点 ⇒ `rotation.z`
    //   就是绕贴图中心转，与 Unity UI 的 pivot=(0.5,0.5) 一致，无需额外偏移。
    this.textureMesh = textureMesh;
    if (layerK !== 1) {
      // resize 后 camY 变化：重算锚点 base，但保留最近一次 TweenPosition 位移
      Scene.registerLayerAnchor((camX, camY) => {
        const p = Scene.anchorCompensatePosition(
          this.cfgX,
          this.cfgY,
          camX,
          camY,
          layerK
        );
        this.baseX = p.x;
        this.baseY = p.y;
        this.textureMesh.position.x =
          this.baseX + this.lastOffX * this.compensation;
        this.textureMesh.position.y =
          this.baseY + this.lastOffY * this.compensation;
        /** 遮罩中心与层同绕相机轴锚定（否则 camY 变化后 mask 相对层漂移） */
        if (clipCenter && meshConfig?.clipRect) {
          const cxRaw = Number(meshConfig.clipRect.cx);
          const cyRaw = Number(meshConfig.clipRect.cy);
          if (Number.isFinite(cxRaw) && Number.isFinite(cyRaw)) {
            const c = Scene.anchorCompensatePosition(
              cxRaw,
              cyRaw,
              camX,
              camY,
              layerK
            );
            clipCenter.set(c.x, c.y);
          }
        }
      });
    }
    this.spinDegPerSec = meshConfig?.spinDegPerSec ?? 0;
    // ★ 静态初始角：prefab 节点的世界 Z 旋转（度）。`PlaneGeometry` 以贴图中心为原点，
    //   与 Unity UI 的 pivot=(0.5,0.5) 一致，直接设 `rotation.z`；未给则保持 0（旧行为）。
    if (meshConfig?.rotation) {
      textureMesh.rotation.z = (meshConfig.rotation * Math.PI) / 180;
    }

    /**
     * ★★ 边缘寻址必须是 **`ClampToEdgeWrapping`**，不能是 `RepeatWrapping`（2026-10-11 修）。
     *
     * ## 为什么
     *
     * 平面几何的 UV 恰好走在 `[0,1]` 上，而 GPU 双线性采样在**最边缘那一像素**会取到
     * `v<0` / `v>1` 的 texel。`RepeatWrapping` 会把它们**环绕到贴图对面那一行/列** ——
     * 于是"贴图顶行的颜色"与"贴图底行的颜色"在边缘被混成一个值。只要这两行颜色不同，
     * 画面上就会出现**一条与内容无关的 1px 线**，颜色由两张边缘共同决定。
     *
     * ## 实测（S9 盛夏游乐场 `Asuna_S9_Background_01.png`，1700×1163）
     *
     * · 顶行 `RGB=[17,12,14] α=0`、底行 `RGB=[217,208,174] α=250`
     *   ⇒ 环绕混合出 `α≈125` 的暗色；
     * · 该层**上边缘**投影到屏幕时（长宽比小、按宽基准 ⇒ 可见高大 ⇒ 上边缘进入画面）
     *   就横贯整幅出现一条**淡灰线**；
     * · 逐层屏蔽实证：把这一层换成透明图 ⇒ 线消失；屏蔽其余各层 ⇒ 无变化。
     * · 游戏画幅（2.2667）下该边缘在画外 ⇒ 实录里看不到，与用户观察一致。
     *
     * ## 为什么换掉是安全的
     *
     * · `ClampToEdge` 在边缘采样**重复边缘自身那一行/列**（不是对面的）⇒ 边缘内容连续
     *   ⇒ 那条线消失；
     * · 对 `[0,1]` **内部**的采样，两种模式**逐像素相同** ⇒ 不动任何正常画面；
     * · 对 tile 动画安全：`update()` 用 `offset` 移动取景窗，`offset = k/N`（整数倍）
     *   ⇒ UV 恒在 `[0,1]` 内、上边界恰好落在 `1.0`，clamp 取到的正是该格的边缘 texel。
     *   本项目现存工程的 `tilesHorizontal/Vertical/numTiles` 一律 1、`tileDisplayDuration` 为 0
     *   （tile 动画根本没启用），此改动实际只影响"边缘那一像素"。
     */
    texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.repeat.set(1 / this.tilesHorizontal, 1 / this.tilesVertical);

    // how long has the current image been displayed?
    this.currentDisplayTime = 0;

    // which image is currently being displayed?
    this.currentTile = 0;
  }

  public update = (delta: number) => {
    /**
     * ★ 自转（2026-10-10）：`spinDegPerSec` 非 0 时绕贴图中心（z 轴）匀速转。
     *
     * 必须写在下面 `tileDisplayDuration === 0` 的提前返回**之前** ——
     * 本工程的贴图层全部 `tileDisplayDuration = 0`，写在后面会被直接跳过。
     *
     * `delta` 上游已钳在 0.1s（见 index.ts `render()` 的注释），故 WE 暂停恢复
     * 时不会因"整段暂停时长"而突跳一大段（最坏 0.4°，肉眼不可见）。
     * 取模 2π 只为避免长时间运行后 `rotation.z` 累积到丢精度。
     */
    if (this.spinDegPerSec !== 0) {
      const TWO_PI = Math.PI * 2;
      const step = ((this.spinDegPerSec * Math.PI) / 180) * delta;
      this.textureMesh.rotation.z =
        (this.textureMesh.rotation.z + step) % TWO_PI;
    }

    /**
     * ★ TweenPosition（2026-12-23）：贴在 `tileDisplayDuration === 0` 的提前
     * 返回之前累计，与自转同口径（delta 已由上游钳到 0.1s）。
     * style：0 Once（跑完停在终点）/ 1 Loop（循环，缺省）/ 2 PingPong（往返）。
     */
    if (this.motions.length > 0) {
      this.motionElapsed += delta;
      let offX = 0;
      let offY = 0;
      for (const m of this.motions) {
        const dur = Number(m.duration);
        if (!Number.isFinite(dur) || dur <= 1e-6) continue;
        const delay = Number.isFinite(Number(m.delay)) ? Number(m.delay) : 0;
        const t = Math.max(0, this.motionElapsed - delay);
        const rawStyle = Number(m.style);
        const style = Number.isFinite(rawStyle) ? Math.floor(rawStyle) : 1;
        let p: number;
        if (style === 0) {
          p = Math.min(1, t / dur);
        } else if (style === 2) {
          const phase = (t / dur) % 2;
          p = phase <= 1 ? phase : 2 - phase;
        } else {
          p = (t / dur) % 1;
          if (p < 0) p += 1;
        }
        offX += (Number(m.dx) || 0) * p;
        offY += (Number(m.dy) || 0) * p;
      }
      this.lastOffX = offX;
      this.lastOffY = offY;
      this.textureMesh.position.x = this.baseX + offX * this.compensation;
      this.textureMesh.position.y = this.baseY + offY * this.compensation;
    }

    const milliSec = 1000 * delta;
    // if display time is zero for each tile, then no animation
    if (this.tileDisplayDuration === 0) {
      return;
    }

    this.currentDisplayTime += milliSec;
    while (this.currentDisplayTime > this.tileDisplayDuration) {
      this.currentDisplayTime -= this.tileDisplayDuration;
      this.currentTile++;
      if (this.currentTile === this.numberOfTiles) this.currentTile = 0;
      var currentColumn = this.currentTile % this.tilesHorizontal;
      this.texture.offset.x = currentColumn / this.tilesHorizontal;
      var currentRow = Math.floor(this.currentTile / this.tilesHorizontal);
      this.texture.offset.y = currentRow / this.tilesVertical;
    }
  };
}
