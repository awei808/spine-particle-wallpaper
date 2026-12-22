/**
 * 133 · 回归：无形状粒子按 nodeQuat 完整旋转发射（Lilyiro_S5 hudie 蝴蝶方向）
 *
 * Unity 的 Shape 关闭/缺省时，粒子沿节点本地 +Z 发射；节点带任意 3D 四元数
 * 时，屏幕方向 = qrot(nodeQuat, (0,0,1)) 的 XY 分量，而不是旧 2D `emitDir`
 * 的近似角度。Lilyiro_S5 `hudie` 的 3D 倾斜四元数下旧实现朝右上飞出画外
 * （只留左上角一瞬白影），按四元数投影应横穿画面主体。
 *
 * 本脚本钉住：
 *   1. 有 nodeQuat + shape 关闭 ⇒ 初速度 = 四元数投影 × startSpeed（含 vz）；
 *   2. 无 nodeQuat ⇒ 继续用 emitDir 的旧 2D 方向（逐位兼容既有配置）；
 *   3. 纯 Z nodeQuat（本地 +Z 指向屏幕深度）⇒ 屏幕 XY 速度为 0，不制造横向偏移。
 *
 * 用法：npx ts-node --transpile-only _regress/133_回归_无形状按四元数发射方向.ts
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
const near = (a: number, b: number, eps = 1e-4) => Math.abs(a - b) <= eps;
const K = (a: number) => ({ mode: 0, a, b: a });

function makeBase(over: any = {}): any {
  return Object.assign(
    {
      type: 'particle',
      name: 't133',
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
      maxNumParticles: 1,
      prewarm: false,
      looping: true,
      autoplay: true,
      cullingMode: 3,
      startLifetime: K(10),
      startSpeed: K(13),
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

function spawnOne(over: any) {
  const a: any = new ParticleAnimator(
    makeBase(over),
    new THREE.Texture()
  );
  a.update(1 / 60);
  return a.particles[0];
}

// Lilyiro_S5 hudie world quaternion
const HQ = [-0.056619015, -0.732950091, 0.093374789, -0.671460867];

/** qrot(q, (0,0,1)) — same formula as src/animator/ParticleAnimator.ts */
function qrotZ(q: number[]): [number, number, number] {
  const [qx, qy, qz, qw] = q;
  const vx = 0;
  const vy = 0;
  const vz = 1;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

function main() {
  console.log('='.repeat(78));
  console.log('133 · 无形状粒子按 nodeQuat 完整旋转发射（Lilyiro_S5 hudie）');
  console.log('='.repeat(78));

  const expected = qrotZ(HQ);
  {
    const p = spawnOne({
      nodeQuat: HQ,
      startSpeed: K(13),
      shape: { enabled: false },
      // deliberately opposite legacy emitDir to prove nodeQuat wins
      emitDir: [0.272848, 0.962057],
    });
    chk(
      'nodeQuat hudie：vx/vy/vz = 13 × qrot(q,+Z)（向右略下，而非旧 emitDir 右上）',
      near(p.vx, 13 * expected[0], 1e-3) &&
        near(p.vy, 13 * expected[1], 1e-3) &&
        near(p.vz, 13 * expected[2], 1e-3),
      `v=(${p.vx.toFixed(3)},${p.vy.toFixed(3)},${p.vz.toFixed(3)}) exp=(${(
        13 * expected[0]
      ).toFixed(3)},${(13 * expected[1]).toFixed(
        3
      )},${(13 * expected[2]).toFixed(3)})`
    );
  }

  {
    const p = spawnOne({
      emitDir: [0, 1],
      startSpeed: K(13),
      shape: { enabled: false },
    });
    chk(
      '无 nodeQuat：继续按 emitDir [0,1] 旧 2D 方向发射（逐位兼容）',
      near(p.vx, 0, 1e-9) && near(p.vy, 13, 1e-6) && near(p.vz, 0, 1e-9),
      `v=(${p.vx},${p.vy},${p.vz})`
    );
  }

  {
    // 90° pure-Z rotation: local +Z stays along screen depth.
    const s = Math.SQRT1_2;
    const p = spawnOne({
      nodeQuat: [0, 0, s, s],
      emitDir: [1, 0],
      startSpeed: K(13),
      shape: { enabled: false },
    });
    chk(
      '纯 Z nodeQuat：本地 +Z 指向深度 ⇒ 屏幕 vx/vy≈0，vz=13',
      near(p.vx, 0, 1e-6) && near(p.vy, 0, 1e-6) && near(p.vz, 13, 1e-6),
      `v=(${p.vx.toFixed(4)},${p.vy.toFixed(4)},${p.vz.toFixed(4)})`
    );
  }

  console.log('');
  console.log(`结果：pass=${pass} fail=${fail}`);
  if (fail) process.exit(1);
}

main();
