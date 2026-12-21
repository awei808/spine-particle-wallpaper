/**
 * 124 · 回归：粒子 P1 Trail 运行时（2026-12-21）
 *
 * 覆盖：
 *   ① 缺省/显式默认字段逐位一致；旧 `textureMode=0` Stretch 路径不变
 *   ② `textureMode` 枚举映射（UnityCsReference ParticleSystemEnums.cs：
 *      Stretch=0 / Tile=1 / DistributePerSegment=2 / RepeatPerSegment=3 / Static=4；
 *      旧 TODO 表把 1/2 标签写反，本回归钉住官方映射）
 *   ③ `sizeAffectsWidth`：本地单位粒子尺寸乘 prefab 单位宽度，再统一乘一次 s×u
 *   ④ `inheritParticleColor=false`：丝带基色/alpha 取白，不被粒子颜色/alpha 门控
 *   ⑤ `dieWithParticles=false`：粒子移除后 detached 丝带继续渲染、按点龄衰减并过期
 *   ⑥ `worldSpace`：静态发射器下与 false 观测等价，但保留标志
 *
 * 用法：`npx ts-node --transpile-only _regress/124_回归_粒子P1Trail.ts`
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
  const c: any = {
    type: 'particle',
    name: 't124',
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
    cycleSec: 10,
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
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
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

/** 确定性的移动丝带：每 0.1s 走 0.5，4 步后 x=2、4 个轨迹点（含出生点）。 */
function trailCfg(
  trailOver: any = {},
  over: any = {},
  speed = 10,
  lifetime = 10
): any {
  const trail: any = {
    enabled: true,
    lifetime: 0.5,
    minVertexDistance: 0.1,
    width: K(2),
    textureMode: 0,
    colorOverTrailAlpha: [],
    colorOverLifetimeAlpha: [],
    maxPoints: 8,
  };
  Object.assign(trail, trailOver);
  return makeBase(
    Object.assign(
      {
        startLifetime: K(lifetime),
        startSize: K(4),
        startSpeed: K(0),
        velocity: { enabled: true, x: K(speed), y: K(0), speedModifier: 1 },
        emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
        trail,
      },
      over
    )
  );
}

function makeAnim(c: any): any {
  return new ParticleAnimator(c, new THREE.Texture());
}
function steps(a: any, n: number, dt = 0.1): void {
  for (let i = 0; i < n; i++) a.update(dt);
}
function geom(a: any): any {
  const n = a.geometry.drawRange.count;
  const pos = a.geometry.getAttribute('position').array as Float32Array;
  const uv = a.geometry.getAttribute('uv').array as Float32Array;
  const maskUv = a.geometry.getAttribute('aMaskUv').array as Float32Array;
  const alpha = a.geometry.getAttribute('aAlpha').array as Float32Array;
  const sc = a.geometry.getAttribute('aStartCol').array as Float32Array;
  return {
    n,
    pos: Array.from(pos.slice(0, n * 3)),
    uv: Array.from(uv.slice(0, n * 2)),
    maskUv: Array.from(maskUv.slice(0, n * 2)),
    alpha: Array.from(alpha.slice(0, n)),
    sc: Array.from(sc.slice(0, n * 4)),
  };
}
function bounds(a: any): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
} {
  const g = geom(a);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < g.n; i++) {
    const x = g.pos[i * 3];
    const y = g.pos[i * 3 + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY };
}

console.log('='.repeat(78));
console.log(
  '124 · 粒子 P1 Trail（UV 模式 / 宽度 / 颜色 / detached / worldSpace）'
);
console.log('='.repeat(78));

/* ── ① 旧行为 / 默认字段逐位不变 ── */
{
  console.log('\n[1] 旧 config / 默认字段兼容');
  const cBase = trailCfg({ textureMode: 0 });
  delete cBase.textureUvScale;
  const aBase = makeAnim(cBase);

  // 同样几何但带显式默认值 + 非 1 材质 ST：旧路径仍应按旧口径忽略 ST
  const cExplicit = trailCfg({ textureMode: 0 });
  cExplicit.textureUvScale = [2, 1];
  cExplicit.textureUvOffset = [0.25, 0];
  const aExplicit = makeAnim(cExplicit);

  // 显式默认 P1 字段（不能影响旧输出）
  const cDefaults = trailCfg(
    {
      textureMode: 0,
      sizeAffectsWidth: false,
      inheritParticleColor: true,
      dieWithParticles: true,
      worldSpace: false,
    },
    { textureUvScale: [2, 1], textureUvOffset: [0.25, 0] }
  );
  const aDefaults = makeAnim(cDefaults);

  steps(aBase, 4);
  steps(aExplicit, 4);
  steps(aDefaults, 4);

  const g0 = geom(aBase);
  chk(
    '旧 config：5 个轨迹点（含出生点）、4 个有效段 / 24 顶点（头端与最新点重合跳过）',
    g0.n === 24 && aBase.getSnapshot().particles[0].trailPts === 5,
    `n=${g0.n} trailPts=${aBase.getSnapshot().particles[0].trailPts}`
  );
  chk(
    '旧 Stretch（mode 0）UV = k/m … (k+1)/m（m=5；首段 k=1→0.2→0.4，末段 0.8→1），且不施加材质 ST',
    near(g0.uv[0], 0.2) &&
      near(g0.uv[1], 0) &&
      near(g0.uv[4], 0.4) &&
      near(g0.uv[36], 0.8) &&
      near(g0.uv[40], 1),
    `uv0=${g0.uv[0]} uv4=${g0.uv[4]} uv36=${g0.uv[36]} uv40=${g0.uv[40]}`
  );
  chk(
    '旧几何：x ∈ [0,4]、y ∈ [-1,1]（width=2/2=1 世界半宽）',
    near(bounds(aBase).minX, 0) &&
      near(bounds(aBase).maxX, 4) &&
      near(bounds(aBase).minY, -1) &&
      near(bounds(aBase).maxY, 1),
    JSON.stringify(bounds(aBase))
  );
  chk(
    '显式默认 P1 字段与缺省字段逐位一致',
    JSON.stringify(geom(aBase)) === JSON.stringify(geom(aDefaults)) &&
      JSON.stringify(aBase.getSnapshot().particles) ===
        JSON.stringify(aDefaults.getSnapshot().particles)
  );
  chk(
    '旧 mode 0 对非 1 材质 ST 的几何/UV 也逐位不变',
    JSON.stringify(geom(aBase)) === JSON.stringify(geom(aExplicit))
  );
}

/* ── ② textureMode 枚举映射（1=Tile, 2=DistributePerSegment）── */
{
  console.log('\n[2] textureMode 枚举：1=Tile / 2=DistributePerSegment');
  // 材质 ST 放大 2 倍、偏移 0.25：验证每条路径恰好施加一次 `_Texture_ST`
  const cTile = trailCfg(
    { textureMode: 1 },
    { textureUvScale: [2, 1], textureUvOffset: [0.25, 0] }
  );
  const cDist = trailCfg(
    { textureMode: 2 },
    { textureUvScale: [2, 1], textureUvOffset: [0.25, 0] }
  );
  const aTile = makeAnim(cTile);
  const aDist = makeAnim(cDist);
  steps(aTile, 4);
  steps(aDist, 4);
  const gTile = geom(aTile);
  const gDist = geom(aDist);

  chk(
    'private trailTextureMode 保留原始枚举：mode 1 ⇒ 1（Tile）',
    (aTile as any).trailTextureMode === 1
  );
  chk(
    'private trailTextureMode 保留原始枚举：mode 2 ⇒ 2（DistributePerSegment）',
    (aDist as any).trailTextureMode === 2
  );
  const segU = (g: any, seg: number): [number, number] => {
    const i = seg * 6 * 2;
    return [g.uv[i], g.uv[i + 4]];
  };
  chk(
    'Tile（1）：u 按弧长累计，4 段 L=1 → 0.25→2.25 / 2.25→4.25 / … / 6.25→8.25',
    near(segU(gTile, 0)[0], 0.25) &&
      near(segU(gTile, 0)[1], 2.25) &&
      near(segU(gTile, 1)[0], 2.25) &&
      near(segU(gTile, 1)[1], 4.25) &&
      near(segU(gTile, 3)[0], 6.25) &&
      near(segU(gTile, 3)[1], 8.25),
    `${segU(gTile, 0)} ${segU(gTile, 1)} ${segU(gTile, 3)}`
  );
  chk(
    'DistributePerSegment（2）：整条一次铺开，u=(k/m)*ST+off（m=5，首有效段 k=1）→ 0.65→1.05 / 1.05→1.45 / … / 1.85→2.25',
    near(segU(gDist, 0)[0], 0.65) &&
      near(segU(gDist, 0)[1], 1.05) &&
      near(segU(gDist, 1)[0], 1.05) &&
      near(segU(gDist, 1)[1], 1.45) &&
      near(segU(gDist, 3)[0], 1.85) &&
      near(segU(gDist, 3)[1], 2.25),
    `${segU(gDist, 0)} ${segU(gDist, 1)} ${segU(gDist, 3)}`
  );
  chk(
    '两种新 UV 模式位置几何一致（仅 UV 不同）',
    JSON.stringify(gTile.pos) === JSON.stringify(gDist.pos) &&
      gTile.uv.join(',') !== gDist.uv.join(',')
  );
  chk(
    'UV v 跨带 0/1 与 aMaskUv 同口径未破坏',
    near(gTile.uv[1], 0) &&
      near(gTile.uv[3], 1) &&
      JSON.stringify(gTile.uv) === JSON.stringify(gTile.maskUv)
  );
  // Tile / DistributePerSegment 的 u 可超出 [0,1]：即使 config uv.wrap='clamp'
  // 也必须把纹理 S 轴设为 Repeat，否则 clamp 后整条丝带只采样边缘一列像素。
  const texTile = new THREE.Texture();
  new ParticleAnimator(trailCfg({ textureMode: 1 }), texTile);
  const texTileCustom = new THREE.Texture();
  new ParticleAnimator(
    trailCfg({ textureMode: 1 }, { uv: { wrap: 'repeat' } }),
    texTileCustom
  );
  const texDist = new THREE.Texture();
  new ParticleAnimator(trailCfg({ textureMode: 2 }), texDist);
  const texOld = new THREE.Texture();
  new ParticleAnimator(trailCfg({ textureMode: 0 }), texOld);
  chk(
    'Tile/DistributePerSegment 强制 wrapS=Repeat（uv.wrap=clamp 也平铺）；旧 Stretch 保持 clamp',
    texTile.wrapS === THREE.RepeatWrapping &&
      texTile.wrapT === THREE.ClampToEdgeWrapping &&
      texTileCustom.wrapS === THREE.RepeatWrapping &&
      texTileCustom.wrapT === THREE.RepeatWrapping &&
      texDist.wrapS === THREE.RepeatWrapping &&
      texOld.wrapS === THREE.ClampToEdgeWrapping &&
      texOld.wrapT === THREE.ClampToEdgeWrapping,
    `tile=(${texTile.wrapS},${texTile.wrapT}) dist=${texDist.wrapS} old=(${texOld.wrapS},${texOld.wrapT})`
  );
}

/* ── ③ sizeAffectsWidth ── */
{
  console.log('\n[3] sizeAffectsWidth（本地单位 × 一次变换缩放）');
  // width=2, startSize=4, localScale=2, unitScale=3
  // 期望：本地宽 = 2*4 = 8 → 世界全宽 = 8*2*3 = 48（半宽 24）
  const common = {
    localScale: 2,
    unitScale: 3,
    startSize: K(4),
    startSizeY: K(4),
  };
  const cOff = trailCfg({ sizeAffectsWidth: false }, common);
  const cOn = trailCfg({ sizeAffectsWidth: true }, common);
  const cOnSize = trailCfg(
    { sizeAffectsWidth: true },
    Object.assign({}, common, {
      sizeModule: { enabled: true, curve: K(2) },
    })
  );
  const aOff = makeAnim(cOff);
  const aOn = makeAnim(cOn);
  const aOnSize = makeAnim(cOnSize);
  steps(aOff, 4);
  steps(aOn, 4);
  steps(aOnSize, 4);
  const bOff = bounds(aOff);
  const bOn = bounds(aOn);
  const bOnSize = bounds(aOnSize);
  chk(
    'false：基础世界半宽 = 2×2×3/2 = 6（全宽 12）',
    near(bOff.maxY - bOff.minY, 12) &&
      near(aOff.getSnapshot().particles[0].trailHalfWidth, 6),
    `h=${(bOff.maxY - bOff.minY).toFixed(3)} snap=${
      aOff.getSnapshot().particles[0].trailHalfWidth
    }`
  );
  chk(
    'true：本地尺寸 4 作乘子 → 世界全宽 48（半宽 24），不是双倍缩放的 288',
    near(bOn.maxY - bOn.minY, 48) &&
      near(aOn.getSnapshot().particles[0].trailHalfWidth, 24),
    `h=${(bOn.maxY - bOn.minY).toFixed(3)} w=${(bOn.maxX - bOn.minX).toFixed(
      3
    )} snap=${aOn.getSnapshot().particles[0].trailHalfWidth}`
  );
  chk(
    'true + SizeOverLifetime×2：使用当前有效尺寸 8 → 世界全宽 96（半宽 48）',
    near(bOnSize.maxY - bOnSize.minY, 96) &&
      near(aOnSize.getSnapshot().particles[0].trailHalfWidth, 48),
    `h=${(bOnSize.maxY - bOnSize.minY).toFixed(3)} snap=${
      aOnSize.getSnapshot().particles[0].trailHalfWidth
    }`
  );
}

/* ── ④ inheritParticleColor=false ── */
{
  console.log('\n[4] inheritParticleColor=false');
  const cm = {
    enabled: true,
    alphaKeys: [
      [0, 0.5],
      [1, 0.5],
    ],
    alphaSource: 'constant',
  };
  const cInherit = trailCfg(
    {
      inheritParticleColor: true,
      colorOverTrailAlpha: [
        [0, 0.8],
        [1, 0.8],
      ],
      colorOverLifetimeAlpha: [
        [0, 0.5],
        [1, 0.5],
      ],
    },
    { startColor: [0.2, 0.4, 0.6, 0.8], colorModule: cm }
  );
  const cNoInherit = trailCfg(
    {
      inheritParticleColor: false,
      colorOverTrailAlpha: [
        [0, 0.8],
        [1, 0.8],
      ],
      colorOverLifetimeAlpha: [
        [0, 0.5],
        [1, 0.5],
      ],
    },
    { startColor: [0.2, 0.4, 0.6, 0.8], colorModule: cm }
  );
  const aIn = makeAnim(cInherit);
  const aNo = makeAnim(cNoInherit);
  steps(aIn, 4);
  steps(aNo, 4);
  const gIn = geom(aIn);
  const gNo = geom(aNo);
  chk(
    'inherit=true：基色沿用粒子 startColor(alpha=0.8)，顶点 alpha = 粒子 alpha 0.5 × trail 0.8×0.5=0.2',
    near(gIn.sc[0], 0.2) &&
      near(gIn.sc[1], 0.4) &&
      near(gIn.sc[2], 0.6) &&
      near(gIn.sc[3], 0.8) &&
      near(gIn.alpha[0], 0.2),
    `sc=${gIn.sc.slice(0, 4)} a=${gIn.alpha[0]}`
  );
  chk(
    'inherit=false：基色强制白(1,1,1,1)，顶点 alpha 只剩 trail 曲线 0.8×0.5=0.4',
    near(gNo.sc[0], 1) &&
      near(gNo.sc[1], 1) &&
      near(gNo.sc[2], 1) &&
      near(gNo.sc[3], 1) &&
      near(gNo.alpha[0], 0.4),
    `sc=${gNo.sc.slice(0, 4)} a=${gNo.alpha[0]}`
  );
  // 粒子 alpha = 0：true 被整条跳过；false 仍照常画
  const cmZero = {
    enabled: true,
    alphaKeys: [
      [0, 0],
      [1, 0],
    ],
    alphaSource: 'constant',
  };
  const aZeroIn = makeAnim(
    trailCfg({ inheritParticleColor: true }, { colorModule: cmZero })
  );
  const aZeroNo = makeAnim(
    trailCfg({ inheritParticleColor: false }, { colorModule: cmZero })
  );
  steps(aZeroIn, 4);
  steps(aZeroNo, 4);
  chk(
    '粒子 alpha=0：inherit=true 不画丝带；inherit=false 仍画 24 顶点且 alpha=1',
    geom(aZeroIn).n === 0 &&
      geom(aZeroNo).n === 24 &&
      near(geom(aZeroNo).alpha[0], 1) &&
      near(geom(aZeroNo).sc[0], 1),
    `in.n=${geom(aZeroIn).n} no.n=${geom(aZeroNo).n} a=${
      geom(aZeroNo).alpha[0]
    }`
  );
}

/* ── ⑤ dieWithParticles=false：detached 丝带 ── */
{
  console.log('\n[5] dieWithParticles=false（粒子死亡后丝带继续衰减）');
  const over = {
    startLifetime: K(0.3),
    startSize: K(4),
    startSpeed: K(0),
    velocity: { enabled: true, x: K(5), y: K(0), speedModifier: 1 },
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  };
  const cDie = trailCfg(
    {
      dieWithParticles: false,
      lifetime: 0.7,
      width: K(2),
      colorOverLifetimeAlpha: [
        [0, 1],
        [1, 0],
      ],
    },
    over
  );
  const cDefault = trailCfg(
    {
      dieWithParticles: true, // 默认值
      lifetime: 0.7,
      width: K(2),
      colorOverLifetimeAlpha: [
        [0, 1],
        [1, 0],
      ],
    },
    over
  );
  const aDie = makeAnim(cDie);
  const aDef = makeAnim(cDefault);
  steps(aDie, 3); // t=0.3：粒子在 §0 到寿移除，丝带转 detached
  steps(aDef, 3);

  const gDie = geom(aDie);
  const gDef = geom(aDef);
  chk(
    '默认 dieWithParticles=true：粒子一死丝带立即消失（0 顶点、无 detached）',
    aDef.getSnapshot().count === 0 &&
      (aDef as any).detachedTrails.length === 0 &&
      gDef.n === 0,
    `count=${aDef.getSnapshot().count} det=${
      (aDef as any).detachedTrails.length
    } n=${gDef.n}`
  );
  chk(
    'dieWithParticles=false：粒子已移除，但 detached 丝带仍渲染 2 段/12 顶点',
    aDie.getSnapshot().count === 0 &&
      (aDie as any).detachedTrails.length === 1 &&
      gDie.n === 12,
    `count=${aDie.getSnapshot().count} det=${
      (aDie as any).detachedTrails.length
    } n=${gDie.n}`
  );
  chk(
    'detached 保留移除前的轨迹点（x 覆盖 [0,1]，头端冻结在死亡位置 x=1）',
    near(bounds(aDie).minX, 0) &&
      near(bounds(aDie).maxX, 1) &&
      near(bounds(aDie).minY, -1) &&
      near(bounds(aDie).maxY, 1),
    JSON.stringify(bounds(aDie))
  );
  chk(
    'detached 初始头端 alpha = 1（hAge=0）',
    near(gDie.alpha[0], 1),
    `a0=${gDie.alpha[0]}`
  );

  steps(aDie, 1); // t=0.4
  const gDie4 = geom(aDie);
  const expA4 = 1 - (0.4 - 0.3) / 0.7;
  chk(
    't=0.4：detached 继续存在且头端按点龄淡出（alpha≈0.8571）',
    gDie4.n > 0 && near(gDie4.alpha[0], expA4, 1e-3),
    `n=${gDie4.n} a=${gDie4.alpha[0].toFixed(6)} exp=${expA4.toFixed(6)}`
  );

  steps(aDie, 3); // t=0.7
  const gDie7 = geom(aDie);
  const expA7 = 1 - (0.7 - 0.3) / 0.7;
  chk(
    't=0.7：仍未被淘汰完，头端 alpha≈0.4286（自然衰减）',
    gDie7.n >= 6 && near(gDie7.alpha[0], expA7, 1e-3),
    `n=${gDie7.n} a=${gDie7.alpha[0].toFixed(6)} exp=${expA7.toFixed(6)}`
  );

  steps(aDie, 5); // t=1.2 > 移除时刻 + 0.7
  const gDie12 = geom(aDie);
  chk(
    't=1.2：所有轨迹点按 lifetime 过期，detached 清空、0 顶点',
    (aDie as any).detachedTrails.length === 0 && gDie12.n === 0,
    `det=${(aDie as any).detachedTrails.length} n=${gDie12.n}`
  );

  // sizeAffectsWidth + SizeOverLifetime 归零：detached 必须保留冻结宽度 0，
  // 不能回退成基础 width(p.thw) 让丝带死后突然变宽。
  const cZero = trailCfg(
    {
      dieWithParticles: false,
      sizeAffectsWidth: true,
      lifetime: 0.7,
      width: K(2),
    },
    {
      startLifetime: K(0.3),
      startSize: K(4),
      sizeModule: { enabled: true, curve: K(0) },
      velocity: { enabled: true, x: K(5), y: K(0), speedModifier: 1 },
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    }
  );
  const aZero = makeAnim(cZero);
  steps(aZero, 3); // t=0.3 死亡 → detached
  const gZero = geom(aZero);
  const bZero = bounds(aZero);
  chk(
    'detached 冻结宽度 0（size 曲线归零后不回退 p.thw 全宽）',
    aZero.getSnapshot().count === 0 &&
      (aZero as any).detachedTrails.length === 1 &&
      gZero.n > 0 &&
      near(bZero.maxY - bZero.minY, 0, 1e-6),
    `det=${(aZero as any).detachedTrails.length} n=${gZero.n} h=${(
      bZero.maxY - bZero.minY
    ).toFixed(3)}`
  );

  // 粒子自身 alpha 恒 0（inherit=true）→ 活着时整条跳过；死后 detached 冻结的
  // baseA 也必须是 0（不能停用出生初值 1 而“死后突然出现”），且顶点仍参与几何。
  const cAlpha0 = trailCfg(
    {
      dieWithParticles: false,
      inheritParticleColor: true,
      lifetime: 0.7,
      colorOverLifetimeAlpha: [
        [0, 1],
        [1, 0],
      ],
    },
    {
      startLifetime: K(0.3),
      startSize: K(4),
      colorModule: {
        enabled: true,
        alphaKeys: [
          [0, 0],
          [1, 0],
        ],
        alphaSource: 'constant',
      },
      velocity: { enabled: true, x: K(5), y: K(0), speedModifier: 1 },
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    }
  );
  const aAlpha0 = makeAnim(cAlpha0);
  steps(aAlpha0, 3); // t=0.3 粒子死亡
  const gAlpha0 = geom(aAlpha0);
  chk(
    'alpha=0 粒子：活着不画；死后 detached 保留冻结 baseA=0（不凭空出现）',
    (aAlpha0 as any).detachedTrails.length === 1 &&
      gAlpha0.n > 0 &&
      gAlpha0.alpha.every((v: number) => near(v, 0, 1e-6)),
    `det=${(aAlpha0 as any).detachedTrails.length} n=${gAlpha0.n} a0=${
      gAlpha0.alpha[0]
    }`
  );
}

/* ── ⑥ worldSpace 静态场景等价 ── */
{
  console.log('\n[6] worldSpace（静态发射器等价，仅保留标志）');
  const cLocal = trailCfg({ worldSpace: false });
  const cWorld = trailCfg({ worldSpace: true });
  const aLocal = makeAnim(cLocal);
  const aWorld = makeAnim(cWorld);
  steps(aLocal, 4);
  steps(aWorld, 4);
  chk(
    'worldSpace 标志被保留（false/true）',
    (aLocal as any).trailWorldSpace === false &&
      (aWorld as any).trailWorldSpace === true
  );
  chk(
    '静态场景下 worldSpace true/false 几何、UV、快照逐位相同',
    JSON.stringify(geom(aLocal)) === JSON.stringify(geom(aWorld)) &&
      JSON.stringify(aLocal.getSnapshot()) ===
        JSON.stringify(aWorld.getSnapshot()),
    `n=${geom(aLocal).n}`
  );
}

console.log('\n──────────────────────────────────────────────────────────────');
console.log(`结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) {
  process.exitCode = 1;
}
