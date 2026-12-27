# TODO

> 最后更新：2026-12-27
> 本文件只保留**尚未完成 / 未优先处理**的事项；已完成的审查修复与落地记录已从本文件移除
> （历史见 git；自定义事件系统、事件文件化等旧记录归档在
> `docs/archive/2026-10/TODO_落地记录_2026-10-21.md`）。
> 设计真相：`docs/design/PLAN_自定义事件系统_2026-10-18.md`、`docs/design/PLAN_事件配置文件_2026-10-19.md`、
> `docs/design/RESEARCH_粒子系统复刻参考.md`；完整文档索引见 `docs/README.md`。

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

> 背景：游戏 `MainCity` 场景 `Main Camera` 是正交相机（orthographic size 37.5），
> `mainui.prefab` CanvasScaler 为 1334×750 / match height；引擎当前是透视相机 + 合成 z +
> 1700×750 设计画布。完整审计见
> `docs/reports/REPORT_引擎与游戏基础设定差异审计_2026-12-27.md`
> （另见 `docs/reports/REPORT_非通用兼容逻辑审查_2026-12-26.md`）。

**必须改**

| # | 项 | 现状 / 目标 |
|---|---|---|
| 1 | 投影模型 | 引擎 `PerspectiveCamera` + fov + 合成 z；游戏是正交 UI 相机。目标：增加正交投影模式（保留透视 legacy 兼容），2D 层用常数 `s`，3D 粒子按正交投影。 |
| 2 | 世界单位 / 缩放 / 重力 | 引擎 `s(z)` 按 fov/z 反推、Local scaling 用 `30.0`/`5.0` 魔法数、重力乘 `unitScale`；游戏 1 设计 px = 0.1 世界单位（750px ↔ 75 世界单位）。目标：统一 `worldUnitsPerPrefabUnit`，从 CanvasScaler/Transform 推导。 |
| 3 | CanvasScaler 来源 | 管线只走皮肤 prefab，读不到 CanvasScaler（`gameFraming.available=false`）；真实 CanvasScaler 在 `03_prefabs/ui.ab` 的 `mainui.prefab`（1334×750、match height），相机在 `01_scenes/maincity.ab` 的 `buildplayer-maincity` SerializedFile。目标：读这两个来源并写入 `gameFraming`。 |
| 4 | Spine 轨道 / 混合 | 引擎 track 0 idle + track 2 触摸叠加，`0.25s` mix 硬编码；游戏单角色骨架，动作由 `CfgSoulSpineActionTable` 驱动，mix 应来自骨架 `defaultMix`/动画数据。目标：mix 可配置/读骨架，轨道模型与游戏对齐（叠加可保留为 opt-in）。 |
| 5 | 粒子投影 / 深度 | 引擎透视 fov + 合成 z，粒子顶点 z=0、3D 方向正交投影；游戏正交相机下 z 不改变屏幕尺寸。目标：随投影模型一起改，粒子 z/3D 形状/旋转/排序按正交语义。 |

**可以改**

| # | 项 | 现状 / 目标 |
|---|---|---|
| 1 | 输入 / 热区 | 引擎按 1700 宽设计空间 + 宽适配投影；游戏按 1334×750 按高 Canvas + GraphicRaycaster。目标：热区在游戏 CanvasScaler 空间定义，用同一投影源映射到视口。 |
| 2 | 指针拖尾 / 骨骼跟随 | `pointerTrail.planeZ=-100`、`unproject` 依赖透视相机；游戏无此透视平面语义（桌面扩展）。目标：正交分支/配置化，去 S9 常量。 |
| 3 | 待机 / 问候 / 冷却时间 | 引擎 25s/3s/15s/5s 等自定，cooldown/quota/priority 是扩展；游戏表只有问候时段/StandbyAction/TouchFeedback/MarryAction。目标：写入 config 并标注扩展来源，事件时序与暂停恢复一起测试。 |

> 2026-12-27 子代理调查结论：Spine PMA/straight alpha **保留当前直通 alpha 管线**（V4.4 ETC2 净化 → 反预乘 → 2px RGB bleed），不整体切 PMA；待补 `Screen` 混合预乘的防御性修复（当前游戏 361 个骨骼中 0 个 Screen 槽，属潜在 bug）。

## 2. 已知限制

| 坑 | 说明 |
|---|---|
| 生成脚本不在本机 | 原 `21_生成配置.py` / `step2_web_p3` / `49_` / `22_` 等已随清理丢失，配置需手工维护或在后续管线重建；`events.jsonc` 与 `config.json` 改动需同步 |
| 素材侧不在 git 里 | `public/assets/` 的事件配置、语音、BGM、贴图只在本地生效；README 有声明配方 |
| 春节日期要手动追加 | `when.dates` 不做农历换算，每年向数组追加一行 |
| WE 约束 | 无键盘/滚轮；原生表单控件在 CEF 可能崩；大面积 `backdrop-filter` 崩溃率高；rAF 在 WE 暂停时冻结而 `Date.now()` 继续 |

## 3. 文档去向

- 文件索引与维护规则：`docs/README.md`
- 现行设计：`docs/design/`（事件字段 / 事件文件格式 / 触摸热区 / 批量管线 / 粒子系统参考）
- 已完成报告与审查：`docs/reports/`
- 调研评估：`docs/research/`
- 历史归档与快照：`docs/archive/`（含 `docs/archive/2026-10/TODO_落地记录_2026-10-21.md`）
