# Spine 叠加播放晚首帧通道弹跳排查（2026-12-24）

> 范围：`Freesia_S5`（芙丽希娅·孤寂天鹅）上午问候时的「手臂停顿→弹跳 + 手掌错位」；
> 后续追查同机制影响面时发现 `Asuna_S9`（星见亚砂·盛夏游乐场）等同机制问题。
> §1~§7 为排查记录（当时未修改任何引擎/骨架/配置）；同日修复落地与验收见 **§8**。
> 代码行号基于当前 HEAD `5f5e07d`。

## 1. 结论速查

| 项目 | 结论 |
|---|---|
| 根因 | 引擎「叠加模式」把动作播在 **track 2**、track 0 持续循环 `idle`；Spine 3.8 的 `MixBlend.replace` 对**首关键帧时间 > 0** 的通道在 `time < frames[0]` 时不写骨骼/槽位。`playAction` 里 `resetToSetupPose()` 会被下一帧 track 0 的 `idle` 立刻写回，于是动作开始后到该通道首关键帧之间，动作**沿用 idle 的当前值**；首关键帧一生效，值瞬间切到动作关键帧（通常是 setup 值），产生可见弹跳。 |
| 不是 | 不是批处理脚本改了资源（`build/wallpapers/Freesia_S5/assets/SoulDress_Freesia_05.skel` 与解包/baseline/fixed 副本 MD5 全同）；也不是 threejs Spine 运行时偏离官方语义（其 `TranslateTimeline.apply` 的 `time < frames[0]` 处理与官方 3.8 一致）。 |
| 典型 1 | **Freesia_S5**：`idle` 的 `bone103:Translate` 常量 `(-155.46,48.60)`；`greet` 的 `bone103:Translate` 首帧在 **1.633s** `(0,0)` → 该帧生效时右手/手掌（`BU4@bone99`）跳 **79.7 世界单位**；期间 1.333~1.633s 新手掌 `BU4` 已淡入但被 idle 偏移拖偏，与正在淡出的旧手臂 `FX109@bone7` 错位。 |
| 典型 2 | **Asuna_S9**：`idle` 的 `bone99/bone101:Translate` 在 idle 循环 1.167~1.533s 做眨眼位移（峰值约 `(-86,-19.3)` / `(-44,-2)`）；`greet/chat/touch1~3` 对应通道首帧都在 **0.167s** `(0,0)`。触发时若 idle 相位在窗口内，眼睑/睫毛/脸部 `YS38~YS46、YS52` 等顶点会被带向闭眼，0.167s 首帧生效瞬间弹回睁眼，峰值位移 **约 44 骨架单位**（需要修正：粗筛 4 相位时曾低估为 5.6）。 |
| 为什么 demo/S9 也有 | `demo/S9_盛夏游乐场` 与 `build/wallpapers/Asuna_S9` 的 `.skel` MD5 相同（`7923cd5c28d5922c388d91a18a124e02`）、atlas 文本/贴图一致、`events.jsonc` 逐条一致；demo 旧 `bundle.js` 里已有 `setToSetupPose() + addAnimation(TOUCH_TRACK=2, ..., 0)` 与 `defaultMix=0`。**demo 并非免疫**，只是默认 3s 开机问候相位通常不落在眨眼窗口，需点击等时机撞到 1.04~1.33s 窗口才复现。 |
| 影响面（粗筛） | 当前 `build/wallpapers` 13 套中 4 套命中：`Freesia_S5`、`Freesia_S4`、`Lilyiro_S5`、`Asuna_S9`；全量 `build/fixed-wallpapers` 110 套中 56 套命中（含上述 4 套）。注意：粗筛每动画仅采 4 个 idle 相位，数值是下界，存在窄窗口漏检（`Asuna_S9` 的值被低估即为证）。 |
| 可能修复 | 推荐先验证**引擎播放层给动作 track entry 设 `mixBlend = MixBlend.setup`**（或等价的动作首帧规范化），使共享通道在动作首帧前按 setup 值覆盖而不是沿用 idle；不建议只靠逐皮肤改骨架或简单删掉 track 0 idle。详见 §6。 |

## 2. 复现路径与引擎调用链

1. `build/wallpapers/Freesia_S5/assets/events.jsonc`：`game:42001`（上午·问候）→ `animation: "greet"`。
2. `config.json`：`idleSequence.enabled = false`、`touchFeedbackMode = "legacy"`。
3. 启动时 `src/animator/SpineAnimator.ts:153` 在 **track 0** 循环常驻动画：
   `state.setAnimation(0, meshConfig.animationName, true)`。
4. `src/index.ts:2586`：`queueTrack = idleSequence ? IDLE_TRACK : undefined`；`idleSequence` 为 disabled 时返回 null（`src/idleSequence.ts:265`）⇒ `queueTrack === undefined` ⇒ 叠加模式。
5. `src/touch.ts:124`：`TOUCH_TRACK = 2`。动作开始（`playAction`，`src/touch.ts:933` 附近）：
   - `resetToSetupPose()`（`:933`）
   - `state.addAnimation(TOUCH_TRACK, animationName, false, 0)`（`:940`），`mixDuration` 保持 defaultMix=0，不显式设。
6. 下一帧 `AnimationState.apply()`：
   - track 0 `idle` 先按自身时间轴写入所有 idle 通道（把刚 reset 的骨骼/槽位又改回 idle 值）；
   - track 2 动作的 timeline 因与 track 0 共享属性，`timelineMode = SUBSEQUENT`，`blend = current.mixBlend`（默认 `MixBlend.replace`）；
   - `time < frames[0]` 时，`RotateTimeline / TranslateTimeline / ScaleTimeline / ColorTimeline / ...` 的 `replace` 分支**直接返回**（只有 `setup/first` 分支会写 setup 值）；
   - 因此动作首关键帧之前的通道值 = idle 当时的值；到 `time >= frames[0]` 才被动作关键帧覆盖，形成延迟弹跳。
7. 运行时实现见 `packages/threejs-spine-3.8-runtime-es6/build/core/src/Animation.js`（`TranslateTimeline.apply` 约 :255，`RotateTimeline` :187，`ScaleTimeline` :316，`ColorTimeline` :478 等）与 `AnimationState.js` 的 `apply()`（`blend = i == 0 ? MixBlend.first : current.mixBlend`）。官方 Spine 3.8 语义相同。

## 3. 骨架数据证据

### 3.1 Freesia_S5（`SoulDress_Freesia_05.skel`，MD5 `4542a5436b6feff1161ad145e1f33633`）

- `idle`：`bone103:Translate` 仅 1 个关键帧 `t=0 (-155.46, 48.60)`（常量偏移，手臂弯曲姿态）。
- `greet`：`bone103:Translate` 首帧 **`t=1.633 (0,0)`**，随后 `2.000 (-38.91,-7.52)`、`10.800 保持`、`11.033 回 (0,0)`；`chat` 完全相同；`touch1` 的 `bone103:Translate` 在 `t=0` 就是 `(-155.46,48.60)`（与 idle 一致，所以 `touch1` 不触发）。
- `bone103` 属 `bone7 → bone98 → bone103 → bone99` 右侧手臂链；`bone99` 挂 `BU4` 手掌（MeshAttachment），旧手臂贴图 `FX109/FX120` 挂在 `bone7`。
- 引擎叠加模拟（1/120s 逐帧）：
  - 单独在 track 0 播 `greet`：0 跳变，动画本身顺滑；
  - 叠加在 idle 上：**t≈1.633 一帧内 `bone103/bone99` 位移 79.7 世界单位**，整个 2.2s 内唯一大跳变；`chat` 同样命中。
- 视觉表现：`greet` 的 ColorTimeline 在 1.167→1.333s 淡入新手臂 `BU8@bone98` + 新手掌 `BU4@bone99`，旧手臂 `FX109@bone7` 1.267→1.633s 淡出；1.333~1.633s 之间 `BU4` 已被 `bone103` 的 idle 偏移拖偏约 80 单位，与旧/新前臂错位；1.633s 偏移归零、手掌弹回，同时旧手臂淡出结束。

### 3.2 Asuna_S9（`SoulDress_Asuna_09.skel`，MD5 `7923cd5c28d5922c388d91a18a124e02`）

- `idle`：
  - `bone101:Translate`：`1.167=0` → `1.333=(-44.0188,-2.0422)` → `1.367=(-44.0188,-2.0422)` → `1.533=0`
  - `bone99:Translate`：`1.167=0` → `1.333=(-85.9651,-19.3170)` → `1.367=(-85.9651,-19.3170)` → `1.533=0`
  - 即 `idle` 在 1.167~1.533s 做一次**眨眼**（眼睑骨骼平移）。
- `greet` / `chat` / `touch1` / `touch2` / `touch3`：`bone99/bone101:Translate` 首帧均在 **`t=0.167 (0,0)`**，`t=0.333` 到 `(-86,-19.3)/(-44,-2)`，随后按各自动作节奏变化。
- `bone99` 父骨骼 `bone95`、`bone101` 父骨骼 `bone96` 均挂在 `bone9` 下；它们控制眼周/脸部加权网格：`YS43`（左眼睫毛/眼睑，权重 `bone95+bone99`）、`YS52`（脸部底片加权顶点）、`YS38~YS41`、`YS44~YS49`、`YS53~YS60` 等。
- 细粒度（0.01s 步长）触发相位扫描（`T` = 触发瞬间 idle 相位，`idle` 周期 2.667s）：
  - 峰值位移 **44.0 骨架单位**（`greet` @T=1.17；`chat/touch1~3` @T=1.20），受影响槽位 `YS43/YS52/YS41/YS39/YS38/YS46` 等；
  - 触发窗口：`T ∈ [1.04, 1.33]s` 时位移 >5 单位（约 **11.2%** 相位）；`T ∈ [~1.1, ~1.3]s` 时 >20 单位（约 **7.9%** 相位）；
  - 粗筛只采 4 个 idle 相位时峰值误报为 5.6，原因是漏掉了 1.333~1.367s 的保持段与窄过渡段；**该数值已在后续记录与视频中修正**。
- 画面表现：触发 `greet`/`chat`/`touch1~3` 时若 idle 正处在眨眼窗口，眼睑/脸部会被 idle 带向闭眼，到 0.167s 动作首帧生效时突然弹回睁眼；随后才接动作自己的眨眼。视频中可见明显“闭下去→突然弹开”。

### 3.3 demo/S9 与 build/Asuna_S9 对照

- `SoulDress_Asuna_09.skel`：两者同 MD5 `7923cd5c28d5922c388d91a18a124e02`；`SoulDress_Asuna_09.atlas` 文本一致、PNG MD5 一致；`events.jsonc` 15 条事件逐条一致；主骨架配置仅浮点尾数/缩放微差（demo scale 0.864346 vs build 0.864462），不影响该机制。
- demo `bundle.js`（2026-10-24 构建）中已包含相同的 `setToSetupPose()` + `addAnimation(TOUCH_TRACK=2, anim, false, 0)`、`defaultMix=0`、`TOUCH_TRACK=2`。
- 2026-12-24 首次自动扫描曾误报“demo 无命中”，原因是扫描脚本按 `<root>/<子目录>/assets/config.json` 遍历，而 `demo/S9_盛夏游乐场/assets` 直接位于示例目录下，demo 实际未被扫描；修正遍历后 **demo/S9 与 build/Asuna_S9 命中完全相同**（同 5 条动画、同 t=0.167、同 `bone99/bone101`、同眼周槽位）。
- demo 不易撞见的原因：开机问候延迟 `greetingDelayMs=3000`，触发后 0.167s 对应的 idle 相位约 `(3.0+0.167) mod 2.667 ≈ 0.5s`，远离 1.04~1.33s 窗口；只有随机点击/其他触发时机才命中 ~11% 窗口。

## 4. 影响面扫描

扫描口径：读取每个壁纸的角色骨架与 `events.jsonc` 中可达动画，对动作与 `idle` 共享的通道比对“动作首关键帧时间 >0 且与 idle 当前值不一致”的项，再用 engine-like track 0 idle + track 2 action 模拟验证可见槽位顶点位移/透明度跳变，并把“叠加态跳变”与“单独 track 0 播该动作”的跳变比较以排除动画本身固有跳变；隐藏槽位不计。扫描范围包括 `build/wallpapers` 13 套、`build/fixed-wallpapers` 110 套、`demo/S9` 1 套（共 123 个资源目录，实际不同 slug 110+1）。

> ⚠️ 除 `Asuna_S9` 外，下面的数值来自每动画 4 个 idle 相位的粗筛（`prob` 由 48 个相位估计），因此只是**下界/候选**，可能低估峰值并漏掉只占很窄相位窗口的壁纸。

### 4.1 当前 `build/wallpapers` 13 套

| 壁纸 | 动作 | 首帧时刻 | 受影响通道 → 槽位 | 粗筛最大位移 | 触发相位概率 |
|---|---|---|---|---|---|
| Freesia_S5 | greet / chat | 1.633s | Translate:bone103 → BU4（手掌） | 79.7（100% 相位） | 与相位无关（idle 常量） |
| Asuna_S9 | greet / chat / touch1~3 | 0.167s | Translate:bone101/bone99 → YS43/YS52 等眼周、脸部 | 粗筛 5.6；**细扫峰值 44.0** | 细扫 >5 单位约 11.2%，>20 约 7.9% |
| Freesia_S4 | touch1 | 1.867s | Translate:head5/head8 → head | 24.0 | ~4% |
| Lilyiro_S5 | touch1 | 0.900s | Translate:z34/z30 → 槽位 60 | 16.7 | ~17% |

其余 9 套（`Akaset_S4/S5/S6`、`Asuna_S8`、`Colcher_S2/S3`、`Freesia_S6`、`Lilyiro_S3/S4`）无可见命中（`Asuna_S8`/`Freesia_S6` 按 `actionPhase=postMarry` 的 `_marry` 投影扫描）。

### 4.2 全量 `build/fixed-wallpapers`（110 套）

共 **56 套**命中（含 4.1 中的 4 套）；除 `Freesia_S5` 外 55 套：

- **高概率（prob ≥ 50%）且粗筛位移 ≥5（25 套）**：
  `Aoling_S3`、`QingDai_S3`、`Freesia_S5`、`Clarice_S3`、`Silenus_S4`、`Andrea_S2`、`EtsukazuMiko_S3`、`Erinnern_S2`、`Mist_S3`、`Minerdwen_S2`、`Silenus_S3`、`Ithil_S2`、`HeLing_S2`、`SakuyaMako_S2`、`SakuyaMako_S4`、`QuLing_S3`、`Antonina_S2`、`Ennis_S3`、`SakuyaMako_S3`、`LightCloud_S2`、`Dreizehn_S2`、`Lavira_S2`、`QingHao_S3`、`Clotho_S3`、`Ennis_S4`
- **低概率（<50%）且粗筛位移 ≥10（23 套）**：
  `TsukinoMiyo_S3`、`Haliva_S3`、`Philodoxy_S3`、`HagakureRuri_S4`、`Aurora_S3`、`Dolores_S2`、`Dora_S2`、`Juewa_S2`、`Superbia_S2`、`Andrea_S3`、`Dreizehn_S4`、`HagakureRuri_S5`、`Freesia_S4`、`NankungLin_S3`、`Gawana_S3`、`Lilyiro_S5`、`Yuu_S2`、`Louisa_S2`、`Truda_S2`、`HazukiYuki_S5`、`TsukinoMiyo_S2`、`Philodoxy_S2`、`NankungLin_S4`
- **小幅位移（3~10）或仅透明度/颜色弹跳（8 套）**：
  `NicoletteLamel_S3`、`Asuna_S9`、`Micha_S2`、`Virgina_S3`、`Haliva_S2`、`QingDai_S2`、`NankungLin_S2`、`Aria_S2`

补充：

- `build/fixed-wallpapers` 有 5 套角色 `config.animationName` 不是 `idle` 而是动作名（`Aoling_S3=touch1`、`Aria_S2=chat`、`Netsuki_S3=touch2`、`Silenus_S4=enter`、`TsukinoMiyo_S3=enter`），扫描按它们当前配置的循环动画作为 track 0 基线；这本身是另一处需核查的批处理/配置异常。
- `build/wallpapers` 与 `build/fixed-wallpapers` 的同一 slug 骨架文件一致（如 Freesia_S5、Freesia_S4、Lilyiro_S5、Asuna_S9 的 `.skel` 均同 MD5）。
- 全部壁纸 `idleSequence.enabled=false`、`touchFeedbackMode=legacy` ⇒ 全部走 track 2 叠加路径；只要共享通道条件满足就可能复现。

## 5. 复现视频与工件（本地生成，未入库）

- 视频目录：`work/_video_Asuna_S9/`
  - `Asuna_S9_bug_demo.mp4`：实际引擎渲染（headless Chromium + `build/wallpapers/Asuna_S9` 真实 `bundle.js`/资源；确定性虚拟时钟 + 固定随机种子步进），触发 `greet`（game:64001）于 idle 相位 ~1.15s；左侧脸部放大、右侧全画面与说明。60fps 捕获 → 15fps（慢放 4×）。约 1.4s 触发，1.47~2.0s 眼睑闭下去，2.07s 瞬间弹回。
  - `Asuna_S9_bug_diff_magenta.mp4`：同一 bug 帧与“正常对照”逐像素比较，差异像素（RGB 最大差 >6）染成洋红色并加洋红色包围框；右侧附正常对照缩略图与图例。差异仅出现在动作后 0.02~0.15s（帧 22~30），包围盒约 `(1276,39)-(1430,166)`（1700×750 画布），其余帧逐像素一致。
- 正常对照的构造：同一页面、相同步进与种子，仅在内存中替换 `.skel` 为一份将 `idle` 的 `bone99/bone101:Translate` 关键帧数值清零的副本（其他字节不动），即只移除 bug 来源；确定性种子下粒子/背景/除眼周外几何逐像素一致。仅用于复现/取证，未写入仓库资源。
- 本次使用的临时脚本（扫描、捕获、合成、ffmpeg 编码）位于系统临时目录，未入库；复现步骤：`<root>/build/wallpapers/Asuna_S9` 本地 HTTP 服务 + Playwright `addInitScript` 替换 `Date.now/performance.now/rAF` 为虚拟时钟逐帧步进，Canvas `toDataURL()` 取帧，再用 ffmpeg 15fps 编码。

## 6. 可能的修复方法

> 本次未修复。以下是按推荐顺序列出的候选方案，需要先做验证/回归再定案。

### 方案 A（推荐先验证）：动作 track entry 使用 `MixBlend.setup`

- 思路：`playAction` 添加 track 2 动作后，设置该 `TrackEntry.mixBlend = MixBlend.setup`（或对 `mirrorCharacterAnimation`/其他动作叠加轨道同理）。
- 原理：`AnimationState.apply()` 对 track >0 的通道使用 `blend = current.mixBlend`（默认 `replace`）。
  - `replace` 在 `time < frames[0]` 时不做任何写入 → 保留 track 0 idle 值；
  - `setup` 在 `time < frames[0]` 时把通道写回 setup 值（对 Translate/Rotate/Scale/Color/Attachment 等均如此），正好与动作**单独在 track 0 播放**时的语义一致；`time >= frames[0]` 且 `alpha=1` 时 `setup` 与 `replace` 的数值结果相同（需逐 timeline 类型核对，尤其 Color/Attachment/Deform）。
  - 动作**完全没有时间轴**的通道（共享与否都没 timeline）不受影响，仍由 track 0 idle 继续驱动 → 保留了叠加模式的核心目的。
- 优点：改动极小（一行左右，无需改骨架/配置/管线）；修复所有壁纸同类问题（Freesia_S5、Asuna_S9、Freesia_S4、Lilyiro_S5 等）；对 standalone 播放行为保持等价。
- 风险/验证：
  - 需要核对 runtime `TrackEntry`/`MixBlend` 是否在 `threejs-spine-3.8-runtime-es6` 导出，以及混合/打断/`setEmptyAnimation`/queue 模式下的表现；
  - 动作开始时共享通道会立刻按 setup 值对齐（例如 Asuna_S9 在 idle 眨眼时触发会瞬间睁眼，而不是 0.167s 后弹回；Freesia_S5 手臂按 setup 而非 idle 值开始）——这应与“动作在 track 0 单独播放”一致，但需逐皮肤目视确认没有引入新的起始跳变；
  - 回归：现有 `_regress`（touch 60/61/68 等）、Freesia_S5 greet/chat、Asuna_S9 greet/chat/touch1~3、Freesia_S4/Lilyiro_S5 touch1；并重跑全量 110 套扫描确认可见弹跳消失且无新异常。
- 可能的细化：只在 `playAction` 叠加路径设置（`queueTrack === null` 的 track 2），避免影响其他轨道；如果某些皮肤的动作确实希望“延续 idle 当前姿态到首帧”，可对少数例外单独处理。

### 方案 B：加载骨架后规范化动作动画（补 t=0 保持帧）

- 思路：在 `SpineAnimator` 加载 `skeletonData` 后，对每个非 idle 动作动画的 timeline：若 `frames[0] > 0`，在 t=0 插入一个与 setup 等价的帧（Translate/Rotate 偏移 0、Scale `(1,1)`、Color 为 slot setup 颜色、Attachment 为 setup 附件等），曲线设为 stepped/hold，保持到原首帧。
- 原理：把动作单独播放时“首帧前隐含 setup 值”显式化；在 track 2 叠加时同一通道 t=0 即被动作 timeline 覆盖，不再泄漏 idle。
- 优点：行为显式、可覆盖所有 timeline 类型；不改骨架资源。
- 缺点：需要为 8+ 种 timeline 类型正确计算 setup 值与保持曲线，代码量与回归成本高于方案 A；若某动画本意依赖前一动作姿态，需人工判断。

### 方案 C：管线/骨架数据修复（逐皮肤补关键帧）

- 在 Spine 工程或 `.skel` 写入阶段给 `greet`/`chat` 等补 `bone103`/`bone99`/`bone101` 等晚首帧通道的 t=0 关键帧（值=setup）。
- 优点：不改引擎，只修数据；适合作为个别皮肤的热修。
- 缺点：当前骨架是二进制 `.skel` 直出，管线没有写 `.skel` 的 writer；需手工在 Spine 重导出或新增二进制补丁工具，110 套规模不划算；且同类问题会分散在各项目中。

### 方案 D：调整播放轨道策略（动作期间暂停/清除 track 0 idle）

- 动作播放期间暂停或清空 track 0 `idle`（类似 queue 模式把动作放到 track 0）。
- 缺点：会丢失所有“动作未键控、由 idle 驱动”的通道（呼吸、挂件、特效槽位 alpha 等），改变现有叠加模式设计初衷，影响面大，**不建议**作为首选。

### 验证清单（任一方案落地后）

1. 单元/脚本回归：模拟 track0 idle + track2 action，检查所有共享晚首帧通道（例：Freesia_S5 `bone103@1.633` 79.7；Asuna_S9 `bone99/bone101@0.167` 44.0）是否不再出现帧间跳变，且 action 单独播放行为不变。
2. 回归 `npm test` / `npm run typecheck`，重点 touch 控制器/队列/打断相关 `_regress`。
3. 视觉验收：Freesia_S5 上午问候（手合拢片段）与 Asuna_S9 眨眼窗口（可复用本次 headless 确定性捕获脚本思路）录帧对照；确认正常肩/手/眨眼动作连续且无新起始跳变。
4. 全量扫描 `build/wallpapers` 与 `build/fixed-wallpapers`，确认命中列表清空，并对 `Asuna_S8`/`Freesia_S6` 的 `_marry` 投影做同样检查。

## 7. 复现要点（给后续回归用）

- Freesia_S5：触发 `greet` 或 `chat`，观察 t=1.633s 附近 `BU4`/右侧手臂；`touch1` 不触发（其 `bone103` 首帧在 0 且值与 idle 相同）。
- Asuna_S9：触发 `greet`/`chat`/`touch1~3` 任意一条，并让触发瞬间 idle 相位落在 ~1.04~1.33s（例如先 `state.update(1.15)` 后触发，或 `greet` 人工在待机 1.1~1.3s 时触发）；观察 0.167s 时眼睑/眼部/`YS52` 脸部区域闭眼→弹开。demo/S9 用同一份骨架与事件，同样可复现（需相同相位）。
- 本次取证使用的关键源数据：`build/wallpapers/Freesia_S5/assets/SoulDress_Freesia_05.skel`、`build/wallpapers/Asuna_S9/assets/SoulDress_Asuna_09.skel`、`demo/S9_盛夏游乐场/assets/`。

## 8. 修复落地与验收（2026-12-24）

### 8.1 选定方案：方案 A（叠加载入 `MixBlend.setup` + 收尾复位 `replace`）

- `src/touch.ts` `playAction`：叠加模式（`queueTrack === null`，动作在 track 2）给动作 `TrackEntry`
  设 `mixBlend = threejsSpine.MixBlend.setup`。`time < frames[0]` 时通道写回 setup 值，
  与动作单独在 track 0 播放的语义一致；`time >= frames[0]` 且 `alpha = 1` 时与 `replace` 数值等价。
  动作未键控的通道不受影响，仍由 track 0 `idle` 驱动（叠加模式设计保留）。
- `complete` 监听最前先把该 entry 的 `mixBlend` 复位为 `replace`：
  `applyMixingFrom` 混出取 `from.mixBlend`，若保持 `setup`，`setEmptyAnimation(2, 0.25)` 会淡向
  setup pose 而非 track 0 的 idle，收尾反而出现新跳变（实测 Asuna_S9 收尾帧骨位移
  6.69→80.44、Freesia_S5 13.87→106.9）；复位后收尾与旧行为一致。`pendingQueue` 接力同理。
- 排队模式（`queueTrack === 0`）不改：动作在 track 0 本身就是 first/setup 语义，且不涉及叠加混出。

### 8.2 验证

- 新增 `_regress/137_回归_叠加晚首帧弹跳.ts`（真实 `src/touch.ts` + 真实 `.skel`）：
  - A1 叠加轨道 `mixBlend === MixBlend.setup`；
  - A2 idle 相位 1.2s 触发 `chat`，晚首帧共享骨在首帧生效窗口内无弹跳
    （修前 Asuna_S9 `bone99@0.183s` 30.66；修后 7.67；Freesia_S5 修复后 2.79）；
  - B 动作未键控的 `Translate@bone:bone30` 在动作播放期间仍随 idle 变化（range 11.42）；
  - C 混出时 `mixingFrom.mixBlend === replace`、收尾混出最大跳变 ≤25、轨道清空。
  - 已用 `git checkout -- src/touch.ts` 反向验证：修前该脚本 A1/A2 失败（30.66），证明能捕获旧 bug。
- `npm run typecheck` 通过；`npm test` 全量 **67 个回归脚本全部通过**（含 `60/63/68/137`）。
- 视觉录帧对照（`work/_video_fix_compare/`，headless Chromium + 虚拟时钟 + 固定种子，
  同一确定性会话；60fps 捕获 → ffmpeg 15fps 慢放 4×）：
  - `Asuna_S9_before_after.mp4`（5.13s）：左侧修复前 / 右侧修复后，脸部放大；触发 `greet`（game:64001）
    于 idle 眨眼窗口，修复前 0.02~0.17s 眼睑被 idle 拉闭、0.167s 首帧生效瞬间弹开；
    修复后全程按 setup 保持，无弹跳。
  - `Freesia_S5_before_after.mp4`（9.40s）：手臂/胸口放大；触发 `greet`（game:42001）。
    修复前 `bone103` 沿用 idle 常量偏移 (-155.46, 48.60) 至 1.633s 首帧生效后手掌瞬间弹回；
    修复后自开始即按 setup 对齐，1.633s 前后逐像素一致。
  - 修复前 bundle 由当前 HEAD 回退 `src/touch.ts` 重建（sha256 `ede7c6b1da…`）；
    修复后 bundle 即部署产物（sha256 `ce874140d4…`）。

### 8.3 本地服务器部署

- `npm run build` 产出 `dist/bundle.js`（sha256 `ce874140d477b5920dc5c1e2c0f2d1cef39d852b4dfc8ccecd4d8addcdbc2fc7`）。
- 已同步 `bundle.js` / `bundle.js.map` / `index.html` 到 `build/wallpapers/` 全部 13 个工程，并刷新
  `engine-manifest.json` 与 `project_manifest.json` 的 `shell.bundle_sha256`；
  `work/serve_deploy.py`（PID 7432，端口 8830 画廊 + 8831~8840 十套壁纸）已确认直接提供新 bundle
  （8837 `/bundle.js` 与 8830 `/Asuna_S9/bundle.js` sha256 均与 `dist/bundle.js` 一致）。
- 未改动 `demo/S9_盛夏游乐场/bundle.js`（tracked 示例工程，如需更新需另行重新构建并同步）。
- 全量 `build/fixed-wallpapers` 110 套素材未在本轮重新部署/重扫（代码修复对所有由新 bundle 构建的
  壁纸生效；如需全量验收，按 §6 验证清单第 4 条重跑扫描）。

### 8.4 遗留观察（待日后排查）

- **Freesia_S5（芙丽希娅 · 孤寂天鹅）**：本次修复后对比视频/渲染画面中，**屏幕靠右的手与手臂
  连接处仍不合理**，疑似还存在另一个导致手部错位的 bug（可能涉及骨架/动作关键帧、网格权重或
  叠加混合），本次未定位，已登记到 `docs/TODO.md` §1.6，待日后排查。
  → 2026-12-25 续查结论：这是独立于晚首帧弹跳的另一个引擎侧 bug ——
  `SkeletonMesh` 默认每附件递增局部 `zOffset=0.1`（手掌 `BU4` z=12.4 / 袖口 `BU8` z=2.3），
  透视相机把同骨架不同槽位投到不同屏幕位置（≈5.8 px）；同平面后与 Spine PRO 一致。
  详见 `docs/reports/REPORT_Freesia_S5骨架插槽深度错位_2026-12-25.md`。
  2026-12-24 的独立复核（`REPORT_Freesia_S5手部错位独立复核_2026-12-24.md`）与
  `REPORT_Freesia_S5手部连接排查_2026-12-24.md` 的「非引擎 bug / 折角主导」口径已被推翻，
  仅保留过程记录。
