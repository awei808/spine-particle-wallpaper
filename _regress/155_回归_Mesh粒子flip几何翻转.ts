/**
 * 155 · 回归：ParticleSystemRenderer.flip 对 Mesh 粒子翻几何而非 UV（2026-12-30）
 *
 * 背景：LightCloud_S2 水面波纹 `shuilang `（renderMode=Mesh / alignment=Local /
 * flip=[0,1,0] / nodeQuat 3D 旋转 / localScale≠localScaleY）。Unity 官方口径
 * "Flip a percentage of the particles, along each axis" 翻的是粒子几何；引擎此前
 * 只把 flip 当 UV 镜像，导致 3D mesh 顶点未翻转，波纹带斜穿海平线飘进天空。
 * Unity 2022.3 BakeMesh 反解矩阵 A_true = R_node·diag(sx, −sy, sz) 精确印证
 * flipY 作用于尺寸缩放之后、节点旋转之前；flipX/Y 用出生 vmix 抽签。
 *
 * 覆盖：
 *   ① Mesh flip=[0,1,0] 的顶点 ≡ mesh.positions.y 取负后再走同一变换（逐位一致）；
 *   ② Mesh flip 不再翻 UV（几何翻转自带 UV 镜像，不能再叠一次）；
 *   ③ Mesh flip=[1,0,0] 同理翻 X；
 *   ④ Billboard quad 分支 flip 仍走 UV 镜像（零回归，_regress/74 口径）；
 *   ⑤ dist/bundle.js 含 meshFlipY 逻辑。
 *
 * 用法（仓库根目录，先 npm run build）：
 *   npx ts-node --transpile-only _regress/155_回归_Mesh粒子flip几何翻转.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { installDom } from './100_dom_stub';

installDom();
(global as any).WebGLRenderingContext = { DYNAMIC_DRAW: 35048 };

const ROOT = path.join(__dirname, '..');
const NodeModule: any = require('module');
const origResolve: any = NodeModule._resolveFilename;
NodeModule._resolveFilename = function (request: any, parent: any, isMain: any, options: any) {
  if (typeof request === 'string' && request.startsWith('@src/')) {
    request = path.join(ROOT, 'src', request.slice('@src/'.length));
  }
  return origResolve.call(this, request, parent, isMain, options);
};

/* eslint-disable @typescript-eslint/no-var-requires */
const THREE = require('three');
const { ParticleAnimator } = require(path.join(ROOT, 'src', 'animator', 'ParticleAnimator'));

let pass = 0;
let fail = 0;
function chk(label: string, cond: boolean, detail = ''): void {
  if (cond) pass++;
  else fail++;
  console.log(`   [${cond ? 'OK  ' : '✗!  '}] ${label}${detail ? '   ' + detail : ''}`);
}
const near = (a: number, b: number, eps = 1e-3): boolean =>
  Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
const K = (a: number): any => ({ mode: 0, a, b: a });

// LightCloud_S2 `shuilang ` 的真实 nodeQuat / 非等比缩放
const LC_QUAT = [0.009887347, 0.579485476, -0.811552703, -0.074034534];
const MESH = {
  name: 'fx_cf_pian05',
  positions: [0.8755, -0.37, 0.5837, -0.407, -0.5837, 0.37],
  positionsZ: [-0.1437, -0.0885, 0.1437],
  uv0: [0.1, 0.2, 0.8, 0.3, 0.4, 0.9],
  indices: [0, 1, 2],
  scale: 1,
};

const makeParticle = (name: string, over: any = {}): any => {
  const cfg: any = Object.assign(
    {
      type: 'particle',
      name,
      textureFileName: `${name}.png`,
      maskFileName: null,
      blend: 'add',
      alphe: 1,
      startColor: [1, 1, 1, 0.141176],
      unitScale: 2.0462,
      localScale: 8.19140625,
      localScaleY: 14.242398262023926,
      nodeQuat: LC_QUAT,
      sizeScale: 1,
      startDelay: 0,
      nodeRotZ: 169.57515,
      emitDir: [1, 0],
      cycleSec: 20,
      maxNumParticles: 1,
      prewarm: false,
      looping: true,
      autoplay: true,
      startLifetime: K(20),
      startSpeed: K(0),
      startSize: K(91),
      startSizeY: K(95),
      startSizeZ: K(1),
      size3D: true,
      startRotation: K(0),
      rotationEnabled: false,
      rotationCurve: K(0),
      velocity: { enabled: false, x: K(0), y: K(0), speedModifier: 1 },
      sizeModule: { enabled: false, curve: K(1) },
      colorModule: { enabled: false, alphaKeys: [], alphaSource: 'constant' },
      uv: { enabled: false, tilesX: 1, tilesY: 1, cycles: 1, animationType: 0, frameOverTime: null, driftX: 0, driftY: 0, wrap: 'clamp' },
      customData: { enabled: false, offon: 0, curve: K(0) },
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      shape: { enabled: false, type: 4, angle: 25, radius: 1, length: 5, radiusThickness: 1, arc: 360, arcMode: 0, boxX: 1, boxY: 1, offsetX: 0, offsetY: 0, rotZ: 0 },
      clamp: { enabled: false, dampen: 0, magnitude: K(1) },
      noise: { enabled: false, strength: 0, frequency: 0, damping: true, quality: 2, positionAmount: 0, gain: 0 },
      scale: 1,
      position: { x: 0, y: 0, z: -920 },
      groupRotation: null,
    },
    over
  );
  const a: any = new ParticleAnimator(cfg, new THREE.Texture());
  a.update(0.01);
  return a;
};
const readAttr = (a: any, attr: string): number[] => {
  const n = a.geometry.drawRange.count;
  const arr = a.geometry.getAttribute(attr).array as Float32Array;
  return Array.from(arr.slice(0, n * (attr === 'position' ? 3 : 2)));
};

const flipMesh = (axis: 'x' | 'y', name: string): any => {
  const m = Object.assign({}, MESH, {
    positions: MESH.positions.slice(),
  });
  const idx = axis === 'x' ? 0 : 1;
  for (let i = 0; i < m.positions.length; i++) {
    if (i % 2 === idx) m.positions[i] = -m.positions[i];
  }
  return makeParticle(name, {
    renderer: {
      renderMode: 4,
      alignment: 2,
      pivot: [0, 0, 0],
      // 手动预翻几何，flip 置 0 ⇒ 与「原 mesh + flip 轴」应逐位等价
      flip: [0, 0, 0],
      mesh: m,
    },
  });
};

{
  const base = makeParticle('base', {
    renderer: { renderMode: 4, alignment: 2, pivot: [0, 0, 0], flip: [0, 0, 0], mesh: MESH },
  });
  const vb = readAttr(base, 'position');
  const ub = readAttr(base, 'uv');

  const fy = makeParticle('fy', {
    renderer: { renderMode: 4, alignment: 2, pivot: [0, 0, 0], flip: [0, 1, 0], mesh: MESH },
  });
  const vy = readAttr(fy, 'position');
  const uy = readAttr(fy, 'uv');
  const expectY = readAttr(flipMesh('y', 'fy'), 'position');
  chk(
    'Mesh flip=[0,1,0] 顶点 ≡ mesh.positions.y 取负后再经 nodeQuat/非等比缩放变换',
    vy.length === expectY.length && vy.every((v, i) => near(v, expectY[i], 1e-2)),
    `noFlip maxY=${Math.max(...vb.filter((_, i) => i % 3 === 1)).toFixed(1)} flipY maxY=${Math.max(...vy.filter((_, i) => i % 3 === 1)).toFixed(1)}`
  );
  chk('Mesh flip 确实改变了几何（不是 no-op）', vy.some((v, i) => !near(v, vb[i], 1e-2)));
  chk('Mesh flip 不再叠 UV 镜像（UV 与未翻转一致）', uy.every((v, i) => near(v, ub[i], 1e-6)));

  const fx = makeParticle('fx', {
    renderer: { renderMode: 4, alignment: 2, pivot: [0, 0, 0], flip: [1, 0, 0], mesh: MESH },
  });
  const vx = readAttr(fx, 'position');
  const expectX = readAttr(flipMesh('x', 'fx'), 'position');
  chk(
    'Mesh flip=[1,0,0] 顶点 ≡ mesh.positions.x 取负后再变换',
    vx.length === expectX.length && vx.every((v, i) => near(v, expectX[i], 1e-2))
  );
}

{
  // Billboard quad 分支仍走 UV 镜像（零回归）
  const q0 = makeParticle('q0', {
    renderer: { renderMode: 0, alignment: 0, pivot: [0, 0, 0] },
  });
  const q1 = makeParticle('q1', {
    renderer: { renderMode: 0, alignment: 0, pivot: [0, 0, 0], flip: [0, 1, 0] },
  });
  const u0 = readAttr(q0, 'uv');
  const u1 = readAttr(q1, 'uv');
  chk('Billboard quad flip=[0,1,0] 仍翻 UV（v 镜像，顶点不变）',
    u1.some((v, i) => i % 2 === 1 && !near(v, u0[i], 1e-6)) &&
    readAttr(q0, 'position').every((v, i) => near(v, readAttr(q1, 'position')[i], 1e-6)));
}

{
  const bp = path.join(ROOT, 'dist', 'bundle.js');
  const mp = path.join(ROOT, 'dist', 'bundle.js.map');
  if (fs.existsSync(bp) && fs.existsSync(mp)) {
    // production 模式 Terser 会混淆局部变量名，故源码口径在 sourcemap 的 sourcesContent 中核对
    const code = fs.readFileSync(bp, 'utf8');
    const map = fs.readFileSync(mp, 'utf8');
    chk(
      'dist/bundle.js + .map 含 Mesh flip 几何翻转逻辑',
      code.includes('rFlipY') && map.includes('meshFlipY') && map.includes('meshFlipX')
    );
  } else {
    console.log('   [SKIP] dist/bundle.js(.map) 不存在，跳过产物断言（npm test 会先 build）');
  }
}

console.log(`\n155 result: pass=${pass} fail=${fail}`);
if (fail) process.exit(1);
