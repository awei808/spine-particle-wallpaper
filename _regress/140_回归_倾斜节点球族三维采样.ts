/**
 * 140 · 回归：倾斜节点下 Sphere / Hemisphere 的三维采样（Aurora_S3 `star` 横线根因）
 *
 * Unity 2022.3 实测（`ParticleProbe4` + `AuroraStarProbe`）：
 *   · Sphere(0)：球体内**体积均匀**取点，方向 = 沿采样方向的**三维径向单位向量**；
 *   · Hemisphere(2)：同一球体的**本地 z ≥ 0** 半边，方向同样是三维径向单位向量；
 *   · 两者都不是"本地 XY 平面上的圆盘"。
 * 旧实现在圆盘族里一律按本地 XY 圆盘采样：当节点四元数把本地 XY 面掰出屏幕
 * （Aurora_S3 `star` 的 `[0,-√2/2,-√2/2,0]`：本地 Z → 屏幕 +Y），2D 圆盘 + 径向
 * 速度会被投影成**一条水平线** —— 火花的半球爆散全挤在一条横线上。
 *
 * 本脚本钉住：
 *   1. 倾斜节点 Hemisphere（Aurora star 四元数）：位置/速度落在**上半天**（屏幕 y ≥ 0）；
 *      半径按体积均匀（ρ³ 均匀，th=1 时 r<0.5 约占 1/8）；方向 = 三维径向单位向量；
 *   2. 倾斜节点 Sphere：全球（y 有正有负）、三维径向、体积均匀；
 *   3. 倾斜节点 Circle 仍沿用本地 XY 平面（Unity 语义：Circle 只在圆平面内运动）；
 *   4. 平面节点（绕 Z / 180°Y）仍走旧 2D 圆盘族，Sphere/Hemisphere/Circle 逐位相同；
 *   5. Lilyiro_S3 `particle1` 型斜四元数 Sphere：屏幕投影铺满圆盘（不再是扁椭圆）。
 *
 * 用法：npx ts-node --transpile-only _regress/140_回归_倾斜节点球族三维采样.ts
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
const K = (a: number) => ({ mode: 0, a, b: a });

function makeBase(over: any = {}): any {
  return Object.assign(
    {
      type: 'particle',
      name: 't140',
      textureFileName: 't.png',
      maskFileName: null,
      blend: 'normal',
      alphe: 1,
      startColor: [1, 1, 1, 1],
      unitScale: 1,
      localScale: 1,
      sizeScale: 1,
      startDelay: 0,
      nodeRotZ: 0,
      emitDir: [0, 1],
      cycleSec: 100,
      maxNumParticles: 100000,
      prewarm: false,
      looping: true,
      autoplay: true,
      cullingMode: 3,
      startLifetime: K(10),
      startSpeed: K(10),
      startSize: K(2),
      startSizeY: K(2),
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
      emission: {
        rateOverTime: K(0),
        bursts: [{ time: 0, count: K(1) }],
      },
      shape: { enabled: false },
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
    },
    over
  );
}

type Sample = {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
};

function shapeOf(type: number, over: any = {}) {
  return Object.assign(
    {
      enabled: true,
      type,
      angle: 90,
      radius: 1,
      length: 1,
      radiusThickness: 1,
      arc: 360,
      arcMode: 0,
      boxX: 1,
      boxY: 1,
      boxZ: 1,
      offsetX: 0,
      offsetY: 0,
      rotZ: 0,
    },
    over
  );
}

function sampleMany(over: any, n: number): Sample[] {
  const a: any = new ParticleAnimator(makeBase(over), new THREE.Texture());
  const out: Sample[] = [];
  for (let i = 0; i < n; i++) {
    a.particles.length = 0;
    a.spawn();
    const p = a.particles[0];
    out.push({ x: p.x, y: p.y, z: p.z, vx: p.vx, vy: p.vy, vz: p.vz });
  }
  return out;
}

const min = (a: number[]) => a.reduce((m, v) => (v < m ? v : m), Infinity);
const max = (a: number[]) => a.reduce((m, v) => (v > m ? v : m), -Infinity);
const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;

// Aurora_S3 `star` 的世界四元数（本地 Z → 屏幕 +Y，本地 Y → 屏幕 +Z，本地 X → 屏幕 −X）
const Q_STAR = [0, -Math.SQRT1_2, -Math.SQRT1_2, 0];
// Lilyiro_S3 `particle1` 的斜四元数
const Q_BIRD = [-8.2e-8, 0.585967422, -0.810334623, -1.68e-7];

function radialAligned(S: Sample[], eps = 1e-6) {
  let worst = 0;
  for (const p of S) {
    const r = Math.hypot(p.x, p.y, p.z);
    const v = Math.hypot(p.vx, p.vy, p.vz);
    if (r < 1e-9 || v < 1e-9) continue;
    const cross = Math.hypot(
      p.y * p.vz - p.z * p.vy,
      p.z * p.vx - p.x * p.vz,
      p.x * p.vy - p.y * p.vx
    );
    worst = Math.max(worst, cross / (r * v));
  }
  return worst;
}

/** 位置单位向量与速度单位向量点积的最小值（应 ≈ +1 = 径向向外，排除反向） */
function radialDotMin(S: Sample[]) {
  let worst = 1;
  for (const p of S) {
    const r = Math.hypot(p.x, p.y, p.z);
    const v = Math.hypot(p.vx, p.vy, p.vz);
    if (r < 1e-9 || v < 1e-9) continue;
    worst = Math.min(worst, (p.x * p.vx + p.y * p.vy + p.z * p.vz) / (r * v));
  }
  return worst;
}

function qrot(q: number[], v: number[]): [number, number, number] {
  const [qx, qy, qz, qw] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

function qmul(a: number[], b: number[]): number[] {
  const [x1, y1, z1, w1] = a;
  const [x2, y2, z2, w2] = b;
  return [
    w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
    w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
    w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2,
    w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
  ];
}

function sameSeq(A: Sample[], B: Sample[]) {
  if (A.length !== B.length) return false;
  for (let i = 0; i < A.length; i++) {
    const a = A[i];
    const b = B[i];
    if (
      a.x !== b.x ||
      a.y !== b.y ||
      a.z !== b.z ||
      a.vx !== b.vx ||
      a.vy !== b.vy ||
      a.vz !== b.vz
    ) {
      return false;
    }
  }
  return true;
}

function main() {
  console.log('='.repeat(78));
  console.log('140 · 倾斜节点 Sphere / Hemisphere 三维采样');
  console.log('='.repeat(78));

  /* ── ① Aurora_S3 star：倾斜节点 Hemisphere ──────────────────────────── */
  console.log('');
  console.log(
    '[1] 倾斜节点 Hemisphere（Aurora_S3 star 四元数）：上半天 + 三维径向'
  );
  const N = 3000;
  const H = sampleMany(
    {
      nodeQuat: Q_STAR,
      startSpeed: K(10),
      shape: shapeOf(2, { radius: 1, radiusThickness: 1 }),
    },
    N
  );
  const hR = H.map((p) => Math.hypot(p.x, p.y, p.z));
  const hR3 = H.map((p) => Math.pow(Math.hypot(p.x, p.y, p.z), 3));
  const hInner = H.filter((p) => Math.hypot(p.x, p.y, p.z) < 0.5).length / N;
  const hScreenUp = H.map((p) => p.y);
  const hVy = H.map((p) => p.vy);
  console.log(
    `   rho ∈ [${min(hR).toFixed(4)}, ${max(hR).toFixed(4)}]; ` +
      `屏幕 y ∈ [${min(hScreenUp).toFixed(4)}, ${max(hScreenUp).toFixed(
        4
      )}]; ` +
      `vy ∈ [${min(hVy).toFixed(3)}, ${max(hVy).toFixed(3)}]`
  );
  chk(
    '位置落在本地 z≥0 半球（屏幕 y = 本地 z ≥ 0）',
    min(hScreenUp) >= -1e-9 && max(hScreenUp) > 0.85,
    `maxY=${max(hScreenUp).toFixed(3)}`
  );
  chk(
    '不再是水平线：屏幕 y 有明显展开（旧 2D 路径 y≡0）',
    max(hScreenUp) - min(hScreenUp) > 0.85
  );
  chk(
    '速度全部朝上半天（本地球面径向 z≥0 → 屏幕 vy ≥ 0）',
    min(hVy) >= -1e-9 && max(hVy) > 8.5,
    `vy min=${min(hVy).toFixed(3)} max=${max(hVy).toFixed(3)}`
  );
  chk(
    '位置与速度同为三维径向（单位方向一致）',
    radialAligned(H) < 1e-9 && radialDotMin(H) > 1 - 1e-9,
    `max|sinθ|=${radialAligned(H).toExponential(2)} minDot=${radialDotMin(
      H
    ).toFixed(9)}`
  );
  chk('半径 ≤ R（R=1）', max(hR) <= 1 + 1e-9 && min(hR) > 0 && min(hR) < 0.1);
  chk(
    '半径厚度按体积均匀：E[ρ³] ≈ 0.5，r<0.5 占比 ≈ 0.125',
    Math.abs(mean(hR3) - 0.5) < 0.03 && hInner > 0.1 && hInner < 0.15,
    `mean rho³=${mean(hR3).toFixed(3)} inner=${(hInner * 100).toFixed(1)}%`
  );
  chk(
    '速度量级 = startSpeed（10，三维旋转保幅值）',
    Math.abs(min(H.map((p) => Math.hypot(p.vx, p.vy, p.vz))) - 10) < 1e-6 &&
      Math.abs(max(H.map((p) => Math.hypot(p.vx, p.vy, p.vz))) - 10) < 1e-6
  );

  /* ── ② 倾斜节点 Sphere：全球 ────────────────────────────────────────── */
  console.log('');
  console.log('[2] 倾斜节点 Sphere：全球（上下都有）+ 三维径向');
  const S = sampleMany(
    {
      nodeQuat: Q_STAR,
      startSpeed: K(10),
      shape: shapeOf(0, { radius: 1, radiusThickness: 1 }),
    },
    N
  );
  const sScreenY = S.map((p) => p.y);
  const sVy = S.map((p) => p.vy);
  const sInner = S.filter((p) => Math.hypot(p.x, p.y, p.z) < 0.5).length / N;
  console.log(
    `   屏幕 y ∈ [${min(sScreenY).toFixed(3)}, ${max(sScreenY).toFixed(3)}]; ` +
      `vy ∈ [${min(sVy).toFixed(3)}, ${max(sVy).toFixed(3)}]`
  );
  chk(
    'Sphere 位置覆盖全球（屏幕 y 正负都有，近似对称）',
    min(sScreenY) < -0.8 &&
      max(sScreenY) > 0.8 &&
      Math.abs(mean(sScreenY)) < 0.05,
    `meanY=${mean(sScreenY).toFixed(3)}`
  );
  chk('Sphere 速度有上有下', min(sVy) < -8 && max(sVy) > 8);
  chk(
    'Sphere 位置/速度三维径向（同向）',
    radialAligned(S) < 1e-9 && radialDotMin(S) > 1 - 1e-9,
    `minDot=${radialDotMin(S).toFixed(9)}`
  );
  chk(
    'Sphere 体积均匀（r<0.5 占比 ≈ 0.125）',
    sInner > 0.1 && sInner < 0.15,
    `${(sInner * 100).toFixed(1)}%`
  );

  /* ── ③ 倾斜节点 Circle：仍是本地 XY 平面（Unity 语义） ─────────────── */
  console.log('');
  console.log('[3] 倾斜节点 Circle：保持本地 XY 平面（不被三维化）');
  const C = sampleMany(
    {
      nodeQuat: Q_STAR,
      startSpeed: K(10),
      shape: shapeOf(10, { radius: 1, radiusThickness: 1 }),
    },
    500
  );
  chk(
    'Circle 在 Aurora star 四元数下仍投影为水平线（屏幕 y = 本地 z = 0）',
    max(C.map((p) => Math.abs(p.y))) < 1e-9 &&
      max(C.map((p) => Math.abs(p.z))) > 0.5,
    `max|y|=${max(C.map((p) => Math.abs(p.y))).toExponential(2)} max|z|=${max(
      C.map((p) => Math.abs(p.z))
    ).toFixed(3)}`
  );
  chk(
    'Circle 速度仍在圆平面内（vy ≡ 0，vz 非 0）',
    max(C.map((p) => Math.abs(p.vy))) < 1e-9 &&
      max(C.map((p) => Math.abs(p.vz))) > 5
  );

  /* ── ④ 平面节点：Sphere/Hemisphere 仍为真 3D 体积，Circle 仍为平面 ──── */
  console.log('');
  console.log('[4] 平面节点（180°Y）：Sphere/Hemisphere 真 3D 体积 ≠ Circle 平面');
  const ovPlanar = {
    nodeQuat: [0, 1, 0, 0],
    startSpeed: K(10),
    shape: shapeOf(2, { radius: 9, radiusThickness: 0.6 }),
  };
  const PH = sampleMany(ovPlanar, 800);
  const PS = sampleMany(
    Object.assign({}, ovPlanar, {
      shape: shapeOf(0, { radius: 9, radiusThickness: 0.6 }),
    }),
    800
  );
  const PC = sampleMany(
    Object.assign({}, ovPlanar, {
      shape: shapeOf(10, { radius: 9, radiusThickness: 0.6 }),
    }),
    800
  );
  chk('Sphere 与 Circle 不再逐位相同（Sphere 真 3D）', !sameSeq(PS, PC));
  chk('Hemisphere 与 Circle 不再逐位相同（Hemisphere 真 3D）', !sameSeq(PH, PC));
  chk(
    'Circle 仍为本地 XY 平面圆盘（世界 |z| ≡ 0）',
    max(PC.map((p) => Math.abs(p.z))) < 1e-12
  );
  // radiusThickness=0.6 ⇒ shell [0.4R, R], volume CDF: P(r<0.5R) ≈ 6.5%
  const psInner =
    PS.filter((p) => Math.hypot(p.x, p.y, p.z) < 4.5).length / PS.length;
  chk(
    '平面节点 Sphere 体积均匀（th=0.6 壳层三维 |p|<R/2 占比 ≈ 6.5%，旧 2D 路径≈16%）',
    psInner > 0.04 && psInner < 0.09,
    `${(psInner * 100).toFixed(1)}%`
  );
  chk(
    '平面节点 Hemisphere 仅本地 z≥0（180°Y 下世界 z≤0）且覆盖半空间',
    max(PH.map((p) => p.z)) <= 1e-9 && min(PH.map((p) => p.z)) < -5
  );

  /* ── ⑤ Lilyiro_S3 particle1 型斜四元数：Sphere 铺满圆盘 ─────────────── */
  console.log('');
  console.log('[5] Lilyiro_S3 particle1 型斜四元数 Sphere：屏幕投影铺满圆盘');
  const B = sampleMany(
    {
      nodeQuat: Q_BIRD,
      startSpeed: K(0),
      shape: shapeOf(0, { radius: 5, radiusThickness: 0.2 }),
    },
    2000
  );
  const bScreen = B.map((p) => Math.hypot(p.x, p.y));
  const bY = B.map((p) => p.y);
  const sectors = new Array(8).fill(0);
  for (const p of B) {
    const ang = Math.atan2(p.y, p.x) + Math.PI;
    sectors[Math.min(7, Math.floor((ang / (2 * Math.PI)) * 8))]++;
  }
  console.log(
    `   屏幕半径 ∈ [${min(bScreen).toFixed(2)}, ${max(bScreen).toFixed(2)}]; ` +
      `y ∈ [${min(bY).toFixed(2)}, ${max(bY).toFixed(2)}]; 扇区=${sectors.join(
        ','
      )}`
  );
  chk(
    '屏幕投影为圆环/圆盘（半径 ≈ 4..5，旧 2D 路径 y 向只剩 ~1.5）',
    max(bScreen) > 4.9 &&
      max(bScreen) <= 5 + 1e-6 &&
      max(bY) > 4.5 &&
      min(bY) < -4.5
  );
  chk(
    '8 个方位扇区均有分布',
    min(sectors) > 2000 * 0.05,
    `min=${min(sectors)}`
  );
  const bR3 = B.map((p) => Math.hypot(p.x, p.y, p.z));
  chk(
    '半径厚度 0.2 ⇒ 三维半径全部 ∈ [4, 5]',
    min(bR3) >= 4 - 1e-6 && max(bR3) <= 5 + 1e-6,
    `r3 ∈ [${min(bR3).toFixed(3)}, ${max(bR3).toFixed(3)}]`
  );

  /* ── ⑥ Hemisphere 一般倾斜方向：按**本地 +Z**取半球，不是屏幕 +Y ────── */
  console.log('');
  console.log(
    '[6] Hemisphere + Lilyiro 斜四元数：半球朝本地 +Z（nbz）而非屏幕 +Y'
  );
  const nbz = qrot(Q_BIRD, [0, 0, 1]);
  const H2 = sampleMany(
    {
      nodeQuat: Q_BIRD,
      startSpeed: K(10),
      shape: shapeOf(2, { radius: 1, radiusThickness: 1 }),
    },
    N
  );
  const h2DotP = H2.map((p) => p.x * nbz[0] + p.y * nbz[1] + p.z * nbz[2]);
  const h2DotV = H2.map((p) => p.vx * nbz[0] + p.vy * nbz[1] + p.vz * nbz[2]);
  console.log(
    `   nbz=(${nbz.map((v) => v.toFixed(3)).join(',')})  ` +
      `p·nbz ∈ [${min(h2DotP).toFixed(4)}, ${max(h2DotP).toFixed(4)}]  ` +
      `v·nbz ∈ [${min(h2DotV).toFixed(3)}, ${max(h2DotV).toFixed(3)}]`
  );
  chk(
    '位置都在本地 +Z 半球（dot(p, nbz) ≥ 0，且覆盖到接近 R）',
    min(h2DotP) >= -1e-9 && max(h2DotP) > 0.85
  );
  chk(
    '速度都在本地 +Z 半球（dot(v, nbz) ≥ 0，且接近满速）',
    min(h2DotV) >= -1e-9 && max(h2DotV) > 8.5
  );
  chk(
    '速度是三维径向（同向）',
    radialAligned(H2) < 1e-9 && radialDotMin(H2) > 1 - 1e-9
  );
  chk(
    '不是屏幕 +Y 半球（Q_BIRD 下屏幕 y 有正有负；按屏幕 +Y 取半球会全 ≥ 0）',
    min(H2.map((p) => p.y)) < -0.5 && max(H2.map((p) => p.y)) > 0.05,
    `screenY ∈ [${min(H2.map((p) => p.y)).toFixed(3)}, ${max(
      H2.map((p) => p.y)
    ).toFixed(3)}]`
  );

  /* ── ⑦ 厚度 0 / arcMode=3 / 近平面阈值 ─────────────────────────────── */
  console.log('');
  console.log('[7] 半径厚度 0 / arcMode=3 / 近平面节点同样走 3D 体积');
  const H0 = sampleMany(
    {
      nodeQuat: Q_STAR,
      startSpeed: K(10),
      shape: shapeOf(2, { radius: 2, radiusThickness: 0 }),
    },
    500
  );
  const r0 = H0.map((p) => Math.hypot(p.x, p.y, p.z));
  chk(
    'radiusThickness=0 ⇒ 全部落在球面 ρ=R（r ∈ [1.999, 2.001]）',
    min(r0) > 2 - 1e-3 && max(r0) < 2 + 1e-3,
    `r ∈ [${min(r0).toFixed(4)}, ${max(r0).toFixed(4)}]`
  );

  // 用不同批次序号（BurstSpread）验证 ρ ≡ R（不看 thickness）
  const ba: any = new ParticleAnimator(
    makeBase({
      nodeQuat: Q_STAR,
      startSpeed: K(10),
      shape: shapeOf(2, {
        radius: 3,
        radiusThickness: 1,
        arcMode: 3,
        arc: 360,
      }),
    }),
    new THREE.Texture()
  );
  ba.batchCount = 8;
  const spreadRho: number[] = [];
  for (let i = 0; i < 8; i++) {
    ba.particles.length = 0;
    ba.emittedInBatch = i;
    ba.spawn();
    const p = ba.particles[0];
    spreadRho.push(Math.hypot(p.x, p.y, p.z));
  }
  chk(
    'arcMode=3（BurstSpread）沿用圆盘族口径 ρ≡R，不按体积厚度展开',
    min(spreadRho) > 3 - 1e-3 && max(spreadRho) < 3 + 1e-3,
    `ρ ∈ [${min(spreadRho).toFixed(4)}, ${max(spreadRho).toFixed(4)}]`
  );

  // 构造 180°Y 之后再绕 X 转 4e-7 rad 的近平面四元数（nbz 屏幕分量 < 1e-6）
  const tinyA = 4e-7;
  const qNear = qmul(
    [0, 1, 0, 0],
    [Math.sin(tinyA / 2), 0, 0, Math.cos(tinyA / 2)]
  );
  const nearNz = qrot(qNear, [0, 0, 1]);
  const nearScreen = Math.hypot(nearNz[0], nearNz[1]);
  const Near = sampleMany(
    {
      nodeQuat: qNear,
      startSpeed: K(10),
      shape: shapeOf(0, { radius: 1, radiusThickness: 1 }),
    },
    3000
  );
  const nearInner =
    Near.filter((p) => Math.hypot(p.x, p.y, p.z) < 0.5).length / Near.length;
  console.log(
    `   近平面 nbz 屏幕分量=${nearScreen.toExponential(2)}  3D r<0.5 占比=${(
      nearInner * 100
    ).toFixed(1)}%`
  );
  chk(
    '近平面节点 Sphere 仍为真 3D 体积均匀（3D r<0.5 ≈ 12.5%，不再回退 2D 圆盘）',
    nearScreen < 1e-6 && nearInner > 0.09 && nearInner < 0.16,
    `inner=${(nearInner * 100).toFixed(1)}%`
  );

  console.log('');
  console.log(`结果：pass=${pass} fail=${fail}`);
  if (fail) process.exit(1);
}

main();
