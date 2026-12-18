# TODO

> 最后更新：2026-12-18
> 本文件只保留**尚未完成 / 未优先处理**的事项；已完成的审查修复与落地记录已从本文件移除
> （历史见 git；自定义事件系统、事件文件化等旧记录归档在
> `docx/_archive/2026-10/TODO_落地记录_2026-10-21.md`）。
> 设计真相：`PLAN_自定义事件系统_2026-10-18.md`、`PLAN_事件配置文件_2026-10-19.md`、
> `RESEARCH_粒子系统复刻参考.md`。

## 1. 待办

### 1.1 事件 / 面板

| # | 项 | 现状 / 下一步 |
|---|---|---|
| 1 | **m4a 在 WE 的 CEF 里真机取证** | 工具就绪、未跑。用 `scripts/deployWe.ts <工程目录> --audio-check` 验证；取证前 `audio.extOrder` 的 m4a 保持末位 |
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
| 10 | 页脚「恢复默认」加二次确认 | 现在单击即重载 |
| 11 | 列表型覆盖（`phases` / `*Kinds`）的版本迁移机制 | 没有，与旧存档兼容同一件事 |

### 1.4 新需求（未开工）

#### N1 画面自适应可关闭，并支持自由选择画布显示范围

- 允许关闭 `fitAspect` 自适应，按设计画幅比例展示；非设计比例窗口需明确留边/填充策略，不能变形或意外露黑，且可逆。
- 设置面板中可平移 / 缩放 / 选择要显示的画布矩形，随时预览、一键恢复默认。
- 设置持久化到 `localStorage`（`wb.swe.settings.v1` 覆盖层），默认值保持当前行为不变。
- 涉及：`initScene.ts`（走景唯一真源，不要第二套换算）、`settingsStore.ts`、`settingsPanel.ts`、`touchZones.ts` / `index.ts`（热区与字幕锚点同在下一套取景中投影）、`designFrame.rectAtZ` 的消费者（区分“原始设计画幅”与“当前可见范围”）。
- 验收：关闭自适应各比例无变形/无露黑；开启自定义取景后所有层、热区、字幕锚点对齐；刷新保留；恢复默认回到现行为；`_regress/77` / `97` / `102` 零回归。

#### N2 回到壁纸时重置播放状态从头播放（可开关，默认关闭）

- 面板加开关；**默认关闭**（保持现有“暂停位置恢复”语义）。
- 开启后，页面可见 / focus / WE 取消暂停等恢复入口统一：取消或复位当前动作与排队事件/语音，回到待机；收起字幕并停止当前语音（或从头播，不允许残留/旧队列补播）；BGM 从 0 开始；计时器与调度状态合理复位，保留首次进入的自动问候规则。关闭时逐字保持现行为。
- 涉及：`audioMaster.ts`（统一 reset/restart，保持注册制，不在 bgm/voice 各自加监听）、`wePauseSignal.ts`（仍是唯一 `setPaused` 赋值点）、`index.ts`（统一恢复入口）、`touch.ts` / `idleSequence.ts` / `voiceBubble.ts`、`settingsStore.ts` / `settingsPanel.ts`。
- 验收：开/关两态；visibility/focus/WE resume 三入口；BGM `currentTime`、语音停止/重播、动画回待机、字幕清理、队列不补播；`_regress/66` 等不得回归。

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
- **S8 配置侧待补**：
  - 部署版 `trail01` 缺 `shape.boxX/boxY`（prefab 50×300）与 `renderer.alignment=Local`；`fx_touch1_glow/_1` 缺 renderer alignment=Local；
  - S8 `trail01.velocity` 的曲线在 prefab 有非线性每键切线，当前 schema 只有首/尾斜率、`keysAt` 为线性；需扩展每键切线/Hermite 插值（`fx_touch1_glow` 等已有 config 可同步）。
- **S9/S8/S6 已部署 WE 工程尚未同步此轮引擎与配置**：需重新 build + `deployWe.ts`（S9 还要合并新 `nodeQuat` / `niao.shape.boxY=0` 到部署 config；S8 合并上述配置）。
- **Cone `nodeQuat` 路径 `rho/su`、`t/su` 的 `s*u=0` 防御**（P3）：当前配置非零，加守卫即可。
- **Unity 基准未入库**：`_regress/115` 固化公式与合成数据，Unity 探针工程/输出不在仓库（本机 `D:\Unity\exp\pprobe`）；可补 reference fixture / golden test。115 未强制 public 与 demo config 逐字段同步（public 为本地 gitignored 素材）。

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
