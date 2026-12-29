/**
 * @license
 * Spine Wallpaper Engine. This is a Spine animation player for wallpaper engine.
 * Copyright (C) 2023 Spicy Wolf
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import * as THREE from 'three';
import * as threejsSpine from 'threejs-spine-3.8-runtime-es6';
import {
  ActionAnimation,
  SpineConfig,
  SpineMeshConfig,
} from '@src/config.type';
import { curosrMoveSlowDownFormula } from '@src/helper';
import * as Scene from '@src/initScene';
/**
 * 混合时长解析与 `touch.ts` 共用同一份纯函数（优先级 config > 骨架 defaultMix >
 * 旧版 0.25；Spine 3.8 的 SkeletonData 不带 defaultMix 的事实见该处注释）。
 * ⚠️ 不在这里复制一份优先级逻辑 —— 否则"动作的淡入淡出"与"镜像骨架的淡入淡出"
 * 会按两套口径漂移。
 */
import {
  isValidMixDuration,
  LEGACY_SPINE_MIX,
  readSkeletonDefaultMix,
  resolveMixDuration,
} from '../touch';

export class SpineAnimator {
  private skeletonMesh: threejsSpine.SkeletonMesh;
  private skeletonData: threejsSpine.SkeletonData;
  private cursorActionAnimationUpdateFunc:
    | ((resetBonePosition?: boolean) => void)
    | null;
  private readonly meshConfig: SpineMeshConfig;
  private readonly mesh: THREE.Mesh;
  private readonly meshGeometry: THREE.BufferGeometry;
  private readonly meshMaterial: THREE.MeshBasicMaterial;
  private disposed = false;
  /** 正交锚点监听退订（resize 后 camY 变化重算 mesh.position）；透视/基准层为 null */
  private unregisterLayerAnchor: (() => void) | null = null;
  /**
   * 当前常驻动画名（track 0）。构造时取 `meshConfig.animationName`，动作族换名时由
   * `setIdleAnimation` 同步 —— `forceIdle` 要用它把角色拉回正确的常驻动画
   * （誓约后是 `idle_marry`，不能笼统写死 `"idle"`）。
   */
  private idleAnimationName: string;
  /**
   * 当前正在镜像播放的角色动作名（`syncWithCharacter` 骨架用；null = 常驻）。
   * 见 `mirrorCharacterAnimation`。
   */
  private mirroredAnimationName: string | null = null;

  /**
   * 共享指针分发器的退订函数（2026-12-22，TODO #7）。
   *
   * 此前每个 `SpineAnimator` 实例各自往 `document` 挂 `mousedown` / `mouseup`
   * 两个监听（S8 六个骨架 ⇒ 12 个 document 级监听，每次点击全部触发一遍
   * `preventDefault()`）。现在所有实例共用一个模块级分发器：
   *   - 只在第一个订阅者出现时挂 `mousedown` / `mouseup`（1 份，不是 N 份）；
   *   - `mousedown` 期间临时挂 `mousemove` 检查 `event.buttons`，用来补齐
   *     「鼠标在壁纸外松开导致 mouseup 丢失」的按下态残留；
   *   - `window blur` 也收尾（切到别的应用时松开鼠标收不到 mouseup）；
   *   - 最后一个订阅者 `dispose()` 后把分发器监听全部摘掉。
   */
  private readonly pointerUnsubscribe: () => void;

  /**
   * 解析后的淡入 / 淡出时长（秒，2026-12-27，TODO §1.8 #4）。
   * 优先级 `config.spine.mixIn/mixOut` > 骨架数据 `defaultMix` > 旧版 0.25。
   * 目前用于 `mirrorCharacterAnimation` 与 `resumeIdle` 的 `TrackEntry.mixDuration`。
   */
  private readonly mixInDuration: number;
  private readonly mixOutDuration: number;

  constructor(
    meshConfig: SpineMeshConfig,
    spineAssetManager: threejsSpine.AssetManager,
    spineConfig?: SpineConfig
  ) {
    this.meshConfig = meshConfig;
    const geometry = new THREE.BoxGeometry(100, 100, 100);
    const material = new THREE.MeshBasicMaterial({
      color: 0x000000,
      opacity: 0,
      alphaTest: 1,
    });
    this.meshGeometry = geometry;
    this.meshMaterial = material;
    const mesh = new THREE.Mesh(geometry, material);
    this.mesh = mesh;
    /**
     * 正交下把本层（世界坐标/尺寸按 `s(z)` 烘焙）补偿到基准平面：
     * 骨架数据缩放 ×k；位置绕相机轴锚定 `p' = cam + (p-cam)*k`（camY 随 resize
     * 变化时经 `registerLayerAnchor` 重算）；z 不变；透视 `k=1` 逐位不变。
     * `flipX` 仍由 `mesh.scale.x = -1` 镜像（与 `k` 无关），镜像轴保持在 mesh 原点；
     * 骨架数据缩放 `skeletonJsonOrBinary.scale` 同乘 `k`，所以骨骼跟随的
     * `cursorWorldOnPlane - mesh.position → worldToLocal` 在两种投影下同尺度。
     */
    const layerZ = meshConfig?.position?.z ?? 0;
    const layerK = Scene.layerCompensation(layerZ);
    const cfgX = meshConfig?.position?.x ?? 0;
    const cfgY = meshConfig?.position?.y ?? 0;
    const anchor = Scene.getCameraAnchor();
    const initialPos =
      layerK === 1
        ? { x: cfgX, y: cfgY }
        : Scene.anchorCompensatePosition(
            cfgX,
            cfgY,
            anchor.x,
            anchor.y,
            layerK
          );
    mesh.position.set(initialPos.x, initialPos.y, layerZ);
    /**
     * ★ 水平镜像（`config.meshes[].flipX`）：复刻 Unity UI 的 `localEulerAngles.y=180°`。
     * 给父节点设 `scale.x = -1` 即可绕**本 mesh 的原点**镜像 —— 与 Unity 绕节点 pivot
     * 转 180° 等价，且完全不碰骨架数据（改的是承载它的那个 Mesh）。
     * 在 `position.set` 之后设置：镜像轴就是 mesh 自己的 x，不改变它的落点。
     */
    if (meshConfig?.flipX) {
      mesh.scale.x = -1;
    }
    Scene.scene?.add(mesh);
    if (layerK !== 1) {
      this.unregisterLayerAnchor = Scene.registerLayerAnchor((camX, camY) => {
        const p = Scene.anchorCompensatePosition(
          cfgX,
          cfgY,
          camX,
          camY,
          layerK
        );
        mesh.position.x = p.x;
        mesh.position.y = p.y;
      });
    }

    const atlas = spineAssetManager.get(meshConfig.atlasFileName);
    const atlasLoader = new threejsSpine.AtlasAttachmentLoader(atlas);
    let skeletonJsonOrBinary:
      | threejsSpine.SkeletonJson
      | threejsSpine.SkeletonBinary;
    if (meshConfig.jsonFileName) {
      skeletonJsonOrBinary = new threejsSpine.SkeletonJson(atlasLoader);
    } else if (meshConfig.skeletonFileName) {
      skeletonJsonOrBinary = new threejsSpine.SkeletonBinary(atlasLoader);
    } else {
      throw 'please provide a skeleton file';
    }

    skeletonJsonOrBinary.scale = (meshConfig.scale ?? 1) * layerK;
    const skeletonData = skeletonJsonOrBinary.readSkeletonData(
      spineAssetManager.get(
        meshConfig.jsonFileName ?? meshConfig.skeletonFileName
      )
    );
    this.skeletonData = skeletonData;

    // Create a SkeletonMesh from the data and attach it to the scene
    this.skeletonMesh = new threejsSpine.SkeletonMesh(
      skeletonData,
      (parameters) => {
        parameters.depthTest = true;
        parameters.depthWrite = false;
        /**
         * ★★★ 必须置 true，否则叠层顺序会被 three.js 改写（2026-10-17 定案）。
         *
         * three r149 `WebGLRenderer.renderObject()` 对
         * `transparent === true && side === DoubleSide && forceSinglePass === false`
         * 的材质会**把同一个 mesh 画两遍**（先 `side=BackSide`、再 `side=FrontSide`）。
         *
         * 而整个骨架被 `MeshBatcher` 合批进**同一个 geometry**，spine 的
         * 「按 drawOrder 叠层」语义完全依赖索引顺序 ⇒ 两遍拆分把它换成
         * 「**按三角形绕序分类**」：某槽位内**绕序与多数派相反**的少数派三角形
         * 会被排到另一遍，等于画到了本该压住它的上层之上。
         *
         * 实测后果（S8「星语心恋」`touch1`）：`R_arm2`（右前臂）12 颗三角形里
         * 有 1 颗屏幕有向面积为负（手臂旋转到某角度时过零翻转），它恰好压在
         * `L_arm2_2` 的轮廓边界上、采到 `R_arm2` 图集的暗带纹素 ⇒ 前臂闪出
         * 一道 4px×15px 深色细条（伸/收臂各一次）。置 true 后细缝逐像素消失，
         * 且全场景其余部分逐像素不变（无回归）。
         *
         * 依据：three r149 `Material.forceSinglePass` 默认 false（`Material.js:67`）；
         * customizer 收到的就是 `ShaderMaterialParameters`，会被 `super(parameters)` 消费
         * ⇒ 纯调用层改动，无需改 `threejs-spine-3.8-runtime-es6`。
         *
         * ⚠️ 不要改成 `side: FrontSide` 来绕过 —— 那会剔掉反绕序三角形，直接丢图元。
         *
         * 追查报告：`_work_星语心恋/_追查/REPORT_touch1肱二头肌深色三角.md` §9。
         */
        parameters.forceSinglePass = true;
      }
    );

    /**
     * 混合时长解析（TODO §1.8 #4 / 审查 P2-4）：`config.spine.mixIn/mixOut` >
     * 骨架/状态数据 `defaultMix` > 旧版 0.25。
     *
     * ⚠️ 与 `touch.ts` / `idleSequence.ts` **同一口径**：必须调用
     * `readSkeletonDefaultMix(skeletonData, state.data)`（不能只看 `skeletonData.defaultMix`）：
     * - Spine 3.8 的 `SkeletonData` 没有 `defaultMix`（`SkeletonJson` 也不读 `skeleton.mix`），
     *   不写 config 时仍是 0.25（逐位不变）；游戏侧对应 `SkeletonDataAsset.defaultMix = 0.2`。
     * - `state.data.defaultMix > 0` 也视为骨架/状态默认值（> 0 口径见 helper 注释）。
     * 延后到 `SkeletonMesh` 构造之后，才能拿到 `this.skeletonMesh.state.data`。
     */
    const skeletonDefaultMix = readSkeletonDefaultMix(
      skeletonData,
      this.skeletonMesh.state?.data
    );
    this.mixInDuration = resolveMixDuration(
      spineConfig?.mixIn,
      skeletonDefaultMix,
      LEGACY_SPINE_MIX
    );
    this.mixOutDuration = resolveMixDuration(
      spineConfig?.mixOut,
      skeletonDefaultMix,
      LEGACY_SPINE_MIX
    );

    /**
     * ★ 同一骨架的所有插槽必须共面（`zOffset = 0`）（2026-12-25，TODO §1.6）。
     *
     * `SkeletonMesh` 默认每绘制一个附件就递增局部 z（`zOffset = 0.1`）：第 k 个
     * 附件 z = k * 0.1。Freesia_S5 `greet` 里手掌 `BU4` 在 z=12.4、袖口 `BU8`
     * 在 z=2.3。壁纸用**透视相机**，同一骨架内不同 z 的放大率 ∝ 1/(d - z)，
     * 于是插槽被投到不同屏幕位置：第 105 帧手掌相对袖口横向偏 5.83 渲染像素，
     * 看起来像手腕接缝错开（整幅角色也会按插槽序号轻微扇形畸变）。Spine PRO
     * 把所有插槽画在同一平面，所以没有这个现象。
     *
     * 置 0 后所有附件 z 相同，叠层仍由合批索引顺序（drawOrder）决定：材质
     * `depthWrite = false`，`depthTest = true` 只与场景里真正的遮挡物比较。
     * 单变量对照（骨骼、动画时间、相机、贴图、平面坐标全不变）：
     * `greet`/`chat` 各 295 帧（手掌+袖口完全不透明）的掌袖交界带与 Spine PRO
     * 工程导出 NCC 中位数从 0.348/0.363 提升到 0.987/0.988，295/295 帧全部改善；
     * 用户原截图（`greet` t≈3.713s）的错缝在默认深度下以 NCC 0.9987 复现，
     * 同平面后与工程导出同帧一致。
     *
     * ⚠️ 不要用"把相机改成正交"之类的方式绕过——背景/粒子层依赖透视景深。
     * 追查与对照：`docs/reports/REPORT_Freesia_S5骨架插槽深度错位_2026-12-25.md`。
     */
    this.skeletonMesh.zOffset = 0;

    // Apply prefab SkeletonGraphic/SkeletonAnimation timeScale (default 1). Must be set on
    // `state.timeScale` once: `setAnimation` only touches track entries and never resets it.
    if (
      typeof meshConfig.timeScale === 'number' &&
      Number.isFinite(meshConfig.timeScale) &&
      meshConfig.timeScale > 0
    ) {
      this.skeletonMesh.state.timeScale = meshConfig.timeScale;
    }

    // set default animation on track 0
    this.idleAnimationName = meshConfig.animationName;
    this.skeletonMesh.state.setAnimation(0, meshConfig.animationName, true);

    // if the animation contains a cursor follow config, by default load the cursor follow animation
    this.cursorActionAnimationUpdateFunc =
      generateCursorActionAnimationUpdateFunc(
        this.skeletonMesh,
        meshConfig?.cursorFollow,
        skeletonData
      );

    this.pointerUnsubscribe = subscribeSkeletonPointer({
      press: () => this.applyPointerPressed(true),
      release: () => this.applyPointerPressed(false),
    });

    mesh.add(this.skeletonMesh); // skeletonMesh.parent === mesh
  }

  /**
   * 按下 / 松开时切换 track 1 的 cursorPress ↔ cursorFollow 控制函数。
   *
   * 先按**旧函数**的 `resetBonePosition=true` 把上一态动过的骨骼复位，再按新配置
   * 生成函数（与原逐实例监听里的写法逐字相同）；`disposed` 之后不再动骨架。
   */
  private applyPointerPressed(pressed: boolean): void {
    if (this.disposed) {
      return;
    }
    // reset previous bone position
    this.cursorActionAnimationUpdateFunc &&
      this.cursorActionAnimationUpdateFunc(true);
    // assign a new bone control function
    this.cursorActionAnimationUpdateFunc =
      generateCursorActionAnimationUpdateFunc(
        this.skeletonMesh,
        pressed ? this.meshConfig?.cursorPress : this.meshConfig?.cursorFollow,
        this.skeletonData
      );
  }

  public update = (delta: number) => {
    if (this.disposed) {
      return;
    }
    //#region cursor follow/press calculate new bone position
    this.cursorActionAnimationUpdateFunc &&
      this.cursorActionAnimationUpdateFunc();
    //#endregion

    // the rest bone animation updates
    this.skeletonMesh.update(delta);
  };

  /**
   * 摘除本实例挂在 document 上的 mousedown / mouseup 监听并释放网格。
   *
   * ★ 审查 P2：此前每个 SpineAnimator 挂 2 个 document 级监听、类没有 dispose，
   *   改设置重载/多骨架都会把它们留在 document 上。幂等，可重复调用。
   */
  public dispose = (): void => {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.unregisterLayerAnchor?.();
    this.unregisterLayerAnchor = null;
    this.pointerUnsubscribe();
    this.mesh.remove(this.skeletonMesh);
    if (this.mesh.parent) {
      this.mesh.parent.remove(this.mesh);
    }
    this.meshGeometry.dispose();
    this.meshMaterial.dispose();
  };

  /** 供探针读取骨架里真实存在的动画名（不重复解析 .skel） */
  public getSkeletonData = (): threejsSpine.SkeletonData => {
    return this.skeletonData;
  };

  /**
   * **替换常驻动画**（track 0）—— 动作族换名用（2026-10-17）。
   *
   * 构造里已经按 `meshConfig.animationName` 设过一次（保证"没有动作族时逐字不变"）；
   * 这里只在"该骨架确实有换名后的动画"时覆盖一次。
   *
   * @returns 是否真的换了（`false` = 名字为空 / 骨架里没有 ⇒ 保持原常驻动画）
   *
   * ⚠️ 不做"不存在就静默" —— 返回 false 由调用方决定日志级别：
   *   挂件骨架没有 `_marry` 是**正常**的，角色骨架缺才是配置错误。
   * ⚠️ 不能直接 `state.setAnimation(0, name, true)`：未知名字会 **throw**
   *   （`AnimationState.ts:601-603`），所以先查 `findAnimation`。
   */
  public setIdleAnimation = (name: string): boolean => {
    if (!name) {
      return false;
    }
    const state = this.skeletonMesh?.state;
    if (!state?.data?.skeletonData?.findAnimation(name)) {
      return false;
    }
    state.setAnimation(0, name, true);
    this.idleAnimationName = name;
    return true;
  };

  /**
   * **强制回到常驻动画并清空所有轨道**（缩略图截图 / 验证用，2026-12-20）。
   *
   * 与 `setIdleAnimation` 的区别：那个只换 track 0 的名字，其余轨道（问候/触摸的
   * 覆盖动作、排队项）原样保留；这里把它们全部清掉、复位 setup pose，再从 0 秒
   * 重新循环常驻动画 —— 确保截图拿到的是纯待机画面，而不是动作中途的姿势。
   *
   * @returns 是否成功切回（`false` = 骨架里找不到记录下来的常驻动画名）
   */
  public forceIdle = (): boolean => {
    const mesh = this.skeletonMesh;
    const state = mesh?.state;
    if (!state?.data?.skeletonData?.findAnimation(this.idleAnimationName)) {
      return false;
    }
    state.clearTracks();
    mesh.skeleton?.setToSetupPose();
    state.setAnimation(0, this.idleAnimationName, true);
    this.mirroredAnimationName = null;
    return true;
  };

  /**
   * **镜像角色骨架当前动作**（`meshConfig.syncWithCharacter`，2026-12-20）。
   *
   * 用于自带同名动作动画的前景/挂件骨架（如 Colcher_S2 的 `SoulDress_Colcher_Grass`）。
   * 主骨架动作开始/结束时由渲染循环调用：`name` 为角色当前动作名时在 track 0 播放
   * 同名动画（一次性，骨架没有该动画则忽略）；`name` 为 null 时切回本骨架的常驻动画。
   * 幂等：同一个名字重复调用不重启动画（避免每帧重置）。
   *
   * @returns 是否已处于请求的状态（找不到动画时返回 false 并保持原状）
   */
  public mirrorCharacterAnimation = (name: string | null): boolean => {
    const state = this.skeletonMesh?.state;
    const data = state?.data?.skeletonData;
    if (!state || !data) {
      return false;
    }
    if (name) {
      if (!data.findAnimation(name)) {
        return false;
      }
      if (this.mirroredAnimationName === name) {
        return true;
      }
      this.mirroredAnimationName = name;
      const entry = state.setAnimation(0, name, false);
      if (entry) {
        /** 进入动作 = mixIn（缺省 0.25，与改动前一致） */
        entry.mixDuration = this.mixInDuration;
      }
      return true;
    }
    if (this.mirroredAnimationName !== null) {
      this.mirroredAnimationName = null;
      const entry = state.setAnimation(0, this.idleAnimationName, true);
      if (entry) {
        /** 回到常驻 = mixOut（缺省 0.25，与改动前一致） */
        entry.mixDuration = this.mixOutDuration;
      }
    }
    return true;
  };

  /**
   * **带混合地回到常驻动画**（2026-12-27，TODO §1.8 #4）。
   *
   * 单轨道模型（`config.spine.trackModel: 'single'`）且**没有** `idleSequence` 时，
   * 触摸/问候/待机动作播完由 `index.ts` 的 `onActionFinished` 调到本方法，把 track 0
   * 交还给常驻动画（等效于序列模式的 `resume(mixSeconds)`）。
   *
   * 与 `setIdleAnimation` 的区别：那个只换 track 0 的动画名（动作族换名）且不设 mix；
   * 这里是动作 → 常驻的收尾，显式把 `mixDuration` 设成 `mixSeconds`（缺省 = 解析后的
   * `mixOut`：`config.spine.mixOut` > 骨架 defaultMix > 0.25）。
   *
   * ⚠️ 调用方应在 `complete` 回调之外（宏任务）调用，避免在 `AnimationState.update()`
   * 里重入改轨道（`idleSequence.resume()` 同样是 setTimeout(0)）。
   * ⚠️ 未知动画名会让 `setAnimation` throw，所以先 `findAnimation` 守卫（同 setIdleAnimation）。
   *
   * @returns 是否真的切回（`false` = 已销毁 / 找不到常驻动画）
   */
  public resumeIdle = (mixSeconds?: number): boolean => {
    if (this.disposed) {
      return false;
    }
    const state = this.skeletonMesh?.state;
    const data = state?.data?.skeletonData;
    if (!state || !data) {
      return false;
    }
    if (
      typeof data.findAnimation === 'function' &&
      !data.findAnimation(this.idleAnimationName)
    ) {
      return false;
    }
    const entry = state.setAnimation(0, this.idleAnimationName, true);
    if (entry) {
      entry.mixDuration = isValidMixDuration(mixSeconds)
        ? mixSeconds
        : this.mixOutDuration;
    }
    this.mirroredAnimationName = null;
    return true;
  };

  /**
   * 供触摸控制器拿到 SkeletonMesh（需要它的 `state` 来播 track 2 动画）。
   *
   * 为什么不让 touch.ts 自己去解析/新建骨架：那样会加载第二份资源、状态也无法
   * 与渲染中的骨架同步。直接用现有实例才是唯一正确的做法。
   */
  public getSkeletonMesh = (): threejsSpine.SkeletonMesh => {
    return this.skeletonMesh;
  };

  /**
   * 供探针读取"当前各 track 在播什么"。
   *
   * 为什么需要：`cursorPress`/`cursorFollow` 机制在 mousedown 时用
   * `setAnimation(1, name, true)` —— 第三个参数 loop **写死为 true**。
   * 一旦 mouseup 时没切回去，track 1 会一直循环、永不回 idle。
   * 这类"卡住"问题在桌面上看不到 DevTools，只能读出来。
   *
   * 只读快照，不改变任何状态。API 依据：
   *   AnimationState.ts:806  getCurrent(i)  越界返回 null
   *   AnimationState.ts:841  TrackEntry.animation
   *   AnimationState.ts:867  TrackEntry.loop
   *   AnimationState.ts:926  TrackEntry.trackTime
   */
  public getTrackSnapshot = (): Array<{
    track: number;
    animation: string;
    loop: boolean;
    trackTime: number;
  }> => {
    const state = this.skeletonMesh?.state;
    if (!state || !state.tracks) {
      return [];
    }
    const out: Array<{
      track: number;
      animation: string;
      loop: boolean;
      trackTime: number;
    }> = [];
    for (let i = 0; i < state.tracks.length; i++) {
      const entry = state.getCurrent(i);
      /**
       * `getCurrent(i)` 在 `tracks[i]` 为 `null` 时返回 `null`（AnimationState.ts:806）。
       *
       * ★ 这里曾出过一个误导性读数：早期写成 `entry?.animation?.name ?? '(empty)'`，
       * 于是"track 已被正确清空（null）"被显示成 `'(empty)'`，
       * 让人误以为 `clearTrack` 没生效、有 `<empty>` 残留。
       * 实际 `(empty)` 这个名字专指 `AnimationState.emptyAnimation`
       * （`new Animation('<empty>', [], 0)`，AnimationState.ts:42），
       * 只可能由 `setEmptyAnimation` 产生。
       *
       * 现在：**空槽位直接跳过**，不清空则视为"该 track 无动画"，
       * 由调用方看到 rows 里没有该 track 号来判断。
       */
      if (!entry) {
        continue;
      }
      out.push({
        track: i,
        animation: entry.animation?.name ?? '(?)',
        loop: entry.loop ?? false,
        trackTime: entry.trackTime ?? 0,
      });
    }
    return out;
  };
}

/* ── 骨架指针共享分发器（TODO #7，2026-12-22）────────────────────────── */

/** 订阅者只需要两种状态：按下 / 松开（由 `SpineAnimator` 注册） */
export type SkeletonPointerSubscriber = {
  press: () => void;
  release: () => void;
};

const skeletonPointerSubscribers = new Set<SkeletonPointerSubscriber>();
let skeletonPointerListenersMounted = false;
let skeletonPointerMoveMounted = false;
/** 当前是否处于「已在 document 上收到 mousedown、尚未收到 mouseup」的按下态 */
let skeletonPointerPressed = false;

const forEachSubscriber = (kind: 'press' | 'release'): void => {
  /**
   * 先快照再遍历：某个回调里 `dispose()` 退订不会影响本次分发，也避免抛错把其余
   * 骨架一并卡住（原先每个实例各自挂监听，DOM 会为每个 listener 单独捕获异常）。
   */
  Array.from(skeletonPointerSubscribers).forEach((sub) => {
    try {
      if (kind === 'press') {
        sub.press();
      } else {
        sub.release();
      }
    } catch (e) {
      console.error('[spine] cursor pointer handler error:', e);
    }
  });
};

const detachSkeletonPointerMove = (): void => {
  if (!skeletonPointerMoveMounted) {
    return;
  }
  skeletonPointerMoveMounted = false;
  document.removeEventListener('mousemove', onSkeletonPointerMove, false);
};

/**
 * 收尾按下态（mouseup / blur / 按下期间发现鼠标已无按键）。
 *
 * `mousemove` 只在按下期间挂上；`MouseEvent.buttons` 为 0 说明 mouseup 已经在
 * 壁纸外丢掉 —— 立即切回 `cursorFollow`，不再让 track 1 的 `cursorPress` 循环残留。
 */
const releaseSkeletonPointers = (): void => {
  if (!skeletonPointerPressed) {
    return;
  }
  skeletonPointerPressed = false;
  detachSkeletonPointerMove();
  forEachSubscriber('release');
};

function onSkeletonPointerMove(event: MouseEvent): void {
  if (skeletonPointerPressed && event.buttons === 0) {
    releaseSkeletonPointers();
  }
}

function onSkeletonPointerDown(event: MouseEvent): void {
  event.preventDefault();
  skeletonPointerPressed = true;
  if (!skeletonPointerMoveMounted) {
    skeletonPointerMoveMounted = true;
    document.addEventListener('mousemove', onSkeletonPointerMove, false);
  }
  forEachSubscriber('press');
}

function onSkeletonPointerUp(event: MouseEvent): void {
  event.preventDefault();
  releaseSkeletonPointers();
}

function onSkeletonPointerBlur(): void {
  releaseSkeletonPointers();
}

const mountSkeletonPointerListeners = (): void => {
  if (skeletonPointerListenersMounted) {
    return;
  }
  skeletonPointerListenersMounted = true;
  document.addEventListener('mousedown', onSkeletonPointerDown, false);
  document.addEventListener('mouseup', onSkeletonPointerUp, false);
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('blur', onSkeletonPointerBlur, false);
  }
};

const maybeUnmountSkeletonPointerListeners = (): void => {
  if (skeletonPointerSubscribers.size > 0 || !skeletonPointerListenersMounted) {
    return;
  }
  skeletonPointerListenersMounted = false;
  skeletonPointerPressed = false;
  detachSkeletonPointerMove();
  document.removeEventListener('mousedown', onSkeletonPointerDown, false);
  document.removeEventListener('mouseup', onSkeletonPointerUp, false);
  if (typeof window !== 'undefined' && window.removeEventListener) {
    window.removeEventListener('blur', onSkeletonPointerBlur, false);
  }
};

/**
 * 订阅共享的骨架指针事件；返回幂等的退订函数（`SpineAnimator.dispose()` 调用）。
 *
 * 第一个订阅者出现时才往 document/window 挂监听（mousedown + mouseup + blur），
 * 最后一个退订后全部摘除 ⇒ document 上不再有「每个骨架一份」的重复监听。
 */
export const subscribeSkeletonPointer = (
  sub: SkeletonPointerSubscriber
): (() => void) => {
  skeletonPointerSubscribers.add(sub);
  mountSkeletonPointerListeners();
  let active = true;
  return () => {
    if (!active) {
      return;
    }
    active = false;
    skeletonPointerSubscribers.delete(sub);
    maybeUnmountSkeletonPointerListeners();
  };
};

/**
 * 指针 NDC（`Scene.cursorX/Y`，-1..1）→ 目标平面（`planeZ`）上的世界坐标。
 *
 * ## 正交相机分支（2026-12-27 修正，投影子代理交接）
 *
 * `THREE.Vector3(ndcX, ndcY, 0).unproject(orthoCamera)` 的 **x/y 已经是该 NDC 对应的
 * 正确世界坐标**，但 z 是相机 `near/far` 的视锥中点 `-(near+far)/2`（本工程
 * near=1, far=5000 ⇒ z=-2500.5）。旧实现接着做
 * `sub(cam.position).normalize().multiplyScalar((planeZ - cam.position.z) / dir.z)`
 * 的透视射线缩放，会把 x/y 再乘 `|planeZ| / 2500.5`（planeZ=-1000 ⇒ 0.4×，
 * -1455 ⇒ 0.58×）⇒ 跟随点朝画面中心缩。正交下应直接取 x/y，z 置为 `planeZ`。
 *
 * ## 透视分支
 *
 * **逐位保留旧实现**：先取 unproject 点（z=0 平面）相对相机的位置作方向向量并归一化，
 * 再按 `(planeZ - cam.z) / dir.z` 缩放（返回相机相对向量；调用方随后减去 mainMesh
 * 位置得到 mesh 局部坐标）。调用方不要改动这段的运算顺序。
 */
export const cursorWorldOnPlane = (
  cam: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  ndcX: number,
  ndcY: number,
  planeZ: number
): THREE.Vector3 => {
  const unprojected = new THREE.Vector3(ndcX, ndcY, 0).unproject(cam);
  if ((cam as THREE.OrthographicCamera).isOrthographicCamera === true) {
    return new THREE.Vector3(unprojected.x, unprojected.y, planeZ);
  }
  const dir = unprojected.sub(cam.position).normalize();
  return dir.multiplyScalar((planeZ - cam.position.z) / dir.z);
};

/**
 * generate a function which is executed in each render round to follow the cursor
 *
 * @param skeletonMesh the Spine mesh
 * @param actionAnimationConfig cursor follow/press animation config
 * @param skeletonData this is used to get init bone position
 * @returns a callback function to be executed in each render
 */
const generateCursorActionAnimationUpdateFunc = (
  skeletonMesh: threejsSpine.SkeletonMesh,
  actionAnimationConfig: ActionAnimation | undefined,
  skeletonData: threejsSpine.SkeletonData
): ((resetBonePosition?: boolean) => void) | null => {
  const TRACK_NUM = 1;
  const cursorBone = actionAnimationConfig?.boneName
    ? skeletonMesh.skeleton.findBone(actionAnimationConfig?.boneName)
    : null;
  if (!actionAnimationConfig?.animationName || !cursorBone || !skeletonMesh) {
    return null;
  }

  skeletonMesh?.state.setAnimation(
    TRACK_NUM,
    actionAnimationConfig?.animationName,
    true
  );

  const boneData = skeletonData.bones.find(
    (item) => item.name === actionAnimationConfig?.boneName
  );
  const initCursorActionBonePositionX = boneData?.x ?? 0;
  const initCursorActionBonePositionY = boneData?.y ?? 0;

  const actionBoneUpdateCallback = (resetBonePosition?: boolean) => {
    //#region cursor follow animation
    const mainMesh = skeletonMesh.parent;
    const cam = Scene.camera;
    if (mainMesh && cursorBone && cam) {
      /**
       * 目标平面上的世界坐标（正交 / 透视两分支见 `cursorWorldOnPlane`：正交直接
       * 取 unproject 的 x/y，不再做会朝画面中心缩的透视射线缩放；透视逐位不变）。
       */
      const cursoPositionInWorld = cursorWorldOnPlane(
        cam,
        Scene.cursorX,
        Scene.cursorY,
        mainMesh.position.z
      );

      const cursoPositionInSpine = cursoPositionInWorld.sub(
        new THREE.Vector3(
          mainMesh.position.x,
          mainMesh.position.y,
          mainMesh.position.z
        )
      );

      // use .parent !!! => http://en.esotericsoftware.com/forum/How-to-move-bone-17029
      const cursoPositionInBone = cursorBone.parent.worldToLocal(
        new threejsSpine.Vector2(cursoPositionInSpine.x, cursoPositionInSpine.y)
      );
      // the bone and its parent may not be fully ready at the start
      if (!isNaN(cursoPositionInBone.x) && !isNaN(cursoPositionInBone.y)) {
        const cursorMove = new THREE.Vector2(
          cursoPositionInBone.x - initCursorActionBonePositionX,
          cursoPositionInBone.y - initCursorActionBonePositionY
        );
        const cursorMoveDirection = cursorMove.clone().normalize();
        const cursorMoveDistance = cursorMove.clone().length();
        const maxFollowDistance =
          actionAnimationConfig?.maxFollowDistance ?? 100;

        const distanceAfterSlowDown = curosrMoveSlowDownFormula(
          cursorMoveDistance,
          maxFollowDistance
        );

        if (resetBonePosition) {
          cursorBone.x = initCursorActionBonePositionX;
          cursorBone.y = initCursorActionBonePositionY;
        } else {
          cursorBone.x =
            initCursorActionBonePositionX +
            distanceAfterSlowDown * cursorMoveDirection.x;
          cursorBone.y =
            initCursorActionBonePositionY +
            distanceAfterSlowDown * cursorMoveDirection.y;
        }
      }
    }
    //#endregion
  };

  return actionBoneUpdateCallback;
};
