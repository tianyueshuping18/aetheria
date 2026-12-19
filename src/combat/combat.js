import * as THREE from 'three';
import { VFX } from './vfx.js';
import { resolveReaction, REACTION_INFO, ELEMENTS, defenseMult } from './elements.js';
import { bus } from '../core/bus.js';
import { clamp, TAU, lerp } from '../core/utils.js';

const CRIT_RATE = 0.24;
const CRIT_DMG = 1.75;

/**
 * 战斗系统：命中判定、伤害结算、元素反应、技能投射物与场地。
 * 所有技能效果都是「一次判定 + 若干定时器」，没有物理引擎参与。
 */
export class CombatSystem {
  constructor(game) {
    this.game = game;
    this.scene = game.scene;
    this.vfx = new VFX(this.scene);
    this.enemies = [];
    this.projectiles = [];
    this.fields = [];
    this.timers = [];
    this.cores = [];
    this.stats = { hits: 0, kills: 0, dmg: 0 };
    this._tmp = new THREE.Vector3();
    this._tmp2 = new THREE.Vector3();
    this._bind();
  }

  _bind() {
    bus.on('player:attackHit', (e) => this.playerAttack(e));
    bus.on('skill', (e) => this.castSkill(e));
    bus.on('burst', (e) => this.castBurst(e));
  }

  get player() { return this.game.player; }

  /* ── 敌人管理 ─────────────────────────────────────── */
  addEnemy(e) { this.enemies.push(e); return e; }

  aliveEnemies() { return this.enemies.filter(e => e.alive); }

  nearestEnemy(pos, maxDist = 40) {
    let best = null, bd = maxDist * maxDist;
    for (const e of this.enemies) {
      if (!e.alive) continue;
      const d = e.position.distanceToSquared(pos);
      if (d < bd) { bd = d; best = e; }
    }
    return best;
  }

  /* ── 伤害 ─────────────────────────────────────────── */
  damage(enemy, base, element = 'phys', opts = {}) {
    if (!enemy || !enemy.alive) return 0;
    const rr = enemy.applyElement(element);
    let mult = rr.mult;
    if (opts.mult) mult *= opts.mult;
    const crit = Math.random() < (opts.critRate ?? CRIT_RATE);
    let dmg = base * mult * (crit ? CRIT_DMG : 1);
    dmg *= defenseMult(60, enemy.level, enemy.defReduction || 0);
    dmg *= (1 - (enemy.resist?.[element] ?? 0.1));
    dmg = Math.max(1, dmg);
    enemy.hp -= dmg;
    this.stats.dmg += dmg;
    this.stats.hits++;

    if (this.game.hud) {
      this.game.hud.damage(Math.round(dmg), enemy.damagePoint, element, crit);
      if (rr.reaction) {
        const info = REACTION_INFO[rr.reaction];
        this.game.hud.reaction(info?.cn || rr.reaction, enemy.damagePoint);
      }
    }
    this.vfx.burst(enemy.damagePoint, {
      color: ELEMENTS[element]?.color || '#fff', count: crit ? 14 : 8,
      speed: 3.4, size: 0.35, life: 0.35, gravity: -4, radius: 0.28,
    });
    this.vfx.flash(enemy.damagePoint, { color: ELEMENTS[element]?.color || '#fff', size: crit ? 1.8 : 1.1, dur: 0.18, s0: 0.2 });
    bus.emit('audio', { name: crit ? 'hitCrit' : 'hit', volume: 0.5 });
    if (this.game.camera) this.game.camera.shake(crit ? 0.28 : 0.14, 0.12);

    // 反应效果
    if (rr.aoe) this.areaDamage(enemy.damagePoint, rr.aoe.radius, rr.aoe.base, rr.aoe.element, { noReaction: true, silent: true });
    if (rr.knock) enemy.knockback(rr.knock, enemy.position.clone().sub(this.player.position).setY(0).normalize());
    if (rr.freeze) enemy.freeze(rr.freeze);
    if (rr.dot) this.addTimer(rr.dot.dur, () => {}, rr.dot.tick, () => {
      if (enemy.alive) {
        enemy.hp -= rr.dot.base * 0.25;
        this.game.hud?.damage(Math.round(rr.dot.base * 0.25), enemy.damagePoint, rr.dot.element, false);
        this.vfx.burst(enemy.damagePoint, { color: ELEMENTS[rr.dot.element].color, count: 4, speed: 1.6, size: 0.25, life: 0.3, radius: 0.2 });
      }
    });
    if (rr.shield) this.addShield(rr.shield);
    if (rr.debuff) enemy.defReduction = rr.debuff.defDown;
    if (rr.spread) {
      for (const other of this.enemies) {
        if (other !== enemy && other.alive && other.position.distanceTo(enemy.position) < 4.5) {
          other.applyElement(rr.spread);
          other.hp -= 60;
        }
      }
    }
    if (rr.core) this.spawnCore(enemy.damagePoint);

    if (enemy.hp <= 0) this.kill(enemy);
    return dmg;
  }

  kill(enemy) {
    if (enemy.dead) return;
    enemy.alive = false;
    enemy.dead = true;
    this.stats.kills++;
    this.vfx.burst(enemy.position.clone().setY(enemy.position.y + 0.6), {
      color: enemy.color || '#ffd479', count: 34, speed: 6, size: 0.6, life: 0.9, gravity: -7, radius: 0.4,
    });
    this.vfx.ring(enemy.position.clone().setY(enemy.position.y + 0.1), { color: enemy.color || '#ffd479', r0: 0.4, r1: 3.2, dur: 0.6 });
    bus.emit('enemy:die', { enemy });
    bus.emit('audio', { name: 'enemyDie', volume: 0.6 });
    this.game.player?.addEnergy(8);
    enemy.dispose?.();
  }

  /* ── 范围 / 锥形判定 ───────────────────────────────── */
  coneDamage(origin, yaw, radius, angle, base, element, opts = {}) {
    const dirX = Math.sin(yaw), dirZ = Math.cos(yaw);
    let hits = 0;
    for (const e of this.enemies) {
      if (!e.alive) continue;
      const dx = e.position.x - origin.x, dz = e.position.z - origin.z;
      const d = Math.hypot(dx, dz);
      if (d > radius + (e.radius || 0.6)) continue;
      const dot = (dx * dirX + dz * dirZ) / (d || 1);
      if (Math.acos(clamp(dot, -1, 1)) > angle * 0.5) continue;
      this.damage(e, base, element, opts);
      hits++;
    }
    this.vfx.slash(origin, yaw, { color: ELEMENTS[element].color, radius: radius * 0.9, dur: 0.24, tilt: 0.1 });
    return hits;
  }

  areaDamage(center, radius, base, element, opts = {}) {
    let hits = 0;
    for (const e of this.enemies) {
      if (!e.alive) continue;
      if (e.position.distanceTo(center) > radius + (e.radius || 0.6)) continue;
      if (opts.noReaction) {
        const dmg = base * (0.85 + Math.random() * 0.3);
        e.hp -= dmg;
        this.game.hud?.damage(Math.round(dmg), e.damagePoint, element, false);
        if (e.hp <= 0) this.kill(e);
      } else {
        this.damage(e, base, element, opts);
      }
      hits++;
    }
    return hits;
  }

  /* ── 场地 / 投射物 / 核心 ─────────────────────────── */
  addField(opts) {
    const { pos, radius, element, base, tick = 0.5, dur = 4, pull = 0, core = false } = opts;
    const geo = new THREE.RingGeometry(radius * 0.72, radius, 40, 1);
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(ELEMENTS[element].color), transparent: true, opacity: 0.35,
      side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.copy(pos);
    mesh.position.y = pos.y + 0.06;
    this.scene.add(mesh);
    const f = { pos: pos.clone(), radius, element, base, tick, dur, t: 0, acc: 0, mesh, pull, core };
    this.fields.push(f);
    this.vfx.ring(mesh.position.clone(), { color: ELEMENTS[element].color, r0: 0.5, r1: radius, dur: 0.6 });
    return f;
  }

  addShield(amount) {
    const p = this.player;
    if (!p) return;
    p.shield = Math.min(900, (p.shield || 0) + amount);
    p.shieldT = 14;
    bus.emit('player:shield', { amount: p.shield });
    this.vfx.ring(p.position.clone().setY(p.position.y + 1), { color: '#f7c14b', r0: 0.6, r1: 1.8, dur: 0.5, up: false });
  }

  spawnCore(pos) {
    const mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(0.18, 0), new THREE.MeshBasicMaterial({
      color: '#b8e86a', transparent: true, opacity: 0.95,
    }));
    mesh.position.copy(pos);
    this.scene.add(mesh);
    this.cores.push({ mesh, t: 0, dur: 2.2, pos: pos.clone() });
  }

  projectile(opts) {
    const { pos, dir, speed = 18, base, element, radius = 2.2, life = 1.4, homing = null, size = 0.22, trail = true } = opts;
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(size, 10, 8), new THREE.MeshBasicMaterial({
      color: new THREE.Color(ELEMENTS[element].color), transparent: true, opacity: 0.95,
    }));
    mesh.position.copy(pos);
    this.scene.add(mesh);
    const p = { mesh, vel: dir.clone().multiplyScalar(speed), base, element, radius, life, t: 0, homing, trail };
    this.projectiles.push(p);
    this.vfx.flash(pos, { color: ELEMENTS[element].color, size: 1.4, dur: 0.2, s0: 0.3 });
    return p;
  }

  addTimer(dur, onEnd, tick = 0, onTick = null) {
    this.timers.push({ t: 0, dur, tick, acc: 0, onTick, onEnd });
  }

  /* ── 普攻 ─────────────────────────────────────────── */
  playerAttack(e) {
    const p = this.player;
    if (!p) return;
    const def = e.def;
    const idx = e.index || 0;
    const mults = [1.0, 1.1, 1.45];
    const isCatalyst = def.weapon === 'catalyst';
    const element = isCatalyst ? def.element : 'phys';
    const base = def.atk * mults[idx % 3];
    const origin = p.position.clone();
    this.coneDamage(origin, p.yaw, 2.6, Math.PI * 0.62, base, element);
    p.addEnergy(3);
    if (isCatalyst) this.vfx.flash(origin.clone().setY(origin.y + 1.1), { color: ELEMENTS[element].color, size: 2.0, dur: 0.25, s0: 0.3 });
  }

  /* ── 元素战技 ─────────────────────────────────────── */
  castSkill({ def }) {
    const p = this.player;
    const sk = def.skill;
    const origin = p.position.clone();
    const yaw = p.yaw;
    const fwd = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const col = ELEMENTS[def.element].color;
    const baseDmg = def.atk * sk.mult;

    bus.emit('audio', { name: 'cast', volume: 0.7 });
    this.vfx.flash(origin.clone().setY(origin.y + 1.1), { color: col, size: 2.6, dur: 0.35, s0: 0.4 });
    this.vfx.burst(origin.clone().setY(origin.y + 1.0), { color: col, count: 26, speed: 5, size: 0.4, life: 0.6, radius: 0.5, gravity: -2 });

    switch (sk.kind) {
      case 'cone': {
        const hits = this.coneDamage(origin, yaw, sk.radius, Math.PI * 0.85, baseDmg, def.element);
        if (def.element === 'anemo') {
          for (const en of this.enemies) {
            if (!en.alive) continue;
            const d = en.position.distanceTo(origin);
            if (d < sk.radius + 2) {
              const dir = origin.clone().sub(en.position).setY(0).normalize();
              en.knockback(1.2, dir, 0.35);
            }
          }
        }
        if (sk.freeze) for (const en of this.enemies) if (en.alive && en.position.distanceTo(origin) < sk.radius) en.freeze(sk.freeze);
        break;
      }
      case 'projectile': {
        this.projectile({
          pos: origin.clone().setY(origin.y + 1.15).addScaledVector(fwd, 0.6),
          dir: fwd, base: baseDmg, element: def.element, radius: sk.radius, speed: 22, size: 0.26,
        });
        break;
      }
      case 'volley': {
        for (let i = 0; i < (sk.count || 3); i++) {
          const a = yaw + (i - 1) * 0.16;
          const dir = new THREE.Vector3(Math.sin(a), 0, Math.cos(a));
          this.projectile({
            pos: origin.clone().setY(origin.y + 1.15).addScaledVector(dir, 0.5),
            dir, base: baseDmg, element: def.element, radius: sk.radius, speed: 26, size: 0.18,
          });
        }
        break;
      }
      case 'rain': {
        this.addField({ pos: origin.clone().addScaledVector(fwd, 4), radius: sk.radius, element: def.element, base: baseDmg, tick: sk.tick || 0.75, dur: sk.dur || 5, heal: sk.heal });
        break;
      }
      case 'wave': {
        this.vfx.ring(origin.clone().setY(origin.y + 0.15), { color: col, r0: 0.8, r1: sk.radius, dur: 0.8 });
        this.addTimer(0.18, () => {
          this.areaDamage(origin, sk.radius, baseDmg, def.element);
        });
        p.heal(p.current.maxHp * 0.3);
        break;
      }
      case 'nova': {
        this.vfx.ring(origin.clone().setY(origin.y + 0.1), { color: col, r0: 0.5, r1: sk.radius, dur: 0.7 });
        this.areaDamage(origin, sk.radius, baseDmg, def.element);
        if (sk.freeze) for (const en of this.enemies) if (en.alive && en.position.distanceTo(origin) < sk.radius) en.freeze(sk.freeze);
        if (sk.heal) p.heal(sk.heal);
        break;
      }
      case 'dash': {
        const from = origin.clone();
        const to = origin.clone().addScaledVector(fwd, 4.6);
        this.vfx.burst(to.clone().setY(to.y + 1), { color: col, count: 30, speed: 6, size: 0.4, life: 0.5, radius: 0.4 });
        this.addTimer(0.1, () => {
          const mid = from.clone().lerp(to, 0.5);
          for (const en of this.enemies) {
            if (!en.alive) continue;
            const d = en.position.distanceTo(mid);
            if (d < 3.4) this.damage(en, baseDmg, def.element);
          }
          // 位移：贴地滑行
          const h = this.game.terrain.heightAt(to.x, to.z);
          if (h > this.game.terrain.waterLevel - 0.5) p.position.copy(to).setY(h + 0.05);
        });
        break;
      }
      case 'shield': {
        this.addShield(sk.shield || 300);
        this.areaDamage(origin, sk.radius, baseDmg, def.element);
        this.vfx.ring(origin.clone().setY(origin.y + 0.1), { color: col, r0: 0.4, r1: sk.radius, dur: 0.6 });
        break;
      }
      case 'bloom': {
        this.areaDamage(origin.clone().addScaledVector(fwd, 3), sk.radius, baseDmg, def.element);
        for (let i = 0; i < 3; i++) {
          const a = yaw + (i - 1) * 0.5;
          this.spawnCore(origin.clone().add(new THREE.Vector3(Math.sin(a) * 2.4, 0.4, Math.cos(a) * 2.4)));
        }
        break;
      }
      default: {
        this.areaDamage(origin, sk.radius || 5, baseDmg, def.element);
      }
    }
    p.addEnergy(10);
    if (this.game.hud) this.game.hud.toast(`${def.name} · ${sk.name}`, '');
  }

  /* ── 元素爆发 ─────────────────────────────────────── */
  castBurst({ def }) {
    const p = this.player;
    const bs = def.burst;
    const origin = p.position.clone();
    const yaw = p.yaw;
    const fwd = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const col = ELEMENTS[def.element].color;
    const baseDmg = def.atk * bs.mult;

    bus.emit('audio', { name: 'burst', volume: 0.9 });
    this.vfx.ring(origin.clone().setY(origin.y + 0.1), { color: col, r0: 0.6, r1: 9, dur: 1.0 });
    this.vfx.flash(origin.clone().setY(origin.y + 1.2), { color: col, size: 7, dur: 0.6, s0: 0.5 });
    this.vfx.burst(origin.clone().setY(origin.y + 1.0), { color: col, count: 70, speed: 9, size: 0.7, life: 1.1, radius: 0.8, gravity: -3 });
    this.game.camera?.shake?.(0.55, 0.4);
    if (this.game.hud) this.game.hud.banner(bs.name, def.name + ' · 元素爆发');

    switch (bs.kind) {
      case 'nova': {
        this.addTimer(0.3, () => {
          this.areaDamage(origin, bs.radius, baseDmg, def.element);
          if (bs.heal) p.heal(bs.heal);
          if (def.element === 'geo') this.addShield(400);
          if (def.element === 'anemo') {
            for (const en of this.enemies) if (en.alive && en.position.distanceTo(origin) < bs.radius) en.knockback(6, new THREE.Vector3(0, 1, 0), 0.5);
          }
        });
        this.vfx.ring(origin.clone().setY(origin.y + 0.05), { color: col, r0: 0.8, r1: bs.radius, dur: 0.9 });
        break;
      }
      case 'wave': {
        this.areaDamage(origin, bs.radius, baseDmg, def.element);
        this.vfx.ring(origin.clone().setY(origin.y + 0.1), { color: col, r0: 1, r1: bs.radius, dur: 0.9 });
        p.heal(p.current.maxHp * 0.4);
        break;
      }
      case 'meteor': {
        for (let i = 0; i < 6; i++) {
          this.addTimer(0.35 + i * 0.42, () => {
            const a = Math.random() * TAU;
            const r = Math.random() * bs.radius;
            const at = origin.clone().addScaledVector(fwd, 4).add(new THREE.Vector3(Math.sin(a) * r, 0, Math.cos(a) * r));
            at.y = this.game.terrain.heightAt(at.x, at.z);
            this.vfx.flash(at.clone().setY(at.y + 0.6), { color: col, size: 4, dur: 0.35, s0: 0.4 });
            this.vfx.burst(at.clone().setY(at.y + 0.4), { color: col, count: 34, speed: 8, size: 0.6, life: 0.7 });
            this.vfx.ring(at.clone().setY(at.y + 0.08), { color: col, r0: 0.3, r1: 4.2, dur: 0.5 });
            this.areaDamage(at, 3.4, baseDmg, 'pyro');
            this.game.camera?.shake?.(0.3, 0.2);
          });
        }
        break;
      }
      default: {
        this.areaDamage(origin, bs.radius || 8, baseDmg, def.element);
      }
    }

    // 持续场
    if (bs.dur) {
      const f = this.addField({
        pos: origin.clone(), radius: bs.radius, element: def.element,
        base: def.atk * bs.mult, tick: bs.tick || 0.5, dur: bs.dur,
        pull: def.element === 'anemo' ? 2.4 : 0,
      });
      f.core = true;
    }
    p.addEnergy(0);
  }

  /* ── 每帧 ─────────────────────────────────────────── */
  update(dt) {
    this.vfx.update(dt);

    // 定时器
    for (let i = this.timers.length - 1; i >= 0; i--) {
      const t = this.timers[i];
      t.t += dt;
      if (t.tick > 0) {
        t.acc += dt;
        while (t.acc >= t.tick) {
          t.acc -= t.tick;
          t.onTick?.();
        }
      }
      if (t.t >= t.dur) { t.onEnd?.(); this.timers.splice(i, 1); }
    }

    // 场地
    for (let i = this.fields.length - 1; i >= 0; i--) {
      const f = this.fields[i];
      f.t += dt;
      f.acc += dt;
      f.mesh.material.opacity = 0.32 * (1 - f.t / f.dur) + 0.06;
      f.mesh.rotation.z += dt * (f.core ? 1.6 : 0.8);
      if (f.pull) {
        for (const e of this.enemies) {
          if (!e.alive) continue;
          const d = e.position.distanceTo(f.pos);
          if (d < f.radius && d > 1.2) {
            const dir = f.pos.clone().sub(e.position).setY(0).normalize();
            e.knockback(f.pull * dt * 6, dir, 0.12);
          }
        }
        if (Math.random() < dt * 20) {
          const a = Math.random() * TAU, r = f.radius * (0.5 + Math.random() * 0.5);
          this.vfx.trail(f.pos.clone().add(new THREE.Vector3(Math.sin(a) * r, 0.3 + Math.random(), Math.cos(a) * r)), {
            color: ELEMENTS[f.element].color, size: 0.3, life: 0.6,
          });
        }
      }
      while (f.acc >= f.tick) {
        f.acc -= f.tick;
        const hits = this.areaDamage(f.pos, f.radius, f.base, f.element);
        if (f.heal && hits > 0) this.player.heal(f.heal);
        if (hits > 0) this.vfx.ring(f.pos.clone().setY(f.pos.y + 0.05), { color: ELEMENTS[f.element].color, r0: 0.4, r1: f.radius, dur: 0.4 });
      }
      if (f.t >= f.dur) {
        this.scene.remove(f.mesh);
        f.mesh.geometry.dispose(); f.mesh.material.dispose();
        this.fields.splice(i, 1);
      }
    }

    // 投射物
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.t += dt;
      p.mesh.position.addScaledVector(p.vel, dt);
      if (p.trail) this.vfx.trail(p.mesh.position, { color: ELEMENTS[p.element].color, size: 0.34, life: 0.3 });
      const groundY = this.game.terrain.heightAt(p.mesh.position.x, p.mesh.position.z);
      let hit = false;
      if (p.mesh.position.y < groundY + 0.12) hit = true;
      for (const e of this.enemies) {
        if (!e.alive) continue;
        if (e.position.distanceTo(p.mesh.position) < (e.radius || 0.7) + 0.4) { hit = true; break; }
      }
      if (hit || p.t >= p.life) {
        if (hit) {
          this.vfx.flash(p.mesh.position, { color: ELEMENTS[p.element].color, size: 4, dur: 0.3, s0: 0.5 });
          this.vfx.burst(p.mesh.position, { color: ELEMENTS[p.element].color, count: 30, speed: 7, size: 0.5, life: 0.7 });
          this.vfx.ring(p.mesh.position.clone().setY(p.mesh.position.y - 0.3), { color: ELEMENTS[p.element].color, r0: 0.4, r1: p.radius, dur: 0.5 });
          this.areaDamage(p.mesh.position, p.radius, p.base, p.element);
          bus.emit('audio', { name: 'explosion', volume: 0.6 });
        }
        this.scene.remove(p.mesh);
        p.mesh.geometry.dispose(); p.mesh.material.dispose();
        this.projectiles.splice(i, 1);
      }
    }

    // 草原核
    for (let i = this.cores.length - 1; i >= 0; i--) {
      const c = this.cores[i];
      c.t += dt;
      c.mesh.rotation.y += dt * 4;
      c.mesh.position.y = c.pos.y + Math.sin(c.t * 6) * 0.1;
      if (c.t >= c.dur) {
        this.vfx.flash(c.mesh.position, { color: '#b8e86a', size: 3, dur: 0.3, s0: 0.4 });
        this.areaDamage(c.mesh.position, 3.2, 380, 'dendro', { noReaction: true });
        this.scene.remove(c.mesh);
        c.mesh.geometry.dispose(); c.mesh.material.dispose();
        this.cores.splice(i, 1);
      }
    }

    // 敌人
    for (const e of this.enemies) if (e.alive) e.update(dt, this);
    // 清理死亡很久的
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      if (!e.alive) {
        e.deadT = (e.deadT || 0) + dt;
        if (e.deadT > 1.4) { e.remove?.(); this.enemies.splice(i, 1); }
      }
    }
  }
}
