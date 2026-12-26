/**
 * 113 · 回归：审查 P1-7 / P1-8 / P1-9 三条边界（2026-12-17）
 *
 *   A. `initScene.computeFitBase` + `computeFitView`（P1-7）：无 `texture` 底色层时
 *      `base.z` 不再停在 `Infinity`，而是回退到有限的设计深度 `height / (2·tan(fov/2))`；
 *      `calc()` 的取景几何由生产纯函数 `computeFitView` 计算，`halfH/camY/halfHD` 全有限；
 *      `video` 只进覆盖清单，不参与底图锚定。
 *   B. BGM 暂停闸门 + `ended` 判据（P1-8 / P1-9）：
 *      - 暂停期间 `start()` 只记意图不起播，`resume()` 再从头起播；
 *      - 从未 `start()` 的暂停/恢复不凭空起播；
 *      - 正常暂停/恢复保留进度；
 *      - `loop:false` 自然播完（`ended`）后暂停/恢复不从头重播（含未派发 `ended` 事件的双保险）；
 *      - 自动播放被拒后的交互解锁也尊重暂停态；
 *      - 恢复时 `play()` 被拒也补挂交互解锁；距结束<50ms 暂停不丢尾部；`loop:true` 不误判 ended。
 *   C. `audioMaster` / `wePauseSignal` 初始暂停态（P1-8）：
 *      - 提前 arm 的宿主 `setPaused(true)` 在 `createAudioMaster()` 之前到达 ⇒ 初始即 paused；
 *      - `register()` 立刻对齐（BGM `start()` 延后、恢复后起播）；
 *      - `document.hidden === true` 纳入初始态；
 *      - `subscribePause` 订阅时回放当前态；两路信号合成（宿主暂停不被 visibility 覆盖）。
 *
 * ## 用法（仓库根目录，不需要任何外部素材）
 *
 *   npx ts-node --transpile-only _regress/113_回归_相机兜底与音频暂停.ts
 */
import { computeFitBase, computeFitView } from '../src/initScene';
import { createBgmPlayer } from '../src/bgmPlayer';
import { createAudioMaster } from '../src/audioMaster';
import { armPauseSignal, subscribePause } from '../src/wePauseSignal';

declare const global: any;
const g = global as any;

let pass = 0;
let fail = 0;
const assert = (name: string, ok: boolean, extra = '') => {
  if (ok) {
    pass++;
  } else {
    fail++;
  }
  console.log(
    '  [' + (ok ? 'PASS' : 'FAIL') + '] ' + name.padEnd(52, ' ') + extra
  );
};
const near = (a: number, b: number, eps = 1e-6): boolean =>
  Math.abs(a - b) <= eps;

/* ══════════════════════════════════════════════════════════════════════════
 * A. P1-7：无 texture 层时的设计深度兜底
 * ══════════════════════════════════════════════════════════════════════════ */
console.log('A. P1-7：无 texture 底色层 ⇒ base.z 有限设计深度兜底');
{
  const H = 750;
  const FOV = 59.255924;
  const tanHalfDesign = Math.tan((FOV * Math.PI) / 360);
  const expectDepth = H / (2 * tanHalfDesign);

  // A1: 空 meshes
  const bEmpty = computeFitBase(undefined, H, FOV);
  assert(
    'A1 空 meshes：z 有限且为负',
    isFinite(bEmpty.z) && bEmpty.z < 0,
    'z=' + bEmpty.z
  );
  assert(
    'A1 空 meshes：z = 设计深度（1 世界单位 = 1 设计像素）',
    near(bEmpty.z, -expectDepth, 1e-4),
    'z=' + bEmpty.z + ' expect=' + -expectDepth
  );
  assert(
    'A1 空 meshes：hasTextureBase=false / cov=[]（设计深度兜底）',
    bEmpty.hasTextureBase === false && bEmpty.cov.length === 0,
    'z=' + bEmpty.z
  );
  /**
   * ★ 2026-12-17 复核（覆盖缺口）：直接调用生产纯函数 `computeFitView`
   *   （`calc()` 的取景几何就是它），不再在测试里重抄 halfH/camY/halfHD 公式。
   */
  const fitOpts = {
    fovDesign: FOV,
    tanHalfDesign,
    aspectD: 1700 / H,
    vw: 1900,
    vh: 1000,
  };
  const vH = computeFitView(bEmpty, { ...fitOpts, fitAspect: 'height' });
  const vW = computeFitView(bEmpty, { ...fitOpts, fitAspect: 'width' });
  assert(
    'A1 computeFitView(height)：halfH/camY/halfHD 全有限且 halfH=height/2',
    isFinite(vH.a) &&
      isFinite(vH.fov) &&
      isFinite(vH.tanHalfFov) &&
      isFinite(vH.halfH) &&
      isFinite(vH.camY) &&
      isFinite(vH.halfHD) &&
      near(vH.halfH, H / 2, 1e-3) &&
      near(vH.camY, 0, 1e-3) &&
      near(vH.halfHD, H / 2, 1e-3),
    'halfH=' + vH.halfH + ' camY=' + vH.camY + ' halfHD=' + vH.halfHD
  );
  assert(
    'A1 computeFitView(width)：fov/halfH/camY/halfHD 全有限且空覆盖居中 camY=0',
    isFinite(vW.a) &&
      isFinite(vW.fov) &&
      isFinite(vW.tanHalfFov) &&
      isFinite(vW.halfH) &&
      isFinite(vW.camY) &&
      isFinite(vW.halfHD) &&
      near(vW.camY, 0, 1e-6),
    'fov=' + vW.fov + ' halfH=' + vW.halfH + ' camY=' + vW.camY
  );

  // A2: 只有 spine / particle / video（无 texture）
  const bNoTex = computeFitBase(
    [
      { type: 'spine', position: { x: 0, y: -100, z: -1000 } },
      { type: 'particle', position: { x: 10, y: 20, z: -1454 } },
      {
        type: 'video',
        position: { x: 0, y: 0, z: -2000 },
        width: 100,
        height: 100,
        scale: 1,
      },
    ] as any,
    H,
    FOV
  );
  assert(
    'A2 只有 spine/particle/video：无 texture 标记 + 设计深度兜底',
    bNoTex.hasTextureBase === false && near(bNoTex.z, -expectDepth, 1e-4),
    'z=' + bNoTex.z
  );
  assert(
    'A2 video 只进 cov（1 层覆盖），不参与 z 选取（设计深度兜底）',
    bNoTex.cov.length === 1 &&
      near(bNoTex.z, -expectDepth, 1e-4) &&
      bNoTex.cov[0].z === -2000,
    'z=' + bNoTex.z
  );

  // A3: 有 texture 时保持既有口径：取 z 最小（最负）的 texture，忽略更低 z 的 video
  const bTex = computeFitBase(
    [
      {
        type: 'texture',
        position: { x: -33.96, y: 520.08, z: -1520 },
        width: 3918.89,
        height: 3591.55,
        scale: 1,
      },
      {
        type: 'texture',
        position: { x: 0, y: 0, z: -1480 },
        width: 100,
        height: 100,
        scale: 1,
      },
      {
        type: 'video',
        position: { x: 0, y: 0, z: -2000 },
        width: 100,
        height: 100,
        scale: 1,
      },
    ] as any,
    H,
    FOV
  );
  assert(
    'A3 有 texture：取 z 最小 texture（-1520）为基准深度并保留 baseLayer',
    bTex.hasTextureBase === true &&
      bTex.z === -1520 &&
      !!bTex.baseLayer &&
      near(bTex.baseLayer.y, 520.08, 1e-6) &&
      near(bTex.baseLayer.h, 3591.55, 1e-6),
    'z=' + bTex.z + ' baseLayer=' + JSON.stringify(bTex.baseLayer)
  );
  assert('A3 cov 含 texture+video 共 3 层', bTex.cov.length === 3);

  /**
   * A5 垂直基准 = 画布中心（world y=0），不是最底层 texture 底边（2026-12-26）。
   * 复现 Aurora_S3：最底层 Background_02 只覆盖 y=-17.5~665.5（偏上的局部背景层），
   * 下面由 Background_01 覆盖到 -465.5；旧逻辑会把整窗抬高 357~460 设计 px，
   * 只剩上半截且按高时顶部露 111px。新逻辑优先居中，只在覆盖不足时最小上移 12.54px。
   */
  const aurora = computeFitBase(
    [
      {
        type: 'texture',
        position: { x: 0, y: 746.89, z: -1520 },
        width: 3918.89,
        height: 1574.47,
        scale: 1,
      },
      {
        type: 'texture',
        position: { x: 0, y: 229.01, z: -1510 },
        width: 3893.11,
        height: 2590.06,
        scale: 1,
      },
    ] as any,
    H,
    FOV
  );
  const auroraOpts = {
    ...fitOpts,
    vw: 1920,
    vh: 1080,
    designW: 1700,
    designH: H,
  };
  const aW = computeFitView(aurora, { ...auroraOpts, fitAspect: 'width' });
  // 16:9 按宽：可见高 956.25 设计 px；覆盖从 -465.5 到 665.5，最小上移 12.54px
  // （旧逻辑 camY 设计 px ≈ 460.6，只显示上半；这里深位移换成设计 px 比较）
  const aShift = aW.camY / ((2 * Math.abs(aurora.z) * tanHalfDesign) / H);
  assert(
    'A5 Aurora_S3 按宽 16:9：垂直最小上移 ~12.5 设计px（旧 ~460）且完整包含设计画布',
    near(aShift, 12.544, 0.05) &&
      aW.viewRect.y <= 1e-6 &&
      aW.viewRect.y + aW.viewRect.h >= H - 1e-6 &&
      near(aW.viewRect.h, 1700 / (1920 / 1080), 1e-3),
    'shift=' + aShift.toFixed(3) + ' viewRect=' + JSON.stringify(aW.viewRect)
  );
  const aH = computeFitView(aurora, { ...auroraOpts, fitAspect: 'height' });
  assert(
    'A5 Aurora_S3 按高 16:9：居中显示完整 750 设计画布（旧实现上移 357.5px）',
    near(aH.camY, 0, 1e-6) &&
      near(aH.viewRect.y, 0, 1e-6) &&
      near(aH.viewRect.h, H, 1e-6),
    'camY=' + aH.camY + ' viewRect=' + JSON.stringify(aH.viewRect)
  );

  /** A6 Lilyiro_S3：底边只高出设计底边 63.6px（旧上移 63.6）；覆盖够 ⇒ 居中 camY=0 */
  const lilyiro = computeFitBase(
    [
      {
        type: 'texture',
        position: { x: -16.78, y: 281.01, z: -1520 },
        width: 3993.49,
        height: 1997.81,
        scale: 1,
      },
      {
        type: 'texture',
        position: { x: 6.46, y: -564.17, z: -1500 },
        width: 3945.13,
        height: 2138.95,
        scale: 1,
      },
    ] as any,
    H,
    FOV
  );
  const lW = computeFitView(lilyiro, {
    ...fitOpts,
    vw: 1920,
    vh: 1080,
    designW: 1700,
    designH: H,
    fitAspect: 'width',
  });
  assert(
    'A6 Lilyiro_S3 按宽 16:9：居中 camY=0 且完整包含设计画布（旧上移 63.6px）',
    near(lW.camY, 0, 1e-6) &&
      lW.viewRect.y <= 1e-6 &&
      lW.viewRect.y + lW.viewRect.h >= H - 1e-6,
    'camY=' + lW.camY + ' viewRect=' + JSON.stringify(lW.viewRect)
  );
  /** A7 覆盖高度不足可见高（lo>hi）⇒ 取区间中点均分缺口 */
  const tiny = computeFitBase(
    [
      {
        type: 'texture',
        position: { x: 0, y: 5000, z: -1520 },
        width: 3918.89,
        height: 100,
        scale: 1,
      },
    ] as any,
    H,
    FOV
  );
  const tW = computeFitView(tiny, {
    ...fitOpts,
    vw: 1920,
    vh: 1080,
    designW: 1700,
    designH: H,
    fitAspect: 'width',
  });
  assert(
    'A7 覆盖不足（lo>hi）⇒ camY 取中点（单层中心 5000）',
    near(tW.camY, 5000, 1e-3),
    'camY=' + tW.camY
  );
  /** A8 cov 含 NaN/inf/零 z 层：跳过坏层，不被污染 */
  const dirty = computeFitBase(
    [
      {
        type: 'texture',
        position: { x: 0, y: 0, z: -1520 },
        width: 3918.89,
        height: 1728.9,
        scale: 1,
      },
      {
        type: 'texture',
        position: { x: 0, y: NaN, z: -1510 },
        width: 100,
        height: 100,
        scale: 1,
      },
      {
        type: 'texture',
        position: { x: 0, y: 0, z: -1500 },
        width: 100,
        height: 100,
        scale: 1,
      },
    ] as any,
    H,
    FOV
  );
  const dW = computeFitView(dirty, {
    ...fitOpts,
    vw: 1920,
    vh: 1080,
    designW: 1700,
    designH: H,
    fitAspect: 'width',
  });
  assert(
    'A8 坏层（NaN y）被跳过，正常层仍使 camY 有限',
    isFinite(dW.camY) && isFinite(dW.viewRect.y) && isFinite(dW.viewRect.h),
    'camY=' + dW.camY + ' viewRect=' + JSON.stringify(dW.viewRect)
  );

  // A4: 异常 height / fov 也不能退回 Infinity/NaN
  const bBad = computeFitBase([], 0, 0);
  assert(
    'A4 height=0 / fov=0：z 仍有限非零',
    isFinite(bBad.z) && bBad.z !== 0 && bBad.z < 0,
    'z=' + bBad.z
  );
}

/* ══════════════════════════════════════════════════════════════════════════
 * DOM / audio 桩（与 _regress/66 同口径，额外记录事件监听与 play 次数）
 * ══════════════════════════════════════════════════════════════════════════ */
const els: any[] = [];
let rejectPlay = false;
const docHandlers: { [type: string]: Array<(...args: any[]) => void> } = {};

function makeEl(): any {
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
      if (rejectPlay) {
        const e: any = new Error('autoplay blocked');
        e.name = 'NotAllowedError';
        return Promise.reject(e);
      }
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
  Object.defineProperty(el, 'src', {
    get() {
      return this._src;
    },
    set(v: string) {
      this._src = v;
      this.currentTime = 0;
      this.paused = true;
      this.ended = false;
    },
  });
  return el;
}

g.document = {
  hidden: false,
  createElement(tag: string) {
    if (String(tag).toLowerCase() === 'audio') {
      const el = makeEl();
      els.push(el);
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
const emitDoc = (type: string) => {
  (docHandlers[type] || []).slice().forEach((fn) => fn());
};

g.window = {
  ___wpxUnpause: function () {
    /* 模拟 WE 环境（ensureWallpaperPropertyListener 的判据） */
  },
  setInterval: (global as any).setInterval,
  clearInterval: (global as any).clearInterval,
};

/** 以全局 stub 创建总闸（创建时会订阅 wePauseSignal 并装 setPaused） */
const newMaster = () => createAudioMaster({ log: false });

/* ══════════════════════════════════════════════════════════════════════════
 * B. P1-8 / P1-9：BGM 暂停闸门与 ended 判据
 * ══════════════════════════════════════════════════════════════════════════ */
(async () => {
  console.log('\nB. P1-8/P1-9：BGM 暂停闸门与 ended 判据');
  const master = newMaster();

  // B1: 暂停先到（el 尚未创建）→ start 只记意图 → 恢复从头起播
  const bgm = createBgmPlayer({
    enabled: true,
    file: 'theme.ogg',
    loop: false,
  })!;
  master.register('bgm', bgm);
  master.apply(true);
  const nBefore = els.length;
  bgm.start();
  const bgmEl = () => els[els.length - 1];
  assert(
    'B1 暂停期间 start 不起播',
    bgm.isPlaying() === false,
    'playing=' + bgm.isPlaying()
  );
  assert(
    'B1 暂停期间 start 不创建元素/不调 play',
    els.length === nBefore && els.every((e) => e.playCalls === 0)
  );
  master.apply(false);
  assert(
    'B1 恢复后从头起播（currentTime=0）',
    bgm.isPlaying() === true &&
      bgm.currentTime() === 0 &&
      els.length === nBefore + 1,
    'playing=' + bgm.isPlaying() + ' t=' + bgm.currentTime()
  );

  // B2: 从未 start 过，暂停/恢复不得凭空起播
  const bgmIdle = createBgmPlayer({ enabled: true, file: 'idle.ogg' })!;
  master.register('idle', bgmIdle);
  const nIdle = els.length;
  master.apply(true);
  master.apply(false);
  assert(
    'B2 未 start 过：暂停/恢复不凭空起播',
    bgmIdle.isPlaying() === false && els.length === nIdle
  );

  // B3: 正常暂停/恢复保留进度
  const playingEl = bgmEl();
  playingEl.paused = false;
  playingEl.currentTime = 42;
  master.apply(true);
  assert(
    'B3 暂停保留进度',
    bgm.isPlaying() === false && bgm.currentTime() === 42,
    't=' + bgm.currentTime()
  );
  master.apply(false);
  assert(
    'B3 恢复续播（不回 0）',
    bgm.isPlaying() === true && bgm.currentTime() === 42,
    't=' + bgm.currentTime()
  );

  // B4a: loop:false 自然播完（ended 事件）→ 暂停/恢复不得重播
  const callsBeforeEnd = playingEl.playCalls;
  playingEl.duration = 10;
  playingEl.currentTime = 10;
  playingEl.paused = true;
  playingEl.ended = true;
  playingEl.emit('ended');
  master.apply(true);
  master.apply(false);
  assert(
    'B4a ended 后暂停/恢复不重播',
    bgm.isPlaying() === false &&
      bgm.currentTime() === 10 &&
      playingEl.playCalls === callsBeforeEnd,
    't=' + bgm.currentTime() + ' playCalls=' + playingEl.playCalls
  );

  // B4b: 相同场景但 ended 事件未派发（依赖 atEnd 双保险）
  bgm.start(); // 显式 start 可以重头开始（ended 元素由 play() 重置到 0）
  assert(
    'B4b 显式 start 重播（从 0 开始）',
    bgm.isPlaying() === true && bgm.currentTime() === 0
  );
  playingEl.duration = 10;
  playingEl.currentTime = 10;
  playingEl.paused = true;
  playingEl.ended = true;
  const callsBeforeNoEvent = playingEl.playCalls;
  master.apply(true);
  master.apply(false);
  assert(
    'B4b 无 ended 事件时 atEnd 兜底不重播',
    bgm.isPlaying() === false &&
      bgm.currentTime() === 10 &&
      playingEl.playCalls === callsBeforeNoEvent,
    't=' + playingEl.currentTime + ' playCalls=' + playingEl.playCalls
  );

  master.dispose();

  // B5: 自动播放被拒后的交互解锁也必须尊重 paused
  const master2 = newMaster();
  const bgmReject = createBgmPlayer({
    enabled: true,
    file: 'reject.ogg',
  })!;
  master2.register('reject', bgmReject);
  rejectPlay = true;
  bgmReject.start();
  await Promise.resolve();
  await Promise.resolve();
  assert(
    'B5 初始 play 被拒后未在播',
    bgmReject.isPlaying() === false && els[els.length - 1].playCalls === 1
  );
  rejectPlay = false;
  master2.apply(true); // 暂停先到
  emitDoc('pointerdown'); // 交互解锁触发：不得在暂停中出声
  const rejectEl = els[els.length - 1];
  assert(
    'B5 暂停期间交互解锁不 play',
    bgmReject.isPlaying() === false && rejectEl.playCalls === 1,
    'playCalls=' + rejectEl.playCalls
  );
  master2.apply(false); // 恢复后才真正起播
  assert(
    'B5 恢复后从 0 起播',
    bgmReject.isPlaying() === true && bgmReject.currentTime() === 0,
    'playing=' + bgmReject.isPlaying() + ' t=' + bgmReject.currentTime()
  );
  master2.dispose();

  // B6: 暂停期间 start 只记意图（没挂 armUnlock）→ 恢复时 play 被拒也必须补挂交互重试
  {
    const master6 = newMaster();
    const bgmRR = createBgmPlayer({
      enabled: true,
      file: 'resume-reject.ogg',
    })!;
    master6.register('rr', bgmRR);
    master6.apply(true);
    bgmRR.start(); // suspended：只记 wasPlaying，不创建元素/不 play
    const nRR = els.length;
    rejectPlay = true;
    master6.apply(false); // resume → ensure + play → NotAllowedError
    await Promise.resolve();
    await Promise.resolve();
    const rrEl = els[els.length - 1];
    assert(
      'B6 恢复时 play 被拒 ⇒ 未播放且被拒一次',
      els.length === nRR + 1 &&
        bgmRR.isPlaying() === false &&
        rrEl.playCalls === 1,
      'els=' + (els.length - nRR) + ' playCalls=' + rrEl.playCalls
    );
    rejectPlay = false;
    emitDoc('pointerdown'); // 交互解锁必须能重试（旧实现 resume 拒绝回调为空，永久静音）
    assert(
      'B6 拒绝后已补挂交互解锁：点击后真正起播',
      bgmRR.isPlaying() === true && rrEl.playCalls === 2,
      'playing=' + bgmRR.isPlaying() + ' playCalls=' + rrEl.playCalls
    );
    master6.dispose();
  }

  // B7: 非循环 BGM 距结束 30ms 暂停：不得误判为已播完（要 pause 且恢复续播）
  {
    const masterTail = newMaster();
    const bgmTail = createBgmPlayer({
      enabled: true,
      file: 'tail.ogg',
      loop: false,
    })!;
    masterTail.register('tail', bgmTail);
    bgmTail.start();
    const tailEl = els[els.length - 1];
    tailEl.duration = 10;
    tailEl.currentTime = 9.97; // 距结束 30ms（旧 ε=0.05 会误判 ended）
    tailEl.paused = false;
    tailEl.ended = false;
    masterTail.apply(true);
    assert(
      'B7 非循环距结束 30ms 暂停：真的 pause 且保留续播意图',
      tailEl.paused === true && bgmTail.isPlaying() === false,
      'paused=' + tailEl.paused + ' playing=' + bgmTail.isPlaying()
    );
    masterTail.apply(false);
    assert(
      'B7 恢复续播剩余片段（currentTime 不回 0）',
      tailEl.paused === false &&
        bgmTail.isPlaying() === true &&
        tailEl.currentTime === 9.97,
      'paused=' + tailEl.paused + ' t=' + tailEl.currentTime
    );
    masterTail.dispose();
  }

  // B8: loop=true 的 BGM 在 duration 末尾会无缝回绕，不能按 ended 处理
  {
    const masterLoop = newMaster();
    const bgmLoop = createBgmPlayer({
      enabled: true,
      file: 'loop.ogg',
      loop: true,
    })!;
    masterLoop.register('loop', bgmLoop);
    bgmLoop.start();
    const loopEl = els[els.length - 1];
    loopEl.loop = true;
    loopEl.duration = 10;
    loopEl.currentTime = 9.97;
    loopEl.paused = false;
    loopEl.ended = false;
    masterLoop.apply(true);
    assert(
      'B8 循环 BGM 距 duration 30ms 暂停：正常暂停（不误判 ended/不停播）',
      loopEl.paused === true && bgmLoop.isPlaying() === false,
      'paused=' + loopEl.paused + ' playing=' + bgmLoop.isPlaying()
    );
    masterLoop.apply(false);
    assert(
      'B8 恢复续播（不回 0）',
      loopEl.paused === false && loopEl.currentTime === 9.97,
      'paused=' + loopEl.paused + ' t=' + loopEl.currentTime
    );
    masterLoop.dispose();
  }

  /* ════════════════════════════════════════════════════════════════════════
   * C. P1-8：audioMaster / wePauseSignal 初始暂停态
   * ════════════════════════════════════════════════════════════════════════ */
  console.log('\nC. P1-8：audioMaster / wePauseSignal 初始暂停态');
  // 模拟 index.ts 顶层提前 arm；随后宿主在 createAudioMaster 之前下发 true
  assert(
    'C1 armPauseSignal 成功（模拟 index 顶层调用）',
    armPauseSignal() === true
  );
  const wpl = g.window.wallpaperPropertyListener;
  assert('C1 setPaused 已装上', wpl && typeof wpl.setPaused === 'function');
  wpl.setPaused(true);
  assert(
    'C1 宿主先下发 setPaused(true)',
    g.window.wallpaperPropertyListener === wpl
  );

  // 订阅时回放当前态
  const seen: boolean[] = [];
  const offReplay = subscribePause((p) => seen.push(p));
  assert(
    'C1 subscribePause 订阅时回放当前态 true',
    seen.length === 1 && seen[0] === true,
    JSON.stringify(seen)
  );
  offReplay();

  // createAudioMaster 读取 isPaused() ⇒ 初始即 paused
  const masterHost = newMaster();
  assert(
    'C1 createAudioMaster 初始即 paused=true',
    masterHost.isPaused() === true
  );

  // register 对齐：BGM 立刻被挂起，start 只记意图
  const bgmHost = createBgmPlayer({
    enabled: true,
    file: 'host.ogg',
  })!;
  const nHost = els.length;
  masterHost.register('host', bgmHost);
  bgmHost.start();
  assert(
    'C1 初始暂停时 register 对齐：start 不起播',
    bgmHost.isPlaying() === false && els.length === nHost
  );
  // 宿主恢复（wePauseSignal → audioMaster → BGM resume）⇒ 从头起播
  wpl.setPaused(false);
  assert(
    'C1 宿主 setPaused(false) ⇒ 总闸恢复',
    masterHost.isPaused() === false
  );
  assert(
    'C1 恢复后 BGM 从头起播',
    bgmHost.isPlaying() === true && bgmHost.currentTime() === 0
  );

  // 两路合成：宿主暂停态不被 visibilitychange(false) 覆盖
  wpl.setPaused(true);
  g.document.hidden = false;
  emitDoc('visibilitychange');
  assert(
    'C1 宿主仍暂停时 visibility=false 不误恢复',
    masterHost.isPaused() === true
  );
  wpl.setPaused(false);
  assert('C1 宿主恢复后为 false', masterHost.isPaused() === false);
  masterHost.dispose();

  // C2: document.hidden 纳入初始态 + visibilitychange 恢复
  g.document.hidden = true;
  const masterHidden = newMaster();
  assert(
    'C2 createAudioMaster 初始即 paused=true（document.hidden）',
    masterHidden.isPaused() === true
  );
  const bgmHidden = createBgmPlayer({
    enabled: true,
    file: 'hidden.ogg',
  })!;
  const nHidden = els.length;
  masterHidden.register('hidden', bgmHidden);
  bgmHidden.start();
  assert(
    'C2 hidden 初始暂停：start 不起播',
    bgmHidden.isPlaying() === false && els.length === nHidden
  );
  g.document.hidden = false;
  emitDoc('visibilitychange');
  assert(
    'C2 页面可见后恢复并起播',
    masterHidden.isPaused() === false && bgmHidden.isPlaying() === true
  );
  masterHidden.dispose();

  console.log(
    '\n' +
      (fail ? 'FAIL ' + fail + ' 项' : '全部通过') +
      '（PASS ' +
      pass +
      '）'
  );
  process.exitCode = fail ? 1 : 0;
})();
