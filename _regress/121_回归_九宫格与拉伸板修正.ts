/**
 * 121 · 回归：2026-12-20 Colcher_S2 修复项（引擎侧）
 *
 * 钉住：
 *   1. Stretched Billboard 的顶点几何与 Unity 2022.3.62 BakeMesh 实测一致：
 *      U 轴沿速度（长度 = lengthScale·sizeY）、V 轴垂直速度（宽 = sizeX），
 *      pivot.x 沿 perp·sizeX、pivot.y 沿速度方向·2·sizeY；startRotation 被忽略。
 *   2. `ParticleAnimator.clear()` 真正清空粒子并停止推进（动作切换清旧特效）。
 *   3. TextureAnimator 的 `slice` 九宫格几何：4×4 顶点、3×3 网格，四边固定、
 *      中间拉伸、UV 分界正确。
 *
 * 用法：npx ts-node --transpile-only _regress/121_回归_九宫格与拉伸板修正.ts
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
const { TextureAnimator } = require(path.join(
  ROOT,
  'src',
  'animator',
  'TextureAnimator'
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
      name: 't121',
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
      maxNumParticles: 1,
      prewarm: false,
      looping: false,
      autoplay: true,
      startLifetime: K(1e6),
      startSpeed: K(2),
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
      noise: { enabled: false, strength: 0, frequency: 0, damping: true, quality: 1, positionAmount: 0, gain: 0 },
      scale: 1,
      position: { x: 0, y: 0, z: -1000 },
      groupRotation: null,
    },
    over
  );
}

function runStretch(over: any) {
  const cfg = makeBase(over);
  const a: any = new ParticleAnimator(cfg, new THREE.Texture());
  for (let i = 0; i < 3; i++) a.update(1 / 60);
  const p = a.particles[0];
  const pos = a.geometry.getAttribute('position').array as Float32Array;
  const uv = a.geometry.getAttribute('uv').array as Float32Array;
  const cnt = a.geometry.drawRange.count;
  const vs: Array<{ x: number; y: number; u: number; v: number }> = [];
  for (let i = 0; i < Math.min(6, cnt); i++) {
    vs.push({
      x: pos[i * 3] - p.x,
      y: pos[i * 3 + 1] - p.y,
      u: uv[i * 2],
      v: uv[i * 2 + 1],
    });
  }
  return { a, p, vs, cnt };
}

function main() {
  console.log('='.repeat(78));
  console.log('121 · 九宫格纹理 + Stretched Billboard（Unity 实测口径）');
  console.log('='.repeat(78));

  /* ── ① Stretched Billboard：U 沿速度、V 垂直速度 ── */
  console.log('');
  console.log('[1] Stretched Billboard（速度 +X、size=2、lengthScale=-0.7、pivot=(0,-0.2)）');
  const S = runStretch({
    renderer: {
      renderMode: 1,
      alignment: 2,
      pivot: [0, -0.2, 0],
      velocityScale: 0,
      lengthScale: -0.7,
    },
  });
  const vert = (i: number) => S.vs[i];
  // QUAD 顶点顺序：q0(-,-) q1(+,-) q2(+,+) | q3(-,-) q4(+,+) q5(-,+)
  const expect = [
    { i: 0, x: -0.8, y: -1, u: 0, v: 0 },
    { i: 1, x: 0.6, y: -1, u: 1, v: 0 },
    { i: 2, x: 0.6, y: 1, u: 1, v: 1 },
    { i: 5, x: -0.8, y: 1, u: 0, v: 1 },
  ];
  for (const e of expect) {
    const a = vert(e.i);
    chk(
      `顶点 ${e.i}: 位置=(${e.x},${e.y}) uv=(${e.u},${e.v}) · 与 Unity BakeMesh 一致`,
      near(a.x, e.x, 2e-3) && near(a.y, e.y, 2e-3) && near(a.u, e.u, 1e-6) && near(a.v, e.v, 1e-6),
      `got pos=(${a.x.toFixed(3)},${a.y.toFixed(3)}) uv=(${a.u},${a.v})`
    );
  }
  chk('粒子速度沿 +X', S.p.vx > 0 && near(S.p.vy, 0, 1e-3), `v=(${S.p.vx},${S.p.vy})`);

  // 速度 +Y：U 沿 +Y、V 沿 -X（旋转 90°）
  const SY = runStretch({
    shape: {
      enabled: true,
      type: 10,
      radius: 0.001,
      radiusThickness: 1,
      arc: 0,
      arcMode: 0,
      rotZ: 90,
    },
    renderer: {
      renderMode: 1,
      alignment: 2,
      pivot: [0, 0, 0],
      velocityScale: 0,
      lengthScale: -0.7,
    },
  });
  chk(
    '速度 +Y ⇒ 长轴沿 +Y、宽沿 X（U 沿速度）',
    SY.p.vy > 0 &&
      near(SY.vs[0].x, 1, 2e-3) &&
      near(SY.vs[0].y, 0, 2e-3) &&
      near(SY.vs[1].x, 1, 2e-3) &&
      near(SY.vs[1].y, 1.4, 2e-3),
    `v0=(${SY.vs[0].x.toFixed(2)},${SY.vs[0].y.toFixed(2)}) v1=(${SY.vs[1].x.toFixed(2)},${SY.vs[1].y.toFixed(2)})`
  );

  // startRotation 在 Stretched 档被忽略
  const SR = runStretch({
    startRotation: K(Math.PI / 2),
    renderer: {
      renderMode: 1,
      alignment: 2,
      pivot: [0, 0, 0],
      velocityScale: 0,
      lengthScale: -0.7,
    },
  });
  chk(
    'Stretched 忽略 startRotation（与 Unity 实测一致）',
    near(SR.vs[0].x, 0, 2e-3) &&
      near(SR.vs[0].y, -1, 2e-3) &&
      near(SR.vs[2].x, 1.4, 2e-3) &&
      near(SR.vs[2].y, 1, 2e-3),
    `v0=(${SR.vs[0].x.toFixed(2)},${SR.vs[0].y.toFixed(2)})`
  );

  /* ── ② clear() ── */
  console.log('');
  console.log('[2] ParticleAnimator.clear()：动作切换时清掉旧特效');
  const CL = new ParticleAnimator(makeBase(), new THREE.Texture());
  for (let i = 0; i < 3; i++) CL.update(1 / 60);
  chk('clear 前有粒子', CL.getSnapshot().count > 0);
  CL.clear();
  chk('clear 后粒子与顶点立即为 0', CL.getSnapshot().count === 0);
  CL.update(1 / 60);
  chk(
    'clear 后停止推进：再 update 不再发射且 systemTime 保持 0',
    CL.getSnapshot().count === 0 && near(CL.getSnapshot().systemTime, 0, 1e-9)
  );
  CL.restart();
  CL.update(1 / 60);
  chk('restart 后可重新开始', CL.getSnapshot().count > 0);

  /* ── ③ 九宫格几何 ── */
  console.log('');
  console.log('[3] TextureAnimator slice（九宫格）');
  const ta: any = new TextureAnimator(
    {
      type: 'texture',
      textureFileName: 'x.png',
      width: 100,
      height: 100,
      tilesHorizontal: 1,
      tilesVertical: 1,
      numTiles: 1,
      tileDisplayDuration: 0,
      scale: 1,
      position: { x: 0, y: 0, z: -1000 },
      slice: {
        left: 10,
        right: 10,
        bottom: 20,
        top: 5,
        uLeft: 0.1,
        uRight: 0.9,
        vBottom: 0.2,
        vTop: 0.95,
      },
    },
    new THREE.Texture()
  );
  const geo = ta.textureMesh.geometry;
  const pa = geo.getAttribute('position').array as Float32Array;
  const ua = geo.getAttribute('uv').array as Float32Array;
  const idx = geo.getIndex();
  chk(
    '4×4 顶点 + 3×3×2 索引',
    pa.length / 3 === 16 && idx.count === 54,
    `verts=${pa.length / 3} idx=${idx.count}`
  );
  const xs = Array.from(new Set(Array.from(pa).filter((_, i) => i % 3 === 0))).sort((a, b) => a - b);
  const ys = Array.from(new Set(Array.from(pa).filter((_, i) => i % 3 === 1))).sort((a, b) => a - b);
  chk(
    '固定边框位置 = [-50,-40,40,50] / [-50,-30,45,50]',
    xs.length === 4 && ys.length === 4 &&
      near(xs[0], -50, 1e-4) && near(xs[1], -40, 1e-4) &&
      near(xs[2], 40, 1e-4) && near(xs[3], 50, 1e-4) &&
      near(ys[0], -50, 1e-4) && near(ys[1], -30, 1e-4) &&
      near(ys[2], 45, 1e-4) && near(ys[3], 50, 1e-4),
    `xs=${xs} ys=${ys}`
  );
  chk(
    'UV 分界 = (0,0.1,0.9,1) / (0,0.2,0.95,1)',
    typeof ua[0] === 'number' &&
      Array.from(ua).some((v, i) => i % 2 === 0 && near(v, 0.1, 1e-6)) &&
      Array.from(ua).some((v, i) => i % 2 === 0 && near(v, 0.9, 1e-6)) &&
      Array.from(ua).some((v, i) => i % 2 === 1 && near(v, 0.2, 1e-6)) &&
      Array.from(ua).some((v, i) => i % 2 === 1 && near(v, 0.95, 1e-6))
  );

  console.log('');
  console.log('─'.repeat(78));
  console.log(`   结果：${pass} 通过 / ${fail} 失败`);
  console.log('─'.repeat(78));
  if (fail > 0) process.exit(1);
}

main();
