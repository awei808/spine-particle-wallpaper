/**
 * 146 · 回归：正交粒子投影 / 深度（TODO §1.8 #5，2026-12-27）
 *
 * 覆盖：
 *   A. 缺省 / 桥未传新键 / 显式 perspective ⇒ 透视行为与改动前逐值相同
 *      （基线常量采自改动前 2026-12-27 的生产代码）；
 *   B. 正交下同一粒子在不同 z 的屏幕尺寸相同；所有 prefab 单位 → 世界单位换算
 *      用投影桥常数 s = getUnitScale()（与 mesh z 无关），而非每层 s(z_mesh)；
 *      重力 / 形状 / 速度 / 尺寸同一常数；桥未给/非法 ⇒ 回退 config.unitScale；
 *   C. 3D 形状 / 方向 / 旋转 / nodeQuat 采样在正交下按平行投影：无 z 相关分母，
 *      两个不同 z / 不同烘焙 unitScale 的系统结果逐位相同；速度幅值按常数 s；
 *      simulationSpace='world' 的仿射补偿无 z 缩放残留；
 *   D. rViewportH / minParticleSize：透视保持旧式 2·|cam.z−mesh.z|·tan(fov/2)；
 *      正交取 visibleRectAtZ(z).top−bottom（不读不存在的 cam.fov），覆盖相机
 *      视锥回退与 min/max 钳制实际几何结果；
 *   E. sortingFudge：正交下只改排序（mesh z / NDC depth），不改屏幕尺寸或
 *      rViewportH；透视路径保持旧样；几何顶点逐位不变；
 *   F. 场景桥新键接口：可选 getProjection / getUnitScale 两种模式输出、缺省、
 *      非法值回落、相机类型放宽（OrthographicCamera）；clip / fade 消费
 *      designFrame.rectAtZ 在正交下无 z 缩放残留。
 *
 * 用法（仓库根目录）：
 *   npx ts-node --transpile-only _regress/146_回归_正交粒子投影.ts
 */
import * as THREE from 'three';
import { ParticleAnimator } from '../packages/spine-particle-runtime/src/ParticleAnimator';
import {
  bindParticleScene,
  particleScene,
} from '../packages/spine-particle-runtime/src/sceneBridge';

let pass = 0;
let fail = 0;
function chk(label: string, cond: boolean, detail = ''): void {
  if (cond) pass++;
  else fail++;
  console.log(
    `  [${cond ? ' OK ' : 'FAIL'}] ${label}${detail ? '  ' + detail : ''}`
  );
}
const near = (a: number, b: number, eps = 1e-6): boolean =>
  Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
const eqNum = (a: any, b: any): boolean =>
  a === b || (typeof a === 'number' && typeof b === 'number' && a === b);
const eqArr = (a: any[], b: any[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!eqNum(a[i], b[i])) return false;
  return true;
};
const eqNumObj = (act: any, exp: any): boolean => {
  for (const k of Object.keys(exp)) {
    if (!eqNum(act[k], exp[k])) return false;
  }
  return true;
};
const K = (a: number): any => ({ mode: 0, a, b: a });

function makeBase(over: any = {}): any {
  return Object.assign(
    {
      type: 'particle',
      name: 't146',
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
      emitDir: [0, 1],
      cycleSec: 1,
      maxNumParticles: 16,
      prewarm: false,
      looping: false,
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
    },
    over
  );
}

type Anim = any;
const anim = (cfg: any): Anim => new ParticleAnimator(cfg, new THREE.Texture());
function run(cfg: any, seconds: number, dt = 1 / 60): Anim {
  const a = anim(cfg);
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) a.update(dt);
  return a;
}
const snapParticles = (a: Anim): any[] =>
  a.getSnapshot().particles.map((p: any) => ({
    x: p.x,
    y: p.y,
    z: p.z,
    vx: p.vx,
    vy: p.vy,
    vz: p.vz,
    size: p.size,
    sizeY: p.sizeY,
  }));
function geomPos(a: Anim, maxFloats = 24): number[] {
  const m = a.getMesh();
  const n = m.geometry.drawRange.count;
  const pos = m.geometry.getAttribute('position').array as Float32Array;
  return Array.from(pos.slice(0, Math.min(n * 3, maxFloats)));
}
function geomSpan(a: Anim): { x: number; y: number } {
  const p = geomPos(a, 1 << 20);
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  for (let i = 0; i + 1 < p.length; i += 3) {
    const x = p[i],
      y = p[i + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { x: maxX - minX, y: maxY - minY };
}
function uniformsOf(a: Anim): any {
  const m: any = a.getMesh().material;
  return (Array.isArray(m) ? m[0] : m).uniforms;
}

const S9_S = 2.305231054495581;
const FOV_DESIGN = 59.255924;
const TAN_HALF = Math.tan((FOV_DESIGN * Math.PI) / 360);
const s1454 = (2 * 1454.5 * TAN_HALF) / 750;
const s1000 = (2 * 1000 * TAN_HALF) / 750;

function makeOrthoCam(zoom = 1): THREE.OrthographicCamera {
  const oc = new THREE.OrthographicCamera(-960, 960, 540, -540, 1, 5000);
  oc.zoom = zoom;
  oc.updateProjectionMatrix();
  return oc;
}
function bindOrtho(over: any = {}): THREE.OrthographicCamera {
  const oc = makeOrthoCam();
  bindParticleScene(
    Object.assign(
      {
        getScene: () => null,
        getCamera: () => oc,
        designFrameRectAtZ: () => ({
          left: -850,
          right: 850,
          bottom: -375,
          top: 375,
        }),
        visibleRectAtZ: () => ({
          left: -960,
          right: 960,
          bottom: -540,
          top: 540,
        }),
        getProjection: () => 'orthographic',
        getUnitScale: () => S9_S,
      },
      over
    )
  );
  return oc;
}

// Baseline re-pinned 2026-12-29 after the P1 Box(5) 3D volume fix
// (m_Scale.z=40 now samples z, changing the composite fixture's first
// particle/geometry; the A-section contract is still perspective parity).
const PIN_COMPOSITE_P0 = {
  x: -1.0700126428549024,
  y: 1192.878619892889,
  z: -138.88330475614976,
  vx: -0.11837477902411415,
  vy: 2603.4791873693334,
  vz: 0.09488382547507465,
  size: 347.1308522082,
  sizeY: 208.27851132492,
};
const PIN_GEOM1 = [
  -174.63543701171875, 1088.7393798828125, 0, 172.4954071044922,
  1088.7393798828125, 0, 172.4954071044922, 1297.017822265625, 0,
  -174.63543701171875, 1088.7393798828125, 0, 172.4954071044922,
  1297.017822265625, 0, -174.63543701171875, 1297.017822265625, 0,
  429.2466735839844, 1180.8927001953125, 0, 776.3775024414062,
  1180.8927001953125, 0,
];
const PIN_RVIEWPORT_H1 = 1667.9649276888288;
const PIN_MESH_Z1 = -1444.5;
const PIN_GRAV_P0 = {
  x: 0,
  y: -16.494685441874996,
  z: 0,
  vx: 0,
  vy: 0,
  vz: 0,
  size: 173.5654261041,
  sizeY: 173.5654261041,
};
const PIN_GEOM2 = [
  -86.78271484375, -103.27739715576172, 0, 86.78271484375, -103.27739715576172,
  0, 86.78271484375, 70.28802490234375, 0, -86.78271484375, -103.27739715576172,
  0, 86.78271484375, 70.28802490234375, 0, -86.78271484375, 70.28802490234375,
  0,
];
const PIN_RVIEWPORT_H3 = 1643.0458510948354;
const PIN_CLIP3 = {
  on: 1,
  rect: [-923.38, 1076.62, -786.64, -36.639999999999986],
};
const PIN_RVIEWPORT_H4 = 1154.7005383792514;

function compositeCfg(): any {
  return makeBase({
    name: 't146comp',
    unitScale: 2.205135,
    localScale: 7.870966,
    startLifetime: K(5),
    startSpeed: K(150),
    startSize: K(20),
    startSizeY: K(12),
    size3D: true,
    gravityModifier: 0.05,
    gravityUnitScale: 30,
    nodeQuat: [0, -Math.SQRT1_2, -Math.SQRT1_2, 0],
    emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(4) }] },
    shape: {
      enabled: true,
      type: 5,
      boxX: 100,
      boxY: 60,
      boxZ: 40,
      radiusThickness: 1,
      arc: 360,
      arcMode: 0,
      offsetX: 3,
      offsetY: -2,
      rotZ: 10,
    },
    noise: {
      enabled: true,
      strength: 0.2,
      frequency: 0.5,
      damping: true,
      quality: 2,
      positionAmount: 1.0,
      gain: 1.0,
    },
    renderer: {
      renderMode: 0,
      alignment: 0,
      sortingFudge: -2,
      fudgeToZ: 5,
      minParticleSize: 0.001,
      maxParticleSize: 0.5,
      pivot: [0, 0, 0],
      flip: [0, 0, 0],
    },
    clipToDesignFrame: true,
    position: { x: -76.62, y: 411.64, z: -1454.5 },
  });
}
function simpleGravCfg(): any {
  return makeBase({
    name: 't146g',
    unitScale: 2.205135,
    localScale: 7.870966,
    startLifetime: K(10),
    gravityModifier: 0.05,
    gravityUnitScale: 30,
    startSize: K(10),
  });
}

function sectionA(): void {
  console.log('A. 缺省 / 桥未传新键 / 显式 perspective = 改动前逐值相同');
  bindParticleScene(null);
  const a = run(compositeCfg(), 0.5);
  const sp = snapParticles(a);
  chk(
    'A1 缺省（未绑定桥）粒子 0 逐值不变',
    sp.length === 4 && eqNumObj(sp[0], PIN_COMPOSITE_P0),
    JSON.stringify(sp[0])
  );
  chk('A2 缺省几何顶点首 24 float 逐值不变', eqArr(geomPos(a), PIN_GEOM1));
  chk(
    'A3 缺省 rViewportH 逐值不变',
    a.rViewportH === PIN_RVIEWPORT_H1,
    `${a.rViewportH}`
  );
  chk(
    'A4 缺省 sortingFudge mesh.z 逐值不变',
    a.getMesh().position.z === PIN_MESH_Z1
  );
  const g = run(simpleGravCfg(), 1);
  chk(
    'A5 简单重力（缺省桥）粒子/几何逐值不变',
    eqNumObj(snapParticles(g)[0], PIN_GRAV_P0) && eqArr(geomPos(g), PIN_GEOM2)
  );
  const cfg4 = makeBase({
    name: 't146r',
    renderer: {
      renderMode: 0,
      minParticleSize: 0.01,
      maxParticleSize: 0.1,
      pivot: [0, 0, 0],
    },
    position: { x: 0, y: 0, z: -1000 },
  });
  const a4 = run(cfg4, 1 / 60);
  chk(
    'A6 无相机 rViewportH = 2·|z|·tan30 逐值不变',
    a4.rViewportH === PIN_RVIEWPORT_H4,
    `${a4.rViewportH}`
  );
  const pcam = new THREE.PerspectiveCamera(FOV_DESIGN, 1920 / 1080, 1, 5000);
  pcam.position.z = 0;
  bindParticleScene({
    getScene: () => null,
    getCamera: () => pcam,
    designFrameRectAtZ: () => ({
      left: -1000,
      right: 1000,
      bottom: -375,
      top: 375,
    }),
    visibleRectAtZ: () => ({
      left: -1200,
      right: 1200,
      bottom: -675,
      top: 675,
    }),
  });
  const a3 = run(compositeCfg(), 0.5);
  const u3 = uniformsOf(a3);
  const clip3 = { on: u3.uClipOn.value, rect: u3.uClipRect.value.toArray() };
  chk(
    'A7 旧 4 键桥：粒子/几何逐值不变',
    eqNumObj(snapParticles(a3)[0], PIN_COMPOSITE_P0) &&
      eqArr(geomPos(a3), PIN_GEOM1)
  );
  chk(
    'A8 旧 4 键桥：rViewportH 逐值不变',
    a3.rViewportH === PIN_RVIEWPORT_H3,
    `${a3.rViewportH}`
  );
  chk(
    'A9 旧 4 键桥：clip 消费逐值不变',
    clip3.on === PIN_CLIP3.on && eqArr(clip3.rect, PIN_CLIP3.rect),
    JSON.stringify(clip3)
  );

  bindParticleScene({
    getScene: () => null,
    getCamera: () => null,
    designFrameRectAtZ: () => null,
    visibleRectAtZ: () => null,
    getUnitScale: () => 999,
  });
  const aU = run(compositeCfg(), 0.5);
  chk(
    'A10 只传 getUnitScale（无 getProjection）⇒ 仍透视/旧值',
    particleScene.projection === 'perspective' &&
      particleScene.unitScale === null &&
      eqNumObj(snapParticles(aU)[0], PIN_COMPOSITE_P0) &&
      aU.rViewportH === PIN_RVIEWPORT_H1
  );

  bindParticleScene({
    getScene: () => null,
    getCamera: () => pcam,
    designFrameRectAtZ: () => null,
    visibleRectAtZ: () => null,
    getProjection: () => 'perspective',
    getUnitScale: () => 999,
  });
  const aP = run(compositeCfg(), 0.5);
  chk(
    'A11 显式 perspective + getUnitScale=999 ⇒ 忽略常数 s、旧值',
    eqNumObj(snapParticles(aP)[0], PIN_COMPOSITE_P0) &&
      aP.rViewportH === PIN_RVIEWPORT_H3
  );
}

function sectionB(): void {
  console.log('B. 正交常数 s / 同粒子不同 z 同屏幕尺寸 / 重力同常数 / 回退');
  const oc = bindOrtho();
  oc.updateMatrixWorld();
  const sizeCfg = (z: number, unitScale: number): any =>
    makeBase({
      name: 't146s',
      unitScale,
      localScale: 1,
      sizeScale: 1,
      startSize: K(20),
      startSizeY: K(30),
      size3D: true,
      startLifetime: K(10),
      startSpeed: K(0),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      position: { x: 0, y: 0, z },
      renderer: {
        renderMode: 0,
        minParticleSize: 0.001,
        maxParticleSize: 0.5,
        pivot: [0, 0, 0],
      },
    });
  const aA = run(sizeCfg(-1454.5, s1454), 1 / 60);
  const aB = run(sizeCfg(-1000, s1000), 1 / 60);
  const gA = geomPos(aA);
  const gB = geomPos(aB);
  chk('B1 正交：两 z 的几何顶点逐位相同（常数 s）', eqArr(gA, gB));
  const spA = geomSpan(aA);
  const spB = geomSpan(aB);
  chk(
    'B2 正交：世界尺寸 = startSize × s（与 z、config.unitScale 无关）',
    spA.x === spB.x &&
      spA.y === spB.y &&
      near(spA.x, 20 * S9_S, 1e-3) &&
      near(spA.y, 30 * S9_S, 1e-3),
    `A=${JSON.stringify(spA)} want=${20 * S9_S},${30 * S9_S}`
  );

  const ndcSpan = (a: Anim): { x: number; y: number } => {
    const mesh = a.getMesh();
    const p = geomPos(a, 1 << 20);
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;
    for (let i = 0; i + 1 < p.length; i += 3) {
      const v = new THREE.Vector3(
        p[i] + mesh.position.x,
        p[i + 1] + mesh.position.y,
        mesh.position.z
      ).project(oc);
      if (v.x < minX) minX = v.x;
      if (v.x > maxX) maxX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.y > maxY) maxY = v.y;
    }
    return { x: maxX - minX, y: maxY - minY };
  };
  const nA = ndcSpan(aA);
  const nB = ndcSpan(aB);
  chk(
    'B3 正交相机投影 NDC 跨度两 z 逐值相同（屏幕尺寸不变）',
    nA.x === nB.x && nA.y === nB.y && near(nA.x, (20 * S9_S * 2) / 1920, 1e-9),
    `A=${JSON.stringify(nA)} B=${JSON.stringify(nB)}`
  );
  const aC = run(sizeCfg(-1000, 999), 1 / 60);
  chk(
    'B4 正交下 config.unitScale 不参与（999 与 s1000 同结果）',
    eqArr(geomPos(aC), gB)
  );

  const pcam = new THREE.PerspectiveCamera(FOV_DESIGN, 1920 / 1080, 1, 5000);
  bindParticleScene({
    getScene: () => null,
    getCamera: () => pcam,
    designFrameRectAtZ: () => null,
    visibleRectAtZ: () => null,
  });
  const pA = geomSpan(run(sizeCfg(-1454.5, s1454), 1 / 60));
  const pB = geomSpan(run(sizeCfg(-1000, s1000), 1 / 60));
  chk(
    'B5 透视旧路径：仍用 config 烘焙 s(z_mesh)（两 z 世界尺寸不同）',
    near(pA.x, 20 * s1454, 1e-3) &&
      near(pB.x, 20 * s1000, 1e-3) &&
      Math.abs(pA.x - pB.x) > 1,
    `pA=${pA.x} pB=${pB.x} s1454=${s1454} s1000=${s1000}`
  );

  let fallbackOk = true;
  for (const val of [null, NaN, 0, -2, Infinity, '3'] as any[]) {
    bindOrtho({ getUnitScale: () => val });
    const sp = geomSpan(run(sizeCfg(-1000, 2.5), 1 / 60));
    if (!near(sp.x, 20 * 2.5, 1e-3) || !near(sp.y, 30 * 2.5, 1e-3))
      fallbackOk = false;
  }
  chk('B6 正交下 getUnitScale 非法/缺席 ⇒ 回退 config.unitScale', fallbackOk);

  bindOrtho();
  const gravCfg = (unitScale: number): any =>
    makeBase({
      name: 't146g2',
      unitScale,
      localScale: 1,
      startLifetime: K(10),
      gravityModifier: 0.05,
      gravityUnitScale: 30,
      startSize: K(10),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      position: { x: 0, y: 0, z: -1000 },
    });
  const g1 = snapParticles(run(gravCfg(1), 1))[0];
  const g2 = snapParticles(run(gravCfg(9.99), 1))[0];
  const dt = 1 / 60;
  const wantG = -0.05 * 9.81 * S9_S * 30 * (0.5 + dt / 2);
  chk(
    'B7 正交重力 = −modifier·9.81·s·gravityUnitScale（同一常数 s）',
    near(g1.y, wantG, 1e-6 * Math.abs(wantG)) && g1.y === g2.y,
    `y=${g1.y} want=${wantG}`
  );
}

function sectionC(): void {
  console.log('C. 3D 方向 / nodeQuat / 旋转 / simulationSpace=world 无 z 残留');
  bindOrtho();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.6, 0.9, 0.3));
  const qArr = [q.x, q.y, q.z, q.w];
  const dirCfg = (z: number, unitScale: number): any =>
    makeBase({
      name: 't146dir',
      unitScale,
      localScale: 1,
      startLifetime: K(5),
      startSpeed: K(150),
      startSize: K(20),
      nodeQuat: qArr,
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      shape: {
        enabled: true,
        type: 5,
        boxX: 100,
        boxY: 60,
        boxZ: 40,
        radiusThickness: 1,
        arc: 360,
        arcMode: 0,
        offsetX: 3,
        offsetY: -2,
        rotZ: 10,
      },
      position: { x: -40, y: 20, z },
    });
  const da = snapParticles(run(dirCfg(-1454.5, s1454), 1 / 60))[0];
  const db = snapParticles(run(dirCfg(-1000, s1000), 1 / 60))[0];
  chk(
    'C1 正交：不同 z/烘焙 unitScale 的 3D 形状+方向采样逐位相同',
    JSON.stringify(da) === JSON.stringify(db)
  );
  const localDir = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
  const spd = 150 * S9_S;
  chk(
    'C2 方向 = 平行投影（无透视除法/无 z 分母）',
    near(da.vx, localDir.x * spd, 1e-6 * spd) &&
      near(da.vy, localDir.y * spd, 1e-6 * spd) &&
      near(da.vz, localDir.z * spd, 1e-6 * spd),
    `v=(${da.vx},${da.vy},${da.vz}) want=(${localDir.x * spd},${
      localDir.y * spd
    },${localDir.z * spd})`
  );
  chk(
    'C3 速度幅值 = startSpeed × s（三维单位向量不因投影缩短）',
    near(Math.hypot(da.vx, da.vy, da.vz), spd, 1e-6 * spd)
  );
  const rotCfg = (z: number, unitScale: number): any =>
    makeBase({
      name: 't146rot',
      unitScale,
      localScale: 1,
      startLifetime: K(5),
      startSize: K(20),
      startSizeY: K(12),
      size3D: true,
      nodeQuat: qArr,
      startRotation3D: true,
      startRotationX: K(0.7),
      startRotationY: K(-0.5),
      startRotationZ: K(0.3),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      renderer: { renderMode: 0, alignment: 2, pivot: [0, 0, 0] },
      position: { x: 0, y: 0, z },
    });
  const ra = run(rotCfg(-1454.5, s1454), 1 / 60);
  const rb = run(rotCfg(-1000, s1000), 1 / 60);
  chk(
    'C4 3D 起始旋转 + nodeQuat 采样在正交下与 z 无关',
    eqArr(geomPos(ra), geomPos(rb))
  );

  const simCfg = (z: number, unitScale: number): any =>
    makeBase({
      name: 't146w',
      unitScale,
      localScale: 1,
      simulationSpace: 'world',
      startLifetime: K(10),
      startSpeed: K(0),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      shape: {
        enabled: true,
        type: 5,
        boxX: 40,
        boxY: 20,
        boxZ: 10,
        radiusThickness: 1,
        arc: 360,
        arcMode: 0,
        offsetX: 0,
        offsetY: 0,
        rotZ: 0,
      },
      position: { x: 10, y: 20, z },
    });
  const wa = run(simCfg(-1454.5, s1454), 1 / 60);
  const wb = run(simCfg(-1000, s1000), 1 / 60);
  const beforeWorldX = wa.getMesh().position.x + snapParticles(wa)[0].x;
  wa.getMesh().position.x += 25;
  wb.getMesh().position.x += 25;
  wa.update(1 / 60);
  wb.update(1 / 60);
  const wa1 = snapParticles(wa)[0];
  const wb1 = snapParticles(wb)[0];
  chk(
    'C5 simulationSpace=world 补偿在正交下无 z 缩放残留（两 z 逐位相同）',
    JSON.stringify(wa1) === JSON.stringify(wb1)
  );
  chk(
    'C6 world 粒子保持世界定点（移动发射器后 world x 不变）',
    near(wa.getMesh().position.x + wa1.x, beforeWorldX, 1e-6),
    `${wa.getMesh().position.x + wa1.x} vs ${beforeWorldX}`
  );
}

function sectionD(): void {
  console.log('D. rViewportH / minParticleSize 两模式');
  const rCfg = (name: string, over: any = {}): any =>
    makeBase(
      Object.assign(
        {
          name,
          unitScale: 1,
          localScale: 1,
          startSize: K(20),
          startLifetime: K(10),
          emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
          renderer: {
            renderMode: 0,
            minParticleSize: 0.01,
            maxParticleSize: 0.5,
            pivot: [0, 0, 0],
          },
          position: { x: 0, y: 0, z: -1454.5 },
        },
        over
      )
    );
  const pcam = new THREE.PerspectiveCamera(FOV_DESIGN, 1920 / 1080, 1, 5000);
  bindParticleScene({
    getScene: () => null,
    getCamera: () => pcam,
    designFrameRectAtZ: () => null,
    visibleRectAtZ: () => null,
  });
  const p1 = run(rCfg('t146rv'), 1 / 60);
  chk(
    'D1 透视 rViewportH = 2·|cam.z−mesh.z|·tan(fov/2)',
    p1.rViewportH === 2 * 1454.5 * TAN_HALF,
    `${p1.rViewportH} vs ${2 * 1454.5 * TAN_HALF}`
  );

  bindOrtho();
  const o1 = run(
    rCfg('t146rv', { position: { x: 0, y: 0, z: -1454.5 } }),
    1 / 60
  );
  const o2 = run(
    rCfg('t146rv', { position: { x: 0, y: 0, z: -1000 } }),
    1 / 60
  );
  chk(
    'D2 正交 rViewportH = visibleRectAtZ(z).top−bottom（两 z 相同，不读 cam.fov）',
    o1.rViewportH === 1080 && o2.rViewportH === 1080,
    `${o1.rViewportH} / ${o2.rViewportH}`
  );
  bindOrtho({
    visibleRectAtZ: () => ({ left: -500, right: 500, bottom: -200, top: 300 }),
  });
  const ocrop = run(rCfg('t146rv'), 1 / 60);
  chk(
    'D3 正交自由取景裁剪矩形：top−bottom = 500',
    ocrop.rViewportH === 500,
    `${ocrop.rViewportH}`
  );
  const ocam = makeOrthoCam();
  bindParticleScene({
    getScene: () => null,
    getCamera: () => ocam,
    designFrameRectAtZ: () => null,
    visibleRectAtZ: () => null,
    getProjection: () => 'orthographic',
    getUnitScale: () => S9_S,
  });
  const ofb = run(rCfg('t146rv'), 1 / 60);
  ocam.zoom = 2;
  ocam.updateProjectionMatrix();
  const ofbZ = run(rCfg('t146rv'), 1 / 60);
  chk(
    'D4 正交桥无 visibleRect 时回退相机视锥 (top−bottom)/zoom',
    ofb.rViewportH === 1080 && ofbZ.rViewportH === 540,
    `${ofb.rViewportH} / ${ofbZ.rViewportH}`
  );

  bindOrtho({
    getUnitScale: () => 1,
    visibleRectAtZ: () => ({ left: -500, right: 500, bottom: -500, top: 500 }),
  });
  const clampCfg = (
    name: string,
    startSize: number,
    min: number,
    max: number
  ): any =>
    makeBase({
      name,
      unitScale: 5,
      localScale: 1,
      startSize: K(startSize),
      startLifetime: K(10),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      renderer: {
        renderMode: 0,
        minParticleSize: min,
        maxParticleSize: max,
        pivot: [0, 0, 0],
      },
      position: { x: 0, y: 0, z: -1000 },
    });
  const cmax = geomSpan(run(clampCfg('t146cmax', 300, 0.01, 0.1), 1 / 60));
  const cmin = geomSpan(run(clampCfg('t146cmin', 10, 0.05, 0.5), 1 / 60));
  chk(
    'D5 正交 maxParticleSize 钳制：300/1000=0.3 → 0.1（世界尺寸 100）',
    near(cmax.x, 100, 1e-3),
    `${cmax.x}`
  );
  chk(
    'D6 正交 minParticleSize 钳制：10/1000=0.01 → 0.05（世界尺寸 50）',
    near(cmin.x, 50, 1e-3),
    `${cmin.x}`
  );
}

function sectionE(): void {
  console.log('E. sortingFudge 正交只改排序不改尺寸（透视保持旧样）');
  const oc = bindOrtho();
  oc.updateMatrixWorld();
  const fCfg = (name: string, fudge: number): any =>
    makeBase({
      name,
      unitScale: 1,
      localScale: 1,
      startSize: K(20),
      startLifetime: K(10),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      renderer: {
        renderMode: 0,
        alignment: 0,
        sortingFudge: fudge,
        fudgeToZ: 5,
        minParticleSize: 0.01,
        maxParticleSize: 0.5,
        pivot: [0, 0, 0],
        flip: [0, 0, 0],
      },
      position: { x: 0, y: 0, z: -1000 },
    });
  const fa = run(fCfg('t146fa', 0), 0.1);
  const fb = run(fCfg('t146fb', -2), 0.1);
  chk(
    'E1 zShift 只改 mesh.z（-1000 → -990）',
    fa.getMesh().position.z === -1000 &&
      fb.getMesh().position.z === -990 &&
      fb.getSnapshot().z === -990
  );
  chk(
    'E2 正交几何顶点与世界尺寸逐位相同（尺寸不变）',
    geomPos(fa).length === 18 &&
      eqArr(geomPos(fa), geomPos(fb)) &&
      geomSpan(fa).x === geomSpan(fb).x &&
      geomSpan(fa).y === geomSpan(fb).y
  );
  chk(
    'E3 正交 rViewportH 相同（不随 z 变）',
    fa.rViewportH === 1080 && fb.rViewportH === 1080
  );
  const ndcOf = (a: Anim): any => {
    const mesh = a.getMesh();
    const p = geomPos(a);
    const v = new THREE.Vector3(
      p[0] + mesh.position.x,
      p[1] + mesh.position.y,
      mesh.position.z
    ).project(oc);
    return { x: v.x, y: v.y, z: v.z };
  };
  const na = ndcOf(fa);
  const nb = ndcOf(fb);
  chk(
    'E4 正交 NDC x/y 相同、depth 改变',
    na.x === nb.x && na.y === nb.y && na.z !== nb.z,
    `a=${JSON.stringify(na)} b=${JSON.stringify(nb)}`
  );
  const pcam = new THREE.PerspectiveCamera(60, 1920 / 1080, 1, 5000);
  pcam.updateMatrixWorld();
  bindParticleScene({
    getScene: () => null,
    getCamera: () => pcam,
    designFrameRectAtZ: () => null,
    visibleRectAtZ: () => null,
  });
  const pa = run(fCfg('t146pa', 0), 0.1);
  const pb = run(fCfg('t146pb', -2), 0.1);
  const ndcSpanP = (a: Anim): number => {
    const mesh = a.getMesh();
    const p = geomPos(a, 1 << 20);
    let minX = Infinity,
      maxX = -Infinity;
    for (let i = 0; i + 1 < p.length; i += 3) {
      const v = new THREE.Vector3(
        p[i] + mesh.position.x,
        p[i + 1] + mesh.position.y,
        mesh.position.z
      ).project(pcam);
      if (v.x < minX) minX = v.x;
      if (v.x > maxX) maxX = v.x;
    }
    return maxX - minX;
  };
  const spa = ndcSpanP(pa);
  const spb = ndcSpanP(pb);
  chk(
    'E5 透视旧路径：zShift 仍改 z 且近大远小（NDC 跨度变），几何局部顶点不变',
    eqArr(geomPos(pa), geomPos(pb)) &&
      pa.rViewportH !== pb.rViewportH &&
      Math.abs(spa - spb) / spa > 1e-3,
    `spa=${spa} spb=${spb} h=${pa.rViewportH}/${pb.rViewportH}`
  );
}

function sectionF(): void {
  console.log('F. 场景桥接口 / clip-fade 消费');
  bindParticleScene(null);
  chk(
    'F1 未绑定：perspective / unitScale=null / camera/rect=null',
    particleScene.projection === 'perspective' &&
      particleScene.unitScale === null &&
      particleScene.camera === null &&
      particleScene.designFrame.rectAtZ(0) === null &&
      particleScene.visibleRectAtZ(0) === null
  );
  const pRect = { left: -1, right: 1, bottom: -2, top: 2 };
  const pcam = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
  bindParticleScene({
    getCamera: () => pcam,
    designFrameRectAtZ: () => pRect,
    visibleRectAtZ: () => pRect,
  });
  chk(
    'F2 旧 4 键：默认 perspective / unitScale=null，camera 与 rect 原样',
    particleScene.projection === 'perspective' &&
      particleScene.unitScale === null &&
      particleScene.camera === pcam &&
      particleScene.designFrame.rectAtZ(-100) === pRect &&
      particleScene.visibleRectAtZ(-100) === pRect
  );
  bindParticleScene({
    getCamera: () => pcam,
    designFrameRectAtZ: () => null,
    visibleRectAtZ: () => null,
    getProjection: () => 'perspective',
    getUnitScale: () => 999,
  });
  chk(
    'F3 显式 perspective + getUnitScale=999 ⇒ unitScale 仍 null',
    particleScene.projection === 'perspective' &&
      particleScene.unitScale === null
  );
  bindParticleScene({
    getCamera: () => pcam,
    designFrameRectAtZ: () => null,
    visibleRectAtZ: () => null,
    getUnitScale: () => 999,
  });
  chk(
    'F4 只传 getUnitScale（无 getProjection）⇒ perspective + null',
    particleScene.projection === 'perspective' &&
      particleScene.unitScale === null
  );
  const ocam = makeOrthoCam();
  bindParticleScene({
    getCamera: () => ocam,
    designFrameRectAtZ: () => pRect,
    visibleRectAtZ: () => pRect,
    getProjection: () => 'orthographic',
    getUnitScale: () => S9_S,
  });
  chk(
    'F5 orthographic：projection/unitScale/相机 OrthographicCamera 原样',
    particleScene.projection === 'orthographic' &&
      particleScene.unitScale === S9_S &&
      particleScene.camera === ocam
  );
  let invalidOk = true;
  for (const val of [null, NaN, 0, -1, Infinity, '3'] as any[]) {
    bindParticleScene({
      getCamera: () => ocam,
      designFrameRectAtZ: () => null,
      visibleRectAtZ: () => null,
      getProjection: () => 'orthographic',
      getUnitScale: () => val,
    });
    if (
      particleScene.projection !== 'orthographic' ||
      particleScene.unitScale !== null
    )
      invalidOk = false;
  }
  chk(
    'F6 正交 + getUnitScale 非法 ⇒ unitScale=null（projection 仍 orthographic）',
    invalidOk
  );
  bindParticleScene({
    getCamera: () => ocam,
    designFrameRectAtZ: () => null,
    visibleRectAtZ: () => null,
    getProjection: () => 'sideways' as any,
    getUnitScale: () => S9_S,
  });
  chk(
    'F7 getProjection 非法值 ⇒ perspective / unitScale=null',
    particleScene.projection === 'perspective' &&
      particleScene.unitScale === null
  );
  bindParticleScene({
    getCamera: () => ocam,
    designFrameRectAtZ: () => null,
    visibleRectAtZ: () => null,
  });
  chk(
    'F8 只给 OrthographicCamera（未传 getProjection）⇒ 仍默认 perspective',
    particleScene.projection === 'perspective' &&
      particleScene.camera === ocam &&
      particleScene.unitScale === null
  );
  bindParticleScene(null);
  chk(
    'F9 重新 unbound 后恢复默认',
    particleScene.projection === 'perspective' &&
      particleScene.unitScale === null &&
      particleScene.camera === null
  );
  bindOrtho();
  const clipCfg = (z: number, unitScale: number): any =>
    makeBase({
      name: 't146clip',
      unitScale,
      localScale: 1,
      startLifetime: K(10),
      startSize: K(10),
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      clipToDesignFrame: true,
      fadeBelowDesignFrame: 40,
      position: { x: -76.62, y: 411.64, z },
    });
  const ca = run(clipCfg(-1454.5, s1454), 1 / 60);
  const cb = run(clipCfg(-1000, s1000), 1 / 60);
  const ua = uniformsOf(ca);
  const ub = uniformsOf(cb);
  const ra = ua.uClipRect.value.toArray();
  const rb = ub.uClipRect.value.toArray();
  const wantRect = [-850 - -76.62, 850 - -76.62, -375 - 411.64, 375 - 411.64];
  chk(
    'F10 正交 clip/fade 消费 rectAtZ 无 z 缩放残留（两 z 相同且=设计矩形）',
    eqArr(ra, rb) &&
      eqArr(ra, wantRect) &&
      ua.uClipOn.value === 1 &&
      ub.uClipOn.value === 1,
    `ra=${JSON.stringify(ra)} want=${JSON.stringify(wantRect)}`
  );
  const faR = ua.uFadeBelowRange.value.toArray();
  const fbR = ub.uFadeBelowRange.value.toArray();
  chk(
    'F11 正交 fadeBelowDesignFrame 用同一边界（两 z 相同）',
    eqArr(faR, fbR) &&
      ua.uFadeBelowOn.value === 1 &&
      near(faR[0], -375 - 411.64, 1e-9) &&
      near(faR[1], -375 - 411.64 - 40, 1e-9),
    `faR=${JSON.stringify(faR)}`
  );
}

sectionA();
sectionB();
sectionC();
sectionD();
sectionE();
sectionF();
bindParticleScene(null);
console.log(`\n结果：pass=${pass} fail=${fail}`);
if (fail) throw new Error('146 failed');
