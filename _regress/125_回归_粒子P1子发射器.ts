/**
 * 125 · 回归：粒子 P1 SubEmitter 运行时（2026-12-21）
 *
 * 覆盖（P5-b）：
 *   ① birth / death 每颗粒子恰好触发一次；普通寿命到期与 ring-buffer 替换都算死亡；
 *      `clear()` / `restart()` 不触发 death，且清空子实例粒子与 detached 轨迹
 *   ② 实例池：`instances` 上限、LRU 复用、`instanceMaxNum` 子粒子上限、复用即重置
 *   ③ 继承：位置 = 父粒子世界/屏幕位置、z = 父系统 z；size（含当前 SizeModule 有效倍率）、
 *      color、rotation、lifetime（越接近死亡越短）；`duration` 按父系统 age/duration 喂 MainModule 曲线
 *   ④ `probability` 0 / 1 与父系统确定性 RNG（同配置两次结果一致）
 *   ⑤ 绑定只来自 `resolveSubEmitterBindings`：error / collision / trigger / 环边 / manual
 *      都不执行；DAG 嵌套同帧推进；硬深度与单帧触发预算守卫
 *   ⑥ `subOnly: true` 模板本身不独立运行（index 源码判据），但被父发射器/动作特效引用时可用
 *   ⑦ 旧工程（无 subEmitters）走原路径：输出与未配置子发射器逐位一致
 *
 * 用法：`npx ts-node --transpile-only _regress/125_回归_粒子P1子发射器.ts`
 */

import * as fs from 'fs';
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
const {
  ParticleAnimator,
  SUB_EMITTER_SPAWN_BUDGET,
  SUB_EMITTER_MAX_DEPTH,
} = require(path.join(ROOT, 'src', 'animator', 'ParticleAnimator'));
const { resolveSubEmitterBindings } = require(path.join(
  ROOT,
  'src',
  'subEmitterConfig'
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
const near = (a: number, b: number, eps = 1e-3) => Math.abs(a - b) <= eps;
const K = (a: number) => ({ mode: 0, a, b: a });
const MODE1 = (a: number, keysA: number[][]): any => ({
  mode: 1,
  a,
  b: 0,
  keysA,
  keysB: [],
});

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
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    shape: {
      enabled: false,
      type: 10,
      angle: 25,
      radius: 0,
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

function makeTrailRuntime(): any {
  return {
    enabled: true,
    // Unity 实测（2026-12-23）：trail.lifetime 是粒子寿命的倍率。
    // 子粒子寿命 0.2s ⇒ 倍率 5 对应有效寿命 1.0s（等价旧测试的绝对 1s）。
    lifetime: 5,
    minVertexDistance: 0.1,
    width: K(2),
    textureMode: 0,
    colorOverTrailAlpha: [],
    colorOverLifetimeAlpha: [],
    maxPoints: 8,
    dieWithParticles: false,
  };
}

type Rig = {
  configs: any;
  parent: any;
  byName: { [n: string]: any };
  created: any[];
  /** 按创建顺序记录 factory 收到的 configs（用于检查 cap/autoplay） */
  createdCfgs: any[];
  factoryCount: number;
  factory: (cfg: any) => any;
  update: (seconds: number, dt?: number) => void;
  pools: (name?: string) => any;
};

/**
 * 构造一整套系统（所有 mesh 各建一个顶层动画器并接入同一份 configs 解析结果）。
 * 子实例只由父系统的 factory 按需创建，factory 计数便于验证池上限与复用。
 */
function buildRig(meshes: any[], opts: { connect?: string[] } = {}): Rig {
  const configs = { meshes };
  const parentByName: { [n: string]: any } = {};
  for (const m of meshes) {
    const anim = new ParticleAnimator(m, new THREE.Texture());
    m.__anim = anim;
    parentByName[m.name] = anim;
  }
  const created: any[] = [];
  const createdCfgs: any[] = [];
  const rig: any = {
    configs,
    parentByName,
    created,
    createdCfgs,
    factoryCount: 0,
  };
  const factory = (cfg: any) => {
    rig.factoryCount++;
    createdCfgs.push(cfg);
    const a = new ParticleAnimator(cfg, new THREE.Texture());
    created.push(a);
    return a;
  };
  rig.factory = factory;
  const connect = opts.connect || meshes.map((m) => m.name);
  for (const name of connect) {
    parentByName[name].configureSubEmitters(configs, factory);
  }
  rig.byName = parentByName;
  rig.parent = parentByName[meshes[0].name];
  rig.update = (seconds: number, dt = 0.1) => {
    const n = Math.round(seconds / dt);
    for (let i = 0; i < n; i++) {
      parentByName[meshes[0].name].update(dt);
    }
  };
  rig.pools = (name = meshes[0].name) =>
    parentByName[name].getSubEmitterSnapshot().pools;
  return rig as Rig;
}

function allSnapshots(rig: Rig): any[] {
  return rig.created.map((a) => ({
    name: a.cfg.name,
    snap: a.getSnapshot(),
  }));
}

console.log('='.repeat(78));
console.log(
  '125 · 粒子 P1 SubEmitter 运行时（birth/death、继承、池、守卫、清理）'
);
console.log('='.repeat(78));

/* ── ① 绑定只来自 resolver：error / collision / trigger / manual / 环边 ── */
{
  console.log('\n[1] resolver 是唯一绑定来源 + 不支持触发档被忽略');
  const parent = makeBase('p1', {
    subEmitters: [
      { target: 'missing' }, // error
      { target: 'notParticle' }, // error (非 particle)
      { target: 'child', trigger: 'collision', inherit: 'nothing' }, // error
      { target: 'child', trigger: 'trigger', inherit: 'nothing' }, // error
      { target: 'child', trigger: 'manual', inherit: 'nothing' }, // manual unsupported
      { target: 'child', trigger: 'birth', inherit: 'nothing' }, // 唯一有效
    ],
  });
  const child = makeBase('child', { subOnly: true });
  const notParticle = { type: 'texture', name: 'notParticle' };
  const rig = buildRig([parent, child, notParticle]);
  const pools = rig.pools();
  chk(
    '接受 birth/death/manual：error/collision/trigger 不建池；manual 保留为手动池',
    pools.length === 2 &&
      pools.some((p: any) => p.target === 'child' && p.trigger === 'birth') &&
      pools.some((p: any) => p.target === 'child' && p.trigger === 'manual'),
    `pools=${pools.map((p: any) => p.target + ':' + p.trigger).join(',')}`
  );
  chk(
    'resolver 自身保留 manual（结构合法，公开 API 可触发）',
    resolveSubEmitterBindings(rig.configs).some(
      (b: any) => b.binding.trigger === 'manual'
    )
  );
  rig.update(0.1);
  const manualPool = rig.pools().find((p: any) => p.trigger === 'manual');
  chk(
    'birth 有效绑定触发 1 次，manual 未调用前不自动触发',
    rig.pools().find((p: any) => p.trigger === 'birth').triggers === 1 &&
      manualPool.triggers === 0 &&
      rig.factoryCount === 1,
    `triggers=${rig.pools().map((p: any) => p.triggers)} factory=${
      rig.factoryCount
    }`
  );
  const manualFired = rig.parent.triggerManualSubEmitter(4);
  const manualPoolAfter = rig.pools().find((p: any) => p.trigger === 'manual');
  chk(
    'triggerManualSubEmitter(bindingIndex=4) 触发 manual 池 1 次并实例化子系统',
    manualFired === 1 &&
      manualPoolAfter.triggers === 1 &&
      rig.factoryCount === 2,
    `fired=${manualFired} triggers=${manualPoolAfter.triggers} factory=${rig.factoryCount}`
  );
}

/* ── ② 旧工程（无子发射器）逐位不变 ── */
{
  console.log('\n[2] 旧工程无 subEmitters 零回归');
  const mk = () =>
    makeBase('old', {
      emission: { rateOverTime: K(3), bursts: [{ time: 0, count: K(2) }] },
      velocity: { enabled: true, x: K(5), y: K(-2), speedModifier: 1 },
      startLifetime: K(2),
    });
  const cA = mk();
  const cB = mk();
  const aA = new ParticleAnimator(cA, new THREE.Texture());
  const aB = new ParticleAnimator(cB, new THREE.Texture());
  // B 调用 configureSubEmitters，但没有绑定
  aB.configureSubEmitters(
    { meshes: [cB] },
    (cfg: any) => new ParticleAnimator(cfg, new THREE.Texture())
  );
  for (let i = 0; i < 20; i++) {
    aA.update(0.05);
    aB.update(0.05);
  }
  chk(
    '无绑定的 configure 不产生池、不消耗 RNG ⇒ 快照逐位相同',
    JSON.stringify(aA.getSnapshot()) === JSON.stringify(aB.getSnapshot()) &&
      JSON.stringify(
        Array.from(aA.geometry.getAttribute('position').array as Float32Array)
      ) ===
        JSON.stringify(
          Array.from(aB.geometry.getAttribute('position').array as Float32Array)
        ) &&
      (aB as any).subPools.length === 0
  );
}

/* ── ③ birth/death 每颗粒子恰好一次 + 位置/z + 概率 ── */
{
  console.log('\n[3] birth/death 恰好一次、概率 0/1、位置/z');
  // birth: 4 颗粒子一次性 burst，prob 1 → 4 次；下一帧不重复
  const pB = makeBase('pb', {
    maxNumParticles: 10,
    position: { x: 100, y: 50, z: -500 },
    startSize: K(20),
    startSizeY: K(20),
    startColor: [0.5, 0.25, 1, 0.8],
    startRotation: K(0.3),
    startLifetime: K(10),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(4) }] },
    subEmitters: [{ target: 'spark', trigger: 'birth', inherit: 'nothing' }],
  });
  const spark = makeBase('spark', {
    subOnly: true,
    // 目标 config 自己的 position/z 不应覆盖“父系统 z”
    position: { x: -999, y: 888, z: -50 },
    maxNumParticles: 6,
    startSize: K(10),
    startSizeY: K(10),
    startLifetime: K(4),
    startColor: [1, 0.5, 0.5, 0.5],
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  });
  const rigB = buildRig([pB, spark]);
  rigB.update(0.1);
  const poolB = rigB.pools()[0];
  chk(
    'birth：4 颗粒子触发 4 次；再更新 2 帧不重复触发',
    poolB.triggers === 4 &&
      (() => {
        rigB.update(0.2);
        return rigB.pools()[0].triggers === 4;
      })(),
    `triggers=${rigB.pools()[0].triggers}`
  );
  const childB = rigB.created[0];
  chk(
    '子实例位置 = 父系统位置 + 父粒子位置 (0,0)，z = 父系统 z (−500) 而非目标 z (−50)',
    near(childB.mesh.position.x, 100) &&
      near(childB.mesh.position.y, 50) &&
      near(childB.mesh.position.z, -500),
    `pos=(${childB.mesh.position.x},${childB.mesh.position.y},${childB.mesh.position.z})`
  );
  chk(
    '子实例构造到父系统位置、带 autoplay:false / prewarm:false 与粒子数上限',
    rigB.createdCfgs[0].autoplay === false &&
      rigB.createdCfgs[0].prewarm === false &&
      rigB.createdCfgs[0].maxNumParticles === 6
  );
  chk(
    '池槽共 4 个上限；只创建 4 个实例（LRU 复用）',
    rigB.pools()[0].slots.length === 4 && rigB.factoryCount <= 4,
    `created=${rigB.factoryCount} slots=${rigB.pools()[0].slots.length}`
  );

  // probability 0 / 1
  const p0 = makeBase('pzero', {
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    subEmitters: [
      {
        target: 'spark',
        trigger: 'birth',
        inherit: 'nothing',
        probability: 0,
      },
    ],
  });
  const rig0 = buildRig([p0, makeBase('spark', { subOnly: true })]);
  rig0.update(0.1);
  chk(
    'probability 0：不触发、不创建实例',
    rig0.pools()[0].triggers === 0 &&
      rig0.pools()[0].skippedProbability === 1 &&
      rig0.factoryCount === 0,
    `triggers=${rig0.pools()[0].triggers} skipped=${
      rig0.pools()[0].skippedProbability
    }`
  );
  const p1 = makeBase('pone', {
    maxNumParticles: 10,
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(3) }] },
    subEmitters: [
      {
        target: 'spark',
        trigger: 'birth',
        inherit: 'nothing',
        probability: 1,
      },
    ],
  });
  const rig1 = buildRig([p1, makeBase('spark', { subOnly: true })]);
  rig1.update(0.1);
  chk(
    'probability 1：3 颗粒子触发 3 次',
    rig1.pools()[0].triggers === 3,
    `triggers=${rig1.pools()[0].triggers}`
  );
  // 确定性：同一份随机概率配置两次运行结果一致
  const makeProb = () =>
    makeBase('pprob', {
      maxNumParticles: 30,
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(20) }] },
      subEmitters: [
        {
          target: 'spark',
          trigger: 'birth',
          inherit: 'nothing',
          probability: 0.5,
        },
      ],
    });
  const runProb = () => {
    const r = buildRig([makeProb(), makeBase('spark', { subOnly: true })]);
    r.update(0.1);
    return r.pools()[0].triggers;
  };
  const prA = runProb();
  const prB = runProb();
  chk(
    'probability 0.5 用父系统确定性 RNG：两次运行触发次数一致',
    prA === prB && prA > 0,
    `run1=${prA} run2=${prB}`
  );

  // 死亡触发：普通寿命到期恰好一次
  const pD = makeBase('pdeath', {
    position: { x: 100, y: 50, z: -500 },
    startLifetime: K(1),
    velocity: { enabled: true, x: K(10), y: K(0), speedModifier: 1 },
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    subEmitters: [{ target: 'spark', trigger: 'death', inherit: 'nothing' }],
  });
  const rigD = buildRig([pD, makeBase('spark', { subOnly: true })]);
  rigD.update(0.1, 0.05); // t=0.1 birth
  const beforeDeath = rigD.pools()[0].triggers;
  rigD.update(1.2, 0.05); // 越过 t=1.0 death
  const afterDeath = rigD.pools()[0].triggers;
  rigD.update(0.5, 0.05); // 不应再触发
  chk(
    'death：存活时不触发，寿命到期触发恰好一次',
    beforeDeath === 0 &&
      afterDeath === 1 &&
      rigD.pools()[0].triggers === 1 &&
      rigD.parent.getSnapshot().count === 0,
    `before=${beforeDeath} after=${afterDeath} final=${
      rigD.pools()[0].triggers
    }`
  );
  const childD = rigD.created[0];
  chk(
    'death 时子实例位于父粒子死亡位置（父 mesh + p.x）且 z=父 z',
    near(childD.mesh.position.x, 100 + 10, 0.6) &&
      near(childD.mesh.position.y, 50) &&
      near(childD.mesh.position.z, -500),
    `pos=(${childD.mesh.position.x.toFixed(2)},${childD.mesh.position.y.toFixed(
      2
    )},${childD.mesh.position.z})`
  );

  // ring buffer 替换视为死亡：恰好一次/被替换粒子
  const pR = makeBase('pring', {
    maxNumParticles: 1,
    looping: true,
    cycleSec: 0.5,
    startLifetime: K(10),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    ringBufferMode: 1,
    subEmitters: [
      { target: 'spark', trigger: 'birth', inherit: 'nothing' },
      { target: 'spark', trigger: 'death', inherit: 'nothing' },
    ],
  });
  const rigR = buildRig([pR, makeBase('spark', { subOnly: true })]);
  rigR.update(1.2, 0.1); // t=0,0.5,1.0 burst ⇒ 3 births / 2 replaced deaths
  const prPools = rigR.pools();
  const birthPool = prPools.filter((p: any) => p.trigger === 'birth')[0];
  const deathPool = prPools.filter((p: any) => p.trigger === 'death')[0];
  chk(
    'ring-buffer 满员替换：birth 3 次 / death 2 次（每次替换触发一次）',
    birthPool.triggers === 3 && deathPool.triggers === 2,
    `birth=${birthPool.triggers} death=${deathPool.triggers}`
  );
}

/* ── ④ 继承位：size/color/rotation/lifetime/duration ── */
{
  console.log('\n[4] 继承位（size/color/rotation/lifetime；duration 忽略）');
  const p = makeBase('pinherit', {
    position: { x: 10, y: 20, z: -300 },
    startSize: K(20),
    startSizeY: K(20),
    sizeModule: {
      enabled: true,
      curve: MODE1(1, [
        [0, 2],
        [1, 4],
      ]),
      separateAxes: false,
    },
    startColor: [0.5, 0.25, 1, 0.8],
    startRotation: K(0.3),
    startLifetime: K(10),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    subEmitters: [
      {
        target: 'child',
        trigger: 'birth',
        inherit: ['size', 'color', 'rotation', 'lifetime', 'duration'],
      },
    ],
  });
  const child = makeBase('child', {
    subOnly: true,
    maxNumParticles: 4,
    startSize: K(10),
    startSizeY: K(10),
    startColor: [1, 0.5, 0.5, 0.5],
    startLifetime: K(4),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  });
  const rig = buildRig([p, child]);
  rig.update(0.1);
  const cAnim = rig.created[0];
  const cSnap = cAnim.getSnapshot().particles[0];
  const pSnap = rig.parent.getSnapshot().particles[0];
  chk(
    'inherit size：父当前有效尺寸 = 20×curve(0)=40，子 10×40 = 400',
    near(cSnap.size, 400) && near(pSnap.size, 40.4, 0.1),
    `child=${cSnap.size} parent=${pSnap.size}`
  );
  chk(
    'inherit color：startColor 逐通道相乘 [0.5,0.25,1,0.8] × [1,0.5,0.5,0.5]',
    near(cSnap.sc[0], 0.5) &&
      near(cSnap.sc[1], 0.125) &&
      near(cSnap.sc[2], 0.5) &&
      near(cSnap.sc[3], 0.4),
    `sc=${cSnap.sc.map((v: number) => +v.toFixed(3))}`
  );
  chk(
    'inherit rotation：子 rotDeg = 父 rotDeg（−0.3 rad ≈ −17.1887°）',
    near(cSnap.rotDeg, pSnap.rotDeg, 1e-3) &&
      near(cSnap.rotDeg, -17.188734, 1e-3),
    `child=${cSnap.rotDeg} parent=${pSnap.rotDeg}`
  );
  chk(
    'inherit lifetime（birth pr=0）：子寿命 = 4×1 = 4',
    near(cSnap.life, 4, 1e-4),
    `life=${cSnap.life}`
  );
  chk(
    'inherit duration 只影响 MainModule 曲线采样（子时钟/寿命仍按自身：age=0.1、life=4）',
    near(cSnap.age, 0.1, 1e-4),
    `age=${cSnap.age}`
  );
  // P3：Unity 2022.3 实测子发射器 MainModule 曲线按父粒子归一化寿命采样
  // （birth=0；InheritDuration 位未观察到额外行为）
  const pDur = makeBase('pdur', {
    cycleSec: 10,
    startLifetime: K(10),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    subEmitters: [
      { target: 'childDur', trigger: 'birth', inherit: ['duration'] },
    ],
  });
  const cDur = makeBase('childDur', {
    subOnly: true,
    maxNumParticles: 4,
    startSize: {
      mode: 1,
      a: 1,
      b: 0,
      keysA: [
        [0, 2],
        [1, 4],
      ],
      keysB: [],
    },
  });
  const rigDur = buildRig([pDur, cDur]);
  rigDur.update(0.1);
  const cDurSnap = rigDur.created[0].getSnapshot().particles[0];
  // 父 age/duration = 0.1/10 = 0.01；curve(0.01)=2+2*0.01=2.02（t=0 时会是 2.0）
  chk(
    'inherit duration：birth 触发按父粒子归一化寿命 pr=0 采样 ⇒ 2.0',
    near(cDurSnap.size, 2.0, 1e-4),
    `size=${cDurSnap.size}`
  );

  // 死亡触发 pr≈1：inherit lifetime 变短（0.05 下限）；size 取当前 SizeModule 末态
  const pD = makeBase('pinheritd', {
    position: { x: 10, y: 20, z: -300 },
    startSize: K(20),
    startSizeY: K(20),
    sizeModule: {
      enabled: true,
      curve: MODE1(1, [
        [0, 2],
        [1, 4],
      ]),
    },
    startLifetime: K(1),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    subEmitters: [
      {
        target: 'child',
        trigger: 'death',
        inherit: ['size', 'lifetime'],
      },
    ],
  });
  const rigD = buildRig([pD, child]);
  for (let i = 0; i < 200; i++) {
    rigD.parent.update(0.01);
    if (rigD.created.length > 0 && rigD.parent.getSnapshot().count === 0) {
      break;
    }
  }
  const dSnap = rigD.created[0].getSnapshot().particles[0];
  chk(
    'death + inherit lifetime：父到寿 pr=1 ⇒ 子寿命被压到下限 0.05',
    dSnap && near(dSnap.life, 0.05, 1e-4),
    dSnap ? `life=${dSnap.life}` : 'no child particle'
  );
  // 父 sizeModule 在 pr=1 时 = 4 ⇒ 父当前尺寸 80，子 10×80 = 800（不是按初始 20×10=200）
  chk(
    'inherit size 用当前 SizeModule 倍率（death pr=1: 10×(20×4)=800）',
    dSnap && near(dSnap.size, 800, 0.01),
    dSnap ? `size=${dSnap.size}` : 'no child particle'
  );
}

/* ── ⑤ 池上限、复用、instanceMaxNum 上限、detached 清理 ── */
{
  console.log('\n[5] 实例池上限 / LRU 复用 / instanceMaxNum / detached 清理');
  const p = makeBase('ppool', {
    maxNumParticles: 20,
    emission: { rateOverTime: K(10), bursts: [] },
    startLifetime: K(10),
    subEmitters: [
      {
        target: 'spark',
        trigger: 'birth',
        inherit: 'nothing',
        instances: 2,
        instanceMaxNum: 2,
      },
    ],
  });
  const spark = makeBase('spark', {
    subOnly: true,
    maxNumParticles: 10,
    startLifetime: K(10),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(5) }] },
  });
  const rig = buildRig([p, spark]);
  // 5 帧 × 1 颗/帧（rateOverTime=10 × 0.1） ⇒ 5 次 birth 触发
  rig.update(0.5, 0.1);
  const pool = rig.pools()[0];
  const liveChildParticles = rig.created.reduce(
    (n: number, a: any) => n + a.getSnapshot().count,
    0
  );
  chk(
    'instances=2：5 次触发只创建 2 个子实例；trigger 计数=5',
    rig.factoryCount === 2 && pool.slots.length === 2 && pool.triggers === 5,
    `created=${rig.factoryCount} triggers=${pool.triggers}`
  );
  chk(
    'instanceMaxNum=2：每个子实例 live 粒子 ≤2（目标 burst=5 被上限截断）',
    liveChildParticles <= 4 &&
      rig.created.every((a: any) => a.getSnapshot().count <= 2) &&
      rig.createdCfgs.every((c: any) => c.maxNumParticles === 2),
    `live=${liveChildParticles} counts=${rig.created
      .map((a: any) => a.getSnapshot().count)
      .join(',')}`
  );
  chk(
    'LRU 复用：槽位 seq 更新且空槽不超上限',
    pool.slots.every((s: any) => s.active) &&
      pool.slots.some((s: any) => s.seq === 5) &&
      new Set(pool.slots.map((s: any) => s.seq)).size === 2,
    `seq=${pool.slots.map((s: any) => s.seq).join(',')}`
  );

  // 复用即 reset：detached trail 不能残留
  const pReuse = makeBase('preuse', {
    maxNumParticles: 4,
    loop: false,
    cycleSec: 10,
    startLifetime: K(10),
    emission: {
      rateOverTime: K(0),
      bursts: [
        { time: 0, count: K(1) },
        { time: 1.5, count: K(1) },
      ],
    },
    subEmitters: [
      {
        target: 'trailChild',
        trigger: 'birth',
        inherit: 'nothing',
        instances: 1,
      },
    ],
  });
  const trailChild = makeBase('trailChild', {
    subOnly: true,
    startLifetime: K(0.2),
    startSize: K(0),
    startSpeed: K(0),
    velocity: { enabled: true, x: K(10), y: K(0), speedModifier: 1 },
    trail: makeTrailRuntime(),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  });
  const rig2 = buildRig([pReuse, trailChild]);
  rig2.update(0.3, 0.05); // 子粒子死亡 → detached trail
  const childAnim = rig2.created[0];
  chk(
    '复用前：子粒子死亡后留下 detached 轨迹',
    childAnim.getSnapshot().count === 0 &&
      (childAnim as any).detachedTrails.length === 1,
    `count=${childAnim.getSnapshot().count} det=${
      (childAnim as any).detachedTrails.length
    }`
  );
  rig2.update(1.2, 0.05); // t=1.5 第二颗父粒子 → 复用唯一槽位
  chk(
    '复用槽位：restart(false) 清空旧 detached 轨迹并重新发射新粒子',
    rig2.factoryCount === 1 &&
      (childAnim as any).detachedTrails.length === 0 &&
      childAnim.getSnapshot().count === 1 &&
      rig2.pools()[0].triggers === 2,
    `created=${rig2.factoryCount} det=${
      (childAnim as any).detachedTrails.length
    } count=${childAnim.getSnapshot().count} trig=${rig2.pools()[0].triggers}`
  );
}

/* ── ⑥ clear/restart 清理子实例且不触发 death ── */
{
  console.log(
    '\n[6] clear()/restart() 清理子实例（含 detached）且不触发 death'
  );
  const p = makeBase('pclear', {
    startLifetime: K(10),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    subEmitters: [
      { target: 'spark', trigger: 'birth', inherit: 'nothing' },
      { target: 'spark', trigger: 'death', inherit: 'nothing' },
    ],
  });
  const spark = makeBase('spark', {
    subOnly: true,
    startLifetime: K(0.2),
    startSize: K(0),
    startSpeed: K(0),
    velocity: { enabled: true, x: K(10), y: K(0), speedModifier: 1 },
    trail: makeTrailRuntime(),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  });
  const rig = buildRig([p, spark]);
  rig.update(0.3, 0.1); // birth → 子粒子死亡留 detached
  const childAnim = rig.created[0];
  const before = rig.pools().map((x: any) => x.triggers);
  const hadDetached = (childAnim as any).detachedTrails.length;
  rig.parent.clear();
  const afterClear = rig.pools().map((x: any) => x.triggers);
  chk(
    'clear()：子实例粒子/detached 清空、顶点 0；death 计数不变',
    hadDetached === 1 &&
      childAnim.getSnapshot().count === 0 &&
      (childAnim as any).detachedTrails.length === 0 &&
      childAnim.geometry.drawRange.count === 0 &&
      JSON.stringify(before) === JSON.stringify(afterClear),
    `det=${hadDetached}→${
      (childAnim as any).detachedTrails.length
    } trig=${before}→${afterClear}`
  );
  // restart: 再触发后清空
  rig.parent.restart(false);
  rig.update(0.3, 0.1);
  const beforeR = rig.pools().map((x: any) => x.triggers);
  rig.parent.restart(false);
  const afterR = rig.pools().map((x: any) => x.triggers);
  chk(
    'restart()：同样清空子实例且不触发 death',
    childAnim.getSnapshot().count === 0 &&
      (childAnim as any).detachedTrails.length === 0 &&
      JSON.stringify(beforeR) === JSON.stringify(afterR),
    `trig=${beforeR}→${afterR} count=${childAnim.getSnapshot().count}`
  );
}

/* ── ⑦ 嵌套 birth/death、DAG 环边不执行、深度/预算守卫 ── */
{
  console.log('\n[7] 嵌套 birth/death、环边、深度与预算守卫');
  // 环：a→b, b→a；resolver 保留 a→b、剔除 b→a
  const a = makeBase('cycA', {
    maxNumParticles: 2,
    startLifetime: K(10),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    subEmitters: [{ target: 'cycB', trigger: 'birth', inherit: 'nothing' }],
  });
  const b = makeBase('cycB', {
    maxNumParticles: 2,
    startLifetime: K(10),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    subEmitters: [{ target: 'cycA', trigger: 'birth', inherit: 'nothing' }],
  });
  const rigCycle = buildRig([a, b]);
  rigCycle.update(0.1, 0.1);
  chk(
    '环配置：a→b 保留执行一次，b→a 被 resolver 剔除（不递归成环）',
    rigCycle.pools('cycA')[0].triggers === 1 &&
      rigCycle.pools('cycB').length === 0 &&
      rigCycle.factoryCount === 1,
    `a=${rigCycle.pools('cycA')[0]?.triggers} bPools=${
      rigCycle.pools('cycB').length
    }`
  );

  // 嵌套：A birth → B ; B birth → C（同一帧递归推进）
  const A = makeBase('nA', {
    startLifetime: K(10),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    subEmitters: [{ target: 'nB', trigger: 'birth', inherit: 'nothing' }],
  });
  const B = makeBase('nB', {
    startLifetime: K(10),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    subEmitters: [{ target: 'nC', trigger: 'birth', inherit: 'nothing' }],
  });
  const C = makeBase('nC', {
    subOnly: true,
    startLifetime: K(10),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  });
  const rigN = buildRig([A, B, C]);
  rigN.update(0.1, 0.1);
  const nCreated = rigN.created;
  const cAnim = nCreated.find((x: any) => x.cfg.name === 'nC');
  const bAnim = nCreated.find((x: any) => x.cfg.name === 'nB');
  chk(
    '嵌套 birth：A 更新一帧后 B 与 C 子实例都在同一帧被推进（C 已有 1 颗粒子）',
    !!bAnim &&
      !!cAnim &&
      bAnim.getSnapshot().count === 1 &&
      cAnim.getSnapshot().count === 1 &&
      rigN.pools('nA')[0].triggers === 1 &&
      bAnim.getSubEmitterSnapshot().pools[0].triggers === 1,
    `B=${bAnim && bAnim.getSnapshot().count} C=${
      cAnim && cAnim.getSnapshot().count
    }`
  );

  // 嵌套 death：A death → B ; B death → C
  const dA = makeBase('dA', {
    startLifetime: K(1),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    subEmitters: [{ target: 'dB', trigger: 'death', inherit: 'nothing' }],
  });
  const dB = makeBase('dB', {
    startLifetime: K(0.5),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    subEmitters: [{ target: 'dC', trigger: 'death', inherit: 'nothing' }],
  });
  const dC = makeBase('dC', {
    subOnly: true,
    startLifetime: K(10),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  });
  const rigND = buildRig([dA, dB, dC]);
  rigND.update(1.2, 0.05); // A death 越过 t=1.0；B 被激活后需要 0.5s 死亡
  rigND.update(0.6, 0.05); // B 自然到寿 → death → C
  const dbProp = rigND.created.find((x: any) => x.cfg.name === 'dB');
  const dcProp = rigND.created.find((x: any) => x.cfg.name === 'dC');
  chk(
    '嵌套 death：A 到寿触发 B；B 到寿触发 C（每次恰好一次）',
    !!dbProp &&
      !!dcProp &&
      rigND.pools('dA')[0].triggers === 1 &&
      dbProp.getSubEmitterSnapshot().pools[0].triggers === 1 &&
      dcProp.getSubEmitterSnapshot().pools.length === 0,
    `dA=${rigND.pools('dA')[0].triggers} dB=${
      dbProp && dbProp.getSubEmitterSnapshot().pools[0]?.triggers
    }`
  );

  // 深度守卫：10 级链（birth），超过 SUB_EMITTER_MAX_DEPTH 的链尾不激活
  const depthMeshes: any[] = [];
  for (let i = 0; i < 10; i++) {
    depthMeshes.push(
      makeBase('depth' + i, {
        startLifetime: K(100),
        emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
        ...(i < 9
          ? {
              subEmitters: [
                {
                  target: 'depth' + (i + 1),
                  trigger: 'birth',
                  inherit: 'nothing',
                },
              ],
            }
          : {}),
      })
    );
  }
  const rigDepth = buildRig(depthMeshes);
  rigDepth.update(0.05, 0.05);
  const depth8Anim = rigDepth.created.find((x: any) => x.cfg.name === 'depth8');
  const depth9Anim = rigDepth.created.find((x: any) => x.cfg.name === 'depth9');
  const deepest = depth8Anim && depth8Anim.getSubEmitterSnapshot().pools[0];
  chk(
    '深度守卫：10 级 DAG 链在 MAX_DEPTH=8 处截断（depth8 有 skippedDepth，depth9 未激活）',
    SUB_EMITTER_MAX_DEPTH === 8 &&
      rigDepth.pools('depth0')[0].triggers === 1 &&
      !!depth8Anim &&
      !!deepest &&
      deepest.triggers === 0 &&
      deepest.skippedDepth === 1 &&
      !depth9Anim,
    `created=${rigDepth.created.map((x: any) => x.cfg.name).join(',')} depth8=${
      deepest ? deepest.skippedDepth : 'none'
    } depth9=${!!depth9Anim}`
  );
  // 单帧预算：burst 300 颗粒子 × birth 绑定 → 256 触发 / 44 跳过
  const pBudget = makeBase('pbudget', {
    maxNumParticles: 300,
    startLifetime: K(100),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(300) }] },
    subEmitters: [
      {
        target: 'budgetChild',
        trigger: 'birth',
        inherit: 'nothing',
        instances: 4,
      },
    ],
  });
  const budgetChild = makeBase('budgetChild', {
    subOnly: true,
    startLifetime: K(100),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  });
  const rigBudget = buildRig([pBudget, budgetChild]);
  rigBudget.update(0.05, 0.05);
  const bPool = rigBudget.pools()[0];
  chk(
    '单帧预算=256：300 次 birth 事件中只触发 256 次，44 次计入 skippedBudget',
    SUB_EMITTER_SPAWN_BUDGET === 256 &&
      bPool.triggers === 256 &&
      bPool.skippedBudget === 44,
    `triggers=${bPool.triggers} skipped=${bPool.skippedBudget}`
  );
}

/* ── ⑧ subOnly 模板：不独立发射/不进普通回调，但父发射器与动作引用可用 ── */
{
  console.log('\n[8] subOnly 模板抑制与动作引用');
  const indexSrc = fs.readFileSync(path.join(ROOT, 'src', 'index.ts'), 'utf8');
  chk(
    'index.ts 对 subOnly 跳过顶层粒子创建 / 不加入 meshUpdateCallbacks',
    /meshConfig\.subOnly === true/.test(indexSrc) &&
      /if \(meshConfig\.subOnly === true\)/.test(indexSrc)
  );
  chk(
    'index.ts 仅当 actionEffects/事件级 particles 引用 subOnly 时建动作驱动实例，且用独立列表更新',
    /actionReferencedNames\.has\(meshConfig\.name\)/.test(indexSrc) &&
      /actionOnlyAnimators\.push/.test(indexSrc) &&
      /actionOnlyAnimators\.forEach/.test(indexSrc)
  );
  // 模板作为子实例仍可发射（subOnly 只抑制独立顶层实例）
  const p = makeBase('ptmpl', {
    startLifetime: K(10),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    subEmitters: [{ target: 'tmpl', trigger: 'birth', inherit: 'nothing' }],
  });
  const tmpl = makeBase('tmpl', {
    subOnly: true,
    startLifetime: K(10),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  });
  const rig = buildRig([p, tmpl]);
  rig.update(0.1);
  chk(
    'subOnly:true 目标作为子实例模板：父触发后照常发射 1 颗粒子',
    rig.factoryCount === 1 &&
      rig.created[0].getSnapshot().count === 1 &&
      rig.created[0].cfg.name === 'tmpl',
    `created=${rig.factoryCount} count=${rig.created[0]?.getSnapshot().count}`
  );
}

/* ── ⑨ 子系统从帧内触发点推进到帧末，不吃触发前的时间 ── */
{
  console.log('\n[9] 子系统帧内触发时刻与剩余 dt');
  const parent = makeBase('pframebirth', {
    startLifetime: K(10),
    emission: {
      rateOverTime: K(0),
      bursts: [{ time: 0.05, count: K(1) }],
    },
    subEmitters: [
      { target: 'frameChild', trigger: 'birth', inherit: 'nothing' },
    ],
  });
  const child = makeBase('frameChild', {
    subOnly: true,
    startLifetime: K(10),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
  });
  const rigBirth = buildRig([parent, child]);
  rigBirth.update(0.1, 0.1);
  const birthSnap = rigBirth.created[0].getSnapshot();
  chk(
    'birth 在 t=0.05：子系统只推进 0.05s 到帧末',
    birthSnap.count === 1 &&
      near(birthSnap.systemTime, 0.05) &&
      near(birthSnap.particles[0].age, 0.05),
    `systemTime=${birthSnap.systemTime} age=${birthSnap.particles[0]?.age}`
  );

  const dyingParent = makeBase('pframedeath', {
    startLifetime: K(0.05),
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    subEmitters: [
      { target: 'frameChild', trigger: 'death', inherit: 'nothing' },
    ],
  });
  const rigDeath = buildRig([dyingParent, child]);
  rigDeath.parent.update(0.01);
  rigDeath.parent.update(0.1);
  const deathSnap = rigDeath.created[0].getSnapshot();
  chk(
    'death 在 t=0.05：子系统只推进死亡后的 0.06s（本例本帧剩余 0.06s）',
    deathSnap.count === 1 &&
      near(deathSnap.systemTime, 0.06) &&
      near(deathSnap.particles[0].age, 0.06),
    `systemTime=${deathSnap.systemTime} age=${deathSnap.particles[0]?.age}`
  );
}

console.log('\n──────────────────────────────────────────────────────────────');
console.log(`结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) {
  process.exitCode = 1;
}
