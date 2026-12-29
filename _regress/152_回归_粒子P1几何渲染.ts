/**
 * 152 · 回归：粒子 P1 几何/渲染批次（TODO §1.10，2026-12-29）
 *
 * 覆盖：
 *   ① UV `cycles < 1` 保留小数周期（Benten_S3 `shui (3)`）；整数/缺省不变
 *   ② Shape Sphere/Hemisphere/SphereShell/Volume 真 3D 采样（体积/壳/半球、
 *      m_Scale 各轴、shape rotX/rotY、nodeQuat 投影、径向方向）；Circle 仍为平面
 *   ③ Box `m_Scale.z` 体积（boxZ）+ BoxShell/BoxEdge 深度；无 boxZ 旧 config 逐位 2D
 *   ④ ForceModule.z 解码字段在运行时的 World / Local(nodeQuat) 加速度语义
 *   ⑤ startRotation3D：View/Velocity 完整 3D 矩阵（Unity 2022.3 P1Probe BakeMesh 实测）；
 *      Aurora_S5 混合轴不压扁（投影面积 ≈ 97.9% 名义）；Velocity 保留 Z roll；
 *      旧纯 Z / 2D 路径不变；startRotation3D 纯 Z Velocity 走完整 3D（edge-on）；
 *      Mesh View + nodeQuat 按 P1Probe（位置由模拟四元数旋转，View 网格朝向不叠 Q）
 *   ⑥ arcMode 0/1/2/3：Loop/PingPong 按 Unity P1Probe 公式，BurstSpread 保持；
 *      arcSpread != 0 构造期 warn（运行时按连续 0，已知限制）
 *   ⑦ 无 Shape 分支写入 p.localRot（24 颗粒子）：本地速度按 nodeRotZ 转世界
 *   ⑧ Renderer min/maxParticleSize / allowRoll 运行时消费；renderMode=4 无 mesh 警告并
 *      quad 兜底（保留渲染不崩）
 *   ⑨ sortingFudge 运行时 zShift = -(fudge*s fudgeToZ) 方向/单位；旧 config 与动作粒子
 *      （无 fudgeToZ）不二次施加
 *   ⑩ 动作 prefab looping 真值：动作播放期间按 prefab looping 循环；动作结束/
 *      取消/重置由宿主（touch.ts onActionEnd / idleSequence onItemEnd → index.ts
 *      stopActionEffects）调用 ParticleAnimator.stopEmitting() 停止继续发射，
 *      已有粒子按寿命淡出。历史 7 条 warning（本机可唯一还原 6 个对象）：
 *        QingDai_S2 touch2 baozhu/shan、bao、yan、sui（4；父/子发射器）
 *        Clotho_S2 touch1 fenwei（1）
 *        Ennis_S3 chat trail0/SubEmitter0（1；子发射器模板）
 *      修复后统一按 prefab 真值保留 looping（不再强 one-shot，也不再写该 warning）
 *   ⑪ 动作 rateOverDistance 静止发射器零发射（QingDai_S2 touch2 shan/bao/sui）：
 *      子实例跟随父粒子位移并喂给 emitterMotion，沿父轨迹发射；父死后停止发射
 *   ⑫ Trail width TwoCurves(mode=2) 单次 mix 沿整条丝带；detached 保留 widthMix；
 *      maxPoints/maxDetached 容量钳制
 *   ⑬ SubEmitter：inherit size 用父本地粒子尺寸（Unity 2022.3 InheritProbe
 *      实测与父/子 Transform 缩放无关；Ennis_S3 真实参数按公式校验）、
 *      color/rotation/lifetime 快照、池复用；已知近似见文件内注释
 *   ⑭ Mesh 3D 顶点 positionsZ/normals/tangents：View rot(80,90,90) 与 Unity P1Probe
 *      逐顶点一致；旧 2D mesh 不变；真实 Ennis_S4 fixture（真实网格 positionsZ +
 *      真实两半参数/randomSeed=0/名称差异）验证对齐与不飞散；sizeZ RNG 流不变
 *   ⑮ 低使用/0 使用模块：work/audit/_scan_spine_particles2.py 扫描 110 皮肤/1295
 *      系统（bg_ent 801 + action 494），counts 未出现 mod_CollisionModule /
 *      mod_TriggerModule / mod_LightsModule / mod_ExternalForcesModule /
 *      mod_InheritVelocityModule / mod_LifetimeByEmitterSpeedModule ⇒ 启用数 0，
 *      不实现、保留限制
 *   ⑯ mesh3D startSizeZ RNG 流：常量/两常数相等不消耗；随机抽签延后到 vmix/既有
 *      出生随机之后（Ennis_S4/Lilyiro_S5 随机流不变）
 *
 * 用法（仓库根目录）：
 *   npx ts-node --transpile-only _regress/152_回归_粒子P1几何渲染.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { installDom } from './100_dom_stub';
installDom();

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
const { createTouchController } = require(path.join(ROOT, 'src', 'touch'));

let pass = 0;
let fail = 0;
function chk(label: string, cond: boolean, detail = ''): void {
  if (cond) pass++;
  else fail++;
  console.log(
    `   [${cond ? 'OK  ' : '✗!  '}] ${label}${detail ? '   ' + detail : ''}`
  );
}
const near = (a: number, b: number, eps = 1e-4): boolean =>
  Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
const K = (a: number): any => ({ mode: 0, a, b: a });
const TC = (a: number, b: number): any => ({
  mode: 3,
  a,
  b,
  keysA: [],
  keysB: [],
});
const RAD = Math.PI / 180;

function makeBase(name: string, over: any = {}): any {
  const c: any = {
    type: 'particle',
    name,
    textureFileName: name + '.png',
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
    maxNumParticles: 16,
    prewarm: false,
    looping: false,
    autoplay: true,
    startLifetime: K(10),
    startSpeed: K(0),
    startSize: K(1),
    startSizeY: K(1),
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
  return Object.assign(c, over);
}
const anim = (c: any): any => new ParticleAnimator(c, new THREE.Texture());
function run(c: any, seconds: number, dt = 1 / 60): any {
  const a = anim(c);
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) a.update(dt);
  return a;
}
function geom(a: any): {
  n: number;
  pos: number[];
  uv: number[];
  sc: number[];
} {
  const n = a.geometry.drawRange.count;
  const pos = a.geometry.getAttribute('position').array as Float32Array;
  const uv = a.geometry.getAttribute('uv').array as Float32Array;
  const sc = a.geometry.getAttribute('aStartCol').array as Float32Array;
  return {
    n,
    pos: Array.from(pos.slice(0, n * 3)),
    uv: Array.from(uv.slice(0, n * 2)),
    sc: Array.from(sc.slice(0, n * 4)),
  };
}
function bounds(g: { n: number; pos: number[] }): any {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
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
function sampleShape(shape: any, count = 1200, extra: any = {}): any[] {
  const a = anim(
    makeBase('shape3d', Object.assign(
      {
        maxNumParticles: count,
        emission: {
          rateOverTime: K(0),
          bursts: [{ time: 0, count: K(count) }],
        },
        shape: Object.assign(
          {
            enabled: true,
            radius: 10,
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
      extra
    ))
  );
  a.update(0.05);
  return a.getSnapshot().particles;
}

/* ── ① UV cycles < 1 ─────────────────────────────────────────────────── */
console.log('\n[1] UV cycles 小数周期');
{
  const mk = (uvOver: any): any =>
    anim(
      makeBase('uv-cycles', {
        startLifetime: K(10),
        uv: Object.assign(
          {
            enabled: true,
            tilesX: 1,
            tilesY: 4,
            cycles: 1,
            animationType: 0,
            frameOverTime: K(0.9999),
            driftX: 0,
            driftY: 0,
            wrap: 'clamp',
          },
          uvOver
        ),
        emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      })
    );
  const half = mk({ cycles: 0.5 });
  const two = mk({ cycles: 2 });
  const missing = mk({});
  delete missing.cfg.uv.cycles;
  half.update(0.05);
  two.update(0.05);
  missing.update(0.05);
  const f = (a: any): number => a.getSnapshot().particles[0].uvFrame;
  chk(
    'UV cycles=0.5 ⇒ frame 1（旧实现钳到 1 会得到 frame 3）',
    f(half) === 1,
    `frame=${f(half)}`
  );
  chk(
    'UV cycles=2 仍为 frame 3；缺 cycles 按 1 ⇒ frame 3（旧 config 兼容）',
    f(two) === 3 && f(missing) === 3,
    `${f(two)}/${f(missing)}`
  );
}

/* ── ② Sphere / Hemisphere 真 3D ─────────────────────────────────────── */
console.log('\n[2] Shape Sphere/Hemisphere 真 3D 采样');
{
  const vol = sampleShape({ type: 0 });
  const r3 = vol.map((p: any) => Math.hypot(p.x, p.y, p.z));
  const inner = r3.filter((r: number) => r < 5).length / r3.length;
  chk(
    'Sphere(0) 覆盖 z 正负两侧且体积均匀（r<5 ≈ 12.5%）',
    Math.max(...r3) <= 10.001 &&
      Math.min(...vol.map((p: any) => p.z)) < -7 &&
      Math.max(...vol.map((p: any) => p.z)) > 7 &&
      inner > 0.09 &&
      inner < 0.16,
    `rMax=${Math.max(...r3).toFixed(2)} inner=${(inner * 100).toFixed(1)}%`
  );
  const shell = sampleShape({ type: 0, radiusThickness: 0 });
  const rs = shell.map((p: any) => Math.hypot(p.x, p.y, p.z));
  chk(
    'Sphere 壳层 thickness=0：全部落在半径 R 表面',
    Math.min(...rs) > 9.999 && Math.max(...rs) < 10.001
  );
  const hemi = sampleShape({ type: 2 });
  chk(
    'Hemisphere(2) 仅本地 z≥0 半空间且覆盖全域半径',
    Math.min(...hemi.map((p: any) => p.z)) >= -1e-9 &&
      Math.max(...hemi.map((p: any) => p.z)) > 7
  );
  const circle = sampleShape({ type: 10 });
  const cInner =
    circle.filter((p: any) => Math.hypot(p.x, p.y) < 5).length / circle.length;
  chk(
    'Circle(10) 保持平面 XY 圆盘（z=0，面积均匀 r<5 ≈ 25%）',
    circle.every((p: any) => p.z === 0) && cInner > 0.2 && cInner < 0.3,
    `inner=${(cInner * 100).toFixed(1)}%`
  );
  const scaled = sampleShape({
    type: 0,
    radiusThickness: 0,
    boxX: 2,
    boxY: 1,
    boxZ: 3,
  });
  chk(
    'Sphere m_Scale=(2,1,3) 各轴缩放（半轴 20/10/30）',
    Math.max(...scaled.map((p: any) => Math.abs(p.x))) > 18 &&
      Math.max(...scaled.map((p: any) => Math.abs(p.x))) <= 20.001 &&
      Math.max(...scaled.map((p: any) => Math.abs(p.z))) > 27 &&
      Math.max(...scaled.map((p: any) => Math.abs(p.z))) <= 30.001
  );
  const rx90 = sampleShape({ type: 2, radiusThickness: 0, rotX: 90 });
  const ry90 = sampleShape({ type: 2, radiusThickness: 0, rotY: 90 });
  chk(
    'shape rotX=90 把本地 +z 半球转到 -y；rotY=90 转到 +x',
    Math.max(...rx90.map((p: any) => p.y)) <= 1e-6 &&
      Math.min(...rx90.map((p: any) => p.y)) < -7 &&
      Math.min(...ry90.map((p: any) => p.x)) >= -1e-6 &&
      Math.max(...ry90.map((p: any) => p.x)) > 7
  );
  // nodeQuat：+90°X 把本地 +z 映射到 -y；径向速度必须与位置同向
  const s45 = Math.sin(Math.PI / 4);
  const nq = sampleShape(
    { type: 2, radiusThickness: 0 },
    400,
    { nodeQuat: [s45, 0, 0, s45], startSpeed: K(10) }
  );
  const radialOk = nq.every((p: any) => {
    const rmag = Math.hypot(p.x, p.y, p.z);
    const vmag = Math.hypot(p.vx, p.vy, p.vz);
    if (rmag < 1e-6 || vmag < 1e-6) return false;
    const dot = (p.x * p.vx + p.y * p.vy + p.z * p.vz) / (rmag * vmag);
    return dot > 0.999;
  });
  chk(
    'nodeQuat(+90°X) Hemisphere：位置落世界 y≤0 半空间（z 覆盖 ±），速度方向径向同向',
    nq.every((p: any) => p.y <= 1e-6) &&
      Math.min(...nq.map((p: any) => p.z)) < -7 &&
      Math.max(...nq.map((p: any) => p.z)) > 7 &&
      radialOk
  );
}

/* ── ③ Box 3D 体积 + BoxShell/BoxEdge ─────────────────────────────────── */
console.log('\n[3] Box boxZ 3D 体积 / BoxShell / BoxEdge');
{
  const sampleBox = (type: number, extra: any): any[] => {
    const a = anim(
      makeBase('box', {
        maxNumParticles: 2000,
        emission: {
          rateOverTime: K(0),
          bursts: [{ time: 0, count: K(2000) }],
        },
        shape: Object.assign(
          {
            enabled: true,
            type,
            boxX: 10,
            boxY: 2,
            radiusThickness: 1,
            arc: 360,
            arcMode: 0,
            offsetX: 0,
            offsetY: 0,
            rotZ: 0,
          },
          extra
        ),
      })
    );
    a.update(0.05);
    return a.getSnapshot().particles;
  };
  const box = sampleBox(5, { boxZ: 4 });
  const zs = box.map((p: any) => p.z);
  chk(
    'Box(5) boxZ=4 采 3D 体积 z∈[-2,2]',
    Math.min(...zs) < -1.9 && Math.max(...zs) > 1.9 && Math.max(...zs) <= 2.001,
    `z=${Math.min(...zs).toFixed(3)}..${Math.max(...zs).toFixed(3)}`
  );
  const old = sampleBox(5, {});
  chk(
    '无 boxZ 的旧 Box config 保持平面 XY（z≡0，RNG 序列不变）',
    old.every((p: any) => p.z === 0)
  );
  const shell = sampleBox(15, { boxZ: 6 });
  const edge = sampleBox(16, { boxZ: 6 });
  chk(
    'BoxShell(15)/BoxEdge(16) 消费 boxZ=6，均覆盖深度 ±3',
    Math.max(...shell.map((p: any) => Math.abs(p.z))) > 2.5 &&
      Math.max(...edge.map((p: any) => Math.abs(p.z))) > 2.5
  );
}

/* ── ④ ForceModule.z ──────────────────────────────────────────────────── */
console.log('\n[4] ForceModule.z 运行时');
{
  const mk = (force: any, extra: any = {}) =>
    run(
      makeBase('force-z', Object.assign({
        startLifetime: K(10),
        force,
        emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      }, extra)),
      0.1,
      0.1
    );
  const wz = mk({ enabled: true, x: K(0), y: K(0), z: K(10), space: 1 });
  const wp = wz.getSnapshot().particles[0];
  chk(
    'World space Force.z=10：单步 dt=0.1 ⇒ vz≈1、z≈0.1（半隐式欧拉）',
    near(wp.vz, 1, 1e-6) && near(wp.z, 0.1, 2e-3),
    `vz=${wp.vz} z=${wp.z}`
  );
  const s45 = Math.sin(Math.PI / 4);
  const lz = mk(
    { enabled: true, x: K(0), y: K(0), z: K(10), space: 0 },
    { nodeQuat: [s45, 0, 0, s45] }
  );
  const lp = lz.getSnapshot().particles[0];
  chk(
    'Local space + nodeQuat(+90°X)：本地 force z 转到世界 -y（vy≈-1）',
    near(lp.vy, -1, 1e-6) && near(lp.vz, 0, 1e-6),
    `vy=${lp.vy} vz=${lp.vz}`
  );
  const oz = mk({ enabled: true, x: K(0), y: K(0), space: 1 });
  chk(
    '旧 config 无 force.z 时 vz/z 保持 0',
    oz.getSnapshot().particles[0].vz === 0 &&
      oz.getSnapshot().particles[0].z === 0
  );
}

/* ── ⑤ startRotation3D（Unity P1Probe 实测矩阵） ───────────────────────── */
console.log('\n[5] startRotation3D / Velocity / Aurora 蝴蝶面积');
{
  const quadCfg = (over: any = {}): any =>
    makeBase('rot3d', Object.assign(
      {
        maxNumParticles: 1,
        startLifetime: K(10),
        startSize: K(2),
        startRotation3D: true,
        startRotationX: K(0),
        startRotationY: K(0),
        startRotationZ: K(0),
        velocity: { enabled: true, x: K(10), y: K(0), speedModifier: 1 },
        emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
        renderer: { renderMode: 0, alignment: 0, pivot: [0, 0, 0] },
      },
      over
    ));
  const corners = (over: any): { p: any; cs: number[][] } => {
    const a = anim(quadCfg(over));
    a.update(0.2);
    const p = a.getSnapshot().particles[0];
    const g = geom(a);
    return {
      p,
      // runtime unique corners 0,1,2,5 have uv (0,0),(1,0),(1,1),(0,1);
      // return probe order v0..v3 = uv (0,1),(1,1),(1,0),(0,0)
      cs: [5, 2, 1, 0].map((k) => [g.pos[k * 3], g.pos[k * 3 + 1]]),
    };
  };
  const closeAll = (act: number[][], exp: number[][], eps = 2e-3): boolean =>
    act.every(
      (v, i) => near(v[0], exp[i][0], eps) && near(v[1], exp[i][1], eps)
    );

  // P1Probe: Billboard View rot(80,90,90), vel=(1,0) -> p=(2,0)
  const view80 = corners({
    startRotationX: K(80 * RAD),
    startRotationY: K(90 * RAD),
    startRotationZ: K(90 * RAD),
  });
  chk(
    'View rot(80,90,90) 顶点逐点匹配 Unity P1Probe',
    closeAll(view80.cs, [
      [2.98481, 0.173648],
      [1.01519, -0.173648],
      [1.01519, -0.173648],
      [2.98481, 0.173648],
    ]),
    view80.cs.map((v) => `(${v[0].toFixed(3)},${v[1].toFixed(3)})`).join(' ')
  );
  // P1Probe: Billboard View rot(-78.25,22,-55.6)（Aurora_S5 蝴蝶）
  const aurView = corners({
    startRotationX: K(-78.25 * RAD),
    startRotationY: K(22 * RAD),
    startRotationZ: K(-55.6 * RAD),
  });
  chk(
    'View rot(-78.25,22,-55.6) 顶点匹配 Unity P1Probe（混合轴）',
    closeAll(aurView.cs, [
      [0.80655, -0.0529767],
      [1.24898, 0.283079],
      [3.19345, 0.0529767],
      [2.75103, -0.283079],
    ]),
    aurView.cs.map((v) => `(${v[0].toFixed(3)},${v[1].toFixed(3)})`).join(' ')
  );
  // P1Probe: Billboard Velocity rot(-78.25,22,-55.6), vel=(0,1) -> p=(0,2)
  const aurVel = corners({
    startRotationX: K(-78.25 * RAD),
    startRotationY: K(22 * RAD),
    startRotationZ: K(-55.6 * RAD),
    velocity: { enabled: true, x: K(0), y: K(10), speedModifier: 1 },
    renderer: { renderMode: 0, alignment: 4, pivot: [0, 0, 0] },
  });
  const expVel = [
    [1.19345, 1.24312],
    [0.751025, 3.1644],
    [-1.19345, 2.75688],
    [-0.751025, 0.8356],
  ];
  const areaAlso = (cs: number[][]): number => {
    let a = 0;
    for (let i = 0; i < cs.length; i++) {
      const j = (i + 1) % cs.length;
      a += cs[i][0] * cs[j][1] - cs[j][0] * cs[i][1];
    }
    return Math.abs(a) / 2;
  };
  const area = areaAlso(aurVel.cs);
  const nominal = 2 * 2;
  chk(
    'Aurora_S5 Velocity 混合轴：顶点匹配 P1Probe 且投影面积 ≈97.9% 名义（不再压扁）',
    closeAll(aurVel.cs, expVel) &&
      area / nominal > 0.95 &&
      area / nominal < 0.995,
    `area=${area.toFixed(3)}/${nominal} (${(100 * area / nominal).toFixed(1)}%)`
  );
  // P1Probe: Billboard Velocity rot(80,90,90), vel=(0,1)
  const vel80 = corners({
    startRotationX: K(80 * RAD),
    startRotationY: K(90 * RAD),
    startRotationZ: K(90 * RAD),
    velocity: { enabled: true, x: K(0), y: K(10), speedModifier: 1 },
    renderer: { renderMode: 0, alignment: 4, pivot: [0, 0, 0] },
  });
  chk(
    'Velocity rot(80,90,90) 顶点匹配 P1Probe（Q_cyc 速度基）',
    closeAll(vel80.cs, [
      [-0.984808, 3],
      [0.984808, 3],
      [0.984808, 1],
      [-0.984808, 1],
    ]),
    vel80.cs.map((v) => `(${v[0].toFixed(3)},${v[1].toFixed(3)})`).join(' ')
  );
  // 旧纯 Z 旋转不变（View / Velocity 旧 2D 路径；Velocity 保留 Z roll）
  const legacy30 = corners({
    startRotation3D: false,
    startRotation: K(30 * RAD),
    startRotationX: K(0),
    startRotationY: K(0),
    startRotationZ: K(0),
  });
  chk(
    '旧 startRotation=+30° View 与 P1Probe rot(0,0,30) 一致（纯 Z 路径未变）',
    closeAll(legacy30.cs, [
      [1.63398, 1.36603],
      [3.36603, 0.366025],
      [2.36603, -1.36603],
      [0.633975, -0.366025],
    ]),
    legacy30.cs.map((v) => `(${v[0].toFixed(3)},${v[1].toFixed(3)})`).join(' ')
  );
  const zOnly3d = corners({
    startRotation3D: true,
    startRotation: K(0),
    startRotationX: K(0),
    startRotationY: K(0),
    startRotationZ: K(30 * RAD),
  });
  chk(
    'startRotation3D 仅 Z=+30°（X/Y=0）与旧 startRotation=+30° View 逐点一致',
    closeAll(zOnly3d.cs, legacy30.cs, 1e-6),
    zOnly3d.cs.map((v) => `(${v[0].toFixed(3)},${v[1].toFixed(3)})`).join(' ')
  );
  const legacyVel = corners({
    startRotation3D: false,
    startRotation: K(30 * RAD),
    startRotationX: K(0),
    startRotationY: K(0),
    startRotationZ: K(0),
    velocity: { enabled: true, x: K(0), y: K(10), speedModifier: 1 },
    renderer: { renderMode: 0, alignment: 4, pivot: [0, 0, 0] },
  });
  // old 2D Velocity angle = atan2(vy,vx) + p.rot = 90° - 30° = 60°
  const ev = [
    legacyVel.cs[1][0] - legacyVel.cs[0][0],
    legacyVel.cs[1][1] - legacyVel.cs[0][1],
  ];
  const angDeg = (Math.atan2(ev[1], ev[0]) * 180) / Math.PI;
  chk(
    '旧 Velocity 2D 路径保留 Z roll：边方向 = 速度角 - 30° = 60°（不丢 roll）',
    near(Math.abs(angDeg), 60, 0.2) || near((angDeg + 360) % 180, 120, 0.2),
    `edgeAng=${angDeg.toFixed(2)}`
  );
  // startRotation3D=true 纯 Z + Velocity：Unity P1Probe rot(0,0,30) vel(1,0)
  // 是完整 3D 投影 edge-on（v0..v3 x 恒=2），不是旧 2D 屏幕内旋转。
  const zOnlyVel3d = corners({
    startRotation3D: true,
    startRotation: K(0),
    startRotationX: K(0),
    startRotationY: K(0),
    startRotationZ: K(30 * RAD),
    velocity: { enabled: true, x: K(10), y: K(0), speedModifier: 1 },
    renderer: { renderMode: 0, alignment: 4, pivot: [0, 0, 0] },
  });
  chk(
    'startRotation3D 纯 Z=30° + Velocity 对齐 = Unity P1Probe edge-on 投影（x 恒 2）',
    closeAll(zOnlyVel3d.cs, [
      [2, -0.366025],
      [2, 1.36603],
      [2, 0.366025],
      [2, -1.36603],
    ]),
    zOnlyVel3d.cs.map((v) => `(${v[0].toFixed(3)},${v[1].toFixed(3)})`).join(' ')
  );
}

/* ── ⑥ arcMode 0/1/2/3 ───────────────────────────────────────────────── */
console.log('\n[6] arcMode 0/1/2/3（Loop/PingPong 与 Unity P1Probe 一致）');
{
  const runArc = (mode: number, speed = 1): number[] => {
    const a = anim(
      makeBase('arc', {
        maxNumParticles: 20,
        looping: true,
        emission: { rateOverTime: K(10), bursts: [] },
        shape: {
          enabled: true,
          type: 10,
          radius: 1,
          radiusThickness: 0,
          arc: 120,
          arcMode: mode,
          arcSpeed: speed,
          boxX: 1,
          boxY: 1,
          offsetX: 0,
          offsetY: 0,
          rotZ: 0,
        },
      })
    );
    for (let i = 0; i < 6; i++) a.update(0.1);
    return a
      .getSnapshot()
      .particles.map(
        (p: any) => ((Math.atan2(p.y, p.x) * 180) / Math.PI + 360) % 360
      );
  };
  const loop = runArc(1, 1);
  const half = runArc(1, 0.5);
  const ping = runArc(2, 1);
  const rand = runArc(0, 1);
  chk(
    'mode=1 Loop speed=1 ⇒ 36,72,108,24,60,96（360°/s 折回 120° 弧）',
    loop.every((v, i) => near(v, [36, 72, 108, 24, 60, 96][i], 0.05)),
    loop.map((v) => v.toFixed(1)).join(',')
  );
  chk(
    'mode=1 Loop speed=0.5 ⇒ 18,36,54,72,90,108',
    half.every((v, i) => near(v, [18, 36, 54, 72, 90, 108][i], 0.05)),
    half.map((v) => v.toFixed(1)).join(',')
  );
  chk(
    'mode=2 PingPong speed=1 ⇒ 36,72,108,96,60,24（120° 反射）',
    ping.every((v, i) => near(v, [36, 72, 108, 96, 60, 24][i], 0.05)),
    ping.map((v) => v.toFixed(1)).join(',')
  );
  const isStep = (arr: number[], step: number): boolean =>
    arr.every((v) => near(v / step, Math.round(v / step), 0.005));
  chk(
    'mode=0 Random 为连续随机（非 36° 步进）；与 Loop 序列不同',
    !isStep(rand, 36) && !loop.every((v, i) => near(v, rand[i], 0.5))
  );
  // BurstSpread(3) 保持既有语义：4 颗沿 360° 均布
  const bs = anim(
    makeBase('arc-burst', {
      maxNumParticles: 8,
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(4) }] },
      shape: {
        enabled: true,
        type: 10,
        radius: 1,
        radiusThickness: 0,
        arc: 360,
        arcMode: 3,
        boxX: 1,
        boxY: 1,
        offsetX: 0,
        offsetY: 0,
        rotZ: 0,
      },
    })
  );
  bs.update(0.05);
  const angs = bs
    .getSnapshot()
    .particles.map(
      (p: any) => ((Math.atan2(p.y, p.x) * 180) / Math.PI + 360) % 360
    )
    .sort((a: number, b: number) => a - b);
  chk(
    'mode=3 BurstSpread 4 颗 ⇒ 0/90/180/270（既有实现保留）',
    angs.length === 4 && angs.every((v: number, i: number) => near(v, [0, 90, 180, 270][i], 0.05)),
    angs.map((v: number) => v.toFixed(1)).join(',')
  );
  const sw: string[] = [];
  const ow = console.warn;
  console.warn = (...args: any[]): void => {
    sw.push(args.map(String).join(' '));
  };
  let spreadA: any;
  try {
    spreadA = anim(
      makeBase('arc-spread', {
        emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
        shape: {
          enabled: true,
          type: 10,
          radius: 1,
          radiusThickness: 0,
          arc: 120,
          arcMode: 1,
          arcSpread: 0.5,
          boxX: 1,
          boxY: 1,
          offsetX: 0,
          offsetY: 0,
          rotZ: 0,
        },
      })
    );
    spreadA.update(0.05);
  } finally {
    console.warn = ow;
  }
  chk(
    'arcSpread != 0 构造期显式 warn（运行时按 0 连续弧处理，已知限制），不崩溃',
    sw.some((w) => /arcSpread/.test(w)) && spreadA.getSnapshot().count === 1
  );
}

/* ── ⑦ 无 Shape 分支写 localRot ───────────────────────────────────────── */
console.log('\n[7] 无 Shape 分支写 p.localRot');
{
  const a = run(
    makeBase('noshape', {
      nodeRotZ: 30,
      startLifetime: K(10),
      velocity: { enabled: true, x: K(10), y: K(0), speedModifier: 1 },
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    }),
    0.1,
    0.1
  );
  const p = a.getSnapshot().particles[0];
  chk(
    'nodeRotZ=30° 无 Shape：localRotDeg=30，位移按 (10cos30,10sin30)',
    near(p.localRotDeg, 30, 1e-6) &&
      near(p.x, Math.cos(30 * RAD), 2e-3) &&
      near(p.y, Math.sin(30 * RAD), 2e-3),
    `rot=${p.localRotDeg} p=(${p.x.toFixed(3)},${p.y.toFixed(3)})`
  );
}

/* ── ⑧ Renderer min/maxParticleSize / allowRoll / renderMode4 ─────────── */
console.log('\n[8] Renderer min/maxParticleSize / allowRoll / renderMode4');
{
  const baseR = {
    maxNumParticles: 1,
    startLifetime: K(10),
    startSize: K(4),
    startSizeY: K(2),
    size3D: true,
    startRotation: K(30 * RAD),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  };
  const roll = run(makeBase('r-roll', Object.assign({}, baseR, {
    renderer: { renderMode: 0 },
  })), 0.05);
  const noRoll = run(makeBase('r-noroll', Object.assign({}, baseR, {
    renderer: { renderMode: 0, allowRoll: false },
  })), 0.05);
  const br = bounds(geom(roll));
  const bn = bounds(geom(noRoll));
  chk(
    'allowRoll=false 忽略 startRotation：轴对齐 4×2 vs 旋转后 bbox 变大',
    near(bn.maxX - bn.minX, 4, 1e-4) &&
      near(bn.maxY - bn.minY, 2, 1e-4) &&
      br.maxX - br.minX > 4.1 &&
      br.maxY - br.minY > 2.1,
    `noRoll=${(bn.maxX - bn.minX).toFixed(2)}x${(bn.maxY - bn.minY).toFixed(2)} roll=${(br.maxX - br.minX).toFixed(2)}x${(br.maxY - br.minY).toFixed(2)}`
  );
  const viewH = 2 * 1000 * Math.tan(30 * RAD);
  const mkClamp = (renderer: any): any =>
    run(makeBase('r-clamp', {
      maxNumParticles: 1,
      startLifetime: K(10),
      startSize: K(100),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      renderer,
    }), 0.05);
  const maxed = mkClamp({ renderMode: 0, maxParticleSize: 0.05 });
  const minned = mkClamp({ renderMode: 0, minParticleSize: 0.2 });
  const both = mkClamp({
    renderMode: 0,
    minParticleSize: 0.2,
    maxParticleSize: 0.5,
  });
  const notBb = mkClamp({ renderMode: 2, maxParticleSize: 0.05 });
  const w = (a: any): number => {
    const b = bounds(geom(a));
    return b.maxX - b.minX;
  };
  chk(
    'maxParticleSize=0.05 钳到视口高 5%（57.74）；minParticleSize=0.2 抬到 20%（230.94）；两者同时按区间',
    near(w(maxed), 0.05 * viewH, 1e-2) &&
      near(w(minned), 0.2 * viewH, 1e-2) &&
      near(w(both), 0.2 * viewH, 1e-2),
    `max=${w(maxed).toFixed(2)} min=${w(minned).toFixed(2)} both=${w(both).toFixed(2)}`
  );
  chk(
    'min/maxParticleSize 仅 Billboard(0) 生效（renderMode=2 忽略）',
    near(w(notBb), 100, 1e-3)
  );
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: any[]): void => {
    warnings.push(args.map(String).join(' '));
  };
  let meshless: any;
  try {
    meshless = mkClamp({ renderMode: 4 });
  } finally {
    console.warn = origWarn;
  }
  chk(
    'renderMode=4 无 mesh：显式 warning + 回退 quad 保留渲染（不崩溃）',
    warnings.some((s) => /renderMode=4/.test(s) && /mesh/i.test(s)) &&
      geom(meshless).n === 6
  );
}

/* ── ⑨ sortingFudge zShift ────────────────────────────────────────────── */
console.log('\n[9] sortingFudge / fudgeToZ 运行时');
{
  const mkF = (renderer: any): any =>
    run(makeBase('fudge', {
      maxNumParticles: 1,
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      renderer,
    }), 0.05);
  const bg = mkF({ renderMode: 0, sortingFudge: -3, fudgeToZ: 0.1 });
  const bgPos = mkF({ renderMode: 0, sortingFudge: 4, fudgeToZ: 0.25 });
  const old = mkF({ renderMode: 0, sortingFudge: -3 });
  const action = mkF({ renderMode: 0, sortingFudge: -3, fudgeToZ: 0 });
  chk(
    '背景粒子 zShift = -(sortingFudge*fudgeToZ) 施加于 mesh.z：-3*0.1 ⇒ +0.3；+4*0.25 ⇒ -1.0',
    near(bg.getSnapshot().z, -1000 + 0.3, 1e-9) &&
      near(bg.getMesh().position.z, -1000 + 0.3, 1e-9) &&
      near(bgPos.getSnapshot().z, -1000 - 1, 1e-9),
    `bg=${bg.getSnapshot().z} pos=${bgPos.getSnapshot().z}`
  );
  chk(
    '旧 config 无 fudgeToZ / 动作粒子 fudgeToZ=0：z 保持静态 -1000（不二次施加）',
    old.getSnapshot().z === -1000 && action.getSnapshot().z === -1000
  );
}

/* ── ⑩ 动作 looping 真值与宿主生命周期 ─────────────────────────────────── */
console.log('\n[10] 动作 prefab looping 真值 / 宿主停止');
{
  const mkLoop = (autoplay: boolean): any => {
    const a: any = anim(
      makeBase('act-loop', {
        autoplay,
        looping: true,
        cycleSec: 1,
        maxNumParticles: 10,
        startLifetime: K(5),
        emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      })
    );
    if (!autoplay) a.restart();
    return a;
  };
  const act = mkLoop(false);
  for (let i = 0; i < 210; i++) act.update(1 / 60); // 3.5s → cycles 0,1,2,3
  const activeCount = act.getSnapshot().count;
  chk(
    '顶层动作 autoplay:false + prefab looping=true：动作期间跨 >2 cycle 循环发射',
    activeCount >= 3,
    `count=${activeCount}`
  );
  act.stopEmitting();
  for (let i = 0; i < 60; i++) act.update(1 / 60);
  const stoppedCount = act.getSnapshot().count;
  chk(
    'stopEmitting() 后不再新发射，已有动作粒子继续存活（不瞬移消失）',
    stoppedCount === activeCount,
    `before=${activeCount} after=${stoppedCount}`
  );
  act.restart();
  for (let i = 0; i < 150; i++) act.update(1 / 60);
  chk(
    'restart() 清除停止标记，下一段动作重新按周期循环',
    act.getSnapshot().count >= 2,
    `count=${act.getSnapshot().count}`
  );
  const bg = mkLoop(true);
  for (let i = 0; i < 180; i++) bg.update(1 / 60);
  chk(
    '背景/prefab looping=true 正常每周期重复发射',
    bg.getSnapshot().count >= 2
  );

  // 宿主集成：touch controller 的 onActionEnd 在 complete 时回调 → stopEmitting
  const hostAnim: any = anim(
    makeBase('host-act', {
      autoplay: false,
      looping: true,
      cycleSec: 1,
      maxNumParticles: 10,
      startLifetime: K(5),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    })
  );
  const tracks: any[] = [];
  const mkE = (track: number, name: string, loop: boolean): any => ({
    animation: { name },
    trackIndex: track,
    loop,
    delay: 0,
    mixDuration: 0,
    mixBlend: 0,
    alpha: 1,
    listener: null,
    next: null,
    mixingFrom: null,
    mixingTo: null,
  });
  const state: any = {
    tracks,
    data: {
      skeletonData: {
        findAnimation: (n: string) =>
          n === 'idle' || n === 'touch1' || n === 'touch2' ? { name: n } : null,
      },
    },
    getCurrent: (t: number) => tracks[t] ?? null,
    setAnimation: (t: number, n: string, l: boolean) => {
      const prev = tracks[t];
      const e = mkE(t, n, l);
      if (prev) {
        e.mixingFrom = prev;
        prev.mixingTo = e;
      }
      tracks[t] = e;
      return e;
    },
    addAnimation: (t: number, n: string, l: boolean, d: number) => {
      const e = mkE(t, n, l);
      e.delay = d;
      const cur = tracks[t];
      if (!cur) tracks[t] = e;
      else {
        let last = cur;
        while (last.next) last = last.next;
        last.next = e;
      }
      return e;
    },
    clearTrack: (t: number) => {
      tracks[t] = null;
    },
    setEmptyAnimation: (t: number, m: number) => {
      const e = mkE(t, '<empty>', false);
      e.mixDuration = m;
      tracks[t] = e;
      return e;
    },
    update: () => undefined,
  };
  state.setAnimation(0, 'idle', true);
  let actionEnds = 0;
  const tc: any = createTouchController(
    { state, skeleton: { setToSetupPose: () => undefined } } as any,
    {
      skeletonFile: 'p1-stub',
      idleAnimationName: 'idle',
      touchAnimations: ['touch1'],
      zones: [],
      random: () => 0,
      trackModel: 'replace',
      mixIn: 0,
      mixOut: 0,
      onAction: (payload: any) => {
        if (payload.animation === 'touch1') hostAnim.restart();
      },
      onActionEnd: () => {
        actionEnds++;
        hostAnim.stopEmitting();
      },
    } as any
  );
  tc.trigger({ animation: 'touch1' } as any, 'touch');
  for (let i = 0; i < 150; i++) hostAnim.update(1 / 60); // 2.5s during action
  const during = hostAnim.getSnapshot().count;
  const trEntry = tracks[0];
  if (trEntry && trEntry.listener && trEntry.listener.complete) {
    trEntry.listener.complete();
  }
  for (let i = 0; i < 60; i++) hostAnim.update(1 / 60);
  const after = hostAnim.getSnapshot().count;
  chk(
    'touch controller 动作期间循环、complete → onActionEnd → stopEmitting 停发',
    during >= 2 && actionEnds === 1 && after === during,
    `during=${during} after=${after} ends=${actionEnds}`
  );
  // 打断路径：replace 下新动作立刻替换旧动作；旧条目的 end 回调在混合结束/后续帧
  // 才到，不能把新动作刚拉起的 looping 特效停掉（stale end 回调）。
  tracks[0] = mkE(0, 'idle', true);
  const tc2: any = createTouchController(
    { state, skeleton: { setToSetupPose: () => undefined } } as any,
    {
      skeletonFile: 'p1-stub',
      idleAnimationName: 'idle',
      touchAnimations: ['touch1', 'touch2'],
      zones: [],
      random: () => 0,
      trackModel: 'replace',
      touchFeedbackMode: 'immediate',
      mixIn: 0,
      mixOut: 0,
      onAction: (payload: any) => {
        if (payload.animation === 'touch2') hostAnim.restart();
      },
      onActionEnd: () => {
        actionEnds++;
        hostAnim.stopEmitting();
      },
    } as any
  );
  tc2.trigger({ animation: 'touch1' } as any, 'touch');
  const oldEntry = tracks[0];
  tc2.trigger({ animation: 'touch2' } as any, 'touch');
  const newEntry = tracks[0];
  const endsBeforeStale = actionEnds;
  if (oldEntry && oldEntry.listener && oldEntry.listener.end) {
    oldEntry.listener.end();
  }
  for (let i = 0; i < 150; i++) hostAnim.update(1 / 60);
  chk(
    '旧动作迟到的 end 回调不会停掉新动作的 looping 特效（仅当前活动动作回调 onActionEnd）',
    newEntry !== oldEntry &&
      actionEnds === endsBeforeStale &&
      hostAnim.getSnapshot().count >= 2,
    `ends=${actionEnds} before=${endsBeforeStale} count=${
      hostAnim.getSnapshot().count
    }`
  );
  // reset() 仍须通知宿主停发当前动作的特效
  const endsBeforeReset = actionEnds;
  tc2.reset();
  chk(
    'reset() 对当前活动动作触发 onActionEnd（清理路径不丢回调）',
    actionEnds === endsBeforeReset + 1,
    `ends=${actionEnds} before=${endsBeforeReset}`
  );
  tc2.dispose();
  // 清理触控监听，避免 DOM stub 残留
  tc.dispose();
  // index.ts 宿主接线钉住：touch onActionEnd + idleSequence onItemEnd + stopActionEffects
  const idxSrc = fs.readFileSync(path.join(ROOT, 'src', 'index.ts'), 'utf8');
  chk(
    'src/index.ts 接线 onActionEnd/onItemEnd → stopActionEffects（动作结束停发 looping 特效）',
    /onActionEnd:\s*stopActionEffects/.test(idxSrc) &&
      /onItemEnd:\s*\(\)\s*=>\s*stopActionEffects\(\)/.test(idxSrc) &&
      /const stopActionEffects = \(\): void =>/.test(idxSrc) &&
      /stopEmitting\(\)/.test(idxSrc)
  );
}

/* ── ⑪ 动作 rateOverDistance ───────────────────────────────────────────── */
console.log('\n[11] 动作/子发射器 rateOverDistance 沿父轨迹发射');
{
  const parentCfg = makeBase('qindai-baozhu', {
    maxNumParticles: 2,
    startLifetime: K(4),
    startSpeed: K(10),
    simulationSpace: 'local',
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    subEmitters: [
      { target: 'qindai-shan', trigger: 'birth', inherit: 'nothing', instances: 1 },
    ],
  });
  const childCfg = makeBase('qindai-shan', {
    subOnly: true,
    autoplay: false,
    looping: false,
    simulationSpace: 'world',
    maxNumParticles: 200,
    startLifetime: K(5),
    startSpeed: K(0),
    emission: {
      rateOverTime: K(0),
      rateOverDistance: K(2),
      bursts: [],
    },
  });
  const created: any[] = [];
  const factory = (cfg: any): any => {
    const x: any = new ParticleAnimator(cfg, new THREE.Texture());
    created.push(x);
    return x;
  };
  const pa: any = new ParticleAnimator(parentCfg, new THREE.Texture());
  pa.configureSubEmitters(
    { meshes: [parentCfg, childCfg] } as any,
    factory as any
  );
  for (let i = 0; i < 90; i++) pa.update(1 / 60);
  const child = created[0];
  const cs = child.getSnapshot();
  const worldXs = cs.particles.map(
    (p: any) => child.getMesh().position.x + p.x
  );
  chk(
    '子实例沿父粒子轨迹发射（rateOverDistance 生效，不再静止在原点的 0 发射）',
    !!child &&
      cs.count > 10 &&
      Math.max(...worldXs) - Math.min(...worldXs) > 10 &&
      Math.min(...worldXs) >= -0.05 &&
      Math.max(...worldXs) <= pa.particles[0].x + 0.5,
    `count=${cs.count} span=${(Math.max(...worldXs) - Math.min(...worldXs)).toFixed(2)} parentX=${pa.particles[0].x.toFixed(2)}`
  );
  chk(
    '子实例 world 模式旧粒子保持世界定点（emitter 移动不带走已发射粒子）',
    child.getMesh().position.x > 10 &&
      Math.abs(cs.particles[0].x) > 0.5
  );
  for (let i = 0; i < 180; i++) pa.update(1 / 60); // t≈4.5，父粒子已死亡
  const c1 = child.getSnapshot().count;
  const stopped = child.subEmitStopped === true;
  for (let i = 0; i < 30; i++) pa.update(1 / 60);
  const c2 = child.getSnapshot().count;
  chk(
    '父粒子死亡后停止发射，已有子粒子自然存活/淡出（count 不再增长）',
    pa.getSnapshot().count === 0 && stopped && c1 > 0 && c2 <= c1,
    `parent=${pa.getSnapshot().count} stopped=${stopped} c1=${c1} c2=${c2}`
  );

  // 子实例 looping=true：父粒子存活期间跨 >2 个 cycle 继续 burst；父死后停止、
  // 已有子粒子按寿命自然淡出（不是瞬间消失）。
  const lp = makeBase('p-loop', {
    maxNumParticles: 1,
    startLifetime: K(2.5),
    startSpeed: K(0),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    subEmitters: [
      { target: 'c-loop', trigger: 'birth', inherit: 'nothing', instances: 1 },
    ],
  });
  const lc = makeBase('c-loop', {
    subOnly: true,
    looping: true,
    cycleSec: 1,
    maxNumParticles: 20,
    startLifetime: K(4),
    startSpeed: K(0),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  });
  const lcreated: any[] = [];
  const lpa: any = new ParticleAnimator(lp, new THREE.Texture());
  lpa.configureSubEmitters(
    { meshes: [lp, lc] } as any,
    ((cfg: any) => {
      const x: any = new ParticleAnimator(cfg, new THREE.Texture());
      lcreated.push(x);
      return x;
    }) as any
  );
  for (let i = 0; i < 132; i++) lpa.update(1 / 60); // t≈2.2s: child cycles 0,1,2
  const lchild = lcreated[0];
  const loopCount = lchild ? lchild.getSnapshot().count : 0;
  for (let i = 0; i < 30; i++) lpa.update(1 / 60); // t≈2.7s parent dead
  const deadCount = lchild ? lchild.getSnapshot().count : 0;
  const deadStopped = lchild ? lchild.subEmitStopped === true : false;
  for (let i = 0; i < 300; i++) lpa.update(1 / 60); // t≈7.7s: fade complete
  const faded = lchild ? lchild.getSnapshot().count : -1;
  chk(
    '父 looping=true 子实例跨 >2 cycle 继续发射；父死亡后停发，旧粒子继续淡出至 0',
    loopCount >= 3 && deadStopped && deadCount > 0 && faded === 0,
    `loopCount=${loopCount} dead=${deadCount} stopped=${deadStopped} faded=${faded}`
  );
}

/* ── ⑫ Trail width mode2 / detached / maxPoints ───────────────────────── */
console.log('\n[12] Trail width TwoCurves / detached / 容量上限');
{
  const mkTrail = (trailOver: any, over: any = {}): any =>
    anim(
      makeBase('trail', Object.assign(
        {
          startLifetime: K(1),
          startSize: K(4),
          velocity: { enabled: true, x: K(10), y: K(0), speedModifier: 1 },
          emission: {
            rateOverTime: K(0),
            bursts: [{ time: 0, count: K(1) }],
          },
          trail: Object.assign(
            {
              enabled: true,
              lifetime: 1,
              minVertexDistance: 0,
              width: {
                mode: 2,
                a: 1,
                b: 2,
                keysA: [
                  [0, 1],
                  [1, 0.2],
                ],
                keysB: [
                  [0, 2],
                  [1, 1],
                ],
                pre: 2,
                post: 2,
              },
              textureMode: 0,
              colorOverTrailAlpha: [],
              colorOverLifetimeAlpha: [],
              maxPoints: 200,
            },
            trailOver
          ),
          renderer: { renderMode: 5, alignment: 2, pivot: [0, 0, 0] },
        },
        over
      ))
    );
  const a = mkTrail({});
  for (let i = 0; i < 30; i++) a.update(1 / 60);
  const p: any = a.particles[0];
  const mix = p.trailWidthMix;
  const w0 = mix * 1 + (1 - mix) * 2;
  const w1 = mix * 0.2 + (1 - mix) * 1;
  const g = geom(a);
  const segs = Math.floor(g.n / 6);
  const wAt = (s: number): number => {
    const o = s * 6;
    return Math.hypot(
      g.pos[o * 3] - g.pos[(o + 1) * 3],
      g.pos[o * 3 + 1] - g.pos[(o + 1) * 3 + 1]
    );
  };
  chk(
    'width mode=2：单次 mix 沿整条丝带，head/tail 分别 ≈ lerp(keysB,keysA) 两端',
    mix >= 0 &&
      mix <= 1 &&
      segs > 4 &&
      near(wAt(0), w0, 0.08) &&
      near(wAt(segs - 1), w1, 0.12),
    `mix=${mix.toFixed(3)} head=${wAt(0).toFixed(2)}/${w0.toFixed(2)} tail=${wAt(segs - 1).toFixed(2)}/${w1.toFixed(2)}`
  );
  // detached：粒子死亡后丝带继续渲染且保留同一 widthMix（颜色按点龄近似）
  const det = mkTrail(
    { lifetime: 0.3, maxPoints: 16, dieWithParticles: false },
    { startLifetime: K(0.25) }
  );
  let detMix = -1;
  for (let i = 0; i < 16; i++) {
    det.update(1 / 60);
    if (det.particles[0]) detMix = det.particles[0].trailWidthMix;
  }
  const dd: any = det.detachedTrails[0];
  chk(
    'dieWithParticles=false：粒子已死仍保留 detached 丝带，widthMix 延续，顶点继续渲染',
    det.getSnapshot().count === 0 &&
      det.detachedTrails.length > 0 &&
      !!dd &&
      near(dd.widthMix, detMix, 1e-9) &&
      geom(det).n > 0,
    `detached=${det.detachedTrails.length} mix=${dd && dd.widthMix}`
  );
  const hi = mkTrail({ maxPoints: 99999 });
  const lo = mkTrail({ maxPoints: 0 });
  chk(
    'maxPoints 钳制到 [2,2048]（防止顶点爆炸）',
    hi.trailMaxPts === 2048 && lo.trailMaxPts === 2,
    `hi=${hi.trailMaxPts} lo=${lo.trailMaxPts}`
  );
  const detPool = mkTrail(
    { maxPoints: 8, dieWithParticles: false },
    { maxNumParticles: 100, emission: { rateOverTime: K(100), bursts: [] } }
  );
  chk(
    'detached 池上限钳到 64（maxNumParticles=100 不再 200）',
    detPool.maxDetached === 64,
    `maxDetached=${detPool.maxDetached}`
  );
}

/* ── ⑬ SubEmitter inherit / 池复用 ────────────────────────────────────── */
console.log('\n[13] SubEmitter inherit（本地尺寸/颜色/旋转/寿命）与池复用');
{
  const parentCfg = makeBase('p-inh', {
    localScale: 2,
    unitScale: 3,
    maxNumParticles: 4,
    startSize: K(10),
    startLifetime: K(2),
    startSpeed: K(0),
    startColor: [0.2, 0.4, 0.6, 0.8],
    startRotation: K(+(Math.PI / 6)),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    subEmitters: [
      {
        target: 'c-inh',
        trigger: 'death',
        inherit: ['size', 'color', 'rotation', 'lifetime'],
        instances: 1,
      },
    ],
  });
  const childCfg = makeBase('c-inh', {
    subOnly: true,
    localScale: 5,
    unitScale: 7,
    maxNumParticles: 4,
    startSize: K(4),
    startLifetime: K(5),
    startSpeed: K(0),
    startColor: [1, 1, 1, 1],
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  });
  const created: any[] = [];
  const factory = (cfg: any): any => {
    const x: any = new ParticleAnimator(cfg, new THREE.Texture());
    created.push(x);
    return x;
  };
  const pa: any = new ParticleAnimator(parentCfg, new THREE.Texture());
  pa.configureSubEmitters(
    { meshes: [parentCfg, childCfg] } as any,
    factory as any
  );
  for (let i = 0; i < 140; i++) {
    pa.update(1 / 60);
    if (pa.getSnapshot().count === 0) break;
  }
  const snap = pa.getSubEmitterSnapshot();
  const slot = snap.pools[0].slots[0];
  const cp = slot.snapshot && slot.snapshot.particles[0];
  chk(
    'inherit size = 父本地粒子尺寸：4×10×5×7 = 1400（Unity InheritProbe：父 transform 缩放不进入倍率）',
    !!slot.inherited &&
      near(slot.inherited.sizeX, 10, 1e-6) &&
      !!cp &&
      near(cp.size, 1400, 1e-2),
    `inh=${slot.inherited && slot.inherited.sizeX} size=${cp && cp.size}`
  );
  // 真实 Ennis_S3 参数：fx_chat_trail0 (localScale .209182/unitScale 1.874324,
  // startSize 300/150) → fx_chat_SubEmitter0 (localScale 37.5/unitScale 1.870232,
  // startSize .02)，inherit=['color','size']。Unity 公式：子尺寸 =
  // childStart × parentLocalSize × childLocalScale × childUnitScale；旧实现把父
  // localScale/unitScale 也乘入（165 world = 父世界尺寸口径），当前按 InheritProbe
  // 去掉父 transform/unit 倍率（300 分支 420.80 world；150 分支 210.40）。
  const mkEnnisSize = (parentSize: number, pScale: number, pUnit: number): number => {
    const pp = makeBase('ennis-parent', {
      localScale: pScale,
      unitScale: pUnit,
      maxNumParticles: 1,
      startSize: K(parentSize),
      startLifetime: K(0.1),
      startSpeed: K(0),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      subEmitters: [
        {
          target: 'ennis-child',
          trigger: 'death',
          inherit: ['size'],
          instances: 1,
        },
      ],
    });
    const cc = makeBase('ennis-child', {
      subOnly: true,
      localScale: 37.5,
      unitScale: 1.870232,
      maxNumParticles: 2,
      startSize: K(0.019999999552965164),
      startLifetime: K(1),
      startSpeed: K(0),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    });
    const paE: any = new ParticleAnimator(pp, new THREE.Texture());
    paE.configureSubEmitters(
      { meshes: [pp, cc] } as any,
      ((cfg: any) => new ParticleAnimator(cfg, new THREE.Texture())) as any
    );
    for (let i = 0; i < 10; i++) {
      paE.update(1 / 60);
      if (paE.getSnapshot().count === 0) break;
    }
    const slotE = paE.getSubEmitterSnapshot().pools[0].slots[0];
    const cpE = slotE.snapshot && slotE.snapshot.particles[0];
    return cpE ? cpE.size : -1;
  };
  const ennis300 = mkEnnisSize(300, 0.209182, 1.874324);
  const ennis150 = mkEnnisSize(150, 0.209182, 1.874324);
  const exp300 = 0.019999999552965164 * 300 * 37.5 * 1.870232;
  const exp150 = 0.019999999552965164 * 150 * 37.5 * 1.870232;
  const ennis300NoParentScale = mkEnnisSize(300, 1, 1);
  chk(
    'Ennis_S3 真实参数：child size = .02×300/150×37.5×1.870232（420.80/210.40），父 local/unit 不改变倍率',
    near(ennis300, exp300, 0.02) &&
      near(ennis150, exp150, 0.02) &&
      near(ennis300NoParentScale, ennis300, 0.02),
    `p300=${ennis300.toFixed(3)} exp=${exp300.toFixed(3)} p150=${ennis150.toFixed(3)} noScale=${ennis300NoParentScale.toFixed(3)}`
  );
  chk(
    'inherit color=父 startColor / rotation=父屏幕 roll / lifetime=1-pr（death⇒0.05s 下限）',
    !!slot.inherited &&
      near(slot.inherited.colorR, 0.2, 1e-9) &&
      near(slot.inherited.colorG, 0.4, 1e-9) &&
      near(slot.inherited.colorB, 0.6, 1e-9) &&
      near(slot.inherited.colorA, 0.8, 1e-9) &&
      near(slot.inherited.rot, -Math.PI / 6, 1e-9) &&
      !!cp &&
      near(cp.life, 0.05, 1e-6),
    `rot=${slot.inherited && slot.inherited.rot} life=${cp && cp.life}`
  );
  // 池复用：一次 burst 2 颗、instances=1 ⇒ 同一槽位被第二次 birth 复用（seq=2）
  const reuseParent = makeBase('p-reuse', {
    maxNumParticles: 2,
    startLifetime: K(1),
    startSpeed: K(0),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(2) }] },
    subEmitters: [
      { target: 'c-reuse', trigger: 'birth', inherit: 'nothing', instances: 1 },
    ],
  });
  const reuseChild = makeBase('c-reuse', {
    subOnly: true,
    looping: true,
    maxNumParticles: 2,
    startLifetime: K(5),
    startSpeed: K(0),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  });
  const pa2: any = new ParticleAnimator(reuseParent, new THREE.Texture());
  pa2.configureSubEmitters(
    { meshes: [reuseParent, reuseChild] } as any,
    ((cfg: any) => new ParticleAnimator(cfg, new THREE.Texture())) as any
  );
  pa2.update(1 / 60);
  const rs = pa2.getSubEmitterSnapshot();
  chk(
    '子发射器池 instances=1 复用同一槽位（triggers=2, seq=2），旧粒子被清空',
    rs.pools[0].triggers === 2 &&
      rs.pools[0].slots[0].seq === 2 &&
      rs.pools[0].slots[0].snapshot &&
      rs.pools[0].slots[0].snapshot.count <= 2,
    `triggers=${rs.pools[0].triggers} seq=${rs.pools[0].slots[0].seq}`
  );
}

/* ── ⑭ Mesh 3D 顶点 / Ennis 两半 ------------------------------------------------- */
console.log('\n[14] Mesh 3D 顶点 positionsZ（Unity P1Probe）与 Ennis 两半重合');
{
  const closeAll = (act: number[][], exp: number[][], eps = 2e-3): boolean =>
    act.every(
      (v, i) => near(v[0], exp[i][0], eps) && near(v[1], exp[i][1], eps)
    );
  const wing = {
    name: 'fx_cf_hudie01',
    positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
    positionsZ: [0, 0.5, 0.2, -0.4],
    uv0: [0, 0, 1, 0, 1, 1, 0, 1],
    indices: [0, 1, 2, 0, 2, 3],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
    tangents: [1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1],
    scale: 1,
  };
  const meshCfg = (name: string, mesh: any, over: any = {}): any =>
    makeBase(name, Object.assign({
      maxNumParticles: 1,
      startLifetime: K(10),
      startSize: K(2),
      startSizeY: K(4),
      startSizeZ: K(1.5),
      size3D: true,
      startRotation3D: true,
      startRotationX: K(80 * RAD),
      startRotationY: K(90 * RAD),
      startRotationZ: K(90 * RAD),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      renderer: { renderMode: 4, alignment: 0, pivot: [0, 0, 0], mesh },
    }, over));
  const a3 = run(meshCfg('wing3d', wing), 0.05);
  const p3 = a3.getSnapshot().particles[0];
  const g3 = geom(a3);
  // P1Probe Mesh View rot(80,90,90)（粒子原点在 (0,0)）：v0..v3 XY
  const exp = [
    [0, 0],
    [2.09985, -0.391309],
    [2.02171, 0.0518543],
    [-0.10419, 0.590885],
  ];
  const rel = [0, 1, 2, 5].map((k) => [
    g3.pos[k * 3] - p3.x,
    g3.pos[k * 3 + 1] - p3.y,
  ]);
  chk(
    '3D Mesh (positionsZ) View rot(80,90,90) 四顶点与 Unity P1Probe 一致（含 z 深度投影）',
    rel.length === 4 &&
      rel.every(
        (v, i) => near(v[0], exp[i][0], 2e-3) && near(v[1], exp[i][1], 2e-3)
      ),
    rel.map((v) => `(${v[0].toFixed(3)},${v[1].toFixed(3)})`).join(' ')
  );
  const noZ = Object.assign({}, wing);
  delete (noZ as any).positionsZ;
  const a2 = run(meshCfg('wing2d', noZ), 0.05);
  const p2 = a2.getSnapshot().particles[0];
  const g2 = geom(a2);
  const rel2 = [0, 1, 2, 5].map((k) => [
    g2.pos[k * 3] - p2.x,
    g2.pos[k * 3 + 1] - p2.y,
  ]);
  chk(
    '旧 2D Mesh（无 positionsZ）仍走原路径：z 被忽略、顶点数与 2D 投影保持',
    g2.n === 6 &&
      !rel2.every(
        (v, i) => near(v[0], exp[i][0], 2e-3) && near(v[1], exp[i][1], 2e-3)
      )
  );
  // 同一 mesh 若 z 全为 0，则 rot(80,90,90) 与 2D 路径一致（证明差异来自 positionsZ）
  const zeroZ = Object.assign({}, wing, { positionsZ: [0, 0, 0, 0] });
  const az = run(meshCfg('wingflat3', zeroZ), 0.05);
  const pz = az.getSnapshot().particles[0];
  const gz = geom(az);
  const relz = [0, 1, 2, 5].map((k) => [
    gz.pos[k * 3] - pz.x,
    gz.pos[k * 3 + 1] - pz.y,
  ]);
  const rel2same = [0, 1, 2, 5].map((k) => [
    g2.pos[k * 3] - p2.x,
    g2.pos[k * 3 + 1] - p2.y,
  ]);
  chk(
    'positionsZ 全 0 的 3D 路径与 2D 路径结果一致（旧 2D mesh 不变）',
    relz.every(
      (v, i) =>
        near(v[0], rel2same[i][0], 2e-3) &&
        near(v[1], rel2same[i][1], 2e-3)
    )
  );
  // Mesh View + nodeQuat：Unity P1Probe 实测 q=Q 只旋转粒子原点位置
  // （Local 模拟速度经节点四元数），View 网格朝向不叠节点旋转（v1-v0 与 q=I 相同）。
  const Q = [0.680848539, 0.176051185, 0.180701971, 0.687603116];
  const qView = run(
    meshCfg('qview', wing, {
      nodeQuat: Q,
      velocity: { enabled: true, x: K(10), y: K(0), speedModifier: 1 },
      startRotationX: K(80 * RAD),
      startRotationY: K(90 * RAD),
      startRotationZ: K(90 * RAD),
    }),
    0.2
  );
  const pq = qView.getSnapshot().particles[0];
  const gq = geom(qView);
  const absQ = [0, 1, 2, 5].map((k) => [
    gq.pos[k * 3],
    gq.pos[k * 3 + 1],
  ]);
  chk(
    'Mesh View + nodeQuat(q=Q) rot(80,90,90) 与 P1Probe 逐顶点一致（原点经 q 旋转，网格朝向不叠 q）',
    near(pq.x, 1.74541, 1e-4) &&
      near(pq.y, 0.97646, 1e-4) &&
      closeAll(absQ, [
        [1.74541, 0.97646],
        [3.84526, 0.585153],
        [3.76712, 1.02832],
        [1.64122, 1.56735],
      ]),
    absQ.map((v) => `(${v[0].toFixed(3)},${v[1].toFixed(3)})`).join(' ')
  );
  const qView0 = run(
    meshCfg('qview0', wing, {
      nodeQuat: Q,
      velocity: { enabled: true, x: K(10), y: K(0), speedModifier: 1 },
      startRotationX: K(0),
      startRotationY: K(0),
      startRotationZ: K(0),
    }),
    0.2
  );
  const gq0 = geom(qView0);
  const p0 = qView0.getSnapshot().particles[0];
  const absQ0 = [0, 1, 2, 5].map((k) => [
    gq0.pos[k * 3],
    gq0.pos[k * 3 + 1],
  ]);
  chk(
    'Mesh View q=Q rot(0,0,0)：理论顶点匹配 P1Probe（v0 原点 q 旋转、网格 xy 不旋转）',
    near(p0.x, 1.74541, 1e-4) &&
      closeAll(absQ0, [
        [1.74541, 0.976462],
        [3.74541, 0.976462],
        [3.74541, 4.97646],
        [1.74541, 4.97646],
      ]),
    absQ0.map((v) => `(${v[0].toFixed(3)},${v[1].toFixed(3)})`).join(' ')
  );

  // 真实 Ennis_S4 离线 fixture：参数取 work/extracted/Ennis_S4/scene.json +
  // raw prefab randomSeed=0/autoRandomSeed=false；网格为真实 fx_cf_hudie01
  // （110 顶点/540 索引，positionsZ 来自真实 bundle 只读解码）。
  const fxPath = path.join(ROOT, '_regress', 'fixtures', 'ennis_s4_hudie.json');
  const fx: any = JSON.parse(fs.readFileSync(fxPath, 'utf8'));
  chk(
    '真实 Ennis_S4 fixture：fx_cf_hudie01 positionsZ 非零（97/110 顶点，z∈[-0.0326,0.0632]）',
    fx.mesh_z_nonzero_vertices > 50 &&
      fx.mesh_z_range[0] < -0.03 &&
      fx.mesh_z_range[1] > 0.06 &&
      fx.hudie.renderer.mesh.positionsZ.some((z: number) => Math.abs(z) > 1e-3)
  );
  const cloneFx = (name: 'hudie' | 'hudie1', mutate?: (m: any) => void): any => {
    const m = JSON.parse(JSON.stringify(fx[name]));
    if (mutate) mutate(m);
    return m;
  };
  const pairA = anim(cloneFx('hudie'));
  const pairB = anim(cloneFx('hudie1'));
  let centerOk = true;
  let sizeOk = true;
  let lifeOk = true;
  let vmixOk = true;
  let nonEmpty = 0;
  for (let i = 0; i < 180; i++) {
    pairA.update(1 / 60);
    pairB.update(1 / 60);
    if (i === 5 || i === 24 || i === 60 || i === 120) {
      const sa: any = pairA.getSnapshot().particles[0];
      const sb: any = pairB.getSnapshot().particles[0];
      if (sa && sb) {
        nonEmpty++;
        const ua = fx.hudie.unitScale;
        const ub = fx.hudie1.unitScale;
        if (
          !near(sa.x / ua, sb.x / ub, 2e-3) ||
          !near(sa.y / ua, sb.y / ub, 2e-3)
        ) {
          centerOk = false;
        }
        if (
          !near(sa.size / ua, sb.size / ub, 2e-3) ||
          !near(sa.sizeY / ua, sb.sizeY / ub, 2e-3)
        ) {
          sizeOk = false;
        }
        if (!near(sa.life, sb.life, 1e-9)) lifeOk = false;
        if (sa.vmix !== sb.vmix) vmixOk = false;
      }
    }
  }
  chk(
    '真实 Ennis_S4 两半（real randomSeed=0/name 长度不同）：设计空间中心/尺寸/寿命/vmix 全程一致，不再分飞',
    nonEmpty === 4 && centerOk && sizeOk && lifeOk && vmixOk,
    `samples=${nonEmpty} center=${centerOk} size=${sizeOk} life=${lifeOk} vmix=${vmixOk}`
  );
  // 去掉 trail 后只比较真实网格（hudie1 真实带 trail、hudie 不带）
  const meshA = anim(
    cloneFx('hudie', (m) => {
      delete m.trail;
    })
  );
  const meshB = anim(
    cloneFx('hudie1', (m) => {
      delete m.trail;
    })
  );
  meshA.update(0.1);
  meshB.update(0.1);
  const gma = geom(meshA);
  const gmb = geom(meshB);
  let meshMaxD = 0;
  const uaM = fx.hudie.unitScale;
  const ubM = fx.hudie1.unitScale;
  for (let k = 0; k < Math.min(gma.n, gmb.n, 540); k++) {
    const ax = gma.pos[k * 3] / uaM;
    const ay = gma.pos[k * 3 + 1] / uaM;
    const bx = gmb.pos[k * 3] / ubM;
    const by = gmb.pos[k * 3 + 1] / ubM;
    meshMaxD = Math.max(meshMaxD, Math.hypot(ax - bx, ay - by));
  }
  chk(
    'Ennis_S4 两半真实旋转差异（startRotationX 80°/0°、rotationCurveX 2.618/π）保留：网格按设计不同（非完全相同）',
    gma.n === 540 && gmb.n === 540 && meshMaxD > 1,
    `n=${gma.n}/${gmb.n} maxD=${meshMaxD.toFixed(3)}`
  );
  // 真实 positionsZ 必须影响 80° 翅膀曲面；压平（去 positionsZ）后几何明显不同
  const flatA = anim(
    cloneFx('hudie', (m) => {
      delete m.renderer.mesh.positionsZ;
    })
  );
  const shapeA = anim(cloneFx('hudie'));
  flatA.update(0.1);
  shapeA.update(0.1);
  const gFlat = geom(flatA);
  const gShape = geom(shapeA);
  const uA = fx.hudie.unitScale;
  let zDiff = 0;
  for (let k = 0; k < Math.min(gFlat.n, gShape.n); k++) {
    zDiff = Math.max(
      zDiff,
      Math.hypot(
        gFlat.pos[k * 3] / uA - gShape.pos[k * 3] / uA,
        gFlat.pos[k * 3 + 1] / uA - gShape.pos[k * 3 + 1] / uA
      )
    );
  }
  chk(
    '真实 fx_cf_hudie01 positionsZ 在 rotX=80° 下实际参与曲面投影（去 z 与带 z 几何不同）',
    zDiff > 1e-3,
    `maxDiff=${zDiff.toFixed(4)}`
  );
  // 旧 config 缺 randomSeed 时按名称长度定种子（hudie 5 vs hudie (1) 9）会分飞
  const oldA = anim(
    cloneFx('hudie', (m) => {
      delete m.randomSeed;
      delete m.autoRandomSeed;
    })
  );
  const oldB = anim(
    cloneFx('hudie1', (m) => {
      delete m.randomSeed;
      delete m.autoRandomSeed;
    })
  );
  oldA.update(1 / 60);
  oldB.update(1 / 60);
  const oa: any = oldA.getSnapshot().particles[0];
  const ob: any = oldB.getSnapshot().particles[0];
  chk(
    '旧 config 缺 randomSeed 时同名长度回退会造成两半随机量不同（测试敏感性：real seed=0 修复必要）',
    !!oa && !!ob && (oa.vmix !== ob.vmix || oa.life !== ob.life || oa.size !== ob.size),
    `vmix ${oa && oa.vmix} vs ${ob && ob.vmix}`
  );
}

/* ── ⑮ 低使用模块保留限制 ─────────────────────────────────────────────── */
console.log('\n[15] 低使用模块（保留限制，不实现）');
{
  // 扫描来源：work/audit/_scan_spine_particles2.py + spine_particle_modules_scan2.log
  // 覆盖 110 皮肤 / 1295 系统（bg_ent 801 + action 494）；脚本仅统计 enabled=true
  // 的模块，counts 中未出现 mod_CollisionModule / mod_TriggerModule /
  // mod_LightsModule / mod_ExternalForcesModule / mod_InheritVelocityModule /
  // mod_LifetimeByEmitterSpeedModule ⇒ 这些模块启用数均为 0（不是 scan2.json
  // 直接带同名键）。不冒回归风险实现；本脚本钉住未知字段存在时不崩溃、按忽略。
  let ok = false;
  try {
    const a = anim(
      makeBase('lowuse', {
        collision: { enabled: true },
        trigger: { enabled: true },
        lights: { enabled: true },
        externalForces: { enabled: true },
        inheritVelocity: { enabled: false },
        emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      })
    );
    a.update(0.05);
    ok = a.getSnapshot().count === 1;
  } catch (e) {
    ok = false;
  }
  chk(
    '未实现模块字段（Collision/Trigger/Lights/ExternalForces）存在时不崩溃、按忽略处理（扫描启用数 0）',
    ok
  );
}

/* ── ⑯ mesh3D startSizeZ RNG 流（review） ─────────────────────────────── */
console.log('\n[16] mesh3D startSizeZ RNG 流');
{
  const mesh = {
    name: 'm3',
    positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
    positionsZ: [0, 0.5, 0.2, -0.4],
    uv0: [0, 0, 1, 0, 1, 1, 0, 1],
    indices: [0, 1, 2, 0, 2, 3],
    scale: 1,
  };
  const mk = (sz: any, withZ = true): any => {
    const m = Object.assign({}, mesh);
    if (!withZ) delete (m as any).positionsZ;
    return anim(
      makeBase('rng-sizez', {
        randomSeed: 7,
        autoRandomSeed: false,
        maxNumParticles: 4,
        startLifetime: K(10),
        startSize: K(4),
        startSizeY: K(3),
        startSizeZ: sz,
        size3D: true,
        emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(3) }] },
        renderer: { renderMode: 4, alignment: 0, pivot: [0, 0, 0], mesh: m },
      })
    );
  };
  const eq3 = mk({ mode: 3, a: 1, b: 1 });
  const eq0 = mk({ mode: 0, a: 1, b: 1 });
  const flat = mk({ mode: 3, a: 1, b: 1 }, false);
  const rnd = mk({ mode: 3, a: 1, b: 2 });
  [eq3, eq0, flat, rnd].forEach((a) => a.update(0.05));
  const vm = (a: any): number[] =>
    a.getSnapshot().particles.map((p: any) => p.vmix);
  chk(
    'startSizeZ TwoConstants a===b 不消耗 RNG：vmix 序列与常量/2D 配置逐值一致',
    vm(eq3).join(',') === vm(eq0).join(',') &&
      vm(eq3).join(',') === vm(flat).join(','),
    `eq3=${vm(eq3).map((v) => v.toFixed(3)).join(',')} eq0=${vm(eq0).map((v) => v.toFixed(3)).join(',')}`
  );
  chk(
    '随机 startSizeZ 的抽签延后到 vmix/既有出生随机之后（首颗 vmix 不变，sizeZ 不同）',
    near(vm(rnd)[0], vm(eq3)[0], 1e-12) &&
      rnd.particles[0].sizeZ !== eq3.particles[0].sizeZ
  );
}

console.log('\n──────────────────────────────────────────────────────────────');
console.log(`结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
