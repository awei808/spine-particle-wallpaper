/**
 * 回归 148：**游戏状态门控**（touchFeedbackMode='game'）与 replace 多骨架广播（2026-12-27）
 *
 * 目标：
 *   - 新增 `'game'` 触摸反馈模式，对齐游戏《灵魂潮汐》`SoulSpineCell.lua` 的 `curState` 门控：
 *     正在播 touch / greet 时点击 → skip；正在播 standby 时点击 → 立即替换；空闲 → 播放；
 *     自动来源（greet / standby / 纯台词事件）规则不变（忙碌即 reject）；**从不排队**；
 *   - `'game'` 仅支持 `trackModel: 'replace'`：`overlay` / `single` 一次性 warn 并回退 `'legacy'`；
 *   - 缺省（不写 / `'legacy'`）逐位不变；
 *   - `'game'` 下 mix 优先级沿用 144：`config.spine.mixIn/mixOut` > 骨架 `defaultMix` > `0.25`；
 *   - `replace` 多骨架广播：主骨架由控制器 `setAnimation(0, …, false)` + `mixIn`，
 *     `syncWithCharacter` 镜像层（`index.ts` 渲染循环 → `SpineAnimator.mirrorCharacterAnimation`）
 *     同样逐层 track 0 `setAnimation(…, false)` + `mixIn`，完成后回 idle + `mixOut`；
 *     没有该动画的层不动。
 *
 * 本脚本**不依赖 `dist/bundle.js`**，也不需要外部素材文件：
 *   - 控制器段用最小 AnimationState / SkeletonMesh 桩（同 144）；
 *   - 镜像广播段用合成 SkeletonJson 构造真实 `SpineAnimator`（同 147 的合成骨架夹具）。
 *
 * 用法（仓库根目录）：
 *   npx ts-node --transpile-only _regress/148_回归_游戏状态门控.ts
 */
import { installDom } from './100_dom_stub';
installDom();

import * as fs from 'fs';
import * as path from 'path';
import * as THREE from 'three';
import * as threejsSpine from 'threejs-spine-3.8-runtime-es6';
import {
  createTouchController,
  decideAction,
  decidePlay,
  resolveTouchFeedbackMode,
  resolveTrackModel,
} from '../src/touch';
import { TouchFeedbackMode } from '../src/config.type';
import * as Scene from '../src/initScene';

const ROOT = path.resolve(__dirname, '..');

/**
 * `SpineAnimator.ts` 用 `@src/*` webpack alias；ts-node 裸跑需要临时补解析规则
 * （同 128 / 144 / 147）。
 */
const NodeModule: any = require('module');
const origResolve: any = NodeModule._resolveFilename;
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
let SpineAnimator: any;
try {
  SpineAnimator = require(path.join(
    ROOT,
    'src',
    'animator',
    'SpineAnimator'
  )).SpineAnimator;
} finally {
  NodeModule._resolveFilename = origResolve;
}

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
  if (a === b) {
    pass++;
    console.log('  PASS  ' + name);
  } else {
    fail++;
    console.log(`  FAIL  ${name}\n          got = ${a}\n          want= ${b}`);
  }
};
const near = (name: string, got: number, want: number): void => {
  ok(
    name,
    Math.abs(got - want) < 1e-9,
    Math.abs(got - want) < 1e-9 ? '' : `got=${got} want=${want}`
  );
};

/* ══════════════════════════════════════════════════════════════════════════
 * 最小 AnimationState / SkeletonMesh 桩（只实现 touch.ts 用到的部分；同 144）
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
  skeletonDefaultMix?: number;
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

  const state: any = {
    tracks,
    data: stateData,
    getCurrent: (track: number) => tracks[track] ?? null,
    setAnimation: (track: number, name: string, loop: boolean) => {
      const prev = tracks[track] ?? null;
      const entry = makeEntry(track, name, loop, 0);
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
    update: () => undefined,
  };

  let setupCalls = 0;
  const skeleton = {
    setToSetupPose: () => {
      setupCalls++;
    },
  };
  const mesh: any = { state, skeleton };
  return {
    state,
    mesh,
    tracks,
    added,
    setCalls,
    emptyCalls,
    cleared,
    setupCalls: () => setupCalls,
  };
}

const baseOptions = () => ({
  skeletonFile: 'regress148-stub',
  idleAnimationName: 'idle',
  touchAnimations: ['touch1', 'touch2'],
  zones: [{ id: 'full', u0: 0, v0: 0, u1: 1, v1: 1 } as any],
  random: () => 0,
});

type RigOptions = {
  trackModel?: 'overlay' | 'single' | 'replace';
  touchFeedbackMode?: TouchFeedbackMode;
  mixIn?: number;
  mixOut?: number;
  skeletonDefaultMix?: number;
  queueTrack?: number;
};

/** 造 replace 控制器（initial idle 已在 track 0），记录 setAnimation 与交还 */
function makeReplaceRig(opts: RigOptions = {}) {
  const stubOpts: StubOptions = {};
  if (opts.skeletonDefaultMix !== undefined) {
    stubOpts.skeletonDefaultMix = opts.skeletonDefaultMix;
  }
  const rig = makeStub(stubOpts);
  rig.state.setAnimation(0, 'idle', true);
  rig.setCalls.length = 0;
  const finishedMixes: number[] = [];
  const actions: string[] = [];
  let resumedEntry: FakeEntry | null = null;
  const options: any = {
    ...baseOptions(),
    trackModel: 'replace',
  };
  if (opts.touchFeedbackMode !== undefined) {
    options.touchFeedbackMode = opts.touchFeedbackMode;
  }
  if (opts.mixIn !== undefined) {
    options.mixIn = opts.mixIn;
  }
  if (opts.mixOut !== undefined) {
    options.mixOut = opts.mixOut;
  }
  const tc = createTouchController(rig.mesh, {
    ...options,
    onAction: (p: any) => actions.push(`${p.source}:${p.animation}`),
    onActionFinished: (mixSeconds: number) => {
      finishedMixes.push(mixSeconds);
      const back = rig.state.setAnimation(0, 'idle', true);
      back.mixDuration = mixSeconds;
      resumedEntry = back;
    },
  });
  const trigger = (
    name: string,
    source: 'touch' | 'greet' | 'standby' = 'touch'
  ) => tc.trigger({ animation: name } as any, source);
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

/** 捕获 controller 创建期间的 console.warn */
const withWarnCapture = <T>(fn: () => T): { result: T; warnings: string[] } => {
  const warnings: string[] = [];
  const orig = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map((a) => String(a)).join(' '));
  };
  try {
    const result = fn();
    return { result, warnings };
  } finally {
    console.warn = orig;
  }
};

/* ══════════════════════════════════════════════════════════════════════════
 * A. 纯函数：decideAction / decidePlay / resolveTouchFeedbackMode
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nA. 纯函数：game 门控规则与 trackModel 组合');

eq('A1 game：空闲点击 → play', decideAction(null, 'touch', 'game'), 'play');
eq(
  'A2 game：正在播 touch → skip',
  decideAction('touch', 'touch', 'game'),
  'skip'
);
eq(
  'A3 game：正在播 greet → skip',
  decideAction('greet', 'touch', 'game'),
  'skip'
);
eq(
  'A4 game：正在播 standby → play（立即替换）',
  decideAction('standby', 'touch', 'game'),
  'play'
);
eq(
  'A5 game：自动来源忙碌时一律 reject（规则不变）',
  (['touch', 'greet', 'standby'] as const).map((a) =>
    (['greet', 'standby'] as const).map((s) => decideAction(a, s, 'game'))
  ),
  [
    ['reject', 'reject'],
    ['reject', 'reject'],
    ['reject', 'reject'],
  ]
);
eq(
  'A6 game：自动来源空闲时 play',
  [decideAction(null, 'greet', 'game'), decideAction(null, 'standby', 'game')],
  ['play', 'play']
);
eq(
  'A7 legacy 与 game 的唯一差别：播 greet 时 legacy=play / game=skip',
  [
    decideAction('greet', 'touch', 'legacy'),
    decideAction('greet', 'touch', 'game'),
    decideAction('touch', 'touch', 'legacy'),
    decideAction('touch', 'touch', 'game'),
    decideAction('standby', 'touch', 'legacy'),
    decideAction('standby', 'touch', 'game'),
  ],
  ['play', 'skip', 'skip', 'skip', 'play', 'play']
);
eq(
  'A8 game + 触摸候选的 interrupt 无效（用户设置优先）',
  decidePlay(
    { source: 'touch', priority: 0 },
    { source: 'touch', priority: 100, interrupt: true },
    'game'
  ),
  'skip'
);
eq(
  'A9 game + 自动事件的 interrupt 规则不变（严格高优先级才抢占）',
  [
    decidePlay(
      { source: 'standby', priority: 1 },
      { source: 'greet', priority: 5, interrupt: true },
      'game'
    ),
    decidePlay(
      { source: 'standby', priority: 5 },
      { source: 'greet', priority: 5, interrupt: true },
      'game'
    ),
  ],
  ['play', 'reject']
);

{
  const nonGame: TouchFeedbackMode[] = ['legacy', 'immediate', 'queue', 'none'];
  const models: Array<'overlay' | 'single' | 'replace'> = [
    'overlay',
    'single',
    'replace',
  ];
  const combos: boolean[] = [];
  models.forEach((m) =>
    nonGame.forEach((mode) => {
      const r = resolveTouchFeedbackMode(mode, m);
      combos.push(r.mode === mode && r.gameDowngraded === false);
    })
  );
  ok(
    'A10 resolveTouchFeedbackMode：非 game 四档 × 三种 trackModel 均原样透传、不降级',
    combos.every(Boolean),
    JSON.stringify(combos)
  );
  eq(
    'A11 resolveTouchFeedbackMode：未写 ⇒ legacy',
    resolveTouchFeedbackMode(undefined, 'replace'),
    { mode: 'legacy', gameDowngraded: false }
  );
  eq(
    'A12 resolveTouchFeedbackMode：replace + game ⇒ game（目标组合）',
    resolveTouchFeedbackMode('game', 'replace'),
    { mode: 'game', gameDowngraded: false }
  );
  eq(
    'A13 resolveTouchFeedbackMode：overlay + game ⇒ legacy + 标记降级',
    resolveTouchFeedbackMode('game', 'overlay'),
    { mode: 'legacy', gameDowngraded: true }
  );
  eq(
    'A14 resolveTouchFeedbackMode：single + game ⇒ legacy + 标记降级',
    resolveTouchFeedbackMode('game', 'single'),
    { mode: 'legacy', gameDowngraded: true }
  );
  eq(
    'A15 idleSequence 强制 single 后 + game ⇒ 同样降级 legacy',
    (() => {
      const tm = resolveTrackModel('replace', true);
      return {
        model: tm.model,
        ...resolveTouchFeedbackMode('game', tm.model),
      };
    })(),
    { model: 'single', mode: 'legacy', gameDowngraded: true }
  );
}

/* ══════════════════════════════════════════════════════════════════════════
 * B. replace + game 控制器：四种忙碌状态处置 / 从不排队 / 自动来源不变
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nB. replace + game：门控、从不排队、自动来源不变');

{
  const r = makeReplaceRig({
    touchFeedbackMode: 'game',
    mixIn: 0.3,
    mixOut: 0.4,
  });
  const played = r.trigger('touch1');
  ok(
    'B1 空闲点击 ⇒ setAnimation(0, touch1, false) + mixIn=0.3',
    played === true &&
      r.lastSet().track === 0 &&
      r.lastSet().name === 'touch1' &&
      r.lastSet().loop === false &&
      r.lastSet().entry.mixDuration === 0.3 &&
      r.tc.snapshot().firedCount === 1,
    JSON.stringify({
      played,
      calls: r.rig.setCalls.length,
      last: {
        track: r.lastSet()?.track,
        name: r.lastSet()?.name,
        loop: r.lastSet()?.loop,
        mix: r.lastSet()?.entry?.mixDuration,
      },
      fired: r.tc.snapshot().firedCount,
    })
  );
  const skipped = r.trigger('touch2');
  ok(
    'B2 正在播 touch 时点击 ⇒ skip（计 skippedCount、不替换）',
    skipped === false &&
      r.rig.setCalls.length === 1 &&
      r.tc.snapshot().skippedCount === 1 &&
      r.tc.snapshot().firedCount === 1 &&
      r.tc.playingAnimation() === 'touch1',
    JSON.stringify(r.tc.snapshot())
  );
  r.completeLast();
  near('B2b 完成后交还 mixOut=0.4', r.finishedMixes[0], 0.4);
  r.tc.dispose();
}

{
  const r = makeReplaceRig({
    touchFeedbackMode: 'game',
    mixIn: 0.3,
    mixOut: 0.4,
  });
  const greetPlayed = r.trigger('greet', 'greet');
  const greetEntry = r.lastSet().entry;
  const skipped = r.trigger('touch2');
  ok(
    'B3 正在播 greet 时点击 ⇒ skip（与游戏 GreetingsBehavior 一致；不替换）',
    greetPlayed === true &&
      skipped === false &&
      r.rig.setCalls.length === 1 &&
      r.lastSet().entry === greetEntry &&
      r.tc.snapshot().skippedCount === 1 &&
      r.tc.snapshot().greetCount === 1 &&
      r.tc.playingAnimation() === 'greet',
    JSON.stringify({
      greetPlayed,
      skipped,
      calls: r.rig.setCalls.length,
      snap: r.tc.snapshot(),
    })
  );
  r.completeLast();
  near('B3b greet 完成后正常交还 mixOut=0.4', r.finishedMixes[0], 0.4);
  r.tc.dispose();
}

{
  const r = makeReplaceRig({
    touchFeedbackMode: 'game',
    mixIn: 0.3,
    mixOut: 0.4,
  });
  const chatPlayed = r.trigger('chat', 'standby');
  const chatEntry = r.lastSet().entry;
  const played = r.trigger('touch2');
  const entry = r.lastSet().entry;
  ok(
    'B4 正在播 standby（chat）时点击 ⇒ 立即替换（setAnimation + mixIn + mixingFrom）',
    chatPlayed === true &&
      played === true &&
      r.rig.setCalls.length === 2 &&
      r.lastSet().name === 'touch2' &&
      r.lastSet().entry.mixDuration === 0.3 &&
      r.lastSet().entry.mixingFrom === chatEntry &&
      r.rig.tracks[0] === entry &&
      r.actions.join(',') === 'standby:chat,touch:touch2' &&
      r.tc.snapshot().standbyCount === 1 &&
      r.tc.snapshot().firedCount === 1,
    JSON.stringify({
      chatPlayed,
      played,
      calls: r.rig.setCalls.map((c) => c.name),
      actions: r.actions,
      snap: r.tc.snapshot(),
    })
  );
  chatEntry.listener.complete();
  ok(
    'B5 被替换旧 entry 的迟到 complete 不误触发交还',
    r.finishedMixes.length === 0 && r.tc.playingAnimation() === 'touch2'
  );
  r.completeLast();
  near(
    'B6 新动作完成后交还 mixOut=0.4、resumeIdle 得到同值',
    r.finishedMixes[0],
    0.4
  );
  near(
    'B6b 交还 idle TrackEntry.mixDuration=0.4',
    r.getResumedEntry()?.mixDuration ?? Number.NaN,
    0.4
  );
  r.tc.dispose();
}

{
  const r = makeReplaceRig({
    touchFeedbackMode: 'game',
    mixIn: 0.3,
    mixOut: 0.4,
  });
  r.trigger('touch1');
  r.trigger('touch2'); // skip
  r.tc.trigger({ animation: 'chat' } as any, 'standby'); // busy → reject
  r.tc.trigger({ animation: 'greet' } as any, 'greet'); // busy → reject
  ok(
    'B7 game 从不排队：busy 点击/自动来源都不进 pendingQueue',
    r.tc.snapshot().queuedCount === 0 &&
      r.rig.added.length === 0 &&
      r.rig.setCalls.length === 1,
    JSON.stringify({
      queued: r.tc.snapshot().queuedCount,
      added: r.rig.added.length,
      calls: r.rig.setCalls.length,
    })
  );
  r.completeLast();
  near('B7b 完成后无待播项、直接交还', r.finishedMixes[0], 0.4);
  r.tc.dispose();
}

{
  const r = makeReplaceRig({
    touchFeedbackMode: 'game',
    mixIn: 0.3,
    mixOut: 0.4,
  });
  const greetPlayed = r.trigger('greet', 'greet');
  const autoWhileGreet = r.tc.trigger({ animation: 'chat' } as any, 'standby');
  const autoGreetWhileGreet = r.tc.trigger(
    { animation: 'greet' } as any,
    'greet'
  );
  ok(
    'B8 game：自动来源在忙碌时一律 reject（返回 false、不替换、不计 fired）',
    greetPlayed === true &&
      autoWhileGreet === false &&
      autoGreetWhileGreet === false &&
      r.rig.setCalls.length === 1 &&
      r.tc.snapshot().greetCount === 1 &&
      r.tc.snapshot().standbyCount === 0 &&
      r.tc.snapshot().skippedCount === 0,
    JSON.stringify(r.tc.snapshot())
  );
  const textOnly = r.tc.trigger(
    { id: 'custom:text', text: 'hi' } as any,
    'standby'
  );
  ok(
    'B9 game：纯台词事件忙碌时仍按旧规则让位（计 skipped）',
    textOnly === false && r.tc.snapshot().skippedCount === 1
  );
  r.completeLast();
  r.tc.dispose();
}

{
  const r = makeReplaceRig({ touchFeedbackMode: 'game' });
  const played = r.tc.trigger(
    { id: 'custom:text', text: 'hi' } as any,
    'standby'
  );
  ok(
    'B10 game：空闲时纯台词事件照常播放（不进动作轨道）',
    played === true &&
      r.rig.setCalls.length === 0 &&
      r.tc.snapshot().busy === true
  );
  r.tc.reset();
  r.tc.dispose();
}

/* ── 缺省 legacy 逐位不变 ─────────────────────────────────────────────── */
console.log('\nB11 缺省（未写）与 legacy 逐位相同');
{
  const runLegacy = (mode?: TouchFeedbackMode) => {
    const r = makeReplaceRig(
      mode
        ? { touchFeedbackMode: mode, mixIn: 0.3, mixOut: 0.4 }
        : { mixIn: 0.3, mixOut: 0.4 }
    );
    const steps: any[] = [];
    const snapStep = (label: string) => {
      steps.push({
        label,
        calls: r.rig.setCalls.map((c) => ({
          track: c.track,
          name: c.name,
          loop: c.loop,
          mix: c.entry.mixDuration,
        })),
        playing: r.tc.playingAnimation(),
        source: r.tc.snapshot().source,
        fired: r.tc.snapshot().firedCount,
        greet: r.tc.snapshot().greetCount,
        standby: r.tc.snapshot().standbyCount,
        skipped: r.tc.snapshot().skippedCount,
        finished: r.finishedMixes.slice(),
      });
    };
    r.trigger('touch1');
    snapStep('touch1');
    r.trigger('touch2');
    snapStep('touch-while-touch');
    r.tc.trigger({ animation: 'chat' } as any, 'standby');
    snapStep('auto-while-touch');
    r.completeLast();
    snapStep('touch1-complete');
    r.trigger('greet', 'greet');
    snapStep('greet');
    r.trigger('touch2');
    snapStep('touch-while-greet');
    r.completeLast();
    snapStep('touch2-complete');
    r.tc.dispose();
    return steps;
  };
  const omitted = runLegacy(undefined);
  const legacy = runLegacy('legacy');
  eq('B11 缺省（未写）与显式 legacy 的完整步骤逐位相同', omitted, legacy);
  const greetStep = omitted.find((s) => s.label === 'touch-while-greet');
  ok(
    'B12 legacy 在播 greet 时点击会替换（game 下是 skip）',
    greetStep.calls.length === 4 &&
      greetStep.calls[3].name === 'touch2' &&
      greetStep.calls[3].mix === 0.3 &&
      greetStep.skipped === 1,
    JSON.stringify(greetStep)
  );
  const touchStep = omitted.find((s) => s.label === 'touch-while-touch');
  ok(
    'B13 legacy 在播 touch 时点击被忽略（与 game 相同）',
    touchStep.skipped === 1 && touchStep.calls.length === 1
  );
}

/* ══════════════════════════════════════════════════════════════════════════
 * C. 与三种 trackModel 的组合：overlay / single + game 一次性 warn 回退 legacy
 * ══════════════════════════════════════════════════════════════════════════ */
console.log(
  '\nC. 组合：replace+game 目标；overlay/single+game warn 并回退 legacy'
);

{
  const { result, warnings } = withWarnCapture(() => {
    const rig = makeStub();
    rig.state.setAnimation(0, 'idle', true);
    const tc = createTouchController(rig.mesh, {
      ...baseOptions(),
      trackModel: 'overlay',
      touchFeedbackMode: 'game',
    });
    const greetPlayed = tc.trigger({ animation: 'greet' } as any, 'greet');
    const touchPlayed = tc.trigger({ animation: 'touch2' } as any, 'touch');
    const snap = tc.snapshot();
    const added = rig.added.map((a) => ({
      track: a.track,
      name: a.name,
      loop: a.loop,
    }));
    tc.dispose();
    return { greetPlayed, touchPlayed, snap, added };
  });
  ok(
    'C1 overlay + game：一次性 warn 并回退 legacy（演问候中点击仍替换）',
    warnings.length === 1 &&
      /game/.test(warnings[0]) &&
      /replace/.test(warnings[0]) &&
      result.greetPlayed === true &&
      result.touchPlayed === true &&
      result.added.map((a) => a.name).join(',') === 'greet,touch2' &&
      result.added.every((a) => a.track === 2) &&
      result.snap.skippedCount === 0,
    JSON.stringify({ warnings, result })
  );
}

{
  const { result, warnings } = withWarnCapture(() => {
    const rig = makeStub();
    rig.state.setAnimation(0, 'idle', true);
    const tc = createTouchController(rig.mesh, {
      ...baseOptions(),
      trackModel: 'single',
      queueTrack: 0,
      touchFeedbackMode: 'game',
    });
    const greetPlayed = tc.trigger({ animation: 'greet' } as any, 'greet');
    const touchPlayed = tc.trigger({ animation: 'touch2' } as any, 'touch');
    const snap = tc.snapshot();
    const added = rig.added.map((a) => ({
      track: a.track,
      name: a.name,
      loop: a.loop,
    }));
    tc.dispose();
    return { greetPlayed, touchPlayed, snap, added };
  });
  ok(
    'C2 single + game：一次性 warn 并回退 legacy（走 addAnimation 排队，不是 game）',
    warnings.length === 1 &&
      /game/.test(warnings[0]) &&
      /replace/.test(warnings[0]) &&
      result.greetPlayed === true &&
      result.touchPlayed === true &&
      result.added.map((a) => a.name).join(',') === 'greet,touch2' &&
      result.added.every((a) => a.track === 0) &&
      result.snap.skippedCount === 0,
    JSON.stringify({ warnings, result })
  );
}

{
  const { result, warnings } = withWarnCapture(() => {
    const r = makeReplaceRig({ touchFeedbackMode: 'game' });
    const snap = r.tc.snapshot();
    r.tc.dispose();
    return snap;
  });
  ok(
    'C3 replace + game：不触发回退告警',
    warnings.length === 0 && result.skippedCount === 0,
    JSON.stringify(warnings)
  );
}

/* ══════════════════════════════════════════════════════════════════════════
 * D. game 模式下 mix 优先级（沿用 144）：config > defaultMix > 0.25
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nD. game 下的 mix 优先级：config > defaultMix > 0.25');

{
  const r = makeReplaceRig({ touchFeedbackMode: 'game' });
  r.trigger('touch1');
  near(
    'D1 无 config / 无 defaultMix ⇒ mixIn=0.25',
    r.lastSet().entry.mixDuration,
    0.25
  );
  r.completeLast();
  near('D2 无 config / 无 defaultMix ⇒ mixOut=0.25', r.finishedMixes[0], 0.25);
  near(
    'D2b 交还 idle entry.mixDuration=0.25',
    r.getResumedEntry()?.mixDuration ?? Number.NaN,
    0.25
  );
  r.tc.dispose();
}

{
  const r = makeReplaceRig({
    touchFeedbackMode: 'game',
    skeletonDefaultMix: 0.2,
  });
  r.trigger('touch1');
  near(
    'D3 骨架 defaultMix=0.2（无 config）⇒ mixIn=0.2',
    r.lastSet().entry.mixDuration,
    0.2
  );
  r.completeLast();
  near('D4 骨架 defaultMix=0.2 ⇒ mixOut=0.2', r.finishedMixes[0], 0.2);
  r.tc.dispose();
}

{
  const r = makeReplaceRig({
    touchFeedbackMode: 'game',
    skeletonDefaultMix: 0.2,
    mixIn: 0.4,
    mixOut: 0.5,
  });
  r.trigger('touch1');
  near(
    'D5 config 0.4 + 骨架 0.2 ⇒ config 胜出（mixIn=0.4）',
    r.lastSet().entry.mixDuration,
    0.4
  );
  r.completeLast();
  near(
    'D6 config 0.5 + 骨架 0.2 ⇒ config 胜出（mixOut=0.5）',
    r.finishedMixes[0],
    0.5
  );
  const r2 = makeReplaceRig({
    touchFeedbackMode: 'game',
    skeletonDefaultMix: 0.2,
    mixIn: 0.4,
    mixOut: 0.5,
  });
  r2.trigger('chat', 'standby');
  r2.trigger('touch1');
  near(
    'D7 game 替换（standby → touch）的新 entry 同样用 mixIn=0.4',
    r2.lastSet().entry.mixDuration,
    0.4
  );
  r2.completeLast();
  near('D8 game 替换完成后交还 mixOut=0.5', r2.finishedMixes[0], 0.5);
  r2.tc.dispose();
  r.tc.dispose();
}

/* ══════════════════════════════════════════════════════════════════════════
 * E. replace 多骨架广播：主骨架 + syncWithCharacter 镜像层
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nE. replace 多骨架广播（主骨架 + 镜像层；无该动画的层不动）');

{
  const SKEL_BASE = {
    skeleton: { spine: '3.8.99', width: 100, height: 100 },
    bones: [{ name: 'root' }],
    slots: [],
    skins: [],
  };
  type Layer = {
    animator: any;
    state: any;
    calls: Array<{ track: number; name: string; loop: boolean }>;
  };
  const makeLayer = (anims: string[], spineConfig: any): Layer => {
    const animMap: Record<string, Record<string, never>> = {};
    anims.forEach((n) => {
      animMap[n] = {};
    });
    const json = {
      ...SKEL_BASE,
      animations: animMap,
    };
    const manager = {
      get: (name: string) => (String(name).endsWith('.json') ? json : {}),
    };
    const cfg = {
      type: 'spine',
      jsonFileName: 'layer.json',
      atlasFileName: 'layer.atlas',
      animationName: 'idle',
      scale: 1,
      position: { x: 0, y: 0, z: -1000 },
    };
    const animator = new SpineAnimator(cfg, manager, spineConfig);
    const state = animator.getSkeletonMesh().state;
    const calls: Array<{ track: number; name: string; loop: boolean }> = [];
    const orig = state.setAnimation.bind(state);
    state.setAnimation = (track: number, name: string, loop: boolean) => {
      const e = orig(track, name, loop);
      calls.push({ track, name, loop });
      return e;
    };
    /**
     * 让常驻 idle 先被推进一帧（`nextTrackLast != -1`）—— Spine 3.8
     * `setAnimationWith` 会把"从未 apply 过的当前项"直接丢弃而不建立 `mixingFrom`
     * （真实渲染循环里点击动作发生前 idle 早已 apply 过若干帧）。
     */
    const skel = animator.getSkeletonMesh().skeleton;
    state.update(1 / 60);
    state.apply(skel);
    return { animator, state, calls };
  };

  const makeScene = () => {
    const scene = new THREE.Scene();
    (Scene as any).scene = scene;
    return scene;
  };
  const spineConfig = { mixIn: 0.2, mixOut: 0.3 };

  /* E1~E5：主骨架 replace 触发 touch1 → 所有含该动画的层收到 track0 setAnimation(false)+mixIn；
     无该动画的层不动；完成后全部回 idle+mixOut */
  makeScene();
  const layerAll = makeLayer(
    ['idle', 'greet', 'chat', 'touch1', 'touch2'],
    spineConfig
  );
  const layerTouchOnly = makeLayer(['idle', 'touch1'], spineConfig);
  const layerIdleOnly = makeLayer(['idle'], spineConfig);
  const layers = [layerAll, layerTouchOnly, layerIdleOnly];
  const mirrorAll = (current: string | null) => {
    layers.forEach((l) => l.animator.mirrorCharacterAnimation(current));
  };
  const r = makeReplaceRig({
    touchFeedbackMode: 'game',
    mixIn: 0.2,
    mixOut: 0.3,
  });
  r.trigger('touch1');
  ok(
    'E1 主骨架 replace：track0=touch1（loop=false）+ mixIn=0.2，playingAnimation=touch1',
    r.rig.setCalls.length === 1 &&
      r.lastSet().track === 0 &&
      r.lastSet().name === 'touch1' &&
      r.lastSet().loop === false &&
      r.lastSet().entry.mixDuration === 0.2 &&
      r.tc.playingAnimation() === 'touch1'
  );
  mirrorAll(r.tc.playingAnimation() || null);
  ok(
    'E2 含该动画的两层都收到 setAnimation(0, touch1, false) 且 mixDuration=0.2',
    [layerAll, layerTouchOnly].every((l) => {
      const cur = l.state.getCurrent(0);
      return (
        l.calls.length === 1 &&
        l.calls[0].track === 0 &&
        l.calls[0].name === 'touch1' &&
        l.calls[0].loop === false &&
        cur?.animation?.name === 'touch1' &&
        cur?.mixDuration === 0.2 &&
        cur?.mixingFrom?.animation?.name === 'idle'
      );
    }),
    JSON.stringify({
      all: layerAll.calls,
      touchOnly: layerTouchOnly.calls,
      allMix: layerAll.state.getCurrent(0)?.mixDuration,
      touchMix: layerTouchOnly.state.getCurrent(0)?.mixDuration,
      allFrom: layerAll.state.getCurrent(0)?.mixingFrom?.animation?.name,
      touchFrom:
        layerTouchOnly.state.getCurrent(0)?.mixingFrom?.animation?.name,
      allCur: layerAll.state.getCurrent(0)?.animation?.name,
      touchCur: layerTouchOnly.state.getCurrent(0)?.animation?.name,
      allLoop: layerAll.state.getCurrent(0)?.loop,
    })
  );
  ok(
    'E3 没有该动画的层不动（仍 idle，未收到任何 setAnimation）',
    layerIdleOnly.calls.length === 0 &&
      layerIdleOnly.state.getCurrent(0)?.animation?.name === 'idle'
  );
  const callsBeforeRepeat = layers.map((l) => l.calls.length);
  mirrorAll(r.tc.playingAnimation() || null);
  eq(
    'E4 同一动作名每帧重复镜像幂等（不重复 setAnimation）',
    layers.map((l) => l.calls.length),
    callsBeforeRepeat
  );
  r.completeLast();
  ok(
    'E5 主骨架完成后 playingAnimation 为空，交还回调 mixOut=0.3',
    r.tc.playingAnimation() === '' && r.finishedMixes[0] === 0.3
  );
  mirrorAll(r.tc.playingAnimation() || null);
  ok(
    'E6 完成后所有曾镜像的层都回 idle + mixOut=0.3（loop=true）',
    [layerAll, layerTouchOnly].every((l) => {
      const cur = l.state.getCurrent(0);
      const last = l.calls[l.calls.length - 1];
      return (
        last.track === 0 &&
        last.name === 'idle' &&
        last.loop === true &&
        cur?.animation?.name === 'idle' &&
        cur?.loop === true &&
        cur?.mixDuration === 0.3
      );
    }) && layerIdleOnly.calls.length === 0,
    JSON.stringify({
      all: layerAll.calls,
      touchOnly: layerTouchOnly.calls,
      idleOnly: layerIdleOnly.calls,
    })
  );
  layers.forEach((l) => l.animator.dispose());
  r.tc.dispose();

  /* E7~E9：game 下 standby(chat) 被 touch 替换 —— 含 chat 的层收到 chat，
     缺 chat 的层不动；替换后所有含新动画的层收到 touch1 + mixIn；完成全部回 idle */
  makeScene();
  const lAll = makeLayer(
    ['idle', 'greet', 'chat', 'touch1', 'touch2'],
    spineConfig
  );
  const lTouch = makeLayer(['idle', 'touch1'], spineConfig);
  const lNone = makeLayer(['idle'], spineConfig);
  const all2 = [lAll, lTouch, lNone];
  const mirror2 = (current: string | null) => {
    all2.forEach((l) => l.animator.mirrorCharacterAnimation(current));
  };
  const r2 = makeReplaceRig({
    touchFeedbackMode: 'game',
    mixIn: 0.2,
    mixOut: 0.3,
  });
  r2.trigger('chat', 'standby');
  mirror2(r2.tc.playingAnimation() || null);
  ok(
    'E7 播 chat 时：只有含 chat 的层收到 setAnimation(0, chat, false)+mixIn；缺 chat 的层不动',
    lAll.calls.length === 1 &&
      lAll.calls[0].name === 'chat' &&
      lAll.calls[0].loop === false &&
      lAll.state.getCurrent(0)?.mixDuration === 0.2 &&
      lTouch.calls.length === 0 &&
      lTouch.state.getCurrent(0)?.animation?.name === 'idle' &&
      lNone.calls.length === 0,
    JSON.stringify({ all: lAll.calls, touch: lTouch.calls })
  );
  // 让 chat 先被推进一帧（真实渲染循环里替换前它已 apply 过），这样替换时才会建立 mixingFrom=chat
  lAll.state.update(1 / 60);
  lAll.state.apply(lAll.animator.getSkeletonMesh().skeleton);
  const replaced = r2.trigger('touch1');
  mirror2(r2.tc.playingAnimation() || null);
  ok(
    'E8 game 下 standby → touch 立即替换，所有含 touch1 的层都改为 touch1+mixIn',
    replaced === true &&
      r2.rig.setCalls.length === 2 &&
      lAll.calls[lAll.calls.length - 1].name === 'touch1' &&
      lAll.state.getCurrent(0)?.mixDuration === 0.2 &&
      lAll.state.getCurrent(0)?.mixingFrom?.animation?.name === 'chat' &&
      lTouch.calls[lTouch.calls.length - 1].name === 'touch1' &&
      lTouch.calls[lTouch.calls.length - 1].loop === false &&
      lTouch.state.getCurrent(0)?.mixDuration === 0.2 &&
      lNone.calls.length === 0,
    JSON.stringify({
      all: lAll.calls,
      touch: lTouch.calls,
      none: lNone.calls,
      main: r2.rig.setCalls.map((c) => c.name),
      allFrom: lAll.state.getCurrent(0)?.mixingFrom?.animation?.name,
      allCur: lAll.state.getCurrent(0)?.animation?.name,
      allMix: lAll.state.getCurrent(0)?.mixDuration,
      touchCur: lTouch.state.getCurrent(0)?.animation?.name,
      touchMix: lTouch.state.getCurrent(0)?.mixDuration,
    })
  );
  r2.completeLast();
  mirror2(r2.tc.playingAnimation() || null);
  ok(
    'E9 完成后曾镜像的层全部回 idle+mixOut=0.3，无该动画的层仍从未被驱动',
    [lAll, lTouch].every((l) => {
      const cur = l.state.getCurrent(0);
      return (
        cur?.animation?.name === 'idle' &&
        cur?.loop === true &&
        cur?.mixDuration === 0.3
      );
    }) &&
      lNone.calls.length === 0 &&
      lNone.state.getCurrent(0)?.animation?.name === 'idle',
    JSON.stringify({
      all: lAll.calls,
      touch: lTouch.calls,
      none: lNone.calls,
    })
  );
  all2.forEach((l) => l.animator.dispose());
  r2.tc.dispose();
}

/* ══════════════════════════════════════════════════════════════════════════
 * F. 源码接线（静态）
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nF. 源码接线（静态）');
{
  const SRC = (f: string): string =>
    fs.readFileSync(path.join(ROOT, 'src', f), 'utf8');
  const touchSrc = SRC('touch.ts');
  const indexSrc = SRC('index.ts').replace(/\s+/g, ' ');
  const animSrc = SRC('animator/SpineAnimator.ts');
  const cfgSrc = SRC('config.type.ts');
  const storeSrc = SRC('settingsStore.ts');
  const panelSrc = SRC('settingsPanel.ts');
  const archiveSrc = SRC('archive.ts');

  ok(
    'F1 config.type：TouchFeedbackMode 含 game',
    /export type TouchFeedbackMode =[\s\S]*?'game'/.test(cfgSrc)
  );
  ok(
    'F2 touch.ts：decideAction 有 game 分支（standby→play 其余 skip）',
    /if \(mode === 'game'\) \{[\s\S]*?return activeSource === 'standby' \? 'play' : 'skip';/.test(
      touchSrc
    )
  );
  ok(
    'F3 touch.ts：resolveTouchFeedbackMode 仅 replace 放行 game，其余降级 legacy',
    /export const resolveTouchFeedbackMode = \(/.test(touchSrc) &&
      /mode === 'game' && trackModel !== 'replace'/.test(touchSrc) &&
      /return \{ mode: 'legacy', gameDowngraded: true \};/.test(touchSrc)
  );
  ok(
    'F4 touch.ts：createTouchController 使用 resolveTouchFeedbackMode 并 warn 回退',
    /resolveTouchFeedbackMode\(\s*options\.touchFeedbackMode,\s*playbackModel\s*\)/.test(
      touchSrc
    ) &&
      /gameDowngraded/.test(touchSrc) &&
      /console\.warn\([\s\S]*?touchFeedbackMode="game"[\s\S]*?replace/.test(
        touchSrc
      )
  );
  ok(
    'F5 index：把 subtitle.touchFeedbackMode 原样传给控制器（含 game 透传）',
    /touchFeedbackMode: subtitleCfg\?\.touchFeedbackMode/.test(indexSrc)
  );
  ok(
    'F6 settingsStore：readView 白名单接受 game（否则面板会把 game 显示成 legacy）',
    /cfg\.subtitle\?\.touchFeedbackMode === 'game'/.test(storeSrc)
  );
  ok(
    'F7 settingsPanel：分段含 game 选项、写回白名单接受 game',
    /\['game', '游戏状态机'\]/.test(panelSrc) &&
      /v === 'none' \|\|\s*v === 'game'/.test(panelSrc.replace(/\s+/g, ' '))
  );
  ok(
    'F8 archive：触摸反馈文案认识 game',
    /touchFeedbackMode === 'game'/.test(archiveSrc)
  );
  ok(
    'F9 index：syncWithCharacter 层登记进 syncedSpineAnimators',
    /else if \(meshConfig\.syncWithCharacter\) \{ syncedSpineAnimators\.push\(spineAnimator\); \}/.test(
      indexSrc
    )
  );
  ok(
    'F10 index：渲染循环把 playingAnimation() 镜像到全部 syncWithCharacter 层（在 update 之前）',
    /const currentAction = touchController \? touchController\.playingAnimation\(\) : '';/.test(
      indexSrc
    ) &&
      /for \(const a of syncedSpineAnimators\) \{ a\.mirrorCharacterAnimation\(currentAction \|\| null\); \}/.test(
        indexSrc
      ) &&
      indexSrc.indexOf('mirrorCharacterAnimation(currentAction') <
        indexSrc.indexOf('meshUpdateCallbacks.forEach')
  );
  ok(
    'F11 SpineAnimator.mirrorCharacterAnimation：缺动画不动、track0 setAnimation(false)+mixIn、回 idle+mixOut',
    /if \(!data\.findAnimation\(name\)\) \{\s*return false;\s*\}/.test(
      animSrc
    ) &&
      /state\.setAnimation\(0, name, false\)/.test(animSrc) &&
      /entry\.mixDuration = this\.mixInDuration/.test(animSrc) &&
      /state\.setAnimation\(0, this\.idleAnimationName, true\)/.test(animSrc) &&
      /entry\.mixDuration = this\.mixOutDuration/.test(animSrc)
  );
}

console.log(
  '\n' + (fail === 0 ? '✅' : '❌') + ' ' + pass + ' PASS / ' + fail + ' FAIL'
);
process.exit(fail === 0 ? 0 : 1);
