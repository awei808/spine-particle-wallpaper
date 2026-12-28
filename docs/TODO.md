# TODO

## 1. 待办

> 最后更新：2026-12-28
> 本文件只保留**尚未完成 / 未优先处理**的事项；已完成的审查修复与落地记录已从本文件移除
> （历史见 git；自定义事件系统、事件文件化等旧记录归档在
> `docs/archive/2026-10/TODO_落地记录_2026-10-21.md`）。
> 设计真相：`docs/design/PLAN_自定义事件系统_2026-10-18.md`、`docs/design/PLAN_事件配置文件_2026-10-19.md`、
> `docs/design/PLAN_基础设定与游戏对齐_2026-12-27.md`、`docs/design/RESEARCH_粒子系统复刻参考.md`；完整文档索引见 `docs/README.md`。

## 1. 待办

### 1.1 事件 / 面板

| # | 项 | 现状 / 下一步 |
|---|---|---|
| 3 | 面板开放 `pick.group` / `pick.cooldownMs` | 未开工；引擎已支持，v1 只暴露优先级与「每天一次」 |
| 4 | `greetingRanges` 彻底退场 | 只剩「时段数值出处」身份，引擎不读；改它不会改变行为 |

### 1.2 性能 / 渲染杂项

（暂无待办。`initScene` 的 `mousemove` 已去 `preventDefault` 并改 passive；
6 个骨架共用一份指针分发器；`ParticleAnimator.buildGeometry` 已有 dirty 判定，
见 `_regress/128`、`_regress/94`。）

### 1.3 设置 / 恢复默认

（暂无待办。列表型覆盖已有带 `schema` 的版本迁移入口 `migrateSettingsOverrides`，
见 `_regress/130`。）

### 1.4 画面调整 / 自由取景

（暂无待办。自由取景下字幕「按游戏位置」无法应用，已改为面板标注并在运行时降级回退为底部字幕条；底部字幕条与自由定位不受影响。）

### 1.5 粒子系统：剩余差异（有意义，但非当前优先）

> 2026-12-18 已修复并回归（`_regress/115`）：限速 dampen 公式 / 总速度钳制 / by-speed 读钳后速度、
> 重力不乘 localScale、CurveMode（TwoCurves）、锥形方向 `tan(angle)·ρ/ρ_max`、m_Scale 显式 0、
> S9 qiqiu/niao `nodeQuat` 位置+速度投影、逐属性独立随机系数、limit=0 零上限、以及 S9 配置补齐。
> 2026-12-21 已完成 P0/P1/P2 与 P3 近似项补全（decoder → scene adapter → we_projector → config schema →
> runtime → Python/TS 回归）：Color RGB 梯度、gravity/startDelay 曲线、形状 15/16/17/18、方向随机量、
> `alignToDirection` / `randomPositionAmount`、rateOverDistance、simulationSpace 移动发射器
> （完整 position/rotation/scale TRS 补偿）、culling 离屏暂停/补算（含发射器运动历史重放；**已于 2026-12-25 整体移除**，见下）、
> Trail textureMode 3/4 + RGB、sortMode、per-key 切线 Hermite、UV SingleRow 解码修复、
> Noise quality Low/Medium + remapEnabled/remap + nodeQuat 本地 3D 采样、SubEmitter manual API /
> prewarm / inherit.duration、以及 S6/S8 本地配置重新生成。详见
> `docs/reports/REPORT_粒子系统P0补全_2026-12-21.md`、`REPORT_粒子系统P1补全_2026-12-21.md`、
> `REPORT_粒子系统剩余项_2026-12-21.md`、`REPORT_粒子系统近似项补全_2026-12-21.md`。
> 以下为**仍未做/仍近似**的项，当前 S6/S8/S9 观感可接受，不阻塞发布：

- **模块近似与未覆盖字段**：
  - `rotation3D` 仍以 2D 正交投影近似；Ring Buffer 行为由合成回归与 reference fixture 固定（无 Unity 逐粒子数值数组 golden）；SubEmitter inherit size 的父子不同 `localScale`/`unitScale` 组合仍无 Unity golden（仅合成回归）。
  - `cullingMode` 离屏剔除已于 **2026-12-25 整体移除**（`isVisible` / `Pause` / `PauseAndCatchup` 历史重放全部删掉）：所有粒子系统始终模拟，配置里的 `cullingMode` 只在解码层与 `getSnapshot()` 保留用于兼容（见 `_regress/132`；`_regress/123/126/127` 已按“始终模拟”更新）。旧实现曾因发射器在屏外冻结 Benten_S2 `star`/`qiqiu`，移除后不再存在该风险；代价是离屏系统也会持续占用仿真/顶点更新。
  - `simulationSpace='world'` 已跟踪 `mesh.position` / `mesh.quaternion` / `mesh.scale` 的完整 2D 线性投影并补偿粒子位置/速度/轨迹；三维倾斜仅按屏幕投影处理（无透视）。
  - CustomData stream 0 的 component 0/1 用于现有 UV/扰动路径；其他 stream/component 解码保留为 metadata，暂不影响 geometry。
  - 形状 Mesh/Sprite 族（`6 Mesh` / `13-14 MeshRenderer/SkinnedMeshRenderer` / `19-20 Sprite*`）仍落圆盘兜底并写 warning：1295 个系统使用数为 0，ShapeModule 的 `m_Mesh`/`m_Sprite` 探针为 `{0,0}`，解码器/本地 asset cache 无该几何数据；`alignToDirection` / `randomPositionAmount` 已实现（`_regress/127`）。Donut / Rectangle / BoxShell / BoxEdge 已实现（`_regress/126`）。
- **SubEmitter 运行边界**：已支持 Birth/Death/Manual（`ParticleAnimator.triggerManualSubEmitter(index?, particle?)`）、概率、有限实例池、递归预算/深度保护、size/color/rotation/lifetime/duration 继承；prewarm 在 `setSubEmitterBindings` 后补跑并逐帧推进子实例。Collision / Trigger 依赖本工程不复刻的模块数据，仍被校验器剔除。`inherit.duration`：Unity 2022.3.62f2 探针在 Birth/Death/Manual 下观察到 MainModule 曲线始终按父粒子 `age/life` 采样、该位无额外可观测差异，引擎按此实测实现并入库 fixture（`docs/design/RESEARCH…` 所述"父系统 duration/age"口径在该 Unity 版本未生效）。池槽在后续 LRU 复用前保持活动，因此循环子系统会继续模拟。
- **Noise 的近似**：
  - 自实现 Perlin/Curl 场 + gain 校准，绝对量级/Perlin hash 不可与 Unity 逐值对齐；quality Low/Medium 已按 Unity 实测的 1D/2D 势场维度实现（相对幅值校准，非逐值）；`remapEnabled/remap` 已按 Unity 2022.3 公式实现（逐轴 `n→curve((n+1)/2)`；该版本不存在 Multiplicative/Additive remap mode 字段，全包仍 0 启用）。
  - `nodeQuat`（S9 qiqiu/niao）现按节点四元数逆变换到本地 3D 坐标采样噪声再旋回世界投影（`p.z` 保存完整深度），无 `nodeQuat` 路径逐位不变；节点为纯 2D 时的旋转/缩放历史仍按屏幕 2D 近似。
- **Prewarm 非 Unity 精确语义**：当前模拟到粒子数达上限或超时（S9 qiqiu 约 4s 填满 7 颗，Unity 年龄分布更老）；保留现有近似。子发射器在预热期间正常触发，但预热停止条件仍只看父系统粒子数。
- **S6 hua01/hua02 `looping=false` 改为常驻循环**：有意适配，非严格 Unity 循环；保留（需原版实录再定）。
- **S6/S8 本地生成配置**：已用源资源重新 `unpack`/`project` 到 gitignored 的 `work/extracted` 与 `build/wallpapers`，新 config 含 `tangentsA/B`、`colorKeys` 等字段并通过 `validate`；`Asuna_S8.trail01` 由 profile 显式覆盖为 `legacy`（保持旧契约）。`public/assets/`（本地 S9 开发素材）未批处理同步；如需部署工程同步需另行 copy。
- **Unity 基准**：reference fixture 已入库 `packages/spine-particle-runtime/tests/fixtures/unity_particle_reference_2022_3.json`（随粒子运行时子模块），`_regress/127` 与 Python `test_p3_particle_fixes.py` 对其校验；Unity 探针工程/原始输出仍仅在本机，不入库。
- **Trail 语义（2026-12-23 已对齐 Unity）**：`trail.lifetime` 为粒子寿命倍率（× `startLifetime`）、每帧按 `minVertexDistance` 记点、Stretch UV/`colorOverTrail` 按归一化弧长、`colorOverLifetime` 按粒子归一化寿命整条均匀、`widthOverTrail` 沿弧长、`maxPoints` 按 60fps 容量估算（解开 Lilyiro_S5 拖尾偏短；见 `docs/reports/REPORT_Lilyiro_S5蝴蝶粒子修复与拖尾待查_2026-12-23.md` 第六节）。`dieWithParticles=false` 的 detached 轨迹仍按点龄 `colorOverLifetime` 近似（无在册 trail 使用该模式）。

#### 1.5.1 全皮肤粒子模块缺口清单（来源：`work/audit/spine_particle_modules_scan2.json`，2026-12-20）

> 扫描范围：全皮肤背景/实体粒子 801 个 + 动作特效粒子 494 个（共 1295 个 ParticleSystem）。
> 口径：扫描脚本按 prefab 原始 typetree 标出「壁纸素材用到、引擎尚未完整实现」的模块/字段。
> 优先级：**P0** 出现广/直接视觉影响；**P1** 局部明显或模块较大；**P2** 低频/边缘/需先复核。

> **2026-12-21：全部 P0 / P1 / P2 扫描项已处理并核对**（P2 四项：`shape_unimplemented_17` Donut 实现；
> `shape_randomDirectionAmount`；`emission_rateOverDistance`；`uv_singleRow` 修复 rowIndex/timeMode 解码并补回归）。
> 详见 `docs/reports/REPORT_粒子系统剩余项_2026-12-21.md`。当前扫描无待办项。

### 1.6 Spine 角色动作（已修复，2026-12-25）

- **Freesia_S5（芙丽希娅 · 孤寂天鹅）`greet` / `chat` 手腕错位根因（2026-12-25）**：
  不是叠加/权重/UV/解码/3.8.75↔3.8.79 导入问题，而是 `threejs-spine` 的
  `SkeletonMesh` 默认 `zOffset = 0.1`：每绘制一个附件局部 z 递增 0.1，Freesia_S5 手掌
  `BU4` 在 z=12.4、袖口 `BU8` 在 z=2.3（Δz=10.1）；壁纸用透视相机，同一骨架内不同 z
  被投到不同屏幕位置，第 105/111 帧手掌相对袖口横向偏 5.83/5.82 渲染像素；Spine PRO
  全部插槽共面所以没有错位。
- **验证结果**：仅把插槽放回同平面（`zOffset: 0.1 → 0`，骨骼、动作时刻、相机、贴图、
  平面坐标全不变），`greet`/`chat` 各 295 个掌袖完全不透明帧与 Spine PRO 工程导出的接缝
  NCC 中位数从 0.348/0.363 提升到 0.987/0.988（295/295 帧全部改善）；用户原截图 `u3`
  独立整幅配准到 `greet` t=3.7133s（f111.4，NCC 0.9987、MAE 2.77），该帧默认深度腕部
  对 `u3` NCC 0.9953、同平面仅 0.6804。
- **修复（2026-12-25）**：`src/animator/SpineAnimator.ts` 构造 `SkeletonMesh` 后设
  `this.skeletonMesh.zOffset = 0`（全槽位共面；材质 `depthWrite=false`，叠层仍由合批索引
  顺序决定）；新增 `_regress/138_回归_骨架插槽共面.ts` 与探针引擎入口
  `src/zOffsetProbe.ts` + `webpack.zoffset-probe.js`（洋红叠加新旧像素差）；
  `npm run build`、`npm run typecheck`、全量离线回归（含 138）通过。
- 详细证据、对照数字与工件路径见
  `docs/reports/REPORT_Freesia_S5骨架插槽深度错位_2026-12-25.md`。
- 旧结论存档：`docs/reports/REPORT_Freesia_S5手部连接排查_2026-12-24.md`、
  `docs/reports/REPORT_Freesia_S5手部错位独立复核_2026-12-24.md`
  （「无引擎 bug / 描边与晚首帧折角主导」口径已被新报告推翻，仅保留过程记录）。

### 1.7 环境

- 本地环境：`public/assets/` 为本地开发素材（gitignored）；`demo/S9_盛夏游乐场/` 为唯一入库演示工程；
  原外置生成器/录制脚本所在素材目录清理后已丢失。

### 1.8 基础设定与游戏对齐（2026-12-27 审计）

> 背景：游戏 `MainCity` 场景 `Main Camera` 是正交相机（orthographic size 37.5，场景世界路径
> 0.1/10 仅适用于场景层）；墙纸复刻的 UI form 路径以 `base.apk` `level0/UICamera`（正交 10）+
> `mainui.prefab` CanvasScaler 1334×750 / match height 为准（37.5 设计 px / 世界单位，2026-12-27
> 逆向复查更正）。引擎此前是透视相机 + 合成 z + 1700×750 设计画布。完整审计见
> `docs/reports/REPORT_引擎与游戏基础设定差异审计_2026-12-27.md`
> （另见 `docs/reports/REPORT_非通用兼容逻辑审查_2026-12-26.md`）。
> 落地口径见 `docs/design/PLAN_基础设定与游戏对齐_2026-12-27.md`：
> 五项「必须改」均已落地（工作树未提交），全部 **opt-in、缺省行为逐位不变**。

**必须改（已完成，2026-12-27）**

- **#1 投影模型**（已完成）：`config.json` 顶层 `projection` 新增 `'perspective' | 'orthographic'`（缺省 `perspective`，`resolveProjection` 只认显式 `orthographic`，无面板开关 / localStorage）；正交用常数 `s = 2·|base.z|·tan(fovDesign/2)/designH`、`OrthographicCamera(±halfH·a, ±halfH, 1, 5000)`，与透视共用同一套 `fov / tanHalfFov / halfH / camX / camY`（自适应 `fitAspect` 公式统一、`camYForVerticalCoverage` 无正交分支，B8 两种投影 `camY` 同为 125.124）；自由取景参考相机覆盖 `frameBounds` 后用 `setViewOffset` 裁剪；**2D 层基准平面锚点补偿**：`frameGeometry.orthoLayerCompensation`（`k = |base.z| / |z|`，透视恒 1；非法/零值回退 1）唯一提供 `k`，`anchorCompensatePosition(x, y, camX, camY, k)` 计算 `p' = cam + (p − cam)·k`（x 以 `camX`、y 以 `camY` 为锚；尺寸 ×k；z 不变）；Texture / Video / Spine / Particle 均按此补偿（粒子尺寸走常数 `s`、`mesh.scale` 恒 1，clip/fade 相对补偿后位置，子发射器 `WeakSet` 跳过二次补偿）；`initScene` 装配 `orthoBaseZ` / `getOrthoBaseZ()` / `layerCompensation(z)` / `getCameraAnchor()` / `registerLayerAnchor` / `syncLayerAnchors`（`applyPendingResize` 在 `applyCameraFit` 后同步，重新装配时清空监听）；`computeLeak` 正交有效矩形按锚点式（中心锚点补偿、宽高 ×k）；**「正交下 z 不改变屏幕尺寸」成立于锚点补偿之后，与透视逐点 NDC 一致（只去掉近大远小）**，config 世界坐标无需改动（前提管线按 `s(z)` 线性烘焙且 `cameraX`/`designOffset` 配对、`calibration.origin=(0,0)`；非零 origin 或改变偏移语义需重新推导并更新 147 E 段）；`__fitErr` 正交文案为「正交模式：fov 不产生视角效果（无近大远小），仅作为配置坐标的标定来源」（改 `fov` 会经 `s` 改变映射与可见世界矩形、设计 `viewRect` 不变）；投影桥 `getProjection()` / `getUnitScale()`（透视 `null`，正交 `s`）与纯函数 `projectionBridgeOf`、`FitViewMetrics.projection` / `.unitScale` / `.baseZ`；`pointerTrail` 的 `worldPerPx` / `ndcToWorld`（正交补近裁剪面告警）与 `SpineAnimator.cursorWorldOnPlane` 加正交分支（透视逐位不变）。回归：`_regress/145_回归_正交投影取景.ts`（62 项）、`_regress/147_回归_正交层补偿.ts`（41 项）、`_regress/144_回归_Spine混合时长.ts` J 段。详见设计文档 §3。
- **#2 世界单位 / 缩放 / 重力**（已完成，2026-12-27 逆向复查更正）：UI form 路径（壁纸复刻对象）真值为 **37.5 设计 px / 世界单位**（`ui_design_px_per_world_unit = 750 / (2 × UICamera.orthographicSize=10) = 37.5`，`world_units_per_prefab_unit = 0.0266667`）；来源为 `base.apk` `assets/bin/Data/data.unity3d` `level0/UICamera`（正交 10）+ `mainui.prefab` CanvasScaler 1334×750。旧推导 `0.1 / 10` 仅是 MainCity 场景世界路径（`scene_world_*` 元数据；`Main Camera` 的 cullingMask 排除 UI 层），旧默认 `30` 已被证伪。粒子 `scalingMode=0`（Hierarchy）沿用 `wsx`；`scalingMode=1`（Local）= `own × 37.5`，`own` 一律按世界单位（`own > 5` 仅 warning，`Benten_S4 cahihonghuan` own 59.3 → 2223.7 设计 px，原 UI-px 特判已移除）；`gravityUnitScale` 仅重力系统输出（37.5；不乘 own/父级缩放）。S6 `SubEmitter0/1` 的 `gravityModifier` 为 mode=3 TwoConstants `[1,3]` / `[0,2]`，解码保留 `gravityModifierCurve{mode:3,a,b}`、标量均值仅参考；运行时逐粒子随机常数语义已核对并由 `_regress/122`（24 项）钉住。优先级：显式 profile/calibration `uiCanvasInverseScale` > 推导值 `derived_from_ui_camera` > 内置回退 `builtin_fallback`（10.0 ⇒ 37.5，写 warning，绝不回退 30）> 旧缓存 `legacy_default` 30（仅旧 `scene.json`）。`Colcher_S2` override 已删除 `uiCanvasInverseScale: 30.0`（保留 `respectColorModuleEnabled`）。引擎 `ParticleAnimator.resolveParticleUnitScale` 是唯一 `unitScale` 入口，重力 `−gravityModifier × 9.81 × unitScale × gravityUnitScale` 不乘 `localScale`。受影响皮肤：S6（Local/重力 10→37.5，`particle2_2` 14.5→54.375）、Benten_S2（Local `qiqiu`/`star` + 8 个重力系统 10→37.5）、Colcher_S2（11 个 Local 30→37.5）、Benten_S4 `cahihonghuan`（59.3→2223.7）；S9 全 Hierarchy 且无重力、S8 `gravityModifier` 全 0 不受影响。回归：`_regress/146_回归_正交粒子投影.ts`（46 项）、`_regress/122_回归_粒子P0修正.ts`（24 项）、Python `test_game_framing.py`（20 项）/ `test_particle_decoder.py`（11 项）。详见设计文档 §4、§6。
- **#3 CanvasScaler / UI 相机来源**（已完成，2026-12-27 逆向复查更正）：管线只读读取 ① `base.apk` `assets/bin/Data/data.unity3d`（遍历 UnityFS 内全部 SerializedFile 找 `level0`）的 `UICamera` Camera（orthographic、orthographicSize=10、near 0.3、far 200、cullingMask 32）；② `03_prefabs/ui.ab → mainui.prefab`（Canvas ScreenSpaceCamera / planeDistance=100；CanvasScaler 1334×750 / match height 1.0 / refPPU 100；`SoulSpineCell/SpineRoot`、`Point_Root` localScale=0.1 仅元数据）；③ `01_scenes/maincity.ab` 全部 SerializedFile 的 `Main Camera`（正交 37.5、near 0.3、far 100、x=-9）与 `Weather` WorldSpace Canvas（2780×750、scale 0.1、z=50）仅作为 `scene_world_*` 元数据。来源优先级：CLI `--game-apk` > env `SOULTIDE_GAME_APK` / `WK_GAME_APK` > profile `calibration.gameBaseline.apk` > 资源根默认候选 `<root>/../base.apk`、`<root>/base.apk`；其余 `--game-ui-bundle / --game-ui-prefab / --game-scene-bundle / --game-scene-camera / --game-world-canvas`、env `SOULTIDE_GAME_*` / `WK_GAME_*`、profile 同名键沿用，均只读且不写死本机绝对路径。`gameFraming` 新增 `ui_camera`、`scene_world_units_per_prefab_unit=0.1`、`scene_world_design_px_per_world_unit=10`；`world_units_per_prefab_unit`（+camelCase）与 `design_px_per_world_unit` 语义变更为 UI form 值 `0.0266667` / `37.5`；`unit_scale` 含 `ui_camera_source` / `ui_camera_orthographic_size` / `scene_world_*`；`self_check` 改为校验 UI form Canvas `renderMode=1` + `planeDistance=100` + `scale=2×orthoSize/refH`，SpineRoot/Point_Root/Weather 仅元数据不参与判定。缓存 `work/asset-cache/game_framing.json` schema 2：校验 sources + `ui.ab`/`maincity.ab` size+mtime_ns + APK 路径与 size+mtime_ns。新解包仍告警 `game CanvasScaler reference resolution 1334x750 differs from design canvas 1700x750`；APK 不可用/非正交回退 `builtin_fallback` 37.5 并告警；`PIPELINE_VERSION` 未 bump（仍 `p1.4`），旧缓存需 `unpack --force` 才得到新 `gameFraming`。回归：Python `test_game_framing.py`（20 项）。详见设计文档 §4。
- **#4 Spine 轨道 / 混合**（已完成）：`config.json` 顶层 `spine` 块新增 `trackModel: 'overlay' | 'single' | 'replace'`（缺省 `overlay` 逐位不变）、`mixIn` / `mixOut`（秒，`>= 0`，`0` = 硬切；非法值忽略并 warn）；mix 优先级（进入/退出各自独立）：`config.spine.mixIn/mixOut` > 骨架/状态 `defaultMix` > legacy `0.25`。三模型对照表与 `touchFeedbackMode × trackModel` 矩阵见设计文档 §5；规则：`idleSequence` 有效接管 track 0 强制 `single`（配置 `overlay` / `replace` 回退并 warn）；`single` / `replace` 的 `complete` 到常驻恢复交接窗口内新触发被挡并计 `skippedCount`；`replace` 用 `setAnimation(0, …, false)` + `mixIn`，`queue` 走 1 槽 `pendingQueue`（`single` 用 spine 轨道队列），`reset()` 清 track 0 后静默放回 idle；`queueTrack` 降为 `touch.ts` 底层开关，配置层唯一入口是 `spine.trackModel`；`idleSequence` 条目间 mix 仅显式 `spine.mixIn` 或骨架 `defaultMix` 时启用（缺省硬切 0）；`SpineAnimator.resumeIdle` 供无序列单轨道收尾，骨架默认 mix 统一经 `readSkeletonDefaultMix(skeletonData, state.data)` 读取。**`overlay` 进入淡入**：显式 `spine.mixIn` 或骨架/状态 `defaultMix > 0`（解析后 `mixIn > 0`）用 `TrackEntry.alpha` 0→1 斜坡（`state.update(delta)` 累加、WE 暂停同步冻结；淡入期间 `mixBlend=first`、结束恢复 `setup`；打断 / reset / dispose / complete 清理斜坡；`mixDuration` 仍写供 `pendingQueue` 接力项原生混合）；未配置 / 无 `defaultMix` 保持旧行为（不装斜坡、`alpha=1`、`mixBlend=setup`、进入不写 `mixDuration`），`mixIn=0` 为硬切（无斜坡、`mixDuration=0`）。管线从主 SDA `defaultMix = 0.2` 写 `config.spine.mixIn/mixOut = 0.2`（`apply_spine_mix` 自身不写 `trackModel`；`build_config_document` / base template 默认写 `spine.trackModel = "replace"` 与 `subtitle.touchFeedbackMode = "game"`，显式 profile/template 优先；显式 mix 不覆盖并 warning；旧缓存无 `spineMix` 不写不告警；`project_manifest.json` 带 `spineMix` provenance）。**`touchFeedbackMode: 'game'`**（2026-12-27 新增，游戏状态机：正在播 touch/greet 点击 skip、standby 立即替换、从不排队；仅 `replace` 生效，`overlay`/`single` warn 回退 `legacy`）。回归：`_regress/144_回归_Spine混合时长.ts`（163 项）、`_regress/148_回归_游戏状态门控.ts`（64 项）、Python `test_spine_mix.py`（18 项）/ `test_spine_defaults.py`（6 项）。详见设计文档 §5、§5.6。
- **#5 粒子投影 / 深度**（已完成）：场景桥新增可选 `getProjection`（只有严格 `'orthographic'` 才启用正交）/ `getUnitScale`（仅正交且有限正数生效）/ `getLayerCompensation`（正交下提供 `k`）/ `getCameraAnchor`（相机锚点）/ `registerLayerAnchor`（锚点变化监听），读取接口 `particleScene.projection` / `unitScale` / `layerCompensation(z)` / `cameraAnchor` / `registerAnchorListener(listener)`，`getCamera` 放宽为 `THREE.Camera`；`ParticleAnimator.resolveParticleUnitScale` 是唯一 `unitScale` 解析入口（正交用常数 `s`，否则回退 `meshConfig.unitScale`），所有 prefab 单位 → 世界单位换算共用它；粒子初始位置按 `p' = cam + (cfg − cam)·k` 锚定，`mesh.scale` 恒 1；`k≠1` 注册锚点监听，resize 按增量 `Δ = (Δcam)(1−k)` 平移（保留运行期 emitter 位移/子发射器位置，同步 `lastEmitter*` 与 clip/fade 本地矩形；子发射器 `WeakSet` 跳过二次补偿）；重力、`rViewportH`（正交取 `visibleRectAtZ(meshZ)` 的 `top−bottom`，相机视锥回退，不读正交相机不存在的 `fov`）、`sortingFudge`（只改排序/深度）；3D 方向投影 / 3D 形状采样 / `nodeQuat` / 起始旋转 / `simulationSpace='world'` 2×2 仿射 / `clipToDesignFrame` / `fadeBelowDesignFrame` / `sortMode` / `p.z` 深度场核对为本来就是平行投影，只补断言；`unitScale` 在构造时解析一次。回归：`_regress/146_回归_正交粒子投影.ts`（46 项）、`_regress/147_回归_正交层补偿.ts`（41 项）。详见设计文档 §6。

**可以改**

| # | 项 | 现状 / 目标 |
|---|---|---|
| 1 | 输入 / 热区 | 引擎按 1700 宽设计空间 + 宽适配投影；游戏按 1334×750 按高 Canvas + GraphicRaycaster。目标：热区在游戏 CanvasScaler 空间定义，用同一投影源映射到视口。 |
| 2 | 指针拖尾 / 骨骼跟随 | 正交分支已随 #1 完成（`pointerTrail` 正交 `ndcToWorld`、`cursorWorldOnPlane`；正交近裁剪面告警已补）；剩配置化 / 去 S9 常量（`planeZ=-100` 缺省 / 拖尾参数 / 锚点常量）。 |
| 3 | 待机 / 问候 / 冷却时间 | 引擎 25s/3s/15s/5s 等自定，cooldown/quota/priority 是扩展；游戏表只有问候时段/StandbyAction/TouchFeedback/MarryAction。目标：写入 config 并标注扩展来源，事件时序与暂停恢复一起测试。 |

> 备注：自由取景（`fitAdaptive:false` + `viewOffset`）下正交没有透视视差（已验证 NDC 一致到 `1e-15`，属固有差异而非缺陷）。

> 2026-12-27 子代理调查结论：Spine PMA/straight alpha **保留当前直通 alpha 管线**（V4.4 ETC2 净化 → 反预乘 → 2px RGB bleed），不整体切 PMA；待补 `Screen` 混合预乘的防御性修复（当前游戏 361 个骨骼中 0 个 Screen 槽，属潜在 bug）。

**待决策**

1. 已决定（2026-12-27）：管线生成工程默认 `spine.trackModel = "replace"` + `subtitle.touchFeedbackMode = "game"`（`base.config.template.json` + `build_config_document` `setdefault`，显式 profile/template 可覆盖；旧缓存重新投影同样带默认；无 `spineMix` 时 mix 仍缺省，需 `unpack --force` 刷新后拿到 SDA 的 0.2）。引擎缺省仍为 `overlay` + `legacy`（逐位不变）；**是否翻转引擎缺省仍开放**（会让所有现有壁纸的过渡帧变化）。
2. 已决定（2026-12-27 逆向复查）：UI form 路径采用真值 **37.5**（`base.apk` `level0/UICamera` ortho 10 + `mainui.prefab` 750）；原 `10` 是场景世界路径、`30` 已证伪；`Colcher_S2` 的 `uiCanvasInverseScale: 30.0` 覆盖已删除（11 个 Local 粒子改用 37.5）；Benten_S4 `cahihonghuan` 的 UI-px 特判已移除（own 59.3 世界单位 → 2223.7 设计 px）。`cahihonghuan` 尚无游戏实录截图逐帧旁证，观感需实机复核。
3. 是否 bump `PIPELINE_VERSION`（或对已缓存的皮肤 `unpack --force`）以让旧缓存拿到新 `gameFraming`、推导值与 `spine` 块——bump 会改变全部 golden 配置。
4. 已决定：生成工程采用 `projection: 'orthographic'`（2026-12-27；profile 显式
   `config.projection` 可覆盖回 `'perspective'`，手工配置缺省仍为透视）。
5. `replace + idleSequence` 尚不支持（强制回退 `single`）。

### 1.9 批量验收发现的 bug（2026-12-28 子代理只查未修）

> 来源：110 个 spine 皮肤全量重生成（`work/_final_test/batch/wallpapers/`，110/110 通过管线校验）
> + 逐张空闲帧目检 + 用户报告。以下均为**只定位未修复**，按影响面排序。

- **云朵遮挡层变背景（`MainUI_Cloud` / `HarmoniousMask`，41 个皮肤）**：
  - 游戏真值：云朵是反审核遮挡层，不是背景云 —— `SoulDress_<角色>/HarmoniousMask/SoulDress_Cloud_Person (1)` 是独立
    `MainUI_Cloud` 骨架，和角色同级、本地 `z = -10`（比角色靠近相机 10 单位），与角色同 `sortingOrder`，所以画在角色**前面**遮胸；
    开关 `SoulSpineCell.RefreshHarmoniousMask`（`SettingModule.harmoniousResources`，反编译
    `work/_re_trackmodel/out/SoulSpineCell.disasm.txt:1401-1432`）。典型：`NicoletteLamel_S2`（用户报告）。
  - 根因（管线）：`prefab_walk.py:320-322,551` 已算出 `ui_wz` 并保留含 `/HarmoniousMask/` 的 `path`，但
    `tools/asset_pipeline/adapters/scene_model.py:1391-1516` 的 `draw_schedule` 完全不看局部/世界 z，只按 `(order, dfs)` 排 z；
    云朵 dfs 18/19 在角色 dfs 20 之前 → 41 个工程的云朵 z 全部 `<` 角色 z（落在角色后面）。
    `we_projector.py:307-336` 输出 config 时也不保留 `/HarmoniousMask` 分组/path。
  - 引擎侧无云朵专用代码或兼容分支；`SpineAnimator.ts:113-128` 原样使用 config z，透明排序远→近（z 大在前）。
  - 历史：解码器曾有 `SKIP_PATH_KEYWORDS = ("harmonious",)`（整组云朵不进 config），12-27 `4d2fed4`(子模块)+`1b0b4a1`(主仓)
    删掉后云朵重新出现才暴露。
  - 修复方向：同 sortingOrder 的实体节点 z 应以 prefab 真实局部/世界 z（`ui_wz` 相对角色 `ui_wz` 的符号/差值）为准，
    而不是用 pre-order `dfs` 代替前后关系；`HarmoniousMask` 下云朵排在角色之前（并考虑保留开关/分组语义）。
- **`Dreizehn_S4` 背景盖住人物（同一 z 根因）**：
  - 现象：空闲帧里只剩头顶头发和底部腿，躯干/脸被白色秋千沙发挡住（`shots/Dreizehn_S4_idle.png`）。
  - 根因：角色 `SoulDress_Dreizehn_04.skel` z=-910；但实体 prefab `SoulDress_Dreizehn_Person` 的子节点
    `Image_02`（`New_Background_11.png`，本地 z=+2）、`BG_02_MR`（`BJ_02`，+1）、`BG_01_MR`（`BJ_01`，+1）在游戏里都在角色
    **后面**（`Image_01` `New_Background_09.png` z=-2 才在前面），DFS（21/22/23 > 角色 19）把它们排到角色前面
    （z=-890/-880/-870）。`Asuna_S8` 靠手工 profile 的 `spineOrder` 规避，`Dreizehn_S4` 是生成候选 profile 暴露。
  - 全量扫描：同类「局部在角色后却被排到前」还有 `LightCloud_S2` 的 `BJ_03`（1 层）；另有 `Ithil_S2` 的 `BJ_01/BJ_02`
    前后对调、`Freesia_S5` 的 `BJ_01/BJ_02` 反向（应在前却排到后）。
- **`HagakureRuri_S3` 人物骨架花屏（atlas 尺寸与实际 PNG 不匹配）**：
  - 现象：主角色被撕成硬边矩形纹理碎片（重复的 "Christmas Dolls" 书本、裙摆碎块），BJ 人偶层正常
    （`shots/HagakureRuri_S3_idle.png`）。
  - 根因：`work/extracted/HagakureRuri_S3/assets/SoulDress_HagakureRuri_03.atlas` 头写 `size: 1921,1413`，但同目录
    `SoulDress_HagakureRuri_03.png` 实际是 **2048×1024**；110 个 region 中 10 个超出真实 PNG 边界（如 `R_datui xy(1020,1096)`、
    `R_eye_highlight xy(1912,1402)`、`qunbai2 xy(2,877) size(618,534)`）；引擎 `TextureAtlas.ts` 用真实 PNG 尺寸归一化 UV
    → 错采样。问题在**提取阶段**（`work/extracted/` 已不一致）。
  - 同因次要项：`HazukiYuki_S3` 的 4 个 BJ 背景道具 atlas（`_BJ_01` 919×469 vs PNG 1024×512、`_BJ_02` 540×230 vs 512×256、
    `_BJ_03` 251×189 vs 256×128、`_BJ_04` 213×158 vs 256×128）；雪人道具附近出现半透明白色硬边块，人物本体完好。
  - 全量扫描 110 个工程：atlas 声明尺寸与 PNG 不符的只有这 5 个文件。
- **背景粒子 `looping` 丢字段 → 非循环粒子按循环重放**：
  - 根因（解码）：`packages/spine-particle-runtime/spine_particle_decoder/particle.py:1971-1978` 的 `build_particle_model()`
    只对动作特效（`is_action_effect`）写 `model["looping"]`；背景粒子一律丢字段，运行时
    `packages/spine-particle-runtime/src/ParticleAnimator.ts:2961`（`loop = meshConfig.looping !== false`）默认 `true`。
    `we_projector.py:106` 的 `PARTICLE_CONFIG_KEYS` 已含 `looping`。
  - 典型（用户报告）：`SakuyaMako_S3` 风车 `wind01`~`wind07`（`FX_ZC_Special470.png`，单幅四色四瓣、`uv.enabled=false`）源
    `looping=false`、`lengthInSec=1.0`、仅 `t=0` 一次 `burst count=1`、`startLifetime=99999`、`maxNumParticles=20` →
    每秒叠一颗，20 秒后 20 颗随机/异相风车叠加，看起来「转一小圈、颜色变一次」。同 prefab 的 `cloud`、`gan` 同样受影响；
    `Juewa_S4/Mist_S4` 的 `xingkong` 等也丢 `looping`（cap=1 时只每 5s 重置换）。旧构建 `build/baseline-wallpapers/SakuyaMako_S3`、
    `build/fixed-wallpapers/SakuyaMako_S3` 也缺 `looping`，非本分支回归。
  - 修复方向：按 prefab 真值对所有粒子输出 `looping`；注意 `src/... /particleTypes.ts:328-336` 记录的旧兼容约束
    （S6 背景 `hua01/hua02` 曾故意不下发 `looping` 以保留旧 20s 循环观感，见 §1.5）。
- **`Juewa_S4` / `Mist_S4` 裙摆前点状粒子变「椒盐噪声」（用户报告）**：
  - 不是发射数量错：两个皮肤共用大面片 `xingkong`（`FX_cfl_UV_noise_shanxinglizi_02`，shader `FX_qqc/raodong_add`，
    600×1200 / 600×1500、`startRotation=-90°`，z 在角色前），源 `maxNumParticles=1`、`burst=1`、`rateOverTime=0`、
    `startLifetime=5s`，解码正确（运行中 `n=1`）。
  - 两条链路叠加：(a) 12-20 `b8d9ec4`/`2a584ba` 起忠实解码材质 ST 与 raodong：主贴图 `FX_cfl_lizi_noise_02.png`（512²，约
    595 个白点/张、覆盖 3%）`_Dffuse_ST=(5,15)` → `textureUvScale:[5,15]` + `raodong` + `_qiangdu=4` → `tint:[4,4,4,1]`
    （旧 `build/baseline-wallpapers/{Juewa_S4,Mist_S4}` 这三项全 `null`，只贴 1 份）；(b) 运行时
    `ParticleAnimator.ts:3695-3711` 的 `applyWrap` 对所有粒子贴图强制 `generateMipmaps=false` + `LinearFilter`
    （源贴图 `m_MipCount=10`、Bilinear），tile 在 1080p 下仅约 136×90/113 px（缩 3.8–5.7 倍）→ 白点走样成 1px 饱和亮点，
    约 2 万+ 个 → 椒盐噪声。
  - 与本分支 37.5 Local 改动、离屏剔除移除均无关（`xingkong` 是 `scalingMode=0` Hierarchy）。
  - 修复方向：`applyWrap` 保留 mipmap（或按贴图 `m_MipCount/m_FilterMode` 元数据导出后逐槽设置）；短期可在
    profile/config 层压低此类贴图的 `textureUvScale`/`raodong`；顺带把 mip/filter 元数据纳入 scene/config。

#### 1.9.1 附加观察（同批验收，非上述五项的 bug）

- **16:9 下 8/110 个工程露黑 1–3 px 并显示 `__fitErr` 红条**（`#__fitErr` 不受探针开关影响，`initScene.ts:1429-1460`）：
  `SakuyaMako_S3`（上/下 2px）、`Mist_S3`（左 3px）、`LightCloud_S2`（左 1px）、`Dora_S2`（左 3px）、`Haliva_S2`（左 3px）、
  `HeLing_S2`（左 3px）、`Louisa_S2`（左 1px）、`RubyRose_S2`（左 2px）。原因是 107/110 生成候选 profile 用
  `fitAspect: width`（`profiles.py` 既定策略），16:9 时可见高 956 设计 px > 设计画布 750，个别皮肤底图并集差几个像素。
  同公式预测：16:10 15/110（最重 56px）、3:2 38/110、4:3 68/110（最重 118px）、21:9 7/110（≤6px）。属取景策略取舍，
  是否调整（例如改按高或按素材覆盖夹取）待决策。
- **`Asuna_S9` 角色未声明 `isCharacter`**：手工 profile `emitIsCharacter: false`，运行时按动画数量回退判定正确
  （`SoulDress_Asuna_09.skel`=true、`_BJ_01`=false，实测 greetings/touch 正常）；是否改成显式声明待定。
- **5 个皮肤角色 `animationName` 不是 `idle`**（源 prefab 默认动画）：`Aoling_S3`=`touch1`、`Aria_S2`=`chat`、
  `Netsuki_S3`=`touch2`、`Silenus_S4`=`enter`、`TsukinoMiyo_S3`=`enter`；空闲截图看起来正常，需确认游戏里初始是否应为 `idle`。
- **`SakuyaMako_S3` 的 `cloud`/`gan` 及 `Juewa_S4/Mist_S4` 的 `xingkong` 同受 `looping` 缺失影响**（见上）。
- **`Aurora_S5`（欧若拉·完美公主）粉色长扁蝴蝶变「粉色带拖尾的圆柱螺旋线」（用户报告）**：
  - 对象是动作特效 `fx_touch1_yinpu_q`（`FX_cfl_hudie_4x4_01.png` 4×4=16 帧粉色蝴蝶，add；`config.actionEffects` 绑 `touch1`，
    夜晚问候 `game:193003` / 触碰 `game:193007` 播它）；常驻 `huaban`（`Fx_xk_hua_06.png` 粉色花瓣）无 trail、不是报障对象。
    源 prefab 真值（`aurora_s5_background_touch1.prefab` `/Effect/yinpu_q`）：`TrailModule.enabled=true`（mode 0、lifetime 0.5、
    textureMode 1 Tile、宽 50×曲线、colorOverTrail 粉→紫）+ `Renderer.renderMode=0`(Billboard)、`alignment=4`(Velocity)、
    `startRotation3D` X=-78.25°/Y=22°/Z=-55.6°（游戏里「又长又扁」来自 X≈-78° 侧视 + alignment Velocity）、`velocity=(0,-202.5,0)`、
    `ShapeModule` Cone(4) angle 20 / radius 242 / `m_Scale(0.5,1,1)` / **`m_Rotation=(90°,0,0)`**；源无 orbital/radial/force/noise。
  - 主因（蝴蝶不见、只剩丝带）：`ParticleAnimator.ts:8229-8234` `buildGeometry()` 里 `if (this.rMode !== 4) continue;` 只对
    Mesh(4) 同时画 quad；Billboard+Trail（Unity 语义 = 默认图元 + 叠加丝带，只有 `renderMode=5 None` 才不画主体）被跳过，
    离线验证该粒子只有 trail 材质槽、主材质 0 顶点。`build/baseline-wallpapers/Aurora_S5`（trail=null）还能画蝴蝶；
    `build/fixed-wallpapers/Aurora_S5`（12-19）trail 解出后已只剩短丝带，非本分支改动。
  - 次因（「圆柱」几何）：`ShapeModule.m_Rotation.x=90°` 被解码器丢弃——`particle.py:1147-1153`、`:1505-1508` 只读 `m_Rotation.z`，
    schema 只有 `rotZ`（`particleTypes.ts:1209`），运行时形状都在本地 XY 平面采样（`ParticleAnimator.ts:5613-5620`）；源里底面圆
    被 90° 转到 XZ 平面、屏幕投影是一条竖线，现在成 XY 椭圆环（≈397×198 design px）→ 环 × 轴向速度 = 圆柱面。
  - 视觉放大：12-23 `0522462`/`62750fb` 的 trail 独立材质（`FX_cfl_noise_01.png`+mask）+ `trailLifeEff = trail.lifetime × 粒子寿命`
    （`ParticleAnimator.ts:5981`）画出 1.5–2.5 s、250–415 design px 长的粉紫噪声带；`dieWithParticles:false` 死后滞留再叠加。
    config 其余字段（velocity/startRotation3D/nodeQuat/uv 4×4 FPS20/trail 各字段）与源一致。
  - 修复方向：`buildGeometry` 仅 `renderMode===5` 跳过主体（或 config 开关 + 更新 `_regress/124` 顶点数）；输出/支持 shape 3D
    旋转（`m_Rotation` x/y 或折算 2D）；修主因后验证 `rAlignVel`（`ParticleAnimator.ts:8367-8377`）用含 VelocityModule 的位移
    速度 `rvx/rvy`（Billboard quad 路径目前用 `p.vx/p.vy+gvy`，本粒子 startSpeed=0 会对不齐速度方向）。

## 2. 已知限制

| 坑 | 说明 |
|---|---|
| 生成脚本不在本机 | 原 `21_生成配置.py` / `step2_web_p3` / `49_` / `22_` 等已随清理丢失，配置需手工维护或在后续管线重建；`events.jsonc` 与 `config.json` 改动需同步 |
| 素材侧不在 git 里 | `public/assets/` 的事件配置、语音、BGM、贴图只在本地生效；README 有声明配方 |
| 春节日期要手动追加 | `when.dates` 不做农历换算，每年向数组追加一行 |
| WE 约束 | 无键盘/滚轮；原生表单控件在 CEF 可能崩；大面积 `backdrop-filter` 崩溃率高；rAF 在 WE 暂停时冻结而 `Date.now()` 继续 |

## 3. 文档去向

- 文件索引与维护规则：`docs/README.md`
- 现行设计：`docs/design/`（事件字段 / 事件文件格式 / 触摸热区 / 批量管线 / 基础设定与游戏对齐 / 粒子系统参考）
- 已完成报告与审查：`docs/reports/`
- 调研评估：`docs/research/`
- 历史归档与快照：`docs/archive/`（含 `docs/archive/2026-10/TODO_落地记录_2026-10-21.md`）
