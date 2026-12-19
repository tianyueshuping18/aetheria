import * as THREE from 'three';
import { clamp, damp, lerp, angleDiff, smoothstep, TAU } from '../core/utils.js';
import { bus } from '../core/bus.js';
import { CharacterRig, ELEMENT_COLORS } from './character.js';

const GRAVITY = 23;
const WALK = 2.9, RUN = 5.1, SPRINT = 7.6;
const JUMP_V = 7.4;
const GLIDE_FALL = -1.9, GLIDE_SPEED = 7.2;
const SWIM_SPEED = 2.7;
const STAMINA_MAX = 100;

/**
 * 玩家控制器：移动 / 冲刺 / 跳跃 / 滑翔 / 游泳 / 三段普攻 / 切人。
 * 物理自实现（高度场 + 坡度限制），不依赖物理引擎。
 */
export class Player {
  constructor(game, characters) {
    this.game = game;
    this.terrain = game.terrain;
    this.object = new THREE.Group();
    this.object.position.set(6, this.terrain.heightAt(6, 26) + 0.1, 26);
    game.scene.add(this.object);

    this.rigs = [];
    this.party = [];
    this.active = 0;
    this.vel = new THREE.Vector3();
    this.yaw = 0;
    this.targetYaw = 0;
    this.grounded = true;
    this.gliding = false;
    this.swimming = false;
    this.attack = { active: false, t: 0, dur: 0, index: -1, hitDone: false, queued: false };
    this.invuln = 0;
    this.hurtT = 0;
    this.dead = false;

    for (const c of characters) {
      const rig = new CharacterRig({
        element: c.element, weapon: c.weapon, palette: c.palette, scale: c.scale || 1,
      });
      rig.root.visible = false;
      this.object.add(rig.root);
      this.rigs.push(rig);
      this.party.push({
        def: c, rig,
        hp: c.hp, maxHp: c.hp, energy: 0, maxEnergy: c.maxEnergy || 60,
        alive: true, skillCd: 0, skillCdMax: c.skill.cd,
      });
    }
    this.switchTo(0, true);

    this.stamina = STAMINA_MAX;
    this.stamRegenDelay = 0;
    this.sprintHeld = false;
    this.speed = 0;
    this.lastGroundY = this.object.position.y;
    this.combatTimer = 0;
    this._v = new THREE.Vector3();
    this._wish = new THREE.Vector3();
    this.cooldownGlobal = 0;
    this.dash = { t: 0, dir: new THREE.Vector3() };
  }

  get current() { return this.party[this.active]; }
  get position() { return this.object.position; }
  get rig() { return this.current.rig; }

  switchTo(i, instant = false) {
    if (i < 0 || i >= this.party.length) return;
    if (i === this.active && !instant) return;
    this.party[this.active].rig.root.visible = false;
    this.active = i;
    const p = this.party[i];
    p.rig.root.visible = true;
    p.rig.root.position.y = 0;
    p.rig.anim.name = 'idle';
    p.rig.anim.locked = false;
    this.attack.active = false;
    if (!instant) {
      bus.emit('character:switch', { index: i, def: p.def });
      bus.emit('audio', { name: 'switch' });
    }
    this.yaw = this.yaw;
    if (p.rig.bones.head) p.rig.bones.head.rotation.set(0, 0, 0);
  }

  get atk() { return this.current.def.atk; }

  takeDamage(amount, opts = {}) {
    if (this.invuln > 0 || this.dead) return;
    if (this.shield > 0) {
      const absorb = Math.min(this.shield, amount);
      this.shield -= absorb;
      amount -= absorb;
      bus.emit('player:shieldhit', { absorb, left: this.shield });
      this.game.combat?.vfx?.ring(this.position.clone().setY(this.position.y + 1), { color: '#f7c14b', r0: 0.9, r1: 1.5, dur: 0.3, up: false });
      if (amount <= 0.5) return;
    }
    const p = this.current;
    p.hp = Math.max(0, p.hp - amount);
    this.invuln = 0.62;
    this.hurtT = 0.32;
    this.combatTimer = 7;
    bus.emit('player:damage', { amount, hp: p.hp, maxHp: p.maxHp });
    bus.emit('audio', { name: 'hit', volume: 0.55 });
    this.game.camera?.shake?.(0.35, 0.22);
    if (p.hp <= 0) {
      p.alive = false;
      this.dead = true;
      bus.emit('player:down', {});
      const alive = this.party.findIndex(x => x.alive);
      if (alive >= 0) {
        p.alive = true; p.hp = Math.max(1, p.maxHp * 0.25);
        this.switchTo(alive);
        this.dead = false;
      } else {
        // 全员阵亡 → 复活在出生点
        setTimeout(() => {
          for (const x of this.party) { x.alive = true; x.hp = x.maxHp; }
          this.dead = false;
          this.position.set(6, this.terrain.heightAt(6, 26) + 0.2, 26);
          this.switchTo(0);
          bus.emit('player:revive', {});
        }, 900);
      }
    }
    return amount;
  }

  heal(n) {
    const p = this.current;
    p.hp = Math.min(p.maxHp, p.hp + n);
    bus.emit('player:heal', { amount: n });
  }

  addEnergy(n) {
    const p = this.current;
    p.energy = clamp(p.energy + n, 0, p.maxEnergy);
  }

  /** 尝试开始一次普攻；返回是否成功 */
  startAttack() {
    if (this.attack.active) {
      if (this.attack.t > this.attack.dur * 0.45) this.attack.queued = true;
      return false;
    }
    if (!this.grounded || this.swimming) return false;
    const p = this.current;
    this.attack.active = true;
    this.attack.t = 0;
    this.attack.index = (this.attack.index + 1) % 3;
    this.attack.dur = [0.46, 0.42, 0.56][this.attack.index];
    this.attack.hitDone = false;
    this.attack.queued = false;
    p.rig.playAttack(this.attack.index, this.attack.dur);
    bus.emit('audio', { name: 'sword' });
    return true;
  }

  castSkill() {
    const p = this.current;
    if (p.skillCd > 0 || this.attack.active || this.dead) return false;
    p.skillCd = p.skillCdMax;
    p.rig.playSkill(p.def.skill.castTime || 0.62);
    bus.emit('skill', { index: this.active, def: p.def });
    return true;
  }

  castBurst() {
    const p = this.current;
    if (p.energy < p.maxEnergy || this.dead) return false;
    p.energy = 0;
    p.rig.playBurst(p.def.burst.castTime || 1.15);
    this.invuln = Math.max(this.invuln, 0.9);
    bus.emit('burst', { index: this.active, def: p.def });
    return true;
  }

  update(dt, input, camera, opts = {}) {
    const p = this.current;
    const pos = this.object.position;
    this.combatTimer = Math.max(0, this.combatTimer - dt);
    if (p.skillCd > 0) p.skillCd = Math.max(0, p.skillCd - dt);
    if (this.invuln > 0) this.invuln -= dt;
    if (this.shield > 0) {
      this.shieldT = (this.shieldT || 0) - dt;
      if (this.shieldT <= 0) this.shield = 0;
    }
    if (this.hurtT > 0) this.hurtT -= dt;
    if (this.cooldownGlobal > 0) this.cooldownGlobal -= dt;
    this.attack.index = this.attack.index;

    // 输入方向（相机相对）
    const ax = input.axis.x, ay = input.axis.y;
    const fx = -Math.sin(camera.yaw), fz = -Math.cos(camera.yaw);
    const rx = Math.cos(camera.yaw), rz = -Math.sin(camera.yaw);
    this._wish.set(fx * ay + rx * ax, 0, fz * ay + rz * ax);
    const wishLen = this._wish.length();
    if (wishLen > 0.001) this._wish.multiplyScalar(1 / wishLen);

    // 冲刺 / 体力
    const wantSprint = input.action('sprint') && wishLen > 0.1 && this.grounded && !this.attack.active;
    this.sprintHeld = wantSprint;
    if (wantSprint && this.stamina > 1) {
      this.stamina = Math.max(0, this.stamina - 17 * dt);
      this.stamRegenDelay = 0.75;
    } else if (this.gliding) {
      this.stamina = Math.max(0, this.stamina - 7.5 * dt);
      this.stamRegenDelay = 0.6;
    } else {
      this.stamRegenDelay = Math.max(0, this.stamRegenDelay - dt);
      if (this.stamRegenDelay <= 0) this.stamina = Math.min(STAMINA_MAX, this.stamina + 24 * dt);
    }

    let speedTarget = 0;
    if (wishLen > 0.1) {
      speedTarget = this.swimming ? SWIM_SPEED : (wantSprint && this.stamina > 0 ? SPRINT : (input.action('sprint') ? RUN : RUN));
      if (this.attack.active) speedTarget *= 0.25;
      if (this.gliding) speedTarget = GLIDE_SPEED;
      if (this.swimming) speedTarget = SWIM_SPEED;
      this.targetYaw = Math.atan2(this._wish.x, this._wish.z);
    } else {
      speedTarget = 0;
    }
    if (this.gliding) {
      speedTarget = GLIDE_SPEED * (wishLen > 0.1 ? 1 : 0.55);
      if (wishLen > 0.1) this.targetYaw = Math.atan2(this._wish.x, this._wish.z);
    }

    // 跳跃 / 滑翔 / 离开滑翔
    if (input.pressedAction('jump') && this.grounded && !this.attack.active && !this.swimming) {
      this.vel.y = JUMP_V;
      this.grounded = false;
      bus.emit('audio', { name: 'land', volume: 0.35 });
    }
    if (!this.grounded && !this.gliding && this.vel.y < 0.4 && input.action('glide') && this.stamina > 3 && !this.swimming) {
      this.gliding = true;
      bus.emit('audio', { name: 'glide' });
      bus.emit('player:glide', { on: true });
    }
    if (this.gliding && (!input.action('glide') || this.stamina <= 0 || this.grounded)) {
      this.gliding = false;
      bus.emit('player:glide', { on: false });
    }

    // 垂直速度
    if (!this.grounded) {
      if (this.gliding) this.vel.y = damp(this.vel.y, GLIDE_FALL, 6, dt);
      else this.vel.y -= GRAVITY * dt;
      if (this.vel.y < -32) this.vel.y = -32;
    }

    // 水平速度
    const accel = this.grounded ? 34 : (this.gliding ? 14 : 16);
    const targetVX = this._wish.x * speedTarget;
    const targetVZ = this._wish.z * speedTarget;
    this.vel.x = damp(this.vel.x, targetVX, accel * 0.28, dt);
    this.vel.z = damp(this.vel.z, targetVZ, accel * 0.28, dt);
    const horiz = Math.hypot(this.vel.x, this.vel.z);
    this.speed = horiz;

    // 位移 + 坡度阻挡
    const nx = pos.x + this.vel.x * dt;
    const nz = pos.z + this.vel.z * dt;
    const curH = this.terrain.heightAt(pos.x, pos.z);
    const newH = this.terrain.heightAt(nx, nz);
    const stepUp = newH - Math.max(pos.y, curH);
    const maxStep = this.grounded ? 1.15 : 1.6;
    const blocked = stepUp > maxStep * Math.max(1, horiz * dt * 8) && !this.gliding;
    if (!blocked) {
      pos.x = clamp(nx, -340, 340);
      pos.z = clamp(nz, -340, 340);
    } else {
      this.vel.x *= 0.25; this.vel.z *= 0.25;
    }

    // 垂直落地
    const groundY = this.terrain.heightAt(pos.x, pos.z);
    if (!this.swimming) {
      pos.y += this.vel.y * dt;
      if (pos.y <= groundY) {
        const fallSpeed = this.vel.y;
        pos.y = groundY;
        if (!this.grounded && fallSpeed < -14) {
          const dmg = Math.min(160, (-fallSpeed - 14) * 9);
          this.takeDamage(dmg, { fall: true });
        }
        if (!this.grounded) bus.emit('player:land', { y: pos.y });
        this.vel.y = 0;
        this.grounded = true;
      } else {
        this.grounded = false;
      }
    } else {
      this.grounded = false;
    }

    // 水
    const wl = this.terrain.waterLevel;
    const depth = wl - groundY;
    const wasSwimming = this.swimming;
    this.swimming = depth > 1.15 && pos.y < wl - 0.25;
    if (this.swimming) {
      pos.y = damp(pos.y, wl - 0.95, 6, dt);
      this.vel.y = 0;
      this.gliding = false;
      if (!wasSwimming) bus.emit('audio', { name: 'water' });
    }

    // 朝向
    if (this.attack.active || wishLen > 0.1 || this.gliding) {
      this.yaw += angleDiff(this.yaw, this.targetYaw) * Math.min(1, dt * 14);
    } else if (opts.lookAt) {
      // 待机时缓慢面向镜头前方
    }
    this.object.rotation.y = this.yaw;

    // 攻击时间轴
    if (this.attack.active) {
      this.attack.t += dt;
      if (!this.attack.hitDone && this.attack.t >= this.attack.dur * 0.34) {
        this.attack.hitDone = true;
        bus.emit('player:attackHit', { index: this.attack.index, def: p.def });
      }
      if (this.attack.t >= this.attack.dur) {
        if (this.attack.queued) {
          this.attack.queued = false;
          this.attack.index = (this.attack.index + 1) % 3;
          this.attack.index = this.attack.index;
          this.attack.t = 0;
          this.attack.dur = [0.46, 0.42, 0.56][this.attack.index];
          this.attack.hitDone = false;
          bus.emit('audio', { name: 'sword' });
          this.attack.active = true;
        } else {
          this.attack.active = false;
        }
      }
    }

    // 动画
    p.rig.root.position.y = 0;
    const state = {
      speed: this.speed,
      grounded: this.grounded && !this.swimming,
      gliding: this.gliding,
      vy: this.vel.y,
      lookAt: opts.lookAt || null,
    };
    p.rig.update(dt, state);

    // 脱战回血
    if (this.combatTimer <= 0 && p.hp < p.maxHp) {
      p.hp = Math.min(p.maxHp, p.hp + 14 * dt);
    }
    p.energy = clamp(p.energy + dt * 1.1, 0, p.maxEnergy);

    // 脚步事件
    if (this.grounded && this.speed > 1.2) {
      this._stepT = (this._stepT || 0) + dt * this.speed;
      if (this._stepT > 2.2) { this._stepT = 0; bus.emit('audio', { name: 'step', volume: 0.16 }); }
    }
  }
}
