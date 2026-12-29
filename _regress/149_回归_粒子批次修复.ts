/**
 * 149 · 回归：粒子批次修复（2026-12-28）
 *
 * 钉住本批四处运行时修复：
 *   ① 背景粒子 `looping=false`（解码器按 prefab 真值输出后）只跑一个发射周期；
 *   ② 粒子贴图保留 mipmap（LinearMipmapNearest + Bilinear），含 mask02 / raodong /
 *      trail 独立材质槽；
 *   ③ Trail 叠加在默认图元上：Billboard/Stretched/Horizontal/Vertical + Trail 同时
 *      生成 base quad 与丝带（trailSep 拆成 materialIndex 0/1 两个 group），只有
 *      RenderMode=None(5) 才只画丝带；
 *   ④ ShapeModule.m_Rotation 的 3D 旋转（rotX/rotY）对全部形状生效（Aurora_S5
 *      Cone m_Rotation.x=90° 底面从 XY 转到 XZ → 屏幕竖线段；锥轴本地 +Z → -Y）；
 *   ⑤ Billboard + RenderAlignment=Velocity 用实际每帧速度 rvx/rvy（而不是出生
 *      startSpeed=0 的 p.vx/p.vy）。
 *
 * 用法：npx ts-node --transpile-only _regress/149_回归_粒子批次修复.ts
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
function chk(label: string, cond: boolean, detail = ''): void {
  if (cond) pass++;
  else fail++;
  console.log(
    `   [${cond ? 'OK  ' : '✗!  '}] ${label}${detail ? '   ' + detail : ''}`
  );
}
const near = (a: number, b: number, eps = 1e-4): boolean =>
  Math.abs(a - b) <= eps;
const K = (a: number): any => ({ mode: 0, a, b: a });

function makeBase(over: any = {}): any {
  const c: any = {
    type: 'particle',
    name: 't149',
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
      boxZ: 1,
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

function geom(a: any): {
  n: number;
  pos: Float32Array;
  groups: any[];
} {
  return {
    n: a.geometry.drawRange.count,
    pos: a.geometry.getAttribute('position').array as Float32Array,
    groups: a.geometry.groups || [],
  };
}

function main(): void {
  console.log('='.repeat(78));
  console.log(
    '149 · 粒子批次修复（looping / mipmap / trail quad / shape 3D / billboard vel）'
  );
  console.log('='.repeat(78));

  /* ── ① looping=false 只跑一个周期 ── */
  {
    console.log('\n[1] looping=false 发射契约（SakuyaMako 风车 wind01 根因）');
    const mk = (looping: boolean | undefined): any =>
      makeBase({
        cycleSec: 1,
        maxNumParticles: 20,
        startLifetime: K(99999),
        startSize: K(1),
        emission: {
          rateOverTime: K(0),
          bursts: [{ time: 0, count: K(1) }],
        },
        ...(looping === undefined ? {} : { looping }),
      });
    const run = (cfg: any, steps: number): any => {
      const a: any = new ParticleAnimator(cfg, new THREE.Texture());
      for (let i = 0; i < steps; i++) a.update(0.3); // 2.7s → 3 个周期起点
      return a;
    };
    const off = run(mk(false), 9);
    const on = run(mk(true), 9);
    const omitted = run(
      (() => {
        const c = mk(true);
        delete c.looping;
        return c;
      })(),
      9
    );
    chk(
      'looping=false：2.7s 内只发 1 颗（旧实现每周期重发 → 叠到 20 颗）',
      off.particles.length === 1,
      `n=${off.particles.length}`
    );
    chk(
      'looping=true / 缺省 true：每个 cycleSec 重发（2.7s ⇒ 3 颗）',
      on.particles.length === 3 && omitted.particles.length === 3,
      `on=${on.particles.length} omitted=${omitted.particles.length}`
    );
  }

  /* ── ② 粒子贴图保留 mipmap ── */
  {
    console.log(
      '\n[2] 粒子贴图 mipmap + Bilinear（Juewa/Mist 椒盐、Aurora 摩尔纹根因）'
    );
    const cfg = makeBase({
      maskFileName: 'm.png',
      mask02FileName: 'm2.png',
      trail: {
        enabled: true,
        lifetime: 0.5,
        minVertexDistance: 0.1,
        width: K(1),
        textureMode: 0,
        colorOverTrailAlpha: [],
        colorOverLifetimeAlpha: [],
        maxPoints: 8,
        textureFileName: 'tr.png',
        maskFileName: 'trm.png',
      },
    });
    const texs: any[] = [];
    for (let i = 0; i < 6; i++) texs.push(new THREE.Texture());
    const [mainTex, maskTex, rao, trailTex, trailMaskTex, mask02Tex] = texs;
    const a: any = new ParticleAnimator(
      cfg,
      mainTex,
      maskTex,
      undefined,
      0,
      rao,
      trailTex,
      trailMaskTex,
      mask02Tex
    );
    const allMip = texs.every(
      (t) =>
        t.generateMipmaps === true &&
        t.minFilter === THREE.LinearMipmapNearestFilter &&
        t.magFilter === THREE.LinearFilter &&
        t.premultiplyAlpha === false
    );
    chk(
      '主/mask/mask02/raodong/trail/trailMask 六个槽全部 generateMipmaps=true + LinearMipmapNearest + Linear mag',
      allMip,
      texs
        .map(
          (t) => `gm=${t.generateMipmaps} min=${t.minFilter} mag=${t.magFilter}`
        )
        .join(' | ')
    );
    const v1 = mainTex.version;
    new ParticleAnimator(
      cfg,
      mainTex,
      maskTex,
      undefined,
      0,
      rao,
      trailTex,
      trailMaskTex,
      mask02Tex
    );
    chk(
      '同一贴图重复构造且属性未变时不反复 needsUpdate（不重复上传）',
      mainTex.version === v1,
      `v=${v1}->${mainTex.version}`
    );
    // mask / wrap 语义未变
    chk(
      'wrap 语义保持：clamp 默认、trail 独立槽 Repeat',
      mainTex.wrapS === THREE.ClampToEdgeWrapping &&
        mainTex.wrapT === THREE.ClampToEdgeWrapping &&
        trailTex.wrapS === THREE.RepeatWrapping &&
        trailTex.wrapT === THREE.RepeatWrapping
    );
    void a;
  }

  /* ── ③ Trail 叠加默认图元（仅 renderMode=5 跳过）── */
  {
    console.log('\n[3] Trail 粒子默认图元 + 丝带（trailSep group 0/1）');
    const mkTrail = (renderMode: number): any =>
      makeBase({
        maxNumParticles: 1,
        startLifetime: K(10),
        startSize: K(4),
        startSizeY: K(4),
        startSpeed: K(0),
        velocity: { enabled: true, x: K(2), y: K(0), speedModifier: 1 },
        emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
        renderer: {
          renderMode,
          alignment: 2,
          pivot: [0, 0, 0],
          flip: [0, 0, 0],
        },
        trail: {
          enabled: true,
          lifetime: 0.5,
          minVertexDistance: 0.1,
          width: K(1),
          textureMode: 0,
          colorOverTrailAlpha: [],
          colorOverLifetimeAlpha: [],
          maxPoints: 8,
          textureFileName: 'tr.png',
          maskFileName: 'trm.png',
        },
      });
    const run = (renderMode: number): any => {
      const cfg = mkTrail(renderMode);
      const a: any = new ParticleAnimator(
        cfg,
        new THREE.Texture(),
        null,
        undefined,
        0,
        null,
        new THREE.Texture(),
        new THREE.Texture()
      );
      for (let i = 0; i < 4; i++) a.update(0.1);
      return a;
    };
    const b0 = run(0);
    const g0 = geom(b0);
    chk(
      'Billboard(0)+Trail：group0 material0 = 6 个 base quad 顶点，group1 material1 = 24 个丝带顶点，drawRange=30',
      b0.mesh.material.length === 2 &&
        g0.groups.length === 2 &&
        g0.groups[0].materialIndex === 0 &&
        g0.groups[0].count === 6 &&
        g0.groups[1].materialIndex === 1 &&
        g0.groups[1].count === 24 &&
        g0.n === 30,
      `groups=${JSON.stringify(g0.groups)} n=${g0.n}`
    );
    const p = b0.particles[0];
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;
    for (let i = 0; i < 6; i++) {
      const x = g0.pos[i * 3] - p.x;
      const y = g0.pos[i * 3 + 1] - p.y;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    chk(
      'Billboard base quad 尺寸 = startSize 4×4（围绕粒子当前位置）',
      near(maxX - minX, 4, 1e-3) && near(maxY - minY, 4, 1e-3),
      `w=${(maxX - minX).toFixed(3)} h=${(maxY - minY).toFixed(3)}`
    );
    const b5 = run(5);
    const g5 = geom(b5);
    chk(
      'RenderMode=None(5)+Trail：只画丝带（无 material0 group，共 24 顶点）',
      !g5.groups.some((gr: any) => gr.materialIndex === 0) &&
        g5.groups.length === 1 &&
        g5.groups[0].materialIndex === 1 &&
        g5.groups[0].count === 24 &&
        g5.n === 24,
      `groups=${JSON.stringify(g5.groups)} n=${g5.n}`
    );
    for (const mode of [1, 2, 3]) {
      const gm = geom(run(mode));
      chk(
        `RenderMode=${mode}+Trail 同样生成 base quad（group0=6）+ 丝带`,
        gm.groups.length === 2 &&
          gm.groups[0].materialIndex === 0 &&
          gm.groups[0].count === 6 &&
          gm.groups[1].count === 24,
        `groups=${JSON.stringify(gm.groups)}`
      );
    }
  }

  /* ── ④ Shape m_Rotation.x=90 / m_Rotation.y=90 3D 旋转 ── */
  {
    console.log('\n[4] ShapeModule.m_Rotation 3D 旋转（rotX/rotY）');
    const theta = (-98.358141 * Math.PI) / 180;
    const qz = [0, 0, Math.sin(theta / 2), Math.cos(theta / 2)];
    const coneCfg = (rotX: number): any =>
      makeBase({
        maxNumParticles: 200,
        nodeQuat: qz,
        unitScale: 1,
        localScale: 1,
        emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(200) }] },
        shape: {
          enabled: true,
          type: 4,
          angle: 20,
          radius: 242,
          length: 5,
          radiusThickness: 0,
          arc: 360,
          arcMode: 0,
          boxX: 0.5,
          boxY: 1,
          boxZ: 1,
          offsetX: 0,
          offsetY: 0,
          rotZ: 0,
          rotX,
          rotY: 0,
        },
      });
    const run = (cfg: any): any => {
      const a: any = new ParticleAnimator(cfg, new THREE.Texture());
      a.update(1 / 60);
      return a;
    };
    const a90 = run(coneCfg(90));
    const dx = Math.cos(theta);
    const dy = Math.sin(theta);
    let maxPerp = 0;
    let minAlong = Infinity;
    let maxAlong = -Infinity;
    for (const pt of a90.particles) {
      const along = pt.x * dx + pt.y * dy;
      const perp = -pt.x * dy + pt.y * dx;
      maxPerp = Math.max(maxPerp, Math.abs(perp));
      minAlong = Math.min(minAlong, along);
      maxAlong = Math.max(maxAlong, along);
    }
    chk(
      'Cone m_Rotation.x=90°：200 颗出生点全部落在线段上（⊥偏差≈0，沿轴跨度≈242）',
      a90.particles.length === 200 &&
        maxPerp < 1e-3 &&
        near(maxAlong - minAlong, 242, 3),
      `perp=${maxPerp.toExponential(2)} span=${(maxAlong - minAlong).toFixed(
        3
      )}`
    );
    const a0 = run(coneCfg(0));
    let r0 = 0;
    for (const pt of a0.particles) {
      r0 = Math.max(r0, Math.abs(-pt.x * dy + pt.y * dx));
    }
    chk(
      'rotX=0（旧 config）仍按 XY 底面椭圆环展开（⊥跨度>50，零回归）',
      r0 > 50,
      `perpMax=${r0.toFixed(2)}`
    );

    // 锥轴：本地 +Z 经 Rx(90) → 本地 -Y，再经节点 Z 旋转 −90° → 屏幕 −X
    const axisCfg = makeBase({
      maxNumParticles: 1,
      nodeQuat: [0, 0, -Math.SQRT1_2, Math.SQRT1_2],
      startSpeed: K(10),
      startLifetime: K(10),
      shape: {
        enabled: true,
        type: 4,
        angle: 0,
        radius: 0,
        length: 5,
        radiusThickness: 0,
        arc: 360,
        arcMode: 0,
        boxX: 1,
        boxY: 1,
        boxZ: 1,
        offsetX: 0,
        offsetY: 0,
        rotZ: 0,
        rotX: 90,
        rotY: 0,
      },
    });
    const ax = run(axisCfg);
    const ap = ax.particles[0];
    chk(
      'Cone 轴向：本地 +Z --Rx90--> 本地 -Y --节点 Z-90°--> 屏幕 -X',
      !!ap &&
        near(ap.vx, -10, 1e-4) &&
        near(ap.vy, 0, 1e-4) &&
        near(ap.vz, 0, 1e-4),
      ap
        ? `v=(${ap.vx.toFixed(3)},${ap.vy.toFixed(3)},${ap.vz.toFixed(3)})`
        : 'none'
    );

    // 非 nodeQuat 路径：Circle rotY=90 从 XY 平面转到 ZY 平面 → 屏幕竖线；
    // Box rotX=90 把盒体 XY 面转进 XZ → 屏幕沿 X 的线段（共用 rotShape3）。
    const circleY = run(
      makeBase({
        maxNumParticles: 60,
        emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(60) }] },
        shape: {
          enabled: true,
          type: 10,
          radius: 100,
          radiusThickness: 1,
          arc: 360,
          arcMode: 0,
          boxX: 1,
          boxY: 1,
          boxZ: 1,
          offsetX: 0,
          offsetY: 0,
          rotZ: 0,
          rotX: 0,
          rotY: 90,
        },
      })
    );
    let maxXc = 0;
    let maxYc = 0;
    for (const pt of circleY.particles) {
      maxXc = Math.max(maxXc, Math.abs(pt.x));
      maxYc = Math.max(maxYc, Math.abs(pt.y));
    }
    chk(
      'Circle(10) m_Rotation.y=90°：屏幕投影成沿 Y 的竖线（x≈0、|y|≈0..100）',
      maxXc < 1e-3 && maxYc > 60,
      `maxX=${maxXc.toExponential(2)} maxY=${maxYc.toFixed(2)}`
    );
    const boxX = run(
      makeBase({
        maxNumParticles: 60,
        emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(60) }] },
        shape: {
          enabled: true,
          type: 5,
          angle: 25,
          radius: 1,
          radiusThickness: 1,
          arc: 360,
          arcMode: 0,
          boxX: 100,
          boxY: 40,
          boxZ: 1,
          offsetX: 0,
          offsetY: 0,
          rotZ: 0,
          rotX: 90,
          rotY: 0,
        },
      })
    );
    let maxYb = 0;
    let minXb = Infinity;
    let maxXb = -Infinity;
    for (const pt of boxX.particles) {
      maxYb = Math.max(maxYb, Math.abs(pt.y));
      minXb = Math.min(minXb, pt.x);
      maxXb = Math.max(maxXb, pt.x);
    }
    // 2026-12-29 P1: Box now samples the 3D volume (boxZ=1 ⇒ local z ±0.5),
    // which Rx(90) projects onto screen Y (wallpaper unit scale ~0.985).
    chk(
      'Box(5) m_Rotation.x=90°：XY 面转进 XZ，z 深度(±0.5) 投影为 y 范围、x 跨度≈100',
      maxYb <= 0.5 * 1.1 &&
        maxYb > 0.2 &&
        maxXb - minXb > 90 &&
        maxXb - minXb <= 100.001,
      `maxY=${maxYb.toFixed(3)} xSpan=${(maxXb - minXb).toFixed(3)}`
    );

    // 组合 X+Y：Unity Euler 顺序 Z→X→Y（矩阵 Ry·Rx·Rz）。
    // Benten_S3 fx_greet_xuehua：type=8, rotX=90, rotY=90, startSpeed=7。
    // 本地 +Z --Rx90--> -Y --Ry90--> -Y（旧顺序 Rx·Ry·Rz 会得到 +X，差 90°）。
    const bentenCfg = makeBase({
      maxNumParticles: 1,
      nodeQuat: [0, 0, 0, 1],
      startSpeed: K(7),
      startLifetime: K(10),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      shape: {
        enabled: true,
        type: 8,
        angle: 0,
        radius: 0,
        length: 5,
        radiusThickness: 0,
        arc: 360,
        arcMode: 0,
        boxX: 1,
        boxY: 1,
        boxZ: 1,
        offsetX: 0,
        offsetY: 0,
        rotZ: 0,
        rotX: 90,
        rotY: 90,
      },
    });
    const benten = run(bentenCfg);
    const bp = benten.particles[0];
    chk(
      'ConeVolume(8) rotX=90,rotY=90 +Z 轴向：Unity Z→X→Y 得 -Y（旧顺序得 +X，差 90°）',
      !!bp &&
        near(bp.vx, 0, 1e-4) &&
        near(bp.vy, -7, 1e-4) &&
        near(bp.vz, 0, 1e-4),
      bp
        ? `v=(${bp.vx.toFixed(3)},${bp.vy.toFixed(3)},${bp.vz.toFixed(3)})`
        : 'none'
    );
    chk(
      'ConeVolume(8) 组合旋转的轴向位移同样落在 -Y（屏幕 x≈0、y∈[-5,0]）',
      !!bp && Math.abs(bp.x) < 1e-3 && bp.y <= 1e-6 && bp.y >= -5.001,
      bp
        ? `p=(${bp.x.toFixed(3)},${bp.y.toFixed(3)},${bp.z.toFixed(3)})`
        : 'none'
    );

    // Box(5) 组合 X+Y：原 XY 面法向 +Z → -Y（平面落 XZ）；位置 (x,y,0) →
    // Rx90 得 (x,0,y) → Ry90 得 (y,0,-x)：屏幕 x = 原 y（跨度=boxY=40），
    // 屏幕 y=0，深度 z = -原 x（跨度=boxX=100）。
    const boxXY = run(
      makeBase({
        maxNumParticles: 200,
        emission: {
          rateOverTime: K(0),
          bursts: [{ time: 0, count: K(200) }],
        },
        shape: {
          enabled: true,
          type: 5,
          angle: 25,
          radius: 1,
          radiusThickness: 1,
          arc: 360,
          arcMode: 0,
          boxX: 100,
          boxY: 40,
          boxZ: 1,
          offsetX: 0,
          offsetY: 0,
          rotZ: 0,
          rotX: 90,
          rotY: 90,
        },
      })
    );
    let maxYxy = 0;
    let maxAbsXxy = 0;
    let maxAbsZxy = 0;
    for (const pt of boxXY.particles) {
      maxYxy = Math.max(maxYxy, Math.abs(pt.y));
      maxAbsXxy = Math.max(maxAbsXxy, Math.abs(pt.x));
      maxAbsZxy = Math.max(maxAbsZxy, Math.abs(pt.z));
    }
    chk(
      'Box(5) rotX=90,rotY=90：3D 体积经 Z→X→Y 旋转，|x| 受 boxY=40、|z| 受 boxX=100、y 含 boxZ/2',
      boxXY.particles.length === 200 &&
        maxYxy <= 0.5 * 1.1 &&
        maxYxy > 0.2 &&
        maxAbsXxy <= 20.001 &&
        maxAbsXxy > 16 &&
        maxAbsZxy <= 50.001 &&
        maxAbsZxy > 40,
      `maxY=${maxYxy.toFixed(3)} max|X|=${maxAbsXxy.toFixed(
        2
      )} max|Z|=${maxAbsZxy.toFixed(2)}`
    );
  }

  /* ── ⑤ Billboard + RenderAlignment=Velocity 用实际每帧速度 ── */
  {
    console.log(
      '\n[5] Billboard RenderAlignment=Velocity 用实际速度（rvx/rvy）'
    );
    const mk = (vx: number, vy: number, startRot: number): any =>
      makeBase({
        maxNumParticles: 1,
        startLifetime: K(10),
        startSize: K(4),
        startSizeY: K(4),
        startSpeed: K(0), // Aurora_S5 yinpu_q：运动全部来自 VelocityModule
        startRotation: K(startRot),
        velocity: { enabled: true, x: K(vx), y: K(vy), speedModifier: 1 },
        emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
        renderer: {
          renderMode: 0,
          alignment: 4, // Velocity
          pivot: [0, 0, 0],
          flip: [0, 0, 0],
        },
      });
    const edgeAng = (vx: number, vy: number, startRot: number): number => {
      const a: any = new ParticleAnimator(
        mk(vx, vy, startRot),
        new THREE.Texture()
      );
      for (let i = 0; i < 3; i++) a.update(1 / 60);
      const pos = a.geometry.getAttribute('position').array as Float32Array;
      const dx = pos[3] - pos[0];
      const dy = pos[4] - pos[1];
      return Math.atan2(dy, dx);
    };
    const a1 = edgeAng(0, -10, 0.6);
    const exp1 = Math.atan2(-10, 0) - 0.6;
    const a2 = edgeAng(3, 4, 0.6);
    const exp2 = Math.atan2(4, 3) - 0.6;
    chk(
      'startSpeed=0 + VelocityModule y=-10：quad 朝向 = 速度角 - startRotation（不丢 Z roll）',
      near(a1, exp1, 1e-3),
      `ang=${a1.toFixed(4)} exp=${exp1.toFixed(4)}`
    );
    chk(
      'VelocityModule (3,4)：quad 朝向 = atan2(4,3) - startRotation',
      near(a2, exp2, 1e-3),
      `ang=${a2.toFixed(4)} exp=${exp2.toFixed(4)}`
    );
  }

  console.log('');
  console.log(`结果：pass=${pass} fail=${fail}`);
  if (fail) process.exit(1);
}

main();
