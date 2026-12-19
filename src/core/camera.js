import * as THREE from 'three';
import { clamp, damp, smoothstep, TAU } from './utils.js';

/**
 * 第三人称跟随镜头：球坐标 + 阻尼 + 地形/障碍收紧 + 震屏。
 * yaw=0 时角色朝 -Z（镜头在 +Z 后方）。
 */
export class FollowCamera {
  constructor(camera) {
    this.camera = camera;
    this.yaw = Math.PI * 0.15;
    this.pitch = 0.22;
    this.dist = 5.2;
    this.targetDist = 5.2;
    this.minDist = 1.6;
    this.maxDist = 11;
    this.sens = 0.0026;
    this.pivot = new THREE.Vector3();
    this.pivotSmooth = new THREE.Vector3();
    this.shakeAmt = 0;
    this.shakeT = 0;
    this.fov = 46;
    this.fovKick = 0;
    this._tmp = new THREE.Vector3();
    this._down = new THREE.Vector3();
    this._first = true;
  }

  rotate(dx, dy) {
    this.yaw -= dx * this.sens;
    this.pitch = clamp(this.pitch + dy * this.sens, -0.42, 1.12);
    this.yaw = ((this.yaw % TAU) + TAU) % TAU;
  }

  zoom(delta) {
    this.targetDist = clamp(this.targetDist + delta * 0.006, this.minDist, this.maxDist);
  }

  shake(amount, time = 0.25) {
    this.shakeAmt = Math.max(this.shakeAmt, amount);
    this.shakeT = Math.max(this.shakeT, time);
  }

  /** 镜头朝向的平面前向量 */
  forward(out = new THREE.Vector3()) {
    return out.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
  }
  right(out = new THREE.Vector3()) {
    return out.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
  }

  update(dt, targetPos, headOffset = 1.45, terrain = null, sprinting = false) {
    const pivotTarget = this._tmp.copy(targetPos);
    pivotTarget.y += headOffset;
    if (this._first) { this.pivotSmooth.copy(pivotTarget); this._first = false; }
    this.pivotSmooth.x = damp(this.pivotSmooth.x, pivotTarget.x, 11, dt);
    this.pivotSmooth.y = damp(this.pivotSmooth.y, pivotTarget.y, 8, dt);
    this.pivotSmooth.z = damp(this.pivotSmooth.z, pivotTarget.z, 11, dt);

    this.fovKick = damp(this.fovKick, sprinting ? 1 : 0, 3.2, dt);
    const targetFov = this.fov + this.fovKick * 6;
    if (Math.abs(this.camera.fov - targetFov) > 0.02) {
      this.camera.fov = damp(this.camera.fov, targetFov, 6, dt);
      this.camera.updateProjectionMatrix();
    }

    this.dist = damp(this.dist, this.targetDist, 7, dt);
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    let dist = this.dist;

    // 地形收紧：沿 pivot→相机 的连线采样，撞到地面就缩短
    if (terrain) {
      for (let i = 1; i <= 6; i++) {
        const t = i / 6;
        const px = this.pivotSmooth.x + Math.sin(this.yaw) * cp * dist * t;
        const pz = this.pivotSmooth.z + Math.cos(this.yaw) * cp * dist * t;
        const py = this.pivotSmooth.y + sp * dist * t;
        const h = terrain.heightAt(px, pz);
        if (py < h + 0.55) { dist = Math.max(this.minDist, dist * (t - 0.12)); break; }
      }
    }

    const camPos = this.camera.position;
    camPos.set(
      this.pivotSmooth.x + Math.sin(this.yaw) * cp * dist,
      this.pivotSmooth.y + sp * dist,
      this.pivotSmooth.z + Math.cos(this.yaw) * cp * dist
    );
    if (terrain) {
      const h = terrain.heightAt(camPos.x, camPos.z) + 0.45;
      if (camPos.y < h) camPos.y = h;
    }

    // 震屏
    if (this.shakeT > 0) {
      this.shakeT -= dt;
      const k = Math.max(0, this.shakeT) * this.shakeAmt * 0.35;
      camPos.x += (Math.random() - 0.5) * k;
      camPos.y += (Math.random() - 0.5) * k;
      camPos.z += (Math.random() - 0.5) * k;
      this.shakeAmt = damp(this.shakeAmt, 0, 9, dt);
    }

    this.camera.lookAt(this.pivotSmooth);
    return dist;
  }
}

/** 视锥剔除的廉价替身：判断是否在镜头前方一定角度内 */
export function inView(camera, pos, cosLimit = 0.2) {
  const dir = camera.getWorldDirection(new THREE.Vector3());
  const to = pos.clone().sub(camera.position);
  const d = to.length();
  if (d < 0.6) return true;
  return to.normalize().dot(dir) > cosLimit;
}

export { smoothstep };
