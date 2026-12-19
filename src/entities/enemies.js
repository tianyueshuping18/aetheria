import * as THREE from 'three';
import { clamp, damp, lerp, TAU, gradientMap, makeRng } from '../core/utils.js';
import { resolveReaction, ELEMENTS } from '../combat/elements.js';
import { bus } from '../core/bus.js';

const RAMP = gradientMap(['#6f7c92', '#bdc9d6', '#ffffff'], 4);
const mat = (c, opts = {}) => new THREE.MeshToonMaterial({ color: c, gradientMap: RAMP, ...opts });

let _id = 0;

class Enemy {
  constructor(game, opts) {
    this.game = game;
    this.id = ++_id;
    this.type = opts.type;
    this.level = opts.level || 60;
    this.maxHp = opts.hp;
    this.hp = opts.hp;
    this.radius = opts.radius || 0.6;
    this.height = opts.height || 1.0;
    this.color = opts.color || '#ffffff';
    this.element = opts.element || 'phys';
    this.speed = opts.speed || 2.2;
    this.damage = opts.damage || 60;
    this.aggro = opts.aggro || 16;
    this.resist = { phys: 0.1, ...(opts.resist || {}) };
    this.group = new THREE.Group();
    this.group.position.copy(opts.pos);
    this.group.position.y = game.terrain.heightAt(opts.pos.x, opts.pos.z);
    game.scene.add(this.group);
    this.vel = new THREE.Vector3();
    this.state = 'idle';
    this.stateT = 0;
    this.attackCd = 1.2;
    this.frozen = 0;
    this.defReduction = 0;
    this.alive = true;
    this.aura = null;
    this.dead = false;
    this.wander = new THREE.Vector3();
    this._tmp = new THREE.Vector3();
    this._build();
    this.damagePoint = new THREE.Vector3();
  }

  get position() { return this.group.position; }

  _build() {}

  applyElement(el) {
    if (el === 'phys') return { reaction: null, mult: 1, aura: this.aura?.el || null };
    const rr = resolveReaction(this.aura?.el, el);
    if (rr.aura) this.aura = { el: rr.aura, t: 0, gauge: 1 };
    else if (!rr.reaction) this.aura = { el, t: 0, gauge: 1 };
    else this.aura = null;
    if (rr.reaction) bus.emit('reaction', { name: rr.reaction, pos: this.damagePoint });
    return rr;
  }

  freeze(dur) {
    this.frozen = Math.max(this.frozen, dur);
    if (this.iceShell) this.iceShell.visible = true;
  }

  knockback(power, dir, dur = 0.25) {
    if (this.mass > 4) power *= 0.25;
    this.vel.addScaledVector(dir, power);
    this.knockT = Math.max(this.knockT || 0, dur);
  }

  hurtFlash() {
    this.flashT = 0.12;
  }

  update(dt, combat) {
    const p = this.game.player;
    if (!p) return;
    this.stateT += dt;
    this.attackCd = Math.max(0, this.attackCd - dt);
    if (this.flashT > 0) this.flashT -= dt;

    if (this.aura) {
      this.aura.t += dt;
      if (this.aura.t > 9) this.aura = null;
    }
    if (this.frozen > 0) {
      this.frozen -= dt;
      if (this.iceShell) this.iceShell.visible = this.frozen > 0;
      if (this.frozen <= 0) this.frozen = 0;
    }

    const pos = this.position;
    const toPlayer = this._tmp.copy(p.position).sub(pos).setY(0);
    const dist = toPlayer.length();
    const dir = dist > 0.001 ? toPlayer.clone().multiplyScalar(1 / dist) : new THREE.Vector3(0, 0, 1);

    if (this.knockT > 0) {
      this.knockT -= dt;
      this.vel.multiplyScalar(Math.exp(-6 * dt));
    } else {
      this.vel.x = damp(this.vel.x, 0, 8, dt);
      this.vel.z = damp(this.vel.z, 0, 8, dt);
    }

    if (this.frozen <= 0) this._ai(dt, dist, dir, combat, p);

    // 位移
    pos.x += this.vel.x * dt;
    pos.z += this.vel.z * dt;
    const h = this.game.terrain.heightAt(pos.x, pos.z);
    pos.y = damp(pos.y, h, 18, dt);

    // 朝向玩家
    if (dist > 0.1) {
      const targetYaw = Math.atan2(dir.x, dir.z);
      let d = targetYaw - this.group.rotation.y;
      while (d > Math.PI) d -= TAU;
      while (d < -Math.PI) d += TAU;
      this.group.rotation.y += d * Math.min(1, dt * 6);
    }

    this.damagePoint.copy(pos);
    this.damagePoint.y += this.height + 0.25;
    this._animate(dt);
  }

  _ai(dt, dist, dir, combat, p) {
    if (dist < this.aggro) this.state = 'chase';
    if (this.state === 'idle') {
      this.wanderT = (this.wanderT || 0) - dt;
      if (this.wanderT <= 0) {
        this.wanderT = 2 + Math.random() * 3;
        const a = Math.random() * TAU;
        this.wander.set(Math.sin(a), 0, Math.cos(a)).multiplyScalar(1.6);
      }
      this.vel.addScaledVector(this.wander, dt * 2);
      return;
    }
    if (this.state === 'chase') {
      if (this.attackCd <= 0 && dist < this.attackRange) {
        this.state = 'windup';
        this.stateT = 0;
        this.windup = this.windupTime || 0.55;
        this._telegraph?.(true);
      } else if (dist > this.attackRange * 0.85) {
        this.vel.addScaledVector(dir, this.speed * dt * 6);
      }
      return;
    }
    if (this.state === 'windup') {
      if (this.stateT >= this.windup) {
        this.state = 'recover';
        this.stateT = 0;
        this._telegraph?.(false);
        this._attack(combat, p);
        this.attackCd = this.attackCooldown || 1.8;
      }
      return;
    }
    if (this.state === 'recover') {
      if (this.stateT > 0.5) this.state = 'chase';
    }
  }

  _attack(combat, p) {
    // 默认近战
    const d = this.position.distanceTo(p.position);
    if (d < this.attackRange + 0.8) {
      p.takeDamage(this.damage);
      combat.vfx.burst(p.position.clone().setY(p.position.y + 1), { color: this.color, count: 12, speed: 3, size: 0.3, life: 0.35 });
    }
  }

  _animate(dt) {}

  remove() {
    this.game.scene.remove(this.group);
  }

  dispose() {
    this.deadT = 0;
    this.deathT = 0;
  }
}

/* ── 史莱姆 ─────────────────────────────────────────────── */
export class Slime extends Enemy {
  constructor(game, pos, element = 'hydro') {
    super(game, {
      type: 'slime', hp: 340, radius: 0.62, height: 0.85, speed: 2.6, damage: 52,
      color: ELEMENTS[element].color, pos, aggro: 14, level: 55, element,
    });
    this.attackRange = 1.9;
    this.windupTime = 0.42;
    this.attackCooldown = 1.6;
    this.mass = 1;
  }

  _build() {
    const col = ELEMENTS[this.element].color;
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.62, 18, 14), mat(col, { transparent: true, opacity: 0.92 }));
    body.scale.set(1, 0.82, 1);
    body.position.y = 0.55;
    body.castShadow = true;
    this.group.add(body);
    this.body = body;

    const inner = new THREE.Mesh(new THREE.SphereGeometry(0.34, 12, 10), new THREE.MeshBasicMaterial({
      color: new THREE.Color(col).multiplyScalar(1.5), transparent: true, opacity: 0.55,
    }));
    inner.position.y = 0.55;
    this.group.add(inner);
    this.inner = inner;

    for (const s of [-1, 1]) {
      const white = new THREE.Mesh(new THREE.SphereGeometry(0.105, 10, 8), new THREE.MeshBasicMaterial({ color: 0xfdfaf4 }));
      white.position.set(s * 0.21, 0.62, 0.47);
      white.scale.set(1, 1.15, 0.6);
      this.group.add(white);
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.062, 8, 6), new THREE.MeshBasicMaterial({ color: 0x241a26 }));
      eye.position.set(s * 0.22, 0.60, 0.54);
      eye.scale.set(0.9, 1.1, 0.6);
      this.group.add(eye);
      const hi = new THREE.Mesh(new THREE.SphereGeometry(0.022, 6, 5), new THREE.MeshBasicMaterial({ color: 0xffffff }));
      hi.position.set(s * 0.20, 0.64, 0.57);
      this.group.add(hi);
    }
    const mouth = new THREE.Mesh(new THREE.TorusGeometry(0.07, 0.012, 4, 10, Math.PI), new THREE.MeshBasicMaterial({ color: 0x3a2430 }));
    mouth.position.set(0, 0.47, 0.53);
    mouth.rotation.set(0, 0, Math.PI);
    this.group.add(mouth);
    // 元素光点
    this.spark = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 10), new THREE.MeshBasicMaterial({
      color: new THREE.Color(col), transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending,
    }));
    this.spark.position.y = 0.55;
    this.group.add(this.spark);
  }

  _animate(dt) {
    const t = performance.now() * 0.001;
    const hop = Math.abs(Math.sin(t * 3.2)) * 0.16;
    this.body.position.y = 0.55 + hop;
    this.inner.position.y = 0.55 + hop;
    this.spark.position.y = 0.55 + hop;
    const sq = 1 + Math.sin(t * 6.4) * 0.05;
    this.body.scale.set(sq, 0.82 / sq, sq);
    this.inner.material.opacity = 0.45 + Math.sin(t * 2.2) * 0.12;
    if (this.state === 'windup') {
      const k = clamp(this.stateT / this.windup, 0, 1);
      this.body.scale.set(1 + k * 0.25, 0.82 - k * 0.1, 1 + k * 0.25);
    }
  }

  _attack(combat, p) {
    const d = this.position.distanceTo(p.position);
    if (d < 2.7) {
      p.takeDamage(this.damage);
      combat.vfx.burst(p.position.clone().setY(p.position.y + 1), { color: this.color, count: 14, speed: 4, size: 0.32, life: 0.4 });
    }
    this.vel.addScaledVector(this._tmp.copy(p.position).sub(this.position).setY(0).normalize(), 3);
  }
}

/* ── 丘丘人（棍兵） ───────────────────────────────────── */
export class Brute extends Enemy {
  constructor(game, pos, tier = 1) {
    super(game, {
      type: 'brute', hp: 820 * tier, radius: 0.62, height: 1.5, speed: 2.4, damage: 88,
      color: '#c98b5a', pos, aggro: 18, level: 62,
    });
    this.attackRange = 2.4;
    this.windupTime = 0.62;
    this.attackCooldown = 2.0;
    this.mass = 3;
  }

  _build() {
    const skin = mat('#c9975f');
    const cloth = mat('#6b4a35');
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.36, 0.55, 4, 10), skin);
    body.position.y = 0.9; body.castShadow = true;
    this.group.add(body);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.34, 14, 12), skin);
    head.position.y = 1.55; head.castShadow = true;
    this.group.add(head);
    // 面具
    const mask = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.34, 0.1), mat('#e8dcc0'));
    mask.position.set(0, 1.58, 0.28);
    this.group.add(mask);
    for (const s of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.05, 6, 6), new THREE.MeshBasicMaterial({ color: 0x2a1a14 }));
      eye.position.set(s * 0.12, 1.6, 0.34);
      this.group.add(eye);
    }
    // 手臂
    this.arms = [];
    for (const s of [-1, 1]) {
      const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.42, 3, 8), skin);
      arm.position.set(s * 0.44, 1.0, 0);
      arm.rotation.z = s * 0.25;
      this.group.add(arm);
      this.arms.push(arm);
    }
    // 棍子
    const club = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.14, 1.0, 8), mat('#7a5636'));
    club.position.set(0.6, 0.85, 0.1);
    club.rotation.z = 0.3;
    this.group.add(club);
    this.club = club;
    // 腰布
    const skirt = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.5, 0.4, 10, 1, true), cloth);
    skirt.position.y = 0.52;
    this.group.add(skirt);

    // 预警圈
    const ringGeo = new THREE.RingGeometry(1.9, 2.5, 32);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xff6a4a, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false });
    this.ring = new THREE.Mesh(ringGeo, ringMat);
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = 0.05;
    this.group.add(this.ring);
  }

  _telegraph(on) {
    this.ring.material.opacity = on ? 0.55 : 0;
  }

  _animate(dt) {
    const t = performance.now() * 0.001;
    const walking = this.vel.length() > 0.6;
    const bob = walking ? Math.abs(Math.sin(t * 7)) * 0.06 : Math.sin(t * 1.8) * 0.02;
    this.group.children[0].position.y = 0.9 + bob;
    if (this.state === 'windup') {
      const k = clamp(this.stateT / this.windup, 0, 1);
      this.club.rotation.z = 0.3 + k * 1.6;
      this.club.rotation.x = -k * 0.5;
      this.ring.material.opacity = 0.25 + k * 0.5;
      this.ring.scale.setScalar(1 - k * 0.25);
    } else if (this.state === 'recover') {
      const k = clamp(this.stateT / 0.35, 0, 1);
      this.club.rotation.z = lerp(2.4, 0.3, k * k);
      this.club.rotation.x = lerp(-0.5, 0, k);
      this.ring.material.opacity = Math.max(0, 0.5 - k);
      this.ring.scale.setScalar(0.75);
    } else {
      this.club.rotation.z = 0.3 + Math.sin(t * 2) * 0.05;
      this.club.rotation.x = 0;
      this.ring.material.opacity = 0;
    }
  }

  _attack(combat, p) {
    combat.vfx.ring(this.position.clone().setY(this.position.y + 0.06), { color: '#ff8a5a', r0: 0.6, r1: 3.4, dur: 0.4 });
    combat.vfx.burst(this.position.clone().setY(this.position.y + 0.4), { color: '#d9b48a', count: 14, speed: 4, size: 0.4, life: 0.4 });
    const d = this.position.distanceTo(p.position);
    if (d < 3.2) p.takeDamage(this.damage);
  }
}

/* ── 弓手 ─────────────────────────────────────────────── */
export class Archer extends Enemy {
  constructor(game, pos) {
    super(game, {
      type: 'archer', hp: 460, radius: 0.55, height: 1.35, speed: 3.0, damage: 62,
      color: '#8fd0a8', pos, aggro: 22, level: 58,
    });
    this.attackRange = 14;
    this.windupTime = 0.8;
    this.attackCooldown = 2.6;
    this.mass = 1.5;
  }

  _build() {
    const skin = mat('#c9975f');
    const cloth = mat('#4f7d63');
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.26, 0.52, 4, 8), cloth);
    body.position.y = 0.95; body.castShadow = true;
    this.group.add(body);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.27, 12, 10), skin);
    head.position.y = 1.5;
    this.group.add(head);
    const hood = new THREE.Mesh(new THREE.SphereGeometry(0.32, 12, 10, 0, TAU, 0, Math.PI * 0.62), cloth);
    hood.position.y = 1.53;
    this.group.add(hood);
    // 弓
    const bow = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.035, 5, 16, Math.PI * 1.2), mat('#8a6a3f'));
    bow.position.set(0.42, 1.05, 0.2);
    bow.rotation.set(0.2, Math.PI / 2, 0.6);
    this.group.add(bow);
    // 预警圈
    const ring = new THREE.Mesh(new THREE.RingGeometry(1.2, 1.35, 26), new THREE.MeshBasicMaterial({ color: 0xffaa55, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.04;
    this.group.add(ring);
    this.ring = ring;
  }

  _telegraph(on) { this.ring.material.opacity = on ? 0.55 : 0; }

  _ai(dt, dist, dir, combat, p) {
    if (dist > this.aggro) { this.state = 'idle'; return; }
    this.state = 'chase';
    // 保持距离
    if (dist > 11) this.vel.addScaledVector(dir, this.speed * dt * 6);
    else if (dist < 7) this.vel.addScaledVector(dir, -this.speed * dt * 5);
    if (this.attackCd <= 0 && dist < this.attackRange) {
      this.state = 'windup'; this.stateT = 0; this.windup = this.windupTime;
      this._telegraph(true);
    }
    if (this.state === 'windup' && this.stateT >= this.windup) {
      this.state = 'chase'; this._telegraph(false);
      this.attackCd = this.attackCooldown;
      const from = this.position.clone().setY(this.position.y + 1.1);
      const to = p.position.clone().setY(p.position.y + 1.0);
      combat.projectile({
        pos: from, dir: to.sub(from).normalize(), base: 80, element: 'phys',
        radius: 1.6, speed: 20, life: 1.6, size: 0.14, trail: false,
      });
      bus.emit('audio', { name: 'arrow', volume: 0.4 });
    }
  }

  _animate(dt) {
    const t = performance.now() * 0.001;
    this.group.children[0].position.y = 0.95 + (this.vel.length() > 0.5 ? Math.abs(Math.sin(t * 9)) * 0.05 : 0);
    if (this.state === 'windup') this.ring.material.opacity = 0.3 + clamp(this.stateT / this.windup, 0, 1) * 0.4;
    else this.ring.material.opacity = Math.max(0, this.ring.material.opacity - dt * 2);
  }
}

/* ── Boss：遗落守卫 ───────────────────────────────────── */
export class Guardian extends Enemy {
  constructor(game, pos) {
    super(game, {
      type: 'boss', hp: 14000, radius: 2.0, height: 4.2, speed: 3.2, damage: 150,
      color: '#f7c14b', pos, aggro: 34, level: 75,
    });
    this.attackRange = 5.2;
    this.windupTime = 0.9;
    this.attackCooldown = 2.6;
    this.mass = 40;
    this.phase = 1;
    this.resist = { phys: 0.3, geo: 0.4, pyro: 0.2, hydro: 0.2, electro: 0.2, cryo: 0.2, anemo: 0.2, dendro: 0.2 };
    this.attackIndex = 0;
  }

  _build() {
    const stone = mat('#8e8a80');
    const gold = mat('#d9b46a');
    const glow = new THREE.MeshBasicMaterial({ color: '#ffd479' });

    const base = new THREE.Group();
    base.position.y = 0;
    this.group.add(base);
    this.base = base;

    const body = new THREE.Mesh(new THREE.IcosahedronGeometry(1.35, 1), stone);
    body.scale.set(1.1, 1.25, 1.0);
    body.position.y = 2.6;
    body.castShadow = true;
    base.add(body);

    const head = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.7, 0.9), stone);
    head.position.y = 4.05;
    head.castShadow = true;
    base.add(head);

    const core = new THREE.Mesh(new THREE.IcosahedronGeometry(0.38, 0), glow);
    core.position.set(0, 2.7, 1.05);
    base.add(core);
    this.core = core;

    for (const s of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 6), glow);
      eye.position.set(s * 0.24, 4.08, 0.46);
      base.add(eye);
    }
    // 悬浮石块
    this.shards = [];
    for (let i = 0; i < 4; i++) {
      const shard = new THREE.Mesh(new THREE.IcosahedronGeometry(0.42, 0), stone);
      const a = (i / 4) * TAU;
      shard.position.set(Math.cos(a) * 2.0, 2.9 + (i % 2) * 0.6, Math.sin(a) * 2.0);
      base.add(shard);
      this.shards.push({ mesh: shard, a, r: 2.0, y: shard.position.y });
    }
    // 手臂
    for (const s of [-1, 1]) {
      const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 1.1, 3, 8), stone);
      arm.position.set(s * 1.5, 2.4, 0);
      arm.rotation.z = s * 0.3;
      base.add(arm);
    }
    // 地面预警
    this.rings = [];
    for (let i = 0; i < 3; i++) {
      const r = new THREE.Mesh(new THREE.RingGeometry(0.86, 1.0, 40), new THREE.MeshBasicMaterial({
        color: 0xff7a4a, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false,
      }));
      r.rotation.x = -Math.PI / 2;
      r.position.y = 0.06;
      this.group.add(r);
      this.rings.push(r);
    }
  }

  _telegraph(on, radius = 6) {
    const r = this.rings[0];
    if (on) {
      r.material.opacity = 0.55;
      r.scale.setScalar(radius);
    } else {
      r.material.opacity = 0;
    }
  }

  _ai(dt, dist, dir, combat, p) {
    if (dist > this.aggro) { this.state = 'idle'; return; }
    this.state = 'chase';
    this.phase = this.hp / this.maxHp < 0.45 ? 2 : 1;
    if (this.attackCd <= 0) {
      this.attackIndex = (this.attackIndex + 1) % 3;
      this.state = 'windup';
      this.stateT = 0;
      this.windup = this.attackIndex === 0 ? 0.85 : (this.attackIndex === 1 ? 0.7 : 1.1);
      this._telegraph(true, this.attackIndex === 0 ? 6.5 : 3.2);
    } else if (dist > this.attackRange * 0.9) {
      this.vel.addScaledVector(dir, this.speed * dt * 5);
    }
    if (this.state === 'windup' && this.stateT >= this.windup) {
      this.state = 'chase';
      this._telegraph(false);
      this.attackCd = this.phase === 2 ? 1.9 : 2.7;
      this._doAttack(this.attackIndex, combat, p);
    }
  }

  _doAttack(idx, combat, p) {
    const pos = this.position.clone();
    if (idx === 0) {
      // 震地
      this.game.camera?.shake?.(0.8, 0.5);
      combat.vfx.ring(pos.clone().setY(pos.y + 0.08), { color: '#ffb066', r0: 0.8, r1: 6.5, dur: 0.7 });
      combat.vfx.burst(pos.clone().setY(pos.y + 0.3), { color: '#d9c09a', count: 40, speed: 7, size: 0.6, life: 0.8 });
      if (pos.distanceTo(p.position) < 6.5) p.takeDamage(this.damage);
      bus.emit('audio', { name: 'boss', volume: 0.8 });
    } else if (idx === 1) {
      // 石块齐射
      for (let i = 0; i < 3; i++) {
        this.game.combat.addTimer(0.12 * i, () => {
          const from = this.position.clone().setY(this.position.y + 3.2);
          const to = p.position.clone().setY(p.position.y + 1);
          combat.projectile({ pos: from, dir: to.sub(from).normalize(), base: 120, element: 'geo', radius: 2.2, speed: 17, life: 2.2, size: 0.3 });
        });
      }
    } else {
      // 冲锋
      const dir = p.position.clone().sub(this.position).setY(0).normalize();
      this.vel.copy(dir).multiplyScalar(this.phase === 2 ? 14 : 11);
      this.knockT = 0.55;
      combat.vfx.burst(this.position.clone().setY(this.position.y + 0.5), { color: '#c9b48a', count: 20, speed: 5, size: 0.5, life: 0.5 });
      this.game.combat.addTimer(0.55, () => {
        if (this.position.distanceTo(p.position) < 4.2) p.takeDamage(this.damage * 1.1);
      });
    }
  }

  _animate(dt) {
    const t = performance.now() * 0.001;
    this.core.rotation.y += dt * 1.2;
    const pulse = 1 + Math.sin(t * 2.4) * 0.08;
    this.core.scale.setScalar(pulse);
    for (let i = 0; i < this.shards.length; i++) {
      const s = this.shards[i];
      const a = s.a + t * 0.35;
      s.mesh.position.set(Math.cos(a) * s.r, s.y + Math.sin(t * 1.2 + i) * 0.18, Math.sin(a) * s.r);
      s.mesh.rotation.x += dt * 0.5;
      s.mesh.rotation.y += dt * 0.7;
    }
    const walk = this.vel.length() > 0.8 ? Math.abs(Math.sin(t * 4)) * 0.06 : 0;
    this.base.position.y = walk;
  }

  dispose() {
    // 死亡：崩解
    this.deathT = 0;
    this.game.combat.addTimer(0.9, () => this.remove());
  }
}

export function spawnCamp(game, kind, center, count = 3) {
  const out = [];
  const rng = makeRng(kind.length * 977 + Math.floor(center.x * 13 + center.z * 7));
  for (let i = 0; i < count; i++) {
    const a = rng() * TAU;
    const r = 1.5 + rng() * 4;
    const x = center.x + Math.cos(a) * r;
    const z = center.z + Math.sin(a) * r;
    const y = game.terrain.heightAt(x, z);
    const pos = new THREE.Vector3(x, y, z);
    let e;
    if (kind === 'slime') e = new Slime(game, pos, ['hydro', 'pyro', 'electro', 'cryo'][Math.floor(rng() * 4)]);
    else if (kind === 'brute') e = new Brute(game, pos);
    else if (kind === 'archer') e = new Archer(game, pos);
    else e = new Guardian(game, pos);
    game.combat.addEnemy(e);
    out.push(e);
  }
  return out;
}
