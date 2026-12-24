/**
 * 回归 133：**叠加模式晚首帧弹跳**（2026-12-24）
 *
 * 背景见 `docs/reports/REPORT_Spine叠加播放晚首帧弹跳_2026-12-24.md`：
 *   - 叠加模式 track 0 常驻 idle、动作播在 track 2；
 *   - 动作的某个通道首个关键帧晚于 t=0（Asuna_S9 `bone99/bone101:Translate` 在
 *     0.167s；Freesia_S5 `bone103:Translate` 在 1.633s）时，Spine `replace` 语义
 *     在 `time < frames[0]` 不写该通道 ⇒ 动作开始后到首帧生效前沿用 idle 当时的值，
 *     首帧一生效就瞬间跳回动作值（眼睑闭下去→弹开 / 手掌错位→弹回）。
 *
 * 修法（`src/touch.ts`）：叠加模式给动作 TrackEntry 设 `MixBlend.setup`，并在
 * complete 收尾/接力前复位回 `replace`（否则混出会淡向 setup 而非 idle）。
 *
 * 判据（真实 `src/touch.ts` + 真实 `.skel`）：
 *   A1 叠加轨道确实使用了 `MixBlend.setup`；
 *   A2 idle 眨眼窗口中触发动作，晚首帧共享骨在首帧附近不再出现弹跳（修前 ~31+）；
 *   B  动作未键控、只由 idle 驱动的通道仍随 idle 变化（没有把叠加退化成冻结）；
 *   C1 动作自然播完进入混出时，`mixingFrom.mixBlend` 已复位为 `replace`；
 *   C2 收尾混出过程无新跳变、track 2 最终清空。
 */
import './polyfill';
import * as fs from 'fs';

import { SkeletonBinary } from 'threejs-spine-3.8-runtime-es6/core/src/SkeletonBinary';
import { Skeleton } from 'threejs-spine-3.8-runtime-es6/core/src/Skeleton';
import { AnimationState } from 'threejs-spine-3.8-runtime-es6/core/src/AnimationState';
import { AnimationStateData } from 'threejs-spine-3.8-runtime-es6/core/src/AnimationStateData';
import { MixBlend } from 'threejs-spine-3.8-runtime-es6/core/src/Animation';
import { RegionAttachment } from 'threejs-spine-3.8-runtime-es6/core/src/attachments/RegionAttachment';
import { MeshAttachment } from 'threejs-spine-3.8-runtime-es6/core/src/attachments/MeshAttachment';
import { BoundingBoxAttachment } from 'threejs-spine-3.8-runtime-es6/core/src/attachments/BoundingBoxAttachment';
import { PathAttachment } from 'threejs-spine-3.8-runtime-es6/core/src/attachments/PathAttachment';
import { ClippingAttachment } from 'threejs-spine-3.8-runtime-es6/core/src/attachments/ClippingAttachment';

import { createTouchController } from '../src/touch';

const SKEL = process.argv[2] || process.env.WK_SKEL || 'assets/character.skel';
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
const sd: any = binary.readSkeletonData(
  new Uint8Array(fs.readFileSync(SKEL)) as any
);

const DT = 1 / 60;
const steps = (sec: number) => Math.max(0, Math.round(sec / DT));
let pass = 0,
  fail = 0;
const check = (ok: boolean, label: string, detail = '') => {
  if (ok) pass++;
  else fail++;
  console.log(
    '  [%s] %s%s',
    ok ? ' OK ' : 'FAIL',
    label,
    detail ? '  ' + detail : ''
  );
};

const tag = (t: any) => {
  const c = String(t.constructor?.name ?? '').replace(/Timeline$/, '');
  const tgt =
    typeof t.slotIndex === 'number'
      ? 'slot:' + sd.slots[t.slotIndex].name
      : typeof t.boneIndex === 'number'
      ? 'bone:' + sd.bones[t.boneIndex].name
      : 'global';
  return c + '@' + tgt;
};
const anim = (n: string) => sd.animations.find((a: any) => a.name === n);
const animSet = (n: string): Map<string, any> => {
  const a = anim(n);
  return new Map<string, any>(
    (a?.timelines ?? []).map((t: any) => [tag(t), t])
  );
};
const dur = (n: string) => anim(n)?.duration ?? 0;

const ACTION = ['chat', 'greet', 'touch1'].find((n) => !!anim(n)) ?? '';
if (!anim('idle') || !ACTION) {
  console.error(
    '[regress 133] 骨架缺少 idle 或候选动作（chat/greet/touch1）：' + SKEL
  );
  process.exit(2);
}
console.log('骨架: ' + SKEL);
console.log(
  `待机动画 idle=${dur('idle').toFixed(2)}s  测试动作 ${ACTION}=${dur(
    ACTION
  ).toFixed(2)}s`
);

// 动作里「首个关键帧 > 0 且与 idle 共享」的通道（按骨骼聚合 + 每个通道的首帧时刻）
const idleSet = animSet('idle');
const actionSet = animSet(ACTION);
const lateFirstByBone = new Map<string, number[]>();
for (const [k, t] of actionSet) {
  if (!idleSet.has(k)) continue;
  if (!t.frames || t.frames.length === 0) continue;
  const first = t.frames[0];
  if (first > 0 && typeof t.boneIndex === 'number') {
    const bn = sd.bones[t.boneIndex].name;
    const arr = lateFirstByBone.get(bn) ?? [];
    arr.push(first);
    lateFirstByBone.set(bn, arr);
  }
}
const lateSharedBones = [...lateFirstByBone.keys()];
const maxFirstKey = Math.max(0, ...[...lateFirstByBone.values()].flat());
console.log(
  `晚首帧共享骨 (${lateSharedBones.length}): ${
    lateSharedBones
      .map(
        (b) =>
          `${b}@${lateFirstByBone
            .get(b)!
            .map((x) => x.toFixed(3))
            .join('/')}`
      )
      .join(', ') || '(无)'
  }`
);

const worldAt = (sk: any, boneNames: string[]) => {
  const out: number[] = [];
  for (const bn of boneNames) {
    const i = sd.bones.findIndex((b: any) => b.name === bn);
    const b = sk.bones[i];
    out.push(b.worldX, b.worldY);
  }
  return out;
};
function maxJump(a: number[], b: number[]) {
  let m = 0;
  for (let i = 0; i < a.length; i += 2) {
    m = Math.max(m, Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1]));
  }
  return m;
}
function newRig() {
  const sk = new Skeleton(sd);
  const st = new AnimationState(new AnimationStateData(sd));
  st.setAnimation(0, 'idle', true);
  return { sk, st };
}
function step(r: any) {
  r.st.update(DT);
  r.st.apply(r.sk);
  r.sk.updateWorldTransform();
}
function makeTc(r: any, action: string) {
  return createTouchController({ state: r.st, skeleton: r.sk } as any, {
    skeletonFile: 'regress',
    idleAnimationName: 'idle',
    touchAnimations: [action],
    zones: [{ id: 'hit1', u0: 0, v0: 0, u1: 1, v1: 1 } as any],
    random: () => 0,
  });
}

// 触发相位：idle 眨眼/晚首帧窗口内。Asuna_S9 的窗口是 1.167~1.533s；
// 其他骨架没有该窗口时，晚首帧通道也会在动作开始后保持 idle 值直到首帧。
const TRIGGER_PHASE = 1.2;

console.log('\n================ A. 叠加播放：晚首帧不再弹跳 ================');
{
  const r = newRig();
  const tc = makeTc(r, ACTION);
  for (let i = 0; i < steps(TRIGGER_PHASE); i++) step(r);
  const ok = tc.trigger(
    { actionId: 1, animation: ACTION, text: '' } as any,
    'touch'
  );
  const cur: any = r.st.getCurrent(2);
  check(!!ok, 'A0 动作成功触发到叠加轨道');
  check(
    !!cur && cur.mixBlend === MixBlend.setup,
    'A1 ★叠加轨道 TrackEntry.mixBlend === MixBlend.setup',
    'actual=' + (cur?.mixBlend ?? '(null)')
  );

  const bones = lateSharedBones.length
    ? lateSharedBones
    : ['bone99', 'bone101'];
  const valid = bones.filter((bn) => sd.bones.some((b: any) => b.name === bn));
  /** 每个骨只检查「自身晚首帧通道生效时刻 ±一小段」窗口，避开动作起手帧本身的姿态切换 */
  const inLateWindow = (bn: string, t: number) =>
    (lateFirstByBone.get(bn) ?? [maxFirstKey]).some(
      (f) => t >= f - 0.05 && t <= f + 0.1
    );
  const prevByBone = new Map<string, number[]>();
  for (const bn of valid) prevByBone.set(bn, worldAt(r.sk, [bn]));
  let maxJumpVal = 0;
  let maxJumpT = 0;
  let maxJumpBone = '';
  const window = Math.max(0.35, maxFirstKey + 0.25);
  const n = steps(window);
  for (let i = 1; i <= n; i++) {
    step(r);
    const t = i * DT;
    for (const bn of valid) {
      const w = worldAt(r.sk, [bn]);
      const j = maxJump(prevByBone.get(bn)!, w);
      prevByBone.set(bn, w);
      if (inLateWindow(bn, t) && j > maxJumpVal) {
        maxJumpVal = j;
        maxJumpT = t;
        maxJumpBone = bn;
      }
    }
  }
  // 修前：Asuna_S9 bone99 在 0.167s 首帧处 ~31 单位跳变；Freesia_S5 bone103 在 1.633s ~60；
  // 修后仅剩动作本身连续运动。
  check(
    maxJumpVal <= 20,
    'A2 ★晚首帧共享骨在首帧生效窗口内无弹跳（帧间位移 ≤20）',
    'max=' +
      maxJumpVal.toFixed(2) +
      ' @' +
      maxJumpT.toFixed(3) +
      's bone=' +
      maxJumpBone +
      ' all=' +
      valid.join(',')
  );
}

console.log(
  '\n================ B. 动作未键控通道仍由 idle 驱动 ================'
);
{
  const idleOnly = [...idleSet.keys()].filter((k) => !actionSet.has(k));
  const boneOnly = idleOnly
    .filter((k) => k.startsWith('Translate@bone:'))
    .map((k) => k.split('@bone:')[1]);
  const chosen =
    boneOnly.find((bn) => {
      const t = idleSet.get('Translate@bone:' + bn);
      const f = Array.from(t.frames as number[]);
      // 有多帧、且数值不为常量
      return f.length >= 6 && new Set(f.slice(1)).size > 1;
    }) ?? null;
  if (!chosen) {
    console.log('  (跳过：idle 独占的平移通道未找到可测样本)');
  } else {
    const r = newRig();
    const tc = makeTc(r, ACTION);
    for (let i = 0; i < steps(TRIGGER_PHASE); i++) step(r);
    tc.trigger({ actionId: 1, animation: ACTION, text: '' } as any, 'touch');
    const bi = sd.bones.findIndex((b: any) => b.name === chosen);
    let min = Infinity,
      max = -Infinity;
    for (let i = 0; i < steps(1.5); i++) {
      step(r);
      const b = r.sk.bones[bi];
      const v = b.x + b.y;
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
    check(
      max - min > 0.5,
      'B ★idle 独占通道在动作叠加期间仍在变化（bone=' + chosen + '）',
      'range=' + (max - min).toFixed(2)
    );
  }
}

console.log(
  '\n================ C. 收尾混出：mixBlend 复位、无新跳变 ================'
);
{
  const r = newRig();
  const tc = makeTc(r, ACTION);
  for (let i = 0; i < steps(TRIGGER_PHASE); i++) step(r);
  tc.trigger({ actionId: 1, animation: ACTION, text: '' } as any, 'touch');
  const total = steps(dur(ACTION) + 0.4);
  let sawMixOut = false;
  let mixBlendDuringMixOut: any = undefined;
  let endJump = 0;
  let prev = worldAt(
    r.sk,
    lateSharedBones.length ? lateSharedBones : ['bone99', 'bone101']
  );
  for (let i = 0; i < total; i++) {
    const before = (r.st.tracks[2] as any)?.animation?.name ?? '';
    step(r);
    const cur: any = r.st.tracks[2];
    const after = cur?.animation?.name ?? '';
    const j = maxJump(
      prev,
      worldAt(
        r.sk,
        lateSharedBones.length ? lateSharedBones : ['bone99', 'bone101']
      )
    );
    prev = worldAt(
      r.sk,
      lateSharedBones.length ? lateSharedBones : ['bone99', 'bone101']
    );
    if (before === ACTION && after !== ACTION) {
      sawMixOut = true;
    }
    if (after === '<empty>' && cur?.mixingFrom) {
      mixBlendDuringMixOut = cur.mixingFrom.mixBlend;
      endJump = Math.max(endJump, j);
    } else if (sawMixOut && !cur) {
      // 混出已结束、轨道已清空
    }
  }
  check(sawMixOut, 'C0 捕捉到动作播完进入混出');
  check(
    mixBlendDuringMixOut === MixBlend.replace,
    'C1 ★混出时 mixingFrom.mixBlend 已复位为 replace',
    'actual=' + String(mixBlendDuringMixOut)
  );
  check(
    endJump <= 25,
    'C2 ★收尾混出过程无新跳变（≤25）',
    'max=' + endJump.toFixed(2)
  );
  const t2: any = r.st.tracks[2];
  check(
    !t2,
    'C3 混出结束后 track 2 被清空',
    '末态=' + (t2?.animation?.name ?? '(空)')
  );
}

console.log('\n' + (fail ? '❌ ' : '✅ ') + pass + ' PASS / ' + fail + ' FAIL');
process.exit(fail ? 1 : 0);
