# Akaset_S4 水流层次感不足排查记录

> 日期：2026-12-20
> 对象：`Akaset_S4`（阿卡赛特·深海巡游）背景粒子
> 结论摘要：**未发现粒子提取缺失**；`glow03` 使用的 `FX_qqc/raodong_add` 噪声扰动层尚未在引擎中实现，是水流层次感不足的直接原因。管线侧解码已提交，引擎侧着色器复现待完成。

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

### 6. 尚未完全确认的细节

`glow03` 的 shader 在片元里读取 `vs_TEXCOORD1.x = in_TEXCOORD1.x`。其渲染器自定义顶点流同时包含 `UV2` 和 `Custom1XYZW`，而 `CustomDataModule.enabled=false`。目前尚未通过 Unity 实测确认 `in_TEXCOORD1.x` 在该顶点流布局下究竟对应：

- `UV2.x`（可能是非零值），还是
- `Custom1XYZW.x`（此处应为 0），
- 或是其他映射。

已启动过 Unity 探针准备验证顶点流布局与 `in_TEXCOORD1` 的对应关系，但探针任务被中止，尚未拿到结果。该值决定扰动的混合权重，实现引擎侧 shader 前需要补测。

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

验证结果：

- `python -m unittest discover -s tools/asset_pipeline/tests -q`：**86 tests OK**
- `npm run typecheck`：通过

## 四、仍待完成

1. 在 `config.type.ts` 增加 `ParticleMeshConfig.raodong` 类型。
2. 在 `index.ts` 加载可选 `raodong.textureFileName` 贴图。
3. 在 `ParticleAnimator.ts` 实现 `raodong_add` 路径：
   - `_Raodong_tex` 独立 UV 采样（含旋转、`_Rongdong_UV`、`_Raodong_tex_ST`）；
   - 噪声 `.xy` 扰动主贴图 UV；
   - 遮罩取 `.z` 蓝通道；
   - 灰度点积与加色输出公式；
   - 缺省无 `raodong` 时保持旧路径逐位不变。
4. 用 Unity 探针确认 `in_TEXCOORD1.x` 的实际来源/数值（`UV2` vs `Custom1XYZW`）。
5. 重新生成 `Akaset_S4` 配置与 `bundle.js`，在浏览器和游戏截图之间对比验证水流层次。

## 五、结论

- **粒子没有漏提取**：背景 prefab 的 11 个启用发射粒子全部在配置中，另有 3 个禁用容器系统本来就不发射。
- **真正原因**：`glow03` 使用的 `FX_qqc/raodong_add` 需要第二层噪声扰动（`_Raodong_tex`）和独立的 UV/遮罩通道计算；旧引擎和旧管线只按普通加色粒子处理，导致水流的扭曲层次缺失。
- 管线侧 `raodong` 参数解码已就绪，引擎侧 shader 复现与最终视觉验证是后续工作。
