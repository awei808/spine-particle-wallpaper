# TODO

> 最后更新：2026-12-18（P1 剩余 #23–#25 已修；代码审查 6 P0 + 14 P1 全部清零）
> 本文件只回答「下一步做什么」。**已完成的过程记录**（自定义事件系统、事件文件化 A/B/C/D 四批、
> `weight:0` bug 复盘、事件族 / 恢复默认首批）已整份归档到 `docx/_archive/2026-10/TODO_落地记录_2026-10-21.md`。
> 设计真相：`PLAN_自定义事件系统_2026-10-18.md`（字段 / 条件 / 调度 / 校验）、`PLAN_事件配置文件_2026-10-19.md`（文件格式）。
> 编号沿用旧 §4 的 1–9，新增项接 10 起，方便对旧记录。

## 0. 代码审查遗留（2026-10-23 全量审查的剩余项）

> 审查报告：`REVIEW_全面代码审查_2026-10-23.md`（6 P0 / 14 P1 / 33 P2）。
> **P0-1 ~ P0-6 已全部修复**，明细见 §1.9 的落地记录。
> **P1 中 #12–#22（11 条具体缺陷）已于 2026-12-17 修复**，明细见 §1.11。
> **P1 剩余 #23–#25 已于 2026-12-18 完成**（测试脚本/CI、strict、P2 清理），明细见 §1.12。
> ⇒ **审查报告的 6 P0 + 14 P1 全部清零**；下面只留 P2 里未列入 #25 的边角项（按需再开）。

### 0.1 P1 中等（#23–#25 已于 2026-12-18 全部完成）

| # | 项 | 结果 |
|---|---|---|
| 23 | **无 `test` 脚本、无 CI** | ✅ 新增 `scripts/runRegress.ts` 总入口；`npm test` 先 `npm run build` 再顺序跑全部 `_regress/*_回归_*.ts`（45 个，含 114），不再测旧 bundle；`.github/workflows/ci.yml`（含子模块构建、`npm run typecheck`、`npm test`）。64/65/93 等脚本补齐 events.jsonc 与 demo 素材回退 |
| 24 | **`tsconfig` 没开 `strict`** | ✅ `"strict": true`；`include` 纳入 `src/` + `scripts/` + `_regress/`；`threejs-spine-3.8-runtime-es6/core/src/*` 路径映射到子模块 build 的 `.d.ts`；全仓 `npx tsc --noEmit` 0 错误（原 61 + scripts/regress 一批判空/联合类型错误已修） |
| 25 | **其余 P1/P2** | ✅ 死代码：`validateSubEmitters` 接入 `index.ts` 装配期、删 `toNumber`/`toEnum`/`probeHud.setVisible`/`VideoAnimator` 死代码、`pagehide` 统一调 12 个 `dispose()`；泄漏：`bgmPlayer.armUnlock` 摘监听、`settingsPanel` flashTimer/drag 清理、`SpineAnimator`/`touchZoneOverlay`/`touchController` dispose 补齐；每帧分配：`pointerTrail` & `ParticleAnimator` 原地压缩/模块级常量/丝带环形缓冲/空帧不标脏。回归：`_regress/114`（43 条） |

### 0.2 遗留观察

- ~~`_regress/93` 的 D3 FAIL~~ ⇒ ✅ **2026-12-17 已修**：旧断言没带 `ctx.zone='hand'`，误把 `when.ctx.zone` 门控的 `custom:hold-hand` 也算进期望；现带 ctx 对照可达条数，同时把 E1 的空断言改为直判 `channelsOf(on:[])`（`93` 现 25 PASS）。
- `packages/threejs-spine-3.8-runtime-es6` 子模块指针指向 `b160f53`（`perf(mesh): only flag needsUpdate…`），**该提交不在任何远端分支上** ⇒ 别人 clone 会 fetch 失败。要么推到自己的 fork 并改 `.gitmodules` 的 url，要么退回 `bd54703`

### 0.3 本地环境（2026-12-17 复核）

- **`D:\手游文件夹\灵魂潮汐` 已被清理**：之前的解包资源、生成器/校验脚本、文档全部丢失，
  包括 `docs/02_部署与发布.md`（「三个壁纸工程的标准部署」）。现在 `D:\手游文件夹` 下只剩
  `spine-wallpaper-engine/`（本仓库）、`灵魂潮汐-resource/`（原始 APK/数据）、`tkfm/`、
  `soultide-live2d-spine-tools/`。
- 还能用的壁纸成品：WE 部署目录 `<WE>/projects/myprojects/` 下的
  `星见亚砂-盛夏游乐场9.21`（S9，已随 2026-12-17 修复重部署）、`蝶语吟花S6`
  （已随 2026-12-17 修复重部署，D1/D2 两项绕过已撤）、`星语心恋S8`（bundle 仍是 2026-10-23 旧引擎）。
- 下文引用为「外置工程树」的脚本/证据（`21_生成配置.py`、`_验证_花循环边界.py`、
  `out/shot/bl_game_vs_we.png`、`step2_web_p3` 等）**均已不在本机**，路径只作历史记录。

---

## 1. 待办

### 1.1 事件 / 面板

| # | 项 | 现状 / 下一步 |
|---|---|---|
| 1 | **m4a 在 WE 的 CEF 里真机取证** | 工具就绪、未跑。`npx ts-node --transpile-only scripts/deployWe.ts "<WE>\projects\myprojects\音频自检_验收" --audio-check` ⇒ WE 用自己的 CEF 打开 `audio-check.html`（普通浏览器测的不是 CEF，编解码器编译开关不同，不能替代）。本机 headless 已绿：现场录 AAC/MP4 约 9.3 KB，解码 0.511s / 44100Hz。**取证前 `audio.extOrder` 的 m4a 保持末位** |
| 2 | 面板 v2：自绘单行文本输入 | 未开工。隐藏 `<textarea>` + 自绘 caret ⇒ 才能新建**全新台词**（v1 只能从现有条目继承） |
| 3 | 面板开放 `pick.group` / `pick.cooldownMs` | 未开工，已复核 `settingsPanel.ts` 里确实没有这两个控件。引擎已支持，v1 只暴露优先级与「每天一次」 |
| 4 | `greetingRanges` 彻底退场 | 只剩"时段数值的出处"身份，**引擎不读** —— 改它不会改变行为 |

> ✅ 2026-10-21 已完成：**默认项 + 档案分页 + 事件文件指南**。
> ① 对齐基准缺省翻成**按画幅宽**（`initScene` / `settingsStore.readView` 两处同向、只认 `'height'` 例外值；`config.example.json` 显式写死）；
> ② **节日族默认打开** —— `config.example.json` 声明 normal/festival/custom 三族且都标 `default:true`，并给老存档做**一次性补勾**（`settingsStore.mergeNewFamilyDefaults` + 覆盖层新字段 `phasesSeen`：只补"没见过的新族"，用户之后取消勾选**不会**被回补）；
> ③ **档案分页** —— 顶部「全部 / 按事件族 / 按通道分组」三视图，后两种再按族 / 按组分页签（`archive.ts` 的 `Row.grp` / `Row.fam`，`rowCount()` 返回当前视图行数）；行数少了 ⇒ 缩放放大回 1 ⇒ 字变大；
> ④ **指南** —— 档案页脚与设置面板「事件开关」页都写明：详细信息（条件 / 动作 / 粒子 / 念白 / 语音）在 `assets/events.jsonc` 看，**自定义事件也在同一个文件里实现**。
> 回归：`_regress/100_回归_默认项与档案分页.ts`（25 条断言：默认项 4 + 补勾迁移 5 + 分页 13 + 指南 3），另附最小 DOM 替身 `_regress/100_dom_stub.ts`。

> ✅ 2026-10-22 已完成：**热区跟着对齐基准走**（用户报「换按宽/按高后热区不动，点手点不中」）。
> 根因：`u0..v1` 被当成**视口分数**，与取景无关；`design` 区虽会投影，但两种写法口径不统一。
> 落点：`zones[].fit`（缺省 **`width`**）+ `zones[].aspect`（缺省设计比例）—— 先把分数按
> 声明基准还原成**设计画布像素**，再按本帧取景投影（`touchZones.ts` 的
> `fitRectToDesign` / `designRectToFit` / `convertFitRect` / `uvRectToViewport`）；
> 换算工具：`scripts/convertZones.ts`（`npm run convert-zones -- <config> --to design`）。
> 回归：`_regress/102`（33 条：换算往返 / 两基准在设计比例重合 / 均匀缩放 k=(Wd/Hd)/A /
> 跨比例命中同一画布 / 非法值降级 / 真实 config 兜底仍覆盖全屏）+ `_regress/77`（55 条，零回归）
> + `_regress/97`（三分辨率真实点击，12 条）。

> ✅ 2026-10-21 已完成：**热区分区**（`hand` / `head` + `zones[].design` 跨分辨率坐标）。
> 落点：`config.json` 的 `touch.zones`、`events.jsonc` 的 `custom:hold-hand`（`when.ctx.zone="hand"`，已去掉 `weight:0`）。
> 回归：`_regress/77`（E 组 8 条投影断言）+ `_regress/97`（三分辨率真实点击）。
> 补记见 `PLAN_触摸热区自定义与重叠_2026-10-17.md` §10。

### 1.2 CPU（P2 清理项；分析报告已归档到 `_archive/2026-10/`）

| # | 项 | 现状 |
|---|---|---|
| 6 | `initScene.ts:517` 删掉 `mousemove` 的 `preventDefault()` | 仍在（行号已从 :496 移到 :517，2026-10-21 复核） |
| 7 | 6 个骨架的 mousedown / mouseup 收敛成共享分发器 | 未做，仍各自 `addEventListener` |
| 8 | ~~发布态探针默认关~~ | ✅ **2026-10-23 已完成**：`webpack.common.js` 改 `env?.probe ?? 'off'`；生产 `devtool: 'source-map'`（外置）；`config.json` 的 `probe.enabled → false`。★ 注意 `__PROBE__` 只是**缺省值**（`probe.ts` 不做 DCE），真正省 CPU 的是 config 那一刀 |
| 9 | `ParticleAnimator.buildGeometry` 加 dirty 判定 | 未做 |

### 1.3 恢复默认（首批已落地，收尾两项）

| # | 项 | 现状 |
|---|---|---|
| 10 | 页脚「恢复默认」加二次确认 | 现在**单击即重载**，没有确认 |
| 11 | 列表型覆盖（`phases` / `*Kinds`）的版本迁移机制 | 没有，与 §2 的存档兼容是同一件事 |

### 1.4 demo = S9（展示窗口 + 教程示例）

> 定案（2026-10-23）：demo 用 **S9（星见亚砂_盛夏游乐场）**，身兼二职——
> ① 项目展示窗口；② 教新人怎么接自己的素材。取代原先"把探针工程搬进来"的提法。
> ✅ **2026-10-24 已完成**（`9411283`）：`demo/S9_盛夏游乐场/` 整包入库（58 个文件：
> 素材 / 贴图 / 语音 / 骨架 / `bundle.js` / `project.json` / `preview.jpg`），
> `demo/README.md` 已补「从零接入」教程与 §五 许可免责。
> **口径变更**：`public/assets/*` 仍一律不入库，但 `demo/S9_盛夏游乐场/` 是唯一例外——
> 随仓库携带 S9 素材（原「素材不入库、目录留空」作废）。

### 1.5 长期观察项

粒子系统：Sub Emitters 引擎接线（P5-b）、真皮肤验收（P5-c）、Shape 缺的 Donut / Rectangle /
BoxShell / BoxEdge / Mesh / Sprite —— 三个产物 0 用例。

### 1.6 文档债

`src/` 里 14 处注释还写着 `docx/TODO.md §2.1 / §2.5 / §2.6`（粒子分布口径、锥形发射、碰撞模块等），
**这些章节在本文件里已不存在**（§2 现在是"已知限制"）⇒ 引用全部失效，读者按图索骥会找不到。
需逐个改指到 `RESEARCH_粒子系统复刻参考.md` 或 `config.type.ts` 自身的注释。
涉及：`src/animator/ParticleAnimator.ts`（约 8 处）、`src/config.type.ts`（约 5 处）、`src/subEmitterConfig.ts`（2 处）。

### 1.7 粒子渲染与 Unity 的差异（2026-10-25 定案）

> 来源：S6（芙丽希娅_蝶语吟花）花粒子排查。
> ⚠️ **2026-12 清理后**：S6 外置工程树、生成器 `21_生成配置.py`、证据脚本 `_验证_花循环边界.py`、
> 对照图 `out/shot/bl_game_vs_we.png` 已丢失（`Downloads/` 的 50s 录屏也不在）；本机只剩 WE 部署目录的
> 成品工程 `蝶语吟花S6`（仍跑 2026-10-23 旧 bundle，config 仍带绕过：hua01/hua02 `maxNumParticles=2`）。
> 下表「现行绕过」列是清理前的记录；撤绕过只能直接改 `蝶语吟花S6/assets/config.json` 并重部署新 bundle。
> **`12294d5` 已修 D1 / D3**；D2 的 pivot 消费公式也已落到 `buildGeometry`（顶点偏移 + 绕锚点旋转，quad/mesh 同式）。
> 2026-12-17 复核：S6 两项绕过已撤并重部署；另修 `RotationModule` 按归一化寿命逐帧求值（`_regress/109`）。

| # | 差异 | 症状（S6 实测） | 现行绕过（S6 生成器，已不可用） | 状态 / 剩余修复 |
|---|---|---|---|---|
| D1 | **burst 先于寿命结算**。Unity 同帧内先回收死亡粒子、再发射 ⇒ maxN=1 也能同帧替换；本引擎相反 ⇒ 重发被占坑拒绝 | burst-only + 循环 + lifetime≥cycleSec 的系统，周期边界后**消失一整个周期**：hua01/hua02 可见 20s → 消失 20s → 40s 才重生（资产 maxN=1） | `21_生成配置.py` 给 hua01/hua02 `maxNumParticles +1`（同帧"旧死新生"替换；残存 ≤0.2s/次的浮点跨整竞态间隙，2-3 帧/20s，不可感知） | ✅ **已修**（`12294d5`）：`ParticleAnimator` 的 update 把寿命结算/回收挪到 burst 发射前。✅ **2026-12-17 已撤绕过**：S6 `hua01/hua02` `maxNumParticles` 回 1、重部署当前 bundle；45s 模拟复验 count 全程 1 |
| D2 | **`renderer.pivot` 只在 mesh 渲染模式生效**（bundle `if(4===this.rMode…)`），billboard 不消费。Unity 的 ParticleSystemRenderer.pivot 对 billboard 同样生效：锚点钉在粒子位置，quad 绕锚点刚体旋转 | S6 `hua01/hua02` 的 pivot=[0,+0.5,0] 是全 prefab 39 个粒子节点里**仅有的非零项**；不消费 ⇒ 花低半直径（≈290/273 单位）、几乎全在画布外（用户报"向日葵没碰到窗户下沿"） | `21_生成配置.py` 烘焙进位置：`y += pivot[1] × startSize × localScale`（prefab 单位，×k 同常）。代价：rotCurve（±2°）的摆动中心仍是 quad 中心而非锚点 ⇒ 花边缘 ≤10 单位误差，实测可忽略 | ✅ **2026-12-17 复核已实现**：`ParticleAnimator.buildGeometry` 统一式消费 pivot（顶点偏移 + 绕锚点旋转，quad/mesh 同式），`_regress/73` 按实录口径；S6 `hua01/hua02` 已撤位置烘焙（`y=-568.542857` / `-518.7`），新引擎+资产值几何与旧引擎+绕过逐位一致 |
| D3 | **update 的 dt 钳到 0.1s**（Unity 无钳制） | ① CDP/驱动验证时大步长被吃：`step(17, 1)` 只前进 0.1s（`_验证_花循环边界.py` 第一版踩过）；② 真实掉帧 >100ms 时粒子进入慢动作 | 验证脚本一律连续 0.1s 小步进 | ✅ **已修**（`12294d5`）：钳制上限 0.1s → **1/3s**（对齐 Unity `maximumDeltaTime` 缺省），验证可正常大步进 |

**回归面提醒**：S8 / S9 / demo 走同一粒子管线——D2 修复并撤绕过后，需各跑一遍
30（对照实录）/ 31（隔离图）口径复核（`_regress/46` 审计脚本本机也不存在），确认既有观感零回归。
原 50s 游戏实录（`Downloads/Screenrecorder-2026-10-24-23-28-59-479.mp4`）已不在本机；历史结论：
游戏侧花粒子**全程连续、无 20s 周期性消失**，两次全帧变暗是全局压暗（对照区同步），非粒子行为。

### 1.8 已知观感问题（只记录，不分析原因）

| 项 | 现状 |
|---|---|
| ~~**S6「蝶语吟花」两个 `hua` 底部硬切边仍可见**~~ | ✅ **2026-12-17 已修**：根因是 `Fx_xk_hua_01/02.png` 源贴图底边被平切（素材限制），按宽对齐在 16:10 等窄视口多露出设计画幅下方才可见；新增引擎字段 `fadeBelowDesignFrame`（设计画幅下边界外线性 alpha 淡出）+ S6 `hua01/hua02` 配 `50`，已部署 S6 工程与本地服务器。详见 `docx/ISSUE_S6蝶语吟花底部硬切边_2026-12-17.md` |

---

### 1.9 2026-10-23 落地记录（代码审查 P0 全清）

> 审查报告 `REVIEW_全面代码审查_2026-10-23.md`；6 条 P0 已全部修完并各有回归 + 反向验证。

### P0-5 `eventLog.groups` 持久化 tick，重载后撞号（1 行代码，2 处）

`groups` 的值是自增的 `tick` 号（"本 tick 已出过同组的一条"），而 `tick` **每次重载从 0 重开**。
改前 `save()` 把它一起落盘 ⇒ 重载前最后用到 tick 7，新会话第 7 次 resolve 时
`groups['g'] === 7` **恰好命中** ⇒ 该互斥组整组被判"已消费" ⇒ 通道静默哑一次，零日志。

- `eventScheduler.ts` 的 `save()`：`copy.groups = {}`（不落盘）
- `createEventLog` 的读盘分支：`state.groups = {}`（**旧存档的脏值必须读进来就丢**，
  否则要撑到本次会话第一次 `commit` 才被覆盖）
- 保留字段本身而不是 `delete`：`save()`/读取分支都还判 `parsed.groups` 是否存在，
  删掉会让老存档走 catch 分支、把 `entries` 一起丢了
- 回归：`_regress/86` 新增 **B14/B15/B16**（用同一份 storage 建两个实例精确复现"重载"）

### P0-6 `main()` 裸 fetch，失败即黑屏 / 永远没字幕

WE 是 `file://`。工程自己在 `voicePlayer.ts:102-108` 与 `eventValidate.ts:12` 都记录过
"fetch 在此受 CORS 限制且各版本行为不一"，而**其它所有资源**（`.skel`/`.atlas`/贴图）
本来就靠 XHR（`AssetManager.ts:48`）—— 唯独 config 与事件表交给 fetch，是口径分裂。

失败后果分两档：config 读不到 ⇒ **黑屏**（`main()` 第一条语句，unhandled rejection，
桌面看不到 DevTools）；events 读不到 ⇒ **更隐蔽**：画面正常、BGM 正常、点击有动作，
只是字幕与语音永远不出现，用户只会报"没字幕"。

- **新增 `src/assetText.ts`**：`readTextFile()`（XHR 封装）/ `readJsonFile()`。
  关键点：① ★ `file://` 下 `status` 恒为 **0**，只判 200 会让本地部署**全部**读不到 config；
  ② 必须设 `timeout`（路径写错时某些 CEF 既不 `onerror` 也不 `onload` ⇒ 永久 pending）；
  ③ `overrideMimeType('text/plain; charset=utf-8')`（`.jsonc` 扩展名不认识，否则中文乱码）；
  ④ 去 BOM（Windows 编辑器常见）；⑤ 失败**不抛异常**，返回人话 `reason`
- `eventsFile.ts` 的 `defaultFetcher` 改为基于 `readTextFile`
- `index.ts`：config 走 `readJsonFile`；新增 `showFatal()` 屏幕红条（id 用
  `#__fatalErr`，与 `initScene` 每帧增删的 `#__fitErr` 分开）；events 失败**也打红条
  但不 return**（画面还能用，只是不说话）；顶层 `main()` → `main().catch(...)`
- 回归：`_regress/106`（20 条断言：status=0 / 各类失败原因 / 超时 / MIME / BOM /
  JSON 语法错误 / 缺省读取器不是 fetch / 顶层是 `main().catch`）

### 顺带（本轮同批修的）

- **P0-3 纯台词事件**（见 `_regress/104`）：真支持"只播字幕"，新增 `textOnlyUntil`
  让 `isBusy()` 覆盖字幕停留期（否则待机 tick 会插嘴打断台词）
- **P0-4 手动触发记账**（见 `_regress/105`）：新增 `triggerManual` 统一入口，
  补三层闸门 + `beginTick`；`commit(manual=true)` 只写 `lastAt` 不涨配额
- **触摸通道漏抽变体**：`pick` 只调漏斗没调 `resolveEventVariant` ⇒ `variants` 在
  点击路径完全失效（永远播基准那条）
- **生产包体积**：6.61 MB → 1001 KB（内联 sourcemap 改外置 `bundle.js.map`）

---

### 1.10 新需求（2026-12-17 用户登记，未开工，待后续 AI 实现）

#### N1 画面自适应可关闭，并支持自由选择画布显示范围

- **现状**：`initScene.ts` 总是按 `fitAspect`（`'width'` / `'height'`）做全屏自适应：`fitAspect:'width'` 锁可见宽、
  纵向自适应，`'height'` 锁可见高、横向自适应，画布始终铺满视口；设置面板「画面调整」目前只有
  「按宽 / 按高」二选一，不能关闭自适应，也不能不改 `config.json` 就平移/缩放/选择可见画布范围。
- **需求**：
  1. 允许用户**关闭画面自适应**；关闭后按设计画幅（`config.width × config.height`，当前工程 1700×750）
     的原始比例展示，不再随窗口比例拉伸/改变取景（需要明确并实现：非设计比例窗口下如何留边/填充，
     且不能出现内容变形或未被覆盖的黑边；关闭自适应应是可逆的用户设置）。
  2. 允许用户**自由选择画布显示范围**：在设置面板中能直观地平移 / 缩放 / 选择要显示的画布矩形
     （或等价的水平偏移、垂直偏移、视野缩放等参数），随时预览与微调，一键恢复默认；
     目标体验是“轻松自由修改显示画面”，而不是只能改 `config.json` 后重载。
  3. 设置持久化到 `localStorage`（`settingsStore.ts` 的 `wb.swe.settings.v1` 覆盖层），刷新/重启后保留；
     默认值必须与当前行为一致（老工程不改配置时零变化）。
- **涉及模块（供实现参考）**：
  - `src/initScene.ts`：取景/画幅/投影的**唯一真源**（`fit` 计算、`camera`、`designFrame`）；
    不要另写第二套取景换算。`fov` / `cameraX` / `camY` / 可见宽高的计算需支持关闭自适应和自定义画布矩形，
    并正确处理 `resize`。
  - `src/settingsStore.ts`：新增覆盖层字段与 `SettingsView` 映射（含默认值/校验/恢复默认）；
  - `src/settingsPanel.ts`：「画面调整」页加开关、取景参数/画布范围调整控件（WE 无键盘/滚轮，控件需可用
    鼠标拖拽或按钮/滑杆完成；避免原生表单在 WE CEF 的兼容问题）、预览/重置；
  - `src/touchZones.ts` / `src/index.ts`：热区、鼠标坐标、字幕锚点等必须随同一套取景投影，
    自定义取景后不能出现画面动了热区没动；
  - `designFrame.rectAtZ` 及其消费者（`clipToDesignFrame`、`fadeBelowDesignFrame`）：
    “设计画幅”的语义不能被用户自由取景破坏，需明确“原始设计画幅”与“当前可见范围”的关系；
  - 回归：补覆盖取景换算往返、持久化/恢复默认、热区投影（`_regress/77` / `97` / `102` 现有断言不得回归）。
- **验收**：
  - 关闭自适应后窗口任意比例均按设计画幅正确显示，无内容变形、无意外露黑（按既定留边/填充策略）；
  - 开启自定义取景后所有层（贴图 / Spine / 粒子 / 遮幅）、热区、字幕锚点在同一取景下对齐；
  - 刷新后设置保留；恢复默认回到当前 `fitAspect` 行为；现有 S9/S6/S8 默认行为零回归。

#### N2 回到壁纸时重置播放状态从头播放（可开关）

- **现状**：从其他页面/窗口回到壁纸（页面可见性变化 / 窗口重新获得焦点 / WE `setPaused(false)`）时，
  当前实现按“继续播放”恢复：动画接着暂停帧播放、语音从暂停位置继续、BGM 从暂停位置继续；
  `AGENTS.md` 明确要求 `audioMaster.ts` 是唯一暂停控制点、`wePauseSignal.ts` 是唯一 `setPaused` 赋值点、
  语音必须从暂停位置恢复（本需求不能破坏这些架构不变量，应做成显式可选行为）。
- **需求**：
  1. 设置面板增加开关（允许用户自由开启/关闭；**默认关闭**以保持现有恢复语义，开启后生效）。
  2. 开启后：当用户从其他页面/应用回到壁纸（visibility 变可见、window focus、WE 取消暂停等入口统一处理）时，
     重置播放状态并**从头播放**，而不是继续未播完的内容：
     - 当前进行中的角色动作/动画取消或复位并回到待机（idle / 常驻序列按设计重置）；
     - 当前字幕立即收起，当前语音停止并从头发播（或取消当前语音，按“从头播放”定义统一处理，
       不能让旧语音继续/残留）；排队中的待播动作/语音/事件队列按合理语义清空，避免回到壁纸后补播旧队列；
     - BGM 从头（0 秒）重新开始循环播放，而不是从暂停位置继续；
     - 计时器（待机、问候延迟、字幕停留等）与事件调度状态按需要复位，避免刚回来就触发不合时宜的旧事件；
       同时保留现有「打开壁纸/首次进入」的自动问候规则不受破坏。
  3. 关闭开关时：逐字保持当前行为（语音/BGM 从暂停位置恢复、动画接着播），不额外重置任何状态。
- **涉及模块（供实现参考）**：
  - `src/audioMaster.ts`：统一提供 reset/restart 能力（BGM + 语音），保持注册制，**不要在
    `bgmPlayer.ts` / `voicePlayer.ts` 各自新增 visibility/pause 监听**；
  - `src/wePauseSignal.ts`：仍是唯一 `setPaused` 赋值点；通过 `subscribePause` 接收恢复信号，
    保证引用计数不被破坏；
  - `src/index.ts`：统一处理恢复入口（`visibilitychange` / `focus` / WE 恢复），调用动画控制器、
    字幕、调度器、idleSequence、音频总闸的重置；注意与现有 `tryResumeEvent('focus'/'visible')`、
    自动问候延迟的去重关系；
  - `src/touch.ts` / `src/idleSequence.ts` / `src/voiceBubble.ts`：取消当前动作与队列、回 idle、
    收起字幕的接口；
  - `src/settingsStore.ts` + `src/settingsPanel.ts`：新开关的持久化、默认值与面板控件（建议放在
    「画面调整」或独立行为设置区，文案写清“回到壁纸时从头开始播放”）；
  - 回归：补新回归（开关开/关两态；visibility/focus/WE resume 三种入口；BGM `currentTime`、
    语音停止/重播、动画回到待机、字幕清理、队列不补播）；现有音频暂停/恢复测试（`_regress/66` 等）不得回归。
- **验收**：
  - 开启：从其他页面切回后，动画/语音/BGM 均从头开始，不残留旧字幕、旧语音或旧动作队列；
  - 关闭：与当前行为逐字一致（继续暂停位置恢复），暂停期间仍不出声/不动画；
  - 开关状态重启后保留，默认关闭。

---

### 1.11 2026-12-17 P1 缺陷落地记录（审查报告 P1-2 ~ P1-12，TODO #12–#22）

> 全部为行为缺陷修复；每条都有回归断言。验证基线：`npx tsc --noEmit -p tsconfig.json` 0 错误、`npm run build` 成功、纯函数回归（66 / 82–113 等）全绿。

| TODO# / 审查号 | 修复结果 | 回归 |
|---|---|---|
| #12 / P1-2 | `settingsPanel.fitPanelScale` / `disclaimer.fitContent` / `archive.fitContent` 三处同构修复：写 `--wb-ui-s` 的判据改为「实际要写入的 `s * localK`」与 `appliedScale` 比较，循环内外各落一次 ⇒ `K_MIN` 触底后全局缩放变更不再冻结 | `_regress/111` A 段 |
| #13 / P1-3 | `settingsPanel.ts` 抽出 `gapSliderToMs/gapMsToSlider`、`standbySliderToSec/standbySecToSlider`、`formatStandbySec`；读数由滑块当前格反算，`syncFromDraft` 把网格值回写 `draft`；待机滑块改为 0–300s 分段刻度（0–60s 每格 1s、其后每格 6s，默认 25s / 30s 可精确表达，支持 0s 立即触发） | `_regress/111` B/C 段 |
| #14 / P1-4 | `touch.ts`：动作计数与 `onAction` 统一进 `fireStarted()` —— 排队项等 Spine `listener.start`（真正开播）才回调/计数，开播前被 dispose/覆盖的永不回调；无排队前驱（叠加模式/空轨）仍同步回调。`manual` 改为 `trigger(entry, source, manual?)` → `ActionPlayPayload.manual` 随动作保存，`index.ts` 不再用一次性 `nextCommitIsManual`（防止延后开播时串标记/泄漏给自动事件） | `_regress/112` A 段、`105` G 段、`60` |
| #15 / P1-5 | `touch.ts` 交接窗口保护放宽到所有 `source`（greet/standby/touch 一视同仁，窗口内返回 false 不记账不出字幕）；`idleSequence.ts` 序列 gap 推进定时器在 `track0.next != null` 时让位（不 `setAnimation` 丢弃已排动作），等动作完成后经 `onActionFinished → resume()` 继续 | `_regress/112` B 段、`60` |
| #16 / P1-6 | 新增纯模块 `src/eventPool.ts`：`isKindPoolEntry` / `poolOfKind` 统一判据 `enabled !== false && kind && on 非空`，`index.ts` 的池（`hasChat` / `poolSize` / 全 weight:0 告警）与档案/漏斗同口径 | `_regress/112` C 段 |
| #17 / P1-7 | `initScene.ts` 抽出纯函数 `computeFitBase()`：无可用 `texture` 层时 `base.z` 回退到设计深度 `-|height|/(2·tan(fovDesign/2))`（`bottom=0`）；`halfH`/`camY`/`halfHD` 保持有限。`FitResult.noTextureBase` + `warn()` 单独说明「无 texture 底色层/相机设计深度兜底」，不再混进泛泛露黑 | `_regress/113` A 段 |
| #18 / P1-8 | `bgmPlayer.ts` 新增 `suspended` 闸门：暂停期间 `start()` 只记意图不创建元素/不 `play()`，`resume()` 从头起播；`audioMaster.ts` 创建时读取 `wePauseSignal.isPaused()` 与 `document.hidden`（两路合成：任一为真即暂停，visibility 不覆盖宿主暂停）；`wePauseSignal.ts` 新增 `armPauseSignal()` 提前安装（`index.ts` 模块顶层调用）且 `subscribePause()` 订阅时回放当前态；`armUnlock` 交互解锁改为走 `start()` 并防止重复挂监听 | `_regress/113` B/C 段、`66` |
| #19 / P1-9 | `bgmPlayer.ts` 照 `voicePlayer` 三条口径补 `ended`：`ensure()` 挂 `ended` 监听清 `wasPlaying`，`atEnd()`（`ended` 或 `currentTime >= duration - 0.05`）在 `pause()` / `resume()` 双重判断，`loop:false` 自然播完后恢复不再从 0 重播 | `_regress/113` B4 段 |
| #20 / P1-10 | `eventsFile.ts`：行注释同时认 `\n` 与 `\r`；扫描器通过可选 `StripJsonCommentsDetail` 记录未闭合块注释起点，`parseEventsFile` 直接报「块注释未闭合（起始第 N 行 第 M 列）」；`lineColAt` 支持 `\n`/纯 `\r`/`\r\n`（CRLF 只算一次）；`JSON.parse` 无 `position` 时报错位置退化为 `cleaned.length` | `_regress/91` A9/A10/C9–C11 |
| #21 / P1-11 | `conditions.ts` 统一 `time.start === end` = 全天：`inspectCondition` 不再报非法、`compileCondition` 恒真、`describeCondition` 输出 `时段 全天`；`config.type.ts` 注释同步四处同口径；`_regress/85` A4 改为钉一致性 | `_regress/85` A4/A5 |
| #22 / P1-12 | `conditions.ts` 抽出 `parseTimeLeaf` / `parseCalendarLeaf` / `parseCtxLeaf` 供 compile/inspect/describe 共用；`month/day/weekday/idleMs` 加 `Number.isFinite` / 整数校验，坏日历/上下文不再打出 `NaN月NaN日`；**行为明确化**：非法 `calendar`/`ctx` 求值改为恒假（与 `dates` 同口径），非法 `time` 保持原有 fail-open 恒真 | `_regress/85` G 段/A5、`88`/`90` |

**同批顺手**：`_regress/93` 的 D3 失败按实际数据修正（补 `ctx.zone='hand'` 对照可达条数）；E1 的空断言改为直判 `channelsOf(on: [])`。

**2026-12-17 二次复核补修（对照外部审查意见逐条核实）**：

- `ParticleAnimator.spawn()`：出生帧剩余时间 `spawnAge >= life` 的短寿命粒子不再入列（此前会在帧末已到期后仍被模拟/渲染一帧；dt 上限 1/3s、最短寿命 0.05s 可达）。仍走完全部构造/随机抽签以保持 RNG 序列不变。`_regress/107` [8a]。
- `ParticleAnimator.step()` 连续发射改为按本帧有效区间交集积分：`startDelay` 在帧中途结束时只算 delay 之后的段；`looping=false` 帧跨过 cycle 终点时只算到 cycle 终点（此前整帧按 `emitTime < cycle` 开关会多算/漏算）。常规 `startDelay=0`/`looping=true` 走 fullFrame 快速路径，逐位不变。`_regress/107` [8b]/[8c]。
- `bgmPlayer`：`resume()` 的 `play()` 被拒改走统一 `onPlayRejected`（暂停期间延迟起播后再被自动播放策略拒绝时，补挂 `armUnlock` 交互重试，不再永久静音）；`atEnd()` ε 从 50ms 收紧到 1ms 并排除 `loop:true`（距结束不足 50ms 暂停不再丢剩余片段/不误判 ended；循环 BGM 暂停不再跳过 `pause()`）；`pause()` 在 `ended` 但未暂停的异常态仍确保 pause。`voicePlayer.atEnd()` 同口径收紧 ε / 排除 loop，并在 `pause()` 时确保暂停。`_regress/113` B6–B8。
- 回归加强：`_regress/109` 改为 `looping:false` + 读取**寿命末前一帧的旧粒子**（断言 `age≈19.98s` 且 rot 回到起始角，避免读到同帧替换的新粒子）；`_regress/111` 改为派发真实 `window resize` → 各模块监听 → rAF → fitContent 链路；`_regress/112` A 段补 `manual=true` 随排队动作传到开播载荷（记账见 `105` G 段）；`initScene.calc()` 的取景几何抽成纯函数 `computeFitView()`，`_regress/113` 直接调用生产函数而非重抄公式。

> #23（`npm test`/CI）、#24（strict + `scripts/`/`_regress` 类型检查）、#25（P2 清理）已于 2026-12-18 完成，见 §1.12。
> 审查报告的 P0 / P1 至此全部清零；§0.1 保留 P2 未列入 #25 的边角项备查。

---

### 1.12 2026-12-18 P1 收尾落地记录（TODO #23–#25 / 审查 P1-13 + P2 清理）

> 验证基线：`npx tsc --noEmit -p tsconfig.json` 0 错误、`npm run build` 成功、`npm test` 全部 45 个 `_回归_` 脚本通过（本机 public 素材与 demo 素材两种回退均绿）。

**#23 `npm test` + CI**

- `package.json` 新增 `"typecheck": "tsc --noEmit -p tsconfig.json"` 与
  `"test": "npm run build && ts-node --transpile-only scripts/runRegress.ts"` ——
  **先构建再跑**，避免 65/67/69/75/76 读到的 `dist/bundle.js` 是上一次构建产物。
- 新增 `scripts/runRegress.ts`：扫 `_regress/*_回归_*.ts` 稳定按编号排序执行，
  任一非 0 退出即整体失败；素材自动定位（`WK_*` 环境变量 > 本机 `public/assets` >
  仓库内 tracked `demo/S9_盛夏游乐场/assets`），并固定把 `WK_BUNDLE` 指向本次构建产物。
- 新增 `.github/workflows/ci.yml`：递归 checkout 子模块 → 根 `npm ci` →
  `npm ci && npm run build` 子模块（其 `build/` 不入库，且 tsconfig 路径映射的 `.d.ts` 在那里）→
  `npm run typecheck` → `npm test`（Node 18）。
- 回归可移植性补齐：`64/65` 在 `subtitle.dialogues` 缺失时从同目录 `events.jsonc` 读；
  `93` 事件路径支持 `WK_EVENTS` / `WK_CONFIG` 同目录 / `public/assets` / demo 回退，
  且 D2b 对 `custom:dawn-greet`（仅本机 public 素材有）按实际表内容给期望。
- `_regress/README.md` 补 114 与新编号（下一可用号 115）。

**#24 `tsconfig` 开启 `strict` + 纳入 scripts / _regress**

- `tsconfig.json`：`"strict": true`；`include` 加入 `./scripts/**/*.ts` 与 `./_regress/**/*.ts`；
  新增路径映射 `threejs-spine-3.8-runtime-es6/core/src/*` → 子模块 `build/core/src/*`
  （`_regress` 直接 import 子模块源码子路径，避免把没开 strict 的子模块 `.ts` 拖进检查）。
- 修完 strict 报出的问题：`bgmPlayer` / `voicePlayer` 的 `el: HTMLAudioElement | null`、
  `index.ts` 一批模块级/局部可空引用、`initScene` 的 `scene/renderer/camera | null`、
  `idleSequence` / `touch` 的 `TrackEntry | null`（`listener = null` 显式切回可空类型）、
  `probe.hud | null`、`touchZones` 的 `isFiniteNum` 收窄（改为先取局部原始值再转 number）、
  `settingsPanel` 闭包内 `selActionPhase` 改用局部 const、以及 `scripts/migrateEvents.ts` /
  多处 `_regress` 的判空与夹具类型（`as unknown as`、`!`）。运行行为零改动。

**#25 P2 清理（死代码 / 泄漏 / 每帧分配）**

- 死代码接线：
  - `index.ts` 装配期调用 `validateSubEmitters(configs)`，校验警告落到控制台
    （纯函数、无副作用；引擎仍不消费 `subEmitters` 字段 —— P5-b 才接线）；
    `_regress/75` 的产物边界断言随之改为**包含**校验器字符串。
  - 删除零调用导出：`settingsStore.toNumber` / `toEnum`、`probeHud.setVisible`；
    `VideoAnimator.update` 的死代码 `milliSec` 删除；`wePauseSignal` 注释同步。
  - `index.ts` 新增 `pagehide` 统一销毁 `disposeAll()`：`settingsUI` / `disclaimerUI` /
    `archiveUI` / `touchController` / `idleSequence` / `zoneOverlay` / `pointerTrail` /
    `spineAnimators` / `audioMaster` / `bgmPlayer` / `voicePlayer` / `voiceBubble`；
    `spineAnimators` 数组在装配时收集实例。
- 监听器 / 定时器泄漏：
  - `bgmPlayer.dispose()` 摘除 `armUnlock` 挂的 3 个 document 监听并置 `disposed`
    （之后 `start/pause/resume` 与迟到的 `play()` 拒绝回调不再重挂/起播）。
  - `settingsPanel`：`bindDrag` 返回清理函数收集进 `panelDisposers`；chip 的 3s
    `flashTimer` 收集进 `flashTimers`；`dispose()` 统一清掉（拖动途中销毁也摘 5 个捕获监听）。
  - `SpineAnimator` 新增 `dispose()`（按同引用摘 mousedown/mouseup、移出场景、释网格）；
    `touchZoneOverlay` / `voiceBubble` 的 boot rAF 在 dispose 时 `cancelAnimationFrame`；
    `touchController.dispose()` 额外摘掉 `trackEntry.listener`；`touch.ts` 补可空类型。
- 每帧分配：
  - `pointerTrail.ts`：`advance` 原地压缩、`prevNdc` 用标量字段、quad 符号表模块级常量、
    空粒子/零 `drawRange` 早退、仅在 `n > 0` 时标脏并设 `updateRange` 区间上传。
  - `ParticleAnimator.ts`：寿命结算原地压缩 `particles`；quad 常量表模块级；
    丝带轨迹改**环形缓冲**（预复用点对象，无 `unshift` O(n) 搬移）并去掉每段 `tri` 嵌套数组
    （模块级 `writeTrailVert` 直接写顶点）；快照 `trailPts` 改读 `trailCount`。
- 回归：新增 `_regress/114_回归_清理项与资源释放.ts`（43 条：静态接线断言 + bgm/audioMaster/
  settingsPanel/触摸排队 dispose 运行时监听计数 + pointerTrail 空帧/区间上传 + 丝带环形缓冲运行时顺序/上限）。

**2026-12-18 二次审查补修（GPT6.1sol 审查发现的 4 条 P2 + 1 条 P3，均已核实并修复）**：

- **`pagehide` vs bfcache（P2）**：`pagehide` 在进入 back/forward cache 时也会触发
  （`event.persisted === true`），页面只是冻结、恢复后沿用同一份状态 ⇒ 改为只在
  `persisted === false` 时 `disposeAll()`，避免普通浏览器「后退」后控制器/音频/面板全被销毁却
  仍在渲染的回归。
- **排队触摸 TrackEntry.listener 漏摘（P2）**：`touch.ts` 新增 `attachedEntries` 集合记录本控制器
  挂过 listener 的全部 entry（end/dispose/complete 时移出），`dispose()` 按集合全摘，
  不再只清 `activeEntry` 一条；排队模式下 track 0 上等待接力的 entry 也不会残留闭包监听。
  `_regress/114` B5 用假 state 两条动作入队后 dispose 断言两条 `listener === null`。
- **主 rAF 链未停（P2）**：`disposedAll` 提到 main 作用域并在 `render()` 开头早退（销毁后不再
  调度下一帧、不碰已释放对象），由 `_regress/114` A11 钉住。
- **自动播放监听/定时器未释放（P2）**：`startAutoPlay()` 的启动问候 `setTimeout`、待机
  `setInterval`、visibility/focus 监听与 `subscribePause()` 退订句柄全部保存，`disposeAll()`
  先清掉它们再销毁模块；`_regress/114` A12 钉住。
- **回归 A6 断言范围过宽（P3）**：改为只截取 `disposeAll` 函数体检查 11 个 dispose 调用，
  并把 A5/A7/A10 同步收紧；A5 另断言 `persisted` 跳过。

---

## 2. 已知限制

| 坑 | 说明 |
|---|---|
| `step2_web_p3` 的 `events.jsonc` 不会自动同步 | ⚠️ 2026-12 清理后 `step2_web_p3` 与 `21_` / `22_` / `49_` 生成脚本均已不在本机（仅作历史记录）。原行为：三个脚本只产出 `step2_web` 的；`_p3` 是手工渲染对照副本，重跑生成器不会同步过去 —— 要同步就重跑一次 `migrateEvents --to-file --write`，或整份复制 |
| 素材侧不在 git 里 | `public/assets/` 的 `config.json` 事件族声明、`events.jsonc` 的节日 `phase`、语音 / BGM 都只在**本机**生效（仓库不带 `public/assets` 素材；唯一例外是已入库的 `demo/S9_盛夏游乐场/`）；README 有声明配方 |
| ~~老存档的新事件族不会自动勾上~~ | ✅ 2026-10-21 已修：`mergeNewFamilyDefaults` 在启动时补勾"标了 `default` 且没见过"的族，并用 `phasesSeen` 记账 ⇒ 补一次、之后用户取消勾选不会被回补。**作者新增族时记得标 `default: true`**，否则不会被强加给用户 |
| 春节日期要每年手动追加 | `when.dates` **不做农历换算**（那是要每年校对的数据，错一天等于过节过错了），2026–2031 的初一已写进 `public/assets/events.jsonc`，**每年往数组追加一行** |

---

## 3. 归档去向

- 落地过程记录：`docx/_archive/2026-10/TODO_落地记录_2026-10-21.md`（本文件精简前的原样快照）
- 已完结的分析报告（CPU 五连等）：`docx/_archive/2026-10/`，索引见 `docx/_archive/README.md`
- `docx/` 现在只留：本清单 + 两份 PLAN（字段真相 / 文件格式真相）+ `PLAN_触摸热区`（§1.1-5 的前置设计）
  + `RESEARCH_粒子系统复刻参考`（引用型资料）

