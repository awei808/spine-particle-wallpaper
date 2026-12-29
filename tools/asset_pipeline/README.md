# asset_pipeline（P1：S9 端到端闭环 + 批量骨架；P2：S6/S8 批量生成）

把「游戏原始资源（`灵魂潮汐-resource/Android`）→ 批量解包/解码 → Wallpaper Engine
Web 壁纸工程（`config.json` + `events.jsonc` + assets）」整理成可重复、可增量、可验收的
工程化管线。方案真相见
[`docs/design/PLAN_批量解包到WE壁纸工程化方案_2026-12-17.md`](../../docs/design/PLAN_批量解包到WE壁纸工程化方案_2026-12-17.md)。

当前进度：**P0 完成；P1 S9 端到端闭环已跑通（2026-12-19）；P2 S6/S8 批量生成已跑通（2026-12-19）；
已解包资源缓存（`unpack` → `work/extracted/<slug>/`）已接入（2026-12-20）；无手动 profile 的皮肤
生成独立候选 profile + 自适应按宽默认（2026-12-23 起；2026-12-22 曾为自由取景）**。
- 已实现命令：`doctor` / `restore`（dry-run 默认，`--apply` 才写且强制 MD5） / `index`（sqlite）/
  `catalog` / `plan` / **`extract`** / **`project`** / **`validate`** / **`unpack`** / **`batch`** /
  **`frame-thumbnails`**（补拍最大画幅缩略图）/ **`festival-unpack`**（按角色解包节日特殊语音）。
- 一次 `unpack` 把选中的皮肤从源 AB 解成 `work/extracted/<slug>/`（`scene.json` + `assets/` +
  `manifest.json`）；之后 `project` / `batch` 直接复制已解出的贴图/骨架/音频并重建
  `config.json` / `events.jsonc`，**不再打开 AssetBundle / LuaJIT / assetMap，也不再要求 `--root`**。
  缓存未命中或失效时 `batch` 仍可从源资源自动解包。
- P1：S9（`Asuna_S9`）从 AB 生成到 `build/wallpapers/Asuna_S9/`（12 texture / 2 spine / 8 particle /
  10 内置事件 + 5 custom / 15 voice / 1 bgm），`validateEvents.ts --strict` 与 `voiceManifest.ts`
  均通过；golden 对比见下节「P1 验证结果」。
- P2：S6（`Freesia_S6`，蝶语吟花）与 S8（`Asuna_S8`，星语心恋）补齐 per-skin overrides、
  多层 Spine/flipX/actionEffects/婚皮动作族/phaseAnimations、extended 粒子 schema；S6 18 事件 /
  6 texture / 4 spine / 18 particle，S8 18 事件 / 4 texture / 6 spine / 3 particle；对部署 golden
  的 `validate --golden --ts` 均 PASS（仅 Spine 图集 PNG 的 golden 旧处理差异，见「P2 验证结果」）；
  `batch` 三者均为 `ok`。
- 未导出任何成品素材到 git；所有产物只写 `work/`、`build/`（均 gitignore）。
- 未操作 Wallpaper Engine 进程/部署工程。

## 分层与文件

```text
tools/asset_pipeline/
  cli.py                       # 子命令解析 / 实现 / --help（不硬编码本机绝对路径；含 frame-thumbnails）
  errors.py                    # PipelineError / DependencyError / SourceError
  extracted.py                 # work/extracted/<slug>/ 布局 / 指纹（selected、profile、源文件）/ 有效性校验
  profiles.py                  # profile 解析优先级 / 生成候选 profile（独立存储）/ profile_fingerprint / provenance
  framing.py                   # 显式 frameRect 校验（有限数、正宽高；拒绝 NaN/Infinity）
  frame_geometry.py            # Python 版最大画幅几何（与 src/frameGeometry.ts 同公式，供缩略图/工具共用）
  frame_thumb.py               # 最大画幅缩略图生成（Playwright 截 idle 最大画幅并写 config.frameThumbnail）
  shell.py                     # --shell-from 壳校验（manifest → source map → bundle 符号）与 engine-manifest 写入
  requirements.txt             # UnityPy + lupa + opencv-python-headless
  sources/
    resource_root.py           # version.json 清单 / 磁盘差集 / MD5 / APK 只读核对与安全补齐
    lua_source.py              # LuaJIT 字节码 TextAsset → lupa.luajit21 + I18N 桩 + route 分片
    csv_source.py              # 11_tables_base.ab 的 150 张 CSV
    asset_map.py               # assetMap.clv TSV 流式读取 + DressSpine prefab 反查
    catalog.py                 # 角色/皮肤/SoulRes/controlId/slug/prefab 依赖目录
  decode/
    asset_index.py             # work/asset-cache/index.sqlite
    spine_unit.py              # SDA → skel(atlas/texture) 三件套；PMA ETC2 净化 → 反预乘 → 透明区 RGB 外扩；动画名/后缀候选检查
    etc2_clean.py              # V4.4 Spine PMA ETC2 4x4 边缘去噪（从 soultide-live2d-spine-tools 移植；OpenCV）
    pointer_textures.py        # P2 pointerTrail 贴图从源资源解析（scene particle / FX_UI_CommonUI_Click / effect 扫描；无 demo 兜底）
    audio.py                   # AudioClip.samples → WAV → OGG（ffmpeg 经 --ffmpeg / SOULTIDE_FFMPEG）
    # ab_reader / bundle_store / asset_refs / prefab_walk / material / particle / game_framing
    # 已迁入独立子模块 packages/spine-particle-runtime/spine_particle_decoder/
    # （通过 tools/asset_pipeline/__init__.py 注入 sys.path；errors.py 为兼容 re-export）
    # game_framing.py：读 base.apk level0/UICamera + ui.ab 的 mainui.prefab + maincity.ab 全部 SerializedFile 的游戏基线（2026-12-27）
  adapters/
    jsonc.py                   # JSONC 解析（供 overrides/事件参考）
    events_builder.py          # controlId → actions → CV/Sound/I18N → events.jsonc；custom 事件合并；P2 婚皮/动作族/phaseAnimations/标签覆盖
    festival.py                # 角色级节日特殊语音（情人节/七夕/春节/圣诞问候）：Sound/CV/I18N 发现 → work/festival-voices/<角色>/ 缓存
                               # （manifest.json + voice/*.ogg）；project/batch 合并 4 条 festival 事件并补 copy OGG
    action_effects.py          # P2 CfgSoulSpineActionTable EffectId/MarryEffectId → EffectEntity prefab → actionEffects + 粒子组
    scene_model.py             # 规范化中间模型（design 几何/z 全序/事件/BGM/actionEffects/pointer 贴图/warnings/unsupported）
    we_projector.py            # scene_model → config.json + assets/* + events.jsonc（含框架 UI skin 与 pointerTrail 来源清单）
                               # export_scene_assets() 解包资源；project_scene(extracted_assets=...) 从缓存组装
  validate/
    golden.py                  # 与 golden config/events/assets 对比（层级/贴图/骨架/粒子/事件）
    skeleton.py                # 结构校验：文件存在、骨架动画名、voice/bgm、pointerTrail/UI skin 资源、事件非空
  profiles/
    base.config.template.json  # 默认环境配置
    overrides/Asuna_S9.json    # S9 人工校准值（canvas/calibration/config；custom 事件引用 demo 文件）
    overrides/Freesia_S6.json  # P2 S6 校准值（fov/canvas/zLayout/actionEffects 顺序/particleOverrides/配置）
    overrides/Asuna_S8.json    # P2 S8 校准值（fov/canvas/draw_schedule/spineOrder/actionParticles/legacy 粒子覆盖/配置）
  tests/
    test_sources.py            # P0 离线 unittest（合成 fixture）
    test_p1_decode.py          # P1/P2 离线 unittest（曲线/梯度/事件/婚皮族/pointer/投影/校验/批量目标）
    test_extracted.py          # 解包缓存：指纹/失效校验 + 无 store 的缓存组装
    test_profiles_candidates.py # 候选 profile 优先级/存储隔离/幂等/指纹/自适应按宽 config/shell 校验/批量 override 隔离/显式婚皮动画
    test_frame_thumbnail.py    # 最大画幅几何/缩略图生成与配置/CanvasScaler gameFraming/validator 缩略图检查
    test_game_framing.py       # 游戏基线：base.apk level0/UICamera + mainui.prefab CanvasScaler + 多 SerializedFile 场景元数据/跨文件对象查找/推导 37.5/自洽/回退（2026-12-27）
    test_spine_mix.py          # Spine SDA defaultMix / scene spineMix / config.spine 写入与显式保留（2026-12-27）
    test_spine_defaults.py     # 生成配置默认 spine.trackModel=replace / touchFeedbackMode=game、显式覆盖、旧缓存、校验器/golden（2026-12-27）
    smoke_real_sources.py      # P0 真实资源只读 smoke
    report_golden.py           # P1/P2 可重复 golden 对比摘要脚本（只打印指标，不含游戏文本）
    sync_golden_events.py      # 把部署 golden 的 events.jsonc 复制到 ignored work/golden-events/（本地生成用）
```

输出目录约定（均已 gitignore）：`work/asset-cache/`（`index.sqlite`、`catalog.json`、
`cab_map.json`）、`work/plans/`、`work/raw/`、`work/extracted/`（解包后的源资源缓存，见下节）、
`work/unpack-state/`、`work/batch-state/`、`work/generated-profiles/`（生成候选 profile 独立存储，
默认写到其 `overrides/<slug>.json`，不入库、绝不覆盖手动 `profiles/overrides/`）、
`build/wallpapers/`、`work/festival-voices/`（角色级节日语音缓存，gitignore）。

## 一次解包、反复组装（`work/extracted/`）

```text
work/extracted/<slug>/
  scene.json     # 与 work/raw/<slug>.json 同结构（已含 profile/事件/场景模型）
  assets/        # 已解码成品：贴图 PNG、Spine .skel/.atlas/图集 PNG、粒子/pointer 贴图、voice/*.ogg、bgm/*.ogg
  manifest.json  # 解包元数据：selected/profile/源文件指纹、exported 清单、audio_resolved、asset_warnings
```

- `unpack`：按 catalog（可 `--only`）逐个解包；已有有效缓存直接 `cached` 跳过，`--force` 重解；
  失败/跳过写 `work/unpack-state/<slug>.json`。解包在临时目录完成后原子替换，失败不污染旧缓存。
- `project --raw work/extracted/<slug>/scene.json --out <dir>`：自动识别同级 `manifest.json` +
  `assets/`，直接复制二进制资源并重建 config/events，**不读 AB / LuaJIT / assetMap，不需要 `--root`**。
- `batch`：每个目标先查 `work/extracted/<slug>/` 有效性（选定皮肤、profile/override、源文件
  大小/mtime、pipeline 版本、音频要求）；命中则只跑 `project`+`validate`（`cached`），未命中且
  有 `--root` 时自动解包再组装（`unpacked`）；全量命中时可不传 `--root`。`--refresh-extracted`
  强制重解。
- 失效规则：`pipeline_version`、皮肤 `selected`、解析出的 profile（手动 `profiles/overrides/<slug>.json`
  / 生成候选 `work/generated-profiles/overrides/<slug>.json`，含 provenance）或其引用的
  `customEventsFrom`/`eventOverridesFrom` 内容、实际读过的源 AB/Lua/assetMap 的 size/mtime
  变化都会让缓存失效；源文件不存在时不视为失效（缓存可离线使用）。
- 缓存只在本地，`work/` 已 gitignore（`.gitignore` 里也显式列了 `/work/extracted/`）；
  不要把解包产物提交进 git。

## 无手动 profile：生成候选 + 自适应按宽（2026-12-23 更新；2026-12-22 曾为自由取景）

- **独立生成存储**：手动 profile 仍在 `tools/asset_pipeline/profiles/overrides/<slug>.json`；
  没有手动 profile 时，管线会在 `work/generated-profiles/overrides/<slug>.json` 生成**确定性、带
  provenance 的候选 profile**（`_provenance.kind: "generated_candidate"`, `calibrated: false`），
  绝不写/覆盖手动 profile。`--generated-profiles-dir`（别名 `--generated-profiles`）可改根目录，
  默认就是 `work/generated-profiles`；直接调用 `load_profile` / `profile_fingerprint` 也走同一默认，
  不依赖 CLI 额外参数。
- **优先级**：显式 `--override <path>`（只允许单目标）> 手动 slug profile >
  生成候选 > 框架默认。`batch` / `unpack` 匹配到多个目标时再传单个 `--override` 会直接报错
  （提示改用 `profiles/overrides/<slug>.json` 或 `--only` 单目标），避免误复用。
- **候选默认 = 自适应按宽 + 扩展粒子 schema**：候选显式 `canvas.fitAspect: "width"` 与
  `canvas.fitAdaptive: true`（自适应按宽，适配桌面 16:9/16:10；手机 20:9 / 与游戏内
  按高一致由手动 profile 显式写 `fitAspect: "height"`），也省略 `frameRect`（自适应模式不需要）。
  不发明/测量 FOV（候选文件不写 `fov`，沿用中性框架默认 `75` 并用同一值做 mesh 投影；S9 的
  `59.255924` 等实测值只留在各自 profile）。若作者在
  `profile.config.frameRect` 显式写了合法矩形则保留（自由取景用）；`scene.canvas.frameRect` 优先于
  config；非法/非有限/正宽高规则见 `tools/asset_pipeline/framing.py`。旧版遗留的规范自由取景候选
  （`_provenance.framing.mode:"free"` 且未被人为修改）会在下次加载时自动迁移，编辑过的候选不覆盖。
  候选 profile 同时默认 `particleSchema: "extended"` + `uvDriftFromMaterial: true`：扩展 schema 才会
  写出曲线端点模式（`pre/post`，Unity serialized `0=PingPong/1=Loop/2=Clamp/3=Default`）与逐键
  Hermite `tangentsA/B`（Lilyiro_S5 `hudie` 蝴蝶要按 `RotationModule.x` 的 raw `post=1 = Loop` 在整段
  飞行寿命内持续扇翅；缺前端点元数据时旧运行期把关键帧外钳成常值，形态僵直不变）；
  `uvDriftFromMaterial: true` 保持与 legacy 候选一致的材质 `_UV_t` 漂移解码。
- **provenance / state / 缓存**：候选会在 scene warnings、`work/batch-state/<slug>.json`
  的 `profile`（`source: "generated_candidate"`, `calibrated: false`, `fingerprint`）与
  `project_manifest.json` 中如实标记；不会把候选称为手动/金标校准。`profile_fingerprint` 已包含
  候选文件/provenance（手动 profile 的 v1 指纹保持不变，已校准缓存不失效）；候选修改/删除或手动
  profile 出现/移除都会使解包缓存失效。
- **自由取景默认矩形（2026-12-23）**：`frameGeometry.defaultFrameRectFor` 改为以**设计画布宽度**为基准
  计算屏幕比例矩形（宽取设计宽、高按视口比例，超出最大画幅时才等比缩小），锚设计画布中心；不再从
  最底层 texture 的 `frameBounds` 取最大比例矩形（否则底图特别大/小的皮肤默认缩放会漂移）。用户手动
  平移/缩放/最大取景与已保存 `frameRect` 行为不变；`maxFrameRectOf` 仍作为自由取景的边界上限。
- **最大画幅缩略图（2026-12-23）**：自由取景面板预览缺省需要 `config.frameThumbnail`。新增
  缩略图生成入口：`project --frame-thumbnail`、`batch --frame-thumbnails`、独立
  `cli.py frame-thumbnails [--out build/wallpapers] [--only ...] [--width 850]`；Playwright 以
  `fitAdaptive:false` + 显式 `frameRect=最大画幅`、关闭自动事件并 `lockIdle()` 后截 idle 画面，写
  `assets/<slug>_FrameThumb.png` 并更新 `config.json` 的 `frameThumbnail`。缺引擎壳（`index.html` +
  `bundle.js`）或 Playwright 时非致命跳过并写 warning（不伪造图片）。`tools/make_frame_thumbs.py`
  复用 `frame_geometry.py` 同一套 `frame_bounds` 公式；`validate` 会检查 `frameThumbnail` 指向的文件
  存在，`_copy_ui_theme_assets` 也会复制 profile 显式指定的缩略图。
- **游戏内取景基准元数据（2026-12-23）**：`prefab_walk` 解析 prefab 中出现的 `CanvasScaler`
  （`m_UiScaleMode` / `m_ReferenceResolution` / `m_ScreenMatchMode` / `m_MatchWidthOrHeight`），
  `scene_model` 记录到 `scene.gameFraming`（`fit_aspect: height|width|None`、原始
  `match_width_or_height`、`fit_aspect_exact`：`match` 在 (0,1) 混合值按 ≥0.5 归 height 并标记
  exact=false；参考分辨率是否等于设计画布，参考分辨率不一致会告警），并带入 `project_manifest.json`；
  旧缓存缺 `gameFraming` 时 projector 写 `available:false/source:pre_extracted_scene` 并告警。
  当前皮肤 prefab 树里没有 `CanvasScaler` 时如实记录 `available:false`（不编造）；该元数据供需要
  游戏一致/手机 20:9 的 profile 校准核对，桌面默认仍按宽。2026-12-27 起优先读 `base.apk`
  `level0/UICamera` + `ui.ab` 的 `mainui.prefab`（`maincity.ab` 作场景世界路径元数据）并写成
  `source:"game_mainui_prefab"`，皮肤 prefab 的 CanvasScaler 降为回退来源（见下节
  「游戏基线（gameFraming）来源与世界单位」）。
- **婚皮显式动画**：`CfgSoulSpineActionTable` 行的 `MarryActionState`（catalog 的 `marry_animation`）
  是誓约后动画的权威来源（如 Colcher_S3 的 `touch1 -> touch_marry`）；`apply_phase_animations`
  优先使用骨架中存在的显式名，缺失时才回退旧的后缀/相似 `_marry` 名启发式；后缀已解析为同名时
  不写多余 `phaseAnimations`（保持 S6/S8 既有输出逐字节不变）。
- **壳校验**：`--shell-from` 现在要求提供支持当前自由取景几何的引擎壳（`dist` 或生成的工程壳），
  旧 `demo/S9_盛夏游乐场` 壳 / 旧 `build/_shell` 会失败并给出可操作错误。验证顺序：
  槽位 manifest（`engine-manifest.json` / `shell-manifest.json` / 生成的 `project_manifest.json`
  的 `shell` 块，带 bundle sha 校验）→ `bundle.js.map` 的 `frameGeometry.ts` 源码 → 最后才扫
  `bundle.js` 的强符号（`fitAdaptive` / `frameRect` / `maxFrameRectOf` / `resolveFrameRectForViewport`）；
  生成工程会写 `engine-manifest.json`，下次作为 `--shell-from` 时优先走 manifest。
  旧的 demo/构建壳请先 `npm run build`，用 `--shell-from dist`（dist 含 `index.html` + `bundle.js`）；
  `dist` 没有 `project.json` / `preview.jpg` 时，重建已有工程会保留目标目录原有的这两个文件。
  **未传 `--shell-from` 时**：`project` / `batch` 会优先自动使用仓库 `dist/`（存在 `index.html` +
  `bundle.js` 即可）刷新引擎壳，其次校验并沿用目标工程已有的壳；任何旧壳/缺文件都会报可操作错误，
  不再静默保留上一次生成留下的旧 `bundle.js`（2026-12-22：`Akaset_S4` 黑屏/ `Colcher_S2` 粒子
  旧行为即旧壳未刷新）。

## 环境与依赖

- Python 3.12，已探测：`UnityPy 1.25.3`、`lupa 2.8 (luajit21)`、`Pillow 12.3.0`、`numpy`、`opencv-python-headless`（cv2）。
- 依赖安装：`python -m pip install -r tools/asset_pipeline/requirements.txt`
- ffmpeg 不在 PATH 也可用参数传入（不写死默认值）：
  `--ffmpeg <ffmpeg.exe>` 或环境变量 `SOULTIDE_FFMPEG`。缺失时 `unpack`/`project` 会记录
  `skipped_audio` 与 warning，不伪造音频；解包缓存 `audio_resolved=false` 时，之后不带
  `--skip-audio` 的 `batch` 会把该缓存视为音频不完整并重新解包（需 `--ffmpeg`）。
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
  --ffmpeg "<ffmpeg.exe>" --shell-from dist
python tools/asset_pipeline/cli.py validate --project build/wallpapers/Asuna_S9 \
  --golden "demo/S9_盛夏游乐场/assets" --ts --json > work/validate_s9.json

# 可重复的 golden 对比摘要
python tools/asset_pipeline/tests/report_golden.py \
  --project build/wallpapers/Asuna_S9 --golden "demo/S9_盛夏游乐场/assets"

# TS 侧自检（等价于 validate --ts；也可手工跑）
npx ts-node --transpile-only scripts/validateEvents.ts build/wallpapers/Asuna_S9/assets --strict
npx ts-node --transpile-only scripts/voiceManifest.ts \
  build/wallpapers/Asuna_S9/assets/voice build/wallpapers/Asuna_S9/assets/config.json

# 按角色批量解包节日特殊语音到 work/festival-voices/<角色>/（4 条问候：Valentine/Qixi/SpringFestival/Christmas）
python tools/asset_pipeline/cli.py festival-unpack --catalog work/asset-cache/catalog.json \
  --root "<Android>" --ffmpeg "<ffmpeg.exe>" --continue-on-error --out work/festival-voices

# 一次解包到 work/extracted/<slug>/（scene.json + assets + manifest）；之后可离线组装
python tools/asset_pipeline/cli.py unpack --catalog work/asset-cache/catalog.json \
  --only "星见亚砂/盛夏游乐场" --workers 1 --continue-on-error \
  --root "<Android>" --ffmpeg "<ffmpeg.exe>" --out work/extracted

# 从已解包资源组装（不需要 --root；project 自动识别 scene.json 同级的 assets/manifest）
python tools/asset_pipeline/cli.py project \
  --raw work/extracted/Asuna_S9/scene.json --out build/wallpapers/Asuna_S9 \
  --shell-from dist

# 批量（优先用 work/extracted 缓存；未命中时用 --root 自动解包；失败隔离 + state）
python tools/asset_pipeline/cli.py batch --catalog work/asset-cache/catalog.json \
  --only "星见亚砂/盛夏游乐场" --workers 1 --continue-on-error \
  --root "<Android>" --ffmpeg "<ffmpeg.exe>" --out build/wallpapers --ts

# P2：S6/S8 本地 events 文本准备（部署 golden 文本只进 ignored work/golden-events/，不入库）
python tools/asset_pipeline/tests/sync_golden_events.py \
  --golden-events "<WE>/projects/myprojects/蝶语吟花S6/assets/events.jsonc" \
  --out work/golden-events/Freesia_S6.jsonc
python tools/asset_pipeline/tests/sync_golden_events.py \
  --golden-events "<WE>/projects/myprojects/星语心恋S8/assets/events.jsonc" \
  --out work/golden-events/Asuna_S8.jsonc

# P2：S6 / S8 批处理（每个 slug 单独 --only）
python tools/asset_pipeline/cli.py batch --catalog work/asset-cache/catalog.json \
  --only Freesia_S6 --workers 1 --continue-on-error --root "<Android>" \
  --ffmpeg "<ffmpeg.exe>" --out build/wallpapers --shell-from dist --ts
python tools/asset_pipeline/cli.py batch --catalog work/asset-cache/catalog.json \
  --only Asuna_S8 --workers 1 --continue-on-error --root "<Android>" \
  --ffmpeg "<ffmpeg.exe>" --out build/wallpapers --shell-from dist --ts

# P2：对部署 golden 的完整对比（S6/S8 PASS；S9 仅保留 P1 已知 Spine 差异）
python tools/asset_pipeline/cli.py validate --project build/wallpapers/Freesia_S6 \
  --golden "<WE>/projects/myprojects/蝶语吟花S6/assets" --ts --report work/validate_s6_final.json
python tools/asset_pipeline/cli.py validate --project build/wallpapers/Asuna_S8 \
  --golden "<WE>/projects/myprojects/星语心恋S8/assets" --ts --report work/validate_s8_final.json
python tools/asset_pipeline/tests/report_golden.py --project build/wallpapers/Freesia_S6 \
  --golden "<WE>/projects/myprojects/蝶语吟花S6/assets"
```

子命令要点：
- `extract`：读 plan + catalog + LuaJIT；解析背景 prefab（`MainCity_Dress_BG/<slug>_Background.prefab`）
  与 SoulAction entity prefab；输出 raw JSON（scene 层/骨架/粒子/事件/BGM/warnings/unsupported）。
  没有手动 profile 时会按需写生成候选到 `work/generated-profiles/overrides/<slug>.json`
  （`--generated-profiles-dir` 可改根；候选不会写 `profiles/overrides/`）。
  加 `--assets-out <dir>` 时同时导出贴图/`.skel`/`.atlas`/PMA Spine 图/粒子贴图/voice/bgm
  （`--ffmpeg`/`SOULTIDE_FFMPEG`，`--no-audio` 跳过音频），供 `unpack` 使用。
  仅支持 `runtime: spine`；Live2D 返回明确错误。
- `festival-unpack`：读 `Sound`/`CV` CSV + Lua I18N，按 `CV/<Char>/<Char>_<Holiday>_Greet.ogg`
  发现全部角色（54 个），逐角色解包到 `work/festival-voices/<Char>/`（`manifest.json` +
  `voice/*.ogg`），缓存校验源文件 size/mtime，`--force` 重解，状态写
  `work/unpack-state/festival-<Char>.json`。`--only` 支持角色名/英文名/slug。
- `unpack`：按 catalog 批量调用 `extract --assets-out` 生成 `work/extracted/<slug>/`；先校验缓存，
  有效则 `cached` 跳过，`--force` 强制重解；状态写 `work/unpack-state/<slug>.json`。
  `extract` 也会顺带确保该角色节日语音缓存存在（`--no-festival` / `--no-audio` 跳过）。
- `project`：`--raw` 指向 `work/extracted/<slug>/scene.json`（同级有 `manifest.json` + `assets/`）
  时直接复制解包资源并重建配置，**不碰源 AB、不需要 `--root`**；否则仍按旧路径从 raw 读取 AB
  导出贴图/`.skel`/`.atlas`/PMA Spine 图/粒子贴图/voice/bgm。生成 `assets/config.json` +
  `assets/events.jsonc` + 可选 `--shell-from` 引擎壳（必须是支持当前自由取景几何的新壳；旧壳会
  报可操作错误；成功复制时写 `engine-manifest.json`）。`--generated-profiles-dir` 同 `extract`。
  **节日特殊语音**：按角色从 `work/festival-voices/<角色>/` 注入情人节/七夕/春节/圣诞 4 条问候事件
  （`phase: "festival"`、每日配额、角色专属文本/语音），并复制对应 OGG 到 `assets/voice/`；
  若 override/custom 事件已引用同一节日语音（S9/S8/S6 golden）则保持原条目不动；缺失缓存且
  有 `--root` 时会自动解包该角色缓存。`--festival-dir` 可换缓存目录，`--no-festival` 关闭。
  `--no-audio` / `unpack --skip-audio` 时只写事件不复制音频（沿用 audio_resolved=false 口径）。
- `validate`：结构校验（文件存在、骨架动画名、voice/bgm、事件非空）+ 可选 golden 对比 +
  可选 `--ts`（`validateEvents --strict` / `voiceManifest`）。报告默认写 `<project>/validation_report.json`。
- `batch`：按 catalog 去重（同 slug 优先 spine），每个目标先查 `work/extracted/<slug>/`：
  有效则跳过解包直接 project→validate（state 里 `extracted: cached`）；未命中/失效且有 `--root`
  时自动解包后再组装（`extracted: unpacked`）；`--refresh-extracted` 强制重解；
  `--extracted-dir` 可换缓存根目录；全量命中时 `--root` 可省略。`--only` 支持 slug/角色名；
  `--workers` 多线程启动独立子进程；失败/跳过/partial 都落 state；`--continue-on-error` 控制
  失败后继续；`--ts` 每项跑 TS 校验；`--frame-thumbnails` 为每项补拍最大画幅缩略图（`project
  --frame-thumbnail`）。无手动 profile 的目标使用生成候选（自适应按宽 `fitAspect:"width"`，state/
  `project_manifest.json` 记录 `profile.source=generated_candidate`、`calibrated:false` 与
  fingerprint）；匹配多个目标时传 `--override` 会直接报错（单目标才允许）。

## 批量审查修复（2026-12-19，全量 110 套）

对 HEAD `7c7dda6` 的纯净副本跑全量 `batch --skip-audio`：110/110 `failed`（语音未转码被算成错误，
且 state 里的 `error` 是一段被截断的 JSON）。逐项排查后修了下面这些；默认行为对**所有**未校准皮肤生效，
三个已校准皮肤靠 profile 开关保持与 golden 逐字节一致（见文末表格）。

粒子 / 着色器（子模块 `packages/spine-particle-runtime/spine_particle_decoder/material.py` / `particle.py`、引擎 `ParticleMeshConfig.tint`）

- 颜色乘子按**游戏包里反编译出的片元程序**来（`SHADER_COLOR_SEMANTICS`）：Unity Legacy 的
  `Additive` 与 `Alpha Blended` **都是** `(2 × 顶点色) × _TintColor × 贴图`（缺省 0.5 灰 = 中性）；
  `FX_qqc/UVliudong*` 的 `_Color` 是 1 倍，`FX_qqc/Particle_Add` 的 `_Color` 是 2 倍、alpha 恒 1，
  `raodong*` 的 `_color` 1 倍且 rgb 再乘 `_qiangdu`。折算后的乘子写进新的 `tint` 字段
  （缺省不写 ⇒ 旧工程逐位不变）。全部 110 套皮肤用到的 19 种 shader / 593 个材质都核对过；
  表外的 shader 退回 Unity 约定，并在 warnings 里标注 `not verified`。
- `_Alphe` / `_offon` 只在 shader **声明**时才生效：Legacy 着色器材质上的 `_Alphe` 是残留值
  （游戏忽略它），此前被乘上去，粒子最亮到 1.8 倍。
- 只有真正读 `_GrabTexture` 的 shader 才按「屏幕扭曲」跳过；`FX_qqc/distort_additive` 只扰动自身 UV，恢复绘制。
- `scalingMode=Local` 且节点自身缩放 > 5（已是 UI 像素）时不再乘 30；发射器朝向改用节点**世界**旋转；
  补出引擎早已支持但从未投影的 `velocity.z/orbital*/radial/space`、`force`、`colorBySpeed`、
  `sizeBySpeed`、`rotationBySpeed` 与噪声/UV 细节（全为零的曲线不写）；世界空间模拟、3D 旋转、
  子发射器等不支持的特性逐条进 warnings，不再静默丢弃。

场景 / 骨架 / 事件

- `RawImage` 节点进入场景（按 `m_UVRect` 裁切导出）；负缩放的 spine 写出 `flipX/flipY`。
- 动作特效：按 `CfgSoulSpineActionTable.EffectOrder` 插到角色前后正确的层；挂到实体 `Point_Root`
  （含未激活的），缺失时回退到角色骨架；同后缀 prefab 重名时自动改名。`EffectOrder == 角色 order`
  为**同层**：按 prefab local z（`ui_wz`，越小越靠前）再按 `sortingFudge`（越小越靠前）排序，
  `>` 才严格在前、`<` 严格在后；子发射器跟随父级 z。动作特效组内同样按 `(local_z, sortingFudge, dfs)`
  排静态 z（修复 Alisa_S3 绘本页 `sedi` 底板盖住 `bendi`/`renwu`/`kuang`），且不再对动作粒子输出
  `renderer.fudgeToZ`（避免二次施加）。`CfgSoulSpineActionTable` 普通态与 `MarryAction` 誓约池分开
  建模：`MarryAction` 行的 `EffectId` 不再泄漏成普通态 `touch2` 绑定（Alisa_S3 9008153），
  同时出现在两池的 action id（如 Andrea_S4 223006）两条分支分别注册。背景粒子 `sortingFudge`
  仅输出有界 `renderer.fudgeToZ`（`fudge==0` 不写字段；只做同 z 平手/层内微调，不跨层重排）。
- 粒子 config 新字段接线：`randomSeed`/`autoRandomSeed`（仅 `autoRandomSeed=false` 写出）、
  `dissolve`/`dissolveWrap`（`FX_qqc/FX_rongjie_ruanbian[_add]`）、`trail.mask02FileName`/
  `trail.raodong`；`we_projector.PARTICLE_CONFIG_KEYS`、`textureAliases`、`existing_textures`、
  资源导出（`dissolve_texture`/`trail_mask02_texture`/`trail_raodong_texture`）与 golden/skeleton
  校验器同步覆盖。旧 `work/extracted/*/scene.json` 缓存没有 `ui_wz`/新 action 排序，需 `unpack --force`
  后重新 `project` 才生效。
- `isCharacter` 默认显式写出（主骨架 `true`、其余 `false`）—— 引擎的回退判据会被「带两个动画的挂件骨架」
  骗过，触摸/问候/待机会整体失效。
- 贴图层的 `rotation`（prefab 节点的世界 Z 旋转）引擎开始支持；17 层旋转过的背景此前被画成正的。
- 骨架动画名只输出骨架里真实存在的（4 个挂件骨架只有 `animation` 却被写成 `idle`，运行时会抛异常）；
  动画名匹配改为严格长度前缀（`idle` 不再命中 `idle_marry`）。
- 誓约皮肤：`MarryAction` 行所在的 `postMarry` 事件族自动声明进 `subtitle.eventFamilies`（引擎的缺省
  动作族随之变为誓约后，面板里可切回）；主骨架缺 `_marry` 动画、或缺任一条事件换名后的动画时，
  整族回退为普通事件并告警。

批处理 / 校验

- `--skip-audio`（`project --no-audio`）时语音/bgm 缺失只告警；`project_manifest.json` 记录 `audio_resolved`。
- `validate` 新增：每个 spine 层的 `animationName` 必须在自己的骨架里、至少一层是角色、`actionEffects`
  引用的粒子必须存在、动作族换名后的动画必须存在。
- `batch`：state 的 `error` 改为可读的校验错误摘要（取自 `validate --json` 的 `structural.errors`）；
  同 slug 的多个 controlId 在摘要里通告；实体 prefab 优先取
  `CfgElementEntityTable[SoulAction].PrefabName`（当前 110 套与原来的名字启发式结果一致，启发式仅作回退）。

profile 开关（`profiles/overrides/<slug>.json` 顶层，或 `calibration` 下）：

| 开关 | 默认 | 作用 | 谁钉了别的值 |
| --- | --- | --- | --- |
| `materialTint` | `true` | 解析并写出材质颜色乘子 `tint` | S6 / S8 / S9：`false`（golden 把 `2×_TintColor` 手工折进了 `startColor`） |
| `emitIsCharacter` | `true` | 写出 `isCharacter` | S9：`false`（demo golden 早于该字段） |
| `respectColorModuleEnabled` | `true` | 关闭的 ColorModule 输出 `alphaSource:"disabled"`（Unity 语义） | S6 / S8 / S9：`false`（golden 依赖残留 alphaKeys） |
| `actionEffectMountSkip` | `[]` | 显式列出不挂到 `Point_Root` 的动作特效 prefab | S6：`FX_UI/FX_Freesia_S6_Background_chat`、`..._touch2` |
| `rotateSelfParticles` | `[]` | 显式列出绕枢轴自转的粒子（不再由 `renderer.alignment==2` 推断） | S9：`["motianl"]` |
| `particleNodeRotation` | `"world"` | 发射器朝向用世界旋转 | S9：`"local"`（demo 的游乐设施粒子挂在旋转父节点下，两者只是不同时刻的快照） |
| `normalizeActionRootScale` | `false` | 强制把动作 prefab 根缩放归一为 1；默认只归一化 `root scale ≈ 1/ui_per_spine` 的挂载伪影 | Freesia_S5 走自动检测 |
| `localScaleUiPxHint` | `5.0` | Local scaling 节点自身缩放超过该值视为已是 UI 像素 | 可按皮肤覆盖 |
| `mainSpine` | 自动 | 显式指定主骨架（骨架名或节点名）；默认取拥有动作动画的骨架 | 可按皮肤覆盖 |
| `limitLayerPaths` / `limitLayerNodes` | `[]` | 额外限制层路径子串 / 节点名（替代 `layer_05_limit` 硬编码） | 可按皮肤覆盖 |

验证：`python -m unittest discover -s tools/asset_pipeline/tests -t .`（255 个）；golden：S6 / S8 PASS，
S9 仅剩下文「P1 验证结果」列出的两处已知 spine 差异。修复明细与前后对比见
`docs/reports/REPORT_批量管线审查修复_2026-12-19.md`。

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

## P2 验证结果（2026-12-19，S6/S8）

产物：`build/wallpapers/Freesia_S6/`、`build/wallpapers/Asuna_S8/`（含 `assets/`、
`project_manifest.json`、`validation_report.json`、引擎壳）。对齐部署 golden
（`<WE>/projects/myprojects/蝶语吟花S6/assets`、`星语心恋S8/assets`）：

- **层数 / config**：S6 texture 6/6、spine 4/4、particle 18/18；S8 texture 4/4、spine 6/6、
  particle 3/3；`config.json` field diffs 0；`actionEffects`（含 `*_marry` 动作）两套均一致。
- **事件**：S6/S8 各 18/18（内置 13 + custom 5）；`phaseAnimations`、`eventFamilies`（`_marry`）、
  `voiceMode: basename`、`eventOverridesFrom` 标签全部对齐，field diffs 0；
  `validateEvents.ts --strict`：18 条 0 reject / 0 coerce / 0 report；`voiceManifest.ts`：
  17 条全命中。自定义事件文本与人工标签来自 ignored `work/golden-events/<slug>.jsonc`
  （由 `sync_golden_events.py` 从部署 golden 生成；fresh clone 跑 batch 前需先同步，否则
  `extract` 记录 `customEventsFrom/eventOverridesFrom file not found` warning）。
- **Spine 几何**：S6 max_pos_err 0.0004、scale/size 0；S8 max_pos_err 0.0049、scale/size 0；
  layer diffs 0（golden 数值舍入级）。
- **粒子**：S6 18 层、S8 3 层全部 0 差异（含 extended schema、`fadeBelowDesignFrame`、
  `emitIsCharacter`、`spinDegPerSec`/`limitEdge`、`actionEffects` 粒子上传顺序）。
  S8 的 `trail01` 与 `fx_touch1_glow`/`fx_touch1_glow_1` 在部署 golden 中是旧版人工/遗留值
  （源 prefab 为 add/noise/size3D=false、localScale=1.0、位置 95.41/1856.43、颜色 1.0），
  已在 `profiles/overrides/Asuna_S8.json` 的 `calibration.particleOverrides` **显式逐项记录**
  并注明来源；未改通用粒子/投影公式。
- **Spine 图集 PNG 像素差异（仅 golden 旧处理遗留，不改通用公式）**：
  - 背景/粒子贴图全部逐像素一致（S6 18 个、S8 8 个文件 max=0）。
  - 差异只在 Spine 图集 PNG（S6 3 个：`SoulDress_Freesia_06.png` 25801 px / max254 /
    mean 0.20，`BJ_01` 69096 px / 0.33，`BJ_04` 117 px / 0.58；S8 6 个：`SoulDress_Asuna_08.png`
    29612 px / max5 / mean 0.009，`BJ_01` 18256 / 0.0038，`BJ_02` 3291 / 0.22，
    `BJ_03` 1410 / 0.032，`BJ_04` 82226 / 1.63，`BJ_05` 81391 / 2.18）。
  - 逐像素反推证据：golden 的 S6 图集与 S8 `BJ_01~03` 在 **alpha≥250 的像素保留原始预乘 RGB**
    （不反预乘），alpha<250 才按 `round(rgb*255/alpha)` 反预乘；alpha=0 时 golden 走
    `rgb*255/1` 钳到 255，我们保留原 RGB（A=0 不可见）。alpha<250 处仅余 271/923 个
    `.5` 舍入 tie（golden 向下，我们 round-to-even），最大 1 级。S8 `BJ_04/BJ_05` 的 golden
    与源图原始预乘像素逐字节相同（旧时间戳，完全未反预乘）。当前实现统一对全图做一次
    `round(RGB*255/A)`（A=0 保留原值）；这些差异属于 golden 旧脚本/旧文件遗留，不复制该行为。
  - S6/S8 背景没有 S9 `Background_13` 那种逐像素 alpha=0 边缘后处理；S6 背景/粒子与 golden 完全一致。
- **资源完整性**：missing_files 0；voice 17/17、voice_missing/extra 均空、BGM 各 1/1；
  S6 golden 多出一个未在 golden config 引用的 `Freesia_S6_Background_04.png`（旧遗留文件，未复制）。
  `bubble_frame.png` 是仓库跟踪的框架 UI 气泡皮肤（非游戏素材），`project` 作为 UI theme asset
  复制并写入 manifest；`validate` 新增 `uiSkin` 检查。未用 demo 作为 pointerTrail 兜底。
- **pointerTrail 来源（`project_manifest.json` 记录）**：
  - S6：`pointerTrail: null`，无需求（`files=[]`）。
  - S8：`FX_by_trail01.png` ← `scene_particle`（`14_effect/ui/batch1.ab`，pid `-2637728594444479517`）。
  - S9：`FX_glow04_01.png` ← `fx_ui_commonui_click_prefab`（`14_effect/ui/batch2.ab`，pid
    `-6859352662469671736`）；`FX_glow_05.png` ← 同 prefab（`14_effect/ui/batch1.ab`，pid
    `-6552481273527182150`）。三者 `structural.checks.pointerTrail.missing=[]`；未解析到时只
    warning、不复制 demo。
- **批量状态**：`Freesia_S6` / `Asuna_S8` / `Asuna_S9` 均为 `ok`（`work/batch-state/*.json` 的
  `stages.extract/project/validate` 全 rc=0、`--ts` 通过）；`unsupported=[]`、`warnings=[]`。
- **golden 剩余项**：S6/S8 `validate --golden --ts` PASS；S9 golden 仅保留 P1 已知的
  `SoulDress_Asuna_09.skel` / `SoulDress_Asuna_09_BJ_01.skel` 位置/缩放差异（源 prefab 与
  golden 历史版本不同），未改通用公式。

## 已知与游戏实现的差异：Spine 图集资产端两步预处理（2026-12-19）

> 完整分析见 [`docs/reports/ISSUE_Spine图集灰线_2026-12-19.md`](../../docs/reports/ISSUE_Spine图集灰线_2026-12-19.md)。

游戏源 AB 的 Spine 图集是 **Unity ETC2_RGBA8 压缩的 PMA（预乘 alpha）**，Unity 直接按 PMA 采样/混合；
壁纸运行时统一走直通 alpha 混合（`SrcAlpha / OneMinusSrcAlpha`）。为了在不改运行时混合的前提下修掉
两类灰线，`extract_spine_unit()` 在导出 Spine 图集时按固定顺序做两步离线预处理（**顺序不可交换**）：

1. **PMA 空间：ETC2 4×4 边缘净化（`decode/etc2_clean.py`，V4.4）**
   - 从原 PMA 纹理解码后、反预乘**之前**运行；`detect_pma_etc2_atlas()` 自动跳过干净图集 /
     Straight Alpha 静态层，只处理 PMA 违例（`RGB>A`）、`A=0 & RGB>0` 幽灵点、4×4 混合 alpha 边缘块、
     EAC 拖尾与低 alpha 杂色。
   - 核心保护：真 1px 深色轮廓线稿 / 高色度彩色镶边 / 薄纱水彩；输出严格 PMA（`RGB<=A`，`A=0 -> 0`）。
   - 这一步专修 `alpha` 仍非 0 的半透明边缘 ETC2 伪影：S9 肩部极淡虚线就是 `YS11` 肩部高光叠加层的
     alpha 边缘 4×4 ETC2 黑点/杂色（RGB 外扩只改 `alpha==0` 像素，修不到它）；V4.4 净化后灰线消失。
   - 依赖 `opencv-python-headless`（`distanceTransformWithLabels` / `bilateralFilter` 等）。
2. **PMA → 直通 alpha：反预乘 + 透明区 RGB alpha bleed**
   - 反预乘：`RGB' = RGB * 255 / alpha`（`alpha=0` 保留原值）。
   - 反预乘后 `alpha=0` 像素为透明黑 `(0,0,0)`；`Linear,Linear`（无 mipmap）双线性会把半透明边缘 RGB
     拉黑，叠在另一层附件上形成 S8 手部那种灰线。于是对每个 atlas region 的 `alpha == 0` 像素做
     **RGB alpha bleed**（`ATLAS_ALPHA_BLEED_RADIUS = 2px`；不改 alpha、不改任何 `alpha>0` 像素；
     按源 alpha 加权；按 region 独立处理，矩形按 Spine 运行时语义解析 `rotate: true/90` 交换宽高、
     `180/270` 不交换；多页按页面文件名匹配；确定性强）。
   - 只在 `pma_unpremultiply=True` 时执行；`pma_unpremultiply=False`（原始 PMA 输出）不执行。

**与游戏的不同 / 未来 bug 排查注意事项**：

- 壁纸的 Spine 图集既不是源 PMA 像素，也不是纯反预乘直通像素，而是**V4.4 PMA 净化 → 反预乘 →
  RGB 外扩**后的直通 alpha 图集；游戏是 ETC2_RGBA8 PMA 直接采样/混合。遇到角色边缘暗线/亮边/灰边/
  半透明接缝、颜色与游戏不一致时，**先回看本次两步预处理**，不要假设逐像素等价。
- 若未来调整 Spine 混合模式、纹理过滤（mipmap / anisotropic / 缩放）、图集重打包 / padding、
  `etc2_clean` 或 `alpha_bleed_px`，必须重新验证这两步；切回 PMA 图集 + 预乘混合时要整体移除两步
  并同步所有资产与 bundle。
- V4.4 只覆盖透明/半透明混合块的 ETC2 伪影（`dist_trans <= 4.6px`）；纯不透明内部的 4×4 色块边界
  伪影不在其范围（如后续真的出现，需要另行增加保护线稿的内部去块阶段）。当前图集仍有 0 间距紧邻
  region 未重排/padding；若出现相邻 region 串色需另做 padding/repack。
- 新导出 / `project` 产物自动生效；已有 WE 工程 / `demo` 旧图集需重新导出（或对 Spine 图集 PNG 执行
  同两步后处理）。背景、粒子贴图本来就是直通 alpha，不参与这两步。

## 游戏基线（gameFraming）来源与世界单位（2026-12-27）

> **2026-12-27 逆向复查更正**：粒子世界单位真值是 **UI form 路径 37.5 设计 px / 世界单位**，
> 不是此前推导的场景世界路径 10，也不是旧默认 30。证据与可复用脚本在 gitignored 的
> `work/_re_unitscale/`；完整推导与 schema 见
> `docs/design/PLAN_基础设定与游戏对齐_2026-12-27.md` §4。

- **来源**（只读；无本机绝对路径）：
  - `base.apk` → `assets/bin/Data/data.unity3d`（遍历 UnityFS 内全部 SerializedFile 找
    `level0`）→ GameObject `UICamera`：Camera `orthographic=true`、`orthographic_size=10.0`、
    `near=0.3`、`far=200`、`culling_mask=32`。**UI form 路径的权威来源**；解析优先级 CLI
    `--game-apk` > env `SOULTIDE_GAME_APK` / `WK_GAME_APK` > profile
    `calibration.gameBaseline.apk` > 资源根候选 `<root>/../base.apk`、`<root>/base.apk`。
  - `03_prefabs/ui.ab` → `assets/03_prefabs/ui/mainui.prefab`：根 `MainUI` Canvas
    （`m_RenderMode=1` ScreenSpaceCamera、`m_PlaneDistance=100`、`m_Camera=null` 运行时绑定 UI
    相机）；CanvasScaler 1334×750 / match height 1.0 / `m_ReferencePixelsPerUnit=100`；
    `SoulSpineCell/SpineRoot`、`Point_Root` 的 `localScale=0.1` 仅元数据（运行时被
    `Point_Root/Spine_Scale` 覆写，Local 粒子忽略父级）。
  - `01_scenes/maincity.ab` 全部 SerializedFile 的 `Main Camera`（ortho 37.5、near 0.3、far 100、
    x=-9，cullingMask 排除 UI 层）与 `Weather` WorldSpace Canvas（2780×750、scale 0.1、z=50）：
    **仅场景世界路径元数据** `scene_world_units_per_prefab_unit=0.1` /
    `scene_world_design_px_per_world_unit=10`，不用于粒子换算。
  - `gameFraming.available` 只表示 `mainui.prefab` CanvasScaler 可读（`source="game_mainui_prefab"`）；
    不可读时为 false 并回退皮肤 prefab CanvasScaler / 不可用。
- **推导与自洽**：
  - `ui_design_px_per_world_unit = reference_resolution.y / (2 × ui_camera.orthographic_size)`
    = `750 / (2 × 10)` = **37.5**；`world_units_per_prefab_unit` = `2 × 10 / 750` =
    **0.0266667**（含 camelCase 别名）。前提是 UICamera 正交且 UI form Canvas `renderMode=1`
    （ScreenSpaceCamera）。
  - `self_check` **只校验 UI form**：Canvas `renderMode=1`、`planeDistance=100`、
    `canvas_scale = 2 × orthoSize / refH` 与 `world_units_per_prefab_unit` 一致。
    `SpineRoot` / `Point_Root` / `Weather` 仅记录元数据，不参与判定。
  - **APK 不可用 / UICamera 非正交 / UI form 非 ScreenSpaceCamera**：使用文档化内置常数
    `UI_CAMERA_ORTHOGRAPHIC_SIZE_FALLBACK = 10.0`（2026-12-27 自 `base.apk` `level0` 实测）与
    参考高回退 750.0 ⇒ 37.5，provenance `builtin_fallback` 并写 warning；**绝不回退到 30**。
  - **旧默认 30 已证伪**（4255 + 12065 prefab 与 12 场景均无 1/30 画布/相机）：仅旧 `scene.json`
    缓存兼容保留 `legacy_default` 30。
- **`gameFraming` 新字段 / 语义变更**（旧字段全保留）：`canvas`、`ui_camera`、`scene_camera`、
  `world_canvas`、`spine_root`、`point_root`、`serialized_files`、`sources`（新增 `apk`）、
  `scene_world_units_per_prefab_unit`、`scene_world_design_px_per_world_unit`、`unit_scale`
  （`source` / `baseline_source` / `baseline_available` / `formula` /
  `world_units_per_prefab_unit` / `ui_camera_source` / `ui_camera_orthographic_size` /
  `scene_world_*` / `derived_design_px_per_world_unit` / `design_px_per_world_unit` /
  `legacy_design_px_per_world_unit: 30.0` / `profile_override` / `profile_override_value` /
  `local_scale_ui_px_hint: 5.0` / `self_check`）。`world_units_per_prefab_unit`（+camelCase）与
  `design_px_per_world_unit`（+camelCase）**语义变更为 UI form 值 `0.0266667` / `37.5`**。
  `BundleEnv` 遍历全部 SerializedFile（`iter_serialized_files()` / `sfs` / 合并容器表；`sf` /
  `objects` / `name` 仍指第一个以兼容）；`obj(pid)` / `iter_objects()` 用合并表 `all_objects`
  （pid 冲突第一个文件优先），`find_container_by_go_name` 改用 `obj()`。
- **粒子单位规则**（config 粒子 schema 未新增字段）：
  - `scalingMode=0`（Hierarchy）：沿用 prefab walker 的 `wsx` 不变；
  - `scalingMode=1`（Local）：`localScale = own × design_px_per_world_unit`（**37.5**）；原
    `own > 5 当作 UI px` 的特判分支已删除，`own > localScaleUiPxHint`（5.0）只发 warning；
    Benten_S4 `cahihonghuan` own `59.2988` 世界单位 ⇒ `2223.7` 设计 px；
  - `gravityUnitScale`（设计 px / Unity 世界单位）：仅在有重力（`|gravityModifier| > 1e-9` 或
    存在 `gravityModifierCurve`）时输出 `round(design_px_per_world_unit, 6)`（**37.5**），且
    **不乘**节点 own / 父级缩放；零重力不输出；
  - S6 `SubEmitter0/1` 的 `gravityModifier` 为 mode=3 TwoConstants：`SubEmitter0 ∈ [1,3]`、
    `SubEmitter1 ∈ {0,2}`；解码保留 `gravityModifierCurve{mode:3,a,b}`，标量 `gravityModifier`
    （2.0 / 1.0）仅为均值参考；运行时逐粒子出生抽取常数、终生不变（`_regress/122` 已钉住）；
  - `unitScale`（每 mesh 的 `s(z)`）管线未改；正交模式由引擎运行期用投影桥常数 `s` 取代。
  - 粒子 `model.meta` 写 `design_px_per_world_unit` 与 `scale_source`（写到 config.json 前剔除）。
- **优先级与 provenance**：显式 profile / calibration `uiCanvasInverseScale` >
  `derived_from_ui_camera`（APK + mainui = 37.5）> `builtin_fallback`（10.0 ⇒ 37.5）>
  `legacy_default`（仅旧缓存 30）。`profile_override` 显式值与推导值相差 > 1e-6 时告警
  `profile override uiCanvasInverseScale=30 overrides game-derived design_px_per_world_unit=37.5`；
  `Colcher_S2` 已删除 `uiCanvasInverseScale: 30.0`（保留 `respectColorModuleEnabled: true`），其
  11 个 Local 粒子由 30 变为 37.5。
- **来源覆盖**：CLI `--game-apk` / `--game-ui-bundle` / `--game-ui-prefab` / `--game-scene-bundle` /
  `--game-scene-camera` / `--game-world-canvas`（`extract` / `unpack` / `batch`；`unpack` / `batch`
  转传内部 `extract`）；环境变量 `SOULTIDE_GAME_*`（主）与 `WK_GAME_*`（别名）共 8 键：`APK` /
  `UI_BUNDLE` / `UI_PREFAB` / `SCENE_BUNDLE` / `SCENE_CAMERA` / `WORLD_CANVAS` /
  `SPINE_ROOT_NODE` / `POINT_ROOT_NODE`；profile `calibration.gameBaseline`（或顶层
  `gameBaseline`）同名键。`--game-apk` 可为文件路径，其余为资源根相对路径 / 名称；优先级
  CLI > env > profile > 默认。
- **缓存**：`work/asset-cache/game_framing.json`（**schema 2**），按解析后的 sources +
  `ui.ab` / `maincity.ab` 的 `size + mtime_ns` + **APK 路径与 `size + mtime_ns`** 失效；命中缓存
  时也 `record_touch` bundle 依赖；仅缓存 `available=true` 的基线。
- **告警与回退**：新解包会多一条
  `game CanvasScaler reference resolution 1334x750 differs from design canvas 1700x750`
  （`matches_design_canvas=false`）；APK 缺失 / 非正交 / 不可读时告警并回退 `builtin_fallback`
  37.5；旧 `scene.json` 缺 `gameFraming` 时 projector 仍写
  `available:false/source:"pre_extracted_scene"` 与 `unit_scale.source:"legacy_default"`（30.0
  仅向后兼容，非正确值）并告警，投影结果不变。
- **`PIPELINE_VERSION` 未 bump**（仍 `p1.4`）：旧 `work/extracted` 缓存不会自动获得新
  `gameFraming` / 推导单位 / `spineMix`，需要 `unpack --force`（或 `batch --refresh-extracted`）；
  是否 bump 见 `docs/TODO.md` §1.8 待决策（bump 会改变全部 golden 配置）。

## Spine mix（spineMix，2026-12-27）

- **解码**（`tools/asset_pipeline/decode/spine_unit.py`）：`parse_sda_mix(tt)` 读 Unity
  `SkeletonDataAsset` 的 `defaultMix`（游戏全为 0.2；provenance 保留 float32 原值
  `0.20000000298023224`）与并行的 `fromAnimation` / `toAnimation` / `duration` 数组（游戏为空，仅非空时输出
  `mixPairs`），并给出 `default_mix_valid` / `default_mix_status`（`ok` / `missing` / `negative` /
  `not_finite` / `not_a_number`；原始值无法表示为有限数时另存 `default_mix_raw`）；`describe_sda` 把
  mix 信息合并进 `unit_info` 并补 `sda.container_path`。
- **场景模型**（`tools/asset_pipeline/adapters/scene_model.py`）：`_build_spine_mix_metadata` 只取主骨架
  （`is_main`）的 SDA，写入 `scene.json` 的 `spineMix`（`available` / `defaultMix` / `defaultMixStatus` /
  `source` {`skeleton`, `nodeName`, `nodePath`, `sdaName`, `sdaBundle`, `sdaPid`, `sdaContainerPath`} /
  可选 `defaultMixRaw` / `mixPairs`）；旧 `scene.json` 或 mock 缺 `default_mix` 字段 ⇒ `spineMix` 缺失。
- **写 config**（`tools/asset_pipeline/adapters/we_projector.py` 的 `apply_spine_mix`，由
  `build_config_document` 调用）：仅当 `spineMix.available` 且 `defaultMix` 为有限 `>= 0` 时写
  `config.spine.mixIn` / `mixOut = round(defaultMix, 6)`（0.2）；`apply_spine_mix` 自身**从不写
  `trackModel`**（工程默认 `replace` 来自下方「Spine 轨道模型与触摸反馈默认」）。已有显式
  `mixIn` / `mixOut` 逐字段保留并告警（缺的字段仍可接收 SDA 值）；`spineMix` 存在但无效 / `defaultMix` 缺失时告警
  `spine defaultMix <status> (value=...); config.spine.mixIn/mixOut not written (engine falls back to legacy 0.25)`；
  `config.spine` 不是对象时告警跳过；旧缓存无 `spineMix` ⇒ 不写不告警。`project_manifest.json` 带
  `spineMix` provenance（`available` / `defaultMix` / `defaultMixStatus` / `source` / 可选
  `defaultMixRaw` / `mixPairs` / `config.written` / `config.keptExplicit` / 可选 `config.skipped`）。
- **为什么由管线写**：Spine 3.8 的 `SkeletonData` 无 `defaultMix`，`SkeletonJson` 不读 `skeleton.mix`，
  `AnimationStateData.defaultMix` 缺省 0 ⇒ 引擎无法从 `.skel` 读出 0.2，必须写进配置。旧缓存
  `scene.json` 无 `spineMix` 时 `mixIn` / `mixOut` 缺省（引擎回退 0.25），需 `unpack --force`
  （或 `batch --refresh-extracted`）重新解包后才拿到 SDA 的 0.2；设计真相见
  `docs/design/PLAN_基础设定与游戏对齐_2026-12-27.md` §5 / §9。

## Spine 轨道模型与触摸反馈默认（2026-12-27）

- **模板默认**（`profiles/base.config.template.json`，与 `projection: "orthographic"` 同一层）：
  `"spine": {"trackModel": "replace"}` 与 `subtitle.touchFeedbackMode: "game"`。**不写**
  `spine.mixIn` / `spine.mixOut`（二者来自主骨架 SDA 的 `defaultMix`，由 `apply_spine_mix` 写入）。
- **兜底**：`build_config_document` 在 `_deep_merge(template, config)` 之后用 `setdefault` 补默认
  （`cfg.setdefault("projection", "orthographic")` 的同一写法）；库调用方 / 无模板路径 / 旧缓存
  `scene.json` 重新投影也会得到 `replace + game`（与场景元数据无关）。
- **显式覆盖优先**：profile / template 的 `config.spine.trackModel` 与
  `config.subtitle.touchFeedbackMode` 不被覆盖；要退回旧轨道/旧反馈，在手动 profile 的 `config` 里写
  `"spine": {"trackModel": "overlay"}`（或 `"single"`）与
  `"subtitle": {"touchFeedbackMode": "legacy"}`。引擎对**手工维护**、未写这些键的 config 缺省仍为
  `overlay` + `legacy`（逐位不变）。
- **旧缓存说明**：旧 `work/extracted/<slug>/scene.json` 重新投影会带 `replace + game` 默认，但无
  `spineMix` 时 `mixIn` / `mixOut` 仍缺省（引擎回退 0.25）；需 `unpack --force`（或
  `batch --refresh-extracted`）刷新后才拿到 SDA 的 0.2。
- **校验器 / golden**：`validate/skeleton.py` 不校验 `spine` / `touchFeedbackMode` 的允许值；`validate/golden.py`
  把嵌套路径 `spine.trackModel`、`subtitle.touchFeedbackMode` 纳入「双方都存在才比较」的配置比对。

## 投影模型（projection，2026-12-27）

- 引擎 `config.json` 顶层 `projection: 'perspective' | 'orthographic'`，缺省 `'perspective'`
  （旧配置逐位不变）；`'orthographic'` 对齐游戏 `MainCity` 的 `Main Camera`，数学见
  `docs/design/PLAN_基础设定与游戏对齐_2026-12-27.md` §3。
- **管线生成的工程自 2026-12-27 起默认写 `"projection": "orthographic"`**（`project` / `batch`，
  含旧缓存 `scene.json`）：默认值在 `profiles/base.config.template.json`，并由
  `we_projector.build_config_document` 的 `setdefault` 兜底（与场景元数据无关）。
- **显式覆盖优先**：profile / template 的 `config.projection` 不被覆盖。要保留透视，在手动
  profile 的 `config` 里写 `"projection": "perspective"`（例如
  `profiles/overrides/<slug>.json` 的 `"config": {"projection": "perspective"}`）。
- 缩略图：`frame_geometry.py` 的设计画幅几何与投影无关（两种投影的 `maxFrameRectOf` 逐值相同），
  `frame_thumb.py` 用工程自身 `index.html` / `bundle.js` + 当前 `config.json` 渲染，只注入
  free-framing / idle 的 localStorage（不覆盖 `projection`），因此缩略图跟随工程投影。
  校验器 `validate/skeleton.py` 接受缺省 / `'perspective'` / `'orthographic'` 并拒绝其他值。

## 关键实现口径（与 PLAN §2 对齐）

- 坐标：design 画布 1700×750；`s(z) = 2|z|·tan(fov/2)/H`；引擎可选 `projection: 'orthographic'`
  （缺省 `perspective`）改用基准深度常数 `s = 2·|base.z|·tan(fov/2)/H`，并按
  `p' = cam + (p − cam)·k`（`k = |base.z|/|z|`，尺寸 ×k，resize 经 `registerLayerAnchor` 同步）
  锚点式补偿到基准平面，见 `docs/design/PLAN_基础设定与游戏对齐_2026-12-27.md`。管线生成的配置自
  2026-12-27 起默认写 `"projection": "orthographic"`（profile 显式 `config.projection` 可覆盖；
  手工配置缺省仍为 `'perspective'`；见上节「投影模型」）。S9 override 的 `calibration.designOffset`
  记录 golden 遗留的视图校准（x=`cameraX/s_base`、y=33.6086），`origin` 设为 0；没有 override 的皮肤
  按 PLAN 公式 `world = cameraX + design*s(z)`。
- 层 z：S9 用 `calibration.zLayout`（图片按含 inactive 的顺序 -1520 起步长 10；主骨架 -1000；
  BJ -1455；Layer_01 粒子 -1454.5 起 0.5 步长；Layer_02 粒子 -1390 起 1 步长）。P2 的 S6/S8 用
  `mode: draw_schedule`：images/spines/particles 按 `(order, dfs)` 排序从 `start` 起 `step` 递推，
  支持 `fixedZ` 钉死、`spineOrder` 给 entity 多层 Spine 排序、`actionParticles` 的 `append`（S6）
  或 `anchor`（S8，贴主 Spine z + offset + step）；S8 的 `includeLimitLayers:false` 跳过 limit 层。
  所有皮肤默认使用 `draw_schedule`（按 prefab 的 `order`/`dfs`，粒子按完整 `path`
  映射避免同名节点互相覆盖）；只有显式写 `mode: "legacy"` 的 profile（如 S9）才走旧布局。
  override 列表：Asuna_S9 / Asuna_S8 / Freesia_S6 / Colcher_S2（`Colcher_S2` 已删除
  `uiCanvasInverseScale: 30.0`，保留 `respectColorModuleEnabled: true`，不再用 `particleOverrides`
  手改动作粒子位置/尺寸/颜色；动作特效的挂载/缩放/渐变/形状全部走共享解码）。
  2026-12-27 逆向复查后 UI form 路径真值为 **37.5**（`base.apk` `level0/UICamera` ortho 10 +
  `mainui.prefab` 750），见「游戏基线（gameFraming）来源与世界单位」。
- Spine：`.skel` 原样拷贝（不转 JSON）；`.atlas` 行尾转 CRLF（与 golden 一致）；PMA 图集按顺序
  **V4.4 ETC2 净化 → 一次反预乘（`round(RGB*255/A)`，A=0 保留原值）→ 按 region 2px RGB alpha bleed**
  （与游戏 PMA 实现的差异见上节，未来排查务必注意）；骨架动画名用长度前缀字节检查（不依赖外部 Spine 工具），
  P2 用同一字节扫描查 `*_marry` 动画名；`flipX/flipY` 由 prefab 初始翻转/旋转导出，
  `isCharacter` 仅在 profile `emitIsCharacter` 打开时按主 Spine 写入。
- 粒子：`obj.read_typetree()` 读取并尊重模块 `enabled`；曲线 `mode/a/b/keysA/keysB`；单位 =
  `s(z)` + 有效 `localScale`（Unity `scalingMode=0/Hierarchy` 用 prefab 层级 `wsx`；
  `scalingMode=1/Local` 忽略父级/UI Canvas 缩放，取节点自身 `local_scale × design_px_per_world_unit`
  ——2026-12-27 逆向复查后 UI form 真值为 **37.5**（`base.apk` `level0/UICamera` ortho 10 +
  `mainui.prefab` 750；旧 30 已证伪，仅旧 `scene.json` 缓存 legacy 回退）；节点自身缩放
  `> localScaleUiPxHint (5.0)` 只发 warning、不改写单位，`Benten_S4` `cahihonghuan` own 59.3
  世界单位 ⇒ 2223.7 设计 px）；`nodeRotZ` 取节点本地 z 旋转、`nodeQuat` 仅在 x/y 非零时写入、
  `emitDir` = 节点本地 +Z 经**完整四元数**旋转后投影到屏幕 XY 并归一化（本地 +Z 落在景深方向时回退旧口径，
  保持 S6/S8/S9 golden 逐字节兼容；3D 倾斜节点如 Lilyiro_S5 `hudie` 不再用 Euler-Z 近似算错方向）；
  `VelocityModule.speedModifier` 不再只读 scalar：raw 为曲线（`minMaxState != 0` 或带 keys）时
  额外解码 `velocity.speedModifierCurve`（Lilyiro_S5 `hudie` 在寿命 0.4367~0.7124 段降到 0.0159，
  使蝴蝶飞到脸前后减速悬停再复飞；运行期逐帧乘到本帧速度/轨道/径向位移，旧标量字段继续按出生速度乘子）；
  粒子材质第二槽 `ParticleSystemRenderer.m_Materials[1]` 为 Trail 独立材质时，解码 `trail.textureFileName` /
  `maskFileName` / `blend` / `alphe` / `tint` / `textureUvScale` / `textureUvOffset` / `maskUvScale` /
  `maskUvOffset` / `driftX` / `driftY`，并在 meta 写入 `trail_texture` / `trail_mask_texture` 供 projector
  导出 PNG（Lilyiro_S5 `hudie`：`FX_tuowei02.png` + `FX_ZC_Mask001.png`，不再把蝴蝶主贴图误用于丝带）。
  Trail `maxPoints` 不再固定 64：按 `startLifetime × trail.lifetime × 60fps + 8` 估算并夹在
  `[64,512]`（Unity 实测 `trail.lifetime` 是粒子寿命倍率、每帧记点；hudie 0.1×12s=1.2s → 81，
  S8 trail01 0.5×10s=5s → 308）。
  Shape 关闭/缺省时运行时同样按 `nodeQuat` 投影发射本地 +Z。
  `MinMaxCurve` mode 2（TwoCurves）两条曲线共用 `scalar`（解码 `a=b=scalar`，`minScalar`
  只属常量档；运行期也只读 `a`）—— Colcher_S3 蝴蝶 `radial` 与 Freesia_S5 `yumao` 旋转不再
  被 `minScalar` 残留塌缩（2026-12-23）。
  贴图 wrap 取自材质 `Texture2D.m_TextureSettings.m_WrapU/V`（0=Repeat/1=Clamp）：`uv.wrap`
  不再只看 `_UV_t` 漂移；主/遮罩槽 wrap 不同时分别写 `textureWrap`/`maskWrap` 覆盖（旧 config
  缺省仍回退 `uv.wrap` 逐位兼容）—— Freesia_S5 `shui_ring`（repeat + `_Dffuse_ST` scale [4,-1]）
  与 `guang`（负 ST）不会被 clamp 采样到透明边缘（2026-12-23）。
  `renderMode=4` 的 mesh 原样带 positions/uv0/indices；**不再自动写 `clipToDesignFrame`**
  （2026-12-25 起：Mesh 粒子不再被无条件裁到设计画幅，避免 Asuna_S6 烟雾/流线等出现直线切边；只有
  Asuna_S9 `yun` 云层在 `profiles/overrides/Asuna_S9.json` 的 `calibration.particleOverrides` 中显式开启）；
  2026-12-26 起材质解码补上 `_mask02` 第二遮罩槽（`UVliudong` / `UVliudong_Blended02`）：输出
  `mask02FileName` / `mask02UvScale` / `mask02UvOffset` / `mask02Wrap` / `mask02DriftX/Y`，meta 带
  `mask02_texture` 供 projector 导出 PNG；profile 可为指定粒子写 `calibration.particleOverrides`
  （如 `profiles/overrides/Asuna_S6.json` 的 `particle2_2.meshExtendU=0.5`，在引擎端沿规则 UV 网格 U
  方向外推可 repeat 滚动烟雾，消除源网格 U=1 的直切边；去重后缀 `_2` 之后会再次应用 override）；
  `renderMode=1` (Stretched) 额外输出
  `velocityScale`/`lengthScale`（缺省会让粒子长度为 0 不可见；仅 Stretched 输出，保持 S6/S8/S9 golden 逐字节兼容）；
  `_UV_t` 漂移仅在 Shader `m_PropInfo.m_Props` 声明 `_UV_t` 时启用（默认开启，与 particleSchema 解耦）；
  legacy Animation 旋转曲线→`groupRotation`（`rotateSelf` 由 profile `rotateSelfParticles` 显式声明）；
  `unsupported/warnings` 写入 scene_model。
  形状 `m_Scale` → `shape.boxX/boxY`：legacy 也会对 Box(5)/ConeVolume(8) 或非 (1,1) 缩放输出
  （Colcher 光圈 Box(42,15)、内层闪点 Cone(1.5,1.5)、动作烟雾 Box(0,2)、Akaset 大型发射盒）；
  `startColor` 的 TwoColors/梯度（`minMaxState != 0`）在 legacy schema 也输出 `startColorGradient`
  （蓝↔白蝴蝶/光圈、动作粒子双色；mode=2 TwoColors 时引擎逐粒子首/末键二选一，不再做中间插值）；
  动作特效 prefab 默认全部挂到实体 `Point_Root` 变换（位置 × 实体全局缩放 + 全局平移；
  挂载 Z 旋角同步到 `nodeRotZ`/`nodeQuat`/`emitDir`；Hierarchy 粒子尺寸再乘挂载缩放均值，Local
  按 `design_px_per_world_unit`（2026-12-27 起 UI form 真值 37.5；显式覆盖可改；旧缓存 legacy 为 30））；golden 需要保留原坐标的 prefab 在 profile 的 `actionEffectMountSkip` 显式列出（S6）；
  缺 `Point_Root` 时写 warning。动作特效 prefab 根 `RectTransform` 的 scale 只在检测为
  `1/ui_per_spine` 挂载伪影（如 Freesia_S5 `FX_Freesia_S5_Background_Touch01` 根 scale
  1.775=1/`ui_per_spine`）或 profile 显式 `normalizeActionRootScale: true` 时归一化为 1。
  贴图层节点支持 Unity UI `Mask` / `RectMask2D` 裁剪（子层输出世界单位 `clipRect`，跳过
  `m_ShowMaskGraphic=0` 的遮罩图形层）与 NGUI `TweenPosition`（子层输出 `motion`/`motions`：
  `dx/dy/duration/style/delay`，循环/往返/单次）；引擎 `TextureAnimator` 注入片元裁剪并按
  `update(delta)` 推进位置—— Akaset_S5 电视屏内云层裁剪 + 120s/60s 循环滚动（2026-12-23）。
  粒子 `startRotation3D` + `nodeQuat` + `RenderAlignment=Local` 按 Unity 2022.3 BakeMesh 实测
  在节点本地系合成 `Ry(-ry)·Rx(-rx)·Rz(rot)` 后再经完整四元数投影（Freesia_S5 `yumao` 的
  `startRotationX=90°` 不再被压成零面积；未开启 nodeQuat/View 对齐仍走旧 2D 投影口径）。
  `ColorModule.enabled=false` 默认按 Unity 语义输出 `alphaSource: disabled`（不套用残留 alphaKeys；
  Lilyiro_S4 蜡烛火苗 / Freesia_S5 `lizi` 等不再周期性闪烁），引擎对该标记强制 alpha 恒定；
  依赖旧残留梯度近似的 golden profile（S6/S8/S9）显式写 `respectColorModuleEnabled: false`。
  改动解码器后对已有 `work/extracted/` 需 `--refresh-extracted`
  （或 `unpack --force`）才会重新生成 `alphaSource` / `emitDir`。
  P2 增加 `particleSchema: extended`（梯度/预乘后斜率/3D/噪声扩展字段）、按节点 `particleSchemaOverrides`、
  `particleRendererStyle`（S8 为 `alignment_only`）、`particleTrailField`、`shapeBoxFieldsAll`、
  `omitNullMaskScene`、`emitTextureScaleX`；actionEffects 粒子统一 `autoplay:false/looping:false`。
  曲线端点模式字段 `pre`/`post` 存 Unity serialized 原值（2026-12-22 Unity 2022.3.62f2 探针实测：
  `0=PingPong / 1=Loop / 2=Clamp(缺省) / 3=Default(同 Loop)`；不存在 Linear 端点外推；旧注释的
  `1=Linear/2=Cycle/3=CycleWithOffset/4=Oscillate` 映射是错的）。运行期缺失 `pre`/`post` 时按 Clamp
  保持端点（旧 config 兼容）；`post=1` 的关键帧段外循环（如 S6 `hudie01` 的 `frameOverTime`、
  Lilyiro_S5 `hudie` 的 `RotationModule.x`）。改动解码器后对已有 `work/extracted/` 需 `--refresh-extracted`
  （或 `unpack --force`）才会重新生成 `alphaSource` / `emitDir` / 曲线元数据。
- 事件：`CfgSoulSpineActionControlTable → CfgSoulSpineActionTable → CfgCVTable → CfgSoundTable` +
  I18N；custom 事件不入 Lua 推断，来自 `profiles/overrides/<slug>.json` 的 `customEvents` 或
  `customEventsFrom`（S9 引用仓库已跟踪的 `demo/S9_盛夏游乐场/assets/events.jsonc`，避免新增游戏
  文本入库；S6/S8 引用 ignored `work/golden-events/*.jsonc`）。P2 支持 `MarryAction` 事件、
  `subtitle.eventFamilies` 的 `matchSuffix: _marry` 动作族（`phase` 分配）、`phaseAnimations`
  （`chat`→`chat2_marry`）、`events.voiceMode: basename`、`eventOverridesFrom`（只覆盖
  label/displayName/note 人工值，不改语义）。
- pointerTrail：`decode/pointer_textures.py` 只从源资源解析（现有 scene particle 贴图 →
  `FX_UI_CommonUI_Click.prefab` 材质贴图 → `14_effect/ui` / battle 贴图名扫描）；解析失败只写
  warning，绝不从 demo 复制。`project_manifest.json` 记录每个 pointerTrail 文件的 source/bundle/pid。
- 框架 UI skin（`subtitle.skin.image` / `bubble_frame.png`）：仅在 `project` 中从本地
  `public/assets` 复制（框架主题资产，非游戏素材、非 pointerTrail）；`public/assets` 缺失时回退
  跟踪的 `demo/S9_盛夏游乐场/assets/bubble_frame.png`（pointerTrail 仍不从 demo 回退）；
  `validate` 的 `uiSkin` 检查文件存在且 `subtitle.skin.image` 未缺失。
- 取景/风格人工值（S9/S6/S8 的 canvas/subtitle/touch/pointerTrail/bgm 音量等）放
  `profiles/overrides/<slug>.json`，自动生成不覆盖；无手动 profile 的候选默认写到独立
  `work/generated-profiles/overrides/<slug>.json`（自适应按宽 `fitAspect:"width"`、省略
  `fitAdaptive`/`frameRect`、不发明 FOV，带 provenance）；`minAspect/maxAspect` 不再生成。
- 只读源：除 `restore --apply` 外不写资源目录；不拷贝 `soultide-live2d-spine-tools` 实现。

## 验证命令

```bash
python -m unittest discover -s tools/asset_pipeline/tests -t . -v   # 离线单测（合成 fixture）
python tools/asset_pipeline/tests/smoke_real_sources.py --root "<Android>"  # P0 真实只读 smoke
npm run typecheck                                                   # TS 类型检查
```

本次已验证（2026-12-19）：
- 离线单测 **73 passed**；`npm run typecheck` 通过；`_regress/119_回归_颜色模块门控` 覆盖 ColorModule.alphaSource 门控与 TwoColors mode=2 二选一。
- 相关 `_regress`：`91_回归_事件文件`（53 PASS）、`89_回归_事件开关`（18 PASS）、
  `69_回归_事件族注册表`（62 PASS）、`76_回归_动作族`（81 PASS）、`83_回归_事件键与归一`
  （38 PASS）、`88_回归_事件校验`（31 PASS）均 0 FAIL。
- S6/S8：`validate --golden --ts` PASS；S9 结构/TS 通过，golden 仅保留 P1 已知 Spine 差异。
- `batch`：S6/S8/S9 均 `ok`（失败隔离与 state 已落盘）。

2026-12-27 补充验证（游戏基线 / Spine mix / 默认 replace+game / 跨 SerializedFile 查找 / UI 相机单位）：
- 离线单测 **307 项 OK**（含 `test_game_framing.py` 20 项、`test_spine_mix.py` 18 项、
  `test_spine_defaults.py` 6 项）；子模块 `spine_particle_decoder` 的 Python 单测 **11 项 OK**。
- 相关 TS 回归：`_regress/122`（24 项，含 S6 重力 TwoConstants）、`_regress/144`（163 项）、
  `_regress/145`（62 项）、`_regress/146`（46 项）、`_regress/147`（41 项）、`_regress/148`（64 项）
  均 0 FAIL。

## 许可与素材红线

- 游戏贴图 / 骨架 / 语音 / 文本不得入库；`public/assets/*` 与 `demo/S9_盛夏游乐场` 现有跟踪
  样本不扩大。生成物只写 `work/`、`build/`（gitignore）。
- `profiles/overrides/Asuna_S9.json` 只存框架配置/校准值，不含台词；custom 事件通过引用 demo
  已有跟踪文件保留，不新增游戏文本。`Freesia_S6.json` / `Asuna_S8.json` 同样只含配置/校准值；
  其 custom 事件与人工 label 引用 ignored `work/golden-events/<slug>.jsonc`（由本地
  `sync_golden_events.py` 从部署 golden 复制，不提交）。
- 本目录代码为独立实现，仅参考方案 §1.3 所列算法思路；未拷贝 `soultide-live2d-spine-tools`
  或旧 `_work_tmp` 源码。仓库整体保持 GPL-3.0。
