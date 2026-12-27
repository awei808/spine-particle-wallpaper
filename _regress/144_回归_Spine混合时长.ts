/**
 * 回归 144：**Spine 轨道模型 / 混合时长**（2026-12-27，TODO §1.8 #4）
 *
 * 目标（`docs/TODO.md` §1.8 必须改 #4）：
 *   - mix 可配置 + 读骨架：优先级 `config.spine.mixIn/mixOut` > 骨架 `defaultMix` >
 *     旧版 `0.25`（不写任何新字段时行为逐位不变）；
 *   - 轨道模型显式化：`config.spine.trackModel` = `'overlay'`（缺省 = 现状）| `'single'` |
 *     `'replace'`（单轨道立即替换 + 混合，等价游戏 `SetAnimation(0, …)`）；
 *     与底层 `queueTrack` 的关系由 `resolveTrackModel` 单一函数决定。
 *
 * 本脚本**不依赖 `dist/bundle.js`**：大部分用最小 state 桩驱动真实 `src/touch.ts`，
 * 末尾用仓库内 tracked 的 S9 示例骨架（`demo/S9_盛夏游乐场`，可用 `WK_SKEL` 覆盖）做
 * 真实 `AnimationState` 的立即替换 / 打断 / 交还 / 独有通道复位验证。覆盖：
 *   A. 纯函数：`resolveMixDuration` / `readSkeletonDefaultMix` / `resolveTrackModel`
 *   B. 无配置 ⇒ 叠加 + 0.25（`mixOut` 走 `setEmptyAnimation(2, 0.25)`，叠加 entry 仍不写 mixIn=0）
 *   C. `config.spine` 覆盖生效，`mixIn` / `mixOut` 各自独立
 *   D. 骨架 `defaultMix` 被读取；config 与骨架同时存在时 config 胜出；显式 0 = 硬切
 *   E. 单轨道排队（`single` / 旧 `queueTrack: 0`）：`mixIn` / `mixOut` 写到 TrackEntry
 *   F. 源码接线：touch / SpineAnimator / index / idleSequence / config.type
 *   G. `replace` 模型：立即起始、mixIn/mixOut、打断、取消路径、`touchFeedbackMode` × 4
 *   H. `idleSequence` 条目间切换：无配置仍 0；显式配置 / 骨架 defaultMix 才启用
 *   I. 真实 S9 骨架：overlay / single / replace 的起始时机与混入/交还；独有通道复位
 *   J. 正交 / 透视相机下 cursor-follow 的目标点（正交不再朝画面中心缩）
 *
 * 用法（仓库根目录）：
 *   npx ts-node --transpile-only _regress/144_回归_Spine混合时长.ts
 */
import { flushTimers } from './polyfill';
import * as fs from 'fs';
import * as path from 'path';
import * as THREE from 'three';
import * as threejsSpine from 'threejs-spine-3.8-runtime-es6';
import { SkeletonBinary } from 'threejs-spine-3.8-runtime-es6/core/src/SkeletonBinary';
import { Skeleton } from 'threejs-spine-3.8-runtime-es6/core/src/Skeleton';
import { AnimationState } from 'threejs-spine-3.8-runtime-es6/core/src/AnimationState';
import { AnimationStateData } from 'threejs-spine-3.8-runtime-es6/core/src/AnimationStateData';
import { RegionAttachment } from 'threejs-spine-3.8-runtime-es6/core/src/attachments/RegionAttachment';
import { MeshAttachment } from 'threejs-spine-3.8-runtime-es6/core/src/attachments/MeshAttachment';
import { BoundingBoxAttachment } from 'threejs-spine-3.8-runtime-es6/core/src/attachments/BoundingBoxAttachment';
import { PathAttachment } from 'threejs-spine-3.8-runtime-es6/core/src/attachments/PathAttachment';
import { ClippingAttachment } from 'threejs-spine-3.8-runtime-es6/core/src/attachments/ClippingAttachment';

import {
  createTouchController,
  LEGACY_SPINE_MIX,
  readSkeletonDefaultMix,
  REPLACE_TRACK,
  resolveMixDuration,
  resolveTrackModel,
  TOUCH_MIX_IN,
  TOUCH_MIX_OUT,
  TOUCH_TRACK,
} from '../src/touch';
import { createIdleSequence } from '../src/idleSequence';

const ROOT = path.resolve(__dirname, '..');

let pass = 0;
let fail = 0;
const ok = (name: string, cond: boolean, detail = ''): void => {
  if (cond) {
    pass++;
    console.log('  PASS  ' + name + (detail ? '  ' + detail : ''));
  } else {
    fail++;
    console.log('  FAIL  ' + name + (detail ? '  ← ' + detail : ''));
  }
};
const eq = (name: string, got: unknown, want: unknown): void => {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  ok(name, a === b, a === b ? '' : `got=${a} want=${b}`);
};
const near = (name: string, got: number, want: number): void => {
  ok(
    name,
    Math.abs(got - want) < 1e-9,
    Math.abs(got - want) < 1e-9 ? '' : `got=${got} want=${want}`
  );
};

/* ══════════════════════════════════════════════════════════════════════════
 * A. 纯函数
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nA. 纯函数：混合时长优先级 / 骨架 defaultMix / 轨道模型');

eq('A1 LEGACY_SPINE_MIX = 0.25', LEGACY_SPINE_MIX, 0.25);
ok(
  'A2 TOUCH_MIX_IN / TOUCH_MIX_OUT 仍为旧值 0.25（向后兼容导出）',
  TOUCH_MIX_IN === 0.25 && TOUCH_MIX_OUT === 0.25,
  `in=${TOUCH_MIX_IN} out=${TOUCH_MIX_OUT}`
);
near(
  'A3 无配置无骨架 ⇒ 回退 0.25',
  resolveMixDuration(undefined, undefined, LEGACY_SPINE_MIX),
  0.25
);
near(
  'A4 骨架有 defaultMix 且未配置 ⇒ 用骨架值',
  resolveMixDuration(undefined, 0.2, LEGACY_SPINE_MIX),
  0.2
);
near(
  'A5 config 与骨架都有 ⇒ config 胜出',
  resolveMixDuration(0.5, 0.2, LEGACY_SPINE_MIX),
  0.5
);
near(
  'A6 显式 0 = 硬切，不被 0.25 / 骨架值覆盖',
  resolveMixDuration(0, 0.2, LEGACY_SPINE_MIX),
  0
);
near(
  'A7 骨架 defaultMix = 0 也是合法值（硬切）',
  resolveMixDuration(undefined, 0, LEGACY_SPINE_MIX),
  0
);
near(
  'A8 非法配置（负数 / NaN / 字符串）视为未写 ⇒ 落到骨架值',
  resolveMixDuration(-1, 0.2, LEGACY_SPINE_MIX),
  0.2
);
near(
  'A9 非法配置 + 无骨架 ⇒ 落到 0.25',
  resolveMixDuration(Number.NaN, undefined, LEGACY_SPINE_MIX),
  0.25
);
near(
  'A10 配置为字符串 "0.3" 不隐式转数字 ⇒ 未写',
  resolveMixDuration('0.3' as any, undefined, LEGACY_SPINE_MIX),
  0.25
);

eq(
  'A11 readSkeletonDefaultMix 读 SkeletonData.defaultMix',
  readSkeletonDefaultMix({ defaultMix: 0.2 }),
  0.2
);
eq(
  'A12 真实 Spine 3.8 SkeletonData（无字段）⇒ undefined',
  readSkeletonDefaultMix({}),
  undefined
);
eq(
  'A13 AnimationStateData.defaultMix 仅 > 0 才采用（0 是运行时缺省）',
  readSkeletonDefaultMix({}, { defaultMix: 0.3 }),
  0.3
);
eq(
  'A14 AnimationStateData.defaultMix = 0 视为未设置',
  readSkeletonDefaultMix({}, { defaultMix: 0 }),
  undefined
);
eq(
  'A15 SkeletonData.defaultMix 优先于 stateData.defaultMix',
  readSkeletonDefaultMix({ defaultMix: 0.2 }, { defaultMix: 0.4 }),
  0.2
);

eq('A16 轨道模型缺省 = overlay（现状）', resolveTrackModel(undefined, false), {
  model: 'overlay',
  invalid: false,
  overriddenBySequence: false,
});
eq('A17 显式 single 生效', resolveTrackModel('single', false), {
  model: 'single',
  invalid: false,
  overriddenBySequence: false,
});
eq('A18 显式 overlay 生效', resolveTrackModel('overlay', false), {
  model: 'overlay',
  invalid: false,
  overriddenBySequence: false,
});
eq(
  'A18b 显式 replace 生效（单轨道立即替换）',
  resolveTrackModel('replace', false),
  { model: 'replace', invalid: false, overriddenBySequence: false }
);
eq('A19 idleSequence 接管 ⇒ 强制 single', resolveTrackModel(undefined, true), {
  model: 'single',
  invalid: false,
  overriddenBySequence: false,
});
eq(
  'A20 idleSequence + 显式 overlay ⇒ 强制 single 且标记冲突',
  resolveTrackModel('overlay', true),
  { model: 'single', invalid: false, overriddenBySequence: true }
);
eq(
  'A20b idleSequence + 显式 replace ⇒ 强制 single 且标记冲突',
  resolveTrackModel('replace', true),
  { model: 'single', invalid: false, overriddenBySequence: true }
);
eq(
  'A21 非法 trackModel ⇒ 按缺省 overlay 且标记 invalid',
  resolveTrackModel('dual', false),
  { model: 'overlay', invalid: true, overriddenBySequence: false }
);
eq('A22 REPLACE_TRACK = 0（游戏 SetAnimation 的 track 0）', REPLACE_TRACK, 0);

/* ══════════════════════════════════════════════════════════════════════════
 * 最小 AnimationState / SkeletonMesh 桩（只实现 touch.ts 用到的部分）
 * ══════════════════════════════════════════════════════════════════════════ */
type FakeEntry = {
  animation: { name: string };
  trackIndex: number;
  loop: boolean;
  delay: number;
  mixDuration: number;
  mixBlend: threejsSpine.MixBlend;
  alpha: number;
  listener: any;
  next: FakeEntry | null;
  mixingFrom: FakeEntry | null;
  mixingTo: FakeEntry | null;
};
type StubOptions = {
  animations?: string[];
  /** 写进 `state.data.skeletonData.defaultMix`（模拟带 defaultMix 的骨架数据桩） */
  skeletonDefaultMix?: number;
  /** 写进 `state.data.defaultMix`（AnimationStateData.defaultMix） */
  stateDefaultMix?: number;
};

function makeStub(opts: StubOptions = {}) {
  const animations = opts.animations ?? [
    'idle',
    'greet',
    'chat',
    'touch1',
    'touch2',
  ];
  const tracks: Array<FakeEntry | null> = [];
  const added: Array<{
    track: number;
    name: string;
    loop: boolean;
    delay: number;
    entry: FakeEntry;
  }> = [];
  const setCalls: Array<{
    track: number;
    name: string;
    loop: boolean;
    entry: FakeEntry;
  }> = [];
  const emptyCalls: Array<{ track: number; mix: number; entry: FakeEntry }> =
    [];
  const cleared: number[] = [];
  const updates: number[] = [];

  const makeEntry = (
    track: number,
    name: string,
    loop: boolean,
    delay: number
  ): FakeEntry => ({
    animation: { name },
    trackIndex: track,
    loop,
    delay,
    mixDuration: 0,
    mixBlend: threejsSpine.MixBlend.replace,
    alpha: 1,
    listener: null,
    next: null,
    mixingFrom: null,
    mixingTo: null,
  });

  const skeletonData: any = {
    findAnimation: (name: string) =>
      animations.indexOf(name) >= 0 ? { name } : null,
  };
  if (opts.skeletonDefaultMix !== undefined) {
    skeletonData.defaultMix = opts.skeletonDefaultMix;
  }
  const stateData: any = { skeletonData };
  if (opts.stateDefaultMix !== undefined) {
    stateData.defaultMix = opts.stateDefaultMix;
  }

  const state: any = {
    tracks,
    data: stateData,
    getCurrent: (track: number) => tracks[track] ?? null,
    setAnimation: (track: number, name: string, loop: boolean) => {
      const prev = tracks[track] ?? null;
      const entry = makeEntry(track, name, loop, 0);
      /** 模拟 Spine `setCurrent`：旧 current 挂成 `mixingFrom`（从旧动画交叉淡入） */
      if (prev) {
        entry.mixingFrom = prev;
        prev.mixingTo = entry;
      }
      tracks[track] = entry;
      setCalls.push({ track, name, loop, entry });
      return entry;
    },
    addAnimation: (
      track: number,
      name: string,
      loop: boolean,
      delay: number
    ) => {
      const entry = makeEntry(track, name, loop, delay);
      const cur = tracks[track] ?? null;
      if (!cur) {
        tracks[track] = entry;
      } else {
        let last = cur;
        while (last.next) {
          last = last.next;
        }
        last.next = entry;
      }
      added.push({ track, name, loop, delay, entry });
      return entry;
    },
    setEmptyAnimation: (track: number, mix: number) => {
      const entry = makeEntry(track, '<empty>', false, 0);
      entry.mixDuration = mix;
      tracks[track] = entry;
      emptyCalls.push({ track, mix, entry });
      return entry;
    },
    clearTrack: (track: number) => {
      tracks[track] = null;
      cleared.push(track);
    },
    /** 最小 update 桩：overlay 淡入的 state.update 钩子会包住它并推进 alpha */
    update: (delta: number) => {
      updates.push(delta);
    },
  };

  let setupCalls = 0;
  const skeleton = {
    setToSetupPose: () => {
      setupCalls++;
    },
  };
  const mesh: any = { state, skeleton };
  /**
   * 原始 update 引用（挂钩子之前）。测试要用它判断钩子是否已卸载；不能在 trigger
   * 之后读 `state.update` —— 那时它可能已经是钩子包装函数。
   */
  const originalUpdate = state.update;
  return {
    state,
    mesh,
    tracks,
    added,
    setCalls,
    emptyCalls,
    cleared,
    updates,
    originalUpdate,
    setupCalls: () => setupCalls,
  };
}

const baseOptions = () => ({
  skeletonFile: 'regress144-stub',
  idleAnimationName: 'idle',
  touchAnimations: ['touch1', 'touch2'],
  zones: [{ id: 'full', u0: 0, v0: 0, u1: 1, v1: 1 } as any],
  random: () => 0,
});

/** 造一个带 initial idle 的叠加/单轨道控制器并触发 touch1 */
function runOverlay(opts: StubOptions = {}, options: Record<string, any> = {}) {
  const rig = makeStub(opts);
  rig.state.setAnimation(0, 'idle', true);
  const tc = createTouchController(rig.mesh, {
    ...baseOptions(),
    ...options,
  });
  const played = tc.trigger({ animation: 'touch1' } as any, 'touch');
  const added = rig.added[rig.added.length - 1];
  const complete = () => {
    if (added?.entry?.listener?.complete) {
      added.entry.listener.complete();
    }
  };
  return { rig, tc, played, added, complete };
}

function runSingle(opts: StubOptions = {}, options: Record<string, any> = {}) {
  const rig = makeStub(opts);
  rig.state.setAnimation(0, 'idle', true);
  const finishedMixes: number[] = [];
  let resumedEntry: FakeEntry | null = null;
  const tc = createTouchController(rig.mesh, {
    ...baseOptions(),
    queueTrack: 0,
    ...options,
    onActionFinished: (mixSeconds: number) => {
      finishedMixes.push(mixSeconds);
      // 模拟 idleSequence.resume(mixSeconds)：setAnimation 后把 mixSeconds 设到新 entry
      const back = rig.state.setAnimation(0, 'idle', true);
      back.mixDuration = mixSeconds;
      resumedEntry = back;
    },
  });
  const played = tc.trigger({ animation: 'touch1' } as any, 'touch');
  const added = rig.added[rig.added.length - 1];
  const complete = () => {
    if (added?.entry?.listener?.complete) {
      added.entry.listener.complete();
    }
  };
  return {
    rig,
    tc,
    played,
    added,
    complete,
    finishedMixes,
    getResumedEntry: () => resumedEntry,
  };
}

/** 造一个 `replace` 模型的控制器（initial idle 已在 track 0） */
function runReplace(opts: StubOptions = {}, options: Record<string, any> = {}) {
  const rig = makeStub(opts);
  rig.state.setAnimation(0, 'idle', true);
  const finishedMixes: number[] = [];
  const actions: string[] = [];
  let resumedEntry: FakeEntry | null = null;
  const tc = createTouchController(rig.mesh, {
    ...baseOptions(),
    trackModel: 'replace',
    ...options,
    onAction: (p) => actions.push(p.animation),
    onActionFinished: (mixSeconds: number) => {
      finishedMixes.push(mixSeconds);
      // 模拟 index 的 resumeIdle：异步 setAnimation 回常驻，并把 mixSeconds 设到新 entry
      const back = rig.state.setAnimation(0, 'idle', true);
      back.mixDuration = mixSeconds;
      resumedEntry = back;
    },
  });
  const trigger = (name: string, source: any = 'touch') =>
    tc.trigger({ animation: name } as any, source);
  const lastSet = () => rig.setCalls[rig.setCalls.length - 1];
  const completeLast = () => {
    const e = lastSet()?.entry;
    if (e?.listener?.complete) {
      e.listener.complete();
    }
  };
  return {
    rig,
    tc,
    trigger,
    lastSet,
    completeLast,
    finishedMixes,
    actions,
    getResumedEntry: () => resumedEntry,
  };
}

/* ══════════════════════════════════════════════════════════════════════════
 * B. 缺省（无配置、无骨架 defaultMix）= 现状：叠加 + 0.25
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nB. 无配置 ⇒ 叠加 + 旧版 0.25');

{
  const r = runOverlay();
  ok('B1 触发成功', r.played === true);
  ok(
    'B2 动作叠加在 track 2（loop=false, delay=0）',
    r.added?.track === 2 &&
      r.added?.name === 'touch1' &&
      r.added?.loop === false &&
      r.added?.delay === 0,
    JSON.stringify({
      track: r.added?.track,
      name: r.added?.name,
      loop: r.added?.loop,
      delay: r.added?.delay,
    })
  );
  ok(
    'B3 叠加 entry 保持不写 mixDuration（=0，旧行为）',
    r.added?.entry.mixDuration === 0,
    `mixDuration=${r.added?.entry.mixDuration}`
  );
  ok(
    'B4 叠加 entry 仍使用 MixBlend.setup（2026-12-24 修复不回退）',
    r.added?.entry.mixBlend === threejsSpine.MixBlend.setup,
    String(r.added?.entry.mixBlend)
  );
  r.complete();
  ok(
    'B5 收尾 = setEmptyAnimation(2, 0.25)（旧版 mixOut 缺省）',
    r.rig.emptyCalls.length === 1 &&
      r.rig.emptyCalls[0].track === 2 &&
      Math.abs(r.rig.emptyCalls[0].mix - 0.25) < 1e-9,
    JSON.stringify(r.rig.emptyCalls.map((c) => [c.track, c.mix]))
  );
  ok(
    'B6 收尾时 mixBlend 复位回 replace',
    r.added?.entry.mixBlend === threejsSpine.MixBlend.replace
  );
  r.tc.dispose();
}

/* ══════════════════════════════════════════════════════════════════════════
 * C. config.spine 覆盖：mixIn / mixOut 各自独立
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nC. config 覆盖生效（mixIn / mixOut 各自独立）');

{
  const rIn = runOverlay({}, { mixIn: 0.4 });
  near(
    'C1 只写 mixIn=0.4 ⇒ 叠加 entry.mixDuration=0.4',
    rIn.added.entry.mixDuration,
    0.4
  );
  rIn.complete();
  near('C2 未写 mixOut ⇒ 收尾仍为旧版 0.25', rIn.rig.emptyCalls[0].mix, 0.25);
  rIn.tc.dispose();

  const rOut = runOverlay({}, { mixOut: 0.6 });
  near(
    'C3 只写 mixOut=0.6 ⇒ 叠加 entry 不写 mixIn（保持 0）',
    rOut.added.entry.mixDuration,
    0
  );
  rOut.complete();
  near(
    'C4 mixOut=0.6 独立生效（setEmptyAnimation(2, 0.6)）',
    rOut.rig.emptyCalls[0].mix,
    0.6
  );
  rOut.tc.dispose();

  const rBoth = runOverlay({}, { mixIn: 0.4, mixOut: 0.6 });
  near('C5 两者都写 ⇒ mixIn=0.4', rBoth.added.entry.mixDuration, 0.4);
  rBoth.complete();
  near('C6 两者都写 ⇒ mixOut=0.6', rBoth.rig.emptyCalls[0].mix, 0.6);
  rBoth.tc.dispose();
}

/* ══════════════════════════════════════════════════════════════════════════
 * D. 骨架 defaultMix 被读取；config 胜出；显式 0 = 硬切
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nD. 骨架 defaultMix 读取与优先级');

{
  const rSk = runOverlay({ skeletonDefaultMix: 0.2 });
  near(
    'D1 骨架 defaultMix=0.2 且无 config ⇒ entry.mixDuration=0.2',
    rSk.added.entry.mixDuration,
    0.2
  );
  rSk.complete();
  near(
    'D2 骨架 defaultMix=0.2 ⇒ 收尾 setEmptyAnimation(2, 0.2)',
    rSk.rig.emptyCalls[0].mix,
    0.2
  );
  rSk.tc.dispose();

  const rWin = runOverlay(
    { skeletonDefaultMix: 0.2 },
    { mixIn: 0.5, mixOut: 0.7 }
  );
  near(
    'D3 骨架 0.2 + config 0.5 ⇒ config 胜出（mixIn=0.5）',
    rWin.added.entry.mixDuration,
    0.5
  );
  rWin.complete();
  near(
    'D4 骨架 0.2 + config 0.7 ⇒ config 胜出（mixOut=0.7）',
    rWin.rig.emptyCalls[0].mix,
    0.7
  );
  rWin.tc.dispose();

  const rZero = runOverlay(
    { skeletonDefaultMix: 0.2 },
    { mixIn: 0, mixOut: 0 }
  );
  near('D5 显式 0 / 0 覆盖骨架 0.2 ⇒ 硬切', rZero.added.entry.mixDuration, 0);
  rZero.complete();
  near('D6 显式 mixOut=0 生效', rZero.rig.emptyCalls[0].mix, 0);
  rZero.tc.dispose();

  const rState = runOverlay({ stateDefaultMix: 0.3 });
  near(
    'D7 SkeletonData 无字段但 state.data.defaultMix=0.3 ⇒ 采用',
    rState.added.entry.mixDuration,
    0.3
  );
  rState.tc.dispose();

  const rSkZero = runOverlay({ skeletonDefaultMix: 0 });
  near(
    'D8 骨架 defaultMix=0 是合法值 ⇒ 采用 0（不回退 0.25）',
    rSkZero.added.entry.mixDuration,
    0
  );
  rSkZero.tc.dispose();
}

/* ══════════════════════════════════════════════════════════════════════════
 * E. 单轨道模式：mixIn → 动作 TrackEntry；mixOut → 交还后的 TrackEntry
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nE. 单轨道模式（queueTrack=0）显式写 mixIn / mixOut');

{
  const r = runSingle();
  ok(
    'E1 单轨道触发成功且排在 track 0（loop=false, delay=0）',
    r.played === true &&
      r.added?.track === 0 &&
      r.added?.loop === false &&
      r.added?.delay === 0,
    JSON.stringify({
      track: r.added?.track,
      loop: r.added?.loop,
      delay: r.added?.delay,
    })
  );
  ok(
    'E2 无配置无骨架 ⇒ 动作 TrackEntry.mixDuration = 0.25（旧行为）',
    r.added?.entry.mixDuration === 0.25,
    `mixDuration=${r.added?.entry.mixDuration}`
  );
  r.complete();
  near('E3 播完回调收到 mixOut=0.25（旧行为）', r.finishedMixes[0], 0.25);
  near(
    'E4 交还后的下一 TrackEntry.mixDuration = 0.25（旧行为）',
    r.getResumedEntry()?.mixDuration ?? Number.NaN,
    0.25
  );
  r.tc.dispose();

  const rCfg = runSingle({}, { mixIn: 0.35, mixOut: 0.45 });
  near(
    'E5 config mixIn=0.35 ⇒ 动作 TrackEntry.mixDuration=0.35',
    rCfg.added.entry.mixDuration,
    0.35
  );
  rCfg.complete();
  near('E6 config mixOut=0.45 ⇒ 回调收到 0.45', rCfg.finishedMixes[0], 0.45);
  near(
    'E7 config mixOut=0.45 ⇒ 交还后的 TrackEntry.mixDuration=0.45',
    rCfg.getResumedEntry()?.mixDuration ?? Number.NaN,
    0.45
  );
  rCfg.tc.dispose();

  const rSk = runSingle({ skeletonDefaultMix: 0.2 });
  near(
    'E8 骨架 defaultMix=0.2 无 config ⇒ 动作 mixIn=0.2',
    rSk.added.entry.mixDuration,
    0.2
  );
  rSk.complete();
  near('E9 骨架 defaultMix=0.2 ⇒ mixOut=0.2', rSk.finishedMixes[0], 0.2);
  near(
    'E10 交还后的 TrackEntry.mixDuration=0.2',
    rSk.getResumedEntry()?.mixDuration ?? Number.NaN,
    0.2
  );
  rSk.tc.dispose();

  const rWin = runSingle(
    { skeletonDefaultMix: 0.2 },
    { mixIn: 0.5, mixOut: 0.6 }
  );
  near(
    'E11 骨架 0.2 + config 0.5/0.6 ⇒ mixIn=0.5（config 胜出）',
    rWin.added.entry.mixDuration,
    0.5
  );
  rWin.complete();
  near(
    'E12 骨架 0.2 + config 0.5/0.6 ⇒ mixOut=0.6（config 胜出）',
    rWin.finishedMixes[0],
    0.6
  );
  near(
    'E13 交还后的 TrackEntry.mixDuration=0.6',
    rWin.getResumedEntry()?.mixDuration ?? Number.NaN,
    0.6
  );
  rWin.tc.dispose();

  const rZero = runSingle({ skeletonDefaultMix: 0.2 }, { mixIn: 0, mixOut: 0 });
  near('E14 显式 0/0 ⇒ 动作 mixIn=0 硬切', rZero.added.entry.mixDuration, 0);
  rZero.complete();
  near(
    'E15 显式 mixOut=0 ⇒ 回调 0、交还 TrackEntry.mixDuration=0',
    rZero.finishedMixes[0] + (rZero.getResumedEntry()?.mixDuration ?? 1),
    0
  );
  rZero.tc.dispose();
}

/* ══════════════════════════════════════════════════════════════════════════
 * F. 源码接线（静态）
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nF. 源码接线（静态）');
{
  const SRC = (f: string): string =>
    fs.readFileSync(path.join(ROOT, 'src', f), 'utf8');
  const touchSrc = SRC('touch.ts');
  const animSrc = SRC('animator/SpineAnimator.ts');
  const indexSrc = SRC('index.ts');
  const cfgSrc = SRC('config.type.ts');

  ok(
    'F1 config.type 导出 SpineConfig / SpineTrackModel（overlay|single|replace）',
    /export type SpineTrackModel = 'overlay' \| 'single' \| 'replace'/.test(
      cfgSrc
    ) &&
      /export type SpineConfig = \{/.test(cfgSrc) &&
      /spine\?: SpineConfig;/.test(cfgSrc)
  );
  ok(
    'F2 touch.ts 使用解析后的 mixIn / mixOut（不再直接写死 TOUCH_MIX_*）',
    /trackEntry\.mixDuration = mixIn;/.test(touchSrc) &&
      /state\.setEmptyAnimation\(TOUCH_TRACK, mixOut\)/.test(touchSrc) &&
      /onActionFinished\(mixOut\)/.test(touchSrc) &&
      !/trackEntry\.mixDuration = TOUCH_MIX_IN/.test(touchSrc) &&
      !/setEmptyAnimation\(TOUCH_TRACK, TOUCH_MIX_OUT\)/.test(touchSrc)
  );
  ok(
    'F2b touch.ts 有 replace 分支：setAnimation(REPLACE_TRACK, …) 且不先 clearTrack(0)',
    /state\.setAnimation\(REPLACE_TRACK, animationName, false\)/.test(
      touchSrc
    ) &&
      /isOverlay\(\)? \{\s*state\.clearTrack\(TOUCH_TRACK\)/.test(touchSrc) ===
        false &&
      /if \(isOverlay\) \{\s*\n\s*state\.clearTrack\(TOUCH_TRACK\);/.test(
        touchSrc
      )
  );
  ok(
    'F3 SpineAnimator 构造接收 spineConfig 并用共用解析器算 mixIn/mixOut',
    /spineConfig\?: SpineConfig/.test(animSrc) &&
      /readSkeletonDefaultMix\(\s*skeletonData,\s*this\.skeletonMesh\.state\?\.data\s*\)/.test(
        animSrc
      ) &&
      !/readSkeletonDefaultMix\(\s*skeletonData\s*\)/.test(animSrc) &&
      /mixInDuration = resolveMixDuration\(/.test(animSrc) &&
      /mixOutDuration = resolveMixDuration\(/.test(animSrc) &&
      !/\.mixDuration\s*=\s*0\.25/.test(animSrc)
  );
  ok(
    'F4 SpineAnimator 镜像切换使用 this.mixInDuration / this.mixOutDuration',
    /entry\.mixDuration = this\.mixInDuration;/.test(animSrc) &&
      /entry\.mixDuration = this\.mixOutDuration;/.test(animSrc)
  );
  ok(
    'F5 SpineAnimator 提供 resumeIdle（单轨道无序列时交还常驻，显式设 mix）',
    /public resumeIdle = \(mixSeconds\?: number\): boolean =>/.test(animSrc) &&
      /entry\.mixDuration = isValidMixDuration\(mixSeconds\)/.test(animSrc)
  );
  const indexNorm = indexSrc.replace(/\s+/g, ' ');
  ok(
    'F6 index 把 config.spine 传给 SpineAnimator、idleSequence 与 touch 控制器',
    /new SpineAnimator\( meshConfig, spineAssetManager, spineCfg \)/.test(
      indexNorm
    ) &&
      /mixIn: spineCfg\?\.mixIn/.test(indexNorm) &&
      /mixOut: spineCfg\?\.mixOut/.test(indexNorm) &&
      /createIdleSequence\( configs\.idleSequence/.test(indexNorm)
  );
  ok(
    'F7 index 传 trackModel，派生 queueTrack，且单轨道无序列回调 resumeIdle',
    /resolveTrackModel\( spineCfg\?\.trackModel, !!idleSequence \)/.test(
      indexNorm
    ) &&
      /trackModel: trackModel\.model/.test(indexNorm) &&
      /queueTrack: trackModel\.model === 'single' \? IDLE_TRACK : undefined/.test(
        indexNorm
      ) &&
      /else if \(trackModel\.model !== 'overlay'\)/.test(indexNorm) &&
      /spineAnimator\.resumeIdle\(mixSeconds\)/.test(indexNorm)
  );
  const idleSrc = SRC('idleSequence.ts');
  ok(
    'F8 idleSequence 只用 config/defaultMix 时启用条目间 mix，缺省 itemMix=0',
    /readSkeletonDefaultMix\(/.test(idleSrc) &&
      /resolveMixDuration\(options\.mixIn, skeletonDefaultMix, LEGACY_SPINE_MIX\)/.test(
        idleSrc
      ) &&
      /: 0;/.test(idleSrc) &&
      /playIndex\(index \+ 1, itemMix\)/.test(idleSrc) &&
      /playIndex\(startIndex, 0, true\)/.test(idleSrc)
  );
  ok(
    'F9 SpineAnimator cursor-follow 走 cursorWorldOnPlane（正交分支取 x/y）',
    /export const cursorWorldOnPlane = \(/.test(animSrc) &&
      /isOrthographicCamera === true\) \{\s*\n\s*return new THREE\.Vector3\(unprojected\.x, unprojected\.y, planeZ\);/.test(
        animSrc
      ) &&
      /cursorWorldOnPlane\(\s*cam,/.test(animSrc)
  );
}

/* ══════════════════════════════════════════════════════════════════════════
 * G. replace 模型（单轨道立即替换 + 混合，2026-12-27 追加）
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nG. replace 模型：立即替换 / 混合 / 打断 / 取消 / 反馈模式矩阵');

{
  const r = runReplace();
  const res = r.trigger('chat');
  const entry = r.lastSet().entry;
  ok('G1 replace 触发成功', res === true);
  ok(
    'G2 用 setAnimation(0, …) 替换 track 0（未走 addAnimation）',
    r.rig.setCalls.length === 2 &&
      r.rig.added.length === 0 &&
      r.lastSet().track === 0 &&
      r.lastSet().name === 'chat' &&
      r.lastSet().loop === false,
    JSON.stringify({
      setCalls: r.rig.setCalls.length,
      added: r.rig.added.length,
      last: r.lastSet().name,
    })
  );
  ok(
    'G3 替换后立即成为 track 0 当前项，旧 idle 成为 mixingFrom',
    r.rig.tracks[0] === entry &&
      entry.mixingFrom?.animation.name === 'idle' &&
      r.tc.playingAnimation() === 'chat'
  );
  near(
    'G4 未配置 ⇒ 替换路径显式写 mixDuration=0.25（旧回退值）',
    entry.mixDuration,
    0.25
  );
  ok(
    'G5 replace 不设 overlay 专属的 MixBlend.setup',
    entry.mixBlend === threejsSpine.MixBlend.replace
  );
  ok('G6 onAction 同步触发（立即路径）', r.actions.join(',') === 'chat');
  r.completeLast();
  near('G7 完成回调收到缺省 mixOut=0.25', r.finishedMixes[0], 0.25);
  near(
    'G8 交还后的 idle TrackEntry.mixDuration=0.25',
    r.getResumedEntry()?.mixDuration ?? Number.NaN,
    0.25
  );
  r.tc.dispose();
}

{
  const r = runReplace({}, { mixIn: 0.35, mixOut: 0.45 });
  r.trigger('chat');
  near(
    'G9 config mixIn=0.35 ⇒ 新 TrackEntry.mixDuration=0.35',
    r.lastSet().entry.mixDuration,
    0.35
  );
  r.completeLast();
  near('G10 config mixOut=0.45 ⇒ 交还回调收到 0.45', r.finishedMixes[0], 0.45);
  near(
    'G11 交还后的 idle TrackEntry.mixDuration=0.45',
    r.getResumedEntry()?.mixDuration ?? Number.NaN,
    0.45
  );
  r.tc.dispose();
}

{
  const r = runReplace({ skeletonDefaultMix: 0.2 });
  r.trigger('chat');
  near(
    'G12 骨架 defaultMix=0.2 无 config ⇒ mixIn=0.2',
    r.lastSet().entry.mixDuration,
    0.2
  );
  r.completeLast();
  near('G13 骨架 defaultMix=0.2 ⇒ mixOut=0.2', r.finishedMixes[0], 0.2);
  r.tc.dispose();
}

{
  const r = runReplace(
    { skeletonDefaultMix: 0.2 },
    { mixIn: 0.5, mixOut: 0.6 }
  );
  r.trigger('chat');
  near(
    'G14 骨架 0.2 + config 0.5 ⇒ config 胜出（mixIn=0.5）',
    r.lastSet().entry.mixDuration,
    0.5
  );
  r.completeLast();
  near(
    'G15 骨架 0.2 + config 0.6 ⇒ config 胜出（mixOut=0.6）',
    r.finishedMixes[0],
    0.6
  );
  r.tc.dispose();
}

{
  const r = runReplace({ skeletonDefaultMix: 0.2 }, { mixIn: 0, mixOut: 0 });
  r.trigger('chat');
  near(
    'G16 显式 0/0 覆盖骨架 0.2 ⇒ 进入硬切（mixIn=0）',
    r.lastSet().entry.mixDuration,
    0
  );
  r.completeLast();
  near('G17 显式 mixOut=0 ⇒ 交还回调 0', r.finishedMixes[0], 0);
  r.tc.dispose();
}

/* ── 打断：immediate / legacy ─────────────────────────────────────────── */
{
  const r = runReplace(
    {},
    { mixIn: 0.3, mixOut: 0.4, touchFeedbackMode: 'immediate' }
  );
  r.trigger('touch1');
  const first = r.lastSet().entry;
  const played = r.trigger('touch2');
  ok(
    'G18 immediate：播放中再次点击 ⇒ 立即替换并带 mixIn=0.3',
    played === true &&
      r.rig.setCalls.length === 3 &&
      r.lastSet().name === 'touch2' &&
      r.lastSet().entry.mixDuration === 0.3 &&
      r.lastSet().entry.mixingFrom === first &&
      r.rig.tracks[0] === r.lastSet().entry,
    JSON.stringify({
      played,
      setCalls: r.rig.setCalls.length,
      last: r.lastSet().name,
      mix: r.lastSet().entry.mixDuration,
    })
  );
  ok(
    'G19 打断后两条动作都同步回调了 onAction',
    r.actions.join(',') === 'touch1,touch2',
    r.actions.join(',')
  );
  first.listener.complete();
  ok(
    'G20 被替换旧 entry 的迟到 complete 不误触发交还',
    r.finishedMixes.length === 0 && r.tc.playingAnimation() === 'touch2'
  );
  r.completeLast();
  near('G21 新动作完成才交还 mixOut=0.4', r.finishedMixes[0], 0.4);
  r.tc.dispose();
}

{
  const r = runReplace({}, { mixIn: 0.3, mixOut: 0.4 });
  r.trigger('touch1');
  const first = r.lastSet().entry;
  const second = r.trigger('touch2');
  ok(
    'G22 legacy（缺省）：触摸动作播放中点击 ⇒ skip，不替换',
    second === false &&
      r.rig.setCalls.length === 2 &&
      r.lastSet().entry === first &&
      r.tc.snapshot().skippedCount === 1,
    `second=${second} skipped=${r.tc.snapshot().skippedCount}`
  );
  r.tc.dispose();
}

{
  const r = runReplace({}, { mixIn: 0.3, mixOut: 0.4 });
  const greetPlayed = r.trigger('greet', 'greet');
  const greetEntry = r.lastSet().entry;
  const touchPlayed = r.trigger('touch2', 'touch');
  ok(
    'G23 legacy：正在播 greet/standby 时点击 ⇒ 打断并替换（带 mixIn）',
    greetPlayed === true &&
      touchPlayed === true &&
      r.lastSet().name === 'touch2' &&
      r.lastSet().entry.mixDuration === 0.3 &&
      r.lastSet().entry.mixingFrom === greetEntry &&
      r.rig.tracks[0] === r.lastSet().entry,
    JSON.stringify({
      greetPlayed,
      touchPlayed,
      last: r.lastSet().name,
      mix: r.lastSet().entry.mixDuration,
    })
  );
  const autoWhileTouch = r.trigger('chat', 'standby');
  ok(
    'G24 自动事件在触摸播放期间 ⇒ reject（不打断用户动作）',
    autoWhileTouch === false && r.lastSet().name === 'touch2'
  );
  r.tc.dispose();
}

/* ── 打断：queue（1 槽待播，不靠 track 0 队列）────────────────────────── */
{
  const r = runReplace(
    {},
    { mixIn: 0.3, mixOut: 0.4, touchFeedbackMode: 'queue' }
  );
  const p1 = r.trigger('touch1');
  const firstEntry = r.lastSet().entry;
  const p2 = r.trigger('touch2');
  ok(
    'G25 queue：播放中点击进待播槽（返回 false，不当场替换）',
    p1 === true &&
      p2 === false &&
      r.tc.snapshot().queuedCount === 1 &&
      r.rig.setCalls.length === 2 &&
      r.lastSet().entry === firstEntry,
    `p1=${p1} p2=${p2} queued=${r.tc.snapshot().queuedCount}`
  );
  const p3 = r.trigger('chat');
  ok(
    'G26 queue：容量 1，只保留最新一条待播',
    p3 === false &&
      r.tc.snapshot().queuedCount === 1 &&
      r.rig.setCalls.length === 2
  );
  firstEntry.listener.complete();
  ok(
    'G27 queue：当前条完成先排宏任务接力待播，不先交还',
    r.finishedMixes.length === 0 && r.tc.snapshot().queuedCount === 0
  );
  flushTimers();
  ok(
    'G28 queue：待播项（最新一条 chat）用 replace + mixIn=0.3 立即播放',
    r.lastSet().name === 'chat' &&
      r.lastSet().track === 0 &&
      r.lastSet().entry.mixDuration === 0.3 &&
      r.rig.tracks[0] === r.lastSet().entry &&
      r.actions.join(',') === 'touch1,chat',
    JSON.stringify({ last: r.lastSet().name, actions: r.actions })
  );
  near('G29 queue：待播接力前未交还', r.finishedMixes.length, 0);
  r.completeLast();
  near('G30 queue：最后一条完成才交还 mixOut=0.4', r.finishedMixes[0], 0.4);
  r.tc.dispose();
}

/* ── none ─────────────────────────────────────────────────────────────── */
{
  const r = runReplace(
    {},
    { mixIn: 0.3, mixOut: 0.4, touchFeedbackMode: 'none' }
  );
  r.trigger('touch1');
  const skipped = r.trigger('touch2');
  ok(
    'G31 none：播放中点击无反馈（skip，不替换）',
    skipped === false &&
      r.rig.setCalls.length === 2 &&
      r.lastSet().name === 'touch1' &&
      r.tc.snapshot().skippedCount === 1
  );
  r.completeLast();
  near('G32 none：完成后正常交还（mixOut=0.4）', r.finishedMixes[0], 0.4);
  const again = r.trigger('touch2');
  ok(
    'G33 none：空闲后点击照常 replace',
    again === true &&
      r.lastSet().name === 'touch2' &&
      r.lastSet().entry.mixDuration === 0.3
  );
  r.tc.dispose();
}

/* ── 取消路径（d）─────────────────────────────────────────────────────── */
{
  const r = runReplace({}, { mixIn: 0.3, mixOut: 0.4 });
  r.trigger('touch1');
  const active = r.lastSet().entry;
  active.listener.dispose();
  ok(
    'G34 活动 replace entry 被 dispose ⇒ 清 active/不忙，不误触发交还',
    r.tc.isBusy() === false &&
      r.tc.playingAnimation() === '' &&
      r.finishedMixes.length === 0
  );
  r.tc.reset();
  ok(
    'G35 replace reset：清 track 0 并放回常驻 idle（无交还回调）',
    r.finishedMixes.length === 0 &&
      r.tc.playingAnimation() === '' &&
      r.rig.cleared.indexOf(0) >= 0 &&
      r.rig.tracks[0]?.animation.name === 'idle'
  );
  const played = r.trigger('touch2');
  ok(
    'G36 replace reset 后新动作照常替换并带 mixIn',
    played === true &&
      r.lastSet().name === 'touch2' &&
      r.lastSet().entry.mixDuration === 0.3
  );
  r.tc.dispose();
}

{
  const r = runReplace(
    {},
    { mixIn: 0.3, mixOut: 0.4, touchFeedbackMode: 'queue' }
  );
  r.trigger('touch1');
  r.trigger('touch2');
  r.tc.reset();
  flushTimers();
  ok(
    'G37 replace reset 清掉待播槽与定时器：旧待播不播、不回调',
    r.finishedMixes.length === 0 &&
      r.actions.join(',') === 'touch1' &&
      r.tc.snapshot().queuedCount === 0 &&
      r.rig.tracks[0]?.animation.name === 'idle',
    `actions=${r.actions.join(',')} queued=${r.tc.snapshot().queuedCount}`
  );
  r.tc.dispose();
}

{
  /* touch.ts 的交接保护：complete 后 activeEntry 已清，但轨道还挂着刚播完的动作 */
  const rig = makeStub({});
  rig.state.setAnimation(0, 'idle', true);
  const fin: number[] = [];
  const tc = createTouchController(rig.mesh, {
    ...baseOptions(),
    trackModel: 'replace',
    mixIn: 0.3,
    mixOut: 0.4,
    onActionFinished: (m) => fin.push(m),
  });
  const firstPlayed = tc.trigger({ animation: 'touch1' } as any, 'touch');
  const firstEntry = rig.setCalls[rig.setCalls.length - 1].entry;
  firstEntry.listener.complete();
  const second = tc.trigger({ animation: 'touch2' } as any, 'touch');
  ok(
    'G38 交接保护：完成→交还窗口内新点击被挡住（不丢动作）',
    firstPlayed === true &&
      fin.length === 1 &&
      second === false &&
      tc.snapshot().skippedCount === 1 &&
      rig.setCalls.length === 2 &&
      rig.tracks[0]?.animation.name === 'touch1',
    `second=${second} skipped=${tc.snapshot().skippedCount} calls=${
      rig.setCalls.length
    }`
  );
  rig.state.setAnimation(0, 'idle', true);
  const third = tc.trigger({ animation: 'touch2' } as any, 'touch');
  ok(
    'G39 交接保护：常驻动画恢复后再次可触发',
    third === true && rig.setCalls[rig.setCalls.length - 1].name === 'touch2'
  );
  tc.dispose();
}

/* ══════════════════════════════════════════════════════════════════════════
 * H. idleSequence 条目间切换的 mix（缺省 0；显式配置/骨架 defaultMix 才启用）
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nH. idleSequence 条目间切换的 mix');

{
  const seqRig = (opts: StubOptions = {}, mixIn?: number) => {
    const animations = ['idle', 'chat', 'touch1'];
    const rig = makeStub({ animations, ...opts });
    const seq = createIdleSequence(
      { enabled: true, items: ['chat', 'touch1'], gapMs: 0, startIndex: 0 },
      rig.mesh,
      {
        availableAnimations: animations,
        entries: [],
        mixIn,
      }
    )!;
    const initialCall = rig.setCalls[rig.setCalls.length - 1];
    return { rig, seq, initialCall };
  };

  {
    const { rig, seq, initialCall } = seqRig();
    initialCall.entry.listener.complete();
    flushTimers();
    const nextCall = rig.setCalls[rig.setCalls.length - 1];
    ok(
      'H1 无配置无骨架 ⇒ 条目间切换仍为硬切 0（初始项也 0）',
      nextCall.name === 'touch1' &&
        initialCall.entry.mixDuration === 0 &&
        nextCall.entry.mixDuration === 0,
      `initial=${initialCall.entry.mixDuration} next=${nextCall.entry.mixDuration}`
    );
    seq.dispose();
  }

  {
    const { rig, seq, initialCall } = seqRig({}, 0.4);
    initialCall.entry.listener.complete();
    flushTimers();
    const nextCall = rig.setCalls[rig.setCalls.length - 1];
    ok(
      'H2 显式 spine.mixIn=0.4 ⇒ 条目间切换写 mixDuration=0.4；首项仍 0',
      nextCall.name === 'touch1' &&
        initialCall.entry.mixDuration === 0 &&
        nextCall.entry.mixDuration === 0.4,
      `initial=${initialCall.entry.mixDuration} next=${nextCall.entry.mixDuration}`
    );
    seq.dispose();
  }

  {
    const { rig, seq, initialCall } = seqRig({ skeletonDefaultMix: 0.2 });
    initialCall.entry.listener.complete();
    flushTimers();
    const nextCall = rig.setCalls[rig.setCalls.length - 1];
    ok(
      'H3 骨架 defaultMix=0.2（无 config）⇒ 条目间切换写 0.2；首项仍 0',
      nextCall.entry.mixDuration === 0.2 && initialCall.entry.mixDuration === 0,
      `initial=${initialCall.entry.mixDuration} next=${nextCall.entry.mixDuration}`
    );
    seq.dispose();
  }

  {
    const { rig, seq, initialCall } = seqRig({ skeletonDefaultMix: 0.2 }, 0.5);
    initialCall.entry.listener.complete();
    flushTimers();
    const nextCall = rig.setCalls[rig.setCalls.length - 1];
    near(
      'H4 骨架 0.2 + config mixIn=0.5 ⇒ config 胜出（条目间 0.5）',
      nextCall.entry.mixDuration,
      0.5
    );
    seq.dispose();
  }

  {
    const { rig, seq, initialCall } = seqRig({ skeletonDefaultMix: 0.2 }, 0);
    initialCall.entry.listener.complete();
    flushTimers();
    const nextCall = rig.setCalls[rig.setCalls.length - 1];
    near(
      'H5 骨架 0.2 + 显式 mixIn=0 ⇒ 条目间仍硬切 0',
      nextCall.entry.mixDuration,
      0
    );
    seq.dispose();
  }

  {
    const { rig, seq } = seqRig({}, 0.4);
    seq.next();
    const nextCall = rig.setCalls[rig.setCalls.length - 1];
    near(
      'H6 手动 next() 也按条目间 mix 值（0.4）',
      nextCall.entry.mixDuration,
      0.4
    );
    seq.reset();
    const resetCall = rig.setCalls[rig.setCalls.length - 1];
    near('H7 reset() 静默重播首项保持硬切 0', resetCall.entry.mixDuration, 0);
    seq.dispose();
  }
}

/* ══════════════════════════════════════════════════════════════════════════
 * I. 真实 S9 骨架（tracked demo，不依赖 dist/bundle.js）
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nI. 真实骨架：overlay / single / replace 的运行时差异');

const SKEL_PATH =
  process.argv[2] ||
  process.env.WK_SKEL ||
  path.join(ROOT, 'demo', 'S9_盛夏游乐场', 'assets', 'SoulDress_Asuna_09.skel');
const FAKE_REGION: any = {
  u: 0,
  v: 0,
  u2: 1,
  v2: 1,
  width: 1,
  height: 1,
  originalWidth: 1,
  originalHeight: 1,
  offsetX: 0,
  offsetY: 0,
  degreesRotated: false,
};
class DummyLoader {
  private wrap(a: any) {
    a.region = FAKE_REGION;
    return a;
  }
  newRegionAttachment(_s: any, n: string) {
    return this.wrap(new RegionAttachment(n));
  }
  newMeshAttachment(_s: any, n: string) {
    return this.wrap(new MeshAttachment(n));
  }
  newBoundingBoxAttachment(n: string) {
    return new BoundingBoxAttachment(n);
  }
  newPathAttachment(n: string) {
    return new PathAttachment(n);
  }
  newClippingAttachment(n: string) {
    return new ClippingAttachment(n);
  }
}
const realBinary = new SkeletonBinary(new DummyLoader() as any);
realBinary.scale = 0.7576;
const realSd: any = realBinary.readSkeletonData(
  new Uint8Array(fs.readFileSync(SKEL_PATH)) as any
);
const REAL_NAMES: string[] = (realSd.animations ?? []).map((a: any) => a.name);
const REAL_OK =
  REAL_NAMES.indexOf('idle') >= 0 &&
  REAL_NAMES.indexOf('chat') >= 0 &&
  REAL_NAMES.indexOf('touch2') >= 0;
ok(
  'I0 示例骨架包含 idle / chat / touch2',
  REAL_OK,
  `skel=${SKEL_PATH} anims=${REAL_NAMES.slice(0, 8).join(',')}…`
);

if (REAL_OK) {
  const DT = 1 / 60;
  const stepReal = (skeleton: any, state: any, n = 1) => {
    for (let i = 0; i < n; i++) {
      state.update(DT);
      state.apply(skeleton);
      skeleton.updateWorldTransform();
    }
  };
  const realRig = (initIdleSeconds = 1) => {
    const skeleton = new Skeleton(realSd);
    const state = new AnimationState(new AnimationStateData(realSd));
    state.setAnimation(0, 'idle', true);
    stepReal(skeleton, state, Math.round(initIdleSeconds / DT));
    return { skeleton, state };
  };
  const realOpts = (extra: Record<string, any> = {}) => ({
    ...baseOptions(),
    touchAnimations: ['chat', 'touch1', 'touch2'],
    ...extra,
  });

  /* I1 起始时机：overlay 不动 track0 / single 排到队尾 / replace 立即替换 */
  {
    const rOverlay = realRig();
    const overlayTc = createTouchController(
      { state: rOverlay.state, skeleton: rOverlay.skeleton } as any,
      realOpts({ trackModel: 'overlay' })
    );
    const overlayPlayed = overlayTc.trigger(
      { animation: 'chat' } as any,
      'touch'
    );
    ok(
      'I1 overlay：立即叠到 track 2（track0 仍 idle，mixDuration=0，MixBlend.setup）',
      overlayPlayed === true &&
        rOverlay.state.getCurrent(0)?.animation?.name === 'idle' &&
        rOverlay.state.getCurrent(2)?.animation?.name === 'chat' &&
        rOverlay.state.getCurrent(2)?.mixDuration === 0 &&
        rOverlay.state.getCurrent(2)?.mixBlend === threejsSpine.MixBlend.setup,
      JSON.stringify({
        t0: rOverlay.state.getCurrent(0)?.animation?.name,
        t2: rOverlay.state.getCurrent(2)?.animation?.name,
        mix: rOverlay.state.getCurrent(2)?.mixDuration,
      })
    );
    overlayTc.dispose();

    const rSingle = realRig();
    const singleTc = createTouchController(
      { state: rSingle.state, skeleton: rSingle.skeleton } as any,
      realOpts({ trackModel: 'single', queueTrack: 0, mixIn: 0.2 })
    );
    const singlePlayed = singleTc.trigger(
      { animation: 'chat' } as any,
      'touch'
    );
    const sNow = rSingle.state.getCurrent(0);
    ok(
      'I2 single：没有立即替换；track0 仍 idle，chat 挂在 next（delay>0）',
      singlePlayed === true &&
        sNow?.animation?.name === 'idle' &&
        sNow?.next?.animation?.name === 'chat' &&
        (sNow?.next?.delay ?? 0) > 0 &&
        rSingle.state.getCurrent(2) == null,
      JSON.stringify({
        cur: sNow?.animation?.name,
        next: sNow?.next?.animation?.name,
        delay: sNow?.next?.delay,
      })
    );
    singleTc.dispose();

    const rReplace = realRig();
    const replaceTc = createTouchController(
      { state: rReplace.state, skeleton: rReplace.skeleton } as any,
      realOpts({ trackModel: 'replace', mixIn: 0.2, mixOut: 0.3 })
    );
    const replacePlayed = replaceTc.trigger(
      { animation: 'chat' } as any,
      'touch'
    );
    const rNow = rReplace.state.getCurrent(0);
    ok(
      'I3 replace：立即替换 track0=chat、delay=0、mixDuration=0.2、mixingFrom=idle、不占 track2',
      replacePlayed === true &&
        rNow?.animation?.name === 'chat' &&
        rNow?.delay === 0 &&
        rNow?.mixDuration === 0.2 &&
        rNow?.mixingFrom?.animation?.name === 'idle' &&
        rReplace.state.getCurrent(2) == null,
      JSON.stringify({
        cur: rNow?.animation?.name,
        delay: rNow?.delay,
        mix: rNow?.mixDuration,
        from: rNow?.mixingFrom?.animation?.name,
        t2: rReplace.state.getCurrent(2)?.animation?.name ?? null,
      })
    );
    stepReal(rReplace.skeleton, rReplace.state, 12); // 0.2s：混入进行中/刚完成
    ok(
      'I4 replace：0.2s 内动作已推进（不走排队等待 idle 循环结束）',
      (rReplace.state.getCurrent(0)?.trackTime ?? 0) > 0.15,
      `trackTime=${rReplace.state.getCurrent(0)?.trackTime}`
    );
    replaceTc.dispose();
  }

  /* I5 replace 完成 → 异步 resumeIdle(mixOut) → chat 独有通道回到 setup pose */
  {
    const r = realRig();
    const finished: number[] = [];
    let resumeEntry: any = null;
    const tc = createTouchController(
      { state: r.state, skeleton: r.skeleton } as any,
      realOpts({
        trackModel: 'replace',
        mixIn: 0.2,
        mixOut: 0.3,
        onActionFinished: (m: number) => {
          finished.push(m);
          window.setTimeout(() => {
            const e = r.state.setAnimation(0, 'idle', true);
            if (e) {
              e.mixDuration = m;
            }
            resumeEntry = e;
          }, 0);
        },
      })
    );
    const played = tc.trigger({ animation: 'chat' } as any, 'touch');
    let frames = 0;
    while (!finished.length && frames < 900) {
      stepReal(r.skeleton, r.state, 1);
      flushTimers();
      frames++;
    }
    ok(
      'I5 replace：chat 播完触发交还，mixOut=0.3 写到交还 idle 的 TrackEntry',
      played === true &&
        finished.length === 1 &&
        Math.abs(finished[0] - 0.3) < 1e-9 &&
        resumeEntry?.animation?.name === 'idle' &&
        Math.abs(resumeEntry?.mixDuration - 0.3) < 1e-9,
      JSON.stringify({
        played,
        finished,
        resume: resumeEntry?.animation?.name,
        mix: resumeEntry?.mixDuration,
      })
    );
    stepReal(r.skeleton, r.state, 60); // 混出 0.3s + 余量
    const bone = (name: string) =>
      (r.skeleton.bones as any[]).find((b: any) => b.data.name === name);
    const slot = (name: string) =>
      (r.skeleton.slots as any[]).find((s: any) => s.data.name === name);
    const b93 = bone('bone93');
    const b94 = bone('bone94');
    const y43 = slot('YS43');
    const y48 = slot('YS48');
    const close = (a: number, b: number) => Math.abs(a - b) < 1e-4;
    ok(
      'I6 replace 混出后 chat 独有通道回到 setup pose（AnimState FIRST+setup 混合）',
      !!b93 &&
        !!b94 &&
        !!y43 &&
        !!y48 &&
        close(b93.rotation, b93.data.rotation) &&
        close(b94.rotation, b94.data.rotation) &&
        close(b93.scaleX, b93.data.scaleX) &&
        close(b93.scaleY, b93.data.scaleY) &&
        close(y43.color.r, y43.data.color.r) &&
        close(y43.color.g, y43.data.color.g) &&
        close(y43.color.b, y43.data.color.b) &&
        close(y43.color.a, y43.data.color.a) &&
        close(y48.color.r, y48.data.color.r) &&
        close(y48.color.g, y48.data.color.g) &&
        close(y48.color.b, y48.data.color.b) &&
        close(y48.color.a, y48.data.color.a),
      JSON.stringify({
        b93rot: [b93?.rotation, b93?.data.rotation],
        b94rot: [b94?.rotation, b94?.data.rotation],
        y43a: [y43?.color.a, y43?.data.color.a],
        y48a: [y48?.color.a, y48?.data.color.a],
      })
    );
    tc.dispose();
  }

  /* I7 replace 实时打断 + reset 取消 */
  {
    const r = realRig();
    const fin: number[] = [];
    const tc = createTouchController(
      { state: r.state, skeleton: r.skeleton } as any,
      realOpts({
        trackModel: 'replace',
        mixIn: 0.2,
        mixOut: 0.3,
        touchFeedbackMode: 'immediate',
        onActionFinished: (m: number) => fin.push(m),
      })
    );
    tc.trigger({ animation: 'chat' } as any, 'touch');
    stepReal(r.skeleton, r.state, 6); // 0.1s
    const before = r.state.getCurrent(0);
    const interrupted = tc.trigger({ animation: 'touch2' } as any, 'touch');
    const now = r.state.getCurrent(0);
    ok(
      'I7 replace 实时打断：immediate 再次点击 ⇒ setAnimation 替换并带 mixIn/mixingFrom',
      interrupted === true &&
        before?.animation?.name === 'chat' &&
        now?.animation?.name === 'touch2' &&
        now?.mixDuration === 0.2 &&
        now?.mixingFrom?.animation?.name === 'chat',
      JSON.stringify({
        before: before?.animation?.name,
        now: now?.animation?.name,
        mix: now?.mixDuration,
        from: now?.mixingFrom?.animation?.name,
      })
    );
    tc.reset();
    ok(
      'I8 replace reset（取消路径）：清轨/复位后回到 idle，不触发 onActionFinished',
      r.state.getCurrent(0)?.animation?.name === 'idle' &&
        fin.length === 0 &&
        tc.isBusy() === false &&
        tc.playingAnimation() === '',
      JSON.stringify({
        cur: r.state.getCurrent(0)?.animation?.name,
        fin,
        busy: tc.isBusy(),
      })
    );
    tc.dispose();
  }

  /* I9~I13：overlay 显式 mixIn 的 alpha 淡入（P2-3） */
  {
    const r = realRig();
    const origUpdate = r.state.update;
    const tc = createTouchController(
      { state: r.state, skeleton: r.skeleton } as any,
      realOpts({ trackModel: 'overlay', mixIn: 0.2, mixOut: 0.2 })
    );
    tc.trigger({ animation: 'chat' } as any, 'touch');
    const e0 = r.state.getCurrent(2);
    ok(
      'I9 overlay 显式 mixIn：入场 entry.alpha=0、mixBlend=first、mixDuration=0.2，track0 仍 idle',
      e0?.alpha === 0 &&
        e0?.mixBlend === threejsSpine.MixBlend.first &&
        e0?.mixDuration === 0.2 &&
        r.state.getCurrent(0)?.animation?.name === 'idle',
      JSON.stringify({
        alpha: e0?.alpha,
        blend: e0?.mixBlend,
        mix: e0?.mixDuration,
        t0: r.state.getCurrent(0)?.animation?.name,
      })
    );
    ok(
      'I10 overlay 淡入期间 state.update 已挂钩（与原函数不同）',
      r.state.update !== origUpdate
    );
    stepReal(r.skeleton, r.state, 6); // 0.1s = mixIn / 2
    const eMid = r.state.getCurrent(2);
    ok(
      'I11 overlay t=mixIn/2：alpha≈0.5 且仍处于 first 混合',
      Math.abs((eMid?.alpha ?? -1) - 0.5) < 0.02 &&
        eMid?.mixBlend === threejsSpine.MixBlend.first,
      `alpha=${eMid?.alpha} blend=${eMid?.mixBlend}`
    );
    stepReal(r.skeleton, r.state, 6); // 再加 0.1s ⇒ 达到 mixIn
    const eEnd = r.state.getCurrent(2);
    ok(
      'I12 overlay t>=mixIn：alpha=1、mixBlend 复位 setup、钩子卸载（state.update 恢复）',
      eEnd?.alpha === 1 &&
        eEnd?.mixBlend === threejsSpine.MixBlend.setup &&
        r.state.update === origUpdate,
      `alpha=${eEnd?.alpha} blend=${eEnd?.mixBlend} restored=${
        r.state.update === origUpdate
      }`
    );
    tc.dispose();
  }
  {
    /** 缺省 overlay（未写 mixIn、骨架无 defaultMix）不挂钩子、不改变任何数值 */
    const r = realRig();
    const origUpdate = r.state.update;
    const tc = createTouchController(
      { state: r.state, skeleton: r.skeleton } as any,
      realOpts({ trackModel: 'overlay' })
    );
    tc.trigger({ animation: 'chat' } as any, 'touch');
    const e0 = r.state.getCurrent(2);
    stepReal(r.skeleton, r.state, 6);
    const e1 = r.state.getCurrent(2);
    ok(
      'I13 缺省 overlay：alpha 恒 1、mixBlend setup、mixDuration 0、不装 update 钩子（逐位不变）',
      e0?.alpha === 1 &&
        e1?.alpha === 1 &&
        e0?.mixBlend === threejsSpine.MixBlend.setup &&
        e0?.mixDuration === 0 &&
        r.state.update === origUpdate,
      JSON.stringify({
        a0: e0?.alpha,
        a1: e1?.alpha,
        blend: e0?.mixBlend,
        mix: e0?.mixDuration,
        restored: r.state.update === origUpdate,
      })
    );
    tc.dispose();
  }
}

/* ══════════════════════════════════════════════════════════════════════════
 * J. cursor-follow 相机分支（正交 / 透视，2026-12-27 追加交接项）
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nJ. cursor-follow：正交 / 透视相机目标点');

{
  /**
   * `SpineAnimator.ts` 用 `@src/*` webpack alias；ts-node 裸跑要像 128/114 那样
   * 临时补 `_resolveFilename` 规则再 require。
   */
  const NodeModule: any = require('module');
  const origResolve = NodeModule._resolveFilename;
  NodeModule._resolveFilename = function (
    request: any,
    parent: any,
    isMain: any,
    options: any
  ) {
    if (typeof request === 'string' && request.startsWith('@src/')) {
      request = path.join(ROOT, 'src', request.slice('@src/'.length));
    }
    return origResolve.call(this, request, parent, isMain, options);
  };
  let cursorWorldOnPlane: (
    cam: any,
    ndcX: number,
    ndcY: number,
    planeZ: number
  ) => THREE.Vector3;
  try {
    cursorWorldOnPlane = require(path.join(
      ROOT,
      'src',
      'animator',
      'SpineAnimator'
    )).cursorWorldOnPlane;
  } finally {
    NodeModule._resolveFilename = origResolve;
  }

  {
    const halfW = 850;
    const halfH = 375;
    const planeZ = -1000;
    const ndcX = 0.5;
    const ndcY = -0.25;
    const ortho = new THREE.OrthographicCamera(
      -halfW,
      halfW,
      halfH,
      -halfH,
      1,
      5000
    );
    ortho.position.set(0, 0, 0);
    ortho.updateProjectionMatrix();
    ortho.updateMatrixWorld(true);
    const p = cursorWorldOnPlane(ortho, ndcX, ndcY, planeZ);
    near('J1 正交：x = ndcX × halfW', p.x, ndcX * halfW);
    near('J2 正交：y = ndcY × halfH', p.y, ndcY * halfH);
    near('J3 正交：z = 目标平面 z', p.z, planeZ);
    /** 旧实现（会朝画面中心缩）：验证对照数值确实不同 */
    const old = new THREE.Vector3(ndcX, ndcY, 0).unproject(ortho);
    old.sub(ortho.position).normalize();
    old.multiplyScalar((planeZ - ortho.position.z) / old.z);
    ok(
      'J4 正交旧实现会把目标朝中心缩（新旧差异显著）',
      Math.abs(old.x - p.x) > 50 && Math.abs(old.y - p.y) > 10,
      `old=(${old.x.toFixed(1)},${old.y.toFixed(1)}) new=(${p.x.toFixed(
        1
      )},${p.y.toFixed(1)})`
    );

    const ortho2 = new THREE.OrthographicCamera(
      -halfW,
      halfW,
      halfH,
      -halfH,
      1,
      5000
    );
    ortho2.position.set(120, -45, 0);
    ortho2.updateProjectionMatrix();
    ortho2.updateMatrixWorld(true);
    const p2 = cursorWorldOnPlane(ortho2, ndcX, ndcY, -800);
    near(
      'J5 正交含相机位移：x = camX + ndcX × halfW',
      p2.x,
      120 + ndcX * halfW
    );
    near(
      'J6 正交含相机位移：y = camY + ndcY × halfH',
      p2.y,
      -45 + ndcY * halfH
    );
  }

  {
    const persp = new THREE.PerspectiveCamera(59.255924, 1700 / 750, 1, 5000);
    persp.position.set(-33.96, 12.5, 0);
    persp.updateProjectionMatrix();
    persp.updateMatrixWorld(true);
    const ndcX = 0.42;
    const ndcY = 0.18;
    const meshX = -1314.9694;
    const meshY = -846.7113;
    const meshZ = -1000;
    /** 改动前的原公式（逐句照抄，不含正交分支） */
    const legacy = new THREE.Vector3(ndcX, ndcY, 0).unproject(persp);
    legacy.sub(persp.position).normalize();
    legacy.multiplyScalar((meshZ - persp.position.z) / legacy.z);
    legacy.sub(new THREE.Vector3(meshX, meshY, meshZ));
    const got = cursorWorldOnPlane(persp, ndcX, ndcY, meshZ).sub(
      new THREE.Vector3(meshX, meshY, meshZ)
    );
    ok(
      'J7 透视：与改动前公式结果一致（distance < 1e-9）',
      got.distanceTo(legacy) < 1e-9,
      `got=(${got.x},${got.y},${got.z}) legacy=(${legacy.x},${legacy.y},${legacy.z})`
    );
    ok(
      'J8 透视：结果有限且相对 mesh 平面的 z 分量为 0',
      isFinite(got.x) &&
        isFinite(got.y) &&
        isFinite(got.z) &&
        Math.abs(got.z) < 1e-9
    );
  }
}

/* ══════════════════════════════════════════════════════════════════════════
 * K. P2-3：overlay 显式 mixIn 的 alpha 淡入 / 缺省不变 / 打断清轨无残留
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nK. P2-3 overlay 显式 mixIn：alpha 淡入与清理');

{
  const r = runOverlay({}, { mixIn: 0.4, mixOut: 0.6 });
  const origUpdate = r.rig.originalUpdate;
  const entry = r.added.entry;
  ok(
    'K1 overlay 显式 mixIn：t=0 时 entry.alpha=0、mixBlend=first、mixDuration=0.4、已挂 update 钩子',
    entry.alpha === 0 &&
      entry.mixBlend === threejsSpine.MixBlend.first &&
      entry.mixDuration === 0.4 &&
      r.rig.state.update !== origUpdate,
    JSON.stringify({
      alpha: entry.alpha,
      blend: entry.mixBlend,
      mix: entry.mixDuration,
      hooked: r.rig.state.update !== origUpdate,
    })
  );
  r.rig.state.update(0.2);
  near('K2 t=mixIn/2：alpha=0.5', entry.alpha, 0.5);
  r.rig.state.update(0.2);
  near('K3 t>=mixIn：alpha=1', entry.alpha, 1);
  ok(
    'K4 淡入结束：mixBlend 恢复 setup 且卸载 state.update 钩子',
    entry.mixBlend === threejsSpine.MixBlend.setup &&
      r.rig.state.update === origUpdate,
    JSON.stringify({
      blend: entry.mixBlend,
      restored: r.rig.state.update === origUpdate,
    })
  );
  ok(
    'K5 钩子只包一层且原 state.update 照常被调用',
    r.rig.updates.join(',') === '0.2,0.2',
    r.rig.updates.join(',')
  );
  r.complete();
  near('K6 淡入完成后收尾仍按 mixOut=0.6 混出', r.rig.emptyCalls[0].mix, 0.6);
  r.tc.dispose();
}

{
  const r = runOverlay();
  const origUpdate = r.rig.originalUpdate;
  const entry = r.added.entry;
  ok(
    'K7 缺省 overlay（无配置/骨架）：alpha=1、mixBlend=setup、mixDuration=0、不装钩子',
    entry.alpha === 1 &&
      entry.mixBlend === threejsSpine.MixBlend.setup &&
      entry.mixDuration === 0 &&
      r.rig.state.update === origUpdate,
    JSON.stringify({
      alpha: entry.alpha,
      blend: entry.mixBlend,
      mix: entry.mixDuration,
      hooked: r.rig.state.update !== origUpdate,
    })
  );
  r.rig.state.update(0.2);
  near('K8 缺省 overlay 更新后 alpha 仍为 1', entry.alpha, 1);
  r.tc.dispose();
}

{
  const r = runOverlay({ skeletonDefaultMix: 0.2 }, { mixIn: 0, mixOut: 0.4 });
  const origUpdate = r.rig.originalUpdate;
  const entry = r.added.entry;
  ok(
    'K9 overlay 显式 mixIn=0 覆盖骨架 0.2 ⇒ 硬切（不淡入、不装钩子）',
    entry.alpha === 1 &&
      entry.mixBlend === threejsSpine.MixBlend.setup &&
      entry.mixDuration === 0 &&
      r.rig.state.update === origUpdate,
    JSON.stringify({
      alpha: entry.alpha,
      mix: entry.mixDuration,
      hooked: r.rig.state.update !== origUpdate,
    })
  );
  r.tc.dispose();
}

{
  const r = runOverlay({ skeletonDefaultMix: 0.2 });
  const origUpdate = r.rig.originalUpdate;
  const entry = r.added.entry;
  ok(
    'K10 overlay 仅骨架 defaultMix=0.2（无 config）⇒ 同样启用 alpha 淡入',
    entry.alpha === 0 &&
      entry.mixDuration === 0.2 &&
      entry.mixBlend === threejsSpine.MixBlend.first &&
      r.rig.state.update !== origUpdate
  );
  r.rig.state.update(0.1);
  near('K11 骨架 defaultMix：t=mixIn/2 ⇒ alpha=0.5', entry.alpha, 0.5);
  r.rig.state.update(0.1);
  ok(
    'K12 骨架 defaultMix：t>=mixIn ⇒ alpha=1 / setup / 钩子卸载',
    entry.alpha === 1 &&
      entry.mixBlend === threejsSpine.MixBlend.setup &&
      r.rig.state.update === origUpdate
  );
  r.complete();
  near('K13 骨架 defaultMix 的 mixOut 仍生效', r.rig.emptyCalls[0].mix, 0.2);
  r.tc.dispose();
}

{
  /** 打断（immediate）：旧淡入取消、新 entry 重新起坡；旧 entry 不再被推进 */
  const r = runOverlay(
    {},
    { mixIn: 0.2, mixOut: 0.1, touchFeedbackMode: 'immediate' }
  );
  const origUpdate = r.rig.originalUpdate;
  const first = r.added.entry;
  r.rig.state.update(0.1);
  near('K14 打断前第一个动作 alpha=0.5', first.alpha, 0.5);
  const secondPlayed = r.tc.trigger({ animation: 'touch2' } as any, 'touch');
  const second = r.rig.added[r.rig.added.length - 1].entry;
  ok(
    'K15 overlay 打断（clearTrack 清旧项）⇒ 新 entry 从 alpha=0/first 起坡，旧斜坡已取消',
    secondPlayed === true &&
      r.rig.added.length === 2 &&
      second.alpha === 0 &&
      second.mixBlend === threejsSpine.MixBlend.first &&
      r.rig.tracks[2] === second,
    JSON.stringify({
      played: secondPlayed,
      added: r.rig.added.length,
      alpha: second.alpha,
      blend: second.mixBlend,
    })
  );
  r.rig.state.update(0.1);
  near('K16 新动作 t=mixIn/2 ⇒ alpha=0.5', second.alpha, 0.5);
  near('K17 旧动作 alpha 停在 0.5（未被残留斜坡继续推进）', first.alpha, 0.5);
  r.rig.state.update(0.1);
  ok(
    'K18 新淡入结束：alpha=1 / setup / 钩子卸载',
    second.alpha === 1 &&
      second.mixBlend === threejsSpine.MixBlend.setup &&
      r.rig.state.update === origUpdate,
    JSON.stringify({
      alpha: second.alpha,
      blend: second.mixBlend,
      restored: r.rig.state.update === origUpdate,
    })
  );
  second.listener.complete();
  near('K19 打断后的新动作完成收尾用 mixOut=0.1', r.rig.emptyCalls[0].mix, 0.1);
  r.tc.dispose();
}

{
  /** reset/清轨：取消淡入斜坡并卸载钩子，旧 entry 不再被推进 */
  const r = runOverlay({}, { mixIn: 0.4, mixOut: 0.2 });
  const origUpdate = r.rig.originalUpdate;
  const entry = r.added.entry;
  r.rig.state.update(0.2);
  near('K20 reset 前 alpha=0.5', entry.alpha, 0.5);
  r.tc.reset();
  ok(
    'K21 overlay reset：清 track 2 并卸载淡入钩子',
    r.rig.state.update === origUpdate &&
      r.rig.cleared.indexOf(2) >= 0 &&
      entry.alpha === 0.5,
    JSON.stringify({
      restored: r.rig.state.update === origUpdate,
      cleared: r.rig.cleared,
      alpha: entry.alpha,
    })
  );
  r.rig.state.update(0.2);
  near('K22 reset 后继续更新也不会再推进旧 entry.alpha', entry.alpha, 0.5);
  r.tc.dispose();
}

{
  /** 淡入未完成就 complete：alpha 归 1、卸载钩子，收尾 mixOut 仍生效 */
  const r = runOverlay({}, { mixIn: 1.0, mixOut: 0.3 });
  const origUpdate = r.rig.originalUpdate;
  const entry = r.added.entry;
  r.rig.state.update(0.2);
  near('K23 提前 complete 前 alpha=0.2', entry.alpha, 0.2);
  r.complete();
  ok(
    'K24 淡入中途 complete：alpha 归 1、钩子卸载（收尾不留打折 alpha）',
    entry.alpha === 1 &&
      r.rig.state.update === origUpdate &&
      entry.mixBlend === threejsSpine.MixBlend.replace,
    JSON.stringify({
      alpha: entry.alpha,
      blend: entry.mixBlend,
      restored: r.rig.state.update === origUpdate,
    })
  );
  near(
    'K25 淡入中途 complete 的收尾仍用 mixOut=0.3',
    r.rig.emptyCalls[0].mix,
    0.3
  );
  r.tc.dispose();
}

{
  /** dispose：同样清理淡入斜坡与 update 钩子 */
  const r = runOverlay({}, { mixIn: 0.4 });
  const origUpdate = r.rig.originalUpdate;
  const entry = r.added.entry;
  r.rig.state.update(0.2);
  r.tc.dispose();
  ok(
    'K26 overlay dispose：卸载淡入钩子，旧 entry.alpha 不再变化',
    r.rig.state.update === origUpdate && entry.alpha === 0.5,
    JSON.stringify({
      restored: r.rig.state.update === origUpdate,
      alpha: entry.alpha,
    })
  );
}

console.log(`\n结果：pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
