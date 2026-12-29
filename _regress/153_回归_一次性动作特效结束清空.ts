/**
 * 153 · 回归：一次性动作特效在动作结束时整体清空（2026-12-29）
 *
 * 背景：Clotho_S3 greet 的 `fx_greet_shan`（looping=false、startDelay=4.0s、
 * startLifetime 0.4~0.9s、UV 3×2 星芒）在动作结束（~4.5s）后仍把已发射星芒
 * 残留在 idle 背景上；随后 `stopEmitting()` 只停发新粒子、不清已出生粒子。
 * 游戏里动作特效 prefab 随动作实例销毁 ⇒ 一次性动作特效在动作结束时整体 `clear()`。
 *
 * 覆盖：
 *   ① isOneShotAction()：looping=false ⇒ true；looping=true ⇒ false
 *   ② 一次性动作特效：restart() 后到达 startDelay 正常发射（动作期间行为不变）
 *   ③ 动作结束 clear() ⇒ 已发射粒子立即清空，且不再补发延迟爆发
 *   ④ clear() 后再次 restart() 仍能按 startDelay 正常发射（下一次动作不受影响）
 *   ⑤ looping=true 循环动作特效：stopEmitting() 保留已出生粒子淡出（既有语义不变）
 *   ⑥ 接线钉住：index.ts stopActionEffects 对一次性组 clear()、循环组 stopEmitting()；
 *      ParticleAnimator 暴露 isOneShotAction
 *
 * 用法（仓库根目录）：
 *   npx ts-node --transpile-only _regress/153_回归_一次性动作特效结束清空.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { installDom } from './100_dom_stub';
installDom();

const ROOT = path.join(__dirname, '..');
/* eslint-disable @typescript-eslint/no-var-requires */
const THREE = require('three');
const { ParticleAnimator } = require(
  path.join(ROOT, 'src', 'animator', 'ParticleAnimator')
);

let pass = 0;
let fail = 0;
function chk(label: string, cond: boolean, detail = ''): void {
  if (cond) pass++;
  else fail++;
  console.log(
    `   [${cond ? 'OK  ' : '✗!  '}] ${label}${detail ? '   ' + detail : ''}`
  );
}
const K = (a: number): any => ({ mode: 0, a, b: a });

function makeBase(name: string, over: any = {}): any {
  const c: any = {
    type: 'particle',
    name,
    textureFileName: name + '.png',
    maskFileName: null,
    blend: 'add',
    alphe: 1,
    startColor: [1, 1, 1, 1],
    unitScale: 1,
    localScale: 1,
    sizeScale: 1,
    startDelay: 0,
    nodeRotZ: 0,
    emitDir: [1, 0],
    cycleSec: 5,
    maxNumParticles: 4,
    prewarm: false,
    looping: false,
    autoplay: false,
    startLifetime: K(5),
    startSpeed: K(0),
    startSize: K(10),
    startSizeY: K(10),
    startSizeZ: K(1),
    size3D: false,
    startRotation: K(0),
    rotationEnabled: false,
    rotationCurve: K(0),
    velocity: { enabled: false, x: K(0), y: K(0), speedModifier: 1 },
    sizeModule: { enabled: false, curve: K(1) },
    colorModule: { enabled: false, alphaKeys: [], alphaSource: 'constant' },
    uv: {
      enabled: false,
      tilesX: 1,
      tilesY: 1,
      cycles: 1,
      animationType: 0,
      frameOverTime: null,
      driftX: 0,
      driftY: 0,
      wrap: 'clamp',
    },
    customData: { enabled: false, offon: 0, curve: K(0) },
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    shape: {
      enabled: false,
      type: 10,
      angle: 25,
      radius: 1,
      length: 5,
      radiusThickness: 1,
      arc: 360,
      arcMode: 0,
      boxX: 1,
      boxY: 1,
      offsetX: 0,
      offsetY: 0,
      rotZ: 0,
    },
    clamp: { enabled: false, dampen: 0, magnitude: K(1) },
    noise: {
      enabled: false,
      strength: 0,
      frequency: 0,
      damping: true,
      quality: 2,
      positionAmount: 0,
      gain: 0,
    },
    scale: 1,
    position: { x: 0, y: 0, z: -900 },
    groupRotation: null,
  };
  return Object.assign(c, over);
}
const anim = (c: any): any => new ParticleAnimator(c, new THREE.Texture());
const step = (a: any, seconds: number, dt = 1 / 60): void => {
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) a.update(dt);
};

/* ── ① isOneShotAction 判定 ─────────────────────────────────────────────── */
console.log('\n[1] isOneShotAction 判定');
{
  const oneShot = anim(makeBase('one-shot', { looping: false }));
  const loop = anim(makeBase('loop', { looping: true }));
  chk(
    'looping=false ⇒ isOneShotAction()===true；looping=true ⇒ false',
    oneShot.isOneShotAction() === true && loop.isOneShotAction() === false,
    `oneShot=${oneShot.isOneShotAction()} loop=${loop.isOneShotAction()}`
  );
}

/* ── ②③④ Clotho_S3 fx_greet_shan 参数模型：动作期间发射 / 结束清空 / 再触发 ── */
console.log('\n[2] 一次性动作特效（startDelay=4.0s 星芒模型）');
{
  const a: any = anim(
    makeBase('fx_greet_shan', {
      autoplay: false,
      looping: false,
      startDelay: 4.0,
      cycleSec: 1.3,
      maxNumParticles: 1,
      startLifetime: K(0.8),
      startSpeed: K(0),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    })
  );
  a.restart();
  step(a, 3.9);
  const beforeDelay = a.getSnapshot().count;
  chk(
    'startDelay 未到（3.9s）不发射',
    beforeDelay === 0,
    `count=${beforeDelay}`
  );
  step(a, 0.2); // 4.1s
  const fired = a.getSnapshot().count;
  chk(
    '到达 startDelay（4.0s）正常发射（动作期间行为不变）',
    fired === 1,
    `count=${fired}`
  );
  a.clear();
  const cleared = a.getSnapshot().count;
  chk(
    '动作结束 clear() ⇒ 已发射粒子立即清空',
    cleared === 0,
    `count=${cleared}`
  );
  step(a, 1.0);
  const afterClear = a.getSnapshot().count;
  chk(
    'clear() 后不再补发延迟爆发（推进 1s 仍为 0）',
    afterClear === 0,
    `count=${afterClear}`
  );
  a.restart();
  step(a, 4.1);
  const refired = a.getSnapshot().count;
  chk(
    'clear() 后再次 restart() 仍能按 startDelay 正常发射（下一次动作不受影响）',
    refired === 1,
    `count=${refired}`
  );
}

/* ── ⑤ 循环动作特效：stopEmitting 保留已出生粒子 ─────────────────────────── */
console.log('\n[3] 循环动作特效 stopEmitting 语义不变');
{
  const loop: any = anim(
    makeBase('loop-action', {
      autoplay: false,
      looping: true,
      cycleSec: 1,
      maxNumParticles: 10,
      startLifetime: K(5),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    })
  );
  loop.restart();
  step(loop, 2.5);
  const during = loop.getSnapshot().count;
  loop.stopEmitting();
  step(loop, 1.0);
  const after = loop.getSnapshot().count;
  chk(
    'looping=true：stopEmitting() 后不再新增但已出生粒子保留（不瞬移消失）',
    during >= 2 && after === during,
    `during=${during} after=${after}`
  );
}

/* ── ⑥ 宿主接线钉住 ─────────────────────────────────────────────────────── */
console.log('\n[4] 宿主接线钉住');
{
  const idxSrc = fs.readFileSync(path.join(ROOT, 'src', 'index.ts'), 'utf8');
  const animSrc = fs.readFileSync(
    path.join(
      ROOT,
      'packages',
      'spine-particle-runtime',
      'src',
      'ParticleAnimator.ts'
    ),
    'utf8'
  );
  chk(
    'ParticleAnimator 暴露 isOneShotAction()',
    /public isOneShotAction = \(\): boolean => !this\.looping;/.test(animSrc)
  );
  chk(
    'stopActionEffects：一次性组 clear()、循环组保留 stopEmitting()',
    /typeof anim\.isOneShotAction === 'function' && anim\.isOneShotAction\(\)/.test(
      idxSrc
    ) &&
      /if \(typeof anim\.clear === 'function'\)/.test(idxSrc) &&
      /anim\.stopEmitting\(\)/.test(idxSrc) &&
      /onActionEnd:\s*stopActionEffects/.test(idxSrc) &&
      /onItemEnd:\s*\(\)\s*=>\s*stopActionEffects\(\)/.test(idxSrc)
  );
}

console.log('\n──────────────────────────────────────────────────────────────');
console.log(`结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
