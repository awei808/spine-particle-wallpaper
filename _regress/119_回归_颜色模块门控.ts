/**
 * 119 · 回归：ColorModule.enabled / alphaSource 门控（2026-12-19）
 *
 * 背景：Colcher_S2 `huaban*` 原始 `ColorModule.enabled = false`，但序列化里
 * 残留旧 alphaKeys（0→1→0）；旧引擎无条件套用 alphaKeys，导致楼梯扶手上的
 * 花随粒子寿命忽明忽暗。关闭 ColorModule 时 alpha 必须全程恒定（只靠
 * RotationModule 微微摆动）；开启时仍按 alphaKeys 淡入淡出。
 *
 * 用法：`npx ts-node --transpile-only _regress/119_回归_颜色模块门控.ts`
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
  if (cond) {
    pass++;
  } else {
    fail++;
  }
  console.log(
    `   [${cond ? 'OK  ' : '✗!  '}] ${label}${detail ? '   ' + detail : ''}`
  );
}
const K = (a: number) => ({ mode: 0, a, b: a });

function makeBase(over: any = {}): any {
  const c: any = {
    type: 'particle',
    name: 't116',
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
    cycleSec: 1,
    maxNumParticles: 1,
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
    colorModule: {
      enabled: false,
      alphaKeys: [],
      alphaSource: 'constant',
    },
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
      bursts: [{ time: 0, count: { mode: 0, a: 1, b: 1 } }],
    },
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

function firstVertexAlpha(colorModule: any, seconds: number): number {
  const c = makeBase({ colorModule });
  const a: any = new ParticleAnimator(c, new THREE.Texture());
  const dt = 1 / 60;
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) {
    a.update(dt);
  }
  return a.alphaAttr.array[0];
}

console.log('='.repeat(78));
console.log('119 · ColorModule.enabled / alphaSource 门控');
console.log('='.repeat(78));

const staleKeys = [
  [0, 0],
  [0.5, 1],
  [1, 0],
];

// 显式关闭标记（profile respectColorModuleEnabled 生成）：残留 alphaKeys 不生效，alpha 恒为 1
const disabledAlpha = firstVertexAlpha(
  { enabled: false, alphaKeys: staleKeys, alphaSource: 'disabled' },
  1.0
);
chk(
  "alphaSource='disabled' + 残留 alphaKeys ⇒ alpha=1（花朵不闪）",
  Math.abs(disabledAlpha - 1) < 1e-6,
  `alpha=${disabledAlpha.toFixed(6)}`
);

// 既有 golden 兼容：constant（enabled=false）仍沿用残留渐变近似 shader 淡出
const legacyAlpha = firstVertexAlpha(
  { enabled: false, alphaKeys: staleKeys, alphaSource: 'constant' },
  2.5
);
chk(
  "alphaSource='constant'（旧 golden）⇒ 保留残留 alphaKeys 近似（t=0.25 ⇒ 0.5）",
  Math.abs(legacyAlpha - 0.5) < 1e-6,
  `alpha=${legacyAlpha.toFixed(6)}`
);

// 开启 ColorModule：alphaKeys 正常随寿命插值
const onHalf = firstVertexAlpha(
  { enabled: true, alphaKeys: staleKeys, alphaSource: 'colorModule' },
  5.0
);
chk(
  'ColorModule.enabled=true ⇒ 按 alphaKeys 求值（t=0.5 ⇒ 1.0）',
  Math.abs(onHalf - 1) < 1e-6,
  `alpha=${onHalf.toFixed(6)}`
);
const onQuarter = firstVertexAlpha(
  { enabled: true, alphaKeys: staleKeys, alphaSource: 'colorModule' },
  2.5
);
chk(
  'ColorModule.enabled=true ⇒ t=0.25 ⇒ 0.5',
  Math.abs(onQuarter - 0.5) < 1e-6,
  `alpha=${onQuarter.toFixed(6)}`
);

// TwoColors (mode=2)：每颗粒子二选一，不是沿梯度插值
{
  const c = makeBase({
    maxNumParticles: 32,
    emission: {
      rateOverTime: K(0),
      bursts: [{ time: 0, count: { mode: 0, a: 32, b: 32 } }],
    },
    colorModule: { enabled: false, alphaKeys: [], alphaSource: 'disabled' },
    startColorGradient: {
      mode: 2,
      colorKeys: [
        [0, [0, 0, 1]],
        [1, [1, 1, 1]],
      ],
      alphaKeys: [
        [0, 0.2],
        [1, 1],
      ],
    },
  });
  const a: any = new ParticleAnimator(c, new THREE.Texture());
  a.update(1 / 60);
  const scs = a.startColAttr.array as Float32Array;
  let minCount = 0;
  let maxCount = 0;
  let bad = 0;
  for (let i = 0; i < 32; i++) {
    const r = scs[i * 4];
    const g = scs[i * 4 + 1];
    const b = scs[i * 4 + 2];
    const al = scs[i * 4 + 3];
    const isMin =
      Math.abs(r - 0) < 1e-6 &&
      Math.abs(g - 0) < 1e-6 &&
      Math.abs(b - 1) < 1e-6 &&
      Math.abs(al - 0.2) < 1e-6;
    const isMax =
      Math.abs(r - 1) < 1e-6 &&
      Math.abs(g - 1) < 1e-6 &&
      Math.abs(b - 1) < 1e-6 &&
      Math.abs(al - 1) < 1e-6;
    if (isMin) minCount++;
    else if (isMax) maxCount++;
    else bad++;
  }
  chk(
    'TwoColors mode=2：颜色/alpha 只能二选一（无中间插值）',
    bad === 0 && minCount > 0 && maxCount > 0,
    `min=${minCount} max=${maxCount} bad=${bad}`
  );
}

console.log('');
if (fail > 0) {
  console.log(`✗ ${fail} 项失败，${pass} 项通过`);
  process.exit(1);
}
console.log(`✓ 全部通过（${pass} 项）`);
