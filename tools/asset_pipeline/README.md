# asset_pipeline（P0：只读数据源 + catalog + 索引骨架）

把「游戏原始资源（`灵魂潮汐-resource/Android`）→ 批量解包/解码 → Wallpaper Engine
Web 壁纸工程（`config.json` + `events.jsonc` + assets）」整理成可重复、可增量、可验收的
工程化管线。方案真相见
[`docx/PLAN_批量解包到WE壁纸工程化方案_2026-12-17.md`](../../docx/PLAN_批量解包到WE壁纸工程化方案_2026-12-17.md)。

当前进度：**P0 已完成可运行骨架 + 真实只读 smoke 验证**（2026-12-18）。
- 已实现：`doctor` / `restore`（默认 dry-run，`--apply` 才写且强制校验 MD5、不覆盖）/ `index`（sqlite）/
  `catalog`（LuaJIT + CSV 数据源、角色/皮肤/controlId/prefab 依赖目录）/ `plan`（最小计划）。
- 占位（P1/P2）：`extract` / `project` / `validate` / `batch` 返回退出码 2 并提示待实现。
- 未导出任何成品素材；150 个缺失 AB **未**补齐（留给人工确认，见「阻断项」）。

## 分层与文件

按 PLAN §3.1 布局；P0 落地部分如下：

```text
tools/asset_pipeline/
  cli.py                       # 子命令解析 / 最小实现 / 占位 / --help（不依赖硬编码路径）
  errors.py                    # PipelineError / DependencyError / SourceError
  requirements.txt             # UnityPy + lupa
  sources/
    resource_root.py           # version.json 清单 / 磁盘差集 / MD5 / APK 只读核对与安全补齐
    lua_source.py              # LuaJIT 字节码 TextAsset → lupa.luajit21 + I18N 桩 + route 分片
    csv_source.py              # 11_tables_base.ab 的 150 张 CSV（也支持解出目录）
    asset_map.py               # assetMap.clv TSV 流式读取 + DressSpine 预编译 prefab 反查
    catalog.py                 # 角色/皮肤/SoulRes/controlId/slug/prefab 依赖目录
  decode/
    ab_reader.py               # iqigam 6 字节前缀 + UnityFS 校验 + 懒加载 TextAsset 索引
    asset_index.py             # work/asset-cache/index.sqlite（bundles + assets + meta）
  adapters/                    # P1/P2 规划占位：scene_model / we_projector / events_builder ...
  validate/                    # P1/P2 规划占位：golden / skeleton
  profiles/                    # P1 规划占位：base.config.template.json + overrides/<skin>.json
  tests/
    test_sources.py            # 33 个离线 unittest（合成 fixture，不碰真实资源）
    smoke_real_sources.py      # 真实资源只读 smoke（41 项检查）
```

输出目录约定（均已 gitignore）：`work/asset-cache/`（`index.sqlite`、`catalog.json`）、
`work/plans/`、`work/raw/`、`build/wallpapers/`。

## 环境与依赖

- Python 3.12（本机已验证 `C:\Python312\python.exe`；如使用 `D:/py-uv` 等环境，直接选那个
  Python 解释器即可，脚本**不硬编码任何本机绝对路径**）。
  2026-12-18 探测当前系统 Python：`UnityPy 1.25.3`、`lupa 2.8 (luajit21)`、`Pillow 12.3.0`
  已安装；`soundfile` 未安装（P0 不使用，无需安装）。
- P0 必需依赖（当前环境已安装）：
  - `UnityPy 1.25.3` — 读取 `iqigam` 前缀的 UnityFS 包中 TextAsset 等对象。
  - `lupa 2.8`（含 `lupa.luajit21.LuaRuntime`）— 直接执行游戏 LuaJIT 2.1 字节码。
  - `Pillow 12.3.0` — UnityPy 附带；图片解码留待 P1 使用。
- 缺失时安装：
  ```bash
  python -m pip install -r tools/asset_pipeline/requirements.txt
  ```
- `--help`、`doctor` 与纯离线单测对缺失依赖做了降级处理（会把依赖标记为 `MISSING` 并给出
  安装提示，不会抛 traceback）；需要数据源的命令会输出 `[dependency] ...` / `[error] ...` 并返回 1。
- P1 音频转 OGG 预计还需要 ffmpeg（经参数/环境变量传入，不写死在脚本里）。

## 常用命令（在仓库根运行）

所有涉及游戏资源的命令接受 `--root` / `--apk` / `--out`，或环境变量
`SOULTIDE_RESOURCE_ROOT` / `SOULTIDE_APK`。`--out` 缺省时写到仓库相对目录 `work/...`。

```bash
# 状态检查（依赖 / 资源清单 / 缺失统计 / 关键文件）
python tools/asset_pipeline/cli.py doctor --root "<Android>"

# 补齐缺失 AB：默认 dry-run，只读 APK 中央目录核对，不写盘
python tools/asset_pipeline/cli.py restore --root "<Android>" --apk "<base.apk>"
# 仅在人工确认后，才显式 --apply（只补缺、校验 MD5、不覆盖已有文件）：
# python tools/asset_pipeline/cli.py restore --root "<Android>" --apk "<base.apk>" --apply --verify-md5

# 建索引：sqlite（manifest bundles + assetMap assets）+ 同目录 catalog.json
python tools/asset_pipeline/cli.py index --root "<Android>" \
  --out work/asset-cache/index.sqlite

# 只重建 catalog（解析 LuaJIT 表 + assetMap），可顺手查询皮肤
python tools/asset_pipeline/cli.py catalog --root "<Android>" \
  --out work/asset-cache/catalog.json --query "星见亚砂/盛夏游乐场"

# 从 catalog 生成计划（P1 解码前的元数据/依赖清单）
python tools/asset_pipeline/cli.py plan --skin "星见亚砂/盛夏游乐场" \
  --catalog work/asset-cache/catalog.json --out work/plans/Asuna_S9.json

# 占位命令（P0 返回 2）
python tools/asset_pipeline/cli.py extract --plan work/plans/Asuna_S9.json --out work/raw/Asuna_S9.json
python tools/asset_pipeline/cli.py project --raw work/raw/Asuna_S9.json --out build/wallpapers/Asuna_S9
python tools/asset_pipeline/cli.py validate --project build/wallpapers/Asuna_S9 --golden "demo/S9_盛夏游乐场/assets"
python tools/asset_pipeline/cli.py batch --catalog work/asset-cache/catalog.json --workers 2 --continue-on-error --out build/wallpapers
```

`index` 另有 `--skip-catalog`、`--catalog-out`、`--fail-on-missing`（P0 验收「索引缺包 0」
可在补齐后用于 CI 门禁）；`restore` 有 `--apk-prefix`（默认自动探测 `assets/Android/`）、
`--limit`（调试）；`catalog` 有 `--no-asset-map`。

## 数据源要点（已实测）

- **只读源**：除 `restore --apply` 外，管线绝不写 `灵魂潮汐-resource`。本仓库工作副本里的
  `work/`、`build/`、`__pycache__/` 都已加入 `.gitignore`；游戏素材/文本/音频不入库。
- **清单 / APK 差集**：`version.json` 的 `AssetBundleList` 是 799 条（`0.49.11` / `5407`）；
  当前磁盘 649 个存在、150 个缺失（`missing_bytes ≈ 1125.8 MiB`），缺失全部集中在资源版本
  `5225`（`LastWriteTimeSecond - 800000000000000000`）。APK 内路径 =
  `assets/Android/` + `RelativePath`；`restore` 的 dry-run 只读 zip 中央目录并核对
  `Length`；`--apply` 会强制流式校验 MD5（显式 `--verify-md5` 可用于 dry-run 预检）。
- **AB 读取**：`load_ab` 自动剥 6 字节 `iqigam` 前缀，并校验剩余内容以 `UnityFS` 开头；
  `AbTextAssetIndex` 只用 `peek_name` 建名字索引，按需读取单个 TextAsset 字节，避免
  `luajit` 包 3676 个脚本整包解成内存。
- **LuaJIT**：`lupa.luajit21` 直接执行字节码；`getI18NValue` 桩返回带实参的标记串
  `\x01i18n:<id>\x01`（不是空串），再通过 `CfgI18NTable_Route.lua` 的 `[lo, hi, shard]`
  区间按需加载 `CfgI18NTable_<shard>.lua`，支持 `RefId` 跳转与 `{$br}` → 换行。字节串
  编解码统一 `str.encode('utf-8', 'surrogateescape')`，禁止 `replace`。
- **分片表**：`CfgCVTable` / `CfgSoundTable` / `CfgSoulActionTable` / `CfgI18NTable` 都通过
  `*_Route.lua` 定位分片；`LuaTableRepository.lookup_many` 按 shard 批量取值，只转换命中的行。
- **CSV 回退**：`11_tables_base.ab` 内 150 张 CSV（Soul/Dress/SoulRes/CV/Sound/SoulAction…）
  已可作为 CV/Sound 等回退源；smoke 已逐字段核对 CSV 与 Lua 一致（如 CV `36010259`、
  Sound `106002`）。CSV 的 `Name` 等字段是语言 ID（如 `180112409`），本地化文本要走 I18N。
- **Catalog**：`slug` 优先从 `Dress.DressUnlockShow`（`/ART_Prefabs/Element/DressSpine/<slug>/`）
  或 `SoulRes.BgPrefabs`（`MainCity_Dress_BG/<slug>_Background`）提取，再从 `assetMap.clv`
  匹配 `DressSpine` / `MainCity_Dress_BG` prefab 行，汇总 prefab bundles 与 `DepAbList`
  依赖，并对照磁盘存在集合标出 `missing_bundles`。`assetMap` 的依赖列表可能陈旧，只作
  线索（真实解码在 P1 重新验证）。

## 验证

```bash
# 离线单测（33 项，合成 fixture，不读真实资源）
python -m unittest discover -s tools/asset_pipeline/tests -t . -v

# 真实只读 smoke（41 项检查；不会写任何文件）
python tools/asset_pipeline/tests/smoke_real_sources.py --root "<Android>"
# 或：SOULTIDE_RESOURCE_ROOT="<Android>" python tools/asset_pipeline/tests/smoke_real_sources.py
```

本次已验证（2026-12-18，源 `0.49.11` / `5407`）：
- 离线单测 `33 passed`；smoke `41 passed, 0 failed`。
- 清单 799 / 存在 649 / 缺失 150（按版本 `{'5225': 150}`）；抽检磁盘文件 MD5 一致；
  APK 中央目录内 150 个缺失包全部存在且大小一致（`assets/Android/`）。
- CSV 150 张表、表头/样本行校验通过；CSV 与 Lua 的 CV/Sound 字段一致。
- LuaJIT 3676 个脚本；S9 `33000690` → `Asuna_S9` → controlId `604` → actions
  `64001..64010`；`64001` → `greet` / CV `36010259` → Sound `106002` →
  `CV/Asuna/Asuna_Sunny_Morning_Greet_02.ogg`，文本 `180908414` 解析为
  非空台词，且与仓库内 `demo/S9_盛夏游乐场/assets/events.jsonc` 中 `actionId 64001`
  的 `text` 一致（smoke 运行时读取对比，不在脚本中内嵌游戏文本）。
- Catalog：116 灵魂 / 498 皮肤（spine 250、live2d 248）/ 112 control / 1205 动作 /
  1910 prefab 条目；S9/S8/S6 映射分别 control `604/603/601`，prefab 依赖分别落在
  `23_spine/dressspine/_batch7.ab` / `_batch3.ab` / `_batch1.ab`。
- 当前样本里有 6 个缺失依赖包（如 S8 的 `_batch2/_batch3`），是 150 个缺失 AB 的子集，
  catalog 已在对应皮肤 `missing_bundles` 中显式标出。

## 阻断项与待人工确认

1. **150 个缺失 AB 未补齐**：按约束我没有运行 `restore --apply`。请人工确认后执行：
   ```bash
   python tools/asset_pipeline/cli.py restore --root "<Android>" --apk "<base.apk>" --apply --verify-md5
   ```
   补齐后重跑 `index --fail-on-missing` 与 smoke，预期缺包归零；S8 等原本缺依赖的皮肤
   的 `missing_bundles` 应清空。
2. P0 之外尚无解码/投影/校验实现（`extract/project/validate/batch` 占位），因此尚未生成
   任何壁纸工程或素材，也未操作 Wallpaper Engine / 部署。
3. `assetMap.clv` 的 `DepAbList` 仅作依赖线索；P1 需在 AB 解码时实测对象依赖确认。

## P1 建议（最小闭环优先，先 S9）

1. `decode/ab_reader.py` 补 LRU（8–16 个 env，避免 `art_prefabs.ab` 68 万对象常驻致 17GB
   峰值）；`decode/asset_index.py` 增加 AB 对象索引表。
2. 按 §1.3 的允许范围**独立实现**（不要整段拷贝工具仓库实现；该仓库无独立 LICENSE）：
   `prefab_walk.py`（RectTransform/组件/排序/九宫格/mask）、`spine_unit.py`（skel/atlas/贴图；
   仅对 Spine atlas 副本做一次反预乘；不要把 skel 转 JSON）、`material.py`、
   `particle.py`（`obj.read_typetree()` + 模块 `enabled` 判断；记录 unsupported/warnings）、
   `audio.py`（AudioClip.samples → wav → ogg）。
3. `adapters/scene_model.py` + `we_projector.py`：设计画布坐标/z 全序/fov/fitAspect 按工程
   反推（S9 用 width/59.255924）；热区一律输出 `touch.zones[].design{x,y,w,h}`；人工校准
   值与节日 `custom:*` 放 `profiles/overrides/<skin>.json`，自动生成不覆盖。
4. `adapters/events_builder.py`：复用已验证链路
   `CfgSoulSpineActionControlTable → CfgSoulSpineActionTable → CfgCVTable → CfgSoundTable` +
   I18N（smoke 已打通 S9 的 10 条内置事件字段），生成 `events.jsonc` 并用
   `scripts/validateEvents.ts --strict`、`scripts/voiceManifest.ts` 与骨架动画存在性校验。
5. `validate/golden.py`：对比 `demo/S9_盛夏游乐场`、`public/assets/config.json` 与已部署 S9；
   通过后再做 S8/S6（多层 Spine、`_marry` 动作族/`phaseAnimations`、`fitAspect:height`、
   `spinDegPerSec/groupRotation`、S6 旧绕过已撤）和 P3 批量（失败隔离、`--resume`、manifest）。

## 许可与素材红线

- 游戏贴图 / 骨架 / 语音 / 文本不得入库；`public/assets/*` 与 `demo/S9_盛夏游乐场` 现有跟踪
  样本不扩大。生成物只写 `work/`、`build/`（gitignore）。
- 本目录代码为独立实现，仅参考方案 §1.3 所列算法思路；未拷贝 `soultide-live2d-spine-tools`
  或旧 `_work_tmp` 源码。仓库整体保持 GPL-3.0。
