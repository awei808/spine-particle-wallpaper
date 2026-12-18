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
 * 背景音乐播放器（单个 `<audio>` 元素，循环播放）。
 *
 * ## 与 `voicePlayer.ts` 的差异（有意为之）
 *
 * | 维度 | 语音 | BGM |
 * |---|---|---|
 * | 元素数 | 1（互斥，播新停旧） | 1（**常驻**，不换源） |
 * | `loop` | 否（单次） | **是**（循环到天荒地老） |
 * | `preload` | `none`（10 条太重，按需加载） | **`auto`**（只有 1 条，提前缓冲） |
 * | 生命周期 | 随时 `play(file)` | **只 `start()` 一次**，之后只有暂停/恢复 |
 *
 * 刻意**不复用** `voicePlayer`：两者语义不同（语音是"播一条就完"，BGM 是"一直响"），
 * 硬塞进一个类会到处 `if (isBgm)`。宁可 40 行重复，不要一个带分支的通用播放器。
 *
 * ## ★ 浏览器自动播放限制（与语音同源，但后果更严重）
 *
 * 首次打开壁纸时页面**尚无任何用户交互**（WE 里通常永远不会有），
 * `play()` 会以 `NotAllowedError` 被拒。
 *
 * 语音被拒顶多"这次没声音"，BGM 被拒就是**整场无声**，所以这里比 `voicePlayer`
 * 多做一步：**注册一次性交互监听**，首次 `pointerdown`/`keydown`/`touchstart`
 * 时自动重试 `start()`。这样"首次被拒 ⇒ 用户点一下热区就响起来"，
 * 而不是必须刷新页面。WE 侧若给了交互（点击壁纸）也能自然解锁。
 *
 * ## ★ 暂停/恢复：控制权已交给 `audioMaster`（2026-10-03）
 *
 * WE 里 `visibilitychange` **不会触发** —— 壁纸窗口始终"可见"，WE 暂停壁纸的方式是
 * 冻结渲染进程 + 调 `window.wallpaperPropertyListener.setPaused(true)`，
 * 并没有把文档变成 hidden。
 *
 * （WE 官方文档的 `setPaused` 条目有句 "not strictly needed as WE will fully freeze
 * the process" —— 那句对**渲染**成立，但音频解码常驻宿主侧，不受冻结影响，
 * 所以"不处理也行"这个说法对本场景**不成立**。Steam 社区帖里官方自己给的解法就是挂
 * `setPaused` 手动 `audio.pause()`。）
 *
 * ★ **本模块不再自己订阅任何宿主信号**。原先 `start()` 里的 `armWallpaperPause()`
 *   已删除，改由 `audioMaster` 统一驱动 BGM + 角色语音（见 `audioMaster.ts`
 *   顶部说明：以前"谁响起谁自己挂信号"，漏一路就静默失效 —— 现象就是
 *   暂停时 BGM 停了、语音还在念）。
 *
 * 对外的 `pause()` / `resume()` 语义**完全不变**（仍是幂等、仍记"暂停前在播"），
 * 所以现有验证脚本与设置面板链路都不受影响。
 *
 * ## ★ 2026-12-17 补两条边界（审查 P1-8 / P1-9）
 *
 * - **暂停期间不起播**：`pause()` 即使元素还没创建也记下 `suspended`；暂停期间
 *   `start()` 只记起播意图、不调 `play()`，`resume()` 后再从头起播（从未 `start()`
 *   过的不会被凭空唤醒）；交互解锁也走 `start()` 尊重该闸门。
 * - **`ended` ≠ `paused`**：自然播完（尤其 `loop:false`）时 `ended` 监听与 `atEnd()`
 *   都会清掉续播意图，`pause()` / `resume()` 不再对已播完元素调 `play()`
 *   （否则浏览器会 seek 回 0，把整条 BGM 从头重播）——与 `voicePlayer` 同口径。
 */

import { BgmConfig } from './config.type';
import { isPauseSignalArmed } from './wePauseSignal';

/**
 * ★ `WallpaperPropertyListener` 类型与 `ensureWallpaperPropertyListener()`
 * 已于 2026-09-27 迁到 `wePauseSignal.ts` —— 那里是 `setPaused` 的**唯一安装点**，
 * 类型定义与 `declare global` 跟着走，才能守住"全局增补只有一处"的硬约束。
 * 本模块改为订阅那个信号（`subscribePause`），不再自己写 `wpl.setPaused = …`。
 *
 * ★★ 2026-10-03：连**订阅**也一并交出去了 —— 现在由 `audioMaster` 统一驱动
 *   本模块的 `pause()` / `resume()`，本模块对宿主信号**零依赖**。
 *   保留 `isPauseSignalArmed` 的导入仅供 `hasWallpaperPause()` 报"宿主是否接管了暂停"。
 */

export type BgmPlayer = {
  /** 开始循环播放（幂等：已在播则什么都不做） */
  start: () => void;
  /** 暂停（幂等；记下"暂停前在播"，供 `resume()` 判断） */
  pause: () => void;
  /** 恢复播放（幂等；仅当此前是播放态） */
  resume: () => void;
  /**
   * **复位到起点并从头播放**（2026-12-18 N2，总闸 `reset()` 统一驱动）。
   *
   * 仅对**已 `start()` 过**的播放器生效（从未起播过的不凭空出声）；总闸处于
   * 暂停态时只把起点归零并保留续播意图，等 `resume()` 时从头起播。
   */
  reset: () => void;
  /** 当前是否正在播放 */
  isPlaying: () => boolean;
  /** 当前播放位置（秒）。元素未创建时为 0 */
  currentTime: () => number;
  /** 音频总时长（秒）。未加载完为 NaN */
  duration: () => number;
  /** 运行时改音量（0~1） */
  setVolume: (v: number) => void;
  /** 当前音量 */
  getVolume: () => number;
  /**
   * WE 宿主是否已接管暂停（即 `setPaused` 已装上）。
   *
   * 供探针/验证脚本判"这是 WE 环境还是普通浏览器"——**不猜环境，读事实**。
   */
  hasWallpaperPause: () => boolean;
  dispose: () => void;
};

/** 从 `BgmConfig.file`（形如 `bgm/foo.ogg` 或 `foo.ogg`）取文件名 */
export const bgmBasename = (filePath: string): string => {
  if (!filePath) {
    return '';
  }
  const parts = filePath.split('/');
  return parts[parts.length - 1] ?? '';
};

/** 未启用或没配文件时返回 `null`，调用方判空即可 */
export const createBgmPlayer = (cfg?: BgmConfig): BgmPlayer | null => {
  if (cfg?.enabled === false) {
    return null;
  }
  const file = bgmBasename(cfg?.file ?? '');
  if (!file) {
    // 没配文件 = 没得播。静默返回 null（与 subtitle.audio 不配就无声同一口径）
    return null;
  }
  const basePath = cfg?.path ?? './assets/bgm/';
  const initialVolume = typeof cfg?.volume === 'number' ? cfg.volume : 0.5;
  const loop = cfg?.loop !== false; // 缺省循环

  let el: HTMLAudioElement | null = null;
  /** 当前音量（`ensure()` 创建元素时写进去；`setVolume` 也改它） */
  let volume = initialVolume;
  /** 自动播放被拒只警告一次，避免刷屏 */
  let warnedAutoplay = false;
  /**
   * ★ "暂停前是否在播" —— 决定 `resume()` 该不该续播。
   *
   * 它表示的是「**想起播 / 应继续播**的意图」，不是 `!el.paused`：
   *   - `start()` 置 true（含暂停期间被延后的起播请求）；
   *   - 自然播完（`ended`）必须清掉，否则 `loop:false` 的 BGM 恢复时会被 `play()`
   *     当成"续播"而 seek 回 0 从头重播（P1-9）；
   *   - `dispose()` 清掉。
   */
  let wasPlaying = false;
  /**
   * 是否已调用过 `start()`（一旦起播意图成立就保留，直到 `dispose()`）。
   *
   * `wasPlaying` 会在自动播放被拒 / 自然播完时被清掉，而 `reset()` 需要区分
   * "从未 start 过"（不该凭空出声）与"起播过、现在只是暂时没在播"⇒ 单独记账。
   */
  let started = false;
  /** 是否已解锁过（首次交互后置位，避免重复重试） */
  let unlocked = false;
  /** 一次性交互解锁监听是否已挂上（避免 `armUnlock` 重复累积监听） */
  let unlockArmed = false;
  /** 已挂上的交互解锁回调（`dispose()` 要按同一个引用摘除，审查 P2 泄漏） */
  let unlockHandler: (() => void) | null = null;
  /** `dispose()` 后禁止再挂监听（尚未落定的 `play()` 拒绝回调可能迟到） */
  let disposed = false;
  /**
   * ★ 总闸是否处于暂停态（`pause()` 之后、`resume()` 之前，2026-12-17 P1-8）。
   *
   * `el` 还没创建时也必须记录：若音频总闸在 `bgmPlayer.start()` 之前就收到暂停，
   * `start()` 只记下起播意图、不调 `play()`；等 `resume()` 再从头起播。
   * 没有这个闸门时，暂停中的壁纸会在 `start()` 那一刻把 BGM 放出来。
   */
  let suspended = false;

  const ensure = (): HTMLAudioElement => {
    if (el) {
      return el;
    }
    el = document.createElement('audio');
    // ★ 只有 1 条、且一开场就要响 ⇒ 提前缓冲（语音侧是 none，因为 10 条太重）
    el.preload = 'auto';
    el.loop = loop;
    el.volume = volume;
    el.src = basePath + file;
    /**
     * ★★ 自然播完 ⇒ 立刻收回「续播意图」（2026-12-17 P1-9，照 voicePlayer 口径）。
     *
     * 不挂这个监听时，`loop:false` 的 BGM 播完后 `wasPlaying` 会一直悬着 true；
     * 之后暂停/恢复，`resume()` 会对 `ended` 元素调 `play()` ⇒ 浏览器先 seek 回 0
     * ⇒ 整条 BGM 从头重播。只清标记，不动 currentTime / src。
     */
    if (typeof (el as any).addEventListener === 'function') {
      el.addEventListener('ended', () => {
        wasPlaying = false;
      });
    }
    // 不进 DOM（Chrome/CEF 均支持无声元素播放），避免干扰页面结构
    return el;
  };

  /**
   * 是否已到末尾（= 播完了，不是"被挂起"，2026-12-17 P1-9）。
   *
   * 播完时 `paused === true` 与暂停同值，所以不能只看 `paused`：
   * `ended` 是权威标记，`currentTime` 贴 `duration` 是数值表现（任一成立即算播完）。
   *
   * ★ 2026-12-17 复核（P2）修正两处：
   *   ① `loop: true` 的元素到 `duration` 会无缝回绕，**永远不会**"播完"；
   *      数值判据若不排除循环元素，暂停恰好落在末尾 50ms 会被误判成 ended
   *      ⇒ 清掉 `wasPlaying`、甚至跳过 `pause()`，恢复后不续播/循环 BGM 不停。
   *   ② 数值兜底 ε 从 `0.05s` 收紧到 `1e-3s`：50ms 会把"距结束不足 50ms 的暂停"
   *      误判成已播完 ⇒ 丢掉剩余片段（`ended` 事件/标记仍是权威判据）。
   */
  const atEnd = (audio: HTMLAudioElement): boolean => {
    if (!audio) {
      return false;
    }
    if ((audio as any).ended === true) {
      return true;
    }
    if (audio.loop) {
      return false;
    }
    const d = audio.duration;
    return isFinite(d) && d > 0 && audio.currentTime >= d - 0.001;
  };

  /**
   * `play()` 被拒（自动播放策略 / 加载失败）的统一收尾。
   *
   * ★ 2026-12-17 复核（P2）：`resume()` 路径也必须走这里，不能只吞 rejection。
   *   暂停期间 `start()` 只记起播意图、没真正 `play()` ⇒ 没有挂交互解锁监听；
   *   恢复时如果再被 `NotAllowedError` 拒绝，必须补挂 `armUnlock()`，
   *   否则用户之后点击/按键也永远不会重试，BGM 一直不响。
   */
  const onPlayRejected = (err: unknown): void => {
    if (disposed) {
      return;
    }
    wasPlaying = false;
    if (!warnedAutoplay) {
      warnedAutoplay = true;
      console.warn(
        '[bgm] 背景音乐被浏览器拒绝（自动播放限制，需先有用户交互）: %s。' +
          '已挂一次性交互监听，首次点击/按键后会自动重试。',
        (err as Error)?.name ?? err
      );
    }
    if (!unlocked) {
      armUnlock();
    }
  };

  /**
   * 发起一次 `play()`，并处理两个异步窗口：
   * - 落定时总闸已暂停 ⇒ 立刻补 `pause()`，保留续播意图（若此刻已播完则不留）；
   * - 被浏览器拒绝（自动播放限制）⇒ 交给 `onReject`（start 路径会记 warn/挂解锁）。
   */
  const invokePlay = (
    audio: HTMLAudioElement,
    onReject: (err: unknown) => void
  ) => {
    let p: any;
    try {
      p = audio.play();
    } catch (err) {
      onReject(err);
      return;
    }
    if (p && typeof p.then === 'function') {
      p.then(
        () => {
          if (suspended) {
            wasPlaying = !atEnd(audio);
            try {
              audio.pause();
            } catch (e) {
              /* ignore */
            }
          }
        },
        (err: unknown) => onReject(err)
      );
    } else if (p && typeof p.catch === 'function') {
      p.catch(onReject);
    }
  };

  /** 首次用户交互时自动重试（只挂一次、只解一次锁） */
  const armUnlock = () => {
    if (unlockArmed || disposed) {
      return;
    }
    unlockArmed = true;
    const onInteract = () => {
      unlockArmed = false;
      unlocked = true;
      unlockHandler = null;
      document.removeEventListener('pointerdown', onInteract, true);
      document.removeEventListener('keydown', onInteract, true);
      document.removeEventListener('touchstart', onInteract, true);
      // 交互已获得 ⇒ 重试起播。**必须走 `start()`** 而不是直接 `play()`：
      // `start()` 会尊重 `suspended`（暂停期间只记意图，不在暂停壁纸上出声）。
      start();
    };
    unlockHandler = onInteract;
    document.addEventListener('pointerdown', onInteract, true);
    document.addEventListener('keydown', onInteract, true);
    document.addEventListener('touchstart', onInteract, true);
  };

  /** 摘掉尚未触发的一次性交互监听（`dispose()` 用，避免 document 上残留回调） */
  const disarmUnlock = () => {
    const onInteract = unlockHandler;
    if (onInteract) {
      document.removeEventListener('pointerdown', onInteract, true);
      document.removeEventListener('keydown', onInteract, true);
      document.removeEventListener('touchstart', onInteract, true);
      unlockHandler = null;
    }
    unlockArmed = false;
  };

  const start = () => {
    if (disposed) {
      return;
    }
    started = true;
    if (suspended) {
      // ★ 暂停期间不许起播：只记下起播意图，由 `resume()` 从头起播。
      //   注意必须在 `ensure()` 之前 —— 不创建元素也不调 `play()`。
      wasPlaying = true;
      return;
    }
    if (el && !el.paused) {
      return; // 幂等
    }
    const audio = ensure();
    wasPlaying = true;
    invokePlay(audio, onPlayRejected);
  };

  const pause = () => {
    if (disposed) {
      return;
    }
    // ★ 先记 suspended：即使 el 尚未创建也要拦住随后的 `start()`
    suspended = true;
    if (!el) {
      return;
    }
    /**
     * ★★ 已播完 ≠ 在播（2026-12-17 P1-9）：
     * 播完时 `paused === true`，早退会留下 wasPlaying=true，恢复时就会重播整条。
     * 若 `ended` 了但元素意外仍在播（异常状态），仍须 pause 住，不能跳过。
     */
    if (atEnd(el)) {
      wasPlaying = false;
      if (!el.paused) {
        try {
          el.pause();
        } catch (e) {
          /* ignore */
        }
      }
      return;
    }
    // ★ 幂等：两路信号（WE setPaused + visibilitychange）可能都触发。
    //   若不判就无条件 `wasPlaying = !el.paused`，第二次调用会把已经写好的
    //   `wasPlaying=true` 覆盖成 `false`（因为 el.paused 这时已是 true）⇒ 恢复不了。
    if (el.paused) {
      return;
    }
    wasPlaying = true;
    try {
      // ★ 只 pause()，**不动 currentTime** —— 这是"从暂停处续播"的关键。
      el.pause();
    } catch (e) {
      // 未加载源时 pause 一般安全，但保险起见吞掉
    }
  };

  const resume = () => {
    if (disposed) {
      return;
    }
    suspended = false;
    // ★ 只在"此前起播过/有起播意图"时续播：避免 enabled:false / 从未 start 的场景被唤醒。
    //   `el` 可能还没建（暂停期间先到的 `start()` 只记了意图）⇒ ensure() 后从头起播。
    if (!wasPlaying) {
      return;
    }
    const audio = ensure();
    /**
     * ★★ 已播完的 BGM **没有"续播"可言**（2026-12-17 P1-9）：
     * 对 `ended` 元素调 `play()`，浏览器会先 seek 回 0 ⇒ 整条 BGM 从头重播。
     * `ended` 监听通常已清掉意图，这里是双保险（桩/老环境可能没派发事件）。
     */
    if (atEnd(audio)) {
      wasPlaying = false;
      return;
    }
    // 幂等：已在播就别再调 play()（省一次 promise + 避免重复触发解锁路径）
    if (!audio.paused) {
      return;
    }
    invokePlay(audio, onPlayRejected);
  };

  /**
   * 复位到 0 并从头播（N2）。
   *
   * - 从未 `start()` 过 ⇒ 什么都不做（不能因为一次 focus 就凭空起播 BGM）；
   * - 总闸暂停中 ⇒ 只归零并保留 `wasPlaying`，等 `resume()` 时从头起播；
   * - 否则归零：正在播时直接 seek 回 0；停着时再 `play()` 从头起播
   *   （`ended` 的自然播完元素也会被 `play()` 回到 0）。
   */
  const reset = () => {
    if (disposed || !started) {
      return;
    }
    wasPlaying = true;
    if (!el) {
      if (!suspended) {
        const audio = ensure();
        invokePlay(audio, onPlayRejected);
      }
      return;
    }
    /**
     * ★ 不 `pause()` 再 `play()`：音频总闸在 `setPaused(false)` 后刚调过 `resume()`
     *   （可能有一个在飞的 `play()` promise），紧接着 `reset()` 若主动 `pause()`
     *   会把那个 promise 拒成 `AbortError` → 走 `onPlayRejected` 误清 `wasPlaying`。
     *   正在播时直接 seek 到 0 即可继续播；停着时再 `play()` 从头起播。
     */
    try {
      el.currentTime = 0;
    } catch (e) {
      /* 尚未加载源时设 currentTime 可能抛 —— 忽略即可 */
    }
    if (!suspended && el.paused) {
      invokePlay(el, onPlayRejected);
    }
  };

  return {
    start,
    pause,
    resume,
    reset,
    isPlaying: () => !!el && !el.paused,
    currentTime: () => (el ? el.currentTime : 0),
    duration: () => (el ? el.duration : Number.NaN),
    setVolume: (v: number) => {
      volume = Math.max(0, Math.min(1, v));
      if (el) {
        el.volume = volume;
      }
    },
    getVolume: () => volume,
    hasWallpaperPause: isPauseSignalArmed,
    dispose: () => {
      disposed = true;
      // ★ 摘掉一次性交互监听（审查 P2：此前 dispose 后残留 3 个 document 监听，
      //   且元素重建后会累积触发多次 `start()`）
      disarmUnlock();
      if (el) {
        try {
          el.pause();
        } catch (e) {
          /* ignore */
        }
        el.removeAttribute('src');
        el = null;
      }
      wasPlaying = false;
      started = false;
      suspended = false;
      unlocked = false;
      warnedAutoplay = false;
      // ★ 无需退订：本模块 2026-10-03 起不再自己订阅 `subscribePause`，
      //   暂停/恢复一律由 `audioMaster` 驱动（那边 `dispose()` 时统一退订）。
    },
  };
};
