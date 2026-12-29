/**
 * 120 · 回归：`FX_qqc/raodong_add` 噪声扰动层（Akaset_S4 glow03）
 *
 * 钉住四件事：
 *   1. `raodong` 配置只在 `blend === 'add'` 时启用；旧工程不生成 `aRd` 顶点流，
 *      着色器源码里也不出现 `uRdMap`（逐位兼容）。
 *   2. `aRd = (baseUv.xy, customData.x, 0)`：baseUv 是未经 `_Dffuse_ST` / `_mask_ST` /
 *      漂移变换的 `in_TEXCOORD0`；`customData.x` 在 `CustomDataModule.enabled=false`
 *      时恒 0（对应渲染器顶点流 `[0,1,3,4,5,34]` 下 `in_TEXCOORD1.x = Custom1.x`）。
 *   3. uniform 逐项等于材质解码值：`_Raodong_tex_ST` / `_Rongdong_UV` /
 *      `_G_Raodong_qiangdu` / `_Rotater` / `_Dffuse_ST.xy` / `tint` / 独立噪声贴图。
 *   4. `uTime` 每帧取全局 `_Time.y`（不再跟随 `systemTime`），顶点旋转/扰动 UV 源与片元 raodong 分支存在。
 *
 * 用法：
 *   npx ts-node --transpile-only _regress/120_回归_raodong_add扰动着色.ts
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
const { bindParticleScene } = require(path.join(
  ROOT,
  'packages',
  'spine-particle-runtime',
  'src',
  'sceneBridge'
));
const GLOBAL_T = 2.25;
bindParticleScene({ getGlobalTime: () => GLOBAL_T });

let pass = 0;
let fail = 0;
function chk(label: string, cond: boolean, detail?: string) {
  if (cond) pass++;
  else fail++;
  console.log(
    `   [${cond ? 'OK  ' : '★!  '}] ${label}${detail ? '   ' + detail : ''}`
  );
}
const near = (a: number, b: number, eps = 1e-4) => Math.abs(a - b) <= eps;
const K = (a: number) => ({ mode: 0, a, b: a });

function makeBase(): any {
  return {
    type: 'particle',
    name: 't120_glow03',
    textureFileName: 'FX_ZC_Noise013.png',
    maskFileName: 'FX_ZC_Mask195.png',
    blend: 'add',
    alphe: 1,
    tint: [1, 1, 1, 0.392157],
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
      driftY: 0.1,
      wrap: 'repeat',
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
    position: { x: 0, y: 0, z: -1510 },
    groupRotation: null,
  };
}

function makeGlow03(): any {
  const c = makeBase();
  c.textureUvScale = [0.1, 0.8];
  c.maskUvScale = [1, -1];
  c.maskUvOffset = [0, -0.01];
  c.raodong = {
    uvScale: [0.2, 1.3],
    uvOffset: [0, 0],
    drift: [0, -0.03],
    strength: 0.1,
    rotater: 0,
  };
  return c;
}

function main() {
  console.log('='.repeat(78));
  console.log('120 · raodong_add 噪声扰动层（Akaset_S4 glow03）');
  console.log('='.repeat(78));

  /* ── ① 旧工程零回归 ── */
  console.log('');
  console.log(
    '[1] 旧工程（无 raodong / 非 add）：不生成 aRd，不走 raodong 着色'
  );
  const BASE = makeBase();
  BASE.blend = 'normal';
  const legacy = new ParticleAnimator(BASE, new THREE.Texture());
  legacy.update(0.05);
  const legacyMat = legacy.mesh.material;
  chk(
    '无 raodong：geometry 没有 aRd 顶点流',
    legacy.geometry.getAttribute('aRd') === undefined
  );
  chk(
    '无 raodong：material.uniforms 没有 uRdMap',
    legacyMat.uniforms.uRdMap === undefined
  );
  chk(
    '无 raodong：fragmentShader 不含 raodong 分支',
    !/uRdMap|uRdStrength|vRdUv/.test(legacyMat.fragmentShader)
  );
  const legacyTextured = new ParticleAnimator(makeBase(), new THREE.Texture());
  legacyTextured.update(0.05);
  chk(
    '旧 add 粒子（UVliudong）仍走原分支（有 uAdditive、无 uRdMap）',
    legacyTextured.mesh.material.fragmentShader.includes('uAdditive > 0.5') &&
      !legacyTextured.mesh.material.fragmentShader.includes('uRdMap')
  );

  const NORMAL_RD = makeGlow03();
  NORMAL_RD.blend = 'normal';
  NORMAL_RD.raodong = Object.assign({}, NORMAL_RD.raodong, {
    quse: -1,
    power: 1,
  });
  const normalRd = new ParticleAnimator(NORMAL_RD, new THREE.Texture());
  normalRd.update(0.05);
  const normalFs = normalRd.mesh.material.fragmentShader as string;
  chk(
    'raodong 配在 non-add（raodong_alphablended）：启用 alphablended raodong 分支（非 add 路径）',
    !!normalRd.geometry.getAttribute('aRd') &&
      normalRd.mesh.material.uniforms.uRdMap !== undefined &&
      normalRd.mesh.material.uniforms.uRdQuse.value === -1 &&
      normalRd.mesh.material.uniforms.uRdPower.value === 1 &&
      /rdColor\s*\+\s*uRdQuse/.test(normalFs) &&
      /rdAlpha/.test(normalFs) &&
      /uRdMode\s*>\s*1\.5/.test(normalFs)
  );

  /* ── ② 顶点流 aRd：baseUv + customData.x ── */
  console.log('');
  console.log('[2] aRd 顶点流 = (in_TEXCOORD0, Custom1.x)');
  const mainTex = new THREE.Texture();
  const rdTex = new THREE.Texture();
  const C = makeGlow03();
  const a: any = new ParticleAnimator(
    C,
    mainTex,
    new THREE.Texture(),
    undefined,
    0,
    rdTex
  );
  a.update(0.05);
  const rdAttr = a.geometry.getAttribute('aRd');
  chk('raodong add：geometry 创建 aRd 属性', !!rdAttr && rdAttr.itemSize === 4);
  const rda = rdAttr.array as Float32Array;
  const cnt = a.geometry.drawRange.count;
  chk(
    '6 个 quad 顶点的 baseUv = 原始 uv（不被 _Dffuse_ST / 漂移改写）',
    cnt === 6 &&
      near(rda[0], 0) &&
      near(rda[1], 0) &&
      near(rda[4], 1) &&
      near(rda[5], 0) &&
      near(rda[8], 1) &&
      near(rda[9], 1),
    `v0=(${rda[0]},${rda[1]}) v1=(${rda[4]},${rda[5]}) v2=(${rda[8]},${rda[9]})`
  );
  chk(
    'CustomDataModule.enabled=false ⇒ weight = 0（= in_TEXCOORD1.x）',
    near(rda[2], 0) && near(rda[6], 0) && near(rda[10], 0)
  );

  const CD = makeGlow03();
  CD.customData = { enabled: true, offon: 0, curve: K(0.25) };
  const acd: any = new ParticleAnimator(CD, new THREE.Texture());
  acd.update(0.05);
  const rdcd = acd.geometry.getAttribute('aRd').array as Float32Array;
  chk(
    'CustomDataModule.enabled=true + scalar=0.25 ⇒ weight = 0.25',
    near(rdcd[2], 0.25) && near(rdcd[6], 0.25)
  );
  const CDD = makeGlow03();
  CDD.customData = { enabled: false, offon: 0, curve: K(0.25) };
  const acdd: any = new ParticleAnimator(CDD, new THREE.Texture());
  acdd.update(0.05);
  chk(
    'CustomDataModule.enabled=false 且残留 scalar=0.25 ⇒ 仍按 0 处理',
    near((acdd.geometry.getAttribute('aRd').array as Float32Array)[2], 0)
  );
  chk(
    'aRd 的 updateRange = 顶点数 × 4 且已标脏',
    rdAttr.updateRange.count === cnt * 4 && rdAttr.version > 0
  );

  /* ── ③ uniform 与材质解码值逐项一致 ── */
  console.log('');
  console.log(
    '[3] uniform 映射：_Raodong_tex_ST / _Rongdong_UV / strength / rotater / tint'
  );
  const u = a.mesh.material.uniforms;
  chk(
    '_Raodong_tex_ST ⇒ uRdUvScale / uRdUvOffset',
    u.uRdUvScale.value.x === 0.2 &&
      u.uRdUvScale.value.y === 1.3 &&
      u.uRdUvOffset.value.x === 0 &&
      u.uRdUvOffset.value.y === 0
  );
  chk(
    '_Rongdong_UV ⇒ uRdDrift = (0, -0.03)',
    u.uRdDrift.value.x === 0 && u.uRdDrift.value.y === -0.03
  );
  chk(
    '_G_Raodong_qiangdu ⇒ uRdStrength = 0.1；_Rotater ⇒ uRdRotater = 0',
    u.uRdStrength.value === 0.1 && u.uRdRotater.value === 0
  );
  chk(
    '_Dffuse_ST.xy ⇒ uTexScaleST = (0.1, 0.8)',
    u.uTexScaleST.value.x === 0.1 && u.uTexScaleST.value.y === 0.8
  );
  chk(
    '_color(+_qiangdu) ⇒ uTint = (1,1,1,0.392157)',
    u.uTint.value.x === 1 &&
      u.uTint.value.y === 1 &&
      u.uTint.value.z === 1 &&
      near(u.uTint.value.w, 0.392157)
  );
  chk('独立 raodongTexture 传入 ⇒ uRdMap 使用它', u.uRdMap.value === rdTex);
  const sameTexAnim = new ParticleAnimator(
    makeGlow03(),
    mainTex,
    new THREE.Texture(),
    undefined,
    0,
    null
  );
  chk(
    'raodongTexture 缺省 ⇒ 与主贴图共用 uRdMap',
    sameTexAnim.mesh.material.uniforms.uRdMap.value === mainTex
  );

  /* ── ④ uTime = 全局 _Time.y + 着色器公式源 ── */
  console.log('');
  console.log('[4] uTime 使用全局 _Time.y；raodong 片元/顶点公式就位');
  const T = makeGlow03();
  const at: any = new ParticleAnimator(T, new THREE.Texture());
  for (let i = 0; i < 5; i++) at.update(0.2);
  const snapT = at.getSnapshot();
  chk(
    'uTime 每帧取全局 _Time.y（不随 systemTime）',
    near(at.mesh.material.uniforms.uTime.value, GLOBAL_T, 1e-9) &&
      Math.abs(snapT.systemTime - GLOBAL_T) > 0.1,
    `uTime=${at.mesh.material.uniforms.uTime.value} systemTime=${snapT.systemTime}`
  );
  const vs = at.mesh.material.vertexShader as string;
  const fs = at.mesh.material.fragmentShader as string;
  chk(
    '顶点阶段：噪声 UV 绕 (0.5,0.5) 旋转 + _Rongdong_UV·t + baseUv ⇒ *_Raodong_tex_ST',
    /rdBase\s*=\s*aRd\.xy\s*-\s*vec2\(0\.5\)/.test(vs) &&
      /rdCos\s*\*\s*rdBase\.x\s*\+\s*rdSin\s*\*\s*rdBase\.y/.test(vs) &&
      /rdRot\s*\+\s*uRdDrift\s*\*\s*uTime\s*\+\s*aRd\.xy/.test(vs) &&
      /\*\s*uRdUvScale\s*\+\s*uRdUvOffset/.test(vs)
  );
  chk(
    '片元阶段：噪声 .xy 扰动 + _Dffuse_ST·strength + vs4，再取遮罩 .z',
    /texture2D\(uRdMap,\s*vRdUv\)\.xy/.test(fs) &&
      /vRdWeight\s*\*\s*\(vBaseUv\s*-\s*rdNoise\)\s*\+\s*rdNoise/.test(fs) &&
      /rdUv\s*\*\s*uTexScaleST\s*\*\s*uRdStrength\s*\+\s*vTexUv/.test(fs) &&
      /texture2D\(uMask,\s*vMaskUv\)\.z/.test(fs)
  );
  chk(
    '片元输出：灰度点积 + vs_COLOR0.rgb*a + alpha 恒 1',
    /dot\(rdColor,\s*vec3\(0\.300000012,\s*0\.589999974,\s*0\.109999999\)\)/.test(
      fs
    ) &&
      /rdGray\s*\*\s*vStartCol\.rgb\s*\*\s*vStartCol\.a/.test(fs) &&
      /gl_FragColor\s*=\s*vec4\([^;]*,\s*1\.0\)/.test(fs)
  );
  chk(
    'raodong 走 uniform 分支（uRdMode），旧 UVliudong 仅在 else 分支保留',
    /uRdMode\s*>\s*1\.5/.test(fs) &&
      /uRdMode\s*>\s*0\.5/.test(fs) &&
      /uAdditive\s*>\s*0\.5/.test(fs)
  );

  console.log('');
  console.log('─'.repeat(78));
  console.log(`   结果：${pass} 通过 / ${fail} 失败`);
  console.log('─'.repeat(78));
  if (fail > 0) process.exit(1);
}

main();
