/**
 * @license
 * Spine Wallpaper Engine. This is a Spine animation player for wallpaper engine.
 * Copyright (C) 2023 Spicy Wolf
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/* ═══════════════════════════════════════════════════════════════════════════
 * ParticleAnimator —— Unity ParticleSystem 的参数化移植（第 4 种 mesh 类型）
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * 参数全部取自游戏包内（`03_prefabs/art_prefabs.ab` → prefab `Asuna_S9_Background`
 * 的 8 个粒子节点，材质/剪辑在 `14_effect/battle/_batch12.ab`）。
 * 转储脚本与逐项依据：`10_wallpaper_engine/_查_粒子权威数据.py`
 *                 → `_证据/粒子_权威数据.txt`、`_证据/粒子_权威参数.json`
 *
 * ── 几个容易搞错、这里按官方语义实现的点 ───────────────────────────────────
 *  1. **`enabled` 才算数**：模块关闭时它的字段值是残留。本套 8 个节点里只有
 *     `qiqiu`/`niao` 开了 NoiseModule（strength 0.2），只有 `star` 开了
 *     RotationModule（45°/s）；其余节点那两处的 1.0 / 45° 都是残留值。
 *  2. **`ClampVelocityModule.dampen` 的精确公式**（2026-12-18 用 Unity 2022.3.62f2 实测）：
 *     每秒收敛速率 = `−30·ln(1−dampen)`，即每步乘 `(1−dampen)^(30·dt)`；
 *     且钳制对象是**总速度**（含 VelocityOverLifetime/重力），by-speed 模块看到钳后速度。
 *     旧实现 `exp(−60·dampen·dt)` 在 dampen=0.03 时快约 2 倍、0.3 时快约 20 倍。
 *  3. **噪声是速度增量**（先改速度、再积分位置）。采样坐标在粒子系统的
 *     **本地未缩放空间**，故要把 prefab 单位的坐标除回 `localScale`；
 *     差分步长还必须远小于噪声特征尺度，否则 ∇·(∇×Ψ)≡0 不成立（见 NOISE_EPS）。
 *  4. **Unity `ParticleSystemCurveMode` = 0 Constant / 1 Curve / 2 TwoCurves /
 *     3 TwoConstants**（2026-12-18 Unity 实测）。`mode=2` 是双曲线：逐粒子固定随机
 *     系数在 `minCurve(t)` 与 `maxCurve(t)` 间插值（S9 `niao.sizeModule` 就是它）。
 *     旧代码把 2/3 标签写反且把两者混成 `rng.range(a,b)`，丢掉了 `keysB`。
 *  5. **发射与消亡必须分开建模**：star/saoguang 每 `lengthInSec`(=6s) 只在周期起点
 *     发 1 颗、寿命 2.0/1.5s —— "亮一下、等一会儿"。若在粒子死亡时原地复活，
 *     星点就永远不灭了。
 *
 * ── 存疑项（已在 config 里如实标注，不敢当已知）────────────────────────────
 *  a. 噪声的**绝对量级**推不出来：官方只说 damping 时"强度与频率成正比"，
 *     Unity 内部噪声场的归一化常数未公开 → 用 `noise.gain` 这个旋钮在桌面上校准。
 *  b. **Perlin 实现与 hash 未公开** → 只能做到「参数一致 + 算法族一致 + 量级校准」，
 *     不能宣称"与游戏逐值一致"。
 *  c. `in_TEXCOORD1 ≡ Custom1.xy` 是**逻辑锁定、非直读**（见 config.type.ts 的
 *     `customData` 注释）。唯一可判定实验 = 扫过行程 0.6 UV / 1.5 s、方向从左到右。
 *  d. `speedModifier` 已按官方 MinMaxCurve 解码（`speedModifierCurve`）：逐帧按归一化寿命
 *     求值并乘到本帧线性速度 / orbital / radial 位移上（Lilyiro_S5 蝴蝶中段悬停、末段复飞）；
 *     无曲线字段的旧 config 仍走原 scalar 出生速度乘子，逐位不变。
 *
 * ── 着色（对齐 `UVliudong` / `UVliudong_Blended` 的编译后 GLSL）──────────────
 * 游戏有两支 shader，8 个系统按**材质实际绑定**分两组（按 pathID 反查，非按名字）：
 *
 *   加色组 = {star, saoguang} → `UVliudong`（片元 `out.a = 1.0`，Pass0 `One/One`）
 *     片元（逐字来自 `_shader_extract/src_FX_qqc__UVliudong_plat5_0.txt`）：
 *       mask_rgb = texture2D(_mask,    maskUV).rgb      // ★ 取 rgb，不是 a
 *       tex      = texture2D(_Texture, texUV)
 *       c.rgb = mask_rgb * tex.rgb
 *       c.a   = tex.a * _Color.a                        // _Color.a = 1
 *       c     = c * vs_COLOR0                           // vs_COLOR0 = startColor
 *       c.rgb = c.rgb * _Color.rgb                      // _Color.rgb = (1,1,1)
 *       c.rgb = c.a * c.rgb                             // ★ 预乘 alpha
 *       c.rgb = c.rgb * _Alphe
 *       out.rgb = soft * c.rgb                          // soft = _mask02 = 空槽 ⇒ 1.0
 *       out.a   = 1.0                                   // ★ alpha 恒 1
 *
 *   常规组 = 其余 6 个 → `UVliudong_Blended`（Pass0 `SrcAlpha/OneMinusSrcAlpha`）
 *     片元：`out.rgb = tex.rgb * m * vs_COLOR0.rgb * _Color.rgb * _Alphe`
 *           `out.a   = m * tex.a * _Color.a * vs_COLOR0.a * _Alphe`   （m = _mask.x = 1）
 *
 * ★ 为什么不能用 `THREE.AdditiveBlending`：它是 `(SrcAlpha, One)`，而真 shader 是
 *   `(One, One)` + 片元里先 `c.rgb = c.a * c.rgb` 预乘、再把 alpha 置 1 输出。
 *   沿用 `AdditiveBlending` 而不预乘 ⇒ 少乘一次 alpha ⇒ 实测偏亮 2~2.5 倍
 *   （按材质值精算：star (2.18,1.68,1.31)、saoguang (4.89,2.92,1.96)）。
 *   故这里用 `CustomBlending` 显式设 `One/One`，并在片元里完成预乘。
 */

import * as THREE from 'three';
import {
  Configs,
  ParticleMeshConfig,
  ParticleMinMax,
  SubEmitterBinding,
} from '@src/config.type';
import {
  ResolvedSubEmitterBinding,
  resolveSubEmitterBindings,
} from '@src/subEmitterConfig';
import * as Scene from '@src/initScene';

const DEG2RAD = Math.PI / 180;

/**
 * P5-b 子发射器运行时守卫（2026-12-21）。
 *
 * DAG 解析器（`resolveSubEmitterBindings`）已经剔除了 error 绑定与闭合环的边；
 * 这里再给运行时的嵌套传播加两道硬闸：
 *   · 单次顶层 `update()` 内最多触发这么多次子发射器事件（预算在整棵递归树共享）；
 *   · 最多嵌套这么多层（顶层父系统 depth=0，子实例 depth=1…）。
 */
export const SUB_EMITTER_MAX_DEPTH = 8;
export const SUB_EMITTER_SPAWN_BUDGET = 256;

/** `instances` 的默认值 / 工程侧上限（与 `src/subEmitterConfig.ts` 的 `MAX_INSTANCES` 同口径） */
const DEFAULT_SUB_INSTANCES = 4;
const MAX_SUB_INSTANCES = 64;

/** 创建目标系统实例的工厂（由 `index.ts` 注入：按 target name 取贴图并 new ParticleAnimator） */
export type SubEmitterInstanceFactory = (
  config: ParticleMeshConfig
) => ParticleAnimator;

type SubEmitterBudget = { remaining: number };

type SubEmitterSlot = {
  animator: ParticleAnimator | null;
  seq: number;
  active: boolean;
  /** 子实例刚触发时只推进到当前帧末的剩余时间。 */
  pendingDt: number | null;
  /** 触发本槽的父粒子：Unity 子发射器跟随父粒子位置（World 子粒子在路径上留下拖尾）。 */
  parent: Particle | null;
};

type SubEmitterPool = {
  binding: SubEmitterBinding;
  target: ParticleMeshConfig;
  /** 原 config `subEmitters[]` 下标（Unity `TriggerSubEmitter(index)` 用） */
  bindingIndex: number;
  trigger: 'birth' | 'death' | 'manual';
  probability: number;
  inheritSize: boolean;
  inheritColor: boolean;
  inheritRotation: boolean;
  inheritLifetime: boolean;
  inheritDuration: boolean;
  maxInstances: number;
  instanceMaxNum?: number;
  slots: SubEmitterSlot[];
  triggers: number;
  skippedBudget: number;
  skippedDepth: number;
  skippedProbability: number;
};

/** 父粒子传给子实例的继承快照（只在触发那一刻采样一次） */
type InheritedProps = {
  sizeX: number;
  sizeY: number;
  colorR: number;
  colorG: number;
  colorB: number;
  colorA: number;
  rot: number;
  lifeFrac: number;
  /**
   * 兼容字段：Unity 2022.3 探针显示子发射器 MainModule 曲线始终按父粒子归一化
   * 寿命 `age / life` 采样（`InheritDuration` 位无额外可观测差异）；实际采样时间
   * 保存在子实例的 `subEmitterMainT`（与是否声明该继承位无关）。
   */
  durationFrac?: number;
};

/**
 * 四边形（两个三角形）6 个顶点的模块级常量表。
 *
 * `buildGeometry` 此前在**最热的内层循环**（每粒子每帧）里新建 4 个数组字面量
 * （SGA/SGB/qu/qv）⇒ 46 粒子 × 4 × 60fps ≈ 1.1 万次数组分配/秒（审查 P2）。
 * 数值与顺序与旧写法逐位一致。
 */
const QUAD_SX: readonly number[] = [-1, 1, 1, -1, 1, -1];
const QUAD_SY: readonly number[] = [-1, -1, 1, -1, 1, 1];
/** 0 = `u0` / 1 = `u1` */
const QUAD_U: readonly number[] = [0, 1, 1, 0, 1, 0];
/** 0 = `v0` / 1 = `v1` */
const QUAD_V: readonly number[] = [0, 0, 1, 0, 1, 1];

/** 丝带一个顶点写入（模块级函数，避免每段新建数组/闭包；字段顺序与原 `tri` 一致） */
function writeTrailVert(
  pos: Float32Array,
  uvs: Float32Array,
  muvs: Float32Array,
  als: Float32Array,
  scs: Float32Array,
  n: number,
  vx: number,
  vy: number,
  vu: number,
  vv: number,
  va: number,
  cr: number,
  cg: number,
  cb: number,
  ca: number,
  rds?: Float32Array | null,
  rdw = 0
): void {
  const o3 = n * 3;
  const o2 = n * 2;
  const o4 = n * 4;
  pos[o3] = vx;
  pos[o3 + 1] = vy;
  pos[o3 + 2] = 0;
  uvs[o2] = vu;
  uvs[o2 + 1] = vv;
  muvs[o2] = vu;
  muvs[o2 + 1] = vv;
  als[n] = va;
  // ★ 丝带分支同样要写 startColor（否则 attribute 留在 0 ⇒ 整条丝带全黑）
  scs[o4] = cr;
  scs[o4 + 1] = cg;
  scs[o4 + 2] = cb;
  scs[o4 + 3] = ca;
  if (rds) {
    // raodong 额外顶点流：`(baseU, baseV, customData.x, 0)`
    rds[o4] = vu;
    rds[o4 + 1] = vv;
    rds[o4 + 2] = rdw;
    rds[o4 + 3] = 0;
  }
}

/**
 * curl 数值中心差分的步长。
 *
 * ★ 取值有硬约束：把坐标换算到采样空间后，噪声特征尺度 ≈ 1/frequency = 2.0，
 * 差分步长必须**远小于**它。取与特征同量级（例如 1.0）时差分退化成
 * "跨整个噪声特征求差"，实测 max|∇·N| ≈ 4.65 —— 场里出现明显源/汇，
 * 已经不是 curl 场了（curl 的定义性质就是无源无汇）。取 0.01 后散度回到 1e-3 以下。
 */
const NOISE_EPS = 0.01;

/** 预热步长 / 时间上限（见 prewarm()） */
const PREWARM_DT = 1 / 60;
const PREWARM_MAX_SEC = 30;
/** P2 culling PauseAndCatchup 最多补算的离屏秒数（防长时间隐藏后一次性重放） */
const CATCHUP_MAX_SEC = 30;

/**
 * `_mask` **空槽**的替身：1×1 白图。
 *
 * Unity 对未赋值的贴图槽采样返回 `(1,1,1,1)`，这张图表达同一语义（8 个系统里只有
 * `saoguang` 有 `_mask`，其余 7 个都走这里）。
 *
 * ★ 为什么不用"片元里判空跳过采样"：给 `sampler2D` 绑 `null` 在 WebGL 下是**未定义行为**
 *   （部分驱动会警告并返回黑 ⇒ 遮罩变成全黑，比不采样更糟）。
 * 模块级单例：8 个系统共用一张，不必各建一个 GPU 纹理对象。
 */
const WHITE_1X1 = new THREE.DataTexture(
  new Uint8Array([255, 255, 255, 255]),
  1,
  1,
  THREE.RGBAFormat
);
WHITE_1X1.needsUpdate = true;

/* ─────────────────────────── 确定性伪随机 ─────────────────────────── */

/**
 * mulberry32。替代 Unity 的 autoRandomSeed。
 * 用固定种子是为了**可复现**：同一份 config 每次跑出的粒子分布必须一致，
 * 否则像素级验收没法比对（A/B 两版会因随机而不同）。
 */
export class Rng {
  private s: number;

  constructor(seed: number) {
    this.s = seed >>> 0;
  }

  public next(): number {
    this.s = (this.s + 0x6d2b79f5) | 0;
    let t = Math.imul(this.s ^ (this.s >>> 15), 1 | this.s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  public range(a: number, b: number): number {
    return a + (b - a) * this.next();
  }
}

/* ─────────────────────────── Perlin / Curl 噪声 ─────────────────────────── */

const PERM = new Uint8Array(512);

(function initPerm() {
  // 固定置换表（不依赖随机种子）→ 噪声场可复现
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    p[i] = i;
  }
  let seed = 20260917;
  for (let i = 255; i > 0; i--) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const j = seed % (i + 1);
    const t = p[i];
    p[i] = p[j];
    p[j] = t;
  }
  for (let i = 0; i < 512; i++) {
    PERM[i] = p[i & 255];
  }
})();

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function grad(hash: number, x: number, y: number, z: number): number {
  const h = hash & 15;
  const u = h < 8 ? x : y;
  const v = h < 4 ? y : h === 12 || h === 14 ? x : z;
  return ((h & 1) === 0 ? u : -u) + ((h & 2) === 0 ? v : -v);
}

/** Ken Perlin improved noise（3D），返回值大致落在 [-1, 1] */
function perlin3(x: number, y: number, z: number): number {
  const X = Math.floor(x) & 255;
  const Y = Math.floor(y) & 255;
  const Z = Math.floor(z) & 255;
  x -= Math.floor(x);
  y -= Math.floor(y);
  z -= Math.floor(z);
  const u = fade(x);
  const v = fade(y);
  const w = fade(z);
  const A = PERM[X] + Y;
  const AA = PERM[A] + Z;
  const AB = PERM[A + 1] + Z;
  const B = PERM[X + 1] + Y;
  const BA = PERM[B] + Z;
  const BB = PERM[B + 1] + Z;
  return lerp(
    lerp(
      lerp(grad(PERM[AA], x, y, z), grad(PERM[BA], x - 1, y, z), u),
      lerp(grad(PERM[AB], x, y - 1, z), grad(PERM[BB], x - 1, y - 1, z), u),
      v
    ),
    lerp(
      lerp(
        grad(PERM[AA + 1], x, y, z - 1),
        grad(PERM[BA + 1], x - 1, y, z - 1),
        u
      ),
      lerp(
        grad(PERM[AB + 1], x, y - 1, z - 1),
        grad(PERM[BB + 1], x - 1, y - 1, z - 1),
        u
      ),
      v
    ),
    w
  );
}

/**
 * 三轴互不相关的偏移，用来构造向量势场 Ψ = (perlin(q+O₁), perlin(q+O₂), perlin(q+O₃))。
 * 官方 NoiseModule 文档明说算法基于 **Curl Noise**，内部由多个 Perlin 样本合成。
 */
/**
 * 三轴互不相关的偏移，用来构造向量势场 Ψ = (perlin(q+O₁), perlin(q+O₂), perlin(q+O₃))。
 * 官方 NoiseModule 文档明说算法基于 **Curl Noise**，内部由多个 Perlin 样本合成。
 *
 * ★ P4 加了**第 4 组**偏移（`i = 3`）：它是 `sizeAmount` / `rotationAmount` 的
 *   **标量调制源**（见 `noiseScalar`）。加在数组尾部 ⇒ `i = 0/1/2` 的取值一字未动。
 */
const NOISE_OFFSET_X = [0, 31.416, -53.21, 8.771];
const NOISE_OFFSET_Y = [0, 47.853, 19.66, -66.394];
const NOISE_OFFSET_Z = [0, 12.793, 71.3, 41.05];

/**
 * **单层**势场：第 `i` 路、频率缩放 `f`。
 * `f = 1` 时与 P4 之前的原式 `perlin3(x + O_i, …)` **逐位相同**（`x × 1 ≡ x`，IEEE754 精确）。
 */
function psiLayer(
  i: number,
  x: number,
  y: number,
  z: number,
  f: number
): number {
  return perlin3(
    x * f + NOISE_OFFSET_X[i],
    y * f + NOISE_OFFSET_Y[i],
    z * f + NOISE_OFFSET_Z[i]
  );
}

/**
 * 势场 Ψ 的第 `i` 路（`i = 0/1/2`），**单层**（`octaveCount = 1`，= P4 之前的原式）。
 * 三路各用一组互不相同的偏移 ⇒ 三路互不相关。
 */
function psi(i: number, x: number, y: number, z: number): number {
  return psiLayer(i, x, y, z, 1);
}

/**
 * ★ P4：**标量噪声场**（第 4 路势场）—— `sizeAmount` / `rotationAmount` 的取值来源。
 *
 * ★ 为什么另开一路、而不用 curl 的某个分量：
 *   ① **量级有界**：Perlin 本身大致落在 ±0.7，`sizeAmount` 可以直接当"幅度"用
 *      （`尺寸乘子 = 1 + 标量 × sizeAmount`），不会像 curl 分量（实测 |N| 可达 ~3.7）
 *      那样把尺寸乘成负数；
 *   ② **与可见位移不相关**：位置推力只消费 curl 的 x/y，另开一路就不会出现
 *      "往哪边推就往哪边胀"的假相关。
 *   ⚠️ Unity 内部取的是哪一路**未公开** ⇒ 这是**本项目口径**，如实标注为存疑项。
 *
 * `oct > 1` ⇒ 与 curl 一样在**势场**上做 fBm 叠层（振幅 `mul^k`、频率 `scale^k`、
 * 除以 `Σ振幅` 归一化）。
 */
function noiseScalar(
  x: number,
  y: number,
  z: number,
  oct: number,
  mul: number,
  scale: number,
  quality = 2
): number {
  const scalarLayer = (f: number): number => {
    if (quality === 2) {
      return psiLayer(3, x, y, z, f);
    }
    const ox = NOISE_OFFSET_X[3];
    const oy = NOISE_OFFSET_Y[3];
    const oz = NOISE_OFFSET_Z[3];
    if (quality === 1) {
      return perlin3(x * f + ox, y * f + oy, oz);
    }
    return perlin3(x * f + ox, oy, oz);
  };
  if (oct <= 1) {
    return scalarLayer(1);
  }
  let amp = 1;
  let f = 1;
  let range = 1;
  let sum = scalarLayer(1);
  for (let k = 1; k < oct; k++) {
    amp *= mul;
    f *= scale;
    range += amp;
    sum += scalarLayer(f) * amp;
  }
  return sum / range;
}

/** `curl3` 叠层支路的暂存（避免每次调用 new） */
const CURL_ACC = new THREE.Vector3();

/**
 * 把**一层**势场的 curl 累加进 `out`。
 *
 * ★ 差分步长 `h = NOISE_EPS / f` **必须与频率匹配**：高频层若仍用基频步长，
 *   截断误差 `O(h²·f³)` 会与该层本身的量级同阶 ⇒ 叠层里的高频层其实是一堆噪声垃圾
 *   （第一版实现就是这样，`_regress/74_` 的散度判据直接把这个问题抓了出来）。
 *   `f = 1` 时 `h = NOISE_EPS`、`amp/(2h)` 与单层支路**逐位相同**。
 */
function addLayerCurl(
  x: number,
  y: number,
  z: number,
  f: number,
  amp: number,
  out: THREE.Vector3
): void {
  const h = NOISE_EPS / f;
  const inv = amp / (2 * h);
  const nx =
    psiLayer(2, x, y + h, z, f) -
    psiLayer(2, x, y - h, z, f) -
    (psiLayer(1, x, y, z + h, f) - psiLayer(1, x, y, z - h, f));
  const ny =
    psiLayer(0, x, y, z + h, f) -
    psiLayer(0, x, y, z - h, f) -
    (psiLayer(2, x + h, y, z, f) - psiLayer(2, x - h, y, z, f));
  const nz =
    psiLayer(1, x + h, y, z, f) -
    psiLayer(1, x - h, y, z, f) -
    (psiLayer(0, x, y + h, z, f) - psiLayer(0, x, y - h, z, f));
  out.set(nx * inv, ny * inv, nz * inv);
}

/**
 * Curl Noise：N = ∇ × Ψ，用中心差分。
 * 步长必须远小于噪声特征尺度（见 NOISE_EPS）。
 *
 * 暴露为 static 是为了让验收脚本能**直接调用真身**跑散度判据
 * （`_验证_粒子.py`：随机采样 2000 点算 max|∇·N|，应远小于场量级）。
 * 这条判据是 curl 的**定义性质**，比"看着像湍流"可靠得多。
 *
 * ★ P4：`oct > 1` ⇒ 逐层累加（每层用自己的步长，见 `addLayerCurl`），
 *   最后除以 `Σ振幅` 归一化（Cocos `ParticleNoise.getNoise` 同式）。
 *   `oct <= 1` ⇒ 走下面的**原式**，逐位不变。
 *   ⚠️ `mul = 0` 时高层的振幅全 0、`Σ振幅 = 1` ⇒ 结果退回单层（用 `k === 0` 直接
 *   `copy` + `range !== 1` 才除 ⇒ 连浮点结合顺序都不引入差异）。
 */
/**
 * P3（2026-12-21）：低维势场（Unity `NoiseModule.quality` 实测口径）。
 *
 *   · `quality = 2 High(3D)` ⇒ 3D Perlin 势场（原 `psiLayer`，逐位不变）；
 *   · `quality = 1 Medium(2D)` ⇒ 三路 2D 势场 `(y,z)/(z,x)/(x,y)`（各自用不同偏移）；
 *   · `quality = 0 Low(1D)` ⇒ 三路 1D 势场 `z/x/y`（各自用不同偏移）。
 *
 * 取 curl 后：Low 的 `N_x/N_y/N_z` 分别只依赖 `y/z/x`（固定坐标网格实测）；
 * Medium 的各分量依赖两个坐标；High 依赖三个坐标。
 */
function psiLayerQ(
  i: number,
  x: number,
  y: number,
  z: number,
  f: number,
  quality: number
): number {
  if (quality === 2) {
    return psiLayer(i, x, y, z, f);
  }
  const ox = NOISE_OFFSET_X[i];
  const oy = NOISE_OFFSET_Y[i];
  const oz = NOISE_OFFSET_Z[i];
  if (quality === 1) {
    if (i === 0) {
      return perlin3(y * f + ox, z * f + oy, oz);
    }
    if (i === 1) {
      return perlin3(z * f + ox, x * f + oy, oz);
    }
    return perlin3(x * f + ox, y * f + oy, oz);
  }
  if (i === 0) {
    return perlin3(z * f + ox, oy, oz);
  }
  if (i === 1) {
    return perlin3(x * f + ox, oy, oz);
  }
  return perlin3(y * f + ox, oy, oz);
}

const NOISE_QUALITY_GAIN = [1.65, 1.25, 1];

/** 低维 curl 的单层累加（`quality 0/1`；公式与 `addLayerCurl` 相同，只换势场）。 */
function addLayerCurlQ(
  x: number,
  y: number,
  z: number,
  f: number,
  amp: number,
  quality: number,
  out: THREE.Vector3
): void {
  const h = NOISE_EPS / f;
  const inv = amp / (2 * h);
  const nx =
    psiLayerQ(2, x, y + h, z, f, quality) -
    psiLayerQ(2, x, y - h, z, f, quality) -
    (psiLayerQ(1, x, y, z + h, f, quality) -
      psiLayerQ(1, x, y, z - h, f, quality));
  const ny =
    psiLayerQ(0, x, y, z + h, f, quality) -
    psiLayerQ(0, x, y, z - h, f, quality) -
    (psiLayerQ(2, x + h, y, z, f, quality) -
      psiLayerQ(2, x - h, y, z, f, quality));
  const nz =
    psiLayerQ(1, x + h, y, z, f, quality) -
    psiLayerQ(1, x - h, y, z, f, quality) -
    (psiLayerQ(0, x, y + h, z, f, quality) -
      psiLayerQ(0, x, y - h, z, f, quality));
  out.set(nx * inv, ny * inv, nz * inv);
}

function curl3(
  x: number,
  y: number,
  z: number,
  out: THREE.Vector3,
  oct = 1,
  omul = 0.5,
  oscale = 2,
  quality = 2
): THREE.Vector3 {
  if (quality !== 0 && quality !== 1) {
    if (oct > 1) {
      let amp = 1;
      let f = 1;
      let range = 1;
      for (let k = 0; k < oct; k++) {
        if (k > 0) {
          amp *= omul;
          f *= oscale;
          range += amp;
        }
        addLayerCurl(x, y, z, f, amp, CURL_ACC);
        if (k === 0) {
          out.copy(CURL_ACC);
        } else {
          out.add(CURL_ACC);
        }
      }
      if (range !== 1) {
        out.multiplyScalar(1 / range);
      }
      return out;
    }
    const h = NOISE_EPS;
    const inv = 1 / (2 * h);
    const nx =
      psi(2, x, y + h, z) -
      psi(2, x, y - h, z) -
      (psi(1, x, y, z + h) - psi(1, x, y, z - h));
    const ny =
      psi(0, x, y, z + h) -
      psi(0, x, y, z - h) -
      (psi(2, x + h, y, z) - psi(2, x - h, y, z));
    const nz =
      psi(1, x + h, y, z) -
      psi(1, x - h, y, z) -
      (psi(0, x, y + h, z) - psi(0, x, y - h, z));
    return out.set(nx * inv, ny * inv, nz * inv);
  }
  const q = quality;
  const gain = NOISE_QUALITY_GAIN[q];
  if (oct > 1) {
    let amp = 1;
    let f = 1;
    let range = 1;
    for (let k = 0; k < oct; k++) {
      if (k > 0) {
        amp *= omul;
        f *= oscale;
        range += amp;
      }
      addLayerCurlQ(x, y, z, f, amp, q, CURL_ACC);
      if (k === 0) {
        out.copy(CURL_ACC);
      } else {
        out.add(CURL_ACC);
      }
    }
    if (range !== 1) {
      out.multiplyScalar(1 / range);
    }
    return out.multiplyScalar(gain);
  }
  addLayerCurlQ(x, y, z, 1, 1, q, out);
  return out.multiplyScalar(gain);
}

/** 数值散度 ∇·N（验收判据用；`oct > 1` 时同样取叠层势场） */
function divCurlNumerical(
  x: number,
  y: number,
  z: number,
  h: number,
  oct = 1,
  omul = 0.5,
  oscale = 2
): number {
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const d0 =
    curl3(x + h, y, z, a, oct, omul, oscale).x -
    curl3(x - h, y, z, b, oct, omul, oscale).x;
  const d1 =
    curl3(x, y + h, z, a, oct, omul, oscale).y -
    curl3(x, y - h, z, b, oct, omul, oscale).y;
  const d2 =
    curl3(x, y, z + h, a, oct, omul, oscale).z -
    curl3(x, y, z - h, b, oct, omul, oscale).z;
  return (d0 + d1 + d2) / (2 * h);
}

/* ─────────────────────────── MinMaxCurve 求值 ─────────────────────────── */

/**
 * 曲线段内求值；keys 为空返回 1。
 *
 * P2（2026-12-21）：`tangents` 可选，与 `keys` 等长的 `[[inSlope, outSlope], ...]`
 * （Unity `Keyframe.inSlope/outSlope`，单位 = value / 归一化时间）。存在且格式
 * 有效时按三次 Hermite 求值（端点切线 × 段宽 h）；缺省 / 畸形时退回分段线性，
 * 旧 config 逐位不变。Unity 2022.3 `AnimationCurve` 探针已验证公式（diff ~1e-7）。
 */
function keysAt(
  keys: number[][],
  t: number,
  tangents?: Array<[number, number]>
): number {
  if (!keys || keys.length === 0) {
    return 1;
  }
  if (t <= keys[0][0]) {
    return keys[0][1];
  }
  for (let i = 1; i < keys.length; i++) {
    if (t <= keys[i][0]) {
      const a = keys[i - 1];
      const b = keys[i];
      const span = b[0] - a[0];
      const k = span === 0 ? 0 : (t - a[0]) / span;
      if (
        tangents &&
        Array.isArray(tangents[i - 1]) &&
        Array.isArray(tangents[i])
      ) {
        const m0 = Number(tangents[i - 1][1]);
        const m1 = Number(tangents[i][0]);
        if (Number.isFinite(m0) && Number.isFinite(m1)) {
          const k2 = k * k;
          const k3 = k2 * k;
          const h00 = 2 * k3 - 3 * k2 + 1;
          const h10 = k3 - 2 * k2 + k;
          const h01 = -2 * k3 + 3 * k2;
          const h11 = k3 - k2;
          return h00 * a[1] + h10 * m0 * span + h01 * b[1] + h11 * m1 * span;
        }
      }
      return a[1] + (b[1] - a[1]) * k;
    }
  }
  return keys[keys.length - 1][1];
}

/**
 * Unity `AnimationCurve` 端点取值模式（序列化字段 `m_PreInfinity` / `m_PostInfinity`）。
 *
 * ★★ 2026-12-22 Unity 2022.3.62f2 实测纠正（`D:/Unity/exp/pprobe/CurveWrapProbe.cs`）：
 *   C# `WrapMode` 写入 ScriptableObject 的 serialized 字段值是
 *     `0 = PingPong`（乒乓）、`1 = Loop`（循环）、`2 = Clamp / ClampForever`（保持端点）、
 *     `3 = Default`（实测 Evaluate 与 Loop 相同）。
 *   旧注释把 serialized 值误当成 `0=Constant,1=Linear,2=Cycle,3=CycleWithOffset,4=Oscillate`
 *   —— 导致 `hudie` 蝴蝶的 `RotationModule.x`（raw `m_PostInfinity = 1`，本应循环）被当成
 *   线性外推/或缺失字段被钳死，翅膀扇完前 15% 寿命就不动了。
 *
 * `pre` / `post` 缺省（旧 config 不带这两个字段）按 `Clamp`（2）处理；这同时保留了
 * 缺少这些元数据的既有一致观感（端点保持）—— 旧实现用 0 兜底也是保持端点值。
 * `headSlope` / `tailSlope` 仍保留在 config schema 供诊断/兼容，但 Unity 串行化模式里
 * **不存在 Linear 端点模式**，运行期不再用它们做端点外推。
 */
const INF_PINGPONG = 0;
const INF_LOOP = 1;
const INF_CLAMP = 2;
const INF_DEFAULT = 3;

/** `((a % n) + n) % n` —— JS 的 `%` 对负数取负，曲线回绕必须用这个 */
function modPos(a: number, n: number): number {
  return ((a % n) + n) % n;
}

/**
 * **带端点模式**的曲线求值（Unity `AnimationCurve` 语义）。
 *
 * `m_PostInfinity = 1`（Loop）在 Unity 中表示曲线在关键帧范围之外**循环重放**，
 * 不是线性外推。`hudie` 的 `RotationModule.x`（关键帧只覆盖寿命前 15.4%）以及
 * S6 `hudie01` 的 `uv.frameOverTime`（末键 0.0826）都依赖 Loop 持续扇动；
 * 折返（PingPong, 0）与端点保持（Clamp, 2）按 Unity 实测同义实现。
 * 缺省参数为 `INF_CLAMP`，保证无 `pre`/`post` 字段的旧 config 逐位保持端点值。
 */
function curveAt(
  keys: number[][],
  t: number,
  pre = INF_CLAMP,
  post = INF_CLAMP,
  _headSlope = 0,
  _tailSlope = 0,
  tangents?: Array<[number, number]>
): number {
  if (!keys || keys.length === 0) {
    return 1;
  }
  const first = keys[0];
  const last = keys[keys.length - 1];
  const t0 = first[0];
  const t1 = last[0];
  const span = t1 - t0;

  // ── 左端点之外 ──
  if (t < t0) {
    if (span > 1e-9) {
      if (pre === INF_LOOP || pre === INF_DEFAULT) {
        return keysAt(keys, t0 + modPos(t - t0, span), tangents);
      }
      if (pre === INF_PINGPONG) {
        const p = modPos(t - t0, 2 * span);
        return keysAt(keys, t0 + (p <= span ? p : 2 * span - p), tangents);
      }
    }
    return first[1];
  }

  // ── 右端点之外 ──
  if (t > t1) {
    if (span > 1e-9) {
      if (post === INF_LOOP || post === INF_DEFAULT) {
        return keysAt(keys, t0 + modPos(t - t0, span), tangents);
      }
      if (post === INF_PINGPONG) {
        const p = modPos(t - t0, 2 * span);
        return keysAt(keys, t0 + (p <= span ? p : 2 * span - p), tangents);
      }
    }
    return last[1];
  }

  return keysAt(keys, t, tangents);
}

/**
 * 出生时取一次的值（Unity 的 Initial module 在粒子出生时采样）。
 *
 * `mode`（Unity `ParticleSystemCurveMode`）：
 *   0 Constant          → `a`
 *   1 Curve             → 初始量取曲线 t=0 处的值 × `a`
 *   2 TwoCurves         → `minCurve(0)` 与 `maxCurve(0)` 之间按随机系数插值
 *   3 TwoConstants      → `[b, a]` 均匀随机
 *
 * ⚠️ 旧实现把 2/3 的语义写反（注释称 2=随机两常量、3=随机两曲线）却巧合地把
 * 两者都走 `rng.range(a,b)`：对本套大量 `mode=3` 的常量对没问题，但对 `mode=2`
 * （如 S9 `niao` 的 `sizeModule` 双曲线、S8 `trail01` 的双曲线速度）会丢失曲线。
 */
function spawnValue(mm: ParticleMinMax, rng: Rng, t = 0): number {
  if (!mm) {
    return 0;
  }
  switch (mm.mode) {
    case 0:
      return mm.a;
    case 1: {
      if (!mm.keysA || mm.keysA.length === 0) {
        return mm.a;
      }
      const cv = curveAt(
        mm.keysA,
        t,
        mm.pre,
        mm.post,
        mm.headSlope,
        mm.tailSlope,
        mm.tangentsA
      );
      return mm.a * cv;
    }
    case 2: {
      const hi =
        mm.keysA && mm.keysA.length > 0
          ? mm.a *
            curveAt(
              mm.keysA,
              t,
              mm.pre,
              mm.post,
              mm.headSlope,
              mm.tailSlope,
              mm.tangentsA
            )
          : mm.a;
      const preB = Number.isFinite(mm.preB as number)
        ? (mm.preB as number)
        : mm.pre;
      const postB = Number.isFinite(mm.postB as number)
        ? (mm.postB as number)
        : mm.post;
      const headB = Number.isFinite(mm.headSlopeB as number)
        ? (mm.headSlopeB as number)
        : mm.headSlope;
      const tailB = Number.isFinite(mm.tailSlopeB as number)
        ? (mm.tailSlopeB as number)
        : mm.tailSlope;
      const lo =
        mm.keysB && mm.keysB.length > 0
          ? mm.b * curveAt(mm.keysB, t, preB, postB, headB, tailB, mm.tangentsB)
          : mm.b;
      return lo + (hi - lo) * rng.next();
    }
    case 3:
      return rng.range(mm.a, mm.b);
    default:
      return mm.a;
  }
}

/**
 * 寿命内乘子（SizeModule / RotationModule / VelocityModule / Noise 等用）。
 *
 * ★★ `mix` = **逐粒子随机系数**（一般传 `Particle.vmix`，出生时抽一次、终生不变）。
 * Unity 的 `MinMaxCurve` 四档语义（**已用 Unity 2022.3.62f2 实测**）：
 *   - `mode = 0` Constant   ⇒ `a`
 *   - `mode = 1` Curve      ⇒ `a × curveA(t)`（曲线外推由 `curveAt` 处理）
 *   - `mode = 2` TwoCurves  ⇒ 每颗粒子固定随机系数 `mix` 在
 *       `b × curveB(t)` 与 `a × curveA(t)` 之间线性插值
 *       （实测：`sizeOverLifetime` 的两条曲线各自随 `age/life` 求值，粒子间比例终生不变）
 *   - `mode = 3` TwoConstants ⇒ `lerp(a, b, mix)`（逐粒子抽一次、终生不变）
 *
 * 旧实现的错误：`lifeMul` 只要 `keysA` 非空就走 max 曲线，`mode=2` 的 `keysB` 永远
 * 不参与（S9 `niao` 的 `sizeModule` 双曲线因此退化成单曲线）；而 `mode=3` 与
 * `mode=2` 又被混成同一支。这里统一修正。
 *
 * 为什么默认 `mix = 0` 而不必填：`emission.rateOverTime` 这类**系统级**曲线不属于
 * 逐粒子量，传 0 即取 min 侧（旧行为对常量 `mode=0` 取 `a`）。
 */
function lifeMul(mm: ParticleMinMax, t: number, mix = 0): number {
  if (!mm) {
    return 0;
  }
  switch (mm.mode) {
    case 0:
      return mm.a;
    case 1: {
      if (!mm.keysA || mm.keysA.length === 0) {
        return mm.a;
      }
      return (
        mm.a *
        curveAt(
          mm.keysA,
          t,
          mm.pre,
          mm.post,
          mm.headSlope,
          mm.tailSlope,
          mm.tangentsA
        )
      );
    }
    case 2: {
      const hi =
        mm.keysA && mm.keysA.length > 0
          ? mm.a *
            curveAt(
              mm.keysA,
              t,
              mm.pre,
              mm.post,
              mm.headSlope,
              mm.tailSlope,
              mm.tangentsA
            )
          : mm.a;
      const preB = Number.isFinite(mm.preB as number)
        ? (mm.preB as number)
        : mm.pre;
      const postB = Number.isFinite(mm.postB as number)
        ? (mm.postB as number)
        : mm.post;
      const headB = Number.isFinite(mm.headSlopeB as number)
        ? (mm.headSlopeB as number)
        : mm.headSlope;
      const tailB = Number.isFinite(mm.tailSlopeB as number)
        ? (mm.tailSlopeB as number)
        : mm.tailSlope;
      const lo =
        mm.keysB && mm.keysB.length > 0
          ? mm.b * curveAt(mm.keysB, t, preB, postB, headB, tailB, mm.tangentsB)
          : mm.b;
      return lo + (hi - lo) * mix;
    }
    case 3:
      return mm.a + (mm.b - mm.a) * mix;
    default:
      return mm.a;
  }
}

/**
 * 旧名保留（velocity / force / noise 等调用点仍用它）：如今 `lifeMul` 已完整处理
 * `mode = 2` 的 `keysA/keysB` 双曲线，这里只是直通。
 */
function lifeMulMix(mm: ParticleMinMax, t: number, mix: number): number {
  return lifeMul(mm, t, mix);
}

/**
 * 校验并清洗运行期的 MinMaxCurve（用于新增的 `gravityModifierCurve` / `startDelayCurve`）。
 * 配置写坏（`{}` / 缺 mode/a/b / keys 含非有限数）时返回 null，走旧数值字段回退，
 * 避免 `lifeMul` 产生 undefined → `p.gvy` 变 NaN 把粒子位置污染成整屏消失。
 */
function sanitizeMinMax(mm: any): ParticleMinMax | null {
  if (!mm || typeof mm !== 'object') {
    return null;
  }
  const mode = mm.mode;
  if (
    typeof mode !== 'number' ||
    !Number.isFinite(mode) ||
    Math.floor(mode) !== mode ||
    mode < 0 ||
    mode > 3
  ) {
    return null;
  }
  if (
    typeof mm.a !== 'number' ||
    !Number.isFinite(mm.a) ||
    typeof mm.b !== 'number' ||
    !Number.isFinite(mm.b)
  ) {
    return null;
  }
  const validKeys = (keys: any): boolean => {
    if (keys === undefined) return true;
    if (!Array.isArray(keys)) return false;
    return keys.every(
      (k: any) =>
        Array.isArray(k) &&
        k.length >= 2 &&
        Number.isFinite(k[0]) &&
        Number.isFinite(k[1])
    );
  };
  if (!validKeys(mm.keysA) || !validKeys(mm.keysB)) {
    return null;
  }
  const validTangents = (tans: any): boolean => {
    if (tans === undefined) return true;
    if (!Array.isArray(tans)) return false;
    return tans.every(
      (p: any) =>
        Array.isArray(p) &&
        p.length >= 2 &&
        typeof p[0] === 'number' &&
        Number.isFinite(p[0]) &&
        typeof p[1] === 'number' &&
        Number.isFinite(p[1])
    );
  };
  if (!validTangents(mm.tangentsA) || !validTangents(mm.tangentsB)) {
    return null;
  }
  for (const field of [
    'pre',
    'post',
    'headSlope',
    'tailSlope',
    'preB',
    'postB',
    'headSlopeB',
    'tailSlopeB',
  ]) {
    const v = mm[field];
    if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v))) {
      return null;
    }
  }
  return mm as ParticleMinMax;
}

/**
 * 绕 Z 轴旋转二维向量（弧度）。用于把**本地速度**折算到世界（见 `Particle.localRot`）。
 * 只做一次性旋转，不需要缓存 sin/cos —— 调用点每帧每粒子最多 1 次，开销可忽略。
 */
function rotVec(x: number, y: number, rot: number): { x: number; y: number } {
  if (!rot) {
    return { x, y };
  }
  const cs = Math.cos(rot);
  const sn = Math.sin(rot);
  return { x: x * cs - y * sn, y: x * sn + y * cs };
}

/** 3D 向量暂存（四元数旋转用，避免每次分配） */
const QV_OUT = [0, 0, 0];
/** Noise nodeQuat 本地/世界坐标转换暂存 */
const NOISE_SCRATCH = [0, 0, 0];
/** alignToDirection 四元数旋转换暂存 */
const ALIGN_SCRATCH = [0, 0, 0];

/**
 * 把 3D 向量按 Unity 世界四元数 `(x,y,z,w)` 旋转，结果写入 `out`（缺省复用模块缓冲）。
 *
 * 用途：`ParticleMeshConfig.nodeQuat` 存在时，把形状采样点 / 局部速度从粒子系统
 * 本地坐标投影到游戏世界（Unity 世界 x→屏幕右、y→屏幕上、z→深度）。旧引擎只保留
 * `nodeRotZ`（本地 X 在屏幕上的投影角），把本地 Y 也当成屏幕内轴 —— 这对
 * **S9 `qiqiu`/`niao`** 这类绕 X 轴 -90° 的发射器是错的：它们的本地 Y 指向屏幕深度，
 * 形状/速度的 Y 分量应投影为 0。
 */
function quatRotate3(
  qx: number,
  qy: number,
  qz: number,
  qw: number,
  vx: number,
  vy: number,
  vz: number,
  out: number[] = QV_OUT
): number[] {
  const ix = qw * vx + qy * vz - qz * vy;
  const iy = qw * vy + qz * vx - qx * vz;
  const iz = qw * vz + qx * vy - qy * vx;
  const iw = -qx * vx - qy * vy - qz * vz;
  out[0] = ix * qw + iw * -qx + iy * -qz - iz * -qy;
  out[1] = iy * qw + iw * -qy + iz * -qx - ix * -qz;
  out[2] = iz * qw + iw * -qz + ix * -qy - iy * -qx;
  return out;
}

/**
 * `ShapeModule.m_Scale` 的单轴缩放：
 *   · 字段缺省 / 非有限数 ⇒ 1（旧 config 的默认，旧行为）；
 *   · **显式 0 允许**（Unity 会把该轴压扁 —— 如 S9 `niao` 的 `m_Scale=(1,0,1)`，
 *     其本地 Y 轴被压成 0；旧实现 `boxY > 0 ? ... : 1` 把 0 当成 1，静默丢掉了这个
 *     压扁，`_regress/70` 旧断言也把错误行为钉成了"预期"）。
 */
function shapeScale(v: number | undefined): number {
  return typeof v === 'number' && isFinite(v) ? v : 1;
}

/**
 * P3：按 Unity `MinMaxCurve` 在任意归一化 `t` 处求值（**不消耗 rng**）。
 * 用于 `NoiseModule.remap`：Unity 的 remap 曲线输入是归一化噪声值，不是粒子寿命。
 * mode 0 Constant / 1 Curve / 2 TwoCurves（确定性取两端均值）/ 3 TwoConstants（取 a）。
 */
function sampleCurveAt(mm: ParticleMinMax, t: number): number {
  const mode = Number.isFinite(mm.mode) ? Math.floor(mm.mode as number) : 0;
  if (mode === 0) {
    return Number.isFinite(mm.a as number) ? (mm.a as number) : 0;
  }
  if (mode === 1) {
    if (!mm.keysA || !mm.keysA.length) {
      return Number.isFinite(mm.a as number) ? (mm.a as number) : 0;
    }
    const v = curveAt(
      mm.keysA,
      t,
      mm.pre,
      mm.post,
      mm.headSlope,
      mm.tailSlope,
      mm.tangentsA
    );
    return mm.a * v;
  }
  if (mode === 2) {
    const hi =
      mm.keysA && mm.keysA.length ? sampleCurveAt({ ...mm, mode: 1 }, t) : mm.a;
    const loFields: ParticleMinMax = {
      ...mm,
      mode: 1,
      a: Number.isFinite(mm.b as number) ? (mm.b as number) : mm.a,
      keysA: mm.keysB || [],
      pre: Number.isFinite(mm.preB as number) ? (mm.preB as number) : mm.pre,
      post: Number.isFinite(mm.postB as number)
        ? (mm.postB as number)
        : mm.post,
      headSlope: Number.isFinite(mm.headSlopeB as number)
        ? (mm.headSlopeB as number)
        : mm.headSlope,
      tailSlope: Number.isFinite(mm.tailSlopeB as number)
        ? (mm.tailSlopeB as number)
        : mm.tailSlope,
      tangentsA: mm.tangentsB,
    };
    const lo =
      mm.keysB && mm.keysB.length ? sampleCurveAt(loFields, t) : loFields.a;
    return (hi + lo) * 0.5;
  }
  return Number.isFinite(mm.a as number) ? (mm.a as number) : 0;
}

/** Unity 2022.3 NoiseModule 默认 remap 曲线：输入 [0,1] → 输出 [-1,1]（恒等映射）。 */
const NOISE_REMAP_IDENTITY: ParticleMinMax = {
  mode: 1,
  a: 1,
  b: 0,
  keysA: [
    [0, -1],
    [1, 1],
  ],
  keysB: [],
};

/** 把单个噪声分量按 Unity 2022.3 remap 语义过曲线：`t = clamp((n+1)/2,0,1)`。 */
function remapNoiseComponent(n: number, curve: ParticleMinMax): number {
  const t = clamp01((n + 1) * 0.5);
  return sampleCurveAt(curve, t);
}

/* ── 逐属性独立的粒子随机系数（2026-12-18，Unity 实测：不同属性的随机量独立）──
 *
 * Unity 探针 `ParticleProbe5`：2000 颗粒子 `startSize X/Y` 都取 TwoConstants(0,10)
 * 时 `corr(sizeX,sizeY)=0.010`、`corr(sizeX,rotation)=-0.073`（独立抽签）。
 * 旧实现所有 `MinMaxCurve` 随机支路都复用同一个 `Particle.vmix` ⇒ 同一颗粒子的
 * velocity.x/y（S6 `huaban (1)`、S8 `trail01`）落成同一条对角线上的 1D 分布。
 * 这里保留 `p.vmix` 作为 sizeModule 主系数（既有快照/回归兼容），其他属性用
 * `vmix` 经确定性哈希派生的独立 `[0,1)` 系数（不额外消耗 rng ⇒ 抽签序列不变）。
 */
const MIX_SIZE = 0;
const MIX_START_COLOR = 1;
const MIX_VEL_X = 2;
const MIX_VEL_Y = 3;
const MIX_VEL_Z = 4;
const MIX_FORCE_X = 5;
const MIX_FORCE_Y = 6;
const MIX_FORCE_Z = 7;
const MIX_NOISE_SCROLL = 8;
const MIX_NOISE_ROT = 9;
const MIX_NOISE_SIZE = 10;
const MIX_SIZE_BY_SPEED = 11;
const MIX_SIZE_BY_SPEED_Y = 12;
const MIX_COLOR_BY_SPEED = 13;
const MIX_ALPHA = 14;
const MIX_UV_START = 15;
const MIX_UV_FRAME = 16;
const MIX_ROT = 17;
const MIX_ROT_BY_SPEED = 18;
const MIX_INHERIT = 19;
const MIX_FLIP_X = 20;
const MIX_FLIP_Y = 21;
const MIX_ORBITAL_X = 22;
const MIX_ORBITAL_Y = 23;
const MIX_ORBITAL_Z = 24;
const MIX_RADIAL = 25;
const MIX_GRAVITY = 26;
const MIX_COLOR_RANDOM = 27;
/** P1：Size over Lifetime 的 Y 轴（separateAxes）与 Rotation over Lifetime X/Y 轴独立抽签 */
const MIX_SIZE_Y = 28;
const MIX_ROT_X = 29;
const MIX_ROT_Y = 30;
/** P2: per-trail TwoGradients / TwoColors mix factor (does not consume rng) */
const MIX_TRAIL_COLOR = 31;
/** VelocityModule.speedModifier 的 TwoCurves/TwoConstants 逐粒子系数 */
const MIX_VEL_SPEED_MOD = 32;

/** 由 `p.vmix`（salt=0 原样返回）派生的逐属性独立随机系数，返回 `[0,1)` */
function mixFor(vmix: number, salt: number): number {
  if (salt === 0) {
    return vmix;
  }
  let x = (Math.floor(vmix * 4294967296) | 0) ^ Math.imul(salt, 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

/**
 * 绕 **X / Y / Z 三轴同时**旋转一个 3D 向量（欧拉角 → 四元数 → 旋转）。
 *
 * ★ 用于 `VelocityModule.orbitalX/Y/Z`（P2）。合成顺序**逐字照搬** galacean 的
 *   `rotationByEuler()`（`packages/shader/.../ParticleCommon.glsl`，PR #3049）：
 *
 *     halfRoll = rz/2（Z）、halfPitch = rx/2（X）、halfYaw = ry/2（Y）
 *     quaX = cosYaw·sinPitch·cosRoll + sinYaw·cosPitch·sinRoll
 *     quaY = sinYaw·cosPitch·cosRoll − cosYaw·sinPitch·sinRoll
 *     quaZ = cosYawPitch·sinRoll − sinYawPitch·cosRoll
 *     quaW = cosYawPitch·cosRoll + sinYawPitch·sinRoll
 *     v'   = v + 2·cross(q.xyz, cross(q.xyz, v) + q.w·v)
 *
 *   ⚠️ 为什么敢照搬、又不敢自称"Unity 原版"：Unity 的 Shuriken 内部不公开，
 *   galacean 是**第三方实现且经过 code review 逐条核对过数学**，是本轮能拿到的最硬依据；
 *   但欧拉→四元数的**轴序**是各家自定义，故此处只保证"与 galacean 一致 + 单轴退化正确"
 *   （只给 `orbitalZ` 时严格等于绕 Z 转 `rz`，可逐位验证）。
 *
 * 结果写到 `out`（复用数组，避免每帧每粒子新建）。
 */
const EULER_OUT = [0, 0, 0];
function rotEuler3(
  vx: number,
  vy: number,
  vz: number,
  rx: number,
  ry: number,
  rz: number,
  out: number[] = EULER_OUT
): number[] {
  if (!rx && !ry && !rz) {
    out[0] = vx;
    out[1] = vy;
    out[2] = vz;
    return out;
  }
  const hr = rz * 0.5;
  const hp = rx * 0.5;
  const hy = ry * 0.5;
  const sr = Math.sin(hr);
  const cr = Math.cos(hr);
  const sp = Math.sin(hp);
  const cp = Math.cos(hp);
  const sy = Math.sin(hy);
  const cy = Math.cos(hy);
  const cycp = cy * cp;
  const sysp = sy * sp;
  const qx = cy * sp * cr + sy * cp * sr;
  const qy = sy * cp * cr - cy * sp * sr;
  const qz = cycp * sr - sysp * cr;
  const qw = cycp * cr + sysp * sr;
  // v' = v + 2·cross(q.xyz, cross(q.xyz, v) + q.w·v)
  const tx = qy * vz - qz * vy + qw * vx;
  const ty = qz * vx - qx * vz + qw * vy;
  const tz = qx * vy - qy * vx + qw * vz;
  out[0] = vx + 2 * (qy * tz - qz * ty);
  out[1] = vy + 2 * (qz * tx - qx * tz);
  out[2] = vz + 2 * (qx * ty - qy * tx);
  return out;
}

/**
 * `MinMaxCurve` 的**「按速度」归一化系数**（P2 三个 by-speed 模块共用）。
 *
 *   `rate = clamp((|v| − range[0]) / (range[1] − range[0]), 0, 1)`
 *
 * 逐字照 feng3d `ParticleSizeBySpeedModule` / `ParticleColorBySpeedModule` /
 * `ParticleRotationBySpeedModule` 三处**同一个式子**（`mathUtilClamp`）。
 * ⚠️ `range` 已由构造时折算到**世界单位/秒**，`speed` 亦为世界单位/秒。
 * ⚠️ `range[1] === range[0]` ⇒ 除以 0 ⇒ 退化为"速度低于下界取 0、否则取 1"
 *    （Unity 里这个区间退化时表现未定义，这里给一个不产生 NaN 的确定行为）。
 */
function speedRate(speed: number, r0: number, r1: number): number {
  const span = r1 - r0;
  if (span <= 1e-9) {
    return speed >= r1 ? 1 : 0;
  }
  const t = (speed - r0) / span;
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

/* ── P3：渲染侧（`ParticleSystemRenderer`）的几何口径 ──────────────────────
 *
 * ★★ 三种 billboard 的**世界基向量**（Cocos `editor/assets/chunks/builtin/internal/
 *    particle-common.chunk` 逐行可对照，与 Unity 手册描述一致）：
 *      · Billboard ：基 = 相机 right / up（世界）
 *      · Horizontal：基 = `(1,0,0)` 与 `(0,0,−1)` ⇒ 平面 = **世界 XZ 面**（水平）✓
 *      · Vertical  ：基 = 相机 right 的**水平分量** 与 `(0,1,0)` ⇒ 竖直、绕 Y 转向相机 ✓
 *
 * 本引擎把"世界 XY"直接当作屏幕平面（粒子顶点本来就写在屏幕坐标系里），
 * 所以"世界方向 → 屏幕二维"就是点乘相机的 right / up 两个基向量。
 * ⚠️ 相机基向量对**整个系统**取一次（本引擎无逐粒子 3D 位置），
 *   透视发散带来的误差量级 ≈ `粒子半径 / 相机距离`（本工程 < 0.1%），已接受。
 */
export interface CamBasis {
  rx: number;
  ry: number;
  rz: number;
  ux: number;
  uy: number;
  uz: number;
}

/**
 * 相机缺省基 —— 与"正视相机"（看向 −Z、无俯角无偏航无 roll）逐位一致。
 * `Scene.camera` 尚未初始化时退到这里（等价于 P3 之前的行为）。
 */
const CAM_IDENTITY: CamBasis = { rx: 1, ry: 0, rz: 0, ux: 0, uy: 1, uz: 0 };

/** 取相机世界基向量（right / up）。矩阵不可用 ⇒ 返回 `CAM_IDENTITY` */
function camBasis(): CamBasis {
  const cam = Scene.camera;
  if (!cam) {
    return CAM_IDENTITY;
  }
  cam.updateMatrixWorld();
  const m = cam.matrixWorld.elements;
  return { rx: m[0], ry: m[1], rz: m[2], ux: m[4], uy: m[5], uz: m[6] };
}

/** 世界方向 d 在屏幕 x 轴（相机 right）上的分量 */
function projX(dx: number, dy: number, dz: number, b: CamBasis): number {
  return dx * b.rx + dy * b.ry + dz * b.rz;
}

/** 世界方向 d 在屏幕 y 轴（相机 up）上的分量 */
function projY(dx: number, dy: number, dz: number, b: CamBasis): number {
  return dx * b.ux + dy * b.uy + dz * b.uz;
}

/**
 * 依 Render Mode 求 quad 的两条**单位半轴**（即 `sizeX = sizeY = 1` 时的半向量）。
 *
 * 返回 `[uAxX, uAxY, uAyX, uAyY]`，顶点 = `sgnA·uAx·sizeX + sgnB·uAy·sizeY`。
 *   · **Billboard(0)**：`uAx = 0.5·proj(right)`、`uAy = 0.5·proj(up)` ⇒ 屏幕轴对齐（现状）
 *   · **Horizontal(2)**：`uAx = 0.5·proj(X̂)`、`uAy = 0.5·proj(−Ẑ)`
 *     ⇒ 本工程正视相机下 `proj(X̂) = (1,0)`、`proj(−Ẑ) = (0,0)` ⇒ **高度为 0**
 *        （平面与视线共面 ⇒ 投影面积 0，与 Unity 里"看不见"一致）
 *   · **Vertical(3)**：`uAx = 0.5·proj(right 的水平分量)`、`uAy = 0.5·proj(Ŷ)`
 *     ⇒ 本工程下 `right` 本就水平 ⇒ `proj` 均为单位基 ⇒ **与 Billboard 逐位相同**
 *   · Stretched(1) / Mesh(4) / None(5)：不适用（前两者由调用方另算基，后者不生成四边形），
 *     这里返回 Billboard 的基只作为**兜底**（例如 Stretched 在速度为 0 时的退化姿态）。
 */
function renderModeAxes(mode: number, b: CamBasis): number[] {
  if (mode === 2) {
    return [
      0.5 * projX(1, 0, 0, b),
      0.5 * projY(1, 0, 0, b),
      -0.5 * projX(0, 0, 1, b),
      -0.5 * projY(0, 0, 1, b),
    ];
  }
  if (mode === 3) {
    // 相机 right 去掉沿世界 Y 的分量后归一化 —— 即 cocos 的 `camX`（水平、指向相机侧）
    const hl = Math.hypot(b.rx, b.rz);
    const nx = hl > 1e-9 ? b.rx / hl : 1;
    const nz = hl > 1e-9 ? b.rz / hl : 0;
    return [
      0.5 * projX(nx, 0, nz, b),
      0.5 * projY(nx, 0, nz, b),
      0.5 * projX(0, 1, 0, b),
      0.5 * projY(0, 1, 0, b),
    ];
  }
  return [
    0.5 * projX(b.rx, b.ry, b.rz, b),
    0.5 * projY(b.rx, b.ry, b.rz, b),
    0.5 * projX(b.ux, b.uy, b.uz, b),
    0.5 * projY(b.ux, b.uy, b.uz, b),
  ];
}

/**
 * 形状类型**归一化**：把 Unity 里已废弃的"外壳 / 边缘"变体折叠到基类型。
 *
 * 官方在枚举里逐个标注了 *"… is deprecated and does nothing. Please use
 * ShapeModule.radiusThickness instead, to control edge emission."*
 * （`UnityCsReference/Modules/ParticleSystem/Managed/ParticleSystemEnums.cs`）——
 * 即这些值在运行时**与基类型完全同义**，旧值只是序列化残留：
 *
 *   `1 SphereShell` → `0 Sphere`、`3 HemisphereShell` → `2 Hemisphere`、
 *   `7 ConeShell` → `4 Cone`、`9 ConeVolumeShell` → `8 ConeVolume`、
 *   `11 CircleEdge` → `10 Circle`（"edge" 语义由 `radiusThickness = 0` 表达）。
 *
 * ⚠️ 全包普查（`_work_形状族普查/`，41996 个 ParticleSystem）确认本游戏**一次都没用到**
 * 这 5 个值 ⇒ 折叠与否对现有产物零影响，纯粹是让类型分发闭合。
 */
function normShapeType(t: number): number {
  switch (t) {
    case 1:
      return 0;
    case 3:
      return 2;
    case 7:
      return 4;
    case 9:
      return 8;
    case 11:
      return 10;
    default:
      return t;
  }
}

/**
 * 形状采样点（**本地**、已按 `m_Scale` 各轴缩放前的量）→ 世界偏移。
 *
 * ★ 依 Unity `ShapeModuleUI.OnShapeToolGUI` 的发射矩阵
 *   `emitterMatrix = Matrix4x4.TRS(shape.position, Quaternion.Euler(shape.rotation), scale)`
 *   ⇒ **先各轴缩放 → 再绕 Z 旋转 → 最后加平移**（TRS 顺序）。
 *   与 Cocos `ShapeModule.constructMat()` + `Vec3.transformMat4(p.position, p.position, mat)`
 *   逐字同口径（`cocos/particle/emitter/shape-module.ts`），feng3d / LayaAir 同。
 *
 * @param px py  形状本地采样点（**未**乘 `m_Scale`、**未**乘 `localScale × unitScale` 的量已由调用方折算）
 * @param scX scY `m_Scale` 的 x/y 分量（调用方保证 > 0）
 * @param rot     `(m_Rotation.z + nodeRotZ)`，弧度
 * @param offX offY `m_Position` 的 x/y 分量（**已**折算成世界单位）
 */
function shapeXform(
  px: number,
  py: number,
  scX: number,
  scY: number,
  rot: number,
  offX: number,
  offY: number
): { x: number; y: number } {
  const r = rotVec(px * scX, py * scY, rot);
  return { x: r.x + offX, y: r.y + offY };
}

/* ── P3 发射器完整 TRS 跟踪（2D 屏幕投影的 2×2 线性部分 + 平移）── */

type EmitterMat2 = {
  a: number;
  b: number;
  c: number;
  d: number;
  x: number;
  y: number;
};

const EMI_TMP_X = [0, 0, 0];
const EMI_TMP_Y = [0, 0, 0];

function emitterMat2Of(mesh: any): EmitterMat2 {
  const pos = (mesh && mesh.position) || { x: 0, y: 0 };
  const sc = (mesh && mesh.scale) || { x: 1, y: 1 };
  const q = (mesh && mesh.quaternion) || { x: 0, y: 0, z: 0, w: 1 };
  const sx = Number.isFinite(sc.x) ? sc.x : 1;
  const sy = Number.isFinite(sc.y) ? sc.y : 1;
  if (
    !Number.isFinite(q.x) ||
    !Number.isFinite(q.y) ||
    !Number.isFinite(q.z) ||
    !Number.isFinite(q.w)
  ) {
    return {
      a: 1,
      b: 0,
      c: 0,
      d: 1,
      x: Number.isFinite(pos.x) ? pos.x : 0,
      y: Number.isFinite(pos.y) ? pos.y : 0,
    };
  }
  const vx = quatRotate3(q.x, q.y, q.z, q.w, sx, 0, 0, EMI_TMP_X);
  const vy = quatRotate3(q.x, q.y, q.z, q.w, 0, sy, 0, EMI_TMP_Y);
  return {
    a: vx[0],
    b: vy[0],
    c: vx[1],
    d: vy[1],
    x: pos.x,
    y: pos.y,
  };
}

function isIdentityMat2(m: EmitterMat2): boolean {
  return (
    Math.abs(m.a - 1) < 1e-12 &&
    Math.abs(m.b) < 1e-12 &&
    Math.abs(m.c) < 1e-12 &&
    Math.abs(m.d - 1) < 1e-12
  );
}

function mat2Changed(a: EmitterMat2, b: EmitterMat2): boolean {
  return a.a !== b.a || a.b !== b.b || a.c !== b.c || a.d !== b.d;
}

/**
 * 返回旧局部坐标 → 新局部坐标的仿射补偿（世界定点）：
 *   `local_new = M_new^{-1} · (M_old · local_old + pos_old - pos_new)`
 * 退化/奇异矩阵时退回纯平移（A=I）。
 */
function emitterDeltaAffine(
  oldM: EmitterMat2,
  newM: EmitterMat2
): { a: number; b: number; c: number; d: number; bx: number; by: number } {
  const det = newM.a * newM.d - newM.b * newM.c;
  const dxw = oldM.x - newM.x;
  const dyw = oldM.y - newM.y;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
    if (isIdentityMat2(oldM)) {
      return { a: 1, b: 0, c: 0, d: 1, bx: dxw, by: dyw };
    }
    return { a: 1, b: 0, c: 0, d: 1, bx: 0, by: 0 };
  }
  const ia = newM.d / det;
  const ib = -newM.b / det;
  const ic = -newM.c / det;
  const id = newM.a / det;
  return {
    a: ia * oldM.a + ib * oldM.c,
    b: ia * oldM.b + ib * oldM.d,
    c: ic * oldM.a + id * oldM.c,
    d: ic * oldM.b + id * oldM.d,
    bx: ia * dxw + ib * dyw,
    by: ic * dxw + id * dyw,
  };
}

function applyAffine2(
  a: number,
  b: number,
  c: number,
  d: number,
  bx: number,
  by: number,
  x: number,
  y: number
): [number, number] {
  return [a * x + b * y + bx, c * x + d * y + by];
}

/* ── P2 shape helpers (BoxShell/BoxEdge thickness, Donut, culling extent) ── */

function clamp01(v: any): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
}

/** `ShapeModule.boxThickness` -> clamped `[x,y,z]` (default zero). */
function shapeThickness(raw: any): [number, number, number] {
  if (Array.isArray(raw)) {
    return [clamp01(raw[0]), clamp01(raw[1]), clamp01(raw[2])];
  }
  if (raw && typeof raw === 'object') {
    return [clamp01(raw.x), clamp01(raw.y), clamp01(raw.z)];
  }
  return [0, 0, 0];
}

/**
 * Conservative emission-shape half extents in **screen XY world units** for
 * culling an empty/offscreen system. Mirrors each shape's sampling bounds and
 * projects local X/Y/Z through the node rotation (`nodeQuat` / `nodeRotZ`),
 * because a rotated box/cone can extend into the viewport even when its emitter
 * origin is outside (Akaset_S4 `glow01` 3D-rotated Box x=1000).
 */
function shapeExtentWorld(
  sh: any,
  s: number,
  u: number,
  nodeQuat?: unknown,
  nodeRotZ?: unknown
): [number, number] {
  if (!sh || !sh.enabled) {
    return [0, 0];
  }
  const su = Math.abs(s * u);
  const t = normShapeType(Number(sh.type) || 0);
  const scX = Math.abs(shapeScale(sh.boxX));
  const scY = Math.abs(shapeScale(sh.boxY));
  const scZ = Math.abs(shapeScale(sh.boxZ));
  let ex = 0;
  let ey = 0;
  let ez = 0;
  if (t === 5 || t === 15 || t === 16 || t === 18) {
    ex = 0.5 * scX * su;
    ey = 0.5 * scY * su;
  } else if (t === 12) {
    ex = Math.abs(Number(sh.radius) || 0) * scX * su;
  } else if (t === 17) {
    const r =
      Math.abs(Number(sh.radius) || 0) + Math.abs(Number(sh.donutRadius) || 0);
    ex = r * scX * su;
    ey = r * scY * su;
  } else {
    const r = Math.abs(Number(sh.radius) || 0);
    ex = r * scX * su;
    ey = r * scY * su;
    if (t === 4 || t === 8) {
      ez = Math.abs(Number(sh.length) || 0) * scZ * su;
    }
  }
  ex += Math.abs(Number(sh.offsetX) || 0) * su;
  ey += Math.abs(Number(sh.offsetY) || 0) * su;
  const rpa = Number(sh.randomPositionAmount);
  if (Number.isFinite(rpa) && rpa > 0) {
    ex += rpa * scX * su;
    ey += rpa * scY * su;
    ez += rpa * scZ * su;
  }
  const sr = ((Number(sh.rotZ) || 0) * Math.PI) / 180;
  const csr = Math.abs(Math.cos(sr));
  const ssr = Math.abs(Math.sin(sr));
  const ex2 = ex * csr + ey * ssr;
  const ey2 = ex * ssr + ey * csr;
  let axx = 1;
  let axy = 0;
  let ayx = 0;
  let ayy = 1;
  let azx = 0;
  let azy = 0;
  const nq = Array.isArray(nodeQuat) ? nodeQuat : null;
  if (
    nq &&
    nq.length >= 4 &&
    Number.isFinite(Number(nq[0])) &&
    Number.isFinite(Number(nq[1])) &&
    Number.isFinite(Number(nq[2])) &&
    Number.isFinite(Number(nq[3]))
  ) {
    let qx = Number(nq[0]),
      qy = Number(nq[1]),
      qz = Number(nq[2]),
      qw = Number(nq[3]);
    const ql = Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw);
    if (ql > 1e-12) {
      qx /= ql;
      qy /= ql;
      qz /= ql;
      qw /= ql;
      let v = quatRotate3(qx, qy, qz, qw, 1, 0, 0);
      axx = v[0];
      axy = v[1];
      v = quatRotate3(qx, qy, qz, qw, 0, 1, 0);
      ayx = v[0];
      ayy = v[1];
      v = quatRotate3(qx, qy, qz, qw, 0, 0, 1);
      azx = v[0];
      azy = v[1];
    }
  } else if (Number.isFinite(Number(nodeRotZ))) {
    const nr = (Number(nodeRotZ) * Math.PI) / 180;
    const c = Math.cos(nr);
    const sn = Math.sin(nr);
    axx = c;
    axy = sn;
    ayx = -sn;
    ayy = c;
  }
  const extX = ex2 * Math.abs(axx) + ey2 * Math.abs(ayx) + ez * Math.abs(azx);
  const extY = ex2 * Math.abs(axy) + ey2 * Math.abs(ayy) + ez * Math.abs(azy);
  return [extX, extY];
}

/** Max absolute value a MinMaxCurve can take (for conservative culling bounds). */
function curveMaxAbsValue(mm: any): number {
  if (!mm || typeof mm !== 'object') {
    return 0;
  }
  const mode = Math.floor(Number(mm.mode) || 0);
  const a = Math.abs(Number(mm.a));
  const b = Math.abs(Number(mm.b));
  const aOk = Number.isFinite(a) ? a : 0;
  const bOk = Number.isFinite(b) ? b : 0;
  const keysMax = (keys: any): number => {
    if (!Array.isArray(keys) || !keys.length) {
      return 1;
    }
    let m = 0;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (Array.isArray(k) && k.length > 1) {
        const v = Math.abs(Number(k[1]));
        if (Number.isFinite(v) && v > m) {
          m = v;
        }
      }
    }
    return m;
  };
  switch (mode) {
    case 0:
      return aOk;
    case 1:
      return aOk * keysMax(mm.keysA);
    case 2:
      return Math.max(aOk * keysMax(mm.keysA), bOk * keysMax(mm.keysB));
    case 3:
      return Math.max(aOk, bOk);
    default:
      return aOk;
  }
}

/** Validate a config colour-key array `[[t,[r,g,b]],...]`; null if malformed. */
function readColorKeys(raw: any): Array<[number, number[]]> | null {
  if (!Array.isArray(raw) || !raw.length) {
    return null;
  }
  const out: Array<[number, number[]]> = [];
  for (const k of raw) {
    if (!Array.isArray(k) || k.length < 2) {
      return null;
    }
    const t = Number(k[0]);
    const rgb = k[1];
    if (!Number.isFinite(t) || !Array.isArray(rgb) || rgb.length < 3) {
      return null;
    }
    const r = Number(rgb[0]);
    const g = Number(rgb[1]);
    const b = Number(rgb[2]);
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
      return null;
    }
    out.push([t, [r, g, b]]);
  }
  return out;
}

/** Validate an alpha-key array `[[t,a],...]`; null if malformed. */
function readAlphaKeys(raw: any): number[][] | null {
  if (!Array.isArray(raw) || !raw.length) {
    return null;
  }
  const out: number[][] = [];
  for (const k of raw) {
    if (!Array.isArray(k) || k.length < 2) {
      return null;
    }
    const t = Number(k[0]);
    const a = Number(k[1]);
    if (!Number.isFinite(t) || !Number.isFinite(a)) {
      return null;
    }
    out.push([t, a]);
  }
  return out;
}

/**
 * alpha 渐变求值（ColorModule.gradient 的 alphaKeys: [[t, a], ...]）。
 * 注意 t 小于首个关键帧时取**首个关键帧的值**（Unity 的渐变外推语义），
 * star 的首个 alpha 键在 t=0.1029 —— 若当成"从 0 开始"会让星点开头多淡入一次。
 */
function alphaCurve(keys: number[][], t: number): number {
  if (!keys || keys.length === 0) {
    return 1;
  }
  if (t <= keys[0][0]) {
    return keys[0][1];
  }
  for (let i = 1; i < keys.length; i++) {
    if (t <= keys[i][0]) {
      const a = keys[i - 1];
      const b = keys[i];
      const span = b[0] - a[0];
      const k = span === 0 ? 0 : (t - a[0]) / span;
      return a[1] + (b[1] - a[1]) * k;
    }
  }
  return keys[keys.length - 1][1];
}

/**
 * 两条梯度之间的**逐粒子**插值（Unity `MinMaxGradient` 的 `TwoGradients`）。
 *
 * `mix` = 出生时抽签存下的 `Particle.vmix`；`keysMin` 缺省/为空 ⇒ 直接返回 `keys` 的值，
 * 与旧 config（只有 `alphaKeys`）**逐位一致**。
 *
 * ★ 蝶语吟花 `yuan_glow` 的 ColorModule 正是 `minMaxState = 3`：
 *   max 侧 `0.632→0.784 / 0.715→0.078 / 0.868→0.588 / 1→0`（寿命后段**两次快闪**），
 *   min 侧 `0.166→0.972 / 1→0`（**单次平滑起伏**）。只取 max 会让全体粒子一起急闪，
 *   实录里则是"闪一下的"和"缓缓亮灭的"混在一起（2026-10-13 用户报"闪得太快"）。
 */
function alphaAt(
  keys: number[][],
  t: number,
  keysMin?: number[][],
  mix = 0
): number {
  const a = alphaCurve(keys, t);
  if (!keysMin || keysMin.length === 0) {
    return a;
  }
  const b = alphaCurve(keysMin, t);
  return a + (b - a) * mix;
}

/**
 * 在 Unity `Gradient` 上按 `u ∈ [0,1]` 采样 ⇒ `[r, g, b, a]`。
 *
 * ★ 颜色键与 alpha 键**各自按自己的时间轴**线性插值 —— Unity 的 `Gradient`
 *   本来就把 colorKeys / alphaKeys 分开存（`m_NumColorKeys` ≠ `m_NumAlphaKeys` 是常态），
 *   例如 `yuan_glow` 的 startColor 是 4 个颜色键 + 2 个 alpha 键。
 * ★ 两端之外取端点值（`GradientMode.Blend` 的钳位语义）。
 *
 * 用于 `startColor` 的 **Gradient / RandomColor** 档：**每颗粒子抽一次、终生不变**。
 */
function sampleGradient(
  colorKeys: Array<[number, number[]]> | undefined,
  alphaKeys: number[][] | undefined,
  u: number
): [number, number, number, number] {
  let r = 1;
  let g = 1;
  let b = 1;
  if (colorKeys && colorKeys.length) {
    const n = colorKeys.length;
    if (u <= colorKeys[0][0]) {
      r = colorKeys[0][1][0];
      g = colorKeys[0][1][1];
      b = colorKeys[0][1][2];
    } else if (u >= colorKeys[n - 1][0]) {
      r = colorKeys[n - 1][1][0];
      g = colorKeys[n - 1][1][1];
      b = colorKeys[n - 1][1][2];
    } else {
      for (let i = 1; i < n; i++) {
        if (u <= colorKeys[i][0]) {
          const p = colorKeys[i - 1];
          const q = colorKeys[i];
          const span = q[0] - p[0];
          const k = span === 0 ? 0 : (u - p[0]) / span;
          r = p[1][0] + (q[1][0] - p[1][0]) * k;
          g = p[1][1] + (q[1][1] - p[1][1]) * k;
          b = p[1][2] + (q[1][2] - p[1][2]) * k;
          break;
        }
      }
    }
  }
  const a = alphaKeys && alphaKeys.length ? alphaCurve(alphaKeys, u) : 1;
  return [r, g, b, a];
}

/**
 * P2 trail color gradient RGB factor at `t` (defaults to white [1,1,1]).
 * mode 2 TwoColors picks min/max by `mix < 0.5`; mode 3 lerps max/min by `mix`.
 */
function trailRgbAt(
  keysMax: Array<[number, number[]]> | null,
  keysMin: Array<[number, number[]]> | null,
  mode: number,
  mix: number,
  t: number
): [number, number, number] {
  if (!keysMax && !keysMin) {
    return [1, 1, 1];
  }
  const hi = sampleGradient(keysMax || undefined, undefined, t);
  let mr = hi[0];
  let mg = hi[1];
  let mb = hi[2];
  if (keysMin && keysMin.length) {
    const lo = sampleGradient(keysMin, undefined, t);
    if (mode === 2) {
      if (mix < 0.5) {
        mr = lo[0];
        mg = lo[1];
        mb = lo[2];
      }
    } else {
      mr += (lo[0] - mr) * mix;
      mg += (lo[1] - mg) * mix;
      mb += (lo[2] - mb) * mix;
    }
  }
  return [mr, mg, mb];
}

/**
 * 抽一颗粒子的 `startColor`（RGBA）。
 *
 * `u01` = 该粒子出生时抽到的 `[0,1)` 随机数（复用 `Particle.vmix`，
 * **不额外消耗 rng** ⇒ 形状/速度等模块的既有抽签序列零回归）。
 *
 * `mode`：
 *  · 1 / 4（Gradient / RandomColor）⇒ 在梯度上随机取一点；
 *  · 2（TwoColors）⇒ 每颗粒子二选一（`u01 < 0.5` 取首键 / 否则取末键，颜色与 alpha 同时选）；
 *  · 3（TwoGradients）⇒ 先在梯度上取一点，再与 min 梯度上同一点按 `u01` 做 lerp
 *    （Unity 用两个独立随机数，这里复用同一个 —— 分布仍是随机的，只是两轴相关，如实标注）；
 *  · 其余 / 无梯度 ⇒ 退回常量 `startColor`（旧 config 路径，逐位一致）。
 */
function pickStartColor(
  c: ParticleMeshConfig,
  u01: number
): [number, number, number, number] {
  const g = c.startColorGradient;
  if (
    g &&
    ((g.colorKeys && g.colorKeys.length) || (g.alphaKeys && g.alphaKeys.length))
  ) {
    if (g.mode === 2) {
      /**
       * Unity `ParticleSystemGradientMode.TwoColors`：minColor / maxColor 二选一
       * （不是沿渐变插值）。`_start_color_gradient(mode=2)` 把它们存成
       * colorKeys 首/末 + alphaKeys 首/末；逐粒子按 `u01 < 0.5` 取一侧。
       */
      const pickFirst = u01 < 0.5;
      const ck =
        g.colorKeys && g.colorKeys.length
          ? pickFirst
            ? g.colorKeys[0]
            : g.colorKeys[g.colorKeys.length - 1]
          : undefined;
      const ak =
        g.alphaKeys && g.alphaKeys.length
          ? pickFirst
            ? g.alphaKeys[0]
            : g.alphaKeys[g.alphaKeys.length - 1]
          : undefined;
      const rgb = ck ? ck[1] : [1, 1, 1];
      return [rgb[0], rgb[1], rgb[2], ak ? ak[1] : 1];
    }
    const hi = sampleGradient(g.colorKeys, g.alphaKeys, u01);
    if (g.mode === 3 && g.minAlphaKeys && g.minAlphaKeys.length) {
      const lo = sampleGradient(g.minColorKeys, g.minAlphaKeys, u01);
      return [
        hi[0] + (lo[0] - hi[0]) * u01,
        hi[1] + (lo[1] - hi[1]) * u01,
        hi[2] + (lo[2] - hi[2]) * u01,
        hi[3] + (lo[3] - hi[3]) * u01,
      ];
    }
    return hi;
  }
  const s = c.startColor || [1, 1, 1, 1];
  return [s[0], s[1], s[2], s[3]];
}

/* ─────────────────────────── 粒子 ─────────────────────────── */

type Particle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  /**
   * 出生时刻（**系统时钟**秒，`systemTime` 的同一条时间轴）。
   *
   * ★ burst 记为调度时刻 `startDelay + base + b.time`（不是"发现它的那一帧的 systemTime"），
   *   rateOverTime 记为帧内发射时刻 `prevSystemTime + tCross`。
   *
   * ★ 为什么每帧用 `age = systemTime − birthTime` 重算、而不是 `age += dt` 累加
   *   （2026-12 修 S9 的 3000 s 边界复现）：两套浮点累加各自舍入，跑几十分钟后
   *   `age` 会比 `systemTime` 慢 ~1e-9 s —— 恰好让「lifetime = N·cycle」的旧粒子在
   *   周期边界那一帧被判"还活着"，burst 被占坑拒绝，再等下一周期（又是 ~1 s 空窗）。
   *   从同一条系统时钟相减不会积累误差：`systemTime` 跨过 `birthTime + life` 的那一帧
   *   必然判死，且与周期边界判定用的是同一个 `systemTime`。
   */
  birthTime: number;
  /**
   * 本帧模拟该粒子用的时间步长（秒）。
   *
   * 出生那一帧 = 自**发射时刻**到本帧末尾的剩余时间（`≤ dt`；见 `spawn()` 的
   * `spawnAge`），之后恒为 `dt`。由 `step()` 的 §4 读取后复位为 `dt`。
   *
   * ★ 为什么不能直接用全局 `dt`（2026-12 修）：发射发生在一帧的**内部**——burst 在
   *   `base + b.time` 时刻、rateOverTime 在发射计数跨整数的时刻。若新生粒子拿整帧
   *   `dt` 的年龄，它相对 `systemTime` 就提前了 `dt − rem`；若拿 0（D1 挪走老化后），
   *   则永远落后一帧、边界上 `lifetime` 到期晚于周期 burst ⇒ 错过同帧替换、空一个周期。
   */
  simDt: number;
  /** 世界单位；已是"初始大小 × localScale × unitScale" */
  sizeX: number;
  sizeY: number;
  /**
   * P1：粒子初始 X 尺寸的**本地/prefab 单位**（= `sizeA × sizeScale`，不含
   * `localScale × unitScale`）。`sizeAffectsWidth` 的乘子必须用本地尺寸，避免把
   * 世界宽度再乘一次世界尺寸（双倍变换缩放）。
   */
  sizeLocalX: number;
  /** 贴图当前朝向（弧度） */
  rot: number;
  /** 限速上限（世界单位/秒，出生时定死，避免每帧重抽随机区间） */
  clampLimit: number;
  /**
   * UV 序列帧 `frameOverTime` 的**出生采样值**。
   *
   * 只在它是「常量 / 随机两常量」时被 `buildGeometry` 使用（值不随寿命变，故出生定一次即可）；
   * 若它是曲线（`mode = 1/2`），则忽略本字段、改由 `lifeMul(frameOverTime, age/life, vmix)` 求值。
   */
  uvFrameOver: number;
  /**
   * 本帧实际用于采样的序列帧号（0-based；`-1` = 该系统的 uv 未启用或只有 1 帧）。
   *
   * ★ 由 `buildGeometry()` **写回**，所以它**就是渲染真值本身**。
   *   验收脚本读它即可判断"同一颗粒子是否始终同一帧"（`qiqiu` 应恒定、`niao` 应遍历），
   *   而不必在测试里重抄一份公式 —— 那样就成了自证。
   *
   * ⚠️ P4：`uv.animationType = 1`（Single Row）时它是**行内**帧号（`0 … tilesX−1`）；
   *   整表档则是**整表**帧号（`0 … tilesX×tilesY−1`）。两种口径下都等于"该粒子的第 n 帧"。
   */
  uvFrame: number;
  /**
   * ★ P4：Single Row 档该粒子**播哪一行**（`0 … tilesY−1`）。
   *
   * 出生时定、终生不变（官方 `rowMode = Random` 逐字：*"Randomly select a row for each
   * particle **when producing the animation**"*）。
   * `rowMode = 1`（Random）⇒ 出生时用 `rng` 抽一次（**只在真正会出现随机行时才抽**，
   * 见 `spawn()` ⇒ 既有产物的抽签序列零回归）；其余（Custom / MeshIndex）⇒ `rowIndex`
   * （MeshIndex 在本引擎恒等于 0 —— 每套系统只用一个 mesh、只有一个子网格）。
   */
  uvRow: number;

  /**
   * ★ P4：本帧**标量噪声场**的取值（第 4 路势场，见 `noiseScalar`）。
   *
   * 用途 = `NoiseModule.sizeAmount` 的调制源（`buildGeometry` 读它算尺寸乘子）。
   * ★ 为什么是"另一路标量场"而不是 curl 的某个分量：
   *   ① Perlin 天然有界（约 ±0.7）⇒ `1 + 标量 × sizeAmount` 不会把尺寸乘成负数；
   *   ② 与可见位移（只消费 curl 的 x/y）**不相关** ⇒ 不会出现"往哪边推就往哪边胀"。
   *   ⚠️ Unity 未公开它的取值来源 ⇒ 本项目口径，存疑项。
   * `sizeAmount` / `rotationAmount` 都缺省时恒为 0（且**连采样都不做**）。
   */
  nzS: number;

  /**
   * ★ P4：本帧 curl 场的 **z 分量** —— 供 `rotationAmount` 用（2D 渲染丢弃的那一路）。
   * 缺省（`rotationAmount` 未声明）时恒为 0、无人读。
   */
  nzRot: number;

  /* ── 丝带轨迹（仅 `trail.enabled` 时使用，见 ParticleMeshConfig.trail）── */

  /**
   * 轨迹点**环形缓冲**（容量 `trail.maxPoints`），逻辑上按「旧 → 新」排列。
   *
   * 旧实现用 `unshift({...})`：O(n) 搬移 + 每记一点新建一个对象（审查 P2）。
   * 现在固定复用槽位对象，`trailHead` 指向最旧点、`trailCount` 是有效点数；
   * 逻辑下标 `k`（0 = 最旧 … count−1 = 最新）对应 `trail[(trailHead + k) % cap]`。
   *
   * ★ 头端**不**放在这里：渲染时把头端取成粒子**当前**位置（见 `buildGeometry`），
   *   否则丝带会比粒子本身滞后一个 `tstep`，看起来"脱节"。
   *   `t` = 记录时的 `systemTime`，用于按 `trail.lifetime` 淘汰。
   */
  trail: Array<{ x: number; y: number; t: number; u?: number }>;
  /** 环形缓冲最旧点所在下标 */
  trailHead: number;
  /** 环形缓冲有效点数（0 … `trail.maxPoints`） */
  trailCount: number;
  /**
   * 记点最小间距（世界单位）= `trail.minVertexDistance × localScale × unitScale`。
   * Unity 实测（2026-12-23）：每个模拟步若「距上次记点位移 ≥ minVertexDistance」
   * 就记一个点；`minVertexDistance = 0` 时只要位移非零就每帧记点（悬停/低速段也
   * 不会停记）。旧实现按出生速度反推 `speed×trailLife/maxPoints` 的步长，既会
   * 抽稀高速段、又会饿死低速段，已废弃。
   */
  tstep: number;
  /**
   * 本粒子丝带的**有效寿命（秒）** = `trail.lifetime × 粒子 startLifetime`。
   * Unity 2022.3 实测（TrailLifetimeProbe）：`TrailModule.lifetime` 是粒子寿命的
   * 倍率（hudie 0.1 × 12s = 1.2s；plife=2 时 0.1 → 0.2s；TwoConstants 寿命也按
   * 各自实际寿命缩放）。旧实现把它当绝对秒数 ⇒ 所有拖尾短 10 倍。
   */
  trailLifeEff: number;
  /** 该条丝带的世界**半**宽 */
  thw: number;
  /** 最近一次记点的位置（判距用） */
  lx: number;
  ly: number;
  /**
   * P1 trail：最近一次渲染用的基色/alpha 与有效半宽。
   * `dieWithParticles=false` 时粒子移除后冻结到 DetachedTrail，用于继续渲染/淡出。
   */
  trR: number;
  trG: number;
  trB: number;
  trA: number;
  trBaseA: number;
  trHw: number;
  trRdw: number;

  /**
   * 逐粒子随机主系数（出生时抽一次、终生不变），`[0,1)`。
   *
   * 保留作为 `sizeModule`（`MIX_SIZE=0`）的抽签系数；其他属性（velocity x/y/z、force、
   * noise、sizeBySpeed、colorBySpeed、alpha、uv、flip…）改用 `mixFor(p.vmix, salt)`
   * 派生的独立系数（Unity 实测不同属性独立抽签；不额外消耗 rng ⇒ 抽签序列不变）。
   */
  vmix: number;

  /**
   * 出生时抽定的 `startColor`（RGBA，**终生不变**）。
   *
   * ★ 为什么是**逐粒子**而不是 uniform：Unity 的 `startColor` 是 `MinMaxGradient`，
   *   只要 mode 不是纯色（1=Gradient / 2=TwoColors / 3=TwoGradients / 4=RandomColor），
   *   **每颗粒子各抽各的**。蝶语吟花 `yuan_glow` 是 mode=4，逐粒子 alpha ∈[0.275,0.588]
   *   ——正是"有的光圈很亮、有的几乎看不见"的来源（2026-10-13）。
   *   没有 `startColorGradient` 的旧 config ⇒ 直接拷 `meshConfig.startColor`，行为不变。
   */
  sc: [number, number, number, number];

  /**
   * 重力累计速度（世界单位/秒，**只含 y**）。
   *
   * `gravityModifier ≠ 0` 时每帧 `gvy += gravAccY · dt`（半隐式欧拉，与 Unity 一致），
   * 位置积分时为 `(p.vy + vvy + p.gvy) · dt`。恒 0 ⇒ 对旧 config 逐位无影响。
   *
   * ★ 2026-12-18：限速（ClampVelocityModule）已按 Unity 实测改为钳制**总速度**
   *   （含 `vvx/vvy/vvz` 与 `gvy`），不再只钳出生速度；`p.spd` 也是钳后总速度。
   */
  gvy: number;

  /**
   * P2 `textureMode = 4 (Static)`：粒子从出生累计走过的世界距离，以及上一帧
   * 位置（用来积分距离）。缺省 0；只有 trail 系统更新（非 trail 不产生开销）。
   */
  trailDist: number;
  trailStepX: number;
  trailStepY: number;
  /**
   * 本地坐标系相对世界的 Z 旋角（弧度；只有**盒形发射器**会给非 0 值）。
   *
   * ★ 为什么要它：Unity 的 **Simulation Space = Local**（本项目全系 `moveWithTransform = 0`
   *   ⇒ Local，S9 已定案）时，`VelocityModule` 的 x/y 是**发射器本地坐标**下的速度
   *   ⇒ 渲染到世界要跟着节点自身的旋角一起转。
   *   `hudie01 ×3` 的节点带 30.69° 旋角，不转就会出现"蝴蝶朝正右飞、但游戏里是朝右上飞"。
   *
   * ⚠️ 只由**盒形分支**赋值（`type = 5`）。锥形(Cone/ConeVolume)与圆形(Circle)分支保持
   *   原样（`0`）—— 它们的 `emitDir` 已经把节点旋转折进去了（`_构建_配置生成.py`：
   *   `emit_dir = normalize(quat_rot(q, (0,0,1)).xy)`），S8/S9 已按该口径对实录验收过，
   *   此处不动以免回归。Freesia 的 `huaban/shizi/lizi/hualizi` 节点旋角本来就是 0，
   *   所以真正受影响的只有 `hudie01 ×3`。
   */
  localRot: number;

  /**
   * P1：3D 初始/寿命旋转在**屏幕相机系**里的局部轴基（前两个分量用于渲染）。
   *   · `txx/txy` = 本地 X 轴在屏幕 x/y 的投影；`txz` = 深度分量（继续旋转用）
   *   · `tyx/tyy` = 本地 Y 轴在屏幕 x/y 的投影；`tyz` = 深度分量
   * 缺省/未启用（`tiltOn=false`）时恒为 `(1,0,0,0,1,0)`，旧路径不读它们。
   */
  txx: number;
  txy: number;
  txz: number;
  tyx: number;
  tyy: number;
  tyz: number;
  /** 本粒子是否启用 3D 轴投影（`startRotation3D` 或 `rotationSeparateAxes` X/Y 非零） */
  tiltOn: boolean;
  /**
   * P1 `ringBufferMode=1 (PauseUntilReplaced)`：是否**已经**停在寿命末态。
   * 到达寿命的那一帧仍参与一次积分（让末态位置走到 age=life），下一帧起跳过模拟。
   */
  ringPaused: boolean;

  /* ═══ P2「按速度与力」（2026-10-16）═════════════════════════════════════ */

  /**
   * z 坐标 / z 速度（世界单位）—— **只为「3D 演算、2D 渲染」服务**。
   *
   * ★ 为什么非有它不可：`VelocityModule.z`、`ForceModule.z`、以及 `orbitalX/Y`
   *   （绕 X / Y 轴的轨道旋转）都是 3D 量 —— 绕 X 轴转会搅动 (y,z)、绕 Y 轴会搅动 (z,x)，
   *   **不记 z 就算不对**。而渲染侧照旧**丢掉 z**（粒子恒在它所属 mesh 的 z 平面上），
   *   与本工程一贯的"2D 分层渲染"一致。
   *
   * ⚠️ 已知近似：Unity 里 z 位移还会让粒子远离/靠近相机 ⇒ 透视缩放，
   *   本引擎没有这层（画布 z 平面是常量），如实标注。
   * 恒 0 ⇒ 旧 config 逐位无影响。
   */
  z: number;
  vz: number;
  /** 本帧渲染用速度（世界单位/秒）：step 中按「实际位移 / pdt」记录，含 VelocityModule
   *  线性 / radial / orbital、重力与 InheritVelocity 等位置变化；Stretched Billboard
   *  的朝向与长度按 Unity 2022.3 BakeMesh 实测使用**实际运动速度**（不只出生速度）。 */
  rvx: number;
  rvy: number;
  rvz: number;
  /** Mesh + RenderAlignment=Velocity：按 Unity Euler 顺序累计的三轴初始/瞬时角度（弧度）。
   *  `startRotation3D` 的 X/Y/Z 为初值，`rotationOverLifetime.separateAxes` 的 X/Y
   *  以及 Z 曲线逐帧积分；对齐速度时 R_world = LookRotation(velocity, up) * Ry*Rx*Rz。 */
  eulerX: number;
  eulerY: number;
  eulerZ: number;

  /**
   * 本帧**总速度大小**（世界单位/秒）= `|v| = hypot(vx + volX, vy + volY + gvy, vz + volZ)`。
   *
   * 供 `ColorBySpeed` / `SizeBySpeed` / `RotationBySpeed` 归一化取 `rate` 用。
   * 由 `step()` **每帧写回**，`buildGeometry()` 只读（保证两者看到同一帧的值）。
   */
  spd: number;
};

/**
 * P1：`dieWithParticles=false` 时粒子移除后仍存活的丝带状态。
 *
 * 轨迹点缓冲从 Particle 整组转移（不复制、不重排），额外保存“头端点”——即粒子
 * 死亡/被替换时的位置与时刻：它不占 `maxPoints` 配额，按 `trail.lifetime` 自然过期；
 * 颜色/半宽冻结为粒子最后一帧的渲染真值，后续只按点龄采样 `colorOverLifetime` alpha。
 */
type DetachedTrail = {
  trail: Array<{ x: number; y: number; t: number; u?: number }>;
  head: number;
  count: number;
  /** 冻结头端（粒子最后位置 + 移除时刻） */
  hx: number;
  hy: number;
  ht: number;
  /** 该粒子丝带的有效寿命（秒）= trail.lifetime × 粒子寿命（见 Particle.trailLifeEff） */
  tl: number;
  /** 冻结丝带半宽（已含 sizeAffectsWidth） */
  hw: number;
  /** 冻结基色/alpha（inheritParticleColor=false 时为白色/1） */
  cr: number;
  cg: number;
  cb: number;
  ca: number;
  baseA: number;
  /** 冻结 raodong 额外顶点流权重（非 raodong 恒 0） */
  rdw: number;
  /** P2 trail TwoGradients/TwoColors 固定随机系数（冻结；旧 config 不读） */
  cmix: number;
  /** P2 Static textureMode 头端冻结 UV（负累计行程） */
  headU: number;
};

/* ─────────────────────── P1 配置归一化辅助 ─────────────────────── */

/**
 * 新 P1 可选 MinMaxCurve 的宽容解析：优先用 `sanitizeMinMax`；若缺 `b`（手写配置常见）
 * 用 `a` 补齐。无法得到有限 `a` 或非法 mode 时返回 null（调用方按缺省处理，不让 NaN
 * 进入顶点缓冲）。旧字段路径不经过这里，保持逐位不变。
 */
function p1Curve(mm: any): ParticleMinMax | null {
  const clean = sanitizeMinMax(mm);
  if (clean) {
    return clean;
  }
  if (!mm || typeof mm !== 'object') {
    return null;
  }
  const mode = Number.isFinite(mm.mode) ? Math.floor(mm.mode as number) : 0;
  if (mode < 0 || mode > 3) {
    return null;
  }
  const a = Number(mm.a);
  if (!Number.isFinite(a)) {
    return null;
  }
  const b = Number.isFinite(mm.b) ? (mm.b as number) : a;
  const keys = (ks: any): number[][] =>
    Array.isArray(ks)
      ? ks.filter(
          (k: any) =>
            Array.isArray(k) &&
            k.length >= 2 &&
            Number.isFinite(k[0]) &&
            Number.isFinite(k[1])
        )
      : [];
  return {
    ...(mm as any),
    mode,
    a,
    b,
    keysA: keys(mm.keysA),
    keysB: keys(mm.keysB),
  } as ParticleMinMax;
}

/** `ringBufferLoopRange`：接受 `[x,y]` / `{x,y}`；归一化并保证 `0 ≤ x < y ≤ 1`，非法回退 `[0,1]` */
function normLoopRange(raw: any): [number, number] {
  if (!raw) {
    return [0, 1];
  }
  const x = Array.isArray(raw) ? Number(raw[0]) : Number(raw.x);
  const y = Array.isArray(raw) ? Number(raw[1]) : Number(raw.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return [0, 1];
  }
  const a = Math.min(1, Math.max(0, x));
  const b = Math.min(1, Math.max(0, y));
  return b - a > 1e-6 ? [a, b] : [0, 1];
}

/**
 * 归一化 `CustomDataModule` 的 2×4 曲线矩阵（stream 0 = Custom1XYZW / stream 1 =
 * Custom2XYZW）。接受 `vectors[stream][component]`、键为 `"vector0_0"` / `"0_0"` 的
 * 对象、8 项扁平数组，以及顶层 raw 别名 `vector0_0..vector1_3`。
 * 只做**数据结构归一化**；哪些分量有具体渲染目标由构造函数/着色器决定（本引擎仅
 * stream0 的 component0/1 有 `_Texture` UV 平移目标，其余为 metadata-only）。
 */
function readCustomDataVectors(cd: any): Array<Array<ParticleMinMax | null>> {
  const out: Array<Array<ParticleMinMax | null>> = [
    [null, null, null, null],
    [null, null, null, null],
  ];
  if (!cd || typeof cd !== 'object') {
    return out;
  }
  const put = (si: number, ci: number, v: any) => {
    if (si < 0 || si > 1 || ci < 0 || ci > 3) return;
    const c = p1Curve(v);
    if (c) out[si][ci] = c;
  };
  const vec = cd.vectors;
  if (Array.isArray(vec)) {
    if (vec.some((v: any) => Array.isArray(v))) {
      for (let si = 0; si < 2; si++) {
        const row = vec[si];
        if (!Array.isArray(row)) continue;
        for (let ci = 0; ci < 4; ci++) put(si, ci, row[ci]);
      }
    } else if (vec.length === 8) {
      for (let si = 0; si < 2; si++) {
        for (let ci = 0; ci < 4; ci++) put(si, ci, vec[si * 4 + ci]);
      }
    }
  } else if (vec && typeof vec === 'object') {
    for (const k of Object.keys(vec)) {
      const m = /^(?:vector)?([01])_([0-3])$/.exec(k);
      if (m) put(Number(m[1]), Number(m[2]), (vec as any)[k]);
    }
  }
  for (let si = 0; si < 2; si++) {
    for (let ci = 0; ci < 4; ci++) {
      if (out[si][ci] === null) {
        put(si, ci, cd[`vector${si}_${ci}`]);
      }
    }
  }
  return out;
}

/* ─────────────────────────── 主类 ─────────────────────────── */

export class ParticleAnimator {
  private cfg: ParticleMeshConfig;
  /** 轿厢姿态角模式（仅轿厢组有值；其余为 undefined ⇒ 不干预出生朝向） */
  private cabinMode?: 'gravity' | 'game';
  /**
   * 轿厢**图元自带**的重力倾角（度）。只有轿厢组非 0（见 `FerrisWheelConfig.spriteTiltDeg`）。
   *
   * ★★ 为什么要有它（2026-10-11 修正的远古 bug）：图集里的 `FX_cf_chexiang01/02.png`
   *   是美术**按画面重力系画的**，图元自身相对画布就已经歪着 —— 放大对比很直观：
   *   **游戏实录**里同一只吊舱的窗格**竖直**，而**图元**的窗格是**歪的**。
   *   代码若只转 `startRotation`（另有 −15°），两份就**叠成 −30°** ⇒ 两个档位都多歪 15°
   *   （用户实测：`gravity` 渲染 ≈ −30°、`game` 也剩 ≈ −15°）。
   *   把它加进出生朝向 = 把素材那一份抵消掉，`startRotation` 的面值才等于真实渲染角。
   */
  private spriteTiltDeg: number;
  /**
   * 重力加速度（世界单位/秒²，世界 y 方向；本工程恒 ≤ 0 = 向下）。
   *
   * = `−gravityModifier × 9.81 × unitScale`（**不乘 localScale**：Unity 2022.3 实测
   * scale=1/30 世界位移相同，见构造函数 `gravAccY` 注释）。
   * `0` ⇒ 整套重力逻辑短路（其余 10 个系统逐位不变）。
   */
  private gravAccY = 0;
  /**
   * `gravityModifierCurve`（`InitialModule.gravityModifier` 的 MinMaxCurve 形态）。
   * 非 null 时每帧按**系统归一化时间**（`(systemTime − startDelay)/cycleSec`）与逐粒子
   * 随机系数求值，覆盖常量 `gravAccY`；缺省 null ⇒ 走既有常量路径，旧工程逐位不变。
   */
  private gravCurve: ParticleMinMax | null = null;
  /** 曲线重力换算系数 = `−9.81 × unitScale`（不乘 localScale，与常量路径同口径） */
  private gravCurveScale = 0;
  /** `startDelayCurve`（MinMaxCurve 形态）与本次起播的有效延时（秒） */
  private startDelayCurve: ParticleMinMax | null = null;
  private startDelayVal = 0;

  /* ══════════════════════════════════════════════════════════════════════════
   * P2「按速度与力」—— 六个模块的**预计算开关**（2026-10-16）
   *
   * 全部**缺省为 false / 0** ⇒ 旧 config 走的是"整段短路"，逐位无影响。
   * 预计算的目的只是把 `enabled && 字段存在` 这类判断从"每帧每粒子"挪到构造时。
   * ══════════════════════════════════════════════════════════════════════════ */

  /** `VelocityModule.z` 有值且模块启用（z 只在"速度大小"里起作用，见 config 注释） */
  private volZOn = false;
  /** `VelocityModule` 的 x/y 是否按**世界**空间给（false = Local，缺省 = 现状） */
  private volWorld = false;
  /** full velocityOverLifetime.speedModifier curve (if declared; legacy scalar path stays) */
  private velSpeedCurve: ParticleMinMax | null = null;
  /** 轨道旋转（绕 X/Y/Z 的角速度）是否启用 */
  private orbOn = false;
  /** 径向速度是否启用 */
  private radOn = false;
  /** 轨道中心（**世界单位**） */
  private orbOx = 0;
  private orbOy = 0;
  private orbOz = 0;
  /** `ForceModule` 启用 */
  private folOn = false;
  /** `ForceModule` 的 x/y 是否按**世界**空间给 */
  private folWorld = false;
  /**
   * `InheritVelocityModule` 启用。
   *
   * ★★ 官方硬口径：`simulationSpace !== World(1)` 时**该模块整个被忽略**
   *   （ScriptReference 逐字："only has an effect if the Particle System is set to
   *   simulate in world space"）⇒ 这里直接把守卫折进开关里。
   */
  private ivOn = false;
  /** 0 = Initial（出生加一次）、1 = Current（每帧跟随） */
  private ivMode = 0;
  /** 发射器速度（**世界单位/秒**） */
  private ivEvX = 0;
  private ivEvY = 0;
  /** `ColorBySpeedModule` 启用 */
  private cbsOn = false;
  /** 速度区间（**世界单位/秒**） */
  private cbsR0 = 0;
  private cbsR1 = 0;
  /** `SizeBySpeedModule` 启用 / 分轴 */
  private sbsOn = false;
  private sbsSep = false;
  private sbsR0 = 0;
  private sbsR1 = 0;
  /** `RotationBySpeedModule` 启用 */
  private rbsOn = false;
  private rbsR0 = 0;
  private rbsR1 = 0;

  /* ══════════════════════════════════════════════════════════════════════════
   * P4「UV / Noise 细节」—— 构造期预计算（2026-10-17）
   *
   * ★ 全部**缺省 = 与 P4 之前逐位一致**：
   *   `nzOct = 1`（单层势场）、`nzScrollOn = false`（不加滚动偏移）、
   *   `nzSizeOn = false`（尺寸乘子恒 1）、`nzRotOn = false`（不产生自转）、
   *   `uvTimeMode = 0`（按寿命曲线）、`uvSingleRow = false`（整表）、
   *   `uvStart = null`（起始帧 0）。
   * 依据（官方逐字 + Cocos 逐行 + 全包普查）见 `config.type.ts` 的 `uv` / `noise` 段
   * 与 `docs/design/RESEARCH_粒子系统复刻参考.md` §4.14 / §4.15。
   * ══════════════════════════════════════════════════════════════════════════ */

  /** `octaveCount`（≥1）与两层叠层的振幅/频率倍率（缺省 0.5 / 2.0，= Unity 模板值） */
  private nzOct = 1;
  private nzOctMul = 0.5;
  private nzOctScale = 2;
  /** `scrollSpeed` 非零 ⇒ 采样点加"系统时间 × 该速度"的偏移（见 `config.type.ts` 的 ①②） */
  private nzScrollOn = false;
  /** `sizeAmount` 非空 ⇒ `buildGeometry` 用 `p.nzS` 调制尺寸 */
  private nzSizeOn = false;
  /** `rotationAmount` 非空 ⇒ `step()` 用 `p.nzRot` 产生自转（度/秒） */
  private nzRotOn = false;
  /** `separateAxes` ⇒ 位置推力逐轴改用 `strength / strengthY / strengthZ` */
  private nzSep = false;
  /** P3：`quality` 0 Low(1D) / 1 Medium(2D) / 2 High(3D 缺省) */
  private nzQuality = 2;
  /** P3：`remapEnabled` 与逐轴 remap 曲线（缺省关闭 ⇒ 旧路径逐位不变） */
  private nzRemapOn = false;
  private nzRemapX: ParticleMinMax | null = null;
  private nzRemapY: ParticleMinMax | null = null;
  private nzRemapZ: ParticleMinMax | null = null;
  /** 逐轴有效强度（`damping` 与 `strength*` 已折进来；三轴相等 ⇒ 与 P4 之前同式） */
  private nzEffX = 0;
  private nzEffY = 0;
  private nzEffZ = 0;
  /** `timeMode`：0 Lifetime / 1 Speed / 2 FPS */
  private uvTimeMode = 0;
  /** `timeMode = 2` 的帧率（帧/秒） */
  private uvFps = 30;
  /** `timeMode = 1` 的速度区间（**世界单位/秒**，已乘 `localScale × unitScale`） */
  private uvSpdR0 = 0;
  private uvSpdR1 = 1;
  /** `startFrame`（帧号；`null` ⇒ 恒 0 = 现状） */
  private uvStart: ParticleMinMax | null = null;
  /** `animationType === 1`（Single Row） */
  private uvSingleRow = false;
  /** SingleRow 档的行源：0 Custom（`rowIndex`）/ 1 Random（出生抽）/ 2 MeshIndex（≡ 0） */
  private uvRowMode = 0;
  private uvRowIndex = 0;
  /** SingleRow 档的**行数**（= `tilesY`，出生抽行用） */
  private uvRows = 1;

  /* ══════════════════════════════════════════════════════════════════════════
   * P3「渲染侧」—— `ParticleSystemRenderer` 的**预计算**（2026-10-17）
   *
   * 全部**缺省 = 与 P3 之前逐位一致**：`rMode = 0`(Billboard)、单位半轴 = 屏幕轴、
   * 枢轴 = 0、`rRoll = true`、无 mesh、`fudgeToZ = 0`。
   * 依据（官方逐字 + Cocos 逐行）见 `config.type.ts` 的 `renderer` 段与
   * `docs/design/RESEARCH_粒子系统复刻参考.md` §4.12/§4.13。
   * ══════════════════════════════════════════════════════════════════════════ */

  /** Render Mode：0 Billboard / 1 Stretched / 2 Horizontal / 3 Vertical / 4 Mesh / 5 None */
  private rMode = 0;
  /**
   * quad 的**两条单位半轴**在屏幕上的分量：顶点 = `sgn_A·uAx·sizeX + sgn_B·uAy·sizeY`。
   *
   * ★ 为什么用"基向量投影"而不是"宽度/高度压缩系数"：
   *   Unity 的三种 billboard 本质是**平面在世界空间里的朝向**不同（Horizontal 的平面
   *   平行 XZ、Vertical 的竖直并绕 Y 转向相机），投影到屏幕后一般是个**平行四边形**。
   *   用两条基向量的屏幕投影直接表达，既覆盖了轴对齐的 Billboard（退化成矩形），
   *   也精确表达了退化的 Horizontal（一条线段），无需为每档另立公式。
   *   ⚠️ 本引擎只存 2D 位置 ⇒ 投影用的相机方向对**整个系统**取一次（不是逐粒子），
   *      差异仅来自透视发散，量级在 `粒子半径/相机距离` 以下（本工程 ≈ 0.1%）。
   */
  private uAxX = 0.5;
  private uAxY = 0;
  private uAyX = 0;
  private uAyY = 0.5;
  /** 旋转枢轴偏移（**粒子直径的倍数**，逐轴）；缺省 0 = 绕中心（现状） */
  private pvX = 0;
  private pvY = 0;
  /** `allowRoll`：是否施加屏幕自转（=`rotationOverLifetime` / `rotationBySpeed` 的角） */
  private rRoll = true;
  /** `alignment === 4 (Velocity)`：粒子基准朝向取**速度方向**的屏幕角 */
  private rAlignVel = false;
  /**
   * `alignment === 2 (Local)`：粒子/网格朝向继承发射器节点的屏幕旋角 `nodeRotZ`。
   *
   * ★ 2026-12 新增（S9 yun）：`config.type.ts` 的旧注释把 View/World/Local/Facing 四档
   *   说成"投影等价"，那只在节点旋角为 0 时成立。Unity 里 Local = "aligned to the
   *   Transform component of their GameObject"（ParticleSystemRenderer.renderAlignment），
   *   节点绕 Z 的旋角必须叠到图元朝向上；`p.localRot` 只服务于形状采样 / 局部速度，
   *   渲染用的 `p.rot` 之前没有消费它 ⇒ yun（alignment=2、nodeRotZ=-15.912°）的网格
   *   被画成轴对齐。缺省 `alignment=0 (View)` 不读该开关 ⇒ 既有工程逐位不变。
   */
  private rAlignLocal = false;
  /** Stretched：沿速度方向的长度系数（见 `config.type.ts` 逐字依据） */
  private rVelScale = 0;
  private rLenScale = 0;
  /** 屏幕尺寸钳制（**视口高的比例**）；`rMaxSize <= 0` ⇒ 关闭 */
  private rMinSize = 0;
  private rMaxSize = 0;
  /** 视口高的世界尺寸（`2·|z|·tan(fov/2)`）；钳制用，缺省 0 = 不钳制 */
  private rViewportH = 0;
  /** 逐轴镜像概率（0..1）；用出生抽签的 `p.vmix` 判定，不额外消耗 rng */
  private rFlipX = 0;
  private rFlipY = 0;
  /** Mesh 档：顶点（每顶点 2 float）/ UV（2 float）/ 索引；`null` ⇒ 回退 quad */
  private rMeshPos: Float32Array | null = null;
  private rMeshUv: Float32Array | null = null;
  private rMeshIdx: Uint16Array | null = null;
  private rMeshScale = 1;
  /** mesh 的 UV 包围盒（`min + max − uv` 即在该轴上镜像 —— 用于 `flip`） */
  private rMeshUMin = 0;
  private rMeshUMax = 1;
  private rMeshVMin = 0;
  private rMeshVMax = 1;
  /**
   * 材质贴图槽 Tiling/Offset（Unity `<slot>_ST`）：主贴图与 `_mask` 各一组。
   * 顶点 UV 写出的最后一步乘/加（顺序与 Unity vertex shader 一致：
   * 漂移/CustomData 先加到 `uv'`，再 `uv' × scale + offset`）。
   * 缺省恒等 `(1,1)/(0,0)` ⇒ 旧工程顶点数据逐位不变。
   */
  private texScaleX = 1;
  private texScaleY = 1;
  private texOffX = 0;
  private texOffY = 0;
  private maskScaleX = 1;
  private maskScaleY = 1;
  private maskOffX = 0;
  private maskOffY = 0;
  /**
   * `FX_qqc/raodong_add` / `Sprites/raodong_add` / `FX_qqc/raodong_alphablended`
   * 的噪声扰动层（2026-12-20；2026-12-20 扩展 alphablended）。
   *
   * `meshConfig.raodong` 存在时开启（add 走 add 分支，normal 走 alphablended 分支）；
   * 缺省 false ⇒ 旧工程走原 `UVliudong` 分支、顶点属性与着色器源码都不变。
   *
   * 参数对应 shader uniform：
   *   `uvScale/uvOffset` → `_Raodong_tex_ST`，`drift` → `_Rongdong_UV`，
   *   `strength` → `_G_Raodong_qiangdu`，`rotater` → `_Rotater`，
   *   `quse` → `_quse`，`power` → `_Power_i`（仅 alphablended）。
   * `_qiangdu` 已由管线乘进 `tint.rgb`，这里**不再**消费 `maskStrength`。
   */
  private raodongOn = false;
  private rdScaleX = 1;
  private rdScaleY = 1;
  private rdOffX = 0;
  private rdOffY = 0;
  private rdDriftX = 0;
  private rdDriftY = 0;
  private rdStrength = 0;
  private rdRotater = 0;
  private rdQuse = 0;
  private rdPower = 1;
  /** 额外顶点流：`(baseU, baseV, customData.x, 0)`，仅 raodongOn 时创建 */
  private rdAttr: THREE.BufferAttribute | null = null;
  /** 顶点/片元 `uTime`（= 系统时间）共享引用；非 raodong 为 null */
  private uTimeUniform: { value: number } | null = null;
  /**
   * `sortingFudge × fudgeToZ` 的 z 微调（世界单位，正 = 更靠近相机）。
   * 缺省 `0` ⇒ `mesh.position.z` 保持 config 给的值（现有产物逐位不变）。
   */
  private zShift = 0;

  private mesh: THREE.Mesh;
  private geometry: THREE.BufferGeometry;
  private posAttr: THREE.BufferAttribute;
  /** `_Texture` 的 UV（会随 customData / `_UV_t` 流动） */
  private uvTexAttr: THREE.BufferAttribute;
  /** `_mask` 的 UV（**不动** —— 与 `_Texture` 是两次独立采样） */
  private uvMaskAttr: THREE.BufferAttribute;
  private alphaAttr: THREE.BufferAttribute;
  /** 逐粒子 `startColor`（RGBA，4 float/顶点；见 geometry.setAttribute('aStartCol')） */
  private startColAttr: THREE.BufferAttribute;
  private rng: Rng;
  /** 可选节点世界四元数 `[x,y,z,w]`（`ParticleMeshConfig.nodeQuat`）；无则沿用 2D 口径 */
  private hasNq = false;
  private nqx = 0;
  private nqy = 0;
  private nqz = 0;
  private nqw = 1;
  /** 本地 X/Y/Z 轴经四元数旋转后在**屏幕 xy** 上的投影（2 个分量/轴） */
  private nbxX = 1;
  private nbxY = 0;
  private nbxZ = 0;
  private nbyX = 0;
  private nbyY = 1;
  private nbyZ = 0;
  private nbzX = 0;
  private nbzY = 0;
  private nbzZ = 1;

  private particles: Particle[] = [];

  /**
   * 几何体是否需要重建（TODO #9，2026-12-22）。
   *
   * 旧实现 `update()` 每帧无条件调 `buildGeometry()`（空系统已有早退，但「有粒子却
   * 没有仿真变化」的帧仍会重写顶点并给 5 个属性全标脏）。仿真是活跃的循环系统时
   * 每帧都会变（那一类本来就该每帧重建）；这里省掉的是 `dt = 0` 冻结帧、`!started`
   * 的停止态、以及连续空调用等「这一帧没有任何输入改变」的重建 + 上传。
   *
   * 置 true 的点 = 所有会改变渲染输入的入口：`spawn()`、`step()` 中实际推进/回收、
   * 发射器变换补偿、`detachTrail()` / `pruneDetachedTrails()`、`prewarm()`，
   * 以及 `restart()` / `clear()` 的立即刷新。`buildGeometry()` 消费后复位为 false。
   */
  private geometryDirty = true;

  /* ── P5-b 子发射器运行时（2026-12-21）─────────────────────────────────
   * 只有 `setSubEmitterBindings()` 被调用且本系统确实有 birth/death 绑定时
   * `subPools` 才非空；旧工程（没有 subEmitters）走原来的快路径。 */
  private subBindings: ResolvedSubEmitterBinding[] = [];
  private subFactory: SubEmitterInstanceFactory | null = null;
  private subPools: SubEmitterPool[] = [];
  /**
   * 子实例的 MainModule 曲线采样时间（父粒子触发时归一化寿命 `pr`；普通系统 null）。
   * Unity 2022.3 实测：birth=0 / death=1 / manual=age/life。
   */
  private subEmitterMainT: number | null = null;
  /** 构造时因 subEmitters 绑定尚未注入而推迟的 prewarm（setSubEmitterBindings 补跑） */
  private prewarmPendingWithSubs = false;
  private subTriggerSeq = 0;
  /** 当前实例作为「子发射器实例」被激活时，父粒子提供的继承快照 */
  private inherited: InheritedProps | null = null;

  /** 系统时间（秒）：lengthInSec 循环 + burst 触发用 */
  private systemTime = 0;
  /**
   * 是否已经"开跑"（`ParticleMeshConfig.autoplay`，2026-10-14）。
   *
   * `autoplay: false` 的组（动作特效那批）构造后停在 `false`：`step()` 直接返回，
   * 既不发 burst、也不推进 `systemTime` ⇒ 画面里一个粒子都没有；
   * 等 `restart()` 被 `config.actionEffects` 调用时才置 `true` 并从头跑。
   * 缺省 `true` ⇒ 与改动前逐位一致。
   */
  private started = true;
  /**
   * Unity `looping`（`ParticleMeshConfig.looping`，2026-10-14）。
   * `false` ⇒ 只跑一个 `cycleSec` 就停发（见该字段的注释）。缺省 `true`。
   */
  private looping = true;
  /** 系统组自转角（弧度），摩天轮用 */
  private groupAngle = 0;
  /**
   * P1：MainModule `ringBufferMode`（0 Disabled / 1 PauseUntilReplaced /
   * 2 LoopUntilReplaced）与归一化循环区间 `[ringLoopX, ringLoopY]`。
   * 缺省 0 ⇒ 旧寿命/容量路径逐位不变。
   */
  private ringMode = 0;
  private ringLoopX = 0;
  private ringLoopY = 1;
  /** P1：MainModule `simulationSpace`（raw `moveWithTransform = 1` ⇒ world） */
  private simWorld = false;
  /** config 是否显式声明了 system-level `simulationSpace`（决定是否覆盖旧 nested 字段） */
  private simSpaceExplicit = false;
  /** P1：`cullingMode`（0 Automatic / 1 PauseAndCatchup / 2 Pause / 3 AlwaysSimulate） */
  private cullingMode = 0;
  /** P2：配置提供的发射器恒速（世界单位/秒）；缺省 0 */
  private emitterVelX = 0;
  private emitterVelY = 0;
  /** P2：上一帧结束时的发射器世界位置（跟踪外部 mesh.position 变更） */
  private lastEmitterX = 0;
  private lastEmitterY = 0;
  /** P3：上一帧发射器完整 2D 线性变换（mesh 的 quaternion × scale） */
  private lastEmitterMat: EmitterMat2 = {
    a: 1,
    b: 0,
    c: 0,
    d: 1,
    x: 0,
    y: 0,
  };
  /** P3 `PauseAndCatchup` 离屏期间的发射器位移历史（上限 30s，按帧段） */
  private cullHist: Array<{
    dt: number;
    dx: number;
    dy: number;
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  }> = [];
  private cullHistDur = 0;
  /** 补算期间给世界空间新生粒子的历史发射器位置（相对当前最终位置的本地偏移） */
  private catchupSpawnActive = false;
  private catchupSpawnBaseX = 0;
  private catchupSpawnBaseY = 0;
  /** P2：本帧发射器位移（供 rateOverDistance 在帧内路径插值） */
  private emitterMotionDx = 0;
  private emitterMotionDy = 0;
  /** P2：离屏暂停状态 / PauseAndCatchup 累计的欠账秒数 */
  private cullingPaused = false;
  private catchupAcc = 0;
  /** P2：系统内粒子排序模式（0..6；0 = 开火顺序） */
  private sortMode = 0;
  /** P2：形状包围盒半径（空系统离屏判定用，世界单位） */
  private shapeExtX = 0;
  private shapeExtY = 0;
  /** P1：`SizeModule.separateAxes` 的 Y 曲线（null ⇒ Y 跟随 X，旧行为） */
  private sizeSepY: ParticleMinMax | null = null;
  /** P1：`InitialModule.rotation3D` 的 X/Y/Z 曲线（Z 回退 legacy `startRotation`） */
  private startRot3D = false;
  private startRotX: ParticleMinMax | null = null;
  private startRotY: ParticleMinMax | null = null;
  private startRotZ: ParticleMinMax | null = null;
  /** P1：`RotationModule.separateAxes` 的 X/Y 角速度曲线（缺省 ⇒ 无 3D 旋转） */
  private rotSepX: ParticleMinMax | null = null;
  private rotSepY: ParticleMinMax | null = null;
  /** P1：CustomData 全量曲线的 concrete targets（stream0 c0/c1） */
  private cdCurveX: ParticleMinMax | null = null;
  private cdCurveY: ParticleMinMax | null = null;
  private cdOn = false;
  private cdEnabled = false;
  /** rateOverTime 的发射累加器 */
  private emitAcc = 0;
  /** P2 rateOverDistance 的发射累加器（prefab 距离 × 速率的小数部分） */
  private emitDistAcc = 0;
  /** 已触发过的 burst，键为 `<周期序号>:<burst 序号>` */
  private burstFired: { [key: string]: boolean } = {};
  /** 当前 burst 批次内的序号 / 批次总量（Circle 的 BurstSpread 均布用） */
  private emittedInBatch = 0;
  private batchCount = 1;
  /** 复用的噪声缓冲，避免每帧 new */
  private noiseVec = new THREE.Vector3();

  /* ── 丝带轨迹（`trail.enabled` 时才用；字段语义见 ParticleMeshConfig.trail）── */
  private trailOn: boolean;
  /**
   * `trail.lifetime`：Unity TrailModule 的**寿命倍率**（不是绝对秒数）。
   * 每个轨迹点的存活时长 = 该值 × 粒子自身 `startLifetime`（见 Particle.trailLifeEff）。
   */
  private trailLife: number;
  /** `trail.minVertexDistance`（prefab 单位，步长下界） */
  private trailMinDist: number;
  /** 每条轨迹的点数上限（工程侧旋钮） */
  private trailMaxPts: number;
  /** `colorOverTrail` 的 alpha 键（沿丝带位置） */
  private trailTrailA: number[][];
  /** `colorOverLifetime` 的 alpha 键（轨迹点自身年龄） */
  private trailLifeA: number[][];
  /** `textureMode === 0`（Stretch）或旧缺省：保持既有 UV 路径 */
  private trailStretch: boolean;
  /** P1 TrailModule 标志/枚举（缺省严格等于旧行为） */
  private trailSizeAffectsWidth = false;
  private trailInheritColor = true;
  private trailDieWithParticles = true;
  private trailWorldSpace = false;
  /** 0 = Stretch；1 = Tile；2 = DistributePerSegment；3 = RepeatPerSegment；4 = Static */
  private trailTextureMode = 0;
  /** P2 trail color gradient fields (parsed from config; null/1 defaults = legacy) */
  private trailTrailColorKeys: Array<[number, number[]]> | null = null;
  private trailTrailColorKeysMin: Array<[number, number[]]> | null = null;
  private trailTrailAlphaMin: number[][] | null = null;
  private trailTrailMode = 1;
  private trailTrailMix = false;
  private trailLifeColorKeys: Array<[number, number[]]> | null = null;
  private trailLifeColorKeysMin: Array<[number, number[]]> | null = null;
  private trailLifeAlphaMin: number[][] | null = null;
  private trailLifeMode = 1;
  private trailLifeMix = false;
  /** Trail material slot 2 (`renderer.m_Materials[1]`): separate ribbon texture/shader. */
  private trailSep = false;
  private trailBlendAdd = false;
  private trailAlphe = 1;
  private trailTint: [number, number, number, number] = [1, 1, 1, 1];
  private trailTexScaleX = 1;
  private trailTexScaleY = 1;
  private trailTexOffX = 0;
  private trailTexOffY = 0;
  private trailMaskScaleX = 1;
  private trailMaskScaleY = 1;
  private trailMaskOffX = 0;
  private trailMaskOffY = 0;
  private trailDriftX = 0;
  private trailDriftY = 0;
  /** Vertex-buffer offset where the trail region starts when trailSep (materials split). */
  private trailRegionBase = 0;
  /** `dieWithParticles=false` 的 detached 轨迹（有上限，防固定顶点缓冲溢出） */
  private detachedTrails: DetachedTrail[] = [];
  private maxDetached = 0;

  /**
   * @param meshConfig 配置（长度量是 prefab 单位，靠 unitScale 一次换算到世界单位）
   * @param texture    已加载的 `_Texture`。粒子贴图是**直通 alpha**（不是 Spine 图集
   *                   那种预乘），所以既不开 premultiplyAlpha、也不做 RGB×255/alpha 反转
   * @param maskTexture 已加载的 `_mask`（仅 saoguang 有）。**空槽传 null 即可** ——
   *                   shader 里空槽等价于采样返回 (1,1,1,1)，代码里用"不采样"表达
   * @param cabinMode  **摩天轮轿厢组专用**：`game` ⇒ 出生朝向强制 **0°**（画布对齐，
   *                   与游戏实录一致）；`gravity` 或 `undefined` ⇒ 沿用 config 的
   *                   `startRotation`（解包值 −15°，随画面重力）。
   *                   非轿厢组**一律传 undefined**（由 `index.ts` 按 `cabinGroups` 判定）。
   *                   取证据与二选一的理由见 `config.type.ts` 的 `FerrisWheelConfig`。
   * @param spriteTiltDeg **轿厢图元自带的重力倾角**（度）：抵消素材里那一份，
   *                   叠加在上面 `cabinMode` 给出的角度之后。非轿厢组传 0（默认）。
   *                   为什么必须有它见字段注释（2026-10-11 修正）。
   * @param raodongTexture `raodong_add` 的独立噪声贴图（`_Raodong_tex`）；缺省传
   *                   null ⇒ 与主贴图共用同一张（管线在 `texture_is_main` 时省略文件名）。
   */
  constructor(
    meshConfig: ParticleMeshConfig,
    texture: THREE.Texture,
    maskTexture?: THREE.Texture | null,
    cabinMode?: 'gravity' | 'game',
    spriteTiltDeg?: number,
    raodongTexture?: THREE.Texture | null,
    trailTexture?: THREE.Texture | null,
    trailMaskTexture?: THREE.Texture | null
  ) {
    if (!texture) {
      throw 'particle texture does not fully loaded';
    }
    this.cfg = meshConfig;
    this.cabinMode = cabinMode;
    const add = meshConfig.blend === 'add';
    /**
     * `autoplay: false` ⇒ 开场不跑（见字段注释）。缺省 / 非 false ⇒ true。
     * 只认字面 `false`：写成 `0` / `"false"` 这类都按 `true` 处理（与旧行为一致、不猜）。
     */
    this.started = meshConfig.autoplay !== false;
    /**
     * `looping`：只认字面 `false`（缺省 true = 现状）。
     * 与 `autoplay` 同一口径 —— 不猜 `0` / `"false"` 这类写法。
     */
    this.looping = meshConfig.looping !== false;
    /**
     * P1：MainModule ring buffer / culling / simulation space / 3D rotations /
     * size separate axes / custom data。全部**缺省即旧行为**。
     */
    const rbRaw = Number(meshConfig.ringBufferMode);
    this.ringMode = rbRaw === 1 ? 1 : rbRaw === 2 ? 2 : 0;
    const lr = normLoopRange(meshConfig.ringBufferLoopRange);
    this.ringLoopX = lr[0];
    this.ringLoopY = lr[1];
    const cullRaw = Number(meshConfig.cullingMode);
    this.cullingMode =
      Number.isFinite(cullRaw) &&
      Math.floor(cullRaw) === cullRaw &&
      cullRaw >= 0 &&
      cullRaw <= 3
        ? cullRaw
        : 0;
    const evRaw = (meshConfig as any).emitterVelocity;
    if (
      Array.isArray(evRaw) &&
      evRaw.length >= 2 &&
      Number.isFinite(Number(evRaw[0])) &&
      Number.isFinite(Number(evRaw[1]))
    ) {
      this.emitterVelX = Number(evRaw[0]);
      this.emitterVelY = Number(evRaw[1]);
    }
    const ext = shapeExtentWorld(
      meshConfig.shape,
      Number.isFinite(meshConfig.localScale) ? meshConfig.localScale : 1,
      Number.isFinite(meshConfig.unitScale) ? meshConfig.unitScale : 1,
      meshConfig.nodeQuat,
      meshConfig.nodeRotZ
    );
    this.shapeExtX = ext[0];
    this.shapeExtY = ext[1];
    const simSpace: any = meshConfig.simulationSpace;
    this.simSpaceExplicit =
      simSpace === 'local' ||
      simSpace === 'world' ||
      simSpace === 0 ||
      simSpace === 1 ||
      simSpace === '0' ||
      simSpace === '1';
    this.simWorld = simSpace === 'world' || simSpace === 1 || simSpace === '1';
    this.sizeSepY =
      meshConfig.sizeModule &&
      meshConfig.sizeModule.enabled &&
      meshConfig.sizeModule.separateAxes === true
        ? p1Curve(meshConfig.sizeModule.y)
        : null;
    this.startRot3D = meshConfig.startRotation3D === true;
    if (this.startRot3D) {
      this.startRotX = p1Curve(meshConfig.startRotationX);
      this.startRotY = p1Curve(meshConfig.startRotationY);
      this.startRotZ = p1Curve(meshConfig.startRotationZ);
    }
    if (
      meshConfig.rotationEnabled &&
      meshConfig.rotationSeparateAxes === true
    ) {
      this.rotSepX = p1Curve(meshConfig.rotationCurveX);
      this.rotSepY = p1Curve(meshConfig.rotationCurveY);
    }
    const cdCfg: any = meshConfig.customData;
    this.cdEnabled = !!(cdCfg && cdCfg.enabled);
    this.cdOn = !!(cdCfg && cdCfg.enabled && cdCfg.offon !== 0);
    const cdVec = readCustomDataVectors(cdCfg);
    const cdLegacy =
      cdCfg && cdCfg.curve && typeof cdCfg.curve === 'object'
        ? (cdCfg.curve as ParticleMinMax)
        : null;
    this.cdCurveX = cdVec[0][0] || cdLegacy;
    this.cdCurveY = cdVec[0][1];
    /** 只认有限数：写错成 `null` / `"15"` / `NaN` 时按 0 处理（= 不做补偿，与旧行为一致） */
    this.spriteTiltDeg =
      typeof spriteTiltDeg === 'number' && isFinite(spriteTiltDeg)
        ? spriteTiltDeg
        : 0;
    this.rng = new Rng(1013 + meshConfig.name.length * 7919);
    /**
     * P0（2026-12-21）：`startDelay` / `gravityModifier` 的 MinMaxCurve 形态。
     * 只在新字段存在时才走入新路径；旧 config 缺省 ⇒ 不消耗 rng，逐位不变。
     */
    this.startDelayCurve = sanitizeMinMax(meshConfig.startDelayCurve);
    // 只有真正开跑（autoplay=true）的系统才在构造时抽样；autoplay=false 的动作
    // 特效等 ensureStarted()/restart() 起播时再抽，避免多消耗一次无用的 rng。
    this.startDelayVal = this.started ? this.sampleStartDelay() : 0;
    this.gravCurve = sanitizeMinMax(meshConfig.gravityModifierCurve);
    this.gravCurveScale =
      -9.81 *
      (Number.isFinite(meshConfig.unitScale) ? meshConfig.unitScale : 1);
    /**
     * 节点世界四元数 → 本地三轴在屏幕上的投影。仅在 config 显式提供 `nodeQuat`
     * 时启用（缺省走旧的 `nodeRotZ` 2D 口径，已有工程逐位不变）。
     */
    const nq = meshConfig.nodeQuat;
    if (
      Array.isArray(nq) &&
      nq.length >= 4 &&
      Number.isFinite(nq[0]) &&
      Number.isFinite(nq[1]) &&
      Number.isFinite(nq[2]) &&
      Number.isFinite(nq[3])
    ) {
      let qx = nq[0],
        qy = nq[1],
        qz = nq[2],
        qw = nq[3];
      const qlen = Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw);
      if (qlen > 1e-12) {
        qx /= qlen;
        qy /= qlen;
        qz /= qlen;
        qw /= qlen;
        this.hasNq = true;
        this.nqx = qx;
        this.nqy = qy;
        this.nqz = qz;
        this.nqw = qw;
        let v = quatRotate3(qx, qy, qz, qw, 1, 0, 0);
        this.nbxX = v[0];
        this.nbxY = v[1];
        this.nbxZ = v[2];
        v = quatRotate3(qx, qy, qz, qw, 0, 1, 0);
        this.nbyX = v[0];
        this.nbyY = v[1];
        this.nbyZ = v[2];
        v = quatRotate3(qx, qy, qz, qw, 0, 0, 1);
        this.nbzX = v[0];
        this.nbzY = v[1];
        this.nbzZ = v[2];
      }
    }

    /**
     * 重力加速度（世界单位/秒²）。
     * = `−gravityModifier × 9.81 × unitScale`
     *   · 9.81 = Unity `Physics.gravity` 的 y 分量默认值（本工程未改物理设置）；
     *   · **不乘 `localScale`**：Unity 2022.3 实测（ParticleSystem scalingMode=Hierarchy）：
     *     节点 scale=1 与 scale=30 时粒子的**世界**位移完全相同（1 s 位移 −0.250155），
     *     `Particle.velocity` 是 local 值、随 scale 反比缩放，两者抵消
     *     （scale=30: local −0.01635 × 30 = −0.4905/s；scale=1: local −0.4905 = −0.4905/s）。
     *     旧实现的 `× localScale` 让 30 倍缩放的 S6 花瓣重力强了 **30 倍**！
     *   · `× unitScale`：Unity 世界的 prefab 单位 → 本引擎世界单位。
     * `gravityModifier` 缺省 / 0 ⇒ 保持 0 ⇒ 整套重力逻辑短路。
     */
    const gravMod = Number.isFinite(meshConfig.gravityModifier)
      ? (meshConfig.gravityModifier as number)
      : 0;
    this.gravAccY =
      gravMod === 0
        ? 0
        : -gravMod *
          9.81 *
          (Number.isFinite(meshConfig.unitScale) ? meshConfig.unitScale : 1);

    /* ── P2「按速度与力」的开关预计算（缺省全关 ⇒ 旧 config 逐位无影响）──
     *
     * ⚠️ 速度类量（`radial` / `orbitalOffset` / `range`）都要乘
     *    `localScale × unitScale` 折到**世界单位**，与 `velocity.x/y` 同口径。
     */
    const s2w =
      (Number.isFinite(meshConfig.localScale) ? meshConfig.localScale : 1) *
      (Number.isFinite(meshConfig.unitScale) ? meshConfig.unitScale : 1);
    const vel = meshConfig.velocity;
    const velOn = !!(vel && vel.enabled);
    this.volZOn = velOn && !!vel!.z;
    this.volWorld = velOn && vel!.space === 1;
    this.velSpeedCurve =
      velOn && vel && (vel as any).speedModifierCurve
        ? p1Curve((vel as any).speedModifierCurve)
        : null;
    const orbX = velOn ? vel!.orbitalX : undefined;
    const orbY = velOn ? vel!.orbitalY : undefined;
    const orbZ = velOn ? vel!.orbitalZ : undefined;
    this.orbOn = !!(orbX || orbY || orbZ);
    this.radOn = velOn && !!vel!.radial;
    this.orbOx = ((vel && vel.orbitalOffsetX) || 0) * s2w;
    this.orbOy = ((vel && vel.orbitalOffsetY) || 0) * s2w;
    this.orbOz = ((vel && vel.orbitalOffsetZ) || 0) * s2w;
    const fol = meshConfig.force;
    this.folOn = !!(fol && fol.enabled);
    this.folWorld = !!(fol && fol.space === 1);
    const iv = meshConfig.inheritVelocity;
    /**
     * ★ `simulationSpace === 1`(World) 才算数 —— 官方逐字：Local 下该模块被忽略。
     *   缺省（`undefined`）按 0 = Local ⇒ 不生效（与"旧 config 没这个模块"一致）。
     */
    this.ivOn = !!(
      iv &&
      iv.enabled &&
      (this.simSpaceExplicit ? this.simWorld : iv.simulationSpace === 1)
    );
    this.ivMode = iv && iv.mode === 1 ? 1 : 0;
    this.ivEvX = iv && iv.emitterVelocity ? iv.emitterVelocity[0] || 0 : 0;
    this.ivEvY = iv && iv.emitterVelocity ? iv.emitterVelocity[1] || 0 : 0;
    const cbs = meshConfig.colorBySpeed;
    this.cbsOn = !!(cbs && cbs.enabled);
    this.cbsR0 = (cbs && cbs.range ? cbs.range[0] : 0) * s2w;
    this.cbsR1 = (cbs && cbs.range ? cbs.range[1] : 1) * s2w;
    const sbs = meshConfig.sizeBySpeed;
    this.sbsOn = !!(sbs && sbs.enabled);
    this.sbsSep = !!(sbs && sbs.separateAxes);
    this.sbsR0 = (sbs && sbs.range ? sbs.range[0] : 0) * s2w;
    this.sbsR1 = (sbs && sbs.range ? sbs.range[1] : 1) * s2w;
    const rbs = meshConfig.rotationBySpeed;
    this.rbsOn = !!(rbs && rbs.enabled);
    this.rbsR0 = (rbs && rbs.range ? rbs.range[0] : 0) * s2w;
    this.rbsR1 = (rbs && rbs.range ? rbs.range[1] : 1) * s2w;

    /* ── P4「UV / Noise 细节」的预计算 ────────────────────────────────────
     * 缺省（旧 config 没有这些字段）⇒ 下面每一个量都停在"与 P4 之前等价"的值上
     *（`nzOct=1` / `nzScrollOn=false` / `nzSizeOn=false` / `nzRotOn=false` /
     *  `nzSep=false` / `uvTimeMode=0` / `uvStart=null` / `uvSingleRow=false`）。
     */
    const nz = meshConfig.noise;
    if (nz && nz.enabled) {
      const oct = Math.floor(
        Number.isFinite(nz.octaves as number) ? (nz.octaves as number) : 1
      );
      this.nzOct = oct >= 1 ? oct : 1;
      this.nzOctMul = Number.isFinite(nz.octaveMultiplier as number)
        ? (nz.octaveMultiplier as number)
        : 0.5;
      this.nzOctScale = Number.isFinite(nz.octaveScale as number)
        ? (nz.octaveScale as number)
        : 2;
      this.nzScrollOn = !!nz.scrollSpeed;
      this.nzSizeOn = !!nz.sizeAmount;
      this.nzRotOn = !!nz.rotationAmount;
      /**
       * `separateAxes` ⇒ 逐轴强度；缺省 `strengthY/Z` 回退到 `strength`。
       * `damping` 逐轴同样折算（官方 *"When enabled, strength is proportional to
       * frequency"* —— 对每条强度分量都成立），但**乘数只用一条 frequency**。
       */
      this.nzSep = nz.separateAxes === true;
      const qRaw = Number(nz.quality);
      this.nzQuality =
        Number.isFinite(qRaw) && Math.floor(qRaw) === 0
          ? 0
          : Number.isFinite(qRaw) && Math.floor(qRaw) === 1
          ? 1
          : 2;
      this.nzRemapOn = nz.remapEnabled === true;
      if (this.nzRemapOn) {
        const rx = p1Curve(nz.remap);
        this.nzRemapX = rx || NOISE_REMAP_IDENTITY;
        this.nzRemapY = p1Curve(nz.remapY) || NOISE_REMAP_IDENTITY;
        this.nzRemapZ = p1Curve(nz.remapZ) || NOISE_REMAP_IDENTITY;
      }
      const k = nz.damping ? nz.frequency : 1;
      this.nzEffX = nz.strength * k;
      this.nzEffY =
        (this.nzSep
          ? Number.isFinite(nz.strengthY as number)
            ? (nz.strengthY as number)
            : nz.strength
          : nz.strength) * k;
      this.nzEffZ =
        (this.nzSep
          ? Number.isFinite(nz.strengthZ as number)
            ? (nz.strengthZ as number)
            : nz.strength
          : nz.strength) * k;
    }

    const uvc = meshConfig.uv;
    if (uvc) {
      const tm = uvc.timeMode;
      this.uvTimeMode = tm === 1 || tm === 2 ? tm : 0;
      this.uvFps = Number.isFinite(uvc.fps as number)
        ? (uvc.fps as number)
        : 30;
      /**
       * ★ `speedRange` 是**世界单位/秒**（与本引擎 `p.spd` 同口径）⇒ 与三个 by-speed
       *   模块一样乘 `localScale × unitScale`；缺省 `[0, 1]`（Unity 模板值）。
       */
      const sr = uvc.speedRange;
      this.uvSpdR0 = (sr ? sr[0] : 0) * s2w;
      this.uvSpdR1 = (sr ? sr[1] : 1) * s2w;
      this.uvStart = uvc.startFrame ? uvc.startFrame : null;
      this.uvSingleRow = uvc.animationType === 1;
      this.uvRowMode = uvc.rowMode === 1 ? 1 : uvc.rowMode === 2 ? 2 : 0;
      this.uvRowIndex = Number.isFinite(uvc.rowIndex as number)
        ? Math.max(0, Math.floor(uvc.rowIndex as number))
        : 0;
      this.uvRows = Math.max(1, Math.floor(uvc.tilesY) || 1);
      // ★ `uv.flipU / flipV`（Unity 已废弃的同义字段）的解析见 `rd` 段**之后** ——
      //   要先知道 `renderer.flip` 给没给值，才知道该不该回退。
    }

    /* ── 材质槽 Tiling/Offset（`_Texture_ST` / `_mask_ST`，2026-12-20）──────
     * 仅当 config 显式给出非默认分量时改写；缺省保持 1/0 ⇒ 旧工程逐位不变。
     */
    const tvScale = meshConfig.textureUvScale;
    if (Array.isArray(tvScale) && tvScale.length >= 2) {
      if (Number.isFinite(tvScale[0])) this.texScaleX = tvScale[0];
      if (Number.isFinite(tvScale[1])) this.texScaleY = tvScale[1];
    }
    const tvOff = meshConfig.textureUvOffset;
    if (Array.isArray(tvOff) && tvOff.length >= 2) {
      if (Number.isFinite(tvOff[0])) this.texOffX = tvOff[0];
      if (Number.isFinite(tvOff[1])) this.texOffY = tvOff[1];
    }
    const msScale = meshConfig.maskUvScale;
    if (Array.isArray(msScale) && msScale.length >= 2) {
      if (Number.isFinite(msScale[0])) this.maskScaleX = msScale[0];
      if (Number.isFinite(msScale[1])) this.maskScaleY = msScale[1];
    }
    const msOff = meshConfig.maskUvOffset;
    if (Array.isArray(msOff) && msOff.length >= 2) {
      if (Number.isFinite(msOff[0])) this.maskOffX = msOff[0];
      if (Number.isFinite(msOff[1])) this.maskOffY = msOff[1];
    }

    /* ── raodong 噪声扰动层（2026-12-20，Akaset_S4 glow03 / Colcher_S2 huaban）──
     * 声明了 `raodong` 的粒子开启：add 走 raodong_add 分支，normal 走
     * raodong_alphablended 分支；未声明保持原 `UVliudong` 路径。
     */
    const rdc = meshConfig.raodong;
    if (rdc) {
      this.raodongOn = true;
      if (Array.isArray(rdc.uvScale) && rdc.uvScale.length >= 2) {
        if (Number.isFinite(rdc.uvScale[0])) this.rdScaleX = rdc.uvScale[0];
        if (Number.isFinite(rdc.uvScale[1])) this.rdScaleY = rdc.uvScale[1];
      }
      if (Array.isArray(rdc.uvOffset) && rdc.uvOffset.length >= 2) {
        if (Number.isFinite(rdc.uvOffset[0])) this.rdOffX = rdc.uvOffset[0];
        if (Number.isFinite(rdc.uvOffset[1])) this.rdOffY = rdc.uvOffset[1];
      }
      if (Array.isArray(rdc.drift) && rdc.drift.length >= 2) {
        if (Number.isFinite(rdc.drift[0])) this.rdDriftX = rdc.drift[0];
        if (Number.isFinite(rdc.drift[1])) this.rdDriftY = rdc.drift[1];
      }
      this.rdStrength = Number.isFinite(rdc.strength as number)
        ? (rdc.strength as number)
        : 0.2;
      this.rdRotater = Number.isFinite(rdc.rotater as number)
        ? (rdc.rotater as number)
        : 0.5;
      this.rdQuse = Number.isFinite(rdc.quse as number)
        ? (rdc.quse as number)
        : 0;
      this.rdPower = Number.isFinite(rdc.power as number)
        ? (rdc.power as number)
        : 1;
    }

    /* ── P3 渲染侧（`ParticleSystemRenderer`）──────────────────────────────
     * 整段 `if (rd)` 包住 ⇒ 缺省（无 `renderer` 字段）时下面这些量一个都不改，
     * 与 P3 之前逐位一致（Billboard + 绕中心枢轴 + 不自转开关 + 无 mesh）。
     */
    const rd = meshConfig.renderer;
    if (rd) {
      const rm = typeof rd.renderMode === 'number' ? rd.renderMode : 0;
      this.rMode = rm;
      const smRaw = Number(rd.sortMode);
      this.sortMode =
        Number.isFinite(smRaw) &&
        Math.floor(smRaw) === smRaw &&
        smRaw >= 0 &&
        smRaw <= 6
          ? smRaw
          : 0;
      const b = camBasis();
      const ax = renderModeAxes(rm, b);
      this.uAxX = ax[0];
      this.uAxY = ax[1];
      this.uAyX = ax[2];
      this.uAyY = ax[3];
      /** 枢轴 = **直径的倍数**（ScriptReference 逐字："multiplier of the particle sizes,
       *  relative to their diameters"）⇒ 偏移量 = `pivot × 当前帧尺寸`，在 `buildGeometry` 里乘。
       *  2026-10-25 按 S6 实录更正（TODO §1.7 D2）：pivot 不是"纯旋转中心"——
       *  锚点（quad 上距中心 −pivot×尺寸 的点）**钉在粒子位置上**，quad 静态偏移
       *  = `+pivot×尺寸` 并绕锚点刚体旋转。hua01/hua02 的 [0,+0.5,0] ⇒ 花上移半直径。 */
      this.pvX = rd.pivot && isFinite(rd.pivot[0]) ? rd.pivot[0] : 0;
      this.pvY = rd.pivot && isFinite(rd.pivot[1]) ? rd.pivot[1] : 0;
      this.rRoll = rd.allowRoll !== false;
      this.rAlignVel = rd.alignment === 4;
      this.rAlignLocal = rd.alignment === 2;
      this.rVelScale = isFinite(rd.velocityScale as number)
        ? (rd.velocityScale as number)
        : 0;
      this.rLenScale = isFinite(rd.lengthScale as number)
        ? (rd.lengthScale as number)
        : 0;
      this.rMinSize = isFinite(rd.minParticleSize as number)
        ? Math.max(0, rd.minParticleSize as number)
        : 0;
      this.rMaxSize = isFinite(rd.maxParticleSize as number)
        ? Math.max(0, rd.maxParticleSize as number)
        : 0;
      this.rFlipX =
        rd.flip && isFinite(rd.flip[0])
          ? Math.min(1, Math.max(0, rd.flip[0]))
          : 0;
      this.rFlipY =
        rd.flip && isFinite(rd.flip[1])
          ? Math.min(1, Math.max(0, rd.flip[1]))
          : 0;
      /**
       * 排序偏差 → **整个系统**的 z 微调。
       * ★ 必须显式给 `fudgeToZ`：Unity 如何把无量纲 fudge 折进排序距离**未公开**，
       *   而本引擎的透明排序完全由 `mesh.position.z` 决定 ⇒ 换算只能由数据层给出。
       *   缺省 `fudgeToZ = 0` ⇒ `zShift = 0` ⇒ 现有产物的 z 序逐位不变。
       */
      if (
        isFinite(rd.sortingFudge as number) &&
        isFinite(rd.fudgeToZ as number)
      ) {
        this.zShift = -(rd.sortingFudge as number) * (rd.fudgeToZ as number);
      }
      /**
       * Mesh 档顶点集。⚠️ 只在 `renderMode === 4` 且数据自洽（索引非空、且
       * 每个索引都落在顶点范围内）时才启用；否则**静默回退 quad** ——
       * 宁可退化成现状，也不要越界读。
       */
      const msh = rd.mesh;
      if (rm === 4 && msh && msh.positions && msh.uv0 && msh.indices) {
        const nv = Math.floor(msh.positions.length / 2);
        const ok =
          nv > 0 &&
          msh.indices.length >= 3 &&
          msh.uv0.length >= nv * 2 &&
          msh.indices.length <= 65535 &&
          msh.indices.every((i) => i >= 0 && i < nv);
        if (ok) {
          this.rMeshPos = new Float32Array(msh.positions);
          this.rMeshUv = new Float32Array(msh.uv0);
          this.rMeshIdx = new Uint16Array(msh.indices);
          this.rMeshScale = isFinite(msh.scale as number)
            ? (msh.scale as number)
            : 1;
          // UV 包围盒（`flip` 要"在条目自己的范围内镜像"，不能一律按 [0,1] 算）
          let u0m = Infinity;
          let u1m = -Infinity;
          let v0m = Infinity;
          let v1m = -Infinity;
          for (let i = 0; i < nv; i++) {
            const uu = this.rMeshUv[i * 2];
            const vv = this.rMeshUv[i * 2 + 1];
            if (uu < u0m) u0m = uu;
            if (uu > u1m) u1m = uu;
            if (vv < v0m) v0m = vv;
            if (vv > v1m) v1m = vv;
          }
          this.rMeshUMin = u0m;
          this.rMeshUMax = u1m;
          this.rMeshVMin = v0m;
          this.rMeshVMax = v1m;
        }
      }
    }

    /**
     * ★★ P4：`uv.flipU / flipV` 作为 **`renderer.flip` 的回退**。
     *
     * 依据（ScriptReference 逐字）：*"flipU property is deprecated. Use
     * `ParticleSystemRenderer.flip.x` instead."* ⇒ 两者是**同一份数据的两个入口**。
     * 本引擎以 `renderer.flip` 为准（P3 已实现），只有在它**没给**（= 0）而 UV 段给了
     * 非零值时，才把 UV 的值拿来用 —— 这样对"只用旧字段打包的工程"也能保真，
     * 而本工程三个产物两者都是 0 / `[1,0,0]`（renderer 有值、UV 为 0）
     * ⇒ **逐位与 P3 一致**。
     */
    if (uvc) {
      if (this.rFlipX === 0 && isFinite(uvc.flipU as number)) {
        this.rFlipX = Math.min(1, Math.max(0, uvc.flipU as number));
      }
      if (this.rFlipY === 0 && isFinite(uvc.flipV as number)) {
        this.rFlipY = Math.min(1, Math.max(0, uvc.flipV as number));
      }
    }

    /**
     * 离屏剔除包围盒修正（2026-12-22）：空系统可见性还必须包含**实际渲染尺寸**
     * （startSize / sizeModule / Mesh 顶点范围 / Stretched 长度），不能只看发射器
     * 原点与形状范围。Akaset_S4 的 `glow02`（y=853 > 视口上缘）与 16:9 下的
     * `yu02`（x=-1525 略出左缘）粒子本身足以覆盖屏幕，旧判定在首次发射前就把
     * 系统冻结（looping ⇒ cullingMode 2 Pause），于是永远不发射、永久消失。
     */
    const cullS = Number.isFinite(meshConfig.localScale)
      ? meshConfig.localScale
      : 1;
    const cullU = Number.isFinite(meshConfig.unitScale)
      ? meshConfig.unitScale
      : 1;
    const cullSu = Math.abs(cullS * cullU);
    const cullSizeK = Number.isFinite(meshConfig.sizeScale)
      ? (meshConfig.sizeScale as number)
      : 1;
    const maxStartX = curveMaxAbsValue(meshConfig.startSize);
    const maxStartY = meshConfig.size3D
      ? curveMaxAbsValue(meshConfig.startSizeY)
      : maxStartX;
    let sizeMulX = 1;
    let sizeMulY = 1;
    const sm = meshConfig.sizeModule;
    if (sm && sm.enabled) {
      sizeMulX = Math.max(1, curveMaxAbsValue(sm.curve));
      sizeMulY =
        sm.separateAxes === true && sm.y
          ? Math.max(1, curveMaxAbsValue(sm.y))
          : sizeMulX;
    }
    const diaX = Math.abs(maxStartX * cullSu * cullSizeK * sizeMulX);
    const diaY = Math.abs(maxStartY * cullSu * cullSizeK * sizeMulY);
    let partHalfX = diaX * 0.5;
    let partHalfY = diaY * 0.5;
    if (this.rMode === 4 && this.rMeshPos) {
      let mx = 0;
      let my = 0;
      const mp = this.rMeshPos;
      for (let i = 0; i + 1 < mp.length; i += 2) {
        const vx = Math.abs(mp[i]) * this.rMeshScale;
        const vy = Math.abs(mp[i + 1]) * this.rMeshScale;
        if (vx > mx) mx = vx;
        if (vy > my) my = vy;
      }
      partHalfX = Math.max(partHalfX, mx * diaX + Math.abs(this.pvX) * diaX);
      partHalfY = Math.max(partHalfY, my * diaY + Math.abs(this.pvY) * diaY);
    } else {
      let halfX = partHalfX + Math.abs(this.pvX) * diaX;
      let halfY = partHalfY + Math.abs(this.pvY) * diaY;
      if (this.rMode === 1) {
        const len = Math.abs(this.rLenScale) * diaY * 0.5;
        halfX = Math.max(halfX, len + Math.abs(this.pvX) * diaX);
        halfY = Math.max(halfY, len + Math.abs(this.pvY) * diaY);
      }
      partHalfX = halfX;
      partHalfY = halfY;
    }
    this.shapeExtX += partHalfX;
    this.shapeExtY += partHalfY;

    const max = Math.max(1, Math.floor(meshConfig.maxNumParticles || 1));

    /**
     * 丝带参数（`trail01` 这类 Trail/Ribbon 粒子）。
     *
     * ★ `verticesPerParticle`：默认 6（一个 quad = 两个三角形 = 6 个**独立**顶点，
     *   本引擎不建索引缓冲）。开了丝带则再预留 `maxPoints × 6`（每段 6 个顶点）。
     *   点数上限见 `ParticleMeshConfig.trail.maxPoints` 的注释（防顶点爆炸）。
     */
    this.trailOn = !!(meshConfig.trail && meshConfig.trail.enabled);
    this.trailLife = this.trailOn
      ? Math.max(0.01, meshConfig.trail!.lifetime)
      : 0;
    this.trailMinDist = this.trailOn
      ? Math.max(1e-4, meshConfig.trail!.minVertexDistance)
      : 0.2;
    this.trailMaxPts = this.trailOn
      ? Math.max(2, Math.floor(meshConfig.trail!.maxPoints ?? 64))
      : 0;
    this.trailTrailA = this.trailOn
      ? meshConfig.trail!.colorOverTrailAlpha ?? []
      : [];
    this.trailLifeA = this.trailOn
      ? meshConfig.trail!.colorOverLifetimeAlpha ?? []
      : [];
    const trCfg = meshConfig.trail;
    /**
     * P1/P2 TrailModule flags/modes：
     *   · 缺省值严格对应 Unity 默认（sizeAffectsWidth=false / inheritParticleColor=true /
     *     dieWithParticles=true / worldSpace=false），旧 config 逐位不变；
     *   · textureMode 原始枚举：0 Stretch / 1 Tile / 2 DistributePerSegment /
     *     3 RepeatPerSegment / 4 Static（2026-12-21 P2 补齐 3/4）。
     */
    this.trailSizeAffectsWidth =
      this.trailOn && trCfg!.sizeAffectsWidth === true;
    this.trailInheritColor =
      !this.trailOn || trCfg!.inheritParticleColor !== false;
    this.trailDieWithParticles =
      !this.trailOn || trCfg!.dieWithParticles !== false;
    this.trailWorldSpace = this.trailOn && trCfg!.worldSpace === true;
    const tmRaw = trCfg ? Number(trCfg.textureMode) : NaN;
    const tm = Number.isFinite(tmRaw) ? Math.floor(tmRaw) : 0;
    this.trailTextureMode = tm >= 0 && tm <= 4 ? tm : 0;
    this.trailStretch = !trCfg || this.trailTextureMode === 0;
    if (this.trailOn) {
      const tAny: any = trCfg;
      this.trailTrailColorKeys = readColorKeys(tAny.colorOverTrailColorKeys);
      this.trailTrailColorKeysMin = readColorKeys(
        tAny.colorOverTrailColorKeysMin
      );
      this.trailTrailAlphaMin = readAlphaKeys(tAny.colorOverTrailAlphaMin);
      this.trailTrailMode = Number.isFinite(Number(tAny.colorOverTrailMode))
        ? Math.floor(Number(tAny.colorOverTrailMode))
        : 1;
      this.trailTrailMix = tAny.colorOverTrailMix === true;
      this.trailLifeColorKeys = readColorKeys(tAny.colorOverLifetimeColorKeys);
      this.trailLifeColorKeysMin = readColorKeys(
        tAny.colorOverLifetimeColorKeysMin
      );
      this.trailLifeAlphaMin = readAlphaKeys(tAny.colorOverLifetimeAlphaMin);
      this.trailLifeMode = Number.isFinite(Number(tAny.colorOverLifetimeMode))
        ? Math.floor(Number(tAny.colorOverLifetimeMode))
        : 1;
      this.trailLifeMix = tAny.colorOverLifetimeMix === true;
      if (typeof tAny.textureFileName === 'string' && tAny.textureFileName) {
        this.trailSep = true;
        this.trailBlendAdd = tAny.blend === 'add';
        const ta = Number(tAny.alphe);
        if (Number.isFinite(ta) && ta >= 0) this.trailAlphe = ta;
        if (Array.isArray(tAny.tint) && tAny.tint.length >= 4) {
          for (let i = 0; i < 4; i++) {
            const tv = Number(tAny.tint[i]);
            if (Number.isFinite(tv) && tv >= 0) this.trailTint[i] = tv;
          }
        }
        const readPair = (
          key: string,
          defA: number,
          defB: number
        ): [number, number] => {
          const arr = tAny[key];
          const a = Array.isArray(arr) ? Number(arr[0]) : NaN;
          const b = Array.isArray(arr) && arr.length > 1 ? Number(arr[1]) : NaN;
          return [Number.isFinite(a) ? a : defA, Number.isFinite(b) ? b : defB];
        };
        const ts = readPair('textureUvScale', 1, 1);
        const to = readPair('textureUvOffset', 0, 0);
        const ms = readPair('maskUvScale', 1, 1);
        const mo = readPair('maskUvOffset', 0, 0);
        this.trailTexScaleX = ts[0];
        this.trailTexScaleY = ts[1];
        this.trailTexOffX = to[0];
        this.trailTexOffY = to[1];
        this.trailMaskScaleX = ms[0];
        this.trailMaskScaleY = ms[1];
        this.trailMaskOffX = mo[0];
        this.trailMaskOffY = mo[1];
        const dx = Number(tAny.driftX);
        const dy = Number(tAny.driftY);
        if (Number.isFinite(dx)) this.trailDriftX = dx;
        if (Number.isFinite(dy)) this.trailDriftY = dy;
      }
    }
    /**
     * `dieWithParticles=false`：detached 轨迹与活粒子共用同一顶点缓冲 ⇒ 按上限
     * （至少 4、常规为 2×maxNumParticles）额外预留 `maxPoints × 6` 顶点槽。
     * 缺省 true 不增加任何容量（旧行为逐位不变）。
     */
    this.maxDetached =
      this.trailOn && !this.trailDieWithParticles
        ? Math.max(
            4,
            Math.max(1, Math.floor(meshConfig.maxNumParticles || 1)) * 2
          )
        : 0;
    /**
     * ── 每粒子顶点数（P3 起可被 Mesh 档抬高）──
     *
     * 默认 6（一个 quad = 两个三角形 = 6 个**独立**顶点，本引擎不建索引缓冲）；
     * `renderMode = 4 (Mesh)` 且顶点数据自洽时按 mesh 的索引数走 —— 本引擎把 mesh 的
     * 三角形**逐个展开成独立顶点**（与 quad 同一套约定），所以上限取索引个数。
     * ⚠️ 缺省（无 `renderer.mesh`）⇒ 仍是 6，逐位不变。
     */
    const meshVpp = this.rMeshIdx ? this.rMeshIdx.length : 0;
    const vpp =
      Math.max(6, meshVpp) + (this.trailOn ? this.trailMaxPts * 6 : 0);
    /** 总顶点容量 = 活粒子 `max × vpp` + detached 轨迹预留（默认 0） */
    const vertCap =
      max * vpp +
      (this.maxDetached > 0 ? this.maxDetached * this.trailMaxPts * 6 : 0);
    const primVpp = Math.max(6, meshVpp);
    if (this.trailSep) {
      this.trailRegionBase = max * primVpp;
    }
    /**
     * 一个 mesh 承载本系统的全部粒子（动态四边形）。这样 z 排序只需给这一个
     * mesh 一个 `position.z`，与分层背景 / 角色共用同一套
     * "transparent 物体按 远→近 排序"的机制 —— 不需要另开渲染通道。
     *
     * ★ `uv`（`_Texture`）与 `aMaskUv`（`_mask`）是**两套 UV**：真 shader 里
     *   `_Texture` 走 `texUV`（含 CustomData / `_UV_t` 的平移）、`_mask` 走 `maskUV`
     *   （`in_TEXCOORD0`，不动）。合成"预乘成品图"的做法会丢掉这个区别。
     */
    this.posAttr = new THREE.BufferAttribute(new Float32Array(vertCap * 3), 3);
    this.uvTexAttr = new THREE.BufferAttribute(
      new Float32Array(vertCap * 2),
      2
    );
    this.uvMaskAttr = new THREE.BufferAttribute(
      new Float32Array(vertCap * 2),
      2
    );
    this.alphaAttr = new THREE.BufferAttribute(new Float32Array(vertCap), 1);
    /**
     * 逐粒子的 `startColor`（RGBA，4 float/顶点）。
     *
     * ★ 为什么不能继续用 uniform（2026-10-13）：Unity 的 `startColor` 是 `MinMaxGradient`，
     *   Gradient / RandomColor / TwoGradients 档下**每颗粒子各抽各的**（`yuan_glow`
     *   逐粒子 alpha ∈[0.275,0.588]）。uniform 只能表达"全场同一个值"，那正是
     *   "所有光圈一样亮"的来源。旧 config 没有梯度时，每个顶点写的就是常量
     *   `startColor` ⇒ 与旧的 uniform 路径逐位等价。
     */
    this.startColAttr = new THREE.BufferAttribute(
      new Float32Array(vertCap * 4),
      4
    );
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', this.posAttr);
    this.geometry.setAttribute('uv', this.uvTexAttr);
    this.geometry.setAttribute('aMaskUv', this.uvMaskAttr);
    this.geometry.setAttribute('aAlpha', this.alphaAttr);
    this.geometry.setAttribute('aStartCol', this.startColAttr);
    if (this.raodongOn) {
      this.rdAttr = new THREE.BufferAttribute(new Float32Array(vertCap * 4), 4);
      this.geometry.setAttribute('aRd', this.rdAttr);
    }
    this.geometry.setDrawRange(0, 0);

    for (const t of [texture, maskTexture, raodongTexture]) {
      if (!t) {
        continue;
      }
      t.premultiplyAlpha = false;
      t.generateMipmaps = false;
      t.minFilter = THREE.LinearFilter;
      t.magFilter = THREE.LinearFilter;
      // wrap 见 config.type.ts 的 `uv.wrap` 说明（工程侧适配决定，UnityPy 未暴露该字段）
      // P1 Trail Tile / DistributePerSegment 的 u 可超出 [0,1]（弧长×材质 Tiling），
      // 必须让 S 轴循环采样，否则 clamp 后整条丝带只显示最后一列像素；旧 mode 0 不受影响。
      const trailRepeatU =
        this.trailOn &&
        this.trailTextureMode >= 1 &&
        this.trailTextureMode <= 4;
      t.wrapS =
        trailRepeatU || (meshConfig.uv && meshConfig.uv.wrap === 'repeat')
          ? THREE.RepeatWrapping
          : THREE.ClampToEdgeWrapping;
      t.wrapT =
        meshConfig.uv && meshConfig.uv.wrap === 'repeat'
          ? THREE.RepeatWrapping
          : THREE.ClampToEdgeWrapping;
    }
    if (this.trailSep) {
      for (const t of [trailTexture, trailMaskTexture]) {
        if (!t) continue;
        t.premultiplyAlpha = false;
        t.generateMipmaps = false;
        t.minFilter = THREE.LinearFilter;
        t.magFilter = THREE.LinearFilter;
        t.wrapS = THREE.RepeatWrapping;
        t.wrapT = THREE.RepeatWrapping;
      }
    }

    /**
     * 画幅裁剪（`ParticleMeshConfig.clipToDesignFrame`）：把本系统渲染限制到原游戏
     * 设计画幅在本 z 平面的世界矩形（见 `initScene.designFrame`）。几何顶点是相对
     * `mesh.position` 的本地坐标 ⇒ 把世界矩形平移到 mesh 本地坐标后交给片元 discard。
     *
     * ★ 消费的是 `designFrame.rectAtZ(z)` = **原始设计画幅**（固定设计态 fov/camY，
     *   不随自由取景平移缩放变化）；不是 `designFrame.visibleRectAtZ` 的当前可见范围。
     *   语义是"还原原游戏可见范围"，自由取景只改变展示哪块画布，不应改写它。
     */
    let clipOn = 0;
    const clipRect = new THREE.Vector4(0, 0, 0, 0);
    if (meshConfig.clipToDesignFrame) {
      const df = Scene.designFrame.rectAtZ(meshConfig.position?.z ?? 0);
      const mx = meshConfig.position?.x ?? 0;
      const my = meshConfig.position?.y ?? 0;
      if (df) {
        const x0 = df.left - mx;
        const x1 = df.right - mx;
        const y0 = df.bottom - my;
        const y1 = df.top - my;
        if (isFinite(x0) && isFinite(x1) && isFinite(y0) && isFinite(y1)) {
          clipOn = 1;
          clipRect.set(x0, x1, y0, y1);
        } else {
          console.warn(
            '[particle] clipToDesignFrame 矩形非有限，已忽略:',
            meshConfig.name
          );
        }
      } else {
        console.warn(
          '[particle] clipToDesignFrame 需要 initScene 先完成设计画幅初始化；已忽略:',
          meshConfig.name
        );
      }
    }

    /**
     * 设计画幅下边界之外的柔和淡出（`ParticleMeshConfig.fadeBelowDesignFrame`）：
     * 与 `clipToDesignFrame` 共用 `designFrame.rectAtZ(z)`（**原始设计画幅**下边界，
     * 不是自由取景的当前可见范围），但只在下边界下方做 alpha
     * 线性淡出（上/左/右/画幅内原样），用于隐藏贴图在设计画幅外自带的硬切边。
     * 范围以 mesh 本地 y 表示：`(x = 开始淡出的 y, y = 淡出到 0 的 y)`。
     */
    let fadeBelowOn = 0;
    const fadeBelowRange = new THREE.Vector2(0, 0);
    const fadeWidth = Number(meshConfig.fadeBelowDesignFrame);
    if (Number.isFinite(fadeWidth) && fadeWidth > 0) {
      const df = Scene.designFrame.rectAtZ(meshConfig.position?.z ?? 0);
      const my = meshConfig.position?.y ?? 0;
      if (df) {
        const y0 = df.bottom - my;
        const y1 = y0 - fadeWidth;
        if (isFinite(y0) && isFinite(y1)) {
          fadeBelowOn = 1;
          fadeBelowRange.set(y0, y1);
        } else {
          console.warn(
            '[particle] fadeBelowDesignFrame 范围非有限，已忽略:',
            meshConfig.name
          );
        }
      } else {
        console.warn(
          '[particle] fadeBelowDesignFrame 需要 initScene 先完成设计画幅初始化；已忽略:',
          meshConfig.name
        );
      }
    }

    /**
     * 材质着色 uniform（`ParticleMeshConfig.tint`）。四元组逐项校验：非有限 / 负值
     * 一律回落到 1 —— 配置写坏时宁可"不着色"，也不能把 NaN 带进片元（整片黑）。
     * 未配置 ⇒ `(1,1,1,1)`，着色器里乘的是精确的 1.0 ⇒ 旧工程逐位不变。
     */
    const tintUniform = new THREE.Vector4(1, 1, 1, 1);
    if (meshConfig.tint && meshConfig.tint.length === 4) {
      for (let i = 0; i < 4; i++) {
        const tv = Number(meshConfig.tint[i]);
        if (Number.isFinite(tv) && tv >= 0) {
          tintUniform.setComponent(i, tv);
        }
      }
    }

    const uTimeUniform = this.raodongOn ? { value: 0 } : null;
    this.uTimeUniform = uTimeUniform;
    const uniforms: Record<string, { value: any }> = {
      uMap: { value: texture },
      uMask: { value: maskTexture || WHITE_1X1 },
      /** 是否有 `_mask` 槽（仅用于片元里选"取 rgb 塑形"还是"跳过"） */
      uHasMask: { value: maskTexture ? 1 : 0 },
      /** = 材质 `_Alphe` */
      uAlphe: {
        value: Number.isFinite(meshConfig.alphe) ? meshConfig.alphe : 1,
      },
      /**
       * 材质着色（见 `ParticleMeshConfig.tint`）：逐通道乘 rgb 与 alpha。
       * 缺省 `(1,1,1,1)` ⇒ 乘的是精确的 1.0，片元结果与没有这个 uniform 时逐位相同。
       */
      uTint: { value: tintUniform },
      /** 1 = 走 `UVliudong`（加色、alpha 恒 1）；0 = 走 `UVliudong_Blended`（真实 alpha） */
      uAdditive: { value: add ? 1 : 0 },
      /** 画幅裁剪：0 = 关闭（缺省）；1 = 按 uClipRect（mesh 本地 xy 矩形）discard */
      uClipOn: { value: clipOn },
      /** (xmin, xmax, ymin, ymax) mesh 本地坐标 */
      uClipRect: { value: clipRect },
      /** 下边界淡出：0 = 关闭（缺省）；1 = 按 uFadeBelowRange */
      uFadeBelowOn: { value: fadeBelowOn },
      /** (开始淡出的 mesh 本地 y, 淡出到 0 的 mesh 本地 y) */
      uFadeBelowRange: { value: fadeBelowRange },
    };
    if (this.raodongOn) {
      /**
       * `FX_qqc/raodong_add` / `Sprites/raodong_add` 片元需要的 uniform。
       * 公式逐字对应反编译 GLSL：
       *   noise = texture2D(_Raodong_tex, rdUV).xy
       *   d     = mix(noise, in_TEXCOORD0, in_TEXCOORD1.x) * _Dffuse_ST.xy
       *           * _G_Raodong_qiangdu + vs_TEXCOORD4
       *   gray  = dot(tex.rgb * tex.a * _color.rgb * _color.a, (0.3,0.59,0.11))
       *   out   = gray * mask.z * vs_COLOR0.rgb * vs_COLOR0.a, alpha = 1
       * 注：`_qiangdu` 已由管线折进 `tint.rgb`（`SHADER_COLOR_SEMANTICS` 的 intensity），
       * 故这里不再单乘 `maskStrength`，避免平方。
       *
       * `in_TEXCOORD1.x`：渲染器顶点流 `[0,1,3,4,5,34]` 中 UV(vec2)+UV2(vec2) 打包进
       * TEXCOORD0（.xy/.zw），紧随其后的 Custom1XYZW(vec4, 流 34) 才是 TEXCOORD1 ⇒
       * `in_TEXCOORD1.x = Custom1.x = vector0_0`。glow03 的 CustomDataModule 关闭且
       * scalar=0 ⇒ 权重为 0；实现里按 `customData.enabled ? curve : 0` 逐粒子求值。
       */
      uniforms.uRdMap = { value: raodongTexture || texture };
      uniforms.uTime = uTimeUniform as { value: number };
      uniforms.uRdRotater = { value: this.rdRotater };
      uniforms.uRdDrift = {
        value: new THREE.Vector2(this.rdDriftX, this.rdDriftY),
      };
      uniforms.uRdUvScale = {
        value: new THREE.Vector2(this.rdScaleX, this.rdScaleY),
      };
      uniforms.uRdUvOffset = {
        value: new THREE.Vector2(this.rdOffX, this.rdOffY),
      };
      uniforms.uRdStrength = { value: this.rdStrength };
      uniforms.uRdQuse = { value: this.rdQuse };
      uniforms.uRdPower = { value: this.rdPower };
      uniforms.uTexScaleST = {
        value: new THREE.Vector2(this.texScaleX, this.texScaleY),
      };
    }

    const vertexShader = [
      'attribute float aAlpha;',
      'attribute vec2 aMaskUv;',
      /** ★ 逐粒子 startColor（vs_COLOR0）—— 不再是 uniform，见 startColAttr 的说明 */
      'attribute vec4 aStartCol;',
      ...(this.raodongOn
        ? [
            'attribute vec4 aRd;',
            'uniform float uTime;',
            'uniform float uRdRotater;',
            'uniform vec2 uRdDrift;',
            'uniform vec2 uRdUvScale;',
            'uniform vec2 uRdUvOffset;',
            'varying vec2 vBaseUv;',
            'varying vec2 vRdUv;',
            'varying float vRdWeight;',
          ]
        : []),
      'varying vec2 vTexUv;',
      'varying vec2 vMaskUv;',
      'varying float vAlpha;',
      'varying vec4 vStartCol;',
      'varying vec2 vClipLocal;',
      'void main() {',
      '  vTexUv = uv;',
      '  vMaskUv = aMaskUv;',
      '  vAlpha = aAlpha;',
      '  vStartCol = aStartCol;',
      ...(this.raodongOn
        ? [
            '  vBaseUv = aRd.xy;',
            '  vRdWeight = aRd.z;',
            '  vec2 rdBase = aRd.xy - vec2(0.5);',
            '  float rdAng = uTime * uRdRotater;',
            '  float rdCos = cos(rdAng);',
            '  float rdSin = sin(rdAng);',
            '  vec2 rdRot = vec2(rdCos * rdBase.x + rdSin * rdBase.y, -rdSin * rdBase.x + rdCos * rdBase.y) + vec2(0.5);',
            '  vRdUv = (rdRot + uRdDrift * uTime + aRd.xy) * uRdUvScale + uRdUvOffset;',
          ]
        : []),
      '  vClipLocal = position.xy;',
      '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
      '}',
    ].join('\n');

    /**
     * 片元 = 两支 shader 的合并实现（用 `uAdditive` 这个 uniform 常量分支区分，
     * 分支是 uniform 的，GPU 侧无发散代价）；raodong_add 存在时单独编译一条路径
     * （对应游戏 `FX_qqc/raodong_add` 编译后 GLSL，见上方 uniforms 注释）。
     * 常量（`_Color = (1,1,1,1)`、`_mask02` 空槽 ⇒ 1.0）已按规格直接折掉。
     * 注意两支取 `_mask` 的**通道不同**：`UVliudong` 取 **rgb**（灰度塑形），
     * `UVliudong_Blended` 取 **x**（= r 通道）；`raodong_add` 取 **z**（蓝通道）。
     */
    const fragmentShader = [
      'uniform sampler2D uMap;',
      'uniform sampler2D uMask;',
      'uniform float uHasMask;',
      'uniform float uAlphe;',
      'uniform vec4 uTint;',
      'uniform float uAdditive;',
      'uniform float uClipOn;',
      'uniform vec4 uClipRect;',
      'uniform float uFadeBelowOn;',
      'uniform vec2 uFadeBelowRange;',
      ...(this.raodongOn
        ? [
            'uniform sampler2D uRdMap;',
            'uniform vec2 uTexScaleST;',
            'uniform float uRdStrength;',
            'uniform float uRdQuse;',
            'uniform float uRdPower;',
            'varying vec2 vBaseUv;',
            'varying vec2 vRdUv;',
            'varying float vRdWeight;',
          ]
        : []),
      'varying vec2 vTexUv;',
      'varying vec2 vMaskUv;',
      'varying float vAlpha;',
      'varying vec4 vStartCol;',
      'varying vec2 vClipLocal;',
      'void main() {',
      '  if (uClipOn > 0.5 && (vClipLocal.x < uClipRect.x || vClipLocal.x > uClipRect.y || vClipLocal.y < uClipRect.z || vClipLocal.y > uClipRect.w)) {',
      '    discard;',
      '  }',
      '  float fade = 1.0;',
      '  if (uFadeBelowOn > 0.5) {',
      '    fade = clamp((vClipLocal.y - uFadeBelowRange.y) / max(uFadeBelowRange.x - uFadeBelowRange.y, 1e-6), 0.0, 1.0);',
      '    if (fade <= 0.0) {',
      '      discard;',
      '    }',
      '  }',
      ...(this.raodongOn
        ? add
          ? [
              // ── raodong_add：噪声扰动 UV + 遮罩 .z + 灰度点积 + 加色（alpha 恒 1）──
              '  vec2 rdNoise = texture2D(uRdMap, vRdUv).xy;',
              '  vec2 rdUv = vRdWeight * (vBaseUv - rdNoise) + rdNoise;',
              '  rdUv = rdUv * uTexScaleST * uRdStrength + vTexUv;',
              '  vec4 rdTex = texture2D(uMap, rdUv);',
              '  vec3 rdColor = rdTex.rgb * rdTex.a * uTint.rgb * uTint.a;',
              '  float rdGray = dot(rdColor, vec3(0.300000012, 0.589999974, 0.109999999));',
              '  float rdMask = uHasMask > 0.5 ? texture2D(uMask, vMaskUv).z : 1.0;',
              '  rdGray *= rdMask;',
              '  gl_FragColor = vec4(rdGray * vStartCol.rgb * vStartCol.a * uAlphe * vAlpha * fade, 1.0);',
            ]
          : [
              // ── raodong_alphablended（Colcher_S2 huaban）：噪声扰动 UV + gamma +
              // 去饱和 `_quse` + 遮罩 .z + 真实 alpha（逐字对应 0050 GLSL）──
              '  vec2 rdNoise = texture2D(uRdMap, vRdUv).xy;',
              '  vec2 rdUv = vRdWeight * (vBaseUv - rdNoise) + rdNoise;',
              '  rdUv = rdUv * uTexScaleST * uRdStrength + vTexUv;',
              '  vec4 rdTex = texture2D(uMap, rdUv);',
              '  vec3 rdColor = rdTex.rgb * uTint.rgb;',
              '  rdColor = pow(max(rdColor, vec3(0.0)), vec3(uRdPower));',
              '  float rdGray = dot(rdColor, vec3(0.300000012, 0.589999974, 0.109999999));',
              '  rdColor = rdColor + uRdQuse * (vec3(rdGray) - rdColor);',
              '  float rdMask = uHasMask > 0.5 ? texture2D(uMask, vMaskUv).z : 1.0;',
              '  vec3 rdOut = rdColor * rdMask * vStartCol.rgb * uAlphe;',
              '  float rdAlpha = rdTex.a * uTint.a * vStartCol.a * rdMask * uAlphe * vAlpha * fade;',
              '  gl_FragColor = vec4(rdOut, rdAlpha);',
            ]
        : [
            '  vec4 tex = texture2D(uMap, vTexUv);',
            '  if (uAdditive > 0.5) {',
            // ── UVliudong：mask 的 rgb 塑形 + 预乘 + 加色 + alpha 恒 1 ──
            '    vec3 maskRgb = uHasMask > 0.5',
            '      ? texture2D(uMask, vMaskUv).rgb : vec3(1.0);',
            '    vec3 c = maskRgb * tex.rgb;',
            // uTint（材质 `_TintColor` 等）先乘进 rgb 与 alpha，再预乘 —— 与 Unity 片元
            // `(2 × vertexColor) × tex × _TintColor` 的乘法顺序无关，但缺省 (1,1,1,1) 时逐位不变。
            '    float a = tex.a * vStartCol.a * uTint.a;',
            // Unity Legacy 粒子 shader 把加色 alpha 截断到 1（`SV_Target0.w = clamp(w, 0, 1)`）：
            // 只有 tint 的 alpha 超过 1（材质 `_TintColor.a > 0.5`）时才可能触发。
            '    if (uTint.a > 1.0) { a = min(a, 1.0); }',
            '    c *= vStartCol.rgb * uTint.rgb;',
            '    c *= a;',
            '    c *= uAlphe;',
            '    gl_FragColor = vec4(c * vAlpha * fade, 1.0);',
            '  } else {',
            // ── UVliudong_Blended：mask 的 x 塑形 + 真实 alpha ──
            '    float m = uHasMask > 0.5 ? texture2D(uMask, vMaskUv).x : 1.0;',
            '    vec3 c = tex.rgb * m * vStartCol.rgb * uTint.rgb * uAlphe;',
            '    float a = m * tex.a * vStartCol.a * uTint.a * uAlphe;',
            '    gl_FragColor = vec4(c, a * vAlpha * fade);',
            '  }',
          ]),
      '}',
    ].join('\n');

    const material = new THREE.ShaderMaterial({
      uniforms,
      vertexShader,
      fragmentShader,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
    });

    if (add) {
      /**
       * ★ 加色组必须用 `CustomBlending` 显式设 `One/One`。
       * `THREE.AdditiveBlending` 是 `(SrcAlpha, One)` —— 与真 shader 的
       * `SrcBlend=One, DstBlend=One`（见 `_证据/着色器_混合状态.txt`）不等价，
       * 会少乘一次 alpha（片元里已经预乘过）。这是"又粗又亮"的机制性来源之一。
       */
      material.blending = THREE.CustomBlending;
      material.blendSrc = THREE.OneFactor;
      material.blendDst = THREE.OneFactor;
      material.blendEquation = THREE.AddEquation;
    }

    /**
     * Trail material slot 2（Unity renderer.m_Materials[1]）：丝带共用同一几何/
     * shader，但有独立 texture/mask/tint/ST/_UV_t 漂移与 blend。用 material group
     * 把主图元（group 0）和丝带（group 1）分给两个 material，避免把蝴蝶贴图套在
     * 拖尾上（Lilyiro_S5 `hudie` 的拖尾是 FX_tuowei02 软光带）。
     */
    let trailMaterial: THREE.ShaderMaterial | null = null;
    if (this.trailSep) {
      const tMap = trailTexture || texture;
      const tMask = trailMaskTexture || null;
      const tTintVec = new THREE.Vector4(
        this.trailTint[0],
        this.trailTint[1],
        this.trailTint[2],
        this.trailTint[3]
      );
      const trailUniforms: Record<string, { value: any }> = Object.assign(
        {},
        uniforms,
        {
          uMap: { value: tMap },
          uMask: { value: tMask || WHITE_1X1 },
          uHasMask: { value: tMask ? 1 : 0 },
          uAlphe: { value: this.trailAlphe },
          uTint: { value: tTintVec },
          uAdditive: { value: this.trailBlendAdd ? 1 : 0 },
        }
      );
      trailMaterial = new THREE.ShaderMaterial({
        uniforms: trailUniforms,
        vertexShader,
        fragmentShader,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: THREE.DoubleSide,
      });
      if (this.trailBlendAdd) {
        trailMaterial.blending = THREE.CustomBlending;
        trailMaterial.blendSrc = THREE.OneFactor;
        trailMaterial.blendDst = THREE.OneFactor;
        trailMaterial.blendEquation = THREE.AddEquation;
      }
    }

    this.mesh = new THREE.Mesh(
      this.geometry,
      trailMaterial ? [material, trailMaterial] : material
    );
    /**
     * ★ `+ this.zShift`：`renderer.sortingFudge × fudgeToZ` 的 z 微调
     *   （官方逐字：*"This setting only affects where an **entire system** appears in the
     *   scene — it does not perform sorting on individual particles within a system."*
     *   ⇒ 正好对应本引擎"一个系统 = 一个 `THREE.Mesh`、排序由它的 z 决定"）。
     *   缺省 `zShift = 0` ⇒ 与 P3 之前逐位一致。
     */
    this.mesh.position.set(
      meshConfig?.position?.x ?? 0,
      meshConfig?.position?.y ?? 0,
      (meshConfig?.position?.z ?? -1000) + this.zShift
    );
    this.lastEmitterX = this.mesh.position.x;
    this.lastEmitterY = this.mesh.position.y;
    this.lastEmitterMat = emitterMat2Of(this.mesh);
    this.mesh.frustumCulled = false;
    Scene.scene?.add(this.mesh);

    /**
     * P3：有 `subEmitters` 的系统必须等 `index.ts` 调 `setSubEmitterBindings` 后再
     * prewarm，否则预热期间 birth/death 触发不到子系统（旧实现直接跳过子发射器）。
     */
    this.prewarmPendingWithSubs = !!(
      meshConfig.prewarm &&
      this.started &&
      Array.isArray(meshConfig.subEmitters) &&
      meshConfig.subEmitters.length > 0
    );
    if (meshConfig.prewarm && this.started && !this.prewarmPendingWithSubs) {
      this.prewarm();
    }
  }

  /* ── P5-b 子发射器运行时（2026-12-21）─────────────────────────────────── */

  /**
   * 绑定本系统的子发射器池（由 `index.ts` 用 `resolveSubEmitterBindings(configs)` 的
   * 结果调用）。只接受 `birth` / `death` 两档：`collision` / `trigger` 已被解析器
   * 作为 error 剔除；`manual` 没有调用入口，**明确忽略**（见 `config.type.ts` 的说明）。
   *
   * 每个有效绑定拥有独立池：槽位按需创建（最多 `instances` 个），复用前通过
   * `restart(false)` 清掉旧粒子/旧 detached 轨迹。
   */
  public setSubEmitterBindings = (
    bindings: ResolvedSubEmitterBinding[],
    factory: SubEmitterInstanceFactory
  ): void => {
    this.clearSubEmitterInstances();
    this.subPools = [];
    this.subBindings = Array.isArray(bindings) ? bindings : [];
    this.subFactory = factory;
    if (!factory || !this.subBindings.length) {
      this.flushPendingPrewarm();
      return;
    }
    for (const b of this.subBindings) {
      if (!b || !b.parent || !b.target || !b.binding) {
        continue;
      }
      if (b.parent !== this.cfg && b.parent.name !== this.cfg.name) {
        continue;
      }
      const rawTrigger =
        b.binding.trigger === undefined ? 'birth' : b.binding.trigger;
      // collision/trigger 解析器已剔除；birth/death 随粒子事件触发，manual 走公开 API。
      if (
        rawTrigger !== 'birth' &&
        rawTrigger !== 'death' &&
        rawTrigger !== 'manual'
      ) {
        continue;
      }
      const rawInst = b.binding.instances;
      const inst =
        typeof rawInst === 'number' && isFinite(rawInst)
          ? Math.floor(rawInst)
          : DEFAULT_SUB_INSTANCES;
      const maxInstances = Math.max(
        1,
        Math.min(MAX_SUB_INSTANCES, inst >= 1 ? inst : DEFAULT_SUB_INSTANCES)
      );
      const rawCap = b.binding.instanceMaxNum;
      const instanceMaxNum =
        typeof rawCap === 'number' && isFinite(rawCap) && rawCap >= 1
          ? Math.max(1, Math.floor(rawCap))
          : undefined;
      const rawProb =
        b.binding.probability === undefined ? 1 : b.binding.probability;
      const probability =
        typeof rawProb === 'number' && isFinite(rawProb)
          ? Math.min(1, Math.max(0, rawProb))
          : 1;
      const inh = b.binding.inherit;
      const inhHas = (k: string): boolean => {
        if (inh === 'all') {
          return true;
        }
        if (Array.isArray(inh)) {
          return inh.indexOf(k as any) >= 0;
        }
        return false;
      };
      const slots: SubEmitterSlot[] = [];
      for (let i = 0; i < maxInstances; i++) {
        slots.push({
          animator: null,
          seq: 0,
          active: false,
          pendingDt: null,
          parent: null,
        });
      }
      this.subPools.push({
        binding: b.binding,
        target: b.target,
        bindingIndex: b.index,
        trigger: rawTrigger,
        probability,
        inheritSize: inhHas('size'),
        inheritColor: inhHas('color'),
        inheritRotation: inhHas('rotation'),
        inheritLifetime: inhHas('lifetime'),
        inheritDuration: inhHas('duration'),
        maxInstances,
        instanceMaxNum,
        slots,
        triggers: 0,
        skippedBudget: 0,
        skippedDepth: 0,
        skippedProbability: 0,
      });
    }
    this.flushPendingPrewarm();
  };

  private flushPendingPrewarm(): void {
    if (!this.prewarmPendingWithSubs) {
      return;
    }
    this.prewarmPendingWithSubs = false;
    this.prewarm();
    this.flushGeometry();
  }

  /**
   * P3：手动触发 `trigger: 'manual'` 子发射器（Unity `ParticleSystem.TriggerSubEmitter`）。
   *
   * @param subEmitterIndex 原 config `subEmitters[]` 下标（省略 = 触发全部 manual 绑定）
   * @param particle 指定父粒子（省略 = 对当前全部父粒子各触发一次）
   * @returns 实际触发的子实例事件数
   *
   * 每次事件仍逐条掷 `probability` 骰子，并受单次调用预算/深度上限保护；子实例
   * 首帧不额外推进（`pendingDt = null`，下一帧起按父系统更新节拍模拟）。
   */
  public triggerManualSubEmitter = (
    subEmitterIndex?: number,
    particle?: any
  ): number => {
    if (!this.subPools.length) {
      return 0;
    }
    let wantIndex: number | null = null;
    if (subEmitterIndex !== undefined && subEmitterIndex !== null) {
      const n = Math.floor(Number(subEmitterIndex));
      if (!Number.isFinite(n)) return 0;
      wantIndex = n;
      const hit = this.subPools.some(
        (pool) => pool.trigger === 'manual' && pool.bindingIndex === wantIndex
      );
      if (!hit) return 0;
    } else {
      const anyManual = this.subPools.some((pool) => pool.trigger === 'manual');
      if (!anyManual) return 0;
    }
    const list = particle ? [particle] : this.particles;
    if (!list.length) {
      return 0;
    }
    const budget: SubEmitterBudget = {
      remaining: SUB_EMITTER_SPAWN_BUDGET,
    };
    let fired = 0;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (!p) continue;
      let before = 0;
      for (let k = 0; k < this.subPools.length; k++) {
        before += this.subPools[k].triggers;
      }
      this.triggerSubEmitters(
        p,
        'manual',
        budget,
        0,
        null,
        wantIndex === null ? undefined : wantIndex
      );
      let after = 0;
      for (let k = 0; k < this.subPools.length; k++) {
        after += this.subPools[k].triggers;
      }
      fired += after - before;
    }
    return fired;
  };

  /** 便捷入口：直接吃整份 configs（内部只调用 `resolveSubEmitterBindings`）。 */
  public configureSubEmitters = (
    configs: Configs,
    factory: SubEmitterInstanceFactory
  ): void => {
    this.setSubEmitterBindings(resolveSubEmitterBindings(configs), factory);
  };

  /** 清理全部子实例（clear/restart/重新绑定时的唯一清盘点，递归清到孙实例）。 */
  private clearSubEmitterInstances(): void {
    this.inherited = null;
    for (const pool of this.subPools) {
      for (const slot of pool.slots) {
        if (slot.animator) {
          slot.animator.clear();
        }
        slot.active = false;
        slot.seq = 0;
        slot.pendingDt = null;
      }
    }
    this.subTriggerSeq = 0;
    this.subEmitterMainT = null;
  }

  /** 父粒子在 `pr` 处的当前渲染尺寸（世界单位，含 Size over Lifetime）。 */
  private parentSizeAt(p: Particle, pr: number): [number, number] {
    const c = this.cfg;
    const useSize = !!(c.sizeModule && c.sizeModule.enabled);
    const sm = useSize
      ? lifeMul(c.sizeModule.curve, pr, mixFor(p.vmix, MIX_SIZE))
      : 1;
    const smY =
      useSize && this.sizeSepY
        ? lifeMul(this.sizeSepY, pr, mixFor(p.vmix, MIX_SIZE_Y))
        : sm;
    return [p.sizeX * sm, p.sizeY * smY];
  }

  /** 把父粒子的继承位快照成一个纯值对象；没有继承位 ⇒ null。 */
  private makeInherited(
    pool: SubEmitterPool,
    p: Particle,
    pr: number
  ): InheritedProps | null {
    if (
      !pool.inheritSize &&
      !pool.inheritColor &&
      !pool.inheritRotation &&
      !pool.inheritLifetime &&
      !pool.inheritDuration
    ) {
      return null;
    }
    const size = pool.inheritSize ? this.parentSizeAt(p, pr) : [1, 1];
    let durationFrac: number | undefined;
    if (pool.inheritDuration) {
      // Unity 2022.3 实测所有子发射器 MainModule 曲线都按父粒子归一化寿命采样；
      // 该位保留在快照里（兼容读取），不再改用父系统的 systemTime/cycle。
      durationFrac = Math.max(0, Math.min(1, pr));
    }
    return {
      sizeX: size[0],
      sizeY: size[1],
      colorR: pool.inheritColor ? p.sc[0] : 1,
      colorG: pool.inheritColor ? p.sc[1] : 1,
      colorB: pool.inheritColor ? p.sc[2] : 1,
      colorA: pool.inheritColor ? p.sc[3] : 1,
      rot: pool.inheritRotation ? p.rot : 0,
      lifeFrac: pool.inheritLifetime ? Math.max(0, Math.min(1, 1 - pr)) : 1,
      durationFrac,
    };
  }

  /**
   * 处理一次父粒子的 birth/death 事件：按配置顺序遍历匹配的绑定，每条绑定
   * **掷一次** `probability`（使用父系统自己的确定性 `rng`），预算/深度守卫通过后
   * 激活池中实例。调用方必须保证每个父粒子的每个事件只调用一次。
   */
  private triggerSubEmitters(
    p: Particle,
    trigger: 'birth' | 'death' | 'manual',
    budget: SubEmitterBudget | undefined,
    depth: number,
    remainingDt: number | null,
    onlyPoolIndex?: number
  ): void {
    if (!budget || !this.subPools.length) {
      return;
    }
    const pr =
      trigger === 'birth'
        ? 0
        : p.life > 0
        ? Math.max(0, Math.min(1, p.age / p.life))
        : trigger === 'death'
        ? 1
        : 0;
    for (const pool of this.subPools) {
      if (pool.trigger !== trigger) {
        continue;
      }
      if (onlyPoolIndex !== undefined && pool.bindingIndex !== onlyPoolIndex) {
        continue;
      }
      if (depth >= SUB_EMITTER_MAX_DEPTH) {
        pool.skippedDepth++;
        continue;
      }
      if (budget.remaining <= 0) {
        pool.skippedBudget++;
        continue;
      }
      // ★ 每次事件都掷一次骰子（即使 probability=1 也保持确定性序列一致）
      const roll = this.rng.next();
      if (!(roll < pool.probability)) {
        pool.skippedProbability++;
        continue;
      }
      budget.remaining--;
      pool.triggers++;
      this.activateSubEmitter(
        pool,
        p,
        this.makeInherited(pool, p, pr),
        remainingDt === null ? null : Math.max(0, remainingDt),
        pr
      );
    }
  }

  /** 父粒子相对父系统 mesh 的屏幕局部位置（含 groupRotation 公转）。 */
  private parentParticleWorldOffset(p: Particle): [number, number] {
    let wx = p.x;
    let wy = p.y;
    const gr = this.cfg.groupRotation;
    if (gr) {
      const rx = p.x - gr.pivotX;
      const ry = p.y - gr.pivotY;
      const ca = Math.cos(this.groupAngle);
      const sa = Math.sin(this.groupAngle);
      wx = gr.pivotX + rx * ca - ry * sa;
      wy = gr.pivotY + rx * sa + ry * ca;
    }
    return [wx, wy];
  }

  /** 取一个池槽（优先空槽/未激活槽，满员时按 LRU 复用最旧槽）并重置目标实例。 */
  private activateSubEmitter(
    pool: SubEmitterPool,
    p: Particle,
    inherited: InheritedProps | null,
    remainingDt: number | null,
    mainT: number
  ): void {
    let slot: SubEmitterSlot | null = null;
    for (const s of pool.slots) {
      if (!s.animator) {
        slot = s;
        break;
      }
    }
    if (!slot) {
      for (const s of pool.slots) {
        if (!s.active) {
          slot = s;
          break;
        }
      }
    }
    if (!slot) {
      slot = pool.slots[0];
      for (const s of pool.slots) {
        if (s.seq < slot.seq) {
          slot = s;
        }
      }
    }
    if (!slot) {
      return;
    }
    if (!slot.animator) {
      const target = pool.target;
      const baseCap =
        typeof target.maxNumParticles === 'number' &&
        isFinite(target.maxNumParticles) &&
        target.maxNumParticles >= 1
          ? Math.floor(target.maxNumParticles)
          : 1;
      const cap =
        pool.instanceMaxNum !== undefined
          ? Math.min(baseCap, pool.instanceMaxNum)
          : baseCap;
      /** 克隆目标配置：限制粒子上限、禁止独立起播/预热，构造位置先对齐父系统 */
      const childCfg: ParticleMeshConfig = Object.assign({}, target, {
        maxNumParticles: cap,
        autoplay: false,
        prewarm: false,
        position: {
          x: this.mesh.position.x,
          y: this.mesh.position.y,
          z: this.mesh.position.z,
        },
      });
      const child = this.subFactory ? this.subFactory(childCfg) : null;
      if (!child) {
        return;
      }
      child.setSubEmitterBindings(this.subBindings, this.subFactory!);
      slot.animator = child;
    }
    const child = slot.animator;
    slot.seq = ++this.subTriggerSeq;
    slot.active = true;
    slot.pendingDt = remainingDt;
    slot.parent = p;
    const pw = this.parentParticleWorldOffset(p);
    child.mesh.position.set(
      this.mesh.position.x + pw[0],
      this.mesh.position.y + pw[1],
      this.mesh.position.z
    );
    // 从头起播（清旧粒子/旧 detached 轨迹 + 复位时钟），随后注入本次继承快照
    child.restart(false);
    child.inherited = inherited;
    child.subEmitterMainT = Math.max(0, Math.min(1, mainT));
  }

  /**
   * 把活动子实例按同样的 `dt` 递归推进。子实例的 `update()` 自己会继续触发孙实例，
   * 所以这里不另开循环/暂停源；预算与深度沿整棵递归树共享。
   */
  private updateActiveSubEmitters(
    dt: number,
    budget: SubEmitterBudget,
    depth: number
  ): void {
    for (const pool of this.subPools) {
      for (const slot of pool.slots) {
        if (!slot.animator || !slot.active) {
          continue;
        }
        const child = slot.animator;
        if (slot.parent) {
          const pw = this.parentParticleWorldOffset(slot.parent);
          const nx = this.mesh.position.x + pw[0];
          const ny = this.mesh.position.y + pw[1];
          const dx = nx - child.mesh.position.x;
          const dy = ny - child.mesh.position.y;
          if (dx !== 0 || dy !== 0) {
            child.mesh.position.x = nx;
            child.mesh.position.y = ny;
            // World 子粒子坐标保持世界定点：发射器移动时反向补偿旧粒子
            // （与 update() 的 emitter motion 跟踪同语义），新粒子沿父路径发射。
            child.applyEmitterMotion(dx, dy);
          }
        }
        const childDt =
          slot.pendingDt === null ? dt : Math.min(dt, slot.pendingDt);
        slot.pendingDt = null;
        child.updateInternal(childDt, budget, depth + 1);
      }
    }
  }

  /** 顶层与递归共用的 update 实现：仅递归路径会携带预算/深度。 */
  private updateInternal(
    dt: number,
    budget: SubEmitterBudget,
    depth: number
  ): void {
    if (depth > SUB_EMITTER_MAX_DEPTH) {
      return;
    }
    this.step(dt, budget, depth);
    this.flushGeometry();
    if (this.subPools.length) {
      this.updateActiveSubEmitters(dt, budget, depth);
    }
  }

  /** 探针/回归用：子发射器池与子实例快照（只读，不改变任何状态）。 */
  public getSubEmitterSnapshot = (): any => ({
    pools: this.subPools.map((pool) => ({
      target: pool.target.name,
      trigger: pool.trigger,
      probability: pool.probability,
      instances: pool.maxInstances,
      instanceMaxNum: pool.instanceMaxNum,
      triggers: pool.triggers,
      skippedBudget: pool.skippedBudget,
      skippedDepth: pool.skippedDepth,
      skippedProbability: pool.skippedProbability,
      slots: pool.slots.map((slot) => ({
        active: slot.active,
        seq: slot.seq,
        snapshot: slot.animator ? slot.animator.getSnapshot() : null,
        inherited: slot.animator ? slot.animator.inherited : null,
      })),
    })),
    inherited: this.inherited ? Object.assign({}, this.inherited) : null,
  });

  /* ── 发射 ────────────────────────────────────────────────────────────── */

  /** 旧数值 `startDelay` 路径（不消耗 rng；非有限按 0，负值钳 0）。 */
  private fallbackStartDelay(): number {
    const c = this.cfg;
    return Number.isFinite(c.startDelay) ? Math.max(0, c.startDelay) : 0;
  }

  /**
   * 取本次系统起播的 startDelay（秒）。
   *   · 有 `startDelayCurve` ⇒ 按 Unity MinMaxCurve 语义抽样（TwoConstants 每次起播
   *     抽一次；Curve 取 t=0 处的值；TwoCurves 在 t=0 两曲线间按一次随机系数插值
   *     —— 后两者为近似，现有素材只用到 mode3）；只在这时才消耗 `rng`；
   *   · 否则用旧数值 `startDelay`（非有限按 0，负值钳 0）。
   */
  private sampleStartDelay(): number {
    if (this.startDelayCurve) {
      const v = spawnValue(this.startDelayCurve, this.rng);
      return Number.isFinite(v) ? Math.max(0, v) : 0;
    }
    return this.fallbackStartDelay();
  }

  /**
   * 生一颗粒子。
   *
   * @param spawnAge 发射时刻到**本帧末尾**的剩余时间（秒，`0 ≤ spawnAge ≤ dt`）。
   *   它同时是该粒子出生帧的初始年龄与模拟步长（见 `Particle.simDt`）：
   *   burst 在帧内 `base + b.time` 时刻发射、rateOverTime 在计数跨整数时刻发射，
   *   两者都发生在帧中途 ⇒ 只应经历剩余的那一小段时间。
   * @param birthTime 出生时刻（系统时钟秒；缺省按 `this.systemTime − spawnAge` 反推）。
   */
  private spawn(
    spawnAge = 0,
    birthTime = this.systemTime - spawnAge,
    subBudget?: SubEmitterBudget,
    subDepth = 0,
    spawnOffX = 0,
    spawnOffY = 0
  ): void {
    this.geometryDirty = true;
    const c = this.cfg;
    const r = this.rng;
    const u = c.unitScale;
    const s = c.localScale;
    /** 尺寸人工系数（默认 1；见 ParticleMeshConfig.sizeScale 的说明）。**只乘尺寸**。
     *  用 Number.isFinite 而非 `??`：`??` 只挡 undefined/null，挡不住 NaN / Infinity
     *  —— 那两者会绕过 buildGeometry() 里 `hw <= 0.01` 的守卫（`NaN <= 0.01` 为 false），
     *  把 NaN 静默写进顶点缓冲，表现为"粒子整体消失却无任何报错"。 */
    const sizeK = Number.isFinite(c.sizeScale) ? (c.sizeScale as number) : 1;
    /**
     * `InheritDuration`：子实例的 MainModule 曲线按父系统归一化 `age/duration`
     * 采样；无该继承位 / 普通粒子维持旧口径（t=0，逐位不变）。
     */
    const mainT = this.subEmitterMainT !== null ? this.subEmitterMainT : 0;

    const baseLife = Math.max(0.05, spawnValue(c.startLifetime, r, mainT));
    /**
     * P5-b Inherit Lifetime：`1 − parent.age/parent.life` 作为寿命倍率 ——
     * 父粒子越接近死亡，子粒子寿命越短（仍受既有 0.05s 下限约束）。
     * 非子实例 ⇒ `inherited === null`，逐位走旧路径。
     */
    const life = this.inherited
      ? Math.max(0.05, baseLife * this.inherited.lifeFrac)
      : baseLife;
    let sizeA = spawnValue(c.startSize, r, mainT);
    let sizeB = c.size3D ? spawnValue(c.startSizeY, r, mainT) : sizeA;
    /** P5-b Inherit Size：乘以父粒子的当前有效尺寸（世界单位；见 parentSizeAt） */
    if (this.inherited) {
      sizeA *= this.inherited.sizeX;
      sizeB *= this.inherited.sizeY;
    }
    /**
     * 出生朝向（度）。
     *
     * ★ 轿厢组 + `cabinMode === 'game'` ⇒ **强制 0°**：
     *   解包给的是 −15°（美术按画面重力画），但游戏实录里轿厢长轴是 −0.03°
     *   （画布对齐，见 09 文档 04 §D1）⇒ 想"与游戏逐像素一致"就得把这一项归零。
     *   `gravity` / 非轿厢组：原样用 config 的 `startRotation`。
     *
     * ★★ 再加 `this.spriteTiltDeg`（**只有轿厢组非 0**）：抵消**素材里自带**的那一份
     *   重力倾角。不补的话 −15° 那份会与图元自带的 −15° 叠成 −30°，
     *   连 `game` 档也会剩 −15°（2026-10-11 用户实测的远古 bug，详见字段注释）。
     *
     * ★★★ **2026-10-13 修正：`startRotation` 要取负号**（蝶语吟花"蝴蝶倒着飞"的根因）。
     *
     *   Unity 的粒子 billboard 自转角在**屏幕上与解包值反号**（左手系 / View 对齐下
     *   正值在屏幕上是**逆时针**）。旧实现直接用 `+startRotation` ⇒ 图元朝着飞行方向的
     *   **反方向**偏 ⇒ 蝴蝶看起来"倒着飞"。
     *
     *   判据（`37/38/40_判定*.py`，逐格+逐变换+逐角度枚举、回转半径归一化、NCC）：
     *     同一张图集 `Fx_xk_hudie_05.png`（4×4），
     *       · 网页渲染（旧实现）  14/14 命中「原样、**−60°**」，NCC 0.94~0.99
     *       · 游戏实录（无人物）  14/14 命中「原样、**+60°**」，NCC 0.94~0.97
     *     即 `startRotation = −59°` 在游戏里应转 **+59°**。修复后网页应读出 +60°。
     *
     *   ⚠️ `spriteTiltDeg` **不参与取负**：它是"抵消素材自带倾角"的人工补偿，
     *   与 Unity 语义无关。这样保持轿厢组 `game` 档（已验证 = 竖直）逐位不变：
     *     `game` ⇒ `−0° + 15° = +15°`，叠上素材自带的 −15° ⇒ **0°（竖直）✓ 与修复前一致**。
     *     （代价：`gravity` 档由 −15° 变 +15°，镜像了；S9 用到该档需重看一次。）
     */
    const startRotRaw =
      this.cabinMode === 'game'
        ? 0
        : spawnValue(
            this.startRot3D && this.startRotZ
              ? this.startRotZ
              : c.startRotation,
            r,
            mainT
          );
    const rotDeg =
      -(startRotRaw / DEG2RAD) +
      this.spriteTiltDeg +
      /* Local 对齐：无 nodeQuat 时节点绕 Z 的旋角并入图元朝向；
         ★ 有 nodeQuat 时由 buildGeometry 用四元数在屏幕上的 2D 基统一投影（含 Y/X 轴翻转
         造成的镜像），这里不能再叠 nodeRotZ —— 否则会双旋，且镜像仍然丢失
         （Akaset_S4 的 yu01/yu02/yu01(1)/glow03 节点是 180° 绕 XY 轴的四元数，2D 上等于
         镜像 + 非整角度旋转）。 */
      (this.rAlignLocal && !this.hasNq ? c.nodeRotZ : 0);
    /**
     * P1：3D 初始旋转（`rotation3D`）。Z 仍走上面的 legacy/`startRotationZ` 屏幕滚转；
     * X/Y 在相机系里构造 quad 的 3D 朝向（`R = Ry(sy)·Rx(sx)`）并投影到屏幕：
     *   本地 X → `(cos sy, 0)`；本地 Y → `(sin sy·sin sx, cos sx)`。
     * 缺省 / false 或 X/Y 都为 0 ⇒ `tiltOn=false`，buildGeometry 走原路径逐位不变。
     */
    let txx = 1;
    let txy = 0;
    let txz = 0;
    let tyx = 0;
    let tyy = 1;
    let tyz = 0;
    let tiltOn = false;
    let spawnRotX = 0;
    let spawnRotY = 0;
    if (this.startRot3D || this.rotSepX || this.rotSepY) {
      const srx = this.startRotX ? spawnValue(this.startRotX, r, mainT) : 0;
      const sry = this.startRotY ? spawnValue(this.startRotY, r, mainT) : 0;
      spawnRotX = srx;
      spawnRotY = sry;
      const cx = Math.cos(srx);
      const sx = Math.sin(srx);
      const cy = Math.cos(sry);
      const sy = Math.sin(sry);
      txx = cy;
      txy = 0;
      txz = -sy;
      tyx = sy * sx;
      tyy = cx;
      tyz = cy * sx;
      tiltOn =
        Math.abs(txx - 1) > 1e-12 ||
        Math.abs(txy) > 1e-12 ||
        Math.abs(txz) > 1e-12 ||
        Math.abs(tyx) > 1e-12 ||
        Math.abs(tyy - 1) > 1e-12 ||
        Math.abs(tyz) > 1e-12 ||
        !!(this.rotSepX || this.rotSepY);
    }

    const p: Particle = {
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      age: spawnAge,
      life,
      birthTime,
      simDt: spawnAge,
      // 最终显示尺寸 = 初始大小 × localScale × 世界换算 × 人工尺寸系数
      sizeX: sizeA * s * u * sizeK,
      sizeY: sizeB * s * u * sizeK,
      sizeLocalX: sizeA * sizeK,
      /** P5-b Inherit Rotation：父粒子的屏幕旋角直接加到子粒子的出生朝向上 */
      rot: rotDeg * DEG2RAD + (this.inherited ? this.inherited.rot : 0),
      txx,
      txy,
      txz,
      tyx,
      tyy,
      tyz,
      tiltOn,
      ringPaused: false,
      clampLimit: c.clamp.enabled
        ? spawnValue(c.clamp.magnitude, r) * s * u
        : 0,
      /**
       * UV 序列帧的帧偏移：出生时取一次。
       * 若 `frameOverTime` 是随机两常量（qiqiu）⇒ 这颗粒子**终生**停在这一帧（黄或粉）；
       * 若是曲线（niao）⇒ 这里取到的只是 `a`，实际帧由 `buildGeometry` 用曲线算。
       */
      uvFrameOver: c.uv.frameOverTime ? spawnValue(c.uv.frameOverTime, r) : 0,
      /** 由 buildGeometry 每帧写回（见 Particle.uvFrame） */
      uvFrame: -1,
      /**
       * ★ P4：Single Row 档播哪一行。
       * `rowMode = 1`(Random) ⇒ 出生时抽（官方 *"Randomly select a row for each
       * particle when producing the animation"*）。
       *
       * ⚠️ **只有真正会出现随机行时才消耗 rng**（`animationType = 1` **且**
       *   `rowMode = 1`）：否则会整体挪动既有系统的抽签序列 ⇒ 现有产物分布全变。
       *   （同 P1 里 `Circle` 首次消费 `startSpeed` 那次的教训 —— 当时如实记录为
       *   "位置重新随机、分布不变"。）实测本工程三个产物全部是 WholeSheet ⇒ 不抽。
       */
      uvRow:
        this.uvSingleRow && this.uvRowMode === 1
          ? Math.min(this.uvRows - 1, Math.floor(r.next() * this.uvRows))
          : this.uvRowMode === 2
          ? 0
          : Math.min(Math.max(0, this.uvRowIndex), this.uvRows - 1),
      /** P4：噪声标量 / 噪声 z 分量（由 step() 每帧写回；见 Particle.nzS / nzRot） */
      nzS: 0,
      nzRot: 0,
      /* 丝带轨迹：下面按出生速度补齐（见 spawn 末尾） */
      trail: [],
      trailHead: 0,
      trailCount: 0,
      trailDist: 0,
      trailStepX: 0,
      trailStepY: 0,
      tstep: 0,
      trailLifeEff: 0,
      thw: 0,
      lx: 0,
      ly: 0,
      trR: 1,
      trG: 1,
      trB: 1,
      trA: 1,
      trBaseA: 1,
      trHw: 0,
      trRdw: 0,
      /** 逐粒子随机系数（见 Particle.vmix）：双曲线插值 或 随机两常量抽签 */
      vmix: r.next(),
      /** 起始色：紧跟其后用 `vmix` 抽（见 pickStartColor），避免多消耗随机数 */
      sc: [1, 1, 1, 1],
      /** 重力累计速度（见 Particle.gvy）；只有 gravityModifier ≠ 0 的系统会变非 0 */
      gvy: 0,
      /** 本地→世界 Z 旋角；只有盒形分支会覆写成非 0（见 Particle.localRot） */
      localRot: 0,
      /** P2：z 坐标 / z 速度（只有开了 vol.z / force.z / orbitalX,Y 的系统才会非 0） */
      z: 0,
      vz: 0,
      /** 渲染用速度（spawn 末尾写入；step 每帧按实际位移更新） */
      rvx: 0,
      rvy: 0,
      rvz: 0,
      eulerX: spawnRotX,
      eulerY: spawnRotY,
      eulerZ: startRotRaw,
      /** 由 step() 每帧写回（见 Particle.spd）；这里给出生瞬间的初值 */
      spd: 0,
    };
    // ★ 复用 `vmix` 抽起始色（不额外 rng ⇒ 既有抽签序列零回归；见 pickStartColor）
    p.sc = pickStartColor(c, mixFor(p.vmix, MIX_START_COLOR));
    /** P5-b Inherit Color：子粒子 startColor 逐通道乘以父粒子的 startColor */
    if (this.inherited) {
      p.sc[0] *= this.inherited.colorR;
      p.sc[1] *= this.inherited.colorG;
      p.sc[2] *= this.inherited.colorB;
      p.sc[3] *= this.inherited.colorA;
    }

    // ── 初始位置/速度：ShapeModule ──
    const sh = c.shape;
    const dirAngle = Math.atan2(c.emitDir[1], c.emitDir[0]);
    // 旧标量 speedModifier 保持"初始速度乘子"；若提供完整曲线，则由 step 每帧
    // 按 speedModifierCurve 乘到当前速度/轨道/径向位移上（避免重复乘一次）。
    const spdMul =
      c.velocity && c.velocity.enabled && !this.velSpeedCurve
        ? c.velocity.speedModifier
        : 1;
    /**
     * 形状类型（已把 obsolete 的 shell/edge 变体折叠到基类型，见 `normShapeType`）。
     * 缺省 −1 ⇒ 走"无形状"分支（与 `!sh` 同一条路）。
     */
    const st = sh && sh.enabled ? normShapeType(sh.type) : -1;
    /**
     * ── `m_Scale` / `m_Position` / `m_Rotation` 的通用折算（2026-10-16，P1「position/rotation 偏移」）──
     *
     * `m_Scale` 的 x/y 分量（config 的 `boxX/boxY`）：**各轴缩放**，官方 tooltip
     * "Scale the emission shape" ⇒ 取样点被它逐轴放大（`docs/design/RESEARCH…` §4.2）。
     * ⚠️ 缺省 / 非有限 ⇒ 1；**显式 0 保留压扁语义**（Unity 实测：S9 `niao` 的
     * `m_Scale=(1,0,1)` 会把本地 Y 压成 0；旧实现 `>0 ? : 1` 把 0 当 1）。
     * ⚠️ Box(`type = 5`) 是**例外**：它的 `boxX/boxY` 是盒体**全长**，在它自己的分支里消费
     * （缺省按 Unity 默认 1）。
     *
     * `m_Position`（`offsetX/offsetY`）：形状相对发射器的平移，**最后**叠加（TRS 顺序）。
     * `m_Rotation.z`（`rotZ`）：形状自身的额外旋角，与节点在屏幕内的旋角 `nodeRotZ` **同轴相加**
     *   （两者都是绕本地 Z）。合角 `rot` 同时决定：① 采样点绕原点的旋转；② 径向/朝向类
     *   方向的基准；③ 存进 `p.localRot` 供 `VelocityModule` 的 x/y 折算（与 Box 同口径）。
     */
    /** 形状自身绕本地 Z 的旋角（弧度；不含节点转角） */
    const shapeRotZ = ((sh && sh.rotZ) || 0) * DEG2RAD;
    /** 旧 2D 口径的合角 = shape.rotZ + nodeRotZ（仅 `nodeQuat` 缺省时使用） */
    const rot = shapeRotZ + c.nodeRotZ * DEG2RAD;
    /**
     * `m_Scale` 缺省 / 非有限 ⇒ 1；**显式 0 保留压扁语义**（Unity 实测：
     * S9 `niao` 的 `m_Scale=(1,0,1)` 会把本地 Y 压成 0 —— 旧实现把 0 当成 1）。
     */
    const scX = shapeScale(sh && sh.boxX);
    const scY = shapeScale(sh && sh.boxY);
    const scZ = shapeScale(sh && sh.boxZ);
    /**
     * P3 `ShapeModule.randomPositionAmount`（Unity 2022.3 实测）：每轴均匀叠加
     * `uniform(-1,1) · amount · m_Scale_axis`（在 m_Rotation / m_Position 之前）。
     * 缺省 0 ⇒ 不调用 rng（旧路径抽签序列不变）。
     */
    const rpaRaw = sh && sh.enabled ? Number(sh.randomPositionAmount) : 0;
    const rpa = Number.isFinite(rpaRaw) && rpaRaw > 0 ? rpaRaw : 0;
    const rpaOff = (scale: number): number =>
      rpa > 0 ? (r.next() * 2 - 1) * rpa * scale : 0;
    const offLX = (sh && sh.offsetX) || 0;
    const offLY = (sh && sh.offsetY) || 0;
    const offX = offLX * s * u;
    const offY = offLY * s * u;
    /**
     * `nodeQuat` 路径：先做形状自身的缩放 / 绕 Z 旋转 / 平移（全部在 prefab 本地单位里），
     * 再用节点世界四元数投影到屏幕 xy，最后乘 `localScale×unitScale` 折到引擎世界单位。
     * 返回 **prefab 单位**（调用方乘 `s*u`）。
     */
    const useNq = this.hasNq;
    const placeNq = (lx: number, ly: number, lz: number) => {
      const rr = rotVec(lx, ly, shapeRotZ);
      const px = rr.x + offLX;
      const py = rr.y + offLY;
      return {
        x: this.nbxX * px + this.nbyX * py + this.nbzX * lz,
        y: this.nbxY * px + this.nbyY * py + this.nbzY * lz,
        z: this.nbxZ * px + this.nbyZ * py + this.nbzZ * lz,
      };
    };
    /** `nodeQuat` 路径的本地方向向量 → 世界（屏幕 x/y + 深度 z）单位向量 */
    const dirNq = (dx: number, dy: number, dz: number) => {
      const rr = rotVec(dx, dy, shapeRotZ);
      const w = quatRotate3(
        this.nqx,
        this.nqy,
        this.nqz,
        this.nqw,
        rr.x,
        rr.y,
        dz
      );
      return { x: w[0], y: w[1], z: w[2] };
    };
    if (st === 10 || st === 0 || st === 2) {
      /**
       * ── 圆盘族：`Circle(10)` / `Sphere(0)` / `Hemisphere(2)`（+ 已折叠的 shell 变体）──
       *
       * ★★ 为什么三者在 2D 里共用一支（2026-10-16，P1「补形状族」）：
       *
       *   ① **属性集本来就相同** —— Unity 手册原文 *"Sphere, Hemisphere, and Circle have the
       *      same properties."*（Radius / Radius Thickness / Arc…）。`ShapeModuleUI.cs` 里
       *      这两支 case 的字段列表也逐字一致。
       *   ② **正交投影下位置分布完全相同** —— 半球 `{ρ ≤ R, z ≥ 0}` 投影到 XY 面仍是
       *      半径 R 的**整圆盘**（`(x,y)` 的投影区域与整球一致）；均匀球面/半球面/圆盘的
       *      投影密度也都取 `radiusThickness` 的支撑区间 `[R(1−t), R]`。⇒ 位置口径**无差别**，
       *      差别只在"方向"（下条），而 2D 下 z 分量被丢弃 ⇒ 连方向也一致。
       *      （本引擎的 ρ 口径见 `src/config.type.ts` 的 `radiusThickness` 注释：`ρ = R(1 − t + t·√u)`。）
       *   ③ 因此当年"Sphere / Hemisphere 落到锥形兜底分支"是**纯粹的错路**：位置碰巧同式，
       *      但会额外吃到锥形的方向发散（`angle` 对球/半球根本不在 UI 里，
       *      是序列化残留）与锥形的轴向位移。全包普查：`Sphere` 启用 1163 支、`Hemisphere` 535 支
       *      （第 3 / 第 5 大形状族），误伤的规模不小。
       *
       * ★ 方向 = **径向**（本地方位角 φ 所在方向）：
       *   Unity 手册逐字 *"a Sphere emits particles **outward in all directions**"*、
       *   *"Hemisphere — Uniform emission in all directions on one side of a plane"*、
       *   *"Circle — The particles move **only in the plane of the circle**"*；
       *   三方实现一致：Cocos `sphereEmit/hemisphereEmit/circleEmit` 都写
       *   `Vec3.normalize(dir, pos)`、feng3d `ParticleSystemShapeCircle` 写
       *   `dir = (cos a, sin a, 0)`（**单位**方向，不带半径 ⇒ `startSpeed` 量级不变）。
       *   ⚠️ 与锥形分支的 `tan(dev)=tan(angle)·(ρ/ρ_max)` 方向口径**不冲突**：
       *     那条只针对 Cone/ConeVolume；本支是
       *     新增形状的**首次**实现，且三个产物里圆盘族的 `startSpeed` **全为 0**
       *     （`chexiang` / `yuan_glow` / `fx_chat_*` 逐条核过）⇒ 对已发布产物零影响。
       *
       * ★ 位置取值仍**由 `arcMode` 分流**（不是一律均布）：
       *   Unity `ParticleSystemShapeMultiModeValue`：0 = Random / 1 = Loop /
       *   2 = Ping-Pong / **3 = BurstSpread**。
       *   · `arcMode = 3`（BurstSpread）⇒ 粒子沿弧**均布**，相位取**本批次发射序号**
       *     （chexiang 0.04° / chexiang(1) 16.04° → 两组轿厢正好错开 16.00°）。官方原文
       *     *"Burst Spread mode distributes particle generation evenly around the shape…
       *      best used with burst emissions."*
       *     ⚠️ 本支**沿用**既有实现"均布时不看 `radiusThickness`、直接落在圆周上"
       *     （`chexiang` 的 config 没带 `radiusThickness` ⇒ 引擎缺省 1，若改成按厚度铺开
       *      **摩天轮 10 节轿厢就会散进圆面**、已验收画面被破坏）⇒ 刻意保留，见 `src/config.type.ts` 的 `shape` 注释。
       *   · 其余（**0 = Random** 等）⇒ 在**弧内随机**取角；半径由 `radiusThickness` 决定
       *     （0 = 只从外缘、1 = 铺满）。官方原文 *"Radius Thickness: The proportion of the
       *     volume that emits particles. A value of 0 emits particles from the outer surface…
       *     1 … the entire volume."*
       *
       * ★★ 2026-10-13 修正（蝶语吟花 `yuan_glow`「超亮光圈」的根因）：
       *   旧实现**无视 `arcMode`**、type=10 一律走 BurstSpread 均布，而相位取自
       *   `emittedInBatch / batchCount` —— `rateOverTime` 连续发射路径会把
       *   `batchCount` 钉成 1、`emittedInBatch` 钉成 0（见本文件"连续发射"段）
       *   ⇒ 角度**恒为 0** ⇒ 10 颗粒子全部堆在节点右侧 `+radius` 处，加法混合叠成一个
       *   位置固定、常亮的巨大光斑。而 `yuan_glow` 的实际参数是 `arcMode = 0`（Random），
       *   游戏里应是「画面左右随机位置闪烁的几个淡光圈」。
       *
       * `m_Scale`（config 里的 `boxX/boxY`）对圆盘族是**发射器的各轴缩放** ⇒ 可把圆形
       * 发射区拉成椭圆（`yuan_glow` 是 (1.5, 0.5)：x 半径 839 / y 半径 280 世界单位，
       * 横向正好铺满整幅画面，与实录取景吻合）。缺省 1 ⇒ 正圆。
       */
      const rad = sh.radius || 0; // **prefab 本地单位**（后面统一乘 s*u）
      let phi: number;
      let rho: number;
      if (sh.arcMode === 3) {
        phi =
          (this.emittedInBatch / Math.max(1, this.batchCount)) *
          (sh.arc ?? 360) *
          DEG2RAD;
        rho = rad;
      } else {
        // Radius Thickness：0 = 外表面、1 = 整个体积；其间按面积比例
        // （与锥形分支同一口径：th=1 ⇒ ρ = R·√u 面积均匀；th=0 ⇒ ρ ≡ R 只在圆周）
        const th10 = Math.min(1, Math.max(0, sh.radiusThickness ?? 1));
        rho = rad * (1 - th10 + th10 * Math.sqrt(r.next()));
        // 弧内随机（官方 "Random: Unity generates particles randomly around the arc"）
        phi = r.next() * (sh.arc ?? 360) * DEG2RAD;
      }
      const cpx = Math.cos(phi) * rho * scX;
      const cpy = Math.sin(phi) * rho * scY;
      const rpx = rpaOff(scX);
      const rpy = rpaOff(scY);
      const rpz = rpaOff(scZ);
      const px0 = rpa > 0 ? cpx + rpx : cpx;
      const py0 = rpa > 0 ? cpy + rpy : cpy;
      const pz0 = rpa > 0 ? rpz : 0;
      let wp: { x: number; y: number };
      if (useNq) {
        const q = placeNq(px0, py0, pz0);
        wp = { x: q.x * s * u, y: q.y * s * u };
        p.z = q.z * s * u;
      } else {
        const rr = rotVec(px0, py0, rot);
        wp = { x: rr.x * s * u + offX, y: rr.y * s * u + offY };
        if (rpa > 0) p.z = pz0 * s * u;
      }
      p.x = wp.x;
      p.y = wp.y;
      // 径向方向（本地 φ → 世界 = φ + rot）；速度量级不因形状变化
      p.localRot = rot;
      const spd10 = spawnValue(c.startSpeed, r, mainT) * s * u * spdMul;
      if (useNq) {
        // Unity 的径向方向是本地单位向量 `(cosφ, sinφ, 0)` 经节点变换后的世界投影；
        // 本地 Y 指向屏幕深度时（`nodeQuat` 场景）其屏幕分量为 0、速度幅值也随投影缩短。
        const d10 = dirNq(Math.cos(phi), Math.sin(phi), 0);
        p.vx = d10.x * spd10;
        p.vy = d10.y * spd10;
        p.vz = d10.z * spd10;
      } else {
        const a10 = phi + rot;
        p.vx = Math.cos(a10) * spd10;
        p.vy = Math.sin(a10) * spd10;
      }
    } else if (st === 12) {
      /**
       * ── SingleSidedEdge(12)：线段发射器（P1 新增）──
       *
       * 官方语义（Manual / ShapeModule）：*"Edge — Emits particles from a line segment.
       * The particles move in the emitter object's **upward (Y) direction**."*
       * ⇒ 线段沿**本地 X**、出射方向沿**本地 +Y**（与 Box 的"forward(Z)"不同轴）。
       *
       * 几何（feng3d `ParticleSystemShapeEdge.ts`，注释标注原
       * `ParticleSystemShapeSingleSidedEdge.calcParticlePosDir`）：
       *   `arc = 360·radius`；Random ⇒ `radiusAngle = rand()·arc`；
       *   `radiusAngle /= arc` ⇒ `position.x = radius·(2·t − 1)`、`position.y = 0`、`dir = (0,1,0)`。
       *   ⇒ 线段**半长 = `radius`**（全长 `2·radius`），在 `[−R, +R]` 上均匀取点。
       *   `ShapeModuleUI.cs` 里 SingleSidedEdge 唯一可编辑的属性就是 `radius`
       *   （以 `MinMaxCurve` 形式给出，"Radius Mode" 决定取角方式）。
       *
       * ⚠️ 留档（本轮不做，均为**数据层未下发**导致、非引擎缺口）：
       *   · `radius` 的 MinMaxCurve 模式（Random Between Two Constants / Curve…）——
       *     config 只带一个标量；全包普查里 `radiusMode`（MultiModeValue）**恒为 0 = Random**、
       *     `radiusSpread` 恒为 0 ⇒ 只实现 Random 即覆盖全部 59 支。
       *   · `m_Scale.z` / `m_Position.z` 同理不下发（2D 下 z 无意义）。
       * ⚠️ 方向取"本地 +X 转 90°"用的是本引擎既有的"屏幕内平面朝向"口径
       *   （`nodeRotZ` = 本地 +X 在屏幕上的朝向，见圆盘族与本文件 `emitDir` 的说明）——
       *   与 §2.6 一样，是对"发射器平面只在屏幕内旋转"的 2D 化近似；若要更严格，
       *   需数据层额外下发"本地 +Y 的投影"（`emitUp`，见报告"后续"一节）。
       */
      const R12 = sh.radius || 0; // prefab 本地单位
      const x12 = R12 * (r.next() * 2 - 1);
      const rpx = rpaOff(scX);
      const rpy = rpaOff(scY);
      const rpz = rpaOff(scZ);
      const ex0 = rpa > 0 ? x12 * scX + rpx : x12 * scX;
      const ey0 = rpa > 0 ? rpy : 0;
      const ez0 = rpa > 0 ? rpz : 0;
      let wp: { x: number; y: number };
      if (useNq) {
        const q = placeNq(ex0, ey0, ez0);
        wp = { x: q.x * s * u, y: q.y * s * u };
        p.z = q.z * s * u;
      } else {
        const rr = rotVec(ex0, ey0, rot);
        wp = { x: rr.x * s * u + offX, y: rr.y * s * u + offY };
        if (rpa > 0) p.z = ez0 * s * u;
      }
      p.x = wp.x;
      p.y = wp.y;
      p.localRot = rot;
      const spd12 = spawnValue(c.startSpeed, r, mainT) * s * u * spdMul;
      if (useNq) {
        const d12 = dirNq(0, 1, 0); // 本地 +Y
        p.vx = d12.x * spd12;
        p.vy = d12.y * spd12;
        p.vz = d12.z * spd12;
      } else {
        // 本地 +Y ⇒ 屏幕角 = rot + 90°
        const a12 = rot + Math.PI / 2;
        p.vx = Math.cos(a12) * spd12;
        p.vy = Math.sin(a12) * spd12;
      }
    } else if (st === 5 || st === 18) {
      /**
       * Box(5) / Rectangle(18)：**盒体内/矩形内均匀发射**。
       * Rectangle(18) 在 Unity 2022.3 实测与 Box 的 XY 截面同式（z=0、方向本地 +Z），
       * 直接复用本支；`boxX/boxY` 是全长。
       *
       * ★ 为什么必须单独一支（2026-10-12，芙丽希娅蝶语吟花）：
       *   `ParticleSystemShapeType` 的数值是 **Cone = 4 / Box = 5 / Mesh = 6 /
       *   ConeVolume = 8 / Circle = 10**（与 S9 已定案的 4/8/10 同表；本工程 11 个系统里
       *   有 8 个是 5）。旧实现只有"10 = 圆"与"其余一律当锥"两支 ⇒ Box 被当成锥：
       *     · 用**直径 ~2.6 的小圆盘**去近似 **840×786 的盒子** ⇒ `shizi`（闪烁星星）
       *       的发射区从铺满天空缩成角色身上一小块，被角色挡住 ⇒ 表现为"星星没有"；
       *     · `m_Scale`（盒体真实尺寸）在生成配置时被整条丢掉，无处可查。
       *
       * 官方语义（Manual / ShapeModule）：`Box — Emit from the volume of a box`，
       * 盒体尺寸 = `m_Scale`、盒心 = `m_Position`、朝向 = `m_Rotation`（均为发射器本地量）。
       *
       * ★ 本地量按 `localScale`(s) 与 `unitScale`(u) 折算，与锥形的 `radius` 同口径。
       * ★ 节点自身旋角不在这里直接算朝向，而是存进 `p.localRot`：位置偏移当场转，
       *   速度模块（`VelocityModule`）在 update 里用同一角度转（见 `Particle.localRot`）。
       * ★ 2026-10-16 起：`m_Rotation.z` / `m_Position` 的折算**上提到分支外**（`rot` / `offX` / `offY`），
       *   与新增的圆盘族 / 线段族共用一套口径 —— 本支的算式逐位不变（`rot = rotZ + nodeRotZ`、
       *   偏移最后叠加），只是不再就地重复声明。
       */
      // `boxX/boxY` 是盒体全长（prefab 本地单位）；缺省按 Unity 默认 1，显式 0 保留。
      const bxL = shapeScale(sh.boxX);
      const byL = shapeScale(sh.boxY);
      const ox = (r.next() - 0.5) * bxL;
      const oy = (r.next() - 0.5) * byL;
      const rpx = rpaOff(Math.abs(bxL));
      const rpy = rpaOff(Math.abs(byL));
      const rpz = rpaOff(Math.abs(scZ));
      const ox2 = rpa > 0 ? ox + rpx : ox;
      const oy2 = rpa > 0 ? oy + rpy : oy;
      const oz2 = rpa > 0 ? rpz : 0;
      if (useNq) {
        const q = placeNq(ox2, oy2, oz2);
        p.x = q.x * s * u;
        p.y = q.y * s * u;
        p.z = q.z * s * u;
      } else {
        const off = rotVec(ox2, oy2, rot);
        p.x = offX + off.x * s * u;
        p.y = offY + off.y * s * u;
        if (rpa > 0) p.z = oz2 * s * u;
      }
      p.localRot = rot;
      const spd = spawnValue(c.startSpeed, r, mainT) * s * u * spdMul;
      if (useNq) {
        // Box 的默认发射方向是本地 +Z（经节点四元数投影）
        const dB = dirNq(0, 0, 1);
        p.vx = dB.x * spd;
        p.vy = dB.y * spd;
        p.vz = dB.z * spd;
      } else {
        p.vx = Math.cos(dirAngle + rot) * spd;
        p.vy = Math.sin(dirAngle + rot) * spd;
      }
    } else if (st === 15 || st === 16) {
      /**
       * ── BoxShell(15) / BoxEdge(16)（2026-12-21 P2）──
       *
       * Unity 2022.3 实测定案：
       *   · 盒体尺寸 = `m_Scale`（boxX/boxY/boxZ 为全长），中心在形状原点；
       *   · BoxShell 在 6 个面上按**面积**加权选面；BoxEdge 在 12 条棱上按**长度**
       *     加权选棱；`boxThickness`（0..1）把选中的轴从 ±0.5 向中心收缩（0 = 纯表面
       *     /棱，1 = 可铺到中心）；
       *   · 方向 = 本地 +Z（与 Box 相同），经 m_Scale 缩放后归一（非零 z 尺度仍 ±Z）。
       * 采样顺序（3 个自由坐标 + 施加约束的 rand + 符号 rand）沿用 Unity 风格的
       * 加权算法（RimUnity 同式，已用 Unity Probe 对照位置范围）。
       */
      const bxL = shapeScale(sh.boxX);
      const byL = shapeScale(sh.boxY);
      const bzL = scZ;
      const ext = [Math.abs(bxL), Math.abs(byL), Math.abs(bzL)];
      const thk = shapeThickness(sh.boxThickness);
      const edge = st === 16;
      const npos = [r.next() - 0.5, r.next() - 0.5, r.next() - 0.5];
      const weights = edge
        ? [ext[0], ext[1], ext[2]]
        : [ext[1] * ext[2], ext[0] * ext[2], ext[0] * ext[1]];
      const totalW = weights[0] + weights[1] + weights[2];
      let axis = 0;
      if (totalW > 1e-12) {
        const pick = r.next() * totalW;
        axis = pick < weights[0] ? 0 : pick < weights[0] + weights[1] ? 1 : 2;
      }
      for (let i = 0; i < 3; i++) {
        if (edge ? i !== axis : i === axis) {
          const offMag = 0.5 * (1 - r.next() * clamp01(thk[i]));
          npos[i] = r.next() < 0.5 ? -offMag : offMag;
        }
      }
      const lx = npos[0] * bxL;
      const ly = npos[1] * byL;
      const lz = npos[2] * bzL;
      const rpx = rpaOff(Math.abs(bxL));
      const rpy = rpaOff(Math.abs(byL));
      const rpz = rpaOff(Math.abs(bzL));
      const lx2 = rpa > 0 ? lx + rpx : lx;
      const ly2 = rpa > 0 ? ly + rpy : ly;
      const lz2 = rpa > 0 ? lz + rpz : lz;
      if (useNq) {
        const q = placeNq(lx2, ly2, lz2);
        p.x = q.x * s * u;
        p.y = q.y * s * u;
        p.z = q.z * s * u;
      } else {
        const rr = rotVec(lx2, ly2, rot);
        p.x = offX + rr.x * s * u;
        p.y = offY + rr.y * s * u;
        // 2D render drops local z; retain it in p.z for depth/sort 语义（与 Donut 一致）
        p.z = lz2 * s * u;
      }
      p.localRot = rot;
      const spd = spawnValue(c.startSpeed, r, mainT) * s * u * spdMul;
      if (useNq) {
        const d = dirNq(0, 0, 1);
        p.vx = d.x * spd;
        p.vy = d.y * spd;
        p.vz = d.z * spd;
      } else {
        p.vx = Math.cos(dirAngle + rot) * spd;
        p.vy = Math.sin(dirAngle + rot) * spd;
      }
    } else if (st === 17) {
      /**
       * ── Donut(17)（2026-12-21 P2）──
       *
       * Unity 2022.3 Probe 实测（`D:/Unity/exp/pprobe/P2Probe.cs`）：
       *   · 环在本地 XY 平面（绕 Z 轴），大半径 = `radius`、管半径 = `donutRadius`；
       *     `radiusThickness = 0` 只发行管表面（r = d），`=1` 在管截面内按面积均匀
       *     （r = d·√u ⇒ 用 `sqrt(lerp((1-th)^2, 1, u))` 连续过渡）；
       *   · 位置 = `radial(φ)·(R + r·cosθ) + z·(r·sinθ)`，θ 为管截面角、φ 为环角
       *     （`arc` / `arcMode` 与圆盘族同口径）；
       *   · 方向 = 从管中心指向采样点的单位向量 `(cosθ·radial(φ), sinθ)`（含本地 Z）；
       *   · `m_Scale` 各轴先缩放位置/方向，方向归一化（Unity 实测 nonuniform scale）。
       * 2D 渲染丢弃本地 Z 位置，但保留 `p.z/p.vz`（速度大小/深度排序与 3D 语义一致）。
       */
      const R = sh.radius || 0;
      const dR = sh.donutRadius || 0;
      const th17 = clamp01(sh.radiusThickness ?? 1);
      const inner = 1 - th17;
      const rr = dR * Math.sqrt(inner * inner + (1 - inner * inner) * r.next());
      const theta = r.next() * Math.PI * 2;
      const phi =
        sh.arcMode === 3
          ? (this.emittedInBatch / Math.max(1, this.batchCount)) *
            (sh.arc ?? 360) *
            DEG2RAD
          : r.next() * (sh.arc ?? 360) * DEG2RAD;
      const cth = Math.cos(theta);
      const sth = Math.sin(theta);
      const cphi = Math.cos(phi);
      const sphi = Math.sin(phi);
      const ringR = R + rr * cth;
      const lx = cphi * ringR;
      const ly = sphi * ringR;
      const lz = rr * sth;
      const rpx = rpaOff(Math.abs(scX));
      const rpy = rpaOff(Math.abs(scY));
      const rpz = rpaOff(Math.abs(scZ));
      const dpx = lx * scX + (rpa > 0 ? rpx : 0);
      const dpy = ly * scY + (rpa > 0 ? rpy : 0);
      const dpz = lz * scZ + (rpa > 0 ? rpz : 0);
      if (useNq) {
        const q = placeNq(dpx, dpy, dpz);
        p.x = q.x * s * u;
        p.y = q.y * s * u;
        p.z = q.z * s * u;
      } else {
        const rr2 = rotVec(dpx, dpy, rot);
        p.x = offX + rr2.x * s * u;
        p.y = offY + rr2.y * s * u;
        p.z = dpz * s * u;
      }
      p.localRot = rot;
      const spd = spawnValue(c.startSpeed, r, mainT) * s * u * spdMul;
      // direction = normalize(scale * (cosθ·radial, sinθ))
      let dx = cth * cphi * scX;
      let dy = cth * sphi * scY;
      let dz = sth * scZ;
      const dl = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (dl > 1e-9) {
        dx /= dl;
        dy /= dl;
        dz /= dl;
      } else {
        dx = 0;
        dy = 0;
        dz = 0;
      }
      if (useNq) {
        const d = dirNq(dx, dy, dz);
        p.vx = d.x * spd;
        p.vy = d.y * spd;
        p.vz = d.z * spd;
      } else {
        const dv = rotVec(dx, dy, rot);
        p.vx = dv.x * spd;
        p.vy = dv.y * spd;
        p.vz = dz * spd;
      }
    } else if (st === 4 || st === 8) {
      /**
       * Cone(4) / ConeVolume(8)：锥形发射器。
       *
       * ★ 历史：2026-09-20 重写过一次（把 `radius` 接进几何、收口"`Length` 只在 Volume 参与"）；
       *   **2026-10-16 再重写一次**修"一条线"（方位角 / `arc` / `m_Scale`）。
       *
       * ★★★ 2026-10-16 重写（本轮 P0「修锥形」；旧实现的三个硬伤）：
       *
       *   ① **没有方位角** ⇒ 粒子排成一条线。旧代码把 `ρ` 只作用在
       *      "垂直于锥轴的一条线"上（`p = 轴·t + 法向·(±ρ)`）⇒ 所有粒子落在那条线上。
       *      S8 动作特效（`FX_Asuna_S8_Background_touch1`，`emitDir = [0,1]`）的观感
       *      "一条水平的线"就是这个 bug 的可见形态（锥轴朝上 ⇒ 退化线是水平的）。
       *   ② **不吃 `arc`**：`arc` 过去只在 Circle 分支被消费 ⇒ 230° 的扇形被当成整圆。
       *   ③ **不吃 `ShapeModule.m_Scale`**：Box 拿它当盒体全长、Circle 拿它当各轴缩放，
       *      锥形则完全忽略。S8 本特效 `radius = 7` 而 `m_Scale = (150,150,150)`
       *      ⇒ 半径差 150 倍（过去只能在**数据层**折算，见 `190_生成S8动作特效.py`）。
       *
       * 官方语义（Manual / PartSysShapeModule）：
       *   Angle            = 锥在**顶点处**的张角（0 = 圆柱、90 = 平盘）
       *   Radius           = 底面圆的半径；`Radius Thickness` = 发射的体积比例
       *   Length           = 锥长（UI 上仅当 `Emit from: Volume` 时可编辑）
       *   Scale            = "Change the size of the emitter shape" ⇒ 形状尺寸的乘子
       *   "The particles diverge in proportion to their distance from the cone's center line."
       *
       * ★ 三方实现交叉证实的几何（`docs/design/RESEARCH_粒子系统复刻参考.md` §4.1/§4.3）：
       *   Cocos `shape-module.ts#coneEmit()` / feng3d `ParticleSystemShapeCone.ts` /
       *   LayaAir `ConeShape.ts` 三者一致 —— **底面是 XY 平面内的圆盘（或 `arc` 扇形）**，
       *   锥轴沿 ±Z（只在 `ConeVolume` 里沿轴再取一段位移）。
       *   本引擎是 2D 平面渲染 ⇒ 底面圆盘**就是屏幕平面上的圆盘/扇形**：
       *   取方位角 `φ`（由 `arc` 定范围）+ 半径 `ρ`（由 `radiusThickness` 定大小），
       *   再把 `m_Scale` 按**各轴**乘在采样点上（非等比 ⇒ 发射区是椭圆）。
       *
       * ★ 方位角与 `arc` 语义**与圆盘族（Circle/Sphere/Hemisphere）逐条同口径**
       *   （三者共用一套 arc/arcMode）：
       *   `arcMode = 3`（BurstSpread）⇒ 沿弧均布、相位取本批次发射序号；
       *   其余（0 = Random 等）⇒ 弧内随机。
       *   ★ 2026-10-16：`φ` 改为**本地**方位角，`nodeRotZ` 与 `m_Rotation.z` 的旋转统一由
       *   `shapeXform()` 施加（先缩放、再旋转 ⇒ 与 Unity 的 `TRS` 一致；仅在等比 `m_Scale`
       *   下与"折进方位角"的旧写法等价）。
       *
       * ★ 方向发散**已按 Unity 2022.3 实测更正**（`ParticleProbe4`）：
       *   `tan(dev) = tan(angle)·(ρ/ρ_max)` —— `angle` 是边缘最大偏轴角（不是半角），
       *   ConeVolume 的 `ρ_max` 取**当前截面半径** `R + t·tan(angle)`。旧实现写
       *   `(ρ/R)·(angle/2)` 线性角：最大角只到一半，且 ConeVolume 归一化半径用错。
       *   有 `nodeQuat` 时直接构造本地 3D 方向 `normalize(lateral·tan(angle)·ratio + +Z)`
       *   再按四元数投影到屏幕（本地 Y 指向深度时其屏幕分量为 0）；否则用本轮 2D
       *   平面角近似（锥轴取 `emitDir`，侧别由 φ 相对锥轴决定）。
       *
       * ⚠️ 已收口（2026-09-20，官方 Manual + 解包数据自证，见 06 号审计文档 §P0-b）：
       *   `Length` **只在 `Emit from: Volume` 下参与几何**（官方逐字：
       *   "This property is available only when Emit from: is Volume"）。
       *   ⇒ `qiqiu` 是 Cone(4)=Base，`length=5.0` 是 Unity 默认值残留（与 chexiang 这个
       *      根本没有 length 语义的 Circle 完全同值），**不参与几何**，底面就在发射器原点 ⇒ t=0；
       *      `niao` 是 ConeVolume(8)，`length=14.07` ≠ 5.0 是**被实际调整过的值** ⇒ 参与，t∈[0,H]。
       *   ⇒ **不要用 `radius / tan(angle/2)` 去求"出生点的轴向位移"**：那算的是锥的几何高度，
       *      在 Unity 语义里它不是位移量（Base 的出生点就在原点平面），用它会把出生点推出画面。
       */
      const R = (sh.radius || 0) * s * u; // **近盘**半径（世界单位）
      // Length = 锥长，仅 ConeVolume(8) 使用；Cone(4)/Base 下不参与几何
      const H = (sh.length || 0) * s * u;
      const su = s * u;
      /** P3 守卫：`nodeQuat` 路径的本地坐标先把世界量除回 prefab 单位；s*u=0 时避免 0/0=NaN */
      const invSu = Math.abs(su) > 1e-12 && Number.isFinite(su) ? 1 / su : 0;
      // 锥轴 = emitDir（本地 +Z 投影到 XY 并归一化）—— 只用于「轴向位移」与「方向发散」
      const axX = Math.cos(dirAngle);
      const axY = Math.sin(dirAngle);
      // Radius Thickness：0 = 只从外表面、1 = 整个体积内均匀
      // （与 Circle 随机分支同一口径：th=1 ⇒ ρ = R·√u 面积均匀；th=0 ⇒ ρ ≡ R 只在圆周）
      const th = Math.min(1, Math.max(0, sh.radiusThickness ?? 1));
      /**
       * ★★★ 2026-10-16（P1「ConeVolume(8) 的轴向」）：锥是**从近盘向远处张开**的截锥。
       *
       * 权威依据 —— Unity 官方 gizmo 源码 `Editor/Mono/Handles/ConeFrustrumHandle.cs` 的
       * 头注释逐字：
       *   *"'radius' is **near-radius at start of cone frustrum** (far-radius is derived from
       *     'angle' and near-radius)"*
       *   *"'angle' is cone angle from near disc of conefrustrum"*
       *   *"'range' is height of conefrustrum"*
       * 并且代码里 `farRadius = Mathf.Min(1000f, Mathf.Abs(range * Mathf.Tan(angle)) + nearRadius)`、
       * 绘制时把**小盘画在 `position`**、大盘画在 `position + forward * range` ⇒
       * **近盘（半径 = `radius`）在发射器原点、远盘（半径 = `radius + Length·tan(angle)`）
       *   在轴向 `Length` 处**，锥体沿 +Z（= 本引擎的 `emitDir`）**张开**。
       * feng3d `ParticleSystemShapeCone.ts` 同向：`bottomPos = basePos·radius·rate`（z = 0）、
       * `topPos = basePos·(radius + length·tan(angle))·rate; topPos.z = length`。
       *
       * ⚠️ 旧实现（2026-09-20 版）把"锥面半径 ∝ 沿轴距离"理解成 **`ρ ∝ t/H`**，
       *    等于把锥当成"顶点在发射器、底面在 `Length` 处"的**反向锥** ——
       *    实际是"近盘已有 `radius`、再往外张开"的截锥。两者在 `t = 0` 处差别最大
       *    （旧：半径 0 的一点；正：半径 `radius` 的整盘）。
       *    连带影响与实测见 `docs/TODO.md` §1.5 / 本轮报告（S9 `niao` 一支）。
       *
       * 体积内均匀取点：截面积 `A(t) = π·rad(t)²`、`rad(t) = R + k·t`（`k = tan(angle)`）
       * ⇒ 密度 ∝ `rad(t)²` ⇒ 反解闭式
       *     `t = ( (R³ + u·(Rf³ − R³))^(1/3) − R ) / k`
       * （`u = rand()`；`k → 0`（angle = 0，圆柱）时退化为 `t = H·u`）。
       * 该截面的半径上限 = `rad(t)`，再由 `radiusThickness` 在其支撑区间内取 ρ。
       *
       * ★ **rng 抽签顺序**（有意保持）：`t`（仅 Volume）→ `ρ` → `φ`。
       *   ⇒ **Cone(4)=Base 的抽签序列与旧实现逐位相同**（旧版也是"先 ρ 后 φ"、Base 不抽 t），
       *   且与圆盘族／兜底分支的 `ρ → φ` 顺序一致 ⇒ 三条分支在同一 `arc/thickness/radius`
       *   下产出**逐位相同**的位置（`_regress/71_` 的 [7] 钉住）。改顺序会让所有锥形系统
       *   的随机序列整体漂移（观感不变、但所有"逐位回归"断言失效）。
       */
      const angRad = Math.min(89.99, Math.max(0, sh.angle || 0)) * DEG2RAD;
      const kAx = Math.tan(angRad);
      let t = 0;
      let rhoMax = R; // 该轴向位置处截面的半径上限
      if (st === 8 && H > 0) {
        const rf = R + kAx * H;
        if (kAx > 1e-9 && rf > R) {
          const r3 = R * R * R;
          t = (Math.cbrt(r3 + r.next() * (rf * rf * rf - r3)) - R) / kAx;
        } else {
          t = H * r.next();
        }
        rhoMax = R + kAx * t;
      } else {
        // Cone（Base）：出生点只在**近盘那张圆面**上 ⇒ 沿锥轴**没有**位移。
        // （旧实现在这里写了 `t = H`，等于把 Base 当成了 Volume，属于误用 length。）
        t = 0;
        rhoMax = R;
      }
      const rho = rhoMax * (1 - th + th * Math.sqrt(r.next()));
      /**
       * 方位角 `φ`（锥的**底面内**的方位角，弧度）：`arcMode = 3` 沿弧均布、其余弧内随机。
       * 缺省 `arc` 按 360°（旧 config 不带该字段时的历史行为）。
       * ★ 2026-10-16：这里取的是**本地**方位角，`nodeRotZ` 与 `m_Rotation.z` 的旋转改由
       *   `shapeXform()` 统一施加（先缩放、再旋转，与 Unity 的 `TRS` 顺序一致）；
       *   旧写法把 `nodeRotZ` 直接折进方位角，仅在 `m_Scale` 等比时才等价。
       */
      const phi =
        sh.arcMode === 3
          ? (this.emittedInBatch / Math.max(1, this.batchCount)) *
            (sh.arc ?? 360) *
            DEG2RAD
          : r.next() * (sh.arc ?? 360) * DEG2RAD;
      const rpx = rpaOff(scX);
      const rpy = rpaOff(scY);
      const rpz = rpaOff(scZ);
      if (useNq) {
        // 本地采样：`x,y` 是底面圆盘（经 m_Scale 各轴缩放），`z` 是 ConeVolume 轴向位移；
        // 形状自转/平移与节点四元数投影由 placeNq 统一施加。
        const q = placeNq(
          Math.cos(phi) * rho * invSu * scX + (rpa > 0 ? rpx : 0),
          Math.sin(phi) * rho * invSu * scY + (rpa > 0 ? rpy : 0),
          t * invSu + (rpa > 0 ? rpz : 0)
        );
        p.x = q.x * su;
        p.y = q.y * su;
        p.z = q.z * su;
      } else {
        const wp = shapeXform(
          Math.cos(phi) * rho,
          Math.sin(phi) * rho,
          scX,
          scY,
          rot,
          offX,
          offY
        );
        if (rpa > 0) {
          const ro = rotVec(rpx * su, rpy * su, rot);
          // 轴向位移沿 `emitDir`；随机位置偏移同样在 m_Rotation 之后叠加
          p.x = axX * t + wp.x + ro.x;
          p.y = axY * t + wp.y + ro.y;
          p.z = rpz * su;
        } else {
          // 轴向位移沿 `emitDir`（绕 Z 的旋转不改变本地 +Z 的投影）⇒ 在变换之外单独叠加
          p.x = axX * t + wp.x;
          p.y = axY * t + wp.y;
        }
      }
      p.localRot = rot;

      // 方向发散：Unity 实测 `tan(dev) = tan(angle) · (ρ / ρ_max)`（`_rho_max` 是该轴向
      // 截面的半径 —— ConeVolume 下为 `R + t·tan(angle)`，不是近盘半径 R）。
      // 旧实现用 `(ρ/R)·(angle/2)` 线性角：既把最大偏轴角少算一半，也在 ConeVolume 下
      // 用错归一化半径。
      const ratio = rhoMax > 1e-9 ? rho / rhoMax : 0;
      const spd = spawnValue(c.startSpeed, r, mainT) * s * u * spdMul;
      if (useNq) {
        // 本地方向 = normalize( (cosφ·scX, sinφ·scY)·tan(angle)·ratio + (0,0,scZ) )，再经
        // 节点四元数投到屏幕。★ 2026-12-18 Unity 实测（ParticleProbe7）：Cone 的方向
        // 横向分量按 `m_Scale` 的 x/y 缩放（S9 niao m_Scale=(1,0,1) ⇒ 本地 vy≡0）、
        // 轴向分量按 z 缩放；各向等比缩放（如 S8 的 150,150,150）方向不变。
        const lat = kAx * ratio;
        const d = dirNq(
          Math.cos(phi) * lat * scX,
          Math.sin(phi) * lat * scY,
          shapeScale(sh.boxZ)
        );
        const len = Math.sqrt(d.x * d.x + d.y * d.y + d.z * d.z) || 1;
        p.vx = (d.x / len) * spd;
        p.vy = (d.y / len) * spd;
        p.vz = (d.z / len) * spd;
      } else {
        const angleRad = Math.min(
          89.99 * DEG2RAD,
          Math.max(0, (sh.angle || 0) * DEG2RAD)
        );
        const dev = Math.atan(Math.tan(angleRad) * ratio);
        // 侧别必须在**世界角**里判：φ 是本地角 ⇒ 加回 rot 才是屏幕角
        const side = Math.sin(phi + rot - dirAngle) >= 0 ? 1 : -1;
        const a = dirAngle + dev * side;
        p.vx = Math.cos(a) * spd;
        p.vy = Math.sin(a) * spd;
      }
    } else if (sh && sh.enabled) {
      /**
       * ⚠️ **锥形兜底**：除 0/2/4/5/8/10/12/15/16/17/18（上面各有专支）之外的启用形状
       * 落到这里 —— 按 `radius` 走"近盘圆盘 + `angle` 方向发散"，与 Cone(Base) 同式。
       *
       * 仅在缺少几何数据的 Mesh/Sprite 族使用（`6 Mesh` / `13-14 MeshRenderer` /
       * `19-20 Sprite*`）：本工程 1295 个系统中使用数为 0，解码器不输出网格/精灵
       * 形状采样数据，仍会写 warning（`docs/TODO.md` §1.5）。
       */
      const R = (sh.radius || 0) * s * u;
      const th = Math.min(1, Math.max(0, sh.radiusThickness ?? 1));
      const rho = R * (1 - th + th * Math.sqrt(r.next()));
      const phi =
        sh.arcMode === 3
          ? (this.emittedInBatch / Math.max(1, this.batchCount)) *
            (sh.arc ?? 360) *
            DEG2RAD
          : r.next() * (sh.arc ?? 360) * DEG2RAD;
      const wp = shapeXform(
        Math.cos(phi) * rho,
        Math.sin(phi) * rho,
        scX,
        scY,
        rot,
        offX,
        offY
      );
      if (rpa > 0) {
        const ro = rotVec(rpaOff(scX) * s * u, rpaOff(scY) * s * u, rot);
        p.x = wp.x + ro.x;
        p.y = wp.y + ro.y;
        p.z = rpaOff(scZ) * s * u;
      } else {
        p.x = wp.x;
        p.y = wp.y;
      }
      p.localRot = rot;
      const spd = spawnValue(c.startSpeed, r, mainT) * s * u * spdMul;
      p.vx = Math.cos(dirAngle) * spd;
      p.vy = Math.sin(dirAngle) * spd;
    } else {
      const spd = spawnValue(c.startSpeed, r, mainT) * s * u * spdMul;
      /**
       * Shape disabled / absent: Unity emits along local +Z through the node's
       * full world rotation. `emitDir` is only the legacy 2D fallback; a
       * 3D-tilted `nodeQuat` (Lilyiro_S5 `hudie`) must use the quaternion
       * projection, otherwise the particle flies in the wrong screen direction
       * (up-right off the top-left corner instead of across the frame).
       */
      if (useNq) {
        const d = dirNq(0, 0, 1);
        p.vx = d.x * spd;
        p.vy = d.y * spd;
        p.vz = d.z * spd;
      } else {
        p.vx = Math.cos(dirAngle) * spd;
        p.vy = Math.sin(dirAngle) * spd;
      }
    }

    /**
     * P2 `ShapeModule.randomDirectionAmount` / `sphericalDirectionAmount`：
     * 在形状基础方向确定后混合（后于形状抽签，不改变旧 config 的 rng 序列）。
     *   · randomDirectionAmount: `normalize(lerp(u, randDir, amount))`，保持速度量级；
     *     非 `nodeQuat` 取屏幕平面均匀随机角（2D 投影近似），`nodeQuat` 取均匀球面；
     *   · sphericalDirectionAmount: 朝"位置相对 Shape Transform 中心向外"的径向混合。
     */
    if (sh && sh.enabled) {
      const rda = clamp01((sh as any).randomDirectionAmount ?? 0);
      if (rda > 0) {
        const mag = Math.sqrt(p.vx * p.vx + p.vy * p.vy + p.vz * p.vz);
        if (mag > 1e-9) {
          const ux = p.vx / mag;
          const uy = p.vy / mag;
          const uz = p.vz / mag;
          let rx: number;
          let ry: number;
          let rz = 0;
          if (this.hasNq) {
            const z = r.next() * 2 - 1;
            const a = r.next() * Math.PI * 2;
            const rad = Math.sqrt(Math.max(0, 1 - z * z));
            rx = rad * Math.cos(a);
            ry = rad * Math.sin(a);
            rz = z;
          } else {
            const a = r.next() * Math.PI * 2;
            rx = Math.cos(a);
            ry = Math.sin(a);
          }
          let bx = ux * (1 - rda) + rx * rda;
          let by = uy * (1 - rda) + ry * rda;
          let bz = uz * (1 - rda) + rz * rda;
          let bl = Math.sqrt(bx * bx + by * by + bz * bz);
          if (bl < 1e-9) {
            bx = rx;
            by = ry;
            bz = rz;
            bl = 1;
          }
          p.vx = (bx / bl) * mag;
          p.vy = (by / bl) * mag;
          p.vz = (bz / bl) * mag;
        }
      }
      const sda = clamp01((sh as any).sphericalDirectionAmount ?? 0);
      if (sda > 0) {
        const mag = Math.sqrt(p.vx * p.vx + p.vy * p.vy + p.vz * p.vz);
        if (mag > 1e-9) {
          let cx0 = offX;
          let cy0 = offY;
          if (useNq) {
            const c0 = placeNq(0, 0, 0);
            cx0 = c0.x * s * u;
            cy0 = c0.y * s * u;
          }
          const ddx = p.x - cx0;
          const ddy = p.y - cy0;
          const dl2 = Math.hypot(ddx, ddy);
          if (dl2 > 1e-9) {
            const ux = p.vx / mag;
            const uy = p.vy / mag;
            const uz = p.vz / mag;
            let bx = ux * (1 - sda) + (ddx / dl2) * sda;
            let by = uy * (1 - sda) + (ddy / dl2) * sda;
            let bz = uz * (1 - sda);
            const bl = Math.sqrt(bx * bx + by * by + bz * bz);
            if (bl > 1e-9) {
              p.vx = (bx / bl) * mag;
              p.vy = (by / bl) * mag;
              p.vz = (bz / bl) * mag;
            }
          }
        }
      }
    }
    /**
     * P3 `ShapeModule.alignToDirection`（Unity 2022.3 BakeMesh 实测定案）：
     *   · 出生时把粒子朝向四元数设为 `LookRotation(初始速度)`（本地 +Z 指向 **−速度**，
     *     +Y 取世界 up 在垂直速度平面的投影），再绕本地 Z 施加 `−startRotation` 滚转；
     *   · 速度先在发射器本地坐标里建基，再按节点变换投到世界屏幕（Unity 探针
     *     nodeZ45 / 3D 对角速度均吻合：本地轴投影 X/Y 直接存入 `tiltBasis`）。
     *   · 与旧 `rotation3D` 同理，`p.rot` 初始值清 0（滚转已折进投影基，避免双旋）；
     *     后续 rotationOverLifetime 仍以屏幕滚转叠加（2D 投影近似）。
     *   · 缺省 false / 速度为 0 ⇒ 完全不进入本段（旧工程逐位不变、不消耗 rng）。
     */
    if (sh && sh.enabled && sh.alignToDirection === true) {
      const vlenA = Math.sqrt(p.vx * p.vx + p.vy * p.vy + p.vz * p.vz);
      if (vlenA > 1e-9) {
        let lvx = p.vx / vlenA;
        let lvy = p.vy / vlenA;
        let lvz = p.vz / vlenA;
        if (this.hasNq) {
          const lv = quatRotate3(
            -this.nqx,
            -this.nqy,
            -this.nqz,
            this.nqw,
            lvx,
            lvy,
            lvz,
            ALIGN_SCRATCH
          );
          lvx = lv[0];
          lvy = lv[1];
          lvz = lv[2];
        } else if (c.nodeRotZ) {
          const nr = -c.nodeRotZ * DEG2RAD;
          const rl = rotVec(lvx, lvy, nr);
          lvx = rl.x;
          lvy = rl.y;
        }
        // local +Z = -velocity; local +Y = up projected perpendicular to Z
        const zx = -lvx;
        const zy = -lvy;
        const zz = -lvz;
        let yx = -zy * zx;
        let yy = 1 - zy * zy;
        let yz = -zy * zz;
        let yl = Math.sqrt(yx * yx + yy * yy + yz * yz);
        if (yl < 1e-6) {
          // forward parallel to up: deterministic fallback (probe not observed)
          yx = 0;
          yy = 0;
          yz = 1;
          yl = 1;
        }
        yx /= yl;
        yy /= yl;
        yz /= yl;
        const xx0 = yy * zz - yz * zy;
        const xy0 = yz * zx - yx * zz;
        const xz0 = yx * zy - yy * zx;
        // Unity startRotation positive rotates clockwise on screen => Rz(-startRotRaw)
        const theta = -startRotRaw;
        const ct = Math.cos(theta);
        const st = Math.sin(theta);
        let Xx = ct * xx0 + st * yx;
        let Xy = ct * xy0 + st * yy;
        let Xz = ct * xz0 + st * yz;
        let Yx = -st * xx0 + ct * yx;
        let Yy = -st * xy0 + ct * yy;
        let Yz = -st * xz0 + ct * yz;
        if (this.hasNq) {
          const wx = quatRotate3(
            this.nqx,
            this.nqy,
            this.nqz,
            this.nqw,
            Xx,
            Xy,
            Xz,
            ALIGN_SCRATCH
          );
          Xx = wx[0];
          Xy = wx[1];
          Xz = wx[2];
          const wy = quatRotate3(
            this.nqx,
            this.nqy,
            this.nqz,
            this.nqw,
            Yx,
            Yy,
            Yz,
            ALIGN_SCRATCH
          );
          Yx = wy[0];
          Yy = wy[1];
          Yz = wy[2];
        } else if (c.nodeRotZ) {
          const nr = c.nodeRotZ * DEG2RAD;
          const rx = rotVec(Xx, Xy, nr);
          const ry = rotVec(Yx, Yy, nr);
          Xx = rx.x;
          Xy = rx.y;
          Yx = ry.x;
          Yy = ry.y;
        }
        p.txx = Xx;
        p.txy = Xy;
        p.txz = Xz;
        p.tyx = Yx;
        p.tyy = Yy;
        p.tyz = Yz;
        p.tiltOn = true;
        p.rot = 0;
      }
    }
    // rateOverDistance 沿发射器帧内路径发射时的历史位置偏移（世界屏幕单位）
    if (spawnOffX !== 0 || spawnOffY !== 0) {
      p.x += spawnOffX;
      p.y += spawnOffY;
    }
    /**
     * P3 `PauseAndCatchup` 运动历史重放：世界空间下，补算期间出生的粒子应按
     * **历史发射器位置**而非当前（补算结束时）发射器位置定世界坐标。这里叠加的
     * 偏移 = 当前历史段终点相对最终发射器位置（已转回最终 mesh 本地坐标）。
     * 局部空间粒子跟随发射器，不需要该偏移。
     */
    if (this.catchupSpawnActive && this.simWorld) {
      p.x += this.catchupSpawnBaseX;
      p.y += this.catchupSpawnBaseY;
    }

    /**
     * ── InheritVelocity·Initial（P2）──
     *
     * 官方：`Initial` = 发射器速度只在**粒子出生那一刻**加一次，之后发射器怎么动都与它无关。
     * 公式（feng3d）：`velocity += multiplier(t=0) × emitterVelocity`。
     *
     * ★ 只有 `simulationSpace = World` 才生效（守卫已折进 `this.ivOn`）。
     * ★ `emitterVelocity` 已是**世界单位/秒**（由 config 直接给，见 config.type.ts）。
     */
    if (this.ivOn && this.ivMode === 0) {
      const mul = lifeMul(
        c.inheritVelocity!.curve ?? { mode: 0, a: 1, b: 1 },
        0,
        mixFor(p.vmix, MIX_INHERIT)
      );
      p.vx += mul * this.ivEvX;
      p.vy += mul * this.ivEvY;
    }
    /** 出生帧的渲染速度初值 = 当前出生速度（step 随后按实际位移刷新） */
    p.rvx = p.vx;
    p.rvy = p.vy;
    p.rvz = p.vz;

    /**
     * ── RotationModule（rotationOverLifetime）──
     *
     * ★★ 2026-12-17 修正：**旋转速度按归一化寿命逐帧求值**（在 step 4.5 的
     *   `lifeMul(c.rotationCurve, pr, p.vmix)` 里），不再在出生时用 `t=0` 采样一次当常量！
     *   旧实现 `p.spin = -lifeMul(c.rotationCurve, 0, p.vmix)` 把曲线冻结在首帧：
     *   S6 `hua01/hua02` 的 rotationCurve 是 `+2°/s → -2°/s`（整段寿命净转角 0、
     *   最大摆幅 10°），冻结后变成恒定 +2°/s ⇒ 20s 后累计 40°、花朵越转越斜，
     *   贴图自带的底部硬切边也被甩进画面（用户报「两个 hua 斜着且底部切得突兀」）。
     */

    /**
     * ── 丝带轨迹初始化（Unity 2022.3 实测，2026-12-23）──
     *
     * ① **有效寿命 = `trail.lifetime × 本粒子寿命`**：`TrailModule.lifetime` 是粒子
     *    寿命的倍率（`hudie` 0.1 × 12s = 1.2s；plife=2 ⇒ 0.2s；TwoConstants 也按
     *    各自抽到的寿命缩放）。旧实现当绝对秒数，整条丝带短了 12 倍。
     * ② **记点只受 `minVertexDistance` 约束**：每个模拟步位移 ≥ 该距离就记一点；
     *    =0 时只要位移非零每帧都记（悬停/低速段也持续记点，丝带在减速时不会饿死）。
     *    `maxPoints` 只是环形缓冲容量上限，不再用来反推抽稀步长。
     */
    if (this.trailOn) {
      p.trailStepX = p.x;
      p.trailStepY = p.y;
      const tv = c.trail!;
      p.trailLifeEff = Math.max(1e-4, this.trailLife * life);
      p.tstep = this.trailMinDist * s * u;
      /** 宽度与 `startSize` **同单位同缩放**（Unity：`sizeAffectsWidth=false` ⇒ 不被粒子尺寸乘） */
      p.thw = (spawnValue(tv.width, r) * s * u) / 2;
      p.lx = p.x;
      p.ly = p.y;
      p.trail = [{ x: p.x, y: p.y, t: this.systemTime, u: 0 }];
      p.trailHead = 0;
      p.trailCount = 1;
      /** P1：detach 前的最后渲染真值初值（buildGeometry 每帧覆盖） */
      p.trHw = this.trailSizeAffectsWidth ? p.thw * p.sizeLocalX : p.thw;
      p.trR = this.trailInheritColor ? p.sc[0] : 1;
      p.trG = this.trailInheritColor ? p.sc[1] : 1;
      p.trB = this.trailInheritColor ? p.sc[2] : 1;
      p.trA = this.trailInheritColor ? p.sc[3] : 1;
      p.trBaseA = 1;
    }

    /**
     * ★ 2026-12-17 复核（P2）：帧内发射的粒子若在**本帧末之前**已到期
     *   （出生帧剩余时间 `spawnAge >= life`），不得入列被渲染/模拟一帧。
     *   `update()` 的 dt 上限 1/3s、最短寿命 0.05s ⇒ 条件可达。
     *   §0 寿命结算发生在发射**之前**，不会回收本帧新生粒子，所以把关放在这里。
     *   仍然走完上面全部构造与随机抽签以保持 RNG 序列不变，只决定是否入列。
     */
    if (this.ringMode) {
      /**
       * P1 ring buffer：粒子永不由寿命自动回收（由 §0 的暂停/循环处理）；容量满时
       * **先替换最旧（FIFO）**，再入列。新粒子出生帧的剩余时间 `spawnAge` 也先按
       * 模式归一，避免出生帧拿 `pr > 1` 去采样曲线。
       */
      if (this.ringMode === 1 && p.age >= p.life) {
        p.age = p.life;
        /** 出生帧剩余时间已越界 ⇒ 直接按末态停住（不抢占一帧模拟） */
        p.ringPaused = true;
      } else if (this.ringMode === 2) {
        p.age = this.wrapRingAge(p.age, p.life);
      }
      const cap = Math.max(1, Math.floor(c.maxNumParticles || 1));
      if (this.particles.length >= cap) {
        const replaced = this.particles[0];
        if (replaced) {
          /** P5-b：ring-buffer 替换 = 移除 ⇒ 在 shift 前触发一次 death */
          this.triggerSubEmitters(
            replaced,
            'death',
            subBudget,
            subDepth,
            spawnAge
          );
          this.detachTrail(replaced, birthTime);
        }
        this.particles.shift();
      }
      this.particles.push(p);
      this.triggerSubEmitters(p, 'birth', subBudget, subDepth, spawnAge);
    } else if (p.age < p.life) {
      this.particles.push(p);
      this.triggerSubEmitters(p, 'birth', subBudget, subDepth, spawnAge);
    }
  }

  /**
   * P1 ring buffer LoopUntilReplaced 的寿命回绕：归一化 `u = age/life` 到达
   * `ringLoopY` 后按 `[ringLoopX, ringLoopY]` 循环（缺省 `[0,1]` = 整段寿命循环）。
   * 物理状态（位置/速度/自转）不重置 —— 与 Unity "粒子继续模拟、寿命进度循环" 口径一致。
   */
  private wrapRingAge(age: number, life: number): number {
    if (!(life > 0) || this.ringMode !== 2) {
      return age;
    }
    const y = this.ringLoopY;
    const x = this.ringLoopX;
    const span = y - x;
    if (span <= 1e-9) {
      return age;
    }
    const u = age / life;
    if (u < y) {
      return age;
    }
    return (x + modPos(u - y, span)) * life;
  }

  /**
   * P1 `dieWithParticles=false`：把即将移除粒子的轨迹点缓冲转成 detached 状态。
   *
   * 原生轨迹点（含 `t`）原样保留，不复制/不重排；再记录移除时刻作为冻结头端
   * （丝带收尾位置与年龄起点），以及粒子最后一帧的丝带颜色/半宽。后续由
   * `pruneDetachedTrails()` 按点龄淘汰、`buildGeometry()` 用同一套 alpha 曲线淡出。
   */
  private detachTrail(p: Particle, t: number): void {
    if (!this.trailOn || this.trailDieWithParticles || p.trailCount < 1) {
      return;
    }
    this.geometryDirty = true;
    this.detachedTrails.push({
      trail: p.trail,
      head: p.trailHead,
      count: p.trailCount,
      hx: p.x,
      hy: p.y,
      ht: t,
      tl:
        Number.isFinite(p.trailLifeEff) && p.trailLifeEff > 0
          ? p.trailLifeEff
          : this.trailLife,
      // 用最后一帧渲染真值（含 sizeAffectsWidth 的尺寸乘子；0 也是合法宽度，
      // 不能回退到基础 p.thw，否则尺寸曲线归零时 detached 丝带会复活成满宽）
      hw: p.trHw,
      cr: p.trR,
      cg: p.trG,
      cb: p.trB,
      ca: p.trA,
      baseA: p.trBaseA,
      rdw: p.trRdw,
      cmix: mixFor(p.vmix, MIX_TRAIL_COLOR),
      headU: -p.trailDist,
    });
    // 固定顶点缓冲上限：超出的最旧 detached 轨迹按 FIFO 丢弃（工程侧安全阀）
    if (this.detachedTrails.length > this.maxDetached) {
      this.detachedTrails.splice(
        0,
        this.detachedTrails.length - this.maxDetached
      );
    }
  }

  /** 淘汰 detached 轨迹中超过该粒子丝带有效寿命的点，并移除已完全过期的轨迹。 */
  private pruneDetachedTrails(now: number): void {
    if (this.detachedTrails.length === 0) {
      return;
    }
    const list = this.detachedTrails;
    const cap = this.trailMaxPts;
    let keep = 0;
    let changed = false;
    for (let i = 0; i < list.length; i++) {
      const d = list[i];
      const dl = Number.isFinite(d.tl) && d.tl > 0 ? d.tl : this.trailLife;
      const cut = now - dl;
      while (d.count > 0 && d.trail[d.head].t < cut) {
        d.head = (d.head + 1) % cap;
        d.count--;
        changed = true;
      }
      if (d.count <= 0 || d.ht < cut) {
        changed = true;
        continue;
      }
      list[keep++] = d;
    }
    if (keep !== list.length) {
      changed = true;
    }
    list.length = keep;
    if (changed) {
      this.geometryDirty = true;
    }
  }

  /**
   * 预热。
   *
   * Unity 的 prewarm 语义是"像已经播了一个 `lengthInSec` 那样开始"，但本套数据的
   * duration 只有 1.0 s，而 qiqiu 发射率 0.5/s、上限 7 颗 —— 1 秒连一颗都发不满，
   * 显然不是设计意图（游戏里一进来就有几颗气球在飘）。
   *
   * 所以这里改成**模拟到稳态**：固定步长跑到粒子数达到 maxNumParticles，
   * 或时间超过 min(30s, 2×最长寿命)。好处是确定性，且粒子的位置/速度都是
   * 真实演化出来的（不像"随机给个初始寿命"那样凭空造）。
   * ⚠️ 与 Unity 的确切 prewarm 实现有差异，如实标注。
   */
  private prewarm(): void {
    this.geometryDirty = true;
    const c = this.cfg;
    const cap = c.maxNumParticles;
    const maxLife = Math.max(
      // prewarm 只用来估"预演多久"，取上界即可 ⇒ mix = 1（落在 max 侧）
      lifeMul(c.startLifetime, 1, 1) || c.startLifetime.a,
      c.startLifetime.b || 0
    );
    const limit = Math.min(
      PREWARM_MAX_SEC,
      Math.max(2 * Math.max(1, maxLife), 2)
    );
    let t = 0;
    while (this.particles.length < cap && t < limit) {
      /**
       * P3：预热期间同样推进已触发的子发射器（每个 PREWARM_DT 重新发预算，
       * 与"多帧 update"同一口径）——否则带 subEmitters 的系统开场子粒子缺席。
       */
      const budget: SubEmitterBudget | undefined = this.subPools.length
        ? { remaining: SUB_EMITTER_SPAWN_BUDGET }
        : undefined;
      this.step(PREWARM_DT, budget, 0);
      if (budget) {
        this.updateActiveSubEmitters(PREWARM_DT, budget, 0);
      }
      t += PREWARM_DT;
    }
    // 预热只为"开场就有料"，不该把摩天轮提前转过去
    this.groupAngle = 0;
  }

  /* ── 每帧推进 ────────────────────────────────────────────────────────── */

  private step(dt: number, subBudget?: SubEmitterBudget, subDepth = 0): void {
    const c = this.cfg;
    const r = this.rng;

    /**
     * `autoplay: false` 且尚未被触发 ⇒ **整段不发**（连 `systemTime` 都不推进）。
     * 这样"第一次触发"一定从 t=0 开始，不会因为页面已经开了几分钟而错过 burst。
     * 缺省 `started = true` ⇒ 老 config 完全不受影响。
     */
    if (!this.started) {
      this.emitterMotionDx = 0;
      this.emitterMotionDy = 0;
      return;
    }
    /** 非零步长一定推进系统时间 / 粒子年龄（渲染输入变了） */
    if (dt !== 0) {
      this.geometryDirty = true;
    }
    const emDx = this.emitterMotionDx;
    const emDy = this.emitterMotionDy;
    this.emitterMotionDx = 0;
    this.emitterMotionDy = 0;

    // ── 0) 寿命结算（2026-10-25，TODO §1.7 D1）：先回收本帧到期的粒子，**再**发射 ──
    /**
     * Unity 同帧语义是「先回收死亡粒子、再发射」——burst-only + 循环 +
     * `lifetime ≥ cycleSec` 的系统（S6 hua01/hua02、S9 motianl/chexiang，
     * `maxNumParticles = 1` / 10）在周期边界上「旧粒子恰好死亡、新 burst 恰好触发」，
     * 两件事**必须同帧完成**。
     * 旧实现把结算放在发射之后：新 burst 到达时旧粒子还占着坑 ⇒ 重发被
     * `maxNumParticles` 拒绝 ⇒ 消失整整一个周期（游戏侧全程连续，见 S6 实录）。
     * S6 曾以「maxNumParticles +1」在生成器侧绕过，引擎修好后已撤（config 回资产值）。
     *
     * ⚠️ 只把结算挪前还不够（2026-12）：D1 初版同时丢掉了新生粒子出生帧的老化，
     *   使 `age` 比 `systemTime` 慢一帧 ⇒ 寿命边界到期晚于周期 burst，**依然空一个周期**
     *   （S9 三个粒子组每 1000 s 一起消失 ~0.98 s）。发射时刻现在精确到帧内
     *   （`spawnAge` / `Particle.simDt`），且年龄每帧由 `systemTime − birthTime` 重算
     *   （`Particle.birthTime`，同时消除长跑浮点漂移导致的 3000 s 边界错位）。
     *
     * ★ `nextSystemTime` 只算一次：寿命判定（本节）与发射窗口/`systemTime` 推进（下一节）
     *   必须看同一个数值。
     */
    const nextSystemTime = this.systemTime + dt;
    // 原地压缩（不每帧新建 settled 数组；审查 P2）
    const ps = this.particles;
    let keep = 0;
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i];
      const rawAge = nextSystemTime - p.birthTime;
      if (this.ringMode === 1) {
        /**
         * PauseUntilReplaced：寿命到点后钳在末态并保留（等待 FIFO 替换）。
         * 到达寿命的当帧 `ringPaused` 仍为 false ⇒ §4 再积分最后一次；
         * 之后每帧在这里/§4 跳过，位置/自转/曲线都停在 age=life。
         */
        p.age = rawAge >= p.life ? p.life : rawAge;
        ps[keep++] = p;
        continue;
      }
      if (this.ringMode === 2) {
        /** LoopUntilReplaced：寿命按 ringBufferLoopRange 回绕，永不自动消亡 */
        p.age = this.wrapRingAge(rawAge, p.life);
        ps[keep++] = p;
        continue;
      }
      p.age = rawAge;
      if (p.age >= p.life) {
        this.geometryDirty = true;
        /** P5-b：death 子发射器必须在粒子移除前触发（每颗粒子恰好一次） */
        const remainingDt = Math.max(
          0,
          Math.min(dt, nextSystemTime - (p.birthTime + p.life))
        );
        this.triggerSubEmitters(p, 'death', subBudget, subDepth, remainingDt);
        /** P1 `dieWithParticles=false`：先转移轨迹，再丢弃粒子 */
        this.detachTrail(p, p.birthTime + p.life);
        continue; // 消亡；Unity 里不会原地复活，等下一次发射
      }
      ps[keep++] = p;
    }
    ps.length = keep;
    /** P1：detached 轨迹按同一系统时钟自然过期（缺省 dieWithParticles=true 时列表恒空） */
    this.pruneDetachedTrails(nextSystemTime);

    // ── 1) 系统时间 + burst ──
    const prevSystemTime = this.systemTime;
    this.systemTime = nextSystemTime;
    const cycle = Math.max(0.01, c.cycleSec);
    /**
     * `startDelay`（直读自 typetree 顶层，与 `lengthInSec` 同级）：
     * 系统每周期延后 `delay` 秒才发射。本套只有 **star = 0.9 s** 非零 ——
     * 这正是"扫光消失时星星出现"的机制（saoguang 存活 [0,1.5]、star [0.9,2.9]，
     * 重叠 0.6 s 人眼读作"先后"）。
     *
     * 实现口径：把发射相关的系统时钟整体后移 `delay`（Unity 里 InitialModule 的
     * startDelay 就是"发射前先等这么久"）。只影响**发射**，不推进已有粒子。
     */
    const delay = this.startDelayVal;
    const emitTime = this.systemTime - delay;
    const prevEmitTime = prevSystemTime - delay;
    /**
     * ★★ `looping === false`（2026-10-14）：发射窗口收口到**第 0 个周期**
     *   `[delay, delay + cycle)` —— 与 Unity「Looping 关闭 ⇒ 播一个 duration 就停」一致。
     *   缺省 `true` ⇒ `lastCycle = Infinity`，走原逻辑、老 config 零影响。
     */
    const lastCycle = this.looping ? Infinity : 0;
    const prevCycle = Math.floor(prevEmitTime / cycle);
    const nowCycle = Math.min(Math.floor(emitTime / cycle), lastCycle);
    for (let cy = prevCycle; cy <= nowCycle; cy++) {
      if (emitTime < 0) {
        break; // 还在 startDelay 内，一次都不发
      }
      const base = cy * cycle;
      const lo = cy === prevCycle ? prevEmitTime - base : 0;
      const hi = emitTime - base;
      for (let bi = 0; bi < c.emission.bursts.length; bi++) {
        const b = c.emission.bursts[bi];
        if (b.time < lo || b.time > hi) {
          continue;
        }
        const key = cy + ':' + bi;
        if (this.burstFired[key]) {
          continue;
        }
        this.burstFired[key] = true;
        const n = Math.max(0, Math.round(spawnValue(b.count, r)));
        this.batchCount = n;
        /**
         * ★ 帧内发射时刻 = `delay + base + b.time`（emit 时钟里的 `base + b.time`）
         *   ⇒ 到本帧末尾的剩余时间 `emitTime − (base + b.time)`。
         *   钳进 `[0, dt]` 防浮点越界（边界帧上该值应当恰好落在 [0, dt] 内）。
         *   P1 ring buffer：满员时不拒发，由 spawn() 按 FIFO 替换最旧粒子。
         */
        const rem = Math.max(0, Math.min(dt, emitTime - (base + b.time)));
        for (let i = 0; i < n; i++) {
          if (!this.ringMode && this.particles.length >= c.maxNumParticles) {
            break;
          }
          this.emittedInBatch = i;
          this.spawn(rem, delay + base + b.time, subBudget, subDepth);
        }
      }
    }
    if (nowCycle > 64) {
      // 周期表不必无限增长
      const keep: { [key: string]: boolean } = {};
      Object.keys(this.burstFired).forEach((k) => {
        if (parseInt(k.split(':')[0], 10) > nowCycle - 4) {
          keep[k] = true;
        }
      });
      this.burstFired = keep;
    }

    // ── 2) 连续发射 rateOverTime ──
    // ★ 发射窗口与 burst 同一口径：`[startDelay, startDelay + cycle)`，
    //   `looping === false` 时还要 ≤ 第 0 个周期末尾（见上方 `lastCycle`）。
    //   ⚠️ 2026-12-17 复核（P2）：有效发射区间必须逐帧取**交集**
    //      `[prevEmitTime, emitTime] ∩ [0, emitLimit)`，不能只看帧末 emitTime：
    //      - `prevEmitTime < 0 < emitTime`（帧跨过 startDelay 终点）时，旧实现按
    //        整帧 `rate × dt` 计入，多算 delay 尚未结束的那一段；
    //      - `looping === false` 且帧跨过 cycle 终点时，旧实现因 `emitTime < cycle`
    //        为假把整帧关掉，漏掉 `[prevEmitTime, cycle)` 内仍有效的发射。
    //      本工程 `startDelay = 0` / `looping = true` 的系统走 fullFrame 快速路径，
    //      与旧实现逐位相同。
    const emitLimit = this.looping ? Infinity : cycle;
    const activeLo = Math.max(prevEmitTime, 0);
    const activeHi = Math.min(emitTime, emitLimit);
    const rate = lifeMul(c.emission.rateOverTime, 0);
    if (rate > 0 && activeHi > activeLo) {
      /**
       * ★ 连续发射同样发生在帧内：`accBefore` 是上一帧留下的"小数发射量"，
       *   本帧有效窗口内第 k 次跨过整数发射计数发生在
       *   `tCross = activeStart + (k − accBefore) / rate` 秒处
       *   （`activeStart` 是本帧有效窗口起点距帧起点的偏置；常规满帧为 0）。
       *   ⇒ 到帧末剩余 `dt − tCross`，作为新生粒子的初始年龄与出生帧模拟步长。
       */
      const fullFrame = prevEmitTime >= 0 && emitTime < emitLimit;
      const activeDt = fullFrame ? dt : activeHi - activeLo;
      const activeStart = activeLo - prevEmitTime;
      const accBefore = this.emitAcc;
      this.emitAcc += rate * activeDt;
      let emitted = 0;
      while (this.emitAcc >= 1) {
        this.emitAcc -= 1;
        emitted++;
        if (!this.ringMode && this.particles.length >= c.maxNumParticles) {
          this.emitAcc = 0;
          break;
        }
        this.batchCount = 1;
        this.emittedInBatch = 0;
        const tCross = activeStart + (emitted - accBefore) / rate;
        const rem = Math.max(0, Math.min(dt, dt - tCross));
        this.spawn(rem, prevSystemTime + tCross, subBudget, subDepth);
      }
    }

    // ── 2b) 按移动距离发射 rateOverDistance（2026-12-21 P2）──
    // 发射器本帧位移 emDx/emDy（世界单位）由 update() 传入；换算回 Unity/prefab
    // 距离 `dist / unitScale` 后乘曲线速率。粒子沿帧内移动路径插值出生位置与时刻
    // （Unity 2022.3 probe：匀速移动 1 单位、rate=2 时在路径中点/终点各发射一颗）。
    const roMM = c.emission.rateOverDistance;
    if (roMM && (emDx !== 0 || emDy !== 0)) {
      const distWorld = Math.hypot(emDx, emDy);
      const activeFrac =
        dt > 1e-12 ? Math.max(0, Math.min(1, (activeHi - activeLo) / dt)) : 0;
      // active start as fraction of the frame (delay crossing)
      const activeStartSec = activeLo - prevEmitTime;
      if (distWorld > 1e-12 && activeFrac > 0 && activeHi > activeLo) {
        const activeDistWorld = distWorld * activeFrac;
        const uVal = c.unitScale;
        const uDiv = uVal > 1e-9 ? uVal : 1;
        const activeDistU = activeDistWorld / uDiv;
        const rateD = spawnValue(roMM, r);
        if (rateD > 0) {
          const beforeAcc = this.emitDistAcc;
          this.emitDistAcc += rateD * activeDistU;
          let emittedD = 0;
          while (this.emitDistAcc >= 1) {
            this.emitDistAcc -= 1;
            emittedD++;
            if (!this.ringMode && this.particles.length >= c.maxNumParticles) {
              this.emitDistAcc = 0;
              break;
            }
            const xCross = (emittedD - beforeAcc) / rateD;
            const fActive =
              activeDistU > 1e-12
                ? Math.min(1, Math.max(0, xCross / activeDistU))
                : 0;
            const fFrame =
              dt > 1e-12
                ? Math.min(
                    1,
                    Math.max(
                      0,
                      (activeStartSec + fActive * (activeHi - activeLo)) / dt
                    )
                  )
                : 0;
            const rem = Math.max(0, Math.min(dt, dt * (1 - fFrame)));
            this.batchCount = 1;
            this.emittedInBatch = 0;
            this.spawn(
              rem,
              prevSystemTime + fFrame * dt,
              subBudget,
              subDepth,
              -(1 - fFrame) * emDx,
              -(1 - fFrame) * emDy
            );
          }
        }
      }
    }

    // ── 3) 整组自转（摩天轮轮毂）──
    if (c.groupRotation) {
      this.groupAngle += c.groupRotation.degPerSec * DEG2RAD * dt;
    }

    // ── 4) 逐粒子推进（模块顺序与 Unity 一致）──
    // （寿命结算已在第 0 步做完 ⇒ 这里只模拟活粒子，不再有消亡分支）
    const u = c.unitScale;
    const s = c.localScale;
    const nv = this.noiseVec;
    /**
     * `gravityModifierCurve` 的采样时间：**MainModule 曲线按系统归一化时间**采样，
     * 不是粒子 `age/life`。Unity 2022.3 实测（`D:/Unity/exp/pprobe/GravityProbe.cs`，
     * 2026-12-21）：Linear(0→1) 曲线、duration=1 时，startLifetime=2 与 10 的粒子在
     * t=0.5 的 vel.y 完全相同（−1.2753），与 ∫₀^0.5 −9.81·(t/1) dt 吻合；t=0.6 出生
     * 于 0.5s 的粒子在 0.6s 的 vel.y 也按系统时间 0.5→0.6 的曲线值累积。
     * 循环系统按 `cycleSec` 取模；非循环系统钳在 [0,1]（旧工程无该字段时不影响）。
     */
    const gravCycle = Math.max(0.01, c.cycleSec);
    const gravElapsed = Math.max(0, this.systemTime - delay) / gravCycle;
    const gravT = this.looping
      ? modPos(gravElapsed, 1)
      : Math.min(1, gravElapsed);
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      /**
       * P1 PauseUntilReplaced：已到寿命末态的粒子保持画面（不推进位置/自转/曲线），
       * 直到被新发射的粒子按 FIFO 替换。`p.age` 已在 §0 钳成 `p.life`。
       */
      if (this.ringMode === 1 && p.ringPaused) {
        continue;
      }
      const pr = p.age / p.life;
      /**
       * 本帧该粒子的模拟步长：出生帧 = 发射后剩余时间，之后 = 全局 `dt`
       * （读完立刻复位成 `dt`，故只会影响出生那一帧）。
       */
      const pdt = p.simDt;
      p.simDt = dt;
      /** 出生帧剩余步长（即使 dt=0 也可能非 0）会移动粒子 ⇒ 需要重建 */
      if (pdt !== 0) {
        this.geometryDirty = true;
      }

      /**
       * 4.1 VelocityModule：给粒子**额外**叠加一个速度（不并进 p.vx，
       *     否则每帧累加会变成加速）。曲线给出单位时间的位移量，scalar 是倍率。
       */
      let vvx = 0;
      let vvy = 0;
      let vvz = 0;
      if (c.velocity && c.velocity.enabled) {
        /**
         * `VelocityModule` 的 x/y/z 是**发射器本地坐标**下的速度（Simulation Space = Local）。
         *   · `nodeQuat` 路径：直接按节点世界四元数旋转 3D 本地速度再投到屏幕
         *     （本地 Y 指向深度时其屏幕分量为 0；本地 Z 在 `qiqiu`/`niao` 这类节点上
         *     落在屏幕内，之前被错误丢弃）；
         *   · 旧路径：按节点绕 Z 的旋角 `p.localRot` 旋转 x/y，z 只进入速度大小。
         * ★ P2：`space === 1`(World) ⇒ **不**做这个折算。
         */
        const lvx = lifeMulMix(c.velocity.x, pr, mixFor(p.vmix, MIX_VEL_X));
        const lvy = lifeMulMix(c.velocity.y, pr, mixFor(p.vmix, MIX_VEL_Y));
        const lvz = this.volZOn
          ? lifeMulMix(c.velocity.z!, pr, mixFor(p.vmix, MIX_VEL_Z))
          : 0;
        if (this.volWorld) {
          vvx = lvx * s * u;
          vvy = lvy * s * u;
          if (this.volZOn) {
            vvz = lvz * s * u;
          }
        } else if (this.hasNq) {
          const w = quatRotate3(
            this.nqx,
            this.nqy,
            this.nqz,
            this.nqw,
            lvx,
            lvy,
            lvz
          );
          vvx = w[0] * s * u;
          vvy = w[1] * s * u;
          vvz = w[2] * s * u;
        } else {
          const rv = rotVec(lvx * s * u, lvy * s * u, p.localRot);
          vvx = rv.x;
          vvy = rv.y;
          if (this.volZOn) {
            vvz = lvz * s * u;
          }
        }
      }

      /**
       * 4.2 NoiseModule：**速度增量**（"值越高，粒子移动得越快越远"）。
       * 采样坐标在系统本地未缩放空间：prefab 坐标先除回 localScale 再乘 frequency。
       * quality=High 是 3D 噪声 → z 取 0，用 x/y 分量（2D 场景即如此）。
       * damping=true → 有效强度 = strength × frequency。
       *
       * ★ P4 新增三件事（**全部缺省与 P4 之前逐位一致**，见 `_regress/74_`）：
       *   · `octaves > 1` ⇒ 势场叠层（`curl3` 逐层累加，每层步长随频率自适应）；
       *   · `scrollSpeed` ⇒ 采样点加"系统时间 × 速度"的偏移（Cocos 同式）；
       *   · `rotationAmount` ⇒ 用场里的 z 分量产生自转（度/秒），并把 z 写回
       *     `p.nzS` 供 `buildGeometry` 做 `sizeAmount` 的尺寸调制。
       */
      if (c.noise && c.noise.enabled) {
        const freq = c.noise.frequency;
        const q = freq / (s * u);
        /**
         * 采样坐标（**频率缩放前**的粒子本地空间）。`nzScrollOn === false` ⇒ 走下面那支
         * **原式**（`p.x × q`），连浮点结合顺序都不动 ⇒ 逐位等于 P4 之前。
         *
         * P3（2026-12-21）：`nodeQuat` 路径先按节点四元数逆变换把粒子世界坐标
         * (`p.x,p.y,p.z`) 转回**发射器本地 3D 坐标**再采样；算出的本地噪声向量再
         * 旋回世界三轴加到 `vx/vy/vz`（旧实现直接采样屏幕 p.x/p.y 并只加屏幕 x/y）。
         * 无 `nodeQuat` 时逐位走原路径。
         */
        let sx = 0;
        let sy = 0;
        let sz = 0;
        if (this.nzScrollOn) {
          /**
           * ★ 偏移加在**频率缩放之前**的粒子空间里（Cocos `getNoiseParticle`：
           *   `getNoise(point.z + accSpeed.x, …)`、`accSpeed = speed × 系统时间`）
           *   ⇒ 等价写法 `(粒子本地坐标 + 偏移) × frequency`。
           */
          const off =
            lifeMulMix(
              c.noise.scrollSpeed!,
              pr,
              mixFor(p.vmix, MIX_NOISE_SCROLL)
            ) * this.systemTime;
          if (this.hasNq) {
            const lw = quatRotate3(
              -this.nqx,
              -this.nqy,
              -this.nqz,
              this.nqw,
              p.x,
              p.y,
              p.z,
              NOISE_SCRATCH
            );
            sx = (lw[0] / (s * u) + off) * freq;
            sy = (lw[1] / (s * u) + off) * freq;
            sz = (lw[2] / (s * u) + off) * freq;
          } else {
            sx = (p.x / (s * u) + off) * freq;
            sy = (p.y / (s * u) + off) * freq;
            sz = off * freq;
          }
          curl3(
            sx,
            sy,
            sz,
            nv,
            this.nzOct,
            this.nzOctMul,
            this.nzOctScale,
            this.nzQuality
          );
        } else {
          if (this.hasNq) {
            const lw = quatRotate3(
              -this.nqx,
              -this.nqy,
              -this.nqz,
              this.nqw,
              p.x,
              p.y,
              p.z,
              NOISE_SCRATCH
            );
            sx = lw[0] * q;
            sy = lw[1] * q;
            sz = lw[2] * q;
          } else {
            sx = p.x * q;
            sy = p.y * q;
          }
          curl3(
            sx,
            sy,
            sz,
            nv,
            this.nzOct,
            this.nzOctMul,
            this.nzOctScale,
            this.nzQuality
          );
        }
        /**
         * P3 `remapEnabled`：Unity 2022.3 实测把每个轴的原始噪声分量 `n` 归一化为
         * `t=(n+1)/2` 后过 remap 曲线并**替换**该分量；未开启时逐位走原路径。
         */
        if (this.nzRemapOn) {
          const rmx = this.nzRemapX || NOISE_REMAP_IDENTITY;
          const rmy = this.nzSep ? this.nzRemapY || rmx : rmx;
          const rmz = this.nzSep ? this.nzRemapZ || rmx : rmx;
          nv.set(
            remapNoiseComponent(nv.x, rmx),
            remapNoiseComponent(nv.y, rmy),
            remapNoiseComponent(nv.z, rmz)
          );
        }
        if (this.hasNq) {
          /**
           * 本地噪声向量 → 世界向量：`separateAxes` 的强度按本地轴逐轴乘；
           * 非分轴时三轴共用 `nzEffX`（与旧 2D 路径相同强度口径）。
           */
          const k = c.noise.positionAmount * c.noise.gain * s * u * pdt;
          const lfx = nv.x * this.nzEffX;
          const lfy = nv.y * (this.nzSep ? this.nzEffY : this.nzEffX);
          const lfz = nv.z * (this.nzSep ? this.nzEffZ : this.nzEffX);
          const w = quatRotate3(
            this.nqx,
            this.nqy,
            this.nqz,
            this.nqw,
            lfx,
            lfy,
            lfz,
            NOISE_SCRATCH
          );
          p.vx += w[0] * k;
          p.vy += w[1] * k;
          p.vz += w[2] * k;
        } else if (this.nzSep) {
          /** `separateAxes`：官方 *"Control the strength … independently on each axis."* */
          const k = c.noise.positionAmount * c.noise.gain * s * u * pdt;
          p.vx += nv.x * this.nzEffX * k;
          p.vy += nv.y * this.nzEffY * k;
        } else {
          /** 缺省支：**与 P4 之前一字不差**（`nzEffX` 此时恰等于原来的 `eff`） */
          const acc =
            this.nzEffX * c.noise.positionAmount * c.noise.gain * s * u * pdt;
          p.vx += nv.x * acc;
          p.vy += nv.y * acc;
        }
        /**
         * `rotationAmount`（官方手册逐字 *"A multiplier to control how much the noise
         * affects particle rotations, **in degrees per second**."*）。
         * 取值源 = curl 场的 **z 分量**（2D 渲染本就丢弃它，不与可见位移相关）；
         * 取负号：与 `rotationCurve` / `rotationBySpeed` 同一个"屏幕自转反号"口径。
         */
        if (this.nzRotOn) {
          p.nzRot = nv.z;
          const rAmt = lifeMulMix(
            c.noise.rotationAmount!,
            pr,
            mixFor(p.vmix, MIX_NOISE_ROT)
          );
          const rotEff = this.hasNq
            ? this.nzSep
              ? this.nzEffZ
              : this.nzEffX
            : this.nzEffX;
          p.rot -= nv.z * rotEff * rAmt * DEG2RAD * pdt;
        }
        /**
         * `sizeAmount` 的调制源 = **第 4 路标量场**（见 `noiseScalar`）。
         * ★ 只有真的要调制尺寸时才多花这 1 次 Perlin 采样。
         */
        if (this.nzSizeOn) {
          p.nzS = noiseScalar(
            sx,
            sy,
            sz,
            this.nzOct,
            this.nzOctMul,
            this.nzOctScale,
            this.nzQuality
          );
          if (this.nzRemapOn) {
            p.nzS = remapNoiseComponent(
              p.nzS,
              this.nzRemapX || NOISE_REMAP_IDENTITY
            );
          }
        }
      }

      /**
       * 4.25 GravityModifier（`InitialModule.gravityModifier`）。
       *
       * Unity 语义 = 缩放 `Physics.gravity`（默认 (0, −9.81, 0)）。★ Unity 2022.3 实测：
       * scalingMode=Hierarchy 下世界加速度**不乘 localScale**（scale=1 与 30 位移相同），
       * 只有 unitScale 换算 —— 公式见构造函数 `gravAccY`。
       * 本工程 S6 `huaban (1)` / `fx_touch2_huaban_1`(0.05)、`fx_touch2_huaban_2`(0.4)、
       * `fx_chat_lizi_san`(0.125) 启用；旧实现多乘 localScale（30）= 重力强 30 倍。
       * 用半隐式欧拉（先累速度、再积分位置），与 Unity 内部的积分顺序一致。
       * ★ `gravAccY === 0` ⇒ 整段短路，其余系统逐位不变。
       */
      if (this.gravCurve) {
        /**
         * P0（2026-12-21）：`InitialModule.gravityModifier` 的 MinMaxCurve 形态。
         * Unity 实测（GravityProbe.cs）：`gravityModifier` 属 MainModule，mode1/2 曲线
         * 按**系统归一化时间** `gravT = systemTime / cycleSec` 逐帧求值（不是粒子
         * `pr = age/life`）；mode2/3 的逐粒子固定随机系数用 `MIX_GRAVITY`。再乘
         * `−9.81 × unitScale`（与常量路径同一世界单位口径，不乘 localScale）。
         */
        const gm = lifeMulMix(
          this.gravCurve,
          gravT,
          mixFor(p.vmix, MIX_GRAVITY)
        );
        if (Number.isFinite(gm) && gm !== 0) {
          p.gvy += gm * this.gravCurveScale * pdt;
        }
      } else if (this.gravAccY !== 0) {
        p.gvy += this.gravAccY * pdt;
      }

      /**
       * 4.26 ForceModule（Force over Lifetime，P2）—— **加速度**（官方："Particles can be
       * accelerated by forces"），质量按 1 处理 ⇒ `Δv = a·dt`，与重力同为半隐式欧拉。
       *
       * 折算：`× localScale × unitScale`（`scalingMode = Hierarchy`，与 `velocity` 同口径）；
       * `space = Local`（缺省）⇒ 再按节点旋角 `p.localRot` 转到世界。
       * ★ `enabled: false` / 字段缺省 ⇒ 整段短路。
       */
      if (this.folOn) {
        const fo = c.force!;
        const fax = lifeMulMix(fo.x, pr, mixFor(p.vmix, MIX_FORCE_X)) * s * u;
        const fay = lifeMulMix(fo.y, pr, mixFor(p.vmix, MIX_FORCE_Y)) * s * u;
        const faz = fo.z
          ? lifeMulMix(fo.z, pr, mixFor(p.vmix, MIX_FORCE_Z)) * s * u
          : 0;
        if (this.folWorld) {
          p.vx += fax * pdt;
          p.vy += fay * pdt;
          if (fo.z) p.vz += faz * pdt;
        } else if (this.hasNq) {
          const wf = quatRotate3(
            this.nqx,
            this.nqy,
            this.nqz,
            this.nqw,
            fax,
            fay,
            faz
          );
          p.vx += wf[0] * pdt;
          p.vy += wf[1] * pdt;
          p.vz += wf[2] * pdt;
        } else {
          const rf = rotVec(fax, fay, p.localRot);
          p.vx += rf.x * pdt;
          p.vy += rf.y * pdt;
          if (fo.z) p.vz += faz * pdt;
        }
      }

      /**
       * 4.4 ClampVelocityModule（Limit Velocity Over Lifetime）——**在积分之前**对
       * 「本帧总速度」做钳制。
       *
       * ★★ Unity 2022.3 实测语义（`ParticleProbe`/`ParticleProbe2/3`）：
       *   1. 钳制对象是 **总速度**：包含 Initial 速度、VelocityOverLifetime 增量、
       *      Force/重力（`gravity+limit` 实测最终 |v|=limit；VOL x=10 + limit=1 时
       *      位移 ≈ 1·t，`Particle.velocity` 报 −9 = 1−10）。旧实现只缩放 `p.vx/vy`
       *      （忽略 `vvx/vvy/gvy` 与 z），S9 `niao` 的 VOL x 曲线 (±66) 与 S6 花瓣的
       *      VOL x/y 完全绕过了限速。
       *   2. `dampen` 的**精确收敛公式**：每秒 `rate = −30·ln(1−dampen)`，即每步
       *      `(1−dampen)^(30·dt)`（实测 dampen=0.01/0.03/0.1/0.3/0.5 在 t=0.05..1s
       *      全部精确吻合）。旧实现 `exp(−60·dampen·dt)` 在 dampen=0.03 时快约 2 倍、
       *      在 dampen=0.3 时快约 20 倍。
       *   3. `ColorBySpeed` / `SizeBySpeed` / `RotationBySpeed` 看到的是**钳制后**的速度
       *      （实测 ColorBySpeed limit 开/关 alpha 255→26）⇒ `p.spd` 必须在钳制之后算。
       *   4. `multiplyDragByParticleSize/Velocity` 在本工程数据（`drag=0`）下经 Unity
       *      实测**无效果**（size 0.1/1/4、v0 5/20 结果逐位相同）⇒ 保持忽略。
       *
       * ⚠️ 把钳制挪到积分之前会改变有 clamp 系统的首帧位移（与 Unity 一致：Unity 的
       *   Limit Velocity 在 Velocity over Lifetime 之后、位置积分之前执行）。
       */
      let tx = p.vx + vvx;
      let ty = p.vy + vvy + p.gvy;
      let tz = p.vz + vvz;
      /** Speed Modifier（Velocity over Lifetime 的完整曲线）：逐帧倍率乘在本帧速度上；
       *  曲线恢复后粒子按原持久速度继续（与 Unity 实测蝴蝶中段悬停、末段复飞一致）。 */
      const speedMul = this.velSpeedCurve
        ? lifeMulMix(this.velSpeedCurve, pr, mixFor(p.vmix, MIX_VEL_SPEED_MOD))
        : 1;
      if (this.velSpeedCurve && Number.isFinite(speedMul)) {
        tx *= speedMul;
        ty *= speedMul;
        tz *= speedMul;
      }
      if (
        c.clamp.enabled &&
        Number.isFinite(p.clampLimit) &&
        p.clampLimit >= 0
      ) {
        const sp = Math.sqrt(tx * tx + ty * ty + tz * tz);
        if (sp > p.clampLimit && sp > 1e-6) {
          const damp = Math.min(1, Math.max(0, c.clamp.dampen));
          const keep = Math.pow(1 - damp, 30 * pdt);
          const newSp = p.clampLimit + (sp - p.clampLimit) * keep;
          const f = newSp / sp;
          tx *= f;
          ty *= f;
          tz *= f;
          // 把钳制结果回写为「持久速度」（保留 vv/gvy 分解，使下帧总速度仍一致）
          p.vx = tx - vvx;
          p.vy = ty - vvy - p.gvy;
          p.vz = tz - vvz;
        }
      }

      /** 4.27 本帧总速度大小（P2；**钳制之后**，供三个 by-speed 模块取 `rate`） */
      p.spd = Math.sqrt(tx * tx + ty * ty + tz * tz);

      // 4.3 积分位置：先改速度、再积分（与 Unity 的模块顺序一致）
      /** 渲染速度基准：本帧全部位置变化（线性速度、radial/orbital、inherit）结束后再算 */
      const stepX0 = p.x;
      const stepY0 = p.y;
      const stepZ0 = p.z;
      p.x += tx * pdt;
      p.y += ty * pdt;
      p.z += tz * pdt;

      /**
       * 4.28 轨道 / 径向（P2，`VelocityModule.orbitalX/Y/Z` + `radial` + `orbitalOffset*`）。
       *
       * 依据：Unity 手册 *"Orbital X, Y, Z — Orbital velocity of particles around the X, Y
       * and Z axes"* / *"Offset — The position of the center of orbit"* / *"Radial — Radial
       * velocity of particles away from/towards the center position"*；
       * 具体算法（**旋转的是位置、且绕 offset 中心**）照 galacean `ParticleFeedback.shader`
       * PR #3049 的 `rotationByEuler(rel, orbital·dt)` 与 `rel += normalize(rel)·radial·dt`。
       *
       * ⚠️ 已知分歧（如实标注，暂未采纳）：galacean 经 review 后把 gravity / FOL / drag /
       *    noise 的位移**排除**在轨道旋转之外（只转"startVelocity + VOL linear"那一份），
       *   理由是那些是独立的世界/外场力、不该被这一帧的公转扫着转。
       *   本实现**整段位置一起绕中心转**（更简单自洽）。两者只在"轨道与外力同时非零"时
       *   才有差别，本工程现有产物 orbital / radial 全为 0 ⇒ 当前无观感差异。
       */
      if (this.orbOn || this.radOn) {
        let rx = p.x - this.orbOx;
        let ry = p.y - this.orbOy;
        let rz = p.z - this.orbOz;
        // Unity VelocityModule 的 x/y/z 与 orbital 轴都在模块的 space 里；Local
        // 系统会随节点四元数旋转。引擎粒子坐标存的是世界轴，所以 Local + nodeQuat
        // 时必须先逆旋到本地轴做轨道旋转，再旋回世界（hudie 蝴蝶绕本地 X 翻转）。
        const orbitalLocal = this.orbOn && this.hasNq && !this.volWorld;
        if (orbitalLocal) {
          const l = quatRotate3(
            -this.nqx,
            -this.nqy,
            -this.nqz,
            this.nqw,
            rx,
            ry,
            rz
          );
          rx = l[0];
          ry = l[1];
          rz = l[2];
        }
        if (this.radOn) {
          const L = Math.sqrt(rx * rx + ry * ry + rz * rz);
          if (L > 1e-5) {
            const k =
              (lifeMulMix(c.velocity!.radial!, pr, mixFor(p.vmix, MIX_RADIAL)) *
                s *
                u *
                pdt *
                (Number.isFinite(speedMul) ? speedMul : 1)) /
              L;
            rx += rx * k;
            ry += ry * k;
            rz += rz * k;
          }
        }
        if (this.orbOn) {
          const vo = c.velocity!;
          const orbMul = (Number.isFinite(speedMul) ? speedMul : 1) * pdt;
          const w = rotEuler3(
            rx,
            ry,
            rz,
            vo.orbitalX
              ? lifeMulMix(vo.orbitalX, pr, mixFor(p.vmix, MIX_ORBITAL_X)) *
                  orbMul
              : 0,
            vo.orbitalY
              ? lifeMulMix(vo.orbitalY, pr, mixFor(p.vmix, MIX_ORBITAL_Y)) *
                  orbMul
              : 0,
            vo.orbitalZ
              ? lifeMulMix(vo.orbitalZ, pr, mixFor(p.vmix, MIX_ORBITAL_Z)) *
                  orbMul
              : 0
          );
          rx = w[0];
          ry = w[1];
          rz = w[2];
        }
        if (orbitalLocal) {
          const w = quatRotate3(
            this.nqx,
            this.nqy,
            this.nqz,
            this.nqw,
            rx,
            ry,
            rz
          );
          rx = w[0];
          ry = w[1];
          rz = w[2];
        }
        p.x = this.orbOx + rx;
        p.y = this.orbOy + ry;
        p.z = this.orbOz + rz;
      }

      /**
       * 4.29 InheritVelocity·Current（P2）：`Current` = 每帧把**发射器本帧的位移**
       * 按倍率加给粒子（官方："if the emitter slows down, all particles will also slow
       * down"）。`emitterVelocity` 是世界单位/秒 ⇒ 乘 `dt` 得本帧位移。
       */
      if (this.ivOn && this.ivMode === 1) {
        const mul = lifeMul(
          c.inheritVelocity!.curve ?? { mode: 0, a: 1, b: 1 },
          pr,
          mixFor(p.vmix, MIX_INHERIT)
        );
        p.x += mul * this.ivEvX * pdt;
        p.y += mul * this.ivEvY * pdt;
      }
      /**
       * 渲染用速度 = 本帧实际位移 / 步长（含 VelocityModule 线性 / radial / orbital、
       * 重力/force 与 InheritVelocity·Current）。Unity 2022.3 实测：Stretched Billboard
       * 按该速度对齐 U 轴并计算 `|v|·velocityScale`；Colcher_S3 `fx_touch1_hudie`
       * 的 `startSpeed=0`，运动全部来自 radial/orbital，旧实现只看出生速度会让所有
       * 蝴蝶退化成同一朝向。`pdt = 0`（冻结/同帧出生无剩余步长）保留上一次值。
       */
      if (pdt > 1e-12) {
        p.rvx = (p.x - stepX0) / pdt;
        p.rvy = (p.y - stepY0) / pdt;
        p.rvz = (p.z - stepZ0) / pdt;
      }

      /**
       * 4.5 自旋 = `rotationOverLifetime`（**按当前归一化寿命采样曲线**）**+**
       *     `rotationBySpeed`（P2，每帧按当前速度取）。两者都是**弧度/秒**，直接相加。
       *
       * ★★ `rotationCurve` 是 **Rotation over Lifetime**：横轴 = `age/life`，纵轴 = 角速度
       *   （弧度/秒）⇒ 必须每帧按 `pr` 求值再积分，不能出生时只采样一次当常量。
       *   旧实现把 S6 `hua01/hua02` 的 `+2°/s→−2°/s` 曲线冻结在 t=0，整段寿命恒定
       *   `+2°/s` 累积到 40°，花朵斜转且贴图底部硬切边甩进画面；逐帧求值后净转角归 0、
       *   最大摆幅 10°，切边留在画外。
       * ★★ `rotationBySpeed` 同样**取负号**：与 `rotationCurve` 同一个口径 ——
       *   Unity 的粒子自转角在屏幕上反号（见 `spawn()` 里 `rotDeg` 处 2026-10-13 的说明）。
       * ⚠️ 序列化里主曲线 `curve` 是 **z 轴**（`x`/`y` 是另外两轴，2D 下用不上）
       *   —— 默认常量 0.7854 = π/4 与 feng3d 的默认值逐位吻合，互为佐证。
       */
      let spin = c.rotationEnabled
        ? -lifeMul(c.rotationCurve, pr, mixFor(p.vmix, MIX_ROT))
        : 0;
      if (this.rbsOn) {
        spin -= lifeMulMix(
          c.rotationBySpeed!.curve,
          speedRate(p.spd, this.rbsR0, this.rbsR1),
          mixFor(p.vmix, MIX_ROT_BY_SPEED)
        );
      }
      if (spin !== 0) {
        p.rot += spin * pdt;
      }
      /**
       * P1：Rotation over Lifetime `separateAxes` 的 X/Y 轴角速度（弧度/秒）。
       * 2D 渲染没有透视相机，这里把本地 X/Y 轴按相机 X/Y 轴做 3D 旋转并正交投影
       * （与 `rotation3D` 初始朝向同一口径）；Z 轴仍走上方的 `spin` 屏幕滚转。
       * 只对显式 `rotationSeparateAxes=true` + `rotationCurveX/Y` 的配置生效 ⇒
       * 旧 config 不进入本段。角度符号采用相机右手系（+X/+Y 正方向旋转）。
       */
      if (this.rotSepX || this.rotSepY) {
        const wx = this.rotSepX
          ? lifeMulMix(this.rotSepX, pr, mixFor(p.vmix, MIX_ROT_X))
          : 0;
        const wy = this.rotSepY
          ? lifeMulMix(this.rotSepY, pr, mixFor(p.vmix, MIX_ROT_Y))
          : 0;
        // Unity RotationOverLifetime.separateAxes 是绕粒子本地 X/Y 轴的欧拉角增量；
        // Mesh + RenderAlignment=Velocity 的最终朝向按 `Ry(ey)·Rx(ex)·Rz(ez)` 复合，
        // 必须先累计角度，不能像旧 2D 投影那样逐帧左乘到 tiltBasis 列上。
        p.eulerX += wx * pdt;
        p.eulerY += wy * pdt;
        if (c.rotationEnabled && c.rotationSeparateAxes === true) {
          p.eulerZ +=
            lifeMul(c.rotationCurve, pr, mixFor(p.vmix, MIX_ROT)) * pdt;
        }
        if (wx) {
          const a = wx * pdt;
          const ca = Math.cos(a);
          const sa = Math.sin(a);
          let ny = p.txy * ca - p.txz * sa;
          let nz = p.txy * sa + p.txz * ca;
          p.txy = ny;
          p.txz = nz;
          ny = p.tyy * ca - p.tyz * sa;
          nz = p.tyy * sa + p.tyz * ca;
          p.tyy = ny;
          p.tyz = nz;
        }
        if (wy) {
          const a = wy * pdt;
          const ca = Math.cos(a);
          const sa = Math.sin(a);
          let nx = p.txx * ca + p.txz * sa;
          let nz = -p.txx * sa + p.txz * ca;
          p.txx = nx;
          p.txz = nz;
          nx = p.tyx * ca + p.tyz * sa;
          nz = -p.tyx * sa + p.tyz * ca;
          p.tyx = nx;
          p.tyz = nz;
        }
      }

      /**
       * 4.6 丝带轨迹：在**位置积分之后**记点（记的是粒子真实走过的地方）。
       *
       * · 记点判据 = 本帧位移 ≥ `minVertexDistance`（Unity 实测：每模拟步检查一次；
       *   `minVertexDistance=0` 时位移非零即记 → 悬停/低速段也持续记点）；
       * · 淘汰判据 = 点龄 > `p.trailLifeEff`（= `trail.lifetime × 粒子寿命`）。
       *   这是"丝带有多长"的决定因素（旧实现误当绝对秒数，导致 hudie 短 12 倍）；
       * · 头端**不**记在这里：渲染时取粒子当前坐标（见 `buildGeometry`）。
       */
      if (this.trailOn) {
        const stepDx = p.x - p.trailStepX;
        const stepDy = p.y - p.trailStepY;
        const stepLen = Math.hypot(stepDx, stepDy);
        if (stepLen > 0) {
          p.trailDist += stepLen;
          p.trailStepX = p.x;
          p.trailStepY = p.y;
        }
        const tp = p.trail;
        const cap = this.trailMaxPts;
        const dx = p.x - p.lx;
        const dy = p.y - p.ly;
        const d2 = dx * dx + dy * dy;
        if (d2 > 1e-12 && d2 >= p.tstep * p.tstep) {
          // 环形缓冲写入：满时覆盖最旧槽（不 unshift/搬移、不每点 new 对象）
          let slot: number;
          if (p.trailCount < cap) {
            slot = (p.trailHead + p.trailCount) % cap;
            p.trailCount++;
          } else {
            slot = p.trailHead;
            p.trailHead = (p.trailHead + 1) % cap;
          }
          const q = tp[slot];
          if (q) {
            q.x = p.x;
            q.y = p.y;
            q.t = this.systemTime;
            q.u = -p.trailDist;
          } else {
            tp[slot] = {
              x: p.x,
              y: p.y,
              t: this.systemTime,
              u: -p.trailDist,
            };
          }
          p.lx = p.x;
          p.ly = p.y;
        }
        const cut = this.systemTime - p.trailLifeEff;
        while (p.trailCount > 0 && tp[p.trailHead].t < cut) {
          p.trailHead = (p.trailHead + 1) % cap;
          p.trailCount--;
        }
      }
      /**
       * P1 PauseUntilReplaced：本帧刚到达寿命末态的粒子做完这次（末段）积分后，
       * 下一帧起由 `ringPaused` 跳过全部模块。
       */
      if (this.ringMode === 1 && p.age >= p.life) {
        p.ringPaused = true;
      }
    }
  }

  /**
   * P2：把发射器本帧平移 `(dx,dy)` 施加到世界坐标语义上。
   *   · Local simulation：粒子局部坐标不变（世界位置跟随发射器移动）；
   *   · World simulation：粒子局部坐标反向平移，保持世界定点；
   *   · Trail：`worldSpace=true` 或 `simulationSpace=world` 时轨迹点（含 detached）
   *     反向平移，否则随发射器移动（与 Unity 的 Simulation Space / Trail worldSpace
   *     口径一致）。
   */
  private applyEmitterMotion(dx: number, dy: number): void {
    if (!dx && !dy) {
      return;
    }
    this.geometryDirty = true;
    if (this.simWorld) {
      const ps = this.particles;
      for (let i = 0; i < ps.length; i++) {
        const p = ps[i];
        p.x -= dx;
        p.y -= dy;
        p.lx -= dx;
        p.ly -= dy;
        p.trailStepX -= dx;
        p.trailStepY -= dy;
      }
    }
    if (this.trailOn && (this.simWorld || this.trailWorldSpace)) {
      const shiftTrail = (
        tr: Array<{ x: number; y: number; t: number; u?: number }>,
        count: number,
        head: number
      ) => {
        if (!tr.length) return;
        for (let i = 0; i < tr.length; i++) {
          const q = tr[i];
          if (q) {
            q.x -= dx;
            q.y -= dy;
          }
        }
        void count;
        void head;
      };
      const ps = this.particles;
      for (let i = 0; i < ps.length; i++) {
        const p = ps[i];
        shiftTrail(p.trail, p.trailCount, p.trailHead);
      }
      for (let i = 0; i < this.detachedTrails.length; i++) {
        const d = this.detachedTrails[i];
        shiftTrail(d.trail, d.count, d.head);
        d.hx -= dx;
        d.hy -= dy;
      }
    }
  }

  /**
   * P3：完整 2D 仿射补偿（`mesh.position` + `mesh.quaternion` + `mesh.scale`）。
   * 与旧 `applyEmitterMotion` 同语义：只有 `simWorld` 的粒子坐标/速度与
   * `trail.worldSpace`（含 detached）轨迹点保持世界定点；Local 粒子不动。
   */
  private applyEmitterMotionAffine(oldM: EmitterMat2, newM: EmitterMat2): void {
    this.geometryDirty = true;
    const D = emitterDeltaAffine(oldM, newM);
    const tf = (obj: { x: number; y: number }): void => {
      const [nx, ny] = applyAffine2(
        D.a,
        D.b,
        D.c,
        D.d,
        D.bx,
        D.by,
        obj.x,
        obj.y
      );
      obj.x = nx;
      obj.y = ny;
    };
    const tv = (obj: { vx: number; vy: number }): void => {
      const nx = D.a * obj.vx + D.b * obj.vy;
      const ny = D.c * obj.vx + D.d * obj.vy;
      obj.vx = nx;
      obj.vy = ny;
    };
    if (this.simWorld) {
      const ps = this.particles;
      for (let i = 0; i < ps.length; i++) {
        const p = ps[i];
        tf(p);
        tv(p);
        const nlx = D.a * p.lx + D.b * p.ly + D.bx;
        const nly = D.c * p.lx + D.d * p.ly + D.by;
        p.lx = nlx;
        p.ly = nly;
        const ntsx = D.a * p.trailStepX + D.b * p.trailStepY + D.bx;
        const ntsy = D.c * p.trailStepX + D.d * p.trailStepY + D.by;
        p.trailStepX = ntsx;
        p.trailStepY = ntsy;
      }
    }
    if (this.trailOn && (this.simWorld || this.trailWorldSpace)) {
      const shiftTrail = (
        tr: Array<{ x: number; y: number; t: number; u?: number }>
      ) => {
        for (let i = 0; i < tr.length; i++) {
          if (tr[i]) tf(tr[i]);
        }
      };
      const ps = this.particles;
      for (let i = 0; i < ps.length; i++) {
        shiftTrail(ps[i].trail);
      }
      for (let i = 0; i < this.detachedTrails.length; i++) {
        const d = this.detachedTrails[i];
        shiftTrail(d.trail);
        const [dhx, dhy] = applyAffine2(
          D.a,
          D.b,
          D.c,
          D.d,
          D.bx,
          D.by,
          d.hx,
          d.hy
        );
        d.hx = dhx;
        d.hy = dhy;
      }
    }
  }

  private resetCullHistory(): void {
    this.cullHist = [];
    this.cullHistDur = 0;
    this.catchupSpawnActive = false;
    this.catchupSpawnBaseX = 0;
    this.catchupSpawnBaseY = 0;
  }

  /** P2：Automatic(0) 按 Unity 官方语义：looping ⇒ Pause，one-shot ⇒ AlwaysSimulate。 */
  private effectiveCullingMode(): number {
    if (this.cullingMode !== 0) {
      return this.cullingMode;
    }
    return this.looping ? 2 : 3;
  }

  /**
   * P2：当前发射器系统是否在相机视口内（离屏剔除判定）。
   * 优先 `initScene.visibleRectAtZ(z)`（与适配层同一份当前可见范围）；没有时
   * 退回 `Scene.camera` 视锥；两者都没有（纯 ts-node 单测）⇒ 视为可见。
   */
  private isVisible(): boolean {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const includeBox = (
      cx: number,
      cy: number,
      hw: number,
      hh: number
    ): void => {
      if (cx - hw < minX) minX = cx - hw;
      if (cx + hw > maxX) maxX = cx + hw;
      if (cy - hh < minY) minY = cy - hh;
      if (cy + hh > maxY) maxY = cy + hh;
    };
    const mx = this.mesh.position.x;
    const my = this.mesh.position.y;
    // Include the emitter shape/origin even when particles exist: a system anchored
    // in view must keep emitting even if its current particles have flown offscreen.
    includeBox(mx, my, this.shapeExtX, this.shapeExtY);
    if (this.particles.length) {
      for (let i = 0; i < this.particles.length; i++) {
        const p = this.particles[i];
        const hw = Math.max(
          Math.abs(p.sizeX) * 0.5,
          this.trailOn ? Math.abs(p.thw) : 0
        );
        const hh = Math.max(Math.abs(p.sizeY) * 0.5, hw);
        includeBox(mx + p.x, my + p.y, hw, hh);
        if (this.trailOn) {
          for (let k = 0; k < p.trail.length; k++) {
            const q = p.trail[k];
            if (q) includeBox(mx + q.x, my + q.y, hw, hh);
          }
        }
      }
    }
    if (this.trailOn && this.detachedTrails.length) {
      for (let i = 0; i < this.detachedTrails.length; i++) {
        const d = this.detachedTrails[i];
        const hw = Math.abs(d.hw);
        includeBox(mx + d.hx, my + d.hy, hw, hw);
        for (let k = 0; k < d.trail.length; k++) {
          const q = d.trail[k];
          if (q) includeBox(mx + q.x, my + q.y, hw, hw);
        }
      }
    }
    if (!isFinite(minX)) {
      // 空系统：用发射器位置 + 形状包围盒估计
      includeBox(mx, my, this.shapeExtX, this.shapeExtY);
    }
    if (!isFinite(minX)) {
      return true;
    }
    const z = this.mesh.position.z;
    try {
      const rect = Scene.visibleRectAtZ(z);
      if (
        rect &&
        isFinite(rect.left) &&
        isFinite(rect.right) &&
        isFinite(rect.bottom) &&
        isFinite(rect.top) &&
        rect.right > rect.left &&
        rect.top > rect.bottom
      ) {
        return (
          maxX >= rect.left &&
          minX <= rect.right &&
          maxY >= rect.bottom &&
          minY <= rect.top
        );
      }
    } catch (_e) {
      /* fall through to camera */
    }
    const cam = Scene.camera;
    if (cam) {
      try {
        cam.updateMatrixWorld();
        const worldBox = new THREE.Box3(
          new THREE.Vector3(minX, minY, z - 1),
          new THREE.Vector3(maxX, maxY, z + 1)
        );
        const proj = new THREE.Matrix4().multiplyMatrices(
          cam.projectionMatrix,
          cam.matrixWorldInverse
        );
        const frustum = new THREE.Frustum().setFromProjectionMatrix(proj);
        return frustum.intersectsBox(worldBox);
      } catch (_e) {
        /* unknown viewport ⇒ visible */
      }
    }
    return true;
  }

  private runStepWithBudget(
    dt: number,
    motionDx: number,
    motionDy: number
  ): void {
    this.emitterMotionDx = motionDx;
    this.emitterMotionDy = motionDy;
    if (!this.subPools.length) {
      this.step(dt);
      this.flushGeometry();
      this.emitterMotionDx = 0;
      this.emitterMotionDy = 0;
      return;
    }
    const budget: SubEmitterBudget = {
      remaining: SUB_EMITTER_SPAWN_BUDGET,
    };
    this.updateInternal(dt, budget, 0);
    this.emitterMotionDx = 0;
    this.emitterMotionDy = 0;
  }

  public update = (delta: number): void => {
    /**
     * TODO §1.7 D3（2026-10-25）：钳制上限 0.1 → **1/3 s**。
     *
     * Unity 的 ParticleSystem 本身不加钳制，但它消费的 `Time.deltaTime` 已被游戏循环
     * 钳到 `Time.maximumDeltaTime`（缺省 **0.3333333 s**）——所以「Unity 口径」就是 1/3 s，
     * 不是无界。旧钳制 0.1s 比 Unity 紧 3.3 倍，真实掉帧 >100ms 时粒子进慢动作。
     * 上限钳制仍然保留（防跳帧本意）：WE 暂停恢复时的分钟级 delta 依旧只前进 1/3 s，
     * 与 Unity 掉帧时不快进的行为一致。下限照旧钳 0（负 delta 不回退）。
     */
    const rawDelta = Math.max(delta, 0);
    const dt = Math.min(rawDelta, 1 / 3);
    // P2/P3：可选的配置发射器速度（世界单位/s）+ 外部对 mesh TRS 的修改都跟踪；
    // 位移按「上一帧末位置 → 本帧末位置」计算（外部改变换发生在 update 之前）。
    const startX = this.lastEmitterX;
    const startY = this.lastEmitterY;
    const oldMat = this.lastEmitterMat;
    if (this.emitterVelX !== 0 || this.emitterVelY !== 0) {
      this.mesh.position.x += this.emitterVelX * dt;
      this.mesh.position.y += this.emitterVelY * dt;
    }
    const newMat = emitterMat2Of(this.mesh);
    const moveDx = this.mesh.position.x - startX;
    const moveDy = this.mesh.position.y - startY;
    this.lastEmitterX = this.mesh.position.x;
    this.lastEmitterY = this.mesh.position.y;
    this.lastEmitterMat = newMat;
    const matChanged = mat2Changed(oldMat, newMat);
    if (moveDx !== 0 || moveDy !== 0 || matChanged) {
      if (isIdentityMat2(oldMat) && isIdentityMat2(newMat)) {
        this.applyEmitterMotion(moveDx, moveDy);
      } else {
        this.applyEmitterMotionAffine(oldMat, newMat);
      }
    }
    // P2：离屏剔除（无 viewport 信息的无头回归按可见处理）
    const effCull = this.effectiveCullingMode();
    if (effCull !== 3) {
      if (!this.isVisible()) {
        if (effCull === 1) {
          this.catchupAcc = Math.min(
            CATCHUP_MAX_SEC,
            this.catchupAcc + rawDelta
          );
          /**
           * P3：记录离屏期间发射器位移历史（上限 `CATCHUP_MAX_SEC`）。
           * 补算时按历史段重放发射器路径：世界空间新生粒子落在历史位置，
           * `rateOverDistance` 沿历史帧内路径插值。
           */
          if (rawDelta > 1e-12) {
            const dtH = Math.min(rawDelta, CATCHUP_MAX_SEC);
            const frac = dtH / rawDelta;
            const dxH = moveDx * frac;
            const dyH = moveDy * frac;
            const x1 = this.mesh.position.x;
            const y1 = this.mesh.position.y;
            this.cullHist.push({
              dt: dtH,
              dx: dxH,
              dy: dyH,
              x0: x1 - dxH,
              y0: y1 - dyH,
              x1,
              y1,
            });
            this.cullHistDur += dtH;
            while (
              this.cullHistDur > CATCHUP_MAX_SEC + 1e-9 &&
              this.cullHist.length > 1
            ) {
              const old = this.cullHist.shift()!;
              this.cullHistDur -= old.dt;
            }
          }
        } else {
          this.catchupAcc = 0;
          this.resetCullHistory();
        }
        this.cullingPaused = true;
        return;
      }
      this.cullingPaused = false;
    } else {
      this.cullingPaused = false;
      this.catchupAcc = 0;
      this.resetCullHistory();
    }
    if (effCull === 1 && this.catchupAcc > 0) {
      /**
       * PauseAndCatchup：补算离屏欠账（分 ≤1/3s 步，避免单步超大 dt 破坏积分）。
       * P3：按记录的发射器运动历史逐段重放（不再一律按当前发射器位置）；
       * 无历史（例如上一帧仍在 Pause 模式/配置热切换）时退回零位移补算。
       */
      let backlog = this.catchupAcc;
      this.catchupAcc = 0;
      const hist = this.cullHist;
      this.resetCullHistory();
      const finalX = this.mesh.position.x;
      const finalY = this.mesh.position.y;
      const invFinalDet = newMat.a * newMat.d - newMat.b * newMat.c;
      const invF =
        Number.isFinite(invFinalDet) && Math.abs(invFinalDet) > 1e-12
          ? {
              a: newMat.d / invFinalDet,
              b: -newMat.b / invFinalDet,
              c: -newMat.c / invFinalDet,
              d: newMat.a / invFinalDet,
            }
          : { a: 1, b: 0, c: 0, d: 1 };
      for (let hi = 0; hi < hist.length && backlog > 1e-9; hi++) {
        const h = hist[hi];
        if (!(h.dt > 1e-12)) continue;
        let segLeft = Math.min(h.dt, backlog);
        if (segLeft <= 1e-9) break;
        const frac = segLeft / h.dt;
        let t0 = 0;
        while (segLeft > 1e-9 && backlog > 1e-9) {
          const chunk = Math.min(segLeft, 1 / 3, backlog);
          const t1 = t0 + chunk;
          const px0 = h.x0 + ((h.dx * frac) / segLeft) * t0;
          const py0 = h.y0 + ((h.dy * frac) / segLeft) * t0;
          const px1 = h.x0 + ((h.dx * frac) / segLeft) * t1;
          const py1 = h.y0 + ((h.dy * frac) / segLeft) * t1;
          const chunkDx = px1 - px0;
          const chunkDy = py1 - py0;
          // 本补算 chunk 终点相对最终发射器位置 → 转回最终 mesh 本地坐标
          // （必须按 chunk 终点而不是整段终点：一个历史段可能被拆成多个 ≤1/3s chunk）
          const wx = px1 - finalX;
          const wy = py1 - finalY;
          this.catchupSpawnBaseX = invF.a * wx + invF.b * wy;
          this.catchupSpawnBaseY = invF.c * wx + invF.d * wy;
          this.catchupSpawnActive = true;
          this.runStepWithBudget(chunk, chunkDx, chunkDy);
          this.catchupSpawnActive = false;
          t0 = t1;
          segLeft -= chunk;
          backlog -= chunk;
        }
      }
      while (backlog > 1e-9) {
        const chunk = Math.min(backlog, 1 / 3);
        this.runStepWithBudget(chunk, 0, 0);
        backlog -= chunk;
      }
    }
    this.runStepWithBudget(dt, moveDx, moveDy);
  };

  /* ── 几何体刷新 ─────────────────────────────────────────────────────── */

  /**
   * `widthOverTrail` 沿归一化弧长的宽度系数（Unity TrailGeomProbe：t=0 头 → t=1 尾）。
   * 仅 mode=1 曲线随位置变化；其余模式每条轨迹为常量（spawnValue 已在出生时采样）。
   */
  private trailWidthFactor(s: number): number {
    const w = this.cfg.trail?.width;
    if (!w || w.mode !== 1 || !w.keysA || !w.keysA.length) {
      return 1;
    }
    const c0 = curveAt(
      w.keysA,
      0,
      w.pre,
      w.post,
      w.headSlope,
      w.tailSlope,
      w.tangentsA
    );
    if (!Number.isFinite(c0) || Math.abs(c0) < 1e-9) {
      return 1;
    }
    const cs = curveAt(
      w.keysA,
      s,
      w.pre,
      w.post,
      w.headSlope,
      w.tailSlope,
      w.tangentsA
    );
    return Number.isFinite(cs) ? cs / c0 : 1;
  }

  /**
   * P1/P2/P6：写入一条丝带的全部三角形（活粒子与 detached 轨迹共用）。
   *
   * 折线 = `[头端点, ...trail 点（新→旧）]`；每段 2 个三角形 / 6 个独立顶点。
   * Unity 2022.3 实测（2026-12-23 TrailUvProbe / TrailColorProbe / TrailGeomProbe）：
   *   · `textureMode = 0 (Stretch)`：u = **累计弧长 / 总弧长**（0=头，1=尾）；
   *   · `colorOverTrail` 渐变位置 = 同一**归一化弧长**（与贴图模式无关）；
   *   · `colorOverLifetime` 渐变 = **粒子归一化寿命**（整条丝带均匀，不是逐点年龄）；
   *   · `widthOverTrail` 曲线沿归一化弧长求值（头宽→尾窄）。
   * `headLifeT`：live 传粒子 `pr = age/life`（整条均匀采样 colorOverLifetime）；
   * detached 传头端年龄（`uniformLife=false` 时逐点按 `(now-q.t)/tdLife` 淡出）。
   */
  private appendTrailRibbon(
    pos: Float32Array,
    uvs: Float32Array,
    muvs: Float32Array,
    als: Float32Array,
    scs: Float32Array,
    rds: Float32Array | null,
    n: number,
    hx: number,
    hy: number,
    headLifeT: number,
    trail: Array<{ x: number; y: number; t: number; u?: number }>,
    head: number,
    count: number,
    hw: number,
    cr: number,
    cg: number,
    cb: number,
    ca: number,
    baseA: number,
    rdw: number,
    headU = 0,
    cmix = 0,
    tdLife = this.trailLife,
    uniformLife = true
  ): number {
    const cap = this.trailMaxPts;
    const m = count;
    const mode = this.trailTextureMode;
    const tLife = tdLife > 1e-9 ? tdLife : this.trailLife;
    const hLife = Math.max(0, Math.min(1, headLifeT));
    /**
     * 逐粒子 trail 颜色混合系数（TwoGradients/TwoColors）。旧 config 没有
     * ColorKeys/AlphaMin/Mix 时全部走原路径（乘 1、alphaAt 无 min），逐位不变。
     */
    const mixVal = Math.max(0, Math.min(1, cmix));
    const mixC = this.trailTrailMix ? mixVal : 0;
    const trailMinA = this.trailTrailMix
      ? this.trailTrailAlphaMin || undefined
      : undefined;
    const lifeMinA = this.trailLifeMix
      ? this.trailLifeAlphaMin || undefined
      : undefined;
    // mode 2 (TwoColors) picks whole min/max side per trail; mode 3 lerps.
    const aMixTrail = this.trailTrailMode === 2 ? (mixC < 0.5 ? 1 : 0) : mixC;
    const aMixLife = this.trailLifeMode === 2 ? (mixC < 0.5 ? 1 : 0) : mixC;
    const trailCol = (t: number): [number, number, number] =>
      trailRgbAt(
        this.trailTrailColorKeys,
        this.trailTrailMix ? this.trailTrailColorKeysMin : null,
        this.trailTrailMode,
        mixC,
        t
      );
    const lifeCol = (t: number): [number, number, number] =>
      trailRgbAt(
        this.trailLifeColorKeys,
        this.trailLifeMix ? this.trailLifeColorKeysMin : null,
        this.trailLifeMode,
        mixC,
        t
      );
    let prevX = hx;
    let prevY = hy;
    let prevA =
      baseA *
      alphaAt(this.trailTrailA, 0, trailMinA, aMixTrail) *
      alphaAt(this.trailLifeA, hLife, lifeMinA, aMixLife);
    let prevCr = cr;
    let prevCg = cg;
    let prevCb = cb;
    const c0T = trailCol(0);
    const c0L = lifeCol(hLife);
    prevCr = cr * c0T[0] * c0L[0];
    prevCg = cg * c0T[1] * c0L[1];
    prevCb = cb * c0T[2] * c0L[2];
    /** Tile 模式沿丝带累计的已走距离（世界单位，头部 = 0） */
    let dist = 0;
    // Trail 独立材质：先保留原始 UV（0..1 / 距离 / 段号），统一在 buildGeometry
    // 的 trail 顶点收尾处施加 trail 材质的 ST 与 `_UV_t` 漂移（与主材质槽互不干扰）。
    const uvScaleX = this.trailSep ? 1 : this.texScaleX;
    const uvOffX = this.trailSep ? 0 : this.texOffX;
    /** Static 模式头端 UV（负累计行程 × 材质 ST） */
    let prevU = headU * uvScaleX + uvOffX;
    /**
     * 预扫描总弧长（零长度段跳过规则必须与主循环完全一致）。Stretch UV 与
     * `colorOverTrail` / `widthOverTrail` 都以 `cumLen / totalLen` 为位置参数。
     */
    let totalLen = 0;
    {
      let px = hx;
      let py = hy;
      for (let k = 0; k < m; k++) {
        const q = trail[(head + m - 1 - k) % cap];
        const ddx = q.x - px;
        const ddy = q.y - py;
        const LL = Math.hypot(ddx, ddy);
        if (LL < 1e-6) {
          continue;
        }
        totalLen += LL;
        px = q.x;
        py = q.y;
      }
    }
    let cumLen = 0;
    for (let k = 0; k < m; k++) {
      // 逻辑顺序：k = 0 最新 … m−1 最旧（环形缓冲逻辑下标 m−1−k）
      const q = trail[(head + m - 1 - k) % cap];
      let dx = q.x - prevX;
      let dy = q.y - prevY;
      const L = Math.hypot(dx, dy);
      if (L < 1e-6) {
        continue;
      }
      dx /= L;
      dy /= L;
      const sA = totalLen > 1e-9 ? cumLen / totalLen : 0;
      cumLen += L;
      const sB = totalLen > 1e-9 ? Math.min(1, cumLen / totalLen) : 0;
      const tAge = uniformLife
        ? hLife
        : Math.max(0, Math.min(1, (this.systemTime - q.t) / tLife));
      const curA =
        baseA *
        alphaAt(this.trailTrailA, sB, trailMinA, aMixTrail) *
        alphaAt(this.trailLifeA, tAge, lifeMinA, aMixLife);
      const cT = trailCol(sB);
      const cL = lifeCol(tAge);
      const curCr = cr * cT[0] * cL[0];
      const curCg = cg * cT[1] * cL[1];
      const curCb = cb * cT[2] * cL[2];
      let uA: number;
      let uB: number;
      if (mode === 1) {
        /** Tile（Unity 枚举 1）：u 按距离平铺，材质 Tiling/Offset 控制重复率 */
        uA = dist * uvScaleX + uvOffX;
        dist += L;
        uB = dist * uvScaleX + uvOffX;
      } else if (mode === 2) {
        /** DistributePerSegment（Unity 枚举 2）：整条铺一次，顶点视为等距 */
        uA = (k / m) * uvScaleX + uvOffX;
        uB = ((k + 1) / m) * uvScaleX + uvOffX;
      } else if (mode === 3) {
        /** RepeatPerSegment（Unity 枚举 3）：每段 u 递增 1（再乘材质 ST） */
        uA = k * uvScaleX + uvOffX;
        uB = (k + 1) * uvScaleX + uvOffX;
      } else if (mode === 4) {
        /** Static（Unity 枚举 4）：点 UV 记录时冻结（负累计行程） */
        uA = prevU;
        const qU = (q.u ?? 0) * uvScaleX + uvOffX;
        uB = qU;
        prevU = qU;
      } else if (this.trailStretch) {
        /** Stretch（Unity 枚举 0）：u = 归一化弧长（0=头，1=尾） */
        uA = sA;
        uB = sB;
      } else {
        uA = 0;
        uB = 1;
      }
      const hwA = hw * this.trailWidthFactor(sA);
      const hwB = hw * this.trailWidthFactor(sB);
      const nxA = -dy * hwA;
      const nyA = dx * hwA;
      const nxB = -dy * hwB;
      const nyB = dx * hwB;
      const ax = prevX + nxA;
      const ay = prevY + nyA;
      const bx = prevX - nxA;
      const by = prevY - nyA;
      const cx2 = q.x + nxB;
      const cy2 = q.y + nyB;
      const dx2 = q.x - nxB;
      const dy2 = q.y - nyB;
      writeTrailVert(
        pos,
        uvs,
        muvs,
        als,
        scs,
        n++,
        ax,
        ay,
        uA,
        0,
        prevA,
        prevCr,
        prevCg,
        prevCb,
        ca,
        rds,
        rdw
      );
      writeTrailVert(
        pos,
        uvs,
        muvs,
        als,
        scs,
        n++,
        bx,
        by,
        uA,
        1,
        prevA,
        prevCr,
        prevCg,
        prevCb,
        ca,
        rds,
        rdw
      );
      writeTrailVert(
        pos,
        uvs,
        muvs,
        als,
        scs,
        n++,
        dx2,
        dy2,
        uB,
        1,
        curA,
        curCr,
        curCg,
        curCb,
        ca,
        rds,
        rdw
      );
      writeTrailVert(
        pos,
        uvs,
        muvs,
        als,
        scs,
        n++,
        ax,
        ay,
        uA,
        0,
        prevA,
        prevCr,
        prevCg,
        prevCb,
        ca,
        rds,
        rdw
      );
      writeTrailVert(
        pos,
        uvs,
        muvs,
        als,
        scs,
        n++,
        dx2,
        dy2,
        uB,
        1,
        curA,
        curCr,
        curCg,
        curCb,
        ca,
        rds,
        rdw
      );
      writeTrailVert(
        pos,
        uvs,
        muvs,
        als,
        scs,
        n++,
        cx2,
        cy2,
        uB,
        0,
        curA,
        curCr,
        curCg,
        curCb,
        ca,
        rds,
        rdw
      );
      prevX = q.x;
      prevY = q.y;
      prevA = curA;
      prevCr = curCr;
      prevCg = curCg;
      prevCb = curCb;
    }
    return n;
  }

  /**
   * update 路径的 dirty 闸门（TODO #9，2026-12-22）：没有任何会改变几何的输入时
   * 不调 `buildGeometry()`（因此不重写顶点、不置 `needsUpdate`）。
   *
   * `buildGeometry()` 本身保持「调用即重建」（`restart` / `clear` 与回归里的直接
   * 调用需要这个语义），消费完几何后才把 `geometryDirty` 复位为 false。
   */
  private flushGeometry(): void {
    if (!this.geometryDirty) {
      return;
    }
    this.buildGeometry();
  }

  private buildGeometry(): void {
    /**
     * ★ 空系统早退（2026-10-20 性能）。
     *
     * `update()` 每帧无条件调用它。本工程 8 组粒子的 `autoplay` **全部缺省**（= 全部开跑），
     * 空帧来自 `star` / `saoguang` 这两个 `maxNumParticles = 1` 的**单粒子爆发**组：
     * 爆发间隙里 `particles` 为空。实测（200 帧 × 8 组 = 1600 系统帧）空帧占比
     * **随步长变化**：60 fps 下 12.0%，`_regress/94` 的 0.05 步长下 16.5%。
     * 这些帧此前仍会把 5 个属性标 dirty、把几何重建一遍、再触发一次全量上传。
     *
     * ★ 收益量级别记错（2026-10-21 实测，本工程 config.json，以 git 改动前的实现做 A/B，按 60 fps）：
     *   - 本条早退**单独**只省 **2.1%**（12.94 → 12.67 KB/帧）；
     *   - 同一次提交里的「区间上传」单独省 **20.7%**；
     *   - 两者合计 22.8%。空帧只出现在 `max = 1` 的小组上，`max` 最大的 `niao`（15）
     *     反而**从不空** ⇒ 本条是边角收益，大头在下面那段 `updateRange`。
     *
     * 判据**同时**要求「本帧无粒子」且「上一帧也没画东西」：
     * `restart()` 会先清空粒子再主动调一次本函数（要求顶点数**立刻**刷成 0），
     * 那一拍 `drawRange.count` 还是上一帧的值 > 0，不会被这里短路；
     * 而空系统被 `restart()` 拉起来时 `particles.length > 0`，两个条件不同时成立
     * ⇒ 不会把"重新起画"吃掉。
     *
     * 跳过是安全的：`rViewportH` 是唯一被跳过的写状态，而它只在**本函数内**读写
     * （先算后用，同一拍一起跳过）⇒ 口径一致，不会读到陈旧值。
     */
    if (
      this.particles.length === 0 &&
      this.detachedTrails.length === 0 &&
      this.geometry.drawRange.count === 0
    ) {
      this.geometryDirty = false;
      return;
    }
    if (this.uTimeUniform) {
      this.uTimeUniform.value = this.systemTime;
    }
    const c = this.cfg;
    /**
     * ★ Local 对齐 + `nodeQuat`：Unity 的 Render Alignment=Local 把粒子/网格所在
     * 节点的世界旋转（含 180° 绕 X/Y 翻转 = 屏幕上的镜像）作用到图元朝向。
     * 旧实现只把 `nodeRotZ` 当作屏幕 Z 旋转，丢失了 x/y 分量 ⇒ `yu01`/`yu02`/
     * `yu01 (1)` 的鱼群贴图没有水平镜像（鱼头方向反了），`glow03` 的水流 UV 漂移
     * 也整体左右翻转。这里在顶点写出前用四元数投影出的 2×2 基（列 = 本地 X/Y 的
     * 屏幕投影）再乘一次 —— 纯 Z 旋转的节点不受影响（它们没有 `nodeQuat`，仍走旧
     * `nodeRotZ` 路径，S9/S6/S8 golden 逐位不变）。
     */
    const useNqLocal =
      this.hasNq &&
      this.rAlignLocal &&
      (this.rMode === 0 || this.rMode === 3 || this.rMode === 4);
    /**
     * `min/maxParticleSize` 换算所需的**视口高的世界尺寸** = `2·|z|·tan(fov/2)`。
     * 每帧算一次（相机 `fov` 会随窗口比例变化，见 `initScene` 的 `onWindowResize`），
     * 且**只在真的要钳制时**才算 —— 缺省（不声明 `maxParticleSize`）零开销。
     */
    if (this.rMaxSize > 0) {
      const cam = Scene.camera;
      /** 相机缺席（无头验收 / 单测）时用 Unity 的缺省 fov = 60°，而不是让视口高塌成 0 */
      const fov = cam && isFinite(cam.fov) && cam.fov > 0 ? cam.fov : 60;
      const tanHalf = Math.tan((fov * Math.PI) / 360);
      const dz = Math.abs((cam ? cam.position.z : 0) - this.mesh.position.z);
      this.rViewportH = 2 * dz * tanHalf;
    }
    const pos = this.posAttr.array as Float32Array;
    const uvs = this.uvTexAttr.array as Float32Array;
    const muvs = this.uvMaskAttr.array as Float32Array;
    const als = this.alphaAttr.array as Float32Array;
    /** 逐粒子 startColor（4 float/顶点）——见 startColAttr 的说明 */
    const scs = this.startColAttr.array as Float32Array;
    /** raodong 额外顶点流 `(baseU, baseV, customData.x, 0)`；非 raodong 为 null */
    const rds = this.rdAttr ? (this.rdAttr.array as Float32Array) : null;

    const tilesX = c.uv.enabled ? Math.max(1, c.uv.tilesX) : 1;
    const tilesY = c.uv.enabled ? Math.max(1, c.uv.tilesY) : 1;
    const total = tilesX * tilesY;
    const cycles = c.uv.enabled ? Math.max(1, c.uv.cycles) : 1;
    const fw = 1 / tilesX;
    const fh = 1 / tilesY;

    /**
     * `_UV_t` 的连续平移（`texUV += _UV_t.xy × (_Time.y + _TimeEditor.y)`，
     * `_TimeEditor.y` 按 0 处理）。实测只有 yun 非零（x = −0.008）。
     * 用**系统时间**而非"粒子年龄"：材质属性是全局时钟驱动的，与粒子寿命无关。
     */
    const driftX = Number.isFinite(c.uv.driftX) ? c.uv.driftX : 0;
    const driftY = Number.isFinite(c.uv.driftY) ? c.uv.driftY : 0;
    const driftU = driftX * this.systemTime;
    const driftV = driftY * this.systemTime;

    /**
     * `CustomDataModule` → `in_TEXCOORD1` 的 UV 平移量（"扫光扫过去"的真身）。
     * 公式（规格 §4）：`Custom1.x(u) = scalar × lerp(+1, −1, u)`，`u` = **归一化寿命**。
     * 代入本套数据：起点 `0.3×(1 + (−2.009321)(0 − 0.004639)) = +0.302796`、
     * 终点 `0.3×(−1) = −0.300000` ⇒ 总行程 **0.602796 UV / 1.5 s = 0.4019 UV/s**。
     *
     * ⚠️ 它**只加在 `_Texture`** 上：`texUV = _offon·in_TEXCOORD1 + in_TEXCOORD0`，
     * 而 `maskUV = in_TEXCOORD0`（`_UV_t.zw = 0`、`_mask_offon = 0`）⇒ 遮罩静止。
     * 这正是"固定平行四边形遮罩内、斜渐变带滑进滑出"的机制。
     */
    // 整组自转（摩天轮轮毂）
    const gr = c.groupRotation;
    const gAng = gr ? this.groupAngle : 0;
    const gCos = Math.cos(gAng);
    const gSin = Math.sin(gAng);
    const px0 = gr ? gr.pivotX : 0;
    const py0 = gr ? gr.pivotY : 0;
    const useSize = !!(c.sizeModule && c.sizeModule.enabled);
    /**
     * ★ ColorModule 关闭时 alpha 必须恒定（2026-12-19）。
     *
     * Colcher_S2 `huaban*` 原始 `ColorModule.enabled = false`，却残留一组
     * 0→1→0 的旧 alphaKeys；旧实现无条件套用 alphaKeys ⇒ 楼梯扶手上的花
     * 跟粒子寿命一起忽明忽暗（用户报“一闪一闪”）。游戏里关闭 ColorModule
     * 时 alpha 全程恒定，只靠 RotationModule 微微摆动。
     *
     * 既有 golden（S9/S6/Akaset）在 `ColorModule.enabled=false` 时依赖残留
     * alphaKeys 近似未公开 shader 的淡出（`alphaSource='constant'`），不能
     * 全局改行为：解码器只有在该皮肤 profile 打开
     * `respectColorModuleEnabled` 时才输出显式标记 `alphaSource='disabled'`；
     * 本引擎仅对 `'disabled'` 关闭 alphaKeys，其余值保持旧行为逐位兼容。
     */
    const cm = c.colorModule;
    const alphaOn = !!cm && cm.alphaSource !== 'disabled';
    /**
     * Unity `MinMaxGradient.minMaxState`：缺省 1 Gradient（旧 config 兼容）。
     * 0 Color（常量）/ 1 Gradient（寿命采样）/ 2 TwoColors（逐粒子二选一常量）/
     * 3 TwoGradients（省略 mode，由 alphaMix/colorMix 推断，逐粒子 lerp）/
     * 4 RandomColor（出生时按 `MIX_COLOR_RANDOM` 从梯度取一点，终生不变）。
     */
    const colorMode =
      cm && Number.isFinite(cm.mode as number)
        ? Math.floor(cm.mode as number)
        : 1;
    const alKeys = alphaOn ? cm.alphaKeys : [];
    /**
     * ★ `TwoGradients` 的 min 侧（逐粒子在两条之间 lerp）。
     * 缺省（旧 config）⇒ `undefined` ⇒ `alphaAt` 直接返回 `alKeys` 的值，逐位一致。
     */
    const alKeysMin = alphaOn && cm.alphaMix ? cm.alphaKeysMin : undefined;
    /**
     * P0（2026-12-21）：Color over Lifetime 的 RGB 梯度（Unity `MinMaxGradient`）。
     * 只认 `enabled = true` 且解码器写出了非白 `colorKeys`；旧 config 缺省 ⇒ 不乘。
     * `colorKeysMin` 存在时与 alpha 共用同一个逐粒子抽签系数 `MIX_ALPHA`。
     */
    const colKeysOn = !!(
      cm &&
      cm.enabled &&
      cm.colorKeys &&
      cm.colorKeys.length
    );
    const colKeysMax = colKeysOn ? cm!.colorKeys : undefined;
    const colKeysMin =
      colKeysOn && cm!.colorMix && cm!.colorKeysMin && cm!.colorKeysMin.length
        ? cm!.colorKeysMin
        : undefined;

    /**
     * P2 `renderer.sortMode`：只改变**绘制顺序**（不重排 this.particles，模拟顺序
     * 不变）。本引擎顶点按追加顺序绘制（后画者盖前画者）⇒ 按 Unity 官方语义
     * *"closer to the Camera on top of those that are further away"*，Distance/Depth
     * 先追加远的、后追加近的；OldestInFront 先追加年轻的、最后追加最老的。
     */
    let drawOrder: number[] | null = null;
    if (this.sortMode !== 0 && this.particles.length > 1) {
      const cnt = this.particles.length;
      const order: number[] = new Array(cnt);
      for (let i = 0; i < cnt; i++) order[i] = i;
      const cam = Scene.camera;
      let camX = 0;
      let camY = 0;
      let camZ = 0;
      let fwdX = 0;
      let fwdY = 0;
      let fwdZ = -1;
      if (cam) {
        cam.updateMatrixWorld();
        camX = cam.position.x;
        camY = cam.position.y;
        camZ = cam.position.z;
        const e = cam.matrixWorld.elements;
        // camera +Z column points backwards from view direction
        fwdX = -e[8];
        fwdY = -e[9];
        fwdZ = -e[10];
        const fl = Math.hypot(fwdX, fwdY, fwdZ) || 1;
        fwdX /= fl;
        fwdY /= fl;
        fwdZ /= fl;
      }
      const mx = this.mesh.position.x;
      const my = this.mesh.position.y;
      const mz = this.mesh.position.z;
      const mode = this.sortMode;
      const distOf = (idx: number): number => {
        const p = this.particles[idx];
        const wx = mx + p.x;
        const wy = my + p.y;
        const wz = mz + p.z;
        return Math.hypot(wx - camX, wy - camY, wz - camZ);
      };
      const depthOf = (idx: number): number => {
        const p = this.particles[idx];
        const wx = mx + p.x;
        const wy = my + p.y;
        const wz = mz + p.z;
        return (wx - camX) * fwdX + (wy - camY) * fwdY + (wz - camZ) * fwdZ;
      };
      order.sort((ia, ib) => {
        let cmp = 0;
        if (mode === 2) {
          // OldestInFront: oldest appended last (drawn in front)
          cmp = this.particles[ia].age - this.particles[ib].age;
        } else if (mode === 3) {
          // YoungestInFront: youngest appended last
          cmp = this.particles[ib].age - this.particles[ia].age;
        } else if (mode === 1) {
          // Distance: far first, near last (near on top)
          cmp = distOf(ib) - distOf(ia);
        } else if (mode === 5) {
          cmp = distOf(ia) - distOf(ib);
        } else if (mode === 4) {
          // Depth: farther along camera forward first
          cmp = depthOf(ib) - depthOf(ia);
        } else if (mode === 6) {
          cmp = depthOf(ia) - depthOf(ib);
        }
        return cmp !== 0 ? cmp : ia - ib;
      });
      drawOrder = order;
    }
    let n = 0;
    /** trailSep: trail vertices are staged after the main primitive region, then compacted. */
    const trailSep = this.trailSep;
    let trailCount = 0;
    const trailRegionBase = this.trailRegionBase;
    const drawCount = this.particles.length;
    for (let oi = 0; oi < drawCount; oi++) {
      const i = drawOrder ? drawOrder[oi] : oi;
      const p = this.particles[i];
      // 本帧默认"未参与渲染"（见 Particle.uvFrame）；uv 段会写回真实帧号。
      // ★ 放在这里而不是 uv 段里：下面两个 `continue`（尺寸/alpha 过小）会跳过 uv 段，
      //   若默认值写在 uv 段内，被跳过的粒子会**留着上一帧的帧号**，
      //   快照里就会读到一颗已经不该渲染的粒子上的陈旧值。
      p.uvFrame = -1;
      const pr = p.age / p.life;
      /**
       * ColorModule 的采样/抽签：
       *   · mode 4 RandomColor ⇒ 出生时固定的随机梯度位置（终生不变）；
       *   · mode 2 TwoColors ⇒ 逐粒子二选一 min/max 常量色；
       *   · 其余（0/1/3）⇒ 按归一化寿命 pr 采样梯度。
       */
      const colorSampleT =
        colorMode === 4 ? mixFor(p.vmix, MIX_COLOR_RANDOM) : pr;
      const colorPickMin = colorMode === 2 && mixFor(p.vmix, MIX_ALPHA) < 0.5;
      /**
       * `raodong_add` 的 `vs_TEXCOORD1.x` = `Custom1.x`（见构造函数 uniforms 注释）。
       * CustomDataModule 关闭时 Unity 不产出该流 ⇒ 0；开启时取 `vector0_0` 曲线。
       */
      const rdWeight =
        this.raodongOn && this.cdEnabled && this.cdCurveX
          ? lifeMul(this.cdCurveX, pr)
          : 0;
      // ★ sizeModule 用主系数 MIX_SIZE（= p.vmix 本身；快照/既有回归口径不变）
      let sm = useSize
        ? lifeMul(c.sizeModule.curve, pr, mixFor(p.vmix, MIX_SIZE))
        : 1;
      let smY = sm;
      /**
       * P1 Size over Lifetime `separateAxes`：Y 轴用独立曲线 + 独立逐粒子抽签
       * （`MIX_SIZE_Y`，不消耗 rng）。缺省 / `y` 缺失 ⇒ `smY` 跟随 X，旧口径不变。
       */
      if (useSize && this.sizeSepY) {
        smY = lifeMul(this.sizeSepY, pr, mixFor(p.vmix, MIX_SIZE_Y));
      }
      /**
       * ── SizeBySpeedModule（P2）：**倍率**乘在 `sizeOverLifetime` 之外 ──
       *
       * `rate = clamp((|v| − range[0]) / (range[1] − range[0]), 0, 1)`（见 `speedRate`）；
       * `!separateAxes` ⇒ `y = z = x`（等比，feng3d 同口径）；
       * 分轴时才另取 `y`（序列化里 `curve` 是 **x 轴**，`y` / `z` 另列）。
       */
      if (this.sbsOn) {
        const rr = speedRate(p.spd, this.sbsR0, this.sbsR1);
        const kx = lifeMulMix(
          c.sizeBySpeed!.curve,
          rr,
          mixFor(p.vmix, MIX_SIZE_BY_SPEED)
        );
        sm *= kx;
        smY *=
          this.sbsSep && c.sizeBySpeed!.y
            ? lifeMulMix(
                c.sizeBySpeed!.y,
                rr,
                mixFor(p.vmix, MIX_SIZE_BY_SPEED_Y)
              )
            : kx;
      }
      /**
       * ── P4 · `NoiseModule.sizeAmount`（官方手册逐字：*"A multiplier to control how much
       *    the noise affects particle **sizes**."*）──
       *
       * `尺寸乘子 = 1 + 标量噪声 × 有效强度 × sizeAmount(寿命曲线) × gain`
       *   · **标量噪声** = `p.nzS`（第 4 路势场，Perlin 天然有界 ⇒ 见 `noiseScalar`）；
       *   · `有效强度` = `strength`（`damping` 时再乘 `frequency`），与位置推力**同一个**
       *     强度口径；`gain` 沿用位置那一支的校准旋钮。
       * 缺省（`sizeAmount` 未声明）⇒ **整段短路** ⇒ 尺寸逐位等于 P4 之前。
       * ⚠️ 绝对量级是**本项目口径**（Unity 未公开），如实标注为存疑项；
       *   乘子下界钳在 0（不让尺寸取负），上界不钳。
       */
      if (this.nzSizeOn) {
        const sa = lifeMulMix(
          c.noise!.sizeAmount!,
          pr,
          mixFor(p.vmix, MIX_NOISE_SIZE)
        );
        const mul = 1 + p.nzS * this.nzEffX * sa * c.noise!.gain;
        const kk = mul > 0 ? mul : 0;
        sm *= kk;
        smY *= kk;
      }
      const hw = (p.sizeX * sm) / 2;
      const hh = (p.sizeY * smY) / 2;

      /**
       * ── ColorBySpeedModule（P2）：**逐通道乘进** `startColor`（含 alpha）──
       *
       * 与 SizeBySpeed 同一个 `rate`；`startColor` 之外的这一层是**每帧按速度重取**的，
       * 所以不能像 `p.sc` 那样出生定死 —— 在这里现算。
       * `mode = 3`(TwoGradients) 时按 `p.vmix` 在 max↔min 两条梯度间 lerp（与
       * `startColorGradient` 同口径）。
       */
      let cr = p.sc[0];
      let cg = p.sc[1];
      let cb = p.sc[2];
      let ca = p.sc[3];
      if (this.cbsOn) {
        const bs = c.colorBySpeed!;
        const u01 = speedRate(p.spd, this.cbsR0, this.cbsR1);
        const hi = sampleGradient(bs.colorKeys, bs.alphaKeys, u01);
        let mr = hi[0];
        let mg = hi[1];
        let mb = hi[2];
        let ma = hi[3];
        if (bs.mode === 3 && bs.minAlphaKeys && bs.minAlphaKeys.length) {
          const lo = sampleGradient(bs.minColorKeys, bs.minAlphaKeys, u01);
          const cmix = mixFor(p.vmix, MIX_COLOR_BY_SPEED);
          mr += (lo[0] - mr) * cmix;
          mg += (lo[1] - mg) * cmix;
          mb += (lo[2] - mb) * cmix;
          ma += (lo[3] - ma) * cmix;
        }
        cr *= mr;
        cg *= mg;
        cb *= mb;
        ca *= ma;
      }
      /**
       * ── P0 Color over Lifetime RGB（2026-12-21）──
       * `ColorModule.gradient` 的 RGB 键按 `colorMode` 处理后**逐通道乘进** `startColor`：
       *   · mode 2 TwoColors ⇒ 与 alpha 同抽签（`colorPickMin`）二选一常量色；
       *   · mode 4 RandomColor ⇒ 出生固定的随机梯度点（`colorSampleT`）；
       *   · mode 1/3/0 ⇒ 沿归一化寿命 `pr` 采样；mode 3 的 min 侧与 alpha 共用
       *     `mixFor(p.vmix, MIX_ALPHA)`。
       * alpha 仍走下方 `alphaAt` → `aAlpha`，避免重复相乘。
       */
      if (colKeysMax) {
        if (colorMode === 2) {
          const pickKeys =
            colorPickMin && colKeysMin && colKeysMin.length
              ? colKeysMin
              : colKeysMax;
          const cw = sampleGradient(pickKeys, undefined, pr);
          cr *= cw[0];
          cg *= cw[1];
          cb *= cw[2];
        } else {
          const ucol = colorMode === 4 ? colorSampleT : pr;
          const hiw = sampleGradient(colKeysMax, undefined, ucol);
          let mr = hiw[0];
          let mg = hiw[1];
          let mb = hiw[2];
          if (colorMode !== 4 && colKeysMin) {
            const lo = sampleGradient(colKeysMin, undefined, ucol);
            const cmix = mixFor(p.vmix, MIX_ALPHA);
            mr += (lo[0] - mr) * cmix;
            mg += (lo[1] - mg) * cmix;
            mb += (lo[2] - mb) * cmix;
          }
          cr *= mr;
          cg *= mg;
          cb *= mb;
        }
      }
      /**
       * ★ 丝带粒子的 `startSize = 0` 是**正常值**（宽度来自 `widthOverTrail`，不是粒子尺寸），
       *   所以 quad 的尺寸守卫对它们必须**放行** —— 否则 `hw = 0` 会把整条效果静默跳过。
       */
      const useTrail = this.trailOn && p.trailCount >= 1;
      if (!useTrail && (hw <= 0.01 || hh <= 0.01)) {
        continue;
      }
      let al: number;
      if (colorMode === 2 && alphaOn) {
        const pickKeys =
          colorPickMin && alKeysMin && alKeysMin.length ? alKeysMin : alKeys;
        al = alphaAt(pickKeys, pr, undefined, 0);
      } else {
        al = alphaAt(
          alKeys,
          colorMode === 4 ? colorSampleT : pr,
          alKeysMin,
          mixFor(p.vmix, MIX_ALPHA)
        );
      }
      /**
       * P1 丝带渲染真值（冻结在 Particle 上供 `dieWithParticles=false` 的 detached
       * 状态使用）。必须在 alpha 早退**之前**写入：粒子若因自身 alpha 被跳过，
       * 最后一帧真值应记录为 alpha=0（而不是停留在出生初值，死后 detached 反而显现）。
       */
      let trailHw = 0;
      let tR = 1;
      let tG = 1;
      let tB = 1;
      let tA = 1;
      let tBaseA = 1;
      if (useTrail) {
        trailHw = this.trailSizeAffectsWidth
          ? p.thw * (p.sizeLocalX * sm)
          : p.thw;
        tR = this.trailInheritColor ? cr : 1;
        tG = this.trailInheritColor ? cg : 1;
        tB = this.trailInheritColor ? cb : 1;
        tA = this.trailInheritColor ? ca : 1;
        tBaseA = this.trailInheritColor ? al : 1;
        p.trHw = trailHw;
        p.trR = tR;
        p.trG = tG;
        p.trB = tB;
        p.trA = tA;
        p.trBaseA = tBaseA;
        p.trRdw = rdWeight;
      }
      /**
       * P1 `inheritParticleColor=false`：丝带不再继承粒子颜色/alpha ⇒ 粒子 alpha
       * 为 0 也不能把丝带整条跳过；默认 true 仍保持旧的 alpha 早退。
       */
      const trailNoInherit = useTrail && !this.trailInheritColor;
      if (!trailNoInherit && al <= 0.003) {
        continue;
      }

      /**
       * ── 丝带（Ribbon）分支 ────────────────────────────────────────────────
       *
       * 折线 = `[粒子当前位置, ...轨迹点]`。头端取**实时坐标**而不是最后一个记录点，
       * 否则丝带会比粒子滞后一个 `tstep`，看起来"脱节"。
       *
       * 每段两个三角形（6 个**独立**顶点 —— 本引擎不建索引缓冲，与 quad 同一套约定），
       * 带宽方向取线段方向的垂线，半宽 = 有效丝带半宽（`sizeAffectsWidth` 时乘粒子尺寸）。
       *
       * alpha 三因子相乘（`inheritParticleColor=true`）：
       *   粒子自身 alpha × `colorOverTrail`(沿带弧长位置) × `colorOverLifetime`(粒子归一化寿命)。
       * `inheritParticleColor=false` ⇒ 基色/alpha 取白(1,1,1,1)，只剩两条 trail alpha 曲线。
       *
       * UV：0 Stretch 按弧长均分；1 Tile 按弧长 × 材质 Tiling；2 DistributePerSegment
       * 按段均分 × 材质 Tiling（见 appendTrailRibbon）。
       */
      if (useTrail) {
        const trailDst = trailSep ? trailRegionBase + trailCount : n;
        const trailEnd = this.appendTrailRibbon(
          pos,
          uvs,
          muvs,
          als,
          scs,
          rds,
          trailDst,
          p.x,
          p.y,
          pr,
          p.trail,
          p.trailHead,
          p.trailCount,
          trailHw,
          tR,
          tG,
          tB,
          tA,
          tBaseA,
          rdWeight,
          -p.trailDist,
          mixFor(p.vmix, MIX_TRAIL_COLOR),
          p.trailLifeEff,
          true
        );
        if (trailSep) trailCount = trailEnd - trailRegionBase;
        else n = trailEnd;
        // Unity 的 Trail 是叠加在默认渲染上的；RenderMode=None(5) 才只画丝带。
        // Mesh 档需要同时画网格（hudie 蝴蝶：丝带 + 翅翼网格）；其余旧 trail 粒子
        // 保持历史行为（只画丝带），避免历史工程顶点数变化。
        if (this.rMode !== 4) {
          continue;
        }
      }

      /**
       * UV：Unity 的公式是 `frame = startFrame + frameOverTime(t) × cycles × 帧数`，
       * 再对帧数**取模回绕** —— 不能像 08 那样 clamp 到最后一帧：那会让序列在前
       * 1/cycles 的寿命里播完、之后冻住不动。
       *
       * ★ `frameOverTime` 是否随寿命变，**由它的 mode 决定**（见 config.type.ts 同名注释）：
       *   · 单曲线 ⇒ 由 `lifeMul()` 求值（**含端点模式**，见 `curveAt`）；`niao` 由此在寿命内播 5 遍 8 帧；
       *   · 常量 / 随机两常量 ⇒ 用出生时定的 `p.uvFrameOver`；`qiqiu` 由此终生固定黄或粉。
       *
       * ★★ 2026-10-13：曲线求值取代了原来的 `foMM.a * keysAt(uvOverKeys, pr)`。
       *   差别就在**端点模式**：`hudie01 ×3` 的 `frameOverTime` 末键在 t=0.0826 且
       *   `m_PostInfinity = 1`（Unity serialized 1 = **Loop**，见 2026-12-22 探针纠正），
       *   旧写法钳在末帧 ⇒ 蝴蝶扇一次就定住（用户的原始报障）。
       *
       * ══ P4：三档 `timeMode` + 两档 `animationType`（缺省 ⇒ 下面第一支，逐位不变）══
       *   · `timeMode = 0 Lifetime`（缺省）⇒ 上式（按归一化寿命取 `frameOverTime` 曲线）；
       *   · `timeMode = 1 Speed` ⇒ **按当前速度静态选帧**（官方 ScriptReference 逐字注释见
       *     `config.type.ts` 的 `speedRange`）；`frameOverTime` / `cycles` 官方 UI 会隐藏 ⇒ 不消费；
       *   · `timeMode = 2 FPS` ⇒ `startFrame + ⌊粒子年龄 × fps⌋`（与寿命/速度无关）。
       *   · `animationType = 1 Single Row` ⇒ 帧数 = `tilesX`（一行），行号取 `p.uvRow`。
       */
      let u0 = 0;
      let v0 = 0;
      let u1 = 1;
      let v1 = 1;
      if (c.uv.enabled && total > 1) {
        /**
         * 该档下"一帧序列"的总帧数：
         * WholeSheet ⇒ 整表 `tilesX × tilesY`；SingleRow ⇒ 只有一行 `tilesX` 帧。
         * `uvSingleRow = false` ⇒ `nF === total`（**同一个变量**，不是另算一遍）。
         */
        const nF = this.uvSingleRow ? tilesX : total;
        /**
         * `startFrame`（**帧号**，不是归一化值）：
         * 复用 `lifeMulMix` ⇒ 曲线随寿命、随机两常量按 `p.vmix` 逐粒子抽
         * （**不额外消耗 rng**）。缺省 `null` ⇒ 0 ⇒ `0 + x` 与旧式**逐位相同**。
         */
        const sf = this.uvStart
          ? lifeMulMix(this.uvStart, pr, mixFor(p.vmix, MIX_UV_START))
          : 0;
        let fi: number;
        if (this.uvTimeMode === 2) {
          /** FPS：`⌊年龄 × fps⌋` 帧，加起始帧后对帧数回绕（与寿命、速度都无关） */
          fi = modPos(Math.floor(sf + p.age * this.uvFps), nF);
        } else if (this.uvTimeMode === 1) {
          /** Speed：静态选帧 —— 慢于下界取首帧、快于上界取末帧、其间按比例取（逐字见 config） */
          const rate = speedRate(p.spd, this.uvSpdR0, this.uvSpdR1);
          const f = Math.round(sf + rate * (nF - 1));
          fi = f < 0 ? 0 : f > nF - 1 ? nF - 1 : f;
        } else {
          const foMM = c.uv.frameOverTime;
          /**
           * 随寿命变化的只有 `mode = 1`（单曲线）与 `mode = 2`（双曲线，逐粒子按
           * `p.vmix` 在 min/max 曲线间插值）；`mode = 0/3` 是出生时定死的常量/随机常量，
           * 用 `spawn()` 存下的 `p.uvFrameOver`。
           */
          const cv =
            foMM && (foMM.mode === 1 || foMM.mode === 2)
              ? lifeMul(foMM, pr, mixFor(p.vmix, MIX_UV_FRAME))
              : null;
          const over = !foMM
            ? pr // 兼容不带该字段的旧 config：等价于曲线 0→1（= 旧行为）
            : cv !== null
            ? cv
            : p.uvFrameOver;
          // Epsilon guards exact tile boundaries represented as float32 values
          // (e.g. 0.7 & 0.9 in a 10-tile sheet): floor(0.7*10) can become 6.
          fi = ((Math.floor(sf + over * cycles * nF + 1e-4) % nF) + nF) % nF;
        }
        // 写回真值：快照读的就是这里算出来的帧号，验收脚本无需重抄公式
        p.uvFrame = fi;
        /**
         * ★★ **行序必须自上而下**（2026-10-13，实测更正）：
         *   Unity 的 Whole Sheet 帧序是「左→右、**上→下**」（官方 Manual 逐字：
         *   "Will draw the animation over the whole sheet, left to right, top to bottom"），
         *   即 `fi = 0` 在**最上面一行**。
         *   而纹理经 `THREE.TextureLoader` 上传时走默认 `flipY = true`
         *   ⇒ 纹理坐标 `v = 0` 对应**图像最下面一行**。
         *   旧写法 `v0 = floor(fi/tilesX)*fh` 把 `fi = 0` 放到了**底行** ⇒ 行序整体倒过来：
         *   4 行图集会播成 12..15 → 8..11 → 4..7 → 0..3，每过一行跳一次（帧号虽在推进但顺序错）。
         *
         *   判据（决定性实验，`33_校验v方向.py`）：合成一张"每格唯一纯色"的 4×4 图集，
         *   让每颗粒子随机取一格，再从快照读它自己的 `uvFrame`、采样它所在像素的颜色反推格号 ——
         *   修前 **14/16 个样本命中"垂直镜像"**，修后应全部"一致"。
         *   `tilesY = 1` 的系统（qiqiu / 星点这类）此式退化成 0 ⇒ **零影响**。
         *
         * ★ P4：Single Row 档的行**不来自 `fi`**，而是来自 `p.uvRow`（出生时定）
         *   ⇒ 该档 `v0 = (tilesY − 1 − 行号) · fh`、`u0` 用**行内**帧号。
         */
        u0 = (fi % tilesX) * fw;
        v0 = this.uvSingleRow
          ? (tilesY - 1 - Math.min(tilesY - 1, Math.max(0, p.uvRow))) * fh
          : (tilesY - 1 - Math.floor(fi / tilesX)) * fh;
        u1 = u0 + fw;
        v1 = v0 + fh;
      }

      /**
       * `_Texture` 的 UV 平移 = CustomData（寿命驱动）+ `_UV_t`（全局时钟驱动）。
       * 两者互斥地存在（saoguang 只有前者、yun 只有后者），但按公式叠加是安全的：
       * `texUV = _offon·(in_TEXCOORD1 − _UV_t·t) + _UV_t·t + in_TEXCOORD0`。
       */
      let du = driftU;
      let dv = driftV;
      /**
       * CustomData 的具体渲染目标：`texUV = _offon·in_TEXCOORD1.xy + uv`。
       * stream 0 component 0/1（Custom1.x/.y）分别加到 u/v；旧 config 只有 `curve`
       * （= component 0）⇒ v 不加，逐位不变。其余分量/stream 1 无本引擎 shader 消费。
       */
      if (this.cdOn) {
        if (this.cdCurveX) du += lifeMul(this.cdCurveX, pr);
        if (this.cdCurveY) dv += lifeMul(this.cdCurveY, pr);
      }

      // 位置：整组绕枢轴公转；朝向默认保持粒子自身的初始旋转，**不**跟着轮盘倾转；
      // `groupRotation.rotateSelf = true` 时（轮盘本体）把 gAng 叠进自身角度。
      let cx = p.x;
      let cy = p.y;
      /**
       * P3 · `alignment` —— 官方 Render Alignment 表逐字：
       *   View *"Particles face the Camera plane."*、World *"aligned with the world axes."*、
       *   Local *"aligned to the Transform component of their GameObject."*、
       *   Facing *"face the direct position of the Camera GameObject."*、
       *   Velocity（新版本）*"aligned with their velocity"*。
       *
       * ★ 本引擎的粒子**本来就写在屏幕坐标系里**（相机无 roll / 无俯角 / 无偏航），
       *   所以前四档投影后**逐位等价**（详见 `config.type.ts` 的 `alignment` 注释）；
       *   **只有 Velocity 有可见差别** ⇒ 基准朝向改用该粒子速度方向的屏幕角。
       */
      let ang = p.rot + (gr && gr.rotateSelf === true ? gAng : 0);
      if (this.rAlignVel) {
        const vvy0 = p.vy + p.gvy;
        const vl0 = Math.hypot(p.vx, vvy0);
        if (vl0 > 1e-6) {
          ang = Math.atan2(vvy0, p.vx);
        }
      }
      /**
       * `allowRoll = false` ⇒ 官方 *"控制面向摄像机的粒子是否可以围绕摄像机的 Z 轴旋转"*
       * 的否定档 ⇒ 屏幕自转**整体作废**（`startRotation` 同样是绕相机 Z，一并忽略）。
       */
      if (!this.rRoll) {
        ang = 0;
      }
      /**
       * Stretched 档的朝向已由**速度**完全定义 —— 官方 2021.2+ 逐字：*"particles are
       * aligned to face the Camera **and also aligned to their velocity**. This alignment
       * occurs **regardless of the Velocity Scale value**"* ⇒ 不再叠屏幕自转。
       * 依据 = Cocos `particle-vs-legacy.chunk`：`RENDER_MODE_STRETCHED_BILLBOARD` 下
       * 把 `rotEuler` 钉成 `vec3(0)`。⚠️ Unity 内部未公开，此处采 Cocos 口径（见 RESEARCH §4.13）。
       */
      if (this.rMode === 1) {
        ang = 0;
      }
      if (gr) {
        const rx = p.x - px0;
        const ry = p.y - py0;
        cx = px0 + rx * gCos - ry * gSin;
        cy = py0 + rx * gSin + ry * gCos;
        // 缺省**不**叠 `gAng` 到 `ang` 上：prefab 里 chexiang 的
        //   `RotationModule.enabled = false`（粒子自身不旋转），也没有反向补偿曲线，
        //   故轿厢保持初始朝向 `startRotation` —— 即**始终竖直**，与真实摩天轮一致。
        //   （叠加 gAng 会让轿厢转到下方时头朝下。）
        //   motianl（轮盘本体）则在 config 里开 `rotateSelf: true`：它只有一个
        //   出生在枢轴原点的粒子（shape.enabled=false ⇒ 公转位移恒为零），
        //   不叠角度就永远静止 —— 见 config.type.ts 的 `rotateSelf` 注释。
      }
      const cs = Math.cos(ang);
      const sn = Math.sin(ang);

      /**
       * `renderMode = 5 (None)`：官方 *"can be useful when using the Trails module,
       * if you want to only render the trails and hide the default rendering"*
       * ⇒ **不生成默认四边形**（丝带分支已在上方单独走完，不受影响）。
       */
      if (this.rMode === 5) {
        continue;
      }

      /**
       * ── P3：四边形 / Mesh 的顶点（枢轴 · 朝向基 · 拉伸 · 镜像 · 尺寸钳制）────
       *
       * 统一式（**2026-10-25 按 S6 实录更正**，TODO §1.7 D2）：
       *   `顶点 = 粒子位置 + R(ang)·(sgnA·半轴A + sgnB·半轴B + 枢轴偏移)`
       *   · `半轴A/B` = 「**单位尺寸**下的半轴」（`renderModeAxes`）× 当前帧直径；
       *   · `枢轴偏移 = pivot × 当前帧直径`（ScriptReference 逐字：*"multiplier of the
       *     particle sizes, relative to their diameters"*）；
       *   · 语义：**锚点 = quad 上距中心 −枢轴偏移 的点，钉在粒子位置上**；quad 连同
       *     偏移绕锚点做刚体旋转。`ang = 0` 时静态偏移 = `+pivot×直径` —— S6
       *     hua01/hua02 的 pivot=[0,+0.5,0] ⇒ 花整体上移半直径（游戏实录证实；
       *     "0.5 adjusts the pivot by the particle radius, allowing particles to rotate
       *     around their edges" = 绕**底边**转，花 rooted 在发射点摆动）。
       *   · 旧式 `中心 + 枢轴偏移 + R·(角点 − 枢轴偏移)` 在 `ang=0` 时 +o/−o **相互抵消**，
       *     静态平移丢失 ⇒ 花低半直径、几乎全在画布外 —— 这才是 D2 的真实根因
       *     （"billboard 不消费 pivot" 的结论方向对、机理不准）；
       *   · `枢轴 = 0` 且基 = 屏幕轴 ⇒ **与 P3 之前逐位相同**（两式在 o=0 时同式）。
       */
      let hwE = hw;
      let hhE = hh;
      /**
       * `min/maxParticleSize`：官方逐字 *"expressed as a fraction of **viewport size**"*
       * 且 *"only applied when the Rendering Mode is set to Billboard"*
       * ⇒ 仅 `rMode === 0` 生效、等比缩放。缺省（不声明）⇒ 关闭，现有产物不受影响。
       */
      if (this.rMode === 0 && this.rMaxSize > 0 && this.rViewportH > 0) {
        const ratio = (hhE * 2) / this.rViewportH;
        if (ratio > 1e-9) {
          const clamped = Math.min(
            this.rMaxSize,
            Math.max(this.rMinSize, ratio)
          );
          const k = clamped / ratio;
          if (k !== 1) {
            hwE *= k;
            hhE *= k;
          }
        }
      }
      const sX2 = hwE * 2;
      const sY2 = hhE * 2;
      /** 半轴向量（屏幕二维）：`aXX/aXY` = A 轴（U），`aYX/aYY` = B 轴（V） */
      let aXX = 0;
      let aXY = 0;
      let aYX = 0;
      let aYY = 0;
      /** Stretched 模式的锚点/枢轴静态偏移（屏幕二维；替代下面的通用 pivot 公式） */
      let stretchedBaseX = 0;
      let stretchedBaseY = 0;
      if (this.rMode === 1) {
        /**
         * Stretched Billboard —— **按 Unity 2022.3.62 实测修正（2026-12-20）**。
         *
         * 旧实现照 Cocos `computeVertPos`：把 **V 轴**对齐速度、长度沿 V 轴。用本机
         * Unity 2022.3.62 BakeMesh 实测（`D:\Unity\exp\pprobe\stretch_probe*.txt`）：
         *   - Unity 把 **U 轴（贴图水平轴）** 沿速度方向，长度也沿 U（长度 =
         *     `|v|·velocityScale + lengthScale·sizeY`，**用 Y 尺寸**）；
         *   - V 轴（贴图竖直轴）与速度垂直，长度 = `sizeX`；且 U/V 轴整体随
         *     `lengthScale` 的符号翻转（`lengthScale<0` ⇒ U 指 +速度、V 指 +逆时针90°；
         *     `lengthScale>0` ⇒ 两者都反向）；
         *   - quad 的 U=0 边锚在粒子位置（u∈[0,1] 沿 U 轴），V 居中（v∈[0,1]）；
         *   - pivot 在速度坐标系里：`pivot.x × sizeX × perp`（perp = 速度逆时针90°）
         *     `+ pivot.y × 2 × sizeY × dir`；`startRotation` 被统一忽略（旧实现已对）。
         *
         * 映射到本引擎的通用顶点式 `pos + sx·A + sy·B + (ox,oy)`：
         *   `u=(sx+1)/2`、`v-0.5=sy/2` ⇒ `A = ½·Uvec`、`B = ½·Vvec`、
         *   `(ox,oy) = ½·Uvec + pivot偏移`。Uvec/Vvec 定义如下：
         *     `Uvec = -len · dir`
         *     `Vvec = -sign(len) · perp · sizeX`（`perp = (-dir.y, dir.x)`）
         * 实测 pivot 的 y 偏移因子是 **2×sizeY**（而 x 是 1×sizeX），不要"想当然"改 1×。
         */
        const vvx1 = p.rvx;
        const vvy1 = p.rvy;
        const vl1 = Math.hypot(vvx1, vvy1);
        const ux1 = vl1 > 1e-6 ? vvx1 / vl1 : 1;
        const uy1 = vl1 > 1e-6 ? vvy1 / vl1 : 0;
        const len = vl1 * this.rVelScale + this.rLenScale * sY2;
        const sgn = len < 0 ? -1 : 1;
        const uVecX = -len * ux1;
        const uVecY = -len * uy1;
        const vVecX = -sgn * -uy1 * sX2; // = sgn*uy1*sizeX（perp 的 x = -uy）
        const vVecY = -sgn * ux1 * sX2; // perp 的 y = ux
        aXX = 0.5 * uVecX;
        aXY = 0.5 * uVecY;
        aYX = 0.5 * vVecX;
        aYY = 0.5 * vVecY;
        stretchedBaseX =
          0.5 * uVecX + this.pvX * sX2 * -uy1 + this.pvY * 2 * sY2 * ux1;
        stretchedBaseY =
          0.5 * uVecY + this.pvX * sX2 * ux1 + this.pvY * 2 * sY2 * uy1;
      } else {
        aXX = this.uAxX * sX2;
        aXY = this.uAxY * sX2;
        aYX = this.uAyX * sY2;
        aYY = this.uAyY * sY2;
      }
      /** 枢轴偏移（**直径的倍数** ⇒ 与上面用的"当前帧直径"同源） */
      const ox = this.rMode === 1 ? stretchedBaseX : this.pvX * sX2;
      const oy = this.rMode === 1 ? stretchedBaseY : this.pvY * sY2;
      /** 逐轴镜像：用出生抽签的 `p.vmix` 判定（**不**额外消耗 rng ⇒ 既有抽签序列零回归） */
      const flipU = this.rFlipX > 0 && mixFor(p.vmix, MIX_FLIP_X) < this.rFlipX;
      const flipV = this.rFlipY > 0 && mixFor(p.vmix, MIX_FLIP_Y) < this.rFlipY;
      const meshUse =
        this.rMode === 4 && !!(this.rMeshPos && this.rMeshUv && this.rMeshIdx);
      if (meshUse) {
        /**
         * Mesh 档：顶点**直接用 mesh 的坐标 × 当前帧尺寸**（`mesh.scale` 是数据层旋钮）。
         * 依据 = Cocos `matFromRTS(rot, pos, compScale)`，其中 `compScale = scale × size`
         * ⇒ 与本引擎 quad 的"单位几何 × 尺寸"完全同构。⚠️ **不做归一化**：
         *   `FX_Model_ZC_Plane13` extent ≈ 3.96×1.76 远超"直径 1"，归一化会把它缩小近 4 倍。
         *
         * ★ `RenderAlignment = Velocity`（Lilyiro_S5 蝴蝶，Unity 2022.3 BakeMesh 实测）：
         *   最终朝向不是屏幕 2D 旋转，而是
         *     `R_world = LookRotation(v_world, up=(0,1,0)) * Ry(eulerY) * Rx(eulerX) * Rz(eulerZ)`
         *   （Unity 的 Euler 顺序 Z→X→Y；相机正视下 up=+Y）。节点四元数只参与
         *   模拟本地速度/位置投影，不额外左乘到 Mesh 图元上——速度已经包含节点朝向。
         *   `p.euler*` 初值来自 `startRotation3D`（缺省仅 Z），并在 step 中累计
         *   `rotationOverLifetime.separateAxes` 的角速度。其余档保持旧路径逐位不变。
         */
        let meshVel = false;
        let mv00 = 1;
        let mv01 = 0;
        let mv10 = 0;
        let mv11 = 1;
        if (this.rAlignVel) {
          meshVel = true;
          let zvx = p.rvx;
          let zvy = p.rvy;
          let zvz = p.rvz;
          let vlen = Math.sqrt(zvx * zvx + zvy * zvy + zvz * zvz);
          if (vlen <= 1e-9) {
            zvx = p.vx;
            zvy = p.vy + p.gvy;
            zvz = p.vz;
            vlen = Math.sqrt(zvx * zvx + zvy * zvy + zvz * zvz);
          }
          let qxx = 1,
            qxy = 0,
            qxz = 0;
          let qyx = 0,
            qyy = 1,
            qyz = 0;
          let qzx = 0,
            qzy = 0,
            qzz = 1;
          if (vlen > 1e-9) {
            qzx = zvx / vlen;
            qzy = zvy / vlen;
            qzz = zvz / vlen;
            const xl = Math.hypot(qzz, qzx);
            if (xl > 1e-6) {
              qxx = qzz / xl;
              qxy = 0;
              qxz = -qzx / xl;
            } else {
              qxx = 1;
              qxy = 0;
              qxz = 0;
            }
            qyx = qzy * qxz - qzz * qxy;
            qyy = qzz * qxx - qzx * qxz;
            qyz = qzx * qxy - qzy * qxx;
          }
          const ex = p.eulerX;
          const ey = p.eulerY;
          const ez = p.eulerZ;
          const cxE = Math.cos(ex);
          const sxE = Math.sin(ex);
          const cyE = Math.cos(ey);
          const syE = Math.sin(ey);
          const czE = Math.cos(ez);
          const szE = Math.sin(ez);
          // R = Ry(ey) * Rx(ex) * Rz(ez) 的前两列（本地 X/Y 轴在模拟本地空间中的方向）
          const vXx = cyE * czE + syE * sxE * szE;
          const vXy = cxE * szE;
          const vXz = -syE * czE + cyE * sxE * szE;
          const vYx = -cyE * szE + syE * sxE * czE;
          const vYy = cxE * czE;
          const vYz = syE * szE + cyE * sxE * czE;
          // 投影到屏幕 XY：Q * R（mesh 本地 z=0 ⇒ 只看前两列）
          mv00 = qxx * vXx + qyx * vXy + qzx * vXz;
          mv01 = qxx * vYx + qyx * vYy + qzx * vYz;
          mv10 = qxy * vXx + qyy * vXy + qzy * vXz;
          mv11 = qxy * vYx + qyy * vYy + qzy * vYz;
        }
        const mp = this.rMeshPos!;
        const mu = this.rMeshUv!;
        const mi = this.rMeshIdx!;
        const mk = this.rMeshScale;
        for (let q = 0; q < mi.length; q++) {
          const vi = mi[q];
          /**
           * ★ **必须乘当前帧尺寸**（`sX2` / `sY2` = 直径）—— mesh 的坐标是"图元自己的
           *   尺度"，与 quad 的"单位几何"不同，所以 `sX2` / `sY2` 要在**这里**乘，
           *   而不能像 quad 分支那样折进 `aXX/aYX`（那两个在 mesh 分支里根本不参与）。
           */
          const lx0 = mp[vi * 2 + 0] * mk * sX2 + ox;
          const ly0 = mp[vi * 2 + 1] * mk * sY2 + oy;
          let px: number;
          let py: number;
          if (meshVel) {
            px = mv00 * lx0 + mv01 * ly0;
            py = mv10 * lx0 + mv11 * ly0;
          } else {
            /** P1 3D 轴投影：本地 X/Y 基经相机系 X/Y 旋转后投影到屏幕（缺省不读） */
            const lx = p.tiltOn ? lx0 * p.txx + ly0 * p.tyx : lx0;
            const ly = p.tiltOn ? lx0 * p.txy + ly0 * p.tyy : ly0;
            px = lx * cs - ly * sn;
            py = lx * sn + ly * cs;
            if (useNqLocal) {
              const nx = this.nbxX * px + this.nbyX * py;
              const ny = this.nbxY * px + this.nbyY * py;
              px = nx;
              py = ny;
            }
          }
          pos[n * 3 + 0] = cx + px;
          pos[n * 3 + 1] = cy + py;
          pos[n * 3 + 2] = 0;
          const uu = flipU
            ? this.rMeshUMin + this.rMeshUMax - mu[vi * 2 + 0]
            : mu[vi * 2 + 0];
          const vv2 = flipV
            ? this.rMeshVMin + this.rMeshVMax - mu[vi * 2 + 1]
            : mu[vi * 2 + 1];
          /** 材质槽 Tiling/Offset 在漂移之后施加（Unity `_Texture_ST` / `_mask_ST`） */
          const tu0 = uu + du;
          const tv0 = vv2 + dv;
          uvs[n * 2 + 0] = tu0 * this.texScaleX + this.texOffX;
          uvs[n * 2 + 1] = tv0 * this.texScaleY + this.texOffY;
          muvs[n * 2 + 0] = uu * this.maskScaleX + this.maskOffX;
          muvs[n * 2 + 1] = vv2 * this.maskScaleY + this.maskOffY;
          als[n] = al;
          scs[n * 4 + 0] = cr;
          scs[n * 4 + 1] = cg;
          scs[n * 4 + 2] = cb;
          scs[n * 4 + 3] = ca;
          if (rds) {
            const ro = n * 4;
            rds[ro] = uu;
            rds[ro + 1] = vv2;
            rds[ro + 2] = rdWeight;
            rds[ro + 3] = 0;
          }
          n++;
        }
      } else {
        // 两个三角形（每顶点 3 float 位置 + 2+2 float uv + 1 float alpha）
        // 四个角的符号 × 象限序**必须严格对应**（常量表在模块顶部，不再每粒子新建）
        for (let q = 0; q < 6; q++) {
          const sx = QUAD_SX[q];
          const sy = QUAD_SY[q];
          const lx0 = sx * aXX + sy * aYX + ox;
          const ly0 = sx * aXY + sy * aYY + oy;
          /** P1 3D 轴投影：本地 X/Y 基经相机系 X/Y 旋转后投影到屏幕（缺省不读） */
          const lx = p.tiltOn ? lx0 * p.txx + ly0 * p.tyx : lx0;
          const ly = p.tiltOn ? lx0 * p.txy + ly0 * p.tyy : ly0;
          let px = lx * cs - ly * sn;
          let py = lx * sn + ly * cs;
          if (useNqLocal) {
            const nx = this.nbxX * px + this.nbyX * py;
            const ny = this.nbxY * px + this.nbyY * py;
            px = nx;
            py = ny;
          }
          pos[n * 3 + 0] = cx + px;
          pos[n * 3 + 1] = cy + py;
          pos[n * 3 + 2] = 0;
          const qu = QUAD_U[q] ? u1 : u0;
          const qv = QUAD_V[q] ? v1 : v0;
          const uu = flipU ? u0 + u1 - qu : qu;
          const vv2 = flipV ? v0 + v1 - qv : qv;
          /** 材质槽 Tiling/Offset 在漂移之后施加（Unity `_Texture_ST` / `_mask_ST`） */
          const tu0 = uu + du;
          const tv0 = vv2 + dv;
          uvs[n * 2 + 0] = tu0 * this.texScaleX + this.texOffX;
          uvs[n * 2 + 1] = tv0 * this.texScaleY + this.texOffY;
          // `_mask` 走 `maskUV = in_TEXCOORD0`（不含漂移），只叠自身的 `_mask_ST`
          muvs[n * 2 + 0] = uu * this.maskScaleX + this.maskOffX;
          muvs[n * 2 + 1] = vv2 * this.maskScaleY + this.maskOffY;
          als[n] = al;
          // ★ 写的是「startColor × colorBySpeed」的合成值（见上方 ColorBySpeed 段）
          scs[n * 4 + 0] = cr;
          scs[n * 4 + 1] = cg;
          scs[n * 4 + 2] = cb;
          scs[n * 4 + 3] = ca;
          if (rds) {
            const ro = n * 4;
            rds[ro] = uu;
            rds[ro + 1] = vv2;
            rds[ro + 2] = rdWeight;
            rds[ro + 3] = 0;
          }
          n++;
        }
      }
    }

    /**
     * P1 `dieWithParticles=false`：活粒子循环后追加 detached 丝带（冻结颜色/宽度，
     * 头端按移除后年龄经 colorOverLifetime alpha 继续衰减；点数由 step 淘汰）。
     */
    if (this.detachedTrails.length > 0) {
      for (let di = 0; di < this.detachedTrails.length; di++) {
        const d = this.detachedTrails[di];
        if (d.count < 1) {
          continue;
        }
        const dl = Number.isFinite(d.tl) && d.tl > 0 ? d.tl : this.trailLife;
        const hAge = Math.min(1, Math.max(0, (this.systemTime - d.ht) / dl));
        const trailDstD = trailSep ? trailRegionBase + trailCount : n;
        const trailEndD = this.appendTrailRibbon(
          pos,
          uvs,
          muvs,
          als,
          scs,
          rds,
          trailDstD,
          d.hx,
          d.hy,
          hAge,
          d.trail,
          d.head,
          d.count,
          d.hw,
          d.cr,
          d.cg,
          d.cb,
          d.ca,
          d.baseA,
          d.rdw,
          d.headU,
          d.cmix,
          dl,
          false
        );
        if (trailSep) trailCount = trailEndD - trailRegionBase;
        else n = trailEndD;
      }
    }

    if (trailSep) {
      if (trailCount > 0) {
        const dst = n;
        pos.copyWithin(
          dst * 3,
          trailRegionBase * 3,
          (trailRegionBase + trailCount) * 3
        );
        uvs.copyWithin(
          dst * 2,
          trailRegionBase * 2,
          (trailRegionBase + trailCount) * 2
        );
        muvs.copyWithin(
          dst * 2,
          trailRegionBase * 2,
          (trailRegionBase + trailCount) * 2
        );
        als.copyWithin(dst, trailRegionBase, trailRegionBase + trailCount);
        scs.copyWithin(
          dst * 4,
          trailRegionBase * 4,
          (trailRegionBase + trailCount) * 4
        );
        if (rds) {
          rds.copyWithin(
            dst * 4,
            trailRegionBase * 4,
            (trailRegionBase + trailCount) * 4
          );
        }
        // Trail material ST + `_UV_t` drift (texture UV) and _mask_ST (mask UV):
        // appendTrailRibbon emitted raw base UVs when trailSep is on.
        const driftU = this.trailDriftX * this.systemTime;
        const driftV = this.trailDriftY * this.systemTime;
        for (let k = 0; k < trailCount; k++) {
          const i2 = (dst + k) * 2;
          const baseU = uvs[i2];
          const baseV = uvs[i2 + 1];
          uvs[i2] = (baseU + driftU) * this.trailTexScaleX + this.trailTexOffX;
          uvs[i2 + 1] =
            (baseV + driftV) * this.trailTexScaleY + this.trailTexOffY;
          muvs[i2] = baseU * this.trailMaskScaleX + this.trailMaskOffX;
          muvs[i2 + 1] = baseV * this.trailMaskScaleY + this.trailMaskOffY;
        }
      }
      const total = n + trailCount;
      this.geometry.clearGroups();
      if (n > 0) this.geometry.addGroup(0, n, 0);
      if (trailCount > 0) this.geometry.addGroup(n, trailCount, 1);
      n = total;
    }

    /**
     * ★ 只上传「本帧真正写到的那一段」（2026-10-20 性能）。
     *
     * 此前只置 `needsUpdate`、不设 `updateRange`（其默认 `count = -1`）⇒ three 每次都按
     * **整块缓冲**上传，尺寸等于 `maxNumParticles × vpp`，与实际活跃顶点数无关。
     *
     * ★ 本工程的真实体量（2026-10-21 按 config.json 实测，勿再凭印象写大数）：
     *   8 组粒子的 `maxNumParticles` 依次是 7 / 1 / 15 / 1 / 10 / 10 / 1 / 1，全部 6 顶点/粒子、
     *   5 个属性共 12 float/顶点 ⇒ **整块全量合计 12.94 KB/帧**；改成区间上传后降到
     *   **9.99 KB/帧**，省 **20.7%**（按 60 fps；再叠加空帧早退共 22.8%，
     *   0.05 步长下是 12.94 → 9.93、共 23.3%）。
     *   单组最大的是 `niao`（max = 15，4.22 → 1.55 KB/帧），其余组整块也才 0.28 ~ 2.81 KB。
     *
     * 语义依据（three r149 `WebGLAttributes.updateBuffer`）：
     * - `updateRange` 的单位是**数组元素**，不是字节 ⇒ 按各属性的 `itemSize` 换算；
     * - `count === -1` 才走整块 `bufferSubData`，否则走区间上传；
     * - 上传后 three 会把 `count` 复位成 `-1` ⇒ 必须**每帧**重新设置。
     *
     * 尾部残留的旧顶点不会被画到：`setDrawRange(0, n)` 已把绘制范围钳死。
     * `n === 0` 时整块跳过，避免发一次零长度的 `bufferSubData`。
     *
     * ⚠️ 隐含契约（`n === 0` 时不标脏 ⇒ `count` 保留上一帧的值）：
     *   今天读不到这个陈旧值，因为全文件**只有这 5 处**给这 5 个属性标脏（`needsUpdate`），
     *   而每一处都在同一行之前把 `updateRange` 设好了。若将来要在别处给它们标脏，
     *   必须连 `updateRange` 一起设 —— 否则 three 会按一个偏小的陈旧区间静默少传。
     *
     * ⚠️ 版本耦合：`updateRange` 在 three **r159** 起被 `addUpdateRange()` / `updateRanges`
     *   取代。r159 ~ r168 仍保留一个会打弃用警告的 getter，`updateBuffer` 照旧读
     *   `_updateRange` ⇒ 功能不变、只是每帧多一条 warn；**r169 起彻底移除**，那时这里
     *   会变成对 `undefined` 赋值而抛错。升级 three 时先改这一段。
     */
    if (n > 0) {
      this.posAttr.updateRange.offset = 0;
      this.posAttr.updateRange.count = n * 3;
      this.posAttr.needsUpdate = true;
      this.uvTexAttr.updateRange.offset = 0;
      this.uvTexAttr.updateRange.count = n * 2;
      this.uvTexAttr.needsUpdate = true;
      this.uvMaskAttr.updateRange.offset = 0;
      this.uvMaskAttr.updateRange.count = n * 2;
      this.uvMaskAttr.needsUpdate = true;
      this.alphaAttr.updateRange.offset = 0;
      this.alphaAttr.updateRange.count = n;
      this.alphaAttr.needsUpdate = true;
      this.startColAttr.updateRange.offset = 0;
      this.startColAttr.updateRange.count = n * 4;
      this.startColAttr.needsUpdate = true;
      if (this.rdAttr) {
        this.rdAttr.updateRange.offset = 0;
        this.rdAttr.updateRange.count = n * 4;
        this.rdAttr.needsUpdate = true;
      }
    }
    this.geometry.setDrawRange(0, n);
    this.geometryDirty = false;
  }

  /* ── 只读快照（验收脚本 / HUD 用，不改行为）────────────────────────── */

  /**
   * 当前帧 `_Texture` 的 UV 平移量（CustomData + `_UV_t`）。
   *
   * ★ 为什么要暴露它：`in_TEXCOORD1 ≡ Custom1.xy` 是扫光复现里**唯一未能直读**的
   * 关键假设（逻辑锁定）。判据只能是"实现后扫过行程 = 0.6028 UV / 1.5 s、方向从左到右"，
   * 而行程必须从**运行时真值**读，不能靠读代码自己算一遍（那就成了自证）。
   * 这里直接复用 `buildGeometry` 用的同一套求值，保证快照与真实渲染一致。
   */
  public getUvOffset = (): { u: number; v: number } => {
    const c = this.cfg;
    const driftX = Number.isFinite(c.uv.driftX) ? c.uv.driftX : 0;
    const driftY = Number.isFinite(c.uv.driftY) ? c.uv.driftY : 0;
    let u = driftX * this.systemTime;
    let v = driftY * this.systemTime;
    if (this.cdOn && this.particles.length > 0) {
      const p = this.particles[0];
      const pr = p.age / p.life;
      if (this.cdCurveX) u += lifeMul(this.cdCurveX, pr);
      if (this.cdCurveY) v += lifeMul(this.cdCurveY, pr);
    }
    return { u, v };
  };

  public getSnapshot = () => {
    const useSize = !!(this.cfg.sizeModule && this.cfg.sizeModule.enabled);
    return {
      name: this.cfg.name,
      count: this.particles.length,
      max: this.cfg.maxNumParticles,
      z: this.mesh.position.z,
      blend: this.cfg.blend,
      texture: this.cfg.textureFileName,
      groupAngleDeg: this.groupAngle / DEG2RAD,
      systemTime: this.systemTime,
      ringBufferMode: this.ringMode,
      simulationSpace: this.simWorld ? 'world' : 'local',
      cullingMode: this.cullingMode,
      cullingPaused: this.cullingPaused,
      catchupSec: this.catchupAcc,
      sortMode: this.sortMode,
      trailTextureMode: this.trailTextureMode,
      vertices: this.geometry.drawRange.count,
      /** `_Texture` 的 UV 平移（见 getUvOffset） */
      uvOffset: this.getUvOffset(),
      particles: this.particles.map((p) => ({
        x: p.x,
        y: p.y,
        vx: p.vx,
        vy: p.vy,
        age: p.age,
        life: p.life,
        size:
          p.sizeX *
          (useSize
            ? lifeMul(this.cfg.sizeModule.curve, p.age / p.life, p.vmix)
            : 1),
        sizeY:
          p.sizeY *
          (useSize
            ? this.sizeSepY
              ? lifeMul(
                  this.sizeSepY,
                  p.age / p.life,
                  mixFor(p.vmix, MIX_SIZE_Y)
                )
              : lifeMul(this.cfg.sizeModule.curve, p.age / p.life, p.vmix)
            : 1),
        /** P1 3D 轴投影基 [localX.x, localX.y, localY.x, localY.y]；未启用为 null */
        tiltBasis: p.tiltOn ? [p.txx, p.txy, p.tyx, p.tyy] : null,
        rotDeg: p.rot / DEG2RAD,
        /** 出生抽定的 startColor（RGBA，终生不变；见 Particle.sc） */
        sc: [p.sc[0], p.sc[1], p.sc[2], p.sc[3]],
        /**
         * P2：本帧总速度大小（世界单位/秒；见 Particle.spd）。
         * 三个 by-speed 模块的 `rate` 就由它归一化而来 —— 验收脚本读它即可复算，
         * 不必在测试里重抄一遍公式（那样就成了自证）。
         */
        spd: p.spd,
        /** P2：z 坐标 / z 速度（世界单位；只有 z 类模块启用时才可能非 0） */
        z: p.z,
        vz: p.vz,
        /** 逐粒子抽签系数（验收脚本复算 alphaMix / 双曲线用） */
        vmix: p.vmix,
        /** 本地→世界 Z 旋角（度）；盒形发射器专用，锥形/圆形恒 0（见 Particle.localRot） */
        localRotDeg: p.localRot / DEG2RAD,
        /** 序列帧号（渲染真值；见 Particle.uvFrame）。`-1` = 未启用 */
        uvFrame: p.uvFrame,
        /**
         * 丝带轨迹点数（`trail01` 这类；未启用丝带时恒为 0）。
         * 验收脚本用它判断"丝带是否真的在积累"（应为 2~`trail.maxPoints`，
         * 且 `step()` 里受 `trail.lifetime` 截断）。
         */
        trailPts: p.trailCount,
        /** 丝带有效半宽（世界单位；含 sizeAffectsWidth 乘子）；未启用时为 0 */
        trailHalfWidth: p.trHw,
      })),
    };
  };

  public getMesh = (): THREE.Mesh => this.mesh;

  /* ── 「动作 → 额外特效」钩子用的能力（2026-10-14）───────────────────── */

  /**
   * **从头重播本系统**（清空已有粒子 + 复位系统时钟 + 重新预热）。
   *
   * 用途：`config.actionEffects` 把某条动作绑到本组粒子时，动作每次触发都要
   * "完整播一遍"，而不是接着上一轮的相位继续跑。
   *
   * ## 复位的字段（必须全部复位，漏一个就会"播出来但不是从头"）
   * - `particles`：清空 ⇒ 旧粒子不会与新一轮叠在一起；
   * - `systemTime` / `emitAcc` / `burstFired` / `emittedInBatch` / `batchCount`：
   *   发射相关的时钟与记账 ⇒ `startDelay`、burst 的 `time`、周期序号都从 0 重新算；
   * - `groupAngle`：整组自转（摩天轮轮毂）回到初始相位；
   * - `buildGeometry()`：清空后立刻把顶点数刷成 0，避免**这一帧**还残留上一轮的四边形。
   *
   * ## ★ 为什么**不**复位 `rng`
   *
   * 粒子随机数发生器保留当前状态 —— 每次重播的粒子分布**不重复**。
   * 这与 Unity 一致（Unity 的随机种子在系统实例化时就定了，重播不会重掷）。
   * ⚠️ 若把 `rng` 也复位，同一动作连点两次会得到**逐帧完全相同**的两簇粒子，
   * 观感上是"卡住重放"，反而更像 bug。
   *
   * ## ★ 为什么**不**碰 `mesh.visible`
   *
   * 本组的可见性由 `update()` 每帧按"有没有存活粒子 / 有没有在发射"自行维护
   * （见 `update` 的实现）⇒ 重播后它会在下一帧自动变可见，不需要外部干预；
   * 外部硬置 `visible=true` 反而会与那套逻辑打架。
   *
   * @param rePrewarm 是否重新跑 `prewarm()`（缺省 **true**，与开场行为一致）。
   *   ⚠️ `prewarm` 是"模拟到稳态"的重活（最长 30 s 的定步长），只建议对本系统
   *   本来就配了 `prewarm: true` 的组开；缺省 true 时构造里也会按 `cfg.prewarm` 判定。
   */
  public restart = (rePrewarm?: boolean): void => {
    /** P5-b：重播父系统时先把所有子实例清空（含 detached 轨迹），勿触发 death 事件 */
    this.clearSubEmitterInstances();
    // ★ 先"开跑"：`autoplay: false` 的组靠这一步开始工作（见 `started` 的注释）
    this.started = true;
    this.particles.length = 0;
    this.detachedTrails.length = 0;
    this.systemTime = 0;
    this.groupAngle = 0;
    this.emitAcc = 0;
    this.emitDistAcc = 0;
    this.catchupAcc = 0;
    this.cullingPaused = false;
    this.resetCullHistory();
    this.emitterMotionDx = 0;
    this.emitterMotionDy = 0;
    this.lastEmitterX = this.mesh.position.x;
    this.lastEmitterY = this.mesh.position.y;
    this.lastEmitterMat = emitterMat2Of(this.mesh);
    this.burstFired = {};
    this.emittedInBatch = 0;
    this.batchCount = 1;
    // startDelay 随机档每次重播重新抽样（数值档无副作用、不消耗 rng）
    this.startDelayVal = this.sampleStartDelay();
    // 先按当前（空）状态刷一次顶点，保证"这一帧就是空的"
    this.geometryDirty = true;
    this.buildGeometry();
    const want = typeof rePrewarm === 'boolean' ? rePrewarm : this.cfg.prewarm;
    if (want) {
      this.prewarm();
      this.buildGeometry();
    }
  };

  /**
   * **只把它"开跑"，不复位任何状态**（2026-10-14）。
   *
   * 用途 = `config.actionEffects[].restart === false`：语义是"这条动作第一次触发时把它
   * 拉起来，之后让它按自己的自然周期继续跑"，而不是"每触发一次就重播一遍"。
   * 与 `restart()` 的**唯一**区别：不清粒子、不归零时钟、不预热。
   *
   * ★ 为什么不能拿 `restart(false)` 顶替：`restart()` 无论第一参是什么都会
   *   `systemTime = 0` + 清空 `particles`（见其实现）⇒ 那是"重播"，不是"别重播"。
   *   要表达"别重播"就必须有一个**不碰状态**的入口，故单开这一个方法。
   */
  public ensureStarted = (): void => {
    // 从停止态第一次起播时抽样随机 startDelay（与 restart() 同语义）；
    // 已经开跑时重复调用不碰状态/不消耗 rng。
    if (!this.started) {
      this.startDelayVal = this.sampleStartDelay();
    }
    this.started = true;
  };

  /**
   * **清空并停止本系统**（动作特效切走时用，2026-12-20）。
   *
   * 动作特效 prefab 在游戏里挂在动作实体下，动作切换时旧实例会被销毁；壁纸里的
   * 粒子组是常驻的，如果只在新动作**有绑定**时 `restart()`，切到没有特效的动作
   * （`chat` / `touch1`）或回到 idle 后，旧动作尚未到点的 `startDelay` 爆发
   * （如 Colcher greet 的第二波 11.3 s）仍会在之后凭空出现。
   * 与 `restart()` 的区别：不置 `started=true`、不预热，只把粒子/时钟清空并立即
   * 刷成空顶点；下次 `restart()` / `ensureStarted()` 再重新开跑。
   */
  public clear = (): void => {
    /** P5-b：清空父系统时连带清空所有子实例（不触发 death 回调） */
    this.clearSubEmitterInstances();
    this.started = false;
    this.particles.length = 0;
    this.detachedTrails.length = 0;
    this.systemTime = 0;
    this.groupAngle = 0;
    this.emitAcc = 0;
    this.emitDistAcc = 0;
    this.catchupAcc = 0;
    this.cullingPaused = false;
    this.resetCullHistory();
    this.emitterMotionDx = 0;
    this.emitterMotionDy = 0;
    this.lastEmitterX = this.mesh.position.x;
    this.lastEmitterY = this.mesh.position.y;
    this.lastEmitterMat = emitterMat2Of(this.mesh);
    this.burstFired = {};
    this.emittedInBatch = 0;
    this.batchCount = 1;
    // 停止后清掉旧的随机延时（0 = 未抽样）；下次 ensureStarted()/restart() 会重新抽样
    this.startDelayVal = 0;
    this.geometryDirty = true;
    this.buildGeometry();
  };

  /** 验收脚本的钩子：直接调用真身做 curl 散度判据，避免"手抄复刻" */
  public static __noise = {
    perlin3,
    psi,
    psiLayer,
    noiseScalar,
    curl3,
    addLayerCurl,
    divCurlNumerical,
    NOISE_EPS,
  };
}
