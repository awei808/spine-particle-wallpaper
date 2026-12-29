/**
 * 136 · 回归：三皮肤引擎修复（2026-12-23 / 见 REPORT_三皮肤问题排查_2026-12-23.md）
 *
 * 钉住四项修复与配置契约：
 *   [1] MinMaxCurve mode=2（TwoCurves）两条曲线共用 `scalar`（`a`），
 *       `minScalar`（`b`）是常量档残留 —— Colcher_S3 蝴蝶 `radial` / Freesia_S5
 *       `yumao` 旋转不再被 b=0 塌缩。
 *   [2] 贴图采样器 wrap 按槽独立：`textureWrap` / `maskWrap` 优先，缺省回退旧
 *       `uv.wrap`（旧 config 逐位不变）；Freesia_S5 `shui_ring` / `guang` 的
 *       repeat + 负 ST 不再被 clamp 到透明边缘。
 *   [3] 贴图动画层新增 `clipRect`（UI Mask/RectMask2D）与 `motion`/`motions`
 *       （NGUI TweenPosition）：Akaset_S5 云层裁剪 + 循环平移。
 *   [4] 配置字段投影/类型：TextureMeshConfig 的 `clipRect` / `motion` / `motions`。
 *
 * 用法：`npx ts-node --transpile-only _regress/136_回归_三皮肤引擎修复.ts`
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
  'packages',
  'spine-particle-runtime',
  'src',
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
    `   [${cond ? 'OK  ' : '✗!  '}] ${label}${detail ? '   ' + detail : ''}`
  );
}
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;
const K = (a: number) => ({ mode: 0, a, b: a });

function makeBase(over: any = {}): any {
  const c: any = {
    type: 'particle',
    name: 't136',
    textureFileName: 'T.png',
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
    maxNumParticles: 8,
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
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(8) }] },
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

function run(cfg: any, seconds = 0.1, dt = 1 / 60): any {
  const a: any = new ParticleAnimator(cfg, new THREE.Texture());
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) a.update(dt);
  return a;
}

function texCfg(over: any = {}): any {
  return Object.assign(
    {
      type: 'texture',
      width: 100,
      height: 100,
      textureFileName: 'T.png',
      tilesHorizontal: 1,
      tilesVertical: 1,
      numTiles: 1,
      tileDisplayDuration: 0,
      scale: 1,
      position: { x: 10, y: 20, z: -100 },
    },
    over
  );
}

console.log('='.repeat(78));
console.log('136 · 三皮肤引擎修复回归（2026-12-23）');
console.log('='.repeat(78));

/* ── [1] TwoCurves 共享 scalar ── */
console.log('\n[1] MinMaxCurve mode=2（TwoCurves）：两曲线共用 a，b 残留无效');
{
  const curve = {
    mode: 2,
    a: 1,
    b: 0,
    keysA: [
      [0, 1],
      [1, 1],
    ],
    keysB: [
      [0, 0.2],
      [1, 0.2],
    ],
  };
  const cfg = makeBase({
    startSize: K(100),
    sizeModule: { enabled: true, curve },
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(8) }] },
  });
  const a = run(cfg, 0.1);
  const sizes = a.getSnapshot().particles.map((p: any) => p.size / 100);
  const minS = Math.min(...sizes);
  const maxS = Math.max(...sizes);
  chk(
    'sizeModule mode2 b=0：值仍落在 [a·keysB, a·keysA] = [0.2, 1]（旧实现落 [0,1]）',
    minS >= 0.2 - 1e-6 && maxS <= 1 + 1e-6 && maxS - minS > 0.05,
    `min=${minS.toFixed(4)} max=${maxS.toFixed(4)}`
  );
  const cfgB = JSON.parse(JSON.stringify(cfg));
  cfgB.sizeModule.curve.b = 999;
  const b = run(cfgB, 0.1);
  const sizesB = b.getSnapshot().particles.map((p: any) => p.size);
  const same = sizes.every((v: number, i: number) =>
    near(v, sizesB[i] / 100, 1e-6)
  );
  chk('mode2 的 b 残留不参与求值（b=999 与 b=0 逐粒子一致）', same);
}

/* ── [2] 贴图 wrap 按槽独立 ── */
console.log('\n[2] textureWrap / maskWrap 独立，缺省回退 uv.wrap');
{
  const main = new THREE.Texture();
  const mask = new THREE.Texture();
  const rao = new THREE.Texture();
  const cfg = makeBase({
    uv: {
      enabled: false,
      tilesX: 1,
      tilesY: 1,
      cycles: 1,
      animationType: 0,
      frameOverTime: null,
      driftX: 0,
      driftY: 0,
      wrap: 'repeat',
    },
    textureWrap: 'clamp',
    maskWrap: 'repeat',
  });
  new ParticleAnimator(cfg, main, mask, undefined, 0, rao);
  chk(
    '主贴图 textureWrap=clamp 覆盖旧 uv.wrap=repeat',
    main.wrapS === THREE.ClampToEdgeWrapping &&
      main.wrapT === THREE.ClampToEdgeWrapping
  );
  chk(
    '遮罩贴图 maskWrap=repeat 独立于主贴图',
    mask.wrapS === THREE.RepeatWrapping && mask.wrapT === THREE.RepeatWrapping
  );
  chk('噪声回退 uv.wrap=repeat', rao.wrapS === THREE.RepeatWrapping);

  const main2 = new THREE.Texture();
  const mask2 = new THREE.Texture();
  const cfg2 = makeBase({
    uv: {
      enabled: false,
      tilesX: 1,
      tilesY: 1,
      cycles: 1,
      animationType: 0,
      frameOverTime: null,
      driftX: 0,
      driftY: 0,
      wrap: 'repeat',
    },
  });
  new ParticleAnimator(cfg2, main2, mask2);
  chk(
    '无新字段时旧 uv.wrap=repeat 仍同时作用于主/遮罩（旧 config 不变）',
    main2.wrapS === THREE.RepeatWrapping && mask2.wrapS === THREE.RepeatWrapping
  );
}

/* ── [3] TextureAnimator clipRect + motion ── */
console.log('\n[3] TextureAnimator clipRect 注入 + TweenPosition motion');
{
  const clip = { cx: 5, cy: 6, halfW: 30, halfH: 20, rotation: 0 };
  const anim: any = new TextureAnimator(
    texCfg({
      clipRect: clip,
      motion: { dx: 100, dy: -50, duration: 10, style: 1 },
    }),
    new THREE.Texture()
  );
  const material = anim.textureMesh.material;
  chk(
    'clipRect 安装 onBeforeCompile',
    typeof material.onBeforeCompile === 'function'
  );
  const shader: any = {
    uniforms: {},
    vertexShader: 'void main(){\n#include <common>\n#include <begin_vertex>\n}',
    fragmentShader:
      'void main(){\n#include <common>\n#include <clipping_planes_fragment>\n}',
  };
  material.onBeforeCompile(shader, null);
  chk(
    'clip uniform 写入中心/半宽高',
    near(shader.uniforms.uClipCenter.value.x, 5) &&
      near(shader.uniforms.uClipCenter.value.y, 6) &&
      near(shader.uniforms.uClipHalf.value.x, 30) &&
      near(shader.uniforms.uClipHalf.value.y, 20)
  );
  chk(
    '片元注入矩形外 discard；顶点注入世界坐标 varying',
    shader.fragmentShader.includes('discard') &&
      shader.fragmentShader.includes('uClipCenter') &&
      shader.vertexShader.includes('vClipWorld')
  );
  anim.update(2.5);
  chk(
    'motion 2.5s（Loop, duration=10）位移 25%：x=35 y=7.5',
    near(anim.textureMesh.position.x, 35, 1e-6) &&
      near(anim.textureMesh.position.y, 7.5, 1e-6),
    `pos=${anim.textureMesh.position.x},${anim.textureMesh.position.y}`
  );
  anim.update(7.5); // elapsed=10 => loop wraps to 0
  chk(
    'motion Loop 10s 回到起点',
    near(anim.textureMesh.position.x, 10, 1e-6) &&
      near(anim.textureMesh.position.y, 20, 1e-6),
    `pos=${anim.textureMesh.position.x},${anim.textureMesh.position.y}`
  );

  const ping: any = new TextureAnimator(
    texCfg({
      motion: { dx: 100, dy: 0, duration: 10, style: 2 },
    }),
    new THREE.Texture()
  );
  ping.update(12.5); // phase 1.25 -> p=0.75
  chk(
    'motion PingPong 1.25 周期回折（p=0.75 ⇒ x=85）',
    near(ping.textureMesh.position.x, 85, 1e-6),
    `x=${ping.textureMesh.position.x}`
  );

  const once: any = new TextureAnimator(
    texCfg({
      motion: { dx: 100, dy: 0, duration: 10, style: 0 },
    }),
    new THREE.Texture()
  );
  once.update(25);
  chk(
    'motion Once 结束后停在终点（x=110）',
    near(once.textureMesh.position.x, 110, 1e-6),
    `x=${once.textureMesh.position.x}`
  );
}

/* ── [4] yumao：3D startRotation + nodeQuat + RenderAlignment.Local ── */
console.log(
  '\n[4] 3D startRotation 在节点本地系与 nodeQuat 复合（Unity 2022.3 BakeMesh 对照）'
);
{
  // Freesia_S5 fx_touch01_yumao：q1 把本地 +Z 指向屏幕右下；startRotationX=90°
  // 使本地 Y 轴转到本地 +Z。Unity FeatherProbe 实测屏幕 X 轴 = q*localX =
  // (0.8727,0.4882)，屏幕 +Y 轴 = q*localZ = (0.4882,-0.8727)（面积 =
  // 尺寸 2×1 = 2）。旧实现把 Y 投成 0 ⇒ 零面积整层不可见；旧符号取反是 2×2
  // 投影近似留下的 bug（2026-12-29 P1 修正为完整 3D 矩阵）。
  const q1 = [0.680848539, 0.176051185, 0.180701971, 0.687603116];
  const a: any = run(
    makeBase({
      maxNumParticles: 1,
      startSize: K(2),
      startSizeY: K(1),
      size3D: true,
      startLifetime: K(10),
      startRotation3D: true,
      startRotationX: K(Math.PI / 2),
      startRotationY: K(0),
      startRotationZ: K(0),
      startRotation: K(0),
      nodeQuat: q1,
      renderer: { renderMode: 0, alignment: 2, pivot: [0, 0, 0] },
    }),
    1 / 60
  );
  const pos = a.geometry.getAttribute('position').array as Float32Array;
  const v0 = [pos[0], pos[1]];
  const v1 = [pos[3], pos[4]];
  const v3 = [pos[15], pos[16]];
  const X = [v1[0] - v0[0], v1[1] - v0[1]];
  const Y = [v3[0] - v0[0], v3[1] - v0[1]];
  const area = Math.abs(X[0] * Y[1] - X[1] * Y[0]);
  chk(
    'yumao 3D 旋转 + Local + q1：面积 ≈ 2×1 = 2（不再被压成零面积）',
    near(area, 2, 2e-3),
    `area=${area.toFixed(4)} X=${X.map((v) => v.toFixed(4))} Y=${Y.map((v) =>
      v.toFixed(4)
    )}`
  );
  chk(
    '屏幕 X 轴 = q1·localX，Y 轴 = q1·localZ（Unity FeatherProbe BakeMesh 实测方向）',
    near(X[0], 1.745411, 1e-3) &&
      near(X[1], 0.976462, 1e-3) &&
      near(Y[0], 0.488168, 1e-3) &&
      near(Y[1], -0.872681, 1e-3),
    `X=(${X[0].toFixed(4)},${X[1].toFixed(4)}) Y=(${Y[0].toFixed(
      4
    )},${Y[1].toFixed(4)})`
  );
}

console.log('\n' + '='.repeat(78));
console.log(`结果：${pass} 通过 / ${fail} 失败`);
console.log('='.repeat(78));
process.exit(fail ? 1 : 0);
