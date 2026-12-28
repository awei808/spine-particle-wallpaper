# TODO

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

### 1.9 批量验收发现的 bug（2026-12-28 排查并修复）

> 来源：110 个 spine 皮肤全量重生成（`work/_final_test/batch/wallpapers/`）+ 逐张空闲帧目检 + 用户报告。
> 2026-12-28 已全部修复并提交（主仓 `feat/game-baseline-alignment`，子模块 `feat/ortho-projection-bridge`，未推送）：
> - `151593f` + `93fedff` 节日问候动画改用皮肤自己的问候动画（骨架有 `greet` → `greet`，否则 `greet*`/首条 greet 事件
>   动画，无则回落 `greet`；110 皮肤分布：`greet` 106、`greet1` 3（Andrea_S3/Ithil_S2/TsukinoMiyo_S2）、`greet2` 1（Aoling_S2））。
> - `ebf4c8e` 同 order 实体层按 prefab 真实局部/世界 z 排序（`dfs` 仅 tie-break；手动 `spineOrder`/`fixedZ`/`mode: legacy`
>   仍优先）；`f56a74e` 生成脚本忽略 `HarmoniousMask` 云朵（用户决定：云朵不入壁纸）；`93fedff` 复制阶段清理旧缓存云朵文件。
> - `2f73fc8` atlas 页按声明 `size:` 缩回（Unity NPOT 拉伸问题）+ 校验页尺寸；`f137fa8` 缺/坏 atlas 页 PNG 报结构性错误 +
>   多页匹配失败告警。
> - `7bf4fd3`（子模块 `5d23d8a`、`a557e7f`）粒子：`looping` 按 prefab 真值输出（S6 `hua01/hua02` 用 profile
>   `particleOverrides` 的 `null` 保持旧常驻循环）、粒子/trail 贴图保留 mipmap、Trail 粒子非 `renderMode=5` 也画默认
>   四边形、Shape 3D 旋转解码 `rotX/rotY` 并施加完整 TRS、Billboard `RenderAlignment=Velocity` 改用实际速度；
>   `8175ca2`（子模块 `a0907d5`）Shape 3D 欧拉顺序修正为 Unity 的 Z→X→Y（`Ry·Rx·Rz`）。
> - 最终全量重生成 110/110 `ok`；配置里无 `MainUI_Cloud` mesh/文件；`Dreizehn_S4` 角色可见（沙发/抱枕层回到角色后）、
>   `HagakureRuri_S3`/`HazukiYuki_S3` atlas 尺寸一致（1921×1413 / 919×469 等）、`SakuyaMako_S3` 风车单颗连续转、
>   `Juewa_S4`/`Mist_S4` 无椒盐噪点、`Aurora_S5` 蝴蝶本体+丝带同时渲染。`npm test` 79/79、Python 352 项、子模块
>   11+14 项均通过；修复后审查发现 1 blocker（欧拉顺序）+ 4 should-fix（festival 影响面、atlas 缺 PNG 静默通过、
>   `has_entity_slots` 边界、旧缓存云朵死文件）+ 若干 nit，均已跟进修复。

原始根因记录（供追溯）：

- **云朵遮挡层变背景（`MainUI_Cloud` / `HarmoniousMask`，41 个皮肤）**：游戏里是 `SoulDress_<角色>/HarmoniousMask/` 下的独立
  `MainUI_Cloud` 骨架（和角色同级、本地 `z = -10`，与角色同 sortingOrder，画在角色前面遮胸；开关
  `SoulSpineCell.RefreshHarmoniousMask` / `SettingModule.harmoniousResources`）。管线 `scene_model.py` 的 `draw_schedule`
  原只看 `(order, dfs)` 不看真实 z，云朵（dfs 在角色前）被排到角色后面；现在按用户决定**直接忽略云朵、不输出**。
- **`Dreizehn_S4` 背景盖住人物**：实体 prefab `SoulDress_Dreizehn_Person` 子节点 `Image_02`（`New_Background_11`，本地 z=+2）、
  `BG_02_MR`（`BJ_02`，+1）、`BG_01_MR`（`BJ_01`，+1）游戏里在角色后，DFS 排在角色后却被当“后序=前”排到角色前面；
  `Image_01`（`New_Background_09`，-2）在前。同类 `LightCloud_S2` `BJ_03`（+1），`Ithil_S2` 的 `BJ_01/BJ_02` 前后对调，
  `Freesia_S5` 的 `BJ_01/BJ_02` 反向。现由真实 z 排序修复。
- **`HagakureRuri_S3` 人物骨架花屏（atlas 尺寸与 PNG 不匹配）**：Unity NPOT 导入压缩把 PNG 拉伸到 2 的幂
  （`HagakureRuri_S3` 1921×1413 → 2048×1024；`HazukiYuki_S3` 的 4 个 BJ atlas 919×469→1024×512、540×230→512×256、
  251×189→256×128、213×158→256×128），atlas 保原始坐标；引擎按真实 PNG 尺寸归一化 UV 错采样。现提取时缩回 atlas 页尺寸。
- **背景粒子 `looping` 丢字段**：`particle.py` 原只对动作特效写 `looping`，背景粒子缺省被运行时当 `true`
  （SakuyaMako_S3 `wind01~07` 每秒叠一颗至 20 颗；`cloud`/`gan`、`xingkong` 等同类）。现按 prefab 真值输出。
- **`Juewa_S4` / `Mist_S4` 裙摆前点状粒子「椒盐噪声」**：`xingkong`（`FX_cfl_UV_noise_shanxinglizi_02`，`FX_qqc/raodong_add`）
  源贴图稀疏白点（512²，约 595 点/张）被 `textureUvScale:[5,15]` 平铺约 75 份 + `raodong` + `tint:[4,4,4,1]`，叠加运行时
  `applyWrap` 对所有粒子贴图强制 `generateMipmaps=false + LinearFilter`（源贴图有完整 mip）→ 4–6 倍缩小走样成 1px 亮噪点。
- **`Aurora_S5` 粉色蝴蝶变「带拖尾的圆柱螺旋线」**：`touch1` 动作特效 `fx_touch1_yinpu_q`（`FX_cfl_hudie_4x4_01.png`，
  Box/ Cone `m_Rotation.x=90°`）：① 解码丢 Shape 3D 旋转 → 出生线变椭圆环；② `ParticleAnimator` 对非 Mesh(4) 的 trail
  粒子直接跳过默认四边形 → 蝴蝶不画只剩丝带；③ 丝带贴图无 mipmap + Tile UV（每 20 设计 px 平铺）→ 条纹/摩尔纹；
  另 Billboard `RenderAlignment=Velocity` 用初始速度而非实际速度。均已修复。
- **已知限制/风险（保留）**：`startRotation3D` 仍是 2×2 近似；粒子贴图统一开启 mipmap（源 `m_MipCount` 未导出，WebGL1 下
  NPOT 由 three 回退 POT 重采样）；非循环背景粒子按 Unity 单周期（`ringBufferMode=1 PauseUntilReplaced` 只暂停年龄、
  旋转/速度等仍继续——见 §1.10 Andrea_S4 更正；`xingkong` 因颜色 alpha 为常量仍可见）；纯背景 order 组仍按旧 `(order, dfs)` 不按真实 z 重排；`trail.maskUv`、`_UV_t` 用系统时钟、
  `trail.maxPoints` 按 60fps 估算。

#### 1.9.1 附加观察（非上述五项）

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

### 1.10 2026-12-29 排查记录（只查未修；5 个子代理）

> 来源：用户反馈 + 8 路子代理只读调查（引擎粒子范围审计 / Andrea_S4 光轮+Aurora_S5 蝴蝶 / 镜头变化 / 无 BGM / Alisa_S3 背景盖人；
> 2026-12-29 追加：Andrea_S4 游戏内持续转（Unity 探针）、Ennis_S4 蝴蝶分两半、Ennis_S3 chat 白光遮人）。
> 数据基准：110 个最终输出（`work/_final_test/batch/wallpapers/`）+ `work/extracted/*/scene.json`（1290 个 ParticleSystem）。
> 同日已把 110 个新版部署到 WE `myprojects`（更新 23 + 新建 87；旧 23 个整体备份在
> `work/backups/2026-12-29_pre_final_deploy/we-myprojects`，旧备份与 WE 中的早期副本已删除）。

**A. 已定位的具体缺陷（按严重度）**

- **Alisa_S3「greet/touch2 播放全屏绘本页时人物被遮且页上缺画面」**（用户更正：`touch1` 本身不触发绘本页，只有 greet / touch2(marry) 触发）：
  - 游戏本意：greet / touch2 播放时会显示一张全屏绘本页动作特效 `fx_greet01/02_*` 盖住人物约 3–4 秒（`kuang` 信纸框 → `renwu` 素描人物 → `bendi` 素描温室底 → `sedi` 纯米色底板；EffectOrder=3 与角色同 sortingOrder，靠 prefab 顺序决定前后）。用户截图里应有的“画面”= `bendi` + `renwu` 的素描插画。
  - 壁纸里缺画面：`scene_model.py:2183, 2212-2240` 动作特效组内 z 按 dfs 递增赋，忽略 `sortingFudge`（prefab：`kuang -4.0 → renwu -3.8/-3.6/-3.4 → bendi -3.2/-3.0 → sedi -2.9`，Unity 值越小越靠前）；管线从未输出 `fudgeToZ`，引擎 `sortingFudge` 无效（`ParticleAnimator.ts:3398-3403`）→ **`sedi` 纯米色底板反到最前**，把 `bendi`/`renwu`/`kuang` 全部盖住 → 只剩常显的 `Background_17` 信纸框 + 米色空面板。全量：14 个皮肤的动作特效组 fudge 与 dfs 相反（仅 Alisa_S3 造成整屏遮挡），19 个皮肤部分组非单调。
  - 次因：`action_effects.py:134-148` 混用普通态/誓约池，把 `MarryAction` 行的 `EffectId=9008153` 泄漏成普通态 `touch2` 绑定（游戏普通态 touch2 无特效；默认 `actionPhase=postMarry` 下事件都改名 `_marry`，自动问候与 3/9 个触摸事件会走 `greet_marry`/`touch2_marry` → fx_greet02 绘本页）。
  - 修复方向：组内按 `sortingFudge` 降序（同值 dfs）重排 + 单测；`action_effects.py` 区分非誓约池/誓约池；产品决策：壁纸是否保留全屏转场绘本页（游戏里是盖人物 3–4 秒）。**非上轮 z 修复引入**（12-19 起即如此）。
- **Andrea_S4 光轮 `shanxing` 不转（2026-12-29 更正：游戏内是持续转动的）**：
  - 对象核对：光轮即背景粒子 `shanxing`（`Fx_ad_huan_01.png`，Layer_02/Effect/shanxing；背景 prefab 根 Animator 的 `enter` 只动根 scale/位置不含旋转，反编译 Lua 无周期重播）。
  - prefab 真值复核无误：`looping=false, lengthInSec=3, startLifetime=3, maxNumParticles=1, burst@0=1, startRotation=0, rotation 10°/s 常量, ringBufferMode=1(PauseUntilReplaced), playOnAwake=true`。
  - **根因**：本机 Unity 2022.3.62f2 探针实测 `PauseUntilReplaced` **只暂停粒子 age（寿命进度）**，不暂停模块仿真：3s 后 age 钳在 3.0，但 `RotationOverLifetime` 常量 10°/s 继续累计（3.1s -31° → 6s -60° → 12s -120°），`startSpeed/gravity/VelocityOverLifetime` 继续积分；`Color/SizeOverLifetime` 按 `age/life=1` 停在末值。我们运行时 `ParticleAnimator.ts:6679` 对 `ringPaused` 直接 `continue` 跳过全部模块 → 光轮转到 30° 后人工冻结。之前认为「冻结属 Unity 语义真值」是把文档 “ages pause” 误读成整粒子冻结。
  - 修复方向（运行时语义修复，不改解码）：保留 age 钳制（`6441-6450`），删除/停用 `6679-6681` 的 `continue`，让 `pr=1` 的模块继续跑；同步修正 `_regress/123:465-470`「mode 1 末态冻结（velocity 不再积分）」的错误断言（修后按 Unity 继续积分），保留 `_regress/127` 的 `ringPaused` 标记并加「age 钳在 life 但 rotation 持续累计」回归。影响面：34 个 ring1 粒子中仅 8 个带旋转会变化——`Andrea_S4 shanxing` + `Cecilia_S2` 的 7 个 `xing*`（20°/s，修后同样持续转，符合 Unity）；其余 26 个无旋转/速度模块视觉不变；不影响 `SakuyaMako_S3 wind01` 与 ring0/2。临时替代：profile 给 `shanxing` 设 `ringBufferMode:2` 或 `startLifetime:99999`（仅治 Andy，勿改回 `looping:true`）。
- **Aurora_S5 蝴蝶（touch1 `fx_touch1_yinpu_q`）**：
  - 蝴蝶变小：主因 `startRotation3D` X=-78.25°/Y=22° 被运行时 2×2 投影倾斜到 Billboard（`ParticleAnimator.ts:4838-4861, 8852-8855`），再叠 2D 速度朝向 → 实测四边形 152.6×69.0 vs 名义 198.2×198.2（面积 13%）；`startSize`/`size3D`/UV 4×4 帧/`unitScale` 均正确；相对 12-19 baseline 另有 `localScale` 1.0→0.82（Point_Root 挂载缩放真值）。Unity Billboard+Velocity 是否吃 X/Y 需 BakeMesh 核对；短期 profile 置 `startRotationX/Y=0` 或运行时对 Billboard 仅保留 Z/速度对齐。
  - 「圆柱螺旋线拖尾」：轨迹是平行直线；根因 `textureMode=Tile` 的 UV `dist` 用引擎世界单位（`ParticleAnimator.ts:7712-7716, 9047-9057`）→ 256² 噪声每 ~9.8 设计 px 平铺一次，250–415 px 丝带重复 25–42 次成条纹/摩尔纹；Unity 按 Unity 世界距离（37.5 设计 px/单位）应一格 750 设计 px（当前偏密 ~76.7×，即使按 prefab 单位也 2×）。修法：`u=(dist_engine/(unitScale×37.5)+drift)×ST.x`，mask U 同步；mipmap 已生效。另：trail 独立材质缺 `_mask02`/raodong（9 粒子/4 皮肤，含本粒子）。
- **Ennis_S4「蝴蝶飞到画面中心分成两半」**：
  - 对象：背景常驻 4 对 `hudie*` 粒子（每对 = 同一只蝴蝶的左右两半：`FX_cf_hudie03.png` 半只蝴蝶 + `fx_cf_hudie01` Mesh，`randomSeed=0 / autoRandomSeed=false`，同一 UI 原点；`uv.enabled=false` 排除多帧图集；Mesh 单 submesh 110 顶点已完整加载）。只有第 0 对 `hudie`（名字长 5）↔ `hudie (1)`（长 9）会分离，另外 3 对系统名都 10 字符、正常重合。
  - **根因**：运行时 RNG 种子取「系统名字长度」`new Rng(1013 + name.length * 7919)`（`ParticleAnimator.ts:3039`），而解码器从不输出 prefab 的 `randomSeed` / `autoRandomSeed`（`particle.py:1864-1910`、`particleTypes.ts` 均无字段）→ 对 0 两半抽到不同的 `startLifetime`(7.70 vs 7.76s)/`startSize`(191×186 vs 158×222)/`Velocity.y` 的 TwoCurves 随机系数 `vmix`，初速与噪声场采样点逐渐发散，分离量 0.2→39px（超过半翅宽 4–30px）→ 中心附近视觉上「分成两半」，7.7s 后淡出消失。把两 config 名字改等长（仅改 name）仿真全程距离 0.0000，锁定变量是种子。游戏正常是因为 Unity 用 `randomSeed=0` 固定种子同步两半。**非本轮修复引入**（名字长度种子一开始就有）。同结构隐患：`Lilyiro_S5` 的 `hudie`/`hudie_2`（长 5/7、同原点同种子）。
  - 次要：`_parse_mesh` 丢弃顶点 Z/normal/tangent（`particle.py:848-860`，`startRotationX=80°` 时 3D 翅面弧度被压平）；`FX_qqc/FX_rongjie_ruanbian` 溶解 shader 未实现（`_Rongjie_tietu` 未导出）。
  - 修复方向：解码输出 `randomSeed/autoRandomSeed`（仅 `autoRandomSeed=false` 时写），`ParticleMeshConfig` 加可选字段，运行时 `:3039` 有固定种子时用 prefab 种子（0 也合法，可做非零混合），旧 config 回退名字长度；补「仅 name 不同、同 randomSeed 的两系统距离恒 0」回归（见 §1.11-2）。
- **Ennis_S3「chat 动作白色光效在游戏里不遮人，壁纸里遮住人物」**：
  - 对象：游戏表 `chat` 行 `EffectId=9008124, EffectOrder=3` → 动作特效 `FX_UI/Ennis_S3_chat` 的 4 个粒子：`fx_chat_an`（黑色暗角 `FX_ZC_Mask214.png`，3346×1140 设计 px，全屏）、`fx_chat_glow`（白色加色光锥 `FX_ZC_Glow017.png`，1464×1046，盖角色头胸，tint 1.094/1.051）、`fx_chat_trail0`（右侧音符丝带）、`fx_chat_SubEmitter0`（trail 子发射器）。贴图/mask/混合/tint/尺寸解码均正确；无 raoduan/rongjie；不是 pre/post 誓约池混用。
  - **根因：动作特效的 EffectOrder 层级模型写反**——游戏里 `特效 sortingOrder = canvas.sortingOrder + EffectOrder = 0 + 3 = 3`，与角色 `sortingOrder = 3` **相等**，同 sortingOrder 下按 prefab 节点 local z 决定前后：`an`/`glow` 的 local z = **+5**（角色为 0）→ 都在角色**后面**（背光/暗角），所以不遮人。管线 `scene_model.py:2212-2240` 把 `EffectOrder=3` 当「在 order<=3 的所有层之上」，把 4 个粒子插到角色 z=-920 前面（-918/-916/-914/-912）；且 `prefab_walk.py:950-962` 的粒子 `ui_wz` 在 `particle.py:2058-2082` 的 meta 与 `scene_model._raw_pt_of` 中丢失。→ 全屏黑色暗角 + 白加色光锥盖在角色上（仿真 1920×1080：`an` 100% 覆盖视口，角色区域 alpha 0.37–0.83；`glow` 覆盖头胸加色 0.39–0.99；叠加后角色区域 16–23% 像素近纯白）。
  - 影响面（通用规则缺陷）：动作粒子 493 个中 **312 个/44 皮肤** `effect_order == 角色 order` 被无条件放到角色前；其中 **32 个/13 皮肤** prefab local z>0（游戏应在后）：`Ennis_S3`(2)、`Qiyue_S2`/`Superbia_S2`(各6)、`QingHao_S2`(5)、`Mist_S2`(3)、`Mist_S3`(2)、`JoanofArcLoire_S2`(2)、`Antonina_S2`(1 `fx_chat_guang`)、`Dreizehn_S4`(1)、`Freesia_S5`/`Juewa_S3`/`QingDai_S2`/`Virgina_S4`(各1)。`fx_chat_SubEmitter0` 的 `z.mismatch` 警告是同源二次症状。`sortingFudge` 仍不生效（trail0 -3/SubEmitter0 -5 应为前）。**非本轮修复引入**（baseline/fixed 旧构建同样全在角色前）。
  - 修复方向：`particle.py` meta / `scene_model._raw_pt_of` 保留 `ui_wz`；修正 EffectOrder 语义（`EffectOrder == 角色 order` 为同层，按 prefab local z 排序；`>` 才严格在前、`<` 严格在后）；同层内按 prefab z（并与 §1.10 sortingFudge 修正统一；子发射器跟随父级 z）；补 Ennis_S3 chat 回归（`an`/`glow` 必须在角色后，`EffectOrder == 角色 order` 不得无条件放前）。
- **动作特效 / 粒子实现缺陷 P0**（`docs/TODO.md §1.5` 未覆盖的新条目）：
  - UV `startFrame` 被当帧号（Unity 是 0..1 归一化相位）→ 19 粒子/10 皮肤（`Satya_S2 shuye02~04`、`Aurora_S5`、`Andrea_S4` 等）；`ParticleAnimator.ts:8474-8508`。
  - `Emission.rateOverTime` 非恒定模式全退化成 `t=0` 常量 → 54 粒子/19 皮肤；`ParticleAnimator.ts:6560`。
  - `Noise.strength` 曲线 / `positionAmount` TwoConstants 被解成常量 → 37 粒子/11 皮肤；`particle.py:1576,1590`。
  - `LimitVelocity.magnitude` 曲线仅出生采样一次 → 26 粒子/14 皮肤；`ParticleAnimator.ts:4887-4889`。
  - Main `startSpeed/startLifetime` Curve/TwoCurves 只在 `t=0` 采样 → 12 粒子/6 皮肤；`ParticleAnimator.ts:4757`。
  - `FX_qqc/FX_rongjie_ruanbian(_add)` 溶解 shader 未实现（当普通粒子；`_Alpha` 误乘 RGB、`_add` 不预乘）→ 34 粒子/10 皮肤（Lilyiro_S5/Ennis_S4 `hudie`、Dreizehn_S4 `guang`、Benten_S3 `diandian` 等）。
  - `Legacy Shaders/Particles/Alpha Blended Ex` 的 `_TintColor` 被丢（`material.py:106` 映射 None，应为 `_TINT2`）→ 10 个非中性粒子/9 皮肤（`FX_yan01_y_blended`、`FX_glow116`、`FX_shizi06_bEX` 等）。
  - Trail 独立材质缺 `_mask02`/raodong（9 粒子/4 皮肤）；`_UV_t`/mask02/raodong 漂移用 `systemTime` 而非全局 `_Time.y`（121/10/25/125 粒子）。
- **粒子缺陷 P1**（按序）：UV `cycles<1` 被钳到 1（`Benten_S3 shui (3)`）；Shape Sphere/Hemisphere in-plane 用 2D 圆盘近似（115 粒子/37 皮肤）；Box 不采 `m_Scale.z` 体积+56 粒子缺 `boxZ`（30 个 3D 朝向 Box 可见）；`ForceModule.z` 未解码（5 个有效：`Dreizehn_S4 lizi*` 力全丢、`SakuyaMako_S4 fx_greet_huaban*`）；`startRotation3D` 2×2 + Z 顺序 + Velocity 丢 Z roll（`Aurora_S5` 等 3 个混合轴 billboard）；`arcMode=1/2` 当随机（6 粒子/3 皮肤）；无 Shape 分支不写 `p.localRot`（24 粒子）；Renderer `min/maxParticleSize`/`allowRoll` 未解码、`renderMode=4` 无 mesh 静默回退（13 粒子）；`sortingFudge` 不生效（874/1290 非零）；动作 `rateOverDistance` 静止发射器零发射（`QingDai_S2 fx_touch2_shan/bao/sui`）；动作 prefab looping 被强 one-shot（7 警告）；trail width mode2 / detached / maxPoints；SubEmitter inherit/prewarm/ringBuffer 近似。低优先/0 使用项（Collision/Trigger/Lights/ExternalForces/InheritVelocity 等）见子代理报告。

**B. 镜头变化皮肤（9 个，当前引擎不支持）**

- 机制：背景 prefab 根 `Animator`（`SoulSpineCell.RootAnimator`：`GotoAppearState` 播 `enter`（誓约 `enter_marry`）；热区点击也 `PlayRootAnimator(name)`），clip 在 `07_animations/dressspine.ab`（10 controller/26 clip，StreamedClip 已可完整解码），动根 `scale/anchoredPosition/eulerZ`（个别动子节点/视差）。
- 名单（与 `enterAction` 非空集合一致）：`Superbia_S2`、`Aria_S2`、`TsukinoMiyo_S3`（enter + greet + touch2）、`Aoling_S3`、`Philodoxy_S3`（多层视差）、`Haliva_S3`、`Clarice_S3`、`Andrea_S4`、`Silenus_S4`（touch 为子层动画）。
- 现状：管线不识别 `Animator`（`prefab_walk.py` 只认旧式 `Animation`），数据全丢；引擎无任何按动作/进入的相机动画（只有静态 `fitAspect/fitAdaptive/frameRect`）。兼容方案：管线提取 `animatorTracks → config.cameraTracks`；引擎用公共 `THREE.Group` 包住全部 2D 层做根 scale/平移/旋转，在 `showDialogue → playActionEffects` 汇合点按动画名触发，进入时播 `enter`；热区/字幕锚点随根变换；估计 3–5 人日（先脚本直写 config 验证 0.5–1 人日）。另：5 个皮肤 `animationName` 被当常驻循环播（`TsukinoMiyo_S3/Silenus_S4=enter`、`Aria_S2=chat`、`Aoling_S3=touch1`、`Netsuki_S3=touch2`），应改为 `idle` 常驻 + `enter` 一次性；`Dolores_S2 TweenScale` 未实现。

**C. BGM 调查（无需修）**

- 110 个皮肤全部有 BGM（`scene.json`/`manifest.json`/config/`assets/bgm/*.ogg` 齐全，与表 `CfgSoulResTable.SpineBGM` 一致）；67 个专属、38 个共用 18 首、5 个通用曲：`HagakureRuri_S2`/`Virgina_S2`→`BGM_SkinMusic01`（主城）、`Satya_S2`→02、`Netsuki_S2`→03、`Asuna_S9`→`Anniversary_03`（三周年）。运行时正常，无 warning。

### 1.11 下一步必做（2026-12-29 用户指定）

1. **localStorage 改为不共享**：目前所有壁纸工程共用同一份 `localStorage`（WE 里各 web 壁纸同源），
   设置面板覆盖、事件开关（`wb.events.state.v1`）、`wb.swe.events.v1` 等会跨皮肤互相串；需改为按工程隔离
   （例如 key 前缀带 slug/工程名，或改用 IndexedDB/每工程独立分区），并兼容已有旧 key 的迁移/读取。
2. **粒子的预热（prewarm）与随机数改为与游戏相同的机制**：
   - prewarm：按 Unity 语义以 `lengthInSec` 预演（而非当前「模拟到 `maxNumParticles` 或 30s」的近似，
     `ParticleAnimator.ts:6358-6388`），并核对 `prewarm` 期间发射/子发射器行为；
   - 随机数：解码并输出 prefab 的 `randomSeed` / `autoRandomSeed`，运行时有固定种子时使用 prefab 种子
     （取代按系统名长度定种子的 `new Rng(1013 + name.length * 7919)`，`ParticleAnimator.ts:3039`），
     兼容旧 config 回退；同步解决 Ennis_S4 蝴蝶两半分飞等问题（见 §1.10）。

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
