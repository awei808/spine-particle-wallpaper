/**
 * 141 · 回归：gravityUnitScale（设计 px / 世界单位换算）重力换算
 *
 * 背景：`Physics.gravity` 是 Unity 世界单位（m/s²），粒子局部速度/尺寸是 prefab
 * 设计像素。UI form 路径真值为 37.5 设计 px / 世界单位（UICamera ortho 10 +
 * CanvasScaler 750）；运行时读取可选 `meshConfig.gravityUnitScale`（缺省 1 保持旧
 * config 逐位不变），常量与 `gravityModifierCurve` 两条路径同乘该因子；**不乘节点
 * 自身 `localScale`**（节点缩放对世界位移无影响，见 `_regress/115`）。
 * 本脚本用 30 作为任意测试因子验证乘法的线性（30 是已证伪的旧默认，不是游戏真值；
 * 游戏真值 37.5 的行为由管线解码 + 同一乘法覆盖）。
 *
 * 断言：
 *   1. 缺省/显式 1 与旧行为逐位一致；
 *   2. gravityUnitScale=30（任意因子）⇒ 1 s 位移 ×30；
 *   3. localScale=1 与 30 在 gravityUnitScale=30 下位移仍逐位相同；
 *   4. unitScale=2 位移再 ×2；
 *   5. 非法值（0 / 负数 / NaN）回退 1；
 *   6. `gravityModifierCurve`（TwoConstants）路径同样 ×30。
 *
 * 用法：npx ts-node --transpile-only _regress/141_回归_重力Canvas换算.ts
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
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;
const K = (a: number) => ({ mode: 0, a, b: a });

function makeBase(over: any = {}): any {
  return Object.assign(
    {
      type: 'particle',
      name: 't141',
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
      cycleSec: 1,
      maxNumParticles: 8,
      prewarm: false,
      looping: false,
      autoplay: true,
      startLifetime: K(10),
      startSpeed: K(0),
      startSize: K(10),
      startSizeY: K(10),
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
      shape: { enabled: false },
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
    },
    over
  );
}

function run(cfg: any, seconds: number, dt = 1 / 60): any {
  const a: any = new ParticleAnimator(cfg, new THREE.Texture());
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) a.update(dt);
  return a;
}

function main() {
  console.log('='.repeat(78));
  console.log('141 · gravityUnitScale（设计 px / 世界单位；测试因子 ×30）');
  console.log('='.repeat(78));
  const dt = 1 / 60;
  // 半隐式欧拉：sum_{k=1..n} a·k·dt·dt = a·(t²/2 + t·dt/2)
  const baseAcc = -9.81 * 0.05;
  const baseY = baseAcc * (0.5 + dt / 2);

  const mk = (over: any) =>
    makeBase(
      Object.assign(
        {
          gravityModifier: 0.05,
          gravityUnitScale: undefined,
          startLifetime: K(10),
        },
        over
      )
    );

  const yDefault = run(mk({}), 1).particles[0].y;
  const yUndef = run(mk({ gravityUnitScale: undefined }), 1).particles[0].y;
  const yOne = run(mk({ gravityUnitScale: 1 }), 1).particles[0].y;
  const y30 = run(mk({ gravityUnitScale: 30 }), 1).particles[0].y;
  const y30S30 = run(mk({ localScale: 30, gravityUnitScale: 30 }), 1)
    .particles[0].y;
  const y30U2 = run(mk({ unitScale: 2, gravityUnitScale: 30 }), 1).particles[0]
    .y;
  console.log(
    `   y(默认)=${yDefault.toFixed(6)}  y(×30)=${y30.toFixed(
      6
    )}  y(30,s=30)=${y30S30.toFixed(6)}  y(30,u=2)=${y30U2.toFixed(6)}`
  );
  chk(
    '缺省 / 显式 1 与旧公式逐位一致（−0.05·9.81·(0.5+dt/2)）',
    Math.abs(yDefault - baseY) < 1e-6 &&
      yDefault === yUndef &&
      yOne === yDefault
  );
  chk(
    'gravityUnitScale=30 ⇒ 1 s 位移 ×30',
    Math.abs(y30 - 30 * yDefault) < 1e-5,
    `${y30} vs ${30 * yDefault}`
  );
  chk(
    'gravityUnitScale=30 下 localScale=1 与 30 位移逐位相同（不乘节点缩放）',
    y30 === y30S30,
    `${y30} vs ${y30S30}`
  );
  chk(
    'gravityUnitScale=30 下 unitScale=2 ⇒ 位移再 ×2',
    Math.abs(y30U2 - 2 * y30) < 1e-5,
    `${y30U2} vs ${2 * y30}`
  );

  for (const [label, val] of [
    ['0', 0],
    ['负数', -30],
    ['NaN', NaN],
    ['Infinity', Infinity],
  ] as Array<[string, number]>) {
    const y = run(mk({ gravityUnitScale: val }), 1).particles[0].y;
    chk(
      `非法 gravityUnitScale=${label} ⇒ 回退 1（与缺省逐位相同）`,
      y === yDefault,
      `${y} vs ${yDefault}`
    );
  }

  // gravityModifierCurve（TwoConstants）路径同样 ×30
  const curveOver = {
    gravityModifier: 0,
    gravityModifierCurve: { mode: 3, a: 0.2, b: 0.2, keysA: [], keysB: [] },
  };
  const yc1 = run(mk(curveOver), 1).particles[0].y;
  const yc30 = run(
    mk(Object.assign({}, curveOver, { gravityUnitScale: 30 })),
    1
  ).particles[0].y;
  const wantCurve = -0.2 * 9.81 * (0.5 + dt / 2);
  console.log(
    `   曲线路径 y(默认)=${yc1.toFixed(6)}  y(×30)=${yc30.toFixed(
      6
    )}  want1=${wantCurve.toFixed(6)}`
  );
  chk(
    'gravityModifierCurve 路径：缺省 = −0.2·9.81·(0.5+dt/2)',
    Math.abs(yc1 - wantCurve) < 1e-6
  );
  chk(
    'gravityModifierCurve 路径：gravityUnitScale=30 ⇒ 位移 ×30',
    Math.abs(yc30 - 30 * yc1) < 1e-5,
    `${yc30} vs ${30 * yc1}`
  );

  // 零重力系统带 gravityUnitScale 仍无位移
  const yZero = run(mk({ gravityModifier: 0, gravityUnitScale: 30 }), 1)
    .particles[0].y;
  chk('gravityModifier=0 + gravityUnitScale=30 ⇒ 无重力位移', yZero === 0);

  console.log('');
  console.log(`结果：pass=${pass} fail=${fail}`);
  if (fail) process.exit(1);
}

main();
