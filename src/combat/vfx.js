import * as THREE from 'three';
import { clamp, TAU, canvasTexture } from '../core/utils.js';

const PARTICLE_VERT = /* glsl */`
attribute float aSize;
attribute float aAlpha;
attribute vec3 aColor;
varying vec3 vColor;
varying float vAlpha;
void main(){
  vColor = aColor; vAlpha = aAlpha;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * (260.0 / max(0.2, -mv.z));
  gl_Position = projectionMatrix * mv;
}`;

const PARTICLE_FRAG = /* glsl */`
varying vec3 vColor;
varying float vAlpha;
void main(){
  vec2 uv = gl_PointCoord - 0.5;
  float d = length(uv);
  float a = smoothstep(0.5, 0.06, d);
  if (a * vAlpha < 0.01) discard;
  gl_FragColor = vec4(vColor * (1.0 + a * 0.6), a * vAlpha);
}`;

/**
 * 特效池：一套 Points 粒子 + 环形冲击波 + 刀光弧 + 闪光精灵。
 * 全部预分配，运行时不新建对象。
 */
export class VFX {
  constructor(scene) {
    this.scene = scene;
    this.max = 1200;
    this.pos = new Float32Array(this.max * 3);
    this.col = new Float32Array(this.max * 3);
    this.size = new Float32Array(this.max);
    this.alpha = new Float32Array(this.max);
    this.vel = new Float32Array(this.max * 3);
    this.life = new Float32Array(this.max);
    this.maxLife = new Float32Array(this.max);
    this.grav = new Float32Array(this.max);
    this.drag = new Float32Array(this.max);
    this.cursor = 0;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1));
    geo.setDrawRange(0, this.max);
    this.geo = geo;
    this.material = new THREE.ShaderMaterial({
      vertexShader: PARTICLE_VERT, fragmentShader: PARTICLE_FRAG,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 15;
    scene.add(this.points);

    // 环形冲击波
    this.rings = [];
    const ringGeo = new THREE.RingGeometry(0.72, 1.0, 40, 1);
    for (let i = 0; i < 14; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide, depthWrite: false,
      });
      const m = new THREE.Mesh(ringGeo, mat);
      m.visible = false; m.renderOrder = 14;
      scene.add(m);
      this.rings.push({ mesh: m, t: 0, dur: 0.5, r0: 0.4, r1: 3, spin: 0, up: true });
    }

    // 刀光
    this.slashes = [];
    const slashGeo = new THREE.RingGeometry(0.55, 1.0, 26, 1, 0, Math.PI * 0.9);
    for (let i = 0; i < 8; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide, depthWrite: false,
      });
      const m = new THREE.Mesh(slashGeo, mat);
      m.visible = false; m.renderOrder = 14;
      scene.add(m);
      this.slashes.push({ mesh: m, t: 0, dur: 0.22 });
    }

    // 闪光精灵
    this.flashTex = canvasTexture(64, 64, (ctx, w, h) => {
      const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.35, 'rgba(255,255,255,.55)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    });
    this.flashes = [];
    for (let i = 0; i < 10; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.flashTex, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false,
      });
      const sp = new THREE.Sprite(mat);
      sp.visible = false; sp.renderOrder = 16;
      scene.add(sp);
      this.flashes.push({ sprite: sp, t: 0, dur: 0.3, s0: 0.6, s1: 2.4 });
    }
    this._c = new THREE.Color();
  }

  _spawn() {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.max;
    return i;
  }

  burst(pos, opts = {}) {
    const {
      color = '#ffffff', count = 22, speed = 5, size = 0.5, life = 0.6,
      gravity = -6, spread = 1, drag = 2.2, upBias = 0.35, radius = 0.1,
    } = opts;
    const c = this._c.set(color);
    for (let k = 0; k < count; k++) {
      const i = this._spawn();
      const i3 = i * 3;
      this.pos[i3] = pos.x + (Math.random() - 0.5) * radius * 2;
      this.pos[i3 + 1] = pos.y + (Math.random() - 0.5) * radius * 2;
      this.pos[i3 + 2] = pos.z + (Math.random() - 0.5) * radius * 2;
      const th = Math.random() * TAU;
      const ph = Math.acos(1 - 2 * Math.random() * spread);
      const sp = speed * (0.45 + Math.random() * 0.75);
      this.vel[i3] = Math.sin(ph) * Math.cos(th) * sp;
      this.vel[i3 + 1] = Math.cos(ph) * sp + upBias * speed;
      this.vel[i3 + 2] = Math.sin(ph) * Math.sin(th) * sp;
      this.grav[i] = gravity;
      this.drag[i] = drag;
      this.size[i] = size * (0.6 + Math.random() * 0.9);
      this.life[i] = this.maxLife[i] = life * (0.7 + Math.random() * 0.6);
      const v = 0.85 + Math.random() * 0.35;
      this.col[i3] = c.r * v; this.col[i3 + 1] = c.g * v; this.col[i3 + 2] = c.b * v;
      this.alpha[i] = 1;
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aSize.needsUpdate = true;
    this.geo.attributes.aColor.needsUpdate = true;
    this.geo.attributes.aAlpha.needsUpdate = true;
  }

  trail(pos, opts = {}) {
    const { color = '#ffffff', size = 0.28, life = 0.35 } = opts;
    const i = this._spawn();
    const i3 = i * 3;
    this.pos[i3] = pos.x + (Math.random() - 0.5) * 0.12;
    this.pos[i3 + 1] = pos.y + (Math.random() - 0.5) * 0.12;
    this.pos[i3 + 2] = pos.z + (Math.random() - 0.5) * 0.12;
    this.vel[i3] = (Math.random() - 0.5) * 0.6;
    this.vel[i3 + 1] = (Math.random() - 0.5) * 0.6 + 0.2;
    this.vel[i3 + 2] = (Math.random() - 0.5) * 0.6;
    this.grav[i] = 0.6; this.drag[i] = 3;
    this.size[i] = size * (0.7 + Math.random() * 0.6);
    this.life[i] = this.maxLife[i] = life * (0.7 + Math.random() * 0.6);
    const c = this._c.set(color);
    this.col[i3] = c.r; this.col[i3 + 1] = c.g; this.col[i3 + 2] = c.b;
    this.alpha[i] = 1;
  }

  ring(pos, opts = {}) {
    const { color = '#ffffff', r0 = 0.4, r1 = 4, dur = 0.55, up = true, thickness = 1 } = opts;
    const slot = this.rings.find(r => r.t >= r.dur || !r.mesh.visible) || this.rings[0];
    slot.t = 0; slot.dur = dur; slot.r0 = r0; slot.r1 = r1;
    slot.mesh.visible = true;
    slot.mesh.position.copy(pos);
    slot.mesh.rotation.set(up ? -Math.PI / 2 : 0, 0, 0);
    slot.mesh.scale.setScalar(r0);
    slot.mesh.material.color.set(color);
    slot.mesh.material.opacity = 0.9;
    slot.mesh.material.side = THREE.DoubleSide;
    return slot;
  }

  slash(pos, dirYaw, opts = {}) {
    const { color = '#ffffff', radius = 2.4, dur = 0.22, tilt = 0.2, arc = Math.PI * 0.9 } = opts;
    const slot = this.slashes.find(s => s.t >= s.dur || !s.mesh.visible) || this.slashes[0];
    slot.t = 0; slot.dur = dur;
    slot.mesh.visible = true;
    slot.mesh.position.copy(pos);
    slot.mesh.position.y += 1.0;
    slot.mesh.rotation.set(0, 0, 0);
    slot.mesh.rotation.y = dirYaw;
    slot.mesh.rotation.x = tilt;
    slot.mesh.scale.setScalar(radius);
    slot.mesh.material.color.set(color);
    slot.mesh.material.opacity = 0.95;
    return slot;
  }

  flash(pos, opts = {}) {
    const { color = '#ffffff', size = 2.2, dur = 0.28, s0 = 0.5 } = opts;
    const slot = this.flashes.find(f => f.t >= f.dur || !f.sprite.visible) || this.flashes[0];
    slot.t = 0; slot.dur = dur; slot.s0 = s0; slot.s1 = size;
    slot.sprite.visible = true;
    slot.sprite.position.copy(pos);
    slot.sprite.scale.setScalar(s0);
    slot.sprite.material.color.set(color);
    slot.sprite.material.opacity = 0.95;
  }

  update(dt) {
    // 粒子
    const p = this.pos, v = this.vel, a = this.alpha;
    let dirty = false;
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) { if (this.size[i] !== 0) { this.size[i] = 0; this.alpha[i] = 0; dirty = true; } continue; }
      this.life[i] -= dt;
      const i3 = i * 3;
      const k = Math.max(0, this.life[i] / this.maxLife[i]);
      const dg = Math.exp(-this.drag[i] * dt);
      v[i3] *= dg; v[i3 + 2] *= dg;
      v[i3 + 1] = v[i3 + 1] * dg + this.grav[i] * dt;
      p[i3] += v[i3] * dt;
      p[i3 + 1] += v[i3 + 1] * dt;
      p[i3 + 2] += v[i3 + 2] * dt;
      a[i] = k * k;
      dirty = true;
    }
    if (dirty) {
      this.geo.attributes.position.needsUpdate = true;
      this.geo.attributes.aAlpha.needsUpdate = true;
      this.geo.attributes.aSize.needsUpdate = true;
      this.geo.attributes.aColor.needsUpdate = true;
    }

    for (const r of this.rings) {
      if (!r.mesh.visible) continue;
      r.t += dt;
      const k = clamp(r.t / r.dur, 0, 1);
      const s = r.r0 + (r.r1 - r.r0) * (1 - Math.pow(1 - k, 2.4));
      r.mesh.scale.setScalar(s);
      r.mesh.material.opacity = (1 - k) * 0.85;
      if (k >= 1) r.mesh.visible = false;
    }
    for (const s of this.slashes) {
      if (!s.mesh.visible) continue;
      s.t += dt;
      const k = clamp(s.t / s.dur, 0, 1);
      s.mesh.material.opacity = (1 - k) * (1 - k) * 0.95;
      s.mesh.scale.setScalar(s.mesh.scale.x + dt * 3.2);
      if (k >= 1) s.mesh.visible = false;
    }
    for (const f of this.flashes) {
      if (!f.sprite.visible) continue;
      f.t += dt;
      const k = clamp(f.t / f.dur, 0, 1);
      const s = f.s0 + (f.s1 - f.s0) * (1 - Math.pow(1 - k, 3));
      f.sprite.scale.setScalar(s);
      f.sprite.material.opacity = (1 - k) * 0.9;
      if (k >= 1) f.sprite.visible = false;
    }
  }
}
