/**
 * 条件 AST 的**编译 / 反序列化 / 结构体检**（PLAN §2.2 / §4.2 第 ② 层）。
 *
 * ## 三条硬规矩
 *
 * 1. **不用 `eval`、不用字符串表达式**：WE 的 CEF 里 `eval` 既受限又不可审计。
 * 2. **纯函数**：`compileCondition(cond) => (now, ctx) => boolean` —— 时钟与上下文
 *    全部由外部注入 ⇒ 单测可以把"2 月 14 日 23:30"钉死，不依赖跑测试的那一天。
 * 3. **`describeCondition` 是条件文案的唯一起点**：档案/面板预览只准调它。
 *    反过来，**任何"按全局开关跳过叶子"的路径都被禁止**（PLAN §0 #3）——
 *    否则"档案里写的条件"与"真正执行的条件"必然漂移。
 *
 * ## 未知键：恒真 + 留痕
 *
 * 与 `*Kinds` 的容错口径一致：拼错一个词不该把事件关掉 ⇒ 该叶子**按恒真**处理，
 * 同时由 `inspectCondition` 报一条 `E_COND_UNKNOWN`（coerce）。结构/取值错误（`month: 13`、
 * `weekday: [7]`、`not` 里塞了个数字）才是 `E_COND_INVALID`（reject）。
 * 特别地，`time.start === end` 是**合法**的"全天"（type 注释、校验、求值、文案四处同口径）。
 *
 * ## 叶子解析只有一份（`parseTimeLeaf` / `parseCalendarLeaf` / `parseCtxLeaf`）
 *
 * `compile` / `inspect` / `describe` 不再各写一份 `typeof` 判断：三者都走同一组叶子解析器，
 * 合法性（含有限数 / 整数检查，防 `NaN` / `Infinity` 混进档案文案或恒假判据）只在这里定义。
 */

import { Condition, ConditionContext } from './config.type';

/** 编译后的判据。`now` 缺省 = 现在；`ctx` 缺省 = 空上下文 */
export type CompiledCondition = (now?: Date, ctx?: ConditionContext) => boolean;

const TRUE: CompiledCondition = () => true;

const HOUR_OK = (n: unknown): boolean =>
  typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 24;

/** 有限整数且落在 `[lo, hi]` 内（`NaN` / `Infinity` / 小数一律 false） */
const isIntInRange = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === 'number' &&
  Number.isFinite(v) &&
  Math.floor(v) === v &&
  v >= lo &&
  v <= hi;

/** `'MM-DD'` → `{m, d}`；非法 ⇒ `null` */
const parseMonthDay = (v: unknown): { m: number; d: number } | null => {
  if (typeof v !== 'string') {
    return null;
  }
  const m = /^(\d{2})-(\d{2})$/.exec(v.trim());
  if (!m) {
    return null;
  }
  const mo = Number(m[1]);
  const d = Number(m[2]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) {
    return null;
  }
  return { m: mo, d };
};

const isPlainObject = (v: unknown): v is { [k: string]: unknown } =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/* ══ 叶子解析 / 校验（compile / inspect / describe 的唯一合法性来源） ══
 *
 * 三个消费者都先调这里的解析器；`describe` 与 `inspect` 的合法性逐条同源，
 * 不再出现「档案按 typeof 打出 NaN月NaN日、校验却说它非法」的漂移。
 */

type TimeLeaf = {
  ok: boolean;
  /** 形如 `: ...`（inspectCondition 直接接在 `.time` 后面） */
  error?: string;
  start: number;
  end: number;
  /** `start === end` = 全天（合法；类型注释、校验、求值、文案同口径） */
  allDay: boolean;
};

const parseTimeLeaf = (val: unknown): TimeLeaf => {
  if (!isPlainObject(val)) {
    return {
      ok: false,
      error: ': 必须是 {start,end}',
      start: 0,
      end: 0,
      allDay: false,
    };
  }
  const t = val as { start?: unknown; end?: unknown };
  if (!HOUR_OK(t.start) || !HOUR_OK(t.end)) {
    return {
      ok: false,
      error: ': start/end 必须是 0..24 的小时',
      start: 0,
      end: 0,
      allDay: false,
    };
  }
  const start = t.start as number;
  const end = t.end as number;
  return { ok: true, start, end, allDay: start === end };
};

type MonthDay = { m: number; d: number };

type CalendarLeaf = {
  ok: boolean;
  /** 相对 `.calendar` 的错误片段（`.month: ...` / `: ...`），inspect 直接拼接 */
  errors: string[];
  month?: number;
  day?: number;
  from?: MonthDay;
  to?: MonthDay;
  weekday?: number[];
};

const parseCalendarLeaf = (val: unknown): CalendarLeaf => {
  if (!isPlainObject(val)) {
    return { ok: false, errors: [': 必须是对象'] };
  }
  const c = val as {
    month?: unknown;
    day?: unknown;
    from?: unknown;
    to?: unknown;
    weekday?: unknown;
  };
  const errors: string[] = [];
  const leaf: CalendarLeaf = { ok: true, errors };
  if (c.month !== undefined) {
    if (isIntInRange(c.month, 1, 12)) {
      leaf.month = c.month;
    } else {
      errors.push('.month: 必须是 1..12 的整数');
    }
  }
  if (c.day !== undefined) {
    if (isIntInRange(c.day, 1, 31)) {
      leaf.day = c.day;
    } else {
      errors.push('.day: 必须是 1..31 的整数');
    }
  }
  if (c.from !== undefined) {
    const from = parseMonthDay(c.from);
    if (from) {
      leaf.from = from;
    } else {
      errors.push('.from: 必须是 "MM-DD"');
    }
    if (c.to === undefined) {
      errors.push(': 给了 from 就必须给 to');
    }
  }
  if (c.to !== undefined) {
    const to = parseMonthDay(c.to);
    if (to) {
      leaf.to = to;
    } else {
      errors.push('.to: 必须是 "MM-DD"');
    }
  }
  if (c.weekday !== undefined) {
    if (!Array.isArray(c.weekday)) {
      errors.push('.weekday: 必须是数组');
    } else if (c.weekday.some((d) => !isIntInRange(d, 0, 6))) {
      errors.push('.weekday: 元素必须是 0..6 的整数（0=周日）');
    } else {
      leaf.weekday = c.weekday as number[];
    }
  }
  leaf.ok = errors.length === 0;
  return leaf;
};

type CtxLeaf = {
  ok: boolean;
  errors: string[];
  idleMs?: number;
  zone?: string;
  signal?: string[];
};

/** 允许的 resume / boot 信号名（与 config.type.ConditionContext 一致） */
const CTX_SIGNALS = ['boot', 'visible', 'focus', 'resume'];

const parseCtxLeaf = (val: unknown): CtxLeaf => {
  if (!isPlainObject(val)) {
    return { ok: false, errors: [': 必须是对象'] };
  }
  const x = val as { idleMs?: unknown; zone?: unknown; signal?: unknown };
  const errors: string[] = [];
  const leaf: CtxLeaf = { ok: true, errors };
  if (x.idleMs !== undefined) {
    if (
      typeof x.idleMs === 'number' &&
      Number.isFinite(x.idleMs) &&
      x.idleMs >= 0
    ) {
      leaf.idleMs = x.idleMs;
    } else {
      errors.push('.idleMs: 必须是 >=0 的毫秒数');
    }
  }
  if (x.zone !== undefined) {
    if (typeof x.zone === 'string' && x.zone) {
      leaf.zone = x.zone;
    } else {
      errors.push('.zone: 必须是非空字符串（热区 id）');
    }
  }
  if (x.signal !== undefined) {
    const list = Array.isArray(x.signal) ? x.signal : [x.signal];
    const bad = list.filter((s) => CTX_SIGNALS.indexOf(s as string) < 0);
    if (bad.length) {
      errors.push(
        '.signal: 只支持 boot/visible/focus/resume（实际: ' +
          String(bad.join(',')) +
          '）'
      );
    } else {
      leaf.signal = list as string[];
    }
  }
  leaf.ok = errors.length === 0;
  return leaf;
};

/** 某年某月某日是否真实存在（`2027-02-30` / 非闰年 `02-29` 都要被拒） */
const realDay = (y: number, m: number, d: number): boolean => {
  const t = new Date(y, m - 1, d);
  return t.getFullYear() === y && t.getMonth() === m - 1 && t.getDate() === d;
};

/**
 * 日期表元素 → `{ y, m, d }`；`y === 0` 表示"每年"。
 *
 * 接受 `"MM-DD"`（每年）与 `"YYYY-MM-DD"`（那一年），其余一律 `null`。
 * ⚠️ 每年型用**闰年 2000** 判存在性 ⇒ `"02-29"` 合法（只在闰年命中），
 *   而 `"02-30"` 永远非法。
 */
const parseDateToken = (
  v: unknown
): { y: number; m: number; d: number } | null => {
  if (typeof v !== 'string') {
    return null;
  }
  const s = v.trim();
  const ym = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (ym) {
    const y = Number(ym[1]);
    const mo = Number(ym[2]);
    const d = Number(ym[3]);
    return mo >= 1 && mo <= 12 && realDay(y, mo, d) ? { y, m: mo, d } : null;
  }
  const md = parseMonthDay(s);
  if (md) {
    return realDay(2000, md.m, md.d) ? { y: 0, m: md.m, d: md.d } : null;
  }
  return null;
};

/** 日期表是否命中（`"MM-DD"` 每年、`"YYYY-MM-DD"` 只那一年；混合合法） */
const datesHit = (list: readonly unknown[], now: Date): boolean => {
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  const d = now.getDate();
  for (let i = 0; i < list.length; i += 1) {
    const t = parseDateToken(list[i]);
    if (t && t.m === m && t.d === d && (t.y === 0 || t.y === y)) {
      return true;
    }
  }
  return false;
};

/** 已知的 AST 键（别的键 ⇒ `E_COND_UNKNOWN`，该叶子恒真） */
const KNOWN_KEYS = ['all', 'any', 'not', 'time', 'calendar', 'dates', 'ctx'];

/**
 * 条件体检结果。
 *
 * - `unknown`：出现了不认识的键（coerce：恒真）
 * - `invalid`：结构/取值错误（reject：不可播）
 *
 * ⚠️ 两类**分开**：把"拼错"当 reject 会把事件整条关掉，把"类型错"当 coerce
 *   会让 `month: 13` 静默变成"恒真"、情人节天天过。
 */
export type ConditionInspection = {
  unknown: string[];
  invalid: string[];
};

/**
 * 结构体检（供 `eventValidate` 使用，**不参与求值**）。
 *
 * 深度遍历；同一处错误只报一次（用 `path` 定位，如 `all[1].calendar.month`）。
 */
export const inspectCondition = (
  cond: unknown,
  path = '',
  out: ConditionInspection = { unknown: [], invalid: [] }
): ConditionInspection => {
  if (cond === undefined || cond === null) {
    return out;
  }
  if (!isPlainObject(cond)) {
    out.invalid.push(path + ': 条件必须是对象');
    return out;
  }
  const keys = Object.keys(cond);
  const unknownKeys = keys.filter((k) => KNOWN_KEYS.indexOf(k) < 0);
  if (unknownKeys.length) {
    unknownKeys.forEach((k) => out.unknown.push((path ? path + '.' : '') + k));
    /** 未知键：整叶子按恒真，但**不再**继续校验它内部（那是别人的方言） */
    if (keys.length === 1) {
      return out;
    }
  }
  const known = keys.filter((k) => KNOWN_KEYS.indexOf(k) >= 0);
  if (known.length > 1) {
    out.invalid.push(
      path +
        ': 一个对象里只能有一个组合子/叶子键（实际: ' +
        known.join(', ') +
        '）'
    );
    return out;
  }
  if (!known.length) {
    return out;
  }
  const key = known[0];
  const val = cond[key];
  if (key === 'all' || key === 'any') {
    if (!Array.isArray(val)) {
      out.invalid.push(path + '.' + key + ': 必须是数组');
      return out;
    }
    val.forEach((c, i) =>
      inspectCondition(c, path + '.' + key + '[' + i + ']', out)
    );
    return out;
  }
  if (key === 'not') {
    if (!isPlainObject(val)) {
      out.invalid.push(path + '.not: 必须是条件对象');
    } else {
      inspectCondition(val, path + '.not', out);
    }
    return out;
  }
  if (key === 'time') {
    const leaf = parseTimeLeaf(val);
    if (!leaf.ok) {
      out.invalid.push(path + '.time' + (leaf.error ?? ''));
    }
    /** `start === end` = 全天（合法），不再报 invalid */
    return out;
  }
  if (key === 'calendar') {
    const leaf = parseCalendarLeaf(val);
    leaf.errors.forEach((e) => out.invalid.push(path + '.calendar' + e));
    return out;
  }
  if (key === 'dates') {
    if (!Array.isArray(val)) {
      out.invalid.push(
        path + '.dates: 必须是 "MM-DD" / "YYYY-MM-DD" 字符串数组'
      );
      return out;
    }
    if (!val.length) {
      out.invalid.push(
        path +
          '.dates: 空数组（永不命中）—— 要停用这条事件请写 "enabled": false'
      );
      return out;
    }
    val.forEach((d, i) => {
      if (!parseDateToken(d)) {
        out.invalid.push(
          path + '.dates[' + i + ']: 不是合法日期（"MM-DD" 或 "YYYY-MM-DD"）'
        );
      }
    });
    return out;
  }
  // ctx
  const ctxLeaf = parseCtxLeaf(val);
  ctxLeaf.errors.forEach((e) => out.invalid.push(path + '.ctx' + e));
  return out;
};

/** 日历是否命中（`from/to` 可跨年：`12-24` → `01-05`）；输入必须是合法叶子 */
const calendarHit = (leaf: CalendarLeaf, now: Date): boolean => {
  if (leaf.month !== undefined && now.getMonth() + 1 !== leaf.month) {
    return false;
  }
  if (leaf.day !== undefined && now.getDate() !== leaf.day) {
    return false;
  }
  if (leaf.from && leaf.to) {
    /** 用 `MMDD` 整数比较；`from > to` ⇒ 跨年 */
    const cur = (now.getMonth() + 1) * 100 + now.getDate();
    const a = leaf.from.m * 100 + leaf.from.d;
    const b = leaf.to.m * 100 + leaf.to.d;
    const inside = a <= b ? cur >= a && cur <= b : cur >= a || cur <= b;
    if (!inside) {
      return false;
    }
  }
  if (leaf.weekday && leaf.weekday.indexOf(now.getDay()) < 0) {
    return false;
  }
  return true;
};

/**
 * 编译条件。
 *
 * | 输入 | 行为 |
 * |---|---|
 * | `undefined` / `{}`（空对象） | 恒真（老 config 无 `when` 走这里） |
 * | 未知键 | **恒真**（错误由 `inspectCondition` 报，求值不许抛） |
 * | `time` 结构/取值非法 | 恒真（fail-open 沿用旧口径）；`start === end` = 全天（合法，恒真） |
 * | `calendar` / `ctx` 结构/取值非法 | **恒假**（与 `dates` 同口径：坏条件绝不意外命中） |
 * | `time` / `calendar` / `ctx` | 按注入的 `now` / `ctx` 判定 |
 * | `dates` | 按注入的 `now` 判日；**写坏了恒假**（见下面的分支注释） |
 *
 * ★ **求值绝不 throw**：壁纸里一条坏条件炸掉整个 tick，比"这条不播"严重得多。
 * ★ **合法性只来自共享叶子解析器**（`parseTimeLeaf` / `parseCalendarLeaf` / `parseCtxLeaf`），
 *   不在本函数里另写一套 `typeof` 判断。
 */
export const compileCondition = (
  cond?: Condition | unknown
): CompiledCondition => {
  if (cond === undefined || cond === null) {
    return TRUE;
  }
  if (!isPlainObject(cond)) {
    return TRUE;
  }
  const keys = Object.keys(cond);
  if (!keys.length) {
    return TRUE;
  }
  const known = keys.filter((k) => KNOWN_KEYS.indexOf(k) >= 0);
  if (!known.length) {
    /** 只有未知键 ⇒ 恒真（coerce） */
    return TRUE;
  }
  if (known.length > 1) {
    return TRUE;
  }
  const key = known[0];
  const val = (cond as { [k: string]: unknown })[key];

  if (key === 'all' || key === 'any') {
    if (!Array.isArray(val)) {
      return TRUE;
    }
    const children = val.map((c) => compileCondition(c));
    if (!children.length) {
      /** `all: []` = 恒真；`any: []` = 恒假（空析取） */
      return key === 'all' ? TRUE : () => false;
    }
    return key === 'all'
      ? (now, ctx) => children.every((f) => f(now, ctx))
      : (now, ctx) => children.some((f) => f(now, ctx));
  }
  if (key === 'not') {
    const inner = compileCondition(val);
    return (now, ctx) => !inner(now, ctx);
  }
  if (key === 'time') {
    const leaf = parseTimeLeaf(val);
    /** 非法沿用 fail-open（恒真）；`start === end` = 全天（合法，恒真） */
    if (!leaf.ok || leaf.allDay) {
      return TRUE;
    }
    const start = leaf.start;
    const end = leaf.end;
    return (now) => {
      const h = (now ?? new Date()).getHours();
      return start < end ? h >= start && h < end : h >= start || h < end;
    };
  }
  if (key === 'calendar') {
    const leaf = parseCalendarLeaf(val);
    if (!leaf.ok) {
      /** 非法（含 month/day 为 NaN / Infinity / 小数）⇒ 恒假，绝不 fail-open */
      return () => false;
    }
    return (now) => calendarHit(leaf, now ?? new Date());
  }
  if (key === 'dates') {
    /**
     * ⚠️ 与 `time` 的"非法 ⇒ 恒真"**刻意不同**：日期表不可用时返回**恒假**。
     *
     * 一份写坏的节日表若 fail-open，症状是"天天过节"——比"这条不播"难发现得多，
     * 而且它会在同一天里把所有高优先级节日事件一起放出来。宁可不播。
     * （结构错误仍由 `inspectCondition` 报 `E_COND_INVALID`，不是静默。）
     */
    if (!Array.isArray(val) || !val.length) {
      return () => false;
    }
    const list = val.filter((d) => parseDateToken(d) !== null);
    if (!list.length) {
      return () => false;
    }
    return (now) => datesHit(list, now ?? new Date());
  }
  // ctx
  const ctxLeaf = parseCtxLeaf(val);
  if (!ctxLeaf.ok) {
    return () => false;
  }
  const wantIdle = ctxLeaf.idleMs;
  const wantZone = ctxLeaf.zone;
  const wantSignals = ctxLeaf.signal;
  return (_now, ctx) => {
    const x = ctx ?? {};
    if (
      wantIdle !== undefined &&
      !(typeof x.idleMs === 'number' && x.idleMs >= wantIdle)
    ) {
      return false;
    }
    if (wantZone !== undefined && x.zone !== wantZone) {
      return false;
    }
    if (wantSignals && (!x.signal || wantSignals.indexOf(x.signal) < 0)) {
      return false;
    }
    return true;
  };
};

const pad2 = (n: number): string => (n < 10 ? '0' + n : String(n));

/**
 * 条件 → 人话（**档案条件列与面板预览只准调它**）。
 *
 * 输出刻意稳定：同样的 AST 永远得到同一串文本（回归里写死断言）。
 * 例：`2月14日 ∧ 时段 23:00–04:00`。
 */
export const describeCondition = (
  cond?: Condition | unknown,
  /** 嵌套层：`all`/`any`/`not` 内部才需要括号，顶层不加（档案列更短） */
  nested = false
): string => {
  if (cond === undefined || cond === null) {
    return '恒真';
  }
  if (!isPlainObject(cond)) {
    return '未知条件（按恒真处理）';
  }
  const keys = Object.keys(cond);
  if (!keys.length) {
    return '恒真';
  }
  const known = keys.filter((k) => KNOWN_KEYS.indexOf(k) >= 0);
  if (!known.length) {
    return '未知条件（按恒真处理）';
  }
  if (known.length > 1) {
    return '未知条件（按恒真处理）';
  }
  const key = known[0];
  const val = (cond as { [k: string]: unknown })[key];
  if (key === 'all' || key === 'any') {
    const list = Array.isArray(val) ? val : [];
    if (!list.length) {
      return key === 'all' ? '恒真' : '恒假';
    }
    const inner = list.map((c) => describeCondition(c, true));
    const text = inner.join(key === 'all' ? ' ∧ ' : ' ∨ ');
    return list.length > 1 && nested ? '(' + text + ')' : text;
  }
  if (key === 'not') {
    return '¬(' + describeCondition(val, true) + ')';
  }
  if (key === 'time') {
    const leaf = parseTimeLeaf(val);
    if (!leaf.ok) {
      return '时段（非法）';
    }
    if (leaf.allDay) {
      return '时段 全天';
    }
    const s = leaf.start;
    const e = leaf.end;
    return (
      '时段 ' + pad2(s) + ':00–' + pad2(e) + ':00' + (s > e ? '（跨零点）' : '')
    );
  }
  if (key === 'calendar') {
    const leaf = parseCalendarLeaf(val);
    if (!leaf.ok) {
      /** 非法（含 NaN / Infinity）统一文案，绝不再拼出 `NaN月NaN日` */
      return '日历（非法）';
    }
    const parts: string[] = [];
    if (leaf.month !== undefined && leaf.day !== undefined) {
      parts.push(leaf.month + '月' + leaf.day + '日');
    } else if (leaf.month !== undefined) {
      parts.push(leaf.month + '月');
    } else if (leaf.day !== undefined) {
      parts.push('每月' + leaf.day + '日');
    }
    if (leaf.from && leaf.to) {
      parts.push(
        pad2(leaf.from.m) +
          '-' +
          pad2(leaf.from.d) +
          ' ~ ' +
          pad2(leaf.to.m) +
          '-' +
          pad2(leaf.to.d)
      );
    }
    if (leaf.weekday && leaf.weekday.length) {
      const names = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
      parts.push(leaf.weekday.map((d) => names[d] ?? String(d)).join('/'));
    }
    return parts.length ? parts.join(' ∧ ') : '日历（无判据）';
  }
  if (key === 'dates') {
    const list = Array.isArray(val) ? val : [];
    const texts: string[] = [];
    list.forEach((d) => {
      const t = parseDateToken(d);
      if (!t) {
        return;
      }
      texts.push(
        t.y === 0
          ? t.m + '月' + t.d + '日'
          : t.y + '年' + t.m + '月' + t.d + '日'
      );
    });
    if (!texts.length) {
      return '日期（非法）';
    }
    /** 名单太长时只列前 3 个 + 总数（档案那一列放不下 7 个春节） */
    return (
      texts.slice(0, 3).join('、') +
      (texts.length > 3 ? ' 等 ' + texts.length + ' 个日期' : '')
    );
  }
  // ctx
  const ctxLeaf = parseCtxLeaf(val);
  if (!ctxLeaf.ok) {
    return '上下文（非法）';
  }
  const parts: string[] = [];
  if (ctxLeaf.idleMs !== undefined) {
    parts.push('静置 ≥ ' + Math.round(ctxLeaf.idleMs / 1000) + ' 秒');
  }
  if (ctxLeaf.zone !== undefined) {
    parts.push('热区 "' + ctxLeaf.zone + '"');
  }
  if (ctxLeaf.signal !== undefined) {
    parts.push('信号 ' + ctxLeaf.signal.join('/'));
  }
  return parts.length ? parts.join(' ∧ ') : '上下文（无判据）';
};
