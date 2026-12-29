/**
 * 139 · 回归：`_mask02` 第二遮罩槽（Asuna_S6「虹光子弹」烟雾 / `UVliudong_Blended02`）
 *
 * 钉住 2026-12-26 补上的 Unity 材质第二遮罩语义（反编译 GLSL，见
 * `docs/reports/REPORT_Mesh粒子裁剪与离屏运动剔除_2026-12-25.md` §6）：
 *
 *   1. 有 `_mask02` 纹理时：`aMask02Uv = (baseUV + (_Mask_U,_Mask_V)*time) * _mask02_ST.xy
 *      + _mask02_ST.zw`（与 `_Texture` 的 `_UV_t` / CustomData、`_mask` 的静态 UV 都独立）；
 *      `uMask02` / `uHasMask02` uniform 接线，缺省不建 attribute / 不出现在 shader 中。
 *   2. `UVliudong_Blended02`：`_mask02.x` 只乘 **alpha**，rgb 不乘（`tex.rgb * m * ...`）。
 *   3. `UVliudong`（加色）：`_mask02.x` 乘在预乘完成后的 **rgb** 上，alpha 仍恒 1。
 *   4. 采样器 wrap 独立：`mask02Wrap` 优先，缺省回退 `uv.wrap`；旧工程不变。
 *
 * 用法：`npx ts-node --transpile-only _regress/139_回归_mask02第二遮罩.ts`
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
const { ParticleAnimator } = require(path.join(
  ROOT,
  'packages',
  'spine-particle-runtime',
  'src',
  'ParticleAnimator'
));
const { bindParticleScene } = require(path.join(
  ROOT,
  'packages',
  'spine-particle-runtime',
  'src',
  'sceneBridge'
));
const GLOBAL_T = 1.25;
bindParticleScene({ getGlobalTime: () => GLOBAL_T });

let pass = 0;
let fail = 0;
function chk(label: string, cond: boolean, detail?: string) {
  if (cond) pass++;
  else fail++;
  console.log(
    `   [${cond ? 'OK  ' : '✗!  '}] ${label}${detail ? '   ' + detail : ''}`
  );
}
const near = (a: number, b: number, eps = 1e-4) => Math.abs(a - b) <= eps;
const K = (a: number) => ({ mode: 0, a, b: a });

function makeBase(over: any = {}): any {
  return Object.assign(
    {
      type: 'particle',
      name: 't139_mask02',
      textureFileName: 'FX_ZC_Noise004.png',
      maskFileName: 'FX_mask04.png',
      blend: 'normal',
      alphe: 1,
      startColor: [1, 1, 1, 1],
      unitScale: 1,
      localScale: 1,
      sizeScale: 1,
      startDelay: 0,
      nodeRotZ: 0,
      emitDir: [1, 0],
      cycleSec: 1,
      maxNumParticles: 1,
      prewarm: false,
      looping: false,
      autoplay: true,
      startLifetime: K(10),
      startSpeed: K(0),
      startSize: K(100),
      startSizeY: K(100),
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
      position: { x: 0, y: 0, z: -1300 },
      groupRotation: null,
    },
    over
  );
}

function main() {
  console.log('='.repeat(78));
  console.log('139 · _mask02 第二遮罩槽（UVliudong_Blended02 / UVliudong）');
  console.log('='.repeat(78));

  /* ── 1. 无 mask02：完全保持旧路径 ── */
  console.log('\n[1] 无 _mask02：零回归');
  {
    const a: any = new ParticleAnimator(makeBase(), new THREE.Texture());
    a.update(0.5);
    const mat = a.mesh.material;
    chk(
      'geometry 不创建 aMask02Uv / material 无 uMask02',
      a.geometry.getAttribute('aMask02Uv') === undefined &&
        mat.uniforms.uMask02 === undefined &&
        mat.uniforms.uHasMask02 === undefined
    );
    chk(
      'shader 不出现 uMask02 / vMask02Uv',
      !/uMask02|vMask02Uv|aMask02Uv/.test(
        mat.vertexShader + '\n' + mat.fragmentShader
      )
    );
  }

  /* ── 2. UV 公式与接线 ── */
  console.log('\n[2] aMask02Uv = (base + drift * time) * ST.xy + ST.zw');
  {
    const mainTex = new THREE.Texture();
    const maskTex = new THREE.Texture();
    const mask02Tex = new THREE.Texture();
    const cfg = makeBase({
      uv: {
        enabled: false,
        tilesX: 1,
        tilesY: 1,
        cycles: 1,
        animationType: 0,
        frameOverTime: null,
        driftX: -3,
        driftY: -0.2,
        wrap: 'clamp',
      },
      textureUvScale: [0.8, 1.5],
      maskUvScale: [1, -1],
      mask02FileName: 'FX_ZC_Noise01.png',
      mask02UvScale: [0.5, 3],
      mask02UvOffset: [0.25, -0.5],
      mask02Wrap: 'repeat',
      mask02DriftX: -1,
      mask02DriftY: 0.25,
    });
    const a: any = new ParticleAnimator(
      cfg,
      mainTex,
      maskTex,
      undefined,
      0,
      undefined,
      undefined,
      undefined,
      mask02Tex
    );
    a.update(0.5);
    const snap = a.getSnapshot();
    const t = GLOBAL_T;
    const mat = a.mesh.material;
    const attr = a.geometry.getAttribute('aMask02Uv');
    chk(
      '传入 mask02 纹理后创建 aMask02Uv 并接线 uniform',
      !!attr &&
        attr.itemSize === 2 &&
        mat.uniforms.uMask02 !== undefined &&
        mat.uniforms.uMask02.value === mask02Tex &&
        mat.uniforms.uHasMask02.value === 1
    );
    const arr = attr ? (attr.array as Float32Array) : new Float32Array();
    const cnt = a.geometry.drawRange.count;
    // 四角 (0,0) → (1,0) → (1,1) → (0,0) → (1,1) → (0,1)（QUAD 顶点序）
    const corners = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 0],
      [1, 1],
      [0, 1],
    ];
    let uvOk = cnt === 6;
    let detail = '';
    for (let i = 0; i < Math.min(cnt, 6); i++) {
      const u = corners[i][0];
      const v = corners[i][1];
      const eu = (u + -1 * t) * 0.5 + 0.25;
      const ev = (v + 0.25 * t) * 3 + -0.5;
      if (!near(arr[i * 2], eu, 1e-5) || !near(arr[i * 2 + 1], ev, 1e-5)) {
        uvOk = false;
        detail = `v${i} got (${arr[i * 2]},${
          arr[i * 2 + 1]
        }) expected (${eu},${ev}) t=${t}`;
        break;
      }
    }
    chk(
      'mask02 UV 同时含独立漂移与 _mask02_ST（不受 _UV_t / _Dffuse_ST 影响）',
      uvOk,
      detail || `t=${t.toFixed(3)}`
    );
    chk(
      'mask02Wrap 独立于 uv.wrap（repeat），主/遮罩保持 clamp',
      mask02Tex.wrapS === THREE.RepeatWrapping &&
        mask02Tex.wrapT === THREE.RepeatWrapping &&
        mainTex.wrapS === THREE.ClampToEdgeWrapping &&
        maskTex.wrapS === THREE.ClampToEdgeWrapping
    );
    chk(
      '顶点/片元 shader 接入 aMask02Uv / vMask02Uv / uMask02',
      /attribute vec2 aMask02Uv;/.test(mat.vertexShader) &&
        /vMask02Uv = aMask02Uv;/.test(mat.vertexShader) &&
        /uniform sampler2D uMask02;/.test(mat.fragmentShader) &&
        /texture2D\(uMask02, vMask02Uv\)\.x/.test(mat.fragmentShader)
    );
  }

  /* ── 3. 片元语义：Blended02 只乘 alpha；UVliudong 加色乘 rgb ── */
  console.log('\n[3] 片元乘法通道');
  {
    const normal: any = new ParticleAnimator(
      makeBase({ blend: 'normal', mask02FileName: 'm02.png' }),
      new THREE.Texture(),
      new THREE.Texture(),
      undefined,
      0,
      undefined,
      undefined,
      undefined,
      new THREE.Texture()
    );
    normal.update(0.05);
    const fs = normal.mesh.material.fragmentShader as string;
    chk(
      'Blended02：m02 只乘进 alpha（a = m * m02 * tex.a），rgb 公式仍不含 m02',
      /float m02 = uHasMask02 > 0\.5/.test(fs) &&
        /float a = m \* m02 \* tex\.a \* vStartCol\.a/.test(fs) &&
        /vec3 c = tex\.rgb \* m \* vStartCol\.rgb \* uTint\.rgb \* uAlphe;/.test(
          fs
        )
    );
    chk(
      '加色 UVliudong：mask02 乘在预乘 rgb 上（c *= ... texture2D(uMask02)），alpha 恒 1',
      /c \*= uAlphe;[\s\S]*?c \*= uHasMask02 > 0\.5[\s\S]*?texture2D\(uMask02, vMask02Uv\)\.x : 1\.0;[\s\S]*?gl_FragColor = vec4\(c \* vAlpha \* fade, 1\.0\)/.test(
        fs
      )
    );
  }

  /* ── 4. 缺省回退 uv.wrap 与配置无纹理时不启用 ── */
  console.log('\n[4] wrap 回退与空槽保护');
  {
    const mask02Tex = new THREE.Texture();
    const a: any = new ParticleAnimator(
      makeBase({
        mask02FileName: 'm02.png',
        uv: {
          enabled: false,
          tilesX: 1,
          tilesY: 1,
          cycles: 1,
          animationType: 0,
          frameOverTime: null,
          driftX: 0,
          driftY: 0,
          wrap: 'repeat',
        },
      }),
      new THREE.Texture(),
      new THREE.Texture(),
      undefined,
      0,
      undefined,
      undefined,
      undefined,
      mask02Tex
    );
    a.update(0.05);
    chk(
      '未给 mask02Wrap 时回退 uv.wrap=repeat',
      mask02Tex.wrapS === THREE.RepeatWrapping &&
        mask02Tex.wrapT === THREE.RepeatWrapping
    );

    const nullTex: any = new ParticleAnimator(
      makeBase({ mask02FileName: 'm02.png' }),
      new THREE.Texture(),
      new THREE.Texture(),
      undefined,
      0,
      undefined,
      undefined,
      undefined,
      null
    );
    nullTex.update(0.05);
    chk(
      'mask02 纹理为空（加载失败/未传）时回退旧路径，不创建属性',
      nullTex.geometry.getAttribute('aMask02Uv') === undefined &&
        nullTex.mesh.material.uniforms.uMask02 === undefined
    );
  }

  /* ── 5. meshExtendU：沿 U 延展规则网格（Asuna_S6 烟雾右缘） ── */
  console.log('\n[5] meshExtendU 沿 U 延长规则 Mesh UV 网格');
  {
    const gridMesh = {
      positions: [0, 0, 0.5, 0, 1, 0, 1, 1, 0.5, 1, 0, 1],
      uv0: [0, 0, 0.5, 0, 1, 0, 1, 1, 0.5, 1, 0, 1],
      indices: [0, 1, 4, 0, 4, 5, 1, 2, 3, 1, 3, 4],
    };
    const plain: any = new ParticleAnimator(
      makeBase({
        renderer: { renderMode: 4, alignment: 2, mesh: gridMesh },
      }),
      new THREE.Texture()
    );
    plain.update(0.05);
    chk(
      '未声明 meshExtendU：仍是 4 三角形 / 12 个展开顶点',
      plain.geometry.drawRange.count === 12,
      `cnt=${plain.geometry.drawRange.count}`
    );
    const ext: any = new ParticleAnimator(
      makeBase({
        renderer: { renderMode: 4, alignment: 2, mesh: gridMesh },
        meshExtendU: 0.5,
      }),
      new THREE.Texture()
    );
    ext.update(0.05);
    const uvExt = ext.geometry.getAttribute('aMaskUv').array as Float32Array;
    const posExt = ext.geometry.getAttribute('position').array as Float32Array;
    const cntE = ext.geometry.drawRange.count;
    let maxU = -Infinity;
    let maxX = -Infinity;
    for (let i = 0; i < cntE; i++) {
      maxU = Math.max(maxU, uvExt[i * 2]);
      maxX = Math.max(maxX, posExt[i * 3]);
    }
    chk(
      'meshExtendU=0.5：3 列 → 4 列，顶点数 12 → 18，U 延到 1.5',
      cntE === 18 && near(maxU, 1.5, 1e-5),
      `cnt=${cntE} maxU=${maxU}`
    );
    chk(
      'meshExtendU：新增列沿 +X 外推到局部 x=1.5（直径 100 ⇒ 150）',
      near(maxX, 150, 1e-3),
      `maxX=${maxX}`
    );
    const bad: any = new ParticleAnimator(
      makeBase({
        renderer: {
          renderMode: 4,
          alignment: 2,
          mesh: {
            positions: [0, 0, 1, 0, 0, 1],
            uv0: [0, 0, 1, 0, 0, 1],
            indices: [0, 1, 2],
          },
        },
        meshExtendU: 0.5,
      }),
      new THREE.Texture()
    );
    bad.update(0.05);
    chk(
      '非规则 UV 网格：meshExtendU 被忽略并回退原网格',
      bad.geometry.drawRange.count === 3,
      `cnt=${bad.geometry.drawRange.count}`
    );
  }

  console.log('\n' + '─'.repeat(78));
  console.log(`结果：pass=${pass} fail=${fail}`);
  if (fail) process.exit(1);
}

main();
