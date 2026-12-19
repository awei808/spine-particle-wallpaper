# Spine 图集接壤处灰线：原因分析与修复

> 日期：2026-12-19
> 状态：已定位并修复（Spine 图集两步资产预处理：PMA ETC2 净化 → 反预乘 → RGB 外扩）

## 现象

1. S8「星语心恋」人物手指 / 手掌接壤处出现细灰线（叠层附件边缘变暗）。
2. S9「盛夏游乐场」人物肩膀处也出现极淡的灰线 / 点状虚线。
3. WE 中观察到；用本地预览页在 Chrome headless 中同样可复现，因此不是 WE CEF 独有。

## 问题一：反预乘后的透明黑导致直通 alpha 双线性拉暗（S8 手部）

### 根因

1. **游戏源资源**：源 AB 中的 Spine 图集是 **ETC2_RGBA8 压缩的 PMA（预乘 alpha）**，Unity 原游戏按
   PMA 采样 + PMA 混合。
2. **壁纸管线转换**：`tools/asset_pipeline/decode/spine_unit.py` 为了让运行时统一走
   `SrcAlpha / OneMinusSrcAlpha` 直通混合，对 Spine 图集做了一次反预乘：
   `RGB' = RGB * 255 / alpha`；`alpha == 0` 的像素保留源值 `(0, 0, 0)`。
3. **运行时过滤**：Spine 图集头部是 `filter: Linear,Linear`（无 mipmap），
   `SkeletonMeshMaterial` 直接采样 `texture2D(map, vUv) * vColor` 并用直通 alpha 混合。
   - 如果半透明边缘像素（直通肤色 RGB）与相邻透明黑像素 `(0,0,0,0)` 做双线性插值，GPU 会得到
     `RGB ≈ 0.5 * 肤色`、`alpha ≈ 0.5 * a`——颜色被同时拉向黑色，叠在另一层皮肤附件上形成灰线。
   - 验证：只对 S8 主图集 `alpha == 0` 像素做 RGB 外扩后，手指 / 手掌接壤灰线消失；
     背景层此前修的是 `RepeatWrapping → ClampToEdgeWrapping`，不是同一原因。
4. 但 **RGB alpha bleed 只改 `alpha == 0` 像素，修不了 `alpha > 0` 的半透明边缘像素**。

### 修复 A：反预乘后按 region 做 RGB alpha bleed

- 在反预乘之后，对每个 atlas region 的 `alpha == 0` 像素用邻近可见像素 RGB 做外扩，保持全部 alpha
  与所有 `alpha > 0` 像素逐字节不变。
- 外扩半径 `ATLAS_ALPHA_BLEED_RADIUS = 2px`（Linear 过滤只有 2×2 texel 足迹，无 mipmap）。
- 每个 region 独立处理，矩形按 Spine 运行时语义解析（`rotate: true/90` 交换宽高；
  `180/270` 不交换），避免跨区域串色；多页图集按页面文件名匹配纹理。
- 传播权重使用源像素 alpha（`alpha=1` 反预乘后可能量化为黑色的低 alpha 像素不会主导外扩）。
- 算法确定（固定扫描 / 邻域顺序），同一输入重复生成的 PNG 一致。
- 只在 `pma_unpremultiply=True`（输出直通 alpha）时启用。

## 问题二：S9 肩部残留极淡灰线 = YS11 半透明边缘的 ETC2 4×4 伪影

第一轮 RGB 外扩部署后，S9 肩部仍有一条极淡点状灰线。二次定位过程如下：

1. **先排除整块贴图**：对 S9 主图集逐个 region 做 alpha 清零消融截图：
   - 隐藏 `YS73`（肩部底色皮肤）后，肩部高光椭圆仍在、虚线仍沿椭圆边界存在；
   - 隐藏 `YS11`（肩部高光叠加层，`rotate: true` 的细长椭圆）后，椭圆与虚线同时消失。
   ⇒ 虚线不在 `YS73` 内部高光/阴影边界，而在 **`YS11` 的 alpha 轮廓边缘**。
2. **源纹理分析**：源 AB 中 `SoulDress_Asuna_09` 的 `Texture2D` 为
   `m_TextureFormat = 47 (ETC2_RGBA8)`、`m_MipCount = 1`、Bilinear。ETC2 把 RGB 与 EAC Alpha
   分开 4×4 有损压缩，在 `YS11` 轮廓边缘留下大量 **`alpha > 0` 但 RGB 为黑/杂色** 的半透明像素
   （例如 `(0,0,0,3)`、`(0,0,0,22)`、`(0,0,0,85)`、`(55,55,55,37)` 等）；它们叠在 `YS73` 上就把轮廓
   变成一条极淡的点状灰线。
3. **为什么 RGB 外扩无效**：这些像素 `alpha` 是 3~85（>0），属于“可见像素”，按设计不能被 RGB 外扩
   改写；需在 PMA 空间按 ETC2 算法重建。
4. **验证**：把 Live2DViewerEX 工具链的 V4.4 ETC2 净化（`spine_etc2_clean_v3.py`）移植为
   `tools/asset_pipeline/decode/etc2_clean.py`，在 S9 原始 PMA 纹理解码后、反预乘前运行，再做
   反预乘 + RGB 外扩；重渲染后肩部 `YS11` 轮廓虚线消失（`rim_repaired_px=70535`、
   `semi_repaired_px=69046`、`dark_speckles_crushed_px=15698`）。
5. **范围说明**：V4.4 只覆盖透明/半透明混合块的 ETC2 伪影（`dist_trans <= 4.6px`）；纯不透明内部
   4×4 色块边界伪影不在其范围。本次没有额外增加“不透明内部 4×4 去块”阶段（测试发现全局中值/双边
   去块会改动大量正常细节，风险大，且本次可见灰线实际由 `YS11` 边缘 ETC2 造成，V4.4 已足够）。

### 修复 B：PMA 空间先做 V4.4 ETC2 边缘净化

- 新模块：`tools/asset_pipeline/decode/etc2_clean.py`（从本地
  `soultide-live2d-spine-tools/scripts/spine_etc2_clean_v3.py` 移植 V4.4，去掉硬编码本机路径与 CLI，
  保留 `detect_pma_etc2_atlas` / `clean_etc2_spine_pma_v3` 核心算法）。
- 依赖：`opencv-python-headless`（已加入 `tools/asset_pipeline/requirements.txt`）。
- 流程（`extract_spine_unit`，**顺序不可交换**）：
  1. 读取源 AB 解码出的原始 **PMA** 图集；
  2. `detect_pma_etc2_atlas()` 自动检测：干净图集 / Straight Alpha 图集直接跳过；
  3. `clean_etc2_spine_pma_v3()` 在 PMA 空间清理：
     - `A=0 & RGB>0` 幽灵点、`RGB > A` 违例、≤24px 悬浮碎噪、EAC 拖尾；
     - 核心墨线验证的真 1px 深色轮廓线稿 / 1px 高色度彩色镶边保护；
     - 4×4 混合 alpha 边缘块双向精修（`dist_trans <= 4.6px`）+ 双通道半透明重建
       （防黑洞 / 水彩保护）；输出严格 PMA（`RGB<=A`，`A=0 -> 0`）；
  4. 再做 PMA → 直通 alpha 反预乘；
  5. 再做 2px 区域级 RGB alpha bleed（修复 A）；
  6. 导出 PNG。
- 这一步对 S6/S8/S9 的 Spine 图集统一生效；背景 / 粒子贴图不在范围内。

## 与游戏实现的差异（重要，未来排查必读）

原游戏是 **ETC2_RGBA8 PMA 图集 + 运行时 PMA 采样/混合**；壁纸是 **资产导出时离线做
V4.4 PMA ETC2 净化 → 反预乘 → RGB 外扩，再按直通 alpha 混合**。这不是源素材的原始像素状态，
是刻意的资产预处理差异。

遇到以下问题时先回看本次两步预处理，不要默认壁纸与 Unity 原游戏在透明像素 / 边缘采样上逐像素等价：

- 角色边缘出现暗线、亮边、灰边、半透明接缝，或颜色与游戏对比不一致；
- 调整 Spine 混合模式、纹理过滤（Linear / mipmap / anisotropic）、缩放 / dpr、atlas 重新打包 / padding；
- 修改 `etc2_clean` 参数（`clean_etc2`、保护 mask）、`alpha_bleed_px`、反预乘逻辑或图集导出格式；
- 若未来切回 PMA 图集 + 预乘混合，需整体移除/替换 ETC2 净化 + RGB 外扩流程，并同步所有资产与 bundle；
- ETC2 净化依赖 OpenCV；缺失 `cv2` 时 `extract_spine_unit` 会报 `DependencyError`（不会静默跳过）。

已知限制：

- V4.4 只清理透明 / 半透明混合边缘块（`dist_trans <= 4.6px`），不处理纯不透明内部 4×4 色块边界；
- 当前图集存在 0 间距紧邻 region，RGB 外扩只处理 region 内部透明像素，不重排 / 不补 padding；
  若出现相邻 region 串色，需要单独做图集 padding / repack；
- 上述限制都不属于本次已修复的 S8 手部 / S9 肩部灰线根因。

## 代码位置

- `tools/asset_pipeline/decode/etc2_clean.py`
  - `detect_pma_etc2_atlas()`：PMA/ETC2 污染检测与自动分流
  - `clean_etc2_spine_pma_v3()`：V4.4 双通道防黑洞 + 4×4 边缘去噪
- `tools/asset_pipeline/decode/spine_unit.py`
  - `parse_atlas_pages()`：解析 Page / region 矩形（Spine 3.8 atlas 语义）
  - `bleed_rgb_into_transparent()`：按 region 做确定性 RGB 外扩
  - `extract_spine_unit(..., etc2_clean=True, alpha_bleed_px=2)`：
    **PMA ETC2 净化 → 反预乘 → RGB 外扩**
- 单测：`tools/asset_pipeline/tests/test_p1_decode.py`
  - `SpineAtlasAlphaBleedTest`（4 项）
  - `Etc2CleanTest`（2 项，OpenCV 缺失时跳过）
- 背景层旧修复：`src/animator/TextureAnimator.ts`（`ClampToEdgeWrapping`，与本次无关）

## 升级已有工程

- 新生成 / `project` 流水线皮肤：自动执行 ETC2 净化 + 反预乘 + RGB 外扩，无需额外步骤。
- 已有 WE 工程 / `demo` / 本地预览：用新管线重新导出 Spine 图集（含 ETC2 净化），或对现有 Spine
  图集执行同两步后处理（bundle / config / atlas 不需要变）。
- 背景层、粒子贴图不受影响（它们本来就是直通 alpha）。
- 本次修复时已用 `extract_spine_unit` 从源 AB 重新导出 S9/S8/S6 全部 Spine 图集，并同步更新：
  仓库 `demo/S9_盛夏游乐场` 跟踪图集、本地 `public/assets` / `dist/assets` / `_preview_servers`、
  Steam `wallpaper_engine/projects/myprojects` 下所有含 `SoulDress*.png` 的工程、以及
  `asset-pipeline-p1` worktree 的 `build/wallpapers` 产物。

## 验证

- `python -m unittest discover -s tools/asset_pipeline/tests -t . -v`：63 项通过（新增 4 项 RGB 外扩 +
  2 项 ETC2 净化）。
- 本地预览 Chrome headless 截图：
  - S9：肩部 `YS11` 轮廓点状灰线消失；
  - S8：手部手指/手掌接缝灰线消失；
  - S6：整体预览正常，无明显新伪影。
- 源图集处理统计：S9 主图集 `rim_repaired_px=70535` / `semi_repaired_px=69046`；
  S8 主图集检测为无需 ETC2 清理（仅反预乘+外扩），`BJ_02/03/04/05` 清理；
  S6 主图集 `rim_repaired_px=77741` / `semi_repaired_px=83305`。
