# Freesia_S5 手腕错位根因：骨架插槽 `zOffset` 与透视相机（2026-12-25）

> 接续 `docs/TODO.md` §1.6。**本轮只做排查与验证，未修改任何 `src/` 源码**
> （用户明确：暂不着急修复）。
> 本文推翻 `REPORT_Freesia_S5手部连接排查_2026-12-24.md` 与
> `REPORT_Freesia_S5手部错位独立复核_2026-12-24.md` 的「引擎无 bug / 原骨架折角主导」结论；
> 两份旧报告仅保留过程记录。

## 0. 一句话结论

Freesia_S5 `greet` / `chat` 的手腕错位**不是**叠加混合、权重、UV、解码或版本导入问题，
而是 `threejs-spine-3.8-runtime-es6` 的 `SkeletonMesh` 默认给**每个附件递增局部 z**
（`zOffset = 0.1`）：`greet` 里手掌 `BU4` 顶点在 z=12.4、袖口 `BU8` 在 z=2.3（Δz=10.1），
壁纸用**透视相机**，于是同一骨架内不同槽位被投到不同的屏幕位置 ——
第 105 帧手掌相对袖口横向偏 **5.83 渲染像素**（第 111 帧 5.82 px）。
把插槽放回同一平面（只改 `zOffset: 0.1 → 0`）后：

- `greet` / `chat` 各 295 个升级为「掌+袖均完全不透明」的帧，掌袖交界带与 Spine PRO
  工程导出的 NCC 中位数从 **0.348 / 0.363 → 0.987 / 0.988**，**295/295 帧全部改善**；
- 用户原截图 `u3` 独立配准到 `greet` **t = 3.7133 s（第 111.4 帧，30 fps）**，
  整幅角色 opacity 区域 NCC **0.9987**、灰度 MAE 2.77/255；该帧默认深度下腕部与 `u3`
  NCC 0.9953，同平面下只有 0.6804 —— 说明 `u3` 就是这条默认深度路径在 t≈3.713 s 的普通渲染。

## 1. 根因链（代码 + 实测）

### 1.1 运行时给每个附件递增 z

- `packages/threejs-spine-3.8-runtime-es6/core/src/threejs/SkeletonMesh.ts:93`：
  `zOffset: number = 0.1;`
- 同文件 `updateGeometry()`（`173`、`337-338` 行）：遍历 `skeleton.drawOrder`，
  每提交一个带贴图的附件就 `batch.batch(..., z)` 然后 `z += zOffset`；
- `MeshBatcher.ts:90-105` 把该 `z` 写进每个顶点的第 3 个 position 分量。
  因此**同一个骨架内，越靠后绘制的槽位 z 越大**（与时间无关）。

### 1.2 壁纸用透视相机，槽位 z 差 = 屏幕位置差

- `src/initScene.ts:1156-1158`：`THREE.PerspectiveCamera(fit0.fov, fit0.a, 1, 5000)`，
  相机在 `z = 0`；Freesia_S5 主骨架配置 `position.z = -1300`（`build/wallpapers/Freesia_S5/assets/config.json`）；
- `src/animator/SpineAnimator.ts:116-149`：材质 `depthTest = true, depthWrite = false`；
- 投影放大率 ∝ `1 / (1300 - z)`，同一局部坐标 `(x, y)` 在 z=12.4 与 z=2.3 两个平面上
  的屏幕位移差：
  `Δx = x_screen · Δz / (1300 - z)`（`x_screen` 为相对相机轴的水平距离）。
  按 `geometry.cjs` 从真实 `MeshBatcher` 顶点流读出的槽位 z：

  | 动作/帧 | 手掌 `BU4` z | 袖口 `BU8` z | Δz | 理论横向差 `expected_dx` |
  |---|---|---|---|---|
  | `greet` f58 / f105 / f111 | 12.4 | 2.3 | 10.1 | 5.70 / **5.83** / 5.82 px |
  | `chat` f58 / f105 / f111 | 12.4 | 2.3 | 10.1 | 5.70 / 5.78 / 5.78 px |

  （`chat` 另一只手 `BU5` z=12.3、`FX6` z=11.5，Δz=0.8 ⇒ 只偏约 0.46 px；
  用户红线标出的右侧手掌/前臂正是 `BU4`/`BU8` 这组高 Δz 槽位。）
- Spine PRO / Spine 编辑器把全部附件画在同一平面，所以同姿态下不存在这个相对位移。

### 1.3 真实引擎单变量对照（`work/_wrist_proof/experiment.js`）

- 实际页面（`build/wallpapers/Freesia_S5`、1600×900、2× 像素）先真实触发
  `__WB_DIALOGUE__.trigger(42001)` 确认走 `idle` track0 + `greet` track2
  （快照：`track2 mixBlend=0(setup), alpha=1, mixDuration=0, mixingFrom=null`）。
- 随后隔离主骨架，对 `greet`/`chat` 各 360 帧（30 fps）在同一姿势、同一相机、同一贴图、
  同一骨骼状态下渲染两遍：
  1. `raw`：默认 `zOffset = 0.1`；
  2. `flat`：仅把主骨架 `zOffset = 0` 后 `updateGeometry()` 重画。
  每次切换都断言 `bone99` 世界坐标不变、索引数量（4947）不变，确保是单变量对照。
- 其他场景层没有参与错位：真实触发帧与隔离主骨架帧在手腕区域（`landmark ±` 160×140）
  RGB 平均差 0.01 / 最大 1、alpha 差 0（`work/_wrist_proof/gpu/greet_full_105.png`
  vs `greet_raw_105.png`）。

## 2. A/B 证据（只动 `zOffset`）

### 2.1 掌袖交界带 vs Spine PRO 工程导出（`work/_wrist_proof/seams.csv`）

- 基准：`S5-test.spine` 用 Spine CLI 3.8.75 导出的 360 帧（`work/_wrist_proof/ref-greet`、
  `ref-chat`），按同一坐标变换对齐到 440×360 渲染窗口；
- 取样：`greet` / `chat` 中手掌与袖口均完全不透明的 **295 帧（f40–334）**；
- 判据：手掌/袖口 alpha mask 的交集带（dilate 31×31），比较渲染与工程导出的灰度
  NCC / MAE（不做局部平移，避免把错位「对齐掉」）。

| 动作 | 指标 | 原深度 `zOffset=0.1` | 同平面 `zOffset=0` | 改善帧数 |
|---|---|---|---|---|
| `greet`（295 帧） | 接缝 NCC 中位（范围） | 0.3475（0.2926–0.5649） | **0.9874**（0.9847–0.9919） | 295 / 295 |
| | 接缝 MAE 中位（最大） | 7.144（8.395） | **0.919**（1.093） | 295 / 295 |
| `chat`（295 帧） | 接缝 NCC 中位（范围） | 0.3629（0.2832–0.7584） | **0.9884**（0.9827–0.9954） | 295 / 295 |
| | 接缝 MAE 中位（最大） | 7.080（9.740） | **0.943**（1.455） | 295 / 295 |

代表帧（`seams.csv`）：

| 动作/帧 | 默认 NCC → 同平面 NCC | 默认 MAE → 同平面 MAE | 理论 `expected_dx/dy` |
|---|---|---|---|
| `greet` f58 | 0.3510 → 0.9867 | 7.071 → 0.955 | 5.70 / 0.75 px |
| `greet` f105 | 0.3458 → 0.9869 | 7.306 → 0.964 | 5.83 / 0.54 px |
| `greet` f111 | 0.3310 → 0.9853 | 7.243 → 0.982 | 5.82 / 0.55 px |
| `chat` f105 | 0.3508 → 0.9879 | 7.119 → 0.899 | 5.78 / 0.62 px |
| `chat` f196 | 0.7353 → 0.9923 | 6.366 → 1.195 | 6.59 / 0.72 px |

- 全角色 440×360 区域与工程导出对比（选帧，按同一变换 `r`）：
  默认深度 NCC 0.90–0.98 / MAE 4.0–10.4；同平面 NCC **0.9986–0.9995** / MAE
  **1.14–1.43**（只剩抗锯齿与重采样差）。
- 用户直接提供的 Spine PRO 截图（f58、f101，`work/_wrist_proof/wrist_frames.png`）：
  接缝区域 NCC f58 `0.333 → 0.994`、f101 `0.325 → 0.992`；`chat` f105/f196
  `0.347 → 0.988`、`0.734 → 0.992`。
- 用户原截图 `u3` 的视差同平面验证见 §3。

### 2.2 结论对照图

- `work/_wrist_proof/wrist_AB_111.png`：原截图 `u3`（配准到 f111.4，取最近整数帧 f111）
  / 默认深度 / 同平面 / Spine PRO 工程导出，同一坐标等比 3 倍。默认深度下手掌底边相对
  袖口向右错开，同平面后与工程导出轮廓吻合。
- `work/_wrist_proof/wrist_AB.png`（f105 版）与 `wrist_frames.png`（两种动作多帧）
  为早先近似时刻版本，结论一致。

## 3. 原截图 `u3` 的独立动作时刻验证

先前遗留矛盾是「`u3` 与实时 t=3.5 s 渲染的腕部 NCC 只有 0.923，对不上」；
本次不假定截图时间，直接在全动画上做配准：

1. `work/_wrist_proof/geometry.cjs --sequence` 从真实 `MeshBatcher` 顶点流导出
   `greet`/`chat` 的平面坐标（全段 1/30 s，峰值邻域 1/300 s；与 CPU
   `computeWorldVertices` 误差 <0.001）和每个槽位的 z；`fullmatch.py` 按透视公式把每帧
   重画到 654×573（与 `u3` 同尺寸）。
2. 对每个候选时刻，只用**腕部框之外**的不透明角色像素拟合一组统一缩放 + 平移
   （无旋转、无错切、两腕不分别对齐），再用整幅不透明角色区域（约 5.56 万像素）
   与 `u3` 灰度计算 clipped MAE / NCC。

结果（`work/_wrist_proof/whole_sequence.csv`、`whole_best.csv`、`timing_verify.png`）：

| 候选时刻 | 动画/帧 | clipped MAE | NCC | 说明 |
|---|---|---|---|---|
| **t = 3.7133 s** | `greet` f111.4 | **2.775** | **0.99868** | 全局最佳；腕部 NCC 0.99525（55,641 px） |
| t = 3.7067 s | `greet` f111.2 | 2.839 | 0.99852 | 紧邻 |
| t = 3.7000 s | `greet` f111.0 | 2.894 | 0.99817 | 最近 30 fps 帧 |
| t = 3.7333 s | `greet` f112.0 | 3.084 | 0.99703 | 峰外 |
| t = 3.5000 s | `greet` f105.0 | 4.453 | 0.97583 | 早先假定时刻，明显更差 |
| 3.3233 s（chat 最佳） | `chat` f99.7 | 4.650 | 0.96407 | `chat` 全段最高也只有 0.964 |

固定同一组变换 `q` 扫描邻域也得到同样的尖峰（1110: NCC 0.9981；1114: 0.9987；
1120: 0.9956），排除逐帧拟合造成的假峰值。

在配准出的同一时刻（`greet` t=3.7133 s）分别用两种投影重画，与 `u3` 比较：

| 投影 | 整幅 NCC | 整幅 MAE | 腕部 NCC |
|---|---|---|---|
| 默认深度（`amount=1`，槽位 z 12.4/2.3） | 0.99868 | 2.79 | **0.99525** |
| 同平面（`amount=0`） | 0.97071 | 7.15 | 0.68043 |

⇒ `u3` 就是默认深度路径在 `greet` t≈3.7133 s（f111.4）的渲染；
它的「错缝」随深度差一同被复现，不需要假设「排队模式/另一条播放路径」；
此前未能解释的 0.844 模板 NCC 也正是拿 Spine PRO（共面）与带 5.8 px 错位的 `u3`
直接比造成的。

## 4. 与旧结论/遗留猜测的关系

- **旧报告「引擎无 bug，V 形折角来自晚首帧时间轴」**：晚首帧时间轴确实存在且已由
  `MixBlend.setup` 修掉，但它解释的是首帧弹跳，不是全程接缝；整身 SIFT/仿射配准
  （内点判据）会被躯干/脸等大量特征吸收，抓不到掌袖之间 5.8 px 的局部相对错位；
  按掌袖 alpha 交集带逐像素比对才直接量出来。旧报告中「Spine PRO 与壁纸逐像素重合」
  不成立：同一 `u3` 在正确时刻只有默认深度渲染 NCC 0.9987，同平面渲染腕部明显不重合
  （0.68）；而壁纸渲染在 f58/f101/f105/f111 与 Spine PRO 的接缝 NCC 只有 0.33–0.35，
  改同平面才到 0.985–0.994。
- **为什么「全程存在」且 `greet`/`chat` 都有**：z 由 `drawOrder` 的附件序号决定，
  与动画时间无关；`BU4` 与 `BU8` 的 z 差在 720 帧里恒为 10.1，只要手掌和袖口同时可见
  就有固定方向的投影差。
- **1.6.4 猜测逐条闭环**：
  1. 排队模式 / `mixDuration`：真实触发快照 `track2` 为 `mixBlend=0, alpha=1,
     mixDuration=0, mixingFrom=null`；且隔离主骨架像素与真实整帧腕区一致（§1.3），
     与排队无关；
  2. `u3` 时刻：已由整幅角色配准确定为 `greet` t=3.7133 s（§3）；
  3. GPU/CPU 分离：`geometry.cjs` 断言 `MeshBatcher` 顶点 x/y 与 CPU
     `computeWorldVertices` 逐顶点误差 <0.001，差异只在 z 分量造成的投影；
  4. 3.8.75↔3.8.79 导入差异：同平面渲染与 Spine 3.8.75 工程导出全角色 NCC
     0.9986–0.9995，无实质差异。

## 5. 验证工件（均为 gitignored `work/_wrist_proof/`）

- `geometry.cjs` — 从真实 `SkeletonMesh` 的 `MeshBatcher` 顶点流导出槽位坐标/z/索引，
  并验证 x/y 与 CPU 蒙皮一致；`frames.json`、`sequence.bin`、`detail.bin`。
- `experiment.js` / `serve.cjs` — 真实页面单变量 A/B 采集（1440 张图 + 指标 JSON），
  输出在 `gpu/`。
- `ref-greet/`、`ref-chat/` — Spine PRO CLI 工程导出 360 帧参考图。
- `seams.csv` — 掌袖交界带逐帧 NCC/MAE 对照（590 帧）。
- `compare.py`、`contact.py`、`metrics.py`、`plates.py` — 对齐/测量/对照图脚本与产物
  （`wrist_AB.png`、`wrist_frames.png`、`wrist_scores.png`）。
- `whole_sequence.csv`、`whole_best.csv`、`fullmatch.py`、`timing_verify.png`、
  `wrist_AB_111.png`、`_dbg_fit_1114.png` — 原截图独立时刻配准与对照。

## 6. 修复与本地部署状态（2026-12-25）

- 2026-12-25 已按候选方案落地：`src/animator/SpineAnimator.ts` 构造
  `SkeletonMesh` 后设置 `this.skeletonMesh.zOffset = 0`，使每个骨架的所有插槽共面。
  纯调用层覆盖，不动上游子模块；材质 `depthWrite=false`，槽位叠层仍由 `MeshBatcher`
  索引顺序（`drawOrder`）保证。
- 另附探针引擎入口 `src/zOffsetProbe.ts` + `webpack.zoffset-probe.js`（独立产物
  `dist-zoffset-probe/bundle.js`，可 `npx webpack --config webpack.zoffset-probe.js`
  构建）：每帧同时渲染新/旧 `zOffset` 并逐像素比较，用洋红色叠加新旧差异，可在本地
  面板切换「新/旧底色、仅差异、新/旧原图」与阈值，用于人工目视复核。
- 新增离线回归 `_regress/138_回归_骨架插槽共面.ts`：静态检查接线 + 用仓库内 S9 demo
  真实骨架验证默认 z 跨 115 个平面、置 0 后所有顶点 z 严格为 0、顶点/索引数不变，
  以及透视投影下默认深度产生 7.19 px 相对位移 / 共面后为 0。
- 新引擎 bundle：`dist/bundle.js` sha256 `16c3afc0acff55c66aa0d47020708de2bf8a54afaf9ad9ef009e91a7d98e31b1`
  （1,134,720 bytes）。`curl http://127.0.0.1:8837/bundle.js` 校验与之一致。
- 已备份改造前的 13 个项目：
  `work/backups/2026-12-25_1747_pre_zoffset_deploy/build-wallpapers/`
  （含 `build-wallpapers.sha256.json`，旧 bundle sha `ce874140…`）。
- 已把新 bundle/map/manifest 同步到 `build/wallpapers/` 下 13 个项目（每项目仅改
  `bundle.js`、`bundle.js.map`、`engine-manifest.json`、`project_manifest.json`；
  `index.html` 复制后逐字节相同；其余资产/配置未改），并启动本地验收服务器
  `work/serve_deploy.py`：画廊 <http://127.0.0.1:8830/>，13 个壁纸端口 8831–8843。
- 备选（未采用）：把运行时 `SkeletonMesh.zOffset` 默认改为 0（需改子模块并升级指针，
  影响面更大）。

## 7. 对另外 12 个皮肤的影响评估（2026-12-25）

修改在 `SpineAnimator` 里对所有 `SkeletonMesh` 全局生效，因此**13 个皮肤全部受影响**；
任何用新引擎重新打包的工程（包括 `build/fixed-wallpapers/` 110 套）也会同样共面。
用旧备份项目（旧 bundle）与新部署项目在无头 Chrome 中、冻结时间并统一重置到 idle
t=0.5s、1600×900 视口下对比（`work/_zimpact/`）：

- **最大顶点屏幕位移**：旧 z（0.1×附件序号）相对 z=0 的位置差；反映整幅骨架每处最多
  移动几像素（平滑的透视扇形修正）。
- **最大相邻槽位相对位移**：屏幕 6px 内不同 z 槽位的顶点位移差（真正会表现为边缘/接缝
  错开量的上界，类似 Freesia_S5 掌袖的判据）。

| 皮肤 | 主骨架绘制附件数 / zmax | 最大顶点位移 | 相邻槽位最大相对位移 | 最大相对位移所在（idle） |
|---|---|---|---|---|
| Lilyiro_S4 | 129 / 12.8 | 7.83 px | **6.52 px** | toujin3(z0.0) vs toujin1(z12.8) @ (1475,231) |
| Freesia_S6 | 139 / 13.8 | 5.81 px | **5.70 px** | toushahou(z0.0) vs tousha(z13.6) @ (1398,429) |
| Freesia_S5 | 127 / 12.6 | 5.40 px | **5.13 px**（greet f105 实测 5.83 px） | FX118 vs FX13；握拳手 vs 袖口 |
| Asuna_S9 | 115 / 11.4 | 6.94 px | **4.83 px** | YS104(z0.4) vs YS20(z10.3) @ (1275,550) |
| Akaset_S4 | 114 / 11.3 | 5.74 px | 3.83 px | tousheng4(z1.2) vs cemawei(z8.6) |
| Freesia_S4 | 108 / 10.7 | 6.14 px | 3.54 px | hudiejie1(z0.1) vs horse_1(z9.7) |
| Lilyiro_S5 | 101 / 10.0 | 3.48 px | 3.32 px | 110(z0.2) vs 7(z9.5) |
| Akaset_S6 | 123 / 12.2 | 3.45 px | 3.00 px | houfa3(z1.0) vs fashi3(z10.6) |
| Colcher_S3 | 108 / 10.7 | 2.77 px | 2.62 px | toushahou(z0.4) vs tousha3(z9.3) |
| Asuna_S8 | 107 / 10.6 | 2.82 px | 2.30 px | char_light1(z0.3) vs L_arm2_2(z8.8) |
| Colcher_S2 | 60 / 5.9 | 2.10 px | 1.98 px | houfa3(z0.3) vs houfa10(z5.9) |
| Lilyiro_S3 | 48 / 4.7 | 1.94 px | 1.30 px | shouhuan17(z1.1) vs shouhuan(z4.6) |
| Akaset_S5 | 96 / 9.5 | 4.67 px | 1.13 px | 92(z0.5) vs 51(z4.1) |

说明：

- 最大顶点位移 1.9–7.8 px 是**整幅骨架的平滑投影修正**（旧渲染里靠后的槽位略被透视
  放大/外推），不只是错位；看起来是「画面整体极轻微变清晰/位置微调」。
- 真正类似 Freesia_S5 手腕接缝的**相邻层相对错位**：除 Freesia_S5 外，较高的只有
  Lilyiro_S4（头巾层间，最多约 6.5px）、Freesia_S6（后发 vs 头发，约 5.7px）、
  Asuna_S9（装饰层，约 4.8px）；其余多在 1–4px，且位于头发/饰品的细微重叠处。
  实测旧/新整帧像素差（含抗锯齿边缘）>16/255 的像素占 1.3%–5.7% 画面，均沿轮廓/细节
  边缘均匀分布，未见图层丢失、遮挡关系改变或整块消失（`work/_zimpact/diff_sheet.png`、
  `top_crops.png`）。
- 修复后的共面渲染与 Spine 编辑器 / Unity Spine 运行时（所有槽位 z=0）一致，因此这些
  微小的边缘位移是**去掉旧的槽位透视畸变**，不是引入新的偏移；所有页面无 JS 异常
  （13 个新引擎页面冒烟通过；`Lilyiro_S3` 在 1600×900 的 `fitErr` 与旧 bundle 完全相同）。
