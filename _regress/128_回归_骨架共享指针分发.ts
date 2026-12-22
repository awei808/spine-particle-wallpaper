// 回归 128：**骨架指针共享分发器**（TODO #7，2026-12-22）
//
// 跑法（仓库根目录，不需要浏览器）：
//   npx ts-node --transpile-only _regress/128_回归_骨架共享指针分发.ts
//
// 钉住：
//   A. 多个骨架订阅时 document 上只有 **1 份** mousedown/mouseup（+ window blur），
//      不再每个实例各挂一套；
//   B. 按下 / 松开 / 窗口失焦都会分发到所有订阅者，且只调用一次 preventDefault；
//   C. 按下期间挂的 mousemove 在 buttons=0（壁纸外松开导致 mouseup 丢失）时
//      收尾，松开后摘掉 mousemove；
//   D. 退订最后一个订阅者会把全部分发器监听摘干净；退订幂等。
import * as fs from 'fs';
import * as path from 'path';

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

type Fn = (...args: any[]) => void;
const docListeners: Record<string, Fn[]> = {};
const winListeners: Record<string, Fn[]> = {};
const add = (store: Record<string, Fn[]>, type: string, fn: Fn): void => {
  (store[type] = store[type] || []).push(fn);
};
const remove = (store: Record<string, Fn[]>, type: string, fn: Fn): void => {
  const list = store[type] || [];
  const i = list.indexOf(fn);
  if (i >= 0) {
    list.splice(i, 1);
  }
};
(global as any).document = {
  hidden: false,
  addEventListener: (type: string, fn: Fn) => add(docListeners, type, fn),
  removeEventListener: (type: string, fn: Fn) => remove(docListeners, type, fn),
};
(global as any).window = {
  addEventListener: (type: string, fn: Fn) => add(winListeners, type, fn),
  removeEventListener: (type: string, fn: Fn) => remove(winListeners, type, fn),
};

const count = (store: Record<string, Fn[]>, type: string): number =>
  (store[type] || []).length;

const fire = (store: Record<string, Fn[]>, type: string, ev: any = {}): any => {
  const list = (store[type] || []).slice();
  let prevented = 0;
  const event = {
    preventDefault: () => {
      prevented++;
    },
    ...ev,
  };
  list.forEach((fn) => fn(event));
  return { prevented, list };
};

/**
 * 只读源码的静态断言：确认 `SpineAnimator` 构造期走共享订阅、dispose 退订，
 * 且不再保留旧的逐实例 `document.addEventListener('mousedown', this.onMouseDown…)`。
 */
const spineSrc = fs.readFileSync(
  path.join(ROOT, 'src', 'animator', 'SpineAnimator.ts'),
  'utf8'
);
console.log('\nA. 源码接线（静态）');
ok(
  'A1 SpineAnimator 构造期调用 subscribeSkeletonPointer 并保存退订函数',
  /this\.pointerUnsubscribe\s*=\s*subscribeSkeletonPointer\(/.test(spineSrc)
);
ok(
  'A2 dispose 调用 pointerUnsubscribe()',
  /public dispose = \(\): void =>[\s\S]*?this\.pointerUnsubscribe\(\)/.test(
    spineSrc
  )
);
ok(
  'A3 不再有逐实例 document.addEventListener(mousedown/mouseup)',
  !/document\.addEventListener\('mousedown',\s*this\.onMouseDown/.test(
    spineSrc
  ) &&
    !/document\.addEventListener\('mouseup',\s*this\.onMouseUp/.test(spineSrc)
);

/* eslint-disable @typescript-eslint/no-var-requires */
/** `@src/*` 是 webpack alias，ts-node 裸跑不认识 ⇒ 补一条解析规则 */
const NodeModule: any = require('module');
const origResolve: any = NodeModule._resolveFilename;
NodeModule._resolveFilename = function (
  request: any,
  parent: any,
  isMain: any,
  options: any
) {
  if (typeof request === 'string' && request.startsWith('@src/')) {
    request = path.join(ROOT, 'src', request.slice('@src/'.length));
  }
  return origResolve.call(this, request, parent, isMain, options);
};
const { subscribeSkeletonPointer } = require(path.join(
  ROOT,
  'src',
  'animator',
  'SpineAnimator'
));

console.log('\nB. 多订阅者共享一份 document 监听');

const events: string[] = [];
const a = {
  press: () => events.push('A:press'),
  release: () => events.push('A:release'),
};
const b = {
  press: () => events.push('B:press'),
  release: () => events.push('B:release'),
};

const unsubA = subscribeSkeletonPointer(a);
ok(
  'B1 第一个订阅者挂 1 份 mousedown/mouseup + 1 份 blur',
  count(docListeners, 'mousedown') === 1 &&
    count(docListeners, 'mouseup') === 1 &&
    count(winListeners, 'blur') === 1 &&
    count(docListeners, 'mousemove') === 0,
  `doc mousedown=${count(docListeners, 'mousedown')} mouseup=${count(
    docListeners,
    'mouseup'
  )} mousemove=${count(docListeners, 'mousemove')} blur=${count(
    winListeners,
    'blur'
  )}`
);
const unsubB = subscribeSkeletonPointer(b);
ok(
  'B2 第二个订阅者不新增 document 监听',
  count(docListeners, 'mousedown') === 1 &&
    count(docListeners, 'mouseup') === 1 &&
    count(winListeners, 'blur') === 1,
  `doc mousedown=${count(docListeners, 'mousedown')} mouseup=${count(
    docListeners,
    'mouseup'
  )}`
);

console.log('\nC. 按下 / 松开 / 丢 mouseup 收尾');

const down = fire(docListeners, 'mousedown');
eq(
  'C1 mousedown 分发给两个订阅者，全局只 preventDefault 一次',
  [down.prevented, events.slice()],
  [1, ['A:press', 'B:press']]
);
ok(
  'C2 按下期间挂上 mousemove 检测 buttons',
  count(docListeners, 'mousemove') === 1,
  `mousemove=${count(docListeners, 'mousemove')}`
);
events.length = 0;
fire(docListeners, 'mousemove', { buttons: 1 });
eq('C3 按住时 mousemove（buttons=1）不误触发松开', events, []);
fire(docListeners, 'mousemove', { buttons: 0 });
eq('C4 buttons=0 ⇒ 判定 mouseup 丢失并分发 release', events, [
  'A:release',
  'B:release',
]);
ok(
  'C5 收尾后摘掉 mousemove',
  count(docListeners, 'mousemove') === 0,
  `mousemove=${count(docListeners, 'mousemove')}`
);
events.length = 0;
const upAfter = fire(docListeners, 'mouseup');
eq(
  'C6 已收尾后再 mouseup 不重复 release（仍 preventDefault）',
  [upAfter.prevented, events],
  [1, []]
);

events.length = 0;
fire(docListeners, 'mousedown');
events.length = 0;
const up = fire(docListeners, 'mouseup');
eq(
  'C7 正常 mouseup 分发 release 并摘 mousemove',
  [up.prevented, events.slice(), count(docListeners, 'mousemove')],
  [1, ['A:release', 'B:release'], 0]
);

events.length = 0;
fire(docListeners, 'mousedown');
events.length = 0;
fire(winListeners, 'blur');
eq(
  'C8 window blur 收尾按下态并摘 mousemove',
  [events.slice(), count(docListeners, 'mousemove')],
  [['A:release', 'B:release'], 0]
);

console.log('\nD. 退订与清理');

events.length = 0;
unsubA();
ok(
  'D1 退订一个后仍保留共享监听（另一个订阅者还在）',
  count(docListeners, 'mousedown') === 1 &&
    count(docListeners, 'mouseup') === 1 &&
    count(winListeners, 'blur') === 1
);
fire(docListeners, 'mousedown');
eq('D2 按下只分发给剩余订阅者', events, ['B:press']);
events.length = 0;
fire(docListeners, 'mouseup');
eq('D3 松开也只分发给剩余订阅者', events, ['B:release']);

unsubB();
ok(
  'D4 退订最后一个后摘干净所有 document/window 监听',
  count(docListeners, 'mousedown') === 0 &&
    count(docListeners, 'mouseup') === 0 &&
    count(docListeners, 'mousemove') === 0 &&
    count(winListeners, 'blur') === 0,
  `doc=${count(docListeners, 'mousedown')}/${count(
    docListeners,
    'mouseup'
  )}/${count(docListeners, 'mousemove')} win=${count(winListeners, 'blur')}`
);
unsubB();
unsubA();
ok(
  'D5 重复退订幂等（不抛错、不变成负计数）',
  count(docListeners, 'mousedown') === 0 && count(winListeners, 'blur') === 0
);

console.log(
  '\n' + (fail === 0 ? '✅' : '❌') + ' ' + pass + ' PASS / ' + fail + ' FAIL'
);
process.exit(fail === 0 ? 0 : 1);
