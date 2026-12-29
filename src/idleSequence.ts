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
 * 常驻动作序列 —— 用「固定动作 / 固定动作序列」顶替 idle。
 *
 * ## 为什么单独一个文件
 *
 * 与 `touch.ts`（用户触发）分工：本模块**只管 track 0**，即"角色没事干的时候在演什么"。
 *
 * ## ★ 与触摸的两种共存方式（2026-09-27）
 *
 * | 场景 | 触摸怎么播 | 本模块要做什么 |
 * |---|---|---|
 * | **未启用序列**（track 0 = idle 循环） | 叠加在 track 2 | **什么都不用做**（互不干扰，播完 `clearTrack(2)` 就露出 idle） |
 * | **启用序列**（本模块接管 track 0） | **排队到 track 0 队尾，顺序播放** | `complete` 时若发现队里有东西 ⇒ **让位不推进**；对方播完调 `resume()` 继续 |
 *
 * 为什么启用序列时要改成排队：两条轨道同时播会让 track 2 的 ColorTimeline
 * **覆盖** track 0 设好的 slot 透明度，正被序列显示着的部件会被压成透明（"部件消失"）；
 * 顺序播放则同一时刻只有一条轨道在驱动骨架，从根上没有冲突。
 *
 * ## ★ 轨道与 loop 的选择（这里最容易写错）
 *
 * | `items` 长度 | 设置 | 理由 |
 * |---|---|---|
 * | **1**（固定动作） | `setAnimation(0, name, **loop=true**)` | 就是要它**反复播同一个动作** |
 * | **> 1**（序列） | `setAnimation(0, name, **loop=false**)` + 监听 `complete` 接下一条 | loop=true 的话 `complete` 的语义变成"每圈结束"，会自己拖自己 |
 *
 * ## ★ 推进为什么走 `setTimeout` 而不是在 `complete` 回调里同步 `setAnimation`
 *
 * `complete` 是在 `AnimationState.update()` 的 apply 循环**内**同步分发的；
 * 在回调里直接改 `tracks[0]` 等于边遍历边改集合。延到一个宏任务再改，
 * 与 `gapMs > 0` 共用同一条路径（`gapMs = 0` 就是 `setTimeout(..., 0)`）。
 *
 * ## 暂停语义（**不需要**额外处理）
 *
 * WE 暂停 / 标签页隐藏时 `requestAnimationFrame` 停 ⇒ `spineAnimator.update()`
 * 不跑 ⇒ track 时间不推进 ⇒ **`complete` 不会触发** ⇒ 序列自然停住。
 * 定时器只在 `complete` 之后才排，所以隐藏期间不会有"偷偷推进"。
 * ⇒ **刻意不实现 `pause()/resume()`**：两路信号调同一个函数是重复的复杂度，
 * 而且没必要（见既有教训：两路信号 ⇒ 函数必须幂等，多写一处就多一处风险）。
 */

import * as threejsSpine from 'threejs-spine-3.8-runtime-es6';
import {
  DialogueEntry,
  EventKeyInput,
  IdleSequenceConfig,
  IdleSequenceItem,
} from './config.type';
import { findByEventKey } from './dialogue';
import { normalizeEventKey } from './eventModel';
/**
 * 混合时长解析与 `touch.ts` 共用同一份纯函数（优先级 config > 骨架 defaultMix >
 * 旧版 0.25；Spine 3.8 的 SkeletonData 不带 defaultMix 的事实见该处注释）。
 * 只在 `options.mixIn` 显式给出或骨架带 `defaultMix` 时才给条目间切换启用 mix；
 * 两者都无 ⇒ 仍硬切 0（旧行为逐位不变）。
 */
import {
  isValidMixDuration,
  LEGACY_SPINE_MIX,
  readSkeletonDefaultMix,
  resolveMixDuration,
} from './touch';

/** 常驻轨道。触摸/问候/待机在 track 2，互不干扰。 */
export const IDLE_TRACK = 0;

/** 解析后的一条序列项。此时动画名已确认在骨架里存在 */
export type ResolvedSequenceItem = {
  animation: string;
  /** 该项对应的念白条目；`null` = 只播动作、不出台词 */
  entry: DialogueEntry | null;
};

export type IdleSequenceController = {
  /**
   * 本序列会播到的全部动画名。
   *
   * 给 `touch.ts` 当"可接受为常驻态"的集合 —— 序列接管 track 0 后，
   * track 0 上的名字不再恒等于 `idle`，`isIdle()` 的判据必须跟着放宽，
   * 否则**触摸会永远播不出来**（判据要求 track 0 恰好是 idle）。
   */
  animationNames: () => string[];
  /**
   * 立即切到下一条（末尾回到开头）。供探针/验证脚本用，也用于 `startIndex` 之外的手动跳转。
   *
   * ⚠️ 它是 `setAnimation`（强制切换），会**丢掉队里排着的动作**（触摸）。
   * 正常玩法不走这条路；只有在调试/验证里想强行跳转时才会付这个代价。
   */
  next: () => string;
  /**
   * 把常驻轨道交还给序列，从下一条继续。**幂等**（重复调用只生效一次）。
   *
   * ## 什么时候需要它（2026-09-27）
   *
   * 触摸动作改成「排到 track 0 队尾、顺序播放」后（见 `touch.ts` 的 `queueTrack`）：
   * 序列的 `complete` 会发现自己后面排着动作 ⇒ **主动让位、不推进**。那个排队的动作
   * 播完时必须有人喊一声"该你了" —— 就是本方法。
   *
   * @param mixSeconds 交还时给新序列 entry 设的淡入时长（0 = 硬切）。
   *        由调用方（`touch.ts`）传它自己的 `TOUCH_MIX_OUT`，避免本模块重复定义常量。
   */
  resume: (mixSeconds?: number) => void;
  /**
   * **回到起点重新接管 track 0**（2026-12-18 N2，恢复重置用）。
   *
   * 清掉推进/交还定时器，摘掉旧 entry 的 listener，按 `startIndex` 重新播放首项。
   * **不回调 `onItem`**：台词/语音由调用方统一收起，重置不应顺手再播一条。
   */
  reset: () => void;
  snapshot: () => {
    enabled: boolean;
    /** 当前项的索引 */
    index: number;
    /** 当前项在播的动画名 */
    animation: string;
    /** 序列总长 */
    count: number;
    /** 全部项的动画名（按顺序） */
    items: string[];
    gapMs: number;
    /** 该项是否带台词（actionId 命中了念白条目） */
    hasEntry: boolean;
  };
  dispose: () => void;
};

export type IdleSequenceOptions = {
  /** 骨架里真实存在的动画名（用来过滤无效项，避免 `setAnimation` 抛错） */
  availableAnimations: string[];
  /** 念白总表，供 `actionId` 解析（★ 传**投影到当前动作族**的那份，见 `index.ts`） */
  entries: DialogueEntry[];
  /**
   * **动画名换名钩子**（2026-10-17 新增，可选）。
   *
   * 只有"**裸动画名**"的 item（`"idle"` 这种字符串，或只写了 `animation` 的对象）
   * 需要它 —— 带 `actionId` 的 item 走 `entries`，那份已经投影过了。
   *
   * ★ 本模块**不认识"动作族/誓约"**，只认"调用方要我把名字换掉"：
   *   规则由 `index.ts` 注入（`dialogue.resolveAnimationName`），
   *   于是未来自定义动作族时这里零改动。
   * ⚠️ 换名后再做存在性过滤 —— 换名换出一条骨架里没有的动画，应当按"无效项"跳过。
   */
  resolveAnimation?: (name: string) => string;
  /**
   * **某个 actionId 当前是否允许被触发**（可选；缺省 = 不判）。
   *
   * ★ 2026-10-17 新增：`subtitle.phases`（事件族）现在是**全局闸门** —— 被勾掉的族
   *   不该经由常驻序列"漏"出来。本模块不认识事件族，只认调用方给的允许集合
   *   （`index.ts` 传 `phasedDialogues` 的 actionId）。
   *
   * | 返回值 | 行为 |
   * |---|---|
   * | `false` | **整项跳过**并 warn（不是退化成"只播动画"—— 那等于绕过了闸门） |
   * | `true` / 没传 | 照原逻辑走（命中念白条目 ⇒ 连台词一起播） |
   */
  isActionAllowed?: (key: EventKeyInput) => boolean;
  /**
   * 序列**条目间切换**的淡入时长来源（`config.spine.mixIn` 原值，由 index 透传）。
   *
   * 解析规则（2026-12-27 追加）：
   * - 本值合法（有限且 `>= 0`）或骨架/状态数据带 `defaultMix` ⇒ 条目间切换使用
   *   `resolveMixDuration(mixIn, skeletonDefaultMix, 0.25)`（config > 骨架 > 0.25）；
   * - 两者都没有 ⇒ **0（硬切，旧行为逐位不变）**。
   * 首次开播（idle → 首项）与 `reset()` 的重播保持 0；只有 `complete` → 下一条、
   * 手动 `next()` 这类条目间切换走本值。`resume(mixSeconds)` 仍用调用方给的
   * 交还时长（来自 `touch.ts` 的 `mixOut`）。
   */
  mixIn?: number;
  /** 每播到一项都会回调（含首项）。`entry` 为 `null` = 该项只播动作 */
  onItem?: (entry: DialogueEntry | null, animation: string) => void;
  /**
   * 某一项**播完 / 被切换 / reset / dispose** 时回调（单条固定循环项只在
   * reset/dispose 时触发）。宿主用它停止按 prefab `looping` 循环的动作特效：
   * 动作期间 loop，该项结束即 `stopEmitting()`（已有粒子继续淡出）。
   */
  onItemEnd?: (entry: DialogueEntry | null, animation: string) => void;
};

/** AnimationStateListener 的占位实现（本项目不关心这些事件） */
const noop: () => void = () => undefined;

/**
 * 把 config 的 `items` 解析成"确认可播"的序列。
 *
 * 容错口径与 `dialogue.ts` 的 `buildPool` 一致：**坏项静默跳过并 warn**，
 * 而不是整块失效。config 没有 schema 校验，拼错一个动画名不该让角色白屏。
 */
export const resolveSequence = (
  cfg: IdleSequenceConfig,
  options: IdleSequenceOptions
): ResolvedSequenceItem[] => {
  const raw: IdleSequenceItem[] = cfg?.items ?? [];
  const out: ResolvedSequenceItem[] = [];
  for (let i = 0; i < raw.length; i++) {
    const it = raw[i];
    let animation = '';
    let entry: DialogueEntry | null = null;

    if (typeof it === 'string') {
      animation = it;
    } else if (it && typeof it === 'object') {
      /**
       * ★ 2026-10-18：`key`（`EventKey`）与 `actionId` 二选一，`key` 优先。
       *   两者都走 `normalizeEventKey` —— 自定义事件没有 `actionId` 也能进序列。
       */
      const keyRaw = it.key !== undefined ? it.key : it.actionId;
      const key = normalizeEventKey(keyRaw);
      if (key) {
        /**
         * ★ 先过"事件族闸门"再解析条目：被勾掉的族**整项跳过**。
         *   ⚠️ 不能退化成"只播 `it.animation`"—— 那等于让序列绕过全局闸门。
         */
        if (options.isActionAllowed && !options.isActionAllowed(key)) {
          /**
           * ⚠️ 判据是"这个键**当前可触发吗**"，两种原因都会走到这里：
           *   ① 所属事件族没勾选（`subtitle.phases`）；② 表里根本没这条 / 被判 reject。
           *   文案两者都写，别让人只往闸门一个方向查（2026-10-20）。
           */
          console.warn(
            '[idleSequence] items[%d] 的 %s 当前不可触发（事件族未勾选，或表里没有该条目）⇒ 跳过该项',
            i,
            key
          );
          continue;
        }
        entry = findByEventKey(options.entries, key);
        animation = entry?.animation ?? it.animation ?? '';
        if (!entry) {
          console.warn(
            '[idleSequence] items[%d] 的 %s 在 subtitle.dialogues 里查不到 ⇒ 退化为只播动作 %s',
            i,
            key,
            it.animation ?? '(空)'
          );
        }
      } else {
        animation = it.animation ?? '';
      }
    }

    if (!animation) {
      console.warn('[idleSequence] items[%d] 没给出可用的动画名 ⇒ 跳过', i);
      continue;
    }
    /**
     * ★ 换名钩子（动作族）—— 只对裸动画名有意义；带 `actionId` 的条目其 `animation`
     *   已在 `entries` 里投影过（见 `index.ts` 的 `projectDialoguesToActionPhase`），
     *   再换一次会被"后缀已存在就不再追加"的分支挡住，无害但没必要 ⇒ 一律过一遍即可。
     */
    if (options.resolveAnimation) {
      animation = options.resolveAnimation(animation);
    }
    if (options.availableAnimations.indexOf(animation) < 0) {
      console.warn(
        '[idleSequence] items[%d] 的动画 "%s" 不在骨架里 ⇒ 跳过（可用：%s）',
        i,
        animation,
        options.availableAnimations.join(', ')
      );
      continue;
    }
    out.push({ animation, entry });
  }
  return out;
};

/**
 * 创建常驻序列播放器。
 *
 * @returns `null` = 不接管（未启用 / items 为空 / 全部项无效）⇒ 调用方保持 idle 原状
 */
export const createIdleSequence = (
  cfg: IdleSequenceConfig | undefined,
  skeletonMesh: threejsSpine.SkeletonMesh,
  options: IdleSequenceOptions
): IdleSequenceController | null => {
  if (cfg?.enabled !== true) {
    return null;
  }
  const state = skeletonMesh?.state;
  if (!state) {
    console.warn('[idleSequence] 骨架没有 AnimationState ⇒ 未启用');
    return null;
  }

  const items = resolveSequence(cfg, options);
  if (!items.length) {
    console.warn(
      '[idleSequence] items 为空或全部无效 ⇒ 未启用（角色继续播 idle）'
    );
    return null;
  }

  const gapMs = typeof cfg.gapMs === 'number' && cfg.gapMs > 0 ? cfg.gapMs : 0;
  const n = items.length;
  const isSingle = n === 1;
  /**
   * 条目间切换的 mix 时长（2026-12-27 追加）。
   * 缺省（未显式配置 `spine.mixIn` 且骨架无 `defaultMix`）= **0** ⇒ 与旧行为逐位一致。
   */
  const sequenceData = (state as unknown as { data?: unknown })?.data;
  const skeletonDefaultMix = readSkeletonDefaultMix(
    (sequenceData as { skeletonData?: unknown } | undefined)?.skeletonData,
    sequenceData
  );
  const itemMix =
    isValidMixDuration(options.mixIn) || skeletonDefaultMix !== undefined
      ? resolveMixDuration(options.mixIn, skeletonDefaultMix, LEGACY_SPINE_MIX)
      : 0;

  let index = 0;
  if (typeof cfg.startIndex === 'number' && isFinite(cfg.startIndex)) {
    index = ((Math.floor(cfg.startIndex) % n) + n) % n;
  }
  /** 起始项下标（`reset()` 回到这里，而不是硬编码 0） */
  const startIndex = index;

  /** 当前挂在 track 0 上的 entry；用于判断"complete 是不是这条发出的" */
  let activeEntry: threejsSpine.TrackEntry | null = null;
  /** 已排了推进定时器 ⇒ 不再重复排（`complete` 理论上只来一次，这里是幂等兜底） */
  let scheduled = false;
  let timer = 0;
  /** `resume()` 已排进宏任务 ⇒ 重复调用直接忽略（幂等） */
  let resumePending = false;
  /**
   * 已销毁。
   *
   * `resume()` 是**异步**的（走 `setTimeout`）：若销毁发生在"触摸播完 → resume 已排队"
   * 之后，那个还在路上的回调会把序列又拉起来。销毁后一律不再推进。
   * （当前 `index.ts` 没调 `dispose()`，这里是防御未来接入。）
   */
  let disposed = false;

  const onItem = options.onItem;
  const onItemEnd = options.onItemEnd;
  /** 通知当前项结束（幂等由调用方保证每项只调一次） */
  const fireItemEnd = () => {
    if (onItemEnd) {
      onItemEnd(items[index]?.entry ?? null, items[index]?.animation ?? '');
    }
  };

  const playIndex = (i: number, mixSeconds = 0, silent = false): string => {
    index = ((i % n) + n) % n;
    const item = items[index];

    /**
     * ★ 单条 = "固定动作" ⇒ **loop=true**，且不挂推进监听
     * （loop 动画每圈结束也会进 `complete` 的分发路径，挂了就变成自己拖自己）。
     */
    const trackEntry = state.setAnimation(
      IDLE_TRACK,
      item.animation,
      isSingle ? true : false
    );
    if (!trackEntry) {
      return '';
    }
    /**
     * ★ 显式设置 mixDuration：`AnimationState.ts:731` 只在 `last == null` 时才把它归 0，
     * 但 `last != null` 时取的是 `data.getMix()`，而本工程 `defaultMix` 恒为 0
     * ⇒ 不给就是硬切。交接（动作 → 序列）时给一点淡入，避免姿态突跳；
     * 条目间切换的 `mixSeconds` 由 `itemMix` 决定（缺省 0 = 逐位保持旧行为）。
     * 显式写 0 也与旧行为等价（运行时 `defaultMix = 0`）。
     */
    trackEntry.mixDuration = mixSeconds;
    activeEntry = trackEntry;

    if (!isSingle) {
      trackEntry.listener = {
        start: noop,
        interrupt: noop,
        event: noop,
        end: () => {
          if (activeEntry === trackEntry) {
            activeEntry = null;
          }
        },
        dispose: () => {
          if (activeEntry === trackEntry) {
            activeEntry = null;
          }
        },
        complete: () => {
          if (activeEntry !== trackEntry) {
            return;
          }
          activeEntry = null;
          fireItemEnd();

          /**
           * ★★ 让位：轨道后面还排着动作（触摸）时**绝不能推进**（2026-09-27）。
           *
           * `setAnimation` → `setAnimationWith():590` 会 `disposeNext(current)`，
           * 而 `disposeNext():736` 是 `queue.dispose(next)` + `entry.next = null`
           * ⇒ **排队的触摸会被直接丢掉**（实测：触摸 0 帧未播）。
           *
           * 所以这里不排推进定时器，让队列自然接上；那个动作播完后会调 `resume()` 继续。
           */
          const head = state.tracks[IDLE_TRACK];
          if (head != null && head.next != null) {
            return;
          }

          if (scheduled) {
            return;
          }
          scheduled = true;
          timer = window.setTimeout(() => {
            timer = 0;
            scheduled = false;
            if (disposed) {
              return;
            }
            /**
             * ★★ 交接保护（2026-12-17，P1-5）：`complete` 排推进时队尾是空的
             * （否则上面已经 return 让位），但**排完定时器到它真正执行之间**
             * 仍可能有一条动作排上 track 0 队尾（典型：序列在 gap 里被点击/待机触发）。
             * 此时若照常 `setAnimation`，`disposeNext` 会把刚排上的动作丢掉 ⇒
             * 让位不推进，等那条动作播完由 `touch.ts` 的 `onActionFinished → resume()`
             * 接着推进（与 `complete` 里的判据同一口径）。
             */
            const head = state.tracks[IDLE_TRACK];
            if (head != null && head.next != null) {
              return;
            }
            playIndex(index + 1, itemMix);
          }, gapMs);
        },
      };
    }

    if (!silent && onItem) {
      onItem(item.entry, item.animation);
    }
    return item.animation;
  };

  playIndex(index);

  return {
    animationNames: () => items.map((it) => it.animation),
    next: () => {
      if (isSingle) {
        return items[index].animation;
      }
      if (timer) {
        window.clearTimeout(timer);
        timer = 0;
      }
      scheduled = false;
      resumePending = false;
      fireItemEnd();
      return playIndex(index + 1, itemMix);
    },
    reset: () => {
      if (disposed) {
        return;
      }
      if (timer) {
        window.clearTimeout(timer);
        timer = 0;
      }
      scheduled = false;
      resumePending = false;
      const prev = activeEntry;
      activeEntry = null;
      if (prev) {
        fireItemEnd();
        // Spine 运行时允许 listener 为 null；vendor d.ts 标成非空 ⇒ 显式切可空
        (
          prev as { listener: threejsSpine.AnimationStateListener | null }
        ).listener = null;
      }
      // 静默重播首项：台词/语音由调用方统一收起，reset 本身不制造新念白
      playIndex(startIndex, 0, true);
    },
    resume: (mixSeconds) => {
      if (disposed || resumePending) {
        return;
      }
      resumePending = true;
      if (timer) {
        window.clearTimeout(timer);
        timer = 0;
      }
      scheduled = false;
      /**
       * ★ 走一个宏任务再改 `tracks[0]`，与 `complete` → `playIndex` 同一理由：
       * 调用方是在 `AnimationState.update()` 的 apply 循环里**同步**收到 `complete` 的，
       * 在那里直接改轨道等于边遍历边改集合（见本文件顶部"推进为什么走 setTimeout"）。
       *
       * ★★ **无条件交还** —— 不看"之前有没有让位过"：
       * 单条序列（`isSingle`）走 `loop=true` 且不挂 `complete` 监听，压根不会进入让位分支，
       * 但触摸照样占着 track 0，同样需要把它捞回来。
       */
      timer = window.setTimeout(() => {
        timer = 0;
        resumePending = false;
        if (disposed) {
          return;
        }
        playIndex(index + 1, mixSeconds);
      }, 0);
    },
    snapshot: () => ({
      enabled: true,
      index,
      animation: items[index]?.animation ?? '',
      count: n,
      items: items.map((it) => it.animation),
      gapMs,
      hasEntry: !!items[index]?.entry,
    }),
    dispose: () => {
      disposed = true;
      if (timer) {
        window.clearTimeout(timer);
        timer = 0;
      }
      scheduled = false;
      resumePending = false;
      if (activeEntry) {
        fireItemEnd();
        // Spine 运行时允许 listener 为 null（`AnimationState.ts` 有 `entry.listener != null` 判空），
        // 但 vendor d.ts 把字段标成非空 ⇒ 显式切回可空类型。
        (
          activeEntry as {
            listener: threejsSpine.AnimationStateListener | null;
          }
        ).listener = null;
        activeEntry = null;
      }
    },
  };
};
