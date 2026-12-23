# Lilyiro_S5 蝴蝶粒子修复记录与拖尾残留待查

> 日期：2026-12-23
> 对象：`Lilyiro_S5`（莉莉艾洛·花与剑的交织）背景粒子 `hudie` / `hudie_2` 及子发射器
> `lizinoise (4)` / `lizinoise (3)`
> 结论摘要：蝴蝶主体的显示、扇翅、飞行轨迹（含飞到脸前悬停再复飞）、独立拖尾材质与
> 子发射器路径跟随已修复并通过验证；**拖尾偏短已于后续排查中定位并修复**（见第六节：
> Unity `TrailModule.lifetime` 实为**粒子寿命倍率**，且轨迹点按每帧位移记点、UV/颜色
> 按弧长与粒子寿命采样）。本文记录修复过程、验证证据，以及拖尾问题的最终根因与修复。

## 一、问题现象与演进

用户连续验收反馈：

1. 最初 `Lilyiro_S5` 的蝴蝶不显示，画面左上角会闪过白色小物件；
2. 修复方向后，蝴蝶能出现但飞行中形态僵硬、不变，不灵动；
3. 修复曲线端点模式后，仍不正确，但错误已经变化。用户提供约 13.3 s 的参考屏幕录制
   （2544×1466、30 fps，全程可见蝴蝶及拖尾粒子效果）；
4. 当前版本蝴蝶主体显示已正确：能飞向角色脸前、悬停并持续扇翅、随后继续飞走；
5. **残留问题**：拖尾仍然偏短，长度大约与蝴蝶粒子本身相当，未达到参考视频中的观感。
   按要求先停止修复，留待后续排查。

## 二、参考视频与 Unity prefab 实测

### 2.1 参考视频观察

- 蝴蝶为白色四瓣轮廓，两对翅膀持续扇动；
- 飞行段有明显拖尾粒子/细丝状轨迹；
- 接近角色脸前时明显减速悬停约数秒，期间仍持续扇翅；
- 随后重新加速飞离。

### 2.2 Unity 2022.3.62f2 prefab 探针

使用本机 Unity 对源 prefab 中的两个实际 `hudie` 系统做只读探针（源工程不在仓库内）：

- `hudie`：渲染器 `Mesh`、`RenderAlignment=Velocity`，`TrailModule` 开启；
- `hudie_2`：同样 `Mesh` + `Velocity` 对齐，`TrailModule` 关闭；
- 两者共享 `Mesh` `fx_cf_hudie01` / 贴图 `FX_cf_hudie03.png`，通过 `startRotation3D`、
  `RotationOverLifetime.separateAxes.x` 形成左右翅翼与扇翅；
- `ParticleSystemRenderer.m_Materials[0]` 为蝴蝶主材质 `FX_cf_hudie05_a`，
  `m_Materials[1]` 为拖尾独立材质 `FX_by_trail09_a`；
- `VelocityModule.speedModifier` 不是常量标量，而是一条 MinMaxCurve：归一化寿命
  0.3402 处约 0.7013，0.4367~0.7124 平台约 0.0159，0.9556 回到 1.0；
- 实测粒子位置与网格轴验证：
  - 约 t=5.24~8.55 s 为低速悬停段；
  - t=5.0 / 6.0 s 的 mesh 主轴与速度方向、`LookRotation(velocity, up) · Ry·Rx·Rz`
    计算结果一致；
  - t=5.0 与 6.0 s 局部位置约为 `(0.24, 7.25, 52.09)` 与 `(0.23, 7.27, 52.59)`，
    表明粒子在极小位移下悬停。

## 三、已完成的修复

### 3.1 `speedModifier` 曲线（悬停缺失的主因）

**根因**：解码器只读取 `VelocityModule.speedModifier.scalar`，把曲线降为标量 1.0；
运行时只把该标量当作出生速度乘子，导致蝴蝶始终匀速直线飞行，不会在脸前减速悬停。

**修复**：

- `tools/asset_pipeline/decode/particle.py`：当 `speedModifier` 的 `minMaxState != 0`
  或带有曲线键时，额外解码 `velocity.speedModifierCurve`（含 keys / 端点模式 / 斜率
  tangents）；常量 scalar 的旧字段保持不变。
- `src/config.type.ts`：新增可选的 `velocity.speedModifierCurve`。
- `src/animator/ParticleAnimator.ts`：
  - 曲线按粒子归一化寿命 `age / life` 逐帧求值（`MIX_VEL_SPEED_MOD` 独立混合盐）；
  - 乘到本帧线性速度 `tx/ty/tz`、orbital 旋转角度和 radial 位移上；
  - 不消耗持久速度，曲线恢复后粒子按原速度继续飞行；
  - 没有曲线的旧 config 继续走原 scalar 出生速度乘子，逐位兼容。

**验证**：引擎逐秒局部位置与 Unity prefab 实测一致；在 t=5.24~8.55 s 出现悬停平台，
随后恢复飞行。

### 3.2 蝴蝶 Mesh 与 Trail 同时渲染

**根因**：旧 `buildGeometry` 对任何 `useTrail` 粒子在追加丝带后直接 `continue`，
不再绘制 Mesh；`hudie` 同时开启 Mesh + Trail，导致只剩 `hudie_2` 一侧半翅。

**修复**：`renderMode === 4` 的 Mesh 粒子在绘制 Trail 后继续生成 Mesh 顶点；
`renderMode === 5 (None)` 仍只画丝带；非 Mesh 的旧 trail 系统保留原有行为，
避免影响既有产物顶点数回归。

### 3.3 Mesh + `RenderAlignment=Velocity` 定向

**根因**：旧实现用屏幕 2D 旋转/旧 tilt 基处理 Mesh，且未在 Velocity 对齐时按
Unity 的完整 3D 顺序合成 `nodeQuat`、`startRotation3D` 与 `RotationOverLifetime`。

**修复**：

- 记录粒子 Euler 角初值（`startRotationX/Y/Z`）并在每帧累计
  `RotationOverLifetime.separateAxes` 的 X/Y 角速度；
- Mesh 顶点朝向按 `LookRotation(velocity_world, up) · Ry(eulerY)·Rx(eulerX)·Rz(eulerZ)`
  投影到屏幕；
- 速度取实际位移速度 `rvx/rvy/rvz`（含 Velocity/Orbital/Noise/Force 等）；
- 验证引擎四角顶点主/副轴长度和方向与 Unity prefab 实测一致，蝴蝶为完整四瓣且不塌缩。

### 3.4 本地模拟空间中的 orbital / radial

**根因**：`VelocityModule` 的 orbital/radial 旋转此前直接作用于世界坐标轴；带节点
`nodeQuat` 的 Local 系统应在发射器本地坐标轴中旋转，再变换回世界坐标。

**修复**：对 `hasNq && !volWorld` 的粒子，先将位置差逆旋回本地坐标做 orbital/radial，
再旋回世界；同时让 `speedModifier` 缩放轨道/径向位移。修复后飞行轨迹与 Unity 实测
的弧线和悬停位置一致。

### 3.5 Trail 第二材质槽

**根因**：旧解码器只读取 `m_Materials[0]`，把蝴蝶主贴图 `FX_cf_hudie03.png` 套在
拖尾上；`hudie` 的拖尾实际使用 `m_Materials[1]`（`FX_by_trail09_a`）：

- 贴图 `FX_tuowei02.png`（512×128 柔和细丝图案）；
- mask `FX_ZC_Mask001.png`；
- shader `FX_qqc/UVliudong`（加色）；
- `_Texture_ST` scale `[0.3, 1.0]`；
- `_mask_ST` offset `[0.1, 0.0]`；
- `_UV_t = (-0.4, 0.0)` 的 UV 漂移；
- `inheritParticleColor=false`。

**修复**：

- 解码器识别 Trail 开启且存在第二个材质槽时，解码 `trail.textureFileName` /
  `maskFileName` / `blend` / `alphe` / `tint` / `textureUvScale` /
  `textureUvOffset` / `maskUvScale` / `maskUvOffset` / `driftX` / `driftY`；
- `we_projector` 导出 `trail_texture` / `trail_mask_texture` PNG；
- `index.ts` 加载并传递两张 Trail 贴图；
- 运行时为 Trail 建立独立 `ShaderMaterial`，通过 geometry material group 把主图元与
  Trail 顶点分开绘制（不增减几何缓冲容量，不影响无独立 Trail 材质的旧工程）；
- Trail 顶点 UV 单独施加 Trail 材质的 ST 与 `_UV_t` 漂移，mask UV 施加 `_mask_ST`。

### 3.6 子发射器跟随父粒子

**根因**：子发射器实例 mesh 位置只在触发 birth 时设置一次，之后父粒子移动时不更新；
`lizinoise` 是 `simulationSpace=world`，新粒子全部堆在初始发射点，无法沿飞行路径形成
拖尾粒子效果。

**修复**：

- `SubEmitterSlot` 保存触发的父粒子引用；
- 每帧根据父粒子当前位置（含 `groupRotation` 公转）更新子实例 mesh 位置；
- 对 World 模拟子实例调用已有的 `applyEmitterMotion(dx, dy)`，保持旧子粒子世界坐标
  固定、新粒子沿父轨迹发射；
- 合成回归验证 1.5 s 后子粒子在父路径 0..15 上散布，旧实现全部集中在 0。

## 四、已落地的文件与测试

修改文件：

- `src/animator/ParticleAnimator.ts`
- `src/config.type.ts`
- `src/index.ts`
- `tools/asset_pipeline/decode/particle.py`
- `tools/asset_pipeline/adapters/scene_model.py`
- `tools/asset_pipeline/adapters/we_projector.py`
- `tools/asset_pipeline/tests/test_p1_decode.py`
- `_regress/135_回归_蝴蝶粒子效果.ts`
- `_regress/README.md`
- `tools/asset_pipeline/README.md`

验证结果（2026-12-23）：

- `npm run typecheck`：通过；
- Python 管线单测：209 项通过（新增 `speedModifierCurve` 解码、Trail 第二材质槽解码与
  meta 导出用例）；
- `npm test`：构建成功，**65 个 TS 回归脚本全部通过**；
  - 新增 `_regress/135_回归_蝴蝶粒子效果.ts` 11/11 通过：速度倍率悬停/复飞、旧标量兼容、
    Mesh+Trail 双材质 group 与 UV/mask ST/drift、子发射器跟随路径；
- 本地批量管线重新解包/校验 `Lilyiro_S5`：`batch ok`，配置包含
  `speedModifierCurve` 与 Trail 独立材质字段；
- 实机 Playwright 逐帧截图确认：进入画面 → 飞近脸部 → 悬停扇翅 → 继续飞离，且拖尾
  独立材质与子发射器点状拖尾均已出现。

> 本地验收工程 `build/wallpapers/Lilyiro_S5` 已同步最新 `bundle.js` / `config.json`；
> 其他已部署 WE 工程保持先前稳定 bundle（`11c38ce4…`）不动。

## 五、拖尾偏短：当前数据与可能原因（待查）

### 5.1 当前引擎/配置数据

`hudie` Trail 配置：

| 字段 | 值 |
|---|---|
| `lifetime` | 0.1 s |
| `minVertexDistance` | 0 |
| `widthOverTrail` | 0.5 × 曲线(1→0.536) |
| `textureMode` | 0 (Stretch) |
| `maxPoints` | 64 |
| `colorOverTrailAlpha` | 0→1, 0.4735→1, 1→0 |
| `colorOverLifetimeAlpha` | 0→1, 0.5088→1, 1→0 |
| `inheritParticleColor` | false |
| `sizeAffectsWidth` | true |
| 拖尾材质贴图 | `FX_tuowei02.png` |
| 拖尾材质 mask | `FX_ZC_Mask001.png` |
| `_Texture_ST` / `_mask_ST` | `[0.3, 1]` / offset `[0.1, 0]` |
| `_UV_t` | `[-0.4, 0]` |

估算：

- 正常飞行时速度约 325 prefab 单位/s（`startSpeed 13 × localScale 25`）；
- 丝带几何长度上限 ≈ `speed × lifetime = 32.5 prefab 单位`，与蝴蝶 quad
  （宽约 33.75、体长约 60，含 sizeY）确实处于同一量级；
- 悬停段 `speedModifier≈0.0159`，速度降至约 5.2 prefab 单位/s，丝带理论长度仅约
  0.5 prefab 单位，引擎实测 `trailPts` 由 7 降到 1~2，丝带几乎不可见；
- 子发射器 `lizinoise` 为 World 空间、`startSpeed=0`、发射率 10/s、`startLifetime=1 s`；
  跟随父粒子后应沿路径留下约 1 s 的点状拖尾。

### 5.2 可能原因（按嫌疑排序）

1. **`TrailModule.lifetime` / 轨迹点保留语义与 Unity 实际实现仍有差异**
   - 当前引擎用 `lifetime=0.1 s` 逐点淘汰；Unity prefab 探针 `BakeTrailsMesh` 在
     t=0.5/1/2/5/6 s 报告的轨迹顶点数分别为 52/102/124/126/124（约 62 点上限），
     且在粒子显著减速的 t=5/6 s 仍保持 124 顶点、包围盒有约 42×29 prefab 的范围。
   - Unity 的轨迹点可能不是简单按"点龄 > lifetime"即时裁掉，而是与 `maxPoints`、
     `minVertexDistance`、发射器 `simulationSpeed` 或内部 ribbon 采样步长有关；
     若 Unity 在低速时仍保留更长的历史丝带，本引擎会明显偏短。
2. **轨迹点采样密度/UV 分布不一致**
   - 当前引擎按 `tstep = max(minVertexDistance×s×u, speed×lifetime/maxPoints)`
     自适应步长，正常飞行只有约 7 个有效轨迹点；悬停/减速时因位移小于步长，不再记点，
     旧点很快全部过期。
   - Unity `BakeTrailsMesh` 的 UV 增量约 1/63（124 顶点），看起来可能按固定
     `maxPoints`/固定采样率生成点，而不是按实际有效点数均分。
   - 引擎 Stretch 模式 `u = 段号 / 有效点数`；Unity 若按固定 64 点容量换算，
     同一 `FX_tuowei02` 贴图叠加 `_Texture_ST.x=0.3` 后可见的亮纹区段、alpha 衰减和
     视觉长度都会不同。
3. **拖尾材质贴图/遮罩与 UV 漂移的精确采样尚未与 Unity 画面逐像素对齐**
   - `FX_tuowei02.png` 本身 alpha 很低（全图平均约 0.15，图案为稀疏细丝），叠加
     `FX_ZC_Mask001` 的渐变后，实际明亮部分可能只占丝带局部；
   - 目前只验证了材质参数、UV/mask ST 和漂移数值，尚未对 Unity 实际渲染帧做像素对比；
     需继续核对 `_mask` 是否同样参与 `_UV_t` 漂移、`_mask_offon` / `_Width` / `_Offest`
     等材质属性是否实际生效，以及 mask 通道（rgb vs r）和采样坐标系。
4. **参考中的"长拖尾"可能主要由子发射器 `lizinoise` 点状粒子贡献**
   - `lizinoise` 寿命 1 s、10/s 发射，飞行段理论路径长度约 1 s × 325 prefab/s ≈ 325
     prefab 单位，远长于 0.1 s 的丝带；但其 `startSize` 为 0.08~0.25 prefab 单位
     （经 `localScale × unitScale` 后仅数像素），且 alpha 由模块控制，视觉上可能很淡。
   - 当前仅用合成回归验证了子实例位置散布（0..15），尚未在实机逐帧测量其
     世界坐标散布、尺寸、亮度和寿命是否与参考一致；悬停段父粒子近乎静止，子粒子会
     聚成一团而非长尾，若参考中的拖尾贯穿悬停段，需确认 Unity 是否用不同寿命/速度或
     轨迹发射时序。
5. **速度倍率低值段导致丝带塌缩，而参考观感可能期望拖尾长度不受 `speedModifier` 同等衰减**
   - 当前 `speedModifier` 把 orbital/linear 位移统一乘低，丝带长度随速度线性缩短；
     若 Unity 的 Trail 点生成/宽度/UV 不走同一个缩放系数，或参考片段中拖尾来自未减速的
     另一套粒子，本引擎就会显得只有蝴蝶大小。

### 5.3 建议的后续排查步骤

1. 用 Unity 对真实 prefab 的 `hudie` → `BakeTrailsMesh` 在飞行段（t=2/3/4）与悬停段
   （t=6/7/8）导出**完整顶点、UV、顶点色和索引**，对比本引擎同一时刻的
   `trailPts`、几何头尾距离、总弧长、U/V 范围与 alpha 曲线；重点确认 `lifetime` 对
   Unity Trail 点淘汰的真实作用边界。
2. 在引擎侧增加一个只读诊断快照字段（不改渲染）：记录每条丝带的几何长度、有效点数、
   头尾世界坐标、`tstep` 和每段 alpha；分别截取飞行/悬停阶段的画面与参考帧对齐。
3. 对 `FX_by_trail09_a` 做一次最小实机渲染对照：确认 `_Texture_ST` / `_mask_ST` /
   `_UV_t` / `_mask_offon` / `_Width` / `_Offest` 的真实合成公式，特别是 mask 是否也
   随时间漂移、以及 `UVliudong` 的 mask 取 rgb 还是 r。
4. 单独隔离 `lizinoise (4)` 渲染，记录飞行段与悬停段子粒子的世界坐标散布、最大距离、
   尺寸与亮度；对比参考视频中"点状拖尾"与 `hudie` 丝带各自贡献。
5. 根据以上对照结果决定修 Trail 点生命周期/采样/UV 分配，还是补 `lizinoise` 跟随与
   发射继承参数；补充新的回归脚本后再重新部署 `Lilyiro_S5` 验收。

## 六、后续定位与修复（2026-12-23，已完成）

### 6.1 Unity 2022.3.62f2 追加探针结论

对 Unity 预制体/合成 `ParticleSystem` 增加只读探针（`TrailLifetimeProbe` /
`TrailCadenceProbe` / `TrailUvProbe` / `TrailColorProbe` / `TrailGeomProbe`，本机
`<UnityProbe>` 工程，不入库）：

1. **`TrailModule.lifetime` 是粒子 `startLifetime` 的倍率，不是秒**
   - `plife=12, trail.lifetime=0.1` ⇒ 轨迹保留 **1.2 s**（`TrailLifetimeProbe`: 弧长
     15.6 = 13×1.2；60fps 时点数约 72+ 并稳定在 74）；
   - `plife=2 ⇒ 0.2 s`，`plife=0.5 ⇒ 0.05 s`；`startLifetime` 为 `TwoConstants` 时
     每个粒子按自己抽到的寿命缩放（4/12 两端点分别对应 1.0/3.0 s）；
   - hudie 实际值：`0.1 × 12 s = 1.2 s`（旧引擎当 0.1 s 用，**整条拖尾短 12 倍**）。
2. **记点 = 每个模拟步检查位移 ≥ `minVertexDistance`**
   - `minVertexDistance=0` 时每帧记点（即使悬停/低速，实测速度 1 时 60fps 仍 74 点）；
   - `minVertexDistance=0.2` 时只在累计位移 ≥0.2 时记点；
   - 旧实现的 `tstep = max(minDist, speed×life/maxPoints)` 既抽稀高速段、又在悬停段
     （速度低到每帧位移 < tstep）几乎不记点，是悬停段 `trailPts` 降到 1~2 的直接原因。
3. **Stretch UV = 累计弧长 / 总弧长**（0=头，1=尾）：变速轨迹实测 `u` 与弧长严格成
   比例（0.01/0.52 → 0.01923），不是段序号均分。
4. **`colorOverTrail` 渐变位置 = 同一归一化弧长**（与 textureMode 无关）。
5. **`colorOverLifetime` = 粒子归一化寿命（`age / startLifetime`），整条丝带所有顶点
   同一帧用同一个 `t`**（不是逐轨迹点年龄）。`c1/c3/c5` 实测颜色 = 粒子 `pr`。
6. **`widthOverTrail` 曲线沿归一化弧长求值**（t=0 头宽、t=1 尾宽；hudie 曲线
   0.5×(1→0.536)），`FX_tuowei02` 材质 ST / `_UV_t` / mask 通道与 GLSL 片段一致
   （`UVliudong` 取 mask.rgb、`_Texture_ST`/`_mask_ST`/漂移按顶点着色器公式，
   `_mask_offon=0`/`_UV_t.zw=0` ⇒ mask 不漂移）。

### 6.2 运行时与管线修复

- `src/animator/ParticleAnimator.ts`
  - `Particle.trailLifeEff = trail.lifetime × 粒子 startLifetime`，逐点淘汰/有效寿命按它；
    detached 轨迹保存各粒子的 `tl`；
  - 记点判据改为 `位移 ≥ minVertexDistance×s×u`（`minVertexDistance=0` 时每帧位移非零
    即记点），移除 `speed×lifetime/maxPoints` 自适应抽稀；
  - `appendTrailRibbon`：Stretch UV 与 `colorOverTrail` 位置均按归一化弧长；`colorOverLifetime`
    按粒子 `pr` 整条均匀采样（detached 仍按点龄淡出近似）；`widthOverTrail` mode=1 曲线沿
    弧长逐顶点求宽度；
  - `trailWidthFactor()` 新增。
- `tools/asset_pipeline/decode/particle.py`
  - `_trail_max_points()`：按 `max(startLifetime) × trail.lifetime × 60fps + 8` 估算
    `maxPoints`（夹 `[64,512]`）；hudie ⇒ 81，S8 trail01 ⇒ 308；`_trail_config` 接收
    `startLifetime`。
- `src/config.type.ts`、`tools/asset_pipeline/README.md`：Trail 字段语义文档同步更新。
- 本地 `Lilyiro_S5`：重新 `unpack --force` → `project` 生成 `maxPoints: 81` 的 config 与
  新 `bundle.js`（`build/wallpapers/Lilyiro_S5/`，gitignored）。

### 6.3 验证

- `npm run typecheck`：通过；
- Python 管线单测：210 项通过（新增 `maxPoints` 倍率估算用例）；
- `npm test`：构建成功，**65 个 TS 回归脚本全部通过**；`_regress/124` 扩充到 35 项：
  新增 §7 覆盖寿命倍率（plife=12×0.1 → 1.2s/约 72 点）、低速每帧记点（0.5s → 31 点）、
  Stretch 弧长比例、`colorOverTrail` 弧长位置、`colorOverLifetime` 粒子归一化均匀采样、
  `widthOverTrail` 头尾宽度 taper；
- 实机（Playwright，1700×750）：
  - 飞行段 `trailPts` 稳定 **74**（旧 7）；悬停段仍 74（旧 1~2）；
  - 引擎轨迹包围盒 vs Unity `BakeTrailsMesh` 实测（×`unitScale`）逐秒对照：
    t=2 `716×370` vs `703×367`；t=3 `719×158` vs `717×148`；t=4 `701×250` vs `715×211`；
    t=5（减速）`444×205` vs `493×188`；t=6（悬停）`72×63` vs `88×60`；
  - 逐帧截图确认飞行段拖尾丝带恢复到参考观感的长度，悬停段随位移收缩、复飞后重新拉长；
- 与 Unity 剩余已知近似：detached 轨迹的 `colorOverLifetime` 仍按点龄（无在册 trail 使用
  `dieWithParticles=false`）；`widthOverTrail` 的 TwoCurves 模式仍不逐粒子混合。
