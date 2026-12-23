// 回归 114：**审查 P2 清理项**（TODO §0.1 #25，2026-12-18）
//
// 钉住三组原本漏掉的清理：
//   A. 死代码接线 / 移除 + 页面生命周期：
//      - `subEmitterConfig.validateSubEmitters` 在 `index.ts` 装配期调用；
//      - `settingsStore` 的零调用导出 `toNumber`/`toEnum`、`probeHud.setVisible` 已删；
//      - `index.ts` 在 `pagehide`（非 bfcache）统一调用各模块 `dispose()`；bfcache 不销毁；
//      - `disposeAll` 内释放自动播放的定时器/监听/暂停订阅，`render` 有 disposedAll 闸门；
//      - `VideoAnimator.update` 的死代码 `milliSec` 已删。
//   B. 监听器 / 定时器泄漏：
//      - `bgmPlayer.dispose()` 摘掉 3 个 document 交互解锁监听，且 dispose 后不再重挂；
//      - `audioMaster.dispose()` 摘掉 `visibilitychange` 监听、清空 sink 后不再驱动；
//      - `settingsPanel.dispose()` 清掉拖动途中的 document 捕获监听与 chip 的 3s `flashTimer`；
//      - `touch.dispose()` 摘掉控制器挂过的**全部** TrackEntry.listener（含排队多条）；
//      - `SpineAnimator` / `touchZoneOverlay` 的 dispose 清理（源码级断言）。
//   C. 每帧分配 /
//      - `pointerTrail`：不再每粒子新建 4 个数组、原地压缩 particles、空帧早退且仅
//        `n > 0` 才标脏/区间上传（运行时构造验证空帧不标脏、零顶点不标脏）；
//      - `ParticleAnimator`：原地压缩、模块级 quad 常量、丝带环形缓冲（运行时验证
//        点数上限与「新→旧」顺序）。
//
// ## 用法（仓库根目录，不需要浏览器）
//
//   npx ts-node --transpile-only _regress/114_回归_清理项与资源释放.ts
import { byId, click, installDom, StubEl } from './100_dom_stub';

import * as fs from 'fs';
import * as path from 'path';

import { createAudioMaster } from '../src/audioMaster';
import { createBgmPlayer } from '../src/bgmPlayer';
import { Configs, DialogueEntry } from '../src/config.type';
import { createSettingsPanel } from '../src/settingsPanel';
import { readView } from '../src/settingsStore';
import { createTouchController } from '../src/touch';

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

/**
 * `@src/*` alias 补丁（ts-node 裸跑不认识 webpack alias；必须在 require
 * `ParticleAnimator` / `pointerTrail` 之前生效，与 `_regress/73` 同一手法）。
 * `100_dom_stub` 已在导入时安装好 DOM 替身，下面才会在 B 段临时换成音频桩。
 */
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
/* eslint-disable @typescript-eslint/no-var-requires */
const THREE: any = require('three');
const { ParticleAnimator } = require(path.join(
  ROOT,
  'src',
  'animator',
  'ParticleAnimator'
));
const { PointerTrail } = require(path.join(ROOT, 'src', 'pointerTrail'));

declare const global: any;
const g = global as any;

/* ══════════════════════════════════════════════════════════════════════════
 * A. 静态断言：死代码接线 / 移除 + dispose 统一入口
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('\nA. 死代码接线 / 移除 + pagehide dispose 统一入口');
{
  const indexSrc = SRC('index.ts');
  ok(
    'A1 index.ts 装配期调用 validateSubEmitters(configs)',
    /validateSubEmitters\(configs\)/.test(indexSrc)
  );
  ok(
    'A2 settingsStore 不再导出零调用 toNumber / toEnum',
    !/export const toNumber\b/.test(SRC('settingsStore.ts')) &&
      !/export const toEnum\b/.test(SRC('settingsStore.ts'))
  );
  ok(
    'A3 probeHud 不再提供零调用 setVisible',
    !/\bsetVisible\b/.test(SRC('probeHud.ts'))
  );
  ok(
    'A4 VideoAnimator 删掉死代码 milliSec',
    !/const milliSec\s*=\s*1000\s*\*\s*delta/.test(
      SRC('animator/VideoAnimator.ts')
    )
  );
  ok(
    'A5 index.ts 注册 pagehide → onPageHide，且 bfcache (persisted) 不销毁',
    /addEventListener\('pagehide',\s*onPageHide/.test(indexSrc) &&
      /if \(ev && ev\.persisted\)/.test(indexSrc)
  );
  /** 只在 disposeAll 函数体里检查 dispose 调用，避免被别处同名调用误判通过 */
  const disposeStart = indexSrc.indexOf('const disposeAll = () => {');
  const disposeEnd =
    disposeStart >= 0
      ? indexSrc.indexOf("window.addEventListener('pagehide'", disposeStart)
      : -1;
  const disposeBody =
    disposeStart >= 0 && disposeEnd > disposeStart
      ? indexSrc.slice(disposeStart, disposeEnd)
      : '';
  const disposals = [
    'settingsUI?.dispose()',
    'disclaimerUI?.dispose()',
    'archiveUI?.dispose()',
    'touchController?.dispose()',
    'idleSequence?.dispose()',
    'zoneOverlay?.dispose()',
    'pointerTrail?.dispose()',
    'audioMaster.dispose()',
    'bgmPlayer?.dispose()',
    'voicePlayer?.dispose()',
    'voiceBubble?.dispose()',
  ];
  const missing = disposals.filter((s) => disposeBody.indexOf(s) < 0);
  ok(
    'A6 disposeAll 函数体覆盖 11 个体（面板 / 控制器 / 粒子 / 音频）',
    missing.length === 0,
    missing.length
      ? '缺: ' + missing.join(', ')
      : disposeBody
      ? ''
      : '找不到 disposeAll 函数体'
  );
  ok(
    'A7 spineAnimators 在 disposeAll 内逐个 dispose',
    /spineAnimators\.forEach\(\(a\) => a\.dispose\(\)\)/.test(disposeBody)
  );
  ok(
    'A8 SpineAnimator 有 dispose 且向共享指针分发器退订（不再每实例挂 document 监听）',
    /public dispose = \(\): void =>/.test(SRC('animator/SpineAnimator.ts')) &&
      /this\.pointerUnsubscribe\(\)/.test(SRC('animator/SpineAnimator.ts')) &&
      /subscribeSkeletonPointer\(/.test(SRC('animator/SpineAnimator.ts')) &&
      !/document\.addEventListener\('mousedown', this\.onMouseDown/.test(
        SRC('animator/SpineAnimator.ts')
      )
  );
  ok(
    'A9 touchZoneOverlay dispose 取消 boot rAF',
    /cancelAnimationFrame\(bootRaf\)/.test(SRC('touchZoneOverlay.ts'))
  );
  const touchNorm = SRC('touch.ts').replace(/\s+/g, ' ');
  ok(
    'A10 touch.dispose 按 attachedEntries 集合摘全部 TrackEntry.listener',
    /attachedEntries\.add\(trackEntry\)/.test(touchNorm) &&
      /attachedEntries\.forEach\(\(entry\) => detach\(entry\)\)/.test(
        touchNorm
      ) &&
      /\.listener = null;/.test(touchNorm) &&
      /detach\(prevActive\)/.test(touchNorm)
  );
  const disposeNorm = disposeBody.replace(/\s+/g, ' ');
  const indexNorm = indexSrc.replace(/\s+/g, ' ');
  ok(
    'A11 render 有 disposedAll 闸门（销毁后不再排帧）',
    /if \(disposedAll\) \{ return; \}/.test(indexNorm)
  );
  const cleanups = [
    /clearTimeout\(\s*bootGreetTimer\s*\)/,
    /clearInterval\(\s*standbyTimer\s*\)/,
    // N2 之后 visibility 监听在总闸创建前注册（onEarlyVisibility）⇒ 摘它而不是 onVisibilityResume
    /removeEventListener\(\s*'visibilitychange',\s*onEarlyVisibility/,
    /removeEventListener\(\s*'focus',\s*onFocusResume/,
    /removeEventListener\(\s*'blur',\s*onBlurResume/,
    /offPauseSubscription\(\)/,
  ];
  ok(
    'A12 disposeAll 释放自动播放定时器 / visibility / focus / 暂停订阅',
    cleanups.every((re) => re.test(disposeNorm)) &&
      /bootGreetTimer = window\.setTimeout\(/.test(indexNorm) &&
      /standbyTimer = window\.setInterval\(/.test(indexNorm) &&
      /offPauseSubscription = subscribePause\(\s*onPauseChange\s*\)/.test(
        indexNorm
      ),
    cleanups.map((re) => String(re.test(disposeNorm))).join(',')
  );
}

/* ══════════════════════════════════════════════════════════════════════════
 * B. 运行时：bgmPlayer / audioMaster / settingsPanel 的 dispose 释放
 * ══════════════════════════════════════════════════════════════════════════ */
(async () => {
  console.log('\nB. 监听器 / 定时器泄漏：dispose 真的摘干净');

  /* ── BGM 桩（与 113 同口径）── */
  const docHandlers: {
    [type: string]: Array<(...args: any[]) => void>;
  } = {};
  const audioEls: any[] = [];
  let rejectPlay = true;

  const makeAudio = (): any => {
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
      addEventListener() {},
      removeAttribute() {
        this._src = '';
      },
      play() {
        this.playCalls++;
        if (rejectPlay) {
          const e: any = new Error('autoplay blocked');
          e.name = 'NotAllowedError';
          return Promise.reject(e);
        }
        this.paused = false;
        return Promise.resolve();
      },
      pause() {
        this.paused = true;
      },
    };
    return el;
  };

  const installAudioGlobals = () => {
    for (const k of Object.keys(docHandlers)) {
      delete docHandlers[k];
    }
    g.document = {
      hidden: false,
      createElement(tag: string) {
        if (String(tag).toLowerCase() === 'audio') {
          const el = makeAudio();
          audioEls.push(el);
          return el;
        }
        return {};
      },
      addEventListener(type: string, fn: (...args: any[]) => void) {
        (docHandlers[type] = docHandlers[type] || []).push(fn);
      },
      removeEventListener(type: string, fn: (...args: any[]) => void) {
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
    g.window = {
      ___wpxUnpause: function () {
        /* 模拟 WE 环境 */
      },
      setInterval,
      clearInterval,
      setTimeout,
      clearTimeout,
    };
  };
  const countDoc = (type: string): number => (docHandlers[type] || []).length;

  installAudioGlobals();

  // B1: bgmPlayer 交互解锁监听在 dispose 时摘除，且之后不再被重新挂上
  const bgm = createBgmPlayer({ enabled: true, file: 'x.ogg' })!;
  bgm.start();
  await new Promise((r) => setTimeout(r, 0));
  ok(
    'B1 bgmPlayer 自动播放被拒 ⇒ 挂上 pointerdown/keydown/touchstart 3 个监听',
    countDoc('pointerdown') === 1 &&
      countDoc('keydown') === 1 &&
      countDoc('touchstart') === 1
  );
  const el = audioEls[audioEls.length - 1];
  const playsBefore = el.playCalls;
  bgm.dispose();
  ok(
    'B1 bgmPlayer.dispose() 摘除全部 3 个交互监听',
    countDoc('pointerdown') === 0 &&
      countDoc('keydown') === 0 &&
      countDoc('touchstart') === 0
  );
  // dispose 后即使有人再调用 start（或旧监听回调迟到）也不重新挂/重新 play
  bgm.start();
  await new Promise((r) => setTimeout(r, 0));
  ok(
    'B1 dispose 后 start 不再创建元素/挂监听',
    audioEls.length === 1 && countDoc('pointerdown') === 0
  );
  ok('B1 dispose 后不会新起 play', el.playCalls === playsBefore);

  // B2: audioMaster.dispose() 摘 visibilitychange、清 sink，之后 apply 不再驱动
  installAudioGlobals();
  const master = createAudioMaster({ log: false });
  let pauses = 0;
  let resumes = 0;
  master.register('sink', {
    pause: () => {
      pauses++;
    },
    resume: () => {
      resumes++;
    },
  });
  ok(
    'B2 audioMaster 创建时挂上 visibilitychange',
    countDoc('visibilitychange') === 1
  );
  master.apply(true);
  ok('B2 apply(true) 驱动 sink.pause', pauses === 1);
  master.dispose();
  ok(
    'B2 audioMaster.dispose() 摘除 visibilitychange',
    countDoc('visibilitychange') === 0
  );
  master.apply(false);
  ok(
    'B2 dispose 后 apply 不再驱动 sink（已清空）',
    pauses === 1 && resumes === 0 && master.size() === 0
  );

  /* ── 面板：改用 100_dom_stub 的元素树，并接管 document 监听 / window 定时器 ── */
  installDom();
  const docListeners: Record<string, Array<(...args: any[]) => void>> = {};
  const panelDoc: any = g.document;
  panelDoc.addEventListener = (type: string, fn: (...args: any[]) => void) => {
    (docListeners[type] = docListeners[type] || []).push(fn);
  };
  panelDoc.removeEventListener = (
    type: string,
    fn: (...args: any[]) => void
  ) => {
    const list = docListeners[type] || [];
    const i = list.indexOf(fn);
    if (i >= 0) {
      list.splice(i, 1);
    }
  };
  const docCount = (type: string): number => (docListeners[type] || []).length;

  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const win: any = g.window;
  win.setTimeout = (fn: () => void): number => {
    const id = nextTimer++;
    timers.set(id, fn);
    return id;
  };
  win.clearTimeout = (id: number): void => {
    timers.delete(id);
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

  const panel = createSettingsPanel({
    animations: ['a'],
    open: true,
    view: readView({} as Configs),
    eventTable: [],
    eventState: { schema: 1, enabled: {} },
    eventDefaults: {},
    onSave: () => undefined,
    onReset: () => undefined,
    onSaveEventState: () => undefined,
    onPlayAnimation: () => false,
  });

  // B3: chip 3 秒 flashTimer 登记到面板，dispose 时清掉
  const chip = byId('wb-debug-anim-a');
  ok('B3 调试面板 chip 已创建（wb-debug-anim-a）', !!chip);
  click(chip);
  ok(
    'B3 点击 chip 排了 1 个 flashTimer',
    timers.size === 1,
    'timers=' + timers.size
  );

  // B4: 拖动途中 dispose 必须摘掉 document 捕获阶段的 5 个监听
  const thumb = byId('wb-settings-thumb');
  ok('B4 滚动条 thumb 已创建', !!thumb);
  const down = (thumb?.listeners['mousedown'] || [])[0];
  ok('B4 thumb 挂了 bindDrag mousedown', typeof down === 'function');
  if (down) {
    down({ clientX: 0, clientY: 0, preventDefault() {} });
  }
  ok(
    'B4 拖动开始 ⇒ document 上 5 个捕获监听（move/up/pointer/cancel）',
    docCount('mousemove') === 1 &&
      docCount('pointermove') === 1 &&
      docCount('mouseup') === 1 &&
      docCount('pointerup') === 1 &&
      docCount('pointercancel') === 1
  );

  panel.dispose();
  ok(
    'B4 panel.dispose() 清掉正在进行的拖动的 5 个 document 监听',
    docCount('mousemove') === 0 &&
      docCount('pointermove') === 0 &&
      docCount('mouseup') === 0 &&
      docCount('pointerup') === 0 &&
      docCount('pointercancel') === 0
  );
  ok(
    'B3 panel.dispose() 清掉未触发的 flashTimer',
    timers.size === 0,
    'timers=' + timers.size
  );

  // B5: 排队模式下 dispose 必须摘掉队列里所有 TrackEntry 的 listener（不只当前一条）
  {
    const entries: any[] = [];
    const idleHead: any = {
      animation: { name: 'idle' },
      loop: true,
      trackTime: 0,
    };
    const state: any = {
      getCurrent(track: number) {
        return track === 0 ? idleHead : null;
      },
      addAnimation(_track: number, name: string) {
        const e: any = {
          animation: { name },
          loop: false,
          trackTime: 0,
          mixDuration: 0,
          listener: null,
        };
        entries.push(e);
        return e;
      },
      clearTrack() {},
      setEmptyAnimation() {},
    };
    const tc = createTouchController({ state } as any, {
      skeletonFile: 'regress',
      idleAnimationName: 'idle',
      touchAnimations: ['a', 'b'],
      zones: [],
      queueTrack: 0,
      touchFeedbackMode: 'queue',
      pick: () => null,
    });
    const r1 = tc.trigger({ animation: 'a' } as DialogueEntry, 'touch');
    const r2 = tc.trigger({ animation: 'b' } as DialogueEntry, 'touch');
    ok(
      'B5 排队模式两条动作先后排入 track 0（各挂 listener）',
      r1 === true &&
        r2 === true &&
        entries.length === 2 &&
        !!entries[0].listener &&
        !!entries[1].listener
    );
    tc.dispose();
    ok(
      'B5 dispose 摘掉全部排队 entry 的 listener（不止 activeEntry）',
      entries.length === 2 &&
        entries[0].listener === null &&
        entries[1].listener === null
    );
  }

  /* ══════════════════════════════════════════════════════════════════════
   * C. 每帧分配：静态 + 运行时不回归
   * ══════════════════════════════════════════════════════════════════════ */
  console.log('\nC. 每帧分配清理（pointerTrail / ParticleAnimator）');
  {
    const ptSrc = SRC('pointerTrail.ts');
    ok(
      'C1 pointerTrail advance 原地压缩（不再每帧 new alive 数组）',
      /ps\.length = w/.test(ptSrc) &&
        !/const alive: TrailParticle\[\] = \[\]/.test(ptSrc)
    );
    ok(
      'C2 pointerTrail 几何循环无 qx/qy/qu/qv 每粒子数组',
      !/const qx = \[/.test(ptSrc) && /QUAD_SX/.test(ptSrc)
    );
    ok(
      'C3 pointerTrail 空帧早退 + 仅 n>0 标脏并设 updateRange',
      /particles\.length === 0 && this\.geometry\.drawRange\.count === 0/.test(
        ptSrc
      ) &&
        /if \(n > 0\) \{/.test(ptSrc) &&
        /this\.posAttr\.updateRange\.count = n \* 3/.test(ptSrc)
    );

    const paSrc = fs.readFileSync(
      path.join(
        ROOT,
        'packages',
        'spine-particle-runtime',
        'src',
        'ParticleAnimator.ts'
      ),
      'utf8'
    );
    ok(
      'C4 ParticleAnimator 寿命结算原地压缩（不再 new settled 数组）',
      /ps\.length = keep/.test(paSrc) &&
        !/const settled: Particle\[\] = \[\]/.test(paSrc)
    );
    ok(
      'C5 ParticleAnimator quad 常量模块级化（无每粒子 SGA/SGB/qu/qv）',
      /const QUAD_SX/.test(paSrc) &&
        !/const SGA = \[-1, 1, 1, -1, 1, -1\]/.test(paSrc)
    );
    ok(
      'C6 ParticleAnimator 丝带改环形缓冲（无 unshift / 无每段 tri 嵌套数组）',
      /trailHead/.test(paSrc) &&
        !/tp\.unshift\(/.test(paSrc) &&
        !/const tri = \[/.test(paSrc) &&
        /function writeTrailVert\(/.test(paSrc)
    );

    // C7: 运行时指针拖尾：空帧不标脏；写入后才标脏；缩没后零顶点不标脏
    const trail = new PointerTrail(
      {
        enabled: true,
        emitters: [
          {
            name: 't',
            textureFileName: 'tex',
            colors: [
              [1, 1, 1, 1],
              [1, 0, 0, 1],
            ],
            lifetime: [1, 1],
            sizePx: [10, 10],
            spacingPx: 10,
            maxParticles: 8,
          },
        ],
      } as any,
      { tex: new THREE.Texture() }
    );
    const emitter: any = (trail as any).emitters[0];
    // three 的 BufferAttribute.needsUpdate 是 setter-only ⇒ 用 version 判「有没有标脏」
    const v0 = emitter.posAttr.version;
    trail.update(0);
    ok(
      'C7 空拖尾帧：不标 needsUpdate、不画顶点',
      emitter.posAttr.version === v0 &&
        emitter.alphaAttr.version === 0 &&
        emitter.geometry.drawRange.count === 0
    );
    emitter.particles.push({
      x: 0,
      y: 0,
      age: 0,
      life: 1,
      sizePx: 10,
      r: 1,
      g: 1,
      b: 1,
      a: 1,
    });
    trail.update(0);
    ok(
      'C7 有粒子帧：写入 6 顶点、仅前 6 顶点区间标脏',
      emitter.geometry.drawRange.count === 6 &&
        emitter.posAttr.updateRange.count === 18 &&
        emitter.posAttr.version > v0
    );
    const v1 = emitter.posAttr.version;
    const va1 = emitter.alphaAttr.version;
    trail.update(2); // 粒子到期 → advance 清空 → buildGeometry n=0
    ok(
      'C7 粒子缩没后 n=0：drawRange 归零且不再标脏',
      emitter.geometry.drawRange.count === 0 &&
        emitter.posAttr.version === v1 &&
        emitter.alphaAttr.version === va1
    );
    trail.dispose();
  }

  // C8: 运行时丝带环形缓冲（用真实粒子配置合成一条 trail 系统）
  {
    const cfgCandidates = [
      process.env.WK_CONFIG || '',
      path.join(ROOT, 'public', 'assets', 'config.json'),
      path.join(ROOT, 'demo', 'S9_盛夏游乐场', 'assets', 'config.json'),
    ].filter((p) => p && fs.existsSync(p));
    if (!cfgCandidates.length) {
      ok('C8 跳过（找不到可用 config.json）', true);
    } else {
      const realCfg = JSON.parse(
        fs.readFileSync(cfgCandidates[0], 'utf8')
      ) as any;
      const real = (realCfg.meshes || []).find(
        (m: any) => m && m.type === 'particle'
      );
      if (!real) {
        ok('C8 跳过（config 里没有 particle 组）', true);
      } else {
        const K = (a: number) => ({ mode: 0, a, b: a });
        const c: any = JSON.parse(JSON.stringify(real));
        delete c.nodeQuat;
        c.name = 'trail114';
        c.localScale = 1;
        c.unitScale = 1;
        c.sizeScale = 1;
        c.nodeRotZ = 0;
        c.emitDir = [1, 0];
        c.startDelay = 0;
        c.cycleSec = 1;
        c.looping = true;
        c.autoplay = true;
        c.prewarm = false;
        c.maxNumParticles = 4;
        c.gravityModifier = 0;
        c.startLifetime = K(10);
        c.startSpeed = K(0);
        c.startSize = K(0);
        c.startSizeY = K(0);
        c.startSizeZ = K(0);
        c.size3D = false;
        c.startRotation = K(0);
        c.rotationEnabled = false;
        c.rotationCurve = K(0);
        c.sizeModule = { enabled: false, curve: K(1) };
        c.colorModule = { enabled: false, alphaKeys: [], alphaSource: 'test' };
        c.startColor = [1, 1, 1, 1];
        delete c.startColorGradient;
        c.clamp = { enabled: false, magnitude: K(1), dampen: 0 };
        c.noise = {
          enabled: false,
          strength: 0,
          frequency: 0,
          gain: 0,
          positionAmount: 0,
        };
        c.customData = { enabled: false };
        c.uv = {
          enabled: false,
          tilesX: 1,
          tilesY: 1,
          cycles: 1,
          animationType: 0,
          frameOverTime: null,
          driftX: 0,
          driftY: 0,
          wrap: 'clamp',
        };
        c.emission = { rateOverTime: K(20), bursts: [] };
        c.velocity = { enabled: true, x: K(20), y: K(0), speedModifier: 1 };
        delete c.force;
        delete c.inheritVelocity;
        delete c.colorBySpeed;
        delete c.sizeBySpeed;
        delete c.rotationBySpeed;
        delete c.renderer;
        c.groupRotation = undefined;
        c.position = { x: 0, y: 0, z: -1000 };
        c.shape = {
          enabled: true,
          type: 10,
          radius: 100,
          radiusThickness: 0,
          arc: 0,
          arcMode: 0,
          boxX: 1,
          boxY: 1,
          offsetX: 0,
          offsetY: 0,
          rotZ: 0,
        };
        c.trail = {
          enabled: true,
          lifetime: 5,
          minVertexDistance: 0.1,
          width: K(50),
          textureMode: 0,
          colorOverTrailAlpha: [],
          colorOverLifetimeAlpha: [],
          maxPoints: 4,
        };
        const anim: any = new ParticleAnimator(c, new THREE.Texture());
        for (let i = 0; i < 160; i++) {
          anim.update(0.05);
        }
        const ps: any[] = anim.particles;
        ok('C8 丝带粒子存活', ps.length > 0, 'n=' + ps.length);
        ok(
          'C8 每个粒子 trailCount 在 [1, maxPoints=4] 内',
          ps.every((p) => p.trailCount >= 1 && p.trailCount <= 4),
          ps.map((p) => p.trailCount).join(',')
        );
        const cap = (anim as any).trailMaxPts;
        let ordered = true;
        for (const p of ps) {
          for (let k = 0; k + 1 < p.trailCount; k++) {
            const a = p.trail[(p.trailHead + p.trailCount - 1 - k) % cap].t;
            const b = p.trail[(p.trailHead + p.trailCount - 2 - k) % cap].t;
            if (!(a >= b)) {
              ordered = false;
            }
          }
        }
        ok('C8 环形缓冲逻辑顺序 = 新 → 旧（时间戳单调不增）', ordered);
        const snap = anim.getSnapshot();
        ok(
          'C8 snapshot().trailPts 与 trailCount 同口径',
          snap.particles.length === ps.length &&
            snap.particles.every(
              (s: any, i: number) => s.trailPts === ps[i].trailCount
            )
        );
        ok(
          'C8 丝带确实写进几何体（drawRange.count > 0）',
          anim.geometry.drawRange.count > 0
        );
      }
    }
  }

  console.log(
    '\n──────────────────────────────────────────────────────────────'
  );
  console.log(`结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) {
    process.exitCode = 1;
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
