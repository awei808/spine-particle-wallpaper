/**
 * 110 · 回归：**设计画幅下边界之外的柔和淡出**（`fadeBelowDesignFrame`）
 *
 * ## 背景（S6「蝶语吟花」hua01/hua02 底部硬切边）
 *
 * S6 的 `Fx_xk_hua_01/02.png` 底边本身被平切（alpha 在 415/433 行整条 255 → 0）。
 * 游戏取景里这条切边位于设计画幅下方之外，所以看不见；但壁纸在 `fitAspect:'width'`
 * 的窄视口（16:10 等）会多露出设计画幅下方的背景，切边就出现在屏幕里。
 * `clipToDesignFrame: true` 会把花在设计画幅下边界处硬切出一条新直线，仍然难看。
 *
 * 本回归钉住新增的 `ParticleMeshConfig.fadeBelowDesignFrame`：
 *   ① 开启时按 `designFrame.rectAtZ(z)` 求设计画幅下边界（转 mesh 本地 y），
 *      再向下延伸给定宽度作为淡出带；
 *   ② 缺省 / `0` / 非法值 ⇒ 关闭（`uFadeBelowOn=0`），旧工程逐位不变；
 *   ③ 着色器在加色/常规两支都把 `fade` 乘进最终输出，且 `fade<=0` 直接 discard；
 *   ④ 不干扰 `clipToDesignFrame` 的矩形裁剪。
 *
 * ## 用法
 *
 *   cd <仓库根目录>
 *   npx ts-node --transpile-only _regress/110_回归_设计画幅下缘淡出.ts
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
    `   [${cond ? 'OK  ' : '★!  '}] ${label}${detail ? '   ' + detail : ''}`
  );
}
const near = (a: number, b: number, eps = 1e-4) => Math.abs(a - b) <= eps;
const K = (a: number) => ({ mode: 0, a, b: a });

/** 干净基底：单粒子、固定在原点、尺寸 100×100（世界单位 = prefab） */
function makeBase(): any {
  return {
    type: 'particle',
    name: 't110',
    textureFileName: 'FX_cf_yun011.png',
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
      type: 4,
      angle: 25,
      radius: 1,
      length: 5,
      radiusThickness: 1,
      arc: 360,
      arcMode: 0,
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
  };
}

function build(cfg: any) {
  const a: any = new ParticleAnimator(cfg, new THREE.Texture());
  a.update(0.05);
  return a;
}

function main() {
  console.log('='.repeat(78));
  console.log('110 · fadeBelowDesignFrame：设计画幅下边界之外的 alpha 淡出');
  console.log('='.repeat(78));

  const SceneMod = require(path.join(ROOT, 'src', 'initScene'));
  const origRect = SceneMod.designFrame.rectAtZ;
  const MOCK_RECT = {
    left: -1000,
    right: 1600,
    bottom: -500,
    top: 700,
  };

  try {
    SceneMod.designFrame.rectAtZ = (_z: number) => MOCK_RECT;

    console.log('');
    console.log('[1] 开启：矩形换算与 uniform');

    const C = makeBase();
    C.position = { x: 100, y: 200, z: -1454 };
    C.fadeBelowDesignFrame = 50;
    const A = build(C);
    const un = A.mesh.material.uniforms;
    chk(
      'fadeBelowDesignFrame > 0 ⇒ uFadeBelowOn = 1',
      un.uFadeBelowOn.value === 1
    );
    chk(
      'uFadeBelowRange.x = 设计画幅 bottom − mesh.y（-500 − 200 = -700）',
      near(un.uFadeBelowRange.value.x, -700, 1e-6),
      String(un.uFadeBelowRange.value.x)
    );
    chk(
      'uFadeBelowRange.y = x − 淡出宽度（-700 − 50 = -750）',
      near(un.uFadeBelowRange.value.y, -750, 1e-6),
      String(un.uFadeBelowRange.value.y)
    );

    const fs = A.mesh.material.fragmentShader as string;
    chk(
      '片元着色器含 uFadeBelowOn 判定 + 线性 clamp + discard',
      /uFadeBelowOn\s*>\s*0\.5/.test(fs) &&
        /clamp\(\(vClipLocal\.y\s*-\s*uFadeBelowRange\.y\)/.test(fs) &&
        /fade\s*<=\s*0\.0[\s\S]*discard/.test(fs)
    );
    chk(
      '常规混合分支把 fade 乘进最终 alpha',
      /gl_FragColor\s*=\s*vec4\(c,\s*a \* vAlpha \* fade\)/.test(fs)
    );
    chk(
      '加色分支把 fade 乘进最终颜色',
      /gl_FragColor\s*=\s*vec4\(c \* vAlpha \* fade, 1\.0\)/.test(fs)
    );

    console.log('');
    console.log('[2] 关闭（缺省 / 0 / 非法值）⇒ 旧工程零影响');

    const D0 = makeBase();
    D0.position = { x: 100, y: 200, z: -1454 };
    const R0 = build(D0);
    chk(
      '缺省 ⇒ uFadeBelowOn = 0',
      R0.mesh.material.uniforms.uFadeBelowOn.value === 0
    );

    const Dz = makeBase();
    Dz.position = { x: 100, y: 200, z: -1454 };
    Dz.fadeBelowDesignFrame = 0;
    chk(
      'fadeBelowDesignFrame = 0 ⇒ uFadeBelowOn = 0',
      build(Dz).mesh.material.uniforms.uFadeBelowOn.value === 0
    );

    const Dn = makeBase();
    Dn.position = { x: 100, y: 200, z: -1454 };
    Dn.fadeBelowDesignFrame = NaN;
    chk(
      'fadeBelowDesignFrame = NaN ⇒ uFadeBelowOn = 0',
      build(Dn).mesh.material.uniforms.uFadeBelowOn.value === 0
    );

    console.log('');
    console.log('[3] designFrame 不可用 ⇒ 关闭并告警');

    SceneMod.designFrame.rectAtZ = (_z: number) => null;
    const warns: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: any[]) => {
      warns.push(args.join(' '));
    };
    const Dm = makeBase();
    Dm.position = { x: 100, y: 200, z: -1454 };
    Dm.fadeBelowDesignFrame = 50;
    let Rm: any;
    try {
      Rm = build(Dm);
    } finally {
      console.warn = origWarn;
    }
    chk(
      'rectAtZ 返回 null ⇒ uFadeBelowOn = 0',
      Rm.mesh.material.uniforms.uFadeBelowOn.value === 0
    );
    chk(
      'warn 文案指出 fadeBelowDesignFrame 需要 initScene',
      warns.some((w) => w.includes('fadeBelowDesignFrame'))
    );

    console.log('');
    console.log('[4] 与 clipToDesignFrame 互不干扰');

    SceneMod.designFrame.rectAtZ = (_z: number) => MOCK_RECT;
    const C2 = makeBase();
    C2.position = { x: 100, y: 200, z: -1454 };
    C2.fadeBelowDesignFrame = 50;
    const R2 = build(C2);
    chk(
      '只开淡出时 uClipOn = 0（clip 矩形裁剪不受影响）',
      R2.mesh.material.uniforms.uClipOn.value === 0
    );

    const C3 = makeBase();
    C3.position = { x: 100, y: 200, z: -1454 };
    C3.clipToDesignFrame = true;
    C3.fadeBelowDesignFrame = 50;
    const R3 = build(C3);
    chk(
      '同时开启：uClipOn = 1 且 uFadeBelowOn = 1',
      R3.mesh.material.uniforms.uClipOn.value === 1 &&
        R3.mesh.material.uniforms.uFadeBelowOn.value === 1
    );
  } finally {
    SceneMod.designFrame.rectAtZ = origRect;
  }

  console.log('');
  console.log('─'.repeat(78));
  console.log(`   结果：${pass} 通过 / ${fail} 失败`);
  console.log('─'.repeat(78));
  if (fail > 0) {
    process.exit(1);
  }
}

main();
