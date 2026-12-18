// 回归 85：**条件 AST**（PLAN S4 / §2.2）
//
// 跑法：npx ts-node --transpile-only _regress/85_回归_条件AST.ts
//
// 铁律：`compileCondition(cond)` 是纯函数，时钟与上下文**全部注入** ⇒
// 所有断言都能钉死到具体日期，不依赖跑测试的那一天。
import { Condition } from '../src/config.type';
import {
  compileCondition,
  describeCondition,
  inspectCondition,
} from '../src/conditions';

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

/** 本地时间构造（避免 UTC 偏移把断言弄歪） */
const at = (h: number, min = 0, y = 2026, mo = 0, d = 15): Date =>
  new Date(y, mo, d, h, min, 0, 0);

const test = (
  cond: unknown,
  now: Date,
  ctx: Parameters<ReturnType<typeof compileCondition>>[1] = {}
): boolean => compileCondition(cond as Condition)(now, ctx);

console.log('\nA. time：跨零点 / 边界 / 全天');
const night: Condition = { time: { start: 23, end: 4 } };
eq(
  'A1 {23,4} 命中 23:30 / 03:59 / 00:00',
  [test(night, at(23, 30)), test(night, at(3, 59)), test(night, at(0, 0))],
  [true, true, true]
);
eq(
  'A2 {23,4} 不命中 04:00 / 12:00 / 22:59',
  [test(night, at(4, 0)), test(night, at(12)), test(night, at(22, 59))],
  [false, false, false]
);
const morning: Condition = { time: { start: 5, end: 12 } };
eq(
  'A3 含起点、不含终点（05:00 ✓ / 12:00 ✗）',
  [test(morning, at(5)), test(morning, at(11, 59)), test(morning, at(12))],
  [true, true, false]
);
eq(
  'A4 start === end = 全天：求值恒真 / 校验合法 / 文案"时段 全天"',
  [
    test({ time: { start: 8, end: 8 } }, at(8)),
    test({ time: { start: 0, end: 0 } }, at(23, 59)),
    inspectCondition({ time: { start: 8, end: 8 } }).invalid.length,
    describeCondition({ time: { start: 8, end: 8 } }),
  ],
  [true, true, 0, '时段 全天']
);
eq(
  'A5 非法小时仍非法（NaN / Infinity / 25）且 time 求值 fail-open',
  [
    inspectCondition({ time: { start: NaN, end: 8 } }).invalid.length,
    inspectCondition({ time: { start: Infinity, end: 8 } }).invalid.length,
    inspectCondition({ time: { start: 25, end: 8 } }).invalid.length,
    describeCondition({ time: { start: 25, end: 8 } }),
    test({ time: { start: 25, end: 8 } }, at(8)),
  ],
  [1, 1, 1, '时段（非法）', true]
);

console.log('\nB. calendar：日 / 区间（跨年）/ 星期');
eq(
  'B1 {month:2,day:14} 只命中 2 月 14 日',
  [
    test({ calendar: { month: 2, day: 14 } }, at(10, 0, 2026, 1, 14)),
    test({ calendar: { month: 2, day: 14 } }, at(10, 0, 2026, 1, 15)),
    test({ calendar: { month: 2, day: 14 } }, at(10, 0, 2026, 2, 14)),
  ],
  [true, false, false]
);
eq(
  'B2 month 单独给 ⇒ 整月',
  [
    test({ calendar: { month: 3 } }, at(0, 0, 2026, 2, 1)),
    test({ calendar: { month: 3 } }, at(0, 0, 2026, 2, 31)),
    test({ calendar: { month: 3 } }, at(0, 0, 2026, 3, 1)),
  ],
  [true, true, false]
);
const xmas: Condition = { calendar: { from: '12-24', to: '01-05' } };
eq(
  'B3 12-24 ~ 01-05 跨年',
  [
    test(xmas, at(12, 0, 2026, 11, 24)),
    test(xmas, at(12, 0, 2026, 11, 31)),
    test(xmas, at(12, 0, 2027, 0, 1)),
    test(xmas, at(12, 0, 2027, 0, 5)),
    test(xmas, at(12, 0, 2027, 0, 6)),
    test(xmas, at(12, 0, 2026, 5, 1)),
  ],
  [true, true, true, true, false, false]
);
/** 2026-01-05 是周一；2026-01-07 是周三 */
eq(
  'B4 weekday [1,3]（周一/周三）',
  [
    test({ calendar: { weekday: [1, 3] } }, at(9, 0, 2026, 0, 5)),
    test({ calendar: { weekday: [1, 3] } }, at(9, 0, 2026, 0, 6)),
    test({ calendar: { weekday: [1, 3] } }, at(9, 0, 2026, 0, 7)),
  ],
  [true, false, true]
);
eq(
  'B5 month+day+weekday 是 AND',
  [
    test(
      { calendar: { month: 1, day: 5, weekday: [1] } },
      at(9, 0, 2026, 0, 5)
    ),
    test(
      { calendar: { month: 1, day: 5, weekday: [2] } },
      at(9, 0, 2026, 0, 5)
    ),
  ],
  [true, false]
);

console.log('\nC. ctx：静置 / 热区 / 信号');
const idle: Condition = { ctx: { idleMs: 60000 } };
eq(
  'C1 idleMs 是 ">=" 判据（60000 恰好命中）',
  [
    test(idle, at(12), { idleMs: 60000 }),
    test(idle, at(12), { idleMs: 59999 }),
    test(idle, at(12), {}),
  ],
  [true, false, false]
);
eq(
  'C2 zone 精确匹配',
  [
    test({ ctx: { zone: 'hand' } }, at(12), { zone: 'hand' }),
    test({ ctx: { zone: 'hand' } }, at(12), { zone: 'body' }),
    test({ ctx: { zone: 'hand' } }, at(12), {}),
  ],
  [true, false, false]
);
eq(
  'C3 signal 是"之一"',
  [
    test({ ctx: { signal: ['boot', 'focus'] } }, at(12), { signal: 'boot' }),
    test({ ctx: { signal: ['boot'] } }, at(12), { signal: 'resume' }),
  ],
  [true, false]
);
eq(
  'C4 ctx 多字段是 AND',
  test({ ctx: { idleMs: 1000, zone: 'hand' } }, at(12), {
    idleMs: 2000,
    zone: 'body',
  }),
  false
);

console.log('\nD. 组合子 / 未知键 / 非法结构');
eq(
  'D1 all / any / not',
  [
    test(
      { all: [{ time: { start: 5, end: 12 } }, { calendar: { month: 1 } }] },
      at(9)
    ),
    test(
      { all: [{ time: { start: 5, end: 12 } }, { calendar: { month: 2 } }] },
      at(9)
    ),
    test(
      { any: [{ time: { start: 5, end: 12 } }, { calendar: { month: 2 } }] },
      at(9)
    ),
    test({ not: { time: { start: 5, end: 12 } } }, at(9)),
  ],
  [true, false, true, false]
);
eq(
  'D2 all:[] = 恒真 / any:[] = 恒假',
  [test({ all: [] }, at(9)), test({ any: [] }, at(9))],
  [true, false]
);
eq('D3 没写 when ⇒ 恒真', test(undefined, at(9)), true);
eq(
  'D4 未知键 ⇒ 恒真 + 报 unknown（不关事件）',
  [test({ chance: 0.1 }, at(9)), inspectCondition({ chance: 0.1 }).unknown],
  [true, ['chance']]
);
eq(
  'D5 已知键 + 未知键并存 ⇒ 已知键仍生效',
  test({ time: { start: 5, end: 12 }, foo: 1 }, at(20)),
  false
);
eq(
  'D6 结构错误：month 13 / from 无 to / weekday 7 / not 不是对象',
  [
    inspectCondition({ calendar: { month: 13 } }).invalid.length,
    inspectCondition({ calendar: { from: '12-24' } }).invalid.length,
    inspectCondition({ calendar: { weekday: [7] } }).invalid.length,
    inspectCondition({ not: 3 }).invalid.length,
  ],
  [1, 1, 1, 1]
);
ok(
  'D7 求值绝不 throw（垃圾输入）',
  (() => {
    const junk = [
      null,
      3,
      'x',
      { all: 'x' },
      { time: { start: 'a' } },
      { not: 5 },
    ];
    try {
      junk.forEach((c) => test(c, at(9)));
      return true;
    } catch (err) {
      return false;
    }
  })()
);

console.log('\nE. describeCondition（唯一文案起点）');
eq(
  'E1 2月14日 ∧ 时段 23:00–04:00（跨零点标注）',
  describeCondition({
    all: [{ calendar: { month: 2, day: 14 } }, { time: { start: 23, end: 4 } }],
  }),
  '2月14日 ∧ 时段 23:00–04:00（跨零点）'
);
eq(
  'E2 区间 + 星期',
  describeCondition({ calendar: { from: '12-24', to: '01-05', weekday: [1] } }),
  '12-24 ~ 01-05 ∧ 周一'
);
eq(
  'E3 上下文',
  describeCondition({
    all: [{ ctx: { idleMs: 30000 } }, { ctx: { zone: 'hand' } }],
  }),
  '静置 ≥ 30 秒 ∧ 热区 "hand"'
);
eq('E4 未知键', describeCondition({ chance: 0.1 }), '未知条件（按恒真处理）');
eq('E5 缺省', describeCondition(undefined), '恒真');
eq(
  'E6 同一 AST 输出稳定（连跑两次相同）',
  describeCondition(night) === describeCondition(night),
  true
);

/* ══ F. dates（日期表 —— 农历节日的落点，2026-10-21） ═══════════ */

console.log('\nF. dates：每年型 / 指定年 / 混合 / 写坏');

const annual: Condition = { dates: ['02-14'] };
ok(
  'F1 "MM-DD" 每年命中（2026 与 2031 的 2 月 14 日）',
  test(annual, at(9, 0, 2026, 1, 14)) && test(annual, at(9, 0, 2031, 1, 14))
);
ok('F2 不是那天 ⇒ 不命中', !test(annual, at(9, 0, 2026, 1, 15)));

const exact: Condition = { dates: ['2027-02-06'] };
ok(
  'F3 "YYYY-MM-DD" 只在那一年的那天命中',
  test(exact, at(9, 0, 2027, 1, 6)) && !test(exact, at(9, 0, 2028, 1, 6))
);

const mixed: Condition = { dates: ['01-01', '2028-01-26'] };
ok(
  'F4 混合：每年型与指定年互不干扰',
  [
    test(mixed, at(9, 0, 2028, 0, 1)),
    test(mixed, at(9, 0, 2028, 0, 26)),
    test(mixed, at(9, 0, 2029, 0, 26)),
  ].join(',') === 'true,true,false'
);

const leap: Condition = { dates: ['02-29'] };
ok(
  'F5 "02-29" 合法，但只在闰年命中',
  test(leap, at(9, 0, 2028, 1, 29)) && !test(leap, at(9, 0, 2026, 1, 28))
);

ok(
  'F6 写坏 ⇒ **恒假**（不是恒真：否则"天天过节"）',
  [
    test({ dates: [] } as Condition, at(9)),
    test({ dates: ['02-30'] } as Condition, at(9)),
    test({ dates: null } as unknown as Condition, at(9)),
    test({ dates: '02-14' } as unknown as Condition, at(9, 0, 2026, 1, 14)),
  ].join(',') === 'false,false,false,false'
);

eq(
  'F7 inspectCondition：空数组 / 假日期 / 非数组都算 invalid',
  [
    inspectCondition({ dates: [] }).invalid.length,
    inspectCondition({ dates: ['2027-02-30'] }).invalid.length,
    inspectCondition({ dates: '02-14' }).invalid.length,
    inspectCondition({ dates: ['02-14', '2027-02-06'] }).invalid.length,
  ],
  [1, 1, 1, 0]
);

eq(
  'F8 describeCondition：每年型 / 指定年 / 超过 3 个只列前 3',
  [
    describeCondition({ dates: ['02-14'] }),
    describeCondition({ dates: ['2027-02-06'] }),
    describeCondition({
      dates: ['2026-02-17', '2027-02-06', '2028-01-26', '2029-02-13'],
    }),
    describeCondition({ dates: ['02-30'] }),
  ],
  [
    '2月14日',
    '2027年2月6日',
    '2026年2月17日、2027年2月6日、2028年1月26日 等 4 个日期',
    '日期（非法）',
  ]
);

ok(
  'F9 与 time 组合（节日只在晚上问好）',
  test(
    {
      all: [{ dates: ['02-14'] }, { time: { start: 18, end: 23 } }],
    } as Condition,
    at(20, 0, 2026, 1, 14)
  ) &&
    !test(
      {
        all: [{ dates: ['02-14'] }, { time: { start: 18, end: 23 } }],
      } as Condition,
      at(9, 0, 2026, 1, 14)
    )
);

/* ══ G. NaN / Infinity 与三处口径一致（P1-12） ══════════════════ */

console.log('\nG. NaN / Infinity 与 compile / inspect / describe 口径一致');

const badCalendars: Array<[string, unknown]> = [
  ['month:NaN', { calendar: { month: NaN } }],
  ['day:Infinity', { calendar: { day: Infinity } }],
  ['month:2.5', { calendar: { month: 2.5 } }],
  ['month:2 day:NaN', { calendar: { month: 2, day: NaN } }],
  ['weekday:[NaN]', { calendar: { weekday: [NaN] } }],
  ['weekday:[1,Infinity]', { calendar: { weekday: [1, Infinity] } }],
];
badCalendars.forEach(([name, cond]) => {
  const ins = inspectCondition(cond);
  const text = describeCondition(cond);
  eq(
    'G1 非法日历 ' +
      name +
      '：inspect 报错 / 文案"日历（非法）"无 NaN / 求值恒假',
    [
      ins.invalid.length > 0,
      text,
      /NaN|Infinity/.test(text),
      test(cond, at(10, 0, 2026, 1, 14)),
    ],
    [true, '日历（非法）', false, false]
  );
});

const badCtx: Array<[string, unknown]> = [
  ['idleMs:NaN', { ctx: { idleMs: NaN } }],
  ['idleMs:Infinity', { ctx: { idleMs: Infinity } }],
  ['idleMs:-1', { ctx: { idleMs: -1 } }],
  ['zone:""', { ctx: { zone: '' } }],
  ['signal:bogus', { ctx: { signal: 'bogus' } }],
];
badCtx.forEach(([name, cond]) => {
  const ins = inspectCondition(cond);
  const text = describeCondition(cond);
  eq(
    'G2 非法上下文 ' +
      name +
      '：inspect 报错 / 文案"上下文（非法）"无 NaN / 求值恒假',
    [
      ins.invalid.length > 0,
      text,
      /NaN|Infinity/.test(text),
      test(cond, at(12), { idleMs: 999999, zone: 'hand', signal: 'boot' }),
    ],
    [true, '上下文（非法）', false, false]
  );
});

eq(
  'G3 合法配置口径零漂移：inspect 无错 / 文案逐字不变',
  [
    inspectCondition({ time: { start: 5, end: 12 } }).invalid.length,
    describeCondition({ time: { start: 5, end: 12 } }),
    inspectCondition({ calendar: { month: 2, day: 14, weekday: [6] } }).invalid
      .length,
    describeCondition({ calendar: { month: 2, day: 14, weekday: [6] } }),
    inspectCondition({
      ctx: { idleMs: 30000, zone: 'hand', signal: ['boot', 'focus'] },
    }).invalid.length,
    describeCondition({
      ctx: { idleMs: 30000, zone: 'hand', signal: ['boot', 'focus'] },
    }),
  ],
  [
    0,
    '时段 05:00–12:00',
    0,
    '2月14日 ∧ 周六',
    0,
    '静置 ≥ 30 秒 ∧ 热区 "hand" ∧ 信号 boot/focus',
  ]
);

ok(
  'G4 有效性口径一致（合法 ⇒ inspect 0 错 & 文案无"非法"；坏日历/上下文 ⇒ 报错 & 标非法 & 求值恒假）',
  (() => {
    const valid: unknown[] = [
      undefined,
      { time: { start: 5, end: 12 } },
      { time: { start: 8, end: 8 } },
      { calendar: { month: 2, day: 14 } },
      { calendar: { from: '12-24', to: '01-05', weekday: [1] } },
      { dates: ['02-14'] },
      { ctx: { idleMs: 30000 } },
      { all: [{ time: { start: 5, end: 12 } }, { calendar: { month: 1 } }] },
    ];
    const validConsistent = valid.every((c) => {
      const ins = inspectCondition(c);
      const text = describeCondition(c);
      return ins.invalid.length === 0 && text.indexOf('非法') < 0;
    });
    const invalid: unknown[] = [
      { calendar: { month: NaN } },
      { calendar: { weekday: [Infinity] } },
      { ctx: { idleMs: NaN } },
    ];
    const invalidConsistent = invalid.every((c) => {
      const ins = inspectCondition(c);
      const text = describeCondition(c);
      return (
        ins.invalid.length > 0 &&
        text.indexOf('非法') >= 0 &&
        test(c, at(12), { idleMs: 999999 }) === false
      );
    });
    return validConsistent && invalidConsistent;
  })()
);

console.log(
  '\n' + (fail === 0 ? '✅' : '❌') + ' ' + pass + ' PASS / ' + fail + ' FAIL'
);
process.exit(fail === 0 ? 0 : 1);
