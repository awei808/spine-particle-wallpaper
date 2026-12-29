/**
 * 151 · 回归：粒子第二批修复（2026-12-29）
 *
 * 覆盖：
 *   ① prewarm 按 lengthInSec（Unity 语义）预演；循环/非循环/子发射器
 *   ② randomSeed/autoRandomSeed（0 合法；同 seed 不同 name 随机序列一致；旧 config 回退）
 *   ③ ringBufferMode=1 只钳 age，旋转/速度等模块继续仿真
 *   ④ UV startFrame 0..1 归一化相位
 *   ⑤ Emission.rateOverTime Curve / TwoConstants / TwoCurves 随时间/周期采样 + 确定性
 *   ⑥ Noise.strength / positionAmount 曲线与 TwoConstants
 *   ⑦ LimitVelocity.magnitude 曲线按粒子年龄/寿命采样
 *   ⑧ Main startSpeed/startLifetime 曲线按发射时刻归一化周期采样
 *   ⑨ 溶解 shader uniform/UV/预乘分支；trail 独立材质 `_mask02`/raodong
 *   ⑩ 材质 UV 漂移全局 `_Time.y`；Trail Tile UV Unity 世界距离（含 unitScale）
 *
 * 用法：npx ts-node --transpile-only _regress/151_回归_粒子第二批修复.ts
 */
import * as path from 'path';

const ROOT = path.join(__dirname, '..');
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

/* eslint-disable @typescript-eslint/no-var-requires */
const THREE = require('three');
const { ParticleAnimator, Rng } = require(path.join(
  ROOT,
  'src',
  'animator',
  'ParticleAnimator'
));
const { bindParticleScene } = require(path.join(
  ROOT,
  'packages',
  'spine-particle-runtime',
  'src',
  'sceneBridge'
));

let GLOBAL_T = 4;
bindParticleScene({ getGlobalTime: () => GLOBAL_T });

let pass = 0;
let fail = 0;
function chk(label: string, cond: boolean, detail = ''): void {
  if (cond) pass++;
  else fail++;
  console.log(
    `   [${cond ? 'OK  ' : '✗!  '}] ${label}${detail ? '   ' + detail : ''}`
  );
}
const near = (a: number, b: number, eps = 1e-4): boolean =>
  Math.abs(a - b) <= eps;
const K = (a: number): any => ({ mode: 0, a, b: a });
const C1 = (a: number, keysA: number[][]): any => ({
  mode: 1,
  a,
  b: 0,
  keysA,
  keysB: [],
  pre: 2,
  post: 2,
});
const C2 = (a: number, keysA: number[][], keysB: number[][]): any => ({
  mode: 2,
  a,
  b: a,
  keysA,
  keysB,
  pre: 2,
  post: 2,
});
const TC = (a: number, b: number): any => ({
  mode: 3,
  a,
  b,
  keysA: [],
  keysB: [],
});

function makeBase(name: string, over: any = {}): any {
  const c: any = {
    type: 'particle',
    name,
    textureFileName: name + '.png',
    maskFileName: null,
    blend: 'normal',
    alphe: 1,
    startColor: [1, 1, 1, 1],
    unitScale: 1,
    localScale: 1,
    sizeScale: 1,
    startDelay: 0,
    nodeRotZ: 0,
    emitDir: [1, 0],
    cycleSec: 10,
    maxNumParticles: 16,
    prewarm: false,
    looping: true,
    autoplay: true,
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
    position: { x: 0, y: 0, z: -1000 },
    groupRotation: null,
  };
  return Object.assign(c, over);
}
const makeAnim = (cfg: any, tex?: any, extra: any[] = []): any =>
  new ParticleAnimator(cfg, tex || new THREE.Texture(), ...extra);
const runFor = (a: any, sec: number, dt = 1 / 60): void => {
  const n = Math.max(1, Math.round(sec / dt));
  for (let i = 0; i < n; i++) a.update(dt);
};

console.log('='.repeat(78));
console.log(
  '151 · 粒子第二批修复（prewarm/seed/ring/UV/rate/noise/clamp/dissolve/trail）'
);
console.log('='.repeat(78));

/* ── ① prewarm 按 lengthInSec ── */
{
  console.log(
    '\n[1] prewarm = lengthInSec（不再模拟到 maxNumParticles / 30s）'
  );
  const loopCfg = makeBase('pw_loop', {
    prewarm: true,
    cycleSec: 1,
    looping: true,
    maxNumParticles: 10,
    startLifetime: K(5),
    emission: { rateOverTime: K(1.5), bursts: [] },
  });
  const aL = makeAnim(loopCfg);
  const pl = (aL as any).particles;
  chk(
    'max=10, rate=1.5/s, cycle=1 ⇒ 预热 1s 只发 1 颗（旧稳态近似会填到 10）',
    pl.length === 1 && near((aL as any).systemTime, 1, 1e-9),
    `count=${pl.length} systemTime=${(aL as any).systemTime}`
  );
  const ages = pl.map((p: any) => p.age).sort((a: number, b: number) => a - b);
  chk(
    'prewarm 结束年龄分布正确（出生 0.667s → age≈0.333s，systemTime=cycle）',
    ages.length === 1 && near(ages[0], 1 - 2 / 3, 0.02),
    `ages=${ages.map((x: number) => x.toFixed(3)).join(',')}`
  );

  const nonLoopCfg = makeBase('pw_nonloop', {
    prewarm: true,
    cycleSec: 1,
    looping: false,
    maxNumParticles: 10,
    startLifetime: K(5),
    emission: { rateOverTime: K(1.5), bursts: [] },
  });
  const aN = makeAnim(nonLoopCfg);
  const n0 = (aN as any).particles.length;
  runFor(aN, 1.5);
  chk(
    '非循环 prewarm：预热 1 周期后不再重发（旧粒子存活）',
    n0 === 1 &&
      (aN as any).particles.length === 1 &&
      near((aN as any).systemTime, 2.5, 1e-9),
    `n0=${n0} n=${(aN as any).particles.length} t=${(aN as any).systemTime}`
  );

  // Malicious / missing cycleSec must never hang or throw; huge finite cycles are capped.
  const warns: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: any[]) => {
    warns.push(args.map(String).join(' '));
  };
  let badOk = true;
  try {
    for (const bad of [undefined, NaN, 0, -5, Infinity]) {
      const cfg = makeBase('pw_bad_' + String(bad), {
        prewarm: true,
        cycleSec: bad,
        maxNumParticles: 5,
        startLifetime: K(5),
        emission: { rateOverTime: K(2), bursts: [] },
      });
      const b = makeAnim(cfg);
      if (!b) badOk = false;
    }
    const huge = makeAnim(
      makeBase('pw_huge', {
        prewarm: true,
        cycleSec: 1e9,
        maxNumParticles: 5,
        startLifetime: K(500),
        emission: { rateOverTime: K(0), bursts: [] },
      })
    );
    badOk =
      badOk &&
      near((huge as any).systemTime, 120, 1e-6) &&
      warns.some((w) => w.includes('超过上限'));
  } catch (e) {
    badOk = false;
    warns.push(String(e));
  } finally {
    console.warn = origWarn;
  }
  chk(
    'prewarm 非法/缺失 cycleSec 不挂死，超大 cycleSec 截断到 120s 并 warn',
    badOk,
    warns.join(' | ').slice(0, 160)
  );
  chk(
    'prewarm 非法 cycleSec 有可读 warn 且跳过预热',
    warns.some((w) => w.includes('已跳过预热')),
    warns.join(' | ').slice(0, 160)
  );
}

/* ── ② randomSeed / autoRandomSeed ── */
{
  console.log(
    '\n[2] randomSeed：固定种子（0 合法）/ 同 seed 不同 name 序列一致 / 旧回退'
  );
  const seedCfg = (name: string, seed?: number) =>
    makeBase(name, {
      ...(seed === undefined
        ? {}
        : { randomSeed: seed, autoRandomSeed: false }),
      startLifetime: K(0.5),
      maxNumParticles: 8,
      startSize: TC(1, 9),
      startSpeed: TC(0, 4),
      startRotation: TC(0, 3.14),
      velocity: { enabled: false, x: K(0), y: K(0), speedModifier: 1 },
      emission: { rateOverTime: K(8), bursts: [] },
    });
  const sA = makeAnim(seedCfg('hudie', 0));
  const sB = makeAnim(seedCfg('hudie (1) different length', 0));
  runFor(sA, 0.6);
  runFor(sB, 0.6);
  const pa = (sA as any).particles;
  const pb = (sB as any).particles;
  let same = pa.length > 2 && pa.length === pb.length;
  for (let i = 0; same && i < pa.length; i++) {
    same =
      near(pa[i].vmix, pb[i].vmix, 0) &&
      near(pa[i].sizeX, pb[i].sizeX, 0) &&
      near(pa[i].vx, pb[i].vx, 0) &&
      near(pa[i].x, pb[i].x, 0) &&
      near(pa[i].y, pb[i].y, 0) &&
      near(pa[i].life, pb[i].life, 0);
  }
  chk(
    'randomSeed=0 + autoRandomSeed=false：仅 name 不同 ⇒ 粒子随机量完全一致',
    same,
    `n=${pa.length}/${pb.length}`
  );

  const oldA = makeAnim(seedCfg('aaaa'));
  const oldB = makeAnim(seedCfg('bbbbbbbb'));
  runFor(oldA, 0.6);
  runFor(oldB, 0.6);
  const qa = (oldA as any).particles;
  const qb = (oldB as any).particles;
  chk(
    '旧 config 无固定 seed ⇒ 回退名字长度种子（不同名序列不同）',
    qa.length > 0 &&
      qb.length === qa.length &&
      qa.some((p: any, i: number) => Math.abs(p.vmix - qb[i].vmix) > 1e-9)
  );
  const legacyName = 'legacyName';
  const oldExact = makeAnim(
    makeBase(legacyName, {
      maxNumParticles: 1,
      startLifetime: K(5),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    })
  );
  runFor(oldExact, 0.05, 0.05);
  const expectedVmix = new Rng(1013 + legacyName.length * 7919).next();
  chk(
    '旧 config 回退种子逐位等于 Rng(1013 + name.length*7919) 首抽（vmix）',
    near((oldExact as any).particles[0].vmix, expectedVmix, 1e-12),
    `vmix=${(oldExact as any).particles[0].vmix} exp=${expectedVmix}`
  );

  const s1 = makeAnim(seedCfg('x', 1));
  runFor(s1, 0.6);
  const p1 = (s1 as any).particles;
  chk(
    '不同固定 seed 产生不同序列（seed 参数真的生效）',
    p1.length > 0 &&
      p1.some((p: any, i: number) => Math.abs(p.vmix - qa[i].vmix) > 1e-9)
  );
  const autoTrue = makeAnim(
    makeBase('auto_true', {
      randomSeed: 123,
      autoRandomSeed: true,
      startLifetime: K(5),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    })
  );
  runFor(autoTrue, 0.05);
  const legacySameName = makeAnim(
    makeBase('auto_true', {
      startLifetime: K(5),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    })
  );
  runFor(legacySameName, 0.05);
  chk(
    'autoRandomSeed=true 忽略 randomSeed（与无 seed 旧行为逐位一致）',
    near(
      (autoTrue as any).particles[0].vmix,
      (legacySameName as any).particles[0].vmix,
      0
    )
  );
}

/* ── ③ ringBufferMode=1 只钳 age，模块继续 ── */
{
  console.log('\n[3] ringBufferMode=1：age 钳 life 但 Rotation 持续累计');
  const cfg = makeBase('ring1_rot', {
    ringBufferMode: 1,
    looping: false,
    cycleSec: 10,
    startLifetime: K(1),
    maxNumParticles: 1,
    rotationEnabled: true,
    rotationCurve: K(Math.PI / 2), // 90°/s（引擎屏幕反号）
    velocity: { enabled: true, x: K(10), y: K(0), speedModifier: 1 },
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  });
  const a = makeAnim(cfg);
  runFor(a, 2);
  const p = (a as any).particles[0];
  const snap = a.getSnapshot().particles[0];
  chk(
    'ring1：age 钳在 life=1 且 ringPaused 标记保留',
    !!p && near(p.age, 1, 1e-9) && p.ringPaused === true
  );
  chk(
    'ring1：旋转持续累计（2s ≈ -180°，旧冻结为 -90°）且位置继续积分（x≈20）',
    !!p && near(snap.rotDeg, -180, 1) && near(p.x, 20, 0.2),
    `rot=${snap.rotDeg.toFixed(2)} x=${p.x.toFixed(2)}`
  );

  // S6: birth frame with spawnAge >= life must clamp birth-frame simDt to life.
  const lateCfg = makeBase('ring1_late', {
    ringBufferMode: 1,
    startDelay: 0.1,
    cycleSec: 10,
    looping: false,
    startLifetime: K(0.05),
    maxNumParticles: 1,
    rotationEnabled: true,
    rotationCurve: K(Math.PI / 2), // 90°/s
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  });
  const late = makeAnim(lateCfg);
  late.update(0.3); // burst at t=0.1 has spawnAge=0.2 > life=0.05
  const lp = (late as any).particles[0];
  const ls = late.getSnapshot().particles[0];
  chk(
    'ring1 出生帧 spawnAge>=life：age 钳 life 且出生帧 simDt 钳到 life（旋转 ≈ -4.5° 而非 -18°）',
    !!lp && near(lp.age, 0.05, 1e-9) && near(ls.rotDeg, -4.5, 0.2),
    lp ? `age=${lp.age} rot=${ls.rotDeg.toFixed(2)}` : 'no particle'
  );
}

/* ── ④ UV startFrame 归一化相位 ── */
{
  console.log('\n[4] UV startFrame 0..1 归一化相位');
  const cfg = makeBase('uv_start', {
    startLifetime: K(2),
    uv: {
      enabled: true,
      tilesX: 4,
      tilesY: 2,
      cycles: 1,
      animationType: 0,
      frameOverTime: K(0),
      driftX: 0,
      driftY: 0,
      wrap: 'clamp',
      startFrame: K(0.5),
    },
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  });
  const a = makeAnim(cfg);
  runFor(a, 0.1);
  chk(
    'startFrame=0.5 × 8 帧 = 4（帧号偏移，不是 floor(0.5)=0）',
    a.getSnapshot().particles[0].uvFrame === 4,
    `frame=${a.getSnapshot().particles[0].uvFrame}`
  );
  const cfgFps = JSON.parse(JSON.stringify(cfg));
  cfgFps.name = 'uv_start_fps';
  cfgFps.uv.timeMode = 2;
  cfgFps.uv.fps = 10;
  cfgFps.uv.startFrame = K(0.25); // 2 帧
  const af = makeAnim(cfgFps);
  runFor(af, 0.05); // age 0.05 ⇒ +0 帧
  chk(
    'FPS 模式 startFrame=0.25 × 8 = 2 帧 + floor(0.05×10)=0 ⇒ 2',
    af.getSnapshot().particles[0].uvFrame === 2,
    `frame=${af.getSnapshot().particles[0].uvFrame}`
  );
}

/* ── ⑤ Emission.rateOverTime 非恒定模式 ── */
{
  console.log(
    '\n[5] Emission.rateOverTime Curve / TwoConstants / 循环与非循环'
  );
  const curveCfg = makeBase('rate_curve', {
    cycleSec: 2,
    looping: true,
    maxNumParticles: 100,
    startLifetime: K(10),
    emission: {
      rateOverTime: C1(2, [
        [0, 0],
        [1, 1],
      ]),
      bursts: [],
    },
  });
  const aC = makeAnim(curveCfg);
  runFor(aC, 2, 1 / 60);
  const pc = (aC as any).particles;
  chk(
    'Curve 0→2/s over 2s（循环）：∫=2 ⇒ 约 2 颗（旧 t=0 常量=0 颗）',
    pc.length >= 1 && pc.length <= 3,
    `count=${pc.length}`
  );
  const births = pc
    .map((p: any) => p.birthTime)
    .sort((a: number, b: number) => a - b);
  chk(
    'Curve 发射发生在周期后段（rate 随时间增大，非全在 t=0）',
    births.length >= 1 && births[births.length - 1] > 1.2,
    `births=${births.map((x: number) => x.toFixed(2)).join(',')}`
  );
  runFor(aC, 2, 1 / 60);
  const pc2 = (aC as any).particles;
  chk(
    '循环第二周期 Curve 重新从 0 起算（累计约 4 颗）',
    pc2.length >= 3 && pc2.length <= 5,
    `count=${pc2.length}`
  );

  const nonLoop = makeBase('rate_nonloop', {
    cycleSec: 2,
    looping: false,
    maxNumParticles: 100,
    startLifetime: K(10),
    emission: {
      rateOverTime: C1(2, [
        [0, 0],
        [1, 1],
      ]),
      bursts: [],
    },
  });
  const aN = makeAnim(nonLoop);
  runFor(aN, 2, 1 / 60);
  const n2 = (aN as any).particles.length;
  runFor(aN, 2, 1 / 60);
  chk(
    '非循环 Curve：第 1 周期后不再发射',
    n2 >= 1 && n2 <= 3 && (aN as any).particles.length === n2,
    `n2=${n2} n4=${(aN as any).particles.length}`
  );

  const tcCfg = (name: string, seed: number) =>
    makeBase(name, {
      randomSeed: seed,
      autoRandomSeed: false,
      cycleSec: 10,
      looping: false,
      maxNumParticles: 100,
      startLifetime: K(10),
      emission: { rateOverTime: TC(20, 10), bursts: [] },
    });
  const a1 = makeAnim(tcCfg('tcA', 7));
  const a2 = makeAnim(tcCfg('tcB_different_name', 7));
  runFor(a1, 0.5, 1 / 60);
  runFor(a2, 0.5, 1 / 60);
  const t1 = (a1 as any).particles;
  const t2 = (a2 as any).particles;
  chk(
    'TwoConstants rate：同 seed 不同 name 发射轨迹一致，且速率在 [10,20]/s 内',
    t1.length >= 4 &&
      t1.length <= 11 &&
      t1.length === t2.length &&
      t1.every((p: any, i: number) => near(p.birthTime, t2[i].birthTime, 1e-9)),
    `n=${t1.length}/${t2.length}`
  );
  const tc2Cfg = (name: string) =>
    makeBase(name, {
      randomSeed: 11,
      autoRandomSeed: false,
      cycleSec: 1,
      looping: false,
      maxNumParticles: 100,
      startLifetime: K(10),
      emission: {
        rateOverTime: C2(
          2,
          [
            [0, 1],
            [1, 1],
          ],
          [
            [0, 0.5],
            [1, 0.5],
          ]
        ),
        bursts: [],
      },
    });
  const tc2A = makeAnim(tc2Cfg('rate2curvesA'));
  const tc2B = makeAnim(tc2Cfg('rate2curvesB_longer_name'));
  runFor(tc2A, 1, 1 / 60);
  runFor(tc2B, 1, 1 / 60);
  const q2a = (tc2A as any).particles;
  const q2b = (tc2B as any).particles;
  chk(
    'TwoCurves rate：rate 在 1..2/s 之间，同 seed 不同 name 发射时刻一致',
    q2a.length >= 1 &&
      q2a.length <= 3 &&
      q2a.length === q2b.length &&
      q2a.every((p: any, i: number) =>
        near(p.birthTime, q2b[i].birthTime, 1e-9)
      ),
    `n=${q2a.length}/${q2b.length}`
  );
  const aLow = makeAnim(
    makeBase('tcLow', {
      randomSeed: 7,
      autoRandomSeed: false,
      cycleSec: 10,
      looping: false,
      maxNumParticles: 100,
      startLifetime: K(10),
      emission: { rateOverTime: TC(10, 10), bursts: [] },
    })
  );
  runFor(aLow, 0.5, 1 / 60);
  chk(
    'TwoConstants 随机化不是恒取 a（次数与恒定 10/s 不同或等于值落在区间内）',
    (aLow as any).particles.length >= 4 && (aLow as any).particles.length <= 6,
    `low=${(aLow as any).particles.length} tc=${t1.length}`
  );
}

/* ── ⑥ Noise strength / positionAmount 曲线 ── */
{
  console.log('\n[6] Noise.strength 曲线 / positionAmount TwoConstants');
  const nCfg = (name: string, over: any = {}) =>
    makeBase(name, {
      startLifetime: K(1),
      startSpeed: K(0),
      maxNumParticles: 1,
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      noise: {
        enabled: true,
        strength: 2,
        frequency: 0.5,
        damping: false,
        quality: 2,
        positionAmount: 1,
        gain: 1,
        ...over,
      },
    });
  const constA = makeAnim(nCfg('nz_const', { strength: 2 }));
  const curveA = makeAnim(
    nCfg('nz_curve', {
      strength: 2,
      strengthCurve: C1(2, [
        [0, 0],
        [1, 1],
      ]),
    })
  );
  runFor(constA, 0.5);
  runFor(curveA, 0.5);
  const dc = Math.hypot(
    (constA as any).particles[0].x,
    (constA as any).particles[0].y
  );
  const dcv = Math.hypot(
    (curveA as any).particles[0].x,
    (curveA as any).particles[0].y
  );
  chk(
    'strengthCurve（0→2 随寿命）产生非零位移且不同于常量 2',
    dcv > 1e-4 && Math.abs(dcv - dc) > 1e-4,
    `const=${dc.toFixed(5)} curve=${dcv.toFixed(5)}`
  );
  const pConst = makeAnim(nCfg('nz_pa0', { positionAmount: 0 }));
  const pTc = makeAnim(
    nCfg('nz_paTC', { positionAmount: 0, positionAmountCurve: TC(2, 0) })
  );
  const pTc2 = makeAnim(
    nCfg('nz_paTC', { positionAmount: 0, positionAmountCurve: TC(2, 0) })
  );
  runFor(pConst, 0.2);
  runFor(pTc, 0.2);
  runFor(pTc2, 0.2);
  const d0 = Math.hypot(
    (pConst as any).particles[0].x,
    (pConst as any).particles[0].y
  );
  const d1 = Math.hypot(
    (pTc as any).particles[0].x,
    (pTc as any).particles[0].y
  );
  const d2 = Math.hypot(
    (pTc2 as any).particles[0].x,
    (pTc2 as any).particles[0].y
  );
  chk(
    'positionAmountCurve TwoConstants 生效、非零且确定性（同配置两次一致）',
    d0 < 1e-9 && d1 > 1e-4 && near(d1, d2, 1e-9),
    `const=${d0.toFixed(6)} tc=${d1.toFixed(6)}/${d2.toFixed(6)}`
  );

  // S1: separateAxes decoded constants (strengthY/Z) and Y/Z-only curves.
  const sepC = makeAnim(
    nCfg('nz_sep_c', {
      strength: 2,
      separateAxes: true,
      strengthY: 0,
      strengthZ: 2,
    })
  );
  runFor(sepC, 0.4);
  const scp = (sepC as any).particles[0];
  chk(
    'separateAxes 常量 strengthY=0 ⇒ y 位移为 0（x 仍受 strength 推力）',
    Math.abs(scp.y) < 1e-6 && Math.abs(scp.x) > 1e-4,
    `x=${scp.x.toFixed(5)} y=${scp.y.toFixed(5)}`
  );

  const yOnly = makeAnim(
    nCfg('nz_sep_ycurve', {
      strength: 0,
      separateAxes: true,
      strengthY: 0,
      strengthZ: 0,
      strengthYCurve: C1(1.5, [
        [0, 1],
        [1, 1],
      ]),
    })
  );
  runFor(yOnly, 0.4);
  const yp = (yOnly as any).particles[0];
  chk(
    'separateAxes 仅 Y 曲线（无 strengthCurve）：Y 轴采样曲线产生位移、X 为 0',
    Math.abs(yp.y) > 1e-4 && Math.abs(yp.x) < 1e-6,
    `x=${yp.x.toFixed(6)} y=${yp.y.toFixed(5)}`
  );

  const zCfg = nCfg('nz_sep_zcurve', {
    strength: 0,
    separateAxes: true,
    strengthY: 0,
    strengthZ: 0,
    strengthZCurve: C1(1.5, [
      [0, 1],
      [1, 1],
    ]),
  });
  zCfg.nodeQuat = [0, 0, 0, 1];
  zCfg.velocity = { enabled: true, x: K(8), y: K(0), speedModifier: 1 };
  const zOnly = makeAnim(zCfg);
  runFor(zOnly, 0.4);
  const zp = (zOnly as any).particles[0];
  const zsnap = zOnly.getSnapshot().particles[0];
  const zNoCfg = JSON.parse(JSON.stringify(zCfg));
  zNoCfg.name = 'nz_sep_zcurve_ctrl';
  delete zNoCfg.noise.strengthZCurve;
  const zNo = makeAnim(zNoCfg);
  runFor(zNo, 0.4);
  const zNoSnap = zNo.getSnapshot().particles[0];
  chk(
    'separateAxes 仅 Z 曲线 + nodeQuat：Z 曲线导致 world z 位移（无曲线对照 z=0）',
    !!zp &&
      Math.abs(zsnap.z) > 1e-4 &&
      near(zsnap.x, 3.2, 0.05) &&
      Math.abs(zsnap.y) < 1e-5 &&
      Math.abs(zNoSnap.z) < 1e-9,
    `z=${zsnap.z.toFixed(6)} ctrlZ=${zNoSnap.z.toFixed(6)} x=${zsnap.x.toFixed(
      3
    )}`
  );
}

/* ── ⑦ LimitVelocity.magnitude 按年龄采样 ── */
{
  console.log('\n[7] LimitVelocity.magnitude 曲线按粒子 pr 采样');
  const cfg = makeBase('clamp_curve', {
    startLifetime: K(2),
    startSpeed: K(20),
    maxNumParticles: 1,
    clamp: {
      enabled: true,
      dampen: 1,
      magnitude: C1(20, [
        [0, 1],
        [1, 0],
      ]),
      multiplyDragByParticleSize: true,
    },
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  });
  const a = makeAnim(cfg);
  runFor(a, 0.1);
  const v0 = Math.abs(a.getSnapshot().particles[0].vx);
  runFor(a, 1.8); // t≈1.9
  const vLate = Math.abs(a.getSnapshot().particles[0].vx);
  chk(
    'magnitude 20→0：早期 v≈20，末段 v≈1（旧出生固定 20）',
    v0 > 18 && vLate < 3,
    `v0=${v0.toFixed(3)} vLate=${vLate.toFixed(3)}`
  );
}

/* ── ⑧ Main startSpeed / startLifetime 发射时刻曲线 ── */
{
  console.log('\n[8] Main startSpeed/startLifetime 曲线按发射相位求值');
  const cfg = makeBase('main_speed', {
    cycleSec: 2,
    looping: false,
    startDelay: 0.5,
    maxNumParticles: 100,
    startLifetime: K(5),
    startSpeed: C1(10, [
      [0, 0],
      [1, 1],
    ]),
    emission: { rateOverTime: K(10), bursts: [] },
  });
  const a = makeAnim(cfg);
  runFor(a, 2.3, 0.02); // delay .5 + cycle 2 = 2.5
  const ps = (a as any).particles;
  const early = ps
    .slice()
    .sort((x: any, y: any) => x.birthTime - y.birthTime)[0];
  const late = ps.slice().sort((x: any, y: any) => x.birthTime - y.birthTime)[
    ps.length - 1
  ];
  chk(
    'startSpeed 曲线随发射时刻升高（晚出生 vx > 早出生；旧全为 0）',
    !!early && !!late && late.vx - early.vx > 6,
    early && late
      ? `early=${early.vx.toFixed(2)}@${early.birthTime.toFixed(
          2
        )} late=${late.vx.toFixed(2)}@${late.birthTime.toFixed(2)}`
      : 'no particles'
  );
  const lCfg = makeBase('main_life', {
    cycleSec: 2,
    looping: false,
    startDelay: 0,
    maxNumParticles: 100,
    startSpeed: K(0),
    startLifetime: C1(2, [
      [0, 0.5],
      [1, 1.5],
    ]),
    emission: { rateOverTime: K(10), bursts: [] },
  });
  const al = makeAnim(lCfg);
  runFor(al, 1.8, 0.02);
  const pl = (al as any).particles;
  const earlyL = pl
    .slice()
    .sort((x: any, y: any) => x.birthTime - y.birthTime)[0];
  const lateL = pl.slice().sort((x: any, y: any) => x.birthTime - y.birthTime)[
    pl.length - 1
  ];
  chk(
    'startLifetime 曲线在发射时求值（晚出生寿命 1→3s 更长）',
    !!earlyL && !!lateL && lateL.life - earlyL.life > 1,
    earlyL && lateL
      ? `early=${earlyL.life.toFixed(2)}@${earlyL.birthTime.toFixed(
          2
        )} late=${lateL.life.toFixed(2)}@${lateL.birthTime.toFixed(2)}`
      : 'no particles'
  );
}

/* ── ⑨ Dissolve + Trail 独立材质 mask02/raodong ── */
{
  console.log('\n[9] Dissolve shader + Trail 独立材质 _mask02/raodong');
  const dissCfg = makeBase('diss', {
    blend: 'add',
    startLifetime: K(1),
    maxNumParticles: 1,
    dissolve: {
      textureFileName: 'FX_ZC_Noise01.png',
      rongjie: 0.1,
      edgeWidth: -0.08,
      ruanying: 1,
      alpha: 0.8,
      mainColor: [2, 2, 2, 1],
      edgeColor: [4.7, 3.6, 7.1, 0.75],
      rongjieUvScale: [0.5, 0.5],
      rongjieUvOffset: [0.1, 0.2],
    },
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  });
  const dissTex = new THREE.Texture();
  const ad = makeAnim(dissCfg, new THREE.Texture(), [
    null,
    undefined,
    0,
    null,
    null,
    null,
    null,
    dissTex,
  ]);
  runFor(ad, 0.05);
  const dm = ad.mesh.material;
  const dattr = ad.geometry.getAttribute('aDissolveUv');
  chk(
    'dissolve uniforms 接线（uDissolve/uRjMap/颜色/阈值/Alpha/UV）',
    dm.uniforms.uDissolve.value === 1 &&
      dm.uniforms.uRjMap.value === dissTex &&
      near(dm.uniforms.uRjRongjie.value, 0.1) &&
      near(dm.uniforms.uRjEdgeWidth.value, -0.08) &&
      near(dm.uniforms.uRjRuanying.value, 1) &&
      near(dm.uniforms.uRjAlpha.value, 0.8) &&
      dm.uniforms.uRjMainColor.value.x === 2 &&
      dm.uniforms.uRjEdgeColor.value.w === 0.75 &&
      dm.blendSrc === THREE.OneFactor &&
      dm.blendDst === THREE.OneFactor
  );
  const dvals = dattr ? (dattr.array as Float32Array) : new Float32Array();
  chk(
    'dissolve UV = baseUv × _Rongjie_tietu_ST + offset（顶点 0 = (0.1,0.2)）',
    !!dattr && near(dvals[0], 0.1, 1e-4) && near(dvals[1], 0.2, 1e-4),
    `uv0=(${dvals[0]},${dvals[1]})`
  );
  const dfs = dm.fragmentShader as string;
  chk(
    'dissolve 片元含阈值/2.01/软边/边缘混合/alpha 公式与 _add 预乘分支',
    /uRjMap/.test(dfs) &&
      /2\.01/.test(dfs) &&
      /rjSmoothIn/.test(dfs) &&
      /rjRgb \* rjA \* fade/.test(dfs) &&
      /vec4\(rjRgb, rjA \* fade\)/.test(dfs) &&
      /uRjMainColor/.test(dfs) &&
      /uRjEdgeColor/.test(dfs)
  );
  const normalCfg = Object.assign({}, dissCfg, { blend: 'normal' });
  const an = makeAnim(normalCfg, new THREE.Texture(), [
    null,
    undefined,
    0,
    null,
    null,
    null,
    null,
    dissTex,
  ]);
  chk(
    'normal dissolve 不设 One/One 混合',
    an.mesh.material.blending !== THREE.CustomBlending
  );
  const wrapCfg = JSON.parse(JSON.stringify(dissCfg));
  wrapCfg.name = 'diss_wrap';
  wrapCfg.uv.wrap = 'clamp';
  wrapCfg.dissolveWrap = 'repeat';
  const wrapTex = new THREE.Texture();
  new ParticleAnimator(
    wrapCfg,
    new THREE.Texture(),
    null,
    undefined,
    0,
    null,
    null,
    null,
    null,
    wrapTex
  );
  chk(
    'dissolveWrap="repeat" 覆盖主材质 uv.wrap=clamp（贴图 RepeatWrapping）',
    wrapTex.wrapS === THREE.RepeatWrapping &&
      wrapTex.wrapT === THREE.RepeatWrapping
  );

  const trailCfg = makeBase('trail_mask02', {
    startLifetime: K(5),
    startSize: K(2),
    maxNumParticles: 1,
    customData: { enabled: true, offon: 0, curve: K(0.25) },
    velocity: { enabled: true, x: K(10), y: K(0), speedModifier: 1 },
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    trail: {
      enabled: true,
      lifetime: 0.5,
      minVertexDistance: 0,
      width: K(1),
      textureMode: 0,
      colorOverTrailAlpha: [],
      colorOverLifetimeAlpha: [],
      maxPoints: 8,
      textureFileName: 'trail.png',
      blend: 'add',
      textureUvScale: [1, 1],
      textureUvOffset: [0, 0],
      maskUvScale: [1, 1],
      maskUvOffset: [0, 0],
      mask02FileName: 'trailM02.png',
      mask02UvScale: [0.5, 2],
      mask02UvOffset: [0.1, 0.2],
      mask02DriftX: 2,
      mask02DriftY: 0,
      raodong: {
        uvScale: [0.2, 1.3],
        uvOffset: [0, 0],
        drift: [0, -0.03],
        strength: 0.1,
        rotater: 0.5,
        quse: 0,
        power: 1,
      },
    },
    renderer: { renderMode: 5, alignment: 2, pivot: [0, 0, 0] },
  });
  const trailTex = new THREE.Texture();
  const trailMask02 = new THREE.Texture();
  const trailRd = new THREE.Texture();
  const at = makeAnim(trailCfg, trailTex, [
    null,
    undefined,
    0,
    null,
    trailTex,
    null,
    null,
    null,
    trailMask02,
    trailRd,
  ]);
  GLOBAL_T = 4;
  for (let i = 0; i < 4; i++) at.update(0.1);
  const tm = Array.isArray(at.mesh.material)
    ? at.mesh.material[1]
    : at.mesh.material;
  const mainM = Array.isArray(at.mesh.material)
    ? at.mesh.material[0]
    : at.mesh.material;
  chk(
    'Trail 独立材质：mask02/raodong uniform 独立接线（主材质关闭）',
    tm.uniforms.uMask02.value === trailMask02 &&
      tm.uniforms.uHasMask02.value === 1 &&
      tm.uniforms.uRdMap.value === trailRd &&
      tm.uniforms.uRdMode.value === 1 &&
      near(tm.uniforms.uRdStrength.value, 0.1) &&
      mainM.uniforms.uHasMask02.value === 0 &&
      mainM.uniforms.uRdMode.value === 0
  );
  const g = at.geometry;
  const grp = g.groups.find((x: any) => x.materialIndex === 1);
  const m02 = g.getAttribute('aMask02Uv');
  const rdA = g.getAttribute('aRd');
  const uvs = g.getAttribute('uv').array as Float32Array;
  const m02a = m02.array as Float32Array;
  let trailM02Ok = !!grp && !!m02 && !!rdA && grp.count > 0;
  if (trailM02Ok) {
    const i0 = grp.start;
    const baseU = uvs[i0 * 2];
    // first vertex uv is (0,0) base transformed identity
    const expU = (baseU + 2 * GLOBAL_T) * 0.5 + 0.1;
    const expV = (uvs[i0 * 2 + 1] + 0) * 2 + 0.2;
    trailM02Ok =
      near(m02a[i0 * 2], expU, 1e-4) &&
      near(m02a[i0 * 2 + 1], expV, 1e-4) &&
      Math.abs((rdA.array as Float32Array)[i0 * 4] - uvs[i0 * 2]) < 1e-4;
  }
  chk(
    'Trail 顶点 aMask02Uv 用 trail 自身 ST/漂移（全局时间），aRd baseUv 同步',
    trailM02Ok,
    trailM02Ok ? `m02=(${m02a[0].toFixed(4)},${m02a[1].toFixed(4)})` : 'bad'
  );
  // S3: main has no raodong; trail-only raodong material + customData must still
  // propagate customData.x into aRd.z (previously gate checked main raodongOn).
  let weightOk = !!grp && !!rdA && grp.count > 0;
  if (weightOk) {
    const rda = rdA.array as Float32Array;
    for (let i = 0; i < grp.count; i++) {
      if (!near(rda[(grp.start + i) * 4 + 2], 0.25, 1e-6)) {
        weightOk = false;
        break;
      }
    }
  }
  chk('仅 trail 材质有 raodong 时 aRd.z = customData.x（0.25）', weightOk);

  // S4: non-split trail (shares main material) fills aMask02Uv / aDissolveUv
  // from raw base UV with the main material's ST/drift (no attribute reuse).
  const sharedCfg = makeBase('trail_shared_aux', {
    startLifetime: K(5),
    startSize: K(2),
    maxNumParticles: 1,
    mask02FileName: 'm02.png',
    mask02UvScale: [0.5, 2],
    mask02UvOffset: [0.1, 0.2],
    mask02DriftX: 2,
    dissolve: {
      rongjie: 0,
      edgeWidth: -0.08,
      ruanying: 1,
      alpha: 1,
      mainColor: [1, 1, 1, 1],
      edgeColor: [1, 1, 1, 1],
      rongjieUvScale: [0.25, 0.5],
      rongjieUvOffset: [0.05, 0.15],
    },
    velocity: { enabled: true, x: K(10), y: K(0), speedModifier: 1 },
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    trail: {
      enabled: true,
      lifetime: 0.5,
      minVertexDistance: 0,
      width: K(1),
      textureMode: 0,
      colorOverTrailAlpha: [],
      colorOverLifetimeAlpha: [],
      maxPoints: 8,
    },
    renderer: { renderMode: 5, alignment: 2, pivot: [0, 0, 0] },
  });
  const sharedTex = new THREE.Texture();
  const sharedM02 = new THREE.Texture();
  const sharedDiss = new THREE.Texture();
  GLOBAL_T = 4;
  const ash: any = new ParticleAnimator(
    sharedCfg,
    sharedTex,
    null,
    undefined,
    0,
    null,
    null,
    null,
    sharedM02,
    sharedDiss
  );
  for (let i = 0; i < 5; i++) ash.update(0.1);
  const sg = ash.geometry;
  const sm02 = sg.getAttribute('aMask02Uv')?.array as Float32Array;
  const sda = sg.getAttribute('aDissolveUv')?.array as Float32Array;
  const suv = sg.getAttribute('uv')?.array as Float32Array;
  const sN = sg.drawRange.count;
  let sharedOk = !!sm02 && !!sda && sN > 0;
  if (sharedOk) {
    // RenderMode=None(5) => every written vertex belongs to the trail.
    for (let i = 0; i < sN; i++) {
      const baseU = suv[i * 2]; // Stretch mode => raw u == uv
      const baseV = suv[i * 2 + 1];
      const expM02U = (baseU + 2 * GLOBAL_T) * 0.5 + 0.1;
      const expM02V = (baseV + 0) * 2 + 0.2;
      const expDU = baseU * 0.25 + 0.05;
      const expDV = baseV * 0.5 + 0.15;
      if (
        !near(sm02[i * 2], expM02U, 1e-4) ||
        !near(sm02[i * 2 + 1], expM02V, 1e-4) ||
        !near(sda[i * 2], expDU, 1e-4) ||
        !near(sda[i * 2 + 1], expDV, 1e-4)
      ) {
        sharedOk = false;
        break;
      }
    }
  }
  chk(
    '非独立 trail（共享主材质）补齐 aMask02Uv / aDissolveUv（按原始 baseUV×ST）',
    sharedOk,
    sharedOk ? `n=${sN}` : 'mismatch or missing attr'
  );
}

/* ── ⑩ 全局 _Time.y 与 Trail Tile 世界距离（含 unitScale） ── */
{
  console.log('\n[10] 全局 _Time.y 漂移 + Trail Tile Unity 世界距离');
  GLOBAL_T = 10;
  const uvCfg = makeBase('global_t', {
    startLifetime: K(5),
    maxNumParticles: 1,
    uv: {
      enabled: false,
      tilesX: 1,
      tilesY: 1,
      cycles: 1,
      animationType: 0,
      frameOverTime: null,
      driftX: -0.01,
      driftY: 0,
      wrap: 'repeat',
    },
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  });
  const ag = makeAnim(uvCfg);
  runFor(ag, 1);
  const uvAttr = ag.geometry.getAttribute('uv').array as Float32Array;
  chk(
    'uvOffset 与顶点 u 用全局 _Time.y=10（systemTime=1），非 systemTime',
    near(ag.getSnapshot().uvOffset.u, -0.1, 1e-9) &&
      near(uvAttr[0], -0.1, 1e-4) &&
      near(ag.getSnapshot().systemTime, 1, 1e-9),
    `uv0=${uvAttr[0]} offset=${ag.getSnapshot().uvOffset.u} t=${
      ag.getSnapshot().systemTime
    }`
  );
  ag.restart(false);
  runFor(ag, 0.1);
  chk(
    'restart() 复位 systemTime 但全局 _Time.y 漂移不回零',
    near(ag.getSnapshot().uvOffset.u, -0.1, 1e-9) &&
      near(ag.getSnapshot().systemTime, 0.1, 1e-6)
  );
  GLOBAL_T = 4;

  const tileCfg = (unitScale: number) =>
    makeBase('tile_world', {
      unitScale,
      localScale: 1,
      startLifetime: K(5),
      startSize: K(2),
      maxNumParticles: 1,
      velocity: { enabled: true, x: K(10), y: K(0), speedModifier: 1 },
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      trail: {
        enabled: true,
        lifetime: 1,
        minVertexDistance: 0,
        width: K(1),
        textureMode: 1,
        colorOverTrailAlpha: [],
        colorOverLifetimeAlpha: [],
        maxPoints: 8,
        textureFileName: 'tile.png',
        blend: 'add',
        textureUvScale: [1, 1],
        textureUvOffset: [0.25, 0],
        maskUvScale: [1, 1],
        maskUvOffset: [0, 0],
      },
      renderer: { renderMode: 5, alignment: 2, pivot: [0, 0, 0] },
    });
  const at1 = makeAnim(tileCfg(1), new THREE.Texture());
  const at2 = makeAnim(tileCfg(2), new THREE.Texture());
  runFor(at1, 0.1, 0.1);
  runFor(at2, 0.1, 0.1);
  const uArr = (at: any): number[] => {
    const g = at.geometry;
    const grp = g.groups.find((x: any) => x.materialIndex === 1);
    if (!grp) return [];
    const uv = g.getAttribute('uv').array as Float32Array;
    const out: number[] = [];
    for (let i = 0; i < grp.count; i++) out.push(uv[(grp.start + i) * 2]);
    return out;
  };
  const u1 = uArr(at1);
  const u2 = uArr(at2);
  const inc1 = Math.max(...u1) - Math.min(...u1);
  const inc2 = Math.max(...u2) - Math.min(...u2);
  // unitScale=1: world step = velocity 10*1*1*0.1 = 1; unity dist=1/(1*37.5);
  // unitScale=2: world step = 2; unity dist=2/(2*37.5)=1/37.5 → same UV increment!
  chk(
    'Trail Tile u 按 Unity 世界距离：unitScale 1 与 2 同设计速度 ⇒ UV 增量一致（≈1/37.5）',
    inc1 > 0.02 && near(inc1, 1 / 37.5, 0.002) && near(inc2, inc1, 0.002),
    `inc1=${inc1.toFixed(5)} inc2=${inc2.toFixed(5)}`
  );
}

console.log('\n──────────────────────────────────────────────────────────────');
console.log(`结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
