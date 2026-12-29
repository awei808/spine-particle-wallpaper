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

/**
 * **按工程隔离的 localStorage 作用域**（TODO §1.11-1，2026-12-29）。
 *
 * ## 为什么需要它
 *
 * Wallpaper Engine 里所有 web 壁纸共享同一个存储源（`file://`），
 * `localStorage` 并没有像注释里长期假设的那样"按壁纸隔离"。因此
 * `wb.swe.settings.v1` / `wb.events.state.v1` / `wb.swe.eventlog.v1`
 * 会被所有皮肤互相覆盖：在 A 里改了音量，B 也跟着变；A 的冷却/配额还会
 * 把 B 的同 id 事件拦掉。
 *
 * ## 作用域如何推导
 *
 * 运行时唯一稳定、且随工程不同而不同的标识是**当前页面的 URL 目录**
 * （WE 用 `file://` 直接加载每个工程目录下的 `index.html`，本地工程是
 * `.../myprojects/<工程名>/index.html`，工坊工程是
 * `.../workshop/content/431960/<id>/index.html`；测试服务器上则是
 * `http://host/<slug>/index.html`）。取 `location.pathname`：
 *
 *   1. **先**按 URL 语义去掉 fragment / query（`location.pathname` 本身不含
 *      它们，但测试或调用方也可能传完整形态），**再**做 percent-decoding ——
 *      顺序不能反：目录名里的 `%23`（合法文件名 `#`）若先解码再 split 会被
 *      误当成 fragment 截断，导致两个不同工程得到同一个 scope；
 *   2. 统一斜杠、去掉末尾斜杠，再丢掉最后一段文件名得到目录；
 *   3. 目录末段做一个可读 slug（只留字母/数字/中文/`-`/`_`，最多 24 字符）；
 *   4. 对**整个规范化目录路径**做两路 FNV-1a 32 位哈希（16 位十六进制）。
 *
 * 于是 scope 形如 `Akaset_S4-3f2a9c1d8b4e6a70`，同时满足：
 *   - 重载稳定（同一路径永远同一 scope）；
 *   - 不同工程不同（即使末段目录同名，父路径不同哈希也不同）；
 *   - 不写死任何本机路径（只从运行时 `location.pathname` 取）；
 *   - 同一工程下的 `index.html` / `audio-check.html` 共用同一个 scope
 *     （按目录而不是按文件名）。
 *
 * ### 没有 location 时（Node 回归 / 极简桩）
 *
 * `getStorageScope()` 返回 `null`，所有 key 退回**不带后缀的旧 key**。
 * 这既让 `_regress` 里现成的 DOM 桩不必改，也保证老环境照常工作；
 * 真实浏览器/WE 里 `location.pathname` 总是存在，一定走隔离 key。
 *
 * ## 旧全局 key 的迁移（重要）
 *
 * 升级前所有工程共用一份 `wb.swe.settings.v1` 等全局 key，它保存的是
 * **最后写入者**的共享状态，无法追溯属于哪个工程。当前策略：
 *
 *   1. **按 baseKey 独立认领**：每个旧 key 一个独立的 claim key
 *      （`wb.swe.storage.legacyClaim.v1.<baseKey>`，值为认领它的 scope），
 *      不再用一份整表 JSON 做读-改-写（两个工程同时迁不同/相同 key 不会互相
 *      覆盖认领表）；
 *   2. **先认领、再迁移、再复核**：当前工程 scoped key 缺失时：
 *        - 若该 baseKey 已有任何 claim ⇒ 不迁移（含本工程「恢复默认」后的
 *          重载、以及别人已认领的情况）；
 *        - 若旧全局 key 不存在 ⇒ 写一条 tombstone（claim = 当前 scope），
 *          阻止其它旧版壁纸稍后写入旧全局 key 后又在本工程恢复默认重载时
 *          被迁回来；
 *        - 旧全局 key 存在 ⇒ 先写 claim → 回读确认自己获胜 → 复制旧值到
 *          本工程 scoped key → 再回读一次确认仍持有 claim；若期间被别的
 *          scope 抢走，撤销自己刚复制的 scoped 值并放弃本次迁移；若复制
 *          scoped key 本身失败（配额满/瞬时异常），回滚自己写入的 claim
 *          （仅当 claim 仍属于本 scope；无 removeItem 时写空串），让下次
 *          读取可重试，也不阻塞其它工程迁移；
 *   3. 认领后**不再**向其它工程复制旧值，也不会覆盖本工程后续写入的新值
 *      ⇒ 避免把最后写入者的设置污染到所有皮肤，也避免重复迁移；
 *   4. 旧全局 key **不删除**：仍在用旧 bundle 的工程 / 回滚旧版照常读写，
 *      诊断脚本也还能看到它；
 *   5. 「恢复默认」只删本工程 scoped key，不碰旧全局 key、claim key 或其它工程；
 *      由于已有 claim/tombstone，重载后不会把旧值又迁回来。
 *
 * 代价：旧全局值只能归给升级后**第一个完成认领**的工程（无法判断原属主）。
 * 这是共享存储本身丢失了归属信息导致的，无法两全；选择了「不扩散 + 不丢值」
 * 而不是「每个工程都复制一份」。localStorage 没有 compare-and-set 原语，
 * 上述回读/复核/撤销把并发窗口压到最小（mock 交错回归覆盖常见交错）。
 *
 * 所有函数自身不主动抛异常；只有底层 storage 自身抛出的异常会原样交给
 * 调用方去 warn/回退；损坏 JSON / 缺 localStorage 时安全降级。
 */

/** 每个旧 baseKey 的独立认领 key 前缀（全局，不按工程隔离） */
export const LEGACY_CLAIM_PREFIX = 'wb.swe.storage.legacyClaim.v1.';

/** 某个旧 baseKey 的认领 key（独立存储，避免整表读-改-写竞态） */
export const legacyClaimKey = (baseKey: string): string =>
  LEGACY_CLAIM_PREFIX + baseKey;

/** scope 与 base key 之间的分隔符（旧 key 都不含 `@`） */
const SCOPE_SEPARATOR = '@';

/** 最小只读/写存储接口（`localStorage`、`LogStorage`、回归桩都满足） */
export type KeyValueStorage = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
};

/** 还支持删除的最小存储接口（`localStorage` / 完整回归桩满足） */
export type RemovableStorage = KeyValueStorage & {
  removeItem: (key: string) => void;
};

/**
 * 取浏览器 `window.localStorage`；不存在或访问被策略禁止时返回 `null`。
 * 不抛异常（`window.localStorage` 的 getter 本身也可能抛）。
 */
export const getBrowserStorage = (): RemovableStorage | null => {
  try {
    if (typeof window === 'undefined') {
      return null;
    }
    const storage = window.localStorage;
    return storage ?? null;
  } catch (e) {
    return null;
  }
};

/** 两个独立的 32 位 FNV-1a（不同 offset/prime）拼成 16 位十六进制 */
const fnv1a = (input: string, offset: number, prime: number): string => {
  let h = offset >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, prime) >>> 0;
  }
  return ('00000000' + h.toString(16)).slice(-8);
};

const hashIdentity = (input: string): string =>
  fnv1a(input, 0x811c9dc5, 0x01000193) +
  fnv1a(input, 0x9e3779b9, 0x85ebca6b);

/** 可读 slug：只保留 ASCII 字母数字、CJK、`-`、`_`，其余折成 `-` */
const sanitizeScopeLabel = (raw: string): string => {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charAt(i);
    const code = raw.charCodeAt(i);
    const isAsciiAlnum =
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122);
    const isCjk = code >= 0x2e80 && code <= 0x9fff;
    if (isAsciiAlnum || isCjk || ch === '-' || ch === '_') {
      out += ch;
    } else {
      out += '-';
    }
  }
  out = out.replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  return out.length > 24 ? out.slice(0, 24) : out;
};

/**
 * **纯函数**：从一个 URL pathname 推导作用域 id；空/非法输入返回 `null`。
 *
 * 规则：先按 URL 语义去掉 fragment/query（**再** decode，避免 `%23` 被误截断）→
 * 统一斜杠 → 去掉末尾斜杠（目录 URL 保留目录）→ 丢掉最后一段文件名（若是目录
 * URL 则保留目录本身）→ 目录末段 slug + 目录全路径哈希。
 * `/a/b/index.html` 与 `/a/b/audio-check.html` 得到同一个 scope。
 */
export const deriveStorageScope = (
  pathname: string | null | undefined
): string | null => {
  if (typeof pathname !== 'string') {
    return null;
  }
  let raw = pathname.trim();
  if (!raw) {
    return null;
  }
  raw = raw.split('#')[0].split('?')[0];
  if (!raw) {
    return null;
  }
  try {
    raw = decodeURIComponent(raw);
  } catch (e) {
    /* 非法 % 序列：按原样继续 */
  }
  raw = raw.replace(/\\/g, '/').replace(/\/+/g, '/');
  if (!raw.startsWith('/')) {
    raw = '/' + raw;
  }
  const directoryUrl = raw.length > 1 && raw.charAt(raw.length - 1) === '/';
  if (raw.length > 1) {
    raw = raw.replace(/\/+$/, '');
  }
  if (raw === '' || raw === '/') {
    raw = '/';
  }
  let dir: string;
  if (raw === '/') {
    dir = '/';
  } else if (directoryUrl) {
    dir = raw;
  } else {
    const i = raw.lastIndexOf('/');
    dir = i > 0 ? raw.slice(0, i) : '/';
  }
  const segment = dir === '/' ? 'root' : dir.slice(dir.lastIndexOf('/') + 1);
  const label = sanitizeScopeLabel(segment) || 'project';
  return label + '-' + hashIdentity(dir);
};

/**
 * 当前运行时的作用域 id；没有可用的 `window.location.pathname` 时返回 `null`
 * （= 退回不带作用域后缀的旧 key，见文件头）。
 *
 * 每次调用都重新读取 `window.location`，不缓存：真实运行里值恒定，回归里可在
 * 同一进程内切换模拟路径验证隔离。
 */
export const getStorageScope = (): string | null => {
  try {
    if (typeof window === 'undefined') {
      return null;
    }
    const loc = (window as unknown as { location?: { pathname?: unknown } })
      .location;
    if (!loc || typeof loc.pathname !== 'string' || !loc.pathname) {
      return null;
    }
    return deriveStorageScope(loc.pathname);
  } catch (e) {
    return null;
  }
};

/**
 * 给一个基础 key 加上当前（或指定）作用域后缀。
 * `scope === null` ⇒ 原样返回基础 key（Node 回归 / 无 location 环境）。
 */
export const scopedStorageKey = (
  baseKey: string,
  scope: string | null = getStorageScope()
): string => (scope ? baseKey + SCOPE_SEPARATOR + scope : baseKey);

/** 读某 baseKey 当前认领者；不存在/损坏/读失败都返回 `null` */
const readClaim = (storage: KeyValueStorage, baseKey: string): string | null => {
  try {
    const raw = storage.getItem(legacyClaimKey(baseKey));
    return typeof raw === 'string' && raw ? raw : null;
  } catch (e) {
    return null;
  }
};

/** 尝试写入认领（调用方负责在写入前后复核）；失败返回 false */
const writeClaim = (
  storage: KeyValueStorage,
  baseKey: string,
  scope: string
): boolean => {
  try {
    storage.setItem(legacyClaimKey(baseKey), scope);
    return true;
  } catch (e) {
    return false;
  }
};

/** 尚无 claim 时写入 tombstone（旧全局 key 不存在的首次读取） */
const claimTombstone = (
  storage: KeyValueStorage,
  baseKey: string,
  scope: string
): void => {
  if (readClaim(storage, baseKey) !== null) {
    return;
  }
  writeClaim(storage, baseKey, scope);
};

/** 撤销自己刚写入的 scoped 副本（有 removeItem 就删，没有则清空值等效撤销） */
const undoScopedCopy = (storage: KeyValueStorage, scopedKey: string): void => {
  try {
    const removable = storage as KeyValueStorage & {
      removeItem?: (key: string) => void;
    };
    if (typeof removable.removeItem === 'function') {
      removable.removeItem(scopedKey);
      return;
    }
  } catch (e) {
    /* removeItem 失败时退回写空串 */
  }
  try {
    storage.setItem(scopedKey, '');
  } catch (e) {
    /* 撤销失败：至少不再把 legacy 返回给本次调用 */
  }
};

/**
 * 回滚自己写入的 claim：**仅当当前 claim 仍等于本 scope** 才释放，避免误删
 * 别的 scope 抢到的认领；无 `removeItem` 时写空串（`readClaim` 视为无 claim）。
 * 用于 scoped 副本写入失败（配额满等）时释放认领，让下次读取可重试且不阻塞
 * 其它工程迁移。
 */
const releaseClaim = (
  storage: KeyValueStorage,
  baseKey: string,
  scope: string
): void => {
  if (readClaim(storage, baseKey) !== scope) {
    return;
  }
  const claimKey = legacyClaimKey(baseKey);
  try {
    const removable = storage as KeyValueStorage & {
      removeItem?: (key: string) => void;
    };
    if (typeof removable.removeItem === 'function') {
      removable.removeItem(claimKey);
      return;
    }
  } catch (e) {
    /* removeItem 失败时退回写空串 */
  }
  try {
    storage.setItem(claimKey, '');
  } catch (e) {
    /* 认领回滚失败：best-effort */
  }
};

/**
 * 读当前作用域下的 key，并在首次遇到本工程 key 缺失时按文件头策略迁移旧全局 key。
 *
 * 底层 storage 读写抛出的异常**原样向上抛**（由 `settingsStore` /
 * `eventOverrides` / `createEventLog` 各自已有的 try/catch 统一降级并 warn）；
 * claim 读写与撤销是 best-effort（失败时不会崩溃）。
 */
export const readScopedItem = (
  baseKey: string,
  storage: KeyValueStorage
): string | null => {
  const scope = getStorageScope();
  if (!scope) {
    return storage.getItem(baseKey);
  }
  const scopedKey = scopedStorageKey(baseKey, scope);
  const current = storage.getItem(scopedKey);
  if (current !== null) {
    /** 本工程已有数据：补一条认领（若尚无），防止以后清空后旧值被迁回 */
    claimTombstone(storage, baseKey, scope);
    return current;
  }

  /** 任何已存在的 claim（含本工程自己的）都表示旧全局 key 已退役 */
  if (readClaim(storage, baseKey) !== null) {
    return null;
  }

  const legacy = storage.getItem(baseKey);
  if (legacy === null) {
    /**
     * 旧全局 key 不存在也要留 tombstone：否则其它旧版壁纸稍后写入旧全局 key 后，
     * 本工程（例如「恢复默认」后重载）又会被当成"首次迁移"迁回旧值。
     */
    claimTombstone(storage, baseKey, scope);
    return null;
  }

  /**
   * 旧全局 key 存在：先认领 → 回读确认自己获胜 → 复制 → 再复核。
   * 写前再查一次 claim，尽量避免覆盖别人已经写好的认领。
   */
  if (readClaim(storage, baseKey) !== null) {
    return null;
  }
  if (!writeClaim(storage, baseKey, scope)) {
    /** 认领写不进去（如配额满）：本次仍返回旧值，但不落 scoped 副本/不记认领 */
    return legacy;
  }
  if (readClaim(storage, baseKey) !== scope) {
    return null;
  }
  try {
    storage.setItem(scopedKey, legacy);
  } catch (e) {
    /**
     * 复制失败（配额满/瞬时异常）：必须回滚刚才写的 claim，否则 claim 残留 +
     * scoped 缺失会让本工程下次读取直接判「已认领」永久拿不到旧值，还会
     * 阻塞其它工程迁移。本次仍按旧值读（不丢会话内可用性），下次可重试。
     */
    releaseClaim(storage, baseKey, scope);
    return legacy;
  }
  if (readClaim(storage, baseKey) !== scope) {
    /** 复制期间被别的 scope 抢走 claim：撤销自己的副本，放弃迁移 */
    undoScopedCopy(storage, scopedKey);
    return null;
  }
  return legacy;
};

/** 写当前作用域下的 key（无 scope 时写基础 key） */
export const writeScopedItem = (
  baseKey: string,
  value: string,
  storage: KeyValueStorage
): void => {
  const scope = getStorageScope();
  if (!scope) {
    storage.setItem(baseKey, value);
    return;
  }
  storage.setItem(scopedStorageKey(baseKey, scope), value);
};

/**
 * 删除当前作用域下的 key（只动本工程，**不碰**旧全局 key / 其它工程 / claim key）。
 * 无 scope 时（回归桩）删基础 key。
 */
export const removeScopedItem = (
  baseKey: string,
  storage: RemovableStorage
): void => {
  const scope = getStorageScope();
  if (!scope) {
    storage.removeItem(baseKey);
    return;
  }
  storage.removeItem(scopedStorageKey(baseKey, scope));
};
