// 回归 130：**列表型覆盖的版本迁移机制**（TODO #11，2026-12-22）
//
// 跑法（仓库根目录，不需要浏览器）：
//   npx ts-node --transpile-only _regress/130_回归_列表覆盖迁移.ts
//
// 钉住：
//   A. v1 → v2 旧键迁移：touchPhases → phases、待机旧布尔 → standbyKinds，
//      旧键从存档里删除，schema 盖成 2；
//   B. 列表归一：phases / *Kinds 去重、按注册表/类别顺序排序、丢弃非法值；
//      [] 保持「显式全关」，全非法数组删字段（交运行时缺省回落）；
//   C. 新事件族补勾仍生效，且迁移后是幂等的（同对象、不重复写）；
//   D. 覆盖层落盘后（JSON 往返）重新迁移不改变结果。
//
// ⚠️ `100_dom_stub` 必须**第一个** import：它装好 window.localStorage。
import './100_dom_stub';
import { buildFamilyRegistry } from '../src/dialogue';
import {
  applyOverrides,
  clearOverrides,
  migrateSettingsOverrides,
  readOverrides,
  readView,
  SETTINGS_SCHEMA_VERSION,
  SETTINGS_STORAGE_KEY,
  SettingsOverrides,
} from '../src/settingsStore';
import { Configs } from '../src/config.type';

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
    console.log(`  FAIL  ${name}\n          got = ${a}\n          want= ${b}`);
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

const regSimple = buildFamilyRegistry([
  { id: 'normal', label: '普通事件', fallback: true, default: true },
]);
const reg3 = buildFamilyRegistry([
  { id: 'normal', label: '普通事件', fallback: true, default: true },
  { id: 'festival', label: '节日事件', default: true },
  { id: 'custom', label: '自定义事件', default: true, keyPrefix: 'custom:' },
]);

console.log('\nA. v1 → v2 旧键迁移');

clearOverrides();
const legacy = {
  // 旧字段名（改名前的触摸事件族）
  touchPhases: ['normal'],
  // 旧待机布尔（standbyKinds 缺席时等价于 chat + greet + touch）
  standbyGreetEnabled: true,
  standbyTouchEnabled: true,
  // 顺序/重复/非法值混杂的列表
  touchKinds: ['touch', 'chat', 'touch', 'bogus'],
  resumeKinds: [],
  phasesSeen: ['normal', 'normal', 3],
} as unknown as SettingsOverrides;
const migrated = migrateSettingsOverrides(legacy, regSimple);
eq(
  'A1 touchPhases 迁成 phases、旧键删除',
  [migrated.phases, 'touchPhases' in migrated],
  [['normal'], false]
);
eq(
  'A2 旧待机布尔迁成 standbyKinds（chat 恒在 + 两个 true），旧键删除',
  [
    migrated.standbyKinds,
    'standbyGreetEnabled' in migrated,
    'standbyTouchEnabled' in migrated,
  ],
  [['chat', 'greet', 'touch'], false, false]
);
eq(
  'A3 *_Kinds 去重、按 TRIGGER_KIND_ORDER 排序并丢弃非法值；[] 保留',
  [migrated.touchKinds, migrated.resumeKinds],
  [['chat', 'touch'], []]
);
eq('A4 phasesSeen 去脏去重', migrated.phasesSeen, ['normal']);
eq('A5 schema 盖为当前版本', migrated.schema, SETTINGS_SCHEMA_VERSION);
const rawStored = JSON.parse(
  (global as any).window.localStorage.getItem(SETTINGS_STORAGE_KEY)
);
eq(
  'A6 落盘是整份替换（旧键不残留）',
  [
    rawStored.schema,
    rawStored.touchPhases === undefined,
    rawStored.standbyGreetEnabled === undefined,
    rawStored.touchKinds,
  ],
  [SETTINGS_SCHEMA_VERSION, true, true, ['chat', 'touch']]
);
ok(
  'A7 原输入对象不被就地修改',
  legacy.phases === undefined &&
    (legacy as any).touchPhases.join(',') === 'normal'
);

console.log('\nB. 新键优先与边界输入');

const both = migrateSettingsOverrides(
  {
    phases: ['normal'],
    touchPhases: ['ghost'],
  } as unknown as SettingsOverrides,
  regSimple
);
eq(
  'B1 phases 与 touchPhases 同在 ⇒ phases 优先，旧键删除',
  [both.phases, 'touchPhases' in both],
  [['normal'], false]
);

const withStandby = migrateSettingsOverrides(
  {
    standbyKinds: ['chat'],
    standbyGreetEnabled: true,
    standbyTouchEnabled: true,
  } as unknown as SettingsOverrides,
  regSimple
);
eq(
  'B2 standbyKinds 已在 ⇒ 忽略并清理旧待机布尔',
  [
    withStandby.standbyKinds,
    'standbyGreetEnabled' in withStandby,
    'standbyTouchEnabled' in withStandby,
  ],
  [['chat'], false, false]
);

const boundary = migrateSettingsOverrides(
  {
    phases: ['nope'],
    touchKinds: ['bogus'],
    resumeKinds: [],
    standbyKinds: 'chat',
  } as unknown as SettingsOverrides,
  regSimple
);
eq(
  'B3 全非法 / 非数组列表删字段（回落缺省）；[] 保留「全关」',
  [
    'phases' in boundary,
    'touchKinds' in boundary,
    'standbyKinds' in boundary,
    boundary.resumeKinds,
  ],
  [false, false, false, []]
);

const emptyPhase = migrateSettingsOverrides(
  // 已记账 ⇒ 新族补勾不会往空数组里加东西，专门验证「[] 保持全关」
  { phases: [], phasesSeen: ['normal'] } as SettingsOverrides,
  regSimple
);
eq(
  'B4 显式空 phases 保持 []（不会被当成「没配」退回缺省）',
  emptyPhase.phases,
  []
);

const emptyPhaseUnseen = migrateSettingsOverrides(
  { phases: [] } as SettingsOverrides,
  reg3
);
eq(
  'B5 空 phases 且 phasesSeen 缺失：只记账，不补勾默认族',
  [emptyPhaseUnseen.phases, emptyPhaseUnseen.phasesSeen],
  [[], ['normal', 'festival', 'custom']]
);
const emptyPhaseAgain = migrateSettingsOverrides(emptyPhaseUnseen, reg3);
eq('B6 再次迁移空 phases 仍保持全关', emptyPhaseAgain.phases, []);
ok(
  'B7 空 phases 记账后再次迁移幂等',
  emptyPhaseAgain === emptyPhaseUnseen
);

const emptyPhaseSeen = migrateSettingsOverrides(
  { phases: [], phasesSeen: [] } as SettingsOverrides,
  reg3
);
eq(
  'B8 phasesSeen=[] 也不会让空 phases 补勾默认族',
  [emptyPhaseSeen.phases, emptyPhaseSeen.phasesSeen],
  [[], ['normal', 'festival', 'custom']]
);

clearOverrides();
const futureSchema: SettingsOverrides = {
  schema: SETTINGS_SCHEMA_VERSION + 1,
  phases: [],
  standbyKinds: ['touch'],
};
const futureStored = JSON.stringify(futureSchema);
(global as any).window.localStorage.setItem(SETTINGS_STORAGE_KEY, futureStored);
const futureMigrated = migrateSettingsOverrides(futureSchema, reg3);
eq(
  'B9 未知未来 schema 原样返回，不降级、不改覆盖字段',
  [futureMigrated === futureSchema, futureMigrated.schema, futureMigrated.phases],
  [true, SETTINGS_SCHEMA_VERSION + 1, []]
);
eq(
  'B10 未知未来 schema 不回写 localStorage',
  (global as any).window.localStorage.getItem(SETTINGS_STORAGE_KEY),
  futureStored
);

console.log('\nC. 新事件族补勾 + 幂等');

const withFam = migrateSettingsOverrides(
  { phases: ['normal'] } as SettingsOverrides,
  reg3
);
eq('C1 老存档 phases=[normal] 自动补默认新族', withFam.phases, [
  'normal',
  'festival',
  'custom',
]);
ok(
  'C2 补勾记账 phasesSeen 含三族',
  (withFam.phasesSeen ?? []).slice().sort().join(',') ===
    'custom,festival,normal',
  JSON.stringify(withFam.phasesSeen)
);

const userUnChecked = migrateSettingsOverrides(
  {
    schema: SETTINGS_SCHEMA_VERSION,
    phases: ['normal'],
    phasesSeen: ['normal', 'festival', 'custom'],
  },
  reg3
);
eq('C3 已记账的族取消勾选后不被回补', userUnChecked.phases, ['normal']);

// 无变化时返回原对象（不重复写盘）
const stableRef: SettingsOverrides = {
  schema: SETTINGS_SCHEMA_VERSION,
  phases: ['normal'],
  phasesSeen: ['normal'],
};
const stable = migrateSettingsOverrides(stableRef, regSimple);
ok('C4 已是当前版本且无变化 ⇒ 返回原对象（引用相等）', stable === stableRef);

console.log('\nD. applyOverrides / readView 生效值');

const cfg = {
  subtitle: {
    eventFamilies: [
      { id: 'normal', label: '普通事件', fallback: true, default: true },
    ],
    standbyKinds: ['chat'],
    touchKinds: ['touch'],
    resumeKinds: ['greet'],
    phases: ['normal'],
  },
} as unknown as Configs;
const effective = applyOverrides(
  cfg,
  migrateSettingsOverrides(
    {
      touchPhases: ['normal'],
      touchKinds: ['touch', 'greet'],
      standbyGreetEnabled: true,
    } as unknown as SettingsOverrides,
    regSimple
  )
);
const view = readView(effective);
eq(
  'D1 迁移后的列表覆盖在生效 config/视图中可见',
  [view.phases, view.touchKinds, view.standbyKinds],
  [['normal'], ['greet', 'touch'], ['chat', 'greet']]
);

console.log(
  '\n' + (fail === 0 ? '✅' : '❌') + ' ' + pass + ' PASS / ' + fail + ' FAIL'
);
process.exit(fail === 0 ? 0 : 1);
