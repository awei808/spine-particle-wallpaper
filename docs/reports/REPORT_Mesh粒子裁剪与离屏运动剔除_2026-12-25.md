# Mesh 粒子裁剪与离屏运动剔除修复（2026-12-25）

本轮修复两个既有粒子问题并重新部署本地验收服务器：

1. `Asuna_S6`「虹光子弹」烟雾/流线被设计画幅裁切（所有 `renderMode=4` Mesh 粒子被无条件
   `clipToDesignFrame=true`）；
2. `Benten_S2`「魔术师登场」星星/气球从视口下方缓慢上升，但离屏剔除包围盒未计入速度位移，
   系统在首次发射前就被 Pause 冻结。

## 1. Asuna_S6 / Mesh 粒子设计画幅裁剪

### 根因

`packages/spine-particle-runtime/spine_particle_decoder/particle.py` 在解码粒子时对
`renderMode == 4`（Mesh）无条件写入 `model["clipToDesignFrame"] = True`。这条规则原本只
为 `Asuna_S9` 的 `yun` 云层而加，实际影响 110 套 `build/fixed-wallpapers` 中 38 套皮肤的 107 个
Mesh 粒子：`Asuna_S6` 烟雾/流线 `particle2_2`（`FX_ZC_Noise004.png` + `FX_mask04.png`，
Mesh `FX_Model_smoke09`）在 16:9 按宽取景下超出 1700×750 设计画幅的顶部/底部被硬 discard，
形成直线边界。旧 `build/fixed-wallpapers/Asuna_S6` 配置相同，属管线既有行为。

### 修复

- `packages/spine-particle-runtime/spine_particle_decoder/particle.py`：删除
  `render_mode == 4` 的无条件 `clipToDesignFrame` 写入（保留 `render_mode` meta）。
- `tools/asset_pipeline/profiles/overrides/Asuna_S9.json`：在
  `calibration.particleOverrides` 中为 `yun` 显式声明 `clipToDesignFrame: true`，只保留真正
  需要还原原游戏画幅裁剪的云层。
- `tools/asset_pipeline/__init__.py`：`PIPELINE_VERSION` `p1.2 → p1.3`，使旧解包缓存在后续
  `batch/unpack` 时自动失效重解。
- `tools/asset_pipeline/tests/test_p1_decode.py`：补充 `particleOverrides` 可显式写入
  `clipToDesignFrame` 的断言。

### 验证

- 重新生成 `Asuna_S6` 后与备份配置逐字段 diff：唯一差异为
  `.meshes[19].clipToDesignFrame: -True`（`particle2_2`）。
- 当前 23 套本地部署工程全量扫描：仅 `Asuna_S9` 的 `yun` 仍为
  `clipToDesignFrame: true`，其余工程没有该字段。
- 本地服务器 `http://127.0.0.1:8868/assets/config.json` 中 `particle2_2` 已无
  `clipToDesignFrame`（`renderMode` 仍为 4），运行时 `uClipOn` 走缺省 `0` 分支。

## 2. Benten_S2 / 离屏剔除运动位移

### 根因

`ParticleAnimator.isVisible()` 的静态包围盒只包含发射形状范围 + `startSize`/`sizeModule`
渲染尺寸（`shapeExtX/Y`）。`Benten_S2` 的 `star`/`qiqiu` 发射器位于视口下方约
`y=-1821`（z=-1490/-1500），但 `VelocityModule.enabled=true, y=1.0`（本地单位/秒）、
寿命 60s，粒子在寿命内会持续上升进入画面。旧判定在首帧就认为系统离屏，配合
`cullingMode=0 Automatic` + `looping=true` 被 Pause，永远不发射。

### 修复

`packages/spine-particle-runtime/src/ParticleAnimator.ts`：

- 构造期按粒子最大寿命估算各运动模块的最大可能位移 `motionExtX/Y`（世界单位）：
  - `startSpeed`；
  - `Velocity over Lifetime`（x/y/z）；
  - `Force over Lifetime`（x/y/z）；
  - `GravityModifier`（只乘 `unitScale`，按 y 方向）；
  - `NoiseModule`（有效强度 × `positionAmount` × `gain`，curl 幅值取保守上界）；
  - `InheritVelocity`；
  - `Orbital/Radial`（轨道中心偏移 + 径向增长）。
- `isVisible()` 的发射器静态包围盒改用 `shapeExtX + motionExtX` / `shapeExtY + motionExtY`；
  没有运动模块的静态系统 `motionExt=0`，保持原剔除语义。
- `getSnapshot()` 增加诊断字段 `cullExtent` / `motionExtent`。

### 验证

- `_regress/132_回归_离屏剔除可见包围盒.ts` 新增 5 组用例（共 9 项全部通过）：
  `startSpeed` 上升、`VelocityModule` 上升、`GravityModifier` 下落、`NoiseModule` 位置推力
  不被误剔除；远离视口的小运动系统仍 Pause。原 4 项（大 startSize / 旋转形状 / Mesh /
  静态远离视口）保持通过。
- 真实 `Benten_S2` 配置在模拟视口 `bottom=-983, top=983` 下：`star`/`qiqiu` 首帧不再
  `cullingPaused`，45s 后各有 5 颗粒子，y 坐标覆盖画面内位置。
- 本地服务器 `http://127.0.0.1:8870/` 实测（探针开启、`__WB_FX__.step(1/30, 1350)` 快进
  45s）：`star` / `qiqiu` 均 `cullingPaused=false`、`count=5`、`systemTime≈45.1s`，页面无
  JS 错误。

## 3. 重新生成与本地部署

- 备份旧部署：`work/backups/2026-12-25_pre_meshclip_cull/wallpapers/`（本地 ignored）。
- 用 `tools/asset_pipeline/cli.py batch --refresh-extracted --root <资源目录> --ffmpeg <ffmpeg> --ts`
  重新解包并生成 10 套受影响/相关工程：
  `Asuna_S6`、`Andrea_S2`、`Clotho_S2`、`Colcher_S3`、`Freesia_S5`、`Lilyiro_S3`、
  `Lilyiro_S5`、`Akaset_S4`、`Benten_S2`、`Asuna_S9`。
  - `Asuna_S6` / `Andrea_S2` / `Clotho_S2` / `Colcher_S3` / `Freesia_S5` / `Benten_S2`：
    配置 diff 仅为去掉 Mesh `clipToDesignFrame`（`Benten_S2` 无 diff）；
  - `Lilyiro_S3` / `Lilyiro_S5` / `Akaset_S4` / `Asuna_S9` 的旧缓存来自 p1.0/p1.1，
    重解同时补齐了后续管线已落地的 `uv.wrap` / `textureWrap` / `maskWrap` 解码结果；
  - `Asuna_S9` 的 `yun` 仍保留 `clipToDesignFrame: true`。
- 最终引擎 bundle：`dist/bundle.js` sha256
  `a072a85e2dd772524774ee4109ab5f16bd1c112f296f5b56fea101e4db9acb49`（1,136,399 bytes）。
  已同步到 `build/wallpapers/` 全部 23 套工程的 `bundle.js` / `bundle.js.map` /
  `engine-manifest.json` / `project_manifest.json`；23 个端口返回的 `bundle.js` 哈希均一致。
- 本地验收服务器 `work/serve_deploy.py` 持续服务：画廊
  <http://127.0.0.1:8830/>；23 套壁纸端口仍为 8831–8843、8864–8873，其中本问题相关
  `Asuna_S6` 为 8868、`Benten_S2` 为 8870。服务器从磁盘读取文件，无需重启。
- 说明：`build/fixed-wallpapers/` 110 套历史归档未在本轮重建（本地服务器不服务它）；
  后续用 `p1.3` 管线重新运行受影响皮肤时会自动去掉错误裁剪，并应用新 bundle。

## 4. 回归与检查

- `npm run typecheck`：通过。
- `npm test`：68 / 68 个回归脚本通过（含更新后的 132 与 138；138 A3 顺带排除独立探针入口
  `src/zOffsetProbe.ts` 的预期 `zOffset` 切换赋值，避免静态扫描误报）。
- `python -m unittest discover tools/asset_pipeline/tests`：234 tests OK。
- `packages/spine-particle-runtime` Python 测试：5 tests OK。
- 重新生成后全部工程 `validate --ts`（含 `validateEvents.ts --strict` / `voiceManifest.ts`）通过。

## 5. 后续（2026-12-25）：整体删除离屏剔除

用户确认后，`ParticleAnimator` 的离屏剔除已**整体移除**（并非保留运动上界修正）：

- 删除了 `CATCHUP_MAX_SEC`、`shapeExtentWorld` / `curveMaxAbsValue` 辅助函数、
  `cullingMode` 分支、`PauseAndCatchup` 发射器历史重放、`isVisible()`、
  `effectiveCullingMode()`、`resetCullHistory()`、`cullHist` / `catchupAcc` /
  `cullingPaused` / `shapeExt` / `motionExt` 等字段与逻辑；
- `ParticleAnimator.update()` 现在无条件执行 `runStepWithBudget`，所有粒子系统始终模拟；
- 配置里的 `cullingMode` 仍被解码并保留在 `getSnapshot().cullingMode`（以及恒为
  `false` / `0` 的兼容字段 `cullingPaused` / `catchupSec`）用于兼容旧工程与验收脚本，
  但不再影响任何行为；
- `_regress/123`、`126`、`127`、`132` 已按“始终模拟”更新，其中 `132` 明确断言
  `cullingMode=0/1/2/3` 离屏均连续模拟、`ParticleAnimator.prototype` 不再有
  `isVisible` / `effectiveCullingMode`；`docs/TODO.md`、`_regress/README.md` 同步更新。
- 最终构建：`dist/bundle.js` sha256
  `faa8a1f19bf22750c28eb4c336f63d0ac28b3586d945603d09c541644b1aab93`（1,128,236 bytes），
  已同步到 `build/wallpapers/` 全部 23 套工程的 `bundle.js` / `bundle.js.map` /
  `engine-manifest.json` / `project_manifest.json`，23 个本地服务端口哈希一致。
- 本地实测（Playwright，1600×900）：`Benten_S2` 与 `Aurora_S3` 所有系统
  `cullingPaused=false`；`Benten_S2` 快进 45s 后 `star` / `qiqiu` 各有 5 颗粒子；
  `Aurora_S3` 原被暂停的 `flow01` / `flow02` / `flow03` / `flow03 (1)` 也持续模拟；
  两页均无 JS 错误。
- 回归/检查：`npm test` 68/68 通过、`npm run typecheck` 通过、
  `tools/asset_pipeline/tests` 234 tests OK、粒子解码测试 5 tests OK。


## 6. 后续（2026-12-26）：Asuna_S6 烟雾 `_mask02` 与有限 Mesh 边界延展

用户刷新后反馈 Asuna_S6 `particle2_2` 烟雾仍像被“框”限制在右侧红线左边。排查确认
`clipToDesignFrame` 已经彻底移除（服务端配置无该字段），随后定位到两个独立问题：

### 6.1 `_mask02` 第二遮罩槽缺失（解码器 + 运行时）

反编译 `FX_qqc/UVliudong_Blended02` / `FX_qqc/UVliudong` 的 GLSL 确认材质还采样 `_mask02`：

- 顶点 UV：`(in_TEXCOORD0 + (_Mask_U, _Mask_V) * time) * _mask02_ST.xy + _mask02_ST.zw`；
- `UVliudong_Blended02`：`_mask02.x` **只乘 alpha**（rgb 不乘）；
- `UVliudong`（加色）：`_mask02.x` 乘在预乘完成后的 rgb 上，alpha 恒 1；
- `_mask02` 槽有自己的 wrap（`Texture2D.m_TextureSettings`）。

旧解码器/运行时完全忽略该槽。Asuna_S6 的材质 `FX_M_Asuna_S6_03`（`FX_ZC_Noise004` +
`FX_mask04` + `_mask02=FX_ZC_Noise01`，`_mask02_ST=[0.5,3.0]`，`_Mask_U=-1`）因此烟雾一直偏实、
偏亮且缺少斑驳遮罩。全量扫描 23 套部署工程，使用 `_mask02` 的还涉及 `Akaset_S4`（`glow02`）与
`AmaneInori_S2`（`glow02` / `glow03`，材质 `FX_Material_Minerdwen_S2_05`）。

修复：

- `material.py`：按 shader 声明提取 `_mask02` 槽、`_mask02_ST`、`_Mask_U/_Mask_V`；
- `particle.py`：输出可选字段 `mask02FileName` / `mask02UvScale` / `mask02UvOffset` /
  `mask02Wrap` / `mask02DriftX` / `mask02DriftY`，meta 带 `mask02_texture`；
- `scene_model.py` / `we_projector.py` / `validate/*`：资源导出、白名单与校验补 `mask02*`；
- `ParticleAnimator.ts`：按需创建 `aMask02Uv` 属性（`(baseUV + drift*time) * ST.xy + ST.zw`），
  接 `uMask02` / `uHasMask02` uniform 与采样器 wrap；Blended02 只乘 alpha、加色路径乘 rgb；
- `src/index.ts`：加载 `mask02FileName` 贴图并传入 `ParticleAnimator`；旧工程无该字段时着色器/属性
  完全不出现 `uMask02`，逐位不变；
- `PIPELINE_VERSION` `p1.3 → p1.4`；重新生成 `Asuna_S6`、`Akaset_S4`、`AmaneInori_S2`
  （三套均导出 `FX_ZC_Noise01.png`）。

### 6.2 源网格有限边界与 `meshExtendU`

补齐 `_mask02` 后斜切边仍在：`FX_Model_smoke09` 是规则 `13×7` UV 网格（91 顶点 / 432 索引），
其 **U=1 边界**是一条直线；`particle2_2` 的缩放/旋转把该边投到画面右侧，正好与用户画的红线
重合（Unity 2022.3.62f2 `BakeMesh` 探针也核对了 `startSize=20` / 节点四元数 / Local 缩放的
顶点朝向与尺寸口径，未发现可改变该斜线方程的变换错误）。因此：

- `packages/spine-particle-runtime/src/ParticleAnimator.ts` 新增可选 `meshExtendU`：
  仅在规则 `nU×nV` UV 网格上，按网格最后两列线性外推额外 U 列（沿用原网格第一格的三角形绕序），
  UV 的 U 继续增长、纹理/`_mask02` 走 repeat 采样；非规则网格忽略并告警；`meshExtendU` 缺省时
  网格逐位不变；
- `profiles.py` 为生成候选 profile 增加按皮肤的确定性 `particleOverrides`：
  `Asuna_S6.particle2_2.meshExtendU = 0.5`（13→19 列，91→133 顶点，432→648 索引，
  U 延至 1.5），使滚动烟雾延伸至画面右侧画外，消除可见直切边；
- `scene_model.py` 修正重名粒子在加 `_2/_3` 后缀**之后**再次应用 `particleOverrides`，
  使 `particle2_2` 能被正确命中；
- 该延展是显式 profile 覆盖的视觉延展（Unity 源网格本身仍止于 U=1）；若要求严格 Unity 原始
  几何边界，可单独撤掉 `meshExtendU`，`_mask02` 修复保持不变。

### 6.3 验证与部署

- `_regress/139_回归_mask02第二遮罩.ts`：覆盖 `_mask02` UV/ST/wrap/漂移、Blended02 与加色的
  乘法通道、空槽回退旧路径，以及 `meshExtendU` 网格延展/非规则回退（14 项全通过）。
- `npm run typecheck` 通过；`npm test` **69 / 69** 个回归脚本通过；`tools/asset_pipeline/tests`
  **238 tests OK**；粒子解码测试 **7 tests OK**。
- 重新生成并本地部署 3 套：`Asuna_S6`（`_mask02` + `meshExtendU=0.5`）、`Akaset_S4` 与
  `AmaneInori_S2`（`_mask02`）；`Asuna_S6` 缩略图已重建，服务端配置已确认含
  `mask02FileName=FX_ZC_Noise01.png` / `mask02UvScale=[0.5,3]` / `mask02DriftX=-1` /
  `meshExtendU=0.5` 且无 `clipToDesignFrame`。
- 最终 bundle sha256：`9dcca22a58f365298b9374554d27408e3b6f2fddb440127afc27b9de37bb1b90`
  （1,132,457 bytes），已同步到全部 23 套 `build/wallpapers`；本地服务器 8868 实测
  `particle2_2` 顶点数 648、无 JS 错误，隔离烟雾截图右侧直切边消失。
