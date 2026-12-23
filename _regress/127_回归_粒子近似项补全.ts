/**
 * 127 · 回归：粒子近似项补全（2026-12-21 P3）
 *
 * 覆盖：
 *   ① ShapeModule.alignToDirection（Unity 2D 投影基，fixture 对照）
 *   ② ShapeModule.randomPositionAmount（逐轴随机偏移范围）
 *   ③ Noise.quality Low(1D)/Medium(2D)/High(3D) 与 remapEnabled/remap 曲线
 *   ④ Noise nodeQuat 本地 3D 采样与投影
 *   ⑤ simulationSpace=world 完整 mesh TRS（position/rotation/scale）补偿
 *   ⑥ cullingMode PauseAndCatchup 发射器运动历史重放 + 30s 上限
 *   ⑦ SubEmitter manual 公开 API / prewarm 触发 / inherit.duration 实测口径
 *   ⑧ Unity reference fixture（曲线 Hermite / Donut / BoxShell / trail / rateOverDistance / ring buffer）
 *
 * fixture：`packages/spine-particle-runtime/tests/fixtures/unity_particle_reference_2022_3.json`
 * （来自本机 Unity 2022.3.62f2 探针的合成参数值，不含游戏素材）。
 *
 * 用法：npx ts-node --transpile-only _regress/127_回归_粒子近似项补全.ts
 */

import * as fs from 'fs';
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
const SceneMod = require(path.join(ROOT, 'src', 'initScene'));

const REF: any = JSON.parse(
  fs.readFileSync(
    path.join(
      ROOT,
      'packages',
      'spine-particle-runtime',
      'tests',
      'fixtures',
      'unity_particle_reference_2022_3.json'
    ),
    'utf8'
  )
);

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
const LIN = (v0: number, v1: number) => ({
  mode: 1,
  a: 1,
  b: 0,
  keysA: [
    [0, v0],
    [1, v1],
  ],
  keysB: [],
});

function makeBase(over: any = {}): any {
  const c: any = {
    type: 'particle',
    name: 't127',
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
    emitDir: [1, 0],
    cycleSec: 100,
    maxNumParticles: 8,
    prewarm: false,
    looping: true,
    autoplay: true,
    startLifetime: K(100),
    startSpeed: K(0),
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
function makeAnim(c: any): any {
  return new ParticleAnimator(c, new THREE.Texture());
}
function snapParticles(a: any): any[] {
  return a.getSnapshot().particles;
}
function geom(a: any): any {
  const n = a.geometry.drawRange.count;
  const pos = a.geometry.getAttribute('position').array as Float32Array;
  const uv = a.geometry.getAttribute('uv').array as Float32Array;
  return {
    n,
    pos: Array.from(pos.slice(0, n * 3)),
    uv: Array.from(uv.slice(0, n * 2)),
  };
}
function burstCfg(shape: any, n: number, over: any = {}): any {
  return makeBase(
    Object.assign(
      {
        maxNumParticles: Math.max(64, n),
        startLifetime: K(100),
        startSpeed: K(0),
        emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(n) }] },
        shape: Object.assign(
          {
            enabled: true,
            type: 10,
            angle: 25,
            radius: 1,
            length: 5,
            radiusThickness: 0,
            arc: 360,
            arcMode: 0,
            boxX: 1,
            boxY: 1,
            boxZ: 1,
            offsetX: 0,
            offsetY: 0,
            rotZ: 0,
          },
          shape
        ),
      },
      over
    )
  );
}

console.log('='.repeat(78));
console.log(
  '127 · 粒子近似项补全（align/rpa/noise/transform/culling/subemitter/fixture）'
);
console.log('='.repeat(78));

/* ── ① alignToDirection fixture 对照 ── */
{
  console.log('\n[1] ShapeModule.alignToDirection（Unity 2D 投影基）');
  const cases = REF.shape_align_to_direction.projected_basis_cases;
  const byLabel: any = {};
  for (const c of cases) byLabel[c.label] = c;
  const runAlign = (cfg: any) => {
    const a = makeAnim(cfg);
    a.update(0.05);
    return { p: snapParticles(a)[0], g: geom(a) };
  };
  const cx = byLabel.circle_velocity_plus_X;
  const rX = runAlign(
    burstCfg({ type: 10, radius: 2, arc: 0, alignToDirection: true }, 1, {
      startSpeed: K(1),
      startSize: K(2),
    })
  );
  chk(
    'velocity +X：tiltBasis = fixture screen_basis_x/y（[0,0, 0,1]）',
    rX.p &&
      near(rX.p.tiltBasis[0], cx.screen_basis_x[0], 1e-4) &&
      near(rX.p.tiltBasis[1], cx.screen_basis_x[1], 1e-4) &&
      near(rX.p.tiltBasis[2], cx.screen_basis_y[0], 1e-4) &&
      near(rX.p.tiltBasis[3], cx.screen_basis_y[1], 1e-4),
    `basis=${JSON.stringify(rX.p?.tiltBasis)}`
  );
  let xs = rX.g.pos.filter((_: any, i: number) => i % 3 === 0);
  let ys = rX.g.pos.filter((_: any, i: number) => i % 3 === 1);
  chk(
    'velocity +X：屏幕缩放轴贴边（x 塌缩、y 跨度 2）',
    Math.max(...xs) - Math.min(...xs) < 1e-4 &&
      near(Math.max(...ys) - Math.min(...ys), 2, 1e-3),
    `dx=${(Math.max(...xs) - Math.min(...xs)).toFixed(4)} dy=${(
      Math.max(...ys) - Math.min(...ys)
    ).toFixed(3)}`
  );
  const c30 = byLabel.circle_velocity_plus_X_rot30;
  const r30 = runAlign(
    burstCfg({ type: 10, radius: 2, arc: 0, alignToDirection: true }, 1, {
      startSpeed: K(1),
      startSize: K(2),
      startRotation: K((c30.start_rotation_deg * Math.PI) / 180),
    })
  );
  chk(
    'velocity +X + startRotation 30°：basis = fixture（[0,-0.5, 0,0.866]）',
    r30.p &&
      near(r30.p.tiltBasis[0], c30.screen_basis_x[0], 1e-4) &&
      near(r30.p.tiltBasis[1], c30.screen_basis_x[1], 1e-4) &&
      near(r30.p.tiltBasis[2], c30.screen_basis_y[0], 1e-4) &&
      near(r30.p.tiltBasis[3], c30.screen_basis_y[1], 1e-4),
    `basis=${JSON.stringify(r30.p?.tiltBasis)}`
  );
  ys = r30.g.pos.filter((_: any, i: number) => i % 3 === 1);
  chk(
    'rot30 投影：quad 角落 y = ±1.366 / ±0.366（Unity BakeMesh 同值）',
    near(Math.max(...ys), 1.3660254, 2e-3) &&
      near(Math.min(...ys), -1.3660254, 2e-3) &&
      ys.some((v: number) => near(v, 0.3660254, 2e-3)),
    `y=[${Math.min(...ys).toFixed(3)}, ${Math.max(...ys).toFixed(3)}]`
  );
  const cz = byLabel.circle_velocity_plus_X_nodeZ45;
  const rZ = runAlign(
    burstCfg({ type: 10, radius: 2, arc: 0, alignToDirection: true }, 1, {
      startSpeed: K(1),
      startSize: K(2),
      nodeRotZ: 45,
    })
  );
  chk(
    'nodeRotZ=45：局部基经节点旋转投影 = fixture（V=(-0.707,0.707)）',
    rZ.p &&
      near(rZ.p.tiltBasis[0], cz.screen_basis_x[0], 1e-4) &&
      near(rZ.p.tiltBasis[1], cz.screen_basis_x[1], 1e-4) &&
      near(rZ.p.tiltBasis[2], cz.screen_basis_y[0], 1e-4) &&
      near(rZ.p.tiltBasis[3], cz.screen_basis_y[1], 1e-4),
    `basis=${JSON.stringify(rZ.p?.tiltBasis)}`
  );
  const cb = byLabel.box_velocity_plus_Z;
  const rB = runAlign(
    burstCfg(
      { type: 5, boxX: 0.1, boxY: 0.1, boxZ: 0.1, alignToDirection: true },
      1,
      { startSpeed: K(1), nodeQuat: [0, 0, 0, 1] }
    )
  );
  chk(
    'velocity +Z（Box + identity nodeQuat）：basis = fixture（X=(-1,0), Y=(0,1)）',
    rB.p &&
      near(rB.p.tiltBasis[0], cb.screen_basis_x[0], 1e-4) &&
      near(rB.p.tiltBasis[1], cb.screen_basis_x[1], 1e-4) &&
      near(rB.p.tiltBasis[2], cb.screen_basis_y[0], 1e-4) &&
      near(rB.p.tiltBasis[3], cb.screen_basis_y[1], 1e-4),
    `basis=${JSON.stringify(rB.p?.tiltBasis)}`
  );
  const rNo = runAlign(
    burstCfg({ type: 10, radius: 2, arc: 0 }, 1, {
      startSpeed: K(1),
      startSize: K(2),
      startRotation: K(Math.PI / 6),
    })
  );
  let nx = rNo.g.pos.filter((_: any, i: number) => i % 3 === 0);
  chk(
    'alignToDirection 缺省：旧 2D 旋转路径不变（非塌缩 quad）',
    rNo.p.tiltBasis === null &&
      Math.max(...nx) - Math.min(...nx) > 2.5 &&
      near(rNo.p.rotDeg, -30, 1e-3),
    `rotDeg=${rNo.p.rotDeg} dx=${(Math.max(...nx) - Math.min(...nx)).toFixed(
      3
    )}`
  );
}

/* ── ② randomPositionAmount fixture 对照 ── */
{
  console.log(
    '\n[2] ShapeModule.randomPositionAmount（逐轴 m_Scale 偏移范围）'
  );
  const rpaCases = REF.shape_random_position_amount.cases;
  const boxCase = rpaCases.find(
    (c: any) => c.shape === 'Box' && c.shape_scale[0] === 10
  );
  const maxAbs = (arr: any[], idx: number) =>
    arr.reduce(
      (m, p) => Math.max(m, Math.abs(idx === 0 ? p.x : idx === 1 ? p.y : p.z)),
      0
    );
  const mkBox = (rpa: number, n = 500) =>
    burstCfg(
      { type: 5, boxX: 10, boxY: 2, boxZ: 1, randomPositionAmount: rpa },
      n,
      { startSpeed: K(0) }
    );
  const a0 = makeAnim(mkBox(0, 500));
  a0.update(0.05);
  const p0 = snapParticles(a0);
  const a1 = makeAnim(mkBox(1, 500));
  a1.update(0.05);
  const p1 = snapParticles(a1);
  const lim0 = [
    boxCase.base_xy_half_extents[0],
    boxCase.base_xy_half_extents[1],
    0.001,
  ];
  chk(
    'rpa=0：Box 基准半范围 = fixture base_xy_half_extents ±5/±1、z=0',
    maxAbs(p0, 0) <= lim0[0] + 1e-6 &&
      maxAbs(p0, 1) <= lim0[1] + 1e-6 &&
      maxAbs(p0, 2) <= lim0[2] + 1e-6,
    `maxAbs=${[0, 1, 2].map((i) => maxAbs(p0, i).toFixed(2)).join(',')}`
  );
  const lim = [
    boxCase.base_xy_half_extents[0] + boxCase.offset_half_extents[0],
    boxCase.base_xy_half_extents[1] + boxCase.offset_half_extents[1],
    boxCase.offset_half_extents[2],
  ];
  const m1 = [0, 1, 2].map((i) => maxAbs(p1, i));
  chk(
    'rpa=1：x/y/z 全部落在 base ± amount*m_Scale 内（±15/±3/±1）',
    m1[0] <= lim[0] + 1e-4 && m1[1] <= lim[1] + 1e-4 && m1[2] <= lim[2] + 1e-4,
    `maxAbs=${m1.map((v) => v.toFixed(2)).join(',')}`
  );
  chk(
    'rpa=1：三轴都真的被随机偏移撑开（maxAbs 远超基准）',
    m1[0] > 12 && m1[1] > 2.4 && m1[2] > 0.85,
    `maxAbs=${m1.map((v) => v.toFixed(2)).join(',')}`
  );
  const aRot = makeAnim(
    burstCfg(
      {
        type: 5,
        boxX: 10,
        boxY: 2,
        boxZ: 1,
        rotZ: 90,
        randomPositionAmount: 1,
      },
      500
    )
  );
  aRot.update(0.05);
  const pRot = snapParticles(aRot);
  chk(
    'rotZ=90°：偏移随形状旋转（x 范围收窄到 ±(1+2)=3、y 撑到 ±15）',
    maxAbs(pRot, 0) <= 3.05 &&
      maxAbs(pRot, 0) < m1[0] * 0.4 &&
      maxAbs(pRot, 1) > 12,
    `maxAbs=${[0, 1].map((i) => maxAbs(pRot, i).toFixed(2)).join(',')}`
  );
  const circleCase = rpaCases.find((c: any) => c.shape === 'Circle');
  const aC = makeAnim(
    burstCfg(
      {
        type: 10,
        radius: 5,
        radiusThickness: 0,
        boxX: 10,
        boxY: 1,
        boxZ: 1,
        randomPositionAmount: 1,
      },
      500
    )
  );
  aC.update(0.05);
  const pC = snapParticles(aC);
  chk(
    'Circle r=5 scale=(10,1,1) rpa=1：x≤radius*scale.x+10=60、z≤1',
    maxAbs(pC, 0) <= 60.01 &&
      maxAbs(pC, 0) > (circleCase.observed_ring_xyz[0][1] as number) * 0.8 &&
      maxAbs(pC, 2) <= 1.001,
    `maxAbs=${[0, 2].map((i) => maxAbs(pC, i).toFixed(2)).join(',')}`
  );
}

/* ── ③ Noise quality / remap ── */
{
  console.log('\n[3] Noise.quality Low/Medium/High 与 remapEnabled/remap');
  const H: any = ParticleAnimator.__noise;
  const V = new THREE.Vector3();
  const curlAt = (x: number, y: number, z: number, q: number) => {
    H.curl3(x, y, z, V, 1, 0.5, 2, q);
    return [V.x, V.y, V.z];
  };
  const eq3 = (a: number[], b: number[], eps = 1e-12) =>
    a.every((v, i) => Math.abs(v - b[i]) <= eps);
  const dLowX = [
    curlAt(0, 0, 0, 0),
    curlAt(1, 0, 0, 0),
    curlAt(0, 1, 0, 0),
    curlAt(0, 0, 1, 0),
  ];
  chk(
    'Low(1D)：x 只驱动 N_z（改 x ⇒ Nx/Ny 不变、Nz 变）',
    dLowX[0][0] === dLowX[1][0] &&
      dLowX[0][1] === dLowX[1][1] &&
      Math.abs(dLowX[0][2] - dLowX[1][2]) > 1e-3,
    `origin=${dLowX[0].map((v: number) => v.toFixed(3))} x1=${dLowX[1].map(
      (v: number) => v.toFixed(3)
    )}`
  );
  chk(
    'Low(1D)：y 只驱动 N_x、z 只驱动 N_y（fixture line_dependency）',
    Math.abs(dLowX[0][0] - dLowX[2][0]) > 1e-3 &&
      dLowX[0][1] === dLowX[2][1] &&
      dLowX[0][2] === dLowX[2][2] &&
      Math.abs(dLowX[0][1] - dLowX[3][1]) > 1e-3 &&
      dLowX[0][0] === dLowX[3][0] &&
      dLowX[0][2] === dLowX[3][2]
  );
  const dMedX = [curlAt(0, 0, 0, 1), curlAt(1, 0, 0, 1)];
  chk(
    'Medium(2D)：沿 x 三个分量全部变化（二维势场 curl）',
    [0, 1, 2].every((i) => Math.abs(dMedX[0][i] - dMedX[1][i]) > 1e-4)
  );
  const dHi = [curlAt(0, 0, 0, 2), curlAt(1, 0, 0, 2)];
  chk(
    'High(3D)：沿 x 三个分量全部变化，且与 Low/Medium 场不同',
    [0, 1, 2].every((i) => Math.abs(dHi[0][i] - dHi[1][i]) > 1e-4) &&
      !eq3(dHi[0], dMedX[0], 1e-4) &&
      !eq3(dHi[0], dLowX[0], 1e-4)
  );
  const mkNoise = (nz: any) =>
    makeBase({
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      noise: Object.assign(
        {
          enabled: true,
          strength: 1,
          frequency: 0.5,
          damping: false,
          quality: 2,
          positionAmount: 1,
          gain: 1,
        },
        nz
      ),
      shape: { enabled: false },
    });
  const run1 = (cfg: any) => {
    const a = makeAnim(cfg);
    a.update(0.05);
    return snapParticles(a)[0];
  };
  const pQ0 = run1(mkNoise({ quality: 0 }));
  const pQ1 = run1(mkNoise({ quality: 1 }));
  const pQ2 = run1(mkNoise({ quality: 2 }));
  const pQDef = run1(
    makeBase({
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      noise: {
        enabled: true,
        strength: 1,
        frequency: 0.5,
        damping: false,
        positionAmount: 1,
        gain: 1,
      },
      shape: { enabled: false },
    })
  );
  chk(
    'quality 0/1/2 产出不同速度；缺省 quality ≡ 2（逐位相同）',
    !near(pQ0.vx, pQ2.vx, 1e-6) &&
      !near(pQ1.vx, pQ2.vx, 1e-6) &&
      pQDef.vx === pQ2.vx &&
      pQDef.vy === pQ2.vy &&
      pQDef.x === pQ2.x &&
      pQDef.y === pQ2.y,
    `q2=(${pQ2.vx.toFixed(4)},${pQ2.vy.toFixed(4)}) def=(${pQDef.vx.toFixed(
      4
    )},${pQDef.vy.toFixed(4)})`
  );
  const raw = curlAt(0, 0, 0, 2);
  const clampN = (n: number) => Math.max(-1, Math.min(1, n));
  const dt = 0.05;
  const baseP = run1(mkNoise({}));
  chk(
    'remap 关闭：基础速度 = curl(0,0,0) × strength × positionAmount × dt',
    near(baseP.vx, raw[0] * dt, 1e-5) && near(baseP.vy, raw[1] * dt, 1e-5),
    `v=(${baseP.vx.toFixed(5)},${baseP.vy.toFixed(5)}) exp=(${(
      raw[0] * dt
    ).toFixed(5)},${(raw[1] * dt).toFixed(5)})`
  );
  const pLin = run1(
    mkNoise({
      remapEnabled: true,
      remap: LIN(-1, 1),
    })
  );
  chk(
    'remapEnabled + linear(-1→1)：等于 clamp(n,-1,1)（fixture 公式）',
    near(pLin.vx, clampN(raw[0]) * dt, 1e-5) &&
      near(pLin.vy, clampN(raw[1]) * dt, 1e-5),
    `v=(${pLin.vx.toFixed(5)},${pLin.vy.toFixed(5)})`
  );
  const pId = run1(
    mkNoise({
      remapEnabled: true,
      remap: LIN(0, 1),
    })
  );
  chk(
    'remapEnabled + identity(0→1)：t=(n+1)/2，输出 (clamp(n)+1)/2',
    near(pId.vx, ((clampN(raw[0]) + 1) / 2) * dt, 1e-5) &&
      near(pId.vy, ((clampN(raw[1]) + 1) / 2) * dt, 1e-5),
    `v=(${pId.vx.toFixed(5)},${pId.vy.toFixed(5)})`
  );
  const pConst2 = run1(
    mkNoise({
      remapEnabled: true,
      remap: K(2),
    })
  );
  const pConst0 = run1(
    mkNoise({
      remapEnabled: true,
      remap: K(0),
    })
  );
  chk(
    'remapEnabled + 常量曲线 2 / 0：两轴恒为 2·dt / 0',
    near(pConst2.vx, 2 * dt, 1e-6) &&
      near(pConst2.vy, 2 * dt, 1e-6) &&
      near(pConst0.vx, 0, 1e-9) &&
      near(pConst0.vy, 0, 1e-9),
    `const2=(${pConst2.vx.toFixed(4)},${pConst2.vy.toFixed(4)}) const0=(${
      pConst0.vx
    },${pConst0.vy})`
  );
  const pSep = run1(
    mkNoise({
      separateAxes: true,
      strength: 1,
      strengthY: 1,
      strengthZ: 1,
      remapEnabled: true,
      remap: K(2),
      remapY: K(1),
      remapZ: K(0),
    })
  );
  chk(
    'separateAxes + remapX/Y/Z=2/1/0：vx=2·dt、vy=1·dt（逐轴 remap）',
    near(pSep.vx, 2 * dt, 1e-6) && near(pSep.vy, 1 * dt, 1e-6),
    `v=(${pSep.vx.toFixed(4)},${pSep.vy.toFixed(4)})`
  );
  const pRemapOff = run1(
    makeBase({
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      noise: {
        enabled: true,
        strength: 1,
        frequency: 0.5,
        damping: false,
        quality: 2,
        positionAmount: 1,
        gain: 1,
        remapEnabled: false,
        remap: K(2),
        remapY: K(5),
      },
      shape: { enabled: false },
    })
  );
  chk(
    'remapEnabled=false 时 remap 字段被忽略（逐位等于无 remap 基础）',
    pRemapOff.vx === baseP.vx && pRemapOff.vy === baseP.vy
  );
}

/* ── ④ Noise nodeQuat 本地 3D 采样 ── */
{
  console.log('\n[4] Noise nodeQuat 本地 3D 采样与投影');
  const nq = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2]; // Rx(-90°): local Y -> world -Z
  const mk = (withNq: boolean) =>
    makeBase({
      shape: {
        enabled: true,
        type: 10,
        radius: 2,
        radiusThickness: 0,
        arc: 0,
        arcMode: 0,
        boxX: 1,
        boxY: 1,
        offsetX: 0,
        offsetY: 0,
        rotZ: 0,
      },
      startSpeed: K(0),
      noise: {
        enabled: true,
        strength: 1,
        frequency: 0.5,
        damping: false,
        quality: 2,
        positionAmount: 1,
        gain: 1,
      },
      ...(withNq ? { nodeQuat: nq } : {}),
    });
  const aN = makeAnim(mk(true));
  aN.update(0.05);
  const pN = snapParticles(aN)[0];
  const H: any = ParticleAnimator.__noise;
  const V = new THREE.Vector3();
  // local position = (2,0,0) -> sample coords = local * freq/(s*u) = (1,0,0)
  H.curl3(1, 0, 0, V, 1, 0.5, 2, 2);
  const q = new THREE.Quaternion(nq[0], nq[1], nq[2], nq[3]);
  const w = new THREE.Vector3(V.x, V.y, V.z).applyQuaternion(q);
  const dt = 0.05;
  chk(
    'nodeQuat：本地坐标采样 curl(1,0,0) 后按节点四元数投影到世界 vx/vy/vz',
    near(pN.vx, w.x * dt, 1e-5) &&
      near(pN.vy, w.y * dt, 1e-5) &&
      near(pN.vz, w.z * dt, 1e-5),
    `v=(${pN.vx.toFixed(5)},${pN.vy.toFixed(5)},${pN.vz.toFixed(5)}) exp=(${(
      w.x * dt
    ).toFixed(5)},${(w.y * dt).toFixed(5)},${(w.z * dt).toFixed(5)})`
  );
  const a0 = makeAnim(mk(false));
  a0.update(0.05);
  const p0 = snapParticles(a0)[0];
  chk(
    '无 nodeQuat：继续走旧屏幕 p.x/p.y + 只加屏幕 vx/vy（vz=0）',
    near(p0.vx, V.x * dt, 1e-5) &&
      near(p0.vy, V.y * dt, 1e-5) &&
      near(p0.vz, 0, 1e-9) &&
      (Math.abs(pN.vy - p0.vy) > 1e-4 || Math.abs(pN.vz) > 1e-4),
    `noNq v=(${p0.vx.toFixed(4)},${p0.vy.toFixed(4)},${
      p0.vz
    }) nq v=(${pN.vx.toFixed(4)},${pN.vy.toFixed(4)},${pN.vz.toFixed(4)})`
  );
  {
    // 形状本地 (0,2,0) 经 Rx(-90°) 投影到世界 z=-2；噪声逆变换回本地 (0,2,0)
    // ⇒ 采样点 curl(0,1,0)，验证完整深度坐标参与本地采样。
    const aDepth = makeAnim(
      makeBase({
        shape: {
          enabled: true,
          type: 10,
          radius: 2,
          radiusThickness: 0,
          arc: 0,
          arcMode: 0,
          boxX: 1,
          boxY: 1,
          offsetX: 0,
          offsetY: 0,
          rotZ: 90,
        },
        startSpeed: K(0),
        nodeQuat: nq,
        noise: {
          enabled: true,
          strength: 1,
          frequency: 0.5,
          damping: false,
          quality: 2,
          positionAmount: 1,
          gain: 1,
        },
      })
    );
    aDepth.update(0.05);
    const pD = snapParticles(aDepth)[0];
    H.curl3(0, 1, 0, V, 1, 0.5, 2, 2);
    const wD = new THREE.Vector3(V.x, V.y, V.z).applyQuaternion(q);
    chk(
      'nodeQuat 形状深度：p.z≈-2 且噪声按本地 (0,1,0) 采样后旋回世界',
      near(pD.z, -2, 0.05) &&
        near(pD.vx, wD.x * dt, 1e-5) &&
        near(pD.vy, wD.y * dt, 1e-5) &&
        near(pD.vz, wD.z * dt, 1e-5),
      `p.z=${pD.z.toFixed(3)} v=(${pD.vx.toFixed(5)},${pD.vy.toFixed(
        5
      )},${pD.vz.toFixed(5)}) exp=(${(wD.x * dt).toFixed(5)},${(
        wD.y * dt
      ).toFixed(5)},${(wD.z * dt).toFixed(5)})`
    );
  }
}

/* ── ⑤ simulationSpace=world 完整 TRS 补偿 ── */
{
  console.log('\n[5] simulationSpace=world：mesh position/rotation/scale 补偿');
  const cfg = (space: string) =>
    burstCfg({ type: 10, radius: 2, arc: 0 }, 1, {
      simulationSpace: space,
      startSpeed: K(1),
      startSize: K(2),
      startLifetime: K(100),
    });
  const worldOf = (mesh: any, lx: number, ly: number) =>
    new THREE.Vector3(lx * mesh.scale.x, ly * mesh.scale.y, 0)
      .applyQuaternion(mesh.quaternion)
      .add(mesh.position);
  const velWorldOf = (mesh: any, vx: number, vy: number) =>
    new THREE.Vector3(vx * mesh.scale.x, vy * mesh.scale.y, 0).applyQuaternion(
      mesh.quaternion
    );
  for (const space of ['world', 'local']) {
    // 位置补偿用零初速（避免 update(0) 仍沿用上一帧 simDt 造成位移）
    const a = makeAnim(
      burstCfg({ type: 10, radius: 2, arc: 0 }, 1, {
        simulationSpace: space,
        startSpeed: K(0),
        startSize: K(2),
        startLifetime: K(100),
      })
    );
    a.update(0.05);
    const mesh = a.getMesh();
    const before = snapParticles(a)[0];
    const w0 = worldOf(mesh, before.x, before.y);
    mesh.position.set(5, 3, mesh.position.z);
    mesh.rotation.z = Math.PI / 2;
    mesh.scale.set(2, 3, 1);
    a.update(0);
    const after = snapParticles(a)[0];
    const w1 = worldOf(mesh, after.x, after.y);
    if (space === 'world') {
      chk(
        'world：mesh 平移+Z90°+非等比缩放后，粒子世界位置保持不动',
        near(w1.x, w0.x, 2e-4) && near(w1.y, w0.y, 2e-4),
        `w0=(${w0.x.toFixed(3)},${w0.y.toFixed(3)}) w1=(${w1.x.toFixed(
          3
        )},${w1.y.toFixed(3)})`
      );
    } else {
      chk(
        'local：mesh TRS 变更后粒子局部坐标不变（随发射器变换）',
        after.x === before.x &&
          after.y === before.y &&
          after.vx === before.vx &&
          after.vy === before.vy
      );
    }
  }
  {
    // 速度补偿用有初速粒子（不要求 update(0) 无位移）
    const a = makeAnim(cfg('world'));
    a.update(0.05);
    const mesh = a.getMesh();
    const before = snapParticles(a)[0];
    const vw0 = velWorldOf(mesh, before.vx, before.vy);
    mesh.position.set(5, 3, mesh.position.z);
    mesh.rotation.z = Math.PI / 2;
    mesh.scale.set(2, 3, 1);
    a.update(0);
    const after = snapParticles(a)[0];
    const vw1 = velWorldOf(mesh, after.vx, after.vy);
    chk(
      'world：世界速度经 inv(M_new)·M_old 补偿保持不动',
      near(vw1.x, vw0.x, 2e-4) && near(vw1.y, vw0.y, 2e-4),
      `v0=(${vw0.x.toFixed(3)},${vw0.y.toFixed(3)}) v1=(${vw1.x.toFixed(
        3
      )},${vw1.y.toFixed(3)})`
    );
  }
}

/* ── ⑥ PauseAndCatchup 运动历史重放 ── */
{
  console.log('\n[6] PauseAndCatchup：离屏运动历史重放 + 30s 上限');
  const origVisible = SceneMod.designFrame.visibleRectAtZ;
  const setRect = (l: number, r: number, b: number, t: number) => {
    SceneMod.designFrame.visibleRectAtZ = (_z: number) => ({
      left: l,
      right: r,
      bottom: b,
      top: t,
    });
  };
  try {
    setRect(-50, 50, -50, 50);
    const c = makeBase({
      cullingMode: 1,
      simulationSpace: 'world',
      looping: true,
      cycleSec: 100,
      startLifetime: K(100),
      startSpeed: K(0),
      maxNumParticles: 64,
      emission: { rateOverTime: K(10), bursts: [] },
      shape: { enabled: false },
      position: { x: 1000, y: 0, z: -1000 },
    });
    const a = makeAnim(c);
    const mesh = a.getMesh();
    for (let i = 0; i < 10; i++) {
      mesh.position.x += 1; // 1000 -> 1010（离屏 1.0s）
      a.update(0.1);
    }
    const paused = a.getSnapshot();
    chk(
      '离屏 10×0.1s：暂停且欠账≈1.0s（未实时模拟）',
      paused.systemTime === 0 &&
        paused.cullingPaused === true &&
        paused.catchupSec > 0.99 &&
        paused.catchupSec < 1.01,
      `t=${paused.systemTime} backlog=${paused.catchupSec}`
    );
    setRect(900, 1100, -50, 50);
    a.update(0);
    const res = a.getSnapshot();
    const ps = res.particles;
    const wx = ps.map((p: any) => mesh.position.x + p.x);
    const minX = Math.min(...wx);
    const maxX = Math.max(...wx);
    chk(
      '重新可见：补算按历史路径发射（world x 沿 1000→1010 分布）',
      ps.length >= 8 && minX >= 999.5 && maxX <= 1010.5 && maxX - minX > 5,
      `n=${ps.length} wx=[${minX.toFixed(2)},${maxX.toFixed(2)}]`
    );
    chk(
      '历史重放不是“全部落在当前发射器位置”的旧近似',
      wx.some((x: number) => x < 1005) && wx.some((x: number) => x > 1007),
      `samples=${wx.slice(0, 10).map((v: number) => v.toFixed(1))}`
    );
    // 30s 上限
    setRect(-50, 50, -50, 50);
    const c2 = makeBase({
      cullingMode: 1,
      looping: true,
      cycleSec: 100,
      startLifetime: K(100),
      maxNumParticles: 1,
      emission: { rateOverTime: K(0), bursts: [] },
      shape: { enabled: false },
      position: { x: 1000, y: 0, z: -1000 },
    });
    const a2 = makeAnim(c2);
    a2.update(40);
    setRect(900, 1100, -50, 50);
    a2.update(0);
    const res2 = a2.getSnapshot();
    chk(
      'PauseAndCatchup 补算上限 30s（离屏 40s 只补 30s）',
      near(res2.systemTime, 30, 0.02) && res2.catchupSec === 0,
      `systemTime=${res2.systemTime}`
    );
  } finally {
    SceneMod.designFrame.visibleRectAtZ = origVisible;
  }
}

/* ── ⑦ SubEmitter：manual API / inherit.duration / prewarm ── */
{
  console.log('\n[7] SubEmitter：manual API / inherit.duration / prewarm');
  const configs = (parentCfg: any, childCfg: any) => {
    const meshes = [parentCfg, childCfg];
    const created: any[] = [];
    const factory = (cfg: any) => {
      created.push(cfg);
      const a = new ParticleAnimator(
        Object.assign({}, cfg),
        new THREE.Texture()
      );
      created[created.length - 1].__anim = a;
      return a;
    };
    const parent = new ParticleAnimator(parentCfg, new THREE.Texture());
    parent.configureSubEmitters({ meshes } as any, factory as any);
    return { parent, created, meshes };
  };
  const dur = REF.sub_emitter_inherit_duration;
  for (const inherit of [['duration'], 'nothing']) {
    const pCfg = makeBase({
      name: 'sdur_p',
      cycleSec: dur.parent_system_duration,
      startLifetime: K(dur.parent_particle_lifetime),
      maxNumParticles: 4,
      looping: false,
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      shape: { enabled: false },
      subEmitters: [{ target: 'sdur_c', trigger: 'manual', inherit }],
    });
    const cCfg = makeBase({
      name: 'sdur_c',
      subOnly: true,
      maxNumParticles: 4,
      startLifetime: LIN(
        dur.child_main_curves.startLifetime.v0,
        dur.child_main_curves.startLifetime.v1
      ),
      startSpeed: LIN(
        dur.child_main_curves.startSpeed.v0,
        dur.child_main_curves.startSpeed.v1
      ),
      startSize: LIN(
        dur.child_main_curves.startSize.v0,
        dur.child_main_curves.startSize.v1
      ),
      startSizeY: LIN(
        dur.child_main_curves.startSize.v0,
        dur.child_main_curves.startSize.v1
      ),
      startRotation: LIN(
        dur.child_main_curves.startRotation_deg.v0,
        dur.child_main_curves.startRotation_deg.v1
      ),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      shape: { enabled: false },
    });
    const rig = configs(pCfg, cCfg);
    for (let i = 0; i < 20; i++) rig.parent.update(0.1); // parent age = 2.0
    const fired = rig.parent.triggerManualSubEmitter(0);
    rig.parent.update(0.1); // 推进子实例（首帧 pendingDt=null）
    const childAnim = rig.created[0] && (rig.created[0] as any).__anim;
    const cp = childAnim ? snapParticles(childAnim)[0] : null;
    const exp = dur.observed_at_parent_age_over_life_0_2;
    chk(
      `manual 触发（inherit=${JSON.stringify(
        inherit
      )}）→ 子 MainModule 按父粒子 age/life=0.2 采样（fixture：life=3/speed=2/size=3）`,
      fired === 1 &&
        !!cp &&
        near(cp.life, exp.startLifetime, 1e-3) &&
        near(cp.vx, exp.startSpeed, 1e-3) &&
        near(cp.size, exp.startSize, 1e-3),
      cp ? `life=${cp.life} vx=${cp.vx} size=${cp.size}` : 'no child particle'
    );
    chk(
      `manual 触发（inherit=${JSON.stringify(
        inherit
      )}）→ startRotation 按 0.2 采样（引擎屏幕反号）：|rotDeg|≈${
        exp.startRotation_deg
      }`,
      !!cp && near(Math.abs(cp.rotDeg), exp.startRotation_deg, 0.2),
      cp ? `rotDeg=${cp.rotDeg}` : 'no child'
    );
  }
  {
    // 无效 index / 非 manual 返回 0
    const pCfg = makeBase({
      name: 'sm_p',
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      shape: { enabled: false },
      subEmitters: [{ target: 'sm_c', trigger: 'birth', inherit: 'nothing' }],
    });
    const cCfg = makeBase({
      name: 'sm_c',
      subOnly: true,
      shape: { enabled: false },
    });
    const rig = configs(pCfg, cCfg);
    rig.parent.update(0.05);
    chk(
      'triggerManualSubEmitter 对非 manual 绑定/越界 index 返回 0',
      rig.parent.triggerManualSubEmitter(0) === 0 &&
        rig.parent.triggerManualSubEmitter(99) === 0
    );
  }
  {
    // prewarm 期间触发子发射器
    const pCfg = makeBase({
      name: 'spw_p',
      prewarm: true,
      cycleSec: 1,
      looping: true,
      startLifetime: K(1),
      maxNumParticles: 2,
      emission: { rateOverTime: K(2), bursts: [] },
      shape: { enabled: false },
      subEmitters: [{ target: 'spw_c', trigger: 'birth', inherit: 'nothing' }],
    });
    const cCfg = makeBase({
      name: 'spw_c',
      subOnly: true,
      maxNumParticles: 2,
      startLifetime: K(10),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      shape: { enabled: false },
    });
    const rig = configs(pCfg, cCfg);
    const pool = rig.parent
      .getSubEmitterSnapshot()
      .pools.find((p: any) => p.trigger === 'birth');
    const childAnim = rig.created[0] && (rig.created[0] as any).__anim;
    const csnap = childAnim ? childAnim.getSnapshot() : null;
    chk(
      'constructor prewarm 推迟到 subEmitters 绑定后执行：预热触发 birth 子发射器且有子粒子',
      !!pool && pool.triggers >= 1 && !!csnap && csnap.count >= 1,
      `triggers=${pool?.triggers} childCount=${csnap?.count} created=${rig.created.length}`
    );
  }
}

/* ── ⑧ fixture 其余项的引擎对照（Hermite / shapes / trail / rateOverDistance / ringBuffer） ── */
{
  console.log('\n[8] Unity fixture 其余语义对照');
  const herm = REF.curves_hermite;
  const cH = makeBase({
    startLifetime: K(2),
    startSize: K(100),
    sizeModule: {
      enabled: true,
      curve: {
        mode: 1,
        a: 1,
        b: 0,
        keysA: herm.keys,
        keysB: [],
        tangentsA: herm.tangents,
      },
    },
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    shape: { enabled: false },
  });
  const aH = makeAnim(cH);
  for (let i = 0; i < 3; i++) aH.update(1 / 3);
  const pH = snapParticles(aH)[0];
  chk(
    'fixture Hermite：t=0.5 采样值 0.375（引擎 size=37.5）',
    near(pH.size, 100 * herm.samples[0].value, 0.05),
    `size=${pH.size}`
  );

  const shp = REF.shapes_donut_boxshell;
  const dcfg = burstCfg(
    {
      type: 17,
      radius: shp.donut.radius,
      donutRadius: shp.donut.donutRadius,
      radiusThickness: shp.donut.radiusThickness,
      boxX: 1,
      boxY: 1,
      boxZ: 1,
    },
    200,
    { startSpeed: K(1) }
  );
  const aD = makeAnim(dcfg);
  aD.update(0.05);
  const pd = snapParticles(aD);
  let donutOk = pd.length === 200;
  for (const p of pd) {
    const bx = p.x - p.vx * p.age;
    const by = p.y - p.vy * p.age;
    const bz = p.z - p.vz * p.age;
    const rxy = Math.hypot(bx, by);
    if (
      rxy < shp.donut.rxy_range[0] - 0.01 ||
      rxy > shp.donut.rxy_range[1] + 0.01 ||
      !near(Math.hypot(rxy - shp.donut.radius, bz), shp.donut.tube_radius, 0.02)
    ) {
      donutOk = false;
      break;
    }
  }
  chk('fixture Donut：rxy∈[3,7]、tube≈2、方向向外', donutOk);

  const bcfg = burstCfg(
    {
      type: 15,
      boxX: shp.box_shell.scale[0],
      boxY: shp.box_shell.scale[1],
      boxZ: shp.box_shell.scale[2],
      boxThickness: shp.box_shell.thickness,
    },
    200,
    { startSpeed: K(1) }
  );
  const aB = makeAnim(bcfg);
  aB.update(0.05);
  const pb = snapParticles(aB);
  let shellOk = pb.length === 200;
  for (const p of pb) {
    const bx = p.x - p.vx * p.age;
    const by = p.y - p.vy * p.age;
    const bz = p.z - p.vz * p.age;
    const m = Math.max(
      Math.abs(bx) / (shp.box_shell.scale[0] / 2),
      Math.abs(by) / (shp.box_shell.scale[1] / 2),
      Math.abs(bz) / (shp.box_shell.scale[2] / 2)
    );
    if (!near(m, 1, 0.01) || !near(p.vx, 1, 1e-6)) {
      shellOk = false;
      break;
    }
  }
  chk('fixture BoxShell：表面 maxnorm≈1、方向 +Z(emitDir)', shellOk);

  // Trail RepeatPerSegment / Static 最小 fixture 对照
  const trailCfg = (mode: number) =>
    makeBase({
      startLifetime: K(10),
      startSize: K(4),
      startSpeed: K(0),
      velocity: { enabled: true, x: K(10), y: K(0), speedModifier: 1 },
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      shape: { enabled: false },
      trail: {
        enabled: true,
        lifetime: 0.5,
        minVertexDistance: 0.1,
        width: K(2),
        textureMode: mode,
        colorOverTrailAlpha: [],
        colorOverLifetimeAlpha: [],
        maxPoints: 8,
      },
    });
  const aT3 = makeAnim(trailCfg(3));
  for (let i = 0; i < 4; i++) aT3.update(0.1);
  const g3 = geom(aT3);
  const segU = (g: any, seg: number): [number, number] => {
    const i = seg * 6 * 2;
    return [g.uv[i], g.uv[i + 4]];
  };
  const s0 = segU(g3, 0);
  const s1 = segU(g3, 1);
  chk(
    'fixture trail RepeatPerSegment(3)：相邻段 u 递增 fixture.uv_step_per_segment=1',
    near(s0[1] - s0[0], 1, 1e-4) &&
      near(s1[1] - s1[0], 1, 1e-4) &&
      near(s1[0] - s0[0], 1, 1e-4),
    `seg0=${s0.map((v: number) => v.toFixed(3))} seg1=${s1.map((v: number) =>
      v.toFixed(3)
    )}`
  );
  const aT4 = makeAnim(trailCfg(4));
  for (let i = 0; i < 4; i++) aT4.update(0.1);
  const histU = (aT4 as any).particles[0].trail
    .filter((q: any) => q)
    .map((q: any) => q.u);
  chk(
    'fixture trail Static(4)：历史点 u ≤ 0（负累计行程，记录后冻结）',
    histU.length >= 2 && histU.every((u: number) => u <= 1e-9)
  );

  // rateOverDistance fixture
  const cRO = makeBase({
    startSpeed: K(0),
    maxNumParticles: 16,
    emission: {
      rateOverTime: K(0),
      rateOverDistance: K(REF.rate_over_distance.rate),
      bursts: [],
    },
    shape: { enabled: false },
  });
  const aRO = makeAnim(cRO);
  aRO.update(0.1);
  aRO.getMesh().position.x += REF.rate_over_distance.unit_move;
  aRO.update(0.1);
  const ro = snapParticles(aRO);
  chk(
    'fixture rateOverDistance：rate=2 移动 1 单位发 2 颗，沿路径 0.5 / 1.0',
    ro.length === REF.rate_over_distance.emitted &&
      near(REF.rate_over_distance.unit_move + ro[0].x, 0.5, 1e-3) &&
      near(REF.rate_over_distance.unit_move + ro[1].x, 1.0, 1e-3)
  );

  // Ring buffer fixtures
  const rb1 = makeBase({
    ringBufferMode: 1,
    looping: true,
    cycleSec: 100,
    startLifetime: K(0.2),
    maxNumParticles: 1,
    startSpeed: K(0),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    shape: { enabled: false },
  });
  const aR1 = makeAnim(rb1);
  for (let i = 0; i < 10; i++) aR1.update(0.1);
  const rp1 = snapParticles(aR1);
  const rp1raw = (aR1 as any).particles;
  chk(
    'fixture Ring Buffer PauseUntilReplaced(1)：寿命到点后 age 钳在 life 且仍保留',
    rp1.length === 1 &&
      near(rp1raw[0].age, rp1raw[0].life, 1e-6) &&
      rp1raw[0].ringPaused === true
  );
  const rb2 = makeBase({
    ringBufferMode: 2,
    looping: true,
    cycleSec: 100,
    startLifetime: K(0.2),
    ringBufferLoopRange: [0, 1],
    maxNumParticles: 1,
    startSpeed: K(0),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    shape: { enabled: false },
  });
  const aR2 = makeAnim(rb2);
  for (let i = 0; i < 7; i++) aR2.update(0.1);
  const r2raw = (aR2 as any).particles[0];
  chk(
    'fixture Ring Buffer LoopUntilReplaced(2)：寿命进度在区间内回绕（<life）',
    !!r2raw && r2raw.age >= 0 && r2raw.age < r2raw.life
  );
}

console.log('\n──────────────────────────────────────────────────────────────');
console.log(`结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
