/**
 * 135 · 回归：蝴蝶粒子（速度倍率悬停 / Mesh+Trail 独立材质 / 子发射器跟随）
 *
 * 钉住 Lilyiro_S5 蝴蝶粒子修复后的三条核心语义：
 *   1. `VelocityModule.speedModifier` 完整曲线逐帧乘到本帧速度/轨道位移上：
 *      中段降到近零时蝴蝶悬停，末段恢复后继续飞行（旧实现只读 scalar）。
 *   2. `Mesh` 档 + `RenderAlignment=Velocity` + `startRotation3D/separateAxes`
 *      按 `LookRotation(velocity, up) · Ry(y)Rx(x)Rz(z)` 定向；Mesh 与 Trail 同时
 *      绘制，Trail 独立材质槽（贴图/mask/ST/drift）不再套用主贴图。
 *   3. 子发射器实例跟随父粒子位置（World 空间子粒子沿父轨迹留下拖尾）。
 *
 * 用法：npx ts-node --transpile-only _regress/135_回归_蝴蝶粒子效果.ts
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
const GLOBAL_T = 2.5;
bindParticleScene({ getGlobalTime: () => GLOBAL_T });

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
    cycleSec: 20,
    maxNumParticles: 1,
    prewarm: false,
    looping: true,
    autoplay: true,
    cullingMode: 3,
    startLifetime: K(12),
    startSpeed: K(0),
    startSize: K(4),
    startSizeY: K(4),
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
    shape: { enabled: false },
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

function advanceTo(a: any, target: number): void {
  let guard = 0;
  while (guard++ < 4000) {
    const p = a.particles[0];
    if (p && p.age >= target - 1e-6) break;
    a.update(1 / 60);
  }
}

function relVert(a: any, idx: number): { x: number; y: number } {
  const p = a.particles[0];
  const pos = a.geometry.getAttribute('position').array as Float32Array;
  return { x: pos[idx * 3] - p.x, y: pos[idx * 3 + 1] - p.y };
}

function main() {
  console.log('='.repeat(78));
  console.log(
    '135 · 蝴蝶粒子：速度倍率悬停 / Mesh+Trail 独立材质 / 子发射器跟随'
  );
  console.log('='.repeat(78));

  /* ── ① speedModifier 曲线：飞近→悬停→复飞 ── */
  {
    console.log(
      '\n[1] velocity.speedModifier 曲线：悬停段近零、恢复段继续飞行'
    );
    const smCurve = {
      mode: 1,
      a: 1,
      b: 1,
      keysA: [
        [0, 1],
        [0.3, 0.02],
        [0.6, 0.02],
        [1, 1],
      ],
      keysB: [],
      pre: 2,
      post: 2,
      headSlope: 0,
      tailSlope: 0,
      tangentsA: [],
    };
    const cfg = makeBase('smCurve', {
      startSpeed: K(0),
      startLifetime: K(10),
      maxNumParticles: 1,
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      velocity: {
        enabled: true,
        x: K(10),
        y: K(0),
        speedModifier: 1,
        speedModifierCurve: smCurve,
      },
    });
    const a: any = new ParticleAnimator(cfg, new THREE.Texture());
    advanceTo(a, 3.5);
    const x35 = a.particles[0].x;
    advanceTo(a, 5.5);
    const x55 = a.particles[0].x;
    advanceTo(a, 6.5);
    const x65 = a.particles[0].x;
    advanceTo(a, 9.8);
    const x98 = a.particles[0].x;
    const slowDx = x55 - x35;
    const resumeDx = x98 - x65;
    chk(
      'speedModifier=1→0.02→1 曲线：平台期 3.5→5.5s 位移 <0.8（旧标量实现会走 20）',
      Math.abs(slowDx) < 0.8,
      `x3.5=${x35.toFixed(3)} x5.5=${x55.toFixed(3)} dx=${slowDx.toFixed(4)}`
    );
    chk(
      'speedModifier 曲线恢复到 1 后复飞（6.5→9.8s 位移 >5）',
      resumeDx > 5,
      `x6.5=${x65.toFixed(3)} x9.8=${x98.toFixed(3)} dx=${resumeDx.toFixed(3)}`
    );
    chk(
      '悬停段持久速度未被消耗：恢复后 rvx 回到 9 以上',
      a.particles[0].rvx > 9,
      `rvx=${a.particles[0].rvx.toFixed(3)}`
    );

    const legacy = makeBase('smScalar', {
      startSpeed: K(10),
      velocity: { enabled: true, x: K(0), y: K(0), speedModifier: 0.5 },
      startLifetime: K(5),
      shape: { enabled: false },
      emitDir: [1, 0],
    });
    const la: any = new ParticleAnimator(legacy, new THREE.Texture());
    advanceTo(la, 1);
    chk(
      '旧标量 speedModifier=0.5 仍按出生速度乘子（1s 位移 ≈5，不回归）',
      near(la.particles[0].x, 5, 0.05),
      `x=${la.particles[0].x.toFixed(3)}`
    );
  }

  /* ── ② Mesh + Velocity 对齐 + Trail 独立材质槽 ── */
  {
    console.log('\n[2] Mesh Velocity 对齐 与 Trail 独立材质/UV');
    const mesh = {
      name: 'unitQuad',
      positions: [0, -0.2, 0.45, -0.2, 0.45, 0.2, 0, 0.2],
      uv0: [1, 0, 0, 0, 0, 1, 1, 1],
      indices: [0, 1, 2, 0, 2, 3],
      scale: 1,
    };
    const trail = {
      enabled: true,
      lifetime: 0.5,
      minVertexDistance: 0,
      width: K(1),
      textureMode: 0,
      colorOverTrailAlpha: [],
      colorOverLifetimeAlpha: [],
      maxPoints: 8,
      textureFileName: 'trailTex.png',
      maskFileName: 'trailMask.png',
      blend: 'add',
      alphe: 1,
      textureUvScale: [0.3, 1],
      textureUvOffset: [0.1, 0.2],
      maskUvScale: [2, 1],
      maskUvOffset: [0.1, 0],
      driftX: -0.4,
      driftY: 0.1,
      inheritParticleColor: false,
      sizeAffectsWidth: false,
    };
    const cfg = makeBase('meshTrail', {
      startSpeed: K(5),
      startLifetime: K(5),
      maxNumParticles: 1,
      startSize: K(4),
      startSizeY: K(4),
      startRotation3D: true,
      startRotationX: K(0),
      startRotationY: K(Math.PI / 2),
      startRotationZ: K(Math.PI / 2),
      rotationSeparateAxes: true,
      rotationCurveX: K(0),
      rotationCurveY: K(0),
      emitDir: [1, 0],
      trail,
      renderer: {
        renderMode: 4,
        alignment: 4,
        pivot: [0, 0, 0],
        flip: [0, 0, 0],
        mesh,
      },
    });
    const meshTex = new THREE.Texture();
    const maskTex = new THREE.Texture();
    const trailTex = new THREE.Texture();
    const trailMaskTex = new THREE.Texture();
    const a: any = new ParticleAnimator(
      cfg,
      meshTex,
      maskTex,
      undefined,
      0,
      null,
      trailTex,
      trailMaskTex
    );
    advanceTo(a, 0.5);
    const g = a.geometry;
    const groups = g.groups || [];
    chk(
      'Mesh+Trail 同帧绘制：两个 material group（mesh + trail）且 drawRange 覆盖全部',
      groups.length === 2 &&
        groups[0].materialIndex === 0 &&
        groups[0].count >= 6 &&
        groups[1].materialIndex === 1 &&
        groups[1].count > 0 &&
        g.drawRange.count === groups[0].count + groups[1].count,
      `groups=${JSON.stringify(groups)} draw=${g.drawRange.count}`
    );
    chk(
      '双材质：mesh.material[0]=主贴图、[1]=Trail 独立贴图/mask/add',
      Array.isArray(a.mesh.material) &&
        a.mesh.material.length === 2 &&
        a.mesh.material[0].uniforms.uMap.value === meshTex &&
        a.mesh.material[1].uniforms.uMap.value === trailTex &&
        a.mesh.material[1].uniforms.uMask.value === trailMaskTex &&
        a.mesh.material[1].uniforms.uHasMask.value === 1 &&
        a.mesh.material[1].uniforms.uAdditive.value === 1
    );
    // Mesh 顶点朝向：velocity=+X ⇒ bodyDir(mesh +Y) 沿 +X，wingDir(mesh +X) 沿 +Y
    const c0 = relVert(a, 0);
    const c1 = relVert(a, 1);
    const c3 = relVert(a, 5);
    const body = { x: c3.x - c0.x, y: c3.y - c0.y };
    const wing = { x: c1.x - c0.x, y: c1.y - c0.y };
    chk(
      'Mesh Velocity 对齐：body 轴沿速度 +X（长 0.4×size），wing 轴垂直 +Y（不塌缩）',
      body.x > 1.4 &&
        body.y > -0.05 &&
        Math.abs(body.x - 0.4 * 4) < 0.05 &&
        Math.abs(body.y) < 0.05 &&
        wing.y > 1.6 &&
        Math.abs(wing.x) < 0.05 &&
        Math.abs(wing.y - 0.45 * 4) < 0.05,
      `body=(${body.x.toFixed(3)},${body.y.toFixed(3)}) wing=(${wing.x.toFixed(
        3
      )},${wing.y.toFixed(3)})`
    );
    // Trail UV：施加自身 ST/drift/mask ST，且不与 mesh 顶点混淆
    const t0 = groups[1].start;
    const t1 = groups[1].start + groups[1].count;
    const uv = g.getAttribute('uv').array as Float32Array;
    const muv = g.getAttribute('aMaskUv').array as Float32Array;
    let minTU = Infinity,
      maxTU = -Infinity,
      minMU = Infinity,
      maxMU = -Infinity;
    for (let i = t0; i < t1; i++) {
      minTU = Math.min(minTU, uv[i * 2]);
      maxTU = Math.max(maxTU, uv[i * 2]);
      minMU = Math.min(minMU, muv[i * 2]);
      maxMU = Math.max(maxMU, muv[i * 2]);
    }
    const driftU = -0.4 * GLOBAL_T;
    const loU = (0 + driftU) * 0.3 + 0.1;
    const hiU = (1 + driftU) * 0.3 + 0.1;
    chk(
      'Trail 顶点 UV 用 Trail 材质 _Texture_ST + drift（不含主 mesh 的 0..1 原始 UV）',
      minTU >= loU - 0.02 && maxTU <= hiU + 0.02 && maxTU - minTU > 0.05,
      `u=${minTU.toFixed(3)}..${maxTU.toFixed(3)} exp=${loU.toFixed(
        3
      )}..${hiU.toFixed(3)}`
    );
    chk(
      'Trail mask UV 用 _mask_ST（scale 2, offset 0.1）',
      minMU >= 0.1 - 0.01 && maxMU <= 2.1 + 0.01 && maxMU - minMU > 0.5,
      `mu=${minMU.toFixed(3)}..${maxMU.toFixed(3)}`
    );
  }

  /* ── ③ 子发射器跟随父粒子：World 子粒子沿父轨迹留下拖尾 ── */
  {
    console.log('\n[3] 子发射器跟随父粒子（World 子粒子轨迹散布）');
    const parentCfg = makeBase('trackParent', {
      startSpeed: K(10),
      startLifetime: K(10),
      maxNumParticles: 1,
      shape: { enabled: false },
      emitDir: [1, 0],
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      subEmitters: [
        {
          target: 'traceChild',
          trigger: 'birth',
          inherit: 'nothing',
        },
      ],
    });
    const childCfg = makeBase('traceChild', {
      maxNumParticles: 24,
      startLifetime: K(10),
      startSpeed: K(0),
      startSize: K(2),
      shape: { enabled: false },
      simulationSpace: 'world',
      emission: { rateOverTime: K(10), bursts: [] },
    });
    const created: any[] = [];
    const factory = (cfg: any) => {
      const x: any = new ParticleAnimator(cfg, new THREE.Texture());
      created.push(x);
      return x;
    };
    const pa: any = new ParticleAnimator(parentCfg, new THREE.Texture());
    pa.configureSubEmitters({ meshes: [parentCfg, childCfg] }, factory);
    for (let i = 0; i < 90; i++) pa.update(1 / 60);
    const child = created[0];
    const cSnap = child ? child.getSnapshot() : null;
    const childMeshX = child ? child.getMesh().position.x : 0;
    const worldXs: number[] = cSnap
      ? cSnap.particles.map((p: any) => childMeshX + p.x)
      : [];
    const spread =
      worldXs.length > 1 ? Math.max(...worldXs) - Math.min(...worldXs) : 0;
    chk(
      '子发射器 mesh 跟随父粒子当前位置（1.5s 后 ≈15）',
      !!child && Math.abs(childMeshX - pa.particles[0].x) < 1e-6,
      `childMeshX=${childMeshX.toFixed(3)} parentX=${pa.particles[0].x.toFixed(
        3
      )}`
    );
    chk(
      'World 子粒子沿 0..15 轨迹散布（旧实现全部堆在 0，spread≈0）',
      worldXs.length >= 5 && spread > 5 && Math.max(...worldXs) > 10,
      `n=${worldXs.length} spread=${spread.toFixed(3)} x=${worldXs
        .slice(0, 5)
        .map((v) => v.toFixed(2))
        .join(',')}`
    );
  }

  console.log('');
  console.log(`结果：pass=${pass} fail=${fail}`);
  if (fail) process.exit(1);
}

main();
