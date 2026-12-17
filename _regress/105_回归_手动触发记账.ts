/**
 * 回归：**手动触发不消耗配额**（2026-10-23，P0-4）。
 *
 * ## 为什么单开一条
 *
 * 手动触发有两处入口：调试面板的 `onTriggerEvent` 与探针的
 * `__WB_DIALOGUE__.trigger`。改前两者都是直接
 * `touchController.trigger(findByEventKey(...), src)` —— **完全绕过漏斗**。
 *
 * 但记账在 `onAction` 回调里，而 `onAction` 是 `trigger` 触发的 ⇒ 手动点几下
 * 也会 `eventLog.commit` ⇒ `quota.ever` 被吃光 ⇒ **自动通道从此再也不播这条**，
 * 而用户以为自己只是在调试。
 *
 * ## 这条脚本钉什么
 *
 *   A. `commit(e, now, manual=true)` **不涨** total / session / dayCount
 *   B. 但**写 `lastAt`**（冷却照旧起算 —— "刚播过"是事实）
 *   C. 跨天时 `manual` 仍会刷新 `rec.day`，但 `dayCount` 归零后不会再被加上去
 *   D. `manual=false`（自动路径）行为**逐字不变** —— 三个计数各 +1
 *   E. 端到端：反复手动 commit 后，`allows()` 对 `quota.ever` **仍然放行**
 *   F. `beginTick` + manual commit 写下的互斥组 tick 号是**当前** tick
 *   G. **排队模式手动标记不串**（2026-12-17，P1-4 补）：`trigger(..., manual=true)`
 *      的标记随动作保存到**真正开播**时才在 `onAction` 上回传；开播前被丢弃的
 *      排队项不回调；下一条自动动作不会继承 manual（不会漏记配额）
 *
 * ## 用法
 *
 *   cd <仓库根目录>
 *   npx ts-node --transpile-only _regress/105_回归_手动触发记账.ts
 */
import './polyfill'; // ★ 必须第一个：G 段用 createTouchController，会碰 window / document

import { createEventLog } from '../src/eventScheduler';
import { createTouchController } from '../src/touch';
import { DialogueEntry } from '../src/config.type';

let pass = 0;
let fail = 0;
const check = (ok: boolean, label: string, detail = ''): void => {
  if (ok) {
    pass++;
  } else {
    fail++;
  }
  console.log(
    '  [%s] %s%s',
    ok ? ' OK ' : 'FAIL',
    label,
    detail ? '  ' + detail : ''
  );
};

/** 内存态日志（不落 localStorage，测试互不污染） */
const newLog = () => createEventLog(null);

const E = (id: string, pick?: DialogueEntry['pick']): DialogueEntry =>
  ({ id, animation: 'touch1', pick } as DialogueEntry);

const T0 = new Date(2026, 9, 23, 12, 0, 0).getTime();
const DAY2 = new Date(2026, 9, 24, 12, 0, 0).getTime();

console.log('\n── A. manual=true 不涨配额计数 ──');
{
  const log = newLog();
  const e = E('custom:m', { quota: { per: 'ever', max: 1 } });
  log.beginTick();
  log.commit(e, T0, true);
  const rec = log.peek('custom:m');
  check(rec?.total === 0, 'A1 total 不涨', 'total=' + rec?.total);
  check(rec?.session === 0, 'A2 session 不涨', 'session=' + rec?.session);
  check(rec?.dayCount === 0, 'A3 dayCount 不涨', 'dayCount=' + rec?.dayCount);
  check(
    rec?.lastAt === T0,
    'A4 lastAt 仍被写入（冷却起算）',
    'lastAt=' + rec?.lastAt
  );
}

console.log('\n── B. manual=false 行为逐字不变 ──');
{
  const log = newLog();
  const e = E('custom:a', { quota: { per: 'ever', max: 5 } });
  log.beginTick();
  log.commit(e, T0);
  const rec = log.peek('custom:a');
  check(
    rec?.total === 1 && rec?.session === 1 && rec?.dayCount === 1,
    'B1 total / session / dayCount 各 +1',
    `total=${rec?.total} session=${rec?.session} day=${rec?.dayCount}`
  );
}

console.log('\n── C. 跨天：manual 刷新 day 但不加 dayCount ──');
{
  const log = newLog();
  const e = E('custom:d', { quota: { per: 'day', max: 2 } });
  /** 第一天自动播 2 次（用满） */
  log.beginTick();
  log.commit(e, T0);
  log.beginTick();
  log.commit(e, T0 + 1000);
  check(!log.allows(e, T0 + 2000), 'C1 当天用满后被拦住', '');
  /** 第二天手动播一次：应放行，且 dayCount 不应变成 1 */
  log.beginTick();
  log.commit(e, DAY2, true);
  const rec = log.peek('custom:d');
  check(
    rec?.dayCount === 0,
    'C2 跨天 + manual ⇒ dayCount 归零且不累加',
    'dayCount=' + rec?.dayCount
  );
  check(
    log.allows(e, DAY2 + 1000),
    'C3 手动之后当天配额仍可用（没被吃掉）',
    ''
  );
}

console.log('\n── D. 端到端：手动反复点，quota.ever 不枯竭 ──');
{
  const log = newLog();
  /** `quota.ever: 1` —— 自动只允许播 1 次 */
  const e = E('custom:ever', { quota: { per: 'ever', max: 1 } });
  /** 模拟手动点 20 次 */
  for (let i = 0; i < 20; i++) {
    log.beginTick();
    log.commit(e, T0 + i * 1000, true);
  }
  check(
    log.allows(e, T0 + 30000),
    'D1 手动 20 次后，自动通道**仍能**抽到它（改前会被吃光）',
    ''
  );
  /** 再自动播一次就该用满了 */
  log.beginTick();
  log.commit(e, T0 + 31000);
  check(
    !log.allows(e, T0 + 32000),
    'D2 自动播过一次后才真正用满（配额仍然有效）',
    ''
  );
}

console.log('\n── E. 互斥组：manual commit 写当前 tick ──');
{
  const log = newLog();
  const g1 = E('custom:g1', { group: 'G' });
  const g2 = E('custom:g2', { group: 'G' });
  log.beginTick();
  log.commit(g1, T0, true);
  /** 同一 tick 内同组另一条应出局 */
  check(!log.allows(g2, T0), 'E1 同 tick 同组出局（manual 也占组）', '');
  log.beginTick();
  check(log.allows(g2, T0), 'E2 下一 tick 恢复', '');
}

console.log('\n── F. 手动不影响 total 的累加路径（回归防护）──');
{
  const log = newLog();
  const e = E('custom:mix');
  log.beginTick();
  log.commit(e, T0, true); // 手动
  log.beginTick();
  log.commit(e, T0 + 1000); // 自动
  log.beginTick();
  log.commit(e, T0 + 2000, true); // 再手动
  const rec = log.peek('custom:mix');
  check(
    rec?.total === 1,
    'F1 两次手动 + 一次自动 ⇒ total 只有 1',
    'total=' + rec?.total
  );
  check(
    rec?.lastAt === T0 + 2000,
    'F2 lastAt 取最后一次（含手动）',
    'lastAt=' + (rec?.lastAt === T0 + 2000 ? 'T0+2000' : rec?.lastAt)
  );
}

console.log('\n── G. 排队模式下手动标记不串（P1-4）──');
{
  /**
   * 最小 `AnimationState` 桩：模拟排队模式（queueTrack=0）下的两拍
   * 「先排在当前项后 → 之后才被 Spine 切为当前项」。
   * 不依赖骨架文件（105 仍保持"纯源码 + DOM 桩"）。
   */
  const makeStub = () => {
    const track: any[] = [
      { animation: { name: 'idle' }, next: null, listener: null } as any,
    ];
    const queued: any[] = [];
    const state: any = {
      tracks: track,
      getCurrent: (i: number) => track[i] ?? null,
      addAnimation: (_i: number, name: string) => {
        const entry: any = {
          animation: { name },
          next: null,
          listener: null,
          mixDuration: 0,
        };
        let last = track[0];
        while (last && last.next) {
          last = last.next;
        }
        if (last) {
          last.next = entry;
        } else {
          track[0] = entry;
        }
        queued.push(entry);
        return entry;
      },
      clearTrack: () => undefined,
      setEmptyAnimation: () => undefined,
    };
    const seen: Array<{
      source: string;
      animation: string;
      manual?: boolean;
    }> = [];
    const tc = createTouchController({ state } as any, {
      skeletonFile: 'regress105-stub',
      idleAnimationName: 'idle',
      queueTrack: 0,
      touchAnimations: ['touch1'],
      zones: [{ id: 'full', u0: 0, v0: 0, u1: 1, v1: 1 } as any],
      onAction: (p) => seen.push(p),
    });
    /** 模拟 Spine 把队头切为当前项（`setCurrent` → `queue.start`） */
    const startNext = () => {
      const entry = queued.shift();
      if (!entry) {
        return false;
      }
      track[0] = entry;
      if (entry.listener && entry.listener.start) {
        entry.listener.start(entry);
      }
      return true;
    };
    /** 模拟排队项在开播前被 disposeNext（`start` 不会来） */
    const disposeNext = () => {
      const entry = queued.shift();
      if (!entry) {
        return false;
      }
      if (entry.listener && entry.listener.dispose) {
        entry.listener.dispose(entry);
      }
      return true;
    };
    /** 模拟当前项播完（`complete` 回调会清 `activeEntry`） */
    const completeCurrent = () => {
      const entry = track[0];
      if (entry && entry.listener && entry.listener.complete) {
        entry.listener.complete(entry);
      }
    };
    /** 模拟 `complete` 之后序列 resume 把 track 0 切回常驻项 */
    const resetTrackToIdle = () => {
      track[0] = { animation: { name: 'idle' }, next: null, listener: null };
    };
    return {
      tc,
      seen,
      startNext,
      disposeNext,
      completeCurrent,
      resetTrackToIdle,
    };
  };

  console.log('  ── G1 手动排队项开播时才消费 manual，下一条自动不继承 ──');
  {
    const { tc, seen, startNext, completeCurrent, resetTrackToIdle } =
      makeStub();
    const manualEntry = E('custom:g-manual', {
      quota: { per: 'ever', max: 1 },
    });
    const autoEntry = E('custom:g-auto', { quota: { per: 'ever', max: 1 } });
    const aOk = tc.trigger(manualEntry, 'touch', true);
    check(aOk === true, 'G1-1 手动触发入队成功', String(aOk));
    check(
      seen.length === 0,
      'G1-2 入队时刻不回调（等真正开播）',
      'seen=' + seen.length
    );
    startNext();
    check(
      seen.length === 1 && seen[0].manual === true,
      'G1-3 开播时载荷 manual=true（标记随动作保存）',
      JSON.stringify(seen[0] || null)
    );
    /**
     * 消费口径与 `index.ts` 的 `onAction` 一致：
     * manual=true ⇒ 不涨配额；下一条自动动作必须按 manual=false 记账。
     */
    const log = newLog();
    log.beginTick();
    log.commit(manualEntry, T0, seen[0].manual === true);
    check(
      log.peek('custom:g-manual')?.total === 0,
      'G1-4 手动开播 commit 不涨配额',
      'total=' + log.peek('custom:g-manual')?.total
    );

    // 模拟上一条播完、轨道交还 idle，再触发一条自动动作
    completeCurrent();
    resetTrackToIdle();
    const bOk = tc.trigger(autoEntry, 'standby');
    check(bOk === true, 'G1-5 后续自动动作入队成功', String(bOk));
    startNext();
    check(
      seen.length === 2 && seen[1].manual !== true,
      'G1-6 自动动作不继承 manual（改前一次性标记会泄漏 ⇒ 不涨配额）',
      JSON.stringify(seen[1] || null)
    );
    log.beginTick();
    log.commit(autoEntry, T0 + 1000, seen[1].manual === true);
    check(
      log.peek('custom:g-auto')?.total === 1,
      'G1-7 自动动作按 manual=false 正常涨配额',
      'total=' + log.peek('custom:g-auto')?.total
    );
    tc.dispose();
  }

  console.log('  ── G2 手动排队项开播前被丢弃：不回调、标记不泄漏 ──');
  {
    const { tc, seen, startNext, disposeNext, resetTrackToIdle } = makeStub();
    const manualEntry = E('custom:g-dropped', {
      quota: { per: 'ever', max: 1 },
    });
    const autoEntry = E('custom:g-after', { quota: { per: 'ever', max: 1 } });
    tc.trigger(manualEntry, 'touch', true);
    check(seen.length === 0, 'G2-1 排队中未回调', 'seen=' + seen.length);
    disposeNext();
    check(
      seen.length === 0,
      'G2-2 开播前被丢弃 ⇒ 永不回调（手动标记随动作消失）',
      'seen=' + seen.length
    );
    resetTrackToIdle();
    const bOk = tc.trigger(autoEntry, 'standby');
    check(bOk === true, 'G2-3 下一条自动动作仍可入队', String(bOk));
    startNext();
    check(
      seen.length === 1 &&
        seen[0].animation === 'touch1' &&
        seen[0].manual !== true,
      'G2-4 下一条自动动作不继承已丢弃动作的 manual',
      JSON.stringify(seen[0] || null)
    );
    tc.dispose();
  }
}

console.log(
  '\n' + (fail === 0 ? '✅' : '❌') + ' ' + pass + ' PASS / ' + fail + ' FAIL'
);
process.exit(fail === 0 ? 0 : 1);
