/**
 * 132 · 回归：离屏剔除的可见包围盒（Akaset_S4 鱼群/水面波纹消失）
 *
 * 旧的 `isVisible()` 只用发射器原点 + 形状范围（shape 关闭时就是 0）判断；
 * 大尺寸贴图 / Mesh / 旋转后的 Box 发射器原点在视口外时会**首次发射前就被 Pause**，
 * 之后永远不发射：
 *   · Akaset_S4 `glow02`（y=853，视口上缘 ~791）粒子尺寸 1686 覆盖屏幕；
 *   · `glow01` FX_gra_trail（3D 旋转 Box 1000×0）；
 *   · 16:9 下 `yu02`（x=-1525 略出左缘，Mesh 延伸进视口）。
 *
 * 本脚本钉住：
 *   1. 大 startSize 的贴图粒子即使发射器原点在视口外也不被误剔除；
 *   2. nodeQuat / nodeRotZ 旋转后的发射形状参与包围盒（Box 横向伸入视口）；
 *   3. renderMode=4 Mesh 顶点范围参与包围盒；
 *   4. 真正远离视口的小粒子仍按 Pause 暂停（保持 126/127 的剔除语义）。
 *
 * 用法：npx ts-node --transpile-only _regress/132_回归_离屏剔除可见包围盒.ts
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
const SceneMod = require(path.join(ROOT, 'src', 'initScene'));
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
      name: 't132',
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
      maxNumParticles: 4,
      prewarm: false,
      looping: true,
      autoplay: true,
      cullingMode: 2,
      startLifetime: K(10),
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
        type: 5,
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

function sim(a: any, frames = 10) {
  for (let i = 0; i < frames; i++) a.update(1 / 60);
  return a.getSnapshot();
}

function main() {
  console.log('='.repeat(78));
  console.log('132 · 离屏剔除可见包围盒（粒子尺寸 / Mesh 范围 / 旋转形状）');
  console.log('='.repeat(78));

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

    // ① 大尺寸贴图：原点在视口外，但粒子半径覆盖视口 → 不能剔除
    {
      const a = new ParticleAnimator(
        makeBase({
          position: { x: 100, y: 0, z: -1000 },
          shape: { enabled: false },
          startSize: K(200),
          startSizeY: K(200),
        }),
        new THREE.Texture()
      );
      const s = sim(a, 10);
      chk(
        '大 startSize 粒子（原点 x=100 在视口外，半尺寸 100 覆盖 x=0..50）不被误剔除',
        s.cullingPaused === false && s.count === 1 && s.systemTime > 0.1,
        `cull=${s.cullingPaused} n=${s.count} t=${s.systemTime.toFixed(3)}`
      );
    }

    // ② 旋转后的 Box 形状（模拟 glow01：boxX=200 经 3D nodeQuat 旋转后竖向伸入视口）
    {
      const s45 = Math.SQRT1_2;
      const a = new ParticleAnimator(
        makeBase({
          position: { x: 0, y: 100, z: -1000 },
          startSize: K(2),
          nodeQuat: [0, 0, s45, s45],
          nodeRotZ: 90,
          shape: {
            enabled: true,
            type: 5,
            boxX: 200,
            boxY: 0,
            radius: 1,
            length: 5,
            radiusThickness: 1,
            arc: 360,
            arcMode: 0,
            offsetX: 0,
            offsetY: 0,
            rotZ: 0,
          },
        }),
        new THREE.Texture()
      );
      const s = sim(a, 10);
      chk(
        'nodeQuat/nodeRotZ 旋转后的 Box(200×0) 竖向伸入视口（y=100±100）不被误剔除',
        s.cullingPaused === false && s.count === 1 && s.systemTime > 0.1,
        `cull=${s.cullingPaused} n=${s.count} t=${s.systemTime.toFixed(3)}`
      );
    }

    // ③ Mesh 渲染模式：顶点 ±2 × size20 = ±40，原点 x=80 时延伸至 x=40 进入视口
    {
      const a = new ParticleAnimator(
        makeBase({
          position: { x: 80, y: 0, z: -1000 },
          startSize: K(20),
          startSizeY: K(20),
          renderer: {
            renderMode: 4,
            alignment: 2,
            pivot: [0, 0, 0],
            velocityScale: 0,
            lengthScale: 0,
            mesh: {
              positions: [2, 0, -2, 0, 0, 2],
              uv0: [0, 0, 1, 0, 0.5, 1],
              indices: [0, 1, 2],
              scale: 1,
            },
          },
        }),
        new THREE.Texture()
      );
      const s = sim(a, 10);
      chk(
        'renderMode=4 Mesh 顶点范围（±40）进入视口不被误剔除',
        s.cullingPaused === false && s.count === 1 && s.systemTime > 0.1,
        `cull=${s.cullingPaused} n=${s.count} t=${s.systemTime.toFixed(3)}`
      );
    }

    // ④ 真正远离视口的普通系统仍应暂停（不回退 126/127 的剔除语义）
    {
      const a = new ParticleAnimator(
        makeBase({
          position: { x: 1000, y: 0, z: -1000 },
          shape: { enabled: false },
          startSize: K(10),
        }),
        new THREE.Texture()
      );
      const s = sim(a, 10);
      chk(
        '远离视口的小粒子系统（x=1000±5）仍 Pause 暂停（systemTime=0、未发射）',
        s.cullingPaused === true && s.count === 0 && s.systemTime === 0,
        `cull=${s.cullingPaused} n=${s.count} t=${s.systemTime}`
      );
    }
  } finally {
    SceneMod.designFrame.visibleRectAtZ = origVisible;
  }

  console.log('');
  console.log(`结果：pass=${pass} fail=${fail}`);
  if (fail) process.exit(1);
}

main();
