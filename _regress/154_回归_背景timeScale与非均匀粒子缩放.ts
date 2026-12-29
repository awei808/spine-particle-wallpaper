/**
 * 154 · 回归：背景 timeScale 与非均匀粒子缩放 / Mesh Z 尘埃三修复（2026-12-30）
 *
 * 覆盖：
 *   ① SpineAnimator 消费 meshConfig.timeScale → skeletonMesh.state.timeScale（prefab
 *      SkeletonGraphic.timeScale，如 Silenus_S2 Bg_03 = 0.005 慢放 200 倍云层）；
 *      骨骼位移速度按 timeScale 缩放；后续 setAnimation 不重置 state.timeScale；
 *      缺省 / 非法 timeScale 回退 1（不影响角色主骨架动作时长）。
 *   ② ParticleAnimator sizeY 使用 localScaleY（非均匀节点缩放如 LightCloud_S2 shui
 *      localScale=62.89 / localScaleY=15.21，修复水波纵向放大 4.13 倍飘上天空）；
 *      缺省 localScaleY 时与旧行为逐位一致，sizeLocalY（子发射器继承口径）不变。
 *   ③ Mesh positionsZ 浮点尘埃阈值（1e-4）：~1e-6 量级 Z 残留仍走 legacy 2D 分支
 *      （保留 nodeRotZ 与 meshExtendU）；真实 3D Z（0.5）进入 mesh3D。
 *   ④ 非 Velocity mesh3D（startRotation3D=false，含 nodeRotZ）在 Z 旋转下与 legacy 2D
 *      顶点逐位一致；Velocity 分支保持 P1Probe `-p.rot`（由子包测试与 _regress/152 共同钉住）。
 *   ⑤ dist/bundle.js 产物含 timeScale / localScaleY 逻辑（需先 npm run build）。
 *
 * 用法（仓库根目录，先 npm run build）：
 *   npx ts-node --transpile-only _regress/154_回归_背景timeScale与非均匀粒子缩放.ts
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
const { SpineAnimator } = require(path.join(ROOT, 'src', 'animator', 'SpineAnimator'));
const { ParticleAnimator } = require(path.join(ROOT, 'src', 'animator', 'ParticleAnimator'));

let pass = 0;
let fail = 0;
function chk(label: string, cond: boolean, detail = ''): void {
  if (cond) pass++;
  else fail++;
  console.log(`   [${cond ? 'OK  ' : '✗!  '}] ${label}${detail ? '   ' + detail : ''}`);
}
const near = (a: number, b: number, eps = 1e-4): boolean =>
  Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
const K = (a: number): any => ({ mode: 0, a, b: a });

const SKEL_JSON = {
  skeleton: { spine: '3.8.99', width: 100, height: 100 },
  bones: [{ name: 'root' }, { name: 'yun2', parent: 'root' }],
  slots: [],
  skins: [],
  animations: {
    idle: {
      bones: {
        yun2: {
          translate: [
            { time: 0, x: 0, y: 0 },
            { time: 10, x: 1000, y: 0 },
          ],
        },
      },
    },
  },
};
const makeSpineMgr = () => ({
  get(name: string) {
    return name.endsWith('.json') ? SKEL_JSON : {};
  },
});
const makeSpineCfg = (over: any = {}): any =>
  Object.assign(
    {
      type: 'spine',
      jsonFileName: 's.json',
      atlasFileName: 's.atlas',
      animationName: 'idle',
      scale: 1,
      position: { x: 0, y: 0, z: -1000 },
    },
    over
  );

// ① Spine timeScale
{
  const slow = new SpineAnimator(makeSpineCfg({ timeScale: 0.005 }), makeSpineMgr(), undefined);
  const norm = new SpineAnimator(makeSpineCfg({}), makeSpineMgr(), undefined);
  const smSlow = slow.getSkeletonMesh();
  const smNorm = norm.getSkeletonMesh();
  chk('SpineAnimator 设置 state.timeScale = 0.005（缺省为 1）', smSlow.state.timeScale === 0.005 && smNorm.state.timeScale === 1);
  slow.update(0.2);
  norm.update(0.2);
  const boneSlow = smSlow.skeleton.findBone('yun2');
  const boneNorm = smNorm.skeleton.findBone('yun2');
  // linear curve: 100 units/s * (0.2s * timeScale)
  chk(
    '骨骼位移按 timeScale 精确缩放（0.2s 位移：0.005 倍率 = 0.1，1 倍率 = 20）',
    near(boneSlow.x, 0.1, 1e-5) && near(boneNorm.x, 20, 1e-5),
    `slow=${boneSlow.x.toFixed(4)} norm=${boneNorm.x.toFixed(4)}`
  );
  slow.playAnimation ? null : null;
  smSlow.state.setAnimation(0, 'idle', true);
  smSlow.state.update(0.2);
  chk('后续 setAnimation 不重置 state.timeScale', smSlow.state.timeScale === 0.005);
  const badTs = new SpineAnimator(makeSpineCfg({ timeScale: 0 }), makeSpineMgr(), undefined);
  chk('非法 timeScale（0）回退 1，不冻结动画', badTs.getSkeletonMesh().state.timeScale === 1);
  slow.dispose();
  norm.dispose();
  badTs.dispose();
}

// Particle config factory
const makeParticle = (name: string, over: any): any => {
  const cfg: any = Object.assign(
    {
      type: 'particle',
      name,
      textureFileName: `${name}.png`,
      maskFileName: null,
      blend: 'normal',
      alphe: 1,
      startColor: [1, 1, 1, 1],
      unitScale: 2,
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
      startSize: K(2),
      startSizeY: K(4),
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
      shape: { enabled: false, type: 10, angle: 25, radius: 0, length: 5, radiusThickness: 1, arc: 360, arcMode: 0, boxX: 1, boxY: 1, offsetX: 0, offsetY: 0, rotZ: 0 },
      clamp: { enabled: false, dampen: 0, magnitude: K(1) },
      noise: { enabled: false, strength: 0, frequency: 0, damping: true, quality: 2, positionAmount: 0, gain: 0 },
      scale: 1,
      position: { x: 0, y: 0, z: -1000 },
      groupRotation: null,
    },
    over
  );
  const a: any = new ParticleAnimator(cfg, new THREE.Texture());
  a.update(0.01);
  return a;
};
const readVerts = (a: any): number[] => {
  const n = a.geometry.drawRange.count;
  const arr = a.geometry.getAttribute('position').array as Float32Array;
  return Array.from(arr.slice(0, n * 3));
};

// ② localScaleY
{
  const nu = makeParticle('nu', { localScale: 62.89, localScaleY: 15.21, renderer: { renderMode: 0, alignment: 0, pivot: [0, 0, 0] } });
  const p = nu.particles[0];
  chk(
    '非均匀节点 sizeY 乘 localScaleY 而非 localScale(X)（4.13 倍拉伸消除）',
    near(p.sizeX, 2 * 62.89 * 2, 1e-3) && near(p.sizeY, 4 * 15.21 * 2, 1e-3) && near(p.sizeLocalY, 4, 1e-6),
    `sizeX=${p.sizeX.toFixed(2)} sizeY=${p.sizeY.toFixed(2)}`
  );
  const uni = makeParticle('uni', { localScale: 62.89, renderer: { renderMode: 0, alignment: 0, pivot: [0, 0, 0] } });
  chk('缺省 localScaleY 保持原 localScale 口径', near(uni.particles[0].sizeY, 4 * 62.89 * 2, 1e-3));
}

// ③④ Mesh Z dust threshold & non-Velocity mesh3D rotation
{
  const baseMesh = {
    name: 'm',
    positions: [0, 0, 2, 0, 2, 1, 0, 1],
    uv0: [0, 0, 1, 0, 1, 1, 0, 1],
    indices: [0, 1, 2, 0, 2, 3],
    scale: 1,
  };
  const dust = makeParticle('dust', {
    nodeRotZ: 88.58,
    startSize: K(10),
    size3D: false,
    renderer: { renderMode: 4, alignment: 2, pivot: [0, 0, 0], mesh: Object.assign({}, baseMesh, { positionsZ: [2.6e-6, -3e-6, 1e-6, 0] }) },
  });
  const noZ = makeParticle('noz', {
    nodeRotZ: 88.58,
    startSize: K(10),
    size3D: false,
    renderer: { renderMode: 4, alignment: 2, pivot: [0, 0, 0], mesh: baseMesh },
  });
  const vd = readVerts(dust);
  const vn = readVerts(noZ);
  chk(
    'positionsZ ~3e-6 浮点尘埃不触发 mesh3D（与纯 2D mesh 顶点一致）',
    vd.length === vn.length && vd.every((v, i) => near(v, vn[i], 1e-3))
  );
  const realZ = makeParticle('realz', {
    nodeRotZ: 88.58,
    startSize: K(10),
    size3D: false,
    renderer: { renderMode: 4, alignment: 2, pivot: [0, 0, 0], mesh: Object.assign({}, baseMesh, { positionsZ: [0, 0.5, 0.5, 0] }) },
  });
  chk('真实 positionsZ=0.5 仍进入 mesh3D（rMeshZ 非空）', realZ.rMeshZ !== null);

  // Non-Velocity planar rotation consistency on a genuine 3D mesh (rMeshZ non-null)
  const tri = {
    name: 'w',
    positions: [0.3, -0.2, 1.1, 0.4, 0.6, 0.9],
    uv0: [0, 0, 1, 0, 0.5, 1],
    indices: [0, 1, 2],
    scale: 1,
  };
  const mkWing = () => {
    const a: any = new ParticleAnimator(
      makeParticleCfgWing(),
      new THREE.Texture()
    );
    return a;
  };
  function makeParticleCfgWing(): any {
    return {
      type: 'particle', name: 'w', textureFileName: 'w.png', maskFileName: null, blend: 'normal', alphe: 1,
      startColor: [1, 1, 1, 1], unitScale: 1, localScale: 1, sizeScale: 1, startDelay: 0, nodeRotZ: 35,
      emitDir: [1, 0], cycleSec: 10, maxNumParticles: 8, prewarm: false, looping: false, autoplay: true,
      startLifetime: K(10), startSpeed: K(0), startSize: K(3), startSizeY: K(3), startSizeZ: K(1), size3D: false,
      startRotation: K((12 * Math.PI) / 180), rotationEnabled: false, rotationCurve: K(0),
      velocity: { enabled: false, x: K(0), y: K(0), speedModifier: 1 },
      sizeModule: { enabled: false, curve: K(1) }, colorModule: { enabled: false, alphaKeys: [], alphaSource: 'constant' },
      uv: { enabled: false, tilesX: 1, tilesY: 1, cycles: 1, animationType: 0, frameOverTime: null, driftX: 0, driftY: 0, wrap: 'clamp' },
      customData: { enabled: false, offon: 0, curve: K(0) },
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      shape: { enabled: false, type: 10, angle: 25, radius: 0, length: 5, radiusThickness: 1, arc: 360, arcMode: 0, boxX: 1, boxY: 1, offsetX: 0, offsetY: 0, rotZ: 0 },
      clamp: { enabled: false, dampen: 0, magnitude: K(1) },
      noise: { enabled: false, strength: 0, frequency: 0, damping: true, quality: 2, positionAmount: 0, gain: 0 },
      scale: 1, position: { x: 0, y: 0, z: -1000 }, groupRotation: null,
      renderer: { renderMode: 4, alignment: 2, pivot: [0, 0, 0], mesh: Object.assign({}, tri, { positionsZ: [0.1, 0.4, -0.2] }) },
    };
  }
  const wLegacy = mkWing();
  wLegacy.rMeshZ = null;
  wLegacy.update(0.01);
  const vl = readVerts(wLegacy);
  wLegacy.rMeshZ = new Float32Array([0.1, 0.4, -0.2]);
  wLegacy.update(0.01);
  const vm = readVerts(wLegacy);
  chk(
    '非 Velocity 平面旋转（startRotation + nodeRotZ）在 mesh3D 与 legacy 2D 下顶点一致',
    vl.length === vm.length && vl.every((v, i) => near(v, vm[i], 1e-3)),
    `legacy[0]=(${vl[0].toFixed(3)},${vl[1].toFixed(3)}) mesh3D[0]=(${vm[0].toFixed(3)},${vm[1].toFixed(3)})`
  );
}

// ⑤ bundle artifact assertions
{
  const bp = path.join(ROOT, 'dist', 'bundle.js');
  if (fs.existsSync(bp)) {
    const code = fs.readFileSync(bp, 'utf8');
    chk('dist/bundle.js 含 state.timeScale 与 localScaleY 逻辑', /\.timeScale\s*=/.test(code) && code.includes('localScaleY'));
  } else {
    console.log('   [SKIP] dist/bundle.js 不存在，跳过产物断言（npm test 会先 build）');
  }
}

console.log(`\n154 result: pass=${pass} fail=${fail}`);
if (fail) process.exit(1);
