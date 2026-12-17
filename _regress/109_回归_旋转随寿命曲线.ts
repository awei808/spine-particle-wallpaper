/**
 * 109 · 回归：**RotationModule（rotationOverLifetime）按归一化寿命逐帧求值**
 *
 * ## 背景（S6「蝶语吟花」hua01/hua02 斜切问题）
 *
 * S6 的 `hua01` / `hua02` 两个花朵粒子的 `rotationCurve` 来自 prefab `RotationModule`：
 * `mode=1, a=0.03490658 rad/s (2°/s), keysA=[[0.002049,1],[1,-1]]` —— 意思是角速度随
 * 归一化寿命从 **+2°/s 线性降到 −2°/s**，20s 寿命内最大摆幅约 **±10°**、末帧回到原角。
 *
 * 旧实现只在出生时采样一次：`p.spin = -lifeMul(c.rotationCurve, 0, p.vmix)`，把曲线冻结在
 * `t=0` 的 +2°/s 当常量，积分 20s 累计 **40°**（t=10s 已 20°）⇒ 花朵越来越斜，贴图底部
 * 自带的硬切边被甩进画面（用户报「两个 hua 斜着摆放、底部切得突兀」）。
 *
 * 修复后 `step()` 4.5 每帧按当前 `pr = age/life` 求 `lifeMul(c.rotationCurve, pr, p.vmix)`
 * 再积分；本回归钉住：
 *
 *   [1] hua 型曲线：最大摆幅约 10°（不是 20°/40°），t=20s 回到起始角；
 *   [2] 任意曲线（fx_chat_glow01 型 0→1→−1→0）：中段确实产生旋转（不是出生采样成 0 恒不转）；
 *   [3] 常量曲线（mode=0，如 S9 `star` 45°/s）行为逐位不变：线性累积；
 *   [4] `rotationEnabled=false`：不施加任何旋转。
 *
 * ## 用法
 *
 *   cd <仓库根目录>
 *   npx ts-node --transpile-only _regress/109_回归_旋转随寿命曲线.ts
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
  if (cond) {
    pass++;
  } else {
    fail++;
  }
  console.log(
    `   [${cond ? 'OK  ' : '★!  '}] ${label}${detail ? '   ' + detail : ''}`
  );
}
const near = (a: number, b: number, eps = 1e-4) => Math.abs(a - b) <= eps;
const K = (a: number, b = a) => ({ mode: 0, a, b });

function makeBase(): any {
  return {
    type: 'particle',
    name: 't109',
    textureFileName: 'FX_cf_yun011.png',
    blend: 'normal',
    alphe: 1,
    startColor: [1, 1, 1, 1],
    unitScale: 1,
    localScale: 1,
    sizeScale: 1,
    startDelay: 0,
    nodeRotZ: 0,
    emitDir: [0, 1],
    cycleSec: 20,
    maxNumParticles: 1,
    prewarm: false,
    looping: true,
    autoplay: true,
    startLifetime: K(20),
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
      type: 4,
      angle: 25,
      radius: 1,
      length: 5,
      radiusThickness: 1,
      arc: 360,
      arcMode: 0,
    },
    clamp: { enabled: false, dampen: 0, magnitude: K(1) },
    noise: {
      enabled: false,
      strength: 0,
      frequency: 0,
      damping: true,
      quality: 1,
      positionAmount: 0,
      gain: 0,
    },
    scale: 1,
    position: { x: 0, y: 0, z: -1000 },
    groupRotation: null,
  };
}

function run(cfg: any, seconds: number, dt = 1 / 60) {
  const a: any = new ParticleAnimator(cfg, new THREE.Texture());
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) {
    a.update(dt);
  }
  return a;
}
const rotDegOf = (a: any): number => {
  const s = a.getSnapshot();
  const p = s.particles && s.particles[0];
  return p ? p.rotDeg : NaN;
};

function main() {
  console.log('='.repeat(78));
  console.log(
    '109 · RotationModule 按归一化寿命逐帧求值（S6 hua01/hua02 斜切回归）'
  );
  console.log('='.repeat(78));

  /* ── [1] S6 hua01/hua02 型曲线 ── */
  console.log('');
  console.log(
    '[1] hua 型曲线：+2°/s → −2°/s（20s 寿命，最大约 ±10°，末帧回原角）'
  );
  {
    const c = makeBase();
    c.rotationEnabled = true;
    /**
     * ★ 2026-12-17 复核（P2）：必须 `looping:false` 且寿命内不重发。
     *   旧测试在 `t=20s` 恰好等于 cycle，读到的是同帧替换后的**新粒子**
     *   （age=0、rot=0），"寿命末归零"断言根本没验到旧粒子。
     */
    c.looping = false;
    c.cycleSec = 20;
    c.rotationCurve = {
      mode: 1,
      a: 0.03490658476948738,
      b: 1.0471975803375244,
      keysA: [
        [0.002049, 1.0],
        [1.0, -1.0],
      ],
      keysB: [],
      pre: 2,
      post: 2,
      headSlope: 488.018311,
      tailSlope: 3.672382,
    };
    const DT = 1 / 60;
    /** 只走到寿命末的**前一帧**（20 - 1/60 ≈ 19.983s），旧粒子仍存活且绝不被替换 */
    const a: any = new ParticleAnimator(c, new THREE.Texture());
    let r5 = NaN;
    let r10 = NaN;
    let r15 = NaN;
    let rEnd = NaN;
    let endAge = 0;
    let maxAbs = 0;
    let countBad = 0;
    for (let f = 1; f <= 1199; f++) {
      a.update(DT);
      const s = a.getSnapshot();
      if (s.count !== 1) {
        countBad++;
        continue;
      }
      const p = s.particles[0];
      const d = p.rotDeg;
      if (f === 300) r5 = d;
      if (f === 600) r10 = d;
      if (f === 900) r15 = d;
      if (f === 1199) {
        rEnd = d;
        endAge = p.age;
      }
      if (Math.abs(d) > maxAbs) maxAbs = Math.abs(d);
    }
    chk(
      't=10s 摆幅约 −10°（旧实现会到 −20°）',
      near(r10, -9.91, 0.5),
      `rot10=${r10.toFixed(3)}°`
    );
    chk(
      't=5s / t=15s 关于中点对称（约 −7.4° / −7.4°）',
      near(r5, -7.4, 0.6) && near(r15, -7.4, 0.6),
      `rot5=${r5.toFixed(3)} rot15=${r15.toFixed(3)}`
    );
    chk(
      '寿命末前一帧（旧粒子 age≈19.98s，未被替换）回到起始角（旧实现会到 −40°）',
      countBad === 0 && endAge > 19.9 && Math.abs(rEnd) < 0.25,
      `age=${endAge.toFixed(3)} rotEnd=${rEnd.toFixed(3)}° countBad=${countBad}`
    );
    chk(
      '全程最大摆幅 ≤ 12°（不会出现 20°/40° 斜转）',
      maxAbs <= 12 && maxAbs >= 9,
      `maxAbs=${maxAbs.toFixed(3)}°`
    );
  }

  /* ── [2] glow 型曲线：0→1→−1→0 ── */
  console.log('');
  console.log('[2] fx_chat_glow01 型曲线：0→1→−1→0（出生采样为 0 ≠ 全程不转）');
  {
    const c = makeBase();
    c.startLifetime = K(10);
    c.cycleSec = 10;
    c.looping = false;
    c.rotationEnabled = true;
    c.rotationCurve = {
      mode: 1,
      a: 0.0872664600610733,
      b: 0.0872664600610733,
      keysA: [
        [0.0, 0.0],
        [0.25, 1.0],
        [0.75, -1.0],
        [1.0, 0.0],
      ],
      keysB: [],
      pre: 2,
      post: 2,
      headSlope: 0,
      tailSlope: 0,
    };
    const DT = 1 / 60;
    const a: any = new ParticleAnimator(c, new THREE.Texture());
    let maxAbs = 0;
    let rEnd = NaN;
    let endAge = 0;
    let countBad = 0;
    for (let f = 1; f <= 599; f++) {
      a.update(DT);
      const s = a.getSnapshot();
      if (s.count !== 1) {
        countBad++;
        continue;
      }
      const p = s.particles[0];
      if (Math.abs(p.rotDeg) > maxAbs) maxAbs = Math.abs(p.rotDeg);
      if (f === 599) {
        rEnd = p.rotDeg;
        endAge = p.age;
      }
    }
    chk(
      '[2] 中段确有旋转（max |rot| > 4°）',
      maxAbs > 4,
      `maxAbs=${maxAbs.toFixed(3)}°`
    );
    chk(
      '[2] 寿命末前一帧（旧粒子 age≈9.98s，未被替换）回到 0°',
      countBad === 0 && endAge > 9.9 && Math.abs(rEnd) < 0.3,
      `age=${endAge.toFixed(3)} rotEnd=${rEnd.toFixed(3)}° countBad=${countBad}`
    );
  }

  /* ── [3] 常量曲线（star）：行为不变 ── */
  console.log('');
  console.log('[3] 常量曲线 mode=0（如 S9 star 45°/s × 2s = 90°）：逐位不变');
  {
    const c = makeBase();
    c.startLifetime = K(2.1);
    c.cycleSec = 2;
    c.looping = false;
    c.rotationEnabled = true;
    c.rotationCurve = K(0.7853981852531433);
    const a: any = new ParticleAnimator(c, new THREE.Texture());
    for (let f = 0; f < 120; f++) {
      a.update(1 / 60);
    }
    const s = a.getSnapshot();
    const r2 = s.count === 1 ? s.particles[0].rotDeg : NaN;
    chk(
      '[3] 常量 45°/s 累计 2s ≈ −90°（与旧实现同号同值）',
      s.count === 1 && near(r2, -90, 0.6),
      `count=${s.count} rot2=${r2.toFixed(3)}°`
    );
  }

  /* ── [4] rotationEnabled=false ── */
  console.log('');
  console.log('[4] rotationEnabled=false：不施加旋转');
  {
    const c = makeBase();
    c.rotationEnabled = false;
    c.rotationCurve = {
      mode: 1,
      a: 1.0,
      b: 1.0,
      keysA: [
        [0, 1],
        [1, 1],
      ],
      keysB: [],
    };
    const r = rotDegOf(run(c, 5));
    chk('[4] 旋转保持 0°', Math.abs(r) < 1e-9, `rot=${r}°`);
  }

  console.log('');
  console.log('─'.repeat(78));
  console.log(`   结果：${pass} 通过 / ${fail} 失败`);
  console.log('─'.repeat(78));
  if (fail > 0) {
    process.exit(1);
  }
}

main();
