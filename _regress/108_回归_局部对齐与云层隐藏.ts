/**
 * 108 · 回归：**Local 对齐（alignment=2）消费 nodeRotZ** + **S9 云层保留（mesh renderer +
 * clipToDesignFrame 画幅裁剪）**
 *
 * ## 背景（Bug 2：S9 盛夏游乐场 · yun 云层）
 *
 * 1. `Asuna_S9_Background` 的 `Layer_01/FX/Effect/yun` 在原游戏里是**设计画幅之外**的
 *    上层云带（原游戏屏幕不可见）。壁纸的 `fitAspect:"width"` 在 16:9/16:10 会把纵向
 *    可见范围放大到设计画幅之外，于是这条云带被画进标题栏上方区域。
 *    ⇒ 最终方案：**保留 yun**（不再从 config 删除），补齐 prefab 的 `renderer.mesh`
 *    （FX_Model_ZC_Plane13、renderMode=4、alignment=2）并用 `clipToDesignFrame: true`
 *    把渲染裁剪到「原游戏设计画幅」在云层 z 平面的世界矩形（还原原游戏可见范围；
 *    原游戏只露出底部约 6px 全透明区）。`DT` 从两份 S9 配置同步校验。
 * 2. 引擎侧真 bug：prefab 给 yun 标了 `renderer.alignment = 2 (Local)` 且节点
 *    `nodeRotZ = -15.912°`；旧实现的 `p.rot` 只取 `startRotation`（+ tilt），
 *    把 Local 当成 View 处理（注释误称前四档投影等价）。Unity 的 Local 语义是
 *    *"aligned to the Transform component"* ⇒ 图元朝向必须叠上 `nodeRotZ`。
 *    这里用合成三角网格钉住方向（View/World 不受影响，Local 叠加；Velocity 不变）。
 * 3. 顺带钉住 `_UV_t` 漂移语义：`uv.enabled=false` 时仍按 shader 公式
 *    `texUV = _UV_t·t + in_TEXCOORD0` 漂移（yun 的 uv 模块本来就是关的），
 *    `uv.wrap='repeat'` 时贴图设为 RepeatWrapping。
 *
 * ## 用法
 *
 *   cd <仓库根目录>
 *   npx ts-node --transpile-only _regress/108_回归_局部对齐与云层隐藏.ts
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
const { bindParticleScene } = require(path.join(
  ROOT,
  'packages',
  'spine-particle-runtime',
  'src',
  'sceneBridge'
));
const GLOBAL_T = 7.5;
bindParticleScene({ getGlobalTime: () => GLOBAL_T });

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
const near = (a: number, b: number, eps = 1e-4) => Math.abs(a - b) <= eps;
const K = (a: number) => ({ mode: 0, a, b: a });

const REAL_CFG = path.join(
  ROOT,
  'demo',
  'S9_盛夏游乐场',
  'assets',
  'config.json'
);
const PUB_CFG = path.join(ROOT, 'public', 'assets', 'config.json');

function loadJsonc(fn: string): any {
  let s = fs.readFileSync(fn, 'utf8').replace(/^\uFEFF/, '');
  s = s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  s = s.replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(s);
}

/** 干净基底：单粒子、无形状（粒子固定在原点）、尺寸 100×100（世界单位=prefab） */
function makeBase(): any {
  return {
    type: 'particle',
    name: 't108',
    textureFileName: 'FX_cf_yun011.png',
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
      driftY: 0,
      wrap: 'clamp',
    },
    customData: {
      enabled: false,
      offon: 0,
      curve: K(0),
    },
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
    position: { x: 0, y: 0, z: -1000 },
    groupRotation: null,
  };
}

function run(cfg: any, steps = 1, dt = 0.05) {
  const a: any = new ParticleAnimator(cfg, new THREE.Texture());
  for (let i = 0; i < steps; i++) {
    a.update(dt);
  }
  const pos = a.geometry.getAttribute('position').array as Float32Array;
  const uvv = a.geometry.getAttribute('uv').array as Float32Array;
  const cnt = a.geometry.drawRange.count;
  const vs: number[][] = [];
  for (let i = 0; i < Math.min(cnt, 6); i++) {
    vs.push([pos[i * 3], pos[i * 3 + 1]]);
  }
  return { anim: a, cnt, vs, uv0: cnt > 0 ? [uvv[0], uvv[1]] : null };
}

function main() {
  console.log('='.repeat(78));
  console.log(
    '108 · Local 对齐（nodeRotZ） + S9 屏幕外云层隐藏 + _UV_t 漂移语义'
  );
  console.log('='.repeat(78));

  /* ── ① Local 对齐：三角网格 [0,0]-[1,0]-[0,1]，nodeRotZ=-90° ── */
  console.log('');
  console.log('[1] renderer.alignment = 2 (Local) 应用节点旋角 nodeRotZ');

  const TRI = {
    positions: [0, 0, 1, 0, 0, 1],
    uv0: [0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2],
  };

  const mk = (alignment: number, nodeRotZ: number) => {
    const c = makeBase();
    c.nodeRotZ = nodeRotZ;
    c.renderer = { renderMode: 4, mesh: TRI, alignment };
    return c;
  };

  const R0 = run(mk(0, -90));
  chk(
    'alignment=0 (View)：nodeRotZ=-90° 不影响朝向（顶点1 仍在 +X）',
    R0.cnt === 3 && near(R0.vs[1][0], 100, 1e-3) && near(R0.vs[1][1], 0, 1e-3),
    `v1=(${R0.vs[1][0]}, ${R0.vs[1][1]})`
  );

  const R2 = run(mk(2, -90));
  chk(
    'alignment=2 (Local)：nodeRotZ=-90° ⇒ 顶点1 由 +X 转到 −Y',
    R2.cnt === 3 && near(R2.vs[1][0], 0, 1e-3) && near(R2.vs[1][1], -100, 1e-3),
    `v1=(${R2.vs[1][0]}, ${R2.vs[1][1]})`
  );
  chk(
    'alignment=2 (Local)：顶点2 (0,1) 由 +Y 转到 +X',
    near(R2.vs[2][0], 100, 1e-3) && near(R2.vs[2][1], 0, 1e-3),
    `v2=(${R2.vs[2][0]}, ${R2.vs[2][1]})`
  );

  const R2z = run(mk(2, 0));
  chk(
    'alignment=2 且 nodeRotZ=0 ⇒ 与 alignment=0 逐位相同（零回归）',
    R2z.vs.every(
      (v: number[], i: number) => v[0] === R0.vs[i][0] && v[1] === R0.vs[i][1]
    )
  );

  const R1 = run(mk(1, -90));
  chk(
    'alignment=1 (World)：nodeRotZ=-90° 不旋转（仅 Local 档消费）',
    near(R1.vs[1][0], 100, 1e-3) && near(R1.vs[1][1], 0, 1e-3)
  );

  // 非网格（quad）的 Local 对齐也应旋转：StartSizeX 200 / Y 100，rotZ=-90 → 宽100 高200
  const Q = makeBase();
  Q.nodeRotZ = -90;
  Q.startSize = K(200);
  Q.startSizeY = K(100);
  Q.size3D = true;
  Q.renderer = { renderMode: 0, alignment: 2 };
  const RQ = run(Q);
  let qx0 = Infinity,
    qx1 = -Infinity,
    qy0 = Infinity,
    qy1 = -Infinity;
  for (const v of RQ.vs) {
    qx0 = Math.min(qx0, v[0]);
    qx1 = Math.max(qx1, v[0]);
    qy0 = Math.min(qy0, v[1]);
    qy1 = Math.max(qy1, v[1]);
  }
  chk(
    'billboard + Local：200×100 的 quad 转 90° 后包围盒 100×200',
    near(qx1 - qx0, 100, 1e-3) && near(qy1 - qy0, 200, 1e-3),
    `w=${qx1 - qx0} h=${qy1 - qy0}`
  );

  /* ── ② _UV_t 漂移：uv.enabled=false 也生效；repeat 设 RepeatWrapping ── */
  console.log('');
  console.log('[2] _UV_t 漂移（材质用全局 _Time.y，非 systemTime）');
  const UV = makeBase();
  UV.uv = {
    enabled: false,
    tilesX: 1,
    tilesY: 1,
    cycles: 1,
    animationType: 0,
    frameOverTime: null,
    driftX: -0.008,
    driftY: 0,
    wrap: 'repeat',
  };
  const dt = 1 / 3;
  const steps = 15; // systemTime = 5 s, while global _Time.y is pinned to GLOBAL_T
  const RUV = run(UV, steps, dt);
  const t = GLOBAL_T;
  chk(
    'uv.enabled=false + driftX=-0.008 ⇒ 顶点0 的 u = -0.008·_Time.y（≠ systemTime）',
    !!RUV.uv0 && near(RUV.uv0[0], -0.008 * t, 1e-5),
    `u=${RUV.uv0 && RUV.uv0[0]} 期望=${-0.008 * t}`
  );
  chk('driftY=0 ⇒ v 不变（仍为 0）', !!RUV.uv0 && near(RUV.uv0[1], 0, 1e-6));
  const mat = RUV.anim.mesh.material;
  const map = mat.uniforms.uMap.value;
  chk(
    'uv.wrap=repeat ⇒ 贴图 wrapS/wrapT = RepeatWrapping',
    map.wrapS === THREE.RepeatWrapping && map.wrapT === THREE.RepeatWrapping
  );

  const UVc = JSON.parse(JSON.stringify(UV));
  UVc.uv.wrap = 'clamp';
  const RUVc = run(UVc, 1, dt);
  const mapC = RUVc.anim.mesh.material.uniforms.uMap.value;
  chk(
    'uv.wrap=clamp ⇒ ClampToEdgeWrapping',
    mapC.wrapS === THREE.ClampToEdgeWrapping &&
      mapC.wrapT === THREE.ClampToEdgeWrapping
  );

  /* ── ③ S9 配置：保留 yun（mesh renderer + clipToDesignFrame） ── */
  console.log('');
  console.log(
    '[3] S9 配置：保留 yun 云层（mesh renderer + clipToDesignFrame）'
  );
  const cfgs: Array<[string, string]> = [];
  if (fs.existsSync(REAL_CFG)) cfgs.push(['demo (tracked)', REAL_CFG]);
  if (fs.existsSync(PUB_CFG)) cfgs.push(['public', PUB_CFG]);
  chk('找到至少一份 S9 配置', cfgs.length > 0);
  for (const [label, fn] of cfgs) {
    const c = loadJsonc(fn);
    const ps: any[] = (c.meshes || []).filter(
      (m: any) => m.type === 'particle'
    );
    const yun = ps.find((m: any) => m.name === 'yun');
    chk(`${label}: 保留 yun 粒子（不再从配置删除）`, !!yun);
    const rd = yun && yun.renderer;
    chk(
      `${label}: yun 为 Mesh 渲染器（renderMode=4 / alignment=2 / mesh 顶点-UV-索引齐全）`,
      !!rd &&
        rd.renderMode === 4 &&
        rd.alignment === 2 &&
        !!rd.mesh &&
        Array.isArray(rd.mesh.positions) &&
        rd.mesh.positions.length >= 32 &&
        Array.isArray(rd.mesh.uv0) &&
        rd.mesh.uv0.length >= 32 &&
        Array.isArray(rd.mesh.indices) &&
        rd.mesh.indices.length >= 3
    );
    chk(
      `${label}: yun 开启 clipToDesignFrame（裁剪到原游戏可见范围）`,
      !!yun && yun.clipToDesignFrame === true
    );
    chk(
      `${label}: 其余 7 组粒子仍在`,
      ['qiqiu', 'niao', 'motianl', 'chexiang', 'star', 'saoguang'].every((n) =>
        ps.some(
          (m: any) =>
            m.name === n || (n === 'chexiang' && m.name === 'chexiang (1)')
        )
      ),
      ps.map((m: any) => m.name).join(',')
    );
    chk(
      `${label}: 除 yun 外其余粒子组 driftX/driftY 均 0`,
      ps
        .filter((m: any) => m.name !== 'yun')
        .every(
          (m: any) =>
            !m.uv ||
            ((!m.uv.driftX || m.uv.driftX === 0) &&
              (!m.uv.driftY || m.uv.driftY === 0))
        )
    );
  }

  /* ── ④ 画幅裁剪：按 designFrame.rectAtZ 计算 mesh 本地矩形并片元 discard ── */
  console.log('');
  console.log(
    '[4] clipToDesignFrame：设计画幅矩形 → mesh 本地坐标 → 片元 discard'
  );
  const SceneMod = require(path.join(ROOT, 'src', 'initScene'));
  const origRect = SceneMod.designFrame.rectAtZ;
  try {
    SceneMod.designFrame.rectAtZ = (_z: number) => ({
      left: -1000,
      right: 1600,
      bottom: -500,
      top: 700,
    });
    const CL = makeBase();
    CL.position = { x: 100, y: 200, z: -1454 };
    CL.clipToDesignFrame = true;
    const RClip = run(CL);
    const un = RClip.anim.mesh.material.uniforms;
    chk('clipToDesignFrame ⇒ uClipOn = 1', un.uClipOn.value === 1);
    const cr = un.uClipRect.value;
    chk(
      'uClipRect = 设计画幅世界矩形 − mesh.position（xmin,xmax,ymin,ymax）',
      near(cr.x, -1100, 1e-3) &&
        near(cr.y, 1500, 1e-3) &&
        near(cr.z, -700, 1e-3) &&
        near(cr.w, 500, 1e-3),
      `(${cr.x}, ${cr.y}, ${cr.z}, ${cr.w})`
    );
    chk(
      '片元着色器含 uClipOn 判定 + discard',
      /uClipOn\s*>\s*0\.5[\s\S]*discard/.test(
        RClip.anim.mesh.material.fragmentShader
      )
    );
    const CL2 = makeBase();
    const RClip2 = run(CL2);
    chk(
      '缺省 clipToDesignFrame=false ⇒ uClipOn = 0（旧工程零影响）',
      RClip2.anim.mesh.material.uniforms.uClipOn.value === 0
    );
  } finally {
    SceneMod.designFrame.rectAtZ = origRect;
  }

  /* ── ⑤ nodeQuat Local 对齐（3D 旋转在屏幕上的 2D 基，含镜像）+ 材质槽 ST ── */
  console.log('');
  console.log(
    '[5] nodeQuat + Local 对齐（屏幕 2D 基 / 180°翻转镜像）+ 材质槽 Tiling/Offset'
  );

  // 180° 绕 Y：屏幕 2D 上是水平镜像（x→−x, y 不变）。旧实现只叠 nodeRotZ（此处 -90°）
  // 会转成 (0,-100)/(100,0)；正确结果应忽略 nodeRotZ 并镜像 ⇒ (-100,0)/(0,100)。
  const NQ = mk(2, -90);
  NQ.nodeQuat = [0, 1, 0, 0];
  const RNQ = run(NQ);
  chk(
    'Mesh + Local + nodeQuat(180°Y)：顶点1 水平镜像到 (−100, 0)',
    RNQ.cnt === 3 &&
      near(RNQ.vs[1][0], -100, 1e-3) &&
      near(RNQ.vs[1][1], 0, 1e-3),
    `v1=(${RNQ.vs[1][0]}, ${RNQ.vs[1][1]})`
  );
  chk(
    'Mesh + Local + nodeQuat(180°Y)：顶点2 (0,1) 保持 (0, 100)',
    near(RNQ.vs[2][0], 0, 1e-3) && near(RNQ.vs[2][1], 100, 1e-3),
    `v2=(${RNQ.vs[2][0]}, ${RNQ.vs[2][1]})`
  );

  // glow03 类倾斜的 180° 翻转：R = 2aaᵀ − I（a=(0.173648, 0.984808, 0)）
  // 局部 (50,-50) → (−64.095, −29.886)。
  const NQ2 = makeBase();
  NQ2.nodeRotZ = 20;
  NQ2.nodeQuat = [0.173648164, 0.984807789, 0, 0];
  NQ2.renderer = { renderMode: 0, alignment: 2 };
  const RNQ2 = run(NQ2);
  chk(
    'Quad + Local + nodeQuat(180° 绕 (0.174,0.985))：局部 (50,-50) → (−64.095, −29.886)',
    near(RNQ2.vs[1][0], -64.095, 1e-2) && near(RNQ2.vs[1][1], -29.886, 1e-2),
    `v1=(${RNQ2.vs[1][0]}, ${RNQ2.vs[1][1]})`
  );

  // 材质槽 ST：主贴图 `(uv + drift) × scale + offset`；_mask `uv × maskScale + maskOffset`
  const ST = makeBase();
  ST.uv.driftX = 0.06;
  ST.textureUvScale = [-2.5, 1.5];
  ST.textureUvOffset = [0.25, -0.1];
  ST.maskUvScale = [1, -1];
  ST.maskUvOffset = [0, -0.01];
  const RST = run(ST);
  const uvOff = RST.anim.getSnapshot().uvOffset;
  const muv = RST.anim.geometry.getAttribute('aMaskUv').array as Float32Array;
  chk(
    'textureUvScale/Offset：顶点 UV = (uv + drift) × scale + offset',
    RST.uv0 !== null &&
      near(RST.uv0[0], (0 + uvOff.u) * -2.5 + 0.25, 1e-4) &&
      near(RST.uv0[1], (0 + uvOff.v) * 1.5 - 0.1, 1e-4),
    `uv0=(${RST.uv0 && RST.uv0[0]}, ${RST.uv0 && RST.uv0[1]}) drift=(${
      uvOff.u
    }, ${uvOff.v})`
  );
  chk(
    'maskUvScale/Offset：mask UV = uv × scale + offset（不叠漂移）',
    near(muv[0], 0, 1e-6) && near(muv[1], -0.01, 1e-6),
    `maskuv0=(${muv[0]}, ${muv[1]})`
  );

  console.log('');
  console.log('─'.repeat(78));
  console.log(`   结果：${pass} 通过 / ${fail} 失败`);
  console.log('─'.repeat(78));
  if (fail > 0) {
    process.exit(1);
  }
}

main();
