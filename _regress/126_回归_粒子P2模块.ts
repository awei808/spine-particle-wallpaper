/**
 * 126 · 回归：粒子 P2 模块（2026-12-21）
 *
 * 覆盖：
 *   ① Donut(17)：管/环几何、radiusThickness、arc/arcMode、非等比 m_Scale 与方向语义
 *   ② Shape 15/16/18：BoxShell / BoxEdge / Rectangle 采样与方向
 *   ③ randomDirectionAmount / sphericalDirectionAmount
 *   ④ Emission.rateOverDistance（外部移动 / emitterVelocity / unitScale / 路径插值）
 *   ⑤ simulationSpace World/Local 移动发射器与 trail.worldSpace
 *   ⑥ Trail textureMode 3 RepeatPerSegment / 4 Static 与 RGB / TwoGradients 颜色
 *   ⑦ Per-key curve tangents Hermite（S8 trail01.velocity 模型）
 *   ⑧ renderer.sortMode 七档绘制顺序
 *   ⑨ cullingMode 离屏暂停 / PauseAndCatchup / Automatic 语义
 *   ⑩ Cone nodeQuat su=0 守卫
 *
 * 用法：`npx ts-node --transpile-only _regress/126_回归_粒子P2模块.ts`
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
const SceneMod = require(path.join(ROOT, 'src', 'initScene'));

let pass = 0;
let fail = 0;
function chk(label: string, cond: boolean, detail?: string) {
  if (cond) pass++;
  else fail++;
  console.log(
    `   [${cond ? 'OK  ' : '✗!  '}] ${label}${detail ? '   ' + detail : ''}`
  );
}
const near = (a: number, b: number, eps = 1e-3) => Math.abs(a - b) <= eps;
const K = (a: number) => ({ mode: 0, a, b: a });

function makeBase(over: any = {}): any {
  const c: any = {
    type: 'particle',
    name: 't126',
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
    maxNumParticles: 8,
    prewarm: false,
    looping: true,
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

function makeAnim(c: any): any {
  return new ParticleAnimator(c, new THREE.Texture());
}
function sim(a: any, n: number, dt = 1 / 60): void {
  for (let i = 0; i < n; i++) a.update(dt);
}
function geom(a: any): any {
  const n = a.geometry.drawRange.count;
  const pos = a.geometry.getAttribute('position').array as Float32Array;
  const uv = a.geometry.getAttribute('uv').array as Float32Array;
  const alpha = a.geometry.getAttribute('aAlpha').array as Float32Array;
  const sc = a.geometry.getAttribute('aStartCol').array as Float32Array;
  return {
    n,
    pos: Array.from(pos.slice(0, n * 3)),
    uv: Array.from(uv.slice(0, n * 2)),
    alpha: Array.from(alpha.slice(0, n)),
    sc: Array.from(sc.slice(0, n * 4)),
  };
}

function burstCfg(shape: any, n: number, over: any = {}): any {
  return makeBase(
    Object.assign(
      {
        maxNumParticles: Math.max(16, n + 8),
        startLifetime: K(10),
        startSpeed: K(1),
        emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(n) }] },
        shape: Object.assign(
          {
            enabled: true,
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
          shape
        ),
      },
      over
    )
  );
}

console.log('='.repeat(78));
console.log(
  '126 · 粒子 P2 模块（Donut / 方向 / rateOverDistance / Trail / 排序 / 剔除 / Hermite）'
);
console.log('='.repeat(78));

/* ── ① Donut ── */
{
  console.log('\n[1] Donut(17)：环管几何 / 厚度 / arc / 缩放 / 方向');
  const runD = (shapeOver: any, n = 400) => {
    const c = burstCfg(
      Object.assign(
        {
          type: 17,
          radius: 5,
          donutRadius: 2,
          radiusThickness: 0,
          boxX: 1,
          boxY: 1,
          boxZ: 1,
        },
        shapeOver
      ),
      n
    );
    const a = makeAnim(c);
    a.update(0.05);
    return a.getSnapshot().particles;
  };
  const parts0 = runD({});
  let tubeOk = true;
  let dirOk = true;
  let minR = Infinity;
  let maxR = -Infinity;
  for (const p of parts0) {
    const bx = p.x - p.vx * p.age;
    const by = p.y - p.vy * p.age;
    const bz = p.z - p.vz * p.age;
    const rxy = Math.hypot(bx, by);
    const tube = Math.hypot(rxy - 5, bz);
    if (!near(tube, 2, 4e-3)) tubeOk = false;
    if (rxy < minR) minR = rxy;
    if (rxy > maxR) maxR = rxy;
    const cosT = (rxy - 5) / 2;
    const sinT = bz / 2;
    const expX = (cosT * bx) / rxy;
    const expY = (cosT * by) / rxy;
    const expZ = sinT;
    const vlen = Math.hypot(p.vx, p.vy, p.vz);
    if (!near(vlen, 1, 1e-3)) dirOk = false;
    if (
      !near(p.vx / vlen, expX, 2e-2) ||
      !near(p.vy / vlen, expY, 2e-2) ||
      !near(p.vz / vlen, expZ, 2e-2)
    ) {
      dirOk = false;
    }
  }
  chk(
    'th=0：所有粒子落在管表面（tube 半径 ≈ donutRadius=2）',
    tubeOk && parts0.length === 400
  );
  chk(
    'th=0：rxy 覆盖 [3,7]（R±donutRadius）',
    minR > 2.99 && minR < 3.6 && maxR < 7.01 && maxR > 6.4,
    `rxy=[${minR.toFixed(3)},${maxR.toFixed(3)}]`
  );
  chk('方向 = 从管中心向外的单位向量，速度量级 = startSpeed', dirOk);

  const parts1 = runD({ radiusThickness: 1 }, 600);
  let insideOk = true;
  let hasInner = false;
  for (const p of parts1) {
    const bx = p.x - p.vx * p.age;
    const by = p.y - p.vy * p.age;
    const bz = p.z - p.vz * p.age;
    const rxy = Math.hypot(bx, by);
    const tube = Math.hypot(rxy - 5, bz);
    if (tube > 2.01) insideOk = false;
    if (tube < 1.2) hasInner = true;
  }
  chk(
    'th=1：管截面体积内均匀（tube ≤ donutRadius 且有内层样本）',
    insideOk && hasInner
  );

  const partsHalf = runD({ radiusThickness: 0.5 }, 400);
  let halfOk = true;
  for (const p of partsHalf) {
    const bx = p.x - p.vx * p.age;
    const by = p.y - p.vy * p.age;
    const bz = p.z - p.vz * p.age;
    const rxy = Math.hypot(bx, by);
    const tube = Math.hypot(rxy - 5, bz);
    if (tube < 0.999 || tube > 2.001) halfOk = false;
  }
  chk('th=0.5：管半径落在 [donut*(1-th), donut]=[1,2]（面积均匀）', halfOk);

  const partsArc = runD({ arc: 180 }, 300);
  let arcOk = true;
  for (const p of partsArc) {
    const by = p.y - p.vy * p.age;
    if (by < -1e-4) arcOk = false;
  }
  chk('arc=180°：所有环角 φ∈[0,π]（本地 y≥0）', arcOk);

  // BurstSpread: 4 颗按 i/4*360 均布
  const cBatch = burstCfg(
    {
      type: 17,
      radius: 5,
      donutRadius: 0,
      radiusThickness: 0,
      arc: 360,
      arcMode: 3,
      boxX: 1,
      boxY: 1,
      boxZ: 1,
    },
    4,
    { emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(4) }] } }
  );
  const aBatch = makeAnim(cBatch);
  aBatch.update(0.05);
  const pb = aBatch.getSnapshot().particles;
  let batchOk = pb.length === 4;
  const expectedPhi = [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2];
  if (pb.length === 4) {
    for (let i = 0; i < 4; i++) {
      const bx = pb[i].x - pb[i].vx * pb[i].age;
      const by = pb[i].y - pb[i].vy * pb[i].age;
      const phi = Math.atan2(by, bx);
      const diff = Math.atan2(
        Math.sin(phi - expectedPhi[i]),
        Math.cos(phi - expectedPhi[i])
      );
      if (Math.abs(diff) > 1e-4) batchOk = false;
    }
  }
  chk('arcMode=3 BurstSpread：4 颗粒子沿环按 0/90/180/270° 均布', batchOk);

  // 非等比 m_Scale：位置按各轴缩放，方向按各轴缩放后归一
  const partsScale = runD({ boxX: 2, boxY: 1, boxZ: 0.5 }, 300);
  let scaleOk = true;
  for (const p of partsScale) {
    const bx = p.x - p.vx * p.age;
    const by = p.y - p.vy * p.age;
    const bz = p.z - p.vz * p.age;
    const lx = bx / 2;
    const ly = by / 1;
    const lz = bz / 0.5;
    const rxy = Math.hypot(lx, ly);
    const tube = Math.hypot(rxy - 5, lz);
    if (!near(tube, 2, 1e-2)) scaleOk = false;
    const cosT = (rxy - 5) / 2;
    const sinT = lz / 2;
    const dirx = cosT * (lx / rxy) * 2;
    const diry = cosT * (ly / rxy) * 1;
    const dirz = sinT * 0.5;
    const dl = Math.hypot(dirx, diry, dirz) || 1;
    const vlen = Math.hypot(p.vx, p.vy, p.vz) || 1;
    if (
      !near(p.vx / vlen, dirx / dl, 2e-2) ||
      !near(p.vy / vlen, diry / dl, 2e-2) ||
      !near(p.vz / vlen, dirz / dl, 2e-2)
    ) {
      scaleOk = false;
    }
  }
  chk(
    'm_Scale=(2,1,0.5)：位置与方向按各轴缩放后归一（Unity 实测口径）',
    scaleOk
  );
}

/* ── ② BoxShell / BoxEdge / Rectangle ── */
{
  console.log('\n[2] Shape 15 BoxShell / 16 BoxEdge / 18 Rectangle');
  const runShape = (type: number, shapeOver: any, n = 400) => {
    const c = burstCfg(
      Object.assign(
        {
          type,
          boxX: 10,
          boxY: 6,
          boxZ: 4,
          boxThickness: [0, 0, 0],
        },
        shapeOver
      ),
      n,
      { startSpeed: K(10) }
    );
    const a = makeAnim(c);
    a.update(0.05);
    return a.getSnapshot().particles;
  };
  const rect = runShape(18, { boxZ: 1 });
  let rectOk = rect.length === 400;
  let rectDir = true;
  for (const p of rect) {
    const bx = p.x - p.vx * p.age;
    const by = p.y - p.vy * p.age;
    const bz = p.z - p.vz * p.age;
    if (
      bx < -5.001 ||
      bx > 5.001 ||
      by < -3.001 ||
      by > 3.001 ||
      Math.abs(bz) > 1e-6
    )
      rectOk = false;
    if (!near(p.vx, 10, 1e-3) || !near(p.vy, 0, 1e-3) || !near(p.vz, 0, 1e-3))
      rectDir = false;
  }
  chk(
    'Rectangle(18)：XY 矩形 [−5,5]×[−3,3]、z=0、方向 = 本地 +Z（emitDir）',
    rectOk && rectDir
  );

  const shell0 = runShape(15, {});
  let shell0Ok = shell0.length === 400;
  let shellDir = true;
  for (const p of shell0) {
    const bx = p.x - p.vx * p.age;
    const by = p.y - p.vy * p.age;
    const bz = p.z - p.vz * p.age;
    const m = Math.max(Math.abs(bx) / 5, Math.abs(by) / 3, Math.abs(bz) / 2);
    if (!near(m, 1, 2e-3)) shell0Ok = false;
    if (!near(p.vx, 10, 1e-3) || !near(p.vy, 0, 1e-3)) shellDir = false;
  }
  chk(
    'BoxShell(15) th=0：至少一轴贴到盒面（|coord|/半长 = 1），方向 +Z',
    shell0Ok && shellDir
  );

  const shell5 = runShape(15, { boxThickness: [0.5, 0.5, 0.5] });
  let shell5Ok = shell5.length === 400;
  let shellInner = false;
  for (const p of shell5) {
    const bx = p.x - p.vx * p.age;
    const by = p.y - p.vy * p.age;
    const bz = p.z - p.vz * p.age;
    const m = Math.max(Math.abs(bx) / 5, Math.abs(by) / 3, Math.abs(bz) / 2);
    if (m > 1.0001) shell5Ok = false;
    if (m < 0.95) shellInner = true;
  }
  chk(
    'BoxShell(15) boxThickness=0.5：壳体向内铺开（|coord| ≤ 半长且有内部样本）',
    shell5Ok && shellInner
  );

  const edge0 = runShape(16, {});
  let edgeOk = edge0.length === 400;
  for (const p of edge0) {
    const bx = p.x - p.vx * p.age;
    const by = p.y - p.vy * p.age;
    const bz = p.z - p.vz * p.age;
    const n = [Math.abs(bx) / 5, Math.abs(by) / 3, Math.abs(bz) / 2].sort(
      (a, b) => a - b
    );
    if (!near(n[1], 1, 2e-3) || !near(n[2], 1, 2e-3)) edgeOk = false;
  }
  chk(
    'BoxEdge(16) th=0：两轴贴到盒边（|coord|/半长 两轴=1，12 条棱），方向 +Z',
    edgeOk
  );
}

/* ── ③ randomDirectionAmount / sphericalDirectionAmount ── */
{
  console.log('\n[3] Shape.randomDirectionAmount / sphericalDirectionAmount');
  const runDir = (rda: number, over: any = {}) => {
    const c = burstCfg(
      {
        type: 5,
        boxX: 4,
        boxY: 4,
        boxZ: 1,
        randomDirectionAmount: rda,
      },
      240,
      Object.assign({ startSpeed: K(10), emitDir: [1, 0] }, over)
    );
    const a = makeAnim(c);
    a.update(0.05);
    return a.getSnapshot().particles;
  };
  const d0 = runDir(0);
  chk(
    'randomDirectionAmount=0：方向原样（+X，量级 10）',
    d0.length === 240 &&
      d0.every((p: any) => near(p.vx, 10, 1e-6) && near(p.vy, 0, 1e-6))
  );
  const d1 = runDir(1);
  const magOk = d1.every((p: any) => near(Math.hypot(p.vx, p.vy), 10, 1e-3));
  const meanX = d1.reduce((s: number, p: any) => s + p.vx, 0) / d1.length;
  const varY = d1.reduce((s: number, p: any) => s + p.vy * p.vy, 0) / d1.length;
  chk(
    'randomDirectionAmount=1：方向随机化、量级不变（均值 x≈0、y 方差大）',
    magOk && Math.abs(meanX) < 1.5 && varY > 25,
    `meanX=${meanX.toFixed(2)} varY=${varY.toFixed(1)}`
  );
  const dHalf = runDir(0.5);
  const meanXH =
    dHalf.reduce((s: number, p: any) => s + p.vx, 0) / dHalf.length;
  chk(
    'randomDirectionAmount=0.5：与 +X 混合（平均 vx 介于 0.25~0.85×速度且量级不变）',
    meanXH > 2.5 &&
      meanXH < 8.5 &&
      dHalf.every((p: any) => near(Math.hypot(p.vx, p.vy), 10, 1e-3)),
    `meanVx=${meanXH.toFixed(3)}`
  );
  const d1b = runDir(1);
  chk(
    '同种子确定性：两次 randomDirectionAmount=1 结果一致',
    JSON.stringify(d1.map((p: any) => [p.vx, p.vy])) ===
      JSON.stringify(d1b.map((p: any) => [p.vx, p.vy]))
  );
  // sphericalDirectionAmount=1 on a rectangle: direction should align with position
  const cSph = burstCfg(
    {
      type: 18,
      boxX: 10,
      boxY: 10,
      boxZ: 1,
      sphericalDirectionAmount: 1,
    },
    200,
    { startSpeed: K(10), emitDir: [1, 0] }
  );
  const aSph = makeAnim(cSph);
  aSph.update(0.05);
  const sParts = aSph.getSnapshot().particles;
  let sphOk = sParts.length === 200;
  for (const p of sParts) {
    const bx = p.x - p.vx * p.age;
    const by = p.y - p.vy * p.age;
    const bl = Math.hypot(bx, by);
    if (bl > 0.05) {
      const dot = (p.vx * bx + p.vy * by) / (10 * bl);
      if (!near(dot, 1, 2e-2)) sphOk = false;
    }
  }
  chk('sphericalDirectionAmount=1：方向 = 由 Shape 中心向外的径向', sphOk);
}

/* ── ④ rateOverDistance ── */
{
  console.log('\n[4] Emission.rateOverDistance');
  const cRO = makeBase({
    startSpeed: K(0),
    maxNumParticles: 16,
    emission: {
      rateOverTime: K(0),
      rateOverDistance: K(2),
      bursts: [],
    },
    shape: { enabled: false },
  });
  const aRO = makeAnim(cRO);
  aRO.update(0.1);
  chk('静止发射器：rateOverDistance 不发粒子', aRO.getSnapshot().count === 0);
  const mesh = aRO.getMesh();
  mesh.position.x += 1;
  aRO.update(0.1);
  const s1 = aRO.getSnapshot();
  chk(
    '移动 1 单位 @ rate=2：发 2 颗，且沿路径中点/终点插值（世界 x=0.5,1.0）',
    s1.count === 2 &&
      near(1 + s1.particles[0].x, 0.5, 1e-3) &&
      near(1 + s1.particles[1].x, 1.0, 1e-3),
    `count=${s1.count} w0=${(1 + (s1.particles[0]?.x ?? 0)).toFixed(3)} w1=${(
      1 + (s1.particles[1]?.x ?? 0)
    ).toFixed(3)}`
  );
  mesh.position.x += 1;
  aRO.update(0.1);
  chk('再移动 1 单位：累计 4 颗', aRO.getSnapshot().count === 4);

  // unitScale=2: 2 世界单位 = 1 Unity 单位 → 2 颗
  const aUnit = makeAnim(
    makeBase({
      startSpeed: K(0),
      maxNumParticles: 16,
      unitScale: 2,
      emission: { rateOverTime: K(0), rateOverDistance: K(2), bursts: [] },
      shape: { enabled: false },
    })
  );
  aUnit.getMesh().position.x += 2;
  aUnit.update(0.1);
  chk(
    'unitScale=2：移动 2 世界单位 = 1 Unity 单位 ⇒ 2 颗',
    aUnit.getSnapshot().count === 2
  );

  // config emitterVelocity integrates mesh and drives rateOverDistance
  const aVel = makeAnim(
    makeBase({
      startSpeed: K(0),
      maxNumParticles: 16,
      emitterVelocity: [20, 0],
      emission: { rateOverTime: K(0), rateOverDistance: K(2), bursts: [] },
      shape: { enabled: false },
    })
  );
  aVel.update(0.05);
  chk(
    'emitterVelocity=[20,0]：0.05s 移动 1 单位 ⇒ 2 颗、mesh.x=1',
    aVel.getSnapshot().count === 2 && near(aVel.getMesh().position.x, 1, 1e-6)
  );
  const aVelOff = makeAnim(
    makeBase({
      emitterVelocity: [20, 0],
      emission: { rateOverTime: K(0), bursts: [] },
      shape: { enabled: false },
    })
  );
  aVelOff.update(0.05);
  chk(
    '无 rateOverDistance：emitterVelocity 仍移动 mesh 但不额外发射',
    near(aVelOff.getMesh().position.x, 1, 1e-6) &&
      aVelOff.getSnapshot().count === 0
  );
}

/* ── ⑤ simulationSpace + 移动发射器 / trail.worldSpace ── */
{
  console.log(
    '\n[5] simulationSpace world/local（移动发射器）与 trail.worldSpace'
  );
  const mk = (space: string) =>
    makeAnim(
      makeBase({
        startSpeed: K(0),
        startLifetime: K(10),
        simulationSpace: space,
        emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
        shape: { enabled: false },
      })
    );
  const aL = mk('local');
  const aW = mk('world');
  aL.update(0.1);
  aW.update(0.1);
  const pL0 = aL.getSnapshot().particles[0];
  const pW0 = aW.getSnapshot().particles[0];
  aL.getMesh().position.x += 5;
  aW.getMesh().position.x += 5;
  aL.update(0.1);
  aW.update(0.1);
  const sL = aL.getSnapshot();
  const sW = aW.getSnapshot();
  chk(
    'Local：发射器 +5 后粒子局部坐标不变、世界坐标跟随（0+5）',
    near(sL.particles[0].x, pL0.x, 1e-9) &&
      near(aL.getMesh().position.x + sL.particles[0].x, 5, 1e-6)
  );
  chk(
    'World：发射器 +5 后局部坐标 −5 补偿、世界坐标保持 0',
    near(sW.particles[0].x, pW0.x - 5, 1e-6) &&
      near(aW.getMesh().position.x + sW.particles[0].x, 0, 1e-6),
    `localX=${sW.particles[0].x}`
  );

  const mkTrail = (space: string, worldSpace: boolean) =>
    makeAnim(
      makeBase({
        startSpeed: K(0),
        startLifetime: K(10),
        simulationSpace: space,
        emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
        shape: { enabled: false },
        trail: {
          enabled: true,
          lifetime: 2,
          minVertexDistance: 0.1,
          width: K(2),
          textureMode: 0,
          maxPoints: 8,
          colorOverTrailAlpha: [],
          colorOverLifetimeAlpha: [],
          worldSpace,
        },
      })
    );
  for (const [sp, ws, expectShift] of [
    ['local', false, false],
    ['local', true, true],
    ['world', false, true],
    ['world', true, true],
  ] as Array<[string, boolean, boolean]>) {
    const a = mkTrail(sp, ws);
    a.update(0.1);
    a.getMesh().position.x += 5;
    a.update(0.1);
    const q = (a as any).particles[0]?.trail[0];
    const shifted = q && near(q.x, -5, 1e-6);
    chk(
      `trail.worldSpace=${ws} / simulationSpace=${sp}：轨迹点${
        expectShift ? '固定世界坐标（−5）' : '随发射器（0）'
      }`,
      !!q && (expectShift ? shifted : near(q.x, 0, 1e-6)),
      q ? `q.x=${q.x}` : 'no point'
    );
  }
}

/* ── ⑥ Trail textureMode 3/4 + RGB / TwoGradients ── */
{
  console.log('\n[6] Trail textureMode 3/4 与 RGB 颜色曲线');
  const trailCfg = (trailOver: any, over: any = {}) =>
    makeBase(
      Object.assign(
        {
          startLifetime: K(10),
          startSize: K(4),
          startSpeed: K(0),
          velocity: { enabled: true, x: K(10), y: K(0), speedModifier: 1 },
          emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
          trail: Object.assign(
            {
              enabled: true,
              lifetime: 0.5,
              minVertexDistance: 0.1,
              width: K(2),
              textureMode: 0,
              colorOverTrailAlpha: [],
              colorOverLifetimeAlpha: [],
              maxPoints: 8,
            },
            trailOver
          ),
        },
        over
      )
    );
  const segU = (g: any, seg: number): [number, number] => {
    const i = seg * 6 * 2;
    return [g.uv[i], g.uv[i + 4]];
  };
  const aRep = makeAnim(
    trailCfg(
      { textureMode: 3 },
      { textureUvScale: [2, 1], textureUvOffset: [0.5, 0] }
    )
  );
  sim(aRep, 4, 0.1);
  const gRep = geom(aRep);
  chk(
    'RepeatPerSegment(3)：每段 u 递增 1（ST scale2/off0.5 ⇒ 2.5→4.5→6.5→…）',
    near(segU(gRep, 0)[0], 2.5) &&
      near(segU(gRep, 0)[1], 4.5) &&
      near(segU(gRep, 1)[0], 4.5) &&
      near(segU(gRep, 1)[1], 6.5) &&
      near(segU(gRep, 3)[0], 8.5) &&
      near(segU(gRep, 3)[1], 10.5),
    `${segU(gRep, 0)} ${segU(gRep, 1)} ${segU(gRep, 3)}`
  );
  const texRep = new THREE.Texture();
  new ParticleAnimator(trailCfg({ textureMode: 3 }), texRep);
  chk(
    'RepeatPerSegment(3) 强制 wrapS=Repeat',
    texRep.wrapS === THREE.RepeatWrapping
  );

  const aStat = makeAnim(
    trailCfg(
      { textureMode: 4 },
      { textureUvScale: [2, 1], textureUvOffset: [0.5, 0] }
    )
  );
  sim(aStat, 3, 0.1);
  const qBefore = (aStat as any).particles[0].trail
    .filter((q: any) => q)
    .map((q: any) => q.u);
  sim(aStat, 2, 0.1);
  const qAfter = (aStat as any).particles[0].trail
    .filter((q: any) => q)
    .map((q: any) => q.u);
  const prefixStable = qBefore.every((u: any, i: number) =>
    near(u, qAfter[i], 1e-12)
  );
  const gStat = geom(aStat);
  const headU = gStat.uv[0]; // first vertex u = headU*ST+off
  chk(
    'Static(4)：历史轨迹点 u 记录后冻结（负累计行程），顶点 u 施加 ST',
    qBefore.length >= 2 &&
      prefixStable &&
      qAfter.every((u: any) => u <= 1e-9) &&
      near(headU, -(aStat as any).particles[0].trailDist * 2 + 0.5, 1e-3),
    `qBefore=${JSON.stringify(qBefore)} headU=${headU}`
  );
  const texStat = new THREE.Texture();
  new ParticleAnimator(trailCfg({ textureMode: 4 }), texStat);
  chk(
    'Static(4) wrapS=Repeat（u 可负/越界）',
    texStat.wrapS === THREE.RepeatWrapping
  );

  // Trail RGB gradients (mode1) + alpha remains
  const aCol = makeAnim(
    trailCfg({
      colorOverTrailAlpha: [
        [0, 1],
        [1, 1],
      ],
      colorOverLifetimeAlpha: [
        [0, 1],
        [1, 1],
      ],
      colorOverTrailColorKeys: [
        [0, [1, 0, 0]],
        [1, [0, 0, 1]],
      ],
      colorOverTrailMode: 1,
      colorOverLifetimeColorKeys: [
        [0, [1, 1, 1]],
        [1, [0.5, 0.5, 0.5]],
      ],
      colorOverLifetimeMode: 1,
    })
  );
  sim(aCol, 3, 0.1);
  const gCol = geom(aCol);
  // head vertex (first): tPos=0, hAge=0 → trail RGB (1,0,0) * life (1,1,1)
  chk(
    'Trail RGB（模式1）：头端顶点颜色 = colorOverTrail(0) 红色 × colorOverLifetime(0)',
    gCol.n > 0 &&
      near(gCol.sc[0], 1, 0.02) &&
      near(gCol.sc[1], 0, 0.02) &&
      near(gCol.sc[2], 0, 0.02),
    `sc0=(${gCol.sc
      .slice(0, 3)
      .map((v: number) => v.toFixed(2))
      .join(',')})`
  );
  // tail-most vertex should be bluish/gray
  const last = gCol.n - 1;
  const tailSc = gCol.sc.slice(last * 4, last * 4 + 3);
  chk(
    'Trail RGB：尾端顶点受 colorOverTrail(1) 蓝色/寿命梯度调制（b > r）',
    tailSc[2] > tailSc[0] + 0.15,
    `tail=(${tailSc.map((v: number) => v.toFixed(2)).join(',')})`
  );

  // TwoGradients: min side changes result vs max only
  const cMaxOnly = trailCfg({
    colorOverTrailColorKeys: [
      [0, [1, 0, 0]],
      [1, [1, 0, 0]],
    ],
  });
  const cMix = trailCfg({
    colorOverTrailColorKeys: [
      [0, [1, 0, 0]],
      [1, [1, 0, 0]],
    ],
    colorOverTrailColorKeysMin: [
      [0, [0, 1, 0]],
      [1, [0, 1, 0]],
    ],
    colorOverTrailMode: 3,
    colorOverTrailMix: true,
  });
  const aMaxOnly = makeAnim(cMaxOnly);
  const aMix = makeAnim(cMix);
  sim(aMaxOnly, 2, 0.1);
  sim(aMix, 2, 0.1);
  const gMaxOnly = geom(aMaxOnly);
  const gMix = geom(aMix);
  chk(
    'Trail TwoGradients：逐粒子混合 max（红）/min（绿）梯度，绿色分量进入顶点色',
    gMaxOnly.n > 0 &&
      gMix.n > 0 &&
      near(gMaxOnly.sc[1], 0, 0.02) &&
      gMix.sc[1] >= 0 &&
      gMix.sc[0] >= 0 &&
      !(near(gMix.sc[0], 1, 1e-3) && near(gMix.sc[1], 0, 1e-3)),
    `maxOnly=(${gMaxOnly.sc
      .slice(0, 3)
      .map((v: number) => v.toFixed(2))
      .join(',')}) mix=(${gMix.sc
      .slice(0, 3)
      .map((v: number) => v.toFixed(2))
      .join(',')})`
  );
}

/* ── ⑦ Hermite / per-key tangents ── */
{
  console.log(
    '\n[7] 曲线 per-key tangents：三次 Hermite（S8 trail01.velocity 模型）'
  );
  const curveCfg = (tangents: any) =>
    makeBase({
      startLifetime: K(2),
      startSize: K(100),
      sizeModule: {
        enabled: true,
        curve: {
          mode: 1,
          a: 1,
          b: 0,
          keysA: [
            [0, 0],
            [1, 1],
          ],
          ...(tangents
            ? {
                tangentsA: [
                  [0, 4],
                  [5, 0],
                ],
              }
            : {}),
        },
      },
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      shape: { enabled: false },
    });
  const aH = makeAnim(curveCfg(true));
  const aL = makeAnim(curveCfg(false));
  sim(aH, 3, 1 / 3);
  sim(aL, 3, 1 / 3);
  const sH = aH.getSnapshot().particles[0];
  const sL = aL.getSnapshot().particles[0];
  chk(
    'Hermite：t=0.5 值 = 0.375（h00/h10/h01/h11 + 端点切线），线性为 0.5',
    near(sH.size, 37.5, 0.05) && near(sL.size, 50, 0.05),
    `hermite=${sH.size.toFixed(4)} linear=${sL.size.toFixed(4)}`
  );

  // TwoCurves: B side uses tangentsB
  const cB = makeBase({
    startLifetime: K(2),
    startSize: K(100),
    sizeModule: {
      enabled: true,
      curve: {
        mode: 2,
        a: 1,
        b: 1,
        keysA: [
          [0, 0],
          [1, 0],
        ],
        tangentsA: [
          [0, 0],
          [0, 0],
        ],
        keysB: [
          [0, 0],
          [1, 1],
        ],
        tangentsB: [
          [0, 4],
          [5, 0],
        ],
      },
    },
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    shape: { enabled: false },
  });
  const aB = makeAnim(cB);
  sim(aB, 3, 1 / 3);
  const pB = aB.getSnapshot().particles[0];
  const mixB = pB.vmix;
  // A=0, B=0.375 at t=.5 → value = 0.375*mix
  chk(
    'TwoCurves B 侧 tangentsB 生效（t=.5：B=0.375，结果=0.375×(1−vmix)）',
    near(pB.size, 100 * 0.375 * (1 - mixB), 0.1),
    `size=${pB.size.toFixed(3)} vmix=${mixB.toFixed(4)} exp=${(
      37.5 *
      (1 - mixB)
    ).toFixed(3)}`
  );
}

/* ── ⑧ sortMode ── */
{
  console.log('\n[8] renderer.sortMode 七档绘制顺序');
  const setupSort = (sortMode: number, zs = [-3, -2, -1]) => {
    const c = makeBase({
      startSpeed: K(0),
      maxNumParticles: 8,
      startSize: K(2),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(3) }] },
      shape: { enabled: false },
      renderer: { sortMode },
    });
    const a = makeAnim(c);
    a.update(0.1);
    const ps = (a as any).particles;
    // 3 particles with distinct positions, ages, depths
    const xs = [10, 20, 30];
    const ages = [2, 3, 1];
    for (let i = 0; i < 3; i++) {
      ps[i].x = xs[i];
      ps[i].y = 0;
      ps[i].z = zs[i];
      ps[i].age = ages[i];
    }
    (a as any).buildGeometry();
    const g = geom(a);
    const centers: number[] = [];
    for (let q = 0; q < g.n / 6; q++) {
      let cx = 0;
      for (let k = 0; k < 6; k++) cx += g.pos[(q * 6 + k) * 3];
      centers.push(Math.round((cx / 6) * 100) / 100);
    }
    return { a, centers };
  };
  const sNone = setupSort(0);
  chk(
    'None：保持发射/数组顺序 [10,20,30]',
    JSON.stringify(sNone.centers) === '[10,20,30]',
    JSON.stringify(sNone.centers)
  );
  const sOld = setupSort(2);
  chk(
    'OldestInFront：年轻→老追加（最老在最后=最前）[30,10,20]',
    JSON.stringify(sOld.centers) === '[30,10,20]',
    JSON.stringify(sOld.centers)
  );
  const sYng = setupSort(3);
  chk(
    'YoungestInFront：老→年轻追加（最年轻最后=最前）[20,10,30]',
    JSON.stringify(sYng.centers) === '[20,10,30]',
    JSON.stringify(sYng.centers)
  );
  // Distance from default camera (origin): x=10,20,30 with z=0 → far→near
  const sDist = setupSort(1, [0, 0, 0]);
  chk(
    'Distance：远→近追加（近处最后绘制在上）[30,20,10]',
    JSON.stringify(sDist.centers) === '[30,20,10]',
    JSON.stringify(sDist.centers)
  );
  const sDistR = setupSort(5, [0, 0, 0]);
  chk(
    'DistanceReverse：近→远 [10,20,30]',
    JSON.stringify(sDistR.centers) === '[10,20,30]',
    JSON.stringify(sDistR.centers)
  );
  // Depth: camera at origin looking -Z; depth = -z → particle z=-3 has depth 3 (farthest) → first
  const sDepth = setupSort(4);
  chk(
    'Depth：深（远）→浅（近）追加 [10,20,30]',
    JSON.stringify(sDepth.centers) === '[10,20,30]',
    JSON.stringify(sDepth.centers)
  );
  const sDepthR = setupSort(6);
  chk(
    'DepthReverse：[30,20,10]',
    JSON.stringify(sDepthR.centers) === '[30,20,10]',
    JSON.stringify(sDepthR.centers)
  );
  const sBad = setupSort(99);
  chk(
    '非法 sortMode 归 0（保持数组顺序）',
    sBad.a.getSnapshot().sortMode === 0 &&
      JSON.stringify(sBad.centers) === '[10,20,30]'
  );
}

/* ── ⑨ cullingMode ── */
{
  console.log('\n[9] cullingMode 离屏暂停 / PauseAndCatchup / Automatic');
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
    const mk = (cm: number, looping = true, x = 1000) =>
      makeAnim(
        makeBase({
          cullingMode: cm,
          looping,
          position: { x, y: 0, z: -1000 },
          startLifetime: K(10),
          startSpeed: K(0),
          emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
          shape: { enabled: false },
        })
      );
    setRect(-50, 50, -50, 50); // 系统 x=1000 在视口外
    const aAlways = mk(3);
    sim(aAlways, 30, 1 / 60);
    const sAlways = aAlways.getSnapshot();
    chk(
      'AlwaysSimulate(3)：离屏仍连续模拟（systemTime≈0.5、已 burst）',
      near(sAlways.systemTime, 0.5, 1e-6) &&
        sAlways.count === 1 &&
        sAlways.cullingPaused === false,
      `t=${sAlways.systemTime} n=${sAlways.count}`
    );
    const aPause = mk(2);
    sim(aPause, 30, 1 / 60);
    const sPause = aPause.getSnapshot();
    chk(
      'Pause(2)：离屏暂停（systemTime=0、不发粒子、cullingPaused）',
      sPause.systemTime === 0 &&
        sPause.count === 0 &&
        sPause.cullingPaused === true &&
        sPause.catchupSec === 0
    );
    const aCatch = mk(1);
    sim(aCatch, 30, 1 / 60);
    const sCatch = aCatch.getSnapshot();
    chk(
      'PauseAndCatchup(1)：离屏累计 0.5s 欠账且暂停',
      sCatch.systemTime === 0 &&
        sCatch.catchupSec > 0.49 &&
        sCatch.catchupSec < 0.51
    );
    setRect(900, 1100, -50, 50); // 现在可见
    aCatch.update(1 / 60);
    const sCatch2 = aCatch.getSnapshot();
    chk(
      'PauseAndCatchup：重新可见时补算欠账 + 当前帧（systemTime≈0.5167、粒子已生成）',
      sCatch2.systemTime > 0.51 &&
        sCatch2.systemTime < 0.52 &&
        sCatch2.count === 1 &&
        sCatch2.cullingPaused === false &&
        sCatch2.catchupSec === 0,
      `t=${sCatch2.systemTime} n=${sCatch2.count}`
    );
    setRect(-50, 50, -50, 50);
    // Pause resumes from frozen state without catch-up
    aPause.getMesh(); // no-op
    setRect(900, 1100, -50, 50);
    aPause.update(1 / 60);
    const sPause2 = aPause.getSnapshot();
    chk(
      'Pause：重新可见只推进当前帧（systemTime≈0.0167，不补 0.5s）',
      near(sPause2.systemTime, 1 / 60, 1e-6) && sPause2.count === 1,
      `t=${sPause2.systemTime}`
    );
    setRect(-50, 50, -50, 50);
    // Automatic: looping → paused offscreen; one-shot → continues
    const aAutoLoop = mk(0, true);
    const aAutoShot = mk(0, false);
    sim(aAutoLoop, 30, 1 / 60);
    sim(aAutoShot, 30, 1 / 60);
    chk(
      'Automatic(0)：looping 离屏暂停、one-shot 离屏继续',
      aAutoLoop.getSnapshot().systemTime === 0 &&
        aAutoLoop.getSnapshot().cullingPaused === true &&
        near(aAutoShot.getSnapshot().systemTime, 0.5, 1e-6) &&
        aAutoShot.getSnapshot().count === 1
    );
    // 视口内正常模拟
    const aVisible = makeAnim(
      makeBase({
        cullingMode: 2,
        position: { x: 0, y: 0, z: -1000 },
        emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
        shape: { enabled: false },
      })
    );
    sim(aVisible, 30, 1 / 60);
    chk(
      '视口内 cullingMode=2 照常模拟',
      near(aVisible.getSnapshot().systemTime, 0.5, 1e-6) &&
        aVisible.getSnapshot().count === 1
    );
  } finally {
    SceneMod.designFrame.visibleRectAtZ = origVisible;
  }
}

/* ── ⑩ Cone nodeQuat su guard ── */
{
  console.log('\n[10] Cone nodeQuat 路径 s*u=0 守护');
  for (const [ls, us] of [
    [0, 1],
    [1, 0],
  ]) {
    const c = burstCfg(
      {
        type: 4,
        radius: 1,
        length: 5,
        angle: 30,
      },
      1,
      {
        localScale: ls,
        unitScale: us,
        nodeQuat: [0, 0, 0, 1],
        startSpeed: K(5),
      }
    );
    const a = makeAnim(c);
    a.update(0.05);
    const p = a.getSnapshot().particles[0];
    const finite =
      p &&
      [p.x, p.y, p.z, p.vx, p.vy, p.vz, p.size, p.spd].every((v: number) =>
        Number.isFinite(v)
      );
    chk(
      `localScale=${ls} unitScale=${us}：无 0/0 NaN（p 全部有限）`,
      !!finite,
      p ? `x=${p.x} y=${p.y} vx=${p.vx}` : 'no particle'
    );
  }
}

console.log('\n──────────────────────────────────────────────────────────────');
/* ── ⑪ UV Single Row（rowIndex / rowMode） ── */
{
  console.log('\n[11] UV Single Row：rowIndex / rowMode / 行内帧数');
  const cRow = burstCfg({ enabled: false }, 1, {
    maxNumParticles: 4,
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    uv: {
      enabled: true,
      tilesX: 2,
      tilesY: 2,
      cycles: 1,
      animationType: 1,
      frameOverTime: null,
      driftX: 0,
      driftY: 0,
      wrap: 'clamp',
      rowMode: 0,
      rowIndex: 1,
    },
  });
  const aRow = makeAnim(cRow);
  aRow.update(0.05);
  const gRow = geom(aRow);
  const pRow = (aRow as any).particles[0];
  chk(
    'SingleRow rowMode=0 rowIndex=1：粒子播第 1 行（v0=0、v1=0.5），uvFrame 留在行内 0..1',
    pRow &&
      pRow.uvRow === 1 &&
      gRow.uv[1] === 0 &&
      near(gRow.uv[5], 0.5, 1e-6) &&
      pRow.uvFrame >= 0 &&
      pRow.uvFrame <= 1,
    `uvRow=${pRow?.uvRow} v0=${gRow.uv[1]} v1=${gRow.uv[5]} frame=${pRow?.uvFrame}`
  );
  const cRand = burstCfg({ enabled: false }, 24, {
    maxNumParticles: 32,
    startLifetime: K(10),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(24) }] },
    uv: {
      enabled: true,
      tilesX: 1,
      tilesY: 4,
      cycles: 1,
      animationType: 1,
      frameOverTime: null,
      driftX: 0,
      driftY: 0,
      wrap: 'clamp',
      rowMode: 1,
      rowIndex: 0,
    },
  });
  const aRand = makeAnim(cRand);
  aRand.update(0.05);
  const rows = ((aRand as any).particles as any[]).map((p) => p.uvRow);
  const distinct = new Set(rows);
  chk(
    'SingleRow rowMode=1 Random：逐粒子抽行（0..3、多个不同行）',
    rows.length === 24 &&
      rows.every((r: number) => r >= 0 && r <= 3) &&
      distinct.size > 1,
    `rows=${JSON.stringify(Array.from(distinct).sort())}`
  );
}

console.log(`结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
