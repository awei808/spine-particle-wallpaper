/**
 * 122 · 回归：P0 粒子模块补全（2026-12-21）
 *
 *   ① Color over Lifetime RGB 梯度（Color/Gradient/TwoColors/TwoGradients/RandomColor）：
 *      逐粒子按寿命/固定抽签乘进 startColor；`enabled=false` 时不乘 RGB；
 *   ② gravityModifier 的 MinMaxCurve（TwoConstants / Curve / TwoCurves）：MainModule
 *      曲线按**系统归一化时间**（cycleSec）求值，逐粒子固定随机系数；旧常量路径逐位不变；
 *   ③ startDelay 的 MinMaxCurve（TwoConstants）：每次起播抽一次随机延时。
 *
 * 用法：`npx ts-node --transpile-only _regress/122_回归_粒子P0修正.ts`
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
const { ParticleAnimator } = require(path.join(
  ROOT,
  'src',
  'animator',
  'ParticleAnimator'
));

let pass = 0;
let fail = 0;
function chk(label: string, cond: boolean, detail?: string) {
  if (cond) pass++;
  else fail++;
  console.log(
    `   [${cond ? 'OK  ' : '✗!  '}] ${label}${detail ? '   ' + detail : ''}`
  );
}
const near = (a: number, b: number, eps = 1e-3) => Math.abs(a - b) <= eps;
const K = (a: number) => ({ mode: 0, a, b: a });

function makeBase(over: any = {}): any {
  const c: any = {
    type: 'particle',
    name: 't122',
    textureFileName: 'FX_cf_aixin02.png',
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
    maxNumParticles: 8,
    prewarm: false,
    looping: true,
    autoplay: true,
    startLifetime: K(10),
    startSpeed: K(0),
    startSize: K(100),
    startSizeY: K(100),
    startSizeZ: K(1),
    size3D: false,
    startRotation: K(0),
    rotationEnabled: false,
    rotationCurve: K(0),
    velocity: { enabled: false, x: K(0), y: K(0), speedModifier: 1 },
    sizeModule: { enabled: false, curve: K(1) },
    colorModule: {
      enabled: false,
      alphaKeys: [],
      alphaSource: 'constant',
    },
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
  Object.assign(c, over);
  return c;
}

function run(c: any, seconds: number, dt = 1 / 60): any {
  const a: any = new ParticleAnimator(c, new THREE.Texture());
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) a.update(dt);
  return a;
}

console.log('='.repeat(78));
console.log(
  '122 · P0 粒子模块补全（Color RGB / Gravity curve / StartDelay curve）'
);
console.log('='.repeat(78));

/* ── ① Color over Lifetime RGB ── */
{
  const baseCol = {
    enabled: true,
    alphaKeys: [
      [0, 1],
      [1, 1],
    ],
    alphaSource: 'colorModule',
    colorKeys: [
      [0, [1, 0, 0]],
      [1, [0, 0, 1]],
    ],
  };
  const c = makeBase({
    colorModule: baseCol,
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  });
  const a = run(c, 5.0);
  const scs = a.startColAttr.array as Float32Array;
  chk(
    'Gradient 模式 1：t=0.5 时 RGB = (0.5, 0, 0.5)（半寿命采样）',
    near(scs[0], 0.5, 0.03) && near(scs[1], 0, 1e-3) && near(scs[2], 0.5, 0.03),
    `rgb=(${scs[0].toFixed(3)},${scs[1].toFixed(3)},${scs[2].toFixed(3)})`
  );

  const cDisabled = makeBase({
    colorModule: { ...baseCol, enabled: false, alphaSource: 'disabled' },
  });
  const a2 = run(cDisabled, 5.0);
  const scs2 = a2.startColAttr.array as Float32Array;
  chk(
    'ColorModule.enabled=false ⇒ 不乘 RGB（保持 startColor）',
    near(scs2[0], 1, 1e-6) && near(scs2[1], 1, 1e-6) && near(scs2[2], 1, 1e-6),
    `rgb=(${scs2[0].toFixed(3)},${scs2[1].toFixed(3)},${scs2[2].toFixed(3)})`
  );

  // TwoGradients（mode=3）：max 红 / min 蓝，逐粒子按同一抽签系数插值；
  // alpha max=1 / min=0.25，用来验证 RGB 与 alpha 共用 MIX_ALPHA 系数。
  const c3 = makeBase({
    maxNumParticles: 32,
    emission: {
      rateOverTime: K(0),
      bursts: [{ time: 0, count: K(32) }],
    },
    colorModule: {
      enabled: true,
      alphaKeys: [
        [0, 1],
        [1, 1],
      ],
      alphaSource: 'colorModule',
      colorKeys: [
        [0, [1, 0, 0]],
        [1, [1, 0, 0]],
      ],
      colorKeysMin: [
        [0, [0, 0, 1]],
        [1, [0, 0, 1]],
      ],
      colorMix: true,
      alphaKeysMin: [
        [0, 0.25],
        [1, 0.25],
      ],
      alphaMix: true,
    },
  });
  const a3 = run(c3, 1 / 60);
  const scs3 = a3.startColAttr.array as Float32Array;
  const als3 = a3.alphaAttr.array as Float32Array;
  let mixOk = 0;
  let mixVals = 0;
  let mixBad = 0;
  let sameMixOk = 0;
  for (let i = 0; i < 32; i++) {
    const r = scs3[i * 6 * 4 + 0];
    const g = scs3[i * 6 * 4 + 1];
    const b = scs3[i * 6 * 4 + 2];
    const alpha = als3[i * 6];
    if (
      near(r + b, 1, 1e-4) &&
      near(g, 0, 1e-4) &&
      r >= -1e-4 &&
      r <= 1 + 1e-4
    ) {
      mixOk++;
      if (r > 1e-4 && r < 1 - 1e-4) mixVals++;
      // mix 由 b 反推：max r=1,b=0 → min r=0,b=1；alpha = 1 - 0.75*mix
      if (near(alpha, 1 - 0.75 * b, 1e-4)) sameMixOk++;
    } else {
      mixBad++;
    }
  }
  chk(
    'TwoGradients（mode=3）：逐粒子在 max 红 ↔ min 蓝间线性插值（有中间值）',
    mixBad === 0 && mixOk === 32 && mixVals > 0,
    `ok=${mixOk} mid=${mixVals} bad=${mixBad}`
  );
  chk(
    'TwoGradients（mode=3）：RGB 与 alpha 共用同一逐粒子抽签系数',
    sameMixOk === 32,
    `sameMix=${sameMixOk}/32`
  );

  // mode=2 TwoColors：逐粒子二选一 max/min 常量色，RGB 与 alpha 同侧
  const cM2 = makeBase({
    maxNumParticles: 32,
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(32) }] },
    colorModule: {
      enabled: true,
      mode: 2,
      alphaSource: 'colorModule',
      alphaKeys: [
        [0, 1],
        [1, 1],
      ],
      alphaKeysMin: [
        [0, 0.25],
        [1, 0.25],
      ],
      alphaMix: true,
      colorKeys: [
        [0, [1, 0, 0]],
        [1, [1, 0, 0]],
      ],
      colorKeysMin: [
        [0, [0, 0, 1]],
        [1, [0, 0, 1]],
      ],
      colorMix: true,
    },
  });
  const aM2 = run(cM2, 1 / 60);
  const scsM2 = aM2.startColAttr.array as Float32Array;
  const alsM2 = aM2.alphaAttr.array as Float32Array;
  let m2Max = 0;
  let m2Min = 0;
  let m2Bad = 0;
  for (let i = 0; i < 32; i++) {
    const r = scsM2[i * 6 * 4 + 0];
    const g = scsM2[i * 6 * 4 + 1];
    const b = scsM2[i * 6 * 4 + 2];
    const alpha = alsM2[i * 6];
    const isMax =
      near(r, 1, 1e-4) &&
      near(g, 0, 1e-4) &&
      near(b, 0, 1e-4) &&
      near(alpha, 1, 1e-4);
    const isMin =
      near(r, 0, 1e-4) &&
      near(g, 0, 1e-4) &&
      near(b, 1, 1e-4) &&
      near(alpha, 0.25, 1e-4);
    if (isMax) m2Max++;
    else if (isMin) m2Min++;
    else m2Bad++;
  }
  chk(
    'TwoColors（mode=2）：逐粒子只取 max 红/a=1 或 min 蓝/a=0.25（同侧二选一）',
    m2Bad === 0 && m2Max > 0 && m2Min > 0,
    `max=${m2Max} min=${m2Min} bad=${m2Bad}`
  );

  // mode=4 RandomColor：出生固定随机梯度点，终生不变（与寿命无关）
  const cM4 = makeBase({
    maxNumParticles: 32,
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(32) }] },
    colorModule: {
      enabled: true,
      mode: 4,
      alphaSource: 'colorModule',
      alphaKeys: [
        [0, 1],
        [1, 1],
      ],
      colorKeys: [
        [0, [1, 0, 0]],
        [1, [0, 0, 1]],
      ],
    },
  });
  const aM4 = run(cM4, 1 / 60);
  const m4Before: number[][] = [];
  const scsM4a = aM4.startColAttr.array as Float32Array;
  for (let i = 0; i < 32; i++) {
    m4Before.push([
      scsM4a[i * 6 * 4 + 0],
      scsM4a[i * 6 * 4 + 1],
      scsM4a[i * 6 * 4 + 2],
    ]);
  }
  for (let k = 0; k < 300; k++) aM4.update(1 / 60);
  const scsM4b = aM4.startColAttr.array as Float32Array;
  let m4Const = 0;
  let m4Range = 0;
  let m4Bad = 0;
  for (let i = 0; i < 32; i++) {
    const r = scsM4a[i * 6 * 4 + 0];
    const g = scsM4a[i * 6 * 4 + 1];
    const b = scsM4a[i * 6 * 4 + 2];
    const r2 = scsM4b[i * 6 * 4 + 0];
    const b2 = scsM4b[i * 6 * 4 + 2];
    if (!near(r + b, 1, 1e-4) || !near(g, 0, 1e-4)) m4Bad++;
    if (near(r, r2, 1e-5) && near(b, b2, 1e-5)) m4Const++;
    else m4Bad++;
    if (r > 0.05 && r < 0.95) m4Range++;
  }
  chk(
    'RandomColor（mode=4）：出生时随机取梯度点且寿命 5s 内颜色不变',
    m4Bad === 0 && m4Const === 32 && m4Range > 0,
    `const=${m4Const}/32 range=${m4Range} bad=${m4Bad}`
  );

  // mode=0 Color：常量色恒定
  const cM0 = makeBase({
    colorModule: {
      enabled: true,
      mode: 0,
      alphaSource: 'colorModule',
      alphaKeys: [
        [0, 0.5],
        [1, 0.5],
      ],
      colorKeys: [
        [0, [0, 1, 0]],
        [1, [0, 1, 0]],
      ],
    },
  });
  const aM0 = run(cM0, 5);
  const scsM0 = aM0.startColAttr.array as Float32Array;
  chk(
    'Color（mode=0）：常量 RGB/a 在半寿命仍不变',
    near(scsM0[0], 0, 1e-4) &&
      near(scsM0[1], 1, 1e-4) &&
      near(scsM0[2], 0, 1e-4) &&
      near(aM0.alphaAttr.array[0], 0.5, 1e-4),
    `rgb=(${scsM0[0].toFixed(3)},${scsM0[1].toFixed(3)},${scsM0[2].toFixed(
      3
    )}) a=${aM0.alphaAttr.array[0].toFixed(3)}`
  );
}

/* ── ② gravityModifier MinMaxCurve（MainModule 系统归一化时间）── */
{
  const N = 16;
  const burstN = {
    rateOverTime: K(0),
    bursts: [{ time: 0, count: K(N) }],
  };
  const cfg0 = makeBase({
    name: 't122g',
    maxNumParticles: N,
    emission: burstN,
    gravityModifier: 0,
  });
  const cfgMax = makeBase({
    name: 't122g',
    maxNumParticles: N,
    emission: burstN,
    gravityModifier: 0.2,
  });
  const cfgCurve = makeBase({
    name: 't122g',
    maxNumParticles: N,
    emission: burstN,
    gravityModifier: 0.1,
    gravityModifierCurve: { mode: 3, a: 0.2, b: 0.0, keysA: [], keysB: [] },
  });
  const a0 = run(cfg0, 1.0);
  const aMax = run(cfgMax, 1.0);
  const aCurve = run(cfgCurve, 1.0);
  const s0 = a0.getSnapshot().particles;
  const sMax = aMax.getSnapshot().particles;
  const sCurve = aCurve.getSnapshot().particles;
  let between = 0;
  let interior = 0;
  let bad = 0;
  let yMin = Infinity;
  let yMax = -Infinity;
  for (let i = 0; i < N; i++) {
    const y0 = s0[i].y;
    const yM = sMax[i].y;
    const yC = sCurve[i].y;
    if (yC <= y0 + 1e-6 && yC >= yM - 1e-6) between++;
    else bad++;
    if (Math.abs(yC - y0) > 1e-4 && Math.abs(yC - yM) > 1e-4) interior++;
    if (yC < yMin) yMin = yC;
    if (yC > yMax) yMax = yC;
  }
  const span = s0[0].y - sMax[0].y;
  chk(
    'gravityModifierCurve TwoConstants(0..0.2)：逐粒子落在 [常量0, 常量0.2] 之间且离散',
    bad === 0 && between === N && interior > 0 && yMax - yMin > 0.4 * span,
    `between=${between} interior=${interior} span=${(yMax - yMin).toFixed(
      3
    )}/${span.toFixed(3)}`
  );

  // Asuna_S6 SubEmitter0/1: TwoConstants [1,3] (a=3, b=1) and [0,2] (a=0, b=2).
  // Each particle draws one constant at birth (independent of system time) and
  // keeps it for its lifetime; gravityModifier is only a mean reference.
  const cfgUnit = makeBase({
    name: 't122g',
    maxNumParticles: N,
    emission: burstN,
    gravityModifier: 1.0,
  });
  const yUnit = run(cfgUnit, 1.0).getSnapshot().particles[0].y;
  for (const [label, lo, hi] of [
    ['[1,3]', 1.0, 3.0],
    ['[0,2]', 0.0, 2.0],
  ] as Array<[string, number, number]>) {
    const mkRange = (withCurve: boolean) =>
      makeBase({
        name: 't122g',
        maxNumParticles: N,
        emission: burstN,
        gravityModifier: (lo + hi) / 2,
        ...(withCurve
          ? {
              gravityModifierCurve: {
                mode: 3,
                a: hi,
                b: lo,
                keysA: [],
                keysB: [],
              },
            }
          : {}),
      });
    const sHalf = run(mkRange(true), 0.5).getSnapshot().particles;
    const sFull = run(mkRange(true), 1.0).getSnapshot().particles;
    let inRange = 0;
    let interiorRange = 0;
    let ratioMin = Infinity;
    let ratioMax = -Infinity;
    let rMin = Infinity;
    let rMax = -Infinity;
    for (let i = 0; i < N; i++) {
      const r = sFull[i].y / yUnit;
      if (r >= lo - 1e-5 && r <= hi + 1e-5) inRange++;
      if (r > lo + 0.05 * (hi - lo) && r < hi - 0.05 * (hi - lo))
        interiorRange++;
      if (r < rMin) rMin = r;
      if (r > rMax) rMax = r;
      // one constant per particle: y(1s)/y(0.5s) is the same for every particle
      const ratio = sFull[i].y / sHalf[i].y;
      if (ratio < ratioMin) ratioMin = ratio;
      if (ratio > ratioMax) ratioMax = ratio;
    }
    const mean = (lo + hi) / 2;
    const sMean = run(mkRange(false), 1.0).getSnapshot().particles[0].y;
    chk(
      `gravityModifierCurve TwoConstants ${label}：逐粒子 [min,max] 随机常数、终生不变（均值仅参考）`,
      inRange === N &&
        interiorRange > 0 &&
        rMax - rMin > 0.4 * (hi - lo) &&
        ratioMax - ratioMin < 1e-6 &&
        near(sMean / yUnit, mean, 1e-6),
      `inRange=${inRange}/${N} span=${(rMax - rMin).toFixed(3)}/${(
        hi - lo
      ).toFixed(1)} ratioSpread=${(ratioMax - ratioMin).toExponential(
        2
      )} mean=${(sMean / yUnit).toFixed(3)}`
    );
  }

  const cfgFlat = makeBase({
    name: 't122g',
    maxNumParticles: N,
    emission: burstN,
    gravityModifier: 0.0,
    gravityModifierCurve: {
      mode: 1,
      a: 0.2,
      b: 0,
      keysA: [
        [0, 1],
        [1, 1],
      ],
      keysB: [],
    },
  });
  const sFlat = run(cfgFlat, 1.0).getSnapshot().particles;
  let flatOk = 0;
  for (let i = 0; i < N; i++) {
    if (near(sFlat[i].y, sMax[i].y, 1e-5)) flatOk++;
  }
  chk(
    'gravityModifierCurve mode=1 常曲线 0.2 与数值 0.2 逐粒子一致',
    flatOk === N,
    `ok=${flatOk}/${N}`
  );

  // mode=1 曲线按系统归一化时间衰减：cycleSec=2，跑 1s 到归一化 0.5
  const cfgDecay = makeBase({
    name: 't122g',
    cycleSec: 2,
    maxNumParticles: N,
    emission: burstN,
    gravityModifierCurve: {
      mode: 1,
      a: 0.2,
      b: 0,
      keysA: [
        [0, 1],
        [1, 0],
      ],
      keysB: [],
    },
  });
  const sDecay = run(cfgDecay, 1.0).getSnapshot().particles;
  let decayOk = 0;
  for (let i = 0; i < N; i++) {
    if (sDecay[i].y > sMax[i].y + 0.05 && sDecay[i].y < s0[i].y) decayOk++;
  }
  chk(
    'gravityModifierCurve mode=1 按系统归一化时间（cycleSec=2, t=0.5）求值',
    decayOk === N,
    `ok=${decayOk}/${N} yDecay=${sDecay[0].y.toFixed(
      4
    )} yMax=${sMax[0].y.toFixed(4)}`
  );

  // Unity 实测口径：MainModule 曲线与粒子 startLifetime 无关（同系统时间结果相同）
  const mkLife = (life: number) =>
    makeBase({
      name: 't122g',
      cycleSec: 1,
      maxNumParticles: N,
      startLifetime: K(life),
      emission: burstN,
      gravityModifierCurve: {
        mode: 1,
        a: 0.2,
        b: 0,
        keysA: [
          [0, 0],
          [1, 1],
        ],
        keysB: [],
      },
    });
  const sLife2 = run(mkLife(2), 0.5).getSnapshot().particles;
  const sLife10 = run(mkLife(10), 0.5).getSnapshot().particles;
  let lifeSame = 0;
  for (let i = 0; i < N; i++) {
    if (near(sLife2[i].y, sLife10[i].y, 1e-5)) lifeSame++;
  }
  chk(
    'gravityModifierCurve mode=1 与粒子寿命无关（lifetime 2 vs 10 位移一致）',
    lifeSame === N && Math.abs(sLife10[0].y) > 1e-4,
    `same=${lifeSame}/${N} y=${sLife10[0].y.toFixed(4)}`
  );

  // mode=2 TwoCurves：A 侧 0.2、B 侧 0，逐粒子落在 [0,0.2] 且有中间值
  const cfgTwo = makeBase({
    name: 't122g',
    maxNumParticles: N,
    emission: burstN,
    gravityModifierCurve: {
      mode: 2,
      a: 0.2,
      b: 0.0,
      keysA: [
        [0, 1],
        [1, 1],
      ],
      keysB: [
        [0, 0],
        [1, 0],
      ],
    },
  });
  const sTwo = run(cfgTwo, 1.0).getSnapshot().particles;
  let twoBetween = 0;
  let twoInterior = 0;
  for (let i = 0; i < N; i++) {
    if (sTwo[i].y <= s0[i].y + 1e-6 && sTwo[i].y >= sMax[i].y - 1e-6)
      twoBetween++;
    if (
      Math.abs(sTwo[i].y - s0[i].y) > 1e-4 &&
      Math.abs(sTwo[i].y - sMax[i].y) > 1e-4
    )
      twoInterior++;
  }
  chk(
    'gravityModifierCurve mode=2 TwoCurves：逐粒子插值落在两侧常量之间',
    twoBetween === N && twoInterior > 0,
    `between=${twoBetween} interior=${twoInterior}`
  );

  // B 侧端点元数据（postB）：Unity serialized 1 = Loop（不是线性外推）。
  // keysB [[0,1],[0.5,0]] + postB=1：t=0.75 回绕到 t=0.25 ⇒ 值 0.5 ⇒ 重力向下；
  // 缺省回退 A 侧 post=2(Clamp) ⇒ 末键 0 ⇒ 无重力。
  const cfgBExt = makeBase({
    name: 't122g',
    cycleSec: 1,
    maxNumParticles: N,
    emission: burstN,
    gravityModifierCurve: {
      mode: 2,
      // TwoCurves shares `scalar` (`a`) for both sides; `b` is a constant-mode residue.
      a: 1.0,
      b: 0.0,
      keysA: [[0, 0]],
      keysB: [
        [0, 1],
        [0.5, 0],
      ],
      pre: 2,
      post: 2,
      headSlope: 0,
      tailSlope: 0,
      preB: 2,
      postB: 1,
      headSlopeB: 0,
      tailSlopeB: 0,
    },
  });
  const cfgBNo = makeBase({
    name: 't122g',
    cycleSec: 1,
    maxNumParticles: N,
    emission: burstN,
    gravityModifierCurve: {
      mode: 2,
      a: 1.0,
      b: 0.0,
      keysA: [[0, 0]],
      keysB: [
        [0, 1],
        [0.5, 0],
      ],
      pre: 2,
      post: 2,
    },
  });
  const sBExt = run(cfgBExt, 0.75).getSnapshot().particles;
  const sBNo = run(cfgBNo, 0.75).getSnapshot().particles;
  let bMoreDown = 0;
  let bDiff = 0;
  for (let i = 0; i < N; i++) {
    if (sBExt[i].y < sBNo[i].y - 1e-3) bMoreDown++;
    if (sBExt[i].y < sBNo[i].y) bDiff++;
  }
  chk(
    'TwoCurves B 侧端点元数据 postB=1(Loop) 生效（回绕后继续施加 B 侧重力）',
    bMoreDown === N && bDiff === N,
    `moreDown=${bMoreDown}/${N} yExt=${sBExt[0].y.toFixed(
      4
    )} yNo=${sBNo[0].y.toFixed(4)}`
  );

  // 畸形 curve 不应注入 NaN：回退数值 gravityModifier
  const cfgBad = makeBase({
    name: 't122g',
    maxNumParticles: N,
    emission: burstN,
    gravityModifier: 0.2,
    gravityModifierCurve: {},
  });
  const sBad = run(cfgBad, 1.0).getSnapshot().particles;
  let badOk = 0;
  for (let i = 0; i < N; i++) {
    if (Number.isFinite(sBad[i].y) && near(sBad[i].y, sMax[i].y, 1e-5)) badOk++;
  }
  chk(
    'gravityModifierCurve 畸形对象被忽略并回退数值 gravityModifier（无 NaN）',
    badOk === N,
    `ok=${badOk}/${N} y=${sBad[0].y}`
  );
}

/* ── ③ startDelay MinMaxCurve ── */
{
  const cCurve = makeBase({
    cycleSec: 10,
    looping: false,
    startDelay: 1.5,
    startDelayCurve: { mode: 3, a: 1.5, b: 1.0, keysA: [], keysB: [] },
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  });
  const aPre = run(cCurve, 0.9);
  chk(
    'startDelayCurve TwoConstants(1.0..1.5)：0.9s 时尚未发射',
    aPre.getSnapshot().count === 0,
    `count=${aPre.getSnapshot().count}`
  );
  const aPost = run(cCurve, 1.6);
  chk(
    'startDelayCurve TwoConstants(1.0..1.5)：1.6s 时已发射',
    aPost.getSnapshot().count === 1,
    `count=${aPost.getSnapshot().count}`
  );

  const cOld = makeBase({
    cycleSec: 10,
    looping: false,
    startDelay: 0.9,
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  });
  const aOldPre = run(cOld, 0.8);
  const aOldPost = run(cOld, 1.0);
  chk(
    '旧数值 startDelay=0.9 路径不变（0.8s 无、1.0s 有）',
    aOldPre.getSnapshot().count === 0 && aOldPost.getSnapshot().count === 1,
    `pre=${aOldPre.getSnapshot().count} post=${aOldPost.getSnapshot().count}`
  );
  chk(
    '旧数值 startDelay 不产生 startDelayCurve 抽样（同种子逐位一致）',
    aOldPost.systemTime > 0.99 && aOldPost.particles[0].birthTime >= 0.9 - 1e-6,
    `birth=${aOldPost.particles[0].birthTime.toFixed(4)}`
  );

  // 验证数值 startDelay 不额外消耗 rng：与 startDelay=0 同种子配置的首粒子 vmix/x 相同
  const cZero = makeBase({
    cycleSec: 10,
    looping: false,
    startDelay: 0,
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  });
  const aZero = run(cZero, 1.0);
  const pZero = aZero.particles[0];
  const pOld = aOldPost.particles[0];
  chk(
    '旧数值 startDelay 不消耗 rng（首粒子 vmix/x 与 startDelay=0 一致）',
    near(pZero.vmix, pOld.vmix, 1e-9) && near(pZero.x, pOld.x, 1e-9),
    `vmix0=${pZero.vmix.toFixed(6)} vmixOld=${pOld.vmix.toFixed(6)}`
  );

  // 随机 startDelay：restart() 与 clear()→ensureStarted() 都应重新抽样
  const aRand: any = new ParticleAnimator(cCurve, new THREE.Texture());
  const runUntilFirst = () => {
    for (let i = 0; i < 200 && aRand.particles.length === 0; i++) {
      aRand.update(1 / 60);
    }
    return aRand.particles.length > 0 ? aRand.particles[0].birthTime : NaN;
  };
  const d1 = runUntilFirst();
  chk(
    'startDelayCurve 首次起播延时落在 [1.0, 1.5]',
    d1 >= 1.0 - 1e-6 && d1 <= 1.5 + 1e-6,
    `d1=${d1.toFixed(4)}`
  );
  aRand.restart(false);
  const d2 = runUntilFirst();
  chk(
    'startDelayCurve restart() 重新抽样（值仍在区间且与首次不同）',
    d2 >= 1.0 - 1e-6 && d2 <= 1.5 + 1e-6 && Math.abs(d2 - d1) > 1e-4,
    `d1=${d1.toFixed(4)} d2=${d2.toFixed(4)}`
  );
  aRand.clear();
  // clear 后未 ensureStarted 时不应再发射
  for (let i = 0; i < 10; i++) aRand.update(1 / 60);
  const stoppedCount = aRand.particles.length;
  aRand.ensureStarted();
  const d3 = runUntilFirst();
  chk(
    'startDelayCurve clear()→ensureStarted() 会重新抽样且清空后未起播不发射',
    stoppedCount === 0 &&
      d3 >= 1.0 - 1e-6 &&
      d3 <= 1.5 + 1e-6 &&
      Math.abs(d3 - d2) > 1e-4,
    `stopped=${stoppedCount} d3=${d3.toFixed(4)}`
  );
}

console.log('');
if (fail > 0) {
  console.log(`✗ ${fail} 项失败，${pass} 项通过`);
  process.exit(1);
}
console.log(`✓ 全部通过（${pass} 项）`);
