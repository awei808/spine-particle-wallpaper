// 回归 150：**localStorage 按壁纸工程隔离**（TODO §1.11-1，2026-12-29）
//
// 跑法（仓库根目录，不需要浏览器 / 外部素材）：
//   npx ts-node --transpile-only _regress/150_回归_存储隔离.ts
//
// 覆盖：
//   A. scope 推导：同路径稳定、不同工程不同（含同名不同父目录、目录名含
//      %23/# 或 %3F/?）、index.html/audio-check.html 共用目录 scope、
//      percent-encoding 等价、无 location ⇒ null（旧 key 退化、不写 claim）
//   B. 设置覆盖按工程隔离：A/B 同一 localStorage 互不串；清 A 不动 B；不写旧全局 key
//   C. 旧全局 `wb.swe.settings.v1` 首次迁移：复制到当前工程 scope + 独立 claim key；
//      二次加载不覆盖；其它工程不重复迁移；清默认后重载不回迁；
//      缩略图脚本页面加载前注入旧 key 的形态仍生效；
//      旧 key 不存在时也写 tombstone，阻断晚到旧 key 被迁回
//   D. 事件开关 `wb.events.state.v1` 按工程隔离 + 旧 key 首次迁移
//   E. 事件日志 `wb.swe.eventlog.v1` 按工程隔离（冷却/配额互不影响）+ 旧 key 首次迁移
//   F. 恢复默认（clearOverrides / clearEventState）只清本工程作用域
//   G. 损坏 JSON（scoped / 旧全局）/ 存储抛异常 / localStorage 不可用时的安全回退
//   H. 两个 scope 交错迁移的 mock 竞态：最多一个工程拿到旧值；输家撤销自己的副本
//   I. 写 scoped 首次抛异常（配额满等）：回滚自己写入的 claim，可重试/不阻塞他工程
//
// ⚠️ `100_dom_stub` 必须**第一个** import：它在 src/* 求值前装好 window/document。
import './100_dom_stub';

import { DialogueEntry } from '../src/config.type';
import {
  clearEventState,
  EMPTY_EVENT_STATE,
  EVENT_STATE_KEY,
  readEventState,
  writeEventState,
} from '../src/eventOverrides';
import {
  createEventLog,
  EVENT_LOG_STORAGE_KEY,
} from '../src/eventScheduler';
import {
  clearOverrides,
  readOverrides,
  SETTINGS_STORAGE_KEY,
  writeOverrides,
} from '../src/settingsStore';
import {
  deriveStorageScope,
  getBrowserStorage,
  getStorageScope,
  legacyClaimKey,
  readScopedItem,
  removeScopedItem,
  scopedStorageKey,
  writeScopedItem,
} from '../src/storageScope';

const win = (globalThis as unknown as { window: any }).window;

let pass = 0;
let fail = 0;

const eq = (name: string, got: unknown, want: unknown): void => {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) {
    pass++;
    console.log('  PASS  ' + name);
  } else {
    fail++;
    console.log(
      `  FAIL  ${name}\n          got = ${a}\n          want= ${b}`
    );
  }
};

const ok = (name: string, cond: boolean, detail = ''): void => {
  if (cond) {
    pass++;
    console.log('  PASS  ' + name);
  } else {
    fail++;
    console.log('  FAIL  ' + name + (detail ? '  ← ' + detail : ''));
  }
};

type MockStorage = {
  map: { [k: string]: string };
  getItem: (k: string) => string | null;
  setItem: (k: string, v: string) => void;
  removeItem: (k: string) => void;
};

const makeStorage = (): MockStorage => {
  const map: { [k: string]: string } = {};
  return {
    map,
    getItem: (k: string) => (k in map ? map[k] : null),
    setItem: (k: string, v: string) => {
      map[k] = String(v);
    },
    removeItem: (k: string) => {
      delete map[k];
    },
  };
};

/** 模拟浏览器当前页：同一份 storage（WE 里各工程共享一个 localStorage）+ 不同 pathname */
const useProject = (pathname: string, storage: MockStorage): string => {
  win.location = { pathname };
  win.localStorage = storage;
  const scope = getStorageScope();
  if (!scope) {
    throw new Error('测试路径应能推导出 scope: ' + pathname);
  }
  return scope;
};

const claimOf = (storage: MockStorage, baseKey: string): string | null => {
  const raw = storage.map[legacyClaimKey(baseKey)];
  return typeof raw === 'string' && raw ? raw : null;
};

/* ══ A. scope 推导 ══════════════════════════════════════════ */
console.log('\nA. scope 推导（稳定 / 唯一 / 目录级）');

{
  const a = deriveStorageScope('/wallpapers/Akaset_S4/index.html');
  const b = deriveStorageScope('/wallpapers/Asuna_S9/index.html');
  const aReload = deriveStorageScope('/wallpapers/Akaset_S4/index.html');
  const aAudio = deriveStorageScope('/wallpapers/Akaset_S4/audio-check.html');
  const aDir = deriveStorageScope('/wallpapers/Akaset_S4/');
  const aOtherParent = deriveStorageScope('/other/Akaset_S4/index.html');
  const aEncoded = deriveStorageScope(
    '/D:/myprojects/' +
      encodeURIComponent('星见亚砂-盛夏游乐场9.21') +
      '/index.html'
  );
  const aDecoded = deriveStorageScope(
    '/D:/myprojects/星见亚砂-盛夏游乐场9.21/index.html'
  );

  ok('A1 同一路径重载稳定', !!a && a === aReload, String(a));
  ok('A2 不同工程 scope 不同', !!a && !!b && a !== b, `${a} vs ${b}`);
  ok(
    'A3 同名工程不同父目录 scope 不同',
    !!a && !!aOtherParent && a !== aOtherParent
  );
  ok(
    'A4 同工程 index.html / audio-check.html / 目录 URL 共用 scope',
    !!a && a === aAudio && a === aDir
  );
  ok(
    'A5 percent-encoding 路径与解码后同 scope（中文工程名）',
    !!aEncoded && aEncoded === aDecoded,
    `${aEncoded} vs ${aDecoded}`
  );
  ok(
    'A6 scope 带可读 slug 与哈希后缀',
    !!a && /^Akaset_S4-[0-9a-f]{16}$/.test(a),
    String(a)
  );
  const hash23a = deriveStorageScope('/games/Foo%23A/index.html');
  const hash23b = deriveStorageScope('/games/Foo%23B/index.html');
  const plainFoo = deriveStorageScope('/games/Foo/index.html');
  const hash3fa = deriveStorageScope('/games/Foo%3FA/index.html');
  ok(
    'A6b 目录名含 %23(#) 的两个工程 scope 不同（先切 query/fragment 后 decode）',
    !!hash23a &&
      !!hash23b &&
      hash23a !== hash23b &&
      hash23a !== plainFoo &&
      hash23b !== plainFoo,
    `${hash23a} / ${hash23b} / ${plainFoo}`
  );
  ok(
    'A6c 目录名含 %3F(?) 不被当成 query 截断',
    !!hash3fa && hash3fa !== plainFoo,
    `${hash3fa} / ${plainFoo}`
  );
  eq(
    'A7 空 / 缺 pathname ⇒ null（无 location 时退回旧 key）',
    [
      deriveStorageScope(''),
      deriveStorageScope(null),
      deriveStorageScope(undefined),
    ],
    [null, null, null]
  );

  /** 直接测存储辅助函数：写/读/删只落 scoped key */
  const st = makeStorage();
  const scope = useProject('/sim/A/helper/index.html', st);
  writeScopedItem('wb.test.key', 'v1', st);
  eq(
    'A8 writeScopedItem 写 scoped key、不写基础 key',
    [
      st.map['wb.test.key'],
      st.map['wb.test.key@' + scope],
      scopedStorageKey('wb.test.key', scope),
    ],
    [undefined, 'v1', 'wb.test.key@' + scope]
  );
  eq('A9 readScopedItem 读回同值', readScopedItem('wb.test.key', st), 'v1');

  // A10：预置 legacy + 独立 claim，removeScopedItem 只删 scoped key，不碰它们
  const stRemove = makeStorage();
  const scopeRemove = useProject('/sim/A/remove/index.html', stRemove);
  const baseKey = 'wb.test.key';
  const scopedKey = scopedStorageKey(baseKey, scopeRemove);
  stRemove.map[scopedKey] = 'v1';
  stRemove.map[baseKey] = 'legacy-value';
  stRemove.map[legacyClaimKey(baseKey)] = 'other-scope';
  removeScopedItem(baseKey, stRemove);
  eq(
    'A10 removeScopedItem 只删本工程 scoped key，不碰旧 key 与 claim',
    [
      stRemove.map[scopedKey],
      stRemove.map[baseKey],
      stRemove.map[legacyClaimKey(baseKey)],
    ],
    [undefined, 'legacy-value', 'other-scope']
  );

  /** 没有 location 时：getStorageScope 为 null、读写退回基础 key、不写 claim */
  delete win.location;
  eq('A11 无 location 时 getStorageScope() 为 null', getStorageScope(), null);
  const stNoLoc = makeStorage();
  stNoLoc.map['wb.test.legacy'] = 'raw';
  eq(
    'A12 无 location 时 readScopedItem 读基础 key',
    readScopedItem('wb.test.legacy', stNoLoc),
    'raw'
  );
  writeScopedItem('wb.test.legacy', 'raw2', stNoLoc);
  eq(
    'A13 无 location 时 writeScopedItem 写基础 key（旧回归兼容）',
    stNoLoc.map['wb.test.legacy'],
    'raw2'
  );
  eq(
    'A14 无 location 时不产生任何 claim key',
    [claimOf(stNoLoc, 'wb.test.legacy'), stNoLoc.map[legacyClaimKey('wb.test.legacy')]],
    [null, undefined]
  );
}

/* ══ B. 设置覆盖按工程隔离 ══════════════════════════════════ */
console.log('\nB. 设置覆盖按工程隔离（同 localStorage 的两个工程）');

{
  const st = makeStorage();
  const scopeA = useProject('/sim/B/ProjA/index.html', st);
  const scopeB = useProject('/sim/B/ProjB/index.html', st);
  ok('B0 两个工程的 scope 标识不同', scopeA !== scopeB, `${scopeA} / ${scopeB}`);

  useProject('/sim/B/ProjA/index.html', st);
  clearOverrides();
  writeOverrides({ bgmVolume: 0.25, fitAspect: 'height' });
  const keyA = scopedStorageKey(SETTINGS_STORAGE_KEY, scopeA);
  const keyB = scopedStorageKey(SETTINGS_STORAGE_KEY, scopeB);
  ok(
    'B1 A 的覆盖层写进 scoped key，不写旧全局 key',
    typeof st.map[keyA] === 'string' && st.map[SETTINGS_STORAGE_KEY] === undefined
  );

  useProject('/sim/B/ProjB/index.html', st);
  ok(
    'B2 B 读不到 A 的设置（不被 A 串）',
    readOverrides().bgmVolume === undefined &&
      readOverrides().fitAspect === undefined
  );
  writeOverrides({ bgmVolume: 0.85 });
  ok(
    'B3 B 写自己的设置不覆盖 A 的 key',
    typeof st.map[keyB] === 'string' &&
      JSON.parse(st.map[keyA]).bgmVolume === 0.25 &&
      JSON.parse(st.map[keyA]).fitAspect === 'height'
  );

  useProject('/sim/B/ProjA/index.html', st);
  ok(
    'B4 切回 A 仍是 A 的设置（cross-scope 不串）',
    readOverrides().bgmVolume === 0.25 &&
      readOverrides().fitAspect === 'height'
  );
  useProject('/sim/B/ProjB/index.html', st);
  ok(
    'B5 切回 B 仍是 B 的设置',
    readOverrides().bgmVolume === 0.85 &&
      readOverrides().fitAspect === undefined
  );
}

/* ══ C. 旧全局 settings key 迁移 ═════════════════════════════ */
console.log('\nC. 旧全局 wb.swe.settings.v1 的首次迁移与去重');

{
  const st = makeStorage();
  const legacyPayload = JSON.stringify({
    schema: 2,
    bgmVolume: 0.33,
    fitAspect: 'height',
  });
  st.map[SETTINGS_STORAGE_KEY] = legacyPayload;

  const scopeA = useProject('/sim/C/ProjA/index.html', st);
  const first = readOverrides();
  const keyA = scopedStorageKey(SETTINGS_STORAGE_KEY, scopeA);
  ok(
    'C1 首次读取旧全局 key：值完整生效',
    first.bgmVolume === 0.33 && first.fitAspect === 'height',
    JSON.stringify(first)
  );
  ok(
    'C2 旧值被复制到当前工程 scoped key，旧全局 key 保留（旧版/回滚仍可用）',
    st.map[keyA] === legacyPayload &&
      st.map[SETTINGS_STORAGE_KEY] === legacyPayload
  );
  eq(
    'C3 认领键记录该旧 key 由当前 scope 认领',
    claimOf(st, SETTINGS_STORAGE_KEY),
    scopeA
  );

  // 模拟旧全局 key 之后又被旧版工程改写：本工程已迁移，scoped key 优先
  st.map[SETTINGS_STORAGE_KEY] = JSON.stringify({ schema: 2, bgmVolume: 0.44 });
  ok(
    'C4 二次读取走 scoped key，不被旧全局 key 新值覆盖',
    readOverrides().bgmVolume === 0.33
  );

  // 另一个工程：认领表已占，不重复迁移
  const scopeB = useProject('/sim/C/ProjB/index.html', st);
  const bView = readOverrides();
  ok(
    'C5 其它工程不重复迁移旧全局值（不扩散污染）',
    bView.bgmVolume === undefined &&
      st.map[scopedStorageKey(SETTINGS_STORAGE_KEY, scopeB)] === undefined
  );
  eq(
    'C6 其它工程读取后认领归属不变',
    claimOf(st, SETTINGS_STORAGE_KEY),
    scopeA
  );

  // 本工程「恢复默认」后重载：scoped key 已删，但认领表仍在 ⇒ 不回迁旧值
  useProject('/sim/C/ProjA/index.html', st);
  clearOverrides();
  ok(
    'C7 clearOverrides 只删本工程 scoped key，旧全局 key 仍在',
    st.map[keyA] === undefined &&
      st.map[SETTINGS_STORAGE_KEY] ===
        JSON.stringify({ schema: 2, bgmVolume: 0.44 })
  );
  ok(
    'C8 恢复默认后重载不会再次迁移旧全局值',
    Object.keys(readOverrides()).length === 0 &&
      st.map[keyA] === undefined
  );

  // 新工程首次打开时，旧全局 key 仍在但认领表已有归属 ⇒ 同样不迁移
  useProject('/sim/C/ProjC/index.html', st);
  ok(
    'C9 新工程（认领后）也不迁移旧全局值',
    readOverrides().bgmVolume === undefined
  );
}

console.log('\nC0. 旧 key 不存在的首次读取也会写 tombstone（阻断晚到旧 key 被迁回）');

{
  const st = makeStorage();
  const scopeA = useProject('/sim/C0/ProjA/index.html', st);
  ok(
    'C0-1 空存储首次读为空',
    Object.keys(readOverrides()).length === 0
  );
  eq(
    'C0-2 旧 key 不存在也记录 tombstone（claim = 当前 scope）',
    [
      claimOf(st, SETTINGS_STORAGE_KEY),
      claimOf(st, EVENT_STATE_KEY),
      claimOf(st, EVENT_LOG_STORAGE_KEY),
    ],
    [scopeA, null, null]
  );
  ok(
    'C0-3 只写 tombstone，不扫描创建 scoped 数据 key',
    st.map[scopedStorageKey(SETTINGS_STORAGE_KEY, scopeA)] === undefined
  );

  // 事件开关 / 事件日志的首次空读取同样留 tombstone
  readEventState();
  createEventLog(st);
  eq(
    'C0-4 事件开关 / 事件日志的 tombstone 同样写入',
    [
      claimOf(st, EVENT_STATE_KEY),
      claimOf(st, EVENT_LOG_STORAGE_KEY),
    ],
    [scopeA, scopeA]
  );

  // 其它旧版壁纸稍后写入旧全局 settings key
  const lateLegacy = JSON.stringify({ schema: 2, bgmVolume: 0.66 });
  st.map[SETTINGS_STORAGE_KEY] = lateLegacy;

  // 本工程（没有任何 scoped 数据）恢复默认后重载：不得被晚到的旧 key 迁回
  clearOverrides();
  ok(
    'C0-5 恢复默认重载后不迁回晚到的旧全局 key',
    Object.keys(readOverrides()).length === 0 &&
      st.map[scopedStorageKey(SETTINGS_STORAGE_KEY, scopeA)] === undefined
  );

  // 另一个新工程也不迁移这个晚到的旧 key
  const scopeB = useProject('/sim/C0/ProjB/index.html', st);
  ok(
    'C0-6 新工程也不迁移晚到的旧全局 key',
    Object.keys(readOverrides()).length === 0 &&
      st.map[scopedStorageKey(SETTINGS_STORAGE_KEY, scopeB)] === undefined
  );

  // 本工程写入新值再恢复默认：旧全局 key 仍不回来
  useProject('/sim/C0/ProjA/index.html', st);
  writeOverrides({ bgmVolume: 0.12 });
  clearOverrides();
  ok(
    'C0-7 写入新值后再恢复默认，旧全局 key 仍不会被迁回',
    readOverrides().bgmVolume === undefined &&
      st.map[SETTINGS_STORAGE_KEY] === lateLegacy
  );
}

console.log('\nC+. 缩略图脚本「页面加载前注入旧 key」形态仍生效');

{
  const st = makeStorage();
  const injected = JSON.stringify({
    fitAdaptive: false,
    frameFill: 'contain',
    frameRect: { x: 0, y: 0, w: 1700, h: 750 },
    showDisclaimer: false,
    showArchive: false,
    panelOpen: false,
    cornerCollapsed: true,
    resumeKinds: [],
    touchKinds: [],
    standbyKinds: [],
    idleSequenceEnabled: false,
  });
  st.map[SETTINGS_STORAGE_KEY] = injected;
  const scope = useProject('/sim/Cplus/Akaset_S4/index.html', st);
  const o = readOverrides();
  ok(
    'C+1 旧 key 注入的缩略图参数被新作用域读取',
    o.fitAdaptive === false &&
      o.frameRect !== null &&
      o.frameRect !== undefined &&
      o.fitAdaptive !== undefined &&
      Array.isArray((o as any).resumeKinds) &&
      (o as any).resumeKinds.length === 0 &&
      (o as any).idleSequenceEnabled === false
  );
  ok(
    'C+2 迁移后的 scoped key 指向同一份注入值',
    st.map[scopedStorageKey(SETTINGS_STORAGE_KEY, scope)] === injected
  );
}

/* ══ D. 事件开关按工程隔离 + 旧 key 迁移 ════════════════════ */
console.log('\nD. 事件开关 wb.events.state.v1 按工程隔离');

{
  const st = makeStorage();
  const scopeA = useProject('/sim/D/ProjA/index.html', st);
  writeEventState({ schema: 1, enabled: { 'custom:a': false } });
  const keyA = scopedStorageKey(EVENT_STATE_KEY, scopeA);
  ok(
    'D1 A 的事件开关落 scoped key、不写旧全局 key',
    typeof st.map[keyA] === 'string' && st.map[EVENT_STATE_KEY] === undefined
  );
  eq('D2 A 读回自己的开关', readEventState().enabled, { 'custom:a': false });

  const scopeB = useProject('/sim/D/ProjB/index.html', st);
  eq('D3 B 读不到 A 的事件开关', readEventState(), EMPTY_EVENT_STATE);
  writeEventState({ schema: 1, enabled: { 'game:64005': false } });
  ok(
    'D4 B 写自己的开关，A 的 scoped key 不变',
    JSON.parse(st.map[keyA]).enabled['custom:a'] === false &&
      JSON.parse(st.map[keyA]).enabled['game:64005'] === undefined
  );
  useProject('/sim/D/ProjA/index.html', st);
  eq('D5 切回 A 仍是 A 的开关', readEventState().enabled, {
    'custom:a': false,
  });
  useProject('/sim/D/ProjB/index.html', st);
  eq('D6 切回 B 仍是 B 的开关', readEventState().enabled, {
    'game:64005': false,
  });
  ok(
    'D7 B 的 scoped key 存在',
    typeof st.map[scopedStorageKey(EVENT_STATE_KEY, scopeB)] === 'string'
  );
}

console.log('\nD+. 旧全局事件开关 key 迁移');

{
  const st = makeStorage();
  const legacy = JSON.stringify({
    schema: 1,
    enabled: { 'game:64001': false },
  });
  st.map[EVENT_STATE_KEY] = legacy;
  const scopeA = useProject('/sim/Dplus/ProjA/index.html', st);
  eq('D+1 首次读取旧事件开关', readEventState().enabled, {
    'game:64001': false,
  });
  ok(
    'D+2 复制到 scoped key 且保留旧 key',
    st.map[scopedStorageKey(EVENT_STATE_KEY, scopeA)] === legacy &&
      st.map[EVENT_STATE_KEY] === legacy
  );
  eq(
    'D+3 认领键登记',
    claimOf(st, EVENT_STATE_KEY),
    scopeA
  );
  useProject('/sim/Dplus/ProjB/index.html', st);
  eq('D+4 其它工程不迁移旧事件开关', readEventState(), EMPTY_EVENT_STATE);
  useProject('/sim/Dplus/ProjA/index.html', st);
  clearEventState();
  eq(
    'D+5 恢复默认清空后重载不回迁旧事件开关',
    readEventState(),
    EMPTY_EVENT_STATE
  );
  ok(
    'D+6 旧全局事件开关仍在（不破坏旧部署）',
    st.map[EVENT_STATE_KEY] === legacy
  );
}

/* ══ E. 事件日志按工程隔离 + 旧 key 迁移 ════════════════════ */
console.log('\nE. 事件日志 wb.swe.eventlog.v1 按工程隔离');

{
  const st = makeStorage();
  const scopeA = useProject('/sim/E/ProjA/index.html', st);
  const evA: DialogueEntry = {
    id: 'custom:quota-a',
    animation: 'touch1',
    pick: { quota: { max: 1, per: 'ever' } },
  };
  const evB: DialogueEntry = {
    id: 'custom:quota-b',
    animation: 'touch1',
    pick: { quota: { max: 1, per: 'ever' } },
  };
  const logA1 = createEventLog(st);
  logA1.beginTick();
  logA1.commit(evA, 1000);
  const keyA = scopedStorageKey(EVENT_LOG_STORAGE_KEY, scopeA);
  ok(
    'E1 A 的日志落 scoped key、不写旧全局 key',
    typeof st.map[keyA] === 'string' && st.map[EVENT_LOG_STORAGE_KEY] === undefined
  );
  ok('E2 A 的 ever 配额已用满', !logA1.allows(evA, 2000));

  const scopeB = useProject('/sim/E/ProjB/index.html', st);
  const logB1 = createEventLog(st);
  logB1.beginTick();
  ok(
    'E3 B 看不到 A 的事件日志（不被 A 的配额拦）',
    logB1.allows(evA, 2000) && logB1.peek('custom:quota-a') === undefined
  );
  logB1.commit(evB, 1000);
  const keyB = scopedStorageKey(EVENT_LOG_STORAGE_KEY, scopeB);
  ok(
    'E4 B 的日志写自己的 scoped key',
    typeof st.map[keyB] === 'string' &&
      JSON.parse(st.map[keyB]).entries['custom:quota-b'].total === 1 &&
      JSON.parse(st.map[keyA]).entries['custom:quota-a'].total === 1
  );
  ok(
    'E5 B 的日志里不含 A 的条目',
    JSON.parse(st.map[keyB]).entries['custom:quota-a'] === undefined
  );

  useProject('/sim/E/ProjA/index.html', st);
  const logA2 = createEventLog(st);
  logA2.beginTick();
  ok(
    'E6 模拟重载：A 读回自己的日志，ever 配额仍生效、session 归零',
    logA2.peek('custom:quota-a')?.total === 1 &&
      logA2.peek('custom:quota-a')?.session === 0 &&
      !logA2.allows(evA, 3000)
  );
  logA2.reset();
  ok(
    'E7 重置 A 的日志只清空 A 的日志内容（key 仍在），不碰 B',
    typeof st.map[keyA] === 'string' &&
      JSON.parse(st.map[keyA]).entries['custom:quota-a'] === undefined &&
      JSON.parse(st.map[keyA]).entries['custom:quota-b'] === undefined &&
      JSON.parse(st.map[keyB]).entries['custom:quota-b'].total === 1
  );
  useProject('/sim/E/ProjB/index.html', st);
  const logB2 = createEventLog(st);
  ok(
    'E8 重置 A 后 B 的日志仍完整',
    logB2.peek('custom:quota-b')?.total === 1 &&
      logB2.peek('custom:quota-a') === undefined
  );
}

console.log('\nE+. 旧全局事件日志 key 迁移');

{
  const st = makeStorage();
  const legacy = JSON.stringify({
    version: 1,
    entries: {
      'custom:old': {
        lastAt: 5,
        total: 2,
        session: 3,
        day: '2026-01-01',
        dayCount: 1,
      },
    },
    groups: {},
  });
  st.map[EVENT_LOG_STORAGE_KEY] = legacy;
  const scopeA = useProject('/sim/Eplus/ProjA/index.html', st);
  const logA = createEventLog(st);
  ok(
    'E+1 首次读取旧事件日志：配额历史迁入当前工程（session 归零）',
    logA.peek('custom:old')?.total === 2 &&
      logA.peek('custom:old')?.session === 0
  );
  ok(
    'E+2 复制到 scoped key 且保留旧 key',
    st.map[scopedStorageKey(EVENT_LOG_STORAGE_KEY, scopeA)] !== undefined &&
      st.map[EVENT_LOG_STORAGE_KEY] === legacy
  );
  eq(
    'E+3 认领键登记',
    claimOf(st, EVENT_LOG_STORAGE_KEY),
    scopeA
  );
  useProject('/sim/Eplus/ProjB/index.html', st);
  const logB = createEventLog(st);
  ok(
    'E+4 其它工程不迁移旧事件日志',
    logB.peek('custom:old') === undefined
  );
}

/* ══ F. 恢复默认只清本工程 ══════════════════════════════════ */
console.log('\nF. 恢复默认只操作本工程作用域');

{
  const st = makeStorage();
  const scopeA = useProject('/sim/F/ProjA/index.html', st);
  writeOverrides({ bgmVolume: 0.1 });
  writeEventState({ schema: 1, enabled: { 'custom:a': false } });
  const scopeB = useProject('/sim/F/ProjB/index.html', st);
  writeOverrides({ bgmVolume: 0.9 });
  writeEventState({ schema: 1, enabled: { 'custom:b': false } });

  useProject('/sim/F/ProjA/index.html', st);
  clearOverrides();
  clearEventState();
  ok(
    'F1 A 的两个 scoped key 已删除',
    st.map[scopedStorageKey(SETTINGS_STORAGE_KEY, scopeA)] === undefined &&
      st.map[scopedStorageKey(EVENT_STATE_KEY, scopeA)] === undefined
  );
  ok(
    'F2 B 的设置与事件开关原样保留',
    JSON.parse(st.map[scopedStorageKey(SETTINGS_STORAGE_KEY, scopeB)]).bgmVolume ===
      0.9 &&
      JSON.parse(st.map[scopedStorageKey(EVENT_STATE_KEY, scopeB)]).enabled[
        'custom:b'
      ] === false
  );
  useProject('/sim/F/ProjB/index.html', st);
  ok(
    'F3 B 读取仍完整（恢复默认不串工程）',
    readOverrides().bgmVolume === 0.9 &&
      readEventState().enabled['custom:b'] === false
  );
}

/* ══ H. 旧 key 认领竞态（mock 交错迁移） ════════════════════ */
console.log('\nH. 旧 key 认领竞态：两个 scope 交错迁移时最多一个拿到旧值');

{
  const raceBase = 'wb.test.race';
  const pathA = '/sim/H/ProjA/index.html';
  const pathB = '/sim/H/ProjB/index.html';
  const scopeA = deriveStorageScope(pathA) as string;
  const scopeB = deriveStorageScope(pathB) as string;
  const keyA = scopedStorageKey(raceBase, scopeA);
  const keyB = scopedStorageKey(raceBase, scopeB);

  const hookedStorage = (
    map: { [k: string]: string },
    onOp: (op: 'get' | 'set', key: string, value?: string) => void
  ): MockStorage => ({
    map,
    getItem: (k: string) => {
      const v = k in map ? map[k] : null;
      onOp('get', k);
      return v;
    },
    setItem: (k: string, v: string) => {
      map[k] = String(v);
      onOp('set', k, String(v));
    },
    removeItem: (k: string) => {
      delete map[k];
    },
  });

  // H1：A 读到旧值后、写 claim 前，B 完成整次迁移 ⇒ A 写前复核看到 claim 放弃
  {
    const st = makeStorage();
    st.map[raceBase] = 'legacy-v';
    let armed = true;
    let bResult: string | null = null;
    const hooked = hookedStorage(st.map, (op, k) => {
      if (armed && op === 'get' && k === raceBase) {
        armed = false;
        win.location = { pathname: pathB };
        bResult = readScopedItem(raceBase, hooked);
        win.location = { pathname: pathA };
      }
    });
    win.location = { pathname: pathA };
    win.localStorage = hooked;
    const aResult = readScopedItem(raceBase, hooked);
    ok(
      'H1 对端先完成迁移：本端写 claim 前复核放弃，只有 B 拿到旧值',
      aResult === null &&
        bResult === 'legacy-v' &&
        st.map[keyA] === undefined &&
        st.map[keyB] === 'legacy-v' &&
        claimOf(st, raceBase) === scopeB
    );
    ok(
      'H1b 两个 scope 中拿到旧值的数量 ≤ 1',
      (aResult === null ? 0 : 1) + (bResult === null ? 0 : 1) <= 1
    );
  }

  // H2：A 已写 claim / 回读确认后复制 scoped，B 此时启动 ⇒ B 看到已有 claim 退让
  {
    const st = makeStorage();
    st.map[raceBase] = 'legacy-v';
    let armed = true;
    let bResult: string | null = null;
    const hooked = hookedStorage(st.map, (op, k) => {
      if (armed && op === 'set' && k === keyA) {
        armed = false;
        win.location = { pathname: pathB };
        bResult = readScopedItem(raceBase, hooked);
        win.location = { pathname: pathA };
      }
    });
    win.location = { pathname: pathA };
    win.localStorage = hooked;
    const aResult = readScopedItem(raceBase, hooked);
    ok(
      'H2 对端在复制期间启动：看到已有 claim 退让，只有 A 拿到旧值',
      aResult === 'legacy-v' &&
        bResult === null &&
        st.map[keyA] === 'legacy-v' &&
        st.map[keyB] === undefined &&
        claimOf(st, raceBase) === scopeA
    );
    ok(
      'H2b 两个 scope 中拿到旧值的数量 ≤ 1',
      (aResult === null ? 0 : 1) + (bResult === null ? 0 : 1) <= 1
    );
  }

  // H3：A 已复制 scoped 后、复核 claim 前被 B 抢走 claim ⇒ A 撤销自己的副本
  {
    const st = makeStorage();
    st.map[raceBase] = 'legacy-v';
    let armed = true;
    let bResult: string | null = null;
    const hooked = hookedStorage(st.map, (op, k) => {
      if (armed && op === 'set' && k === keyA) {
        armed = false;
        // 模拟 B 在 A 回读确认前已经读过"无 claim"，此刻写入并完成迁移
        delete st.map[legacyClaimKey(raceBase)];
        win.location = { pathname: pathB };
        bResult = readScopedItem(raceBase, hooked);
        win.location = { pathname: pathA };
      }
    });
    win.location = { pathname: pathA };
    win.localStorage = hooked;
    const aResult = readScopedItem(raceBase, hooked);
    ok(
      'H3 claim 被抢走：A 撤销 scoped 副本并放弃，B 成为唯一旧值拥有者',
      aResult === null &&
        bResult === 'legacy-v' &&
        st.map[keyA] === undefined &&
        st.map[keyB] === 'legacy-v' &&
        claimOf(st, raceBase) === scopeB
    );
    ok(
      'H3b 两个 scope 中拿到旧值的数量 ≤ 1',
      (aResult === null ? 0 : 1) + (bResult === null ? 0 : 1) <= 1
    );
  }
}

/* ══ I. 复制 scoped 失败时回滚 claim ═════════════════════════ */
console.log('\nI. 写 scoped 首次抛异常：回滚 claim，可重试且不阻塞其它工程');

{
  const pathA = '/sim/I/ProjA/index.html';
  const pathB = '/sim/I/ProjB/index.html';
  const scopeA = deriveStorageScope(pathA) as string;
  const scopeB = deriveStorageScope(pathB) as string;

  /** 指定 key 首次 setItem 抛错、其后正常的 storage */
  const flakyStorage = (
    map: { [k: string]: string },
    failKey: string
  ): MockStorage => {
    let failOnce = true;
    return {
      map,
      getItem: (k: string) => (k in map ? map[k] : null),
      setItem: (k: string, v: string) => {
        if (failOnce && k === failKey) {
          failOnce = false;
          throw new Error('quota');
        }
        map[k] = String(v);
      },
      removeItem: (k: string) => {
        delete map[k];
      },
    };
  };

  // I1~I3：同工程首次复制失败 → claim 已回滚 → 第二次读取可重试
  {
    const base = 'wb.test.copyFail';
    const keyA = scopedStorageKey(base, scopeA);
    const st = makeStorage();
    st.map[base] = 'legacy-v';
    const flaky = flakyStorage(st.map, keyA);
    win.location = { pathname: pathA };
    win.localStorage = flaky;

    const first = readScopedItem(base, flaky);
    ok(
      'I1 首次复制失败：仍返回旧值但不落 scoped 副本',
      first === 'legacy-v' && st.map[keyA] === undefined
    );
    eq(
      'I2 复制失败后 claim 已回滚（无残留）',
      [claimOf(st, base), st.map[legacyClaimKey(base)]],
      [null, undefined]
    );
    const second = readScopedItem(base, flaky);
    ok(
      'I3 第二次读取重试成功：迁入 scoped key 并持有 claim',
      second === 'legacy-v' &&
        st.map[keyA] === 'legacy-v' &&
        claimOf(st, base) === scopeA
    );
  }

  // I4~I5：A 复制失败回滚 claim 后，另一工程 B 可正常迁移（不被残留 claim 阻塞）
  {
    const base = 'wb.test.copyFailOther';
    const keyA = scopedStorageKey(base, scopeA);
    const keyB = scopedStorageKey(base, scopeB);
    const st = makeStorage();
    st.map[base] = 'legacy-v2';
    const flaky = flakyStorage(st.map, keyA);
    win.location = { pathname: pathA };
    win.localStorage = flaky;

    const aFirst = readScopedItem(base, flaky);
    ok(
      'I4 A 复制失败后 claim 已释放',
      aFirst === 'legacy-v2' &&
        st.map[keyA] === undefined &&
        claimOf(st, base) === null
    );
    win.location = { pathname: pathB };
    const bFirst = readScopedItem(base, flaky);
    ok(
      'I5 另一工程 B 可正常迁移旧值，A 不再被残留 claim 阻塞',
      bFirst === 'legacy-v2' &&
        st.map[keyB] === 'legacy-v2' &&
        claimOf(st, base) === scopeB
    );
    win.location = { pathname: pathA };
    ok(
      'I5b A 之后读取看到 B 的 claim 正常退让（旧值不重复扩散）',
      readScopedItem(base, flaky) === null && st.map[keyA] === undefined
    );
  }

  // I6~I7：无 removeItem 的 storage（如最小 LogStorage 桩）用写空串回滚 claim
  {
    const base = 'wb.test.copyFailNoRemove';
    const keyA = scopedStorageKey(base, scopeA);
    const st = makeStorage();
    st.map[base] = 'legacy-v3';
    let failOnce = true;
    const noRemove = {
      map: st.map,
      getItem: (k: string) => (k in st.map ? st.map[k] : null),
      setItem: (k: string, v: string) => {
        if (failOnce && k === keyA) {
          failOnce = false;
          throw new Error('quota');
        }
        st.map[k] = String(v);
      },
    };
    win.location = { pathname: pathA };
    win.localStorage = noRemove as unknown as MockStorage;
    const first = readScopedItem(base, noRemove);
    ok(
      'I6 无 removeItem 时复制失败把 claim 写空串（readClaim 视为无 claim）',
      first === 'legacy-v3' &&
        st.map[keyA] === undefined &&
        claimOf(st, base) === null &&
        st.map[legacyClaimKey(base)] === ''
    );
    const second = readScopedItem(base, noRemove);
    ok(
      'I7 无 removeItem 时第二次读取同样可重试迁移成功',
      second === 'legacy-v3' &&
        st.map[keyA] === 'legacy-v3' &&
        claimOf(st, base) === scopeA
    );
  }

  // I8：复制失败但 claim 已被别的 scope 抢走 → 不得误删别人的 claim
  {
    const base = 'wb.test.copyFailStolen';
    const keyA = scopedStorageKey(base, scopeA);
    const st = makeStorage();
    st.map[base] = 'legacy-v4';
    let stole = false;
    const stealing: MockStorage = {
      map: st.map,
      getItem: (k: string) => (k in st.map ? st.map[k] : null),
      setItem: (k: string, v: string) => {
        if (!stole && k === keyA) {
          stole = true;
          st.map[legacyClaimKey(base)] = scopeB;
          throw new Error('quota');
        }
        st.map[k] = String(v);
      },
      removeItem: (k: string) => {
        delete st.map[k];
      },
    };
    win.location = { pathname: pathA };
    win.localStorage = stealing;
    const res = readScopedItem(base, stealing);
    ok(
      'I8 复制失败回滚 claim 前先确认归属：别人的 claim 不被误删',
      res === 'legacy-v4' &&
        st.map[keyA] === undefined &&
        claimOf(st, base) === scopeB
    );
  }
}

/* ══ G. 损坏 JSON / 存储异常的安全回退 ══════════════════════ */
console.log('\nG. 损坏 JSON / localStorage 不可用的安全回退');

{
  // G1. 损坏 JSON
  const st = makeStorage();
  const scope = useProject('/sim/G/Corrupt/index.html', st);
  st.map[scopedStorageKey(SETTINGS_STORAGE_KEY, scope)] = '{bad settings';
  st.map[scopedStorageKey(EVENT_STATE_KEY, scope)] = '{bad events';
  st.map[scopedStorageKey(EVENT_LOG_STORAGE_KEY, scope)] = '{bad log';
  let threw = false;
  let ov: unknown;
  let ev: unknown;
  let logSnap: unknown;
  try {
    ov = readOverrides();
    ev = readEventState();
    logSnap = createEventLog(st).snapshot();
  } catch (e) {
    threw = true;
  }
  ok(
    'G1 损坏 JSON 不抛异常并安全回退默认值',
    threw === false &&
      JSON.stringify(ov) === '{}' &&
      JSON.stringify(ev) === JSON.stringify(EMPTY_EVENT_STATE) &&
      JSON.stringify(logSnap) ===
        JSON.stringify({ version: 1, entries: {}, groups: {} })
  );
  writeOverrides({ bgmVolume: 0.4 });
  ok('G2 损坏后可被新写入修复（读回新值）', readOverrides().bgmVolume === 0.4);
  writeEventState({ schema: 1, enabled: { 'custom:fixed': true } });
  eq('G3 事件开关损坏后可被新写入修复', readEventState().enabled, {
    'custom:fixed': true,
  });

  // G4. 损坏的旧全局 JSON：迁移时不崩溃，回退默认值并记录 claim
  const stBadLegacy = makeStorage();
  stBadLegacy.map[SETTINGS_STORAGE_KEY] = '{bad legacy settings';
  stBadLegacy.map[EVENT_STATE_KEY] = '{bad legacy events';
  stBadLegacy.map[EVENT_LOG_STORAGE_KEY] = '{bad legacy log';
  const scopeBadLegacy = useProject('/sim/G/BadLegacy/index.html', stBadLegacy);
  let badLegacyThrew = false;
  let badOv: unknown;
  let badEv: unknown;
  let badLog: unknown;
  try {
    badOv = readOverrides();
    badEv = readEventState();
    badLog = createEventLog(stBadLegacy).snapshot();
  } catch (e) {
    badLegacyThrew = true;
  }
  ok(
    'G4 损坏的旧全局 JSON 迁移不崩溃、回退默认值并留下 claim',
    badLegacyThrew === false &&
      JSON.stringify(badOv) === '{}' &&
      JSON.stringify(badEv) === JSON.stringify(EMPTY_EVENT_STATE) &&
      JSON.stringify(badLog) ===
        JSON.stringify({ version: 1, entries: {}, groups: {} }) &&
      claimOf(stBadLegacy, SETTINGS_STORAGE_KEY) === scopeBadLegacy &&
      claimOf(stBadLegacy, EVENT_STATE_KEY) === scopeBadLegacy &&
      claimOf(stBadLegacy, EVENT_LOG_STORAGE_KEY) === scopeBadLegacy &&
      stBadLegacy.map[SETTINGS_STORAGE_KEY] === '{bad legacy settings'
  );
  writeOverrides({ bgmVolume: 0.31 });
  ok(
    'G4b 损坏旧 key 迁移后仍可被新写入修复（旧 key 保留原样）',
    readOverrides().bgmVolume === 0.31 &&
      stBadLegacy.map[SETTINGS_STORAGE_KEY] === '{bad legacy settings'
  );

  // G5. getItem/setItem/removeItem 全抛异常的 storage
  const throwing: MockStorage = {
    map: {},
    getItem: () => {
      throw new Error('storage denied');
    },
    setItem: () => {
      throw new Error('storage quota');
    },
    removeItem: () => {
      throw new Error('storage denied');
    },
  };
  useProject('/sim/G/Throwing/index.html', throwing);
  let threwThrow = false;
  try {
    const r0 = readOverrides();
    if (Object.keys(r0).length !== 0) {
      throw new Error('expected empty settings fallback');
    }
    writeOverrides({ bgmVolume: 0.2 });
    if (readOverrides().bgmVolume !== 0.2) {
      throw new Error('expected in-memory fallback');
    }
    clearOverrides();
    if (Object.keys(readOverrides()).length !== 0) {
      throw new Error('expected cleared in-memory fallback');
    }
    if (
      JSON.stringify(readEventState()) !== JSON.stringify(EMPTY_EVENT_STATE)
    ) {
      throw new Error('expected empty event state fallback');
    }
    writeEventState({ schema: 1, enabled: { 'custom:x': false } });
    if (readEventState().enabled['custom:x'] !== false) {
      throw new Error('expected event state in-memory fallback');
    }
    clearEventState();
    if (
      JSON.stringify(readEventState()) !== JSON.stringify(EMPTY_EVENT_STATE)
    ) {
      throw new Error('expected cleared event state fallback');
    }
    const log = createEventLog(throwing);
    log.beginTick();
    log.commit(
      {
        id: 'custom:mem',
        animation: 'touch1',
        pick: { quota: { max: 1, per: 'ever' } },
      },
      1000
    );
    if (log.peek('custom:mem')?.total !== 1) {
      throw new Error('expected in-memory event log');
    }
  } catch (e) {
    threwThrow = true;
    console.log('    [throwing case] ' + ((e as Error)?.message ?? e));
  }
  ok(
    'G5 storage 全抛异常时不崩溃、降级到内存态',
    threwThrow === false
  );

  // G6. window.localStorage getter 本身抛异常
  const savedStorage = win.localStorage;
  let getterThrew = false;
  try {
    useProject('/sim/G/GetterThrow/index.html', makeStorage());
    Object.defineProperty(win, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('localStorage blocked');
      },
    });
    const browserStorage = getBrowserStorage();
    const o = readOverrides();
    const e = readEventState();
    writeOverrides({ bgmVolume: 0.3 });
    if (
      browserStorage !== null ||
      Object.keys(o).length !== 0 ||
      JSON.stringify(e) !== JSON.stringify(EMPTY_EVENT_STATE) ||
      readOverrides().bgmVolume !== 0.3
    ) {
      throw new Error('getter-throw fallback mismatch');
    }
  } catch (e) {
    getterThrew = true;
    console.log('    [getter case] ' + ((e as Error)?.message ?? e));
  } finally {
    Object.defineProperty(win, 'localStorage', {
      configurable: true,
      writable: true,
      value: savedStorage,
    });
  }
  ok(
    'G6 window.localStorage 访问即抛异常时安全降级（getBrowserStorage=null）',
    getterThrew === false
  );
}

console.log(
  '\n' + (fail === 0 ? '✅' : '❌') + ' ' + pass + ' PASS / ' + fail + ' FAIL'
);
process.exit(fail === 0 ? 0 : 1);
