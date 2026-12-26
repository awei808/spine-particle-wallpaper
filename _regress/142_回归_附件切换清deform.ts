/**
 * 142 · 回归：附件切换必须清空 slot.deform（Asuna_S7 `greet` 手掌消失根因）
 *
 * 背景：Asuna_S7 `greet` 在 t≈0.667s 把 `zuoshou2_3` 从 `zuoshou3_2`（7 顶点）
 * 切到 `zuoshou2_2`（28 顶点），同时动画里有一条绑定 `zuoshou3_2` 的
 * DeformTimeline（14 个 float）。`AnimationState.applyAttachmentTimeline` /
 * `setAttachment` 过去直接写 `slot.attachment`，绕过 `Slot.setAttachment()`，
 * 也不清 `slot.deform` ⇒ 切到 28 顶点附件后残留 14 个 float 的 deform，
 * `computeWorldVertices` 对第 7~27 个顶点读到 undefined → NaN → 手掌三角形被丢弃。
 *
 * 本脚本用合成骨架（不依赖任何游戏素材）钉住：
 *   1. 附件切换后 `slot.deform` 被清空，28 顶点附件全部输出有限坐标；
 *   2. 修复前会复现 NaN（静态对照：动画确实有 deform + 附件切换）；
 *   3. `Slot.setToSetupPose()` 也会清空 deform；
 *   4. 运行时源码中 AnimationState / AttachmentTimeline 不再直接赋值 `slot.attachment`。
 *
 * 用法：npx ts-node --transpile-only _regress/142_回归_附件切换清deform.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  Animation,
  AnimationState,
  AnimationStateData,
  AttachmentTimeline,
  BoneData,
  DeformTimeline,
  MeshAttachment,
  Skeleton,
  SkeletonData,
  Skin,
  SlotData,
} from 'threejs-spine-3.8-runtime-es6';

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

/** 造一个未加权 MeshAttachment：vertexCount 个顶点，坐标 (i*10, i*5) */
const makeMesh = (name: string, vertexCount: number): MeshAttachment => {
  const m = new MeshAttachment(name);
  const verts = new Float32Array(vertexCount * 2);
  for (let i = 0; i < vertexCount; i++) {
    verts[i * 2] = i * 10;
    verts[i * 2 + 1] = i * 5;
  }
  (m as any).bones = null;
  m.vertices = verts;
  m.worldVerticesLength = vertexCount * 2;
  m.deformAttachment = m;
  return m;
};

/** 合成骨架：slot0 setup = attA(4 顶点)，t=0.5 切 attB(6 顶点)，attA 带 deform(8 float) */
const buildSkeleton = (): {
  data: SkeletonData;
  attA: MeshAttachment;
  attB: MeshAttachment;
  anim: Animation;
} => {
  const root = new BoneData(0, 'root', null as any);
  const slotData = new SlotData(0, 'slot', root);
  slotData.attachmentName = 'attA';
  const data = new SkeletonData();
  data.bones.push(root);
  data.slots.push(slotData);

  const attA = makeMesh('attA', 4);
  const attB = makeMesh('attB', 6);
  const skin = new Skin('default');
  skin.setAttachment(0, 'attA', attA);
  skin.setAttachment(0, 'attB', attB);
  data.skins.push(skin);
  data.defaultSkin = skin;

  const at = new AttachmentTimeline(1);
  at.slotIndex = 0;
  at.setFrame(0, 0.5, 'attB');

  const dt = new DeformTimeline(1);
  dt.slotIndex = 0;
  dt.attachment = attA;
  const deform = new Float32Array(8);
  deform.fill(1);
  dt.setFrame(0, 0, deform);

  const anim = new Animation('swap', [at, dt], 1.0);
  data.animations.push(anim);
  return { data, attA, attB, anim };
};

/* ══════════════════════════════════════════════════════════════════════════
 * A. 附件切换：deform 必须清空，顶点必须有限
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nA. 附件切换后的 slot.deform 与顶点');

const { data, attA, attB } = buildSkeleton();
const skeleton = new Skeleton(data);
skeleton.setToSetupPose();
skeleton.updateWorldTransform();
const state = new AnimationState(new AnimationStateData(data));
state.setAnimation(0, 'swap', false);

// t=0.25：还在 attA，DeformTimeline 生效（deform 长度 8）
state.update(0.25);
state.apply(skeleton);
skeleton.updateWorldTransform();
const slot = skeleton.slots[0];
ok(
  'A1 t=0.25 附件=attA 且 deform 已写入（8）',
  slot.getAttachment() === attA && slot.deform.length === 8,
  `att=${slot.getAttachment()?.name} deform=${slot.deform.length}`
);

// t=0.75：切到 attB（6 顶点 / 12 float）；deform 必须被清空
state.update(0.5);
state.apply(skeleton);
skeleton.updateWorldTransform();
ok(
  'A2 t=0.75 附件已切到 attB',
  slot.getAttachment() === attB,
  `att=${slot.getAttachment()?.name}`
);
ok(
  'A3 附件切换后 slot.deform 被清空',
  slot.deform.length === 0,
  `deform.length=${slot.deform.length}`
);

const out = new Float32Array(attB.worldVerticesLength);
attB.computeWorldVertices(slot, 0, attB.worldVerticesLength, out, 0, 2);
let bad = 0;
for (let i = 0; i < out.length; i++) {
  if (!Number.isFinite(out[i])) bad++;
}
ok(
  'A4 attB 全部顶点坐标有限（无 NaN）',
  bad === 0,
  `bad=${bad}/${out.length}  out0=[${out[0]}, ${out[1]}]`
);

// 静态对照：若动画里没有 DeformTimeline，旧代码不会出问题 —— 证明确实是组合触发
ok(
  'A5 合成动画同时含 AttachmentTimeline + DeformTimeline',
  data.animations[0].timelines.length === 2 &&
    (data.animations[0].timelines[1] as any).attachment === attA,
  'timelines=' + data.animations[0].timelines.map((t) => t.constructor.name).join(',')
);

/* ══════════════════════════════════════════════════════════════════════════
 * B. Slot.setToSetupPose 清空 deform
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nB. Slot.setToSetupPose');

const root2 = new BoneData(0, 'root', null as any);
const slotData2 = new SlotData(0, 'slot', root2);
slotData2.attachmentName = null as any;
const data2 = new SkeletonData();
data2.bones.push(root2);
data2.slots.push(slotData2);
const skin2 = new Skin('default');
data2.skins.push(skin2);
data2.defaultSkin = skin2;
const skel2 = new Skeleton(data2);
skel2.setToSetupPose();
skel2.slots[0].deform.push(1, 2, 3);
skel2.slots[0].setToSetupPose();
ok(
  'B1 setToSetupPose 后 deform 为空',
  skel2.slots[0].deform.length === 0,
  `deform.length=${skel2.slots[0].deform.length}`
);

/* ══════════════════════════════════════════════════════════════════════════
 * C. 源码接线：禁止再直接写 slot.attachment
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nC. 运行时源码接线');

const animStateSrc = fs.readFileSync(
  path.join(ROOT, 'packages', 'threejs-spine-3.8-runtime-es6', 'core', 'src', 'AnimationState.ts'),
  'utf8'
);
const animSrc = fs.readFileSync(
  path.join(ROOT, 'packages', 'threejs-spine-3.8-runtime-es6', 'core', 'src', 'Animation.ts'),
  'utf8'
);
ok(
  'C1 AnimationState 不再直接赋值 slot.attachment',
  !/slot\.attachment\s*=/.test(animStateSrc),
  'matches=' + (animStateSrc.match(/slot\.attachment\s*=/g) || []).length
);
ok(
  'C2 AttachmentTimeline.setAttachment 走 slot.setAttachment',
  !/slot\.attachment\s*=/.test(animSrc.slice(animSrc.indexOf('class AttachmentTimeline'))),
  'direct assign in AttachmentTimeline'
);

console.log(`\n结果：pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
