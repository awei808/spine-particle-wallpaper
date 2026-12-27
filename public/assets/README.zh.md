## 把 spine 项目文件放进这个文件夹

举例来说，假设你的动画项目叫做`Big_head`. 那么，Spine 引擎会导出至少三个项目。

- Big_head.altas
- Big_head.png
- Big_head.skel

or

- Big_head.altas
- Big_head.png
- Big_head.json

把这三个文件放进这个文件夹里，和这个 README 文件在同一个等级，不需要创建额外的文件夹。

## 在这个文件夹里创建一个 config.json

### 模板

```
{
  "width": <number>, // 画布的宽度
  "height": <number>, // 画布的高度
  "meshes": [ // 这是一个数组类型。当你需要多个动画叠加。比如说，一个是背景，一个是人物
    {
      "type": "spine", // spine动画
      "skeletonFileName": <string>, // 骨骼文件名称，扩展名是".skel"
      "jsonFileName": <string>, // 骨骼文件名称，扩展名是".json"
      "atlasFileName": <string>, // 皮肤配置文件名称，扩展名是".atlas"
      "animationName": <string>, // 动画名称
      "scale": <number>, // 动画的大小，通常来说值是 1
      "position": { // 画布的位置
        "x": <number>,
        "y": <number>,
        "z": <a negative number> // 注意：镜头的位置在 (0,0,0), 所以z轴的坐标应该是复数
      },
      "cursorFollow": { // 如果没有光标跟踪动画，那么可以移除这部分
        "animationName": <string>, // 光标跟踪动画名称
        "boneName": <string>, // 当光标移动的时候，骨骼会和光标一起移动。把骨骼名称放这里
        "maxFollowDistance": <number> // 光标跟踪最大距离
      },
      "cursorPress": {// 如果没有按住光标跟踪动画，那么可以移除这部分
        "animationName": <string>, // 按住光标跟踪动画名称
        "boneName": <string>, // 如果光标按住了并且移动，那么骨骼会和光标一起移动。把骨骼名称放这里
        "maxFollowDistance": <number> // 光标跟踪最大距离
      }
    }
  ]
}
```

备注：

- skeletonFileName 和 jsonFileName 提供一个就可以。如果提供了 skeletonFileName 值，那么 jsonFileName 项就可以留空或者直接删掉。反之亦然。

#### 例子:

我们假设你的动画项目叫做`Big_head`。并且，这个动画包含了`Road_background`项目作为背景动画。
同时，用户也可以用光标来控制`Big_head`的方向，骨骼的名称是`Move_Head`。

那么，你的配置文件大概会是这个样子:

```
{
  "width": 2048,
  "height": 2048,
  "meshes": [
    {
      "type": "spine",
      "skeletonFileName": "Road_background.skel",
      "atlasFileName": "Road_background.atlas",
      "animationName": "Idle_Default",
      "scale": 1,
      "position": {
        "x": 0,
        "y": 0,
        "z": -1200
      }
    },
    {
      "type": "spine",
      "skeletonFileName": "Big_head.skel",
      "atlasFileName": "Big_head.atlas",
      "animationName": "Idle_Default",
      "scale": 1,
      "position": {
        "x": 0,
        "y": 0,
        "z": -1000
      },
      "cursorFollow": {
        "animationName": "Animation_123",
        "boneName": "Move_Head",
        "maxFollowDistance": 100
      }
    },
  ]
}

```

## 纹理动画类型

`meshes` 数组也可以包含纹理动画或者静态图片

### 模板

```
{
  "type": "texture", // 纹理动画或者静态图片，请填 "texture"
  "scale": <number>, // 动画的大小， 默认是 1
  "position": { // 动画的位置
    "x": <number>,
    "y": <number>,
    "z": <a negative number> // 注意：镜头的位置在 (0,0,0), 所以z轴的坐标应该是复数
  },
  "width": <number>, // 显示宽度
  "height": <number>, // 显示高度
  "textureFileName": <string>, // 纹理文件名字
  "tilesHorizontal": <number>, // 横着动画帧的数量
  "tilesVertical": <number>, // 竖着动画帧的数量
  "numTiles": <number>, // 总共动画帧的数量
  "tileDisplayDuration": <number> // 每一帧播放多久
}
```

备注：如果要显示一张静态图片，那么 `tileDisplayDuration` 的值是 0。

## 视频类型

`meshes` 数组也可以包含视频动画

### 模板

```
{
  "type": "video", // 视频类型，请填 "video"
  "scale": <number>, // 视频大小， 默认是 1
  "position": { // 视频的位置
    "x": <number>,
    "y": <number>,
    "z": <a negative number> // 注意：镜头的位置在 (0,0,0), 所以z轴的坐标应该是复数
  },
  "width": <number>, // 显示宽度
  "height": <number>, // 显示高度
  "videoFileName": <string>, // 视频文件名称
}
```

## 投影模式

`config.json` 顶层的 `projection` 选择场景相机模型：

- `"perspective"`（缺省）：现有 `PerspectiveCamera` + `fov` + 逐层 `s(z)` 取景；不写该键或写
  `"perspective"` 与旧配置逐位相同。
- `"orthographic"`：对齐游戏 `MainCity` 的 `Main Camera` 的正交相机。所有深度层共用同一个常数
  `s = 2·|base.z|·tan(fov/2)/designHeight`（世界单位 / 设计像素）。现有 config 世界坐标无需改动：
  引擎运行期以相机轴为锚补偿每个 2D 层（位置 `p' = cam + (p − cam) · k`、尺寸 ×
  `k = |base.z| / |z|`；z 不变，只决定绘制顺序 / 深度），resize 时自动同步锚点，因此构图与透视
  逐点一致（只去掉近大远小）。该模式下 `fov` 不是相机视角，只作为既有 config 世界坐标的标定来源
  （改它会改变 `s` 与可见世界矩形，但设计 `viewRect` 不变）；`fitAspect` / `fitAdaptive` /
  `frameRect` / `cameraX` / `dpr` 照常生效。

管线（`tools/asset_pipeline`）生成的工程自 2026-12-27 起默认写 `"projection": "orthographic"`；
手工维护 / 未写该键的 `config.json` 缺省仍为 `"perspective"`（管线生成的工程若需透视，在
profile 的 `config.projection` 显式写 `"perspective"`）。

注：管线粒子的世界单位基线（UI form 路径）为 **37.5 设计 px / 世界单位**（`scalingMode=Local`
的 `localScale` 与 `gravityUnitScale`），来源为 `base.apk` `level0/UICamera` 正交 size 10 +
`mainui.prefab` CanvasScaler 750（`world_units_per_prefab_unit = 0.0266667`）；MainCity
`Main Camera` 场景路径（`0.1 / 10`）仅场景世界层元数据，旧默认 30 已被证伪（仅旧缓存
`scene.json` 兼容）。该基线与上方的引擎投影常数 `s` 相互独立；详见
`docs/design/PLAN_基础设定与游戏对齐_2026-12-27.md` §4。

修改 `config.json` 后重载生效（没有面板开关）。字段与数学：
`docs/design/PLAN_基础设定与游戏对齐_2026-12-27.md`。

## 触摸反馈模式

`subtitle.touchFeedbackMode` 决定动作正在播放时，再点击热区怎么处理：

- `"legacy"`（缺省）：正在播触摸动作时点击被忽略；正在播问候/闲聊（`greet` / `standby`）时
  点击会打断并改播新的触摸动作。
- `"immediate"`：无论正在播什么，点击都打断并立刻播新的。
- `"queue"`：点击排到当前动作之后（1 槽待播；`single` 模型走 Spine 轨道队列）。
- `"none"`：忙碌时点击什么也不做。
- `"game"`：游戏状态机（2026-12-27 新增）。正在播 `touch` 或 `greet` 时点击**忽略**（计一次
  skipped）；正在播 `standby` 时点击**立即替换**（`replace` 下即 `setAnimation(0, …, false)` +
  `mixIn`）；空闲时播放；**从不排队**。自动来源（greet / standby / 纯台词事件）规则不变
  （忙碌即 reject）。`"game"` 仅支持 `spine.trackModel: "replace"`；配 `"overlay"` / `"single"`
  时一次性 warn 并回退 `"legacy"`（不静默）。

手工维护、不写该字段的 `config.json` 保持旧 `"legacy"` 行为。管线（`tools/asset_pipeline`）
生成的工程自 2026-12-27 起默认写 `"spine": {"trackModel": "replace"}` 且
`subtitle.touchFeedbackMode: "game"`（在 profile 的 `config` 里显式写可覆盖回旧值）。

## Spine 轨道 / 混合

可选的顶层 `spine` 块控制 Spine 轨道模型与淡入淡出时长：

- `trackModel`：`"overlay"`（缺省）动作叠加在 track 2、track 0 保持 idle；`"single"` 用
  `addAnimation(0, ...)` 排到 track 0 当前项之后；`"replace"` 用 `setAnimation(0, action, false)` + `mixIn`
  立即替换 track 0（游戏单轨道模型）。启用 `idleSequence` 时始终强制 `"single"`。
- `mixIn` / `mixOut`：淡入 / 淡出时长（秒，`>= 0`；`0` = 硬切）。两者各自独立解析，优先级：
  显式 `spine.mixIn` / `spine.mixOut` > 骨架 / 状态 `defaultMix` > legacy `0.25`。`overlay` 模式下，
  显式 `spine.mixIn` 或骨架/状态 `defaultMix > 0` 时用 `TrackEntry.alpha` 0→1 斜坡做进入淡入
  （挂在 `state.update(delta)` 上推进，WE 暂停时同步冻结；淡入期间 `mixBlend = first`、结束恢复
  `setup`；`mixDuration` 仍写入供排队接力项原生混合）；未配置 / 骨架无 `defaultMix` 时保持旧行为
  （不装斜坡、`alpha = 1`、`mixBlend = setup`、进入不写 `mixDuration`）；`mixIn = 0` 为硬切
  （无斜坡、`mixDuration = 0`）。

| `trackModel`      | 起始                                     | 轨道 | 进入混合                                         |
| ----------------- | ---------------------------------------- | ---- | ------------------------------------------------ |
| `"overlay"`（缺省） | 立即 `addAnimation(2, ...)` 叠加在 idle 上 | 2    | 显式 `spine.mixIn` / 骨架 `defaultMix > 0` 时 alpha 0→1 斜坡，否则 0 |
| `"single"`        | 排到 track 0 当前项之后                  | 0    | 总是写 `mixIn`                                    |
| `"replace"`       | 立即 `setAnimation(0, action, false)` 替换 | 0    | 总是写 `mixIn`                                    |

已知边界：`AttachmentTimeline` / `DrawOrderTimeline` 不按 alpha 插值（淡入期间仍离散切换）；
斜坡未乘 `state.timeScale`（当前恒 1）。

不写整个 `spine` 块即保持旧行为；修改后重载 `config.json` 生效（无面板开关）。管线生成的工程
默认 `spine.trackModel: "replace"` + `subtitle.touchFeedbackMode: "game"`（模板 + `setdefault`；
显式 profile / template 值优先，旧缓存 `scene.json` 重新投影同样带默认）。模板**不写**
`mixIn` / `mixOut`：它们来自皮肤 SDA 的 `defaultMix`，由 `apply_spine_mix` 写入；旧缓存
`scene.json` 无 `spineMix` 时二者缺省（引擎回退 0.25），需 `unpack --force`（或
`batch --refresh-extracted`）重新解包后才拿到 SDA 的 0.2。详见
`docs/design/PLAN_基础设定与游戏对齐_2026-12-27.md`。
