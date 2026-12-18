/**
 * 离线回归总入口（`npm test`）。
 *
 * 扫 `_regress/*_回归_*.ts` 逐个用 `ts-node --transpile-only` 跑，任一退出码非 0
 * 即整体失败。全部门禁脚本都不需要浏览器 / Wallpaper Engine。
 *
 * ## 素材定位（不写死本机路径）
 *
 * `_regress` 里几个脚本需要 config / 骨架 / 构建产物：
 *   - `WK_CONFIG`：未给时优先 `public/assets/config.json`（本机开发素材），
 *     不存在则回退仓库内**已跟踪**的 `demo/S9_盛夏游乐场/assets/config.json`（CI 用）；
 *   - `WK_SKEL`：同理，`public/assets` 下有 `.skel` 取它，否则用 demo S9 的骨架；
 *   - `WK_BUNDLE`：固定 `dist/bundle.js`（`npm test` 的 `npm run build` 刚重建）。
 *
 * ⚠️ `npm test` 先 `npm run build` 再跑本脚本 —— `64/65/67/69/75/76` 都会读
 *    `dist/bundle.js` 做产物断言；不先构建测的是上一次构建产物（审查 P1-13 / TODO #23）。
 *
 * 用法：
 *   npx ts-node --transpile-only scripts/runRegress.ts [过滤子串...]
 *
 * 传参则只跑文件名包含任一子串的脚本（例如 `114`）。
 */
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';

const ROOT = path.resolve(__dirname, '..');
const REGRESS_DIR = path.join(ROOT, '_regress');
const DEMO_ASSETS = path.join(ROOT, 'demo', 'S9_盛夏游乐场', 'assets');
const PUBLIC_ASSETS = path.join(ROOT, 'public', 'assets');

const pickExisting = (candidates: string[]): string | null => {
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return p;
    }
  }
  return null;
};

/** 在目录里找第一个 `.skel`（只需存在一个可被 spine 解析的骨架） */
const firstSkel = (dir: string): string | null => {
  if (!fs.existsSync(dir)) {
    return null;
  }
  const hit = fs
    .readdirSync(dir)
    .filter((f) => /\.[Ss]kel$/.test(f))
    .sort()[0];
  return hit ? path.join(dir, hit) : null;
};

const env = { ...process.env };
if (!env.WK_CONFIG) {
  const cfg =
    pickExisting([
      path.join(PUBLIC_ASSETS, 'config.json'),
      path.join(DEMO_ASSETS, 'config.json'),
    ]) ?? '';
  if (cfg) {
    env.WK_CONFIG = cfg;
  }
}
if (!env.WK_SKEL) {
  const skel = firstSkel(PUBLIC_ASSETS) ?? firstSkel(DEMO_ASSETS) ?? '';
  if (skel) {
    env.WK_SKEL = skel;
  }
}
if (!env.WK_BUNDLE) {
  env.WK_BUNDLE = path.join(ROOT, 'dist', 'bundle.js');
}

if (!fs.existsSync(env.WK_BUNDLE)) {
  console.error(
    '[regress] 找不到 dist/bundle.js —— 请先 `npm run build`（npm test 会自动构建）'
  );
  process.exit(2);
}

const filters = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const all = fs
  .readdirSync(REGRESS_DIR)
  .filter((f) => /^\d+_回归_.*\.ts$/.test(f))
  .sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
const files = filters.length
  ? all.filter((f) => filters.some((x) => f.includes(x)))
  : all;

if (!files.length) {
  console.error('[regress] 没有匹配的回归脚本');
  process.exit(2);
}

/** ts-node CLI 入口（避免依赖 shell 的 PATH / npx.cmd） */
const tsNodeBin = require.resolve('ts-node/dist/bin.js');

console.log(
  `[regress] 将运行 ${files.length} 个脚本  WK_CONFIG=${env.WK_CONFIG}  ` +
    `WK_SKEL=${env.WK_SKEL}  WK_BUNDLE=${env.WK_BUNDLE}`
);

const failed: Array<{ file: string; code: number | null }> = [];

for (const file of files) {
  const full = path.join(REGRESS_DIR, file);
  const started = Date.now();
  console.log(
    '\n══════════════════════════════════════════════════════════════════'
  );
  console.log(`▶ ${file}`);
  console.log(
    '══════════════════════════════════════════════════════════════════'
  );
  const r = spawnSync(process.execPath, [tsNodeBin, '--transpile-only', full], {
    cwd: ROOT,
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
  const ms = Date.now() - started;
  if (r.error) {
    console.error(`[regress] 启动失败 ${file}: ${String(r.error)}`);
    failed.push({ file, code: null });
  } else if (r.status !== 0) {
    console.error(`[regress] ✗ ${file} 退出码 ${r.status} （${ms} ms）`);
    failed.push({ file, code: r.status });
  } else {
    console.log(`[regress] ✓ ${file} （${ms} ms）`);
  }
}

console.log(
  '\n══════════════════════════════════════════════════════════════════'
);
if (failed.length) {
  console.error(`[regress] ${failed.length} / ${files.length} 个脚本失败：`);
  failed.forEach((f) => console.error(`  - ${f.file} (exit ${f.code})`));
  process.exit(1);
}
console.log(`[regress] 全部通过：${files.length} 个脚本`);
