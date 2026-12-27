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
import { VideoMeshConfig } from '@src/config.type';
import { ASSET_PATH } from '@src/constants';
import * as Scene from '@src/initScene';

export class VideoAnimator {
  /**
   *
   * @param meshConfig
   */
  constructor(meshConfig: VideoMeshConfig) {
    if (!meshConfig.videoFileName) {
      throw 'missing video file name';
    }

    //Get your video element:
    const videoElement = document.createElement('video');
    videoElement.src = ASSET_PATH + meshConfig.videoFileName;
    videoElement.width = meshConfig.width ?? 1000;
    videoElement.height = meshConfig.height ?? 900;
    videoElement.muted = true;
    videoElement.loop = true;
    videoElement.style.display = 'none';
    videoElement.play();

    //Create your video texture:
    const videoTexture = new THREE.VideoTexture(videoElement);
    const videoMaterial = new THREE.MeshBasicMaterial({
      map: videoTexture,
      side: THREE.FrontSide,
    });
    /**
     * 正交下把本层（世界坐标/尺寸按 `s(z)` 烘焙）补偿到基准平面：
     * 尺寸 ×k；位置绕相机轴 `p' = cam + (p-cam)*k`（camY 随 resize 变化，
     * 注册锚点监听重算）；z 不变；透视 `k=1` 逐位不变。
     */
    const layerZ = meshConfig?.position?.z ?? -1000;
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
    const geometry = new THREE.PlaneGeometry(
      videoElement.width,
      videoElement.height
    );
    geometry.scale(
      meshConfig.scale ?? 1,
      meshConfig.scale ?? 1,
      meshConfig.scale ?? 1
    );
    if (layerK !== 1) {
      geometry.scale(layerK, layerK, 1);
    }
    const videoScreenMesh = new THREE.Mesh(geometry, videoMaterial);
    videoScreenMesh.position.set(initialPos.x, initialPos.y, layerZ);
    if (layerK !== 1) {
      Scene.registerLayerAnchor((camX, camY) => {
        const p = Scene.anchorCompensatePosition(
          cfgX,
          cfgY,
          camX,
          camY,
          layerK
        );
        videoScreenMesh.position.x = p.x;
        videoScreenMesh.position.y = p.y;
      });
    }
    Scene.scene?.add(videoScreenMesh);
  }

  /**
   * 视频层由 `THREE.VideoTexture` 自己消费 `<video>` 帧，不需要逐帧改状态。
   * 保留空实现以维持 `meshUpdateCallbacks` 的调用形状；原死代码（把 delta 换算毫秒
   * 但不使用）已删（审查 P2）。
   */
  public update = (_delta: number): void => undefined;
}
