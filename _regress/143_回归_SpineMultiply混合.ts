/**
 * 143 · 回归：Spine Multiply 混合模式（Satya_S2 touch2 `siwhong` 面部异常）
 *
 * 背景：`SoulDress_Satya.skel` 的唯一 Multiply 槽位 `siwhong` 在 touch2 淡入。
 * 旧运行时把 Spine Multiply 映射为 `THREE.MultiplyBlending`（`ZERO, SRC_COLOR`），
 * 完全忽略源 alpha，用整张透明底贴图的 RGB 乘目标画面 ⇒ 面部出现黑色/绿色矩形色块。
 *
 * 修复：Multiply 映射为 `THREE.CustomBlending`，片元着色器按 `USE_SPINE_MULTIPLY`
 * 预乘 RGB*alpha，混合因子用 `DstColor / OneMinusSrcAlpha`；透明像素不再参与乘法。
 *
 * 用法：npx ts-node --transpile-only _regress/143_回归_SpineMultiply混合.ts
 */
import * as THREE from 'three';
import {
  BlendMode,
  MeshBatcher,
  ThreeJsTexture,
} from 'threejs-spine-3.8-runtime-es6';

(global as any).WebGLRenderingContext = { DYNAMIC_DRAW: 35048 };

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

const batch = new MeshBatcher(64);
const fakeTex = {} as THREE.Texture;
const materials = (batch as any).material as any[];

console.log('\nA. Multiply 材质因子与 shader 预乘');
ok(
  'A1 ThreeJsTexture.toThreeJsBlending(Multiply) == CustomBlending',
  ThreeJsTexture.toThreeJsBlending(BlendMode.Multiply) ===
    THREE.CustomBlending,
  String(ThreeJsTexture.toThreeJsBlending(BlendMode.Multiply))
);
const multIdx = batch.findMaterialGroup(fakeTex, BlendMode.Multiply);
const mm = materials[multIdx];
ok(
  'A2 Multiply 使用 DstColor / OneMinusSrcAlpha（忽略透明像素）',
  mm.blending === THREE.CustomBlending &&
    mm.blendSrc === THREE.DstColorFactor &&
    mm.blendDst === THREE.OneMinusSrcAlphaFactor,
  `blending=${mm.blending} src=${mm.blendSrc} dst=${mm.blendDst}`
);
ok(
  'A3 Multiply alpha 只保留目标 alpha',
  mm.blendSrcAlpha === THREE.ZeroFactor &&
    mm.blendDstAlpha === THREE.OneFactor,
  `srcA=${mm.blendSrcAlpha} dstA=${mm.blendDstAlpha}`
);
ok(
  'A4 Multiply 材质启用 USE_SPINE_MULTIPLY（RGB 预乘 alpha）',
  mm.defines && mm.defines.USE_SPINE_MULTIPLY === 1,
  JSON.stringify(mm.defines)
);
ok(
  'A5 shader 含 USE_SPINE_MULTIPLY 分支并在 alpha 预乘后输出',
  String(mm.fragmentShader).includes('USE_SPINE_MULTIPLY') &&
    String(mm.fragmentShader).includes(
      'gl_FragColor.rgb * gl_FragColor.a'
    ),
  'fragmentShader checked'
);

console.log('\nB. 材质分组按 blendMode 区分（Normal / Screen 不受影响）');
const normIdx = batch.findMaterialGroup(fakeTex, BlendMode.Normal);
const nm = materials[normIdx];
ok(
  'B1 Normal 仍走 NormalBlending 且无 Multiply define',
  normIdx !== multIdx &&
    nm.blending === THREE.NormalBlending &&
    !(nm.defines && nm.defines.USE_SPINE_MULTIPLY),
  `idx=${normIdx} blending=${nm.blending}`
);
const screenIdx = batch.findMaterialGroup(fakeTex, BlendMode.Screen);
const sm = materials[screenIdx];
ok(
  'B2 Screen 与 Multiply 共用 CustomBlending 但分组/因子独立',
  screenIdx !== multIdx &&
    sm.blending === THREE.CustomBlending &&
    sm.blendSrc === THREE.OneFactor &&
    sm.blendDst === THREE.OneMinusSrcColorFactor &&
    !(sm.defines && sm.defines.USE_SPINE_MULTIPLY),
  `idx=${screenIdx} src=${sm.blendSrc} dst=${sm.blendDst}`
);
ok(
  'B3 同 texture + 同 Multiply 复用同一材质组',
  batch.findMaterialGroup(fakeTex, BlendMode.Multiply) === multIdx,
  `repeat=${batch.findMaterialGroup(fakeTex, BlendMode.Multiply)}`
);

console.log(`\n结果：pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
