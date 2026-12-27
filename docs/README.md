# 项目文档

本目录集中存放项目文档（中文）。**改代码前先读 `design/`，待办只看 `TODO.md`。**

## 目录结构

| 路径 | 用途 |
| --- | --- |
| [`TODO.md`](./TODO.md) | **唯一待办清单**（只保留未完成 / 未优先处理的事项） |
| `design/` | **现行设计真相**与长期参考：字段、格式、闸门顺序、校验、管线方案 |
| `reports/` | 已定位/已修复问题的排查、修复、审查记录（含结论与验证证据） |
| `research/` | 调研评估（尚未落地或已决定不落地，保留结论备查） |
| `archive/` | 已收尾/被取代的文档（只移动不删除；索引见 [`archive/README.md`](./archive/README.md)） |
| [`CHANGELOG_2026-10.md`](./CHANGELOG_2026-10.md) | 2026-10 壁纸更新公告（用户向） |

## 现行设计真相（`design/`）

| 文档 | 内容 |
| --- | --- |
| [`PLAN_自定义事件系统_2026-10-18.md`](./design/PLAN_自定义事件系统_2026-10-18.md) | 事件字段 / 条件 AST / 调度 / 16 码校验 / 迁移；**§1、§7 已被事件文件方案取代**，其余仍为真相 |
| [`PLAN_事件配置文件_2026-10-19.md`](./design/PLAN_事件配置文件_2026-10-19.md) | `assets/events.jsonc` 文件格式、唯一事件源、面板只留「事件开关」 |
| [`PLAN_触摸热区自定义与重叠_2026-10-17.md`](./design/PLAN_触摸热区自定义与重叠_2026-10-17.md) | 热区数据层、设计与重叠裁决（已落地 `src/touchZones.ts`） |
| [`PLAN_批量解包到WE壁纸工程化方案_2026-12-17.md`](./design/PLAN_批量解包到WE壁纸工程化方案_2026-12-17.md) | 游戏资源 → WE 壁纸工程批量管线（P0/P1/P2 已落地，P3 待做） |
| [`PLAN_基础设定与游戏对齐_2026-12-27.md`](./design/PLAN_基础设定与游戏对齐_2026-12-27.md) | 投影模型（透视/正交常数 s、2D 层锚点式基准平面补偿）、游戏基线 `gameFraming` / 世界单位、Spine 轨道与混合模型（overlay alpha 淡入）、粒子正交投影（opt-in，缺省不变） |
| [`RESEARCH_粒子系统复刻参考.md`](./design/RESEARCH_粒子系统复刻参考.md) | Unity 粒子系统语义/模块覆盖的长期参考资料 |

字段语义的最终依据始终是 `src/config.type.ts`；事件文件格式的维护说明写在
`public/assets/events.jsonc` 头部注释里。

## 报告与调研

- **`reports/`**：问题已经处理完的记录，例如 Spine 图集灰线、Colcher_S2 粒子修复、
  Akaset_S4 水流排查、批量管线审查、全面代码审查、CPU 归因等。代码注释会引用这里的取证结论。
  `Lilyiro_S5` 蝴蝶粒子修复与拖尾问题（已定位并修复：Trail `lifetime` 倍率 / 采样 / UV）见
  [`reports/REPORT_Lilyiro_S5蝴蝶粒子修复与拖尾待查_2026-12-23.md`](./reports/REPORT_Lilyiro_S5蝴蝶粒子修复与拖尾待查_2026-12-23.md)。
  Spine 叠加播放（track 2 动作 + track 0 idle）下晚首帧通道沿用 idle 值导致弹跳的排查、
  Freesia_S5 / Asuna_S9 等影响面与候选修复方案见
  [`reports/REPORT_Spine叠加播放晚首帧弹跳_2026-12-24.md`](./reports/REPORT_Spine叠加播放晚首帧弹跳_2026-12-24.md)。
  Freesia_S5 `greet` / `chat` 手腕错位的根因（**2026-12-25 已修复**）：
  `SkeletonMesh` 默认每附件递增局部 `zOffset=0.1`，手掌 `BU4`(z=12.4) 与袖口
  `BU8`(z=2.3) 在透视相机下被投到不同屏幕位置（横向差约 5.8 px）；同平面后 590 帧
  接缝与 Spine PRO 一致，原截图 `u3` 独立配准到 `greet` t=3.7133s（见
  [`reports/REPORT_Freesia_S5骨架插槽深度错位_2026-12-25.md`](./reports/REPORT_Freesia_S5骨架插槽深度错位_2026-12-25.md)）。
  此前的
  [`reports/REPORT_Freesia_S5手部错位独立复核_2026-12-24.md`](./reports/REPORT_Freesia_S5手部错位独立复核_2026-12-24.md)
  与
  [`reports/REPORT_Freesia_S5手部连接排查_2026-12-24.md`](./reports/REPORT_Freesia_S5手部连接排查_2026-12-24.md)
  的「无引擎 bug / 原骨架折角主导」口径已被推翻，仅保留过程记录。
  Mesh 粒子被无条件套 `clipToDesignFrame` 导致 Asuna_S6 烟雾/流线出现直线切边，以及
  Benten_S2 `star`/`qiqiu` 因离屏剔除包围盒未计速度位移而永久冻结的修复（**2026-12-25**）；
  随后按用户决策**整体删除离屏剔除**（所有粒子系统始终模拟，`cullingMode` 仅保留兼容快照）见
  [`reports/REPORT_Mesh粒子裁剪与离屏运动剔除_2026-12-25.md`](./reports/REPORT_Mesh粒子裁剪与离屏运动剔除_2026-12-25.md)。
  该报告 §6 追加 2026-12-26 的 Asuna_S6 烟雾后续：补齐 `_mask02` 第二遮罩槽解码/着色，
  并以 `meshExtendU` 沿 U 延展有限 Mesh 网格消除右侧直切边界（同时覆盖 Akaset_S4 /
  AmaneInori_S2 的 `_mask02`）。
  另见
  [`reports/REPORT_非通用兼容逻辑审查_2026-12-26.md`](./reports/REPORT_非通用兼容逻辑审查_2026-12-26.md)：
  在修复取景垂直锚点后，对引擎/批量管线/粒子运行时/交互层中类似“为单个壁纸或旧 golden
  保留的非通用兼容分支”做了全量审查并列出优先清理项（本文只记录，尚未修改代码）。
  另见
  [`reports/REPORT_引擎与游戏基础设定差异审计_2026-12-27.md`](./reports/REPORT_引擎与游戏基础设定差异审计_2026-12-27.md)：
  对照解包游戏数据（`MainCity` 正交相机、`mainui.prefab` CanvasScaler 1334×750 按高）
  梳理引擎与游戏的基础设定差异（投影模型、世界单位/缩放/重力、CanvasScaler 来源、
  Spine 轨道/混合、粒子投影/深度等），区分“根因级大改”与“独立中小改”，供后续核对。
- **`research/`**：TTS 合成通道三条调研（2026-10 / 2026-12），结论是「TTS 放在离线工具链，
  不做运行时模块」；未落地的方案若重新考虑，先读这里。

## 维护规则

1. **现状放 `design/`，过程放 `reports/`，过时移 `archive/`**（只移动，不删除）。
2. 新的文档按 `类型_主题_YYYY-MM-DD.md` 命名；完成任务后把待办从 `TODO.md` 删除，结论写进代码注释 / 设计文档。
3. **移动或重命名文档时，同步改全仓库引用**：`git grep 'docs/'`，包括 `src/`、`tools/`、`_regress/`、`AGENTS.md`、各 README。
4. 代码注释与跨目录文档引用一律写**仓库根相对路径**（如 `docs/design/<PLAN_file>.md`）；同目录内才可只写文件名。
5. 文档里不提交游戏素材、音频或成段台词；本机路径用占位符（`<root>` / `<WE>` 等），不要写死个人目录。
