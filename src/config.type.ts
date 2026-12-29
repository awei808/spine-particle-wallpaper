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
import type {
  ParticleMeshConfig,
  ParticleMinMax,
  SubEmitterBinding,
  SubEmitterInherit,
  SubEmitterTrigger,
} from '../packages/spine-particle-runtime/src/particleTypes';
export type {
  ParticleMeshConfig,
  ParticleMinMax,
  SubEmitterBinding,
  SubEmitterInherit,
  SubEmitterTrigger,
};

/**
 * 设计画布像素坐标系里的矩形（原点左上，单位 = `config.width` × `config.height`）。
 *
 * 用于自由取景（TODO §1.4 N1）的显示范围 `frameRect`：坐标仍相对设计画布，
 * 但允许落在**最大画幅**（最底层 texture 的完整覆盖，S9 为 y ∈ [-630, 928]）内。
 */
export type FrameRect = { x: number; y: number; w: number; h: number };

/** 非设计比例窗口的留边/填充策略：`contain` = 完整显示并留边；`cover` = 等比裁切铺满 */
export type FrameFillMode = 'contain' | 'cover';

export type Configs = {
  width: number;
  height: number;
  /**
   * 垂直 FOV（度）。缺省 75（模板原值）。
   *
   * ★ 它同时决定「世界单位 → 屏幕像素」的换算（`k(z) = SCREEN_H / (2|z|·tan(FOV/2))`），
   *   因此**必须与 config 里各 mesh 的 width/height/position 配套** —— 单独改画幅
   *   （width/height）而不改 FOV，等于只把视野横向撑大，背景层不够宽就会露黑边。
   *
   * 1700×750 探针口径取 **59.255924**：由三个「铺满层」的世界宽度反推 ——
   * `_12` 的 width(=3918.89) 恰等于 z=-1520 平面的可见宽度，解 `tan(FOV/2)=0.568729`。
   */
  fov?: number;
  /**
   * 相机沿 x 的平移（世界单位）。缺省 0。
   *
   * 探针口径取 **-33.96**：与 config 里的 `org_x = -31.2834`（= cameraX / k(z_12)）配对，
   * 效果是让大层 `_12` 落到画面正中（消掉右侧残余黑边）。两者是同一取景动作的两半，
   * **不能只改一边**（只改这边 = 整层横移 |cameraX|·k(z) 个像素）。
   *
   * ★ 正交模式下 2D 层的共面补偿绕**相机轴**锚定（`p' = cam + (p − cam)·k`），
   *   其正确性依赖 `cameraX` 与 `designOffset` / `org_x` 的配对约定 —— 不可单边修改；
   *   `camY` 随视口变化时由 `initScene.syncLayerAnchors()` 在 resize 路径重算层位置。
   */
  cameraX?: number;
  /**
   * 投影模型。缺省 `'perspective'`（= 既有透视取景，逐位不变）。
   *
   * - `'perspective'`：`THREE.PerspectiveCamera` + fov + 合成 z + 每层 `s(z)` 补偿
   *   （原有行为，全部旧工程 / golden 保持）；
   * - `'orthographic'`：`THREE.OrthographicCamera`（对齐游戏 `MainCity` 的 `Main Camera`）。
   *   所有深度层共用**同一常数 `s`**（= 透视基准深度的 `s(base.z)`，世界单位 / 设计像素；
   *   基准层映射不变，只消除近大远小）。z 只决定绘制顺序，**不改变屏幕尺寸**。
   *   `fov` 不进入正交相机投影（只作为既有 config 世界坐标的标定来源）；`fitAspect` /
   *   `fitAdaptive` / `frameRect` / `cameraX` / `dpr` 均照常生效。
   *   ★ 正交模式下 2D 层的共面补偿绕**相机轴**锚定（`p' = cam + (p − cam)·k`），
   *   其正确性依赖 `cameraX` 与 `designOffset` / `org_x` 的配对约定 —— 不可单边修改；
   *   `camY` 随视口变化时由 `initScene.syncLayerAnchors()` 在 resize 路径重算层位置。
   *
   * 仅走 `config.json` + 重载（无面板开关 / 无 localStorage 覆盖）。
   */
  projection?: 'perspective' | 'orthographic';
  /**
   * 渲染缓冲倍率。缺省 1.0。
   *
   * - **数字**：直接用。`canvas backing = 视口 CSS px × 本值`。
   * - **`"auto"`**：跟随屏幕 DPI —— 取 `window.devicePixelRatio` 并夹到 `[1, 2]`。
   *
   * ★ 为什么需要 `"auto"`：WE 的网页壁纸走 CEF，**遵循 Windows 显示缩放** —— 缩放 S 时
   *   页面拿到的 CSS 视口 = 物理宽 / S，而 `devicePixelRatio` = S。若写死 1.0，缓冲就只有
   *   物理像素的 1/S，CEF 合成时会**整幅画面**（含 DOM 文字、角色边缘、粒子轮廓）被再插值放大一次。
   *   ⚠️ 它**救不了位图**：背景素材 1700px → 视口的硬放大与 dpr 无关
   *   （见 09 文档 `14_清晰度诊断_2K屏糊.md` §5）。
   */
  dpr?: number | 'auto';
  /**
   * WebGL 抗锯齿（MSAA）。**缺省 `false`**（2026-10-19 起；此前是写死 `true`）。
   *
   * - `true`：每个片元按 **4× 采样**跑 ⇒ 填充率 ×4。本项目是「12 层全屏半透明叠加」，
   *   填充率本就吃紧，实测锁 30fps 后主线程每帧成本 3.38ms → 2.64ms（**−22%**）。
   * - `false`（缺省）：省下这笔开销，代价是角色与粒子边缘略毛糙。
   *
   * ★ 想显著降 CPU 请**优先降 `dpr`**（实测 −71%~−97%），MSAA 与 dpr 是**相乘**关系
   *   （两者都在放大填充率），只关一个另一个仍在放大。两者一起关 ≈ 帧成本降一个数量级。
   *
   * 依据：`docs/archive/2026-10/REPORT_WE_CPU占用归因_2026-10-19.md`，脚本 `_regress/37_`、`38_`。
   */
  antialias?: boolean;
  /**
   * **渲染帧率上限（fps）**。缺省 `0` = 不限（保持既有行为）。
   *
   * ★ 为什么需要它：`render()` 是裸 `requestAnimationFrame`，**没有任何节流**。
   *   单帧变便宜之后（例如关掉 MSAA），浏览器会**自动多跑帧**把省下的时间填掉
   *   （实测 fps 82→84）⇒ "单帧成本降了"并不等于"CPU 降了"。
   *   实测：同样配置下不限帧主线程忙碌率 **87%**，锁 30fps 后 **22%**。
   *
   * - `0` / 不写：不限帧（现状）
   * - `30`：壁纸场景常用值。24~30fps 对呼吸/待机动画足够，触摸反馈仍跟手。
   * - WE 本身还有「暂停时不渲染」的机制（`wePauseSignal.ts`），本项与之不冲突。
   *
   * ⚠️ 调太低会让**念白字幕与动作**看起来卡；建议不低于 20。
   *
   * ★ 优先级：**WE 的「帧率限制」优先**（`applyGeneralProperties({fps})`，见 `weFps.ts`）。
   *   用户在 WE 设置里给过值时，本项只在**非 WE 环境**（浏览器预览）生效 ——
   *   否则"我在 WE 里调成 60"会被 config 的固定值压住，看起来像没生效。
   */
  maxFps?: number;
  /**
   * 空闲降帧的**目标帧率**（fps）。`0` / 不写 = 关闭（缺省关闭，老工程零变化）。
   *
   * 连续 `idleAfterSec` 秒既没有鼠标活动、也没有事件在播（动作/念白）时，
   * 上限压到这个值；鼠标一动或事件开播 ⇒ **下一帧立刻恢复**到基准上限。
   *
   * ## 为什么需要它
   *
   * WE 的暂停规则只认「全屏 / 最大化 / 获得焦点」三种（`config.json` 的 `playback*`）。
   * 用户把编辑器放成**窗口化**时，壁纸既没全屏也没最大化 ⇒ WE 永远不暂停，
   * 壁纸就以满帧跑、和编辑器抢核心。
   * 真机实测（`docs/archive/2026-10/REPORT_WE_CPU_定量实测`）：稳态 0.76~1.14 核、周期性爆发
   * 3~4.5 核（整机 90~99%）；把帧率压到 30 后中位数砍半、爆发消失。
   *
   * - `20`：推荐值。呼吸/待机动画看不出差别，CPU 明显下降
   * - `10` 以下：几乎静止，但字幕淡入会明显掉帧
   */
  idleFps?: number;
  /**
   * 多久没有交互算"空闲"（**秒**）。缺省 `10`。
   *
   * 判据 = 「最近一次 mousemove/mousedown」与「最近一次事件播放」里**较新**的那个
   * （前者由 `initScene.getLastCursorAtMs()` 在已有的监听里打点，不新增事件监听）。
   * 调大 → 更不容易降帧（适合"看壁纸"为主）；调小 → 更快省电（适合"用电脑"为主）。
   */
  idleAfterSec?: number;
  /**
   * ⚠️ **已废弃、不再生效**（2026-10-10 起）。字段保留只为让旧 config 保持类型合法。
   *
   * 原义：允许的窗口宽高比区间 `[minAspect, maxAspect]`，越界则 letterbox + 左上红条。
   *
   * 为什么弃用：那对数字与"会不会露黑"没有必然关系 —— 决定露黑的是**本帧可见范围**
   * 与**图层覆盖**的屏幕关系，它随 `fov`、`|base.z|`、`cameraX/camY`、以及**每层各自的 `z`**
   * 一起变。同一个 `maxAspect: 2.4` 在 S9 那套上偏紧、在单层 dev config 上偏松 0.035；
   * 更糟的是数字与实际不符时是**静默露黑**（不报错、不留痕）。
   *
   * 替代方案：`initScene.ts` 现在**逐层投影到屏幕归一化坐标、逐边相减**，哪一边真露黑就报哪一边
   * （红条里带 `露黑边：左 Npx / …`），**完全不看长宽比**；同时**不再钳制/letterbox**
   * （画布恒等于视口）。带了这两个字段的 config 会在控制台得到一条"已忽略"的 warn。
   */
  minAspect?: number;
  /** ⚠️ **已废弃、不再生效**（2026-10-10 起）—— 说明见 `minAspect`。 */
  maxAspect?: number;
  /**
   * 全屏适配的**对齐基准**。缺省 `'width'`（2026-10-21 用户拍板）。
   *
   * ★ 用户可在**右上角设置面板 →「画面调整」**页随时改（覆盖层字段 `fitAspect`），
   *   改完**重载生效**（fov 与垂直锚点在 `initScene` 构造期算一次，见 `settingsStore`）。
   *
   * ## 两种基准的区别（只有一个自由量，另一个由视口比例定）
   *
   * 取景的可见区域（以设计画幅 1700×750 / aspect_d = 2.2667 为例）：
   *
   * | 基准 | 恒定量 | 随视口比例 A 变 |
   * |---|---|---|
   * | `'height'` | **可见高 ≡ 设计态可见高**（= 750 设计单位） | 可见宽 = 750·A |
   * | `'width'` | **可见宽 ≡ 底层铺满层 world 宽**（= 1700 设计单位） | 可见高 = 1700/A |
   *
   * 两者在 **A = aspect_d 处完全重合**（都是 1700×750）；偏离时
   * `'height'` 相对 `'width'` 的放大倍数恒为 **`aspect_d / A`**
   * （16:9 下 = 1.275×、16:10 下 = 1.417×、21:9 下 = 0.949×）。
   *
   * ## 什么时候该用哪个（两者各有可取之处，故做成设置项）
   *
   * - **`'width'`（默认）**：**任何视口比例下都恰好看到设计宽**，左右内容**永不被裁**；
   *   适合设计画幅是超宽构图、两侧有内容顶边的情况（本工程 1700×750 就是这一类）。
   *   代价：相对游戏画面偏小（16:9 下约为按高对齐的 78%）。
   *   2026-10-21 由 `'height'` 翻为缺省：桌面比例普遍比设计画幅窄，按高对齐在这批
   *   比例上会裁掉左右两侧，而"两侧被裁"是最常被追问的观感问题。
   * - **`'height'`**：与**游戏内取景一致** —— Unity 的 `CanvasScaler`
   *   参考分辨率决定游戏的实际取景，游戏是按**参考分辨率的高**对齐的
   *   （本作实测 z=1.01、NCC 0.866，几乎与游戏实录重合）。
   *   代价：屏幕比设计画幅**窄**时会裁掉左右两侧、比设计画幅**宽**时会多露出背景。
   *
   * ⚠️ 它**只影响 fov 与垂直锚点 `camY` 的算法**，不改任何 mesh 的 position/scale
   *   ⇒ 换基准不改各层的相对摆位，只是整体放大/缩小。
   *
   * ⚠️ 缺省翻转**不会**让老壁纸悄悄变样：2026-09-21 之前建的工程（S9/盛夏游乐场）
   *   的 `config.json` 里已**显式写死** `"fitAspect": "width"`；想要"与游戏取景一致"
   *   的工程显式写 `"height"` 即可（解析只认 `'height'` 这一个例外值，其余一律按宽）。
   */
  fitAspect?: 'width' | 'height';
  /**
   * 是否启用自适应取景（TODO §1.4 N1）。缺省 **true** = 现有 `fitAspect`
   * （按宽/按高）行为，逐位不变。
   *
   * `false` ⇒ 关闭 `fitAspect` 自适应：在**最大画幅**（最底层 texture 的完整覆盖）内
   * 按**当前屏幕比例**取景（只允许平移/缩放，比例锁定，不做自由拉伸）；`frameRect`
   * 缺省时取以设计画布宽度为基准的屏幕比例矩形（超出最大画幅才等比缩小），
   * 锚定设计画布中心。
   * 该字段通常由设置覆盖层 `fitAdaptive` 写入（localStorage
   * `wb.swe.settings.v1@<scope>`，按工程隔离；基础 key `wb.swe.settings.v1`
   * 仅作旧版兼容迁移来源），`config.json` 也可写一份默认值。
   */
  fitAdaptive?: boolean;
  /**
   * 关闭自适应后的留边/填充策略（缺省 `'contain'`）。
   * - `'contain'`：完整显示选中画布矩形，非设计比例窗口在多余一侧留黑边（不透明边条）；
   * - `'cover'`：保持比例放大铺满窗口，裁掉超出窗口的部分（无黑边）。
   * ★ 自由取景矩形已按屏幕比例锁定（见 `frameRect`），此时两者结果相同；保留字段
   *   只为兼容旧配置/旧覆盖层。
   */
  frameFill?: FrameFillMode;
  /**
   * 自由取景选中的显示矩形（设计画布 px；允许落在最大画幅的负 y 区域）。
   * 缺省 `undefined` / `null` = 默认取景（以设计画布宽度为基准、按屏幕比例计算并
   * 夹回最大画幅内，锚设计中心）。
   * 非法值/越界部分由 `frameGeometry.normalizeFrameRect` 夹回最大画幅内；
   * 实际渲染/面板显示还会经 `resolveFrameRectForViewport` 锁定到当前屏幕比例。
   * **仅在 `fitAdaptive === false` 时生效**。
   */
  frameRect?: FrameRect;
  /**
   * 自由取景选择器的**最大画幅缩略图**（`assets/` 下的文件名，如 `Asuna_S9_Scene.png`）。
   * 应是一张按最大画幅完整渲染/合成的图片（S9 为 1700×1558）；面板把它铺在
   * 「画面调整 → 位置大小选择」的预览 map 底层，供用户对着画面选区域。
   * **必须截在待机动作（idle）上**：截到问候/触摸等动作中途的姿势会让缩略图与
   * 实际壁纸（待机）对不准 —— 截图前要强制调用 `__WB_DIALOGUE__.lockIdle()`；
   * 生成脚本见 `tools/make_frame_thumbs.py`。
   * 缺省 / 文件不存在 ⇒ 预览 map 保持原渐变底色。
   */
  frameThumbnail?: string;
  /** 触摸热区配置。缺省 = 启用 + 不显示 + 用 `touch.ts` 的内置兜底区。 */
  touch?: TouchConfig;
  /**
   * 指针（鼠标）拖尾粒子配置。缺省 = **不启用**（需显式 `enabled: true`）。
   *
   * 复刻游戏 `FX_UI_CommonUI_Click` 的 `/5` 与 `/5/6` 两个发射器
   * （自发射的 8 个背景粒子走 `meshes[]`，两者模型不同，见 `pointerTrail.ts`）。
   */
  pointerTrail?: PointerTrailConfig;
  /**
   * 念白字幕气泡配置（样式 + 数据）。
   * 缺省 = 不显示气泡；数据缺失时只播动作、不出字幕（不报错）。
   */
  subtitle?: SubtitleConfig;
  /**
   * 背景音乐配置。缺省 = **不播放**（必须显式配 `file`）。
   *
   * 与字幕**平级**而非塞进 `subtitle` —— BGM 与念白是两件独立的事
   * （念白关掉时 BGM 仍应能响）。
   */
  bgm?: BgmConfig;
  /**
   * 常驻动作序列（**顶掉 idle**）。缺省 = 不启用（保持"一直播 idle"的既有行为）。
   *
   * 与 `subtitle` / `bgm` 平级：它管的是**骨架播什么动作**，与"要不要出字幕"
   * 是两件事（可以"只循环动作、不出一句台词"，也可以"连台词带语音一起循环"）。
   */
  idleSequence?: IdleSequenceConfig;
  /**
   * Spine 动画的**轨道模型与混合（淡入淡出）时长**（2026-12-27，TODO §1.8 #4）。
   *
   * 缺省整块不写 = 旧行为：轨道 `'overlay'`（track 0 常驻 idle + track 2 动作叠加）、
   * 叠加模式缺省不淡入（`mixIn` 不生效）、混出 `0.25s`；单轨道缺省 `mixIn/mixOut=0.25s`。
   * 字段语义、优先级与游戏对齐证据见 `SpineConfig`。
   */
  spine?: SpineConfig;
  /**
   * 探针（诊断 HUD）配置。缺省 = 启用 + 显示。
   *
   * 发布正式壁纸时设 `{ "enabled": false }` 即可隐藏诊断层，**无需重新构建**；
   * `--env probe=off` 编的包只是**默认关**（省性能），用户在设置面板「调试」页
   * 照样能打开 —— 见 `probe.ts` 的 `applyProbeConfig`。
   */
  probe?: ProbeConfig;
  /**
   * **全部静音**（BGM + 念白语音一起关）。缺省 false。
   *
   * ## 为什么单独一个顶层字段，而不是去改 `bgm.enabled` / `subtitle.audio.enabled`
   *
   * 那两个是**各自的独立开关**（用户可分别设"BGM 开、念白关"）。静音总闸若直接改写它们，
   * 解除静音后就**还原不出**用户原本的组合了。
   * ⇒ 这里只存"总闸自己"的开关；真正生效是在 `applyOverrides` 里把两个 `enabled`
   *   压成 false（**单向**，不回写那两个字段）。
   *
   * 面板与 WE 属性面板的「全部静音」都读它 ⇒ 两边同源。
   */
  muteAll?: boolean;
  /**
   * **摩天轮轿厢姿态角**（面板「壁纸独立设置」页）。缺省 = `{ cabinMode: 'gravity' }`（沿用解包值）。
   *
   * 详见 `FerrisWheelConfig`。放在顶层是因为它管的是**粒子系统的渲染姿态**，
   * 与"播什么动作 / 出不出字幕"无关，和 `bgm` / `idleSequence` 平级。
   *
   * ★★ 它是**壁纸专属**项（2026-10-11 用户拍板，从「画面调整」页挪进「壁纸独立设置」页）：
   *   只有**配了摩天轮粒子组**的壁纸（如盛夏游乐场）才有意义，换成别的场景就是纯噪声。
   *   ⚠️ 面板上**必须在 `wallpaperSettings` 里声明** `"cabinMode"` 才会出现这一项
   *   （取值本身仍只由本字段承载，`wallpaperSettings` 不重复存值）。
   */
  ferrisWheel?: FerrisWheelConfig;
  /**
   * ═══════════════════════════════════════════════════════════════════════════
   * 「壁纸独立设置」—— **只对本壁纸生效**的设置项（面板标签条最后一页）
   * ═══════════════════════════════════════════════════════════════════════════
   *
   * ## 为什么要单独一类（用户 2026-10-11）
   *
   * 本工程是**通用引擎**：同一份 bundle 服务多张壁纸，而像「摩天轮轿厢角度」这样的项
   * 只对**某一类构图**有意义。混在通用页（画面调整 / 事件池…）里，换一张壁纸就会看到
   * 一个**永远无效的控件** ⇒ 单开一页，把"只对本壁纸生效"的项收进去。
   *
   * ## 怎么用
   *
   * 由**壁纸自己的 `config.json`** 声明这一页有哪些东西（面板认得的项 id 见
   * `WallpaperSettingItem`）：
   *
   * ```json
   * "wallpaperSettings": {
   *   "label": "盛夏游乐场",
   *   "items": ["cabinMode"]
   * }
   * ```
   *
   * ★★ **不声明 / `items` 为空 / 全是写错的 id ⇒ 面板连这一页（含标签按钮）都不建**
   *   （判据在 `settingsPanel.resolveWallpaperPanelSpec`）——
   *   这样没有独立设置的壁纸（如星语心恋）不会多出一个永远空着的页。
   * ★ 写成数组是为了**同一页能容纳多项**；数组顺序 = 面板里的行序。
   *
   * ⚠️ 本块**只负责"展示什么"**（分组标题 + 有哪些项），**各项的值仍在各自的正式字段里**
   *   （`cabinMode` → `ferrisWheel.cabinMode`）—— 同一个设置两份真值必然打架，不重复存。
   */
  wallpaperSettings?: WallpaperSettingsConfig;
  /**
   * 「免责声明与许可证要求」弹窗的**文案参数**。缺省 = 不点名任何 IP 的通用文案。
   *
   * ## 为什么文案不在代码里写死
   *
   * 弹窗第一段是"本壁纸与原作无关"的立场声明，必然要提**原作名与权利人** ——
   * 而这始终随使用者手上的素材而变。写死在 `disclaimer.ts` 里，等于把某一个具体作品的
   * 名字硬塞进通用工具。故只把可变部分（`sourceName`）交给 config，
   * 整段文案的措辞与句式仍由代码统一负责（包括 Spine 许可段，那是固定的法律文本）。
   */
  disclaimer?: DisclaimerConfig;
  /**
   * 「动作 → 额外特效」绑定。缺省 = **不启用**（老 config 零影响）。
   *
   * 见 `ActionEffectsConfig` 的完整说明（数据来源、为什么按动画名绑、触发语义）。
   *
   * ★ 它放在顶层、与 `bgm` / `idleSequence` / `pointerTrail` 平级：管的是
   *   **"动作播的时候还要多播什么"**，与"播什么动作 / 出不出字幕"是两件事。
   */
  actionEffects?: ActionEffectsConfig;
  meshes: Array<
    SpineMeshConfig | TextureMeshConfig | VideoMeshConfig | ParticleMeshConfig
  >;
};

/**
 * 免责声明弹窗的文案参数（全部可选）。
 *
 * ⚠️ **只影响措辞，不影响任何法律关系的实质**：权利人、授权状态这些仍需使用者自行核实。
 */
export type DisclaimerConfig = {
  /**
   * 素材**原作名称**，如填 `"XXX"` 则首段写「与《XXX》官方不存在任何关联」。
   *
   * - **不填**：首段降级为不点名表述（「与原作官方不存在任何关联」）——仓库默认行为。
   * - 填了空字符串 / 纯空白：同上，视为未填。
   */
  sourceName?: string;
  /**
   * 权利人说明，追加到首段末尾，如 `"（开发：某某工作室；发行：某某公司）"`。
   * 仅在 `sourceName` 有值时出现（否则"本品 xxx 原作"没有指代对象）。
   */
  rightsHolder?: string;
};

/**
 * 摩天轮轿厢的**姿态角**二选一（用户拍板 2026-09-27）。
 *
 * ## ★ 为什么会有"两种角度"（取证见 `09_壁纸适配_素材与技术/04_渲染差异记录.md` §D1）
 *
 * - **解包数据**：`chexiang` / `chexiang (1)` 两组粒子的 `startRotation.a` 都是
 *   `-0.2617994 rad` = **−15°** —— 美术按**画面重力**画的（画面"竖直"方向相对画布
 *   偏离 15.27°/17.98°，实测见 D1 §1.2a），视觉上"合乎透视"。
 * - **游戏实测**：实录里轿厢长轴 **−0.03°**，相对画布**完全水平**。
 *   成因是游戏侧把轿厢旋转固定成了画布对齐（billboard / UI Canvas 层行为，D1 §1.3 反推）。
 *
 * ⇒ 两者相差约 15°，是**游戏渲染侧行为**造成的差异，不是素材错误。
 *   复刻时无法"两边都对"，只能交给用户选：
 *
 * | `cabinMode` | 轿厢姿态 | 诉求 |
 * |---|---|---|
 * | `gravity`（默认） | 保持解包 `startRotation`（**−15°**） | 与美术/画面重力一致，看着不别扭 |
 * | `game` | 强制 **0°**（画布对齐） | 与游戏画面**逐像素一致** |
 *
 * ## ★ 为什么 `game` 是硬编码 0°，而 `gravity` 不写死角度
 *
 * `game` 的语义就是"对齐画布坐标系"，**0° 即定义本身**，不是经验值；
 * `gravity` 则**沿用 config 里各组的 `startRotation`**（不另给一个 −15 常量）——
 * 换皮肤 / 换构图后画面重力会变，那时只需改 config 的数字，代码不用动。
 *
 * ⚠ 切换**需要重载**：`startRotation` 在粒子出生（spawn）时读取，
 *   与气泡 DOM / 语音播放器一样属于"开机一次性构造"（见 `settingsStore` 文件头）。
 *
 * ## ★★ 2026-10-11 修正：图元**自带**一份倾角，必须补掉（远古 bug）
 *
 * 用户实测：选「解包数据（−15°）」实际渲染 ≈**−30°**，选「游戏实测（0°）」实际渲染
 * ≈**−15°** —— **两个档位都多歪了 15°**。
 *
 * 根因不在代码（代码确实只转了 `startRotation` 那一个角），而在**素材**：
 * 图集里的 `FX_cf_chexiang01/02.png` 是美术**按画面重力系画的**，图元自身相对画布
 * 就已经歪了（同款黄舱：图元窗格相对竖直 **+20.5°**，而**游戏实录**里同一只吊舱的
 * 窗格**基本竖直** —— 两条都是放大后直接量的）。⇒ 于是：
 *
 * | 档位 | 代码施加的角 | 图元自带 | **实际渲染** |
 * |---|---|---|---|
 * | `gravity` | −15° | −15° | **−30°**（应 −15°） |
 * | `game` | 0° | −15° | **−15°**（应 0°） |
 *
 * ⇒ 轿厢组必须再补 +`spriteTiltDeg`（= 图元自带的那一份），补偿后 **`startRotation`
 *   的面值 = 画布坐标下的真实渲染角**，两个档位才名副其实。
 *
 * ⚠️ 这是**素材侧**的属性，所以放在 config 而不是写死在代码里：
 *   换皮肤 / 重导素材后图元自带的倾角会变（D1 §1.4 建议 2 早就提过"不要硬编码单一值"）。
 * ⚠️ **只对轿厢组生效**（`cabinGroups` 名单内）：其余 6 组粒子的图元没有"实录可对齐"
 *   的绝对参照，一律不加补偿（保持解包原样，`spriteTiltDeg` 不传到它们身上）。
 */
export type FerrisWheelConfig = {
  /** 轿厢姿态角模式。缺省 `gravity` */
  cabinMode?: 'gravity' | 'game';
  /**
   * 哪些粒子组算"轿厢"。必须由配置显式声明；缺省 `[]`（不干预任何粒子）。
   *
   * ★ 显式名单而不是代码里 `/^chexiang/` 硬匹配：换皮肤后组名会变，
   *   名单放在 config 里改一行即可（`nodeRotZ` 那 16° 的相位差也在这个命名体系里）。
   */
  cabinGroups?: string[];
  /**
   * **轿厢图元自带的重力倾角（度）**，用于抵消素材里那一份（见本类型顶部 2026-10-11 修正）。
   *
   * 必须由配置显式声明；缺省 **0**（不补偿）。S9 实测值为 15°。
   * 语义：轿厢出生朝向 = `cabinMode` 给的角度 **+ 本值** ⇒ 补偿后 `startRotation`
   * 的面值就是画布坐标下的真实渲染角。
   *
   * ⚠️ **只对 `cabinGroups` 名单内的组生效**（其余粒子不加）。
   * ⚠️ 换皮肤 / 重新导出素材后要重新量一次这个角（量法见 09 文档 04 §D1 的极点法）。
   */
  spriteTiltDeg?: number;
};

/**
 * 「壁纸独立设置」页里**面板认得并能渲染**的设置项。
 *
 * | 取值 | 面板里的项（标签逐字一致） | 值的唯一来源 | 为什么算"壁纸独立" |
 * |---|---|---|---|
 * | `'cabinMode'` | 「摩天轮轿厢角度」 | `ferrisWheel.cabinMode` | 只有配了摩天轮粒子组的壁纸才有意义 |
 *
 * ⚠️ 这里的 id 是**面板的渲染开关**，不是新的数据字段 —— 加一项必须**同时**在
 *   `settingsPanel.ts` 里补对应的渲染分支，否则 `resolveWallpaperPanelSpec` 会把它
 *   静默丢掉（宁可"少一项"，也不要渲染出一个没有实现的控件）。
 */
export type WallpaperSettingItem = 'cabinMode';

/**
 * 「壁纸独立设置」的声明（`config.wallpaperSettings`）—— 见 `Configs.wallpaperSettings` 的注释。
 *
 * ★ 只声明**展示**（分组标题 + 有哪些项），不存值。
 */
export type WallpaperSettingsConfig = {
  /**
   * 分组标题 = **本壁纸的名字**（如 `盛夏游乐场`），显示在页内分组标题行。
   *
   * 缺省 `'本壁纸'` 只在"忘了写"时兜底（页面还有个分组标题总比空白强）；
   * 正常都该写全 —— 这一页里可能同时列出好几组独立设置，得让用户分得清是哪张壁纸的。
   */
  label?: string;
  /**
   * 本壁纸声明的独立设置项（取值见 `WallpaperSettingItem`）。
   *
   * ⚠️ 缺省 / 空数组 / 全是面板不认识的 id ⇒ **面板连这一页都不出现**（不是出现一个空页）。
   */
  items?: WallpaperSettingItem[];
};

/**
 * 一个触摸热区。**配置里写的是"画布上的位置"**，装配期统一投影成"视口归一化矩形"
 * （0~1、原点左上、与 `clientX/clientY` 同向）供命中判定与 DOM 覆盖层用。
 *
 * 两种写法（见下面 `design` 的说明）：
 *
 * - `design: {x,y,w,h}` —— 设计画布像素（**推荐**，与对齐基准无关）；
 * - `u0/v0/u1/v1` + `fit`(缺省 `'width'`) + `aspect`(缺省设计比例) —— 某对齐基准下的分数。
 *
 * ★ 两者**都随取景缩放**（2026-10-22 起）：切换「画面调整」页的按宽/按高对齐，
 *   热区会跟着角色一起缩放移动，不再钉死在屏幕上。
 *
 * ## ★ 自定义热区（2026-10-17）
 *
 * 热区**没有内置形状/内置位置**：整张表就是 `touch.zones`，开发者（壁纸作者）
 * 直接在这里**增删改** —— 想给"手"单开一块，加一条 `{ id: 'hand', ... }` 即可。
 * ⚠️ 坐标怎么读出来：开 `touch.showZones`（调试框）+ `probe.hud`（左上角读数显示
 * 鼠标归一化坐标），照着画面拖一遍就拿到了。**本工程不做可视化框选编辑器**
 * （用户 2026-10-17 拍板：热区自定义是给开发者用的，做配置项即可）。
 *
 * ## ★ 重叠时的裁决（2026-10-17，恒生效无开关）
 *
 * 多个区同时命中时按以下顺序裁决出**唯一**一条（详见 `touchZones.ts` 文件头）：
 *
 *   ① `enabled !== false`（关掉的区不参与） → ② `priority` **降序**
 *   → ③ **面积升序**（小的更具体） → ④ 数组下标升序（兜底，保证全序）
 *
 * ⇒ 只有"多区重叠"这一格与旧口径（数组顺序先命中先返回）不同；
 *   单区 / 互不重叠的多区**逐字等价**。
 */
export type TouchZoneConfig = {
  /**
   * 稳定标识，如 `touch1` / `hand`。覆盖层高亮、探针读数、
   * 以及将来的事件条件 `when.zone` 都引用它 ⇒ **必须唯一且非空**。
   */
  id: string;
  /** 显示名（中文），只用于覆盖层标注 */
  label?: string;
  /**
   * ## 几何：二选一，`design` 优先
   *
   * **① `design`（推荐）—— 设计画布像素坐标，跨分辨率稳定**
   *
   * 原点左上，分母 = `config.width × config.height`（与 `subtitle.charAnchor` 同一套分母）。
   * 引擎在装配期按**本帧真实取景**投影成视口归一化矩形（`touchZones.designRectToViewport`）。
   *
   * 为什么要有它：`fitAspect` 切"按宽/按高"时取景会整体缩放，写死的 `u/v` 若被当成
   * 视口分数就**不会跟着变** ⇒ 点手点到空白处（2026-10-22 用户报的问题）。
   * 用 `design` 则由引擎按半高比换算，21:9 / 16:10 / 4:3 都落在同一个身体部位上。
   *
   * ```jsonc
   * { "id": "hand", "label": "手", "design": { "x": 1013, "y": 98, "w": 82, "h": 120 } }
   * ```
   *
   * **② `u0/v0/u1/v1` —— 声明基准下的分数（`fit` + `aspect` 描述它量的那个框）**
   *
   * 0~1、原点左上、与 `clientX/clientY` 同向，但是**相对于"某对齐基准的可见框"**的分数：
   * 引擎先用 `fit`/`aspect` 把它还原成设计画布像素，再按本帧取景投影
   * （`touchZones.uvRectToViewport`）⇒ **同样会跟着对齐基准与窗口比例缩放**，
   * 与 `design` 只是书写单位不同。
   *
   * ⚠️ 两个都写 ⇒ 以 `design` 为准（`u/v` 被忽略）。两个都不写 ⇒ `E_ZONE_GEOM` 丢弃该区。
   * ⚠️ 改了分辨率/窗口比例由 `index.ts` 的 resize 钩子重投影，**不需要重载**。
   */
  design?: { x: number; y: number; w: number; h: number };
  /**
   * `u0..v1` 是**哪个对齐基准**下的分数（缺省 **`'width'`**，2026-10-22 用户拍板）。
   *
   * - `'width'` ⇒ 分数相对"可见宽 = 设计画布宽、可见高 = 宽/A"的框；
   * - `'height'` ⇒ 相对"可见高 = 设计画布高、可见宽 = 高·A"的框。
   *
   * ★ 两种框的锚点相同（水平居中、底边对齐）⇒ 二者只差**一个均匀缩放**
   *   `k = (Wd/Hd)/A`（宽→高放大 k 倍）。想把手上的旧数据换基准，用
   *   `touchZones.convertFitRect(...)`（纯函数，`高 ⇄ 宽` 双向）。
   *
   * ⚠️ 在设计比例下两种基准的框**完全重合** ⇒ 缺省 `aspect` 时 `fit` 写什么都一样，
   *   `u/v` 等价于"设计画布分数"（即 `design` 除以画布尺寸）。
   * ⚠️ 只对 `u/v` 生效；`design` 与基准无关（它本身就是画布坐标）。
   */
  fit?: 'width' | 'height';
  /**
   * **量 `u0..v1` 时的视口比例**（`clientWidth / clientHeight`，缺省 = 设计画幅比例
   * `config.width / config.height`）。
   *
   * 为什么需要：同一个分数在不同比例的屏幕上对应**不同的画布位置**（因为可见框尺寸
   * 随比例变）。写上量的那个比例，引擎就能还原到同一个画布位置 ⇒ 换机器/换分辨率
   * 热区不漂。缺省值是"按设计比例量的"（= 旧数据的实际情形）。
   *
   * 非正 / 非有限数 ⇒ 按设计比例处理并记一条 `W_ZONE_ASPECT`。
   */
  aspect?: number;
  /** 视口归一化左边界（`design` 缺省时必填，见上） */
  u0?: number;
  /** 视口归一化上边界 */
  v0?: number;
  /** 视口归一化右边界 */
  u1?: number;
  /** 视口归一化下边界 */
  v1?: number;
  /**
   * 单区开关（缺省 **true**）。
   *
   * `false` ⇒ 该区**不参与命中判定**（等于不存在），但 `showZones` 的调试框
   * **仍然画出来**并标注「关」—— 免得"关了却还在框里"被误读成 bug。
   * ★ 想临时停用某块又不删数据（下次还要用）就靠它，比墓碑式删除省事。
   */
  enabled?: boolean;
  /**
   * 重叠裁决优先级（缺省 **0**，越大越优先）。
   *
   * 只在**多个区同时命中**时才起作用：先比它，相等再比面积（小的赢），
   * 还相等就比数组下标。想让"手"压过"身体" ⇒ 给 `hand` 一个 `priority: 10`。
   * 非有限数 ⇒ 按 0 处理并记一条 `W_ZONE_PRIORITY`。
   */
  priority?: number;
};

/**
 * 触摸交互总开关。
 *
 * 两个开关**互相独立**：
 *   - `enabled=false` → 完全不挂监听、不响应点击（但 `showZones` 仍可单独开来看框）
 *   - `showZones=true` → 把热区框画在页面上（`pointer-events:none`，绝不吃点击）
 */
export type TouchConfig = {
  /** 是否启用热区（缺省 **true**） */
  enabled?: boolean;
  /** 是否显示热区框（缺省 **false**，仅调试用） */
  showZones?: boolean;
  /**
   * **把热区范围改为全屏**（缺省 **false**）。
   *
   * true ⇒ **忽略 `zones`**，整个视口 `[0,1]×[0,1]` 就是一块热区（`id = 'fullscreen'`）
   * ⇒ 点画面**任何位置**都算命中。false / 未给 ⇒ 用 `zones`（原行为）。
   *
   * ★ 用途：有些用户就是想要"点哪都有反应"，或者角色被背景挡住、窄热区难中点。
   * ⚠️ 与 `showZones` 同时打开时，调试框会铺满整屏（正常，不是 bug）。
   * ⚠️ 打开 ⇒ **自定义热区被整体忽略**（不会"全屏 + 局部"叠加），且事件条件
   *   `when.zone` 只能引用 `fullscreen` 这一个 id ⇒ 想玩分区就得把它关掉。
   * ★ 用户在**设置面板 →「事件触发」页 →「触摸热区范围改为全屏」**改；**保存后重载生效**
   *   （热区表是 `createTouchController` 开机一次性构造的）。
   */
  fullscreen?: boolean;
  /**
   * 热区列表。**热区自定义的唯一落点** —— 增删改都在这里（字段语义见 `TouchZoneConfig`）。
   *
   * ⚠️ 重叠时不再"先命中先返回"，而是按 `enabled → priority → 面积 → 下标` 裁决出唯一一条
   * （2026-10-17；详见 `touchZones.ts` 文件头）。
   * ⚠️ 未配 / 空数组 ⇒ 触摸交互整体禁用（`index.ts` 会 warn）。
   */
  zones?: TouchZoneConfig[];
};

/**
 * Spine 动作的轨道模型（`config.spine.trackModel`，2026-12-27，TODO §1.8 #4）。
 *
 * - `'overlay'`（**缺省 = 现状**）：track 0 常驻 idle，动作叠加在 track 2；
 * - `'single'`：动作用 `addAnimation(0, …)` 排在 track 0 队尾（旧“排队模式”，
 *   等当前常驻内容/序列这一条播完才登场）；
 * - `'replace'`：动作用 `setAnimation(0, action, false)` **立即替换** track 0 当前项，
 *   并以 `mixIn` 从旧动画混合进来（与游戏 `SkeletonAnimation.AnimationState.SetAnimation`
 *   等价的单轨道模型；旧动作不在新动作里的 timeline 在 mix 期间淡向 setup pose）。
 *   播放中被再次触发（`touchFeedbackMode` 允许时）就是再次替换并带 `mixIn`；
 *   `queue` 模式在 `replace` 下走控制器自己的 1 槽待播（`pendingQueue`，不靠 track 0 队列）。
 *
 * ⚠️ `idleSequence` 有效接管 track 0 时**强制 `'single'`**（旧行为；`overlay` 会让 track 2
 * 的 ColorTimeline 压掉序列设好的 slot 透明度；`replace` 会与序列自己的 `complete`/
 * `resume` 及“让位”机制打架，故一并回退并 warn）。配置层只有 `trackModel` 一个入口；
 * `touch.ts` 的 `queueTrack` 是 index 由它派生出的底层轨道号。
 */
export type SpineTrackModel = 'overlay' | 'single' | 'replace';

/**
 * Spine 轨道与混合时长配置（`config.json` 顶层 `spine`，2026-12-27，TODO §1.8 #4）。
 *
 * ## 字段与缺省
 *
 * - `trackModel`：见 `SpineTrackModel`。缺省 `'overlay'`（**逐位等于旧行为**）。
 * - `mixIn` / `mixOut`：淡入 / 淡出（收尾/交还）时长，单位**秒**，`0` = 硬切。
 *   两者各自独立解析，优先级：
 *   1. **本节显式数值**（合法：有限且 `>= 0`；非法值忽略并 warn）
 *   2. **骨架数据 `defaultMix`**（`SkeletonData.defaultMix`；Spine 3.8 官方运行时的
 *      `SkeletonData` **没有**这个字段、`SkeletonJson` 也不读 `skeleton.mix`，所以真实
 *      `.skel/.json` 通常落到第 3 档。游戏侧的骨架默认混合是 Unity
 *      `SkeletonDataAsset.defaultMix = 0.2`，若要把那份值带进引擎，写进本节显式值即可）
 *   3. **旧版缺省 `0.25`**（`LEGACY_SPINE_MIX`，保证不写本块的老工程行为不变）
 *
 * ## 各轨道模型下怎么使用
 *
 * | 值 | 叠加模式（缺省） | 单轨道排队（`single`） | 单轨道立即替换（`replace`） |
 * |---|---|---|---|
 * | `mixOut` | `setEmptyAnimation(2, mixOut)` | 交给 `idleSequence.resume(mixOut)`（或 `SpineAnimator.resumeIdle(mixOut)`），由接收方显式写到下一 `TrackEntry.mixDuration` | 同 `single`（交还常驻/序列，写到下一 `TrackEntry.mixDuration`） |
 * | `mixIn` | 仅当**显式配置**（`> 0`）或骨架/状态带 `defaultMix > 0` 时：写 `mixDuration`，并用 `TrackEntry.alpha` 0→1 斜坡淡入（淡入期间 `mixBlend = first`、结束恢复 `setup`，按 `state.update(delta)` 推进，WE 暂停时同步冻结）；未配置 / `mixIn = 0` ⇒ 旧行为不变（不装钩子、`alpha=1`、`mixDuration=0`） | 总是显式写到动作 `TrackEntry.mixDuration`（旧版即 0.25） | 总是显式写到替换后的新 `TrackEntry.mixDuration`（`setAnimation` + `mixIn`） |
 *
 * `idleSequence` 条目间切换：仅当 `spine.mixIn` 显式配置或骨架带 `defaultMix` 时使用
 * 该 mix；缺省仍硬切（0，逐位不变）。
 *
 * `mixIn`/`mixOut` 也用于 `syncWithCharacter` 骨架的镜像切换（进入动作 = `mixIn`，
 * 回常驻 = `mixOut`）。仅走 `config.json` + 重载（不新增面板开关）。
 */
export type SpineConfig = {
  trackModel?: SpineTrackModel;
  /**
   * 淡入时长（秒，>= 0；0 = 硬切）。
   *
   * 缺省来源：骨架/状态 `defaultMix > 0`（`readSkeletonDefaultMix`）→ 旧版 `0.25`；
   * 叠加模式仅在显式配置或骨架/状态 `defaultMix > 0` 时启用淡入（见上表），
   * 未配置且骨架无默认值时保持旧行为（不淡入）。
   */
  mixIn?: number;
  /** 淡出/交还时长（秒，>= 0；0 = 硬切）。缺省：骨架 defaultMix → 0.25 */
  mixOut?: number;
};

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * 指针（鼠标）拖尾粒子 —— 复刻游戏 `FX_UI_CommonUI_Click` 的 /5 与 /5/6
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * ## 来源（解包，可逐条复核）
 *
 * prefab `Assets/03_Prefabs/ART_Prefabs/Effect/FX_UI/FX_UI_CommonUI_Click.prefab`
 * （包 `03_prefabs/art_prefabs.ab`）。转储脚本 = 项目 `_work_触摸拖尾/13_查淡入淡出.py`
 * 与 `11_导出拖尾资源.py`；完整依据见 `09_壁纸适配_素材与技术/18_触摸粒子拖尾_解包.md`。
 *
 * ## 为什么它不并进 `meshes[].type='particle'`
 *
 * 那 8 个是**自发射**系统：按 `rateOverTime`/burst 在自身 ShapeModule 里发射，
 * 粒子靠速度积分移动。本效果是**外部驱动**：宿主跟随指针移动、按**移动距离**发射
 * （原版 `rateOverDistance = 2.0`），粒子出生后**静止不动**、只缩尺寸。
 * 发射模型不同，故不复用 `ParticleAnimator`（详见 `pointerTrail.ts` 顶部注释）。
 *
 * ## ★ 两条最容易做错的复刻口径
 *
 *  1. **消失靠"尺寸线性缩到 0"，不是 alpha 淡出** —— 原版 `/5`、`/5/6` 的
 *     `ColorModule.enabled = false`，alpha 全程恒定，只靠 `SizeModule` 缩到 0。
 *     改用 alpha 淡出会从"收缩消失"变成"雾化消失"，一眼能看出差别。
 *  2. **颜色是"每颗二选一随机"**（`minMaxState = 2` / TwoColors），不是沿轨迹渐变。
 */
export type PointerTrailEmitterConfig = {
  /** 系统名，仅用于调试/日志 */
  name: string;
  /** 贴图文件名（规则同 `meshes[].textureFileName`：平铺在 `assets/` 根下） */
  textureFileName: string;
  /**
   * 相邻粒子的中心间距，单位 = **屏幕 CSS px**（缺省 **19**）。
   *
   * 由实拍反推：用户手机截图 1920 宽下相邻粒子中心距 21.5 px，
   * 折算到本工程 1700 设计宽 ⇒ `21.5 × 1700 / 1920 ≈ 19.0`。
   * 对应原版 `rateOverDistance = 2.0` —— 间距恒为 `1/2 = 0.5` prefab 单位、
   * **与移动速度无关**，这正是截图里粒子呈"等距"排列的原因。
   */
  spacingPx?: number;
  /** 单颗寿命（秒）随机区间 `[min, max]`。原版 `/5` = 0.5 固定、`/5/6` = 0.3~0.5 */
  lifetime: [number, number];
  /**
   * 单颗**起始直径**（屏幕 CSS px）随机区间 `[min, max]`。
   *
   * 原版是 prefab 单位（`/5` = 1.0、`/5/6` = 0.2~0.5）；这里用屏幕 px 更直观 ——
   * 截图实测粒子核心直径 11 px、含柔边约 18~22 px（1920 宽）⇒ 折算 1700 设计宽约 16~19。
   */
  sizePx: [number, number];
  /**
   * 随机双色（**线性** RGB + alpha，直取解包 `startColor`）。
   * 每颗粒子在两者中等概率二选一（= `minMaxState 2` / TwoColors）。
   *
   * 原版：`/5` = 亮天蓝 `(0.069,0.576,0.934, a .553)` ↔ 蓝紫 `(0.293,0.381,0.971, a .566)`；
   *      `/5/6` = 蓝 `(0.225,0.491,0.926, a .566)` ↔ 淡蓝 `(0.504,0.682,0.926, a .497)`。
   */
  colors: [[number, number, number, number], [number, number, number, number]];
  /**
   * alpha 乘子 = 材质 `_TintColor.a`（原版 `/5` = 0.5、`/5/6` = 1.0）。
   * 最终 alpha = `colors[i][3] × alphaMul`。缺省 1。
   */
  alphaMul?: number;
  /** 混合模式，缺省 `normal`（原版材质名 `_blend` / `_3h` 提示属 Alpha 混合系） */
  blend?: 'normal' | 'add';
  /**
   * 尺寸随寿命的缩放曲线 `[[t, k], ...]`（t∈[0,1] 归一化寿命；k = 尺寸乘子）。
   * 缺省 = **线性 `1→0`**（用户 2026-09-30 指定）。
   * 原版 `/5` 即 `[[0,1],[1,0]]`；`/5/6` 为 14 段锯齿（尺寸脉动）。
   */
  sizeOverLife?: number[][];
  /** 同屏上限（缺省 **120**，够覆盖 0.5 s 拖尾在 144 Hz 下的长度） */
  maxParticles?: number;
};

/**
 * 指针拖尾总配置。
 *
 * 缺省 = **不启用**（必须显式给 `enabled: true`），
 * 这样旧 config.json 直接跑不会多出视觉元素。
 */
export type PointerTrailConfig = {
  /** 是否启用（缺省 **false**） */
  enabled?: boolean;
  /**
   * 粒子所在的 z 平面（缺省 **−100**）。
   *
   * ⚠️ **必须是负值**：相机在 `z = 0` 且朝 **−z** 看，所有层都是负 z
   * （背景 −1520 ~ −1390、角色 spine −1000）。"角色之前"= 比 −1000 更靠近相机
   * ⇒ 取 −100（等价于 UI 覆盖层）。取正值会让射线交点落在相机背后、
   * 粒子一颗都不发（静默失效）。
   * 与 `meshes[].position.z` 是同一套"透明物体按 z 排序"的口径。
   */
  planeZ?: number;
  /** 发射器列表（原版为 `/5` 与 `/5/6` 两个） */
  emitters: PointerTrailEmitterConfig[];
};

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * 念白（语音 + 字幕气泡）—— 数据模型
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * ## 数据来源（权威，可逐条复核）
 *
 * 链路（见 `09_壁纸适配_素材与技术/09_亚砂S9_触摸与语音_解包复核.md` §3）：
 *
 * ```
 * Dress.csv[33000690] → SoulRes.csv[20020690].SpineActionControl = 604
 *   → CfgSoulSpineActionControlTable[604]
 *       StandbyAction=64004 / TouchFeedback={1:64005 … 6:64010}
 *       MorningGreetings=64001 / NoonGreetings=64002 / EveningGreetings=64003
 *         → CfgSoulSpineActionTable[6400X]
 *             ActionName      = I18N ID → 官方动作命名
 *             SoulActionState = **spine 动画名**（idle/greet/chat/touch1..3）
 *             CV              = 3601025X
 *               → CV.csv[3601025X]  Text=文本ID  SoundID  TextTime
 *                   → CfgI18NTable[文本ID]（可经 RefId 再跳一级）= 念白正文
 *                   → Sound.csv[SoundID].FileName = 录音 ogg 路径
 * ```
 *
 * ⚠️ 三个已知的坑，写死在注释里免得下次重踩：
 *   1. `CfgCVTable.Text` / `ActionName` 在 lua 里**是一次 I18N 函数调用**，
 *      用"返回空串"的桩会读成空串、进而错判"字幕不在静态数据"。
 *   2. 10 条 S9 念白全是 RefId 形式（要跳一级才拿到正文）。
 *   3. `SoundName`（问候/触碰反馈/休闲/抚摸）只是**录音资源分组标签**，
 *      不是语义分类 —— 64004「休闲待机」的 SoundName 恰好写着"触碰反馈"、
 *      文件名 `Touch_Head_03.ogg`。**别按资源名反推语义。**
 *
 * ## 为什么放在 config.json 而不是 TS 里
 *
 * 与热区同一套架构口径：**几何/数据的唯一来源是 config，代码里不留兜底副本**
 * （热区那边已明确删掉 `DEFAULT_TOUCH_ZONES`）。好处是改文案、调时长**免重建 bundle**。
 */
/* ══════════════════════════════════════════════════════════════════════
 * 自定义事件系统（2026-10-18，`docs/design/PLAN_自定义事件系统_2026-10-18.md`）
 *
 * 口径只有一处真相：**一张事件表**。2026-10-19 起它的**文件**是 `assets/events.jsonc`
 * （见 `eventsFile.ts`）；`subtitle.dialogues` 已退场（引擎不读，迁移器会删掉它）。
 * 仍然不新建第二张表 —— 一旦双表，"档案念 A 表、引擎抽 B 表"必然出现。
 * ══════════════════════════════════════════════════════════════════════ */

/**
 * 事件的**唯一身份**。
 *
 * - 内置（游戏表出身）：`"game:64005"` —— 带 `actionId`，可反查权威表；
 * - 自定义（用户建的）：`"custom:goodnight"` —— 不带 `actionId`。
 *
 * ★ 为什么不用 UUID：要能写进 `config.json`、档案里一眼读懂、回归里写死断言。
 * ★ 合法性：`/^(game:\d+|custom:[a-z0-9][a-z0-9_-]{0,39})$/`（见 `eventModel.ts`）。
 */
export type EventKey = string;

/**
 * **兼容边界**上允许的输入：`number` 等价 `game:<n>`。
 *
 * ★ 只有两个地方收它（PLAN §3）：config 载入、`__WB_DIALOGUE__.trigger`。
 *   归一之后内部一律用 `EventKey`，不接受 `number` —— 不留第二判据副本。
 */
export type EventKeyInput = number | string;

/**
 * 条件 AST —— **5 类叶子 + 3 个组合子**（PLAN §2.2；`dates` 于 2026-10-21 新增）。
 *
 * 为什么不用 `eval` / 字符串表达式：WE 的 CEF 里 `eval` 既受限又不可审计；
 * AST 可序列化、可 `describe()`、可注入时钟做纯函数单测。
 *
 * ⚠️ 未知键的处理见 `conditions.ts`：**该叶子恒真 + `E_COND_UNKNOWN`**
 *   （拼错一个词不该把事件关掉，但必须留 warn）。
 */
export type Condition =
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition }
  /**
   * 时段（小时 0..24 的有限数，**含起点不含终点**；`start > end` = 跨零点，
   * `start === end` = **全天**，合法）。
   *
   * ★ `start === end` 的"全天"口径由 `conditions.ts` 的共享叶子解析器统一：
   *   类型注释 / `inspectCondition` 校验（不报非法）/ `compileCondition` 求值（恒真）/
   *   `describeCondition` 文案（`时段 全天`）四处一致，不再出现"校验拒绝、运行在播"。
   */
  | { time: { start: number; end: number } }
  | {
      calendar: {
        /** 月 1..12 / 日 1..31 的整数（同时给 = 某一天）；`NaN` / `Infinity` / 小数非法 */
        month?: number;
        day?: number;
        /** 节日区间 `MM-DD`，可跨年（`12-24` → `01-05`） */
        from?: string;
        to?: string;
        /** 星期，0 = 周日（0..6 的整数） */
        weekday?: number[];
      };
    }
  | {
      /**
       * **日期表** —— 农历节日的落点（2026-10-21）。
       *
       * 每个元素两种写法：
       * - `"MM-DD"`（如 `"02-14"`）—— **每年**的这一天；
       * - `"YYYY-MM-DD"`（如 `"2027-02-06"`）—— **只在那一年的**那一天。
       *
       * 混合写也合法（`["01-01", "2028-01-26"]`）。
       *
       * ## 为什么需要它（而不是只用 `calendar`）
       *
       * 春节 / 中秋 / 端午是**农历**节日，公历日期每年漂移（春节落在 1/21–2/20 之间）。
       * `calendar: {month, day}` 只能表达"每年固定某天"，用它写春节**多数年份是错的**。
       * 引擎**不背农历换算表**（那是一份需要每年校对的数据，错一天就等于过节过错了）：
       * 作者把未来几年的初一日期直接列出来，每年追加一行即可 —— 可审计、可 diff、可单测。
       *
       * ```jsonc
       * "when": { "dates": ["2026-02-17", "2027-02-06", "2028-01-26"] }
       * ```
       *
       * ⚠️ 空数组 / 全部不可解析 ⇒ **恒假**（不像 `time` 那样按恒真处理）：
       *   一个写坏的节日表若 fail-open，就会变成"天天过节"。`inspectCondition` 同时报
       *   `E_COND_INVALID`（`validate: 'strict'` 下整条 reject）。
       */
      dates: string[];
    }
  | {
      /** 运行上下文（由信号方注入，事件**不可改**） */
      ctx: {
        /** 已静置多久（standby 通道） */
        idleMs?: number;
        /** 命中的热区 id（touch 通道，见 `touch.zones[].id`） */
        zone?: string;
        /** resume 通道的具体来源 */
        signal?: ('boot' | 'visible' | 'focus' | 'resume')[];
      };
    };

/** 求值时注入的运行上下文（`compileCondition` 的第二参） */
export type ConditionContext = {
  now?: Date;
  idleMs?: number;
  zone?: string;
  signal?: 'boot' | 'visible' | 'focus' | 'resume';
};

/**
 * 「怎么选」—— 限流与竞争（PLAN §2.1 / §4.2 的 ③④ 层）。
 *
 * ★ 缺省全 `priority:0 / weight:1` ⇒ 等价于旧的 `pickRandomFromPool`
 *   ⇒ 老 config **逐字不变**（这是本系统的兼容性承诺）。
 */
export type PickPolicy = {
  /** 0..100，缺省 0，越大越优先（越界 ⇒ 夹取 + `E_PRIORITY_RANGE`） */
  priority?: number;
  /**
   * `>=0`，缺省 1；**0 = 不参与自动抽取**，只能手动 `trigger()`。
   *
   * ⚠️ **`weight:0` 连"占档"都不做**（2026-10-18 修的真 bug）：抽取顺序是
   *   "先剔掉 weight:0 → 再在剩下的人里取最高档"。写成"先取最高档再剔"的话，
   *   一条 `{priority:80, weight:0}` 就会让**整条通道**抽不出东西
   *   （最高档只剩它、剔完为空 ⇒ 返回 `null`、且没有任何日志）。
   *   症状极隐蔽：点击被识别、池看着满、`firedCount/skippedCount` 都不涨。
   *   ⇒ 想表达"只能手动播"用这个字段没问题，但别指望它同时"压住"别的条目。
   */
  weight?: number;
  /** 互斥组：同组**同一 tick** 至多出一条 */
  group?: string;
  /** 同一条两次触发的最小间隔（毫秒），缺省 0 */
  cooldownMs?: number;
  /** 配额（取代旧稿的 `once`）。`session` 重载即清零，`day` 跨零点重置，`ever` 持久 */
  quota?: { max: number; per: 'session' | 'day' | 'ever' };
  /**
   * 缺省 `false`。**仅自动通道（standby / resume）有效** ——
   * 触摸通道由 `touchFeedbackMode` 说了算（用户的设置不能被单条事件绕过）。
   */
  interrupt?: boolean;
};

/**
 * 整包随机的一个变体（PLAN §2.3）：动作 / 粒子 / 台词 / 语音**一起定**，
 * 不会出现"打招呼的动作配生气的台词"。
 *
 * ⚠️ 任意字段可缺省 ⇒ 继承基准条目；不写 `variants` ⇒ 基准 = 隐式 variant#0，逐字等价旧行为。
 */
export type EventVariant = {
  /** 缺省 1 */
  weight?: number;
  animation?: string;
  particles?: string[];
  text?: string;
  voice?: string;
  textTime?: number;
};

export type DialogueEntry = {
  /**
   * 事件唯一键（`"game:64005"` / `"custom:goodnight"`）。**缺省由 `actionId` 派生**。
   * 归一函数：`eventModel.normalizeEventTable`。
   */
  id?: EventKey;
  /**
   * 动作表 ID（`CfgSoulSpineActionTable.Id`）。用于跟权威表格逐条对齐，也用于日志。
   * ⚠️ 2026-10-18 起**可选**：自定义事件没有游戏侧 actionId。
   */
  actionId?: number;
  /** 官方动作名（`ActionName` 经 I18N 解出的中文名），仅用于日志/HUD */
  label?: string;
  /** 档案/面板的**人话名**（缺省 = `id`）。自定义事件必写，否则档案只有 `#custom:xxx` */
  displayName?: string;
  /** 作者备注（只进档案/日志，不参与任何判据） */
  note?: string;
  /** 是否启用（缺省 `true`）。`false` ⇒ 不进任何池（`W_ORPHAN` 建议用它） */
  enabled?: boolean;
  /**
   * 该条要播放的 spine 动画名（= `SoulActionState`）。
   * ⚠️ 10 条念白只对应 **6 个** clip：64005/64006→`touch1`、64007/64010→`touch2`、
   * 64008/64009→`touch3`。这是骨架资源本身的事实，不是缺数据。
   * ★ 2026-10-18 起可选：纯台词事件（`E_EVENT_EMPTY` 判"既无 animation 又无 text"）。
   */
  animation?: string;
  /**
   * 该条**专属**的粒子组名（`config.meshes[].name`）。
   *
   * ★ 优先级高于 `config.actionEffects[animation]`：写了就只播这几个组
   *   （语义是"这条事件的五要素里自带粒子"，见 PLAN §5.5）；
   *   没写 ⇒ 按动画名回落查 `actionEffects`（老 config 行为）。
   * ⚠️ 名字写错 ⇒ `E_PARTICLES_UNKNOWN`（coerce：剔掉该名，事件照播）。
   */
  particles?: string[];
  /**
   * **分组 / 来源标记**（多值）。缺省 `['standby']`。
   *
   * ★★ 2026-10-21（B 案）起它**不是闸门**：运行时漏斗只按 `kind`（用户勾选的类别）
   *   取条，`on` 只负责两件事 —— ① 缺省 `kind` 的推导（`on[0]`）；
   *   ② 档案 / 调试面板的分组显示。原来那条"`on` 不包含本通道 ⇒ 本通道不可达"的判据
   *   已删除：它与设置面板「事件池」的三行类别多选是**两根不同的轴**，绑在一起会让
   *   "待机也勾 touch 类"这种跨类选择静默失效（2026-10-18 ~ 10-20 的回归）。
   *   ⇒ 要表达"这条只在某个时机 / 某个热区播"，请用 `when.ctx.signal` /
   *     `when.ctx.zone`，**不要**再指望 `on`。
   *   ⚠️ `on: []` 仍是"这条永不播放"（与 `W_ORPHAN`、档案「不可达」同一口径）。
   *
   * ★ 为什么仍然多值：分组信息对档案照旧有用（问候既能在开机、也能在回到桌面）；
   *   单值会逼作者复制两条、再靠"两条必须同步改"维持一致。
   * ⚠️ 旧 config 不带本字段 ⇒ `normalizeEventTable` 从 `greet` / `chat` / `touch`
   *   三个旧池键**反推**（`W_LEGACY`），迁移完成后才由本字段说了算。
   */
  on?: TriggerChannel | TriggerChannel[];
  /**
   * 事件类别 —— **用户开关的轴**（`subtitle.*Kinds` 三个多选）。
   *
   * 缺省按 `on` 推：`touch → 'touch'` / `standby → 'chat'` / `resume → 'greet'`。
   * ★ 为什么 `when` 不能替代它："我不想在触摸时听到闲聊"是一个**开关**，不是一条条件。
   */
  kind?: TriggerEventKind;
  /** 触发条件（缺省恒真）。AST 见 `Condition`；求值/文案见 `conditions.ts` */
  when?: Condition;
  /**
   * 整包随机的变体（§2.3）。缺省 ⇒ 单条播放（= 旧行为）。
   * ⚠️ 每个 variant 的 `animation` 也要参与动作族换名（`projectDialoguesToActionPhase`）。
   */
  variants?: EventVariant[];
  /** 竞争/限流策略（缺省 = 等价旧行为）。见 `PickPolicy` */
  pick?: PickPolicy;
  /**
   * **事件族 id** —— 必须是 `config.subtitle.eventFamilies` 注册表里的某个 `id`
   * （见 `EventFamily`）。
   *
   * ⚠️ 没写 / 写了非法值时按 `dialogue.resolveDialoguePhase` 的三段判据兜底：
   *   先看注册表各族的 `matchSuffix`，再不中则归入**缺省族**。
   *
   * ★ 本字段有两个作用（2026-10-17 起）：
   *   ① **候选闸门**（用户在面板「事件池」页勾哪些族可触发，`subtitle.phases`，**全局**：
   *      待机 / 点击 / 回到壁纸 / 常驻序列都受它约束）；
   *   ② **动作变体归属**：`actionPhase` 指向别的族时，属本族的条目仍按 `phaseAnimations` /
   *      `matchSuffix` 换成那一族的动画名 —— 见下面的 `phaseAnimations`。
   * ⚠️ 条目**只在「缺省族」或「当前 `actionPhase` 指向的族」里才进池**（`isEntryVisibleInPhase`）：
   *   誓约前（`actionPhase: ""`）抽不到「誓约后事件」那几条，与游戏里婚前池 6 条一致。
   *
   * ⚠️ 同一动作的不同族孪生条目**共用 `actionId`**（游戏里本就是"同一条动作、两套动画"），
   *   靠本字段区分；`buildPool` / `mergeKindPools` 已做族感知，不会误去重。
   */
  phase?: TriggerPhase;
  /**
   * **按事件族指定的动画名覆盖** —— 键 = `EventFamily.id`，值 = 该族下要播的 spine 动画名
   * （2026-10-17 新增，服务于「spine 动作族显示」）。
   *
   * ## 为什么需要它
   *
   * `subtitle.actionPhase` 切到某个**带 `matchSuffix` 的族**（= 动作族）时，引擎会把
   * `animation` 统一加上该后缀。这条规则对绝大多数条目够用，但游戏表里有个别
   * **誓约态动画名不是"原名 + 后缀"**：
   *
   * | actionId | `animation`（誓约前） | 誓约态真名 | 朴素后缀推导 |
   * |---|---|---|---|
   * | 63011 | `chat` | **`chat2_marry`** | `chat_marry` ✗ |
   * | 63006 | `chat` | **`chat2_marry`** | `chat_marry` ✗ |
   *
   * （S8 表里写作 `chat_marry`，骨架真名是 `chat2_marry`；S6 两边一致，不需要本字段。）
   *
   * ## 取值
   *
   * ```jsonc
   * { "actionId": 63011, "animation": "chat", "phaseAnimations": { "postMarry": "chat2_marry" }, ... }
   * ```
   *
   * ★ **显式覆盖优先于后缀推导**（`dialogue.resolveEntryAnimation`），且只影响"播哪条 clip"，
   *   不动 `actionId` / `text` / `voice` / `phase` —— 语音与字幕在誓约前后是**同一条**。
   * ★ 未来加自定义动作族时，本字段直接加一个键即可，**不需要改引擎**。
   */
  phaseAnimations?: { [phaseId: string]: string };
  /** 念白正文（字幕文本）。★ 可选：纯动作事件合法（`W_TEXT_EMPTY`），纯台词事件也合法 */
  text?: string;
  /**
   * 字幕停留秒数（= `CV.csv.TextTime`）。
   * 实际显示时长取 `min(本值, 该动画的 duration)` —— 动画播完就先收起气泡。
   */
  textTime?: number;
  /**
   * 录音文件（`Sound.csv.FileName`，如 `CV/Asuna/Asuna_Touch_Head_03.ogg`）。
   *
   * ★ 2026-10-17 起**扩展名不再是硬约束**：可以写 `.ogg` / `.mp3` / `.wav` / `.m4a`
   *   （以及 `voicePlayer.VOICE_MIME` 认识的其它格式）。播放时先原样试这里的扩展名，
   *   失败再按 `subtitle.audio.extOrder` 换扩展名重试 —— 详见 `voicePlayer.ts` 文件头。
   *   所以皮肤换过转码口径（ogg → mp3）时**不必改 config**，旧条目照样能响。
   * ⚠️ 只取 basename（`voiceBasename`）后拼 `subtitle.audio.path`，子目录会被丢弃。
   */
  voice?: string;
};

/**
 * PLAN §2.1 的 `EventDef` —— **就是扩展后的 `DialogueEntry`**。
 *
 * ★ 刻意用别名而不是新类型：`subtitle.dialogues[]` 是唯一真相，
 *   一旦出现"事件表"与"念白表"两个类型，就会有人开始合并两张表。
 */
export type EventDef = DialogueEntry;

/**
 * 事件校验的严格度（`subtitle.validate`，PLAN §6.3）。
 *
 * | 值 | 行为 |
 * |---|---|
 * | `'off'` | 不校验（只留 normalize 的静默 coerce） |
 * | `'warn'`（**缺省**） | 跑校验；`reject` 降级为 `report`（照播，只记一笔） |
 * | `'strict'` | `reject` 真的不播（作者期口径，CI / 离线用） |
 */
export type EventValidateMode = 'off' | 'warn' | 'strict';

/**
 * 语音播放配置。
 *
 * 音频本体是解包产物（`_asuna.ab` → `AudioClip.samples` 拿到的 wav，再转 ogg q6），
 * 文件名与游戏 `Sound.csv.FileName` 的最后一段一致（如 `Asuna_Touch_Head_03.ogg`），
 * 所以 `DialogueEntry.voice` 只要取 basename 就能定位到文件。
 *
 * ⚠️ **浏览器的自动播放限制**：`new Audio().play()` 在"用户尚未与页面交互"时
 * 会被拒绝（`NotAllowedError`）。所以：
 *   - **首次打开壁纸的问候语音很可能播不出来**（此时还没有任何点击）；
 *   - 点击触发的触摸语音一定能播（点击本身就是用户交互）；
 *   - 待机语音取决于此前是否点过。
 *
 * 这是浏览器/CEF 的硬限制，不是 bug。**字幕不受影响**（它是 DOM，不经过媒体权限），
 * 所以设计上刻意让"字幕显示"不依赖 `play()` 的 promise —— 否则会连带字幕也不出现。
 */
export type SubtitleAudioConfig = {
  /** 是否播放语音（缺省 **true**） */
  enabled?: boolean;
  /** 音量 0~1（缺省 1.0） */
  volume?: number;
  /** 语音目录（相对 `index.html`，缺省 `./assets/voice/`） */
  path?: string;
  /**
   * **扩展名兜底顺序**（2026-10-17 新增，对应 TODO「语音文件支持多种类型的音频文件」）。
   *
   * `DialogueEntry.voice` 只写一个文件名，而解包产物可能是 ogg / mp3 / wav / m4a
   * 混装。播放时先原样试 `voice` 里写的扩展名，失败再按本数组换扩展名重试
   * （每个候选只试一次，见 `voicePlayer.buildVoiceCandidates`）。
   *
   * ```jsonc
   * "audio": { "extOrder": ["ogg", "mp3", "wav", "m4a"] }   // 等于缺省，可删掉
   * ```
   *
   * | 取值 | 含义 |
   * |---|---|
   * | **没写** | 缺省 `["ogg", "mp3", "wav", "m4a"]` |
   * | `[]` | **显式关闭兜底**：只试 `voice` 里写的那个扩展名（无扩展名的条目将无法定位） |
   * | 有项但全是垃圾 | 退回缺省（容忍拼错，不当成"关掉兜底"） |
   *
   * ⚠️ `m4a` 故意排最后：2026-12-18 在 WE 的 CEF（webwallpaper64 / Chromium 156）
   * 实测不能解码 AAC/MP4（`canPlayType('audio/mp4; codecs="mp4a.40.2"')` 为空、
   * 真实 `.m4a` 文件 `SRC_NOT_SUPPORTED`）；放前面会"明明有 ogg、却先撞一条解不了的 m4a"。
   * 发行前请把 m4a 语音转成 ogg/mp3。
   * ⚠️ 与 `SubtitleAudioConfig.enabled` 无关：本字段只影响**找到哪个文件**，不控制是否出声。
   */
  extOrder?: string[];
};

/**
 * 探针（诊断 HUD）配置。
 *
 * ## 两层开关（**不是 AND**）
 *
 * 1. **编译期**：`npm run build -- --env probe=off` ⇒ `__PROBE__=false`，
 *    它只决定**缺省值**（发布包默认不挂探针，省性能、也免得误报）。
 * 2. **运行时**（本配置 + 设置面板「调试」页的覆盖层）：`probe.enabled` /
 *    `hud` / `crosshair` ⇒ **改 config 免重建**，且**两个方向都能覆盖**
 *    —— 正式版里用户也能打开或关掉诊断。
 *
 * ## 缺省
 *
 * `enabled` 缺省 = 编译期值（普通构建 true / `probe=off` 构建 false）；
 * `hud` / `crosshair` 缺省 **true**。发布正式壁纸时把 `probe.enabled` 设 `false`。
 */
export type ProbeConfig = {
  /** 是否挂探针监听（缺省 **true**）。false = 完全不挂，HUD 也不建 */
  enabled?: boolean;
  /** 是否显示左上角 HUD（缺省 **true**）。false = 仍记数据但不画字（截图更干净） */
  hud?: boolean;
  /**
   * 是否显示"鼠标位置红圈"（缺省 **true**）。
   *
   * 红圈是**坐标口径的测量仪**（它若不在鼠标处 ⇒ 宿主给的 clientX/Y 口径不对），
   * 但录屏/截图时很碍眼 ⇒ 单独一个开关，可以"关红圈、留 HUD 文字"。
   * 注意：`hud:false` 只隐藏文字块，红圈由本字段控制。
   */
  crosshair?: boolean;
};

/**
 * 背景音乐（BGM）配置。缺省 = **不播放**（必须显式配 `file` 才有声音）。
 *
 * ## 与 `SubtitleAudioConfig` 的差异
 *
 * BGM 只有**一条**、要**循环**、一开场就响 ⇒ 语义与语音不同，故单列一个类型
 * （实现见 `bgmPlayer.ts`，刻意不复用 `voicePlayer.ts`）。
 *
 * ## ⚠️ 自动播放限制
 *
 * 首次打开壁纸时页面尚无用户交互（WE 里通常永远没有），`play()` 会被拒。
 * 实现侧做了**一次性交互解锁**：首次点击/按键后自动重试，
 * 所以"首次静音 ⇒ 点一下热区就响"是预期行为，不是 bug。
 *
 * ## 音量口径
 *
 * 缺省 **0.5**，比游戏内 `VolumeInSoundGroup=0.8` 低两档 ——
 * 壁纸场景下 BGM 是陪衬，要给点击触发的念白留出可听空间。
 * **本工程不做 ducking**（念白期间不压低 BGM），这是用户 2026-09-21 拍板的口径。
 */
export type BgmConfig = {
  /** 是否播放 BGM（缺省 **true**，但 `file` 为空时仍不播） */
  enabled?: boolean;
  /** 音量 0~1（缺省 **0.5**） */
  volume?: number;
  /** 目录（相对 `index.html`，缺省 `./assets/bgm/`） */
  path?: string;
  /** 文件名（如 `Anniversary_03.ogg`）。**必填**，不填则整个 BGM 不启动 */
  file?: string;
  /** 是否循环（缺省 **true**） */
  loop?: boolean;
};

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * 常驻动作序列 —— 用固定动作 / 固定动作序列顶替 idle
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * ## 需求（用户 2026-09-22 拍板）
 *
 *   「允许固定显示固定动作和固定动作序列」，作用域 = **常驻循环（替代 idle 一直播）**，
 *   推进方式 = **自动连续播（播完一条立刻接下一条，间隔可配）**。
 *
 * ## 与既有三套机制的关系（不要混淆）
 *
 * | 机制 | 轨道 | 谁来触发 | 播完 |
 * |---|---|---|---|
 * | **idle**（`meshes[].animationName`） | track 0，loop=true | 一直播 | 不结束 |
 * | **常驻序列**（本配置） | track 0 | 一直播 | 自动接下一条 |
 * | 触摸 | track 2 | 点击热区 | `clearTrack(2)` 露回 track 0 |
 * | 问候 / 待机 | track 2 | 定时器 | 同上 |
 *
 * ⇒ 本序列**取代** idle 占住 track 0；触摸/问候/待机仍在 track 2 上叠加，
 * 播完清 track 2 就露出序列当前这一条 —— 两套机制互不干扰。
 *
 * ## 为什么"固定动作"和"固定动作序列"共用一个 `items`
 *
 * `items` 长度为 1 就是"固定动作"（该条 loop 住、反复播），
 * 长度 > 1 才是"序列"。**不额外加 `fixedAnimation` 字段** —— 那会引入
 * "两个字段同时配时谁优先"的歧义，而长度判据没有歧义。
 */
export type IdleSequenceItem =
  /** 直接给骨架动画名（如 `"touch1"`）。**只播动作，不出台词、不出语音** */
  | string
  | {
      /** 骨架动画名；与 `actionId` 同时给时以 `actionId` 查到的为准 */
      animation?: string;
      /**
       * 念白条目的 actionId。**给了就会连台词和语音一起播**（走 `showDialogue`）。
       *
       * ⚠️ 想要"只循环动作、别一直冒气泡" ⇒ 用 `animation`（或裸字符串），不要用 `actionId`。
       */
      actionId?: number;
      /**
       * 念白条目的 `EventKey`（2026-10-18 新增，`"game:64005"` / `"custom:xxx"`）。
       * 与 `actionId` 二选一；同时给时 `key` 优先（它是新口径，`actionId` 是兼容输入）。
       */
      key?: EventKeyInput;
    };

export type IdleSequenceConfig = {
  /** 是否启用（缺省 **false** = 沿用 idle）。true 才接管 track 0 */
  enabled?: boolean;
  /**
   * 序列内容。**必须显式配**；空数组 / 全部指向骨架里不存在的动画 ⇒ 整块不生效
   * （`console.warn` 后静默退回 idle，不会白屏或卡死）。
   */
  items?: IdleSequenceItem[];
  /** 两条之间的停顿（毫秒，缺省 **0** = 播完立刻接下一条） */
  gapMs?: number;
  /** 从第几条开始（缺省 0）。仅影响起始位置，不影响循环顺序 */
  startIndex?: number;
};

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * 气泡背景皮肤的三种实现
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * ## 复刻对象
 *
 * `MainUI_MainUI_Frame_01`（542×66，`m_Border=(65,25,65,25)`）：
 * **RGB 纯黑 + alpha 102/255≈0.400**。两层叠加 ⇒ 内区 `1-(1-0.4)² = 0.640`、
 * 最外圈只有一层 = 0.400 ⇒ 形成"内深外浅"的细边。
 *
 * ## 三种模式的取舍（2026-09-20 实机 A/B 实测）
 *
 * | 模式 | 元素数 | 性能 | 观感 |
 * |---|---|---|---|
 * | `png-layered` | 2 | 稳态 p50 **11.000 ms** | 精确还原原 sprite 的抗锯齿质感；但角切片随 `s` 放大 ⇒ **大视口下发虚** |
 * | `png-single` | 1 | 同左 | 同上，省一个元素（等价性待像素回归确认） |
 * | `css-layered` | 2 | 稳态 p50 **11.000 ms** | 圆角是矢量、任何尺寸都锐利 ⇒ **大视口更干净** |
 *
 * **性能三者完全一致**（差异在 ±0.5 ms 轮间噪声内）。原因不是"CSS 更轻"，而是
 * **气泡本身可忽略**：171 kpx² ≈ 视口的 **4.7%**，5~25 秒才变一次，
 * 而 canvas 每帧重画整个视口。**真正的成本在 canvas，不在气泡。**
 * ⇒ 选型**只看观感**，不必为性能纠结。
 *
 * ## ★ 两个必须知道的实测事实
 *
 * 1. **`border-radius` 在 `border-image` 存在时被静默忽略**（规范：border-image 在
 *    border box 绘制）。实测：给九宫格层加 `border-radius:40px`，`getComputedStyle`
 *    报 40px，但左上角逐像素 alpha 全 255、**没有任何圆角切口**。
 *    ⇒ 想要 CSS 圆角**必须去掉 `border-image`**，不能"叠加"。
 * 2. **源 sprite 不是纯色**：角部 alpha `0~102`（圆角渐变）、边缘抗锯齿（max 104）、
 *    中心恒 102 ⇒ **九宫格不是在空转**，它保住了圆角形状。
 *
 * ## 多行时的额外收益（换 CSS 的真正理由）
 *
 * 九宫格模式下纵向 `border-width` = `25 × s`（2560×1600 下 = 48px）。
 * 一个 5 行 202px 高的气泡，**上下边框吃掉 96px（47%）**，中间可拉伸切片只剩 106px。
 * CSS 矩形没有"边框吃高度"的问题 ⇒ **多行观感提升明显**。
 */
export type SubtitleSkinConfig = {
  /**
   * 底图的来源：
   * - `'css'`（缺省）：一个 `background + border-radius` 的圆角矩形。**大视口下圆角更锐利。**
   * - `'png'`：九宫格 `border-image`（sprite 自带"黑 + alpha 102"）。
   *
   * ⚠️ 旧值 `'css-layered'` / `'png-layered'` **仍被接受**（映射到 `css` / `png`），
   * 但 `-layered` 这个后缀**已经名不副实** —— 见 `alpha` 的说明，气泡是**单层**。
   */
  mode?: 'css' | 'png' | 'css-layered' | 'png-layered';
  /** `png` 模式：九宫格底图文件名（相对 `assets/`） */
  image?: string;
  /**
   * `png` 模式：九宫格边距（**源图像素**），顺序 = Unity `m_Border` 的 `(left,bottom,right,top)`。
   * 缺省 `(65,25,65,25)`。
   */
  border?: { left: number; bottom: number; right: number; top: number };
  /**
   * 暗化层的**单层**不透明度（缺省 **0.4** = sprite 实测的 `102/255`）。
   *
   * ⚠️ 旧名 `layerAlpha` 仍被接受。
   *
   * ## ★★ 这里曾经错了很久（2026-09-21 定案修正）
   *
   * 早期结论是"**两层**叠加 ⇒ 内区 `1-(1-0.4)² = 0.64`、外圈 0.4，形成一圈细边"。
   * **该结论已被推翻**（`09_壁纸适配_素材与技术/证据_语音框气泡/气泡是单层还是双层_定案.md`）：
   *
   * | 判据 | 游戏实测 | 单层 0.400 | 双层内区 0.640 |
   * |---|---|---|---|
   * | 外圈 alpha（距边 2~4px） | **0.374** | ✅ | — |
   * | 内区 alpha（距边 14~24px） | **0.326** | ✅ | ❌ |
   * | 白字标尺（内区最亮/外圈最亮） | 254 / 248 ⇒ a=0.004 / 0.026 | **内外无台阶** ✅ | 应有台阶 ❌ |
   *
   * **错因**：把 `Image_02` 当成了"再叠一层半透明黑"。它其实挂的是**模糊材质**
   * （`UI-Default-Blur`）—— 模糊**不改变亮度**（GrabPass 均值守恒），
   * 所以**不会**在气泡内形成第二个更暗的矩形。
   *
   * ⇒ **正确模型：一层均匀 0.40 黑 + 框内一次模糊。**
   * "内外分界"是**"清晰 / 模糊"的边界，不是"深浅"的边界**。
   */
  alpha?: number;
  /**
   * `css` 模式：圆角半径（设计单位）。
   *
   * 实测依据：源图 542×66、`m_Border=(65,25,65,25)`，可见面板 ≈530×48、**圆角 r≈9px**。
   * 缺省 **9**。
   */
  radius?: number;
  /** 框内背景模糊（对应游戏 `Image_02` 的 `UI-Default-Blur`）。缺省 = 启用。 */
  blur?: SubtitleBlurConfig;
};

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * 框内背景模糊 —— 复刻 `Image_02` 的 `UI-Default-Blur`
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * ## 算法（权威：`_work_模糊shader/_out/UI_DefaultBlur_模糊算法_定案.md`）
 *
 * `UI/DefaultBlur` 是**空壳包装**（GrabPass + 两条 UsePass），真身是 `UI/DefaultBlurBase`：
 * 两趟可分离 9-tap 加权均值（近似高斯），核 =
 * `中心 0.18 / ±1:0.15 / ±2:0.12 / ±3:0.09 / ±4:0.05`（权和 = 1.000000）。
 *
 * σ = `2.1166 × _Size`；材质实测 `_Size = 1.9` ⇒ σ = **4.022 视口px**
 * ⇒ CSS 等效 `blur(2σ)` = **`blur(8.04px)`**（CSS `blur(R)` 的 σ = R/2）。
 *
 * ## ★ 两个必须记住的口径
 *
 * 1. **半径恒定，以视口像素为单位，不随视口高缩放。**
 *    理由：GrabPass 的 RT = **屏幕（视口）分辨率**，采样偏移 = `k × _Size × TexelSize`
 *    ⇒ 偏移只由 `_Size` 与视口分辨率决定，**与 Image 的 RectTransform 尺寸无关**。
 *    ⚠️ 早期文档写成 `blur(8.04 × 视口高/750)` 是**方向反了** ——
 *    那会让 1600 高的视口算出 17px（偏大 2.1 倍）。
 * 2. **模糊半径与气泡尺寸无关**：GLSL 的 9 次采样是硬编码展开、不含任何尺寸项。
 *    气泡变大变小，**模糊半径不变**，变的只是"被模糊的区域范围"。
 */
export type SubtitleBlurConfig = {
  /** 是否启用框内模糊（缺省 **true**）。关闭 ⇒ 只剩一层均匀 0.40 黑 */
  enabled?: boolean;
  /**
   * 模糊半径（**视口 px，恒定**，缺省 **8.04**）。
   * 直接映射到 `backdrop-filter: blur(Npx)`。**不要**乘任何视口比例。
   */
  radiusPx?: number;
  /**
   * 模糊区域相对气泡的内缩量（设计单位）。**缺省 `(0, 0)` = 满铺**。
   *
   * ## ★ 缺省值为什么从 `(5, 8)` 改成 `(0, 0)`（2026-09-21 修正）
   *
   * 游戏里 `Image_02` 的 `sizeDelta = (-10, -16)` ⇒ 每边内缩 `(5, 8)`，
   * 于是"最外那 5/8 设计px 只有暗化、没有模糊"，形成一圈**清晰的黑边**。
   * 早期就照抄了这个内缩 ⇒ 用户验收时报 **"padding 没有模糊"**。
   *
   * 内缩在游戏里**是有用的**：`Image_01`（满铺那层）在 `(5,8)` 外还露着一圈**边框图**，
   * 那圈本来就不该被模糊。**但我们的 CSS / PNG 模式都没有那圈边框图**
   * （`png` 模式是 `border-image` 九宫格，边框区在 border box 内、并不比 `Image_02` 外扩；
   * `css` 模式更没有）。⇒ 内缩只剩"留一圈不模糊的黑边"这一个副作用，**是纯损失**。
   *
   * 叠加第二个原因：内缩量按 `× s`（视口高/750）缩放，2560×1600 下 5/8 会放大到
   * **11/17 视口px**，那圈缝在高分辨率下更显眼。
   *
   * ⇒ 缺省改为**满铺**（整个矩形都模糊）。想把那圈清晰边留回来的，显式配 `(5, 8)`。
   *
   * ⚠️ 旧字段 `innerInset` 语义与此相同（数值也一样），已迁到这里 ——
   * 它**不再是**"叠第二层暗化"的内缩。
   */
  inset?: { x: number; y: number };
};

/**
 * ★ 自动换行阈值（`max-width`）的算法。
 *
 * ## 背景：两套基准本来不同步
 *
 * 气泡的**字号**按 `视口高 / referenceHeight` 缩放（复刻"设计画幅下的观感"），
 * 而**换行阈值**原本按 `视口宽 × 比例`。本工程的全屏适配是「水平锁定」
 * （画面 `像素/世界` 只与窗口宽度成正比）⇒ 两者不同步，
 * **单行可容字数 ∝ aspect**（实测 24~61 字，2.5 倍）。
 *
 * 这本身不算错（等同"画面放大→字也放大→能放的字变少"，与游戏 CanvasScaler 一致），
 * 但**想完全复刻游戏实录的用户会不满意** —— 实测游戏里换行阈值恒定在约 **10 个汉字**。
 *
 * ## 游戏口径（实测 + prefab 数据互相印证）
 *
 * ```
 * Talk  size=(260.0, 60.0)        ← 静态尺寸
 *   Text  size=(-50.0, 0.0)       ← 左右各内缩 25
 * ⇒ 文本可用宽 = 260 − 50 = 210
 * 字号 20  ⇒  210 / 20 = 10.5 汉字/行      ← 用户实测"大约 10 个汉字" ✅
 * padding 25 / 字号 20 = 1.25 汉字         ← 用户实测"约一个汉字 padding" ✅
 * ```
 *
 * ⚠️ 但 `Talk` 挂着 `UISizeAdapter`（**Min 260×60 / Max 1700×750**），
 * 所以游戏里阈值其实也在 `10.5 ~ 82.5` 汉字之间自适应 ——
 * **那套自适应规则没解出来**（`CvUIFrame.lua` 仅 1625 B、无任何数值常量）。
 * 用户实测到的 10 汉字对应 **Talk = 260 的下限态**，故 `fixed` 模式取该值。
 */
export type SubtitleWrapConfig = {
  /**
   * - `'viewport'`（缺省）：阈值 = `视口宽 × viewportRatio`。
   *   换行位置随图幅变化，气泡永不超出屏幕。
   * - `'game'`：阈值 = `designWidth × (视口高 / referenceHeight)` ——
   *   **复刻游戏的换行宽度**（见下）。单行字数与图幅无关，恒定。
   *
   * ## ★ 为什么是"设计单位宽度"而不是"汉字数"
   *
   * 游戏的折行宽度是一个**宽度量**，不是字数量：
   *
   * ```
   * Talk  sizeDelta.x = 260        （prefab 静态值；Init 里被 GetCVFrameWidth 按页面覆盖）
   *   Text  sizeDelta = (-50, 0)   （左右各内缩 25）
   * ⇒ 折行宽度 = 260 − 50 = 210 设计单位
   * Text  m_HorizontalOverflow = 0 (Wrap)  ← 就在这个宽度处折行
   * ```
   *
   * `210 / 字号20 = 10.5 汉字/行`，与用户实测"约 10 个汉字"吻合。
   * 但**写成"10.5 个汉字"是错的表达** —— 一旦改了字号，字数会变、宽度不该变。
   * 所以这里用 `designWidth`（设计单位），字号仍按 `视口高/参考高` 缩放
   * ⇒ 等价于游戏的 `CanvasScaler`：**屏幕变大时框和字一起放大，每行字数不变**。
   *
   * ⚠️ `Talk` 还挂着 `UISizeAdapter`（**Min 260×60 / Max 1700×750**），
   * 所以游戏里这个宽度理论上可在 `210 ~ 1650` 设计单位间变化
   * （对应 `10.5 ~ 82.5` 汉字）。**那套联动规则没解出来**
   * （`CvUIFrame.lua` 仅 1625 B、无任何数值常量；`GetCVFrameWidth` 只读了
   * `Constant.UIControllerName.MainUI`，说明它是**按页面离散取值**）。
   * 用户实测到的 10 汉字对应 **Talk = 260 的下限态**，故缺省 `designWidth = 210`。
   * 若将来解出其他页面的宽度，改这个数即可（**免重建**）。
   */
  mode?: 'viewport' | 'game';
  /** `viewport` 模式：占视口宽的比例（缺省 **0.72**） */
  viewportRatio?: number;
  /** `game` 模式：折行宽度（**设计单位**，缺省 **210** = prefab 的 `260 − 50`） */
  designWidth?: number;
  /**
   * 兜底上限：占视口宽的比例（缺省 **1.0** = 不裁）。
   * 只作保护，正常情况下不会触发 —— `game` 模式下窄屏气泡可能接近屏宽。
   */
  maxViewportRatio?: number;
};

/** 一天里的三个问候时段（与游戏 `SoulSpine_MorningTime/NoonTime/NightTime` 对应） */
export type DialogueSlotKey = 'morning' | 'noon' | 'evening';

/**
 * 一个时段的起止**小时**（0~24）。`start > end` 表示**跨零点**
 * （如 `{start:18,end:5}` = 18:00 到次日 05:00）。含起点、不含终点。
 */
export type DialogueTimeRange = { start: number; end: number };

/**
 * 「正在播某个动作事件」时，用户**点击**该怎么处理（2026-10-08 新增）。
 *
 * ★★ **唯一判据在 `touch.ts` 的 `decideAction`**（纯函数、可单测）；本类型只是它的入参。
 *
 * | 取值 | 正在播 touch（点击触摸） | 正在播 greet / standby（问候 / 聊天） |
 * |---|---|---|
 * | `'legacy'`（**缺省**） | **不响应**（计一次 skipped） | **打断并立刻播新的** |
 * | `'immediate'` | 打断并立刻播新的 | 打断并立刻播新的 |
 * | `'queue'` | 排到当前这条之后 | 排到当前这条之后 |
 * | `'none'` | 无反馈 | 无反馈 |
 * | `'game'`（仅 `replace`） | **不响应**（计一次 skipped） | touch / greet ⇒ **不响应**；standby ⇒ **立即替换**（从不排队） |
 *
 * ## ★ `'game'` 档（2026-12-27，游戏状态机对齐）
 *
 * 逆向证实游戏 `SoulSpineCell.lua` 的 `curState` 门控：`ClickBehavior`（点击动作播放中）
 * 与 `GreetingsBehavior`（问候播放中）点击**直接丢弃**，`ActiveBehavior`（待机动作播放中）
 * 点击**立即替换**，热区点击仅 `IdleBehavior` 接受，**从不排队**。
 * ⇒ `'game'` 在 `trackModel: 'replace'` 下复现这张表（见 `touch.ts` 的 `decideAction`）：
 *   - 正在播 `touch` 类 ⇒ skip；正在播 `greet` 类 ⇒ skip；正在播 `standby` 类 ⇒ play
 *     （=`setAnimation(0, …, false)` + `mixIn` 立即替换）；空闲 ⇒ play；从不排队；
 *   - 自动来源（greet / standby / 纯台词事件）规则不变（忙碌即 reject）。
 * ⚠️ `'game'` **仅支持 `replace`**：`overlay` / `single` 下由 `resolveTouchFeedbackMode`
 *   一次性 warn 并回退 `'legacy'`（`single` 的播放是排队、`overlay` 是叠加，都不等价游戏）。
 *   管线（`tools/asset_pipeline`）生成的工程自 2026-12-27 起默认 `replace + game`；
 *   引擎手工配置缺省仍是 `'overlay'` + `'legacy'`（逐位不变）。
 *
 * ## ★ 为什么缺省是 `'legacy'`（2026-10-09 改）
 *
 * `'legacy'` **就是 2026-10-08 改动前的规则表**（触摸 ⊥ 触摸 ⇒ 忽略；触摸打断问候/聊天；
 * 自动事件永不打断别人）⇒ 四种取值里只有它**逐条等价于旧版**，所以拿它当缺省，
 * 升级到本版**不会改变任何既有观感**。
 *
 * ⚠️ 换句话说：`touchFeedbackMode` 这个字段是**纯新增能力**，缺省档刻意选了"最不打扰演出"那一档；
 * 想要"点了永远有反应"的用户自己去「设置 → 事件触发」页切到 `'immediate'`。
 *
 * ## 各档取舍
 *
 * - `'legacy'`：演出（尤其触摸动作）不被点击打断，只有问候/聊天这类**自动触发**的会被点掉
 *   —— 用户点了没动静的场景只出现在"刚点完、上一条还在演"这一小段时间里。
 * - `'immediate'`：最跟手；代价是上一条会被收掉（叠加模式即时接管、排队模式接在当前这条之后）。
 * - `'queue'`：动作完整不被掐断；代价是响应延迟 = 当前动作的剩余时长。
 * - `'none'`：最省事、画面最稳；代价是"点了没反应"容易被当成壁纸卡住。
 * - `'game'`：与游戏状态机一致（仅 `replace`）；问候/点击动作播放中忽略点击、待机动作播放中
 *   立即替换、从不排队。
 *
 * ⚠️ **叠加 / 排队两种播放模式下 `'immediate'` 的观感不同**（细节见 `touch.ts` 的
 * `playAction` 注释）：排队模式下 track 0 与常驻序列共用，硬抢会把序列演到一半的动作
 * 砍掉（实测起始跳变 158.8 单位、7 个部件瞬时消失）⇒ 那种情况下它退化为"排到最前面接手"。
 * `'legacy'` 无此问题：它对"正在播 touch"这一格本来就是不响应。
 *
 * ★ 用户在**右上角设置面板 →「事件触发」页**可随时改（覆盖层字段 `touchFeedbackMode`），
 *   保存后**重载生效**。
 */
export type TouchFeedbackMode =
  | 'legacy'
  | 'immediate'
  | 'queue'
  | 'none'
  | 'game';

/**
 * 问候（greet）事件的**取条方式**（2026-10-08 新增）。
 *
 * ★★ 唯一判据在 `dialogue.ts` 的 `pickGreetingEntry`（纯函数、可单测）。
 *
 * | 取值 | 行为 | 前提 |
 * |---|---|---|
 * | `'time'`（**缺省**） | 按**当前系统时刻**落在哪个时段，取 `greet` 池里**同一序号**的那条 | `greetingRanges` 时段分界（缺省 5/12/18 时） |
 * | `'random'` | 从 `greet` 池里**随机**取一条，与时刻无关 | 池非空 |
 *
 * ## ★ `'time'` 的"序号对位"口径（务必读）
 *
 * 事件池现在统一是**数组**，`'time'` 模式按 `SLOT_ORDER`（`morning`/`noon`/`evening`）
 * 的**序号**去数组里同名下标取值 —— 即：
 *
 * ```
 * greet: [第 0 条 → morning, 第 1 条 → noon, 第 2 条 → evening, 第 3 条及以后 → 不参与按时]
 * ```
 *
 * 游戏原版的三个问候位（`MorningGreetings`/`NoonGreetings`/`EveningGreetings`）
 * 本来就是这个顺序，所以照抄原表时无需额外映射。
 *
 * ⚠️ 池的长度**不足 3**、或某一位写错了 id ⇒ 该时段会退化为"池内随机"（不会什么都不播），
 *    并在控制台留一条 warn —— 宁可降级也不要静默失效。
 *
 * ★ 待机到点触发的问候（`standbyKinds` 里勾了 `'greet'`）走的是**同一个函数**，
 *   所以这两处永远不会出现"两套问候口径"。
 */
export type GreetMode = 'time' | 'random';

/**
 * 可被某个**触发通道**自动播放的事件类别（2026-10-09 由单通道的 `StandbyEventKind`
 * 泛化而来 —— 面板「事件池」页现在有**三项同构**的多选，共用这一套取值域）。
 *
 * ★★ 唯一判据在 `dialogue.ts` 的 `resolveTriggerIntent` / `resolveTriggerKinds`
 *   （纯函数、可单测）；本类型只是它们的取值域。
 *
 * ## 三个类别的池（每类各有各的池）
 *
 * | 取值 | 面板 chips | 池来源 |
 * |---|---|---|
 * | `'chat'` | chat类 | `chat` 数组（没配时退回旧字段 `standby`） |
 * | `'greet'` | greet类 | `greet` 池（或旧时段表 `greeting`） |
 * | `'touch'` | touch类 | `touch` 数组 |
 *
 * ## ★★ 多选时是"并成一个大池随机"，不是"先挑一类再类内随机"
 *
 * 勾中的类别各自算一个池，再**拼成一个大池**（`dialogue.mergeKindPools`，按 actionId
 * 去重、按 `chat`→`greet`→`touch` 归一出池）⇒ **池内每条等概率**，
 * 类别之间按各自的条目数加权。
 * ⚠️ 因此 `['chat','touch']` 时"条目多的那一类更容易被抽到"是**预期行为**，不是 bug。
 *
 * ★ **唯一例外**：某个通道**只勾 `greet` 一类**时改走 `dialogue.pickGreetingEntry`
 *   —— 否则「问候触发方式」（按系统时间 / 随机，`greetMode`）会静默失效。
 *   缺省值之所以选 `greet`（见 `TriggerChannel`）正是为了让"回到壁纸按时段问候"保持不变。
 *
 * ⚠️ 可触发 ≠ 一定会播：该类别的池为空时会被整类剔除（`resolveTriggerKinds`），
 *   真正要播时还要过 `touch.ts` 的动作闸门（自动事件不打断正在演的动作）。
 *
 * ★ 用户在**右上角设置面板 →「事件池」页**改，落盘即进覆盖层 ⇒ 与 `config.json` 里写的值
 *   **同名同语义**，只是优先级更高；**重载生效**。
 */
export type TriggerEventKind = 'chat' | 'greet' | 'touch';

/**
 * 触发通道 —— 三个「事件入口」，每个入口各有一项「可触发的事件」多选（2026-10-09 新增）。
 *
 * | 取值 | 面板设置项 | config 字段 | 触发时机 | 缺省 | 触发时给的 `ActionSource` |
 * |---|---|---|---|---|---|
 * | `'standby'` | 长时间待机可触发的事件 | `standbyKinds` | 静置超过 `standbyIdleMs` | `['chat']` | `'standby'` |
 * | `'touch'` | 触摸可触发的事件 | `touchKinds` | 点中任一热区（**用户操作**） | `['touch']` | `'touch'` |
 * | `'resume'` | 回到壁纸可触发的事件 | `resumeKinds` | 载入后延迟 / 回到桌面 / 回到前台 / WE 暂停恢复 | `['greet']` | `'greet'` |
 *
 * ## ★★ 三个缺省值刻意各自不同 —— 合起来 = "升级后行为与改动前逐字相同"
 *
 *   - 待机 `['chat']` ⇒ 还原"配了 `subtitle.standby`（休闲待机 64004）就一定会播"的老行为
 *     （2026-09-30 那次"出厂什么都不播"的回归就是在这里修的）；
 *   - 触摸 `['touch']` ⇒ 点击只取 `touch` 池（= 被删掉的旧布尔 `greetInTouchPool:false` 的行为）；
 *   - 回到壁纸 `['greet']` ⇒ 四个自动时机仍只播问候（旧 `tryGreeting` 的唯一口径）。
 *
 * ## 被删掉的旧设置
 *
 * ⚠️ 旧布尔 `subtitle.greetInTouchPool`（面板「touch触发greet事件」）**已删除** ——
 *   它的语义（"点击也能随机到问候"）现在由**「触摸可触发的事件」勾上 greet 类**表达，
 *   而且不再只是布尔开关：勾了它还会与 touch 类并池（见 `TriggerEventKind`）。
 *
 * ★ 命名与 `touch.ts` 的 `ActionSource`（`'touch' | 'greet' | 'standby'`）**刻意不同**：
 *   那是"谁触发的"，这里是"哪个入口" —— 二者只是名字像，不要互相套用
 *   （例如 `'resume'` 通道给出的 `ActionSource` 是 `'greet'`，因为它是自动问候那一路）。
 */
export type TriggerChannel = 'standby' | 'touch' | 'resume';

/**
 * **事件族（EventFamily）与它的注册表** —— 一条念白属于哪个「事件族」
 * （2026-10-10 引入；**2026-10-15 改为注册表制**）。
 *
 * ## 为什么是注册表
 *
 * 事件族最初是为**誓约（婚纱）皮肤**引入的（2026-10-10）：游戏原表
 * `CfgSoulSpineActionControlTable[603]` 里同一条动作在婚前后走两个动画
 * （`SoulActionState` / `MarryActionState`），于是把念白按「誓约前 / 誓约后 / 普通」
 * 三族分开，让用户决定点击时允许触发哪些族。原始判据 = **「婚后这一位会不会换人」**
 * （不是动画名）：`MarryAction{1,2,3}` 替换 `TouchFeedback{1,2,3}`，
 * 婚后位 1/2/3 换播别的动作、4/5/6 原样沿用。
 *
 * ⚠️ 但**不是每张皮肤都有这套机制**（如 S9 阿丝娜时装：10 条念白全无誓约态）——
 *   把三族写死在代码里 ⇒ 非誓约皮肤也会看到一个凭空冒出的「誓约前/誓约后事件」，
 *   而且**再加事件族就得改引擎**。故改为**注册表制**：有哪些族、叫什么名字、
 *   缺省勾谁、谁是缺省族，全部由 `config.subtitle.eventFamilies` 声明
 *   （与 `config.wallpaperSettings` 同一套"config 声明即建 UI"的口径）。
 *
 * ## ★★ 2026-10-17 起：族承担**两种**彼此正交的职责
 *
 * | 职责 | 由谁消费 | 说明 |
 * |---|---|---|
 * | **候选闸门**（哪些念白能被抽到） | `subtitle.phases`（面板「事件族」多选） | **全局**（2026-10-17 起对所有入口生效；此前只作用于点击触摸、字段叫 `touchPhases`） |
 * | **动作族**（播哪一套动画名） | `subtitle.actionPhase`（面板「spine 动作族显示」单选） | **全局**，常驻 / 问候 / 待机 / 点击 / 序列都管 |
 *
 * 所以 **`matchSuffix` 的含义升级**：它原先只是"条目 → 族"的兜底判据，
 * 现在同时是**该族的动作变体后缀**（誓约后 = `"_marry"`，⇒ `greet` → `greet_marry`）。
 * ⇒ **带 `matchSuffix` 的族 = 可在「spine 动作族显示」里被选中的动作族**；
 *   不带的是纯分类族（如 `normal`）。选项列表因此**完全由配置决定**，引擎不留任何族名。
 *
 * ## 注册表项
 *
 * | 字段 | 必填 | 含义 |
 * |---|---|---|
 * | `id` | ✅ | 事件族 id —— 条目 `DialogueEntry.phase` 引用它。**自由字符串**，不再限定三种 |
 * | `label` | | 面板 / 档案里显示的**人话名**（如「誓约后事件」）。缺省回落成 `id` |
 * | `actionLabel` | | 「spine 动作族显示」那条单选里的**短名**（如「誓约后」）。缺省回落 `label` |
 * | `default` | | 面板**缺省勾选**（同时是 `subtitle.phases` 的缺省）。可标多个；都没标 ⇒ 只勾缺省族 |
 * | `fallback` | | **缺省族**（有且仅有一个）：条目未写 `phase` / 写了非法值时归入本族；也是**不换动画名的那一族**。都没标 ⇒ 取注册表第一项 |
 * | `matchSuffix` | | **动作变体后缀**：① 条目未写 `phase` 时用它判族；② `actionPhase` 指向本族时，作为"原动画名 + 本后缀"的换名规则。⚠️ 写了它 ⇒ 本族出现在「spine 动作族显示」的选项里 |
 * | `keyPrefix` | | **按事件键前缀归族**（2026-10-21）：如 `"custom:"` ⇒ `custom:*` 的事件缺省落本族。判定顺序 显式 `phase` → 本字段 → `matchSuffix` → 缺省族 |
 *
 * ## 条目 → 事件族的三段判据（`dialogue.resolveDialoguePhase`）
 *
 * ① 条目**显式 `phase`** 且是注册表里的 id ⇒ 就是它；
 * ② 否则看各族的 `keyPrefix`：事件键以该前缀开头 ⇒ 归入本族（先声明先赢）；
 * ③ 否则按注册表各族的 `matchSuffix` 匹配动画名（先声明先赢）；
 * ④ 都不中 ⇒ 归入**缺省族**。
 *
 * ## 誓约工程（S8/S6）怎么声明（示例口径，不是内置）
 *
 * ```jsonc
 * "eventFamilies": [
 *   { "id": "postMarry", "label": "誓约后事件", "actionLabel": "誓约后",
 *     "matchSuffix": "_marry", "default": true },
 *   { "id": "normal",    "label": "普通事件", "fallback": true, "default": true }
 * ],
 * "actionPhase": "postMarry",       // 「spine 动作族显示」= 誓约后（缺省）
 * "actionPhaseBaseLabel": "誓约前"   // 单选里"不换名"那一档的显示名
 * ```
 *
 * ⚠️ **不再有「誓约前事件」族**（2026-10-17 用户拍板）：婚前/普通是同一批候选，
 *   两者在游戏里本就共用 `TouchFeedback` 池，拆成两族只会让"可触发事件"那一行多一个
 *   语义重叠的勾。原先标 `preMarry` 的条目一律归 `normal`，于是：
 *
 * ```
 * 誓约前（actionPhase: ""）      → 池 = normal                    = 6 条（游戏 TouchFeedback）
 * 誓约后（actionPhase: postMarry）→ 池 = normal + postMarry        = 9 条（+ MarryAction）
 * ```
 *
 * ⚠️ 分类在工程侧完成（`_work_星语心恋/17_注入S8语音字幕.py`），**不是游戏原样**。
 * ⚠️ `dialogue.buildPool` / `mergeKindPools` 仍是族感知的（去重键 `actionId|phase`）
 *   —— 这是防御：万一某份 config 把同一条 `actionId` 分别标了两个族，不会静默丢一条。
 *
 * ## 空的与没写的
 *
 * | `subtitle.eventFamilies` | 结果 |
 * |---|---|
 * | **没配 / 非数组 / 数组里一个合法项都没有（拼错）** | 内置缺省 = **只有一族 `normal`（普通事件，且为缺省族，无 `matchSuffix`）** |
 * | **空数组 `[]`** | **本项目没有事件族机制**：面板不建「事件族」与「spine 动作族显示」两行、不按族筛、不换动画名 |
 * | 合法数组 | 原样归一（丢非法项、按 `id` 去重、保持声明顺序） |
 *
 * ⚠️ 空数组是**显式表达**（与 `standbyKinds` 的"空数组 = 全关"同一容错口径）；
 *   而"全是非法值"当作**没配**、退回内置缺省 —— 宁可降级也不要静默把机制关掉。
 */
export type EventFamily = {
  /** 事件族 id（条目 `phase` 引用的值）。**自由字符串** —— 想叫什么叫什么 */
  id: string;
  /** 面板 / 档案里显示的人话名。缺省回落成 `id` */
  label?: string;
  /**
   * 「spine 动作族显示」单选里的**短名**（如「誓约后」）。
   * 缺省回落 `label` —— 两个面板面的文案粒度不同（chips 行要「誓约后事件」，单选要「誓约后」）。
   */
  actionLabel?: string;
  /** 面板缺省勾选（可标多个；都没标 ⇒ 只勾缺省族） */
  default?: boolean;
  /** 缺省族（唯一）：条目未标族时归入本族；也是"不换动画名"的那一族。都没标 ⇒ 取首项 */
  fallback?: boolean;
  /**
   * **动作变体后缀**（两条用途，见类型说明）：
   * ① 条目未写 `phase` 时按它判族；
   * ② `actionPhase` 指向本族时，作为换名规则（`greet` + `_marry` = `greet_marry`）。
   * ★ **写了本字段 ⇒ 本族出现在「spine 动作族显示」的选项里**（引擎据此判定"这是动作族"）。
   */
  matchSuffix?: string;
  /**
   * **按事件键前缀归族**（2026-10-21）：事件键以该前缀开头的条目，未写 `phase` 时归入本族。
   *
   * 典型用法 = "给某一类来源一个缺省族"，免得每条都手写 `phase`：
   *
   * ```jsonc
   * { "id": "custom", "label": "自定义事件", "default": true, "keyPrefix": "custom:" }
   * ```
   *
   * ⇒ 所有 `custom:*` 事件默认落「自定义事件」族；节日类用显式
   * `"phase": "festival"` 覆盖（**显式 phase 永远优先于前缀**）。
   *
   * 判定顺序：显式 `phase` → `keyPrefix` → `matchSuffix` → 缺省族。
   * 前缀是**来源声明**（作者写的事件键就带着它），比"动画名后缀"这种启发式更硬，
   * 所以排在 `matchSuffix` 之前。**不带 `keyPrefix` 的族不参与这一步**。
   *
   * ⚠️ 前缀不做合法性校验（`"custom"` 漏冒号也会匹配 `custom:xxx`）；
   *   多个族声明同一前缀时**先声明先赢**（与 `matchSuffix` 同一条口径）。
   */
  keyPrefix?: string;
};

/**
 * **事件族 id** —— 条目 `DialogueEntry.phase` 引用的值。
 *
 * ⚠️ 2026-10-15 由写死的联合类型 `'preMarry' | 'postMarry' | 'normal'` 放宽为
 * **自由字符串**：合法性只由 `config.subtitle.eventFamilies` 注册表判定（见 `EventFamily`）。
 * 引擎里**不再有任何内置族名**，也不再限定"誓约前/誓约后/普通"这几种。
 */
export type TriggerPhase = string;

/**
 * 念白字幕气泡配置。
 *
 * ## 样式出处
 *
 * 复刻对象是 `soulspinecell.prefab` **内嵌**的 `CvUIFrame`（不是独立模板
 * `ui/common/cvuiframe.prefab` —— 两份结构完全不同）。结构：
 *
 * ```
 * CvUIFrame     size=(420,150)
 * └ Talk        UISizeAdapter Min(260,60) Max(1700,750)  ← 气泡本体尺寸区间
 *   ├ Image_02  stretch sizeDelta=(-10,-16)  ← 第二层，内缩后再叠一层
 *   ├ Image_01  stretch sizeDelta=(0,0)      ← 第一层，满铺
 *   └ Text      sizeDelta=(-50,0) 横向 stretch
 *               白字 FontSize=20 / MiddleLeft / RichText / LineSpacing=1.05
 *               + ContentSizeFitter(纵向 PreferredSize)  ← 纵向随文字撑高
 * ```
 *
 * 底图 sprite = `MainUI_MainUI_Frame_01`（542×66，`m_Border=(65,25,65,25)`，
 * 纯黑 + alpha 102）。**两层叠加**后内区不透明度 = `1-(1-0.4)² = 0.64`、
 * 外圈仅 0.4 ⇒ "内深外浅"的那圈细边就是成品看到的框。
 *
 * ## 尺寸口径
 *
 * 所有"设计单位"（`minWidth` / `fontSize` / `paddingX` …）都是**游戏 750 高画布**下的值，
 * 渲染时统一乘 `视口高 / referenceHeight`。九宫格 `border` 同理按此比例缩放
 * （Unity 里 sprite border 是不随 CanvasScaler 缩放的，但壁纸要的是"复刻 750 高下的观感"，
 * 所以这里**刻意选择等比缩放**，保证任何窗口尺寸下观感一致）。
 */
export type SubtitleConfig = {
  /** 是否启用字幕气泡（缺省 **true**；false ⇒ 只播动作、不出字幕） */
  enabled?: boolean;
  /**
   * 气泡**背景皮肤**的完整配置（2026-09-20 新增）。
   *
   * ⚠️ 顶层 `image` / `border` / `innerInset` **仍被读取**（`skin` 缺失或字段缺省时回退到它们），
   * 但新配置请统一写在 `skin` 下 —— 三种模式共享同一组几何参数，分散在两个层级容易改漏。
   */
  skin?: SubtitleSkinConfig;
  /** 九宫格底图文件名（相对 `assets/`）。⚠️ 已并入 `skin.image`，保留兼容 */
  image?: string;
  /**
   * 九宫格边距，**源图像素**，顺序与 Unity `m_Border` 的 Vector4f 一致：
   * `(left, bottom, right, top)`。★ 顺序照抄 Unity，转换到 CSS 时由代码翻。
   * ⚠️ 已并入 `skin.border`，保留兼容
   */
  border?: { left: number; bottom: number; right: number; top: number };
  /**
   * 第二层底图相对第一层的内缩量（Unity `sizeDelta=(-10,-16)` 的一半：
   * 水平各内缩 5、垂直各内缩 8）。外圈那 5/8px 只有一层 ⇒ 形成"内深外浅"的框。
   * ⚠️ 已并入 `skin.innerInset`，保留兼容
   */
  innerInset?: { x: number; y: number };
  /** 气泡水平锚点（视口归一化 0~1）。0.42 = 画面偏左。
   *  ⚠️ 仅 `position: "custom"`（或缺省）时生效；`game` / `bottom` 用各自预设。 */
  anchorU?: number;
  /** 气泡**底边**的垂直位置（视口归一化 0~1）。0.90 = 距底部 10%。
   *  ⚠️ 仅 `position: "custom"`（或缺省）时生效；`game` / `bottom` 用各自预设。 */
  anchorV?: number;
  /**
   * 气泡位置预设（2026-09-23 新增，与 `anchorU/anchorV` 三选一）：
   *
   * - `"game"`（**推荐 / 本包缺省**）：复刻游戏实录位置 —— **以用户游戏截图实测反推**
   *   （1920×864 两次台词框位置一致：中心 u=0.5461、底边 v=0.1875，气泡在角色脚踝旁）。
   *   解包静态值只能给"相对 cell"的偏移（`CvUIFrame.ap=(-312,175)`），其绝对值对不上实测，
   *   两处原因（2026-09-24 查证）：①`Talk` 相对容器的锚定按 prefab 数字推导会差 145px
   *   （`anchor(0.5,1.0)` 按"父底边"代入才与实测差 5px）；②**cell 在页面里的摆放**
   *   （`SoulSpineCell.anchoredPosition`）从未解出，水平差 78px 出自这里。
   *   （旧推测"`RefreshPos` 运行时再偏移"已排除：反汇编显示它带 nil 守卫，而调用链
   *   `SoulSpineCell:Init` 无参 → `RefreshView` 透传 → 实参 nil ⇒ 不改位置。）
   *   故实测值分解为 `charAnchor(0.7753,0.176)` + `gameOffset(-389.6,+8.6)`
   *   （分母 = **解包画幅 1700×750**，不是 UI 的 CanvasScaler ref 1334×750）。
   *   换算公式见 `voiceBubble.ts` 的 `resolveAnchor`（结果=固定视口百分比）。
   *   ⚠️ **自由取景（关闭自适应 `fitAdaptive:false`）下无法应用**：游戏位置绑定设计画布
   *   内的角色锚点，自由取景平移/缩放后投影不可靠 ⇒ 运行时降级回退为底部字幕条
   *   （`u=0.5, v=1-bottomMargin`），设置面板会显示提示。`bottom` / `custom` 不受影响。
   * - `"bottom"`：底部居中（u=0.5、底边 v=0.90，= 代码缺省口径）。
   * - `"custom"`：沿用 `anchorU` / `anchorV`（改动前的行为，本包旧值 0.42/0.90 即"底部偏左"）。
   *
   * 缺省 `"custom"`（不写该字段 = 旧行为，老 config 不受影响）。
   */
  position?: 'game' | 'bottom' | 'custom';
  /**
   * `position: "bottom"`（**底部字幕条**）专属：气泡的**最大**宽度占视口宽比例。缺省 **0.9**。
   *
   * ⚠️ 语义（2026-09-25 定案）：气泡宽度**跟随文本**（`fit-content`），**不锁定**；
   * 本值只是折行上限 —— 短文本时气泡收窄，长文本到该比例才折行。
   * （早先版本曾把宽度锁成固定 90% 视口宽，短文本两侧大片空白，已废。）
   */
  bottomWidthRatio?: number;
  /**
   * `position: "bottom"` 专属：气泡底边距屏幕底部的距离（视口归一化，缺省 **0.1** = 10%）。
   * 换算：锚点 `anchorV = 1 - bottomMargin`。想让字幕更贴近屏幕底边就调小。
   */
  bottomMargin?: number;
  /**
   * `position: "game"` 的微调参数：可见气泡**底边**相对**角色锚点**的偏移，
   * 单位 = **解包画幅 1700×750 的设计 px**（y 向上为正）。
   *
   * ⚠️ 分母是 **1700×750**（美术/壁纸设计画幅），**不是** UI 的
   * `CanvasScaler.ref = 1334×750` —— `CvUIFrame` 挂在角色 cell 上，按美术画幅归一。
   * 缺省 = **实测反推值** `{ x: -389.6, y: 8.6 }`（来源与取舍见 `position` 注释；
   * x 吸收了"cell 页面摆放"这一未解出偏差，y≈0 实证 `RefreshPos` 运行时再偏移）。
   * 归一化结果即**固定视口百分比**（画幅自适应下不随窗口比例漂移）。
   * 觉得位置不对时**只改这里**（免重建），不必动代码。
   */
  gameOffset?: { x: number; y: number };
  /**
   * `position: "game"` 的基准点：**角色锚点**（游戏 `SoulSpineCell` 挂载点，即
   * Spine 骨架 `Point_Root`）在本壁纸视口中的归一化坐标。
   *
   * ★ **坐标系：u 从左、v 从底**（几何直觉，与画布 y 同向）—— 注意与 frame 消费的
   * `anchorV`（距顶比例）相反，`resolveAnchor` 会做一次翻转。
   * 缺省 `{ u: 0.7753, v: 0.176 }` —— 由骨架挂载 `Point_Root` 画布坐标 (434, −243)
   * （画布 1700×750、原点居中、相机横移 cameraX=−33.96）换算：
   * `u = 0.5 + (434 + 33.96)/1700`、`v = 0.5 − 243/750`。
   * 改了场景摆位才需要同步改这里。
   */
  charAnchor?: { u: number; v: number };
  /**
   * 气泡宽度上限（占视口宽比例）。
   *
   * ⚠️ **已由 `wrap` 取代**，保留仅为向后兼容（`wrap.viewportRatio` 缺失时读它）。
   * 新配置请用 `wrap`。
   */
  maxWidthRatio?: number;
  /**
   * 自动换行阈值的算法。缺省 = `{ mode: 'viewport', viewportRatio: 0.72 }`（= 旧行为）。
   */
  wrap?: SubtitleWrapConfig;
  /** 最小宽度（设计单位） */
  minWidth?: number;
  /** 最小高度（设计单位） */
  minHeight?: number;
  /** 字号（设计单位） */
  fontSize?: number;
  /** 行距倍率（= Unity `lineSpacing` 1.05） */
  lineSpacing?: number;
  /** 文字左右内边距（设计单位，= Text 的 sizeDelta.x/2 = 25） */
  paddingX?: number;
  /**
   * 文字**上下**内边距（设计单位）。缺省 **20**（≈ 游戏 1 行气泡的纵向内缩）。
   *
   * ★ 历史教训：`voiceBubble.ts` 早期只给 `paddingX`、上下写死 0 ⇒ 3~4 行文本时
   * 文字直接贴住黑底上下边、上下留白几乎为零。本字段补上纵向呼吸空间。
   */
  paddingY?: number;
  /**
   * 文字水平对齐。`game` / `custom` 缺省 `left`（贴合游戏 `MiddleLeft`）；
   * `bottom`（字幕条）缺省 `center`。可用本字段强制覆盖。
   */
  textAlign?: 'left' | 'center';
  /** 淡入/淡出时长（毫秒） */
  fadeMs?: number;
  /** 设计基准高度：一切"设计单位"× `视口高 / 本值` */
  referenceHeight?: number;

  /* ── 语音 ────────────────────────────────────────────── */

  /** 语音播放配置。缺省 = 启用、音量 1.0、目录 `./assets/voice/` */
  audio?: SubtitleAudioConfig;

  /* ── 数据 ────────────────────────────────────────────── */

  /**
   * 念白条目总表 —— **历史字段，2026-10-19 起已退场**。
   *
   * 事件的唯一来源是 `assets/events.jsonc`（`src/eventsFile.ts`）；引擎完全不读这个字段。
   * 保留类型定义只为两件事：迁移器（`scripts/migrateEvents.ts --to-file`）要从这里读一次，
   * 以及老 config 的 type-check 不会炸。**新工程不要再写它。**
   */
  dialogues?: DialogueEntry[];

  /**
   * ═══════ 三条「可触发事件」列表（2026-10-08 起统一为**数组**）═══════
   *
   * **"哪些事件可能被触发"的唯一真相就在这三个数组里**（不再是"单条 id + 代码里的 if"），
   * 用户可以自由增删 —— 例如下面这份抄自游戏 `CfgSoulSpineActionControlTable`：
   *
   * ```json
   * "greet": [64001, 64002, 64003],
   * "chat":  [64004],
   * "touch": [64005, 64006, 64007, 64008, 64009, 64010]
   * ```
   *
   * 想多一条候选就在数组里加一个 actionId，**不需要重建 bundle**。
   * 三条列表的元素都必须是 `dialogues` 里存在的 actionId —— 找不到的 id 会被
   * **静默跳过**（见 `dialogue.buildPool` 的注释），所以写错一个数字只会"少一条候选"，
   * 不会让整类事件失效。
   *
   * | 列表 | 触发时机 | 取条方式 |
   * |---|---|---|
   * | `greet` | 「回到壁纸可触发的事件」勾了 greet类（缺省）时的四个自动时机 | 由 `greetMode` 定：按时段下标 或 随机 |
   * | `chat` | 待机 / 触摸 / 回到壁纸 三个入口里任意一个勾了 chat类 | 池内随机 |
   * | `touch` | 「触摸可触发的事件」勾了 touch类（缺省）；待机/回到壁纸也可勾 | 池内随机 |
   *
   * ⚠️ 三条列表**互不排斥**：同一个 actionId 写进多个列表完全合法（例如把 64005
   *    同时放进 `touch` 和 `chat`）；**并池时的去重**在 `dialogue.mergeKindPools` 里做，
   *    这里按用户写的原样保留。
   */
  /**
   * **问候（greet）事件池**。`greetMode==='time'` 时按下标对位时段，详见上面的表格。
   *
   * ⚠️ **空数组视同没配** ⇒ 退回旧时段表 `greeting`（判据 `dialogue.resolveGreetSource`，
   * 与 `chat: []` 退回 `standby` **同一口径**）—— 照抄 `config.example.json` 的空数组
   * 不该把整类问候静默关掉。
   *
   * ★ 2026-10-18 起元素可以是 `EventKey`（`"custom:goodnight"`）。
   * ⚠️ 迁移完成后本键**应当删除**（池由条目自己的 `on`/`kind` 派生，PLAN §0 #12）。
   */
  greet?: EventKeyInput[];
  /**
   * **聊天（chat）事件池** —— 「长时间无互动」到点后可触发的那些念白。
   *
   * ★ 2026-10-08 由旧的单值字段 `standby` 升级为数组：**"待机该说什么"从此由用户说了算**。
   */
  chat?: EventKeyInput[];
  /** **触摸（touch）事件池**：命中热区时从这里**随机**取一条（动作+字幕同源，天然配套） */
  touch?: EventKeyInput[];

  /** 播放动作事件时的触摸反馈策略（缺省 `'legacy'` = 旧版行为）。详见 `TouchFeedbackMode` 的表格 */
  touchFeedbackMode?: TouchFeedbackMode;
  /** 问候事件的取条方式（缺省 `'time'`）。详见 `GreetMode` 的表格 */
  greetMode?: GreetMode;

  /**
   * ⚠️ **旧口径**：按时段映射的问候 actionId（如 `{morning:64001,...}`）。
   *
   * 已被 `greet` 数组取代 —— 保留仅为向后兼容：**没配 `greet`、或 `greet` 是空数组**时
   * （判据见 `dialogue.resolveGreetSource`），由 `dialogue.normalizeGreetIds` 按
   * `SLOT_ORDER` 顺序把这里的值摊平成数组，旧 config 的行为逐字不变。
   * **新配置请一律用 `greet` 数组。**
   */
  greeting?: Partial<Record<DialogueSlotKey, number>>;
  /** 问候时段分界（小时）。缺省见 `dialogue.ts` 的 `DEFAULT_TIME_RANGES` */
  greetingRanges?: Partial<Record<DialogueSlotKey, DialogueTimeRange>>;
  /** 加载完成后延迟多久尝试播问候（毫秒；同时用于"回到桌面"信号的去重窗口基准） */
  greetingDelayMs?: number;
  /**
   * 待机阈值：空闲多久没交互就触发一次「待机自动播放」（毫秒）。缺省 **25000**。
   *
   * 到点后播哪几类事件由 **`standbyKinds`** 决定（见该字段）；**三类共用一个阈值**
   * （面板上是同一个滑块「待机触发事件时长」）。
   *
   * ★ 用户可在壁纸右上角「设置 → 事件触发 → 待机触发事件时长」里改（以秒为单位，5~300 秒），
   * 落盘后经 `settingsStore.applyOverrides` 覆盖本字段并**重载生效**。
   */
  standbyIdleMs?: number;
  /**
   * **事件族注册表** —— 本项目有哪些事件族（2026-10-15 起由写死的三族改为**注册表制**）。
   *
   * ★★ **没配** ⇒ 内置缺省**只有一族 `normal`（普通事件）** ⇒ 非誓约皮肤看不到
   *   「誓约后事件」，也**不会出现「spine 动作族显示」那一行**；誓约工程（如 S8/603）
   *   在这里显式声明即可（示例见 `EventFamily` 的注释）。
   * ⚠️ 显式写**空数组 `[]`** = 本项目**没有**事件族机制 ⇒ 面板不建那两行、不按族筛、不换动画名。
   *
   * ★ 各族的 `default` / `fallback` / `matchSuffix` / `actionLabel` 语义、
   *   以及"条目 → 族"的三段判据，全部见 `EventFamily`。
   * ★ 面板：「设置 → 事件池 → 事件族」只在注册表非空时出现。
   */
  eventFamilies?: EventFamily[];
  /**
   * **当前显示的动作族（单选）** —— 面板「事件池 → spine 动作族显示」（2026-10-17 新增）。
   *
   * 取值 = `eventFamilies` 里某个**带 `matchSuffix` 的族**的 id，或 `""`（= 不换名）。
   * 它管的是"**播哪一套 spine 动画**"，与"哪些念白能被抽到"（`phases`，全局闸门）**正交**：
   *
   * | 通道 | 受本字段影响 |
   * |---|---|
   * | 常驻 idle | ✔ `idle` → `idle_marry`（骨架确有该动画才换） |
   * | 问候 / 待机 / 点击 / 常驻序列 | ✔ 每条按 `phaseAnimations` → `matchSuffix` 的顺序换名 |
   * | 念白文本 / 语音 / actionId | ✘ **完全不变**（游戏侧 CV 也不分誓约前后） |
   * | 候选池成员 | ✔ 属**别的动作族**的条目在本状态下**不进池**（`isEntryVisibleInPhase`） |
   *
   * ★★ **缺省（本字段没配时）= 注册表里第一个带 `matchSuffix` 的族**；都不带 ⇒ `""`
   *   ⇒ 非誓约工程与改动前逐字相同。要显式表达"不换名"，写 `""`（空串，不是省略）。
   *
   * | 誓约工程 | 婚前 | 婚后 |
   * |---|---|---|
   * | `actionPhase` | `""` | `"postMarry"` |
   * | 点击池 | `normal` = **6** 条（游戏 TouchFeedback） | `normal + postMarry` = **9** 条 |
   * | 动画名 | `greet` / `chat` / `touch1` … | `greet_marry` / `chat2_marry` / `touch1_marry` … |
   *
   * ⚠️ **保存后重载生效**（池与 idle 都是开机一次性构造的，与 `phases` 同一口径）。
   * ⚠️ 引擎里**没有** `"preMarry"` / `"postMarry"` 这些字面量 —— 选项全部由注册表推导
   *   （`dialogue.buildFamilyRegistry` 的 `actionIds`），未来加自定义动作族只需改 config。
   */
  actionPhase?: TriggerPhase;
  /**
   * 「spine 动作族显示」里**"不换名"那一档的显示名**（缺省 `'默认'`）。
   *
   * 誓约工程写 `"誓约前"` ⇒ 单选呈现 `[誓约前 | 誓约后]`。
   * ★ 之所以要一个字段：引擎不该内置"誓约前"这种业务词 —— 自定义动作族工程里
   *   这一档的含义完全可能是「原皮肤」而不是「誓约前」。
   */
  actionPhaseBaseLabel?: string;
  /**
   * **事件表校验严格度**（`'off' | 'warn' | 'strict'`，缺省 `'warn'`）。见 `EventValidateMode`。
   *
   * ★ 缺省 `'warn'`：用户自己改坏 config 时只在档案/控制台提示，**不整体静默** ——
   *   壁纸是"看的东西"，因为一条台词写错就整块不出声是更差的结果。
   * ★ 作者期 / CI 用 `'strict'`（或离线 CLI 的 `--strict`）：`reject` 真的不播。
   */
  validate?: EventValidateMode;
  /**
   * **长时间待机可触发的事件（多选）**——`TriggerEventKind` 的子集，通道 `'standby'`。
   *
   * ★★ **缺省（本字段没配时）= `['chat']`**：还原"配了 `standby` 就一定会播"的老行为，
   *   也修掉 2026-09-30「出厂两个开关都关 ⇒ 待机什么都不播」的回归。
   * 取值域、并池口径、可用性判据与**空数组 = 显式全关**，见 `TriggerEventKind` 注释。
   *
   * ★ **旧口径（兼容输入）**：本字段缺席时，由下面两个布尔推导 —— 见
   *   `dialogue.resolveTriggerIntent`。旧 config 因此**行为逐字不变**（外加还原 `chat`）。
   */
  standbyKinds?: TriggerEventKind[];
  /**
   * **触摸可触发的事件（多选）**——`TriggerEventKind` 的子集，通道 `'touch'`。
   *
   * 触发时机 = **点中任一触摸热区**（用户操作，`ActionSource = 'touch'`，
   * 所以它会按「播放动作时点击」那一档去打断/排队/忽略）。
   *
   * ★★ **缺省（本字段没配时）= `['touch']`** ⇒ 点击只从 `touch` 数组里随机取，
   *   与改动前完全一致（= 被删掉的旧布尔 `greetInTouchPool:false`）。
   *   想要"点角色也能触发问候"就勾上 **greet类** —— 此时 greet 池与 touch 池**并池随机**
   *   （按条目数加权），这正是旧 `greetInTouchPool:true` 的行为。
   *   勾 **chat类** 是新增能力：点击也能随机到闲聊那几条。
   *
   * ★ 面板：「设置 → 事件池 → 触摸可触发的事件」；**保存后重载生效**
   *   （触摸池是 `createTouchController` 开机一次性构造的）。
   */
  touchKinds?: TriggerEventKind[];
  /**
   * **允许触发的「事件族」（多选）** —— [`eventFamilies`] 注册表 id 的子集。
   *
   * ## ★★ 2026-10-17 起：**对所有入口生效**（全局闸门）
   *
   * 面板里叫「事件族」（此前叫「事件族（仅点击触摸）」，字段也因此叫 `touchPhases`）。
   * 现在它是一道**全局闸门**，与入口无关：
   *
   * | 勾选 | 结果 |
   * |---|---|
   * | 勾了若干族 | **待机 / 点击 / 回到壁纸 / 常驻序列**都只从这些族取条 |
   * | **一项都不勾**（`[]`） | **所有池为空** ⇒ 档案里没有任何事件行，任何通道都不触发 |
   * | 没配 | 注册表的缺省勾选（标 `default` 的那些；都没标 ⇒ 缺省族） |
   *
   * 与各通道的类别多选（`standbyKinds` / `touchKinds` / `resumeKinds`）是 **AND**：
   *   ① 先按本字段把候选**筛成勾中的族**；
   *   ② 再在勾中的 `chat类 / greet类 / touch类` 里按 `mergeKindPools` 并池随机。
   * 与 [`actionPhase`]（动作族）也是 **AND**：动作族管"播哪套动画名 + 本状态是否存在这条"，
   *   本字段管"用户允不允许这一族"。
   *
   * ⚠️ 与 `*Kinds` 同一容错口径：写了数组但**一个合法值都没有**（拼错）⇒ 当作"没配"退回缺省；
   *   但**空数组是合法的显式表达**（= 全部关掉），绝不退回。
   * ⚠️ **注册表为空**（本项目无事件族机制）⇒ 不按族筛，`[]` 也不影响任何池。
   * ⚠️ **保存后重载生效**（池是开机一次性构造的）。
   */
  phases?: TriggerPhase[];
  /**
   * ⚠️ **旧字段（2026-10-17 改名前的名字）** —— 只在 `phases` **缺席**时被读取。
   *
   * 改名原因：它当年只作用于点击触摸，现在对所有入口生效，`touchPhases` 这个名字会说谎。
   * 兼容口径见 `dialogue.resolvePhases`：**`phases` 给了就完全以它为准**（含空数组），
   * 没给才读本字段 ⇒ 老 config 与老 localStorage 覆盖层**照常生效**。
   *
   * ★ 新写的配置**一律用 `phases`**；本字段只为"老存档不炸"而留，不要再往它里面写。
   */
  touchPhases?: TriggerPhase[];
  /**
   * **回到壁纸可触发的事件（多选）**——`TriggerEventKind` 的子集，通道 `'resume'`。
   *
   * 触发时机 = **四个自动信号**（`ActionSource = 'greet'`，自动事件一律不打断正在演的动作）：
   *   ① 壁纸载入后延迟 `greetingDelayMs`；② 页面重新变为可见（"回到桌面"）；
   *   ③ 窗口重新获得焦点；④ Wallpaper Engine 暂停后恢复且离开 ≥ 15 秒。
   *   ⚠️ ②③ 在 WE 里默认收不到（桌面壁纸窗口常驻"可见"），属零成本的尽力而为；
   *      ④ 要求用户在 WE 里把「其他应用全屏/最大化时」选成**暂停**。
   *   相邻两次触发至少间隔 5 秒（`index.ts` 的 `GREETING_DEDUPE_SEC`）——
   *   几个信号常在同一时刻接连到来，没有这层会"一句话连播三遍"。
   *
   * ★★ **缺省（本字段没配时）= `['greet']`** ⇒ 与改动前逐字一致（只播问候，
   *   取条方式仍由 `greetMode` 决定）。勾 chat类 / touch类 是新增能力。
   */
  resumeKinds?: TriggerEventKind[];
  /**
   * **回到壁纸时重置播放状态**（2026-12-18，TODO §1.4 N2）。缺省 **false**。
   *
   * - `false`（缺省）：保持"从暂停处续播"——BGM / 语音记账 `currentTime`，
   *   恢复后继续播；当前动作/队列不被打断。
   * - `true`：页面重新可见、窗口重新获得焦点、WE 取消暂停等恢复入口统一执行一次
   *   "重置"：
   *   - 取消当前动作与排队事件（`touchController.reset()`），常驻序列回到起点；
   *   - 立即收起字幕气泡、停止当前语音并清掉待播/降级链（不补播旧队列）；
   *   - BGM 回到 `currentTime = 0` 从头播放；
   *   - 重置待机计时（`lastActivityAt`）与动作/队列状态；
   *   - **保留首次进入的自动问候规则**（启动延迟 `greetingDelayMs` 的 boot 问候计时器
   *     不受影响，仍按原规则触发；问候去重/冷却/配额历史不清空）。
   *
   * 面板：「设置 → 事件触发 → 回到壁纸时重置播放状态」；保存后重载生效。
   * ★ 与「回到壁纸可触发的事件」（`resumeKinds`）无关：即使 `resumeKinds: []`，
   *   开启本项仍会在三个恢复入口重置播放。
   */
  resetOnResume?: boolean;
  /**
   * ⚠️ **旧口径**：「休闲待机」那一条念白的 actionId（S9 = 64004）。已被 `chat` 数组取代。
   *
   * 保留仅为向后兼容：**没配 `chat` 时**，`dialogue.resolveChatIds` 会把它当成
   * `chat` 池的唯一一条（旧 config 行为逐字不变）。**新配置请一律用 `chat` 数组。**
   */
  standby?: number;
  /**
   * ⚠️ **旧口径**（兼容输入）：待机到点是否也自动触发「问候」（greet）事件。
   *
   * 已被 `standbyKinds` 数组取代 —— **只在本字段缺席时**由 `resolveTriggerIntent` 读取：
   * `true` ⇒ 往意向里追加 `'greet'`（取条方式由 `greetMode` 决定，与"回到壁纸"那一路
   * 共用同一个 `pickGreetingEntry` 和 5 秒去重窗口）。
   * ⚠️ 旧口径下 `'chat'` **恒在**，所以本字段为 `false` **不会**把待机闲聊一起关掉。
   * **新配置请一律用 `standbyKinds`。**
   */
  standbyGreetEnabled?: boolean;
  /**
   * ⚠️ **旧口径**（兼容输入）：待机到点是否也自动触发「触摸」（touch）事件。
   *
   * 已被 `standbyKinds` 数组取代 —— **只在本字段缺席时**读取：`true` ⇒ 追加 `'touch'`
   * （池 = `touch` 数组）。
   * **新配置请一律用 `standbyKinds`。**
   */
  standbyTouchEnabled?: boolean;
};

export type ActionAnimation = {
  animationName: string;
  boneName: string;
  maxFollowDistance: number;
};

type MeshConfig = {
  scale: number;
  position: {
    x: number;
    y: number;
    z: number;
  };
};

export type SpineMeshConfig = MeshConfig & {
  type: 'spine';
  skeletonFileName: string;
  jsonFileName: string;
  atlasFileName: string;
  animationName: string;
  cursorFollow?: ActionAnimation;
  cursorPress?: ActionAnimation;
  /**
   * **水平镜像**（缺省 false）—— 复刻 Unity UI 的 `localEulerAngles.y = 180°`。
   *
   * 为什么需要它：`Freesia_S6_Background` 的 `Layer_04` 挂了**两份同一个骨架**
   * （`Bg_02` @(-558,-250) 与 `Bg_03` @(603,-228)），第二份靠绕 Y 轴 180° 镜像。
   * 一个 SpineMeshConfig 只能加载一份骨架，所以必须由 config 声明"这一份要镜像"。
   *
   * 实现 = 给承载 mesh 的父节点设 `scale.x = -1`（绕该 mesh 自身原点镜像，
   * 与 Unity 绕节点 pivot 转 180° 等价）；骨架内部数据一个字不动 ⇒ 不影响任何既有行为。
   */
  flipX?: boolean;
  /**
   * Spine 组件（`SkeletonGraphic` / `SkeletonAnimation`）的播放速率 `timeScale`（缺省 1）。
   *
   * 来源：prefab 组件字段 `timeScale`（解码器导出为 `time_scale`），投影时仅在非 1 时写入。
   * 典型用途：游戏背景骨架用慢放（如 Silenus_S2 `Bg_03` = 0.005，`Bg_04` = 0.2）驱动云层，
   * 若缺省按 1 播放会导致云速快 200 倍。作用于 `skeletonMesh.state.timeScale`。
   */
  timeScale?: number;
  /**
   * **这一层是不是「角色骨架」**（缺省 = 由启发式判定）。
   *
   * ## 它决定什么
   * 只有"角色骨架"才会：挂**触摸控制器**（点击热区 → 播动作 + 字幕 + 语音）、
   * 往 `animationDurations`（动画名 → 时长）里写、并接管**常驻动作序列** `idleSequence`。
   *
   * ## 为什么需要显式声明（2026-10-13 蝶语吟花踩到）
   * 原判据是纯启发式 —— `touchNames = 骨架里除 animationName 外的动画；isCharacter = touchNames.length > 0`
   * （见 `index.ts`）。这对"挂件骨架只有一个动画"成立，但**挂件只要多带一个动画就会被误判成角色**：
   * `SoulDress_Freesia_06_BJ_04.skel` 有 `['idle','idle2']` ⇒ `touchNames=['idle2']` ⇒ 被当成角色，
   * 于是**后遍历到的挂件把 `animationDurations` 整张表覆盖成 `{idle, idle2}`、
   * 并抢走 `touchController`** ⇒ 触摸/问候/待机全部静默失效（点了没反应、也不报错）。
   *
   * ⇒ 显式字段把"谁是角色"从猜测变成声明。**缺省不写 ⇒ 仍走原启发式**，
   *   老工程（S8/S9）行为逐字不变。
   *
   * ⚠️ 一个工程里**应当只有一层写 `true`**（引擎侧只有一份 `touchController` /
   *   一份字幕气泡）。多层写 `true` 时后者会覆盖前者的读数（用户点击仍各自生效），
   *   属于未支持用法。
   */
  isCharacter?: boolean;
  /**
   * **动作动画跟随角色骨架**（缺省 false，2026-12-20）。
   *
   * 有些皮肤的前景/挂件骨架（如 Colcher_S2 的 `SoulDress_Colcher_Grass`）自带与
   * 角色同名、同时长的动作动画（`greet`/`chat`/`touch1`/`touch2`），游戏里它们会
   * 随角色动作一起切换；引擎此前只给 `isCharacter` 骨架挂控制器，这类骨架永远
   * 只播 idle。置 `true` 后主骨架每次开始/结束动作时，本骨架会同步播放同名动画
   * （骨架里没有该名则忽略）并回到自己的常驻动画。
   */
  syncWithCharacter?: boolean;
};

/**
 * Unity UI `Image.Type = Sliced`（九宫格）的切片几何。
 *
 * `left/right/bottom/top` 是与 `width/height` 同一世界单位的固定边框尺寸
 * （已乘 Image 节点世界缩放）；`uLeft/uRight/vBottom/vTop` 是纹理 UV 分界
 * （Sprite border px / m_Rect 尺寸，0..1）。四边固定、中间拉伸。
 */
export type TextureSliceConfig = {
  left: number;
  right: number;
  bottom: number;
  top: number;
  uLeft?: number;
  uRight?: number;
  vBottom?: number;
  vTop?: number;
};

/**
 * Unity UI `Mask` / `RectMask2D` 的矩形裁剪区域（世界单位，2026-12-23）。
 *
 * `cx/cy` = 遮罩中心（该贴图层 z 平面上的世界坐标）；`halfW/halfH` = 半宽/半高；
 * `rotation` = 遮罩绕中心的世界 Z 旋转（度，同 `rotation`/`zdeg` 方向）。
 * 片元只保留落在该（可旋转）矩形内的部分；用于 Akaset_S5 电视屏内的云层滚动裁剪。
 */
export type TextureClipRect = {
  cx: number;
  cy: number;
  halfW: number;
  halfH: number;
  rotation?: number;
};

/**
 * Unity NGUI `TweenPosition` 的解码结果（2026-12-23）。
 *
 * 贴图层从 `config.position` 出发，在 `duration` 秒内匀速位移 `(dx, dy)` 世界单位。
 * `style` = NGUI `UITweener.Style`：0 Once / 1 Loop / 2 PingPong（缺省 1）。
 * `delay` = 起始延迟（秒，可省略）。实现见 `TextureAnimator.update`。
 */
export type TextureMotionConfig = {
  dx: number;
  dy: number;
  duration: number;
  style?: number;
  delay?: number;
};

export type TextureMeshConfig = MeshConfig & {
  type: 'texture';
  width: number;
  height: number;
  textureFileName: string;
  tilesHorizontal: number;
  tilesVertical: number;
  numTiles: number;
  tileDisplayDuration: number;
  /**
   * 该层是「黑遮幅」，值为它贴在可视窗口的哪一边（游戏 `Layer_05_Limit` 的 4 条）。
   *
   * 遮幅的职责是**盖住超出「设计画幅」的部分**：
   * - 游戏按高取景 ⇒ 纵向恒 = 设计高、永不超出 ⇒ **上下两条永不显示**；
   * - 超宽屏（A > 1700/750 ≈ 2.267）横向超出 ⇒ **左右两条生效**（这才是它们存在的意义）。
   *
   * ## 为什么需要这个字段（2026-10-12 修）
   *
   * 壁纸侧的 `'width'` 基准把「可见宽」锁成设计宽，于是**纵向**随视口比例被放大：
   * `可见高 = 1700 / A`。视口比设计画幅窄时（16:10 的 A = 1.6 ⇒ 可见高 1062.5 > 设计高 750）
   * **纵向超出设计画幅** ⇒ 钉在世界坐标上的下遮幅**侵入可见区**，在画面底部变成
   * 一条 **104px 的大黑带**（1920×1200 实测；去掉该层后黑带 → 0，已交叉验证）。
   *
   * 用户诉求是「按宽 = 完整看设计画幅」，这与「上下遮幅盖住纵向超出部分」直接冲突
   * ⇒ 取 `'width'` 时把带本标记的层**整体剔除**：不建 mesh、不加载贴图、也不参与露黑检测。
   * 自由取景（`fitAdaptive === false`）同理：最大画幅超出设计画幅（S6 为 1700×1131），
   * 保留上下遮幅会在最大画幅底部盖出一条黑带，所以同样整体剔除。
   *
   * ⚠️ 对 `'height'` 且自适应（缺省）**零影响** —— 上下两条本来就不显示，左右两条在超宽屏下照常生效。
   * ⚠️ 老工程不带本字段 ⇒ 行为完全不变。
   */
  limitEdge?: 'top' | 'bottom' | 'left' | 'right';
  /**
   * ★ 自转角速度（度/秒，带符号；正 = 屏幕逆时针，与 Unity UI 的 +Z 同向）。
   *
   * 来源：Unity prefab 上的 `TweenRotation` 组件。S8 背景树里只有
   * `Asuna_S8_Background/Bottom/Image_00_Anim`（贴图 `_05` 星轨）带自转：
   *   `{method:0(Linear), style:1(Loop), duration:90.0, from.z:0, to.z:360}`
   * ⇒ **持续 360°/90s = +4.0 °/s**。其余贴图层没有该组件。
   *
   * 缺省 `0` / 未给 ⇒ 完全维持旧行为（静态），不影响任何现存工程。
   */
  spinDegPerSec?: number;
  /**
   * ★ 静态初始角（度，带符号；正 = 屏幕逆时针，与 Unity UI 的 +Z 同向），绕贴图中心转。
   *
   * 来源：prefab 节点的**世界** Z 旋转（`RectTransform` 自身 + 所有祖先的累乘）。
   * 批量管线一直在写这个字段，但引擎此前不认 —— 旋转过的分层背景被画成正的
   * （Asuna_S6 有 10 层转了 7.2°、Lavira_S2 转了 −10°/30.8°），层与层之间错位。
   * `PlaneGeometry` 以中心为原点，所以直接设 `rotation.z` 即可，无需偏移；
   * `spinDegPerSec` 的自转在本初值上累加。
   *
   * 缺省 / 未给 ⇒ 行为完全不变。
   */
  rotation?: number;
  /**
   * **九宫格切片**（Unity `Image.m_Type = 1 (Sliced)`，2026-12-20）。
   * 缺省省略 ⇒ 整张 Plane 拉伸（旧行为）。见 `TextureSliceConfig`。
   */
  slice?: TextureSliceConfig;
  /**
   * **遮罩裁剪矩形**（Unity UI `Mask` / `RectMask2D`，2026-12-23）。
   * 缺省省略 ⇒ 不裁剪（旧行为）。见 `TextureClipRect`。
   */
  clipRect?: TextureClipRect;
  /**
   * **位置补间**（Unity NGUI `TweenPosition`，2026-12-23）。
   * 单条运动写 `motion`；同一条路径上存在多层 TweenPosition 时按顺序写 `motions`。
   */
  motion?: TextureMotionConfig;
  motions?: TextureMotionConfig[];
};

export type VideoMeshConfig = MeshConfig & {
  type: 'video';
  width: number;
  height: number;
  videoFileName: string;
};

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * 「动作 → 额外特效」绑定：一条动作播的时候，额外拉起哪些粒子系统
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * ## 复刻对象与数据来源（解包权威，2026-10-14 普查）
 *
 * 游戏里"点角色 → 播动作 + 同时来一簇粒子"是**通用的数据驱动功能**，不是某皮肤独有。
 * 绑定写在 `CfgSoulSpineActionTable[actionId]` 上（字段与取值见
 * `09_壁纸适配_素材与技术/` 与 `_work_芙丽希娅_蝶语吟花/out/51_动作特效全景.txt`）：
 *
 * ```
 * CfgSoulSpineActionTable[actionId] = {
 *   SoulActionState, MarryActionState,
 *   EffectId / EffectOrder,               -- ★ 普通态额外播的特效
 *   MarryEffectId / MarryEffectOrder,     -- ★ 誓约态额外播的特效
 * }
 * EffectId → CfgEffectTable[EffectId].EntityID
 *          → CfgEffectEntityTable[EntityID].PrefabName   （如 FX_UI/FX_Freesia_S6_Background_chat）
 * ```
 * 实测覆盖：**112 个动作控制表里 69 个（61.6%）**至少有一条动作带特效；
 * 用到 118 个不同 prefab，78% 路径含 `_Background_`（`*_Background_<state>` 命名族）。
 * ⚠️ 注意：**我们先前做的 S8 其实也有**（`63007/63008/63013` 三条 `touch1` → `FX_Asuna_S8_Background_touch1`），
 * 只有 S9 真没有。所以这**不是"给蝶语吟花开的特例"**，是补上引擎一直缺的一块能力。
 *
 * ## 为什么按「动画名」绑，而不是按「actionId」
 *
 * 游戏侧绑的是 `actionId`，但**同一条 `actionId` 在誓约前后走的是两个不同动画**
 * （`SoulActionState` / `MarryActionState`），而特效也分成 `EffectId` / `MarryEffectId`
 * 两套 —— 恰好一一对应。壁纸侧的动作播放在 `touch.ts` 里是**按动画名**驱动的
 * （`entry.animation`），且同一动画名可能被多条念白复用（S8 的 `63007/63008/63013` 都是 `touch1`）
 * ⇒ 用 `animation`（动画名）作键**天然覆盖了"多条动作共用同一动画"这一情况**，
 * 也比 `actionId` 更贴近引擎实际播放的那一层。
 *
 * ## 触发时机与语义
 *
 * - **触发点**：`index.ts` 的 `showDialogue(entry, animationName)` —— 那是**三条通道
 *   （触摸 / 问候 / 待机）的唯一汇合处**，放这里才不会漏掉自动事件那两路。
 *   （引擎的 `TouchController.onAction` 只在触摸路径回调，覆盖不到 boot 问候与待机。）
 * - **同名动画重复触发**：**重新从头播**（= 重新发射），不做"还在播就不管"。
 *   与游戏侧每次动作都 `PlayEffect` 一致。
 * - **旧动作播完要不要停**：动作播放期间按每个粒子组自己的 prefab `looping` 真值执行
 *   （`looping=true` 会跨多个发射周期循环，修复此前被强 one-shot 的缺陷）。动作
 *   结束 / 取消 / 重置时，宿主（`touch.ts` 的 `onActionEnd`、`idleSequence.ts` 的
 *   `onItemEnd` → `index.ts` 的 `stopActionEffects`）调用
 *   `ParticleAnimator.stopEmitting()` **停止继续发射**；已发射的粒子仍按各自寿命/
 *   `startDelay` 自然走完淡出，**不做硬裁剪**（不瞬间清空，避免比动作长的 `_touch2`
 *   花瓣等特效被截断）。
 *
 * ## ★ 缺省 = 不启用
 *
 * `actionEffects` 整个缺席 ⇒ 引擎行为与改动前**逐字一致**（老 config 零影响）。
 * 与 `pointerTrail` 同一口径：必须显式声明才会多出视觉元素。
 */
export type ActionEffectConfig = {
  /**
   * 用哪个**动画名**来触发。与 `DialogueEntry.animation` 逐字比对
   * （如 `"chat"` / `"touch2"` / `"touch1_marry"`）。
   */
  animation: string;
  /**
   * 要额外播放的粒子组名列表，对应 `config.meshes[].name`（`type:'particle'` 那批）。
   *
   * ⚠️ 名字必须**逐字**匹配 `meshes[].name`；匹配不到时控制台留一条 warn 并跳过该组
   * （宁可少一个特效，也不要静默什么都不发生）。
   */
  particles: string[];
  /**
   * 是否在**每次**触发时都让这些粒子组**从头重播**（缺省 **true**）。
   *
   * - `true`（缺省）：清空该组已有粒子并复位系统时钟 ⇒ 每次都完整播一遍。
   *   与游戏侧"每次动作都重新 `PlayEffect`"一致。
   * - `false`：只把它置为可见、让它在自己的自然周期里继续跑（适合"本来就在循环"的组）。
   *
   * ⚠️ **复位后不会强制预热** —— 要不要 `prewarm` 只看该组自己的 `prewarm` 字段
   * （`ParticleMeshConfig.prewarm`）。历史坑：曾经无条件强制预热，而 `prewarm()` 是
   * "模拟到稳态"、会把系统时钟往前推最多 30 s ⇒ `autoplay:false` 的一次性特效组一触发
   * 时钟就已经在 `startDelay` 附近甚至越过发射窗口，表现为"特效迟到"或"根本不出现"。
   *
   * ⚠️ 本字段只对**本条绑定里列出的粒子组**生效 —— 不会被同一条动作的其他绑定影响。
   */
  restart?: boolean;
};

/**
 * 动作特效总配置。缺省 = **不启用**（老 config 零影响）。
 *
 * ```json
 * "actionEffects": [
 *   { "animation": "chat",   "particles": ["fx_chat_glow", "fx_chat_spark"] },
 *   { "animation": "touch2", "particles": ["fx_touch2_petals"] }
 * ]
 * ```
 *
 * ★ 本工程（蝶语吟花）**暂不绑定任何动画** —— 先只把钩子做出来（见
 *   `_work_芙丽希娅_蝶语吟花/` 的构建链；绑定留到后续一步）。
 */
export type ActionEffectsConfig = ActionEffectConfig[];
