/**
 * 回归 112：**排队动作回调时机（P1-4）+ 自动通道交接保护（P1-5）+ 池 enabled 判据（P1-6）**
 * （2026-12-17）
 *
 * ## 为什么单开一条
 *
 * 三条都是**静默失效**形态，既有回归各漏了一格：
 *   - **P1-4**：排队模式（`queueTrack !== null`）下 `onAction` 曾在 `addAnimation`
 *     之后**同步**触发，而动作其实要等当前常驻动作播完才开播（最长 greet 约 11s）
 *     ⇒ 字幕/语音/配额提前落地，动作却还没登场；开播前被覆盖的排队项也照样回调。
 *   - **P1-5**：交接保护原先只判 `source === 'touch'`；greet/standby 的 `complete`
 *     之后 `activeEntry` 已空、轨道上还挂着刚播完的动作，窗口内新排上的自动动作
 *     会被 `idleSequence.resume()` 的 `setAnimation` 的 `disposeNext` 丢掉
 *     ⇒ 字幕播了/计数涨了，动画一帧没播。另外序列自身 gap 定时器推进也会
 *     `disposeNext` 丢掉刚排上的动作（本脚本 B5~B9 一起钉住）。
 *   - **P1-6**：`index.ts` 的 `poolOfKind` 漏判 `enabled !== false`，而档案与漏斗
 *     都判了 ⇒ `hasChat`/`poolSize` / "全 weight:0"告警把用户关掉的条目算进去。
 *
 * ## 这条脚本钉什么
 *
 *   A1/A2 排队模式：`onAction` 与 `greetCount` 延后到动作**真正成为当前项**才发生；
 *         传 `manual=true` 时载荷在开播时刻仍带 manual（记账消费见 105 G 段）
 *   A3~A6 排队动作在开播前被序列覆盖（dispose）⇒ 永不回调、不计数、不假忙
 *   A7    无排队前驱的立即路径（叠加模式）仍**同步**回调（保持旧可观测性）
 *   B1~B4 自动通道（greet/standby）在动作 complete 后的交接窗口内被拒（返回 false、
 *         不回调/不计数），且窗口结束后序列正常恢复
 *   B5~B9 序列 gap 推进定时器遇到队尾新动作时让位：动作不被丢弃、真的开播、
 *         开播时回调一次
 *   C      `poolOfKind` 排除 `enabled:false`（与档案/漏斗同口径）
 *
 * ## 用法
 *
 *   cd <仓库根目录>
 *   npx ts-node --transpile-only _regress/112_回归_排队动作回调与交接保护.ts [骨架路径]
 * 默认骨架 = 仓库内 tracked 的 S9 示例工程（不需外部素材）。
 */
import './polyfill';

import * as fs from 'fs';

import { SkeletonBinary } from 'threejs-spine-3.8-runtime-es6/core/src/SkeletonBinary';
import { Skeleton } from 'threejs-spine-3.8-runtime-es6/core/src/Skeleton';
import { AnimationState } from 'threejs-spine-3.8-runtime-es6/core/src/AnimationState';
import { AnimationStateData } from 'threejs-spine-3.8-runtime-es6/core/src/AnimationStateData';
import { RegionAttachment } from 'threejs-spine-3.8-runtime-es6/core/src/attachments/RegionAttachment';
import { MeshAttachment } from 'threejs-spine-3.8-runtime-es6/core/src/attachments/MeshAttachment';
import { BoundingBoxAttachment } from 'threejs-spine-3.8-runtime-es6/core/src/attachments/BoundingBoxAttachment';
import { PathAttachment } from 'threejs-spine-3.8-runtime-es6/core/src/attachments/PathAttachment';
import { ClippingAttachment } from 'threejs-spine-3.8-runtime-es6/core/src/attachments/ClippingAttachment';

import { flushTimers, pendingTimers } from './polyfill';
import {
  createIdleSequence,
  IdleSequenceController,
} from '../src/idleSequence';
import { createTouchController, TouchController } from '../src/touch';
import { poolOfKind } from '../src/eventPool';
import { DialogueEntry } from '../src/config.type';

/** 骨架路径：命令行 > WK_SKEL > 仓库内 S9 示例（tracked，无需外部路径） */
const SKEL =
  process.argv[2] ||
  process.env.WK_SKEL ||
  'demo/S9_盛夏游乐场/assets/SoulDress_Asuna_09.skel';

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
  newBoundingBoxAttachment(_s: any, n: string) {
    return new BoundingBoxAttachment(n);
  }
  newPathAttachment(_s: any, n: string) {
    return new PathAttachment(n);
  }
  newClippingAttachment(_s: any, n: string) {
    return new ClippingAttachment(n);
  }
}

const binary = new SkeletonBinary(new DummyLoader() as any);
binary.scale = 0.7576;
const sd = binary.readSkeletonData(
  new Uint8Array(fs.readFileSync(SKEL)) as any
);
const ANIM_NAMES: string[] = sd.animations.map((a) => a.name);
const DT = 1 / 30;

let pass = 0;
let fail = 0;
const check = (ok: boolean, label: string, detail = ''): void => {
  if (ok) {
    pass++;
  } else {
    fail++;
  }
  console.log(
    '  [%s] %s%s',
    ok ? ' OK ' : 'FAIL',
    label,
    detail ? '  ' + detail : ''
  );
};

const step = (state: any, skeleton: any): void => {
  state.update(DT);
  state.apply(skeleton);
  skeleton.updateWorldTransform();
};
const nameOf = (state: any, track: number): string => {
  const e = state.tracks[track];
  return e && e.animation ? e.animation.name : '';
};

type Payload = {
  source: string;
  animation: string;
  entry: DialogueEntry | null;
  manual?: boolean;
};

/**
 * 排队模式 Rig：track 0 由常驻序列接管，items 取 `['idle', 'touch1']`。
 * 首项 `idle` 只有 2.67s（比 touch1 8s 短），缩短交接窗口测试的等待。
 */
function newQueueRig() {
  const skeleton = new Skeleton(sd);
  const state = new AnimationState(new AnimationStateData(sd));
  // ★ 与真实装配顺序一致：SpineAnimator 先 setAnimation(0,'idle',true)，序列再顶掉
  state.setAnimation(0, 'idle', true);
  const meshStub: any = { state };
  const seq = createIdleSequence(
    {
      enabled: true,
      items: ['idle', 'touch1'],
      gapMs: 0,
      startIndex: 0,
    },
    meshStub,
    { availableAnimations: ANIM_NAMES, entries: [] }
  ) as IdleSequenceController;
  const seen: Payload[] = [];
  const tc = createTouchController(meshStub, {
    skeletonFile: 'regress112',
    idleAnimationName: 'idle',
    extraIdleAnimations: seq.animationNames(),
    queueTrack: 0,
    touchAnimations: ['touch2'],
    zones: [{ id: 'hit1', u0: 0, v0: 0, u1: 1, v1: 1 } as any],
    onAction: (p) => seen.push(p),
    onActionFinished: (mixSeconds) => seq.resume(mixSeconds),
  });
  return { skeleton, state, seq, seen, tc };
}

const entryOf = (animation: string): DialogueEntry =>
  ({ animation } as DialogueEntry);

/* ══════════════════════════════════════════════════════════════════
 * C. 纯函数：poolOfKind 排除 enabled:false（放最前面，不需要骨架帧推进）
 * ══════════════════════════════════════════════════════════════════ */
console.log('\n── C. poolOfKind 的 enabled 判据（P1-6）──');
{
  const mk = (
    id: string,
    kind: 'chat' | 'greet' | 'touch',
    on: string[],
    enabled?: boolean
  ): DialogueEntry =>
    ({
      id,
      animation: 'touch1',
      kind,
      on,
      ...(enabled === undefined ? {} : { enabled }),
    } as unknown as DialogueEntry);
  const entries: DialogueEntry[] = [
    mk('custom:on', 'chat', ['standby'], true),
    mk('custom:default', 'chat', ['standby']),
    mk('custom:off', 'chat', ['standby'], false),
    mk('custom:unreachable', 'chat', []),
    mk('custom:touch', 'touch', ['touch']),
  ];
  const chat = poolOfKind(entries, 'chat');
  const chatIds = chat.map((e) => e.id);
  check(
    chatIds.indexOf('custom:off') < 0,
    'C1 enabled:false 不进池（改前会混进来）',
    'pool=[' + chatIds.join(', ') + ']'
  );
  check(
    chatIds.length === 2 &&
      chatIds.indexOf('custom:on') >= 0 &&
      chatIds.indexOf('custom:default') >= 0,
    'C2 enabled:true / 缺省仍进池，on:[] 与别的 kind 不进',
    'pool=[' + chatIds.join(', ') + ']'
  );
  const onlyOff = poolOfKind(
    [mk('custom:only-off', 'chat', ['standby'], false)],
    'chat'
  );
  check(
    onlyOff.length === 0,
    'C3 某类唯一一条被关掉 ⇒ 池为空（hasChat 不再误判）',
    'len=' + onlyOff.length
  );
  const touch = poolOfKind(entries, 'touch');
  check(
    touch.length === 1 && touch[0].id === 'custom:touch',
    'C4 其它 kind 互不串池',
    'pool=[' + touch.map((e) => e.id).join(', ') + ']'
  );
}

/* ══════════════════════════════════════════════════════════════════
 * A. 排队模式：onAction / 计数在真正开播时触发（P1-4）
 * ══════════════════════════════════════════════════════════════════ */
console.log('\n── A. 排队模式 onAction 时机（P1-4）──');

console.log('  ── A1/A2 排队项延后到真正开播才回调 ──');
{
  const { state, skeleton, seen, tc } = newQueueRig();
  const played = tc.trigger(entryOf('greet'), 'greet', true);
  check(
    played === true,
    'A1 触发入队仍返回 true（真的排上了；带 manual=true）',
    String(played)
  );
  check(
    seen.length === 0 && tc.snapshot().greetCount === 0,
    'A2a 入队时刻不回调、不涨计数（改前会立即回调）',
    'seen=' + seen.length + ' greetCount=' + tc.snapshot().greetCount
  );

  let fireFrame = -1;
  let nameFrame = -1;
  let earlyFire = false;
  let maxFrames = 420;
  for (let f = 0; f < maxFrames; f++) {
    flushTimers();
    step(state, skeleton);
    const cur = nameOf(state, 0);
    if (cur === 'greet' && nameFrame < 0) {
      nameFrame = f;
    }
    if (seen.length > 0 && cur !== 'greet') {
      earlyFire = true;
    }
    if (seen.length > 0) {
      fireFrame = f;
      break;
    }
  }
  check(fireFrame >= 0, 'A2b 最终确实开播并回调了', 'frame=' + fireFrame);
  check(
    fireFrame === nameFrame && nameFrame >= 0,
    'A2c 回调发生在动作成为当前项的那一帧',
    'fireFrame=' + fireFrame + ' nameFrame=' + nameFrame
  );
  check(!earlyFire, 'A2d 动作未开播前没有任何回调', '');
  check(
    seen.length === 1 &&
      seen[0].animation === 'greet' &&
      seen[0].source === 'greet' &&
      seen[0].manual === true,
    'A2e 恰好回调一次且载荷正确（manual 随排队动作传到开播时刻）',
    JSON.stringify(seen[0] || null)
  );
  check(
    tc.snapshot().greetCount === 1,
    'A2f greetCount 在开播时 +1',
    'greetCount=' + tc.snapshot().greetCount
  );
  tc.dispose();
}

console.log('  ── A3~A6 开播前被 dispose/覆盖的排队项永不回调 ──');
{
  const { state, skeleton, seq, seen, tc } = newQueueRig();
  const played = tc.trigger(entryOf('touch2'), 'touch');
  check(played === true, 'A3 入队成功', String(played));
  for (let f = 0; f < 5; f++) {
    flushTimers();
    step(state, skeleton);
  }
  check(
    seen.length === 0 && tc.snapshot().firedCount === 0,
    'A4a 仍在排队（前驱 idle 未播完）⇒ 未回调/未计数',
    'seen=' + seen.length + ' fired=' + tc.snapshot().firedCount
  );
  // 序列强制切下一条：setAnimation 的 disposeNext 把队尾的 touch2 丢掉
  seq.next();
  flushTimers();
  check(
    seen.length === 0 && tc.snapshot().firedCount === 0,
    'A4b 开播前被覆盖 ⇒ 不回调/不计数（改前已在入队时回调）',
    'seen=' + seen.length + ' fired=' + tc.snapshot().firedCount
  );
  for (let f = 0; f < 8; f++) {
    flushTimers();
    step(state, skeleton);
  }
  check(
    seen.length === 0 && tc.snapshot().firedCount === 0,
    'A5 被丢弃项后续也不会补发回调',
    'seen=' + seen.length
  );
  check(
    tc.isBusy() === false,
    'A6 activeEntry 已随 dispose 清掉（不会假忙）',
    'busy=' + tc.isBusy()
  );
  tc.dispose();
}

console.log('  ── A7 无排队前驱的立即路径仍同步回调 ──');
{
  const skeleton = new Skeleton(sd);
  const state = new AnimationState(new AnimationStateData(sd));
  state.setAnimation(0, 'idle', true);
  const seen: Payload[] = [];
  const tc = createTouchController({ state } as any, {
    skeletonFile: 'regress112-immediate',
    idleAnimationName: 'idle',
    touchAnimations: ['touch2'],
    zones: [{ id: 'hit1', u0: 0, v0: 0, u1: 1, v1: 1 } as any],
    onAction: (p) => seen.push(p),
  });
  const played = tc.trigger(entryOf('touch2'), 'touch');
  check(played === true, 'A7a 立即路径触发成功', String(played));
  check(
    seen.length === 1 &&
      seen[0].animation === 'touch2' &&
      tc.snapshot().firedCount === 1,
    'A7b 无排队前驱时同步回调（不依赖下一帧 update）',
    'seen=' + seen.length + ' fired=' + tc.snapshot().firedCount
  );
  tc.dispose();
}

/* ══════════════════════════════════════════════════════════════════
 * B. 自动通道交接保护（P1-5）
 * ══════════════════════════════════════════════════════════════════ */
console.log('\n── B. 自动通道交接保护（P1-5）──');

console.log('  ── B1~B4 动作 complete 后的交接窗口内自动通道被拒 ──');
{
  const { state, skeleton, seen, tc } = newQueueRig();
  const ok = tc.trigger(entryOf('greet'), 'greet');
  check(ok === true, 'B0 先排上一条自动动作 greet', String(ok));

  let greetStarted = false;
  let windowTested = false;
  let windowResult: boolean | null = null;
  let seenBeforeWindow = -1;
  for (let f = 0; f < 500; f++) {
    flushTimers();
    step(state, skeleton);
    const cur = nameOf(state, 0);
    if (cur === 'greet') {
      greetStarted = true;
    }
    /**
     * 交接窗口：greet 已 complete（activeEntry 置空、isBusy false），
     * 但 resume 的宏任务还没跑（下一轮 flushTimers 才 setAnimation 下一条）。
     * 此时 track 0 上仍挂着已播完的 greet（不在 idleNames 里）。
     */
    if (greetStarted && cur === 'greet' && !tc.isBusy() && seen.length === 1) {
      windowTested = true;
      seenBeforeWindow = seen.length;
      windowResult = tc.trigger(entryOf('touch2'), 'standby');
      check(
        windowResult === false,
        'B1 自动通道在交接窗口内被拒（返回 false，调用方不会记账/出字幕）',
        'result=' + String(windowResult)
      );
      check(
        seen.length === seenBeforeWindow,
        'B2 被拒时不回调 onAction（不提前出字幕/语音）',
        'seen=' + seen.length
      );
      check(
        tc.snapshot().standbyCount === 0,
        'B3 被拒时 standbyCount 不涨',
        'standbyCount=' + tc.snapshot().standbyCount
      );
      break;
    }
  }
  check(windowTested, 'B0b 捕捉到自动动作 complete 后的交接窗口', '');
  flushTimers();
  step(state, skeleton);
  const afterResume = nameOf(state, 0);
  check(
    afterResume !== 'greet',
    'B4 窗口过后序列正常恢复推进（不卡在 greet）',
    'track0=' + afterResume
  );
  tc.dispose();
}

console.log('  ── B5~B9 序列 gap 推进定时器让位排队的自动动作 ──');
{
  const { state, skeleton, seen, tc } = newQueueRig();

  let gapTested = false;
  let triggerOk: boolean | null = null;
  for (let f = 0; f < 200; f++) {
    flushTimers();
    step(state, skeleton);
    const cur = nameOf(state, 0);
    /**
     * 序列自身动画 complete 后，推进定时器（gapMs=0）已排但尚未执行；
     * 此时 track0 仍是已播完的序列项、队尾为空、控制器空闲。
     */
    if (!gapTested && cur === 'idle' && pendingTimers() > 0 && !tc.isBusy()) {
      gapTested = true;
      triggerOk = tc.trigger(entryOf('greet'), 'greet');
      check(
        triggerOk === true,
        'B5 gap 窗口内的自动动作被接受（排在已完成序列项后）',
        'result=' + String(triggerOk)
      );
      check(
        seen.length === 0,
        'B6 此时尚未开播 ⇒ 不立即回调',
        'seen=' + seen.length
      );
      break;
    }
  }
  check(gapTested, 'B0c 捕捉到序列 complete 后、推进定时器未跑的 gap 窗口', '');

  let started = false;
  let startFrame = -1;
  for (let f = 0; f < 30; f++) {
    flushTimers(); // 关键：序列推进定时器应看到队尾有动作而让位（不 setAnimation）
    step(state, skeleton);
    const cur = nameOf(state, 0);
    if (seen.length > 0) {
      started = true;
      startFrame = f;
      check(
        cur === 'greet',
        'B7 排队的自动动作没有被序列推进定时器 disposeNext 丢掉，真的开播了',
        'track0=' + cur
      );
      break;
    }
  }
  check(started, 'B7b 排队的自动动作最终开播', 'frame=' + startFrame);
  check(
    seen.length === 1 &&
      seen[0].animation === 'greet' &&
      seen[0].source === 'greet',
    'B8 开播时恰好回调一次',
    JSON.stringify(seen[0] || null)
  );
  check(
    tc.snapshot().greetCount === 1,
    'B9 greetCount 只在开播时 +1',
    'greetCount=' + tc.snapshot().greetCount
  );
  tc.dispose();
}

console.log(
  '\n' + (fail === 0 ? '✅' : '❌') + ' ' + pass + ' PASS / ' + fail + ' FAIL'
);
process.exit(fail === 0 ? 0 : 1);
