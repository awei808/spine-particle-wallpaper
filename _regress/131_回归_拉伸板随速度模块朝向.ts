/**
 * 131 · 回归：Stretched Billboard 按「实际运动速度」对齐（Colcher_S3 动作蝴蝶）
 *
 * Unity 2022.3 BakeMesh 实测（`D:/Unity/exp/pprobe/colcher_s3_probe2.txt`）：
 *   · Stretched 的 U 轴 / 拉伸长度使用**当前实际速度**，包含
 *     VelocityOverLifetime 的线性 x/y、radial 与 orbital（即使 startSpeed=0 且
 *     `Particle.velocity` 属性仍报 0）；
 *   · 因此 `fx_touch1_hudie`（startSpeed=0、运动全部来自 radial/orbital）的每只
 *     蝴蝶都应沿自己的径向/切向运动方向拉伸，而不是全部退化成同一个方向。
 *
 * 本脚本钉住：
 *   1. 线性 VelocityModule（startSpeed=0）决定 U 轴与拉伸长度；
 *   2. radial / orbital 运动方向决定各粒子 U 轴，且不同粒子方向不同；
 *   3. 纯 Z `nodeQuat` 与本地 VelocityModule 叠加后的世界方向；
 *   4. 零速度仍然保留原兜底（不炸）。
 *
 * 用法：npx ts-node --transpile-only _regress/131_回归_拉伸板随速度模块朝向.ts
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
    `   [${cond ? 'OK  ' : '★!  '}] ${label}${detail ? '   ' + detail : ''}`
  );
}
const near = (a: number, b: number, eps = 1e-3) => Math.abs(a - b) <= eps;
const K = (a: number) => ({ mode: 0, a, b: a });

function makeBase(over: any = {}): any {
  return Object.assign(
    {
      type: 'particle',
      name: 't131',
      textureFileName: 't.png',
      blend: 'normal',
      alphe: 1,
      startColor: [1, 1, 1, 1],
      unitScale: 1,
      localScale: 1,
      sizeScale: 1,
      startDelay: 0,
      nodeRotZ: 0,
      emitDir: [1, 0],
      cycleSec: 1,
      maxNumParticles: 4,
      prewarm: false,
      looping: false,
      autoplay: true,
      startLifetime: K(1000),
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
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(3) }] },
      shape: {
        enabled: true,
        type: 10,
        angle: 25,
        radius: 0.001,
        radiusThickness: 1,
        arc: 0,
        arcMode: 0,
        boxX: 1,
        boxY: 1,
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
      renderer: {
        renderMode: 1,
        alignment: 2,
        pivot: [0, 0, 0],
        velocityScale: 0,
        lengthScale: -0.5,
      },
    },
    over
  );
}

function stepAndRead(over: any, frames = 4) {
  const cfg = makeBase(over);
  const a: any = new ParticleAnimator(cfg, new THREE.Texture());
  for (let i = 0; i < frames; i++) a.update(1 / 60);
  const ps = a.particles as any[];
  const pos = a.geometry.getAttribute('position').array as Float32Array;
  const quads = ps.map((_p: any, i: number) => {
    const o = i * 18;
    const dx = pos[o + 3] - pos[o + 0];
    const dy = pos[o + 4] - pos[o + 1];
    const wx = pos[o + 15] - pos[o + 0];
    const wy = pos[o + 16] - pos[o + 1];
    return {
      dx,
      dy,
      len: Math.hypot(dx, dy),
      wlen: Math.hypot(wx, wy),
      ang: Math.atan2(dy, dx),
    };
  });
  return { a, ps, quads };
}

function main() {
  console.log('='.repeat(78));
  console.log(
    '131 · Stretched Billboard 随 VelocityModule / radial / orbital 运动方向对齐'
  );
  console.log('='.repeat(78));

  // ① 线性 VelocityModule（startSpeed = 0）：U 轴与长度都用实际速度
  const lin = stepAndRead({
    velocity: { enabled: true, x: K(2), y: K(0), speedModifier: 1 },
    renderer: {
      renderMode: 1,
      alignment: 2,
      pivot: [0, 0, 0],
      velocityScale: 0.5,
      lengthScale: 0,
    },
  });
  const lq = lin.quads[0];
  chk(
    '线性 VOL（vx=2, startSpeed=0）⇒ U 轴沿 X、长度=|v|·velocityScale=1',
    !!lq && near(Math.abs(lq.dx), 1, 2e-2) && near(lq.dy, 0, 2e-2),
    lq ? `edge=(${lq.dx.toFixed(3)},${lq.dy.toFixed(3)})` : 'no particle'
  );
  chk(
    '实际位移速度已记入 rvx/rvy',
    !!lin.ps[0] &&
      near(lin.ps[0].rvx, 2, 1e-3) &&
      near(lin.ps[0].rvy, 0, 1e-3)
  );

  // ② radial：各粒子沿自己的径向朝中心运动 ⇒ U 轴随各自方向，不再是统一朝向
  const rad = stepAndRead({
    maxNumParticles: 8,
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(8) }] },
    shape: {
      enabled: true,
      type: 4,
      angle: 90,
      radius: 2,
      radiusThickness: 1,
      arc: 360,
      arcMode: 0,
      boxX: 1,
      boxY: 1,
    },
    velocity: {
      enabled: true,
      x: K(0),
      y: K(0),
      speedModifier: 1,
      radial: K(-1),
    },
    renderer: {
      renderMode: 1,
      alignment: 2,
      pivot: [0, 0, 0],
      velocityScale: 0,
      lengthScale: -0.5,
    },
  });
  const radDots = rad.ps.map((p: any, i: number) => {
    const q = rad.quads[i];
    const vl = Math.hypot(p.rvx, p.rvy) || 1;
    return q ? (q.dx * p.rvx + q.dy * p.rvy) / (q.len * vl + 1e-12) : 1;
  });
  const radAngs = rad.quads.map((q: any) => q.ang);
  let spread = 0;
  for (let i = 0; i < radAngs.length; i++) {
    for (let j = i + 1; j < radAngs.length; j++) {
      let d = Math.abs(radAngs[i] - radAngs[j]);
      if (d > Math.PI) d = 2 * Math.PI - d;
      if (d > spread) spread = d;
    }
  }
  chk(
    'radial 运动（startSpeed=0）⇒ 每只蝴蝶 U 轴对齐自身运动方向',
    rad.quads.length >= 4 &&
      radDots.every((d: number) => near(Math.abs(d), 1, 5e-3)),
    `dots=${radDots.map((d: number) => d.toFixed(3)).join(',')}`
  );
  chk(
    '不同粒子运动方向不同 ⇒ 朝向不再统一',
    rad.quads.length >= 4 && spread > 0.5,
    `spread=${((spread * 180) / Math.PI).toFixed(1)}°`
  );

  // ③ orbital：切向运动同样进入 Stretched 朝向
  const orb = stepAndRead({
    maxNumParticles: 6,
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(6) }] },
    shape: {
      enabled: true,
      type: 4,
      angle: 90,
      radius: 2,
      radiusThickness: 0,
      arc: 360,
      arcMode: 0,
      boxX: 1,
      boxY: 1,
    },
    velocity: {
      enabled: true,
      x: K(0),
      y: K(0),
      speedModifier: 1,
      orbitalZ: K(0.5),
    },
    renderer: {
      renderMode: 1,
      alignment: 2,
      pivot: [0, 0, 0],
      velocityScale: 0,
      lengthScale: -0.5,
    },
  });
  const orbDots = orb.ps.map((p: any, i: number) => {
    const q = orb.quads[i];
    const vl = Math.hypot(p.rvx, p.rvy) || 1;
    return q ? (q.dx * p.rvx + q.dy * p.rvy) / (q.len * vl + 1e-12) : 1;
  });
  chk(
    'orbitalZ 运动（startSpeed=0）⇒ U 轴对齐切向运动',
    orb.quads.length >= 4 &&
      orbDots.every((d: number) => near(Math.abs(d), 1, 5e-3)),
    `dots=${orbDots.map((d: number) => d.toFixed(3)).join(',')}`
  );

  // ④ 纯 Z nodeQuat + 本地 VelocityModule：世界方向 = 旋转后的本地速度
  const zdeg = 90;
  const rz = Math.PI / 2;
  const q = [0, 0, Math.sin(rz / 2), Math.cos(rz / 2)];
  const nq = stepAndRead({
    nodeQuat: q,
    nodeRotZ: zdeg,
    velocity: { enabled: true, x: K(2), y: K(0), speedModifier: 1 },
    renderer: {
      renderMode: 1,
      alignment: 2,
      pivot: [0, 0, 0],
      velocityScale: 0,
      lengthScale: 0.5,
    },
  });
  const nq0 = nq.ps[0];
  const nqq = nq.quads[0];
  chk(
    'nodeQuat 90° + 本地 vx ⇒ 世界速度 +Y 且 U 轴沿 ±Y',
    !!nq0 &&
      near(nq0.rvx, 0, 2e-3) &&
      near(nq0.rvy, 2, 1e-3) &&
      !!nqq &&
      near(nqq.dx, 0, 2e-2) &&
      near(Math.abs(nqq.dy), 1, 2e-2),
    nqq
      ? `rv=(${nq0.rvx.toFixed(2)},${nq0.rvy.toFixed(2)}) edge=(${nqq.dx.toFixed(2)},${nqq.dy.toFixed(2)})`
      : 'no particle'
  );

  // ⑤ 零速度仍走原兜底（size×size，不炸）
  const zero = stepAndRead({
    startSpeed: K(0),
    renderer: {
      renderMode: 1,
      alignment: 2,
      pivot: [0, 0, 0],
      velocityScale: 0,
      lengthScale: 1,
    },
  });
  const zq = zero.quads[0];
  chk(
    '速度=0 且 velocityScale=0 ⇒ 仍退化成 size×size 的稳定四边形',
    !!zq &&
      near(Math.abs(zq.dx), 2, 2e-2) &&
      near(zq.wlen, 2, 2e-2),
    zq
      ? `U=(${zq.dx.toFixed(2)},${zq.dy.toFixed(2)}) len=${zq.len.toFixed(2)} wlen=${zq.wlen.toFixed(2)}`
      : 'no particle'
  );

  console.log('');
  console.log(`结果：pass=${pass} fail=${fail}`);
  if (fail) process.exit(1);
}

main();
