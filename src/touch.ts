/**
 * @license
 * Spine Wallpaper Engine. This is a Spine animation player for wallpaper engine.
 * Copyright (C) 2023 Spicy Wolf
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * 触摸 / 待机 / 问候的**动作播放控制器**。
 *
 * 需求（由用户明确）：
 *   - 角色处于 **idle** 状态时，点击 → 随机播一条触摸动作
 *   - 动作播完 → 自动回到 idle
 *   - **队列容量 1**：同一时间只能有一个动作在播
 *   - 空闲 25 秒 → 播一条休闲待机；首次打开 / 回到桌面 → 播一条按时段的问候
 *   - 每条动作都带**字幕**（见 `dialogue.ts` / `voiceBubble.ts`）——
 *     动作、字幕取自**同一条念白**，所以永远不会出现"动作配错台词"
 *   - 热区 = `config.json` 的 `touch.zones`；**暂不做"哪个区播哪个动作"的绑定**，
 *     S9 的 prefab 里只有 1 个无后缀 `SoulSpineHitArea`，解包侧没有绑定信息
 *     （用户 2026-09-17 定：任意区命中 → 随机选一条；2026-09-20 沿用）
 *     ★ 2026-10-17 补充：热区**可自定义**（增删改都在 config 的 `touch.zones`），
 *     且**重叠时按裁决出唯一一条**（`enabled → priority → 面积 → 下标`），
 *     不再"数组里靠前的吃掉点击"。判据与校验都在 `touchZones.ts`。
 *
 * 为什么不用模板自带的 `cursorPress`（读了源码后否掉）：
 *   1. `SpineAnimator.ts` 里是 `setAnimation(TRACK_NUM, name, [loop]=true)`
 *      —— loop **写死为 true**，动作会一直循环，回不了 idle。
 *   2. 它没有状态判断（不管当前是否 idle 都切），也没有队列概念（直接打断）。
 *   3. 它会每帧改写 `boneName` 骨骼的 x/y（实测位移会存活），会平白多出一个被拽偏的骨骼。
 *
 * ## ★ `touchFeedbackMode`：**正在播动作时**用户点击该怎么处理（2026-10-08 新增）
 *
 * | 模式 | 正在播 touch | 正在播 greet | 正在播 standby |
 * |---|---|---|---|
 * | `'legacy'`（**缺省**） | 忽略（计一次 skipped） | 打断并立刻播新的 | 打断并立刻播新的 |
 * | `'immediate'` | 打断并立刻播新的 | 打断并立刻播新的 | 打断并立刻播新的 |
 * | `'queue'` | 排到当前这条之后播 | 排到当前这条之后播 | 排到当前这条之后播 |
 * | `'none'` | 无反馈 | 无反馈 | 无反馈 |
 * | `'game'` | **忽略**（计一次 skipped） | **忽略**（计一次 skipped） | **立即替换**（不排队） |
 *
 * ⚠️ 缺省档是 `'legacy'` = **改动前的原规则表** ⇒ 本字段是纯新增能力，
 *   升级不改变任何既有观感。`'immediate'` 才与改动前有差别（"触摸播动期间再点"那一格
 *   由忽略变成打断重播，依据是本文件顶部那句用户原话：**"用户点一下没反应会以为壁纸卡了"**）。
 *
 * ## ★ `'game'` 档（2026-12-27，游戏状态机对齐）
 *
 * 逆向证实《灵魂潮汐》`SoulSpineCell.lua` 的 `curState` 门控（`ClickBehavior` 点击动作
 * 播放中 / `GreetingsBehavior` 问候播放中时点击**直接丢弃**；`ActiveBehavior` 待机动作
 * 播放中点击**立即替换**；热区点击仅 `IdleBehavior` 接受；**从不排队**）。`'game'` 档
 * 按这条规则表实现：
 *   - 正在播 `touch` 类动作 → `skip`（计 `skippedCount`）
 *   - 正在播 `greet` 类动作 → `skip`
 *   - 正在播 `standby` 类动作（如 standby 通道的 chat）→ `play`（按当前 `trackModel`
 *     的「播放」语义；`replace` 下即 `setAnimation(0, …, false)` + `mixIn`）
 *   - 空闲 → `play`；自动来源（greet / standby / 纯台词事件）规则不变（忙碌即 reject）
 *   - **从不排队**（与 `queue` 无关；`pendingQueue` 不会收到条目）
 *
 * ⚠️ `'game'` **仅支持 `trackModel: 'replace'`**（目标组合）：`single` 的「播放」是
 *   `addAnimation` 排队（与"从不排队"矛盾），`overlay` 的「播放」是 track 2 叠加
 *   （不是游戏单轨道语义）⇒ `resolveTouchFeedbackMode()` 对这两种组合一次性 warn 并
 *   **回退 `'legacy'`**，不静默。（`idleSequence` 接管 track 0 时 `resolveTrackModel`
 *   已先强制 `'single'`，因此同样落到该回退。）
 *   四种 `legacy` / `immediate` / `queue` / `none` 与三种 `trackModel` 的组合保持原表不变。
 *
 * ## ★ 两种播放模式（`options.queueTrack` 决定，2026-09-27）
 *
 * | 模式 | 何时 | 怎么播 | 播完 |
 * |---|---|---|---|
 * | **叠加**（默认，`queueTrack == null`） | 未启用常驻序列（track 0 是 idle 循环） | `addAnimation(2, name, false, 0)`，占 **track 2** | `clearTrack(2)`，露出 track 0 的 idle |
 * | **排队**（`queueTrack === 0`） | index.ts 检测到序列接管了 track 0 | `addAnimation(0, name, false, 0)`，排到 **track 0 队尾**，等当前常驻动作播完自动接上 | 不能 `clearTrack(0)`（会把序列一起清掉）⇒ 回调 `onActionFinished` 让序列 `resume()` |
 *
 * ⇒ **`touchFeedbackMode:'queue'` 在两种模式下走的是两套实现**：排队模式直接复用
 *   spine 自己的 track 队列（`addAnimation` 天然排在后面）；叠加模式没有那套队列，
 *   由本模块用一个容量 1 的待播槽实现（`pendingQueue`，见 `TOUCH_QUEUE_MAX`）。
 *
 * ⇒ **`touchFeedbackMode:'immediate'` 同理没有新代码**：叠加模式走
 *   `clearActive()` + `addAnimation`（= 立刻接手），排队模式仍是 `addAnimation`
 *   （= 接在当前这条之后）—— **与改动前一字不差的同一条路径**，
 *   唯一的差别是"这次点击不再被提前 return 掉"（详见 `playAction` 的注释）。
 *
 * ## ★ 轨道模型配置（2026-12-27，TODO §1.8 #4；2026-12-27 追加 `replace`）
 *
 * 配置入口是 `config.json` 顶层的 `spine.trackModel`（`'overlay' | 'single' | 'replace'`）：
 *   - `'overlay'`（**缺省** = 现状）：动作叠加在 track 2；
 *   - `'single'`：动作用 `addAnimation(0, …)` 排在 track 0 队尾顺序播放（上表的「排队」）；
 *   - `'replace'`：动作用 `setAnimation(0, name, false)` **立即替换** track 0 当前项，
 *     `TrackEntry.mixDuration = mixIn`（游戏 `SkeletonAnimation.AnimationState.SetAnimation`
 *     等价的单轨道模型；不含队列等待，打断即再次替换）。
 *   - `idleSequence` 接管 track 0 时**强制 `'single'`**（旧行为；`overlay` 会让 track 2 的
 *     ColorTimeline 压掉序列的 slot 透明度，见下节；`replace` 会与序列的
 *     `complete`/`resume`/让位机制冲突，见 `resolveTrackModel`）。
 *
 * `options.trackModel` 是配置层入口的透传；`options.queueTrack` 保留为**旧式底层开关**
 * （直接传轨道号，等价于 `'single'`；不传/非数 = `'overlay'`）。两者冲突时以
 * `options.trackModel` 为准；`index.ts` 传解析后的 `trackModel`（并保留 `queueTrack: 0`
 * 给 `'single'` 的旧路径）。本模块不 import `idleSequence.ts`。
 *
 * `touchFeedbackMode` × `replace`（逐一定义，回归 144 / 148 有断言）：
 *   - `'legacy'`：正在播触摸 ⇒ skip；正在播 greet/standby ⇒ play（= 替换为新动作 + mixIn）；
 *   - `'immediate'`：任何正在播的动作 ⇒ play（= 立即再次替换 + mixIn）；
 *   - `'queue'`：正在播 ⇒ 进控制器自己的 1 槽待播 `pendingQueue`（`addAnimation` 在
 *     `setAnimation` 下会被 `disposeNext` 丢掉，故不走 track 队列）；当前条 complete
 *     后 0ms 播放待播项；空闲时立即替换；
 *   - `'none'`：正在播 ⇒ skip（无反馈）；空闲时立即替换；
 *   - `'game'`：正在播 touch / greet ⇒ skip（计 `skippedCount`）；正在播 standby ⇒ 立即替换
 *     （`setAnimation(0, …, false)` + `mixIn`）；空闲 ⇒ 立即替换；从不排队。
 *     `'game'` 用于 `overlay` / `single` 时一次性 warn 并回退 `'legacy'`（见 `resolveTouchFeedbackMode`）。
 *
 * mix 时长（淡入 `mixIn` / 淡出 `mixOut`）同样由 config 驱动，优先级见
 * `resolveMixDuration()` 的注释（`config.spine` > 骨架 `defaultMix` > 旧版 0.25）。
 *
 * ### 为什么启用序列时必须排队（而不是继续叠加）
 *
 * 两条轨道同时播时，track 2 的 `ColorTimeline` 会**覆盖** track 0 设好的 slot 透明度：
 * 序列动作正把 `BUMIAN`、`YS` 这些特效层设成可见（alpha=1），触摸动作里它们的关键帧是 0
 * ⇒ 一叠加就被压成透明，"部件消失"（用户 2026-09-27 报的现象）。
 * 顺序播放时同一时刻只有一条轨道驱动骨架，从根上没有这个冲突。
 *
 * ### 排队模式的代价（用户已确认接受）
 *
 * **响应延迟 = 当前常驻动作的剩余时长**（实测最长 `greet` 11s）。
 * 用户点下去之后要等正在演的动作收尾，触摸动作才登场。
 *
 * ### 共通规则
 *
 *   - `addAnimation(..., [loop]=false, 0)` —— 播一次，不循环
 *   - 在 TrackEntry 上挂 `listener.complete` → 按上表收尾
 *     （叠加模式收尾 = `setEmptyAnimation(2, mixOut)`。
 *      2026-09-28 由 `clearTrack(2)` 改来，原因见 `TOUCH_MIX_OUT` 注释；
 *      旧注释担心的"`<empty>` 长期残留在 track 上"**实测不成立** ——
 *      混出走完后 `update()` 的正常清空条件（`next==null && mixingFrom==null`）会满足）
 *   - "是否 idle" = track 0 当前动画名是否为 `idle`（或序列里的动画名）
 *   - "队列容量 1" = 已有动作在排队 / 在播时不再响应新的点击；
 *     **但待机 / 问候可以被点击打断**（用户点一下没反应会以为壁纸卡了）
 *     —— 排队模式下"打断"自然退化为"排在它后面"（见 `trigger` 里的说明）
 *
 * 与前缀状态机的区别：不持久化任何"角色状态"变量，**直接读 track 0 的真实动画名**，
 * 避免探针/状态机的记忆与实际渲染不同步（这是模板 `cursorPress` 现有实现的隐患之一）。
 */

import * as threejsSpine from 'threejs-spine-3.8-runtime-es6';
import {
  DialogueEntry,
  SpineTrackModel,
  TouchFeedbackMode,
  TouchZoneConfig,
} from './config.type';
import { hitTestZonesDetailed, TouchZone, ZoneHit } from './touchZones';
/**
 * `eventKeyOf`：纯台词事件的 warn 去重要用它的 id 当键。
 *
 * ⚠️ 依赖方向安全：`eventModel.ts` 只依赖 `config.type.ts` / `conditions.ts`，
 * **不 import `touch.ts`**（已核对），因此不构成循环引用。
 */
import { eventKeyOf } from './eventModel';

/**
 * ⚠️ `TouchZone` 的**权威定义已迁到 `touchZones.ts`**（2026-10-17：热区有了自己的
 * 数据层）。这里 re-export 是为了不动既有 import（`probe.ts` / `touchZoneOverlay.ts`
 * 都从本文件拿）。两处指向同一个类型，不存在定义漂移。
 */
export type { TouchZone, ZoneHit };

/** 触摸动画占用的轨道号。模板的 cursorFollow/cursorPress 占 track 1。 */
export const TOUCH_TRACK = 2;

/**
 * `replace` 模型（单轨道立即替换）的目标轨道 = track 0（常驻轨道）。
 * 与游戏 `SkeletonAnimation.AnimationState.SetAnimation(0, …)` 同一口径；
 * `single` 排队模式的轨道号仍由 `options.queueTrack` 决定（缺省也是 0）。
 */
export const REPLACE_TRACK = 0;

/**
 * 动作收尾的**混合（淡出）时长**（秒）。**两种模式都用**（2026-09-28 起叠加模式也用）。
 *
 * ⚠️ 2026-12-27（TODO §1.8 #4）起它只是**旧版缺省回退值**：真正生效的是
 * `resolveMixDuration(config.spine.mixOut, 骨架 defaultMix, TOUCH_MIX_OUT)`。
 *
 * ## 排队模式
 * 触摸播完时 track 0 上挂着触摸动画的末帧，紧接着序列的 `setAnimation(0, 下一条)`
 * 接管 —— 两边姿态不一定接得上（触摸动作的收尾姿态与序列动作的起手姿态是两套），
 * 所以给一点淡入。
 *
 * ## 叠加模式（★ 2026-09-28 修正，推翻旧结论）
 *
 * 早先这里写着"用户已确认触摸动画与 idle 的首尾帧相同，硬切不跳帧"，
 * **该结论已被实测推翻**：那次比较的是"触摸动画**自己的**首帧 vs 末帧"，
 * 而屏幕上真正看到的是「触摸末帧」vs「idle **当前相位**」——前者固定，后者随
 * loop 动画的相位任意漂移，所以硬切必然跳。
 *
 * 实测（`_regress/61_诊断_动画通道与残留.ts`，骨骼世界位移口径，30fps）：
 *   - `clearTrack(2)` 硬切 ⇒ 收尾那一帧最大骨位移 **154.2** 单位；
 *   - idle 稳态帧间位移仅 **3.7** 单位 ⇒ 跳变是稳态的 **42 倍** ——
 *     正是用户报的"动完回待机，人物图层一帧突兀变化"；
 *   - 改用 `setEmptyAnimation(2, 0.25)` ⇒ 降到 **19.2** 单位。
 *
 * ★ 另有一个必须用 `setEmptyAnimation` 的理由：`clearTrack` 是**瞬间移除**，
 * 而 threejs-spine 的 `SkeletonMesh.update()` **从不 `setToSetupPose()`**
 * （`packages/threejs-spine-3.8-runtime-es6/threejs/src/SkeletonMesh.ts:114-121`
 * 只有 `state.update → state.apply → updateWorldTransform`）。
 * 于是「chat 有、idle 与触摸动作都没有」的通道会**永久停在 chat 末帧的值**
 * （实测 5 条：`Rotate@bone93/94`、`Scale@bone93`、`Color@slot:YS43/48`）
 * ⇒ 用户看到的"嘴型/部件卡住"。`setEmptyAnimation` 走 mix-out 路径，
 * 实测收尾后这 5 条**全部回到 setup pose**（未复位数 0/4）。
 */
/** 旧版硬编码的混合时长缺省值（秒）。优先级最低：config > 骨架 defaultMix > 本值 */
export const LEGACY_SPINE_MIX = 0.25;

export const TOUCH_MIX_OUT = LEGACY_SPINE_MIX;

/**
 * 进入触摸动画时的淡入时长（秒）。**排队模式使用**；叠加模式仅在显式配置
 * `spine.mixIn` 或骨架带 `defaultMix` 时使用（旧行为保持 0）。
 * 2026-12-27 起只是**旧版缺省回退值**：
 * `resolveMixDuration(config.spine.mixIn, 骨架 defaultMix, TOUCH_MIX_IN)`。
 *
 * ★ 必须**显式**设到 `TrackEntry.mixDuration` 上：排队时 track 0 上已有 current
 * ⇒ `AnimationState.ts:731` 不会把它归 0，但取的是 `data.getMix()`，而本工程
 * `defaultMix` 恒为 0 ⇒ 不显式给就还是硬切。
 *
 * 实测（`59_验证_排队方案可行性.ts`，序列 `touch1→touch3→chat`、2s 点击）：
 * 不设 → 触摸起始帧骨骼跳变 17.0 单位；设 0.25 → **2.3 单位**。
 */
export const TOUCH_MIX_IN = LEGACY_SPINE_MIX;

/** 合法混合时长：有限、>= 0 的秒数（`0` = 硬切） */
export const isValidMixDuration = (value: unknown): value is number =>
  typeof value === 'number' && isFinite(value) && value >= 0;

/**
 * 读取骨架 / 动画状态数据里的默认混合时长（秒，`defaultMix`）。
 *
 * ## Spine 3.8 运行时的事实（2026-12-27 核对 `packages/threejs-spine-3.8-runtime-es6`）
 *
 * - `SkeletonJson.readSkeletonData()` 只读 `skeleton.hash/spine/x/y/width/height/fps/images`，
 *   **不读 `skeleton.mix`**；`SkeletonData` 类里也没有 `defaultMix` 字段。
 * - `SkeletonBinary.readSkeletonData()` 同样不带骨架级 mix。
 * - `AnimationStateData.defaultMix` 初始化为 **0**，`SkeletonMesh` 只
 *   `new AnimationStateData(skeletonData)`，不会把骨架数据填进去；
 *   `getMix(from, to)` 先查 `animationToMixTime`，再回退 `defaultMix`。
 *   `AnimationState.trackEntry()` 的 `mixDuration = last == null ? 0 : data.getMix(...)`。
 *
 * ⇒ 真实 Spine 3.8 骨架通常读出 `undefined`，落到 `LEGACY_SPINE_MIX`（0.25，旧行为不变）。
 * 若骨架数据/测试桩/后续运行时提供了 `defaultMix`（游戏侧对应 Unity
 * `SkeletonDataAsset.defaultMix = 0.2`，不是 .skel 里的字段），这里把它作为第二优先级。
 * `AnimationStateData.defaultMix` 只在 **> 0** 时才采用：运行时缺省 0 无法区分
 * "未设置"与"显式硬切"，而 0 已被运行时默认值占据。
 */
export const readSkeletonDefaultMix = (
  skeletonData: unknown,
  stateData?: unknown
): number | undefined => {
  const fromSkeleton = (
    skeletonData as { defaultMix?: unknown } | null | undefined
  )?.defaultMix;
  if (isValidMixDuration(fromSkeleton)) {
    return fromSkeleton;
  }
  const fromState = (stateData as { defaultMix?: unknown } | null | undefined)
    ?.defaultMix;
  if (isValidMixDuration(fromState) && fromState > 0) {
    return fromState;
  }
  return undefined;
};

/**
 * 解析一个方向的混合时长。**优先级：显式配置 > 骨架 `defaultMix` > `fallback`**。
 * 非法值（非数字 / NaN / 负数）一律视为未写。`0` 是合法值（硬切）。
 */
export const resolveMixDuration = (
  configured: unknown,
  skeletonDefaultMix: unknown,
  fallback: number = LEGACY_SPINE_MIX
): number => {
  if (isValidMixDuration(configured)) {
    return configured;
  }
  if (isValidMixDuration(skeletonDefaultMix)) {
    return skeletonDefaultMix;
  }
  return fallback;
};

/**
 * 解析生效的轨道模型（纯函数；`index.ts` 与回归共用，**单一口径**）。
 *
 * - `hasIdleSequence`（有效的 `idleSequence` 接管了 track 0）⇒ 强制 `'single'`；
 *   此时若显式请求 `'overlay'` 或 `'replace'`，返回 `overriddenBySequence: true`
 *   （由调用方 warn）。`replace` 会与序列自己的 `complete`/`resume`/让位机制冲突
 *   （`setAnimation` 不经过序列的 activeEntry 记账，会打乱 `disposeNext` 与让位判断），
 *   故与 `overlay` 一样回退到 `'single'`（旧行为）。
 * - 否则：合法的显式值生效（`'overlay' | 'single' | 'replace'`）；
 *   未写 / 非法 ⇒ `'overlay'`（现状）。
 * - `invalid` = 写了值但不属于三者之一（由调用方 warn；仍按上述规则回退）。
 */
export const resolveTrackModel = (
  configured: unknown,
  hasIdleSequence: boolean
): {
  model: SpineTrackModel;
  invalid: boolean;
  overriddenBySequence: boolean;
} => {
  const valid: SpineTrackModel | undefined =
    configured === 'overlay' ||
    configured === 'single' ||
    configured === 'replace'
      ? configured
      : undefined;
  const invalid = configured !== undefined && valid === undefined;
  if (hasIdleSequence) {
    return {
      model: 'single',
      invalid,
      overriddenBySequence: valid === 'overlay' || valid === 'replace',
    };
  }
  return {
    model: valid ?? 'overlay',
    invalid,
    overriddenBySequence: false,
  };
};

/**
 * 解析**生效的触摸反馈模式**（纯函数；`createTouchController` 与回归共用）。
 *
 * - 未写 ⇒ `'legacy'`（逐位等于旧行为）。
 * - `'game'` **仅支持 `trackModel: 'replace'`**：`single` 的「播放」是 `addAnimation`
 *   排队（与游戏"从不排队"矛盾），`overlay` 的「播放」是 track 2 叠加（不是单轨道语义）
 *   ⇒ 这两种组合返回 `{ mode: 'legacy', gameDowngraded: true }`，由调用方一次性 warn。
 *   其他四档与三种 `trackModel` 的组合不变。
 */
export const resolveTouchFeedbackMode = (
  configured: TouchFeedbackMode | undefined,
  trackModel: SpineTrackModel
): { mode: TouchFeedbackMode; gameDowngraded: boolean } => {
  const mode: TouchFeedbackMode = configured ?? 'legacy';
  if (mode === 'game' && trackModel !== 'replace') {
    return { mode: 'legacy', gameDowngraded: true };
  }
  return { mode, gameDowngraded: false };
};

/**
 * `'queue'` 模式下**待播槽的容量**（`overlay` / `replace` 专用，2026-10-08）。
 *
 * ★★ 取 **1** 是沿用本项目既定的「队列容量 1」口径（文件头需求表第 3 条）：
 * 同一时间只允许多一条等候。连点两下以上时只保留**最后一次**的选择
 * —— 壁纸是装饰性交互，攒一串动作让用户等几十秒没有价值。
 * 想要更长队列 ⇒ 改这一个常量即可（消费逻辑已经在按数组写）。
 *
 * ⚠️ 排队模式（`queueTrack !== null`）**不受此限制**：那条路径直接排在 spine 的
 * track 队列尾上，容量由 spine 自己管。
 */
export const TOUCH_QUEUE_MAX = 1;

/**
 * `overlay` 显式 `mixIn` 的进入淡入用的 **state.update 钩子**（P2-3，2026-12-27）。
 *
 * ## 为什么需要它（运行时代码依据）
 *
 * - `AnimationState.apply()`（`core/src/AnimationState.ts:207-211`）里轨道级混合量为
 *   `let mix = current.alpha; if (current.mixingFrom != null) mix *= applyMixingFrom(...)`。
 *   `TrackEntry.mixDuration` 只用于 `applyMixingFrom`（即**必须存在 `mixingFrom`**）；
 *   `overlay` 每次 `clearTrack(2)` 后新建的 entry 没有 `mixingFrom` ⇒ 只写
 *   `mixDuration` 不会产生任何淡入。
 * - `TrackEntry.alpha` 不依赖 `mixingFrom`，会按轨道乘到当前动画所有 timeline 的
 *   alpha 上（`apply()` 的 `mix = current.alpha`）。因此用 `alpha: 0→1` 的斜坡做
 *   轨道级淡入。
 * - 淡入期间把 overlay entry 的 `mixBlend` 临时设为 `MixBlend.first`（`Animation.ts:130-142`）：
 *   对与 track 0 共享的属性（`computeHold` 记为 SUBSEQUENT，`apply` 走
 *   `timelineBlend = blend`）从**当前骨架姿态（= track 0 idle 此刻的值）**向动作值插值；
 *   alpha=1 时与旧 `MixBlend.setup` 对共享/非共享属性的结果一致（`TranslateTimeline` 等
 *   的 `first`/`replace`/`setup` 分支在 alpha=1 同解）。非共享属性由 `apply()` 固定走
 *   `MixBlend.setup`（`AnimationState.ts:238`），从 setup 向动作淡入。
 *   淡入结束恢复 `MixBlend.setup`，保持收尾/晚首帧语义与默认路径一致。
 * - 斜坡挂在 `state.update(delta)` 上（`SkeletonMesh.update` 每帧先 `state.update(delta)`
 *   再 `state.apply(skeleton)`）：rAF 被 WE 暂停时 `state.update` 不调用 ⇒ 斜坡自然冻结、
 *   恢复后继续；不引入 `Date.now()`/`setTimeout` 的“暂停后跳过”问题。
 *   无淡入（缺省 / `mixIn=0` / skeleton 无 defaultMix）时**不安装钩子**，逐位不变。
 */
type StateUpdateHook = {
  hadOwn: boolean;
  original: (this: any, delta: number) => unknown;
  listeners: Set<(delta: number) => void>;
};
const stateUpdateHooks = new WeakMap<object, StateUpdateHook>();

/**
 * 往 `state.update(delta)` 前挂一个推进回调；最后一个回调退订后把 `state.update`
 * 恢复成原样（自身有则还原原函数，继承自原型则删掉自身属性）。
 */
const addStateUpdateListener = (
  state: unknown,
  listener: (delta: number) => void
): (() => void) => {
  if (!state || typeof (state as { update?: unknown }).update !== 'function') {
    return () => undefined;
  }
  const key = state as object;
  let hub = stateUpdateHooks.get(key);
  if (!hub) {
    const s = state as any;
    const hadOwn = Object.prototype.hasOwnProperty.call(s, 'update');
    const original = s.update;
    const listeners = new Set<(delta: number) => void>();
    s.update = function (this: unknown, delta: number) {
      /** 用快照遍历：回调自己可能退订（淡入完成时卸载钩子） */
      Array.from(listeners).forEach((fn) => fn(delta));
      return original.call(this, delta);
    };
    hub = { hadOwn, original, listeners };
    stateUpdateHooks.set(key, hub);
  }
  hub.listeners.add(listener);
  let active = true;
  return () => {
    if (!active) {
      return;
    }
    active = false;
    const h = stateUpdateHooks.get(key);
    if (!h) {
      return;
    }
    h.listeners.delete(listener);
    if (h.listeners.size === 0) {
      const s = state as any;
      if (h.hadOwn) {
        s.update = h.original;
      } else {
        delete s.update;
      }
      stateUpdateHooks.delete(key);
    }
  };
};

/**
 * 热区几何的权威来源 = **`assets/config.json` 的 `touch.zones`**（归一化 0~1，原点左上）。
 *
 * 2026-09-20 起**不再在代码里写死矩形**：
 *   - 旧实现是 3 个手测矩形（头/手/腿），基准还是 legacy 画幅 `2560×1600`，
 *     与当前 1700×750「水平锁定」口径早已不对应（见 `07_全屏适配` 文档 §7.1）；
 *   - 现改为解包素材自带的 `SoulSpineHitArea` 换算而来。
 *
 * ⚠️ 代码里保留 `CANVAS_W/CANVAS_H` 仅作**文档用途**（记录旧基准），不再参与运算。
 */
export const CANVAS_W = 2560;
export const CANVAS_H = 1600;

/** 动作来源。决定"能否打断对端"与统计口径 */
export type ActionSource = 'touch' | 'greet' | 'standby';

/** 动作闸门的判定结果 */
export type GateDecision =
  /** 放行，真的播 */
  | 'play'
  /** 被"队列容量 1"拦下（计一次 skipped） */
  | 'skip'
  /** 排到当前动作之后播（`'queue'` 模式专用；本次不立刻播） */
  | 'queue'
  /** 被"不打断正在播的动作"拦下（不计 skipped —— 那是自动触发的正常让位，不是用户操作被吞） */
  | 'reject';

/**
 * 动作闸门：决定一个新的动作请求该怎么处理。**纯函数，导出以便单测**。
 *
 * ## 规则表（`touchFeedbackMode === 'legacy'`，**缺省**）
 *
 * | 新动作 \ 正在播 | 无 | touch | greet / standby |
 * |---|---|---|---|
 * | **touch**（用户点击） | `play` | **`skip`** | **`play`**（打断并播） |
 * | **greet / standby**（自动） | `play` | `reject` | `reject` |
 *
 * ⇒ **这一档就是 2026-10-08 改动前的原规则表**（见 `TouchFeedbackMode` 注释）。
 *
 * ## 规则表（`'immediate'`）
 *
 * | 新动作 \ 正在播 | 无 | touch | greet / standby |
 * |---|---|---|---|
 * | **touch**（用户点击） | `play` | **`play`**（打断并播新的） | **`play`**（打断并播） |
 *
 * ## 规则表（`'queue'`）
 *
 * | 新动作 \ 正在播 | 无 | touch | greet / standby |
 * |---|---|---|---|
 * | **touch**（用户点击） | `play` | **`queue`** | **`queue`** |
 *
 * ## 规则表（`'none'`）
 *
 * | 新动作 \ 正在播 | 无 | touch | greet / standby |
 * |---|---|---|---|
 * | **touch**（用户点击） | `play` | **`skip`** | **`skip`** |
 *
 * ## 规则表（`'game'`，游戏状态机对齐，仅支持 `replace`）
 *
 * | 新动作 \ 正在播 | 无 | touch | greet | standby |
 * |---|---|---|---|---|
 * | **touch**（用户点击） | `play` | **`skip`** | **`skip`** | **`play`**（立即替换） |
 * | **greet / standby**（自动） | `play` | `reject` | `reject` | `reject` |
 *
 * 与 `legacy` 的唯一差别是「正在播 greet」：`legacy` 打断并播，`game` **丢弃点击**
 * （对应游戏 `GreetingsBehavior` 状态）；「正在播 standby」两档都是 `play`。
 * `game` 与 `overlay` / `single` 的组合由 `resolveTouchFeedbackMode` 回退 `legacy`。
 *
 * ## 为什么这样定
 *
 * - **触摸是"用户的输入"**，四种模式只决定"有东西在播时如何应对"，空闲时一律放行。
 *   `'legacy'`（缺省）= 旧口径：正在播触摸动作时忽略点击、正在播问候/聊天时打断；
 *   `'immediate'` = 一律打断（依据 `touch.ts` 顶部那句用户原话"点一下没反应会以为壁纸卡了"）。
 * - **greet / standby 不打断任何东西**（四档一致）：它们是自动行为，抢用户的戏或互相抢戏都不合理。
 *   计 `reject` 而非 `skip`，因为它不是"用户操作被吞"。
 *   ⚠️ 它们也**不排队** —— 自动事件的时机本身就是有价值的信号，排队到几十秒后播没意义，
 *     丢弃即可（这正是 `reject` 与 `queue` 的分工：同一来源、不同处置）。
 *
 * ⚠️ 与"是否处于 idle"的判定（`isIdle()`）是**两件事**，不要合并：
 * 闸门看的是"有没有动作占着轨道"，`isIdle()` 看的是"track 0 上是不是常驻动画"。
 * 后者用于防"角色已经切到别的常驻状态了、还往里塞触摸动画"。
 *
 * @param mode 配置里的 `subtitle.touchFeedbackMode`；缺省 `'legacy'`
 *   ⇒ 只传前两个参数的既有调用方**与改动前完全同行为**（`_regress/60` 的 A6 就是靠这一档守住）。
 */
export const decideAction = (
  activeSource: ActionSource | null,
  source: ActionSource,
  mode: TouchFeedbackMode = 'legacy'
): GateDecision => {
  if (!activeSource) {
    return 'play';
  }
  if (source === 'touch') {
    if (mode === 'none') {
      // 正在播 ⇒ 完全无反馈
      return 'skip';
    }
    if (mode === 'queue') {
      return 'queue';
    }
    if (mode === 'game') {
      // 游戏状态机：正在播 touch / greet ⇒ 丢弃点击（skip）；正在播 standby ⇒ 立即替换。
      // （`single` / `overlay` 不会走到这里：`resolveTouchFeedbackMode` 已回退 legacy 并 warn）
      return activeSource === 'standby' ? 'play' : 'skip';
    }
    if (mode === 'legacy') {
      // ★ 旧口径：只有"正在播的是自动事件（问候/聊天）"才打断；触摸动作在演时点击被忽略
      return activeSource === 'touch' ? 'skip' : 'play';
    }
    // 'immediate'：一律打断并播新的一条
    return 'play';
  }
  // 自动播放（greet / standby）：不打断任何正在播的动作
  return 'reject';
};

/**
 * `decideAction` 的**薄包装**：只加一条"自动事件抢占"规则（PLAN §4.5 / S5）。
 *
 * `interrupt: true` 的语义**只有一条**：
 * **当前在播的也是自动事件、且候选的 priority 严格更高**时，允许抢占。
 *
 * | 情形 | 结果 |
 * |---|---|
 * | 触摸候选（`source === 'touch'`） | **恒走 `decideAction`** —— 用户设置（`touchFeedbackMode`）优先，事件无权绕过 |
 * | 空闲 / 候选没写 `interrupt` | 恒走 `decideAction`（= 现状） |
 * | 正在播触摸 | `reject`（用户的点击结果不该被定时器抢走） |
 * | 正在播自动事件且 `candidate.priority > active.priority` | `'play'`（抢占） |
 * | 优先级相同 | 不抢（严格大于才算赢） |
 *
 * ★ `decideAction` 本体**一行不改** —— 旧行为是缺省路径，回归可以逐格比。
 */
export const decidePlay = (
  active: { source: ActionSource; priority: number } | null,
  candidate: { source: ActionSource; priority: number; interrupt: boolean },
  mode: TouchFeedbackMode = 'legacy'
): GateDecision => {
  const base = decideAction(
    active ? active.source : null,
    candidate.source,
    mode
  );
  if (!candidate.interrupt || candidate.source === 'touch') {
    return base;
  }
  if (!active || active.source === 'touch') {
    return base;
  }
  return candidate.priority > active.priority ? 'play' : base;
};

/**
 * 一次动作播放的载荷。
 *
 * - `entry` 为 `null` ⇒ 该动作没有配字幕（只播动作）
 * - `animation` 为**空串** ⇒ 这是一条**纯台词事件**（只有 text/voice，没有 spine 动作），
 *   此时 `entry` 必非空。消费方（`index.ts` 的 `showDialogue`）据此只走字幕/语音、
 *   不碰任何动作轨道 —— 见 `trigger` 里"纯台词"那段注释。
 */
export type ActionPlayPayload = {
  source: ActionSource;
  animation: string;
  entry: DialogueEntry | null;
  /**
   * 本次播放是否**手动触发**（调试面板 / `__WB_DIALOGUE__.trigger`）。
   *
   * ★ 2026-12-17（P1-4）：排队模式下 `onAction` 可能延后到动作**真正开播**
   *   （`listener.start`）才回调，调用方**不能**再用"trigger 前置位、onAction 同步消费"
   *   的一次性标记 —— 那会串给下一条动作（手动标记泄漏 ⇒ 自动事件也不涨配额）。
   *   改为随本次播放一路带到实际回调：只有 `true` 时才写出本字段（省略 = 自动路径），
   *   `index.ts` 的 `eventLog.commit(..., payload.manual === true)` 消费。
   */
  manual?: boolean;
};

export type TouchControllerOptions = {
  /** 骨架名，仅用于日志 */
  skeletonFile: string;
  /** 常驻动画名（在 track 0），且是"可触发触摸"的判定基准 */
  idleAnimationName: string;
  /**
   * **额外的**常驻动画名（常驻动作序列用）。
   *
   * ## 为什么需要它（2026-09-22）
   *
   * `isIdle()` 的判据是"track 0 当前动画名 === `idleAnimationName`"。
   * 启用常驻序列后 track 0 会轮播序列里的多个动画 ⇒ 名字不再恒等于 idle
   * ⇒ **判据会永远为假 ⇒ 触摸彻底播不出来**（不报错，只是点了没反应）。
   *
   * 把序列的全部动画名传进来，判据就变成"track 0 是不是**某一个**常驻动画"——
   * 语义不变（仍是"角色没有处在别的常驻状态"），只是允许多个候选。
   *
   * 未启用序列时传空 ⇒ 行为与改造前完全一致。
   */
  extraIdleAnimations?: string[];
  /**
   * **轨道模型**（`'overlay' | 'single' | 'replace'`，来自 `config.spine.trackModel`
   * 经 `resolveTrackModel` 解析后的结果）。**配置层唯一入口**。
   *
   * - `'overlay'`（缺省）：叠加在 track 2；
   * - `'single'`：`addAnimation` 排队到 track 0 队尾（旧排队模式）；
   * - `'replace'`：`setAnimation(0, action, false)` 立即替换 track 0 当前项 + `mixIn`。
   *
   * 未传时退回旧式 `queueTrack` 推断：`queueTrack` 为数 ⇒ `'single'`，否则 `'overlay'`。
   */
  trackModel?: SpineTrackModel;
  /**
   * **旧式底层开关**：单轨道排队模式的目标轨道号（传 `0` 启用；不传 = 叠加）。
   *
   * 只为既有回归/直接调用方保留（`createTouchController(..., { queueTrack: 0 })`）：
   * 若同时给了 `options.trackModel`，以 `trackModel` 为准（`'single'` 且未给
   * `queueTrack` 时默认 track 0；`'replace'` 固定 track 0）。
   * 本模块刻意**不依赖** `idleSequence.ts`（要能脱离序列单独使用）。
   */
  queueTrack?: number;
  /**
   * **淡入时长**（秒；来自 `config.json` 顶层 `spine.mixIn`）。
   *
   * 优先级：本值 > 骨架/状态数据 `defaultMix` > 旧版 `0.25`（`LEGACY_SPINE_MIX`）。
   * - 单轨道模式（`single` / `replace`）：**总是**显式写到动作 `TrackEntry.mixDuration`
   *   （`replace` 有 `mixingFrom`，Spine 原生交叉淡入）；
   * - 叠加模式（`overlay`）：**显式配置本值或骨架带 `defaultMix` 且 > 0** 时走
   *   `TrackEntry.alpha: 0→1` 的轨道级淡入（track 2 先清轨、无 `mixingFrom`，
   *   只写 `mixDuration` 在 Spine 3.8 不会产生淡入；见 `overlayFadeDuration`）；
   *   未配置/为 0/骨架无 defaultMix 时保持旧行为（不装钩子、`alpha=1`、`mixDuration=0`）。
   *   `0` = 硬切。非法值（NaN / 负数 / 非数字）按未写处理并由 index warn。
   */
  mixIn?: number;
  /**
   * **淡出/交还时长**（秒；来自 `config.json` 顶层 `spine.mixOut`）。
   *
   * 优先级同上（本值 > 骨架/状态 `defaultMix` > `0.25`）。
   * - 叠加模式：`setEmptyAnimation(TOUCH_TRACK, mixOut)`；
   * - 单轨道模式（`single` / `replace`）：作为 `onActionFinished(mixOut)` 交给序列
   *   `resume()`（或 `SpineAnimator.resumeIdle()`），由接收方显式设到下一
   *   `TrackEntry.mixDuration`。
   */
  mixOut?: number;
  /**
   * **正在播动作时**点击该怎么处理（对应 `config.subtitle.touchFeedbackMode`）。
   *
   * - `'legacy'`（缺省）⇒ 正在播触摸动作时忽略点击、正在播问候/聊天时打断（= 旧口径）；
   * - `'immediate'` ⇒ 无论如何都打断并立刻播新的；
   * - `'queue'` ⇒ 排到当前这条之后（叠加/`replace` 模式走本模块的 1 槽待播槽，
   *   `single` 排队模式走 spine 的 track 队列）；
   * - `'none'` ⇒ 正在播时点击什么都不做；
   * - `'game'` ⇒ 游戏状态机（仅 `replace`）：正在播 touch / greet ⇒ skip；
   *   正在播 standby ⇒ 立即替换；从不排队。`overlay` / `single` 下回退 `'legacy'` 并 warn。
   *
   * `replace` 模型下各档的落点见文件头「touchFeedbackMode × replace」；
   * 不传 = `'legacy'` ⇒ 旧的调用方行为与改动前完全一致。
   */
  touchFeedbackMode?: TouchFeedbackMode;
  /**
   * 单轨道模式下动作**播完**的回调（`single` / `replace`）。参数 = 交还轨道时的淡入时长
   * （秒）= 解析后的 `mixOut`（config.spine.mixOut > 骨架 defaultMix > 0.25）。
   * 装配方应转交给 `idleSequence.resume(mixSeconds)`；无序列时交给
   * `SpineAnimator.resumeIdle(mixSeconds)`。
   *
   * 叠加模式下不会调用（那条路径用 `setEmptyAnimation(2, mixOut)` 收尾）；
   * `replace` + `queue` 还有待播项时也不调用（先播待播项，最后一条播完才交还）。
   */
  onActionFinished?: (mixSeconds: number) => void;
  /**
   * 当前动作**结束 / 取消 / 重置 / 销毁**时的回调（所有轨道模型都会触发；只对
   * "真正开播过"的动作触发一次）。
   *
   * 与 `onActionFinished` 的区别：`onActionFinished` 只服务非叠加轨道的"交还
   * 轨道"语义；本回调同时覆盖 overlay 的 complete、被新动作打断/取消、
   * `reset()` / `dispose()`。宿主用它停止按 prefab `looping` 循环的动作特效
   * （动作期间 loop，动作结束调用 `stopEmitting()` 停止继续发射，已有粒子淡出）。
   */
  onActionEnd?: () => void;
  /** 骨架里除常驻动画外的全部动画名。仅用于"有没有可播动作"的判据与无字幕时的兜底 */
  touchAnimations: string[];
  /**
   * 热区；**必须显式传入**（来自 `config.json` 的 `touch.zones`，且应先过
   * `normalizeZones` —— 去重、端点反向自动交换、非法项剔除都在那里）。
   *
   * ★ 2026-10-17：重叠处不再"靠前的吃掉"，而是按
   *   `enabled → priority 降序 → 面积升序 → 数组下标` 裁决出唯一一条。
   */
  zones: TouchZone[];
  /**
   * 每次按下后回调**命中结果**（赢家 + 全部候选）；**没命中任何区域**时回调 `null`。
   *
   * ★ 2026-10-17 由"只给 zoneId"改为给 `ZoneHit`：重叠裁决之后，"点中了但被压住的"
   *   那些区也是有效信息（覆盖层据此高亮"谁赢了、谁被压住"），只给赢家看不出来。
   *   只给调试覆盖层 / 探针用，**不影响播放逻辑**。
   */
  onZoneHit?: (hit: ZoneHit | null) => void;
  /** 随机源，测试时可注入固定值 */
  random?: () => number;
  /**
   * **取条钩子**（2026-10-18 起取代 `touchPool`）。
   *
   * 入参 = 命中的热区 id（重叠裁决后的赢家；没命中不会调用）。
   * 返回 = 这次要播的条目（动作+台词+语音一整套）；`null` = 本通道此刻没有候选
   * ⇒ 退化为"只播随机动画名"的老兜底。
   *
   * ★★ 为什么改成回调：漏斗（`resolveEvent`）里有条件/冷却/配额/优先级，
   *   这些状态都在 `index.ts` 手里；本模块如果继续自己 `pickRandomFromPool`，
   *   就又多了一份选择逻辑（PLAN §4.1 的 #2）。现在**通道内不再自己抽**。
   */
  pick?: (zoneId: string) => DialogueEntry | null;
  /** 池大小（**仅用于 `snapshot().poolSize` 统计**，不参与播放判据） */
  poolSize?: number;
  /**
   * 每**真正开始**播一个动作都会回调（触摸 / 待机 / 问候），用于同步字幕。
   *
   * ★ 2026-12-17（P1-4）：排队模式下动作若排在当前常驻动作之后，
   *   回调会延后到该动作**真正成为轨道当前项**（Spine `listener.start`）才触发；
   *   从未开播就被 dispose / 覆盖的排队项不会回调。无排队前驱的立即路径
   *   （叠加模式清轨后 `addAnimation` 直接 `setCurrent`）仍在 `trigger` 内同步回调。
   */
  onAction?: (payload: ActionPlayPayload) => void;
};

export type TouchController = {
  /** 注册到 mesh 更新循环之外——只负责挂/卸监听，无每帧开销 */
  dispose: () => void;
  /**
   * **取消当前动作与全部排队，回到待机**（2026-12-18 N2，恢复重置用）。
   *
   * - 清掉待播槽 / 推进定时器 / 纯台词停留计时；
   * - 摘掉全部已挂 `listener` 的 TrackEntry（当前与排队中的）⇒ 之后的旧回调不会
   *   再触发字幕/语音/记账；
   * - 叠加模式清 `TOUCH_TRACK`（track 2）；排队模式清 `queueTrack`（track 0，
   *   随后的 `idleSequence.reset()` 会把常驻序列从起点静默接管回来）；
   * - 复位骨架到 setup pose，避免被打断动作独占的通道残留。
   *
   * 不改变诊断计数（`firedCount` 等）—— 它们记录的是"发生过什么"。
   */
  reset: () => void;
  /**
   * 主动播一个动作（待机 / 问候用）。
   *
   * 只在**完全空闲**时生效：不打断正在播的触摸动作（那是用户的点击结果，
   * 打断等于"点了却没反应"）。反过来，触摸**可以**打断待机/问候。
   *
   * ★ `manual`（可选，缺省 `false`）：本次是否手动触发，原样透传到
   *   `onAction` 的 `ActionPlayPayload.manual`（即使动作排队后延才开播也不丢、
   *   不会与下一条动作混淆）。见该字段注释。
   *
   * @returns 是否真的播了（排进队列等待开播也返回 `true`；被闸门拒绝/交接保护挡住
   *   返回 `false`，调用方据此决定要不要记账/报成功）
   */
  trigger: (
    entry: DialogueEntry | null,
    source: ActionSource,
    manual?: boolean
  ) => boolean;
  /**
   * **调试用**：直接播**指定名字**的动画，**不带台词、不带语音**（2026-10-15）。
   *
   * 与 `trigger` 的区别：`trigger` 收的是「念白条目」（动作+台词+语音一整套），
   * 这里收的是**动画名本身** —— 排查"这条动画播出来对不对"时不需要背台词。
   *
   * ★ 走的是 `playAction` 这条**与真实点击完全相同**的播放路径
   *   （含复位 setup pose / 排队模式的轨道交接 / 播完混出），
   *   唯一区别是**不过闸门**：调试就是要能"正在播也能强行换一条"，
   *   不然排查时先得等当前动作播完，等于没法用。
   *   `entry` 传 `null` ⇒ `onAction` 回调里 `showDialogue(null, name)`
   *   ⇒ 只收起字幕/停掉上一条语音，**不会**凭空冒出台词。
   *
   * ⚠️ 计入 `firedCount`（`source` 用 `'touch'`）：它就是"一次指定动画的点击"，
   *   与真实点击同口径，探针读数才不会有一类"来源不明的动作"。
   *
   * @returns 是否真的播了（`false` = 名字为空 / 骨架里没有这条动画）
   */
  playAnimation: (name: string) => boolean;
  /** 当前是否有动作在播（供待机计时判断） */
  isBusy: () => boolean;
  /** 当前在播的动画名；空串 = 没在播 */
  playingAnimation: () => string;
  /** 供探针读取只读诊断 */
  snapshot: () => {
    idleName: string;
    touchNames: string[];
    poolSize: number;
    busy: boolean;
    playing: string;
    /** 当前动作来源 */
    source: string;
    firedCount: number;
    greetCount: number;
    standbyCount: number;
    /** `'queue'` 模式下还在等着的条数（叠加模式才有；排队模式恒 0） */
    queuedCount: number;
    /** 命中区域内、但因"忙"或"非 idle"被忽略的次数 */
    skippedCount: number;
    /** 按下位置落在**所有区域之外**的次数 */
    missCount: number;
    lastPick: string;
    /** 最近一次按下的命中区域 id（**裁决出的赢家**）；没命中则为空串 */
    lastHitZone: string;
    /**
     * 最近一次按下时**同时命中**的全部区域 id，按裁决顺序排列
     * （`[0]` = `lastHitZone`；长度 > 1 ⇒ 此处有重叠）。
     *
     * ★ 给探针用：排查"点了却不是我想要的反应"时，一眼看出是被谁压住的。
     */
    lastHitCandidates: string[];
    /** 当前生效的热区（供覆盖层/测试读取） */
    zones: TouchZone[];
  };
};

/**
 * 区域命中判定：**裁决出唯一一条**（纯函数，导出以便单测）。
 *
 * 实现已迁到 `touchZones.ts`（2026-10-17）—— 这里保留同名同签名的导出，
 * 旧的"按数组顺序先命中先返回"只在**多区重叠**这一格被替换成裁决：
 *
 *   ① 跳过 `enabled:false` → ② `priority` 降序 → ③ 面积升序 → ④ 数组下标升序
 *
 * ⇒ 单区 / 互不重叠的多区**逐字等价**；重叠处现在由**更具体（小）或更高优先级**的区
 *   吃掉，不再看谁排在数组前面。
 *
 * 坐标口径：`clientX/clientY` 与 `viewW/viewH` 必须是**同一坐标系**。
 * WE 桌面下 `window.innerWidth/innerHeight` = 工程分辨率，与事件坐标一致
 * （实测见 `_探针_实验结论.md`）。
 *
 * 需要"这次点中了哪几条" ⇒ 用 `hitTestZonesDetailed`（返回赢家 + 候选全集）。
 */
export const hitTestZones = (
  zones: TouchZone[],
  clientX: number,
  clientY: number,
  viewW: number,
  viewH: number
): TouchZone | null =>
  hitTestZonesDetailed(zones, clientX, clientY, viewW, viewH).zone;

/** 无 state / 无动画可播时的空实现（保证调用方不必到处判空） */
const createNoopController = (
  idleName: string,
  touchNames: string[],
  zones: TouchZone[],
  poolSize: number
): TouchController => ({
  dispose: () => undefined,
  reset: () => undefined,
  trigger: () => false,
  /** 骨架还没就绪时的空实现（同其它方法：`false` = 没播起来） */
  playAnimation: () => false,
  isBusy: () => false,
  playingAnimation: () => '',
  snapshot: () => ({
    idleName,
    touchNames,
    poolSize,
    busy: false,
    playing: '',
    source: '',
    firedCount: 0,
    greetCount: 0,
    standbyCount: 0,
    queuedCount: 0,
    skippedCount: 0,
    missCount: 0,
    lastPick: '',
    lastHitZone: '',
    lastHitCandidates: [],
    zones,
  }),
});

/**
 * 创建触摸控制器。
 *
 * @param skeletonMesh 目标骨架
 * @param options 配置
 */
export const createTouchController = (
  skeletonMesh: threejsSpine.SkeletonMesh,
  options: TouchControllerOptions
): TouchController => {
  const state = skeletonMesh.state;
  const idleName = options.idleAnimationName;
  /** 可接受为"常驻态"的动画名集合 = idle + 常驻序列的全部动画（见 options 上的注释） */
  const idleNames: string[] = [idleName];
  (options.extraIdleAnimations ?? []).forEach((n) => {
    if (n && idleNames.indexOf(n) < 0) {
      idleNames.push(n);
    }
  });
  const touchNames = options.touchAnimations.slice();
  /**
   * 取条钩子。**没给 ⇒ 命中热区只播随机动画名**（老兜底，不出字幕）。
   * ⚠️ 这里**不再保留 `touchPool` 兼容入参**：通道内自己抽会多出第二份选择逻辑
   *   （PLAN §4.1 的 #2）。所有调用方（含回归 60/63）传空池时语义相同。
   */
  const pickEntry: (zoneId: string) => DialogueEntry | null =
    options.pick ?? (() => null);
  /** 池大小（**仅统计口径**，不参与播放判据） */
  const poolSize = typeof options.poolSize === 'number' ? options.poolSize : 0;
  /**
   * ★★ 热区数组**必须与调用方共享同一个引用**，不能 `.slice()`（2026-10-23 修）。
   *
   * `index.ts` 的重投影逻辑（`resize` ⇒ `normalizeZones` ⇒
   * `touchZones.length = 0; touchZones.push(...next.zones)`）是**原地改写**，
   * 正是靠"控制器与覆盖层持有同一个数组"才让换分辨率/换对齐基准后命中框跟着走
   * （该行为的说明见 `index.ts` 那段循环的注释）。
   *
   * 以前这里是 `options.zones.slice()` ⇒ 控制器拿的是启动那一刻的**快照**：
   * 调用方后来怎么改都与它无关 ⇒ `onMouseDown` 永远用旧矩形判定，
   * "热区跟随取景重投影"整条功能从来没有生效过（切到按宽基准后点手点到空白处）。
   * 这个 bug 不报错、不改任何读数（`snapshot().zones` 也只是把那份旧副本念一遍）。
   *
   * ⚠️ 安全性：内部只**读**这个数组（`hitTestZonesDetailed` 在
   * `collectZoneHitsAt` 里另建 `hits` 数组再排序），不会改写入参。
   */
  const zones = options.zones;
  const onZoneHit = options.onZoneHit;
  const onAction = options.onAction;
  const onActionEnd = options.onActionEnd;
  const random = options.random ?? Math.random;
  /**
   * 生效的轨道模型（2026-12-27 追加 `replace`）：
   * - `options.trackModel` 显式给出合法值时以它为准（`index.ts` 传 `resolveTrackModel`
   *   的结果）；
   * - 否则沿用旧式 `options.queueTrack` 推断：数字 ⇒ `'single'`，未传 ⇒ `'overlay'`
   *   （既有回归 60/105/112/114/117 都只传 `queueTrack: 0`）。
   */
  const declaredTrackModel = options.trackModel;
  const rawQueueTrack =
    typeof options.queueTrack === 'number' ? options.queueTrack : null;
  const playbackModel: SpineTrackModel =
    declaredTrackModel === 'overlay' ||
    declaredTrackModel === 'single' ||
    declaredTrackModel === 'replace'
      ? declaredTrackModel
      : rawQueueTrack !== null
      ? 'single'
      : 'overlay';
  const isOverlay = playbackModel === 'overlay';
  const isReplace = playbackModel === 'replace';
  /** 排队模式（`single`）的目标轨道；`null` = 非 `single`（沿用旧分支语义） */
  const queueTrack =
    playbackModel === 'single'
      ? rawQueueTrack !== null
        ? rawQueueTrack
        : 0
      : null;
  const onActionFinished = options.onActionFinished;
  /**
   * 当前已开播动作的结束回调闭包（用于 reset/dispose 时统一触发一次；
   * 动作自身 complete/dispose/end 也走同一闭包保证幂等）。
   */
  let activeActionEnd: (() => void) | null = null;
  const fireActiveActionEnd = () => {
    /**
     * ★ 不在这里先把 `activeActionEnd` 置空：`fireEnded` 自身用
     * `activeActionEnd === fireEnded` 判定"我还是当前动作"，置空会让
     * reset()/dispose() 漏掉 `onActionEnd`（旧动作的特效不会停发）。
     */
    const cb = activeActionEnd;
    if (cb) {
      cb();
    }
  };
  /**
   * 触摸反馈模式（缺省 `'legacy'` = 改动前的规则表，逐条等价）。
   *
   * `'game'` 仅支持 `replace`；与 `overlay` / `single` 组合时一次性 warn 并回退
   * `'legacy'`（`resolveTouchFeedbackMode`，不静默）。
   */
  const resolvedFeedback = resolveTouchFeedbackMode(
    options.touchFeedbackMode,
    playbackModel
  );
  const feedbackMode: TouchFeedbackMode = resolvedFeedback.mode;

  if (!state || !touchNames.length) {
    return createNoopController(idleName, touchNames, zones, poolSize);
  }
  if (resolvedFeedback.gameDowngraded) {
    console.warn(
      '[touch] touchFeedbackMode="game" 仅支持 spine.trackModel="replace"（当前 "%s"）⇒ 回退 "legacy"',
      playbackModel
    );
  }

  /**
   * 混合时长解析（2026-12-27，TODO §1.8 #4）。
   *
   * 优先级：`config.spine.mixIn/mixOut` > 骨架/状态数据 `defaultMix` > `0.25`（旧行为）。
   * 骨架/状态数据来自 `state.data.skeletonData` / `state.data`（见 `readSkeletonDefaultMix`
   * 对 Spine 3.8 运行时事实的核对：真实 .skel 通常不带 `defaultMix`）。
   */
  const skeletonDefaultMix = readSkeletonDefaultMix(
    (state as unknown as { data?: { skeletonData?: unknown } })?.data
      ?.skeletonData,
    (state as unknown as { data?: unknown })?.data
  );
  const mixIn = resolveMixDuration(
    options.mixIn,
    skeletonDefaultMix,
    LEGACY_SPINE_MIX
  );
  const mixOut = resolveMixDuration(
    options.mixOut,
    skeletonDefaultMix,
    LEGACY_SPINE_MIX
  );
  /**
   * 叠加模式旧行为是不写 `TrackEntry.mixDuration`（=0）。只有显式配置了合法
   * `mixIn` 或骨架/状态带 `defaultMix` 时才写 —— 不写任何新字段时逐位不变。
   */
  const overlayMixInExplicit =
    isValidMixDuration(options.mixIn) || skeletonDefaultMix !== undefined;
  /**
   * `overlay` 显式 `mixIn` 的**进入淡入**时长（P2-3）：
   * 仅 `overlay` + 配置/骨架给出 mixIn 且 > 0 时启用；缺省（无显式/骨架）与
   * `mixIn = 0` 都不装钩子、`entry.alpha` 保持 1，逐位不变。
   */
  const overlayFadeDuration =
    isOverlay && overlayMixInExplicit && mixIn > 0 ? mixIn : 0;

  /**
   * `overlay` / `replace` 模式（没有可复用的 spine track 队列）下 `'queue'` 的**待播槽**。
   *
   * ★ 容量 = `TOUCH_QUEUE_MAX`（= 1，见其注释）。存的是 `{animation, entry}` 而不是
   *   只存 `entry` —— 没配念白池时会退化成"随机挑动画名"（`playTouch` 的老分支），
   *   那种情况下 `entry` 是 `null`，动画名必须另外留住。
   */
  type PendingAction = {
    animation: string;
    entry: DialogueEntry | null;
    /** 手动触发标记 —— 随待播动作一起保存，真正开播时原样交给 `onAction`（P1-4） */
    manual: boolean;
  };
  const pendingQueue: PendingAction[] = [];
  /** 待播的实际播放被推迟到一个宏任务里执行（避开 `AnimationState.update` 的重入）； dispose 时要撤 */
  let pendingTimer = 0;
  /**
   * 控制器已销毁。排队模式下动作可能已排在 track 0 队列里、销毁后仍会被 Spine 拉到当前项
   * ⇒ `start` 回调要据此静默（销毁后不得再触发字幕/语音/记账）。P1-4 补。
   */
  let controllerDisposed = false;

  let firedCount = 0;
  let greetCount = 0;
  let standbyCount = 0;
  let skippedCount = 0;
  let missCount = 0;
  let lastPick = '';
  let lastHitZone = '';
  /** 最近一次按下的**全部**命中 id（裁决序）；与 `lastHitZone` 同步更新 */
  let lastHitCandidates: string[] = [];
  /**
   * 已经 warn 过"骨架里没有这个动画"的名字 —— 同一条缓存起来，
   * 免得用户连点十下刷十条一样的日志（与 `index.ts` 的 `warnedEffectNames` 同一口径）。
   */
  const warnedMissingAnim: { [name: string]: boolean } = {};
  /**
   * 已经 warn 过"这条事件既无动作也无文本"的事件键。
   *
   * ★ 与 `warnedMissingAnim` **分开存**：那个按"动画名"去重，这个按 `EventKey`。
   *   混用一个表会让"动画名叫 `game:64005`"这种巧合互相干扰（理论上不会发生，
   *   但两个命名空间共用一个字典是没必要的隐患）。
   */
  const warnedEmptyEvent: { [key: string]: boolean } = {};

  /** 当前 track 2 上的 entry；非空且未被 end/dispose 即视为"忙" */
  let activeEntry: threejsSpine.TrackEntry | null = null;
  /** 当前动作的来源；`null` = 没在播 */
  let activeSource: ActionSource | null = null;
  /**
   * 本控制器挂过 `listener` 的全部 TrackEntry。
   *
   * 排队模式下 `addAnimation` 可能在 track 0 上排着多条（当前在播的 + 等待接力的），
   * 只清 `activeEntry` 一条会漏掉其余 entry 的监听闭包；`dispose()` 必须按集合全摘。
   * end/dispose/complete 时顺手移出，避免长期持有已结束 entry 的引用。
   */
  const attachedEntries = new Set<threejsSpine.TrackEntry>();
  /**
   * 当前在播事件的 `pick.priority`（0 = 没写）。只给 `decidePlay` 的抢占判据用；
   * 触摸通道不看它（用户设置优先）。
   */
  let activePriority = 0;
  /**
   * **纯台词事件**（无 spine 动作）的字幕**预计收起时刻**（`Date.now()` 毫秒）。
   *
   * ## 为什么需要一份独立的状态（2026-10-23）
   *
   * 纯台词不占任何轨道 ⇒ `activeEntry` 恒为 `null` ⇒ 若不记这一笔，
   * `isBusy()` 会返回 false，而 `index.ts` 的 `tickStandby` 每秒轮询一次：
   * 字幕还在屏幕上（停留好幾秒），下一拍就抽一条新的 ⇒ **台词互相打断**。
   *
   * ★ 刻意**不与 `activeEntry` 合并**：那是 spine 的 `TrackEntry`，纯台词没有它；
   *   混在一起会让 `playingAnimation()` / `snapshot().playing` 之类的读数谎报一个动作。
   * ★ 到期自动失效（读的时候比一次 `Date.now()`），不需要定时器 ——
   *   WE 暂停时 `Date.now()` 照走，恢复后不会卡在"永远在播"。
   */
  let textOnlyUntil = 0;
  /**
   * 纯台词的停留时长（毫秒），与 `index.ts` 的 `showDialogue` **同一口径**：
   * `textTime` 优先，没给就退到 6 秒。
   *
   * ⚠️ 不参与 `min(textTime, 动画时长)` 那条夹取 —— 纯台词没有动画，
   *    本来就该按 `textTime` 走满。`index.ts` 那边拿 `animationDurations['']` 也查不到
   *    ⇒ 会自动落到 `textTime`（见 `showDialogue` 的 `animDur` 计算），结果一致。
   */
  const textOnlyDurationMs = (e: DialogueEntry): number => {
    const t = typeof e.textTime === 'number' && e.textTime > 0 ? e.textTime : 0;
    return (t > 0 ? t : 6) * 1000;
  };

  /**
   * 是否处于常驻态：直接读 track 0 的真实动画名，不用自维护的状态变量。
   *
   * 判据是"**属于**常驻动画集合"而不是"**等于** idle"—— 常驻序列启用后
   * track 0 会轮播多条，写成 `=== idleName` 会让触摸永远播不出来。
   */
  const isIdle = () => {
    const cur = state.getCurrent(0);
    return !!cur && idleNames.indexOf(cur.animation?.name ?? '') >= 0;
  };

  /**
   * 把骨架**复位到 setup pose**。
   *
   * ## 为什么必须自己复位（2026-09-28）
   *
   * threejs-spine 的每帧更新是
   * `SkeletonMesh.update()` → `state.update() → state.apply(skeleton) → updateWorldTransform()`
   * （`packages/threejs-spine-3.8-runtime-es6/threejs/src/SkeletonMesh.ts:114-121`），
   * **全程没有 `skeleton.setToSetupPose()`**。
   * 而 `AnimationState.apply()`（core/src/AnimationState.ts:195-272）只应用
   * "当前在播动画**各自拥有**的时间轴"，其余通道**原样保留上一帧的值**。
   *
   * 本骨架实测（`_regress/62_诊断_chat残留通道.ts`）：
   * **chat 独占、而 idle 与 touch1~3 都没有**的通道有 5 条 ——
   *   `Rotate@bone:bone93`、`Rotate@bone:bone94`、`Scale@bone:bone93`、
   *   `Color@slot:YS43`、`Color@slot:YS48`。
   * 于是「待机/晚间问候的 chat 正在播 → 用户点击触摸」时，这 5 条被别人接手不了，
   * 会**一直停在 chat 末帧的取值** ⇒ 用户报的"嘴型固定不变 / 部件卡住"。
   *
   * ## 为什么在"开始播新动作前"复位是安全的
   *
   * 复位只改 skeleton 的 local 值，**不在任何一帧的渲染路径中间**：
   * 点击事件发生在两次 rAF 之间，下一帧 `state.apply()` 会用 track 0 的常驻动画 +
   * 新动作的轨道把各自通道重新写满，用户看不到 setup 那一瞬。
   * 复位后**没有任何在播动画覆盖**的通道，才是它真正的"归宿"（setup 值）。
   *
   * 排队模式下同样安全：track 0 上的序列会在下一帧 apply 里重新覆盖自己的通道。
   */
  const resetToSetupPose = () => {
    const skeleton = skeletonMesh?.skeleton;
    if (skeleton) {
      skeleton.setToSetupPose();
    }
  };

  /**
   * `overlay` + 显式 `mixIn` 的**进入 alpha 淡入**状态（P2-3）。
   *
   * 只有 `overlayFadeDuration > 0` 才会创建；用 `state.update(delta)` 钩子推进，
   * 不依赖 `Date.now()`（WE 暂停冻结 rAF 时自然冻结；恢复后按 delta 继续）。
   * 任何清轨/打断/完成/reset/dispose 都走 `stopOverlayFade`，不会留下残留斜坡。
   */
  type OverlayFade = {
    entry: threejsSpine.TrackEntry;
    elapsed: number;
    duration: number;
  };
  let overlayFade: OverlayFade | null = null;
  let removeFadeUpdateHook: (() => void) | null = null;

  const stopOverlayFade = (finishAlpha: boolean) => {
    if (removeFadeUpdateHook) {
      removeFadeUpdateHook();
      removeFadeUpdateHook = null;
    }
    if (overlayFade) {
      const fade = overlayFade;
      overlayFade = null;
      if (finishAlpha) {
        /**
         * 正常淡入完成 / 动作提前完成：把 alpha 归 1（否则后续 mix-out 的
         * `from.alpha` 会让混合量打折），并恢复旧 overlay 的 `MixBlend.setup`。
         */
        fade.entry.alpha = 1;
        fade.entry.mixBlend = threejsSpine.MixBlend.setup;
      }
    }
  };

  const startOverlayFade = (entry: threejsSpine.TrackEntry) => {
    if (overlayFadeDuration <= 0) {
      return;
    }
    /** 没有可挂的 `state.update`（极简测试桩）⇒ 不启动，避免 alpha 停在 0 */
    if (typeof (state as { update?: unknown }).update !== 'function') {
      return;
    }
    /**
     * 只有“立即成为当前项且没有 `mixingFrom`”的 overlay 入场需要 alpha 斜坡：
     * - `overlay` 立即路径先清 track 2 ⇒ `addAnimation` 新建 entry 没有 `mixingFrom`，
     *   `mixDuration` 无效，靠 alpha 斜坡产生淡入；
     * - `pendingQueue` 接力项在成为当前项时带 `mixingFrom`（旧动作已完成，由 Spine
     *   按 `mixDuration` 原生混合），不能重复淡入。
     */
    if (entry.mixingFrom) {
      return;
    }
    if (typeof state.getCurrent === 'function') {
      const cur = state.getCurrent(TOUCH_TRACK);
      if (cur && cur !== entry) {
        return;
      }
    }
    stopOverlayFade(false);
    const fade: OverlayFade = {
      entry,
      elapsed: 0,
      duration: overlayFadeDuration,
    };
    overlayFade = fade;
    entry.alpha = 0;
    /** 淡入期间从当前骨架姿态（track 0 idle）向动作值插值；见顶部 type 注释 */
    entry.mixBlend = threejsSpine.MixBlend.first;
    removeFadeUpdateHook = addStateUpdateListener(state, (delta) => {
      const curFade = overlayFade;
      if (!curFade) {
        return;
      }
      /** 外部清轨/替换了当前项 ⇒ 立即停掉，避免在已非当前项上改 alpha */
      if (
        typeof state.getCurrent === 'function' &&
        state.getCurrent(TOUCH_TRACK) !== curFade.entry
      ) {
        stopOverlayFade(false);
        return;
      }
      if (delta > 0) {
        curFade.elapsed += delta;
      }
      /** 用极小容差避免 12×(1/60) 之类的浮点累加停在 0.9999999999 而迟一帧收尾 */
      if (curFade.elapsed >= curFade.duration - 1e-9) {
        stopOverlayFade(true);
      } else {
        curFade.entry.alpha = curFade.elapsed / curFade.duration;
      }
    });
  };

  /**
   * 摘掉一条 TrackEntry 的 listener（Spine 运行时允许为 null，vendor d.ts 标成非空）。
   * 抽成小函数是为了 `dispose()` 与 `reset()` 共用同一口径。
   */
  const detach = (entry: threejsSpine.TrackEntry | null) => {
    if (!entry) {
      return;
    }
    (
      entry as { listener: threejsSpine.AnimationStateListener | null }
    ).listener = null;
  };

  /**
   * `replace` 模型 reset 后把 track 0 放回常驻动画（2026-12-27 追加）。
   *
   * `single` 排队模式的 reset 依赖调用方紧接 `idleSequence.reset()` 交还序列；
   * `replace` 不依赖序列（有序列时本身会被 `resolveTrackModel` 回退为 `single`），
   * 清掉 track 0 后必须自己放回 `idleName`，否则角色停在 setup pose / 空轨。
   * 静默回待机：不混合（`mixDuration = 0`），与序列 `reset()` 的静默重播口径一致。
   */
  const restoreIdleAfterReplaceReset = () => {
    if (!idleName) {
      return;
    }
    const data = state?.data?.skeletonData;
    if (
      data &&
      typeof data.findAnimation === 'function' &&
      !data.findAnimation(idleName)
    ) {
      return;
    }
    if (typeof state.setAnimation !== 'function') {
      return;
    }
    const entry = state.setAnimation(REPLACE_TRACK, idleName, true);
    if (entry) {
      entry.mixDuration = 0;
    }
  };

  /**
   * **取消当前动作与排队，回到待机**（N2）。
   *
   * 顺序要紧：先把状态引用清空、摘 listener，再清轨道 ⇒ 清轨道触发的旧
   * end/dispose 回调不会反过来动状态，也不会把旧动作的 `onAction`/回调再放出来。
   * 排队模式清 track 0 会连常驻序列一起清掉 —— 由调用方（`index.ts`）紧接着
   * 调 `idleSequence.reset()` 从起点静默接管；单独使用控制器时轨道为空。
   * `replace` 模型清 track 0 后自己把 track 0 放回常驻动画（见上）。
   */
  const reset = () => {
    if (controllerDisposed) {
      return;
    }
    /** 取消 overlay 淡入斜坡（并卸载 state.update 钩子），避免残留 */
    stopOverlayFade(false);
    if (pendingTimer) {
      window.clearTimeout(pendingTimer);
      pendingTimer = 0;
    }
    pendingQueue.length = 0;
    /** 取消/重置当前动作 ⇒ 通知宿主停止该动作的 looping 特效 */
    fireActiveActionEnd();
    /**
     * 摘掉所有挂过 listener 的 entry（当前在播的 + 排队等待接力的），
     * 并清空集合 —— 与 dispose 的清理口径一致，但不清控制器本身。
     */
    const prevActive = activeEntry;
    activeEntry = null;
    activeSource = null;
    activePriority = 0;
    textOnlyUntil = 0;
    attachedEntries.forEach((entry) => detach(entry));
    attachedEntries.clear();
    detach(prevActive);
    if (isOverlay) {
      state.clearTrack(TOUCH_TRACK);
    } else if (isReplace) {
      state.clearTrack(REPLACE_TRACK);
    } else if (queueTrack !== null) {
      state.clearTrack(queueTrack);
    }
    resetToSetupPose();
    if (isReplace) {
      restoreIdleAfterReplaceReset();
    }
  };

  /**
   * 清掉当前动作，准备换新的。
   *
   * ★ 顺序要紧：**先把引用摘掉、再清轨道**。
   * `clearTrack` 会**同步**触发旧 entry 的 `end`/`dispose` 监听，
   * 那里面的判据是 `activeEntry === entry`；若先清轨道再摘引用，
   * 旧监听会以为"自己的条目还活着"，把刚设好的新状态又抹掉。
   */
  const clearActive = () => {
    /** 换动作/销毁时先停 overlay 淡入（旧 entry 即将 clearTrack 或不再当前） */
    stopOverlayFade(false);
    const prev = activeEntry;
    activeEntry = null;
    activeSource = null;
    activePriority = 0;
    /**
     * ★ 纯台词字幕的停留登记一并撤销（2026-10-23）。
     *
     * `clearActive()` 的语义是"当前这条不再占着位置"。纯台词没有轨道，
     * 只靠 `textOnlyUntil` 表达占用；不在这里撤掉的话，`playAction` 里那句
     * `textOnlyUntil = 0` 就得单独维护，而 `dispose()` 走的是另一条路
     * （它调 `clearActive`，不调 `playAction`）⇒ 会漏。
     */
    textOnlyUntil = 0;
    if (!prev) {
      return;
    }
    /**
     * ★ 单轨道模式（`single` / `replace`）**不能** `clearTrack`：
     * - `single`：track 0 上有常驻序列，清掉会让角色露回 setup pose；且新动作只是
     *   排在旧的后面（"打断"退化为"接力"）。
     * - `replace`：要让随后的 `setAnimation(0, …)` 以当前动画作为 `mixingFrom`
     *   做 `mixIn` 交叉淡入；先 `clearTrack(0)` 会丢掉当前项、退化成硬切。
     * 只有叠加模式清 track 2。
     */
    if (isOverlay) {
      state.clearTrack(TOUCH_TRACK);
    }
  };

  /**
   * 真正开始播一个动作。调用前**必须**已经通过可打断性判定。
   *
   * ## ★★ 为什么**没有**"真正打断"那一套 API（2026-10-08 定案）
   *
   * 直觉上"立即播放"该是 `setAnimation`（它 dispose 掉当前的和排队的一切）。实测把它用在
   * **排队模式**上会当场退化：**起始跳变 158.8 单位、7 个部件瞬时消失**（`_regress/60` 的
   * A3/A4 直接 FAIL）—— 因为 `setAnimation` 会把常驻序列正演到一半的那条砍掉，
   * 从一个任意相位硬切进触摸动作的起手式。这正是本项目当初从"叠加"改"排队"要治的病。
   *
   * ⇒ `'immediate'` 的实现就是**"不再提前 return"**：照旧走 `clearActive()` + `addAnimation`，
   *   与改动前"触摸打断 greet/standby"走的是**同一条代码路径**，一行新的播放操作都没有。
   *   ⚠️ 在排队模式下它就表现为"接在序列之后"（挤掉正在播的触摸动作），
   *   这与该模式下改动前的行为完全一致，不是偷懒 —— 那条轨道与序列共用，硬抢必然出问题。
   */
  const playAction = (
    animationName: string,
    source: ActionSource,
    entry: DialogueEntry | null,
    manual = false
  ): boolean => {
    if (!animationName) {
      return false;
    }
    /**
     * ★★ **未知动画名 = 直接放弃，不要交给 spine**（2026-10-17）。
     *
     * `AnimationState.addAnimation(track, name, …)` 在找不到动画时是
     * **`throw new Error('Animation not found: …')`**（`AnimationState.ts:601-603`），
     * 不是静默失败 —— 一次点击会抛穿整个 mousedown 监听器。
     *
     * 什么时候会拿到不存在的名字：动作族换名是纯字符串推导
     * （`greet` + `_marry`），而真正有没有这条 clip 取决于骨架
     * （挂件骨架没有 `_marry`、个别皮肤的誓约态名不是"原名+后缀"）。
     * `index.ts` 启动时已把不一致的条目汇总打一条 error；这里是**最后一道闸门**，
     * 只 warn 一次（同一名字不重复刷屏），返回 `false` ⇒ 上层按"这次没播"处理。
     */
    if (
      state?.data?.skeletonData &&
      !state.data.skeletonData.findAnimation(animationName)
    ) {
      if (!warnedMissingAnim[animationName]) {
        warnedMissingAnim[animationName] = true;
        console.warn(
          '[touch] 骨架 %s 里没有动画 "%s" ⇒ 本次点击不播（核对 config.subtitle.actionPhase / phaseAnimations）',
          options.skeletonFile,
          animationName
        );
      }
      return false;
    }
    clearActive();
    /**
     * ★ 换动作前先把骨架复位到 setup pose（2026-09-28）。
     *
     * 覆盖的是"**被清掉的那个动作改过、而接下来的在播动画没人覆盖**"的通道
     * —— 典型就是 `chat` 独占的 5 条（见 `resetToSetupPose` 的注释）。
     * 不复位 ⇒ 它们会停在被打断那一刻的取值（"嘴型/部件卡住"）。
     *
     * 顺序：`clearActive()`（清轨道）之后调，避免与 `clearTrack` 同步触发的
     * `end/dispose` 监听互相干扰；`resetToSetupPose` 只改 local 值，
     * 下一帧 `state.apply()` 会把常驻动画的通道重新写满。
     */
    resetToSetupPose();

    /**
     * 三种模型的开始方式（2026-12-27 追加 `replace`）：
     * - `overlay`：`addAnimation(2, …)` —— 叠在 track 0 常驻之上；
     * - `single`：`addAnimation(queueTrack, …)` —— 排在 track 0 当前项之后
     *   （delay 会被 `addAnimationWith` 改写成"上一条的剩余时长"）；
     * - `replace`：`setAnimation(0, …)` —— **立即替换** track 0 当前项；
     *   `setCurrent` 会把旧 current 挂成 `mixingFrom`，随后显式写 `mixDuration = mixIn`
     *   做交叉淡入（游戏 `SkeletonAnimation.AnimationState.SetAnimation` 等价路径）。
     *   ⚠️ 因此 `replace` 路径**不能**像 overlay 那样先清轨（`clearActive` 已按模型分支）。
     */
    const targetTrack = isReplace
      ? REPLACE_TRACK
      : isOverlay
      ? TOUCH_TRACK
      : (queueTrack as number);
    const trackEntry = isReplace
      ? state.setAnimation(REPLACE_TRACK, animationName, false)
      : isOverlay
      ? state.addAnimation(TOUCH_TRACK, animationName, false, 0)
      : state.addAnimation(queueTrack as number, animationName, false, 0);
    if (!trackEntry) {
      return false;
    }
    /**
     * ★ 叠加模式：动作轨道用 `MixBlend.setup`（2026-12-24，REPORT_Spine叠加播放晚首帧弹跳）。
     *
     * 叠加时 track 0 常驻 idle 先写满自己的通道，track 2 的动作默认 `replace`
     * 在 `time < frames[0]` 时**什么都不写** ⇒ 动作首个关键帧晚于 t=0 的共享通道
     * 在首帧生效前沿用 idle 当时的值，首帧一生效就瞬间跳到动作值（可见弹跳）：
     *   - Freesia_S5：`bone103:Translate` 首帧 1.633s → 手掌 BU4 跳 79.7 单位；
     *   - Asuna_S9：`bone99/bone101:Translate` 首帧 0.167s → 眼睑/脸部在眨眼
     *     窗口内被 idle 带向闭眼，随后瞬间弹回（峰值约 44 单位）。
     * `MixBlend.setup` 在 `time < frames[0]` 时把通道写回 setup 值（与动作单独
     * 在 track 0 播放时的语义一致），alpha=1 且 `time >= frames[0]` 时数值与
     * `replace` 相同；动作没有时间轴的通道不受影响，仍由 track 0 idle 驱动。
     *
     * ⚠️ 收尾/接力前必须把该 entry 的 `mixBlend` 复位回 `replace`（见 complete
     * 监听里的复位）：`applyMixingFrom` 在混出时用 `from.mixBlend`，若是 setup，
     * 0.25s 混出会淡向 setup pose 而不是 track 0 的 idle，收尾反而出现新跳变
     * （实测 Asuna_S9 `endJump` 6.69 → 80.44，Freesia_S5 13.87 → 106.9）。
     */
    if (isOverlay) {
      trackEntry.mixBlend = threejsSpine.MixBlend.setup;
    }
    /**
     * ★ mixDuration：显式写入规则（2026-12-27，TODO §1.8 #4）。
     *
     * `mixIn` 已按 `config.spine.mixIn` > 骨架/状态 `defaultMix` > 旧版 0.25 解析
     * （见 `resolveMixDuration` 与 `readSkeletonDefaultMix`）。
     *
     * - **单轨道模式**（`single` / `replace`）：**总是**显式写。
     *   `AnimationState.ts:731` 只在 `last == null` 时把它归 0，这里 last 非空
     *   （`single` 排在常驻动作/序列后面；`replace` 的 `setAnimation` 把旧 current
     *   挂成 `mixingFrom`）⇒ 取的是 `data.getMix()`；而本运行时
     *   `AnimationStateData.defaultMix` 恒为 0（不读骨架）⇒ 不显式给就还是硬切
     *   （实测：触摸起始帧跳变 17.0 → 设 0.25 后 2.3）。
     * - **叠加模式**（`overlay`）：旧行为是保持不设（=0；track 2 先清轨，
     *   `addAnimation` 建出的 entry 无 mixingFrom），已在 `TOUCH_MIX_OUT` 注释里验证过。
     *   只有**显式配置**了 `spine.mixIn` 或骨架/状态带 `defaultMix` 时才显式写
     *   （`overlayMixInExplicit`）⇒ 不写任何新字段时老工程逐位不变。
     *   ⚠️ 叠加立即入场的 entry 无 `mixingFrom`，`mixDuration` 在 Spine 3.8 不起作用；
     *   真正的进入淡入由 `startOverlayFade` 的 `alpha 0→1` 斜坡完成（P2-3）；这里写
     *   `mixDuration` 同时服务 `pendingQueue` 接力项（它成为当前项时带 `mixingFrom`）。
     */
    if (!isOverlay || overlayMixInExplicit) {
      trackEntry.mixDuration = mixIn;
    }
    activeEntry = trackEntry;
    activeSource = source;
    /**
     * ★ 真动作开播 ⇒ 撤掉"纯台词还在停留"的登记（2026-10-23）。
     *
     * 纯台词的字幕此刻会被 `showDialogue` 换成这一条的（动作与字幕同源）；
     * 若旧登记还留着，`isBusy()` 会在一段不相干的时间里继续返回 true。
     */
    textOnlyUntil = 0;
    activePriority =
      entry && typeof entry.pick?.priority === 'number'
        ? entry.pick.priority
        : 0;

    /**
     * ★★ 动作**真正开播**时的一次性通知闸（2026-12-17，P1-4）。
     *
     * ## 为什么不再在 `addAnimation` 之后同步回调
     *
     * 排队模式（`queueTrack !== null`）下 `addAnimation` 只是把动作**排到当前常驻动作
     * 后面**，可能要等几秒（最长 greet 约 11s）才真正开始。改前在这里同步调 `onAction`
     * ⇒ 点击瞬间就出字幕/放语音/`eventLog.commit` 扣配额，动作却还没登场。
     *
     * ## 现在的两条路径（必须只触发一次）
     *
     * - **无排队前驱**（叠加模式先 `clearTrack`，`addAnimation` 内部直接 `setCurrent`）：
     *   Spine 的 `start` 在 `addAnimation` 返回**之前**就 drain 掉了（那时 listener 还没挂上）
     *   ⇒ 下面用 `state.getCurrent(targetTrack) === trackEntry` 判定"已经是当前项"，
     *     当场调用 `fireStarted()`，保持 `trigger()` 后的同步可观测性（`_regress/68` 等）。
     * - **排在队尾**（`getCurrent !== trackEntry`）：由 `listener.start` 在 Spine
     *   把它切换为当前项时调用 `fireStarted()`。若它在开播前被 `dispose`/覆盖
     *   （例如序列 `setAnimation` 的 `disposeNext`），`actionCancelled` 会拦住回调。
     *
     * ★ 计数（`firedCount/greetCount/standbyCount`）一并挪进 `fireStarted` ——
     *   它们描述的是"真的开播的动作"，与字幕/记账同口径。
     */
    let actionStarted = false;
    let actionCancelled = false;
    let actionEnded = false;
    const fireEnded = () => {
      if (actionEnded) {
        return;
      }
      actionEnded = true;
      /**
       * ★ 只对**当前仍是活动动作**的条目触发 `onActionEnd`。换动作（replace 的
       * `setAnimation` 把旧条目挂成 `mixingFrom`、overlay 的 `clearTrack` 延后
       * drain）时，旧条目的 `end` 会在新动作开播**之后**才到；若无条件回调，
       * 宿主 `stopActionEffects()` 会把新动作正在循环的粒子特效一并停掉。
       * 旧条目被取代时 `fireStarted()` 已把 `activeActionEnd` 换成新闭包，
       * 这里比对即天然挡住过期回调。
       */
      const isActive = activeActionEnd === fireEnded;
      if (isActive) {
        activeActionEnd = null;
      }
      if (isActive && actionStarted && onActionEnd) {
        onActionEnd();
      }
    };
    const fireStarted = () => {
      if (actionStarted || actionCancelled || controllerDisposed) {
        return;
      }
      actionStarted = true;
      activeActionEnd = fireEnded;
      if (source === 'touch') {
        firedCount++;
      } else if (source === 'greet') {
        greetCount++;
      } else {
        standbyCount++;
      }
      if (onAction) {
        const payload: ActionPlayPayload = {
          source,
          animation: animationName,
          entry,
        };
        /** 手动标记随本次播放走（不写 `manual:false`，保持旧载荷形状） */
        if (manual) {
          payload.manual = true;
        }
        onAction(payload);
      }
    };

    // 挂在**该 entry 自己**上，而不是全局 addListener：
    // 全局监听要额外过滤"是不是我这条 track"，且会被别的 mesh 的 state 触发。
    attachedEntries.add(trackEntry);
    trackEntry.listener = {
      start: () => {
        /** 真正成为轨道当前项 ⇒ 到这里才算"开播"（排队项在此时才回调） */
        fireStarted();
        /** overlay 立即入场且无 mixingFrom ⇒ 启动 alpha 淡入（排队/接力项带 mixingFrom 时跳过） */
        if (isOverlay) {
          startOverlayFade(trackEntry);
        }
      },
      interrupt: () => undefined,
      end: () => {
        attachedEntries.delete(trackEntry);
        // 兜底：若 complete 之后又被 end（例如被高优先级轨道打断），也要清标记
        if (activeEntry === trackEntry) {
          activeEntry = null;
          activeSource = null;
          activePriority = 0;
        }
        fireEnded();
      },
      dispose: () => {
        /**
         * ★ 开播前被丢弃 ⇒ 永不再回调（P1-4）。
         *   典型：排队的动作被序列 `setAnimation` 的 `disposeNext` 清掉。
         */
        attachedEntries.delete(trackEntry);
        actionCancelled = true;
        if (activeEntry === trackEntry) {
          activeEntry = null;
          activeSource = null;
          activePriority = 0;
        }
        fireEnded();
      },
      complete: () => {
        attachedEntries.delete(trackEntry);
        /**
         * 淡入中途就播完（动作短于 mixIn）：先把 alpha 归 1 并卸载斜坡，
         * 避免后续 mix-out 的 `from.alpha` 打折 / 留下钩子。
         */
        if (overlayFade && overlayFade.entry === trackEntry) {
          stopOverlayFade(true);
        }
        /**
         * ★ 收尾/接力前必须把叠加轨道的 `MixBlend.setup` 复位回 `replace`
         * （2026-12-24）。`setEmptyAnimation(2, mixOut)` 的混出与
         * pendingQueue 里"下一条接在前一条后面"都会走 `applyMixingFrom`，
         * 它取的是 `from.mixBlend`；保持 setup 会让混出淡向 setup pose 而非
         * track 0 的 idle（收尾跳变 6.69 → 80.44）。复位后与旧行为一致。
         */
        trackEntry.mixBlend = threejsSpine.MixBlend.replace;
        if (activeEntry !== trackEntry) {
          return;
        }
        activeEntry = null;
        activeSource = null;
        activePriority = 0;
        /** 动作自然播完 ⇒ 通知宿主停止该动作的 looping 特效（所有模型） */
        fireEnded();
        /**
         * ★ `'queue'` 模式（`overlay` / `replace` 专用）：还有排队的 ⇒ **别交还/别混出**，
         * 直接接下一条。
         *
         * - `single` 模型不走这里（它用 spine 自己的 track 队列，待播项不在 `pendingQueue`）。
         * - `replace` 模型**不能**用 `addAnimation` 排到 track 0：`setAnimation` 会先
         *   `disposeNext` 丢掉队列项，且动作完成后的 `onActionFinished → resumeIdle`
         *   会覆盖它；因此与 overlay 共用本模块的 1 槽 `pendingQueue`，播完由本回调接力。
         *
         * 为什么走宏任务：此刻正处在 `AnimationState.update()` 的 complete 回调里，
         * 再同步 `addAnimation`/`setAnimation` 会重入同一条 update。这与"序列 resume
         * 要等一个宏任务"是同一个理由（见 `trigger` 里的交接保护）。这 0 毫秒的间隔里
         * 画面停在上一条的末帧，紧接着由新动作的 mix 淡入，看不见停顿。
         */
        if ((isOverlay || isReplace) && pendingQueue.length) {
          const next = pendingQueue.shift() as PendingAction;
          pendingTimer = window.setTimeout(() => {
            pendingTimer = 0;
            playAction(next.animation, 'touch', next.entry, next.manual);
          }, 0);
          return;
        }

        /**
         * ★ 单轨道模式（`single` / `replace`）：把轨道**交还**给常驻序列或常驻动画。
         * 这里绝不能 `clearTrack`，那条轨道上还挂着常驻内容，清掉会露出 setup pose。
         * 序列收到回调后会走一个宏任务再 `setAnimation(0, 下一条)` 继续；
         * 无序列时由 `index.ts` 交给 `SpineAnimator.resumeIdle(mixOut)`（同样异步）。
         */
        if (!isOverlay) {
          if (onActionFinished) {
            onActionFinished(mixOut);
          }
          return;
        }

        /**
         * （叠加模式）收尾 = `setEmptyAnimation(2, mixOut)`（★ 2026-09-28 由
         * `clearTrack(2)` 改来，为了同时消灭"一帧突兀变化"与"嘴型/部件卡住"；
         * `mixOut` 缺省 = 旧版 `TOUCH_MIX_OUT` 0.25，可由 config/骨架覆盖）。
         *
         * ★ 旧注释担心 `setEmptyAnimation` 会留下长期不清的 `<empty>` —— **实测不成立**：
         *   `setEmptyAnimation(2, mix)` 走 `setAnimationWith(2, emptyAnimation, false)`
         *   并把旧 entry 挂成 `mixingFrom`（`AnimationState.ts:658-663`）；混出走完后
         *   `update()` 的 mixingFrom 处理链（:148-157）把它摘掉，下一帧 :142 的清空条件
         *   （`next == null && mixingFrom == null`）随即满足 ⇒ `tracks[2] = null`。
         *   实测三组收尾（clear / empty(0) / empty(0.25)）在 1s 后 track2 **均已清空**
         *   （见 `_regress/61_诊断_动画通道与残留.ts` 的输出）。
         *
         * ★ 为什么必须要"混出"而不是"瞬间清"（两组实测数字见 `TOUCH_MIX_OUT` 注释）：
         *   ① 跳变：clearTrack 那一帧最大骨位移 **154.2** → empty(0.25) **19.2**
         *      （idle 稳态帧间仅 3.7）—— 修掉"回待机时一帧突兀变化"。
         *   ② 残留：clearTrack 后 chat 独占的 5 条通道停在 chat 末帧；`setEmptyAnimation`
         *      的 mix-out 会把它们混回 setup pose（未复位数 4 → 0）—— 修掉"嘴型卡住"。
         *
         * ★ 兜底：这 `mixOut` 秒内用户又点击 ⇒ `clearActive()` 的 `clearTrack(2)` 会把
         *   残留的 empty/mixingFrom 链清干净，且 `playAction` 会先 `resetToSetupPose()`。
         */
        state.setEmptyAnimation(TOUCH_TRACK, mixOut);
      },
      event: () => undefined,
    };

    /**
     * ★ 无排队前驱的立即路径：`addAnimation` 在空轨上 / `setAnimation` 替换当前项时
     *   **同步 drain `start`** —— 那时我们的 listener 还没挂上，所以这里补发一次
     *   （`overlay` / `replace` 都走这条；`single` 排到队尾时 `getCurrent` 仍是旧前驱
     *   ⇒ 留给 `listener.start`）。
     *
     * ⚠️ `getCurrent` 缺失/返回空（回归里的极简 state 桩）⇒ 无从判断排队，
     *    按"立即路径"补发，保持旧调用方的同步可观测性。
     */
    const headAfterAdd =
      typeof state.getCurrent === 'function'
        ? state.getCurrent(targetTrack)
        : null;
    if (!headAfterAdd || headAfterAdd === trackEntry) {
      fireStarted();
      /** overlay 立即入场：无 mixingFrom 时启动 alpha 淡入（缺省 mixIn=0 时不装钩子） */
      if (isOverlay) {
        startOverlayFade(trackEntry);
      }
    }
    return true;
  };

  /**
   * 塞进待播槽（`overlay` / `replace` 的 `'queue'` 专用）。超出容量 ⇒ **丢掉最老的**，留最新那条。
   *
   * ⚠️ **返回 false**（`trigger` 的契约是"这次有没有真的播起来"）—— 排进队里的这一下
   *   此刻并没有播；它会在当前这条 `complete` 时另起一次播放（那时才计 `firedCount`）。
   *   若这里返回 true，`playTouch` 会把 `lastPick` 记成"已经播过"，探针读数就骗人了。
   */
  const enqueuePending = (
    animationName: string,
    entry: DialogueEntry | null,
    manual = false
  ): boolean => {
    if (pendingQueue.length >= TOUCH_QUEUE_MAX) {
      pendingQueue.shift();
    }
    pendingQueue.push({ animation: animationName, entry, manual });
    return false;
  };

  /**
   * 播一个动作的**唯一闸门**：所有来源都从这里进，打断规则只判一次。
   * 规则本身在 `decideAction`（纯函数，可单测）；这里只负责副作用（计数、`isIdle` 校验）。
   */
  const trigger = (
    entry: DialogueEntry | null,
    source: ActionSource,
    manual = false
  ): boolean => {
    const animationName = entry?.animation ?? '';
    /**
     * ★★ **纯台词事件**（有 `text`/`voice`、没有 `animation`）—— 2026-10-23 新增。
     *
     * ## 为什么不能像以前那样直接 `return false`
     *
     * `config.type.ts:879` / `:972` 从 2026-10-18 起就允许这种形状（`E_EVENT_EMPTY`
     * 只判"既无 animation 又无 text"），`eventValidate` 放行、档案把它算进池
     * ⇒ **漏斗会正常选中它**。但改前这里与 `index.ts` 的 `playEvent` 双双硬拒
     * `!entry.animation` ⇒ 选中即空转：
     *   - 该 tick 白白消耗（`selectEvent` 已经把它从候选里取出来了）；
     *   - 若它是某类里**唯一**一条，那个通道就整条哑掉；
     *   - 全程零日志、计数器不涨，用户只看到"待机/问候再也没动静了"。
     *   这与 `weight: 0` 占档那个线上 bug 是同一种静默失效形态。
     *
     * ## 语义：不占轨道，只广播字幕
     *
     * 纯台词事件**不碰 spine**：不过闸门（没有动作要抢轨道）、不 `clearActive()`
     * （不该打断正在演的动作）、不计 `firedCount` 之类"动作计数"。
     * 只调 `onAction` 且 `animation` 传**空串**，由 `index.ts` 的 `showDialogue`
     * 走"只出字幕/语音"的分支。
     *
     * ## 为什么这就是"占用"了
     *
     * 字幕要停留几秒。若它不登记为"有事在做"，`tickStandby` 会在下一拍就再抽一条
     * ⇒ 台词互相打断。⇒ 必须挂到 `activeEntry` 之外的一份状态上，见 `textOnlyUntil`。
     *
     * ⚠️ 判据写的是 `entry && !animationName`（而不是 `!animationName`）：
     *     `entry === null` 是"只播动作但没配台词"的老路径，由 `playTouch` 的随机
     *     动画名兜底处理，**不能**在这里被当成纯台词而静默吞掉。
     */
    if (entry && !animationName) {
      /**
       * 该条**一条内容都没有**（既无 text 也无 voice）⇒ 真没什么可播。
       * 正常情况下 `E_EVENT_EMPTY` 已在校验阶段 reject 掉它，这里只兜"没跑校验"
       * 的路径（回归 / 探针手工喂表），保持"不静默"：计一次 skip 并 warn 一次。
       */
      const hasText = typeof entry.text === 'string' && !!entry.text;
      const hasVoice = typeof entry.voice === 'string' && !!entry.voice;
      if (!hasText && !hasVoice) {
        const ek = eventKeyOf(entry) || '(无 id)';
        if (!warnedEmptyEvent[ek]) {
          warnedEmptyEvent[ek] = true;
          console.warn(
            '[touch] 事件 "%s" 既没有 animation 也没有 text/voice ⇒ 无法播放（应由 E_EVENT_EMPTY 在校验期拦住）',
            ek
          );
        }
        skippedCount++;
        return false;
      }
      /**
       * 与动作路径一致：**忙就不插嘴**（自动事件之间不互相打断）。
       *
       * ⚠️ 这里**故意不看 `feedbackMode`**：纯台词没有轨道可抢，`'immediate'` 的语义
       * （"打断正在播的动作"）对一条只有字幕的事件没有意义；而用户点击一条纯台词时
       * 也不该把画面上的动作砍掉。⇒ 统一"忙则让位"，与 `decideAction` 对自动事件的口径一致。
       */
      if (activeEntry || pendingQueue.length > 0) {
        skippedCount++;
        return false;
      }
      textOnlyUntil = Date.now() + textOnlyDurationMs(entry);
      lastPick = '(纯台词)';
      if (onAction) {
        /** ⚠️ `animation` 传空串 = "本次没有动作"（见 `ActionPlayPayload` 的注释） */
        const payload: ActionPlayPayload = {
          source,
          animation: '',
          entry,
        };
        /** 手动标记与动作路径同口径（不写 `manual:false` 以保持旧载荷形状） */
        if (manual) {
          payload.manual = true;
        }
        onAction(payload);
      }
      return true;
    }
    if (!animationName) {
      return false;
    }

    const decision = decidePlay(
      activeEntry
        ? { source: activeSource as ActionSource, priority: activePriority }
        : null,
      {
        source,
        priority:
          typeof entry?.pick?.priority === 'number' ? entry.pick.priority : 0,
        interrupt: entry?.pick?.interrupt === true,
      },
      feedbackMode
    );
    if (decision === 'skip') {
      skippedCount++;
      return false;
    }
    if (decision === 'reject') {
      return false;
    }
    /**
     * ★ `'queue'` 的落点：判的是"播放模式"，不是"有没有 interrupting 权限"。
     *
     * · **`single` 排队模式**（`queueTrack !== null`）：spine 自己的 track 队列就够了
     *   —— `addAnimation` 天然排在正在播的那条之后，不用我们中介。
     * · **`overlay` / `replace`**：没有可复用的 track 队列（`replace` 的
     *   `setAnimation` 还会 `disposeNext` 丢掉排队项）⇒ 塞进 `pendingQueue`，
     *   由当前这条的 `complete` 回调接着播（见那里的注释）。
     *
     * ⚠️ 两条路都是"这次不立刻播" ⇒ 返回 false（`playTouch` 据此不记 `lastPick`）。
     */
    if (decision === 'queue') {
      return queueTrack !== null
        ? playAction(animationName, source, entry, manual)
        : enqueuePending(animationName, entry, manual);
    }

    /**
     * 触摸还额外要求 track 0 处于 idle。
     *
     * 闸门只保证"轨道没被动作占着"，但 track 0 可能已经不在 idle 了
     * （例如被模板的 `cursorPress` 机制切到别的常驻动画）。
     * 那种情况下再塞触摸动画，等它播完 `clearTrack(2)` 露出来的是**另一个**常驻动画，
     * 画面会莫名其妙地不回 idle —— 所以这里挡住。
     */
    /**
     * ★ 单轨道模式（`single` / `replace`）下这条判据**不适用**（2026-09-27）。
     *
     * 那时 track 0 上无论是什么（idle / 序列条目 / 我们自己排的问候或触摸）
     * 都由本模块 + 序列（`single`）或本模块自己（`replace`）掌管，
     * "能不能再播一个"完全由上面的闸门决定。
     * 若还留着这条：序列里没配 `greet` 时，问候一播（`greet` 不在 `idleNames` 里）
     * ⇒ 判据恒假 ⇒ **问候期间怎么点都没反应**。
     */
    if (isOverlay && source === 'touch' && !isIdle()) {
      skippedCount++;
      return false;
    }

    /**
     * ★ 排队模式的「交接中」保护（2026-09-27；**2026-12-17 P1-5 放宽到所有来源**）。
     *
     * 动作 `complete` 后 `activeEntry` 立刻置空，但序列要等一个宏任务才
     * `setAnimation` 接管常驻轨道 ⇒ **这一帧里轨道上还挂着上一条已播完的动作**。
     * 此时若放行新动作，它会 `addAnimation` 排在那条后面，随即被序列
     * `setAnimation` 的 `disposeNext` 丢掉 —— 表现为"点了没反应"。
     *
     * ## 为什么不能只判 `source === 'touch'`（P1-5）
     *
     * greet / standby 走同一个 `trigger`，它们的 `complete` 同样把 `activeEntry`
     * 置空、同样在 `onActionFinished → idleSequence.resume()` 的宏任务窗口里留下
     * "轨道上挂着刚播完的自动动作"。若此时只挡住触摸，自动通道的新动作会被接受
     * （回调已发/字幕已显示/配额已扣）却在下一拍被序列的 `setAnimation` 丢掉。
     * ⇒ 判据对**所有来源**一视同仁：交接窗口内一律拒绝，调用方拿到 `false`
     *   ⇒ 不会 `commit`/`showDialogue`（自动通道下次 tick/信号可再试）。
     *
     * 判据直接复用 `idleNames`：轨道上既有内容、偏偏不是常驻动画，
     * 又没有在册的动作 ⇒ 正处在交接窗口，挡住。
     */
    if ((queueTrack !== null || isReplace) && !activeEntry) {
      const handoffTrack = isReplace ? REPLACE_TRACK : (queueTrack as number);
      const head = state.getCurrent(handoffTrack);
      const onTrack = head?.animation?.name ?? '';
      if (onTrack && idleNames.indexOf(onTrack) < 0) {
        skippedCount++;
        return false;
      }
    }

    /**
     * ★ `'immediate'`：三种模型的落点都在 `playAction` 里按 `playbackModel` 分支：
     *   - `overlay`：`clearActive()` 已先清 track 2 ⇒ `addAnimation` 立刻接手（旧行为）；
     *   - `single`：`addAnimation(0, …)` 排在序列之后（旧行为，见 `playAction` 注释）；
     *   - `replace`：`setAnimation(0, …)` 立即替换当前项 + `mixIn`（游戏等价路径）。
     */
    return playAction(animationName, source, entry, manual);
  };

  /** 点击热区 → 播一条触摸念白。返回是否真的播了 */
  const playTouch = (zoneId: string): boolean => {
    let entry: DialogueEntry | null = null;
    let animationName = '';

    /**
     * ★★ 取条交给**漏斗**（`options.pick`）—— 本模块不再自己抽。
     *   条件 / 冷却 / 配额 / 优先级都在 `index.ts` 的 `resolveEvent` 里，
     *   这里只负责"拿到什么就播什么"，以及"空池时退化为随机动画名"。
     */
    entry = pickEntry(zoneId);
    animationName = entry?.animation ?? '';
    /**
     * ★★ **纯台词事件不能走"随机动画名"兜底**（2026-10-23）。
     *
     * 下面那条兜底的本意是"**池里抽不到条目**时随便播个动作"。而纯台词事件是
     * "抽到了、但它就是没有动作"——两者语义完全不同：给它补一个随机动画名，
     * 等于把作者写的"只出字幕"变成"出字幕 + 一个不相干的手势"，比不播更糟。
     *
     * ⚠️ 判据必须写成 `entry && !animationName`：`entry === null` 才是"池空"，
     *    那条要继续走兜底（老行为，`_regress` 覆盖着）。
     */
    if (entry && !animationName) {
      const played = trigger(entry, 'touch');
      if (played) {
        lastPick = '(纯台词)';
      }
      return played;
    }
    if (!animationName) {
      // 没配字幕池 ⇒ 退回"只随机挑动画名"的老行为
      const i = Math.min(
        touchNames.length - 1,
        Math.max(0, Math.floor(random() * touchNames.length))
      );
      animationName = touchNames[i] ?? '';
    }

    if (!animationName) {
      return false;
    }
    /**
     * ★★ `entry` 为 `null` 时**不能**直接 `trigger(null)` —— `trigger` 第一步读的是
     *   `entry?.animation`，拿到空串就立刻 `return false`，于是上面那条"退化为随机
     *   动画名"的兜底完全失效：点击既不播动作、也不进 `skippedCount`、还不打日志，
     *   表现为"点了完全没反应"（2026-10-18 排查 `weight:0` 占档时一并发现）。
     *
     *   ⇒ 用一个**只带动画名**的临时条目过闸门：动作照播、没有台词/语音
     *     （`text`/`voice` 都缺省），与"池空 ⇒ 只播动作"的原意一致。
     */
    const played = trigger(
      entry ?? ({ animation: animationName } as DialogueEntry),
      'touch'
    );
    if (played) {
      lastPick = animationName;
    }
    return played;
  };

  const onMouseDown = (event: MouseEvent) => {
    // 先判区域：落在热区之外就什么都不做（也算一次"没命中"，便于统计）
    const hit = hitTestZonesDetailed(
      zones,
      event.clientX,
      event.clientY,
      window.innerWidth,
      window.innerHeight
    );
    lastHitZone = hit.zone ? hit.zone.id : '';
    lastHitCandidates = hit.candidates.map((z) => z.id);
    if (onZoneHit) {
      onZoneHit(hit);
    }
    if (!hit.zone) {
      missCount++;
      return;
    }
    playTouch(hit.zone.id);
  };

  // 用 mousedown 而不是 click：
  //   - 探针已实测 WE 桌面下两者都能收到（`_探针_实验结论.md`）；
  //   - mousedown 响应更跟手（click 要等 mouseup 才算）。
  document.addEventListener('mousedown', onMouseDown, false);

  return {
    dispose: () => {
      /**
       * ★ 先标记销毁：排队模式下已排进 track 0 队列的动作销毁后仍可能被 Spine
       *   拉到当前项 ⇒ `start` 不能再回调（P1-4）；`dispose()` 不负责清 track 0
       *   （那条轨道还挂着常驻序列，见 `clearActive` 的注释）。
       */
      controllerDisposed = true;
      stopOverlayFade(false);
      document.removeEventListener('mousedown', onMouseDown, false);
      if (pendingTimer) {
        window.clearTimeout(pendingTimer);
        pendingTimer = 0;
      }
      pendingQueue.length = 0;
      fireActiveActionEnd();
      const prevActive = activeEntry;
      /**
       * ★ 摘掉**全部** trackEntry.listener（审查 P2）：`clearActive()` 在排队模式下不清
       *   track 0，当前在播的与队列里等待接力的 entry 都还挂在轨道上 ⇒ 只清 activeEntry
       *   会漏掉其余监听闭包，它们之后仍可能收到 start/complete/dispose。
       *   销毁后控制器不再有任何回调义务。
       */
      attachedEntries.forEach((entry) => detach(entry));
      attachedEntries.clear();
      clearActive();
      detach(prevActive);
    },
    reset,
    trigger,
    /** 见类型注释：与点击同路径、不过闸门、`entry = null`（不出台词） */
    playAnimation: (name: string) => playAction(name, 'touch', null),
    /**
     * 正在播 = 有 track entry / 有待播 / **有一条纯台词字幕还在停留**。
     *
     * ★ 最后一项是 2026-10-23 补的：纯台词不占轨道，`activeEntry` 恒为空，
     *   漏掉它会让待机 tick 在字幕还在屏幕上时再插一条（台词互相打断）。
     *   判据与 `textOnlyUntil` 的注释一致：到期即自动失效。
     */
    isBusy: () =>
      !!activeEntry || pendingQueue.length > 0 || Date.now() < textOnlyUntil,
    playingAnimation: () => activeEntry?.animation?.name ?? '',
    snapshot: () => ({
      idleName,
      touchNames,
      poolSize,
      /**
       * 与 `isBusy()` **同一口径**（含纯台词停留）——
       * 这两个读数必须一致，否则探针会说"空闲"而待机 tick 说"忙"。
       */
      busy:
        !!activeEntry || pendingQueue.length > 0 || Date.now() < textOnlyUntil,
      playing: activeEntry?.animation?.name ?? '',
      source: activeSource ?? '',
      firedCount,
      greetCount,
      standbyCount,
      queuedCount: pendingQueue.length,
      skippedCount,
      missCount,
      lastPick,
      lastHitZone,
      lastHitCandidates: lastHitCandidates.slice(),
      zones,
    }),
  };
};
