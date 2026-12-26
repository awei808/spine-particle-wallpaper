/**
 * 132 · 回归：离屏剔除已移除（所有粒子系统始终模拟）
 *
 * 2026-12-25：`ParticleAnimator` 的离屏剔除（`isVisible()` / `cullingMode` 分支 /
 * `PauseAndCatchup` 历史重放）已整体移除。旧实现会在发射器/包围盒离开当前视口时
 * 暂停系统，曾导致 Benten_S2 `star`/`qiqiu`（从视口下方以 VelocityModule 上升）
 * 首次发射前被永久冻结。
 *
 * 本脚本钉住：
 *   1. cullingMode 0/1/2/3 在明确离屏（visibleRect 远离发射器）下都连续模拟；
 *   2. looping=true/false 都不再因离屏而暂停；
 *   3. snapshot 兼容字段 `cullingPaused=false` / `catchupSec=0`，`cullingMode` 仍回显配置；
 *   4. 原型上不再存在 `isVisible` / `effectiveCullingMode`；
 *   5. Benten_S2 `star`/`qiqiu` 型运动从视口下方上升时正常发射并推进。
 *
 * 用法：npx ts-node --transpile-only _regress/132_回归_离屏剔除可见包围盒.ts
 */
import * as path from 'path';

const ROOT = path.join(__dirname, '..');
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
const THREE = require('three');
const SceneMod = require(path.join(ROOT, 'src', 'initScene'));
const { ParticleAnimator } = require(path.join(
  ROOT,
  'src',
  'animator',
  'ParticleAnimator'
));

let pass = 0;
let fail = 0;
function chk(label: string, cond: boolean, detail?: string) {
  if (cond) pass++;
  else fail++;
  console.log(
    `   [${cond ? 'OK  ' : '✗!  '}] ${label}${detail ? '   ' + detail : ''}`
  );
}
const K = (a: number) => ({ mode: 0, a, b: a });

function makeBase(over: any = {}): any {
  return Object.assign(
    {
      type: 'particle',
      name: 't132',
      textureFileName: 't.png',
      maskFileName: null,
      blend: 'normal',
      alphe: 1,
      startColor: [1, 1, 1, 1],
      unitScale: 1,
      localScale: 1,
      sizeScale: 1,
      startDelay: 0,
      nodeRotZ: 0,
      emitDir: [1, 0],
      cycleSec: 100,
      maxNumParticles: 4,
      prewarm: false,
      looping: true,
      autoplay: true,
      cullingMode: 2,
      startLifetime: K(10),
      startSpeed: K(0),
      startSize: K(2),
      startSizeY: K(2),
      startSizeZ: K(1),
      size3D: false,
      startRotation: K(0),
      rotationEnabled: false,
      rotationCurve: K(0),
      velocity: { enabled: false, x: K(0), y: K(0), speedModifier: 1 },
      sizeModule: { enabled: false, curve: K(1) },
      colorModule: { enabled: false, alphaKeys: [], alphaSource: 'constant' },
      uv: {
        enabled: false,
        tilesX: 1,
        tilesY: 1,
        cycles: 1,
        animationType: 0,
        frameOverTime: null,
        driftX: 0,
        driftY: 0,
        wrap: 'clamp',
      },
      customData: { enabled: false, offon: 0, curve: K(0) },
      emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
      shape: {
        enabled: false,
        type: 5,
        angle: 25,
        radius: 1,
        length: 5,
        radiusThickness: 1,
        arc: 360,
        arcMode: 0,
        boxX: 1,
        boxY: 1,
        offsetX: 0,
        offsetY: 0,
        rotZ: 0,
      },
      clamp: { enabled: false, dampen: 0, magnitude: K(1) },
      noise: {
        enabled: false,
        strength: 0,
        frequency: 0,
        damping: true,
        quality: 1,
        positionAmount: 0,
        gain: 0,
      },
      scale: 1,
      position: { x: 0, y: 0, z: -1000 },
      groupRotation: null,
    },
    over
  );
}

function sim(a: any, frames = 10) {
  for (let i = 0; i < frames; i++) a.update(1 / 60);
  return a.getSnapshot();
}

function main() {
  console.log('='.repeat(78));
  console.log('132 · 离屏剔除已移除（cullingMode 仅兼容快照，所有系统始终模拟）');
  console.log('='.repeat(78));

  const origVisible = SceneMod.designFrame.visibleRectAtZ;
  const setRect = (l: number, r: number, b: number, t: number) => {
    SceneMod.designFrame.visibleRectAtZ = (_z: number) => ({
      left: l,
      right: r,
      bottom: b,
      top: t,
    });
  };
  try {
    setRect(-50, 50, -50, 50);

    // ① cullingMode 0/1/2/3：离屏 x=1000 仍然连续模拟
    {
      for (const cm of [0, 1, 2, 3]) {
        const a = new ParticleAnimator(
          makeBase({
            cullingMode: cm,
            looping: true,
            position: { x: 1000, y: 0, z: -1000 },
            shape: { enabled: false },
            startLifetime: K(10),
            emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
          }),
          new THREE.Texture()
        );
        const s = sim(a, 30);
        chk(
          `cullingMode=${cm}：离屏系统仍连续模拟（时间≈0.5、已发射、无暂停/欠账）`,
          Math.abs(s.systemTime - 0.5) < 1e-6 &&
            s.count === 1 &&
            s.cullingPaused === false &&
            s.catchupSec === 0 &&
            s.cullingMode === cm,
          `t=${s.systemTime.toFixed(3)} n=${s.count} paused=${s.cullingPaused} backlog=${s.catchupSec} cm=${s.cullingMode}`
        );
      }
    }

    // ② looping=false 也不再被视口判定影响
    {
      const a = new ParticleAnimator(
        makeBase({
          cullingMode: 0,
          looping: false,
          position: { x: 1000, y: 0, z: -1000 },
          shape: { enabled: false },
          startLifetime: K(10),
          emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
        }),
        new THREE.Texture()
      );
      const s = sim(a, 30);
      chk(
        'looping=false 的离屏 one-shot 系统同样连续模拟',
        Math.abs(s.systemTime - 0.5) < 1e-6 && s.count === 1 && s.cullingPaused === false,
        `t=${s.systemTime.toFixed(3)} n=${s.count} paused=${s.cullingPaused}`
      );
    }

    // ③ 原型上不再残留剔除入口
    {
      const proto: any = ParticleAnimator.prototype;
      chk(
        'ParticleAnimator 原型不再暴露 isVisible / effectiveCullingMode',
        typeof proto.isVisible === 'undefined' &&
          typeof proto.effectiveCullingMode === 'undefined'
      );
    }

    // ④ snapshot 兼容字段：cullingMode 回显、cullingPaused/catchupSec 恒为默认值
    {
      const a = new ParticleAnimator(
        makeBase({
          cullingMode: 2,
          position: { x: 0, y: 0, z: -1000 },
          shape: { enabled: false },
        }),
        new THREE.Texture()
      );
      const s = sim(a, 5);
      chk(
        'snapshot 保留 cullingMode 配置值，同时 cullingPaused=false / catchupSec=0',
        s.cullingMode === 2 && s.cullingPaused === false && s.catchupSec === 0,
        `cm=${s.cullingMode} paused=${s.cullingPaused} catchup=${s.catchupSec}`
      );
    }

    // ⑤ Benten_S2 star/qiqiu 型：视口下方以 VelocityModule 上升，首帧即模拟
    {
      const a = new ParticleAnimator(
        makeBase({
          cullingMode: 2,
          position: { x: 0, y: -80, z: -1500 },
          shape: { enabled: false },
          startLifetime: K(5),
          velocity: { enabled: true, x: K(0), y: K(12), speedModifier: 1 },
          startSize: K(2),
        }),
        new THREE.Texture()
      );
      const s = sim(a, 30);
      chk(
        'Benten_S2 型 VelocityModule 上升：视口下方 y=-80 发射器正常发射并上升',
        s.cullingPaused === false &&
          s.count === 1 &&
          Math.abs(s.systemTime - 0.5) < 1e-6 &&
          s.particles[0].y > 0,
        `paused=${s.cullingPaused} n=${s.count} t=${s.systemTime.toFixed(3)} y=${s.particles[0]?.y?.toFixed(2)}`
      );
    }

    // ⑥ 真正远离视口的系统也不再暂停（旧 ④ 的语义已反转）
    {
      const a = new ParticleAnimator(
        makeBase({
          cullingMode: 2,
          position: { x: 1000, y: 0, z: -1000 },
          shape: { enabled: false },
          startLifetime: K(10),
          emission: { rateOverTime: K(0), bursts: [{ time: 0, count: K(1) }] },
        }),
        new THREE.Texture()
      );
      const s = sim(a, 10);
      chk(
        '远离视口的小粒子系统（x=1000）不再 Pause：systemTime>0、已发射',
        s.cullingPaused === false && s.systemTime > 0.1 && s.count === 1,
        `paused=${s.cullingPaused} n=${s.count} t=${s.systemTime.toFixed(3)}`
      );
    }
  } finally {
    SceneMod.designFrame.visibleRectAtZ = origVisible;
  }

  console.log('');
  console.log(`结果：pass=${pass} fail=${fail}`);
  if (fail) process.exit(1);
}

main();
