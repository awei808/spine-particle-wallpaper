# TODO

> 最后更新：2026-12-20
> 本文件只保留**尚未完成 / 未优先处理**的事项；已完成的审查修复与落地记录已从本文件移除
> （历史见 git；自定义事件系统、事件文件化等旧记录归档在
> `docx/_archive/2026-10/TODO_落地记录_2026-10-21.md`）。
> 设计真相：`PLAN_自定义事件系统_2026-10-18.md`、`PLAN_事件配置文件_2026-10-19.md`、
> `RESEARCH_粒子系统复刻参考.md`。

## 1. 待办

### 1.1 事件 / 面板

| # | 项 | 现状 / 下一步 |
|---|---|---|
| 2 | 面板 v2：自绘单行文本输入 | 未开工（隐藏 `<textarea>` + 自绘 caret），才能新建全新台词；v1 只能继承现有条目 |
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

| # | 项 | 现状 |
|---|---|---|
| 12 | 自由取景时字幕显示位置的适配 | 未做（本次只记录）。气泡锚点/字幕位置仍按自适应取景的设计画框投影，切换到「按最大画幅自由取景」并平移/缩放后，字幕没有跟着新的可见范围走；后续要按自由取景的同一 `viewRect` / 锚点重投影。 |

### 1.5 粒子系统：剩余差异（有意义，但非当前优先）

> 2026-12-18 已修复并回归（`_regress/115`）：限速 dampen 公式 / 总速度钳制 / by-speed 读钳后速度、
> 重力不乘 localScale、CurveMode（TwoCurves）、锥形方向 `tan(angle)·ρ/ρ_max`、m_Scale 显式 0、
> S9 qiqiu/niao `nodeQuat` 位置+速度投影、逐属性独立随机系数、limit=0 零上限、以及 S9 配置补齐。
> 以下为**仍未做/仍近似**的项，当前 S6/S8/S9 观感可接受，不阻塞发布：

- **SubEmitters 未在运行时接线**（P5-b）：只做配置校验；`subOnly` 也不阻止独立发射。当前 S6/S8/S9 config 均未使用。
- **Shape 类型缺口**：Donut / Rectangle / BoxShell / BoxEdge / Mesh / Sprite 落到锥形兜底；当前三套 config 只用 2/4/5/8/10。
- **Noise 的近似**：
  - 自实现 Perlin/Curl 场 + gain 校准，绝对量级不可与 Unity 逐值对齐；quality Low/Medium 未完整还原；
  - `nodeQuat`（S9 qiqiu/niao）下仍用屏幕 `p.x/p.y` 采样、力加在屏幕 x/y，未做本地 3D 坐标投影；需等噪声 3D/专项改造（优先级低）。
- **Prewarm 非 Unity 精确语义**：当前模拟到粒子数达上限或超时（S9 qiqiu 约 4s 填满 7 颗，Unity 年龄分布更老）；保留现有近似。
- **S6 随机 gravityModifier 被压成中值**：prefab 为 `0.1~0.15`（lizi_san）/`0.3~0.5`（touch2_huaban_2），config 写死 0.125 / 0.4；需 schema 支持随机 gravity。
- **S6 hua01/hua02 `looping=false` 改为常驻循环**：有意适配，非严格 Unity 循环；保留（需原版实录再定）。
- **模块只实现视觉子集**：Color over Lifetime 仅 alpha（无 RGB 梯度）、Size over Lifetime 缺分轴、CustomData 针对扫光路径；系统内粒子排序（`sortMode`）未实现。
- **S8 配置侧待补**：S8 `trail01.velocity` 的曲线在 prefab 有非线性每键切线，当前 schema 只有首/尾斜率、`keysAt` 为线性；需扩展每键切线/Hermite 插值（`fx_touch1_glow` 等已有 config 可同步）。
- **Cone `nodeQuat` 路径 `rho/su`、`t/su` 的 `s*u=0` 防御**（P3）：当前配置非零，加守卫即可。
- **Unity 基准未入库**：`_regress/115` 固化公式与合成数据，Unity 探针工程/输出不在仓库（本机 `D:\Unity\exp\pprobe`）；可补 reference fixture / golden test。115 未强制 public 与 demo config 逐字段同步（public 为本地 gitignored 素材）。

#### 1.5.1 全皮肤粒子模块缺口清单（来源：`work/audit/spine_particle_modules_scan2.json`，2026-12-20）

> 扫描范围：全皮肤背景/实体粒子 801 个 + 动作特效粒子 494 个（共 1295 个 ParticleSystem）。
> 口径：扫描脚本按 prefab 原始 typetree 标出「壁纸素材用到、引擎尚未完整实现」的模块/字段。
> 优先级：**P0** 出现广/直接视觉影响；**P1** 局部明显或模块较大；**P2** 低频/边缘/需先复核。
> 说明：表中部分字段引擎已有近似路径（如 `startDelay` 常量、CustomData `vector0_0`、`uvSingleRow`），
> 实现时先核对 `ParticleAnimator.ts` / 解码器是否真的未消费，再按表补齐。

| 优先级 | 扫描 key | 系统数 / 皮肤数 | 说明 / 待办 |
|---|---|---:|---|
| P0 | `colorMode_1` | 876 / 101 | Color over Lifetime 的 Gradient 模式：当前只取 alpha，缺 RGB 颜色曲线 |
| P0 | `colorOverLifetime_RGB` | 105 / 35 | Color over Lifetime 的非白 RGB 渐变（与上一项一起实现） |
| P0 | `colorMode_3` | 76 / 37 | Color over Lifetime 的 TwoGradients（双渐变逐粒子选择） |
| P0 | `emitterVelocityMode_1` | 369 / 45 | 发射器速度继承模式（部分皮肤 `InheritVelocity`/运动发射器相关）需逐项核对实现 |
| P0 | `startDelay_nonzero_variation` | 543 / 67 | `startDelay` 随机/曲线变化区间，当前只支持常量 `scalar` |
| P0 | `startDelay_mode0` | 539 / 67 | `startDelay` mode0 但 `scalar != minScalar`：先核对是否 residue；若为有效范围需支持 |
| P1 | `startDelay_mode3` | 4 / 2 | `startDelay` TwoCurves 模式 |
| P0 | `gravityModifier_twoConstants` | 227 / 45 | 随机两常量重力，当前被压成中值（`S6` 已记录同问题） |
| P0 | `gravityModifier_curve` | 20 / 10 | 重力曲线模式 |
| P0 | `noise_size_rotation_amount` | 232 / 74 | NoiseModule 的 `sizeAmount` / `rotationAmount` 尚未接线 |
| P0 | `clamp_multiplyDrag` | 90 / 31 | `ClampVelocityModule.multiplyDragByParticleSize/Velocity` 的完整语义 |
| P1 | `sizeSeparateAxes` | 55 / 27 | Size over Lifetime 分轴曲线（当前只用 X 曲线） |
| P1 | `rotationSeparateAxes` | 54 / 19 | Rotation over Lifetime 分轴 |
| P1 | `rotation3D` | 32 / 16 | 3D 初始旋转（当前只消费 Z 分量） |
| P1 | `subemitter_type_0` | 62 / 15 | SubEmitters 运行时接线（Born/普通子发射器） |
| P1 | `SubModule_enabled_real` | 36 / 14 | 实际配置了子发射器 prefab 的 SubModule |
| P1 | `subemitter_type_2` | 6 / 3 | SubEmitters 死亡触发类型 |
| P1 | `ringBufferMode_1` | 34 / 13 | Ring Buffer 模式 1（Looping） |
| P1 | `ringBufferMode_2` | 53 / 16 | Ring Buffer 模式 2（Ping-Pong） |
| P1 | `trail_sizeAffectsWidth` | 20 / 10 | Trail 宽度受粒子尺寸影响 |
| P1 | `trail_noInheritColor` | 16 / 11 | Trail `inheritParticleColor=false` |
| P1 | `trail_dieWithParticles_false` | 7 / 6 | Trail `dieWithParticles=false`（粒子死后丝带继续衰减） |
| P1 | `trail_worldSpace` | 6 / 5 | Trail `worldSpace` |
| P1 | `trail_textureMode_2` | 5 / 5 | Trail textureMode 2（Tile） |
| P1 | `trail_textureMode_1` | 2 / 2 | Trail textureMode 1（DistributePerSegment） |
| P1 | `cullingMode_3` | 38 / 14 | Culling Mode = AlwaysSimulate |
| P1 | `cullingMode_1` | 4 / 2 | Culling Mode = PauseAndCatchup |
| P1 | `CustomDataModule_enabled_curves_single` | 15 / 8 | 单通道 CustomData 曲线：复核现有 `vector0_0` 路径是否覆盖所有组件/流 |
| P1 | `CustomDataModule_enabled_curves_multi` | 2 / 2 | 多通道 CustomData 曲线 |
| P1 | `CustomData_extra_streams_or_components` | 5 / 3 | CustomData 额外 stream/组件（vector0_1..、vector1_x） |
| P1 | `moveWithTransform/worldspace` | 16 / 5 | Simulation Space = World（粒子脱离发射器移动） |
| P2 | `shape_unimplemented_17` | 12 / 6 | Shape = Donut（当前落锥形兜底） |
| P2 | `shape_randomDirectionAmount` | 9 / 5 | Shape 随机方向分量 |
| P2 | `emission_rateOverDistance` | 6 / 2 | 按移动距离发射（rateOverDistance） |
| P2 | `uv_singleRow` | 11 / 3 | TextureSheet Single Row：引擎已有部分实现，复核/补测试 |

### 1.6 文档 / 环境

- `src/` 里仍有注释引用已不存在的 `docx/TODO.md §2.x`（粒子分布/锥形/碰撞模块等），需改指
  `RESEARCH_粒子系统复刻参考.md` 或 `config.type.ts`；涉及 `ParticleAnimator.ts` / `config.type.ts` / `subEmitterConfig.ts`。
- 本地环境：`public/assets/` 为本地开发素材（gitignored）；`demo/S9_盛夏游乐场/` 为唯一入库演示工程；
  原 `D:\手游文件夹\灵魂潮汐` 清理后外置生成器/录制脚本已丢失。

## 2. 已知限制

| 坑 | 说明 |
|---|---|
| 生成脚本不在本机 | 原 `21_生成配置.py` / `step2_web_p3` / `49_` / `22_` 等已随清理丢失，配置需手工维护或在后续管线重建；`events.jsonc` 与 `config.json` 改动需同步 |
| 素材侧不在 git 里 | `public/assets/` 的事件配置、语音、BGM、贴图只在本地生效；README 有声明配方 |
| 春节日期要手动追加 | `when.dates` 不做农历换算，每年向数组追加一行 |
| WE 约束 | 无键盘/滚轮；原生表单控件在 CEF 可能崩；大面积 `backdrop-filter` 崩溃率高；rAF 在 WE 暂停时冻结而 `Date.now()` 继续 |

## 3. 归档去向

- 历史 TODO / 过程记录：`docx/_archive/2026-10/TODO_落地记录_2026-10-21.md` 及 git 历史
- 分析报告：`docx/_archive/`
- 当前文档：本清单 + 两份 PLAN（事件字段 / 事件文件格式）+ 触摸热区 PLAN + `RESEARCH_粒子系统复刻参考.md`
