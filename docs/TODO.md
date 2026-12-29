# TODO

> 最后更新：2026-12-29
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
  - `rotation3D` 已按 Unity 2022.3 P1Probe BakeMesh 实测实现完整 3D 矩阵（2026-12-29；仅 legacy 2D Velocity 路径保留旧屏幕 2D 口径）；Ring Buffer 行为由合成回归与 reference fixture 固定（无 Unity 逐粒子数值数组 golden）；SubEmitter inherit size 已按 Unity InheritProbe 公式实现（`_regress/152`，无游戏级 golden，仅探针+合成回归）。
  - `cullingMode` 离屏剔除已于 **2026-12-25 整体移除**（`isVisible` / `Pause` / `PauseAndCatchup` 历史重放全部删掉）：所有粒子系统始终模拟，配置里的 `cullingMode` 只在解码层与 `getSnapshot()` 保留用于兼容（见 `_regress/132`；`_regress/123/126/127` 已按“始终模拟”更新）。旧实现曾因发射器在屏外冻结 Benten_S2 `star`/`qiqiu`，移除后不再存在该风险；代价是离屏系统也会持续占用仿真/顶点更新。
  - `simulationSpace='world'` 已跟踪 `mesh.position` / `mesh.quaternion` / `mesh.scale` 的完整 2D 线性投影并补偿粒子位置/速度/轨迹；三维倾斜仅按屏幕投影处理（无透视）。
  - CustomData stream 0 的 component 0/1 用于现有 UV/扰动路径；其他 stream/component 解码保留为 metadata，暂不影响 geometry。
  - 形状 Mesh/Sprite 族（`6 Mesh` / `13-14 MeshRenderer/SkinnedMeshRenderer` / `19-20 Sprite*`）仍落圆盘兜底并写 warning：1295 个系统使用数为 0，ShapeModule 的 `m_Mesh`/`m_Sprite` 探针为 `{0,0}`，解码器/本地 asset cache 无该几何数据；`alignToDirection` / `randomPositionAmount` 已实现（`_regress/127`）。Donut / Rectangle / BoxShell / BoxEdge 已实现（`_regress/126`）。
- **SubEmitter 运行边界**：已支持 Birth/Death/Manual（`ParticleAnimator.triggerManualSubEmitter(index?, particle?)`）、概率、有限实例池、递归预算/深度保护、size/color/rotation/lifetime/duration 继承；prewarm 在 `setSubEmitterBindings` 后补跑并逐帧推进子实例。Collision / Trigger 依赖本工程不复刻的模块数据，仍被校验器剔除。`inherit.duration`：Unity 2022.3.62f2 探针在 Birth/Death/Manual 下观察到 MainModule 曲线始终按父粒子 `age/life` 采样、该位无额外可观测差异，引擎按此实测实现并入库 fixture（`docs/design/RESEARCH…` 所述"父系统 duration/age"口径在该 Unity 版本未生效）。池槽在后续 LRU 复用前保持活动，因此循环子系统会继续模拟。
- **Noise 的近似**：
  - 自实现 Perlin/Curl 场 + gain 校准，绝对量级/Perlin hash 不可与 Unity 逐值对齐；quality Low/Medium 已按 Unity 实测的 1D/2D 势场维度实现（相对幅值校准，非逐值）；`remapEnabled/remap` 已按 Unity 2022.3 公式实现（逐轴 `n→curve((n+1)/2)`；该版本不存在 Multiplicative/Additive remap mode 字段，全包仍 0 启用）。
  - `nodeQuat`（S9 qiqiu/niao）现按节点四元数逆变换到本地 3D 坐标采样噪声再旋回世界投影（`p.z` 保存完整深度），无 `nodeQuat` 路径逐位不变；节点为纯 2D 时的旋转/缩放历史仍按屏幕 2D 近似。
- **Prewarm（2026-12-29 已按 Unity `lengthInSec` 预演）**：`ParticleAnimator.prewarm()` 以 60fps 固定步长推进 `cycleSec`（上限 120s/步数保护），循环/非循环/子发射器按 Unity 语义；S9 qiqiu 等旧近似已替换。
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
- **已知限制/风险（保留，2026-12-29 复核）**：粒子贴图统一开启 mipmap（源 `m_MipCount` 未导出，WebGL1 下
  NPOT 由 three 回退 POT 重采样）；非循环背景粒子按 Unity 单周期（`ringBufferMode=1 PauseUntilReplaced` 只暂停年龄、
  旋转/速度等仍继续——见 §1.10 Andrea_S4 更正；`xingkong` 因颜色 alpha 为常量仍可见）；纯背景 order 组仍按旧 `(order, dfs)` 不按真实 z 重排（背景 `fudgeToZ` 仅同 z 平手/层内微调）；
  `trail.maskUv` 已对齐，`_UV_t`/mask02/raodong 漂移改用全局 `_Time.y`（宿主 wall-clock 或注入），`trail.maxPoints` 按 60fps 估算且钳到 [2,2048]。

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

### 1.10 2026-12-29 排查记录（A 类已修；B 镜头变化待做）

> 来源：用户反馈 + 8 路子代理只读调查（引擎粒子范围审计 / Andrea_S4 光轮+Aurora_S5 蝴蝶 / 镜头变化 / 无 BGM / Alisa_S3 背景盖人；
> 2026-12-29 追加：Andrea_S4 游戏内持续转（Unity 探针）、Ennis_S4 蝴蝶分两半、Ennis_S3 chat 白光遮人）。
> 数据基准：110 个最终输出（`work/_final_test/batch/wallpapers/`）+ `work/extracted/*/scene.json`（1290 个 ParticleSystem）。
> 同日已把 110 个新版部署到 WE `myprojects`（更新 23 + 新建 87；旧 23 个整体备份在
> `work/backups/2026-12-29_pre_final_deploy/we-myprojects`，旧备份与 WE 中的早期副本已删除）。
>
> **A 类已修复（2026-12-29，子代理实现 + 独立审查；回归 `_regress/150`~`152`、管线 378 项、Python 29 项、子模块 59 项全绿）**：
> - **Alisa_S3 绘本页被盖 / 缺画面**：动作特效组内按 `(local_z, sortingFudge, dfs)` 静态 z 排序（sedi 底板不再盖 bendi/renwu/kuang）；`action_effects.py` 普通态/誓约池分开建模（Alisa 9008153 不再泄漏到普通态 `touch2`；Andrea_S4 223006 两池分别注册；Dolores_S3 旧错误 `touch2` 绑定按游戏表消失）；保留全屏绘本页（产品决定）。全量动作特效组统一按 prefab local z + fudge 排序（管线 `test_action_fx_z_order.py`）。
> - **Andrea_S4 光轮不转**：`ringBufferMode=1 PauseUntilReplaced` 只钳 age，旋转/速度/重力继续仿真（`_regress/123` 旧错误断言已改，`_regress/127` 保留 `ringPaused` 标记，`_regress/151` 新增 age 钳制+旋转累计回归）。
> - **Aurora_S5 蝴蝶变小/丝带条纹**：`startRotation3D` 改为完整 3D 矩阵（Unity P1Probe BakeMesh 实测；View/World/Facing `Ry·Rx·Rz`、Velocity `Q_cyc·Ry(-ry)·Rx(-rx)·Rz`、Mesh 与 Z 符号相反；纯 Z+Velocity 走完整 3D；legacy 2D Velocity 保留并注明差异）；Tile UV 距离改为 Unity 世界单位 `dist/(unitScale×37.5)`（mask U 同步，`_regress/124` 更新）；trail 独立材质补 `_mask02`/raodong 并全局 `_Time.y`（`_regress/108/120/135/139` 更新）；`_UV_t`/mask02/raodong 漂移统一 `particleScene.globalTime`（宿主缺省 wall-clock，回归可 `bindParticleScene({getGlobalTime})` 注入）。
> - **Ennis_S4 蝴蝶分两半**：解码输出 `randomSeed`/`autoRandomSeed`（仅 `autoRandomSeed=false` 写出，0 合法），运行时固定种子取代名字长度（缺省回退旧公式）；Mesh 解码 `positionsZ/normals/tangents` 并做 3D 曲面投影（`_regress/152` 真实 fixture）；`FX_qqc/FX_rongjie_ruanbian(_add)` 溶解 shader 实现（`_TintColor`/`_Rongjie_tietu`/`_Edge_width`/`_Ruanying`/`_Alpha`/`_Main_color`/`_Edge_color`，`_add` 预乘）；`Legacy Shaders/Particles/Alpha Blended Ex` 映射 `_TINT2`。
> - **Ennis_S3 chat 白光遮人**：`EffectOrder == 角色 order` 为同层，按 prefab local z（`ui_wz`）再 sortingFudge 排序；`>` 严格在前、`<` 严格在后；子发射器跟随父级 z；同层规则推广到任意 order（含背景-only 非单调组回退旧 gap，Mist_S3 复验）；动作粒子不输出 `fudgeToZ`（静态 z 唯一真源），背景粒子 `fudgeToZ` 有界且 `fudge=0` 不写（仅同 z 平手/层内微调，不跨层重排——全量 874/1290 非零 fudge 仍不跨层重排，属已记录口径）；`ui_wz` 写入解码 meta 与 `_raw_pt_of`。
> - **P0 粒子缺陷**：UV `startFrame` 0..1 相位（`_regress/74` 更新）；`Emission.rateOverTime` 非恒定模式按发射周期采样（Curve/TwoConstants/TwoCurves，系统级确定性 mix）；`Noise.strength`/`positionAmount` 曲线与 separateAxes Y/Z 常量/曲线；`LimitVelocity.magnitude` 曲线按年龄/寿命采样；Main `startSpeed`/`startLifetime` 曲线按发射时刻周期采样；prewarm 改为按 `lengthInSec` 预演（`PREWARM_MAX_SEC=120` 防卡死，子发射器逐帧推进）；trail 独立材质补 mask02/raodong。
> - **P1 粒子缺陷**：UV `cycles<1` 保留小数；Sphere/Hemisphere 真 3D 体积/壳层；Box/Sphere/Cone `m_Scale.z`→`boxZ` 体积；`ForceModule.z` 解码与应用；`startRotation3D` 完整 3D（含 Velocity Z roll、Mesh View+nodeQuat 与 P1Probe 对齐）；`arcMode 1/2` Loop/PingPong；无 Shape 分支写 `localRot`；Renderer `min/maxParticleSize`/`allowRoll` 解码与运行时钳制、`renderMode=4` 无 mesh 告警并回退；动作 prefab `looping` 按真值（动作期间循环，动作结束/取消/重置由宿主 `touch.ts onActionEnd`/`idleSequence.ts onItemEnd`→`index.ts stopActionEffects`→`ParticleAnimator.stopEmitting()` 停发，旧动作迟到 `end` 不误停新动作）；动作 `rateOverDistance` 子发射器沿父轨迹发射（QingDai_S2）；trail width mode2/detached（池上限 64）/maxPoints 钳制；SubEmitter inherit size 按 Unity InheritProbe 公式（父本地粒子尺寸×child startSize×child localScale×child unitScale，Ennis_S3 420.8/210.4，不再放大 2.55×）；`arcSpread!=0` 构造期 warn（全包 0，保留限制）；mesh3D `startSizeZ` 延后采样且常量/等值 TwoConstants 不耗 RNG；低使用模块（Collision/Trigger/Lights/ExternalForces/InheritVelocity 等扫描启用 0）不实现、未知字段不崩溃。
> - **新增/修改回归**：`_regress/150_回归_存储隔离.ts`（90 项，storage 隔离）、`_regress/151_回归_粒子第二批修复.ts`（42 项）、`_regress/152_回归_粒子P1几何渲染.ts`（69 项）；子模块 `tests/run.ts` 59 项、Python 29 项、管线 `unittest discover` 378 项；`npm test` 全量 82 脚本通过。
> - **已知仍保留的限制**：`rotation3D` 的 legacy 2D Velocity 路径与 Unity 纯 Z 3D 投影不同（全包无纯 Z Velocity 3D 配置）；`arcSpread!=0` 未实现；动作 prefab 的 `looping=true` 现由宿主生命周期停发（非 Unity 无宿主独立实例，但语义一致）；背景粒子 `fudgeToZ` 不跨层重排（§1.9 纯背景 order 组仍按旧 `(order, dfs)`）；`work/extracted/*/scene.json` 旧缓存缺 `ui_wz`/新 action 排序，需 `unpack --force` 后重新 `project`（`PIPELINE_VERSION` 未 bump）；`tests/fixtures/ennis_s4_hudie.json` 为真实网格内联 fixture；`Collision/Trigger/Lights/ExternalForces/InheritVelocity` 扫描启用 0 未实现。

**B. 镜头变化皮肤（9 个，当前引擎不支持）**

- 机制：背景 prefab 根 `Animator`（`SoulSpineCell.RootAnimator`：`GotoAppearState` 播 `enter`（誓约 `enter_marry`）；热区点击也 `PlayRootAnimator(name)`），clip 在 `07_animations/dressspine.ab`（10 controller/26 clip，StreamedClip 已可完整解码），动根 `scale/anchoredPosition/eulerZ`（个别动子节点/视差）。
- 名单（与 `enterAction` 非空集合一致）：`Superbia_S2`、`Aria_S2`、`TsukinoMiyo_S3`（enter + greet + touch2）、`Aoling_S3`、`Philodoxy_S3`（多层视差）、`Haliva_S3`、`Clarice_S3`、`Andrea_S4`、`Silenus_S4`（touch 为子层动画）。
- 现状：管线不识别 `Animator`（`prefab_walk.py` 只认旧式 `Animation`），数据全丢；引擎无任何按动作/进入的相机动画（只有静态 `fitAspect/fitAdaptive/frameRect`）。兼容方案：管线提取 `animatorTracks → config.cameraTracks`；引擎用公共 `THREE.Group` 包住全部 2D 层做根 scale/平移/旋转，在 `showDialogue → playActionEffects` 汇合点按动画名触发，进入时播 `enter`；热区/字幕锚点随根变换；估计 3–5 人日（先脚本直写 config 验证 0.5–1 人日）。另：5 个皮肤 `animationName` 被当常驻循环播（`TsukinoMiyo_S3/Silenus_S4=enter`、`Aria_S2=chat`、`Aoling_S3=touch1`、`Netsuki_S3=touch2`），应改为 `idle` 常驻 + `enter` 一次性；`Dolores_S2 TweenScale` 未实现。

**C. BGM 调查（无需修）**

- 110 个皮肤全部有 BGM（`scene.json`/`manifest.json`/config/`assets/bgm/*.ogg` 齐全，与表 `CfgSoulResTable.SpineBGM` 一致）；67 个专属、38 个共用 18 首、5 个通用曲：`HagakureRuri_S2`/`Virgina_S2`→`BGM_SkinMusic01`（主城）、`Satya_S2`→02、`Netsuki_S2`→03、`Asuna_S9`→`Anniversary_03`（三周年）。运行时正常，无 warning。

### 1.11 下一步必做（2026-12-29 用户指定；已完成）

1. **localStorage 改为不共享（已完成，2026-12-29）**：新增 `src/storageScope.ts`，按 `location.pathname` 目录推导稳定 scope（末段 slug + 两路 FNV-1a 32 位哈希，如 `Akaset_S4-3f2a9c1d8b4e6a70`）；所有持久化 key（`wb.swe.settings.v1` / `wb.events.state.v1` / `wb.swe.eventlog.v1`）统一经 `readScopedItem`/`writeScopedItem`/`removeScopedItem` 加 `@<scope>` 后缀；旧全局 key 首次读取按 baseKey 独立 claim（`wb.swe.storage.legacyClaim.v1.<baseKey>`）+ tombstone 迁移，复制失败回滚 claim、被抢 claim 撤销副本，避免多工程重复复制或丢值；恢复默认只清本工程 scoped key，不碰旧全局 key/claim/其它工程；无 `location` 环境回退旧 key（回归兼容）。回归 `_regress/150_回归_存储隔离.ts`（90 项）；`tools/asset_pipeline/frame_thumb.py`、`tools/make_frame_thumbs.py`、`_regress/99B` 已同步。
2. **粒子的预热（prewarm）与随机数改为与游戏相同的机制（已完成，2026-12-29）**：
   - prewarm：按 Unity 语义以 `lengthInSec`（`cycleSec`）预演（`ParticleAnimator.prewarm()`，60fps 固定步长，`PREWARM_MAX_SEC=120`/步数上限保护，子发射器每步推进）；旧「模拟到 maxNumParticles 或 30s」近似删除。
   - 随机数：解码器输出 prefab 的 `randomSeed`/`autoRandomSeed`（仅 `autoRandomSeed=false` 时写，0 合法）；运行时 `rngSeed = randomSeed`（固定种子不再混入系统名），缺省回退 `1013 + name.length * 7919`；同步解决 Ennis_S4 蝴蝶两半分飞（同 seed 两半随机流一致，`_regress/151`/`152`、`tests/run.ts`、Python 解码测试）。
   - 同步完成的相邻修复：`ringBufferMode=1` 只钳 age；`ui_wz` 写入 meta；`particle.py` 补 `dissolve`/`trail` 材质字段与 `we_projector`/`index.ts`/校验器接线。

### 1.12 2026-12-29 Clotho_S3 背景巨大星星（贴图临时修复；引擎根因待修）

- **现象**：`Clotho_S3`（克洛托·幻想彼岸）背景出现一颗巨大白色四角星，与左上一条流星轨迹一起出现/消失；游戏内只有流星轨迹（细线），没有巨大星星。
- **来源**：背景粒子 `liuxing`（`Clotho_S3_Background/Layer_01/Effect/liuxing`，主贴图 `FX_yx_shizixing_01.png`，拖尾 `FX_tuowei04.png`，`nodeRotZ=-17.02°`）的 **billboard 主体**；"流星"是它自己的 Trail 模块。动作 `greet` 的 `fx_greet_shan`（`zxy_gra_sgx_01.png` 3×2 图集，`startDelay=4.0`）是另一个独立粒子（位置/贴图/参数均不同），与背景流星不存在重名或错绑。
- **根因**：原始 prefab 的 `ParticleSystemRenderer.m_MaxParticleSize` 对 `liuxing` 与其 `SubEmitter0` 为 **0.0**（同 prefab 其余粒子为 999/9999）；Unity 把该 billboard 尺寸钳为 0（Trail 用独立材质不受影响）⇒ 游戏只见流星轨迹。管线 `packages/spine-particle-runtime/spine_particle_decoder/particle.py:1109-1113` 只写出 `0 < value ≤ 1` 的 `min/maxParticleSize`，把 `0.0` 当"未设置"丢弃；运行时 `ParticleAnimator.ts:3676/9706` 又把缺省/0 当"无上限"（`rMaxSize > 0 ? rMaxSize : Infinity`）⇒ `liuxing` 按 `startSize 46.64 × localScale 11.6979 × unitScale 1.8416 ≈ 1005` 设计像素画出星形主体，`SubEmitter0` 头部辉光同理。全量 110 套 `config.json` 里 `maxParticleSize` 字段出现 0 次，该钳制实际从未生效。
- **已落地（仅本机产物 workaround，`build/` 被 gitignore，不入库）**：把 `build/wallpapers/Clotho_S3/assets/FX_yx_shizixing_01.png`(128×128)、`FX_Home_glow01.png`(256×256) 替换为同尺寸全透明 PNG（两张贴图在本项目内各只被 `liuxing` / `SubEmitter0` 引用 1 次，拖尾 `FX_tuowei04.png` 未动）；原图备份 `work/backups/20261229_Clotho_S3_texture_fix/`。重跑 `batch --refresh-extracted` 或 `frame-thumbnails` 会重新拷回原贴图，需重做。修复后 8869 实测：流星周期内无巨大星形白斑（白像素计数平稳），拖尾路径未变。
- **待修（引擎/解码，未做）**：解码保留 `m_MaxParticleSize = 0`；运行时对 `rMaxSize === 0` 按"钳到 0"处理（不绘制 billboard，但保留模拟、拖尾、子发射器），并同步 `particleTypes.ts`/校验器/回归；影响所有存在 `maxParticleSize=0` 的 prefab。建议改前先在本机 Unity 2022.3 用 `maxParticleSize=0` 实测确认"钳零"语义（Unity 文档未明说 0，依据是 prefab 数值模式：其余粒子填 999/9999，仅这两项为 0.0）。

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
