/**
 * 回归 133：**同一骨架插槽必须共面（SkeletonMesh.zOffset = 0）**（2026-12-25，TODO §1.6）
 *
 * 根因：`threejs-spine` 的 `SkeletonMesh` 默认 `zOffset = 0.1`，每绘制一个附件就把
 * 顶点局部 z 递增 0.1（第 k 个附件 z = k * 0.1）；壁纸是透视相机，同一骨架内不同 z
 * 会被投到不同屏幕位置 —— Freesia_S5 `greet` 手掌 `BU4`(z=12.4) 相对袖口 `BU8`(z=2.3)
 * 横向偏 5.83 渲染像素。Spine PRO 把全部插槽画在同一平面，无此现象。
 *
 * 钉住：
 *   A. `src/animator/SpineAnimator.ts` 在构造 `SkeletonMesh` 后设置 `zOffset = 0`，
 *      且这是 `src/` 里唯一的 `zOffset` 赋值入口；
 *   B. 真实运行时默认 `zOffset` 仍是 0.1，真实骨架（仓库内 S9 demo）几何 z 跨多个平面
 *      （防止上游默认值或测试前提变化后失去保护意识）；
 *   C. 置 0 后所有批次的所有顶点 z 严格为 0，顶点/索引数量与置 0 前一致；
 *   D. 透视相机下，默认非共面 z 对同一骨架不同顶点的投影位移可达像素级（>1px），
 *      共面后位移严格为 0。
 *
 * 用法（仓库根目录，不需要任何外部素材）：
 *   npx ts-node --transpile-only _regress/133_回归_骨架插槽共面.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  AtlasAttachmentLoader,
  SkeletonBinary,
  SkeletonMesh,
  TextureAtlas,
} from 'threejs-spine-3.8-runtime-es6';

(global as any).WebGLRenderingContext = { DYNAMIC_DRAW: 35048 };

const ROOT = path.resolve(__dirname, '..');
let pass = 0;
let fail = 0;
const ok = (name: string, cond: boolean, detail = ''): void => {
  if (cond) {
    pass++;
    console.log('  PASS  ' + name + (detail ? '  ' + detail : ''));
  } else {
    fail++;
    console.log('  FAIL  ' + name + (detail ? '  ← ' + detail : ''));
  }
};

/* ══════════════════════════════════════════════════════════════════════════
 * A. 源码接线（静态）
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nA. SpineAnimator 源码接线');

const spineSrc = fs.readFileSync(
  path.join(ROOT, 'src', 'animator', 'SpineAnimator.ts'),
  'utf8'
);
const ctorAt = spineSrc.indexOf('new threejsSpine.SkeletonMesh(');
const setAt = spineSrc.indexOf('this.skeletonMesh.zOffset = 0;');
ok(
  'A1 构造 SkeletonMesh 之后设置 zOffset = 0',
  ctorAt >= 0 && setAt > ctorAt,
  `ctor@${ctorAt} set@${setAt}`
);
const assignMatches = spineSrc.match(/\.zOffset\s*=/g) || [];
ok(
  'A2 SpineAnimator 里只有一处 zOffset 赋值',
  assignMatches.length === 1,
  `count=${assignMatches.length}`
);
const srcDir = path.join(ROOT, 'src');
const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return walk(p);
    return /\.(ts|js)$/.test(d.name) ? [p] : [];
  });
const otherZOffset = walk(srcDir)
  .filter((p) => !p.endsWith('SpineAnimator.ts'))
  // 独立探针引擎入口：刻意在 A/B 间切换 zOffset=0/0.1，不属于运行时引擎
  .filter((p) => path.basename(p) !== 'zOffsetProbe.ts')
  .filter((p) => /\bzOffset\s*=/.test(fs.readFileSync(p, 'utf8')));
ok(
  'A3 src/ 其他运行时文件没有覆盖 zOffset 的赋值（探针入口除外）',
  otherZOffset.length === 0,
  otherZOffset.join(', ')
);

/* ══════════════════════════════════════════════════════════════════════════
 * B/C. 真实运行时 SkeletonMesh：默认非共面 → 置 0 后严格共面
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nB/C. 真实 SkeletonMesh 几何 z');

const assetsDir = path.join(ROOT, 'demo', 'S9_盛夏游乐场', 'assets');
const atlas = new TextureAtlas(
  fs.readFileSync(path.join(assetsDir, 'SoulDress_Asuna_09.atlas'), 'utf8'),
  () => ({
    setFilters() {},
    setWraps() {},
    getImage() {
      return { width: 2048, height: 2048 };
    },
    texture: {},
  })
);
const parser = new SkeletonBinary(new AtlasAttachmentLoader(atlas));
parser.scale = 0.864346;
const data = parser.readSkeletonData(
  fs.readFileSync(path.join(assetsDir, 'SoulDress_Asuna_09.skel'))
);
const mesh = new SkeletonMesh(data);

type Pt = { x: number; y: number; z: number };
const collect = (m: SkeletonMesh) => {
  let verts = 0;
  let indices = 0;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const zs = new Set<number>();
  const pts: Pt[] = [];
  for (const child of m.children as any[]) {
    const geo = child.geometry;
    if (!geo || !geo.index || !geo.attributes || !geo.attributes.position) {
      continue;
    }
    const pos = geo.attributes.position;
    const idx = geo.index.array as ArrayLike<number>;
    const count = Math.min(geo.drawRange.count, idx.length);
    indices += count;
    let maxIndex = 0;
    for (let i = 0; i < count; i++) {
      if (idx[i] > maxIndex) maxIndex = idx[i];
    }
    for (let i = 0; i <= maxIndex; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      pts.push({ x, y, z });
      zs.add(z);
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    verts += maxIndex + 1;
  }
  return { verts, indices, distinctZ: zs.size, minZ, maxZ, pts };
};

mesh.update(0);
const before = collect(mesh);
ok(
  'B1 运行时默认 zOffset = 0.1',
  mesh.zOffset === 0.1,
  `zOffset=${mesh.zOffset}`
);
ok(
  'B2 默认深度下真实骨架几何跨多个 z 平面',
  before.distinctZ > 10 && before.maxZ - before.minZ > 5,
  `distinctZ=${before.distinctZ} range=${(
    before.maxZ - before.minZ
  ).toFixed(2)}`
);
ok(
  'B3 顶点/索引规模足以代表真实骨架',
  before.verts > 1000 && before.indices > 3000,
  `verts=${before.verts} indices=${before.indices}`
);

mesh.zOffset = 0;
mesh.update(0);
const after = collect(mesh);
ok(
  'C1 置 0 后所有批次所有顶点 z 严格为 0',
  after.distinctZ === 1 && after.minZ === 0 && after.maxZ === 0,
  `distinctZ=${after.distinctZ} min=${after.minZ} max=${after.maxZ}`
);
ok(
  'C2 置 0 不改变顶点/索引数量（只改平面，不改几何）',
  after.verts === before.verts && after.indices === before.indices,
  `verts=${after.verts} indices=${after.indices}`
);

/* ══════════════════════════════════════════════════════════════════════════
 * D. 透视相机下的相对投影位移（按壁纸相机口径：z 在 -1300 平面）
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nD. 透视投影位移');

const FOV = 59.255924;
const ASPECT = 1700 / 750;
const WIDTH_PX = 1600;
const CAM_DIST = 1300;
const TAN_HALF = Math.tan((FOV * Math.PI) / 360);
const SCENE_X = -368.4105;
const maxDisplacementPx = (pts: Pt[]): number => {
  let max = 0;
  for (const p of pts) {
    const wx = p.x + SCENE_X;
    const ndcNow = wx / (CAM_DIST - p.z) / (TAN_HALF * ASPECT);
    const ndcFlat = wx / CAM_DIST / (TAN_HALF * ASPECT);
    const px = Math.abs((ndcNow - ndcFlat) * (WIDTH_PX / 2));
    if (px > max) max = px;
  }
  return max;
};
const dBefore = maxDisplacementPx(before.pts);
const dAfter = maxDisplacementPx(after.pts);
ok(
  'D1 默认非共面 z 在透视相机下产生 >1px 的相对屏幕位移',
  dBefore > 1,
  `max=${dBefore.toFixed(2)}px`
);
ok(
  'D2 同平面后相对位移严格为 0',
  dAfter === 0,
  `max=${dAfter}px`
);

console.log(
  '\n' + (fail === 0 ? '✅' : '❌') + ' ' + pass + ' PASS / ' + fail + ' FAIL'
);
process.exit(fail === 0 ? 0 : 1);
