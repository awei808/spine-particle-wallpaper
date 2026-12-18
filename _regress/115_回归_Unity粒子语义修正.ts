/**
 * 115 · 回归：**Unity 2022.3.62f2 实测发现的粒子语义修正**（2026-12-18）
 *
 * 对照环境：`D:\Unity\exp\pprobe`（Unity 2022.3.62f2c1，`ParticleSystem.Simulate` 实测）。
 * 钉住以下 8 条（每条都给 Unity 实测依据，不是照抄代码）：
 *
 *   [1] `LimitVelocity.dampen`：每秒速率 `−30·ln(1−dampen)`，即每步 `(1−dampen)^(30·dt)`
 *       （Unity 实测 dampen=0.01/0.03/0.1/0.3/0.5 在 0.05~1 s 全部吻合）。
 *       旧实现 `exp(−60·dampen·dt)` 在 0.03 时快约 2 倍。
 *   [2] `LimitVelocity` 钳制**总速度**（含 VelocityOverLifetime / 重力），不只是初速；
 *       ColorBySpeed/SizeBySpeed/RotationBySpeed 看到的是**钳制后**速度。
 *       （Unity 实测 VOL x=10 + limit=1 dampen=1：位移≈1·t；ColorBySpeed alpha 255→26）
 *   [3] `gravityModifier` 的世界加速度 = `−gravityModifier·9.81·unitScale`，
 *       **不乘 localScale**（Unity 实测 scale=1 与 scale=30 世界位移相同）。
 *   [4] `ParticleSystemCurveMode`：0 Constant / 1 Curve / 2 TwoCurves / 3 TwoConstants；
 *       `mode=2` 逐粒子固定随机系数在 `minCurve(t)` 与 `maxCurve(t)` 间插值
 *       （S9 `niao.sizeModule` 是 TwoCurves；旧实现忽略 keysB）。
 *   [5] 锥形方向发散：`tan(dev) = tan(angle)·(ρ/ρ_max)`（Unity 实测，误差 <1e-6）；
 *       ConeVolume 的 `ρ_max` 是**当前截面半径** `R + t·tan(angle)`，不是近盘 R。
 *   [6] `ShapeModule.m_Scale` 显式 0 是**合法压扁**（`niao` m_Scale=(1,0,1)），
 *       只有字段缺省才默认 1。
 *   [7] `nodeQuat`（可选字段）：S9 `qiqiu`/`niao` 的节点四元数把本地 Y 轴映射到
 *       屏幕深度 —— 形状底面圆盘在 Unity 里投影为沿本地 X 的线段（qiqiu）或
 *       由本地 X + 本地 Z 张成的楔形（niao）；给出世界投影逐项断言。
 *   [8] 配置一致性：S9 `config.json` 的 qiqiu/niao 带 `nodeQuat`，niao `shape.boxY=0`。
 *   [9] 不同属性随机系数独立（Unity `ParticleProbe5`：sizeX/sizeY/rotation 独立抽签），
 *       以及 `LimitVelocity.limit=0` 是合法的零速度上限（不是关闭限速）。
 *   [10] `nodeQuat` 下 Cone/ConeVolume 的速度投影：世界 |v|=startSpeed·s·u；
 *        `m_Scale.y=0` 使本地 vy≡0（Unity `ParticleProbe6/7`，niao 世界 vz≡0）。
 *
 * 用法：`npx ts-node --transpile-only _regress/115_回归_Unity粒子语义修正.ts`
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
const { ParticleAnimator } = require(path.join(
  ROOT,
  'src',
  'animator',
  'ParticleAnimator'
));

const CFG_DEFAULT = path.join(ROOT, 'public', 'assets', 'config.json');
const cfgPath = process.argv[2] || process.env.WK_CONFIG || CFG_DEFAULT;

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
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;
const K = (a: number) => ({ mode: 0, a, b: a });
const angDiff = (a: number, b: number) => {
  let d = a - b;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d <= -Math.PI) d += 2 * Math.PI;
  return d;
};

function makeBase(over: any = {}): any {
  const c: any = {
    type: 'particle',
    name: 't115',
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

function run(cfg: any, seconds: number, dt = 1 / 60): any {
  const a: any = new ParticleAnimator(cfg, new THREE.Texture());
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) a.update(dt);
  return a;
}

function quatRotate(q: number[], v: number[]) {
  const [x, y, z, w] = q;
  const [vx, vy, vz] = v;
  const ix = w * vx + y * vz - z * vy;
  const iy = w * vy + z * vx - x * vz;
  const iz = w * vz + x * vy - y * vx;
  const iw = -x * vx - y * vy - z * vz;
  return [
    ix * w + iw * -x + iy * -z - iz * -y,
    iy * w + iw * -y + iz * -x - ix * -z,
    iz * w + iw * -z + ix * -y - iy * -x,
  ];
}

function main() {
  console.log('='.repeat(78));
  console.log('115 · Unity 粒子语义修正回归（2026-12-18 实测对照）');
  console.log('='.repeat(78));
  console.log(`   config  ${cfgPath}`);
  if (!fs.existsSync(cfgPath)) {
    console.log('   ✗! config 不存在');
    process.exit(1);
  }
  const s9 = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));

  /* ── [1] dampen 精确公式 ── */
  console.log('');
  console.log('[1] LimitVelocity.dampen = (1−dampen)^(30·dt)（Unity 实测公式）');
  for (const [damp, sec] of [
    [0.03, 1.0],
    [0.1, 0.2],
    [0.3, 0.1],
  ]) {
    const c = makeBase({
      startSpeed: K(10),
      clamp: { enabled: true, dampen: damp, magnitude: K(1) },
    });
    const a = run(c, sec);
    const p = a.particles[0];
    const keep = Math.pow(1 - damp, 30 * sec);
    const want = 1 + (10 - 1) * keep;
    chk(
      `dampen=${damp}：${sec} s 后速度 = ${want.toFixed(5)}`,
      Math.abs(p.spd - want) < 0.01,
      `spd=${p.spd.toFixed(5)}`
    );
    const old = 1 + (10 - 1) * Math.exp(-60 * damp * sec);
    chk(
      `dampen=${damp}：与旧公式 exp(−60·d·t) 明显不同（防回退）`,
      Math.abs(want - old) > 0.05,
      `new=${want.toFixed(4)} old=${old.toFixed(4)}`
    );
  }

  /* ── [2] 限速钳总速度 + by-speed 看钳后速度 ── */
  console.log('');
  console.log('[2] 限速钳总速度（含 VOL），by-speed 读钳后速度');
  {
    const c = makeBase({
      startSpeed: K(0),
      startLifetime: K(10),
      velocity: { enabled: true, x: K(10), y: K(0), speedModifier: 1 },
      clamp: { enabled: true, dampen: 1, magnitude: K(1) },
    });
    const a = run(c, 0.5);
    const p = a.particles[0];
    chk(
      'VOL x=10 + limit=1 dampen=1：0.5 s 位移 ≈ 0.48（旧实现 ≈ 4.8）',
      Math.abs(p.x - 0.48) < 0.05,
      `x=${p.x.toFixed(4)} spd=${p.spd.toFixed(4)}`
    );
    chk('总速度被钳到 limit=1', Math.abs(p.spd - 1) < 1e-6, `spd=${p.spd}`);
  }
  {
    const g = makeBase({
      startSpeed: K(10),
      clamp: { enabled: true, dampen: 1, magnitude: K(1) },
      colorBySpeed: {
        enabled: true,
        mode: 0,
        colorKeys: [],
        alphaKeys: [
          [0, 0],
          [1, 1],
        ],
        range: [0, 10],
      },
    });
    const a = run(g, 0.5);
    const sc = a.geometry.getAttribute('aStartCol').array;
    chk(
      'ColorBySpeed：speed=1 / range 0..10 ⇒ alpha ≈ 0.1（旧实现读钳前 10 ⇒ 1.0）',
      Math.abs(sc[3] - 0.1) < 0.02,
      `alpha=${sc[3].toFixed(4)}`
    );
  }

  {
    // Unity ParticleProbe5 实测：limit=0 不是“关闭限速”，而是合法的零速度上限
    const z1 = makeBase({
      startSpeed: K(10),
      clamp: { enabled: true, dampen: 1, magnitude: K(0) },
    });
    const az1 = run(z1, 0.5);
    const pz1 = az1.particles[0];
    chk(
      'limit=0 + dampen=1 ⇒ 被钳到 0（旧代码 `> 0` 会直接跳过限速）',
      Math.abs(pz1.spd) < 1e-9 && Math.abs(pz1.x) < 1e-9,
      `x=${pz1.x.toFixed(4)} spd=${pz1.spd.toFixed(4)}`
    );
    const z2 = makeBase({
      startSpeed: K(10),
      clamp: { enabled: true, dampen: 0.03, magnitude: K(0) },
    });
    const az2 = run(z2, 0.5);
    const pz2 = az2.particles[0];
    const wantZ2 = 10 * Math.pow(0.97, 15); // 30 步 × (1-0.03)^(30/60)
    chk(
      'limit=0 + dampen=0.03 ⇒ 向 0 收敛（0.5 s 速度 = 10·0.97^15）',
      Math.abs(pz2.spd - wantZ2) < 0.05,
      `spd=${pz2.spd.toFixed(4)} want=${wantZ2.toFixed(4)}`
    );
  }

  /* ── [3] 重力不乘 localScale ── */
  console.log('');
  console.log('[3] gravityModifier 世界加速度不乘 localScale');
  {
    const mk = (scale: number, unit: number) =>
      makeBase({
        localScale: scale,
        unitScale: unit,
        gravityModifier: 0.05,
        startLifetime: K(10),
        shape: {
          enabled: false,
          type: 10,
          angle: 25,
          radius: 1,
          length: 5,
          radiusThickness: 1,
          arc: 360,
          arcMode: 0,
        },
      });
    const a1 = run(mk(1, 1), 1.0);
    const a30 = run(mk(30, 1), 1.0);
    const a30u2 = run(mk(30, 2), 1.0);
    const y1 = a1.particles[0].y;
    const y30 = a30.particles[0].y;
    const y30u2 = a30u2.particles[0].y;
    const dt = 1 / 60;
    // 半隐式欧拉：sum_{k=1..n} a·k·dt·dt = a·(t²/2 + t·dt/2)
    const acc = -9.81 * 0.05;
    const want = acc * (0.5 + dt / 2);
    chk(
      '1 s 位移 = a·(t²/2 + t·dt/2)（a = −0.05·9.81）',
      Math.abs(y1 - want) < 1e-4,
      `y=${y1.toFixed(6)} want=${want.toFixed(6)}`
    );
    chk('localScale=1 与 30 位移逐位相同（旧实现差 30 倍）', near(y1, y30, 1e-12), `${y1} vs ${y30}`);
    chk('unitScale=2 ⇒ 位移 ×2', Math.abs(y30u2 - 2 * y30) < 1e-6, `${y30u2} vs ${2 * y30}`);
  }

  /* ── [4] TwoCurves 语义 ── */
  console.log('');
  console.log('[4] MinMaxCurve mode=2（TwoCurves）：逐粒子在 minCurve/maxCurve 间插值');
  {
    const curve = {
      mode: 2,
      a: 1,
      b: 1,
      keysA: [
        [0, 1],
        [1, 0.640137],
      ],
      keysB: [
        [0, 0.688969],
        [1, 0.358047],
      ],
    };
    const c = makeBase({
      maxNumParticles: 8,
      startSize: K(100),
      startLifetime: K(10),
      sizeModule: { enabled: true, curve },
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(8) }] },
    });
    const a = run(c, 1.0);
    const snap = a.getSnapshot();
    let maxErr = 0;
    let distinct = new Set<string>();
    for (let i = 0; i < a.particles.length; i++) {
      const p: any = a.particles[i];
      const t = p.age / p.life;
      const hi = 1 * (1 + (0.640137 - 1) * t);
      const lo = 1 * (0.688969 + (0.358047 - 0.688969) * t);
      const want = lo + (hi - lo) * p.vmix;
      const got = snap.particles[i].size / 100;
      maxErr = Math.max(maxErr, Math.abs(got - want));
      distinct.add(got.toFixed(4));
    }
    chk('sizeModule(mode=2) 逐粒子 = lerp(minCurve(t), maxCurve(t), vmix)', maxErr < 1e-6, `maxErr=${maxErr.toExponential(2)}`);
    chk('不再全体退化成同一条 max 曲线（size 有差异）', distinct.size >= 4, `distinct=${distinct.size}`);
  }
  {
    // 初始值 TwoCurves：曲线在 t=0 取值 + 逐粒子随机插值
    const c = makeBase({
      maxNumParticles: 8,
      startSpeed: {
        mode: 2,
        a: 10,
        b: 10,
        keysA: [[0, 1]],
        keysB: [[0, 0]],
      },
      shape: {
        enabled: true,
        type: 10,
        radius: 0,
        radiusThickness: 1,
        arc: 0,
        arcMode: 0,
        boxX: 1,
        boxY: 1,
        offsetX: 0,
        offsetY: 0,
        rotZ: 0,
      },
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(8) }] },
    });
    const a = run(c, 0.05);
    const speeds = a.particles.map((p: any) => Math.hypot(p.vx, p.vy));
    const spread = Math.max(...speeds) - Math.min(...speeds);
    chk(
      'Initial.startSpeed(mode=2)：值落在 [minCurve(0), maxCurve(0)] = [0,10] 且有随机差异',
      spread > 1 && speeds.every((v: number) => v >= -1e-9 && v <= 10 + 1e-9),
      `spread=${spread.toFixed(3)}`
    );
  }

  /* ── [4b] 逐属性随机系数独立（Unity 实测不同属性独立抽签） ── */
  console.log('');
  console.log('[4b] 不同属性的逐粒子随机系数互不相关');
  {
    const c = makeBase({
      maxNumParticles: 2000,
      startLifetime: K(10),
      startSpeed: K(0),
      startSize: K(100),
      shape: {
        enabled: false,
        type: 10,
        angle: 25,
        radius: 1,
        length: 5,
        radiusThickness: 1,
        arc: 360,
        arcMode: 0,
      },
      sizeModule: { enabled: true, curve: { mode: 3, a: 2, b: 1 } },
      velocity: {
        enabled: true,
        x: { mode: 3, a: 1, b: -1, keysA: [], keysB: [] },
        y: { mode: 3, a: 1, b: -1, keysA: [], keysB: [] },
        speedModifier: 1,
      },
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(2000) }] },
    });
    const a = run(c, 0.01, 0.01);
    const ps: any[] = a.particles;
    const xs = ps.map((p: any) => p.x);
    const ys = ps.map((p: any) => p.y);
    const sz = ps.map((p: any) => p.sizeX * (1 + p.vmix));
    const corr = (u: number[], v: number[]) => {
      const n = u.length;
      const mu = u.reduce((q, z) => q + z, 0) / n;
      const mv = v.reduce((q, z) => q + z, 0) / n;
      let suv = 0;
      let suu = 0;
      let svv = 0;
      for (let i = 0; i < n; i++) {
        const a1 = u[i] - mu;
        const b1 = v[i] - mv;
        suv += a1 * b1;
        suu += a1 * a1;
        svv += b1 * b1;
      }
      return suv / Math.sqrt(Math.max(1e-18, suu * svv));
    };
    const cxy = corr(xs, ys);
    const cxz = corr(xs, sz);
    chk(
      'velocity.x / velocity.y 独立（|corr| < 0.15；旧实现共用 vmix ⇒ |corr| ≈ 1）',
      ps.length === 2000 && Math.abs(cxy) < 0.15,
      `n=${ps.length} corr(x,y)=${cxy.toFixed(4)}`
    );
    chk(
      'velocity.x / sizeModule 独立（|corr| < 0.15）',
      Math.abs(cxz) < 0.15,
      `corr(x,size)=${cxz.toFixed(4)}`
    );
  }

  /* ── [5] 锥形方向公式 ── */
  console.log('');
  console.log('[5] 锥形方向发散：tan(dev) = tan(angle)·(ρ/ρ_max)');
  {
    const c = makeBase({
      maxNumParticles: 400,
      startLifetime: K(10),
      startSpeed: K(1),
      shape: {
        enabled: true,
        type: 8, // ConeVolume
        angle: 30,
        radius: 1,
        length: 2,
        radiusThickness: 0,
        arc: 360,
        arcMode: 0,
        boxX: 1,
        boxY: 1,
        offsetX: 0,
        offsetY: 0,
        rotZ: 0,
      },
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(400) }] },
    });
    const a: any = new ParticleAnimator(c, new THREE.Texture());
    // thickness=0 ⇒ 粒子都在外层锥面 ⇒ ρ = ρ_max(t) ⇒ 偏轴角恒为 angle（Unity 实测）
    let okOuter = true;
    let minDev = 9;
    let maxDevV = 0;
    for (let i = 0; i < 400; i++) {
      a.particles.length = 0;
      a.spawn();
      const p = a.particles[0];
      const dev = Math.abs(Math.atan2(p.vy, p.vx));
      minDev = Math.min(minDev, dev);
      maxDevV = Math.max(maxDevV, dev);
      if (Math.abs(dev - (30 * Math.PI) / 180) > 1e-5) okOuter = false;
    }
    chk(
      'ConeVolume(thickness=0)：外层锥面 ρ=ρ_max ⇒ dev ≡ angle（Unity 实测）',
      okOuter,
      `dev=${((minDev * 180) / Math.PI).toFixed(3)}°..${((maxDevV * 180) / Math.PI).toFixed(3)}°`
    );
    // thickness=1：ρ/ρ_max 随径向变化 ⇒ dev ≤ angle 且非恒定
    const cIn = JSON.parse(JSON.stringify(c));
    cIn.shape.radiusThickness = 1;
    const aIn: any = new ParticleAnimator(cIn, new THREE.Texture());
    let minIn = 9;
    let maxIn = 0;
    for (let i = 0; i < 400; i++) {
      aIn.particles.length = 0;
      aIn.spawn();
      const p = aIn.particles[0];
      const dev = Math.abs(Math.atan2(p.vy, p.vx));
      minIn = Math.min(minIn, dev);
      maxIn = Math.max(maxIn, dev);
    }
    chk(
      'ConeVolume(thickness=1)：dev 在 (0, angle] 内变化（按截面半径归一）',
      maxIn <= (30 * Math.PI) / 180 + 1e-6 && maxIn > (28 * Math.PI) / 180 && minIn < (20 * Math.PI) / 180,
      `dev=${((minIn * 180) / Math.PI).toFixed(2)}°..${((maxIn * 180) / Math.PI).toFixed(2)}°`
    );
    // Cone(Base)：ρ_max = R
    const c2 = JSON.parse(JSON.stringify(c));
    c2.shape.type = 4;
    c2.name = 't115b';
    const a2: any = new ParticleAnimator(c2, new THREE.Texture());
    let ok = true;
    let maxDev = 0;
    for (let i = 0; i < 400; i++) {
      a2.particles.length = 0;
      a2.spawn();
      const p = a2.particles[0];
      const rho = Math.hypot(p.x, p.y);
      const dev = Math.abs(Math.atan2(p.vy, p.vx));
      maxDev = Math.max(maxDev, dev);
      const want = Math.atan(Math.tan((30 * Math.PI) / 180) * Math.min(1, rho / 1));
      if (Math.abs(dev - want) > 1e-5) ok = false;
    }
    chk('Cone(Base) 逐颗 tan(dev)=tan(angle)·ρ/R', ok, `maxDev=${(maxDev * 180 / Math.PI).toFixed(3)}°`);
    chk('Cone 最大偏轴角接近 angle=30°（不是 angle/2=15°）', maxDev > 28 * (Math.PI / 180), `${(maxDev * 180 / Math.PI).toFixed(2)}°`);
  }

  /* ── [6] m_Scale 显式 0 ── */
  console.log('');
  console.log('[6] ShapeModule.m_Scale 显式 0 ⇒ 压扁（不是 1）');
  {
    const c = makeBase({
      maxNumParticles: 100,
      shape: {
        enabled: true,
        type: 10,
        radius: 5,
        radiusThickness: 1,
        arc: 360,
        arcMode: 0,
        boxX: 1,
        boxY: 0,
        offsetX: 0,
        offsetY: 0,
        rotZ: 0,
      },
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(100) }] },
    });
    const a: any = new ParticleAnimator(c, new THREE.Texture());
    let maxAbsY = 0;
    let maxAbsX = 0;
    for (let i = 0; i < 100; i++) {
      a.particles.length = 0;
      a.spawn();
      const p = a.particles[0];
      maxAbsX = Math.max(maxAbsX, Math.abs(p.x));
      maxAbsY = Math.max(maxAbsY, Math.abs(p.y));
    }
    chk('boxY=0 ⇒ y 恒 0；boxX=1 ⇒ x 仍展开', maxAbsY < 1e-12 && maxAbsX > 0.1 * 5, `maxX=${maxAbsX} maxY=${maxAbsY}`);
  }

  /* ── [7] nodeQuat 3D 投影（S9 qiqiu / niao） ── */
  console.log('');
  console.log('[7] nodeQuat 3D 投影（S9 qiqiu / niao）');
  const part = (name: string) =>
    (s9.meshes || []).find((m: any) => m.type === 'particle' && m.name === name);
  const qiqiu = part('qiqiu');
  const niao = part('niao');
  chk('S9 qiqiu 带 nodeQuat', !!(qiqiu && Array.isArray(qiqiu.nodeQuat)));
  chk('S9 niao 带 nodeQuat', !!(niao && Array.isArray(niao.nodeQuat)));
  chk('S9 niao shape.boxY 显式为 0（m_Scale=(1,0,1)）', !!(niao && niao.shape && niao.shape.boxY === 0), `boxY=${niao && niao.shape && niao.shape.boxY}`);

  if (qiqiu && qiqiu.nodeQuat && niao && niao.nodeQuat) {
    const qBase = JSON.parse(JSON.stringify(qiqiu));
    qBase.prewarm = false;
    qBase.maxNumParticles = 4000;
    qBase.startLifetime = K(100);
    qBase.startSpeed = K(0);
    qBase.emission = { rateOverTime: K(0), bursts: [] };
    const qa: any = new ParticleAnimator(qBase, new THREE.Texture());
    const bx = quatRotate(qiqiu.nodeQuat, [1, 0, 0]);
    const bz = quatRotate(qiqiu.nodeQuat, [0, 0, 1]);
    const Rq = qiqiu.shape.radius * qiqiu.localScale * qiqiu.unitScale;
    let maxPerp = 0;
    let maxAlong = 0;
    for (let i = 0; i < 2000; i++) {
      qa.particles.length = 0;
      qa.spawn();
      const p = qa.particles[0];
      const along = p.x * bx[0] + p.y * bx[1];
      const perp = p.x * bz[0] + p.y * bz[1];
      maxPerp = Math.max(maxPerp, Math.abs(perp));
      maxAlong = Math.max(maxAlong, Math.abs(along));
    }
    chk(
      'qiqiu：投影面是一条沿本地 X 的线段（沿本地 Z 方向分量 ≈ 0）',
      maxPerp < 1e-6,
      `maxPerp=${maxPerp.toExponential(2)}`
    );
    chk(
      'qiqiu：线段半长 = R（radius×s×u）',
      maxAlong <= Rq + 1e-6 && maxAlong > 0.9 * Rq,
      `maxAlong=${maxAlong.toFixed(3)} R=${Rq.toFixed(3)}`
    );

    const nBase = JSON.parse(JSON.stringify(niao));
    nBase.prewarm = false;
    nBase.maxNumParticles = 4000;
    nBase.startLifetime = K(100);
    nBase.startSpeed = K(0);
    nBase.emission = { rateOverTime: K(0), bursts: [] };
    const na: any = new ParticleAnimator(nBase, new THREE.Texture());
    const nbx = quatRotate(niao.nodeQuat, [1, 0, 0]);
    const nbz = quatRotate(niao.nodeQuat, [0, 0, 1]);
    const Rn = niao.shape.radius * niao.localScale * niao.unitScale;
    const Hn = niao.shape.length * niao.localScale * niao.unitScale;
    const k = Math.tan((niao.shape.angle * Math.PI) / 180);
    let ok = true;
    let zmin = 1e9;
    let zmax = -1e9;
    let rmax = 0;
    for (let i = 0; i < 2000; i++) {
      na.particles.length = 0;
      na.spawn();
      const p = na.particles[0];
      const along = p.x * nbx[0] + p.y * nbx[1];
      const z = p.x * nbz[0] + p.y * nbz[1];
      zmin = Math.min(zmin, z);
      zmax = Math.max(zmax, z);
      rmax = Math.max(rmax, Math.abs(along));
      if (Math.abs(along) > Rn + k * Math.max(0, z) + 1e-3) ok = false;
    }
    chk('niao：投影成 本地 X(侧向) + 本地 Z(轴向 0..H) 的楔形', ok, `z=[${zmin.toFixed(1)},${zmax.toFixed(1)}]`);
    chk(
      'niao：轴向范围 ∈ [0, H] 且远盘半径 ≈ R + H·tan(angle)',
      zmin >= -1e-3 && zmax <= Hn + 1e-3 && zmax > 0.9 * Hn && rmax <= Rn + k * Hn + 1e-3 && rmax > 0.8 * (Rn + k * Hn),
      `zmax=${zmax.toFixed(1)}/${Hn.toFixed(1)} rmax=${rmax.toFixed(1)}/${(Rn + k * Hn).toFixed(1)}`
    );

    // ★ 速度投影：startSpeed=1（非 0）下验证四元数旋转后的方向/幅值（Unity ParticleProbe6 实测）
    const qv = JSON.parse(JSON.stringify(qiqiu));
    qv.prewarm = false;
    qv.maxNumParticles = 4000;
    qv.startLifetime = K(100);
    qv.startSpeed = K(1);
    qv.velocity = Object.assign({}, qv.velocity, { enabled: false });
    qv.emission = { rateOverTime: K(0), bursts: [] };
    const qva: any = new ParticleAnimator(qv, new THREE.Texture());
    const qSpd = qiqiu.localScale * qiqiu.unitScale;
    const qEmit = Math.atan2(qiqiu.emitDir[1], qiqiu.emitDir[0]);
    let qSpeedErr = 0;
    let qMaxDev = 0;
    let qMinScreenRatio = 1;
    let qMaxVz = 0;
    for (let i = 0; i < 500; i++) {
      qva.particles.length = 0;
      qva.spawn();
      const p = qva.particles[0];
      const mag = Math.hypot(p.vx, p.vy, p.vz);
      qSpeedErr = Math.max(qSpeedErr, Math.abs(mag - qSpd));
      const screen = Math.hypot(p.vx, p.vy);
      qMinScreenRatio = Math.min(qMinScreenRatio, screen / qSpd);
      qMaxVz = Math.max(qMaxVz, Math.abs(p.vz));
      qMaxDev = Math.max(qMaxDev, Math.abs(angDiff(Math.atan2(p.vy, p.vx), qEmit)));
    }
    chk(
      'qiqiu 速度：世界 |v| = startSpeed·s·u（四元数旋转保幅值）',
      qSpeedErr < 1e-6,
      `maxErr=${qSpeedErr.toExponential(2)}`
    );
    chk(
      'qiqiu 速度：屏幕偏轴角覆盖到 ~angle=10°（旧 2D 路径最多 5°），且部分速度落入深度 vz≠0',
      qMaxDev > 8 * (Math.PI / 180) &&
        qMaxDev <= 10 * (Math.PI / 180) + 1e-3 &&
        qMinScreenRatio < 0.995 &&
        qMaxVz > 0.05 * qSpd,
      `maxDev=${((qMaxDev * 180) / Math.PI).toFixed(2)}° minScreen=${qMinScreenRatio.toFixed(4)} maxVz=${(qMaxVz / qSpd).toFixed(3)}`
    );

    const nv = JSON.parse(JSON.stringify(niao));
    nv.prewarm = false;
    nv.maxNumParticles = 4000;
    nv.startLifetime = K(100);
    nv.startSpeed = K(1);
    nv.velocity = Object.assign({}, nv.velocity, { enabled: false });
    nv.emission = { rateOverTime: K(0), bursts: [] };
    const nva: any = new ParticleAnimator(nv, new THREE.Texture());
    const nSpd = niao.localScale * niao.unitScale;
    const nEmit = Math.atan2(niao.emitDir[1], niao.emitDir[0]);
    let nSpeedErr = 0;
    let nMaxDev = 0;
    let nMaxVz = 0;
    for (let i = 0; i < 500; i++) {
      nva.particles.length = 0;
      nva.spawn();
      const p = nva.particles[0];
      const mag = Math.hypot(p.vx, p.vy, p.vz);
      nSpeedErr = Math.max(nSpeedErr, Math.abs(mag - nSpd));
      nMaxVz = Math.max(nMaxVz, Math.abs(p.vz));
      nMaxDev = Math.max(nMaxDev, Math.abs(angDiff(Math.atan2(p.vy, p.vx), nEmit)));
    }
    chk(
      'niao 速度：世界 |v| = startSpeed·s·u',
      nSpeedErr < 1e-6,
      `maxErr=${nSpeedErr.toExponential(2)}`
    );
    chk(
      'niao 速度：m_Scale.y=0 ⇒ 本地 vy≡0 ⇒ 世界 vz≡0；屏幕偏轴覆盖到 ~angle=11.86°（旧 2D 路径最多 5.9°）',
      nMaxVz < 1e-9 &&
        nMaxDev > 8 * (Math.PI / 180) &&
        nMaxDev <= 11.87 * (Math.PI / 180) + 1e-3,
      `maxDev=${((nMaxDev * 180) / Math.PI).toFixed(2)}° maxVz=${nMaxVz.toExponential(2)}`
    );
  }

  console.log('');
  console.log('='.repeat(78));
  console.log(`结果：${pass} 通过 / ${fail} 失败`);
  console.log('='.repeat(78));
  process.exit(fail ? 1 : 0);
}

main();
