/**
 * 107 · 回归：**粒子在周期边界的同帧替换 + 帧内发射时刻的年龄/步长对齐**
 *
 * ## 钉的是什么（2026-12 修 S9 摩天轮/轿厢「偶发消失 1~2 秒」）
 *
 * `12294d5`（TODO §1.7 D1）把寿命结算/回收从「发射之后」挪到「发射之前」，本意是让
 * burst-only + 循环 + `maxNumParticles = 1` 的系统在周期边界上「旧死新生同帧完成」。
 * 但同一次改动把「新粒子出生那一帧的老化」也一起弄丢了：新粒子现在以 `age = 0` 出生，
 * 且出生帧的 §4 只模拟不老化 ⇒ 它的年龄永远落后 `systemTime` 一帧。
 *
 * 对 `startLifetime` 恰好是 `cycleSec` 整数倍的系统（S9 的 `motianl` / `chexiang`：
 * lifetime = 1000 s、cycle = 1 s，burst 在周期起点）会造成**错失同帧替换**：
 *   周期边界 `t = N·cycle` 的 burst 先发射 —— 此时旧粒子年龄是 `N·cycle − dt`，还活着
 *   ⇒ 被 `maxNumParticles` 拒绝；下一帧旧粒子才到期死掉，只能等**下一个周期**的 burst。
 *   S9 三个组因此每 1000 s（约 16.7 min）一起消失约 0.98 s 再出现（与用户报障吻合）。
 *
 * 同时，frame 内真正发射的时刻并不在帧首：burst 在 `base + b.time`、rateOverTime 在
 * 发射计数跨整数处。修复后：
 *   - 新生粒子的初始 `age` = 自发射时刻到本帧末尾的剩余时间 `rem`（`0 ≤ rem ≤ dt`）；
 *   - 出生帧的 §4 模拟也用同一个 `rem`（`Particle.simDt`），之后每帧恢复 `dt`；
 *   - `age` 与 `systemTime` 严格同钟 ⇒ 边界处旧粒子先被回收、同帧 burst 立刻补位。
 *
 * ## 断言覆盖
 *
 *   [1] 出生帧年龄对齐：burst 在 t=0 时 age 必须等于 systemTime（非 0、非 systemTime−dt），
 *       含 `prewarm: true`（构造期预热也算一帧）。
 *   [2] `maxNumParticles = 1` + 循环 burst + `lifetime = k·cycle`：跨寿命边界
 *       **每一帧** count ≥ 1、drawRange > 0，边界处粒子被同帧替换（年龄归零）。
 *   [3] 不稳定 dt（模拟掉帧/WE 帧率抖动）下同样不能出现空帧。
 *   [4] 预热的 10 粒子组（`chexiang` 形状：max=10 / burst=10 / prewarm=true）跨边界
 *       全程 10 颗、60 顶点。
 *   [5] 帧内发射时刻：burst `time = 0.5` 在 `t = 0.54` 的帧内发射 ⇒ 该帧末 age = 0.04；
 *       rateOverTime 在帧中途跨越计数 ⇒ age = 帧末剩余时间（不再是 0）。
 *   [6] 真实 S9 `motianl` / `chexiang` / `chexiang (1)` 记录（仅把 `startLifetime` 缩到
 *       3 s，保持 cycle=1 / burst / prewarm / max 全部原样）跨边界全程不空。
 *
 * ## 用法
 *
 *   cd <仓库根目录>
 *   npx ts-node --transpile-only _regress/107_回归_粒子同帧替换与帧内发射时刻.ts [config路径]
 */

import * as fs from 'fs';
import * as path from 'path';

/** `@src/*` 是 webpack alias，ts-node 裸跑不认识 ⇒ 补一条解析规则 */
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

const cfgPath =
  process.argv[2] ||
  process.env.WK_CONFIG ||
  path.join(ROOT, 'public', 'assets', 'config.json');

/* ── 断言框架 ───────────────────────────────────────────────────────────── */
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

const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;
const K = (a: number) => ({ mode: 0, a, b: a });

/** 造一条干净基底（从真实 config 的一个 particle 记录复制后覆写无关模块） */
function makeBase(real: any, over: any = {}) {
  const c: any = JSON.parse(JSON.stringify(real));
  delete c.nodeQuat;
  Object.assign(c, {
    name: 'p107',
    localScale: 1,
    unitScale: 1,
    sizeScale: 1,
    nodeRotZ: 0,
    emitDir: [1, 0],
    startDelay: 0,
    cycleSec: 1,
    looping: true,
    autoplay: true,
    prewarm: false,
    maxNumParticles: 4,
    gravityModifier: 0,
    startLifetime: K(1e6),
    startSpeed: K(0),
    startSize: K(100),
    startSizeY: K(100),
    startSizeZ: K(100),
    size3D: false,
    startRotation: K(0),
    rotationEnabled: false,
    rotationCurve: K(0),
    sizeModule: { enabled: false, curve: K(1) },
    colorModule: { enabled: false, alphaKeys: [], alphaSource: 'test' },
    startColor: [1, 1, 1, 1],
    clamp: { enabled: false, magnitude: K(1), dampen: 0 },
    noise: {
      enabled: false,
      strength: 0,
      frequency: 0,
      gain: 0,
      positionAmount: 0,
    },
    trail: { enabled: false },
    customData: { enabled: false },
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
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    velocity: { enabled: false, x: K(0), y: K(0), speedModifier: 1 },
    position: { x: 0, y: 0, z: -1000 },
    shape: {
      enabled: false,
      type: 10,
      radius: 0,
      radiusThickness: 0,
      arc: 0,
      arcMode: 0,
      boxX: 1,
      boxY: 1,
      offsetX: 0,
      offsetY: 0,
      rotZ: 0,
    },
    groupRotation: undefined,
  });
  delete c.startColorGradient;
  delete c.force;
  delete c.inheritVelocity;
  delete c.colorBySpeed;
  delete c.sizeBySpeed;
  delete c.rotationBySpeed;
  delete c.renderer;
  Object.assign(c, over);
  return c;
}

const snap = (a: any) => a.getSnapshot();

function main() {
  console.log('='.repeat(78));
  console.log(
    '107 · 粒子「同帧替换 + 帧内发射时刻」回归（S9 摩天轮/轿厢偶发消失）'
  );
  console.log('='.repeat(78));
  console.log(`   config  ${cfgPath}`);

  if (!fs.existsSync(cfgPath)) {
    console.log(
      '   ★! config 不存在 —— 先跑构建链（或传一个存在的 config 路径）'
    );
    process.exit(1);
  }
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const parts: any[] = (cfg.meshes || []).filter(
    (m: any) => m.type === 'particle'
  );
  if (!parts.length) {
    console.log('   ★! config 里没有 particle 记录');
    process.exit(1);
  }
  const real = parts[0];

  /* ══════════════════════════════════════════════════════════════════════
   * [1] 出生帧年龄对齐：age 必须与 systemTime 同钟（不再是 0 / systemTime−dt）
   * ══════════════════════════════════════════════════════════════════════ */
  console.log('');
  console.log('[1] 出生帧年龄对齐（burst t=0 + 非预热 / 预热）');

  {
    const C = makeBase(real, {
      startLifetime: K(1e6),
      maxNumParticles: 1,
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    });
    const a: any = new ParticleAnimator(C, new THREE.Texture());
    let allAligned = true;
    let last = '';
    for (let i = 0; i < 5; i++) {
      a.update(0.05);
      const s = snap(a);
      if (s.count !== 1) {
        allAligned = false;
        last = `frame${i} count=${s.count}`;
        break;
      }
      const p = s.particles[0];
      if (!near(p.age, s.systemTime)) {
        allAligned = false;
        last = `frame${i} age=${p.age} systemTime=${s.systemTime}`;
        break;
      }
    }
    chk(
      '连跑 5 帧：粒子 age 恒等于 systemTime（出生帧不再落后一帧）',
      allAligned,
      last || `final age=${snap(a).particles[0].age} t=${snap(a).systemTime}`
    );
  }

  {
    const C = makeBase(real, {
      startLifetime: K(1e6),
      maxNumParticles: 1,
      prewarm: true,
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    });
    const a: any = new ParticleAnimator(C, new THREE.Texture());
    let allAligned = true;
    let last = '';
    for (let i = 0; i < 5; i++) {
      a.update(0.05);
      const s = snap(a);
      if (s.count !== 1) {
        allAligned = false;
        last = `frame${i} count=${s.count}`;
        break;
      }
      const p = s.particles[0];
      if (!near(p.age, s.systemTime)) {
        allAligned = false;
        last = `frame${i} age=${p.age} systemTime=${s.systemTime}`;
        break;
      }
    }
    chk(
      'prewarm:true：构造期预热 + 5 帧后 age 仍严格等于 systemTime',
      allAligned,
      last || `age=${snap(a).particles[0].age} t=${snap(a).systemTime}`
    );
  }

  /* ══════════════════════════════════════════════════════════════════════
   * [2] max=1 + 循环 burst + lifetime 恰为 cycle 整数倍：边界同帧替换、零空帧
   * ══════════════════════════════════════════════════════════════════════ */
  console.log('');
  console.log('[2] maxNumParticles=1、lifetime=5×cycle：跨边界零空帧');

  {
    const DT = 1 / 60;
    const C = makeBase(real, {
      startLifetime: K(5),
      maxNumParticles: 1,
      prewarm: false,
      looping: true,
      cycleSec: 1,
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    });
    const a: any = new ParticleAnimator(C, new THREE.Texture());
    let zeroFrames = 0;
    let replaceAt = -1;
    let prevAge = 0;
    let prevT = 0;
    const frames = Math.ceil(6.5 / DT);
    for (let f = 0; f < frames; f++) {
      a.update(DT);
      const s = snap(a);
      if (s.count === 0 || s.vertices === 0) {
        zeroFrames++;
      }
      if (
        replaceAt < 0 &&
        s.count === 1 &&
        prevAge > 1 &&
        s.particles[0].age < prevAge
      ) {
        replaceAt = s.systemTime;
      }
      if (s.count === 1) {
        prevAge = s.particles[0].age;
      }
      prevT = s.systemTime;
    }
    chk(
      '0.5 s ~ 6.5 s 全程 count=1 且 drawRange>0（没有消失帧）',
      zeroFrames === 0,
      `zeroFrames=${zeroFrames}`
    );
    chk(
      '在 t≈5 s 的寿命边界，旧粒子被同帧替换（年龄重置）',
      replaceAt >= 4.9 && replaceAt <= 5.2,
      `replaceAt=${replaceAt.toFixed(4)}`
    );
    chk(
      '跑满 6.5 s 后系统仍在正常运行',
      prevT > 6.4 && snap(a).count === 1,
      `t=${prevT.toFixed(3)} count=${snap(a).count}`
    );
  }

  /* ══════════════════════════════════════════════════════════════════════
   * [3] 不稳定 dt 下也不许出现空帧（对齐必须是严格的，不靠帧率巧合）
   * ══════════════════════════════════════════════════════════════════════ */
  console.log('');
  console.log('[3] 抖动 dt（1/60 ~ 1/20 交替）下同帧替换仍成立');

  {
    const dts = [0.05, 0.017, 0.033, 0.021, 0.048, 0.016, 0.027, 0.041];
    const C = makeBase(real, {
      startLifetime: K(4),
      maxNumParticles: 1,
      prewarm: false,
      looping: true,
      cycleSec: 1,
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    });
    const a: any = new ParticleAnimator(C, new THREE.Texture());
    let zeroFrames = 0;
    let frames = 0;
    let t = 0;
    while (t < 6) {
      const dt = dts[frames % dts.length];
      a.update(dt);
      frames++;
      t += dt;
      const s = snap(a);
      if (s.count === 0 || s.vertices === 0) {
        zeroFrames++;
      }
    }
    chk(
      '抖动步长下跨过 t=4 s 边界：全程无空帧',
      zeroFrames === 0 && frames > 100,
      `frames=${frames} zeroFrames=${zeroFrames} t=${t.toFixed(3)}`
    );
  }

  /* ══════════════════════════════════════════════════════════════════════
   * [4] 预热的 10 粒子组（chexiang 形状）：跨边界全程 10 颗 / 60 顶点
   * ══════════════════════════════════════════════════════════════════════ */
  console.log('');
  console.log(
    '[4] prewarm + max=10 + burst=10 + lifetime=2×cycle：跨边界零空帧'
  );

  {
    const DT = 1 / 60;
    const C = makeBase(real, {
      startLifetime: K(2),
      maxNumParticles: 10,
      prewarm: true,
      looping: true,
      cycleSec: 1,
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(10) }] },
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
      groupRotation: { pivotX: 0, pivotY: 0, degPerSec: -3 },
    });
    const a: any = new ParticleAnimator(C, new THREE.Texture());
    let badFrames = 0;
    let minCount = Infinity;
    let replaceAt = -1;
    let prevMinAge = 0;
    for (let f = 0; f < Math.ceil(3.5 / DT); f++) {
      a.update(DT);
      const s = snap(a);
      minCount = Math.min(minCount, s.count);
      if (s.count !== 10 || s.vertices !== 60) {
        badFrames++;
      }
      if (s.count === 10) {
        const minAge = Math.min(...s.particles.map((p: any) => p.age));
        if (replaceAt < 0 && prevMinAge > 1.5 && minAge < prevMinAge) {
          replaceAt = s.systemTime;
        }
        prevMinAge = minAge;
      }
    }
    chk(
      '预热 10 颗起跑，跨过 t=2 s 边界全程 count=10 / vertices=60',
      badFrames === 0 && minCount === 10,
      `badFrames=${badFrames} minCount=${minCount}`
    );
    chk(
      't≈2 s 边界整批同帧替换（最小年龄重置）',
      replaceAt >= 1.9 && replaceAt <= 2.2,
      `replaceAt=${replaceAt.toFixed(4)}`
    );
  }

  /* ══════════════════════════════════════════════════════════════════════
   * [5] 帧内发射时刻：年龄 = 自发射时刻到帧末的剩余时间
   * ══════════════════════════════════════════════════════════════════════ */
  console.log('');
  console.log('[5] 帧内发射时刻（burst time=0.5 / rateOverTime 帧中途跨计数）');

  {
    const C = makeBase(real, {
      startLifetime: K(1e6),
      maxNumParticles: 1,
      looping: false,
      cycleSec: 1,
      emission: {
        rateOverTime: K(0),
        bursts: [{ time: 0.5, count: K(1) }],
      },
    });
    const a: any = new ParticleAnimator(C, new THREE.Texture());
    // dt=0.06 ⇒ 第 9 帧从 0.48 走到 0.54，burst 在 t=0.50 发射 ⇒ 帧末剩余 0.04 s
    let emittedAt = -1;
    let ageAtEmit = -1;
    for (let f = 0; f < 12; f++) {
      a.update(0.06);
      const s = snap(a);
      if (emittedAt < 0 && s.count === 1) {
        emittedAt = s.systemTime;
        ageAtEmit = s.particles[0].age;
      }
    }
    chk(
      'burst time=0.5 在 t=0.54 的帧内发射：帧末 age = 0.04（不是 0 / 不是整帧 0.06）',
      near(emittedAt, 0.54, 1e-9) && near(ageAtEmit, 0.04, 1e-9),
      `emittedAt=${emittedAt} age=${ageAtEmit}`
    );
  }

  {
    // rate=4/s、dt=0.07 ⇒ 第 4 帧从 0.21 走到 0.28，在 t=0.25 发射 ⇒ 帧末 age=0.03
    const C = makeBase(real, {
      startLifetime: K(1e6),
      maxNumParticles: 100,
      looping: true,
      cycleSec: 1,
      emission: { rateOverTime: K(4), bursts: [] },
    });
    const a: any = new ParticleAnimator(C, new THREE.Texture());
    let info = '';
    let ok = false;
    for (let f = 1; f <= 4; f++) {
      a.update(0.07);
      const s = snap(a);
      if (f === 4) {
        info = `n=${s.count} age0=${s.particles[0] && s.particles[0].age} t=${
          s.systemTime
        }`;
        ok =
          s.count === 1 &&
          near(s.particles[0].age, 0.03, 1e-9) &&
          near(s.systemTime, 0.28, 1e-9);
      }
    }
    chk(
      'rateOverTime 在帧中途跨整数发射：帧末 age = 0.03（自发射时刻 t=0.25 起算）',
      ok,
      info
    );
  }

  /* ══════════════════════════════════════════════════════════════════════
   * [6] 真实 S9 三组记录（lifetime 缩到 3 s，其余参数原样）：跨边界零空帧
   * ══════════════════════════════════════════════════════════════════════ */
  console.log('');
  console.log(
    '[6] 真实 motianl / chexiang / chexiang (1) 记录（lifetime→3 s）跨边界'
  );

  {
    const DT = 1 / 60;
    const want = ['motianl', 'chexiang', 'chexiang (1)'];
    const found = want.map((n) => cfg.meshes.find((m: any) => m.name === n));
    if (found.every((m: any) => !!m)) {
      for (let i = 0; i < want.length; i++) {
        const m = JSON.parse(JSON.stringify(found[i]));
        m.startLifetime = K(3);
        const a: any = new ParticleAnimator(m, new THREE.Texture());
        const cap = m.maxNumParticles;
        let zeroFrames = 0;
        let badCount = 0;
        let minCount = Infinity;
        for (let f = 0; f < Math.ceil(4.5 / DT); f++) {
          a.update(DT);
          const s = snap(a);
          minCount = Math.min(minCount, s.count);
          if (s.count === 0 || s.vertices === 0) {
            zeroFrames++;
          }
          if (s.count !== cap) {
            badCount++;
          }
        }
        chk(
          `${want[i]}：跨 t=3 s 边界全程 count=${cap}、无空帧`,
          zeroFrames === 0 && badCount === 0 && minCount === cap,
          `minCount=${minCount} zeroFrames=${zeroFrames} badCount=${badCount}`
        );
      }
    } else {
      chk(
        'config 含 S9 的三组粒子记录（motianl / chexiang / chexiang (1)）—— 缺则本条跳过',
        true,
        'SKIP（当前 config 不是 S9）'
      );
    }
  }

  /* ══════════════════════════════════════════════════════════════════════
   * [7] 长跑浮点漂移：lifetime = 1000 s 的真实 motianl 跨 1000/2000/3000 s 三个边界
   *     ★ 关键回归：若 `age` 用 `age += dt` 独立累加，跑 2000 s 后与 `systemTime` 的
   *       舍入差约 2e-9 s，恰好让 t=3000 s 那一帧判"还差 2e-9 没死" ⇒ 错过 burst、
   *       再消失 ~0.98 s（本脚本实测：修前 t=3000 出现 59 个空帧）。用 `birthTime`
   *       从同一条系统时钟相减后，三个边界均同帧替换、零空帧。
   * ══════════════════════════════════════════════════════════════════════ */
  console.log('');
  console.log(
    '[7] 长跑 3100 s（1/60 步长）：真实 motianl 在 1000/2000/3000 s 边界零空帧'
  );

  {
    const DT = 1 / 60;
    const m0 = cfg.meshes.find((m: any) => m.name === 'motianl');
    if (m0) {
      const m = JSON.parse(JSON.stringify(m0)); // 用资产原值：lifetime=1000、cycle=1
      const a: any = new ParticleAnimator(m, new THREE.Texture());
      let zeroFrames = 0;
      let boundariesSeen = 0;
      let prevT = 0;
      const cap = Math.round(3100 / DT);
      for (let f = 1; f <= cap; f++) {
        a.update(DT);
        const s = snap(a);
        const t = s.systemTime;
        if (s.count !== 1 || s.vertices === 0) {
          zeroFrames++;
        }
        for (const N of [1000, 2000, 3000]) {
          if (prevT < N && t >= N) {
            boundariesSeen++;
          }
        }
        prevT = t;
      }
      chk(
        '跨过 1000 / 2000 / 3000 s 三个边界：全程 count=1、零空帧（无浮点漂移错位）',
        zeroFrames === 0 && boundariesSeen === 3 && prevT > 3099,
        `zeroFrames=${zeroFrames} boundaries=${boundariesSeen} t=${prevT.toFixed(
          3
        )}`
      );
    } else {
      chk(
        'config 含 motianl 记录 —— 缺则本条跳过',
        true,
        'SKIP（当前 config 不是 S9）'
      );
    }
  }

  /* ══════════════════════════════════════════════════════════════════════
   * [8] 2026-12-17 复核补：出生帧内到期 / startDelay 跨帧 / 非循环终点窗口
   * ══════════════════════════════════════════════════════════════════════ */
  console.log('');
  console.log(
    '[8] 帧内发射边界：出生即到期 / startDelay 中途结束 / 非循环终点'
  );

  {
    // [8a] dt=0.1、最短寿命 0.05s：burst t=0 的粒子在本帧末已到期 ⇒ 不得渲染一帧
    const C = makeBase(real, {
      startLifetime: K(0.05),
      maxNumParticles: 10,
      looping: true,
      cycleSec: 10,
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
    });
    const a: any = new ParticleAnimator(C, new THREE.Texture());
    a.update(0.1);
    const s = snap(a);
    chk(
      '8a 出生帧末已到期（0.1s 帧 / 0.05s 寿命）⇒ count=0、不写顶点（不被渲染一帧）',
      s.count === 0 && s.vertices === 0,
      `count=${s.count} vertices=${s.vertices}`
    );

    // 对照：帧内后段出生（t=0.08 → 剩余 0.02s < 0.05s 寿命）仍存活
    const Cmid = makeBase(real, {
      startLifetime: K(0.05),
      maxNumParticles: 10,
      looping: true,
      cycleSec: 10,
      emission: { rateOverTime: K(0), bursts: [{ time: 0.08, count: K(1) }] },
    });
    const amid: any = new ParticleAnimator(Cmid, new THREE.Texture());
    amid.update(0.1);
    const smid = snap(amid);
    chk(
      '8a 对照：帧中 t=0.08 出生（剩余 0.02s < 0.05s 寿命）⇒ 仍存活且 age=0.02',
      smid.count === 1 && near(smid.particles[0].age, 0.02, 1e-9),
      `count=${smid.count} age=${smid.count ? smid.particles[0].age : 'n/a'}`
    );

    // [8b] startDelay=0.05、dt=0.1、rate=40/s ⇒ 本帧有效窗口只有 0.05s ⇒ 2 粒（不是 4 粒）
    const Cd = makeBase(real, {
      startDelay: 0.05,
      startLifetime: K(1e6),
      maxNumParticles: 100,
      looping: true,
      cycleSec: 10,
      emission: { rateOverTime: K(40), bursts: [] },
    });
    const ad: any = new ParticleAnimator(Cd, new THREE.Texture());
    ad.update(0.1);
    const sd = snap(ad);
    chk(
      '8b startDelay 在帧中途结束（delay=0.05 / dt=0.1 / rate=40）⇒ 只发 2 粒（非 4 粒）',
      sd.count === 2 &&
        near(sd.particles[0].age, 0.025, 1e-9) &&
        near(sd.particles[1].age, 0, 1e-9),
      `count=${sd.count} ages=${sd.particles.map((p: any) => p.age).join(',')}`
    );

    // [8c] looping=false、cycle=0.1、rate=25/s：第二帧跨过 cycle 终点（0.07→0.14）
    //      仍应发 [0.07,0.10] 内的 1 粒，而不是把整帧丢弃
    const Cl = makeBase(real, {
      startDelay: 0,
      startLifetime: K(1e6),
      maxNumParticles: 100,
      looping: false,
      cycleSec: 0.1,
      emission: { rateOverTime: K(25), bursts: [] },
    });
    const al: any = new ParticleAnimator(Cl, new THREE.Texture());
    al.update(0.07);
    const sl1 = snap(al);
    al.update(0.07);
    const sl2 = snap(al);
    al.update(0.07);
    const sl3 = snap(al);
    chk(
      '8c 非循环跨 cycle 终点帧：前两帧累计 2 粒（旧实现第二帧整帧关闭只剩 1 粒）',
      sl1.count === 1 && sl2.count === 2,
      `f1=${sl1.count} f2=${sl2.count} ages=${sl2.particles
        .map((p: any) => p.age)
        .join(',')}`
    );
    chk(
      '8c 非循环过了 cycle 终点：后续帧不再发射（仍 2 粒）',
      sl3.count === 2,
      `f3=${sl3.count}`
    );
  }

  console.log('');
  console.log('─'.repeat(78));
  console.log(
    `结果：${pass} 通过 / ${fail} 失败  （共 ${pass + fail} 条断言）`
  );
  console.log('─'.repeat(78));
  process.exit(fail ? 1 : 0);
}

main();
