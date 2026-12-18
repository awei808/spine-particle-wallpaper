# asset_pipeline（P1：S9 端到端闭环 + 批量骨架）

把「游戏原始资源（`灵魂潮汐-resource/Android`）→ 批量解包/解码 → Wallpaper Engine
Web 壁纸工程（`config.json` + `events.jsonc` + assets）」整理成可重复、可增量、可验收的
工程化管线。方案真相见
[`docx/PLAN_批量解包到WE壁纸工程化方案_2026-12-17.md`](../../docx/PLAN_批量解包到WE壁纸工程化方案_2026-12-17.md)。

当前进度：**P0 完成；P1 S9 端到端闭环已跑通（2026-12-19）**。
- 已实现命令：`doctor` / `restore`（dry-run 默认，`--apply` 才写且强制 MD5） / `index`（sqlite）/
  `catalog` / `plan` / **`extract`** / **`project`** / **`validate`** / **`batch`**。
- S9（`Asuna_S9`）从 AB 生成到 `build/wallpapers/Asuna_S9/`（12 texture / 2 spine / 8 particle /
  10 内置事件 + 5 custom / 15 voice / 1 bgm），`validateEvents.ts --strict` 与 `voiceManifest.ts`
  均通过；golden 对比见下节「P1 验证结果」。
- 未导出任何成品素材到 git；所有产物只写 `work/`、`build/`（均 gitignore）。
- 未操作 Wallpaper Engine 进程/部署工程。

## 分层与文件

```text
tools/asset_pipeline/
  cli.py                       # 子命令解析 / 实现 / --help（不硬编码本机绝对路径）
  errors.py                    # PipelineError / DependencyError / SourceError
  requirements.txt             # UnityPy + lupa
  sources/
    resource_root.py           # version.json 清单 / 磁盘差集 / MD5 / APK 只读核对与安全补齐
    lua_source.py              # LuaJIT 字节码 TextAsset → lupa.luajit21 + I18N 桩 + route 分片
    csv_source.py              # 11_tables_base.ab 的 150 张 CSV
    asset_map.py               # assetMap.clv TSV 流式读取 + DressSpine prefab 反查
    catalog.py                 # 角色/皮肤/SoulRes/controlId/slug/prefab 依赖目录
  decode/
    ab_reader.py               # iqigam 6 字节前缀 + UnityFS 校验 + 懒加载 TextAsset 索引
    bundle_store.py            # P1：LRU(8) BundleEnv + 绕过 preload 表的快速 container 访问
    asset_refs.py              # PPtr 跨 CAB 解析（外链 CAB→bundle 映射，带缓存）
    asset_index.py             # work/asset-cache/index.sqlite
    prefab_walk.py             # RectTransform/组件/排序/Sprite metadata/PS/Skeleton 节点遍历
    spine_unit.py              # SDA → skel(atlas/texture) 三件套；PMA 反预乘；动画名存在性检查
    material.py                # Material/Shader 混合模式/Texture 参数
    particle.py                # ParticleSystem typetree → ParticleMeshConfig（单位/曲线/网格/clip 旋转）
    audio.py                   # AudioClip.samples → WAV → OGG（ffmpeg 经 --ffmpeg / SOULTIDE_FFMPEG）
  adapters/
    jsonc.py                   # JSONC 解析（供 overrides/事件参考）
    events_builder.py          # controlId → actions → CV/Sound/I18N → events.jsonc；custom 事件合并
    scene_model.py             # 规范化中间模型（design 几何/z 全序/事件/BGM/warnings/unsupported）
    we_projector.py            # scene_model → config.json + assets/* + events.jsonc
  validate/
    golden.py                  # 与 golden config/events/assets 对比（层级/贴图/骨架/粒子/事件）
    skeleton.py                # 结构校验：文件存在、骨架动画名、voice/bgm、事件非空
  profiles/
    base.config.template.json  # 默认环境配置
    overrides/Asuna_S9.json    # S9 人工校准值（canvas/calibration/config；custom 事件引用 demo 文件）
  tests/
    test_sources.py            # P0 离线 unittest（合成 fixture）
    test_p1_decode.py          # P1 离线 unittest（曲线/梯度/事件/投影/校验/批量目标）
    smoke_real_sources.py      # P0 真实资源只读 smoke
    report_golden.py           # P1 可重复 golden 对比摘要脚本（只打印指标，不含游戏文本）
```

输出目录约定（均已 gitignore）：`work/asset-cache/`（`index.sqlite`、`catalog.json`、
`cab_map.json`）、`work/plans/`、`work/raw/`、`work/batch-state/`、`build/wallpapers/`。

## 环境与依赖

- Python 3.12，已探测：`UnityPy 1.25.3`、`lupa 2.8 (luajit21)`、`Pillow 12.3.0`、`numpy`。
- 依赖安装：`python -m pip install -r tools/asset_pipeline/requirements.txt`
- ffmpeg 不在 PATH 也可用参数传入（不写死默认值）：
  `--ffmpeg <ffmpeg.exe>` 或环境变量 `SOULTIDE_FFMPEG`。缺失时 `project` 会记录
  `skipped_audio` 与 warning，不伪造音频。
- 游戏资源根用 `--root` 或 `SOULTIDE_RESOURCE_ROOT`；APK 用 `--apk` 或 `SOULTIDE_APK`；
  catalog 默认 `work/asset-cache/catalog.json`。

## 常用命令（在仓库根运行）

```bash
# P0：检查 / 补齐 / 建索引 / catalog / plan
python tools/asset_pipeline/cli.py doctor --root "<Android>"
python tools/asset_pipeline/cli.py restore --root "<Android>" --apk "<base.apk>"
python tools/asset_pipeline/cli.py catalog --root "<Android>" \
  --out work/asset-cache/catalog.json --query "星见亚砂/盛夏游乐场"
python tools/asset_pipeline/cli.py plan --skin "星见亚砂/盛夏游乐场" \
  --catalog work/asset-cache/catalog.json --out work/plans/Asuna_S9.json

# P1：S9 端到端闭环
python tools/asset_pipeline/cli.py extract --root "<Android>" \
  --plan work/plans/Asuna_S9.json --out work/raw/Asuna_S9.json
python tools/asset_pipeline/cli.py project --root "<Android>" \
  --raw work/raw/Asuna_S9.json --out build/wallpapers/Asuna_S9 \
  --ffmpeg "<ffmpeg.exe>" --shell-from "demo/S9_盛夏游乐场"
python tools/asset_pipeline/cli.py validate --project build/wallpapers/Asuna_S9 \
  --golden "demo/S9_盛夏游乐场/assets" --ts --json > work/validate_s9.json

# 可重复的 golden 对比摘要
python tools/asset_pipeline/tests/report_golden.py \
  --project build/wallpapers/Asuna_S9 --golden "demo/S9_盛夏游乐场/assets"

# TS 侧自检（等价于 validate --ts；也可手工跑）
npx ts-node --transpile-only scripts/validateEvents.ts build/wallpapers/Asuna_S9/assets --strict
npx ts-node --transpile-only scripts/voiceManifest.ts \
  build/wallpapers/Asuna_S9/assets/voice build/wallpapers/Asuna_S9/assets/config.json

# 批量（失败隔离 + per-skin state 到 work/batch-state/<slug>.json）
python tools/asset_pipeline/cli.py batch --catalog work/asset-cache/catalog.json \
  --only "星见亚砂/盛夏游乐场" --workers 1 --continue-on-error \
  --root "<Android>" --ffmpeg "<ffmpeg.exe>" --out build/wallpapers --ts
```

子命令要点：
- `extract`：读 plan + catalog + LuaJIT；解析背景 prefab（`MainCity_Dress_BG/<slug>_Background.prefab`）
  与 SoulAction entity prefab；输出 raw JSON（scene 层/骨架/粒子/事件/BGM/warnings/unsupported）。
  仅支持 `runtime: spine`；Live2D 返回明确错误。
- `project`：从 raw 重新读取 AB 导出贴图/`.skel`/`.atlas`/PMA Spine 图/粒子贴图/voice/bgm；
  生成 `assets/config.json` + `assets/events.jsonc` + 可选 `--shell-from` 引擎壳。
- `validate`：结构校验（文件存在、骨架动画名、voice/bgm、事件非空）+ 可选 golden 对比 +
  可选 `--ts`（`validateEvents --strict` / `voiceManifest`）。报告默认写 `<project>/validation_report.json`。
- `batch`：按 catalog 去重（同 slug 优先 spine）逐个跑 extract→project→validate（子进程隔离）；
  `--only` 支持 slug/角色名；`--workers` 多线程启动独立子进程；失败/跳过/partial 都落 state；
  `--continue-on-error` 控制失败后继续；`--ts` 每项跑 TS 校验。

## P1 验证结果（2026-12-19，源 0.49.11 / 5407）

S9 产物：`build/wallpapers/Asuna_S9/`（含 `assets/`、`project_manifest.json`、
`validation_report.json`）。对齐 `demo/S9_盛夏游乐场/assets`：

- 层数：texture 12/12、spine 2/2、particle 8/8（`missing=0`、`extra=0`）；
  texture 尺寸/位置最大误差 0.01（golden 两位小数舍入）；particle 参数与位置最大误差 0.01
  （`nodeRotZ`/`nodeQuat`/`emitDir`/`uv`/`shape`/`clamp`/`noise`/`customData`/mesh 均对齐；
  `renderer.mesh` 的 positions 按 golden 口径取 x,y 二维）。
- 事件：15/15（内置 10 + custom 5），字段差异 0；`validateEvents.ts --strict` 通过
  （0 reject / 0 coerce / 0 report）；`voiceManifest.ts` 通过（15 voice 全命中）。
- 音频：15 voice + 1 bgm 均由 `06_sounds` AudioClip.samples → ffmpeg libvorbis 转码；无缺失。
- 资源一致性：background/particle/Spine PNG 与 golden 逐像素对比除两项外一致：
  - `Asuna_S9_Background_13.png`：1239 像素 alpha 与 golden 不同（golden 对透明边做过手工清理；
    生成图忠实于源 Sprite）。
  - `Asuna_S9_Background_01.png`/Spine 图集按纹理裁切与一次 PMA 反预乘导出（与 golden 最大 1 级舍入差）。
- **已知 golden 差异（如实保留，未做伪造覆盖）**：
  1. `SoulDress_Asuna_09.skel`（主骨架）`position.x` 与 golden 差 8.25（约 0.34%），
     y/scale 在公差内；源 entity prefab（`SoulDress_Asuna.prefab` → `SoulDress_Asuna_Person`）
     当前变换与 golden 生成时版本略有差异。
  2. `SoulDress_Asuna_09_BJ_01.skel`（BJ 骨架）`scale` 差 0.0889、position 差约 160/142：
     当前 `Asuna_S9_Background.prefab` 的 `SoulDress_Asuna_Bg_01` 节点（scale 0.55 @ -833,-564）
     与 golden 隐含节点（≈0.51 @ -760,-499）不同，疑似资源包版本变化；未用 golden 数值覆盖源提取。
  3. `config.json` 中 `maxFps` 为框架值，demo golden 未写（`public/assets/config.json` 有）；
     对比脚本按 golden 缺省键不比较。
  4. `Asuna_S9_Background_04` 在当前 prefab 中 `m_IsActive=false`，通过 `profiles/overrides/Asuna_S9.json`
     的 `calibration.includeSprites` 显式纳入（与 golden 12 层对齐）；不启用 override 的皮肤不会包含
     非激活图片。`Asuna_S9_Background_03` 等未激活层被跳过（PLAN §2.1）。
- 批量冒烟（`batch --only ... --continue-on-error`）：
  - `Asuna_S9`（`星见亚砂/盛夏游乐场`）：`ok`（extract/project/validate + `--ts` 通过）。
  - `Asuna_S8`（`星语心恋`）：`partial` —— 提取出 4 texture / 6 spine / 1 particle / 10 events +
    bgm/voice；state 记录 `unsupported: per_skin_framing（无 override，fov/fitAspect 用默认）、
    action_families_marry（MarryAction/婚皮动作族 P2）`。
  - `Freesia_S6`（`蝶语吟花`）：`partial` —— 2 texture / 4 spine / 6 particles / 10 events + bgm/voice；
    同上 P2 `unsupported`（S6 golden 的 actionEffects/多层 Spine/婚皮族尚未在 P1 投影）。
  状态文件示例：`work/batch-state/Asuna_S9.json`、`Asuna_S8.json`、`Freesia_S6.json`。

## 关键实现口径（与 PLAN §2 对齐）

- 坐标：design 画布 1700×750；`s(z) = 2|z|·tan(fov/2)/H`；S9 override 的 `calibration.designOffset`
  记录 golden 遗留的视图校准（x=`cameraX/s_base`、y=33.6086），`origin` 设为 0；没有 override 的皮肤
  按 PLAN 公式 `world = cameraX + design*s(z)`。
- 层 z：S9 用 `calibration.zLayout`（图片按含 inactive 的顺序 -1520 起步长 10；主骨架 -1000；
  BJ -1455；Layer_01 粒子 -1454.5 起 0.5 步长；Layer_02 粒子 -1390 起 1 步长）。其它皮肤走通用
  按绘制序排 z 的兜底。
- Spine：`.skel` 原样拷贝（不转 JSON）；`.atlas` 行尾转 CRLF（与 golden 一致）；PMA 图集仅做一次
  反预乘 `round(RGB*255/A)`；骨架动画名用长度前缀字节检查（不依赖外部 Spine 工具）。
- 粒子：`obj.read_typetree()` 读取并尊重模块 `enabled`；曲线 `mode/a/b/keysA/keysB`；单位 =
  `s(z)` + prefab `localScale`；`nodeRotZ` 取节点本地 z 旋转、`nodeQuat` 仅在 x/y 非零时写入、
  `emitDir` 由 nodeRotZ 导出；`uv.wrap` 在 drift≠0 时 repeat 否则 clamp（匹配 golden）；
  `renderMode=4` 的 mesh 原样带 positions/uv0/indices；legacy Animation 旋转曲线→`groupRotation`
  （`alignment==2` 追加 `rotateSelf`）；`unsupported/warnings` 写入 scene_model。
- 事件：`CfgSoulSpineActionControlTable → CfgSoulSpineActionTable → CfgCVTable → CfgSoundTable` +
  I18N；custom 事件不入 Lua 推断，来自 `profiles/overrides/<slug>.json` 的 `customEvents` 或
  `customEventsFrom`（S9 引用仓库已跟踪的 `demo/S9_盛夏游乐场/assets/events.jsonc`，避免新增游戏
  文本入库）。
- 取景/风格人工值（S9 的 canvas/subtitle/touch/pointerTrail/bgm 音量等）放
  `profiles/overrides/Asuna_S9.json`，自动生成不覆盖；`minAspect/maxAspect` 不再生成。
- 只读源：除 `restore --apply` 外不写资源目录；不拷贝 `soultide-live2d-spine-tools` 实现。

## 验证命令

```bash
python -m unittest discover -s tools/asset_pipeline/tests -t . -v   # 离线单测（47 项，合成 fixture）
python tools/asset_pipeline/tests/smoke_real_sources.py --root "<Android>"  # P0 真实只读 smoke
```

本次已验证（2026-12-19）：
- 离线单测 **47 passed**。
- S9：`extract` → `project` → `validate --golden ... --ts` 通过结构/TS/golden（除上述已知 Spine 差异）。
- `batch`：S9 `ok`；S8/S6 `partial`（失败隔离与 state 已落盘，原因明确）。

## 许可与素材红线

- 游戏贴图 / 骨架 / 语音 / 文本不得入库；`public/assets/*` 与 `demo/S9_盛夏游乐场` 现有跟踪
  样本不扩大。生成物只写 `work/`、`build/`（gitignore）。
- `profiles/overrides/Asuna_S9.json` 只存框架配置/校准值，不含台词；custom 事件通过引用 demo
  已有跟踪文件保留，不新增游戏文本。
- 本目录代码为独立实现，仅参考方案 §1.3 所列算法思路；未拷贝 `soultide-live2d-spine-tools`
  或旧 `_work_tmp` 源码。仓库整体保持 GPL-3.0。
