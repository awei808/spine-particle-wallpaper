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

import { bindParticleScene } from '../packages/spine-particle-runtime/src/sceneBridge';
import THREE from 'three';
import {
  Configs,
  FrameFillMode,
  FrameRect,
  TextureMeshConfig,
  VideoMeshConfig,
} from './config.type';
import {
  DEFAULT_FRAME_DESIGN_SIZE,
  effectiveViewRectOf,
  frameBoundsOfBaseLayer,
  fullFrameRect,
  isFullFrameRect,
  normalizeFrameRect,
  orthoLayerCompensation,
  anchorCompensatePosition,
  panFrameRect,
  projectFrameRectToViewport,
  ProjectionMode,
  resolveFrameRectForViewport,
  resolveProjection,
  scaleFrameRect,
  sameFrameRect,
  resolveFitAspect,
} from './frameGeometry';

/**
 * 自由取景的纯几何也从这里 re-export（「走景唯一真源」的一部分）：
 * 面板/持久化/测试都可以只认 `initScene` 这一处取景口径。
 */
export {
  DEFAULT_FRAME_DESIGN_SIZE,
  effectiveViewRectOf,
  frameBoundsOfBaseLayer,
  fullFrameRect,
  isFullFrameRect,
  normalizeFrameRect,
  orthoLayerCompensation,
  anchorCompensatePosition,
  panFrameRect,
  projectFrameRectToViewport,
  resolveFrameRectForViewport,
  resolveProjection,
  scaleFrameRect,
  sameFrameRect,
};
export type { ProjectionMode };

export let scene: THREE.Scene | null = null;
export let renderer: THREE.WebGLRenderer | null = null;
export let cursorX: number = 0;
export let cursorY: number = 0;
/**
 * 当前相机。缺省透视（`PerspectiveCamera`）；`config.projection === 'orthographic'`
 * 时为 `OrthographicCamera`（`initScene` 装配）。两者都支持 `.position` / `unproject()` /
 * `projectionMatrix`；需要区分时读 `(camera as any).isOrthographicCamera` 或 `projectionMode`。
 */
export let camera: THREE.PerspectiveCamera | THREE.OrthographicCamera | null =
  null;

export type DesignFrameRect = {
  left: number;
  right: number;
  bottom: number;
  top: number;
};

/**
 * 原游戏可见范围（设计画幅 `config.width × config.height`）在给定深度 `z` 平面上的
 * 世界矩形（`z` 为负，取 `|z|`）。由 `initScene` 装配；未初始化（纯 ts-node 单测
 * 未调 `initScene`）时 `rectAtZ()` 返回 `null`。
 *
 * 用途：某些层的内容原本位于设计画布之外，但壁纸在更「高」的视口（16:9 / 16:10 的
 * `fitAspect:'width'`）会多露出设计画幅上下方区域。开启
 * `ParticleMeshConfig.clipToDesignFrame` 的粒子系统按本矩形做片元裁剪，还原原游戏
 * 可见范围 —— 典型是 S9 `yun` 云层（位于设计画幅上方，原游戏只露出底部约 6px 的
 * 全透明区）。
 */
export const designFrame = {
  /**
   * **原始设计画幅**（`config.width × config.height` 对应的原游戏取景矩形）在
   * 给定深度 `z` 平面的世界矩形（`z` 为负，取 `|z|`）。
   *
   * ★ 这是「原始设计画幅」，**不随自由取景的平移/缩放变化**：
   *   `clipToDesignFrame` / `fadeBelowDesignFrame` 的语义是"还原原游戏可见范围/
   *   原游戏画幅下缘"，必须始终用这一份（见 `ParticleAnimator`）。
   *   要取"当前相机在本帧真正看到的范围"请用 `visibleRectAtZ`。
   * ★ 正交投影（`projection:'orthographic'`）下 z 不改变屏幕尺寸 ⇒ 任意 z 返回同一矩形
   *   （半高 `|base.z|·tan(fovDesign/2)`）；透视保持按 `|z|` 缩放。
   */
  rectAtZ: (_z: number): DesignFrameRect | null => null,
  /**
   * **当前可见范围**（当前相机视锥在给定 z 平面的世界矩形切片）。
   * 随 `fitAspect` / `fitAdaptive` / 自由取景的平移缩放与窗口比例变化。
   * ★ 正交下对任意 z 返回同一矩形（常数 `s` 投影）。
   */
  visibleRectAtZ: (_z: number): DesignFrameRect | null => null,
};

/**
 * 当前生效的投影模型（`initScene` 装配前缺省 `'perspective'`）。
 * 与 `config.projection` 同源，经 `resolveProjection` 归一。
 */
export let projectionMode: ProjectionMode = 'perspective';

/**
 * 正交投影的常数缩放 `s`（**世界单位 / 设计像素**，= `computeFitView` 的 `unitScale`/
 * `pxWorld` = `2·|base.z|·tan(fovDesign/2) / designH`）。
 *
 * - 正交模式：所有深度层共用这一个常数（基准层映射与透视模式逐位一致，只消除近大远小）；
 * - 透视模式：`null`（每层 `s(z)` 随 z 变，没有单一常数）。
 */
export let orthoUnitScale: number | null = null;

/**
 * 正交投影的**基准层 z**（`computeFitBase` 选出的最底层 texture 的 z；透视 / 装配前
 * 为 `null`）。与 `orthoLayerCompensation(z, baseZ, projection)` 的 `baseZ` 同一个值；
 * 各 animator 通过 `layerCompensation(z)` 拿校验过的 `k`，不自己重抄公式。
 */
export let orthoBaseZ: number | null = null;

/** 正交基准层 z（透视 / 未初始化 ⇒ `null`） */
export const getOrthoBaseZ = (): number | null => orthoBaseZ;

/**
 * 当前场景某深度层应乘的基准平面补偿系数（**唯一消费入口**；纯公式在
 * `frameGeometry.orthoLayerCompensation`）：
 * - 正交：`k = |base.z| / |z|`（位置 x/y 与尺寸同乘；z 不变）；
 * - 透视 / 未初始化 / z=0 或非有限：`1`（逐位不变）。
 *
 * animator 在构造层几何时调用一次（建好的变换即基准平面坐标，resize/自由取景只动相机，
 * 不会覆盖它）。
 */
export const layerCompensation = (z: number): number =>
  orthoLayerCompensation(z, orthoBaseZ ?? 0, projectionMode);

/** 当前相机锚点（`camera.position` 的 x/y；未装配 / 非有限 ⇒ (0,0)） */
export type CameraAnchor = { x: number; y: number };
export const getCameraAnchor = (): CameraAnchor => {
  const cam = camera;
  if (!cam) {
    return { x: 0, y: 0 };
  }
  const x = cam.position.x;
  const y = cam.position.y;
  return {
    x: typeof x === 'number' && isFinite(x) ? x : 0,
    y: typeof y === 'number' && isFinite(y) ? y : 0,
  };
};

/**
 * 正交层锚点监听（`applyPendingResize` 在 `applyCameraFit` 后调用 `syncLayerAnchors`）。
 * `camX` 自适应下静态，`camY` 随视口比例（垂直覆盖最小平移）变化，所以 y 锚点不能只在
 * 构造时算一次。监听器收到的是**当前相机锚点绝对值**，由层按 `cfg + (raw-cfg)*k` 重算。
 */
type LayerAnchorListener = (camX: number, camY: number) => void;
const layerAnchorListeners = new Set<LayerAnchorListener>();

/** 注册锚点监听（立即用当前相机锚点调用一次；返回幂等退订） */
export const registerLayerAnchor = (
  listener: LayerAnchorListener
): (() => void) => {
  layerAnchorListeners.add(listener);
  const a = getCameraAnchor();
  listener(a.x, a.y);
  return () => {
    layerAnchorListeners.delete(listener);
  };
};

/** 相机锚点变化后重算所有已注册层的位置（resize / 重新取景后调用；幂等） */
export const syncLayerAnchors = (): void => {
  if (!layerAnchorListeners.size) {
    return;
  }
  const a = getCameraAnchor();
  layerAnchorListeners.forEach((fn) => {
    try {
      fn(a.x, a.y);
    } catch (e) {
      console.error('[fit] layer anchor sync failed:', e);
    }
  });
};

/** 投影桥（给粒子运行时「#5 粒子投影/深度」）：投影模式 + 正交常数缩放 */
export type ProjectionBridgeInfo = {
  projection: ProjectionMode;
  /**
   * 正交：常数 `s`（世界单位 / 设计像素）；透视：`null`。
   */
  unitScale: number | null;
};

/**
 * 纯函数版投影桥（`initScene.calc()` 的 `projection`/`unitScale` → 桥语义）。
 * 回归 `_regress/145` 与 `projectionBridgeOf` 共用同一口径。
 */
export const projectionBridgeOf = (
  view: Pick<FitViewMetrics, 'projection' | 'unitScale'>
): ProjectionBridgeInfo => ({
  projection: view.projection,
  unitScale: view.projection === 'orthographic' ? view.unitScale : null,
});

/** 当前投影模式（实时读 `initScene` 装配结果；缺省 `'perspective'`） */
export const getProjection = (): ProjectionMode => projectionMode;
/** 正交常数缩放 `s`（世界单位/设计像素）；透视模式 `null` */
export const getUnitScale = (): number | null => orthoUnitScale;

/**
 * P2 culling helper: current camera visible world rect at depth `z` (delegates to
 * `designFrame.visibleRectAtZ`; returns null before `initScene` initialisation).
 * Kept as a named export so consumers don't have to know about the object layout.
 */
export const visibleRectAtZ = (z: number): DesignFrameRect | null =>
  designFrame.visibleRectAtZ(z);

/**
 * Bind the standalone particle runtime (`packages/spine-particle-runtime`)
 * to this host scene. Closures read the live exported bindings and
 * `designFrame` callbacks, so tests that temporarily override
 * `designFrame.rectAtZ` / `visibleRectAtZ` keep working.
 *
 * ★ 投影桥（#5，2026-12-27）：`getProjection` / `getUnitScale` 两个可选键把当前投影模型
 *   （`projectionMode`）与正交常数缩放 `s`（`orthoUnitScale`，透视下 `null`）交给粒子
 *   运行时。透视 / 未绑定这两个键 ⇒ 运行时按原透视行为逐位不变；正交下运行时用常数 `s`
 *   取代每层 `s(z_mesh)` 的 `unitScale`，并用 `visibleRectAtZ(z).top−bottom` 求
 *   `min/maxParticleSize` 的视口世界高度（不再读不存在的正交相机 `.fov`）。
 */
const particleSceneBinding = {
  getScene: () => scene,
  getCamera: () => camera,
  designFrameRectAtZ: (z: number) => designFrame.rectAtZ(z),
  visibleRectAtZ: (z: number) => designFrame.visibleRectAtZ(z),
  getProjection: () => getProjection(),
  getUnitScale: () => getUnitScale(),
  getLayerCompensation: (z: number) => layerCompensation(z),
  getCameraAnchor: () => getCameraAnchor(),
  registerLayerAnchor: (listener: (camX: number, camY: number) => void) =>
    registerLayerAnchor(listener),
};
bindParticleScene(particleSceneBinding);

/**
 * 最近一次**光标位置更新**的时刻（ms）。
 *
 * ## 为什么记在这里
 *
 * 渲染循环要做"空闲降帧"（见 `index.ts` 的 `render()`）：一段时间没有鼠标活动
 * 就把帧率压下来，鼠标一动立刻恢复。判据必须来自**已有的** mousemove/mousedown
 * 监听 —— 再挂一套 `pointermove` 只会让高频事件多走一遍主线程。
 *
 * 所以由 `updateCursorFromClient`（`mousemove` / `mousedown` 的公共出口）打点，
 * 对外只暴露一个只读取值函数。
 *
 * 初值取模块加载时刻：页面刚打开、资源还在解码时不该被判成"空闲"。
 */
let lastCursorAtMs = Date.now();

/** 最近一次光标更新的时刻（ms）—— 空闲降帧的输入 */
export const getLastCursorAtMs = (): number => lastCursorAtMs;

/**
 * 把客户端像素坐标换算成 NDC（与 onMouseMove 里那份保持同一口径）。
 * 抽出来是因为后续"点击/按下"也要用同一套换算：
 * 原实现只在 mousemove 里更新，若用户直接在某点按下而未曾移动鼠标，
 * cursorX/cursorY 会停留在 0，热区命中就会出错。
 */
export const updateCursorFromClient = (clientX: number, clientY: number) => {
  cursorX = (clientX / window.innerWidth) * 2 - 1;
  cursorY = -(clientY / window.innerHeight) * 2 + 1;
  // 打点给「空闲降帧」用（见本文件同名变量的注释）
  lastCursorAtMs = Date.now();
};

/**
 * 全屏适配：**水平锁定 + 垂直自由**。
 *
 * 完整推导、阈值依据与验证见 `09_壁纸适配_素材与技术/07_全屏适配_探针1700x750.md`。
 *
 * ⚠️ 本段最初是**直接 patch 进 bundle.js** 的（`_work_全屏适配/03/13/16_patch_*.py`），
 * 2026-09-20 做热区改造时按 bundle 里**实际生效的代码**逐字还原回 TS。
 * 还原口径：与补丁后 bundle 的 `initScene` 模块**逐语句等价**（含 `camY` 三元表达式的
 * 运算优先级、`Math.round` 已去除这两处易错点）。
 *
 * ★ 改这里的验收方式（2026-10-10 更新；原 `_work_全屏适配/07_单测_fit逻辑.js` 与
 *   `14_验证_新下限与回归.py` 已随该目录归档、不在工作区）：必须**用真实渲染量**，不能只看代码。
 *   起静态服务 + 无头 Chrome，用 `Emulation.setDeviceMetricsOverride` 造出各种视口比例，然后读三样：
 *   ① canvas 的 `getBoundingClientRect()` —— 现在**恒等于视口**（不再 letterbox）；
 *   ② `#__fitErr` 红条是否存在（内容里带"露黑边：左 Npx / 右 Npx…"）；
 *   ③ 截图像素：内容带**内部**是否出现 renderer clear-color 的黑（这一条才是"真露黑"的铁证，
 *      因为黑边与"被裁"在截图外形上很难分辨）。
 *   ①恒等 + ②存在 + ③内部有暗列 ⇒ 判据正确；①恒等 + ②不存在 + ③内部有暗列 ⇒ 检测漏了。
 */
type FitResult = {
  /** 本次生效的渲染倍率（`configs.dpr` 解析后的实际值） */
  dpr: number;
  /** 画布宽（CSS px，未取整）—— 2026-10-10 起**恒等于视口宽**（不再钳制/letterbox） */
  w: number;
  /** 画布高（CSS px，未取整）—— 同上，恒等于视口高 */
  h: number;
  /** 本帧视口比例（不再夹到任何区间） */
  aspect: number;
  /** 该视口下应保持的垂直 FOV（度）。正交下仅记录（= 基准深度的透视等价值），不进入相机 */
  fov: number;
  /** `tan(fov/2)`（与 `computeFitView` 同源，供 `visibleRectAtZ` 等使用） */
  tanHalfFov: number;
  /** 相机 y（垂直锚点补偿） */
  camY: number;
  /**
   * 本帧**可见半高**（世界单位）：透视 = `|底层 z| × tan(fov/2)`（每层随 z 变）；
   * 正交 = 所有 z 共用的常数半高（基准深度 `|base.z| × tan(fov/2)` 的等价值）。
   *
   * ★ 给"设计画幅坐标 → 视口归一化"用（`touch.zones[].design` 与任何需要
   *   跨分辨率稳定的屏幕矩形）：`fitAspect: 'width'` 下可见**宽**恒定、可见**高**
   *   随视口比例变，所以设计态量出来的 v 必须按 `halfHD / halfH` 重投影，
   *   否则 16:9 下整块热区会向下漂（1700×750 的 v≈0.128 → 1920×1080 居中取景 v≈0.208）。
   */
  halfH: number;
  /** **设计态**（`config.width × config.height` 那个比例）的可见半高，与 `halfH` 同单位 */
  halfHD: number;
  /** 当前相机 x（自适应模式 = `config.cameraX`；自由取景平移后 = 新相机位置） */
  camX: number;
  /** 视口真实比例（未夹） */
  a: number;
  /** 视口真实尺寸 */
  rw: number;
  rh: number;
  /**
   * 当前**可见范围**（设计画布像素，原点左上，比例恒等于 `a`）。
   * 自适应模式由相机反推；自由取景模式由 `displayRect` + 留边/填充策略算出。
   * 热区/字幕锚点在自由取景下按它线性投影（与相机渲染同一套几何）。
   */
  viewRect: FrameRect;
  /** 自由取景时用户选中的显示矩形（设计 px）；自适应模式 = 原始设计画布 */
  displayRect: FrameRect;
  /** 本帧生效的最大画幅矩形（最底层 texture 覆盖 ∪ 设计画布，设计画布 px；y 可为负） */
  frameBounds: FrameRect;
  /**
   * 自由取景的**离轴裁剪窗口**（`THREE.PerspectiveCamera.setViewOffset` 同口径：
   * 固定拍最大画幅的参考相机，只裁显示 `displayRect` 那一块）；自适应模式 = `null`。
   */
  viewOffset: ViewOffsetRect | null;
  /**
   * `displayRect` 在视口中的归一化矩形（`u0/v0/u1/v1`，0~1，左上原点）。
   * `contain` 时在 `[0,1]²` 内（外侧是留边）；`cover` 时可能超出 `[0,1]`（被视口裁切）。
   */
  contentRect: { u0: number; v0: number; u1: number; v1: number };
  /** 当前是否处于"关闭自适应/自由取景"模式（`fitAdaptive === false`） */
  freeFrame: boolean;
  /** 自由取景生效的留边/填充策略（自适应模式恒 `'contain'`） */
  frameFill: FrameFillMode;
  /** 生效的投影模型（`config.projection`，缺省 `'perspective'`） */
  projection: ProjectionMode;
  /**
   * 世界单位 / 设计像素（基准深度 `s(base.z)`，即 `pxWorld`）。
   * 透视下只是基准深度换算（其它 z 的 `s(z)` 已烘进 config 几何）；
   * 正交下就是**所有深度层共用的常数 `s`**（也经投影桥 `getUnitScale()` 暴露）。
   */
  unitScale: number;
  /**
   * `contain` 留边时被遮住的一侧矩形（视口归一化，0~1）；无留边 / 自适应 / cover = null。
   * `initScene` 据此渲染不透明边条，避免把边条误判成「露黑」。
   */
  letterbox: { u0: number; v0: number; u1: number; v1: number } | null;
  /**
   * 四边**真实露黑**的 CSS px（0 = 该边铺满；`noCover` = 没有 texture/video 覆盖层）。
   *
   * ★ 这是逐层投影到屏幕归一化坐标后算出来的**实际缺口**，不是拿去比某个配置数字。
   * ★ Spine/粒子-only 场景（如 Akaset_S4）同样没有覆盖层，但并非空屏：
   *   `noCover` 只在没有任何 spine/particle 可绘制层时才算露黑（见 `bad`）。
   */
  leak: {
    left: number;
    right: number;
    top: number;
    bottom: number;
    noCover: boolean;
  };
  /** 是否真的露黑（任一边超过 `LEAK_EPS`，或完全没有覆盖层且没有 spine/particle 可绘制层） */
  bad: boolean;
  /**
   * 是否**没有可用的 `texture` 底色层**（此时 `base.z` 回退到设计深度，
   * 见 `computeFitBase`）。
   *
   * `warn()` 用它把「无 texture 层 / 相机深度兜底」与「有底图但露黑 / 无覆盖层」
   * 区分开：旧口径下前者也会落进露黑红条，只说"露黑 / 无覆盖层"，排查方向被带偏。
   */
  noTextureBase: boolean;
};

/**
 * 取景的底层锚定事实（`initScene` 的 `calc()` / `detectLeak()` 共用）。
 *
 * 纯函数、不依赖 THREE / DOM，`_regress` 可直接断言：
 * - `cov`：「带显式宽高的层」（`texture` / `video`）的覆盖清单（逐层投影做露黑检测）；
 * - `z`：`z` 最小的 **`texture`** 层的深度（基准投影平面）；
 * - `hasTextureBase`：是否存在可用的 `texture` 底色层（`false` ⇒ `z` 用了设计深度兜底）。
 *
 * ★ 垂直基准不再是「最底层 texture 的底边」：游戏里设计画幅的垂直中心恒为
 *   prefab 根节点 / 画布中心（world y=0），画布高度恒为 750 UI px（CanvasScaler
 *   `1334×750`, `m_MatchWidthOrHeight=1`）。`_regress/113` / `_regress/118` 固定该口径。
 */
export type FitBase = {
  cov: { x: number; y: number; w: number; h: number; z: number }[];
  z: number;
  hasTextureBase: boolean;
  /** 最底层 texture 的世界矩形（宽高已乘 scale）；无 texture 底色层时 `null` */
  baseLayer: { x: number; y: number; w: number; h: number; z: number } | null;
};

/**
 * 扫一遍网格，提取取景锚定事实。
 *
 * ## 为什么需要设计深度兜底（2026-12-17，P1-7）
 *
 * 旧实现 `let zMin = Infinity`，只对 `texture` 层更新。若素材里**一个 `texture` 层都没有**
 * （只有 video / spine / particle，或空 meshes），`base.z` 停在 `Infinity`
 * ⇒ `halfH = |base.z|·tan(fov/2)`、`camY`、`halfHD` 全是 `Infinity/NaN`
 * ⇒ 相机 y=Infinity，整屏不渲染，红条却只说「无覆盖层」，误导诊断。
 *
 * 兜底取**设计深度** `|z| = |height| / (2·tan(fovDesign/2))`（负 z，相机朝 −z 看）：
 * 在该平面上、设计态 fov 下可见高恰为 `height`（1 世界单位 = 1 设计像素），
 * 且 `designFrameRectAtZ(fallbackZ)` 正好回到 `width × height` 设计画幅 ——
 * 与 `designFrame` / `designFitOf` 的换算口径一致。
 *
 * ★ 垂直基准（2026-12-26）：设计画幅中心恒为 prefab 根节点 / world y=0，
 *   可见窗口在 coverage 允许时以 y=0 为中心上下对称扩展（旧实现把窗口下边界钉在
 *   最底层 texture 底边；当最底层只是偏上的局部背景层时（如 Aurora_S3 的
 *   `Background_02` y=-17.5~665.5），整窗会被抬高近半屏，只剩上半画面）。
 *   设计深度兜底保留：0 个 texture 层的工程（Akaset_S4 是 3 Spine + 11 粒子）仍有
 *   有限的基准深度与覆盖检测，并按 `cov` 做最小垂直夹取（不再被抬高 halfH）。
 *
 * ⚠️ `video` / `spine` / `particle` 仍**不参与** `base` 的 z 选取
 *   （保持「base 只从 texture 里挑」的既有口径）；`video` 只进 `cov` 做覆盖检测。
 *   但即使只有 video 层，兜底也让相机/投影保持有限，并由 `hasTextureBase=false`
 *   在 `warn()` 里单独说明。
 */
export const computeFitBase = (
  meshes: Configs['meshes'] | undefined,
  height: number,
  fovDesign: number
): FitBase => {
  const list = meshes || [];
  let zMin = Infinity;
  let baseLayer: FitBase['baseLayer'] = null;
  const cov: FitBase['cov'] = [];
  for (let i = 0; i < list.length; i++) {
    const m = list[i] as TextureMeshConfig | VideoMeshConfig;
    if (!m || !m.position) {
      continue;
    }
    if (m.type !== 'texture' && m.type !== 'video') {
      continue;
    }
    const w = (m.width || 1) * (m.scale || 1);
    const h = (m.height || 1) * (m.scale || 1);
    cov.push({
      x: m.position.x,
      y: m.position.y,
      w,
      h,
      z: m.position.z,
    });
    if (m.type === 'texture' && m.position.z < zMin) {
      zMin = m.position.z;
      baseLayer = {
        x: m.position.x,
        y: m.position.y,
        w,
        h,
        z: m.position.z,
      };
    }
  }
  const hasTextureBase = isFinite(zMin);
  if (!hasTextureBase) {
    const safeHeight =
      typeof height === 'number' && isFinite(height) && height !== 0
        ? Math.abs(height)
        : 1;
    const tanHalf = Math.tan((fovDesign * Math.PI) / 360);
    const designDepth =
      isFinite(tanHalf) && tanHalf > 0
        ? safeHeight / (2 * tanHalf)
        : safeHeight / 2;
    zMin = -(isFinite(designDepth) && designDepth > 0 ? designDepth : 1);
    baseLayer = null;
  }
  return { cov, z: zMin, hasTextureBase, baseLayer };
};

/**
 * 取景视口几何（`initScene.calc()` 与回归共用，纯函数、不依赖 DOM/WebGL）。
 *
 * ★ 2026-12-17 复核（覆盖缺口）：从 `calc()` 抽出 `fov / tanHalfFov / halfH /
 *   camY / halfHD` 这组计算，避免回归脚本自己重抄公式（测的必须是生产代码）。
 *   要求 `base.z` 已由 `computeFitBase` 保证有限（无 texture 时设计深度兜底），
 *   因此输出全部有限、不会出现旧版 `Infinity/NaN`。
 */
export type FitViewMetrics = {
  /** 视口宽高比 `vw / vh` */
  a: number;
  /**
   * 本帧实际相机的垂直 fov（度）。
   * 自由取景 = **最大画幅参考相机**的 fov（不随选中矩形/倍率变化）；见 `viewOffset`。
   */
  fov: number;
  /** 实际相机 `tan(fov/2)`（自由取景 = 参考相机值） */
  tanHalfFov: number;
  /** 实际相机半高 `|base.z|·tanHalfFov`（自由取景 = 参考相机值） */
  halfH: number;
  /** 实际相机 y（自由取景 = 最大画幅参考相机位置） */
  camY: number;
  /** 实际相机 x（自由取景 = 最大画幅参考相机位置） */
  camX: number;
  /** 设计态半高（`|base.z|·tanHalfDesign`，热区投影用） */
  halfHD: number;
  /**
   * 自由取景的离轴裁剪窗口（固定最大画幅参考相机 + 裁 `displayRect` 子块）；
   * 自适应模式 = `null`。
   */
  viewOffset: ViewOffsetRect | null;
  /** 当前可见范围（设计画布像素，比例 = `a`） */
  viewRect: FrameRect;
  /** 自由取景显示矩形（设计 px）；自适应模式 = 原始设计画布 */
  displayRect: FrameRect;
  /** 最大画幅矩形（最底层 texture 的完整覆盖，设计 px；y 可为负） */
  frameBounds: FrameRect;
  /** 显示矩形在视口里的归一化矩形（contain 在 [0,1] 内；cover 可能超出） */
  contentRect: { u0: number; v0: number; u1: number; v1: number };
  /** 是否处于关闭自适应 / 自由取景模式 */
  freeFrame: boolean;
  /** 生效的留边/填充策略（自适应模式恒 `'contain'`） */
  frameFill: FrameFillMode;
  /** 生效的投影模型（`opts.projection`；缺省 `'perspective'`） */
  projection: ProjectionMode;
  /**
   * 世界单位 / 设计像素（基准深度 `s(base.z)`，即 `pxWorld`）。
   * 正交下是所有深度层共用的常数 `s`；透视下仅基准深度换算。
   */
  unitScale: number;
  /**
   * 基准层 z（`computeFitBase` 的 `base.z`，负值）。正交层补偿
   * `k = |baseZ| / |z|` 的锚点；`computeLeak` 据此把每层世界矩形换算到基准平面。
   */
  baseZ: number;
};

/**
 * 固定参考相机的离轴裁剪窗口（单位沿用最大画幅的设计 px；`setViewOffset` 只取比值）。
 * 画幅内左上原点：`(offsetX, offsetY)` = `displayRect` 相对 `frameBounds` 的左上角。
 */
export type ViewOffsetRect = {
  fullWidth: number;
  fullHeight: number;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
};

/**
 * 自适应取景的垂直相机 y：优先画布中心 `0`，只在覆盖不足时做最小平移。
 *
 * 与 `detectLeak` 的逐层投影同解：对每个带宽高的层 i，投影底/顶边满足
 *   底覆盖：`(b_i - camY)/(|z_i|·tanHalfFov) <= -1` ⇔ `camY >= b_i + |z_i|·tanHalfFov`
 *   顶覆盖：`(t_i - camY)/(|z_i|·tanHalfFov) >=  1` ⇔ `camY <= t_i - |z_i|·tanHalfFov`
 * 因此「至少一层盖住底」要求 `camY >= min_i(b_i + halfH_i)`，
 * 「至少一层盖住顶」要求 `camY <= max_i(t_i - halfH_i)`。
 * - 区间包含 0 ⇒ `camY=0`（画布中心，游戏口径）；
 * - 区间不含 0 ⇒ 取最近边界（最小平移，不露黑）；
 * - 区间为空（覆盖高度 < 可见高，按宽超宽屏等）⇒ 取中点把两边缺口均分。
 *
 * ★ 正交投影（2026-12-27 修正）：渲染层用**锚点式**补偿
 *   `p' = cam + (p - cam)·k`（见 `anchorCompensatePosition`），层相对相机的偏移被乘
 *   `k`，等价于该层在透视下的屏幕投影；且正交 `tanHalfFov` 与透视同一套（正交
 *   `halfH = baseDepth·tanHalfFov`）。所以覆盖判据对两种投影**同一公式**：
 *   `halfH_i = |z_i|·tanHalfFov = orthoHalfH / k(z_i)`，无需正交专用分支，
 *   正交与透视得到同一个 `camY`。
 */
const camYForVerticalCoverage = (
  cov: FitBase['cov'],
  tanHalfFov: number
): number => {
  if (!(tanHalfFov > 0) || !cov.length) {
    return 0;
  }
  let minCamY = Infinity;
  let maxCamY = -Infinity;
  for (let i = 0; i < cov.length; i++) {
    const L = cov[i];
    const d = Math.abs(L.z);
    if (!(d > 0) || !isFinite(d) || !isFinite(L.y) || !isFinite(L.h)) {
      continue;
    }
    const halfH = d * tanHalfFov;
    if (!isFinite(halfH)) {
      continue;
    }
    const lo = L.y - L.h / 2 + halfH;
    const hi = L.y + L.h / 2 - halfH;
    if (lo < minCamY) {
      minCamY = lo;
    }
    if (hi > maxCamY) {
      maxCamY = hi;
    }
  }
  if (!isFinite(minCamY) || !isFinite(maxCamY)) {
    return 0;
  }
  if (minCamY <= maxCamY) {
    return Math.min(Math.max(0, minCamY), maxCamY);
  }
  return (minCamY + maxCamY) / 2;
};

/**
 * 自由取景 / 自适应模式共用的取景纯函数（`_regress/113` / `118` 共用）。
 *
 * ## 两套模式的单一数据模型
 *
 * 设计画布是一块 `designW × designH` 的像素平面（左上原点），原游戏相机把它在
 * 基准深度上的世界矩形定为 `designFrame.rectAtZ(base.z)`（中心 `cameraX` / world y=0，
 * 半高 `baseDepth·tanHalfDesign`）。任意本帧相机（`camX/camY/tanHalfFov/aspect`）
 * 在这块设计平面上切出的**可见范围**就是 `viewRect`（设计 px，比例恒 = 视口比例 `a`）：
 *
 * - 自适应（`fitAdaptive !== false`，缺省）：`fov / halfH` 按 `fitAspect` 计算（按宽 /
 *   按高公式不变），垂直优先以画布中心 `camY=0` 对称扩展；仅当图层覆盖不到时按
 *   `camYForVerticalCoverage` 做最小平移避免露黑，再反推 `viewRect`；
 * - 关闭自适应（`fitAdaptive === false`）：固定**最大画幅参考相机**（相机位置/fov 恒等于
 *   拍满 `frameBounds` 时的参数），选中的 `displayRect` 只是该参考投影上的一个
 *   离轴裁剪窗口 `viewOffset`（`PerspectiveCamera.setViewOffset`）。这样所有深度层级
 *   同源于同一张最大画幅投影，**不会因为移动相机产生视差**（缩略图预览线性对应），
 *   放大/平移任意矩形都只是 2D 裁剪 + 缩放。
 *   `viewRect` 仍是选中 `displayRect` 对应的设计画布范围，供热区/字幕锚点等线性投影。
 *
 * 返回的 `contentRect` 是 `displayRect` 在视口里的归一化矩形：`contain` 时在
 * `[0,1]²` 内（外侧留边），`cover` 时超出视口（被裁切）。`initScene` 用它对露黑
 * 检测做目标区域裁剪，并在 `contain` 留边处盖不透明边条。
 *
 * ★ 正交投影（`opts.projection === 'orthographic'`，2026-12-27；锚点修正）：
 *   - 所有 z 共用**常数** `s = pxWorld = 2·|base.z|·tan(fovDesign/2)/designH`
 *     （世界单位/设计像素；基准层映射与透视基准深度逐值一致，只消除近大远小）；
 *   - 自适应：透视/正交共用同一套 `fov` / `tanHalfFov` / `halfH = baseDepth·tanHalfFov` /
 *     `camX` / `camY`；正交层渲染用锚点补偿 `p' = cam + (p-cam)·k`（`k=|baseZ|/|z|`），
 *     使任意层点的 NDC 与透视逐点相同（只去掉近大远小）；
 *   - 自由取景：参考相机覆盖 `frameBounds`（`halfH = frameBounds.h/2 × s`），`viewOffset`
 *     裁剪与透视同语义；相机轴上的锚点补偿让四类层同样与透视参考投影等价；
 *   - `fov`/`tanHalfFov` 不进入正交相机投影（不产生视角/近大远小），但 `fovDesign`
 *     仍是常数 `s` 的**标定来源**；`fov`/`tanHalfFov` 在指标里是基准深度的等价记录值；
 *   - `camY` 覆盖检测与透视同一公式（`camYForVerticalCoverage(base.cov, tanHalfFov)`）。
 */
export const computeFitView = (
  base: Pick<FitBase, 'z' | 'cov'> & Partial<Pick<FitBase, 'baseLayer'>>,
  opts: {
    fitAspect: 'width' | 'height';
    fovDesign: number;
    tanHalfDesign: number;
    aspectD: number;
    vw: number;
    vh: number;
    /** 设计画布宽（`config.width`）；缺省按 `aspectD × 1` 补齐（纯单测旧调用不传） */
    designW?: number;
    /** 设计画布高（`config.height`）；缺省 1 */
    designH?: number;
    /** 缺省 true = 现有 `fitAspect` 行为；false = 关闭自适应（设计画幅/自由取景） */
    fitAdaptive?: boolean;
    /** 关闭自适应时的留边/填充策略，缺省 `'contain'` */
    frameFill?: FrameFillMode;
    /** 关闭自适应时选中的显示矩形（设计画布 px）；缺省/非法 = 最大画幅内的屏幕比例默认取景 */
    frameRect?: FrameRect | null;
    /** 最大画幅矩形（设计画布 px，可为负 y）；缺省由 `base.baseLayer` 覆盖 ∪ 设计画布推算 */
    frameBounds?: FrameRect;
    /** 自适应模式的相机 x / 设计画布中心 x（`config.cameraX`），缺省 0 */
    cameraX?: number;
    /** 投影模型；缺省 `'perspective'`（逐位保持旧行为）；`'orthographic'` 见函数头注释 */
    projection?: ProjectionMode;
  }
): FitViewMetrics => {
  const { fitAspect, fovDesign, tanHalfDesign, aspectD, vw, vh } = opts;
  const projection: ProjectionMode =
    opts.projection === 'orthographic' ? 'orthographic' : 'perspective';
  const a = vw / vh;
  const designH =
    typeof opts.designH === 'number' &&
    isFinite(opts.designH) &&
    opts.designH > 0
      ? opts.designH
      : 1;
  const designW =
    typeof opts.designW === 'number' &&
    isFinite(opts.designW) &&
    opts.designW > 0
      ? opts.designW
      : aspectD * designH;
  const freeFrame = opts.fitAdaptive === false;
  const frameFill: FrameFillMode =
    opts.frameFill === 'cover' ? 'cover' : 'contain';
  const designCenterX =
    typeof opts.cameraX === 'number' && isFinite(opts.cameraX)
      ? opts.cameraX
      : 0;
  const baseDepth = Math.abs(base.z);
  const designHalfH = baseDepth * tanHalfDesign;
  /** 设计画布垂直中心 = prefab 根节点 / 画布中心（world y=0） */
  const designCamY = 0;
  /** 设计画布 1 像素 = 基准深度平面上的世界单位数（x/y 同一套均匀缩放） */
  const pxWorld = designH > 0 ? (2 * designHalfH) / designH : 1;
  /**
   * 最大画幅 = 最底层 texture 的完整覆盖（S9 为 1700×1558，y 从 −630 起）；
   * 自由取景在它里面选，不再被设计画幅 `[0,W]×[0,H]` 截断。
   */
  const frameBounds =
    opts.frameBounds ??
    frameBoundsOfBaseLayer(
      base.baseLayer,
      designW,
      designH,
      fovDesign,
      designCenterX
    );

  let fov: number;
  let tanHalfFov: number;
  let halfH: number;
  let camY: number;
  let camX: number;
  let viewRect: FrameRect;
  let displayRect: FrameRect;
  let viewOffset: ViewOffsetRect | null = null;

  if (!freeFrame) {
    /**
     * ── 自适应：透视 / 正交共用同一套取景相机（camX / camY / fov / halfH）──
     * 水平锁定（`'width'`）：tan(fov/2) = tan(fov_d/2) · aspect_d / aspect_w
     * 画幅高锁定（`'height'`）：tan(fov/2) 恒定 = tan(fov_d/2)
     *
     * ★ 正交（2026-12-27 锚点修正）：`halfH = baseDepth·tanHalfFov` 就是正交常数半高
     *   （= 可见设计高/2 × s(base.z)），camY 覆盖与透视同一公式；正交相机与透视相机
     *   位置/垂直平移完全相同，层用锚点补偿 `cam+(p-cam)k` 后逐点 NDC 与透视等价。
     */
    fov =
      fitAspect === 'height'
        ? fovDesign
        : (2 * Math.atan((tanHalfDesign * aspectD) / a) * 180) / Math.PI;
    tanHalfFov = Math.tan((fov * Math.PI) / 360);
    halfH = baseDepth * tanHalfFov;
    camY = camYForVerticalCoverage(base.cov, tanHalfFov);
    camX = designCenterX;
    displayRect = fullFrameRect(designW, designH);
    // 由相机反推可见范围（与相机渲染严格同解）
    if (pxWorld > 0 && isFinite(pxWorld)) {
      const viewW = (2 * halfH * a) / pxWorld;
      const viewH = (2 * halfH) / pxWorld;
      const centerX = designW / 2 + (camX - designCenterX) / pxWorld;
      const centerY = designH / 2 - (camY - designCamY) / pxWorld;
      viewRect = {
        x: centerX - viewW / 2,
        y: centerY - viewH / 2,
        w: viewW,
        h: viewH,
      };
    } else {
      viewRect = fullFrameRect(designW, designH);
    }
  } else {
    // ── 关闭自适应：在最大画幅内按屏幕比例锁定矩形（只平移/缩放） ──
    // `resolveFrameRectForViewport`：raw 为空 ⇒ 以设计画布宽度为基准、按屏幕比例
    // 计算默认矩形（超出最大画幅才等比缩小），锚在设计画布中心并夹回最大画幅内；
    // 已有矩形比例不同 ⇒ 以中心/宽度为准锁定比例。
    displayRect = resolveFrameRectForViewport(
      opts.frameRect,
      frameBounds,
      a,
      designW / 2,
      designH / 2,
      designW,
      designH
    );
    viewRect = effectiveViewRectOf(displayRect, frameFill, a);
    /**
     * ★★ 固定"最大画幅参考相机" + 离轴裁剪（2026-12-20）。
     *
     * 旧实现按 `displayRect` 反求 `camX/camY/fov`，等于移动透视相机；不同 z 的层
     * （S9 角色 z=-1000 vs 底图 z=-1520）在相机平移时产生视差、与 2D 缩略图预览
     * 对不上，且高倍率下按 `1/displayRect.w` 放大。改为相机恒拍满 `frameBounds`，
     * 选中矩形只是参考投影上的裁剪窗口（`setViewOffset`）：
     * 任意深度的图层都只是同一张最大画幅图的 2D 裁剪，缩略图对齐无误差。
     */
    const refCenterX = frameBounds.x + frameBounds.w / 2;
    const refCenterY = frameBounds.y + frameBounds.h / 2;
    camX = designCenterX + (refCenterX - designW / 2) * pxWorld;
    camY = designCamY + (designH / 2 - refCenterY) * pxWorld;
    if (projection === 'orthographic') {
      // 参考相机竖直覆盖 frameBounds.h 设计 px ⇒ 世界高 = frameBounds.h × s（常数）
      halfH = (frameBounds.h * pxWorld) / 2;
      tanHalfFov = baseDepth > 0 ? halfH / baseDepth : tanHalfDesign;
      fov = (2 * Math.atan(tanHalfFov) * 180) / Math.PI;
    } else {
      tanHalfFov = tanHalfDesign * (frameBounds.h / designH);
      fov = (2 * Math.atan(tanHalfFov) * 180) / Math.PI;
      halfH = baseDepth * tanHalfFov;
    }
    viewOffset = {
      fullWidth: frameBounds.w,
      fullHeight: frameBounds.h,
      offsetX: displayRect.x - frameBounds.x,
      offsetY: displayRect.y - frameBounds.y,
      width: displayRect.w,
      height: displayRect.h,
    };
  }

  return {
    a,
    fov,
    tanHalfFov,
    halfH,
    camY,
    camX,
    halfHD: baseDepth * tanHalfDesign,
    viewOffset,
    viewRect,
    displayRect,
    frameBounds,
    contentRect: projectFrameRectToViewport(displayRect, viewRect),
    freeFrame,
    frameFill,
    projection,
    unitScale: pxWorld,
    baseZ: base.z,
  };
};

/**
 * 当前相机在深度 `z` 平面的可见世界矩形（= `designFrame.visibleRectAtZ` 的纯实现）。
 * 与原始设计画幅（`designFrame.rectAtZ`：设计态 fov + 设计垂直锚点）区分开：
 * 后者不随自由取景/窗口比例变化，前者是"本帧相机真正切到的范围"。
 *
 * ★ 自由取景：相机是固定的最大画幅参考相机，实际可见范围是参考投影上
 *   `viewOffset` 裁剪窗口在 z 平面的世界矩形（不是绕相机中心对称的视锥）。
 *
 * ★ 正交投影（`projection === 'orthographic'`）：z 不改变屏幕尺寸 ⇒ 任意 z 返回
 *   **同一矩形**（用 `view.halfH` 这个常数半高，而不是 `|z|·tanHalfFov`）。渲染层
 *   已按 `k=|baseZ|/|z|` 补偿到基准平面，所以这个常数矩形就是所有层共同的有效
 *   世界坐标平面（粒子 `visibleRectAtZ` 取高 / 露黑 / 设计点投影都消费它）；
 *   `camY` 由 `computeFitView` 按补偿后的有效覆盖计算。
 */
export const computeVisibleRectAtZ = (
  view: Pick<
    FitViewMetrics,
    'camX' | 'camY' | 'tanHalfFov' | 'a' | 'viewOffset'
  > &
    Partial<Pick<FitViewMetrics, 'projection' | 'halfH'>>,
  z: number
): DesignFrameRect => {
  const ortho =
    view.projection === 'orthographic' &&
    typeof view.halfH === 'number' &&
    isFinite(view.halfH);
  const halfH = ortho ? (view.halfH as number) : Math.abs(z) * view.tanHalfFov;
  const vo = view.viewOffset;
  if (
    vo &&
    vo.fullWidth > 1e-9 &&
    vo.fullHeight > 1e-9 &&
    vo.width > 0 &&
    vo.height > 0
  ) {
    const halfWFull = halfH * (vo.fullWidth / vo.fullHeight);
    const ndcL = -1 + (2 * vo.offsetX) / vo.fullWidth;
    const ndcR = -1 + (2 * (vo.offsetX + vo.width)) / vo.fullWidth;
    const ndcT = 1 - (2 * vo.offsetY) / vo.fullHeight;
    const ndcB = 1 - (2 * (vo.offsetY + vo.height)) / vo.fullHeight;
    return {
      left: view.camX + ndcL * halfWFull,
      right: view.camX + ndcR * halfWFull,
      bottom: view.camY + ndcB * halfH,
      top: view.camY + ndcT * halfH,
    };
  }
  const halfW = halfH * view.a;
  return {
    left: view.camX - halfW,
    right: view.camX + halfW,
    bottom: view.camY - halfH,
    top: view.camY + halfH,
  };
};

/**
 * 原始设计画幅在深度 `z` 的世界矩形（`designFrame.rectAtZ` 的纯实现）。
 *
 * - 透视：半高 `|z|·tanHalfDesign`（每层随 z 透视放大/缩小）；
 * - 正交：半高恒 = 基准深度设计半高 `baseDepth·tanHalfDesign`（z 不改变尺寸 ⇒ 任意 z 同矩形）。
 */
export const computeDesignFrameRectAtZ = (
  projection: ProjectionMode,
  z: number,
  baseDepth: number,
  tanHalfDesign: number,
  aspectD: number,
  camX: number
): DesignFrameRect => {
  const halfH =
    projection === 'orthographic'
      ? baseDepth * tanHalfDesign
      : Math.abs(z) * tanHalfDesign;
  const halfW = halfH * aspectD;
  return {
    left: camX - halfW,
    right: camX + halfW,
    bottom: -halfH,
    top: halfH,
  };
};

/**
 * 正交相机的**参考视锥**（世界单位，相对相机中心；`viewOffset` 裁剪前）。
 *
 * 垂直半高 = `v.halfH`（所有 z 共用的常数 `s` 在参考窗口上的半高）；宽高比 =
 * `viewOffset` 的 `fullWidth/fullHeight`（自由取景参考最大画幅），否则 = 视口比例 `a`。
 * `applyCameraFit` 与 `_regress/145` 的 THREE 相机校验共用这一份，不重抄公式。
 */
export type OrthoFrustum = {
  left: number;
  right: number;
  top: number;
  bottom: number;
  aspect: number;
};

export const orthoFrustumOf = (
  v: Pick<FitViewMetrics, 'halfH' | 'a' | 'viewOffset'>
): OrthoFrustum => {
  const vo = v.viewOffset;
  const aspect =
    vo && vo.fullWidth > 1e-9 && vo.fullHeight > 1e-9
      ? vo.fullWidth / vo.fullHeight
      : v.a;
  const halfW = v.halfH * aspect;
  return {
    left: -halfW,
    right: halfW,
    top: v.halfH,
    bottom: -v.halfH,
    aspect,
  };
};

/**
 * 逐边算露黑（纯函数版，`initScene.detectLeak` 与 `_regress/145` 共用），
 * 返回 **CSS px**（0 = 该边铺满）。
 *
 * 屏幕归一化坐标（NDC）：右/上 = `+1`，左/下 = `−1`。某边露黑 ⇔ 覆盖并集没够到目标矩形：
 * 左缺口 `= covL − targetL`、右缺口 `= targetR − covR`、下缺口 `= covB − targetB`、
 * 上缺口 `= targetT − covT`。自适应 / cover 的目标是整屏 `[-1,1]²`；
 * contain 留边的目标是 **contentRect**（`displayRect` 在屏幕上的实际展示区），
 * 这样留边不会被误报成露黑，同时展示区内的真实覆盖不足仍会报出来。
 *
 * ★ 投影：透视下每层按自己的 `|z|·tanHalfFov` 缩放（`span = d * tanHalfFov`）；
 *   正交下所有 z 共用 `view.halfH`（`span = view.halfH`）—— z 不再改变屏幕尺寸。
 *
 * ★★ 正交层补偿（2026-12-27 锚点修正）：渲染层把世界点映射为
 *   `p' = cam + (p − cam)·k`（`k = |baseZ|/|z|`，见 `anchorCompensatePosition`），
 *   尺寸 `×k`。所以解析式覆盖也必须用同一**锚点有效矩形**：
 *   中心 `cam + (L.center − cam)·k`、宽高 `L.w/h·k`；其 NDC 与透视逐点等价
 *   （`span = |z|·tanHalfFov = halfH/k`）。透视下 k ≡ 1 逐位不变。
 */
export const computeLeak = (
  cov: FitBase['cov'],
  view: Pick<
    FitViewMetrics,
    'tanHalfFov' | 'camY' | 'camX' | 'a' | 'viewOffset'
  > &
    Partial<Pick<FitViewMetrics, 'projection' | 'halfH' | 'baseZ'>>,
  vw: number,
  vh: number,
  target: { l: number; r: number; b: number; t: number }
): {
  left: number;
  right: number;
  top: number;
  bottom: number;
  noCover: boolean;
} => {
  let covL = Infinity;
  let covR = -Infinity;
  let covB = Infinity;
  let covT = -Infinity;
  const tanHalfFov = view.tanHalfFov;
  const ortho =
    view.projection === 'orthographic' &&
    typeof view.halfH === 'number' &&
    isFinite(view.halfH) &&
    view.halfH > 0;
  const orthoBaseZ =
    typeof view.baseZ === 'number' && isFinite(view.baseZ) ? view.baseZ : 0;
  const vo = view.viewOffset;
  const camAspect = vo ? vo.fullWidth / vo.fullHeight : view.a;
  const cropL = vo ? -1 + (2 * vo.offsetX) / vo.fullWidth : -1;
  const cropR = vo ? -1 + (2 * (vo.offsetX + vo.width)) / vo.fullWidth : 1;
  const cropT = vo ? 1 - (2 * vo.offsetY) / vo.fullHeight : 1;
  const cropB = vo ? 1 - (2 * (vo.offsetY + vo.height)) / vo.fullHeight : -1;
  const cropW = cropR - cropL;
  const cropH = cropT - cropB;
  if (ortho || tanHalfFov > 0) {
    for (let i = 0; i < cov.length; i++) {
      const L = cov[i];
      const d = Math.abs(L.z);
      if (d <= 0) {
        continue;
      }
      let lx = L.x;
      let ly = L.y;
      let lw = L.w;
      let lh = L.h;
      if (ortho) {
        const k = orthoLayerCompensation(L.z, orthoBaseZ, 'orthographic');
        if (k !== 1) {
          const p = anchorCompensatePosition(L.x, L.y, view.camX, view.camY, k);
          lx = p.x;
          ly = p.y;
          lw = L.w * k;
          lh = L.h * k;
        }
      }
      const span = ortho ? (view.halfH as number) : d * tanHalfFov;
      const kx = 1 / (span * camAspect);
      const ky = 1 / span;
      let l = (lx - lw / 2 - view.camX) * kx;
      let r = (lx + lw / 2 - view.camX) * kx;
      let b = (ly - lh / 2 - view.camY) * ky;
      let t = (ly + lh / 2 - view.camY) * ky;
      if (vo && cropW > 1e-9 && cropH > 1e-9) {
        // 参考相机 NDC → 离轴裁剪后的输出 NDC（crop 映射到 [-1,1]）
        l = ((l - cropL) / cropW) * 2 - 1;
        r = ((r - cropL) / cropW) * 2 - 1;
        b = ((b - cropB) / cropH) * 2 - 1;
        t = ((t - cropB) / cropH) * 2 - 1;
      }
      if (l < covL) {
        covL = l;
      }
      if (r > covR) {
        covR = r;
      }
      if (b < covB) {
        covB = b;
      }
      if (t > covT) {
        covT = t;
      }
    }
  }
  /** 归一化缺口 → 像素：一个归一化单位 = 半屏 */
  const toPx = (gap: number, side: number) => (gap > 0 ? (gap * side) / 2 : 0);
  return {
    noCover: cov.length === 0,
    // ★ 左边/下边的缺口是 `cov − target`（写反成 `target − cov` 会把"覆盖超出屏幕"
    //   误判成"没铺到" —— 2026-10-10 踩过，dev config @1.20 因此假报"左 129px"）
    left: isFinite(covL) ? toPx(covL - target.l, vw) : 0,
    right: isFinite(covR) ? toPx(target.r - covR, vw) : 0,
    bottom: isFinite(covB) ? toPx(covB - target.b, vh) : 0,
    top: isFinite(covT) ? toPx(target.t - covT, vh) : 0,
  };
};

/**
 * `dpr: "auto"` 的夹取区间。
 *
 * - 下限 1：低于 1 会让缓冲**小于** CSS 视口，比不补偿还糊；
 * - 上限 2：再高就是缓冲像素 ×4 起步，桌面壁纸常驻不值得。
 */
const DPR_MIN = 1;
const DPR_MAX = 2;

/**
 * 判定"这一边真露黑了"的阈值（CSS px）。
 *
 * ★ 为什么不取 0：authored 得刚刚好的工程（fov 由铺满层宽度反推）算下来缺口常在
 *   **亚像素级**（S9 那套是 0.015 px，等价于 0.05 世界单位）—— 取 0 会把"其实铺满了"
 *   判成故障，等于换了个理由误报。0.5 px 既不会漏掉肉眼可见的黑边，也不会被浮点噪声触发。
 */
const LEAK_EPS = 0.5;

/**
 * 把 config 的 `dpr` 解析成实际渲染倍率。
 *
 * - 数字 ⇒ 原样（缺省 1，保持既有行为）
 * - `'auto'` ⇒ 跟随屏幕 DPI：`window.devicePixelRatio` 夹到 `[DPR_MIN, DPR_MAX]`
 *
 * ★ 补的是哪一层：WE 的网页壁纸走 CEF，**遵循 Windows 显示缩放** —— 缩放 S 时页面拿到的
 *   CSS 视口 = 物理宽 / S，而 `devicePixelRatio` = S。写死 1.0 ⇒ 缓冲只有物理像素的 1/S，
 *   CEF 合成时整幅画面（含 DOM 文字、角色边缘、粒子轮廓）会被再插值放大一次。
 * ⚠️ 救不了背景位图的信息量（与 dpr 无关的硬放大）—— 见 09 文档 `14_清晰度诊断_2K屏糊.md` §3 / §5。
 */
const resolveDpr = (raw: Configs['dpr']): number => {
  if (raw === 'auto') {
    const v = window.devicePixelRatio || 1;
    return v < DPR_MIN ? DPR_MIN : v > DPR_MAX ? DPR_MAX : v;
  }
  return typeof raw === 'number' && raw > 0 ? raw : 1;
};

/**
 * 把 `computeFitView` 的结果应用到相机（透视 / 正交）。
 *
 * - 透视 · 自适应：相机位置/fov/aspect 照旧（清掉任何遗留离轴裁剪）；
 * - 透视 · 自由取景：相机固定为最大画幅参考相机，`viewOffset` 用 `setViewOffset` 做离轴裁剪；
 *   此时 `setViewOffset` 会把相机 `aspect` 设为参考图宽高比，最终投影宽高比由裁剪窗口
 *   `width/height`（= 当前视口比例）决定。
 * - 正交（两种取景）：相机位置 `(camX, camY, 0)`，参考视锥 `orthoFrustumOf(v)`（垂直半高
 *   = 常数 `v.halfH`，所有 z 共用）；自由取景同样用 `setViewOffset` 裁 `displayRect`
 *   （OrthographicCamera 的 `view` 语义与透视一致，见 three r149 `updateProjectionMatrix`）。
 *   正交相机不使用 `v.fov` 写相机参数（`fov` 仅记录在指标里；配置的 `fov` 已在
 *   `computeFitView` 里作为常数 `s` 的标定来源参与计算）。
 */
export const applyCameraFit = (
  cam: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  v: Pick<
    FitViewMetrics,
    'fov' | 'camX' | 'camY' | 'a' | 'viewOffset' | 'halfH' | 'projection'
  >
): void => {
  const vo = v.viewOffset;
  cam.position.x = v.camX;
  cam.position.y = v.camY;
  if ((cam as THREE.OrthographicCamera).isOrthographicCamera === true) {
    const ortho = cam as THREE.OrthographicCamera;
    const frustum = orthoFrustumOf(v);
    ortho.left = frustum.left;
    ortho.right = frustum.right;
    ortho.top = frustum.top;
    ortho.bottom = frustum.bottom;
    ortho.zoom = 1;
    if (vo && vo.fullWidth > 1e-9 && vo.fullHeight > 1e-9) {
      ortho.setViewOffset(
        vo.fullWidth,
        vo.fullHeight,
        vo.offsetX,
        vo.offsetY,
        vo.width,
        vo.height
      );
    } else {
      ortho.clearViewOffset();
    }
    ortho.updateProjectionMatrix();
    return;
  }
  const persp = cam as THREE.PerspectiveCamera;
  persp.fov = v.fov;
  if (vo && vo.fullWidth > 1e-9 && vo.fullHeight > 1e-9) {
    persp.setViewOffset(
      vo.fullWidth,
      vo.fullHeight,
      vo.offsetX,
      vo.offsetY,
      vo.width,
      vo.height
    );
  } else {
    persp.aspect = v.a;
    persp.clearViewOffset();
  }
  persp.updateProjectionMatrix();
};

export const initScene = (configs: Configs) => {
  const width = configs.width ?? 2048;
  const height = configs.height ?? 2048;
  /** 重新装配场景时丢掉上一轮层的锚点监听（旧实例可能已 dispose/被替换） */
  layerAnchorListeners.clear();

  //#region 全屏适配（水平锁定 + 垂直自由）
  const fit = (() => {
    /** 设计基准（不再等于渲染尺寸，只用于算 aspect_d 与作为 fov 的分母） */
    const w0 = width;
    const h0 = height;
    const fovDesign = configs.fov ?? 75;
    /** 投影模型（`config.projection`；缺省 `'perspective'` 逐位不变） */
    const projection: ProjectionMode = resolveProjection(configs);

    /**
     * 底层锚定事实（`cov` 覆盖清单 / 最底层 texture 的 `z`）。
     * 抽取到 `computeFitBase`（纯函数，可单测）；**无 texture 层时 z 回退到设计深度**
     * 而不是停在 `Infinity`（见该函数顶部说明）。
     * ⚠️ `spine` / `particle` / `video` 都不参与 z 选取（base 仍只从 texture 里挑）。
     */
    const base = computeFitBase(configs.meshes, height, fovDesign);
    const baseDepth = Math.abs(base.z);
    /** 正交基准层 z（各 animator 的 `layerCompensation(z)` 锚点；透视 ⇒ null） */
    orthoBaseZ = projection === 'orthographic' ? base.z : null;

    /**
     * 对齐基准（见 `config.type.ts` 的 `fitAspect`）。
     *
     * ★ 缺省 **`'width'`**（2026-10-21 用户拍板；与"任何屏幕上都完整看到设计画幅"
     *   一致）。此前（2026-10-08 拍板）缺省是 `'height'`，翻转的理由是：
     *   绝大多桌面的比例（16:9 / 16:10 / 21:9）都比设计画幅 1700×750（2.2667）**窄**，
     *   按高对齐在这些比例上会**裁掉左右两侧** —— 而"左右内容被裁"是本工程最常
     *   被追问的一类观感问题；按宽对齐只损失一点尺寸（16:9 下约为按高的 78%）。
     *   ⚠️ 老工程若在 `config.json` 里显式写了 `"fitAspect": "height"`，原样生效，
     *      缺省翻转不会让它们悄悄变样。
     *
     *   · `'height'` ⇒ 可见高恒 = 设计态可见高；**fov 恒定 = `fovDesign`**
     *                  （等价于把「设计比例下的取景」原样搬到任何比例上，横向多露/少露）
     *   · `'width'`  ⇒ 可见宽恒 = 底层铺满层 world 宽；fov 随视口比例反比变
     *                  （`tan(fov_r/2) = tan(fov_d/2)·aspect_d/aspect_w`）
     *
     * ★ 为什么 `'height'` 时 fov 就是 `fovDesign`：
     *   设计态下 `aspect_w = aspect_d`，`tan(fov_r/2) = tan(fov_d/2)`，
     *   而“可见高”只由 `tan(fov/2)` 与该平面的 |z| 决定 ⇒ 想让它恒定，
     *   只需让 `tan(fov/2)` 恒定；把分母那个 `aspect_d/aspect_w` 去掉即是。
     *
     * ⚠️ 判据写成"只认 `'height'`"而不是"只认 `'width'`" ⇒ 缺字段 / 写了别的无效值
     *   时都回落到缺省的宽对齐，与 `settingsStore.readView` 的解析口径**完全一致**
     *   （两处必须同向，否则会出现"面板显示按宽、实际按高渲染"的假象）。
     */
    const fitAspect: 'width' | 'height' = resolveFitAspect(configs);
    /** 设计态的半高正切（= tan(fovDesign/2)），`'height'` 基准下就是实际值 */
    const tanHalfDesign = Math.tan((fovDesign * Math.PI) / 360);

    /**
     * ★★ 判据 = **真实覆盖检测**（2026-10-10 起，取代原闸门 `[minAspect, maxAspect]`）
     *
     * 旧做法：拿视口比例去比一对**配置里的数字**，越界就 letterbox + 红条。两个毛病：
     *
     * 1. 那对数字与"会不会露黑"没有必然关系 —— 决定露黑的是**可见范围**与**图层覆盖**的
     *    屏幕关系，它随 `fov`、`|base.z|`、`cameraX/camY`、以及**每层各自的 `z`** 一起变
     *    （实测：同一个 `maxAspect: 2.4` 在 S9 上"偏紧"、在单层 dev config 上"偏松 0.035"）。
     * 2. 数字与实际不符时是**静默露黑**：不报错、不留痕，画面边缘黑掉，几乎没有线索。
     *
     * 现做法：把**本帧的可见范围**与**每层覆盖**都投影到屏幕归一化坐标，逐边相减 ——
     * 哪一边真露黑、露多少 CSS px，就报哪一边。**完全不看长宽比**；
     * `config.minAspect` / `config.maxAspect` 因此**不再生效**（字段保留只为兼容旧工程，
     * 见 `config.type.ts`；带了这两个字段会打一条 console.warn）。
     *
     * ★ 同时**不再钳制、不再 letterbox**：画布恒等于视口。露黑就是露黑，如实呈现 + 明说，
     *   而不是把画布缩到某个比例再留边（那只会把"为什么黑"藏起来）。
     *
     * ## 为什么必须"投影到屏幕"而不是直接比世界坐标
     *
     * 相机是透视的，不同 `z` 的层要用**自己那一层**的换算系数：同一个世界宽度 `w` 放在更深的
     * `|z|` 上，屏幕覆盖反而**更小** ⇒ x 除以 `|z|·tan(fov/2)·aspect`、y 除以 `|z|·tan(fov/2)`。
     */
    /** 相机水平位置（原始设计画布中心；也是自适应模式的相机位置） */
    const designCamX = configs.cameraX ?? 0;
    /** 设计视口比例（`'width'` 基准的水平锁定要用它） */
    const aspectD = w0 / h0;
    /** 关闭自适应（自由取景）开关与留边/填充策略（缺省 = 现有自适应行为） */
    const fitAdaptive = configs.fitAdaptive !== false;
    const frameFillCfg: FrameFillMode =
      configs.frameFill === 'cover' ? 'cover' : 'contain';

    /** 逐边算露黑（纯实现见顶层 `computeLeak`；这里只绑定本场景的 `base.cov`） */
    const detectLeak = (
      vw: number,
      vh: number,
      view: Pick<
        FitViewMetrics,
        | 'tanHalfFov'
        | 'camY'
        | 'camX'
        | 'a'
        | 'viewOffset'
        | 'halfH'
        | 'projection'
        | 'baseZ'
      >,
      target: { l: number; r: number; b: number; t: number }
    ) => computeLeak(base.cov, view, vw, vh, target);

    /** 旧闸门字段已废弃 —— 留一条日志，免得有人改了 config 却怎么都不生效 */
    if (configs.minAspect !== undefined || configs.maxAspect !== undefined) {
      console.warn(
        '[fit] config 的 minAspect / maxAspect 自 2026-10-10 起不再生效（已改为按真实覆盖检测露黑），本次已忽略。'
      );
    }

    /** Spine/粒子-only 场景没有 texture/video 覆盖层，但并非空屏（如 Akaset_S4） */
    const hasNonCoverDrawable = (configs.meshes || []).some(
      (m) => m && (m.type === 'spine' || m.type === 'particle')
    );
    let warnedNonCoverDrawable = false;

    const calc = (): FitResult => {
      let vw = window.innerWidth || w0;
      let vh = window.innerHeight || h0;
      // 视口可能读到 0/1（DevTools 拖动中间态、未布局完成），退回设计基准
      vw = vw > 1 ? vw : w0;
      vh = vh > 1 ? vh : h0;

      /**
       * 取景几何由纯函数 `computeFitView` 统一计算（与 `_regress/113` 共用，
       * 回归不再自己重抄 fov / halfH / camY 公式）。
       */
      const view = computeFitView(base, {
        fitAspect,
        fovDesign,
        tanHalfDesign,
        aspectD,
        vw,
        vh,
        designW: w0,
        designH: h0,
        fitAdaptive,
        frameFill: frameFillCfg,
        frameRect: configs.frameRect ?? null,
        cameraX: designCamX,
        projection,
      });

      /**
       * `contain` 留边：`displayRect` 落在视口中央子矩形 `contentRect` 内，
       * 外侧是不透明边条而非「露黑」⇒ 露黑检测的目标收缩到 `contentRect`。
       * `cover` 时 `contentRect` 超出 `[0,1]`（视口就是被裁切后的展示区），
       * 仍按整屏 `[-1,1]²` 判定。
       */
      const clampUnit = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n);
      let leakTarget = { l: -1, r: 1, b: -1, t: 1 };
      let letterbox: FitResult['letterbox'] = null;
      if (view.freeFrame && view.frameFill === 'contain') {
        const cr = view.contentRect;
        const u0 = clampUnit(cr.u0);
        const u1 = clampUnit(cr.u1);
        const v0 = clampUnit(cr.v0);
        const v1 = clampUnit(cr.v1);
        leakTarget = {
          l: u0 * 2 - 1,
          r: u1 * 2 - 1,
          b: 1 - v1 * 2,
          t: 1 - v0 * 2,
        };
        if (u1 - u0 < 1 - 1e-6 || v1 - v0 < 1 - 1e-6) {
          letterbox = { u0, v0, u1, v1 };
        }
      }
      const leak = detectLeak(vw, vh, view, leakTarget);
      if (leak.noCover && hasNonCoverDrawable && !warnedNonCoverDrawable) {
        warnedNonCoverDrawable = true;
        console.warn(
          '[fit] 场景没有 texture/video 覆盖层，但包含 spine/particle 图层；' +
            '无法做像素级露黑检测，已跳过「无覆盖层」红条（仅提示一次）。'
        );
      }

      return {
        dpr: resolveDpr(configs.dpr),
        // 画布恒等于视口：不钳制、不 letterbox（见上面「真实覆盖检测」的注释）
        w: vw,
        h: vh,
        aspect: view.a,
        fov: view.fov,
        tanHalfFov: view.tanHalfFov,
        camY: view.camY,
        camX: view.camX,
        halfH: view.halfH,
        halfHD: view.halfHD,
        a: view.a,
        rw: vw,
        rh: vh,
        viewRect: view.viewRect,
        displayRect: view.displayRect,
        frameBounds: view.frameBounds,
        viewOffset: view.viewOffset,
        contentRect: view.contentRect,
        freeFrame: view.freeFrame,
        frameFill: view.frameFill,
        projection: view.projection,
        unitScale: view.unitScale,
        letterbox,
        leak,
        bad:
          // Spine/particle-only scenes (e.g. Akaset_S4: background is two
          // full-screen spine skeletons) have no texture/video coverage rects,
          // but they are still drawable — noCover is only a real "blank
          // screen" error when the scene has no other drawable meshes.
          (leak.noCover && !hasNonCoverDrawable) ||
          leak.left > LEAK_EPS ||
          leak.right > LEAK_EPS ||
          leak.top > LEAK_EPS ||
          leak.bottom > LEAK_EPS,
        noTextureBase: !base.hasTextureBase,
      };
    };

    /** 无 texture 底色层的提示只打一次（resize 时 `warn` 会被重复调用） */
    let warnedNoTextureBase = false;

    /**
     * 真露黑时：控制台报错 + 页面左上红条。
     *
     * ★ 与旧版的区别：不再有"已按边界 letterbox 居中"那一句 —— 画布就是视口，
     *   黑边留在原地，红条只负责讲清**哪几边、多少像素、为什么、怎么改**。
     *
     * ★ 2026-12-17（P1-7）：无 `texture` 底色层（`v.noTextureBase`）时相机深度已用
     *   设计深度兜底（不再是 Infinity/NaN），这里**单独点明**这一档：
     *   - 没有露黑（例如只有铺满的 video 层）⇒ 不亮红条，但 console.warn 一次说明用的是兜底；
     *   - 露黑 / 无覆盖层 ⇒ 红条「原因」里追加底图锚定说明，控制台日志带独立标记，
     *     不再把「无 texture 层」混进泛泛的「露黑 / 无覆盖层」里。
     */
    const warn = (v: FitResult) => {
      let el = document.getElementById('__fitErr');
      if (!v.bad) {
        if (v.noTextureBase && !warnedNoTextureBase) {
          warnedNoTextureBase = true;
          console.warn(
            '[fit] 没有任何可用的 texture 贴图层 ⇒ 相机深度/垂直锚点回退到设计深度（保持有限，不再 y=Infinity/整屏 NaN）。' +
              'video 层只参与露黑检测，不参与底图锚定。'
          );
        }
        if (el && el.parentNode) {
          el.parentNode.removeChild(el);
        }
        return;
      }
      if (!el) {
        el = document.createElement('div');
        el.id = '__fitErr';
        el.style.cssText = [
          'position:fixed',
          'left:0',
          'top:0',
          'z-index:99999',
          'background:#c62828',
          'color:#fff',
          'font:13px/1.7 Consolas,monospace',
          'padding:10px 14px',
          'white-space:pre',
          'max-width:100vw',
        ].join(';');
        document.body.appendChild(el);
      }
      /** 只列真的露了的那几边（阈值同 `bad`） */
      const side = (n: number, name: string) =>
        n > LEAK_EPS ? [name + ' ' + Math.round(n) + 'px'] : [];
      const sides = ([] as string[]).concat(
        side(v.leak.left, '左'),
        side(v.leak.right, '右'),
        side(v.leak.top, '上'),
        side(v.leak.bottom, '下')
      );
      /**
       * 露在哪一边，是基准决定的：`'height'` 可见高恒定 ⇒ 窗口越宽越容易左右露；
       * `'width'` 可见宽恒定 ⇒ 窗口越高越容易上下露。出口按这个给，别让用户瞎试。
       */
      const reason = v.leak.noCover
        ? '素材里没有任何带尺寸的贴图层 / 视频层 —— 整屏都会是底色。'
        : v.freeFrame
        ? '自由取景选中的画布矩形内，图层覆盖不足（留边策略下只检查选中展示区，边条不算露黑）。'
        : '图层覆盖不到本帧的可见范围（' +
          (fitAspect === 'height'
            ? '按高：可见高恒定，可见宽随视口比例变宽'
            : '按宽：可见宽恒定，可见高随视口比例变高') +
          '）。';
      /**
       * 无 texture 底色层是独立的一档：它解释的是「为什么相机深度用了兜底」，
       * 不是露黑的几何原因，所以单列一行而不是混进 `reason`。
       */
      const baseNote = v.noTextureBase
        ? '\n底图锚定：没有任何可用的 texture 贴图层（video 层不参与底图锚定）⇒ 相机深度/垂直锚点已回退到设计深度（避免 y=Infinity / 整屏 NaN）。'
        : '';
      /**
       * 正交模式：fov 不产生视角效果，但仍是常数 `s` 的标定来源（改 fov 会经 s
       * 改变映射），不能写成「改它不改变取景」；透视提示保持原文。
       */
      const fovHint =
        v.projection === 'orthographic'
          ? '② 正交模式：fov 不产生视角效果（无近大远小），仅作为配置坐标的标定来源；'
          : '② 调小 config.json 的 fov（可见范围整体变小）；';
      el.textContent =
        '[露黑] 视口 ' +
        v.rw +
        'x' +
        v.rh +
        '  aspect=' +
        v.a.toFixed(4) +
        '\n露黑边：' +
        (sides.length ? sides.join(' / ') : '（未落到某一边，见控制台）') +
        '\n原因：' +
        reason +
        baseNote +
        '\n怎么改：① 调窗口比例（露在左右就把窗口调窄、露在上下就调矮）；' +
        fovHint +
        '③ 换对齐基准（按高 ⇄ 按宽，两者锁的方向相反）。' +
        '\n根治：给素材补一层更宽/更高的背景，或把它摆到能盖住的位置。' +
        '\n（判据是"真的露没露"，config 的 minAspect / maxAspect 已不再生效。）';
      console.error(
        '[fit] 露黑 viewport ' +
          v.rw +
          'x' +
          v.rh +
          ' aspect=' +
          v.a.toFixed(4) +
          ' leak(px) L' +
          Math.round(v.leak.left) +
          ' R' +
          Math.round(v.leak.right) +
          ' T' +
          Math.round(v.leak.top) +
          ' B' +
          Math.round(v.leak.bottom) +
          (v.leak.noCover ? ' [无覆盖层]' : '') +
          (v.noTextureBase ? ' [无 texture 底色层/相机设计深度兜底]' : '')
      );
    };

    /**
     * 设计画幅（原游戏可见范围）在深度 z 处的世界矩形：fov 固定为设计态
     * （`tanHalfDesign`）、垂直中心固定在画布中心 world y=0（游戏 CanvasScaler
     * 按高匹配 1334×750 的口径），不随当前视口比例变化。
     * 与 `calc()` 使用同一组 `base` / `aspectD` / `camX`，避免第二份取景数学。
     *
     * ★ 正交投影：z 不改变屏幕尺寸 ⇒ 任意 z 返回同一矩形（半高 = 基准深度设计半高
     *   `baseDepth·tanHalfDesign`），供粒子 `clipToDesignFrame` / `fadeBelowDesignFrame`
     *   在世界坐标里拿到不随 z 变的画幅边界。
     */
    const designFrameRectAtZ = (z: number): DesignFrameRect =>
      computeDesignFrameRectAtZ(
        projection,
        z,
        baseDepth,
        tanHalfDesign,
        aspectD,
        designCamX
      );

    /**
     * 当前相机在实际 z 平面的可见范围（与原始设计画幅区分；`calc()` 是唯一真相）。
     * 每次调用取 `calc()`，因此 resize 后立即反映新的窗口比例/fov（不缓存旧帧）。
     */
    const visibleRectAtZ = (z: number): DesignFrameRect =>
      computeVisibleRectAtZ(calc(), z);

    return { calc, warn, designFrameRectAtZ, visibleRectAtZ };
  })();

  designFrame.rectAtZ = fit.designFrameRectAtZ;
  designFrame.visibleRectAtZ = fit.visibleRectAtZ;

  const fit0 = fit.calc();
  //#endregion

  // 投影桥状态（粒子运行时 #5 读取；与本场景同一份 `fit0` 结果）
  projectionMode = fit0.projection;
  orthoUnitScale = fit0.projection === 'orthographic' ? fit0.unitScale : null;

  //#region BASIC SETUP
  // Create an empty scene
  scene = new THREE.Scene();

  // ★ FOV / aspect / 相机偏移全部由上面的适配模块给出，缺省值保持模板原行为。
  // 正交模式：`THREE.OrthographicCamera` + 常数 s（参考视锥 = `orthoFrustumOf(fit0)`），
  // 近远裁剪面与透视相同（1, 5000），z 只决定绘制顺序 / 深度测试。
  if (fit0.projection === 'orthographic') {
    const frustum = orthoFrustumOf(fit0);
    camera = new THREE.OrthographicCamera(
      frustum.left,
      frustum.right,
      frustum.top,
      frustum.bottom,
      1,
      5000
    );
  } else {
    camera = new THREE.PerspectiveCamera(fit0.fov, fit0.a, 1, 5000);
  }
  applyCameraFit(camera, fit0);
  camera.position.z = 0;
  // Create a renderer with Antialiasing
  //
  // ★★ `antialias` 改为可配置，缺省 **false**（2026-10-19，性能实测后翻的默认值）。
  //
  // 为什么翻：MSAA 让**每个片元按 4× 采样**跑，而这套画面是「12 层全屏半透明叠加」
  //   （见 config.json 的 meshes），填充率本来就高。锁 30fps 后实测
  //   主线程每帧成本 3.38ms → 2.64ms（**−22%**），且 3 次重复区间完全分离。
  //
  // 为什么"可配置"而不是直接删掉：MSAA 对**角色轮廓**确实有效。
  //   画质优先的工程可以写 `antialias: true`换回来。
  //
  // ⚠️ 想省更多请优先降 `dpr`（实测收益 −71%~−97%，见 docs/archive/2026-10/REPORT_WE_CPU占用归因）：
  //   MSAA 与 dpr 是**相乘**关系（都在放大填充率），关掉一个另一个还在。
  renderer = new THREE.WebGLRenderer({
    antialias: configs.antialias ?? false,
  });
  // Configure renderer clear color
  renderer.setClearColor('#000000');
  // 渲染缓冲 = 内容视口 × dpr（`"auto"` 时跟随屏幕 DPI，
  // 见 09 文档 `14_清晰度诊断_2K屏糊.md` §3）
  renderer.setPixelRatio(fit0.dpr);
  // Configure renderer size
  renderer.setSize(fit0.w, fit0.h);
  // 首次越界检查（放在 setSize 之后：warn 可能往 body 里插红条）
  fit.warn(fit0);
  // Append Renderer to DOM
  const canvasElement = renderer.domElement;
  document.body.appendChild(canvasElement);
  //#endregion

  //#region 自由取景留边（contain 策略的显式边条）
  /**
   * `contain` 时 `displayRect` 等比完整显示、居中落在视口子矩形里；外侧由这里盖
   * **不透明边条**（`#000`），它由 `FitResult.letterbox` 精确给出，属于明确留边
   * 而不是意外露黑。自适应 / `cover` 时整块隐藏；`letterbox === null` 也隐藏。
   * 样式与 `#__fitErr` 同口径：fixed + 高 z-index；`pointer-events:none` 不吃点击。
   */
  type FitBars = {
    wrap: HTMLDivElement;
    top: HTMLDivElement;
    bottom: HTMLDivElement;
    left: HTMLDivElement;
    right: HTMLDivElement;
  };
  let fitBars: FitBars | null = null;
  const ensureFitBars = (): FitBars => {
    if (fitBars) {
      return fitBars;
    }
    /** 重复初始化（测试/热重载）时先清掉旧的边条容器，避免重复 id/叠层 */
    const stale =
      typeof document.getElementById === 'function'
        ? document.getElementById('__fitBars')
        : null;
    if (stale && stale.parentElement) {
      stale.parentElement.removeChild(stale);
    }
    const wrap = document.createElement('div');
    wrap.id = '__fitBars';
    wrap.style.cssText = [
      'position:fixed',
      'left:0',
      'top:0',
      'right:0',
      'bottom:0',
      'z-index:1',
      'display:none',
      'pointer-events:none',
    ].join(';');
    const make = (id: string): HTMLDivElement => {
      const b = document.createElement('div');
      b.id = id;
      b.style.cssText =
        'position:absolute;background:#000000;pointer-events:none';
      wrap.appendChild(b);
      return b;
    };
    fitBars = {
      wrap,
      top: make('__fitBarTop'),
      bottom: make('__fitBarBottom'),
      left: make('__fitBarLeft'),
      right: make('__fitBarRight'),
    };
    document.body.appendChild(wrap);
    return fitBars;
  };
  const syncLetterbox = (v: FitResult) => {
    if (typeof document === 'undefined' || !document.body) {
      return;
    }
    if (!v.letterbox) {
      if (fitBars) {
        fitBars.wrap.style.display = 'none';
      }
      return;
    }
    const b = ensureFitBars();
    const lb = v.letterbox;
    const pct = (n: number): string => (Math.max(0, n) * 100).toFixed(4) + '%';
    b.wrap.style.display = 'block';
    b.top.style.left = '0';
    b.top.style.top = '0';
    b.top.style.right = '0';
    b.top.style.width = '';
    b.top.style.height = pct(lb.v0);
    b.bottom.style.left = '0';
    b.bottom.style.bottom = '0';
    b.bottom.style.right = '0';
    b.bottom.style.width = '';
    b.bottom.style.height = pct(1 - lb.v1);
    b.left.style.left = '0';
    b.left.style.top = pct(lb.v0);
    b.left.style.height = pct(lb.v1 - lb.v0);
    b.left.style.width = pct(lb.u0);
    b.right.style.right = '0';
    b.right.style.top = pct(lb.v0);
    b.right.style.height = pct(lb.v1 - lb.v0);
    b.right.style.width = pct(1 - lb.u1);
  };
  syncLetterbox(fit0);
  //#endregion

  //#region event register
  window.addEventListener('resize', onWindowResize, false);
  /**
   * 挂起的窗口尺寸变更（见 `applyPendingResize`）。
   *
   * ★ 为什么不在 resize 事件里直接 `camera.* + renderer.setSize`：
   *   `renderer.setSize()` 会重置 canvas 的 drawingBuffer（清空成透明/黑），而真正的
   *   `renderer.render()` 要等到下一次 rAF；这中间浏览器合成器完全可能把「已清空、
   *   还没重画」的 canvas 合成上屏 ⇒ 拖拽窗口/改画幅时出现**黑屏频闪**（本机 NVIDIA
   *   ANGLE D3D11 / 独显直连下尤其明显；实测连续改视口 104 帧里有 11~12 帧近黑）。
   *   改为在 resize 回调里只记录 pending，等渲染帧内 `render()` 之前统一应用
   *   （setSize 后立刻 render，同一个 JS 任务里完成），并且挂起期间强制不丢帧。
   */
  let pendingFit: FitResult | null = null;
  function onWindowResize() {
    pendingFit = fit.calc();
  }

  /**
   * 把挂起的尺寸/取景变更应用到相机与渲染器（**必须在渲染帧内、渲染之前调用**）。
   * @returns 是否应用了挂起的 resize
   */
  function applyPendingResize(): boolean {
    const v = pendingFit;
    if (!v) {
      return false;
    }
    const cam = camera;
    const ren = renderer;
    if (!cam || !ren) {
      pendingFit = null;
      return false;
    }
    pendingFit = null;
    applyCameraFit(cam, v);
    // 正交层锚点 y 随 camY（垂直覆盖最小平移）变化：相机更新后统一重算层位置
    syncLayerAnchors();
    // dpr 一并刷新：`"auto"` 下屏幕 DPI 变化（如跨屏）时，setSize 会沿用旧倍率
    ren.setPixelRatio(v.dpr);
    ren.setSize(v.w, v.h);
    fit.warn(v);
    syncLetterbox(v);
    return true;
  }

  /**
   * 2026-12-22（TODO #6）：这里不再调 `event.preventDefault()`。
   *
   * 壁纸没有滚动 / 文本选择等默认行为需要取消，而 `preventDefault()` 会把监听器
   * 排除在 Chromium 的 passive 快速路径之外（高频 `mousemove` 每次都要走非 passive
   * 分发）。同文件里的 `mousedown` 也本来就没有 `preventDefault()`。
   */
  document.addEventListener('mousemove', onMouseMove, { passive: true });
  function onMouseMove(event: MouseEvent) {
    // Update the mouse variable
    updateCursorFromClient(event.clientX, event.clientY);
  }

  // 按下/点击也刷新一次：否则"鼠标没动过就直接点"时 cursorX/cursorY 会停留在 0，
  // 后续按坐标做热区命中就会错。统一走 updateCursorFromClient 保证口径一致。
  document.addEventListener('mousedown', onMouseDown, false);
  function onMouseDown(event: MouseEvent) {
    updateCursorFromClient(event.clientX, event.clientY);
  }
  //#endregion

  /**
   * 把取景计算器交出去（2026-10-21）。
   *
   * 只给 `index.ts` 用来把 `touch.zones[].design`（设计画幅像素）投影成当前视口的
   * 归一化矩形 —— **不复制取景数学**，`calc()` 仍是唯一真相。
   * 纯读：`calc()` 不写 DOM、不改相机（尺寸变更由 `applyPendingResize` 在渲染帧内统一
   * 应用），重复调用无副作用。
   */
  return {
    calc: fit.calc,
    warn: fit.warn,
    designFrameRectAtZ: fit.designFrameRectAtZ,
    visibleRectAtZ: fit.visibleRectAtZ,
    applyPendingResize,
    hasPendingResize: () => pendingFit !== null,
  };
};
