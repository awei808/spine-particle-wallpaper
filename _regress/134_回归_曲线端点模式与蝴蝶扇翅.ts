/**
 * 134 · 回归：Unity 曲线端点模式（Loop/PingPong/Clamp）与蝴蝶扇翅
 *
 * 背景：Unity 2022.3.62f2 `CurveWrapProbe` 实测 serialized `m_PreInfinity` /
 * `m_PostInfinity` 取值是 `0=PingPong / 1=Loop / 2=Clamp(缺省) / 3=Default(同 Loop)`。
 * 旧实现误映射为 `0=Constant / 1=Linear / 2=Cycle / 3=CycleWithOffset / 4=Oscillate`，
 * 且候选皮肤的 legacy schema 丢掉了 pre/post 元数据 ⇒ Lilyiro_S5 `hudie` 的
 * `RotationModule.x`（末键 t=0.1537，raw post=1 Loop）在寿命前 15% 扇完后被钳死，
 * 蝴蝶飞行时形态不变、显得僵硬。
 *
 * 本脚本钉住：
 *   1. `post=1` Loop：曲线关键帧段外循环，hudie 曲线在 3s/5s 仍在摆动 tiltBasis；
 *   2. 缺省 pre/post 仍按 Clamp（无这段字段的旧 config 保持端点值，行为兼容）；
 *   3. `post=2` Clamp 在关键帧结束后冻结；`post=0` PingPong 在端点间折返。
 *
 * 用法：npx ts-node --transpile-only _regress/134_回归_曲线端点模式与蝴蝶扇翅.ts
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
      name: 't134',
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
      cycleSec: 20,
      maxNumParticles: 1,
      prewarm: false,
      looping: true,
      autoplay: true,
      cullingMode: 3,
      startLifetime: K(12),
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

/** Advance the animator to a target particle age (seconds) and read tiltBasis. */
function tiltAt(over: any, targetAge: number): number[] | null {
  const a: any = new ParticleAnimator(makeBase(over), new THREE.Texture());
  let age = -1;
  for (let i = 0; i < 2000; i++) {
    a.update(1 / 60);
    const p = a.particles[0];
    if (p) {
      age = p.age;
      if (age >= targetAge) break;
    }
  }
  const p = a.particles[0];
  if (!p || !p.tiltOn) return null;
  return [p.txx, p.txy, p.tyx, p.tyy];
}
const diff = (a: number[] | null, b: number[] | null) =>
  a && b ? Math.max(...a.map((v, i) => Math.abs(v - b[i]))) : Infinity;

/** Lilyiro_S5 hudie RotationModule.x raw curve (scalar π, end key at 0.153727). */
const HUDIE_X = {
  mode: 1,
  a: Math.PI,
  b: 0,
  keysA: [
    [0.0, 0.0],
    [0.030745, -1.0],
    [0.122981, 1.0],
    [0.153727, 0.0],
  ],
  keysB: [],
  pre: 2,
  post: 1,
  headSlope: -11.666667,
  tailSlope: -23.757523,
  tangentsA: [
    [-11.666667, -11.666667],
    [0, 0],
    [0.535956, 0.535956],
    [-23.757523, -23.757523],
  ],
};

const PULSE_X = {
  mode: 1,
  a: 1,
  b: 0,
  keysA: [
    [0.0, 0.0],
    [0.05, 1.0],
    [0.1, 0.0],
  ],
  keysB: [],
  pre: 2,
  post: 1,
};

function main() {
  console.log('='.repeat(78));
  console.log('134 · 曲线端点模式（Loop/PingPong/Clamp）与 hudie 扇翅');
  console.log('='.repeat(78));

  // ① hudie raw post=1 = Loop：末键在 15.4% 寿命处，后面必须持续循环摆动
  {
    const base = {
      rotationEnabled: true,
      rotationSeparateAxes: true,
      rotationCurveX: HUDIE_X,
    };
    const t3 = tiltAt(base, 3.0);
    const t35 = tiltAt(base, 3.5);
    const t5 = tiltAt(base, 5.0);
    const t55 = tiltAt(base, 5.5);
    chk(
      'hudie raw post=1 (Unity Loop)：3s 后 tiltBasis 仍在变化（不是末键钳死）',
      Number.isFinite(diff(t3, t35)) && diff(t3, t35) > 0.05,
      `t3=${JSON.stringify(t3 && t3.map((v) => +v.toFixed(3)))} t3.5=${JSON.stringify(
        t35 && t35.map((v) => +v.toFixed(3))
      )} diff=${diff(t3, t35).toFixed(3)}`
    );
    chk(
      'hudie Loop 持续到 5s 以后（整段寿命都在扇动）',
      diff(t5, t55) > 0.05,
      `diff(5,5.5)=${diff(t5, t55).toFixed(3)}`
    );
  }

  // ② 缺省 pre/post（旧 legacy config 不带元数据）仍按 Clamp：末键后冻结
  {
    const legacyPulse: any = JSON.parse(JSON.stringify(PULSE_X));
    delete legacyPulse.pre;
    delete legacyPulse.post;
    const base = {
      rotationEnabled: true,
      rotationSeparateAxes: true,
      rotationCurveX: legacyPulse,
    };
    const t2 = tiltAt(base, 2.0);
    const t25 = tiltAt(base, 2.5);
    chk(
      '缺省 pre/post（legacy config 无字段）≡ Clamp：关键帧范围外保持末键（tilt 不变）',
      diff(t2, t25) < 1e-6,
      `diff(2,2.5)=${diff(t2, t25).toExponential(2)}`
    );
  }

  // ③ post=2 Clamp 显式：同缺省，末键后冻结
  {
    const pulse = Object.assign({}, PULSE_X, { post: 2 });
    const base = {
      rotationEnabled: true,
      rotationSeparateAxes: true,
      rotationCurveX: pulse,
    };
    const t2 = tiltAt(base, 2.0);
    const t25 = tiltAt(base, 2.5);
    chk(
      'post=2 (Clamp)：末键后保持端点值（tilt 不变）',
      diff(t2, t25) < 1e-6,
      `diff(2,2.5)=${diff(t2, t25).toExponential(2)}`
    );
  }

  // ④ post=0 PingPong：端点外折返，仍在摆动
  {
    const pulse = Object.assign({}, PULSE_X, { post: 0 });
    const base = {
      rotationEnabled: true,
      rotationSeparateAxes: true,
      rotationCurveX: pulse,
    };
    const t2 = tiltAt(base, 2.0);
    const t22 = tiltAt(base, 2.2);
    const t25 = tiltAt(base, 2.5);
    chk(
      'post=0 (PingPong)：关键帧范围外折返，2s 后 tilt 仍变化',
      diff(t2, t25) > 0.01 && diff(t2, t22) > 1e-4,
      `diff(2,2.2)=${diff(t2, t22).toFixed(4)} diff(2,2.5)=${diff(t2, t25).toFixed(4)}`
    );
  }

  console.log('');
  console.log(`结果：pass=${pass} fail=${fail}`);
  if (fail) process.exit(1);
}

main();
