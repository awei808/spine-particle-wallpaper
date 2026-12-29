/**
 * 123 · 回归：粒子 P1 模块运行时（2026-12-21）
 *
 * 覆盖：
 *   ① `sizeModule.separateAxes`（`y`/`z` 曲线；X/Y 独立、z 仅数据）
 *   ② `rotationSeparateAxes`（`rotationCurve` 仍为 Z；X/Y 3D 投影）
 *   ③ `rotation3D` 初始旋转（`startRotationX/Y/Z`；2D 正交投影近似）
 *   ④ `ringBufferMode` 1=PauseUntilReplaced / 2=LoopUntilReplaced + `ringBufferLoopRange`
 *   ⑤ `cullingMode`（离屏剔除已于 2026-12-25 移除 ⇒ 0/1/2/3 均连续模拟）
 *   ⑥ `simulationSpace: 'world'`（静止发射器轨迹等价 + 解除 InheritVelocity Local 守卫）
 *   ⑦ `customData.vectors`（keyed object；stream0 c0/c1 落到 UV 平移，其余 metadata-only）
 *
 * 用法：`npx ts-node --transpile-only _regress/123_回归_粒子P1模块.ts`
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
const MODE1 = (a: number, keysA: number[][]): any => ({
  mode: 1,
  a,
  b: 0,
  keysA,
  keysB: [],
});

function makeBase(over: any = {}): any {
  const c: any = {
    type: 'particle',
    name: 't123',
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
    looping: false,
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

function run(c: any, seconds: number, dt = 1 / 60): any {
  const a: any = new ParticleAnimator(c, new THREE.Texture());
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) a.update(dt);
  return a;
}

function bounds(a: any): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
} {
  const arr = a.geometry.getAttribute('position').array as Float32Array;
  const n = a.geometry.drawRange.count;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = arr[i * 3];
    const y = arr[i * 3 + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY };
}

console.log('='.repeat(78));
console.log(
  '123 · 粒子 P1 模块（分轴 Size/Rotation、rotation3D、ring、culling、world、CustomData）'
);
console.log('='.repeat(78));

/* ── ① sizeModule.separateAxes ── */
{
  console.log('\n[1] Size over Lifetime separateAxes');
  const sep = makeBase({
    sizeModule: {
      enabled: true,
      curve: K(2),
      separateAxes: true,
      y: K(0.5),
      z: K(9),
    },
  });
  const a = run(sep, 0.5);
  const s = a.getSnapshot().particles[0];
  const b = bounds(a);
  chk(
    'X=curve(2)、Y=y(0.5)、Z 不参与 2D 渲染（snapshot）',
    near(s.size, 200) && near(s.sizeY, 50),
    `size=${s.size} sizeY=${s.sizeY}`
  );
  chk(
    'quad 实际宽高 = 200 × 50（Y 不再跟随 X）',
    near(b.maxX - b.minX, 200) && near(b.maxY - b.minY, 50),
    `w=${(b.maxX - b.minX).toFixed(2)} h=${(b.maxY - b.minY).toFixed(2)}`
  );
  const noSep = makeBase({
    sizeModule: { enabled: true, curve: K(2), y: K(0.5), z: K(9) },
  });
  const a2 = run(noSep, 0.5);
  const s2 = a2.getSnapshot().particles[0];
  const b2 = bounds(a2);
  chk(
    'separateAxes 缺省/false ⇒ Y 跟随 X（旧行为）',
    near(s2.sizeY, 200) &&
      near(b2.maxX - b2.minX, 200) &&
      near(b2.maxY - b2.minY, 200),
    `sizeY=${s2.sizeY} w=${(b2.maxX - b2.minX).toFixed(2)}`
  );
  const sepCurve = makeBase({
    sizeModule: {
      enabled: true,
      curve: MODE1(1, [
        [0, 1],
        [1, 2],
      ]),
      separateAxes: true,
      y: MODE1(1, [
        [0, 3],
        [1, 1],
      ]),
    },
    startLifetime: K(10),
  });
  const a3 = run(sepCurve, 5);
  const s3 = a3.getSnapshot().particles[0];
  chk(
    'X/Y 各自按寿命采样不同曲线（t=0.5: X=1.5, Y=2）',
    near(s3.size, 150) && near(s3.sizeY, 200),
    `size=${s3.size} sizeY=${s3.sizeY}`
  );
}

/* ── ② rotationSeparateAxes ── */
{
  console.log('\n[2] Rotation over Lifetime separateAxes (Z + X/Y 投影)');
  const wx = 0.8;
  const wy = 0.5;
  const sep = makeBase({
    rotationEnabled: true,
    rotationSeparateAxes: true,
    rotationCurve: K(0),
    rotationCurveX: K(wx),
    rotationCurveY: K(wy),
    startLifetime: K(10),
  });
  const a = run(sep, 0.5);
  const s = a.getSnapshot().particles[0];
  let x0 = 1,
    y0 = 0,
    z0 = 0;
  let x1 = 0,
    y1 = 1,
    z1 = 0;
  for (let i = 0; i < 30; i++) {
    const ax = wx / 60;
    const ay = wy / 60;
    let ca = Math.cos(ax),
      sa = Math.sin(ax);
    let ny = y0 * ca - z0 * sa,
      nz = y0 * sa + z0 * ca;
    y0 = ny;
    z0 = nz;
    ny = y1 * ca - z1 * sa;
    nz = y1 * sa + z1 * ca;
    y1 = ny;
    z1 = nz;
    ca = Math.cos(ay);
    sa = Math.sin(ay);
    let nx = x0 * ca + z0 * sa;
    nz = -x0 * sa + z0 * ca;
    x0 = nx;
    z0 = nz;
    nx = x1 * ca + z1 * sa;
    nz = -x1 * sa + z1 * ca;
    x1 = nx;
    z1 = nz;
  }
  chk(
    'rotationSeparateAxes X/Y 按相机轴积分并投影到 tiltBasis',
    s.tiltBasis &&
      near(s.tiltBasis[0], x0, 2e-3) &&
      near(s.tiltBasis[1], y0, 2e-3) &&
      near(s.tiltBasis[2], x1, 2e-3) &&
      near(s.tiltBasis[3], y1, 2e-3),
    `got=${JSON.stringify(
      s.tiltBasis && s.tiltBasis.map((v: number) => +v.toFixed(3))
    )} exp=${[x0, y0, x1, y1].map((v) => +v.toFixed(3))}`
  );
  const b = bounds(a);
  chk(
    'X/Y 旋转真的改变几何（非平面旋转）',
    b.maxX - b.minX < 199.9 || b.maxY - b.minY < 199.9,
    `w=${(b.maxX - b.minX).toFixed(2)} h=${(b.maxY - b.minY).toFixed(2)}`
  );
  const off = makeBase({
    rotationEnabled: true,
    rotationSeparateAxes: false,
    rotationCurve: K(0),
    rotationCurveX: K(wx),
    rotationCurveY: K(wy),
    startLifetime: K(10),
  });
  const a2 = run(off, 0.5);
  const s2 = a2.getSnapshot().particles[0];
  const b2 = bounds(a2);
  chk(
    'separateAxes=false ⇒ X/Y 曲线被忽略（旧行为）',
    s2.tiltBasis === null &&
      near(b2.maxX - b2.minX, 100) &&
      near(b2.maxY - b2.minY, 100),
    `tilt=${JSON.stringify(s2.tiltBasis)} w=${(b2.maxX - b2.minX).toFixed(2)}`
  );
  const zOnly = makeBase({
    rotationEnabled: true,
    rotationSeparateAxes: true,
    rotationCurve: K(1),
    rotationCurveX: K(0),
    rotationCurveY: K(0),
    startLifetime: K(10),
  });
  const a3 = run(zOnly, 1.0);
  const s3 = a3.getSnapshot().particles[0];
  chk(
    'rotationCurve 仍为 Z 轴屏幕滚转（1 rad/s，取反号）',
    near((s3.rotDeg * Math.PI) / 180, -1, 1e-3),
    `rotDeg=${s3.rotDeg.toFixed(3)}`
  );
}

/* ── ③ rotation3D 初始旋转 ── */
{
  console.log('\n[3] InitialModule rotation3D 初始旋转');
  const rx = 1.0;
  const ry = 0.5;
  const rz = 0.3;
  const a = run(
    makeBase({
      startRotation3D: true,
      startRotationX: K(rx),
      startRotationY: K(ry),
      startRotationZ: K(rz),
      startRotation: K(0),
    }),
    0.2
  );
  const s = a.getSnapshot().particles[0];
  const ex = [Math.cos(ry), 0, -Math.sin(ry)];
  const ey = [
    Math.sin(ry) * Math.sin(rx),
    Math.cos(rx),
    Math.cos(ry) * Math.sin(rx),
  ];
  chk(
    'startRotation3D 投影基 = Rx(startX)/Ry(startY)（Rz 走屏幕滚转）',
    s.tiltBasis &&
      near(s.tiltBasis[0], ex[0]) &&
      near(s.tiltBasis[1], ex[1]) &&
      near(s.tiltBasis[2], ey[0]) &&
      near(s.tiltBasis[3], ey[1]),
    `basis=${JSON.stringify(
      s.tiltBasis && s.tiltBasis.map((v: number) => +v.toFixed(4))
    )}`
  );
  chk(
    'startRotationZ 仍以取反的屏幕滚转进入 rotDeg',
    near((s.rotDeg * Math.PI) / 180, -rz, 1e-4),
    `rotDeg=${s.rotDeg.toFixed(3)}`
  );
  const half = 50;
  const pts: number[][] = [];
  // Unity 2022.3 P1Probe: Billboard View = full 3D R = Ry(ry)·Rx(rx)·Rz(-rz)
  // (the old test mirrored the wrong 2×2-only projection order).
  const cxA = Math.cos(rx);
  const sxA = Math.sin(rx);
  const cyA = Math.cos(ry);
  const syA = Math.sin(ry);
  const czA = Math.cos(-rz);
  const szA = Math.sin(-rz);
  // R = Ry(ry) Rx(rx) Rz(-rz), row-major
  const R = [
    cyA * czA + syA * sxA * szA,
    -cyA * szA + syA * sxA * czA,
    syA * cxA,
    cxA * szA,
    cxA * czA,
    -sxA,
    -syA * czA + cyA * sxA * szA,
    syA * szA + cyA * sxA * czA,
    cyA * cxA,
  ];
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      const lxv = sx * half;
      const lyv = sy * half;
      pts.push([R[0] * lxv + R[1] * lyv, R[3] * lxv + R[4] * lyv]);
    }
  }
  const expMinX = Math.min(...pts.map((p) => p[0]));
  const expMaxX = Math.max(...pts.map((p) => p[0]));
  const expMinY = Math.min(...pts.map((p) => p[1]));
  const expMaxY = Math.max(...pts.map((p) => p[1]));
  const b = bounds(a);
  chk(
    'quad 顶点 = 3D 投影 + 屏幕滚转（逐角匹配）',
    near(b.minX, expMinX) &&
      near(b.maxX, expMaxX) &&
      near(b.minY, expMinY) &&
      near(b.maxY, expMaxY),
    `got=[${b.minX.toFixed(1)},${b.maxX.toFixed(1)},${b.minY.toFixed(
      1
    )},${b.maxY.toFixed(1)}] exp=[${expMinX.toFixed(1)},${expMaxX.toFixed(
      1
    )},${expMinY.toFixed(1)},${expMaxY.toFixed(1)}]`
  );
  const area = (b.maxX - b.minX) * (b.maxY - b.minY);
  chk(
    'rotation3D 非平凡（宽度被 Y、高度被 X 压缩）',
    area > 0 && area < 200 * 200,
    `bboxArea=${area.toFixed(0)}`
  );

  const fallbackZ = run(
    makeBase({
      startRotation3D: true,
      startRotationX: K(0),
      startRotationY: K(0),
      startRotation: K(0.4),
    }),
    0.2
  );
  const sf = fallbackZ.getSnapshot().particles[0];
  chk(
    'startRotationZ 缺省 ⇒ 回退 legacy startRotation（0.4 rad）',
    near((sf.rotDeg * Math.PI) / 180, -0.4, 1e-4) && sf.tiltBasis === null,
    `rotDeg=${sf.rotDeg.toFixed(3)}`
  );

  const legacy = run(
    makeBase({
      startRotation3D: false,
      startRotationX: K(rx),
      startRotationY: K(ry),
      startRotationZ: K(rz),
      startRotation: K(0.2),
    }),
    0.2
  );
  const sl = legacy.getSnapshot().particles[0];
  chk(
    'rotation3D=false ⇒ 忽略 X/Y/Z，只用 legacy startRotation',
    sl.tiltBasis === null && near((sl.rotDeg * Math.PI) / 180, -0.2, 1e-4),
    `tilt=${JSON.stringify(sl.tiltBasis)} rotDeg=${sl.rotDeg.toFixed(3)}`
  );
}

/* ── ④ ringBufferMode / ringBufferLoopRange ── */
{
  console.log('\n[4] Ring buffer mode 1/2 + loopRange');
  const pauseCfg = makeBase({
    maxNumParticles: 2,
    looping: false,
    startLifetime: K(1),
    startSize: K(20),
    velocity: { enabled: true, x: K(10), y: K(0), speedModifier: 1 },
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(2) }] },
    ringBufferMode: 1,
  });
  const ap = run(pauseCfg, 3.0);
  const sp = ap.getSnapshot();
  const pxs = sp.particles.map((p: any) => p.x);
  chk(
    'mode 1 PauseUntilReplaced：寿命到点后保留（count 不归零、age=life）',
    sp.count === 2 && sp.particles.every((p: any) => near(p.age, 1, 1e-6)),
    `count=${sp.count} age=${sp.particles
      .map((p: any) => p.age.toFixed(3))
      .join(',')}`
  );
  chk(
    'mode 1 只钳 age：速度/模块继续积分（3s 后 x≈30，Unity PauseUntilReplaced）',
    pxs.every((x: number) => near(x, 30, 0.5)) &&
      near(ap.particles[0].x, ap.particles[1].x, 1e-6),
    `x=${pxs.map((x: number) => x.toFixed(3)).join(',')}`
  );
  const replaceCfg = makeBase({
    maxNumParticles: 2,
    looping: true,
    cycleSec: 1,
    startLifetime: K(1),
    startSize: K(20),
    velocity: { enabled: true, x: K(10), y: K(0), speedModifier: 1 },
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    ringBufferMode: 1,
  });
  const ar = run(replaceCfg, 2.5, 0.05);
  const births = ar.particles.map((p: any) => p.birthTime);
  chk(
    'mode 1 容量满时 FIFO 替换最旧（cap=2 始终 2 颗，birth=1/2）',
    ar.particles.length === 2 &&
      near(Math.min(...births), 1, 0.06) &&
      near(Math.max(...births), 2, 0.06),
    `births=${births.map((v: number) => v.toFixed(2)).join(',')}`
  );
  const ring = run(
    makeBase({
      maxNumParticles: 1,
      looping: true,
      cycleSec: 1,
      startLifetime: K(5),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    }),
    2.2,
    0.05
  );
  chk(
    'mode=0（缺省）满员拒发：旧行为保持（birth 仍为 0）',
    ring.particles.length === 1 && near(ring.particles[0].birthTime, 0, 1e-6),
    `birth=${ring.particles[0] && ring.particles[0].birthTime}`
  );
  const dead = run(
    makeBase({
      maxNumParticles: 1,
      looping: false,
      startLifetime: K(1),
      ringBufferMode: 0,
    }),
    1.5
  );
  chk('mode=0 寿命到点回收（旧行为）', dead.particles.length === 0);

  const loopCfg = makeBase({
    maxNumParticles: 1,
    looping: false,
    cycleSec: 1,
    startLifetime: K(2),
    startSize: K(100),
    velocity: { enabled: true, x: K(10), y: K(0), speedModifier: 1 },
    sizeModule: {
      enabled: true,
      curve: MODE1(1, [
        [0, 1],
        [1, 2],
      ]),
    },
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    ringBufferMode: 2,
  });
  const al = run(loopCfg, 2.5, 0.05);
  const sl = al.getSnapshot();
  const pl = sl.particles[0];
  chk(
    'mode 2 LoopUntilReplaced：looping=false 也永不消亡（count=1）',
    sl.count === 1,
    `count=${sl.count}`
  );
  chk(
    'mode 2 寿命回绕：t=2.5s 时 age=0.5s 且曲线同步回绕',
    pl && near(pl.age, 0.5, 1e-6) && near(pl.size, 125, 0.5),
    pl ? `age=${pl.age.toFixed(3)} size=${pl.size.toFixed(2)}` : 'no particle'
  );
  chk(
    'mode 2 物理状态不重置：x 连续累积到 25',
    pl && near(pl.x, 25, 1e-2),
    pl ? `x=${pl.x.toFixed(3)}` : ''
  );
  const loopRange = run(
    makeBase({
      maxNumParticles: 1,
      looping: false,
      startLifetime: K(10),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      ringBufferMode: 2,
      ringBufferLoopRange: [0.2, 0.8],
    }),
    8.5,
    0.05
  );
  const sr = loopRange.getSnapshot().particles[0];
  chk(
    'ringBufferLoopRange [0.2,0.8]：u=0.85 回绕到 0.25（age=2.5）',
    sr && near(sr.age, 2.5, 1e-6),
    sr ? `age=${sr.age.toFixed(4)}` : ''
  );
  const beforeRange = run(
    makeBase({
      maxNumParticles: 1,
      looping: false,
      startLifetime: K(10),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      ringBufferMode: 2,
      ringBufferLoopRange: [0.2, 0.8],
    }),
    1.0,
    0.05
  );
  const sbr = beforeRange.getSnapshot().particles[0];
  chk(
    'ringBufferLoopRange：到达 end 前按真实年龄前进（1s age=1）',
    sbr && near(sbr.age, 1.0, 1e-6),
    sbr ? `age=${sbr.age.toFixed(4)}` : ''
  );
  const badRange = run(
    makeBase({
      maxNumParticles: 1,
      looping: false,
      startLifetime: K(2),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      ringBufferMode: 2,
      ringBufferLoopRange: [0.8, 0.2],
    }),
    2.5,
    0.05
  );
  const sbad = badRange.getSnapshot().particles[0];
  chk(
    '非法 loopRange (end<=start) 回退 [0,1]（t=2.5 age=0.5）',
    sbad && near(sbad.age, 0.5, 1e-6),
    sbad ? `age=${sbad.age.toFixed(4)}` : ''
  );
  const loopRepl = run(
    makeBase({
      maxNumParticles: 1,
      looping: true,
      cycleSec: 1,
      startLifetime: K(5),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      ringBufferMode: 2,
    }),
    2.2,
    0.05
  );
  chk(
    'mode 2 满员 FIFO 替换（cap=1 ⇒ 最新 birth ≈ 2）',
    loopRepl.particles.length === 1 &&
      near(loopRepl.particles[0].birthTime, 2, 0.06),
    `birth=${
      loopRepl.particles[0] && loopRepl.particles[0].birthTime.toFixed(3)
    }`
  );
}

/* ── ⑤ cullingMode ── */
{
  console.log('\n[5] cullingMode（离屏剔除已移除 ⇒ 0/1/2/3 均连续模拟）');
  const runs: any[] = [];
  for (const cm of [0, 1, 2, 3]) {
    const a = run(
      makeBase({
        cullingMode: cm,
        position: { x: 1e6, y: 1e6, z: -1000 },
        startLifetime: K(10),
        velocity: { enabled: true, x: K(10), y: K(0), speedModifier: 1 },
      }),
      1.0
    );
    runs.push(a.getSnapshot());
  }
  const base0 = JSON.stringify(runs[0].particles);
  const eq1 = JSON.stringify(runs[1].particles) === base0;
  const eq2 = JSON.stringify(runs[2].particles) === base0;
  const eq3 = JSON.stringify(runs[3].particles) === base0;
  chk(
    '离屏剔除已移除：cullingMode 1/2/3 与 0 产生相同轨迹',
    eq1 && eq2 && eq3 && near(runs[0].particles[0].x, 10, 1e-3),
    `eq=${eq1}/${eq2}/${eq3} x=${runs[0].particles[0].x.toFixed(4)}`
  );
  chk(
    'snapshot 暴露 cullingMode；未声明默认 0',
    runs[0].cullingMode === 0 &&
      runs[1].cullingMode === 1 &&
      runs[3].cullingMode === 3
  );
  const inv = run(makeBase({ cullingMode: 9 }), 0.2);
  chk('非法 cullingMode 归 0', inv.getSnapshot().cullingMode === 0);
}

/* ── ⑥ simulationSpace ── */
{
  console.log('\n[6] simulationSpace world/local');
  const local = run(
    makeBase({
      simulationSpace: 'local',
      velocity: { enabled: true, x: K(10), y: K(0), speedModifier: 1 },
      startLifetime: K(10),
    }),
    1.0
  );
  const world = run(
    makeBase({
      simulationSpace: 'world',
      velocity: { enabled: true, x: K(10), y: K(0), speedModifier: 1 },
      startLifetime: K(10),
    }),
    1.0
  );
  chk(
    '静止发射器：world/local 轨迹逐位相同（两者 x=10）',
    near(world.particles[0].x, 10, 1e-3) &&
      near(local.particles[0].x, world.particles[0].x, 1e-9) &&
      local.getSnapshot().simulationSpace === 'local' &&
      world.getSnapshot().simulationSpace === 'world',
    `x=${world.particles[0].x.toFixed(3)}`
  );
  const iv = (ss: any, nested?: number) =>
    run(
      makeBase({
        simulationSpace: ss,
        startLifetime: K(10),
        inheritVelocity: {
          enabled: true,
          mode: 0,
          curve: K(1),
          emitterVelocity: [10, 0],
          simulationSpace: nested,
        },
      }),
      1.0
    );
  const ivLocal = iv('local');
  const ivWorld = iv('world');
  const ivAbsentNested = iv(undefined, 1);
  chk(
    'InheritVelocity：simulationSpace=world 解除 Local 守卫（x=10）',
    near(ivWorld.particles[0].x, 10, 1e-3),
    `x=${ivWorld.particles[0].x.toFixed(3)}`
  );
  chk(
    'InheritVelocity：local/缺省仍忽略（x=0）',
    near(ivLocal.particles[0].x, 0, 1e-6),
    `x=${ivLocal.particles[0].x.toFixed(3)}`
  );
  chk(
    '旧字段 inheritVelocity.simulationSpace=1 仍生效（兼容）',
    near(ivAbsentNested.particles[0].x, 10, 1e-3),
    `x=${ivAbsentNested.particles[0].x.toFixed(3)}`
  );
}

/* ── ⑦ customData vectors（stream/component） ── */
{
  console.log('\n[7] CustomData 2×4 stream/component');
  const legacy = run(
    makeBase({
      customData: { enabled: true, offon: 1, curve: K(0.5) },
    }),
    0.5
  );
  const uvL = legacy.getUvOffset();
  const uvsL = legacy.geometry.getAttribute('uv').array as Float32Array;
  chk(
    'legacy customData.curve：只平移 _Texture 的 u（0.5），v 不动',
    near(uvL.u, 0.5, 1e-6) &&
      near(uvL.v, 0, 1e-6) &&
      near(uvsL[0], 0.5, 1e-6) &&
      near(uvsL[1], 0, 1e-6),
    `uv=(${uvL.u.toFixed(3)},${uvL.v.toFixed(3)})`
  );

  const vecCfg = makeBase({
    customData: {
      enabled: true,
      offon: 1,
      curve: K(0),
      vectors: {
        vector0_0: MODE1(1, [
          [0, 1],
          [1, 2],
        ]),
        vector0_1: K(0.25),
        vector0_2: K(99),
        vector0_3: K(88),
        vector1_0: K(77),
        vector1_1: K(66),
      },
      modes: [1, 1],
      componentCounts: [4, 4],
    },
  });
  const aV = run(vecCfg, 5.0);
  const sV = aV.getSnapshot().particles[0];
  const uvV = aV.getUvOffset();
  const uvsV = aV.geometry.getAttribute('uv').array as Float32Array;
  chk(
    'vectors.vector0_0/0_1 → _Texture UV (u=1.5 @pr=0.5, v=0.25)',
    near(sV.age, 5, 1e-6) && near(uvV.u, 1.5, 1e-6) && near(uvV.v, 0.25, 1e-6),
    `age=${sV.age.toFixed(2)} uv=(${uvV.u.toFixed(3)},${uvV.v.toFixed(3)})`
  );
  chk(
    'UV 属性真实写出 u/v 平移（顶点 0）',
    near(uvsV[0], 1.5, 1e-6) && near(uvsV[1], 0.25, 1e-6),
    `attr0=(${uvsV[0].toFixed(3)},${uvsV[1].toFixed(3)})`
  );
  const extraStrip = makeBase({
    customData: {
      enabled: true,
      offon: 1,
      curve: K(0),
      vectors: {
        vector0_0: MODE1(1, [
          [0, 1],
          [1, 2],
        ]),
        vector0_1: K(0.25),
      },
    },
  });
  const aS = run(extraStrip, 5.0);
  const posV = aV.geometry.getAttribute('position').array as Float32Array;
  const posS = aS.geometry.getAttribute('position').array as Float32Array;
  chk(
    'vector0_2/3 与 stream 1（metadata-only）不改任何顶点/轨迹',
    JSON.stringify(Array.from(posV)) === JSON.stringify(Array.from(posS)) &&
      JSON.stringify(aV.getSnapshot().particles) ===
        JSON.stringify(aS.getSnapshot().particles)
  );
  const offGate = run(
    makeBase({
      customData: {
        enabled: true,
        offon: 0,
        curve: K(0),
        vectors: {
          vector0_0: K(10),
          vector0_1: K(20),
        },
      },
    }),
    0.5
  );
  chk(
    'offon=0 ⇒ vectors 不参与 UV 平移（材质未声明 _offon）',
    near(offGate.getUvOffset().u, 0, 1e-9) &&
      near(offGate.getUvOffset().v, 0, 1e-9),
    `uv=(${offGate.getUvOffset().u},${offGate.getUvOffset().v})`
  );
  const disabledGate = run(
    makeBase({
      customData: {
        enabled: false,
        offon: 1,
        curve: K(10),
        vectors: { vector0_0: K(10), vector0_1: K(20) },
      },
    }),
    0.5
  );
  chk(
    'customData.enabled=false ⇒ 整个模块不生效',
    near(disabledGate.getUvOffset().u, 0, 1e-9) &&
      near(disabledGate.getUvOffset().v, 0, 1e-9)
  );
  const rdCfg = makeBase({
    blend: 'add',
    raodong: {},
    customData: {
      enabled: true,
      offon: 0,
      curve: K(0),
      vectors: { vector0_0: K(0.75) },
    },
  });
  const rd = run(rdCfg, 0.5);
  const rdAttr = rd.geometry.getAttribute('aRd');
  chk(
    'raodong 权重仍取 vector0_0（vectors 路径，0.75）',
    !!rdAttr && near((rdAttr.array as Float32Array)[2], 0.75, 1e-6),
    rdAttr ? `aRd.z=${(rdAttr.array as Float32Array)[2].toFixed(3)}` : 'no aRd'
  );
  // 旧 config（只有 legacy curve）≡ 新 config（vectors.vector0_0 同值）
  const viaLegacy = run(
    makeBase({ customData: { enabled: true, offon: 1, curve: K(0.5) } }),
    0.5
  );
  const viaVectors = run(
    makeBase({
      customData: {
        enabled: true,
        offon: 1,
        curve: K(0),
        vectors: { vector0_0: K(0.5) },
      },
    }),
    0.5
  );
  chk(
    '默认 legacy curve 与 vectors.vector0_0 同值逐位等价',
    JSON.stringify(viaLegacy.getUvOffset()) ===
      JSON.stringify(viaVectors.getUvOffset()) &&
      JSON.stringify(
        Array.from(viaLegacy.geometry.getAttribute('uv').array as Float32Array)
      ) ===
        JSON.stringify(
          Array.from(
            viaVectors.geometry.getAttribute('uv').array as Float32Array
          )
        ),
    `legacy=${JSON.stringify(viaLegacy.getUvOffset())} vectors=${JSON.stringify(
      viaVectors.getUvOffset()
    )}`
  );
  // 只含 stream1 的 vectors 被解析但 metadata-only（不产生 UV/顶点变化）
  const streamZero = run(
    makeBase({ customData: { enabled: true, offon: 1, curve: K(0) } }),
    0.5
  );
  const stream1Only = run(
    makeBase({
      customData: {
        enabled: true,
        offon: 1,
        curve: K(0),
        vectors: { vector1_0: K(5), vector1_3: K(-2) },
      },
    }),
    0.5
  );
  chk(
    'stream1（vector1_0/1_3）metadata-only：不产生 UV 平移/顶点差异',
    near(stream1Only.getUvOffset().u, 0, 1e-9) &&
      near(stream1Only.getUvOffset().v, 0, 1e-9) &&
      JSON.stringify(
        Array.from(
          stream1Only.geometry.getAttribute('uv').array as Float32Array
        )
      ) ===
        JSON.stringify(
          Array.from(
            streamZero.geometry.getAttribute('uv').array as Float32Array
          )
        )
  );
}

console.log('');
if (fail > 0) {
  console.log(`✗ ${fail} 项失败，${pass} 项通过`);
  process.exit(1);
}
console.log(`✓ 全部通过（${pass} 项）`);
