// 回归 117：**回到壁纸时重置播放状态**（TODO §1.4 N2，2026-12-18）
//
// ## 这条脚本钉什么
//
//   A. 源码接线（静态）：
//      - 配置/设置/面板新增 `resetOnResume`（默认 false，覆盖层 + 视图 + sameView）；
//      - `index.ts` 三个恢复入口（visibility / focus / WE 暂停恢复）统一走
//        `resetPlaybackOnResume`；`boot` 问候计时器保留；订阅/监听条件包含
//        `resetOnResume`（即使 resumeKinds:[] 也能重置）；
//      - `audioMaster` 用注册制 `reset()` 驱动 sink（不在 bgm/voice 各自加监听）；
//      - `wePauseSignal.ts` 仍是唯一 `setPaused` 赋值点。
//   B. settingsStore：默认关闭、覆盖生效、不改原 config、sameView 能判出变化。
//   C. settingsPanel：「事件触发」页的自绘开关存在、默认关、点击后保存 patch 带
//      `resetOnResume: true`，refresh 同步。
//   D. 音频（DOM 桩）：
//      - 关闭时逐字保持现行为（BGM/语音暂停→恢复保留 currentTime）；
//      - 开启时 `audioMaster.reset()` 统一复位：BGM 从 0 重新播、语音停止且不复活、
//        待播队列清空、暂停中只归零不起播、从未 start 的 BGM 不凭空出声；
//      - 没有 reset 实现的 sink 跳过，登记表与暂停态不被 reset 改动。
//   E. 动画（状态桩）：
//      - `touchController.reset()` 取消当前动作 + 待播槽 + 待播定时器、摘 listener、
//        清轨道并复位 setup pose；旧队列不会在 reset 后补播，新动作可正常开播；
//      - `idleSequence.reset()` 清推进/交还定时器、回到 startIndex、静默（不回调
//        onItem）；排队模式下 touch reset + seq reset 把 track 0 交还常驻序列。
//   F. `voiceBubble.reset()` 立即隐藏并清掉自动收起计时器（DOM 替身）。
//
// ## 用法（仓库根目录，不需要浏览器 / 外部素材）
//
//   npx ts-node --transpile-only _regress/117_回归_回到壁纸重置播放.ts
//
// ⚠️ `100_dom_stub` 必须第一个 import（要给 settingsStore / settingsPanel 装 DOM）。
import { installDom, byId, click, StubEl } from './100_dom_stub';

import * as fs from 'fs';
import * as path from 'path';

import { createAudioMaster } from '../src/audioMaster';
import { createBgmPlayer } from '../src/bgmPlayer';
import { createVoicePlayer } from '../src/voicePlayer';
import { createTouchController } from '../src/touch';
import { createIdleSequence } from '../src/idleSequence';
import { createVoiceBubble } from '../src/voiceBubble';
import { Configs, DialogueEntry } from '../src/config.type';
import {
  applyOverrides,
  clearOverrides,
  readOverrides,
  readView,
  sameView,
  writeOverrides,
} from '../src/settingsStore';
import { createSettingsPanel } from '../src/settingsPanel';

declare const global: any;
const g = global as any;

let pass = 0;
let fail = 0;
const ok = (name: string, cond: boolean, detail = ''): void => {
  if (cond) {
    pass++;
    console.log('  PASS  ' + name + (detail ? '   ' + detail : ''));
  } else {
    fail++;
    console.log('  FAIL  ' + name + (detail ? '   ← ' + detail : ''));
  }
};

const ROOT = path.resolve(__dirname, '..');
const SRC = (f: string): string =>
  fs.readFileSync(path.join(ROOT, 'src', f), 'utf8');
/** 去掉 JS/TS 注释（静态断言只看真实代码，不被注释里的示例误导） */
const stripComments = (s: string): string =>
  s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');

/* ══════════════════════════════════════════════════════════════════════════
 * A. 源码接线静态断言
 * ══════════════════════════════════════════════════════════════════════════ */
console.log(
  '\nA. 源码接线（配置 / 设置 / 恢复入口 / 音频总闸 / 唯一 setPaused）'
);
{
  const idx = SRC('index.ts');
  const store = SRC('settingsStore.ts');
  const panel = SRC('settingsPanel.ts');
  const types = SRC('config.type.ts');
  const master = SRC('audioMaster.ts');
  const bgm = SRC('bgmPlayer.ts');
  const voice = SRC('voicePlayer.ts');
  const wps = SRC('wePauseSignal.ts');
  const masterCode = stripComments(master);
  const bgmCode = stripComments(bgm);
  const voiceCode = stripComments(voice);
  const idxCode = stripComments(idx);
  const wpsCode = stripComments(wps);

  ok(
    'A1 config.type.ts 声明 subtitle.resetOnResume?: boolean',
    /resetOnResume\?: boolean/.test(types) &&
      /回到壁纸时重置播放状态/.test(types)
  );
  ok(
    'A2 settingsStore 覆盖层 / 视图 / applyOverrides / readView / sameView 均含 resetOnResume',
    /resetOnResume\?: boolean/.test(store) &&
      /resetOnResume: boolean/.test(store) &&
      /o\.resetOnResume !== undefined/.test(store) &&
      /out\.subtitle\.resetOnResume = o\.resetOnResume/.test(store) &&
      /resetOnResume: cfg\.subtitle\?\.resetOnResume === true/.test(store) &&
      /a\.resetOnResume !== b\.resetOnResume/.test(store)
  );
  ok(
    'A3 settingsPanel「事件触发」页含 wb-set-reset-on-resume 开关且保存携带 resetOnResume',
    /wb-set-reset-on-resume/.test(panel) &&
      /cbResetOnResume\.checked = draft\.resetOnResume/.test(panel) &&
      /resetOnResume: draft\.resetOnResume/.test(panel) &&
      /draft\.resetOnResume = cbResetOnResume\.checked/.test(panel)
  );
  const norm = idx.replace(/\s+/g, ' ');
  const bootAt = norm.indexOf('bootGreetTimer = window.setTimeout(');
  const resetAt = norm.indexOf('const resetPlaybackOnResume');
  const resetBodyEnd = norm.indexOf('const onPauseChange', resetAt);
  const resetBody =
    resetAt >= 0 && resetBodyEnd > resetAt
      ? norm.slice(resetAt, resetBodyEnd)
      : '';
  ok(
    'A4 index.ts 定义 resetOnResume = subtitleCfg?.resetOnResume === true',
    /const resetOnResume = subtitleCfg\?\.resetOnResume === true/.test(norm)
  );
  ok(
    'A5 resetPlaybackOnResume 统一复位 touch/idleSequence/audioMaster/voiceBubble/计时',
    /touchController\?\.reset\(\)/.test(resetBody) &&
      /idleSequence\?\.reset\(\)/.test(resetBody) &&
      /audioMaster\.reset\(\)/.test(resetBody) &&
      /voiceBubble\?\.reset\(\)/.test(resetBody) &&
      /markActivity\(\)/.test(resetBody) &&
      /if \(!resetOnResume\)/.test(resetBody)
  );
  ok(
    'A6 首次进入的 boot 问候计时器仍在 reset 路径之外保留',
    bootAt >= 0 &&
      /tryResumeEvent\('boot'\)/.test(norm) &&
      resetBody.indexOf('bootGreetTimer') < 0
  );
  ok(
    'A7 visibility / focus 两个恢复入口统一走 onResumeEntry → reset',
    /const onResumeEntry = \(reason: 'visible' \| 'focus'\) =>/.test(norm) &&
      /if \(resetOnResume\) \{ resetPlaybackOnResume\(reason\); \}/.test(
        norm
      ) &&
      /onResumeEntry\('visible'\)/.test(norm) &&
      /onResumeEntry\('focus'\)/.test(norm)
  );
  ok(
    "A8 WE 恢复入口 onPauseChange 在 15s 门槛之前调用 resetPlaybackOnResume('resume')",
    /if \(resetOnResume\) \{ resetPlaybackOnResume\('resume'\); \}/.test(
      norm
    ) &&
      norm.indexOf("resetPlaybackOnResume('resume')") <
        norm.indexOf('away >= 0 && away < RESUME_GREET_MIN_SEC')
  );
  ok(
    'A9 离开时清合并标记（hidden / WE pause），返回成对信号只 reset 一次',
    /const RESUME_RESET_COALESCE_MS = 1000/.test(norm) &&
      /delta >= 0 && delta < RESUME_RESET_COALESCE_MS/.test(norm) &&
      (norm.match(/lastResumeResetAt = -Infinity/g) || []).length >= 2
  );
  ok(
    'A10 visibility / focus 与 WE 暂停订阅条件都包含 resetOnResume',
    /if \(resumeGreetEnabled \|\| resetOnResume\) \{/.test(norm) &&
      /if \(resumeGreetEnabled \|\| standbyKinds\.length \|\| resetOnResume\) \{/.test(
        norm
      )
  );
  ok(
    'A11 audioMaster 注册制 reset 遍历 sink.reset（无新监听/仍只订阅一次暂停信号）',
    /reset\?: \(\) => void/.test(masterCode) &&
      /reset: \(\) => void/.test(masterCode) &&
      /typeof sink\.reset !== 'function'/.test(masterCode) &&
      /sink\.reset\(\)/.test(masterCode) &&
      !/addEventListener\('focus'/.test(masterCode) &&
      (masterCode.match(/subscribePause\(/g) || []).length === 1
  );
  ok(
    'A12 bgmPlayer / voicePlayer 提供 reset 且不自行订阅宿主暂停信号',
    /reset: \(\) => void/.test(bgmCode) &&
      /const reset = \(\) =>/.test(bgmCode) &&
      /reset: \(\) => void/.test(voiceCode) &&
      /const reset = \(\) =>/.test(voiceCode) &&
      !/subscribePause\s*\(/.test(bgmCode) &&
      !/subscribePause\s*\(/.test(voiceCode) &&
      !/\.setPaused\s*=/.test(bgmCode) &&
      !/\.setPaused\s*=/.test(voiceCode)
  );
  ok(
    'A13 wePauseSignal.ts 仍是 src 里唯一 setPaused 赋值点',
    /wpl\.setPaused = \(isPaused: boolean\) =>/.test(wpsCode) &&
      !/\.setPaused\s*=/.test(idxCode) &&
      !/\.setPaused\s*=/.test(masterCode) &&
      !/\.setPaused\s*=/.test(bgmCode) &&
      !/\.setPaused\s*=/.test(voiceCode)
  );
  ok(
    'A14 三处重置方法都在各自模块导出实现（touch / idleSequence / voiceBubble）',
    /reset: \(\) => undefined/.test(SRC('touch.ts')) &&
      /const reset = \(\) => \{/.test(SRC('touch.ts')) &&
      /reset: \(\) => \{/.test(SRC('idleSequence.ts')) &&
      /reset: \(\) => void/.test(SRC('voiceBubble.ts')) &&
      /const reset = \(\) => \{/.test(SRC('voiceBubble.ts'))
  );
}

/* ══════════════════════════════════════════════════════════════════════════
 * B. settingsStore：默认关闭 / 覆盖层生效 / sameView
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nB. settingsStore：默认关闭 + 覆盖层 + sameView');
{
  installDom();
  clearOverrides();
  const base = {
    subtitle: { enabled: true, resumeKinds: ['greet'] },
  } as unknown as Configs;
  ok(
    'B1 缺省 readView().resetOnResume = false（默认关闭）',
    readView(base).resetOnResume === false
  );
  ok(
    'B2 config 显式 true ⇒ readView true；非布尔值回落 false',
    readView({ subtitle: { resetOnResume: true } } as Configs).resetOnResume ===
      true &&
      readView({ subtitle: { resetOnResume: 'yes' } } as any).resetOnResume ===
        false
  );
  const merged = applyOverrides(base, { resetOnResume: true });
  const mergedSub: any = merged.subtitle;
  const baseSub: any = base.subtitle;
  ok(
    'B3 applyOverrides 写入 subtitle.resetOnResume 且不改原 config/其余字段',
    mergedSub.resetOnResume === true &&
      baseSub.resetOnResume === undefined &&
      merged !== base &&
      merged.subtitle !== base.subtitle &&
      mergedSub.enabled === true &&
      (mergedSub.resumeKinds ?? []).join(',') === 'greet'
  );
  ok(
    'B4 readView(applyOverrides(...)) = true；sameView 能判出变化',
    readView(merged).resetOnResume === true &&
      sameView(readView(base), readView(merged)) === false &&
      sameView(
        readView(merged),
        readView(applyOverrides(base, { resetOnResume: true }))
      ) === true
  );
  writeOverrides({ resetOnResume: true });
  ok(
    'B5 覆盖层 localStorage 持久化 resetOnResume',
    readOverrides().resetOnResume === true
  );
  writeOverrides({ resetOnResume: false });
  ok(
    'B6 覆盖层可写回 false（最终回落默认关闭）',
    readOverrides().resetOnResume === false &&
      readView(applyOverrides(base, readOverrides())).resetOnResume === false
  );
  clearOverrides();
  ok(
    'B7 clearOverrides 后回到 config 默认 false',
    readOverrides().resetOnResume === undefined &&
      readView(applyOverrides(base, readOverrides())).resetOnResume === false
  );
}

/* ══════════════════════════════════════════════════════════════════════════
 * C. settingsPanel：自绘开关 + 保存 patch
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nC. settingsPanel：开关位置 / 默认态 / 保存');
{
  (StubEl.prototype as any).dispatchEvent = function (ev: any): void {
    (this.listeners[ev?.type ?? ''] ?? []).slice().forEach((fn: any) => fn(ev));
  };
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

  let saved: any = null;
  const panel = createSettingsPanel({
    animations: [],
    open: true,
    view: readView({ subtitle: { enabled: true } } as Configs),
    eventTable: [],
    eventState: { schema: 1, enabled: {} },
    eventDefaults: {},
    onSave: (patch) => {
      saved = patch;
    },
    onReset: () => undefined,
    onSaveEventState: () => undefined,
  });
  const toggle = byId('wb-set-reset-on-resume') as any;
  ok(
    'C1 面板建出 #wb-set-reset-on-resume 自绘开关',
    !!toggle && toggle.getAttribute('role') === 'checkbox'
  );
  let inSequence = false;
  let cur: StubEl | null = toggle ?? null;
  while (cur) {
    if (cur.id === 'wb-tab-sequence') {
      inSequence = true;
      break;
    }
    cur = cur.parentElement;
  }
  ok('C2 开关位于「事件触发」页（wb-tab-sequence）', inSequence);
  ok(
    'C3 默认未勾选（aria-checked=false）',
    toggle &&
      toggle.getAttribute('aria-checked') === 'false' &&
      toggle.checked === false
  );

  click(toggle);
  ok(
    'C4 点击后勾选（aria-checked=true）',
    toggle &&
      toggle.getAttribute('aria-checked') === 'true' &&
      toggle.checked === true
  );
  click(byId('wb-set-save'));
  ok(
    'C5 保存 patch 携带 resetOnResume: true',
    !!saved && saved.resetOnResume === true
  );

  panel.refresh(readView({ subtitle: { resetOnResume: true } } as Configs));
  ok('C6 refresh 后开关显示 true', toggle && toggle.checked === true);
  panel.refresh(readView({ subtitle: { resetOnResume: false } } as Configs));
  ok('C7 refresh 后开关显示 false', toggle && toggle.checked === false);
  panel.dispose();
}

/* ══════════════════════════════════════════════════════════════════════════
 * D. 音频：默认保持现行为；reset() 统一复位 BGM / 语音
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nD. 音频：关闭态保持续播，reset() 统一复位');
{
  /** 音频 DOM 桩（与 _regress/66/113 同口径，额外记录 play/pause 次数） */
  const makeAudioEl = (): any => {
    const el: any = {
      _src: '',
      _handlers: {} as { [type: string]: Array<() => void> },
      volume: 1,
      paused: true,
      ended: false,
      currentTime: 0,
      duration: 0,
      loop: false,
      preload: '',
      playCalls: 0,
      pauseCalls: 0,
      set src(v: string) {
        this._src = v;
        this.currentTime = 0;
        this.paused = true;
        this.ended = false;
      },
      get src() {
        return this._src;
      },
      addEventListener(type: string, fn: () => void) {
        (this._handlers[type] = this._handlers[type] || []).push(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        const list = this._handlers[type] || [];
        const i = list.indexOf(fn);
        if (i >= 0) {
          list.splice(i, 1);
        }
      },
      emit(type: string) {
        (this._handlers[type] || []).slice().forEach((fn: () => void) => fn());
      },
      removeAttribute() {
        this._src = '';
      },
      play() {
        this.playCalls++;
        if (!this._src) {
          const e: any = new Error('no src');
          e.name = 'NotAllowedError';
          return Promise.reject(e);
        }
        if (this.ended) {
          this.ended = false;
          this.currentTime = 0;
        }
        this.paused = false;
        return Promise.resolve();
      },
      pause() {
        this.pauseCalls++;
        this.paused = true;
      },
    };
    return el;
  };

  const els: any[] = [];
  const docHandlers: { [type: string]: Array<(...a: any[]) => void> } = {};
  const audioDoc = {
    hidden: false,
    createElement(tag: string) {
      if (String(tag).toLowerCase() === 'audio') {
        const el = makeAudioEl();
        els.push(el);
        return el;
      }
      return {};
    },
    addEventListener(type: string, fn: (...a: any[]) => void) {
      (docHandlers[type] = docHandlers[type] || []).push(fn);
    },
    removeEventListener(type: string, fn: (...a: any[]) => void) {
      const list = docHandlers[type] || [];
      const i = list.indexOf(fn);
      if (i >= 0) {
        list.splice(i, 1);
      }
    },
    getElementById() {
      return null;
    },
  };
  g.document = audioDoc;
  g.window = {};

  // D1: audioMaster.reset 只驱动实现了 reset 的 sink，登记表/暂停态不变
  const m1 = createAudioMaster({ log: false });
  let resetA = 0;
  let pauseA = 0;
  let resumeA = 0;
  m1.register('a', {
    pause: () => {
      pauseA++;
    },
    resume: () => {
      resumeA++;
    },
    reset: () => {
      resetA++;
    },
  });
  m1.register('b', {
    pause: () => undefined,
    resume: () => undefined,
  });
  m1.reset();
  ok(
    'D1 注册制 reset：有 reset 的 sink 被调一次，无 reset 的跳过，size 不变',
    resetA === 1 && pauseA === 0 && resumeA === 0 && m1.size() === 2,
    'resetA=' + resetA
  );
  m1.apply(true);
  m1.reset();
  ok(
    'D1 reset 不改变总闸暂停态（仍 paused，且不误调 resume）',
    m1.isPaused() === true && resetA === 2 && resumeA === 0
  );
  m1.dispose();

  // D2: 关闭态 = 保持现行为：暂停/恢复保留 BGM currentTime
  const m2 = createAudioMaster({ log: false });
  const bgmOff = createBgmPlayer({ enabled: true, file: 'off.ogg' })!;
  m2.register('bgm', bgmOff);
  bgmOff.start();
  const bgmOffEl = els[els.length - 1];
  bgmOffEl.currentTime = 12.5;
  bgmOffEl.paused = false;
  m2.apply(true);
  const tPaused = bgmOff.currentTime();
  m2.apply(false);
  ok(
    'D2 关闭态：BGM 暂停保留 12.5s，恢复仍从 12.5s 续播（逐字保持现行为）',
    tPaused === 12.5 &&
      bgmOff.currentTime() === 12.5 &&
      bgmOff.isPlaying() === true,
    't=' + bgmOff.currentTime()
  );
  m2.dispose();

  // D3: BGM reset = 从 0 重新播放；暂停中只归零不起播；从未 start 不凭空出声
  const m3 = createAudioMaster({ log: false });
  const bgmOn = createBgmPlayer({ enabled: true, file: 'on.ogg' })!;
  m3.register('bgm', bgmOn);
  bgmOn.start();
  const bgmOnEl = els[els.length - 1];
  bgmOnEl.currentTime = 12.5;
  bgmOnEl.paused = false;
  m3.reset();
  ok(
    'D3 BGM 正在播时 reset：currentTime=0 且继续在播',
    bgmOn.currentTime() === 0 && bgmOn.isPlaying() === true,
    't=' + bgmOn.currentTime()
  );
  // 停着（非总闸暂停）时 reset：应重新 play 且从头起播
  bgmOnEl.currentTime = 9;
  bgmOnEl.paused = true;
  const playsBeforePausedReset = bgmOnEl.playCalls;
  m3.reset();
  ok(
    'D3 BGM 停住时 reset：重新 play 且从 0 起播',
    bgmOn.currentTime() === 0 &&
      bgmOn.isPlaying() === true &&
      bgmOnEl.playCalls > playsBeforePausedReset,
    't=' + bgmOn.currentTime() + ' plays=' + bgmOnEl.playCalls
  );
  m3.apply(true); // 暂停
  m3.reset(); // 暂停中 reset
  ok(
    'D3 暂停中 reset：归零但不起播（isPlaying=false）',
    bgmOn.currentTime() === 0 && bgmOn.isPlaying() === false
  );
  m3.apply(false);
  ok(
    'D3 恢复后从头起播（currentTime=0）',
    bgmOn.currentTime() === 0 && bgmOn.isPlaying() === true
  );
  m3.dispose();

  const nBeforeIdle = els.length;
  const bgmIdle = createBgmPlayer({ enabled: true, file: 'idle.ogg' })!;
  bgmIdle.reset();
  ok(
    'D3 从未 start 的 BGM：reset 不创建元素/不凭空起播',
    bgmIdle.isPlaying() === false && els.length === nBeforeIdle
  );

  // D4: 关闭态语音保持续播；reset 后停止且暂停/恢复不复活
  const m4 = createAudioMaster({ log: false });
  const voiceOff = createVoicePlayer({ path: './v/' })!;
  m4.register('voice', voiceOff);
  voiceOff.play('a.ogg');
  const voiceOffEl = els[els.length - 1];
  voiceOffEl.currentTime = 1.5;
  voiceOffEl.paused = false;
  m4.apply(true);
  const vPaused = voiceOff.currentTime();
  m4.apply(false);
  ok(
    'D4 关闭态：语音暂停保留 1.5s，恢复从 1.5s 续播',
    vPaused === 1.5 &&
      voiceOff.currentTime() === 1.5 &&
      voiceOff.isPlaying() === true
  );
  m4.reset();
  ok(
    'D4 语音 reset：停止并归零',
    voiceOff.isPlaying() === false && voiceOff.currentTime() === 0
  );
  m4.apply(true);
  m4.apply(false);
  ok(
    'D4 reset 后再暂停/恢复不复活旧语音',
    voiceOff.isPlaying() === false && voiceOff.currentTime() === 0
  );
  m4.dispose();

  // D5: 暂停期间延后的语音（deferredFile）reset 后不会在恢复时补播
  const m5 = createAudioMaster({ log: false });
  const voiceDef = createVoicePlayer({ path: './v/' })!;
  m5.register('voice', voiceDef);
  m5.apply(true); // suspended
  voiceDef.play('queued.ogg'); // 记为 deferredFile
  const defEl = els[els.length - 1];
  voiceDef.reset();
  m5.apply(false);
  ok(
    'D5 暂停期间延后的旧队列被 reset 清掉，恢复不补播',
    voiceDef.isPlaying() === false && defEl.paused === true
  );
  m5.dispose();

  // D6: 总闸一次 reset 同时驱动 BGM + 语音
  const m6 = createAudioMaster({ log: false });
  const bgmBoth = createBgmPlayer({ enabled: true, file: 'both.ogg' })!;
  const voiceBoth = createVoicePlayer({ path: './v/' })!;
  m6.register('bgm', bgmBoth);
  m6.register('voice', voiceBoth);
  bgmBoth.start();
  const bothBgmEl = els[els.length - 1];
  bothBgmEl.currentTime = 7;
  bothBgmEl.paused = false;
  voiceBoth.play('both.ogg');
  const bothVoiceEl = els[els.length - 1];
  bothVoiceEl.currentTime = 3;
  bothVoiceEl.paused = false;
  m6.reset();
  ok(
    'D6 总闸 reset 同时复位两路：BGM 0 秒起播、语音停且归零',
    bgmBoth.currentTime() === 0 &&
      bgmBoth.isPlaying() === true &&
      voiceBoth.isPlaying() === false &&
      voiceBoth.currentTime() === 0
  );
  m6.dispose();
}

/* ══════════════════════════════════════════════════════════════════════════
 * E. 动画：touch / idleSequence reset
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nE. 动画：touchController.reset + idleSequence.reset');
{
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  g.window = {
    innerWidth: 1700,
    innerHeight: 750,
    setTimeout: (fn: () => void) => {
      const id = nextTimer++;
      timers.set(id, fn);
      return id;
    },
    clearTimeout: (id: number) => {
      timers.delete(id);
    },
  };
  g.document = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  const pumpTimers = () => {
    const batch = Array.from(timers.entries());
    timers.clear();
    batch.forEach(([, fn]) => fn());
  };
  const makeEntry = (name: string): any => ({
    animation: { name },
    loop: false,
    trackTime: 0,
    mixDuration: 0,
    listener: null,
    next: null,
  });

  // E1: 叠加模式（track 2）reset：清当前+待播槽+待播定时器+listener+setup pose
  {
    const tracks: any[] = [makeEntry('idle'), null, null];
    const added: any[] = [];
    const cleared: number[] = [];
    const state: any = {
      tracks,
      getCurrent(track: number) {
        return tracks[track] ?? null;
      },
      addAnimation(track: number, name: string) {
        const e = makeEntry(name);
        added.push(e);
        tracks[track] = e;
        return e;
      },
      clearTrack(track: number) {
        cleared.push(track);
        tracks[track] = null;
      },
      setEmptyAnimation(track: number) {
        cleared.push(track);
        tracks[track] = null;
      },
    };
    let setupCalls = 0;
    const events: string[] = [];
    const tc = createTouchController(
      {
        state,
        skeleton: {
          setToSetupPose() {
            setupCalls++;
          },
        },
      } as any,
      {
        skeletonFile: 'regress117',
        idleAnimationName: 'idle',
        touchAnimations: ['a', 'b', 'c'],
        zones: [{ id: 'hit1', u0: 0, v0: 0, u1: 1, v1: 1 } as any],
        touchFeedbackMode: 'queue',
        random: () => 0,
        pick: () => null,
        onAction: (p) => events.push(p.animation),
      }
    );
    // ① 直接 reset 正在播的动作：摘 listener、清 track 2、复位 setup pose
    const rA = tc.trigger({ animation: 'a' } as DialogueEntry, 'touch');
    ok(
      'E1 初始：a 在播且挂上 listener',
      rA === true &&
        tc.playingAnimation() === 'a' &&
        added.length === 1 &&
        !!added[0].listener &&
        events.join(',') === 'a',
      'playing=' + tc.playingAnimation()
    );
    tc.reset();
    ok(
      'E1 reset 正在播的动作：清 track 2 / 复位 setup pose / 不忙',
      cleared.indexOf(2) >= 0 &&
        setupCalls >= 1 &&
        tracks[2] === null &&
        tc.isBusy() === false &&
        tc.playingAnimation() === '' &&
        tc.snapshot().queuedCount === 0
    );
    ok(
      'E1 reset 摘掉当前动作 listener（旧 start/complete 回调失效）',
      added[0].listener === null
    );

    // ② reset 后新动作照常开播；再验待播槽 + pendingTimer 被清
    const rC = tc.trigger({ animation: 'c' } as DialogueEntry, 'touch');
    ok(
      'E1 reset 后新动作照常开播（c 同步回调）',
      rC === true &&
        tc.playingAnimation() === 'c' &&
        events.join(',') === 'a,c',
      'playing=' + tc.playingAnimation()
    );
    const entryC = added[added.length - 1];
    const rD = tc.trigger({ animation: 'b' } as DialogueEntry, 'touch');
    ok(
      'E1 queue 模式：d 进入待播槽（返回 false）',
      rD === false &&
        tc.snapshot().queuedCount === 1 &&
        events.join(',') === 'a,c'
    );
    // 模拟 c complete：待播 b 被排进宏任务（pendingTimer）
    entryC.listener.complete();
    ok(
      'E1 complete 后 b 排进待播定时器（计时器 1 个）',
      timers.size === 1 && tc.snapshot().queuedCount === 0,
      'timers=' + timers.size
    );
    tc.reset();
    ok(
      'E1 reset 清掉待播定时器 / 待播槽 / track 2',
      timers.size === 0 &&
        tc.isBusy() === false &&
        tc.snapshot().queuedCount === 0 &&
        tracks[2] === null
    );
    pumpTimers(); // 万一旧定时器没清会在这里补播 b
    ok(
      'E1 推进旧定时器也没有旧队列补播（events 仍只有 a,c）',
      events.join(',') === 'a,c' && tc.playingAnimation() === ''
    );
    tc.reset();
    tc.reset(); // 幂等
    ok('E1 reset 可重复调用不抛', tc.isBusy() === false);
    tc.dispose();
  }

  // E2: idleSequence.reset：清定时器、回 startIndex、静默不 onItem
  {
    const tracks: any[] = [null, null, null];
    const state: any = {
      tracks,
      setAnimation(track: number, name: string, loop: boolean) {
        const e = makeEntry(name);
        e.loop = loop;
        tracks[track] = e;
        return e;
      },
      clearTrack(track: number) {
        tracks[track] = null;
      },
    };
    const items: string[] = [];
    const seq = createIdleSequence(
      {
        enabled: true,
        items: ['idle', 'greet'],
        gapMs: 100,
        startIndex: 0,
      },
      { state } as any,
      {
        availableAnimations: ['idle', 'greet'],
        entries: [],
        onItem: (_entry, animation) => items.push(animation),
      }
    )!;
    ok(
      'E2 创建序列：首项 idle 且 onItem 回调一次',
      !!seq &&
        seq.snapshot().index === 0 &&
        seq.snapshot().animation === 'idle' &&
        items.join(',') === 'idle'
    );
    // 模拟首项播完 → 排推进定时器（gapMs=100）
    tracks[0].listener.complete();
    ok(
      'E2 首项 complete 后排出推进定时器',
      timers.size === 1,
      'timers=' + timers.size
    );
    seq.reset();
    ok(
      'E2 reset：清推进定时器、回到 index=0/idle、静默不回调 onItem',
      timers.size === 0 &&
        seq.snapshot().index === 0 &&
        seq.snapshot().animation === 'idle' &&
        tracks[0].animation.name === 'idle' &&
        items.join(',') === 'idle',
      'items=' + items.join(',')
    );
    pumpTimers();
    ok(
      'E2 旧推进定时器已清：不会自行跳到 greet',
      seq.snapshot().index === 0 && tracks[0].animation.name === 'idle'
    );
    // resume 排的宏任务也应被 reset 清掉
    seq.resume(0.2);
    ok('E2 resume 排出交还定时器', timers.size === 1);
    seq.reset();
    pumpTimers();
    ok(
      'E2 reset 清掉 resume 宏任务，不推进到下一项',
      timers.size === 0 && seq.snapshot().index === 0
    );
    // next() 正常路径仍会回调 onItem
    seq.next();
    ok(
      'E2 reset 后正常 next() 推到 greet 并回调 onItem',
      seq.snapshot().index === 1 &&
        seq.snapshot().animation === 'greet' &&
        items.join(',') === 'idle,greet',
      'items=' + items.join(',')
    );
    seq.dispose();
  }

  // E3: startIndex 被 reset 尊重
  {
    const tracks: any[] = [null, null, null];
    const state: any = {
      tracks,
      setAnimation(track: number, name: string, loop: boolean) {
        const e = makeEntry(name);
        e.loop = loop;
        tracks[track] = e;
        return e;
      },
      clearTrack(track: number) {
        tracks[track] = null;
      },
    };
    const items: string[] = [];
    const seq = createIdleSequence(
      { enabled: true, items: ['idle', 'greet'], gapMs: 0, startIndex: 1 },
      { state } as any,
      {
        availableAnimations: ['idle', 'greet'],
        entries: [],
        onItem: (_entry, animation) => items.push(animation),
      }
    )!;
    seq.next(); // index 0 (idle)
    const before = items.length;
    seq.reset();
    ok(
      'E3 reset 回到 startIndex（=1），而非硬编码 0，且静默',
      seq.snapshot().index === 1 &&
        seq.snapshot().animation === 'greet' &&
        items.length === before,
      'idx=' + seq.snapshot().index
    );
    seq.dispose();
  }

  // E4: 排队模式（queueTrack=0）touch reset 清 track 0 + seq reset 交还序列
  {
    const tracks: any[] = [null, null, null];
    const added: any[] = [];
    const cleared: number[] = [];
    const state: any = {
      tracks,
      getCurrent(track: number) {
        return tracks[track] ?? null;
      },
      addAnimation(track: number, name: string) {
        const e = makeEntry(name);
        added.push(e);
        const head = tracks[track];
        if (!head) {
          tracks[track] = e;
          return e;
        }
        let tail = head;
        while (tail.next) {
          tail = tail.next;
        }
        tail.next = e;
        return e;
      },
      setAnimation(track: number, name: string, loop: boolean) {
        const e = makeEntry(name);
        e.loop = loop;
        tracks[track] = e;
        return e;
      },
      clearTrack(track: number) {
        cleared.push(track);
        tracks[track] = null;
      },
      setEmptyAnimation(track: number) {
        cleared.push(track);
        tracks[track] = null;
      },
    };
    const seqItems: string[] = [];
    const seq = createIdleSequence(
      { enabled: true, items: ['idle', 'greet'], gapMs: 0, startIndex: 0 },
      { state } as any,
      {
        availableAnimations: ['idle', 'greet'],
        entries: [],
        onItem: (_entry, animation) => seqItems.push(animation),
      }
    )!;
    let setupCalls = 0;
    const tc = createTouchController(
      {
        state,
        skeleton: {
          setToSetupPose() {
            setupCalls++;
          },
        },
      } as any,
      {
        skeletonFile: 'regress117q',
        idleAnimationName: 'idle',
        extraIdleAnimations: seq.animationNames(),
        touchAnimations: ['touch1'],
        zones: [{ id: 'hit1', u0: 0, v0: 0, u1: 1, v1: 1 } as any],
        queueTrack: 0,
        random: () => 0,
        pick: () => null,
      }
    );
    const played = tc.trigger(
      { animation: 'touch1' } as DialogueEntry,
      'touch'
    );
    ok(
      'E4 排队模式：触摸动作排入 track 0 队列',
      played === true && added.length === 1 && !!added[0].listener
    );
    tc.reset();
    seq.reset();
    ok(
      'E4 touch.reset + seq.reset：track 0 交还常驻序列首项且旧监听摘除',
      cleared.indexOf(0) >= 0 &&
        setupCalls >= 1 &&
        tracks[0] &&
        tracks[0].animation.name === 'idle' &&
        added[0].listener === null &&
        tc.isBusy() === false &&
        seq.snapshot().index === 0 &&
        seqItems.join(',') === 'idle',
      'track0=' +
        (tracks[0]?.animation?.name ?? '') +
        ' seqItems=' +
        seqItems.join(',')
    );
    tc.dispose();
    seq.dispose();
  }
}

/* ══════════════════════════════════════════════════════════════════════════
 * F. voiceBubble.reset：立即收起 + 清计时器
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nF. voiceBubble.reset：立即收起 + 清计时器');
{
  installDom();
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const win: any = g.window;
  win.setTimeout = (fn: () => void) => {
    const id = nextTimer++;
    timers.set(id, fn);
    return id;
  };
  win.clearTimeout = (id: number) => {
    timers.delete(id);
  };

  const bubble = createVoiceBubble({
    enabled: true,
    image: 'bubble.png',
    fadeMs: 260,
  } as any)!;
  ok('F1 创建字幕气泡', !!bubble);
  const container = byId('spine-voice-bubble');
  const findLayer = (el: StubEl | undefined, layer: string): StubEl | null => {
    if (!el) {
      return null;
    }
    if (el.attrs['data-wb-layer'] === layer) {
      return el;
    }
    for (const c of el.children) {
      const hit = findLayer(c, layer);
      if (hit) {
        return hit;
      }
    }
    return null;
  };
  const frame = findLayer(container, 'frame');
  const content = findLayer(container, 'content');
  bubble.show({ text: '测试台词' } as DialogueEntry, 5);
  ok(
    'F2 show 后气泡可见并排了自动收起计时器',
    !!frame &&
      frame.style.visibility === 'visible' &&
      !!content &&
      content.style.opacity === '1' &&
      timers.size === 1,
    'timers=' + timers.size
  );
  bubble.reset();
  ok(
    'F3 reset 立即隐藏、清自动收起计时器（不残留旧字幕）',
    !!frame &&
      frame.style.visibility === 'hidden' &&
      !!content &&
      content.style.opacity === '0' &&
      timers.size === 0,
    'timers=' + timers.size
  );
  bubble.dispose();
}

console.log('\n──────────────────────────────────────────────────────────────');
console.log(`结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) {
  process.exitCode = 1;
}
