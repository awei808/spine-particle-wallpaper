// 回归 116：设置面板「恢复默认」二次确认（2026-12-18，TODO §1.3 #10）
//
// 跑法（仓库根目录，不需要浏览器）：
//   npx ts-node --transpile-only _regress/116_回归_恢复默认二次确认.ts
//
// 钉住用户可见行为：
//   A. 第一次点击只进入待确认态，**不调用** onReset；
//   B. 第二次点击才真正 onReset，并恢复按钮常态；
//   C. 面板关闭 / 重新打开后待确认态自动撤销（不会一次误触后隔很久突然清空）；
//   D. dispose 时能安全清理待确认计时器。
//
// ⚠️ `100_dom_stub` 必须**第一个** import：它要在 settingsPanel 求值前装好 DOM。
import { byId, click } from './100_dom_stub';
import { Configs } from '../src/config.type';
import { createSettingsPanel } from '../src/settingsPanel';
import { readView } from '../src/settingsStore';

let pass = 0;
let fail = 0;
const eq = (name: string, got: unknown, want: unknown): void => {
  if (JSON.stringify(got) === JSON.stringify(want)) {
    pass++;
    console.log('  PASS  ' + name);
  } else {
    fail++;
    console.log(
      '  FAIL  ' + name + '\n          got = ' + JSON.stringify(got) + '\n          want= ' + JSON.stringify(want)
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

let resets = 0;
const makePanel = (open: boolean) =>
  createSettingsPanel({
    animations: [],
    view: readView({} as Configs),
    eventTable: [],
    eventState: { schema: 1, enabled: {} },
    eventDefaults: {},
    onSave: () => undefined,
    onReset: () => {
      resets++;
    },
    onSaveEventState: () => undefined,
    open,
  });

const panel = makePanel(true);
const btn = byId('wb-set-reset');
ok('前置：找到恢复默认按钮', !!btn);

console.log('\nA. 第一次点击只进入待确认态');
eq('初始文案为「恢复默认」', btn?.textContent, '恢复默认');
eq('初始 data-wb-confirm = 0', btn?.getAttribute('data-wb-confirm'), '0');
click(btn);
eq('第一次点击不调用 onReset', resets, 0);
eq('按钮变为「再点一次确认」', btn?.textContent, '再点一次确认');
eq('待确认态 data-wb-confirm = 1', btn?.getAttribute('data-wb-confirm'), '1');
ok(
  'title 提示再次点击的后果',
  (btn?.title ?? '').indexOf('清空') >= 0 && (btn?.title ?? '').indexOf('重载') >= 0,
  btn?.title
);

console.log('\nB. 第二次点击才真正恢复默认');
click(btn);
eq('第二次点击调用一次 onReset', resets, 1);
eq('按钮文案恢复为「恢复默认」', btn?.textContent, '恢复默认');
eq('确认态复位 data-wb-confirm = 0', btn?.getAttribute('data-wb-confirm'), '0');

console.log('\nC. 关闭面板会撤销待确认态');
click(btn);
eq('再次进入待确认态', btn?.getAttribute('data-wb-confirm'), '1');
click(byId('wb-settings-gear'));
eq('关闭面板后恢复常态', btn?.textContent, '恢复默认');
eq('关闭面板后 data-wb-confirm = 0', btn?.getAttribute('data-wb-confirm'), '0');
click(byId('wb-settings-gear'));
click(btn);
eq('重新打开后第一次点击仍不触发（无残留待确认）', resets, 1);
eq('重新打开后进入待确认态', btn?.getAttribute('data-wb-confirm'), '1');

console.log('\nD. dispose 清理');
panel.dispose();
ok('dispose 不抛错', true);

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
