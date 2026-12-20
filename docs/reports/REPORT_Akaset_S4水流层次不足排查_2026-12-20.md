# Akaset_S4 水流层次感不足排查记录

> 日期：2026-12-20
> 对象：`Akaset_S4`（阿卡赛特·深海巡游）背景粒子
> 结论摘要：**未发现粒子提取缺失**；`glow03` 使用的 `FX_qqc/raodong_add` 噪声扰动层此前未在引擎中实现，是水流层次感不足的直接原因。**引擎侧着色器已补齐**（`ParticleAnimator.ts`），管线/校验/部署对 `raodong` 贴图的支持也已补全，`Akaset_S4` 配置与 `bundle.js` 已用批量管线重新生成并完成浏览器对比验证。

## 一、问题现象

用户反馈：`Akaset_S4` 壁纸背景的水流层次感不足，怀疑批量生成脚本漏掉了部分粒子，也可能只是观察偏差。

## 二、排查过程

### 1. 核对 prefab 粒子数量

检查背景 prefab：

`assets/03_prefabs/art_prefabs/element/maincity_dress_bg/akaset_s4_background.prefab`

结果：

- prefab 内共有 **14 个 `ParticleSystem`**：
  - **11 个处于启用发射状态**；
  - 另外 **3 个**是禁用容器粒子系统（`EmissionModule.enabled = false`），游戏内不发射，不属于应导出内容。
- 没有发现嵌套 prefab 实例携带的额外粒子。
- 批量提取日志为 `particles=11`，与启用的粒子数量一致。

11 个启用发射的粒子全部存在于导出配置：

1. `Akaset_S4_Background/Bottom_Basic/FX/Effect/BG01`
2. `Akaset_S4_Background/Bottom_Basic/FX/Effect/glow03`
3. `Akaset_S4_Background/Bottom_Basic/FX/Effect/yu01`
4. `Akaset_S4_Background/Bottom_Basic/FX/Effect/yu02`
5. `Akaset_S4_Background/Mid/FX/Effect/glow01`
6. `Akaset_S4_Background/Mid/FX/Effect/qipao01`
7. `Akaset_S4_Background/Mid/FX/Effect/yu01 (1)`
8. `Akaset_S4_Background/Effect/FX/Effect/qipao01`
9. `Akaset_S4_Background/Effect/FX/Effect/qipao02`
10. `Akaset_S4_Background/Effect/FX/Effect/glow01`
11. `Akaset_S4_Background/Effect/FX/Effect/glow02`

所以 **“脚本漏掉了粒子”这一怀疑可以排除**：背景 prefab 中实际发射的 11 个粒子系统已全部导出。

### 2. 逐个检查粒子用途与材质

- `BG01`：背景渐变底图，`Legacy Shaders/Particles/Alpha Blended`。
- `yu01` / `yu02` / `yu01 (1)`：鱼群贴图，`FX_qqc/UVliudong_Blended`。
- `glow01`：扫光/光带类加色粒子，`FX_qqc/UVliudong`。
- `qipao01` / `qipao02`：稀疏上升气泡，`Legacy Shaders/Particles/Alpha Blended`。
- `glow02`：静态光晕，`FX_qqc/UVliudong`。
- **`glow03`**：水流/水波主体，材质 `FX_Material_Akaset_S4_01`，Shader 为 **`FX_qqc/raodong_add`**。

`glow03` 路径：

`Akaset_S4_Background/Bottom_Basic/FX/Effect/glow03`

材质资源：

- 主贴图 `_Dffuse`：`FX_ZC_Noise013.png`（灰度噪声图，128×128）
- 遮罩 `_mask`：`FX_ZC_Mask195.png`（灰度遮罩，256×256）
- 扰动噪声 `_Raodong_tex`：`FX_ZC_Noise013.png`（与主贴图同一张，但独立 UV 变换）

因此水流层次感主要应该是 `glow03` 这一层负责，而不是其他粒子数量缺失。

### 3. 读取 `FX_qqc/raodong_add` 编译后着色器

从游戏包内提取的 GLSL（`work/audit/shaders_glsl/0018_FX_qqc_raodong_add.txt`）可以看到，该 shader 并不是普通的“主贴图 × 遮罩”加色粒子，而是带**第二层噪声 UV 扰动**：

顶点阶段（简化表示）：

- `vs_TEXCOORD0.xy = in_TEXCOORD0.xy`
- `vs_TEXCOORD1 = in_TEXCOORD1`
- `vs_COLOR0 = in_COLOR0`
- `t = _Time.y + _TimeEditor.y`
- 以 `(0.5, 0.5)` 为中心旋转 `in_TEXCOORD0 - 0.5`：
  - `a = t * _Rotater`
  - `rot = (cos(a)·x + sin(a)·y, -sin(a)·x + cos(a)·y)`
  - `rotatedUV = rot + 0.5`
- 独立噪声 UV：
  - `rdUV = (rotatedUV + _Rongdong_UV.xy * t + in_TEXCOORD0) * _Raodong_tex_ST.xy + _Raodong_tex_ST.zw`
- 主贴图基准 UV：
  - `vs4 = (in_TEXCOORD0 + _UV_t.xy * t) * _Dffuse_ST.xy + _Dffuse_ST.zw`
- 遮罩 UV：
  - `maskUV = in_TEXCOORD0 * _mask_ST.xy + _mask_ST.zw`

片元阶段：

```text
noise = texture2D(_Raodong_tex, rdUV).xy
d = vs_TEXCOORD1.x * (in_TEXCOORD0 - noise) + noise
d = d * _Dffuse_ST.xy * _G_Raodong_qiangdu + vs4
tex = texture2D(_Dffuse, d)
gray = dot(tex.rgb * tex.a * _color.rgb * _color.a, vec3(0.3, 0.59, 0.11))
out.rgb = gray * (texture2D(_mask, maskUV).z * _qiangdu) * vs_COLOR0.rgb * vs_COLOR0.a
out.a = 1.0
```

关键点：

1. 主贴图采样坐标不是顶点直出的 `vs4`，而是叠加了 `_Raodong_tex` 噪声 `.xy` 的扰动坐标；
2. 噪声层有自己的 `_Raodong_tex_ST`、`_Rongdong_UV`、`_Rotater` 参数；
3. 遮罩取的是**蓝色通道 `.z`**，不是 RGB 整体；
4. 主贴图先做 `rgb * a * color.rgb * color.a` 的灰度点积，再乘遮罩强度；
5. 输出强制 alpha = 1（加色混合）。

### 4. `glow03` 实际解码参数

读取 `FX_Material_Akaset_S4_01` 材质后，关键属性为：

| 参数 | 值 |
|---|---|
| `_Dffuse_ST`（主贴图） | `scale=(0.1, 0.8)`，`offset=(0, 0)` |
| `_mask_ST`（遮罩） | `scale=(1.0, -1.0)`，`offset=(0, -0.01)` |
| `_Raodong_tex_ST`（噪声） | `scale=(0.2, 1.3)`，`offset=(0, 0)` |
| `_Rongdong_UV` | `(0.0, -0.03)` |
| `_G_Raodong_qiangdu` | `0.1` |
| `_Rotater` | `0.0` |
| `_qiangdu` | `1.0` |
| `_UV_t` | `(0.0, 0.1)` |
| `_color` | `(1, 1, 1, 0.392157)` |
| `CustomDataModule.enabled` | `false`（残留 `vector0_0.scalar = 0`） |

渲染器顶点流：

`m_VertexStreams = [0, 1, 3, 4, 5, 34]`

对应：

- `0 Position`
- `1 Normal`
- `3 Color`
- `4 UV`
- `5 UV2`
- `34 Custom1XYZW`

### 5. 为什么壁纸里水流层次不足

旧引擎 `ParticleAnimator.ts` 的加色路径把 `glow03` 当作普通 `UVliudong` 风格粒子处理：

- 只按主贴图 ST 做线性 UV 采样；
- 遮罩取的是 RGB 通道并直接乘在主贴图颜色上；
- 没有采样 `_Raodong_tex`；
- 没有计算旋转后的 `rdUV`；
- 没有用噪声 `.xy` 扰动 `_Dffuse` 的采样 UV；
- 没有按 `tex.rgb * tex.a * _color.rgb * _color.a` 做点积后再乘遮罩 `.z`。

因此 `glow03` 虽然一直在渲染，但丢掉了第二层噪声扰动导致的流动、扭曲和层次，只剩一层较平的灰度噪声滚动，看起来就像“少了一层水粒子”。

### 6. `in_TEXCOORD1.x` 的对应关系与结论

`glow03` 的 shader 在片元里读取 `vs_TEXCOORD1.x = in_TEXCOORD1.x`。其渲染器自定义顶点流为
`m_VertexStreams = [0, 1, 3, 4, 5, 34]`（Position / Normal / Color / UV / UV2 / Custom1XYZW）。

按 Unity 顶点流打包规则（官方 Manual 的 Vertex Streams 示例：UV 与 UV2 共用
`TEXCOORD0`，`UV` 在 `.xy`、`UV2` 在 `.zw`）：

- 流 4 (`UV`, vec2) + 流 5 (`UV2`, vec2) → `in_TEXCOORD0.xy / .zw`；
- 紧随其后的流 34 (`Custom1XYZW`, vec4) → `in_TEXCOORD1`。

因此 `in_TEXCOORD1.x = Custom1.x = CustomDataModule.vector0_0`。`glow03` 的
`CustomDataModule.enabled = false` 且残留 `vector0_0.scalar = 0`，故该权重为 **0**
（`d = 0 × (in_TEXCOORD0 − noise) + noise = noise`）。引擎实现按
`customData.enabled ? vector0_0 曲线 : 0` 逐粒子求值，不依赖 Unity 探针；
`_regress/120_回归_raodong_add扰动着色.ts` 钉住了这一口径。

## 三、本次已完成的改动

对应本地提交：

- `7b0ca20` `fix(particles): 对齐材质贴图ST、局部四元数朝向与色彩模块开关`
  - `ParticleAnimator.ts`：`nodeQuat` + `RenderAlignment.Local` 使用四元数投影二维基，修复翻转/镜像；支持主贴图与 `_mask` 槽 Tiling/Offset；支持 `colorModule.alphaSource='disabled'` 时忽略残留 `alphaKeys`（修复 `glow02` 大腿频闪）。
  - `config.type.ts`：补充 `textureUvScale/Offset`、`maskUvScale/Offset` 类型与说明。
  - `_regress/108_回归_局部对齐与云层隐藏.ts`：新增 `nodeQuat` 镜像与材质 ST 回归断言。
- `b8d9ec4` `feat(asset-pipeline): 解码粒子材质 ST 与 raodong_add 扰动参数`
  - `material.py`：解析材质贴图槽 `m_Scale/m_Offset`；解析 `FX_qqc/raodong_add` 的 `_Raodong_tex`、`_Rongdong_UV`、`_G_Raodong_qiangdu`、`_Rotater`、`_qiangdu`。
  - `particle.py`：输出 `textureUvScale/Offset`、`maskUvScale/Offset`、`raodong` 配置及元数据 `raodong_texture`。
  - `we_projector.py`：放行上述粒子字段并导出独立 `raodong_texture`。
  - `profiles/overrides/Akaset_S4.json`：开启 `respectColorModuleEnabled`，避免 `glow02` 禁用 `ColorModule` 的残留 alpha 造成 1 秒一次频闪。
  - `tests/test_p1_decode.py`：增加材质 ST 解码与投影白名单单测。

验证结果（2026-12-20，本次修复后）：

- `python -m unittest discover -s tools/asset_pipeline/tests -t . -q`：**89 tests OK**
- `npm run typecheck`：通过
- `npm test`：构建成功，**51 个回归脚本全部通过**（含新增 `_regress/120_回归_raodong_add扰动着色.ts`）
- `validate --project build/wallpapers/Akaset_S4 --json`：结构校验 0 errors
- 浏览器（Chromium / SwiftShader）捕获 `glow03` 单独图层与整幅画面无 console/page error；开放水域高频细节标准差（旧 → 新）约 **2.91 → 3.87（+33%）**，对比图见 `work/raodong_before_after.jpg`（左：旧 `glow03`；中：新 `raodong_add`；右：游戏实机裁剪）

## 四、已完成项

1. `src/config.type.ts`：新增 `ParticleMeshConfig.raodong` 类型与逐字段说明（`uvScale/uvOffset/drift/strength/rotater/maskStrength/textureFileName`）。
2. `src/index.ts`：粒子贴图加载列表加入可选 `raodong.textureFileName`，并作为第 6 个参数传入 `ParticleAnimator`；缺省与主贴图共用。
3. `src/animator/ParticleAnimator.ts`：新增 `raodong_add` 渲染路径（仅 `blend === 'add'` 且存在 `raodong` 时编译）：
   - 额外顶点流 `aRd = (baseUv, Custom1.x)`，`uTime = systemTime`；
   - 顶点阶段计算噪声 UV：绕 `(0.5,0.5)` 旋转 + `_Rongdong_UV·t` + `in_TEXCOORD0`，再乘 `_Raodong_tex_ST.xy + .zw`；
   - 片元阶段：采样 `uRdMap` `.xy` 扰动主贴图 UV（`mix(noise, base, weight) * _Dffuse_ST.xy * strength + vs4`），遮罩取 `.z` 蓝通道，`dot(tex.rgb*tex.a*_color.rgb*_color.a, vec3(0.3,0.59,0.11))` 后乘 `vs_COLOR0.rgb * vs_COLOR0.a`，alpha 恒 1；
   - `_qiangdu` 由管线按 `SHADER_COLOR_SEMANTICS` 折进 `tint.rgb`，着色器不重复乘 `maskStrength`；
   - 无 `raodong` / 非 add 时保持原 `UVliudong` 分支与旧顶点属性不变（逐位兼容）。
4. `in_TEXCOORD1.x` 已按 Unity 顶点流打包规则确定为 `Custom1.x`，并按 `customData.enabled ? curve : 0` 在 `buildGeometry` 逐粒子写入 `aRd.z`。
5. 批量生成脚本完善：
   - `tools/asset_pipeline/validate/skeleton.py` 校验 `raodong.textureFileName` 资源存在；
   - `tools/asset_pipeline/validate/golden.py` 资源对比清单纳入 `raodong.textureFileName`；
   - `scripts/deployPages.ts` 展示页预取清单纳入 `raodong.textureFileName`；
   - 用新解包缓存（`work/extracted/Akaset_S4/`）重新生成 `build/wallpapers/Akaset_S4/assets/config.json`（`glow03.raodong = {uvScale:[0.2,1.3], uvOffset:[0,0], drift:[0,-0.03], strength:0.1, rotater:0}`）与 `bundle.js`（与 `dist/bundle.js` MD5 一致）。
6. 新增回归 `_regress/120_回归_raodong_add扰动着色.ts`：钉住旧工程零回归、`aRd` 顶点流、`customData` 权重、uniform 映射与片元公式。

## 五、结论

- **粒子没有漏提取**：背景 prefab 的 11 个启用发射粒子全部在配置中，另有 3 个禁用容器系统本来就不发射。
- **真正原因**：`glow03` 使用的 `FX_qqc/raodong_add` 需要第二层噪声扰动（`_Raodong_tex`）和独立的 UV/遮罩通道计算；旧引擎和旧管线只按普通加色粒子处理，导致水流的扭曲层次缺失。
- **修复完成**：引擎 `raodong_add` 着色路径与管线/校验/部署支持已补齐，`Akaset_S4` 已重新生成并通过全量回归与浏览器截图对比验证。
