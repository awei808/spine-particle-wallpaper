# TODO

> 最后更新：2026-12-21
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

| # | 项 | 现状 |
|---|---|---|
| 6 | `initScene.ts` 删掉 `mousemove` 的 `preventDefault()` | 仍在 |
| 7 | 6 个骨架的 mousedown / mouseup 收敛为共享分发器 | 未做，仍各自 `addEventListener` |
| 9 | `ParticleAnimator.buildGeometry` 加 dirty 判定 | 未做 |

### 1.3 设置 / 恢复默认

| # | 项 | 现状 |
|---|---|---|
| 11 | 列表型覆盖（`phases` / `*Kinds`）的版本迁移机制 | 没有，与旧存档兼容同一件事 |

### 1.4 画面调整 / 自由取景

（暂无待办。自由取景下字幕「按游戏位置」无法应用，已改为面板标注并在运行时降级回退为底部字幕条；底部字幕条与自由定位不受影响。）

### 1.5 粒子系统：剩余差异（有意义，但非当前优先）

> 2026-12-18 已修复并回归（`_regress/115`）：限速 dampen 公式 / 总速度钳制 / by-speed 读钳后速度、
> 重力不乘 localScale、CurveMode（TwoCurves）、锥形方向 `tan(angle)·ρ/ρ_max`、m_Scale 显式 0、
> S9 qiqiu/niao `nodeQuat` 位置+速度投影、逐属性独立随机系数、limit=0 零上限、以及 S9 配置补齐。
> 2026-12-21 已完成 P0/P1 以及 P2 / 剩余项补全（decoder → scene adapter → we_projector → config schema →
> runtime → Python/TS 回归）：Color RGB 梯度、gravity/startDelay 曲线、形状 15/16/17/18、方向随机量、
> rateOverDistance、simulationSpace 移动发射器、culling 离屏暂停/补算、Trail textureMode 3/4 + RGB、
> sortMode、per-key 切线 Hermite、UV SingleRow 解码修复、SubEmitter inherit.duration。详见
> `docs/reports/REPORT_粒子系统P0补全_2026-12-21.md`、`REPORT_粒子系统P1补全_2026-12-21.md`、
> `REPORT_粒子系统剩余项_2026-12-21.md`。以下为**仍未做/仍近似**的项，当前 S6/S8/S9 观感可接受，不阻塞发布：

- **模块近似与未覆盖字段**：
  - `rotation3D` 以 2D 正交投影近似；Ring Buffer 的模式行为由合成回归固定，尚无 Unity runtime golden 逐值对照；SubEmitter inherit size/duration 也无父/子不同缩放组合的 Unity golden 对照。
  - `cullingMode` 已按相机可见矩形/视锥实现离屏暂停（`PauseAndCatchup` 分块补算，上限 30s；无 viewport 信息的无头回归按可见处理）。发射器在离屏期间用 `emitterVelocity` 移动并与补算组合时，补算阶段按当前发射器位置近似（未重放历史路径）。
  - `simulationSpace='world'` 的移动发射器已实现局部坐标反向补偿（`emitterVelocity` 或外部更新 `mesh.position`）；仅跟踪平移，发射器旋转/缩放变更未跟踪。
  - CustomData stream 0 的 component 0/1 用于现有 UV/扰动路径；其他 stream/component 解码保留为 metadata，暂不影响 geometry。
  - Trail textureMode 3 RepeatPerSegment / 4 Static 与 RGB / TwoGradients 已实现；Static 的冻结 U 按粒子累计世界行程记录（与 Unity 2022.3 实测对齐）。**已有 S6/S8 config 若未重新生成，仍缺 `tangentsA/B`、`colorOver*ColorKeys` 等新字段，会继续走旧的线性/alpha-only 路径**；需要批处理重新生成或同步既有 config。
  - 形状 Mesh/Sprite 族（`6 Mesh` / `13-14 MeshRenderer/SkinnedMeshRenderer` / `19-20 Sprite*`）仍落圆盘兜底并写 warning：1295 个系统使用数为 0，当前解码器不携带网格/精灵几何数据；Donut / Rectangle / BoxShell / BoxEdge 已实现（`_regress/126`）。`ShapeModule.alignToDirection` / `randomPositionAmount` 未接入运行时（扫描 9 条 randomDirectionAmount 已实现，randomPositionAmount 仅 1 条，alignToDirection 未发现使用）。
- **SubEmitter 运行边界**：已支持 Birth/Death、概率、有限实例池、递归预算/深度保护及 size/color/rotation/lifetime/duration 继承；Manual / Collision / Trigger 无调用路径而不执行，prewarm 期间不触发子系统。池槽在后续 LRU 复用前保持活动，因此循环子系统会继续模拟。inherit.duration 无 Unity golden 逐值对照（按父系统归一化 age/duration 采样子 MainModule 曲线）。
- **Noise 的近似**：
  - 自实现 Perlin/Curl 场 + gain 校准，绝对量级不可与 Unity 逐值对齐；quality Low/Medium 未完整还原；`remapEnabled/remap` 未实现（全包 0 启用）。
  - `nodeQuat`（S9 qiqiu/niao）下仍用屏幕 `p.x/p.y` 采样、力加在屏幕 x/y，未做本地 3D 坐标投影；需等噪声 3D/专项改造（优先级低）。
- **Prewarm 非 Unity 精确语义**：当前模拟到粒子数达上限或超时（S9 qiqiu 约 4s 填满 7 颗，Unity 年龄分布更老）；保留现有近似。
- **S6 hua01/hua02 `looping=false` 改为常驻循环**：有意适配，非严格 Unity 循环；保留（需原版实录再定）。
- **Unity 基准未入库**：`_regress/115`、`126` 固化公式与合成数据/本机 Unity 2022.3 实测值，Unity 探针工程/输出不在仓库（本机 `D:\Unity\exp\pprobe`）；可补 reference fixture / golden test。115/126 未强制 public 与 demo config 逐字段同步（public 为本地 gitignored 素材）。

#### 1.5.1 全皮肤粒子模块缺口清单（来源：`work/audit/spine_particle_modules_scan2.json`，2026-12-20）

> 扫描范围：全皮肤背景/实体粒子 801 个 + 动作特效粒子 494 个（共 1295 个 ParticleSystem）。
> 口径：扫描脚本按 prefab 原始 typetree 标出「壁纸素材用到、引擎尚未完整实现」的模块/字段。
> 优先级：**P0** 出现广/直接视觉影响；**P1** 局部明显或模块较大；**P2** 低频/边缘/需先复核。

> **2026-12-21：全部 P0 / P1 / P2 扫描项已处理并核对**（P2 四项：`shape_unimplemented_17` Donut 实现；
> `shape_randomDirectionAmount`；`emission_rateOverDistance`；`uv_singleRow` 修复 rowIndex/timeMode 解码并补回归）。
> 详见 `docs/reports/REPORT_粒子系统剩余项_2026-12-21.md`。当前扫描无待办项。

### 1.6 环境

- 本地环境：`public/assets/` 为本地开发素材（gitignored）；`demo/S9_盛夏游乐场/` 为唯一入库演示工程；
  原外置生成器/录制脚本所在素材目录清理后已丢失。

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
