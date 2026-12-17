// 回归 111：面板/弹窗缩放触底后的全局缩放同步 + 滑块位置/读数/保存值同一口径
//
// 跑法（仓库根目录，不需要浏览器）：
//   npx ts-node --transpile-only _regress/111_回归_面板缩放与滑块口径.ts
//
// 钉住 TODO §0.1 #12 / #13（REVIEW P1-2 / P1-3）：
//   A. 缩放触底 K_MIN 后，全局 UI 缩放 s 变了必须重新写 `--wb-ui-s`
//      （settingsPanel / disclaimer / archive 三处同构）；值没变时不重复写（幂等）。
//   B. 滑块位置 == 右侧读数 == 保存到 config 的值：
//      - gap 滑块（0~100 格 × 100ms）超出 10000ms 夹到 10000、读数同步、可表示值不变；
//      - standby 滑块（0~300 秒分段刻度）出厂 25 秒 / 原版 30 秒 / 0 秒都在格点上，
//        超 300 秒夹到 300、读数显示 5 分 0 秒；
//      - 拖动（input）后 draft / 读数 / 保存值一致。
//
// ⚠️ `100_dom_stub` 必须**第一个** import：它要在 `src/*` 求值前装好
//    `window` / `document` / `ResizeObserver`。
import { byId, click, StubEl } from './100_dom_stub';
import { Configs, DialogueEntry } from '../src/config.type';
import { createArchive } from '../src/archive';
import { createDisclaimer } from '../src/disclaimer';
import {
  createSettingsPanel,
  formatStandbySec,
  gapMsToSlider,
  gapSliderToMs,
  standbySecToSlider,
  standbySliderToSec,
} from '../src/settingsPanel';
import { readView, SettingsView } from '../src/settingsStore';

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
      '  FAIL  ' + name + '\n          got = ' + a + '\n          want= ' + b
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

/* ── DOM 替身小工具 ─────────────────────────────────────────── */

const must = (id: string): StubEl => {
  const el = byId(id);
  if (!el) {
    throw new Error('DOM 替身里找不到 #' + id);
  }
  return el;
};

/**
 * 既有 `100_dom_stub` 的元素没有 `getBoundingClientRect`（其注释说明缩放
 * 分支不参与旧断言）；本次要真的驱动布局路径（`syncScrollbar` 在内容超高时
 * 读 `tabBody.getBoundingClientRect()`），所以在这里给原型补一个恒 0 的版本。
 */
(
  StubEl.prototype as unknown as {
    getBoundingClientRect: () => {
      left: number;
      top: number;
      right: number;
      bottom: number;
      width: number;
      height: number;
    };
  }
).getBoundingClientRect = () => ({
  left: 0,
  top: 0,
  right: 0,
  bottom: 0,
  width: 0,
  height: 0,
});

const setInnerHeight = (h: number): void => {
  (window as unknown as { innerHeight: number }).innerHeight = h;
};

/**
 * ★ 2026-12-17 复核（覆盖缺口）：`100_dom_stub` 的 `window.addEventListener`
 *   是 no-op；为了真正驱动**视口变化 → 各模块 resize 监听 → rAF → 重算缩放**
 *   这条生产链路（而不是测试直接调 `refresh()`），这里接管 window 监听并派发。
 */
type WinListener = (e: unknown) => void;
const winListeners: { [type: string]: WinListener[] } = {};
(window as unknown as { addEventListener: unknown }).addEventListener = (
  type: string,
  fn: WinListener
): void => {
  (winListeners[type] = winListeners[type] || []).push(fn);
};
(window as unknown as { removeEventListener: unknown }).removeEventListener = (
  type: string,
  fn: WinListener
): void => {
  const list = winListeners[type] || [];
  const i = list.indexOf(fn);
  if (i >= 0) {
    list.splice(i, 1);
  }
};
const emitWindow = (type: string): void => {
  (winListeners[type] || []).slice().forEach((fn) => fn({ type }));
};

/** 拦截 `style.setProperty` 计数（断言"值没变就不写"的幂等性） */
const countSetProperty = (el: StubEl): (() => number) => {
  let n = 0;
  const orig = el.style.setProperty;
  el.style.setProperty = (k: string, v: string): void => {
    n++;
    orig(k, v);
  };
  return () => n;
};

const uiScaleOn = (el: StubEl): string | undefined => el.style['--wb-ui-s'];

/* ══ A. 缩放触底 K_MIN 后的 s 变化（P1-2）═════════════════════ */

console.log(
  '\nA. 缩放触底 K_MIN 后跟随全局 UI 缩放（settingsPanel / disclaimer / archive）'
);

/* ── A1. settingsPanel ─────────────────────────────────────── */

setInnerHeight(750); // s = 1
const panel = createSettingsPanel({
  animations: [],
  open: true,
  view: readView({} as Configs),
  eventTable: [],
  eventState: { schema: 1, enabled: {} },
  eventDefaults: {},
  onSave: () => undefined,
  onReset: () => undefined,
  onSaveEventState: () => undefined,
});
const panelEl = must('wb-settings-panel');
const tabBody = must('wb-tab-body');

// 内容超高到不缩就装不下：avail=400 / content=800 ⇒ 压到 K_MIN=0.7 仍不够
tabBody.clientHeight = 400;
tabBody.scrollHeight = 800;
panel.refresh(readView({} as Configs));
eq('面板触底 K_MIN：s=1 时写入 0.7', uiScaleOn(panelEl), '0.7');

const panelWrites = countSetProperty(panelEl);
panel.refresh(readView({} as Configs));
eq('同 s 同内容 ⇒ 不重复写样式（幂等）', panelWrites(), 0);

// ★ 核心 bug 复现点：panelK 已等于 K_MIN，但全局 s 从 1 变成 2
//   走**真实 window resize 监听 → rAF → relayoutPanel**（不是直接 refresh）
setInnerHeight(1500); // s = 2
emitWindow('resize');
eq(
  '触底后 s 翻倍 ⇒ 面板内层跟着写成 1.4（不再冻结）',
  uiScaleOn(panelEl),
  '1.4'
);
eq('只写一次（循环 break 后由循环外兜底落值）', panelWrites(), 1);

panel.refresh(readView({} as Configs));
eq('s=2 再次刷新仍幂等', panelWrites(), 1);

// 内容变矮 ⇒ 缩放应还原回 1，并乘上当前 s=2（同样经 resize 监听链）
tabBody.clientHeight = 1200;
tabBody.scrollHeight = 800;
emitWindow('resize');
eq('内容能装下 ⇒ 复原为 1（且乘当前 s=2）', uiScaleOn(panelEl), '2');
panel.dispose();

/* ── A2. disclaimer ────────────────────────────────────────── */

setInnerHeight(750); // s = 1
const disc = createDisclaimer({ visible: false });
const discCard = must('wb-disclaimer-card');
const discBody = must('wb-disclaimer-body');
discBody.clientHeight = 300;
discBody.scrollHeight = 600; // 压到 K_MIN=0.62 仍不够
disc.setVisible(true);
eq('免责弹窗触底 K_MIN：s=1 时写入 0.62', uiScaleOn(discCard), '0.62');

const discWrites = countSetProperty(discCard);
disc.setVisible(true);
eq('免责弹窗同 s ⇒ 不重复写样式（幂等）', discWrites(), 0);

setInnerHeight(1500); // s = 2
emitWindow('resize'); // 真实 resize 监听链 → rAF → fitContent
eq(
  '免责弹窗触底后 s 翻倍 ⇒ 写成 1.24（不再冻结）',
  uiScaleOn(discCard),
  '1.24'
);
eq('免责弹窗只写一次', discWrites(), 1);
disc.dispose();

/* ── A3. archive ───────────────────────────────────────────── */

const archCfg = {
  subtitle: {
    enabled: true,
    eventFamilies: [
      { id: 'normal', label: '普通事件', fallback: true, default: true },
    ],
    standbyKinds: ['chat'],
    touchKinds: ['touch'],
    resumeKinds: ['greet'],
    standbyIdleMs: 25000,
  },
  bgm: { enabled: false },
} as unknown as Configs;
const archEvents: DialogueEntry[] = [
  {
    id: 'game:64001',
    animation: 'greet',
    kind: 'greet',
    on: ['resume'],
    text: '问候',
  } as DialogueEntry,
];

setInnerHeight(750); // s = 1
const arch = createArchive({
  visible: true,
  config: archCfg,
  events: archEvents,
  eventsFile: { path: 'assets/events.jsonc', error: null },
});
const archCard = must('wb-archive-card');
const archBody = must('wb-archive-body');
archBody.clientHeight = 300;
archBody.scrollHeight = 600; // 压到 K_MIN=0.55 仍不够
arch.setView('all');
eq('档案面板触底 K_MIN：s=1 时写入 0.55', uiScaleOn(archCard), '0.55');

const archWrites = countSetProperty(archCard);
arch.setView('all');
eq('档案面板同 s ⇒ 不重复写样式（幂等）', archWrites(), 0);

setInnerHeight(1500); // s = 2
emitWindow('resize'); // 真实 resize 监听链 → rAF → 档案 fitContent
eq('档案面板触底后 s 翻倍 ⇒ 写成 1.1（不再冻结）', uiScaleOn(archCard), '1.1');
eq('档案面板只写一次', archWrites(), 1);
arch.dispose();

/* ══ B. 滑块位置 == 读数 == 保存值（P1-3）═════════════════════ */

console.log('\nB. 滑块换算纯函数（网格往返 / 边界 / 默认值）');

/* ── B1. gap（毫秒）────────────────────────────────────────── */

eq('gap 0ms ⇒ 格 0', gapMsToSlider(0), 0);
eq(
  'gap 500ms（可表示）⇒ 格 5 ⇒ 仍是 500ms',
  gapSliderToMs(gapMsToSlider(500)),
  500
);
eq(
  'gap 25000ms（超上限）⇒ 格 100 ⇒ 钳到 10000ms',
  gapSliderToMs(gapMsToSlider(25000)),
  10000
);
eq('gap -100ms ⇒ 格 0 ⇒ 0ms', gapSliderToMs(gapMsToSlider(-100)), 0);
ok(
  'gap 每个滑块格往返都回到原格（0..100）',
  Array.from({ length: 101 }, (_, s) => s).every(
    (s) => gapMsToSlider(gapSliderToMs(s)) === s
  )
);

/* ── B2. standby（秒）──────────────────────────────────────── */

eq(
  'standby 25 秒（出厂默认）⇒ 格 25 ⇒ 仍是 25 秒',
  standbySliderToSec(standbySecToSlider(25)),
  25
);
eq(
  'standby 30 秒（游戏原版）⇒ 格 30 ⇒ 仍是 30 秒',
  standbySliderToSec(standbySecToSlider(30)),
  30
);
eq(
  'standby 0 秒（立即触发）⇒ 格 0 ⇒ 仍是 0 秒',
  standbySliderToSec(standbySecToSlider(0)),
  0
);
eq(
  'standby 600 秒（超上限）⇒ 格 100 ⇒ 钳到 300 秒',
  standbySliderToSec(standbySecToSlider(600)),
  300
);
eq(
  'standby 120 秒（可表示）⇒ 仍是 120 秒',
  standbySliderToSec(standbySecToSlider(120)),
  120
);
eq(
  'standby -5 秒 ⇒ 格 0 ⇒ 0 秒',
  standbySliderToSec(standbySecToSlider(-5)),
  0
);
ok(
  'standby 每个滑块格往返都回到原格（0..100）',
  Array.from({ length: 101 }, (_, s) => s).every(
    (s) => standbySecToSlider(standbySliderToSec(s)) === s
  )
);
eq('读数 25 秒', formatStandbySec(25), '25 秒');
eq('读数 0 秒', formatStandbySec(0), '0 秒');
eq('读数 300 秒', formatStandbySec(300), '5 分 0 秒');

/* ── B3. 设置面板实景：syncFromDraft / 读数 / 保存 / 拖动 ── */

console.log('\nB3. 设置面板 DOM：syncFromDraft / 读数 / 保存 / input 拖动');

setInnerHeight(750);
const saved: unknown[] = [];
const panel2 = createSettingsPanel({
  animations: [],
  view: readView({} as Configs),
  eventTable: [],
  eventState: { schema: 1, enabled: {} },
  eventDefaults: {},
  onSave: (patch) => {
    saved.push(patch);
  },
  onReset: () => undefined,
  onSaveEventState: () => undefined,
});

type ValueEl = StubEl & { value: string };
const gapSlider = must('wb-set-gap') as ValueEl;
const standbySlider = must('wb-set-standby') as ValueEl;

/** 行结构：label / 滑块盒 / 读数（行尾那个子元素） */
const readoutOf = (slider: StubEl): StubEl => {
  const box = slider.parentElement as StubEl;
  const row = box.parentElement as StubEl;
  return row.children[row.children.length - 1] as StubEl;
};
const gapReadout = readoutOf(gapSlider);
const standbyReadout = readoutOf(standbySlider);

const makeView = (patch: Partial<SettingsView>): SettingsView => ({
  ...readView({} as Configs),
  ...patch,
});

const fire = (el: StubEl, evt: string): void => {
  (el.listeners[evt] ?? []).forEach((fn) => fn({}));
};

const lastSaved = (): {
  idleSequenceGapMs?: number;
  standbyIdleSec?: number;
} =>
  saved[saved.length - 1] as {
    idleSequenceGapMs?: number;
    standbyIdleSec?: number;
  };

// 出厂值（readView 默认）：gap=0、standby=25 ⇒ 位置与读数都对齐
eq('默认 standbyslider 位置 = 25', standbySlider.value, '25');
eq('默认 standby 读数 = 25 秒', standbyReadout.textContent, '25 秒');
eq('默认 gap 滑块位置 = 0', gapSlider.value, '0');
eq('默认 gap 读数 = 0 毫秒', gapReadout.textContent, '0 毫秒');

// 越界值场景：gap=25000（旧 bug 滑块 100 但读数 25000）、standby=600（旧 bug 读数 10 分 0 秒）
panel2.refresh(makeView({ idleSequenceGapMs: 25000, standbyIdleSec: 600 }));
eq('gap=25000 ⇒ 滑块停在 100', gapSlider.value, '100');
eq(
  'gap=25000 ⇒ 读数 = 10000 毫秒（由滑块格反算）',
  gapReadout.textContent,
  '10000 毫秒'
);
eq('standby=600 ⇒ 滑块停在 100', standbySlider.value, '100');
eq('standby=600 ⇒ 读数 = 5 分 0 秒', standbyReadout.textContent, '5 分 0 秒');
click(must('wb-set-save'));
eq(
  '保存的 gap 也钳到 10000（显示 == 保存）',
  lastSaved().idleSequenceGapMs,
  10000
);
eq(
  '保存的 standby 也钳到 300（显示 == 保存）',
  lastSaved().standbyIdleSec,
  300
);

// 可表示值：500ms / 25s 不应被改动
panel2.refresh(makeView({ idleSequenceGapMs: 500, standbyIdleSec: 25 }));
eq('gap=500 ⇒ 滑块 5', gapSlider.value, '5');
eq('gap=500 ⇒ 读数 500 毫秒', gapReadout.textContent, '500 毫秒');
eq('standby=25 ⇒ 滑块 25', standbySlider.value, '25');
eq('standby=25 ⇒ 读数 25 秒', standbyReadout.textContent, '25 秒');
click(must('wb-set-save'));
eq('保存 gap=500（可表示值未被改动）', lastSaved().idleSequenceGapMs, 500);
eq('保存 standby=25（可表示值未被改动）', lastSaved().standbyIdleSec, 25);

// 拖动（自绘滑块发 input）：draft / 读数 / 保存值必须同步
gapSlider.value = '30';
fire(gapSlider, 'input');
eq('gap 拖到第 30 格 ⇒ 读数 3000 毫秒', gapReadout.textContent, '3000 毫秒');
standbySlider.value = '30';
fire(standbySlider, 'input');
eq('standby 拖到第 30 格 ⇒ 读数 30 秒', standbyReadout.textContent, '30 秒');
click(must('wb-set-save'));
eq('拖动后保存 gap=3000', lastSaved().idleSequenceGapMs, 3000);
eq('拖动后保存 standby=30', lastSaved().standbyIdleSec, 30);

// 再拖到 0 秒（旧映射下限 5 秒表达不了）⇒ 0 可表达且保存为 0
standbySlider.value = '0';
fire(standbySlider, 'input');
eq('standby 拖到 0 格 ⇒ 读数 0 秒', standbyReadout.textContent, '0 秒');
click(must('wb-set-save'));
eq('保存 standby=0', lastSaved().standbyIdleSec, 0);

panel2.dispose();

console.log(
  '\n' +
    (fail === 0 ? '全部通过' : '有失败项') +
    '：' +
    pass +
    ' pass / ' +
    fail +
    ' fail'
);
process.exit(fail === 0 ? 0 : 1);
