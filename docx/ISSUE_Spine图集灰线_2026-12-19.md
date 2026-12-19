# Spine 图集接壤处灰线：原因分析与修复

> 日期：2026-12-19
> 状态：已定位并修复（资产管线 `spine_unit.py` 增加直通 alpha RGB 外扩）

## 现象

S8「星语心恋」人物手指 / 手掌接壤处出现细灰线，S9「盛夏游乐场」人物肩膀也有类似灰线。
灰线只出现在**角色自身多个 Spine 附件边缘相互重叠**的地方；叠在深色 / 紫色背景上时几乎看不出来。
WE 中观察到；用本地 S8 预览页在 Chrome headless 中同样可复现，因此不是 WE CEF 独有。

## 根因

1. **游戏源资源**：源 AB 中的 Spine 图集是 **PMA（预乘 alpha）**，Unity 原游戏按 PMA 采样 + PMA 混合。
2. **壁纸管线转换**：`tools/asset_pipeline/decode/spine_unit.py` 为了让运行时统一走
   `SrcAlpha / OneMinusSrcAlpha` 直通混合，对 Spine 图集做了一次反预乘：
   `RGB' = RGB * 255 / alpha`；`alpha == 0` 的像素保留源值 `(0, 0, 0)`。
3. **运行时过滤**：Spine 图集头部是 `filter: Linear,Linear`（无 mipmap），
   `SkeletonMeshMaterial` 直接采样 `texture2D(map, vUv) * vColor` 并用直通 alpha 混合。
   当半透明轮廓像素（直通肤色 RGB）与相邻的透明黑像素 `(0,0,0,0)` 做双线性插值时，
   GPU 会得到 `RGB ≈ 0.5 * 肤色`、`alpha ≈ 0.5 * a`——**颜色被同时拉向黑色**。
   该边缘叠在另一层皮肤附件上时，就显示为一条偏暗的灰线。
4. 验证：只对 S8 主图集的透明像素做 RGB 外扩（不改代码 / bundle / 配置）后重新截图，
   手指 / 手掌接壤处灰线消失；背景层此前修的是 `RepeatWrapping → ClampToEdgeWrapping`，
   不是同一个原因（Spine 图集本身已是 `repeat: none`）。

## 修复（方案 A）与游戏实现的差异（重要）

我们在**资产导出阶段**修正直通 alpha 的边缘过滤，而不是恢复游戏原始的 PMA 混合：

- 在反预乘之后，对每个 atlas region 的 `alpha == 0` 像素做 **RGB alpha bleed / 颜色外扩**：
  用邻近可见像素的颜色填充透明像素 RGB，保持全部 alpha 与所有 `alpha > 0` 像素逐字节不变。
- 外扩半径 `ATLAS_ALPHA_BLEED_RADIUS = 2px`（Linear 过滤只有 2×2 texel 足迹，无 mipmap）。
- 每个 region 独立处理，矩形按 Spine 运行时语义解析（`rotate: true/90` 交换宽高；
  `180/270` 不交换），避免跨区域串色；对多页图集按页面文件名匹配纹理。
- 传播权重使用源像素 alpha（`alpha=1` 反预乘后可能量化为黑色的低 alpha 像素不会主导外扩）。
- 算法确定（固定扫描 / 邻域顺序），同一输入重复生成的 PNG 一致。
- 只在 `pma_unpremultiply=True`（输出直通 alpha）时启用，`pma_unpremultiply=False`（原始 PMA）不启用。

**与游戏的不同**：原游戏是 PMA 图集 + PMA 混合，透明区 RGB 参与预乘采样；壁纸是直通 alpha 图集
经过离线反预乘 + RGB 外扩，再按直通 alpha 混合。这是本项目刻意的资产预处理差异，不是源素材的
原始像素状态。

### 未来排查必须考虑本次差异

遇到以下问题时先回看本方案，不要默认壁纸与 Unity 原游戏在透明像素 / 边缘采样上逐像素等价：

- 角色边缘出现暗线、亮边、灰边、半透明接缝，或颜色与游戏对比不一致；
- 调整 Spine 混合模式、纹理过滤（Linear / mipmap / anisotropic）、缩放 / dpr、atlas 重新打包 / padding；
- 修改 `alpha_bleed_px`、反预乘逻辑或图集导出格式；
- 若未来切回 PMA 图集 + 预乘混合，需整体移除/替换本 RGB 外扩步骤，并同步所有资产与运行时 bundle。

已知限制：当前图集存在 0 间距紧邻区域，RGB 外扩只处理 region 内部透明像素，不重排 / 不补 padding；
若出现图集相邻区域串色，需要单独做图集 padding / repack，不属于本次灰线根因。

## 代码位置

- `tools/asset_pipeline/decode/spine_unit.py`
  - `parse_atlas_pages()`：解析 Page / region 矩形（Spine 3.8 atlas 语义）
  - `bleed_rgb_into_transparent()`：按 region 做确定性 RGB 外扩
  - `extract_spine_unit(..., alpha_bleed_px=ATLAS_ALPHA_BLEED_RADIUS)`：反预乘后调用
- 单测：`tools/asset_pipeline/tests/test_p1_decode.py`（`SpineAtlasAlphaBleedTest`，4 项）
- 背景层旧修复：`src/animator/TextureAnimator.ts`（`ClampToEdgeWrapping`，与本次无关）

## 升级已有工程

- 新生成 / `project` 流水线皮肤：自动带 RGB 外扩，无需额外步骤。
- 已有 WE 工程 / `demo` / 本地预览：用新管线重新导出 Spine 图集，或对现有 Spine 图集 PNG 应用同一
  `bleed_rgb_into_transparent` 后处理（只改 PNG，bundle / config / atlas 不需要变）。
- 背景层、粒子贴图不受影响（它们本来就是直通 alpha）；Spine 以外的资产不做外扩。
- 本次修复时已按上述后处理同步更新：仓库 `demo/S9_盛夏游乐场` 跟踪图集、本地 `public/assets` /
  `dist/assets` / `_preview_servers`、Steam `wallpaper_engine/projects/myprojects` 下所有含
  `SoulDress*.png` 的工程、以及 `asset-pipeline-p1` worktree 的 `build/wallpapers` 产物；
  其中旧 S8 副本里仍为原始 PMA 的 `BJ_04/BJ_05` 先用管线直通版本归一，再统一做 RGB 外扩。

## 验证

- `python -m unittest discover -s tools/asset_pipeline/tests -t . -v`：61 项通过（新增 4 项）。
- 本地 S8 预览页 Chrome headless 前后对比：修前手指 / 手掌接壤处有多条灰线；仅改主图集透明区 RGB
  外扩后灰线消失，alpha 与可见像素不变。
- S8 主图集 2048²：约 253,515 个透明像素被填充，耗时约 2.2s，PNG 2.31MB → 2.61MB（+13%）。
