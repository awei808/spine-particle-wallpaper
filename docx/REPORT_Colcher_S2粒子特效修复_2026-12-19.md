# Colcher_S2 粒子特效与批量壁纸问题：排查、修复与遗留

> 日期：2026-12-19
> 范围：5 套测试皮肤（`Asuna_S9` / `Asuna_S8` / `Freesia_S6` / `Colcher_S2` / `Akaset_S4`）
> 状态：本次问题已定位、修复并部署到本地验收服务器；**仍遗留 1 项人物动作粒子视觉差异，按用户要求本次不再处理，仅记录备查**。

## 一、本次现象与根因

### 1. 楼梯扶手上的花一闪一闪

- **现象**：Colcher_S2 楼梯/栏杆上的 `huaban*` 花粒子随寿命忽明忽暗；游戏内花不闪，只是缓慢轻微摆动。
- **排查**：读取 `Colcher_S2_Background.prefab` 的 `ParticleSystem` typetree：
  - `huaban01..huaban10` 的 `ColorModule.enabled = false`；
  - 但序列化数据里残留一组 `0 → 1 → 0` 的旧 `alphaKeys`；
  - `RotationModule` 有缓慢角度曲线，`SizeModule` 未开启。
- **根因**：`ParticleAnimator.ts` 旧实现无条件使用 `colorModule.alphaKeys`，不检查 `ColorModule.enabled` / `alphaSource`，把已关闭模块的残留渐变套到了花上，造成每颗粒子寿命周期内淡入淡出闪烁。
- **修复**：
  - `ParticleAnimator.ts` 仅在 `alphaSource !== 'disabled'` 时使用 `alphaKeys`。
  - `particle.py` 增加 profile/calibration 开关 `respectColorModuleEnabled`：开启时对 `ColorModule.enabled=false` 的粒子输出 `alphaSource: 'disabled'`；未开启时仍输出 `alphaSource: 'constant'`。
  - 这样 Colcher_S2（`profiles/overrides/Colcher_S2.json` 中开启）的花 alpha 恒定，只保留旋转微摆；S9/S6/Akaset 既有 golden 的 `constant` 残留渐变近似路径逐位保留，渲染行为不变。
  - 同步更新 `config.type.ts` 的 `alphaSource` 说明。

### 2. 蝴蝶光效不随蝴蝶上下飞动而变化

- **现象**：Colcher_S2 蝴蝶会按 Spine 动画上下飞动，但光效很小/固定；游戏内蝴蝶外发光是明显的青蓝色加色光晕，并随寿命呼吸、随速度漂移。
- **排查**：
  - 对比 B 站游戏实录（BV1Lr4y1R7kZ，640×288）帧序列：右侧/左侧蝴蝶周围存在大范围青色加色光晕，光晕为静态节点上的呼吸粒子叠加在飞动的蝴蝶上；
  - 读取 prefab：`SoulDress_Colcher_Butterfly/FX/glow1/2/3` 及其内层闪点均使用 Unity **`ParticleSystem.scalingMode = 1`（Local）**；外发光 `startSize=10`，内层闪点 `startSize=0.8~1.5`，`startColor` 为 TwoColors（蓝/白）；
  - 用外发光纹理 `FX_glow102_add.png` 的径向 alpha 曲线拟合游戏光晕：游戏内光晕半径约 55 视频像素 ≈ 140 设计像素，对应 `startSize=10 × 30`；同时读取 `SkeletonDataAsset.scale=0.01`、`Point_Root/Spine_Scale=0.157` 等确认 UI 画布换算为 **30 设计像素/世界单位**（750 设计高画布 ↔ 25 世界单位，Canvas root scale = 1/30）。
- **根因**：
  1. 旧解码器对 `scalingMode=Local` 仍按 prefab 父级层级缩放（0.95）计算 `localScale`，只得到约 10 设计像素的外发光（内层闪点不足 1 px）；
  2. `scalingMode=Local` 应忽略父级和 UI Canvas 缩放，取粒子节点自身 `local_scale × 30`；
  3. 旧 schema 仅在 `extended` 皮肤输出 `startColorGradient`，Colcher/Akaset 等 legacy schema 丢失了 TwoColors；
  4. 引擎 `pickStartColor` 对 `mode=2` 做成了沿渐变插值，Unity 语义应为每颗粒子在 minColor / maxColor 间二选一（颜色和 alpha 一起选）。
- **修复**：
  - `prefab_walk.py` 记录粒子 `local_scale`、`scaling_mode`；
  - `particle.py::resolve_local_scale`：`scalingMode=0`（Hierarchy）沿用 `wsx`；`scalingMode=1`（Local）用 `own local_scale × uiCanvasInverseScale`（默认 30，可由 profile/calibration 覆盖）；
  - `particle.py` 对 `startColor.minMaxState != 0` 一律输出 `startColorGradient`（含 legacy schema）；
  - `ParticleAnimator.ts::pickStartColor` 增加 `mode === 2` 二选一分支；
  - 修复后外发光约 300 设计像素，覆盖蝴蝶形成青蓝光晕，并随 `alphaKeys`（0.549→1→0.549）呼吸、随 VelocityModule 曲线漂移；内层闪点约 24–45 设计像素并带蓝/白双色。

### 3. 用于表示光线路径的光圈不呼吸、不移动

- **现象**：游戏内窗口/画面中有沿光线路径分布的柔光光圈，会缓慢呼吸闪烁并轻微移动；壁纸中几乎没有。
- **排查**：`Colcher_S2_Background/Effect/FX/glow1`：
  - `scalingMode = 1`（Local），`startSize=1~3`，`rateOverTime=10/s`，`lifetime=3s`，`maxNumParticles=20`；
  - `ShapeModule.enabled=true`，`type=5 (Box)`，`m_Scale=(42,15)`；
  - `ColorModule.enabled=true`，alphaKeys `0 → 0.392 → 0`；`VelocityModule` x/y 为小幅随机曲线；
  - 材质为 `FX_gra_guangban.png`（2 帧柔光圆盘）。
- **根因**：旧解码器在 legacy schema 下会输出 `type=8` 或 `shapeBoxFieldsAll` 的 `boxX/boxY`，但落掉了普通 Box(type=5) 与非单位 `m_Scale`；同时 Local 缩放只算了 0.86，导致 42×15 的发射盒缩成几像素，粒子也仅 1–3 px 挤在一点。
- **修复**：`particle.py::shape_box_fields` 在 legacy schema 也会对 Box(5)/ConeVolume(8) 以及非 (1,1) 的 `m_Scale` 输出 `boxX/boxY`；结合 Local 30×，光斑成为约 30–90 设计像素、分布在约 1260×450 设计区域的呼吸移动光圈；同时修复动作烟雾 Box(0,2)、内层闪点 Cone(1.5,1.5) 等形状缩放，以及 Akaset 的大型发射盒。

### 4. 人物动作触发时粒子效果与游戏不一致

- **现象（用户反馈）**：Colcher_S2 部分人物动作触发时，粒子位置/尺寸/颜色与游戏不一致（旧版用 `particleOverrides` 手工把 `fx_greet_*` 放到画面中任意位置、放大 34×/10×、固定蓝色，并钉死 `unitScale`）。
- **排查**：
  - `FX_UI/Colcher_Dress02_Greet.prefab` 等动作特效是本地坐标（粒子 y≈8367、x≈-541），必须挂到实体 `Point_Root` 下；
  - 实体挂载变换：背景 `Point_Root` global × `Spine_Scale` × 实体 `Point_Root.localScale`；
  - Colcher 实体全局 `Point_Root` ≈ `(191.689, -720.942)`，scale ≈ `0.0858727`；挂载后动作粒子设计位置约 `(145.232, -2.445)` / `(145.232, 7.773)`；
  - S8 用同样公式交叉验证：实体全局 `Point_Root` ≈ `(197.563, -754.370)`，scale ≈ `0.399891`，换算后的位置/缩放与 golden override `(238.68, -23.315)` / `0.39989055` 一致（准入误差在取整内）；
  - 动作粒子也为 `scalingMode=Local`（30×），TwoColors（蓝↔白），Box/Cone 形状 `m_Scale` 为 (0,2)/(1,1) 等。
- **修复**：
  - `prefab_walk.py` 返回 `entity_point_root`（实体 Point_Root 全局位置/缩放/旋转）；
  - `scene_model.py::_mount_action_particles` 按 `effect_prefab` 分组判定越界 prefab（`|x|>width` 或 `|y|>height`）并挂载：
    - 位置：先按挂载缩放各轴缩放，再按挂载四元数旋转，最后加全局平移；
    - `scalingMode=Local` 保持 30×；Hierarchy 粒子尺寸乘挂载缩放（标量 localScale 取 `(|sx|+|sy|)/2` 近似）；
    - 挂载 Z 旋转同步到 `nodeRotZ` / `nodeQuat` / `emitDir`；
    - 越界但缺少 `Point_Root` 时写 warning，不静默丢粒子；
    - S6 画面内 prefab 不挂载，保持 golden；
  - 删除 `Colcher_S2.json` 中全部逐粒子 `particleOverrides`，仅保留 `uiCanvasInverseScale: 30.0`、`respectColorModuleEnabled: true`；
  - 同步更新 `action_effects.py` 透传 `uiCanvasInverseScale`、`respectColorModuleEnabled`。

## 二、同批提交中的前序修复（本轮之前已实现、尚未提交）

1. **字幕气泡缺失**：`profiles/base.config.template.json` 补默认 `subtitle.skin`（css/`bubble_frame.png`/border/alpha/radius/blur）；`validate/skeleton.py` 校验 `subtitle.skin.image`（兼容旧 `subtitle.image`）；`we_projector.py` 主题资产回退到跟踪的 `demo/S9_盛夏游乐场/assets/bubble_frame.png`。
2. **Akaset_S4 海水快速上下卷帘**：`material.py` 解析 Shader 属性名，`particle.py` 仅当 Shader 声明 `_UV_t` 时才应用材质 UV 漂移；`BG01/qipao` 的静态残留漂移不再生效。
3. **Colcher 背景层级/前景花**：`scene_model.py` 未校准皮肤默认 `draw_schedule`（按 prefab `order/dfs`），粒子 z 增加按完整 `path` 映射，避免同名 `glow1/glow2` 节点互相覆盖；显式空 `zLayout` 的旧配置仍回退 legacy。
4. **Huaban 序列帧重复**：`ParticleAnimator.ts` 的 UV 帧 floor 加 `1e-4` epsilon，避免 float32 边界导致同一帧重复/跳帧。
5. **Akaset 红色 fit 提示**：`initScene.ts` 对只有非 cover 绘制对象（spine/particle）的工程不再把 noCover 判成 fit 错误（保留警告）。
6. **Stretched 粒子不可见**：`particle.py::describe_particle_renderer` 仅在 `renderMode=1` 输出 `velocityScale/lengthScale`；Colcher `fx_greet_particle*` 恢复 Stretched 长度（不改变 S6/S8/S9 golden）。
7. **动作特效资源**：`action_effects.py` 补齐动作特效粒子解码与挂载（见上）。

## 三、Code-reviewer 审查与处理

使用 `code-reviewer` 子代理审查本轮改动，结论无 BLOCKER，1 项 HIGH、3 项 MEDIUM、若干 LOW，已处理：

| 级别 | 发现 | 处理 |
| --- | --- | --- |
| HIGH | 引擎全局按 `ColorModule.enabled` 门控会改变 S9/S6/Akaset 既有 11 个粒子渲染（它们用 `alphaSource: constant` + 残留 alphaKeys 近似 shader 淡出），与既有 golden 和 `config.type.ts` 设计说明冲突 | 改为显式 opt-in 标记：解码器仅在 `respectColorModuleEnabled=true` 时输出 `alphaSource: 'disabled'`；引擎只对 `'disabled'` 禁用 alphaKeys；仅 `Colcher_S2` 打开。S9/S6/S8 配置重新生成后逐字节一致，S6 golden PASS |
| MEDIUM | 动作挂载原本以整个合并粒子列表做一次越界判定，混有画面内/外 prefab 时会误挂 | 按 `effect_prefab` 分组判定与挂载 |
| MEDIUM | 挂载只变换位置，未处理挂载旋转；缺少 `Point_Root` 时静默跳过 | 增加 Z 旋转同步（`nodeRotZ` / `nodeQuat` / `emitDir`）；缺 Point_Root 写 warning；文档注明非均匀缩放用均值近似 |
| MEDIUM | `startColor` mode=2 被引擎当渐变插值，Colcher 动作/蝴蝶颜色出现游戏里不存在的中间色 | `pickStartColor` 增加 mode=2 逐粒子首/末键二选一，新增 `_regress/119` 用例 |
| LOW | extended schema 的 shape 键顺序变化会改变 golden 文本；缺失 `m_Scale` 时可能输出塌缩 boxY=0 | 恢复原键顺序；`shape_box_fields` 处理缺失 `m_Scale`/缺 `y` 边界并补单测 |
| LOW | 测试覆盖不足 | 补齐旋转、非均匀缩放、多 prefab 混合、缺 Point_Root、`alphaSource` 兼容等用例 |

## 四、验证结果与部署

### 自动化验证

- `python -m unittest discover -s tools/asset_pipeline/tests -t .`：**73 passed**
- `npm run typecheck`：通过
- `npm test`：**50 个回归脚本全部通过**（含新增 `_regress/119_回归_颜色模块门控.ts`，覆盖 `alphaSource='disabled'`/`constant`/`colorModule` 与 TwoColors mode=2）
- golden 对比：
  - `Freesia_S6`：`summary ok=True`，`config diffs=0`，粒子 18/18 无 diff
  - `Asuna_S9`：`config diffs=0`；仅保留已知 P1/P2 Spine 源骨架位置/缩放差异（非本轮引入）
  - `Asuna_S8` / `Asuna_S9` / `Freesia_S6`：重新生成后的 `config.json` 与修复前逐字节一致
  - `Colcher_S2`：`huaban*` 输出 `alphaSource='disabled'`；外发光/闪点/动作粒子 `localScale=30`
- 实际浏览器验证：
  - Colcher 花朵区域连续 2 秒截图像素均值标准差：`[0.387, 0.302, 0.370]`（RGB），无闪烁
  - 5 套页面在本地服务器加载：0 JS 错误、0 HTTP 4xx/5xx

### 本地部署

- 输出目录：`build/wallpapers/{Asuna_S9,Asuna_S8,Freesia_S6,Colcher_S2,Akaset_S4}`
- 本地静态服务器：`python work/serve_wallpapers.py 8830 build/wallpapers`（`http://127.0.0.1:8830/`）
- 画廊索引：`http://127.0.0.1:8830/`（5 张卡片；`Akaset_S4` 为原有 `partial`：无 per-skin profile 警告/无独立 texture 层）
- 单独预览：`http://127.0.0.1:8830/Colcher_S2/index.html`
- `dist/bundle.js` 已同步至 `build/_shell/bundle.js` 及 5 套工程 `bundle.js`，SHA-1 均为 `e6638ca1f4bafbd9440d231cfdc58a74dae34b1c`

## 五、遗留问题（本次不处理）

> **人物动作触发时粒子效果仍与游戏存在不一致。**

- 当前数据侧已经完成：动作特效 prefab 解码、按实体 `Point_Root` 挂载、Local 30×、TwoColors 二选一、Shape `m_Scale`、移除旧的 Colcher 手调 override；位置/尺寸/颜色来源已改为原始 prefab 数据。
- 但用户验收反馈：动作触发时的**最终视觉表现**仍与游戏内存在差异，具体表现/原因尚未定位（可能涉及动作触发时序、特效实例生命周期、材质/混合方式、游戏运行时额外效果等）。
- 按用户要求**本次不再继续处理**，记录为已知遗留项。后续若要继续，应结合游戏内实际动作触发录屏逐帧对照；注意官方皮肤宣传片里的 3D 蝴蝶粒子是宣传片独有效果，不是游戏内实际特效，不能作为游戏内动作粒子的对照基准。
